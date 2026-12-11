"""Numerics of the quota fits: interval regression (fit, huber, flag) and the trends: LOWESS with its bootstrap band (boot_band, time of day) and the kernel ratio with its band (ratio_band, hourly charts). Pure functions of their arguments.

Cache key of fit, boot_band and ratio_band = sha256 of this file (quota_lib memo, code=(__file__,)). One file, because a result depends on these definitions
and their constants only: nothing outside may change one without changing this file. Imports are stdlib + numpy only (quota_report_check
--selftest checks it). Loading, presentation and the page template stay out, so editing them keeps the memo warm.
"""
import random
import statistics

# LOWESS (local linear, tricube kernel, Cleveland bisquare robustness iterations): the time-of-day trend on the hourly %/$.
# The over-time hourly charts use ratio_band (kernel sums, below) on the same TREND_SPAN_S kernel instead.
# Chosen over a rolling weighted median: points are irregular in time with gaps, LOWESS handles uneven spacing and gives a smooth 2px line
# (dataviz: thin line over recessive points), while a median steps between sample values. Weight = spend s: a point's rounding error is +-1/s.
# TREND_SPAN_S: kernel half-width 3 h -> ~6 hourly points carry each estimate (rounding noise per point ~10-50 %, averaged down ~2.5x) while a
#   change inside one 5 h quota window still shows. Gaps longer than this break the curve: no data, no line.
# TREND_ROBUST_ITERS: 2 = Cleveland's recommended count (LOWESS only). TREND_BOOTS: 10-90 % band from resampling hours within a run (both).
TREND_SPAN_S = 3 * 3600
TREND_ROBUST_ITERS = 2
TREND_BOOTS = 100


# _local_b: a grid point whose weighted offsets are (near) constant has a singular 2x2 system; below this relative determinant it is solved by
# np.linalg.lstsq (minimum norm), as the per-point code did. Far above rounding (1e-16), so every near-singular point takes the exact path.
LOWESS_DET_TOL = 1e-10
# Robustness pass stops for a sample once 6 x median |residual| <= LOWESS_EXACT x mean |y| (R's clowess rule): a bootstrap resample with duplicated points
# is often fitted exactly, its residuals are float rounding, and bisquare weights from them made the band depend on rounding order (old loop vs stack: up to 69 %).
LOWESS_EXACT = 1e-7
LOWESS_CHUNK = 4_000_000  # max elements of one (samples, grid, points) array in the batched LOWESS and ratio_b: bounds memory, not a tuning result


def _local_b(t, y, k_w, g, span, period):
    """Weighted local-linear intercept for a stack: t, y, k_w (B, n), g (B, G) -> (B, G), NaN where < 2 points inside the span."""
    import numpy as np
    off = t[:, None, :] - g[:, :, None]
    if period is not None:
        off = (off + period / 2) % period - period / 2
    d = np.abs(off) / span
    k = np.where(d < 1, (1 - d ** 3) ** 3, 0) * k_w[:, None, :]
    yy = y[:, None, :]
    s0, s1, s2 = k.sum(-1), (k * off).sum(-1), (k * off * off).sum(-1)
    t0, t1 = (k * yy).sum(-1), (k * off * yy).sum(-1)
    det = s0 * s2 - s1 * s1
    enough = (k > 0).sum(-1) >= 2
    sing = enough & ~(det > LOWESS_DET_TOL * s0 * s2)
    with np.errstate(divide="ignore", invalid="ignore"):
        out = np.where(enough & ~sing, (s2 * t0 - s1 * t1) / det, np.nan)
    for b, j in zip(*np.nonzero(sing)):
        sk = np.sqrt(k[b, j])
        A = np.stack([np.ones_like(sk), off[b, j]], 1) * sk[:, None]
        out[b, j] = np.linalg.lstsq(A, y[b] * sk, rcond=None)[0][0]
    return out


