// SPDX-License-Identifier: MIT
// Hourly history.js, conv-recent.js and conv/YYYY-MM.js writer for the quota report page.
// Reuses pool.ts, dispatch-cost.ts and live-data.ts directly; no second version of any calculation.
// Conversation titles live in ConvRow only (conv-recent.js / conv/YYYY-MM.js), never in history.js; no e-mail addresses anywhere.
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../../lockfile.ts";
import { docsPaths } from "../../paths.ts";
import { antigravityPrices } from "../../platform/antigravity-usage.ts";
import { thenPerNow } from "../level.ts";
import { CODEX_FREE, CODEX_PRICE, type QuotaKey } from "../../platform/codex-usage.ts";
import { readLedger } from "../../project-docs/project.ts";
import { PLATFORMS } from "../../routing/accounts.ts";
import { LEGACY, readRows } from "../../routing/log.ts";
import { STAGES, measure, medianOf, normPath, type Dispatched, type Stage } from "../dispatch-cost.ts";
import { DEFAULT_PLATFORM, LOCAL, bootBand, fit, nameOf, planOf, policies, type Platform, type Policies, type Sample, type Scope, type UsageRecord, windowS } from "../lib.ts";
import { TREND_SPAN_S, type FlagKind, type Weight } from "../numeric.ts";
import { CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, PRICE, VERSION_PRICE } from "../parse.ts";
import { COND_MAX, POOL_DEFAULTS, estimate, faultOf, group, loadRun, spendGroups, termsOf, type Excluded, type Pool, type PoolOptions } from "../pool.ts";
import type { Banded, ConvDay, ConvMonth, ConvRecent, ConvRow, DaySpend, Dispatches, Exclusion, History, HistoryAccount, Level, Machine, ModelSpend, ModelWeight, PlanAnalysis, Price, QuotaAnalysis, Run, Schema, TokenTypes, Unusable } from "./data-files.ts";
import { LIVE_SCHEMA, accountName, buildRuns, formatDataScript, planDisplay, planLabel, platformName, readConvMonths, readDataGen, reportDataDir } from "./live-data.ts";

export const HISTORY_SCHEMA: Schema = LIVE_SCHEMA;
export const BY_HOUR_MIN_DAYS = 2;
const RECENT_DAYS = 6; // ConvRecent covers today and the 6 days before it (7 days)
const TITLE_MAX = 80;
const TOKEN_MIN = 0.05; // MTok a token-type fit column needs
const TREND_MIN_PTS = 3;
const TOD_GRID = 97; // 0..24 h every 15 min
const DAY_H = 24;
const TIERS = ["max20x", "max5x", "pro"];
const SCOPES: readonly Scope[] = ["main", "subagent", "delegated", "guardian", "probe"];
const PARTS = ["lookup", "brief", ...STAGES, "total"] as const;
type PartKey = (typeof PARTS)[number];
type Part = { tok: number; usd: number | null };

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sum = (v: Iterable<number>): number => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
const poolKey = ({ platform, plan }: Pick<Pool, "platform" | "plan">): string => (platform === DEFAULT_PLATFORM ? `${platform}:${plan}` : platform);

type Curve = (number | null)[];
const rounded = (v: number, digits: number): number => Number(v.toFixed(digits));
const inverse = (v: number): number => (v > 0 ? 1 / v : Infinity);
const curve = (v: readonly (number | null)[]): Curve => v.map((x) => (x === null || x === Infinity ? null : rounded(x, 4)));

/** Periodic LOWESS + bootstrap band of $/% folded onto local time of day; null when fewer than TREND_MIN_PTS hours or fewer than two clock hours lie inside the kernel. */
export function todTrend(hours: readonly { t: number; usd: number; du: number }[]): [grid: Curve, fit: Curve, lo: Curve, hi: Curve] | null {
  if (hours.length < TREND_MIN_PTS) return null;
  const grid = Array.from({ length: TOD_GRID }, (_, i) => (DAY_H * i) / (TOD_GRID - 1)),
    inverted = (v: Curve): Curve => curve(v.map((x) => (x === null ? null : inverse(x))));
  const at = hours.map((h) => new Date(h.t * 1000).getHours() + 0.5),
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
    hours.map((h) => h.du / h.usd),
    hours.map((h) => h.usd),
    grid,
    { span, period: DAY_H },
  );
  return [curve(grid), shown(b.fit), shown(b.hi), shown(b.lo)];
}

