# SPDX-License-Identifier: MIT
"""0.1.21: the notes-context hook log stays out of the docs snapshot in existing corpora.

docs/.agent/.gitignore gains `.hook-log*` (_project.py PRIVATE_IGNORE, written by docs_state.py init for new corpora). A tracked .hook-log / .hook-log.1 leaves the index (git rm --cached: the files stay on disk, history keeps the old blobs).
The ignore line alone does not untrack: docs-snap runs `git add -A`, so a tracked log is committed on every Stop that follows a write.
pending: the ignore file lacks the line, or the corpus repo tracks a log file. plan: the steps; `refuse:` while the corpus index holds staged work.
apply: refuses with nothing changed while the index holds staged work (the Stop hook commits that work). Else: append the line (endings kept), untrack, verify (line present, both names ignored, none tracked, the untracked files on disk); any failure -> ignore bytes and index entries restored, raise.
Then commit .gitignore and the untrack in the docs/.agent repo, without pathspec: `commit -- <path>` records nothing for a path removed from the index.
"""
import subprocess, sys
from pathlib import Path

VERSION = "0.1.21"
SCOPE = "project"
SUMMARY = "Corpus .gitignore ignores `.hook-log*`; the tracked notes-context hook log (.hook-log, .hook-log.1) leaves the docs/.agent index and stays on disk."
WHILE_PENDING = "the docs snapshot commits the notes-context hook log (docs/.agent/.hook-log) on every Stop that follows a write."

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"))
from _project import PRIVATE, read_doc, write_doc  # noqa: E402  the corpus dir name; the newline-keeping doc read/write every tool uses

IGNORE = f"{PRIVATE}/.gitignore"  # docs-relative, written by _project.init_private_repo
LINE = ".hook-log*"  # the PRIVATE_IGNORE entry: covers both logs below
LOGS = (".hook-log", ".hook-log.1")  # lib/paths.mjs hookLog and its one rotation
MESSAGE = "docs: notes hook log ignored and untracked (migration 0.1.21_hook_log_ignore)"


def _git(repo, *args, check=True):
    r = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8")
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args[:2])} in docs/{PRIVATE}: exit {r.returncode}: {r.stderr.strip()[-300:]}")
    return r


def _has_line(f):
    return f.is_file() and LINE in (ln.strip() for ln in read_doc(f)[0].split("\n"))


def _tracked(repo):
    """The log files the corpus repo's index tracks; no repo -> []."""
    if not (repo / ".git").exists():
        return []
    return [p for p in LOGS if _git(repo, "ls-files", "--", p).stdout.strip()]


def _staged(repo):
    """The corpus index differs from HEAD: other work is staged there."""
    r = _git(repo, "diff", "--cached", "--quiet", check=False)
    if r.returncode not in (0, 1):
        raise RuntimeError(f"git diff --cached in docs/{PRIVATE}: exit {r.returncode}: {r.stderr.strip()[-300:]}")
    return r.returncode == 1


def _ignored(repo, rel):
    r = _git(repo, "check-ignore", "-q", "--no-index", rel, check=False)
    if r.returncode not in (0, 1):
        raise RuntimeError(f"git check-ignore {rel}: exit {r.returncode}: {r.stderr.strip()[-300:]}")
    return r.returncode == 0


def _need(docs):
    """(the ignore line is missing, the log files the corpus repo tracks). An absent ignore file lacks the line too; apply creates it only when a log is tracked."""
    tracked = _tracked(docs / PRIVATE)
    missing = (not _has_line(docs / IGNORE)) if (docs / IGNORE).is_file() else bool(tracked)
    return missing, tracked


def _verify(docs, tracked):
    """None when the end state holds, else the first difference. tracked = the logs this run untracked: each must still be on disk."""
    repo = docs / PRIVATE
    if not _has_line(docs / IGNORE):
        return f"docs/{IGNORE} lacks `{LINE}`"
    for p in tracked:
        if not (repo / p).is_file():
            return f"docs/{PRIVATE}/{p} is gone from disk"
    if (repo / ".git").exists():
        for p in LOGS:
            if not _ignored(repo, p):
                return f"docs/{PRIVATE}/{p} is not ignored"
        still = _tracked(repo)
        if still:
            return f"docs/{PRIVATE} still tracks {', '.join(still)}"
    return None


def _commit(repo):
    """The .gitignore change and the untrack only. apply refused other staged work, so no pathspec is needed."""
    _git(repo, "add", "--", ".gitignore")
    if _staged(repo):
        _git(repo, "commit", "-q", "-m", MESSAGE)


def pending(root):
    missing, tracked = _need(Path(root) / "docs")
    return missing or bool(tracked)


def plan(root):
    docs = Path(root) / "docs"
    missing, tracked = _need(docs)
    if not (missing or tracked):
        return []
    repo = docs / PRIVATE
    if (repo / ".git").exists() and _staged(repo):
        return [f"refuse: docs/{PRIVATE} has staged changes; the Stop hook commits them first (nothing changed)"]
    lines = []
    if missing:
        lines.append(f"docs/{IGNORE}: add `{LINE}`")
    if tracked:
        names = ", ".join(f"docs/{PRIVATE}/{p}" for p in tracked)
        lines.append(f"untrack {names} (tracked; the files stay on disk)")
    if (repo / ".git").exists():
        lines.append(f"commit the changes in the docs/{PRIVATE} repo")
    return lines


def apply(root):
    docs = Path(root) / "docs"
    repo, f = docs / PRIVATE, docs / IGNORE
    missing, tracked = _need(docs)
    if not (missing or tracked):
        return
    git_repo = (repo / ".git").exists()
    if git_repo and _staged(repo):
        raise RuntimeError(f"docs/{PRIVATE} has staged changes: nothing changed; the Stop hook commits them, then rerun")
    raw = f.read_bytes() if f.is_file() else None
    try:
        if missing:
            text, nl = read_doc(f) if f.is_file() else ("", "\n")
            write_doc(f, text + ("" if not text or text.endswith("\n") else "\n") + f"{LINE}\n", nl)
        for p in tracked:
            _git(repo, "rm", "-q", "--cached", "--", p)
        err = _verify(docs, tracked)
        if err:
            raise RuntimeError(f"verify failed: {err}")
    except BaseException as ex:
        if raw is None:
            f.unlink(missing_ok=True)
        else:
            f.write_bytes(raw)
        if tracked:
            _git(repo, "reset", "-q", "--", *tracked)  # the index was clean, so HEAD's entries are the ones it held
        raise RuntimeError(f"ignore file and index restored: {ex}") from ex
    if git_repo:
        try:
            _commit(repo)
        except RuntimeError as ex:
            raise RuntimeError(f"applied and verified; commit by hand: {ex}") from ex
