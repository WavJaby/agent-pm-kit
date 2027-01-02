// SPDX-License-Identifier: MIT
// One model table per kind, then the pick from its rows. Pure: no file is read; callers bring config, log, benchmarks, fits and accounts.
// P = (N0_PRIOR x p0 + pass) / (N0_PRIOR + pass + fail), p0 = sigmoid(logit(P_REF) + z - z of the kind's fallback cell), z = the benchmark prior on the common logit scale. An old done row counts OLD_DONE_PASS of a pass; of the misses only cause model counts.
// Cost: accounts.ts costOf ($), times the plan's fitted weights (%). Room and closing reasons: accounts.ts accountRow.
import { HARNESS, accountRow, costOf, fuseLog, NO_RUN, type Account, type AccountRow, type Done, type Fits, type Running, type Task } from "./accounts.ts";
import { EFFORTS, cellStr, costTable, group, logitTable, mean, type Cell, type Doc, type Listed, type Table, type Weighted } from "./bench.ts";
import { HARNESSES, KINDS, currentAttempts, harnessOf, modelKey, vendor, type Row } from "./log.ts";
import { quotaGroup } from "../platform/antigravity.ts";
import { Refusal } from "../project-docs/project.ts";
import { offeredFamily, pctOf } from "../quota/parse.ts";

const N0_PRIOR = 3; // benchmark prior weight in own results = 4 / tau^2 - 1 at p 0.5, assumed board-to-task logit SD tau 1.0 (unmeasured)
const N0_WALL = 1; // within-pair log-wall variance / prior-error variance = 1.13 / 1.31 = 0.86, rounded (175 walls, 2026-12-13)
const P_REF = 0.9; // assumed pass rate of the kind's fallback cell
const OLD_DONE_PASS = 12 / 14; // 12 first-time passes among 14 regraded old done rows
const TRY_MAX_RESULTS = 5,
  TRY_MAX_SHARE = 0.8; // TRY: a model with fewer own results, at most this share of the pick's cost
export const OWN_MIN_N = 3; // timed own tasks before a wall time reads as measured
const NOT_EVALUATED = "not open: not evaluated"; // a model not offered; a part of a running trial, which the TRIAL line offers
export const LEVELS: readonly string[] = EFFORTS.filter((e) => e !== "default");

const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
type Key = readonly (number | string | boolean)[];
/** Order by a key of several parts, the first that differs decides. */
const by =
  <T>(key: (x: T) => Key) =>
  (a: T, b: T): number => {
    const p = key(a),
      q = key(b),
      i = p.findIndex((v, j) => v !== q[j]);
    return i < 0 ? 0 : p[i]! < q[i]! ? -1 : 1;
  };
const first = <T>(v: readonly T[], key: (x: T) => Key): T | undefined => [...v].sort(by(key))[0];
/** Equal up to rounding: a tie of two costs. */
const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(1e-9 * Math.max(Math.abs(a), Math.abs(b)), 1e-12);

// ---- benchmark prior

export type Bench = { kind_proxy: Record<string, { sources: Weighted[]; fallback?: Weighted[] }>; tabs: Map<string, Table>; scores: Map<string, Table>; costs: Map<string, Listed> };
export const NO_BENCH: Bench = { kind_proxy: {}, tabs: new Map(), scores: new Map(), costs: new Map() };

/** Cells with the model's key, equal ones averaged. */
function keyed(cells: Iterable<{ cell: Cell; v: number }>): Table {
  const named = [...cells].map(({ cell: [m, e, h], v }) => ({ cell: [modelKey(m), e, h] as Cell, v }));
  return new Map(
    [
      ...group(
        named,
        (x) => cellStr(x.cell),
        (x) => x,
      ),
    ].map(([k, list]) => [k, { cell: list[0]!.cell, v: mean(list.map((x) => x.v)) }]),
  );
}
/** The benchmarks as the table reads them: per source its logits and raw scores by cell, and the $ per task. */
export function benchView(doc: Doc | null): Bench {
  if (!doc) return NO_BENCH;
  const per = (f: (id: string) => Iterable<{ cell: Cell; v: number }>): Map<string, Table> => new Map(doc.sources.map((s) => [s.id, keyed(f(s.id))]));
  return { kind_proxy: doc.kind_proxy, tabs: per((id) => logitTable(doc, id).values()), scores: per((id) => doc.rows.filter((r) => r.source === id).map((r) => ({ cell: [r.model, r.effort, r.harness], v: r.score }))), costs: costTable(doc) };
}

