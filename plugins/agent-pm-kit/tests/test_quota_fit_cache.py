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
FAMILY = {"A": "opus", "B": "haiku", "codex": "gpt-6-luna"}  # the fixture family of each account's intervals
FIT = {  # family -> (w, lo, hi) per window, the mock's fit result
    "5h": {"opus": (0.5, 0.4, 0.6), "haiku": (0.2, 0.15, 0.25), "gpt-6-luna": (14.0, 13.0, 15.0)},
    "7d": {"opus": (0.1, 0.08, 0.12), "haiku": (0.05, 0.04, 0.06), "gpt-6-luna": (1.5, 1.4, 1.6)},
}
SAMPLES = {  # platform -> rows; intervals mock = one interval per row, so n = row count
    "claude": [{"t": 1000, "acct": "A"}, {"t": 2000, "acct": "A"}, {"t": 1500, "acct": "B"}],
    "codex": [{"t": 1200, "acct": "codex"}],
}


def fake_intervals(rows, spend, quota, window=1800, **kw):
    return [(quota, r["acct"]) for r in rows]


def fake_fit(ivs, with_flags=False, exclude=(), **kw):
    fams = {FAMILY[acct] for _, acct in ivs}
    quota = ivs[0][0] if ivs else "5h"
    res = {f: FIT[quota][f] for f in fams} if ivs else {}
    return res, 0.0, len(ivs), {}, 0.0


def run_write(usage=([], {}), fit=fake_fit):
    a = argparse.Namespace(window=1800, exclude="other")
    patches = [
        mock.patch.object(q, "policies", return_value=POLICY),
        mock.patch.object(q, "detected_plans", return_value={}),
        mock.patch.object(q, "load_samples", side_effect=lambda since=0, platform="claude", **kw: SAMPLES[platform]),
        mock.patch.object(q, "load_spend", return_value={}),
        mock.patch.object(q, "intervals", side_effect=fake_intervals),
        mock.patch.object(q, "fit", side_effect=fit),
        mock.patch.object(q, "load_usage", return_value=usage),
    ]
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "fits.json")
        for p in patches:
            p.start()
        try:
            qf.write_fits(a, 0, float("inf"), path=path)
        finally:
            for p in patches:
                p.stop()
        with open(path, encoding="utf-8") as f:
            return json.load(f)


class WriteFits(unittest.TestCase):
    def test_shape_and_plan_keys(self):
        doc = run_write()
        self.assertEqual(set(doc), {"written", "window", "plans", "tasks"})
        self.assertEqual(doc["window"], 1800)
        self.assertIsInstance(doc["written"], int)
        self.assertEqual(set(doc["plans"]), {"max5x", "pro", "unknown-codex"})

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


if __name__ == "__main__":
    unittest.main()