/** Compensated sum of one $ of the records, so float order never drifts. */
function usdOf(recs: readonly UsageRecord[], of: (r: UsageRecord) => number | null = (r) => r.usd): number {
  let s = 0,
    lost = 0;
  for (const r of recs) {
    const x = of(r) ?? 0,
      next = s + x;
    lost += Math.abs(s) >= Math.abs(x) ? s - next + x : x - next + s;
    s = next;
  }
  return s + lost;
}
const pad2 = (n: number): string => String(n).padStart(2, "0");
export const localDay = (t: number): string => {
  const d = new Date(t * 1000);
  return `${String(d.getFullYear()).padStart(4, "0")}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number),
    dt = new Date(y!, m! - 1, d! + n);
  return `${String(dt.getFullYear()).padStart(4, "0")}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}
const toBanded = ([value, lo, hi]: Weight): Banded => ({ value, lo, hi });
const nonEmpty = (runs: Run[]): Run[] | null => (runs.length ? runs : null);

function modelSpendsOf(recs: readonly UsageRecord[]): ModelSpend[] {
  const byModel = new Map<string, { recs: UsageRecord[]; paid: boolean; tokens: number }>();
  for (const r of recs) {
    const tok = sum(r.tokens),
      m = byModel.get(r.fam) ?? { recs: [], paid: false, tokens: 0 };
    m.recs.push(r);
    m.tokens += tok;
    if (r.usd !== null) m.paid = true;
    byModel.set(r.fam, m);
  }
  return [...byModel].map(([model, m]): ModelSpend => ({ model, usd: m.paid ? usdOf(m.recs) : null, mtok: m.tokens / 1e6 })).sort((a, b) => Number(a.usd === null) - Number(b.usd === null) || (b.usd ?? 0) - (a.usd ?? 0) || b.mtok - a.mtok || byText(a.model, b.model));
}

function mapFlag(kind: FlagKind | undefined): Exclusion | null {
  return kind === "other" ? "other_machine" : kind === "outlier" ? "outlier" : null;
}

function mapExclusion(e: Excluded): Exclusion {
  if (e.flag) return e.flag.kind === "other" ? "other_machine" : "outlier";
  if (e.tag === "left") return "unpriced";
  if (e.tag === "spend") return "low_spend";
  if (e.tag === "nostep") return "no_step";
  return e.detail?.includes("reset") ? "reset" : "gap";
}

function unitPrices(p: Platform, model: string, now: number): Partial<Record<string, number>> | null {
  if (p === DEFAULT_PLATFORM) {
    const r = PRICE[model];
    return r ? { input: r[0], output: r[1], cache_read: r[2], cache_write_5m: r[0] * CACHE_WRITE_5M_MULT, cache_write_1h: r[0] * CACHE_WRITE_1H_MULT } : null;
  }
  if (p === "codex") {
    const r = CODEX_PRICE[model]?.[0];
    return r ? { input: r[0], output: r[1], cache_read: r[2] } : null;
  }
  const r = antigravityPrices(now)[model];
  return r ? { input: r[0], output: r[1], cache_read: r[2], ...(r[3] > 0 ? { cache_write_5m: r[3] } : {}) } : null;
}

/** Per-model median quota $ (it is multiplied with the model's weight) of delegated sessions whose dominant priced model is that model (ties by name). */
function delegatedTaskUsd(pool: Pool): Map<string, number> {
  const byModel = new Map<string, number[]>();
  for (const [file, rs] of group(pool.recs, (r) => r.path)) {
    const s = pool.sessions.get(file);
    if (s?.scope !== "delegated") continue;
    const perModel = new Map<string, UsageRecord[]>();
    for (const r of rs) {
      if (r.usd === null || r.fam in CODEX_FREE) continue;
      const list = perModel.get(r.fam);
      if (list) list.push(r);
      else perModel.set(r.fam, [r]);
    }
    let topModel: string | null = null,
      topUsd = 0;
    for (const [m, list] of perModel) {
      const u = usdOf(list, (r) => r.quotaUsd);
      if (u > topUsd || (u === topUsd && u > 0 && topModel !== null && m < topModel)) {
        topModel = m;
        topUsd = u;
      }
    }
    if (topModel !== null && topUsd > 0) {
      const vals = byModel.get(topModel);
      if (vals) vals.push(topUsd);
      else byModel.set(topModel, [topUsd]);
    }
  }
  const out = new Map<string, number>();
  for (const [m, vals] of byModel) {
    const med = medianOf(vals);
    if ("median" in med) out.set(m, med.median);
  }
  return out;
}

