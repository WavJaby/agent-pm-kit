import {
  closedByPm
} from "./chunk-6AB4GHDM.mjs";
import {
  stopBudget
} from "./chunk-YAVM4K34.mjs";
import {
  costBlock,
  workerCost
} from "./chunk-3LZP5LTJ.mjs";
import {
  budgetId,
  callerProject,
  dispatchBudget,
  recordConsult,
  recordDispatch,
  recordOutcome,
  recordReports
} from "./chunk-GVQPPAUL.mjs";
import {
  readLedger,
  runningDispatches
} from "./chunk-GU7OSSWG.mjs";
import {
  budgetTargets
} from "./chunk-USEWJK33.mjs";
import {
  effective
} from "./chunk-K3GZTREI.mjs";
import {
  acquire,
  release,
  writeFileAtomic
} from "./chunk-ENPIDIIG.mjs";
import {
  runInWorker
} from "./chunk-GZP7XJ4N.mjs";
import {
  PM,
  blockOutput,
  callEvent,
  contextOutput,
  denyOutput,
  isBillingError,
  promptCompletions,
  role,
  sticky,
  t3Failure
} from "./chunk-ODCB5EOM.mjs";
import {
  KIND_LINE,
  NODES_LINE,
  NODES_SEP,
  ROLE_LINE,
  briefText,
  lookupCall,
  parseBrief
} from "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-4NKKRRMP.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  DOCS_TABLE,
  canonPath,
  codeCommonDir,
  docsPaths,
  gitdirTarget,
  migrationMode,
  nodeRun,
  pluginTools,
  projectRoot,
  stateOn
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/dispatch-log.ts
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
var LOCK_WAIT_MS = 2e3;
var TOOLS = pluginTools(PLUGIN_ROOT);
var ROUTE_LINE = /^Route:[ \t]*(.*?)[ \t\r]*$/m;
var TASK_TEXT_LINE = /^Task:[ \t]*(.*?)[ \t\r]*$/m;
var isConsultTool = (kind) => kind === "pending-t3" || kind === "send-t3";
var POST_TOOL_KINDS = /* @__PURE__ */ new Set(["dispatch-native", "dispatch-t3", "cancel-t3", "pending-t3", "send-t3"]);
var CONSULT_ANSWER = "CONSULT-ANSWER:";
var REVIEW_MARK = "[by review]";
var LIMIT_SKILL = "delegation-orchestrator";
var PM_ACTIVE_MS = 60 * 6e4;
function dispatchFields(text) {
  const { task, role: role2, nodes } = parseBrief(text);
  return { task, role: role2, nodes };
}
function parseRouting(text) {
  return { kind: KIND_LINE.exec(text)?.[1] ?? null, reason: ROUTE_LINE.exec(text)?.[1] ?? null };
}
function routingInput(p, ts = Date.now()) {
  const agent = p.tool?.kind === "dispatch-native";
  if (!agent && p.tool?.kind !== "dispatch-t3") return null;
  const input = p.tool?.input ?? {};
  const text = briefText(p);
  const { kind, reason } = parseRouting(text);
  if (!kind) return null;
  const target = agent ? {} : input.target ?? {};
  return {
    t: ts / 1e3,
    brief: text,
    kind,
    ...reason === null ? {} : { reason },
    session: p.sessionId ?? null,
    model: (agent ? input.model ?? p.tool?.response?.resolvedModel : target.model) ?? "?",
    provider: target.providerInstanceId ?? null,
    options: target.options ?? {},
    ...target.acct === void 0 ? {} : { acct: target.acct },
    cwd: p.cwd ?? process.cwd(),
    id: dispatchId(p) ?? void 0
  };
}
function dispatchId(p) {
  if (p.tool?.kind === "dispatch-native") {
    const response = p.tool.response;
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
function modelReminder(p) {
  const input = routingInput(p);
  const toolInput = p.tool?.input;
  if (!input || (p.tool?.kind === "dispatch-native" ? toolInput?.model : toolInput?.target?.model)) return "";
  const ran = input.model === "?" ? "" : ` It ran on ${input.model}.`;
  return `Every dispatch names the PICK line's model: this call names none, so the worker's model is not set from the pick. Name the PICK cell's model on every dispatch (\`${nodeRun(TOOLS.routeMjs, `rank ${input.kind}`)}\`).${ran}`;
}
function roleKindReminder(p) {
  const input = routingInput(p);
  if (!input) return "";
  const role2 = ROLE_LINE.exec(input.brief)?.[1];
  if (!role2) return "";
  const expected = { review: "reviewer", research: "researcher", "test": "tester", design: "designer", plan: "designer" }[input.kind] ?? "implementer";
  if (role2 === expected) return "";
  return `Role/Kind mismatch: Role: ${role2} does not fit Kind: ${input.kind}; use Role: ${expected}.`;
}
var WAIT = { waitMs: LOCK_WAIT_MS };
var routingAbandon = (task, cwd) => recordOutcome(task, "abandoned", callerProject(cwd), { ...WAIT, ifOpen: true });
var routingReports = (ids, cwd) => {
  if (ids.length) recordReports(ids, callerProject(cwd), WAIT);
};
var routingConsult = (task, cwd, by) => recordConsult(task, by, callerProject(cwd), { ...WAIT, ifOpen: true });
function routingSink(write) {
  try {
    write();
    return "";
  } catch (e) {
    hookError("dispatch-log routing", e);
    return `routing row refused: ${e?.message ?? e}`;
  }
}
var billingReason = (status, error) => status === "failed" && isBillingError(error) ? { reason: error } : {};
function billingNotes(rows, ledgerRows) {
  const out = [];
  for (const r of rows.filter((x) => x.t === "report" && x.status === "failed" && x.reason)) {
    const task = ledgerRows.findLast((x) => x.t === "dispatch" && x.id === r.id)?.task ?? r.id;
    const failed = `Worker ${task} failed on a billing error: "${r.reason}".`;
    const accounts = (args) => `\`${nodeRun(TOOLS.configMjs, `accounts ${args}`)}\``;
    let named = "<NAME>";
    try {
      const budget = dispatchBudget(r.id), target = budget === null ? void 0 : budgetTargets().find((t) => t.acct !== null && budgetId(t.acct) === budget);
      if (!target) {
        out.push(`${failed} Its account is not known, so no policy was changed. Tell the manager; stop the account with ${accounts('<NAME> --policy stop --until ""')}.`);
        continue;
      }
      named = `"${target.name}"`;
      if (stopBudget(target.acct, LOCK_WAIT_MS)) out.push(`${failed} Account ${target.name} (${target.acct}) is now on policy stop, with no end. Tell the manager. Undo once the plan is paid: ${accounts(`${named} --policy pace`)}.`);
    } catch (e) {
      hookError("dispatch-log billing", e);
      out.push(`${failed} Its account could not be stopped (${e?.message ?? e}). Tell the manager; stop it with ${accounts(`${named} --policy stop --until ""`)}.`);
    }
  }
  return out;
}
async function reportCosts(file, lock, rows, ledgerRows, pm) {
  const costs = /* @__PURE__ */ new Map(), out = [];
  for (const r of rows.filter((x) => x.t === "report")) {
    const d = ledgerRows.findLast((x) => x.t === "dispatch" && x.id === r.id);
    if (!d) continue;
    try {
      const cost = await workerCost(d, pm, dirname(dirname(dirname(file))));
      if (!cost) continue;
      costs.set(JSON.stringify(r), cost);
      out.push(costBlock(d.task ?? r.id, cost));
    } catch (e) {
      hookError("dispatch-log cost", e);
    }
  }
  if (!costs.size) return out;
  try {
    if (!acquire(lock, LOCK_WAIT_MS)) throw new Error("ledger lock busy: cost not stored");
    try {
      writeFileAtomic(
        file,
        readFileSync(file, "utf8").split("\n").map((l) => {
          const cost = costs.get(l);
          return cost ? JSON.stringify({ ...JSON.parse(l), cost }) : l;
        }).join("\n")
      );
    } finally {
      release(lock);
    }
  } catch (e) {
    hookError("dispatch-log cost", e);
  }
  return out;
}
function postToolRows(p, ts = (/* @__PURE__ */ new Date()).toISOString()) {
  const base = { ts, session: p.sessionId ?? null };
  const input = p.tool?.input ?? {};
  let dispatch;
  const rows = [];
  if (p.tool?.kind === "dispatch-native") {
    const r = p.tool.response;
    if (typeof r?.agentId !== "string") throw new Error("Agent result without agentId");
    dispatch = { tool: "Agent", id: r.agentId, ...dispatchFields(String(input.prompt ?? "")), model: r.resolvedModel, isolation: input.isolation };
    if (r.status === "completed") rows.push({ t: "report", id: r.agentId, status: "completed" });
  } else if (p.tool?.kind === "dispatch-t3") {
    const text = mcpText(p.tool?.response);
    if (typeof text !== "string") throw new Error("delegate_task result without text");
    const r = JSON.parse(text);
    if (typeof r.taskId !== "string") throw new Error("delegate_task result without taskId");
    dispatch = { tool: "delegate_task", id: r.taskId, thread: r.childThreadId, ...dispatchFields(String(input.task ?? "")), model: input.target?.model, isolation: input.isolation };
    if (input.mode === "wait" && r.workState === "result_available") rows.push({ t: "report", id: r.taskId, status: r.status, ...billingReason(r.status, t3Failure(String(r.summary ?? ""))) });
  } else {
    throw new Error(`unexpected tool ${p.tool?.name ?? void 0}`);
  }
  return [{ t: "dispatch", ...dispatch }, ...rows].map((r) => ({ ...base, ...r }));
}
function mcpText(r) {
  if (typeof r === "string") {
    const t = r.trim();
    if (t.startsWith("[") || t.startsWith("{")) {
      try {
        const parsed = JSON.parse(t);
        const inner = Array.isArray(parsed) ? parsed[0]?.text : parsed?.content?.[0]?.text;
        if (typeof inner === "string") return inner;
      } catch {
      }
    }
    return r;
  }
  return Array.isArray(r) ? r[0]?.text : r?.content?.[0]?.text;
}
var attemptOf = (ledgerRows, id) => ledgerRows.find((r) => r.t === "consult" && r.resumed === id)?.id ?? ledgerRows.findLast((r) => r.t === "dispatch" && r.thread === id)?.id ?? id;
function answerOf(p) {
  const input = p.tool?.input ?? {};
  if (typeof input.threadId !== "string") return null;
  if (p.tool?.kind === "pending-t3") {
    if (input.action !== "respond" || typeof input.answers !== "object" || input.answers === null) return null;
    return { thread: input.threadId, answers: Object.values(input.answers).map(String) };
  }
  if (p.tool?.kind !== "send-t3" || !String(input.message ?? "").startsWith(CONSULT_ANSWER)) return null;
  const answer = { thread: input.threadId, answers: [String(input.message).slice(CONSULT_ANSWER.length).trim()] };
  try {
    const text = mcpText(p.tool?.response);
    const r = typeof text === "string" ? JSON.parse(text) : null;
    if (typeof r?.taskId === "string") answer.resumed = r.taskId;
  } catch (e) {
    hookError("dispatch-log consult", e);
  }
  return answer;
}
function consultRows(p, answer, ledgerRows, ts = (/* @__PURE__ */ new Date()).toISOString()) {
  const d = ledgerRows.filter((r) => r.t === "dispatch" && r.thread === answer.thread).at(-1);
  if (!d) return [];
  return [consultRow(p.sessionId, d.id, answer, ts)];
}
var consultRow = (session, id, answer, ts) => ({
  t: "consult",
  ts,
  session: session ?? null,
  id,
  ...answer.thread ? { thread: answer.thread } : {},
  answers: answer.answers,
  ...answer.resumed ? { resumed: answer.resumed } : {}
});
var consultBy = (answers) => answers.some((x) => x.trimStart().startsWith(REVIEW_MARK)) ? "review" : "pm";
var reportRow = (session, id, status, ts, extra = {}) => ({ t: "report", ts, session: session ?? null, id, status, ...extra });
function taskBusy(ledgerRows, task) {
  const d = task === null ? void 0 : runningDispatches(ledgerRows).findLast((r) => r.task === task);
  if (!d) return "";
  return `Task: ${task} already has a running dispatch ${d.id} (${d.role ?? "implementer"}, started ${d.ts}); two workers would write one state note. Wait for its report or steer it; end it with task_cancel, TaskStop or worker_run stop, a lost worker with \`${nodeRun(TOOLS.docsStateMjs, `rec close {"${d.id}": "<reason>"}`)}\`; separate work takes its own Task: name.`;
}
function workerLimit(root) {
  const limits = effective(LIMIT_SKILL)["worker.limit"] ?? {};
  const key2 = canonPath(root);
  return Object.entries(limits).find(([path]) => canonPath(path) === key2)?.[1] ?? null;
}
function limitBlock(root, ledgerRows, dispatcher, now) {
  const limit = workerLimit(root);
  if (limit === null) return "";
  const workers = runningDispatches(ledgerRows);
  const pms = /* @__PURE__ */ new Set([dispatcher ?? "", ...workers.flatMap((w) => w.session ? [w.session] : []), ...ledgerRows.flatMap((r) => r.t === "msg" && r.session && now - Date.parse(r.ts) < PM_ACTIVE_MS ? [r.session] : [])]);
  const ids = [...pms];
  const pmCount = ids.filter((s) => !(s.length === 8 && ids.some((t) => t !== s && t.startsWith(s)))).length;
  const count = pmCount + workers.length;
  if (count < limit) return "";
  const list = workers.map((d) => `- ${d.task ?? "(no Task)"} ${d.id}, started ${d.ts}`).join("\n");
  return `Project limit reached: worker.limit ${limit}, ${count} in use (${pmCount} PMs + ${workers.length} workers). Running workers:
${list}
Wait for a worker's report. A worker listed here that already ended (check its status) is closed with \`${nodeRun(TOOLS.docsStateMjs, `rec close {"<id>": "<reason>"}`)}\`, then dispatch again. The limit changes only on the manager's word: \`${nodeRun(TOOLS.configMjs, `set "worker.limit.${canonPath(root)}" <n>`)}\`.`;
}
function cancelRows(p, ledgerRows, ts = (/* @__PURE__ */ new Date()).toISOString()) {
  const text = mcpText(p.tool?.response);
  if (typeof text !== "string") throw new Error("task_cancel result without text");
  const r = JSON.parse(text);
  if (typeof r.taskId !== "string" || typeof r.status !== "string") throw new Error("task_cancel result without taskId or status");
  const id = attemptOf(ledgerRows, r.taskId);
  if (r.status !== "cancel_requested" || !runningDispatches(ledgerRows).some((x) => x.id === id)) return [];
  const rawReason = p.tool?.input?.reason;
  const reason = typeof rawReason === "string" ? rawReason.trim() || void 0 : void 0;
  return [reportRow(p.sessionId, id, "cancelled", ts, { reason })];
}
function newWorktrees(common, sinceMs, untilMs, claimed) {
  let names;
  try {
    names = readdirSync(`${common}/worktrees`);
  } catch {
    return [];
  }
  const out = [];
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
function withWorktrees(rows, p, root, ledgerRows, now = Date.now()) {
  if (p.tool?.input?.isolation !== "worktree") return rows;
  const since = p.transcript?.toolUseTime(p.tool?.useId) ?? null;
  const common = codeCommonDir(root);
  if (since === null || common === null) return rows;
  const claimed = new Set(ledgerRows.flatMap((r) => r.t === "dispatch" && Array.isArray(r.worktrees) ? r.worktrees.map((w) => w?.path) : []));
  const found = newWorktrees(common, Math.floor(since), now, claimed);
  const add = { since: new Date(since).toISOString(), ...found.length ? { worktrees: found } : {} };
  return rows.map((r) => r.t === "dispatch" ? { ...r, ...add } : r);
}
var key = (r) => `${r.id} ${r.status}`;
function stopRows(p, ledgerRows, ts = (/* @__PURE__ */ new Date()).toISOString(), completions = p.transcript?.completions() ?? []) {
  const seen = new Set(ledgerRows.filter((r) => r.t === "report").map(key));
  const dispatched = new Set(ledgerRows.filter((r) => r.t === "dispatch").map((r) => r.id));
  const closed = closedByPm(ledgerRows);
  const out = [];
  for (const c of completions) {
    if (c.consult) continue;
    const row = { id: attemptOf(ledgerRows, c.id), status: c.status };
    if (!dispatched.has(row.id) || closed.has(row.id) || seen.has(key(row))) continue;
    seen.add(key(row));
    out.push(reportRow(p.sessionId, row.id, row.status, ts, billingReason(c.status, c.error)));
  }
  return out;
}
var LEGACY_TIMEOUT_MS = 7e3;
var CONTEXT_TIMEOUT_MS = 7e3;
async function briefWarnings(root, text, timeoutMs = CONTEXT_TIMEOUT_MS) {
  const out = [];
  const value = TASK_TEXT_LINE.exec(text)?.[1]?.trim();
  if (value && /\s/.test(value)) out.push("Task: must be one token; this dispatch row will have task null and routing cannot match it.");
  const rawNodes = NODES_LINE.exec(text)?.[1];
  const allNodes = rawNodes?.split(NODES_SEP).filter(Boolean) ?? [];
  const first = allNodes[0];
  if (rawNodes !== void 0 && !first) out.push("Nodes: has no first item; this dispatch row will have no item to validate.");
  if (first && !allNodes.some((n) => n.includes("#"))) out.push(`Nodes names no \`path#Symbol\` or \`doc#Section\`: run \`${nodeRun(TOOLS.docsGraphMjs, `around ${first}`)}\` and add the part the worker will read.`);
  if (!first || !root) return out.join("\n");
  const ids = allNodes.slice(1).filter((n) => n.includes("#"));
  const r = await runInWorker("lib/project-docs/state.ts", "briefProblems", [root, first, ids], timeoutMs);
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
async function legacyNodes(root, nodes) {
  if (!nodes.length) return {};
  const r = await runInWorker("lib/project-docs/drift.ts", "legacyAmong", [root, nodes], LEGACY_TIMEOUT_MS);
  if (!r.ok) throw new Error(`docs_drift --legacy: ${r.error}`);
  return r.value;
}
async function migrationReminder(root, rows, legacy = legacyNodes) {
  if (migrationMode(root) !== "incremental") return "";
  const nodes = rows.find((r) => r.t === "dispatch")?.nodes ?? [];
  let named = null;
  try {
    named = Object.keys(await legacy(root, nodes));
  } catch (e) {
    hookError("dispatch-log migration", e);
  }
  return `Incremental docs migration is on (docs/${DOCS_TABLE.OPT_IN}): this task migrates the legacy docs it touches. ` + (named === null ? "Which of its nodes are legacy docs could not be read (hook error logged). " : named.length ? `Legacy among its nodes: ${named.join(", ")}. ` : "") + `If the brief does not name the legacy docs of the item and the docs it will edit, send them to the worker (\`${nodeRun(TOOLS.docsGraphMjs, "around <id>")}\` marks a legacy doc; \`${nodeRun(TOOLS.docsStateMjs, "show --filter migration")}\` lists all), with project-docs references/incremental-migration.md as the how.`;
}
async function record(event, obj, ts = (/* @__PURE__ */ new Date()).toISOString()) {
  if (!["dispatch", "report", "cancel", "consult"].includes(event)) throw new Error(`unknown event ${event}`);
  if (typeof obj?.id !== "string" || !obj.id) throw new Error("event requires id");
  if (event === "dispatch" && !["codex", "antigravity", "claude-code"].includes(obj.provider)) throw new Error("invalid provider");
  if (event === "report" && !["completed", "failed"].includes(obj.status)) throw new Error("invalid report status");
  if (event === "consult" && !["pm", "review"].includes(obj.by)) throw new Error("invalid consult by");
  const cwd = obj.cwd ?? process.cwd();
  const root = projectRoot(cwd);
  const notes = [];
  const notice = (write) => {
    try {
      write();
    } catch (e) {
      notes.push(`routing row refused: ${e?.message ?? e}`);
    }
  };
  const effortKey = obj.provider === "codex" ? "reasoningEffort" : obj.provider === "antigravity" ? "thought_level" : "effort";
  const target = { model: obj.model, providerInstanceId: obj.provider, options: { [effortKey]: obj.effort }, ...obj.acct === void 0 ? {} : { acct: obj.acct } };
  const dispatchEvent = { sessionId: obj.session ?? null, cwd, tool: { name: "delegate_task", kind: "dispatch-t3", input: { task: obj.brief, target }, response: JSON.stringify({ taskId: obj.id, childThreadId: obj.thread }), useId: null } };
  const routeDispatch = () => notice(() => {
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
  let ledger, rows = [], dispatch;
  try {
    ledger = readLedger(file);
    dispatch = ledger.find((r) => r.t === "dispatch" && r.id === obj.id);
    if (event === "dispatch") {
      if (dispatch) throw new Error(`duplicate dispatch id ${obj.id}`);
      rows = postToolRows(dispatchEvent, ts);
      const busy = taskBusy(ledger, rows[0].task) || limitBlock(root, ledger, obj.session ?? null, Date.now());
      if (busy) throw new Error(busy);
      rows[0].tool = "headless";
      if (obj.worktree !== void 0) rows[0].worktrees = [{ path: obj.worktree }];
    } else {
      if (!dispatch) throw new Error(`unknown dispatch id ${obj.id}`);
      const ended = ledger.some((r) => r.t === "report" && r.id === obj.id);
      if (event === "report" && !ended) rows = [reportRow(obj.session, obj.id, obj.status, ts, billingReason(obj.status, obj.error))];
      if (event === "cancel") rows = cancelRows({ sessionId: obj.session ?? null, tool: { name: "task_cancel", kind: "cancel-t3", input: void 0, response: JSON.stringify({ taskId: obj.id, status: "cancel_requested" }), useId: null } }, ledger, ts);
      if (event === "consult") rows = [consultRow(obj.session, obj.id, { thread: dispatch.thread, answers: [] }, ts)];
    }
    if (rows.length) appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}
`).join(""));
  } finally {
    if (held) release(lock);
  }
  if (event === "dispatch") routeDispatch();
  const ids = rows.filter((r) => r.t === "report").map((r) => r.id);
  if (ids.length) notice(() => routingReports(ids, root));
  notes.push(...billingNotes(rows, ledger), ...await reportCosts(file, lock, rows, ledger, null));
  if (event === "cancel" && rows.length && dispatch.task) notice(() => routingAbandon(dispatch.task, cwd));
  if (event === "consult" && dispatch.task) notice(() => routingConsult(dispatch.task, cwd, obj.by));
  if (event === "dispatch") notes.push(await migrationReminder(root, rows));
  return notes.filter(Boolean).join("\n\n");
}
async function runMode(mode, call) {
  if (!["stop", "prompt", "post-tool", "pre-tool"].includes(mode)) throw new Error(`unknown mode ${mode}`);
  const p = callEvent(call);
  const reported = mode === "prompt" ? promptCompletions(p.prompt?.text ?? "") : void 0;
  if (reported?.length === 0) return "";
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
  const notes = [], costs = [];
  try {
    if (mode === "post-tool") {
      notes.push(
        routingSink(() => {
          const input = routingInput(p);
          if (input?.id) recordDispatch(input, WAIT);
        })
      );
      notes.push(modelReminder(p));
      notes.push(roleKindReminder(p));
    }
    await ledgerWrite(mode, p, notes, costs, reported);
  } catch (e) {
    hookError(`dispatch-log ${mode}`, e);
  }
  const said = notes.filter(Boolean), text = (mode === "stop" && !said.length ? [] : [...said, ...costs]).join("\n\n");
  if (!text) return "";
  if (mode === "stop") return blockOutput(p, sticky("dispatch-log", PM, text));
  return contextOutput({ platform: p.platform, event: mode === "prompt" ? "UserPromptSubmit" : "PostToolUse" }, sticky("dispatch-log", PM, text));
}
async function ledgerWrite(mode, p, notes, costs, reported) {
  const root = projectRoot(p.cwd ?? process.cwd());
  if (root === null || !stateOn(root)) return;
  const file = docsPaths(root).ledger;
  const cancel = mode === "post-tool" && p.tool?.kind === "cancel-t3";
  const consult = mode === "post-tool" && isConsultTool(p.tool?.kind);
  const answer = consult ? answerOf(p) : null;
  if (consult && !answer) return;
  const ledger = readLedger(file);
  let rows = mode === "stop" || mode === "prompt" ? stopRows(p, ledger, void 0, reported) : cancel ? cancelRows(p, ledger) : answer ? consultRows(p, answer, ledger) : withWorktrees(postToolRows(p), p, root, ledger);
  if (rows.length) {
    mkdirSync(dirname(file), { recursive: true });
    const lock = docsPaths(root).ledgerLock;
    const held = acquire(lock, LOCK_WAIT_MS);
    try {
      if (mode === "stop" || mode === "prompt") {
        const now = new Set(
          readLedger(file).filter((r) => r.t === "report").map(key)
        );
        rows = rows.filter((r) => !now.has(key(r)));
      }
      appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}
`).join(""));
    } finally {
      if (held) release(lock);
    }
  }
  const reportIds = rows.filter((r) => r.t === "report").map((r) => r.id);
  if (reportIds.length) notes.push(routingSink(() => routingReports(reportIds, root)));
  notes.push(...billingNotes(rows, [...ledger, ...rows]));
  if (cancel && rows.length) {
    const task = ledger.find((x) => x.t === "dispatch" && x.id === rows[0].id)?.task;
    if (task) notes.push(routingSink(() => routingAbandon(task, p.cwd ?? process.cwd())));
  } else if (answer && rows.length) {
    const task = ledger.find((x) => x.t === "dispatch" && x.id === rows[0].id)?.task;
    if (task) notes.push(routingSink(() => routingConsult(task, p.cwd ?? process.cwd(), consultBy(rows[0].answers))));
  } else if (mode === "post-tool" && !cancel && !answer) {
    const [migration, warning] = await Promise.all([migrationReminder(root, rows), briefWarnings(root, briefText(p))]);
    notes.push(migration, warning);
  }
  costs.push(...await reportCosts(file, docsPaths(root).ledgerLock, rows, [...ledger, ...rows], p.transcript?.ref ?? null));
}
async function main(call) {
  try {
    return await runMode(call.args[0], call);
  } catch (e) {
    hookError(`dispatch-log ${call.args[0]}`, e);
    return "";
  }
}

export {
  parseRouting,
  routingInput,
  modelReminder,
  roleKindReminder,
  postToolRows,
  answerOf,
  consultRows,
  consultBy,
  workerLimit,
  cancelRows,
  newWorktrees,
  withWorktrees,
  stopRows,
  briefWarnings,
  legacyNodes,
  migrationReminder,
  record,
  main
};
//# sourceMappingURL=chunk-PLA5IH5I.mjs.map
