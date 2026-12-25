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

A brief names its work item and context as node ids of the project's doc graph (`Nodes: plan/x.md#S3 src/a.py#parse`); the worker expands them with one `docs_graph.mjs around` call and reads only those sections, instead of the brief repeating them or the worker searching the docs.

## Why use it

- 👔 **Boss mode**: talk to one PM → workers get role briefs, own worktrees, report back → PM reviews → lands
- 🧭 **Auto routing**: task kind → model × effort × account, from benchmarks + own track record
- 🔀 **Cross account & platform**: several Claude accounts + Codex + Antigravity in one pool; 5h / weekly pacing; HTML quota report
- 💰 **Spend less**: PM cost per call −36% (context cap); Haiku-first ≈ 1.45× tasks per quota¹
- 🧠 **Fewer compactions, no lost progress**: workers read the files, PM gets short reports; compacts at clean points, state re-injected from the ledger
- 🌙 **Works overnight**: keep-alive wakes + self-compaction + logged "manager away" decisions for your morning review
- 📌 **Nothing gets lost**: every message → ledger request; PM can't end a turn with one unrecorded
- 🕸️ **Docs as a graph**: section ids, request ledger, `docs_graph.mjs around`, drift gate, hidden per-file notes
- 🗂️ **One memory everywhere**: your preferences load in Claude Code, Codex and Antigravity
- 🛟 **Safe setup**: backup first, byte-identical restore, never overwrites your rules, asks per integration
- 🩺 **Self-check**: `/agent-pm-kit:doctor` → say what looks wrong → cause + one proposed fix, applied only on your yes

¹ Maintainer's own usage, Nov–Dec 2026, not a controlled benchmark: −36% per PM call after the context cap (−44% once settled); 1.45× = 14-day median, Haiku-started tasks were smaller on average.

## Get started

Add the marketplace and install the plugin from a terminal:

```sh
claude plugin marketplace add WavJaby/agent-pm-kit
claude plugin install agent-pm-kit@agent-pm-kit
```

Then start a new Claude Code session, run `/agent-pm-kit:setup`, and choose which integrations to enable. See [INSTALL.md](INSTALL.md) for requirements, setup, settings, and removal.

## Feature support

The PM runs in Claude Code, in a terminal or inside T3 Code, or in Codex or Antigravity inside T3 Code. The first four columns name the PM's platform and give `PM / worker`: what that PM can do, and what a worker on the same platform gets there. The last two are workers only: the headless `codex` and `agy` CLIs a terminal PM starts. A PM can start workers on every platform its host offers. The table covers participation in the kit workflow, not a runtime's native agent feature.

| Area                 | Feature                                                                          | Claude Code in T3 Code | Codex in T3 Code | Antigravity in T3 Code | Claude Code CLI | Codex CLI (worker) | Antigravity `agy` CLI (worker) |
| -------------------- | -------------------------------------------------------------------------------- | ---------------------- | ---------------- | ---------------------- | --------------- | ------------------ | ------------------------------ |
| Dispatch & routing   | Dispatch workers through the kit                                                 | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Dispatch & routing   | Cross-provider worker dispatch                                                   | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Dispatch & routing   | Quota-aware account and model routing                                            | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Worker lifecycle     | Briefs, roles, and reporting rules                                               | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Worker lifecycle     | Steer a running worker                                                           | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ⚠️         | ❌                 | ❌                             |
| Worker lifecycle     | Cancel a running worker                                                          | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Worker lifecycle     | Worker questions to the PM                                                       | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ⚠️         | ⚠️                 | ⚠️                             |
| Worker lifecycle     | Worktree isolation                                                               | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Worker lifecycle     | Gitignored project rules and skills (`.agents/`, `.claude/`) in worker worktrees | ✅ / ⚠️                | ✅ / ⚠️          | ✅ / ⚠️                | ✅ / ⚠️         | ⚠️                 | ⚠️                             |
| Worker lifecycle     | Per-dispatch lifecycle log                                                       | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Context & compaction | Context caps and reminders                                                       | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ⚠️                 | ⚠️                             |
| Context & compaction | Compact at a clean point, continue a capped worker                               | ✅ / ✅                | ⚠️ / ✅          | ❌ / ✅                | ⚠️ / ✅         | ✅                 | ✅                             |
| Context & compaction | Configure PM and worker effort                                                   | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ⚠️ / ✅         | ✅                 | ✅                             |
| Quota                | Multi-platform quota sampling and report                                         | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Quota                | Per-account pacing and policy                                                    | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Quota                | Per-plan cost and per-dispatch wall time                                         | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Quota                | Model board                                                                      | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Rules & memory       | Core rules and opt-in rule modules                                               | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Rules & memory       | Shared personal-memory store and index                                           | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Project-docs         | Docs corpus, ledger, and drift checks                                            | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |
| Project-docs         | Stop-hook checks and pre-commit gate                                             | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ⚠️                 | ✅                             |
| Setup                | Setup and configuration integration                                              | ✅ / ✅                | ✅ / ✅          | ✅ / ✅                | ✅ / ✅         | ✅                 | ✅                             |

