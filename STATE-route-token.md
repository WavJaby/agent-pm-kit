# STATE route-token-capline

Role: implementer. Task: route-token-capline. Kind: bounded.
Nodes: plan/plugin/scenario-review.md#P4, plugins/agent-pm-kit/hooks/dispatch-log.mjs, plugins/agent-pm-kit/hooks/session-note.mjs

## Status
- done: (1) dispatch-log routingInput: task = first Nodes id, `/` and `\` -> `_` (plan/x.md#P4 -> plan_x.md#P4); no Nodes line -> task null -> route_log refuses (one hook-errors row). (2) session-note capLine: no or unknown model -> every family's row (fable/opus/sonnet/haiku), all off -> no line; known family unchanged. Tests: real-shaped brief, Nodes-less refusal, cap rows; reverted fixes fail 5 tests. CHANGELOG Fixed x2 in both copies (identical).
- gates: node suite (`node --test plugins/agent-pm-kit/tests/*.mjs`): 244 pass, 1 skip, 0 fail in the last run. Two earlier full runs each failed one different test on a Windows temp-dir cleanup error (ENOTEMPTY / EPERM in tests/harness.mjs withHome); each passes alone; HEAD copy 243/244 pass. test_parity 29 OK; lint_public PASS (denylist absent in worktree); version_check FAIL at HEAD already (plugin.json 0.1.20, no `## [0.1.20]` section), not touched here.
- project CLAUDE.md: not found in the worktree or E:\MyProjects\agent-pm-kit; gates = the CI node/python steps for the touched files.
- next (PM): decide the audit join (trap 1); update plan P4 Bug / Haiku refit state lines.
- traps:
  1. Routing task (Nodes-derived) != transcript task (`Task:` first word, quota_lib.task_of). route_log audit (`worker_activity`, route_log.py ~l.239-256) keys worker activity by the transcript task, so it shows no worker activity for rows whose token differs from the Task name.
  2. Tokens are project-local ids (req:40, plan/x.md#S1) while the routing log is per OS user across projects: the same id in two projects counts as one attempt.
  3. Keep `_plain` (route_log) as is; the token derivation lives in the hook only.
