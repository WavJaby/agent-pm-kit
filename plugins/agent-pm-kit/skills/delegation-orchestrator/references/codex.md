# Binding: Codex PM in T3 Code

Load when the PM runs on Codex under T3 Code: its T3 tools are `mcp__t3_code_direct__<tool>`, not Claude's `mcp__t3-code__<tool>`. Calls per `SKILL.md` §11 concept. Where a section says "as `references/t3.md`", its calls hold with the `mcp__t3_code_direct__` prefix. A tool missing from the tool list is missing, not renamed. Claude PM: `references/t3.md`.

Sandbox: the PM's shell has no network, and plain `uv` and `git commit` are denied. Each needs a one-command escalation request (`sandbox_permissions: require_escalated` + one-line justification, `rules/worker/worker.md` *Reach*): the delegation scripts (`uv run --no-project ...`) and any network read. One request per command.

State notes (SKILL §4): `<state>/state-notes` is outside the workspace. A Codex worker writes there without a request only when setup's Codex step added it to `writable_roots` (`--writable-root state-notes=yes`; probe 2026-12-14, T3-delegated `gpt-6-luna`: a listed root was writable, an unlisted sibling denied); otherwise each write takes an escalation request.

## Start a worker
No native subagent on Codex: every worker is `mcp__t3_code_direct__delegate_task`, model and effort in `target` and `target.options` (`reasoningEffort` for a Codex model). `isolation: "worktree"` for repo-writing roles; async (no `mode: "wait"`), so the report arrives as a task notification. The native-`Agent` branch of `references/t3.md` does not apply.

## Start a worker on another provider
As `references/t3.md`: `delegate_task` with that provider's model in `target`, its brief an ordinary brief (rules and note from its hooks, SKILL §4). A Claude-model worker is the same call with the Claude provider.

## Route a worker to an account
As `references/t3.md`: `delegate_task` with `providerInstanceId`.

## Steer a running worker
`mcp__t3_code_direct__t3_thread_send` to its thread. No native message tool. A granted `need <K>K`: `context_usage.py --platform codex --extend K --session <id>` first, then the send; `<id>` = the id its cap message names.

## Answer a worker's question
As `references/t3.md`, with `mcp__t3_code_direct__t3_pending_request` (`read`, `respond`), `mcp__t3_code_direct__t3_thread_send` (`CONSULT-ANSWER:`) and `mcp__t3_code_direct__delegate_task` in async mode. No native question path. Manager-away fallback and *Notify the manager* as `references/t3.md`.

## Continue a capped worker
As `references/t3.md`, with `mcp__t3_code_direct__delegate_task`: a new worktree, first step `git merge <capped branch>`; `t3_thread_send` to the capped thread only for a granted `need`. Context size: a Codex worker `context_usage.py --platform codex --session <id>`; a Claude worker `context_usage.py --session <id>`.

## Classify a failed worker
As `references/t3.md`, with `mcp__t3_code_direct__t3_thread_list` and `mcp__t3_code_direct__t3_thread_read`. End a worker no longer needed with `mcp__t3_code_direct__task_cancel`.

## Wait for a background job
A background shell task that exits on the result file and prints the verdict line; then `mcp__t3_code_direct__t3_background_wait` with its task id before ending the turn.

## Keep the cache warm
As `references/t3.md`: `keepalive arm` with the session id the SessionStart note's `pending` line names; the wake is a `t3 thread send`. The 1 h TTL it aims at is Claude's; Codex's cache TTL is unmeasured.

## Compact at a clean point
As `references/t3.md`, with `mcp__t3_code_direct__t3_thread_send` mode `queue` for `/compact`, then the continuation line. Unmeasured on Codex: confirm that a queued `/compact` compacts a Codex thread before relying on it.

## Set the PM's own effort
`mcp__t3_code_direct__t3_thread_configure` with the Codex effort option (`reasoningEffort`) in `options`.

## Notify the manager
No `PushNotification` (a Claude Code tool): the reply in the thread is the only channel.
