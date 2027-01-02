// SPDX-License-Identifier: MIT
// Routing log, <state>/routing/log.jsonl: the one grammar of its rows, reader, writer, attempts, the open-attempt audit and the route_log CLI. Local state only, never a repo: task names may name private projects.
// Rows, v 1: pick = one rank result; dispatch = a brief went out; report = its dispatch id completed; consult = a PM answer to a worker's question (counted, no text); outcome = the attempt ended.
//   outcome done = first-time pass (gates passed, review has no must-fix, no rule broken; first: true, absent on old rows), fail = not one (cause model|brief|outside; an old row without cause = model), abandoned = replaced or lost.
//   project = the project root of the dispatching session, forward slashes, a linked worktree = its main checkout; a row without one belongs to LEGACY. budget = acct hash or quota group (budgetId).
// Attempt = (project, task, candidate) from its first dispatch to its outcome; a dispatch while it is open continues it.
// State note (paths.ts stateNotePath): one per task, deleted here (dropNotes) and by `route.mjs note --remove`, once its last outcome is done or abandoned, no attempt of it is open and no dispatch of it runs.
//   Tried after each write that can make the last of these true. fail keeps it: the task goes on and its continuation reads the note.
// Appends hold <log>.lock (lockfile.ts).
import fs from "node:fs";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { parseBrief } from "../brief.ts";
import { isDict, readJson } from "../config.ts";
import { LOCK_WAIT_MS } from "../lockfile.ts";
import { docsPaths, projectRoot, projectStateRoot, stateNotePath, stateNotesDir, projectKey as dirKey, stateRoot } from "../paths.ts";
import { quotaGroup } from "../platform/antigravity.ts";
import { CODEX_ACCT } from "../platform/codex.ts";
import { readHookStdin } from "../platform/index.ts";
import { Refusal, readLedger, requireRoot, runningDispatches } from "../project-docs/project.ts";
import { GROK_ACCT, appendLocked, loadUsage } from "../quota/lib.ts";
import { FAMILIES, family, isObj, parseJson } from "../quota/parse.ts";

export const KINDS = ["mechanical", "bounded", "unknown", "design", "research", "review", "test", "plan"] as const; // the one kind list; a brief's Kind: line is checked against it here
export const HARNESSES = ["claude-code", "codex", "antigravity", "grok"] as const;
export const OUTCOMES = ["done", "fail", "abandoned"] as const;
export const CAUSES = ["model", "brief", "outside"] as const; // only model counts against the model
export const BY = ["pm", "review"] as const; // who answered a worker's question: the PM, or a review worker's answer the PM relayed
const SURPLUS_BASES = ["wall", "prior", "no timed cell"] as const; // shortest fused wall, or cheapest when timing is unavailable
const PICK_DISPATCH_WINDOW_S = 30 * 60; // a dispatch joins only a pick of its project and kind from the prior 30 min
export const LEGACY = "?"; // project of a row without one
type Kind = (typeof KINDS)[number];
type Outcome = (typeof OUTCOMES)[number];
type Cause = (typeof CAUSES)[number];

/** budget = budgetId of the account. */
export type Candidate = { model: string; effort: string; harness: string; budget: string };
type Common = { v: 1; t: number; task: string; candidate: Candidate; project?: string | null };
export type Dispatch = Common & { type: "dispatch"; kind: Kind; chain: Candidate[]; session: string | null; src?: "hook"; id?: string; reason?: string; model_id?: string };
export type Report = Common & { type: "report"; id: string };
type OutcomeRow = Common & { type: "outcome"; outcome: Outcome; first?: true; cause?: Cause };
type Consult = Common & { type: "consult"; by: (typeof BY)[number] };
export type Pick = { v: 1; type: "pick"; t: number; kind: Kind; project: string; pick: Candidate | null; P: number | null; room: number | null; surplus?: { basis: (typeof SURPLUS_BASES)[number]; n: number }; fallback?: true };
export type Row = Dispatch | Report | OutcomeRow | Consult | Pick;
/** dispatch = its first; null = an outcome nothing opened. outcome null = open. n = rounds, wall = s from dispatch to report over the reported ones, consults = PM answers. */
export type Attempt = {
  project: string;
  task: string;
  kind: Kind | null;
  candidate: Candidate;
  model_id: string | null;
  t_open: number;
  t_close: number | null;
  outcome: Outcome | null;
  cause: Cause | null;
  first: true | null;
  dispatch: Dispatch | null;
  n: number;
  consults: number;
  wall: number;
};

