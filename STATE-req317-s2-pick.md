# STATE req317-s2-pick (round 2 of S2, V1 work list)

## Done (committed on t3/req317-s2-pick, green: test_route 20/20, test_migrate 0.1.25 class 5/5, test_bench_fetch, test_benchmarks, test_config, test_route_log)
- V1.1 efforts: route_pick.open_cells / untried_open (A1 narrowed rule); design/plan on no rung -> tried efforts only. Tests: TestRound2 (3 tests).
- V1.2 uncosted fallback: eval_cell_on_account(uncosted=True); route.py notes() + print_report (no crash on uncosted). Tests: test_v1_2_no_fits_no_benchmark_fallback_runs_uncosted, test_v1_2_text_output_names_each_missing_input_with_its_repair.
- V1.3 forbid on another harness dropped: migration trust_off(). Test: test_v1_3_forbid_on_another_harness_is_dropped_not_a_model_off.
- V1.4 temp forbid / whole-key trial.off convert with until: migration convert(). Test: test_v1_4_temporary_forbid_and_whole_key_trial_off_convert_with_their_end_time.
- V1.6 climb_n 0 guard; ladder_of refuses design/plan; trust off -> fallback_for() (account's strongest trusted, replaces= in output); trial.ladder validated; first .pre-0.1.25 kept. Tests: test_v1_6_* (4 in test_route, 2 in test_migrate).
- V1.7 renames: route_model -> route_pick in bench_fetch, bench_lib, route_log, test_bench_fetch, test_benchmarks; route.offer wording in offer_lib, quota_parse. Left: CHANGELOG, migrations/0.1.23 (history), S3 items.

## Not done
- V1.5 tests lost from main (`git show main:plugins/agent-pm-kit/tests/test_route.py`, scratch copy in .tmp/req317-s2-pick/main_test_route.py): Prior (lines 32-116, port rm. -> rp.), LogObs (443-454), own_usd 3-task min (426-431), ladder refusal (740-744; partly covered by test_v1_6_ladder_refuses_design_and_plan), Family (763-777), Discovery (828-887, offer_lib), record/audit end-to-end + non-git project (487-521), build_running, running_cost, build_accounts, read_usage_tail (new code, no tests).
- V1.8 replay: E:/MyProjects/agent-pm-kit/docs/.agent/plan/plugin/evidence/req317_replay.py -> copy to .tmp/req317-s2-pick/, run per kind; explain unknown -> sonnet low.
- Baseline check for the migration tests (they were not run against 0bdf688 yet); test_route new tests were: 7 failed on 0bdf688 (6 fail + 1 error), the next-effort-up test passes on baseline by design.
- Definition of done: tools/ci_local.py (npm ci / bun install first if node_modules missing), log to .tmp/req317-s2-pick/ci.log. Not run yet.
- Merge main into the branch, then re-run CI.
- Fresh fits.json in a temp state dir for `route.py rank` PICK x 8 kinds.

## Traps
- route.py `rank` text output: notes print before PICK; offer_missing string already contains the antigravity repair text.
- test_route's subprocess tests use HOME=temp; they need `-I`.
- migrate: _config temp conversion expects _temp value dicts with until.
