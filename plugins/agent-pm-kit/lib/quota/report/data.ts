// SPDX-License-Identifier: MIT
// Data behind the report page: what each pool's charts draw, the conversation rows, the tab list, and the one object the page script reads (its keys are that script's, page/page.js).
// Input: the pools of ../pool.ts. No HTML; texts come from the Texts argument.
import { effective } from "../../config.ts";
import { CODEX_FREE, type QuotaKey } from "../../platform/codex-usage.ts";
import { DEFAULT_PLATFORM, FABLE_ALLOWANCE_PCT, QUOTAS, bootBand, lowerBound, planOf, ratioBand, sameWindow, type Platform, type Policies, type Sample, type UsageRecord } from "../lib.ts";
import type { Forecast } from "../meter.ts";
import { OTHER_LOCAL_SHARE, OUTLIER_K, RATIO_MIN_DPCT, TREND_SPAN_S, type Flag, type FlagKind, type Weight } from "../numeric.ts";
import { MIN_DOLLARS, estimate, group, modelSpend, ownerShares, termsOf, type Marked, type OwnerShare, type Pool, type PoolForecast, type Term } from "../pool.ts";
import { ownerMarks, PLATFORM_MARK, type Mark } from "./icons.ts";
import { fill, plain } from "./fill.ts";
import type { TextKey, Texts } from "./text.ts";

type Acct = string | null;
type Per<T> = Record<QuotaKey, T>;
const per = <T>(f: (quota: QuotaKey) => T): Per<T> => ({ "5h": f("5h"), "7d": f("7d") });
const sum = (v: Iterable<number>): number => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
const mtok = (recs: readonly UsageRecord[]): number => sum(recs.map((r) => sum(r.tokens))) / 1e6;
/** $ of a conversation, as a compensated sum: costs are multiples of half a millionth $, so in a plain one the order of the records decides the 6th digit, the one kept. */
function usdOf(recs: readonly UsageRecord[]): number {
  let s = 0,
    lost = 0;
  for (const { usd } of recs) {
    const x = usd ?? 0,
      next = s + x;
    lost += Math.abs(s) >= Math.abs(x) ? s - next + x : x - next + s;
    s = next;
  }
  return s + lost;
}
const hourOf = (t: number): number => Math.floor(t / 3600) * 3600;
const rounded = (v: number, digits: number): number => Number(v.toFixed(digits));
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Values per owner -> an object keyed as JSON writes the owner (null -> "null"). */
const byOwner = <T>(accts: readonly Acct[], f: (acct: Acct) => T): Record<string, T> => Object.fromEntries(accts.map((ac) => [String(ac), f(ac)]));

// ---- constants of the page

export const FAMILIES = ["opus", "fable", "haiku", "sonnet"]; // Claude's hue slots 1-4, never by rank
const HUES = Array.from({ length: 7 }, (_, i) => `--d${i + 1}`); // slots of any other model, in order of first appearance
const OTHER_HUE = "--mu";
export const TREND_MIN_PTS = 3; // per run (hourly) or unflagged hours (time of day); fewer: no trend line, the legend says why
export const QUOTA_MIN_PTS = 2; // readings a quota line needs
const TREND_GRID = 60; // points per run: enough for a smooth 720 px path
const TOD_GRID = 97; // 0..24 h every 15 min; the first and the last are the same instant, so the closed wrap is checkable
const DAY_H = 24;
export const GEOMETRY = { H: 220, PAD_L: 52, PAD_R: 16, PAD_T: 14, PAD_B: 34, MIN_W: 420 }; // px; under MIN_W an hour bar or a time label no longer fits
/** HOURLY_YMAX_Q: the hourly axis ends at this quantile of the drawn values, those above it are marked at the top edge: one near-zero trend spike set the axis to $10000 (a 7 d row had q95 35.8, max 4711).
 *  PCT_HEADROOM: air above the highest value. RESET_PAD: share of the span right of the latest point, so a reset stays off the border. TOD_DAYS: days with a hue of their own (+ "older" = 8 entries). EST_FLOOR: estimates below it show as "<0.01 %". */
