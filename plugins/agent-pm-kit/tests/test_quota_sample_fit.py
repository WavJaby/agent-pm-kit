"""Checks the quota_sample fit job: due by fit.refresh_h, detached start, one run at a time, failure never stops the samplers; and the policy ends the sampler writes into accounts.json.

Fake samplers and fake fit commands, plus one real fit under a temp HOME. Expected values come from the config
key and from the test's own fixtures, not from the code under test.

Reads: skills/delegation-orchestrator/scripts (quota_sample, route, _config), lib/routing/accounts.ts, tools/config.mjs; writes only temp dirs
Default: read-only
"""
import hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile, time, unittest
from datetime import datetime
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
ACCOUNTS_TS = pathlib.Path(SCRIPTS, "..", "..", "..", "lib", "routing", "accounts.ts").resolve().as_uri()
CONFIG = os.path.join(SCRIPTS, "..", "..", "..", "tools", "config.mjs")
import _config  # noqa: E402
import quota_sample as qs  # noqa: E402
import route  # noqa: E402

REFRESH_S = float(_config.get("delegation-orchestrator", "fit.refresh_h")) * 3600
MISSING = os.path.join("no-such-dir", "fits.json")  # a path that does not exist: fits.json never written
OK_SAMPLER = [sys.executable, "-c", "import sys,json,time;open(sys.argv[1],'a').write(json.dumps({'t':int(time.time()),'platform':'okp'})+'\\n')"]


class RefreshClock(unittest.TestCase):
    def test_refresh_is_the_config_key_in_seconds(self):
        self.assertGreater(REFRESH_S, 0)
        self.assertEqual(qs.fit_refresh_s(), REFRESH_S)

    def test_never_run_is_due(self):
        self.assertEqual(qs.fit_due(1e9, {}, MISSING, REFRESH_S), (None, True))

    def test_due_threshold_is_refresh_minus_slack(self):
        now = 1e9
        self.assertTrue(qs.fit_due(now, {qs.FIT_KEY: now - (REFRESH_S - qs.DUE_SLACK_S)}, MISSING, REFRESH_S)[1])
        self.assertFalse(qs.fit_due(now, {qs.FIT_KEY: now - (REFRESH_S - qs.DUE_SLACK_S - 1)}, MISSING, REFRESH_S)[1])

    def test_fits_written_time_counts_as_last_run(self):
        now = 1e9
        with tempfile.TemporaryDirectory() as d:
            fits = os.path.join(d, "fits.json")
            with open(fits, "w", encoding="utf-8") as f:
                json.dump({"written": now - 1}, f)
            self.assertFalse(qs.fit_due(now, {}, fits, REFRESH_S)[1])  # a lost state file does not make a fresh fit due
            with open(fits, "w", encoding="utf-8") as f:
                json.dump({"written": now - REFRESH_S}, f)
            self.assertTrue(qs.fit_due(now, {}, fits, REFRESH_S)[1])


class FitJob(unittest.TestCase):
    def test_live_holder_runs_nothing(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs._paths, "run_no_pipes") as run:
            with open(os.path.join(d, qs.FIT_LOCK), "w", encoding="utf-8") as f:
                json.dump({"pid": os.getpid(), "t": int(time.time())}, f)  # this process is alive
            self.assertEqual(qs.fit_job(d), 0)
            run.assert_not_called()
            self.assertTrue(os.path.exists(os.path.join(d, qs.FIT_LOCK)))  # the holder's lock stays

    def test_failure_is_logged_and_lock_released(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs, "fit_argv", return_value=[sys.executable, "-c", "import sys; sys.exit(3)"]):
            self.assertEqual(qs.fit_job(d), 3)
            self.assertFalse(os.path.exists(os.path.join(d, qs.FIT_LOCK)))
            with open(os.path.join(d, qs.FIT_LOG), encoding="utf-8") as f:
                self.assertIn("rc 3", f.read())

    def test_timeout_is_logged_and_lock_released(self):
        sleep = [sys.executable, "-c", "import time; time.sleep(60)"]
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs, "fit_argv", return_value=sleep), mock.patch.object(qs, "FIT_TIMEOUT_S", 1):
            self.assertEqual(qs.fit_job(d), 1)
            self.assertFalse(os.path.exists(os.path.join(d, qs.FIT_LOCK)))
            with open(os.path.join(d, qs.FIT_LOG), encoding="utf-8") as f:
                self.assertIn("timeout after 1 s", f.read())

    def test_stale_lock_taken_over_with_overrun_row(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs, "fit_argv", return_value=[sys.executable, "-c", "pass"]):
            with open(os.path.join(d, qs.FIT_LOCK), "w", encoding="utf-8") as f:
                json.dump({"pid": 2 ** 30, "t": int(time.time()), "due": ["fit"]}, f)  # no such pid
            self.assertEqual(qs.fit_job(d), 0)
            with open(os.path.join(d, qs.OVERRUNS), encoding="utf-8") as f:
                self.assertEqual([json.loads(x)["pid"] for x in f], [2 ** 30])