function buildQuotaAnalysis(pool: Pool, quota: QuotaKey, taskUsd: ReadonlyMap<string, number>): QuotaAnalysis {
  const fitData = pool.fits[quota],
    min = pool.ctx.min,
    models = [...new Set(pool.recs.map((r) => r.fam))].sort(byText);

  const weights: ModelWeight[] = [];
  const free: QuotaAnalysis["free"] = [];
  for (const model of models) {
    const kind = pool.ctx.kinds[model] ?? "priced";
    if (kind === "free") {
      const c = pool.free[quota],
        samples = c?.n ?? 0;
      if (!c?.w) {
        free.push({ model, per_mtok: null, unusable: samples < min ? "few" : "zero", samples, needed: min });
      } else if (c.rule === "keep") {
        free.push({ model, per_mtok: toBanded(c.w), unusable: null, samples, needed: min });
      } else {
        const fault = faultOf(c.w);
        free.push({ model, per_mtok: fault ? null : toBanded(c.w), unusable: fault, samples, needed: min });
      }
      continue;
    }
    if (kind === "unpriced") {
      weights.push({ model, pct_per_usd: null, unusable: "unpriced", task_usd: null, samples: 0, needed: min });
      continue;
    }
    const samples = fitData.samples[model] ?? 0,
      raw = fitData.fit.res[model];
    let pct_per_usd: Banded | null = null,
      unusable: Unusable | null = null;
    if (!raw) {
      unusable = "few";
    } else {
      const fault = faultOf(raw);
      if (fault) unusable = fault;
      else pct_per_usd = toBanded(raw);
    }
    weights.push({ model, pct_per_usd, unusable, task_usd: taskUsd.get(model) ?? null, samples, needed: min });
  }

  // Clock hours across all accounts of the pool, oldest first.
  const hoursData = pool.hours[quota],
    hours: QuotaAnalysis["hours"] = [],
    unflagged: { t: number; usd: number; du: number }[] = [];
  const daysByHour = new Map<number, Set<string>>();
  for (const [acct, series] of hoursData.series) {
    const flagged = hoursData.flagged.get(acct) ?? {};
    for (const h of series) {
      const excl = mapFlag(flagged[h.t]);
      hours.push({ t: h.t, account: String(acct ?? ""), usd: h.usd, pct: h.du, excluded: excl });
      if (excl === null) {
        unflagged.push({ t: h.t, usd: h.usdNow, du: h.du });
        const hr = new Date(h.t * 1000).getHours(),
          set = daysByHour.get(hr) ?? new Set<string>();
        set.add(localDay(h.t));
        daysByHour.set(hr, set);
      }
    }
  }
  hours.sort((a, b) => a.t - b.t || byText(a.account, b.account));

  // Periodic LOWESS + bootstrap band smoothed over neighbouring hours via todTrend; null when days < BY_HOUR_MIN_DAYS or todTrend gives no band.
  const trend = todTrend(unflagged);
  const by_hour: QuotaAnalysis["by_hour"] = [];
  for (let hour = 0; hour < 24; hour++) {
    const days = daysByHour.get(hour)?.size ?? 0;
    if (!days) continue;
    let usd_per_pct: Banded | null = null;
    if (days >= BY_HOUR_MIN_DAYS && trend) {
      const idx = hour * 4 + 2, // TOD_GRID = 97 -> grid[4*hour + 2] = hour + 0.5
        val = trend[1][idx],
        lo = trend[2][idx],
        hi = trend[3][idx];
      if (val != null && lo != null && hi != null) usd_per_pct = { value: val, lo, hi };
    }
    by_hour.push({ hour, usd_per_pct, days, needed: BY_HOUR_MIN_DAYS });
  }

  const totalUsd = sum(unflagged.map((h) => h.usd)),
    totalDu = sum(unflagged.map((h) => h.du));
  const usd_per_pct = totalDu > 0 ? totalUsd / totalDu : null;

  const excluded = pool.excluded
    .filter((e) => e.window === quota)
    .sort((a, b) => a.t0 - b.t0 || a.t1 - b.t1 || byText(String(a.acct ?? ""), String(b.acct ?? "")))
    .map((e) => ({ from: e.t0, to: e.t1, account: String(e.acct ?? ""), usd: e.usd, pct: e.du, why: mapExclusion(e) }));

  return {
    length: windowS(pool.rows.at(-1), quota),
    weights,
    free,
    by_hour,
    usd_per_pct,
    hours,
    fit: { intervals: fitData.fit.n, rms_pct: fitData.fit.rms, excluded },
  };
}

