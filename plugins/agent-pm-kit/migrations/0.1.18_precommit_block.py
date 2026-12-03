# SPDX-License-Identifier: MIT
"""0.1.18: the pre-commit gate moves from a whole-file shim (plus a renamed chained hook) into a marked block of the project's shell pre-commit.

pending: .git/hooks/pre-commit still holds the old shim, or pre-commit.project-docs-chained is left beside it.
plan / apply: git_hooks.plan / install, the code `git_hooks.py --init` runs. apply undoes its writes when it fails.
"""
import os
import sys
from pathlib import Path

VERSION = "0.1.18"
SCOPE = "project"
SUMMARY = "pre-commit gate: old whole-file shim and renamed chained hook -> marked block in the project's shell pre-commit"
WHILE_PENDING = "The old shim's `exec` hides a hook another tool appends after it, and `--init` erases a block another tool wrote."

TOOLS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "skills", "project-docs", "tools")


def _git_hooks():
    if TOOLS not in sys.path:
        sys.path.append(TOOLS)
    import git_hooks
    return git_hooks


def pending(root):
    return _git_hooks().legacy_pending(Path(root))


def plan(root):
    return _git_hooks().plan(Path(root))


def apply(root):
    gh = _git_hooks()
    try:
        gh.install(Path(root))
    except gh.GateError as e:
        raise RuntimeError(str(e)) from None
