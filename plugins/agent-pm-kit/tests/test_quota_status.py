"""quota_status.py mode: §2 table rows (Hold5h from the 5 h forecast) and the §2.1 policy applied over them, on hand-built usage-log fixtures; the printed line parsed by the pace hook's own parser.

Expected values are derived by hand from the fixture numbers (comments next to each), never by calling the code under test.
Reads: skills/delegation-orchestrator/scripts/quota_status.py, hooks/pace.mjs (node)
Default: read-only (temp HOME only)
"""
import hashlib, json, os, subprocess, sys, tempfile, time, unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts")
sys.path.insert(0, SCRIPTS)
import quota_lib as q  # noqa: E402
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


def status(policy, cfg=CFG, even=False, **kw):
    fc = {f["quota"]: f for f in qpool.forecasts(rows(**kw), ["a"], qr.RATE_S)}
    return qs.account(fc.get("5h"), fc["7d"], NOW, policy, cfg, even=even)


class Table(unittest.TestCase):
    def test_incident_holds_on_every_policy_but_unlimited(self):
        for pol in ("pace", "burn"):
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
        behind = dict(fine, used7_day_ago=12)  # 40 % in 24 h = 1.667 %/h; ratio = 1.667 / 1.79 = 0.93 (Normal band) but linear 84.0, ahead -32 <= -10
        self.assertEqual(status("pace", **behind)["mode"], "Sprint")
        normal = dict(fine, used7_day_ago=39, left7_h=80)  # 13 % / 24 h = 0.542 %/h; need 48 / 80 = 0.6; ratio 0.90; linear 100 x 88 / 168 = 52.4, ahead -0.4
        self.assertEqual(status("pace", **normal)["mode"], "Normal")
        s = status("burn", **normal)
        self.assertEqual(s["mode"], "Sprint")  # burn: the 7 d window resets early, so its ratio does not pace it
        self.assertTrue(s["why"].startswith("burn; table Normal: "))

    def test_savings_skipped_by_burn_and_unlimited_kept_by_pace(self):
        sav = dict(u5_hour_ago=86, used7=95, used7_day_ago=30)  # 65 % in 24 h = 2.71 %/h; need 5 / 26.8 = 0.19; ratio 14.5 > 1.3
        self.assertEqual(status("pace", **sav)["mode"], "Savings")
        for pol in ("burn", "unlimited"):
            s = status(pol, **sav)
            self.assertEqual(s["mode"], "Sprint", pol)
            self.assertTrue(s["why"].startswith(f"{pol}; table Savings: ratio "), s["why"])

    def test_unknown_stored_policy_reads_as_the_table_row(self):
        """No shim: a stored name outside POLICIES is returned as stored and keeps the table row (apply_policy). Fixture `normal` of test_5h_fine_follows_7d: table Normal, so an unknown name reads Normal, as pace does."""
        self.assertEqual(q.policy_of({"a": {"policy": "nope"}}, "a", NOW), "nope")
        self.assertEqual(status("nope", u5_hour_ago=86, used7_day_ago=39, left7_h=80)["mode"], "Normal")

    def test_linear_position_without_a_rate(self):
        """Sprint mirrors the Savings ahead clause and holds without a 7 d rate; keep only near the linear share. 63 h left -> linear 100 x 105 / 168 = 62.5."""
        fc7 = lambda used, left_h: {"used": used, "reset": NOW + left_h * H, "rate": None}  # noqa: E731  no rate: a window too young for one
        s = qs.account(None, fc7(5, 63), NOW, "pace", CFG)  # after an early reset: used7 5, ahead -57.5, need 95 / 63 = 1.51 %/h
        self.assertEqual((s["mode"], s["ratio"]), ("Sprint", None))
        self.assertAlmostEqual(s["ahead"], -57.5)
        self.assertEqual(qs.account(None, fc7(0, 167.9), NOW, "pace", CFG)["mode"], "keep")  # window start: linear 0.06, ahead ~0
        self.assertEqual(qs.account(None, fc7(74.5, 63), NOW, "pace", CFG)["mode"], "Savings")  # ahead +12 >= 10

    def test_reset_at_paces_toward_the_early_reset_hold5h_still_holds(self):
        """Incident account (pro, formerly burn), manager resets early in 5 h. Window start = reset - 168 h = NOW - 141.2 h; linear = 100 x 141.2 / 146.2 = 96.6."""
        fc = {f["quota"]: f for f in qpool.forecasts(rows(), ["a"], qr.RATE_S)}
        s = qs.account(fc["5h"], fc["7d"], NOW, "pace", CFG, reset_at=NOW + 5 * H)
        self.assertEqual(s["mode"], "Hold5h")  # the 5 h forecast still runs out 0.8 h early
        self.assertAlmostEqual(s["left"], 5.0)
        self.assertAlmostEqual(s["need"], 48 / 5)
        self.assertAlmostEqual(s["linear"], 100 * 141.2 / 146.2)
        fine = {f["quota"]: f for f in qpool.forecasts(rows(u5_hour_ago=86), ["a"], qr.RATE_S)}
        self.assertEqual(qs.account(fine["5h"], fine["7d"], NOW, "pace", CFG, reset_at=NOW + 5 * H)["mode"], "Sprint")  # ratio 0.917 / 9.6 = 0.1

    def test_reset_at_and_reset_ended_burn_expire_by_time_or_window(self):
        r7 = NOW + 26.8 * H
        entry = {"reset_at": NOW + 5 * H, "reset_ref": r7, "policy": "burn", "policy_until": r7, "policy_end": "7d_reset"}
        pol = {"a": dict(entry)}
        self.assertEqual((q.reset_at_of(pol, "a", NOW), q.policy_of(pol, "a", NOW)), (NOW + 5 * H, "burn"))  # readers: time rule
        self.assertEqual(q.reset_at_of(pol, "a", NOW + 5 * H), None)  # its time passed
        self.assertEqual(q.policy_of(pol, "a", r7), "pace")  # the reset time passed without a newer reading
        self.assertFalse(q.end_at_window_reset(pol, {"a": {"used": 52, "reset": r7 + q.RESET_JITTER_S}}))  # resets_at jitter is the same window: nothing written
        self.assertEqual(pol, {"a": entry})
        early = NOW + 3 * H + 168 * H  # reset 3 h from now: used7 94 -> 3, the new window ends a week later
        self.assertTrue(q.end_at_window_reset(pol, {"a": {"used": 3, "reset": early}}))  # the writer drops both; the entry was nothing else
        self.assertEqual(pol, {})
        self.assertEqual((q.reset_at_of(pol, "a", NOW + 3 * H), q.policy_of(pol, "a", NOW + 3 * H)), (None, "pace"))
        pol = {"a": {"reset_at": NOW + 5 * H}, "b": {"policy": "burn"}}  # reset-at set before any reading; b not window-bound
        self.assertTrue(q.end_at_window_reset(pol, {"a": {"used": 52, "reset": r7}, "b": {"used": 3, "reset": early}}))
        self.assertEqual(pol, {"a": {"reset_at": NOW + 5 * H, "reset_ref": r7}, "b": {"policy": "burn"}})
        self.assertFalse(q.end_at_window_reset(pol, {}))  # no reading: nothing to decide

    def test_stop_only_at_the_real_limits(self):
        for pol in ("pace", "burn", "unlimited", "stop"):
            self.assertEqual(status(pol, used5=100, u5_hour_ago=90)["mode"], "Stop", pol)
            self.assertEqual(status(pol, used7=100, used7_day_ago=80, u5_hour_ago=86)["mode"], "Stop", pol)
        self.assertEqual(status("unlimited", used5=99, u5_hour_ago=70)["mode"], "Sprint")  # 29 %/h: 1 % lasts 2 min, reset in 2 h -> Hold5h in the table, ignored

    def test_no_hold_without_a_live_5h_forecast(self):
        self.assertIsNone(status("pace", left5_h=-0.1)["early5"])  # reset passed, no reading since: expired, never a hold
        fc7 = next(f for f in qpool.forecasts(rows(), ["a"], qr.RATE_S) if f["quota"] == "7d")
        self.assertEqual(qs.account(None, fc7, NOW, "pace", CFG)["mode"], "Sprint")  # no 5 h reading at all (a platform without one)

    def test_unknown_policy_reads_as_table(self):
        self.assertEqual(status("bogus", u5_hour_ago=86, used7=95, used7_day_ago=30)["mode"], "Savings")


