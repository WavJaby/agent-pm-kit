#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Install, verify and remove the project-docs pre-commit gate. Read-only unless --init or --uninstall.

A pre-commit gate is the one place that can stop an agent-facing note reaching the repository, and it is also the easiest thing in this whole mechanism to have silently absent: git hooks are per-clone, never committed, and gone the moment someone clones fresh. Nothing reports that. So this is checkable, and the Stop hook checks it.

**The gate is a marked block, not a file of its own.** `.git/hooks/pre-commit` is one file per repository, shared with other tools (code-review-graph, knowledge-graph, husky). --init adds the block to a shell hook (creates `#!/bin/sh` when there is none) and leaves the rest of the file byte for byte; --uninstall removes only the block, and deletes a file left with nothing but its shebang. The block calls the launcher, which runs the plugin root the last session start recorded, so it survives a plugin upgrade. A copy would be a second version that ages; a symlink needs privileges this platform does not reliably grant.

! `core.hooksPath`, if a project sets it, makes git ignore `.git/hooks` entirely. Installing there would then be invisible and would look installed. This checks for it and installs into whichever directory git is actually reading.

! A pre-commit that is not a shell script (the pre-commit framework's Python hook) cannot take a shell block: --init refuses and says what to wire by hand. A failing hook above the block still stops the commit with its own status: the block's first line checks it before the gate runs.

Default: read-only
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path

from _project import PRIVATE, _git_run, git, repo_root, to_host

BEGIN = "# >>> project-docs pre-commit >>>"
END = "# <<< project-docs pre-commit <<<"
# The block text. hooks/notes-stop-core.mjs GATE_BLOCK must equal it (tests/test_parity.py holds them equal).
# No backticks and no `${` in it: the JS copy is a template literal.
BLOCK = """# >>> project-docs pre-commit >>>
# do not edit: git_hooks.py --init rewrites this block; git commit --no-verify skips the gate for one commit
pd=$?; [ "$pd" -eq 0 ] || exit "$pd"  # a hook above that failed stops the commit with its own status
[ -f "$HOME/.agent-pm-kit/launch.mjs" ] || { echo 'project-docs gate: ~/.agent-pm-kit/launch.mjs missing; enable agent-pm-kit in a Claude session, or run git_hooks.py --uninstall' >&2; exit 1; }
node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@" || exit $?
# <<< project-docs pre-commit <<<
"""
FRESH = "#!/bin/sh\n" + BLOCK
LEGACY_LINE = "# project-docs:pre-commit-shim"  # the whole-file shim of 0.1.17 and older, on line 2; migrations/0.1.18_precommit_block.py converts it
CHAINED = "pre-commit.project-docs-chained"  # 0.1.17's renamed foreign hook; --init and that migration fold it back into pre-commit
SHELL = re.compile(r"#!\s*(?:\S*/)?(?:env\s+(?:-\S+\s+)*)?(?:sh|bash|dash|zsh|ksh)(?:\s|$)")


class GateError(Exception):
    """A refusal: the message is the cause and the fix, printed as is."""


def hooks_dir(repo: Path) -> Path:
    """Directory git reads hooks from: `core.hooksPath` (any config scope), else `<common dir>/hooks`. One git spawn (was two, ~100 ms each): `rev-parse --git-path` resolves worktrees and relative or global hooksPath.

    No repository (rc 128, e.g. an empty `.git` dir): `.git/hooks`.
    """
    out = (git(repo, "rev-parse", "--git-path", "hooks") or "").strip()
    if not out:
        return repo / ".git" / "hooks"
    p = Path(to_host(repo, out))  # a WSL runner prints a linked worktree's hooks dir as a POSIX path
    return p if p.is_absolute() else repo / p


def corpus_ignored(repo: Path) -> bool:
    """Is docs/.agent/ kept out of git? Probes a file under it: one `/docs/.agent/` line covers the tree; the old `docs/.agent/hidden-note/` line does not.

    The gate stops an unextracted marker reaching a commit, and that is worth nothing if the **notes tree itself** is committed -- they are the agent-facing half in full. Measured on a fresh project: `extract --write` created the notes tree and the very next `git add -A` committed it, because a new repo has no reason to ignore a directory it has never seen.
    """
    try:  # the bare transport, not git(): check-ignore refuses git()'s --literal-pathspecs (rc 128)
        return _git_run(repo, "check-ignore", "-q", f"docs/{PRIVATE}/x").returncode == 0
    except OSError:
        return False


def exclude_file(repo: Path) -> Path:
    """`$(git rev-parse --git-common-dir)/info/exclude` of repo: one file for the main checkout and every worktree."""
    common = git(repo, "rev-parse", "--git-common-dir")
    if not common:
        raise GateError(f"{repo}: no git common dir, cannot write info/exclude")
    return (repo / common.strip()).resolve() / "info" / "exclude"


def ignore_corpus(repo: Path) -> str | None:
    """Append `/docs/.agent/` to `$(git rev-parse --git-common-dir)/info/exclude` unless git already ignores the corpus (by any rule, e.g. a `.gitignore` `docs/`). Existing lines never edited. -> what changed, None = nothing.

    info/exclude, not .gitignore: no tracked-file write (a dispatch-only project sees nothing in its diff), shared by every worktree, honoured by `git check-ignore` (leak gate `visibility`).
    Per clone -> a fresh clone has no line; `git_hooks.py --check` (leaky) and drift `visibility` report it, `docs_state.py init` / `--init` re-adds it. Existing .gitignore lines stay.
    """
    if corpus_ignored(repo):
        return None
    target = exclude_file(repo)
    target.parent.mkdir(parents=True, exist_ok=True)
    existing = _read(target) or ""  # bytes as they are: CRLF lines stay CRLF
    lead = "" if not existing or existing.endswith("\n") else "\n"
    _write(target, f"{existing}{lead}# Private project-docs corpus (agent-facing): never shipped.\n/docs/{PRIVATE}/\n")
    return f"added `/docs/{PRIVATE}/` to {target.as_posix()}"


def _read(path: Path) -> str | None:
    """File as text, no newline translation: a foreign hook comes back byte for byte. None: no file."""
    return path.read_bytes().decode("utf-8", "surrogateescape") if path.is_file() else None


def _write(path: Path, text: str) -> None:
    path.write_bytes(text.encode("utf-8", "surrogateescape"))


def _legacy(text: str) -> bool:
    """The old whole-file shim. Its marker counts on the first three lines only: a foreign hook that quotes it further down is not ours."""
    return any(line.startswith(LEGACY_LINE) for line in text.split("\n", 3)[:3])


def _span(text: str) -> tuple[int, int] | None:
    """(start, end) of the gate in text: the exact block, else an edited one from its BEGIN line to its END line. None: absent."""
    k = text.find(BLOCK)
    if k >= 0:
        return k, k + len(BLOCK)
    b = text.find(BEGIN)
    if b < 0:
        return None
    e = text.find(END, b)
    if e < 0:
        raise GateError(f"`{BEGIN}` has no `{END}` after it: delete both marker lines and what lies between them by hand, then re-run --init")
    nl = text.find("\n", e)
    return b, (len(text) if nl < 0 else nl + 1)


def _trailing_exit(text: str) -> int | None:
    """Offset of a top-level `exit` that ends the hook (only blank or comment lines after it), else None.

    The block goes above it: after an `exit` the block would never run, and the gate would vanish silently.
    """
    lines = text.split("\n")
    starts, pos = [], 0
    for line in lines:
        starts.append(pos)
        pos += len(line) + 1
    for i in range(len(lines) - 1, -1, -1):
        line = lines[i]
        if line.strip() and not line.lstrip().startswith("#"):
            return starts[i] if re.match(r"exit(\s|;|$)", line) else None
    return None


def _is_shell(text: str) -> bool:
    first = text.split("\n", 1)[0]
    return not first.startswith("#!") or SHELL.match(first) is not None


def compose(target: Path, pre: str | None, folded: str | None) -> tuple[str, list[str]]:
    """(text pre-commit must hold, what changes). Pure: writes nothing; raises GateError to refuse.

    The hook to keep is the chained one of the old layout if present (it ran first before), else pre-commit itself, unless pre-commit is the old shim (all of it ours, dropped).
    """
    if folded is not None and pre is not None and not _legacy(pre):
        raise GateError(f"{CHAINED} and {target.name} both hold a hook: merge them by hand, then delete {CHAINED}")
    legacy = pre is not None and _legacy(pre)
    base = folded if folded is not None else ("" if pre is None or legacy else pre)
    notes = []
    if legacy:
        notes.append(f"old shim in {target} replaced by the block")
    if folded is not None:
        notes.append(f"{CHAINED} folded in above the block; it runs first")
    if base.strip() == "":
        if not notes:
            notes.append(f"created {target}")
        return FRESH, notes
    if not _is_shell(base):
        first = base.split("\n", 1)[0]
        raise GateError(f"{target} is not a shell script ({first}), so the gate cannot be added to it: have that tool run `node ~/.agent-pm-kit/launch.mjs pre-commit` itself, or leave the gate out of this repository")
    span = _span(base)
    if span is None:
        at = _trailing_exit(base)
        at = len(base) if at is None else at
        notes.append(f"block added to {target}" + (" above its trailing exit" if at < len(base) else ""))
        return base[:at] + "\n" + BLOCK + base[at:], notes
    s, e = span
    new = base[:s] + BLOCK + base[e:]
    notes.append(f"{target}: block {'already current' if new == base else 'rewritten'}")
    return new, notes


def classify(text: str | None, chained: bool) -> str:
    """ok | missing | foreign | stale for pre-commit text (None: no file).

    hooks/notes-stop-core.mjs gateStatus repeats these tests in this order: one answer for --init and the Stop check.
    """
    if text is None:
        return "stale" if chained else "missing"
    if BLOCK in text:
        return "stale" if chained else "ok"
    return "stale" if (BEGIN in text or _legacy(text) or chained) else "foreign"


def state(repo: Path) -> tuple[str, str]:
    """(ok|missing|foreign|stale|leaky, one-line detail)."""
    directory = hooks_dir(repo)
    target = directory / "pre-commit"
    status = classify(_read(target), (directory / CHAINED).exists())
    if status == "missing":
        return status, f"no pre-commit in {directory}"
    if status == "foreign":
        return status, f"{target} has no project-docs block (--init adds one)"
    if status == "stale":
        return status, f"{target} holds an older gate (old shim, edited block or leftover {CHAINED}); re-run --init"
    if not corpus_ignored(repo):
        return "leaky", f"the gate is installed but docs/{PRIVATE}/ is not gitignored"
    return "ok", f"{target} -> node ~/.agent-pm-kit/launch.mjs pre-commit"


def legacy_pending(repo: Path) -> bool:
    """The old shim is in pre-commit, or its chained hook is left beside it: what migration 0.1.18_precommit_block converts."""
    directory = hooks_dir(repo)
    text = _read(directory / "pre-commit")
    return (text is not None and _legacy(text)) or (directory / CHAINED).exists()


def plan(repo: Path) -> list[str]:
    """Dry run of install(): what it would change; a refusal comes back as a line. Writes nothing."""
    directory = hooks_dir(repo)
    target, chained = directory / "pre-commit", directory / CHAINED
    try:
        return compose(target, _read(target), _read(chained))[1]
    except GateError as e:
        return [f"refused: {e}"]


def install(repo: Path) -> list[str]:
    """Add or update the gate in pre-commit. Returns the changes; raises GateError to refuse.

    A failed write or verify is undone before the error propagates.
    """
    directory = hooks_dir(repo)
    target, chained = directory / "pre-commit", directory / CHAINED
    pre, folded = _read(target), _read(chained)
    new, notes = compose(target, pre, folded)
    if new == pre and folded is None:
        return notes
    try:
        directory.mkdir(parents=True, exist_ok=True)
        _write(target, new)
        # Git skips a hook without the execute bit on POSIX, silently: "the gate does not run" would read as "no gate".
        os.chmod(target, os.stat(target).st_mode | 0o111)
        if folded is not None:
            chained.unlink()
        status = classify(_read(target), chained.exists())
        if status != "ok":
            raise GateError(f"verify failed: {target} reads back as {status}")
    except Exception:
        if pre is None:
            target.unlink(missing_ok=True)
        else:
            _write(target, pre)
        if folded is not None:
            _write(chained, folded)
        raise
    return notes + [f"installed {target} -> node ~/.agent-pm-kit/launch.mjs pre-commit"]


def remove(repo: Path) -> list[str]:
    """Delete the gate block and nothing else. Refuses a hook without the block, and a chained hook left from the old layout."""
    directory = hooks_dir(repo)
    target, chained = directory / "pre-commit", directory / CHAINED
    text = _read(target)
    if text is None:
        return [f"no pre-commit in {directory}: nothing to remove"]
    if chained.exists():
        raise GateError(f"{CHAINED} is left over from the old layout: run `git_hooks.py --init` first (it folds that hook into the block), then --uninstall")
    span = _span(text)
    if span is None:
        if _legacy(text):  # the old whole-file shim: every byte of it is ours
            target.unlink()
            return [f"removed {target} (old whole-file shim)"]
        raise GateError(f"{target} has no project-docs block: not installed by this tool, nothing removed")
    s, e = span
    if s > 0 and text[s - 1] == "\n":  # the newline --init put in front of the block goes with it
        s -= 1
    rest = text[:s] + text[e:]
    lines = [line for line in rest.split("\n") if line.strip()]
    if not lines or (len(lines) == 1 and lines[0].startswith("#!")):
        target.unlink()
        return [f"removed {target}: nothing else was in it"]
    _write(target, rest)
    return [f"removed the project-docs block from {target}"]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--init", action="store_true", help="add the gate block to pre-commit (created if absent); another shell hook keeps its body, the block goes after it")
    ap.add_argument("--uninstall", action="store_true", help="remove the gate block; a file left with only its shebang is deleted")
    ap.add_argument("--check", action="store_true", help="exit 1 unless the gate is installed")
    args = ap.parse_args()

    repo = repo_root()
    try:
        if args.init:
            for line in install(repo):
                print(line)
            added = ignore_corpus(repo)
            if added:
                print(added)
            return 0
        if args.uninstall:
            for line in remove(repo):
                print(line)
            return 0
    except GateError as e:
        print(f"refusing: {e}")
        return 1
    status, detail = state(repo)
    print(f"pre-commit gate: {status} -- {detail}")
    if status != "ok":
        print(f'  install it: uv run "{Path(__file__).resolve()}" --init')
    return 1 if (args.check and status != "ok") else 0


if __name__ == "__main__":
    sys.exit(main())
