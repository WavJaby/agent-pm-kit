# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""route_model + route.py: benchmark prior, 2-cell logistic MAP, chain with the task effect, score, tie hysteresis, gates, log observations, CLI on a temp state root.
Expectations are hand-derived (closed forms, or an independent bisection / trapezoid run once, value written here): never by calling the code under test.

Reads: skills/delegation-orchestrator/scripts (route_model, route, route_log); temp directories only
Default: read-only (writes temp files only, never the real state root)
"""
import datetime, json, math, os, subprocess, sys, tempfile, types, unittest
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import numpy as np  # noqa: E402
import bench_lib as bl  # noqa: E402
import offer_lib as ol  # noqa: E402
import quota_status as qs  # noqa: E402
import route as rt  # noqa: E402
import route_log as rl  # noqa: E402
import route_model as rm  # noqa: E402

NO_BENCH = rm.NO_BENCH
LN3 = math.log(3)
LOGIT_60 = math.log(0.6 / 0.4)  # 0.405465...


ANCHOR = {"high": "claude-opus-5-5", "low": "claude-haiku-5-5", "logit_gap": 1.0, "basis": "test"}


def doc(*sources, quality="fair", fallback=(), scale="percent"):
    """bench_lib file fixture: sources [(id, weight, [(model, effort, harness, score)])] -> kind bounded's board; fallback the same shape -> its fallback list."""
    allsrc = list(sources) + list(fallback)
    return {"v": 1, "anchor": ANCHOR, "unscored": {},
            "sources": [{"id": sid, "fetched": "2026-12-01", "scale": {"type": scale}} for sid, _w, _r in allsrc],
            "rows": [{"model": m, "effort": e, "harness": h, "source": sid, "score": s} for sid, _w, rows in allsrc for m, e, h, s in rows],
            "kind_proxy": {"bounded": {"sources": [{"id": sid, "weight": w} for sid, w, _r in sources], "fallback": [{"id": sid, "weight": w} for sid, w, _r in fallback],
                                       "quality": quality}}}


def bench(*sources, **kw):
    return rm.bench_view(doc(*sources, **kw))


TB = ("tb", 1.0, [("claude-opus-5-5", "max", "claude-code", 60.0), ("claude-haiku-5-5", "max", "claude-code", 40.0)])


def obs(task, kind, cell, y):
    return {"task": task, "kind": kind, "cell": cell, "y": float(y)}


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

    def test_fallback_only_for_a_model_without_board_row(self):
        # board tb: opus 60 / haiku 40 (anchors, midpoint 0). Fallback f (percent): opus 50, haiku 50, sonnet 80 -> anchor midpoint logit 0; sonnet logit(0.8) = ln 4.
        # opus has a board row -> board value, never mixed; sonnet only in f -> ln 4, poor, label fallback:f
        b = bench(TB, fallback=[("f", 1.0, [("claude-opus-5-5", "max", "claude-code", 50.0), ("claude-haiku-5-5", "max", "claude-code", 50.0),
                                             ("claude-sonnet-5-5", "max", "claude-code", 80.0)])])
        self.assertAlmostEqual(rm.prior(b, "bounded", ("opus", "max", "claude-code"))[0], LOGIT_60, places=12)
        z, n0, src = rm.prior(b, "bounded", ("sonnet", "max", "claude-code"))
        self.assertAlmostEqual(z, math.log(4), places=12)
        self.assertEqual((n0, src), (3, "fallback:f"))

    def test_harness_any_row_is_exact(self):
        b = bench(("tb", 1.0, [("claude-opus-5-5", "max", "any", 60.0), ("claude-haiku-5-5", "max", "any", 40.0)]))
        self.assertEqual(rm.prior(b, "bounded", ("opus", "max", "codex"))[1:], (10, "tb"))

    def test_no_download_no_prior_on_any_kind(self):
        # no download: the shipped file has no rows, so no kind's board source holds data: rank runs on own outcomes + seeds
        with tempfile.TemporaryDirectory() as d:
            v = rm.bench_view(bl.load(state=d)[0])
        self.assertEqual({k for k in bl.KINDS if rm.no_prior(v, k)}, set(bl.KINDS))
        self.assertEqual(rm.prior(v, "design", ("opus", "high", "claude-code")), (0.0, 0, "none"))

    def test_download_design_prior_on_one_scale(self):
        # steering anchors (fixture download): opus high 0.1427, haiku high 0.0097 -> opus sits at +logit_gap / 2 = +0.47 (anchor midpoint 0)
        rows = [{"model": m, "effort": "high", "harness": "any", "source": "arena-agent-steering", "source_name": "fixture", "score": s, "ci": None, "licence": "CC-BY-4.0"}
                for m, s in (("claude-opus-5-5", 0.1427), ("claude-haiku-5-5", 0.0097))]
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.dirname(bl.local_path(d)))
            with open(bl.local_path(d), "w", encoding="utf-8") as f:
                json.dump({"v": 1, "sources": [dict(s, fetched="2026-12-02", source_date="2026-11-22") for s in bl.read_doc(bl.SHIPPED)["sources"]], "rows": rows}, f)
            v = rm.bench_view(bl.load(state=d)[0])
        z, n0, src = rm.prior(v, "design", ("opus", "high", "claude-code"))
        self.assertAlmostEqual(z, 0.47, places=12)
        self.assertEqual((n0, src), (3, "arena-agent-steering"))
        self.assertAlmostEqual(rm.prior(v, "design", ("haiku", "high", "claude-code"))[0], -0.47, places=9)


class Fit(unittest.TestCase):
    A, B = ("opus", "low", "claude-code"), ("haiku", "max", "claude-code")

    def test_two_cell_logistic_map(self):
        # No prior (n0 0 -> cell sd 2: alpha, gamma loadings sqrt(2) each), sigma_u 0, kind bounded. A 3/4, B 1/4: symmetric -> b = 0, alpha_A = gamma_A,
        # and stationarity sqrt(2)(k - n p) = alpha gives eta_A = 4 (3 - 4 sigma(eta_A)). Bisection (independent, 200 steps): eta_A = 0.8364677624642922.
        data = [obs(f"a{i}", "bounded", self.A, i < 3) for i in range(4)] + [obs(f"b{i}", "bounded", self.B, i < 1) for i in range(4)]
        m = rm.fit(data, [], NO_BENCH, sigma_u=0.0)
        eta = {c: float(m.row(c, "bounded")[0] @ m.mean) for c in (self.A, self.B)}
        self.assertAlmostEqual(eta[self.A], 0.8364677624642922, places=8)
        self.assertAlmostEqual(eta[self.B], -0.8364677624642922, places=8)
        self.assertAlmostEqual(float(m.mean[m.ib["bounded"]]), 0.0, places=10)

    def test_no_data_cell_keeps_prior_variance(self):
        # var(eta) = var(b) + cell variance = 2^2 + 4 / (n0 + 1): n0 0 -> 8; exact tb row, fair n0 10 -> 4 + 4/11, z = +0.405465
        a = ("opus", "max", "claude-code")
        for b, var, z_want in ((NO_BENCH, 8.0, 0.0), (bench(TB), 4 + 4 / 11, LOGIT_60)):
            m = rm.fit([obs("x", "unknown", self.B, 1)], [(a, "bounded")], b)
            r, z = m.row(a, "bounded")
            self.assertAlmostEqual(float(r @ m.cov @ r), var, places=9)
            self.assertAlmostEqual(z, z_want, places=12)

    def test_laplace_with_task_effect(self):
        # One task, one cell, outcomes 1 and 0, sigma_u 1, no prior: L(eta) = E_u[sigma(eta - u)(1 - sigma(eta - u))] is even in eta -> MAP eta 0.
        # eta = x . (b, alpha, gamma), x = (1, sqrt 2, sqrt 2), prior precision diag(1/4, 1, 1) -> x' Lambda^-1 x = 8; Sherman-Morrison: var(eta) = 8 / (1 - 8 h),
        # h = d2 log L / d eta2 at 0 = -0.30198525 (trapezoid on [-12, 12], 40001 points, central difference 1e-3; independent) -> 2.3420013.
        # Without the u-covariance term h would be -0.5 (var 1.6): this pins the Cov_pi(r) part of the Hessian.
        m = rm.fit([obs("t", "bounded", self.A, 1), obs("t", "bounded", self.A, 0)], [], NO_BENCH, sigma_u=1.0)
        r, _z = m.row(self.A, "bounded")
        self.assertAlmostEqual(float(r @ m.mean), 0.0, places=10)
        self.assertAlmostEqual(float(r @ m.cov @ r), 2.3420013, places=5)

    def test_seeds_count(self):
        # SEEDS: 202 haiku-only + 20 escalated Haiku-started tasks = 222 attempts, 202 done, each its own task, all haiku max bounded
        s = rm.seed_obs()
        self.assertEqual((len(s), int(sum(o["y"] for o in s)), len({o["task"] for o in s})), (222, 202, 222))
        self.assertEqual({(o["cell"], o["kind"]) for o in s}, {(("haiku", "max", "claude-code"), "bounded")})


    def test_seed_weight(self):
        # route.seed_weight_n 10 over 222 attempts -> each weighs 10/222; total pseudo-count 10
        s = rm.seed_obs(10)
        self.assertEqual({o["w"] for o in s}, {10 / 222})
        self.assertAlmostEqual(sum(o["w"] for o in s), 10.0, places=9)
        self.assertEqual({o["w"] for o in rm.seed_obs()}, {1.0})

    def test_weighted_fit_equals_scaled_counts(self):
        # A 15/20 and B 5/20 at weight 0.2 = 3/4 and 1/4 at weight 1 -> the same stationarity as test_two_cell_logistic_map: eta_A = 0.8364677624642922
        data = [dict(obs(f"a{i}", "bounded", self.A, i < 15), w=0.2) for i in range(20)] + [dict(obs(f"b{i}", "bounded", self.B, i < 5), w=0.2) for i in range(20)]
        m = rm.fit(data, [], NO_BENCH, sigma_u=0.0)
        self.assertAlmostEqual(float(m.row(self.A, "bounded")[0] @ m.mean), 0.8364677624642922, places=8)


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
    P80 = [(0.4, 0.6)] * 3  # all P intervals overlap
    ALL = [True] * 3

    def test_incumbent_in_tie_set_kept(self):
        self.assertEqual(rm.choose(self.MEANS, self.S, self.P80, self.KEYS, ("B",), [5, 2, 0], self.ALL), (1, True))

    def test_incumbent_outside_tie_set_gives_fewest_n(self):
        self.assertEqual(rm.choose(self.MEANS, self.S, self.P80, self.KEYS, ("C",), [5, 2, 0], self.ALL), (1, True))
        self.assertEqual(rm.choose(self.MEANS, self.S, self.P80, self.KEYS, None, [2, 2, 0], self.ALL), (0, True))  # equal n -> rank order

    def test_clear_lead_flips(self):
        S = np.array([[1.0] * 10, [0.0] * 8 + [2.0] * 2])  # P(A > B) = 0.8 = TIE_PROB: not a tie
        self.assertEqual(rm.choose(np.array([1.0, 0.4]), S, self.P80[:2], self.KEYS[:2], ("B",), [5, 0], self.ALL[:2]), (0, False))

    def test_explore_only_where_p_overlaps(self):
        # B tied by score but its P interval (0.7-0.9) misses A's (0.4-0.6): fewest-n exploration keeps A despite B's n 0
        self.assertEqual(rm.choose(self.MEANS, self.S, [(0.4, 0.6), (0.7, 0.9), (0.4, 0.6)], self.KEYS, None, [5, 0, 0], self.ALL), (0, True))

    def test_unscored_never_chosen(self):
        # A unscored: leader = B (top scored); C outside B's tie set? P(B > C): B {0 x6, 2 x4} vs C {0 x9, 5}: B > C at draws 7..9 = 3 of 10 -> 0.3 < 0.8 -> tied; C n 0 -> C
        self.assertEqual(rm.choose(self.MEANS, self.S, self.P80, self.KEYS, None, [0, 2, 0], [False, True, True]), (2, True))
        self.assertEqual(rm.choose(self.MEANS, self.S, self.P80, self.KEYS, ("A",), [0, 2, 0], [False, True, False]), (1, False))  # unscored incumbent ignored
        self.assertEqual(rm.choose(self.MEANS, self.S, self.P80, self.KEYS, None, [0, 0, 0], [False] * 3), (None, False))


