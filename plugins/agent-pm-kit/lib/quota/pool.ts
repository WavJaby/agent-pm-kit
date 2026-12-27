// SPDX-License-Identifier: MIT
// Report data model. Owner = one quota holder (a Claude account, the Codex account, an Antigravity quota group). Pool = the owners of one (platform, plan); a platform without plans is one pool, a Claude account of unknown plan its own pool.
// Every weight is one of today's limits: past spend is scaled by the level of its time (level.ts), as in fits.json, so an estimate says what the work would cost now. Readings, $ and the hours' own $/% stay as they were. $ here = quota $ (parse.ts QuotaUsd) except spendGroups, which sums money.
// Each pool is computed once (poolOf); loadRun reads each source once, from the earliest plan start. No HTML and no page strings: a reason is a key with its numbers.
// Reads: as lib.ts. Writes: the store, through loadUsage and fit.
import { effective } from "../config.ts";
import { CODEX_FREE, type QuotaKey } from "../platform/codex-usage.ts";
import { DEFAULT_PLATFORM, LOCAL, bucket, byPlan, fit, intervalsByAcct, latestWindowRows, loadMeters, logByPlatform, loadSamples, loadUsage, planKey, policies, spendBuckets, splitPriced, tokenBuckets, type Buckets, type FreeRule, type Platform, type Sample, type Session, type UsageRecord } from "./lib.ts";
import { LEVEL_BOOTS, atNow, levelsOf, type Level } from "./level.ts";
import { kValue, windowRatios, type Ratio } from "./meter.ts";
import { flag, type Fit, type FlagKind, type Flag, type Interval, type Weight } from "./numeric.ts";

export const MIN_DOLLARS = 3; // quota $ of an interval below which one whole-% step dominates its %/$
const FREE_COL = "(free MTok)"; // fit column of the free-model check; never a model name
const WEIGHT_DP = 3; // weights and bands are judged and shown at 3 decimals, so every estimate can be re-derived from the page's own digits
const EST_BAND_MAX = 2; // a judgement, not measured: a weight whose p90 is more than 2 x its p10 is not used
export const COND_MAX = 30; // condition number of the column-normalised design above which a fit's columns are not separately identified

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
type TermKind = "priced" | "free" | "unpriced";
const termKind = (r: UsageRecord): TermKind => (r.usd === null ? "unpriced" : r.fam in CODEX_FREE ? "free" : "priced");
const priced = (recs: readonly UsageRecord[]): UsageRecord[] => recs.filter((r) => termKind(r) === "priced");

/** usd = money; tok = every token, unpriced = those without a price; free = free responses. */
type SpendGroup = { n: number; usd: number; tok: number; unpriced: number; free: number };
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

/** What one weight multiplies: amount = quota $ of priced responses, MTok of free and unpriced ones, of one owner on one model. */
type Term = { acct: Acct; fam: string; amount: number };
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
    term.amount += termKind(r) === "priced" ? r.quotaUsd! : mtok(r);
  }
  return out;
}

// ---- limit levels

/** Levels of the limits over time per owner. The owners of a plan share one history, each quota group has its own; an owner without one = one level. */
type Levels = ReadonlyMap<Acct, readonly Level[]>;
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
 *  fit: robust, with flags; own: the fit of each owner with enough intervals, only in a pool of several (it tests that one weight set holds for all). */
type WindowFits = { all: number; ivs: Interval[]; accts: Acct[]; by: Map<Acct, Interval[]>; samples: Record<string, number>; fit: Fit; own: Map<Acct, { fit: Fit; samples: Record<string, number> }> };
type PoolFits = Per<WindowFits> & { spend: Buckets };

/** Per model, how many intervals hold its spend. */
const holding = (ivs: readonly Interval[], models: readonly string[]): Record<string, number> => Object.fromEntries(models.map((m) => [m, ivs.filter((iv) => (iv[2][m] ?? 0) > 0).length]));
const byStart = (a: { iv: Interval }, b: { iv: Interval }): number => a.iv[0] - b.iv[0];