/** Value of a cell: its own (harness any fits every harness: exact), else the mean of its model at the effort, else of its model. */
function lookup(table: Table | undefined, [m, e, h]: Cell): { v: number; exact: boolean } | null {
  const own = table?.get(cellStr([m, e, h])) ?? table?.get(cellStr([m, e, "any"]));
  if (own) return { v: own.v, exact: true };
  const all = [...(table?.values() ?? [])].filter((x) => x.cell[0] === m),
    at = all.filter((x) => x.cell[1] === e),
    hit = at.length ? at : all;
  return hit.length ? { v: mean(hit.map((x) => x.v)), exact: false } : null;
}

/** z of a cell in a kind and where it comes from: the kind's board sources, its fallback sources, the lowest value of the vendor ("unscored"), "none". */
export function prior(bench: Bench, kind: string, cell: Cell): { z: number; from: string } {
  const proxy = bench.kind_proxy[kind],
    fallback = proxy?.fallback ?? [];
  if (!proxy?.sources.some((s) => bench.tabs.get(s.id)?.size)) return { z: 0, from: "none" };
  const mix = (list: readonly Weighted[]) => {
    const hits = list.flatMap((s) => {
      const hit = lookup(bench.tabs.get(s.id), cell);
      return hit ? [{ ...s, ...hit }] : [];
    });
    return hits.length ? { z: sum(hits.map((x) => x.weight * x.v)) / sum(hits.map((x) => x.weight)), ids: hits.map((x) => x.id).join("+"), exact: hits.every((x) => x.exact) } : null;
  };
  const board = mix(proxy.sources),
    other = board ? null : mix(fallback);
  if (board) return { z: board.z, from: board.ids + (board.exact ? "" : "~") };
  if (other) return { z: other.z, from: `fallback:${other.ids}` };
  const low = [...proxy.sources, ...fallback]
    .flatMap((s) => [...(bench.tabs.get(s.id)?.values() ?? [])])
    .filter((x) => vendor(x.cell[0]) === vendor(cell[0]))
    .map((x) => x.v);
  return low.length ? { z: Math.min(...low), from: "unscored" } : { z: 0, from: "none" };
}

// ---- own results

/** Pass and fail weight of one cell in one kind. */
export type Own = { cell: Cell; kind: string; pass: number; fail: number };
/** Closed attempts of the current model versions, per cell and kind. */
export function ownResults(rows: readonly Row[]): Own[] {
  const out = new Map<string, Own>();
  for (const a of currentAttempts(rows)) {
    if (!a.dispatch || !(a.outcome === "done" || (a.outcome === "fail" && a.cause === "model"))) continue;
    const cell: Cell = [modelKey(a.candidate.model), a.candidate.effort, a.candidate.harness],
      kind = a.dispatch.kind,
      key = `${cellStr(cell)} ${kind}`,
      o = out.get(key) ?? { cell, kind, pass: 0, fail: 0 },
      y = a.outcome === "fail" ? 0 : a.first ? 1 : OLD_DONE_PASS;
    out.set(key, { ...o, pass: o.pass + y, fail: o.fail + 1 - y });
  }
  return [...out.values()];
}

// ---- config

export type RouteConfig = { "route.bar": number; "route.climb_n": number; "route.ladder": string; "route.fallback": Record<string, string>; "route.trust": Record<string, string> };
/** route.ladder "kind kind / kind" -> rungs, easiest first; a kind on no rung is allowed. */
export function ladderOf(text: string): string[][] {
  const rungs = text.split("/").map((r) => r.split(/\s+/).filter(Boolean)),
    flat = rungs.flat();
  if (!flat.length || rungs.some((r) => !r.length) || new Set(flat).size !== flat.length || flat.some((k) => !(KINDS as readonly string[]).includes(k))) throw new Refusal(`route.ladder '${text}': rungs 'kind kind / kind', each of ${KINDS.join(", ")} in one rung at most`);
  return rungs;
}
/** route.fallback.<kind> "model effort[@harness]" -> its cell. */
export function parseFallback(text: string): Cell {
  const m = /^(\S+)\s+(\S+?)(?:@(\S+))?$/.exec(text.trim());
  if (!m) throw new Refusal(`route.fallback '${text}': want 'model effort[@harness]'`);
  const key = modelKey(m[1]!),
    harness = m[3] ?? harnessOf(key, "");
  if (!(HARNESSES as readonly string[]).includes(harness)) throw new Refusal(`route.fallback '${text}': harness '${harness}' not one of ${HARNESSES.join(", ")}`);
  return [key, m[2]!, harness];
}

