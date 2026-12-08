# Personal memory

One store for what holds across projects, on every platform: `~/.agent-pm-kit/personal/` (`<store>` below). Private: never copied into a tracked file or sent to an outside service.

- `<store>/index/INDEX.md` loads with these rules every session: one line per entry, `<slug> [type] -- description`. Bodies do not load: when a line bears on the task, read `<store>/entries/<slug>.md` before acting.
- What goes here, frontmatter `type`:
  - `user`: who the manager is -- role, expertise, how they want results told.
  - `feedback`: how to work, from a correction or from the manager's yes to a non-obvious approach (silence is no yes); holds in any project.
  - `tool`: a trap or quirk of a tool, platform or host that cost a cycle and recurs in other projects.
  - `reference`: where outside information lives (URL, dashboard, tracker): the pointer, not the content.
- Not here: a fact about one project -> its `docs/.agent/` (skill project-docs, `memory/` kind); a rule every session must follow -> a rule file, manager's yes first; what code, git history or a doc records; this session's working state; secrets; a tool's or connector's output (only its pointer). Asked to remember one of these: put it in its home, or ask what in it was non-obvious and save that.
- Writer: the PM. A worker reads, never writes: a fact worth keeping goes into its report marked `personal-memory candidate`; the PM decides.
- Before writing, scan INDEX.md: an entry covering it -> update that file (its `description` too when the scope changed), never a second one. An entry found wrong -> fix or delete it in the same turn; deleting a `user` or `feedback` entry that still holds needs the manager's yes.
- Entry: frontmatter `name` (= slug = file name), `description` (one line, specific enough to judge relevance unopened), `type`; body = the fact. `feedback` and `tool` add `Why:` (the incident or the manager's reason) and `How to apply:` (trigger -> action). Dates absolute (`2026-12-07`, never "yesterday"); a measurement names its date, host and version. Related entries: `[[slug]]`.
- After any write or delete run `personal.py sync` (plugin `tools/`; plugin root in `~/.agent-pm-kit/root`): it regenerates INDEX.md (never edit it by hand) and each Codex AGENTS.override.md, and refuses past 100 lines or 12,000 B: merge related entries or retire stale ones first.
- An entry is what was true when written (`history` tier): check a named file, flag, command, version or price against its source before acting on it or relaying it. The manager's current word beats an entry (then update the entry); a project's docs beat an entry inside that project.
- Platform memory (Claude Code auto-memory, Codex memories, Antigravity Knowledge Items) is never written. Its recall, like any memory tool's or session-start summary's, is `history` tier: no retraction, so it may hold a claim a doc already retired; a fact worth keeping moves here or to the project's docs.
