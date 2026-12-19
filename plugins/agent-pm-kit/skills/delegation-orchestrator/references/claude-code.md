# Binding: Claude Code

Load when the session has no T3 Code tools. Calls per `SKILL.md` §11 concept. A call marked "if available" is undocumented: use it only after the tool list or `claude --help` shows it.

Cannot: steering a Codex or Antigravity worker while it runs; compacting the PM's own context; changing the PM's own effort mid-session; injecting a wake from outside the session (the `keepalive` job needs a `t3` CLI).

## Start a worker
`Agent` with `subagent_type: "agent-pm-kit:<role>"` = the brief's `Role:` line (`implementer`, `researcher`, `designer`, `reviewer`, `tester`), `model` = the PICK cell's model as an alias (`haiku`, `sonnet`, `opus`, `fable`: the Agent tool enum), always passed (omitted falls back to the agent definition's model, else the PM's; the dispatch hook reminds), `effort` (`low` .. `max`), `isolation: "worktree"` for a repo-writing role (the set branches from the default branch and stays for wrap-up, SKILL §8a). The role agent (plugin `agents/<role>.md`) loads its normal CLAUDE.md sources and global shared rules; no `omitClaudeMd` is set, and it has no Skill or Agent tool (researcher, designer, reviewer: no PowerShell either). The `session-note` SubagentStart hook gives it `rules/worker/worker.md` + the person's worker-binding modules, its context caps, skill files by path and read-first project CLAUDE.md paths (local and `.claude/` variants included) for its working directory and every ancestor; the brief need not name them. Its turn 1 is about a third of a `general-purpose` worker's (10.7K vs 32.2K tokens, one probe). A worker that needs a skill listing, a subagent or the PM's full rules: `general-purpose`. It runs in the background; its report arrives as a completion notification. Stop one no longer needed with `TaskStop`.

## Start a worker on another provider
Codex and Antigravity (and Claude on another account, *Route a worker to an account*) run headless through `worker_run` = `node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/worker_run.mjs"` (`--help`: every form). Antigravity: load `references/antigravity.md` first.

- `worker_run harnesses`: one line per harness, `on|off` (the manager's yes, `worker.headless_harnesses`) + its executable or `missing: <why>`. Rank only what can start: `route.py rank <kind> --providers claude-code [codex] [antigravity]`; `claude-code` `off`: only the PM's own account can run a worker (`Agent`), so take the PICK's model there when it names another account. A harness that is installed but `off`: the manager's yes first (setup step 7), then the printed `change:` command with the harnesses they named.
- `worker_run start --harness codex|antigravity --model M --effort E [--isolation worktree|none] [--from BRANCH] [--network] BRIEF_FILE`, M and E from the PICK cell. The brief file (`.tmp/pm/`) holds the SKILL §4 brief alone (the launcher prefixes the worker note for codex; antigravity gets its note and rules from its global hooks). Default isolation: a worktree for `Role: implementer`, else the project dir. The worktree starts at the local default branch, or at `--from BRANCH`. Prints `<id> <cwd> <run dir>` and returns at once; the worker outlives the call and this session.
- `--network` (Codex only): the sandbox has no network without it; pass it only when the brief names a gate that needs it.
- A worker in a worktree does not commit: the launcher commits its tree when it ends (nothing is committed in the project dir), `wip(<task>): headless hand-back`, and that hash is the hand-back hash (§5 step 4). It cannot merge either, so leave the integration step out of its brief: after `wait`, `git -C <worktree> merge <default branch>` is the PM's, then the gates; a failed gate -> `continue <id>` with the failure; conflicts -> leave the merge open and `continue <id>` naming the conflicted files: the worker edits them, the launcher's commit completes the merge. `commit_error:` = a hook refused it: the changes are staged in the worktree; `continue` the worker with the hook's message.
- Then `worker_run wait <id>` (*Wait for a background job*). It prints `<id> completed|failed|cancelled commit=<hash|none> escalations=<n|none|unknown>[ denials=<n>]`, then `error:`, `escalation:` (a command that ran outside the sandbox: check each against the brief), `denial:` lines and the report's `Status:` line. `unknown`: the CLI's own transcript was not found; check the requests the report lists against the diff. Exit 0 = completed, 1 = failed or cancelled, 3 = `--timeout` passed (no output: still running). The report is `<run dir>/report.md`. A denied action can end `completed`: with a `denial:` line, check the diff for the missing part.
- The launcher writes the ledger and routing rows; `route.py record` closes the attempt like any other. No longer needed: `worker_run stop <id> --reason TEXT`. `worker_run list [--all]` shows running, ended and `lost` runs; `lost`: `wait <id>` closes it as `failed`.
- The launched set stays for landing and wrap-up (SKILL §5 step 4 and §8a).

## Route a worker to an account
- `Agent` workers run on the PM session's own account.
- Another account: `worker_run start --harness claude-code --account NAME --model <alias> --effort E BRIEF_FILE`, NAME from `tools/accounts.py list` (the account whose `acct` the PICK line names), then as *Start a worker on another provider* describes, with these differences:
  - It is a full Claude Code session in auto mode under that account's config dir: its own hooks give it the worker rules and caps, so the kit must be installed there (setup step 6 shares plugins).
  - No sandbox: it commits and merges in its worktree by itself, so its brief keeps the integration step (§4); the launcher commits only what it left uncommitted. `--network` is refused, `escalations=none` always.
  - Nobody answers a permission prompt: what auto mode refuses is a `denial:` line.
  - The worker's own `pace` hook reminds it of its cap; a `need` can be granted: `context_usage.py --extend K --session <session>` (`session` in the run dir's `result.json`), then `worker_run continue`.

