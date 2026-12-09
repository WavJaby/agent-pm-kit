# agent-pm-kit

agent-pm-kit is a Claude Code plugin for coordinating a PM session with worker agents. Its mechanisms include:

- Model-and-effort routing by task kind, ranked from benchmark priors and the kit's own worker outcomes.
- Subscription-window pacing across several accounts, with usage policies and quota reports.
- Context-cap bands and a clean-point, self-queued PM compact in T3 Code.
- A project ledger that blocks a turn ending with an unrecorded manager message.
- A private project-docs corpus with a pre-commit drift gate and hidden per-file notes.
- Personal memory shared across configured Claude Code, Codex, and Antigravity environments.

## Get started

Add the marketplace and install the plugin from a terminal:

```sh
claude plugin marketplace add WavJaby/agent-pm-kit
claude plugin install agent-pm-kit@agent-pm-kit
```

Then start a new Claude Code session, run `/agent-pm-kit:setup`, and choose which integrations to enable. See [INSTALL.md](INSTALL.md) for requirements, setup, settings, and removal.

## Feature support

The PM always runs in Claude Code, in a terminal or inside T3 Code. The columns show where workers run and which host the PM uses; each cell gives kit support as `PM / worker`. Worker support covers participation in the kit workflow, not simply a runtime's native agent feature.

| Area | Feature | T3 Code | Claude Code CLI | Codex CLI | Antigravity `agy` CLI |
|---|---|---|---|---|---|
| Dispatch & routing | Dispatch workers through the kit | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Dispatch & routing | Cross-provider worker dispatch | ✅ / ✅ | 📋 / 📋 | 📋 / 📋 | 📋 / 📋 |
| Dispatch & routing | Quota-aware account and model routing | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Worker lifecycle | Briefs, roles, and reporting rules | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Worker lifecycle | Steer or cancel a running worker | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Worker lifecycle | Worker questions to the PM | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Worker lifecycle | Worktree isolation | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Worker lifecycle | Per-dispatch lifecycle log | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Context & compaction | Context-cap bands | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Context & compaction | Kit-managed compact and continuation | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 | ❌ / 📋 |
| Context & compaction | Configure PM and worker effort | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Quota | Multi-platform quota sampling and report, including Antigravity window fit | ✅ / ✅ | ✅ / ✅ | ✅ / ✅ | ✅ / ✅ |
| Quota | Per-account pacing and policy | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Quota | Per-plan cost and per-dispatch wall time | 🚧 / 🚧 | 🚧 / 🚧 | ❌ / 📋 | ❌ / 📋 |
| Quota | Model board | 🚧 / 🚧 | 🚧 / 🚧 | ❌ / 📋 | ❌ / 📋 |
| Rules & memory | Core rules and opt-in rule modules | ✅ / ✅ | ✅ / ✅ | ❌ / ✅ | ❌ / ✅ |
| Rules & memory | Shared personal-memory store and index | ✅ / ✅ | ✅ / ✅ | ❌ / ✅ | ❌ / ✅ |
| Project-docs | Docs corpus, ledger, and drift checks | ✅ / ✅ | ✅ / ✅ | ❌ / 📋 | ❌ / 📋 |
| Project-docs | Stop-hook checks and pre-commit gate | ✅ / ✅ | ✅ / ✅ | ❌ / ❌ | ❌ / ❌ |
| Setup | Setup and configuration integration | ✅ / ✅ | ✅ / ✅ | ❌ / ✅ | ❌ / ✅ |

✅ supported · 🚧 in development · 📋 planned · ❌ not supported · ➖ not applicable. Runtime-only features without a kit binding are not counted as kit support. T3 Code workers on Codex or Antigravity can receive configured rules, but Claude hooks do not run in those worker sessions.

## Data attribution

The routing priors in `plugins/agent-pm-kit/skills/delegation-orchestrator/data/benchmarks.json` carry no benchmark values: they ship the source declarations (CC BY 4.0, with attribution), the task-kind mapping and the anchor models. Setup asks before downloading values to your local state; the download date is recorded with them:

- Arena (formerly LMArena): `lmarena-ai/leaderboard-dataset` on Hugging Face, subsets `agent_steerability`, `search` and `agent` (cost per task), latest split.
- Epoch AI, “Capabilities & benchmarking”: [epoch.ai/benchmarks](https://epoch.ai/benchmarks), Epoch Capabilities Index (`eci_scores.csv`).

Licence: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: model selection, per-effort cost ratios derived from the Arena cost column, JSON layout. Not used: Artificial Analysis and Vals. Never shipped: Terminal-Bench.

BenchLM is optional, separately approved, and off by default. On approval, setup downloads its FrontierCode 2.0 and Terminal-Bench 4.1 values and per-effort tables locally; the plugin ships none of them. BenchLM data is [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) and may be used commercially only with a BenchLM license. Changes: model selection, per-effort rows parsed from model pages, JSON layout.

## Development

See [DEVELOPMENT.md](DEVELOPMENT.md) for CI, local checks, and release steps. The plugin's user-facing changes are recorded in [CHANGELOG.md](plugins/agent-pm-kit/CHANGELOG.md).
