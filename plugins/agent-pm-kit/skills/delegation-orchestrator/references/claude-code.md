# Binding: Claude Code

Load when the session has no T3 Code tools. Calls per `SKILL.md` §11 concept. A call marked "if available" is undocumented: use it only after the tool list or `claude --help` shows it.

Cannot: a worker on another provider; compacting the PM's own context; changing the PM's own effort mid-session; injecting a wake from outside the session (the `keepalive` job needs a `t3` CLI).

## Start a worker
`Agent` with `subagent_type: "agent-pm-kit:<role>"` = the brief's `Role:` line (`implementer`, `researcher`, `designer`, `reviewer`, `tester`), `model` = the PICK cell's model as an alias (`haiku`, `sonnet`, `opus`, `fable`: the Agent tool enum), always passed (omitted falls back to the agent definition's model, else the PM's; the dispatch hook reminds), `effort` (`low` .. `max`), `isolation: "worktree"` for a repo-writing role (the worktree branches from the default branch; one with no changes is removed). The role agent (plugin `agents/<role>.md`) loads its normal CLAUDE.md sources and global shared rules; no `omitClaudeMd` is set, and it has no Skill or Agent tool (researcher, designer, reviewer: no PowerShell either). The `session-note` SubagentStart hook gives it `rules/worker/worker.md` + the person's worker-binding modules, its context caps, skill files by path and read-first project CLAUDE.md paths (local and `.claude/` variants included) for its working directory and every ancestor; the brief need not name them. Its turn 1 is about a third of a `general-purpose` worker's (10.7K vs 32.2K tokens, one probe). A worker that needs a skill listing, a subagent or the PM's full rules: `general-purpose`. It runs in the background; its report arrives as a completion notification. Stop one no longer needed with `TaskStop`.

## Start a worker on another provider
Cannot. Route the slice to a Claude model by §3 and say so in the reply.

## Route a worker to an account
- `Agent` workers run on the PM session's own account.
- Another account, if available: a background session under that account's config dir, `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/accounts.py" run NAME -- --bg -w <task> -n <task> --model <alias> --effort <level> "<brief>"` (`--bg`, `-w`, `-n`, `--model`, `--effort` are each in `claude --help`; their combination with `--bg` is not documented). Background sessions are per config dir: `tools/accounts.py run NAME -- agents` / `logs <id>` / `stop <id>` reach them. The brief names a report file; the PM waits on it (*Wait for a background job*). Steering it: `ListAgents` lists local sessions of other config dirs too, so `SendMessage` by its `-n` name may reach it; delivery across config dirs is not documented, so the report file stays the channel.

## Steer a running worker
`SendMessage` with `to` = the worker's name or agent id. It also continues a worker whose report already returned, with its context intact (Agent tool description; not probed here): the path for a granted `need` (SKILL §5 step 6), after `context_usage.py --extend K --session <agent id from its cap message>`. Whether that id equals the `agentId` the Agent result shows was not probed: send to the result's id or name.

## Answer a worker's question
No consult path for a native `Agent` worker: its question is answered at its turn end with `SendMessage` to its agent id (*Steer a running worker*), gated per SKILL §5 step 3. A mid-run consult needs a T3 `delegate_task` worker (`references/t3.md`).

## Continue a capped worker
A new `Agent` call whose prompt names the capped branch and the state note committed in it; with `isolation: "worktree"` its worktree branches from the default branch, so the prompt's first step is `git merge <capped branch>` (SKILL §11). Same for an escalation. Never `SendMessage` to the capped worker unless its `need` was granted: a send resumes it from its full transcript.

## Classify a failed worker
The failure arrives in the worker's completion notification. Resuming by itself after a rate limit is not documented for an `Agent` worker: after the reset, check its worktree for running jobs of its own, then start a new `Agent` from its state note. A background session: `tools/accounts.py run NAME -- agents` shows its state; replace it only when it has stopped.

## Wait for a background job
Bash `run_in_background` with a command that exits on the result file and prints the verdict line (e.g. `until [ -f <result> ]; do sleep 5; done; grep -m1 <verdict> <result>`); its exit is the completion notification. One event per occurrence instead: `Monitor`.

## Keep the cache warm
`CronCreate` one-shot (`recurring: false`), cron pinned to about 50 min ahead on a minute that is not :00 or :30, prompt `[keepalive] check workers/jobs; one line`. Scheduled prompts fire only while the session is idle and live only in this session. On each wake, while workers or builds run, arm the next one; when none runs, `CronDelete` the pending one. Not idle-aware: a wake soon after a real turn costs one cache-read turn. No recurring job: it fires up to half its period late (max 30 min), past the 1 h TTL. A fired prompt is recorded `isMeta` + `promptSource: "system"` (fixture `tests/fixtures/messages/cc-cron-wake.jsonl`): not a manager message, no `rec` key owed.

## Compact at a clean point
Cannot: no tool runs `/compact`, and a scheduled or cross-session `/compact` arrives as plain text. Check the clean point (§7): `node "<plugin>/hooks/project-state.mjs" pending "<transcript>"` (the line with this session's path is in the SessionStart injection), then `docs_state.py show --clean --session <id> --messages <keys>` (`<id>` = this session's id, in the SessionStart injection); exit 0 = clean. Tell the manager that `/compact` is clean now (a notice; the PM does not wait). Work in flight that needs room: extend yourself first (`context_usage.py --extend K`), no manager yes. The manager's next message after it is the continuation (a manager message like any other: record it); the SessionStart `compact` hook injects `docs_state.py show` and `context_usage.py --state`, so the PM needs nothing from the summary.

## Set the PM's own effort
Cannot mid-session: the PM runs at the effort it started with (`claude --effort <level>`). Give a turn that needs high effort to a worker started with `effort: "high"` instead.

## Notify the manager
`PushNotification` (desktop notification; a phone push with Remote Control).
