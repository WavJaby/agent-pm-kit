# Binding: Antigravity workers

Load when the PM routes a worker to Antigravity (Google's agent harness, `agy`). A worker binding, not a PM platform: the PM runs in T3 Code (`references/t3.md` stays loaded and covers every PM-side call) and reaches Antigravity through T3's `antigravity` provider, which runs the official `agy acp`. Claude Code without T3 has no route here (`references/claude-code.md`, *Start a worker on another provider*). One section per concept of `SKILL.md` §11; the rule lives there, the calls here.

Terms, hard rules (Antigravity Additional Terms s.6 + FAQ, antigravity.google/terms and /docs/faq, read 2026-12-02, no date on either page). Permitted: the unmodified harness through its supported interfaces -- wrapped by a third-party UI over ACP (what T3 does), called as a tool or subagent from another harness, headless `agy -p`. Prohibited, never done or proposed by a PM:
- Antigravity credentials (OAuth tokens) used directly in any other software: no tool of this plugin reads, copies or forwards them; quota comes from the harness's own `/usage` (sampler rows, below).
- The harness as a raw model proxy for an external agent loop: a brief is a whole task the Antigravity agent runs with its own tools; never drive it turn by turn as a completion endpoint for the PM's loop.
- Entitlements shared, pooled or resold across users: one Antigravity login of the one manager; no second person's login, no account rotation.
- Consequence: suspension of Antigravity access with an appeal path; no effect on the Google account. The appeal is the manager's.

Quota: Antigravity's `/usage` has two groups, `Gemini Models` and `Claude and GPT models`, each with a 5 h and a weekly limit, drawn in proportion to token cost; a model draws on its group only (`quota_lib.T3_GROUPS`, `quota_lib.quota_group`). Both groups are budgets separate from every Claude account: `claude-opus-5-5` run inside Antigravity draws on `Claude and GPT models`, never on a Claude account's 5 h / 7 d. Readings are usage-log rows with `platform` `antigravity`, one per (group, window) (`quota_lib.WINDOW_PLATFORMS`), from the Antigravity sampler when it is installed. `quota_status.py --platform antigravity` gives each group its mode (§2 row: Stop / Hold5h / Savings / Sprint / Normal; ratio, forecasts) like a Claude account; route by that mode. `quota_series.py <since> --platform antigravity` lists the readings; `quota_fit.py` rejects them. The report's Antigravity tab shows the windows, tokens per model from T3's turns, $ only for a model in `quota_lib.T3_PRICE`, and which group each model draws from. No reading newer than the sampler's cadence: the group is unknown -> say so and do not route there by quota.

Routing (when Antigravity rather than a Claude account; §2.1 target applies per group: each weekly window at 100 % by its reset, never a Stop group):
1. A Claude account from §2.1 first while one has a mode other than Stop, Hold5h or Savings: Claude workers load the plugin's rules and hooks, and their cost is measured (`quota_fit.py --by-task`).
2. Antigravity when §2.1 would wait (every Claude account Stop, Hold5h or Savings), or when a group's weekly reset is near with quota left that would expire (§2.1 end-of-week burst, applied to that group's windows).
3. Model inside Antigravity, by the class's Claude name (`routing.*`): `opus` / `sonnet` -> `claude-opus-5-5` / `claude-sonnet-5-5` (same model, group `Claude and GPT models`); `haiku` has no match there -> a Gemini model, named in the reply as a stand-in (§11). Gemini stand-ins, unmeasured for this plugin's tasks: Haiku classes -> `gemini-4-hydrogen` (the lowest priced Gemini 4 model in `T3_PRICE`); Opus classes when the `Claude and GPT models` group is Stop -> `gemini-4-neon`. Not `gemini-4-carbon`: unpriced in `T3_PRICE` (price changed 2026-12-01), so its spend cannot be costed.
4. Effort -> `thought_level` of the same name; above the model's highest value -> its highest (`claude-*` and `gemini-4-carbon`: `high`; `gemini-4-neon`, `gemini-4-hydrogen`: `xhigh`).
5. Task fit: mechanical, research, review and bounded slices first; a product-code slice with an open unknown stays on a Claude account or waits. Reported field failure modes (google-antigravity forum topic 176775): edits outside the assigned scope, partial work reported done. §5 checks of the diff and the gates apply in full.

Not for workers: the `gemini-pro-orchestrator*` models (a worker starts no subagents, `rules/worker.md`); a custom agent (`agy --agent`, `.agents/agents/*`, plugin agents and their subagents: billed at a higher custom-agent rate, maintainer comment on google-antigravity/antigravity-cli issue 1890; T3 runs the default agent), so never commit `.agents/agents/` into a worker's checkout.

## Start a worker
`delegate_task` with `target` `{providerInstanceId: "antigravity", model: <model>, options: {thought_level: <level>}}` (ids from `orchestrator_capabilities`), `isolation: "worktree"` for a repo-writing role, `role` as the brief's. Brief: `rules/worker.md` pasted in, plus its cap from `worker.caps_k` entry `default` (no Gemini family entry) and `worker.wrap_up_pct` (§4). `runtimeMode`: omit (inherits the PM's; a mode above the PM's is rejected) when the PM runs `auto`. Never `full-access`: unattended full approval, and agy's `--dangerously-skip-permissions` approves every tool call, sandbox escapes included (antigravity-cli issue 36; the maintainer recommends `"toolPermission": "proceed-in-sandbox"` instead, a host setting: the manager's). `approval-required` / `auto-accept-edits` pause for a person: only when the manager asks for a supervised worker.

## Start a worker on another provider
This file is that binding for Antigravity: *Start a worker* above. Cannot: plugin hooks (session-start note, `pace`, write-scope gate, session attribution) and the Claude rule files do not load in an Antigravity worker; the pasted `rules/worker.md` is its only copy of the rules.

## Route a worker to an account
One Antigravity login per T3 instance: `providerInstanceId` `antigravity`. It is not in `~/.agent-pm-kit/accounts.json`; its budgets are the two groups (Quota above), chosen by model.

## Steer a running worker
`t3_thread_send` to its thread, as in `references/t3.md`.

## Continue a capped worker
A NEW `delegate_task` with the same `target`, whose brief names the state note. Cannot: `context_usage.py` reads Claude transcripts only, so the PM sees no context size for an Antigravity worker; the pasted cap and wrap-up percent are its only bound.

## Classify a failed worker
By its T3 thread status (`t3_thread_list` / `t3_thread_read`), as in `references/t3.md`. A group at its limit: no new worker on that group's models until its reset (`quota_status.py --platform antigravity`). An error that Antigravity access is disabled: the worker is gone; start no Antigravity worker until the manager has resolved it, and tell the manager (*Notify the manager*).

## Wait for a background job
PM-side: `references/t3.md`. A worker's own jobs follow the pasted `rules/worker.md`.

## Keep the cache warm
PM-side: `references/t3.md`.

## Compact at a clean point
PM-side: `references/t3.md`.

## Set the PM's own effort
PM-side: `references/t3.md`.

## Notify the manager
PM-side: `references/t3.md`.
