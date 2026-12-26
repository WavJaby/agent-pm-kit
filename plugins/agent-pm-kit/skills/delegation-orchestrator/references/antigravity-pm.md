# Binding: Antigravity PM in T3 Code

Load when the PM runs on Antigravity under T3 Code: eager T3 tools are `mcp_t3-code_<tool>` (`mcp_t3-code_delegate_task`, `mcp_t3-code_orchestrator_capabilities`, `mcp_t3-code_task_status`, `mcp_t3-code_tool_search`, `mcp_t3-code_tool_call`), and deferred T3 tools run through `mcp_t3-code_tool_call` (`name` + `arguments`) or `mcp_t3-code_<tool>` when loaded directly (or `call_mcp_tool` on server `t3-code`). Calls per `SKILL.md` §11 concept. Where a section says "as `references/t3.md`", its calls hold through this T3 tool surface. A tool missing from the tool list and `mcp_t3-code_tool_search` is missing, not renamed. Claude PM: `references/t3.md`; Codex PM: `references/codex.md`; worker routing to Antigravity: `references/antigravity.md`.

PM models: `gemini-4-neon` and `gemini-4-hydrogen` only.

Skills by path: Antigravity loads no kit skills from `~/.agents/skills`; "load skill `agent-pm-kit:<name>`" means read `<plugin root>/skills/<name>/SKILL.md` (plugin root from `~/.agent-pm-kit/root`, also in the SessionStart note). Never write kit skills, junctions or symlinks into a workspace's `.agents/skills/`.

Sandbox: `run_command` runs sandboxed with no network and no access outside the workspace (plain `uv` and `git` on worktrees whose common dir sits outside the workspace are denied; a script that reads or writes `~/.agent-pm-kit` fails with EPERM). A command that needs any of them passes `BypassSandbox: true` on `run_command` (`rules/worker/worker.md` *Reach*); Antigravity's auto mode judges each request. One command per request.

Writes outside the workspace: judged by auto mode (`write_file` / `edit_file` on paths such as the personal store). When auto mode prompts or denies, keep writes inside the workspace or wait for the manager's approval.

## Start a worker
No native subagent for kit workers (`invoke_subagent` has no worktree isolation, bills custom agents higher, and is not tracked by the dispatch hook): every worker is `mcp_t3-code_delegate_task`, model and effort in `target` and `target.options` (`thought_level` for an Antigravity model, `reasoningEffort` for Codex, `effort` for Claude). `isolation: "worktree"` for repo-writing roles, dispatched one at a time as `references/t3.md`; async (no `mode: "wait"`), so the report arrives as a task notification. The native-`Agent` branch of `references/t3.md` does not apply.

## Start a worker on another provider
As `references/t3.md`: `mcp_t3-code_delegate_task` with that provider's model in `target`, its brief an ordinary brief (rules and note from its hooks, SKILL §4). A Claude- or Codex-model worker is the same call with that provider. Before routing a worker to Antigravity also load `references/antigravity.md`.

## Route a worker to an account
As `references/t3.md`: `mcp_t3-code_delegate_task` with `providerInstanceId`.

## Steer a running worker
`t3_thread_send` (via `mcp_t3-code_tool_call`) to its thread. No native message tool for kit workers. A granted `need <K>K`: `context_usage.mjs --platform <platform> --extend K --session <id>` first (`--platform antigravity` for Antigravity, `--platform codex` for Codex, omit for Claude), then the send; `<id>` = the id its cap message names.

## Answer a worker's question
As `references/t3.md`, with `t3_pending_request` (`read`, `respond`), `t3_thread_send` (`CONSULT-ANSWER:`) and `mcp_t3-code_delegate_task` in async mode. No native question path. Manager-away fallback and *Notify the manager* as `references/t3.md`.

## Continue a capped worker
As `references/t3.md`, with `mcp_t3-code_delegate_task`: a new worktree, first step `git merge <capped branch>`; `t3_thread_send` to the capped thread only for a granted `need`. Context size: `context_usage.mjs --platform antigravity --session <id>` for an Antigravity worker, `--platform codex` for Codex, omit `--platform` for Claude.

## Classify a failed worker
As `references/t3.md`, with `t3_thread_list` and `t3_thread_read`. End a worker no longer needed with `task_cancel`.

## Wait for a background job
`run_command` with a short `WaitMsBeforeAsync` (e.g. `500`) and `NotificationTimeoutSeconds` on a command that exits on the result file and prints the verdict line; its completion notification wakes the PM. Where a job is watched via T3, call `t3_background_wait` with its task id before ending the turn.

## Keep the cache warm
As `references/t3.md`: `keepalive arm` with the session id (`conversationId`) the SessionStart note's clean-point line names; the wake is a `t3 thread send`. The 1 h TTL it aims at is Claude's; Antigravity's cache TTL is unmeasured.

## Compact at a clean point
As `references/t3.md`, with `t3_thread_send` mode `queue` for `/compact`, then the continuation line. Unmeasured on Antigravity: confirm that a queued `/compact` compacts an Antigravity thread before relying on it; otherwise start a fresh T3 thread at a clean point (`docs_state.mjs show --clean --session <id>` exits 0).

## Set the PM's own effort
`t3_thread_configure` (via `mcp_t3-code_tool_call`) with the Antigravity effort option (`thought_level`) in `options`.

## Notify the manager
No `PushNotification` (a Claude Code tool): the reply in the thread is the only channel.