class Unscored(unittest.TestCase):
    """R4 bounded shape: no benchmark prior for bounded, seeds on haiku max only -> opus / gpt chains unscored, BEST = haiku max (the only scored cell)."""
    H = rl.candidate("claude-haiku-5-5 max claude-code @a1")
    O = rl.candidate("claude-opus-5-5 medium claude-code @a1")
    G = rl.candidate("gpt-6.1-sol medium codex @codex")

    def test_rule(self):
        self.assertEqual([rm.scored(src, n) for src, n in (("none", 0), ("unscored", 0), ("none", 0.5), ("tb", 0), ("fallback:f", 0), ("tb~", 0))],
                         [False, False, True, True, True, True])

    def test_bounded_without_prior(self):
        r = rm.rank("bounded", [self.H, self.O, self.G], rm.seed_obs(10), NO_BENCH, draws=400)
        flags = {e["key"]: e["scored"] for e in r["chains"]}
        h, o, g = (rl.cand_str(c) for c in (self.H, self.O, self.G))
        self.assertEqual({k for k, v in flags.items() if v}, {(h,)})  # chains count scored only if both links are
        self.assertEqual((r["chains"][r["pick"]]["key"], r["best"]["chain"]), ((h,), [self.H]))
        self.assertIn((o, g), flags)

    def test_prior_scores_a_cell_without_outcomes(self):
        # bounded proxied by tb: opus max / haiku max have exact rows -> both scored with no outcome; sonnet (lowest-of-vendor 'unscored') stays unscored
        S = rl.candidate("claude-sonnet-5-5 max claude-code @a1")
        cs = [rl.candidate("claude-opus-5-5 max claude-code @a1"), rl.candidate("claude-haiku-5-5 max claude-code @a1"), S]
        r = rm.rank("bounded", cs, [], bench(TB), draws=400)
        self.assertEqual({e["key"][0] for e in r["chains"] if len(e["key"]) == 1 and e["scored"]}, {rl.cand_str(c) for c in cs[:2]})
        self.assertNotEqual(r["chains"][r["pick"]]["key"][0], rl.cand_str(S))


class EscalationGate(unittest.TestCase):
    """A chain s -> t is eligible only with ESC_MIN own escalations of (kind, s cell, t cell). Fixture: cost-free (budget price 0, pm_price 0) and sigma_u 0 ->
    score = P, and a chain's P = 1 - (1 - p_s)(1 - p_t) > max(p_s, p_t): every chain outscores both singles, so only the gate keeps it from BEST."""
    H = rl.candidate("claude-haiku-5-5 max claude-code @a1")
    O = rl.candidate("claude-opus-5-5 max claude-code @a1")

    def esc_obs(self, k):
        hc, oc = rm.cell_of(self.H), rm.cell_of(self.O)
        return [o for i in range(k) for o in (obs(f"e{i}", "bounded", hc, 0), obs(f"e{i}", "bounded", oc, 1))]

    def rank(self, ob):
        return rm.rank("bounded", [self.H, self.O], ob, bench(TB), prices={"a1": 0.0}, pm_price=0.0, sigma_u=0.0, draws=400)

    def test_threshold_is_the_poor_proxy_count(self):
        self.assertEqual(rm.ESC_MIN, rm.N0["poor"])

    def test_escalations_counted_per_task(self):
        hc, oc = rm.cell_of(self.H), rm.cell_of(self.O)
        ob = [obs("a", "bounded", hc, 0), obs("a", "bounded", oc, 0),  # escalation h -> o (its result a fail still counts)
              obs("b", "bounded", hc, 1), obs("b", "bounded", oc, 1),  # h done: no escalation
              obs("c", "bounded", hc, 0), obs("c", "bounded", hc, 1),  # retry on the same cell: no escalation
              obs("d", "design", hc, 0), obs("d", "design", oc, 1),  # other kind
              dict(obs("a", "bounded", hc, 0), project="p2"), dict(obs("a", "bounded", oc, 1), project="p2")]  # same task name, other project: its own task
        self.assertEqual(rm.escalations(ob, "bounded"), {(hc, oc): 2})
        self.assertEqual(rm.escalations(rm.seed_obs(10), "bounded"), {})

    def test_chain_without_escalations_is_not_best(self):
        r = self.rank([])
        top = r["chains"][0]
        self.assertEqual((len(top["key"]), top["scored"], top["esc"], top["eligible"]), (2, True, 0, False))
        self.assertEqual((len(r["chains"][r["pick"]]["key"]), len(r["best"]["chain"])), (1, 1))
        self.assertIs(r["data_only"], top)

    def test_below_threshold_still_data_only(self):
        r = self.rank(self.esc_obs(rm.ESC_MIN - 1))
        self.assertEqual(len(r["chains"][r["pick"]]["key"]), 1)
        self.assertEqual(r["data_only"]["esc"], rm.ESC_MIN - 1)

    def test_enough_escalations_make_the_chain_best(self):
        r = self.rank(self.esc_obs(rm.ESC_MIN))
        h, o = rl.cand_str(self.H), rl.cand_str(self.O)
        self.assertEqual((r["chains"][r["pick"]]["key"], r["best"]["chain"], r["data_only"]), ((h, o), [self.H, self.O], None))
        self.assertFalse(next(e for e in r["chains"] if e["key"] == (o, h))["eligible"])  # reverse order: no escalation of its own


