"""Tests for route_pick.py (D3 + A1 pure functions) and route.py CLI.

Expected numbers are hand-computed in comments, never derived by calling the code under test.
Every closing reason has a test that makes it fire.
Default: read-only (temp directories only)
"""
import contextlib
import datetime
import io
import json
import math
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts")
ROUTE = os.path.join(SCRIPTS, "route.py")
sys.path.insert(0, SCRIPTS)
import _config  # noqa: E402
import bench_lib as bl  # noqa: E402
import offer_lib as ol  # noqa: E402
import quota_parse as qp  # noqa: E402
import route as rt  # noqa: E402
import route_log as rl  # noqa: E402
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


def _table(kind, cfg=None, own=None, bench=None, fits=None, done=(), offer=None):
    return rp.build_table(kind, cfg or _cfg(), own or {}, _bench() if bench is None else bench,
                          _fits() if fits is None else fits, done, offer)


def _pick(kind, cfg, own, bench, fits, accounts, running, now, done=(), offer=None, providers=None):
    table = _table(kind, cfg, own, bench, fits, done, offer)
    return rp.pick(kind, cfg, table, fits, accounts, running, now, providers=providers, offer=offer)


def _route_inputs(kind, cfg, bench, fits, offer=None, bench_local=True):
    table = _table(kind, cfg, {}, bench, fits, offer=offer)
    return {"now": NOW, "cfg": cfg, "bad": 0, "own": {}, "bench": bench, "bench_local": bench_local,
            "fits": fits, "fwritten": None, "done": [], "accounts": [], "running": {}, "tables": {kind: table},
            "quota_known": False, "offer": offer or {}, "missing": [], "doc": {"sources": []}}


def _acct(acct="a1", harness="claude-code", plan="max5x", used7=20.0, left_h=84.0, used5=10.0, policy="pace", stale=False, scoped7=None):
    return {
        "acct": acct, "budget": acct, "harness": harness, "plan": plan, "policy": policy,
        "name": acct, "t3_provider": None, "reset_at": None,
        "used7": used7, "reset7": NOW + left_h * 3600 if left_h is not None else None,
        "scoped7": scoped7, "used5": used5, "reset5": NOW + 3600 if used5 is not None else None,
        "age_min": 10.0 if stale else 1.0, "stale": stale,
    }


class TestUnifiedTable(unittest.TestCase):
    def test_fused_cost_benchmark_only_own_only_and_both(self):
        b, f = _bench(), _fits()
        neon = ("gemini-4-neon", "low", "antigravity")
        benchmark_row = _table("bounded", bench=b, fits=f)["by_cell"][neon]
        # Benchmark only: $0.50 x ratio 2 = $1.00; pct7d = $1.00 x 0.8 = 0.80.
        self.assertAlmostEqual(benchmark_row["usd"], 1.0)
        self.assertAlmostEqual(benchmark_row["costs"]["Gemini Models"]["pct7d"], 0.8)

        own_cell = ("sonnet", "low", "claude-code")
        b["task_cost"].pop(("sonnet", "low"))
        own_fits = {**f, "tasks": {"o1": [{"kind": "bounded", "usd": {"sonnet": 0.4}}],
                                    "o2": [{"kind": "bounded", "usd": {"sonnet": 0.6}}]}}
        own_done = [("o1", "bounded", own_cell), ("o2", "bounded", own_cell)]
        own_row = _table("bounded", bench=b, fits=own_fits, done=own_done)["by_cell"][own_cell]
        # Own only: exp((ln 0.4 + ln 0.6) / 2) = sqrt(0.24) = 0.4898979.
        self.assertAlmostEqual(own_row["usd"], math.sqrt(0.24), places=7)
        self.assertEqual(own_row["usd_src"], "own 2")

        b = _bench()
        both_fits = {**f, "tasks": {"b1": [{"kind": "bounded", "usd": {"gemini-4-neon": 0.25}}],
                                     "b2": [{"kind": "bounded", "usd": {"gemini-4-neon": 1.0}}]}}
        both_done = [("b1", "bounded", neon), ("b2", "bounded", neon)]
        both = _table("bounded", bench=b, fits=both_fits, done=both_done)["by_cell"][neon]
        # Both: exp((3 ln 1 + ln 0.25 + ln 1) / 5) = 0.7578583.
        self.assertAlmostEqual(both["usd"], math.exp(math.log(0.25) / 5), places=7)
        self.assertEqual(both["usd_src"], "both 2")

    def test_untrusted_offered_row_is_visible_never_picked_and_cost_unknown(self):
        offer = {"terra": ["gpt-6.1-terra"], "luna": ["gpt-6-luna"], "neon": ["gemini-4-neon"]}
        table = _table("bounded", offer=offer)
        terra = next(r for r in table["rows"] if r["model"] == "gpt-6.1-terra")
        self.assertEqual(terra["state"], "not trusted")
        self.assertIsNone(terra["usd"])
        self.assertTrue(terra["visible"])
        result = rp.pick("bounded", _cfg(), table, _fits(), [_acct("c1", "codex", "codex")], {}, NOW, offer=offer)
        self.assertNotEqual(result["pick"]["cell"][0], "gpt-6.1-terra")

    def test_costless_trusted_row_is_not_a_normal_pick(self):
        cfg = _cfg(**{"route.trust": {**_cfg()["route.trust"], "gpt-6.1-terra": "low"}})
        offer = {"terra": ["gpt-6.1-terra"], "luna": ["gpt-6-luna"]}
        table = _table("bounded", cfg, offer=offer)
        terra = table["by_cell"][("gpt-6.1-terra", "low", "codex")]
        self.assertTrue(terra["trusted"])
        self.assertIsNone(terra["usd"])
        result = rp.pick("bounded", cfg, table, _fits(), [_acct("c1", "codex", "codex")], {}, NOW, offer=offer)
        self.assertNotEqual(result["pick"]["cell"][0], "gpt-6.1-terra")

    def test_hand_computed_probability_is_in_table(self):
        cell = ("haiku", "high", "claude-code")
        own_pass = {(cell, "bounded"): (7, 0)}
        own_fail = {(cell, "bounded"): (0, 1)}
        # z = z_f -> p0 = .9; pass: (3*.9 + 7)/(3+7) = .97; fail: (3*.9)/(3+1) = .675.
        p1 = _table("bounded", own=own_pass)["by_cell"][cell]
        p2 = _table("bounded", own=own_fail)["by_cell"][cell]
        self.assertAlmostEqual(p1["P"], 0.97)
        self.assertEqual((p1["pass_weight"], p1["fail_weight"]), (7, 0))
        self.assertAlmostEqual(p2["P"], 0.675)

    def test_no_rung_opens_only_cells_with_own_results(self):
        opus = ("opus", "medium", "claude-code")
        empty = _table("design")
        self.assertFalse(any(r["state"] == "open" for r in empty["rows"]))
        own = {(opus, "design"): (1, 0)}
        opened = _table("design", own=own)
        self.assertEqual(opened["by_cell"][opus]["state"], "open")
        self.assertNotEqual(opened["by_cell"][("sonnet", "low", "claude-code")]["state"], "open")

    def test_tried_effort_and_lowest_untried_passing_effort_share_table(self):
        own = {(("gpt-6-luna", "max", "codex"), "bounded"): (3, 0)}
        table = _table("bounded", own=own)
        opened = {r["cell"][1] for r in table["rows"] if r["cell"][0] == "gpt-6-luna" and r["state"] == "open"}
        # Low P = sig(ln 9 - 1) = .768 < .85; high P = .90; max is tried and passes.
        self.assertEqual(opened, {"high", "max"})

    def test_climb_requires_count_and_pass_bar(self):
        cell = ("gemini-4-neon", "low", "antigravity")
        four = {(cell, "mechanical"): (4, 0)}
        five = {(cell, "mechanical"): (5, 0)}
        self.assertNotEqual(_table("bounded", own=four)["by_cell"][cell]["state"], "open")
        self.assertEqual(_table("bounded", own=five)["by_cell"][cell]["state"], "open")


class TestTry(unittest.TestCase):
    C = ("gpt-6-luna", "high", "codex")
    X = ("gpt-6.1-terra", "low", "codex")

    def fixture(self, **changes):
        chosen = {"cell": self.C, "source_scores": {"terminal-eval": 50.0}, "costs": {"codex": {"pct7d": 0.5}},
                  "benchmark_usd": 0.5, "usd": 1.0, "own_results": 1}
        row = {"cell": self.X, "off": False, "try_path": True, "own_results": 0, "model_own_results": 0, "effort": "low", "effort_measured": True,
               "source_scores": {"terminal-eval": 50.0}, "costs": {"codex": {"pct7d": 0.4}}, "benchmark_usd": 0.2,
               "usd": 0.4, "P": 0.9, "state": "not trusted"}
        row.update(changes)
        return {"bar": 0.82, "by_cell": {self.C: chosen}, "rows": [row]}, {"cell": self.C, "plan": "codex"}

    def test_costed_candidate_qualifies_at_equal_score_and_80_percent(self):
        table, picked = self.fixture()
        # $0.40 / $0.50 = 80%; source scores tie at 50, so both inclusive bounds pass.
        got = rp.try_for(table, picked)
        self.assertEqual(got["cell"], self.X)
        self.assertAlmostEqual(got["saving"], 0.1)
        self.assertIn("50 vs 50, 0.40 vs 0.50 %7d", got["line"])

    def test_uncosted_candidate_requires_strictly_higher_score(self):
        table, picked = self.fixture(usd=None, benchmark_usd=None, source_scores={"terminal-eval": 51.0})
        got = rp.try_for(table, picked)
        self.assertEqual(got["cell"], self.X)
        self.assertIn("cost unknown", got["line"])
        equal, _ = self.fixture(usd=None, benchmark_usd=None, source_scores={"terminal-eval": 50.0})
        self.assertIsNone(rp.try_for(equal, picked))

    def test_try_uses_any_shared_source_not_only_the_source_used_for_p(self):
        cfg = _cfg(**{"route.trust": {"gpt-6-luna": "max", "gpt-6.1-terra": "low"},
                      "route.ladder": "bounded / mechanical design unknown research review test plan"})
        c, x = self.C, self.X
        bench = {"kind_proxy": {"bounded": {"quality": "fair", "sources": [{"id": "primary", "weight": 1.0}],
                                               "fallback": [{"id": "shared", "weight": 1.0}]}},
                 "tabs": {"primary": {c: 0.0}, "shared": {c: 0.0, x: 0.1}},
                 "scores": {"primary": {c: 50.0}, "shared": {c: 40.0, x: 41.0}},
                 "task_cost": {("gpt-6-luna", "high"): (0.5, "task")}}
        # C has primary score 50 and shared score 40; X has shared score 41. Only shared compares them.
        table = _table("bounded", cfg, bench=bench, fits={"plans": {}, "tasks": {}, "ratio": 1.0, "spread": None},
                       offer={"luna": ["gpt-6-luna"], "terra": ["gpt-6.1-terra"]})
        got = rp.try_for(table, {"cell": c, "plan": None})
        self.assertEqual(got["cell"], x)
        self.assertIn("shared 41 vs 40, cost unknown", got["line"])

    def test_each_offer_gate_rejects_independently(self):
        for changes in ({"off": True}, {"try_path": False}, {"model_own_results": 5}, {"effort_measured": False, "effort": "high"},
                        {"source_scores": {"other-board": 60.0}}, {"costs": {"codex": {"pct7d": 0.41}}},
                        {"source_scores": {"terminal-eval": 49.0}}, {"own_results": 2, "model_own_results": 2, "P": 0.5},
                        {"usd": None, "effort": "high", "source_scores": {"terminal-eval": 60.0}}):
            with self.subTest(changes=changes):
                table, picked = self.fixture(**changes)
                self.assertIsNone(rp.try_for(table, picked))

    def test_lowest_effort_without_a_measurement_can_be_tried(self):
        table, picked = self.fixture(effort_measured=False)
        self.assertEqual(rp.try_for(table, picked)["cell"], self.X)

    def test_none_when_pick_or_eligible_trial_is_missing(self):
        table, picked = self.fixture()
        self.assertIsNone(rp.try_for(table, None))
        table["rows"][0]["off"] = True
        self.assertIsNone(rp.try_for(table, picked))
        self.assertIsNone(rp.try_for(table, {"cell": None}))

    def test_largest_saving_then_score_wins(self):
        table, picked = self.fixture()
        next_cell = ("gemini-4-neon", "low", "antigravity")
        other = {**table["rows"][0], "cell": next_cell, "benchmark_usd": 0.1, "usd": 0.2,
                 "costs": {"codex": {"pct7d": 0.2}}, "source_scores": {"terminal-eval": 51.0}}
        table["rows"].append(other)
        # Savings: .50-.40=.10 vs .50-.20=.30; larger saving wins before score.
        self.assertEqual(rp.try_for(table, picked)["cell"], next_cell)
        tied = {**other, "cell": ("gemini-4-neon", "high", "antigravity"), "costs": {"codex": {"pct7d": 0.2}},
                "source_scores": {"terminal-eval": 52.0}}
        table["rows"][1] = {**other, "costs": {"codex": {"pct7d": 0.2}}, "source_scores": {"terminal-eval": 51.0}}
        table["rows"].append(tied)
        self.assertEqual(rp.try_for(table, picked)["cell"], tied["cell"])


class TestRoomAndClosingReasons(unittest.TestCase):
    def test_hand_computed_room_and_order(self):
        # a1: used7=20, left_h=84 (50% of week), c7=0.2*2.0*0.2=0.08 -> left7 = 79.92, room = 79.92 / 50 = 1.5984
        # a2: used7=60, left_h=84 (50% of week), c7=0.08 -> left7 = 39.92, room = 39.92 / 50 = 0.7984
        cfg = _cfg()
        b, f = _bench(), _fits()
        a1 = _acct("a1", used7=20.0, left_h=84.0)
        a2 = _acct("a2", used7=60.0, left_h=84.0)
        res = _pick("mechanical", cfg, {}, b, f, [a2, a1], {}, NOW)
        self.assertEqual(res["pick"]["acct"], "a1")
        self.assertAlmostEqual(res["pick"]["room"], 79.92 / 50.0, places=4)
        # burn on a2 puts a2 first despite lower room
        a2_burn = _acct("a2", used7=60.0, left_h=84.0, policy="burn")
        res2 = _pick("mechanical", cfg, {}, b, f, [a1, a2_burn], {}, NOW)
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
        # 3. 7d full (used7 >= 100)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used7=100.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "7d full")
        # 4. 5h full (used5 >= 100)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used5=100.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "5h full")
        # 5. 7d full (left7 <= 0: used7=96 + cost7=5 = 101 -> left7=-1)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used7=96.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "7d full")
        # 6. 5h (fit5 = 75 + 0 + 1.5*20 = 105 > 100)
        r = rp.eval_cell_on_account(cell, p_info, cost, _acct(used5=75.0), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "5h")
        self.assertAlmostEqual(r["fit5"], 105.0)
        # unlimited skips 5h check
        r_unl = rp.eval_cell_on_account(cell, p_info, cost, _acct(used5=75.0, policy="unlimited"), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r_unl["closed"], "")
        # 7. unfitted
        unfit = {"usd": None, "usd_src": None, "pct5h": None, "pct7d": None, "band7": None}
        r = rp.eval_cell_on_account(cell, p_info, unfit, _acct(), 0.0, 0.0, 1.5, NOW)
        self.assertEqual(r["closed"], "unfitted")

    def test_fable_room_is_the_tighter_window_in_its_own_units(self):
        # Fable's cap = 50 % of the week, so 1 % of the week = 100 / 50 = 2 % of the cap. Task cost 5 % of the week; 84 h left = 50 % of the week.
        p_info = (0.95, 5, 0, "s1")
        cost = {"usd": 1.0, "usd_src": "bench", "pct5h": 10.0, "pct7d": 5.0, "band7": None}
        fable = ("fable", "high", "claude-code")

        def ev(cell, used7, scoped7, *run):
            run7, run7_fable = run or (0.0, 0.0)
            return rp.eval_cell_on_account(cell, p_info, cost, _acct(used7=used7, left_h=84.0, scoped7=scoped7), run7, 0.0, 1.5, NOW, run7_fable=run7_fable)
        # cap: 100 - 80 - 2 x 5 = 10 -> 10 / 50 = 0.20; week: 100 - 20 - 5 = 75 -> 1.50. The cap binds.
        r = ev(fable, 20.0, 80.0)
        self.assertEqual((r["used7"], r["left_pct"], r["closed"]), (80.0, 20.0, ""))
        self.assertAlmostEqual(r["room"], 0.20, places=6)
        # The higher used % is not always the tighter window: week 100 - 82 - 5 = 13 -> 0.26; cap 100 - 80 - 10 = 10 -> 0.20.
        r = ev(fable, 82.0, 80.0)
        self.assertEqual(r["used7"], 80.0)
        self.assertAlmostEqual(r["room"], 0.20, places=6)
        # week 100 - 90 - 5 = 5 -> 0.10; cap 10 -> 0.20. The week binds.
        r = ev(fable, 90.0, 80.0)
        self.assertEqual(r["used7"], 90.0)
        self.assertAlmostEqual(r["room"], 0.10, places=6)
        # running 6 % of the week, 2 % of it Fable's: cap 100 - 80 - 2 x (2 + 5) = 6 -> 0.12; week 100 - 20 - 6 - 5 = 69 -> 1.38.
        self.assertAlmostEqual(ev(fable, 20.0, 80.0, 6.0, 2.0)["room"], 0.12, places=6)
        # cap 100 - 90 - 2 x 5 = 0 left -> closed; another model on the same account is not bound by it: 75 / 50 = 1.50.
        self.assertEqual(ev(fable, 20.0, 90.0)["closed"], "7d full")
        r = ev(("opus", "high", "claude-code"), 20.0, 90.0)
        self.assertEqual((r["closed"], r["used7"]), ("", 20.0))
        self.assertAlmostEqual(r["room"], 1.50, places=6)

    def test_fallback_used_when_no_open_good_cell(self):
        # Design has no own results and no ladder rung -> table cells stay closed; fallback is opus medium on a1.
        cfg = _cfg()
        b, f = _bench(), _fits()
        res = _pick("design", cfg, {}, b, f, [_acct("a1")], {}, NOW)
        self.assertTrue(res["fallback_used"])
        self.assertEqual(res["pick"]["cell"], ("opus", "medium", "claude-code"))

    def test_room_clamp_in_eval_and_pick_order(self):
        # T1.11: left7 80, cap7 30, run7 2, c7 1, time-left 50 % -> (30 - 3) / 50 = 0.54; cap7 None -> (80 - 3) / 50 = 1.54.
        # T1.12: left7 20, cap7 30, run7 2, c7 1, time-left 50 % -> (20 - 3) / 50 = 0.34.
        p_info = (0.95, 5, 0, "s1")
        cost = {"usd": 1.0, "usd_src": "bench", "pct5h": 5.0, "pct7d": 1.0, "band7": None}
        cell = ("haiku", "high", "claude-code")
        a_clamp = {**_acct("a1", used7=20.0, left_h=84.0), "cap7": 30.0}
        a_unclamp = {**_acct("a1", used7=20.0, left_h=84.0), "cap7": None}
        a_left_binds = {**_acct("a1", used7=80.0, left_h=84.0), "cap7": 30.0}
        self.assertAlmostEqual(rp.eval_cell_on_account(cell, p_info, cost, a_clamp, 2.0, 0.0, 1.0, NOW)["room"], 0.54, places=6)
        self.assertAlmostEqual(rp.eval_cell_on_account(cell, p_info, cost, a_unclamp, 2.0, 0.0, 1.0, NOW)["room"], 1.54, places=6)
        self.assertAlmostEqual(rp.eval_cell_on_account(cell, p_info, cost, a_left_binds, 2.0, 0.0, 1.0, NOW)["room"], 0.34, places=6)
        # Pick order uses clamped room: a1 (left7 80, cap7 30 -> room (30 - 0.08)/50 = 0.5984) loses to a2 (left7 50, unclamped -> 49.92/50 = 0.9984).
        a1 = {**_acct("a1", used7=20.0, left_h=84.0), "cap7": 30.0}
        a2 = {**_acct("a2", used7=50.0, left_h=84.0), "cap7": None}
        res = _pick("mechanical", _cfg(), {}, _bench(), _fits(), [a1, a2], {}, NOW)
        self.assertEqual(res["pick"]["acct"], "a2")
        self.assertAlmostEqual(res["pick"]["room"], 49.92 / 50.0, places=4)


