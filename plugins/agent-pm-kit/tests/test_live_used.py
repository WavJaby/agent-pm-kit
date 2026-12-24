"""Checks S3 live fractional meter estimate: live_used, live_rows, METER_BASE / EST_ERR and forecast/pace_projection r5_hi.

Expected values are hand-derived from req329 D1 / T1 (cases 14-21), never computed by calling the code under test.

Reads: skills/delegation-orchestrator/scripts (quota_pool, quota_lib)
Default: read-only
"""
import os, sys, unittest

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import quota_lib as ql  # noqa: E402
import quota_pool as qp  # noqa: E402

W5 = {"opus": 0.5}
R5 = 20_000
R7 = 700_000


def _rec(t, fam, usd, acct="a1"):
    return (t, fam, "p", (0, 0, 0, 0, 0), usd, acct)


class LiveUsedTest(unittest.TestCase):
    def test_t1_14_crossing_and_spend_after_tc(self):
        # T1.14: readings 39 at t 960, 40 at t 1020 -> tc 990; opus $1.2 at t 1000 -> est 39.5 + 0.6 = 40.1, err 0.25.
        win = [
            {"t": 960, "acct": "a1", "used5": 39, "reset5": R5},
            {"t": 1020, "acct": "a1", "used5": 40, "reset5": R5},
        ]
        est, err = qp.live_used(win, [_rec(1000, "opus", 1.2)], W5, 1.0, qp.EST_ERR["claude"], 1050)
        self.assertAlmostEqual(est, 40.1, places=6)
        self.assertEqual(err, 0.25)

    def test_t1_15_spend_before_tc_ignored(self):
        # T1.15: opus $3 at t 980 (< tc 990) only -> est 39.5, err 0.25.
        win = [
            {"t": 960, "acct": "a1", "used5": 39, "reset5": R5},
            {"t": 1020, "acct": "a1", "used5": 40, "reset5": R5},
        ]
        est, err = qp.live_used(win, [_rec(980, "opus", 3.0)], W5, 1.0, qp.EST_ERR["claude"], 1050)
        self.assertAlmostEqual(est, 39.5, places=6)
        self.assertEqual(err, 0.25)

    def test_crossing_after_a_refill_starts_at_the_refill(self):
        # refill between t 1000 (97) and t 1060 (0), reset unmoved -> tc 1030. $0.4 at 900 is before it, $0.6 at 1050 after: est 0 + 0.5 x 0.6 = 0.3.
        spend = [_rec(900, "opus", 0.4), _rec(1050, "opus", 0.6)]
        win = [{"t": 960, "acct": "a1", "used5": 2, "reset5": R5}, {"t": 1000, "acct": "a1", "used5": 97, "reset5": R5}, {"t": 1060, "acct": "a1", "used5": 0, "reset5": R5}]
        self.assertAlmostEqual(qp.live_used(win, spend, W5, 1.0, qp.EST_ERR["claude"], 1100)[0], 0.3, places=6)
        # first reading after the refill is 3: the 2 read before the refill is no crossing; tc 1030 -> 2.5 + 0.3 = 2.8; the $0.2 at 1010 lies before it
        win[-1]["used5"] = 3
        self.assertAlmostEqual(qp.live_used(win, [*spend, _rec(1010, "opus", 0.2)], W5, 1.0, qp.EST_ERR["claude"], 1100)[0], 2.8, places=6)

    def test_t1_16_cap_at_step_upper_edge(self):
        # T1.16: opus $4 at t 1000 -> 39.5 + 2.0 = 41.5 -> capped 40.5, err 0.25.
        win = [
            {"t": 960, "acct": "a1", "used5": 39, "reset5": R5},
            {"t": 1020, "acct": "a1", "used5": 40, "reset5": R5},
        ]
        est, err = qp.live_used(win, [_rec(1000, "opus", 4.0)], W5, 1.0, qp.EST_ERR["claude"], 1050)
        self.assertAlmostEqual(est, 40.5, places=6)
        self.assertEqual(err, 0.25)

    def test_t1_17_window_open_zero_and_reading_100(self):
        # T1.17: reading 0, no lower reading, opus $0.6 at R - 18000 + 60 -> est 0.3. Reading 100 -> 100.
        open_t = R5 - ql.WINDOW_S["5h"]
        win0 = [{"t": open_t + 120, "acct": "a1", "used5": 0, "reset5": R5}]
        est, err = qp.live_used(win0, [_rec(open_t + 60, "opus", 0.6)], W5, 1.0, qp.EST_ERR["claude"], open_t + 180)
        self.assertAlmostEqual(est, 0.3, places=6)
        self.assertEqual(err, 0.25)

        win100 = [
            {"t": 960, "acct": "a1", "used5": 99, "reset5": R5},
            {"t": 1020, "acct": "a1", "used5": 100, "reset5": R5},
        ]
        est100, err100 = qp.live_used(win100, [_rec(1000, "opus", 1.0)], W5, 1.0, qp.EST_ERR["claude"], 1050)
        self.assertEqual(est100, 100.0)
        self.assertEqual(err100, qp.METER_ERR)

    def test_t1_18_no_estimate_fallbacks(self):
        # T1.18: record since tc with $ None -> est 40, err 0.5; rows start at reading 40 with no 39 before it -> est 40, err 0.5.
        win = [
            {"t": 960, "acct": "a1", "used5": 39, "reset5": R5},
            {"t": 1020, "acct": "a1", "used5": 40, "reset5": R5},
        ]
        est_none, err_none = qp.live_used(win, [_rec(1000, "opus", None)], W5, 1.0, qp.EST_ERR["claude"], 1050)
        self.assertEqual((est_none, err_none), (40.0, 0.5))

        # Unfitted family since tc -> bare integer
        est_unfit, err_unfit = qp.live_used(win, [_rec(1000, "haiku", 1.0)], W5, 1.0, qp.EST_ERR["claude"], 1050)
        self.assertEqual((est_unfit, err_unfit), (40.0, 0.5))

        # Rows start mid-step (no lower reading before 40 in window) -> bare integer
        win_mid = [{"t": 1020, "acct": "a1", "used5": 40, "reset5": R5}]
        est_mid, err_mid = qp.live_used(win_mid, [_rec(1000, "opus", 1.2)], W5, 1.0, qp.EST_ERR["claude"], 1050)
        self.assertEqual((est_mid, err_mid), (40.0, 0.5))

        # Crossing older than spend floor `since` -> bare integer
        est_old, err_old = qp.live_used(win, [_rec(1000, "opus", 1.2)], W5, 1.0, qp.EST_ERR["claude"], 1050, since=1000)
        self.assertEqual((est_old, err_old), (40.0, 0.5))

    def test_t1_19_7d_estimate_and_missing_k(self):
        # T1.19: k 0.13, 7d crossing into 20 at tc7=990, 5h-weighted spend since tc7 = 2.0 % (opus $4) -> est7 = 19.5 + 0.26 = 19.76.
        win = [
            {"t": 960, "acct": "a1", "used7": 19, "reset": R7},
            {"t": 1020, "acct": "a1", "used7": 20, "reset": R7},
        ]
        est, err = qp.live_used(win, [_rec(1000, "opus", 4.0)], W5, 0.13, qp.EST_ERR["claude"], 1050, quota="7d")
        self.assertAlmostEqual(est, 19.76, places=6)
        self.assertEqual(err, 0.25)

        # Missing k -> bare integer
        est_nok, err_nok = qp.live_used(win, [_rec(1000, "opus", 4.0)], W5, None, qp.EST_ERR["claude"], 1050, quota="7d")
        self.assertEqual((est_nok, err_nok), (20.0, 0.5))

    def test_t1_20_codex_and_antigravity(self):
        # T1.20: codex same as T1.14 -> 40.1, err 0.45. Antigravity reading 37.4567 -> 37.4567, err 0.
        win_c = [
            {"t": 960, "acct": "codex", "used5": 39, "reset5": R5},
            {"t": 1020, "acct": "codex", "used5": 40, "reset5": R5},
        ]
        est_c, err_c = qp.live_used(win_c, [_rec(1000, "gpt-6-luna", 1.2, acct="codex")], {"gpt-6-luna": 0.5}, 1.0,
                                    qp.EST_ERR["codex"], 1050, plat="codex")
        self.assertAlmostEqual(est_c, 40.1, places=6)
        self.assertEqual(err_c, 0.45)

        win_ag = [{"t": 1000, "acct": "Gemini Models", "used7": 37.4567, "reset": R7, "used5": None, "reset5": None}]
        est_ag, err_ag = qp.live_used(win_ag, None, None, None, 0.0, 1050, quota="7d", plat="antigravity")
        self.assertAlmostEqual(est_ag, 37.4567, places=6)
        self.assertEqual(err_ag, 0.0)

        rows_ag = qp.live_rows(win_ag, None, lambda _: None, lambda _: None, "antigravity", 1050)
        self.assertEqual(len(rows_ag), 2)
        self.assertAlmostEqual(rows_ag[-1]["used7"], 37.4567, places=6)
        self.assertEqual(rows_ag[-1]["err7"], 0.0)
        self.assertAlmostEqual(rows_ag[-1]["meter7"], 37.4567, places=6)

    def test_t1_21_r5_and_r5_hi_from_live_rows(self):
        # T1.21: est 30.2 at now - 3600, est 38.7 at now (claude, both estimated) -> r5 8.5, r5_hi 8.5 + 0.5 = 9.0;
        # base bare integer (err 0.5) -> r5_hi 8.5 + 0.75 = 9.25.
        now = 5000
        base_t = now - qp.RATE_S["5h"]  # 1400
        r5_reset = now + 10_000
        r7_reset = now + 100 * 3600
        rows_both = [
            {"t": base_t - 230, "acct": "a1", "used5": 29, "reset5": r5_reset, "used7": 10, "reset": r7_reset},
            {"t": base_t - 170, "acct": "a1", "used5": 30, "reset5": r5_reset, "used7": 10, "reset": r7_reset},  # tc = base_t - 200
            {"t": base_t, "acct": "a1", "used5": 30, "reset5": r5_reset, "used7": 10, "reset": r7_reset},
            {"t": now - 230, "acct": "a1", "used5": 38, "reset5": r5_reset, "used7": 11, "reset": r7_reset},
            {"t": now - 170, "acct": "a1", "used5": 39, "reset5": r5_reset, "used7": 11, "reset": r7_reset},  # tc = now - 200
        ]
        spend_both = [
            _rec(base_t - 100, "opus", 1.4),  # 29.5 + 0.7 = 30.2 at base_t
            _rec(now - 100, "opus", 0.4),     # 38.5 + 0.2 = 38.7 at now
        ]
        live = qp.live_rows(rows_both, spend_both, lambda _: W5, lambda _: 0.13, "claude", now)
        fc = qp.forecast(live, "a1", "5h", qp.RATE_S["5h"])
        self.assertAlmostEqual(fc["u0"], 30.2, places=6)
        self.assertAlmostEqual(fc["used"], 38.7, places=6)
        self.assertAlmostEqual(fc["rate"], 8.5, places=6)
        self.assertEqual((fc["err0"], fc["err"]), (0.25, 0.25))
        acct = {"used7": 11.0, "reset7": r7_reset, "used5": 38.7, "reset5": r5_reset, "policy": "pace"}
        p = qp.pace_projection(acct, fc, {"value": 0.13, "lo": 0.13, "hi": 0.13, "n": 10}, now)
        self.assertAlmostEqual(p["r5"], 8.5, places=6)
        self.assertAlmostEqual(p["r5_hi"], 9.0, places=6)

        # Base bare integer (rows start at reading 30 at base_t -> tc unseen -> err0 0.5); now est 38.5 (err 0.25) -> r5 8.5, r5_hi 9.25.
        rows_bare = [
            {"t": base_t, "acct": "a1", "used5": 30, "reset5": r5_reset, "used7": 10, "reset": r7_reset},
            {"t": now - 230, "acct": "a1", "used5": 38, "reset5": r5_reset, "used7": 11, "reset": r7_reset},
            {"t": now - 170, "acct": "a1", "used5": 39, "reset5": r5_reset, "used7": 11, "reset": r7_reset},  # tc = now - 200; no spend -> 38.5
        ]
        live_bare = qp.live_rows(rows_bare, [], lambda _: W5, lambda _: 0.13, "claude", now)
        fc_bare = qp.forecast(live_bare, "a1", "5h", qp.RATE_S["5h"])
        self.assertAlmostEqual(fc_bare["u0"], 30.0, places=6)
        self.assertAlmostEqual(fc_bare["used"], 38.5, places=6)
        self.assertAlmostEqual(fc_bare["rate"], 8.5, places=6)
        self.assertEqual((fc_bare["err0"], fc_bare["err"]), (0.5, 0.25))
        p_bare = qp.pace_projection(acct, fc_bare, {"value": 0.13, "lo": 0.13, "hi": 0.13, "n": 10}, now)
        self.assertAlmostEqual(p_bare["r5"], 8.5, places=6)
        self.assertAlmostEqual(p_bare["r5_hi"], 9.25, places=6)

    def test_live_rows_plateau_100_reset_and_unpriced_spend(self):
        # Plateau at 40 (tc=990) with incremental spend, then 100 (cache reset), then new window at 0, then unpriced spend mid-plateau.
        r5_a = 20_000
        r5_b = 40_000
        open_b = r5_b - ql.WINDOW_S["5h"]  # 22_000
        rows = [
            {"t": 960, "acct": "a1", "used5": 39, "reset5": r5_a},
            {"t": 1020, "acct": "a1", "used5": 40, "reset5": r5_a},           # tc=990, spend $0.4 at 1000 -> 39.5 + 0.2 = 39.7
            {"t": 1080, "acct": "a1", "used5": 40, "reset5": r5_a},           # plateau: +$0.6 at 1050 -> 39.5 + 0.5 = 40.0
            {"t": 1140, "acct": "a1", "used5": 40, "reset5": r5_a},           # plateau: +$None at 1100 -> bare 40.0, err 0.5
            {"t": 1200, "acct": "a1", "used5": 100, "reset5": r5_a},          # 100 -> 100.0, err 0.5
            {"t": open_b + 120, "acct": "a1", "used5": 0, "reset5": r5_b},    # new window open: $0.6 at open_b+60 -> 0.3, err 0.25
            {"t": open_b + 180, "acct": "a1", "used5": 0, "reset5": r5_b},    # plateau: +$0.4 at open_b+150 -> 0.5, err 0.25
        ]
        spend = [
            _rec(1000, "opus", 0.4),
            _rec(1050, "opus", 0.6),
            _rec(1100, "opus", None),
            _rec(open_b + 60, "opus", 0.6),
            _rec(open_b + 150, "opus", 0.4),
        ]
        live = qp.live_rows(rows, spend, lambda _: W5, lambda _: 0.13, "claude", open_b + 240)
        expected = [
            (39.0, 0.5),
            (39.7, 0.25),
            (40.0, 0.25),
            (40.0, 0.5),
            (100.0, 0.5),
            (0.3, 0.25),
            (0.5, 0.25),
            (0.5, 0.25),  # synthetic `now` row at open_b + 240
        ]
        self.assertEqual(len(live), len(expected))
        for r, (exp_u, exp_e) in zip(live, expected):
            self.assertAlmostEqual(r["used5"], exp_u, places=6)
            self.assertEqual(r["err5"], exp_e)


if __name__ == "__main__":
    unittest.main()
