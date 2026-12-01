# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""route_model + route.py: benchmark prior, 2-cell logistic MAP, chain with the task effect, score, tie hysteresis, gates, log observations, CLI on a temp state root.
Expectations are hand-derived (closed forms, or an independent bisection / trapezoid run once, value written here): never by calling the code under test.

Reads: skills/delegation-orchestrator/scripts (route_model, route, route_log); temp directories only
Default: read-only (writes temp files only, never the real state root)
"""
import json, math, os, subprocess, sys, tempfile, unittest

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import numpy as np  # noqa: E402
import route_log as rl  # noqa: E402
import route_model as rm  # noqa: E402

NO_BENCH = {"sources": {}, "rows": [], "kind_proxy": {}}
LN3 = math.log(3)
LOGIT_60 = math.log(0.6 / 0.4)  # 0.405465...


def bench(*sources, quality="fair"):
    """Fixture of the benchmark file schema (route_model.load_bench): sources [(id, weight, [(model, effort, harness, score %)])], all mapped to kind bounded."""
    return {"sources": {sid: {"id": sid, "fetched": "2026-12-01"} for sid, _w, _r in sources},
            "rows": [{"model": m, "effort": e, "harness": h, "source": sid, "score": s} for sid, _w, rows in sources for m, e, h, s in rows],
            "kind_proxy": {"bounded": {"sources": [{"id": sid, "weight": w} for sid, w, _r in sources], "quality": quality}}}


TB = ("tb", 1.0, [("claude-opus-5-5", "max", "claude-code", 60.0), ("claude-haiku-5-5", "max", "claude-code", 40.0)])


def obs(task, kind, cell, y):
    return {"task": task, "kind": kind, "cell": cell, "x": rm.features(None, None), "y": float(y)}


class Prior(unittest.TestCase):
    def test_centred_logit_and_fair_n0(self):
        # scores 60 / 40 -> logits +-0.405465, source mean 0 -> z = +-0.405465; fair -> n0 10
        z, n0, src = rm.prior(bench(TB), "bounded", ("opus", "max", "claude-code"))
        self.assertAlmostEqual(z, LOGIT_60, places=12)
        self.assertEqual((n0, src), (10, "tb"))
        self.assertAlmostEqual(rm.prior(bench(TB), "bounded", ("haiku", "max", "claude-code"))[0], -LOGIT_60, places=12)

    def test_inexact_match_is_poor(self):
        z, n0, src = rm.prior(bench(TB), "bounded", ("opus", "low", "claude-code"))  # effort without a row -> same model's rows, poor (n0 3)
        self.assertAlmostEqual(z, LOGIT_60, places=12)
        self.assertEqual((n0, src), (3, "tb~"))

    def test_unscored_takes_lowest_of_vendor(self):
        self.assertEqual(rm.prior(bench(TB), "bounded", ("sonnet", "max", "claude-code"))[1:], (3, "unscored"))
        self.assertAlmostEqual(rm.prior(bench(TB), "bounded", ("sonnet", "max", "claude-code"))[0], -LOGIT_60, places=12)
        self.assertEqual(rm.prior(bench(TB), "bounded", ("gemini-4-neon", "high", "antigravity")), (0.0, 0, "none"))

    def test_weights_renormalise_over_sources_with_a_row(self):
        # source b scores opus only: its table is {opus: 0} (centred on itself); opus z = (0.5 x 0.405465 + 0.5 x 0) / 1; haiku only in tb -> -0.405465
        b = bench(("tb", 0.5, TB[2]), ("b", 0.5, [("claude-opus-5-5", "max", "claude-code", 90.0)]))
        self.assertAlmostEqual(rm.prior(b, "bounded", ("opus", "max", "claude-code"))[0], LOGIT_60 / 2, places=12)
        self.assertAlmostEqual(rm.prior(b, "bounded", ("haiku", "max", "claude-code"))[0], -LOGIT_60, places=12)

    def test_no_file_or_kind_is_no_prior(self):
        self.assertEqual(rm.prior(NO_BENCH, "bounded", ("opus", "max", "claude-code")), (0.0, 0, "none"))
        self.assertEqual(rm.prior(bench(TB), "design", ("opus", "max", "claude-code")), (0.0, 0, "none"))

    def test_load_merges_local_file(self):
        with tempfile.TemporaryDirectory() as d:
            p1, p2 = os.path.join(d, "a.json"), os.path.join(d, "b.json")
            with open(p1, "w", encoding="utf-8") as f:
                json.dump({"sources": [{"id": "arena"}], "rows": [{"model": "opus", "source": "arena", "score": 1}], "kind_proxy": {"design": {"sources": []}}}, f)
            with open(p2, "w", encoding="utf-8") as f:
                json.dump({"sources": [{"id": "tb"}], "rows": [{"model": "opus", "source": "tb", "score": 2}], "kind_proxy": {"design": {"sources": [{"id": "tb"}]}}}, f)
            b = rm.load_bench([p1, p2, os.path.join(d, "missing.json")])
            self.assertEqual((sorted(b["sources"]), len(b["rows"]), b["kind_proxy"]["design"]), (["arena", "tb"], 2, {"sources": [{"id": "tb"}]}))


class Fit(unittest.TestCase):
    A, B = ("opus", "low", "claude-code"), ("haiku", "max", "claude-code")

    def test_two_cell_logistic_map(self):
        # No prior (n0 0 -> cell sd 2: alpha, gamma loadings sqrt(2) each), sigma_u 0, kind bounded. A 3/4, B 1/4: symmetric -> b = 0, alpha_A = gamma_A,
        # and stationarity sqrt(2)(k - n p) = alpha gives eta_A = 4 (3 - 4 sigma(eta_A)). Bisection (independent, 200 steps): eta_A = 0.8364677624642922.
        data = [obs(f"a{i}", "bounded", self.A, i < 3) for i in range(4)] + [obs(f"b{i}", "bounded", self.B, i < 1) for i in range(4)]
        m = rm.fit(data, [], NO_BENCH, sigma_u=0.0)
        eta = {c: float(m.row(c, "bounded", rm.features(None, None))[0] @ m.mean) for c in (self.A, self.B)}
        self.assertAlmostEqual(eta[self.A], 0.8364677624642922, places=8)
        self.assertAlmostEqual(eta[self.B], -0.8364677624642922, places=8)
        self.assertAlmostEqual(float(m.mean[m.ib["bounded"]]), 0.0, places=10)

    def test_no_data_cell_keeps_prior_variance(self):
        # var(eta) = var(b) + cell variance = 2^2 + 4 / (n0 + 1): n0 0 -> 8; exact tb row, fair n0 10 -> 4 + 4/11, z = +0.405465
        a = ("opus", "max", "claude-code")
        for b, var, z_want in ((NO_BENCH, 8.0, 0.0), (bench(TB), 4 + 4 / 11, LOGIT_60)):
            m = rm.fit([obs("x", "unknown", self.B, 1)], [(a, "bounded")], b)
            r, z = m.row(a, "bounded", rm.features(None, None))
            self.assertAlmostEqual(float(r @ m.cov @ r), var, places=9)
            self.assertAlmostEqual(z, z_want, places=12)

    def test_laplace_with_task_effect(self):
        # One task, one cell, outcomes 1 and 0, sigma_u 1, no prior: L(eta) = E_u[sigma(eta - u)(1 - sigma(eta - u))] is even in eta -> MAP eta 0.
        # eta = x . (b, alpha, gamma), x = (1, sqrt 2, sqrt 2), prior precision diag(1/4, 1, 1) -> x' Lambda^-1 x = 8; Sherman-Morrison: var(eta) = 8 / (1 - 8 h),
        # h = d2 log L / d eta2 at 0 = -0.30198525 (trapezoid on [-12, 12], 40001 points, central difference 1e-3; independent) -> 2.3420013.
        # Without the u-covariance term h would be -0.5 (var 1.6): this pins the Cov_pi(r) part of the Hessian.
        m = rm.fit([obs("t", "bounded", self.A, 1), obs("t", "bounded", self.A, 0)], [], NO_BENCH, sigma_u=1.0)
        r, _z = m.row(self.A, "bounded", rm.features(None, None))
        self.assertAlmostEqual(float(r @ m.mean), 0.0, places=10)
        self.assertAlmostEqual(float(r @ m.cov @ r), 2.3420013, places=5)

    def test_seeds_count(self):
        # SEEDS: 202 haiku-only + 20 escalated Haiku-started tasks = 222 attempts, 202 done, each its own task, all haiku max bounded
        s = rm.seed_obs()
        self.assertEqual((len(s), int(sum(o["y"] for o in s)), len({o["task"] for o in s})), (222, 202, 222))
        self.assertEqual({(o["cell"], o["kind"]) for o in s}, {(("haiku", "max", "claude-code"), "bounded")})


class Chain(unittest.TestCase):
    def test_independent_without_task_effect(self):
        # sigma_u 0: P = 0.5 + 0.5 x 0.75 = 0.875
        p_s, p = rm.chain_p(np.array([0.0]), np.array([LN3]), 0.0)
        self.assertAlmostEqual(float(p_s[0]), 0.5, places=12)
        self.assertAlmostEqual(float(p[0]), 0.875, places=12)

    def test_task_effect_lowers_escalation(self):
        # sigma_u 1, trapezoid on [-10, 10] with 200001 points (independent): P_s 0.5, E[(1 - p_s) p_t] 0.3210312493, P_t alone 0.7140208329 > P(t | s failed) 0.6420624986
        p_s, p = rm.chain_p(np.array([0.0]), np.array([LN3]), 1.0)
        self.assertAlmostEqual(float(p_s[0]), 0.5, places=9)
        self.assertAlmostEqual(float(p[0]), 0.8210312493060719, places=7)
        self.assertAlmostEqual(float(rm.chain_p(np.array([LN3]), None, 1.0)[0][0]), 0.7140208328706884, places=7)

    def test_score(self):
        # chain: 0.875 - 0.1 x 1 - (1 - 0.5) x 0.1 x 4 - 0.1 x 2 x (2 - 0.5) = 0.275; single: 0.5 - 0.1 - 0.2 = 0.2
        self.assertAlmostEqual(rm.chain_score(0.5, 0.875, 1.0, 0.1, 4.0, 0.1, lam_pm=0.1, c_pm=2.0), 0.275, places=12)
        self.assertAlmostEqual(rm.chain_score(0.5, 0.5, 1.0, 0.1, lam_pm=0.1, c_pm=2.0), 0.2, places=12)


class Ties(unittest.TestCase):
    # draws: A always 1 (mean 1); B 0 x6, 2 x4 (mean 0.8, P(A > B) 0.6); C 0 x9, 5 x1 (mean 0.5, P(A > C) 0.9) -> tie set {A, B}
    S = np.array([[1.0] * 10, [0.0] * 6 + [2.0] * 4, [0.0] * 9 + [5.0]])
    MEANS = np.array([1.0, 0.8, 0.5])
    KEYS = [("A",), ("B",), ("C",)]

    def test_incumbent_in_tie_set_kept(self):
        self.assertEqual(rm.choose(self.MEANS, self.S, self.KEYS, ("B",), [5, 2, 0]), (1, True))

    def test_incumbent_outside_tie_set_gives_fewest_n(self):
        self.assertEqual(rm.choose(self.MEANS, self.S, self.KEYS, ("C",), [5, 2, 0]), (1, True))
        self.assertEqual(rm.choose(self.MEANS, self.S, self.KEYS, None, [2, 2, 0]), (0, True))  # equal n -> rank order

    def test_clear_lead_flips(self):
        S = np.array([[1.0] * 10, [0.0] * 8 + [2.0] * 2])  # P(A > B) = 0.8 = TIE_PROB: not a tie
        self.assertEqual(rm.choose(np.array([1.0, 0.4]), S, self.KEYS[:2], ("B",), [5, 0]), (0, False))


class Gates(unittest.TestCase):
    def cand(self, model, harness, budget):
        return rl.candidate({"model": model, "effort": "high", "harness": harness, "budget": budget})

    def test_reasons(self):
        agy = self.cand("gemini-4-neon", "antigravity", "g1")
        self.assertEqual(rm.gate(agy, "unknown"), "forbidden harness=antigravity kind=unknown")
        self.assertIsNone(rm.gate(agy, "bounded"))
        self.assertEqual(rm.gate(agy, "bounded", providers=["claude-code"]), "harness antigravity not offered")
        self.assertEqual(rm.gate(self.cand("opus", "claude-code", "a1"), "bounded", stop=("a1",)), "@a1 Stop")
        self.assertEqual(rm.gate(self.cand("claude-opus-5-5", "claude-code", "a1"), "design", forbid=[{"model": "opus"}]), "forbidden model=opus")

    def test_gated_best_reported_and_next_picked(self):
        # same cell on two budgets: a1 in Stop (price 1 when unconstrained), a2 priced 3 -> best = a1 alone (equal P, lower lambda), gated; pick = a2 alone
        a1, a2 = self.cand("opus", "claude-code", "a1"), self.cand("opus", "claude-code", "a2")
        r = rm.rank("bounded", [a1, a2], [], NO_BENCH, prices={"a2": 3.0}, stop=("a1",), draws=200)
        self.assertEqual((r["best"]["chain"], r["best"]["gate"]), ([a1], "@a1 Stop"))
        self.assertEqual([e["chain"] for e in r["chains"]], [[a2]])
        self.assertEqual((r["pick"], r["tie"], r["gated"]), (0, False, {rl.cand_str(a1): "@a1 Stop"}))


class LogObs(unittest.TestCase):
    def test_closed_results_only(self):
        S = "claude-haiku-5-5 max claude-code @a1"
        T = "claude-opus-5-5 low claude-code @a1"
        rows = [rl.dispatch_row(1, "t1", "bounded", S, chain=[S, T], files=20), rl.outcome_row(2, "t1", S, "fail"),
                rl.dispatch_row(3, "t1", "bounded", T, chain=[S, T], files=20), rl.outcome_row(4, "t1", T, "done"),
                rl.dispatch_row(5, "t2", "unknown", S), rl.outcome_row(6, "t2", S, "abandoned"), rl.dispatch_row(7, "t3", "unknown", S),
                rl.outcome_row(8, "t4", S, "done")]  # t4: no dispatch -> no kind
        got = rm.log_obs(rows)
        self.assertEqual([(o["task"], o["cell"], o["y"], o["x"].tolist()) for o in got],
                         [("t1", ("haiku", "max", "claude-code"), 0.0, [1.0, 0.0]), ("t1", ("opus", "low", "claude-code"), 1.0, [1.0, 0.0])])


class Cli(unittest.TestCase):
    C1, C2 = "claude-opus-5-5 low claude-code @a1", "claude-haiku-5-5 max claude-code @a1"

    def run_cli(self, state, *args):
        return subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "route.py"), "--state", state, *args], capture_output=True, text=True, encoding="utf-8", timeout=300)

    def test_rank_pick_record_audit(self):
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2, "--json")
            self.assertEqual(r.returncode, 0, r.stderr)
            rep = json.loads(r.stdout)
            self.assertEqual((rep["outcomes"], len(rep["chains"]), rep["bench_age_days"]), (222, 4, None))  # seeds only; 2 singles + 2 chains; no file
            self.assertFalse(os.path.exists(rl.log_path(d)))  # rank writes nothing
            r = self.run_cli(d, "pick", "bounded", "--task", "cli-t", "--files", "3", "--cand", self.C1, "--cand", self.C2)
            self.assertEqual(r.returncode, 0, r.stderr)
            rows, bad = rl.read_rows(d)
            self.assertEqual((len(rows), bad, rows[0]["type"], rows[0]["rank"] is not None, rows[0]["best"] is not None), (1, 0, "dispatch", True, True))
            r = self.run_cli(d, "record", "cli-t", "--outcome", "done")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(rl.open_attempts(rl.read_rows(d)[0]), [])
            r = self.run_cli(d, "audit")
            self.assertEqual((r.returncode, r.stdout.strip()), (0, "no open attempts"))

    def test_bad_price_refused(self):
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--price", "a1")
            self.assertEqual(r.returncode, 2)


if __name__ == "__main__":
    unittest.main()