/** Model ids the platforms offer: per family the ids, newest first; listed = the harnesses whose list is usable. null = no filter. */
/** levels: model -> the effort levels the account offers; a model without an entry has all. */
export type Offer = { ids: Record<string, string[]>; listed: string[]; levels?: Record<string, string[]> };
const hasLevel = (offer: Offer | null, model: string, effort: string): boolean => offer?.levels?.[model]?.includes(effort) ?? true;
/** A listed family: its newest id is offered. An absent family: offered only when its harness gave no list. */
export function offered(key: string, offer: Offer | null): boolean {
  if (!offer) return true;
  const ids = offer.ids[offeredFamily(key) ?? ""];
  return ids?.length ? modelKey(ids[0]!) === key : !offer.listed.includes(harnessOf(key));
}
const trustOf = (cfg: RouteConfig): Map<string, string> => new Map(Object.entries(cfg["route.trust"]).map(([m, cap]) => [modelKey(m), cap]));

// ---- the table

export type TrialState = { state?: string; parts?: string[] | null; closed_parts?: string[]; skip_try?: boolean };
/** Minutes of done tasks: the geometric mean over all, and per cell and kind the logs of its own. */
export type Walls = { prior: number | null; own: Map<string, number[]> };
export const wallKey = (cell: Cell, kind: string): string => `${cellStr(cell)} ${kind}`;
export type PlanCost = { usd: number | null; usd_src: string | null; pct5h: number | null; pct7d: number | null; band7: [number, number] | null; benchmark_usd: number | null; own_n: number };
export type TableRow = {
  cell: Cell;
  model: string;
  effort: string;
  harness: string;
  visible: boolean;
  trusted: boolean;
  trust_cap: string | null;
  off: boolean;
  P: number;
  pass_weight: number;
  fail_weight: number;
  prior: string;
  source_scores: Record<string, number>;
  effort_measured: boolean;
  own_results: number;
  model_own_results: number;
  own_cost_n: number;
  benchmark_usd: number | null;
  usd: number | null;
  usd_src: string | null;
  costs: Record<string, PlanCost>;
  wall_min: number | null;
  wall_n: number;
  wall_src: string | null;
  trial_state: TrialState | null;
  trial_blocked: boolean;
  state: string;
  open: boolean;
  try_path: boolean;
};
export type KindTable = { kind: string; bar: number; fallback: Cell; rung: number | null; plans: string[]; rows: TableRow[]; by_cell: Map<string, TableRow> };
export type TableInput = { kind: string; cfg: RouteConfig; own?: readonly Own[]; bench: Bench; fits: Pick<Fits, "plans" | "tasks" | "ratio">; done?: readonly Done[]; offer?: Offer | null; extraCells?: readonly Cell[]; trials?: Record<string, TrialState>; walls?: Walls };

