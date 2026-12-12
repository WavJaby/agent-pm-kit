"""Checks quota_fit --write-fits: fits.json shape, plan keys never pooled, task rows priced with the plan's weights.

Samples, spend, intervals, fits and usage records are hand-written fixtures; the expected values are written here, not computed by the fitter.
The fit mock returns a fixed (w, lo, hi) per family and window, so a wrong pooling shows as a wrong family set or n.

Reads: skills/delegation-orchestrator/scripts (quota_fit, quota_lib); writes only a temp dir
Default: read-only
"""
import argparse, json, os, sys, tempfile, unittest
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import quota_fit as qf  # noqa: E402
import quota_lib as q  # noqa: E402

POLICY = {"A": {"plan": "Max 5x"}, "B": {"plan": "pro"}}  # canon -> "max5x", "pro"; codex has no plan -> plan_key "unknown-codex"
FAMILY = {"A": "opus", "B": "haiku", "codex": "gpt-6-luna", "Gemini Models": "gemini-4-neon"}  # the fixture family of each account/group's intervals
FIT = {  # family -> (w, lo, hi) per window, the mock's fit result
    "5h": {"opus": (0.5, 0.4, 0.6), "haiku": (0.2, 0.15, 0.25), "gpt-6-luna": (14.0, 13.0, 15.0), "gemini-4-neon": (3.4, 3.0, 3.8)},
    "7d": {"opus": (0.1, 0.08, 0.12), "haiku": (0.05, 0.04, 0.06), "gpt-6-luna": (1.5, 1.4, 1.6), "gemini-4-neon": (0.75, 0.6, 0.9)},
}
SAMPLES = {  # platform -> rows; intervals mock = one interval per row, so n = row count
    "claude": [{"t": 1000, "acct": "A"}, {"t": 2000, "acct": "A"}, {"t": 1500, "acct": "B"}],
    "codex": [{"t": 1200, "acct": "codex"}],
}
METERS = {
    "antigravity": [{"t": 1000, "acct": "Gemini Models"}, {"t": 2000, "acct": "Gemini Models"}],
}


def fake_intervals(rows, spend, quota, window=1800, **kw):
    return [(quota, r["acct"]) for r in rows]


def fake_intervals_by_acct(rows, spend, quota, window=1800, **kw):
    out = {}
    for r in rows:
        out.setdefault(r["acct"], []).append((quota, r["acct"]))
    return out


def fake_fit(ivs, with_flags=False, exclude=(), **kw):
    fams = {FAMILY[acct] for _, acct in ivs}
    quota = ivs[0][0] if ivs else "5h"
    res = {f: FIT[quota][f] for f in fams} if ivs else {}
    return res, 0.0, len(ivs), {}, 0.0


def run_write(usage=([], {}), codex=([], {}, {}), fit=fake_fit, meters=None, log_rows=(), task_cost=(), arena_cost=()):
    a = argparse.Namespace(window=1800, exclude="other")
    mdata = METERS if meters is None else meters
    with tempfile.TemporaryDirectory() as d:
        if log_rows:
            os.makedirs(os.path.join(d, "routing"), exist_ok=True)
            with open(os.path.join(d, "routing", "log.jsonl"), "w", encoding="utf-8") as f:
                for r in log_rows:
                    f.write(json.dumps(r) + "\n")
        if task_cost or arena_cost:
            import bench_lib as bl
            os.makedirs(os.path.join(d, "routing"), exist_ok=True)
            srcs = [dict(s, fetched="2026-12-02", source_date="2026-11-22") for s in bl.read_doc(bl.SHIPPED)["sources"]]
            local = {"v": 1, "sources": srcs, "rows": [], "task_cost": list(task_cost)}
            if arena_cost:
                local["cost"] = {"licence": "CC-BY-4.0", "attribution": "fixture", "fetched": "2026-12-02", "source_date": "2026-11-22",
                                  "basis": "synthetic exact-effort costs", "table": list(arena_cost)}
            with open(os.path.join(d, "routing", "benchmarks.local.json"), "w", encoding="utf-8") as f:
                json.dump(local, f)
        patches = [
            mock.patch.object(q, "policies", return_value=POLICY),
            mock.patch.object(q, "detected_plans", return_value={}),
            mock.patch.object(q, "load_samples", side_effect=lambda since=0, platform="claude", **kw: SAMPLES[platform]),
            mock.patch.object(q, "load_meters", side_effect=lambda platform="antigravity", since=0, **kw: mdata.get(platform, [])),
            mock.patch.object(q, "load_spend", return_value={}),
            mock.patch.object(q, "intervals", side_effect=fake_intervals),
            mock.patch.object(q, "intervals_by_acct", side_effect=fake_intervals_by_acct),
            mock.patch.object(q, "fit", side_effect=fit),
            mock.patch.object(q, "load_usage", return_value=usage),
            mock.patch.object(q, "codex_usage", return_value=codex),
        ]
        path = os.path.join(d, "fits.json")
        for p in patches:
            p.start()
        try:
            qf.write_fits(a, 0, float("inf"), path=path, state=d)
        finally:
            for p in patches:
                p.stop()
        with open(path, encoding="utf-8") as f:
            return json.load(f)


