// SPDX-License-Identifier: MIT
// Routing benchmark priors: the shipped declarations data/benchmarks.json (sources, kind_proxy, anchor; no rows) + the local download <state>/routing/benchmarks.local.json (fetch dates, rows, costs), which bench-fetch.ts alone writes.
// sources[] = one per board (SOURCE). rows[] = {model, effort, harness, source, source_name, score, ci [lo, hi] | null, licence}. unscored = {model: reason}.
// kind_proxy = {kind: {quality, sources [{id, weight}], fallback [{id, weight}]}}: weights sum to 1 per non-empty list; quality none = no sources (priors from own data only).
// Download only: cost = Arena's $ per task per (model, effort); task_cost = a source's own $ per task / trial, merged into the view; optional = the opted-in families, never merged.
// One logit scale for every source (logitTable): zero = midpoint of the two anchor models, unit = anchor.logit_gap between them; a model's score in a source = mean of its rows there.
//   percent: logit(score / 100), zero = anchor midpoint when the source scores both anchors, else the mean over its cells (no unit change: already a logit).
//   linear:  logit_gap x (score - midpoint) / (high - low); needs both anchors, high > low (Arena IPS, ECI: no probability scale of their own).
//   map:     least squares of the onto source's logits on this source's scores over their common models (>= MAP_MIN), applied to every row (a board without one anchor).
//   One scale -> a kind's fallback values are comparable with its board values; pick.ts uses the fallback only for a model no board source scores.
// The mapping (kind_proxy, unscored, anchor) is the shipped file's alone; an OPTIONAL family's overlay fills only kinds the shipped file leaves at quality none.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { stateRoot } from "../paths.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { isObj, parseJson } from "../quota/parse.ts";
import { harnessOf, KINDS, modelKey } from "./log.ts";

export const SHIPPED = path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "data", "benchmarks.json");
export const EFFORTS = ["low", "medium", "high", "xhigh", "max", "default"] as const; // default = the source's API-default settings (no effort)
const HARNESSES = ["any", "claude-code", "codex", "antigravity", "grok"]; // any = the source fixes no harness
const QUALITY = ["good", "fair", "poor", "none"];
const CI_LEVELS = ["95", "unstated"]; // unstated: the source does not say which level its bounds are
const SHIPPABLE = ["CC-BY-4.0"]; // the only licences the shipped file may carry
export const STALE_DAYS = 60; // a source fetched more than this many days ago is stale: rank and bench_refresh warn per source
export const FORBIDDEN = /artificial|vals\.ai|\bvals\b/i; // Artificial Analysis and Vals: never, shipped or downloaded (their terms)
export const SHIPPED_FORBIDDEN = /terminal-?bench|tbench/i; // Terminal-Bench: only in the download (opt-in family), never shipped
const P_CLIP = 0.01; // a percent score of 0 or 100 -> finite logit
const MAP_MIN = 3; // common models a map scale needs: two always fit exactly
const SCALES = ["percent", "linear", "map"];
const TOP = ["v", "sources", "kind_proxy", "unscored", "rows", "anchor", "cost", "task_cost"]; // cost, task_cost: download only
const LOCAL = ["v", "sources", "rows", "cost", "optional", "task_cost"]; // the download's keys: the mapping is shipped (or OPTIONAL) only
const SOURCE = ["id", "url", "subset", "licence", "attribution", "fetched", "source_date", "unit", "ci_level", "scaffold", "scale"];
const DATES = ["fetched", "source_date"]; // the download's facts; every other source field is a declaration
const ANCHOR = ["high", "low", "logit_gap", "basis"];
const ROW = ["model", "effort", "harness", "source", "source_name", "score", "ci", "licence"];
const PROXY = ["quality", "sources", "fallback"];
const COST = ["licence", "attribution", "fetched", "source_date", "basis", "table"];
const COST_ROW = ["model", "effort", "cost_p50_usd"];
const TASK_COST = ["model", "effort", "harness", "source", "usd", "per"];
const TASK_COST_PER = ["task", "trial"]; // the unit the source states: FrontierCode $ per task (mean per rollout), Terminal-Bench $ per trial

