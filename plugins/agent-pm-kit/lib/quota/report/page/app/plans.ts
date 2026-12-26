// SPDX-License-Identifier: MIT
// What the Advanced page reads off one plan's analysis: models against a base, hours against the mean, limits by day, what was left out. Pure.
import type { Banded, Exclusion, Level, ModelWeight, QuotaAnalysis } from "../../data-files.ts";

/** Where a range lies against a value; same = it holds the value, so no difference is shown. */
export type Side = "more" | "less" | "same";
export const sideOf = ({ lo, hi }: Banded, mark: number): Side => (lo > mark ? "more" : hi < mark ? "less" : "same");

/** a as a multiple of b. Range = lowest a / highest b .. highest a / lowest b, so whenever both ranges hold their true value it holds the true multiple.
 *  Both estimates come from the same measurements, so their errors are linked in a way the file does not carry; a narrower rule (adding the spreads in quadrature) would claim they are independent.
 *  For errors even on a log scale these corners are at least as wide as the multiple's own 10-90 % range under any link, and equal to it only when the two err in opposite directions together. */
export const multiple = (a: Banded, b: Banded): Banded => ({ value: a.value / b.value, lo: a.lo / b.hi, hi: a.hi / b.lo });
const scaled = ({ value, lo, hi }: Banded, by: number): Banded => ({ value: value * by, lo: lo * by, hi: hi * by });

type Estimated = ModelWeight & { pct_per_usd: Banded };
export const isEstimated = (w: ModelWeight): w is Estimated => w.pct_per_usd !== null && w.unusable === null;
/** The chosen model while it has an estimate, else the one with most samples. */
export function baseOf(weights: readonly ModelWeight[], chosen: string | undefined): Estimated | undefined {
  const all = weights.filter(isEstimated);
  return all.find((w) => w.model === chosen) ?? all.sort((a, b) => b.samples - a.samples)[0];
}
/** usd: quota for the same $; task: for one typical task each, null = one of the two has no task on record. The median task has no range of its own, so task carries only that of the $. */
export type Compared = { model: string; usd: Banded; task: Banded | null };
/** Every other model with an estimate, most quota for the same $ first. */
export const comparedTo = (weights: readonly ModelWeight[], base: Estimated): Compared[] =>
  weights
    .filter(isEstimated)
    .filter((w) => w.model !== base.model)
    .map((w) => {
      const usd = multiple(w.pct_per_usd, base.pct_per_usd);
      return { model: w.model, usd, task: w.task_usd === null || !base.task_usd ? null : scaled(usd, w.task_usd / base.task_usd) };
    })
    .sort((a, b) => b.usd.value - a.usd.value);

const BY_CHANCE = 0.2; // a 10-90 % range misses the true value one time in five, so that share of equal hours looks different
export type Hours = {
  /** Hours with an estimate, judged against the mean. */
  judged: { hour: number; side: Side }[];
  /** No more hours differ than chance alone gives, or a single one: a hint, not a finding. */
  hint: boolean;
};
/** null = no mean to judge against, or no hour with an estimate. */
export function hoursOf({ by_hour, usd_per_pct: mean }: Pick<QuotaAnalysis, "by_hour" | "usd_per_pct">): Hours | null {
  if (mean === null) return null;
  const judged = by_hour.flatMap(({ hour, usd_per_pct: band }) => (band ? [{ hour, side: sideOf(band, mean) }] : []));
  return judged.length ? { judged, hint: judged.filter((h) => h.side !== "same").length <= Math.max(1, BY_CHANCE * judged.length) } : null;
}

/** Limits in force at a time; before the first dated change, the first entry's. */
export const levelAt = (levels: readonly Level[], at: number): Level => levels.findLast((l) => l.from === null || l.from <= at) ?? levels[0]!;

/** Kept ones counted less apart from those left out; most frequent reason first. */
export function leftOut(excluded: QuotaAnalysis["fit"]["excluded"]): { less: number; out: number; reasons: [why: Exclusion, count: number][] } {
  const counts = new Map<Exclusion, number>();
  for (const { why } of excluded) counts.set(why, (counts.get(why) ?? 0) + 1);
  const less = counts.get("outlier") ?? 0;
  counts.delete("outlier");
  return { less, out: excluded.length - less, reasons: [...counts].sort(([, a], [, b]) => b - a) };
}
