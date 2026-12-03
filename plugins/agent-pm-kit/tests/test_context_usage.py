"""context_usage.py reads a session from the config dir that holds it: CLAUDE_CONFIG_DIR first, then ~/.claude and ~/.claude-*; autoCompactWindow in settings.json is never read.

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


def write_transcript(path, tokens, mtime, prompt="plan the release"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    rows = [{"type": "user", "message": {"role": "user", "content": prompt}},
            {"type": "assistant", "isSidechain": False,
             "message": {"model": MODEL, "stop_reason": "end_turn",
                         "usage": {"input_tokens": 1, "cache_read_input_tokens": tokens - 1, "cache_creation_input_tokens": 0}}}]
    with open(path, "w", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in rows))
    os.utime(path, (mtime, mtime))


def write_settings(cfg, window):
    os.makedirs(cfg, exist_ok=True)
    with open(os.path.join(cfg, ".claude.json"), "w", encoding="utf-8") as f:  # what makes a ~/.claude-* sibling a config dir (lib/account.mjs candidates)
        f.write("{}")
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

    def ctx(self, *args, cfg_env=None, extra={}):
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")}
        env.update(HOME=self.home, USERPROFILE=self.home)
        if cfg_env:
            env["CLAUDE_CONFIG_DIR"] = cfg_env
        env.update(extra)
        r = subprocess.run([sys.executable, CTX, "--cwd", self.cwd, *args], env=env, capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout

    def test_state_finds_newest_session_in_claude_x_with_its_window(self):
        # B exists only in ~/.claude-x; the settings' autoCompactWindow adds no /W
        self.assertIn("parent bbbbbbbb ctx 120K (written", self.ctx("--state"))

    def test_session_and_hook_transcript_found_in_their_own_dir(self):
        self.assertIn("parent aaaaaaaa ctx 90K (written", self.ctx("--state", "--session", A))
        self.assertIn("parent bbbbbbbb ctx 120K (written", self.ctx("--state", "--session", B))
        self.assertIn("parent bbbbbbbb ctx 120K (written", self.ctx("--state", "--transcript", self.b))

    def test_shell_in_project_subdir_still_finds_session(self):
        # the shell cd'd into <proj>/sub: the harness's transcript_path is keyed by the subdir and does not exist
        sub = os.path.join(self.cwd, "plugins", "kit")
        os.makedirs(sub)
        ghost = os.path.join(self.dir_x, "projects", project_key(sub), B + ".jsonl")
        self.assertIn("parent bbbbbbbb ctx 120K (written", self.ctx("--state", "--cwd", sub, "--transcript", ghost))
        self.assertIn("parent aaaaaaaa ctx 90K (written", self.ctx("--state", "--cwd", sub, "--session", A))
        self.assertIn("parent bbbbbbbb ctx 120K (written", self.ctx("--state", "--cwd", sub))
        self.assertIn("bbbbbbbb", self.ctx("--active", "60", "--cwd", sub))

    def test_claude_config_dir_is_searched_first(self):
        # same session id in both dirs: CLAUDE_CONFIG_DIR's copy wins; without it ~/.claude is listed first
        write_transcript(os.path.join(self.dir_a, "projects", self.key, C + ".jsonl"), 60_000, time.time() - 300)
        write_transcript(os.path.join(self.dir_x, "projects", self.key, C + ".jsonl"), 70_000, time.time() - 300)
        self.assertIn("parent cccccccc ctx 70K (written", self.ctx("--state", "--session", C, cfg_env=self.dir_x))
        self.assertIn("parent cccccccc ctx 60K (written", self.ctx("--state", "--session", C))

    def test_bands_off_parent_line_has_ctx_only(self):
        cfgdir = os.path.join(self.home, ".agent-pm-kit", "delegation-orchestrator")
        os.makedirs(cfgdir)
        with open(os.path.join(cfgdir, "config.json"), "w", encoding="utf-8") as f:
            json.dump({"context.bands_k": {"opus": "off"}}, f)
        line = self.ctx("--state", "--session", A).splitlines()[0]
        self.assertRegex(line, r"^parent aaaaaaaa ctx 90K \(written [^)]*\)$")

    def test_t3_pm_session_gets_self_compact_text_unless_setup_said_no(self):
        write_transcript(os.path.join(self.dir_a, "projects", self.key, C + ".jsonl"), 1_000_000, time.time() - 60)  # above every shipped stop band
        stop = lambda **e: self.ctx("--state", "--session", C, extra=e).splitlines()[0]
        self.assertIn("ask for /compact", stop())
        self.assertIn("t3_thread_send mode queue", stop(T3CODE_THREAD_ID="0e69b4ff-1111-4222-8333-444455556666"))
        self.assertIn("ask for /compact", stop(T3CODE_THREAD_ID="thread:delegated-task:x"))  # a worker thread is no PM session
        state = os.path.join(self.home, ".agent-pm-kit")
        os.makedirs(state, exist_ok=True)
        with open(os.path.join(state, "setup.json"), "w", encoding="utf-8") as f:
            json.dump({"t3": False}, f)
        self.assertIn("ask for /compact", stop(T3CODE_THREAD_ID="0e69b4ff-1111-4222-8333-444455556666"))

    def test_parent_line_matches_pace_regex(self):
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

    def test_worker_by_sender_stripped_brief_or_session_acct_thread(self):
        now = time.time()
        sender = '[T3 Code: the agent in T3 thread "pm-thread-1" sent this message, not the user.]\n'
        brief = sender + "\nAct as the implementer sub-agent for this task.\n\nRole: implementer\nTask: rel-notes\n\nWrite the notes."
        pm = sender + "\nReview the release plan."  # a PM launched by another agent: sender line, no brief
        proj = os.path.join(self.dir_a, "projects", self.key)
        write_transcript(os.path.join(proj, "dddddddd-worker.jsonl"), 30_000, now - 30, prompt=brief)
        write_transcript(os.path.join(proj, "eeeeeeee-pm.jsonl"), 40_000, now - 20, prompt=pm)
        write_transcript(os.path.join(proj, "gggggggg-delegated.jsonl"), 50_000, now - 10)  # plain prompts: only the session-acct rows make them children
        write_transcript(os.path.join(proj, "hhhhhhhh-delegated.jsonl"), 60_000, now - 5)
        os.makedirs(os.path.join(self.home, ".agent-pm-kit"), exist_ok=True)
        with open(os.path.join(self.home, ".agent-pm-kit", "session-acct.jsonl"), "w", encoding="utf-8") as f:
            for sid in ("gggggggg-delegated", "hhhhhhhh-delegated"):
                f.write(json.dumps({"t": now - 10, "session_id": sid, "acct": "a1", "cfg": ".claude", "source": "startup",
                                    "thread": "thread:delegated-task:command%3Amcp%3Aabc"}) + "\n")
        out = self.ctx("--state")
        self.assertIn("parent eeeeeeee ctx 40K (written", out)  # newest non-worker: the brief and the delegated rows are workers
        self.assertIn("child rel-notes active", out)  # sender line + brief -> child
        self.assertEqual(out.count("child ? active"), 2)  # two delegated children with no Task: line -> one line each


class Bands(unittest.TestCase):
    CFG = {"context.bands_k": {"default": [100, 200, 300], "haiku": [50, 60, 70], "fable": "off"}}  # fixture values, not the shipped ones

    def rule(self, i):
        return dict(context_usage.BANDS)[i]

    def test_absolute(self):
        b = lambda t: context_usage.band(t, "opus", self.CFG)
        self.assertEqual(b(99_999), (0, "normal"))
        self.assertEqual(b(100_000), (100_000, self.rule(0)))
        self.assertEqual(b(250_000), (200_000, self.rule(1)))
        self.assertEqual(b(900_000), (300_000, self.rule(2)))

    def test_family_entry_else_default(self):
        self.assertEqual(context_usage.band(65_000, "haiku", self.CFG), (60_000, self.rule(1)))
        self.assertEqual(context_usage.band(65_000, "sonnet", self.CFG), (0, "normal"))
        self.assertEqual(context_usage.band(150_000, None, self.CFG), (100_000, self.rule(0)))  # unknown model -> default

    def test_t3_text_for_land_and_stop_only(self):
        self.assertEqual(context_usage.band(250_000, "opus", self.CFG, t3=True), (200_000, context_usage.T3_RULES[1]))
        self.assertEqual(context_usage.band(150_000, "opus", self.CFG, t3=True), (100_000, self.rule(0)))

    def test_off_family_has_no_band(self):
        self.assertIsNone(context_usage.band(900_000, "fable", self.CFG))


class Workers(unittest.TestCase):
    def test_is_worker_row_decides_else_brief_after_leading_sender_line(self):
        from quota_lib import is_worker, strip_sender  # imported here: the other classes stay green on a tree without them
        sender = '[T3 Code: the agent in T3 thread "pm-thread-1" sent this message, not the user.]\n'
        brief = "Act as the reviewer sub-agent for this task.\n\nTask: x"
        self.assertTrue(is_worker(None, brief))  # no row: the brief itself
        self.assertTrue(is_worker(None, sender + "\n" + brief))  # no row: the brief behind the sender line
        self.assertFalse(is_worker(None, sender + "\nReview it."))  # no row, no brief: a PM started by an agent
        self.assertFalse(is_worker(None, "Owner note.\n" + sender + "\n" + brief))  # only the first line is a sender line
        self.assertTrue(is_worker("thread:delegated-task:x", "Review it."))  # a delegated row decides, brief or not
        self.assertFalse(is_worker("0e69b4ff-1111-4222-8333-444455556666", brief))  # a row that is not delegated decides
        self.assertEqual(strip_sender(sender + "\n" + brief), "\n" + brief)  # exactly the one leading line goes
        self.assertEqual(strip_sender("no sender\nline"), "no sender\nline")


class HistoryWorkers(unittest.TestCase):
    def test_sender_line_stripped_before_brief_detection(self):
        import quota_lib as q  # imported here: the other classes stay green on a tree without it
        sender = '[T3 Code: the agent in T3 thread "pm-thread-1" sent this message, not the user.]\n\n'
        tmp = tempfile.mkdtemp(prefix="ctx-history-test-")
        self.addCleanup(shutil.rmtree, tmp, True)
        prompts = {"aaaaaaaa-line": sender + "Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: rel-notes\n\nWrite the notes.",
                   "bbbbbbbb-legacy": sender + "Act as the tester sub-agent for this task.\n\nRole: tester\nWork on task `legacy-x`.",
                   "cccccccc-pm": sender + "Review the release plan.",  # a PM launched by another agent: sender line, no brief
                   "dddddddd-plain": "plan the release"}
        for sid, prompt in prompts.items():  # compact JSON: quota_parse reads a user row only when it holds '"type":"user"' (T3 and Claude write it so)
            path = os.path.join(tmp, "projects", "proj", sid + ".jsonl")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps({"type": "user", "message": {"role": "user", "content": prompt}}, separators=(",", ":")) + "\n")
            os.utime(path, (time.time() - 10, time.time() - 10))
        saved, q._store = q._store, lambda: None  # no cache: the test writes nothing under the state dir
        self.addCleanup(setattr, q, "_store", saved)
        _, sess = q.load_usage(roots=[(q.LOCAL, os.path.join(tmp, "projects"))], resolve=lambda sid, t: "a1", acct_log=os.path.join(tmp, "no-session-acct.jsonl"))
        by_id = {m["id"]: m for m in sess.values()}
        self.assertEqual([by_id[s]["delegated"] for s in prompts], [True, True, False, False])
        self.assertEqual((by_id["aaaaaaaa-line"]["task"], by_id["aaaaaaaa-line"]["task_src"]), ("rel-notes", "line"))  # sender line + composed brief -> its Task: line
        self.assertEqual((by_id["bbbbbbbb-legacy"]["task"], by_id["bbbbbbbb-legacy"]["task_src"]), ("legacy-x", "legacy"))  # older pattern behind the sender line
        self.assertIsNone(by_id["cccccccc-pm"]["task"])


if __name__ == "__main__":
    unittest.main()
