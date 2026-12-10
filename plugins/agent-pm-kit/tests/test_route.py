"""Tests for route_pick.py (D3 + A1 pure functions) and route.py CLI.

Expected numbers are hand-computed in comments, never derived by calling the code under test.
Every closing reason has a test that makes it fire.
Default: read-only (temp directories only)
"""
import contextlib
import io
import json
import math
import os
import subprocess
import sys
import tempfile
import time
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
        # z == zf -> p0 = 0.9; with pass=7, fail=0 -> P = (3*0.9 + 7) / (3 + 7) = 9.7 / 10 = 0.97
        # with pass=0, fail=1 -> P = (3*0.9 + 0) / (3 + 1) = 2.7 / 4 = 0.675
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
            project = os.path.join(home, "repo")
            os.makedirs(project)
            self.assertEqual(subprocess.run(["git", "init", "-q", project]).returncode, 0)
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
                       "pick": None, "accounts": [], "not_trusted": []},
               "now": 1000.0, "bad": 0, "fits_age_h": 1.0, "fits_stale": False, "bench_local": True, "offer_missing": [], "bench_stale": []}
        with tempfile.TemporaryDirectory() as state:
            with mock.patch.object(rt, "run_rank", return_value=run), mock.patch.object(rl, "caller_project", return_value="C:/repo"):
                rt.main(["--state", state, "rank", "bounded"])
            self.assertEqual(rl.read_rows(state), ([{"v": 1, "type": "pick", "t": 1000.0, "kind": "bounded", "project": "C:/repo", "pick": None, "P": None, "room": None}], 0))

    def test_rank_append_failure_keeps_the_pick_line(self):
        cell = ("gpt-6.2-sol", "max", "codex")
        pick = {"cell": cell, "P": 0.9, "pass_weight": 3.0, "fail_weight": 0.0, "room": 1.25, "left_pct": 80.0, "time_left_pct": 70.0,
                "c5_p80": None, "used5": 0.0, "run5": 0.0, "c7": 0.5, "band7": None, "budget": "codex"}
        run = {"res": {"kind": "bounded", "bar": 0.85, "fallback_used": False, "fallback": ("opus", "medium", "claude-code"),
                       "pick": pick, "accounts": [], "not_trusted": []},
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
            env = {**os.environ, "HOME": home, "USERPROFILE": home}
            r = subprocess.run([sys.executable, "-I", ROUTE, "--state", state, "rank", "bounded"], env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("PICK", r.stdout)
            self.assertIn("quota_fit.py --write-fits", r.stdout)  # no fits.json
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
        res = rp.pick("design", cfg, own, _bench(), _fits(), [_acct("a1")], {}, NOW)
        self.assertFalse(res["fallback_used"])
        self.assertEqual(res["pick"]["cell"], ("opus", "medium", "claude-code"))

    def test_v1_1_untried_effort_above_a_passing_tried_one_stays_closed(self):
        # bounded: haiku high 34/34 -> P = (2.7 + 34) / 37 = 0.9919 passes; haiku xhigh untried above it: closed.
        cfg = _cfg()
        own = {(("haiku", "high", "claude-code"), "bounded"): (34, 0)}
        cells, _ = rp.open_cells("bounded", cfg, own, _bench_xhigh())
        self.assertEqual({c for c in cells if c[0] == "haiku"}, {("haiku", "high", "claude-code")})

    def test_v1_1_next_effort_up_opens_when_no_tried_effort_passes(self):
        # haiku high 0/5 -> P = 2.7 / 8 = 0.3375 < bar: the next effort up (xhigh, P = 0.9) opens.
        cfg = _cfg()
        own = {(("haiku", "high", "claude-code"), "bounded"): (0, 5)}
        cells, _ = rp.open_cells("bounded", cfg, own, _bench_xhigh())
        self.assertIn(("haiku", "xhigh", "claude-code"), cells)

    def test_v1_2_no_fits_no_benchmark_fallback_runs_uncosted(self):
        # no fits.json, no benchmarks: every open cell is unfitted; the fallback opus medium runs uncosted.
        # a1: used7 20, 84 h left = 50 % of the week -> room = (100 - 20 - 0) / 50 = 1.6 (no cost7 term).
        cfg = _cfg()
        res = rp.pick("bounded", cfg, {}, rp.NO_BENCH, rp.fits_view(None), [_acct("a1")], {}, NOW)
        self.assertTrue(res["fallback_used"])
        self.assertEqual(res["pick"]["cell"], ("opus", "medium", "claude-code"))
        self.assertAlmostEqual(res["pick"]["room"], 1.6, places=4)
        self.assertIsNone(res["pick"]["c7"])

    def test_v1_6_climb_n_zero_with_no_results_does_not_divide_by_zero(self):
        cfg = _cfg(**{"route.climb_n": 0})
        cells, _ = rp.open_cells("bounded", cfg, {}, _bench())
        self.assertFalse(any(c[0] == "gemini-4-neon" for c in cells))

    def test_v1_6_ladder_accepts_design_and_plan_on_a_rung_with_no_special_case(self):
        # A1 point 2: no refusal in route_pick; a person may put design / plan on a rung. The migration drops them (test_migrate).
        self.assertEqual(rp.ladder_of("design plan / mechanical bounded"), [["design", "plan"], ["mechanical", "bounded"]])
        # design on rung 0 with no own results: opus low (z = zf = 1.0 -> P = sig(ln 9) = 0.9 >= 0.85) is the lowest untried passing effort
        cfg = _cfg(**{"route.ladder": "design plan / mechanical bounded"})
        cells, _ = rp.open_cells("design", cfg, {}, _bench())
        self.assertIn(("opus", "low", "claude-code"), cells)
        # off the ladder (default ladder): the same kind with no results opens nothing
        cells_off, _ = rp.open_cells("design", _cfg(), {}, _bench())
        self.assertEqual(cells_off, {})

    def test_v1_6_fallback_model_off_hands_over_to_the_accounts_strongest_trusted_model(self):
        # opus off: the fallback for bounded (opus medium) goes to the first trusted claude-code model in route.trust order: sonnet, cap max.
        # sonnet max has no benchmark cost -> uncosted; P = 0.9 (its prior equals the reference cell's); a1 room = 1.6.
        cfg = _cfg(**{"route.trust": {**_cfg()["route.trust"], "opus": "off"}})
        res = rp.pick("bounded", cfg, {}, _bench(), _fits(), [_acct("a1")], {}, NOW)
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
    """Benchmark prior (ported from the 0.1.23 route_model tests). Expected values hand-derived: logits of 60 / 40 %, n0 by quality."""

    def test_centred_logit_and_fair_n0(self):
        # scores 60 / 40 -> logits +-0.405465 around the anchor midpoint -> z = +-0.405465; fair -> n0 10
        z, n0, src = rp.prior(_bview(TB), "bounded", ("opus", "max", "claude-code"))
        self.assertAlmostEqual(z, LOGIT_60, places=12)
        self.assertEqual((n0, src), (10, "tb"))
        self.assertAlmostEqual(rp.prior(_bview(TB), "bounded", ("haiku", "max", "claude-code"))[0], -LOGIT_60, places=12)

    def test_inexact_match_is_poor(self):
        # effort without a row -> same model's rows, poor (n0 3), label marked '~'
        z, n0, src = rp.prior(_bview(TB), "bounded", ("opus", "low", "claude-code"))
        self.assertAlmostEqual(z, LOGIT_60, places=12)
        self.assertEqual((n0, src), (3, "tb~"))

    def test_unscored_takes_lowest_of_vendor(self):
        self.assertEqual(rp.prior(_bview(TB), "bounded", ("sonnet", "max", "claude-code"))[1:], (3, "unscored"))
        self.assertAlmostEqual(rp.prior(_bview(TB), "bounded", ("sonnet", "max", "claude-code"))[0], -LOGIT_60, places=12)
        self.assertEqual(rp.prior(_bview(TB), "bounded", ("gemini-4-neon", "high", "antigravity")), (0.0, 0, "none"))

    def test_weights_renormalise_over_sources_with_a_row(self):
        # source b scores opus only: its table is {opus: 0} (centred on itself); opus z = (0.5 x 0.405465 + 0.5 x 0) / 1; haiku only in tb
        b = _bview(("tb", 0.5, TB[2]), ("b", 0.5, [("claude-opus-5-5", "max", "claude-code", 90.0)]))
        self.assertAlmostEqual(rp.prior(b, "bounded", ("opus", "max", "claude-code"))[0], LOGIT_60 / 2, places=12)
        self.assertAlmostEqual(rp.prior(b, "bounded", ("haiku", "max", "claude-code"))[0], -LOGIT_60, places=12)

    def test_no_file_or_kind_is_no_prior(self):
        self.assertEqual(rp.prior(rp.NO_BENCH, "bounded", ("opus", "max", "claude-code")), (0.0, 0, "none"))
        self.assertEqual(rp.prior(_bview(TB), "design", ("opus", "max", "claude-code")), (0.0, 0, "none"))

    def test_fallback_only_for_a_model_without_board_row(self):
        # board tb: opus 60 / haiku 40 (midpoint 0). Fallback f (percent): opus 50, haiku 50, sonnet 80 -> sonnet logit(0.8) = ln 4.
        # opus has a board row -> board value, never mixed; sonnet only in f -> ln 4, poor, label fallback:f
        b = _bview(TB, fallback=[("f", 1.0, [("claude-opus-5-5", "max", "claude-code", 50.0), ("claude-haiku-5-5", "max", "claude-code", 50.0),
                                             ("claude-sonnet-5-5", "max", "claude-code", 80.0)])])
        self.assertAlmostEqual(rp.prior(b, "bounded", ("opus", "max", "claude-code"))[0], LOGIT_60, places=12)
        z, n0, src = rp.prior(b, "bounded", ("sonnet", "max", "claude-code"))
        self.assertAlmostEqual(z, math.log(4), places=12)
        self.assertEqual((n0, src), (3, "fallback:f"))

    def test_harness_any_row_is_exact(self):
        b = _bview(("tb", 1.0, [("claude-opus-5-5", "max", "any", 60.0), ("claude-haiku-5-5", "max", "any", 40.0)]))
        self.assertEqual(rp.prior(b, "bounded", ("opus", "max", "codex"))[1:], (10, "tb"))

    def test_no_download_no_prior_on_any_kind(self):
        # no download: the shipped file has no rows, so no kind's board source holds data: rank runs on own outcomes only
        with tempfile.TemporaryDirectory() as d:
            v = rp.bench_view(bl.load(state=d)[0])
        self.assertEqual({k for k in bl.KINDS if rp.no_prior(v, k)}, set(bl.KINDS))
        self.assertEqual(rp.prior(v, "design", ("opus", "high", "claude-code")), (0.0, 0, "none"))

    def test_download_design_prior_on_one_scale(self):
        # steering anchors (fixture download): opus high 0.1427, haiku high 0.0097 -> opus sits at +logit_gap / 2 = +0.47 (anchor midpoint 0)
        rows = [{"model": m, "effort": "high", "harness": "any", "source": "arena-agent-steering", "source_name": "fixture", "score": s, "ci": None, "licence": "CC-BY-4.0"}
                for m, s in (("claude-opus-5-5", 0.1427), ("claude-haiku-5-5", 0.0097))]
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.dirname(bl.local_path(d)))
            with open(bl.local_path(d), "w", encoding="utf-8") as f:
                json.dump({"v": 1, "sources": [dict(s, fetched="2026-12-02", source_date="2026-11-22") for s in bl.read_doc(bl.SHIPPED)["sources"]], "rows": rows}, f)
            v = rp.bench_view(bl.load(state=d)[0])
        z, n0, src = rp.prior(v, "design", ("opus", "high", "claude-code"))
        self.assertAlmostEqual(z, 0.47, places=12)
        self.assertEqual((n0, src), (3, "arena-agent-steering"))
        self.assertAlmostEqual(rp.prior(v, "design", ("haiku", "high", "claude-code"))[0], -0.47, places=9)


class TestOwnUsdAndLogObs(unittest.TestCase):
    FITS = {"tasks": {
        "t1": [{"kind": "bounded", "usd": {"opus": 2.0}}],
        "t2": [{"kind": "bounded", "usd": {"opus": 4.0}}],
        "t3": [{"kind": "bounded", "usd": {"opus": 3.0}}],
        "t4": [{"kind": "research", "usd": {"opus": 9.0}}],
    }}

    def test_own_median_needs_three_distinct_done_tasks(self):
        three = [(t, "bounded", ("opus", "high", "claude-code")) for t in ("t1", "t2", "t3")]
        # median(2, 4, 3) = 3.0 $
        self.assertEqual(rp.own_usd(three, self.FITS), {("opus", "high", "bounded"): 3.0})
        # 2 distinct tasks: below OWN_MIN_N -> no own cost (the benchmark prior takes over)
        self.assertEqual(rp.own_usd(three[:2], self.FITS), {})
        # the same task twice is one task
        self.assertEqual(rp.own_usd(three[:2] + [three[0]], self.FITS), {})

    def test_kind_is_part_of_the_join(self):
        # t4 is a research row: a bounded dispatch of t4 has no usd row -> no own cost
        self.assertEqual(rp.own_usd([("t4", "bounded", ("opus", "high", "claude-code"))] * 3, self.FITS), {})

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
        cells, _ = rp.open_cells("bounded", cfg, counts, _bench())
        self.assertIn(rp.cell_of(candidate), cells)


class TestRunningAndAccounts(unittest.TestCase):
    """build_running, running_cost, build_accounts, read_usage_tail (new in S2 round 2; no earlier test). Numbers hand-computed."""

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
        # own $ 2.0 for opus high bounded: pct5h = 2.0 x w5 2.0 = 4.0, pct7d = 2.0 x w7 0.2 = 0.4; spread 1.5 (fits)
        own = {("opus", "high", "bounded"): 2.0}
        fits = {"plans": {"max5x": {"opus": {"w5": 2.0, "w7": 0.2}}}, "tasks": {}, "ratio": 2.0, "spread": 1.5}
        # no readings: no rise -> run7 = 0.8, run5 = (4.0 + 4.0) x 1.5 = 12.0
        out = rt.build_running(rows, accounts, {}, rp.NO_BENCH, fits, own, now)
        self.assertAlmostEqual(out["a1"][0], 0.8, places=9)
        self.assertAlmostEqual(out["a1"][1], 12.0, places=9)
        # 7d meter rose 0.5 in the same window since t1: run7 = 0.8 - 0.5 = 0.3; the 5 h meter has no readings
        tail = {"claude": {"a1": {"7d": [(now - 700, 10.0, now + 3 * 86400, None), (now - 10, 10.5, now + 3 * 86400, None)], "5h": []}}}
        self.assertAlmostEqual(rt.build_running(rows, accounts, tail, rp.NO_BENCH, fits, own, now)["a1"][0], 0.3, places=9)
        # a new window (reset moved by > 600 s): the rise is the new meter value: 0.8 - 0.1 = 0.7
        tail_new = {"claude": {"a1": {"7d": [(now - 700, 10.0, now + 3 * 86400, None), (now - 10, 0.1, now + 9 * 86400, None)], "5h": []}}}
        self.assertAlmostEqual(rt.build_running(rows, accounts, tail_new, rp.NO_BENCH, fits, own, now)["a1"][0], 0.7, places=9)
        # no open dispatch on the account -> no entry
        self.assertEqual(rt.build_running([], accounts, {}, rp.NO_BENCH, fits, own, now), {})

    def test_build_accounts_reads_latest_reading_age_and_staleness(self):
        now = NOW
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as fh:
                json.dump({"accounts": {"a1": {"plan": "max5x", "policy": "pace"}}}, fh)
            tail = {
                "claude": {
                    "a1": {"7d": [(now - 900, 15.0, now + 86400, None), (now - 60, 20.0, now + 3 * 86400, 30.0)], "5h": [(now - 60, 5.0, now + 3600)]},
                    "old": {"7d": [(now - 3600, 50.0, now + 86400, None)], "5h": []},  # 60 min old: stale (> 5 min)
                    "none": {"7d": [], "5h": [(now - 60, 1.0, now + 3600)]},          # no 7d reading: not an account
                },
            }
            accts = {a["acct"]: a for a in rt.build_accounts(tail, now, d)}
        self.assertEqual(set(accts), {"a1", "old"})
        a1 = accts["a1"]
        # latest reading wins: used7 20 (not 15); the 5 h reading 5; age 1 min
        self.assertEqual((a1["harness"], a1["platform"], a1["plan"], a1["policy"]), ("claude-code", "claude", "max5x", "pace"))
        self.assertEqual((a1["used7"], a1["scoped7"], a1["used5"], a1["age_min"], a1["stale"]), (20.0, 30.0, 5.0, 1.0, False))
        self.assertIsNone(a1["reset_at"])
        self.assertTrue(accts["old"]["stale"])
        self.assertIsNone(accts["old"]["used5"])

    def test_read_usage_tail_splits_claude_and_window_platform_rows(self):
        lines = [
            {"t": 100, "acct": "a1", "used7": 10, "reset": 500, "used5": 5, "reset5": 200, "scoped": {"Fable": 30}},
            {"t": 160, "acct": "a1", "used7": 11, "reset": 500},                       # no 5 h reading, no scoped
            {"t": 170, "platform": "antigravity", "group": "neon", "window": "weekly", "used_pct": 40, "reset_t": 900},
            {"t": 180, "platform": "antigravity", "group": "neon", "window": "5h", "used_pct": 7, "reset_t": 250},
            {"t": 190, "platform": "antigravity", "group": "neon", "window": "weekly", "used_pct": None},   # no reading: skipped
        ]
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "usage-log.jsonl")
            with open(path, "w", encoding="utf-8", newline="\n") as fh:
                fh.write("not json\n" + "".join(json.dumps(x) + "\n" for x in lines))
            out = rt.read_usage_tail(NOW, d)
            self.assertEqual(out["claude"]["a1"]["7d"], [(100.0, 10.0, 500, 30.0), (160.0, 11.0, 500, None)])
            self.assertEqual(out["claude"]["a1"]["5h"], [(100.0, 5.0, 200)])
            self.assertEqual(out["antigravity"]["neon"]["7d"], [(170.0, 40.0, 900, None)])
            self.assertEqual(out["antigravity"]["neon"]["5h"], [(180.0, 7.0, 250)])
            # tail_bytes smaller than the file: the partial first line is skipped, only the last line is read
            with open(path, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(json.dumps(lines[0]) + "\n" + json.dumps(lines[1]) + "\n")
            last = json.dumps(lines[1]) + "\n"
            out2 = rt.read_usage_tail(NOW, d, tail_bytes=len(last.encode()) + 5)
            self.assertEqual(out2["claude"]["a1"]["7d"], [(160.0, 11.0, 500, None)])
            self.assertEqual(out2["claude"]["a1"]["5h"], [])


class Family(unittest.TestCase):
    """quota_parse.family: PRICE families by default; offered=True also the GPT tier and Gemini codename tokens (route.offer only). Expectations written by hand."""

    def test_price_families_and_default_unchanged(self):
        self.assertEqual([qp.family(m) for m in ("claude-opus-5-5", "opus-5-5", "claude-fable-5-2", "claude-haiku-5-5")], ["opus", "opus", "fable", "haiku"])
        self.assertIsNone(qp.family("gpt-6.2-sol"))  # no offered family by default: prices, model keys and logs stay PRICE-only
        self.assertIsNone(qp.family("claude-mythos-5-2", offered=True))  # mythos has no family yet

    def test_offered_tokens_match_whole_dash_dot_tokens(self):
        ids = ("gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6.2-astra", "gemini-4-neon", "gemini-pro-orchestrator-argon", "gemini-3.8-flash", "solar-7")
        self.assertEqual([qp.family(m, offered=True) for m in ids], ["sol", "terra", "luna", "astra", "neon", "argon", None, None])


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
            # claude never listed; the unversioned orchestrator ranks below 4 and 3.8; the hidden gpt-9-sol is not offered
            self.assertEqual(offer, {"astra": ["gpt-6.2-astra", "gpt-6-astra"], "sol": ["gpt-6.1-sol"], "neon": ["gemini-4-neon", "gemini-3.8-neon", "gemini-pro-orchestrator-neon"]})
            self.assertEqual(missing, [])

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


class TestRecordAudit(unittest.TestCase):
    """route.py record / audit end to end on a temp state root; HOME is the temp dir too (never the real state)."""
    C1 = "claude-opus-5-5 high claude-code @a1"

    def run_route(self, home, state, *args, cwd=None):
        env = {**os.environ, "HOME": home, "USERPROFILE": home}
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
            "bar": 0.85, "kind": "bounded", "fallback_used": False, "accounts": [], "not_trusted": [], "bad_rows": 0,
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


if __name__ == "__main__":
    unittest.main()
