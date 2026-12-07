# L3d-fixes-rank state

Task: L3d-fixes-rank = evidence/L3d-review.md F1, F6, F7, F11, F12, F13, F14. Base 19e48b0, branch t3/rank-routing-fixes.
Status: done. All ten steps of the plan applied; gates green.

## Done [code+run]
- F1: route.py run_rank pin = first scored chain starting with the pin cell, else the pin cell alone. Test Cli.test_pin_never_picks_unscored_escalation red on base (pick was [opus low, haiku max]), green after.
- F6: x features out of route_model (beta, WIDE_FILES, FEATURES, features(), row x arg, seed_obs/log_obs "x") and route.py (--files, --root-cause, report "x").
- F7: sensitivity computation (both extra rank calls), flip key, _top_key and print line deleted.
- F11: route.top_entries: one row per cell chain (best budget). Test TopEntries.
- F12: SKILL.md `route.py record <task>`; l.80 drops `--files N`, `--root-cause`.
- F13: tools/bench_refresh.py docstring: validates only, fetches nothing.
- F14: per-source warning via bench_lib.stale; newest_fetched + bench_view "newest" deleted; JSON bench_age_days -> bench_file, bench_stale. Test Cli.test_stale_warning_per_source red on base, green after.
- CHANGELOG [Unreleased] Changed / Removed / Fixed lines; plugins/agent-pm-kit/CHANGELOG.md copied.
- Gates: all 29 run lines of ci.yml job test, rc 0 (local Python 3.12.4).

## Follow-up (other worker, L3d-fixes-project)
- route_log.py still writes dispatch x {files, root_cause} (l.112, l.131, l.182); test_route_log.py asserts them. route_model no longer reads them.
