# STATE req317-s3a-room (S3 code half, WIP)

Brief: plan docs/.agent/plan/plugin/req317-routing-redesign.md S3 / D3 / A1 (main checkout). Branch t3/req317-s3a-room, S1+S2 merged (e88f08c).

## Done (commit on this branch)
- route_pick.account_row: kind-free account state = eval_cell_on_account at zero task cost; pick()'s no-cell branch uses it (one room formula).
- route.py: _inputs() (reads once, shared by run_rank), account_rows() for quota_status.
- quota_status.py rewritten: per account `<acct> [name, provider] <state> room R left L % time-left T % used5 U 7d reset W 5h reset W`; state = first | open | closed <why>; --platform kept; --json rows. Dropped: table, apply_policy, band, price, forecast lines, --stale, mode words.
- lib/pace.mjs: ROW parser; summarize keeps state/closed/room/stale; line() acts on closed or room < roomMin; diff() speaks on close/open and room crossing route.room_min (cur.roomMin from config). ACTIONS, QUIET, runsOut, OUT_STATES removed.
- config.defaults.json: 6 mode.* keys removed.
- migrations/0.1.25_routing_keys.py: "mode" prefix added to RETIRED (dropped, value printed via the else branch). NOT YET TESTED.
- quota_series.py: rates(), --rate, --stop5, STOP5 removed.
- quota_report_check.py: qst import removed; tick check no longer uses quota_status.account.
- Checks run: py_compile on touched Python, node --check pace.mjs, test_route.py 44 OK, real quota_status run (3 claude, 2 antigravity, 1 codex accounts; lines well-formed).

## Next (in order)
1. tests/test_quota_status.py: rewrite (old tests use table/account/apply_policy; test_stop5_no_margin uses quota_series.STOP5). Expected values by hand; fire every state (open, first, closed stop, closed stale, closed 7d full, closed 5h full, closed no open cell via pick) and every room.
2. tests/test_pace.mjs: rewrite around the ROW line and the open/close/room-crossing transitions (old mode / 7d forecast tests).
3. tests/test_parity.py lines ~102-124: mode.savings_ratio / mode.sprint_ratio fixtures -> route.* keys.
4. tests/test_migrate.py ~1948-2345: mode.* fixtures -> add a dropped-and-printed case for mode.* (permanent and _temp).
5. tests/test_config.py 57-72, 97-114, 166, 631-632; tests/test_config.mjs 34-40: mode.* keys gone (631-632 is a SKILL-text check: drop the mode entries, name it in the report).
6. CHANGELOG.md: one line under 0.1.25 (no attribution).
7. Run ruff (uv run ruff check) on touched Python; check quota_series helper `rise` / `windows` still used.
8. bun install (node_modules missing; delete the untracked bun.lock it creates), then `uv run --no-project python tools/ci_local.py > .tmp/req317-s3a-room/ci.log 2>&1`.

## Traps
- route_pick.account_row(acct, run7, run5, now, spread): arg order. I once passed spread into `now` (room 0.00, time-left 297198 %). Keep the order.
- quota_status's stop end: build_accounts' even-share check (used7 <= linear share), the same as room back at 1 without running dispatches.
- SKILL.md, antigravity.md, measurements.md text: other worker. test_config.py SKILL-text checks may fail until it lands: leave them failing, name them.
- quota_status exits 1 with no rows; pace.mjs reads stdout only.
- Not run yet: test_hooks.mjs, test_dispatch_log.mjs (pace is imported by hooks).