class TestRouteCli(unittest.TestCase):
    def test_rank_notes_order_dedup_and_none(self):
        inputs = _route_inputs("bounded", _cfg(), rp.NO_BENCH, rp.fits_view(None), bench_local=False)
        with tempfile.TemporaryDirectory() as state:
            folder = os.path.join(state, "workers", "models")
            os.makedirs(folder)
            for model, summary in (("opus", "Picked"), ("gpt-6.1-terra", "Trial")):
                with open(os.path.join(folder, model + ".md"), "w", encoding="utf-8") as f:
                    f.write(summary)
            trial = {"model": "gpt-6.1-terra", "line": "TRIAL gpt-6.1-terra"}
            with mock.patch.object(rt, "trial_line", return_value=trial):
                output = self.rank_with_inputs(state, inputs)
            self.assertLess(output.index("NOTE opus: Picked"), output.index("NOTE gpt-6.1-terra: Trial"))
            self.assertLess(output.index("TRIAL gpt-6.1-terra"), output.index("NOTE opus: Picked"))
            with mock.patch.object(rt, "trial_line", return_value={"model": "opus", "line": "TRIAL opus"}):
                self.assertEqual(self.rank_with_inputs(state, inputs).count("NOTE opus:"), 1)
            with mock.patch.object(rt, "trial_line", return_value=trial), mock.patch.object(rp, "pick", return_value={"kind": "bounded", "bar": 0.8, "fallback_used": False, "fallback": ("opus", "medium", "claude-code"), "pick": None, "accounts": [], "try": None}):
                self.assertIn("NOTE gpt-6.1-terra: Trial", self.rank_with_inputs(state, inputs))

    def test_model_notes_on_rank(self):
        inputs = _route_inputs("bounded", _cfg(), rp.NO_BENCH, rp.fits_view(None), bench_local=False)
        with tempfile.TemporaryDirectory() as state:
            folder = os.path.join(state, "workers", "models")
            os.makedirs(folder)
            path = os.path.join(folder, "opus.md")
            with open(path, "w", encoding="utf-8-sig") as f:
                f.write("# Heading\n\n  Useful summary  \nMore detail\n")
            output = self.rank_with_inputs(state, inputs)
            self.assertIn(f"NOTE opus: Useful summary ({path})", output)
            doc = json.loads(self.rank_with_inputs(state, inputs, "--json"))
            self.assertEqual(doc["notes"], [{"model": "opus", "summary": "Useful summary", "path": path}])

    def test_model_notes_missing_and_unreadable(self):
        inputs = _route_inputs("bounded", _cfg(), rp.NO_BENCH, rp.fits_view(None), bench_local=False)
        with tempfile.TemporaryDirectory() as state:
            folder = os.path.join(state, "workers", "models")
            os.makedirs(folder)
            path = os.path.join(folder, "opus.md")
            for content in (None, b"# Heading\n\n", b"\xff"):
                if content is not None:
                    with open(path, "wb") as f:
                        f.write(content)
                doc = json.loads(self.rank_with_inputs(state, inputs, "--json"))
                self.assertEqual(doc["notes"], [])
                self.assertNotIn("NOTE ", self.rank_with_inputs(state, inputs))

    def rank_with_inputs(self, state, inputs, *flags):
        out = io.StringIO()
        with mock.patch.object(rt, "_inputs", return_value=inputs), mock.patch.object(rl, "caller_project", return_value="C:/repo"), \
             contextlib.redirect_stdout(out):
            rt.main(["--state", state, "rank", "bounded", *flags])
        return out.getvalue()

    def test_rank_ignores_unknown_old_route_keys(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            home = os.path.realpath(tmp)
            project = os.path.join(home, "repo")
            os.makedirs(project)
            self.assertEqual(subprocess.run(["git", "init", "-q", project]).returncode, 0)
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(os.path.join(state, "delegation-orchestrator"), exist_ok=True)
            os.makedirs(os.path.join(state, "routing"), exist_ok=True)
            # Old retired keys present in config.json (an old layout not converted yet)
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
            env.pop("CODEX_HOME", None)
            r = subprocess.run([sys.executable, "-I", ROUTE, "--state", state, "rank", "design", "--json"], env=env, capture_output=True, text=True, timeout=60, cwd=project)
            self.assertEqual(r.returncode, 0, r.stderr)
            doc = json.loads(r.stdout)
            self.assertEqual(doc["kind"], "design")
            self.assertEqual(doc["fallback"], "opus medium claude-code")
            rows, bad = rl.read_rows(state)
            self.assertEqual(bad, 0)
            self.assertEqual(len(rows), 1)
            pick = rows[0]
            self.assertEqual((pick["type"], pick["kind"], pick["project"]), ("pick", "design", project.replace("\\", "/")))
            self.assertEqual(pick["pick"], {"model": "opus", "effort": "medium", "harness": "claude-code", "budget": "acct1"})
            # No prior/outcomes -> p0 = .9, so P = (3 x .9 + 0) / (3 + 0 + 0) = .9.
            self.assertAlmostEqual(pick["P"], 0.9)
            self.assertIsInstance(pick["room"], float)

    def test_rank_appends_an_empty_pick_when_no_account_is_open(self):
        run = {"res": {"kind": "bounded", "bar": 0.85, "fallback_used": False, "fallback": ("opus", "medium", "claude-code"),
                       "pick": None, "accounts": []},
               "now": 1000.0, "bad": 0, "fits_age_h": 1.0, "fits_stale": False, "bench_local": True, "offer_missing": [], "bench_stale": []}
        with tempfile.TemporaryDirectory() as state:
            with mock.patch.object(rt, "run_rank", return_value=run), mock.patch.object(rl, "caller_project", return_value="C:/repo"):
                rt.main(["--state", state, "rank", "bounded"])
            self.assertEqual(rl.read_rows(state), ([{"v": 1, "type": "pick", "t": 1000.0, "kind": "bounded", "project": "C:/repo", "pick": None, "P": None, "room": None}], 0))

    def test_new_user_without_fits_picks_cheapest_good_benchmark_dollar(self):
        cfg = _cfg(**{"route.trust": {"gemini-4-neon": "low", "gpt-6-luna": "max"},
                      "route.ladder": "bounded / mechanical design unknown research review test plan"})
        cfg["route.fallback"] = {**cfg["route.fallback"], "bounded": "gpt-6-luna high@codex"}
        offer = {"neon": ["gemini-4-neon"], "luna": ["gpt-6-luna"]}
        inputs = _route_inputs("bounded", cfg, _bench(), rp.fits_view(None), offer)
        with tempfile.TemporaryDirectory() as state:
            self.assertEqual(os.listdir(state), [])
            doc = json.loads(self.rank_with_inputs(state, inputs, "--json"))
            self.assertEqual(doc["pick"]["cell"], "gemini-4-neon low antigravity")
            self.assertEqual((doc["pick"]["benchmark_usd"], doc["pick"]["uncosted"]), (0.5, True))
            self.assertTrue(doc["pick"]["quota_unknown"])
            printed = io.StringIO()
            with contextlib.redirect_stdout(printed):
                rt.print_report(doc)
            self.assertIn("quota unknown; uncosted", printed.getvalue())
            rows, bad = rl.read_rows(state)
            self.assertEqual((bad, len(rows), rows[0]["room"]), (0, 1, None))
            self.assertEqual(rows[0]["pick"]["budget"], "quota-unknown")

    def test_new_user_gets_one_quota_unknown_row_per_harness_and_provider_filter(self):
        cfg = _cfg()
        inputs = _route_inputs("bounded", cfg, _bench(), rp.fits_view(None))
        with tempfile.TemporaryDirectory() as state:
            doc = json.loads(self.rank_with_inputs(state, inputs, "--json"))
            self.assertTrue(doc["quota_unknown"])
            self.assertEqual({r["harness"] for r in doc["accounts"]}, set(rl.HARNESSES))
            self.assertTrue(all(r["quota_unknown"] for r in doc["accounts"]))
            self.assertEqual(len(rl.read_rows(state)[0]), 1)
        with tempfile.TemporaryDirectory() as state:
            doc = json.loads(self.rank_with_inputs(state, inputs, "--providers", "codex", "--json"))
            self.assertEqual({r["harness"] for r in doc["accounts"]}, {"codex"})
            self.assertEqual(doc["pick"]["harness"], "codex")
            self.assertEqual(len(rl.read_rows(state)[0]), 1)

    def test_new_user_without_benchmarks_uses_fallback_and_names_repair(self):
        cfg = _cfg()
        inputs = _route_inputs("bounded", cfg, rp.NO_BENCH, rp.fits_view(None), bench_local=False)
        with tempfile.TemporaryDirectory() as state:
            output = self.rank_with_inputs(state, inputs)
            self.assertIn("no benchmark download (no prior)", output)
            self.assertIn("setup step 7", output)
            self.assertIn("PICK opus medium claude-code @quota unknown", output)
            rows, bad = rl.read_rows(state)
            self.assertEqual((bad, len(rows)), (0, 1))
            self.assertEqual((rows[0]["pick"]["model"], rows[0]["room"]), ("opus", None))

    def test_board_is_read_only_on_empty_state(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            home = os.path.realpath(tmp)
            state = os.path.join(home, ".agent-pm-kit")
            env = {**os.environ, "HOME": home, "USERPROFILE": home}
            env.pop("CODEX_HOME", None)
            r = subprocess.run([sys.executable, "-I", ROUTE, "--state", state, "board", "bounded", "--json"],
                               env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(r.returncode, 0, r.stderr)
            board = json.loads(r.stdout)
            self.assertEqual(list(board), ["bounded"])
            self.assertTrue(board["bounded"]["rows"])
            self.assertTrue({"costs", "pass_weight", "fail_weight", "benchmark_usd", "own_cost_n"} <= set(board["bounded"]["rows"][0]))
            self.assertFalse(os.path.exists(rl.log_path(state)))
            r = subprocess.run([sys.executable, "-I", ROUTE, "--state", state, "board", "bounded"],
                               env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("OWN P/F", r.stdout)
            self.assertIn("%7D by plan / scores / prior / state", r.stdout)
            self.assertFalse(os.path.exists(rl.log_path(state)))

    def test_rank_append_failure_keeps_the_pick_line(self):
        cell = ("gpt-6.2-sol", "max", "codex")
        pick = {"cell": cell, "P": 0.9, "pass_weight": 3.0, "fail_weight": 0.0, "room": 1.25, "left_pct": 80.0, "time_left_pct": 70.0,
                "c5_p80": None, "used5": 0.0, "run5": 0.0, "c7": 0.5, "band7": None, "budget": "codex"}
        run = {"res": {"kind": "bounded", "bar": 0.85, "fallback_used": False, "fallback": ("opus", "medium", "claude-code"),
                       "pick": pick, "accounts": []},
               "now": 1000.0, "bad": 0, "fits_age_h": 1.0, "fits_stale": False, "bench_local": True, "offer_missing": [], "bench_stale": []}
        out, err = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as state:
            with mock.patch.object(rt, "run_rank", return_value=run), mock.patch.object(rl, "caller_project", return_value="C:/repo"), \
                 mock.patch.object(rl, "append", side_effect=OSError("disk full")) as append, \
                 contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                rt.main(["--state", state, "rank", "bounded"])
            self.assertEqual(append.call_args.args[1], state)
        self.assertIn("PICK gpt-6.2-sol max codex @codex", out.getvalue())
        self.assertIn("routing log append failed", err.getvalue())

    def test_v1_2_text_output_names_each_missing_input_with_its_repair(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            home = os.path.realpath(tmp)
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(os.path.join(state, "routing"), exist_ok=True)
            now = time.time()
            with open(os.path.join(state, "usage-log.jsonl"), "w", encoding="utf-8") as fh:
                fh.write(json.dumps({"t": now - 30, "acct": "acct1", "used7": 10, "reset": now + 3 * 86400, "used5": 5, "reset5": now + 3600}) + "\n")
            with open(os.path.join(state, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"acct1": {"plan": "max5x", "policy": "pace"}}}, fh)
            ol._paths.write_json(ol.agy_cache(state), {"fetched": int(now), "models": []})  # fresh and empty: rank does not start a real agy
            env = {**os.environ, "HOME": home, "USERPROFILE": home}
            env.pop("CODEX_HOME", None)
            r = subprocess.run([sys.executable, "-I", ROUTE, "--state", state, "rank", "bounded"], env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("PICK", r.stdout)
            self.assertIn("quota_fit.mjs\" --write-fits", r.stdout)  # no fits.json
            self.assertIn("bench_fetch.py refresh", r.stdout)     # no benchmark download
            self.assertIn("route.py offer --refresh", r.stdout)   # no offered list


def _bench_xhigh():
    b = _bench()
    b["task_cost"][("haiku", "xhigh")] = (0.5, "task")
    b["tabs"]["s1"][("haiku", "xhigh", "claude-code")] = 1.0
    return b


class TestRound2(unittest.TestCase):
    """V1.1 efforts (A1 narrowed rule), V1.2 uncosted fallback, V1.6 climb_n 0 / ladder refusal / fallback handover."""

    def test_v1_1_no_rung_kind_picks_the_tried_effort_not_a_cheaper_untried_one(self):
        # design (on no rung): opus medium 3/3 -> P = (3 x 0.9 + 3) / (3 + 3) = 5.7 / 6 = 0.95 >= 0.85.
        # opus low is untried, same prior, cheaper: it must stay closed (only tried efforts open on a kind on no rung).
        cfg = _cfg()
        own = {(("opus", "medium", "claude-code"), "design"): (3, 0)}
        res = _pick("design", cfg, own, _bench(), _fits(), [_acct("a1")], {}, NOW)
        self.assertFalse(res["fallback_used"])
        self.assertEqual(res["pick"]["cell"], ("opus", "medium", "claude-code"))

    def test_v1_1_untried_effort_above_a_passing_tried_one_stays_closed(self):
        # bounded: haiku high 34/34 -> P = (2.7 + 34) / 37 = 0.9919 passes; haiku xhigh untried above it: closed.
        cfg = _cfg()
        own = {(("haiku", "high", "claude-code"), "bounded"): (34, 0)}
        table = _table("bounded", cfg, own, _bench_xhigh())
        self.assertEqual({r["cell"] for r in table["rows"] if r["cell"][0] == "haiku" and r["state"] == "open"},
                         {("haiku", "high", "claude-code")})

    def test_v1_1_next_effort_up_opens_when_no_tried_effort_passes(self):
        # haiku high 0/5 -> P = 2.7 / 8 = 0.3375 < bar: the next effort up (xhigh, P = 0.9) opens.
        cfg = _cfg()
        own = {(("haiku", "high", "claude-code"), "bounded"): (0, 5)}
        table = _table("bounded", cfg, own, _bench_xhigh())
        self.assertEqual(table["by_cell"][("haiku", "xhigh", "claude-code")]["state"], "open")

    def test_v1_2_no_fits_no_benchmark_fallback_runs_uncosted(self):
        # no fits.json, no benchmarks: every open cell is unfitted; the fallback opus medium runs uncosted.
        # a1: used7 20, 84 h left = 50 % of the week -> room = (100 - 20 - 0) / 50 = 1.6 (no cost7 term).
        cfg = _cfg()
        res = _pick("bounded", cfg, {}, rp.NO_BENCH, rp.fits_view(None), [_acct("a1")], {}, NOW)
        self.assertTrue(res["fallback_used"])
        self.assertEqual(res["pick"]["cell"], ("opus", "medium", "claude-code"))
        self.assertAlmostEqual(res["pick"]["room"], 1.6, places=4)
        self.assertIsNone(res["pick"]["c7"])

    def test_arena_cost_is_scaled_and_fused_like_benchlm_at_its_exact_effort(self):
        cfg = _cfg(**{"route.trust": {**_cfg()["route.trust"], "gpt-6.2-sol": "max"}})
        offer = {"openai": ["gpt-6.2-sol"]}
        bench = _bench()
        bench["task_cost"].update({("gpt-6.2-sol", "max"): (0.4, "task"), ("gpt-6.2-sol", "low"): (0.11, "arena"),
                                   ("gpt-6.2-sol", "high"): (0.55, "arena")})
        fits = _fits()
        fits["tasks"] = {"own-task": [{"kind": "bounded", "usd": {"gpt-6.2-sol": 3.52}}]}
        done = [("own-task", "bounded", ("gpt-6.2-sol", "low", "codex"))]
        table = _table("bounded", cfg=cfg, bench=bench, fits=fits, done=done, offer=offer)
        low = table["by_cell"][("gpt-6.2-sol", "low", "codex")]
        medium = table["by_cell"][("gpt-6.2-sol", "medium", "codex")]
        high = table["by_cell"][("gpt-6.2-sol", "high", "codex")]
        max_effort = table["by_cell"][("gpt-6.2-sol", "max", "codex")]
        self.assertEqual((low["usd_src"], low["benchmark_usd"]), ("both 1", 0.11))
        self.assertAlmostEqual(low["usd"], 0.44)  # (0.22^3 x 3.52)^(1/4) = 0.22 x 16^(1/4)
        self.assertIsNone(medium["usd"])  # no neighboring Arena effort is scaled into this cell
        self.assertEqual((high["usd_src"], high["usd"]), ("arena", 1.10))  # 0.55 x ratio 2
        self.assertEqual((max_effort["usd_src"], max_effort["usd"], max_effort["benchmark_usd"]), ("bench", 0.8, 0.4))

    def test_v1_6_climb_n_zero_with_no_results_does_not_divide_by_zero(self):
        cfg = _cfg(**{"route.climb_n": 0})
        table = _table("bounded", cfg, {}, _bench())
        self.assertFalse(any(r["cell"][0] == "gemini-4-neon" and r["state"] == "open" for r in table["rows"]))

    def test_v1_6_ladder_accepts_design_and_plan_on_a_rung_with_no_special_case(self):
        # A1 point 2: no refusal in route_pick; a person may put design / plan on a rung.
        self.assertEqual(rp.ladder_of("design plan / mechanical bounded"), [["design", "plan"], ["mechanical", "bounded"]])
        # design on rung 0 with no own results: opus low (z = zf = 1.0 -> P = sig(ln 9) = 0.9 >= 0.85) is the lowest untried passing effort
        cfg = _cfg(**{"route.ladder": "design plan / mechanical bounded"})
        table = _table("design", cfg, {}, _bench())
        self.assertEqual(table["by_cell"][("opus", "low", "claude-code")]["state"], "open")
        # off the ladder (default ladder): the same kind with no results opens nothing
        table_off = _table("design", _cfg(), {}, _bench())
        self.assertFalse(any(r["state"] == "open" for r in table_off["rows"]))

    def test_v1_6_fallback_model_off_hands_over_to_the_accounts_strongest_trusted_model(self):
        # opus off: the fallback for bounded (opus medium) goes to the first trusted claude-code model in route.trust order: sonnet, cap max.
        # sonnet max has no benchmark cost -> uncosted; P = 0.9 (its prior equals the reference cell's); a1 room = 1.6.
        cfg = _cfg(**{"route.trust": {**_cfg()["route.trust"], "opus": "off"}})
        res = _pick("bounded", cfg, {}, _bench(), _fits(), [_acct("a1")], {}, NOW)
        self.assertTrue(res["fallback_used"])
        self.assertEqual(res["pick"]["cell"], ("sonnet", "max", "claude-code"))
        self.assertEqual(res["pick"]["replaces"], "opus medium claude-code")
        self.assertAlmostEqual(res["pick"]["room"], 1.6, places=4)


def _bdoc(*sources, quality="fair", fallback=(), scale="percent"):
    """bench_lib file fixture: sources [(id, weight, [(model, effort, harness, score)])] -> kind bounded's board (+ fallback list)."""
    allsrc = list(sources) + list(fallback)
    return {"v": 1, "anchor": {"high": "claude-opus-5-5", "low": "claude-haiku-5-5", "logit_gap": 1.0, "basis": "test"}, "unscored": {},
            "sources": [{"id": sid, "fetched": "2026-12-01", "scale": {"type": scale}} for sid, _w, _r in allsrc],
            "rows": [{"model": m, "effort": e, "harness": h, "source": sid, "score": s} for sid, _w, rows in allsrc for m, e, h, s in rows],
            "kind_proxy": {"bounded": {"sources": [{"id": sid, "weight": w} for sid, w, _r in sources], "fallback": [{"id": sid, "weight": w} for sid, w, _r in fallback],
                                       "quality": quality}}}


def _bview(*sources, **kw):
    return rp.bench_view(_bdoc(*sources, **kw))


LOGIT_60 = math.log(0.6 / 0.4)  # 0.405465...
TB = ("tb", 1.0, [("claude-opus-5-5", "max", "claude-code", 60.0), ("claude-haiku-5-5", "max", "claude-code", 40.0)])


class TestPrior(unittest.TestCase):
    """Benchmark prior (ported from the 0.1.23 route_model tests). Expected values hand-derived: logits of 60 / 40 %."""

    def test_arena_cost_fills_only_cells_without_a_benchlm_cost(self):
        doc = _bdoc(TB)
        doc["cost"] = {"table": [{"model": "claude-opus-5-5", "effort": "high", "cost_p50_usd": 0.15},
                                 {"model": "gpt-6.2-sol", "effort": "low", "cost_p50_usd": 0.11}]}
        doc["task_cost"] = [{"model": "claude-opus-5-5", "effort": "high", "per": "task", "usd": 0.4}]
        self.assertEqual(rp.bench_view(doc)["task_cost"], {("opus", "high"): (0.4, "task"), ("gpt-6.2-sol", "low"): (0.11, "arena")})

    def test_centred_logit(self):
        # scores 60 / 40 -> logits +-0.405465 around the anchor midpoint -> z = +-0.405465
        z, src = rp.prior(_bview(TB), "bounded", ("opus", "max", "claude-code"))
        self.assertAlmostEqual(z, LOGIT_60, places=12)
        self.assertEqual(src, "tb")
        self.assertAlmostEqual(rp.prior(_bview(TB), "bounded", ("haiku", "max", "claude-code"))[0], -LOGIT_60, places=12)

    def test_inexact_match_is_marked(self):
        # effort without a row -> same model's rows, label marked '~'
        z, src = rp.prior(_bview(TB), "bounded", ("opus", "low", "claude-code"))
        self.assertAlmostEqual(z, LOGIT_60, places=12)
        self.assertEqual(src, "tb~")

    def test_unscored_takes_lowest_of_vendor(self):
        self.assertEqual(rp.prior(_bview(TB), "bounded", ("sonnet", "max", "claude-code"))[1], "unscored")
        self.assertAlmostEqual(rp.prior(_bview(TB), "bounded", ("sonnet", "max", "claude-code"))[0], -LOGIT_60, places=12)
        self.assertEqual(rp.prior(_bview(TB), "bounded", ("gemini-4-neon", "high", "antigravity")), (0.0, "none"))

    def test_weights_renormalise_over_sources_with_a_row(self):
        # source b scores opus only: its table is {opus: 0} (centred on itself); opus z = (0.5 x 0.405465 + 0.5 x 0) / 1; haiku only in tb
        b = _bview(("tb", 0.5, TB[2]), ("b", 0.5, [("claude-opus-5-5", "max", "claude-code", 90.0)]))
        self.assertAlmostEqual(rp.prior(b, "bounded", ("opus", "max", "claude-code"))[0], LOGIT_60 / 2, places=12)
        self.assertAlmostEqual(rp.prior(b, "bounded", ("haiku", "max", "claude-code"))[0], -LOGIT_60, places=12)

    def test_no_file_or_kind_is_no_prior(self):
        self.assertEqual(rp.prior(rp.NO_BENCH, "bounded", ("opus", "max", "claude-code")), (0.0, "none"))
        self.assertEqual(rp.prior(_bview(TB), "design", ("opus", "max", "claude-code")), (0.0, "none"))

    def test_fallback_only_for_a_model_without_board_row(self):
        # board tb: opus 60 / haiku 40 (midpoint 0). Fallback f (percent): opus 50, haiku 50, sonnet 80 -> sonnet logit(0.8) = ln 4.
        # opus has a board row -> board value, never mixed; sonnet only in f -> ln 4, label fallback:f
        b = _bview(TB, fallback=[("f", 1.0, [("claude-opus-5-5", "max", "claude-code", 50.0), ("claude-haiku-5-5", "max", "claude-code", 50.0),
                                             ("claude-sonnet-5-5", "max", "claude-code", 80.0)])])
        self.assertAlmostEqual(rp.prior(b, "bounded", ("opus", "max", "claude-code"))[0], LOGIT_60, places=12)
        z, src = rp.prior(b, "bounded", ("sonnet", "max", "claude-code"))
        self.assertAlmostEqual(z, math.log(4), places=12)
        self.assertEqual(src, "fallback:f")

    def test_harness_any_row_is_exact(self):
        b = _bview(("tb", 1.0, [("claude-opus-5-5", "max", "any", 60.0), ("claude-haiku-5-5", "max", "any", 40.0)]))
        self.assertEqual(rp.prior(b, "bounded", ("opus", "max", "codex"))[1], "tb")

    def test_no_download_no_prior_on_any_kind(self):
        # no download: the shipped file has no rows, so no kind's board source holds data: rank runs on own outcomes only
        with tempfile.TemporaryDirectory() as d:
            v = rp.bench_view(bl.load(state=d)[0])
        self.assertEqual({k for k in bl.KINDS if rp.no_prior(v, k)}, set(bl.KINDS))
        self.assertEqual(rp.prior(v, "design", ("opus", "high", "claude-code")), (0.0, "none"))

    def test_download_design_prior_on_one_scale(self):
        # steering anchors (fixture download): opus high 0.1427, haiku high 0.0097 -> opus sits at +logit_gap / 2 = +0.47 (anchor midpoint 0)
        rows = [{"model": m, "effort": "high", "harness": "any", "source": "arena-agent-steering", "source_name": "fixture", "score": s, "ci": None, "licence": "CC-BY-4.0"}
                for m, s in (("claude-opus-5-5", 0.1427), ("claude-haiku-5-5", 0.0097))]
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.dirname(bl.local_path(d)))
            with open(bl.local_path(d), "w", encoding="utf-8") as f:
                json.dump({"v": 1, "sources": [dict(s, fetched="2026-12-02", source_date="2026-11-22") for s in bl.read_doc(bl.SHIPPED)["sources"]], "rows": rows}, f)
            v = rp.bench_view(bl.load(state=d)[0])
        z, src = rp.prior(v, "design", ("opus", "high", "claude-code"))
        self.assertAlmostEqual(z, 0.47, places=12)
        self.assertEqual(src, "arena-agent-steering")
        self.assertAlmostEqual(rp.prior(v, "design", ("haiku", "high", "claude-code"))[0], -0.47, places=9)


class TestLogObs(unittest.TestCase):
    def test_log_obs_keeps_closed_done_and_fail_only(self):
        from route_log import dispatch_row, outcome_row
        S = "claude-haiku-5-5 max claude-code @a1"
        T = "claude-opus-5-5 low claude-code @a1"
        rows = [dispatch_row(1, "t1", "bounded", S, chain=[S, T]), outcome_row(2, "t1", S, "fail", cause="model"),
                dispatch_row(3, "t1", "bounded", T, chain=[S, T]), outcome_row(4, "t1", T, "done"),
                dispatch_row(5, "t2", "unknown", S), outcome_row(6, "t2", S, "abandoned"), dispatch_row(7, "t3", "unknown", S),
                outcome_row(8, "t4", S, "done")]  # t3: no outcome (open); t4: no dispatch -> no kind
        got = rp.log_obs(rows)
        self.assertEqual([(o["task"], o["cell"], o["y"]) for o in got], [("t1", ("haiku", "max", "claude-code"), 0.0), ("t1", ("opus", "low", "claude-code"), 1.0)])

    def test_outcome_weights_and_climb_counts(self):
        candidate = rl.candidate("gemini-4-neon low antigravity @a1")
        old_done = {"v": 1, "type": "outcome", "t": 2, "task": "old-done", "candidate": candidate, "outcome": "done"}
        rows = [rl.dispatch_row(1, "old-done", "mechanical", old_done["candidate"]), rl.check_row(old_done)]
        task = 3
        for name in ("first-1", "first-2", "first-3", "first-4", "first-5", "first-6"):
            rows.extend((rl.dispatch_row(task, name, "mechanical", candidate), rl.outcome_row(task + 1, name, candidate, "done")))
            task += 2
        rows.extend((rl.dispatch_row(task, "model-miss", "mechanical", candidate), rl.outcome_row(task + 1, "model-miss", candidate, "fail", cause="model")))
        task += 2
        for name, cause in (("brief-miss", "brief"), ("outside-miss", "outside")):
            rows.extend((rl.dispatch_row(task, name, "mechanical", candidate), rl.outcome_row(task + 1, name, candidate, "fail", cause=cause)))
            task += 2

        obs = rp.log_obs(rows)
        self.assertEqual({o["task"] for o in obs}, {"old-done", "first-1", "first-2", "first-3", "first-4", "first-5", "first-6", "model-miss"})
        self.assertAlmostEqual(next(o["y"] for o in obs if o["task"] == "old-done"), 12 / 14)
        counts = rp.own_counts(obs)
        cell_key = (rp.cell_of(candidate), "mechanical")
        passed, failed = counts[cell_key]
        self.assertAlmostEqual(passed, 12 / 14 + 6)
        self.assertAlmostEqual(failed, 1 + 2 / 14)
        self.assertIs(type(passed), float)
        self.assertIs(type(failed), float)
        self.assertAlmostEqual(passed + failed, 8)  # each included result contributes one climb result
        cfg = _cfg(**{"route.climb_n": 8})
        table = _table("bounded", cfg, counts, _bench())
        self.assertEqual(table["by_cell"][rp.cell_of(candidate)]["state"], "open")


class TestRunningAndAccounts(unittest.TestCase):
    """build_running, running_cost, build_accounts over load_meters dict rows. Numbers hand-computed."""

    def test_running_cost_sums_open_dispatches_and_subtracts_the_meter_rise(self):
        disp = [(10.0, 4.0), (5.0, 2.0)]  # sums: 7d 15, 5h 6 x spread 1.5 = 9
        self.assertEqual(rp.running_cost(disp, 3.0, 1.0, 1.5), (12.0, 8.0))  # 15 - 3, 9 - 1
        self.assertEqual(rp.running_cost(disp, -5.0, 0.0, 1.5), (15.0, 9.0))  # a negative rise counts as 0
        self.assertEqual(rp.running_cost(disp, 20.0, 0.0, 1.5), (0.0, 9.0))  # a rise above the sum clamps at 0

    def test_build_running_counts_only_open_dispatches_on_their_account(self):
        now = NOW
        cand = lambda task_budget="a1": {"model": "claude-opus-5-5", "effort": "high", "harness": "claude-code", "budget": task_budget}
        rows = [
            rl.dispatch_row(now - 600, "t1", "bounded", cand()),                     # open: 0.4 $-pct7d, 4.0 pct5h
            rl.dispatch_row(now - 300, "t2", "bounded", cand()),                     # open
            rl.dispatch_row(now - 4 * 3600, "t3", "bounded", cand()),                # older than RUN_MAX_H 3 h: out
            rl.dispatch_row(now - 100, "t4", "bounded", cand()),                     # closed by its outcome below: out
            rl.outcome_row(now - 50, "t4", cand(), "done"),
        ]
        accounts = [{"acct": "a1", "budget": "a1", "harness": "claude-code", "platform": "claude", "plan": "max5x"}]
        # One done task at $2.00: pct5h = 2 x 2 = 4, pct7d = 2 x .2 = .4; spread 1.5 (fits).
        fits = {"plans": {"max5x": {"opus": {"w5": 2.0, "w7": 0.2}}},
                "tasks": {"done": [{"kind": "bounded", "usd": {"opus": 2.0}}]}, "ratio": 2.0, "spread": 1.5}
        done = [("done", "bounded", ("opus", "high", "claude-code"))]
        cfg = _cfg()
        # no readings: no rise -> run7 = 0.8, run5 = (4.0 + 4.0) x 1.5 = 12.0
        out, _tables = rt.build_running(rows, accounts, {}, cfg, {}, rp.NO_BENCH, fits, done, {}, now)
        self.assertAlmostEqual(out["a1"][0], 0.8, places=9)
        self.assertAlmostEqual(out["a1"][1], 12.0, places=9)
        # 7d meter rose 0.5 in the same window since t1: run7 = 0.8 - 0.5 = 0.3; the 5 h meter has no readings
        meters = {"claude": [{"t": now - 700, "acct": "a1", "used7": 10.0, "reset": now + 3 * 86400},
                             {"t": now - 10, "acct": "a1", "used7": 10.5, "reset": now + 3 * 86400}]}
        self.assertAlmostEqual(rt.build_running(rows, accounts, meters, cfg, {}, rp.NO_BENCH, fits, done, {}, now)[0]["a1"][0], 0.3, places=9)
        # a new window (reset moved past RESET_JITTER_S): the rise is the new meter value: 0.8 - 0.1 = 0.7
        meters_new = {"claude": [{"t": now - 700, "acct": "a1", "used7": 10.0, "reset": now + 3 * 86400},
                                 {"t": now - 10, "acct": "a1", "used7": 0.1, "reset": now + 9 * 86400}]}
        self.assertAlmostEqual(rt.build_running(rows, accounts, meters_new, cfg, {}, rp.NO_BENCH, fits, done, {}, now)[0]["a1"][0], 0.7, places=9)
        # refilled inside the window (redeemed bank: 97 -> 0 -> 0.1, reset unmoved): the rise is the meter since the refill: 0.8 - 0.1 = 0.7
        meters_refill = {"claude": [{"t": now - 700, "acct": "a1", "used7": 97.0, "reset": now + 3 * 86400},
                                    {"t": now - 200, "acct": "a1", "used7": 0.0, "reset": now + 3 * 86400},
                                    {"t": now - 10, "acct": "a1", "used7": 0.1, "reset": now + 3 * 86400}]}
        self.assertAlmostEqual(rt.build_running(rows, accounts, meters_refill, cfg, {}, rp.NO_BENCH, fits, done, {}, now)[0]["a1"][0], 0.7, places=9)
        self.assertEqual(out["a1"][2], 0.0)  # no Fable dispatch
        # no open dispatch on the account -> no entry
        self.assertEqual(rt.build_running([], accounts, {}, cfg, {}, rp.NO_BENCH, fits, done, {}, now), ({}, {}))

    def test_build_running_counts_fable_dispatches_against_fables_own_meter(self):
        # Done tasks: opus $2 x w7 0.2 = 0.4 % of the week, fable $2 x w7 1.0 = 2.0 %. Open: opus since -600 s, fable since -300 s.
        now = NOW
        cand = lambda model: {"model": model, "effort": "high", "harness": "claude-code", "budget": "a1"}
        rows = [rl.dispatch_row(now - 600, "t1", "bounded", cand("claude-opus-5-5")), rl.dispatch_row(now - 300, "t2", "bounded", cand("claude-fable-5-2"))]
        accounts = [{"acct": "a1", "budget": "a1", "harness": "claude-code", "platform": "claude", "plan": "max5x"}]
        fits = {"plans": {"max5x": {"opus": {"w5": 2.0, "w7": 0.2}, "fable": {"w5": 2.0, "w7": 1.0}}},
                "tasks": {"done": [{"kind": "bounded", "usd": {"opus": 2.0}}], "done2": [{"kind": "bounded", "usd": {"fable": 2.0}}]}, "ratio": 2.0, "spread": 1.0}
        done = [("done", "bounded", ("opus", "high", "claude-code")), ("done2", "bounded", ("fable", "high", "claude-code"))]

        def run(*readings):
            meters = {"claude": [{"t": now + t, "acct": "a1", "used7": u7, "reset": now + 3 * 86400, "scoped": {"Fable": f}} for t, u7, f in readings]}
            return rt.build_running(rows, accounts, meters, _cfg(), {}, rp.NO_BENCH, fits, done, {}, now)[0]["a1"]
        # no reading: run7 = 0.4 + 2.0, run7_fable = 2.0
        got = run()
        self.assertAlmostEqual(got[0], 2.4, places=9)
        self.assertAlmostEqual(got[2], 2.0, places=9)
        # since the fable start (-300 s) Fable's meter rose 11 -> 13 % of its cap = 2 x 0.5 = 1 % of the week -> 2.0 - 1.0 = 1.0; the 10 -> 11 before it is not this dispatch's
        self.assertAlmostEqual(run((-700, 20, 10), (-310, 20, 11), (-10, 21, 13))[2], 1.0, places=9)
        # refilled since then: Fable's meter reads 1 % of its cap = 0.5 % of the week -> 1.5
        self.assertAlmostEqual(run((-700, 97, 60), (-100, 0, 0), (-10, 0, 1))[2], 1.5, places=9)

    def test_build_accounts_measures_rates_after_a_refill(self):
        # Live case 2026-12-25: used7 97 -> 0, reset unmoved. 24 h rate from the refill on: 0 at -2 h -> 4 at 0 = 2 %/h, not (4 - 90) / 24 h = -3.58.
        now, h = NOW, 3600
        meters = {"claude": [{"t": now + t * h, "acct": "a1", "used7": u, "reset": now + 11 * h, "used5": 5.0, "reset5": now + h}
                             for t, u in ((-24, 90), (-3, 97), (-2, 0), (-1, 2), (0, 4))]}
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"a1": {"plan": "max5x"}}}, fh)
            with mock.patch.object(rt.ql, "name_of", return_value=None), mock.patch.object(rt.ql, "detected_plans", return_value={}):
                a1, = rt.build_accounts(meters, now, d)
        self.assertAlmostEqual(a1["r7_24h"], 2.0, places=9)

    def test_build_accounts_leaves_stops_even_rate_end_to_the_sampler(self):
        # used7 20 is under the even share (84 h of 168 h = 50 %), but the file still says stop: stop until the sampler drops it
        now = NOW
        meters = {"claude": [{"t": now, "acct": "a1", "used7": 20.0, "reset": now + 84 * 3600}]}
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"a1": {"plan": "max5x", "policy": "stop", "policy_end": "even", "policy_until": now + 84 * 3600}}}, fh)
            with mock.patch.object(rt.ql, "name_of", return_value=None), mock.patch.object(rt.ql, "detected_plans", return_value={}):
                a1, = rt.build_accounts(meters, now, d)
        self.assertEqual(a1["policy"], "stop")

    def test_build_accounts_reads_latest_reading_age_and_staleness(self):
        now = NOW
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"a1": {"plan": "max5x", "policy": "pace"}}}, fh)
            meters = {
                "claude": [
                    {"t": now - 3600, "acct": "old", "used7": 50.0, "reset": now + 86400},  # 60 min old: stale (> 5 min)
                    {"t": now - 900, "acct": "a1", "used7": 15.0, "reset": now + 86400},
                    {"t": now - 60, "acct": "a1", "used7": 20.0, "reset": now + 3 * 86400, "used5": 5.0, "reset5": now + 3600, "scoped": {"Fable": 30.0}},
                    {"t": now - 60, "acct": "none", "used7": None, "used5": 1.0, "reset5": now + 3600},  # no 7d reading: not an account
                ],
            }
            with mock.patch.object(rt.ql, "name_of", return_value=None), mock.patch.object(rt.ql, "detected_plans", return_value={}):
                accts = {a["acct"]: a for a in rt.build_accounts(meters, now, d)}
        self.assertEqual(set(accts), {"a1", "old"})
        a1 = accts["a1"]
        # latest reading wins: used7 20 (not 15); the 5 h reading 5; age 1 min
        self.assertEqual((a1["harness"], a1["platform"], a1["plan"], a1["policy"]), ("claude-code", "claude", "max5x", "pace"))
        self.assertEqual((a1["used7"], a1["scoped7"], a1["used5"], a1["age_min"], a1["stale"]), (20.0, 30.0, 5.0, 1.0, False))
        self.assertIsNone(a1["reset_at"])
        self.assertTrue(accts["old"]["stale"])
        self.assertIsNone(accts["old"]["used5"])

    def test_load_meters_feeds_build_accounts_and_build_running(self):
        # T1.13: readings at t 100/200/300 (used5 10/12/15, same reset5) -> build_accounts used5 15; dispatch at t 150 -> rise5 = 15 - 10 = 5.
        now = 350
        reset7, reset5 = 10000, 5000
        log_rows = [
            {"t": 100, "acct": "a1", "used7": 20, "reset": reset7, "used5": 10, "reset5": reset5},
            {"t": 200, "acct": "a1", "used7": 21, "reset": reset7, "used5": 12, "reset5": reset5},
            {"t": 300, "acct": "a1", "used7": 22, "reset": reset7, "used5": 15, "reset5": reset5},
        ]
        cand = {"model": "claude-opus-5-5", "effort": "high", "harness": "claude-code", "budget": "a1"}
        # One done task at $5.00: pct5h = 5 x 2 = 10, pct7d = 5 x 0.4 = 2; spread 1.0 -> pre-rise run7 = 2, run5 = 10.
        fits = {"plans": {"max5x": {"opus": {"w5": 2.0, "w7": 0.4}}},
                "tasks": {"done": [{"kind": "bounded", "usd": {"opus": 5.0}}]}, "ratio": 2.0, "spread": 1.0}
        done = [("done", "bounded", ("opus", "high", "claude-code"))]
        disps = [rl.dispatch_row(150, "t1", "bounded", cand)]
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "usage-log.jsonl")
            with open(path, "w", encoding="utf-8", newline="\n") as fh:
                fh.writelines(json.dumps(r) + "\n" for r in log_rows)
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"a1": {"plan": "max5x", "policy": "pace"}}}, fh)
            meters = {"claude": rt.ql.load_meters("claude", since=now - rt.qp.RATE_S["7d"], log=path)}
            with mock.patch.object(rt.ql, "name_of", return_value=None), mock.patch.object(rt.ql, "detected_plans", return_value={}):
                accounts = rt.build_accounts(meters, now, d)
        self.assertEqual(len(accounts), 1)
        self.assertEqual((accounts[0]["used5"], accounts[0]["reset5"]), (15.0, reset5))
        # latest reading <= 150 is t 100 (used5 10, used7 20); latest <= 350 is t 300 (used5 15, used7 22) -> rise5 = 5, rise7 = 2 -> run5 = 10 - 5 = 5, run7 = 2 - 2 = 0
        out, _ = rt.build_running(disps, accounts, meters, _cfg(), {}, rp.NO_BENCH, fits, done, {}, now)
        self.assertAlmostEqual(out["a1"][0], 0.0, places=9)
        self.assertAlmostEqual(out["a1"][1], 5.0, places=9)
        # same_window jitter: +60 s <= RESET_JITTER_S (120 s) stays same window (rise5 = 5 -> run5 = 5); +300 s > 120 s is a new window (rise5 = 15 -> run5 = 0)
        meters_jit = {"claude": [log_rows[0], {**log_rows[2], "reset5": reset5 + 60}]}
        self.assertAlmostEqual(rt.build_running(disps, accounts, meters_jit, _cfg(), {}, rp.NO_BENCH, fits, done, {}, now)[0]["a1"][1], 5.0, places=9)
        meters_rst = {"claude": [log_rows[0], {**log_rows[2], "reset5": reset5 + 300}]}
        self.assertAlmostEqual(rt.build_running(disps, accounts, meters_rst, _cfg(), {}, rp.NO_BENCH, fits, done, {}, now)[0]["a1"][1], 0.0, places=9)

    def test_t1_22_live_used_run_alignment_and_fit5_contrast(self):
        # T1.22: spread 1; w5 opus 0.5; meter 40 crossed at tc 1000; opus $1.8 between 1000 and t0 1600 -> est(t0) = 39.5 + 0.9 = 40.4;
        # dispatch at t0 cost5 3.0; after t0 opus $1 (t 1700), meter 41 crossed at tc 1900, opus $1.6 after -> est(now) = 40.5 + 0.8 = 41.3;
        # rise 0.9, run5 = 2.1; used5 + run5 = 43.4 = est(t0) + cost5.
        now = 2100
        t0 = 1600
        reset5, reset7 = 10_000, 500_000
        meters = {"claude": [
            {"t": 970, "acct": "a1", "used5": 39, "reset5": reset5, "used7": 10, "reset": reset7},
            {"t": 1030, "acct": "a1", "used5": 40, "reset5": reset5, "used7": 10, "reset": reset7},  # tc = 1000
            {"t": 1870, "acct": "a1", "used5": 40, "reset5": reset5, "used7": 10, "reset": reset7},
            {"t": 1930, "acct": "a1", "used5": 41, "reset5": reset5, "used7": 10, "reset": reset7},  # tc = 1900
        ]}
        spend = {"claude": [
            (1200, "opus", "p", (0, 0, 0, 0, 0), 1.8, "a1"),  # in (1000, 1600] -> +0.9
            (1700, "opus", "p", (0, 0, 0, 0, 0), 1.0, "a1"),  # after t0, before tc 1900
            (2000, "opus", "p", (0, 0, 0, 0, 0), 1.6, "a1"),  # in (1900, 2100] -> +0.8
        ]}
        # Done task at $6.0: pct5h = 6.0 x 0.5 = 3.0, pct7d = 6.0 x 0.065 = 0.39; spread 1.0.
        fits = {"plans": {"max5x": {"opus": {"w5": 0.5, "w7": 0.065}}}, "k75": {"max5x": {"value": 0.13, "lo": 0.12, "hi": 0.14, "n": 10}},
                "tasks": {"done": [{"kind": "bounded", "usd": {"opus": 6.0}}]}, "ratio": 2.0, "spread": 1.0}
        done = [("done", "bounded", ("opus", "high", "claude-code"))]
        cand = {"model": "claude-opus-5-5", "effort": "high", "harness": "claude-code", "budget": "a1"}
        disps = [rl.dispatch_row(t0, "t1", "bounded", cand)]
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"a1": {"plan": "max5x", "policy": "pace"}}}, fh)
            with mock.patch.object(rt.ql, "name_of", return_value=None), mock.patch.object(rt.ql, "detected_plans", return_value={}):
                accounts = rt.build_accounts(meters, now, d, fits=fits, spend=spend)
        self.assertEqual(len(accounts), 1)
        a1 = accounts[0]
        self.assertAlmostEqual(a1["used5"], 41.3, places=6)
        self.assertEqual((a1["meter5"], a1["err5"]), (41.0, 0.25))
        running, _ = rt.build_running(disps, accounts, meters, _cfg(), {}, rp.NO_BENCH, fits, done, {}, now, spend=spend)
        run7, run5, _ = running["a1"]
        self.assertAlmostEqual(run5, 2.1, places=6)
        self.assertAlmostEqual(a1["used5"] + run5, 43.4, places=6)  # est(t0) 40.4 + cost5 3.0
        self.assertAlmostEqual(run7, 0.39, places=6)  # 7d had no crossing -> bare 10 at both t0 and now -> rise7 = 0

        # fit5 contrast: meter 97, est 97.4, run5 0, c5_p80 2.7 -> fit5 100.1: closed '5h' (bare integer 97 -> 99.7, open).
        p_info = (0.95, 10.0, 0.0, None)
        cost = {"pct7d": 0.5, "pct5h": 2.7, "usd": 5.4, "usd_src": "own 3", "band7": None}
        live_acct = {**a1, "used5": 97.4, "meter5": 97.0, "used7": 20.0, "reset5": now + 3600, "reset7": now + 100 * 3600}
        bare_acct = {**live_acct, "used5": 97.0}
        res_live = rp.eval_cell_on_account(("opus", "high", "claude-code"), p_info, cost, live_acct, 0.0, 0.0, 1.0, now)
        res_bare = rp.eval_cell_on_account(("opus", "high", "claude-code"), p_info, cost, bare_acct, 0.0, 0.0, 1.0, now)
        self.assertEqual(res_live["closed"], "5h")
        self.assertEqual(res_bare["closed"], "")

    def test_build_accounts_attaches_rates_and_pace_projection(self):
        # T = 10 h, active 5h window t5 = 5 h; u5: 0 -> 10 over 3600 s (r5 = 10 %5h/h), u7: 19 -> 20 (r7_24h = 1 %7d/h).
        # k=0.15 converts r7_24h to 6.67 %5h/h, so r remains 10.
        # k = 0.15 (lo = hi = 0.15, n = 10), bare integers (err 0.5 each -> r5_hi = 10 + 1/1 = 11.0).
        # n5 = (10 - 5)/5 = 1.0; D = 0.15 * ((100 - 10) + 100 * 1.0) = 28.5; left7 = 80; clamp7 = 28.5 / 10 = 2.85; target7 = 8.0.
        # P = 0.15 * (min(90, 50) + 1 * min(100, 50)) = 15; at-reset total=20+15=35; now7=1.5.
        # P_hi at r5_hi = 0.15 * (55 + 55) = 16.5 < 28.5; at r7/k it is 10.0, so surplus True, bind5 False.
        now = NOW
        reset5 = now + 5 * 3600
        reset7 = now + 10 * 3600
        meters = {"claude": [
            {"t": now - 3600, "acct": "a1", "used5": 0, "reset5": reset5, "used7": 19, "reset": reset7},
            {"t": now, "acct": "a1", "used5": 10, "reset5": reset5, "used7": 20, "reset": reset7},
        ]}
        fits = {"plans": {}, "k75": {"max5x": {"value": 0.15, "lo": 0.15, "hi": 0.15, "n": 10}}}
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"a1": {"plan": "max5x", "policy": "pace"}}}, fh)
            with mock.patch.object(rt.ql, "name_of", return_value=None), mock.patch.object(rt.ql, "detected_plans", return_value={}):
                accounts = rt.build_accounts(meters, now, d, fits=fits)
        a1 = accounts[0]
        self.assertAlmostEqual(a1["r5"], 10.0, places=6)
        self.assertAlmostEqual(a1["r7_24h"], 1.0, places=6)
        self.assertAlmostEqual(a1["cap7"], 28.5, places=6)
        self.assertAlmostEqual(a1["target7"], 8.0, places=6)
        self.assertAlmostEqual(a1["clamp7"], 2.85, places=6)
        self.assertAlmostEqual(a1["pace_added7"], 15.0, places=6)
        self.assertAlmostEqual(a1["at_reset7"], 35.0, places=6)
        self.assertAlmostEqual(a1["now7"], 1.5, places=6)
        self.assertEqual((a1["k"], a1["k_n"], a1["surplus"], a1["bind5"]), (0.15, 10, True, False))


