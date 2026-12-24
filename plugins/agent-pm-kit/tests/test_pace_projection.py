"""Checks projection core: window_ratio (k75), two-window pace_projection, fits_view k75 and OWN_MIN_N re-export.

Expected values are hand-derived from req329 D1 / T1 and S8 (cases 1-3, 6, 8, 9, 10), never computed by calling the code under test.

Reads: skills/delegation-orchestrator/scripts (quota_pool, quota_lib, quota_fit, route_pick)
Default: read-only
"""
import os, sys, unittest

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import quota_fit as qf  # noqa: E402
import quota_lib as ql  # noqa: E402
import quota_pool as qp  # noqa: E402
import route_pick as rp  # noqa: E402

NOW = 1_797_073_082


def _fc5(rate, span_s=3600, err=None, err0=None, status="lasts"):
    return {"acct": "a1", "quota": "5h", "t": NOW, "t0": NOW - span_s, "rate": rate, "status": status, "err": err, "err0": err0}


class WindowRatioTest(unittest.TestCase):
    def test_t1_10_window_ratio_hand_derived(self):
        # T1.10: windows (d5 40, d7 5), (d5 60, d7 8), (d5 10, d7 2) -> third excluded (d5 < 20);
        # pooled k = (5 + 8) / (40 + 60) = 13 / 100 = 0.13; per-window k = [0.125, 0.1333333...];
        # inclusive p10 = 0.125 + 0.1 * (8/60 - 0.125) = 0.1258333..., p90 = 0.125 + 0.9 * (8/60 - 0.125) = 0.1325.
        r7 = 100_000
        rows = [
            {"acct": "a1", "t": 1000, "used5": 10, "reset5": 18000, "used7": 20, "reset": r7},
            {"acct": "a1", "t": 5000, "used5": 50, "reset5": 18000, "used7": 25, "reset": r7},
            {"acct": "a1", "t": 20000, "used5": 0, "reset5": 36000, "used7": 25, "reset": r7},
            {"acct": "a1", "t": 25000, "used5": 60, "reset5": 36000 + 30, "used7": 33, "reset": r7 + 20},  # reset jitter <= 120s -> same window
            {"acct": "a1", "t": 40000, "used5": 0, "reset5": 54000, "used7": 33, "reset": r7},
            {"acct": "a1", "t": 45000, "used5": 10, "reset5": 54000, "used7": 35, "reset": r7},
        ]
        res = qp.window_ratio(rows)
        self.assertEqual(set(res), {"a1"})
        st = res["a1"]
        self.assertEqual(st["n"], 2)
        self.assertAlmostEqual(st["value"], 0.13, places=6)
        self.assertAlmostEqual(st["lo"], 0.1258333333, places=6)
        self.assertAlmostEqual(st["hi"], 0.1325, places=6)

    def test_single_window_and_pooled_across_accounts(self):
        # a1: (d5 40, d7 5); a2: (d5 60, d7 8) -> per-acct n=1 (lo==hi==value); pooled matches T1.10.
        r7 = 100_000
        rows = [
            {"acct": "a1", "t": 1000, "used5": 0, "reset5": 18000, "used7": 10, "reset": r7},
            {"acct": "a1", "t": 5000, "used5": 40, "reset5": 18000, "used7": 15, "reset": r7},
            {"acct": "a2", "t": 2000, "used5": 0, "reset5": 19000, "used7": 0, "reset": r7},
            {"acct": "a2", "t": 6000, "used5": 60, "reset5": 19000, "used7": 8, "reset": r7},
        ]
        per = qp.window_ratio(rows)
        self.assertEqual(per["a1"], {"value": 0.125, "lo": 0.125, "hi": 0.125, "n": 1})
        pooled = qp.window_ratio(rows, pooled=True)
        self.assertEqual(pooled["n"], 2)
        self.assertAlmostEqual(pooled["value"], 0.13, places=6)
        self.assertAlmostEqual(pooled["lo"], 0.1258333333, places=6)
        self.assertAlmostEqual(pooled["hi"], 0.1325, places=6)

    def test_7d_reset_splits_5h_window_and_missing_meters_ignored(self):
        # 7d resets mid-5h-window -> segment splits so negative d7 is never formed; second half has d5=25, d7=3 -> k=0.12.
        rows = [
            {"acct": "a1", "t": 1000, "used5": 10, "reset5": 18000, "used7": 90, "reset": 2000},
            {"acct": "a1", "t": 2500, "used5": 20, "reset5": 18000, "used7": 0, "reset": 606800},
            {"acct": "a1", "t": 4000, "used5": 45, "reset5": 18000, "used7": 3, "reset": 606800},
            {"acct": "a2", "t": 1000, "used5": 10, "reset5": 18000, "used7": None, "reset": 2000},
        ]
        res = qp.window_ratio(rows)
        self.assertEqual(set(res), {"a1"})
        self.assertAlmostEqual(res["a1"]["value"], 0.12, places=6)
        self.assertEqual(res["a1"]["n"], 1)


