// SPDX-License-Identifier: MIT
// Numerics of the quota fits: interval regression (fit, huber, flag) and the trends: LOWESS with its bootstrap band (bootBand, time of day), kernel ratio with its band (ratioBand, hourly charts).
// Pure functions of their arguments, no import: store.ts NUMERIC_VERSION stands for this file in the memo key, tests/test_quota_store.mjs fails when one moves without the other.

/** Interval [t0, t1, {key: $}, quota rise in %]. */
export type Interval = [t0: number, t1: number, x: Record<string, number>, du: number];
/** Weight and its bootstrap 10-90 % band. */
export type Weight = [w: number, p10: number, p90: number];
export type FlagKind = "other" | "outlier";
/** rule + numbers let a report word the flag in its own language; detail = the English text. */
export type Flag = { kind: FlagKind; detail: string; rule: "bound" | "resid"; du: number; pred: number; hi: number; sigma: number | null; upper?: number };
/** res: {key: weight}; rms %; n = intervals used; cond = condition number of the column-normalised design; flags by index into the input (every kind, excluded or not); sigma = robust scale, null without the robust path. */
export type Fit = { res: Record<string, Weight>; rms: number | null; n: number; cond: number | null; flags: Record<number, Flag>; sigma: number | null };
export type Band = { fit: (number | null)[]; lo: (number | null)[]; hi: (number | null)[] };

type Vec = ArrayLike<number>;

// ---- random draws: MT19937 seeded as CPython's random.Random(seed), randrange as _randbelow_with_getrandbits -> the bootstrap draws the rows of the reference values in tests/fixtures/quota.json

const MT_N = 624,
  MT_M = 397;

export class Random {
  #mt = new Uint32Array(MT_N);
  #i = MT_N;

  /** seed: integer in [0, 2^32). */
  constructor(seed: number) {
    const mt = this.#mt;
    mt[0] = 19650218;
    for (let i = 1; i < MT_N; i++) {
      const p = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
      mt[i] = Math.imul(1812433253, p) + i;
    }
    let i = 1;
    const next = (): void => {
      if (++i >= MT_N) {
        mt[0] = mt[MT_N - 1]!;
        i = 1;
      }
    };
    for (let k = 0; k < MT_N; k++, next()) {
      const p = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
      mt[i] = (mt[i]! ^ Math.imul(p, 1664525)) + seed;
    } // init_by_array, key = [seed]
    for (let k = 1; k < MT_N; k++, next()) {
      const p = mt[i - 1]! ^ (mt[i - 1]! >>> 30);
      mt[i] = (mt[i]! ^ Math.imul(p, 1566083941)) - i;
    }
    mt[0] = 0x80000000;
  }

