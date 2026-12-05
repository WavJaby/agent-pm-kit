// SPDX-License-Identifier: MIT
// Worker dispatch and completion rows in the project ledger (docs/.agent/.ledger.jsonl, append-only JSONL), PM sessions only: workers write no state.
// post-tool (PostToolUse, matcher Agent|mcp__t3-code__delegate_task): `dispatch` row from the brief + the tool result; a task that completes inside the call (foreground Agent, delegate_task mode "wait" with a result) also gets its `report` row here: no notification or relay follows.
// stop (Stop): `report` rows for the completions the transcript received (sticky.completions), one per (id, status), only for ids the ledger holds a `dispatch` row of (earlier completions of the same transcript are not history to backfill); a row already in the ledger is not written again.
// Results: Agent tool_response = object; delegate_task tool_response = JSON string under T3 (P0b item 1b), a content-block array [{type:"text", text}] in the P0 echo server; the result carries no worktree path / branch in either runtime.
// Rows: dispatch {t, ts, session, tool, id, thread?, task, role, nodes, model?, isolation?}, report {t, ts, session, id, status}. id = Agent agentId | delegate_task taskId = the id a completion names.
// No docs/.agent in the project (or no project): silent no-op. A malformed payload or result is one hookError row; the hook always exits 0.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { hookError } from "../lib/hook-errors.mjs";
import { acquire, release } from "../lib/lockfile.mjs";
import { docsPaths, projectRoot } from "../lib/paths.mjs";
import { PM, completions, isDirectRun, readPayload, role } from "./sticky.mjs";

const LOCK_WAIT_MS = 2000; // a holder keeps the ledger lock for milliseconds; 2 s rides out a slow disk, then the hook gives up waiting
const ROLES =["implementer", "researcher", "designer", "reviewer", "tester"]; // the five worker roles (rules section Worker)
const ROLE_LINE = new RegExp(`^Role: (${ROLES.join("|")})[ \\t\\r]*$`, "m");
const TASK_LINE = /^Task:[ \t]*(.*)$/m;
export const NODES_LINE = /^Nodes:[ \t]*(.*)$/m; // = _project.NODES_LINE; tests/test_parity.py holds them equal

/** {task, role, nodes} of a brief; role absent -> implementer (rules section Worker), Task/Nodes absent -> null / []. */
export function parseBrief(text) {
  return {
    task: TASK_LINE.exec(text)?.[1].trim() || null,
    role: ROLE_LINE.exec(text)?.[1] ?? "implementer",
    nodes: NODES_LINE.exec(text)?.[1].split(/\s+/).filter(Boolean) ?? [],
  };
}

/** Ledger rows of one PostToolUse payload; throws on a result the tool should not return (the caller logs it). */
export function postToolRows(p, ts = new Date().toISOString()) {
  const base = { ts, session: p.session_id ?? null };
  const input = p.tool_input ?? {};
  let dispatch;
  const rows = [];
  if (p.tool_name === "Agent") {
    const r = p.tool_response;
    if (typeof r?.agentId !== "string") throw new Error("Agent result without agentId");
    dispatch = { tool: "Agent", id: r.agentId, ...parseBrief(String(input.prompt ?? "")), model: r.resolvedModel, isolation: input.isolation };
    if (r.status === "completed") rows.push({ t: "report", id: r.agentId, status: "completed" }); // foreground: no notification follows
  } else if (p.tool_name === "mcp__t3-code__delegate_task") {
    const text = typeof p.tool_response === "string" ? p.tool_response : p.tool_response?.[0]?.text;
    if (typeof text !== "string") throw new Error("delegate_task result without text");
    const r = JSON.parse(text);
    if (typeof r.taskId !== "string") throw new Error("delegate_task result without taskId");
    dispatch = { tool: "delegate_task", id: r.taskId, thread: r.childThreadId, ...parseBrief(String(input.task ?? "")), model: input.target?.model, isolation: input.isolation };
    if (input.mode === "wait" && r.workState === "result_available") rows.push({ t: "report", id: r.taskId, status: r.status }); // waited and finished (a timeout or a question ends the wait without a result: the relay reports it later); workState value seen for completed only
  } else {
    throw new Error(`unexpected tool ${p.tool_name}`);
  }
  return [{ t: "dispatch", ...dispatch }, ...rows].map((r) => ({ ...base, ...r })); // JSON.stringify drops the undefined optional fields
}

const key = (r) => `${r.id} ${r.status}`;

/** Report rows for the completions in the transcript of a dispatched worker that the ledger does not hold yet. */
export function stopRows(p, ledgerRows, ts = new Date().toISOString()) {
  const known = new Set(ledgerRows.filter((r) => r.t === "report").map(key));
  const dispatched = new Set(ledgerRows.filter((r) => r.t === "dispatch").map((r) => r.id));
  return completions(p.transcript_path).filter((c) => dispatched.has(c.id) && !known.has(key(c))).map((c) => ({ t: "report", ts, session: p.session_id ?? null, ...c }));
}

/** Rows of the ledger; a torn line is skipped. Absent file: none. */
export function readLedger(file) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
  const out = [];
  for (const l of text.split("\n")) {
    try { if (l) out.push(JSON.parse(l)); } catch { }
  }
  return out;
}

function main(mode) {
  if (mode !== "stop" && mode !== "post-tool") throw new Error(`unknown mode ${mode}`);
  const p = readPayload();
  if (role(p) !== PM) return;
  const root = projectRoot(p.cwd ?? process.cwd());
  if (root === null || !existsSync(docsPaths(root).privateDir)) return;
  const file = docsPaths(root).ledger;
  const rows = mode === "stop" ? stopRows(p, readLedger(file)) : postToolRows(p);
  if (!rows.length) return;
  mkdirSync(dirname(file), { recursive: true });
  const lock = docsPaths(root).ledgerLock;
  const held = acquire(lock, LOCK_WAIT_MS); // not acquired in time: append anyway (a hook must never hang a session; the row can then race a ledger rewrite, rarer than losing the row)
  try {
    appendFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join("")); // one write: O_APPEND keeps concurrent rows whole
  } finally {
    if (held) release(lock);
  }
}

if (isDirectRun(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (e) {
    hookError(`dispatch-log ${process.argv[2]}`, e);
  }
}