function buildTokenTypes(pool: Pool, now: number): TokenTypes | null {
  const model = pool.ctx.ref;
  if (!model) return null;
  const entry = pool.tokens[model],
    samples = entry?.n ?? 0,
    needed = pool.ctx.min;
  if (!entry || samples < needed) return { model, samples, needed, identified: false, types: [] };
  const { res, cond } = fit(entry.ivs, { minDollars: TOKEN_MIN }),
    rows = Object.entries(res),
    identified = rows.length > 0 && cond !== null && cond < COND_MAX && rows.every(([, w]) => w[1] > 0),
    five = pool.fits["5h"].fit.res[model]?.[0],
    unit = unitPrices(pool.platform, model, now);
  const types: TokenTypes["types"] = [];
  for (const [k, w] of rows) {
    const u = unit?.[k];
    if (five === undefined || u === undefined) continue;
    types.push({ type: k as TokenTypes["types"][number]["type"], pct_per_mtok: toBanded(w), expected: five * u });
  }
  return { model, samples, needed, identified, types };
}

function buildLevels(pool: Pool): Level[] {
  const lists = [...pool.levels.values()].filter((l) => l.length > 0);
  if (!lists.length) return [];
  const chosen = lists.find((l) => l.length > 1) ?? lists[0]!;
  return chosen.map((l): Level => ({ from: l.from === -Infinity ? null : Math.trunc(l.from), factor: l.factor, samples: l.n }));
}

function buildPlanAnalysis(pool: Pool, pol: Policies, now: number): PlanAnalysis {
  const UNKNOWN = "unknown-",
    unknown = pool.platform === DEFAULT_PLATFORM && pool.plan.startsWith(UNKNOWN) && planOf(pol, pool.plan.slice(UNKNOWN.length)) === null,
    name = pool.platform === DEFAULT_PLATFORM ? (unknown ? null : `${platformName(DEFAULT_PLATFORM)} ${planLabel(pool.plan)}`) : platformName(pool.platform);
  const accounts = [...new Set([...pool.accts, ...pool.recs.map((r) => r.acct)])].filter((a): a is string => a !== null).sort(byText);
  const taskUsd = delegatedTaskUsd(pool);
  const byScope = spendGroups(pool.recs, (r) => pool.sessions.get(r.path)!.scope),
    filesByScope = group(new Set(pool.recs.map((r) => r.path)), (f) => pool.sessions.get(f)!.scope);
  const kinds: PlanAnalysis["kinds"] = SCOPES.filter((k) => byScope.has(k)).map((kind) => {
    const g = byScope.get(kind)!;
    return { kind, usd: g.usd, mtok: g.tok / 1e6, sessions: filesByScope.get(kind)!.length };
  });
  return {
    id: poolKey(pool),
    name,
    platform: pool.platform,
    accounts,
    five: buildQuotaAnalysis(pool, "5h", taskUsd),
    week: buildQuotaAnalysis(pool, "7d", taskUsd),
    levels: buildLevels(pool),
    token_types: buildTokenTypes(pool, now),
    kinds,
  };
}

const isStage = (key: PartKey): key is Stage => (STAGES as readonly string[]).includes(key);
function partOf(d: Dispatched, key: PartKey): Part | null {
  if (key === "lookup") return d.A;
  if (key === "brief") return d.B_tok === null ? null : { tok: d.B_tok, usd: null };
  return key === "total" ? d.D : (d.cost?.stages?.[key] ?? null);
}
const settled = (ds: readonly Dispatched[], key: PartKey): Part[] => ds.flatMap((d) => (d.running && (key === "total" || isStage(key)) ? [] : (partOf(d, key) ?? [])));

