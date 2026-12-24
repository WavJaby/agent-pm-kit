import {
  DOCS_TABLE,
  codeCommonDir,
  docsPaths,
  gitdirTarget,
  hookError,
  migrationMode,
  pluginTools,
  projectRoot,
  stateOn,
  uvRun
} from "./chunk-7VRE7NCW.mjs";
import {
  acquire,
  release
} from "./chunk-FABKJUBV.mjs";
import {
  runTool,
  runToolBounded
} from "./chunk-HV3TXR3Z.mjs";
import {
  KIND_LINE,
  NODES_LINE,
  NODES_SEP,
  PM,
  ROLE_LINE,
  addContext,
  deny,
  parseBrief,
  readHookEvent,
  role,
  sticky
} from "./chunk-I6JFOMWZ.mjs";

// plugins/agent-pm-kit/lib/dispatch-log.ts
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
var LOCK_WAIT_MS = 2e3;
var ROUTE_LOG = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/route_log.py", import.meta.url));
var TOOLS = pluginTools(resolve(dirname(ROUTE_LOG), "..", "..", ".."));
var ROUTE_TIMEOUT_MS = 6e4;
var ROUTE_LINE = /^Route:[ \t]*(.*?)[ \t\r]*$/m;
var TASK_TEXT_LINE = /^Task:[ \t]*(.*?)[ \t\r]*$/m;
var isConsultTool = (kind) => kind === "pending-t3" || kind === "send-t3";
var POST_TOOL_KINDS = /* @__PURE__ */ new Set(["dispatch-native", "dispatch-t3", "cancel-t3", "pending-t3", "send-t3"]);
var CONSULT_ANSWER = "CONSULT-ANSWER:";
var REVIEW_MARK = "[by review]";
function dispatchFields(text) {
  const { task, role: role2, nodes } = parseBrief(text);
  return { task, role: role2, nodes };
}
function parseRouting(text) {
  return { kind: KIND_LINE.exec(text)?.[1] ?? null, reason: ROUTE_LINE.exec(text)?.[1] ?? null };
}
function briefText(p) {
  const input = p.tool?.input;
  return String((p.tool?.kind === "dispatch-native" ? input?.prompt : input?.task) ?? "");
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
function lookupCall(p) {
  if (p.tool?.kind !== "dispatch-native") return false;
  const type = p.tool.input?.subagent_type;
  return !ROLE_LINE.test(briefText(p)) && !(typeof type === "string" && type.startsWith("agent-pm-kit:"));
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
  return `Every dispatch names the PICK line's model: this call names none, so the worker's model is not set from the pick. Name the PICK cell's model on every dispatch (\`${uvRun(TOOLS.routePy, `rank ${input.kind}`)}\`).${ran}`;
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
function routingRow(input) {
  const r = runTool(ROUTE_LOG, ["hook"], { input: JSON.stringify(input), encoding: "utf8", windowsHide: true, timeout: ROUTE_TIMEOUT_MS });
  if (r.error || r.status !== 0) throw new Error(`route_log hook: ${r.error?.message ?? ((r.stderr ?? "").trim() || `rc ${r.status}`)}`);
}
function routeLog(args, label) {
  const r = runTool(ROUTE_LOG, args, { encoding: "utf8", windowsHide: true, timeout: ROUTE_TIMEOUT_MS });
  if (r.error || r.status !== 0) throw new Error(`route_log ${label}: ${r.error?.message ?? ((r.stderr ?? "").trim() || `rc ${r.status}`)}`);
}
function routingAbandon(task, cwd) {
  routeLog(["outcome", task, "--outcome", "abandoned", "--if-open", "--project", cwd], "outcome");
}
function routingReports(ids, cwd) {
  if (ids.length) routeLog(["report", ...ids, "--project", cwd], "report");
}
function routingConsult(task, cwd, by) {
  routeLog(["consult", task, "--by", by, "--if-open", "--project", cwd], "consult");
}
function routingSink(write) {
  try {
    write();
    return "";
  } catch (e) {
    hookError("dispatch-log routing", e);
    return `routing row refused: ${e?.message ?? e}`;
  }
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
    if (input.mode === "wait" && r.workState === "result_available") rows.push({ t: "report", id: r.taskId, status: r.status });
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
var attemptOf = (ledgerRows, taskId) => ledgerRows.find((r) => r.t === "consult" && r.resumed === taskId)?.id ?? taskId;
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
var consultRow = (session, id, answer, ts) => ({ t: "consult", ts, session: session ?? null, id, ...answer.thread ? { thread: answer.thread } : {}, answers: answer.answers, ...answer.resumed ? { resumed: answer.resumed } : {} });
var consultBy = (answers) => answers.some((x) => x.trimStart().startsWith(REVIEW_MARK)) ? "review" : "pm";
var reportRow = (session, id, status, ts, extra = {}) => ({ t: "report", ts, session: session ?? null, id, status, ...extra });
function runningDispatches(ledgerRows) {
  const reported = new Set(ledgerRows.filter((r) => r.t === "report").map((r) => r.id));
  return ledgerRows.filter((r) => r.t === "dispatch" && !reported.has(r.id));
}
function taskBusy(ledgerRows, task) {
  const d = task === null ? void 0 : runningDispatches(ledgerRows).findLast((r) => r.task === task);
  if (!d) return "";
  return `Task: ${task} already has a running dispatch ${d.id} (${d.role ?? "implementer"}, started ${d.ts}); two workers would write one state note. Wait for its report or steer it; end it with task_cancel, TaskStop or worker_run stop, a lost worker with \`${uvRun(TOOLS.docsStatePy, `rec close {"${d.id}": "<reason>"}`)}\`; separate work takes its own Task: name.`;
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
function stopRows(p, ledgerRows, ts = (/* @__PURE__ */ new Date()).toISOString()) {
  const seen = new Set(ledgerRows.filter((r) => r.t === "report").map(key));
  const dispatched = new Set(ledgerRows.filter((r) => r.t === "dispatch").map((r) => r.id));
  const out = [];
  for (const c of p.transcript?.completions() ?? []) {
    if (c.consult) continue;
    const row = { id: attemptOf(ledgerRows, c.id), status: c.status };
    if (!dispatched.has(row.id) || seen.has(key(row))) continue;
    seen.add(key(row));
    out.push(reportRow(p.sessionId, row.id, row.status, ts));
  }
  return out;
}
var DRIFT = fileURLToPath(new URL("../skills/project-docs/tools/docs_drift.py", import.meta.url));
var LEGACY_TIMEOUT_MS = 7e3;
var STATE = fileURLToPath(new URL("../skills/project-docs/tools/docs_state.py", import.meta.url));
var CONTEXT_TIMEOUT_MS = 7e3;
async function briefWarnings(root, text) {
  const out = [];
  const value = TASK_TEXT_LINE.exec(text)?.[1]?.trim();
  if (value && /\s/.test(value)) out.push("Task: must be one token; this dispatch row will have task null and routing cannot match it.");
  const rawNodes = NODES_LINE.exec(text)?.[1];
  const allNodes = rawNodes?.split(NODES_SEP).filter(Boolean) ?? [];
  const first = allNodes[0];
  if (rawNodes !== void 0 && !first) out.push("Nodes: has no first item; this dispatch row will have no item to validate.");
  if (first && !allNodes.some((n) => n.includes("#"))) out.push(`Nodes names no \`path#Symbol\` or \`doc#Section\`: run \`${uvRun(TOOLS.docsGraphPy, `around ${first}`)}\` and add the part the worker will read.`);
  if (!first || !root) return out.join("\n");
  const ids = allNodes.slice(1).filter((n) => n.includes("#"));
  const r = await runToolBounded(STATE, ["context", "--work", first, ...ids], { cwd: root, timeoutMs: CONTEXT_TIMEOUT_MS });
  if (r.timedOut || r.status !== 0) {
    const why = r.timedOut ? `timed out after ${CONTEXT_TIMEOUT_MS} ms` : `${(r.stdout ?? "").trim()} ${(r.stderr ?? "").trim()}`.trim() || `rc ${r.status}`;
    out.push(`Nodes items could not be checked: ${why}.`);
    return out.join("\n");
  }
  for (const line of (r.stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith("work ")) {
      const near = line.includes("; did you mean ") ? line.slice(line.indexOf("; did you mean ")) : "";
      out.push(`First Nodes item \`${first}\` does not resolve to an id'd section or request${near}; check \`${uvRun(TOOLS.docsGraphPy, `around ${first}`)}\`.`);
    } else {
      out.push(`Nodes context id does not resolve, fix the brief before the worker reads it: ${line}`);
    }
  }
  return out.join("\n");
}
function legacyLines(text) {
  return Object.fromEntries(text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf(" ");
    return [l.slice(0, i), l.slice(i + 1)];
  }));
}
async function legacyNodes(root, nodes) {
  if (!nodes.length) return {};
  const r = await runToolBounded(DRIFT, ["--legacy", ...nodes], { cwd: root, timeoutMs: LEGACY_TIMEOUT_MS });
  if (r.timedOut || r.status !== 0) throw new Error(`docs_drift --legacy: ${r.timedOut ? `timed out after ${LEGACY_TIMEOUT_MS} ms` : (r.stderr ?? "").trim() || `rc ${r.status}`}`);
  return legacyLines(r.stdout);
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
  return `Incremental docs migration is on (docs/${DOCS_TABLE.OPT_IN}): this task migrates the legacy docs it touches. ` + (named === null ? "Which of its nodes are legacy docs could not be read (hook error logged). " : named.length ? `Legacy among its nodes: ${named.join(", ")}. ` : "") + `If the brief does not name the legacy docs of the item and the docs it will edit, send them to the worker (\`${uvRun(TOOLS.docsGraphPy, "around <id>")}\` marks a legacy doc; \`${uvRun(TOOLS.docsStatePy, "show --filter migration")}\` lists all), with the playbook's Incremental section (setup references/handoff-retire.md) as the how.`;
}
function readLedger(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const out = [];
  for (const l of text.split("\n")) {
    try {
      if (l) out.push(JSON.parse(l));
    } catch {
    }
  }
  return out;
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
    if (input) routingRow(input);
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
      const busy = taskBusy(ledger, rows[0].task);
      if (busy) throw new Error(busy);
      rows[0].tool = "headless";
      if (obj.worktree !== void 0) rows[0].worktrees = [{ path: obj.worktree }];
    } else {
      if (!dispatch) throw new Error(`unknown dispatch id ${obj.id}`);
      const ended = ledger.some((r) => r.t === "report" && r.id === obj.id);
      if (event === "report" && !ended) rows = [reportRow(obj.session, obj.id, obj.status, ts)];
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
  if (event === "cancel" && rows.length && dispatch.task) notice(() => routingAbandon(dispatch.task, cwd));
  if (event === "consult" && dispatch.task) notice(() => routingConsult(dispatch.task, cwd, obj.by));
  if (event === "dispatch") notes.push(await migrationReminder(root, rows));
  return notes.filter(Boolean).join("\n\n");
}
async function runMode(mode, platform) {
  if (mode !== "stop" && mode !== "post-tool" && mode !== "pre-tool") throw new Error(`unknown mode ${mode}`);
  const p = readHookEvent(platform);
  if (role(p) !== PM || lookupCall(p)) return;
  if (mode === "pre-tool") {
    if (p.tool?.kind !== "dispatch-native" && p.tool?.kind !== "dispatch-t3") return;
    const root = projectRoot(p.cwd ?? process.cwd());
    if (root === null || !stateOn(root)) return;
    const ledger = readLedger(docsPaths(root).ledger);
    const busy = taskBusy([...ledger, ...stopRows(p, ledger)], parseBrief(briefText(p)).task);
    if (busy) deny(p, busy);
    return;
  }
  if (mode === "post-tool" && (!p.tool?.kind || !POST_TOOL_KINDS.has(p.tool.kind))) return;
  const notes = [];
  try {
    if (mode === "post-tool") {
      notes.push(routingSink(() => {
        const input = routingInput(p);
        if (input?.id) routingRow(input);
      }));
      notes.push(modelReminder(p));
      notes.push(roleKindReminder(p));
    }
    await ledgerWrite(mode, p, notes);
  } finally {
    const text = notes.filter(Boolean).join("\n\n");
    if (text) addContext({ platform: p.platform, event: "PostToolUse" }, sticky("dispatch-log", PM, text));
  }
}
async function ledgerWrite(mode, p, notes) {
  const root = projectRoot(p.cwd ?? process.cwd());
  if (root === null || !stateOn(root)) return;
  const file = docsPaths(root).ledger;
  const cancel = mode === "post-tool" && p.tool?.kind === "cancel-t3";
  const consult = mode === "post-tool" && isConsultTool(p.tool?.kind);
  const answer = consult ? answerOf(p) : null;
  if (consult && !answer) return;
  const ledger = readLedger(file);
  const rows = mode === "stop" ? stopRows(p, ledger) : cancel ? cancelRows(p, ledger) : answer ? consultRows(p, answer, ledger) : withWorktrees(postToolRows(p), p, root, ledger);
  if (rows.length) {
    mkdirSync(dirname(file), { recursive: true });
    const lock = docsPaths(root).ledgerLock;
    const held = acquire(lock, LOCK_WAIT_MS);
    try {
      appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}
`).join(""));
    } finally {
      if (held) release(lock);
    }
  }
  const reportIds = rows.filter((r) => r.t === "report").map((r) => r.id);
  if (reportIds.length) notes.push(routingSink(() => routingReports(reportIds, root)));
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
}
async function main(platform) {
  try {
    await runMode(process.argv[2], platform);
  } catch (e) {
    hookError(`dispatch-log ${process.argv[2]}`, e);
  }
}

export {
  readLedger,
  record,
  main
};
//# sourceMappingURL=chunk-ZG5CVB4I.mjs.map