class Project(unittest.TestCase):
    """Per-project term: X = opus low, Y = opus medium (one family -> equal cost: P alone orders them). Legacy '?' rows favour X (15/20 vs 5/20) -> pool picks X.
    Project A: X 36/40, Y 4/40; project B: the mirror (Y 36/40, X 4/40); project C: 2 rows, both Y done. Kind design: no seed, no prior (NO_BENCH)."""
    X, Y = "claude-opus-5-5 low claude-code @a1", "claude-opus-5-5 medium claude-code @a1"

    def rows(self):
        out, t = [], 0
        def add(proj, cand, done, n):
            nonlocal t
            for i in range(n):
                t += 1
                out.extend([rl.dispatch_row(2 * t, f"t{t}", "design", cand, project=proj), rl.outcome_row(2 * t + 1, f"t{t}", cand, "done" if i < done else "fail", project=proj)])
        add(None, self.X, 15, 20); add(None, self.Y, 5, 20)
        add("/a", self.X, 36, 40); add("/a", self.Y, 4, 40)
        add("/b", self.Y, 36, 40); add("/b", self.X, 4, 40)
        add("/c", self.Y, 2, 2)
        return out

    def first(self, project, sigma_p):
        r = rm.rank("design", [rl.candidate(self.X), rl.candidate(self.Y)], rm.log_obs(self.rows()), NO_BENCH, sigma_u=0.0, draws=400, sigma_p=sigma_p, project=project)
        return r["chains"][r["pick"]]["key"][0]

    def test_log_obs_carries_project(self):
        self.assertEqual({o["project"] for o in rm.log_obs(self.rows())}, {None, "/a", "/b", "/c"})  # legacy '?' -> None: pool only

    def test_projects_with_enough_rows_differ(self):
        # sigma_p 1: within the plausible range; B's 40 rows per cell (Y 0.9 vs X 0.1) overturn the pool's X lean at the default 0.5 too
        self.assertEqual((self.first(None, 1.0), self.first("/a", 1.0), self.first("/b", 1.0)), (self.X, self.X, self.Y))

    def test_two_rows_keep_the_pooled_pick(self):
        with open(os.path.join(SCRIPTS, "..", "config.defaults.json"), encoding="utf-8") as f:
            sp = json.load(f)["route.sigma_p_logit"]["value"]
        self.assertEqual(self.first("/c", sp), self.first(None, sp))

    def test_thin_data_line(self):
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(["git", "init", "-q", d], check=True)
            proj = rl.project_key(d)
            rl.append([r for i in (1, 2) for r in (rl.dispatch_row(i, f"p{i}", "design", self.X, project=proj), rl.outcome_row(i + 0.5, f"p{i}", self.X, "done", project=proj))], d)
            args = ["rank", "design", "--no-seeds", "--cand", self.X, "--cand", self.Y, "--project", d]
            r = Cli.run_cli(None, d, *args)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("2 own outcome(s) in design; below route.project_min_n", r.stdout)
            rep = json.loads(Cli.run_cli(None, d, *args, "--json").stdout)
            self.assertEqual((rep["project"], rep["project_outcomes"], rep["project_thin"]), (proj, 2, True))


class Work(unittest.TestCase):
    def test_chain_p_once_per_cell_pair(self):
        # 2 cells x 2 budgets, a2 gated: chains depend on cells only -> 2 singles + 2 ordered pairs = 4 chain_p calls. Old code: per candidate pair (4 singles + 8 chains = 12)
        # in the full pool, again (2 + 2) in the ungated pool = 16.
        cs = [rl.candidate(f"{m} high claude-code @{b}") for m in ("claude-opus-5-5", "claude-haiku-5-5") for b in ("a1", "a2")]
        calls, orig = [], rm.chain_p
        rm.chain_p = lambda *a: calls.append(1) or orig(*a)
        try:
            r = rm.rank("bounded", cs, [], NO_BENCH, blocked={"a2": "Stop"}, draws=50)
        finally:
            rm.chain_p = orig
        self.assertEqual((len(calls), len(r["chains"])), (4, 4))  # available: opus@a1, haiku@a1 and their 2 chains

    def cand(self, model, harness, budget):
        return rl.candidate({"model": model, "effort": "high", "harness": harness, "budget": budget})

    def test_reasons(self):
        agy = self.cand("gemini-4-neon", "antigravity", "g1")
        rule = [{"harness": "antigravity", "kind": "unknown"}]
        self.assertEqual(rm.gate(agy, "unknown", forbid=rule), "forbidden harness=antigravity kind=unknown")
        self.assertIsNone(rm.gate(agy, "bounded", forbid=rule))
        self.assertEqual(rm.gate(agy, "bounded", providers=["claude-code"]), "harness antigravity not offered")
        self.assertEqual(rm.gate(self.cand("opus", "claude-code", "a1"), "bounded", blocked={"a1": "Stop"}), "@a1 Stop")
        self.assertEqual(rm.gate(self.cand("claude-opus-5-5", "claude-code", "a1"), "design", forbid=[{"model": "opus"}]), "forbidden model=opus")

    def test_shipped_forbid_drops_unpriced_carbon(self):
        # antigravity.md Routing 2: gemini-4-carbon is unpriced, so the shipped route.forbid drops it on every kind; a priced sibling stays
        with open(os.path.join(SCRIPTS, "..", "config.defaults.json"), encoding="utf-8") as f:
            shipped = json.load(f)["route.forbid"]["value"]
        rules = rt.forbids({"route.forbid": shipped})
        carbon = self.cand("gemini-4-carbon", "antigravity", "Gemini_Models")
        for kind in ("mechanical", "bounded", "research", "review"):
            self.assertEqual(rm.gate(carbon, kind, forbid=rules), "forbidden harness=antigravity model=gemini-4-carbon", kind)
        self.assertIsNone(rm.gate(self.cand("gemini-4-neon", "antigravity", "Gemini_Models"), "bounded", forbid=rules))

    def test_gated_best_reported_and_next_picked(self):
        # same cell on two budgets (plan pro): a1 in Stop (price 1 when unconstrained), a2 priced 3 -> best = a1 alone (equal P, lower lambda), gated; pick = a2 alone
        # cost: one done task, opus $1.00 x pro w5 2.2 = 2.20 %5h = C_REF(pro) -> lambda = price / 2.2
        a1, a2 = self.cand("opus", "claude-code", "a1"), self.cand("opus", "claude-code", "a2")
        fits = {"plans": {"pro": {"opus": {"w5": 2.2}}}, "tasks": {"o": [{"task": "o", "kind": "bounded", "plan": "pro", "usd": {"opus": 1.0}, "est5": 2.2}]}}
        done = [("o", "bounded", ("opus", "high", "claude-code"))]
        r = rm.rank("bounded", [a1, a2], [obs("o", "bounded", ("opus", "high", "claude-code"), 1)], NO_BENCH, prices={"a2": 3.0}, blocked={"a1": "Stop"}, draws=200,
                    plans={"a1": "pro", "a2": "pro"}, fits=fits, done=done)  # one outcome: scored
        self.assertEqual((r["best"]["chain"], r["best"]["gate"]), ([a1], "@a1 Stop"))
        self.assertEqual([e["chain"] for e in r["chains"]], [[a2]])
        self.assertEqual((r["pick"], r["tie"], r["gated"]), (0, False, {rl.cand_str(a1): "@a1 Stop"}))
        # SUBSTITUTE: same cell -> dP 0; cost equal (2.20 %5h per attempt); score delta = -(3 - 1) x 2.20 / C_REF 2.20 = -2
        sub = rt.substitute(r)
        self.assertEqual((sub["best"], sub["gate"], sub["used"], sub["dP"], sub["dcost"]), ([rl.cand_str(a1)], "@a1 Stop", [rl.cand_str(a2)], 0.0, 0.0))
        self.assertAlmostEqual(sub["dscore"], -2.0, places=3)
        self.assertEqual(rt.substitute_line(sub), f"SUBSTITUTE best={rl.cand_str(a1)} (P {sub['best_P']:.2f}, 2.20 %5h) blocked: @a1 Stop -> using {rl.cand_str(a2)} "
                                                  f"(P {sub['used_P']:.2f}, 2.20 %5h); expected: P +0.00, cost +0.00 %5h, score -2.000")