export const logFile = (state = stateRoot()): string => path.join(state, "routing", "log.jsonl");
/** Account key (an Antigravity group name has spaces) -> the one token a candidate holds. */
export const budgetId = (acct: string): string => acct.replace(/\s+/g, "_");
/** Claude ids -> their priced family, others as given: the model of a routing cell. */
export const modelKey = (model: string): string => family(model) ?? model;
export const vendor = (key: string): string => (FAMILIES.includes(key) ? "claude" : key.split("-")[0]!);
const VENDOR_HARNESS: Readonly<Record<string, (typeof HARNESSES)[number]>> = { claude: HARNESSES[0], gpt: HARNESSES[1], gemini: HARNESSES[2], grok: HARNESSES[3], composer: HARNESSES[3] };
export const harnessOf = (key: string, fallback: string = HARNESSES[0]): string => VENDOR_HARNESS[vendor(key)] ?? fallback;
export const candStr = (c: Candidate): string => `${c.model} ${c.effort} ${c.harness} @${c.budget}`;
export const projOf = (r: { project?: string | null }): string => r.project || LEGACY;

// ---- rows: every one is built, and read back, through these

const show = (v: unknown): string => JSON.stringify(v) ?? "undefined";
function one<T extends string>(name: string, v: unknown, allowed: readonly T[]): T {
  if (!allowed.includes(v as T)) throw new Refusal(`${name} ${show(v)}: want one of ${allowed.join(", ")}`);
  return v as T;
}
/** One token that names no file or drive: project is the one path field. */
function plain(name: string, v: unknown): string {
  if (typeof v !== "string" || !/^\S{1,200}$/.test(v) || /[\\/]|^[A-Za-z]:/.test(v)) throw new Refusal(`${name} ${show(v)}: want one plain token (no spaces, no path)`);
  return v;
}
function idOf(v: unknown): string {
  if (typeof v !== "string" || !/^\S+$/.test(v)) throw new Refusal(`id ${show(v)}: want a non-empty token`);
  return v;
}
function finite(name: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Refusal(`${name} ${show(v)}: want a finite number`);
  return v;
}
/** {project} of a row; none for a null one. */
function projectField(v: unknown): { project?: string } {
  if (v == null) return {};
  if (typeof v !== "string" || !v || v.includes("\n") || v.length > 1000) throw new Refusal(`project ${show(v)}: want a repo root path or null`);
  return { project: v };
}
const CAND = ["model", "effort", "harness", "budget"] as const;

/** Candidate text `model effort harness @budget`, or its object -> checked. */
export function candidate(given: unknown): Candidate {
  const m = typeof given === "string" ? /^(\S+)\s+(\S+)\s+(\S+)\s+@(\S+)$/.exec(given.trim()) : null;
  if (typeof given === "string" && !m) throw new Refusal(`candidate ${show(given)}: want 'model effort harness @budget'`);
  const c: unknown = m ? Object.fromEntries(CAND.map((k, i) => [k, m[i + 1]])) : given;
  if (!isObj(c) || Object.keys(c).length !== CAND.length || !CAND.every((k) => k in c)) throw new Refusal(`candidate ${show(given)}: want keys ${CAND.join(", ")}`);
  one("harness", c.harness, HARNESSES);
  return { model: plain("model", c.model), effort: plain("effort", c.effort), harness: c.harness, budget: plain("budget", c.budget) };
}

