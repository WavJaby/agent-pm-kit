"""Tests for route_pick.py (D3 + A1 pure functions) and route.py CLI.

Expected numbers are hand-computed in comments, never derived by calling the code under test.
Every closing reason has a test that makes it fire.
Default: read-only (temp directories only)
"""
import json
import math
import os
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts")
ROUTE = os.path.join(SCRIPTS, "route.py")
sys.path.insert(0, SCRIPTS)
import _config  # noqa: E402
import route_pick as rp  # noqa: E402

NOW = 1_800_000_000.0
WEEK = 7 * 86400


def _cfg(**overrides):
    base = {k: v["value"] for k, v in _config.defaults("delegation-orchestrator").items()}
    base.update(overrides)
    return base


def _bench():
    """Minimal bench_view with known logits and task costs."""
    return {
        "kind_proxy": {
            "mechanical": {"quality": "poor", "sources": [{"id": "s1", "weight": 1.0}], "fallback": []},
            "bounded": {"quality": "poor", "sources": [{"id": "s1", "weight": 1.0}], "fallback": []},
            "design": {"quality": "poor", "sources": [{"id": "s1", "weight": 1.0}], "fallback": []},
            "unknown": {"quality": "poor", "sources": [{"id": "s1", "weight": 1.0}], "fallback": []},
        },
        "tabs": {
            "s1": {
                ("opus", "low", "claude-code"): 1.0,
                ("opus", "medium", "claude-code"): 1.0,
                ("haiku", "high", "claude-code"): 1.0,
                ("sonnet", "low", "claude-code"): 1.0,
                ("fable", "high", "claude-code"): 1.0,
                ("gpt-6-luna", "low", "codex"): 0.0,     # z - zf = -1.0 -> p0 = sig(ln(9) - 1) = sig(1.1972) = 0.7680 < 0.85
                ("gpt-6-luna", "high", "codex"): 1.0,    # z - zf = 0.0 -> p0 = 0.90 >= 0.85
                ("gpt-6-luna", "max", "codex"): 1.2,
                ("gemini-4-neon", "low", "antigravity"): 1.0,
                ("gemini-4-neon", "high", "antigravity"): 1.2,
            }
        },
        "task_cost": {
            ("opus", "low"): (4.0, "task"),
            ("opus", "medium"): (6.0, "task"),
            ("haiku", "high"): (0.2, "task"),
            ("sonnet", "low"): (1.0, "task"),
            ("fable", "high"): (2.0, "task"),
            ("gpt-6-luna", "low"): (0.5, "task"),
            ("gpt-6-luna", "high"): (1.0, "task"),
            ("gpt-6-luna", "max"): (2.0, "task"),
            ("gemini-4-neon", "low"): (0.5, "task"),
            ("gemini-4-neon", "high"): (1.5, "task"),
        },
    }


def _fits():
    return {
        "plans": {
            "max5x": {
                "opus": {"w5": 2.0, "w7": 0.2},
                "haiku": {"w5": 2.0, "w7": 0.2},
                "sonnet": {"w5": 2.0, "w7": 0.2},
                "fable": {"w5": 2.0, "w7": 0.2},
            },
            "codex": {
                "gpt-6-luna": {"w5": 5.0, "w7": 0.5},
            },
            "Gemini Models": {
                "gemini-4-neon": {"w5": 3.0, "w7": 0.8},
            },
        },
        "tasks": {},
        "ratio": 2.0,
        "spread": 1.5,
    }


def _acct(acct="a1", harness="claude-code", plan="max5x", used7=20.0, left_h=84.0, used5=10.0, policy="pace", stale=False, scoped7=None):
    return {
        "acct": acct, "budget": acct, "harness": harness, "plan": plan, "policy": policy,
        "name": acct, "t3_provider": None, "reset_at": None,
        "used7": used7, "reset7": NOW + left_h * 3600 if left_h is not None else None,
        "scoped7": scoped7, "used5": used5, "reset5": NOW + 3600 if used5 is not None else None,
        "age_min": 10.0 if stale else 1.0, "stale": stale,
    }


class TestCostOf(unittest.TestCase):
    def test_neon_low_cheaper_than_high_and_scaled_by_ratio(self):
        # neon low: bench 0.5 * ratio 2.0 = 1.0 $ -> pct5h = 3.0, pct7d = 0.8
        # neon high: bench 1.5 * ratio 2.0 = 3.0 $ -> pct5h = 9.0, pct7d = 2.4
        b, f = _bench(), _fits()
        lo = rp.cost_of(("gemini-4-neon", "low", "antigravity"), "bounded", "Gemini Models", b, f, {})
        hi = rp.cost_of(("gemini-4-neon", "high", "antigravity"), "bounded", "Gemini Models", b, f, {})
        self.assertAlmostEqual(lo["usd"], 1.0)
        self.assertAlmostEqual(lo["pct7d"], 0.8)
        self.assertAlmostEqual(hi["usd"], 3.0)
        self.assertLess(lo["pct7d"], hi["pct7d"])
        self.assertEqual(lo["usd_src"], "bench")

    def test_own_median_not_scaled_and_no_ratio_unfitted(self):
        b, f = _bench(), _fits()
        # 3 own tasks: median([0.4, 0.5, 0.6]) = 0.5 $ (not scaled by ratio 2.0) -> pct7d = 0.5 * 0.2 = 0.1
        own = {("haiku", "high", "bounded"): 0.5}
        c = rp.cost_of(("haiku", "high", "claude-code"), "bounded", "max5x", b, f, own)
        self.assertEqual(c["usd_src"], "own")
        self.assertAlmostEqual(c["usd"], 0.5)
        self.assertAlmostEqual(c["pct7d"], 0.1)
        # No ratio -> untried cell is unfitted (never raw bench $)
        f_no_ratio = {**f, "ratio": None}
        u = rp.cost_of(("sonnet", "low", "claude-code"), "bounded", "max5x", b, f_no_ratio, {})
        self.assertIsNone(u["usd"])
        self.assertIsNone(u["pct7d"])


