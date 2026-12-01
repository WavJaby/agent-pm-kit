"""quota_status.py mode: §2 table rows (Hold5h from the 5 h forecast) and the §2.1 policy applied over them, on hand-built usage-log fixtures; the printed line parsed by the pace hook's own parser.

Expected values are derived by hand from the fixture numbers (comments next to each), never by calling the code under test.
Reads: skills/delegation-orchestrator/scripts/quota_status.py, hooks/pace.mjs (node)
Default: read-only (temp HOME only)
"""
import json, os, subprocess, sys, tempfile, time, unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts")
sys.path.insert(0, SCRIPTS)
import quota_pool as qpool  # noqa: E402
import quota_report as qr  # noqa: E402
import quota_status as qs  # noqa: E402

NOW = 1_800_000_000
H = 3600
CFG = {k: v["value"] for k, v in json.load(open(os.path.join(ROOT, "skills", "delegation-orchestrator", "config.defaults.json"), encoding="utf-8")).items()}
EARLY = CFG["mode.hold5h_early_h"]


def rows(acct="a", u5_hour_ago=78, used5=88, left5_h=2.0, used7=52, used7_day_ago=30, left7_h=26.8):
    """Incident shape (a pro-plan burn account, 2026-12-02) by default.
    5 h: 78 -> 88 over the last hour = 10 %/h; 12 % left runs out in 1.2 h; reset in 2.0 h -> out 0.8 h early.
    7 d: 30 -> 52 over 24 h = 0.917 %/h; need = 48 / 26.8 = 1.79 %/h; ratio 0.51 < sprint_ratio 0.7; linear = 100 x (168 - 26.8) / 168 = 84.0, ahead -32 (no Savings)."""
    r5, r7 = NOW + left5_h * H, NOW + left7_h * H
    return [{"t": NOW - 24 * H, "acct": acct, "used5": 5, "reset5": NOW - 20 * H, "used7": used7_day_ago, "reset": r7},
            {"t": NOW - H, "acct": acct, "used5": u5_hour_ago, "reset5": r5, "used7": used7 - 1, "reset": r7},
            {"t": NOW, "acct": acct, "used5": used5, "reset5": r5, "used7": used7, "reset": r7}]


def status(policy, cfg=CFG, **kw):
    fc = {f["quota"]: f for f in qpool.forecasts(rows(**kw), ["a"], qr.RATE_S)}
    return qs.account(fc.get("5h"), fc["7d"], NOW, policy, cfg)


