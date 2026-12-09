# agent-pm-kit

**Your AI office: you decide, the PM plans, workers ship.** agent-pm-kit is a Claude Code plugin that turns one session into a project manager (PM): it plans the work, splits it into briefs, hands each one to the right worker agent across Claude, Codex and Antigravity, reviews what comes back and lands it, while it keeps your quota and context in check.

```mermaid
flowchart TD
  M(["You · manager<br/>decide"]) -->|requests| PM["PM session<br/>plans · routes · reviews · lands"]
  PM -->|brief + doc-graph node ids| A["Claude · account A<br/>implementer"]
  PM -->|brief + node ids| B["Claude · account B<br/>reviewer"]
  PM -->|brief + node ids| C["Codex<br/>researcher"]
  PM -->|brief + node ids| D["Antigravity<br/>tester"]
  A & B & C & D -->|report| PM
```

A brief names its work item and context as node ids of the project's doc graph (`Nodes: plan/x.md#S3 src/a.py#parse`); the worker expands them with one `docs_graph.py around` call and reads only those sections, instead of the brief repeating them or the worker searching the docs.

## Why use it

- **Manage agents like a boss**: you talk to one PM; workers get written briefs with a role (implementer, researcher, designer, reviewer, tester), work in their own git worktree, ask the PM when a brief is unclear, and report back in a fixed shape the PM checks before landing.
- **Automatic work distribution**: each task is routed to a model, effort level and account by its kind, ranked from public benchmark data and the kit's own record of which workers finished which tasks.
- **Cross account and cross platform**: several Claude subscriptions, Codex and Antigravity (through T3 Code) in one pool; per-account pacing keeps each 5-hour and weekly window from running out early, and an HTML report shows use, spend and forecasts.
- **Spend less, get more done**: on the maintainer's own usage, the PM context cap cut cost per PM call by 36% (44% once settled, Dec 2026), and starting tasks on Haiku with escalation to Opus fit about 1.45x the tasks into the same quota (14-day median, Nov 2026). Numbers from one person's workload, not a controlled benchmark; the Haiku-started tasks were smaller on average.
- **Fewer compactions, no lost progress**: workers do the file reading, so the PM context grows by short reports instead of raw files; when it does compact, it does so at a clean point, and open requests, running workers and unlanded commits are re-injected from the project ledger.
- **Works overnight**: keep-alive wakes, self-queued compaction and logged "manager away" decisions let a T3 Code session keep dispatching and landing while you sleep; you review the logged decisions in the morning.
- **Nothing you asked for gets lost**: every message you send is recorded as a request in the project ledger; the PM cannot end its turn while one is unrecorded, and an open request stays visible until a document records its outcome.
- **Docs as a graph**: a private project-docs corpus with section ids, a request and state ledger, a graph query (`docs_graph.py around`), a pre-commit drift gate, and hidden per-file engineering notes, so agents read the few sections that matter instead of whole folders.
- **Personal memory everywhere**: one private store of your preferences and corrections, loaded by Claude Code, Codex and Antigravity alike.
- **Safe setup**: setup backs up before every change, restores byte-identical, never overwrites your own rules or settings, and asks before each integration.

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