## Steer a running worker
`SendMessage` with `to` = the worker's name or agent id. It also continues a worker whose report already returned, with its context intact (Agent tool description; not probed here): the path for a granted `need` (SKILL §5 step 6), after `context_usage.py --extend K --session <agent id from its cap message>`. Whether that id equals the `agentId` the Agent result shows was not probed: send to the result's id or name.

`worker_run` worker: no message reaches a running turn. After it ended early with context to spare: `worker_run continue <id> TEXT|-` (`-` = stdin) resumes the same conversation in the same worktree and prints a new attempt id (`<id>.2`, `.3`); `wait` / `stop` on `<id>` act on the latest. Wrong direction while it runs: `stop` (its tree is committed on branch `<id>`, its attempt closes as `abandoned`), then `start` with the corrected brief, `--from <id>` when the work so far is worth keeping.

## Answer a worker's question
No consult path for a native `Agent` worker: its question is answered at its turn end with `SendMessage` to its agent id (*Steer a running worker*), gated per SKILL §5 step 3. A `worker_run` worker ends its turn with a `CONSULT: <question>` line, which `wait` prints: `worker_run answer <id> TEXT|-`, then `wait` again; its report row is written when the answered attempt ends. A mid-run consult needs a T3 `delegate_task` worker (`references/t3.md`).

## Continue a capped worker
A new `Agent` call whose prompt names the capped branch and the task's `State note:` line (SKILL §4); with `isolation: "worktree"` its worktree branches from the default branch, so the prompt's first step is `git merge <capped branch>` (SKILL §11). Same for an escalation. Never `SendMessage` to the capped worker unless its `need` was granted: a send resumes it from its full transcript. A `worker_run` worker: a new `worker_run start --from <capped run's branch>` whose brief names the state note (no merge step), never `continue` (it resumes the full context); no tool reads its context size, the cap in its worker note is the only bound.

## Classify a failed worker
The failure arrives in the worker's completion notification. Resuming by itself after a rate limit is not documented for an `Agent` worker: after the reset, check its worktree for running jobs of its own, then start a new `Agent` from its state note. A `worker_run` worker never resumes by itself: `wait` prints `failed` + `error:`; more in the run dir's `result.json` and `stderr.log`. A cause that passed (limit reset, network): `continue <id>`; `has no session id` -> `start` again. Sign-in or access errors: the manager's; Antigravity: `references/antigravity.md`.

## Wait for a background job
Bash `run_in_background` with a command that exits on the result file and prints the verdict line (e.g. `until [ -f <result> ]; do sleep 5; done; grep -m1 <verdict> <result>`); its exit is the completion notification. One event per occurrence instead: `Monitor`. A `worker_run` worker: `worker_run wait <id>` itself under `run_in_background`, no loop around it; stopped at the tool's time limit while the worker still runs -> start the same `wait` again.

## Keep the cache warm
`CronCreate` one-shot (`recurring: false`), cron pinned to about 50 min ahead on a minute that is not :00 or :30, prompt `[keepalive] check workers/jobs; one line`. Scheduled prompts fire only while the session is idle and live only in this session. On each wake, while workers or builds run, arm the next one; when none runs, `CronDelete` the pending one. Not idle-aware: a wake soon after a real turn costs one cache-read turn. No recurring job: it fires up to half its period late (max 30 min), past the 1 h TTL. A fired prompt is recorded `isMeta` + `promptSource: "system"` (fixture `tests/fixtures/messages/cc-cron-wake.jsonl`): not a manager message, no `rec` key owed.

## Compact at a clean point
Cannot: no tool runs `/compact`, and a scheduled or cross-session `/compact` arrives as plain text. Check the clean point (§7): `node "<plugin>/hooks/project-state.mjs" pending "<transcript>"` (the line with this session's path is in the SessionStart injection), then `docs_state.py show --clean --session <id> --messages <keys>` (`<id>` = this session's id, in the SessionStart injection); exit 0 = clean. Tell the manager that `/compact` is clean now (a notice; the PM does not wait). Work in flight that needs room: extend yourself first (`context_usage.py --extend K`), no manager yes. The manager's next message after it is the continuation (a manager message like any other: record it); the SessionStart `compact` hook injects `docs_state.py show` and `context_usage.py --state`, so the PM needs nothing from the summary.

## Set the PM's own effort
Cannot mid-session: the PM runs at the effort it started with (`claude --effort <level>`). Give a turn that needs high effort to a worker started with `effort: "high"` instead.

## Notify the manager
`PushNotification` (desktop notification; a phone push with Remote Control).