type DispatchFields = { chain?: unknown; session?: unknown; src?: unknown; project?: unknown; id?: unknown; reason?: unknown; model_id?: unknown };
/** cand = the candidate dispatched now; chain = [s] or [s, t], default [cand]. */
export function dispatchRow(t: unknown, task: unknown, kind: unknown, cand: unknown, o: DispatchFields = {}): Dispatch {
  const c = candidate(cand),
    chain = (Array.isArray(o.chain) && o.chain.length ? o.chain : [c]).map(candidate);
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
    ...(o.src == null ? {} : { src: one("src", o.src, ["hook"] as const) }),
    ...projectField(o.project),
    ...(o.id == null ? {} : { id: idOf(o.id) }),
    ...(o.reason == null ? {} : { reason: o.reason as string }),
    ...(o.model_id == null ? {} : { model_id: plain("model_id", o.model_id) }),
  };
}

export function pickRow(t: unknown, kind: unknown, project: unknown, pick: unknown, P: unknown, room: unknown, surplus: unknown = null, fallback?: unknown): Pick {
  if (project == null) throw new Refusal("pick project: want a project root");
  const c = pick == null ? null : candidate(pick),
    p = P == null ? null : finite("P", P),
    r = room == null ? null : finite("room", room);
  if (p !== null && (p < 0 || p > 1)) throw new Refusal(`P ${p}: want 0..1 or null`);
  let s: Pick["surplus"];
  if (surplus != null) {
    if (!isObj(surplus) || Object.keys(surplus).sort().join() !== "basis,n") throw new Refusal(`surplus ${show(surplus)}: want {basis, n} or null`);
    const basis = one("surplus.basis", surplus.basis, SURPLUS_BASES),
      n = surplus.n;
    if (!Number.isInteger(n) || n < (basis === "wall" ? 1 : 0)) throw new Refusal(`surplus.n ${show(n)}: want a non-negative int (>= 1 for wall)`);
    s = { basis, n };
  }
  if (fallback !== undefined && typeof fallback !== "boolean") throw new Refusal(`fallback ${show(fallback)}: want a boolean`);
  if (c === null ? p !== null || r !== null || s : p === null) throw new Refusal("pick and P must be present together; room is optional when quota is unknown");
  return { v: 1, type: "pick", t: finite("t", t), kind: one("kind", kind, KINDS), project: projectField(project).project!, pick: c, P: p, room: r, ...(s ? { surplus: s } : {}), ...(fallback === true ? { fallback: true as const } : {}) };
}

/** cause belongs to fail, first to done. */
export function outcomeRow(t: unknown, task: unknown, cand: unknown, outcome: unknown, { project, cause }: { project?: unknown; cause?: unknown } = {}): OutcomeRow {
  const o = one("outcome", outcome, OUTCOMES);
  if (o === "fail" && cause == null) throw new Refusal(`fail requires --cause ${CAUSES.join("|")}`);
  if (o !== "fail" && cause != null) throw new Refusal("--cause is only valid with fail");
  return { v: 1, type: "outcome", t: finite("t", t), task: plain("task", task), candidate: candidate(cand), outcome: o, ...(o === "done" ? { first: true as const } : {}), ...(o === "fail" ? { cause: one("cause", cause, CAUSES) } : {}), ...projectField(project) };
}
export const consultRow = (t: unknown, task: unknown, cand: unknown, by: unknown, project?: unknown): Consult => ({ v: 1, type: "consult", t: finite("t", t), task: plain("task", task), candidate: candidate(cand), by: one("by", by, BY), ...projectField(project) });
export const reportRow = (t: unknown, task: unknown, cand: unknown, id: unknown, project?: unknown): Report => ({ v: 1, type: "report", t: finite("t", t), task: plain("task", task), candidate: candidate(cand), id: idOf(id), ...projectField(project) });

/** One parsed log line -> its row through the constructors (unknown keys dropped); throws when it is no v 1 row. */
export function checkRow(r: any): Row {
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
  return "first" in r ? { ...row, first: first! } : row;
}

// ---- file

/** Rows in time order (file order within a tie), and the count of non-empty lines that are none; both empty without a log. */
export function readLog(file = logFile()): { rows: Row[]; bad: number } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { rows: [], bad: 0 };
    throw e;
  }
  const rows: Row[] = [];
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
export const readRows = (file?: string): Row[] => readLog(file).rows;