class PaceProjectionTest(unittest.TestCase):
    def test_t1_1_codex_snapshot(self):
        # T1.1: k 0.158, u5 88, t5 3.1 h, r5 43, T 161 h -> cur min(12, 133.3) = 12, n5 = 157.9 / 5 = 31.58,
        # P = 0.158 * (12 + 31.58 * 100) = 500.86 = D; displayed total min(100, 56 + P) = 100; bind5 True; surplus False.
        acct = {"used7": 56.0, "reset7": NOW + 161 * 3600, "used5": 88.0, "reset5": NOW + int(3.1 * 3600), "policy": "pace"}
        k = {"value": 0.158, "lo": 0.150, "hi": 0.166, "n": 70}
        p = qp.pace_projection(acct, _fc5(43.0), k, NOW)
        self.assertAlmostEqual(p["cap7"], 500.86, places=2)
        self.assertAlmostEqual(p["pace_added7"], 500.86, places=2)
        self.assertAlmostEqual(p["at_reset7"], 100.0, places=2)
        self.assertAlmostEqual(p["clamp7"], 44.0 / 161.0, places=6)
        self.assertTrue(p["bind5"])
        self.assertFalse(p["surplus"])

    def test_t1_2_weekly_clamp(self):
        # T1.2: k 0.15, T 10 h, no active 5h window, left7 80 -> D = 0.15 * 200 = 30, clamp7 = 3.0 %/h.
        # r5 20 -> P = 30: not surplus. r5 10 (span 1 h, bare integers -> r5_hi 11), r24 0, k_hi 0.15 -> P_hi = 16.5 < 30: surplus.
        acct = {"used7": 20.0, "reset7": NOW + 10 * 3600, "used5": 0.0, "reset5": None, "policy": "pace"}
        k = {"value": 0.15, "lo": 0.15, "hi": 0.15, "n": 10}
        p20 = qp.pace_projection(acct, _fc5(20.0), k, NOW, 0.0)
        self.assertAlmostEqual(p20["cap7"], 30.0, places=6)
        self.assertAlmostEqual(p20["pace_added7"], 30.0, places=6)
        self.assertAlmostEqual(p20["clamp7"], 3.0, places=6)
        self.assertAlmostEqual(p20["target7"], 8.0, places=6)
        self.assertAlmostEqual(p20["at_reset7"], 50.0, places=6)
        self.assertFalse(p20["surplus"])
        self.assertFalse(p20["bind5"])

        p10 = qp.pace_projection(acct, _fc5(10.0), k, NOW, 0.0)
        self.assertAlmostEqual(p10["r5_hi"], 11.0, places=6)
        self.assertAlmostEqual(p10["pace_added7"], 15.0, places=6)
        self.assertAlmostEqual(p10["at_reset7"], 35.0, places=6)  # used7 20 + P 15
        self.assertAlmostEqual(p10["now7"], 1.5, places=6)
        self.assertTrue(p10["surplus"])
        self.assertFalse(p10["bind5"])

    def test_t1_3_idle(self):
        # T1.3: r5 0 over 1 h, bare integers -> r5_hi 1, k_hi 0.15, T 100 h, left7 50 -> P_hi = 0.15 * 20 * 5 = 15 < 50: surplus.
        acct = {"used7": 50.0, "reset7": NOW + 100 * 3600, "used5": 0.0, "reset5": None, "policy": "pace"}
        k = {"value": 0.15, "lo": 0.15, "hi": 0.15, "n": 10}
        p = qp.pace_projection(acct, _fc5(0.0, status="idle"), k, NOW, 0.0)
        self.assertAlmostEqual(p["r5_hi"], 1.0, places=6)
        self.assertAlmostEqual(p["pace_added7"], 0.0, places=6)
        self.assertAlmostEqual(p["at_reset7"], 50.0, places=6)
        self.assertAlmostEqual(p["now7"], 0.0, places=6)
        self.assertTrue(p["surplus"])

    def test_24h_rate_prevents_idle_hour_surplus_and_caps_at_reset(self):
        # used7 50 leaves 50; T=100 h gives D=0.15 x 20 x 100=300. r5=0 (r5_hi=1) projects P_hi=15.
        # r24=0.75 %7d/h / k 0.15 = 5 %5h/h, so P_hi=75 >= left7; P=75 and at-reset=min(100,50+75)=100.
        acct = {"used7": 50.0, "reset7": NOW + 100 * 3600, "used5": 0.0, "reset5": None, "policy": "pace"}
        k = {"value": 0.15, "lo": 0.15, "hi": 0.15, "n": 10}
        p = qp.pace_projection(acct, _fc5(0.0, status="idle"), k, NOW, 0.75)
        self.assertAlmostEqual(p["pace_added7"], 75.0, places=6)
        self.assertAlmostEqual(p["at_reset7"], 100.0, places=6)
        self.assertAlmostEqual(p["now7"], 0.75, places=6)
        self.assertFalse(p["surplus"])

    def test_full_at7_waits_for_reset_after_a_full_5h_window(self):
        # used7 50 needs 50 / 0.1 = 500 local 5h quota points. The active window has used5=100 and resets in 2 h.
        # r=25 fills each future window in 4 h, then waits 1 h. Four full windows take 20 h; the fifth fills at +24 h after reset, so full_at7 is NOW + 2 + 24 = 26 h.
        acct = {"used7": 50.0, "reset7": NOW + 100 * 3600, "used5": 100.0, "reset5": NOW + 2 * 3600, "policy": "pace"}
        k = {"value": 0.1, "lo": 0.1, "hi": 0.1, "n": 10}
        p = qp.pace_projection(acct, _fc5(25.0), k, NOW, 0.0)
        self.assertAlmostEqual(p["pace_added7"], 196.0, places=6)
        self.assertAlmostEqual(p["at_reset7"], 100.0, places=6)
        self.assertAlmostEqual(p["full_at7"], NOW + 26 * 3600, places=6)

    def test_t1_6_reset_at_honoured(self):
        # T1.6: reset_at 10 h ahead overrides provider reset7 100 h ahead -> T = 10 h, target7 = 80 / 10 = 8.0, D = 30, clamp7 = 3.0.
        acct = {"used7": 20.0, "reset7": NOW + 100 * 3600, "reset_at": NOW + 10 * 3600, "used5": 0.0, "reset5": None, "policy": "pace"}
        k = {"value": 0.15, "lo": 0.15, "hi": 0.15, "n": 10}
        p = qp.pace_projection(acct, _fc5(10.0), k, NOW)
        self.assertAlmostEqual(p["target7"], 8.0, places=6)
        self.assertAlmostEqual(p["cap7"], 30.0, places=6)
        self.assertAlmostEqual(p["clamp7"], 3.0, places=6)

    def test_t1_9_k_missing_and_r5_none(self):
        # T1.9: k missing -> no surplus, cap7/clamp7/at_reset7/full_at7/now7 None (room unclamped).
        acct = {"used7": 50.0, "reset7": NOW + 100 * 3600, "used5": 0.0, "reset5": None, "policy": "pace"}
        for bad_k in (None, {"value": None, "lo": None, "hi": None, "n": 0}):
            p = qp.pace_projection(acct, _fc5(0.0, status="idle"), bad_k, NOW)
            self.assertIsNone(p["k"])
            self.assertIsNone(p["cap7"])
            self.assertIsNone(p["clamp7"])
            self.assertIsNone(p["at_reset7"])
            self.assertIsNone(p["full_at7"])
            self.assertIsNone(p["now7"])
            self.assertFalse(p["surplus"])
            self.assertAlmostEqual(p["target7"], 0.5, places=6)

        # r5 None (short forecast): cap7/clamp7 known, but at_reset7/now7 None and no surplus.
        k = {"value": 0.15, "lo": 0.15, "hi": 0.15, "n": 10}
        p_short = qp.pace_projection(acct, _fc5(None, span_s=300, status="short"), k, NOW)
        self.assertIsNone(p_short["r5"])
        self.assertIsNone(p_short["at_reset7"])
        self.assertIsNone(p_short["full_at7"])
        self.assertIsNone(p_short["now7"])
        self.assertFalse(p_short["surplus"])
        self.assertAlmostEqual(p_short["cap7"], 300.0, places=6)

    def test_policy_and_stale_never_surplus(self):
        base = {"used7": 50.0, "reset7": NOW + 100 * 3600, "used5": 0.0, "reset5": None}
        k = {"value": 0.15, "lo": 0.15, "hi": 0.15, "n": 10}
        fc = _fc5(0.0, status="idle")
        for extra in ({"policy": "burn"}, {"policy": "unlimited"}, {"policy": "stop"}, {"policy": "pace", "stale": True}):
            p = qp.pace_projection({**base, **extra}, fc, k, NOW)
            self.assertFalse(p["surplus"], msg=f"expected no surplus for {extra}")