class FitCommand(unittest.TestCase):
    def test_no_node_is_a_recorded_failure(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs._paths, "tool", return_value=None), \
                mock.patch.object(qs._paths, "run_no_pipes", return_value=(0, "", "")) as run:  # ! this process has the real HOME: the real fit must not run
            self.assertEqual(qs.fit_job(d), 1)
            run.assert_not_called()
            self.assertIn("node not found", qs.last_fit_failure(d, None)["msg"])
            self.assertFalse(os.path.exists(os.path.join(d, qs.FIT_LOCK)))

    def test_a_running_fit_keeps_its_lock(self):
        self.assertLess(qs.FIT_TIMEOUT_S, qs.LOCK_STALE_S)

    def test_a_long_reason_is_cut(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs, "fit_argv", return_value=[sys.executable, "-c", "import sys; sys.exit('x' * 5000)"]):
            qs.fit_job(d)
            self.assertEqual(len(qs.last_fit_failure(d, None)["msg"]), 200)

    def test_real_fit_with_node_from_tools_json(self):
        """The job's own entry point, under a PATH without node (a scheduled task's), writes fits.json in a temp HOME."""
        node = shutil.which("node")
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(state)
            with open(os.path.join(state, "tools.json"), "w", encoding="utf-8") as f:
                json.dump({"node": node}, f)
            now = int(time.time())
            with open(os.path.join(state, "usage-log.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps({"t": now, "acct": "aaaa00000001", "used5": 10, "reset5": now + 7200, "used7": 50, "reset": now + 86400}) + "\n")
            env = {k: v for k, v in os.environ.items() if k.upper() not in ("PATH", "CLAUDE_CONFIG_DIR", "CODEX_HOME")}
            env.update(HOME=home, USERPROFILE=home, PATH=os.path.join(os.environ["SystemRoot"], "System32") if os.name == "nt" else "/usr/bin:/bin")
            sd = os.path.join(state, "cache", "quota-sample")
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "quota_sample.py"), "--fit-job", "--state-dir", sd], env=env, capture_output=True, text=True, timeout=120)
            with open(os.path.join(sd, qs.FIT_LOG), encoding="utf-8") as f:
                self.assertEqual((r.returncode, json.load(f)["rc"]), (0, 0), r.stderr)
            with open(os.path.join(state, "routing", "fits.json"), encoding="utf-8") as f:
                self.assertIsInstance(json.load(f)["written"], int)