/** waitMs: how long to wait for another writer, then throws. */
export function append(rows: readonly Row[], state = stateRoot(), waitMs = LOCK_WAIT_MS): void {
  appendLocked(logFile(state), rows, waitMs);
}

// ---- attempts

/** In open order. A PM answer counts into its open attempt and opens none. */
export function attempts(rows: readonly Row[]): Attempt[] {
  const key = (r: Exclude<Row, Pick>): string => JSON.stringify([projOf(r), r.task, candStr(r.candidate)]);
  const reports = new Map<string, number>(),
    out: Attempt[] = [],
    live = new Map<string, Attempt>();
  for (const r of rows)
    if (r.type === "report") {
      const k = `${key(r)} ${r.id}`;
      if (!reports.has(k)) reports.set(k, r.t);
    }
  const blank = (r: Dispatch | OutcomeRow): Attempt => ({ project: projOf(r), task: r.task, kind: null, candidate: r.candidate, model_id: null, t_open: r.t, t_close: null, outcome: null, cause: null, first: null, dispatch: null, n: 0, consults: 0, wall: 0 });
  for (const r of rows) {
    if (r.type === "pick" || r.type === "report") continue;
    const k = key(r);
    let a = live.get(k);
    if (r.type === "consult") {
      if (a) a.consults++;
      continue;
    }
    if (!a) out.push((a = { ...blank(r), ...(r.type === "dispatch" ? { kind: r.kind, model_id: r.model_id ?? null, dispatch: r } : {}) }));
    if (r.type === "dispatch") {
      live.set(k, a);
      a.n++;
      const id = `${k} ${r.id}`,
        reported = r.id === undefined ? undefined : reports.get(id);
      if (reported !== undefined) {
        a.wall += reported - r.t;
        reports.delete(id);
      } // one round per report
    } else {
      live.delete(k);
      Object.assign(a, { t_close: r.t, outcome: r.outcome, cause: r.cause ?? null, first: r.first ?? null });
    }
  }
  return out;
}

/** [5, 5] from claude-opus-5-5 or claude-opus-5-5-20261120 (a release date is no version part); null without a versioned Claude id. */
function version({ candidate: { model }, model_id }: Dispatch): number[] | null {
  const m = FAMILIES.includes(model) ? new RegExp(`\\b${model}-(\\d{1,2}(?:-\\d{1,2})*)(?!\\d)`).exec(model_id ?? "") : null;
  return m ? m[1]!.split("-").map(Number) : null;
}
function newer(a: readonly number[], b: readonly number[]): boolean {
  const i = a.findIndex((x, k) => x !== b[k]);
  return i >= 0 && (b[i] === undefined || a[i]! > b[i]!);
}

/** Version of each dispatch (one without an id counts as the version recorded before it, else the first after it), and each Claude family's newest. */
function versions(rows: readonly Row[]): { at: Map<Dispatch, number[] | null>; latest: Map<string, number[]> } {
  const sent = rows.filter((r) => r.type === "dispatch"),
    at = new Map<Dispatch, number[] | null>(),
    latest = new Map<string, number[]>();
  for (const seq of [sent, [...sent].reverse()]) {
    const last = new Map<string, number[] | null>();
    for (const r of seq) {
      const v = at.get(r) ?? version(r) ?? last.get(r.candidate.model) ?? null;
      at.set(r, v);
      last.set(r.candidate.model, v);
      if (v && newer(v, latest.get(r.candidate.model) ?? [])) latest.set(r.candidate.model, v);
    }
  }
  return { at, latest };
}
/** Claude family -> its newest dispatched version. */
export const currentVersions = (rows: readonly Row[]): Map<string, number[]> => versions(rows).latest;
/** Attempts of each Claude family's newest dispatched version. Other models, and a family with no recorded version, pass through. */
export function currentAttempts(rows: readonly Row[]): Attempt[] {
  const { at, latest } = versions(rows);
  return attempts(rows).filter((a) => String((a.dispatch && at.get(a.dispatch)) ?? "") === String(latest.get(a.candidate.model) ?? ""));
}