const rules = () => ({ TREND_MIN_PTS, QUOTA_MIN_PTS, PCT_HEADROOM: 0.1, HOURLY_YMAX_Q: 0.95, RESET_PAD: 0.02, TOD_DAYS: 7, TZ_DEFAULT: ZONES[0], MIN_ACCT_INTERVALS: effective("delegation-orchestrator")["fit.min_intervals"] as number, EST_FLOOR });
const EST_FLOOR = 0.01;
export const RANGE_PRESETS: readonly (readonly [key: string, seconds: number | null])[] = [
  ["24h", 86400],
  ["3d", 3 * 86400],
  ["7d", 7 * 86400],
  ["30d", 30 * 86400],
  ["all", null],
];
const defaultRange = (): Per<string> => effective("delegation-orchestrator")["report.default_range"];

/** Page time zones, the first is the default; local = this machine's here, the browser's in the page script. */
export const ZONES = ["local", "utc", "pt"] as const;
export type Zone = (typeof ZONES)[number];
const PACIFIC_HOUR = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", hour: "2-digit", hourCycle: "h23" });
const HOUR_IN: Readonly<Record<Zone, (t: number) => number>> = { local: (t) => new Date(t * 1000).getHours(), utc: (t) => new Date(t * 1000).getUTCHours(), pt: (t) => Number(PACIFIC_HOUR.format(t * 1000)) };
const localDay = (t: number): string => {
  const d = new Date(t * 1000),
    two = (v: number): string => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

// ---- quota lines and forecasts

export const flagName = ({ t }: Texts, kind: FlagKind): string => t(`flag_${kind}`);
export const flagWhy = ({ t }: Texts, f: Flag): string => (f.rule === "bound" ? t("why_bound", { du: f.du, hi: f.hi, share: OTHER_LOCAL_SHARE, upper: f.upper! }) : t("why_resid", { r: f.du - f.pred, k: OUTLIER_K, sigma: f.sigma! }));

type Point = [t: number, used: number];
export type Line = { ser: { a: Acct; cls: string; win: Point[][] }[]; fable: { a: Acct; win: Point[][] }[]; caps: [pct: number, label: string][]; flags: [t1: number, used: number, kind: FlagKind, acct: Acct, tip: string, t0: number][] };

/** One owner's readings as runs of one quota window, each cut to the vertices of its step line: a changed value, and the run's last reading (~30x fewer points than the log). */
function steps(rows: readonly Sample[], value: "used5" | "used7" | "fable7", reset: "reset5" | "reset"): Point[][] {
  const runs: Sample[][] = [];
  for (const r of rows) {
    if (r[value] == null) continue;
    const run = runs.at(-1);
    if (run && sameWindow(r[reset], run.at(-1)![reset])) run.push(r);
    else runs.push([r]);
  }
  return runs.map((run) => run.filter((r, i) => i === 0 || i === run.length - 1 || r[value] !== run[i - 1]![value]).map((r): Point => [r.t, r[value]!]));
}

/** Used % of one quota per owner; on 7 d also Fable's share and its cap. A flagged stretch sits at its owner's reading nearest its end. */
export function lineData(texts: Texts, rows: readonly Sample[], quota: QuotaKey, marked: readonly Marked[] = []): Line {
  const { used, reset } = QUOTAS[quota],
    accts = [...new Set(rows.map((r) => r.acct ?? null))],
    own = new Map(accts.map((ac) => [ac, rows.filter((r) => (r.acct ?? null) === ac)]));
  const fable = quota === "7d" ? accts.map((a) => ({ a, win: steps(own.get(a)!, "fable7", reset) })).filter((f) => f.win.length) : [];
  const read = new Map(
    accts
      .filter((ac) => ac !== null)
      .map((ac) => [
        ac as Acct,
        own
          .get(ac)!
          .filter((r) => r[used] != null)
          .sort((a, b) => a.t - b.t),
      ]),
  );
  const times = new Map([...read].map(([ac, rs]) => [ac, rs.map((r) => r.t)]));
  const flags = marked.flatMap(({ t0, t1, flag, acct }): Line["flags"] => {
    const mine = read.get(acct);
    if (!mine?.length) return [];
    const next = lowerBound(times.get(acct)!, t1),
      before = mine[lowerBound(times.get(acct)!, mine[Math.max(next - 1, 0)]!.t)]!,
      near = next < mine.length && mine[next]!.t - t1 < Math.abs(before.t - t1) ? mine[next]! : before; // a tie goes to the earlier one
    return [[t1, near[used]!, flag.kind, acct, texts.t("flag_tip_k", { kind: flagName(texts, flag.kind), why: flagWhy(texts, flag) }), t0]];
  });
  return { ser: accts.map((a, i) => ({ a, cls: `s${i + 1}`, win: steps(own.get(a)!, used, reset) })), fable, caps: fable.length ? [[FABLE_ALLOWANCE_PCT, texts.t("fable_cap", { v: FABLE_ALLOWANCE_PCT })]] : [], flags };
}

/** End of a forecast's drawn line [t, %], null without one: 7 d its reset, 5 h the run-out at 100 % or the reset. */
export function forecastEnd(f: Forecast): Point | null {
  if (f.quota === "5h" && f.status === "out") return [f.out!, 100];
  return (f.quota === "7d" || f.status === "lasts" || f.status === "idle") && f.reset !== null && f.at_reset !== null ? [f.reset, f.at_reset] : null;
}
export const rateText = ({ t }: Texts, f: Forecast): string => (f.rate === null ? "" : t("fc_rate", { r: f.rate, h: (f.t - f.t0) / 3600 }));
export type ForecastRow = { acct: Acct; quota: QuotaKey; st: Forecast["status"]; t: number; u: number; t0: number; reset: number | null; out: number | null; et: number | null; eu: number | null; rt: string };
export const forecastRows = (texts: Texts, fcs: readonly PoolForecast[]): ForecastRow[] =>
  fcs.map((f) => {
    const end = forecastEnd(f);
    return { acct: f.acct, quota: f.quota, st: f.status, t: f.t, u: f.used, t0: f.t0, reset: f.reset, out: f.out, et: end?.[0] ?? null, eu: end?.[1] ?? null, rt: rateText(texts, f) };
  });

// ---- $/% by hour. Fits are %/$, as the rise is the noisy whole number and linear in spend; shown is the inverse

const inverse = (v: number): number => (v > 0 ? 1 / v : Infinity);
/** %/$ with its band -> $/%; a bound at or below 0 is unbounded. */
export const perPct = ([w, lo, hi]: Weight): Weight => [inverse(w), inverse(hi), inverse(lo)];
type Curve = (number | null)[];
/** 4 digits, below a pixel at any chart height; null = no value or unbounded. */
const curve = (v: readonly (number | null)[]): Curve => v.map((x) => (x === null || x === Infinity ? null : rounded(x, 4)));

/** $/% and the band the +-1 rounding of the rise allows, from 1 % on; hi null = unbounded. */
export type HourPoint = [t: number, usd: number, du: number, ratio: number | null, lo: number | null, hi: number | null];
const hourPoint = (t: number, usd: number, du: number): HourPoint => [t, rounded(usd, 4), du, ...(du < 1 ? ([null, null, null] as const) : ([rounded(usd / du, 4), rounded(usd / (du + 1), 4), du > 1 ? rounded(usd / (du - 1), 4) : null] as const))];

type Hour = { t: number; usd: number; du: number };
type Flagged = Readonly<Record<number, FlagKind>>;
export type HourlyData = { pts: [...HourPoint, kind: FlagKind | ""][]; runs: [n: number, grid: number[] | Curve, fit: Curve | null, lo: Curve | null, hi: Curve | null][]; window: number };
/** $/% over time, each point at the middle of its hour. A flagged hour is drawn but not fitted; a gap longer than the kernel starts a new run. Evaluated over the whole period: the kernel is local, so the page may clip it to a range. */
export function hourlyData(hours: readonly Hour[], flagged: Flagged = {}, window = 3600): HourlyData {
  const runs: Hour[][] = [];
  for (const h of hours) {
    if (flagged[h.t]) continue;
    const run = runs.at(-1);
    if (run && h.t - run.at(-1)!.t <= TREND_SPAN_S) run.push(h);
    else runs.push([h]);
  }
  return {
    pts: hours.map((h) => [...hourPoint(h.t, h.usd, h.du), flagged[h.t] ?? ""]),
    window,
    runs: runs.map((run) => {
      const at = run.map((h) => h.t + window / 2),
        first = at[0]!,
        last = at.at(-1)!;
      if (run.length < TREND_MIN_PTS) return [run.length, [first, last], null, null, null];
      const grid = Array.from({ length: TREND_GRID }, (_, i) => first + ((last - first) * i) / (TREND_GRID - 1)),
        b = ratioBand(
          at,
          run.map((h) => h.usd),
          run.map((h) => h.du),
          grid,
        );
      return [run.length, curve(grid), curve(b.fit), curve(b.lo), curve(b.hi)];
    }),
  };
}

export type TodData = { pts: [...HourPoint, day: number][]; days: string[]; ndays: number; ntr: number; n_all: number; trend: Record<Zone, [grid: Curve, fit: Curve, lo: Curve, hi: Curve] | null> };
/** $/% folded onto the time of day, over the whole period. The trend smooths %/$ (linear in the rounding noise, so unbiased) and is inverted; one per time zone, as the fold moves with it; null where fewer than two clock hours lie within the kernel. day = index of the point's local date in days (newest first), -1 without a ratio. */
export function todData(hours: readonly Hour[], flagged: Flagged = {}): TodData {
  const fitted = hours.filter((h) => !flagged[h.t]),
    days = [...new Set(hours.filter((h) => h.du >= 1).map((h) => localDay(h.t)))].sort().reverse();
  const grid = Array.from({ length: TOD_GRID }, (_, i) => (DAY_H * i) / (TOD_GRID - 1)),
    inverted = (v: Curve): Curve => curve(v.map((x) => (x === null ? null : inverse(x))));
  const trend = (zone: Zone): TodData["trend"][Zone] => {
    if (fitted.length < TREND_MIN_PTS) return null;
    const at = fitted.map((h) => HOUR_IN[zone](h.t) + 0.5),
      clock = [...new Set(at)],
      span = TREND_SPAN_S / 3600;
    // one clock hour inside the kernel gives no slope: the fit is then pulled towards 0 %/$ away from that hour, a false peak in $/% -> not drawn
    const drawn = grid.map(
        (g) =>
          clock.filter((c) => {
            const d = Math.abs(c - g) % DAY_H;
            return Math.min(d, DAY_H - d) < span;
          }).length >= 2,
      ),
      shown = (v: Curve): Curve => inverted(v.map((x, i) => (drawn[i] ? x : null)));
    const b = bootBand(
      at,
      fitted.map((h) => h.du / h.usd),
      fitted.map((h) => h.usd),
      grid,
      { span, period: DAY_H },
    );
    return [curve(grid), shown(b.fit), shown(b.hi), shown(b.lo)];
  };
  return { pts: hours.map((h) => [...hourPoint(h.t, h.usd, h.du), h.du >= 1 ? days.indexOf(localDay(h.t)) : -1]), days: days.map((d) => d.slice(5)), ndays: new Set(fitted.map((h) => localDay(h.t))).size, ntr: fitted.length, n_all: hours.length, trend: { local: trend("local"), utc: trend("utc"), pt: trend("pt") } };
}

// ---- spend by model

export type Hue = [model: string, cssVar: string];
/** Claude families keep their own slots in a Claude pool; elsewhere, and across pools, a model's slot is its order of first appearance, so a new one never repaints an older one. Past the slots: one "other". */
export function modelHues({ t }: Texts, recs: readonly UsageRecord[], platform: Platform | "all"): Hue[] {
  if (platform === DEFAULT_PLATFORM) return FAMILIES.flatMap((f, i): Hue[] => (recs.some((r) => r.fam === f) ? [[f, `--m${i + 1}`]] : []));
  const models = [...new Set([...recs].sort((a, b) => a.t - b.t).map((r) => r.fam))];
  return [...models.slice(0, HUES.length).map((m, i): Hue => [m, HUES[i]!]), ...(models.length > HUES.length ? [[t("sp_other"), OTHER_HUE] as Hue] : [])];
}

type Stack = [hour: number, values: (number | null)[]][];
export type Stacks = { mtok?: Stack; usd?: Stack; est?: Stack };
/** Per hour and hue: MTok of every response, $ of the priced ones, and with a pool its 5 h estimate (null: a model without a usable weight, that hour is not drawn). */
export function hourStacks({ t }: Texts, recs: readonly UsageRecord[], hues: readonly Hue[], pool?: Pool): Stacks {
  const names = hues.map(([m]) => m),
    slot = (m: string): string => (names.includes(m) ? m : t("sp_other"));
  const stack = <T>(items: Iterable<readonly [hour: number, model: string, item: T]>, value: (items: T[]) => number | null): Stack => {
    const hours = new Map<number, Map<string, T[]>>();
    for (const [h, model, item] of items) {
      const by = hours.get(h) ?? new Map<string, T[]>(),
        mine = by.get(slot(model)) ?? [];
      mine.push(item);
      by.set(slot(model), mine);
      hours.set(h, by);
    }
    return [...hours]
      .sort((a, b) => a[0] - b[0])
      .map(([h, by]) => [
        h,
        names.map((m) => {
          const v = by.has(m) ? value(by.get(m)!) : 0;
          return v === null ? null : rounded(v, 4);
        }),
      ]);
  };
  const entry = (r: UsageRecord) => [hourOf(r.t), r.fam, r] as const;
  return {
    mtok: stack(recs.map(entry), (rs) => sum(rs.map((r) => sum(r.tokens) / 1e6))),
    usd: stack(recs.filter((r) => r.usd !== null && !(r.fam in CODEX_FREE)).map(entry), (rs) => sum(rs.map((r) => r.usd!))),
    ...(pool && {
      est: stack(
        [...pool.terms.hour].flatMap(([h, terms]) => terms.map((x) => [h, x.fam, x] as const)),
        (terms: Term[]) => estimate(pool.ctx, "5h", terms).value,
      ),
    }),
  };
}

export type ModelBar = { fam: string; usd: number; share: number; e5: number | null; e7: number | null };
/** Priced models by $, each with its share and what its whole spend is worth of each quota. */
export function modelBars({ recs, terms, ctx }: Pool): ModelBar[] {
  const paid = modelSpend(
      recs.filter((r) => !(r.fam in CODEX_FREE)),
      0,
    ).filter((m) => (m.usd ?? 0) > 0),
    all = sum(paid.map((m) => m.usd!)),
    est = (quota: QuotaKey, fam: string) =>
      estimate(
        ctx,
        quota,
        terms.total.filter((x) => x.fam === fam),
      ).value;
  return paid.map(({ model, usd }) => ({ fam: model, usd: usd!, share: usd! / all, e5: est("5h", model), e7: est("7d", model) }));
}

// ---- conversations

/** [value, why, [[model, samples]]] per owner: the page script's form of an OwnerShare. */
type PackedShares = Record<string, [value: number | null, why: string, few: [string, number][]]>;
type HourBin = [hour: number, usd: number, priced: 0 | 1, mtok: number, models: string[], owners: [acct: Acct, five: PackedShares[string], week: PackedShares[string]][]];
/** One conversation = one session file. min: samples a weight needs, for the reason text of a missing share. seg: how an owner is named; multi: name it, as the pool has several. bins add up per owner and window, for the date filter. */
export type Conversation = { platform: Platform; models: string[]; project: string; name: string; usd: number; priced: boolean; mtok: number; shares: Per<OwnerShare[]>; bins: HourBin[]; multi: boolean; seg: "acct" | "grp"; min: number };

const packed = (shares: readonly OwnerShare[]): PackedShares => Object.fromEntries(shares.map((s) => [String(s.acct), [s.value === null ? null : rounded(s.value, 8), s.why ?? "", Object.entries(s.few)]]));
const NAME_MAX = 80; // characters of a conversation's name

export function conversations({ platform, recs, sessions, accts, ctx }: Pick<Pool, "platform" | "recs" | "sessions" | "accts" | "ctx">): Conversation[] {
  const by = group(recs, (r) => r.path),
    shares = (rs: readonly UsageRecord[]): Per<OwnerShare[]> => {
      const terms = termsOf(rs);
      return per((q) => ownerShares(ctx, q, terms));
    };
  const facts = (rs: readonly UsageRecord[]) => ({ models: [...new Set(rs.map((r) => r.fam))], usd: usdOf(rs), priced: rs.some((r) => r.usd !== null), mtok: mtok(rs) });
  return [...by].map(([file, rs]) => {
    const s = sessions.get(file)!,
      bins = [...group(rs, (r) => hourOf(r.t))]
        .sort((a, b) => a[0] - b[0])
        .map(([h, hrs]): HourBin => {
          const f = facts(hrs),
            own = shares(hrs),
            five = packed(own["5h"]),
            week = packed(own["7d"]);
          return [h, rounded(f.usd, 6), f.priced ? 1 : 0, rounded(f.mtok, 6), f.models, own["5h"].map(({ acct }) => [acct, five[String(acct)]!, week[String(acct)]!])];
        });
    return { platform, ...facts(rs), project: s.project, name: [...(s.title || s.prompt || s.id).trim().split(/\s+/).join(" ")].slice(0, NAME_MAX).join(""), shares: shares(rs), bins, multi: accts.length > 1, seg: platform === "antigravity" ? "grp" : "acct", min: ctx.min };
  });
}

/** Estimate % as a table text (it may hold entities). */
export const pctText = ({ t }: Texts, v: number | null): string => (v === null ? t("qm_none") : v < EST_FLOOR ? t("qm_small") : `${v.toFixed(2)} %`);
/** One owner's share as a table text: its %, or why there is none; a lacking model is named with its own count, so "0 / 20" is never read as the platform's. */
export function shareText(texts: Texts, { value, why, few }: OwnerShare, k: number): string {
  const { t } = texts,
    lacking = Object.entries(few);
  if (why === null) return pctText(texts, value);
  if (why !== "few") return t(`conv_${why}`);
  return lacking.length ? t("conv_few", { items: lacking.map(([m, n]) => t("conv_few_m", { m, n, k })).join(t("sep")) }) : t("conv_band");
}
/** Every owner's share as plain characters, never summed across owners. */
export const sharesText = (texts: Texts, c: Conversation, quota: QuotaKey): string => c.shares[quota].map((s) => (c.multi ? fill(plain(texts.t(`${c.seg}_seg`)), { a: String(s.acct) }) : "") + plain(shareText(texts, s, c.min))).join(plain(texts.t("seg_sep")));
/** Most $ first, then most MTok: the order of every conversation list. */
export const bySpend = (a: { usd: number; mtok: number }, b: { usd: number; mtok: number }): number => b.usd - a.usd || b.mtok - a.mtok;
const conversationData = (texts: Texts, rows: readonly Conversation[]) =>
  [...rows].sort(bySpend).map((c) => ({
    p: c.platform,
    proj: c.project,
    name: c.name,
    multi: c.multi,
    seg: c.seg,
    nonadd: 0,
    models: c.models,
    usd: rounded(c.usd, 6),
    priced: c.priced ? 1 : 0,
    mtok: rounded(c.mtok, 6),
    p5: sharesText(texts, c, "5h"),
    p7: sharesText(texts, c, "7d"),
    bins: c.bins,
  }));
/** Bars and totals in MTok: there are conversations and none has a price, so every $ would be 0. */
export const inTokens = (views: readonly View[]): boolean => {
  const rows = views.flatMap((v) => v.conversations);
  return rows.length > 0 && !rows.some((c) => c.priced);
};

// ---- pools and tabs

/** Pool id on the page: the platform, or claude:<plan key>. */
export const poolKey = ({ platform, plan }: Pick<Pool, "platform" | "plan">): string => (platform === DEFAULT_PLATFORM ? `${platform}:${plan}` : platform);

/** One pool with everything the page draws from it; block = its part of the page script's data. */
export type View = { key: string; pool: Pool; hues: Hue[]; conversations: Conversation[]; block: PoolBlock };
export type PoolBlock = ReturnType<typeof poolBlock>;

function poolBlock(texts: Texts, pool: Pool, hues: readonly Hue[], rows: readonly Conversation[], now: number) {
  const { platform, accts, hours } = pool,
    preset = defaultRange();
  const hourly = per((q) => byOwner(accts, (ac) => hourlyData(hours[q].series.get(ac) ?? [], hours[q].flagged.get(ac))));
  const tod = per((q) =>
    byOwner(accts, (ac) =>
      todData(
        (hours[q].series.get(ac) ?? []).map((h) => ({ t: h.t, usd: h.usdNow, du: h.du })),
        hours[q].flagged.get(ac),
      ),
    ),
  ); // at today's limits: the fold pools all history
  return {
    ranges: per((q) => ({ def: preset[q], first: pool.rows.find((r) => r[QUOTAS[q].used] != null)?.t ?? (pool.since || pool.rows[0]?.t || now) })),
    accts,
    icons: byOwner(accts, (ac): Mark[] => ownerMarks(platform, ac)),
    line: { used5: lineData(texts, pool.rows, "5h", hours["5h"].marked), used7: lineData(texts, pool.rows, "7d", hours["7d"].marked) },
    fc: forecastRows(texts, pool.forecasts),
    hourly,
    platform,
    tod,
    fams: hues.map(([m]) => m),
    cols: hues.map(([, c]) => c),
    spend: hourStacks(texts, pool.recs, hues, pool),
    models: modelBars(pool),
    conv: conversationData(texts, rows),
  };
}
export function viewOf(texts: Texts, pool: Pool, now: number): View {
  const hues = modelHues(texts, pool.recs, pool.platform),
    rows = conversations(pool);
  return { key: poolKey(pool), pool, hues, conversations: rows, block: poolBlock(texts, pool, hues, rows, now) };
}

const PLATFORM_NAMES: Readonly<Record<Platform, string>> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" }; // also the order of the tabs
export const platformName = (p: Platform): string => PLATFORM_NAMES[p];
const TIERS = ["max20x", "max5x", "pro"]; // Claude plans, largest first; other names after them
const TIER = /^([A-Za-z]+)[\s_-]*(\d+x)$/;
/** Plan key as a badge: "max5x" -> "max 5x"; another value as given. */
export const tierText = (plan: string | null): string => {
  const m = TIER.exec(plan ?? "");
  return m ? `${m[1]!.toLowerCase()} ${m[2]}` : (plan ?? "");
};
export const planLabel = (plan: string): string => {
  const text = TIER.test(plan) ? tierText(plan) : plan.toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const ALL_TAB = "all";
/** tier: badge of its mark. The first tab, All, holds every pool of the others. */
export type Tab = { key: string; label: string; marks: Mark[]; tier: string; views: View[]; all: boolean };
/** All, then one tab per pool with a reading or a record: platforms in order, Claude plans by tier; an unknown plan last, numbered, never by its account id. */
export function tabsOf({ t }: Texts, views: readonly View[], pol: Policies): Tab[] {
  const UNKNOWN = "unknown-",
    rank = (plan: string): number => {
      const i = TIERS.indexOf(plan);
      return i < 0 ? TIERS.length : i;
    },
    order = Object.keys(PLATFORM_NAMES);
  const live = views.filter((v) => v.pool.rows.length || v.pool.recs.length).map((view) => ({ view, platform: view.pool.platform, plan: view.pool.plan, unknown: view.pool.plan.startsWith(UNKNOWN) && planOf(pol, view.pool.plan.slice(UNKNOWN.length)) === null }));
  live.sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform) || Number(a.unknown) - Number(b.unknown) || rank(a.plan) - rank(b.plan) || byText(a.plan, b.plan));
  let n = 0;
  const tabs = live.map(({ view, platform, plan, unknown }): Tab => {
    const name = platformName(platform),
      claude = platform === DEFAULT_PLATFORM,
      tier = unknown ? t("tab_unknown", { n: ++n }) : planLabel(plan);
    return { key: view.key, label: claude ? t("tab_plan", { p: name, tier }) : name, marks: [PLATFORM_MARK[platform]], tier: claude && !unknown ? tierText(plan) : "", views: [view], all: false };
  });
  return [{ key: ALL_TAB, label: t("tab_all"), marks: [...new Set(tabs.flatMap((x) => x.marks))], tier: "", views: live.map((x) => x.view), all: true }, ...tabs];
}

