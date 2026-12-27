// SPDX-License-Identifier: MIT
// What the first view says, computed once from live.js for every layout: state, forecast, run-out, "use now". Pure.
import type { Live, LiveAccount, LiveBank, LiveQuota, ModelSpend, Platform, Rate, Run } from "../../data-files.ts";

const LATE_S = 180; // three missed minute runs
const FIRST_SHARE = 0.05; // readings covering less of the time to the reset than this give a first estimate only
const LEFT_OVER = 25; // % left at the reset from which "will have quota left" is said
const USABLE = { five: 10, week: 2 }; // % left an account needs to be named "use now"
const PACE_FLOOR = 0.5; // % of the time left: keeps the pace finite in a window's last minutes

/** out null = lasts to the reset, with `left` % then. first = first estimate. */
export type Forecast = { rate: Rate; out: number | null; left: number; first: boolean };
/** idle: no window started, or its reset passed with a current reading: all of it is left. over: reset since the last reading. */
export type QuotaState = "unread" | "idle" | "over" | "open";
export type QuotaView = {
  state: QuotaState;
  left: number | null;
  reset: number | null;
  length: number;
  /** % that even use up to the reset would leave now. */
  even: number | null;
  /** % left / % of the time left. */
  pace: number | null;
  /** null: used up, too few readings, or the reading is too old to go on from. */
  forecast: Forecast | null;
  runs: Run[];
};
export type AccountState = "stopped" | "unread" | "old" | "idle" | "full" | "out" | "maybe" | "new" | "left" | "ok";
export type AccountView = {
  id: string;
  name: string;
  plan: string | null;
  platform: Platform;
  state: AccountState;
  /** Shown figures are of the past: a stopped account or an old reading. */
  stale: boolean;
  read: number | null;
  age: number | null;
  five: QuotaView | null;
  week: QuotaView;
  usd: number;
  unpriced: number;
  share: number | null;
  models: ModelSpend[];
  /** $ per hour of the local day. */
  hours: number[];
  bank: LiveBank | null;
};
export type Model = {
  accounts: AccountView[];
  /** id of the account with the most room. */
  best: string | null;
  usd: number;
  read: number | null;
  /** Seconds without new data; null while it is current. */
  late: number | null;
  /** Highest hour of any account, the shared scale of the spend bars. */
  top_hour: number;
  now: number;
};

function quotaView(q: LiveQuota, gen: number, now: number, old: boolean, stopped: boolean): QuotaView {
  const base = { reset: q.reset, length: q.length, runs: q.runs, even: null, pace: null, forecast: null };
  if (q.used === null) return { ...base, state: "unread", left: null };
  if (q.reset === null) return { ...base, state: "idle", left: 100 - q.used };
  if (q.reset <= now) return old || stopped ? { ...base, state: "over", left: null } : { ...base, state: "idle", left: 100 };
  const left = 100 - q.used,
    even = Math.min(100, ((q.reset - now) / q.length) * 100);
  return { ...base, state: "open", left, even, pace: left / Math.max(even, PACE_FLOOR), forecast: old || stopped ? null : forecast(q.rate, left, q.reset, gen) };
}

function forecast(rate: Rate | null, left: number, reset: number, gen: number): Forecast | null {
  if (!rate || left <= 0) return null;
  const hours = (reset - gen) / 3600,
    out = rate.per_h > 0 ? gen + (left / rate.per_h) * 3600 : null,
    runsOut = out !== null && out < reset;
  return { rate, out: runsOut ? out : null, left: runsOut ? 0 : left - rate.per_h * hours, first: rate.hours / hours < FIRST_SHARE };
}

function stateOf(a: LiveAccount, five: QuotaView | null, week: QuotaView, old: boolean): AccountState {
  if (a.stopped) return "stopped";
  if (a.read === null || week.state === "unread") return "unread";
  if (old) return "old";
  if (week.state === "idle") return "idle";
  if (week.left! <= 0 || (five !== null && five.left !== null && five.left <= 0)) return "full";
  const outs = [five, week].filter((q): q is QuotaView => q !== null && q.forecast !== null && q.forecast.out !== null);
  if (outs.length) return outs.every((q) => q.forecast!.first) ? "maybe" : "out";
  if (!week.forecast) return "new";
  return week.forecast.left > LEFT_OVER ? "left" : "ok";
}

function accountView(a: LiveAccount, gen: number, now: number): AccountView {
  const age = a.read === null ? null : Math.max(0, now - a.read),
    old = age !== null && age > a.stale_after,
    five = a.five ? quotaView(a.five, gen, now, old, a.stopped) : null,
    week = quotaView(a.week, gen, now, old, a.stopped),
    { models, share_week } = a.today;
  const hours = Array.from({ length: 24 }, () => 0);
  for (const [t, usd] of a.today.hours) hours[new Date(t * 1000).getHours()]! += usd;
  return {
    id: a.id,
    name: a.name,
    plan: a.plan,
    platform: a.platform,
    state: stateOf(a, five, week, old),
    stale: old || a.stopped,
    read: a.read,
    age,
    five,
    week,
    usd: models.reduce((s, m) => s + (m.usd ?? 0), 0),
    unpriced: models.reduce((s, m) => s + (m.usd === null ? m.mtok : 0), 0),
    share: share_week,
    models: [...models].sort((x, y) => (y.usd ?? -1) - (x.usd ?? -1) || y.mtok - x.mtok),
    hours,
    // a live.js written before the field, or a bank that has run out since it was written
    bank: a.bank && a.bank.expires > now ? a.bank : null,
  };
}

export function modelOf(live: Live, now: number): Model {
  const accounts = live.accounts.map((a) => accountView(a, live.gen, now)),
    usable = accounts.filter((a) => !a.stale && a.week.state === "open" && a.week.left! >= USABLE.week && (a.five === null || (a.five.left !== null && a.five.left >= USABLE.five))),
    reads = accounts.flatMap((a) => (a.read === null || a.state === "stopped" ? [] : [a.read]));
  return {
    accounts,
    best: usable.sort((x, y) => y.week.pace! - x.week.pace!)[0]?.id ?? null,
    usd: accounts.reduce((s, a) => s + a.usd, 0),
    read: reads.length ? Math.max(...reads) : null,
    late: now - live.gen > LATE_S ? now - live.gen : null,
    top_hour: Math.max(...accounts.flatMap((a) => a.hours), 1),
    now,
  };
}

/** Not known sorts last in both directions. */
export function compare(a: number | string | null, b: number | string | null, dir: 1 | -1): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return dir * (typeof a === "string" ? a.localeCompare(String(b)) : a - Number(b));
}