  #u32(): number {
    const mt = this.#mt;
    if (this.#i >= MT_N) {
      for (let k = 0; k < MT_N; k++) {
        const y = (mt[k]! & 0x80000000) | (mt[(k + 1) % MT_N]! & 0x7fffffff);
        mt[k] = mt[(k + MT_M) % MT_N]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.#i = 0;
    }
    let y = mt[this.#i++]!;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    return (y ^ (y >>> 18)) >>> 0;
  }

  /** Uniform integer in [0, n), 1 <= n < 2^32. */
  randrange(n: number): number {
    const shift = Math.clz32(n);
    let r = this.#u32() >>> shift;
    while (r >= n) r = this.#u32() >>> shift;
    return r;
  }
}

/** `boots` resamples of n row indices. */
function resamples(n: number, boots: number, seed: number): number[][] {
  const rng = new Random(seed);
  return Array.from({ length: boots }, () => Array.from({ length: n }, () => rng.randrange(n)));
}

// ---- small statistics, numpy's definitions

const ascending = (v: Vec): Float64Array => (v instanceof Float64Array ? v.slice() : Float64Array.from(v)).sort();

/** Median; v is reordered. Quickselect (Hoare, median of three): a fit takes some 10^5 medians, sorting for them was a third of its time. */
function median(v: Float64Array): number {
  const n = v.length,
    h = n >> 1;
  for (let lo = 0, hi = n - 1; lo < hi; ) {
    const a = v[lo]!,
      b = v[(lo + hi) >> 1]!,
      c = v[hi]!,
      pivot = a < b ? (b < c ? b : a < c ? c : a) : a < c ? a : b < c ? c : b;
    let i = lo,
      j = hi;
    while (i <= j) {
      while (v[i]! < pivot) i++;
      while (v[j]! > pivot) j--;
      if (i <= j) {
        const x = v[i]!;
        v[i++] = v[j]!;
        v[j--] = x;
      }
    }
    if (h <= j) hi = j;
    else if (h >= i) lo = i;
    else break;
  }
  if (n % 2) return v[h]!;
  let below = v[0]!; // the largest of the lower half: v[0..h) <= v[h]
  for (let i = 1; i < h; i++) if (v[i]! > below) below = v[i]!;
  return (below + v[h]!) / 2;
}

/** numpy percentile, method "linear", its two-sided lerp included. */
function percentile(v: Vec, q: number): number {
  const s = ascending(v),
    at = (q / 100) * (s.length - 1),
    i = Math.floor(at),
    t = at - i;
  const a = s[i]!,
    b = s[Math.min(i + 1, s.length - 1)]!;
  return t >= 0.5 ? b - (b - a) * (1 - t) : a + (b - a) * t;
}

// ---- least squares. X = rows of p columns

function dot(a: Vec, b: Vec): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

const column = (X: readonly Vec[], j: number): Float64Array => Float64Array.from(X, (r) => r[j]!);
const JACOBI_SWEEPS = 60; // bound only: convergence is quadratic, a handful of sweeps for p in the tens

/** One-sided Jacobi SVD of the columns of X: U * s (as columns), V (as columns), singular values s, unordered. */
function jacobi(cols: readonly Float64Array[]): { US: Float64Array[]; V: Float64Array[]; s: number[] } {
  const p = cols.length,
    US = cols.map((c) => Float64Array.from(c));
  const V = cols.map((_, j) => Float64Array.from({ length: p }, (_, i) => (i === j ? 1 : 0)));
  for (let sweep = 0, rotated = true; rotated && sweep < JACOBI_SWEEPS; sweep++) {
    rotated = false;
    for (let i = 0; i < p - 1; i++)
      for (let j = i + 1; j < p; j++) {
        const alpha = dot(US[i]!, US[i]!),
          beta = dot(US[j]!, US[j]!),
          gamma = dot(US[i]!, US[j]!);
        if (gamma === 0 || Math.abs(gamma) <= Number.EPSILON * Math.sqrt(alpha * beta)) continue;
        rotated = true;
        const zeta = (beta - alpha) / (2 * gamma);
        const t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t),
          s = c * t;
        for (const M of [US, V]) {
          const a = M[i]!,
            b = M[j]!;
          for (let k = 0; k < a.length; k++) {
            const x = a[k]!,
              y = b[k]!;
            a[k] = c * x - s * y;
            b[k] = s * x + c * y;
          }
        }
      }
  }
  return { US, V, s: US.map((c) => Math.sqrt(dot(c, c))) };
}

const condOf = (s: readonly number[]): number => Math.max(...s) / Math.min(...s);

/** Minimum-norm least squares; singular values at or below eps * max(n, p) * s_max count as zero (numpy lstsq rcond=None). */
export const lstsqMinNorm = (X: readonly Vec[], y: Vec): number[] =>
  minNorm(
    Array.from({ length: X[0]!.length }, (_, j) => column(X, j)),
    y,
    X.length,
  );

/** cols = columns of the design, n = its rows, all-zero ones left out of cols included. */
function minNorm(cols: readonly Float64Array[], y: Vec, n: number): number[] {
  const p = cols.length,
    { US, V, s } = jacobi(cols);
  const cutoff = Number.EPSILON * Math.max(n, p) * Math.max(...s);
  const w = new Array<number>(p).fill(0);
  for (let i = 0; i < p; i++) {
    if (!(s[i]! > cutoff)) continue;
    const coef = dot(US[i]!, y) / s[i]! / s[i]!;
    for (let j = 0; j < p; j++) w[j]! += V[i]![j]! * coef;
  }
  return w;
}

