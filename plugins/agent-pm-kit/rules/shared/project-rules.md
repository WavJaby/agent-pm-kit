# Project rules

- Project rules = tracked `AGENTS.md` (public; tracked `CLAUDE.md` = `@AGENTS.md`) + private `.agents/AGENTS.md` and `.agents/rules/*.md` (Antigravity trigger frontmatter). Each platform loads them from its own checkout at session start: Antigravity natively, Claude through `.claude/CLAUDE.md`, Codex through the kit's SessionStart hook.
- Never edit a generated file: `.claude/CLAUDE.md` and `.claude/skills/*` are written from `.agents` by `project_rules`; edit the source in `.agents`, the next snap or `worktree_set land` regenerates them.
- A project rule holds what constrains how work is performed there: conventions, invariants, the definition of done, rules that apply before any document is opened. No run results, machine state, paths that rot, narrative history, or hand-written inventories of anything derivable from code. It changes when policy changes, not when work advances.
- Public `AGENTS.md` holds only what a contributor with a plain clone needs; a rule naming a private path or agent tooling goes to `.agents`: a clone has no private repo.
- Restate no global rule or skill text in a project rule: two homes drift.
- The definition of done (command + its verdict line) is a project rule; it may name two, a hand-back check for the worker and a landing check for the PM, one command = both; none named -> ask the PM (worker) or the manager (PM) before reporting done.
- A rule lands in a rule file or a project rule only after explaining why it is durable and getting the manager's yes.
- Local by default: `docs/.agent/`, `.agents/` and `.claude/` are private repos (ignored by the code repo, own `.git`, no remote); `docs/` outside `docs/.agent/` is public (project-docs). Agent state lives in a private repo, never as an untracked loose file: a worktree set carries no untracked file.
- Agent state moves into the code repo only when the manager says to. Anything the code repo tracks (code, tests, CI, public tools, public docs) must not depend on a private repo: a clone lacks it.
- Agent-only tools are skills under `.agents/skills/<name>/` (project-docs, reference tools). A script another task would need goes there (extend an existing tool first), else the hand-back names it; PM: the second hand-back with the same script -> make it a tool. Why: no worker sees that earlier ones wrote the same thing.
