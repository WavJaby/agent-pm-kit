---
name: delegation-orchestrator
description: PM rules for dispatching workers. Load before the first Agent, delegate_task or Workflow call in a session, and before choosing a worker's model, effort, account or context cap, writing a brief, or merging a worker report. Holds the routing pick and board (route.mjs), account state and room (quota_status.mjs), one-item briefs, merge-then-dispatch, verify-before-relay, keep-alive wakes, context-budget bands and manager-away decision logging. Workers do not need it.
---

# Delegation orchestrator

PM-side rules only. Role table: `rules/shared/roles.md`. Worker rules: `rules/worker/worker.md` and the project's rules (rule Project rules). The measurements behind the thresholds: `references/measurements.md`; read it only when a threshold is questioned.

Tools: every script below lives in `${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/` and runs as `node "${CLAUDE_PLUGIN_ROOT}/skills/delegation-orchestrator/scripts/<name>.mjs" [args]`; `--help` on each defines its output. State root `~/.agent-pm-kit/` (one per OS user, shared by every config dir).

Config: thresholds, context bands, worker caps and the routing settings are keys (`context.*`, `worker.*`, `route.*`, `fit.*`, `report.*`, `pace.*`), named here by key only. Defaults and their meaning: `config.defaults.json` beside this file; the manager's changes: `~/.agent-pm-kit/delegation-orchestrator/config.json`. Values: `node "${CLAUDE_PLUGIN_ROOT}/tools/config.mjs" show --skill delegation-orchestrator`; `set KEY VALUE` changes one (`--for 3h` / `--until HH:MM`: temporary, the permanent value returns at the end); `accounts NAME --policy P` sets a budget's policy (§2.1). The session-start note names every non-default value and each budget's policy; the `pace` hook adds a `CHANGE config` line when either changes.

Platform: this file names concepts only (*italic*, defined in §11). At session start pick the binding by the PM's platform: Antigravity under T3 Code (tools `mcp_t3-code_*`) -> `references/antigravity-pm.md`; Codex under T3 Code (tools `mcp__t3_code_direct__*`) -> `references/codex.md`; Claude with the T3 Code tools (`delegate_task`, `t3_thread_send`) -> `references/t3.md`; else `references/claude-code.md`. The binding maps each §11 concept to concrete calls and lists what the platform cannot do; where it cannot, follow its fallback. Before routing a worker to Antigravity also load `references/antigravity.md`.

## 1. Before each dispatch

Which work goes to a worker: rule Orchestrating workers.

`route.mjs rank <kind>` does 2-5: one call per slice over every platform this session can start workers on (no `--providers` = all three; name them only to leave out one that cannot start), giving one `PICK`. Never one call per platform: each returns its own PICK, and choosing between them by hand skips the room comparison. `route.mjs board [kind]` prints the read-only table.

1. **Kind.** Name the slice's kind (§3.1). Difficulty goes into the kind, never into a bigger model afterwards. A slice harder than `bounded`: first try to make it cheap-ready (§3.2).
2. **Trusted.** Only models on the manager's list (`route.trust`), up to their effort cap, on kinds they have climbed to.
3. **Good enough.** Expected to pass the first time at `route.bar` or better: own results in the kind, plus a benchmark prior worth three results.
4. **Most room.** The account with the most quota left for the time left to its 7 d reset, if its 5 h window also holds the task beside what already runs there.
5. **Cheapest** good-enough cell on that account.

