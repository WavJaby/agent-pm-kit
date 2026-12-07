# L3d-fixes-rank state

Task: L3d-fixes-rank = evidence/L3d-review.md F1, F6, F7, F11, F12, F13, F14. Base 19e48b0, branch t3/rank-routing-fixes.
Status: capped at the impl soft cap (haiku, 200K) after the read-only pass. No code, test or doc edit yet; no gate run.

## Done [code+doc]
- Intake: docs_graph around for scenario-review.md#L3 and evidence/L3d-review.md (run).
- Read: L3d-review.md (F1 l.36, F6 l.46, F7 l.48, F11 l.56, F12 l.58, F13 l.60, F14 l.62); route.py, route_model.py (whole); bench_lib.py 196-313; tools/bench_refresh.py 1-14; test_route.py 1-175, 240-375; SKILL.md l.80, l.119; CHANGELOG.md 1-30.
- SKILL.md has no bench_refresh mention: F13 = bench_refresh.py docstring only; SKILL §10 unchanged.
- newest_fetched (bench_lib.py:291) and bench_view "newest" (route_model.py:96) are consumed only by route.py:211: delete with F14.

## Next, in order
1. test_route.py: add the F1 test (Cli), run it red on base, then fix. Predicted [infer, not run]: the pinned escalation [opus low -> haiku max] has the higher mean than [opus low].
2. route_model.py (x features out):
   - l.7 drop ` + beta . x`; l.10 drop `beta ~ N(0, 1)`; l.11 drop the `x = (...)` clause, keep the task-effect sentence.
   - l.30 delete BETA_SD; l.32 comment: drop "rank prints the top chain at x0.5 and x2 instead of trusting it".
   - l.37-38 delete WIDE_FILES, FEATURES; l.153-154 delete features().
   - l.162 seed_obs and l.172 log_obs: drop the "x" key (log_obs: drop the `x = a["dispatch"]["x"]` line).
   - l.86, l.96: bench_view drops "newest" (doc + return).
   - Model (l.180-207): doc = theta (b_k, alpha_c, gamma_ck); `self.P = o` after the gamma block; drop self.ix and the BETA var line; row(cell, kind) drops x and `r[self.ix:] = x`.
   - fit l.254: `m.row(o["cell"], o["kind"])`. rank l.347-358: drop files, root_cause params and `x = features(...)`; `m.row(cell, kind)`.
3. route.py:
   - l.14 delete the Sensitivity line; l.15 "kind and the x features are the only adjustment" -> "kind is the only adjustment".
   - l.25-26 pin text: BEST = top scored chain starting with the cell, else the cell alone; data pick beside it.
   - Add after _summary (l.185-188), F11:
     def top_entries(chains):
         """Scored chains, best first, one per cell chain (its first = best budget); TOP of them."""
         seen, out = set(), []
         for e in chains:
             key = tuple(rm.cell_of(c) for c in e["chain"])
             if e["scored"] and key not in seen:
                 seen.add(key); out.append(e)
         return out[:TOP]
   - run_rank: kw (l.170) drops files, root_cause; delete sens (l.172); F1 pin block:
     own = [i for i, e in enumerate(res["chains"]) if e["scored"] and rm.cell_of(e["chain"][0]) == pin]
     alone = [i for i, e in enumerate(res["chains"]) if len(e["chain"]) == 1 and rm.cell_of(e["chain"][0]) == pin]
     hit = own or alone  # an unscored escalation never stands for a pin
     then the existing index / pick / fallback lines. Return: drop "sens", add "doc": doc.
   - Delete _top_key (l.191-192).
   - report (l.208-219): drop "x" and "flip"; newest line goes; chains = [_summary(e) for e in top_entries(res["chains"])]; bench_age_days -> "bench_file": run["doc"] is not None, "bench_stale": [] if run["doc"] is None else bench_lib.stale(run["doc"], datetime.date.today()).
   - print_report: header (l.230) drop "x {rep['x']}  "; l.233-236 -> if not bench_file: "no benchmark file: no prior (n0 0)"; for w in bench_stale: print("benchmarks " + w); delete the flips/sensitivity lines (l.260-261).
   - argparse (l.295-296): delete --files and --root-cause. cmd_record, _log_cli, record/audit parsers: not touched.
4. bench_lib.py: delete newest_fetched (l.291-294); l.24 comment -> "routing-plan §3.5: a source fetched more than this many days ago is stale (stale(): rank and bench_refresh warn per source)". stale() wording stays (test_benchmarks.py:320 asserts "(> 60 d): refresh").
5. tools/bench_refresh.py l.2-5 docstring: say it validates only (shipped file, local override, price coverage, staleness); nothing is fetched or refreshed here; the fetchers (Arena, Epoch) are routing-plan R6.
6. SKILL.md: l.80 drop "; `--files N`, `--root-cause` when known" (keep "`--providers` = ..."); l.119 `route.py record "<Task name>"` -> `route.py record <task>`.
7. test_route.py: obs() l.48 drop "x"; m.row calls l.117, 127, 137, 159 drop rm.features(None, None); l.283-284 drop files=20; l.288-289 expect (task, cell, y) only; l.304-307 drop newest and bench_age_days, assert bench_file True. Do NOT assert bench_stale == [] (shipped sources fetched 2026-12-02 go stale after 2027-01-31: a date bomb).
   New tests: F1 (Cli; config route.pin bounded = "claude-opus-5-5 low"; cands C1 opus low, C2 haiku max; expect pick [C1], chains [[C2]]); F11 (top_entries on best-first chains with two budgets of one cell + one other cell -> one row per cell chain); F14 (CLI; local benchmarks file = shipped doc with one source fetched today and one fetched 2020-01-01, rows/kind_proxy/unscored empty; expect "benchmarks source <id>: fetched 2020-01-01" for the old one only).
8. CHANGELOG.md [Unreleased]: Changed (F7, F11, F14), Removed (F6), Fixed (F1, F12, F13). Then cp CHANGELOG.md plugins/agent-pm-kit/CHANGELOG.md (identical at base).
9. Gates: ci.yml job test run lines l.29-57 (29 lines), SCRIPTS=plugins/agent-pm-kit/skills/delegation-orchestrator/scripts, Git Bash, foreground, logs to files, verdict lines only. Split into 2-3 calls (10 min foreground limit). Local Python is 3.12.4; CI is 3.11 + 3.13.
10. Commit type(scope) subject, no trailers. Hand back commit hash + gate verdict line.

## Traps
- Out of scope (other worker): route_log.py (still writes x {files, root_cause} at l.112, l.131, l.182), test_route_log.py l.27-30 and l.217-222 assert them, dispatch-log.mjs, docs_state.py, route audit/record. Report the route_log x fields to the PM as the follow-up.
- Decisions taken in the plan (PM to confirm): delete the sensitivity computation, not just its output (no consumer left); JSON keys bench_age_days -> bench_file / bench_stale (no consumer in the repo).
- bl.load merges local onto shipped; confirm problems(local, shipped=False) accepts an empty rows / kind_proxy / unscored before writing the F14 fixture.