class Cost(unittest.TestCase):
    """cost_of / own_usd / ref_table: own median (>= 3 tasks) else benchmark task_cost x ratio, x the budget's plan weight (fits.json); C_REF = median est5 of own done tasks per plan."""
    FITS = {"plans": {"max5x": {"opus": {"w5": 1.0, "w7": 0.2}, "haiku": {"w5": 2.0, "w7": 0.4}},
                      "pro": {"opus": {"w5": 4.0, "w7": 0.8}, "haiku": {"w5": 6.0, "w7": 1.2}},
                      "Gemini Models": {"gemini-4-neon": {"w5": 3.0, "w7": 0.5}}},
            "tasks": {"t1": [{"task": "t1", "kind": "bounded", "plan": "max5x", "usd": {"opus": 1.0, "haiku": 1.0}, "est5": 2.0},
                             {"task": "t1", "kind": "bounded", "plan": "pro", "usd": {"opus": 1.0, "haiku": 1.0}, "est5": 8.0}],
                      "t2": [{"task": "t2", "kind": "bounded", "plan": "max5x", "usd": {"opus": 2.0, "haiku": 1.0}, "est5": 4.0}],
                      "t3": [{"task": "t3", "kind": "bounded", "plan": "max5x", "usd": {"opus": 3.0, "haiku": 1.0}, "est5": 6.0}]},
            "ratio": 2.0, "spread": 1.5}
    OPUS, HAIKU = ("opus", "high", "claude-code"), ("haiku", "high", "claude-code")
    DONE = [("t1", "bounded", OPUS), ("t2", "bounded", OPUS), ("t3", "bounded", OPUS),
            ("t1", "bounded", HAIKU), ("t2", "bounded", HAIKU), ("t3", "bounded", HAIKU),
            ("t1", "bounded", OPUS)]  # duplicate attempt on t1 does not weigh twice

    def run_cost(self, cell, plan, done=DONE, fits=FITS, bench=NO_BENCH):
        return rm.cost_of(cell, "bounded", plan, bench, fits, rm.own_usd(done, fits), rm.ref_table(done, fits))

    def test_same_cell_pct5h_follows_the_budget_plan(self):
        self.assertEqual((self.run_cost(self.OPUS, "max5x")["pct5h"], self.run_cost(self.OPUS, "pro")["pct5h"]), (2.0 * 1.0, 2.0 * 4.0))

    def test_haiku_dearer_per_dollar_than_opus_on_both_plans(self):
        for plan in ("max5x", "pro"):
            h, o = self.run_cost(self.HAIKU, plan), self.run_cost(self.OPUS, plan)
            self.assertGreater(h["pct5h"] / h["usd"], o["pct5h"] / o["usd"], plan)  # family weight, not a pooled one
        self.assertEqual(self.run_cost(self.HAIKU, "pro")["pct5h"], 1.0 * 6.0)

    def test_unfitted_flagged_and_scored_at_the_reference(self):
        # opus has no weight on an unknown plan -> unfitted, scored at the pooled C_REF (median of 2, 4, 6, 8 = 5); gemini: no $ -> unpriced, plan C_REF (median of 2, 4, 6 = 4)
        u = self.run_cost(self.OPUS, "unknown-acct")
        self.assertEqual((u["pct5h"], u["usd"], u["usd_src"], u["ref"], u["ref_src"], u["score"]), (None, 2.0, "own", 5.0, "pooled", 5.0))
        g = self.run_cost(("gemini-4-neon", "high", "antigravity"), "max5x")
        self.assertEqual((g["pct5h"], g["usd"], g["usd_src"], g["ref"], g["ref_src"], g["score"]), (None, None, None, 4.0, "plan", 4.0))

    def test_c_ref_counts_each_done_task_and_kind_once(self):
        # t1 appears in 3 done attempts of one kind -> one row per plan; max5x median(2,4,6)=4, pro 8, pooled median(2,4,6,8)=5
        self.assertEqual(rm.ref_table(self.DONE, self.FITS), {"max5x": 4.0, "pro": 8.0, None: 5.0})
        self.assertEqual(rm.ref_table([], self.FITS), {})

    def test_own_usd_requires_three_tasks_per_cell_and_kind(self):
        self.assertEqual(rm.own_usd(self.DONE, self.FITS), {("opus", "high", "bounded"): 2.0, ("haiku", "high", "bounded"): 1.0})
        self.assertEqual(rm.own_usd(self.DONE[:2], self.FITS), {})  # 2 tasks < 3 -> not enough
        self.assertEqual(rm.own_usd([("t1", "research", self.OPUS), ("t2", "research", self.OPUS), ("t3", "research", self.OPUS)], self.FITS), {})  # kind is part of the join

    def test_neon_low_cheaper_than_high_and_untried_scaled_vs_three_own_unscaled(self):
        bench = dict(NO_BENCH, task_cost={("gemini-4-neon", "low"): (0.2, "task"), ("gemini-4-neon", "high"): (0.5, "task"), ("opus", "high"): (10.0, "task")})
        low = self.run_cost(("gemini-4-neon", "low", "antigravity"), "Gemini Models", bench=bench)
        high = self.run_cost(("gemini-4-neon", "high", "antigravity"), "Gemini Models", bench=bench)
        # untried cell scaled by ratio 2.0: low 0.2 x 2 = 0.4 $, high 0.5 x 2 = 1.0 $; x w5 3.0 -> 1.2 vs 3.0 %5h
        self.assertEqual(low["usd_src"], "bench")
        self.assertAlmostEqual(low["usd"], 0.4, places=12)
        self.assertAlmostEqual(low["pct5h"], 1.2, places=12)
        self.assertAlmostEqual(low["pct7d"], 0.2, places=12)
        self.assertEqual((high["usd"], high["usd_src"], high["pct5h"], high["pct7d"]), (1.0, "bench", 3.0, 0.5))
        self.assertLess(low["pct5h"], high["pct5h"])
        # opus high has 3 own tasks (median 2.0) -> NOT scaled (would be 20.0 from benchmark)
        op = self.run_cost(self.OPUS, "max5x", bench=bench)
        self.assertEqual((op["usd"], op["usd_src"], op["pct5h"]), (2.0, "own", 2.0))
        # no ratio in fits -> untried cell is unfitted, never raw benchmark $
        old_fits = rm.fits_view({"plans": self.FITS["plans"], "tasks": []})
        self.assertEqual((old_fits["ratio"], old_fits["spread"]), (None, None))
        un = rm.cost_of(("gemini-4-neon", "low", "antigravity"), "bounded", "Gemini Models", bench, old_fits, {}, {})
        self.assertEqual((un["usd"], un["usd_src"], un["pct5h"]), (None, None, None))

    def test_no_done_task_turns_the_cost_terms_off(self):
        r = rm.rank("bounded", [rl.candidate({"model": "opus", "effort": "high", "harness": "claude-code", "budget": "a1"})], [], NO_BENCH, plans={"a1": "pro"}, fits=self.FITS, done=(), draws=50)
        self.assertEqual((r["chains"][0]["cost"], r["chains"][0]["pct5h"]), (0.0, None))  # no own $ and no C_REF: score 0, lambda 0

    def test_no_done_task_takes_the_benchmark_prior(self):
        # per-task $ rows only: opus 3.0 $ x ratio 2.0 x pro w5 2.0 = 12.0 %5h -> C_REF pro = pooled = 12.0; trial row (9.0) and haiku (no w5) stay out
        fits = {"plans": {"pro": {"opus": {"w5": 2.0}}}, "tasks": {}, "ratio": 2.0}
        bench = dict(NO_BENCH, task_cost={("opus", "high"): (3.0, "task"), ("opus", "low"): (9.0, "trial"), ("haiku", "high"): (1.0, "task")})
        _own, ref, src = rm.cost_refs([], fits, bench)
        self.assertEqual((ref, src), ({"pro": 12.0, None: 12.0}, "prior"))
        self.assertEqual(rm.cost_refs([], fits, NO_BENCH), ({}, {}, None))


class LogObs(unittest.TestCase):
    def test_closed_results_only(self):
        S = "claude-haiku-5-5 max claude-code @a1"
        T = "claude-opus-5-5 low claude-code @a1"
        rows = [rl.dispatch_row(1, "t1", "bounded", S, chain=[S, T]), rl.outcome_row(2, "t1", S, "fail"),
                rl.dispatch_row(3, "t1", "bounded", T, chain=[S, T]), rl.outcome_row(4, "t1", T, "done"),
                rl.dispatch_row(5, "t2", "unknown", S), rl.outcome_row(6, "t2", S, "abandoned"), rl.dispatch_row(7, "t3", "unknown", S),
                rl.outcome_row(8, "t4", S, "done")]  # t4: no dispatch -> no kind
        got = rm.log_obs(rows)
        self.assertEqual([(o["task"], o["cell"], o["y"]) for o in got], [("t1", ("haiku", "max", "claude-code"), 0.0), ("t1", ("opus", "low", "claude-code"), 1.0)])


class KindGate(unittest.TestCase):
    """kind_gates (MODE_BLOCKS): research gets no new worker on a Savings budget; other kinds, other modes and a budget already gated keep theirs."""

    def test_research_gated_on_savings_only(self):
        buds = {"claude-code": [bud("S", "Savings"), bud("N", "Normal"), bud("T", "Stop", gate="Stop"), bud("R", "Savings", gate="stale reading 9 min")]}
        self.assertEqual([b["gate"] for b in rt.kind_gates(buds, "research")["claude-code"]], ["Savings: no new research worker", None, "Stop", "stale reading 9 min"])
        self.assertEqual([b["gate"] for b in rt.kind_gates(buds, "bounded")["claude-code"]], [None, None, "Stop", "stale reading 9 min"])
        self.assertIsNone(buds["claude-code"][0]["gate"])  # the input is not changed


