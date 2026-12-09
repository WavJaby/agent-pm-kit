# pm-self-compact: state note (context cap)

Written at the soft cap (haiku impl, 250K; 70 % = 175K; ~180K used). No code edited yet. Delete this file in the final commit.

## Done
- Intake: `docs_graph.py around req:253` (once).
- Read: SKILL.md §7 (lines 141-160; bullets "Measure, do not estimate" ~153, "Self-compact" ~157); context_usage.py (docstring 12-29, BANDS 55-59, T3_RULES 61-64, t3_session 67-74, rule_text 201-204, band 207-220, parent_line 352-363, extend() 480-510, argparse --extend help ~537); project-state.mjs (imports 11-19, sessionStart 121-129, handle 131-153); pace.mjs (STATE_DIR 24, quietBand 40, pace() 65-79 writes {t, ...measure} to <stateRoot>/cache/pace/<session>.json, measure 139-150); session-note.mjs (SessionStart block 148-166, imports 3-12); hooks.json; references/t3.md 41-44; claude-code.md 35-36; tests: test_context_usage.py (stop texts 132-141, extend texts 232-242, 272, T3 band 325-340), test_project_state.mjs (stop helper line 38), harness.mjs (withHome -> h.home, h.run; startPayload source arg).
- Verified: `t3_thread_send` params: threadId (required), message (required), mode auto|queue|steer|restart.

## Design (decided)
1. Stop hook runs no python. The gate reads pace's stored band: `<stateRoot>/cache/pace/<session>.json` fields `t` (epoch s) and `band` (context_usage's band text). One source for texts and thresholds: context_usage.py.
2. Band texts start with the band name: `stop: `, `land: `, `scope: `. Gate regex `/(?:^|: )(land|stop): /`. Extended normal ("normal (extended to K by the PM)") -> no block. Extension reached ("extension K reached: stop: ...") -> block.
3. T3 band texts carry the exact call with `{thread}` filled from T3CODE_THREAD_ID in rule_text: `t3_thread_send`, mode queue, threadId {thread}, message `/compact`; then the same call with the continuation line `[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.`
4. Gate (T3 PM only; JS mirror of t3_thread: env id set, not isDelegatedThread, setup.json t3 !== false): read the transcript tail (4 MB), scan backward; stop at the first of (a) a t3_thread_send tool_use with input.threadId = own thread and message "/compact" (queued -> no block) or (b) a main-thread compact_boundary. If boundary epoch > pace `t` -> stale -> no block. Block once per key `compact:<session>:<threshold>:<boundary stamp|none>` via existing firstBlocks(). Reason = band text + "or extend: context_usage.py --extend K --session <id>, size and reason stated". No transcript_path or no pace state -> no block (fail open).
5. Restructure handle(): stop branch before `if (!a)`; reasons = [compactBlock, blockReason(fresh) when adoption], joined.
6. SessionStart compact line in session-note.mjs (PM, source compact, any project): "After this compaction the skill bodies are not reloaded: re-invoke skill `agent-pm-kit:delegation-orchestrator`, and `agent-pm-kit:project-docs` when docs/.agent exists, before the next dispatch or docs write." projectRoot from lib/paths.mjs. Not in project-state (it runs only with the state store).

