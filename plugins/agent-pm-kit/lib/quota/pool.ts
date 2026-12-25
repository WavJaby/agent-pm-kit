// SPDX-License-Identifier: MIT
// Report data model. Owner = one quota holder (a Claude account, the Codex account, an Antigravity quota group). Pool = the owners of one (platform, plan); a platform without plans is one pool, a Claude account of unknown plan its own pool.
// Every weight is one of today's limits: past spend is scaled by the level of its time (level.ts), as in fits.json, so an estimate says what the work would cost now. Readings, $ and the hours' own $/% stay as they were.
// Each pool is computed once (poolOf); loadRun reads each source once, from the earliest plan start. No HTML and no page strings: a reason is a key with its numbers.
// Reads: as lib.ts. Writes: the store, through loadUsage and fit.
import { effective, policyOf } from "../config.ts";
import { CODEX_FREE, type QuotaKey } from "../platform/codex-usage.ts";
import {
  DEFAULT_PLATFORM,
  LOCAL,
  QUOTAS,
  bucket,
  byPlan,
  fit,
  intervalsByAcct,
  loadMeters,
  logByPlatform,
  loadSamples,
  loadUsage,
  planKey,
  policies,
  resetPlan,
  sameWindow,
  spendBuckets,
  splitPriced,
  tokenBuckets,
  type Buckets,
  type FreeRule,
  type Platform,
  type Policies,
  type Sample,
  type Scope,
  type Session,
  type UsageRecord,
} from "./lib.ts";
import { LEVEL_BOOTS, atNow, levelsOf, type Level } from "./level.ts";
import { RATE_S, forecast, kValue, liveRows, projection, windowRatios, windowsAt, type Forecast, type LiveRow, type Ratio } from "./meter.ts";
import { flag, type Fit, type FlagKind, type Flag, type Interval, type Weight } from "./numeric.ts";
import { TOKEN_TYPES } from "./parse.ts";

export const MIN_DOLLARS = 3; // $ of an interval below which one whole-% step dominates its %/$
const XCHK_TOL = 1; // % of seven_day: scoped_w is an integer of the same share and fable7 has 0.5 steps, so |diff| <= 1 allows either rounding
const FREE_COL = "(free MTok)"; // fit columns of the checks; never a model name
export const UNPRICED_COL = "(unpriced)";
export const WEIGHT_DP = 3; // weights and bands are judged and shown at 3 decimals, so every estimate can be re-derived from the page's own digits
export const EST_BAND_MAX = 2; // a judgement, not measured: a weight whose p90 is more than 2 x its p10 is not used
export const COND_MAX = 30; // condition number of the column-normalised design above which a fit's columns are not separately identified
export const FABLE = "fable";
const WINDOWS = Object.keys(QUOTAS) as QuotaKey[];

type Acct = string | null;
type Per<T> = Record<QuotaKey, T>;
const per = <T>(f: (quota: QuotaKey) => T): Per<T> => ({ "5h": f("5h"), "7d": f("7d") });
const sum = (v: Iterable<number>): number => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
const dollars = (iv: Interval): number => sum(Object.values(iv[2]));
const mtok = (r: UsageRecord): number => sum(r.tokens) / 1e6;
export function group<T, K>(items: Iterable<T>, key: (x: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const x of items) {
    const k = key(x),
      mine = out.get(k);
    if (mine) mine.push(x);
    else out.set(k, [x]);
  }
  return out;
}

// ---- record groupings

/** How a response enters an estimate, a property of its model: unpriced = no $; free = $0 by its sign-in, weighed per MTok; priced = by its $. */
export type TermKind = "priced" | "free" | "unpriced";
export const termKind = (r: UsageRecord): TermKind => (r.usd === null ? "unpriced" : r.fam in CODEX_FREE ? "free" : "priced");
const priced = (recs: readonly UsageRecord[]): UsageRecord[] => recs.filter((r) => termKind(r) === "priced");

/** One model's use: tok per token type; usd null = unpriced; d1, d7 = $ of the last 24 h and 7 d. */
export type ModelSpend = { model: string; n: number; tok: number[]; usd: number | null; d1: number; d7: number };
/** Priced models by $, then unpriced ones by tokens. */
export function modelSpend(recs: Iterable<UsageRecord>, now: number): ModelSpend[] {
  return [...group(recs, (r) => r.fam)]
    .map(([model, rs]) => {
      const paid = rs.filter((r) => r.usd !== null),
        last = (days: number): number => sum(paid.filter((r) => r.t >= now - days * 86400).map((r) => r.usd!));
      return { model, n: rs.length, tok: TOKEN_TYPES.map((_, i) => sum(rs.map((r) => r.tokens[i]!))), usd: paid.length ? sum(paid.map((r) => r.usd!)) : null, d1: last(1), d7: last(7) };
    })
    .sort((a, b) => Number(a.usd === null) - Number(b.usd === null) || (b.usd ?? 0) - (a.usd ?? 0) || sum(b.tok) - sum(a.tok));
}

