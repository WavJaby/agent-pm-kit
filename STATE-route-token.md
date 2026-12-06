# STATE route-token-capline

Role: implementer. Task: route-token-capline. Kind: bounded.
Nodes: plan/plugin/scenario-review.md#P4, plugins/agent-pm-kit/hooks/dispatch-log.mjs, plugins/agent-pm-kit/hooks/session-note.mjs

## Status
- done 159e59b: capLine lists every family's row when the model is unknown (fix 2; PM accepted).
- done (routing redo, PM review of 159e59b): routing task = the first word of the brief's `Task:` line, derived in route_log hook through quota_lib.worker_tags (shared with load_usage); the hook passes the brief text; stdin read as UTF-8. Nodes-token code reverted. CHANGELOG Fixed bullet, SKILL §4 sentence, JS and Python tests updated.
- traps:
  1. T3-delegated and Codex sessions: quota_lib `_session` drops a Task line with more than one word (prose guard), so their transcript task is None where the routing task keeps the first word. Token names agree.
  2. This machine's locale is UTF-8 (cp65001): the cp1252 stdin failure cannot be reproduced here; the UTF-8 read is verified by reading, not by a failing test.
