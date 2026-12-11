# SPDX-License-Identifier: MIT
"""0.1.19: the project ledger leaves data/ for a dotfile beside the other machine state: docs/.agent/data/ledger.jsonl -> docs/.agent/.ledger.jsonl.

Tracked from then on: docs/.agent/.gitignore loses its `data/` line and ignores `.ledger.lock` (_project.py LEDGER_LOCK). The retired lock data/.ledger.lock is removed (the new one is created on demand). data/ is removed only when empty; other files there become tracked (move them out first).
Sorts before 0.1.19_handoff_retire ("data_dotfile" < "handoff_retire"): that probe reads the ledger at LEDGER, so the move must come first.
pending: the old ledger or old lock exists, or the ignore file lists `data/` or lacks `.ledger.lock`. plan: the steps.
Both ledgers present (hooks of the new release wrote the dot file while this was pending): merged by `ts`, the older file's rows first, each file's own order kept.
Expected disjoint in time; overlapping spans -> refuse naming both spans, nothing changed (interleaving rows of two writers is a judgment, not a sort).
apply: move (or merge) the ledger, remove the old lock, rewrite the ignore file, remove data/ when empty, verify (bytes equal, old files gone, ledger not ignored, lock ignored); any failure -> everything restored, raise. Then commit the ledger, the ignore file and the deletion of the old ledger and lock the repo tracks (`_commit`), so the repo ends clean.
"""
import datetime, json, os, subprocess, sys
from pathlib import Path

VERSION = "0.1.19"
SCOPE = "project"
SUMMARY = "Project ledger: docs/.agent/data/ledger.jsonl -> docs/.agent/.ledger.jsonl, tracked by the docs/.agent repo; the retired data/.ledger.lock goes; data/ removed once empty; the corpus .gitignore drops `data/` and ignores `.ledger.lock`."
WHILE_PENDING = "the tools read and write the ledger at its new path: they see no requests, the ledger-derived state is empty, and a new row starts a second ledger file that makes this migration refuse."

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"))
from _project import LEDGER, PRIVATE  # noqa: E402  the new home: the one definition the tools read
import _paths  # noqa: E402  _project put its directory on sys.path; the one atomic replace

OLD_LEDGER = f"{PRIVATE}/data/ledger.jsonl"  # the retired home, frozen here
OLD_LOCK = f"{PRIVATE}/data/.ledger.lock"  # the retired lock: content-free, docs_state.py recreates the new one on demand
DATA = f"{PRIVATE}/data"
IGNORE = f"{PRIVATE}/.gitignore"  # written by _project.init_private_repo (PRIVATE_IGNORE)
OLD_IGNORE_LINE = "data/"
LOCK_IGNORE_LINE = ".ledger.lock"  # basename of _project.py LEDGER_LOCK, beside LEDGER


def _lines(docs):
    f = docs / IGNORE
    return f.read_text(encoding="utf-8").splitlines() if f.is_file() else None


def _stale(lines):
    return lines is not None and (OLD_IGNORE_LINE in lines or LOCK_IGNORE_LINE not in lines)


def _rewritten(lines):
    return [ln for ln in lines if ln != OLD_IGNORE_LINE] + ([] if LOCK_IGNORE_LINE in lines else [LOCK_IGNORE_LINE])


def _ignored(repo, rel):
    """git's pattern verdict for rel in the corpus repo; --no-index: the pattern alone, tracked or not."""
    r = subprocess.run(["git", "-C", str(repo), "check-ignore", "-q", "--no-index", rel], capture_output=True)
    if r.returncode not in (0, 1):
        raise RuntimeError(f"git check-ignore {rel}: exit {r.returncode}: {r.stderr.decode(errors='replace').strip()[-300:]}")
    return r.returncode == 0


def _verify(root, ledger):
    """None when the end state holds, else the first difference. ledger = the bytes the moved ledger must hold; None = nothing moved."""
    docs = Path(root) / "docs"
    new = docs / LEDGER
    if ledger is not None and (not new.is_file() or new.read_bytes() != ledger):
        return f"docs/{LEDGER} does not hold the moved ledger"
    for gone in (OLD_LEDGER, OLD_LOCK):
        if (docs / gone).exists():
            return f"docs/{gone} still exists"
    if _stale(_lines(docs)):
        return f"docs/{IGNORE} still lists `{OLD_IGNORE_LINE}` or lacks `{LOCK_IGNORE_LINE}`"
    repo = docs / PRIVATE
    if (repo / ".git").exists():  # git judges the ignore file itself
        if _ignored(repo, Path(LEDGER).name):
            return f"docs/{LEDGER} is ignored: the corpus repo would not track it"
        if not _ignored(repo, LOCK_IGNORE_LINE):
            return f"docs/{PRIVATE}/{LOCK_IGNORE_LINE} is not ignored"
    return None


