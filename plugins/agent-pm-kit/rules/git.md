# Git

- Never skip hooks (`--no-verify`, `--no-gpg-sign`) or bypass a pre-commit gate unless the manager asks; fix the failing check instead.
- Create worktrees one at a time: parallel `git worktree add` races on `.git/config`.
- Remove a worktree once its branch is merged or landed, in the same turn: `git worktree remove` (branch kept), worktrees a tool created per thread or task included. At each wrap-up the PM sweeps the rest: clean + HEAD merged into the default branch -> remove; `.tmp/<task>` in the main checkout whose task landed or was abandoned -> delete; anything else is listed for the manager. Finished worktrees left behind accumulate to gigabytes.