class Cli(unittest.TestCase):
    C1, C2 ="claude-opus-5-5 low claude-code @a1", "claude-haiku-5-5 max claude-code @a1"

    def run_cli(self, state, *args, cwd=None):
        env = dict(os.environ, HOME=state, USERPROFILE=state)  # config, accounts.json and usage log of the temp home: no reading -> no budgets beyond --cand
        env.pop("CODEX_HOME", None)  # model lists come from the temp home only
        return subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "route.py"), "--state", state, *args], capture_output=True, text=True, encoding="utf-8", timeout=300, env=env, cwd=cwd)

    def test_rank_research_gated_on_savings(self):
        # codex weekly 90 % used, 6 d to reset: a Savings budget -> research's candidate on it is gated with the kind reason; bounded keeps it
        now = int(datetime.datetime.now(datetime.timezone.utc).timestamp())
        cand = "gpt-6.2-sol xhigh codex @codex"
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "usage-log.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps({"t": now, "platform": "codex", "acct": "codex", "read_t": now, "used5": 0, "reset5": now + 3600, "used7": 90, "reset": now + 6 * 86400}) + "\n")
            r = self.run_cli(d, "rank", "research", "--cand", cand)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("Savings: no new research worker", r.stdout)
            r = self.run_cli(d, "rank", "bounded", "--cand", cand)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertNotIn("no new research worker", r.stdout)

    def test_rank_pick_record_audit(self):
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2, "--json")
            self.assertEqual(r.returncode, 0, r.stderr)
            rep = json.loads(r.stdout)
            # seeds only, effective n = route.seed_weight_n 10; 2 singles + 2 chains, only haiku max scored (bounded seed) -> 1 listed, 3 counted; no shipped prior.
            # bench_stale not asserted: no download in the temp state, so no source is dated; bench_file False = no download.
            self.assertEqual((rep["outcomes"], rep["outcomes_eff"], [e["chain"] for e in rep["chains"]], rep["unscored"], rep["bench_file"], rep["no_prior"], rep["substitute"]),
                             (222, 10.0, [[self.C2]], 3, False, True, None))
            self.assertFalse(os.path.exists(rl.log_path(d)))  # rank writes nothing
            r = self.run_cli(d, "pick", "bounded", "--task", "cli-t", "--cand", self.C1, "--cand", self.C2)  # retired (same args the old pick answered 0 to): no dispatch row written here
            self.assertEqual(r.returncode, 2)
            self.assertFalse(os.path.exists(rl.log_path(d)))
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2)
            self.assertEqual((r.returncode, "BEST " in r.stdout), (0, True), r.stderr)
            self.assertFalse(os.path.exists(rl.log_path(d)))
            rl.append([rl.dispatch_row(1.0, "cli-t", "bounded", self.C1)], d)  # the dispatch hook's row (route_log hook), written here by the library; no project -> '?'
            rows, bad = rl.read_rows(d)
            self.assertEqual((len(rows), bad, rows[0]["type"]), (1, 0, "dispatch"))
            r = self.run_cli(d, "record", "cli-t", "--outcome", "done", "--project", "?")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(rl.open_attempts(rl.read_rows(d)[0]), [])
            r = self.run_cli(d, "audit", "--all")
            self.assertEqual((r.returncode, r.stdout.strip()), (0, "no open attempts (all projects)"))

    def test_record_from_a_non_git_project_closes_its_attempt(self):  # docs/.agent, no .git: the hook row keys it; route.py record from its cwd (no --project) closes the attempt
        with tempfile.TemporaryDirectory() as d:
            plain = os.path.join(d, "nogit")
            os.makedirs(os.path.join(plain, "docs", ".agent"))
            rl.append([rl.dispatch_row(1.0, "nogit-t", "bounded", self.C1, project=rl.project_key(plain))], d)
            self.assertEqual([x["task"] for x in rl.open_attempts(rl.read_rows(d)[0])], ["nogit-t"])
            r = self.run_cli(d, "record", "nogit-t", "--outcome", "done", cwd=plain)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual((rl.read_rows(d)[0][-1]["type"], rl.open_attempts(rl.read_rows(d)[0])), ("outcome", []))

    def test_no_benchmark_and_no_done_task_prints_cost_off(self):
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("C_REF: none (no done task with a fits row, no benchmark task_cost on a plan weight): cost terms off", r.stdout)

    def test_codex_and_antigravity_delegates_end_to_end(self):
        # T3 delegate_task shapes (orchestrator_capabilities 2026-12-07) -> route_log hook rows -> record done -> rank (default candidates, no --cand) scores each cell with
        # own_n 1 on its harness's budget: codex @codex; a Claude model on antigravity @ the Claude group (quota group by vendor, not by the 'opus' key).
        now = int(datetime.datetime.now(datetime.timezone.utc).timestamp())
        calls = (("codex", "gpt-6.2-sol", {"reasoningEffort": "xhigh"}, "gpt-6.2-sol xhigh codex @codex"),
                 ("antigravity", "claude-opus-5-5", {"thought_level": "high"}, "opus high antigravity @Claude_and_GPT_models"),
                 ("antigravity", "gemini-4-neon", {"thought_level": "xhigh"}, "gemini-4-neon xhigh antigravity @Gemini_Models"))
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "usage-log.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps({"t": now, "platform": "codex", "acct": "codex", "read_t": now, "used5": 0, "reset5": now + 3600, "used7": 10, "reset": now + 3 * 86400}) + "\n")
                for g in ("Claude and GPT models", "Gemini Models"):
                    for w, rs in (("weekly", now + 3 * 86400), ("5h", now + 3600)):
                        f.write(json.dumps({"t": now, "platform": "antigravity", "group": g, "window": w, "used_pct": 10.0, "reset_t": rs}) + "\n")
            # cost fixture: download task_cost (per-task $) + fits.json plan weights -> C_REF = benchmark prior (no fits-row done task); unweighted budgets score at the pooled C_REF
            srcs = [dict(s, fetched="2026-12-02", source_date="2026-11-22") for s in bl.read_doc(bl.SHIPPED)["sources"]]
            task_cost = [{"model": m, "effort": e, "harness": h, "source": "arena-agent-steering", "usd": usd, "per": "task"}
                         for m, e, h, usd in (("gpt-6.2-sol", "xhigh", "codex", 1.0), ("claude-opus-5-5", "high", "claude-code", 2.0), ("gemini-4-neon", "xhigh", "antigravity", 4.0))]
            os.makedirs(os.path.dirname(bl.local_path(d)), exist_ok=True)
            with open(bl.local_path(d), "w", encoding="utf-8") as f:
                json.dump({"v": 1, "sources": srcs, "rows": [], "task_cost": task_cost}, f)
            with open(os.path.join(d, "routing", "fits.json"), "w", encoding="utf-8") as f:
                json.dump({"written": now, "plans": {"pro": {"opus": {"w5": 2.0}, "gpt-6.2-sol": {"w5": 2.0}}}, "tasks": [], "ratio": {"value": 1.0, "n": 1}}, f)
            for i, (prov, model, opts, want) in enumerate(calls):
                rl.append([rl.hook_row({"t": 100 + i, "brief": f"Task: e2e-{i}\nKind: mechanical\n", "kind": "mechanical", "session": None, "model": model,
                                        "provider": prov, "options": opts}, d)], d)
                self.assertEqual([rl.cand_str(x["candidate"]) for x in rl.read_rows(d)[0] if x["task"] == f"e2e-{i}"], [want])
                r = self.run_cli(d, "record", f"e2e-{i}", "--outcome", "done", "--project", "?")
                self.assertEqual(r.returncode, 0, r.stderr)
            r = self.run_cli(d, "rank", "mechanical", "--no-seeds", "--json")
            self.assertEqual(r.returncode, 0, r.stderr)
            rep = json.loads(r.stdout)
            singles = {e["chain"][0]: (e["own_n"], e["scored"]) for e in rep["chains"] if len(e["chain"]) == 1}
            for *_, want in calls:
                self.assertEqual(singles.get(want), (1.0, True), (want, sorted(singles)))

    def test_bad_candidate_refused(self):
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d, "rank", "bounded", "--cand", "opus low")
            self.assertEqual(r.returncode, 2)

    def test_offer_unset_line_and_newer_from_config(self):
        # downloaded rows name gpt-6.2-sol: no model list -> the missing-sources line and no NEWER; route.offer 'gpt-6.1-sol' lists the sol family without 6.2 -> NEWER gpt-6.2-sol (sol)
        with tempfile.TemporaryDirectory() as d:
            srcs = [dict(s, fetched="2026-12-02", source_date="2026-11-22") for s in bl.read_doc(bl.SHIPPED)["sources"]]
            rows = [{"model": m, "effort": e, "harness": "any", "source": "arena-agent-steering", "source_name": "fixture", "score": s, "ci": None, "licence": "CC-BY-4.0"}
                    for m, e, s in (("claude-opus-5-5", "high", 0.1427), ("claude-haiku-5-5", "high", 0.0097), ("gpt-6.2-sol", "xhigh", 0.05))]
            os.makedirs(os.path.dirname(bl.local_path(d)))
            with open(bl.local_path(d), "w", encoding="utf-8") as f:
                json.dump({"v": 1, "sources": srcs, "rows": rows}, f)
            r = self.run_cli(d, "rank", "bounded", "--cand", "gpt-6.1-sol xhigh codex @codex")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("offered list: none from codex (", r.stdout)
            self.assertIn("antigravity (no cached list: route.py offer --refresh); no filter", r.stdout)
            self.assertNotIn("NEWER", r.stdout)
            self.config(d, {"route.offer": "gpt-6.1-sol"})
            r = self.run_cli(d, "rank", "bounded", "--cand", "gpt-6.1-sol xhigh codex @codex")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("NEWER gpt-6.2-sol (sol)", r.stdout)
            self.assertNotIn("offered list:", r.stdout)

    def test_discovered_offer_is_the_default_and_config_overrides_it(self):
        # codex lists 6.1-sol before 6.2-sol (order not trusted): 6.2 is the family's first. The antigravity list is missing -> named, sol still filtered.
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, ".codex"))
            with open(os.path.join(d, ".codex", "models_cache.json"), "w", encoding="utf-8") as f:
                json.dump({"models": [{"slug": s} for s in ("gpt-6.1-sol", "gpt-6.2-sol", "codex-auto-review")]}, f)
            r = self.run_cli(d, "rank", "bounded", "--cand", "gpt-6.2-sol xhigh codex @codex", "--json")
            self.assertEqual(r.returncode, 0, r.stderr)
            rep = json.loads(r.stdout)
            self.assertEqual((rep["offer"], [m.split(" ")[0] for m in rep["offer_missing"]]), ({"sol": ["gpt-6.2-sol", "gpt-6.1-sol"]}, ["antigravity"]))
            r = self.run_cli(d, "offer")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("sol: gpt-6.2-sol gpt-6.1-sol", r.stdout)
            self.config(d, {"route.offer": "gpt-6.1-sol"})
            rep = json.loads(self.run_cli(d, "rank", "bounded", "--cand", "gpt-6.2-sol xhigh codex @codex", "--json").stdout)
            self.assertEqual((rep["offer"], rep["offer_missing"]), ({"sol": ["gpt-6.1-sol"]}, []))

    def config(self, d, cfg):
        os.makedirs(os.path.join(d, ".agent-pm-kit", "delegation-orchestrator"))
        with open(os.path.join(d, ".agent-pm-kit", "delegation-orchestrator", "config.json"), "w", encoding="utf-8") as f:
            json.dump(cfg, f)

    def test_pin_and_forbid_from_config(self):
        # user config pins bounded to opus low and forbids haiku: haiku candidates gated, BEST = opus low (unscored in bounded: not listed, counted); the forbid gates the data best
        with tempfile.TemporaryDirectory() as d:
            self.config(d, {"route.pin": {"bounded": "claude-opus-5-5 low"}, "route.forbid": {"no-haiku": {"model": "haiku"}}})
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2, "--json")
            self.assertEqual(r.returncode, 0, r.stderr)
            rep = json.loads(r.stdout)
            self.assertEqual(([e["chain"] for e in rep["chains"]], rep["unscored"], rep["pick"], rep["pinned"]["cell"], rep["gated"]),
                             ([], 1, [self.C1], "opus low claude-code", {self.C2: "forbidden model=haiku"}))

    def test_pin_never_picks_unscored_escalation(self):
        # bounded pinned to opus low (no outcome, no prior: unscored); haiku max scored by its seeds. [opus low -> haiku max] outscores [opus low] alone but is unscored too:
        # old code took the first chain starting with the pin cell = the escalation. Now: no scored chain starts with the pin -> the pin cell alone.
        with tempfile.TemporaryDirectory() as d:
            self.config(d, {"route.pin": {"bounded": "claude-opus-5-5 low"}})
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2, "--json")
            self.assertEqual(r.returncode, 0, r.stderr)
            rep = json.loads(r.stdout)
            self.assertEqual((rep["pick"], [e["chain"] for e in rep["chains"]]), ([self.C1], [[self.C2]]))

    def test_stale_warning_per_source(self):
        # local file re-dates the shipped sources: one fetched 2020-01-01, the others today. Old code warned on the newest date only -> no warning.
        with tempfile.TemporaryDirectory() as d:
            today = datetime.date.today().isoformat()
            srcs = [dict(x, fetched="2020-01-01" if i == 0 else today, source_date=today) for i, x in enumerate(bl.read_doc(bl.SHIPPED)["sources"])]
            os.makedirs(os.path.dirname(bl.local_path(d)))
            with open(bl.local_path(d), "w", encoding="utf-8") as f:
                json.dump({"v": 1, "sources": srcs, "rows": []}, f)
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual([ln.split(",")[0] for ln in r.stdout.splitlines() if ln.startswith("benchmarks ")],
                             [f"benchmarks source {srcs[0]['id']}: fetched 2020-01-01"])

    def test_listing_scored_only(self):
        # old code listed the unscored opus chains (marked UNSCORED) among the top 5, some above BEST; now: only haiku max listed, the 3 others on one count line before BEST
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d, "rank", "bounded", "--cand", self.C1, "--cand", self.C2)
            self.assertEqual(r.returncode, 0, r.stderr)
            lines = r.stdout.splitlines()
            best = next(i for i, ln in enumerate(lines) if ln.startswith("BEST "))
            self.assertEqual(lines[best], f"BEST {self.C2}")
            self.assertEqual([ln for ln in lines[:best] if "opus" in ln or "unscored" in ln.lower()],
                             ["    3 unscored chain(s) not listed: a link has neither own outcomes in the kind nor a benchmark prior for it"])

    def test_pin_answers_when_no_scored_chain(self):
        # mechanical: no seed, no prior -> no scored chain. Old code printed 'BEST none' even with route.pin.mechanical set.
        H = "claude-haiku-5-5 high claude-code @a1"
        cases = (({"route.pin": {"mechanical": "off"}}, [self.C1], "BEST none: no scored chain available (own outcomes or a benchmark prior for the kind), and no route.pin.mechanical"),
                 ({"route.pin": {"mechanical": "claude-haiku-5-5 high"}}, [self.C1], "BEST haiku high claude-code  (route.pin.mechanical; no scored chain; pin not available: not a candidate)"),
                 ({"route.pin": {"mechanical": "claude-haiku-5-5 high"}, "route.forbid": {"no-haiku": {"model": "haiku"}}}, [self.C1, H],
                  "BEST haiku high claude-code  (route.pin.mechanical; no scored chain; pin not available: forbidden model=haiku)"))
        for cfg, cands, want in cases:
            with self.subTest(cfg=cfg), tempfile.TemporaryDirectory() as d:
                if cfg:
                    self.config(d, cfg)
                r = self.run_cli(d, "rank", "mechanical", "--no-seeds", *[x for c in cands for x in ("--cand", c)])
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertEqual([ln for ln in r.stdout.splitlines() if ln.startswith(("BEST", "PIN"))], [want])