class WiringTest(unittest.TestCase):
    def test_fits_view_exposes_k75(self):
        self.assertEqual(rp.fits_view(None)["k75"], {})
        self.assertEqual(rp.fits_view({"plans": {}})["k75"], {})
        k75 = {"max5x": {"value": 0.13, "lo": 0.125, "hi": 0.133, "n": 10}}
        self.assertEqual(rp.fits_view({"plans": {}, "k75": k75})["k75"], k75)

    def test_own_min_n_shared_from_quota_lib(self):
        self.assertEqual(ql.OWN_MIN_N, 3)
        self.assertIs(qf.OWN_MIN_N, ql.OWN_MIN_N)
        self.assertIs(rp.OWN_MIN_N, ql.OWN_MIN_N)


H = 3600


class RefillTest(unittest.TestCase):
    """A redeemed bank refills a window without moving its reset (2026-12-25: used7 97 -> 0): every rate and interval is measured from the refill on."""

    @staticmethod
    def rows(points, quota="7d", reset_h=50):
        used, reset = ql.QUOTAS[quota]
        return [{"acct": "a1", "t": NOW + t * H, used: u, reset: NOW + reset_h * H} for t, u in points]

    def test_forecast_rate_starts_at_the_refill(self):
        for quota, rate_s in (("7d", 24 * H), ("5h", 5 * H)):
            # 0 at -2 h -> 6 at 0 = 3 %/h; across the refill it would be (6 - 90) / 5 h < 0
            f = qp.forecast(self.rows([(-5, 90), (-3, 97), (-2, 0), (-1, 2), (0, 6)], quota), "a1", quota, rate_s)
            self.assertEqual((f["t0"], f["u0"]), (NOW - 2 * H, 0))
            self.assertAlmostEqual(f["rate"], 3.0, places=9)
            # just refilled: one reading since -> no rate
            f = qp.forecast(self.rows([(-5, 90), (-1, 97), (0, 0)], quota), "a1", quota, rate_s)
            self.assertEqual((f["status"], f["rate"]), ("short", None))
            # a 1-point drop is rounding: the base stays at -5 h: (92 - 90) / 5 h = 0.4 %/h
            f = qp.forecast(self.rows([(-5, 90), (-3, 92), (-2, 91), (0, 92)], quota), "a1", quota, rate_s)
            self.assertAlmostEqual(f["rate"], 0.4, places=9)

    def test_forecast_compares_the_meter_not_the_estimate(self):
        # live estimate steps back 41.5 -> 40.2 while the meter holds 41: no refill, base stays at -2 h: (42 - 38) / 2 h = 2 %/h
        rows = self.rows([(-2, 38.0), (-1, 41.5), (-0.5, 40.2), (0, 42.0)])
        for r, m in zip(rows, (38.0, 41.0, 41.0, 42.0)):
            r["meter7"] = m
        self.assertAlmostEqual(qp.forecast(rows, "a1", "7d", 24 * H)["rate"], 2.0, places=9)

    def test_intervals_never_cross_a_refill(self):
        # 1 h intervals: 90 -> 94, [94 -> 97 at +0.5 h cut], refill, 0 -> 3. Without the cut: 94 -> 0 = -94.
        rows = self.rows([(0, 90), (1, 94), (1.5, 97), (2, 0), (3, 3)])
        skipped = []
        got = ql.intervals(rows, {}, "7d", H, skipped)
        self.assertEqual([(iv[0], iv[1], iv[3]) for iv in got], [(NOW, NOW + H, 4), (NOW + 2 * H, NOW + 3 * H, 3)])
        self.assertEqual([(s[0], s[1]) for s in skipped], [(NOW + H, NOW + 1.5 * H)])
        # regrown past the start value before the interval closes (10 -> 0 -> 12): only the refill shows it was cut
        self.assertEqual(ql.intervals(self.rows([(0, 10), (0.5, 0), (1, 12)]), {}, "7d", H), [])

    def test_clock_hours_never_cross_a_refill(self):
        h0 = NOW // H  # whole clock hour
        rows = [{"acct": "a1", "t": h0 * H + t * 60, "used7": u, "reset": NOW + 50 * H} for t, u in ((0, 10), (60, 14), (90, 0), (120, 20), (180, 23))]
        # hour 0: 4; hour 1 holds the refill (14 -> 0 -> 20, not a rise of 6): skipped; hour 2: 3
        self.assertEqual([(iv[0] - h0 * H, iv[3]) for iv in ql.intervals(rows, {}, "7d", clock=True)], [(0, 4), (2 * H, 3)])

    def test_window_ratio_splits_at_a_refill(self):
        # one 5 h window: used5 0 -> 40 with used7 90 -> 96 (d7 6), refill, used5 40 -> 80 with used7 0 -> 4 (d7 4): k = (6 + 4) / (40 + 40) = 0.125.
        # Unsplit: d7 = 4 - 90 < 0, the window is lost.
        rows = [{"acct": "a1", "t": NOW + i * 600, "used5": u5, "reset5": NOW + 5 * H, "used7": u7, "reset": NOW + 50 * H}
                for i, (u5, u7) in enumerate(((0, 90), (40, 96), (40, 0), (80, 4)))]
        got = qp.window_ratio(rows, pooled=True)
        self.assertEqual(got["n"], 2)
        self.assertAlmostEqual(got["value"], 0.125, places=9)