/** Quota $ of priced responses of this machine's transcripts: another machine's spend is what the "other" flag finds. */
const localSpend = (recs: readonly UsageRecord[], sessions: Map<string, Session>): Buckets => spendBuckets(priced(recs).filter((r) => sessions.get(r.path)!.machine === LOCAL));

/** %/$ of one pool, at today's limits (levels). Each owner's intervals are paired with its own spend; a response a rule leaves out spoils its own owner's interval only. */
function poolFits(rows: readonly Sample[], recs: readonly UsageRecord[], sessions: Map<string, Session>, windows: Per<number>, rules: Per<FreeRule>, min: number, levels: Levels = new Map()): PoolFits {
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
    return { all: sum([...every.values()].map((v) => v.length)), ivs, accts: pooled.map((x) => x.acct), by, samples: holding(ivs, models), fit: fit(today), own: new Map(own) };
  };
  return { ...per(windowFits), spend };
}

/** Why a stretch is out of a fit or of the hourly series. fit, hourly: a flag of the pooled fit on an interval or on a clock hour (dropped only when its kind is in EXCLUDE); left: holds a response without usable $; spend: $ under MIN_DOLLARS; nostep: the meter did not move; skip: no interval, detail says why. */
export type Excluded = { t0: number; t1: number; usd: number | null; du: number | null; tag: "fit" | "hourly" | "spend" | "nostep" | "left" | "skip"; acct: Acct; window: QuotaKey; flag: Flag | null; detail: string | null };
type Marked = { t0: number; t1: number; flag: Flag; acct: Acct };
/** One quota's clock hours. series: hours above MIN_DOLLARS per owner; usdNow = usd at today's limits; flagged: {hour: kind} per owner; n / left: hours in the series / hours above MIN_DOLLARS left out of it; marked: flagged stretches, one an interval flag already marks listed once. */
type Hours = { series: Map<Acct, { t: number; usd: number; usdNow: number; du: number }[]>; flagged: Map<Acct, Record<number, FlagKind>>; n: number; left: number; marked: Marked[] };

/** Flags and clock-hour series. An hour's flag compares its owner's quota rise with that owner's own spend. */
function poolHours(rows: readonly Sample[], recs: readonly UsageRecord[], fits: PoolFits, rules: Per<FreeRule>, levels: Levels = new Map()): { excluded: Excluded[]; hours: Per<Hours> } {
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
  return { excluded, hours: per(hoursOf) };
}

// ---- estimates: amount x weight, the weights exactly the rows the fit tables show

const shown = (row: Weight): Weight => row.map((v) => Number(v.toFixed(WEIGHT_DP))) as Weight;
const shownAll = (rows: Record<string, Weight>): Record<string, Weight> => Object.fromEntries(Object.entries(rows).map(([m, row]) => [m, shown(row)]));

type Fault = "zero" | "wide";
/** Why a weight is not used, judged at the shown precision: its band reaches 0, or is more than EST_BAND_MAX wide; null = usable. */
export function faultOf(row: Weight): Fault | null {
  const [w, lo, hi] = shown(row);
  return w <= 0 || lo <= 0 ? "zero" : hi > EST_BAND_MAX * lo ? "wide" : null;
}
const usable = (row: Weight | null | undefined): row is Weight => row != null && faultOf(row) === null;

/** Priced model with the most quota $ (ties by name): it carries the most information in both fits. null without a priced record. */
export function refModel(recs: readonly UsageRecord[]): string | null {
  const usd = [...group(priced(recs), (r) => r.fam)].map(([fam, rs]) => ({ fam, usd: sum(rs.map((r) => r.quotaUsd!)) }));
  return usd.sort((a, b) => b.usd - a.usd || (a.fam < b.fam ? -1 : 1))[0]?.fam ?? null;
}

/** 5 h % per 7 d % from one model's two weights, band = the corners; null unless both are usable. */
export const fitRatio = (five: Weight | null | undefined, week: Weight | null | undefined): Weight | null => (usable(five) && usable(week) ? [five[0] / week[0], five[1] / week[2], five[2] / week[1]] : null);