class Stop(unittest.TestCase):
    def test_stop_is_stop_on_every_row(self):
        for kw in ({}, dict(u5_hour_ago=86, used7=95), dict(used5=100, u5_hour_ago=90)):  # Hold5h row, Savings row, a real limit
            s = status("stop", **kw)
            self.assertEqual(s["mode"], "Stop", kw)
            self.assertTrue(s["why"].startswith("stop; table "), kw)
        self.assertEqual(qs.apply_policy("stop", ("Normal", "ratio 1.00")), ("Stop", "stop; table Normal: ratio 1.00"))
        self.assertEqual(qs.apply_policy("stop", ("Stop", "used7 100")), ("Stop", "stop; table Stop: used7 100"))

    def test_stop_with_even_end_reads_pace_at_ahead_zero(self):
        # reset 84 h ahead of NOW: even share = 100 x 84 / 168 = 50.0 %; 5 h fine (86 % an hour ago: 2 %/h, 12 % left lasts 6 h > 2 h)
        fine = dict(u5_hour_ago=86, left7_h=84)
        self.assertEqual(status("stop", used7=51, even=True, **fine)["mode"], "Stop")  # ahead +1: still stop
        s = status("stop", used7=50, even=True, **fine)  # ahead 0.0: the stop has ended
        self.assertEqual((s["ahead"], s["policy"]), (0.0, "pace"))
        self.assertNotEqual(s["mode"], "Stop")
        self.assertFalse(s["why"].startswith("stop"))
        self.assertEqual(status("stop", used7=50, **fine)["policy"], "stop")  # without the even end the policy is never read as pace


