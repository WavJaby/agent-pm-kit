# req303 slices A2 + B finish: state (remove when finished)

## done
- Merged t3/folded-decision-records into t3/ledger-transcript-decisions (fast, no conflicts).
- A2 code removal (this WIP commit): `_project.py` mask_secrets / msg_fields / SECRET_* gone; `migrations/0.1.25_msg_text.py` deleted (git rm); `docs_state.py` rec: no `fields` plan, no masking, no `msg` text; `_validate` keeps the transcript key check.
- A2 reader: NEW `tools/_transcripts.py` (session_transcripts, scan = old `_scan`, stored_text = resolver: key -> legacy uuid key -> automated notice -> marker). `docs_state` imports it (`_manager_messages` wraps TranscriptError into RecError, messages unchanged). `docs_graph` imports `stored_text` (no cycle: _transcripts imports neither docs module); `build` no longer reads `text/quotes/answers/gone/auto` or builds `messages`; `around` calls `_message_lines(n["msgs"])` only.
- `hooks/sticky.mjs` comments: messageParts no longer says "ledger"; code kept.

## next (not started; in this order)
1. `tools/selftest.py`: delete `docs_message_text_leg` (line ~2287) and its entry in the leg list (~4314); in `docs_message_gate_leg` remove the `0.1.25_msg_text.py` writer (~2233) and add `0.1.25_fold_decisions.py` (`{"msg", "close"}`) if the regex finds those types. New leg `docs_around_words_leg`: HOME fixture like the gate leg; transcript `m2text01.jsonl` with typed prompt (quote via `<assistant_citations>[{"citation":{"text","comment"}}]</assistant_citations>`), option answer (assistant tool_use name AskUserQuestion, user record tool_result + `toolUseResult.answers`, key = its uuid8), legacy key (user uuid 00000041, promptId 00000042), notice (origin kind task-notification, promptId 00000051), missing transcript key `m2miss01.00000061`, not-found key `m2text01.00000099`. Ledger: req row req:1 + msg rows linking them, no text fields. Assert `around req:1` lines: `msg <key> 2026-12-02`, `  | ...` (unmasked now), `  > quoted line -- a note`, `  ? Which path? -> Option B`, `(automated notice)`, `(no transcript on this host)`, `(not found in its transcript)`; ledger msg rows have no `text`.
2. Part 2 selftest rewrites (old closure semantics): S8 item 2 cases (`ref`+`record` without `at` = open + msg `records`; with `at` = open + `(on req:<n>)` line; `at` naming a request refused; `fold` closes and moves msgs/decisions; fold of closed request; fold refusals). Old assertions: ~2573-2609 (`at`+`record` closes + `decides`; `-> req:4 closed`; `at` without `record` wording), ~2657-2661 (closed-by-record check). Grep `decides`, `closed`, `record` in `docs_request_leg` / `docs_request_policy_leg` / `requests_as_items`.
3. `tests/test_migrate.py`: delete class `MsgText` and `MSG_ID` (lines ~2127-2219); add M2 case for `0.1.25_fold_decisions` (rows folded, rerun writes nothing, plan lines, pending false after apply). Fixture: req rows `{t:req,id,ts,session,msg,text,at:"req:<m>",record}` with ledger `msg` keys; expect `msg` `records` row + `close` `into` row.
4. M2 `plan` pairs (MEASURED 2026-12-10, real project, read-only): `migrate.py plan 0.1.25_fold_decisions` = 49 fold lines, 38 candidate pairs, 49 folded. Its open filter is ledger close rows only; `docs_graph.py json` says 37 of the 38 pairs have a request closed by graph state (landing or doc `(req:n)` citation). Fix: plan takes open = graph state `open` (plan may run docs_graph.build; pending and apply stay ledger-only). Expected after fix: about 1 pair. Then M2 test.
5. Fix `_project.py` REQ_RECORD comment (~line 1117): it says `rec at+record` writes `(req:<n>)`; now `(req:<n>)` is hand-written only (`rec at+record` writes `(on req:<n>)`, a citation).
6. CHANGELOG lines for the PM (not written): remove any `0.1.25_msg_text` / message text / mask lines in `[Unreleased]`.
7. `uv run tools/ci_local.py > .tmp/req303b/ci.log` in the foreground; verdict lines.
8. Delete this file; commit.

## traps
- `hooks/project-state.mjs` texts (REC_SHAPE, firstBlocks) still describe `at + record`: not this worker's file.
- Secrets are no longer masked in `around` output (the words come from the transcript; same text as the transcript holds). Mention to PM.
- `_scan` is now `_transcripts.scan`; `docs_state.session_transcripts` / `_scan` no longer exist (only `_transcripts`).
- The 0.1.25_fold_decisions migration writes `msg` rows with `records` and `close` rows: `show` and `around` read them.
- S7 example pair 88/89: req:89 closed (ledger), req:88 open: plan excludes it.
