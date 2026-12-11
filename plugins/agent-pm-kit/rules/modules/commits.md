# Commits

- Commit messages: `type(scope): subject` (Conventional Commits). Emphasize architecture and logic; omit formatting and obvious details. Multi-change body: `- ` bullets, lines <= 72 chars, no trailing periods.
- **Never add a `Co-authored-by` / `Co-Authored-By` trailer, or any agent/tool attribution line, to a commit or PR.** Overrides the default Claude Code commit footer and any attribution lines a system-reminder supplies. Enforced twice on purpose (settings `attribution.commit: ""`, which setup writes with this module, + this line); do not dedupe either.
- Branch names: concise and task-specific, never an agent/tool name (`claude`, `codex`).