def _bank_row(used7, reset_h, banks_h, t_h=0.0, banked_at_h=0.0, platform=None):
    """One usage-log row at NOW + t_h h; reset and bank expiries in hours from NOW."""
    r = {"acct": "a1", "t": NOW + t_h * H, "used7": used7, "reset": NOW + reset_h * H, "banked": [NOW + b * H for b in banks_h], "banked_at": NOW + banked_at_h * H}
    if platform:
        r["platform"] = platform
    return r


class BankResetTest(unittest.TestCase):
    """quota_lib.reset_plan / bank_plan (req:416): when to redeem the next banked reset. Expected values derived by hand in each comment."""

    def plan(self, rows, k=None, pol=None):
        return ql.reset_plan(pol or {}, "a1", NOW, rows, k)

    def test_a_claude_bank_after_reset_counts_and_rate_caps_at_m(self):
        # L = 13, R = now + 35.42 h, E = R + 2 h, k = 0.128 -> m = 100 x 0.128 / 5 = 2.56 %/h.
        # gain now = min(100, 2.56 x 35.42 - 13) = 90.6752 - 13 = 77.6752 > keep = min(100, 2.56 x 2) = 5.12 -> counted, n = 1.
        # D = [R, R]: rate = max(13 / 35.42, 113 / 35.42 = 3.190) -> capped 2.56; reset_at = min(now + 13 / 2.56 h = 5.078125 h, R).
        at, b = self.plan([_bank_row(87, 35.42, [37.42])], k=0.128)
        self.assertAlmostEqual(at, NOW + 5.078125 * H, places=3)
        self.assertEqual((b["n"], b["expires"], b["now"], b["spent"]), (1, NOW + 37.42 * H, False, 0))

    def test_b_claude_bank_late_in_window_is_kept(self):
        # L = 11, R = now + 2.42 h, E = R + 35 h, k = 0.134 -> m = 2.68; gain now = max(0, 2.68 x 2.42 - 11 = -4.51) = 0 < keep 93.8 -> none.
        self.assertEqual(self.plan([_bank_row(89, 2.42, [37.42])], k=0.134), (None, None))

    def test_c_claude_next_window_redeems_at_expiry(self):
        # L = 100, R = now + 168 h, E = now + 35 h <= R -> counted. D = [35, 168]: rates 100/35 = 2.857, 200/168 = 1.190 -> 2.857,
        # capped m = 2.68 -> now + 100 / 2.68 = 37.31 h, after D_0 -> reset_at = now + 35 h.
        at, b = self.plan([_bank_row(0, 168, [35])], k=0.134)
        self.assertAlmostEqual(at, NOW + 35 * H, places=3)
        self.assertEqual(b["n"], 1)

    def test_d_codex_redeems_at_expiry_before_reset(self):
        # Codex: E_1 = now + 58.5 h < R = now + 100 h -> reset_at = E_1; an E_1 after R -> none.
        at, b = self.plan([_bank_row(40, 100, [58.5], platform="codex")])
        self.assertEqual((at, b["expires"]), (NOW + 58.5 * H, NOW + 58.5 * H))
        self.assertEqual(self.plan([_bank_row(40, 100, [120], platform="codex")]), (None, None))

    def test_e_two_claude_banks_before_reset_bind_on_the_second(self):
        # L = 50, R = now + 100 h, E = [20 h, 30 h], k unknown (no cap). D = [20, 30, 100]: 50/20 = 2.5, 150/30 = 5.0, 250/100 = 2.5 -> 5.0;
        # reset_at = min(now + 50 / 5 h = 10 h, D_0 = 20 h) = now + 10 h.
        at, b = self.plan([_bank_row(50, 100, [20, 30])])
        self.assertAlmostEqual(at, NOW + 10 * H, places=3)
        self.assertEqual((b["n"], b["expires"]), (2, NOW + 20 * H))

    def test_e_manual_reset_at_wins(self):
        self.assertEqual(self.plan([_bank_row(0, 168, [35])], k=0.134, pol={"a1": {"reset_at": NOW + 5 * H}}), (NOW + 5 * H, None))
        self.assertEqual(ql.reset_at_of({"a1": {"reset_at": NOW + 5 * H}}, "a1", NOW), NOW + 5 * H)  # no rows: manual only

    def test_e_no_banks(self):
        self.assertEqual(self.plan([_bank_row(50, 100, [])]), (None, None))
        self.assertEqual(self.plan([{"acct": "a1", "t": NOW, "used7": 50, "reset": NOW + 100 * H}]), (None, None))
        self.assertEqual(self.plan([_bank_row(50, 100, [-1])]), (None, None))  # expired bank
        self.assertEqual(self.plan(None), (None, None))

    def test_e_k_unknown_counts_only_banks_before_reset(self):
        # case a without k: E = R + 2 h > R -> not counted.
        self.assertEqual(self.plan([_bank_row(87, 35.42, [37.42])]), (None, None))

    def test_e_claude_redeem_after_bank_read_spends_the_earliest(self):
        # Bank read at -3 h lists [20 h, 30 h]; used7 90 -> 95 -> 5 within one window = a redeem -> E = [30 h].
        # L = 90, R = 100 h: D = [30, 100]: 90/30 = 3.0, 190/100 = 1.9 -> 3.0; reset_at = min(now + 30 h, 30 h) = now + 30 h.
        rows = [_bank_row(90, 100, [20, 30], -3, -3), _bank_row(95, 100, [20, 30], -2, -3), _bank_row(5, 100, [20, 30], -1, -3), _bank_row(10, 100, [20, 30], 0, -3)]
        at, b = self.plan(rows)
        self.assertAlmostEqual(at, NOW + 30 * H, places=3)
        self.assertEqual((b["expires"], b["spent"]), (NOW + 30 * H, 1))
        # a 1-point drop (91 -> 90) is rounding, not a redeem: both banks still count. L = 10, D = [20, 30, 100]:
        # 10/20 = 0.5, 110/30 = 3.667, 210/100 = 2.1 -> 3.667; reset_at = min(now + 10 / 3.667 h = 2.727 h, 20 h).
        noisy = [_bank_row(91, 100, [20, 30], -1, -3), _bank_row(90, 100, [20, 30], 0, -3)]
        at, b = self.plan(noisy)
        self.assertEqual(b["spent"], 0)
        self.assertAlmostEqual(at, NOW + 10 / (110 / 30) * H, places=3)

    def test_e_codex_redeem_moves_reset_and_spends_the_earliest(self):
        # Bank read at -2 h: [40 h, 60 h], reset 50 h; at 0 the reset is 168 h, before the old one passed -> redeem: E = [60 h] < R = 168 h.
        rows = [_bank_row(70, 50, [40, 60], -2, -2, "codex"), _bank_row(0, 168, [40, 60], 0, -2, "codex")]
        at, b = self.plan(rows)
        self.assertEqual((at, b["spent"]), (NOW + 60 * H, 1))

    def test_e_redeem_now_when_full(self):
        # Claude L = 0, E = 5 h <= R = 10 h -> counted; reset_at = now + 0 / rate = now.
        at, b = self.plan([_bank_row(100, 10, [5])])
        self.assertEqual((at, b["now"]), (NOW, True))

    def test_stop_even_ends_toward_the_bank_reset(self):
        # Codex, R = now + 84 h (half the week elapsed: start = now - 84 h), E = now + 28 h -> reset_at = now + 28 h.
        # even share without banks = 84/168 = 50 %; toward reset_at = 84 / (84 + 28) = 75 %. used 70: kept without rows, ended with them.
        def entries():
            return {"a1": {"policy": "stop", "policy_end": "even", "policy_until": NOW + 84 * H}}
        latest = {"a1": {"used": 70, "reset": NOW + 84 * H}}
        rows = {"a1": [_bank_row(70, 84, [28], platform="codex")]}
        e = entries()
        self.assertFalse(ql.end_at_even_rate(e, latest, NOW))
        e = entries()
        self.assertTrue(ql.end_at_even_rate(e, latest, NOW, rows))
        self.assertEqual(e, {})


if __name__ == "__main__":
    unittest.main()
