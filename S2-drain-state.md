# layout-v3-S2-rules-drain: state

Status: paused at cap, need 280K (task id 34337ebe-cbc4-48cd-8bb8-dd89996859d3). Code + docs + CHANGELOG written; selftest and ci gates NOT run since d6b57cf.
Commits: d6b57cf (code WIP), then the flag rule + docs + CHANGELOG commit (see git log).
Done:
- _project.py: DRAIN_LINE, drain_mode (`migration-drain:`, absent = off).
- docs_graph.py: unit_modules (shared by modules() and drain), DRAIN_DAYS, _churn (git log --relative, 30 d), drain_next (not migrated = reference doc missing or write_stubs stub, or a legacy doc maps to it; order -churn, label).
- docs_state.py: drain_line -> `drain next: <label> (<n> legacy doc(s), <c> commits 30 d)` or `drain next: none -- every module migrated`, in the migration group; anomaly line for other values; view/show/json wired.
- docs_state.py migration_state: done = no legacy doc AND drain_next None (PM answer 1); migration_lines: no legacy doc + module open -> "modules still to migrate" line. rec (finish_migration) uses it unchanged.
- selftest.py drain_leg: switch absent/on/off, commit ordering, migrated module skipped, legacy doc keeps module open, flag stays while a module is open, rec removes it when every module is migrated.
- selftest.py incremental_migration_leg: reference/README.md and reference/t/README.md added before the zero-legacy check (the flag now waits for every module).
- SKILL.md (project-docs): I3 table, plan lifecycle, v3 tree, evidence line, migration-drain paragraph.
- references/memory.md, references/hidden-notes.md: pointers to the I3 table.
- delegation-orchestrator/SKILL.md: §2 Sprint row (drain, `drain all`), §3.2 step 1, §4 line 3; no anomaly clause (PM answer 2).
- rules/worker.md intake bullet: read large docs and code by the printed span.
- CHANGELOG.md and plugins/agent-pm-kit/CHANGELOG.md: Added + Changed lines.
Next (in order):
1. Run the selftest: `uv run plugins/agent-pm-kit/skills/project-docs/tools/selftest.py` into .tmp/layout-v3-S2-rules-drain/selftest.log; check drain_leg, incremental_migration_leg, module_mirror_leg; fix until green.
2. ci `test` job gates (every run: line of .github/workflows/ci.yml, foreground), verdict per line.
3. Hand back commit hash + gate verdict line.
Traps:
- docs/.agent is NOT in this worktree: plan at E:/MyProjects/agent-pm-kit/docs/.agent.
- The root module "./" is always in the tree: its reference doc is reference/README.md; without it the flag never ends.
- The done line keeps its old text ("no legacy doc left"); done now also needs no open module.
- `drain all` = lift the one-at-a-time limit until the line says `none` (PM confirmed).
- Out of scope, report only: `docs_graph.py around <doc>#B` fails (section ids without a digit are not recognised).
- Remaining v2 wording in SKILL (reference/<topic>/, plan/<topic>/ outside the touched sections) not swept.
