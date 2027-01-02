// SPDX-License-Identifier: MIT
// What an account's meter readings say: live fractional estimate, burn rate and run-out forecast, the 7d/5h ratio k, and the 7 d projection under the 5 h caps. Pure: rows and records in, no I/O.
// Used by the account rows (routing/accounts.ts) and by the report's data model (pool.ts).
import { QUOTAS, WINDOW_S, lastSpan, refilled, sameSeries, sameSpan, sameWindow, windowS, type Platform, type Sample, type UsageRecord } from "./lib.ts";
import type { QuotaKey } from "../platform/codex-usage.ts";
import { pctOf } from "./parse.ts";

export const MIN_RATE_SPAN_S = 600; // below 10 min of samples in the current window (just reset) one rounding step dominates the rate: no forecast
/** Forecast rate windows. 5h: used5 moves ~5-20 %/h under load, so 1 h gathers enough integer steps that +-1 % rounding is <= ~20 % of the rate, and still follows a change of pace.
 *  7d: used7 moves ~0-2 %/h, so 24 h gathers ~10-30 steps and spans one daily load cycle (a shorter window swings with time of day). */
export const RATE_S: Readonly<Record<QuotaKey, number>> = { "5h": 3600, "7d": 86400 };
const WINDOW_RATIO_MIN_D5 = 20; // minimum 5h rise (%) for a 5h window to enter k: below, +-1 % integer rounding on d7 dominates the per-window ratio
export const METER_ERR = 0.5; // half-step bound of a bare integer meter reading
/** Step-crossing base offset subtracted from a shown integer n (n = 0 -> 0). claude: measured round (first step 0.53-0.68 of later steps, intercept offset 0.23-0.40). codex: rounding rule unmeasured, the midpoint of round and floor caps the miss at 0.5 either way. */
export const METER_BASE = 0.5;
/** Live mid-step error bound (+-pp): measured p10..p90 mid-step band rounded up. Antigravity and Grok report continuous fractions: 0. */
export const EST_ERR: Readonly<Record<Platform, number>> = { claude: 0.25, codex: 0.45, antigravity: 0, grok: 0 };
const H5 = WINDOW_S["5h"] / 3600;

