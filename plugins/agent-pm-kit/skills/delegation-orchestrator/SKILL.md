---
name: delegation-orchestrator
description: PM rules for dispatching workers. Load before the first Agent, delegate_task or Workflow call in a session, and before choosing a worker's model, effort, context cap or quota mode, writing a brief, or merging a worker report. Holds the mode x model table driven by quota_status.py, one-item briefs, merge-then-dispatch, verify-before-relay, keep-alive wakes, context-budget bands and manager-away decision logging. Workers do not need it.
---

# Delegation orchestrator

PM-side rules only. Worker rules: `rules/worker.md` (imported into CLAUDE.md by `/agent-pm-kit:setup`) and the project CLAUDE.md, section Worker. The measurements behind the thresholds are in `references/measurements.md`; read it only when a threshold is questioned.

Tools: every script below lives in `${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/` and runs as `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/<name>.py" [args]` (PEP 723 headers carry numpy); `--help` on each defines its output. State root `~/.agent-pm-kit/` (one per OS user, shared by every config dir): usage log, account policy, keep-alive registrations, reports.

Config: thresholds, context bands, worker caps and the routing table are keys (`mode.*`, `context.*`, `worker.*`, `routing.*`, `fit.*`, `report.*`, `pace.*`), named here by key only. Defaults and their meaning ship in `config.defaults.json` beside this file; the manager's changes live in `~/.agent-pm-kit/delegation-orchestrator/config.json`. Values: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/config.py" show --skill delegation-orchestrator` (run it once per session before the first dispatch: §3.1 needs the `routing.*` values); `set KEY VALUE` changes one (`--for 3h` / `--until HH:MM` makes it temporary: the permanent value returns at the end, the `pace` hook says so once), `accounts NAME --policy P` sets an account's policy (§2.1). `quota_status.py` and `context_usage.py` read the keys themselves; the session-start note names every non-default value and each account's policy, and the `pace` hook adds a `CHANGE config` line when either changes.

Platform: this file names concepts only (*italic*, defined in §11). At session start check the tool list: T3 Code tools present (`delegate_task`, `t3_thread_send`) -> load `references/t3.md`, else `references/claude-code.md` (the name avoids any case of CLAUDE.md: on a case-insensitive file system Claude Code loads such a file as instructions). The binding maps each §11 concept to concrete calls and lists what the platform cannot do; where it cannot, follow its fallback. Worker bindings add to the PM's one: before routing a worker to Antigravity (T3 Code only) load `references/antigravity.md` (its terms limits, quota groups, model mapping, when to route there).

## 1. Before each dispatch

1. Read the quota: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_status.py"` (per account: the mode -- its §2 row with its §2.1 policy applied --, used5, used7, linear share, ahead, rate, need, `ratio` = rate / need, the same three for the 5 h window, the report's 5 h and 7 d forecast, plan, policy, `t3_provider`; `--platform codex` for Codex). Each account line starts `<12-hex key> [<NAME>, <t3_provider>]` (NAME = `tools/accounts.py list`; an unknown part is left out): route by that line, never by matching a name to a hash by hand. The mode is the first word after the key and its label; when the policy changed the row, the reason names both (`Sprint (burn; table Savings: ...)`). The rates are the report's rate windows (`quota_report.RATE_S`), so status and report forecast the same; a shorter window let one integer step of used7 move `ratio` across all four rows. Report the mode, used7, linear share, ratio and the forecast lines per account; never compute them, or apply a policy, by hand.
   - Read both windows' time to reset, not only `ratio`: when an account's 7 d reset comes before its 5 h reset, §2.1 "End-of-week burst" decides, and it needs the 5 h : 7 d rate: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_series.py" --rate 3` prints per account the rate and whether a burst fits the current 5 h window (reads the log only). Run it whenever a 7 d reset is within ~10 h.
   - No usage log yet (the `sample` job is not installed or has not run): say so, offer `/agent-pm-kit:setup` step 6, and use Normal.
