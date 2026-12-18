# Binding: Antigravity workers

Load when the PM routes a worker to Antigravity (`agy`). A worker binding, beside the PM's own (`references/t3.md` or `references/claude-code.md`, called PM binding below), which stays loaded for every PM-side call. In T3 Code the worker runs through T3's `antigravity` provider (the official `agy acp`); without T3, through `worker_run --harness antigravity` (headless `agy -p`).

Terms, hard rules (Antigravity Additional Terms s.6 + FAQ, antigravity.google/terms and /docs/faq, read 2026-12-02, no date on either page). Permitted: the unmodified harness through its supported interfaces -- wrapped by a third-party UI over ACP (what T3 does), called as a tool or subagent from another harness, headless `agy -p`. Prohibited, never done or proposed by a PM:
- Antigravity credentials (OAuth tokens) used directly in any other software: no tool of this plugin reads, copies or forwards them; quota comes from the harness's own `/usage` (sampler rows, below).
- The harness as a raw model proxy for an external agent loop: a brief is a whole task the Antigravity agent runs with its own tools; never drive it turn by turn as a completion endpoint for the PM's loop.
- Entitlements shared, pooled or resold across users: one Antigravity login of the one manager; no second person's login, no account rotation.
- Consequence: suspension of Antigravity access with an appeal path; no effect on the Google account. The appeal is the manager's.

Quota: Antigravity's `/usage` has two groups, `Gemini Models` and `Claude and GPT models`, each with a 5 h and a weekly limit, drawn in proportion to token cost; a model draws on its group only (`quota_lib.T3_GROUPS`, `quota_lib.quota_group`). Both groups are budgets separate from every Claude account: `claude-opus-5-5` run inside Antigravity draws on `Claude and GPT models`, never on a Claude account's 5 h / 7 d. Readings: usage-log rows with `platform` `antigravity`, one per (group, window), from the Antigravity sampler. `quota_status.py --platform antigravity` gives each group its state (`first | open | closed <why>`) and room, like a Claude account; route by that state. `quota_series.py <since> --platform antigravity` lists the readings; `quota_fit.py` rejects them. No reading within the sampler's cadence: the group is unknown -> say so and do not route there by quota.

