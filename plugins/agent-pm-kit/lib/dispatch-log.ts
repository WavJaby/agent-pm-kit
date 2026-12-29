// SPDX-License-Identifier: MIT
// Worker dispatch and completion rows in the project ledger (docs/.agent/.ledger.jsonl, append-only JSONL), PM sessions only: workers write no state.
// pre-tool (PreToolUse, matcher Agent|mcp__t3-code__delegate_task): denies a dispatch whose Task: already has a running dispatch in the ledger: every session of a task writes one state note (paths.ts stateNotePath).
//   Running = runningDispatches over the ledger + the reports `stop` would write now: a completion reaches the PM before the turn's Stop records it, and its continuation goes out in that same turn. No ledger -> no completion is recorded anywhere, nothing to judge: allowed. worker_run start is no tool call: record() makes the same check.
//   worker.limit (limitBlock, after taskBusy in pre-tool; record() for worker_run): PMs + running workers of the project may not reach the limit. A PM = the dispatching session, plus any session with a running worker or a `msg` row in the last hour (the Stop gate wants one per manager message on every platform).
//   Known: the parallel calls of one batch are judged before either has a row, so a batch can pass the limit by its size minus one.
// post-tool (PostToolUse, matcher Agent|mcp__t3-code__delegate_task): `dispatch` row from the brief + the tool result; a task that completes inside the call (foreground Agent, delegate_task mode "wait" with a result) also gets its `report` row here: no notification or relay follows.
// post-tool (matcher mcp__t3-code__task_cancel): a `report` row status `cancelled` {reason?} for a dispatched task still running when T3 accepted the cancel (`cancel_requested`):
// no relay follows a cancelled delegate (measured 2026-12-06 over the local transcripts: none after `cancel_requested`), so without the row it stays `running`. Native TaskStop
// needs no row: the CLI delivers a task-notification `<status>killed</status>` for the agent at once (recorded 2026-10-20), which `stop` turns into the report.
// stop (Stop): `report` rows for the completions the transcript received (sticky.completions), one per (id, status), only for ids the ledger holds a `dispatch` row of (earlier completions of the same transcript are not history to backfill); a row already in the ledger is not written again.
// prompt (UserPromptSubmit): the same rows for the completions the submitted prompt carries (promptCompletions: its transcript record is not written yet). A completion that starts a turn, and most that are absorbed inside one, pass here; stop writes the rest.
// Cost (reportCosts): each new report row gets `cost` (quota/dispatch-cost.ts workerCost) and the PM one costBlock per report, as context. ! The row is appended first and amended after: a slow or failed transcript read costs the figures, never the row.
//   At Stop the block goes out only beside another notice: a Stop block costs the PM a turn, and `dispatch_cost.mjs --id` prints the same from the row.
// post-tool (matcher mcp__t3-code__t3_pending_request, mcp__t3-code__t3_thread_send; answerOf): a PM answer to a worker's question (respond, or a send whose message starts CONSULT-ANSWER:) -> `consult` row {t, ts, session, id, thread, answers, resumed?}.
//   id = the dispatch row whose thread is the call's threadId; answers = the values (no question text); resumed = the taskId a send to a finished thread started (its completion or cancel reports the attempt: attemptOf).
//   Plus the routing consult (routing/log.ts recordConsult; by review when an answer starts with [by review]). No ledger, no such dispatch, no answer: nothing. stop: a CONSULT: relay (completions consult) is a question, no report.
// Results: Agent tool_response = object; delegate_task tool_response = JSON string under T3 (P0b item 1b), a content-block array [{type:"text", text}] in the P0 echo server, {content, structuredContent, isError} on Codex (C0 P2; mcpText reads its text); the result carries no worktree path / branch in any runtime.
// Worktree: with isolation "worktree" the call itself creates the worker's linked worktree, so the dispatch row records the linked worktrees of the code root whose admin
// entry (<common dir>/worktrees/<name>/gitdir, written once by `git worktree add`) was created between the call's tool_use record (transcript timestamp) and now, minus those an
// earlier dispatch row holds: [{path}]. Several in one window (parallel calls) are all recorded: `docs_state.mjs show` keeps every one `in use`.
// since = the call's start (tool_use time), on every worktree-isolated row: T3 delegate_task returns before T3 adds the worktree (measured 2026-12-06: 40 of 46
// such rows held none; branch created in the second the row was written), so `show` reads a worktree born after `since` and recorded by no row as that worker's, `in use`.
// Rows: dispatch {t, ts, session, tool, id, thread?, task, role, nodes, model?, isolation?, since?, worktrees?}, report {t, ts, session, id, status, reason?}. id = Agent agentId | delegate_task taskId = the id a completion names.
// post-tool also reminds the PM (additionalContext) when a routed dispatch omits its model or its Role/Kind pair does not fit; `migration: incremental` adds the legacy-doc migration reminder.
// Routing (every PM dispatch whose brief has a `Kind:` line; a corpus or not, the routing log is cross-project): one `dispatch` row in <state>/routing/log.jsonl,
// written in-process by routing/log.ts recordDispatch (row grammar, provider -> harness / effort option / budget table PROVIDERS, writer lock). No Kind line -> no routing row. Raw call fields: routingInput.
// It reads the task name from the brief's Task: line (no such line -> refused there, one hookError) and the project from cwd (projectOf).
// A refused routing row is also told to the PM in the same PostToolUse (additionalContext "routing row refused: <reason>"): it can re-dispatch with a valid brief now.
// A cancel the ledger row is written for also closes the routing attempt: recordOutcome abandoned (the
// candidate = the task's only open attempt in the project, as `record` without --candidate; none (no Kind: line, or already recorded) -> nothing; several -> refused, told the same way).
// Billing (billingNotes): a new `failed` report whose terminal failure message is a billing error of its platform (Platform.billingError) holds that message as `reason`, sets the policy of the account
// in the dispatch's routing row to a permanent `stop`, and tells the PM once: at Stop by a block, else as prompt or post-tool context or in the headless result. The report row is written once, so a completion read again does nothing.
//   An account already on `stop` stays as it is, no notice. No account known -> the notice only.
// No docs/.agent in the project (or no project): no ledger row, silent no-op. A malformed payload or result, or a failed routing write, is one hookError row each; the hook always exits 0.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { effective } from "./config.ts";
import { stopBudget } from "./config-tool.ts";
import { hookError } from "./hook-errors.ts";
import { acquire, release, writeFileAtomic } from "./lockfile.ts";
import { canonPath, codeCommonDir, DOCS_TABLE, docsPaths, gitdirTarget, migrationMode, nodeRun, pluginTools, projectRoot, stateOn } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { closedByPm, type ConsultRow, type DispatchRow, type ReportRow } from "./project-docs/ledger.ts";
import { readLedger, runningDispatches } from "./project-docs/project.ts";
import { costBlock, workerCost, type Cost } from "./quota/dispatch-cost.ts";
import { budgetTargets } from "./quota/lib.ts";
import { budgetId, callerProject, dispatchBudget, recordConsult, recordDispatch, recordOutcome, recordReports } from "./routing/log.ts";
import { runInWorker } from "./run-tool-core.ts";
import { KIND_LINE, NODES_LINE, NODES_SEP, ROLE_LINE, briefText, lookupCall, parseBrief } from "./brief.ts";
export { lookupCall };
import { promptCompletions, t3Failure } from "./platform/claude-transcript.ts";
import { isBillingError, callEvent } from "./platform/index.ts";
import type { HookCall, Completion, HookEvent, ToolKind } from "./platform/types.ts";
import { PM, contextOutput, blockOutput, denyOutput, role, sticky } from "./sticky.ts";