/** Every effort of every trusted or offered model for one kind, with P, cost, and whether it is open and why not. Rows on no such model (the fallback, extraCells) are in by_cell only. */
export function buildTable({ kind, cfg, own = [], bench, fits, done = [], offer = null, extraCells = [], trials = {}, walls = { prior: null, own: new Map() } }: TableInput): KindTable {
  const bar = cfg["route.bar"],
    rungs = ladderOf(cfg["route.ladder"]),
    at = rungs.findIndex((r) => r.includes(kind)),
    rung = at < 0 ? null : at,
    fallback = parseFallback(cfg["route.fallback"][kind]!),
    trust = trustOf(cfg),
    level = (e: string): number => LEVELS.indexOf(e);
  const labels = new Map(Object.values(offer?.ids ?? {}).flatMap((ids) => (ids.length ? [[modelKey(ids[0]!), ids[0]!] as const] : [])));
  for (const m of Object.keys(cfg["route.trust"])) if (offered(modelKey(m), offer) && !labels.has(modelKey(m))) labels.set(modelKey(m), m);
  /** Efforts up to the model's cap; all of them without one. */
  const allowed = (model: string): readonly string[] => {
    const cap = level(trust.get(model) ?? "");
    return (cap < 0 ? LEVELS : LEVELS.slice(0, cap + 1)).filter((e) => hasLevel(offer, model, e));
  };
  const cells = new Map<string, { cell: Cell; label: string; hidden: string | null }>();
  for (const [model, label] of labels)
    for (const effort of allowed(model)) {
      const cell: Cell = [model, effort, harnessOf(model)];
      cells.set(cellStr(cell), { cell, label, hidden: null });
    }
  for (const [model, effort, harness] of [...extraCells, fallback]) {
    const key = modelKey(model),
      cell: Cell = [key, effort, harness];
    if (!cells.has(cellStr(cell))) cells.set(cellStr(cell), { cell, label: model, hidden: !labels.has(key) ? NOT_EVALUATED : level(trust.get(key) ?? "") >= 0 && level(effort) > level(trust.get(key)!) ? "not open: over effort cap" : "not open: effort not offered" });
  }

  const cost = costOf(fits, bench.costs, done),
    zFallback = prior(bench, kind, fallback).z,
    results = new Map(own.map((o) => [wallKey(o.cell, o.kind), o]));
  const all = [...cells.values()].map(({ cell, label, hidden }): TableRow => {
    const [model, effort, harness] = cell,
      { pass, fail } = results.get(wallKey(cell, kind)) ?? { pass: 0, fail: 0 },
      { z, from } = prior(bench, kind, cell),
      cap = trust.get(model) ?? null;
    const scores = [...bench.scores].flatMap(([source, t]) => {
      const hit = lookup(t, cell);
      return hit ? [{ source, ...hit }] : [];
    });
    const p0 = 1 / (1 + Math.exp(-(Math.log(P_REF / (1 - P_REF)) + z - zFallback))),
      own_results = Math.round(pass + fail),
      { usd, usd_src, own_n, benchmark_usd } = cost(kind, model, effort),
      logs = walls.own.get(wallKey(cell, kind)) ?? [];
    const times = (w: number | null | undefined): number | null => (usd === null || w == null ? null : pctOf(usd, w));
    const costs = Object.fromEntries(
      Object.entries(fits.plans).map(([plan, models]) => {
        const w = models?.[model],
          band = w?.w7_band;
        return [plan, { usd, usd_src, pct5h: times(w?.w5), pct7d: times(w?.w7), band7: band && usd !== null ? ([pctOf(usd, band[0]), pctOf(usd, band[1])] as [number, number]) : null, benchmark_usd, own_n }];
      }),
    );
    const wall_min = walls.prior === null ? null : fuseLog(walls.prior, N0_WALL, logs);
    return {
      cell,
      model: label,
      effort,
      harness,
      visible: hidden === null,
      trusted: level(cap ?? "") >= 0,
      trust_cap: cap,
      off: cap === "off",
      P: own_results ? (N0_PRIOR * p0 + pass) / (N0_PRIOR + pass + fail) : p0,
      pass_weight: pass,
      fail_weight: fail,
      prior: from,
      source_scores: Object.fromEntries(scores.map((s) => [s.source, s.v])),
      effort_measured: own_results > 0 || scores.some((s) => s.exact),
      own_results,
      model_own_results: 0,
      own_cost_n: own_n,
      benchmark_usd,
      usd,
      usd_src,
      costs,
      wall_min,
      wall_n: logs.length,
      wall_src: wall_min === null ? null : logs.length ? `both ${logs.length}` : "prior",
      trial_state: trials[model] ?? null,
      trial_blocked: false,
      state: hidden ?? "",
      open: false,
      try_path: false,
    };
  });

  for (const [model, rows] of group(
    all,
    (r) => r.cell[0],
    (r) => r,
  )) {
    const visible = rows.filter((r) => r.visible),
      tried = visible.filter((r) => r.own_results > 0),
      mine = own.filter((o) => o.cell[0] === model),
      lower = rung ? mine.filter((o) => rungs[rung - 1]!.includes(o.kind)) : [];
    const pass = sum(lower.map((o) => o.pass)),
      total = sum(lower.map((o) => o.pass + o.fail)),
      climbed = total > 0 && total >= cfg["route.climb_n"] && pass / total >= bar,
      may = rung === 0 || climbed;
    const opened = new Set(tried.map((r) => r.cell)),
      lowest = (v: readonly TableRow[]): void => {
        const r = first(v, (x) => [level(x.effort)]);
        if (r) opened.add(r.cell);
      };
    if (rung !== null && (tried.length || may)) {
      // beside the tried efforts one untried one opens; it needs a benchmark cost: a score alone is an extrapolation
      const passing = tried.filter((r) => r.P >= bar),
        untried = visible.filter((r) => r.own_results === 0 && r.benchmark_usd !== null);
      if (tried.length && !passing.length) lowest(untried.filter((r) => level(r.effort) > Math.max(...tried.map((x) => level(x.effort)))));
      else lowest(untried.filter((r) => r.prior !== "none" && r.prior !== "unscored" && r.P >= bar && level(r.effort) < Math.min(LEVELS.length, ...passing.map((x) => level(x.effort)))));
    }
    for (const r of rows) {
      Object.assign(r, { try_path: may, model_own_results: sum(mine.filter((o) => o.kind === kind).map((o) => o.pass + o.fail)) });
      if (!r.visible) continue;
      const trial = trialClosed(r, kind);
      r.trial_blocked = trial !== null && trial !== NOT_EVALUATED;
      r.state = trial ?? (r.off ? "not open: off" : !r.trusted ? "not trusted" : rung === null && !r.own_results ? "not open: kind has no rung" : rung && !tried.length && !climbed ? "not open: climb not met" : !opened.has(r.cell) ? "not open: effort not opened" : r.P < bar ? "not open: below route.bar" : "open");
      r.open = r.state === "open";
    }
  }
  return { kind, bar, fallback, rung, plans: Object.keys(fits.plans), rows: all.filter((r) => r.visible).sort(by((r) => [r.harness, r.model, level(r.effort)])), by_cell: new Map(all.map((r) => [cellStr(r.cell), r])) };
}
/** State a trial gives this row, null = none: a trial on named parts (kind[:effort]) keeps every row of the model out of the normal pick. */
function trialClosed({ trial_state: t, effort }: TableRow, kind: string): string | null {
  if (t?.state === "ended") return "not open: trial ended";
  if (!t?.parts) return null;
  const parts = t.parts.filter((p) => p === kind || p === `${kind}:${effort}`);
  return !parts.length ? `not open: trial on ${t.parts.join(", ")} only` : parts.every((p) => t.closed_parts?.includes(p)) ? `not open: trial part ${parts.join(", ")} closed` : NOT_EVALUATED;
}

