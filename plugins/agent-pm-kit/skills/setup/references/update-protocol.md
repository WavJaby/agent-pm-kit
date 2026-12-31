# Updating a target

One protocol for every change agent-pm-kit makes to something the user already has. Target = a config dir or platform account (scope `global`) or a project (scope `project`).

- **Existing content is the user's:** whatever a target holds -- the user's own text or settings, or what an older agent-pm-kit version wrote. Per item, report what it is (`user's own` / `older pm-kit`) and the proposed action (`keep` / `replace` / `merge` / `drop`), then write only what the user chose; a recorded answer to the same revision of a question counts as chosen (skill setup, section Path). Never update or migrate it on your own.
- Back up before the first write; tell the user the restore command.
- Preview before writing: what changes in which target; write only after a yes. On setup's short paths one preview of all targets and one yes are enough, besides the items with their own consent; replacing or cutting the user's own content always shows the texts.
- Every write is verified; a failure restores what that step changed and stops.
- Declined: every `no` is recorded, so the question returns only when its effect or consent changes; a declined rules choice, when a later version ships different rules.
- Excluded target (`setup.json` `targets[].role: excluded`): never written, no workers routed to it.

Entry points, one per scope:

- `global`: `/agent-pm-kit:setup`, run by the user. Covers every account and platform: primary, sync of the other targets to it, pm-kit rules, settings.
- `project`: project-docs offers itself once per project (Stop hook) and `docs_state.mjs init` starts it on the manager's yes (skill project-docs, `references/adopting.md`).

`0.2` has no code for `0.1.x` layouts; see step 2 of [the setup skill](../SKILL.md#2-backup-then-01x-layouts) for the `0.1.x` clone and `migrate.py` workflow.