/** Gaussian elimination with partial pivoting; A is overwritten. */
function solve(A: number[][], b: number[]): number[] {
  const p = b.length;
  for (let k = 0; k < p; k++) {
    let m = k;
    for (let i = k + 1; i < p; i++) if (Math.abs(A[i]![k]!) > Math.abs(A[m]![k]!)) m = i;
    [A[k], A[m]] = [A[m]!, A[k]!];
    [b[k], b[m]] = [b[m]!, b[k]!];
    for (let i = k + 1; i < p; i++) {
      const f = A[i]![k]! / A[k]![k]!;
      for (let j = k; j < p; j++) A[i]![j]! -= f * A[k]![j]!;
      b[i]! -= f * b[k]!;
    }
  }
  for (let k = p - 1; k >= 0; k--) {
    for (let j = k + 1; j < p; j++) b[k]! -= A[k]![j]! * b[j]!;
    b[k]! /= A[k]![k]!;
  }
  return b;
}

// Normal equations of the column-normalised design: relative error ~ cond(Gram) x eps. A Gram condition number above GRAM_COND_MAX (1e8 -> error <= ~1e-8, below every printed digit)
// or a zero column takes the minimum-norm path instead: the answer for a rank-deficient resample.
const GRAM_COND_MAX = 1e8;

/** Rows of p columns on y, for the inner loops of a fit: x holds the rows with a value other than 0, one after another, y theirs, n their number; rest = y of the all-zero rows.
 *  An all-zero row adds exactly 0 to every sum and its residual is its y whatever the weights: only the residual scale needs it. Most intervals of a quota log hold no spend. */
type Design = { x: Float64Array; y: Float64Array; n: number; p: number; rest: Float64Array };
function designOf(X: readonly Vec[], y: Vec, idx: ArrayLike<number> = X.map((_, i) => i), zero = X.map((r) => Array.prototype.every.call(r, (v) => v === 0))): Design {
  const p = X[0]!.length,
    x = new Float64Array(idx.length * p),
    split = new Float64Array(idx.length); // y of the filled rows from the front, of the others from the back
  let n = 0,
    end = idx.length;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k]!,
      row = X[i]!;
    if (zero[i]) {
      split[--end] = y[i]!;
      continue;
    }
    for (let j = 0; j < p; j++) x[n * p + j] = row[j]!;
    split[n++] = y[i]!;
  }
  return { x: x.subarray(0, n * p), y: split.subarray(0, n), n, p, rest: split.subarray(n) };
}

/** Least squares of rows X on y; sw = square root of each row's weight. */
export const lstsq = (X: readonly Vec[], y: Vec, sw?: Vec): number[] => leastSquares(designOf(X, y, undefined, sw && X.map(() => false)), sw);

/** sw: of the rows in x. */
function leastSquares({ x, y, n, p, rest }: Design, sw?: Vec): number[] {
  const g = new Float64Array(p * p),
    b = new Array<number>(p).fill(0);
  for (let i = 0, at = 0; i < n; i++, at += p) {
    // Gram matrix in one pass: a fit solves this some 10^4 times
    const w = sw ? sw[i]! * sw[i]! : 1,
      yi = y[i]!;
    for (let j = 0, gj = 0; j < p; j++, gj += p) {
      const v = w * x[at + j]!;
      b[j]! += v * yi;
      for (let k = 0; k <= j; k++) g[gj + k]! += v * x[at + k]!;
    }
  }
  const G = Array.from({ length: p }, (_, j) => Array.from(g.subarray(j * p, j * p + p)));
  const norm = G.map((r, j) => Math.sqrt(r[j]!));
  if (norm.every((v) => v > 0)) {
    for (let j = 0; j < p; j++) for (let k = 0; k <= j; k++) G[j]![k] = G[k]![j] = G[j]![k]! / (norm[j]! * norm[k]!);
    if (condOf(jacobi(G.map((r) => Float64Array.from(r))).s) < GRAM_COND_MAX)
      return solve(
        G,
        b.map((v, j) => v / norm[j]!),
      ).map((v, j) => v / norm[j]!);
  }
  const cols = Array.from({ length: p }, (_, j) => Float64Array.from({ length: n }, (_, i) => x[i * p + j]! * (sw ? sw[i]! : 1)));
  return minNorm(cols, sw ? y.map((v, i) => v * sw[i]!) : y, n + rest.length);
}

