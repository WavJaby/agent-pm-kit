#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Move a document, data file or directory and rewrite every reference. Dry-run by default.

Move and rewrite are one operation: a hand move left `docs/model-workers-inventory.md` named with authority by documents nobody updated.

One rule for every reference, any suffix, inbound or outbound: resolve the token before the move (the way docs_drift does: relative to the citing file, then docs-relative, then root-relative); it must name an existing file or directory. Map that target and the citing file through the moves; if the token as written still resolves to the mapped target from the citing file's new place, it stays, else it is rewritten in the form it was written in (relative stays relative, docs-relative stays docs-relative, `docs/...` stays root-relative).
=> a whole tree moved together keeps every link inside it unchanged; a moved file's links out of the tree follow its new depth; a token naming nothing that exists (another repo's path, a skill's own `references/`) is never touched.

Tokens: a link target `[text](path)`, or a whole backticked span `` `path/with/slash` `` (optional `#anchor` / `:line` tail). A backticked single segment (`plan`, `data/`, `doc.md`) is a word, not a citation -- rewritten only when the move renames its target's basename, since a bare basename otherwise still resolves by name. A doc under `docs/.agent/archive/` is a verbatim copy: only tokens whose target moves are rewritten there.

`--archive DOC...` retires instead: each target is the doc's mirrored path under docs/.agent/archive/ (`.agent/plan/x/a.md` -> `.agent/archive/plan/x/a.md`), a directory moving whole; kind and status stay, the path is the retirement. Refused: a doc outside docs/.agent/, one already archived, a target that exists.

The ledger (docs/.agent/.ledger.jsonl) is a citation store too: its `node` / `at` / `nodes` fields naming a moved doc or `doc#id` anchor are rewritten in place under the ledger lock, so one move updates every citation. In place, not an appended `moved` row: every reader (docs_state, the hooks) would otherwise have to replay the mapping. The rows' content is unchanged; the docs/.agent repo keeps the old text.

A rename is riskier than a move: `PLAN.md`, `README.md` and `EVIDENCE.md` each name six or more files in a corpus, so a bare mention cannot be attributed and the move refuses unless --allow-basename-change.