// ---- TRY

const sourceLabel = (source: string): string => ["terminal", "frontiercode", "steering", "eci"].find((n) => source.toLowerCase().split("-").includes(n)) ?? source;
/** Four significant digits, no trailing zeros. */
export const g4 = (v: number): string => {
  const e = Math.floor(Math.log10(Math.abs(v) || 1));
  return e < -4 || e > 3
    ? v
        .toExponential(3)
        .replace(/\.?0+e/, "e")
        .replace(/e([+-])(\d)$/, "e$10$2")
    : String(Number(v.toPrecision(4)));
};

export type Try = { line: string; cell: Cell; source: string; saving: number; score: number };
/** The best cell to try instead of the pick: little own data, a shared source that scores it no lower, and cheaper by a fifth (an unpriced one must score higher). */
export function tryFor(table: KindTable, picked: Pick<PickRow, "cell" | "plan"> | null): Try | null {
  const chosen = picked?.cell && table.by_cell.get(cellStr(picked.cell)),
    plan = picked?.plan ?? null;
  if (!chosen) return null;
  const share = (r: TableRow): number | null => (plan !== null ? (r.costs[plan]?.pct7d ?? null) : (r.benchmark_usd ?? r.usd)),
    base = share(chosen),
    options: Try[] = [];
  for (const r of table.rows) {
    const t = r.trial_state;
    if (r === chosen || r.off || !r.try_path || r.model_own_results >= TRY_MAX_RESULTS || t?.state === "running" || t?.state === "ended" || t?.skip_try || (r.own_results && r.P < table.bar)) continue;
    if ((r.usd === null || !r.effort_measured) && r.effort !== LEVELS[0]) continue; // no price or no measured effort: a higher effort spends more on an unknown
    for (const source of Object.keys(r.source_scores)
      .filter((s) => s in chosen.source_scores)
      .sort()) {
      const score = r.source_scores[source]!,
        other = chosen.source_scores[source]!,
        cost = share(r);
      if (r.usd === null ? score <= other : base === null || cost === null || cost > base * TRY_MAX_SHARE || score < other) continue;
      const why = r.state === "open" ? "" : ` (${r.state === "not trusted" ? "not trusted: ask the manager" : r.state})`;
      options.push({
        cell: r.cell,
        source,
        score,
        saving: r.usd === null ? 0 : base! - cost!,
        line: `TRY ${cellStr(r.cell)} instead of ${cellStr(chosen.cell)}: ${sourceLabel(source)} ${g4(score)} vs ${g4(other)}, ${r.usd === null ? "cost unknown" : `${cost!.toFixed(2)} vs ${base!.toFixed(2)} %7d`}, own results ${r.own_results} vs ${chosen.own_results}${why}`,
      });
    }
  }
  return first(options, (o) => [-o.saving, -o.score]) ?? null;
}

