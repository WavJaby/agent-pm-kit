"""tools/schedule.py: job files of all three OS against hand-written fixtures, plus the no-systemd cron path. Renders only; never touches the host scheduler.

Reads: tests/fixtures/schedule/
Default: read-only (temp home for the cron-path test)
"""
import contextlib, importlib.util, io, os, shutil, subprocess, tempfile, unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
FIX = os.path.join(ROOT, "tests", "fixtures", "schedule")
spec = importlib.util.spec_from_file_location("schedule", os.path.join(ROOT, "tools", "schedule.py"))
schedule = importlib.util.module_from_spec(spec)
spec.loader.exec_module(schedule)

CTX = {
    "windows": dict(tools={"node": "C:\\Program Files\\nodejs\\node.exe", "uv": "C:\\Users\\runner\\.local\\bin\\uv.exe", "claude": "C:\\Users\\runner\\.local\\bin\\claude.exe"},
                    launch="C:\\Users\\runner\\.agent-pm-kit\\launch.mjs", windir="C:\\Windows"),
    "darwin": dict(tools={"node": "/opt/homebrew/bin/node", "uv": "/Users/runner/.local/bin/uv", "claude": "/Users/runner/.local/bin/claude"},
                   launch="/Users/runner/.agent-pm-kit/launch.mjs"),
    "linux": dict(tools={"node": "/usr/bin/node", "uv": "/home/runner/.local/bin/uv", "claude": "/home/runner/.local/bin/claude"},
                  launch="/home/runner/.agent-pm-kit/launch.mjs"),
}


def fixture(kind, name):
    with open(os.path.join(FIX, kind, name), encoding="utf-8") as f:  # text mode: a CRLF checkout compares equal
        return f.read()


class Render(unittest.TestCase):
    def test_job_files_equal_fixtures(self):
        for kind, ctx in CTX.items():
            seen = set()
            for job in schedule.JOBS:
                for name, text in schedule.render(kind, job, ctx).items():
                    with self.subTest(kind=kind, file=name):
                        self.assertEqual(text, fixture(kind, name))
                    seen.add(name)
            self.assertEqual(seen, set(os.listdir(os.path.join(FIX, kind))) - {"crontab.txt"}, kind)  # no fixture left unchecked

    def test_cron_lines(self):
        lines = [schedule.cron_line(j, CTX["linux"]) for j in schedule.JOBS]
        self.assertEqual("\n".join(lines) + "\n", fixture("linux", "crontab.txt"))

    def test_prefix_renames_every_job(self):
        for kind in CTX:
            names = [n for j in schedule.JOBS for n in schedule.render(kind, j, CTX[kind], prefix="t-x")]
            self.assertTrue(names and all(n.startswith("t-x") and "agent-pm-kit" not in n for n in names), names)

    def test_jobs_not_demoted(self):
        # time-limited jobs at the OS default demotion starve under full CPU load: 200 s start-up vs 15 s, every run killed at the 3 min limit
        for job in schedule.JOBS:
            xml = schedule.render("windows", job, CTX["windows"])[f"agent-pm-kit-{job}.xml"]
            self.assertRegex(xml, r"<Priority>[456]</Priority>", job)  # 4-6 = Normal class; absent = 7 (BelowNormal)
            plist = schedule.render("darwin", job, CTX["darwin"])[f"agent-pm-kit.{job}.plist"]
            self.assertNotIn("<string>Background</string>", plist, job)

    def test_systemd_quotes_specials(self):
        ctx = dict(CTX["linux"], launch='/home/runner/a "b" 50%/launch.mjs')
        self.assertIn('"/home/runner/a \\"b\\" 50%%/launch.mjs"', schedule.render("linux", "sample", ctx)["agent-pm-kit-sample.service"])