Default: dry-run
"""

from __future__ import annotations

import argparse
import json
import os
import posixpath
import re
import shutil
import sys
from pathlib import Path

from _project import ARCHIVE, LEDGER, PRIVATE, is_archived, ledger_lock, read_ledger, repo_root

# Everything that can name a document, not only prose: a gate manifest or a script comment citing an evidence file is a reference like any other.
SCAN = ("docs", "scripts", "CLAUDE.md", "AGENTS.md")
SUFFIXES = {".md", ".py", ".json", ".txt"}
LINK = re.compile(r"(\]\()([^)\s]+)(\))")
SPAN = re.compile(r"(`)([^`\n]+)(`)")
PATH_TOKEN = re.compile(r"([A-Za-z0-9_./-]+)((?:#|:)[^`\s]*)?")
EXTERNAL = re.compile(r"[a-z][a-z0-9+.-]*:|#|/|<")  # URL, in-page anchor, absolute path, placeholder


def _files(root: Path) -> list[Path]:
    out: list[Path] = []
    for entry in SCAN:
        target = root / entry
        if target.is_file():
            out.append(target)
        elif target.is_dir():
            out += [p for p in target.rglob("*")
                    if p.is_file() and not {".uv-cache", ".git"} & set(p.parts) and p.suffix in SUFFIXES]
    return sorted(out)


def _read(path: Path) -> str | None:
    """Text with line endings as stored (newline=""): a rewrite must not turn CRLF files into LF or back."""
    try:
        with open(path, encoding="utf-8", newline="") as f:
            return f.read()
    except (OSError, UnicodeDecodeError):
        return None


def _within(path: str, base: str) -> bool:
    return path == base or path.startswith(base + "/")


class _Moves:
    """Repo-relative posix (old, new) pairs; answers where a pre-move path goes and what exists after."""

    def __init__(self, root: Path, pairs: list[tuple[str, str]]):
        self.root = root
        self.pairs = [(posixpath.normpath(f"docs/{o}"), posixpath.normpath(f"docs/{n}")) for o, n in pairs]

    def after(self, path: str) -> str:
        for old, new in sorted(self.pairs, key=lambda p: -len(p[0])):
            if _within(path, old):
                return new + path[len(old):]
        return path

    def exists_before(self, path: str) -> bool:
        return (self.root / path).exists()

    def exists_after(self, path: str) -> bool:
        for old, new in sorted(self.pairs, key=lambda p: -len(p[1])):
            if _within(path, new):
                return (self.root / (old + path[len(new):])).exists()
        if any(_within(new, path) for _, new in self.pairs):
            return True  # a parent directory of a destination is created by the move
        if any(_within(path, old) for old, _ in self.pairs):
            return False
        return (self.root / path).exists()


def _resolve(citing_dir: str, name: str, exists) -> tuple[str, str] | None:
    """(form, repo-relative target) of the first candidate that exists; order as docs_drift._resolve. None = names nothing here."""
    for form, cand in (("rel", posixpath.join(citing_dir, name)), ("docs", posixpath.join("docs", name)), ("root", name)):
        cand = posixpath.normpath(cand)
        if cand != ".." and not cand.startswith("../") and exists(cand):
            return form, cand
    return None


def _retarget(name: str, old_dir: str, new_dir: str, moves: _Moves, *, archive: bool, word: bool) -> str | None:
    """New spelling of path token `name` cited from old_dir (pre-move) / new_dir (post-move), or None to leave it."""
    hit = _resolve(old_dir, name.rstrip("/") or name, moves.exists_before)
    if not hit:
        return None
    form, target = hit
    goal = moves.after(target)
    if (archive or word) and goal == target:
        return None
    if word and posixpath.basename(goal) == posixpath.basename(target):
        return None
    now = _resolve(new_dir, name.rstrip("/") or name, moves.exists_after)
    if now and now[1] == goal:
        return None
    if form == "rel":
        spelled = posixpath.relpath(goal, new_dir or ".")
        if name.startswith("./") and not spelled.startswith("../"):
            spelled = "./" + spelled
    elif form == "docs" and _within(goal, "docs"):
        spelled = posixpath.relpath(goal, "docs")
    else:
        spelled = goal
    return spelled + ("/" if name.endswith("/") and not spelled.endswith("/") else "")


def _rewrite(text: str, old_dir: str, new_dir: str, moves: _Moves, *, archive: bool) -> tuple[str, int]:
    """Rewrite every link target and backticked path in `text`; dirs are repo-relative. -> (text, references rewritten)."""
    hits = 0

    def token(raw: str, link: bool) -> str | None:
        if link:
            if EXTERNAL.match(raw):
                return None
            path, _, anchor = raw.partition("#")
            tail = f"#{anchor}" if anchor else ""
        else:
            m = PATH_TOKEN.fullmatch(raw)
            if not m or raw.startswith("/"):
                return None
            path, tail = m.group(1), m.group(2) or ""
        if not path or path in {".", ".."}:
            return None
        new = _retarget(path, old_dir, new_dir, moves, archive=archive, word=not link and "/" not in path.rstrip("/"))
        return None if new is None else new + tail

    def sub(m: re.Match, link: bool) -> str:
        nonlocal hits
        new = token(m.group(2), link)
        if new is None or new == m.group(2):
            return m.group(0)
        hits += 1
        return f"{m.group(1)}{new}{m.group(3)}"

    text = LINK.sub(lambda m: sub(m, True), text)
    text = SPAN.sub(lambda m: sub(m, False), text)
    return text, hits


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("moves", nargs="+", metavar="OLD:NEW",
                        help="docs-relative source and destination, e.g. vram-accounting.md:reference/vram-accounting.md; with --archive: DOC only")
    parser.add_argument("--archive", action="store_true",
                        help="each argument is a docs-relative doc or directory under .agent/, moved to its mirrored path under .agent/archive/")
    parser.add_argument("--allow-basename-change", action="store_true",
                        help="the basename changes and its bare mentions were read; none means this document")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan and changes nothing")
    args = parser.parse_args()
    pairs: list[tuple[str, str]] = []
    for move_ in args.moves:
        if args.archive:
            pairs.append(archive_pair(move_))
            continue
        old, _, new = move_.partition(":")
        if not new:
            raise SystemExit(f"'{move_}' is not OLD:NEW")
        pairs.append((old, new))
    move(repo_root(), pairs, write=args.write, allow_basename_change=args.allow_basename_change)
    if not args.write:
        print("\nDry run. Nothing changed. Pass --write to apply.")
    return 0


def archive_pair(doc: str) -> tuple[str, str]:
    """Docs-relative DOC -> (DOC, its mirrored archive path). Outside PRIVATE or already archived -> SystemExit; existence is move's check."""
    doc = posixpath.normpath(doc.replace("\\", "/"))
    if not doc.startswith(PRIVATE + "/"):
        raise SystemExit(f"'{doc}' is not under {PRIVATE}/; --archive retires private docs only")
    if is_archived(doc):
        raise SystemExit(f"'{doc}' is already under {ARCHIVE}/")
    return doc, f"{ARCHIVE}/{doc[len(PRIVATE) + 1:]}"


