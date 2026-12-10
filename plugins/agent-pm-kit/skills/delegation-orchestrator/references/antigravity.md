# Binding: Antigravity workers

Load when the PM routes a worker to Antigravity (`agy`). A worker binding: the PM runs in T3 Code (`references/t3.md` stays loaded for every PM-side call) and reaches Antigravity through T3's `antigravity` provider (the official `agy acp`). Claude Code without T3 has no route here.

Terms, hard rules (Antigravity Additional Terms s.6 + FAQ, antigravity.google/terms and /docs/faq, read 2026-12-02, no date on either page). Permitted: the unmodified harness through its supported interfaces -- wrapped by a third-party UI over ACP (what T3 does), called as a tool or subagent from another harness, headless `agy -p`. Prohibited, never done or proposed by a PM:
- Antigravity credentials (OAuth tokens) used directly in any other software: no tool of this plugin reads, copies or forwards them; quota comes from the harness's own `/usage` (sampler rows, below).
- The harness as a raw model proxy for an external agent loop: a brief is a whole task the Antigravity agent runs with its own tools; never drive it turn by turn as a completion endpoint for the PM's loop.
- Entitlements shared, pooled or resold across users: one Antigravity login of the one manager; no second person's login, no account rotation.
- Consequence: suspension of Antigravity access with an appeal path; no effect on the Google account. The appeal is the manager's.

Quota: Antigravity's `/usage` has two groups, `Gemini Models` and `Claude and GPT models`, each with a 5 h and a weekly limit, drawn in proportion to token cost; a model draws on its group only (`quota_lib.T3_GROUPS`, `quota_lib.quota_group`). Both groups are budgets separate from every Claude account: `claude-opus-5-5` run inside Antigravity draws on `Claude and GPT models`, never on a Claude account's 5 h / 7 d. Readings: usage-log rows with `platform` `antigravity`, one per (group, window), from the Antigravity sampler. `quota_status.py --platform antigravity` gives each group its mode (§2 row: Stop / Hold5h / Savings / Sprint / Normal; ratio, forecasts) like a Claude account; route by that mode. `quota_series.py <since> --platform antigravity` lists the readings; `quota_fit.py` rejects them. No reading within the sampler's cadence: the group is unknown -> say so and do not route there by quota.

Routing (SKILL §3.1; per group the §2.1 target applies: each weekly window at 100 % by its reset, never a Stop group):
1. Candidates: `route.py rank <kind> --providers ... antigravity` scores Antigravity cells beside the Claude ones; budget = the model's group (`@Gemini_Models`, `@Claude_and_GPT_models`), priced and gated (Stop, Hold5h, stale reading) from that group's quota reading. A BEST or SUBSTITUTE link with harness `antigravity` -> start that worker here.
2. Model: the link's model id as named (`claude-opus-5-5` inside Antigravity draws on `Claude and GPT models`). Gemini cells have no own outcomes for this plugin's tasks until they accrue; the benchmark prior is all route.py has for them. The dispatch hook logs each Antigravity dispatch with a `Kind:` line (harness `antigravity`, effort = `thought_level`, budget = the model's group; a Claude model as its family key, e.g. `opus high antigravity @Claude_and_GPT_models`); `route.py record` closes it like a Claude dispatch. Not `gemini-4-carbon`: unpriced in `T3_PRICE` (price changed 2026-12-01), so its spend cannot be costed; shipped `route.forbid` rule `antigravity-gemini-4-carbon` drops it (a SUBSTITUTE line names the next chain).
3. Effort -> `thought_level` of the same name; above the model's highest value -> its highest (`claude-*` and `gemini-4-carbon`: `high`; `gemini-4-neon`, `gemini-4-hydrogen`: `xhigh`).
4. Task fit: mechanical, research, review and bounded slices first; a product-code slice with an open unknown stays on a Claude account or waits (shipped `route.forbid` rule `antigravity-unknown`). Reported field failure modes (google-antigravity forum topic 176775): edits outside the assigned scope, partial work reported done. §5 checks of the diff and the gates apply in full.

5. Web (T3 `agy acp`, probed 2026-12-10): `search_web` works; no page-reading tool of its own, and its terminal sandbox has no network and no `gh` config. It reads a page through T3's browser tools: `call_mcp_tool` on server `t3-code`, tool `tool_call`, name `preview_open` -> `preview_snapshot` -> `t3_preview_close`. T3 tells agents not to use them unasked: the brief of a slice that must read sources names these calls and says they are allowed, read-only, own tab closed after. That browser is the one the manager sees and may be signed in: public pages only, no form, no login.

Not for workers: the `gemini-pro-orchestrator*` models (a worker starts no subagents, `rules/worker.md`); a custom agent (`agy --agent`, `.agents/agents/*`, plugin agents and their subagents: billed at a higher custom-agent rate, maintainer comment on google-antigravity/antigravity-cli issue 1890; T3 runs the default agent), so never commit `.agents/agents/` into a worker's checkout.

## Start a worker
`delegate_task` with `target` `{providerInstanceId: "antigravity", model: <model>, options: {thought_level: <level>}}` (ids from `orchestrator_capabilities`), `isolation: "worktree"` for a repo-writing role, `role` as the brief's. Brief: the SKILL §4 non-Claude paste (its cap is the `default` entry: no Gemini family entry). `runtimeMode`: omit (inherits the PM's; a mode above the PM's is rejected) when the PM runs `auto`. Never `full-access`: unattended full approval, and agy's `--dangerously-skip-permissions` approves every tool call, sandbox escapes included (antigravity-cli issue 36; the maintainer recommends `"toolPermission": "proceed-in-sandbox"` instead, a host setting: the manager's). `approval-required` / `auto-accept-edits` pause for a person: only when the manager asks for a supervised worker.

## Start a worker on another provider
This file is that binding for Antigravity: *Start a worker* above. The installed `~/.gemini/config/rules/` files load through the entry setup writes in the T3 instance's `config/rules.json` (setup `compare --platform antigravity`, `t3` rows). Cannot: plugin hooks (session-start note, `pace`, session attribution) do not load in an Antigravity worker through T3; the SKILL §4 paste carries their lines, and the worker rules with them.

## Route a worker to an account
One Antigravity login per T3 instance: `providerInstanceId` `antigravity`. It is not in `~/.agent-pm-kit/accounts.json`; its budgets are the two groups (Quota above), chosen by model.

## Steer a running worker
`t3_thread_send` to its thread, as in `references/t3.md`.

## Answer a worker's question
PM-side: `references/t3.md`. The worker's question tool is `ask_question` (`rules/worker.md` Consult / raise).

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
