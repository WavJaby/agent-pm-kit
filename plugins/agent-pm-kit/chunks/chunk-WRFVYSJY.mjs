import {
  DOCS_TABLE,
  codeCommonDir,
  docsPaths,
  gitdirTarget,
  migrationMode,
  projectRoot,
  stateOn
} from "./chunk-ALM65NRB.mjs";
import {
  acquire,
  release
} from "./chunk-D7VL3JIA.mjs";
import {
  KIND_LINE
} from "./chunk-5WKPJOB3.mjs";
import {
  runTool,
  runToolBounded
} from "./chunk-XC4BTBAJ.mjs";
import {
  PM,
  addContext,
  completions,
  readPayload,
  role,
  sticky
} from "./chunk-JOMZG6WX.mjs";
import {
  hookError
} from "./chunk-HBJN7XFI.mjs";

// plugins/agent-pm-kit/lib/dispatch-log.mjs
import { appendFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
var LOCK_WAIT_MS = 2e3;
var ROUTE_LOG = fileURLToPath(new URL("../skills/delegation-orchestrator/scripts/route_log.py", import.meta.url));
var ROUTE_TIMEOUT_MS = 6e4;
var ROLES = ["implementer", "researcher", "designer", "reviewer", "tester"];
var ROLE_LINE = new RegExp(`^Role: (${ROLES.join("|")})[ \\t\\r]*$`, "m");
var ROUTE_LINE = /^Route:[ \t]*(.*?)[ \t\r]*$/m;
var TASK_LINE = /^Task: (?!<)(\S+)[ \t\r]*$/m;
var TASK_TEXT_LINE = /^Task:[ \t]*(.*?)[ \t\r]*$/m;
var NODES_LINE = /^Nodes:[ \t]*(.*)$/m;
var NODES_SEP = /[\s,]+/;
var CONSULT_TOOLS = /* @__PURE__ */ new Set(["mcp__t3-code__t3_pending_request", "mcp__t3-code__t3_thread_send"]);
var CONSULT_ANSWER = "CONSULT-ANSWER:";
var REVIEW_MARK = "[by review]";
function parseBrief(text) {
  return {
    task: TASK_LINE.exec(text)?.[1] ?? null,
    role: ROLE_LINE.exec(text)?.[1] ?? "implementer",
    nodes: NODES_LINE.exec(text)?.[1].split(NODES_SEP).filter(Boolean) ?? []
  };
}
function parseRouting(text) {
  return { kind: KIND_LINE.exec(text)?.[1] ?? null, reason: ROUTE_LINE.exec(text)?.[1] ?? null };
}
function routingInput(p, ts = Date.now()) {
  const agent = p.tool_name === "Agent";
  if (!agent && p.tool_name !== "mcp__t3-code__delegate_task") return null;
  const input = p.tool_input ?? {};
  const text = String(agent ? input.prompt ?? "" : input.task ?? "");
  const { kind, reason } = parseRouting(text);
  if (!kind) return null;
  const target = agent ? {} : input.target ?? {};
  return {
    t: ts / 1e3,
    brief: text,
    kind,
    ...reason === null ? {} : { reason },
    session: p.session_id ?? null,
    model: (agent ? input.model ?? p.tool_response?.resolvedModel : target.model) ?? "?",
    provider: target.providerInstanceId ?? null,
    options: target.options ?? {},
    cwd: p.cwd ?? process.cwd(),
    id: dispatchId(p) ?? void 0
  };
}
function dispatchId(p) {
  if (p.tool_name === "Agent") return typeof p.tool_response?.agentId === "string" ? p.tool_response.agentId : null;
  if (p.tool_name !== "mcp__t3-code__delegate_task") return null;
  try {
    const text = mcpText(p.tool_response);
    const r = typeof text === "string" ? JSON.parse(text) : null;
    return typeof r?.taskId === "string" ? r.taskId : null;
  } catch {
    return null;
  }
}
function modelReminder(p) {
  const input = routingInput(p);
  if (!input || (p.tool_name === "Agent" ? p.tool_input?.model : p.tool_input?.target?.model)) return "";
  const ran = input.model === "?" ? "" : ` It ran on ${input.model}.`;
  return `Every dispatch names the PICK line's model: this call names none, so the worker's model is not set from the pick. Name the PICK cell's model on every dispatch (\`route.py rank ${input.kind}\`).${ran}`;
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
  const base = { ts, session: p.session_id ?? null };
  const input = p.tool_input ?? {};
  let dispatch;
  const rows = [];
  if (p.tool_name === "Agent") {
    const r = p.tool_response;
    if (typeof r?.agentId !== "string") throw new Error("Agent result without agentId");
    dispatch = { tool: "Agent", id: r.agentId, ...parseBrief(String(input.prompt ?? "")), model: r.resolvedModel, isolation: input.isolation };
    if (r.status === "completed") rows.push({ t: "report", id: r.agentId, status: "completed" });
  } else if (p.tool_name === "mcp__t3-code__delegate_task") {
    const text = mcpText(p.tool_response);
    if (typeof text !== "string") throw new Error("delegate_task result without text");
    const r = JSON.parse(text);
    if (typeof r.taskId !== "string") throw new Error("delegate_task result without taskId");
    dispatch = { tool: "delegate_task", id: r.taskId, thread: r.childThreadId, ...parseBrief(String(input.task ?? "")), model: input.target?.model, isolation: input.isolation };
    if (input.mode === "wait" && r.workState === "result_available") rows.push({ t: "report", id: r.taskId, status: r.status });
  } else {
    throw new Error(`unexpected tool ${p.tool_name}`);
  }
  return [{ t: "dispatch", ...dispatch }, ...rows].map((r) => ({ ...base, ...r }));
}
var mcpText = (r) => typeof r === "string" ? r : r?.[0]?.text;
var attemptOf = (ledgerRows, taskId) => ledgerRows.find((r) => r.t === "consult" && r.resumed === taskId)?.id ?? taskId;
function answerOf(p) {
  const input = p.tool_input ?? {};
  if (typeof input.threadId !== "string") return null;
  if (p.tool_name === "mcp__t3-code__t3_pending_request") {
    if (input.action !== "respond" || typeof input.answers !== "object" || input.answers === null) return null;
    return { thread: input.threadId, answers: Object.values(input.answers).map(String) };
  }
  if (p.tool_name !== "mcp__t3-code__t3_thread_send" || !String(input.message ?? "").startsWith(CONSULT_ANSWER)) return null;
  const answer = { thread: input.threadId, answers: [String(input.message).slice(CONSULT_ANSWER.length).trim()] };
  try {
    const text = mcpText(p.tool_response);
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
  return [{ t: "consult", ts, session: p.session_id ?? null, id: d.id, thread: answer.thread, answers: answer.answers, ...answer.resumed ? { resumed: answer.resumed } : {} }];
}
var consultBy = (answers) => answers.some((x) => x.trimStart().startsWith(REVIEW_MARK)) ? "review" : "pm";
function cancelRows(p, ledgerRows, ts = (/* @__PURE__ */ new Date()).toISOString()) {
  const text = mcpText(p.tool_response);
  if (typeof text !== "string") throw new Error("task_cancel result without text");
  const r = JSON.parse(text);
  if (typeof r.taskId !== "string" || typeof r.status !== "string") throw new Error("task_cancel result without taskId or status");
  const id = attemptOf(ledgerRows, r.taskId);
  const dispatched = ledgerRows.some((x) => x.t === "dispatch" && x.id === id);
  const reported = ledgerRows.some((x) => x.t === "report" && x.id === id);
  if (r.status !== "cancel_requested" || !dispatched || reported) return [];
  const reason = typeof p.tool_input?.reason === "string" && p.tool_input.reason.trim() ? p.tool_input.reason.trim() : void 0;
  return [{ t: "report", ts, session: p.session_id ?? null, id, status: "cancelled", reason }];
}
function toolUseTime(transcript, id) {
  let text;
  try {
    text = readFileSync(transcript, "utf8");
  } catch {
    return null;
  }
  for (const l of text.split("\n")) {
    if (!id || !l.includes(id) || !l.includes('"tool_use"')) continue;
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (o?.type === "assistant" && Array.isArray(o.message?.content) && o.message.content.some((b) => b?.type === "tool_use" && b.id === id)) return Date.parse(o.timestamp) || null;
  }
  return null;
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
  if (p.tool_input?.isolation !== "worktree") return rows;
  const since = toolUseTime(p.transcript_path, p.tool_use_id);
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
  for (const c of completions(p.transcript_path)) {
    if (c.consult) continue;
    const row = { id: attemptOf(ledgerRows, c.id), status: c.status };
    if (!dispatched.has(row.id) || seen.has(key(row))) continue;
    seen.add(key(row));
    out.push({ t: "report", ts, session: p.session_id ?? null, ...row });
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
      out.push(`First Nodes item \`${first}\` does not resolve to an id'd section or request${near}; check \`docs_graph.py around ${first}\`.`);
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
  return `Incremental docs migration is on (docs/${DOCS_TABLE.OPT_IN}): this task migrates the legacy docs it touches. ` + (named === null ? "Which of its nodes are legacy docs could not be read (hook error logged). " : named.length ? `Legacy among its nodes: ${named.join(", ")}. ` : "") + "If the brief does not name the legacy docs of the item and the docs it will edit, send them to the worker (`docs_graph.py around <id>` marks a legacy doc; `docs_state.py show --filter migration` lists all), with the playbook's Incremental section (setup references/handoff-retire.md) as the how.";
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
async function runMode(mode) {
  if (mode !== "stop" && mode !== "post-tool") throw new Error(`unknown mode ${mode}`);
  const p = readPayload();
  if (role(p) !== PM) return;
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
    if (text) addContext("PostToolUse", sticky("dispatch-log", PM, text));
  }
}
async function ledgerWrite(mode, p, notes) {
  const root = projectRoot(p.cwd ?? process.cwd());
  if (root === null || !stateOn(root)) return;
  const file = docsPaths(root).ledger;
  const cancel = mode === "post-tool" && p.tool_name === "mcp__t3-code__task_cancel";
  const answer = mode === "post-tool" && CONSULT_TOOLS.has(p.tool_name) ? answerOf(p) : null;
  if (mode === "post-tool" && CONSULT_TOOLS.has(p.tool_name) && !answer) return;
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
    const text = String(p.tool_name === "Agent" ? p.tool_input?.prompt ?? "" : p.tool_input?.task ?? "");
    const [migration, warning] = await Promise.all([migrationReminder(root, rows), briefWarnings(root, text)]);
    notes.push(migration, warning);
  }
}
async function main() {
  try {
    await runMode(process.argv[2]);
  } catch (e) {
    hookError(`dispatch-log ${process.argv[2]}`, e);
  }
}

export {
  readLedger,
  main
};
//# sourceMappingURL=chunk-WRFVYSJY.mjs.map