export type Scale = { type: "percent" } | { type: "linear" } | { type: "map"; onto: string };
export type Source = { id: string; url: string; subset: string; licence: string; attribution: string; fetched: string | null; source_date: string | null; unit: string; ci_level: string; scaffold: string; scale: Scale };
export type BenchRow = { model: string; effort: string; harness: string; source: string; source_name: string; score: number; ci: [number, number] | null; licence: string };
export type Weighted = { id: string; weight: number };
export type Proxy = { quality: string; sources: Weighted[]; fallback: Weighted[] };
export type CostBlock = { licence: string; attribution: string; fetched: string; source_date: string; basis: string; table: { model: string; effort: string; cost_p50_usd: number }[] };
export type TaskCost = { model: string; effort: string; harness: string; source: string; usd: number; per: "task" | "trial" };
export type Doc = { v: 1; sources: Source[]; kind_proxy: Record<string, Proxy>; unscored: Record<string, string>; rows: BenchRow[]; anchor: { high: string; low: string; logit_gap: number; basis: string }; cost?: CostBlock; task_cost?: TaskCost[] };
export type Local = { v: 1; optional?: string[]; sources: Source[]; rows: BenchRow[]; cost?: CostBlock; task_cost?: TaskCost[] };

/** Benchmark data or a source that is not as declared; the message is for the user. */
export class BenchError extends Error {}

export const BENCHLM_LICENCE = "CC-BY-NC-4.0";
const BENCHLM_ATTRIBUTION = "Data from BenchLM.ai (https://benchlm.ai); CC BY-NC 4.0, non-commercial use only, commercial use needs a BenchLM license";
const overlay = (id: string): Proxy => ({ quality: "poor", sources: [{ id, weight: 1 }], fallback: [{ id: "epoch-eci", weight: 1 }] }); // fallback ECI as the shipped proxies have
/** Opt-in, local-only source families, declared here and never in the shipped file. BenchLM carries third-party boards; bench-fetch.ts imports the keys of its BENCHLM_KEYS only (never AA, Vals or composites).
 *  Rows per effort from each model page's effort tables (harness from the table heading), else the models.json value (effort default, harness any). */
export const OPTIONAL: Readonly<Record<string, { sources: Source[]; kind_proxy: Record<string, Proxy> }>> = {
  benchlm: {
    sources: [
      {
        id: "benchlm-frontiercode-2",
        url: "https://benchlm.ai/data/models.json",
        subset: "frontierCode2 (models.json) + model pages, Scores by reasoning effort",
        licence: BENCHLM_LICENCE,
        attribution: `${BENCHLM_ATTRIBUTION}; FrontierCode 2.0 run by Cognition`,
        fetched: null,
        source_date: null,
        unit: "percent of tasks solved, higher is better",
        ci_level: "unstated",
        scaffold: "vendor CLI per effort row (Claude Code / Codex / Antigravity CLI); models.json value: unstated",
        scale: { type: "percent" },
      },
      {
        id: "benchlm-terminal-bench-4-1",
        url: "https://benchlm.ai/data/models.json",
        subset: "terminalBench41 (models.json) + model pages, Scores by reasoning effort",
        licence: BENCHLM_LICENCE,
        attribution: `${BENCHLM_ATTRIBUTION}; Terminal-Bench 4.1 run by tbench.ai`,
        fetched: null,
        source_date: null,
        unit: "percent of tasks passed, higher is better",
        ci_level: "unstated",
        scaffold: "Terminal-Bench harness; agent per effort row (e.g. Codex); models.json value: unstated",
        scale: { type: "percent" },
      },
    ],
    kind_proxy: { bounded: overlay("benchlm-frontiercode-2"), unknown: overlay("benchlm-terminal-bench-4-1"), test: overlay("benchlm-terminal-bench-4-1") },
  },
};

export const localPath = (state = stateRoot()): string => path.join(state, "routing", "benchmarks.local.json");

/** JSON object of a file; BenchError when it is none, the fs error when it cannot be read. */
export function readDoc(file: string): any {
  const doc = parseJson(fs.readFileSync(file, "utf8"));
  if (!isObj(doc)) throw new BenchError("not a JSON object");
  return doc;
}

