"""Checks the quota_sample fit job: due by fit.refresh_h, detached start, one run at a time, failure never stops the samplers.

Fake samplers and fake fit commands, plus one real fit under a temp HOME (needs uv + node, may download numpy). Expected values come from the config
key and from the test's own fixtures, not from the code under test.

Reads: skills/delegation-orchestrator/scripts (quota_sample, route, _config); writes only temp dirs
Default: read-only
"""
import json, os, shutil, subprocess, sys, tempfile, time, unittest
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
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
    def test_uv_from_tools_json_runs_the_script_with_its_header(self):
        with tempfile.TemporaryDirectory() as d:
            uv, tools = os.path.join(d, "my-uv"), os.path.join(d, "tools.json")
            open(uv, "w").close()
            with open(tools, "w", encoding="utf-8") as f:
                json.dump({"uv": uv}, f)
            with mock.patch.object(qs._paths, "TOOLS", tools), mock.patch.dict(os.environ, {"PATH": ""}):  # a scheduled task's PATH has no uv
                argv = qs.fit_argv()
        self.assertEqual(argv, [uv, "run", "--no-project", "--quiet", os.path.join(SCRIPTS, "quota_fit.py"), "--write-fits"])

    def test_no_uv_is_a_recorded_failure(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs._paths, "tool", return_value=None), \
                mock.patch.object(qs._paths, "run_no_pipes", return_value=(0, "", "")) as run:  # ! this process has the real HOME: a second way to find uv must not run the real fit
            self.assertEqual(qs.fit_job(d), 1)
            run.assert_not_called()
            self.assertIn("uv not found", qs.last_fit_failure(d, None)["msg"])
            self.assertFalse(os.path.exists(os.path.join(d, qs.FIT_LOCK)))

    def test_a_running_fit_keeps_its_lock(self):
        self.assertLess(qs.FIT_TIMEOUT_S, qs.LOCK_STALE_S)

    @unittest.skipUnless(shutil.which("uv") and shutil.which("node"), "needs uv and node on PATH")
    def test_real_fit_from_a_python_without_numpy(self):
        """The job's own entry point, started by a bare venv's Python under a PATH without uv, writes fits.json in a temp HOME."""
        uv, node = shutil.which("uv"), shutil.which("node")
        ask = lambda *a: subprocess.run([uv, *a], capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            state = os.path.join(home, ".agent-pm-kit")
            os.makedirs(state)
            with open(os.path.join(state, "tools.json"), "w", encoding="utf-8") as f:
                json.dump({"uv": uv, "node": node}, f)
            now = int(time.time())
            with open(os.path.join(state, "usage-log.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps({"t": now, "acct": "aaaa00000001", "used5": 10, "reset5": now + 7200, "used7": 50, "reset": now + 86400}) + "\n")
            venv = os.path.join(home, "bare")
            subprocess.run([sys.executable, "-m", "venv", "--without-pip", venv], check=True, timeout=120)
            py = os.path.join(venv, *(("Scripts", "python.exe") if os.name == "nt" else ("bin", "python")))
            self.assertNotEqual(subprocess.run([py, "-I", "-c", "import numpy"], capture_output=True).returncode, 0)  # the premise
            env = {k: v for k, v in os.environ.items() if k.upper() not in ("PATH", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "VIRTUAL_ENV")}
            env.update(HOME=home, USERPROFILE=home, UV_CACHE_DIR=ask("cache", "dir"), UV_PYTHON_INSTALL_DIR=ask("python", "dir"),  # the host's caches: no second Python download
                       PATH=os.path.join(os.environ["SystemRoot"], "System32") if os.name == "nt" else "/usr/bin:/bin:/usr/sbin:/sbin")
            sd = os.path.join(state, "cache", "quota-sample")
            r = subprocess.run([py, "-I", os.path.join(SCRIPTS, "quota_sample.py"), "--fit-job", "--state-dir", sd], env=env, capture_output=True, text=True, timeout=qs.FIT_TIMEOUT_S + 60)
            with open(os.path.join(sd, qs.FIT_LOG), encoding="utf-8") as f:
                log = f.read()
            self.assertEqual(r.returncode, 0, log + r.stderr)
            with open(os.path.join(state, "routing", "fits.json"), encoding="utf-8") as f:
                self.assertIsInstance(json.load(f)["written"], (int, float))


class FailedFitSurfaces(unittest.TestCase):
    """fit_job -> fit.log -> route's note, which quota_status.py prints and the pace hook passes on (test_pace.mjs)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = self.tmp.name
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
        return route.failed_fit_note(self.state, self.now)

    def test_no_sample_job_no_message(self):
        self.assertIsNone(self.note())
        self.fits(self.now - 10 * REFRESH_S)
        self.assertIsNone(self.note())  # old, but no scheduled fit ever failed

    def test_failure_is_named_with_reason_and_repair(self):
        self.fits(self.now - 160 * 3600)
        self.job("import sys; sys.exit('ModuleNotFoundError: No module named numpy')", self.now - 60)
        for want in ("fits.json written 160 h ago (older than fit.refresh_h)", "the last scheduled fit failed", "rc 1; ModuleNotFoundError: No module named numpy", "quota_fit.py --write-fits"):
            self.assertIn(want, self.note())
        rep = {"fits_age_h": 160.0, "fits_stale": True, "fit_failure": route.fit_failure(self.state, self.now - 160 * 3600), "bench_local": True, "bench_stale": [], "offer_missing": []}
        self.assertEqual(route.notes(rep), [self.note()])  # rank prints the same one line

    def test_failure_before_the_first_fits_file(self):
        self.job("import sys; sys.exit(3)", self.now)
        self.assertIn("fits.json missing (no cost fit); the last scheduled fit failed", self.note())

    def test_a_good_run_clears_it(self):
        self.job("import sys; sys.exit(3)", self.now - 120)
        self.assertIsNotNone(self.note())
        self.job("pass", self.now - 60)
        self.assertIsNone(self.note())

    def test_a_repair_by_hand_clears_it(self):
        self.job("import sys; sys.exit(3)", self.now - 120)
        self.fits(self.now - 60)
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

    def test_no_usage_log_yet_starts_no_fit(self):
        os.remove(self.log)
        rc, msgs, sp = self.sample(None)
        self.assertEqual(rc, 0)
        sp.assert_not_called()  # it could only fail, and that failure would be shown for fit.refresh_h
        rc, msgs, sp = self.sample(None, now=time.time() + 1)  # the sampler has written the log
        self.assertEqual(sp.call_count, 1)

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

    def test_failed_start_does_not_stop_the_samplers(self):
        rc, msgs, sp = self.sample(OSError("spawn refused"))
        self.assertEqual(rc, 0)  # the fit is not in the exit code
        self.assertIn("fit: start failed: spawn refused", msgs)
        with open(self.log, encoding="utf-8") as f:
            self.assertIn('"okp"', f.read())  # the sampler still ran and wrote its row


if __name__ == "__main__":
    unittest.main()