// ---- robust fit constants
// ROUND_SD: delta of two integer-rounded % readings = true delta + (U1 - U2), U ~ uniform(-0.5, 0.5) -> triangular on (-1, 1), sd 1/sqrt(6); floors the residual scale so a run of exact fits (MAD 0) cannot make every rounding step an outlier.
// HUBER_C: 1.345 sigma = the textbook Huber tuning constant (95 % efficiency vs least squares under normal errors).
// OUTLIER_K: 3 sigma, sigma = 1.4826 x MAD (consistent for the normal sd); one-sided (other clients only add quota): P(false flag) ~0.13 % per interval under normal errors.
// ROUND_BOUND: an observed integer delta lies strictly inside (true - 1, true + 1); a rise > prediction(p90 weights) + 1 cannot be rounding of local spend.
export const ROUND_SD = Math.sqrt(1 / 6);
export const HUBER_C = 1.345;
export const OUTLIER_K = 3;
export const ROUND_BOUND = 1;
export const OTHER_TAIL_K = 2.326347874; // standard-normal p99 of a one-sided residual in robust-sigma units; the full rounding allowance is kept separately
export const OTHER_LOCAL_SHARE = 0.25; // require >= 3/4 of the observed rise unexplained even at the upper spend estimate
const MAD_SD = 1.4826; // MAD -> sd of a normal
export const FLAG_REASON: Record<FlagKind, string> = { other: "other machine", outlier: "outlier (cause unknown)" }; // outlier: real spend, residual too large -> edge lag / attribution, other client or misfit
/** Default exclusion: only "other". Huber already down-weights outliers; dropping them too moved the fitted 5h weight below the LS band (0.489 vs 0.492-0.531). */
export const EXCLUDE: readonly FlagKind[] = ["other"];

/** Robust residual scale: MAD_SD x MAD, floored at ROUND_SD. v = scratch of r's length. */
function scale(r: Float64Array, v = new Float64Array(r.length)): number {
  v.set(r);
  const m = median(v);
  for (let i = 0; i < v.length; i++) v[i] = Math.abs(v[i]! - m); // of r in another order: a median does not see it
  return Math.max(MAD_SD * median(v), ROUND_SD);
}

/** Residuals of the rows in x, then those of the all-zero rows. */
function residuals({ x, y, n, p, rest }: Design, w: Vec, r: Float64Array): void {
  for (let i = 0, at = 0; i < n; i++, at += p) {
    let s = 0;
    for (let j = 0; j < p; j++) s += x[at + j]! * w[j]!;
    r[i] = y[i]! - s;
  }
  r.set(rest, n);
}

const HUBER_ITERS = 50,
  HUBER_TOL = 1e-9;

/** Huber M-estimate by IRLS from the least-squares start, scale re-estimated each step. */
export const huber = (X: readonly Vec[], y: Vec): number[] => robust(designOf(X, y));

function robust(X: Design): number[] {
  const size = X.n + X.rest.length,
    r = new Float64Array(size),
    v = new Float64Array(size),
    sw = new Float64Array(X.n);
  let w = leastSquares(X);
  for (let it = 0; it < HUBER_ITERS; it++) {
    residuals(X, w, r);
    const c = HUBER_C * scale(r, v);
    for (let i = 0; i < sw.length; i++) {
      const a = Math.abs(r[i]!) / c;
      sw[i] = a <= 1 ? 1 : Math.sqrt(1 / a);
    }
    const w2 = leastSquares(X, sw);
    const moved = Math.max(...w2.map((v, j) => Math.abs(v - w[j]!))),
      top = Math.max(...w.map(Math.abs));
    w = w2;
    if (moved <= HUBER_TOL * (1 + top)) break;
  }
  return w;
}