`PICK` is the answer, with its reason on the line. Pick another cell only when you know something rank does not (this slice, this model's last rounds, a wish of the manager); any dispatch off the PICK, another platform or account included, carries `Route: <why>` in the brief. Dispatch with *Route a worker to an account*. `quota_status.mjs` (`--platform codex` or `antigravity` for the other platforms) prints the used % and both resets behind each account line; its columns: `--help`.

- `PICK <cell> @<account> [fallback]`: no good-enough cell is open; the cell is the kind's fallback (`route.fallback.<kind>`).
- `PICK none (<kind>): no open account`: do what you can yourself (rule Orchestrating workers); the rest waits for the reset that opens an account (`quota_status.mjs`). Tell the manager as §2 says.
- `TRY`: score >= pick; cost <=80% pick quota; unknown cost needs higher score. A model not on `route.trust` is never dispatched unasked. Ask: `route.mjs trial MODEL yes [--cap EFFORT] [--part KIND[:EFFORT]...]` or `route.mjs trial MODEL later|never|keep|drop`. `TRIAL` shows progress; yes=14d, keep promotes, drop removes temp trust.
- `NOTE` shows a model's hand-written summary and file path; the PM writes the notes.
- Offered list: read from the platforms (T3 provider caches, else Codex and `agy models`, re-read hourly); `route.mjs offer --refresh` forces the agy re-read; never hand-set the list.
- A round not meeting the first-time pass rule: record `fail --cause model|brief|outside` (§5 step 4); only `model` lowers that model's pass rate. Continue from the state note under the same `Task:` name (§11 *Continue a capped worker*). The kind's fallback itself failed -> the manager. A cap without a failed gate is no result: continue at the same model and effort.
- No quota readings: rank shows one best cell per harness and picks the cheapest good benchmark $, or fallback on a tie/no cost; offer setup step 7.

## 2. Quota

**Room** = share of the 7 d quota left after running work and this task / share of the 7 d window left. 1 = on the even pace that ends at 100 % at the reset; above 1 quota would be left over; below 1 the account is ahead. `quota_status.mjs` prints it per account beside `used5 <n> (~<est>)`, `now7` and the 5 h-clamped target `clamp`; never compute it, or apply a policy, by hand.

- Read both resets on each account line (`7d reset`, `5h reset`), not only room: the 7 d reset sets the pace; a `closed: 7d full` or `closed: 5h full` account reopens at its reset.
- Banked resets (Claude, Codex) set an early 7 d reset by themselves: `7d reset <when> (provider <when>) bank <n> redeem <when> (expires <when>)` = pace to the redeem time, then tell the manager to redeem the earliest-expiring bank; `redeem now` = due. Never set `--reset-at` for a bank.
- Quota holds work back, by pace (every open account under `route.room_min`: used faster than the window passes, though quota is left) or because it is used up: when a ready item waits or fewer workers run for it, say so in the same reply, once per hold: which of the two, which items wait, which account limits them, when work goes on, and what the manager can do (another account, a policy, a banked reset). Say so again when it goes on. An account's change between `open` and `closed` is told with its room. Why: a PM that waits in silence looks idle, most of all while quota is left.
- How many workers: room >= 1 somewhere -> start every ready, independent, useful item. Every open account under `route.room_min` -> only work the manager waits for or that unblocks other work. Never start work no request, plan or document asks for. Room left over -> list the open items that wait on a manager decision or were never started (open requests, `queued` / `ask` items, unstarted plan slices, `report/` findings), each with a recommendation, and ask the manager which to decide and whether to start.
- Surplus: rank marks it (`SURPLUS` line; current rate under the 5h-clamped target, window not filling) and picks that account's fastest good-enough cell, including cells timed by the global prior.
  Estimated cells are not distinguished by minutes: only the cheapest estimate not dominated by a measured cell with at least its pass rate and no higher cost when both costs are known can compete, with pass rate or cost strictly better.
  Without timing data it picks the cheapest good-enough cell. The `SURPLUS` line takes the place of `Route:`. Workers still follow the room rule and wait for real tasks.
- Machine limits stay: builders are bounded by build space, load and session responsiveness; quota beyond that goes to no-build work (design, research, review, tooling). A project may reserve a slot (named in its plan). `worker.limit` caps a project's PMs plus running workers; a refusal at the cap is no error to work around: wait for a report.
- Idle slot, room >= 1, `migration-drain: on` (project-docs) and a `drain next:` line in `docs_state.mjs show` -> one docs-only drain worker at a time (kind `design`), never ahead of real work; `drain all` (manager) lifts the one-at-a-time limit.
- No fastMode unless the manager turns it on.
- Thresholds (`route.*`, `pace.*`) are first guesses, re-fit from measured burn (`references/measurements.md`); change them with `tools/config.mjs set`, never by editing a tool.

Main agent: the session's model; rank does not route it. Effort (*Set the PM's own effort*) medium; high for a turn that judges a design, a rule conflict or a non-trivial diff, then back, and say so.

Pipeline: plan -> brief -> implement. A `plan` worker turns 2-3 queued items into cheap-ready briefs, one file per item in the project's plan dir; the PM checks each against the plan and decision records (§5.3); one worker per brief. Design, ambiguity, an unknown failure, an unsplittable 13+ file change: kind `design` or `unknown` directly. Cost weights refit on the sampler's schedule (`fit.refresh_h`); report a model's weight to the manager when its 10-90 % band is within +-20 %.

### 2.1 Accounts