class WriteFits(unittest.TestCase):
    def test_shape_and_plan_keys(self):
        doc = run_write()
        self.assertEqual(set(doc), {"written", "window", "plans", "k75", "tasks", "ratio", "spread"})
        self.assertEqual(doc["window"], 1800)
        self.assertIsInstance(doc["written"], int)
        self.assertEqual(set(doc["plans"]), {"max5x", "pro", "unknown-codex", "Gemini Models"})
        self.assertEqual(doc["k75"], {})
        self.assertEqual(doc["ratio"], {"value": None, "n": 0})
        self.assertEqual(doc["spread"], {"value": None, "n": 0})

    def test_write_fits_k75_per_plan_key(self):
        # Two 5h windows for max5x (d5 40, d7 5) and (d5 60, d7 8) -> k75["max5x"] value 0.13, lo 0.125833..., hi 0.1325, n 2.
        r7 = 100_000
        samples = {
            "claude": [
                {"t": 1000, "acct": "A", "used5": 0, "reset5": 18000, "used7": 10, "reset": r7},
                {"t": 5000, "acct": "A", "used5": 40, "reset5": 18000, "used7": 15, "reset": r7},
                {"t": 20000, "acct": "A", "used5": 0, "reset5": 36000, "used7": 15, "reset": r7},
                {"t": 25000, "acct": "A", "used5": 60, "reset5": 36000, "used7": 23, "reset": r7},
            ],
            "codex": [],
        }
        with mock.patch.dict(SAMPLES, samples, clear=True):
            doc = run_write()
        self.assertEqual(set(doc["k75"]), {"max5x"})
        st = doc["k75"]["max5x"]
        self.assertEqual(st["n"], 2)
        self.assertAlmostEqual(st["value"], 0.13, places=6)
        self.assertAlmostEqual(st["lo"], 0.1258333333, places=6)
        self.assertAlmostEqual(st["hi"], 0.1325, places=6)

    def test_write_fits_k75_ratio_crosscheck_t123(self):
        # Max 5x: five 40/5.2 windows + five 60/8.4 windows -> k75 .136, p10/p90 .13/.14.
        # Pro: 50/6.2 -> k75 .124. Both fit ratios are .5/.068 = 7.35, band .476/.068..5236/.068 = 7.00..7.70.
        rows = {"claude": [], "codex": []}
        for acct, windows in (("A", [(40, 5.2)] * 5 + [(60, 8.4)] * 5), ("B", [(50, 6.2)])):
            for i, (d5, d7) in enumerate(windows):
                reset5 = (i + 1) * 6 * 3600
                rows["claude"].extend([
                    {"t": reset5 - 3600, "acct": acct, "used5": 0, "reset5": reset5, "used7": 0, "reset": 900_000},
                    {"t": reset5 - 60, "acct": acct, "used5": d5, "reset5": reset5, "used7": d7, "reset": 900_000},
                ])

        def fit_t123(ivs, **kw):
            if ivs and ivs[0][1] in ("A", "B"):
                acct = ivs[0][1]
                row = (0.5, 0.476, 0.5236) if ivs[0][0] == "5h" else (0.068, 0.068, 0.068)
                return {FAMILY[acct]: row}, 0.0, len(ivs), {}, 0.0
            return fake_fit(ivs, **kw)

        recs = [(1000.0, "opus", "s1", (), 1.0, "A"), (1000.0, "haiku", "s2", (), 1.0, "B")]
        with mock.patch.dict(SAMPLES, rows, clear=True), mock.patch("builtins.print") as printed:
            doc = run_write(usage=(recs, {}), fit=fit_t123)
        self.assertAlmostEqual(doc["k75"]["max5x"]["value"], 0.136, places=9)
        self.assertAlmostEqual(doc["k75"]["max5x"]["lo"], 0.13, places=9)
        self.assertAlmostEqual(doc["k75"]["max5x"]["hi"], 0.14, places=9)
        self.assertAlmostEqual(doc["k75"]["pro"]["value"], 0.124, places=9)
        self.assertEqual([c.args[0] for c in printed.call_args_list], [
            "max5x: k75 0.136 ratio_of 1/R 7.35 [7.00..7.70]",
            "pro: k75 0.124 ratio_of 1/R 7.35 [7.00..7.70] OUTSIDE (1/k=8.06)",
        ])

    def test_antigravity_group_and_borrowed_hydrogen(self):
        doc = run_write()
        gm = doc["plans"]["Gemini Models"]
        want_neon = {"n": 2, "w5": 3.4, "lo5": 3.0, "hi5": 3.8, "w7": 0.75, "lo7": 0.6, "hi7": 0.9}
        self.assertEqual(gm["gemini-4-neon"], want_neon)
        self.assertEqual(gm["gemini-4-hydrogen"], dict(want_neon, borrowed="gemini-4-neon"))
        self.assertNotIn("Claude and GPT models", doc["plans"])  # no intervals -> stays unfitted

    def test_ratio_and_spread_hand_computed(self):
        import route_log as rl
        # 3 done tasks for opus high in bounded: usd [1.0, 2.0, 4.0] -> median 2.0, p80 index int(0.8*3)=2 -> 4.0 -> spread 2.0; bench task_cost 1.0 -> ratio 2.0
        recs = [(1000.0, "opus", "s1", (), 1.0, "A"), (1000.0, "opus", "s2", (), 2.0, "A"), (1000.0, "opus", "s3", (), 4.0, "A")]
        sess = {f"s{i}": {"id": f"s{i}", "task": f"T{i}", "task_kind": "bounded", "phase": None} for i in (1, 2, 3)}
        c = "claude-opus-5-5 high claude-code @A"
        log_rows = [r for i in (1, 2, 3) for r in (rl.dispatch_row(i, f"T{i}", "bounded", c), rl.outcome_row(i + 10, f"T{i}", c, "done"))]
        tc = [{"model": "claude-opus-5-5", "effort": "high", "harness": "any", "source": "arena-agent-steering", "usd": 1.0, "per": "task"}]
        doc = run_write(usage=(recs, sess), log_rows=log_rows, task_cost=tc)
        self.assertEqual(doc["ratio"], {"value": 2.0, "n": 1})
        self.assertEqual(doc["spread"], {"value": 2.0, "n": 1})

    def test_family_entry_fields_and_values(self):
        doc = run_write()
        self.assertEqual(doc["plans"]["max5x"], {"opus": {"n": 2, "w5": 0.5, "lo5": 0.4, "hi5": 0.6, "w7": 0.1, "lo7": 0.08, "hi7": 0.12}})

    def test_plans_never_pooled(self):
        doc = run_write()
        self.assertEqual(set(doc["plans"]["pro"]), {"haiku"})  # account A's opus never enters the pro fit
        self.assertEqual(set(doc["plans"]["unknown-codex"]), {"gpt-6-luna"})  # codex keyed as quota_fit groups it today

    def test_null_where_window_has_no_fit(self):
        def fit_5h_only(ivs, **kw):
            res, rms, n, flags, sig = fake_fit(ivs, **kw)
            return ({f: v for f, v in res.items() if ivs[0][0] == "5h"}, rms, n, flags, sig)
        doc = run_write(fit=fit_5h_only)
        self.assertEqual(doc["plans"]["max5x"]["opus"]["w7"], None)
        self.assertEqual(doc["plans"]["max5x"]["opus"]["w5"], 0.5)

    def test_task_rows_priced_with_plan_weights(self):
        recs = [(1000.0, "opus", "s1", (), 2.0, "A"), (1000.0, "haiku", "s2", (), 1.0, "B")]
        sess = {"s1": {"id": "s1", "task": "T1", "task_kind": "impl", "phase": None}, "s2": {"id": "s2", "task": None}}  # s2 untagged
        doc = run_write(usage=(recs, sess))
        self.assertEqual(doc["tasks"], [{"task": "T1", "kind": "impl", "plan": "max5x", "usd": {"opus": 2.0}, "est5": 1.0}])  # 2.0 $ x 0.5 %/$

    def test_codex_task_rows_use_worker_tags_and_full_model_id(self):
        first = '[T3 Code: the agent in T3 thread "thread-1" sent this message, not the user.]\n\nTask: CodexTask\nKind: bounded\nPhase: execution'
        session = {"id": "thread-1", "first": first, "delegated": True, "child": False, "task": "stale tag", "task_kind": "wrong"}
        recs = [(1000.0, "gpt-6-luna", "codex-session", (), 0.25, "codex")]
        doc = run_write(codex=(recs, {"codex-session": session}, {}))
        self.assertEqual(doc["tasks"], [{"task": "CodexTask", "kind": "bounded", "plan": "unknown-codex", "usd": {"gpt-6-luna": 0.25}, "est5": 3.5}])

    def test_codex_tasks_use_exact_arena_cost_for_ratio_and_spread(self):
        import route_log as rl
        tasks = ["C1", "C2", "C3"]
        amounts = [0.22, 0.44, 0.66]  # median 0.44 / Arena $0.11 = 4; p80 0.66 / median 0.44 = 1.5
        recs, sessions, logs = [], {}, []
        cell = "gpt-6.2-sol low codex @codex"
        for i, (task, usd) in enumerate(zip(tasks, amounts), 1):
            key = f"codex-session-{i}"
            first = f"Task: {task}\nKind: bounded\nPhase: execution"
            sessions[key] = {"id": key, "first": first, "delegated": True, "child": False}
            recs.append((1000.0 + i, "gpt-6.2-sol", key, (), usd, "codex"))
            logs += [rl.dispatch_row(i, task, "bounded", cell), rl.outcome_row(i + 10, task, cell, "done")]
        doc = run_write(codex=(recs, sessions, {}), log_rows=logs,
                        arena_cost=[{"model": "gpt-6.2-sol", "effort": "low", "cost_p50_usd": 0.11}])
        self.assertEqual(doc["ratio"], {"value": 4.0, "n": 1})
        self.assertEqual(doc["spread"], {"value": 1.5, "n": 1})


if __name__ == "__main__":
    unittest.main()