const LOCK_WAIT_MS = 2000; // a holder keeps the ledger lock for milliseconds; 2 s rides out a slow disk, then the hook gives up waiting
const TOOLS = pluginTools(PLUGIN_ROOT);
const ROUTE_LINE = /^Route:[ \t]*(.*?)[ \t\r]*$/m;
const TASK_TEXT_LINE = /^Task:[ \t]*(.*?)[ \t\r]*$/m; // loose reader only: warn when a Task value has spaces; brief.ts TASK_LINE remains the route key grammar
const isConsultTool = (kind: ToolKind | null | undefined): boolean => kind === "pending-t3" || kind === "send-t3"; // a PM answer to a worker's question (answerOf)
const POST_TOOL_KINDS = new Set<ToolKind>(["dispatch-native", "dispatch-t3", "cancel-t3", "pending-t3", "send-t3"]); // multiplexed tool wrappers (e.g. Antigravity call_mcp_tool) match hook-run by tool name and carry kind: null for unrelated tools
const CONSULT_ANSWER = "CONSULT-ANSWER:"; // first words of a t3_thread_send answer (rules Worker, Consult / raise)
const REVIEW_MARK = "[by review]"; // answer prefix: a review worker's answer the PM relayed (routing row by review)
const LIMIT_SKILL = "delegation-orchestrator"; // ships worker.limit (config.defaults.json)
const PM_ACTIVE_MS = 60 * 60_000; // first value, the manager's decision: a PM with no manager message for an hour and no running worker holds no place

/** {task, role, nodes} of a brief for its dispatch row (lib/brief.ts parseBrief). */
function dispatchFields(text: string): { task: string | null; role: string; nodes: string[] } {
  const { task, role, nodes } = parseBrief(text);
  return { task, role, nodes };
}

/** {kind, reason} of a brief: its Kind: and Route: lines, null when absent. */
export function parseRouting(text: string): { kind: string | null; reason: string | null } {
  return { kind: KIND_LINE.exec(text)?.[1] ?? null, reason: ROUTE_LINE.exec(text)?.[1] ?? null };
}

/** recordDispatch input of a dispatch call (Agent or delegate_task) whose brief has a Kind: line; null otherwise. Route: text is included only when present. Raw fields: routing/log.ts maps provider ->
 *  harness, effort option id and budget (PROVIDERS, one table) and reads Task: / Effort: from the brief. Model: the call's model (a native Agent: its
 *  resolved model), else '?'. Native Agent -> provider null, options {}. id = Agent agentId | delegate_task taskId. */
export function routingInput(p: Pick<HookEvent, "tool" | "sessionId" | "cwd">, ts: number = Date.now()): any {
  const agent = p.tool?.kind === "dispatch-native";
  if (!agent && p.tool?.kind !== "dispatch-t3") return null;
  const input = (p.tool?.input as any) ?? {};
  const text = briefText(p);
  const { kind, reason } = parseRouting(text);
  if (!kind) return null;
  const target = agent ? {} : (input.target ?? {});
  return {
    t: ts / 1000,
    brief: text,
    kind,
    ...(reason === null ? {} : { reason }),
    session: p.sessionId ?? null,
    model: (agent ? (input.model ?? (p.tool?.response as any)?.resolvedModel) : target.model) ?? "?",
    provider: target.providerInstanceId ?? null,
    options: target.options ?? {},
    ...(target.acct === undefined ? {} : { acct: target.acct }),
    cwd: p.cwd ?? process.cwd(),
    id: dispatchId(p) ?? undefined,
  };
}

