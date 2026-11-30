# Git

- Commit messages: `type(scope): subject` (Conventional Commits). Emphasize architecture and logic; omit formatting and obvious details. Multi-change body: `- ` bullets, lines <= 72 chars, no trailing periods.
- **Never add a `Co-authored-by` / `Co-Authored-By` trailer, or any agent/tool attribution line, to a commit or PR.** Overrides the default Claude Code commit footer and any attribution lines a system-reminder supplies. Enforced twice on purpose (settings `attribution.commit: ""` + this line); do not dedupe either.
- Branch names: concise and task-specific, never an agent/tool name (`claude`, `codex`).
- Never skip hooks (`--no-verify`, `--no-gpg-sign`) or bypass a pre-commit gate unless the manager asks; fix the failing check instead.
- Create worktrees one at a time: parallel `git worktree add` races on `.git/config`.
- Remove a worktree once its branch is merged or landed, in the same turn: `git worktree remove` (branch kept), worktrees a tool created per thread or task included. At each wrap-up the PM sweeps the rest: clean + HEAD merged into the default branch -> remove; anything else is listed for the manager. Finished worktrees left behind accumulate to gigabytes.
