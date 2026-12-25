# Updating a target

One protocol for every change agent-pm-kit makes to something the user already has. Target = a config dir or platform account (scope `global`) or a project (scope `project`).

- **Existing content is the user's:** whatever a target holds -- the user's own text or settings, or what an older agent-pm-kit version wrote. Per item, report what it is (`user's own` / `older pm-kit`) and the proposed action (`keep` / `replace` / `merge` / `drop`), then write only what the user chose. Never update or migrate it on your own.
- Back up before the first write; tell the user the restore command.
- Preview before writing: per target, the diff; write only after a yes.
- Every write is verified; a failure restores what that step changed and stops.
- Declined: a rules choice is recorded, so the question returns only when a later version ships different rules.
- Excluded target (`setup.json` `targets[].role: excluded`): never written, no workers routed to it.

Entry points, one per scope:

- `global`: `/agent-pm-kit:setup`, run by the user. Covers every account and platform: primary, sync of the other targets to it, pm-kit rules, settings.
- `project`: project-docs offers itself once per project (Stop hook) and `docs_state.mjs init` starts it on the manager's yes (skill project-docs, `references/adopting.md`).

A 0.1.x layout is no target of these: `tools/migrate.mjs check` prints the one command that converts it, the PM session start shows the same text, and setup and ledger writes refuse until it ran.