/** usd = priced $; tok = every token, unpriced = those without a price; free = free responses. */
export type SpendGroup = { n: number; usd: number; tok: number; unpriced: number; free: number };
/** Sums per key; a record whose key is null is left out. */
export function spendGroups<K>(recs: Iterable<UsageRecord>, key: (r: UsageRecord) => K | null): Map<K, SpendGroup> {
  const out = new Map<K, SpendGroup>();
  for (const r of recs) {
    const k = key(r);
    if (k === null) continue;
    const g = out.get(k) ?? { n: 0, usd: 0, tok: 0, unpriced: 0, free: 0 },
      tok = sum(r.tokens),
      kind = termKind(r);
    g.n++;
    g.tok += tok;
    g.usd += r.usd ?? 0;
    if (kind === "unpriced") g.unpriced += tok;
    if (kind === "free") g.free++;
    out.set(k, g);
  }
  return out;
}

/** What one weight multiplies: amount = $ of priced responses, MTok of free and unpriced ones, of one owner on one model. */
export type Term = { acct: Acct; fam: string; amount: number };
/** Records -> one term per (owner, model), in order of first appearance. */
export function termsOf(recs: Iterable<UsageRecord>): Term[] {
  const out: Term[] = [];
  let term: Term | undefined;
  for (const r of recs) {
    if (term?.fam !== r.fam || term.acct !== r.acct) {
      // records come in runs of one model, and terms are few
      term = out.find((x) => x.fam === r.fam && x.acct === r.acct);
      if (!term) out.push((term = { acct: r.acct, fam: r.fam, amount: 0 }));
    }
    term.amount += termKind(r) === "priced" ? r.usd! : mtok(r);
  }
  return out;
}
const termsBy = <K>(recs: readonly UsageRecord[], key: (r: UsageRecord) => K): Map<K, Term[]> => new Map([...group(recs, key)].map(([k, rs]) => [k, termsOf(rs)]));

/** Inputs of every estimate of the page. session: by record path; hour: by the epoch s it starts at; todayUsd: {model: $} since local midnight. */
export type Terms = { session: Map<string, Term[]>; hour: Map<number, Term[]>; scope: Map<Scope, Term[]>; total: Term[]; today: Term[]; todayUsd: Record<string, number> };
function pageTerms(recs: readonly UsageRecord[], sessions: Map<string, Session>, now: number): Terms {
  const midnight = new Date(now * 1000).setHours(0, 0, 0, 0) / 1000,
    today = recs.filter((r) => r.t >= midnight);
  return {
    session: termsBy(recs, (r) => r.path),
    hour: termsBy(recs, (r) => Math.floor(r.t / 3600) * 3600),
    scope: termsBy(recs, (r) => sessions.get(r.path)!.scope),
    total: termsOf(recs),
    today: termsOf(today),
    todayUsd: Object.fromEntries([...group(today, (r) => r.fam)].map(([fam, rs]) => [fam, sum(rs.map((r) => r.usd ?? 0))])),
  };
}

export type Total = { usd: number; tok: number };
/** last = newest response of the machine. */
export type Totals = { session: Map<string, Total>; scope: Map<Scope, Total>; machine: Map<string, { usd: number; n: number; last: number }> };
function totals(recs: readonly UsageRecord[], sessions: Map<string, Session>): Totals {
  const of = <K>(key: (r: UsageRecord) => K): Map<K, Total> => new Map([...group(recs, key)].map(([k, rs]) => [k, { usd: sum(rs.map((r) => r.usd ?? 0)), tok: sum(rs.map((r) => sum(r.tokens))) }]));
  return {
    session: of((r) => r.path),
    scope: of((r) => sessions.get(r.path)!.scope),
    machine: new Map([...group(recs, (r) => sessions.get(r.path)!.machine)].map(([k, rs]) => [k, { usd: sum(rs.map((r) => r.usd ?? 0)), n: rs.length, last: rs.reduce((t, r) => Math.max(t, r.t), 0) }])),
  };
}

// ---- limit levels

/** Levels of the limits over time per owner. The owners of a plan share one history, each quota group has its own; an owner without one = one level. */
export type Levels = ReadonlyMap<Acct, readonly Level[]>;
const scaled = (ivs: readonly Interval[], acct: Acct, levels: Levels): Interval[] => {
  const own = levels.get(acct);
  return own ? atNow(ivs, own) : [...ivs];
};
/** Intervals of several owners, each at its own levels, in time order. */
const pooledNow = (by: ReadonlyMap<Acct, Interval[]>, levels: Levels): Interval[] => [...by].flatMap(([acct, ivs]) => scaled(ivs, acct, levels)).sort((a, b) => a[0] - b[0]);

