"""context_usage.py reads a session from the config dir that holds it: CLAUDE_CONFIG_DIR first, then ~/.claude and ~/.claude-*; autoCompactWindow in settings.json is never read.

Reads: a temp HOME (~/.claude, ~/.claude-x, ~/.claude-y with a shared projects link); scripts/context_usage.py as a subprocess
Default: read-only
"""
import json, os, re, shutil, subprocess, sys, tempfile, time, unittest

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts")
CTX = os.path.join(SCRIPTS, "context_usage.py")
sys.path.insert(0, SCRIPTS)
import context_usage  # noqa: E402
PACE_RE = re.compile(r"ctx (\S+) .*?band: (.*)$")  # lib/pace.ts summarize(); restated: the parent line must keep matching it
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


def compact_row(t, sidechain=False):
    """A compact_boundary record stamped at epoch t (what Claude Code appends on /compact)."""
    return {"type": "system", "subtype": "compact_boundary", "isSidechain": sidechain, "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".000Z",
            "compactMetadata": {"trigger": "manual", "preTokens": 90_000, "postTokens": 9_000}}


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

    def run_ctx(self, *args, cfg_env=None, extra={}):
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")}
        env.update(HOME=self.home, USERPROFILE=self.home)
        if cfg_env:
            env["CLAUDE_CONFIG_DIR"] = cfg_env
        env.update(extra)
        return subprocess.run([sys.executable, CTX, "--cwd", self.cwd, *args], env=env, capture_output=True, text=True, encoding="utf-8")

    def ctx(self, *args, cfg_env=None, extra={}):
        r = self.run_ctx(*args, cfg_env=cfg_env, extra=extra)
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
        notice = "tell the manager once that /compact is clean (a notice, not a question)"
        self.assertIn(notice, stop())
        self.assertIn("t3_thread_send mode queue, threadId 0e69b4ff-1111-4222-8333-444455556666, message `/compact`", stop(T3CODE_THREAD_ID="0e69b4ff-1111-4222-8333-444455556666"))
        self.assertIn(notice, stop(T3CODE_THREAD_ID="thread:delegated-task:x"))  # a worker thread is no PM session
        state = os.path.join(self.home, ".agent-pm-kit")
        os.makedirs(state, exist_ok=True)
        with open(os.path.join(state, "setup.json"), "w", encoding="utf-8") as f:
            json.dump({"t3": False}, f)
        self.assertIn(notice, stop(T3CODE_THREAD_ID="0e69b4ff-1111-4222-8333-444455556666"))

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

    # worker lines: ledger dispatch/report rows (lib/dispatch-log.ts) of the project --cwd is in, account from session-acct rows
    @staticmethod
    def iso(t):
        return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".000Z"

    def write_ledger(self, rows):
        path = os.path.join(self.cwd, "docs", ".agent", ".ledger.jsonl")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))

    def worker_out(self):
        return [line for line in self.ctx("--state").splitlines() if line.startswith("worker")]

    def test_worker_lines_running_reported_and_account_from_session_acct(self):
        now, iso = time.time(), self.iso
        d = lambda **r: {"t": "dispatch", "session": A, "role": "implementer", "nodes": [], **r}
        self.write_ledger([
            d(ts=iso(now - 120), tool="delegate_task", id="node:delegated-task:run12345", thread="thread:delegated-task:run12345", task="impl-x", nodes=["G3e", "G3c"], model="claude-sonnet-5-5"),
            d(ts=iso(now - 3600), tool="Agent", id="c7d8e9f0", task="audit", role="researcher", model="claude-opus-5-5"),
            {"t": "report", "ts": iso(now - 600), "session": A, "id": "c7d8e9f0", "status": "completed"},
            d(ts=iso(now - 20 * 3600), tool="Agent", id="lost0001", task="lost-one"),  # no report ever: running however old
            d(ts=iso(now - 20 * 3600), tool="Agent", id="old00001", task="old-done"),
            {"t": "report", "ts": iso(now - 19 * 3600), "session": A, "id": "old00001", "status": "completed"},  # reported outside --hours 12: not listed
        ])
        os.makedirs(os.path.join(self.home, ".agent-pm-kit"), exist_ok=True)
        with open(os.path.join(self.home, ".agent-pm-kit", "session-acct.jsonl"), "w", encoding="utf-8") as f:
            for sid, thread, acct in ((A, "", "fedcba9876543210"), ("iiiiiiii-worker", "thread:delegated-task:run12345", "abcdef0123456789")):
                f.write(json.dumps({"t": now - 3000, "session_id": sid, "acct": acct, "cfg": ".claude", "source": "startup", "thread": thread}) + "\n")
        self.assertEqual(self.worker_out(), [
            "worker impl-x running 2m ago claude-sonnet-5-5 acct abcdef nodes G3e (+1) [run12345]",  # delegate_task: the worker thread's session-acct row
            "worker lost-one running 20h00m ago ? acct fedcba nodes - [lost0001]",  # native Agent: the dispatching session's row; no model recorded
            "worker audit reported:completed 10m ago claude-opus-5-5 acct fedcba nodes - [c7d8e9f0]",
        ])
        self.assertNotIn("not derivable locally", self.ctx("--state"))  # the worker lines replace the typed-by-hand pointer

    def test_worker_lines_node_counts(self):
        now = time.time()
        self.write_ledger([
            {"t": "dispatch", "ts": self.iso(now - 60 * (i + 1)), "session": A, "id": f"node000{i}", "task": task, "nodes": nodes}
            for i, (task, nodes) in enumerate((("none", []), ("one", ["item"]), ("several", ["item", "code", "test"])))
        ])
        self.assertEqual(self.worker_out(), [
            "worker none running 1m ago ? acct ? nodes - [node0000]",
            "worker one running 2m ago ? acct ? nodes item [node0001]",
            "worker several running 3m ago ? acct ? nodes item (+2) [node0002]",
        ])

    def test_worker_lines_capped_at_ten_with_a_more_line(self):
        now = time.time()
        self.write_ledger([{"t": "dispatch", "ts": self.iso(now - 60 * (i + 1)), "session": A, "tool": "Agent", "id": f"w{i:07d}", "task": f"t{i}", "nodes": []} for i in range(12)])
        out = self.worker_out()
        self.assertEqual((len(out), out[0], out[-2], out[-1]), (11, "worker t0 running 1m ago ? acct ? nodes - [w0000000]", "worker t9 running 10m ago ? acct ? nodes - [w0000009]", "worker (+2 more)"))

    def test_no_ledger_or_no_dispatch_row_leaves_state_output_unchanged(self):
        before = self.ctx("--state")
        self.assertEqual(self.worker_out(), [])
        self.write_ledger([{"t": "req", "ts": self.iso(time.time()), "id": "req:1"}])  # a ledger with no dispatch row
        self.assertEqual(self.ctx("--state").splitlines()[1:], before.splitlines()[1:])  # all but the parent line (its age may tick)

    # --extend: the manager's yes for one PM session; the state file lives under the temp HOME
    def a_path(self):
        return os.path.join(self.dir_a, "projects", self.key, A + ".jsonl")

    def extend_state(self):
        with open(os.path.join(self.home, ".agent-pm-kit", "context-extend.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_extend_quiet_below_k_then_stop_text_t3_and_not(self):
        self.assertEqual(len(self.ctx("--extend", "100", "--session", A).splitlines()), 1)  # one confirmation line
        line = self.ctx("--state", "--session", A).splitlines()[0]  # A is at 90K
        self.assertEqual(PACE_RE.search(line).group(2), "normal (extended to 100K by the PM)")
        write_transcript(self.a_path(), 120_000, time.time() - 60)  # the session grows past K
        stop = f"stop: run `docs_state.py show --clean --session {A}`; clean -> tell the manager once that /compact is clean (a notice, not a question); not clean -> finish the blocking item first"
        self.assertIn(f"band: 100K: extension 100K reached: {stop}", self.ctx("--state", "--session", A).splitlines()[0])
        t3 = self.ctx("--state", "--session", A, extra={"T3CODE_THREAD_ID": "0e69b4ff-1111-4222-8333-444455556666"}).splitlines()[0]
        self.assertIn(f"band: 100K: extension 100K reached: stop: queue /compact now (`docs_state.py show --clean --session {A}` must exit 0, else finish the blocking item first): "
                      "t3_thread_send mode queue, threadId 0e69b4ff-1111-4222-8333-444455556666, message `/compact`; then the same call with message "
                      "`[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.`", t3)

    def test_extend_refused_at_or_below_current_context_and_for_a_bad_k(self):
        for k in ("90", "0", "x"):  # A is at 90K: 90 is not above it; 0 and x are no K
            r = self.run_ctx("--extend", k, "--session", A)
            self.assertEqual(r.returncode, 2, k)
            self.assertEqual(len(r.stderr.splitlines()), 1, r.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.home, ".agent-pm-kit", "context-extend.json")))  # a refusal writes nothing

    def test_extend_off_clears_and_default_session_is_the_one_state_names(self):
        self.assertIn("bbbbbbbb", self.ctx("--extend", "200"))  # no --session: B, the newest PM transcript (120K)
        self.assertEqual(list(self.extend_state()), [B])
        self.ctx("--extend", "off", "--session", B)
        self.assertEqual(self.extend_state(), {})
        self.assertTrue(self.ctx("--state", "--session", B).splitlines()[0].endswith("band: normal"))

    def test_extend_compaction_after_set_voids_it_and_the_next_write_drops_it(self):
        self.ctx("--extend", "100", "--session", A)
        with open(self.a_path(), "a", encoding="utf-8") as f:
            f.write(json.dumps(compact_row(time.time() + 60)) + "\n")  # a main-thread /compact after set
        self.assertTrue(self.ctx("--state", "--session", A).splitlines()[0].endswith("band: normal"))  # void: the bands apply again
        self.ctx("--extend", "200", "--session", B)
        self.assertEqual(list(self.extend_state()), [B])  # the next write drops A's void entry

    def test_extend_only_a_main_thread_compaction_after_set_ends_it(self):
        self.ctx("--extend", "100", "--session", A)
        with open(self.a_path(), encoding="utf-8") as f:
            text = f.read()
        with open(self.a_path(), "w", encoding="utf-8") as f:  # an older compaction before the usage row, a subagent's compaction after set
            f.write(json.dumps(compact_row(time.time() - 3600)) + "\n" + text + json.dumps(compact_row(time.time() + 60, sidechain=True)) + "\n")
        self.assertIn("band: normal (extended to 100K by the PM)", self.ctx("--state", "--session", A))
        with open(self.a_path(), "a", encoding="utf-8") as f:
            f.write(json.dumps(compact_row(time.time() + 60)) + "\n")  # the main thread's, after set
        self.assertTrue(self.ctx("--state", "--session", A).splitlines()[0].endswith("band: normal"))

    # --extend for a native worker: the PM's yes to a `need`, keyed by the agent id its cap message names
    def agent_file(self, tokens):
        p = os.path.join(self.dir_a, "projects", self.key, A, "subagents", "agent-w1.jsonl")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        row = {"type": "assistant", "isSidechain": True, "agentId": "w1",
               "message": {"model": MODEL, "usage": {"input_tokens": 1, "cache_read_input_tokens": tokens - 1, "cache_creation_input_tokens": 0}}}
        with open(p, "w", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")
        return p

    def test_extend_an_agent_id_reads_its_own_transcript_and_its_own_compaction_ends_it(self):
        p = self.agent_file(150_000)
        r = self.run_ctx("--extend", "150", "--session", "w1")  # at 150K: not above its own context (the parent A is at 90K)
        self.assertEqual((r.returncode, r.stderr.strip()), (2, "refused: w1 is at 150K already; --extend 150K must be above that"))
        self.assertIn("extension of w1 set to 200K", self.ctx("--extend", "200", "--session", "w1"))
        self.assertEqual(list(self.extend_state()), ["w1"])
        self.assertEqual(json.loads(self.ctx("--json", "--session", A, "--agent", "w1"))["extend"], 200)
        self.assertIsNone(json.loads(self.ctx("--json", "--session", A))["extend"])  # the parent's own key is unset
        self.assertTrue(self.ctx("--state", "--session", A).splitlines()[0].endswith("band: normal"))  # a worker's grant never moves the PM band
        with open(self.a_path(), "a", encoding="utf-8") as f:
            f.write(json.dumps(compact_row(time.time() + 60)) + "\n")  # the parent's main-thread compaction: not the worker's
        self.assertEqual(json.loads(self.ctx("--json", "--session", A, "--agent", "w1"))["extend"], 200)
        with open(p, "a", encoding="utf-8") as f:
            f.write(json.dumps(compact_row(time.time() + 60, sidechain=True)) + "\n")  # its own compaction
        self.assertIsNone(json.loads(self.ctx("--json", "--session", A, "--agent", "w1"))["extend"])
        self.ctx("--extend", "200", "--session", B)
        self.assertEqual(list(self.extend_state()), [B])  # the next write drops the void w1 entry


class Bands(unittest.TestCase):
    CFG = {"context.bands_k": {"default": [100, 200, 300], "haiku": [50, 60, 70], "fable": "off"}}  # fixture values, not the shipped ones

    def rule(self, i):
        return dict(context_usage.BANDS)[i].replace("{session}", "<session id>")  # no session given: the placeholder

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

    THREAD = "0e69b4ff-1111-4222-8333-444455556666"

    def test_t3_text_for_land_and_stop_only(self):
        at, rule = context_usage.band(250_000, "opus", self.CFG, t3=self.THREAD)
        self.assertEqual(at, 200_000)
        self.assertIn(f"threadId {self.THREAD}, message `/compact`", rule)
        self.assertNotIn("{thread}", rule)
        self.assertIn("--clean --session S1`", context_usage.band(250_000, "opus", self.CFG, t3=self.THREAD, session="S1")[1])  # the PM's session id fills the check
        self.assertNotIn("{session}", rule)
        self.assertEqual(context_usage.band(150_000, "opus", self.CFG, t3=self.THREAD), (100_000, self.rule(0)))  # scope has no T3 text
        self.assertEqual(context_usage.rule_text(1), self.rule(1))  # no thread id: the non-T3 text
        self.assertEqual(context_usage.t3_thread({}), "")
        self.assertEqual(context_usage.t3_thread({"T3CODE_THREAD_ID": "thread:delegated-task:x"}), "")  # a worker thread: no PM session, setup.json not read

    def test_off_family_has_no_band(self):
        self.assertIsNone(context_usage.band(900_000, "fable", self.CFG))

    def test_extension_normal_below_k_then_stop_text_from_k(self):
        b = lambda t, **e: context_usage.band(t, "opus", self.CFG, **e)
        self.assertEqual(b(99_999, ext=100), (0, "normal (extended to 100K by the PM)"))
        self.assertEqual(b(250_000, ext=300), (0, "normal (extended to 300K by the PM)"))  # the configured land band (200K) does not apply
        self.assertEqual(b(100_000, ext=100), (100_000, "extension 100K reached: " + self.rule(2)))
        self.assertEqual(b(100_000, ext=100, t3=self.THREAD), (100_000, "extension 100K reached: " + context_usage.T3_RULES[2].replace("{thread}", self.THREAD).replace("{session}", "<session id>")))
        self.assertIsNone(context_usage.band(900_000, "fable", self.CFG, ext=100))  # bands off for the family: no extension either

    def test_land_and_stop_texts_name_the_extension(self):
        self.assertIn("work in flight needs more room -> extend yourself (`context_usage.mjs --extend K`), stating the size and reason", self.rule(1))
        for text in (context_usage.T3_RULES[1], context_usage.T3_RULES[2]):  # one action each: no ask-the-manager branch left
            self.assertNotIn("ask the manager", text)
            self.assertNotIn("unless the manager extends", text)
        self.assertIn("threadId {thread}", context_usage.T3_RULES[2])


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
                   "bbbbbbbb-older": sender + "Act as the tester sub-agent for this task.\n\nRole: tester\nWork on task `older-x`.",
                   "cccccccc-pm": sender + "Review the release plan.",  # a PM launched by another agent: sender line, no brief
                   "dddddddd-plain": "plan the release"}
        for sid, prompt in prompts.items():  # compact JSON: quota_parse reads a user row only when it holds '"type":"user"' (T3 and Claude write it so)
            path = os.path.join(tmp, "projects", "proj", sid + ".jsonl")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps({"type": "user", "message": {"role": "user", "content": prompt}}, separators=(",", ":")) + "\n")
            os.utime(path, (time.time() - 10, time.time() - 10))
        # the owner's delegate_task calls record the two briefs as T3 composed them (task text: no preamble, no sender line) = the history evidence for aaaa and bbbb
        owner = [{"type": "user", "message": {"role": "user", "content": "Owner: dispatch the two briefs."}},
                 {"type": "assistant", "message": {"id": "own-1", "role": "assistant", "content": [
                     {"type": "tool_use", "id": "tu-a", "name": "mcp__t3-code__delegate_task", "input": {"task": "Role: implementer\nTask: rel-notes\n\nWrite the notes.", "role": "implementer"}},
                     {"type": "tool_use", "id": "tu-b", "name": "mcp__t3-code__delegate_task", "input": {"task": "Role: tester\nWork on task `older-x`.", "role": "tester"}}]}},
                 {"type": "user", "message": {"role": "user", "content": [
                     {"type": "tool_result", "tool_use_id": "tu-a", "content": json.dumps({"childThreadId": "thread:delegated-task:command%3Amcp%3Aaaaaaaa"})},
                     {"type": "tool_result", "tool_use_id": "tu-b", "content": json.dumps({"childThreadId": "thread:delegated-task:command%3Amcp%3Abbbbbbbb"})}]}}]
        path = os.path.join(tmp, "projects", "proj", "eeeeeeee-owner.jsonl")
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(json.dumps(r, separators=(",", ":")) for r in owner) + "\n")
        os.utime(path, (time.time() - 10, time.time() - 10))
        saved, q._store = q._store, lambda: None  # no cache: the test writes nothing under the state dir
        self.addCleanup(setattr, q, "_store", saved)
        _, sess = q.load_usage(roots=[(q.LOCAL, os.path.join(tmp, "projects"))], resolve=lambda sid, t: "a1", acct_log=os.path.join(tmp, "no-session-acct.jsonl"))
        by_id = {m["id"]: m for m in sess.values()}
        # brief_core matches the recorded brief only once the sender line is gone (and the lstrip): aaaa/bbbb True via that; cccc has no brief
        self.assertEqual([by_id[s]["delegated"] for s in prompts], [True, True, False, False])
        self.assertEqual(by_id["aaaaaaaa-line"]["task"], "rel-notes")  # sender line + composed brief -> its Task: line
        self.assertIsNone(by_id["bbbbbbbb-older"]["task"])  # older pattern behind the sender line: untaskable, no fallback
        self.assertIsNone(by_id["cccccccc-pm"]["task"])


