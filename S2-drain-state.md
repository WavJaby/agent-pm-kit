# layout-v3-S2-rules-drain: state

Status: paused at context cap (need 270K). Code written, parse-checked, NOT run; docs/CHANGELOG/gates not started.
Done:
- _project.py: DRAIN_LINE, drain_mode (`migration-drain:`, absent = off).
- docs_graph.py: unit_modules (shared by modules() and drain), DRAIN_DAYS, _churn (git log --relative, 30 d), drain_next (not-migrated = reference doc missing or write_stubs stub, or a legacy doc maps to it; order -churn, label).
- docs_state.py: drain_line -> `drain next: <label> (<n> legacy doc(s), <c> commits 30 d)` / `drain next: none -- every module migrated`, appended to the migration group; anomaly line for other values; show/view/json wired; docstring line.
- selftest.py: drain_leg (switch absent/on/off, ordering by commits, migrated module skipped, legacy doc keeps module open), called after incremental_migration_leg.
Next (in order):
1. Run drain_leg: `uv run plugins/agent-pm-kit/skills/project-docs/tools/selftest.py` (log to .tmp/layout-v3-S2-rules-drain/); fix until green.
2. Docs (text already decided):
   - skills/project-docs/SKILL.md: "Where a fact goes" -> I3 table + plan lifecycle (I4) paragraph; tree -> v3 (reference/<repo path>/, plan/<repo path>/ open only); evidence line 45 -> `<repo path>`; line 191 migration paragraph: add migration-drain + "switch stops with the flag".
   - references/memory.md lines 8 and 10 -> pointer to I3 table / plan lifecycle.
   - references/hidden-notes.md "Which tree" bullets (lines 7-9) -> one pointer to I3 table.
   - delegation-orchestrator/SKILL.md §2 Sprint row (drain rule), §3.2 step 1 (plan round output = path#Symbol ids copied to Nodes), §4 line 3 (context ids = module leaf doc(s) + path#Symbol, never plan dir / evidence doc / parent README).
   - rules/worker.md line 18: read large docs and code by the printed span.
3. CHANGELOG.md [Unreleased] Added + Changed lines; copy to plugins/agent-pm-kit/CHANGELOG.md.
4. Gates: every `run:` line of .github/workflows/ci.yml job `test`, foreground; verdict per line.
5. Commit (docs + tests + this note), then hand back hash + gate verdict line.
Traps:
- docs/.agent is NOT in this worktree: plan at E:/MyProjects/agent-pm-kit/docs/.agent.
- `docs_graph.py around <doc>#B` fails: no symbol span (section id without a digit is not recognised). Finding for the manager, not fixed here.
- Drain stops with the flag: rec removes `migration: incremental` at zero legacy docs, so a stub module left over stops the drain (S5 gap; the brief's rule "when incremental + drain on"). Manager decision.
- B's clause "a Haiku-routed implementer brief with no path#Symbol in Nodes is a docs_state show anomaly" is NOT implemented (no check in docs_state); leave it out of SKILL §4 until a check exists.
- Interpretation: "drain all" = the one-at-a-time limit lifted until the line says `none`. Confirm with the manager.
- Root module "./" is always a tree module with 0 commits: it is picked last, after the dirs with churn.
- Remaining v2 wording in SKILL (reference/<topic>/, plan/<topic>/ outside the touched sections) not swept in this slice.