class TestOpenCellsAndP(unittest.TestCase):
    def test_hand_computed_p(self):
        # z == zf -> p0 = 0.9; with done=7, fail=0 -> P = (3*0.9 + 7) / (3 + 7) = 9.7 / 10 = 0.97
        # with done=0, fail=1 -> P = (3*0.9 + 0) / (3 + 1) = 2.7 / 4 = 0.675
        b = _bench()
        fb = ("opus", "medium", "claude-code")
        p1, d1, f1, _ = rp.cell_p("bounded", ("haiku", "high", "claude-code"), {(("haiku", "high", "claude-code"), "bounded"): (7, 0)}, b, fb)
        self.assertAlmostEqual(p1, 0.97, places=6)
        self.assertEqual((d1, f1), (7, 0))
        p2, _, _, _ = rp.cell_p("bounded", ("haiku", "high", "claude-code"), {(("haiku", "high", "claude-code"), "bounded"): (0, 1)}, b, fb)
        self.assertAlmostEqual(p2, 0.675, places=6)

    def test_no_rung_kind_opens_only_to_own_results(self):
        # A1 point 1: design is on no rung -> sonnet (no own design results) is NOT open; opus (with own result) IS open.
        cfg = _cfg()
        b = _bench()
        cells, _ = rp.open_cells("design", cfg, {}, b)
        self.assertEqual(cells, {})
        own = {(("opus", "medium", "claude-code"), "design"): (1, 0)}
        cells2, _ = rp.open_cells("design", cfg, own, b)
        self.assertIn(("opus", "medium", "claude-code"), cells2)
        self.assertNotIn(("sonnet", "low", "claude-code"), cells2)

    def test_open_efforts_includes_lowest_untried_reaching_bar_even_with_higher_tried(self):
        # A1 point 3: luna has 3/3 own results at max in bounded.
        # low has P = 0.768 < 0.85; high has P = 0.90 >= 0.85 -> open efforts = {high, max}, NOT low.
        cfg = _cfg()
        b = _bench()
        own = {(("gpt-6-luna", "max", "codex"), "bounded"): (3, 0)}
        cells, _ = rp.open_cells("bounded", cfg, own, b)
        luna_effs = {c[1] for c in cells if c[0] == "gpt-6-luna"}
        self.assertEqual(luna_effs, {"high", "max"})

    def test_rung_climb_requires_climb_n_and_bar(self):
        cfg = _cfg()
        b = _bench()
        # 4/4 on rung 0 (mechanical) < climb_n (5) -> neon does NOT open on bounded
        own4 = {(("gemini-4-neon", "low", "antigravity"), "mechanical"): (4, 0)}
        cells4, _ = rp.open_cells("bounded", cfg, own4, b)
        self.assertFalse(any(c[0] == "gemini-4-neon" for c in cells4))
        # 5/5 on rung 0 -> neon opens on bounded at low (lowest untried >= 0.85)
        own5 = {(("gemini-4-neon", "low", "antigravity"), "mechanical"): (5, 0)}
        cells5, _ = rp.open_cells("bounded", cfg, own5, b)
        self.assertIn(("gemini-4-neon", "low", "antigravity"), cells5)

    def test_not_trusted_lists_unlisted_offered_models(self):
        cfg = _cfg()
        offer = {"neon": ["gemini-4-neon"], "flash": ["gemini-3.8-flash"], "luna": ["gpt-6-luna"]}
        self.assertEqual(rp.not_trusted(offer, cfg["route.trust"]), ["gemini-3.8-flash"])


