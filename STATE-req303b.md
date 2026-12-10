# req303 slice B: state (remove when finished)

## done (committed on t3/folded-decision-records, worktree branch)
- 6e071cd docs_graph.py: msg `records` -> request attr `decisions`; close row `into` = fold (closed_by fold, edge folded); decides edge + record attr retired; around prints decision / folded into / fold lines.
- 705d2bf docs_state.py: item grammar (ref + record, text + record open, at naming a request refused with the ref hint), fold input key, lexical_pairs + SIMILAR_SHOW (S3 core for the similarity gate).
- 5521c08 migrations/0.1.25_fold_decisions.py: pending/plan ledger-only; apply writes msg (records) + fold close row per decision.
- plan on E:/MyProjects/agent-pm-kit (read-only, run): 49 folds, all 49 rows carry a msg key, ~60 candidate pairs.

## next (not started)
1. selftest.py S8 item 2 cases: ref + record without at (open, records on msg row); ref + record with at (open, `(on req:<n>)` line); at naming a request refused; fold closes and moves msgs/decisions; fold of a closed request; fold refusals.
2. Existing selftest cases that assert the old closure must be rewritten: `at` + `record` closes the new request and `decides` edge (around selftest.py 2573-2609), `at=request` output `-> req:4 closed`, the `at` without `record` message wording (2608-2609), and the 2657-2661 closed-by-record check.
3. tests/test_migrate.py: M2 case (rows folded, rerun writes nothing, plan lines, pending false after apply).
4. Merge main; `uv run tools/ci_local.py > .tmp/req303b/ci.log`, verdict lines.
5. CHANGELOG lines for the manager's review (not written here).

## traps
- S7 example pair 88/89 is not a pair now: req:89 is closed (no reason checked), req:88 open. Plan output excludes it.
- _project.py REQ_RECORD comment (line ~1115-1117) still says `rec at+record` writes `(req:<n>)`: stale, outside this slice's files.
- hooks/project-state.mjs REC_SHAPE still describes at + record: slice next.
- The M2 plan lexical pairs use all request texts for idf; open-request filter is ledger-only (a request closed by landing or doc citation can still show as a candidate).
