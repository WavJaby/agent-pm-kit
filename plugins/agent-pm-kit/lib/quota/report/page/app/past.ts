// SPDX-License-Identifier: MIT
// Earlier days from history.js joined with today from live.js, and what the views read off them: ranges, spend, windows. Pure.
import type { AccountHead, History, Live, ModelSpend, Run } from "../../data-files.ts";

export type Day = string; // local YYYY-MM-DD, so days compare as text
const two = (n: number): string => String(n).padStart(2, "0");
const named = (d: Date): Day => `${String(d.getFullYear()).padStart(4, "0")}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const dateOf = (day: Day, add = 0): Date => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d! + add);
};
export const dayOf = (s: number): Day => named(new Date(s * 1000));
export const addDays = (day: Day, n: number): Day => named(dateOf(day, n));
/** Local midnight a day starts with, epoch s. */
export const startOf = (day: Day): number => dateOf(day).getTime() / 1000;

/** A number = that many days up to today. */
export type Range = number | "yesterday" | "all" | { from: Day; to: Day };
export type Span = { from: Day; to: Day };
/** Cut to the recorded days; from > to = none of them is in the range. */
export function spanOf(range: Range, first: Day, today: Day): Span {
  const yesterday = addDays(today, -1),
    [from, to] = typeof range === "object" ? [range.from, range.to].sort() : range === "yesterday" ? [yesterday, yesterday] : [range === "all" ? first : addDays(today, 1 - range), today];
  return { from: from! < first ? first : from!, to: to! > today ? today : to! };
}
export function daysOf({ from, to }: Span): Day[] {
  const days: Day[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

/** usd covers the priced part only; unpriced = the MTok it leaves out. */
export type Spend = { usd: number; mtok: number; unpriced: number };
export const noSpend = (): Spend => ({ usd: 0, mtok: 0, unpriced: 0 });
export function add(sum: Spend, part: Pick<ModelSpend, "usd" | "mtok">): Spend {
  sum.usd += part.usd ?? 0;
  sum.mtok += part.mtok;
  if (part.usd === null) sum.unpriced += part.mtok;
  return sum;
}
/** Nothing in it has a price: there is no $ figure to show. */
export const isUnpriced = (s: Spend): boolean => s.usd === 0 && s.unpriced > 0;

export type PastAccount = AccountHead & { week: Run[]; days: ReadonlyMap<Day, ModelSpend[]> };
export type Past = {
  accounts: PastAccount[];
  first: Day;
  today: Day;
  /** Earliest day neither file holds: history.js was last written before midnight of a later day. */
  gap: Day | null;
  /** Most spend first over the finished days, so an update of today moves no colour. */
  models: string[];
};

/** live.js covers 7 days: only its readings after the last one of history.js are new. */
function joinRuns(past: readonly Run[], live: readonly Run[]): Run[] {
  const out = [...past],
    end = past.at(-1)?.readings.at(-1)?.[0] ?? Number.NEGATIVE_INFINITY;
  for (const run of live) {
    const newer = run.readings.filter(([t]) => t > end);
    if (!newer.length) continue;
    if (newer.length === run.readings.length) out.push(run);
    else out[out.length - 1] = { reset: run.reset, readings: [...out.at(-1)!.readings, ...newer] };
  }
  return out;
}

export function pastOf(history: History | undefined, live: Live): Past {
  const today = dayOf(live.day_start),
    written = history ? dayOf(history.gen) : today; // history.js ends the day before it
  const known = new Map((history?.accounts ?? []).map((a) => [a.id, a])),
    current = new Map(live.accounts.map((a) => [a.id, a]));
  const accounts = [...live.accounts, ...(history?.accounts ?? []).filter((a) => !current.has(a.id))].map(({ id, name, plan, platform }): PastAccount => {
    const old = known.get(id),
      now = current.get(id),
      days = new Map((old?.days ?? []).map((d) => [d.day, d.models]));
    // a live.js left from an earlier day: history.js holds that whole day
    if (now && written <= today) days.set(today, now.today.models);
    return { id, name, plan, platform, week: joinRuns(old?.week ?? [], now?.week.runs ?? []), days };
  });
  const all = accounts.flatMap((a) => [...a.days].flatMap(([day, models]) => models.map((m) => ({ ...m, day }))));
  const cost = new Map<string, number>();
  for (const m of all) cost.set(m.model, (cost.get(m.model) ?? 0) + (m.day < today ? (m.usd ?? 0) : 0));
  return {
    accounts,
    first: [history?.since ?? today, ...all.map((m) => m.day)].reduce((a, b) => (a < b ? a : b)),
    today,
    gap: written < today ? written : null,
    models: [...cost].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([model]) => model),
  };
}

/** Spend per model of the accounts together: $ and tokens add up, quota % do not. */
export function spendOf(accounts: readonly PastAccount[], days: readonly Day[]): Map<string, Spend> {
  const sums = new Map<string, Spend>();
  for (const a of accounts)
    for (const day of days)
      for (const m of a.days.get(day) ?? []) {
        if (!sums.has(m.model)) sums.set(m.model, noSpend());
        add(sums.get(m.model)!, m);
      }
  return sums;
}
export const total = (sums: ReadonlyMap<string, Spend>): Spend => [...sums.values()].reduce((s, x) => ({ usd: s.usd + x.usd, mtok: s.mtok + x.mtok, unpriced: s.unpriced + x.unpriced }), noSpend());

const EARLY_S = 60; // one sampler step: the reset time a provider gives shifts by seconds between readings
/** early = refilled before its reset time. */
export type PastWindow = { end: number; peak: number; early: boolean };
export const windowsOf = (runs: readonly Run[], now: number): PastWindow[] =>
  runs.flatMap(({ reset, readings }, i) => {
    const next = runs[i + 1]?.readings[0]?.[0],
      end = Math.min(reset ?? Number.POSITIVE_INFINITY, next ?? Number.POSITIVE_INFINITY);
    return end > now || !readings.length ? [] : [{ end, peak: Math.max(...readings.map(([, used]) => used)), early: reset !== null && reset - end > EARLY_S }];
  });

/** Highest used % known between two times; a reading holds until the next one of its window. null = no reading. */
export function usedIn(runs: readonly Run[], from: number, to: number): number | null {
  let top: number | null = null;
  for (const { readings } of runs) for (const [i, [t, used]] of readings.entries()) if (t < to && (readings[i + 1]?.[0] ?? t + 1) > from) top = Math.max(top ?? 0, used);
  return top;
}