class TopEntries(unittest.TestCase):
    def test_one_row_per_cell_chain(self):
        # best first: opus@a1, opus@a2 (same cell chain, worse budget), haiku@a1, an unscored chain, opus@a2 -> haiku@a1 (a cell chain of its own) -> 3 rows
        o1, o2, h1 = (rl.candidate(f"claude-{m}-5-5 high claude-code @{b}") for m, b in (("opus", "a1"), ("opus", "a2"), ("haiku", "a1")))
        es = [{"chain": [o1], "scored": True}, {"chain": [o2], "scored": True}, {"chain": [h1], "scored": True}, {"chain": [h1, o1], "scored": False},
              {"chain": [o2, h1], "scored": True}]
        self.assertEqual([e["chain"] for e in rt.top_entries(es)], [[o1], [h1], [o2, h1]])


class Trial(unittest.TestCase):
    """TRIAL line (rt.trial): rung state from own outcomes per model x kind, the climb against the next rung's pinned cells. Every number comes from config.defaults.json."""
    OPUS = "claude-opus-5-5 medium claude-code @a1"

    @classmethod
    def setUpClass(cls):
        with open(os.path.join(SCRIPTS, "..", "config.defaults.json"), encoding="utf-8") as f:
            cls.cfg = {k: e["value"] for k, e in json.load(f).items()}
        cls.rungs = rt.ladder_of(cls.cfg["route.trial.ladder"])
        cls.n = cls.cfg["route.trial.min_n"]

    def pinned(self):
        """The next rung's pinned cells as (candidate text, kind): the climb compares the model with these."""
        out = []
        for k in self.rungs[1]:
            m, e, h = rt.parse_pin(self.cfg["route.pin"][k])
            out.append((f"{m} {e} {h} @a1", k))
        return out

    def log(self, specs):
        """[(candidate text, kind, [done | fail, ...])] -> own closed outcomes as rm.log_obs reads them (one task per attempt)."""
        rows, t = [], 0
        for cand, kind, results in specs:
            for res in results:
                t += 1
                task = f"{kind}-{t}"
                rows += [rl.dispatch_row(2 * t, task, kind, cand), rl.outcome_row(2 * t + 1, task, cand, res)]
        return rm.log_obs(rows)

    def trial(self, kind, own, modes=None, cfg=None):
        no_cost = lambda c: rm.cost_of(rm.cell_of(c), kind, None, rm.NO_BENCH, rm.fits_view(None), {}, {})  # noqa: E731  unpriced, unfitted: the trial logic only
        return rt.trial(kind, [rl.candidate(self.OPUS)], modes or {"a1": "Normal"}, own, own, rm.NO_BENCH, cfg or self.cfg, rm.SIGMA_TASK, no_cost)

    def user_config(self, d, cfg):
        os.makedirs(os.path.join(d, ".agent-pm-kit", "delegation-orchestrator"), exist_ok=True)
        with open(os.path.join(d, ".agent-pm-kit", "delegation-orchestrator", "config.json"), "w", encoding="utf-8") as f:
            json.dump(cfg, f)

    def test_no_outcomes_open_on_rung_one_unscored(self):
        t = self.trial("research", [])
        self.assertEqual((t["model"], t["state"], t["rung"], t["counts"]), ("opus", "open", 1, {k: 0 for k in self.rungs[0]}))
        self.assertIsNone(t["P"])  # no prior for this cell in research, no own outcome

    def test_full_rung_climbs_when_next_pins_fail(self):
        own = self.log([(self.OPUS, k, ["done"] * self.n) for k in self.rungs[0]] + [(c, k, ["fail"] * self.n) for c, k in self.pinned()])
        self.assertIsNone(self.trial("research", own))  # rung 1 climbed: its kinds show no line
        t = self.trial("bounded", own)
        self.assertEqual((t["state"], t["rung"], t["counts"]), ("open", 2, {k: 0 for k in self.rungs[1]}))

    def test_failed_climb_stops_at_its_rung(self):
        own = self.log([(self.OPUS, k, ["fail"] * self.n) for k in self.rungs[0]] + [(c, k, ["done"] * self.n) for c, k in self.pinned()])
        self.assertEqual(rt.trial_text(self.trial("review", own)), "TRIAL opus: stopped at rung 1")

    def test_savings_budget_gets_no_line(self):
        self.assertIsNone(self.trial("research", [], {"a1": "Savings"}))
        self.assertEqual(self.trial("research", [], {"a1": "Normal"})["state"], "open")

    def test_trial_off_model_gets_no_line(self):
        cfg = dict(self.cfg, **{"route.trial.off": {"claude-opus-5-5": "off"}})
        self.assertIsNone(self.trial("research", [], cfg=cfg))

    def test_ladder_refuses_unknown_and_repeated_kinds(self):
        for bad in ("research nosuch", "research / research", "research /"):
            with self.assertRaises(ValueError, msg=bad):
                rt.ladder_of(bad)

    def test_rank_prints_one_trial_line_after_best(self):
        with tempfile.TemporaryDirectory() as d:
            args = ["rank", "research", "--no-seeds", "--cand", self.OPUS]
            r = Cli.run_cli(None, d, *args)
            self.assertEqual(r.returncode, 0, r.stderr)
            lines = r.stdout.splitlines()
            trials = [i for i, ln in enumerate(lines) if ln.startswith("TRIAL ")]
            best = [i for i, ln in enumerate(lines) if ln.startswith("BEST ")]
            self.assertEqual((len(trials), trials[0] > best[-1]), (1, True), r.stdout)
            counts = ", ".join(f"{k} 0/{self.n}" for k in self.rungs[0])
            self.assertTrue(lines[trials[0]].startswith(f"TRIAL opus medium claude-code @a1: own {counts} (rung 1/{len(self.rungs)});"), lines[trials[0]])
            rep = json.loads(Cli.run_cli(None, d, *args, "--json").stdout)
            self.assertEqual((rep["trial"]["state"], rep["trial"]["rung"]), ("open", 1))
            self.user_config(d, {"route.trial.off": {"opus": "off"}})
            off = Cli.run_cli(None, d, *args)
            self.assertEqual([ln for ln in off.stdout.splitlines() if ln.startswith("TRIAL ")], [])