/** Weights of one pool at the shown precision. ratio = 5 h % per 7 d % (1 / k), null without a measured k; fitRatio = the same from the ref model's two weights, a cross-check.
 *  free: weight of the free models, zeros when they cost no quota, null when the measured one is unusable. min: intervals a weight needs (fit.min_intervals). */
type WeightContext = Per<{ pool: Record<string, Weight>; own: Map<Acct, Record<string, Weight>>; samples: Record<string, number>; free: Weight | null }> & { ref: string | null; ratio: Weight | null; fitRatio: Weight | null; kinds: Record<string, TermKind>; min: number };

function weightContext(fits: PoolFits, recs: readonly UsageRecord[], k: Ratio | null, free: Per<FreeCheck | null>, min: number): WeightContext {
  const of = per((q) => ({ pool: shownAll(fits[q].fit.res), own: new Map([...fits[q].own].map(([ac, x]) => [ac, shownAll(x.fit.res)])), samples: fits[q].samples, free: !free[q] || free[q].rule === "keep" ? ([0, 0, 0] as Weight) : free[q].w && shown(free[q].w) }));
  const ref = refModel(recs),
    a = of["5h"].pool[ref ?? ""],
    b = of["7d"].pool[ref ?? ""];
  return { ...of, ref, ratio: kValue(k) === null ? null : [1 / k!.value, 1 / k!.hi, 1 / k!.lo], fitRatio: fitRatio(a, b), kinds: Object.fromEntries(recs.map((r) => [r.fam, termKind(r)])), min };
}

/** own: the owner's row; pooled; fallback: pooled, as the owner's is unusable; derived: 7 d only, the pooled 5 h weight over ratio; free; none. */
type Basis = "own" | "pooled" | "fallback" | "derived" | "free" | "none";
/** A reason key and its numbers: unp | free | free_band, own_band, band, derived_band (p10, p90, fault) | nofit | no5h | noratio. */
type Reason = readonly [key: string, ...values: (number | string)[]];
type Resolved = { row: Weight | null; basis: Basis; why: Reason[] };