class Table(unittest.TestCase):
    def test_incident_holds_on_every_policy_but_unlimited(self):
        for pol in ("pace", "catch-up", "burn"):
            s = status(pol)
            self.assertEqual((s["mode"], s["table"]), ("Hold5h", "Hold5h"), pol)
            self.assertAlmostEqual(s["early5"], 0.8, places=6)  # 2.0 h - 12 % / 10 %/h
            self.assertIn("5h runs out 0.8 h before its reset", s["why"])
        s = status("unlimited")
        self.assertEqual((s["mode"], s["table"]), ("Sprint", "Hold5h"))
        self.assertTrue(s["why"].startswith("unlimited; table Hold5h: "))

    def test_hold5h_threshold_edge(self):
        self.assertEqual(status("pace", cfg={**CFG, "mode.hold5h_early_h": 0.8})["mode"], "Hold5h")  # 0.8 >= 0.8
        self.assertEqual(status("pace", cfg={**CFG, "mode.hold5h_early_h": 0.81})["mode"], "Sprint")  # below the margin -> 7 d rows: ratio 0.51

    def test_5h_rates(self):
        s = status("pace")
        self.assertAlmostEqual(s["rate5"], 10.0)  # 78 -> 88 in 1 h
        self.assertAlmostEqual(s["need5"], 6.0)  # 12 % / 2.0 h
        self.assertAlmostEqual(s["ratio5"], 10 / 6)

    def test_5h_fine_follows_7d(self):
        fine = dict(u5_hour_ago=86)  # 2 %/h: 12 % lasts 6 h > 2.0 h to the reset
        self.assertEqual(status("burn", **fine)["mode"], "Sprint")  # table Sprint (ratio 0.51)
        self.assertEqual(status("pace", **fine)["mode"], "Sprint")
        self.assertIsNone(status("pace", **fine)["early5"])
        normal = dict(fine, used7_day_ago=12)  # 40 % in 24 h = 1.667 %/h; ratio = 1.667 / 1.79 = 0.93: Normal; linear 84.0, ahead -32
        self.assertEqual(status("pace", **normal)["mode"], "Normal")
        s = status("burn", **normal)
        self.assertEqual(s["mode"], "Sprint")  # burn: the 7 d window resets early, so its ratio does not pace it
        self.assertTrue(s["why"].startswith("burn; table Normal: "))

    def test_savings_skipped_by_burn_and_unlimited_kept_by_pace(self):
        sav = dict(u5_hour_ago=86, used7=95, used7_day_ago=30)  # 65 % in 24 h = 2.71 %/h; need 5 / 26.8 = 0.19; ratio 14.5 > 1.3
        self.assertEqual(status("pace", **sav)["mode"], "Savings")
        self.assertEqual(status("catch-up", **sav)["mode"], "Savings")  # ahead +11 >= 0: catch-up is pace
        for pol in ("burn", "unlimited"):
            s = status(pol, **sav)
            self.assertEqual(s["mode"], "Sprint", pol)
            self.assertTrue(s["why"].startswith(f"{pol}; table Savings: ratio "), s["why"])

    def test_catch_up_sprints_only_below_linear(self):
        normal = dict(u5_hour_ago=86, used7_day_ago=12)  # Normal, ahead -32 (see above)
        self.assertEqual(status("catch-up", **normal)["mode"], "Sprint")
        ahead = dict(u5_hour_ago=86, used7=86, used7_day_ago=50, left7_h=40)  # linear = 100 x 128 / 168 = 76.2, ahead +9.8 (< 10: no Savings); 36 % / 24 h = 1.5 %/h, need 14 / 40 = 0.35, ratio 4.3: Savings
        self.assertEqual(status("catch-up", **ahead)["mode"], "Savings")

    def test_stop_only_at_the_real_limits(self):
        for pol in ("pace", "catch-up", "burn", "unlimited"):
            self.assertEqual(status(pol, used5=100, u5_hour_ago=90)["mode"], "Stop", pol)
            self.assertEqual(status(pol, used7=100, used7_day_ago=80, u5_hour_ago=86)["mode"], "Stop", pol)
        self.assertEqual(status("unlimited", used5=99, u5_hour_ago=70)["mode"], "Sprint")  # 29 %/h: 1 % lasts 2 min, reset in 2 h -> Hold5h in the table, ignored

    def test_no_hold_without_a_live_5h_forecast(self):
        self.assertIsNone(status("pace", left5_h=-0.1)["early5"])  # reset passed, no reading since: expired, never a hold
        fc7 = next(f for f in qpool.forecasts(rows(), ["a"], qr.RATE_S) if f["quota"] == "7d")
        self.assertEqual(qs.account(None, fc7, NOW, "pace", CFG)["mode"], "Sprint")  # no 5 h reading at all (a platform without one)

    def test_unknown_policy_reads_as_table(self):
        self.assertEqual(status("bogus", u5_hour_ago=86, used7=95, used7_day_ago=30)["mode"], "Savings")


class Printed(unittest.TestCase):
    """quota_status.py's real output under a temp HOME, read back by hooks/pace.mjs summarize(): the parser and the printer stay in step."""

    def test_pace_parser_reads_applied_mode_and_5h_forecast(self):
        accts = {"aaaa00000001": "burn", "bbbb00000002": "burn", "cccc00000003": "unlimited"}
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            st = os.path.join(home, ".agent-pm-kit")
            os.makedirs(st)
            now = int(time.time())
            shift = lambda rs: [{**r, "t": r["t"] - NOW + now, "reset5": r["reset5"] - NOW + now, "reset": r["reset"] - NOW + now} for r in rs]
            log = shift(rows("aaaa00000001")) + shift(rows("bbbb00000002", u5_hour_ago=86, used7=95)) + shift(rows("cccc00000003"))
            with open(os.path.join(st, "usage-log.jsonl"), "w", encoding="utf-8") as f:
                f.writelines(json.dumps(r) + "\n" for r in sorted(log, key=lambda r: r["t"]))
            with open(os.path.join(st, "accounts.json"), "w", encoding="utf-8") as f:
                json.dump({"accounts": {k: {"policy": p, "plan": "pro"} for k, p in accts.items()}}, f)
            env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")}
            env.update(HOME=home, USERPROFILE=home)
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "quota_status.py")], env=env, capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(r.returncode, 0, r.stderr)
        js = "import { summarize } from './hooks/pace.mjs'; let t = ''; process.stdin.on('data', (d) => (t += d)).on('end', () => process.stdout.write(JSON.stringify(summarize('', t.replace(/\\r\\n/g, '\\n')).accts)));"  # the hook's run() strips CRLF the same way
        p = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, input=r.stdout, capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        got = json.loads(p.stdout)
        self.assertEqual({k: v["mode"] for k, v in got.items()}, {"aaaa00000001": "Hold5h", "bbbb00000002": "Sprint", "cccc00000003": "Sprint"}, r.stdout)
        self.assertEqual(got["aaaa00000001"]["st5"], "out")
        self.assertEqual(got["aaaa00000001"]["use"], "5h 88% 7d 52%")
        self.assertIn("burn; table Savings: ", r.stdout)  # bbbb00000002: printed mode differs from the table row -> both named
        self.assertIn("unlimited; table Hold5h: ", r.stdout)


if __name__ == "__main__":
    unittest.main()