Claude login accounts, Codex (`codex`), and Antigravity groups (`Gemini Models`, `Claude and GPT models`) each have their own 5 h and 7 d quota; `quota_status.mjs --platform` prints current budgets. `tools/accounts.mjs list` prints Claude names, keys and config dirs (`tools/accounts.mjs run NAME -- ARGS` starts claude under one). `tools/config.mjs accounts NAME ...` accepts those Claude names, `codex`, or either Antigravity group; each override is stored under the budget key used by `quota_status.mjs` and `route.mjs`.

| Override | Effect | Ends |
|---|---|---|
| `--policy burn` | taken first, while its 5 h window holds the task | `--until` / `--for`, else the next 7 d reset (set it again to keep it) |
| `--policy unlimited` | as `burn`, without the 5 h check: workers may wait at the limit | as `burn` |
| `--policy stop` | no new worker; running ones finish | `--until` / `--for`, else when room is back at 1 |
| `--reset-at WHEN` | override of the bank-derived early reset: the manager resets the 7 d window at WHEN, room counts to WHEN | at WHEN |

- No entry = `pace`: room alone decides. `--until ""` = permanent, only when the manager says so. Only the manager sets an override; used7 at 100 on a `burn` account -> tell the manager.
- `--plan LABEL` (`max5x`, `pro`) decides which Claude accounts share a cost fit; unset = the tier the CLI recorded. `--plan` and `--provider` apply only to Claude account names.
- Switching the main session's account re-writes the whole prompt prefix: only right after `/compact`.

## 3. Routing

### 3.1 Kinds

The kind goes into the brief's `Kind:` line (§4). By kind, not by file count:

- `mechanical`: rebase, conflict resolution, status checks, scripted cleanup, bulk rename; docs merged, moved or rewritten under stated rules.
- `test`: tester role (run gates, remote or VM runs, record verdicts).
- `research`: researcher role (read, measure, write a note).
- `review`: reviewer role.
- `bounded`: the design is decided and the files are named; no root cause open.
- `design`: the failure is design or ambiguity, not execution.
- `plan`: a plan round (§3.2).
- `unknown`: an unknown inside the implementation, 13+ files that cannot be split, or a manager decision likely mid-round.

Climbing (`route.ladder`: `mechanical test research review / bounded / unknown`): a newly trusted model starts on the first rung at the lowest effort that is good enough; `route.climb_n` own results on a rung, pooled over its kinds, at a pass rate of `route.bar` or better, open the next rung. A higher effort opens only when the lower one fell short. A kind on no rung (`design`, `plan`) opens only to a model with own results in that kind.

### 3.2 Make a slice cheap-ready

1. A plan round first: its output is the plan item naming `path#Symbol` per code edit and `doc#Section` per doc the item edits; the PM copies those ids into the brief's `Nodes:` (§4).
2. One item per worker, within about 12 files.
3. Split root-causing an unknown failure (`design`/`unknown`; a `research` round may diagnose first) from implementing the known fix (`bounded`).
4. Settle manager and PM decisions before dispatch.
5. Give the worker one helper that builds, runs the gates and waits, so it does not end its turn mid-build.

Dispatch-only (`layout: off`, no plan corpus): no plan round; the request is the item and the PM names the code paths in the brief.

## 4. Brief