// ---- pick

/** An account's row with the walls of its cell; a host without quota readings gets one per harness, its windows unknown. */
export type PickRow = Omit<AccountRow, "platform" | "plan" | "used7" | "left_pct" | "time_left_pct" | "used5"> & {
  platform: AccountRow["platform"] | null;
  plan: string | null;
  used7: number | null;
  left_pct: number | null;
  time_left_pct: number | null;
  used5: number | null;
  wall_min: number | null;
  wall_n: number;
  replaces?: string | null;
};
type Unknown = Pick<PickRow, "cell" | "P" | "pass_weight" | "fail_weight" | "prior" | "usd" | "usd_src" | "benchmark_usd" | "uncosted" | "wall_min" | "wall_n" | "harness"> & { acct: "quota-unknown"; budget: "quota-unknown"; name: string; quota_unknown: true; closed: "" };
export type Surplus = { basis: "wall" | "prior" | "no timed cell"; wall_min: number | null; wall_n: number; cheapest_cell: Cell; cheapest_wall_min: number | null; cheapest_wall_n: number; pace_added7: number | null };
export type Picked = { kind: string; bar: number; pick: PickRow | Unknown | null; fallback_used: boolean; fallback: Cell; accounts: (PickRow | Unknown)[]; quota_unknown: boolean; surplus: Surplus | null; try: Try | null };
export type PickInput = { kind: string; cfg: RouteConfig; table: KindTable; spread: number; accounts: readonly (Account & { pace_added7?: number | null })[]; running: ReadonlyMap<string, Running>; providers?: readonly string[] | null; offer?: Offer | null };

/** Whether an account runs a cell: its harness, on Antigravity also the quota group of the model's vendor. */
export const accountRuns = (a: Pick<Account, "acct" | "harness">, cell: Cell): boolean => a.harness === cell[2] && (a.harness !== HARNESS.antigravity || a.acct === quotaGroup(vendor(cell[0])));
/** The fallback cell where the harness runs it and it is open to use, else the first trusted model of the harness at the fallback effort (at most its cap, or its nearest lower/lowest usable effort). */
function fallbackFor(harness: string, table: KindTable, cfg: RouteConfig, offer: Offer | null): Cell | null {
  const ended = new Set(table.rows.filter((r) => r.trial_state?.state === "ended").map((r) => r.cell[0])),
    usable = (c: Cell, cap: string): boolean => LEVELS.includes(cap) && LEVELS.indexOf(c[1]) <= LEVELS.indexOf(cap) && c[2] === harness && offered(c[0], offer) && hasLevel(offer, c[0], c[1]) && !ended.has(c[0]) && !table.rows.some((r) => r.trial_blocked && cellStr(r.cell) === cellStr(c));
  const trust = trustOf(cfg),
    fb = table.fallback;
  if (usable(fb, trust.get(fb[0]) ?? "")) return fb;
  const fbIdx = LEVELS.indexOf(fb[1]);
  for (const [m, cap] of Object.entries(cfg["route.trust"])) {
    const capIdx = LEVELS.indexOf(cap);
    if (capIdx < 0) continue;
    const model = modelKey(m),
      cells = LEVELS.slice(0, capIdx + 1)
        .map((e): Cell => [model, e, harnessOf(model)])
        .filter((c) => usable(c, cap));
    if (!cells.length) continue;
    const maxIdx = fbIdx < 0 ? capIdx : Math.min(fbIdx, capIdx);
    const below = cells.filter((c) => LEVELS.indexOf(c[1]) <= maxIdx);
    return below.length ? below.at(-1)! : cells[0]!;
  }
  return null;
}