/** Existing ledger files of every project root named in the routing log, deduplicated; independent of cwd. */
export function ledgersFromRoutingLog(routingLogFile?: string): string[] {
  const seen = new Set<string>(),
    out: string[] = [];
  for (const r of readRows(routingLogFile)) {
    const root = r.project;
    if (!root || root === LEGACY) continue;
    const ledger = docsPaths(root).ledger,
      key = normPath(ledger);
    if (seen.has(key)) continue;
    seen.add(key);
    if (fs.existsSync(ledger)) out.push(ledger);
  }
  return out;
}

function buildDispatches(pools: readonly Pool[], ledger: string | readonly string[] | null): Dispatches | null {
  const rawList = ledger === null ? [] : typeof ledger === "string" ? [ledger] : [...ledger];
  const seenFiles = new Set<string>(),
    ledgers: string[] = [];
  for (const f of rawList) {
    const key = normPath(f);
    if (seenFiles.has(key) || !fs.existsSync(f)) continue;
    seenFiles.add(key);
    ledgers.push(f);
  }
  if (!ledgers.length) return null;
  const claude = pools.filter((p) => p.platform === DEFAULT_PLATFORM && (p.rows.length || p.recs.length));
  if (!claude.length) return null;
  const allRecs = claude.flatMap((p) => p.recs),
    files = new Set(allRecs.map((r) => r.path)),
    sessions = new Map(claude.flatMap((p) => [...p.sessions])),
    rows = ledgers.flatMap((f) => readLedger(f)),
    seenIds = new Set<string>(),
    ds = measure(rows, { recs: allRecs, sessions }).filter((d) => {
      if (!files.has(d.pm) || seenIds.has(d.id)) return false;
      seenIds.add(d.id);
      return true;
    });
  if (!ds.length) return null;
  const inStages = sum(STAGES.flatMap((s) => settled(ds, s).map((x) => x.tok)));
  const stages: Dispatches["stages"] = PARTS.map((stage) => {
    const parts = settled(ds, stage),
      m = medianOf(parts.map((x) => x.tok)),
      u = medianOf(parts.flatMap((x) => x.usd ?? []));
    return {
      stage,
      count: m.n,
      median_tokens: "median" in m ? m.median : null,
      median_usd: "median" in u ? u.median : null,
      token_share: isStage(stage) && inStages ? (sum(parts.map((x) => x.tok)) / inStages) * 100 : null,
    };
  });
  return { count: ds.length, stages };
}

function buildPrices(pools: readonly Pool[], now: number): Price[] {
  const seen = new Set<string>(),
    out: Price[] = [];
  const present = new Set(pools.filter((p) => p.rows.length || p.recs.length).map((p) => p.platform));
  const add = (model: string, input: number, output: number, cache_read: number, cache_write_5m: number | null, cache_write_1h: number | null): void => {
    if (seen.has(model)) return;
    seen.add(model);
    out.push({ model, input, output, cache_read, cache_write_5m, cache_write_1h });
  };
  for (const p of PLATFORMS) {
    if (!present.has(p)) continue;
    if (p === "claude") for (const [m, [i, o, cr]] of [...Object.entries(PRICE), ...Object.entries(VERSION_PRICE)]) add(m, i, o, cr, i * CACHE_WRITE_5M_MULT, i * CACHE_WRITE_1H_MULT);
    else if (p === "codex") for (const [m, [[i, o, cr]]] of Object.entries(CODEX_PRICE)) add(m, i, o, cr, null, null);
    else if (p === "antigravity") for (const [m, [i, o, cr, cw5]] of Object.entries(antigravityPrices(now))) add(m, i, o, cr, cw5 > 0 ? cw5 : null, null);
  }
  return out;
}

