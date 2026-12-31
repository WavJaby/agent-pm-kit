import {
  Refusal,
  readLedger,
  requireRoot,
  runningDispatches
} from "./chunk-GU7OSSWG.mjs";
import {
  FAMILIES,
  appendLocked,
  family,
  isObj,
  loadUsage,
  parseJson
} from "./chunk-6V7HAGVA.mjs";
import {
  isDict,
  readJson
} from "./chunk-5U2VHOV4.mjs";
import {
  LOCK_WAIT_MS
} from "./chunk-ENPIDIIG.mjs";
import {
  CODEX_ACCT,
  quotaGroup,
  readHookStdin
} from "./chunk-2TJH4FP6.mjs";
import {
  parseBrief
} from "./chunk-NZAMWIVQ.mjs";
import {
  docsPaths,
  projectKey,
  projectRoot,
  projectStateRoot,
  stateNotePath,
  stateNotesDir,
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/routing/log.ts
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var KINDS = ["mechanical", "bounded", "unknown", "design", "research", "review", "test", "plan"];
var HARNESSES = ["claude-code", "codex", "antigravity"];
var OUTCOMES = ["done", "fail", "abandoned"];
var CAUSES = ["model", "brief", "outside"];
var BY = ["pm", "review"];
var SURPLUS_BASES = ["wall", "prior", "no timed cell"];
var PICK_DISPATCH_WINDOW_S = 30 * 60;
var LEGACY = "?";
var logFile = (state = stateRoot()) => path.join(state, "routing", "log.jsonl");
var budgetId = (acct) => acct.replace(/\s+/g, "_");
var modelKey = (model) => family(model) ?? model;
var vendor = (key) => FAMILIES.includes(key) ? "claude" : key.split("-")[0];
var VENDOR_HARNESS = { claude: HARNESSES[0], gpt: HARNESSES[1], gemini: HARNESSES[2] };
var harnessOf = (key, fallback = HARNESSES[0]) => VENDOR_HARNESS[vendor(key)] ?? fallback;
var candStr = (c) => `${c.model} ${c.effort} ${c.harness} @${c.budget}`;
var projOf = (r) => r.project || LEGACY;
var show = (v) => JSON.stringify(v) ?? "undefined";
function one(name, v, allowed) {
  if (!allowed.includes(v)) throw new Refusal(`${name} ${show(v)}: want one of ${allowed.join(", ")}`);
  return v;
}
function plain(name, v) {
  if (typeof v !== "string" || !/^\S{1,200}$/.test(v) || /[\\/]|^[A-Za-z]:/.test(v)) throw new Refusal(`${name} ${show(v)}: want one plain token (no spaces, no path)`);
  return v;
}
function idOf(v) {
  if (typeof v !== "string" || !/^\S+$/.test(v)) throw new Refusal(`id ${show(v)}: want a non-empty token`);
  return v;
}
function finite(name, v) {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Refusal(`${name} ${show(v)}: want a finite number`);
  return v;
}
function projectField(v) {
  if (v == null) return {};
  if (typeof v !== "string" || !v || v.includes("\n") || v.length > 1e3) throw new Refusal(`project ${show(v)}: want a repo root path or null`);
  return { project: v };
}
var CAND = ["model", "effort", "harness", "budget"];
function candidate(given) {
  const m = typeof given === "string" ? /^(\S+)\s+(\S+)\s+(\S+)\s+@(\S+)$/.exec(given.trim()) : null;
  if (typeof given === "string" && !m) throw new Refusal(`candidate ${show(given)}: want 'model effort harness @budget'`);
  const c = m ? Object.fromEntries(CAND.map((k, i) => [k, m[i + 1]])) : given;
  if (!isObj(c) || Object.keys(c).length !== CAND.length || !CAND.every((k) => k in c)) throw new Refusal(`candidate ${show(given)}: want keys ${CAND.join(", ")}`);
  one("harness", c.harness, HARNESSES);
  return { model: plain("model", c.model), effort: plain("effort", c.effort), harness: c.harness, budget: plain("budget", c.budget) };
}
function dispatchRow(t, task, kind, cand, o = {}) {
  const c = candidate(cand), chain = (Array.isArray(o.chain) && o.chain.length ? o.chain : [c]).map(candidate);
  if (chain.length > 2) throw new Refusal(`chain of ${chain.length}: want 1 or 2 candidates (s, then t)`);
  if (!chain.some((x) => candStr(x) === candStr(c))) throw new Refusal("candidate is not in the chain");
  if (o.reason != null && (typeof o.reason !== "string" || /[\r\n]/.test(o.reason))) throw new Refusal("reason: want one line of text or null");
  return {
    v: 1,
    type: "dispatch",
    t: finite("t", t),
    task: plain("task", task),
    kind: one("kind", kind, KINDS),
    chain,
    candidate: c,
    session: o.session == null ? null : plain("session", o.session),
    ...o.src == null ? {} : { src: one("src", o.src, ["hook"]) },
    ...projectField(o.project),
    ...o.id == null ? {} : { id: idOf(o.id) },
    ...o.reason == null ? {} : { reason: o.reason },
    ...o.model_id == null ? {} : { model_id: plain("model_id", o.model_id) }
  };
}
function pickRow(t, kind, project, pick, P, room, surplus = null, fallback) {
  if (project == null) throw new Refusal("pick project: want a project root");
  const c = pick == null ? null : candidate(pick), p = P == null ? null : finite("P", P), r = room == null ? null : finite("room", room);
  if (p !== null && (p < 0 || p > 1)) throw new Refusal(`P ${p}: want 0..1 or null`);
  let s;
  if (surplus != null) {
    if (!isObj(surplus) || Object.keys(surplus).sort().join() !== "basis,n") throw new Refusal(`surplus ${show(surplus)}: want {basis, n} or null`);
    const basis = one("surplus.basis", surplus.basis, SURPLUS_BASES), n = surplus.n;
    if (!Number.isInteger(n) || n < (basis === "wall" ? 1 : 0)) throw new Refusal(`surplus.n ${show(n)}: want a non-negative int (>= 1 for wall)`);
    s = { basis, n };
  }
  if (fallback !== void 0 && typeof fallback !== "boolean") throw new Refusal(`fallback ${show(fallback)}: want a boolean`);
  if (c === null ? p !== null || r !== null || s : p === null) throw new Refusal("pick and P must be present together; room is optional when quota is unknown");
  return { v: 1, type: "pick", t: finite("t", t), kind: one("kind", kind, KINDS), project: projectField(project).project, pick: c, P: p, room: r, ...s ? { surplus: s } : {}, ...fallback === true ? { fallback: true } : {} };
}
function outcomeRow(t, task, cand, outcome, { project, cause } = {}) {
  const o = one("outcome", outcome, OUTCOMES);
  if (o === "fail" && cause == null) throw new Refusal(`fail requires --cause ${CAUSES.join("|")}`);
  if (o !== "fail" && cause != null) throw new Refusal("--cause is only valid with fail");
  return { v: 1, type: "outcome", t: finite("t", t), task: plain("task", task), candidate: candidate(cand), outcome: o, ...o === "done" ? { first: true } : {}, ...o === "fail" ? { cause: one("cause", cause, CAUSES) } : {}, ...projectField(project) };
}
var consultRow = (t, task, cand, by, project) => ({ v: 1, type: "consult", t: finite("t", t), task: plain("task", task), candidate: candidate(cand), by: one("by", by, BY), ...projectField(project) });
var reportRow = (t, task, cand, id, project) => ({ v: 1, type: "report", t: finite("t", t), task: plain("task", task), candidate: candidate(cand), id: idOf(id), ...projectField(project) });
function checkRow(r) {
  if (!isObj(r) || r.v !== 1) throw new Refusal("not a v1 routing row");
  if (r.type === "pick") return pickRow(r.t, r.kind, r.project, r.pick, r.P, r.room, r.surplus, r.fallback);
  if (r.type === "dispatch") {
    if (!Array.isArray(r.chain)) throw new Refusal("dispatch without a chain");
    return dispatchRow(r.t, r.task, r.kind, r.candidate, r);
  }
  if (r.type === "consult") return consultRow(r.t, r.task, r.candidate, r.by, r.project);
  if (r.type === "report") return reportRow(r.t, r.task, r.candidate, r.id, r.project);
  if (r.type !== "outcome") throw new Refusal("not a v1 routing row");
  if (r.outcome !== "fail" && "cause" in r) throw new Refusal("cause is only valid with fail");
  if ("first" in r && (r.outcome !== "done" || r.first !== true)) throw new Refusal("first is only valid with done, as true");
  const { first, ...row } = outcomeRow(r.t, r.task, r.candidate, r.outcome, { project: r.project, cause: "cause" in r ? r.cause : r.outcome === "fail" ? "model" : null });
  return "first" in r ? { ...row, first } : row;
}
function readLog(file = logFile()) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { rows: [], bad: 0 };
    throw e;
  }
  const rows = [];
  let bad = 0;
  for (const line of text.replace(/^\uFEFF/, "").split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(checkRow(parseJson(line)));
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      bad++;
    }
  }
  return { rows: rows.sort((a, b) => a.t - b.t), bad };
}
var readRows = (file) => readLog(file).rows;
function append(rows, state = stateRoot(), waitMs = LOCK_WAIT_MS) {
  appendLocked(logFile(state), rows, waitMs);
}
function attempts(rows) {
  const key = (r) => JSON.stringify([projOf(r), r.task, candStr(r.candidate)]);
  const reports = /* @__PURE__ */ new Map(), out = [], live = /* @__PURE__ */ new Map();
  for (const r of rows)
    if (r.type === "report") {
      const k = `${key(r)} ${r.id}`;
      if (!reports.has(k)) reports.set(k, r.t);
    }
  const blank = (r) => ({ project: projOf(r), task: r.task, kind: null, candidate: r.candidate, model_id: null, t_open: r.t, t_close: null, outcome: null, cause: null, first: null, dispatch: null, n: 0, consults: 0, wall: 0 });
  for (const r of rows) {
    if (r.type === "pick" || r.type === "report") continue;
    const k = key(r);
    let a = live.get(k);
    if (r.type === "consult") {
      if (a) a.consults++;
      continue;
    }
    if (!a) out.push(a = { ...blank(r), ...r.type === "dispatch" ? { kind: r.kind, model_id: r.model_id ?? null, dispatch: r } : {} });
    if (r.type === "dispatch") {
      live.set(k, a);
      a.n++;
      const id = `${k} ${r.id}`, reported = r.id === void 0 ? void 0 : reports.get(id);
      if (reported !== void 0) {
        a.wall += reported - r.t;
        reports.delete(id);
      }
    } else {
      live.delete(k);
      Object.assign(a, { t_close: r.t, outcome: r.outcome, cause: r.cause ?? null, first: r.first ?? null });
    }
  }
  return out;
}
function version({ candidate: { model }, model_id }) {
  const m = FAMILIES.includes(model) ? new RegExp(`\\b${model}-(\\d{1,2}(?:-\\d{1,2})*)(?!\\d)`).exec(model_id ?? "") : null;
  return m ? m[1].split("-").map(Number) : null;
}
function newer(a, b) {
  const i = a.findIndex((x, k) => x !== b[k]);
  return i >= 0 && (b[i] === void 0 || a[i] > b[i]);
}
function versions(rows) {
  const sent = rows.filter((r) => r.type === "dispatch"), at = /* @__PURE__ */ new Map(), latest = /* @__PURE__ */ new Map();
  for (const seq of [sent, [...sent].reverse()]) {
    const last = /* @__PURE__ */ new Map();
    for (const r of seq) {
      const v = at.get(r) ?? version(r) ?? last.get(r.candidate.model) ?? null;
      at.set(r, v);
      last.set(r.candidate.model, v);
      if (v && newer(v, latest.get(r.candidate.model) ?? [])) latest.set(r.candidate.model, v);
    }
  }
  return { at, latest };
}
var currentVersions = (rows) => versions(rows).latest;
function currentAttempts(rows) {
  const { at, latest } = versions(rows);
  return attempts(rows).filter((a) => String((a.dispatch && at.get(a.dispatch)) ?? "") === String(latest.get(a.candidate.model) ?? ""));
}
var openAttempts = (rows, project = null) => attempts(rows).filter((a) => a.outcome === null && (project === null || a.project === project));
var pickForDispatch = (rows, d) => (d.project == null ? void 0 : rows.findLast((r) => r.type === "pick" && r.project === d.project && r.kind === d.kind && d.t >= r.t && d.t - r.t <= PICK_DISPATCH_WINDOW_S)) ?? null;
var refusal = (where) => new Refusal(`${where}: not in a git repo; pass --project <repo dir> (or '?' for rows without a project)`);
function projectOf(dir) {
  if (projectRoot(dir) === null) return null;
  let root;
  try {
    root = requireRoot(dir);
  } catch (e) {
    if (e instanceof Refusal) throw refusal(dir);
    throw e;
  }
  return projectStateRoot(root).split(path.sep).join("/");
}
function callerProject(arg) {
  if (arg === LEGACY) return LEGACY;
  const where = arg || process.cwd(), p = projectOf(where);
  if (p === null) throw refusal(where);
  return p;
}
var field = (project) => project === LEGACY ? null : project;
var PROVIDERS = [
  ["claudeAgent", "claude-code", "effort"],
  ["claude-code", "claude-code", "effort"],
  ["codex", "codex", "reasoningEffort"],
  ["antigravity", "antigravity", "thought_level"]
];
function budgetOf(harness, model, provider, session, acct, state) {
  if (harness === "antigravity") return budgetId(quotaGroup(model));
  if (harness === "codex") return CODEX_ACCT;
  if (typeof acct === "string") return budgetId(acct);
  let found;
  if (provider != null) found = Object.entries(readJson(path.join(state, "accounts.json"))?.accounts ?? {}).findLast(([, v]) => isDict(v) && v.t3_provider === provider)?.[0];
  else if (session != null) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(state, "session-acct.jsonl"), "utf8");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    found = text.split("\n").map(parseJson).findLast((r) => isObj(r) && r.session_id === session && typeof r.acct === "string")?.acct;
  }
  return found === void 0 ? LEGACY : budgetId(found);
}
function hookRow(d, state = stateRoot()) {
  const brief = parseBrief(typeof d.brief === "string" ? d.brief : ""), given = d.provider ?? null;
  const hit = given === null ? ["", "claude-code", null] : PROVIDERS.find(([prefix]) => typeof given === "string" && given.startsWith(prefix));
  if (!hit) throw new Refusal(`providerInstanceId ${show(given)} has no routing harness (PROVIDERS)`);
  if (d.id === null) throw new Refusal("hook input: id must be a non-empty token");
  const [, harness, effortId] = hit, model = String(d.model || "?");
  const cand = { model: modelKey(model), effort: effortId && isObj(d.options) && d.options[effortId] || brief.effort || "?", harness, budget: budgetOf(harness, model, given, d.session, d.acct, state) };
  return dispatchRow(d.t, brief.task, d.kind, cand, { session: d.session, src: "hook", project: typeof d.cwd === "string" ? projectOf(d.cwd) : null, id: d.id, reason: d.reason, model_id: /\d/.test(model) ? model : null });
}
var dispatchCandidate = (id, state = stateRoot()) => readRows(logFile(state)).findLast((r) => r.type === "dispatch" && r.id === id)?.candidate ?? null;
function dispatchBudget(id, state = stateRoot()) {
  const budget = dispatchCandidate(id, state)?.budget;
  return budget === void 0 || budget === LEGACY ? null : budget;
}
function liveTasks(project, rows) {
  const ledger = project === LEGACY ? [] : readLedger(docsPaths(project).ledger);
  return /* @__PURE__ */ new Set([...openAttempts(rows, project).map((a) => a.task), ...runningDispatches(ledger).map((r) => r.task)]);
}
var lastOutcome = (project, task, rows) => rows.findLast((r) => r.type === "outcome" && r.task === task && projOf(r) === project)?.outcome ?? null;
function dropNotes(project, tasks, state) {
  if (project === LEGACY) return;
  const rows = readRows(logFile(state)), live = liveTasks(project, rows);
  for (const task of [...new Set(tasks)].sort()) {
    if (live.has(task) || !["done", "abandoned"].includes(lastOutcome(project, task, rows) ?? "")) continue;
    let note;
    try {
      note = stateNotePath(project, task, state);
    } catch {
      continue;
    }
    try {
      fs.rmSync(note, { force: true });
    } catch (e) {
      process.stderr.write(`state note of ${task} not deleted: ${e.message}
`);
    }
  }
}
function leftoverNotes(project, state = stateRoot()) {
  let names;
  try {
    names = fs.readdirSync(path.join(stateNotesDir(state), projectKey(project)));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const rows = readRows(logFile(state)), live = liveTasks(project, rows);
  return names.filter((n) => n.endsWith(".md")).map((n) => n.slice(0, -3)).sort().filter((t) => !live.has(t)).map((task) => ({ task, outcome: lastOutcome(project, task, rows) }));
}
var now = () => Date.now() / 1e3;
var recordDispatch = (input, { state = stateRoot(), waitMs } = {}) => append([hookRow(input, state)], state, waitMs);
function recordReports(ids, project, { state = stateRoot(), waitMs } = {}) {
  const rows = readRows(logFile(state)), out = [], tasks = [], t = now();
  for (const id of new Set(ids.map(idOf))) {
    const mine = rows.filter((r) => (r.type === "dispatch" || r.type === "report") && r.id === id && projOf(r) === project), d = mine.find((r) => r.type === "dispatch");
    if (!d) continue;
    if (mine.some((r) => r.task !== d.task || candStr(r.candidate) !== candStr(d.candidate))) throw new Refusal(`id ${show(id)} names more than one routing attempt in project ${project}`);
    tasks.push(d.task);
    if (!mine.some((r) => r.type === "report")) out.push(reportRow(t, d.task, d.candidate, id, field(project)));
  }
  if (out.length) append(out, state, waitMs);
  dropNotes(project, tasks, state);
}
function named(task, project, { candidate: given, ifOpen, state = stateRoot() }) {
  if (given !== void 0) return given;
  const mine = openAttempts(readRows(logFile(state)), project).filter((a) => a.task === task);
  if (!mine.length && ifOpen) return null;
  if (mine.length !== 1) throw new Refusal(`${mine.length} open attempts for ${task} in project ${project}: pass --candidate (audit lists them)`);
  return mine[0].candidate;
}
function recordOutcome(task, outcome, project, o = {}) {
  const cand = named(task, project, o), state = o.state ?? stateRoot();
  if (cand === null) return null;
  const row = outcomeRow(now(), task, cand, outcome, { project: field(project), cause: o.cause });
  append([row], state, o.waitMs);
  dropNotes(project, [task], state);
  return row;
}
function recordConsult(task, by, project, o = {}) {
  const cand = named(task, project, o);
  if (cand === null) return null;
  const row = consultRow(now(), task, cand, by, field(project));
  append([row], o.state, o.waitMs);
  return row;
}
var HELP = `usage: route_log [--state DIR] hook | report ID... | outcome TASK --outcome done|fail|abandoned | consult TASK | show | audit

Routing log: dispatch, report, outcome and consult rows, attempts, and the open-attempt audit.
  hook      append the dispatch row of one hook input (a JSON object on stdin, UTF-8)
  report    append report rows for dispatched worker ids; no matching dispatch: nothing
  outcome   append an outcome: done = first-time pass; fail = not one (--cause model|brief|outside required); abandoned = replaced or lost
  consult   count a PM answer to a worker's question in an open attempt: [--by pm|review]
  show      list attempts: [--task TASK]
  audit     the project's open attempts with their worker's last activity: [--all] every project
  --candidate 'model effort harness @budget'  the attempt (outcome, consult; default: the task's only open one)
  --if-open     outcome, consult: no open attempt for the task: write nothing, exit 0
  --project DIR report, outcome, consult, audit: the project (default: the working directory's); '?' = rows without one
  --state DIR   state root (default ~/.agent-pm-kit)
Reads: <state>/routing/log.jsonl; report, outcome also the project's ledger; hook also <state>/accounts.json, <state>/session-acct.jsonl; audit also the Claude transcripts
Writes: <state>/routing/log.jsonl; report, outcome delete <state>/state-notes/<project key>/<task>.md of a task that ended; audit the parses in <state>/cache/quota-report/v3
Default: mutating
`;
var TEXT = { type: "string" };
var FLAG = { type: "boolean" };
var say = (line) => {
  process.stdout.write(`${line}
`);
};
function when(t) {
  const d = new Date(t * 1e3), two = (n) => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
var badLines = (bad) => {
  if (bad) process.stderr.write(`${bad} line(s) not a v1 routing row, skipped
`);
};
var listed = (a) => `${a.task.padEnd(26)} ${(a.kind ?? "-").padEnd(10)}`;
function hook(o) {
  let d;
  try {
    d = JSON.parse(readHookStdin(true));
  } catch (e) {
    throw new Refusal(`hook input: not JSON (${e.message})`);
  }
  if (!isObj(d)) throw new Refusal("hook input: want one JSON object");
  recordDispatch(d, o);
}
function showAttempts(o) {
  const { rows, bad } = readLog(logFile(o.state)), got = attempts(rows).filter((a) => o.task === void 0 || a.task === o.task);
  for (const a of got) {
    const p = a.dispatch && pickForDispatch(rows, a.dispatch), picked = !p ? "" : !p.pick ? "  pick none" : `  pick ${candStr(p.pick)} P ${p.P.toFixed(2)} room ${p.room === null ? "-" : p.room.toFixed(2)}`;
    const end = a.outcome === "fail" ? `fail/${a.cause}` : a.outcome === "done" ? `done/${a.first ? "first" : "old"}` : a.outcome ?? "open";
    say(`${listed(a)} ${when(a.t_open)}  ${end.padEnd(12)} n ${a.n}  ${candStr(a.candidate)}${picked}`);
  }
  if (!got.length) say("no attempts");
  badLines(bad);
}
async function audit(o) {
  const project = o.all ? null : callerProject(o.project), { rows, bad } = readLog(logFile(o.state)), open = openAttempts(rows, project), where = project === null ? "all projects" : `project ${project}`;
  if (!open.length) say(`no open attempts (${where})`);
  else {
    say(`${open.length} open attempt(s), ${where}; clear one: outcome TASK --outcome abandoned (add --candidate when the task has several; --project for another project's)`);
    const { recs, sessions } = await loadUsage(Math.min(...open.map((a) => a.t_open))), last = /* @__PURE__ */ new Map();
    for (const r of recs) {
      const task = sessions.get(r.path)?.task;
      if (task) last.set(task, Math.max(r.t, last.get(task) ?? r.t));
    }
    for (const a of open) {
      const t = last.get(a.task) ?? -Infinity;
      say(`${listed(a)} dispatched ${when(a.t_open)}  worker last active ${t >= a.t_open ? when(t) : "-"}  ${candStr(a.candidate)}${project === null ? `  ${a.project}` : ""}`);
    }
  }
  badLines(bad);
}
var NAMED = { candidate: TEXT, "if-open": FLAG, project: TEXT };
var COMMANDS = {
  hook: { options: {}, words: [0, 0], run: (_, o) => hook(o) },
  report: { options: { project: TEXT }, words: [1, Infinity], run: (ids, o) => recordReports(ids, callerProject(o.project), o) },
  outcome: {
    options: { ...NAMED, outcome: TEXT, cause: TEXT },
    words: [1, 1],
    run: ([task], o) => {
      const r = recordOutcome(task, one("--outcome", o.outcome, OUTCOMES), callerProject(o.project), { ...o, ifOpen: o["if-open"] });
      if (r) say(`outcome ${r.task} ${r.outcome}${r.cause ? ` cause ${r.cause}` : r.first ? " first" : ""} ${candStr(r.candidate)}`);
    }
  },
  consult: {
    options: { ...NAMED, by: TEXT },
    words: [1, 1],
    run: ([task], o) => {
      const r = recordConsult(task, o.by ?? "pm", callerProject(o.project), { ...o, ifOpen: o["if-open"] });
      if (r) say(`consult ${r.task} ${r.by} ${candStr(r.candidate)}`);
    }
  },
  show: { options: { task: TEXT }, words: [0, 0], run: (_, o) => showAttempts(o) },
  audit: { options: { project: TEXT, all: FLAG }, words: [0, 0], run: (_, o) => audit(o) }
};
async function main(argv) {
  const known = Object.assign({}, ...Object.values(COMMANDS).map((c) => c.options));
  try {
    const {
      positionals: [cmd, ...words],
      values
    } = parseArgs({ args: [...argv], options: { ...known, state: TEXT, help: { ...FLAG, short: "h" } }, allowPositionals: true });
    if (values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const c = cmd !== void 0 && Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : null;
    if (!c) throw new Refusal(cmd === void 0 ? "a command is required" : `invalid command ${show(cmd)}`);
    const foreign = Object.keys(values).find((k) => k !== "state" && !(k in c.options));
    if (foreign) throw new Refusal(`${cmd} takes no --${foreign}`);
    if (words.length < c.words[0] || words.length > c.words[1]) throw new Refusal(`${cmd}: ${words.length < c.words[0] ? "missing argument" : `unrecognized arguments: ${words.slice(c.words[1]).join(" ")}`}`);
    await c.run(words, values);
    return 0;
  } catch (e) {
    if (!(e instanceof Refusal) && !String(e.code).startsWith("ERR_PARSE_ARGS")) throw e;
    process.stderr.write(`route_log: error: ${e.message}
`);
    return 2;
  }
}

export {
  KINDS,
  HARNESSES,
  OUTCOMES,
  CAUSES,
  LEGACY,
  logFile,
  budgetId,
  modelKey,
  vendor,
  harnessOf,
  candStr,
  pickRow,
  readLog,
  readRows,
  append,
  attempts,
  currentVersions,
  currentAttempts,
  openAttempts,
  projectOf,
  callerProject,
  PROVIDERS,
  dispatchCandidate,
  dispatchBudget,
  liveTasks,
  leftoverNotes,
  recordDispatch,
  recordReports,
  recordOutcome,
  recordConsult,
  main
};
//# sourceMappingURL=chunk-GENZRUNJ.mjs.map