class EndRules(unittest.TestCase):
    """quota_lib's even share and the sampler's two ends (stop's even rate, the 7 d window reset) on hand-built entries."""

    def test_even_share_measured_to_the_reset_or_reset_at(self):
        self.assertEqual(q.even_share(NOW + 84 * H, NOW), 50.0)  # 84 of 168 h elapsed
        self.assertAlmostEqual(q.even_share(NOW + 84 * H, NOW, reset_at=NOW + 42 * H), 100 * 84 / 126)  # window start NOW - 84 h; reset_at 126 h after it
        self.assertIsNone(q.even_share(None, NOW))

    def test_stop_even_ends_at_ahead_zero_not_before(self):
        r = NOW + 84 * H
        pol = {"a": {"policy": "stop", "policy_until": NOW + 7 * 86400, "policy_end": "even", "plan": "max5x"}}
        self.assertTrue(q.stop_even(pol, "a"))
        self.assertFalse(q.stop_even(pol, "b"))
        self.assertFalse(q.end_at_even_rate(pol, {"a": {"used": 51, "reset": r}}, NOW))  # ahead +1: kept
        self.assertEqual(pol["a"]["policy"], "stop")
        self.assertTrue(q.end_at_even_rate(pol, {"a": {"used": 50, "reset": r}}, NOW))  # ahead 0: policy, policy_until, policy_end dropped; the rest stays
        self.assertEqual(pol, {"a": {"plan": "max5x"}})

    def test_even_end_measured_toward_reset_at_in_force(self):
        r = NOW + 84 * H
        pol = {"a": {"policy": "stop", "policy_until": r, "policy_end": "even"}}
        self.assertFalse(q.end_at_even_rate(pol, {"a": {"used": 60, "reset": r}}, NOW))  # provider reset: share 50, ahead +10
        pol = {"a": {"policy": "stop", "policy_until": r, "policy_end": "even", "reset_at": NOW + 42 * H}}
        self.assertTrue(q.end_at_even_rate(pol, {"a": {"used": 60, "reset": r}}, NOW))  # toward reset_at: share 66.7, ahead -6.7

    def test_even_end_needs_a_reading_with_used7(self):
        pol = {"a": {"policy": "stop", "policy_until": NOW + 7 * 86400, "policy_end": "even"}}
        self.assertFalse(q.end_at_even_rate(pol, {}, NOW))  # no reading: nothing to decide
        self.assertFalse(q.end_at_even_rate(pol, {"a": {"used": None, "reset": NOW + 84 * H}}, NOW))  # newest row lacks used7
        self.assertEqual(pol["a"]["policy"], "stop")

    def test_stop_even_also_ends_at_its_7d_reset(self):
        r7 = NOW + 84 * H
        pol = {"a": {"policy": "stop", "policy_until": r7, "policy_end": "even"}}
        self.assertFalse(q.end_at_window_reset(pol, {"a": {"used": 90, "reset": r7 + q.RESET_JITTER_S}}))  # same window
        self.assertTrue(q.end_at_window_reset(pol, {"a": {"used": 3, "reset": r7 + 168 * H}}))  # window reset: dropped whole
        self.assertEqual(pol, {})
        self.assertTrue(q.window_bound({"policy_end": "even"}))
        self.assertFalse(q.window_bound({"policy": "stop"}))


class Falling(unittest.TestCase):
    def test_negative_rate_keeps_sign_no_ratio(self):
        # used 40, reset in 10 h: need = 60 / 10 = 6.0 %/h; rate -0.5 -> ratio None
        self.assertEqual(qs.per_hour({"used": 40, "reset": NOW + 36000, "rate": -0.5}, NOW), (-0.5, 6.0, None, 10.0))

    def test_table_labels_falling(self):
        self.assertEqual(qs.table(10, 40, None, 0.0, 10.0, None, cfg=CFG, falling=True), ("keep", "falling: used7 went down, no rate"))
        self.assertEqual(qs.table(10, 40, None, 0.0, 10.0, None, cfg=CFG), ("keep", "no rate yet"))