function buildMachines(pools: readonly Pool[]): Machine[] {
  const merged = new Map<string, { usd: number; responses: number; last: number }>();
  for (const p of pools)
    for (const r of p.recs) {
      const name = p.sessions.get(r.path)!.machine,
        prev = merged.get(name) ?? { usd: 0, responses: 0, last: 0 };
      prev.usd += r.usd ?? 0;
      prev.responses++;
      prev.last = Math.max(prev.last, r.t);
      merged.set(name, prev);
    }
  return [...merged].map(([name, m]): Machine => ({ name: name === LOCAL ? null : name, usd: m.usd, responses: m.responses, last: m.last ? Math.trunc(m.last) : null })).sort((a, b) => Number(a.name !== null) - Number(b.name !== null) || byText(a.name ?? "", b.name ?? ""));
}

export type HistoryBuildOptions = {
  pol?: Policies;
  ledger?: string | readonly string[] | null;
  gen?: number;
  aliasOf?: (acct: string) => string | null;
};

/** Builds the History payload from already-loaded pools. Pure except for optional ledger read. */
export function buildHistoryData(pools: readonly Pool[], now: number, opts: HistoryBuildOptions = {}): History {
  const pol = opts.pol ?? policies(),
    aliasOf = opts.aliasOf ?? ((a) => nameOf(a)),
    today = localDay(now),
    gen = opts.gen ?? Math.floor(now);

  // Earliest timestamp across all records and readings.
  let minT = Infinity;
  for (const p of pools) {
    for (const r of p.recs) if (r.t < minT) minT = r.t;
    for (const r of p.rows) if (r.t < minT) minT = r.t;
  }
  const since = Number.isFinite(minT) ? localDay(minT) : null;

  // Group readings and records per (platform, account).
  const acctData = new Map<string, { platform: Platform; id: string; rows: Sample[]; recs: UsageRecord[] }>();
  const slot = (platform: Platform, id: string) => {
    const key = `${platform}\0${id}`,
      cur = acctData.get(key) ?? { platform, id, rows: [], recs: [] };
    acctData.set(key, cur);
    return cur;
  };
  for (const p of pools) {
    for (const r of p.rows) if (r.acct) slot(p.platform, r.acct).rows.push(r);
    for (const r of p.recs) if (r.acct) slot(p.platform, r.acct).recs.push(r);
  }

  const accounts: HistoryAccount[] = [...acctData.values()]
    .flatMap(({ platform, id, rows, recs }): HistoryAccount[] => {
      rows.sort((a, b) => a.t - b.t);
      const five = buildRuns(rows, "5h"),
        week = buildRuns(rows, "7d"),
        fable = platform === DEFAULT_PLATFORM ? nonEmpty(buildRuns(rows, "7d", "fable7")) : null,
        hasTokens = recs.some((r) => sum(r.tokens) > 0);
      if (!five.length && !week.length && !fable && !hasTokens) return [];
      const byDay = new Map<string, UsageRecord[]>();
      for (const r of recs) {
        const day = localDay(r.t);
        if (day >= today) continue; // today comes from live.js
        const list = byDay.get(day);
        if (list) list.push(r);
        else byDay.set(day, [r]);
      }
      const days: DaySpend[] = [...byDay].sort(([a], [b]) => byText(a, b)).map(([day, list]): DaySpend => ({ day, models: modelSpendsOf(list) }));
      return [
        {
          id,
          name: accountName(platform, id, aliasOf(id)),
          plan: planDisplay(platform, pol, id),
          platform,
          five,
          week,
          fable,
          days,
        },
      ];
    })
    .sort((a, b) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform) || byText(a.name, b.name) || byText(a.id, b.id));

  const UNKNOWN = "unknown-",
    rank = (plan: string): number => {
      const i = TIERS.indexOf(plan);
      return i < 0 ? TIERS.length : i;
    };
  const livePools = pools
    .filter((p) => p.rows.length || p.recs.length)
    .sort((a, b) => {
      const au = a.platform === DEFAULT_PLATFORM && a.plan.startsWith(UNKNOWN) && planOf(pol, a.plan.slice(UNKNOWN.length)) === null,
        bu = b.platform === DEFAULT_PLATFORM && b.plan.startsWith(UNKNOWN) && planOf(pol, b.plan.slice(UNKNOWN.length)) === null;
      return PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform) || Number(au) - Number(bu) || rank(a.plan) - rank(b.plan) || byText(a.plan, b.plan);
    });
  const plans = livePools.map((p) => buildPlanAnalysis(p, pol, now));

  return {
    schema: HISTORY_SCHEMA,
    kind: "history",
    gen,
    since,
    accounts,
    plans,
    dispatches: buildDispatches(pools, opts.ledger ?? null),
    prices: buildPrices(pools, now),
    machines: buildMachines(pools),
  };
}