/** Agent agentId or delegate_task taskId; null for a result without one. */
function dispatchId(p: Pick<HookEvent, "tool">): string | null {
  if (p.tool?.kind === "dispatch-native") {
    const response = p.tool.response as { agentId?: unknown } | null | undefined;
    return typeof response?.agentId === "string" ? response.agentId : null;
  }
  if (p.tool?.kind !== "dispatch-t3") return null;
  try {
    const text = mcpText(p.tool?.response);
    const r = typeof text === "string" ? JSON.parse(text) : null;
    return typeof r?.taskId === "string" ? r.taskId : null;
  } catch {
    return null;
  }
}

/** PM note for a routed dispatch (Kind: brief) that names no model (Agent: tool_input.model; delegate_task: target.model). "" otherwise. */
export function modelReminder(p: HookEvent): string {
  const input = routingInput(p);
  const toolInput = p.tool?.input as { model?: unknown; target?: { model?: unknown } } | undefined;
  if (!input || (p.tool?.kind === "dispatch-native" ? toolInput?.model : toolInput?.target?.model)) return "";
  const ran = input.model === "?" ? "" : ` It ran on ${input.model}.`; // Agent: the response's resolvedModel
  return `Every dispatch names the PICK line's model: this call names none, so the worker's model is not set from the pick. Name the PICK cell's model on every dispatch (\`${nodeRun(TOOLS.routeMjs, `rank ${input.kind}`)}\`).${ran}`;
}

/** PM note for a routed brief whose explicit Role: does not fit its Kind:. */
export function roleKindReminder(p: HookEvent): string {
  const input = routingInput(p);
  if (!input) return "";
  const role = ROLE_LINE.exec(input.brief)?.[1];
  if (!role) return "";
  const expected = ({ review: "reviewer", research: "researcher", "test": "tester", design: "designer", plan: "designer" } as Record<string, string>)[input.kind] ?? "implementer";
  if (role === expected) return "";
  return `Role/Kind mismatch: Role: ${role} does not fit Kind: ${input.kind}; use Role: ${expected}.`;
}

// Routing writes wait for the log's lock no longer than the ledger's: the hook's whole budget is 10 s.
const WAIT = { waitMs: LOCK_WAIT_MS };
/** A cancelled dispatch's attempt -> abandoned; none open (no Kind: line, or already recorded) -> nothing. */
const routingAbandon = (task: string, cwd: string): unknown => recordOutcome(task, "abandoned", callerProject(cwd), { ...WAIT, ifOpen: true });
/** Report rows of dispatched ids; unrouted ones write nothing. */
const routingReports = (ids: string[], cwd: string): void => {
  if (ids.length) recordReports(ids, callerProject(cwd), WAIT);
};
const routingConsult = (task: string, cwd: string, by: string): unknown => recordConsult(task, by, callerProject(cwd), { ...WAIT, ifOpen: true });

/** Runs one routing write; a failure is one hookError row and returns the PM notice "routing row refused: <reason>" (never stops the ledger write); "" on success. */
function routingSink(write: () => void): string {
  try {
    write();
    return "";
  } catch (e: any) {
    hookError("dispatch-log routing", e);
    return `routing row refused: ${e?.message ?? e}`;
  }
}

/** {reason: error} of a failed worker's report row when the error is a billing error, else {}: billingNotes acts on what this marks. */
const billingReason = (status: unknown, error: string | null | undefined): { reason?: string } => (status === "failed" && isBillingError(error) ? { reason: error! } : {});

/** Stops the account of each new report row billingReason marked (header comment) -> the PM's notices. Never throws: the rows are already written. */
function billingNotes(rows: any[], ledgerRows: any[]): string[] {
  const out: string[] = [];
  for (const r of rows.filter((x) => x.t === "report" && x.status === "failed" && x.reason)) {
    const task = ledgerRows.findLast((x) => x.t === "dispatch" && x.id === r.id)?.task ?? r.id;
    const failed = `Worker ${task} failed on a billing error: "${r.reason}".`;
    const accounts = (args: string): string => `\`${nodeRun(TOOLS.configMjs, `accounts ${args}`)}\``;
    let named = "<NAME>";
    try {
      const budget = dispatchBudget(r.id),
        target = budget === null ? undefined : budgetTargets().find((t) => t.acct !== null && budgetId(t.acct) === budget);
      if (!target) {
        out.push(`${failed} Its account is not known, so no policy was changed. Tell the manager; stop the account with ${accounts('<NAME> --policy stop --until ""')}.`);
        continue;
      }
      named = `"${target.name}"`;
      if (stopBudget(target.acct!, LOCK_WAIT_MS)) out.push(`${failed} Account ${target.name} (${target.acct}) is now on policy stop, with no end. Tell the manager. Undo once the plan is paid: ${accounts(`${named} --policy pace`)}.`);
    } catch (e: any) {
      hookError("dispatch-log billing", e);
      out.push(`${failed} Its account could not be stopped (${e?.message ?? e}). Tell the manager; stop it with ${accounts(`${named} --policy stop --until ""`)}.`);
    }
  }
  return out;
}

