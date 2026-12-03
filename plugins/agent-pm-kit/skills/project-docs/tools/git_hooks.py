#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Install, verify and remove the project-docs git hooks. Read-only unless --init or --uninstall.

A pre-commit gate is the one place that can stop an agent-facing note reaching the repository,
and it is also the easiest thing in this whole mechanism to have silently absent: git hooks are
per-clone, never committed, and gone the moment someone clones fresh. Nothing reports that.
So this is checkable, and the Stop hook checks it.

**What is installed is a shim, not a copy.** The logic stays in the plugin (`hooks/pre-commit`, run as the `pre-commit` entry of `lib/launch.mjs`) and the file in `.git/hooks/` only calls the launcher, which runs the plugin root the last session start recorded, so the shim survives a plugin upgrade or move. A copy would be a second version that ages -- exactly the defect the corpus rules exist to prevent -- and a symlink needs privileges this platform does not reliably grant.

! `core.hooksPath`, if a project sets it, makes git ignore `.git/hooks` entirely. Installing
there would then be invisible and would look installed. This checks for it and installs into
whichever directory git is actually reading.

Another tool's pre-commit (code-review-graph, husky, ...) is chained, never replaced: --init renames it to `pre-commit.project-docs-chained` beside the shim, the shim runs it first and stops on its failure, then runs the gate. --uninstall puts it back unchanged.

Default: read-only
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

from _project import NOTES as NOTES_REL, repo_root

REPO = repo_root()
NOTES = REPO / "docs" / NOTES_REL
MARK = "project-docs:pre-commit-shim"
CHAINED = "pre-commit.project-docs-chained"  # the foreign hook --init found, renamed (mode and bytes kept); the shim runs it first
# Fixed text, no path: lib/launch.mjs resolves the plugin root at run time, so this never goes stale on a plugin move. The guard names the fix when the launcher is gone; without it every commit dies with an opaque node error.
SHIM = """#!/bin/sh
# project-docs:pre-commit-shim -- installed by `git_hooks.py --init`; do not edit. `git commit --no-verify` skips the gate for one commit.
c="$(dirname "$0")/pre-commit.project-docs-chained"; if [ -f "$c" ]; then "$c" "$@" || exit $?; fi
[ -f "$HOME/.agent-pm-kit/launch.mjs" ] || { echo 'project-docs gate: $HOME/.agent-pm-kit/launch.mjs missing; enable agent-pm-kit in a Claude session, or delete .git/hooks/pre-commit' >&2; exit 1; }
exec node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@"
"""


def hooks_dir() -> tuple[Path, str]:
    """(directory git actually reads, why). `core.hooksPath` wins over `.git/hooks`."""
    configured = subprocess.run(["git", "config", "--get", "core.hooksPath"],
                                cwd=REPO, capture_output=True, text=True).stdout.strip()
    if configured:
        p = Path(configured)
        return (p if p.is_absolute() else REPO / p), "core.hooksPath"
    common = subprocess.run(["git", "rev-parse", "--git-common-dir"],
                            cwd=REPO, capture_output=True, text=True).stdout.strip() or ".git"
    p = Path(common)
    return (p if p.is_absolute() else REPO / p) / "hooks", "git-common-dir"


def notes_ignored() -> bool:
    """Is the notes tree kept out of git?

    The gate stops an unextracted marker reaching a commit, and that is worth nothing if the
    **stubs themselves** are committed -- they are the agent-facing half in full. Measured on a
    fresh project: `extract --write` created the notes tree and the very next `git add -A`
    committed it, because a new repo has no reason to ignore a directory it has never seen.
    """
    rel = (NOTES.relative_to(REPO) / ".probe").as_posix()
    return subprocess.run(["git", "check-ignore", "-q", rel],
                          cwd=REPO, capture_output=True).returncode == 0