// ---- the page script's object

const SCRIPT_KEYS = [
  "no_samples",
  "no_spend",
  "nochart_few",
  "nochart_nostep",
  "leg_older",
  "leg_days",
  "leg_mean",
  "leg_other",
  "leg_outlier",
  "leg_fable7",
  "flag_other",
  "flag_outlier",
  "qm_hour_gap",
  "now",
  "leg_fc",
  "fc_end_out",
  "fc_end_at",
  "fc_reset",
  "key_used",
  "key_fc",
  "key_run",
  "key_rst",
  "key_cap",
  "key_hour",
  "key_trend",
  "leg_now",
  "leg_band",
  "leg_off",
  "lbl_used",
  "mb_usd",
  "mb_share",
  "mb_none",
  "mb_win5",
  "mb_win7",
  "h_conv_bars",
  "aria_conv_bars",
  "h_conv_bars_tok",
  "aria_conv_bars_tok",
  "conv_open",
  "conv_other",
  "conv_empty",
  "conv_nonadd",
  "conv_unp",
  "conv_free",
  "conv_band",
  "leg_other_sess",
  "qm_none",
  "cd_all",
  "cd_shown",
  "acct_seg",
  "grp_seg",
  "conv_few",
  "conv_few_m",
  "conv_bar_tip",
  "conv_other_tip",
  "sep",
  "seg_sep",
  "pt_tip",
] as const satisfies readonly TextKey[];
/** Texts the page script shows. Constants are filled in here; the {name} fields left are the script's to fill. */
export function scriptTexts({ t }: Texts): Record<string, string> {
  const some = (key: TextKey, fields: Record<string, string | number>): string => t(key).replace(/\{(\w+)(?::[^}]+)?\}/g, (field, name: string) => (name in fields ? fill(field, fields) : field));
  const none = t("trend_none"),
    min = TREND_MIN_PTS,
    span = TREND_SPAN_S / 3600;
  return {
    ...Object.fromEntries(SCRIPT_KEYS.map((k) => [k, t(k)])),
    nochart_none: t("nochart_none", { m: MIN_DOLLARS }),
    leg_trend: t("leg_trend", { h: span }),
    notrend_few: some("notrend_few", { none, min, span }),
    notrend_nostep: some("notrend_nostep", { none, floor: RATIO_MIN_DPCT }),
    notrend_tod: some("notrend_tod", { none, min }),
    leg_tod_trend: some("leg_tod_trend", { h: span }),
    shown: t("rng_shown"),
    mean_tip: t("mean_tip_js"),
    qm_small: plain(t("qm_small")),
  };
}