Routing (SKILL §1 and §3.1; per group the §2 room applies: each weekly window at 100 % by its reset, never a closed group):
1. Candidates: `route.py rank <kind> --providers ... antigravity` scores Antigravity cells beside the Claude ones; budget = the model's group (`@Gemini_Models`, `@Claude_and_GPT_models`), priced and gated (`closed: 7d full`, `closed: 5h full`, stale reading) from that group's quota reading. A PICK line whose cell has harness `antigravity` -> start that worker here.
2. Model: the PICK cell's model id as named (`claude-opus-5-5` inside Antigravity draws on `Claude and GPT models`). Gemini cells have no own outcomes for this plugin's tasks until they accrue; the benchmark prior is all route.py has for them. The dispatch hook logs each Antigravity dispatch with a `Kind:` line (harness `antigravity`, effort = `thought_level`, budget = the model's group; a Claude model as its family key, e.g. `opus high antigravity @Claude_and_GPT_models`); `route.py record` closes it like a Claude dispatch.
3. Effort -> `thought_level` of the same name; above the model's highest value -> its highest (`claude-*` and `gemini-4-carbon`: `high`; `gemini-4-neon`, `gemini-4-hydrogen`: `xhigh`).
4. Task fit: mechanical, research, review and bounded slices first; a product-code slice with an open unknown is kind `unknown` (SKILL §3.1). Reported field failure modes (google-antigravity forum topic 176775): edits outside the assigned scope, partial work reported done. §5 checks of the diff and the gates apply in full.

5. Web: `search_web` works; no page tool of its own, and its terminal sandbox has no network and no `gh` config. Headless: a page needs a command outside the sandbox (its worker rules, *Reach*), listed as `escalation:`. In T3, pages are read through T3's browser tools: `call_mcp_tool` on server `t3-code`, tool `tool_call`, name `preview_open` -> `preview_snapshot` -> `t3_preview_close`. T3 tells agents not to use them unasked, so the brief names these calls and allows them: read-only, own tab closed after. That browser is the manager's and may be signed in: public pages only.

Not for workers: the `gemini-pro-orchestrator*` models (a worker starts no subagents, `rules/worker/worker.md`); a custom agent (`agy --agent`, `.agents/agents/*`, plugin agents and their subagents: billed at a higher custom-agent rate, maintainer comment on google-antigravity/antigravity-cli issue 1890; T3 runs the default agent), so never commit `.agents/agents/` into a worker's checkout.

## Start a worker
Without T3: `worker_run start --harness antigravity`, as in `references/claude-code.md` *Start a worker on another provider*; `--effort` = the `thought_level` value, `--network` is refused (no such switch). It runs sandboxed, and agy's auto mode judges each request to leave the sandbox. Writes outside its working directory (the worktree, or the project dir) are denied: the brief names only paths inside it (the state note: *Continue a capped worker*). A denied action can end the turn with no report; `wait` then prints `failed` and the `denial:` line.

In T3: `delegate_task` with `target` `{providerInstanceId: "antigravity", model: <model>, options: {thought_level: <level>}}` (ids from `orchestrator_capabilities`), `isolation: "worktree"` for a repo-writing role, `role` as the brief's. Brief: the SKILL §4 non-Claude paste (its cap is the `default` entry: no Gemini family entry), and no `State note:` line (*Continue a capped worker*). `runtimeMode`: omit (inherits the PM's; a mode above the PM's is rejected) when the PM runs `auto`. Never `full-access`: unattended full approval, and agy's `--dangerously-skip-permissions` approves every tool call, sandbox escapes included (antigravity-cli issue 36; the maintainer recommends `"toolPermission": "proceed-in-sandbox"` instead, a host setting: the manager's). `approval-required` / `auto-accept-edits` pause for a person: only when the manager asks for a supervised worker.

## Start a worker on another provider
This file is that binding for Antigravity: *Start a worker* above. The installed `~/.gemini/config/rules/` files load through the entry setup writes in the T3 instance's `config/rules.json` (setup `compare --platform antigravity`, `t3` rows). Cannot: plugin hooks (session-start note, `pace`, session attribution) do not load in an Antigravity worker through T3; the SKILL §4 paste carries their lines, and the worker rules with them.

## Route a worker to an account
One Antigravity login per T3 instance: `providerInstanceId` `antigravity`. It is not in `~/.agent-pm-kit/accounts.json`; its budgets are the two groups (Quota above), chosen by model.

## Steer a running worker
PM binding (T3: `t3_thread_send` to its thread).

## Answer a worker's question
PM binding. In T3 the worker's question tool is `ask_question` (`rules/worker/worker.md` Consult / raise); headless it ends its turn with `CONSULT:`.

## Continue a capped worker
A NEW worker with the same model and `thought_level`. Its brief names no `State note:` path (SKILL §4 does for other providers): the note is outside the worker's working directory, so headless (`worker_run`) the write is denied (*Start a worker*) and in T3 it stops for the manager's approval (seen 2026-12-18). The brief asks for done / next / traps in the report, and the PM writes the file. Cannot: `context_usage.py` reads Claude transcripts only, so the PM sees no context size for an Antigravity worker; the pasted cap and wrap-up percent are its only bound.

## Classify a failed worker
PM binding (T3: thread status by `t3_thread_list` / `t3_thread_read`). `authentication required`: agy is signed out; the manager signs in with `agy` in a terminal, then start again. A group at its limit: no new worker on that group's models until its reset (`quota_status.py --platform antigravity`). An error that Antigravity access is disabled: the worker is gone; start no Antigravity worker until the manager has resolved it, and tell the manager (*Notify the manager*).

## Wait for a background job
PM binding. A worker's own jobs follow the pasted `rules/worker/worker.md`.

## Keep the cache warm
PM binding.

## Compact at a clean point
PM binding.

## Set the PM's own effort
PM binding.

## Notify the manager
PM binding.