/** Cost of each new report row's worker: stored as `cost` on the row, its block returned for the PM. Never throws: the rows are already written. */
async function reportCosts(file: string, lock: string, rows: any[], ledgerRows: any[], pm: string | null): Promise<string[]> {
  const costs = new Map<string, Cost>(),
    out: string[] = [];
  for (const r of rows.filter((x) => x.t === "report")) {
    const d = ledgerRows.findLast((x) => x.t === "dispatch" && x.id === r.id);
    if (!d) continue;
    try {
      const cost = await workerCost(d, pm, dirname(dirname(dirname(file))));
      if (!cost) continue;
      costs.set(JSON.stringify(r), cost);
      out.push(costBlock(d.task ?? r.id, cost));
    } catch (e: any) {
      hookError("dispatch-log cost", e);
    }
  }
  if (!costs.size) return out;
  try {
    if (!acquire(lock, LOCK_WAIT_MS)) throw new Error("ledger lock busy: cost not stored"); // unlike an append, a rewrite without the lock could drop another writer's row
    try {
      writeFileAtomic(
        file,
        readFileSync(file, "utf8")
          .split("\n")
          .map((l) => {
            const cost = costs.get(l);
            return cost ? JSON.stringify({ ...JSON.parse(l), cost }) : l;
          })
          .join("\n"),
      );
    } finally {
      release(lock);
    }
  } catch (e: any) {
    hookError("dispatch-log cost", e);
  }
  return out;
}

/** Ledger rows of one PostToolUse payload; throws on a result the tool should not return (the caller logs it). */
export function postToolRows(p: Pick<HookEvent, "tool" | "sessionId">, ts: string = new Date().toISOString()): (DispatchRow | ReportRow)[] {
  const base = { ts, session: p.sessionId ?? null };
  const input = (p.tool?.input as any) ?? {};
  let dispatch;
  const rows: any[] = [];
  if (p.tool?.kind === "dispatch-native") {
    const r = p.tool.response as any;
    if (typeof r?.agentId !== "string") throw new Error("Agent result without agentId");
    dispatch = { tool: "Agent", id: r.agentId, ...dispatchFields(String(input.prompt ?? "")), model: r.resolvedModel, isolation: input.isolation };
    if (r.status === "completed") rows.push({ t: "report", id: r.agentId, status: "completed" }); // foreground: no notification follows
  } else if (p.tool?.kind === "dispatch-t3") {
    const text = mcpText(p.tool?.response);
    if (typeof text !== "string") throw new Error("delegate_task result without text");
    const r = JSON.parse(text);
    if (typeof r.taskId !== "string") throw new Error("delegate_task result without taskId");
    dispatch = { tool: "delegate_task", id: r.taskId, thread: r.childThreadId, ...dispatchFields(String(input.task ?? "")), model: input.target?.model, isolation: input.isolation };
    if (input.mode === "wait" && r.workState === "result_available") rows.push({ t: "report", id: r.taskId, status: r.status, ...billingReason(r.status, t3Failure(String(r.summary ?? ""))) }); // waited and finished (a timeout or a question ends the wait without a result: the relay reports it later); workState value seen for completed only
  } else {
    throw new Error(`unexpected tool ${p.tool?.name ?? undefined}`);
  }
  return [{ t: "dispatch", ...dispatch }, ...rows].map((r) => ({ ...base, ...r })); // JSON.stringify drops the undefined optional fields
}

/** Text of an MCP tool result: a JSON string (Claude/Antigravity, plain or stringified content-block array / {content}), a content-block array [{type:"text", text}], or {content, structuredContent, isError} (Codex); undefined otherwise. */
function mcpText(r: any): any {
  if (typeof r === "string") {
    const t = r.trim();
    if (t.startsWith("[") || t.startsWith("{")) {
      try {
        const parsed = JSON.parse(t);
        const inner = Array.isArray(parsed) ? parsed[0]?.text : parsed?.content?.[0]?.text;
        if (typeof inner === "string") return inner;
      } catch {
        /* return raw string so caller reports the parse error */
      }
    }
    return r;
  }
  return Array.isArray(r) ? r[0]?.text : r?.content?.[0]?.text;
}

/** The dispatch id a completion or cancel belongs to. id = a PM answer's fresh task (consult `resumed`) -> the dispatch it resumes; a child thread -> the last dispatch on it; any other id -> itself. */
const attemptOf = (ledgerRows: any[], id: string): any => ledgerRows.find((r) => r.t === "consult" && r.resumed === id)?.id ?? ledgerRows.findLast((r) => r.t === "dispatch" && r.thread === id)?.id ?? id;

/** A PM answer to a worker's question from a consult tool call: {thread, answers, resumed?}; null when the call is no answer. answers = the values (respond: keyed by the question text, the keys are not kept);
 *  resumed = the taskId a send to a finished thread started (an unparsable send result: one hookError, the answer still counts, no resumed). */
export function answerOf(p: HookEvent): { thread: string; answers: string[]; resumed?: string } | null {
  const input = (p.tool?.input as any) ?? {};
  if (typeof input.threadId !== "string") return null;
  if (p.tool?.kind === "pending-t3") {
    if (input.action !== "respond" || typeof input.answers !== "object" || input.answers === null) return null;
    return { thread: input.threadId, answers: Object.values(input.answers).map(String) };
  }
  if (p.tool?.kind !== "send-t3" || !String(input.message ?? "").startsWith(CONSULT_ANSWER)) return null;
  const answer: { thread: string; answers: string[]; resumed?: string } = { thread: input.threadId, answers: [String(input.message).slice(CONSULT_ANSWER.length).trim()] };
  try {
    const text = mcpText(p.tool?.response);
    const r = typeof text === "string" ? JSON.parse(text) : null;
    if (typeof r?.taskId === "string") answer.resumed = r.taskId;
  } catch (e: any) {
    hookError("dispatch-log consult", e);
  }
  return answer;
}

/** The consult row of a PM answer (answerOf) to a worker dispatched in this ledger: id = the dispatch row whose thread is the call's threadId; [] when none. */
export function consultRows(p: HookEvent, answer: { thread: string; answers: string[]; resumed?: string }, ledgerRows: any[], ts: string = new Date().toISOString()): ConsultRow[] {
  const d = ledgerRows.filter((r) => r.t === "dispatch" && r.thread === answer.thread).at(-1);
  if (!d) return [];
  return [consultRow(p.sessionId, d.id, answer, ts)];
}