// ---- conversations: conv-recent.js and conv/YYYY-MM.js

const cleanTitle = (raw: string): string => [...raw.trim().split(/\s+/).join(" ")].slice(0, TITLE_MAX).join("");

const rowTotals = (row: ConvRow): { usd: number; mtok: number } => {
  let usd = 0,
    mtok = 0;
  for (const d of row.days) {
    usd += d.usd ?? 0;
    mtok += d.mtok;
  }
  return { usd, mtok };
};
const sortConvRows = (rows: ConvRow[]): ConvRow[] =>
  rows.sort((a, b) => {
    const x = rowTotals(a),
      y = rowTotals(b);
    return y.usd - x.usd || y.mtok - x.mtok || byText(a.id, b.id);
  });

export type ConvFiles = { recent: ConvRecent; months: ConvMonth[] };

/** Builds ConvRecent (last 7 days) and ConvMonth[] (every month with records, running month included). */
export function buildConvFiles(pools: readonly Pool[], now: number, gen: number = Math.floor(now)): ConvFiles {
  const today = localDay(now),
    from = addDays(today, -RECENT_DAYS),
    allRows: ConvRow[] = [];

  for (const pool of pools) {
    for (const [file, rs] of group(pool.recs, (r) => r.path)) {
      const s = pool.sessions.get(file)!;
      const byKey = new Map<string, { day: string; account: string; model: string; recs: UsageRecord[]; paid: boolean; tokens: number }>();
      for (const r of rs) {
        const day = localDay(r.t),
          account = String(r.acct ?? ""),
          model = r.fam,
          key = `${day}\0${account}\0${model}`,
          cur = byKey.get(key) ?? { day, account, model, recs: [], paid: false, tokens: 0 };
        cur.recs.push(r);
        cur.tokens += sum(r.tokens);
        if (r.usd !== null) cur.paid = true;
        byKey.set(key, cur);
      }
      const days: ConvDay[] = [...byKey.values()]
        .map((g): ConvDay => {
          const levels = pool.levels.get(g.account) ?? [],
            byLimit = [...group(g.recs, (r) => thenPerNow(levels, r.t))].map(([ratio, recs]) => ({ ratio, terms: termsOf(recs) }));
          // what it used then: the weights are of today's limits, a day before a change of the limits had others
          const share = (quota: QuotaKey): number | null =>
            byLimit.reduce<number | null>((total, { ratio, terms }) => {
              const { value } = estimate(pool.ctx, quota, terms);
              return total === null || value === null ? null : total + value * ratio;
            }, 0);
          return {
            day: g.day,
            account: g.account,
            model: g.model,
            usd: g.paid ? usdOf(g.recs) : null,
            mtok: g.tokens / 1e6,
            share_five: share("5h"),
            share_week: share("7d"),
          };
        })
        .sort((a, b) => byText(a.day, b.day) || byText(a.account, b.account) || byText(a.model, b.model));

      allRows.push({
        id: s.id,
        platform: pool.platform,
        kind: s.scope,
        project: s.project || null,
        title: cleanTitle(s.title || s.prompt || s.id),
        days,
      });
    }
  }

  const recentRows: ConvRow[] = [],
    byMonth = new Map<string, ConvRow[]>();
  for (const row of allRows) {
    const recDays = row.days.filter((d) => d.day >= from);
    if (recDays.length) recentRows.push({ ...row, days: recDays });
    const monthGroups = group(row.days, (d) => d.day.slice(0, 7));
    for (const [month, mDays] of monthGroups) {
      const list = byMonth.get(month) ?? [];
      list.push({ ...row, days: mDays });
      byMonth.set(month, list);
    }
  }

  const recent: ConvRecent = { schema: HISTORY_SCHEMA, kind: "conv-recent", gen, from, rows: sortConvRows(recentRows) };
  const months: ConvMonth[] = [...byMonth].sort(([a], [b]) => byText(a, b)).map(([month, rows]): ConvMonth => ({ schema: HISTORY_SCHEMA, kind: "conv", gen, month, rows: sortConvRows(rows) }));
  return { recent, months };
}