class Family(unittest.TestCase):
    """quota_parse.family: PRICE families by default; offered=True also the GPT tier and Gemini codename tokens (route.offer only). Expectations written by hand."""

    def test_price_families_and_default_unchanged(self):
        import quota_parse as qp
        self.assertEqual([qp.family(m) for m in ("claude-opus-5-5", "opus-5-5", "claude-fable-5-2", "claude-haiku-5-5")], ["opus", "opus", "fable", "haiku"])
        self.assertIsNone(qp.family("gpt-6.2-sol"))  # no offered family by default: prices, model keys and logs stay PRICE-only
        self.assertIsNone(qp.family("claude-mythos-5-2", offered=True))  # mythos has no family yet

    def test_offered_tokens_match_whole_dash_dot_tokens(self):
        import quota_parse as qp
        ids = ("gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-6.2-astra", "gemini-4-neon", "gemini-pro-orchestrator-argon", "gemini-3.8-flash", "solar-7")
        self.assertEqual([qp.family(m, offered=True) for m in ids], ["sol", "terra", "luna", "astra", "neon", "argon", None, None])


class Offer(unittest.TestCase):
    """route.offer (rt.offers, rt.offered, rt.newer, candidates): the newest id per listed family is the default candidate; pins and --cand bypass. Expectations written by hand."""
    OFFER = {"sol": ["gpt-6.2-sol", "gpt-6.1-sol"]}
    ROWS = doc(("tb2", 1.0, [("gpt-6.2-sol", "xhigh", "codex", 60.0), ("gpt-6.1-sol", "xhigh", "codex", 50.0), ("gpt-6.1-terra", "xhigh", "codex", 40.0)]))
    NO_CAND = types.SimpleNamespace(cand=None)

    @staticmethod
    def models(cands):
        return sorted(c["model"] for c in cands)

    def test_offers_parse_and_refuse_an_id_without_family(self):
        self.assertEqual(rt.offers({"route.offer": "gpt-6.2-sol gpt-6.1-sol opus-5-5"}), {"sol": ["gpt-6.2-sol", "gpt-6.1-sol"], "opus": ["opus-5-5"]})
        self.assertEqual(rt.offers({"route.offer": ""}), {})
        with self.assertRaises(ValueError):
            rt.offers({"route.offer": "claude-mythos-5-2"})

    def test_offered_keeps_first_id_and_unlisted_families(self):
        self.assertTrue(rt.offered("gpt-6.2-sol", self.OFFER))
        self.assertFalse(rt.offered("gpt-6.1-sol", self.OFFER))
        self.assertTrue(rt.offered("gpt-6.1-terra", self.OFFER))
        self.assertTrue(rt.offered("opus", {"opus": ["opus-5-5"]}))  # Claude: the family key is its first id's key

    def test_default_candidates_keep_the_newest_id_per_listed_family(self):
        cands, _prices, _blocked = rt.candidates(self.NO_CAND, self.ROWS, [], {}, None, self.OFFER)
        self.assertEqual(self.models(cands), ["gpt-6.1-terra", "gpt-6.2-sol"])  # 6.1-sol is a later id of a listed family; terra's family is not listed

    def test_unset_offer_keeps_every_candidate(self):
        cands, _prices, _blocked = rt.candidates(self.NO_CAND, self.ROWS, [], {}, None, {})
        self.assertEqual(self.models(cands), ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol"])

    def test_pin_bypasses_the_filter(self):
        pin = ("gpt-6.1-sol", "xhigh", "codex")
        without, _p, _b = rt.candidates(self.NO_CAND, self.ROWS, [], {}, None, self.OFFER)
        with_pin, _p, _b = rt.candidates(self.NO_CAND, self.ROWS, [], {}, pin, self.OFFER)
        self.assertEqual(self.models(without), ["gpt-6.1-terra", "gpt-6.2-sol"])
        self.assertEqual(self.models(with_pin), ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol"])  # the pin brings back the dropped later id

    def test_cand_bypasses_the_filter(self):
        a = types.SimpleNamespace(cand=["gpt-6.1-sol xhigh codex @codex"])
        cands, _prices, _blocked = rt.candidates(a, self.ROWS, [], {}, None, self.OFFER)
        self.assertEqual(self.models(cands), ["gpt-6.1-sol"])

    def test_newer_names_ids_a_listed_family_lacks(self):
        rows = [{"model": "gpt-6.3-sol"}, {"model": "gpt-6.2-sol"}, {"model": "gpt-5.6-sol"}, {"model": "gemini-4-neon"}, {"model": "claude-opus-5-6"}]
        offer = {"sol": ["gpt-6.2-sol", "gpt-6.1-sol"], "opus": ["opus-5-5"]}
        # gpt-6.3-sol: above 6.2, absent; gpt-5.6-sol and logged 6.0: older than the first id (retired, not newer); gemini-4-neon: family not listed; claude-opus-5-6: key 'opus' is listed (known limit)
        self.assertEqual(rt.newer(offer, rows, ["gpt-6.0-sol", "gpt-6.1-sol", "gpt-7-sol"]), [("gpt-6.3-sol", "sol"), ("gpt-7-sol", "sol")])
        self.assertEqual(rt.newer({}, rows, []), [])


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


class Kinds(unittest.TestCase):
    def test_one_definition(self):
        self.assertIs(bl.KINDS, rl.KINDS)


class Pin(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(rt.parse_pin("claude-opus-5-5 low"), ("opus", "low", "claude-code"))
        self.assertEqual(rt.parse_pin("gemini-4-neon high"), ("gemini-4-neon", "high", "antigravity"))
        self.assertEqual(rt.parse_pin("gpt-6.1-sol medium@codex"), ("gpt-6.1-sol", "medium", "codex"))
        self.assertIsNone(rt.parse_pin("off"))
        with self.assertRaises(ValueError):
            rt.parse_pin("opus")
        with self.assertRaises(ValueError):
            rt.parse_pin("opus low@vim")

    def test_forbid_rejects_unknown_key(self):
        self.assertEqual(rt.forbids({"route.forbid": {"a": {"kind": "unknown"}, "b": "off"}}), [{"kind": "unknown"}])
        with self.assertRaises(ValueError):
            rt.forbids({"route.forbid": {"a": {"modle": "opus"}}})


class Price(unittest.TestCase):
    """quota_status.price: hand figures, one rule per branch. CFG = the shipped mode.* values, passed so a user config cannot move them."""
    S = {"mode": "Normal", "ratio": 0.8, "ratio5": 1.2, "ahead": -5.0, "used7": 30.0, "linear": 40.0}
    CFG = {"mode.savings_ratio": 1.3, "mode.sprint_ratio": 0.7}

    def p(self, policy="pace", **kw):
        return qs.price(dict(self.S, **kw), policy, self.CFG)

    def test_normal_takes_larger_window_inside_its_band(self):
        self.assertEqual(self.p(), (1.2, None))
        self.assertEqual(self.p(ratio5=None), (0.8, None))
        self.assertEqual(self.p(ratio=None, ratio5=None), (None, None))  # route.py reads it as 1
        self.assertEqual(self.p(ratio5=2.0), (1.3, None))  # a fast 5 h window never prices a Normal account past a Savings one (band top = mode.savings_ratio)
        self.assertEqual(self.p(mode="keep", ratio=None, ratio5=0.4), (0.7, None))  # band floor = mode.sprint_ratio: a non-Sprint account never before a Sprint one

    def test_gates_carry_no_price(self):
        for mode in ("Stop", "Hold5h"):
            self.assertEqual(self.p("burn", mode=mode), (None, mode))

    def test_burn_unlimited_free(self):
        self.assertEqual(self.p("burn", mode="Sprint"), (0.0, None))
        self.assertEqual(self.p("unlimited", mode="Sprint"), (0.0, None))

    def test_sprint_band_top(self):
        self.assertEqual(self.p(mode="Sprint", ratio=0.5, ratio5=None), (0.5, None))
        self.assertEqual(self.p(mode="Sprint", ratio=0.5), (0.7, None))  # ratio5 1.2 capped at mode.sprint_ratio
        self.assertEqual(self.p(mode="Sprint", ratio=None, ratio5=None, ahead=-20.0), (0.7, None))  # Sprint by ahead, no rate: was None (read as 1, Normal's place)

    def test_savings_floor(self):
        # Savings by ahead with ratio 0 (the Antigravity 2026-12-02 shape): floor = mode.savings_ratio 1.3 for every platform / group; a larger term wins
        self.assertEqual(self.p(mode="Savings", ratio=0.0, ratio5=None, ahead=16.3), (1.3, None))
        self.assertEqual(self.p(mode="Savings", ratio=18.5, ratio5=None), (18.5, None))
        self.assertEqual(self.p(mode="Savings", ratio=None, ratio5=None), (1.3, None))

    def test_unknown_policy_prices_as_pace(self):
        # no shim: an unknown stored name is neither burn nor unlimited, so priced by the ratios: max(ratio 0.8, ratio5 1.2) = 1.2; without the 5 h term 0.8
        self.assertEqual(self.p("nope"), (1.2, None))
        self.assertEqual(self.p("nope", ratio5=None), (0.8, None))


def bud(budget, mode, policy="pace", gate=None, ahead=0.0, price=None):
    return {"budget": budget, "group": budget, "mode": mode, "policy": policy, "gate": gate, "ahead": ahead, "price": price}


class AccountOrder(unittest.TestCase):
    """The former SKILL §2.1 New-worker order, now route.py's: one cell on several budgets, prices from quota_status.price of hand figures; expected order written by the rule."""
    CELL = ("opus", "high", "claude-code")
    STATUS = {"burn": ("Sprint", "burn", 0.9, -2.0), "sprint": ("Sprint", "pace", 0.5, -12.0), "normal": ("Normal", "pace", 0.9, 1.0),
              "savings": ("Savings", "pace", 0.2, 15.0), "hold": ("Hold5h", "pace", 0.9, 0.0), "stop": ("Stop", "pace", 0.9, 0.0)}

    # cost fixture: no done task -> C_REF = benchmark prior (opus $3.0 x w5 2.0 = 6.0 %5h, pooled); budgets carry no plan -> unfitted, scored at C_REF, so price drives the cost term
    BENCH = dict(NO_BENCH, task_cost={("opus", "high"): (3.0, "task")})
    FITS = {"plans": {"pro": {"opus": {"w5": 2.0}}}, "tasks": {}, "ratio": 1.0}

    def rank(self, budgets):
        prices, blocked = {}, {}
        for b in budgets:
            mode, pol, ratio, ahead = self.STATUS[b]
            pr, gate = qs.price({"mode": mode, "ratio": ratio, "ratio5": None, "ahead": ahead}, pol, Price.CFG)
            (blocked.__setitem__(b, gate) if gate else prices.__setitem__(b, pr))
        cs = [rl.candidate({"model": "opus", "effort": "high", "harness": "claude-code", "budget": b}) for b in budgets]
        r = rm.rank("bounded", cs, [obs("o", "bounded", self.CELL, 1)], self.BENCH, prices=prices, blocked=blocked, fits=self.FITS, draws=200)  # one outcome: scored
        return [e["chain"][0]["budget"] for e in r["chains"]], r

    def test_modes_order_accounts(self):
        # burn / unlimited first (0), then Sprint (0.5), then Normal (0.9), Savings last (floor 1.3) although its ratio 0.2 is the lowest; Stop and Hold5h never
        order, r = self.rank(["savings", "stop", "normal", "hold", "sprint", "burn"])
        self.assertEqual(order, ["burn", "sprint", "normal", "savings"])
        self.assertEqual((r["chains"][r["pick"]]["chain"][0]["budget"], r["tie"]), ("burn", False))
        self.assertEqual(set(r["gated"].values()), {"@stop Stop", "@hold Hold5h"})

    def test_equal_price_furthest_behind_first(self):
        # two Sprint accounts at the band top 0.7 (Sprint by ahead, no rate): budget_order puts ahead -25 before -12; equal scores keep that order (choose)
        bs = [bud("a", "Sprint", ahead=-12.0, price=0.7), bud("b", "Sprint", ahead=-25.0, price=0.7), bud("n", "Normal", ahead=0.0, price=None),
              bud("s", "Stop", gate="Stop", price=None, ahead=-40.0), bud("z", "Sprint", "burn", ahead=3.0, price=0.0)]
        self.assertEqual([b["budget"] for b in sorted(bs, key=rt.budget_order)], ["z", "b", "a", "n", "s"])
        cs = [rl.candidate({"model": "opus", "effort": "high", "harness": "claude-code", "budget": b}) for b in ("b", "a")]
        r = rm.rank("bounded", cs, [obs("o", "bounded", self.CELL, 1)], NO_BENCH, prices={"a": 0.7, "b": 0.7}, draws=200)
        self.assertEqual((r["chains"][r["pick"]]["chain"][0]["budget"], r["tie"]), ("b", True))

    def test_no_done_task_prior_orders_budgets_by_price(self):
        # no done task: C_REF = the benchmark prior (opus $3.0 x ratio 1.0 x pro w5 2.0 = 6.0 %5h); same cell, same P and cost -> the price term alone orders them
        fits = {"plans": {"pro": {"opus": {"w5": 2.0}}}, "tasks": {}, "ratio": 1.0}
        bench = dict(NO_BENCH, task_cost={("opus", "high"): (3.0, "task")})
        cs = [rl.candidate({"model": "opus", "effort": "high", "harness": "claude-code", "budget": b}) for b in ("dear", "cheap")]
        r = rm.rank("bounded", cs, [obs("o", "bounded", self.CELL, 1)], bench, prices={"dear": 0.9, "cheap": 0.2}, plans={"dear": "pro", "cheap": "pro"}, fits=fits, draws=200)
        self.assertEqual([e["chain"][0]["budget"] for e in r["chains"]], ["cheap", "dear"])
        self.assertEqual((r["chains"][0]["cost"], r["chains"][0]["pct5h"]), (6.0, 6.0))
        self.assertGreater(r["chains"][0]["mean"], r["chains"][1]["mean"])


class Separate(unittest.TestCase):
    """route.separate: Opus on burn, Haiku on pace first; the other class is the fallback while the own class has no usable budget."""
    RULES = {"route.separate": {"opus": "burn", "haiku": "pace"}}

    def run_sep(self, buds, cfg=None, models=("claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-5-5"), budgets=("B", "P")):
        cs = [rl.candidate({"model": m, "effort": "high", "harness": "claude-code", "budget": b}) for m in models for b in budgets]
        kept, dropped = rt.separate(cs, {"claude-code": buds}, cfg or self.RULES)
        return sorted(f"{rm.model_key(c['model'])}@{c['budget']}" for c in kept), sorted(f"{rm.model_key(c['model'])}@{c['budget']}" for c in dropped)

    def test_each_model_on_its_class(self):
        kept, dropped = self.run_sep([bud("B", "Sprint", "burn"), bud("P", "Normal")])
        self.assertEqual(dropped, ["haiku@B", "opus@P"])
        self.assertEqual(kept, ["haiku@P", "opus@B", "sonnet@B", "sonnet@P"])  # sonnet: no rule, by price

    def test_unlimited_is_burn_class(self):
        self.assertEqual(self.run_sep([bud("B", "Sprint", "unlimited"), bud("P", "Normal")])[1], ["haiku@B", "opus@P"])

    def test_fallback_when_own_class_unusable(self):
        # pace account in Savings / Hold5h / stale -> Haiku may use burn; burn account in Stop -> Opus may use pace
        for p in (bud("P", "Savings"), bud("P", "Hold5h", gate="Hold5h"), bud("P", "Normal", gate="stale reading 9 min")):
            with self.subTest(p=p):
                self.assertEqual(self.run_sep([bud("B", "Sprint", "burn"), p])[1], ["opus@P"])  # haiku@B kept: the fallback
        self.assertEqual(self.run_sep([bud("B", "Stop", "burn", gate="Stop"), bud("P", "Normal")])[1], ["haiku@B"])

    def test_off_and_unknown_budget(self):
        self.assertEqual(self.run_sep([bud("B", "Sprint", "burn"), bud("P", "Normal")], {"route.separate": {"opus": "off", "haiku": "pace"}})[1], ["haiku@B"])
        self.assertEqual(self.run_sep([bud("P", "Normal")], budgets=("X", "P"))[1], [])  # X has no reading: no class, kept; no burn budget: opus stays on P

    def test_shipped_default(self):
        import _config
        self.assertEqual(_config.defaults("delegation-orchestrator")["route.separate"]["value"], {"opus": "burn", "haiku": "pace"})


if __name__ == "__main__":
    unittest.main()