/** Open attempts, of one project when given (LEGACY = the rows without one). */
export const openAttempts = (rows: readonly Row[], project: string | null = null): Attempt[] => attempts(rows).filter((a) => a.outcome === null && (project === null || a.project === project));

/** The latest pick of the dispatch's project and kind in the prior 30 min; rows in time order. */
export const pickForDispatch = (rows: readonly Row[], d: Dispatch): Pick | null => (d.project == null ? undefined : rows.findLast((r): r is Pick => r.type === "pick" && r.project === d.project && r.kind === d.kind && d.t >= r.t && d.t - r.t <= PICK_DISPATCH_WINDOW_S)) ?? null;

// ---- project

const refusal = (where: string): Refusal => new Refusal(`${where}: not in a git repo; pass --project <repo dir> (or '?' for rows without a project)`);
/** Its project root as rows hold it; null without one above dir. A docs/.agent in a linked worktree that is none of the main corpus's repo: throws. */
export function projectOf(dir: string): string | null {
  if (projectRoot(dir) === null) return null;
  let root: string;
  try {
    root = requireRoot(dir);
  } catch (e) {
    if (e instanceof Refusal) throw refusal(dir);
    throw e;
  }
  return projectStateRoot(root).split(path.sep).join("/");
}
/** --project: `?` -> LEGACY, a dir -> its project, none -> the working directory's. */
export function callerProject(arg?: string): string {
  if (arg === LEGACY) return LEGACY;
  const where = arg || process.cwd(),
    p = projectOf(where);
  if (p === null) throw refusal(where);
  return p;
}
const field = (project: string): string | null => (project === LEGACY ? null : project);

// ---- dispatch hook

// T3 providerInstanceId prefix -> harness, the ids its effort has in target.options (orchestrator_capabilities, 2026-12-07; cursor: differs by model). Prefix: T3 names extra instances of one provider <id>_<suffix>.
export const PROVIDERS = [
  ["claudeAgent", "claude-code", ["effort"]],
  ["claude-code", "claude-code", ["effort"]],
  ["codex", "codex", ["reasoningEffort"]],
  ["antigravity", "antigravity", ["thought_level"]],
  ["cursor", "grok", ["reasoning_effort", "effort"]],
  ["grok", "grok", ["effort"]],
] as const;

/** The candidate's budget: an Antigravity model's quota group; codex; grok (one account whatever the route); for Claude the given acct (headless), else the account whose accounts.json t3_provider is the call's, else (a native Agent) the session's; `?` = unknown. */
function budgetOf(harness: string, model: string, provider: unknown, session: unknown, acct: unknown, state: string): string {
  if (harness === "antigravity") return budgetId(quotaGroup(model));
  if (harness === "codex") return CODEX_ACCT;
  if (harness === "grok") return GROK_ACCT;
  if (typeof acct === "string") return budgetId(acct);
  let found: string | undefined;
  if (provider != null) found = Object.entries(readJson(path.join(state, "accounts.json"))?.accounts ?? {}).findLast(([, v]) => isDict(v) && v.t3_provider === provider)?.[0];
  else if (session != null) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(state, "session-acct.jsonl"), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    found = text
      .split("\n")
      .map(parseJson)
      .findLast((r) => isObj(r) && r.session_id === session && typeof r.acct === "string")?.acct;
  }
  return found === undefined ? LEGACY : budgetId(found);
}

/** Raw fields of a dispatch call (dispatch-log.ts routingInput) -> its row. task = the brief's Task: name, none -> refused. provider null = a native Agent: its effort comes from the brief's Effort: line only.
 *  model -> its price family under any harness; model_id keeps the versioned id. */