/** Read from the 5 h intervals whose $ is complete. */
function levelsIn({ platform, rows, recs, sessions }: Source, window: number): Levels {
  const mine = group(recs, (r) => r.acct),
    by = new Map([...intervalsByAcct(rows, localSpend(recs, sessions), { window }).by].map(([ac, ivs]) => [ac, splitPriced(ivs, mine.get(ac) ?? []).kept]));
  const find = (ivs: readonly Interval[]): Level[] => levelsOf(ivs, (v) => fit(v, { boots: LEVEL_BOOTS }));
  if (platform === "antigravity") return new Map([...by].map(([ac, ivs]) => [ac, find(ivs)]));
  const plan = find(pooledNow(by, new Map()));
  return new Map([...by.keys()].map((ac) => [ac, plan]));
}

// ---- fits

/** One quota's intervals and weights in a pool. all: intervals before the left-out ones went; ivs: the kept ones of every owner in time order, accts[i] = owner of ivs[i]; samples: {model: kept intervals holding its spend}.
 *  fit: robust, with flags; ls: least squares beside it, for comparison; own: the fit of each owner with enough intervals, only in a pool of several (it tests that one weight set holds for all). */
export type WindowFits = { all: number; ivs: Interval[]; accts: Acct[]; by: Map<Acct, Interval[]>; samples: Record<string, number>; fit: Fit; ls: Fit; own: Map<Acct, { fit: Fit; samples: Record<string, number> }> };
/** Fable's 7 d share, on the 7 d intervals whose two end samples both carry it: direct = Fable $ on the rise of fable7, rest = the other $ on the remaining rise. accts[i] = owner of direct[i]. */
export type FableFits = { direct: Interval[]; accts: Acct[]; rest: Interval[]; directFit: Fit; restFit: Fit };
export type PoolFits = Per<WindowFits> & { spend: Buckets; fable: FableFits };

/** Per model, how many intervals hold its spend. */
export const holding = (ivs: readonly Interval[], models: readonly string[]): Record<string, number> => Object.fromEntries(models.map((m) => [m, ivs.filter((iv) => (iv[2][m] ?? 0) > 0).length]));
const byStart = (a: { iv: Interval }, b: { iv: Interval }): number => a.iv[0] - b.iv[0];

export function fableIntervals(by7: Map<Acct, Interval[]>, rows: readonly Sample[]): Pick<FableFits, "direct" | "accts" | "rest"> {
  const at = new Map(rows.map((r) => [`${r.acct ?? null} ${r.t}`, r])),
    out: { acct: Acct; iv: Interval; rest: Interval }[] = [];
  for (const [acct, ivs] of by7)
    for (const [t0, t1, x, du] of ivs) {
      const a = at.get(`${acct} ${t0}`)?.fable7,
        b = at.get(`${acct} ${t1}`)?.fable7;
      if (a == null || b == null) continue;
      const { [FABLE]: own, ...others } = x;
      out.push({ acct, iv: [t0, t1, own === undefined ? {} : { [FABLE]: own }, b - a], rest: [t0, t1, others, du - (b - a)] });
    }
  out.sort(byStart);
  return { direct: out.map((x) => x.iv), accts: out.map((x) => x.acct), rest: out.map((x) => x.rest) };
}

/** $ of priced responses of this machine's transcripts: another machine's spend is what the "other" flag finds. */
const localSpend = (recs: readonly UsageRecord[], sessions: Map<string, Session>): Buckets => spendBuckets(priced(recs).filter((r) => sessions.get(r.path)!.machine === LOCAL));

/** %/$ of one pool, at today's limits (levels). Each owner's intervals are paired with its own spend; a response a rule leaves out spoils its own owner's interval only. */
export function poolFits(rows: readonly Sample[], recs: readonly UsageRecord[], sessions: Map<string, Session>, windows: Per<number>, rules: Per<FreeRule>, min: number, levels: Levels = new Map()): PoolFits {
  const paid = priced(recs),
    models = [...new Set(paid.map((r) => r.fam))].sort(),
    spend = localSpend(recs, sessions),
    mine = group(recs, (r) => r.acct),
    owners = new Set(rows.map((r) => r.acct ?? null)).size;
  const windowFits = (quota: QuotaKey): WindowFits => {
    const every = intervalsByAcct(rows, spend, { quota, window: windows[quota] }).by,
      by = new Map([...every].map(([ac, ivs]) => [ac, splitPriced(ivs, mine.get(ac) ?? [], rules[quota]).kept] as const).filter(([, ivs]) => ivs.length));
    const pooled = [...by].flatMap(([acct, ivs]) => ivs.map((iv) => ({ acct, iv }))).sort(byStart),
      ivs = pooled.map((x) => x.iv);
    const today = pooledNow(by, levels),
      own = [...by].filter(([, v]) => owners > 1 && v.length >= min).map(([ac, v]) => [ac, { fit: fit(scaled(v, ac, levels)), samples: holding(v, models) }] as const);
    return { all: sum([...every.values()].map((v) => v.length)), ivs, accts: pooled.map((x) => x.acct), by, samples: holding(ivs, models), fit: fit(today), ls: fit(today, { robust: false }), own: new Map(own) };
  };
  const fits = per(windowFits),
    fable = fableIntervals(fits["7d"].by, rows),
    today = (ivs: readonly Interval[]): Interval[] => ivs.flatMap((iv, i) => scaled([iv], fable.accts[i]!, levels));
  return { ...fits, spend, fable: { ...fable, directFit: fit(today(fable.direct)), restFit: fit(today(fable.rest)) } };
}

