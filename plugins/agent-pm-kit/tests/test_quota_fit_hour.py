# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""quota_numeric.fit_by_hour + quota_fit.hour_verdict on synthetic intervals whose hour effect is known.
Expectations are hand-derived from the generating weights, never by calling the code under test.

Reads: skills/delegation-orchestrator/scripts (quota_numeric, quota_fit)
Default: read-only
"""
import os, random, sys, unittest

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import quota_numeric as qn  # noqa: E402
import quota_fit as qf  # noqa: E402

W = {"opus": 0.5, "haiku": 0.1}  # true %/$
# Every hour gets the same 6 spend patterns -> equal spend per hour -> the spend-weighted mean of the true factors is their plain mean:
# 22 x 1 + 1.5 + 0.5 = 24 -> mean 1, so the normalised factors equal the true ones and w equals W.
PATTERNS = [(4.0, 2.0), (2.0, 10.0), (6.0, 0.0), (1.0, 6.0), (3.0, 3.0), (5.0, 8.0)]
TRUE_M = {h: 1.0 for h in range(24)} | {2: 1.5, 14: 0.5}


def synth(m, noise=None):
    ivs, hours = [], []
    for h in range(24):
        for k, (o, hk) in enumerate(PATTERNS):
            du = m[h] * (W["opus"] * o + W["haiku"] * hk)
            ivs.append((0, 1800, {"opus": o, "haiku": hk}, du + (noise() if noise else 0.0)))
            hours.append(h)
    return ivs, hours


class ByHour(unittest.TestCase):
    def test_recovers_known_effect(self):
        ivs, hours = synth(TRUE_M)
        r = qn.fit_by_hour(ivs, hours, boots=20, prior_n=0)
        for h, want in TRUE_M.items():
            self.assertAlmostEqual(r["hours"][h][1], want, places=5)
            self.assertEqual(r["hours"][h][4], 6)
        self.assertAlmostEqual(r["hours"][2][5], sum(o + hk for o, hk in PATTERNS))  # $ of the hour = 50
        for f, w in W.items():
            self.assertAlmostEqual(r["w"][f][0], w, places=5)

    def test_shrinkage_pulls_sparse_hour_to_one(self):
        ivs, hours = synth({h: 1.0 for h in range(24)})
        ivs = [iv for iv, h in zip(ivs, hours) if h != 7]
        hours = [h for h in hours if h != 7]
        ivs.append((0, 1800, {"opus": 4.0, "haiku": 2.0}, 3.0 * 2.2))  # hour 7 = one interval, true factor 3 (pred at factor 1 = 0.5 x 4 + 0.1 x 2 = 2.2)
        hours.append(7)
        r0 = qn.fit_by_hour(ivs, hours, boots=20, prior_n=0)
        r1 = qn.fit_by_hour(ivs, hours, boots=20, prior_n=1)
        self.assertEqual(r1["hours"][7][4], 1)
        self.assertGreater(r0["hours"][7][1], 2.5)  # unshrunk: near 3 (normalisation moves it a little)
        self.assertTrue(1.0 < r1["hours"][7][1] < r0["hours"][7][1] - 0.5)

    def test_empty_hours_none(self):
        ivs, hours = synth(TRUE_M)
        keep = [i for i, h in enumerate(hours) if h < 12]
        r = qn.fit_by_hour([ivs[i] for i in keep], [hours[i] for i in keep], boots=10)
        self.assertTrue(all(r["hours"][h] is None for h in range(12, 24)))

    def test_no_effect_noise_verdict(self):
        rnd = random.Random(7)
        ivs, hours = synth({h: 1.0 for h in range(24)}, noise=lambda: rnd.uniform(-0.5, 0.5))
        r = qn.fit_by_hour(ivs, hours, boots=200)
        self.assertEqual(qf.hour_verdict(r["hours"]), "verdict: no hour differs beyond noise (every simultaneous 80 % band includes 1.0)")

    def test_strong_effect_noise_verdict(self):
        rnd = random.Random(7)
        ivs, hours = synth({h: 1.0 for h in range(24)} | {2: 2.0, 14: 0.4}, noise=lambda: rnd.uniform(-0.2, 0.2))
        v = qf.hour_verdict(qn.fit_by_hour(ivs, hours, boots=200)["hours"])
        self.assertIn("cheaper than average, more $ per %: 14;", v)
        self.assertTrue(v.endswith("dearer: 02"))

    def test_verdict_text(self):
        row = lambda h, lo, hi: (h, 1.0, lo, hi, 3, 1.0, lo, hi)
        hs = [None] * 24
        hs[3], hs[9], hs[10] = row(3, 0.6, 0.9), row(9, 1.1, 1.4), row(10, 0.9, 1.1)
        self.assertEqual(qf.hour_verdict(hs), "verdict (simultaneous 80 % band excludes 1): cheaper than average, more $ per %: 03; dearer: 09")


if __name__ == "__main__":
    unittest.main()