def _span(data):
    """(first, last) `ts` of a ledger's rows as datetimes; rows without a parsable ts are skipped; none -> None."""
    out = []
    for line in data.decode("utf-8").split("\n"):
        try:
            ts = json.loads(line).get("ts") if line.strip() else None
            out.append(datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")))
        except (ValueError, AttributeError, TypeError):
            continue
    return (min(out), max(out)) if out else None


def _merged(old, new):
    """Bytes of both ledgers in time order (older file first), or raise RuntimeError naming overlapping spans."""
    a, b = _span(old), _span(new)
    if a and b and a[0] <= b[1] and b[0] <= a[1]:
        raise RuntimeError(f"docs/{OLD_LEDGER} spans {a[0].isoformat()}..{a[1].isoformat()} and docs/{LEDGER} spans {b[0].isoformat()}..{b[1].isoformat()}: "
                           "the two overlap; merge them by hand (nothing changed)")
    first, second = (new, old) if a and b and b[1] < a[0] else (old, new)
    return first + (b"" if not first or first.endswith(b"\n") else b"\n") + second


def pending(root):
    docs = Path(root) / "docs"
    return (docs / OLD_LEDGER).is_file() or (docs / OLD_LOCK).is_file() or _stale(_lines(docs))


def plan(root):
    docs = Path(root) / "docs"
    old, new, lock, data = docs / OLD_LEDGER, docs / LEDGER, docs / OLD_LOCK, docs / DATA
    lines = []
    if old.is_file() and new.is_file():
        try:
            _merged(old.read_bytes(), new.read_bytes())
        except RuntimeError as ex:
            return [f"refuse: {ex}"]
        lines.append(f"merge docs/{OLD_LEDGER} into docs/{LEDGER} by ts (disjoint spans), then remove it")
    elif old.is_file():
        lines.append(f"move docs/{OLD_LEDGER} -> docs/{LEDGER}")
    if lock.is_file():
        lines.append(f"remove docs/{OLD_LOCK} (retired; docs/{PRIVATE}/{LOCK_IGNORE_LINE} is created on demand)")
    if data.is_dir():
        others = sorted(p.name for p in data.iterdir() if p not in (old, lock))
        lines.append(f"keep docs/{DATA}/: {len(others)} other file(s) ({', '.join(others[:5])}), tracked from now on: move them out first" if others
                     else f"remove docs/{DATA}/ (empty after the moves)")
    ign = _lines(docs)
    if _stale(ign):
        steps = ([f"drop `{OLD_IGNORE_LINE}`"] if OLD_IGNORE_LINE in ign else []) + ([f"add `{LOCK_IGNORE_LINE}`"] if LOCK_IGNORE_LINE not in ign else [])
        lines.append(f"docs/{IGNORE}: " + ", ".join(steps))
    if lines and (docs / PRIVATE / ".git").exists():
        lines.append(f"commit docs/{LEDGER} and docs/{IGNORE} in the docs/{PRIVATE} repo")
    return lines


def apply(root):
    docs = Path(root) / "docs"
    old, new, lock, data, ignore = docs / OLD_LEDGER, docs / LEDGER, docs / OLD_LOCK, docs / DATA, docs / IGNORE
    new_bytes = new.read_bytes() if old.is_file() and new.is_file() else None
    ledger = old.read_bytes() if old.is_file() else None
    if new_bytes is not None:
        ledger = _merged(ledger, new_bytes)  # refuses on overlap before anything changes
    lock_bytes = lock.read_bytes() if lock.is_file() else None
    ign_bytes = ignore.read_bytes() if ignore.is_file() else None
    data_existed = data.is_dir()
    moved = False
    old_bytes = old.read_bytes() if old.is_file() else None
    try:
        if new_bytes is not None:
            tmp = new.with_name(f"{new.name}.merge.tmp")
            tmp.write_bytes(ledger)
            _paths.replace(tmp, new)
            moved = True
            old.unlink()
        elif ledger is not None:
            _paths.replace(old, new, drop_tmp=False)  # same directory tree: a rename, the bytes stay
            moved = True
        if lock_bytes is not None:
            lock.unlink()
        ign = _lines(docs)
        if _stale(ign):
            ignore.write_text("".join(f"{ln}\n" for ln in _rewritten(ign)), encoding="utf-8", newline="\n")
        if data.is_dir() and not any(data.iterdir()):
            data.rmdir()
        err = _verify(root, ledger)
        if err:
            raise RuntimeError(f"verify failed: {err}")
    except BaseException as ex:
        if data_existed:
            data.mkdir(exist_ok=True)
        if new_bytes is not None and moved:
            old.write_bytes(old_bytes)
            new.write_bytes(new_bytes)
        elif moved and new.is_file():
            _paths.replace(new, old, drop_tmp=False)
        if lock_bytes is not None and not lock.exists():
            lock.write_bytes(lock_bytes)
        if ign_bytes is not None:
            ignore.write_bytes(ign_bytes)
        raise RuntimeError(f"ledger move restored: {ex}") from ex
    _commit(docs / PRIVATE)


def _commit(repo):
    """Commit the moved ledger, the rewritten ignore file and the deletion of the retired ledger and lock the repo tracked (0.1.18's baseline commit holds
    them: its ignore file no longer lists `data/`) in the corpus repo, as 0.1.18 commits its merge; nothing else staged there is taken (pathspec commit).
    Other files left in data/ stay uncommitted: the plan says move them out first. No repo or nothing changed -> no commit.
    After verify, outside the restore: the end state already holds, so a failed commit is reported, not rolled back (the docs-snap hook commits it at the next Stop)."""
    if not (repo / ".git").exists():
        return

    def git(*args):
        r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8")
        if r.returncode:
            raise RuntimeError(f"ledger moved and verified; git {' '.join(args[:2])} in docs/{PRIVATE} failed, commit by hand: {r.stderr.strip()[-300:]}")
        return r.stdout

    retired = [Path(p).relative_to(PRIVATE).as_posix() for p in (OLD_LEDGER, OLD_LOCK)]
    removed = [p for p in git("ls-files", "--", *retired).split() if not (repo / p).exists()]
    paths = [p for p in (Path(LEDGER).name, Path(IGNORE).name) if (repo / p).exists()] + removed

    if not paths or not git("status", "--porcelain", "--", *paths).strip():
        return
    git("add", "-A", "--", *paths)
    git("commit", "-q", "-m", f"docs: project ledger moved to {Path(LEDGER).name} (migration 0.1.19_data_dotfile)", "--", *paths)