def lowess_b(t, y, s, grid, span=TREND_SPAN_S, period=None):
    """Robust weighted local-linear fit (Cleveland: TREND_ROBUST_ITERS bisquare passes) for a stack of samples t, y, s (B, n) at grid (G,) -> (B, G), NaN = None.
    period: circular axis (e.g. 24 h): offsets wrap to [-period/2, period/2), so 23:30 and 00:30 are 1 h apart."""
    import numpy as np
    rob = np.ones_like(y)
    act = np.ones(len(y), bool)
    sc = np.abs(y).mean(axis=1)
    for _ in range(TREND_ROBUST_ITERS):
        fit = _local_b(t[act], y[act], (s * rob)[act], t[act], span, period)
        ya = y[act]
        r = ya - np.where(np.isnan(fit), ya, fit)
        m = np.median(np.abs(r), axis=1)
        exact = 6 * m <= LOWESS_EXACT * sc[act]  # residuals are rounding noise (or all zero): weights from them would be noise too -> stop, keep the current weights
        ia = np.flatnonzero(act)
        upd = ia[~exact]
        u = r[~exact] / (6 * m[~exact])[:, None]
        rob[upd] = np.where(np.abs(u) < 1, (1 - u ** 2) ** 2, 0)
        act[ia[exact]] = False
        if not act.any():
            break
    return _local_b(t, y, s * rob, np.broadcast_to(np.asarray(grid, float), (len(t), len(grid))), span, period)


def lowess(t, y, s, grid, span=TREND_SPAN_S, period=None):
    """Robust weighted local-linear fit at grid positions -> list (None where < 2 points inside the span); one member of lowess_b."""
    import numpy as np
    row = lowess_b(*(np.asarray(v, float)[None] for v in (t, y, s)), grid, span, period)[0]
    return [None if np.isnan(v) else float(v) for v in row]