/** Intervals whose quota rise the fit does not explain -> {index: Flag}. One-sided rules (constants above):
 *  other: the p90 coefficient estimate explains <= OTHER_LOCAL_SHARE of the rise and the rise clears that estimate + p99 residual allowance + rounding.
 *  outlier: remaining rises more than OUTLIER_K x sigma above the point estimate. Positive spend with no fitted weight cannot be classified. */
export function flag(ivs: readonly Interval[], res: Record<string, Weight>, sigma: number | null): Record<number, Flag> {
  const out: Record<number, Flag> = {},
    fitted = Object.entries(res);
  ivs.forEach(([, , x, du], i) => {
    if (Object.entries(x).some(([k, v]) => v > 0 && !Object.hasOwn(res, k))) return;
    const at = (n: 0 | 2): number => fitted.reduce((s, [k, w]) => s + w[n] * (x[k] ?? 0), 0);
    const pred = at(0),
      hi = Math.max(0, pred, at(2));
    const upper = hi + OTHER_TAIL_K * (sigma ?? ROUND_SD) + ROUND_BOUND;
    if (hi <= OTHER_LOCAL_SHARE * du && du > upper) {
      out[i] = { kind: "other", detail: `+${du} % vs local upper estimate ${hi.toFixed(2)} % (<= ${OTHER_LOCAL_SHARE * 100}% of rise), above ${upper.toFixed(2)} % with p99 residual + rounding`, rule: "bound", du, pred, hi, sigma, upper };
    } else if (sigma && du - pred > OUTLIER_K * sigma) {
      out[i] = { kind: "outlier", detail: `residual +${(du - pred).toFixed(2)} % > ${OUTLIER_K} x sigma ${sigma.toFixed(2)}`, rule: "resid", du, pred, hi, sigma };
    }
  });
  return out;
}

export type FitOptions = { boots?: number; minDollars?: number; seed?: number; robust?: boolean; exclude?: readonly FlagKind[] };

/** rise = sum_k w_k * x_k; keys under minDollars in total are dropped. The bootstrap (of the same estimator) resamples intervals.
 *  robust: Huber IRLS; intervals flagged with a kind in `exclude` are dropped and the model is refit once. robust false: plain least squares, no flags (the comparison column of the report). */
export function fit(ivs: readonly Interval[], { boots = 300, minDollars = 1, seed = 1, robust: huberFit = true, exclude = EXCLUDE }: FitOptions = {}): Fit {
  const keys = [...new Set(ivs.flatMap((iv) => Object.keys(iv[2])))].sort();
  const none = (n: number, flags: Record<number, Flag>, sigma: number | null): Fit => ({ res: {}, rms: null, n, cond: null, flags, sigma });
  const total = (k: string, rows: readonly Interval[]): number => rows.reduce((s, iv) => s + (iv[2][k] ?? 0), 0);
  let keep = keys.filter((k) => total(k, ivs) > minDollars);
  if (!keep.length) return none(ivs.length, huberFit ? flag(ivs, {}, null) : {}, null);
  const solver = huberFit ? robust : leastSquares;
  let rows = ivs,
    flags: Record<number, Flag> = {},
    sigma: number | null = null;
  for (let round = 0; ; round++) {
    const X = rows.map((iv) => Float64Array.from(keep, (k) => iv[2][k] ?? 0)),
      y = Float64Array.from(rows, (iv) => iv[3]),
      zero = X.map((r) => r.every((v) => v === 0));
    const w = solver(designOf(X, y, undefined, zero));
    const b = resamples(y.length, boots, seed).map((idx) => solver(designOf(X, y, idx, zero)));
    const r = Float64Array.from(X, (row, i) => y[i]! - dot(row, w));
    const res = Object.fromEntries(
      keep.map((k, j): [string, Weight] => {
        const v = b.map((m) => m[j]!);
        return [k, [w[j]!, percentile(v, 10), percentile(v, 90)]];
      }),
    );
    if (huberFit) sigma = scale(r);
    if (huberFit && round === 0) {
      flags = flag(ivs, res, sigma);
      const left = ivs.filter((_, i) => !(flags[i] && exclude.includes(flags[i].kind)));
      if (left.length < ivs.length) {
        rows = left;
        keep = keep.filter((k) => total(k, rows) > 0);
        if (!keep.length || rows.length < keep.length + 1) return none(rows.length, flags, sigma);
        continue;
      }
    }
    const unit = keep.map((_, j) => {
      const c = column(X, j),
        n = Math.sqrt(dot(c, c));
      return c.map((v) => v / n);
    });
    return { res, rms: Math.sqrt(dot(r, r) / r.length), n: rows.length, cond: condOf(jacobi(unit).s), flags, sigma };
  }
}