class Family(unittest.TestCase):
    """quota_parse.family: PRICE families by default; offered=True derives a family for every other id by rule (vendor and numeric tokens dropped). Expectations written by hand."""

    def test_price_families_and_default_unchanged(self):
        self.assertEqual([qp.family(m) for m in ("claude-opus-5-5", "opus-5-5", "claude-fable-5-2", "claude-haiku-5-5")], ["opus", "opus", "fable", "haiku"])
        self.assertIsNone(qp.family("gpt-6.2-sol"))  # no offered family by default: prices, model keys and logs stay PRICE-only
        self.assertIsNone(qp.family("gemini-helium"))
        self.assertIsNone(qp.family("claude-mythos-5-2"))

    def test_offered_family_by_rule(self):
        cases = {"gemini-4-neon": "neon", "gpt-6.2-sol": "sol", "gemini-helium": "helium", "gemini-pro-orchestrator-neon": "pro-orchestrator-neon",
                 "gpt-6.1-terra": "terra", "gpt-6-luna": "luna", "gemini-3.8-flash": "flash", "solar-7": "solar",
                 "claude-mythos-5-2": "mythos", "claude-opus-5-5": "opus", "claude-haiku-5-5": "haiku", "gpt-5": None, "": None}
        for model, want in cases.items():
            self.assertEqual(qp.family(model, offered=True), want, model)


