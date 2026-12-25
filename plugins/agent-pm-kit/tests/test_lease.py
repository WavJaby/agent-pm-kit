"""lease: take / renew / busy / expiry / release / show and the CLI exit codes, on a temp lease dir.

Reads: skills/delegation-orchestrator/scripts/lease.py; temp directories only
Default: read-only (writes temp files only, never the real state root)
"""
import contextlib, datetime as dt, io, os, sys, tempfile, threading, unittest
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import lease as L  # noqa: E402

T0 = dt.datetime(2026, 12, 2, 10, 0, tzinfo=dt.timezone.utc)
H = dt.timedelta(hours=1)


class Lease(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = os.path.join(self.tmp.name, "leases")

    def tearDown(self):
        self.tmp.cleanup()

    def test_take_busy_renew_expire(self):
        ok, a = L.take(self.d, "phone", "api-pm", H, "flash", T0)
        self.assertTrue(ok)
        self.assertEqual((a["since"], a["until"]), ("2026-12-02T10:00:00Z", "2026-12-02T11:00:00Z"))
        ok, cur = L.take(self.d, "phone", "ui-pm", H, "", T0 + H / 2)
        self.assertFalse(ok)
        self.assertEqual(cur["holder"], "api-pm")
        ok, r = L.take(self.d, "phone", "api-pm", H, "", T0 + H / 2)  # renew keeps since
        self.assertEqual((ok, r["since"], r["until"]), (True, "2026-12-02T10:00:00Z", "2026-12-02T11:30:00Z"))
        ok, b = L.take(self.d, "phone", "ui-pm", H, "", T0 + 2 * H)  # expired -> free
        self.assertEqual((ok, b["holder"], b["since"]), (True, "ui-pm", "2026-12-02T12:00:00Z"))

    def test_release_only_by_holder_or_force(self):
        L.take(self.d, "port-8080", "api-pm", 100 * H, "")
        self.assertFalse(L.release(self.d, "port-8080", "ui-pm")[0])
        self.assertTrue(os.path.exists(os.path.join(self.d, "port-8080.json")))
        self.assertTrue(L.release(self.d, "port-8080", "ui-pm", force=True)[0])
        self.assertFalse(os.path.exists(os.path.join(self.d, "port-8080.json")))
        self.assertTrue(L.release(self.d, "port-8080", "api-pm")[0])  # absent: nothing to do

    def test_unreadable_file_is_free(self):
        os.makedirs(self.d)
        with open(os.path.join(self.d, "host.json"), "w") as f:
            f.write("{broken")
        self.assertTrue(L.take(self.d, "host", "ui-pm", H, "")[0])

    def _during_first_read(self, first, second):
        """first() with second() started right after first's read of the lease file; second may finish before first goes on, or wait for it. -> both results."""
        real, got = L.read, {}
        def run():
            got["second"] = second()
        other = threading.Thread(target=run)
        def read(path):
            cur = real(path)
            if other.ident is None:
                other.start()
                other.join(0.5)  # an unguarded second finishes in ms; a guarded one waits for first
            return cur
        with mock.patch.object(L, "read", read):
            got["first"] = first()
            other.join()
        return got["first"], got["second"]

    def _one_winner(self, t):
        (ok_a, _), (ok_b, seen_b) = self._during_first_read(
            lambda: L.take(self.d, "phone", "api-pm", H, "", t), lambda: L.take(self.d, "phone", "ui-pm", H, "", t))
        self.assertEqual((ok_a, ok_b, seen_b["holder"]), (True, False, "api-pm"))
        self.assertEqual(L.read(os.path.join(self.d, "phone.json"))["holder"], "api-pm")
        self.assertEqual(sorted(os.listdir(self.d)), ["phone.json"])  # no temp or lock file left by either taker

    def test_two_takers_of_a_free_name_one_winner(self):
        self._one_winner(T0)

    def test_two_takers_of_an_expired_lease_one_winner(self):
        L.take(self.d, "phone", "old-pm", H, "", T0)
        self._one_winner(T0 + 2 * H)

    def test_release_of_an_expired_lease_keeps_a_take_beside_it(self):
        L.take(self.d, "phone", "old-pm", H, "", L.now() - 2 * H)
        (freed, _), (ok, _) = self._during_first_read(
            lambda: L.release(self.d, "phone", "old-pm"), lambda: L.take(self.d, "phone", "ui-pm", H, ""))
        self.assertEqual((freed, ok), (True, True))
        self.assertEqual((L.read(os.path.join(self.d, "phone.json")) or {}).get("holder"), "ui-pm")

    def test_show_marks_expired(self):
        L.take(self.d, "a", "x", H, "n", T0)
        rows = L.show(self.d, T0 + 2 * H)
        self.assertEqual(len(rows), 1)
        self.assertIn("EXPIRED", rows[0])
        self.assertEqual(L.show(os.path.join(self.tmp.name, "none")), [])

    def test_cli_exit_codes_and_names(self):
        run = lambda *a: L.main(["--dir", self.d, *a])
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(run("take", "dev", "--holder", "a", "--for", "30m"), 0)
            self.assertEqual(run("take", "dev", "--holder", "b"), 1)
            self.assertEqual(run("release", "dev", "--holder", "b"), 1)
            self.assertEqual(run("show"), 0)
            self.assertEqual(run(), 0)
        self.assertIn("busy: dev held by a", out.getvalue())
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            run("take", "../x", "--holder", "a")
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            run("take", "dev", "--holder", "a", "--for", "2w")


if __name__ == "__main__":
    unittest.main()
