# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Checks the fits and estimates behind the quota report: flags, robust and batched solvers, hourly trend, quota estimates, Fable 7 d, unpriced column, plan separation.

Expected weights are the constructions' own; expected sums are worked out by hand in the docstrings.

Reads: skills/delegation-orchestrator/scripts; writes only temp dirs
Default: read-only
"""
import argparse, contextlib, io, json, os, random, re, sys, tempfile, unittest
from datetime import datetime

import numpy as np


SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import _paths  # noqa: E402
import quota_fit as qf  # noqa: E402
import quota_lib as q  # noqa: E402
import quota_numeric as qn  # noqa: E402
import quota_pool as qpool  # noqa: E402
import quota_report as qr  # noqa: E402
import quota_series as qs_series  # noqa: E402
from quota_pool import MIN_ACCT_INTERVALS, RATE_S, weight_ctx  # noqa: E402
from quota_report import WINDOW7_S, group_est, t  # noqa: E402

SYN_A, SYN_B = "aaaa00000001", "bbbb00000002"
SYN_C, SYN_D, SYN_E = "cccc00000003", "dddd00000004", "eeee00000005"  # plan pro, detected-tier plan, unknown plan


def _huber_ref(X, Y, iters=50, tol=1e-9):
    """Reference: the per-problem IRLS loop on np.linalg.lstsq (the estimator quota_lib.huber_b stacks), kept independent of quota_lib's solvers."""
    import numpy as np
    sc = lambda r: max(1.4826 * float(np.median(np.abs(r - np.median(r)))), q.ROUND_SD)
    w = np.linalg.lstsq(X, Y, rcond=None)[0]
    for _ in range(iters):
        r = Y - X @ w
        a = np.abs(r) / (q.HUBER_C * sc(r))
        sw = np.sqrt(np.where(a <= 1, 1.0, 1.0 / np.maximum(a, 1e-12)))
        w2 = np.linalg.lstsq(X * sw[:, None], Y * sw, rcond=None)[0]
        done = np.max(np.abs(w2 - w)) <= tol * (1 + np.max(np.abs(w)))
        w = w2
        if done:
            break
    return w