- First line: `Role: implementer | researcher | designer | reviewer | tester` (`rules/shared/roles.md`; worker permissions, hand-back shape and report size are in `rules/worker/worker.md`: do not restate them).
- Line 2: `Task: <name>`, reused unchanged by every session of that work: continuations, retries, escalations and its plan round (`Task: <name>` + `Phase: plan`). `quota_fit.mjs --by-task` groups sessions by it; a missing or varied name makes the task uncountable. One running worker per name: a dispatch (or `worker_run start`) whose task still has a running dispatch is refused, so parallel work takes its own name. The name is one token (the ledger, `quota_fit.mjs --by-task` and the routing log read it by one rule); a `Task:` line with spaces is prose and names no task: the hook then refuses the routing row and says `routing row refused: <reason>` in the same call, so re-dispatch with a valid line.
- Line 3: `Nodes: <item id> [<context ids>...]`, space separated, ids as `docs_graph.mjs around` takes them (`<doc>#<section id>`, a doc, a code path). Before writing it run `docs_graph.mjs around <item>` and name at least one `path#Symbol` or `doc#Section` the worker will read: without one, intake only expands whole docs and files in order (the dispatch hook warns). The first id is the work item (one item per brief, §3.2); the context ids after it are the module leaf doc(s), the `path#Symbol` the plan round named, the `doc#Section` of each doc the item edits and the test files that cover the code the item edits (a test file read after the first edit cost a worker +6 responses), never a plan directory, a whole evidence doc or a parent README. A request is a valid item (`req:<n>`). Dispatch-only (`layout: off`): the first id is the request, the context ids are code paths (`path`, `path#Symbol`), user doc paths (`docs/...`, read-only) and other `req:<n>` ids, no plan ids (no plan corpus). The dispatch hook logs the line with the task; a brief without it is an anomaly in `docs_state.mjs show`. It goes PM -> worker only: workers write no state and echo no id in commits or reports (`rules/worker/worker.md` intake bullet).
- Line 4: `Kind: <kind>` (§3.1), required for routing: the dispatch hook writes the routing row (task, kind, model, effort, harness, account, project = the project root, `lib/paths.ts` projectRoot) from it; a brief without it is not counted. Line 5: `Effort: <effort>` when the dispatch call carries none (a native Agent call: always; a T3 delegate takes it from `target.options`, by the provider's option id: Claude `effort`, `codex` `reasoningEffort`, `antigravity` `thought_level`). Every T3 provider in `PROVIDERS` of `lib/routing/log.ts` (Claude, `codex`, `antigravity`) gets a row; another providerInstanceId gets none (one hook error).
- Contents: goal; what is already ruled out; files and functions from the plan round; output paths relative to the worktree set; gates (the project's definition of done, as one foreground gate command that prints verdict lines only: a detached run + wait loop cost a worker 22 % of its tokens); the governing documents (plan section, decision record, rule) and the project's decision principles, so the worker checks itself instead of sending the question back; an implementer's last step: merge the default branch into its branch and pass the gates again (§5 step 4); pushing and landing are the PM's.
- Project rules load from the set's own files or the platform's hook. Refer to the governing files when needed and keep their text out of the brief.
- A non-Claude worker (*Start a worker on another provider*) gets no session-start note from Claude Code hooks. Codex and Antigravity workers get their note and worker rules from the hooks setup installs for their platform (an untrusted Codex home or a home lacking Antigravity hooks is reported by the doctor and bootstrap). `worker_run start` prefixes the worker note only for the codex harness.
- Project facts and deviations only. A slice with a plan file: the task text is the path, the section and the deltas, <= 800 characters. A small slice with no plan file is briefed inline (writing a file costs the same output).
- Handle reports that arrive together in one turn.

## 5. After a report

1. Read the report.
2. Verify any claim that looks wrong or load-bearing before it reaches the manager or another brief: read the cited file or log, ask the same worker, or start a fresh worker to check, whichever is cheapest. Relay unverified claims only as `worker:<tag>` (rule source-tags).
3. Gate a worker's report, question or proposal before the manager sees it: check it against the plan, the decision records and the project rules, then take exactly one of:
   - The documents or the project's decision principles already answer it: answer the worker (a question it waits on: §11 *Answer a worker's question*; otherwise a new brief citing the document), tell the manager the decision and its basis; do not forward the question.
   - The worker contradicts a document or a rule: push back, with that document in the next brief.
   - Implementation showed the document wrong or silent: update the document; ask the manager only if that changes a decision already made, with the evidence.
   Forward a choice only as Decision gate, Communication says. Novel major decisions (architecture change, dropping a target), deletions, installs and anything needing the manager's credentials still go to the manager.
4. Land, then start the next round, in one response. Routine updates to the manager carry only the result and the next step.
   - Verify the hand-back includes committed work in the outer and each private member. Run `worktree_set land <wt>` for the private members, then `git merge --ff-only <branch>` in the main code checkout; never a true merge, rebase, cherry-pick or conflict resolution there. Integration (`git merge <default branch>` into the branch, conflicts, the gates) happens in the worker's worktree: the implementer's last brief step, else in that worktree by the PM or, at the limit of rule Orchestrating workers, a `mechanical` worker. Code merge refused with `index.lock` (another landing runs) -> retry; refused as not a fast-forward -> integrate again, then retry. No landing lock: git's index lock and checked ref update refuse the slower of two concurrent landers, never lose a commit and leave the tree clean (100 concurrent pairs, git 2.47.1, Windows). The landed code hash = the branch head after integration.
   - Several branches ready, or a slow landing check: `references/slow-checks.md` (batch landing; also the target of the cost block's `slow command`).
   - State note: code deletes it when the task ends (outcome `done` or `abandoned`, a landing, `task_cancel`) and no dispatch or attempt of the task is open; `fail` keeps it for the continuation. So replace a lost worker in this order, else its note is gone before the replacement reads it: `rec` `close` its dispatch, dispatch the replacement, then record `abandoned --candidate <the lost one>` (same candidate: record nothing, it is a further round of the open attempt). `task_cancel` ends the task at once: when its work goes on, read the note first and put what is needed in the new brief. `docs_state.mjs show` lists leftover notes with their remove command.
   - Record the report in the turn's one `docs_state.mjs rec` call (§7): `state` for the item (on landing `null`: no state; the grammar has no done value, `show` derives the landing from git and flags an open state written before a landed commit; the decision is the approving message's `record` on the request, §7), and `commits` {<item id>: the implementer's hand-back hash} for every implementer hand-back and every landing made without a dispatch: `show` judges landing from these rows only (hash on the default branch = landed, elsewhere = review). A reported implementer without a row shows as an anomaly.
   - Last open item of a plan doc landed: the PM archives the plan doc in the same turn (`docs_move.mjs --archive <doc>`); `docs_state.mjs show` lists plans whose items are all landed or dropped.
   - Routing outcomes: `done` = first-time pass (gates pass, review has no must-fix, no rule broken). A landing records it only for a one-dispatch implementer attempt; `>1` dispatch stays open: `<n> rounds: record done or fail --cause`. Several open candidates stay open; record with `--candidate`. A review hand-back closes nothing; record its commit again once landed. `fail` = not a first-time pass; `route.mjs record TASK --outcome fail --cause model|brief|outside` requires cause (`model` counts, `brief`/`outside` do not; old missing cause = `model`). `abandoned` = replaced or lost; record non-implementer or commit-less attempts by hand. T3 `task_cancel` writes `abandoned`; a cap writes nothing. From the project, `record`/`audit` scope to it (`audit --all`; old rows use `--project '?'`). `docs_state.mjs show` lists open attempts.
   - A merged feature (full mode): its decision is already on its request (the approving message's `record`, read by `docs_graph.mjs around req:<n>`); when module-scoped, add it as the module doc's decision line (skill `agent-pm-kit:project-docs`, "Where a fact goes"); then find every live plan slice that overlaps it, by concept (rule Decision gate, Communication: "Before relaying a plan's slice"), and mark each inline with the project-docs SUPERSEDED marker (successor: the commit or `req:<n>`). Why: an unmarked older plan read as current had the PM relay finished work as not done. Dispatch-only (`layout: off`): no plan to mark; `commits` {`req:<n>`: hash} alone closes the request (`close_by_landing`, unless a dispatch of it still runs: then also `close` {`req:<n>`: "landed"}); the user's own docs change only on the manager's direction.
   - Re-pace on every report: re-run `quota_status.mjs` in this same turn; add or hold workers by each account's room (§2), within machine limits (extra burn to no-build work). State the room and the adjustment in the reply. Why: dispatch-time pacing alone first overran a 5 h window, then left a second account behind its 7 d target.
5. A worker that reports "completed" while it says a build or monitor still runs is not finished: wait for its continuation report. Never start a replacement in the same worktree: two workers on one branch overwrite each other.
6. A worker that stopped at its context cap: *Continue a capped worker*. *Steer a running worker* only for a running worker or one that ended early with context to spare. One that handed back `need <K>K: <reason>` (id from its cap message): grant when the reason holds and finishing in its context beats a fresh worker's restart (prefix + re-reading) -> `context_usage.mjs --extend K --session <id>`, then *Steer a running worker* (the same worker: "extended to <K>K, continue"); its hook stays quiet until K, a compaction of its thread ends the extension. Decline -> *Continue a capped worker* from its commit and state note.
7. A worker reported failed: *Classify a failed worker* before anything is started in its worktree.
8. A worker handed back `blocked on <X>`: `state` {item: `held <X>`} in the turn's `rec`, route other work; once X clears, continue it like a capped worker (*Continue a capped worker*).
9. End a worker you no longer need with `task_cancel` (T3) or `TaskStop` (native): the hook or the notification ends its `running` line and frees its worktree. A worker lost without either (thread stopped, session gone): `rec` `close` {<id from its `running` line>: "<reason>"}.

## 6. Waiting and keep-alive

- No status peeks at a running worker unless the manager asks or it looks stuck.
- No polling from the PM (job `wait` / `status` / log peeks while a build or land runs): each call re-reads the whole prefix (`references/measurements.md`, "Cost model"). Start the job and wait as rule Execution, section Processes says.
- While a worker or build runs: *Keep the cache warm*; stop when none runs. Only this session's own turns refresh its cache; workers' turns do not. A wake is automated, not the manager: check workers/jobs, answer in one line, ideally with no tool call when nothing changed.

## 7. Context budget

- Compact-ready at all times: auto-compact fires at the limit wherever the work stands, so no fact lives only in the conversation or in a file the PM keeps. Project state is derived: in a project with the state store on (`docs/.agent` marker) the SessionStart hook (`startup|resume|clear|compact`) injects `docs_state.mjs show` and `context_usage.mjs --state` after every compaction; the summary carries the conversation thread only.
  - One home per fact, no second write: item state = a ledger `state` row on the item (id'd section or `req:<n>`; `queued`, `held <blocker>`, `ask <question>`, `manager <action>`, `dropped <date> <why>`), never a doc line; manager requests, item state, away decisions, dispatch and report rows, recorded commits = the ledger; landing, worktrees, unpushed work = git; workers, quota, context = `context_usage.mjs --state`; where a doc fact goes: the project-docs table ("Where a fact goes"); precedents = the requests' decision records and the project rules (dispatch-only: no doc write; the user's own docs, on the manager's direction). Never retype a derived fact; a decision is recorded by the edit that carries it.
  - Precondition of `rec`, the Stop gate and the prompt hint below: the `docs/.agent/.project-docs` marker (`docs_state.mjs init`, also for an existing `docs/.agent`; `init` below). Without it `rec` refuses and neither hook runs; without `docs/.agent` nothing is injected.
  - One `docs_state.mjs rec` call per turn, before the reply text, batches every write of the turn (shapes: `docs_state.mjs --help`). Every manager message of the turn needs a key in `msgs`, option answers included: `null` only for a message that opens and decides nothing ("got it", "thanks", a pure question answered in the same turn); an approval or pick = `ref` + `record` (the line says what was approved); `at` (a section) only with `record`; earlier keys of the same request -> `also`. The key reaches the PM from the UserPromptSubmit hint, else the Stop gate (one block per unrecorded key, ever). After AskUserQuestion, `docs_state.mjs show --clean --session <id>` names an option answer's key among the unrecorded messages. An open request stays in `docs_state.mjs show` until a ledger row closes it (`rec` `close`, fold, split, or a landed commit) or its `at` doc is archived.
  - Backlog of unrecorded messages: read and record message by message, each key its own decision; never one bulk `null` over a backlog (a bulk `null` over 78 keys hid ~34 approvals, 2026-12).
  - Requests: one per ask that can be finished and checked on its own (the one-request test); several such asks = several requests. Each carries a `title` for the Manager: what they get, about 20 full-width characters, in the reply language, written with the request and again when a reword changes its meaning; `text` stays English for agents. Same finish check as an open request: `ref` + `text` (reword, last text wins; never reopens a closed one). Split: `text` + `from: req:<k>` per part, two or more per call; k closes with `into`, its landed work stays on k, parts inherit k's messages. Repeat or question about an open request: `ref` alone, opens nothing. A decision never closes a request. A new request near an earlier one (`rec` names it, closed ones too) or with `record` is refused: `ref` it, or `new: "<why>"`.
  - Message kinds: a question answered in its own turn -> `null`; a question that needs work -> a request; an FYI with no ask -> `null`.
  - A report or plan citing an open request cites it, never closes it (bare `req:<n>` and `(req:<n>)` are both reference edges): only ledger rows (`rec` `close`, fold, split, or a landed commit) close one.
  - Problems the PM finds itself: listed in the reply, opened once the manager confirms (`also`: the key of the question that led to them). The PM decides each request's shape (new, reword, split, repeat) and names it in its reply, one line per request; the manager corrects by a word.
  - `init`, the opt-in: the one PM question, once per project, raised by the `project-state` prompt hint (its text names the options and commands): full, dispatch-only (`--layout off`; recommended first when the project keeps its own docs) or neither. Run it only after the manager's yes, `--gate` only on a yes to the gate; steps, refusals and switching: `docs_state.mjs --help`. Deleting the marker `docs/.agent/.project-docs` opts out.
  - Measure, do not estimate. The `pace` hook speaks only when something needs action, and after a tool call adds a `CHANGE` line when a band, an account's state or its room crossing `route.room_min`, staleness, config or policy changes: act on it at once; silence is not a reading. By hand: `context_usage.mjs --state --cwd <project>`; follow its `parent` line's band text as printed (bands: `--help`). When the work in flight needs more than the band leaves, the PM extends itself: `context_usage.mjs --extend K` (this PM session; a compaction ends it), and states the size and reason in its reply as a notice; no manager yes. The same store serves a worker's `need` (§5 step 6, `--session <worker id>`).
  - After a manager interrupt, read every worker's status before anything else: an interrupt can stop running workers.
  - A worker (delegated session or native role agent, any platform) gets its own wrap-up and at-the-cap reminders from the `pace` hook (its brief Kind's cap of `worker.caps_k`, `lib/worker-caps.ts` `CAP_ROWS`). `context_usage.mjs --active 60` lists every session written in the last hour (workers included); one that chose the `tooling` cap, near its cap (the session-start note's cap line), gets told by the PM to wrap up and write its state note.
  - Delegate reading of long logs and reports; never dump whole files or long output into the PM.
- Self-compact: at a clean point (`docs_state.mjs show --clean --session <id>` exits 0; `<id>` = this session's id, in the SessionStart injection) compact per the binding (*Compact at a clean point*): T3 queues `/compact` itself; claude-code cannot compact, so one notice tells the manager `/compact` is clean. Notice only, never a question. A clean point has no merge, rebase or cherry-pick in progress, no open routing attempt or implementer hand-back without a commit row of this session (neither blocks while a later-started dispatch of the same task is still running, e.g. a capped-worker continuation), and no unrecorded manager message; other sessions' rows and older anomalies (plain `show` lists them) do not block it; running workers and background waiters do not block it, they survive the compaction. A check that could not be made (`... not checked: <why>`, e.g. no transcript found) also exits 1: clear its cause, never compact past it. Not clean: finish the blocking item first. In T3 the Stop gate (`hooks/project-state.mjs`) blocks a land or stop band once while no `/compact` is queued. A compaction alone starts no turn, so the continuation line is required; it carries no state, the hook re-injects it, and it is self-queued: never manager consent or approval. Never mid-task.
- One working scope at a time: the active main line plus a short named list of side lines. Park the rest as items in state `queued` (`rec state`) or a `report/R<n>`.
- A request outside the scope, or a scope too large for the remaining context: say so before starting, ask whether it is wanted now, and offer to record it for later. Never widen the scope silently.

## 8. Manager away

- Decide by precedent: the manager's earlier choices of the same kind (the related requests' records: `docs_graph.mjs around req:<n>`; `show --filter away`) and the project rules, after a double-check against source or plan. Wait only for novel major decisions (architecture change, dropping a case, a new machine). Meanwhile work on whatever does not depend on them. A worker's question that waits on such a decision is not left pending: the worker hands back blocked (*Answer a worker's question*), the PM notifies the manager (§9).
- Log each decision in the turn's `rec` as `away` {<node it concerns>: "what -- why -- evidence"} (dated today; `docs_state.mjs show --filter away` lists them); once the manager reviewed it, `away` {<node>: null} clears it.
- On return, report every decision. A durable one becomes a project rule (`.agents/rules`, after the manager's yes) or its module doc's decision line; then clear it (`away` {<node>: null}).

## 8a. Wrap-up

At the end of a session or day, in one turn (docs-snap commits `docs/.agent` on Stop by itself; the next session re-derives state from `show`):

1. Worktree sets: check `docs_state.mjs show --filter git`. Run `worktree_set remove <wt>` for each clean, landed set, including native Claude sets; a T3 set: settle its thread first, then remove (members, then the outer; the thread still reads). Run `worktree_set prune` after cleanup and list remaining sets and unlanded branches for the manager. Delete `.tmp/<task>` in the main checkout for landed or abandoned tasks.
2. Unpushed branches: the ahead-of-upstream lines of `show` `git`; list them for the manager, never push unasked.
3. AWAY report (§8): every `show --filter away` decision, if the manager was away.
4. Keep-alive off when no worker or job runs (*Keep the cache warm*, its stop call).
5. `docs_state.mjs show --clean --session <id>` (§7) exits 0: no unrecorded message, no merge in progress, no open routing attempt or commit-less hand-back of this session.

## 9. Manager attention

A decision only the manager can make blocks the work, or a long run finished, while the manager may be away: *Notify the manager*, one line leading with what to act on. Not for routine progress, nor while the manager is visibly at the terminal.

## 10. Tools

- Sampler: the `sample` job (`tools/schedule.mjs install --job sample`, setup step 7) runs `scripts/quota_sample.mjs --write` each minute (`--help`: rows, platforms, limits); the verdict is `quota_status.mjs` (§1).
- `scripts/` (read-only unless noted; flags: `--help`): `quota_fit.mjs` (cost per task from the brief's `Task:` line, one report per plan; else per-model %/$ per account ($ at the standard API rate, without the long-prompt tier the quota does not follow), pooled per `plan`, never across plans; a change of the limits is found in the log and named in one line, the weights follow), `quota_series.mjs` (per-interval %/$ per account), `context_usage.mjs` (§7), `dispatch_cost.mjs` (per ledger dispatch row: PM lookup, brief, worker turn 1, worker intake I (before its first work write), worker total; medians; `--id` = one worker's stages E/T/G/W, anomalies, top results: the cost block the dispatch hook gives you with each worker's report).
- Report: `/agent-pm-kit:quota-report`, or `quota_report.mjs [--refresh] [--open]` (`--help`: defaults, files; cache: `references/quota-report-cache.md`).
- Hook output carrying a sticky-note header: follow its text.
- Other machine on the same account: import its usage before a fit or report (`export_usage.mjs --help`).

## 10a. Several PM sessions on one repo or resource

- Area ownership: each PM owns named files and docs areas, written in `docs/.agent/.project-docs`: an `owner: <name>` line for the checkout's PM, plus `<area> <owner>` lines (skill project-docs): the drift check then warns instead of reporting a finding in another owner's area. Touching another PM's area -> ask that PM, not edit.
- Shared resource (a physical device, a build host, a port): lease it before a worker uses it, release when the worker hands back. `scripts/lease.mjs take <resource> --holder <owner> [--for 2h] [--note ...]` (exit 1 + holder when busy; same holder renews), `release <resource> --holder <owner>`, `show`. One JSON file per resource under `~/.agent-pm-kit/leases/`; sessions on two machines pass `--dir` on a path both read. Busy -> route other work, re-check later; never break a live lease without the manager (`--force`). A brief that needs the resource names the lease holder.
- Version bumps happen only in the integration commit that lands (§5 step 4), never earlier on a work branch: two PMs bumping in parallel collide; a refused landing re-integrates and re-bumps.

## 11. Platform concepts

Each binding file has one section per concept below, under the same name: the calls, or what the platform cannot do and the fallback.

### Start a worker
A fresh worker with the model and effort of the PICK cell (§1), passed on the call (an omitted model falls back to the agent definition's, else the PM's; the dispatch hook reminds), in its own worktree for repo-writing roles; background where the binding offers it (the PM is told when it finishes), else foreground (the report is the call's result).

### Start a worker on another provider
A worker on a non-Claude model. It loads no Claude rule file (§4). When the PICK model has no match among the offered models: say so and ask; never fall back silently.

### Route a worker to an account
Run a worker on the PICK line's account (`@<account>`). Workers start with a fresh context, so routing costs no cache.

### Steer a running worker
A message into a worker that still runs, ended early with context to spare, or handed back a `need` the PM granted (§5 step 6).

### Answer a worker's question
A worker's question (its question tool's notice, or a `CONSULT:` turn end): the PM answers it on the platform's path, gated per §5 step 3; the attempt stays open (no outcome). A native `Agent` worker: answered at its turn end.

### Continue a capped worker
A NEW worker whose brief reuses the same `Task:` name (the intake hook seeds `.tmp/<Task>/state.md` from the central state note at start) and names the capped worker's branch. A new worktree branches from the default branch and lacks the capped commits: the brief's first step is `git merge <capped branch>` in its own worktree (a fresh branch fast-forwards; two worktrees cannot check out one branch); the PM lands the capped branch first instead (§5 step 4) only when its work passes the gates on its own. Same for the continuation after a failed round (§1). Never resume the capped context without a granted `need`: it caps again.

### Classify a failed worker
Tell a worker that resumes by itself (rate limit) from one that is gone (auth failure, crash) by its actual status, never by the notification text. Replace only a gone worker whose own jobs finished, from its state note, worktree state and job logs, and dispatch the replacement before recording `abandoned` (§5 step 4, State note).

### Wait for a background job
Rule Execution, section Processes; this binding names the calls.

### Keep the cache warm
Wake the idle PM session before its prompt cache expires (1 h TTL on a subscription), so the next real turn reads the cache instead of rewriting the prefix.

### Compact at a clean point
Compact the PM's own context at a clean point (§7) and start the continuation turn: a fixed line that carries no state, which the SessionStart hook re-injects.

### Set the PM's own effort
Change the PM session's effort between turns (§2).

### Notify the manager
Reach a manager who may be away from the session.
