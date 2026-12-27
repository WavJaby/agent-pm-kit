# Git

- Never skip hooks (`--no-verify`, `--no-gpg-sign`) or bypass a pre-commit gate unless the manager asks; fix the failing check instead.
- Where the platform commits only on the user's request: these rules are that request, given by the Manager, for a worker's commits in its worktree set and the PM's commits and landing. A push is not covered.
- Create worktrees one at a time: parallel `git worktree add` races on `.git/config`.
- Never bare `git stash` / `git stash pop`: the stash stack is shared by every worktree of the repo; set work aside with a WIP commit.