class StaleDefault(unittest.TestCase):
    def test_per_platform(self):
        # claude samples every 60 s -> max(1 + 2, 5) = 5; codex and antigravity every 300 s -> 5 + 2 = 7
        self.assertEqual((qs.stale_default("claude"), qs.stale_default("codex"), qs.stale_default("antigravity")), (5.0, 7.0, 7.0))


class Series(unittest.TestCase):
    def test_stop5_no_margin(self):
        import quota_series
        self.assertEqual(quota_series.STOP5, 100)


class NoLog(unittest.TestCase):
    def test_stderr_names_log_and_setup_step(self):
        with tempfile.TemporaryDirectory() as home:
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "quota_status.py")], capture_output=True, text=True, env=dict(os.environ, HOME=home, USERPROFILE=home))
        self.assertEqual((r.returncode, r.stdout), (1, ""))
        self.assertIn("no usage log", r.stderr)
        self.assertIn("setup SKILL step 7", r.stderr)


class Printed(unittest.TestCase):
    """quota_status.py's real output under a temp HOME, read back by hooks/pace.mjs summarize(): the parser and the printer stay in step."""

    def test_pace_parser_reads_applied_mode_and_5h_forecast(self):
        work = hashlib.sha256(b"uuid-work").hexdigest()[:12]  # lib/account.mjs key of ~/.claude-work -> NAME work
        accts = {work: "burn", "bbbb00000002": "burn", "cccc00000003": "unlimited", "dddd00000004": "stop"}
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            st = os.path.join(home, ".agent-pm-kit")
            os.makedirs(st)
            os.makedirs(os.path.join(home, ".claude-work"))
            with open(os.path.join(home, ".claude-work", ".claude.json"), "w", encoding="utf-8") as f:
                json.dump({"oauthAccount": {"accountUuid": "uuid-work"}}, f)
            now = int(time.time())
            shift = lambda rs: [{**r, "t": r["t"] - NOW + now, "reset5": r["reset5"] - NOW + now, "reset": r["reset"] - NOW + now} for r in rs]
            log = shift(rows(work)) + shift(rows("bbbb00000002", u5_hour_ago=86, used7=95)) + shift(rows("cccc00000003")) + shift(rows("dddd00000004"))
            with open(os.path.join(st, "usage-log.jsonl"), "w", encoding="utf-8") as f:
                f.writelines(json.dumps(r) + "\n" for r in sorted(log, key=lambda r: r["t"]))
            with open(os.path.join(st, "accounts.json"), "w", encoding="utf-8") as f:
                json.dump({"accounts": {k: {"policy": p, "plan": "pro", **({"t3_provider": "prov_w"} if k == work else {"t3_provider": "prov_c"} if k == "cccc00000003" else {})} for k, p in accts.items()}}, f)
            env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")}
            env.update(HOME=home, USERPROFILE=home)
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "quota_status.py")], env=env, capture_output=True, text=True, encoding="utf-8", timeout=120)
        self.assertEqual(r.returncode, 0, r.stderr)
        js = "import { summarize } from './hooks/pace.mjs'; let t = ''; process.stdin.on('data', (d) => (t += d)).on('end', () => process.stdout.write(JSON.stringify(summarize('', t.replace(/\\r\\n/g, '\\n')).accts)));"  # the hook's run() strips CRLF the same way
        p = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, input=r.stdout, capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        got = json.loads(p.stdout)
        self.assertEqual({k: v["mode"] for k, v in got.items()}, {work: "Hold5h", "bbbb00000002": "Sprint", "cccc00000003": "Sprint", "dddd00000004": "Stop"}, r.stdout)
        # label: name + provider, provider only ("-" = no config dir holds the key), none at all; never guessed
        self.assertEqual({k: v["label"] for k, v in got.items()}, {work: "work, prov_w", "bbbb00000002": "", "cccc00000003": "-, prov_c", "dddd00000004": ""}, r.stdout)
        self.assertEqual(got[work]["st5"], "out")
        self.assertEqual(got[work]["use"], "5h 88% 7d 52%")
        self.assertIn("burn; table Savings: ", r.stdout)  # bbbb00000002: printed mode differs from the table row -> both named
        self.assertIn("unlimited; table Hold5h: ", r.stdout)
        self.assertIn("stop; table Hold5h: ", r.stdout)  # dddd00000004: stop on the table's Hold5h row


if __name__ == "__main__":
    unittest.main()
