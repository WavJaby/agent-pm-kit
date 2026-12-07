# layout-v3-S2-rules-drain: state

Status: done on t3/docs-layout-drain (fix commit on top of 69d3683). Selftest exit 0. CI test job gate verdicts: in the handback.
Commits: d6b57cf (code), 69d3683 (flag rule, docs, CHANGELOG), fix commit (drain fixtures, done wording, SKILL L201, this note).
Done:
- _project.py: DRAIN_LINE, drain_mode (`migration-drain:`, absent = off).
- docs_graph.py: unit_modules (shared by modules() and drain), DRAIN_DAYS, _churn (git log --relative, 30 d), drain_next (not migrated = reference doc missing or write_stubs stub, or a legacy doc maps to it; order -churn, label).
- docs_state.py: drain_line -> `drain next: <label> (<n> legacy doc(s), <c> commits 30 d)` or `drain next: none -- every module migrated`; anomaly line for other values; view/show/json wired.
- docs_state.py migration_state: done = no legacy doc AND drain_next None; done message "no legacy doc left and no module open" (finish_migration, migration_lines, --help docstring).
- selftest.py drain_leg: put creates parent dirs; plan fixture = open item + `kind: plan`; `git add t u v` (root pyproject.toml would tie u/ on churn).
- selftest.py incremental_migration_leg: reference/README.md and reference/t/README.md before the zero-legacy check; done expectation updated.
- SKILL.md (project-docs): I3 table, plan lifecycle, v3 tree, evidence line, migration-drain paragraph (rec removes the flag after the flag ends).
- references/memory.md, references/hidden-notes.md: pointers to the I3 table.
- delegation-orchestrator/SKILL.md: §2 Sprint row (drain, `drain all`), §3.2 step 1, §4 line 3; no anomaly clause (PM answer 2).
- rules/worker.md intake bullet: read large docs and code by the printed span.
- CHANGELOG.md and plugins/agent-pm-kit/CHANGELOG.md: Added + Changed lines.
Next:
- Manager decision: this note is agent state, tracked on this branch since d6b57cf. Rules: agent state stays untracked unless the manager says otherwise.
Traps:
- docs/.agent is NOT in this worktree: plan at E:/MyProjects/agent-pm-kit/docs/.agent.
- The root module "./" is always in the tree: its reference doc is reference/README.md; without it the flag never ends.
- The done line: no legacy doc AND no open module (PM answer 1).
- `drain all` = lift the one-at-a-time limit until the line says `none` (PM confirmed).
- lint_public rejects UUID-shaped strings in tracked files: no task ids in this note.
- Pre-existing, not S2: selftest prints "Exception ignored ... OSError [Errno 22]" from git_state_leg -> coprocess_leg (selftest.py L1626; same call on base 2363759).
- `uv run` = CPython 3.13.9; plain `python` = 3.12.4; 3.11 checked via uv `--python` (cpython-3.11.14).
- Out of scope, report only: `docs_graph.py around <doc>#B` fails (section ids without a digit are not recognised).
- Remaining v2 wording in SKILL (reference/<topic>/, plan/<topic>/ outside the touched sections) not swept.