const consultRow = (session: any, id: any, answer: { thread?: string; answers: string[]; resumed?: string }, ts: string): ConsultRow => ({
  t: "consult",
  ts,
  session: session ?? null,
  id,
  ...(answer.thread ? { thread: answer.thread } : {}),
  answers: answer.answers,
  ...(answer.resumed ? { resumed: answer.resumed } : {}),
});

/** "review" when an answer starts with the review marker (a review worker's answer the PM relayed), else "pm". */
export const consultBy = (answers: string[]): "review" | "pm" => (answers.some((x) => x.trimStart().startsWith(REVIEW_MARK)) ? "review" : "pm");

const reportRow = (session: any, id: any, status: any, ts: string, extra: { reason?: string | undefined } = {}): ReportRow => ({ t: "report", ts, session: session ?? null, id, status, ...extra });

/** Why a new dispatch of `task` must not start: one line naming the task's running dispatch; "" = it may. */
function taskBusy(ledgerRows: any[], task: string | null): string {
  const d = task === null ? undefined : runningDispatches(ledgerRows).findLast((r) => r.task === task);
  if (!d) return "";
  return `Task: ${task} already has a running dispatch ${d.id} (${d.role ?? "implementer"}, started ${d.ts}); two workers would write one state note. Wait for its report or steer it; end it with task_cancel, TaskStop or worker_run stop, a lost worker with \`${nodeRun(TOOLS.docsStateMjs, `rec close {"${d.id}": "<reason>"}`)}\`; separate work takes its own Task: name.`;
}

/** worker.limit of the project at root (its path compared canonically), null = unset. One config read. */
export function workerLimit(root: string): number | null {
  const limits: Record<string, number> = effective(LIMIT_SKILL)["worker.limit"] ?? {};
  const key = canonPath(root);
  return Object.entries(limits).find(([path]) => canonPath(path) === key)?.[1] ?? null;
}

/** Why a new dispatch in the project at root must not start under worker.limit: the count, the running workers, what to do; "" = it may (header comment).
 *  dispatcher = the calling PM's session (null: unknown, still one PM). */
function limitBlock(root: string, ledgerRows: any[], dispatcher: string | null, now: number): string {
  const limit = workerLimit(root);
  if (limit === null) return "";
  const workers = runningDispatches(ledgerRows);
  const pms = new Set<string>([dispatcher ?? "", ...workers.flatMap((w) => (w.session ? [w.session as string] : [])), ...ledgerRows.flatMap((r) => (r.t === "msg" && r.session && now - Date.parse(r.ts) < PM_ACTIVE_MS ? [r.session as string] : []))]);
  const ids = [...pms];
  // An 8-character id that starts another id of the set is that session cut short (a msg row with no session env): one PM.
  const pmCount = ids.filter((s) => !(s.length === 8 && ids.some((t) => t !== s && t.startsWith(s)))).length;
  const count = pmCount + workers.length;
  if (count < limit) return "";
  const list = workers.map((d) => `- ${d.task ?? "(no Task)"} ${d.id}, started ${d.ts}`).join("\n");
  return `Project limit reached: worker.limit ${limit}, ${count} in use (${pmCount} PMs + ${workers.length} workers). Running workers:\n${list}\nWait for a worker's report. A worker listed here that already ended (check its status) is closed with \`${nodeRun(TOOLS.docsStateMjs, `rec close {"<id>": "<reason>"}`)}\`, then dispatch again. The limit changes only on the manager's word: \`${nodeRun(TOOLS.configMjs, `set "worker.limit.${canonPath(root)}" <n>`)}\`.`;
}

/** The `cancelled` report row of a task_cancel payload (header comment) when T3 accepted the cancel of a dispatch the ledger holds with no report yet; else []. Throws on a result without taskId / status. */
export function cancelRows(p: Pick<HookEvent, "tool" | "sessionId">, ledgerRows: any[], ts: string = new Date().toISOString()): ReportRow[] {
  const text = mcpText(p.tool?.response);
  if (typeof text !== "string") throw new Error("task_cancel result without text");
  const r = JSON.parse(text);
  if (typeof r.taskId !== "string" || typeof r.status !== "string") throw new Error("task_cancel result without taskId or status");
  const id = attemptOf(ledgerRows, r.taskId);
  if (r.status !== "cancel_requested" || !runningDispatches(ledgerRows).some((x) => x.id === id)) return []; // `failed`: the task had already ended, its relay is the report
  const rawReason = (p.tool?.input as { reason?: unknown } | undefined)?.reason;
  const reason = typeof rawReason === "string" ? rawReason.trim() || undefined : undefined;
  return [reportRow(p.sessionId, id, "cancelled", ts, { reason })];
}

/** Linked worktrees of the git common dir `common` whose admin entry was created in [sinceMs, untilMs] and whose path is not in `claimed`: [{path}] (header comment). */
export function newWorktrees(common: string, sinceMs: number, untilMs: number, claimed: Set<string>): { path: string }[] {
  let names: string[];
  try {
    names = readdirSync(`${common}/worktrees`);
  } catch {
    return [];
  }
  const out: { path: string }[] = [];
  for (const name of names.sort()) {
    const admin = `${common}/worktrees/${name}`;
    let born, raw;
    try {
      born = statSync(`${admin}/gitdir`).mtimeMs;
      raw = readFileSync(`${admin}/gitdir`, "utf8").trim();
    } catch {
      continue;
    }
    const wt = gitdirTarget(raw, admin)?.replace(/\/\.git$/, "");
    if (!wt || born < sinceMs || born > untilMs || claimed.has(wt)) continue;
    out.push({ path: wt });
  }
  return out;
}

