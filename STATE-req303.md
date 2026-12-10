# req303-a state (implementer, bounded, part 2 at cap)

Branch t3/ledger-text-migration-1 (worktree t3-be8374bc-cb17901fbf33fc34). Remove this file when the slice finishes.

done (committed):
- 112b0f5 merged (ff): sticky.mjs messageParts, mask_secrets, msg_fields
- 1a16ca3 docs_graph: `messages` per request (stored entry per key), around prints msg/text/quote/answer lines, gone marker, bare line when no text yet; docstrings
- fd3e559 _project.mask_secrets: gh[pousr]_ (family `gh`), xox[a-z]-, keyword suffix (access_token), value 8+ chars and not a plain number/amount
- dddd6d9 M1 migrations/0.1.25_msg_text.py; docs_state.session_transcripts (the one transcript lookup, used by _manager_messages); selftest writers inventory lists 0.1.25; test_migrate MsgText (2 tests, pass)

plan counts (read-only, real project, `migrate.py plan 0.1.25_msg_text`): 535 missing keys; 429 found (0 masked lines counted in summary: 0 secret(s) masked); 106 gone (all "not found in its only transcript"); 0 skipped.
  - 106 gone keys: sessions 5e687a66 (4 keys) and df7e3c74 (102 keys). Transcript present; the classifier (sticky.managerMessages) yields none of these keys (mid-id text occurs in the file: cause not found).
  - OPEN DECISION (PM): marking them gone may be wrong (classifier drift / other source). Options: (a) keep gone; (b) new explicit row for "not found" (not gone); the runner needs pending false after apply, so they cannot stay pending.

next (not started):
1. selftest leg (docs_message_gate_leg or new): rec stores text (quotes/answers too), planted token masked + `! <key>: n secret(s) masked` line, `around req:<n>` prints text, null message keeps text. Mask unit checks: gh/xox/AKIA/PEM/sk, access_token/client_secret, "token: 500K" and "secret: yes" unchanged, 8-digit plain number unchanged, hashes/ids/paths unchanged.
2. Run selftest (CI runs `tools/ci_local.py`); fix what the docs_state refactor breaks (rec path not run yet).
3. `git merge main` in worktree; gate once: `uv run tools/ci_local.py > .tmp/req303-a/ci.log`, print verdict lines.
4. CHANGELOG: not edited (PM). Report lines: Added (msg text in ledger, around shows text, mask families), Action needed (run migration 0.1.25 before cleanupPeriodDays removes more).

traps:
- Plan docs live only under E:/MyProjects/agent-pm-kit/docs/.agent (read only). Intake tool on E: is the pre-change copy (`mask_secrets` not found there).
- migrate runner: apply fails with "still pending after apply" if pending stays true: skipped keys must not stay pending (ambiguous sessions -> not pending; test covers).
- Cross-machine: docs/.agent ledger may be synced; a machine without the transcripts marks keys gone permanently. Decide before apply on the real project.
- `text: ""` is the stored marker for a message with empty parts (else pending forever).
- Keyword form: passwords under 8 chars (e.g. `password: hunter2`) stay unmasked (settled rule); 8-digit PINs stay (plain number rule).
- test_project_state.mjs runs ~42 s: use --test-name-pattern for new tests.
- Never `apply` 0.1.25 on E:/MyProjects/agent-pm-kit (manager limit).
