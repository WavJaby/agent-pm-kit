# L3d-fixes-project state

Done (commit 1): F2 one Task rule (dispatch-log.mjs TASK_LINE = quota_lib.TASK_LINE_RE, test_parity test_brief_task_equal); F3 + F5(a) `project` on routing rows (route_log.project_of, attempt key (project, task, candidate), outcome/audit/record/show scoped, `?` legacy, `--all`); F8 "routing row refused: <reason>" additionalContext; F9 cancel -> route_log outcome abandoned --if-open --project <cwd>. SKILL §4/§5 step 4, CHANGELOG (root + plugin copy).
Gates: all 29 `run:` lines of ci.yml job test pass.
Done (commit 2, PM scope addition F6): `x` dropped from routing rows (route_log dispatch_row / check_row / hook_row; an older row's x is read and dropped) + test_route_log, test_dispatch_log asserts.
Open: test_route.py LogObs.test_closed_results_only passes files=20 to dispatch_row and route_model.log_obs reads a["dispatch"]["x"] -- both the other worker's (F6 route_model side): gate 22 fails on this branch alone; merge after that branch, or its test drops files=.
Gate 10 (tool_inventory --check) fails from this worktree: tool_inventory.REPO resolves to the main checkout E:/MyProjects/agent-pm-kit, whose uncommitted tools/bench_refresh.py docstring is 18 words. Not this branch; also a finding (a linked worktree's gate checks the main checkout).
Traps: hook addContext writes one JSON object per run -> notes are collected and written once in main's finally. Cancel abandon needs the ledger dispatch row's task (prose Task -> null -> skipped); candidate = the task's only open attempt in the project.