class Discovery(unittest.TestCase):
    """offer_lib on a fixture home and a fake agy: no network. Expectations written by hand."""
    # `agy models` stdout, agy 1.5.16 shape: '<id>\t<label>', one line per effort
    AGY_OUT = ("Fetching available models...\n"
               "gemini-3.8-neon-high\tOld\ngemini-4-neon-high\tNeon (High)\ngemini-4-neon-xhigh\tNeon (XHigh)\n"
               "gemini-pro-orchestrator-neon\tOrchestrator\ngemini-pro-orchestrator\tOrchestrator\nclaude-opus-5-5-low\tOpus\n")

    def fake(self, d, out, rc=0):
        p = os.path.join(d, "fake_agy.py")
        with open(p, "w", encoding="utf-8") as f:
            f.write(f"import json, sys\njson.dump(sys.argv[1:], open({os.path.join(d, 'argv.json')!r}, 'w'))\nsys.stdout.write({out!r})\nsys.exit({rc})\n")
        return [sys.executable, "-I", p]

    def home(self, d):
        env = dict(os.environ, HOME=d, USERPROFILE=d)
        env.pop("CODEX_HOME", None)
        return mock.patch.dict(os.environ, env, clear=True)

    def codex(self, d, name, models):
        os.makedirs(os.path.join(d, name))
        for f, doc in (("models_cache.json", {"models": models}), ("auth.json", {})):
            with open(os.path.join(d, name, f), "w", encoding="utf-8") as fh:
                json.dump(doc, fh)

    def test_parse_agy_strips_effort_and_progress_text(self):
        self.assertEqual(ol.parse_agy(self.AGY_OUT), ["gemini-3.8-neon", "gemini-4-neon", "gemini-pro-orchestrator-neon", "gemini-pro-orchestrator", "claude-opus-5-5"])

    def test_refresh_caches_and_discover_orders_by_version_over_every_home(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            self.codex(d, ".codex", [{"slug": "gpt-6-astra"}, {"slug": "gpt-6.1-sol"}, {"slug": "gpt-reserve", "visibility": "hide"}, {"slug": "gpt-9-sol", "visibility": "hide"}])
            self.codex(d, ".codex-b", [{"slug": "gpt-6.2-astra", "visibility": "list"}, {"slug": "gpt-6.1-sol"}])
            self.assertEqual(ol.refresh_agy(d, self.fake(d, self.AGY_OUT)), 5)
            with open(os.path.join(d, "argv.json"), encoding="utf-8") as f:
                argv = json.load(f)
            self.assertEqual((argv[0], argv[2:]), ("--log-file", ["models"]))
            offer, missing = ol.discover(d)
            # agy's claude id is not offered (Claude comes from T3's Claude cache only); the hidden gpt-9-sol is not offered; the orchestrator is its own family
            self.assertEqual(offer, {"astra": ["gpt-6.2-astra", "gpt-6-astra"], "sol": ["gpt-6.1-sol"], "neon": ["gemini-4-neon", "gemini-3.8-neon"],
                                     "pro-orchestrator-neon": ["gemini-pro-orchestrator-neon"], "pro-orchestrator": ["gemini-pro-orchestrator"]})
            self.assertEqual(missing, [])

    def test_fallback_lists_offer_every_platform_id_including_helium(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            self.codex(d, ".codex", [{"slug": "gpt-6-astra"}])
            ol._paths.write_json(ol.agy_cache(d), {"fetched": int(time.time()), "models": ["gemini-helium", "claude-opus-5-5"]})
            self.assertEqual(ol.discover(d), ({"astra": ["gpt-6-astra"], "helium": ["gemini-helium"]}, []))

    def test_t3_caches_are_the_primary_source_per_platform(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            self.codex(d, ".codex", [{"slug": "gpt-6-astra"}])  # ignored: the T3 codex cache is present
            caches = os.path.join(d, ".t3", "caches")
            os.makedirs(caches)
            for name, slugs in (("codex.json", ["gpt-7-sol"]), ("antigravity.json", ["gemini-helium", "claude-opus-5-5"]),
                                ("claudeAgent.json", ["claude-opus-5-5", "claude-mythos-5-2"]), ("claudeAgent-2.json", ["claude-sonnet-5-5"]),
                                ("unknown-provider.json", ["x-9-zed"])):
                ol._paths.write_json(os.path.join(caches, name), {"checkedAt": "2026-12-21T00:00:00Z", "models": [{"slug": s} for s in slugs]})
            ol._paths.write_json(ol.agy_cache(d), {"fetched": 1, "models": ["gemini-3-neon"]})  # ignored: the T3 antigravity cache is present
            offer, missing = ol.discover(d)
            self.assertEqual(offer, {"sol": ["gpt-7-sol"], "helium": ["gemini-helium"], "opus": ["claude-opus-5-5"],
                                     "mythos": ["claude-mythos-5-2"], "sonnet": ["claude-sonnet-5-5"]})
            self.assertEqual(missing, [])

    def test_stale_agy_list_is_reread_fresh_or_t3_skips_it(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            now = time.time()
            ol._paths.write_json(ol.agy_cache(d), {"fetched": int(now) - 2 * ol.AGY_CACHE_S, "models": ["gemini-3-neon"]})
            with mock.patch.object(ol._paths, "agy_path", return_value="/x/agy"), mock.patch.object(ol._paths, "run_no_pipes", return_value=(0, "gemini-4-neon\tN\n", "")) as run:
                self.assertTrue(ol.refresh_stale_agy(d, now=now))
                self.assertEqual(ol.agy_cached(d)[0], ["gemini-4-neon"])
                self.assertFalse(ol.refresh_stale_agy(d, now=time.time()))  # fresh: no second call
                self.assertEqual(run.call_count, 1)
                ol._paths.write_json(os.path.join(d, ".t3", "caches", "antigravity.json"), {"models": [{"slug": "gemini-helium"}]})
                ol._paths.write_json(ol.agy_cache(d), {"fetched": 1, "models": []})
                self.assertFalse(ol.refresh_stale_agy(d, now=time.time()))  # a T3 antigravity cache replaces the agy list: nothing to re-read
                self.assertEqual(run.call_count, 1)

    def test_failing_agy_retried_once_per_cache_period(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            now = time.time()
            with mock.patch.object(ol._paths, "agy_path", return_value="/x/agy"), mock.patch.object(ol._paths, "run_no_pipes", return_value=(1, "", "")) as run:
                with self.assertRaises(ValueError):
                    ol.refresh_stale_agy(d, now=now)
                self.assertFalse(ol.refresh_stale_agy(d, now=now + 1))  # attempt recorded: no second 40 s wait
                with self.assertRaises(ValueError):
                    ol.refresh_stale_agy(d, now=now + ol.AGY_CACHE_S)
                self.assertEqual(run.call_count, 2)

    def test_record_new_first_list_is_baseline_then_new_ids_once(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            ol._paths.write_json(ol.agy_cache(d), {"fetched": int(time.time()), "models": ["gemini-4-neon"]})
            ol.record_new(d)
            self.assertEqual(ol.read_notices(d), {"new_models": [], "reminded": None, "seen": ["gemini-4-neon"]})
            ol._paths.write_json(ol.agy_cache(d), {"fetched": int(time.time()), "models": ["gemini-4-neon", "gemini-helium"]})
            ol.record_new(d)
            ol.record_new(d)
            self.assertEqual(ol.read_notices(d)["new_models"], ["gemini-helium"])  # once, however often recorded

    def test_no_source_is_no_filter_and_names_both(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            self.assertEqual(ol.discover(d), ({}, [ol.CODEX_MISSING, ol.AGY_MISSING]))
            os.makedirs(os.path.join(d, ".codex"))
            os.makedirs(os.path.dirname(ol.agy_cache(d)))
            for p in (os.path.join(d, ".codex", "models_cache.json"), ol.agy_cache(d)):
                with open(p, "w", encoding="utf-8") as f:
                    f.write("not json")
            self.assertEqual(ol.discover(d), ({}, [ol.CODEX_MISSING, ol.AGY_MISSING]))

    def test_failed_refresh_keeps_the_cache(self):
        with tempfile.TemporaryDirectory() as d, self.home(d):
            ol.refresh_agy(d, self.fake(d, self.AGY_OUT))
            before = ol.agy_cached(d)
            for out, rc, why in ((self.AGY_OUT, 3, "agy exit 3"), ("Fetching available models...\n", 0, "listed no")):
                with self.assertRaisesRegex(ValueError, why):
                    ol.refresh_agy(d, self.fake(d, out, rc))
            self.assertEqual(ol.agy_cached(d), before)


class OfferedRows(unittest.TestCase):
    """Offered families by rule reach build_table: a Claude family with no PRICE (mythos) and a platform id with no benchmark (helium) get rows, no cost, no crash. Expectations written by hand."""

    def test_unpriced_claude_and_unbenchmarked_platform_ids_get_rows(self):
        offer = {"mythos": ["claude-mythos-5-2"], "helium": ["gemini-helium"]}
        table = rp.build_table("bounded", _cfg(), {}, rp.NO_BENCH, rp.fits_view(None), offer=offer)
        rows = {r["cell"]: r for r in table["rows"]}
        mythos = rows[("claude-mythos-5-2", "high", "claude-code")]
        self.assertIsNone(mythos["usd"])  # no PRICE family, no benchmark, no own cost: unpriced, not an error
        self.assertEqual(rows[("gemini-helium", "high", "antigravity")]["model"], "gemini-helium")


class TestRecordAudit(unittest.TestCase):
    """route.py record / audit end to end on a temp state root; HOME is the temp dir too (never the real state)."""
    C1 = "claude-opus-5-5 high claude-code @a1"

    def run_route(self, home, state, *args, cwd=None):
        env = {**os.environ, "HOME": home, "USERPROFILE": home}
        env.pop("CODEX_HOME", None)
        return subprocess.run([sys.executable, "-I", ROUTE, "--state", state, *args], env=env, capture_output=True, text=True, timeout=60, cwd=cwd)

    def test_record_closes_the_open_attempt_and_audit_reports_none(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            home = os.path.realpath(d)
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(state)
            rl.append([rl.dispatch_row(time.time() - 60, "cli-t", "bounded", self.C1)], state)  # the dispatch hook's row; record stamps time.time(), so the dispatch must be older
            self.assertEqual([x["task"] for x in rl.open_attempts(rl.read_rows(state)[0])], ["cli-t"])
            r = self.run_route(home, state, "record", "cli-t", "--outcome", "done", "--project", "?")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(rl.open_attempts(rl.read_rows(state)[0]), [])
            self.assertIs(rl.read_rows(state)[0][-1]["first"], True)
            r = self.run_route(home, state, "audit", "--all")
            self.assertEqual((r.returncode, r.stdout.strip()), (0, "no open attempts (all projects)"), r.stderr)

    def test_record_requires_fail_cause_and_refuses_it_for_other_outcomes(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            home = os.path.realpath(d)
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(state)
            tasks = ("missing", "model", "brief", "outside", "done-cause", "abandoned-cause")
            rl.append([rl.dispatch_row(time.time() - 60 + i, task, "bounded", self.C1) for i, task in enumerate(tasks)], state)
            r = self.run_route(home, state, "record", "missing", "--outcome", "fail", "--project", "?")
            self.assertEqual(r.returncode, 2)
            for cause in ("model", "brief", "outside"):
                r = self.run_route(home, state, "record", cause, "--outcome", "fail", "--cause", cause, "--project", "?")
                self.assertEqual(r.returncode, 0, r.stderr)
            for task, outcome in (("done-cause", "done"), ("abandoned-cause", "abandoned")):
                r = self.run_route(home, state, "record", task, "--outcome", outcome, "--cause", "model", "--project", "?")
                self.assertEqual(r.returncode, 2)
            rows = rl.read_rows(state)[0]
            got = [(r["task"], r["outcome"], r.get("cause")) for r in rows if r["type"] == "outcome"]
            self.assertEqual(got, [("model", "fail", "model"), ("brief", "fail", "brief"), ("outside", "fail", "outside")])
            self.assertEqual({a["task"] for a in rl.open_attempts(rows)}, {"missing", "done-cause", "abandoned-cause"})

    def test_report_formats_weighted_counts_to_one_decimal(self):
        rep = {
            "fits_age_h": 0, "fits_stale": False, "bench_local": True, "bench_stale": [], "offer_missing": [],
            "pick": {"cell": "gemini-4-neon low antigravity", "fallback_used": False, "P": 0.9, "pass_weight": 12 / 14 + 6,
                     "fail_weight": 1 + 2 / 14, "band7": None, "c5_p80": None, "used5": 0, "run5": 0, "c7": None,
                     "room": 1.0, "left_pct": 80.0, "time_left_pct": 50.0},
            "bar": 0.85, "kind": "bounded", "fallback_used": False, "accounts": [], "bad_rows": 0,
        }
        out = io.StringIO()
        with mock.patch.object(rt, "_acct_label", return_value="acct"), contextlib.redirect_stdout(out):
            rt.print_report(rep)
        self.assertIn("own 6.9/8.0", out.getvalue())

    def test_record_from_a_non_git_project_closes_its_attempt(self):
        # docs/.agent, no .git: the hook row keys it; route.py record from its cwd (no --project) closes the attempt
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            home = os.path.realpath(d)
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(state)
            plain = os.path.join(home, "nogit")
            os.makedirs(os.path.join(plain, "docs", ".agent"))
            rl.append([rl.dispatch_row(time.time() - 60, "nogit-t", "bounded", self.C1, project=rl.project_key(plain))], state)
            self.assertEqual([x["task"] for x in rl.open_attempts(rl.read_rows(state)[0])], ["nogit-t"])
            r = self.run_route(home, state, "record", "nogit-t", "--outcome", "done", cwd=plain)
            self.assertEqual(r.returncode, 0, r.stderr)
            rows = rl.read_rows(state)[0]
            self.assertEqual((rows[-1]["type"], rl.open_attempts(rows)), ("outcome", []))


class TestTrials(unittest.TestCase):
    MODEL = "gpt-6.1-terra"

    def attempt(self, task, outcome, t, *, model=None, kind="bounded", effort="low", project="C:/p1", cause="model", first=True):
        model = model or self.MODEL
        candidate = {"model": model, "effort": effort, "harness": "codex", "budget": "acct1"}
        rows = [rl.dispatch_row(t, task, kind, candidate, project=project)]
        if outcome is not None:
            if outcome == "fail":
                result = rl.outcome_row(t + 1, task, candidate, outcome, project=project, cause=cause or "model")
                if cause is None:
                    result.pop("cause")  # legacy fail row: read as model cause
            else:
                result = rl.outcome_row(t + 1, task, candidate, outcome, project=project)
                if outcome == "done" and not first:
                    result.pop("first")  # legacy done row: not a first-time pass
            rows.append(rl.check_row(result))
        return rows

    def states(self, rows, model, record, *, bench=None, now=NOW, temps=()):
        with tempfile.TemporaryDirectory() as state:
            if record is not None:
                os.makedirs(os.path.join(state, "routing"), exist_ok=True)
                with open(rt.trials_path(state), "w", encoding="utf-8") as f:
                    json.dump({"models": {model: record}}, f)
            with mock.patch.object(rt, "_manual_temp_trust", return_value=temps):
                cfg = _cfg(**{"route.trust": {model: "max"}})
                offer = {"terra": [model]} if model == self.MODEL else {}
                fits = rp.fits_view(None)
                own = rp.own_counts(rp.log_obs(rows))
                return rt.trial_states(rows, rp.NO_BENCH if bench is None else bench, now, state,
                                       cfg=cfg, own=own, fits=fits, offer=offer)

    def record(self, *, started=NOW - 100, **extra):
        return {"answer": "yes", "at": started, "started": started, "until": NOW + rt.TRIAL_S, "cap": "max", **extra}

    def test_counter_boundaries_and_causes_across_projects(self):
        cases = ((["done"] * 4 + ["fail"], "running", (4, 1)),
                 (["done"] * 5, "ended", (5, 0)), (["fail"], "running", (0, 1)),
                 (["fail", "fail"], "ended", (0, 2)))
        for index, (outcomes, expected_state, expected) in enumerate(cases):
            with self.subTest(outcomes=outcomes):
                rows = []
                for n, outcome in enumerate(outcomes):
                    rows += self.attempt(f"task-{index}-{n}", outcome, NOW - 80 + n * 2,
                                         project=f"C:/project-{n}", kind="bounded" if n % 2 == 0 else "research")
                got = self.states(rows, self.MODEL, self.record())[self.MODEL]
                self.assertEqual((got["passes"], got["misses"], got["state"]), (*expected, expected_state))

        rows = []
        rows += self.attempt("first", "done", NOW - 90, kind="bounded", project="C:/one")
        rows += self.attempt("model", "fail", NOW - 80, kind="bounded", project="C:/two")
        rows += self.attempt("legacy", "fail", NOW - 70, kind="research", project="C:/three", cause=None)
        rows += self.attempt("brief", "fail", NOW - 60, kind="review", project="C:/four", cause="brief")
        rows += self.attempt("outside", "fail", NOW - 50, kind="test", project="C:/five", cause="outside")
        rows += self.attempt("abandoned", "abandoned", NOW - 40, kind="design", project="C:/six")
        rows += self.attempt("old-done", "done", NOW - 30, kind="plan", project="C:/seven", first=False)
        got = self.states(rows, self.MODEL, self.record())[self.MODEL]
        self.assertEqual((got["passes"], got["misses"], got["state"]), (1, 2, "ended"))
        self.assertEqual(got["by_kind"], {"bounded": (1, 1), "research": (0, 1)})

        open_rows = self.attempt("before-start", None, NOW - 200) + self.attempt("during-trial", None, NOW - 50)
        got = self.states(open_rows, self.MODEL, self.record(started=NOW - 100))[self.MODEL]
        self.assertEqual(got["open"], 1)

    def test_hand_set_temp_trust_without_trials_file_starts_at_first_dispatch(self):
        started = NOW - 10
        rows = self.attempt("hand-set", "done", started, project="C:/other")
        with tempfile.TemporaryDirectory() as state, mock.patch.object(rt, "_manual_temp_trust", return_value=[(self.MODEL, "low", NOW + 100)]):
            self.assertFalse(os.path.exists(rt.trials_path(state)))
            got = rt.trial_states(rows, rp.NO_BENCH, NOW, state)[self.MODEL]
        self.assertTrue(got["manual"])
        self.assertEqual((got["started"], got["passes"], got["state"]), (started, 1, "running"))

    def test_whole_map_manual_trial_detection_ignores_unchanged_siblings(self):
        until = NOW + 100
        temp = [("route.trust", {self.MODEL: "max", "gpt-6.2-sol": "high"}, until)]
        permanent = {"route.trust": {"gpt-6.2-sol": "high"}}
        with mock.patch.object(rt._config, "temps", return_value=temp), mock.patch.object(rt._config, "permanent", return_value=permanent):
            self.assertEqual(rt._manual_temp_trust(), [(self.MODEL, "max", until)])

    def test_later_expires_at_local_midnight_and_never_reopens_on_score_change(self):
        late = datetime.datetime(2026, 12, 11, 23, 59).timestamp()
        next_day = datetime.datetime(2026, 12, 12, 0, 1).timestamp()
        before = self.states([], self.MODEL, {"answer": "later", "at": late}, now=late)[self.MODEL]
        after = self.states([], self.MODEL, {"answer": "later", "at": late}, now=next_day)[self.MODEL]
        self.assertTrue(before["skip_try"])
        self.assertFalse(after["skip_try"])

        unchanged = {"scores": {"board": {"low@codex": 50.0}}}
        base = {"scores": {"board": {(self.MODEL, "low", "codex"): 50.0}}}
        same = self.states([], self.MODEL, {"answer": "never", "at": NOW, **unchanged}, bench=base)[self.MODEL]
        changed = self.states([], self.MODEL, {"answer": "never", "at": NOW, **unchanged},
                              bench={"scores": {"board": {(self.MODEL, "low", "codex"): 51.0}}})[self.MODEL]
        self.assertTrue(same["skip_try"])
        self.assertFalse(changed["skip_try"])

    def test_try_skips_running_ended_later_and_unchanged_never(self):
        chosen = {"cell": ("gpt-6-luna", "high", "codex"), "source_scores": {"terminal-eval": 50.0},
                  "costs": {"codex": {"pct7d": 0.5}}, "benchmark_usd": 0.5, "usd": 1.0, "own_results": 1}
        row = {"cell": (self.MODEL, "low", "codex"), "off": False, "try_path": True, "own_results": 0,
               "model_own_results": 0, "effort": "low", "effort_measured": True, "source_scores": {"terminal-eval": 50.0},
               "costs": {"codex": {"pct7d": 0.4}}, "benchmark_usd": 0.2, "usd": 0.4, "P": 0.9, "state": "not trusted"}
        table, picked = {"bar": 0.82, "by_cell": {chosen["cell"]: chosen}, "rows": [row]}, {"cell": chosen["cell"], "plan": "codex"}
        for trial_state in ({"state": "running", "skip_try": True}, {"state": "ended", "skip_try": True},
                            {"state": "later today", "skip_try": True}, {"state": "never", "skip_try": True}):
            row["trial_state"] = trial_state
            self.assertIsNone(rp.try_for(table, picked), trial_state)
        row["trial_state"] = {"state": "scores changed", "skip_try": False}
        self.assertEqual(rp.try_for(table, picked)["cell"], row["cell"])

    def _trial_table(self, kind, trial):
        cfg = _cfg(**{"route.trust": {self.MODEL: "max"},
                      "route.ladder": "bounded / mechanical design unknown research review test plan"})
        return rp.build_table(kind, cfg, {}, rp.NO_BENCH, rp.fits_view(None), offer={"terra": [self.MODEL]},
                              trial_states={self.MODEL: trial})

    def _rank_trial(self, account=None, providers=None, ended=False):
        trial = {"model": self.MODEL, "state": "ended" if ended else "running", "passes": 0, "misses": 0, "open": 0,
                 "started": NOW, "until": NOW + 100, "cap": "max", "parts": None}
        inputs = _route_inputs("bounded", _cfg(), rp.NO_BENCH, rp.fits_view(None), {"terra": [self.MODEL]})
        inputs["tables"] = {"bounded": self._trial_table("bounded", trial)}
        inputs["trial_states"] = {self.MODEL: trial}
        inputs["accounts"] = [] if account is None else [account]
        args = type("Args", (), {"state": None, "kind": "bounded", "providers": providers})()
        with mock.patch.object(rt, "_inputs", return_value=inputs):
            return rt.run_rank(args, NOW)["res"]

    def test_rank_closed_trial_silent(self):
        self.assertIsNone(self._rank_trial(_acct(harness="codex", plan="codex", used5=100.0))["trial"])

    def test_rank_open_trial_unknown_cost(self):
        self.assertIsNotNone(self._rank_trial(_acct(harness="codex", plan="codex"))["trial"])

    def test_rank_trial_provider_filter(self):
        self.assertIsNone(self._rank_trial(providers=["claude-code"])["trial"])

    def test_rank_trial_without_quota(self):
        self.assertIsNotNone(self._rank_trial()["trial"])

    def test_rank_ended_trial_closed(self):
        self.assertEqual(self._rank_trial(_acct(harness="codex", plan="codex", used5=100.0), ended=True)["trial"]["state"], "ended")

    def test_rank_silent_trial_try_excludes_trial_model(self):
        result = self._rank_trial(_acct(harness="codex", plan="codex", used5=100.0))
        self.assertIsNone(result["trial"])
        table, picked = TestTry().fixture(trial_state={"state": "running", "skip_try": True})
        other = {**table["rows"][0], "cell": ("gemini-4-neon", "low", "antigravity"), "trial_state": None}
        table["rows"].append(other)
        self.assertEqual(rp.try_for(table, picked)["cell"], other["cell"])

    def test_trial_line_uses_lowest_trusted_effort_and_open_dispatch_boundary(self):
        trial = {"model": self.MODEL, "state": "running", "passes": 2, "misses": 0, "open": 0, "started": NOW,
                 "until": NOW + 100, "cap": "max", "parts": None}
        table = self._trial_table("bounded", trial)
        self.assertIsNone(table["by_cell"][(self.MODEL, "low", "codex")]["usd"])
        self.assertEqual(rt.trial_line("bounded", table, {self.MODEL: trial})["line"],
                         "TRIAL gpt-6.1-terra low codex: 2/5 passes, 0/2 misses; use it for this task")
        full = {**trial, "passes": 2, "open": 3}
        self.assertIsNone(rt.trial_line("bounded", self._trial_table("bounded", full), {self.MODEL: full}))
        with_room = {**trial, "open": 2}
        self.assertIsNotNone(rt.trial_line("bounded", self._trial_table("bounded", with_room), {self.MODEL: with_room}))
        out_of_scope = {**trial, "parts": ["bounded"], "part_cells": {"bounded": (self.MODEL, "low", "codex")}}
        self.assertIsNone(rt.trial_line("research", self._trial_table("research", out_of_scope), {self.MODEL: out_of_scope}))

    def test_ended_trial_closes_table_fallback_and_rank_prints_one_trial_line(self):
        trial = {"model": self.MODEL, "state": "ended", "passes": 2, "misses": 3, "open": 0,
                 "started": NOW - 100, "by_kind": {"bounded": (2, 0), "research": (0, 3)}}
        table = self._trial_table("bounded", trial)
        row = table["by_cell"][(self.MODEL, "low", "codex")]
        self.assertEqual(row["state"], "not open: trial ended")
        cfg = _cfg(**{"route.trust": {self.MODEL: "max"}})
        cfg["route.fallback"] = {**cfg["route.fallback"], "bounded": f"{self.MODEL} low@codex"}
        picked = rp.pick("bounded", cfg, table, rp.fits_view(None), [_acct(harness="codex", plan="codex")], {}, NOW,
                         offer={"terra": [self.MODEL]})
        self.assertIsNone(picked["pick"])
        line = rt.trial_line("bounded", table, {self.MODEL: trial})
        self.assertIn("2 passes, 3 misses (bounded 2/0, research 0/3)", line["line"])

        inputs = _route_inputs("bounded", cfg, rp.NO_BENCH, rp.fits_view(None), {"terra": [self.MODEL]})
        inputs["tables"] = {"bounded": table}
        inputs["trial_states"] = {self.MODEL: trial}
        mocked_pick = {"kind": "bounded", "bar": table["bar"], "fallback_used": False, "fallback": table["fallback"],
                       "pick": None, "accounts": [], "quota_unknown": True, "try": {"line": "TRY should be suppressed"}}
        args = type("Args", (), {"state": None, "kind": "bounded", "providers": None})()
        with mock.patch.object(rt, "_inputs", return_value=inputs), mock.patch.object(rp, "pick", return_value=mocked_pick):
            run = rt.run_rank(args, NOW)
        self.assertIsNone(run["res"]["try"])
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rt.print_report(rt.report(run))
        printed = out.getvalue()
        self.assertLess(printed.index("PICK none"), printed.index("TRIAL gpt-6.1-terra ended"))
        self.assertNotIn("TRY should be suppressed", printed)

    def test_part_scope_blocks_an_out_of_part_fallback_cell(self):
        trial = {"model": self.MODEL, "state": "running", "passes": 0, "misses": 0, "open": 0,
                 "started": NOW, "parts": ["research:medium"],
                 "part_cells": {"research:medium": (self.MODEL, "medium", "codex")}, "closed_parts": []}
        table = self._trial_table("research", trial)
        low = table["by_cell"][(self.MODEL, "low", "codex")]
        self.assertTrue(low["trial_blocked"])
        cfg = _cfg(**{"route.trust": {self.MODEL: "max"}})
        cfg["route.fallback"] = {**cfg["route.fallback"], "research": f"{self.MODEL} low@codex"}
        picked = rp.pick("research", cfg, table, rp.fits_view(None), [_acct(harness="codex", plan="codex")], {}, NOW,
                         offer={"terra": [self.MODEL]})
        self.assertIsNone(picked["pick"])

    def run_route(self, home, state, *args):
        env = {**os.environ, "HOME": home, "USERPROFILE": home}
        env.pop("CODEX_HOME", None)
        return subprocess.run([sys.executable, "-I", ROUTE, "--state", state, *args], env=env,
                              capture_output=True, text=True, timeout=60)

    def test_yes_lists_and_writes_only_answer_start_and_temp_cap(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            home = os.path.realpath(d)
            state = os.path.join(home, ".agent-pm-kit")
            before = time.time()
            result = self.run_route(home, state, "trial", self.MODEL, "yes", "--cap", "low")
            self.assertEqual(result.returncode, 0, result.stderr)
            with open(os.path.join(state, "routing", "trials.json"), encoding="utf-8") as f:
                record = json.load(f)["models"][self.MODEL]
            self.assertEqual(set(record), {"answer", "at", "started", "until", "cap"})
            self.assertEqual(record["answer"], "yes")
            self.assertEqual(record["cap"], "low")
            self.assertGreaterEqual(record["until"], before + rt.TRIAL_S - 2)
            with open(os.path.join(state, "delegation-orchestrator", "config.json"), encoding="utf-8") as f:
                config = json.load(f)
            temp = config["_temp"][f"route.trust.{self.MODEL}"]
            self.assertEqual((temp["value"], temp["until"]), ("low", record["until"]))
            listed = self.run_route(home, state, "trial")
            self.assertEqual(listed.returncode, 0, listed.stderr)
            self.assertIn("TRIAL gpt-6.1-terra running: 0/5 passes, 0/2 misses", listed.stdout)
            continuation = self.run_route(home, state, "trial", self.MODEL, "yes", "--part", "bounded")
            self.assertEqual(continuation.returncode, 2)
            self.assertIn("--part needs an ended trial", continuation.stderr)

    def test_later_never_keep_and_drop_answers(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            home = os.path.realpath(d)
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(state, exist_ok=True)
            for model, answer in ((self.MODEL, "later"), ("gpt-6.2-astra", "never")):
                result = self.run_route(home, state, "trial", model, answer)
                self.assertEqual(result.returncode, 0, result.stderr)
            with open(rt.trials_path(state), encoding="utf-8") as f:
                models = json.load(f)["models"]
            self.assertEqual(models[self.MODEL]["answer"], "later")
            self.assertEqual(models["gpt-6.2-astra"]["scores"], {})
            self.assertFalse(os.path.exists(os.path.join(state, "delegation-orchestrator", "config.json")))

    def test_part_continuation_scopes_cells_counts_only_parts_and_closes_under_bar(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            home = os.path.realpath(d)
            state = os.path.join(home, ".agent-pm-kit")
            now = time.time()
            config_dir = os.path.join(state, "delegation-orchestrator")
            os.makedirs(config_dir)
            with open(os.path.join(config_dir, "config.json"), "w", encoding="utf-8") as f:
                json.dump({"_temp": {"route.trust": {"value": {self.MODEL: "max", "gpt-6.2-sol": "high"}, "until": now + 600}}}, f)
            rows = []
            rows += self.attempt("bounded-1", "done", now - 100, kind="bounded", project="C:/one")
            rows += self.attempt("bounded-2", "done", now - 90, kind="bounded", project="C:/two")
            for n in range(3):
                rows += self.attempt(f"research-{n}", "fail", now - 80 + n * 5, kind="research", project=f"C:/r{n}")
            rl.append(rows, state)
            ended = self.run_route(home, state, "trial")
            self.assertIn("TRIAL gpt-6.1-terra ended: 2 passes, 3 misses (bounded 2/0, research 0/3)", ended.stdout)

            low_refusal = self.run_route(home, state, "trial", self.MODEL, "yes", "--part", "research:low")
            self.assertEqual(low_refusal.returncode, 2)
            self.assertIn("trial part under route.bar already: research:low", low_refusal.stderr)
            continued = self.run_route(home, state, "trial", self.MODEL, "yes", "--part", "bounded", "--part", "research:medium")
            self.assertEqual(continued.returncode, 0, continued.stderr)
            self.assertIn("continued on bounded, research:medium", continued.stdout)
            cap_change = self.run_route(home, state, "trial", self.MODEL, "yes", "--part", "bounded", "--cap", "high")
            self.assertEqual(cap_change.returncode, 2)
            self.assertIn("--cap cannot change the effort cap", cap_change.stderr)
            scoped_list = self.run_route(home, state, "trial", "--part", "bounded")
            self.assertEqual(scoped_list.returncode, 2)
            self.assertIn("trial list takes no answer, --cap, or --part", scoped_list.stderr)
            with open(rt.trials_path(state), encoding="utf-8") as f:
                record = json.load(f)["models"][self.MODEL]
            self.assertEqual((record["started"], record["parts"]), (now - 100, ["bounded", "research:medium"]))
            listing = self.run_route(home, state, "trial")
            self.assertIn("2/5 passes, 0 misses, 0 open; parts bounded, research:medium", listing.stdout)
            board = self.run_route(home, state, "board", "research", "--json")
            self.assertEqual(board.returncode, 0, board.stderr)
            research_rows = json.loads(board.stdout)["research"]["rows"]
            low = next(row for row in research_rows if row["model"] == self.MODEL and row["effort"] == "low")
            medium = next(row for row in research_rows if row["model"] == self.MODEL and row["effort"] == "medium")
            self.assertEqual(low["state"], "not open: trial on bounded, research:medium only")
            self.assertIn("trial running on bounded, research:medium", medium["state"])
            bounded_rank = self.run_route(home, state, "rank", "bounded")
            research_rank = self.run_route(home, state, "rank", "research")
            mechanical_rank = self.run_route(home, state, "rank", "mechanical")
            self.assertIn("TRIAL gpt-6.1-terra low codex: 2/5 passes, 0 misses; use it for this task", bounded_rank.stdout)
            self.assertIn("TRIAL gpt-6.1-terra medium codex: 2/5 passes, 0 misses; use it for this task", research_rank.stdout)
            self.assertNotIn("TRIAL gpt-6.1-terra", mechanical_rank.stdout)

            rl.append(self.attempt("research-medium-miss", "fail", time.time() - 1, kind="research", effort="medium", project="C:/later"), state)
            after_miss = self.run_route(home, state, "trial")
            self.assertIn("TRIAL gpt-6.1-terra running: 2/5 passes, 1 misses", after_miss.stdout)
            closed = self.run_route(home, state, "board", "research", "--json")
            medium = next(row for row in json.loads(closed.stdout)["research"]["rows"]
                          if row["model"] == self.MODEL and row["effort"] == "medium")
            self.assertEqual(medium["state"], "not open: trial part research:medium closed")
            self.assertNotIn("TRIAL gpt-6.1-terra medium codex", self.run_route(home, state, "rank", "research").stdout)

            rl.append(self.attempt("bounded-low-miss", "fail", time.time(), kind="bounded", project="C:/low-miss"), state)
            after_two_misses = self.run_route(home, state, "trial")
            self.assertIn("TRIAL gpt-6.1-terra running: 2/5 passes, 2 misses", after_two_misses.stdout)
            bounded_rank = self.run_route(home, state, "rank", "bounded")
            self.assertIn("TRIAL gpt-6.1-terra medium codex: 2/5 passes, 2 misses; use it for this task", bounded_rank.stdout)

            for n in range(3):
                rl.append(self.attempt(f"bounded-extra-{n}", "done", time.time() - 10 + n, kind="bounded",
                                       project=f"C:/extra-{n}"), state)
            at_five = self.run_route(home, state, "trial")
            self.assertIn("TRIAL gpt-6.1-terra ended: 5 passes, 2 misses", at_five.stdout)

    def test_continued_trial_ends_when_every_exact_part_closes(self):
        rows = self.attempt("medium-miss", "fail", NOW - 10, kind="research", effort="medium")
        record = self.record(started=NOW - 100, parts=["research:medium"])
        got = self.states(rows, self.MODEL, record)[self.MODEL]
        self.assertEqual((got["state"], got["closed_parts"], got["misses"]), ("ended", ["research:medium"], 1))

    def test_continued_trial_has_no_separate_miss_limit(self):
        rows = []
        rows += self.attempt("miss-1", "fail", NOW - 20, kind="research", effort="medium")
        rows += self.attempt("miss-2", "fail", NOW - 10, kind="research", effort="medium")
        record = self.record(started=NOW - 100, parts=["research:medium"])
        with mock.patch.object(rt, "_trial_part_cells", return_value={"research:medium": (self.MODEL, "medium", "codex")}):
            got = self.states(rows, self.MODEL, record)[self.MODEL]
        self.assertEqual((got["state"], got["passes"], got["misses"], got["closed_parts"]), ("running", 0, 2, []))


class TestTaskWallTime(unittest.TestCase):
    @staticmethod
    def _done_rows(task, kind, cand, rounds, t0, outcome="done", cause=None):
        """Build dispatch + report (+ optional outcome) rows with exact per-round durations in seconds."""
        rows, t = [], t0
        for idx, dur in enumerate(rounds):
            did = f"{task}-{idx}"
            rows.append(rl.dispatch_row(t, task, kind, cand, project="C:/repo", id=did))
            if dur is not None:
                rows.append(rl.report_row(t + dur, task, cand, did, project="C:/repo"))
                t += dur + 10.0
            else:
                t += 10.0
        if outcome is not None:
            rows.append(rl.outcome_row(t, task, cand, outcome, cause=cause, project="C:/repo"))
        return rows

    def test_fuse_geometric_mean(self):
        self.assertAlmostEqual(rp.fuse(10, 1, (math.log(40), 1), log=True), 20)

    def test_inputs_fused_wall_per_cell_and_kind_excludes_non_done_and_untimed(self):
        luna = {"model": "gpt-6-luna", "effort": "max", "harness": "codex", "budget": "codex"}
        rows = []
        # Done walls of 10 and 40 minutes give G = sqrt(10 × 40) = 20; fusion gives cbrt(20 × 10 × 40) = 20.
        rows += self._done_rows("b1", "bounded", luna, [600.0], NOW - 20000)
        rows += self._done_rows("b2", "bounded", luna, [1200.0, 1200.0], NOW - 18000)
        # Non-done and untimed attempts contribute neither wall nor count.
        rows += self._done_rows("b5", "bounded", luna, [6000.0], NOW - 10000, outcome="fail", cause="model")
        rows += self._done_rows("b6", "bounded", luna, [6000.0], NOW - 9000, outcome="abandoned")
        rows += self._done_rows("b7", "bounded", luna, [6000.0], NOW - 8000, outcome=None)
        rows += self._done_rows("b8", "bounded", luna, [None], NOW - 7000, outcome="done")

        with tempfile.TemporaryDirectory() as state:
            rl.append(rows, state)
            with mock.patch.object(rt.offer_lib, "discover", return_value=({}, [])), \
                 mock.patch.object(rt.bench_lib, "load", return_value=(None, None)), \
                 mock.patch.object(rt._config, "effective", return_value=_cfg()):
                inp = rt._inputs(state, now=NOW, table_kinds=("bounded", "design"))
        luna_b = inp["tables"]["bounded"]["by_cell"][("gpt-6-luna", "max", "codex")]
        luna_d = inp["tables"]["design"]["by_cell"][("gpt-6-luna", "max", "codex")]
        haiku_b = inp["tables"]["bounded"]["by_cell"][("haiku", "high", "claude-code")]
        for row, count, source in ((luna_b, 2, "both 2"), (luna_d, 0, "prior"), (haiku_b, 0, "prior")):
            self.assertAlmostEqual(row["wall_min"], 20)
            self.assertEqual((row["wall_n"], row["wall_src"]), (count, source))

    def test_rank_and_board_print_prior_timed_and_missing_walls(self):
        cfg, b, f = _cfg(), _bench(), _fits()
        luna = ("gpt-6-luna", "high", "codex")
        haiku = ("haiku", "high", "claude-code")
        opus = ("opus", "medium", "claude-code")
        own = {(luna, "bounded"): (3.0, 0.0), (haiku, "bounded"): (3.0, 0.0)}
        # G = 25, luna product = 25³ -> 25; haiku wall = 64 -> sqrt(25 × 64) = 40.
        wall = (25, {(luna, "bounded"): (3 * math.log(25), 3), (haiku, "bounded"): (math.log(64), 1)})
        table = rp.build_table("bounded", cfg, own, b, f, wall=wall)
        accts = [_acct("c1", harness="codex", plan="codex", used7=20.0, left_h=84.0),
                 _acct("a1", harness="claude-code", plan="max5x", used7=20.0, left_h=84.0)]
        res = rp.pick("bounded", cfg, table, f, accts, {}, NOW)

        run = {"res": res, "now": NOW, "bad": 0, "fits_age_h": 1.0, "fits_stale": False,
               "bench_local": True, "offer_missing": [], "bench_stale": []}
        rank_out = io.StringIO()
        with contextlib.redirect_stdout(rank_out):
            rt.print_report(rt.report(run))
        rank_lines = rank_out.getvalue().splitlines()
        c1_line = next(line for line in rank_lines if line.lstrip().startswith("c1 "))
        a1_line = next(line for line in rank_lines if line.lstrip().startswith("a1 "))
        self.assertIn("t 25 m (3)", c1_line)
        self.assertIn("~t 40 m (1)", a1_line)

        # Board JSON and text output carry wall_min/wall_n and print TIME beside OWN N.
        inp = {"tables": {"bounded": table}, "own_versions": {}}
        board_json = rt.board_report(inp, ["bounded"])["bounded"]["rows"]
        by_cell = {r["cell"]: r for r in board_json}
        self.assertEqual(by_cell["gpt-6-luna high codex"]["wall_src"], "both 3")
        self.assertEqual(by_cell["haiku high claude-code"]["wall_src"], "both 1")
        self.assertEqual(by_cell["opus medium claude-code"]["wall_src"], "prior")
        board_out = io.StringIO()
        with mock.patch.object(rt, "_inputs", return_value=inp), contextlib.redirect_stdout(board_out):
            rt.cmd_board(mock.Mock(state=None, kind="bounded", json=False))
        board_lines = board_out.getvalue().splitlines()
        self.assertIn("TIME", board_lines[1])
        luna_line = next(line for line in board_lines if "gpt-6-luna" in line and "high" in line)
        haiku_line = next(line for line in board_lines if "haiku" in line and "high" in line)
        opus_line = next(line for line in board_lines[2:] if "opus" in line and "medium" in line)
        self.assertIn("t 25 m (3)", luna_line)
        self.assertIn("~t 40 m (1)", haiku_line)
        self.assertIn("~t 25 m (prior)", opus_line)
        no_prior = rp.build_table("bounded", cfg, own, b, f)
        self.assertEqual(rt._wall_str(no_prior["by_cell"][opus]), "-")


class TestSurplusPick(unittest.TestCase):
    CHEAP = ("haiku", "high", "claude-code")    # usd 0.4, c5 0.8 (p80 1.2), c7 0.08
    MID = ("sonnet", "low", "claude-code")      # usd 2.0, c5 4.0 (p80 6.0), c7 0.40
    FAST = ("opus", "medium", "claude-code")    # usd 12.0, c5 24.0 (p80 36.0), c7 2.40

    def _surplus_acct(self, **overrides):
        base = {
            **_acct("a1", used7=20.0, left_h=84.0, used5=10.0),
            # P=16 remains the S6 comparison; the displayed at-reset total is 20+16.
            "cap7": 30.0, "pace_added7": 16.0, "at_reset7": 36.0, "now7": 1.60, "clamp7": 3.00,
            "surplus": True, "bind5": False,
        }
        base.update(overrides)
        return base

    def _own(self):
        return {(self.CHEAP, "bounded"): (3.0, 0.0), (self.MID, "bounded"): (3.0, 0.0), (self.FAST, "bounded"): (3.0, 0.0)}

    def _timed_wall(self):
        # G = 99; choose own products so the fused values are 99 and 17.
        return (99, {(self.CHEAP, "bounded"): (22 * math.log(99), 22),
                     (self.FAST, "bounded"): (13 * math.log(17) - math.log(99), 12)})

    def test_t1_7_surplus_pick_fastest_tie_fit5_and_no_timed_cell(self):
        cfg, b, f = _cfg(), _bench(), _fits()
        wall = self._timed_wall()
        table = rp.build_table("bounded", cfg, self._own(), b, f, wall=wall)

        # Surplus + !bind5: picks fastest timed open cell (fast 17 min, n 12) over cheap (99 min, n 22).
        res = rp.pick("bounded", cfg, table, f, [self._surplus_acct()], {}, NOW)
        self.assertEqual(res["pick"]["cell"], self.FAST)
        sp = res["surplus"]
        self.assertAlmostEqual(sp["wall_min"], 17)
        self.assertAlmostEqual(sp["cheapest_wall_min"], 99)
        self.assertEqual({k: v for k, v in sp.items() if k not in ("wall_min", "cheapest_wall_min")}, {
            "basis": "wall", "wall_n": 12,
            "cheapest_cell": self.CHEAP, "cheapest_wall_n": 22,
            "pace_added7": 16.0,
        })
        run = {"res": res, "now": NOW, "bad": 0, "fits_age_h": 1.0, "fits_stale": False,
               "bench_local": True, "offer_missing": [], "bench_stale": []}
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rt.print_report(rt.report(run))
        self.assertIn(
            "SURPLUS a1: at reset 16 % of 30 % (now7 1.60 %/h < clamp7 3.00 %/h): "
            "opus medium claude-code 17 min (n 12) vs cheapest haiku high claude-code 99 min",
            out.getvalue(),
        )
        with mock.patch.object(rl, "caller_project", return_value="C:/repo"):
            log_row = rt.pick_log_row(run)
        self.assertEqual(log_row["surplus"], {"basis": "wall", "n": 12})

        # Not surplus -> cheapest; no SURPLUS line, no surplus field on pick log row.
        res_not = rp.pick("bounded", cfg, table, f, [self._surplus_acct(surplus=False)], {}, NOW)
        self.assertEqual(res_not["pick"]["cell"], self.CHEAP)
        self.assertIsNone(res_not["surplus"])
        with mock.patch.object(rl, "caller_project", return_value="C:/repo"):
            self.assertNotIn("surplus", rt.pick_log_row({**run, "res": res_not}))

        # bind5 true -> cheapest; no surplus pick.
        res_bind = rp.pick("bounded", cfg, table, f, [self._surplus_acct(bind5=True)], {}, NOW)
        self.assertEqual(res_bind["pick"]["cell"], self.CHEAP)
        self.assertIsNone(res_bind["surplus"])

        # Fast closed by fit5 (used5 70 + c5_p80 36 = 106 > 100); cheap open (70 + 1.2 = 71.2 <= 100) -> picks cheap.
        res_fit5 = rp.pick("bounded", cfg, table, f, [self._surplus_acct(used5=70.0)], {}, NOW)
        self.assertEqual(res_fit5["pick"]["cell"], self.CHEAP)

        # G = 25; three cheap walls with product 60⁴ / 25 fuse to 60.
        # With one mid wall of 16, its fused wall is sqrt(25 × 16) = 20.
        for mid_wall, suffix, n in (({}, "~25 min (prior)", 0),
                                    ({(self.MID, "bounded"): (math.log(16), 1)}, "~20 min (n 1 + prior)", 1)):
            samples = {(self.CHEAP, "bounded"): (4 * math.log(60) - math.log(25), 3), **mid_wall}
            prior_table = rp.build_table("bounded", cfg, self._own(), b, f, wall=(25, samples))
            prior_res = rp.pick("bounded", cfg, prior_table, f, [self._surplus_acct()], {}, NOW)
            self.assertEqual(prior_res["pick"]["cell"], self.MID)
            self.assertEqual(prior_res["surplus"]["basis"], "prior")
            prior_run = {**run, "res": prior_res}
            prior_out = io.StringIO()
            with contextlib.redirect_stdout(prior_out):
                rt.print_report(rt.report(prior_run))
            self.assertIn("fastest there", prior_out.getvalue())
            self.assertIn(f"sonnet low claude-code {suffix} vs cheapest haiku high claude-code 60 min", prior_out.getvalue())
            with mock.patch.object(rl, "caller_project", return_value="C:/repo"):
                self.assertEqual(rt.pick_log_row(prior_run)["surplus"], {"basis": "prior", "n": n})

        untimed_table = rp.build_table("bounded", cfg, self._own(), b, f)
        res_nt = rp.pick("bounded", cfg, untimed_table, f, [self._surplus_acct()], {}, NOW)
        self.assertEqual(res_nt["pick"]["cell"], self.CHEAP)
        self.assertEqual(res_nt["surplus"]["basis"], "no timed cell")
        self.assertEqual(res_nt["surplus"]["wall_n"], 0)
        out_nt = io.StringIO()
        with contextlib.redirect_stdout(out_nt):
            rt.print_report(rt.report({**run, "res": res_nt}))
        self.assertIn(
            "SURPLUS a1: at reset 16 % of 30 % (now7 1.60 %/h < clamp7 3.00 %/h): haiku high claude-code (no timed cell)",
            out_nt.getvalue(),
        )
        with mock.patch.object(rl, "caller_project", return_value="C:/repo"):
            self.assertEqual(rt.pick_log_row({**run, "res": res_nt})["surplus"], {"basis": "no timed cell", "n": 0})

        # Tie on wall_min (mid 17 min vs fast 17 min) -> cheapest (mid: c7 0.40 < fast c7 2.40).
        prior, samples = wall
        tie_table = rp.build_table("bounded", cfg, self._own(), b, f,
                                   wall=(prior, {**samples, (self.MID, "bounded"): samples[(self.FAST, "bounded")]}))
        res_tie = rp.pick("bounded", cfg, tie_table, f, [self._surplus_acct()], {}, NOW)
        self.assertEqual(res_tie["pick"]["cell"], self.MID)

    def test_t1_8_policy_and_stale_are_never_surplus(self):
        cfg, b, f = _cfg(), _bench(), _fits()
        wall = self._timed_wall()
        table = rp.build_table("bounded", cfg, self._own(), b, f, wall=wall)
        for label, overrides, expect_cell in (
            ("burn", {"policy": "burn"}, self.CHEAP),
            ("unlimited", {"policy": "unlimited"}, self.CHEAP),
            ("stop", {"policy": "stop"}, None),
            ("stale", {"stale": True}, None),
        ):
            with self.subTest(case=label):
                res = rp.pick("bounded", cfg, table, f, [self._surplus_acct(**overrides)], {}, NOW)
                self.assertIsNone(res["surplus"])
                if expect_cell is None:
                    self.assertIsNone(res["pick"])
                else:
                    self.assertEqual(res["pick"]["cell"], expect_cell)
                    self.assertFalse(res["pick"]["surplus"])


class WeeklyRefresh(unittest.TestCase):
    """route.py refresh (the weekly job body) and notice (PM session note): skips, exit codes, new models once, the stale reminder once per period. Temp state, fake agy and fetch."""

    def setUp(self):
        self.state = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.state, True)
        self.ns = types.SimpleNamespace(state=self.state)
        for name, value in (("t3_caches_dir", os.path.join(self.state, "no-t3")), ("codex_homes", [])):  # the offered list reads no real T3 or Codex home
            patcher = mock.patch.object(ol._paths, name, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def write_agy(self, ids, t):
        ol._paths.write_json(ol.agy_cache(self.state), {"fetched": int(t), "models": ids})

    def write_bench(self, fetched):
        path = bl.local_path(self.state)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        src = {"id": "arena-search", "url": "x", "subset": "x", "licence": "CC-BY-4.0", "attribution": "x", "fetched": fetched, "source_date": fetched,
               "unit": "x", "ci_level": "95", "scaffold": "x", "scale": "x"}
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"v": 1, "optional": [], "sources": [src], "rows": []}, f)

    def run_refresh(self):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = rt.cmd_refresh(self.ns)
        return rc, out.getvalue(), err.getvalue()

    def test_no_agy_no_download_skips_both_and_fetches_nothing(self):
        with mock.patch.object(rt._paths, "agy_path", return_value=None), mock.patch.object(rt.bench_fetch, "refresh") as br, \
                mock.patch.object(rt.bench_fetch, "http_get", side_effect=AssertionError("network")):
            rc, out, err = self.run_refresh()
        self.assertEqual(rc, 0)
        self.assertEqual(out, "offer refresh skipped: agy not found\nbenchmark refresh skipped: no benchmark download\n")
        br.assert_not_called()

    def test_download_refresh_keeps_recorded_benchlm_choice(self):
        self.write_bench("2026-12-16")
        with mock.patch.object(rt._paths, "agy_path", return_value="/x/agy"), mock.patch.object(rt.offer_lib, "refresh_agy", return_value=3) as ra, \
                mock.patch.object(rt.bench_fetch, "refresh", return_value=(bl.local_path(self.state), ["arena-search: 1 rows"])) as br:
            rc, out, _ = self.run_refresh()
        self.assertEqual(rc, 0)
        ra.assert_called_once_with(self.state)
        br.assert_called_once()
        self.assertEqual(br.call_args.args, (self.state,))
        self.assertNotIn("benchlm", br.call_args.kwargs)  # no flag: the download's own optional list decides
        self.assertIn("antigravity: 3 id(s)", out)

    def test_failures_exit_1_and_the_other_refresh_still_runs(self):
        self.write_bench("2026-12-16")
        with mock.patch.object(rt._paths, "agy_path", return_value="/x/agy"), mock.patch.object(rt.offer_lib, "refresh_agy", side_effect=ValueError("agy exit 1")), \
                mock.patch.object(rt.bench_fetch, "refresh", side_effect=ValueError("download refused")) as br:
            rc, out, err = self.run_refresh()
        self.assertEqual(rc, 1)
        br.assert_called_once()  # the agy failure does not skip the benchmark refresh
        self.assertIn("agy exit 1", err)
        self.assertIn("verdict: FAIL (nothing written)", out)

    def test_new_model_noticed_once(self):
        self.write_agy(["gpt-6.2-sol"], time.time() - 100)
        with mock.patch.object(rt.schedule_tool, "probe", return_value=(True, "x")):
            self.assertEqual(rt.session_notices(self.state, now=time.time()), [])  # first list: baseline only
            self.write_agy(["gpt-6.2-sol", "gpt-6.3-sol", "gemini-helium"], time.time() - 50)
            lines = rt.session_notices(self.state, now=time.time())
            self.assertEqual(lines, ["new model offered: gpt-6.3-sol; trial with route.py trial", "new model offered: gemini-helium; trial with route.py trial"])
            self.assertEqual(rt.session_notices(self.state, now=time.time()), [])  # shown once

    def test_first_list_adds_no_notice(self):
        self.write_agy(["gpt-6.2-sol", "gemini-helium"], time.time())
        self.assertEqual(rt.session_notices(self.state, now=time.time()), [])
        self.assertEqual(ol.read_notices(self.state)["new_models"], [])

    def test_reminder_once_per_stale_period_while_job_not_installed(self):
        self.write_agy(["gpt-6.2-sol"], NOW - 8 * 86400)
        with mock.patch.object(rt.schedule_tool, "probe", return_value=(False, "agent-pm-kit-weekly: not installed")) as probe:
            lines = rt.session_notices(self.state, now=NOW)
            self.assertEqual(len(lines), 1)
            self.assertTrue(lines[0].startswith("routing inputs stale (offered list "), lines[0])
            for cmd in ("route.py offer --refresh", "bench_fetch.py refresh", "schedule.mjs install --job weekly"):
                self.assertIn(cmd, lines[0])
            self.assertEqual(rt.session_notices(self.state, now=NOW), [])  # same stale period: silent
            self.write_agy(["gpt-6.2-sol"], NOW - 1 * 86400)  # refreshed: fresh, reminder re-armed
            self.assertEqual(rt.session_notices(self.state, now=NOW), [])
            self.write_agy(["gpt-6.2-sol"], NOW - 8 * 86400)  # stale again: a new period reminds again
            self.assertEqual(len(rt.session_notices(self.state, now=NOW)), 1)
        self.assertEqual(probe.call_count, 3)  # the job is asked only when something is stale

    def test_threshold_is_the_weekly_job_interval(self):
        self.write_agy(["gpt-6.2-sol"], NOW - 6 * 86400)
        with mock.patch.object(rt.schedule_tool, "probe", return_value=(False, "x")) as probe:
            self.assertEqual(rt.session_notices(self.state, now=NOW), [])  # 6 days: fresh
        probe.assert_not_called()

    def test_silent_when_the_job_is_installed(self):
        self.write_agy(["gpt-6.2-sol"], NOW - 30 * 86400)
        self.write_bench("2026-11-01")
        with mock.patch.object(rt.schedule_tool, "probe", return_value=(True, "agent-pm-kit-weekly: Ready")):
            self.assertEqual(rt.session_notices(self.state, now=NOW), [])

    def test_stale_benchmark_download_reminds(self):
        self.write_bench("2027-01-01")  # 14 days before NOW
        with mock.patch.object(rt.schedule_tool, "probe", return_value=(False, "x")):
            lines = rt.session_notices(self.state, now=NOW)
        self.assertEqual(len(lines), 1)
        self.assertIn("benchmark download 2027-01-01", lines[0])

    def test_nothing_without_routing_data(self):
        with mock.patch.object(rt.schedule_tool, "probe") as probe:
            self.assertEqual(rt.session_notices(self.state, now=NOW), [])
        probe.assert_not_called()


S = "claude-haiku-5-5 xhigh claude-code @aaaa00000001"  # s: the first candidate of a chain
T = "claude-opus-5-5 medium claude-code @aaaa00000001"  # t: the escalation


def git_repo(d, name):
    """-> path of a fresh git repo <d>/<name>."""
    p = os.path.join(d, name)
    os.makedirs(p)
    subprocess.run(["git", "init", "-q", p], check=True)
    return p


class FailedFitNote(unittest.TestCase):
    """fit.log of the sample job -> one line, the same from rank (fits_note) and from quota_status and the pace hook (lib/routing/accounts.ts fitNote)."""

    def test_both_sides_say_the_same(self):
        now, url = 1_800_000_000, pathlib.Path(ROOT, "lib", "routing", "accounts.ts").as_uri()
        refresh_s = float(_config.get("delegation-orchestrator", "fit.refresh_h")) * 3600
        for run, written, said in (({"t": now - 60, "rc": 1, "msg": "rc 1; broken"}, now - 160 * 3600, "written 160 h ago (older than fit.refresh_h)"), ({"t": now, "rc": 3, "msg": "rc 3"}, None, "missing (no cost fit)"),
                                   ({"t": now - 60, "rc": 1, "msg": "rc 1"}, now - 30, None), ({"t": now, "rc": 0, "msg": "rc 0"}, now - 3600, None), (None, None, None)):
            with self.subTest(run=run, written=written), tempfile.TemporaryDirectory() as home:
                state = os.path.join(home, ".agent-pm-kit")
                for rel, v in (("cache/quota-sample/fit.log", run), ("routing/fits.json", written and {"written": written})):
                    if v:
                        os.makedirs(os.path.dirname(os.path.join(state, rel)), exist_ok=True)
                        pathlib.Path(state, rel).write_text(json.dumps(v), encoding="utf-8")
                failure, age = rt.fit_failure(state, written), None if written is None else (now - written) / 3600
                py = rt.fits_note(age, age is not None and age * 3600 > refresh_s, failure) if failure else None
                r = subprocess.run([shutil.which("node"), "--input-type=module", "-e", f"import {{ fitNote }} from {json.dumps(url)}; process.stdout.write(JSON.stringify(fitNote({now})));"],
                                   env={**os.environ, "HOME": home, "USERPROFILE": home}, capture_output=True, text=True, encoding="utf-8")
                self.assertEqual(json.loads(r.stdout or "0"), py, r.stderr)
                self.assertEqual(said, py and next((x for x in [said] if x and x in py), py))


class StateNotes(unittest.TestCase):
    """One note per task, deleted when the task ends (route_log.drop_notes), never while it runs or has an open attempt."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = tmp.name
        self.state = os.path.join(self.d, "st")
        repo = git_repo(self.d, "repo")
        self.proj = rl.project_key(repo)
        self.ledger = os.path.join(repo, "docs", ".agent", ".ledger.jsonl")
        os.makedirs(os.path.dirname(self.ledger))

    def note(self, task):
        p = rl._paths.state_note_path(self.proj, task, self.state)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write("x")
        return p

    def ledger_rows(self, *rows):
        with open(self.ledger, "w", encoding="utf-8") as f:
            f.writelines(json.dumps(r) + "\n" for r in rows)

    def dispatched(self, *cands, task="t1"):
        rl.append([rl.dispatch_row(i + 1, task, "bounded", c, project=self.proj, id=f"d{i}") for i, c in enumerate(cands)], self.state)

    def route(self, *args):
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "route.py"), "--state", self.state, *args, "--project", self.proj], capture_output=True, encoding="utf-8", cwd=self.d)

    def test_done_and_abandoned_delete_the_note_fail_keeps_it(self):
        for outcome, args, kept in (("done", (), False), ("abandoned", (), False), ("fail", ("--cause", "model"), True)):
            with self.subTest(outcome):
                self.dispatched(S, task=outcome)
                p, other = self.note(outcome), self.note("other")
                r = self.route("record", outcome, "--outcome", outcome, *args)
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertEqual((os.path.exists(p), os.path.exists(other)), (kept, True))

    def test_landing_deletes_the_note(self):
        self.dispatched(S)
        p = self.note("t1")
        rl.close_landed(self.proj, {"t1"}, state=self.state)
        self.assertFalse(os.path.exists(p))

    def test_open_attempt_keeps_the_note(self):  # a replacement on another candidate dispatched before the first is recorded abandoned
        self.dispatched(S, T)
        p = self.note("t1")
        self.assertEqual(self.route("record", "t1", "--outcome", "abandoned", "--candidate", S).returncode, 0)
        self.assertTrue(os.path.exists(p))
        self.assertEqual(self.route("record", "t1", "--outcome", "done").returncode, 0)
        self.assertFalse(os.path.exists(p))

    def test_running_dispatch_keeps_the_note_until_its_report(self):
        self.dispatched(S)
        p = self.note("t1")
        self.ledger_rows({"t": "dispatch", "id": "d0", "task": "t1"})
        self.assertEqual(self.route("record", "t1", "--outcome", "done").returncode, 0)
        self.assertTrue(os.path.exists(p))
        self.ledger_rows({"t": "dispatch", "id": "d0", "task": "t1"}, {"t": "report", "id": "d0", "status": "completed"})
        rl.main(["--state", self.state, "report", "d0", "--project", self.proj])
        self.assertFalse(os.path.exists(p))

    def test_leftovers_and_remove(self):
        self.dispatched(S, task="open")
        rl.append([rl.outcome_row(5, "failed", S, "fail", cause="brief", project=self.proj)], self.state)
        self.ledger_rows({"t": "dispatch", "id": "r0", "task": "runs"})
        notes = {t: self.note(t) for t in ("open", "failed", "runs", "stray")}
        self.assertEqual(rl.leftover_notes(self.proj, self.state), [("failed", "fail"), ("stray", None)])
        for live in ("open", "runs"):
            r = self.route("note", "--remove", "stray", live)
            self.assertEqual(r.returncode, 2)
            self.assertIn(live, r.stderr)
        self.assertTrue(all(map(os.path.exists, notes.values())))  # refused: nothing deleted
        self.assertEqual(self.route("note", "--remove", "failed", "stray").returncode, 0)
        self.assertEqual([t for t, p in notes.items() if os.path.exists(p)], ["open", "runs"])

    def test_note_prints_one_path_per_project_and_task(self):  # route.py note: <state>/state-notes/<dir key of the project root>/<task>.md; a linked worktree names its main checkout's
        with tempfile.TemporaryDirectory() as d:
            main = git_repo(d, "main")
            subprocess.run(["git", "-C", main, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], check=True)
            wt, state = os.path.join(d, "wt"), os.path.join(d, "st")
            subprocess.run(["git", "-C", main, "worktree", "add", "-q", wt, "-b", "wt"], check=True)
            route = os.path.join(os.path.dirname(rl.__file__), "route.py")

            def note(*args):
                return subprocess.run([sys.executable, route, "--state", state, "note", *args], capture_output=True, encoding="utf-8", cwd=d)

            got = note("w1", "--project", wt)
            self.assertEqual(got.returncode, 0, got.stderr)
            key = re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(rl.project_key(main)))
            self.assertEqual(got.stdout.strip(), os.path.join(state, "state-notes", key, "w1.md").replace(os.sep, "/"))
            self.assertEqual(note("w1", "--project", main).stdout, got.stdout)
            self.assertFalse(os.path.exists(state))  # read-only
            for bad in ("a/b", "..", "two words"):
                r = note(bad, "--project", main)
                self.assertEqual(r.returncode, 2, bad)
                self.assertIn("usable as a file name", r.stderr)


if __name__ == "__main__":
    unittest.main()