/** Why a stretch is out of a fit or of the hourly series. fit, hourly: a flag of the pooled fit on an interval or on a clock hour (dropped only when its kind is in EXCLUDE); left: holds a response without usable $; spend: $ under MIN_DOLLARS; nostep: the meter did not move; skip: no interval, detail says why. */
export type Excluded = { t0: number; t1: number; usd: number | null; du: number | null; tag: "fit" | "hourly" | "spend" | "nostep" | "left" | "skip"; acct: Acct; window: QuotaKey | "Fable 7d"; flag: Flag | null; detail: string | null };
export type Marked = { t0: number; t1: number; flag: Flag; acct: Acct };
/** One quota's clock hours. series: hours above MIN_DOLLARS per owner; usdNow = usd at today's limits; flagged: {hour: kind} per owner; n / left: hours in the series / hours above MIN_DOLLARS left out of it; marked: flagged stretches for the used-% chart, one an interval flag already marks listed once. */
export type Hours = { series: Map<Acct, { t: number; usd: number; usdNow: number; du: number }[]>; flagged: Map<Acct, Record<number, FlagKind>>; n: number; left: number; marked: Marked[] };

/** Flags and clock-hour series. An hour's flag compares its owner's quota rise with that owner's own spend. */
export function poolHours(rows: readonly Sample[], recs: readonly UsageRecord[], fits: PoolFits, rules: Per<FreeRule>, levels: Levels = new Map()): { excluded: Excluded[]; hours: Per<Hours> } {
  const excluded: Excluded[] = [],
    mine = group(recs, (r) => r.acct);
  const out = (iv: Interval, tag: Excluded["tag"], acct: Acct, window: Excluded["window"], f: Flag | null = null): void => {
    excluded.push({ t0: iv[0], t1: iv[1], usd: dollars(iv), du: iv[3], tag, acct, window, flag: f, detail: null });
  };
  const hoursOf = (quota: QuotaKey): Hours => {
    const w = fits[quota],
      h: Hours = { series: new Map(), flagged: new Map(), n: 0, left: 0, marked: [] };
    for (const [i, f] of Object.entries(w.fit.flags)) {
      const iv = w.ivs[Number(i)]!,
        acct = w.accts[Number(i)]!;
      out(iv, "fit", acct, quota, f);
      h.marked.push({ t0: iv[0], t1: iv[1], flag: f, acct });
    }
    const { by, skipped } = intervalsByAcct(rows, fits.spend, { quota, clock: true });
    for (const [acct, every] of by) {
      const { kept, left } = splitPriced(every, mine.get(acct) ?? [], rules[quota]),
        today = scaled(kept, acct, levels),
        flags = flag(today, w.fit.res, w.fit.sigma);
      for (const iv of left) {
        out(iv, "left", acct, quota);
        if (dollars(iv) > MIN_DOLLARS) h.left++;
      }
      h.flagged.set(acct, Object.fromEntries(Object.entries(flags).map(([i, f]) => [kept[Number(i)]![0], f.kind])));
      for (const [i, iv] of kept.entries()) {
        const f = flags[i],
          enough = dollars(iv) > MIN_DOLLARS;
        if (f) {
          out(iv, "hourly", acct, quota, f);
          if (!h.marked.some((m) => Math.abs(m.t1 - iv[1]) < 1800 && m.acct === acct)) h.marked.push({ t0: iv[0], t1: iv[1], flag: f, acct });
        } else if (!enough) {
          if (quota === "5h") out(iv, "spend", acct, quota);
        } else if (iv[3] < 1) out(iv, "nostep", acct, quota); // $/% undefined; the hour still feeds the trend
      }
      const series = kept.map((iv, i) => ({ t: iv[0], usd: dollars(iv), usdNow: dollars(today[i]!), du: iv[3] })).filter((h) => h.usd > MIN_DOLLARS);
      h.series.set(acct, series);
      h.n += series.length;
    }
    excluded.push(...skipped.map(({ t0, t1, why, acct }): Excluded => ({ t0, t1, usd: null, du: null, tag: "skip", acct, window: quota, flag: null, detail: why })));
    return h;
  };
  const hours = per(hoursOf),
    { fable } = fits;
  for (const [i, f] of Object.entries(fable.directFit.flags)) out(fable.direct[Number(i)]!, "fit", fable.accts[Number(i)]!, "Fable 7d", f);
  return { excluded, hours };
}

// ---- estimates: amount x weight, the weights exactly the rows the fit tables show

const shown = (row: Weight): Weight => row.map((v) => Number(v.toFixed(WEIGHT_DP))) as Weight;
const shownAll = (rows: Record<string, Weight>): Record<string, Weight> => Object.fromEntries(Object.entries(rows).map(([m, row]) => [m, shown(row)]));