class FailedFitSurfaces(unittest.TestCase):
    """fit_job -> fit.log -> the one line that route.py rank (fits_note) and quota_status and the pace hook (accounts.ts fitNote) show: both sides on one state."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        self.state = os.path.join(self.home, ".agent-pm-kit")
        self.sd = os.path.join(self.state, "cache", "quota-sample")
        self.now = 1_800_000_000

    def tearDown(self):
        self.tmp.cleanup()

    def job(self, code, now):
        with mock.patch.object(qs, "fit_argv", return_value=[sys.executable, "-c", code]):
            return qs.fit_job(self.sd, now)

    def fits(self, written):
        os.makedirs(os.path.join(self.state, "routing"), exist_ok=True)
        with open(os.path.join(self.state, "routing", "fits.json"), "w", encoding="utf-8") as f:
            json.dump({"written": written}, f)

    def note(self):
        written = route.read_fits(self.state)[1]
        age = None if written is None else (self.now - written) / 3600
        failure = route.fit_failure(self.state, written)
        py = route.fits_note(age, age is not None and age * 3600 > REFRESH_S, failure) if failure else None
        src = f"import {{ fitNote }} from {json.dumps(ACCOUNTS_TS)}; process.stdout.write(JSON.stringify(fitNote({self.now})));"
        r = subprocess.run([shutil.which("node"), "--input-type=module", "-e", src], env={**os.environ, "HOME": self.home, "USERPROFILE": self.home}, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout), py)
        return py

    def test_no_sample_job_no_message(self):
        self.assertIsNone(self.note())
        self.fits(self.now - 10 * REFRESH_S)
        self.assertIsNone(self.note())  # old, but no scheduled fit ever failed

    def test_failure_is_named_with_reason_and_repair(self):
        self.fits(self.now - 160 * 3600)
        self.job("import sys; sys.exit('no weights: broken')", self.now - 60)
        for want in ("fits.json written 160 h ago (older than fit.refresh_h)", "the last scheduled fit failed", "rc 1; no weights: broken", 'quota_fit.mjs" --write-fits'):
            self.assertIn(want, self.note())
        rep = {"fits_age_h": 160.0, "fits_stale": True, "fit_failure": route.fit_failure(self.state, self.now - 160 * 3600), "bench_local": True, "bench_stale": [], "offer_missing": []}
        self.assertEqual(route.notes(rep), [self.note()])  # rank prints the same one line

    def test_failure_before_the_first_fits_file(self):
        self.job("import sys; sys.exit(3)", self.now)
        self.assertIn("fits.json missing (no cost fit); the last scheduled fit failed", self.note())

    def test_a_good_run_or_a_repair_by_hand_clears_it(self):
        self.job("import sys; sys.exit(3)", self.now - 120)
        self.assertIsNotNone(self.note())
        self.fits(self.now - 60)
        self.assertIsNone(self.note())
        self.job("import sys; sys.exit(3)", self.now - 30)
        self.assertIsNotNone(self.note())
        self.job("pass", self.now - 20)
        self.assertIsNone(self.note())


class SampleWithFit(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = self.tmp.name
        self.log = os.path.join(self.d, "log.jsonl")
        open(self.log, "w").close()
        self.platforms = mock.patch.dict(qs.PLATFORMS, {"okp": dict(cadence_s=60, timeout_s=20, basis="t", argv=lambda lg: OK_SAMPLER + [lg])})
        self.platforms.start()

    def tearDown(self):
        self.platforms.stop()
        self.tmp.cleanup()

    def sample(self, spawn, write=True, now=None):
        msgs = []
        with mock.patch.object(qs, "spawn_fit", side_effect=spawn) as sp:
            rc = qs.sample(["okp"], self.log, os.path.join(self.d, "st"), write, now=now or time.time(), out=msgs.append, fits_file=os.path.join(self.d, "fits.json"))
        return rc, msgs, sp

    def test_dry_run_starts_nothing(self):
        rc, msgs, sp = self.sample(None, write=False)
        self.assertEqual(rc, 0)
        sp.assert_not_called()
        self.assertTrue(any(m.startswith("fit: due") for m in msgs))

    def test_due_starts_detached_once_then_not_due(self):
        rc, msgs, sp = self.sample(None)
        self.assertEqual(rc, 0)
        self.assertEqual(sp.call_count, 1)
        self.assertIn("fit: started (detached)", msgs)
        with open(os.path.join(self.d, "st", "state.json"), encoding="utf-8") as f:
            self.assertIsInstance(json.load(f)[qs.FIT_KEY], int)
        rc, msgs, sp = self.sample(None, now=time.time() + 1)
        sp.assert_not_called()
        self.assertTrue(any(m.startswith("fit: not due") for m in msgs))

    def test_no_usage_log_yet_starts_no_fit(self):
        os.remove(self.log)
        rc, msgs, sp = self.sample(None)
        self.assertEqual(rc, 0)
        sp.assert_not_called()  # it could only fail, and that failure would be shown for fit.refresh_h
        rc, msgs, sp = self.sample(None, now=time.time() + 1)  # the sampler has written the log
        self.assertEqual(sp.call_count, 1)

    def test_failed_start_does_not_stop_the_samplers(self):
        rc, msgs, sp = self.sample(OSError("spawn refused"))
        self.assertEqual(rc, 0)  # the fit is not in the exit code
        self.assertIn("fit: start failed: spawn refused", msgs)
        with open(self.log, encoding="utf-8") as f:
            self.assertIn('"okp"', f.read())  # the sampler still ran and wrote its row


class WindowEnds(unittest.TestCase):
    """Overrides set by tools/config.mjs on a temp HOME, ended by the sampler's write after a reading."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.tmp.cleanup)
        self.home = os.path.realpath(self.tmp.name)
        self.state = os.path.join(self.home, ".agent-pm-kit")

    def cfg(self, *args):
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "CODEX_HOME")}
        env.update(HOME=self.home, USERPROFILE=self.home)
        return subprocess.run([shutil.which("node"), CONFIG, *args], env=env, capture_output=True, text=True, encoding="utf-8", timeout=120)

    def login_work(self):
        os.makedirs(os.path.join(self.home, ".claude-work"), exist_ok=True)
        with open(os.path.join(self.home, ".claude-work", ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": "uuid-work"}}, f)
        return hashlib.sha256(b"uuid-work").hexdigest()[:12]

    def accounts(self):
        with open(os.path.join(self.home, ".agent-pm-kit", "accounts.json"), encoding="utf-8") as f:
            return json.load(f)["accounts"]

    def write_log(self, acct, reset, used7=5):
        os.makedirs(os.path.join(self.home, ".agent-pm-kit"), exist_ok=True)
        with open(os.path.join(self.home, ".agent-pm-kit", "usage-log.jsonl"), "w", encoding="utf-8") as f:
            for t, r in ((time.time() - 7200, reset - 7 * 86400), (time.time() - 60, reset)):  # the latest reading's window is the one in force
                f.write(json.dumps({"t": t, "acct": acct, "used5": 1, "reset5": t + 3600, "used7": used7, "reset": r}) + "\n")

    def write_budget_reading(self, budget, platform, reset, used7=50, append=False):
        os.makedirs(self.state, exist_ok=True)
        t = time.time()
        if platform == "antigravity":
            row = {"t": t, "platform": platform, "group": budget, "window": "weekly", "used_pct": used7, "reset_t": reset}
        else:
            row = {"t": t, "platform": platform, "acct": budget, "used7": used7, "reset": reset}
        with open(os.path.join(self.state, "usage-log.jsonl"), "a" if append else "w", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")

    def sampler_pass(self):
        """The sampler's write after a quota sample, on this temp HOME's files. -> True when it rewrote accounts.json."""
        st = os.path.join(self.home, ".agent-pm-kit")
        return qs.end_window_overrides(os.path.join(st, "accounts.json"), os.path.join(st, "usage-log.jsonl"), time.time())

    def test_window_reset_cleanup_handles_codex_and_antigravity_budgets(self):
        group = "Gemini Models"
        now = time.time()
        reset = int(now + 3 * 86400)
        reset_at = datetime.fromtimestamp(now + 86400).isoformat(timespec="minutes")
        self.write_budget_reading("codex", "codex", reset)
        self.write_budget_reading(group, "antigravity", reset, append=True)
        for budget in ("codex", group):
            r = self.cfg("accounts", budget, "--reset-at", reset_at)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(self.accounts()[budget]["reset_ref"], reset)

        next_reset = reset + 7 * 86400
        self.write_budget_reading("codex", "codex", next_reset, append=True)
        self.write_budget_reading(group, "antigravity", next_reset, append=True)
        self.assertTrue(self.sampler_pass())
        self.assertNotIn("codex", self.accounts())
        self.assertNotIn(group, self.accounts())

    def test_stop_ends_when_the_sampler_sees_used7_at_its_even_rate(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400  # 4 of 7 d elapsed: even share 57.1 %
        self.write_log(acct, reset, used7=90)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "stop").returncode, 0)
        self.assertFalse(self.sampler_pass())  # ahead +33: stays
        self.assertEqual(self.accounts()[acct]["policy_end"], "even")
        self.write_log(acct, reset, used7=40)
        self.assertTrue(self.sampler_pass())  # ahead -17: policy, policy_until, policy_end dropped; the empty entry goes
        self.assertNotIn(acct, self.accounts())
        self.assertIn("policy pace", self.cfg("accounts").stdout)

    def test_burn_ends_early_when_the_window_resets_before_its_end(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--plan", "max5x").returncode, 0)
        self.assertFalse(self.sampler_pass())  # same window: nothing to write
        self.assertIn("policy burn until ", self.cfg("accounts").stdout)
        self.write_log(acct, int(time.time()) + 7 * 86400)  # the manager's early reset: resets_at a week out
        self.assertIn("policy burn until ", self.cfg("accounts").stdout)  # readers: time rule only, until the sampler writes
        self.assertTrue(self.sampler_pass())
        self.assertEqual(self.accounts()[acct], {"plan": "max5x"})  # the override went whole, the plan stays
        self.assertIn("policy pace", self.cfg("accounts").stdout)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn").returncode, 0)  # set again in the new window: ends at its reset
        self.assertEqual(self.accounts()[acct]["policy_end"], "7d_reset")

    def test_reset_at_stored_with_its_reference_listed_and_removed(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        b = time.time()
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "09:00").returncode, 0)
        e = self.accounts()[acct]
        self.assertEqual(e["reset_ref"], reset)
        self.assertTrue(b < e["reset_at"] <= b + 86400)
        self.assertNotIn("policy", e)  # independent of --policy
        self.assertIn(" reset-at ", self.cfg("accounts").stdout)
        self.write_log(acct, int(time.time()) + 7 * 86400)  # the window reset: the sampler ends reset_at
        self.assertTrue(self.sampler_pass())
        self.assertNotIn(acct, self.accounts())  # nothing else was stored
        self.assertNotIn(" reset-at ", self.cfg("accounts").stdout)
        self.assertEqual(self.cfg("accounts", "work", "--plan", "pro").returncode, 0)
        self.assertEqual(self.accounts()[acct], {"plan": "pro"})
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "09:00").returncode, 0)
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "").returncode, 0)
        self.assertEqual(self.accounts()[acct], {"plan": "pro"})
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "2000-01-01T00:00").returncode, 2)  # past

    def test_reset_at_without_a_live_reading_gets_its_reference_from_the_sampler(self):
        acct = self.login_work()
        self.write_log(acct, int(time.time()) - 60)  # newest reading's reset passed: it names an old window
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "2099-01-01T00:00").returncode, 0)  # no live provider reset: no bound
        self.assertNotIn("reset_ref", self.accounts()[acct])
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)  # the next reading: the window in force
        self.assertTrue(self.sampler_pass())
        self.assertEqual(self.accounts()[acct]["reset_ref"], reset)
        self.write_log(acct, reset + 7 * 86400)  # that window reset: the reset-at ends
        self.assertTrue(self.sampler_pass())
        self.assertNotIn(acct, self.accounts())

    def test_subscription_end_survives_every_end(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        self.assertEqual(self.cfg("accounts", "work", "ends", "2099-01-31").returncode, 0)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--reset-at", "09:00").returncode, 0)
        self.write_log(acct, reset + 7 * 86400)
        self.assertTrue(self.sampler_pass())
        self.assertEqual(self.accounts()[acct], {"ends": "2099-01-31"})


if __name__ == "__main__":
    unittest.main()