export function hookRow(d: Record<string, any>, state = stateRoot()): Dispatch {
  const brief = parseBrief(typeof d.brief === "string" ? d.brief : ""),
    given = d.provider ?? null;
  const hit = given === null ? (["", "claude-code", [] as readonly string[]] as const) : PROVIDERS.find(([prefix]) => typeof given === "string" && given.startsWith(prefix));
  if (!hit) throw new Refusal(`providerInstanceId ${show(given)} has no routing harness (PROVIDERS)`);
  if (d.id === null) throw new Refusal("hook input: id must be a non-empty token");
  const [, harness, effortIds] = hit,
    model = String(d.model || "?"),
    chosen = isObj(d.options) ? effortIds.map((id) => (d.options as Record<string, unknown>)[id]).find(Boolean) : undefined;
  const cand = { model: modelKey(model), effort: chosen || brief.effort || "?", harness, budget: budgetOf(harness, model, given, d.session, d.acct, state) };
  return dispatchRow(d.t, brief.task, d.kind, cand, { session: d.session, src: "hook", project: typeof d.cwd === "string" ? projectOf(d.cwd) : null, id: d.id, reason: d.reason, model_id: /\d/.test(model) ? model : null });
}

/** Candidate of the dispatch with this id; null = no routing row. */
export const dispatchCandidate = (id: string, state = stateRoot()): Candidate | null => readRows(logFile(state)).findLast((r): r is Dispatch => r.type === "dispatch" && r.id === id)?.candidate ?? null;
/** Its budget; null = no routing row, or an account the row does not know. */
export function dispatchBudget(id: string, state = stateRoot()): string | null {
  const budget = dispatchCandidate(id, state)?.budget;
  return budget === undefined || budget === LEGACY ? null : budget;
}

// ---- state notes

/** Tasks of the project with an open attempt or a running ledger dispatch: their note is in use. Without a ledger no completion is recorded: open attempts alone decide. */
export function liveTasks(project: string, rows: readonly Row[]): Set<unknown> {
  const ledger = project === LEGACY ? [] : readLedger(docsPaths(project).ledger);
  return new Set([...openAttempts(rows, project).map((a) => a.task), ...runningDispatches(ledger).map((r) => r.task)]);
}
const lastOutcome = (project: string, task: string, rows: readonly Row[]): Outcome | null => rows.findLast((r): r is OutcomeRow => r.type === "outcome" && r.task === task && projOf(r) === project)?.outcome ?? null;

/** Deletes the note of each task that ended (head comment). One that cannot be deleted (open in another program) is named on stderr and stays: the row this follows is already written. */
function dropNotes(project: string, tasks: Iterable<string>, state: string): void {
  if (project === LEGACY) return;
  const rows = readRows(logFile(state)),
    live = liveTasks(project, rows);
  for (const task of [...new Set(tasks)].sort()) {
    if (live.has(task) || !["done", "abandoned"].includes(lastOutcome(project, task, rows) ?? "")) continue;
    let note: string;
    try {
      note = stateNotePath(project, task, state);
    } catch {
      continue;
    } // the task is no file name, so it never had one
    try {
      fs.rmSync(note, { force: true });
    } catch (e) {
      process.stderr.write(`state note of ${task} not deleted: ${(e as Error).message}\n`);
    }
  }
}
/** The project's notes whose task is not live, by name. */
export function leftoverNotes(project: string, state = stateRoot()): { task: string; outcome: Outcome | null }[] {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(stateNotesDir(state), dirKey(project)));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const rows = readRows(logFile(state)),
    live = liveTasks(project, rows);
  return names
    .filter((n) => n.endsWith(".md"))
    .map((n) => n.slice(0, -3))
    .sort()
    .filter((t) => !live.has(t))
    .map((task) => ({ task, outcome: lastOutcome(project, task, rows) }));
}

// ---- writes

const now = (): number => Date.now() / 1000;
/** What a write needs beside its fields: state root, wait for the log's lock. */
type Where = { state?: string; waitMs?: number };

export const recordDispatch = (input: Record<string, any>, { state = stateRoot(), waitMs }: Where = {}): void => append([hookRow(input, state)], state, waitMs);

