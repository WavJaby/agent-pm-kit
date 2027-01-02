// SPDX-License-Identifier: MIT
// Account state for routing: one row per account with its room and closing reason, the quota_status CLI, and the rows of the pace hook.
// Reads: <state>/usage-log.jsonl, accounts.json, routing/{log.jsonl,fits.json,benchmarks.local.json}, cache/quota-sample/fit.log; with spend also the transcripts and rollouts of the last 24 h, through the store (quota/store.ts), which it updates.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { effective, policyOf } from "../config.ts";
import { nodeRun, stateRoot, usageLog } from "../paths.ts";
import { unreadReason } from "../platform/antigravity-usage.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { DEFAULT_PLATFORM, FABLE_ALLOWANCE_PCT, SCOPED_FABLE, WINDOW_S, lastSpan, loadMeters, loadUsage, nameOf, planKey, policies, resetPlan, sameSeries, sameWindow, stamp, windowLabel, type BankPlan, type Platform, type Sample, type UsageRecord } from "../quota/lib.ts";
import { EST_ERR, METER_ERR, RATE_S, byAcct, forecast, kValue, liveRows, liveUsed, projection, windowsAt, type Projection, type Ratio, type Weights5 } from "../quota/meter.ts";
import { isObj, parseJson, pctOf, type QuotaUsd } from "../quota/parse.ts";
import { cellKey, taskCosts, type Listed } from "./bench.ts";
import { attempts, budgetId, candStr, currentAttempts, modelKey, readRows, type Candidate, type Row } from "./log.ts";

export const PLATFORMS = ["claude", "codex", "antigravity", "grok"] as const;
export const HARNESS: Readonly<Record<Platform, string>> = { claude: "claude-code", codex: "codex", antigravity: "antigravity", grok: "grok" };
/** Minutes after which a reading is stale: the sampler's cadence (claude 1 min, grok 30, the others 5: quota/sample.ts SAMPLERS) + 2, at least 5. */
export const STALE_MIN: Readonly<Record<Platform, number>> = { claude: 5, codex: 7, antigravity: 7, grok: 35 };
const FREE_POLICIES = ["burn", "unlimited"]; // filled first
const RUN_MAX_H = 3; // an older open dispatch is lost, not running
const DEFAULT_SPREAD = 1.53; // p80 / median task size while fits.json has none
const N0_COST = 3; // a benchmark cost weighs as three own tasks, in log space
const FABLE = "fable";

// ---- fits.json (quota/fit.ts)