export type Fault = "zero" | "wide";
/** Why a weight is not used, judged at the shown precision: its band reaches 0, or is more than EST_BAND_MAX wide; null = usable. */
export function faultOf(row: Weight): Fault | null {
  const [w, lo, hi] = shown(row);
  return w <= 0 || lo <= 0 ? "zero" : hi > EST_BAND_MAX * lo ? "wide" : null;
}
const usable = (row: Weight | null | undefined): row is Weight => row != null && faultOf(row) === null;

/** Priced model with the most $ (ties by name): it carries the most information in both fits. null without a priced record. */
export function refModel(recs: readonly UsageRecord[]): string | null {
  const usd = [...group(priced(recs), (r) => r.fam)].map(([fam, rs]) => ({ fam, usd: sum(rs.map((r) => r.usd!)) }));
  return usd.sort((a, b) => b.usd - a.usd || (a.fam < b.fam ? -1 : 1))[0]?.fam ?? null;
}

/** 5 h % per 7 d % from one model's two weights, band = the corners; null unless both are usable. */
export const fitRatio = (five: Weight | null | undefined, week: Weight | null | undefined): Weight | null => (usable(five) && usable(week) ? [five[0] / week[0], five[1] / week[2], five[2] / week[1]] : null);

/** Weights of one pool at the shown precision. ratio = 5 h % per 7 d % (1 / k), null without a measured k; fitRatio = the same from the ref model's two weights, a cross-check.
 *  free: weight of the free models, zeros when they cost no quota, null when the measured one is unusable. min: intervals a weight needs (fit.min_intervals). */
export type WeightContext = Per<{ pool: Record<string, Weight>; own: Map<Acct, Record<string, Weight>>; samples: Record<string, number>; free: Weight | null }> & { ref: string | null; ratio: Weight | null; fitRatio: Weight | null; kinds: Record<string, TermKind>; min: number };

function weightContext(fits: PoolFits, recs: readonly UsageRecord[], k: Ratio | null, free: Per<FreeCheck | null>, min: number): WeightContext {
  const of = per((q) => ({ pool: shownAll(fits[q].fit.res), own: new Map([...fits[q].own].map(([ac, x]) => [ac, shownAll(x.fit.res)])), samples: fits[q].samples, free: !free[q] || free[q].rule === "keep" ? ([0, 0, 0] as Weight) : free[q].w && shown(free[q].w) }));
  const ref = refModel(recs),
    a = of["5h"].pool[ref ?? ""],
    b = of["7d"].pool[ref ?? ""];
  return { ...of, ref, ratio: kValue(k) === null ? null : [1 / k!.value, 1 / k!.hi, 1 / k!.lo], fitRatio: fitRatio(a, b), kinds: Object.fromEntries(recs.map((r) => [r.fam, termKind(r)])), min };
}

/** own: the owner's row; pooled; fallback: pooled, as the owner's is unusable; derived: 7 d only, the pooled 5 h weight over ratio; free; none. */
export type Basis = "own" | "pooled" | "fallback" | "derived" | "free" | "none";
/** A reason key and its numbers: unp | free | free_band, own_band, band, derived_band (p10, p90, fault) | nofit | no5h | noratio. */
export type Reason = readonly [key: string, ...values: (number | string)[]];
export type Resolved = { row: Weight | null; basis: Basis; why: Reason[] };

const banded = (key: string, row: Weight): Reason => [key, row[1], row[2], faultOf(row)!];
export function resolve(ctx: WeightContext, quota: QuotaKey, acct: Acct, model: string): Resolved {
  const kind = ctx.kinds[model] ?? "priced",
    c = ctx[quota],
    none = (...why: Reason[]): Resolved => ({ row: null, basis: "none", why });
  if (kind === "unpriced") return none(["unp"]);
  if (kind === "free") return c.free === null ? none(["free"]) : c.free.every((v) => v === 0) || usable(c.free) ? { row: c.free, basis: "free", why: [] } : none(banded("free_band", c.free));
  const own = c.own.get(acct)?.[model],
    pooled = c.pool[model];
  if (usable(own)) return { row: own, basis: "own", why: [] };
  if (usable(pooled)) return { row: pooled, basis: own ? "fallback" : "pooled", why: [] };
  const why: Reason[] = [...(own ? [banded("own_band", own)] : []), pooled ? banded("band", pooled) : ["nofit"]];
  if (quota === "5h") return none(...why);
  const five = ctx["5h"].pool[model],
    r = ctx.ratio;
  if (!usable(five)) return none(...why, ["no5h"]);
  if (!r) return none(...why, ["noratio"]);
  const row: Weight = [five[0] / r[0], five[1] / r[2], five[2] / r[1]]; // band: the 5 h band over the ratio band, corners
  return usable(row) ? { row, basis: "derived", why: [] } : none(...why, banded("derived_band", row));
}