/** A calendar date YYYY-MM-DD. */
export const isDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
/** The one number test of the file and of bench-fetch.ts. */
export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown): v is string => typeof v === "string" && v !== "";
export const show = (v: unknown): string => (typeof v === "string" ? `'${v}'` : (JSON.stringify(v) ?? "none"));
const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
export const mean = (v: readonly number[]): number => sum(v) / v.length;
/** Items by key, in order of first appearance. */
export function group<T, V>(items: Iterable<T>, key: (item: T) => string, value: (item: T) => V): Map<string, V[]> {
  const out = new Map<string, V[]>();
  for (const x of items) {
    const k = key(x),
      v = out.get(k);
    if (v) v.push(value(x));
    else out.set(k, [value(x)]);
  }
  return out;
}

const keyErrs = (o: Record<string, unknown>, allowed: readonly string[], where: string): string[] => [
  ...Object.keys(o)
    .filter((k) => !allowed.includes(k))
    .sort()
    .map((k) => `${where}: unknown key ${show(k)}`),
  ...allowed.filter((k) => !(k in o)).map((k) => `${where}: missing ${show(k)}`),
];
const topErrs = (doc: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(doc)
    .filter((k) => !allowed.includes(k))
    .sort()
    .map((k) => `unknown top-level key ${show(k)}`);
const decl = (s: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(s).filter(([k]) => !DATES.includes(k)));

/** Errors of a list of objects with fixed keys, no two with one key; check adds the entry's own. */
function listErrs(list: readonly unknown[], at: string, allowed: readonly string[], key: readonly string[], check: (r: Record<string, any>, bad: (why: string) => void) => void): string[] {
  const errs: string[] = [],
    seen = new Set<string>();
  list.forEach((r, i) => {
    const w = `${at}[${i}]`,
      bad = (why: string): void => void errs.push(`${w}: ${why}`);
    if (!isObj(r)) return bad("not an object");
    errs.push(...keyErrs(r, allowed, w));
    if (!text(r.model)) bad("model empty");
    if (!(EFFORTS as readonly unknown[]).includes(r.effort)) bad(`effort ${show(r.effort)} not in ${EFFORTS.join(", ")}`);
    if (allowed.includes("harness") && !HARNESSES.includes(r.harness)) bad(`harness ${show(r.harness)} not in ${HARNESSES.join(", ")}`);
    check(r, bad);
    const id = JSON.stringify(key.map((k) => r[k] ?? null));
    if (seen.has(id)) bad(`duplicate ${key.map((k) => show(r[k])).join(" ")}`);
    seen.add(id);
  });
  return errs;
}

/** Errors of one file: schema, licence, forbidden sources, weights, references, scales; none = valid. shipped: no rows, null dates, every kind, no cost. */
export function problems(doc: any, shipped: boolean): string[] {
  if (!isObj(doc)) return ["not a JSON object"];
  const errs = topErrs(doc, TOP),
    { sources, rows, kind_proxy, unscored, anchor } = doc;
  if (doc.v !== 1) errs.push("v must be 1");
  if (!(Array.isArray(sources) && Array.isArray(rows) && isObj(kind_proxy) && isObj(unscored))) return [...errs, "sources and rows must be lists; kind_proxy and unscored objects"];
  if (anchor != null || shipped) {
    if (!isObj(anchor)) errs.push("anchor: missing or not an object");
    else {
      errs.push(...keyErrs(anchor, ANCHOR, "anchor"));
      if (!(text(anchor.high) && typeof anchor.low === "string" && anchor.high !== anchor.low)) errs.push("anchor: high and low must be two model ids");
      if (!(isNum(anchor.logit_gap) && anchor.logit_gap > 0)) errs.push("anchor: logit_gap must be a number > 0");
      if (!text(anchor.basis)) errs.push("anchor: basis empty");
    }
  }
  const ids = new Map<unknown, Record<string, any>>();
  sources.forEach((s, i) => {
    const w = `sources[${i}]`,
      bad = (why: string): void => void errs.push(`${w}: ${why}`);
    if (!isObj(s)) return bad("not an object");
    errs.push(...keyErrs(s, SOURCE, w));
    if (!(typeof s.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(s.id))) bad(`bad id ${show(s.id)}`);
    else if (ids.has(s.id)) bad(`duplicate id ${s.id}`);
    else ids.set(s.id, s);
    for (const k of ["url", "subset", "licence", "attribution", "unit", "scaffold"]) if (!text(s[k])) bad(`${k} empty`);
    for (const k of DATES) {
      if (shipped && s[k] != null) bad(`${k} must be null in the shipped file (the download sets it)`);
      else if (!shipped && !isDate(s[k])) bad(`${k} not YYYY-MM-DD: ${show(s[k])}`);
    }
    const sc = s.scale;
    if (!(isObj(sc) && SCALES.includes(sc.type) && isDeepStrictEqual(Object.keys(sc).sort(), sc.type === "map" ? ["onto", "type"] : ["type"]))) bad(`scale ${show(sc)} not {type: percent | linear} or {type: map, onto: source id}`);
    if (!CI_LEVELS.includes(s.ci_level)) bad(`ci_level ${show(s.ci_level)} not in ${CI_LEVELS.join(", ")}`);
    if (shipped && !SHIPPABLE.includes(s.licence)) bad(`licence ${show(s.licence)} not shippable`);
    const all = ["id", "url", "subset", "attribution"].map((k) => String(s[k] ?? "")).join(" ");
    if (FORBIDDEN.test(all) || (shipped && SHIPPED_FORBIDDEN.test(all))) bad("forbidden source (AA / Vals never; Terminal-Bench never shipped)");
  });
  if (shipped && rows.length) errs.push("rows: none shipped (setup step 7 downloads them to <state>/routing/benchmarks.local.json)");
  errs.push(
    ...listErrs(rows, "rows", ROW, ["model", "effort", "harness", "source"], (r, bad) => {
      if (!ids.has(r.source)) bad(`source ${show(r.source)} not in sources`);
      if (!text(r.source_name)) bad("source_name empty");
      if (!isNum(r.score)) bad("score not a finite number");
      if (r.ci != null && !(Array.isArray(r.ci) && r.ci.length === 2 && r.ci.every(isNum) && r.ci[0]! <= r.ci[1]!)) bad("ci must be null or [lo, hi] with lo <= hi");
      if (!text(r.licence)) bad("licence missing");
      else if (ids.has(r.source) && r.licence !== ids.get(r.source)!.licence) bad(`licence ${show(r.licence)} differs from source ${r.source}`);
      if (shipped && !SHIPPABLE.includes(r.licence)) bad(`licence ${show(r.licence)} not shippable`);
    }),
  );
  errs.push(
    ...Object.keys(kind_proxy)
      .filter((k) => !(KINDS as readonly string[]).includes(k))
      .map((k) => `kind_proxy: unknown kind ${show(k)}`),
  );
  if (shipped) errs.push(...KINDS.filter((k) => !(k in kind_proxy)).map((k) => `kind_proxy: missing kind ${show(k)}`));
  for (const [k, p] of Object.entries(kind_proxy)) {
    const w = `kind_proxy.${k}`;
    if (!isObj(p)) {
      errs.push(`${w}: not an object`);
      continue;
    }
    errs.push(...keyErrs(p, PROXY, w));
    if (!QUALITY.includes(p.quality)) errs.push(`${w}: quality ${show(p.quality)} not in ${QUALITY.join(", ")}`);
    for (const part of ["sources", "fallback"]) {
      const list = p[part];
      if (!Array.isArray(list)) {
        errs.push(`${w}: ${part} not a list`);
        continue;
      }
      for (const x of list) if (!(isObj(x) && ids.has(x.id) && isNum(x.weight) && x.weight > 0)) errs.push(`${w}: ${part} entry ${show(x)} needs a known source id and weight > 0`);
      const weights = list.map((x) => (isObj(x) ? x.weight : null));
      if (list.length && weights.every(isNum) && Math.abs(sum(weights) - 1) > 1e-9) errs.push(`${w}: ${part} weights sum to ${Number(sum(weights).toPrecision(6))}, not 1`);
    }
    if (p.quality === "none" && (p.sources?.length || p.fallback?.length)) errs.push(`${w}: quality none takes no sources or fallback`);
    if (p.quality != null && p.quality !== "none" && !p.sources?.length) errs.push(`${w}: quality ${p.quality} needs sources`);
  }
  if (!errs.length && anchor != null) {
    // scales need a valid file: computed per source, errors name the source
    for (const sid of ids.keys())
      try {
        logitTable(doc as Doc, sid as string);
      } catch (e) {
        if (!(e instanceof BenchError)) throw e;
        errs.push(`sources ${sid}: ${e.message}`);
      }
  }
  for (const [m, reason] of Object.entries(unscored)) {
    if (!text(reason)) errs.push(`unscored.${m}: reason empty`);
    if (rows.some((r) => isObj(r) && r.model === m)) errs.push(`unscored.${m}: model also has rows`);
  }
  if ("cost" in doc) errs.push(...(shipped ? ["cost: not shipped (the download writes it)"] : costErrs(doc.cost)));
  return errs;
}

function costErrs(c: unknown): string[] {
  if (!isObj(c)) return ["cost: not an object"];
  const errs = keyErrs(c, COST, "cost");
  for (const k of ["licence", "attribution", "basis"]) if (!text(c[k])) errs.push(`cost: ${k} empty`);
  for (const k of DATES) if (!isDate(c[k])) errs.push(`cost: ${k} not YYYY-MM-DD: ${show(c[k])}`);
  if (!Array.isArray(c.table)) return [...errs, "cost: table not a list"];
  return [
    ...errs,
    ...listErrs(c.table, "cost.table", COST_ROW, ["model", "effort"], (r, bad) => {
      if (!(isNum(r.cost_p50_usd) && r.cost_p50_usd > 0)) bad("cost_p50_usd must be a number > 0");
    }),
  ];
}

/** Errors of the download against the shipped file: known keys only; every source a shipped one or one of an opted-in family, declaration unchanged (drift is refused); an overlay fills only kinds the shipped file leaves at quality none;
 *  the merged view valid. A partial download fails there: its missing source keeps null dates. */
export function localProblems(local: any, base: Doc): string[] {
  const errs = [...topErrs(local, LOCAL), ...["v", "sources", "rows"].filter((k) => !(k in local)).map((k) => `missing ${show(k)}`)],
    { sources, rows, optional = [] } = local;
  if (local.v !== 1) errs.push("v must be 1");
  if (!(Array.isArray(sources) && Array.isArray(rows))) return [...errs, "sources and rows must be lists"];
  if (!isFamilies(optional)) return [...errs, `optional: must be a list of distinct families from ${Object.keys(OPTIONAL).join(", ")}`];
  const declared = new Map<unknown, Record<string, unknown>>([...base.sources, ...optional.flatMap((f) => OPTIONAL[f]!.sources)].map((s) => [s.id, decl(s)]));
  for (const f of optional) for (const k of Object.keys(OPTIONAL[f]!.kind_proxy)) if (base.kind_proxy[k]?.quality !== "none") errs.push(`optional ${f}: kind_proxy.${k} would override a shipped proxy (overlays fill quality-none kinds only)`);
  sources.forEach((s, i) => {
    if (!(isObj(s) && declared.has(s.id))) errs.push(`sources[${i}]: not declared in data/benchmarks.json or an opted-in optional family`);
    else if (!isDeepStrictEqual(decl(s), declared.get(s.id))) errs.push(`sources[${i}] ${s.id}: declaration differs from its declaration (refresh)`);
  });
  if ("task_cost" in local) {
    const ids = new Set(sources.filter(isObj).map((s) => s.id));
    errs.push(
      ...(Array.isArray(local.task_cost)
        ? listErrs(local.task_cost, "task_cost", TASK_COST, ["model", "effort", "harness", "source"], (r, bad) => {
            if (!ids.has(r.source)) bad(`source ${show(r.source)} not in the download's sources`);
            if (!(isNum(r.usd) && r.usd > 0)) bad("usd must be a number > 0");
            if (!TASK_COST_PER.includes(r.per)) bad(`per ${show(r.per)} not in ${TASK_COST_PER.join(", ")}`);
          })
        : ["task_cost: not a list"]),
    );
  }
  return errs.length ? errs : problems(merge(base, local as Local), false);
}
/** A list of distinct OPTIONAL families: the download's record of the opt-ins. */
export const isFamilies = (v: unknown): v is string[] => Array.isArray(v) && v.every((f) => typeof f === "string" && Object.hasOwn(OPTIONAL, f)) && new Set(v).size === v.length;

/** base with the download on it: the declarations and overlay of its opted-in families, its source dates, rows, cost and task_cost; unscored and anchor stay the shipped file's. Inputs unchanged; local passed localProblems. */
export function merge(base: Doc, local: Local): Doc {
  const families = (local.optional ?? []).map((f) => OPTIONAL[f]!),
    dated = new Map(local.sources.map((s) => [s.id, s]));
  return {
    v: 1,
    sources: [...base.sources, ...families.flatMap((f) => f.sources)].map((s) => ({ ...(dated.get(s.id) ?? s) })),
    kind_proxy: Object.assign({}, base.kind_proxy, ...families.map((f) => f.kind_proxy)),
    unscored: { ...base.unscored },
    rows: [...base.rows, ...local.rows],
    anchor: { ...base.anchor },
    ...(local.cost && { cost: { ...local.cost } }),
    ...(local.task_cost && { task_cost: local.task_cost.map((r) => ({ ...r })) }),
  };
}

/** The shipped file, checked. */
export function shippedDoc(file = SHIPPED): Doc {
  const base = readDoc(file),
    errs = problems(base, true);
  if (errs.length) throw new BenchError(`shipped benchmarks.json invalid: ${errs.join("; ")}`);
  return base;
}

/** The shipped file, merged with the download when there is one (local = its path, else null). BenchError lists every problem. */
export function load(state = stateRoot()): { doc: Doc; local: string | null } {
  const base = shippedDoc(),
    file = localPath(state);
  if (!fs.existsSync(file)) return { doc: base, local: null };
  const local = readDoc(file),
    errs = localProblems(local, base);
  if (errs.length) throw new BenchError(errs.map((e) => `local: ${e}`).join("; "));
  return { doc: merge(base, local), local: file };
}

// ---- scale

export type Cell = readonly [model: string, effort: string, harness: string];
/** A value per cell, keyed by its text, in the order of the rows. */
export type Table = Map<string, { cell: Cell; v: number }>;
export const cellStr = (c: Cell): string => c.join(" ");
const pctLogit = (score: number): number => {
  const p = Math.min(Math.max(score / 100, P_CLIP), 1 - P_CLIP);
  return Math.log(p / (1 - p));
};
const byModel = (t: Table): Map<string, number> =>
  new Map(
    [
      ...group(
        t.values(),
        (x) => x.cell[0],
        (x) => x.v,
      ),
    ].map(([m, v]) => [m, mean(v)]),
  );

/** Logit per cell of source sid on the common scale (file header); BenchError when it cannot be computed. */
export function logitTable(doc: Pick<Doc, "sources" | "rows" | "anchor">, sid: string): Table {
  const { scale } = doc.sources.find((s) => s.id === sid)!,
    { high, low, logit_gap } = doc.anchor,
    rows = doc.rows.filter((r) => r.source === sid);
  if (!rows.length) return new Map();
  const table = (f: (score: number) => number): Table =>
    new Map(
      rows.map((r) => {
        const cell: Cell = [r.model, r.effort, r.harness];
        return [cellStr(cell), { cell, v: f(r.score) }];
      }),
    );
  const means = new Map(
      [
        ...group(
          rows,
          (r) => r.model,
          (r) => r.score,
        ),
      ].map(([m, v]) => [m, mean(v)]),
    ),
    hi = means.get(high),
    lo = means.get(low);
  if (scale.type === "percent") {
    const raw = table(pctLogit),
      of = byModel(raw),
      zero = hi !== undefined && lo !== undefined ? (of.get(high)! + of.get(low)!) / 2 : mean([...raw.values()].map((x) => x.v));
    return new Map([...raw].map(([k, x]) => [k, { ...x, v: x.v - zero }]));
  }
  if (scale.type === "linear") {
    if (hi === undefined || lo === undefined) throw new BenchError(`scale linear needs rows for both anchors ${high} and ${low}`);
    if (hi <= lo) throw new BenchError(`scale linear: anchor ${high} scores ${hi} <= ${low} ${lo}`);
    const k = logit_gap / (hi - lo),
      mid = (hi + lo) / 2;
    return table((score) => k * (score - mid));
  }
  const onto = doc.sources.find((s) => s.id === scale.onto);
  if (!onto || onto.id === sid || onto.scale.type === "map") throw new BenchError(`scale map onto ${show(scale.onto)}: needs another source with scale percent or linear`);
  const target = byModel(logitTable(doc, onto.id)),
    common = [...means.keys()].filter((m) => target.has(m)).sort();
  if (common.length < MAP_MIN) throw new BenchError(`scale map onto ${onto.id}: ${common.length} common models, needs >= ${MAP_MIN}`);
  const xs = common.map((m) => means.get(m)!),
    ys = common.map((m) => target.get(m)!),
    mx = mean(xs),
    my = mean(ys),
    sxx = sum(xs.map((x) => (x - mx) ** 2));
  if (sxx === 0) throw new BenchError(`scale map onto ${onto.id}: common models all score the same`);
  const b = sum(xs.map((x, i) => (x - mx) * (ys[i]! - my))) / sxx;
  return table((score) => my + b * (score - mx));
}

// ---- checks of the merged view

/** Every priced model needs a row or an unscored entry, every price family a model id that carries it as a token between - and . ; asked only with a download (no rows, nothing to cover). */
export function coverage(doc: Doc, models: Iterable<string>, families: Iterable<string>): string[] {
  const have = new Set([...doc.rows.map((r) => r.model), ...Object.keys(doc.unscored)]),
    tokens = new Set([...have].flatMap((m) => m.split(/[-.]/)));
  return [
    ...[...models]
      .filter((m) => !have.has(m))
      .sort()
      .map((m) => `no row or unscored entry for priced model ${m}`),
    ...[...families]
      .filter((f) => !tokens.has(f))
      .sort()
      .map((f) => `no model for price family ${show(f)}`),
  ];
}

/** One warning per source fetched more than days before today (YYYY-MM-DD); a shipped declaration has no date. */
export function stale(doc: Pick<Doc, "sources">, today: string, days = STALE_DAYS): string[] {
  return doc.sources.flatMap((s) => {
    const age = s.fetched ? (Date.parse(today) - Date.parse(s.fetched)) / 86_400_000 : 0;
    return age > days ? [`source ${s.id}: fetched ${s.fetched}, ${age} d ago (> ${days} d): refresh`] : [];
  });
}

// ---- costs

export const cellKey = (model: string, effort: string): string => `${model} ${effort}`;
export type Listed = { usd: number; basis: "task" | "trial" | "arena" };

/** cellKey -> mean task $, else trial $; Arena-only $ uses the median task/Arena ratio for its harness, or stays raw without shared cells. */
export function costTable(doc: { task_cost?: unknown; cost?: unknown } | null | undefined): Map<string, Listed> {
  const rows = (v: unknown): any[] => (Array.isArray(v) ? v.filter((r) => isObj(r) && typeof r.model === "string") : []),
    key = (r: any): string => cellKey(modelKey(r.model), r.effort),
    median = (values: readonly number[]): number => {
      const sorted = [...values].sort((a, b) => a - b),
        middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
    };
  const out = new Map<string, Listed>(),
    arena = new Map<string, { usd: number; harness: string }>();
  for (const [k, list] of group(rows(doc?.task_cost), key, (r) => r)) {
    const basis = list.some((r) => r.per === "task") ? "task" : "trial";
    out.set(k, { usd: mean(list.filter((r) => r.per === basis).map((r) => r.usd)), basis });
  }
  for (const r of rows(isObj(doc?.cost) ? doc.cost.table : null)) {
    const k = key(r);
    if (!arena.has(k)) arena.set(k, { usd: r.cost_p50_usd, harness: harnessOf(modelKey(r.model)) });
  }
  const taskByHarness = new Map<string, number>(),
    ratios = new Map<string, number[]>();
  for (const [k, list] of group(
    rows(doc?.task_cost).filter((r) => r.per === "task" && typeof r.harness === "string" && r.harness !== "any"),
    (r) => `${key(r)}\0${r.harness}`,
    (r) => r,
  )) {
    taskByHarness.set(k, mean(list.map((r) => r.usd)));
  }
  for (const [id, taskUsd] of taskByHarness) {
    const split = id.lastIndexOf("\0"),
      k = id.slice(0, split),
      harness = id.slice(split + 1),
      listed = arena.get(k);
    if (listed?.harness !== harness || listed.usd <= 0 || taskUsd <= 0) continue;
    const values = ratios.get(harness) ?? [];
    values.push(taskUsd / listed.usd);
    ratios.set(harness, values);
  }
  const scaleByHarness = new Map<string, number>();
  for (const [harness, values] of ratios) scaleByHarness.set(harness, median(values));
  for (const [k, listed] of arena) if (!out.has(k)) out.set(k, { usd: listed.usd * (scaleByHarness.get(listed.harness) ?? 1), basis: "arena" });
  return out;
}

/** costTable of the local download, read unchecked: a pace hook must not stop on a stale declaration. Empty without a download. */
export function taskCosts(file = localPath()): Map<string, Listed> {
  let doc: any;
  try {
    doc = parseJson(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return costTable(doc);
}