/** Report rows for dispatched ids; an id with no dispatch in the project, or already reported, writes nothing. */
export function recordReports(ids: readonly string[], project: string, { state = stateRoot(), waitMs }: Where = {}): void {
  const rows = readRows(logFile(state)),
    out: Row[] = [],
    tasks: string[] = [],
    t = now();
  for (const id of new Set(ids.map(idOf))) {
    const mine = rows.filter((r): r is Dispatch | Report => (r.type === "dispatch" || r.type === "report") && r.id === id && projOf(r) === project),
      d = mine.find((r) => r.type === "dispatch");
    if (!d) continue;
    if (mine.some((r) => r.task !== d.task || candStr(r.candidate) !== candStr(d.candidate))) throw new Refusal(`id ${show(id)} names more than one routing attempt in project ${project}`);
    tasks.push(d.task);
    if (!mine.some((r) => r.type === "report")) out.push(reportRow(t, d.task, d.candidate, id, field(project)));
  }
  if (out.length) append(out, state, waitMs);
  dropNotes(project, tasks, state);
}

type Named = Where & { candidate?: string | undefined; ifOpen?: boolean | undefined };
/** The attempt a write names: the given candidate, else the task's only open one. null = none open and ifOpen: write nothing. */
function named(task: string, project: string, { candidate: given, ifOpen, state = stateRoot() }: Named): Candidate | string | null {
  if (given !== undefined) return given;
  const mine = openAttempts(readRows(logFile(state)), project).filter((a) => a.task === task);
  if (!mine.length && ifOpen) return null;
  if (mine.length !== 1) throw new Refusal(`${mine.length} open attempts for ${task} in project ${project}: pass --candidate (audit lists them)`);
  return mine[0]!.candidate;
}
export function recordOutcome(task: string, outcome: string, project: string, o: Named & { cause?: string | undefined } = {}): OutcomeRow | null {
  const cand = named(task, project, o),
    state = o.state ?? stateRoot();
  if (cand === null) return null;
  const row = outcomeRow(now(), task, cand, outcome, { project: field(project), cause: o.cause });
  append([row], state, o.waitMs);
  dropNotes(project, [task], state);
  return row;
}
export function recordConsult(task: string, by: string, project: string, o: Named = {}): Consult | null {
  const cand = named(task, project, o);
  if (cand === null) return null;
  const row = consultRow(now(), task, cand, by, field(project));
  append([row], o.state, o.waitMs);
  return row;
}

// ---- CLI