// ---- file writer

function readConvMonthPayload(file: string): ConvMonth | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const comma = text.indexOf(", "),
    end = text.lastIndexOf(");");
  if (comma < 0 || end <= comma) return null;
  try {
    const parsed = JSON.parse(text.slice(comma + 2, end)) as ConvMonth;
    return parsed && parsed.kind === "conv" && Array.isArray(parsed.rows) ? parsed : null;
  } catch {
    return null;
  }
}

export type HistoryWriteOptions = {
  dataDir?: string;
  poolOpts?: PoolOptions;
  pools?: readonly Pool[];
  pol?: Policies;
  ledger?: string | readonly string[] | null;
  aliasOf?: (acct: string) => string | null;
  out?: (line: string) => void;
};

export type WriteHistoryResult = {
  historyFile: string;
  recentFile: string;
  writtenMonths: string[];
  unchangedMonths: string[];
  /** Existing month files on disk whose sources are no longer present; left untouched (never deleted). */
  keptMonths: string[];
  history: History;
  conv: ConvFiles;
};

/** Builds and atomically writes conv/YYYY-MM.js (changed only), conv-recent.js, then history.js last. Never deletes an existing month file whose sources are gone. */
export async function writeHistoryFiles(now: number = Date.now() / 1000, opts: HistoryWriteOptions = {}): Promise<WriteHistoryResult> {
  const dataDir = opts.dataDir ?? reportDataDir(),
    convDir = path.join(dataDir, "conv"),
    historyFile = path.join(dataDir, "history.js"),
    recentFile = path.join(dataDir, "conv-recent.js"),
    pools = opts.pools ?? (await loadRun(opts.poolOpts ?? POOL_DEFAULTS)),
    ledger = opts.ledger === undefined ? ledgersFromRoutingLog() : opts.ledger;

  // Monotonic gen on the writing day.
  const prevHistoryGen = readDataGen(historyFile),
    prevRecentGen = readDataGen(recentFile),
    baseGen = Math.floor(now),
    maxPrev = Math.max(prevHistoryGen ?? -1, prevRecentGen ?? -1),
    gen = maxPrev >= baseGen ? maxPrev + 1 : baseGen;

  const conv = buildConvFiles(pools, now, gen),
    history = buildHistoryData(pools, now, { ...(opts.pol ? { pol: opts.pol } : {}), ledger, gen, ...(opts.aliasOf ? { aliasOf: opts.aliasOf } : {}) });

  fs.mkdirSync(convDir, { recursive: true });

  const existingMonths = new Set(readConvMonths(dataDir)),
    builtMonths = new Set(conv.months.map((m) => m.month)),
    writtenMonths: string[] = [],
    unchangedMonths: string[] = [],
    keptMonths: string[] = [];

  // 1. Month files first; rewrite only when rows changed.
  for (const m of conv.months) {
    const file = path.join(convDir, `${m.month}.js`),
      prev = readConvMonthPayload(file);
    if (prev && JSON.stringify(prev.rows) === JSON.stringify(m.rows)) {
      unchangedMonths.push(m.month);
      continue;
    }
    const prevMonthGen = prev?.gen ?? readDataGen(file),
      monthPayload: ConvMonth = prevMonthGen !== null && m.gen <= prevMonthGen ? { ...m, gen: prevMonthGen + 1 } : m;
    writeFileAtomic(file, formatDataScript(monthPayload));
    writtenMonths.push(m.month);
  }

  // Never delete month files we cannot rebuild: leave them and report.
  for (const m of [...existingMonths].sort(byText)) {
    if (builtMonths.has(m)) continue;
    keptMonths.push(m);
    opts.out?.(`history: kept data/conv/${m}.js (sources gone; left untouched)`);
  }

  // 2. conv-recent.js
  writeFileAtomic(recentFile, formatDataScript(conv.recent));

  // 3. history.js last: the page reloads the conv files when history.gen moves.
  writeFileAtomic(historyFile, formatDataScript(history));

  return { historyFile, recentFile, writtenMonths, unchangedMonths, keptMonths, history, conv };
}