export type Detail = Term & Resolved & { value: number | null };
/** % of one quota the terms cost; null as soon as one term has no weight: never a partial sum. */
export function estimate(ctx: WeightContext, quota: QuotaKey, terms: readonly Term[]): { value: number | null; details: Detail[]; bases: Basis[] } {
  const details = terms.map((t): Detail => {
    const r = resolve(ctx, quota, t.acct, t.fam);
    return { ...t, ...r, value: r.row && t.amount * r.row[0] };
  });
  return { value: details.some((d) => d.value === null) ? null : sum(details.map((d) => d.value!)), details, bases: [...new Set(details.map((d) => d.basis))].sort() };
}

/** value null -> why: unp (an unpriced term), few (a priced term without weight; few = {model: samples} of those under ctx.min, empty = their bands were rejected), free (the free weight is unusable), in that order of precedence. */
export type OwnerShare = { acct: Acct; value: number | null; why: "unp" | "few" | "free" | null; few: Record<string, number> };
/** One share per owner: a % of one quota is never summed across owners. */
export function ownerShares(ctx: WeightContext, quota: QuotaKey, terms: readonly Term[]): OwnerShare[] {
  return [...group(terms, (t) => t.acct)].map(([acct, mine]) => {
    const { value, details } = estimate(ctx, quota, mine),
      open = group(
        details.filter((d) => !d.row),
        (d) => ctx.kinds[d.fam] ?? "priced",
      );
    const few = (open.get("priced") ?? []).map((d) => [d.fam, ctx[quota].samples[d.fam] ?? 0] as const).filter(([, n]) => n < ctx.min);
    return { acct, value, why: open.has("unpriced") ? "unp" : open.has("priced") ? "few" : open.has("free") ? "free" : null, few: Object.fromEntries(few) };
  });
}

// ---- measured checks on free and unpriced responses

/** Priced $ columns + one more, the MTok of the responses of `kind`. */
const withColumn = (recs: readonly UsageRecord[], kind: TermKind, column: string): Buckets =>
  bucket(recs, (r) => {
    const k = termKind(r);
    return k === "priced" ? [[r.fam, r.usd!]] : k === kind ? [[column, mtok(r)]] : [];
  });

/** w: quota cost of the free responses, %/MTok; rule keep (they cost nothing) only when its band includes 0. */
export type FreeCheck = { n: number; used: number; cond: number | null; rms: number | null; w: Weight | null; rule: FreeRule };
/** null without a free response. */
export function freeCheck(rows: readonly Sample[], recs: readonly UsageRecord[], quota: QuotaKey, window: number, levels: Levels = new Map()): FreeCheck | null {
  if (!recs.some((r) => termKind(r) === "free")) return null;
  const ivs = pooledNow(intervalsByAcct(rows, withColumn(recs, "free", FREE_COL), { quota, window }).by, levels),
    { res, rms, n, cond } = fit(ivs),
    w = res[FREE_COL] ?? null;
  return { n: ivs.length, used: n, cond, rms, w, rule: w && w[1] <= 0 && w[2] >= 0 ? "keep" : "exclude" };
}

/** Could the unpriced MTok be a fitted unknown, so that no interval is left out? clean: each priced model's weight from the intervals without unpriced responses, and how many hold it. n: every interval, as in FreeCheck. why: reasons it cannot; empty = it could. */
export type UnpricedCheck = { n: number; cond: number | null; rms: number | null; fit: Record<string, Weight>; clean: Record<string, { row: Weight; n: number }>; why: Reason[] };
/** Required together: the columns are separately identified (cond), the unpriced weight is usable (band), no priced weight reaches 0 (neg), and each priced weight agrees with its clean measurement (differs), with enough samples for at least one (few). null without unpriced or without priced records. */
export function unpricedCheck(rows: readonly Sample[], recs: readonly UsageRecord[], quota: QuotaKey, window: number, min: number, levels: Levels = new Map()): UnpricedCheck | null {
  const paid = priced(recs);
  if (!paid.length || !recs.some((r) => r.usd === null)) return null;
  const cut = (spend: Buckets): Interval[] => pooledNow(intervalsByAcct(rows, spend, { quota, window }).by, levels);
  const cleanIvs = splitPriced(cut(spendBuckets(paid)), recs).kept,
    ivs = cut(withColumn(recs, "unpriced", UNPRICED_COL)),
    all = fit(ivs),
    { [UNPRICED_COL]: unknown, ...models } = all.res;
  const clean = Object.fromEntries(Object.entries(fit(cleanIvs).res).map(([m, row]) => [m, { row, n: holding(cleanIvs, [m])[m]! }])),
    why: Reason[] = [];
  if (!unknown || all.cond === null) why.push(["none"]);
  else {
    if (all.cond >= COND_MAX) why.push(["cond", all.cond]);
    const fault = faultOf(unknown);
    if (fault) why.push(["band", fault]);
    for (const [m, row] of Object.entries(models)) if (row[1] <= 0) why.push(["neg", m]);
    const compared = Object.entries(clean).filter(([m, c]) => c.n >= min && models[m]);
    for (const [m, { row }] of compared) if (row[1] > models[m]![2] || models[m]![1] > row[2]) why.push(["differs", m, row[1], row[2], models[m]![1], models[m]![2]]);
    if (!compared.length) why.push(["few", Math.max(0, ...Object.values(clean).map((c) => c.n))]);
  }
  return { n: ivs.length, cond: all.cond, rms: all.rms, fit: all.res, clean, why };
}

