# L3d-fixes-project state

Done (commit 1): F2 one Task rule (dispatch-log.mjs TASK_LINE = quota_lib.TASK_LINE_RE, test_parity test_brief_task_equal); F3 + F5(a) `project` on routing rows (route_log.project_of, attempt key (project, task, candidate), outcome/audit/record/show scoped, `?` legacy, `--all`); F8 "routing row refused: <reason>" additionalContext; F9 cancel -> route_log outcome abandoned --if-open --project <cwd>. SKILL §4/§5 step 4, CHANGELOG (root + plugin copy).
Gates: all 29 `run:` lines of ci.yml job test pass.
Next (commit 2, PM scope addition F6): drop `x` from routing rows in route_log.py + its tests. route_model.log_obs reads a["dispatch"]["x"] (other worker's file): test_route fails on this branch alone until that change lands; merge after it.
Traps: hook addContext writes one JSON object per run -> notes are collected and written once in main's finally. Cancel abandon needs the ledger dispatch row's task (prose Task -> null -> skipped); candidate = the task's only open attempt in the project.
