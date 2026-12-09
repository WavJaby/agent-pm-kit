"""Checks the quota_sample fit job: due by fit.refresh_h, detached start, one run at a time, failure never stops the samplers.

Fake samplers and fake fit commands only (no real quota_fit run, no real detached child). Expected values come from the config
key and from the test's own fixtures, not from the code under test.

Reads: skills/delegation-orchestrator/scripts (quota_sample, _config); writes only temp dirs
Default: read-only
"""
import json, os, sys, tempfile, time, unittest
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import _config  # noqa: E402
import quota_sample as qs  # noqa: E402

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
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs, "FIT_ARGV", [sys.executable, "-c", "import sys; sys.exit(3)"]):
            self.assertEqual(qs.fit_job(d), 3)
            self.assertFalse(os.path.exists(os.path.join(d, qs.FIT_LOCK)))
            with open(os.path.join(d, qs.FIT_LOG), encoding="utf-8") as f:
                self.assertIn("rc 3", f.read())

    def test_timeout_is_logged_and_lock_released(self):
        sleep = [sys.executable, "-c", "import time; time.sleep(60)"]
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs, "FIT_ARGV", sleep), mock.patch.object(qs, "FIT_TIMEOUT_S", 1):
            self.assertEqual(qs.fit_job(d), 1)
            self.assertFalse(os.path.exists(os.path.join(d, qs.FIT_LOCK)))
            with open(os.path.join(d, qs.FIT_LOG), encoding="utf-8") as f:
                self.assertIn("timeout after 1 s", f.read())

    def test_stale_lock_taken_over_with_overrun_row(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(qs, "FIT_ARGV", [sys.executable, "-c", "pass"]):
            with open(os.path.join(d, qs.FIT_LOCK), "w", encoding="utf-8") as f:
                json.dump({"pid": 2 ** 30, "t": int(time.time()), "due": ["fit"]}, f)  # no such pid
            self.assertEqual(qs.fit_job(d), 0)
            with open(os.path.join(d, qs.OVERRUNS), encoding="utf-8") as f:
                self.assertEqual([json.loads(x)["pid"] for x in f], [2 ** 30])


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

    def test_failed_start_does_not_stop_the_samplers(self):
        rc, msgs, sp = self.sample(OSError("spawn refused"))
        self.assertEqual(rc, 0)  # the fit is not in the exit code
        self.assertIn("fit: start failed: spawn refused", msgs)
        with open(self.log, encoding="utf-8") as f:
            self.assertIn('"okp"', f.read())  # the sampler still ran and wrote its row


if __name__ == "__main__":
    unittest.main()