✅ supported · ⚠️ partly, see below · ❌ not supported.

- **Setup needed on Codex and Antigravity**: the rules and hooks reach them once `/agent-pm-kit:setup`, run in Claude Code, has installed them there; Codex also asks you to trust the hooks once. No PM binding exists for a Codex or `agy` session in a plain terminal.
- **Steering and questions without T3 Code**: a native Claude subagent can be steered while it runs; a worker started through a CLI can be stopped at any time, but answered and continued only after its turn ends. No worker asks in the middle of a turn there.
- **Gitignored project rules and skills**: they reach a worker's worktree when they live in a private git repository of their own (`.agents/`, `.claude/`, no remote); in T3 Code that repository must be one of the project's folders. In worktrees the kit creates, ignored files listed in `.worktreeinclude` are copied too. Any other ignored file stays in the main checkout. Tracked rule files (`AGENTS.md`, `CLAUDE.md`) reach every worker.
- **Compaction**: only a Claude PM in T3 Code is known to compact itself at a clean point. In the Claude Code CLI you run `/compact` when the PM says so, and the project state is injected again. On Codex the self-queued compaction is wired but untested. An Antigravity PM continues in a fresh thread. A capped worker continues in a new worker everywhere.
- **PM effort in the Claude Code CLI** is set when the session starts.
- **Codex CLI workers** get their rules and context cap written into the brief; the kit's reminders and Stop checks are not confirmed to run in `codex exec`. **`agy` CLI workers** get rules, cap and Stop checks from the hooks; the reminder during a turn is not confirmed there. The pre-commit gate runs on every platform.

Without T3 Code, the PM starts Codex and Antigravity workers, and Claude workers on your other accounts, through the installed CLIs, once you allow it in setup.

## Data attribution

The routing priors in `plugins/agent-pm-kit/skills/delegation-orchestrator/data/benchmarks.json` carry no benchmark values: they ship the source declarations (CC BY 4.0, with attribution), the task-kind mapping and the anchor models. Setup asks before downloading values to your local state; the download date is recorded with them:

- Arena (formerly LMArena): `lmarena-ai/leaderboard-dataset` on Hugging Face, subsets `agent_steerability`, `search` and `agent` (cost per task), latest split.
- Epoch AI, “Capabilities & benchmarking”: [epoch.ai/benchmarks](https://epoch.ai/benchmarks), Epoch Capabilities Index (`eci_scores.csv`).

Licence: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changes: model selection, per-effort cost ratios derived from the Arena cost column, JSON layout. Not used: Artificial Analysis and Vals. Never shipped: Terminal-Bench.

BenchLM is optional, separately approved, and off by default. On approval, setup downloads its FrontierCode 2.0 and Terminal-Bench 4.1 values and per-effort tables locally; the plugin ships none of them. BenchLM data is [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) and may be used commercially only with a BenchLM license. Changes: model selection, per-effort rows parsed from model pages, JSON layout.

## Development

See [DEVELOPMENT.md](DEVELOPMENT.md) for CI, local checks, and release steps. The plugin's user-facing changes are recorded in [CHANGELOG.md](plugins/agent-pm-kit/CHANGELOG.md).