def _ledger_rows(rows: list[dict], moves: _Moves) -> int:
    """Rewrite each row's `node` / `at` (str) and `nodes` (list) naming a moved doc or `doc#anchor`, in place. -> fields changed."""
    def mapped(node):
        if not isinstance(node, str):
            return node
        path, sep, anchor = node.partition("#")
        return moves.after(f"docs/{path}")[len("docs/"):] + sep + anchor
    changed = 0
    for row in rows:
        for key in ("node", "at"):
            if key in row and (new := mapped(row[key])) != row[key]:
                row[key], changed = new, changed + 1
        if isinstance(row.get("nodes"), list):
            new = [mapped(n) for n in row["nodes"]]
            changed += sum(a != b for a, b in zip(new, row["nodes"]))
            row["nodes"] = new
    return changed


def _rewrite_ledger(docs: Path, moves: _Moves) -> None:
    """Under the ledger lock: re-read, rewrite, replace via temp file. The dispatch hook appends without the lock, so the file's size is
    re-checked just before the replace and the pass repeats if a row arrived; the window left is one stat + one rename."""
    ledger = docs / LEDGER
    with ledger_lock(docs):
        while True:
            size = ledger.stat().st_size
            rows = read_ledger(ledger)
            if not _ledger_rows(rows, moves):
                return
            tmp = ledger.with_name(f".{ledger.name}.{os.getpid()}.tmp")
            tmp.write_text("".join(f"{json.dumps(r, ensure_ascii=False)}\n" for r in rows), encoding="utf-8", newline="")
            if ledger.stat().st_size == size:
                os.replace(tmp, ledger)
                return
            tmp.unlink()


def move(root: Path, pairs: list[tuple[str, str]], *, write: bool, allow_basename_change: bool = False, say=print) -> int:
    """Move docs-relative OLD -> NEW pairs under root/docs together and rewrite every reference; write False = report only. -> references rewritten.
    Invalid pair -> SystemExit before anything changes. Pairs are applied as one move (each token resolved once against the whole mapping). The one mover:
    docs migrations import this, never a second copy."""
    ROOT, DOCS = root, root / "docs"
    for old, new in pairs:
        if not (DOCS / old).exists():
            raise SystemExit(f"docs/{old} does not exist")
        if (DOCS / new).exists():
            raise SystemExit(f"docs/{new} already exists; refusing to overwrite")
        # Only an ambiguous *old* basename makes a rename unsafe: a distinctive name has one referent, so its bare mentions are rewritten.
        if Path(old).name != Path(new).name and not allow_basename_change:
            twins = [p for p in DOCS.rglob(Path(old).name) if ".uv-cache" not in p.parts]
            if len(twins) > 1:
                bare = sorted({p.relative_to(ROOT).as_posix() for p in _files(root)
                               if re.search(rf"`{re.escape(Path(old).name)}`", _read(p) or "")})
                raise SystemExit(
                    f"'{old}:{new}' renames, and `{Path(old).name}` names {len(twins)} files here "
                    "-- a bare mention cannot be attributed, so it cannot be rewritten safely.\n"
                    f"{len(bare)} file(s) mention it barely; read them, and pass "
                    "--allow-basename-change if none of them means this document:\n  "
                    + "\n  ".join(bare[:12]))

    moves = _Moves(root, pairs)
    edits: dict[Path, str] = {}
    total = 0
    for citing in _files(root):
        text = _read(citing)
        if text is None:
            continue
        rel = citing.relative_to(ROOT).as_posix()
        archive = citing.suffix == ".md" and rel.startswith("docs/") and is_archived(rel[len("docs/"):])
        new, count = _rewrite(text, posixpath.dirname(rel), posixpath.dirname(moves.after(rel)), moves, archive=archive)
        if count:
            edits[citing] = new
            total += count
            say(f"  {rel}: {count} reference(s)")

    ledger = DOCS / LEDGER
    ledger_hits = _ledger_rows(read_ledger(ledger), moves) if ledger.is_file() else 0
    if ledger_hits:
        say(f"  docs/{LEDGER}: {ledger_hits} node field(s)")
    say(f"\n{len(pairs)} file(s) to move, {total} reference(s) to rewrite in {len(edits)} file(s):")
    for old, new in pairs:
        say(f"  docs/{old} -> docs/{new}")
    if not write:
        return total

    # References first: a rewrite that fails leaves every path still pointing at a file that is still there.
    for path, text in edits.items():
        with open(path, "w", encoding="utf-8", newline="") as f:
            f.write(text)
    for old, new in pairs:
        (DOCS / new).parent.mkdir(parents=True, exist_ok=True)
        shutil.move(DOCS / old, DOCS / new)
    if ledger_hits:
        _rewrite_ledger(DOCS, moves)
    if ledger_hits:
        _rewrite_ledger(DOCS, moves)
    say(f"\nRewrote {total} reference(s), moved {len(pairs)} file(s). "
        "Run the drift gate to confirm nothing dangles.")
    return total


if __name__ == "__main__":
    sys.exit(main())