def ignore_notes() -> None:
    """Add the notes tree to `.gitignore`, once.

    `.gitignore` rather than `.git/info/exclude`: the tree must stay out of the repository for
    **everyone** who clones it, and an exclude file is per-clone -- the same reason the gate
    itself has to be re-installed per clone, which is the failure this is preventing.
    """
    target = REPO / ".gitignore"
    line = f"{NOTES.relative_to(REPO).as_posix()}/"
    existing = target.read_text(encoding="utf-8") if target.is_file() else ""
    if line in existing.split():
        return
    sep = "" if not existing or existing.endswith("\n") else "\n"
    target.write_text(
        f"{existing}{sep}\n# Agent-facing engineering notes (project-docs). Never shipped.\n{line}\n",
        encoding="utf-8")
    print(f"added `{line}` to .gitignore")


def state() -> tuple[str, str]:
    """(ok|missing|foreign|stale|leaky, one-line detail)."""
    directory, why = hooks_dir()
    target = directory / "pre-commit"
    if not target.exists():
        return "missing", f"no pre-commit in {directory} (chosen by {why})"
    text = target.read_text(encoding="utf-8", errors="ignore")
    if MARK not in text:
        # Someone else's hook, or the older copy-install. Never overwritten: --init chains it.
        return "foreign", f"{target} exists but was not installed by this tool (--init chains it)"
    if text != SHIM:
        return "stale", f"{target} was written by an older version of this tool; re-run --init"
    if not notes_ignored():
        return "leaky", f"the gate is installed but {NOTES.relative_to(REPO).as_posix()}/ is not gitignored"
    chain = f" (after chained {CHAINED})" if (directory / CHAINED).exists() else ""
    return "ok", f"{target} -> node ~/.agent-pm-kit/launch.mjs pre-commit{chain}"


def install() -> int:
    status, detail = state()
    directory, _ = hooks_dir()
    target, chained = directory / "pre-commit", directory / CHAINED
    if status == "foreign":
        if chained.exists():
            print(f"refusing: {detail}, and {chained} already holds a chained hook; merge them by hand")
            return 1
        target.rename(chained)  # kept as it was; the shim runs it first
        print(f"chained the existing hook: {chained} runs before the gate")
    directory.mkdir(parents=True, exist_ok=True)
    target.write_text(SHIM, encoding="utf-8", newline="\n")  # LF on every OS: git's sh reads the file
    # Git for Windows runs hooks through sh and does not need the bit, but a POSIX checkout
    # silently skips a hook that is not executable -- which reads as "the gate does not work".
    os.chmod(target, os.stat(target).st_mode | 0o111)
    print(f"installed {target} -> node ~/.agent-pm-kit/launch.mjs pre-commit")
    if not notes_ignored():
        ignore_notes()
    return 0


def uninstall() -> int:
    """Remove the shim; a chained hook goes back to `pre-commit` unchanged. Never touches a hook it did not install."""
    directory, _ = hooks_dir()
    target, chained = directory / "pre-commit", directory / CHAINED
    if target.exists() and MARK not in target.read_text(encoding="utf-8", errors="ignore"):
        print(f"refusing: {target} was not installed by this tool")
        return 1
    if target.exists():
        target.unlink()
        print(f"removed {target}")
    if chained.exists():
        chained.rename(target)
        print(f"restored {target} (the hook chained at --init)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--init", action="store_true", help="install the shim; an existing foreign pre-commit is chained (run first), not replaced")
    ap.add_argument("--uninstall", action="store_true", help="remove the shim and restore a chained hook")
    ap.add_argument("--check", action="store_true", help="exit 1 unless the gate is installed")
    args = ap.parse_args()

    if args.init:
        return install()
    if args.uninstall:
        return uninstall()
    status, detail = state()
    print(f"pre-commit gate: {status} -- {detail}")
    if status != "ok":
        print(f'  install it: uv run "{Path(__file__).resolve()}" --init')
    return 1 if (args.check and status != "ok") else 0


if __name__ == "__main__":
    sys.exit(main())
