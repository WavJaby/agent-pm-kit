# req303 slices A2 + B finish: state (remove when finished)

## done
- Merged t3/ledger-transcript-decisions (A2 code: `_transcripts.py` resolver, `around` reads words at query time, `_project.py` masking gone).
- Commit a777921 `feat(migrate)`: M2 `plan` lists folds only, no candidate pairs (PM decision; `lexical_pairs` kept for slice C).
- Commit c6527fc `test(migrate)`: `FoldDecisions` class replaces `MsgText` (plan, apply + rerun, failed verify restores). Ran alone: 3 OK.
- selftest.py, UNCOMMITTED: `docs_message_text_leg` deleted; leg `docs_around_words` added (`--leg docs_around_words`: 17 PASS); gate leg writer `0.1.25_fold_decisions.py` {msg, close} replaces `0.1.25_msg_text.py`.
- selftest.py, UNCOMMITTED: `docs_request_leg` expectations rewritten to spec S2 (new item `at`+`record` stays open, `(on req:1)` line, msg rows without text, open count 6, req:1 open).

## next (in this order)
1. selftest.py `docs_request_policy_leg` ~line 2583: replace `at` form with `{"ref": "req:3", "record": "accepted"}` on msg policy01.00000004: expect req:3 open, no req:4, `decisions` on req:3 node, no `decides` edge.
2. selftest.py `requests_as_items` (~2593): bullet 3 block -> refusal only (`{"text","at":"req:4"}` with and without record: exit 2, hint `use {"ref": "req:<m>", "record": ...}`, nothing written). Move the decision checks to just before `closed = {...}` (~2650): (a) `{"ref":"req:4","record":"B: smaller ledger"}` -> msg row `reqs ["req:4"]`, `records {"req:4": ...}`, no req row, req:4 open, around shows `decision <date> <key> <line>`; (b) `ref` + `at` = `{P}#D6` + record -> doc line `(on req:4)`, req:4 open; (c) fold: new dup request (take id from output), `fold {dup: req:4}` -> `x <dup> folded into req:4`, close row `into`, msgs/decisions move; fold again -> refused; fold unknown -> refused; fold `req:5` (closed by close row) -> accepted, closed_by fold.
3. `closed` set + check label: `req:8` -> the fold-closed dup (req:5 too); label "(landing, close row, fold)".
4. Run `--leg docs_request`, `--leg docs_request_policy`, `--leg docs_around_words`, `--leg docs_message_gate`; then `--leg around_spawns` and `seat` (touched by `around`/`rec`).
5. `_project.py` REQ_RECORD comment (~line 1117): `rec at+record` writes `(on req:<n>)`; `(req:<n>)` hand-written only. grep: no `mask_secrets`, `msg_fields`, `0.1.25_msg_text`, `MsgText`, `docs_message_text` left in code.
6. Commit selftest + _project.py as their own commits (one per item). Then merge main, `uv run tools/ci_local.py > .tmp/req303-b1-decisions/ci.log`, verdict lines.
7. Delete this file; commit.

## traps
- Brief's `Nodes:` intake was run for S8 and S2 (legacy `plugin/` path); `docs_graph.py around` for code paths not yet run.
- `hooks/project-state.mjs` texts (REC_SHAPE, firstBlocks) still describe `at + record`: not this worker's file.
- Secrets are no longer masked in `around` output (words come from the transcript; settled).
- `rec` output grammar: docs_state.py rec docstring (line ~56): `+ req:<m> decided: <record>`, `+ <key> -> req:<n>`, `x req:<k> folded into req:<m>`.
- Old `at`+`record` closure is gone: request nodes from a doc citation `(req:<n>)` only; `(on req:<n>)` never closes.
- The 0.1.25_fold_decisions migration writes `msg` rows with `records` and `close` rows (`into`): `show` and `around` read them.
- S7 example pair 88/89: req:89 closed (ledger), req:88 open: plan excludes it.