type PlanFit = Record<string, { w5?: number | null; w7?: number | null; w7_band?: [number, number] | null }>;
/** The level of a plan's limits when it is not the usual one: every %/$ weight of the plan already holds the factor. since null = from the first reading on. */
export type LevelNow = { factor: number; since: number | null; n: number };
export type Fits = { written: number | null; plans: Record<string, PlanFit>; level: Record<string, LevelNow>; k75: Record<string, Ratio>; tasks: { task: string; kind: string | null; usd?: Record<string, QuotaUsd> }[]; ratio: number | null; spread: number };
/** The fitted weights; every part empty without a file. */
export function readFits(file = path.join(stateRoot(), "routing", "fits.json")): Fits {
  let doc: any;
  try {
    doc = parseJson(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const value = (v: any): number | null => (isObj(v) ? v.value : v) ?? null;
  return { written: typeof doc?.written === "number" ? doc.written : null, plans: doc?.plans ?? {}, level: doc?.level ?? {}, k75: doc?.k75 ?? {}, tasks: doc?.tasks ?? [], ratio: value(doc?.ratio), spread: value(doc?.spread) || DEFAULT_SPREAD };
}
export const weights5 = (fits: Fits, plan: string): Weights5 => Object.fromEntries(Object.entries(fits.plans[plan] ?? {}).flatMap(([fam, e]) => (e?.w5 == null ? [] : [[fam, e.w5]])));

/** The line on a plan whose limits moved. */
export const levelLine = (plan: string, l: LevelNow): string => `${plan}: %/$ at ${l.factor.toFixed(2)} x its usual level since ${l.since === null ? "the first reading" : stamp(l.since)} (${l.n} intervals): the limits changed, the weights follow`;

const FIT_SCRIPT = path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts", "quota_fit.mjs");
/** Age and last scheduled run of fits.json (written = its time, null = no file). failure: null while the last run was good, a newer fits.json exists, or the sample job never ran a fit (no fit.log). */
export type FitState = { age_h: number | null; stale: boolean; failure: { t: number; msg: string } | null };
export function fitState(now: number, written: number | null): FitState {
  let run: any;
  try {
    run = parseJson(fs.readFileSync(path.join(stateRoot(), "cache", "quota-sample", "fit.log"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const failed = typeof run?.t === "number" && run.rc && !(written !== null && written >= run.t),
    age_h = written === null ? null : (now - written) / 3600;
  return { age_h, stale: age_h !== null && age_h > effective("delegation-orchestrator")["fit.refresh_h"], failure: failed ? { t: run.t, msg: String(run.msg ?? "") } : null };
}
/** The one line on fits.json: missing, old, or the scheduled fit's last failure, with the repair; null when it is fine. */
export function fitLine({ age_h, stale, failure }: FitState): string | null {
  if (age_h !== null && !stale && !failure) return null;
  return `fits.json ${age_h === null ? "missing (no cost fit)" : `written ${age_h.toFixed(0)} h ago${stale ? " (older than fit.refresh_h)" : ""}`}${failure ? `; the last scheduled fit failed ${stamp(failure.t)}: ${failure.msg}` : ""}: repair: ${nodeRun(FIT_SCRIPT, "--write-fits")}`;
}
/** That line only after a failed run: quota_status and the pace hook. */
export function fitNote(now: number, written = readFits().written): string | null {
  const s = fitState(now, written);
  return s.failure && fitLine(s);
}

// ---- accounts

type Meter = { used: number; meter: number | null; err: number | null };
/** One account with its windows in force, resolved once. week: a window over or not started = 0 % used, 7 d left; its end = the early reset in force, else the provider's. */
export type Account = Projection & {
  acct: string;
  budget: string;
  harness: string;
  platform: Platform;
  plan: string;
  policy: string;
  name: string | null;
  t3_provider: string | null;
  week: Meter & { left_s: number; window_s: number; reset: number | null; provider: number | null; fable: number | null };
  five: (Meter & { reset: number | null }) | null; // null = plan has no 5 h window; fable: used % of Fable's own cap; null = none read
  bank: BankPlan | null;
  r7_24h: number | null;
  age_min: number;
  stale: boolean;
};

export type Spend = Partial<Record<Platform, UsageRecord[]>>;
export type Meters = Partial<Record<Platform, Sample[]>>;

const FRESH: Meter = { used: 0, meter: null, err: null };
/** Accounts with a 7 d reading in meters. spend: the responses of the last 24 h, for estimates between two meter steps; a platform without them reads the bare meter. */
export function buildAccounts(meters: Meters, now: number, fits: Fits, spend: Spend = {}): Account[] {
  const pol = policies(),
    out: Account[] = [];
  for (const platform of PLATFORMS) {
    const rows = meters[platform] ?? [],
      raw = byAcct(rows.filter((r) => r.acct));
    const plans = new Map(
      [...raw.keys()].map((ac) => {
        const newest = raw.get(ac)!.findLast((r) => r.used7 != null);
        return [ac, platform === "antigravity" ? ac! : planKey(pol, ac, newest?.plan)];
      }),
    );
    const live = byAcct(
      liveRows(
        rows.filter((r) => r.acct),
        spend[platform] ?? null,
        (ac) => weights5(fits, plans.get(ac)!),
        (ac) => kValue(fits.k75[plans.get(ac)!]),
        platform,
        now,
        now - RATE_S["7d"],
      ),
    );
    for (const acct of [...raw.keys()].sort() as string[]) {
      const read = raw.get(acct)!,
        est = live.get(acct)!,
        newest = read.findLast((r) => r.used7 != null),
        r7 = est.findLast((r) => r.used7 != null),
        r5 = est.findLast((r) => r.used5 != null);
      if (!newest || !r7) continue;
      const plan = plans.get(acct)!,
        k = fits.k75[plan],
        policy: string = policyOf(pol[acct], now).policy,
        { resetAt, bank } = resetPlan(pol, acct, now, read, kValue(k));
      const w = windowsAt(r7, r5, resetAt, now);
      const week = { ...(w.open7 ? { used: w.used7, meter: r7.meter7 ?? null, err: r7.err7 ?? null } : FRESH), left_s: w.h7 * 3600, window_s: w.win7_s, reset: w.reset, provider: r7.reset ?? null, fable: newest.scoped?.[SCOPED_FABLE] == null ? null : w.open7 ? newest.scoped[SCOPED_FABLE]! : 0 };
      const five = w.has5 ? { ...(w.open5 ? { used: w.used5, meter: r5!.meter5 ?? null, err: r5!.err5 ?? null } : FRESH), reset: r5 && sameSeries(r7, r5) ? (r5.reset5 ?? null) : null } : null;
      const age = (now - newest.t) / 60,
        stale = age > STALE_MIN[platform],
        r7_24h = forecast(est, acct, "7d")?.rate ?? null;
      out.push({
        acct,
        budget: budgetId(acct),
        harness: HARNESS[platform],
        platform,
        plan,
        policy,
        name: nameOf(acct),
        t3_provider: (pol[acct]?.t3_provider as string | undefined) ?? null,
        week,
        five,
        bank,
        r7_24h,
        age_min: Math.round(age * 10) / 10,
        stale,
        ...projection(w, w.has5 ? forecast(est, acct, "5h") : null, k, r7_24h, now, policy === "pace" && !stale),
      });
    }
  }
  return out;
}

// ---- running dispatches

/** % of the account's whole week and of its 5 h window that its open dispatches still need; fable = the Fable ones' part of run7. */
export type Running = { run7: number; run5: number; fable: number };
export const NO_RUN: Running = { run7: 0, run5: 0, fable: 0 };

export type Done = { task: string; kind: string; model: string; effort: string };
/** Done attempts of the current versions, by the kind of their dispatch. */
export const doneTasks = (rows: readonly Row[]): Done[] =>
  currentAttempts(rows)
    .filter((a) => a.outcome === "done" && a.dispatch)
    .map((a) => ({ task: a.task, kind: a.dispatch!.kind, model: modelKey(a.candidate.model), effort: a.candidate.effort }));

/** Geometric mean of a prior that weighs n0 own values, and the own values (natural logs); null when there is neither. */
export function fuseLog(prior: number | null, n0: number, logs: readonly number[]): number | null {
  const n = prior === null ? 0 : n0;
  return !logs.length ? prior : Math.exp(((n && n * Math.log(prior!)) + logs.reduce((s, v) => s + v, 0)) / (n + logs.length));
}

export type Cost = { usd: QuotaUsd | null; usd_src: string | null; own_n: number; benchmark_usd: number | null };
/** Quota $ of one task of kind on (model, effort), to be multiplied with a weight: the benchmark's, scaled by fits.ratio, fused with the own done tasks' costs; usd null when neither is known. benchmark_usd = the listed value, unscaled; it names no prompt sizes, so it counts as standard rate. */
export function costOf(fits: Pick<Fits, "tasks" | "ratio">, bench: Map<string, Listed>, done: readonly Done[]): (kind: string, model: string, effort: string) => Cost {
  return (kind, model, effort) => {
    const tasks = new Set(done.filter((d) => d.kind === kind && d.model === model && d.effort === effort).map((d) => d.task)),
      listed = bench.get(cellKey(model, effort)) ?? null;
    const own = [...tasks].map((task) => fits.tasks.find((t) => t.task === task && t.kind === kind && t.usd?.[model] !== undefined)?.usd![model]).filter((v): v is QuotaUsd => v !== undefined && v > 0);
    const scaled = (listed?.usd ?? 0) * (fits.ratio ?? 0),
      known = scaled > 0,
      n = own.length;
    return { usd: fuseLog(known ? scaled : null, N0_COST, own.map(Math.log)) as QuotaUsd | null, usd_src: known ? (n ? `both ${n}` : listed!.basis === "arena" ? "arena" : "bench") : n ? `own ${n}` : null, own_n: n, benchmark_usd: listed?.usd ?? null };
  };
}

/** Per account with open dispatches (under RUN_MAX_H old, no report, no outcome): their expected cost less what the meter has risen since the oldest began. */
export function running(accounts: readonly Account[], rows: readonly Row[], meters: Meters, fits: Fits, bench: Map<string, Listed>, now: number, spend: Spend = {}): Map<string, Running> {
  const reported = new Set(rows.flatMap((r) => (r.type === "report" ? [r.id] : []))),
    pair = (r: { task: string; candidate: Candidate }): string => `${r.task} ${candStr(r.candidate)}`;
  const closed = new Set(
      attempts(rows)
        .filter((a) => a.outcome !== null)
        .map(pair),
    ),
    cost = costOf(fits, bench, doneTasks(rows)),
    out = new Map<string, Running>();
  for (const a of accounts) {
    const open = rows.flatMap((r) => {
      if (r.type !== "dispatch" || r.candidate.budget !== a.budget || !(r.t < now && now < r.t + RUN_MAX_H * 3600) || (r.id && reported.has(r.id)) || closed.has(pair(r))) return [];
      const model = modelKey(r.candidate.model),
        { usd } = cost(r.kind, model, r.candidate.effort),
        w = fits.plans[a.plan]?.[model],
        has5 = a.five !== null;
      return usd === null || w?.w7 == null || (has5 && w.w5 == null) ? [] : [{ t: r.t, fable: model === FABLE, c7: pctOf(usd, w.w7), c5: has5 ? pctOf(usd, w.w5!) * fits.spread : 0 }];
    });
    if (!open.length) continue;
    const mine = (meters[a.platform] ?? []).filter((r) => r.acct === a.acct && r.t <= now),
      recs = spend[a.platform]?.filter((r) => r.acct === a.acct) ?? null,
      w5 = weights5(fits, a.plan),
      k = kValue(fits.k75[a.plan]);
    const sum = (v: readonly number[]): number => v.reduce((s, x) => s + x, 0),
      left = (v: readonly number[], rise: number): number => Math.max(0, sum(v) - Math.max(0, rise));
    /** Rise of a meter since t; all it shows now when it was reset or refilled since. value: how it is read at a time. */
    const rise = (series: readonly Sample[], quota: "5h" | "7d", t: number, value: (t: number) => number): number => {
      const from = series.findLast((r) => r.t <= t);
      return !from ? 0 : value(now) - (from.t >= lastSpan(series, quota)[0]!.t ? value(t) : 0);
    };
    const start = Math.min(...open.map((d) => d.t));
    const risen = (quota: "5h" | "7d"): number =>
      rise(
        mine.filter((r) => (quota === "5h" ? r.used5 : r.used7) != null),
        quota,
        start,
        (t) => liveUsed(mine, recs, w5, k, EST_ERR[a.platform], t, { quota, since: now - RATE_S["7d"] })![0],
      );
    const fable = open.filter((d) => d.fable),
      own = mine.filter((r) => r.used7 != null && r.fable7 != null);
    out.set(a.acct, {
      run7: left(
        open.map((d) => d.c7),
        risen("7d"),
      ),
      run5:
        a.five !== null
          ? left(
              open.map((d) => d.c5),
              risen("5h"),
            )
          : 0,
      fable: fable.length
        ? left(
            fable.map((d) => d.c7),
            rise(own, "7d", Math.min(...fable.map((d) => d.t)), (t) => own.findLast((r) => r.t <= t)!.fable7!),
          )
        : 0,
    });
  }
  return out;
}

// ---- rows

/** A task to place: its cell and costs, in % of the whole week and of the 5 h window (null = no fit). uncosted: rank it all the same, closed by the windows alone. */
export type Task = {
  cell: [model: string, effort: string, harness: string] | null;
  P: number | null;
  pass_weight: number;
  fail_weight: number;
  prior: string | null;
  usd: number | null;
  usd_src: string | null;
  pct7d: number | null;
  pct5h: number | null;
  band7: [number, number] | null;
  benchmark_usd: number | null;
  uncosted: boolean;
};
/** No task: the account's own state, its room before anything is added. */
const NO_TASK: Task = { cell: null, P: null, pass_weight: 0, fail_weight: 0, prior: null, usd: null, usd_src: null, pct7d: 0, pct5h: 0, band7: null, benchmark_usd: null, uncosted: false };

/** The one constructor of an account row. room = deliverable 7 d quota left after running work and the task / share of the window left: 1 = on the even pace. A Fable cell reads the tighter of the week and Fable's own cap: used7, left_pct and room are that window's.
 *  closed: stop, stale <N>m, 7d full, 5h full, 5h (running work and the task pass 100 on the 5 h window; not for unlimited), unfitted; "" = open. */
export function accountRow(a: Account, run: Running, spread: number, task: Task = NO_TASK) {
  const has5 = a.five !== null,
    win7_s = a.week.window_s ?? WINDOW_S["7d"],
    costed = task.pct7d !== null && (!has5 || task.pct5h !== null),
    time_left_pct = (100 * a.week.left_s) / win7_s,
    c5_p80 = has5 && task.pct5h !== null ? task.pct5h * spread : null,
    win = windowLabel(win7_s);
  /** One long-window cap; scale = its % per 1 % of the whole window. */
  const cap = (m: Meter, scale: number, busy: number) => {
    const need = scale * (busy + (costed ? task.pct7d! : 0)),
      avail = 100 - m.used;
    return { ...m, left: avail - need, room: ((a.cap7 === null ? avail : Math.min(avail, scale * a.cap7)) - need) / time_left_pct };
  };
  const caps = [cap(a.week, 1, run.run7)];
  if (task.cell?.[0] === FABLE && a.week.fable !== null) caps.push(cap({ ...FRESH, used: a.week.fable }, 100 / FABLE_ALLOWANCE_PCT, run.fable));
  const tight = caps.reduce((x, y) => (y.room < x.room ? y : x)),
    fit5 = has5 && costed ? a.five!.used + run.run5 + c5_p80! : null;
  const closed =
    a.policy === "stop"
      ? "stop"
      : a.stale
        ? `stale ${a.age_min.toFixed(0)}m`
        : caps.some((c) => c.used >= 100)
          ? `${win} full`
          : has5 && a.five!.used >= 100
            ? "5h full"
            : !costed && !task.uncosted
              ? "unfitted"
              : caps.some((c) => c.left <= 0)
                ? `${win} full`
                : fit5 !== null && fit5 > 100 && a.policy !== "unlimited"
                  ? "5h"
                  : "";
  return {
    cell: task.cell,
    P: task.P,
    pass_weight: task.pass_weight,
    fail_weight: task.fail_weight,
    prior: task.prior,
    c7: task.pct7d,
    c5: task.pct5h,
    usd: task.usd,
    usd_src: task.usd_src,
    band7: task.band7,
    benchmark_usd: task.benchmark_usd,
    uncosted: task.uncosted,
    quota_unknown: false,
    acct: a.acct,
    budget: a.budget,
    name: a.name,
    t3_provider: a.t3_provider,
    harness: a.harness,
    platform: a.platform,
    plan: a.plan,
    policy: a.policy,
    first: FREE_POLICIES.includes(a.policy),
    closed,
    used7: tight.used,
    meter7: tight.meter,
    err7: tight.err,
    left_pct: 100 - tight.used,
    time_left_pct,
    window7_s: win7_s,
    room: costed || task.uncosted ? tight.room : null,
    used5: has5 ? a.five!.used : null,
    meter5: has5 ? a.five!.meter : null,
    err5: has5 ? a.five!.err : null,
    run5: run.run5,
    c5_p80,
    fit5,
    reset7: a.week.reset,
    reset7_provider: a.week.provider,
    bank: a.bank,
    reset5: has5 ? a.five!.reset : null,
    k: a.k,
    k_n: a.k_n,
    r5: a.r5,
    r7_24h: a.r7_24h,
    now7: a.now7,
    target7: a.target7,
    clamp7: a.clamp7,
    cap7: a.cap7,
    at_reset7: a.at_reset7,
    full_at7: a.full_at7,
    surplus: a.surplus && !closed,
    bind5: a.bind5,
  };
}
export type AccountRow = ReturnType<typeof accountRow>;

/** State word of a row: first (policy burn or unlimited: filled first) | open | closed <why>. */
export const stateOf = (r: Pick<AccountRow, "closed" | "first">): string => (r.closed ? `closed ${r.closed}` : r.first ? "first" : "open");

const metersOf = (platforms: readonly Platform[], now: number): Meters => Object.fromEntries(platforms.map((p) => [p, loadMeters(now - RATE_S["7d"], p)]));
function rowsOf(accounts: readonly Account[], meters: Meters, now: number, fits: Fits, spend?: Spend): AccountRow[] {
  const run = running(accounts, readRows(), meters, fits, taskCosts(), now, spend);
  return accounts.map((a) => accountRow(a, run.get(a.acct) ?? NO_RUN, fits.spread));
}

/** Rows from the meter readings alone: no transcript is opened, so no caller waits for the store. A used % is then the shown whole number, up to METER_ERR off the estimate of accountRows. */
export function meterRows(platforms: readonly Platform[], now: number): AccountRow[] {
  const meters = metersOf(platforms, now),
    fits = readFits();
  return rowsOf(buildAccounts(meters, now, fits), meters, now, fits);
}

/** Accounts with live estimates between two meter steps, from the spend of the last 24 h (first read of a host: seconds to minutes), and what they were read from. */
export async function readAccounts(platforms: readonly Platform[], now: number, fits: Fits): Promise<{ accounts: Account[]; meters: Meters; spend: Spend }> {
  const meters = metersOf(platforms, now),
    spend: Spend = {};
  if (Object.keys(fits.plans).length) for (const p of platforms) if (EST_ERR[p] > 0 && meters[p]!.length) spend[p] = (await loadUsage(now - RATE_S["7d"], p)).recs;
  return { accounts: buildAccounts(meters, now, fits, spend), meters, spend };
}
/** Their rows. */
export async function accountRows(platforms: readonly Platform[], now: number): Promise<AccountRow[]> {
  const fits = readFits(),
    { accounts, meters, spend } = await readAccounts(platforms, now, fits);
  return rowsOf(accounts, meters, now, fits, spend);
}

// ---- quota_status

const num = (v: number | null, digits = 0): string => (v === null ? "-" : v.toFixed(digits));
const when = (t: number | null): string => (t === null ? "-" : stamp(t));
const used = (est: number | null, meter: number | null, err: number | null): string => (est === null ? "-" : meter !== null && err !== null && err > 0 && err < METER_ERR ? `${meter.toFixed(0)} (~${est.toFixed(1)})` : est.toFixed(0));
export const labelOf = (r: Pick<AccountRow, "name" | "t3_provider">): string => (r.t3_provider ? `${r.name || "-"}, ${r.t3_provider}` : (r.name ?? ""));

/** One account as quota_status prints it (grammar: HELP). */
export function line(r: AccountRow): string {
  const label = labelOf(r),
    b = r.bank,
    win = windowLabel(r.window7_s),
    moved = r.reset7_provider !== null && r.reset7 !== null && !sameWindow(r.reset7_provider, r.reset7);
  return (
    `${r.acct}${label && ` [${label}]`} ${stateOf(r)} room ${num(r.room, 2)} left ${num(r.left_pct)} % time-left ${num(r.time_left_pct)} % used5 ${used(r.used5, r.meter5, r.err5)} used7 ${used(r.used7, r.meter7, r.err7)}` +
    ` r5 ${num(r.r5, 1)} %/h r7 ${num(r.r7_24h, 2)} %/h now7 ${num(r.now7, 2)} %/h target ${num(r.target7, 2)} %/h clamp ${num(r.clamp7, 2)} %/h at-reset ${num(r.at_reset7)} % full ${when(r.full_at7)}${r.bind5 ? " bind5" : r.surplus ? " surplus" : ""}` +
    ` ${win} reset ${when(r.reset7)}${moved ? ` (provider ${when(r.reset7_provider)})` : ""}${b ? ` bank ${b.n} redeem ${b.now ? "now" : when(b.reset_at)} (expires ${when(b.expires)})` : ""} 5h reset ${when(r.reset5)}`
  );
}

const HELP = `usage: quota_status [--platform claude|codex|antigravity|grok] [--json]

Per-account quota state, room, live used5/used7, burn rates, 7 d target and resets: one line per account of --platform (default claude).
  state     = first (policy burn / unlimited: filled first) | open | closed <why>: stop, stale <N>m, 7d full, 5h full, 5h (open dispatches past 100 on the 5 h window)
  room      = (min(left7, cap7) - running7) / time-left % (no cap7 without a measured k): 1 = on the even share of the week, below 1 = ahead (route.room_min is the pace hook's line)
  left %    = 100 - used7 (live estimate); time-left % = share of the 7 d window left
  used5 / used7 = <meter> (~<est>) when a live fractional estimate exists, else <meter>
  r5 / r7   = trailing 5 h (60 min) and 7 d (24 h) meter rates (%/h), from the last reset or refill (redeemed bank) on, "-" until the readings since span enough time; the projection uses max(r5, r7 / k), k = the 7d/5h ratio
  now7      = projected use to the reset per hour; target = left7 per hour left; clamp = min(left7, cap7) per hour left
  at-reset  = projected 7 d use at the reset, at most 100; full = when it reaches 100 before the reset, each 5 h window capped at 100; optional tag surplus | bind5
  7d / 5h reset = the reset time in force: an early 7 d reset (the manager's --reset-at, else bank-derived) counts, then "(provider <when>)" shows the provider's own; "-" when none
  bank <n> redeem <when> (expires <when>) = n banked resets count in this window: redeem the earliest-expiring at <when>, "redeem now" once 7 d use is full; none counted or a manual reset -> absent
  stop without an end: closed stop until the sampler ends it at the even rate
Accounts are rows of the usage log: Claude and Codex accounts (key = hash), Antigravity quota groups (key = group name), the one Grok account (key = grok; weekly window only).
  "<plan>: %/$ at <f> x its usual level since <when>" = the provider changed the limits of a shown plan; used5 / used7 estimates already count it (text output only)
  last line = "fits.json ... the last scheduled fit failed <when>: <why>: repair: <command>" while the sample job's newest %/$ fit failed (text output only)
  --json    = one object per account and quota group (--platform's only, else every platform), numbers unrounded; + platform, state, meter5/7 (shown reading), err5/7 (bound of the estimate), k, k_n, cap7, reset7_provider, bank
Exit 1 when no account has a reading.
Reads: <state>/usage-log.jsonl, <state>/accounts.json, <state>/routing (log, fits, benchmarks), <state>/cache/quota-sample/fit.log; once fits.json holds a plan fit also the transcripts (<config dir>/projects/**/*.jsonl, Codex rollouts) of the last 24 h
Writes: their parses in the store <state>/cache/quota-report/v3
Default: mutating
`;

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  let v: { platform?: string | undefined; json?: boolean | undefined; help?: boolean | undefined };
  try {
    v = parseArgs({ args: [...argv], options: { platform: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } } }).values;
    if (v.platform !== undefined && !(PLATFORMS as readonly string[]).includes(v.platform)) throw new Error(`--platform ${v.platform}: want one of ${PLATFORMS.join(", ")}`);
  } catch (e) {
    process.stderr.write(`quota_status: ${(e as Error).message}\n`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const platforms = v.platform ? [v.platform as Platform] : v.json ? PLATFORMS : [DEFAULT_PLATFORM],
    rows = await accountRows(platforms, Date.now() / 1000);
  const now = Date.now() / 1000,
    fits = readFits(),
    note = v.json ? null : fitNote(now, fits.written),
    shown = new Set(rows.map((r) => r.plan));
  const moved = Object.entries(fits.level)
    .filter(([plan]) => shown.has(plan))
    .map(([plan, l]) => levelLine(plan, l));
  process.stdout.write(
    v.json
      ? `${JSON.stringify(
          rows.map((r) => ({ ...r, state: stateOf(r) })),
          null,
          1,
        )}\n`
      : [...rows.map(line), ...moved, ...(note ? [note] : [])].map((l) => `${l}\n`).join(""),
  );
  const unread = platforms.includes("antigravity") ? unreadReason() : null;
  if (unread) process.stderr.write(`antigravity: ${unread}\n`);
  if (!rows.length && !fs.existsSync(usageLog())) process.stderr.write(`no usage log at ${usageLog()}: the usage-sample job has not written one; set it up (setup SKILL step 7)\n`);
  return rows.length ? 0 : 1;
}