class Labels(unittest.TestCase):
    def test_a_brief_citing_its_state_note_is_named_by_the_task(self):
        brief = "Act as the implementation sub-agent. State note: `D:/a b/.agent-pm-kit/state-notes/E--p/req7-task.md`"
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "t.jsonl")
            with open(path, "w", encoding="utf-8") as f:
                f.write(json.dumps({"type": "user", "message": {"content": brief}}) + "\n")
            self.assertEqual(context_usage.label(path), "req7-task")


class QuotaLines(unittest.TestCase):
    def test_account_without_cfg_uses_own_platform_log_never_claude(self):
        import _paths, quota_lib
        tmp = tempfile.mkdtemp(prefix="ctx-quota-lines-")
        self.addCleanup(shutil.rmtree, tmp, True)
        os.makedirs(os.path.join(tmp, ".claude"), exist_ok=True)
        with open(os.path.join(tmp, ".claude", "usage-now.json"), "w", encoding="utf-8") as f:
            json.dump({"five_hour": {"used_percentage": 99}, "seven_day": {"used_percentage": 88, "resets_at": 2000}, "written_at": 1000}, f)
        accts_file = os.path.join(tmp, "accounts.json")
        with open(accts_file, "w", encoding="utf-8") as f:
            json.dump({"accounts": {"claude1": {"cfg": ".claude"}, "codex": {"platform": "codex"}}}, f)
        log_file = os.path.join(tmp, "usage-log.jsonl")
        saved = (_paths.HOME, _paths.ACCOUNTS, quota_lib.LOG)
        _paths.HOME, _paths.ACCOUNTS, quota_lib.LOG = tmp, accts_file, log_file
        self.addCleanup(setattr, _paths, "HOME", saved[0])
        self.addCleanup(setattr, _paths, "ACCOUNTS", saved[1])
        self.addCleanup(setattr, quota_lib, "LOG", saved[2])
        lines = context_usage.quota_lines(1100)
        self.assertIn("quota claude 5h 99% 7d 88%", lines[0])
        self.assertEqual(lines[1], "quota codex: no reading")
        with open(log_file, "w", encoding="utf-8") as f:
            f.write(json.dumps({"t": 1050, "platform": "codex", "acct": "codex", "used5": 12, "reset5": 5000, "used7": 34, "reset": 9000}) + "\n")
        lines = context_usage.quota_lines(1100)
        self.assertIn("quota codex 5h 12% 7d 34%", lines[1])