class Fits(unittest.TestCase):
    def setUp(self):
        q.configure(enabled=False)  # never the real cache

    def test_other_client_per_account(self):
        """Spend stays with its account: A spends $10/h and rises 2 %/h at 0.2 %/$ -> no flag; B spends $0 and rises 3 %/h -> every hour "other". Pooled spend would hide B's rise behind A's dollars."""
        hours = lambda ac, du: [(3600 * h, 3600 * (h + 1), {"opus": 10.0} if ac == SYN_A else {}, du) for h in range(6)]
        res = {"opus": (0.2, 0.18, 0.22)}
        self.assertEqual(q.flag(hours(SYN_A, 2), res, 0.4), {})
        self.assertEqual([k for k, *_ in q.flag(hours(SYN_B, 3), res, 0.4).values()], ["other"] * 6)
        rows = [{"t": 60 * i, "used5": i // 30 if ac == SYN_A else i // 20, "reset5": 10 ** 6, "used7": 0, "reset": 10 ** 6, "acct": ac} for i in range(361) for ac in (SYN_A, SYN_B)]
        by = q.intervals_by_acct(rows, {SYN_A: {(m, "opus"): 1.0 for m in range(361)}}, "5h", clock=True)
        self.assertEqual({ac: sorted({sum(iv[2].values()) for iv in v}) for ac, v in by.items()}, {SYN_A: [60.0], SYN_B: [0]})

    def test_robust(self):
        """Synthetic fit intervals, true weight W0 = 0.5 %/$, observed delta = round(cumulative) differences (real integer rounding).
        (a) one interval +3 % on $0 (other machine) -> flagged and excluded; (b) one +8 % rise beyond the prediction band on substantial spend -> outlier kept; weight stays inside the clean fit's band."""
        W0 = 0.5
        rng = random.Random(7)
        spends = [rng.uniform(2, 10) for _ in range(40)]
        cum, ivs = rng.uniform(0, 1), []
        for i, s in enumerate(spends):
            a = round(cum)
            cum += W0 * s
            ivs.append((i * 1800, (i + 1) * 1800, {"opus": s}, round(cum) - a))
        clean, _, _ = q.fit(ivs)
        zero = ivs[:20] + [(20 * 1800, 21 * 1800, {}, 3)] + ivs[20:]
        res, _, n, fl, _ = q.fit(zero, with_flags=True)
        ok_a = fl.get(20, ("",))[0] == "other" and n == len(ivs)
        self.assertTrue(ok_a, f"robust: +3 % on $0 flagged {fl.get(20)}, intervals used {n}/{len(zero)}")
        out = list(ivs)
        peak = max(range(len(spends)), key=spends.__getitem__)
        t0, t1, x, du = out[peak]
        out[peak] = (t0, t1, x, du + 8)
        rob, _, n_out, flo, _ = q.fit(out, with_flags=True)
        lsq, _, _ = q.fit(out, robust=False)
        w, lo, hi = clean["opus"]
        ok_b = lo <= rob["opus"][0] <= hi and flo.get(peak, ("",))[0] == "outlier" and n_out == len(ivs)
        self.assertTrue(ok_b, f"robust: +8 % on substantial spend -> outlier, fit {rob['opus'][0]:.4f} in clean band {lo:.4f}..{hi:.4f} (clean {w:.4f}, least squares {lsq['opus'][0]:.4f})")
        no_spend = q.fit([(0, 3600, {}, 2)], with_flags=True)[3]
        residual = q.flag([(0, 3600, {"opus": 1.0}, 3)], {"opus": (1.0, 0.5, 3.0)}, q.ROUND_SD)
        low = [(0, 3600, {"opus": 0.2}, 3)]
        fit = {"opus": (1.0, 0.5, 1.5)}
        low_tight = q.flag(low, fit, q.ROUND_SD)
        low_wide = q.flag(low, fit, 1.0)
        ok_c = no_spend.get(0, ("",))[0] == "other" and residual.get(0, ("",))[0] == "outlier" and low_tight.get(0, ("",))[0] == "other" and 0 not in low_wide
        self.assertTrue(ok_c, f"flagging: zero spend, low spend with tight vs wide residual allowance, and substantial spend")

    def test_batched_solvers(self):
        """Stacked solvers = the per-problem loops they replaced: lowess_b vs lowess per resample, _lstsq_b vs np.linalg.lstsq, huber_b vs _huber_ref.
        Data carries duplicated points (exact local fits) and a zero column (rank-deficient member -> lstsq fallback). Tolerance 1e-9 relative: float order only."""
        rng = random.Random(7)
        n = 12
        t = [3600.0 * i for i in range(n)]
        y = [rng.uniform(0.5, 2) for _ in t]
        s = [rng.uniform(1, 30) for _ in t]
        idx = np.array([[rng.randrange(n) for _ in range(n)] for _ in range(40)])
        T, Y, S = (np.asarray(v, float)[idx] for v in (t, y, s))
        grid = [t[0] + (t[-1] - t[0]) * j / 20 for j in range(21)]
        stack = qn.lowess_b(T, Y, S, grid)
        one = np.array([[np.nan if v is None else v for v in qn.lowess(list(T[b]), list(Y[b]), list(S[b]), grid)] for b in range(len(T))])
        ok_l = bool(np.array_equal(np.isnan(stack), np.isnan(one)) and np.nanmax(np.abs(stack - one) / np.maximum(1, np.abs(one))) <= 1e-9)
        X = np.array([[rng.uniform(0, 20), rng.uniform(0, 3), 0.0 if i % 2 else rng.uniform(0, 1)] for i in range(30)])
        Yf = X @ np.array([0.3, 1.1, 2.0]) + np.array([rng.gauss(0, 0.5) for _ in range(30)])
        Xs = np.stack([X, X * [1, 1, 0], X[::-1].copy()])  # middle member: zero column
        Ys = np.stack([Yf, Yf, Yf[::-1].copy()])
        ls, hb = q._lstsq_b(Xs, Ys), q.huber_b(Xs, Ys)[0]
        ok_q = all(np.allclose(ls[b], np.linalg.lstsq(Xs[b], Ys[b], rcond=None)[0], rtol=1e-9, atol=1e-12) for b in range(3))
        ok_h = all(np.allclose(hb[b], _huber_ref(Xs[b], Ys[b]), rtol=1e-9, atol=1e-12) for b in range(3))
        ok = ok_l and ok_q and ok_h
        self.assertTrue(ok, f"batched solvers = per-problem loops: lowess {ok_l}, least squares (incl. zero column) {ok_q}, huber {ok_h}")

    def test_hourly_trend(self):
        """Hourly trend on a hand-derived case; expected values are derived here by hand, never from the code under test.
        Hours t = 0, 3600, 7200 s, spend 10 each, du = 1, 0, 0. Tricube k = (1 - d^3)^3, d = |dt| / 10800 s: k(0) = 1, k(1 h) = (26/27)^3 = 17576/19683, k(2 h) = (19/27)^3 = 6859/19683.
        Node 0: sum k s = 10 (19683 + 17576 + 6859) / 19683 = 441180/19683; sum k du = 1 = the floor (inclusive) -> fit 441180/19683 = 22.4143.
        Node 3600: sum k du = 17576/19683 = 0.893 < 1 -> no value. Without the floor: 548350/17576 = 31.2, the spike the floor removes. Node 7200: sum k du = 6859/19683 = 0.348 -> no value.
        Hours (10, 2) at 0, 1 h, 2 h: every resample gives sum k s / sum k du = 10/2 = 5 -> fit = lo = hi = 5 at nodes 0 and 3600.
        A flagged spike hour (500, du 1, at 3 h) changes no run. No step at all (du = 0): no value, trend not drawn; a moved fit value (+0.5) fails the re-derivation."""
        fit, _, _ = qn.ratio_band([0.0, 3600.0, 7200.0], [10.0] * 3, [1.0, 0.0, 0.0], [0.0, 3600.0, 7200.0])
        ok1 = abs(fit[0] - 441180 / 19683) < 1e-9 and fit[1] is None and fit[2] is None
        f2, l2, h2 = qn.ratio_band([0.0, 3600.0, 7200.0], [10.0] * 3, [2.0] * 3, [0.0, 3600.0])
        ok2 = all(abs(v - 5.0) < 1e-9 for v in (*f2, *l2, *h2))
        base = [(0, 10.0, 1), (3600, 10.0, 0), (7200, 10.0, 0)]
        d_a = qr.hourly_data(base, 3600)
        d_b = qr.hourly_data(base + [(10800, 500.0, 1)], 3600, {10800: "outlier"})
        ok3 = d_a["runs"] == d_b["runs"] and len(d_a["runs"]) == 1
        flat = qr.hourly_data([(0, 10.0, 0), (3600, 10.0, 0), (7200, 10.0, 0)], 3600)
        self.assertTrue(ok1 and ok2 and ok3, f"{fit} {f2} {d_a['runs']}")
        self.assertEqual(d_a["runs"][0][2][0], 22.4143)
        self.assertFalse(any(flat["runs"][0][2]))  # no step: no value to draw

    def test_estimates(self):
        """Two-model case on one account; expected numbers worked out here by hand, not taken from quota_report.
        Pooled 5h: opus 0.500 (0.480..0.520), fable 0.200 (0.190..0.210). Pooled 7d: opus 0.050 (0.048..0.052), fable 0.040 (-0.010..0.090): its band reaches 0, so unusable.
        k75 = 0.136 (0.130..0.140), so 1/k75 = 7.35 (7.14..7.69); a pooled 5h weight 0.500 derives 7d 0.068, band 0.0624..0.0728. Fit ratio_of remains a cross-check at 10.0 (9.23..10.83), not the derivation source.
        A's own 5h row for opus: 0.600 (-0.300..0.900): its band reaches 0, so opus 5h falls back to the pooled 0.500 (basis fallback).
        A has no own fable row: fable 5h = pooled 0.200 (basis pooled). Fable 7d has no usable pooled row: derived = 0.200 x 0.136 = 0.0272, band 0.190 x 0.130 .. 0.210 x 0.140 = 0.0247 .. 0.0294, usable (hi <= 2 lo) (basis derived). Opus 7d = pooled 0.050 (basis pooled).
        Spend on A: opus $2.00, fable $5.00.
        Hand: 5h = 2.00 x 0.500 + 5.00 x 0.200 = 2.00 %. 7d = 2.00 x 0.050 + 5.00 x 0.0272 = 0.10 + 0.136 = 0.236 %.
        The second cell adds sonnet $1.00, which has no weight in any window (no pooled row, nothing to derive from): both windows dash."""
        k75 = {"value": 0.136, "lo": 0.130, "hi": 0.140, "n": 10}
        ctx = weight_ctx({"opus": (0.50, 0.48, 0.52), "fable": (0.20, 0.19, 0.21)},
                         {"opus": (0.05, 0.048, 0.052), "fable": (0.04, -0.01, 0.09)},
                         {"A": {"opus": (0.60, -0.30, 0.90)}}, {}, "opus", k75)
        direct_ctx = weight_ctx({"opus": (0.50, 0.48, 0.52)}, {}, {}, {}, "opus", k75)
        direct7, _, _ = qpool.resolve(direct_ctx, "7d", "A", "opus")
        spend = [("A", "opus", 2.00), ("A", "fable", 5.00)]
        v5, _, b5 = group_est(ctx, "5h", spend)
        v7, _, b7 = group_est(ctx, "7d", spend)
        spend2 = spend + [("A", "sonnet", 1.00)]
        d5, _, _ = group_est(ctx, "5h", spend2)
        d7, _, _ = group_est(ctx, "7d", spend2)
        self.assertEqual((round(v5, 9), round(v7, 9), b5, b7), (2.0, 0.236, ["fallback", "pooled"], ["derived", "pooled"]))
        self.assertEqual((d5, d7), (None, None))  # one model without a weight: the whole sum is unknown
        self.assertEqual(tuple(round(v, 9) for v in direct7), (0.068, 0.0624, 0.0728))
        self.assertAlmostEqual(ctx["ratio_of"][0], 10.0)
        self.assertAlmostEqual(ctx["ratio"][0], 7.352941176, places=8)

    def test_fable(self):
        """Fable 7 d on a constructed log (temp files): fable7 = util x 0.5, None before the field (first 120 min); the Fable walk joins the used7 walk on (acct, t0, t1): 11 per account, 22 pooled.
        Constructed weights W_F 0.8, W_O 0.5, W_H 0.1 %/$ (7 d; util stays under 100): the direct and remainder fits recover them exactly, so M = 1.6 with band 1.6..1.6. Expected numbers are the construction's, not quota_report's.
        Exact weights need no rounding: used7 and util are written as floats."""
        W_O, W_F, W_H = 0.5, 0.8, 0.1  # constructed %/$ on seven_day
        base, n_min, field_from = 1794682800, 14 * 60, 120  # whole UTC hour; 14 h of 60 s samples; the Fable field appears at minute 120
        lines, spend, last_f = [], {}, {}
        for ac, off in ((SYN_A, 10), (SYN_B, 20)):
            spend[ac] = {}
            used, fab = 10.0, 0.0  # used7 and Fable share so far: a sample shows the sum over earlier minutes
            for m in range(n_min):
                # periods 7/11/13: a period dividing 60 makes every 1 h sum equal, so the three columns collinear and the remainder unidentified
                op, fa, ha = 0.02 + 0.01 * ((m + off) % 7), 0.015 + 0.01 * ((m + 3 + off) % 11), 0.005 + 0.002 * ((m + off) % 13)
                spend[ac][(base // 60 + m, "opus")], spend[ac][(base // 60 + m, "fable")], spend[ac][(base // 60 + m, "haiku")] = op, fa, ha
                row = {"t": base + 60 * m + off, "used7": used, "reset": base + 7 * 86400, "used5": 0.0, "reset5": base + 5 * 3600, "acct": ac}
                if m >= field_from:
                    row["scoped"], row["scoped_w"] = {"Fable": 2 * fab}, [round(fab)]  # util = fable7 / 0.5
                lines.append(row)
                if m == n_min - 1:
                    last_f[ac] = fab
                used += W_O * op + W_F * fa + W_H * ha
                fab += W_F * fa
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "usage-log.jsonl")
            with open(p, "w", encoding="utf-8") as fh:
                fh.write("\n".join(json.dumps(r) for r in lines) + "\n")
            rows = q.load_samples(0, log=p)
        by7 = q.intervals_by_acct(rows, spend, "7d", WINDOW7_S)
        direct, rem = qpool.fable_fits(by7, rows)
        fd, fr = q.fit(direct, with_flags=True), q.fit(rem, with_flags=True)
        res_d, res_r = fd[0], fr[0]
        wf, wo, wh = res_d[q.FABLE][0], res_r["opus"][0], res_r["haiku"][0]
        ok_fit = len(direct) == 22 and all(abs(a - b) < 1e-6 for a, b in ((wf, W_F), (wo, W_O), (wh, W_H)))
        ok_field = sum(r.get("fable7") is None for r in rows) == 2 * field_from and all(abs(r["fable7"] - r["scoped"]["Fable"] * 0.5) < 1e-12 for r in rows if r.get("fable7") is not None)
        self.assertTrue(ok_fit and ok_field, f"{len(direct)} {wf} {wo} {wh}")
        self.assertEqual(qpool.xcheck(rows), (1440, 0))  # 2 accounts x (840 - 120) samples with the field
        self.assertEqual(qpool.xcheck([dict(r, scoped_w=[r["fable7"] + 3]) for r in rows if r.get("fable7") is not None]), (1440, 1440))
        self.assertEqual([round(v, 6) for v in qr.fable_mult(res_d, res_r)], [1.6, 1.6, 1.6])  # 0.8 / 0.5
        self.assertIn("1.60", qr.fable_head(res_d, res_r, 22, 20))
        self.assertNotIn("1.60", qr.fable_head({}, res_r, 22, 20))

    def test_unpriced_column(self):
        """unpriced_check on synthetic samples, one 5 h window, a row every 1800 s for 80 intervals; sol $4 in each; an unpriced response of 1, 2 or 3 MTok in the odd intervals.
        Consistent: used += 0.5 %/$ x 4 + 0.8 %/MTok x MTok -> every condition holds, weights 0.5 and 0.8. Inconsistent: sol costs 1.0 %/$ in the intervals without an unpriced response and 0.3 with one -> 'pu_differs'.
        Too few: 20 intervals, 10 of them clean -> needs 20. Collinear: every interval holds 2 MTok, none is clean -> not used."""
        B = 1794682800

        def run(n, w_clean, w_mixed, mtok):
            rows, recs, used = [], [], 0.0
            for k in range(n + 1):
                rows.append({"t": B + 1800 * k, "acct": "c", "used5": used, "reset5": B + 10 ** 7, "used7": 0.0, "reset": B + 10 ** 7})
                m = mtok(k)
                recs.append((B + 1800 * k + 900, "sol", "f", (0, 0, 0, 0, 0), 4.0 + (k % 5) * 0.5, "c"))
                if m:
                    recs.append((B + 1800 * k + 900, "rev", "f", (int(m * 1e6), 0, 0, 0, 0), None, "c"))
                used += recs[-1 - bool(m)][4] * (w_mixed if m else w_clean) + 0.8 * m
            c = qpool.unpriced_check(rows, recs, "5h", 1800)
            return {**c, "why": [qr.pu_why(w) for w in c["why"]]}
        odd = lambda k: (k // 2) % 3 + 1 if k % 2 else 0
        good, differs, few, colin = run(80, 0.5, 0.5, odd), run(80, 1.0, 0.3, odd), run(20, 0.5, 0.5, odd), run(80, 0.5, 0.5, lambda k: 2)
        w = {k: v[0] for k, v in good["fit"].items()}
        ok = {"consistent": good["why"] == [] and good["n"] == 80 and abs(w["sol"] - 0.5) < 1e-6 and abs(w[qpool.UNPRICED] - 0.8) < 1e-6 and good["clean"]["sol"][1] == 40,
              "inconsistent": any(x.startswith("sol measured directly") and x.endswith("no overlap: model rejected") for x in differs["why"]), "few": any(t("pu_few", n=10, k=MIN_ACCT_INTERVALS) == x for x in few["why"]), "collinear": bool(colin["why"])}
        self.assertTrue(all(ok.values()), f"unpriced column: {ok}; inconsistent case {differs['why']}")

    def test_plans_kept_apart(self):
        """Plan resolver through the real CLIs, loaders replaced by a synthetic log: pooling stays within a plan.
        Construction: A accounts.json max5x (its CLI tier "pro" loses), B accounts.json "Max 5x" (= max5x), C accounts.json pro, D unlisted with CLI tier "max 20x" (= max20x), E neither (unknown plan, never pooled).
        Every account spends $1/min of opus for 6 h; used rises 1 point every n minutes, so true %/$ = 1/n: A, B n = 20 (0.05), C n = 4 (0.25), D n = 10 (0.10), E n = 5 (0.20).
        A 3600 s interval then rises exactly 60/n points: each plan's pooled fit is exact, any cross-plan mix is not."""
        base = 1794682800
        step = {SYN_A: 20, SYN_B: 20, SYN_C: 4, SYN_D: 10, SYN_E: 5}
        truth = {"max5x": 0.05, "pro": 0.25, "max20x": 0.10, f"unknown-{SYN_E}": 0.20}
        members = {"max5x": [SYN_A, SYN_B], "pro": [SYN_C], "max20x": [SYN_D], f"unknown-{SYN_E}": [SYN_E]}
        pol = {SYN_A: {"plan": "max5x"}, SYN_B: {"plan": "Max 5x"}, SYN_C: {"plan": "pro"}}
        rows = [{"t": base + k + i * 60, "used5": i // n, "used7": i // n, "reset5": base + 86400, "reset": base + 86400 * 3, "acct": ac, "fable7": None}
                for k, (ac, n) in enumerate(step.items()) for i in range(361)]
        rows.sort(key=lambda r: r["t"])
        recs = [(base + i * 60 + 30, "opus", f"s-{ac}", (1000, 0, 0, 0, 0), 1.0, ac) for i in range(360) for ac in step]
        sess = {f"s-{ac}": {"project": "p", "machine": q.LOCAL, "child": False, "parent": None, "title": "", "prompt": f"prompt {ac}", "first": "", "delegated": True, "id": f"s-{ac}", "acct": ac,
                            "task": "shared", "phase": None} for ac in step}
        saved = {n: getattr(q, n) for n in ("load_samples", "load_usage", "load_meters", "policies", "configure", "usage_roots", "PLATFORM_USAGE")}
        saved_entries = _paths.account_entries
        argv = sys.argv

        check = lambda name, ok, detail="": self.assertTrue(ok, f"{name} {detail}")

        def cli(mod, *args):
            sys.argv = ["x", *args]
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                mod.main()
            return buf.getvalue()
        try:
            q.load_samples = lambda since=0, log=None, platform=q.DEFAULT_PLATFORM: [dict(r) for r in rows if r["t"] >= since] if platform == q.DEFAULT_PLATFORM else []
            loads = []  # every source read: ("claude", since) per transcript pass, platform per other-platform load
            q.load_usage = lambda since=0, **kw: (loads.append(("claude", since)), ([r for r in recs if r[0] >= since], sess))[1]
            q.load_meters = lambda platform=q.DEFAULT_PLATFORM, since=0, log=None: []
            q.PLATFORM_USAGE = {p: (lambda since=0, p=p: (loads.append(p), ([], {}, {}))[1]) for p in saved["PLATFORM_USAGE"]}
            q.policies = lambda: pol
            q.configure = lambda **kw: None  # the caller has the cache off; the CLIs must not turn it on
            q.usage_roots = lambda: [(q.LOCAL, "")]
            _paths.account_entries = lambda home=_paths.HOME: [{"acct": SYN_A, "tier": "pro"}, {"acct": SYN_D, "tier": "max 20x"}]  # lib/account.mjs candidates: A's CLI tier loses to its plan, D's names one
            q.detected_plans.cache_clear()
            got = {k: sorted({r["acct"] for r in v}) for k, v in q.by_plan(rows, pol).items()}
            check("grouping", got == members, str(got))
            got_plan = {ac: q.plan_of(pol, ac) for ac in step}
            check("plan resolver: accounts.json first, canon, detected tier, neither", got_plan == {SYN_A: "max5x", SYN_B: "max5x", SYN_C: "pro", SYN_D: "max20x", SYN_E: None}, str(got_plan))
            out = cli(qf, "--window", "3600", "--min-acct", "1")
            pooled = {m.group(1): float(m.group(2)) for m in re.finditer(r"^== pooled plan (\S+) .*\n(?:(?!==).*\n)*?  opus: ([\d.]+) %/\$", out, re.M)}
            alone = {m.group(1): float(m.group(2)) for m in re.finditer(r"^== unknown plan, not pooled: acct (\S+):.*\n(?:(?!==).*\n)*?  opus: ([\d.]+) %/\$", out, re.M)}
            check("quota_fit pooled lines", pooled == {"max5x": 0.05, "pro": 0.25, "max20x": 0.10} and alone == {SYN_E: 0.20} and "== pooled:" not in out, f"{pooled} unknown {alone}")
            out = cli(qf, "--by-task", "--window", "3600")
            w5 = {m.group(1): float(m.group(2)) for m in re.finditer(r"^== plan (\S+)\nweights %/\$ \(pooled[^)]*\): 5h opus ([\d.]+)", out, re.M)}
            est = [float(v) for v in re.findall(r"^shared .*?est 5h ([\d.]+)", out, re.M)]  # $360 per account x the plan's weight; max5x holds two accounts
            check("quota_fit --by-task per plan", w5 == truth and sorted(est) == [36.0, 36.0, 72.0, 90.0], f"weights {w5} est {est}")
            loads.clear()
            args = argparse.Namespace(since=str(base), out=None, window5=3600, window7=3600, top=15, rate5=RATE_S["5h"], rate7=RATE_S["7d"], ledger=None)
            with tempfile.TemporaryDirectory() as d:  # empty icons dir: letter marks
                page, tabs = qr.report(args, now=datetime.fromtimestamp(base + 6 * 3600), icon_dir=d)
            unknown = f"claude:unknown-{SYN_E}"
            self.assertEqual([(tb["key"], tb["label"], tb["tier"]) for tb in tabs], [("all", "All", ""), ("claude:max20x", "Claude Max 20x", "max 20x"), ("claude:max5x", "Claude Max 5x", "max 5x"), ("claude:pro", "Claude Pro", "pro"), (unknown, "Claude unknown plan 1", "")])  # by tier, unknown last and without its account id
            self.assertEqual(sorted(map(str, loads)), sorted(map(str, [("claude", float(base)), *saved["PLATFORM_USAGE"]])))  # each source read once, not once per plan tab
            panes = dict(re.findall(r'<div class="tabp" data-tab="([^"]*)"[^>]*>(.*?)</div><!--tabp-->', page, re.S))
            for plan, weight, usd in (("max20x", "0.100", "10.00"), ("max5x", "0.050", "20.00"), ("pro", "0.250", "4.00"), (f"unknown-{SYN_E}", "0.200", "5.00")):  # $/% = 1 / weight
                with self.subTest(plan=plan):
                    pane = panes[f"claude:{plan}"]
                    row = re.search(r"<tr><td>5h</td><td>(?:<svg.*?</svg>)?opus</td>(.*?)</tr>", pane, re.S).group(1)
                    cells = re.findall(r"<td>([^<]*)</td>", row)
                    self.assertEqual((cells[0], cells[4]), (usd, weight))
                    self.assertEqual(set(re.findall(r'data-block="meter" data-platform="claude" data-acct="([^"]*)"', pane)), set(members[plan]))
                    self.assertEqual([ac for ac in step if ac not in members[plan] and f"s-{ac}" in pane], [])  # no session of another plan
            flagged = lambda: sorted({o[4] for o in qs_series.series(base, 3600) if o[5]})
            self.assertEqual(flagged(), [])
            q.policies = lambda: {ac: {"plan": "one"} for ac in (SYN_A, SYN_B, SYN_C, SYN_D)}  # A-D as one plan -> the odd rates are flagged against the mixed fit
            self.assertNotEqual(flagged(), [])
            q.policies = lambda: pol
            ivs = {k: q.intervals(v, q.spend_buckets(recs), "5h", 3600) for k, v in q.by_plan(rows, pol).items()}  # both plans through one cache file = the uncached fits
            ref = {k: q.fit(v) for k, v in ivs.items()}
            with tempfile.TemporaryDirectory() as d:
                saved["configure"](path=os.path.join(d, "cache.bin"))
                try:
                    warm = [{k: q.fit(v) for k, v in ivs.items()} for _ in range(2)]
                finally:
                    saved["configure"](enabled=False)
            check("cache keeps plans apart", warm == [ref, ref] and ref["max5x"] != ref["pro"])
        finally:
            sys.argv = argv
            _paths.account_entries = saved_entries
            q.detected_plans.cache_clear()
            for n, v in saved.items():
                setattr(q, n, v)


if __name__ == "__main__":
    unittest.main(warnings="ignore")