export type PairRate = { pairs: number; rise: number; mtok: number };
const PAIR_MAX_S = 3600; // a longer gap between two readings holds too much else
/** Rise and MTok over pairs of consecutive readings of one window whose responses (t0 <= t < t1) are all free, or none free. Whole-% readings: a check, not a weight. */
export function pairRates(rows: readonly Sample[], recs: readonly UsageRecord[], quota: QuotaKey): { free: PairRate; other: PairRate } {
  const { used, reset } = QUOTAS[quota],
    out = { free: { pairs: 0, rise: 0, mtok: 0 }, other: { pairs: 0, rise: 0, mtok: 0 } },
    rs = rows.filter((r) => r[used] != null),
    sorted = [...recs].sort((a, b) => a.t - b.t);
  const pairs = rs
    .slice(1)
    .map((b, i) => [rs[i]!, b] as const)
    .filter(([a, b]) => a.acct === b.acct && sameWindow(a[reset], b[reset]) && b.t > a.t && b.t - a.t <= PAIR_MAX_S && b[used]! >= a[used]!); // a drop = a reset the reset field missed: not a cost
  let i = 0;
  for (const [a, b] of pairs) {
    while (i < sorted.length && sorted[i]!.t < a.t) i++;
    let j = i;
    while (j < sorted.length && sorted[j]!.t < b.t) j++;
    const inside = sorted.slice(i, j),
      free = inside.filter((r) => r.fam in CODEX_FREE).length;
    if (!inside.length || (free && free < inside.length)) continue;
    const o = free ? out.free : out.other;
    o.pairs++;
    o.rise += b[used]! - a[used]!;
    o.mtok += sum(inside.map(mtok));
  }
  return out;
}

/** At today's limits, per model the 5 h intervals its token-type fit may use, and how many hold its tokens. An interval with a response a rule leaves out has a cost no column holds. A free model has no $ to fit: not listed. */
export function tokenIntervals(rows: readonly Sample[], recs: readonly UsageRecord[], window: number, rule: FreeRule, levels: Levels = new Map()): Record<string, { ivs: Interval[]; n: number }> {
  const paid = recs.some((r) => r.usd !== null),
    mine = group(recs, (r) => r.acct),
    models = [...new Set((paid ? priced(recs) : recs).map((r) => r.fam))].sort();
  return Object.fromEntries(
    models.map((m) => {
      const ivs = [...intervalsByAcct(rows, tokenBuckets(recs, m), { window }).by].flatMap(([ac, v]) => scaled(paid ? splitPriced(v, mine.get(ac) ?? [], rule).kept : v, ac, levels)).sort((a, b) => a[0] - b[0]);
      return [m, { ivs, n: ivs.filter((iv) => dollars(iv) > 0).length }];
    }),
  );
}

/** The API's own integer Fable share (scoped_w, positional) against fable7, on rows where the pairing is unambiguous: rows compared, rows further apart than rounding allows. */
export function fableShareCheck(rows: readonly Sample[]): { n: number; off: number } {
  const pairs = rows.flatMap((r) => {
    const w = r.scoped_w;
    return r.fable7 != null && Object.keys(r.scoped ?? {}).length === 1 && Array.isArray(w) && w.length === 1 && w[0] !== null ? [Math.abs(r.fable7 - w[0])] : [];
  });
  return { n: pairs.length, off: pairs.filter((d) => d > XCHK_TOL).length };
}

// ---- pools

/** levels false: every plan at one level, whatever its history shows. since: epoch s, null = each plan's first reading; windows: s per fit interval; rates: s a forecast looks back. */
export type PoolOptions = { since: number | null; windows: Per<number>; rates: Per<number>; levels: boolean };
export const POOL_DEFAULTS: PoolOptions = { since: null, windows: { "5h": 1800, "7d": 3600 }, rates: RATE_S, levels: true };

/** read_t: time of the reading behind a forecast (live rows repeat the newest one at now). */
export type PoolForecast = Forecast & { read_t: number };
export type Pool = {
  platform: Platform;
  plan: string;
  since: number;
  rows: Sample[];
  recs: UsageRecord[];
  sessions: Map<string, Session>;
  accts: Acct[];
  k: Ratio | null;
  priced: boolean;
  levels: Levels;
  free: Per<FreeCheck | null>;
  rules: Per<FreeRule>;
  pairs: Per<{ free: PairRate; other: PairRate }> | null;
  unpriced: Per<UnpricedCheck | null>;
  fits: PoolFits;
  ctx: WeightContext;
  forecasts: PoolForecast[];
  excluded: Excluded[];
  hours: Per<Hours>;
  fableShare: { n: number; off: number };
  totals: Totals;
  terms: Terms;
  tokens: Record<string, { ivs: Interval[]; n: number }>;
  left: Record<string, number>;
  unread: string | null; // as in Usage
};
type Source = Pick<Pool, "platform" | "plan" | "since" | "rows" | "recs" | "sessions" | "left" | "unread">;