// ---- trends
// LOWESS (local linear, tricube kernel, Cleveland bisquare robustness iterations): the time-of-day trend on the hourly %/$. The over-time hourly charts use ratioBand on the same kernel instead.
// Chosen over a rolling weighted median: points are irregular in time with gaps, LOWESS handles uneven spacing and gives a smooth line, while a median steps between sample values. Weight = spend s: a point's rounding error is +-1/s.
// TREND_SPAN_S: kernel half-width 3 h -> ~6 hourly points carry each estimate (rounding noise per point ~10-50 %, averaged down ~2.5x) while a change inside one 5 h window still shows. Gaps longer than this break the curve: no data, no line.
// TREND_ROBUST_ITERS: 2 = Cleveland's recommended count (LOWESS only). TREND_BOOTS: 10-90 % band from resampling hours within a run (both).
export const TREND_SPAN_S = 3 * 3600;
const TREND_ROBUST_ITERS = 2;
const TREND_BOOTS = 100;
const TREND_SEED = 1;
// A grid point whose weighted offsets are (near) constant has a singular 2x2 system: below this relative determinant the minimum-norm path solves it. Far above rounding (1e-16).
const LOWESS_DET_TOL = 1e-10;
// The robustness pass stops once 6 x median |residual| <= LOWESS_EXACT x mean |y| (R's clowess rule): a resample with duplicated points is often fitted exactly, its residuals are float rounding, and bisquare weights from them made the band depend on rounding order (up to 69 %).
const LOWESS_EXACT = 1e-7;

const tricube = (d: number): number => (d < 1 ? (1 - d ** 3) ** 3 : 0);

/** Weighted local-linear intercept at each grid point; NaN where < 2 points inside the span. */
function local(t: Vec, y: Vec, w: Vec, grid: Vec, span: number, period: number | null): Float64Array {
  const n = t.length,
    off = new Float64Array(n),
    k = new Float64Array(n),
    done = new Map<number, number>(); // by position: clock hours repeat, hundreds of points sit on 24
  const at = (g: number): number => {
    let s0 = 0,
      s1 = 0,
      s2 = 0,
      t0 = 0,
      t1 = 0,
      inside = 0;
    for (let i = 0; i < n; i++) {
      let o = t[i]! - g;
      if (period !== null) {
        o = (o + period / 2) % period;
        o = (o < 0 ? o + period : o) - period / 2;
      }
      const v = tricube(Math.abs(o) / span) * w[i]!;
      off[i] = o;
      k[i] = v;
      if (v > 0) inside++;
      s0 += v;
      s1 += v * o;
      s2 += v * o * o;
      t0 += v * y[i]!;
      t1 += v * o * y[i]!;
    }
    if (inside < 2) return NaN;
    const det = s0 * s2 - s1 * s1;
    if (det > LOWESS_DET_TOL * s0 * s2) return (s2 * t0 - s1 * t1) / det;
    return lstsqMinNorm(
      Array.from(k, (v, i) => [Math.sqrt(v), off[i]! * Math.sqrt(v)]),
      Float64Array.from(k, (v, i) => y[i]! * Math.sqrt(v)),
    )[0]!;
  };
  return Float64Array.from(grid, (g) => {
    let v = done.get(g);
    if (v === undefined) done.set(g, (v = at(g)));
    return v;
  });
}