def boot_band(t, y, s, grid, **kw):
    """LOWESS at grid + bootstrap 10-90 % over resampled points -> (fit, lo, hi); sparse regions get wide bands by construction.
    Resamples are drawn with random.Random(1) in the per-sample order and smoothed as one stack (lowess_b)."""
    import random
    import numpy as np
    fit = lowess(t, y, s, grid, **kw)
    n = len(t)
    draw = random.Random(1).randrange
    idx = np.array([[draw(n) for _ in range(n)] for _ in range(TREND_BOOTS)], dtype=np.intp).reshape(TREND_BOOTS, n)
    T, Y, S = (np.asarray(v, float)[idx] for v in (t, y, s))
    step = max(1, LOWESS_CHUNK // max(1, n * max(n, len(grid))))
    bs = np.concatenate([lowess_b(T[i:i + step], Y[i:i + step], S[i:i + step], grid, **kw) for i in range(0, TREND_BOOTS, step)])
    lo, hi = [], []
    for j in range(len(grid)):
        v = np.sort(bs[:, j][~np.isnan(bs[:, j])])
        lo.append(float(v[len(v) // 10]) if len(v) else None)
        hi.append(float(v[len(v) * 9 // 10]) if len(v) else None)
    return fit, lo, hi


# Hourly trend (over-time charts): $/% at g = sum_i k_i s_i / sum_i k_i du_i, k_i = tricube(|t_i - g| / TREND_SPAN_S), s_i = spend, du_i = quota step.
# Numerator and denominator are smoothed separately over one kernel, then divided: not a smoothed ratio of per-hour $/%.
# Hours with du = 0 stay in the numerator: spend that moved no reading points to a higher $/%. The caller drops flagged hours.
# RATIO_MIN_DPCT: where the kernel sum of du is below this, the ratio divides by rounding noise (no step: 1/0; one step: +-100 %) -> no value there.
#   Basis: 1 % = one integer step of the quota reading (the resolution of du, ROUND_BOUND below); the sum counts such steps.
# No bisquare passes: a ratio has no per-hour residual in its own units. Robustness against flagged hours is the caller's exclusion.
RATIO_MIN_DPCT = 1.0


def ratio_b(t, s, du, g, span=TREND_SPAN_S):
    """Kernel-weighted $/% for a stack: t, s, du (B, n), g (B, G) -> (B, G), NaN where sum k du < RATIO_MIN_DPCT (no value)."""
    import numpy as np
    d = np.abs(t[:, None, :] - g[:, :, None]) / span
    k = np.where(d < 1, (1 - d ** 3) ** 3, 0.0)
    num = (k * s[:, None, :]).sum(-1)
    den = (k * du[:, None, :]).sum(-1)
    return np.where(den >= RATIO_MIN_DPCT, num / np.where(den > 0, den, 1.0), np.nan)


def ratio_band(t, s, du, grid, span=TREND_SPAN_S):
    """Kernel ratio (ratio_b) at grid + bootstrap 10-90 % over resampled hours (random.Random(1), as boot_band) -> (fit, lo, hi) lists in $/%; None = no value."""
    import numpy as np
    t, s, du, g = (np.asarray(v, float) for v in (t, s, du, grid))
    n = len(t)
    fit = ratio_b(t[None], s[None], du[None], g[None], span)[0]
    draw = random.Random(1).randrange
    idx = np.array([[draw(n) for _ in range(n)] for _ in range(TREND_BOOTS)], dtype=np.intp)
    step = max(1, LOWESS_CHUNK // max(1, n * len(g)))
    bs = np.concatenate([ratio_b(t[r], s[r], du[r], np.broadcast_to(g, (len(r), len(g))), span) for r in (idx[i:i + step] for i in range(0, TREND_BOOTS, step))])
    lo, hi = [], []
    for j in range(len(g)):
        v = np.sort(bs[:, j][~np.isnan(bs[:, j])])
        lo.append(float(v[len(v) // 10]) if len(v) else None)
        hi.append(float(v[len(v) * 9 // 10]) if len(v) else None)
    fit_l = [None if np.isnan(x) else float(x) for x in fit]
    return fit_l, [None if f is None else l for f, l in zip(fit_l, lo)], [None if f is None else h for f, h in zip(fit_l, hi)]


# Robust fit constants.
# ROUND_SD: delta of two integer-rounded % readings = true delta + (U1 - U2), U ~ uniform(-0.5, 0.5) -> triangular on (-1, 1), sd 1/sqrt(6);
#   floors the residual scale so a run of exact fits (MAD 0) cannot make every rounding step an outlier.
# HUBER_C: 1.345 sigma = the textbook Huber tuning constant (95 % efficiency vs least squares under normal errors).
# OUTLIER_K: 3 sigma, sigma = 1.4826 x MAD (consistent for the normal sd); one-sided (other clients only add quota): P(false flag) ~0.13 % per interval under normal errors.
# ROUND_BOUND: an observed integer delta lies strictly inside (true - 1, true + 1); a rise > prediction(p90 weights) + 1 cannot be rounding of local spend.
ROUND_SD = 6 ** -0.5
HUBER_C = 1.345
OUTLIER_K = 3.0
ROUND_BOUND = 1.0
OTHER_TAIL_K = 2.326347874  # standard-normal p99 of a one-sided residual in robust-sigma units; retain the full rounding allowance separately
OTHER_LOCAL_SHARE = 0.25  # require >= 3/4 of the observed rise unexplained even at the upper spend estimate
OTHER_MACHINE = "other machine"
OUTLIER = "outlier (cause unknown)"  # flag kind "outlier": real spend, residual too large -> edge lag / attribution, other client or misfit
FLAG_REASON = {"other": OTHER_MACHINE, "outlier": OUTLIER}
# default exclusion: only "other". Huber already down-weights outliers; dropping them too moved the fitted 5h weight below the LS band (0.489 vs 0.492-0.531)
EXCLUDE = ("other",)


def _scale(r):
    """Robust residual scale: 1.4826 x MAD, floored at ROUND_SD."""
    import numpy as np
    return max(1.4826 * float(np.median(np.abs(r - np.median(r)))), ROUND_SD)


def _scale_b(R):
    """_scale per row of R (B, n) -> (B,)."""
    import numpy as np
    med = np.median(R, axis=1, keepdims=True)
    return np.maximum(1.4826 * np.median(np.abs(R - med), axis=1), ROUND_SD)


# _lstsq_b solves the normal equations of the column-normalised design: relative error ~ cond(Gram) x eps. A member whose Gram condition number
# exceeds GRAM_COND_MAX (1e8 -> error <= ~1e-8, below every printed digit) or that has a zero column goes through np.linalg.lstsq instead:
# lstsq's minimum-norm answer for a rank-deficient resample, as the per-sample loop gave.
GRAM_COND_MAX = 1e8


def _lstsq_b(X, Y):
    """Least squares for a stack: X (B, n, p), Y (B, n) -> (B, p). Batched normal equations on unit-norm columns; ill-conditioned members go through np.linalg.lstsq."""
    import numpy as np
    nrm = np.linalg.norm(X, axis=1)  # (B, p)
    ok = (nrm > 0).all(axis=1)
    out = np.empty(X.shape[::2])
    if ok.any():
        Xn = X[ok] / nrm[ok][:, None, :]
        Xt = Xn.transpose(0, 2, 1)
        G = Xt @ Xn
        good = np.linalg.cond(G) < GRAM_COND_MAX
        idx = np.flatnonzero(ok)[good]
        if good.any():
            rhs = Xt[good] @ Y[idx][..., None]
            out[idx] = np.linalg.solve(G[good], rhs)[..., 0] / nrm[idx]
        ok[np.flatnonzero(ok)[~good]] = False
    for b in np.flatnonzero(~ok):
        out[b] = np.linalg.lstsq(X[b], Y[b], rcond=None)[0]
    return out


def huber_b(X, Y, iters=50, tol=1e-9):
    """Huber M-estimate by IRLS for a stack of problems X (B, n, p), Y (B, n), scale re-estimated each step (_scale). -> (w (B, p), sigma (B,)).
    Starts from least squares; each member stops at its own convergence, so the result equals solving the members one by one."""
    import numpy as np
    w = _lstsq_b(X, Y)
    act = np.ones(len(Y), bool)
    for _ in range(iters):
        Xa, Ya, wa = X[act], Y[act], w[act]
        r = Ya - (Xa @ wa[..., None])[..., 0]
        a = np.abs(r) / (HUBER_C * _scale_b(r)[:, None])
        sw = np.sqrt(np.where(a <= 1, 1.0, 1.0 / np.maximum(a, 1e-12)))
        w2 = _lstsq_b(Xa * sw[..., None], Ya * sw)
        conv = np.abs(w2 - wa).max(axis=1) <= tol * (1 + np.abs(wa).max(axis=1))
        w[act] = w2
        act[np.flatnonzero(act)[conv]] = False
        if not act.any():
            break
    return w, _scale_b(Y - (X @ w[..., None])[..., 0])


def huber(X, Y, iters=50, tol=1e-9):
    """Huber M-estimate by IRLS, scale re-estimated each step (_scale). -> (w, sigma). Starts from least squares."""
    w, s = huber_b(X[None], Y[None], iters, tol)
    return w[0], float(s[0])


def flag(ivs, res, sigma):
    """Intervals whose quota rise the fit does not explain -> {index: (kind, detail, info)}, kind in FLAG_REASON; detail = English text (CLI),
    info = {rule: "bound"|"resid", du, pred, hi, sigma} so a report can word it in its own language. One-sided rules (constants above):
    "other": p90 coefficient estimate explains <= OTHER_LOCAL_SHARE of the rise and the rise clears that estimate + p99 residual allowance + rounding.
    "outlier": remaining rises more than OUTLIER_K x sigma above the point estimate. Positive spend with no fitted weight cannot be classified."""
    out = {}
    for i, (_, _, x, du) in enumerate(ivs):
        if any(v > 0 and k not in res for k, v in x.items()):
            continue
        pred = sum(w * x.get(k, 0.0) for k, (w, _, _) in res.items())
        hi = max(0.0, pred, sum(h * x.get(k, 0.0) for k, (_, _, h) in res.items()))
        upper = hi + OTHER_TAIL_K * (sigma if sigma is not None else ROUND_SD) + ROUND_BOUND
        info = {"du": du, "pred": pred, "hi": hi, "sigma": sigma}
        if hi <= OTHER_LOCAL_SHARE * du and du > upper:
            out[i] = ("other", f"+{du} % vs local upper estimate {hi:.2f} % (<= {OTHER_LOCAL_SHARE:.0%} of rise), above {upper:.2f} % with p99 residual + rounding", {**info, "rule": "bound", "upper": upper})
        elif sigma and du - pred > OUTLIER_K * sigma:
            out[i] = ("outlier", f"residual {du - pred:+.2f} % > {OUTLIER_K:g} x sigma {sigma:.2f}", {**info, "rule": "resid"})
    return out


BOOT_CHUNK = 4_000_000  # max elements of one stacked (boots, n, p) design: bounds memory of the batched bootstrap, not a tuning result


def _fit_core(X, Y, boots, seed, robust):
    """Point fit + `boots` bootstrap fits (rows resampled with random.Random(seed), the same draws as a per-sample loop), solved as stacks."""
    import numpy as np
    solve = (lambda A, b: huber_b(A, b)[0]) if robust else _lstsq_b
    w = solve(X[None], Y[None])[0]
    rng, n = random.Random(seed), len(Y)
    draw = rng.randrange
    idx = np.array([[draw(n) for _ in range(n)] for _ in range(boots)], dtype=np.intp).reshape(boots, n)
    step = max(1, BOOT_CHUNK // max(1, X.size))
    b = [solve(X[idx[i:i + step]], Y[idx[i:i + step]]) for i in range(0, boots, step)]
    return w, (np.concatenate(b) if b else np.empty((0, X.shape[1])))


def fit(ivs, boots=300, min_dollars=1.0, seed=1, with_cond=False, robust=True, with_flags=False, exclude=EXCLUDE):
    """delta_used = sum_k w_k * x_k; columns under min_dollars total are dropped. Bootstrap (of the same estimator) resamples intervals.
    robust: Huber IRLS (huber); intervals flagged by `flag` with a kind in `exclude` are dropped and the model refit once. robust=False: plain least squares, no flagging (old method, kept for comparison).
    -> {key: (w, p10, p90)}, rms %, n used [, condition number of the column-normalised design] [, flags {index into ivs: (kind, detail)} (all kinds, excluded or not), sigma]."""
    import numpy as np
    fams = sorted({f for iv in ivs for f in iv[2]})
    tail = lambda c, fl, s: ((c,) if with_cond else ()) + ((fl, s) if with_flags else ())
    if not ivs or not fams:
        return ({}, None, 0) + tail(None, flag(ivs, {}, None) if robust and with_flags else {}, None)
    X = np.array([[iv[2].get(f, 0.0) for f in fams] for iv in ivs])
    Y = np.array([iv[3] for iv in ivs], float)
    keep = [j for j in range(len(fams)) if X[:, j].sum() > min_dollars]
    if not keep:
        return ({}, None, len(ivs)) + tail(None, flag(ivs, {}, None) if robust and with_flags else {}, None)
    Xk = X[:, keep]
    flags, sigma, rows = {}, None, np.arange(len(Y))
    for rnd in range(2 if robust else 1):
        w, b = _fit_core(Xk[rows], Y[rows], boots, seed, robust)
        res = {fams[j]: (float(w[i]), *map(float, np.percentile(b[:, i], [10, 90]))) for i, j in enumerate(keep)}
        if robust:
            sigma = _scale(Y[rows] - Xk[rows] @ w)
        if robust and rnd == 0:
            flags = flag(ivs, res, sigma)
            drop = {i for i, (k, *_) in flags.items() if k in exclude}
            if not drop:
                break
            rows = np.array([i for i in range(len(Y)) if i not in drop], dtype=int)
            keep = [j for j in keep if X[rows, j].sum() > 0]
            if not keep or len(rows) < len(keep) + 1:
                return ({}, None, len(rows)) + tail(None, flags, sigma)
            Xk = X[:, keep]
    r = Y[rows] - Xk[rows] @ w
    rms = float(np.sqrt((r ** 2).mean()))
    cond = float(np.linalg.cond(Xk[rows] / np.linalg.norm(Xk[rows], axis=0))) if with_cond else None
    return (res, rms, len(rows)) + tail(cond, flags, sigma)


# Hour-of-day model: du_i = m_{hour(i)} x sum_f w_f x_if. Bilinear -> alternating Huber (huber_b): w given m (columns x_f m_h), then m given w (columns pred_i on hour h).
# HOUR_PRIOR_N: shrinkage of m_h toward 1 = HOUR_PRIOR_N pseudo-intervals per hour of typical size (median pred) at factor exactly 1; a 1-interval hour lands near
#   halfway between its own ratio and 1, a 20-interval hour moves ~5 %. Hours with no interval stay at 1 (no value printed); a resample that misses an hour
#   puts 1 into its band -> sparse hours get bands pulled over 1, the conservative side.
# Normalisation: spend-weighted mean of m = 1 ("average hour" = the mix-adjusted mean %/$), the scale moved into w. Arithmetic, not geometric: a sparse hour may fit m <= 0.
# HOUR_ALT_ITERS / HOUR_ALT_TOL: a member stops when its max |dm| <= tol, 1000x below the printed 0.01.
HOURS = 24
HOUR_PRIOR_N = 1.0
HOUR_ALT_ITERS = 100
HOUR_ALT_TOL = 1e-5
HOUR_SIMUL = 0.8  # joint coverage of the simultaneous band = the 10-90 % convention of every other band here


def _hour_solve_b(X, H, Y, prior_n):
    """Stack X (B, n, p) spend per family, H (B, n) hour index, Y (B, n) du -> (w (B, p), m (B, HOURS), sigma (B,)), m normalised (comment above)."""
    import numpy as np
    B, n, p = X.shape
    oh = (H[..., None] == np.arange(HOURS)).astype(float)  # (B, n, 24)
    sp = (oh * X.sum(-1)[..., None]).sum(1)  # spend per hour (B, 24)
    m = np.ones((B, HOURS))
    act = np.ones(B, bool)  # each member stops at its own convergence (as huber_b): a stack-wide stop ran every member to the slowest one's count
    for _ in range(HOUR_ALT_ITERS):
        Xa, Ha, Ya0, oa, spa, ma = X[act], H[act], Y[act], oh[act], sp[act], m[act]
        b = len(Xa)
        w = huber_b(Xa * np.take_along_axis(ma, Ha, 1)[..., None], Ya0)[0]
        pred = (Xa @ w[..., None])[..., 0]
        pos = np.where(pred > 0, pred, np.nan)
        c = np.sqrt(prior_n) * np.nan_to_num(np.nanmedian(pos, axis=1), nan=1.0)  # (b,)
        Z = np.concatenate([oa * pred[..., None], np.eye(HOURS)[None] * c[:, None, None]], 1)
        Ya = np.concatenate([Ya0, np.broadcast_to(c[:, None], (b, HOURS))], 1)
        m2 = huber_b(Z, Ya)[0] if prior_n > 0 else _lstsq_b(Z[:, :n], Ya0)
        m2 = np.where(spa > 0, m2, 1.0)
        m2 = m2 / ((spa * m2).sum(1) / spa.sum(1))[:, None]
        conv = np.abs(m2 - ma).max(1) <= HOUR_ALT_TOL
        m[act] = m2
        act[np.flatnonzero(act)[conv]] = False
        if not act.any():
            break
    w = huber_b(X * np.take_along_axis(m, H, 1)[..., None], Y)[0]
    return w, m, _scale_b(Y - (X * np.take_along_axis(m, H, 1)[..., None] @ w[..., None])[..., 0])


def fit_by_hour(ivs, hours, boots=300, seed=1, exclude=EXCLUDE, prior_n=HOUR_PRIOR_N):
    """Mix-adjusted hour-of-day factor. ivs as fit; hours[i] = hour 0-23 of interval i (caller's time zone). Intervals flagged by fit (kinds in exclude) are dropped first;
    families = those fit weights (spend of others ignored). Bootstrap resamples intervals (random.Random(seed), as fit).
    -> {"w": {family: (w, p10, p90)}, "hours": [(hour, m, p10, p90, n intervals, $, simultaneous lo, hi) or None per hour], "n": intervals used, "flags": fit's flags, "sigma": robust scale}."""
    import numpy as np
    base, _, _, flags, _ = fit(ivs, with_flags=True, exclude=exclude, seed=seed)  # same flags as the plain fit (they read its p90 band)
    fams = sorted(base)
    rows = [i for i in range(len(ivs)) if not (i in flags and flags[i][0] in exclude)]
    empty = {"w": {}, "hours": [None] * HOURS, "n": len(rows), "flags": flags, "sigma": None}
    if not fams or len(rows) <= len(fams):
        return empty
    X = np.array([[ivs[i][2].get(f, 0.0) for f in fams] for i in rows])
    H = np.array([hours[i] for i in rows], dtype=np.intp)
    Y = np.array([ivs[i][3] for i in rows], float)
    w, m, sigma = (v[0] for v in _hour_solve_b(X[None], H[None], Y[None], prior_n))
    n = len(Y)
    draw = random.Random(seed).randrange
    idx = np.array([[draw(n) for _ in range(n)] for _ in range(boots)], dtype=np.intp).reshape(boots, n)
    step = max(1, BOOT_CHUNK // ((n + HOURS) * max(HOURS, len(fams))))  # largest stacked design per member: Z (n + 24, 24)
    parts = [_hour_solve_b(X[idx[i:i + step]], H[idx[i:i + step]], Y[idx[i:i + step]], prior_n) for i in range(0, boots, step)]
    bw = np.concatenate([p[0] for p in parts]) if parts else np.empty((0, len(fams)))
    bm = np.concatenate([p[1] for p in parts]) if parts else np.empty((0, HOURS))
    pct = lambda v: tuple(map(float, np.percentile(v, [10, 90]))) if len(v) else (float("nan"),) * 2
    # Simultaneous band (the verdict reads this one): 24 per-hour 10-90 % bands exclude 1 for ~5 hours under no effect at all -> Sidak over the k present hours,
    # z = Phi^-1(1 - (1 - HOUR_SIMUL^(1/k)) / 2). sd_h = max(bootstrap sd, sigma / sqrt(sum pred^2 of the hour) = the LS sd of m_h given w): with ~6 intervals
    # an hour the bootstrap sd came out at about half the analytic one (synthetic null test: 3 of 24 hours falsely flagged by a bootstrap max-t band).
    pred = X @ w  # at factor 1
    k = sum(1 for h in range(HOURS) if (H == h).any())
    z = statistics.NormalDist().inv_cdf(1 - (1 - HOUR_SIMUL ** (1 / k)) / 2)
    out_h = []
    for h in range(HOURS):
        sel = H == h
        if not sel.any():
            out_h.append(None)
            continue
        ss = float((pred[sel] ** 2).sum())
        sd = max(float(bm[:, h].std()) if len(bm) > 1 else 0.0, sigma / np.sqrt(ss) if ss > 0 else float("inf"))
        out_h.append((h, float(m[h]), *pct(bm[:, h]), int(sel.sum()), float(X[sel].sum()), float(m[h]) - z * sd, float(m[h]) + z * sd))
    return {"w": {f: (float(w[j]), *pct(bw[:, j])) for j, f in enumerate(fams)}, "hours": out_h, "n": n, "flags": flags, "sigma": float(sigma)}