/** The All tab's own part: stacks of every pool's models, ranges from the earliest pool, every forecast (the right edge reaches every reset). */
function allBlock(texts: Texts, views: readonly View[]) {
  const recs = views.flatMap((v) => v.pool.recs),
    hues = modelHues(texts, recs, ALL_TAB),
    preset = defaultRange();
  return { ranges: per((q) => ({ def: preset[q], first: Math.min(...views.map((v) => v.block.ranges[q].first)) })), fc: views.flatMap((v) => v.block.fc), accts: [], icons: {}, platform: ALL_TAB, fams: hues.map(([m]) => m), cols: hues.map(([, c]) => c), spend: hourStacks(texts, recs, hues) };
}

export type PageData = ReturnType<typeof pageData>;
/** top: conversations drawn before the rest folds into one bar. */
export function pageData(texts: Texts, tabs: readonly Tab[], now: number, top = 15) {
  const live = tabs[0]!.views;
  return { now, geom: GEOMETRY, rules: rules(), presets: RANGE_PRESETS, T: scriptTexts(texts), pools: Object.fromEntries(live.map((v) => [v.key, v.block])), tabs: Object.fromEntries(tabs.map((x) => [x.key, { pools: x.views.map((v) => v.key), tok: inTokens(x.views) }])), all: allBlock(texts, live), conv_top: top };
}