function lowessAt(t: Vec, y: Vec, s: Vec, grid: Vec, span: number, period: number | null): Float64Array {
  let w = Float64Array.from(s);
  const size = Float64Array.from(y, Math.abs).reduce((a, b) => a + b, 0) / y.length;
  for (let it = 0; it < TREND_ROBUST_ITERS; it++) {
    const f = local(t, y, w, t, span, period);
    const r = f.map((v, i) => (Number.isNaN(v) ? 0 : y[i]! - v));
    const m = 6 * median(r.map(Math.abs));
    if (m <= LOWESS_EXACT * size) break; // residuals are rounding noise: weights from them would be noise too -> keep the current weights
    w = r.map((v, i) => {
      const u = Math.abs(v) / m;
      return u < 1 ? s[i]! * (1 - u ** 2) ** 2 : 0;
    });
  }
  return local(t, y, w, grid, span, period);
}

const orNull = (v: Float64Array): (number | null)[] => Array.from(v, (x) => (Number.isNaN(x) ? null : x));

/** 10-90 % of the bootstrap curves per grid point; null where no resample has a value. */
function band(fitted: Float64Array, curves: Float64Array[]): Band {
  const lo: (number | null)[] = [],
    hi: (number | null)[] = [];
  fitted.forEach((_, j) => {
    const v = ascending(curves.map((c) => c[j]!).filter((x) => !Number.isNaN(x)));
    lo.push(v[Math.floor(v.length / 10)] ?? null);
    hi.push(v[Math.floor((v.length * 9) / 10)] ?? null);
  });
  return { fit: orNull(fitted), lo, hi };
}

const pick = (v: Vec, idx: readonly number[]): Float64Array => Float64Array.from(idx, (i) => v[i]!);

export type TrendOptions = { span?: number; period?: number | null };

/** LOWESS of y(t) with weights s at grid + bootstrap 10-90 % over resampled points; sparse regions get wide bands by construction.
 *  period: circular axis (e.g. 24 h): offsets wrap to [-period/2, period/2), so 23:30 and 00:30 are 1 h apart. */
export function bootBand(t: Vec, y: Vec, s: Vec, grid: Vec, { span = TREND_SPAN_S, period = null }: TrendOptions = {}): Band {
  return band(
    lowessAt(t, y, s, grid, span, period),
    resamples(t.length, TREND_BOOTS, TREND_SEED).map((r) => lowessAt(pick(t, r), pick(y, r), pick(s, r), grid, span, period)),
  );
}

// Hourly trend (over-time charts): $/% at g = sum_i k_i s_i / sum_i k_i du_i, k_i = tricube(|t_i - g| / span), s_i = spend, du_i = quota step. Numerator and denominator are smoothed separately over one kernel, then divided: not a smoothed ratio of per-hour $/%.
// Hours with du = 0 stay in the numerator: spend that moved no reading points to a higher $/%. The caller drops flagged hours. No bisquare passes: a ratio has no per-hour residual in its own units.
// RATIO_MIN_DPCT: below this kernel sum of du the ratio divides by rounding noise -> no value there. Basis: 1 % = one integer step of the quota reading (the resolution of du); the sum counts such steps.
export const RATIO_MIN_DPCT = 1;

function ratioAt(t: Vec, s: Vec, du: Vec, grid: Vec, span: number): Float64Array {
  return Float64Array.from(grid, (g) => {
    let num = 0,
      den = 0;
    for (let i = 0; i < t.length; i++) {
      const k = tricube(Math.abs(t[i]! - g) / span);
      num += k * s[i]!;
      den += k * du[i]!;
    }
    return den >= RATIO_MIN_DPCT ? num / den : NaN;
  });
}

/** Kernel ratio at grid + bootstrap 10-90 % over resampled hours, in $/%; null = no value (band included). */
export function ratioBand(t: Vec, s: Vec, du: Vec, grid: Vec, { span = TREND_SPAN_S }: { span?: number } = {}): Band {
  const b = band(
    ratioAt(t, s, du, grid, span),
    resamples(t.length, TREND_BOOTS, TREND_SEED).map((r) => ratioAt(pick(t, r), pick(s, r), pick(du, r), grid, span)),
  );
  const where = (v: (number | null)[]): (number | null)[] => v.map((x, j) => (b.fit[j] === null ? null : x));
  return { fit: b.fit, lo: where(b.lo), hi: where(b.hi) };
}