class InstallNeedsJob(unittest.TestCase):
    def test_bare_install_exits_2_and_installs_nothing(self):
        err = io.StringIO()
        with mock.patch("sys.argv", ["schedule.py", "install"]), mock.patch.object(schedule, "install") as inst, contextlib.redirect_stderr(err):
            with self.assertRaises(SystemExit) as cm:
                schedule.main()
        self.assertEqual(cm.exception.code, 2)
        inst.assert_not_called()
        self.assertIn("install needs --job sample or --job keepalive: one per command", err.getvalue())

    def test_install_with_job_reaches_install(self):
        with mock.patch("sys.argv", ["schedule.py", "install", "--job", "sample"]), mock.patch.object(schedule, "install", return_value=0) as inst:
            self.assertEqual(schedule.main(), 0)
        self.assertEqual(inst.call_args.args[1], ["sample"])


class NoSystemd(unittest.TestCase):
    def test_linux_without_systemd_prints_cron_and_fails(self):
        with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, {"HOME": home, "USERPROFILE": home}):
            tools = dict(CTX["linux"]["tools"], node=shutil.which("node"))  # bootstrap really runs
            out = io.StringIO()
            with mock.patch.object(schedule, "resolve_tools", return_value=tools), mock.patch.object(schedule, "has_systemd_user", return_value=False), contextlib.redirect_stdout(out):
                rc = schedule.install("linux", list(schedule.JOBS), "agent-pm-kit")
            self.assertEqual(rc, 1)
            state = os.path.join(home, ".agent-pm-kit")
            self.assertTrue(os.path.isfile(os.path.join(state, "launch.mjs")))  # bootstrap ran: the printed lines point at a real file
            self.assertEqual(out.getvalue().count(os.path.join(state, "launch.mjs")), 2)
            self.assertFalse(os.path.exists(os.path.join(home, ".config")))  # no unit written
            self.assertFalse(os.path.exists(os.path.join(state, "setup-nudged")))  # the install's bootstrap run does not use up the setup nudge


class Stdin(unittest.TestCase):
    def test_run_never_inherits_stdin(self):
        # bootstrap reads its hook payload from stdin: an inherited open pipe made `install` wait for EOF
        with mock.patch.object(schedule.subprocess, "run") as sp:
            schedule.run(["x"])
        self.assertIs(sp.call_args.kwargs["stdin"], subprocess.DEVNULL)


class Linger(unittest.TestCase):
    def test_states_from_loginctl(self):
        with mock.patch.object(schedule, "os_kind", return_value="linux"), mock.patch.object(schedule.shutil, "which", return_value="/usr/bin/loginctl"):
            for out, want in (("Linger=yes\n", "yes"), ("Linger=no\n", "no"), ("garbage", "unknown")):
                with self.subTest(out=out), mock.patch.object(schedule, "run", return_value=subprocess.CompletedProcess([], 0, out, "")) as r:
                    self.assertEqual(schedule.linger(), want)
                    argv = r.call_args.args[0]
                    self.assertEqual(argv[:2], ["loginctl", "show-user"])
                    self.assertEqual(argv[3:], ["-p", "Linger"])
            with mock.patch.object(schedule, "run", return_value=subprocess.CompletedProcess([], 1, "", "no bus")):
                self.assertEqual(schedule.linger(), "unknown")
            with mock.patch.object(schedule.shutil, "which", return_value=None):
                self.assertEqual(schedule.linger(), "unknown")
        with mock.patch.object(schedule, "os_kind", return_value="windows"), mock.patch.object(schedule, "run") as r:
            self.assertIsNone(schedule.linger())
            r.assert_not_called()

    def test_report_line_names_the_fix_only_when_off(self):
        with mock.patch.object(schedule, "linger", return_value="no"):
            self.assertIn("loginctl enable-linger $USER", schedule.linger_line())
        with mock.patch.object(schedule, "linger", return_value="yes"):
            self.assertEqual(schedule.linger_line(), "linger: yes")
        with mock.patch.object(schedule, "linger", return_value=None):
            self.assertIsNone(schedule.linger_line())


if __name__ == "__main__":
    unittest.main()