/** The rows with the worktrees the call created added to its dispatch row (header comment), when the call asked for worktree isolation; else unchanged. */
export function withWorktrees(rows: any[], p: HookEvent, root: string, ledgerRows: any[], now: number = Date.now()): any[] {
  if ((p.tool?.input as any)?.isolation !== "worktree") return rows;
  const since = p.transcript?.toolUseTime(p.tool?.useId) ?? null;
  const common = codeCommonDir(root);
  if (since === null || common === null) return rows;
  const claimed = new Set(ledgerRows.flatMap((r) => (r.t === "dispatch" && Array.isArray(r.worktrees) ? r.worktrees.map((w: any) => w?.path) : [])));
  const found = newWorktrees(common, Math.floor(since), now, claimed);
  const add = { since: new Date(since).toISOString(), ...(found.length ? { worktrees: found } : {}) };
  return rows.map((r) => (r.t === "dispatch" ? { ...r, ...add } : r));
}

const key = (r: any): string => `${r.id} ${r.status}`;

/** Report rows for the completions (default: the transcript's) of a dispatched worker that the ledger does not hold yet; a CONSULT: relay is a question (no row); a resumed task's completion reports its attempt. */
export function stopRows(p: HookEvent, ledgerRows: any[], ts: string = new Date().toISOString(), completions: readonly Completion[] = p.transcript?.completions() ?? []): ReportRow[] {
  const seen = new Set(ledgerRows.filter((r) => r.t === "report").map(key)); // the ledger's reports, then the rows this call adds (two resumed tasks of one attempt: one row)
  const dispatched = new Set(ledgerRows.filter((r) => r.t === "dispatch").map((r) => r.id));
  const closed = closedByPm(ledgerRows);
  const out: any[] = [];
  for (const c of completions) {
    if (c.consult) continue;
    const row = { id: attemptOf(ledgerRows, c.id), status: c.status };
    if (!dispatched.has(row.id) || closed.has(row.id) || seen.has(key(row))) continue;
    seen.add(key(row));
    out.push(reportRow(p.sessionId, row.id, row.status, ts, billingReason(c.status, c.error)));
  }
  return out;
}

const LEGACY_TIMEOUT_MS = 7_000; // inside the hook's 10 s budget (lib/hook-handlers.ts) with room for node start + the ledger append; past it the reminder says the legacy nodes could not be read (hook error logged)
const CONTEXT_TIMEOUT_MS = 7_000; // run beside the migration reminder: the same PostToolUse budget

/** PM warnings for an invalid Task token, first Nodes id (must be an id'd section or request), or stale context ids (`doc#Section`, `path#Symbol` after the first);
 *  one bounded briefProblems call (state.ts). Never prevents the dispatch row. */
export async function briefWarnings(root: string | null, text: string, timeoutMs = CONTEXT_TIMEOUT_MS): Promise<string> {
  const out = [];
  const value = TASK_TEXT_LINE.exec(text)?.[1]?.trim();
  if (value && /\s/.test(value)) out.push("Task: must be one token; this dispatch row will have task null and routing cannot match it.");
  const rawNodes = NODES_LINE.exec(text)?.[1];
  const allNodes = rawNodes?.split(NODES_SEP).filter(Boolean) ?? [];
  const first = allNodes[0];
  if (rawNodes !== undefined && !first) out.push("Nodes: has no first item; this dispatch row will have no item to validate.");
  // No `#` id: intake can only expand whole docs/files/requests in file order, not the part this task reads.
  if (first && !allNodes.some((n) => n.includes("#"))) out.push(`Nodes names no \`path#Symbol\` or \`doc#Section\`: run \`${nodeRun(TOOLS.docsGraphMjs, `around ${first}`)}\` and add the part the worker will read.`);
  if (!first || !root) return out.join("\n");
  const ids = allNodes.slice(1).filter((n) => n.includes("#"));
  const r = await runInWorker<string[]>("lib/project-docs/state.ts", "briefProblems", [root, first, ids], timeoutMs);
  if (!r.ok) {
    out.push(`Nodes items could not be checked: ${r.failure === "timeout" ? `timed out after ${timeoutMs} ms` : r.error.split("\n", 1)[0]}.`);
    return out.join("\n");
  }
  for (const line of r.value) {
    if (line.startsWith("work ")) {
      const near = line.includes("; did you mean ") ? line.slice(line.indexOf("; did you mean ")) : "";
      out.push(`First Nodes item \`${first}\` does not resolve to an id'd section or request${near}; check \`${nodeRun(TOOLS.docsGraphMjs, `around ${first}`)}\`.`);
    } else {
      out.push(`Nodes context id does not resolve, fix the brief before the worker reads it: ${line}`);
    }
  }
  return out.join("\n");
}

/** Brief nodes whose doc is legacy -> reason (drift.ts legacyAmong, for the nodes' docs only); throws when the run fails or times out (the reminder then says so, never names every node). */
export async function legacyNodes(root: string, nodes: string[]): Promise<Record<string, string>> {
  if (!nodes.length) return {};
  const r = await runInWorker<Record<string, string>>("lib/project-docs/drift.ts", "legacyAmong", [root, nodes], LEGACY_TIMEOUT_MS);
  if (!r.ok) throw new Error(`docs_drift --legacy: ${r.error}`);
  return r.value;
}

/** PM reminder after a dispatch while the project runs an incremental docs migration (`migration: incremental`, L11); "" otherwise. Names only the brief's nodes
 *  `docs_drift --legacy` marks (never a code path, `req:<n>` or a migrated doc); the full list stays `docs_state.mjs show --filter migration`. */
