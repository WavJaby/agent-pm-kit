# Git

- Never skip hooks (`--no-verify`, `--no-gpg-sign`) or bypass a pre-commit gate unless the manager asks; fix the failing check instead.
- Create worktrees one at a time: parallel `git worktree add` races on `.git/config`.
- Remove a worktree once its branch is merged or landed, in the same turn: `git worktree remove` (branch kept), worktrees a tool created per thread or task included; the rest at wrap-up (skill `agent-pm-kit:delegation-orchestrator` §8a).
