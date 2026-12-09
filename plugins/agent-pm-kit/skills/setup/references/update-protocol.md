# Updating a target

One protocol for every change agent-pm-kit makes to something the user already has. Target = a config dir or platform account (scope `global`) or a project (scope `project`).

- **Existing content is the user's:** whatever a target holds -- the user's own text or settings, or what an older agent-pm-kit version wrote. Per item, report what it is (`user's own` / `older pm-kit`) and the proposed action (`keep` / `replace` / `merge` / `drop`), then write only what the user chose. Never update or migrate it on your own.
- Back up before the first write; tell the user the restore command.
- Preview before writing: per target, the diff or the migration's `plan`; write only after a yes.
- Every write is verified; a failure restores what that step changed and stops.
- Declined: a rules choice is recorded, so the question returns only when a later version ships different rules. A declined migration (`migrate.py decline ID`) is not offered again automatically; setup step 2 (`migrate.py list`) still lists it.
- Excluded target (`setup.json` `targets[].role: excluded`): never written, no workers routed to it.

Entry points, one per scope:

- `global`: `/agent-pm-kit:setup`, run by the user. Covers every account and platform: primary, sync of the other targets to it, pm-kit rules, settings, and `global` migrations (`tools/migrate.py`, step 2, before the rules compare).
- `project`: `tools/migrate.py` `SCOPE = "project"`, offered by the migration notice when the PM starts in that project. Docs adoption is one of these, kind `guided`: its `apply` is a PM playbook, not a script. A project with no project-docs state to update is no migration: project-docs offers itself once per project (Stop hook) and `docs_state.py init` starts it on the manager's yes (skill project-docs "Starting or adopting a project").
  - `guided` migration (`KIND = "guided"`, `PLAYBOOK` = a file under the plugin root): `migrate.py apply` prints the playbook path and writes nothing; the PM follows it visibly with the manager's yes for that project. Shipped: `0.1.19_handoff_retire` (`handoff-retire.md`).