export async function migrationReminder(root: string, rows: any[], legacy: (root: string, nodes: string[]) => Record<string, string> | Promise<Record<string, string>> = legacyNodes): Promise<string> {
  if (migrationMode(root) !== "incremental") return "";
  const nodes = rows.find((r) => r.t === "dispatch")?.nodes ?? [];
  let named = null; // null = the legacy run failed (one hookError)
  try {
    named = Object.keys(await legacy(root, nodes));
  } catch (e: any) {
    hookError("dispatch-log migration", e);
  }
  return (
    `Incremental docs migration is on (docs/${DOCS_TABLE.OPT_IN}): this task migrates the legacy docs it touches. ` +
    (named === null ? "Which of its nodes are legacy docs could not be read (hook error logged). " : named.length ? `Legacy among its nodes: ${named.join(", ")}. ` : "") +
    `If the brief does not name the legacy docs of the item and the docs it will edit, send them to the worker (\`${nodeRun(TOOLS.docsGraphMjs, "around <id>")}\` marks a legacy doc; \`${nodeRun(TOOLS.docsStateMjs, "show --filter migration")}\` lists all), ` +
    "with project-docs references/incremental-migration.md as the how."
  );
}

/** Record a headless worker event; returns hook notices as text. Later events use the launcher's current project. */
export async function record(event: string, obj: any, ts: string = new Date().toISOString()): Promise<string> {
  if (!["dispatch", "report", "cancel", "consult"].includes(event)) throw new Error(`unknown event ${event}`);
  if (typeof obj?.id !== "string" || !obj.id) throw new Error("event requires id");
  if (event === "dispatch" && !["codex", "antigravity", "claude-code"].includes(obj.provider)) throw new Error("invalid provider");
  if (event === "report" && !["completed", "failed"].includes(obj.status)) throw new Error("invalid report status");
  if (event === "consult" && !["pm", "review"].includes(obj.by)) throw new Error("invalid consult by");
  const cwd = obj.cwd ?? process.cwd();
  const root = projectRoot(cwd);
  const notes: string[] = [];
  const notice = (write: () => void) => {
    try {
      write();
    } catch (e: any) {
      notes.push(`routing row refused: ${e?.message ?? e}`);
    }
  };
  const effortKey = obj.provider === "codex" ? "reasoningEffort" : obj.provider === "antigravity" ? "thought_level" : "effort";
  const target = { model: obj.model, providerInstanceId: obj.provider, options: { [effortKey]: obj.effort }, ...(obj.acct === undefined ? {} : { acct: obj.acct }) };
  const dispatchEvent = { sessionId: obj.session ?? null, cwd, tool: { name: "delegate_task", kind: "dispatch-t3" as const, input: { task: obj.brief, target }, response: JSON.stringify({ taskId: obj.id, childThreadId: obj.thread }), useId: null } };
  const routeDispatch = () =>
    notice(() => {
      const input = routingInput(dispatchEvent, Date.parse(ts));
      if (input) recordDispatch(input, WAIT);
    });
  if (root === null || !stateOn(root)) {
    if (event === "dispatch") routeDispatch();
    return notes.join("\n\n");
  }
  const file = docsPaths(root).ledger;
  mkdirSync(dirname(file), { recursive: true });
  const lock = docsPaths(root).ledgerLock;
  const held = acquire(lock, LOCK_WAIT_MS);
  let ledger: any[],
    rows: any[] = [],
    dispatch: any;
  try {
    ledger = readLedger(file);
    dispatch = ledger.find((r) => r.t === "dispatch" && r.id === obj.id);
    if (event === "dispatch") {
      if (dispatch) throw new Error(`duplicate dispatch id ${obj.id}`);
      rows = postToolRows(dispatchEvent, ts);
      const busy = taskBusy(ledger, rows[0]!.task) || limitBlock(root, ledger, obj.session ?? null, Date.now()); // under the ledger lock: of two concurrent starts one is refused
      if (busy) throw new Error(busy);
      rows[0]!.tool = "headless";
      if (obj.worktree !== undefined) rows[0]!.worktrees = [{ path: obj.worktree }];
    } else {
      if (!dispatch) throw new Error(`unknown dispatch id ${obj.id}`);
      const ended = ledger.some((r) => r.t === "report" && r.id === obj.id);
      if (event === "report" && !ended) rows = [reportRow(obj.session, obj.id, obj.status, ts, billingReason(obj.status, obj.error))];
      if (event === "cancel") rows = cancelRows({ sessionId: obj.session ?? null, tool: { name: "task_cancel", kind: "cancel-t3" as const, input: undefined, response: JSON.stringify({ taskId: obj.id, status: "cancel_requested" }), useId: null } }, ledger, ts);
      if (event === "consult") rows = [consultRow(obj.session, obj.id, { thread: dispatch.thread, answers: [] }, ts)];
    }
    if (rows.length) appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  } finally {
    if (held) release(lock);
  }
  if (event === "dispatch") routeDispatch();
  const ids = rows.filter((r) => r.t === "report").map((r) => r.id);
  if (ids.length) notice(() => routingReports(ids, root));
  notes.push(...billingNotes(rows, ledger), ...(await reportCosts(file, lock, rows, ledger, null)));
  if (event === "cancel" && rows.length && dispatch.task) notice(() => routingAbandon(dispatch.task, cwd));
  if (event === "consult" && dispatch.task) notice(() => routingConsult(dispatch.task, cwd, obj.by));
  if (event === "dispatch") notes.push(await migrationReminder(root, rows));
  return notes.filter(Boolean).join("\n\n");
}

