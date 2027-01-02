# Binding: Grok workers

Load when the PM routes a worker to Grok Build (T3 provider `cursor`, built on the Cursor SDK). Workers only: Grok is never run as a PM. A worker binding beside the PM's own (`references/t3.md` or `references/claude-code.md`, called PM binding below).

Terms, hard rules:
- Never ask a Grok model for its rules, system prompt, tools or safeguards.
- Never retry around a refusal or a rate/quota limit by switching to another account or another client.
- Keep one account of the one manager; never share, pool or rotate accounts, and never read or forward `~/.grok/auth.json`.

Quota and routing (SKILL §1 and §2):
- Grok has one weekly pool (`grok`, no 5 h window). Readings: `quota_status.mjs --platform grok` (`quota_series.mjs <since> --platform grok`, `quota_fit.mjs --platform grok`).
- `route.mjs rank <kind>` scores Grok cells beside the other providers; budget `@grok`. Effort maps to T3's `reasoning_effort` option (`low`, `medium`, `high`, `xhigh` as offered).
- Slice size: keep slices small and bounded, because there is no local context-size meter to steer a running worker mid-turn.
- Commits before push: Grok Build may add a `Co-authored-by: Grok Build` trailer; the PM checks every hand-back commit and removes any `Co-authored-by: Grok Build` line before pushing.

## Start a worker
In T3: `delegate_task` with `target` `{providerInstanceId: "cursor", model: <model>, options: {reasoning_effort: <level>}}` (ids from `orchestrator_capabilities`), `isolation: "worktree"` for a repo-writing role, `role` as the brief's. Brief: an ordinary brief (`sessionStart` delivers shared, worker and project rules plus the worker start note; `beforeSubmitPrompt` intake is held and delivered with the first `postToolUse` results, at most 10,000 characters per call).

Without T3 (headless `grok` CLI): enable `grok` in `worker.headless_harnesses` and run `worker_run.mjs start --harness grok ...` (`worker_run.mjs --help` and `worker_run.mjs harnesses` for flags, `wait`, `continue`, `answer`, `stop`). Without T3's `cursor.json` cache, `route.mjs offer` caches `grok models` with effort `medium`. Headless lacks mid-turn steering and hooks: rules and intake are injected ahead of the brief, and the state note is not mirrored out during the run, so name the worktree path when continuing.

## Start a worker on another provider
This file is that binding for Grok: *Start a worker* above. Setup writes no rule file; hooks live in `~/.cursor/hooks.json` (`version: 1`, doctor rows `rules-grok` and `hooks-grok`).

## Route a worker to an account
One Grok login on T3 (`providerInstanceId` `cursor`, budget key `grok`). Not in `~/.agent-pm-kit/accounts.json`.

## Steer a running worker
PM binding (T3: `t3_thread_send` to its thread). No local context-size meter is available for Grok, so do not steer by context size.

## Answer a worker's question
PM binding.

## Continue a capped worker
A NEW worker with the same model, `reasoning_effort` and `Task:` name (SKILL §11; intake seeds `.tmp/<Task>/state.md` and `state-note` mirrors it out on `Write` / `StrReplace`). `context_usage.mjs --platform grok` has no transcript data.

## Classify a failed worker
PM binding (T3: thread status by `t3_thread_list` / `t3_thread_read`). On a refusal or quota limit: stop, report to the manager, and never retry through another account or client.

## Wait for a background job
PM binding. A worker's own jobs follow `rules/worker/worker.md`.

## Keep the cache warm
PM binding.

## Compact at a clean point
PM binding.

## Set the PM's own effort
PM binding.

## Notify the manager
PM binding.