const banded = (key: string, row: Weight): Reason => [key, row[1], row[2], faultOf(row)!];
function resolve(ctx: WeightContext, quota: QuotaKey, acct: Acct, model: string): Resolved {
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

type Detail = Term & Resolved & { value: number | null };
/** % of one quota the terms cost; null as soon as one term has no weight: never a partial sum. */
export function estimate(ctx: WeightContext, quota: QuotaKey, terms: readonly Term[]): { value: number | null; details: Detail[]; bases: Basis[] } {
  const details = terms.map((t): Detail => {
    const r = resolve(ctx, quota, t.acct, t.fam);
    return { ...t, ...r, value: r.row && t.amount * r.row[0] };
  });
  return { value: details.some((d) => d.value === null) ? null : sum(details.map((d) => d.value!)), details, bases: [...new Set(details.map((d) => d.basis))].sort() };
}

// ---- measured check on free responses

/** Quota $ columns + one more, the MTok of the responses of `kind`. */
const withColumn = (recs: readonly UsageRecord[], kind: TermKind, column: string): Buckets =>
  bucket(recs, (r) => {
    const k = termKind(r);
    return k === "priced" ? [[r.fam, r.quotaUsd!]] : k === kind ? [[column, mtok(r)]] : [];
  });

/** w: quota cost of the free responses, %/MTok; rule keep (they cost nothing) only when its band includes 0. */
type FreeCheck = { n: number; used: number; cond: number | null; rms: number | null; w: Weight | null; rule: FreeRule };
/** null without a free response. */
function freeCheck(rows: readonly Sample[], recs: readonly UsageRecord[], quota: QuotaKey, window: number, levels: Levels = new Map()): FreeCheck | null {
  if (!recs.some((r) => termKind(r) === "free")) return null;
  const ivs = pooledNow(intervalsByAcct(rows, withColumn(recs, "free", FREE_COL), { quota, window }).by, levels),
    { res, rms, n, cond } = fit(ivs),
    w = res[FREE_COL] ?? null;
  return { n: ivs.length, used: n, cond, rms, w, rule: w && w[1] <= 0 && w[2] >= 0 ? "keep" : "exclude" };
}

/** At today's limits, per model the 5 h intervals its token-type fit may use, and how many hold its tokens. An interval with a response a rule leaves out has a cost no column holds. A free model has no $ to fit: not listed. */
function tokenIntervals(rows: readonly Sample[], recs: readonly UsageRecord[], window: number, rule: FreeRule, levels: Levels = new Map()): Record<string, { ivs: Interval[]; n: number }> {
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

// ---- pools

/** levels false: every plan at one level, whatever its history shows. since: epoch s, null = each plan's first reading; windows: s per fit interval. */
export type PoolOptions = { since: number | null; windows: Per<number>; levels: boolean };
export const POOL_DEFAULTS: PoolOptions = { since: null, windows: { "5h": 1800, "7d": 3600 }, levels: true };

export type Pool = {
  platform: Platform;
  plan: string;
  since: number;
  rows: Sample[];
  recs: UsageRecord[];
  sessions: Map<string, Session>;
  accts: Acct[];
  levels: Levels;
  free: Per<FreeCheck | null>;
  fits: PoolFits;
  ctx: WeightContext;
  excluded: Excluded[];
  hours: Per<Hours>;
  tokens: Record<string, { ivs: Interval[]; n: number }>;
};
type Source = Pick<Pool, "platform" | "plan" | "since" | "rows" | "recs" | "sessions">;

/** Everything one pool shows, the same for every platform. */
export function poolOf(source: Source, { windows, levels: byLevel }: PoolOptions): Pool {
  const { rows, recs, sessions } = source,
    min: number = effective("delegation-orchestrator")["fit.min_intervals"],
    ks = windowRatios(rows),
    levels: Levels = byLevel ? levelsIn(source, windows["5h"]) : new Map();
  const free = per((q) => freeCheck(rows, recs, q, windows[q], levels)),
    rules = per((q): FreeRule => free[q]?.rule ?? "exclude"),
    fits = poolFits(rows, recs, sessions, windows, rules, min, levels),
    ctx = weightContext(fits, recs, ks.pooled, free, min);
  return {
    ...source,
    levels,
    accts: [...new Set(rows.map((r) => r.acct ?? null))],
    free,
    fits,
    ctx,
    ...poolHours(rows, recs, fits, rules, levels),
    tokens: tokenIntervals(rows, recs, windows["5h"], rules["5h"], levels),
  };
}

/** Every pool of one report: the Claude plans with a reading since their start, in order of appearance, then the other platforms. */
export async function loadRun(opts: PoolOptions): Promise<Pool[]> {
  const pol = policies(),
    log = logByPlatform(),
    startOf = (rows: readonly Sample[]): number => opts.since ?? (rows.find((r) => r.used5 != null) ?? rows[0]!).t;
  const plans = [...byPlan(loadSamples(0, DEFAULT_PLATFORM, log), pol)].map(([plan, rows]) => ({ plan, since: startOf(rows), rows })).filter((p) => p.rows.at(-1)!.t >= p.since);
  const usage = plans.length ? await loadUsage(Math.min(...plans.map((p) => p.since))) : null,
    pools: Pool[] = [];
  const recsOf = group(usage?.recs ?? [], (r) => planKey(pol, r.acct));
  for (const { plan, since, rows } of plans) pools.push(poolOf({ platform: DEFAULT_PLATFORM, plan, since, rows: latestWindowRows(rows.filter((r) => r.t >= since)), recs: (recsOf.get(plan) ?? []).filter((r) => r.t >= since), sessions: usage!.sessions }, opts));
  for (const platform of ["codex", "antigravity"] as const) {
    const since = opts.since ?? 0,
      { recs, sessions } = await loadUsage(since, platform),
      allRows = loadMeters(since, platform, log);
    if (platform === "codex" && allRows.some((r) => r.plan)) {
      for (const [plan, rows] of byPlan(allRows, pol)) pools.push(poolOf({ platform, plan, since, rows: latestWindowRows(rows), recs, sessions }, opts));
    } else pools.push(poolOf({ platform, plan: platform, since, rows: latestWindowRows(allRows), recs, sessions }, opts));
  }
  return pools;
}