const HELP = `usage: route_log [--state DIR] hook | report ID... | outcome TASK --outcome done|fail|abandoned | consult TASK | show | audit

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
const TEXT = { type: "string" } as const,
  FLAG = { type: "boolean" } as const;
type Command = { options: NonNullable<ParseArgsConfig["options"]>; words: [min: number, max: number]; run: (words: string[], o: Record<string, any>) => void | Promise<void> };
const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
function when(t: number): string {
  const d = new Date(t * 1000),
    two = (n: number): string => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
const badLines = (bad: number): void => {
  if (bad) process.stderr.write(`${bad} line(s) not a v1 routing row, skipped\n`);
};
const listed = (a: Attempt): string => `${a.task.padEnd(26)} ${(a.kind ?? "-").padEnd(10)}`;

function hook(o: Record<string, any>): void {
  let d: unknown;
  try {
    d = JSON.parse(readHookStdin(true));
  } catch (e) {
    throw new Refusal(`hook input: not JSON (${(e as Error).message})`);
  }
  if (!isObj(d)) throw new Refusal("hook input: want one JSON object");
  recordDispatch(d, o);
}
function showAttempts(o: Record<string, any>): void {
  const { rows, bad } = readLog(logFile(o.state)),
    got = attempts(rows).filter((a) => o.task === undefined || a.task === o.task);
  for (const a of got) {
    const p = a.dispatch && pickForDispatch(rows, a.dispatch),
      picked = !p ? "" : !p.pick ? "  pick none" : `  pick ${candStr(p.pick)} P ${p.P!.toFixed(2)} room ${p.room === null ? "-" : p.room.toFixed(2)}`;
    const end = a.outcome === "fail" ? `fail/${a.cause}` : a.outcome === "done" ? `done/${a.first ? "first" : "old"}` : (a.outcome ?? "open");
    say(`${listed(a)} ${when(a.t_open)}  ${end.padEnd(12)} n ${a.n}  ${candStr(a.candidate)}${picked}`);
  }
  if (!got.length) say("no attempts");
  badLines(bad);
}
async function audit(o: Record<string, any>): Promise<void> {
  const project = o.all ? null : callerProject(o.project),
    { rows, bad } = readLog(logFile(o.state)),
    open = openAttempts(rows, project),
    where = project === null ? "all projects" : `project ${project}`;
  if (!open.length) say(`no open attempts (${where})`);
  else {
    say(`${open.length} open attempt(s), ${where}; clear one: outcome TASK --outcome abandoned (add --candidate when the task has several; --project for another project's)`);
    const { recs, sessions } = await loadUsage(Math.min(...open.map((a) => a.t_open))),
      last = new Map<string, number>();
    for (const r of recs) {
      const task = sessions.get(r.path)?.task;
      if (task) last.set(task, Math.max(r.t, last.get(task) ?? r.t));
    }
    for (const a of open) {
      const t = last.get(a.task) ?? -Infinity; // activity before the dispatch is an earlier attempt's
      say(`${listed(a)} dispatched ${when(a.t_open)}  worker last active ${t >= a.t_open ? when(t) : "-"}  ${candStr(a.candidate)}${project === null ? `  ${a.project}` : ""}`);
    }
  }
  badLines(bad);
}
const NAMED = { candidate: TEXT, "if-open": FLAG, project: TEXT };
const COMMANDS: Record<string, Command> = {
  hook: { options: {}, words: [0, 0], run: (_, o) => hook(o) },
  report: { options: { project: TEXT }, words: [1, Infinity], run: (ids, o) => recordReports(ids, callerProject(o.project), o) },
  outcome: {
    options: { ...NAMED, outcome: TEXT, cause: TEXT },
    words: [1, 1],
    run: ([task], o) => {
      const r = recordOutcome(task!, one("--outcome", o.outcome, OUTCOMES), callerProject(o.project), { ...o, ifOpen: o["if-open"] });
      if (r) say(`outcome ${r.task} ${r.outcome}${r.cause ? ` cause ${r.cause}` : r.first ? " first" : ""} ${candStr(r.candidate)}`);
    },
  },
  consult: {
    options: { ...NAMED, by: TEXT },
    words: [1, 1],
    run: ([task], o) => {
      const r = recordConsult(task!, o.by ?? "pm", callerProject(o.project), { ...o, ifOpen: o["if-open"] });
      if (r) say(`consult ${r.task} ${r.by} ${candStr(r.candidate)}`);
    },
  },
  show: { options: { task: TEXT }, words: [0, 0], run: (_, o) => showAttempts(o) },
  audit: { options: { project: TEXT, all: FLAG }, words: [0, 0], run: (_, o) => audit(o) },
};

/** CLI body: argv after the script -> exit code; a refused input or bad usage is 2. */
export async function main(argv: readonly string[]): Promise<number> {
  const known = Object.assign({}, ...Object.values(COMMANDS).map((c) => c.options)) as Command["options"];
  try {
    const {
      positionals: [cmd, ...words],
      values,
    } = parseArgs({ args: [...argv], options: { ...known, state: TEXT, help: { ...FLAG, short: "h" } }, allowPositionals: true });
    if (values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const c = cmd !== undefined && Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd]! : null;
    if (!c) throw new Refusal(cmd === undefined ? "a command is required" : `invalid command ${show(cmd)}`);
    const foreign = Object.keys(values).find((k) => k !== "state" && !(k in c.options));
    if (foreign) throw new Refusal(`${cmd} takes no --${foreign}`);
    if (words.length < c.words[0] || words.length > c.words[1]) throw new Refusal(`${cmd}: ${words.length < c.words[0] ? "missing argument" : `unrecognized arguments: ${words.slice(c.words[1]).join(" ")}`}`);
    await c.run(words, values);
    return 0;
  } catch (e) {
    if (!(e instanceof Refusal) && !String((e as NodeJS.ErrnoException).code).startsWith("ERR_PARSE_ARGS")) throw e;
    process.stderr.write(`route_log: error: ${(e as Error).message}\n`);
    return 2;
  }
}