CX = "11111111-1111-4111-8111-111111111111"  # a Codex session id: the UUID ending its rollout name (a lint_public allowed synthetic)
OLD = "22222222-2222-4222-8222-222222222222"
CX_MODEL = "gpt-5.5"


def codex_stamp(t):
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + ".000Z"


def codex_token_row(t, tokens):
    """A token_count event_msg with info (what Codex writes per response): last_token_usage.input_tokens = the prompt of the last request."""
    return {"timestamp": codex_stamp(t), "type": "event_msg",
            "payload": {"type": "token_count", "info": {"last_token_usage": {"input_tokens": tokens, "output_tokens": 500}, "model_context_window": 258_400}}}


class CodexRollouts(unittest.TestCase):
    """--platform codex on a synthetic rollout under a temp HOME (CODEX_HOME blank: the real ~/.codex is never read)."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="ctx-codex-test-")
        self.home = os.path.join(self.tmp, "home")
        self.cwd = os.path.join(self.tmp, "work", "proj")
        os.makedirs(self.cwd)
        self.root = os.path.join(self.home, ".codex")
        self.path = os.path.join(self.root, "sessions", "2026", "12", "13", f"rollout-2026-12-13T10-00-00-{CX}.jsonl")
        self.write_rollout(150_000)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_rollout(self, tokens):
        """Rollout ending in a rate-limit-only token_count (info null: skipped), so the last token_count with info is the one read."""
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        now = time.time()
        rows = [{"timestamp": codex_stamp(now - 300), "type": "turn_context", "payload": {"model": CX_MODEL}},
                codex_token_row(now - 200, 80_000), codex_token_row(now - 100, tokens),
                {"timestamp": codex_stamp(now - 50), "type": "event_msg", "payload": {"type": "token_count", "info": None, "rate_limits": {}}}]
        with open(self.path, "w", encoding="utf-8") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))

    def append(self, row):
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")

    def run_ctx(self, *args):
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")}
        env.update(HOME=self.home, USERPROFILE=self.home, CODEX_HOME="")
        return subprocess.run([sys.executable, CTX, "--platform", "codex", "--cwd", self.cwd, *args], env=env, capture_output=True, text=True, encoding="utf-8")

    def ctx(self, *args):
        r = self.run_ctx(*args)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout

    def extend_state(self):
        with open(os.path.join(self.home, ".agent-pm-kit", "context-extend.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_report_reads_last_token_count_info_and_skips_rate_limit_only_rows(self):
        out = self.ctx("--session", CX)
        self.assertIn(f"session {CX}  model {CX_MODEL}", out)
        self.assertIn("context 150,000 / 258,400 = 58.0 %", out)
        self.assertIn("verdict: ok", out)
        self.assertIn("context 150,000 / 258,400", self.ctx("--transcript", self.path))  # a hook's transcript_path form

    def test_model_read_from_a_turn_context_past_the_first_tail_window(self):
        # one long turn: > 64 KiB of items between its turn_context and the last token_count
        for _ in range(40):
            self.append({"timestamp": codex_stamp(time.time()), "type": "response_item", "payload": {"type": "function_call_output", "output": "x" * 5000}})
        self.append(codex_token_row(time.time(), 160_000))
        self.assertGreater(os.path.getsize(self.path), 3 * (1 << 16))
        out = self.ctx("--session", CX)
        self.assertIn(f"session {CX}  model {CX_MODEL}", out)
        self.assertIn("context 160,000 / 258,400", out)

    def test_active_lists_rollouts_written_in_the_window_only(self):
        old = os.path.join(self.root, "sessions", "2026", "12", "01", f"rollout-2026-12-01T10-00-00-{OLD}.jsonl")
        os.makedirs(os.path.dirname(old), exist_ok=True)
        with open(old, "w", encoding="utf-8") as f:
            f.write(json.dumps(codex_token_row(time.time() - 3600, 40_000)) + "\n")
        os.utime(old, (time.time() - 3 * 3600, time.time() - 3 * 3600))
        out = self.ctx("--active", "60")
        self.assertIn(f"{CX[:8]}    150,000", out)
        self.assertNotIn(OLD[:8], out)

    def test_state_is_the_parent_line_only_with_its_band(self):
        lines = self.ctx("--state", "--session", CX).splitlines()
        self.assertEqual(len(lines), 1, lines)
        self.assertTrue(lines[0].startswith(f"parent {CX[:8]} ctx 150K (written "), lines[0])
        self.assertEqual(PACE_RE.search(lines[0]).group(2), "normal")

    def test_json_carries_context_and_no_extension_until_one_is_set(self):
        r = json.loads(self.ctx("--json", "--session", CX))
        self.assertEqual((r["session"], r["tokens"], r["window"], r["extend"], r["compacts"]), (CX, 150_000, 258_400, None, []))

    def test_extend_quiet_below_k_then_stop_text_from_k_and_off_clears(self):
        self.assertEqual(len(self.ctx("--extend", "200", "--session", CX).splitlines()), 1)  # one confirmation line
        self.assertEqual(list(self.extend_state()), [CX])  # the same store as Claude's, keyed by the session id
        self.assertEqual(json.loads(self.ctx("--json", "--session", CX))["extend"], 200)
        self.assertEqual(PACE_RE.search(self.ctx("--state", "--session", CX)).group(2), "normal (extended to 200K by the PM)")
        self.write_rollout(220_000)  # the session grows past K
        stop = f"stop: run `docs_state.py show --clean --session {CX}`; clean -> tell the manager once that /compact is clean (a notice, not a question); not clean -> finish the blocking item first"
        self.assertIn(f"band: 200K: extension 200K reached: {stop}", self.ctx("--state", "--session", CX))
        self.ctx("--extend", "off", "--session", CX)
        self.assertEqual(self.extend_state(), {})
        self.assertNotIn("extension", self.ctx("--state", "--session", CX))

    def test_extend_refused_at_or_below_current_context(self):
        r = self.run_ctx("--extend", "150", "--session", CX)  # the session is at 150K
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertIn("is at 150K already", r.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.home, ".agent-pm-kit", "context-extend.json")))

    def test_compacted_record_after_set_voids_the_extension(self):
        self.ctx("--extend", "200", "--session", CX)
        self.append({"timestamp": codex_stamp(time.time() + 60), "type": "compacted", "payload": {}})
        self.assertIsNone(json.loads(self.ctx("--json", "--session", CX))["extend"])
        self.assertNotIn("extended", self.ctx("--state", "--session", CX))

    def test_context_compaction_item_after_set_also_voids_it(self):
        self.ctx("--extend", "200", "--session", CX)
        self.append({"timestamp": codex_stamp(time.time() + 60), "type": "event_msg",
                     "payload": {"type": "item_completed", "item": {"type": "ContextCompaction"}}})
        self.assertIsNone(json.loads(self.ctx("--json", "--session", CX))["extend"])

    def test_compaction_before_set_and_other_items_do_not_void_it(self):
        self.append({"timestamp": codex_stamp(time.time() - 3600), "type": "compacted", "payload": {}})
        self.append({"timestamp": codex_stamp(time.time() + 60), "type": "event_msg",
                     "payload": {"type": "item_completed", "item": {"type": "AgentMessage"}}})
        self.ctx("--extend", "200", "--session", CX)  # set now: the compaction above is older
        self.assertEqual(json.loads(self.ctx("--json", "--session", CX))["extend"], 200)


AGY_T3 = "44444444-4444-4444-8444-444444444444"  # lint_public allowed synthetic UUIDs
AGY_CLI = "55555555-5555-4555-8555-555555555555"
AGY_OLD = "66666666-6666-4666-8666-666666666666"
AGY_MODEL = "gemini-4-neon-low"


def agy_planner_row(t, inp, cache, model=AGY_MODEL):
    return {"type": "PLANNER_RESPONSE", "created_at": codex_stamp(t), "model": model, "input_tokens": inp, "cache_read_tokens": cache, "output_tokens": 200, "content": "ok"}


class AntigravityBrains(unittest.TestCase):
    """--platform antigravity on synthetic T3 and CLI brain fixtures under a temp HOME (never reads the real home)."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="ctx-agy-test-")
        self.home = os.path.join(self.tmp, "home")
        self.cwd = os.path.join(self.tmp, "work", "proj")
        os.makedirs(self.cwd)
        self.t3_path = os.path.join(self.home, ".t3", "userdata", "providers", "antigravity", "inst-a", "antigravity-acp", "brain", AGY_T3, ".system_generated", "logs", "transcript_full.jsonl")
        self.cli_path = os.path.join(self.home, ".gemini", "antigravity-cli", "brain", AGY_CLI, ".system_generated", "logs", "transcript_full.jsonl")
        self.write_brain(self.t3_path, 150_000)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write_brain(self, path, tokens, model=AGY_MODEL):
        """Brain ending in a PLANNER_RESPONSE without token counts (skipped), so the last one with counts is read."""
        os.makedirs(os.path.dirname(path), exist_ok=True)
        now = time.time()
        rows = [
            {"type": "USER_INPUT", "created_at": codex_stamp(now - 300), "content": "Role: implementer\nTask: synthetic-g4"},
            agy_planner_row(now - 200, 30_000, 50_000, model=model),
            agy_planner_row(now - 100, 40_000, tokens - 40_000, model=model),
            {"type": "PLANNER_RESPONSE", "created_at": codex_stamp(now - 50), "model": model, "content": "no counts"},
        ]
        with open(path, "w", encoding="utf-8") as f:
            f.write("".join(json.dumps(r) + "\n" for r in rows))

    def run_ctx(self, *args):
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")}
        env.update(HOME=self.home, USERPROFILE=self.home)
        return subprocess.run([sys.executable, CTX, "--platform", "antigravity", "--cwd", self.cwd, *args], env=env, capture_output=True, text=True, encoding="utf-8")

    def ctx(self, *args):
        r = self.run_ctx(*args)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout

    def extend_state(self):
        with open(os.path.join(self.home, ".agent-pm-kit", "context-extend.json"), encoding="utf-8") as f:
            return json.load(f)

    def test_report_sums_input_and_cache_read_and_skips_countless_rows(self):
        out = self.ctx("--session", AGY_T3)
        self.assertIn(f"session {AGY_T3}  model {AGY_MODEL}", out)
        self.assertIn("context 150,000", out)
        self.assertIn("verdict: ok", out)
        self.assertIn("context 150,000", self.ctx("--transcript", self.t3_path))

    def test_json_carries_tokens_model_and_null_window(self):
        r = json.loads(self.ctx("--json", "--session", AGY_T3))
        self.assertEqual((r["session"], r["model"], r["tokens"], r["window"], r["pct"], r["extend"], r["compacts"], r["verdict"]),
                         (AGY_T3, AGY_MODEL, 150_000, None, None, None, [], "ok"))

    def test_state_parent_line_uses_default_bands_and_handles_no_usage(self):
        lines = self.ctx("--state", "--session", AGY_T3).splitlines()
        self.assertEqual(len(lines), 1, lines)
        self.assertTrue(lines[0].startswith(f"parent {AGY_T3[:8]} ctx 150K (written "), lines[0])
        self.assertEqual(PACE_RE.search(lines[0]).group(2), "normal")
        self.write_brain(self.t3_path, 450_000)
        high = self.ctx("--state", "--session", AGY_T3)
        self.assertIn("band:", high)
        self.assertIn("stop:", high)
        with open(self.t3_path, "w", encoding="utf-8") as f:
            f.write(json.dumps({"type": "USER_INPUT", "content": "hi"}) + "\n")
        self.assertIn(f"parent {AGY_T3[:8]}: no main-thread usage in ", self.ctx("--state", "--session", AGY_T3))

    def test_active_lists_t3_and_cli_brains_in_window_only(self):
        self.write_brain(self.cli_path, 90_000, model="gemini-4-hydrogen-medium")
        old_path = os.path.join(self.home, ".gemini", "antigravity-cli", "brain", AGY_OLD, ".system_generated", "logs", "transcript_full.jsonl")
        self.write_brain(old_path, 50_000)
        os.utime(old_path, (time.time() - 3 * 3600, time.time() - 3 * 3600))
        out = self.ctx("--active", "60")
        self.assertIn(f"{AGY_T3[:8]}    150,000", out)
        self.assertIn(f"{AGY_CLI[:8]}     90,000", out)
        self.assertNotIn(AGY_OLD[:8], out)
        rows = json.loads(self.ctx("--active", "60", "--json"))
        self.assertEqual({r["session"]: r["tokens"] for r in rows}, {AGY_T3: 150_000, AGY_CLI: 90_000})

    def test_extend_sets_checks_and_clears_in_shared_store(self):
        self.assertEqual(len(self.ctx("--extend", "200", "--session", AGY_T3).splitlines()), 1)
        self.assertEqual(list(self.extend_state()), [AGY_T3])
        self.assertEqual(json.loads(self.ctx("--json", "--session", AGY_T3))["extend"], 200)
        self.assertEqual(PACE_RE.search(self.ctx("--state", "--session", AGY_T3)).group(2), "normal (extended to 200K by the PM)")
        self.write_brain(self.t3_path, 220_000)
        self.assertIn("band: 200K: extension 200K reached:", self.ctx("--state", "--session", AGY_T3))
        r = self.run_ctx("--extend", "220", "--session", AGY_T3)
        self.assertEqual(r.returncode, 2, r.stderr)
        self.assertIn("is at 220K already", r.stderr)
        self.ctx("--extend", "off", "--session", AGY_T3)
        self.assertEqual(self.extend_state(), {})


if __name__ == "__main__":
    unittest.main()
