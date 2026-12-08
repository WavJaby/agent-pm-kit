# S4 ledger state (I2) -- worker state note

Status: capped at the 70 % wrap-up mark (2026-12-08); code done, tests half done, docs not started. Gate `python tools/ci_local.py` NOT run.

## Done (committed)
- docs_graph.py: `_marks`, `state_line_no`, `state_written_at` removed; `_ledger_marks` + `ITEM_MARK_TYPES` read `state` / `away` rows -> node attrs `item_state`, `item_state_at`, `away` [{date, text}]. Attr renamed `state` -> `item_state` because a request's `state` is open/closed.
- docs_state.py: `rec` `state` (section | request) and new `away` key write ledger rows only; `_edit` -> `_append_records` (decision lines only); `state_anomalies` judges by `item_state_at`; `ledger_anomalies` lists mark rows naming no item + values outside STATE_VALUES; `show` items = live sections + open requests (held/ask/manager/next/away; `request` group = open requests with no item state). Docstring updated.
- docs_drift.py: check `state` removed; plan-closed reads `item_state`.
- migrations/0.1.20_state_ledger.py (SCOPE project, per brief) + tests/test_migrate.py `StateLedger` (passes).
- selftest.py: `seed_marks(docs)` fixture helper (fixture `State:` lines -> rows via the migration parser, lines stay as prose); legs docs_state (rewritten G3a), git_state, docs_request pass; migration_tools show check seeded.

## Next
1. Remaining failing selftest legs (full run log: .tmp/.../self1.log, before fixes): docs_show, derived_landing, drain, incremental_migration, legacy_marker, module_mirror (plan-closed / next / legacy lines). Fix: call `seed_marks(root / "docs")` before tool runs after fixtures write `State:` lines; update `State: x` anomaly strings to "state `x`"; derived_landing L2566-2568 rewrites a State line to test "rewritten after landing" -> re-seed (ts now) instead of git blame. Run one leg: `uv run selftest.py --leg <name> --tmp <ABS dir> --result <ABS file>` (absolute paths: relative --tmp breaks docs_frontmatter checks).
2. Text: project-docs SKILL.md (L3 description, table row 6, L37 plan lifecycle, L103-104 tree, L150, L162-168: drop drift `state`), references/memory.md L5/L10, delegation-orchestrator SKILL §5 L119/L126, §7 L138-146, §8 L152-161 (`away` via `rec`, `show --filter away`), setup/references/handoff-retire.md (State: table rows -> `rec state`), rules/roles.md L6 + rules/worker.md L35 mention `State:` lines (rule files: manager's yes -- report, do not edit), CHANGELOG entry.
3. `python tools/ci_local.py`, commit.

## Traps
- Bash tool heredocs: `\\n` inside python source sometimes lands as a real newline; edit with the Edit tool or build strings with chr(92).
- `_project.py` keeps STATE_LINE / AWAY_MARK: the migration imports them (S1 owns _project.py now).