2. Use the mode `quota_status.py` prints (§2 rows top to bottom, then the account's policy, §2.1). Run it before every dispatch even when the `pace` hook said nothing: the hook is silent while every account reads Normal / `keep` (§7). `keep` (no 7 d rate yet, under 1 h of rows, and within `mode.ahead_max_pts` of the linear share): keep the current mode.
3. Route the slice (§3). If it routes to Opus outside Sprint, make it Haiku-ready first (§3.2).
4. When the mode changes, state the mode and why in the reply. An explicit mode from the manager overrides the computed one until the manager changes it. A temporary account policy the manager states ("burn until 18:00") is written by the PM with `tools/config.py accounts NAME --policy burn --until 18:00` (`--for 2h` for a duration; §2.1), so it survives compaction and ends by itself.

## 2. Mode x model table

| Row (check order) | Enter when | Implementation | Design or ambiguity | Research, plan, rebase | Escalation |
|---|---|---|---|---|---|
| Stop | used5 = 100 or used7 = 100 (the account's real limits; no margin below them) | no new worker; running workers finish | none | none | resume after `resets_at` |
| Hold5h | the 5 h forecast runs out ≥ `mode.hold5h_early_h` hours before the 5 h reset | no new worker on this account; running workers finish | none here | none here | resume when the row clears (forecast recovers or the 5 h window resets); route new work to another account (§2.1) |
| Savings | ratio > `mode.savings_ratio`, or ahead ≥ `mode.ahead_max_pts` (used7 minus the linear share, points) | by task type (§3.1) | `routing.design` | no new research workers; mechanical: `routing.mechanical` | one failed Haiku round -> `routing.escalation` |
| Sprint | ahead ≤ -`mode.ahead_max_pts` (mirror of Savings; holds without a 7 d rate, e.g. a week far behind after an early reset); or ratio < `mode.sprint_ratio`; or seven-day reset within `mode.sprint_reset_h` hours with ≥ `mode.sprint_left_pct` % left and ratio ≤ `mode.savings_ratio` | `routing.sprint` for every slice (overrides §3.1); no fastMode unless the manager turns it on | `routing.design` | `routing.research`; keep every slot busy | none needed |
| keep | no 7 d rate yet and \|ahead\| < `mode.ahead_max_pts` (a window start): keep the current mode (§1 step 2) | | | | |
| Normal | `mode.sprint_ratio` ≤ ratio ≤ `mode.savings_ratio`, or no row above matches | by task type (§3.1) | `routing.design` | `routing.research`; mechanical: `routing.mechanical` | one failed Haiku round -> `routing.escalation` |

- Standing pipeline: work flows plan -> brief -> implement, and with several accounts each model mostly runs on its own account, which doubles as calibration.
  1. Plan round (§3.2): an Opus worker turns 2-3 queued items into Haiku-ready briefs, one file per item in the project's plan dir. The PM checks each brief against the plan and decision records before dispatch (§5.3).
  2. Implementation of a brief: model by task type (§3.1), one worker per brief. One failed Haiku round -> Opus low.
  3. Design, ambiguity, root-causing an unknown failure, an unsplittable 13+ file change: Opus directly (§3).
  4. Account by model (§2.1, *Route a worker to an account*): Opus workers on a `burn` account first, Haiku workers on a `pace` account first (falling back to the other account when that account's mode is Stop, Hold5h or Savings). The per-minute quota log is then dominated by one model per account, so per-model %/$ weights separate without phase switching. Refit with `quota_fit.py` once an account has `fit.min_intervals` new intervals; report a model's weight to the manager when its 10-90 % band is within +-20 %.
  - Stop row still applies. Main agent: Opus.
- Main agent effort (*Set the PM's own effort*): medium by default. Switch to high for a turn that judges a design, a rule conflict or a non-trivial diff, then back to medium, and say so in the reply. Basis: Claude Code keeps the prompt cache across effort changes on a subscription; confirm once from the next request's cache-read vs cache-write tokens, and drop the self-switch if it rewrites the cache.
- The Sprint reset clause carries `ratio ≤ mode.savings_ratio`, so it never overrides Savings; the check order makes that explicit.
- A failed round is one whose gates did not pass. A round stopped at the context cap with no failed gate is not a failure: it continues on Haiku from its state note.
- Sonnet only if a measurement (`quota_fit.py --by-task`) shows it beats Opus low on a task type. Prefer Opus medium or high over xhigh or max for workers.
- Thresholds are first guesses, to be re-fit from measured burn (`references/measurements.md`); change them with `tools/config.py set` (Config above), never by editing a tool.
- Concurrency: no quota-side worker-count cap in any mode. The target is each account's 7 d window at exactly 100 % at its reset, with 5 h windows used as far as that needs: the PM sets the pace from `ratio` and `quota_series.py --rate`, starting as many workers as there is ready, independent, useful work and the machine admits. Machine limits are not quota limits and stay: concurrent builders are bounded by build space, load and session responsiveness (too many builders stall every check), so quota beyond that goes to no-build work (design, research, review, tooling, runs). Haiku workers are cheap: they take no slot. A project may reserve a slot (e.g. one standing build-optimisation worker, named in its HANDOFF).

### 2.1 Accounts

- Each logged-in account has its own config dir (`~/.claude`, `~/.claude-*`, or a dir listed in `accounts.json` `dirs`) and its own 5 h / 7 d quota; the `sample` job reads all of them each minute (`usage_refresh.py --all-accounts`). §1 and §2 are evaluated per account. `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/tools/accounts.py" list` prints each account's name, `acct` key and dir; `tools/accounts.py run NAME -- ARGS` starts claude under it.
- Per-account policy: `~/.agent-pm-kit/accounts.json`, `{"accounts": {acct: {plan, policy, policy_until, reset_at, t3_provider}}}`, acct = the 12-hex key `tools/accounts.py list` prints. Set fields by account NAME: `tools/config.py accounts NAME --policy pace|burn|unlimited|stop [--until WHEN | --for DURATION] [--reset-at WHEN] [--plan LABEL] [--provider ID]` (no flags: list). An account not listed there is `pace`. A manager's temporary policy is written by the PM with `--until` (HH:MM: today, or tomorrow once that time has passed; or ISO-8601) or `--for` (30m, 3h, 2d) so it survives compaction; once its end passes the account reads `pace`, and the pace hook prints one expiry line. `--policy` alone is permanent, except `burn`, `unlimited` and `stop` (§2.1 `stop` bullet): without `--until` / `--for` `burn` and `unlimited` end at that account's next 7 d reset (the reset time of its latest usage-log reading; no reading: 7 d from now), or earlier when the manager resets the window first (the usage sampler removes the override from `accounts.json`), and the pace hook prints `CHANGE <name>: 7d reset at HH:MM -> policy burn ended, now pace` once. To keep `burn` across a reset, set it again after the reset (or `--until ""` for a permanent one, only when the manager says so). `plan` (any label, e.g. `max5x`, `pro`) decides what is pooled: fits pool accounts of the same plan only, and the report writes one page per plan. Unset, the plan is the tier the account's CLI recorded at login (`max 5x`, `pro`); labels compare without case, spaces, `_` and `-` (`max 5x` = `max5x`). An account with neither is never pooled.
  - `quota_status.py` applies the policy to the §2 row and prints the result as the account's mode; the PM acts on that mode. Stop holds for every policy; Hold5h for every policy but `unlimited`.
  - `pace` (default): spend what is left until the account's next 7 d reset at an even rate: the §2 row as is. Other work on the account (the manager's own projects) is in the same ratio, so delegated work yields to it automatically.
  - `burn`: the account's 7 d window will be reset early (the manager holds a reset), so its 7 d `ratio` does not pace it: Sprint unless Stop or Hold5h. At used7 = 100 (Stop) tell the manager. This holds when the PM session runs on the same account: a PM stall at 100 % until the reset is accepted; do not move Opus workers to a `pace` account to protect the PM. Back to `pace` when the manager says the reset is gone, when its `--until` / `--for` end passes, or (set without an end) at the account's next 7 d reset.
  - `unlimited`: no pacing: Sprint unless Stop (used5 or used7 = 100). Hold5h does not apply, so workers may meet the 5 h limit mid-task and wait for its reset. Only when the manager sets it.
  - `stop`: no new worker on the account whatever its quota: Stop on every §2 row (Hold5h and `reset-at` do not change it); running workers finish. `--policy stop` alone ends at its even rate: `ahead` <= 0 (used7 at or under its linear share) reads `pace` and the sampler drops the override; the account's 7 d reset ends it too. With `--until` / `--for` it ends by time, as for `burn`. Set while already at or under its even rate, it ends at the next sampling: use `--until` / `--for` to hold it while behind. Only when the manager sets it.
  - `catch-up` is retired: a stored one reads `pace` (quota_status prints a `note` line; the next `tools/config.py` write drops it). The §2 Sprint row (`ahead` ≤ -`mode.ahead_max_pts`, `mode.sprint_ratio`) covers a week behind its even rate.
- Early 7 d reset (`--reset-at WHEN`, same WHEN as `--until`; independent of the policy): the manager will reset the account's 7 d window at WHEN. While it is ahead and the window has not reset, `quota_status.py` counts need, `ratio`, linear share and `ahead` toward WHEN (linear over the window's start .. WHEN), so the §2 row paces the shortened week; Stop and Hold5h still hold. It ends by itself when WHEN passes or the 7 d window resets (the usage sampler removes it), and the pace hook prints one line. A WHEN after the provider's own 7 d reset is refused (exit 2). Write it when the manager says a reset is coming; `--reset-at ""` removes it.
- End-of-week burst on a `pace` account: the two windows are separate budgets, and neither is paced for its own sake. Whichever resets first with quota that would otherwise be lost is the binding one. When an account's 7 d reset is closer than its 5 h reset and used7 < 100, the 7 d remainder expires first: pace to that deadline and let the 5 h window run ahead of its own even rate, up to its limit. The Savings row (both clauses) does not apply during the burst; Hold5h does (a 5 h window that runs out before its reset stalls the burst's own workers). `quota_status.py` does not detect the burst: the PM applies it.
  - Exchange rate: measure it from the account's own log, not from memory: `quota_series.py --rate HOURS --stop5 100` (§1, §10) prints rise in used5 / rise in used7, burn and the fit check (it varies by account and hour; see `references/measurements.md`). The 7 d `ratio` alone hides 5 h headroom: watching only `ratio` can leave a week's remainder unspent while the 5 h window sits low. Burst feasible when (100 - used7) x rate <= 100 - used5; if not, spend the 5 h window to its Stop and accept the remainder.
  - Start it early enough: when the 7 d reset is within about two 5 h windows, compute the remainder each report; a burst that begins in the last hour is limited by how fast workers ramp, not by quota.
  - After the 7 d reset the 5 h window is still high: slow down (few or no new workers on that account) until the 5 h window resets; the new week's even rate then catches up by itself. Do not treat the high used5 right after a burst as overspending.
  - The machine still caps builders: the burst goes first to no-build workers (review, design, research at high effort) and to builders only while the machine admits them. Work must be worth doing: if the queue of useful work is empty, say so and stop rather than inventing tasks.
- New worker (Haiku workers: the §2 standing pipeline's step 4 takes precedence): an `unlimited` or `burn` account in Sprint first, then any account in Sprint (the one furthest behind its linear share first). Else the `pace` account with the lowest ratio whose mode is not Stop, Hold5h or Savings. Else another provider's own budget when its binding allows (Antigravity: `references/antigravity.md`). Else wait. Workers start with a fresh context, so routing them across accounts costs no cache.
  - Dispatch there with *Route a worker to an account*.
- Switching the main session's account: prompt caches never cross organizations. The first turn on the other account re-writes the whole prefix as cache writes (1 h write = 2x input). Switch only at a clean point, right after `/compact`.

## 3. Routing

### 3.1 Implementation and other work

Route by task type, not file count; review the routing from `quota_fit.py --by-task` once tasks of each type have run. Escalations are the expensive case (a Haiku task escalated to Opus costs about two Opus tasks), so route where Haiku rarely fails and escalate early. Basis: `references/measurements.md`, "Routing evidence".

Model and effort per class are config values (Config above); the classes:

- `routing.mechanical`: mechanical work (rebase, conflict resolution, status checks, scripted cleanup, bulk rename); doc work (merge, move, rewrite under stated rules); tester role (run gates, remote or VM runs, record verdicts).
- `routing.bounded`: a bounded tool or script change with the design decided and the files named; product-code implementation only when the plan round named files and functions and no root cause is open.
- `routing.unknown`: product-code implementation with an unknown inside it, a change spanning 13+ files that cannot be split, or a slice likely to need a manager decision mid-round.
- `routing.design`: the failure is design or ambiguity, not execution.
- `routing.escalation`: one failed Haiku round (gates not passed) -> this model continues from the state note. A capped round with no failed gate is not a failure.

### 3.2 Make a slice Haiku-ready

1. A plan round first, naming the files and functions to change.
2. One item per worker, within about 12 files.
3. Split root-causing an unknown failure (Opus, or a Haiku diagnostic round) from implementing the known fix (Haiku).
4. Settle manager and PM decisions before dispatch.
5. Give the worker one helper that builds, runs the gates and waits, so it does not end its turn mid-build.

Only what cannot be made ready goes to Opus directly: an unsplittable 13+ file change, or an open root cause.

## 4. Brief

- Line 2, right under `Role:`: `Task: <name>`. One name per piece of work, reused unchanged by every session of it: continuations, retries, escalations and its plan round (`Task: <name>` + `Phase: plan`). `quota_fit.py --by-task` groups sessions by it to cost a whole task; a missing or varied name makes the task uncountable.
- Contents: goal; what is already ruled out; files and functions from the plan round; output path; gates (the project's definition of done); state-note path.
- Do not repeat the worker rules or the efficiency block for a Claude worker whose working directory loads them. If it may not (a working directory outside the project may not load the project CLAUDE.md), name the file it must read first.
- A non-Claude worker (*Start a worker on another provider*) loads none of them and gets no session-start note: paste `rules/worker.md` into its brief, with its `worker.caps_k` values for its model family and `worker.wrap_up_pct`.
- Name the documents that govern the task (plan section, decision record, rule) and the project's decision principles, so the worker checks itself against them instead of sending the question back.
- State that merging, pushing and landing are the PM's.
- First line: `Role: implementer | researcher | designer | reviewer | tester` (`rules/worker.md`). The role table carries what the worker may and may not do, the hand-back shape and the report size: do not restate them. With write-scope enforcement the role also selects the write allow-list.
- Project facts and deviations only. Keep the brief short.
- A slice with a plan file (written by a plan worker, or reused by a continuation): the task text is the path, the section and the deltas, <= 800 characters. A small slice with no plan file is briefed inline: writing a file yourself costs the same output and saves nothing.
- Ask for a report under ~1.5k characters; handle reports that arrive together in one turn.

## 5. After a report

1. Read the report (under ~40 lines).
2. Verify any claim that looks wrong or load-bearing before it reaches the manager or another brief: read the cited file or log, ask the same worker, or start a fresh worker to check, whichever is cheapest. Relay unverified claims only with their source tag.
3. Gate it before the manager sees it. The PM is the one who knows the project's documents best; a worker's report, question or proposal passes through the PM first. Check each question and option list against the plan, the decision records and the project rules, then take exactly one of:
   - The documents or the project's decision principles already answer it: answer the worker yourself (a new brief citing the document), tell the manager the decision and its basis; do not forward the question.
   - The worker contradicts a document or a rule: push back, with that document in the next brief for it to check against.
   - Implementation showed the document wrong or silent: update the document; ask the manager only if that changes a decision already made, with the evidence.
   Decide by the project's principles and by measurable criteria (size, resource use, performance, maintenance) before asking; one side is usually better. Forward a choice only when the options are near equal after that, and say which criterion would tip it. Novel major decisions (architecture change, dropping a target), deletions, installs and anything needing the manager's credentials still go to the manager.
4. Merge, then start the next round, in one response. Routine updates to the manager carry only the result and the next step.
   - A merged feature: record the decision once in the project's `memory/` (skill `agent-pm-kit:project-docs`), then grep every live plan for the *concept* (not the plan's file names) and mark each overlapping slice inline `superseded by <commit or memory id>`. Why: an unmarked older plan later read as current had the PM relay finished work as not done.
   - Re-pace on every report: re-run the §1 quota read in this same turn, not only before a dispatch. Per account compare `ratio` and the 5 h headroom against minutes to its reset, then add or hold workers so each account lands on its policy target; the machine limits (builders, load, free build space) cap what can be added, so extra burn goes to no-build work (review, research, design, docs). State the numbers and the adjustment in the reply. Why: dispatch-time pacing alone first overran a 5 h window, then left a second account behind its 7 d target.
5. A worker that reports "completed" while it says a build or monitor still runs is not finished. Wait for its continuation report. Do not start a replacement in the same worktree: two workers on one branch overwrite each other.
6. A worker that stopped at its context cap: *Continue a capped worker*. *Steer a running worker* only for a running worker or one that ended early with context to spare.
7. A worker reported failed: *Classify a failed worker* before anything is started in its worktree. Briefs therefore demand the state note as the worker's first action.

## 6. Waiting and keep-alive

- No status peeks at a running worker unless the manager asks or it looks stuck.
- No other timers or sleep loops.
- No polling from the PM (job `wait` / `status` / log peeks while a build or land runs): each call re-reads the whole prefix (see `references/measurements.md`, "Cost model"). Start the job, *Wait for a background job* on its result file, end the turn.
- While a worker or build runs: *Keep the cache warm*; stop it when none runs any more. Only this session's own turns refresh its cache; workers' turns do not. A wake is automated, not the manager: check workers/jobs, answer in one line, ideally with no tool call when nothing changed.

## 7. Context budget

- Compact-ready at all times. Waiting for "a merged milestone" fails: with 4-6 workers in flight one never arrives, and auto-compact fires at the limit wherever the work stands. A pre-compact flush file fails too: written under pressure, it is wrong when written and never read after the boundary. So state lives in the project HANDOFF section `## Now` (<= `handoff.now_max_kb`; the hook warns past it) of `docs/.agent/HANDOFF.md`, which the SessionStart `compact` hook (`hooks/handoff-state.mjs`) re-injects after every compaction together with `context_usage.py --state`; on auto-compact the PreCompact hook adds summary guidance naming `Now`. The summary is not a state carrier. The hook never runs a command a project file names and never blocks a compaction.
  - `Now` holds only what no tool derives: the `Stamp: <YYYY-MM-DDTHH:MMZ> <event>` line, a `Next:` line right under it (the step the PM is on and the one after, with the command or thread to resume; rewritten whenever the step changes, so an auto-compact with no continuation message loses nothing), open manager questions (with the file holding the options), manager decisions given today until moved to memory or the plan, held branches + blocker, next dispatch (<= 5), manager-side state, and running workers while their state is not derivable locally. Worker transcripts, quota and context come from `context_usage.py --state`; land verdicts and disk from the project's own status tool if it has one; never type them.
  - Write `Now` (stamp + the changed bullet) in the same response as the event, before the reply text: dispatch, report merged, land started, land verdict, manager decision or question, host change. Running workers do not block a compact: their completion notifications arrive after it.
  - Measure, do not estimate. The `pace` hook (`hooks/pace.mjs`) speaks on a manager prompt only when something needs action: the context band once past normal (its rule), each account whose mode as `quota_status.py` prints it is not Normal / `keep` with the action in words (Stop / Hold5h: no new worker on this account; Savings: fewer workers here, `ahead` / `ratio` shown; Sprint: quota would be left unused, dispatch more here; any other row: apply it), and a stale reading (check the usage-sample task); silence is not a reading, §1 still runs `quota_status.py` before each dispatch. It also adds, after any tool call at most once per `pace.check_s`, a `CHANGE` line when the band, an account's mode or its 7d forecast flips, a reading goes stale, or the config or an account policy changes: act on a `CHANGE` line at once. By hand: `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/context_usage.py" --state --cwd <project>`; its `parent` line gives the context size and the band to follow. Bands are absolute per model family, `context.bands_k` = [scope, land, stop] thousand tokens, the model family's entry else `default` (derivation in the key's doc; `set context.bands_k.<family> [s, l, x]` changes one entry); they are pacing reminders, independent of `autoCompactWindow`, which the plugin neither reads nor sets: from scope no new side lines (new asks go to `Now` next dispatch or a worker) and no tool output over ~2K tokens into the PM (file + verdict grep, worker reports by their state line); from land merge, land, dispatch and answer only, and tell the manager once, in one line, that `/compact` is clean now; from stop finish the current `Now` write and stop (manager present: ask for `/compact`; manager away: accept auto). In a T3 PM session (unless setup recorded `t3: false`) the band text replaces asking: land = self-queue `/compact` at the next clean point, stop = queue `/compact` + the continuation line now (*Compact at a clean point*). An entry `"off"` (`context.bands_k.<family>`, `worker.caps_k.<family>`) turns that family's reminder off.
  - After a manager interrupt, read every worker's status before anything else: an interrupt can stop running workers.
  - `context_usage.py --active 60` lists every session written in the last hour (workers included, named by their state note or brief); a worker near its context cap (`rules/worker.md` table) gets told to wrap up and write its state note.
  - Keep growth down: grep verdict lines, delegate reading of long logs and reports, never dump whole files or long command output into the PM.
- Self-compact: at a clean point -- no land running and the project's handoff file updated (`Now` stamp + `Next:` current; running workers do not block it, their completion notifications arrive after the boundary) -- tell the manager, then *Compact at a clean point*. A compaction alone starts no turn, so the continuation "self-queued; continue from <handoff file> `Now` `Next:`" is required (one line: `Next:` carries the step). It is self-queued, not the manager: it grants no approval and is never manager consent. Background waiters survive the compaction. Never mid-task.
- One working scope at a time: the active main line plus a short named list of side lines. Park the rest in HANDOFF.
- A request outside the scope, or a scope too large for the remaining context: say so before starting, ask whether it is wanted now, and offer to record it for later. Never widen the scope silently.

## 8. Manager away

- Decide by precedent: the manager's earlier choices of the same kind and the project rules, after a double-check against source or plan. Wait only for novel major decisions (architecture change, dropping a case, a new machine).
- Keep working on whatever does not depend on the open decision.
- Log each decision in the project HANDOFF section `Current stretch`: what, why, evidence.
- On return, report every decision. Move durable ones to the project memory; delete the other stretch entries.

## 9. Manager attention

A decision only the manager can make blocks the work, or a long run finished, while the manager may be away: *Notify the manager*, one line leading with what to act on. Not for routine progress, nor while the manager is visibly at the terminal.

## 10. Tools

- Sampler: the `sample` job (`tools/schedule.py install --job sample`) runs `scripts/quota_sample.py --write` each minute through `~/.agent-pm-kit/launch.mjs`; it runs every due sampler at its own cadence (its `PLATFORMS` table): `usage_refresh.py --all-accounts` for Claude, `quota_codex_sample.py` for Codex (300 s, active `codex app-server` `account/rateLimits/read`, only with `codex` installed). Rows go to `~/.agent-pm-kit/usage-log.jsonl` (`t, used7, reset, used5, reset5, acct`; codex rows carry `platform`); `acct` = 12 hex of SHA-256 of the account uuid, no personal field. `usage_refresh.py` reads `<config dir>/usage-now.json` when fresh (the status line writes it), else polls the CLI's account-level `get_usage` with `--setting-sources project` from a temp dir, so polls fire no user hooks. It samples only; the verdict is `quota_status.py` (§1).
- Attribution: the log interleaves accounts; each account is its own series (interleaving is no window boundary). Spend goes to the account of its session: `~/.agent-pm-kit/session-acct.jsonl` (SessionStart hook `hooks/session-acct.mjs`), else the config dir whose `history.jsonl` names the session, else the default dir's account (`quota_lib.account_map`; `accounts.json` `acct_cutoff`, optional, sends sessions before that epoch to the default account). "Other client suspected" compares an account's rise with that account's own spend.
- `scripts/` (Python + numpy, read-only unless noted, `--help` each): `quota_lib.py` (loaders, per-account intervals, cache; re-exports the next two), `quota_parse.py` (transcript parse, PRICE table; its hash keys the parse cache), `quota_numeric.py` (fit, huber, LOWESS time-of-day band, hourly trend = kernel-weighted Σ$ / ΣΔ% with bootstrap band; its hash keys the fit/band memo), `quota_fit.py [--since] [--window] [--week] [--min-acct N] [--by-task [--verbose]]` (`--by-task`: cost per task from the brief's `Task:` line, all its sessions summed, with a per model-mix summary; otherwise per-model %/$ + bootstrap: per account with >= N intervals, then pooled per plan = one weight set for the accounts sharing a `plan` in `accounts.json`, never across plans, an account without `plan` never pooled; the per-account fits test the same-plan assumption; `--by-task` prints one report per plan), `quota_series.py <since> [window]` (per-interval %/$ per account, local + US-Pacific; `--rate HOURS`), `context_usage.py [--session ID | --active MIN] [--warn-tokens N, default `context.warn_k`] [--json] [--state]` (context size of a session from its transcript, compact history, next-request read cost; §7).
- Report: `/agent-pm-kit:quota-report`, or `uv run --no-project --quiet "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/quota_report.py" [--lang TAG] [--since DATE] [--out PATH] [--no-cache]` -> `~/.agent-pm-kit/reports/quota-<date>.html`, one file with a tab row (All, then one tab per platform and plan; the same sections in every tab; --lang defaults to the reply_language the SessionStart hook saved in `~/.agent-pm-kit/options.json`; quota over time, spend by model and conversation, %/$ fits, Opus token-type fit with an identifiability verdict, hourly %/$ on clock hours in two sections, over time and time of day, one block per account; a used5/used7 tile per account and an accounts table with cfg, policy, $ and per-account $/%; $ is combined, % never is). Timings: `references/measurements.md`. Cache `~/.agent-pm-kit/cache/quota-report/cache.bin` (shared by the CLIs): transcript parses keyed by path + size + mtime + head/tail fingerprints, only an appended tail re-read; fit/band results keyed by their exact inputs and code hash (pruned: deleted transcripts, memo unused 30 d or past 2000); an edit to `quota_parse.py` re-parses every transcript once; a corrupt file is a miss with a stderr note; `--no-cache` ignores and replaces it. Check: `quota_report_check.py` (rendered-page checks through headless Chrome or Edge; `--selftest` = synthetic interleaved two-account log, per-account flagging, attribution, batched solvers, cache = cold).
- Other machine on the same account: `ssh <host> 'python3 -' < "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/export_usage.py" | tar -xzf - -C ~/.agent-pm-kit/quota-remote/<host>` (usage only, names hashed; create the dir first); loader and report read every `~/.agent-pm-kit/quota-remote/<host>/`, fits use all machines' spend, an import older than the newest sample by > `STALE_IMPORT_S` (30 min) is flagged -- re-export before a report.

## 10a. Several PM sessions on one repo or resource

- Area ownership: each PM owns named files and docs areas, written as `Owner: <name>` plus its areas in its HANDOFF `## Now`, and as `<area> <owner>` lines in `docs/.agent/.project-docs` (skill project-docs): the drift Stop hook then warns instead of blocking on another owner's area. Touching another PM's area -> ask that PM, not edit.
- Shared resource (a physical device, a build host, a port): lease it before a worker uses it, release when the worker hands back. `scripts/lease.py take <resource> --holder <owner> [--for 2h] [--note ...]` (exit 1 + holder when busy; same holder renews), `release <resource> --holder <owner>`, `show`. One JSON file per resource under `~/.agent-pm-kit/leases/` (`resource, holder, since, until, note`, UTC), read by every session of this OS user; sessions on two machines pass `--dir` on a path both read. Busy -> route other work, re-check later; never break a live lease without the manager (`--force`). A brief that needs the resource names the lease holder.
- Version bumps happen only in the merge commit that ships, never on a work branch: two PMs bumping in parallel collide.

## 11. Platform concepts

Each binding file has one section per concept below, under the same name: the calls, or what the platform cannot do and the fallback.

### Start a worker
A fresh worker with the model and effort from §2-§3, in its own worktree for repo-writing roles, in the background; the PM is told when it finishes.

### Start a worker on another provider
A worker on a non-Claude model. It loads no Claude rule file (§4). Model names in §2 are Claude names: when an offered model has no match, say so and ask; never fall back silently.

### Route a worker to an account
Run a worker on the account §2.1 picked. Workers start with a fresh context, so routing costs no cache.

### Steer a running worker
A message into a worker that still runs, or ended early with context to spare.

### Continue a capped worker
A NEW worker whose brief names the capped worker's state note. Never resume the capped context: it caps again.

### Classify a failed worker
Tell a worker that resumes by itself (rate limit) from one that is gone (auth failure, crash) by its actual status, never by the notification text. Replace only a gone worker whose own jobs finished, from its state note, worktree state and job logs.

### Wait for a background job
One waiter that exits on the job's result and prints the verdict line; its completion wakes the PM.

### Keep the cache warm
Wake the idle PM session before its prompt cache expires (1 h TTL on a subscription), so the next real turn reads the cache instead of rewriting the prefix.

### Compact at a clean point
Compact the PM's own context (§7) and start the continuation turn.

### Set the PM's own effort
Change the PM session's effort between turns (§2).

### Notify the manager
Reach a manager who may be away from the session.