class TestRoomAndClosingReasons(unittest.TestCase):
    def test_hand_computed_room_and_order(self):
        # a1: used7=20, left_h=84 (50% of week), c7=0.2*2.0*0.2=0.08 -> left7 = 79.92, room = 79.92 / 50 = 1.5984
        # a2: used7=60, left_h=84 (50% of week), c7=0.08 -> left7 = 39.92, room = 39.92 / 50 = 0.7984
        cfg = _cfg()
        b, f = _bench(), _fits()
        a1 = _acct("a1", used7=20.0, left_h=84.0)
        a2 = _acct("a2", used7=60.0, left_h=84.0)
        res = rp.pick("mechanical", cfg, {}, b, f, [a2, a1], {}, NOW)
        self.assertEqual(res["pick"]["acct"], "a1")
        self.assertAlmostEqual(res["pick"]["room"], 79.92 / 50.0, places=4)
        # burn on a2 puts a2 first despite lower room
        a2_burn = _acct("a2", used7=60.0, left_h=84.0, policy="burn")
        res2 = rp.pick("mechanical", cfg, {}, b, f, [a1, a2_burn], {}, NOW)
        self.assertEqual(res2["pick"]["acct"], "a2")

    def test_every_closing_reason_fires(self):
        p_info = (0.95, 5, 0, "s1")
        cost = {"usd": 1.0, "usd_src": "bench", "pct5h": 20.0, "pct7d": 5.0, "band7": None}
        cell = ("haiku", "high", "claude-code")
        # 1. stop
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(policy="stop"), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "stop")
        # 2. stale
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(stale=True), 0.0, 0.0, 1.5, NOW)
        self.assertTrue(r["closed"].startswith("stale"))
        # 3. no reading
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used7=None), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "no reading")
        # 4. 7d full (used7 >= 100)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used7=100.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "7d full")
        # 5. 5h full (used5 >= 100)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used5=100.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "5h full")
        # 6. 7d full (left7 <= 0: used7=96 + cost7=5 = 101 -> left7=-1)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used7=96.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "7d full")
        # 7. 5h (fit5 = 75 + 0 + 1.5*20 = 105 > 100)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used5=75.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "5h")
        self.assertAlmostEqual(r["fit5"], 105.0)
        # unlimited skips 5h check
        r_unl = rp.eval_cell_on_account(cell, p_info, cost, _acct(used5=75.0, policy="unlimited"), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r_unl["closed"], "")
        # 8. unfitted
        unfit = {"usd": None, "usd_src": None, "pct5h": None, "pct7d": None, "band7": None}
        r = rp.eval_cell_on_account(cell, p_info, unfit, _acct(), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "unfitted")

    def test_fable_takes_fuller_of_used7_and_scoped7(self):
        # used7=20, scoped7=80 -> fable uses 80 -> left7 = 100 - 80 - 5 = 15; room = 15 / 50 = 0.30
        p_info = (0.95, 5, 0, "s1")
        cost = {"usd": 1.0, "usd_src": "bench", "pct5h": 10.0, "pct7d": 5.0, "band7": None}
        r = rp.eval_cell_on_account(("fable", "high", "claude-code"), p_info, cost, _acct(used7=20.0, left_h=84.0, scoped7=80.0), 0.0, 0.0, 1.5, NOW)
        self.assertAlmostEqual(r["used7"], 80.0)
        self.assertAlmostEqual(r["room"], 0.30, places=4)

    def test_fallback_used_when_no_open_good_cell(self):
        # design has no own results -> open_cells is empty -> fallback opus medium on a1
        cfg = _cfg()
        b, f = _bench(), _fits()
        res = rp.pick("design", cfg, {}, b, f, [_acct("a1")], {}, NOW)
        self.assertTrue(res["fallback_used"])
        self.assertEqual(res["pick"]["cell"], ("opus", "medium", "claude-code"))


class TestRouteCli(unittest.TestCase):
    def test_rank_ignores_unknown_old_route_keys(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            home = os.path.realpath(tmp)
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(os.path.join(state, "delegation-orchestrator"), exist_ok=True)
            os.makedirs(os.path.join(state, "routing"), exist_ok=True)
            # Old retired keys present in config.json (while migration is pending)
            with open(os.path.join(state, "delegation-orchestrator", "config.json"), "w", encoding="utf-8") as fh:
                json.dump({"route.pin": {"bounded": "haiku max"}, "route.forbid": {"x": {"model": "gemini-4-carbon"}}}, fh)
            now = time.time()
            with open(os.path.join(state, "usage-log.jsonl"), "w", encoding="utf-8") as fh:
                fh.write(json.dumps({"t": now - 30, "acct": "acct1", "used7": 10, "reset": now + 3 * 86400, "used5": 5, "reset5": now + 3600}) + "\n")
            with open(os.path.join(state, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"acct1": {"plan": "max5x", "policy": "pace"}}}, fh)
            with open(os.path.join(state, "routing", "fits.json"), "w", encoding="utf-8") as fh:
                json.dump({"written": now, "plans": {"max5x": {"opus": {"w5": 2.0, "w7": 0.2}}}, "tasks": [], "ratio": 2.0, "spread": 1.5}, fh)
            env = {**os.environ, "HOME": home, "USERPROFILE": home}
            r = subprocess.run([sys.executable, "-I", ROUTE, "--state", state, "rank", "design", "--json"], env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(r.returncode, 0, r.stderr)
            doc = json.loads(r.stdout)
            self.assertEqual(doc["kind"], "design")
            self.assertEqual(doc["fallback"], "opus medium claude-code")


if __name__ == "__main__":
    unittest.main()
