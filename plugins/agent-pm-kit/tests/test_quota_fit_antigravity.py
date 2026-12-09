"""Checks Antigravity group/window fitting with priced-turn fixtures.

Intervals have hand-written expected values; no expectation comes from the fitter.

Reads: skills/delegation-orchestrator/scripts (quota_fit, quota_lib)
Default: read-only
"""
import contextlib, io, os, sys, unittest
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import quota_fit as qf  # noqa: E402
import quota_lib as q  # noqa: E402


class AntigravitySpend(unittest.TestCase):
    def test_load_spend_keeps_priced_t3_turns_and_counts_unpriced(self):
        records = [
            (1000, "gemini-4-neon", "t1", (), 0.25, "Gemini Models"),
            (1060, "gemini-carbon", "t2", (), None, "Gemini Models"),
            (1120, q.NO_TURN, "t3", (), None, "Gemini Models"),
        ]
        unpriced = {}
        provider = lambda since: (records, {}, {})
        with mock.patch.dict(q.PLATFORM_USAGE, {"antigravity": provider}):
            spend = q.load_spend(0, "antigravity", unpriced=unpriced)
        self.assertEqual(spend, {"Gemini Models": {(16, "gemini-4-neon"): 0.25}})
        self.assertEqual(unpriced, {"gemini-carbon": 1, q.NO_TURN: 1})

    def test_cli_fits_each_group_and_both_windows_through_shared_fit(self):
        t0, t1 = 1000, 1600
        rows = [
            {"t": t0, "acct": "Gemini Models", "used5": 0, "reset5": 3000, "used7": 0, "reset": 5000},
            {"t": t1, "acct": "Gemini Models", "used5": 12, "reset5": 3000, "used7": 24, "reset": 5000},
            {"t": t0, "acct": "Claude and GPT models", "used5": 0, "reset5": 3000, "used7": 0, "reset": 5000},
            {"t": t1, "acct": "Claude and GPT models", "used5": 5, "reset5": 3000, "used7": 15, "reset": 5000},
        ]
        spend = {
            "Gemini Models": {(16, "gemini-4-neon"): 2.0},
            "Claude and GPT models": {(16, "claude-opus-5-5"): 1.25},
        }
        seen = []

        def fit(ivs, with_flags=False, exclude=()):
            seen.append((ivs, exclude))
            return {"fixture-model": (0.5, 0.25, 0.75)}, 0.1, len(ivs), {}, 0.1

        out = io.StringIO()
        with mock.patch("sys.argv", ["quota_fit.py", "--platform", "antigravity", "--window", "600"]), \
                mock.patch.object(q, "configure"), mock.patch.object(q, "load_meters", return_value=rows), \
                mock.patch.object(q, "load_spend", return_value=spend), mock.patch.object(q, "fit", side_effect=fit), \
                contextlib.redirect_stdout(out):
            qf.main()

        want = [
            [(t0, t1, {"gemini-4-neon": 2.0}, 12)],
            [(t0, t1, {"claude-opus-5-5": 1.25}, 5)],
            [(t0, t1, {"gemini-4-neon": 2.0}, 24)],
            [(t0, t1, {"claude-opus-5-5": 1.25}, 15)],
        ]
        self.assertEqual([ivs for ivs, _ in seen], want)
        self.assertTrue(all(exclude == ("other",) for _, exclude in seen))
        for group in ("Gemini Models", "Claude and GPT models"):
            self.assertIn(f"== {group} (5h quota): 1 intervals", out.getvalue())
            self.assertIn(f"== {group} (weekly quota): 1 intervals", out.getvalue())

    def test_empty_fit_is_reported(self):
        out = io.StringIO()
        a = type("Args", (), {"variants": False, "exclude": "other", "lsq": False})()
        with mock.patch.object(q, "fit", return_value=({}, 0.0, 0, {}, 0.0)), contextlib.redirect_stdout(out):
            qf.fit_print(a, [])
        self.assertEqual(out.getvalue(), "no fit: 0 usable intervals\n")

    def test_by_hour_rejects_window_platforms(self):
        err = io.StringIO()
        with mock.patch("sys.argv", ["quota_fit.py", "--platform", "antigravity", "--by-hour"]), \
                contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as cm:
            qf.main()
        self.assertEqual(cm.exception.code, 2)
        self.assertIn("--by-hour does not support window platforms", err.getvalue())


if __name__ == "__main__":
    unittest.main()
