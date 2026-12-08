---
name: delegation-orchestrator
description: PM rules for dispatching workers. Load before the first Agent, delegate_task or Workflow call in a session, and before choosing a worker's model, effort, context cap or quota mode, writing a brief, or merging a worker report. Holds the mode x model table driven by quota_status.py, one-item briefs, merge-then-dispatch, verify-before-relay, keep-alive wakes, context-budget bands and manager-away decision logging. Workers do not need it.
---

# Delegation orchestrator

PM-side rules only. Worker rules: `rules/worker.md` and the project CLAUDE.md, section Worker. The measurements behind the thresholds: `references/measurements.md`; read it only when a threshold is questioned.

Tools: every script below lives in `${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/` and runs as `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/<name>.py" [args]`; `--help` on each defines its output. State root `~/.agent-pm-kit/` (one per OS user, shared by every config dir).

Config: thresholds, context bands, worker caps and the routing pins are keys (`mode.*`, `context.*`, `worker.*`, `route.*`, `fit.*`, `report.*`, `pace.*`), named here by key only. Defaults and their meaning: `config.defaults.json` beside this file; the manager's changes: `~/.agent-pm-kit/delegation-orchestrator/config.json`. Values: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/config.py" show --skill delegation-orchestrator`; `set KEY VALUE` changes one (`--for 3h` / `--until HH:MM`: temporary, the permanent value returns at the end); `accounts NAME --policy P` sets an account's policy (§2.1). The session-start note names every non-default value and each account's policy; the `pace` hook adds a `CHANGE config` line when either changes.

Platform: this file names concepts only (*italic*, defined in §11). At session start check the tool list: T3 Code tools present (`delegate_task`, `t3_thread_send`) -> load `references/t3.md`, else `references/claude-code.md`. The binding maps each §11 concept to concrete calls and lists what the platform cannot do; where it cannot, follow its fallback. Before routing a worker to Antigravity (T3 Code only) also load `references/antigravity.md`.

## 1. Before each dispatch

1. Read the quota: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_status.py"` (per account: the mode -- its §2 row with its §2.1 policy applied --, used5, used7, linear share, ahead, rate, need, `ratio` = rate / need, the same three for the 5 h window, the report's 5 h and 7 d forecast, plan, policy, `t3_provider`; `--platform codex` for Codex). Each account line starts `<key>` (`acct`: 12 hex; `codex` for Codex; `?` if unknown), then `[<NAME>, <t3_provider>]` (NAME = `tools/accounts.py list`; unknown NAME prints `-`; no provider: `[NAME]`; both unknown: no label): route by that line, never by matching a name to a hash by hand. The mode is the first word after the key and its label; when the policy changed the row, the reason names both (`Sprint (burn; table Savings: ...)`). Report the mode, used7, linear share, ratio and the forecast lines per account; never compute them, or apply a policy, by hand.
   - Read both windows' time to reset, not only `ratio`: when an account's 7 d reset comes before its 5 h reset, §2.1 "End-of-week burst" decides, and it needs the 5 h : 7 d rate: `quota_series.py --rate 3` prints per account the rate and whether a burst fits the current 5 h window. Run it whenever a 7 d reset is within ~10 h.
   - No usage log yet (the `sample` job is not installed or has not run): say so, offer `/agent-pm-kit:setup` step 7, and use Normal.
2. Use the mode `quota_status.py` prints. Run it before every dispatch even when the `pace` hook said nothing: the hook is silent while every account reads Normal / `keep` (§7). `keep` (no 7 d rate yet, under 10 min of rows, and within `mode.ahead_max_pts` of the linear share): keep the current mode.
3. Route the slice: its kind, then `route.py rank <kind>` (§3.1). Outside Sprint, when BEST is not the cheapest listed chain (E%5h), first split the slice into items the cheapest listed chain can take (§3.2): that changes its kind.
4. When the mode changes, state the mode and why in the reply. An explicit mode from the manager overrides the computed one until the manager changes it. A temporary account policy the manager states ("burn until 18:00") is written with `tools/config.py accounts NAME --policy burn --until 18:00` (`--for 2h` for a duration; §2.1), so it survives compaction and ends by itself.

## 2. Mode x model table