/** Its cost has no fit for the account's plan. */
export const unfitted = (c: PlanCost, has5 = true): boolean => c.pct7d === null || (has5 && c.pct5h === null);
/** The row of one task of a cell on an account. rankable: whether to rank it although a part of its cost is unknown. */
export function place(a: Account, r: TableRow, rankable: (c: PlanCost) => boolean, run: Running, spread: number): PickRow {
  const c = r.costs[a.plan] ?? { usd: r.usd, usd_src: r.usd_src, pct5h: null, pct7d: null, band7: null, benchmark_usd: r.benchmark_usd, own_n: r.own_cost_n },
    { own_n, ...cost } = c;
  const task: Task = { ...cost, cell: r.cell as Task["cell"], P: r.P, pass_weight: r.pass_weight, fail_weight: r.fail_weight, prior: r.prior, uncosted: rankable(c) };
  return { ...accountRow(a, run, spread, task), wall_min: r.wall_min, wall_n: r.wall_n };
}
const byRoom = (r: { room: number | null }): number => -(r.room ?? -1e9);
/** The cell and account for one task: open good-enough cells first, free policies' accounts then the most room; without one, fallback. accounts = one row per account, the usable first.
 * In surplus, the fastest measured cell competes with only the cheapest estimate not dominated by a measured cell. */
export function pick({ kind, cfg, table, spread, accounts, running, providers = null, offer = null }: PickInput): Picked {
  const mine = accounts.filter((a) => !providers || providers.includes(a.harness)),
    good = table.rows.filter((r) => r.open),
    surplus = new Map<string, Surplus>(),
    fb = table.fallback;
  const result = { kind, bar: table.bar, fallback: fb };
  if (!mine.length) {
    const u = unknownQuota(table, cfg, offer, providers);
    return { ...result, ...u, quota_unknown: true, surplus: null, try: tryFor(table, u.pick && { cell: u.pick.cell, plan: null }) };
  }
  const evaluate = (a: Account, r: TableRow, rankable: (c: PlanCost) => boolean): PickRow => place(a, r, rankable, running.get(a.acct) ?? NO_RUN, spread);
  const rows = mine.map((a): PickRow => {
    const cells = good.filter((r) => accountRuns(a, r.cell));
    if (!cells.length) {
      // the account's own state, no cell
      const r = accountRow(a, running.get(a.acct) ?? NO_RUN, spread);
      return { ...r, c7: null, c5: null, c5_p80: null, fit5: null, closed: r.closed || "no open cell", wall_min: null, wall_n: 0 };
    }
    const cheapest = (r: PickRow): Key => [r.closed !== "", byRoom(r), r.uncosted ? (r.benchmark_usd ?? Infinity) : Infinity];
    const all = cells.map((r) => evaluate(a, r, (c) => c.usd === null && c.benchmark_usd !== null)).sort(by(cheapest)),
      low = all[0]!;
    if (low.closed || !low.surplus || low.bind5) return low;
    const timed = all.filter((r) => !r.closed && r.wall_min !== null),
      measured = timed.filter((r) => r.wall_n >= OWN_MIN_N),
      estimated = timed.filter((r) => r.wall_n < OWN_MIN_N),
      costKnown = (r: PickRow): boolean => (r.uncosted ? r.benchmark_usd !== null : r.c7 !== null),
      compareCheap = by(cheapest),
      surviving = estimated.filter(
        (estimate) =>
          !measured.some((cell) => {
            if (cell.P === null || estimate.P === null || !costKnown(cell) || !costKnown(estimate)) return false;
            const cost = compareCheap(cell, estimate);
            return cell.P >= estimate.P && cost <= 0 && (cell.P > estimate.P || cost < 0);
          }),
      ),
      estimate = first(surviving, cheapest),
      fast = first([...measured, ...(estimate ? [estimate] : [])], (r) => [r.wall_min!, ...cheapest(r)]); // quota left over: measured times plus the cheapest surviving estimate
    surplus.set(a.acct, { basis: !fast ? "no timed cell" : fast.wall_n >= OWN_MIN_N ? "wall" : "prior", wall_min: fast?.wall_min ?? null, wall_n: fast?.wall_n ?? 0, cheapest_cell: low.cell!, cheapest_wall_min: low.wall_min, cheapest_wall_n: low.wall_n, pace_added7: a.pace_added7 ?? null });
    return fast ?? low;
  });
  const best = (v: readonly PickRow[]): PickRow | null =>
    first(
      v.filter((r) => !r.closed),
      (r) => [!r.first, byRoom(r)],
    ) ?? null;
  let chosen = best(rows);
  const fallback_used = !chosen;
  chosen ??= best(
    mine.flatMap((a) => {
      const cell = fallbackFor(a.harness, table, cfg, offer),
        r = cell && accountRuns(a, cell) ? table.by_cell.get(cellStr(cell)) : undefined;
      return r ? [{ ...evaluate(a, r, unfitted), uncosted: r.usd === null, replaces: cellStr(r.cell) === cellStr(fb) ? null : cellStr(fb) }] : [];
    }),
  );
  return { ...result, pick: chosen, fallback_used: fallback_used && chosen !== null, accounts: rows.sort(by((r) => [r.closed !== "", !r.first, byRoom(r)])), quota_unknown: false, surplus: (!fallback_used && surplus.get(chosen!.acct)) || null, try: tryFor(table, chosen) };
}