const max0 = (v: number): number => Math.max(0, v);
const num = (v: unknown): v is number => typeof v === "number";
/** Index of the first ascending value > x. */
function upperBound(v: readonly number[], x: number): number {
  let lo = 0,
    hi = v.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (v[m]! <= x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

// ---- live fractional estimate

/** A loadMeters row with used5 / used7 estimated at its time, the raw readings in meter5 / meter7 and the error bounds; the row at `now` also has read_t = its newest reading's time. */
export type LiveRow = Sample & { err5?: number; err7?: number; read_t?: number };
export type Estimate = [est: number, err: number];
export type Weights5 = Readonly<Record<string, number>>; // family -> %5h per quota $

/** One account's spend as running sums of 5 h % (weight x quota $); bad = responses so far whose cost no weight gives (unpriced, or an unfitted family; a $0 one costs nothing). */
type Burn = { ts: number[]; pct: number[]; bad: number[] };
function burnOf(recs: readonly UsageRecord[], w5: Weights5): Burn {
  const out: Burn = { ts: [], pct: [0], bad: [0] };
  for (const r of [...recs].sort((a, b) => a.t - b.t)) {
    const w = w5[r.fam],
      $ = r.quotaUsd,
      known = $ === 0 || ($ !== null && w !== undefined);
    out.ts.push(r.t);
    out.pct.push(out.pct.at(-1)! + (known && $ ? pctOf($, w!) : 0));
    out.bad.push(out.bad.at(-1)! + (known ? 0 : 1));
  }
  return out;
}

/** Time the meter stepped onto the value of own[n - 1], within its window: midway between the last lower reading (or the refill) and the first equal one; the window's start for a 0 from the start on; null = not seen. */
function crossing(own: readonly Sample[], n: number, quota: QuotaKey): number | null {
  const { used, reset } = QUOTAS[quota],
    last = own[n - 1]!,
    value = last[used]!,
    end = last[reset] ?? null;
  let first = last;
  for (let i = n - 1; i >= 0; i--) {
    const r = own[i]!,
      v = r[used]!;
    if (!sameWindow(r[reset], end) || !sameSeries(r, last)) break;
    if (v < value || (i + 1 < n && refilled(r, own[i + 1]!, quota))) return 0.5 * (r.t + first.t);
    if (v === value) first = r;
  }
  return value === 0 && end !== null ? end - windowS(last, quota) : null;
}

type LiveOptions = { quota?: QuotaKey; since?: number | null };
/** crossing of one list, asked with rising n: a reading that repeats the one before it (value, reset time, no refill between) crossed when that one did. Scanning back at every reading of a long flat stretch is quadratic. */
function crossings(own: readonly Sample[], quota: QuotaKey): (n: number) => number | null {
  const { used, reset } = QUOTAS[quota];
  let at = 0,
    known: number | null = null; // known = crossing(own, at)
  return (n) => {
    const r = own[n - 1]!,
      prev = own[n - 2];
    if (!(at === n - 1 && prev && prev[used] === r[used] && (prev[reset] ?? null) === (r[reset] ?? null) && sameSeries(prev, r) && !refilled(prev, r, quota))) known = crossing(own, n, quota);
    at = n;
    return known;
  };
}

/** Estimate at t from the first n readings of own (all with this quota's value): the step's base + the spend since the step was crossed, never past the step's upper edge. The bare reading with METER_ERR when the spend cannot be weighed: none loaded, no weight or no k, crossing not seen or before since (the spend's start). */
function estimate(own: readonly Sample[], n: number, crossed: (n: number) => number | null, burn: Burn | null, k: number | null, err: number, t: number, quota: QuotaKey, since: number | null): Estimate {
  const v = own[n - 1]![QUOTAS[quota].used]!;
  if (err === 0) return [v, 0];
  if (v >= 100) return [100, METER_ERR];
  if (!burn || !k || k <= 0) return [v, METER_ERR];
  const from = crossed(n);
  if (from === null || (since !== null && from < since)) return [v, METER_ERR];
  const a = upperBound(burn.ts, from),
    b = Math.max(a, upperBound(burn.ts, t));
  if (burn.bad[b]! > burn.bad[a]!) return [v, METER_ERR];
  return [Math.min((v === 0 ? 0 : v - METER_BASE) + k * (burn.pct[b]! - burn.pct[a]!), v + 0.5), err];
}

const weighed = (spend: readonly UsageRecord[] | null, w5: Weights5 | null, acct: string | null): Burn | null =>
  spend && w5 && Object.keys(w5).length
    ? burnOf(
        spend.filter((r) => acct === null || r.acct === acct),
        w5,
      )
    : null;

/** Live estimate at t of one account from its meter rows (oldest first) and spend; k = the 7d/5h ratio, read for "7d" only; err = EST_ERR of its platform. null without a reading at or before t. */
export function liveUsed(rows: readonly Sample[], spend: readonly UsageRecord[] | null, w5: Weights5 | null, k: number | null, err: number, t: number, { quota = "5h", since = null }: LiveOptions = {}): Estimate | null {
  const own = rows.filter((r) => r.t <= t && r[QUOTAS[quota].used] != null);
  return own.length ? estimate(own, own.length, crossings(own, quota), weighed(spend, w5, own.at(-1)!.acct ?? null), quota === "7d" ? k : 1, err, t, quota, since) : null;
}

export const byAcct = <T extends { acct?: string | null }>(items: Iterable<T>): Map<string | null, T[]> => {
  const out = new Map<string | null, T[]>();
  for (const x of items) {
    const mine = out.get(x.acct ?? null);
    if (mine) mine.push(x);
    else out.set(x.acct ?? null, [x]);
  }
  return out;
};

/** Every reading of every account with its live estimate, + one row per account at `now` when its newest reading is older. spend null = none loaded: the bare readings. */
export function liveRows(rows: readonly Sample[], spend: readonly UsageRecord[] | null, w5Of: (acct: string | null) => Weights5 | null, kOf: (acct: string | null) => number | null, platform: Platform, now: number, since: number | null = null): LiveRow[] {
  const err = EST_ERR[platform],
    mine = byAcct(spend ?? []),
    out: LiveRow[] = [];
  for (const [acct, unsorted] of byAcct(rows)) {
    const own = [...unsorted].sort((a, b) => a.t - b.t),
      burn = weighed(spend && (mine.get(acct) ?? []), w5Of(acct), null),
      k = kOf(acct);
    const read = { "5h": own.filter((r) => r.used5 != null), "7d": own.filter((r) => r.used7 != null) },
      at = { "5h": 0, "7d": 0 },
      crossed = { "5h": crossings(read["5h"], "5h"), "7d": crossings(read["7d"], "7d") };
    const est = (quota: QuotaKey, n: number, t: number): Estimate => estimate(read[quota], n, crossed[quota], burn, quota === "7d" ? k : 1, err, t, quota, since);
    const fill = (r: LiveRow, t: number, n5: number, n7: number): void => {
      if (n5) {
        r.meter5 = read["5h"][n5 - 1]!.used5!;
        [r.used5, r.err5] = est("5h", n5, t);
      }
      if (n7) {
        r.meter7 = read["7d"][n7 - 1]!.used7!;
        [r.used7, r.err7] = est("7d", n7, t);
      }
    };
    let past: Sample | null = null,
      n5 = 0,
      n7 = 0; // the newest reading at or before now, and how many carry each quota by then
    for (const r of own) {
      const live: LiveRow = { ...r };
      if (r.used5 != null) at["5h"]++;
      if (r.used7 != null) at["7d"]++;
      fill(live, r.t, r.used5 != null ? at["5h"] : 0, r.used7 != null ? at["7d"] : 0);
      if (r.t <= now) {
        past = r;
        n5 = at["5h"];
        n7 = at["7d"];
      }
      out.push(live);
    }
    if (!past || past.t >= now) continue;
    const r: LiveRow = { t: now, read_t: past.t, platform, acct, used5: null, reset5: null, used7: null, reset: null, ...(past.no5h ? { no5h: true } : {}), ...(past.win7 != null ? { win7: past.win7 } : {}), ...(past.plan != null ? { plan: past.plan } : {}) };
    const use5 = !past.no5h && n5 > 0 && sameSeries(read["5h"][n5 - 1]!, past) ? n5 : 0,
      use7 = n7 > 0 && sameSeries(read["7d"][n7 - 1]!, past) ? n7 : 0;
    fill(r, now, use5, use7);
    if (use5) r.reset5 = read["5h"][use5 - 1]!.reset5 ?? null;
    if (use7) {
      const last = read["7d"][use7 - 1]!;
      r.reset = last.reset ?? null;
      if (last.scoped != null) r.scoped = last.scoped;
    }
    out.push(r);
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---- forecast

/** full: used >= 100. short: under MIN_RATE_SPAN_S of readings (just reset or refilled). idle: rate <= 0. out: runs out before the reset. lasts: the reset comes first. */
export type ForecastStatus = "full" | "short" | "idle" | "out" | "lasts";
/** t, used, err = the newest reading; t0, u0, err0 = the base the rate is measured from; rate %/h; out = run-out time; at_reset = % projected at the reset, at most 100. */
export type Forecast = { acct: string | null; quota: QuotaKey; used: number; t: number; reset: number | null; t0: number; u0: number; err: number | null; err0: number | null; rate: number | null; out: number | null; at_reset: number | null; status: ForecastStatus };

/** Run-out forecast of one account's quota at its recent rate. Base = the newest reading of this span (lastSpan) at least rateS old, else the span's first. null without a reading. */
export function forecast(rows: readonly LiveRow[], acct: string | null, quota: QuotaKey, rateS: number = RATE_S[quota]): Forecast | null {
  const { used, reset } = QUOTAS[quota],
    errOf = (r: LiveRow): number | null => (quota === "5h" ? r.err5 : r.err7) ?? null;
  const own = rows.filter((r) => (r.acct ?? null) === acct && r[used] != null),
    last = own.at(-1);
  if (!last) return null;
  const span = lastSpan(own, quota) as LiveRow[],
    base = span.findLast((r) => r.t <= last.t - rateS) ?? span[0]!,
    u = last[used]!,
    u0 = base[used]!,
    end = last[reset] ?? null;
  const f = { acct, quota, used: u, t: last.t, reset: end, t0: base.t, u0, err: errOf(last), err0: errOf(base), rate: null, out: null, at_reset: null };
  if (u >= 100) return { ...f, status: "full" };
  if (last.t - base.t < MIN_RATE_SPAN_S) return { ...f, status: "short" };
  const perS = (u - u0) / (last.t - base.t),
    rate = Math.max(0, perS * 3600); // a noise dip below the base reading is idle, not a negative rate
  if (perS <= 0) return { ...f, rate, status: "idle", at_reset: u };
  const out = last.t + (100 - u) / perS;
  return end !== null && out >= end ? { ...f, rate, out, status: "lasts", at_reset: Math.min(100, u + perS * (end - last.t)) } : { ...f, rate, out, status: "out" };
}

// ---- the 7d/5h ratio

/** k = 7 d % per 5 h %: value = sum d7 / sum d5 over n 5 h windows, lo / hi = p10 / p90 of the per-window ratios. */
export type Ratio = { value: number; lo: number; hi: number; n: number };

/** k's value when it was measured, else null: the one reader of a stored or computed ratio. */
export const kValue = (k: Partial<Ratio> | null | undefined): number | null => (k && (k.n ?? 0) > 0 && num(k.value) && k.value > 0 ? k.value : null);

/** Quantile of sorted values, linear between the two nearest (inclusive method). */
function quantile(v: readonly number[], p: number): number {
  const x = p * (v.length - 1),
    i = Math.min(Math.floor(x), v.length - 1);
  return v[i]! + (x - i) * ((v[i + 1] ?? v[i]!) - v[i]!);
}
function ratioOf(d: readonly (readonly [d5: number, d7: number])[]): Ratio | null {
  if (!d.length) return null;
  const ks = d.map(([d5, d7]) => d7 / d5).sort((a, b) => a - b);
  return { value: d.reduce((s, x) => s + x[1], 0) / d.reduce((s, x) => s + x[0], 0), lo: quantile(ks, 0.1), hi: quantile(ks, 0.9), n: d.length };
}
/** Meter rows -> k per account and over all of them. A window counts from a 5 h rise of WINDOW_RATIO_MIN_D5 on; a span of both quotas is one window. */
export function windowRatios(rows: readonly Sample[]): { by: Map<string | null, Ratio>; pooled: Ratio | null } {
  const by = new Map<string | null, Ratio>(),
    all: [number, number][] = [];
  for (const [acct, unsorted] of byAcct(rows.filter((r) => r.used5 != null && r.used7 != null && r.reset5 != null))) {
    const spans: Sample[][] = [];
    for (const r of [...unsorted].sort((a, b) => a.t - b.t)) {
      const span = spans.at(-1);
      if (span && sameSpan(r, span.at(-1)!, "5h") && sameSpan(r, span.at(-1)!, "7d")) span.push(r);
      else spans.push([r]);
    }
    const d = spans.map((s): [number, number] => [s.at(-1)!.used5! - s[0]!.used5!, s.at(-1)!.used7! - s[0]!.used7!]).filter(([d5, d7]) => d5 >= WINDOW_RATIO_MIN_D5 && d7 >= 0),
      k = ratioOf(d);
    if (k) by.set(acct, k);
    all.push(...d);
  }
  return { by, pooled: ratioOf(all) };
}

// ---- 7 d projection

/** The windows in force at one time, hours left in each; a window over or not started reads 0 % used (5 h: none left of it, h5 0). has5 false = plan has no 5 h window. */
export type Windows = { used7: number; h7: number; used5: number; h5: number; has5?: boolean };
export type Projection = {
  k: number | null;
  k_n: number;
  r5: number | null;
  r5_hi: number | null; // 5 h rate %/h and its upper bound from the reading errors
  target7: number | null;
  cap7: number | null;
  clamp7: number | null; // %/h that ends the week at 100; 7 d % the 5 h windows still let through; min(left, cap7) per hour
  pace_added7: number | null;
  at_reset7: number | null;
  full_at7: number | null;
  now7: number | null; // at the present rate: 7 d % added by the reset, the total there (at most 100), when it is full, %/h
  surplus: boolean;
  bind5: boolean; // even the upper rate leaves quota unused; the 5 h window fills before it resets
};

/** The windows in force at now, from an account's newest reading of each quota and its early long-window reset (null = none): the one place that decides whether a window is over. reset = the long-window end that counts. */
export function windowsAt(r7: LiveRow, r5: LiveRow | undefined, resetAt: number | null, now: number): Windows & { reset: number | null; open7: boolean; open5: boolean; has5: boolean; win7_s: number } {
  const win7_s = windowS(r7, "7d"),
    has5 = !r7.no5h,
    r5Same = has5 && r5 && sameSeries(r7, r5) ? r5 : undefined,
    reset = resetAt !== null && resetAt > now ? resetAt : (r7.reset ?? null),
    end5 = r5Same?.reset5 ?? null,
    open7 = reset !== null && reset > now,
    open5 = has5 && end5 !== null && end5 > now;
  return { reset, open7, open5, has5, win7_s, used7: open7 ? r7.used7! : 0, h7: (open7 ? Math.max(reset - now, 1) : win7_s) / 3600, used5: open5 ? r5Same!.used5! : 0, h5: open5 ? (end5 - now) / 3600 : 0 };
}

/** 7 d % added by the reset at a 5 h rate, each 5 h window capped at 100 %. */
const added7 = (k: number, w: Windows, rate: number): number => k * ((w.h5 > 0 ? Math.min(max0(100 - w.used5), max0(rate) * Math.min(w.h5, w.h7)) : 0) + (max0(w.h7 - w.h5) / H5) * Math.min(100, H5 * max0(rate)));

/** When 7 d is full at that rate; null = not before the reset. */
function fullAt7(k: number, w: Windows, rate: number, now: number): number | null {
  const end = now + w.h7 * 3600,
    before = (t: number): number | null => (t < end ? t : null);
  let need = (100 - w.used7) / k;
  if (need <= 0) return before(now);
  if (rate <= 0) return null;
  let start = now;
  if (w.h5 > 0) {
    const h = Math.min(w.h5, w.h7),
      got = Math.min(max0(100 - w.used5), rate * h);
    if (need <= got) return before(now + (need / rate) * 3600);
    need -= got;
    start += h * 3600;
    if (h < w.h5) return null;
  }
  for (; start < end; start += H5 * 3600) {
    const got = Math.min(100, rate * Math.min(H5, (end - start) / 3600));
    if (need <= got) return before(start + (need / rate) * 3600);
    need -= got;
  }
  return null;
}

/** Pace of one account from its windows, its 5 h forecast, k and the 24 h rate of the long meter (%/h). Plans without a 5 h window project from r7 alone with no 5 h clamp. */
export function projection(w: Windows, fc5: Forecast | null, k: Partial<Ratio> | null | undefined, r7: number | null, now: number, canSurplus: boolean): Projection {
  const left7 = max0(100 - w.used7);
  if (w.has5 === false) {
    const out: Projection = { k: null, k_n: 0, r5: null, r5_hi: null, target7: left7 / w.h7, cap7: null, clamp7: null, pace_added7: null, at_reset7: null, full_at7: null, now7: null, surplus: false, bind5: false };
    if (r7 === null) return out;
    const rate = max0(r7),
      added = rate * w.h7,
      end = now + w.h7 * 3600,
      full = left7 <= 0 ? (now < end ? now : null) : rate > 0 && now + (left7 / rate) * 3600 < end ? now + (left7 / rate) * 3600 : null;
    Object.assign(out, { pace_added7: added, at_reset7: Math.min(100, w.used7 + added), full_at7: full, now7: rate, surplus: canSurplus && w.used7 < 100 && added < left7 });
    return out;
  }
  const kv = kValue(k),
    r5 = fc5?.rate ?? null;
  const hours = fc5 ? (fc5.t - fc5.t0) / 3600 : 0,
    r5_hi = r5 === null ? null : hours > 0 ? r5 + ((fc5!.err ?? METER_ERR) + (fc5!.err0 ?? METER_ERR)) / hours : r5;
  const out: Projection = { k: kv, k_n: k?.n ?? 0, r5, r5_hi, target7: left7 / w.h7, cap7: null, clamp7: null, pace_added7: null, at_reset7: null, full_at7: null, now7: null, surplus: false, bind5: w.h5 > 0 && (w.used5 >= 100 || (r5 !== null && r5 * w.h5 >= 100 - w.used5)) };
  if (kv === null) return out;
  out.cap7 = kv * ((w.h5 > 0 ? max0(100 - w.used5) : 0) + (100 * max0(w.h7 - w.h5)) / H5);
  const deliverable = Math.min(left7, out.cap7);
  out.clamp7 = deliverable / w.h7;
  const r24 = r7 === null ? null : r7 / kv,
    rates = [r5, r24].filter(num);
  if (!rates.length) return out;
  const rate = max0(Math.max(...rates)),
    added = added7(kv, w, rate);
  Object.assign(out, { pace_added7: added, at_reset7: Math.min(100, w.used7 + added), full_at7: fullAt7(kv, w, rate, now), now7: added / w.h7 });
  out.surplus = canSurplus && w.used7 < 100 && w.used5 < 100 && [r5_hi, r24].filter(num).every((r) => added7(k!.hi ?? kv, w, r) < deliverable);
  return out;
}
