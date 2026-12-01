"""context_usage.py reads a session from the config dir that holds it: CLAUDE_CONFIG_DIR first, then ~/.claude and ~/.claude-*; W comes from that dir's settings.json.

Reads: a temp HOME (~/.claude, ~/.claude-x, ~/.claude-y with a shared projects link); scripts/context_usage.py as a subprocess
Default: read-only
"""
import json, os, re, shutil, subprocess, sys, tempfile, time, unittest

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts")
CTX = os.path.join(SCRIPTS, "context_usage.py")
sys.path.insert(0, SCRIPTS)
import context_usage  # noqa: E402
PACE_RE = re.compile(r"ctx (\S+) .*?band: (.*)$")  # hooks/pace.mjs summarize(); restated: the parent line must keep matching it
MODEL = "claude-opus-5-5"
A = "aaaaaaaa-session-a"  # 8-char prefix is what the parent line prints
B = "bbbbbbbb-session-b"
C = "cccccccc-session-c"


def project_key(cwd):
    """Claude Code's project dir name; restated here so the test does not call the code under test."""
    return "".join(c if c.isalnum() else "-" for c in os.path.abspath(cwd))


def write_transcript(path, tokens, mtime):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    rows = [{"type": "user", "message": {"role": "user", "content": "plan the release"}},
            {"type": "assistant", "isSidechain": False,
             "message": {"model": MODEL, "stop_reason": "end_turn",
                         "usage": {"input_tokens": 1, "cache_read_input_tokens": tokens - 1, "cache_creation_input_tokens": 0}}}]
    with open(path, "w", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in rows))
    os.utime(path, (mtime, mtime))


def write_settings(cfg, window):
    os.makedirs(cfg, exist_ok=True)
    with open(os.path.join(cfg, "settings.json"), "w", encoding="utf-8") as f:
        json.dump({"modelSettings": {MODEL: {"autoCompactWindow": window}}}, f)


def make_dir_link(link, target):
    """Directory junction on Windows (no admin needed), symlink elsewhere; False when the OS refuses."""
    if os.name == "nt":
        return subprocess.run(["cmd", "/c", "mklink", "/J", link, target], capture_output=True).returncode == 0
    try:
        os.symlink(target, link, target_is_directory=True)
        return True
    except OSError:
        return False


class ConfigDirs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="ctx-usage-test-")
        self.home = os.path.join(self.tmp, "home")
        self.cwd = os.path.join(self.tmp, "work", "proj")
        os.makedirs(self.cwd)
        self.links = []
        self.key = project_key(self.cwd)
        self.dir_a = os.path.join(self.home, ".claude")
        self.dir_x = os.path.join(self.home, ".claude-x")
        write_settings(self.dir_a, 350_000)
        write_settings(self.dir_x, 500_000)
        now = time.time()
        write_transcript(os.path.join(self.dir_a, "projects", self.key, A + ".jsonl"), 90_000, now - 600)  # older, in ~/.claude
        self.b = os.path.join(self.dir_x, "projects", self.key, B + ".jsonl")
        write_transcript(self.b, 120_000, now - 60)  # newest, only in ~/.claude-x

    def tearDown(self):
        for link in self.links:  # unlink first: rmtree must not walk into a junction
            os.rmdir(link) if os.name == "nt" else os.unlink(link)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def ctx(self, *args, cfg_env=None):
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        env.update(HOME=self.home, USERPROFILE=self.home)
        if cfg_env:
            env["CLAUDE_CONFIG_DIR"] = cfg_env
        r = subprocess.run([sys.executable, CTX, "--cwd", self.cwd, *args], env=env, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout

    def test_state_finds_newest_session_in_claude_x_with_its_window(self):
        # B exists only in ~/.claude-x: its W is that dir's 500K, not ~/.claude's 350K
        self.assertIn("parent bbbbbbbb ctx 120K/500K", self.ctx("--state"))

    def test_session_and_hook_transcript_use_the_window_of_their_own_dir(self):
        self.assertIn("parent aaaaaaaa ctx 90K/350K", self.ctx("--state", "--session", A))
        self.assertIn("parent bbbbbbbb ctx 120K/500K", self.ctx("--state", "--session", B))
        self.assertIn("parent bbbbbbbb ctx 120K/500K", self.ctx("--state", "--transcript", self.b))

    def test_claude_config_dir_is_searched_first(self):
        # same session id in both dirs: CLAUDE_CONFIG_DIR's copy and its window win; without it ~/.claude is listed first
        write_transcript(os.path.join(self.dir_a, "projects", self.key, C + ".jsonl"), 60_000, time.time() - 300)
        write_transcript(os.path.join(self.dir_x, "projects", self.key, C + ".jsonl"), 70_000, time.time() - 300)
        self.assertIn("parent cccccccc ctx 70K/500K", self.ctx("--state", "--session", C, cfg_env=self.dir_x))
        self.assertIn("parent cccccccc ctx 60K/350K", self.ctx("--state", "--session", C))

    def test_unknown_window_still_gets_a_band(self):
        os.remove(os.path.join(self.dir_a, "settings.json"))
        line = self.ctx("--state", "--session", A).splitlines()[0]
        self.assertIn("parent aaaaaaaa ctx 90K (written", line)
        m = PACE_RE.search(line)
        self.assertEqual((m.group(1), m.group(2)), ("90K", "normal"))  # 90K is below every shipped band

    def test_projects_shared_by_junction_listed_once(self):
        link = os.path.join(self.home, ".claude-y", "projects")
        os.makedirs(os.path.dirname(link))
        if not make_dir_link(link, os.path.join(self.dir_a, "projects")):
            self.skipTest("cannot create a directory link here")
        self.links.append(link)
        ids = [line.split()[0] for line in self.ctx("--active", "60").splitlines()]
        self.assertEqual(sorted(ids), ["aaaaaaaa", "bbbbbbbb"])


class Bands(unittest.TestCase):
    CFG = {"context.bands_k": {"default": [100, 200, 300], "haiku": [50, 60, 70]}}  # fixture values, not the shipped ones

    def rule(self, i):
        return dict(context_usage.BANDS)[i]

    def test_absolute_without_window(self):
        b = lambda t: context_usage.band(t, "opus", None, self.CFG)
        self.assertEqual(b(99_999), (0, "normal"))
        self.assertEqual(b(100_000), (100_000, self.rule(0)))
        self.assertEqual(b(250_000), (200_000, self.rule(1)))
        self.assertEqual(b(900_000), (300_000, self.rule(2)))

    def test_large_window_never_raises(self):
        self.assertEqual(context_usage.band(250_000, "opus", 1_000_000, self.CFG), (200_000, self.rule(1)))

    def test_small_window_clamps_below_auto_compact(self):
        # W = 200K: auto at 0.97 x 200K = 194K, minus one 20K report cycle -> every band at most 174K
        self.assertEqual(context_usage.band(150_000, "opus", 200_000, self.CFG), (100_000, self.rule(0)))
        self.assertEqual(context_usage.band(174_000, "opus", 200_000, self.CFG), (174_000, self.rule(2)))

    def test_family_entry_else_default(self):
        self.assertEqual(context_usage.band(65_000, "haiku", None, self.CFG), (60_000, self.rule(1)))
        self.assertEqual(context_usage.band(65_000, "sonnet", None, self.CFG), (0, "normal"))
        self.assertEqual(context_usage.band(150_000, None, None, self.CFG), (100_000, self.rule(0)))  # unknown model -> default


if __name__ == "__main__":
    unittest.main()