/** Forecasts per owner and quota on live rows; the 7 d one ends at the projection under the 5 h caps, as in the account rows. k per owner for quota groups (each has its own), else the pool's. */
function forecastsOf({ platform, rows, recs }: Source, w5: Record<string, number>, k: (acct: Acct) => Ratio | null, rates: Per<number>, pol: Policies, now: number): PoolForecast[] {
  const live = group(
    liveRows(
      rows,
      recs,
      () => w5,
      (ac) => kValue(k(ac)),
      platform,
      now,
      now - RATE_S["7d"],
    ),
    (r) => r.acct ?? null,
  );
  return [...live].flatMap(([acct, own]) => {
    const last = (quota: QuotaKey): LiveRow | undefined => own.findLast((r) => r[QUOTAS[quota].used] != null),
      r7 = last("7d"),
      fc = per((q) => forecast(own, acct, q, rates[q]));
    if (fc["7d"] && r7) {
      const { resetAt } = resetPlan(pol, acct ?? "", now, own, kValue(k(acct)));
      fc["7d"].at_reset = projection(windowsAt(r7, last("5h"), resetAt, now), fc["5h"], k(acct), fc["7d"].rate, now, policyOf(pol[acct ?? ""], now).policy === "pace").at_reset7;
    }
    return WINDOWS.flatMap((q) => (fc[q] ? [{ ...fc[q], read_t: last(q)!.read_t ?? last(q)!.t }] : []));
  });
}

/** Everything one pool shows, the same for every platform. */
export function poolOf(source: Source, { windows, rates, levels: byLevel }: PoolOptions, pol: Policies, now: number): Pool {
  const { platform, rows, recs, sessions } = source,
    min: number = effective("delegation-orchestrator")["fit.min_intervals"],
    ks = windowRatios(rows),
    levels: Levels = byLevel ? levelsIn(source, windows["5h"]) : new Map();
  const free = per((q) => freeCheck(rows, recs, q, windows[q], levels)),
    rules = per((q): FreeRule => free[q]?.rule ?? "exclude"),
    fits = poolFits(rows, recs, sessions, windows, rules, min, levels),
    ctx = weightContext(fits, recs, ks.pooled, free, min);
  const w5 = Object.fromEntries(Object.entries(ctx["5h"].pool).map(([fam, row]) => [fam, row[0]]));
  return {
    ...source,
    levels,
    accts: [...new Set(rows.map((r) => r.acct ?? null))],
    k: ks.pooled,
    priced: recs.some((r) => r.usd !== null),
    free,
    rules,
    pairs: free["5h"] || free["7d"] ? per((q) => pairRates(rows, recs, q)) : null,
    unpriced: per((q) => unpricedCheck(rows, recs, q, windows[q], min, levels)),
    fits,
    ctx,
    forecasts: forecastsOf(source, w5, (ac) => (platform === "antigravity" ? (ks.by.get(ac) ?? null) : ks.pooled), rates, pol, now),
    ...poolHours(rows, recs, fits, rules, levels),
    fableShare: fableShareCheck(rows),
    totals: totals(recs, sessions),
    terms: pageTerms(recs, sessions, now),
    tokens: tokenIntervals(rows, recs, windows["5h"], rules["5h"], levels),
  };
}

/** Every pool of one report: the Claude plans with a reading since their start, in order of appearance, then the other platforms. */
export async function loadRun(opts: PoolOptions, now: number): Promise<Pool[]> {
  const pol = policies(),
    log = logByPlatform(),
    startOf = (rows: readonly Sample[]): number => opts.since ?? (rows.find((r) => r.used5 != null) ?? rows[0]!).t;
  const plans = [...byPlan(loadSamples(0, DEFAULT_PLATFORM, log), pol)].map(([plan, rows]) => ({ plan, since: startOf(rows), rows })).filter((p) => p.rows.at(-1)!.t >= p.since);
  const usage = plans.length ? await loadUsage(Math.min(...plans.map((p) => p.since))) : null,
    pools: Pool[] = [];
  const recsOf = group(usage?.recs ?? [], (r) => planKey(pol, r.acct));
  for (const { plan, since, rows } of plans) pools.push(poolOf({ platform: DEFAULT_PLATFORM, plan, since, rows: rows.filter((r) => r.t >= since), recs: (recsOf.get(plan) ?? []).filter((r) => r.t >= since), sessions: usage!.sessions, left: usage!.left, unread: usage!.unread }, opts, pol, now));
  for (const platform of ["codex", "antigravity"] as const) {
    const since = opts.since ?? 0,
      { recs, sessions, left, unread } = await loadUsage(since, platform);
    pools.push(poolOf({ platform, plan: platform, since, rows: loadMeters(since, platform, log), recs, sessions, left, unread }, opts, pol, now));
  }
  return pools;
}
