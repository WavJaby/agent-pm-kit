# L3d-codex-agy-routing state

Task: L3d-codex-agy-routing (req:85, L3d F4). Status: done, gates below.

## Done
- One table `route_log.PROVIDERS` (providerInstanceId prefix -> harness, effort option id): claudeAgent -> claude-code/`effort`, codex -> codex/`reasoningEffort`, antigravity -> antigravity/`thought_level`. Unknown id -> ValueError -> one hookError + PM notice, no row.
- dispatch-log.mjs `routingInput` sends raw `provider` + `options`; `harnessOf` and JS `EFFORT_LINE` removed (route_log parses `Effort:` from the brief: one path).
- `route_log.budget_of` by harness: antigravity -> quota_group(model), codex -> `CODEX_ACCT` (`codex`), claude-code -> accounts.json t3_provider / session account.
- route.py `candidates`: antigravity quota group by `rm.vendor(m)` (key `opus` named no group -> budget `none`, gated). Not rank scoring.
- Tests: test_route_log hook_row cases (codex, codex brief-effort fallback, Claude on agy); test_dispatch_log codex/agy fixture payloads -> rows; unknown provider case now `cursor`; test_route e2e hook rows -> record -> rank own_n 1 scored for codex, agy-opus, agy-gemini (fails without the vendor fix: checked).
- Docs: SKILL l.101, references/t3.md, antigravity.md; CHANGELOG [Unreleased] + plugin copy.

## Needs a live dispatch
- Real T3 `delegate_task` payload for codex / antigravity reaching PostToolUse with `target.options` as sent (field names taken from the brief's orchestrator_capabilities, not observed in a hook payload).
- Real codex model id strings in the T3 call vs benchmark rows' gpt keys (cells join only if equal).
- Whether T3 names extra instances `<provider>_<suffix>` for codex/antigravity (prefix match assumed, as for claudeAgent).

Gates: 29/29 run: lines of ci.yml job test passed (2026-12-07).
