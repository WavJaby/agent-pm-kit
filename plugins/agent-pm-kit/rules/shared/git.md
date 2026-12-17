# Git

- Never skip hooks (`--no-verify`, `--no-gpg-sign`) or bypass a pre-commit gate unless the manager asks; fix the failing check instead.
- Create worktrees one at a time: parallel `git worktree add` races on `.git/config`.
- Never bare `git stash` / `git stash pop`: the stash stack is shared by every worktree of the repo; set work aside with a WIP commit.
