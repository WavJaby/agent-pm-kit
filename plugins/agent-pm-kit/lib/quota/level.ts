// SPDX-License-Identifier: MIT
// The level of a plan's limits over time: one factor on every %/$ weight of the plan, the same for each model and both windows. A provider that doubles a limit halves the level.
// Found in the 5 h intervals alone: a 7 d interval of 30 min rises 1-2 %, all rounding. No calendar: a change is where observed rise / predicted rise moves and stays.
// Pure functions of their arguments.
import { huber, type Fit, type Interval } from "./numeric.ts";

/** One stretch of constant level. from = its first interval's start (-Infinity: the first stretch); factor against the plan's reference stretch; n = intervals that carry it. */
export type Level = { from: number; factor: number; n: number };
type Point = { t: number; pred: number; du: number };

// Derived by replay on this project's usage log (two Claude plans, one Codex, 21-37 active days each before a real halving; measurements.md, "Change of the limits").
const WINDOW = 14; // newest intervals a change is read from. False alarms in 7200 resampled active days: 12 -> 13, 14 -> 6 (1 with addedOnTop and CHANCE), 16 -> 9; 20 finds the halving 6 h later
const FAR_UP = 12; // of WINDOW beyond STEP for a rise ...
const FAR_DOWN = 10; // ... and for a drop: fewer, because other clients only add to a reading, so they hide a drop and never make one. 9 -> 73 false alarms, 12 -> the halving found after 30 h instead of 11
const STEP = 1.25; // smallest change looked for: levels of ordinary days span 0.89..1.12
const CHANCE = 1e-4; // a window as far off as this one must be rarer than this under the plan's own ordinary scatter: P(12 of 14 high / 10 low) is <= 3e-5 on the Claude and Codex plans, 2e-3 on Antigravity's Gemini group, whose ratios swing 0.2..4 with no change behind it
const MIN_PRED = 1; // % predicted: below it the rounding of two readings (sd 0.41 %) is most of the ratio
const REGROW = 1.1; // the level of a running stretch is fitted again each time it grew by this: costs log(n) fits, moves the level < 1 %
const ROUNDS = 4; // weights <-> levels; two suffice on every history replayed, the third confirms

const byNumber = (a: number, b: number): number => a - b;
/** Value at share q of the sorted list. */
const quantile = (v: readonly number[], q: number): number => [...v].sort(byNumber)[Math.min(v.length - 1, Math.floor(q * v.length))]!;
const levelOf = (pts: readonly Point[]): number =>
  huber(
    pts.map((p) => [p.pred]),
    pts.map((p) => p.du),
  )[0]!;

/** P(at least k of WINDOW) when each has probability p. */
function chanceOf(k: number, p: number): number {
  let sum = 0;
  for (let i = 0, ways = 1; i <= WINDOW; ways = (ways * (WINDOW - i)) / (i + 1), i++) if (i >= k) sum += ways * p ** i * (1 - p) ** (WINDOW - i);
  return sum;
}

/** Least absolute cost of one factor on the predictions (its best value = the weighted median ratio). */
function scaledCost(pts: readonly Point[]): number {
  const s = pts.map((p) => [p.du / p.pred, p.pred] as const).sort((a, b) => a[0] - b[0]),
    half = s.reduce((a, x) => a + x[1], 0) / 2;
  let sum = 0;
  const m = s.find((x) => (sum += x[1]) >= half)?.[0] ?? 0;
  return pts.reduce((a, p) => a + Math.abs(p.du - m * p.pred), 0);
}

/** A higher limit scales the rise, another machine adds to it: true when a constant on top of the old level explains the points at least as well as a new factor. */
function addedOnTop(pts: readonly Point[], level: number): boolean {
  const rest = pts.map((p) => p.du - level * p.pred),
    c = quantile(rest, 0.5);
  return rest.reduce((a, r) => a + Math.abs(r - c), 0) <= scaledCost(pts);
}

/** First point of the new level: least absolute cost of two levels, within WINDOW of `near`. Points further than 3 windows off do not move it. */
function splitAt(pts: readonly Point[], from: number, to: number, near: number): number {
  const a = Math.max(from, near - 3 * WINDOW),
    b = Math.min(to, near + 3 * WINDOW);
  let best = Infinity,
    at = near;
  for (let s = Math.max(from + 1, near - WINDOW); s <= Math.min(to - WINDOW / 2, near + WINDOW); s++) {
    const cost = scaledCost(pts.slice(a, s)) + scaledCost(pts.slice(s, b));
    if (cost < best) {
      best = cost;
      at = s;
    }
  }
  return at;
}

