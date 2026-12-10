# STATE req317-s3a-room (S3 code half, WIP -- stopped at the context soft cap)

Brief: plan docs/.agent/plan/plugin/req317-routing-redesign.md S3 / D3 / A1 (main checkout). Branch t3/routing-s3a-tests-ci (the brief's t3/req317-s3a-room does not exist; code head 6d2b3ac is on t3/account-room-routing; this branch fast-forwarded to 6d2b3ac).

## Done (this branch)
- Merged 6d2b3ac (ff). bun install ok; untracked bun.lock deleted.
- Defect fixed: lib/pace.mjs ROW took `^(\S+)` as the account key, so Antigravity groups with spaces ("Claude and GPT models") were dropped silently. Now `^(.+?)`.
- tests/test_pace.mjs: quota-line tests rewritten (ROW format): summarize fields, silent output, each closed reason, open again, room crossing both ways (0.85/0.80/0.90), room "-", group name with spaces, appear/disappear, config route.room_min missing -> 0.9 and set 0.8, overrun. Old mode/forecast tests removed; override, null-band, hook and wrap-up tests kept. `node --test` 33/33 OK.
- tests/test_quota_status.py rewritten: route_pick.account_row by hand (open, first, stop, stale 12m, 7d full, 5h full, 5h via run5, no reading, window passed), line() format, real run under temp HOME (states, rooms, --json, --platform antigravity) read back by pace summarize. 10/10 OK.
- Timing, real state (3 runs, `uv run --no-project python -I quota_status.py`): 1.23 s, 0.98 s, 1.16 s. Under 2 s: not optimised. Bare `python -I` ~0.95 s; uv startup ~0.24 s.

## Next (in order)
1. tests/test_parity.py ~102-124: mode.savings_ratio / mode.sprint_ratio fixtures -> route.* keys (baseline error: KeyError mode.savings_ratio, test_config_effective_equal).
2. tests/test_migrate.py ~1948-2345: mode.* fixtures -> route.* ; add a dropped-and-printed case for mode.* (permanent and _temp). Baseline error: test_host_forbids_temp_pin_trial_and_keeps_modes (KeyError mode.savings_ratio at line 2341).
3. tests/test_config.py 57-72, 97-114, 166, 631-632; tests/test_config.mjs 34-40: mode.* keys gone. 631-632 is a SKILL-text check: drop the mode entries and name it in the report. test_probe_responds fails on mode.savings_ratio (baseline).
4. CHANGELOG.md: one line under 0.1.25 (no attribution).
5. ruff (`uv run ruff check`) on touched Python; check quota_series `rise` / `windows` still used.
6. quota_report_check.py meter_tick_selftest line ~3850-3851: the 25 % assert is already there (`abs(m7 - 25.0) < 1e-6`); only the trailing `and m7 is not None` is redundant. Remove it.
7. Run tests/test_quota_status.py and test_pace.mjs again after 2-5; test_route.py was OK at baseline (44).
8. CI: `uv run --no-project python tools/ci_local.py > .tmp/req317-s3a-room/ci.log 2>&1`; a timeout-only failure: rerun alone, report both.
9. Delete this file in the last commit.

## Findings for the PM (not changed)
- lib/pace.mjs diff(): an account first seen already closed is not announced by the tool hook (diff compares only accounts the old reading had). The prompt line() names it. Test pins this as a GAP. Decision needed: announce it or not.
- quota_status.py docstring says `stale <N> m`; the code prints `stale 12m` (pace parses the code's form). Doc nit.
- pace hook calls quota_status.py with no --platform: Antigravity groups are not in the prompt/tool pace line (default claude only). Check the design intent.

## Traps
- route_pick.account_row(acct, run7, run5, now, spread): arg order. Keep it.
- quota_status exits 1 with no rows; pace.mjs reads stdout only.
- In test_pace.mjs, a second pace() run in the same session compares against the first run's state (CHANGE lines): use a fresh session id per run.
- A config change between two runs prints `CHANGE config:`; expect it.
- SKILL.md, antigravity.md, measurements.md text: other worker. test_config.py SKILL-text checks may fail until it lands: leave them failing, name them.
- Not run yet: test_hooks.mjs, test_dispatch_log.mjs (pace is imported by hooks).