/** No quota readings: per harness its cheapest open cell by benchmark $, else the fallback, else the most promising; the pick = the cheapest of them, the fallback's harness on a tie or without a price. */
function unknownQuota(table: KindTable, cfg: RouteConfig, offer: Offer | null, providers: readonly string[] | null): { accounts: Unknown[]; pick: Unknown | null; fallback_used: boolean } {
  const usable = table.rows.filter((r) => !r.trial_blocked && (!providers || providers.includes(r.harness)));
  const cheapest = (v: readonly TableRow[]): TableRow[] => {
    const low = Math.min(...v.map((r) => r.benchmark_usd!));
    return v.filter((r) => near(r.benchmark_usd!, low));
  };
  const found = [
    ...group(
      usable,
      (r) => r.harness,
      (r) => r,
    ),
  ].map(([harness, rows]) => {
    const cell = fallbackFor(harness, table, cfg, offer),
      text = cell && cellStr(cell),
      isFallback = (r: TableRow): boolean => cellStr(r.cell) === text,
      priced = rows.filter((r) => r.open && r.benchmark_usd !== null),
      level = (r: TableRow): number => LEVELS.indexOf(r.effort);
    const row = priced.length ? first(cheapest(priced), (r) => [!isFallback(r), level(r), r.model])! : (text && table.by_cell.get(text)) || first(rows, (r) => [!r.open, -r.P, level(r)])!;
    const { usd, usd_src, benchmark_usd, wall_min, wall_n, P, pass_weight, fail_weight, prior: from } = row;
    const out: Unknown = { cell: row.cell as Unknown["cell"], P, pass_weight, fail_weight, prior: from, usd, usd_src, benchmark_usd, uncosted: usd === null, wall_min, wall_n, harness, acct: "quota-unknown", budget: "quota-unknown", name: `${harness} quota unknown`, quota_unknown: true, closed: "" };
    return { row, out, priced: priced.length > 0, fallback: isFallback(row) };
  });
  const priced = found.filter((x) => x.priced),
    low = cheapest(priced.map((x) => x.row)),
    pool = priced.length ? priced.filter((x) => low.includes(x.row)) : found,
    chosen = pool.find((x) => x.out.harness === table.fallback[2]) ?? pool[0];
  return { accounts: found.map((x) => x.out), pick: chosen?.out ?? null, fallback_used: chosen?.fallback ?? false };
}