/** Index of the first point of each stretch. A change = FAR of the newest WINDOW ratios beyond STEP of the running level, and more than its ordinary scatter gives: a handful of odd intervals never makes one. */
function stretchStarts(pts: readonly Point[]): number[] {
  const starts = [0];
  const low = (p: Point, level: number): boolean => p.du * STEP < level * p.pred,
    high = (p: Point, level: number): boolean => p.du > level * p.pred * STEP;
  let level = 0,
    fitted = 0; // points behind `level`
  for (let end = 2 * WINDOW; end <= pts.length; end++) {
    const from = starts.at(-1)!,
      base = end - WINDOW - from,
      recent = pts.slice(end - WINDOW, end);
    if (base < WINDOW) continue;
    if (!fitted || base >= REGROW * fitted) {
      level = levelOf(pts.slice(from, end - WINDOW));
      fitted = base;
    }
    const beyond = (far: typeof low, need: number): boolean => {
      const n = recent.filter((p) => far(p, level)).length;
      return n >= need && chanceOf(n, (pts.slice(from, end - WINDOW).filter((p) => far(p, level)).length + 1) / (base + 2)) < CHANCE; // +1 / +2: a short stretch without one has not shown there are none
    };
    const drop = beyond(low, FAR_DOWN),
      rise = beyond(high, FAR_UP);
    if (!drop && (!rise || addedOnTop(recent, level))) continue;
    starts.push(splitAt(pts, from, end, end - WINDOW));
    fitted = 0;
  }
  for (let j = 1; j < starts.length; j++) starts[j] = splitAt(pts, starts[j - 1]!, starts[j + 1] ?? pts.length, starts[j]!); // again with the points after the alarm
  return starts;
}

/** Intervals the weights predict >= MIN_PRED for; those flagged "other machine" and those with an unweighted model say nothing about the level. */
const pointsOf = (ivs: readonly Interval[], { res, flags }: Fit): Point[] =>
  ivs.flatMap(([t, , x, du], i) => {
    const used = Object.entries(x).filter(([, usd]) => usd > 0);
    if (flags[i]?.kind === "other" || used.some(([k]) => !res[k])) return [];
    const pred = used.reduce((s, [k, usd]) => s + usd * res[k]![0], 0);
    return pred >= MIN_PRED ? [{ t, pred, du }] : [];
  });

/** Factor in force at t. */
const factorAt = (levels: readonly Level[], t: number): number => levels.findLast((l) => t >= l.from)?.factor ?? 1;

/** Factor at t against the one in force now: turns a % at today's limits into the % it took of the limits of its time. */
export const thenPerNow = (levels: readonly Level[], t: number): number => (levels.length ? factorAt(levels, t) / levels.at(-1)!.factor : 1);

/** Spend times the factor of its time: weights fitted on it are those of factor 1, and the rises keep their whole-number rounding. */
export const normalised = (ivs: readonly Interval[], levels: readonly Level[]): Interval[] =>
  ivs.map(([t0, t1, x, du]) => {
    const f = factorAt(levels, t0);
    return [t0, t1, f === 1 ? x : Object.fromEntries(Object.entries(x).map(([k, usd]) => [k, usd * f])), du];
  });

/** Spend at the limits in force now: weights fitted on it are today's. One level: the intervals unchanged. */
export const atNow = (ivs: readonly Interval[], levels: readonly Level[]): Interval[] => {
  const now = levels.at(-1)!.factor;
  return normalised(
    ivs,
    levels.map((l) => ({ ...l, factor: l.factor / now })),
  );
};

export const LEVEL_BOOTS = 20; // resamples of the fits behind the level search: it reads weights and "other" flags, not the band. 300 found the same levels in 10x the time (32 s, 3000 intervals)

/** Levels of one plan from its 5 h intervals in time order, oldest first; the last one is in force. fit: the fit the weights come from.
 *  Factor 1 = the stretch with most intervals, and every stretch whose middle half of ratios holds that level: the limits are back where they were. */
export function levelsOf(ivs: readonly Interval[], fit: (ivs: readonly Interval[]) => Fit): Level[] {
  let levels: Level[] = [{ from: -Infinity, factor: 1, n: ivs.length }];
  for (let round = 0; round < ROUNDS; round++) {
    const pts = pointsOf(ivs, fit(normalised(ivs, levels))),
      starts = stretchStarts(pts);
    if (starts.length === 1) return [{ from: -Infinity, factor: 1, n: pts.length }];
    const parts = starts.map((s, j) => pts.slice(s, starts[j + 1])),
      main = levelOf(parts.reduce((a, b) => (b.length > a.length ? b : a)));
    const next = parts.map((part, j): Level => {
      const ratios = part.map((p) => p.du / (p.pred * main)),
        same = quantile(ratios, 0.25) <= 1 && quantile(ratios, 0.75) >= 1;
      return { from: j ? part[0]!.t : -Infinity, factor: same ? 1 : levelOf(part) / main, n: part.length };
    });
    const settled = next.length === levels.length && next.every((l, j) => l.from === levels[j]!.from && Math.abs(l.factor / levels[j]!.factor - 1) < 1e-3);
    levels = next;
    if (settled) break;
  }
  return levels;
}