| Row (check order) | Enter when | Workers |
|---|---|---|
| Stop | used5 = 100 or used7 = 100 (the account's real limits; no margin below them) | no new worker; running workers finish; resume after `resets_at` |
| Hold5h | the 5 h forecast runs out ≥ `mode.hold5h_early_h` hours before the 5 h reset | no new worker on this account; running workers finish; resume when the row clears (forecast recovers or the 5 h window resets); `route.py` drops its budgets |
| Savings | ratio > `mode.savings_ratio`, or ahead ≥ `mode.ahead_max_pts` (used7 minus the linear share, points) | by kind (§3.1); `route.py rank` gates `research` out of Savings |
| Sprint | ahead ≤ -`mode.ahead_max_pts` (mirror of Savings; holds without a 7 d rate, e.g. a week far behind after an early reset); or ratio < `mode.sprint_ratio`; or seven-day reset within `mode.sprint_reset_h` hours with ≥ `mode.sprint_left_pct` % left and ratio ≤ `mode.savings_ratio` | by kind (§3.1); keep every slot busy; no fastMode unless the manager turns it on; `migration-drain: on` (project-docs) and a `drain next:` line in `docs_state.py show` -> one low-priority docs-only drain worker at a time (M3 of that module, kind `design`), never ahead of real work; `drain all` (manager) lifts the one-at-a-time limit until the line says `none` |
| keep | no 7 d rate yet and \|ahead\| < `mode.ahead_max_pts` (a window start): keep the current mode (§1 step 2) | |
| Normal | `mode.sprint_ratio` ≤ ratio ≤ `mode.savings_ratio`, or no row above matches | by kind (§3.1) |

- Standing pipeline: plan -> brief -> implement; with several accounts each model mostly runs on its own account.
  1. Plan round (§3.2): a `plan` worker turns 2-3 queued items into cheap-ready briefs, one file per item in the project's plan dir. The PM checks each brief against the plan and decision records before dispatch (§5.3).
  2. Implementation of a brief: by kind (§3.1), one worker per brief. A failed round -> the chain's next step (§3.1).
  3. Design, ambiguity, root-causing an unknown failure, an unsplittable 13+ file change: kind `design` or `unknown` directly, no plan round (§3.2).
  4. Account: BEST's `@budget` (§2.1). `route.separate` keeps each model on its class of account so per-model %/$ weights separate. Refit with `quota_fit.py` once an account has `fit.min_intervals` new intervals; report a model's weight to the manager when its 10-90 % band is within +-20 %.
  - Stop row still applies. Main agent: the session's model; rank does not route it.
- Main agent effort (*Set the PM's own effort*): medium by default. Switch to high for a turn that judges a design, a rule conflict or a non-trivial diff, then back to medium, and say so in the reply. Basis: Claude Code keeps the prompt cache across effort changes on a subscription.
- A failed round is one whose gates did not pass. A round stopped at the context cap with no failed gate is not a failure: it continues on the same model and effort from its state note.
- Thresholds are first guesses, re-fit from measured burn (`references/measurements.md`); change them with `tools/config.py set`, never by editing a tool.
- Concurrency: no quota-side worker-count cap in any mode. Target: each account's 7 d window at exactly 100 % at its reset, 5 h windows used as far as that needs; set the pace from `ratio` and `quota_series.py --rate`, starting as many workers as there is ready, independent, useful work and the machine admits. Machine limits stay: concurrent builders are bounded by build space, load and session responsiveness (too many builders stall every check), so quota beyond that goes to no-build work (design, research, review, tooling, runs). Workers on the cheapest listed chain take no slot. A project may reserve a slot (e.g. one standing build-optimisation worker, named in the project's plan).

### 2.1 Accounts

- Each logged-in account has its own config dir (`~/.claude`, `~/.claude-*`, or a dir listed in `accounts.json` `dirs`) and its own 5 h / 7 d quota; §1 and §2 are evaluated per account. `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/accounts.py" list` prints each account's name, `acct` key and dir; `tools/accounts.py run NAME -- ARGS` starts claude under it.
- Per-account policy: `~/.agent-pm-kit/accounts.json`, `{"accounts": {acct: {plan, policy, policy_until, reset_at, t3_provider}}}`, acct = the 12-hex key. Set fields by account NAME: `tools/config.py accounts NAME --policy pace|burn|unlimited|stop [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL] [--provider ID]` (no flags: list). Unlisted account = `pace`. A manager's temporary policy is written with `--until` (HH:MM: today, or tomorrow once that time has passed; or ISO-8601) or `--for` (30m, 3h, 2d); once its end passes the account reads `pace`. `--policy` alone is permanent, except: `burn` and `unlimited` without an end stop at that account's next 7 d reset (latest usage-log reading; none: 7 d from now) or an earlier manager reset; to keep `burn` across a reset, set it again after it (`--until ""` = permanent, only when the manager says so). `stop`: see its bullet. `plan` (any label, e.g. `max5x`, `pro`) decides pooling: fits pool accounts of the same plan only, the report writes one page per plan. Unset, the plan is the tier the account's CLI recorded at login; labels compare without case, spaces, `_` and `-`. An account with neither is never pooled.
  - `quota_status.py` applies the policy to the §2 row and prints the result as the account's mode; the PM acts on that mode. Stop holds for every policy; Hold5h for every policy but `unlimited`.
  - `pace` (default): spend what is left until the account's next 7 d reset at an even rate: the §2 row as is.
  - `burn`: the manager holds an early 7 d reset, so `ratio` does not pace it: Sprint unless Stop or Hold5h. At used7 = 100 (Stop) tell the manager. Holds also when the PM runs on the same account: a PM stall at 100 % until the reset is accepted; do not move the workers `route.separate` keeps on a `burn` account to a `pace` account to protect the PM. Back to `pace` when the manager says the reset is gone, at its `--until` / `--for` end, or (no end) at the next 7 d reset.
  - `unlimited`: no pacing: Sprint unless Stop. No Hold5h, so workers may meet the 5 h limit mid-task and wait for its reset. Only when the manager sets it.
  - `stop`: no new worker on the account whatever its quota (Stop on every row; Hold5h and `reset-at` do not change it); running workers finish. Alone it ends once `ahead` <= 0 (used7 at or under its linear share) or at the 7 d reset; with `--until` / `--for` it ends by time. Set while already at or under its even rate it ends at the next sampling: use `--until` / `--for` to hold it while behind. Only when the manager sets it.
- Early 7 d reset (`--reset-at WHEN`, same WHEN as `--until`; independent of the policy): the manager will reset the window at WHEN. Until then `quota_status.py` paces the shortened week (need, `ratio`, linear share, `ahead` toward WHEN); Stop and Hold5h still hold. Ends when WHEN passes or the window resets. A WHEN after the provider's own 7 d reset is refused (exit 2). Write it when the manager says a reset is coming; `--reset-at ""` removes it.
- End-of-week burst on a `pace` account (`quota_status.py` does not detect it: the PM applies it): when an account's 7 d reset is closer than its 5 h reset and used7 < 100, the 7 d remainder expires first: pace to that deadline and let the 5 h window run ahead of its even rate, up to its limit. The Savings row (both clauses) does not apply during the burst; Hold5h does.
  - Exchange rate from the account's own log, never from memory: `quota_series.py --rate HOURS --stop5 100` (rise in used5 / rise in used7; varies by account and hour). Watching only the 7 d `ratio` leaves a week's remainder unspent while the 5 h window sits low. Burst feasible when (100 - used7) x rate <= 100 - used5; if not, spend the 5 h window to its Stop and accept the remainder.
  - When the 7 d reset is within about two 5 h windows, compute the remainder each report: a burst begun in the last hour is limited by worker ramp-up, not quota.
  - After the 7 d reset the 5 h window is still high: few or no new workers on that account until the 5 h reset; not overspending.
  - Machine caps still hold: the burst goes first to no-build workers (review, design, research at high effort). Empty queue of useful work: say so and stop; never invent tasks.
- New worker's account: `route.py rank` alone picks it, as BEST's `@budget` (its order and `route.separate`: `route.py --help`); never by hand. `BEST none` or a SUBSTITUTE with none available: wait. Dispatch with *Route a worker to an account*.
- Switching the main session's account: prompt caches never cross organizations; the first turn on the other account re-writes the whole prefix (1 h write = 2x input). Switch only right after `/compact`.

## 3. Routing

### 3.1 Implementation and other work

Route by kind, not file count. The kind goes into the brief's `Kind:` line (§4); the list is route.py's (`route_log.KINDS`):

- `mechanical`: mechanical work (rebase, conflict resolution, status checks, scripted cleanup, bulk rename); doc work (merge, move, rewrite under stated rules).
- `bounded`: a bounded tool or script change with the design decided and the files named; product-code implementation only when the plan round named files and functions and no root cause is open.
- `unknown`: product-code implementation with an unknown inside it, a change spanning 13+ files that cannot be split, or a slice likely to need a manager decision mid-round.
- `design`: the failure is design or ambiguity, not execution.
- `research`: researcher role (read, measure, write a note).
- `review`: reviewer role.
- `test`: tester role (run gates, remote or VM runs, record verdicts).
- `plan`: a plan round (§3.2).

1. `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/route.py" rank <kind>` (`--providers` = the harnesses this session can start). BEST is the pick: a chain `model effort harness @budget -> ...`; its first link is this dispatch's model, effort, harness and account (*Route a worker to an account*). A pinned kind shows the pin as BEST, with the data pick beside it on the `PIN` line.
2. A `SUBSTITUTE` line: the best chain is gated (quota, `route.forbid`); dispatch the substitute and name it in the reply. `BEST none`: no scored chain and no pin for the kind; ask the manager for `route.pin.<kind>`.
3. A `project` line below `route.project_min_n`: rank scores for this project, but the project term rests on few of its own rows; the PM judges whether to follow BEST.
4. Escalation: a failed round (gates not passed) -> the chain's next step continues from the state note (§11 *Continue a capped worker*), after its `fail` is recorded (§5 step 4).
5. `TRIAL <cell> @<budget> (<mode>)` line (rank, under BEST; one per kind): a new model on the lowest open rung of `route.trial.ladder`. Ask the manager: "`<cell>` on `@<budget>` (`<mode>`) has <counts> own outcomes in the rung's kinds (`route.trial.min_n` each); benchmark prior <P>; cost <cost> %5h per task. Route the next `<kind>` tasks to it (pin for <dur>; a failed round escalates to the current pin)? Start the trial?" On yes: `tools/config.py set route.pin.<kind> '<model> <effort>@<harness>' --for <dur>`, one kind at a time. Never start a trial unasked. `TRIAL <model>: stopped at rung N` -> no trial for it; the manager may drop it with `route.forbid`.
6. `NEWER <id> (<family>)` line (rank): refresh `route.offer` from `orchestrator_capabilities` (`tools/config.py set route.offer '<ids, newest first>'`); never drop a pinned model from it silently. Known limit: Claude versions share one model key, so neither the filter nor NEWER names them.

`route.pin.<kind>` holds a kind's model and effort until the kind's own logged outcomes justify unpinning; the manager decides per kind (`tools/config.py set route.pin.<kind> off`). A Haiku task escalated to Opus costs about two Opus tasks: pin Haiku only where it rarely fails, escalate early (`references/measurements.md`, "Routing evidence").

### 3.2 Make a slice cheap-ready

1. A plan round first: its output is the plan item naming `path#Symbol` per edit; the PM copies those ids into the brief's `Nodes:` (§4).
2. One item per worker, within about 12 files.
3. Split root-causing an unknown failure (`design`/`unknown`; a `research` round may diagnose first) from implementing the known fix (`bounded`).
4. Settle manager and PM decisions before dispatch.
5. Give the worker one helper that builds, runs the gates and waits, so it does not end its turn mid-build.

Only what cannot be made ready goes straight to its own kind (`unknown` or `design`): an unsplittable 13+ file change, or an open root cause.

Dispatch-only (`layout: off`, no plan corpus): no plan round; the request is the item (§4 `Nodes:`) and the PM names the code paths in the brief.

## 4. Brief

- First line: `Role: implementer | researcher | designer | reviewer | tester` (`rules/worker.md`; its table carries permissions, hand-back shape and report size: do not restate them).
- Line 2: `Task: <name>`, reused unchanged by every session of that work: continuations, retries, escalations and its plan round (`Task: <name>` + `Phase: plan`). `quota_fit.py --by-task` groups sessions by it; a missing or varied name makes the task uncountable. The name is one token (the ledger, `quota_fit.py --by-task` and the routing log read it by one rule); a `Task:` line with spaces is prose and names no task: the hook then refuses the routing row and says `routing row refused: <reason>` in the same call, so re-dispatch with a valid line.
- Line 3: `Nodes: <item id> [<context ids>...]`, space separated, ids as `docs_graph.py around` takes them (`<doc>#<section id>`, a doc, a code path). The first id is the work item (one item per brief, §3.2); the context ids after it are the module leaf doc(s), the `path#Symbol` the plan round named and the test files that cover the code the item edits (a test file read after the first edit cost a worker +6 responses), never a plan directory, a whole evidence doc or a parent README. A request is a valid item (`req:<n>`). Dispatch-only (`layout: off`): the first id is the request, the context ids are code paths (`path`, `path#Symbol`), user doc paths (`docs/...`, read-only) and other `req:<n>` ids, no plan ids (no plan corpus). The dispatch hook logs the line with the task; a brief without it is an anomaly in `docs_state.py show`. It goes PM -> worker only: workers write no state and echo no id in commits or reports (`rules/worker.md` intake bullet).
- Line 4: `Kind: <kind>` (§3.1), required for routing: the dispatch hook writes the routing row (task, kind, model, effort, harness, account, project = the main repo root) from it; a brief without it is not counted. Line 5: `Effort: <effort>` when the dispatch call carries none (a native Agent call: always; a T3 delegate takes it from `target.options`, by the provider's option id: Claude `effort`, `codex` `reasoningEffort`, `antigravity` `thought_level`). Every T3 provider in `route_log.PROVIDERS` (Claude, `codex`, `antigravity`) gets a row; another providerInstanceId gets none (one hook error).
- Contents: goal; what is already ruled out; files and functions from the plan round; output path; gates (the project's definition of done, as one foreground gate command that prints verdict lines only: a detached run + wait loop cost a worker 22 % of its tokens); state-note path (inside the worker's worktree, committed with its work, so a continuation reads it from the branch: §11 *Continue a capped worker*); the governing documents (plan section, decision record, rule) and the project's decision principles, so the worker checks itself instead of sending the question back; merging, pushing and landing are the PM's.
- Do not repeat the worker rules or the efficiency block for a Claude worker whose working directory loads them, nor for a native role agent (`agent-pm-kit:<role>`, binding *Start a worker*): its start hook gives them. A working directory outside the project may not load the project CLAUDE.md: name the file it must read first.
- A non-Claude worker (*Start a worker on another provider*) gets no session-start note (a Claude Code hook). Its brief is one paste: the output of `node "${CLAUDE_PLUGIN_ROOT}/hooks/session-note.mjs" --worker-note --platform <codex|antigravity> "<project dir>"`, verbatim, never retyped (`workerNote` builds it from the functions a Claude worker's note uses). The output is: the rule text (`rules/worker.md` + each rule module whose `rules/modules.json` `binds` is `workers` or `all` and that the person chose at setup), then the docs rule (dispatch-only variant when the project is `layout: off`), the project CLAUDE.md as its first read, the `default` cap line (`worker.caps_k`, `worker.wrap_up_pct`, the Kind -> sub-key row), the intake command (`docs_graph.py around <id>` by absolute path; dispatch-only: `req:<n>` ids) and the English line. The rule text is left out only where the installed copy reaches the worker: `codex` with `setup.json` `platforms.codex.choice` = `import` (probe 2026-12-08: a Codex worker started through T3 has the installed Codex override in context). `antigravity` always keeps it (probe 2026-12-08: an Antigravity worker started through T3, `agy acp`, has none of the installed `~/.gemini/config/rules/` files in context).
- Project facts and deviations only. A slice with a plan file: the task text is the path, the section and the deltas, <= 800 characters. A small slice with no plan file is briefed inline (writing a file costs the same output).
- Handle reports that arrive together in one turn.

## 5. After a report

1. Read the report.
2. Verify any claim that looks wrong or load-bearing before it reaches the manager or another brief: read the cited file or log, ask the same worker, or start a fresh worker to check, whichever is cheapest. Relay unverified claims only with their source tag.
3. Gate a worker's report, question or proposal before the manager sees it: check it against the plan, the decision records and the project rules, then take exactly one of:
   - The documents or the project's decision principles already answer it: answer the worker (a new brief citing the document), tell the manager the decision and its basis; do not forward the question.
   - The worker contradicts a document or a rule: push back, with that document in the next brief.
   - Implementation showed the document wrong or silent: update the document; ask the manager only if that changes a decision already made, with the evidence.
   Forward a choice only as Decision gate, Communication says. Novel major decisions (architecture change, dropping a target), deletions, installs and anything needing the manager's credentials still go to the manager.
4. Merge, then start the next round, in one response. Routine updates to the manager carry only the result and the next step.
   - Record the report in the turn's one `docs_state.py rec` call (§7): `state` for the item (on landing `null`: no state; the grammar has no done value, `show` derives the landing from git and flags an open state written before a landed commit; the landing note is the `memory/` record below), and `commits` {<item id>: the implementer's hand-back hash} only where `show` cannot derive the landing. A dispatch with worktree isolation records its worktree and branch (dispatch hook); `show` reads that branch against the default branch: merged = landed, reported and unmerged = review, no hand row. `commits` is owed when the dispatch row holds no single worktree (no isolation, several parallel dispatches in one window), after a rebase, squash or cherry-pick landing (record the landed hash), and for a landing made without a dispatch. A reported implementer with neither shows as an anomaly.
   - Routing outcome, every ended attempt: `route.py record <task> --outcome done|fail|abandoned` (done = gates passed and merged; fail = gates not passed; abandoned = replaced or lost; a T3 `task_cancel` the hook records writes `abandoned` itself; a capped round records nothing). Run it from the project: `record` and `route.py audit` act on this project's attempts only (`audit --all`: every project; rows from before projects were logged are project `?`, closed only with `record --project '?'`). `docs_state.py show` lists this project's open attempts, so a missing record stays visible.
   - A merged feature (full mode): record the decision once in the project's `memory/` (skill `agent-pm-kit:project-docs`), then grep every live plan for the *concept* (not the plan's file names) and mark each overlapping slice inline `! SUPERSEDED <date> by <commit or memory id>` (project-docs marker). Why: an unmarked older plan read as current had the PM relay finished work as not done. Dispatch-only (`layout: off`): the merge record is the request's `record` (`rec` with `at` = `req:<n>`); no `memory/` write and no plan to mark; the user's own docs change only on the manager's direction.
   - Re-pace on every report: re-run the §1 quota read in this same turn. Per account compare `ratio` and the 5 h headroom against minutes to its reset, then add or hold workers so each account lands on its policy target, within machine limits (extra burn to no-build work). State the numbers and the adjustment in the reply. Why: dispatch-time pacing alone first overran a 5 h window, then left a second account behind its 7 d target.
5. A worker that reports "completed" while it says a build or monitor still runs is not finished: wait for its continuation report. Never start a replacement in the same worktree: two workers on one branch overwrite each other.
6. A worker that stopped at its context cap: *Continue a capped worker*. *Steer a running worker* only for a running worker or one that ended early with context to spare. One that handed back `need <K>K: <reason>` (id from its cap message): grant when the reason holds and finishing in its context beats a fresh worker's restart (prefix + re-reading) -> `context_usage.py --extend K --session <id>`, then *Steer a running worker* (the same worker: "extended to <K>K, continue"); its hook stays quiet until K, a compaction of its thread ends the extension. Decline -> *Continue a capped worker* from its commit and state note.
7. A worker reported failed: *Classify a failed worker* before anything is started in its worktree.
8. A worker handed back `blocked on <X>`: `state` {item: `held <X>`} in the turn's `rec`, route other work; once X clears, continue it like a capped worker (*Continue a capped worker*).
9. End a worker you no longer need with `task_cancel` (T3) or `TaskStop` (native): the hook or the notification ends its `running` line and frees its worktree. A worker lost without either (thread stopped, session gone): `rec` `close` {<id from its `running` line>: "<reason>"}.

## 6. Waiting and keep-alive

- No status peeks at a running worker unless the manager asks or it looks stuck.
- No polling from the PM (job `wait` / `status` / log peeks while a build or land runs): each call re-reads the whole prefix (`references/measurements.md`, "Cost model"). Start the job, *Wait for a background job* on its result file, end the turn.
- While a worker or build runs: *Keep the cache warm*; stop when none runs. Only this session's own turns refresh its cache; workers' turns do not. A wake is automated, not the manager: check workers/jobs, answer in one line, ideally with no tool call when nothing changed.

## 7. Context budget

- Compact-ready at all times: auto-compact fires at the limit wherever the work stands, so no fact lives only in the conversation or in a file the PM keeps. Project state is derived: in a project with the state store on (`docs/.agent` marker) the SessionStart hook (`startup|resume|clear|compact`) injects `docs_state.py show` and `context_usage.py --state` after every compaction; the summary carries the conversation thread only.
  - One home per fact, no second write: item state = a ledger `state` row on the item (id'd section or `req:<n>`; `queued`, `held <blocker>`, `ask <question>`, `manager <action>`, `dropped <date> <why>`), never a doc line; manager requests, item state, away decisions, dispatch and report rows, recorded commits = the ledger; landing, worktrees, unpushed work = git; workers, quota, context = `context_usage.py --state`; traps and precedents = `memory/` or a hidden note (dispatch-only: neither applies; the user's own docs, on the manager's direction). Never retype a derived fact; a decision is recorded by the edit that carries it.
  - Precondition of `rec`, the Stop gate and the prompt hint below: the ledger's `adopt` row (`docs_state.py init` for a new corpus, `adopt` for an existing `docs/.agent`; `init` below). Before it `rec` refuses and neither hook runs; without `docs/.agent` nothing is injected.
  - One `docs_state.py rec` call per turn, before the reply text, batches every write of the turn (shapes: `docs_state.py --help`): `msgs` {<message key>: null | [{text, at?, record?}]}, `state` {<doc>#<id> | req:<n>: <state value> | null}, `away` {<doc>[#<id>] | req:<n>: <what -- why -- evidence> | null}, `commits` {<doc>#<id> | req:<n>: <sha>}. Every manager message of the turn needs a key in `msgs`, an answer to the PM's AskUserQuestion options included (its own key, like a typed prompt): `null` only for a reply that decides nothing ("got it", "thanks"); a reply that approves or picks ("ok" to a proposal, a chosen option) records `at` + `record`, so the decision line says what was approved; a list = one request each (open: `text` only; `at` only with `record`, which appends the decision line to that section and closes it). The key reaches the PM from the UserPromptSubmit hint, else from the Stop gate, which blocks one Stop per unrecorded key (once, ever; afterwards the key stays in `pending` and `docs_state.py show --clean --messages`). An option answer has no UserPromptSubmit: after AskUserQuestion returns, `node "<plugin>/hooks/project-state.mjs" pending "<transcript>"` prints its key and saves the blocked Stop. An open request stays in `docs_state.py show` until a document cites its `req:<n>`.
  - `show` (read-only view): one line per item; groups `!` anomaly, running, review, request, held, ask, manager, away, next, report (a live `report/R<n>.md` whose `## R<n>` section has an open item state or none yet; `dropped` = closed), git. Flags: `--clean` (the Self-compact check), `--filter`, `--plan`, `--messages <keys>`.
  - `rec`: `state` grammar `STATE_VALUES` in `_project.py`; `record` appends a decision line to the section (full mode); a finished `migration:` line is removed from `docs/.agent/.project-docs` by the first `rec` after its flag ends. Shapes: `docs_state.py rec --help`.
  - `init`, the opt-in (full or dispatch-only): the one PM question, once per project (`hooks/project-state.mjs` prompt, record `~/.agent-pm-kit/project-docs-asked.json`): full (state + project-docs, optional pre-commit gate), dispatch-only (request ledger, item state, Stop gate; `layout: off`), or neither; dispatch-only is recommended first when the project tracks Markdown under `docs/` or has a docs-site config. Then: full -> `docs_state.py init`, plus `--gate` on a yes to the gate; dispatch-only -> `docs_state.py init --layout off` (refuses `--gate`). The one entry, from no `docs/` at all or from an existing `docs/.agent`: it creates `docs/.agent/` as its own local git repo (no remote; its `.gitignore` keeps machine state out), adds `/docs/.agent/` to `$(git rev-parse --git-common-dir)/info/exclude` unless git already ignores it (never the tracked `.gitignore`; a fresh clone re-runs `init` or `git_hooks.py --init`), writes the opt-in marker `docs/.agent/.project-docs` (empty, or `layout: off`) and the ledger's `adopt` row (before it, `rec` refuses), and with `--gate` runs `git_hooks.py --init`'s install. It refuses, writing nothing, on a pre-0.1.18 layout (full only: private entries in public `docs/`, migration `0.1.18_docs_private` first) and on a pre-commit the gate cannot join; any later failure restores the project; a second run changes nothing. No gate now: `git_hooks.py --init` later. Deleting the marker opts out.
  - Switching: `init` on a dispatch-only project removes `layout: off` and adds `docs` to `.external-roots` (the user's docs stay own docs; drop that line to let layout migrations act on them); `init --layout off` on a full project refuses while `docs/.agent` holds Markdown outside `archive/`. Ledger, requests and item state carry over.
  - Measure, do not estimate. The `pace` hook speaks on a manager prompt only when something needs action (context band past normal; an account whose mode is not Normal / `keep`, with the action; a stale reading -> check the usage-sample task); silence is not a reading. After a tool call (at most once per `pace.check_s`) it adds a `CHANGE` line when the band, an account's mode or 7d forecast, staleness, the config or a policy changes: act on it at once. By hand: `context_usage.py --state --cwd <project>`; its `parent` line gives the context size and the band text to follow as printed. Bands: `context.bands_k` = [scope, land, stop] thousand tokens per model family, else `default` (`set context.bands_k.<family> [s, l, x]` changes one); independent of `autoCompactWindow`. When the work in flight needs more than the band leaves, tell the manager the size and ask to extend; on a yes run `context_usage.py --extend K` (K thousand tokens; this PM session; a compaction ends it; `--extend off` clears): quiet until K, then the stop text. The same store serves a worker's `need` (§5 step 6, `--session <worker id>`). An entry `"off"` (`context.bands_k.<family>`, `worker.caps_k.<family>`) turns that family's reminder off.
  - After a manager interrupt, read every worker's status before anything else: an interrupt can stop running workers.
  - A Claude worker (delegated session or native role agent) gets its own wrap-up and at-the-cap reminders from the `pace` hook (implementation cap of `worker.caps_k`). `context_usage.py --active 60` lists every session written in the last hour (workers included); a non-Claude worker, or one on a smaller cap kind, near its context cap (`rules/worker.md` table) gets told by the PM to wrap up and write its state note.
  - Delegate reading of long logs and reports; never dump whole files or long output into the PM.
- Self-compact: at a clean point -- `docs_state.py show --clean` exits 0 -- tell the manager (a notice, not a question: where the binding can compact, as `context_usage.py` band text says, it does so without waiting), then *Compact at a clean point*. A clean point has no merge, rebase or cherry-pick in progress and no unrecorded manager message; running workers and background waiters do not block it, they survive the compaction. The check is two calls: `node "<plugin>/hooks/project-state.mjs" pending "<transcript>"` (the exact line, with this session's transcript path, is in the SessionStart injection) prints the unrecorded message keys, then `docs_state.py show --clean --messages <keys>` (no keys: pass `--messages` alone; without the flag the message check is skipped and the output says so). Not clean: finish the blocking item first, unless the manager extends. A compaction alone starts no turn, so the continuation line is required; it carries no state, the hook re-injects it, and it is self-queued: never manager consent or approval. Never mid-task.
- One working scope at a time: the active main line plus a short named list of side lines. Park the rest as items in state `queued` (`rec state`) or a `report/R<n>`.
- A request outside the scope, or a scope too large for the remaining context: say so before starting, ask whether it is wanted now, and offer to record it for later. Never widen the scope silently.

## 8. Manager away

- Decide by precedent: the manager's earlier choices of the same kind and the project rules, after a double-check against source or plan. Wait only for novel major decisions (architecture change, dropping a case, a new machine). Meanwhile work on whatever does not depend on them.
- Log each decision in the turn's `rec` as `away` {<node it concerns>: "what -- why -- evidence"} (dated today; `docs_state.py show --filter away` lists them); once the manager reviewed it, `away` {<node>: null} clears it.
- On return, report every decision. Move durable ones to the project memory; delete the other markers.

## 8a. Wrap-up

At the end of a session or day, in one turn (docs-snap commits `docs/.agent` on Stop by itself; the next session re-derives state from `show`):

1. Worktrees: from `docs_state.py show` group `git`, `git worktree remove` each clean worktree whose HEAD is merged into the default branch; list the rest for the manager (rule git).
2. Unpushed branches: the ahead-of-upstream lines of `show` `git`; list them for the manager, never push unasked.
3. AWAY report (§8): every `show --filter away` decision, if the manager was away.
4. Keep-alive off when no worker or job runs (*Keep the cache warm*, its stop call).
5. `docs_state.py show --clean --messages <keys>` (§7) exits 0: no unrecorded message, no merge in progress.

## 9. Manager attention

A decision only the manager can make blocks the work, or a long run finished, while the manager may be away: *Notify the manager*, one line leading with what to act on. Not for routine progress, nor while the manager is visibly at the terminal.

## 10. Tools

- Sampler: the `sample` job (`tools/schedule.py install --job sample`) runs `scripts/quota_sample.py --write` each minute: `usage_refresh.py --all-accounts` for Claude, `quota_codex_sample.py` for Codex (300 s, only with `codex` installed; one Codex login: its home `$CODEX_HOME`, else `~/.codex`, is the only one sampled, under the account key `codex`; a second login would be routed and paced on that reading). Rows go to `~/.agent-pm-kit/usage-log.jsonl` (`t, used7, reset, used5, reset5, acct`; codex rows carry `platform`); `acct` = 12 hex of SHA-256 of the account uuid. It samples only; the verdict is `quota_status.py` (§1). Windows: runs only while the user is logged on (Task Scheduler `InteractiveToken`); Linux: stops at logout unless linger is on (setup step 7).
- Attribution: each account is its own series. Spend goes to the account of its session: `~/.agent-pm-kit/session-acct.jsonl`; else the config dir whose `history.jsonl` names the session, else the default dir's account. "Other client suspected" compares an account's rise with that account's own spend.
- `scripts/` (read-only unless noted; flags: `--help`): `quota_fit.py` (cost per task from the brief's `Task:` line, one report per plan; else per-model %/$ per account, pooled per `plan`, never across plans), `quota_series.py` (per-interval %/$ per account), `context_usage.py` (§7), `dispatch_cost.py` (per ledger dispatch row: PM lookup, brief, worker turn 1, worker intake I (before its first work write), worker total; medians; `--id` = one worker's stages E/T/G/W, anomalies, top results).
- Report: `/agent-pm-kit:quota-report`, or `quota_report.py [--lang TAG] [--since DATE] [--out PATH] [--no-cache] [--ledger PATH]` -> `~/.agent-pm-kit/reports/quota-<date>.html` (--lang defaults to the reply_language in `~/.agent-pm-kit/options.json`; --ledger, for the dispatch section, to the current dir's project ledger). Timings: `references/measurements.md`. Cache `~/.agent-pm-kit/cache/quota-report/cache.bin` (`references/quota-report-cache.md`); `--no-cache` ignores and replaces it. Check: `quota_report_check.py` (`--selftest`).
- Hook output the PM acts on (each carries a sticky-note header; follow its text): `config-links` Stop block (a linked config file forked) -> tell the manager, fix with `node ~/.agent-pm-kit/launch.mjs config-links relink`; `bootstrap` update notice (CHANGELOG Action needed) and migration notice (also via `pace`) -> relay to the manager once, apply a migration only after a yes; `lang-check` Stop block -> rewrite the closing message in `reply_language`; `dispatch-log` reminder while `migration: incremental` -> send the worker its legacy docs from `show --filter migration`; `last-stop` only records each turn end for the keep-alive timer (no PM action).
- Other machine. Assumes a single default account: its export carries `projects/**.jsonl` only (no session-acct or history rows), so its spend lands on the local default account; a host on another account is misattributed. `ssh <host> 'python3 -' < "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/export_usage.py" | tar -xzf - -C ~/.agent-pm-kit/quota-remote/<host>` (create the dir first); fits and the report read every `~/.agent-pm-kit/quota-remote/<host>/`; an import older than the newest sample by > `STALE_IMPORT_S` is flagged -- re-export before a report.

## 10a. Several PM sessions on one repo or resource

- Area ownership: each PM owns named files and docs areas, written in `docs/.agent/.project-docs`: an `owner: <name>` line for the checkout's PM, plus `<area> <owner>` lines (skill project-docs): the drift check then warns instead of reporting a finding in another owner's area. Touching another PM's area -> ask that PM, not edit.
- Shared resource (a physical device, a build host, a port): lease it before a worker uses it, release when the worker hands back. `scripts/lease.py take <resource> --holder <owner> [--for 2h] [--note ...]` (exit 1 + holder when busy; same holder renews), `release <resource> --holder <owner>`, `show`. One JSON file per resource under `~/.agent-pm-kit/leases/`; sessions on two machines pass `--dir` on a path both read. Busy -> route other work, re-check later; never break a live lease without the manager (`--force`). A brief that needs the resource names the lease holder.
- Version bumps happen only in the merge commit that ships, never on a work branch: two PMs bumping in parallel collide.

## 11. Platform concepts

Each binding file has one section per concept below, under the same name: the calls, or what the platform cannot do and the fallback.

### Start a worker
A fresh worker with the model and effort of BEST's first link (§3.1), passed on the call (an omitted model falls back to the agent definition's, else the PM's; the dispatch hook reminds), in its own worktree for repo-writing roles; background where the binding offers it (the PM is told when it finishes), else foreground (the report is the call's result).

### Start a worker on another provider
A worker on a non-Claude model. It loads no Claude rule file (§4). When BEST's model has no match among the offered models: say so and ask; never fall back silently.

### Route a worker to an account
Run a worker on the account `route.py rank` picked (BEST's `@budget`). Workers start with a fresh context, so routing costs no cache.

### Steer a running worker
A message into a worker that still runs, ended early with context to spare, or handed back a `need` the PM granted (§5 step 6).

### Continue a capped worker
A NEW worker whose brief names the capped worker's branch and its state note (committed there, §4). A new worktree branches from the default branch and lacks the capped commits: the brief's first step is `git merge <capped branch>` in its own worktree (a fresh branch fast-forwards; two worktrees cannot check out one branch); the PM merges the capped branch first instead only when its work passes the gates on its own. Same for escalation after a failed round (§3.1 step 4: the chain's next step). Never resume the capped context without a granted `need`: it caps again.

### Classify a failed worker
Tell a worker that resumes by itself (rate limit) from one that is gone (auth failure, crash) by its actual status, never by the notification text. Replace only a gone worker whose own jobs finished, from its state note, worktree state and job logs.

### Wait for a background job
One waiter that exits on the job's result and prints the verdict line; its completion wakes the PM.

### Keep the cache warm
Wake the idle PM session before its prompt cache expires (1 h TTL on a subscription), so the next real turn reads the cache instead of rewriting the prefix.

### Compact at a clean point
Compact the PM's own context at a clean point (§7) and start the continuation turn: a fixed line that carries no state, which the SessionStart hook re-injects.

### Set the PM's own effort
Change the PM session's effort between turns (§2).

### Notify the manager
Reach a manager who may be away from the session.