## Next (one file per step)
1. context_usage.py: t3_session -> t3_thread(env) (id or ""); BANDS/T3_RULES per design 2-3, no "ask the manager" / "unless the manager extends" / "tell the manager" in T3 texts; rule_text(i, t3="") fills {thread}; band(..., t3=""); ext text "by the PM"; parent_line t3=t3_thread(); docstring lines 14, 16, 25 and argparse --extend help (PM's own extension, no manager yes). Keep docstring shape (tool_inventory --check reads it).
2. SKILL.md §7: "Measure, do not estimate" (PM extends itself, notice with size + reason, no manager yes); "Self-compact" (lead with the action; notice to the manager only; drop "unless the manager extends"). Leave §5 step 6 (worker need) unchanged.
3. references/t3.md "Compact at a clean point": drop "tell the manager"; note that the band text carries the calls and the Stop gate blocks a land/stop band once while none is queued. references/claude-code.md same section: notice only; extend itself when work needs room.
4. hooks/pace.mjs: export paceBand(sessionId) -> {t, band} | null (readState on STATE_DIR file); quietBand comment -> "by the PM".
5. hooks/project-state.mjs: design 4-5 (imports: fs openSync/readSync/closeSync/statSync; paceBand; isDelegatedThread from sticky.mjs).
6. hooks/session-note.mjs: design 6.
7. Tests: test_context_usage.py: update assertions at 132-141, 232-242, 272, 325-340 (T3 band tests pass a thread id string; rule(1) assertion 340); add t3_thread test (id, no id, delegated prefix, setup t3 false) and {thread} fill test. test_project_state.mjs: compactBlock cases via withHome (pace file <home>/.agent-pm-kit/cache/pace/<SESSION>.json; transcript with compact_boundary and t3_thread_send lines). session-note compact line: test in test_hooks.mjs (startPayload(home, "compact")).
8. CHANGELOG plugins/agent-pm-kit/CHANGELOG.md, [Unreleased] ### Changed: 2-3 bullets.
9. Gates (.github/workflows/ci.yml; no CLAUDE.md in this repo): `python -I -m compileall -q plugins tools`; `python plugins/agent-pm-kit/tests/test_context_usage.py`; `uv run plugins/agent-pm-kit/skills/project-docs/tools/tool_inventory.py --check`; `node --test "plugins/agent-pm-kit/tests/*.mjs"`; `python tools/lint_public.py`; `python tools/version_check.py`. Then commit (no trailers), `git merge main`, rerun gates, hand back hash + verdict lines.

## Traps
- Grep with head_limit; the earlier broad greps flooded context.
- fixtures/messages/t3-self-queued-compact-continuation.jsonl has queue-operation records with content "/compact"; the gate checks the tool_use, as the brief says.
- pace.mjs module consts must sit above the direct-run block (TDZ; hook errors are silent).
- Remove old texts completely (Decision gate 6): no dual wording.
- rules/worker.md and §5 step 6 (worker need path) are out of scope.

## Round 2 progress (after extension to 270K; cap passed at ~280K)
- DONE, edited and committed as a WIP commit: context_usage.py (t3_thread, BANDS/T3_RULES with {thread} and name prefixes, "by the PM" ext text, docstring, --extend help); pace.mjs (quietBand comment, paceBand export); project-state.mjs (t3Thread, tailLines, compactState, compactBlock, BAND_NAME, TAIL_BYTES, handle() stop branch before `if (!a)`); session-note.mjs (postCompactLine, compact list entry); SKILL.md §7 (2 bullets + Stop gate clause); references/t3.md; references/claude-code.md; CHANGELOG [Unreleased] ### Changed (3 bullets); tests/test_context_usage.py (updated texts, THREAD tests).
- Verified: test_context_usage.py 26 tests OK; node --test of test_project_state.mjs and test_pace.mjs: pass.
- FAILING: tests/test_hooks.mjs, test "isBrief: only the kit's dispatch shapes ... (#1)": actual = session-note SessionStart output with the new compact line, expected ''. main checkout passes (43/0). Fix: find the payload in that test (source "compact"?) and decide: the line is intended for PM sessions with source compact, so update the expectation for that case, or it must not be a PM case. Check before editing.
- NOT DONE: (a) new JS tests in tests/test_project_state.mjs for compactBlock: T3 env set; pace file at <home>/.agent-pm-kit/cache/pace/<SESSION>.json with {t, band}; transcript written in the temp home with a compact_boundary line and/or a t3_thread_send tool_use with message /compact. Cases: land band -> block once, same key silent after; queued -> silent; "normal (extended to 100K by the PM)" -> silent; stop band reached with extension -> block; not T3 (no env) -> silent; boundary newer than pace t -> silent. (b) gates: compileall; tests/test_context_usage.py; skills/project-docs/tools/tool_inventory.py --check; node --test plugins/agent-pm-kit/tests/*.mjs; tools/lint_public.py; tools/version_check.py. (c) delete this file in the final commit (git rm); git merge main; rerun gates; hand back commit hash + verdict lines.

Status: need 330K; WIP commit holds all code edits; see Round 2 progress.