async function runMode(mode: string, call: HookCall): Promise<string> {
  if (!["stop", "prompt", "post-tool", "pre-tool"].includes(mode)) throw new Error(`unknown mode ${mode}`);
  const p = callEvent(call);
  const reported = mode === "prompt" ? promptCompletions(p.prompt?.text ?? "") : undefined;
  if (reported?.length === 0) return ""; // nearly every prompt: no transcript or ledger read
  if (role(p) !== PM || lookupCall(p)) return "";
  if (mode === "pre-tool") {
    if (p.tool?.kind !== "dispatch-native" && p.tool?.kind !== "dispatch-t3") return "";
    const root = projectRoot(p.cwd ?? process.cwd());
    if (root === null || !stateOn(root)) return "";
    const ledger = readLedger(docsPaths(root).ledger);
    const rows = [...ledger, ...stopRows(p, ledger)];
    const busy = taskBusy(rows, parseBrief(briefText(p)).task) || limitBlock(root, rows, p.sessionId, Date.now());
    return busy ? denyOutput(p, busy) : "";
  }
  if (mode === "post-tool" && (!p.tool?.kind || !POST_TOOL_KINDS.has(p.tool.kind))) return "";
  const notes: string[] = [],
    costs: string[] = []; // parts of the one output object of this run
  try {
    if (mode === "post-tool") {
      notes.push(
        routingSink(() => {
          const input = routingInput(p);
          if (input?.id) recordDispatch(input, WAIT);
        }),
      );
      notes.push(modelReminder(p));
      notes.push(roleKindReminder(p));
    }
    await ledgerWrite(mode, p, notes, costs, reported);
  } catch (e) {
    // logged; what was noted before it still goes out
    hookError(`dispatch-log ${mode}`, e);
  }
  const said = notes.filter(Boolean),
    text = (mode === "stop" && !said.length ? [] : [...said, ...costs]).join("\n\n");
  if (!text) return "";
  // Stop has no context output: a block is what the PM reads. It cannot repeat: every note at Stop follows a report row written in this run.
  if (mode === "stop") return blockOutput(p, sticky("dispatch-log", PM, text));
  return contextOutput({ platform: p.platform, event: mode === "prompt" ? "UserPromptSubmit" : "PostToolUse" }, sticky("dispatch-log", PM, text));
}

/** The ledger part of runMode: rows of the mode appended; a cancel's routing outcome (header comment); the migration reminder pushed to notes, the cost blocks to costs. */
async function ledgerWrite(mode: string, p: HookEvent, notes: string[], costs: string[], reported?: readonly Completion[]): Promise<void> {
  const root = projectRoot(p.cwd ?? process.cwd());
  if (root === null || !stateOn(root)) return;
  const file = docsPaths(root).ledger;
  const cancel = mode === "post-tool" && p.tool?.kind === "cancel-t3";
  const consult = mode === "post-tool" && isConsultTool(p.tool?.kind);
  const answer = consult ? answerOf(p) : null; // a PM answer to a worker's question; null: a send or read that answers none
  if (consult && !answer) return; // nothing to write: no ledger read
  const ledger = readLedger(file);
  let rows: any[] = mode === "stop" || mode === "prompt" ? stopRows(p, ledger, undefined, reported) : cancel ? cancelRows(p, ledger) : answer ? consultRows(p, answer, ledger) : withWorktrees(postToolRows(p), p, root, ledger);
  if (rows.length) {
    mkdirSync(dirname(file), { recursive: true });
    const lock = docsPaths(root).ledgerLock;
    const held = acquire(lock, LOCK_WAIT_MS); // not acquired in time: append anyway (a hook must never hang a session; the row can then race a ledger rewrite, rarer than losing the row)
    try {
      if (mode === "stop" || mode === "prompt") {
        const now = new Set(
          readLedger(file)
            .filter((r) => r.t === "report")
            .map(key),
        );
        rows = rows.filter((r) => !now.has(key(r)));
      } // the two events can overlap on one completion
      appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join("")); // one write: O_APPEND keeps concurrent rows whole
    } finally {
      if (held) release(lock);
    }
  }
  const reportIds = rows.filter((r) => r.t === "report").map((r) => r.id);
  if (reportIds.length) notes.push(routingSink(() => routingReports(reportIds, root)));
  notes.push(...billingNotes(rows, [...ledger, ...rows]));
  // ! rows first, reminder after: run first, a slow pass of it got the hook killed at its 10 s budget and the row was lost, silently (6 dispatches, 2026-12-08)
  if (cancel && rows.length) {
    const task = ledger.find((x) => x.t === "dispatch" && x.id === rows[0]!.id)?.task;
    if (task) notes.push(routingSink(() => routingAbandon(task, p.cwd ?? process.cwd())));
  } else if (answer && rows.length) {
    const task = ledger.find((x) => x.t === "dispatch" && x.id === rows[0]!.id)?.task;
    if (task) notes.push(routingSink(() => routingConsult(task, p.cwd ?? process.cwd(), consultBy(rows[0]!.answers))));
  } else if (mode === "post-tool" && !cancel && !answer) {
    const [migration, warning] = await Promise.all([migrationReminder(root, rows), briefWarnings(root, briefText(p))]);
    notes.push(migration, warning);
  }
  costs.push(...(await reportCosts(file, docsPaths(root).ledgerLock, rows, [...ledger, ...rows], p.transcript?.ref ?? null))); // last: the one step that reads a whole worker transcript
}

/** args[0] = pre-tool | post-tool | prompt | stop; a failure is one hook-errors.log row, never a failed hook. */
export async function main(call: HookCall): Promise<string> {
  try {
    return await runMode(call.args[0]!, call);
  } catch (e) {
    hookError(`dispatch-log ${call.args[0]}`, e);
    return "";
  }
}
