# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*", "tree-sitter-c==0.24.*", "tree-sitter-javascript>=0.23", "tree-sitter-typescript>=0.23"]
# ///
"""Holds the facts that exist once per runtime equal: name, home, state root, accounts file, usage log, lock stale age, config dirs, Codex homes, effective skill config, keep-alive tick interval; the quota_report string tables have the same keys and format fields in every language.

Reads: lib/paths.ts, lib/platform/index.ts, skills/project-docs/tools/_project.py, skills/project-docs/tools/_lang.py, lib/account.mjs, lib/config.ts, scripts/_config.py, skills/*/config.defaults.json, lib/keepalive.mjs, tools/config.py, tools/schedule.py, scripts/_paths.py, scripts/strings/*.py, plugin.json, marketplace.json (repo root, when present), skills/project-docs/tools/git_hooks.py, skills/project-docs/hooks/pre-commit, skills/project-docs/hooks/notes-stop-core.ts, settings/snippets.json
Default: read-only
"""
import contextlib, glob, importlib, io, json, os, re, shutil, string, subprocess, sys, tempfile, time, unittest
from datetime import datetime
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts")
PROJECT_DOCS_TOOLS = os.path.join(ROOT, "skills", "project-docs", "tools")
SKILL = "delegation-orchestrator"
sys.path[:0] = [SCRIPTS, os.path.join(ROOT, "tools")]
import _config  # noqa: E402
import _paths  # noqa: E402
import config as cfgtool  # noqa: E402
import quota_lib as q  # noqa: E402


def run(argv, home):
    env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
    env.update(HOME=home, USERPROFILE=home)
    return json.loads(subprocess.run(argv, env=env, capture_output=True, text=True, encoding="utf-8", check=True).stdout)


def node_paths(home):
    url = "file:///" + os.path.join(ROOT, "lib", "paths.ts").replace("\\", "/").lstrip("/")
    return run([shutil.which("node"), "--input-type=module", "-e", f"import * as p from {json.dumps(url)}; console.log(JSON.stringify([p.NAME, p.home(), p.stateRoot(), p.accountsFile(), p.usageLog(), p.LOCK_STALE_MS]))"], home)


def python_paths(home):
    code = f"import sys, json; sys.path.insert(0, {SCRIPTS!r}); import _paths as p; print(json.dumps([p.NAME, p.HOME, p.STATE, p.ACCOUNTS, p.LOG, p.LOCK_STALE_S * 1000]))"
    return run([sys.executable, "-c", code], home)


def node_config_dirs(home):
    return [c["dir"] for c in run([shutil.which("node"), os.path.join(ROOT, "lib", "account.mjs"), "candidates"], home)]


def python_config_dirs(home):
    # the process HOME is another dir: config_dirs(home) must ask node about `home`; the cache-miss count shows one node spawn for two calls
    code = (f"import sys, json; sys.path.insert(0, {SCRIPTS!r}); import _paths as p; "
            f"print(json.dumps([p.config_dirs({home!r}), p.config_dirs({home!r}), p._account_candidates.cache_info().misses]))")
    return run([sys.executable, "-c", code], tempfile.gettempdir())


class Parity(unittest.TestCase):
    def test_paths_equal(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(node_paths(d), python_paths(d))
            self.assertEqual(node_paths(d)[1], d)

    def test_state_note_path_equal(self):
        # lib/paths.ts projectKey + stateNotePath = _paths.dir_key + _paths.state_note_path (same output, validation, and worktree -> main checkout key via projectStateRoot)
        url = "file:///" + os.path.join(ROOT, "lib", "paths.ts").replace("\\", "/").lstrip("/")
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            proj = os.path.join(d, "my proj.v1")
            main = os.path.join(d, "main")
            wt = os.path.join(d, "wt")
            custom_state = os.path.join(d, "state")
            os.makedirs(proj)
            os.makedirs(main)
            git = lambda *args, cwd=main: subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True)
            git("init", "-q")
            git("config", "user.email", "t@t")
            git("config", "user.name", "t")
            git("commit", "--allow-empty", "-qm", "init")
            git("worktree", "add", "-q", "-b", "wt-b", wt)
            try:
                key_roots = [proj, proj + os.sep, main, wt]
                valid = [
                    (proj, "task-1", None),
                    (proj, "task_2.a", custom_state),
                    (proj, "t3", ""),
                    (main, "wt-task", custom_state),
                ]
                bad = ["", ".", "..", "a b", "a/b", "a\\b", "a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b", "a\tb", "a\nb"]
                js_script = (
                    f"import * as p from {json.dumps(url)};"
                    f"const keys = {json.dumps(key_roots)}.map(r => p.projectKey(r));"
                    f"const valid = {json.dumps(valid)}.map(([r, t, s]) => p.stateNotePath(r, t, s ?? undefined));"
                    f"const wtPath = p.stateNotePath(p.projectStateRoot({json.dumps(wt)}), 'wt-task', {json.dumps(custom_state)});"
                    f"const rejected = {json.dumps(bad)}.map(t => {{ try {{ p.stateNotePath({json.dumps(proj)}, t); return false; }} catch {{ return true; }} }});"
                    "console.log(JSON.stringify({ keys, valid, wtPath, rejected }));"
                )
                py_script = (
                    f"import sys, json; from pathlib import Path; sys.path[:0] = [{SCRIPTS!r}, {PROJECT_DOCS_TOOLS!r}]\n"
                    "import _paths as p, _project as pr\n"
                    f"keys = [p.dir_key(r) for r in {key_roots!r}]\n"
                    f"valid = [p.state_note_path(r, t, s) for r, t, s in {valid!r}]\n"
                    f"wt_path = p.state_note_path(str(pr.project_state_root(Path({wt!r}))), 'wt-task', {custom_state!r})\n"
                    f"def rej(t):\n"
                    f"  try:\n    p.state_note_path({proj!r}, t)\n    return False\n"
                    f"  except ValueError:\n    return True\n"
                    f"rejected = [rej(t) for t in {bad!r}]\n"
                    "print(json.dumps({'keys': keys, 'valid': valid, 'wtPath': wt_path, 'rejected': rejected}))"
                )
                js = run([shutil.which("node"), "--input-type=module", "-e", js_script], d)
                py = run([sys.executable, "-c", py_script], d)
                self.assertEqual(js, py)
                self.assertEqual(js["wtPath"], js["valid"][3])
                self.assertTrue(all(js["rejected"]), js["rejected"])
            finally:
                subprocess.run(["git", "worktree", "remove", "--force", wt], cwd=main, capture_output=True)

    def test_codex_homes_equal(self):
        url = "file:///" + os.path.join(ROOT, "lib", "paths.ts").replace("\\", "/").lstrip("/")
        node = [shutil.which("node"), "--input-type=module", "-e", f"import {{ codexHomes }} from {json.dumps(url)}; console.log(JSON.stringify(codexHomes()))"]
        py = [sys.executable, "-c", f"import sys, json; sys.path.insert(0, {SCRIPTS!r}); import _paths as p; print(json.dumps(p.codex_homes()))"]
        with tempfile.TemporaryDirectory() as d:
            at = lambda *parts: os.path.join(d, *parts)
            for sub in (".codex", ".codex-cfg", ".codex-auth", ".codex-none", ".codex-dir", os.path.join(".codex-dir", "config.toml"), "elsewhere", ".codexx", "codex-plain"):
                os.makedirs(at(sub))
            for f in ((".codex-cfg", "config.toml"), (".codex-auth", "auth.json"), (".codexx", "config.toml"), ("codex-plain", "auth.json"), (".codex-file",)):
                open(at(*f), "w").close()
            base = [at(".codex"), at(".codex-auth"), at(".codex-cfg")]  # ~/.codex needs no file; .codex-none, a config.toml dir, a plain file and other names are no home
            again = at(".codex-cfg") + os.sep  # CODEX_HOME spelling a sibling another way: listed once, first, as spelled
            cases = [(None, base), ("", base), (at("elsewhere"), [at("elsewhere"), *base]), (at("missing"), base), (at(".codex-file"), base),
                     (at(".codex-none"), [at(".codex-none"), *base]), (again, [again, at(".codex"), at(".codex-auth")])]
            for codex_home, want in cases:
                env = {k: v for k, v in os.environ.items() if k != "CODEX_HOME"}
                env.update(HOME=d, USERPROFILE=d, **({} if codex_home is None else {"CODEX_HOME": codex_home}))
                got = [json.loads(subprocess.run(argv, env=env, capture_output=True, text=True, encoding="utf-8", check=True).stdout) for argv in (node, py)]
                self.assertEqual(got, [want, want], codex_home)

    def test_codex_session_row(self):
        # lib/session-acct.ts CODEX_ACCT = quota_lib's Codex budget key; a Codex row beside a Claude one is read by the attribution (account_map) and the seat readers
        url = "file:///" + os.path.join(ROOT, "lib", "session-acct.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e", f"import {{ CODEX_ACCT }} from {json.dumps(url)}; console.log(JSON.stringify(CODEX_ACCT))"], ROOT)
        with tempfile.TemporaryDirectory() as d:
            log = os.path.join(d, "session-acct.jsonl")
            claude, codex = "0e69b4ff-1111-4222-8333-444455556666", "11111111-1111-4111-8111-111111111111"
            with open(log, "w", encoding="utf-8") as f:
                for sid, acct, cfg, thread in ((claude, "7bc0261905eb", ".claude", ""), (codex, node, ".codex", "thread-1")):
                    f.write(json.dumps({"t": 1, "session_id": sid, "acct": acct, "cfg": cfg, "source": "startup", "thread": thread}) + "\n")
            code = (f"import sys, json; sys.path[:0] = [{SCRIPTS!r}, {PROJECT_DOCS_TOOLS!r}]; import quota_lib as q, _project as p; "
                    f"resolve, default = q.account_map(log={log!r}, home={d!r}, samples={os.path.join(d, 'none.jsonl')!r}); "
                    f"print(json.dumps([q.CODEX_ACCT, resolve({codex!r}, 2), resolve({claude!r}, 2), default, p.seat({codex!r}, {log!r})]))")
            self.assertEqual(run([sys.executable, "-c", code], d), [node, node, "7bc0261905eb", "7bc0261905eb", "thread-1"])

    def test_lock_protocol_equal(self):
        # lib/lockfile.ts and _paths.locked are one exclusive-create protocol: same file mode, poll interval, stale age (test_paths_equal) and the ledger lock path of both runtimes
        url = "file:///" + os.path.join(ROOT, "lib", "lockfile.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e", f"import * as l from {json.dumps(url)}; console.log(JSON.stringify([l.LOCK_MODE, l.LOCK_POLL_MS, l.LOCK_WAIT_MS]))"], ROOT)
        sys.path.insert(0, SCRIPTS)
        import _paths
        self.assertEqual(node, [_paths.LOCK_MODE, round(_paths.LOCK_POLL_S * 1000), _paths.LOCK_WAIT_S * 1000])
        with tempfile.TemporaryDirectory() as d:  # the file _paths.locked creates carries that mode (POSIX; Windows reports no group/other bits)
            lock = os.path.join(d, "x.lock")
            with _paths.locked(os.path.join(d, "x"), lock=lock):
                if os.name == "posix":
                    self.assertEqual(os.stat(lock).st_mode & 0o777 & ~_paths.LOCK_MODE, 0)  # no bit beyond LOCK_MODE (the umask may drop some)
            self.assertFalse(os.path.exists(lock))

    def test_config_dirs_equal(self):
        with tempfile.TemporaryDirectory() as d:
            for sub in (".claude", ".claude-x", os.path.join("elsewhere", ".claude-y"), os.path.join(".agent-pm-kit")):
                os.makedirs(os.path.join(d, sub))
            open(os.path.join(d, ".claude-x", ".claude.json"), "w").close()  # a ~/.claude-* sibling counts only with it
            os.makedirs(os.path.join(d, ".claude-mem"))  # another tool's data dir on the prefix: skipped
            open(os.path.join(d, ".claude-file"), "w").close()  # not a directory: skipped
            with open(os.path.join(d, ".agent-pm-kit", "accounts.json"), "w", encoding="utf-8") as f:
                json.dump({"dirs": [os.path.join(d, "elsewhere", ".claude-y"), os.path.join(d, ".claude")]}, f)  # the last one repeats the default
            dirs, again, misses = python_config_dirs(d)
            self.assertEqual(dirs, node_config_dirs(d))
            self.assertEqual(again, dirs)
            self.assertEqual(misses, 1)  # two calls, one node spawn
            self.assertEqual(len(dirs), 3)

    def test_config_effective_equal(self):
        # hooks read lib/config.ts, tools read scripts/_config.py: same files, same rules (ignore: unknown key, other type, other list shape, other dict value kind, bool for a number; a dict merges over the default entries)
        skill = "delegation-orchestrator"
        user = {"route.room_min": 0.8, "route.bar": "0.5", "context.bands_k": {"default": [1, 2, 3], "fable": "off"}, "worker.caps_k": {"haiku": {"impl": 9}, "opus": "off"}, "report.default_range": {"5h": "3d", "7d": "2d"}, "pace.check_s": 30,
                "fit.min_intervals": 30, "route.climb_n": {"a": 1},
                "worker.wrap_up_pct": True, "route.fallback": {"design": "opus high"}, "no.such": 1,
                "_temp": {"route.bar": {"value": 0.4, "until": 4e9}, "context.bands_k.opus": {"value": "off", "until": 4e9}, "route.fallback.design": {"value": "x", "until": 1},
                          "worker.caps_k.haiku": {"value": "bad", "until": 4e9}, "no.such": {"value": 1, "until": 4e9}}}  # live, live sub, expired, wrong type, unknown
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, ".agent-pm-kit", skill))
            with open(os.path.join(d, ".agent-pm-kit", skill, "config.json"), "w", encoding="utf-8") as f:
                json.dump(user, f)
            url = "file:///" + os.path.join(ROOT, "lib", "config.ts").replace("\\", "/").lstrip("/")
            node = run([shutil.which("node"), "--input-type=module", "-e", f"import * as c from {json.dumps(url)}; console.log(JSON.stringify([c.skills(), c.effective({json.dumps(skill)})]))"], d)
            py = run([sys.executable, "-c", f"import sys, json; sys.path.insert(0, {SCRIPTS!r}); import _config as c; print(json.dumps([c.skills(), c.effective({skill!r})]))"], d)
            self.assertEqual(node, py)
            eff = py[1]
            with open(os.path.join(ROOT, "skills", skill, "config.defaults.json"), encoding="utf-8") as f:
                d0 = json.load(f)
            self.assertEqual([eff["route.room_min"], eff["route.fallback"]], [0.8, {**d0["route.fallback"]["value"], "design": "opus high"}])  # valid overrides; a dict entry merges over the shipped ones
            self.assertEqual(eff["context.bands_k"], {**d0["context.bands_k"]["value"], **user["context.bands_k"], "opus": "off"})  # dicts: named entries replaced, the rest keep their defaults; then the live temporary entry
            self.assertEqual(eff["worker.caps_k"], {**d0["worker.caps_k"]["value"], **user["worker.caps_k"]})
            self.assertEqual(eff["pace.check_s"], 30)
            for k in ("worker.wrap_up_pct", "route.climb_n", "report.default_range"):  # ignored (wrong type; "2d" outside choices) -> shipped value
                self.assertEqual(eff[k], d0[k]["value"])
            self.assertEqual(eff["route.bar"], 0.4)  # a live temporary override applies over an ignored permanent one
            self.assertNotIn("no.such", eff)

    def test_for_family_equal(self):
        # forFamily (hooks) = _config.for_family (tools), incl. the runtime level `<fam>:native` (worker.caps_k): native entry -> family entry -> default, sub-keys merged; "off" at the first level present
        v = {"default": {"impl": 300, "tooling": 200}, "haiku": {"impl": 200}, "haiku:native": {"impl": 150}, "opus": "off", "opus:native": {"impl": 90}, "sonnet:native": "off"}
        cases = [["haiku", None], ["haiku", "native"], ["opus", None], ["opus", "native"], ["sonnet", None], ["sonnet", "native"], ["fable", "native"], [None, "native"]]
        want = [{"impl": 200, "tooling": 200}, {"impl": 150, "tooling": 200}, None, {"impl": 90, "tooling": 200}, {"impl": 300, "tooling": 200}, None, {"impl": 300, "tooling": 200}, {"impl": 300, "tooling": 200}]
        url = "file:///" + os.path.join(ROOT, "lib", "config.ts").replace("\\", "/").lstrip("/")
        with tempfile.TemporaryDirectory() as d:
            node = run([shutil.which("node"), "--input-type=module", "-e", f"import {{ forFamily }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(cases)}.map(([f, r]) => forFamily({json.dumps(v)}, f, r ?? undefined) ?? null)))"], d)
        sys.path.insert(0, SCRIPTS)
        import _config
        self.assertEqual([_config.for_family(v, f, r) for f, r in cases], want)
        self.assertEqual(node, want)

    def test_reply_language_rule_equal(self):
        # the hooks validate with lib/options.ts, the Python tools re-validate options.json with _paths.BCP47: one rule
        with open(os.path.join(ROOT, "lib", "options.ts"), encoding="utf-8") as f:
            js = re.search(r"const BCP47 = /(.*)/;", f.read()).group(1)
        sys.path.insert(0, SCRIPTS)
        import _paths
        self.assertEqual(js, _paths.BCP47.pattern)

    def test_brief_rule_equal(self):
        # hooks (lib/sticky.ts isBrief) and tools (quota_lib.is_brief) decide "worker brief" by one rule: same verdict on every sample
        samples = ["Act as the implementer sub-agent for this task.\n\nTask: x", "Act as the reviewer and check this", "Role: implementer\nTask: x",
                   "Role: tester", "  Role: designer\r\nx", "Role: boss\nx", "Role: implementer and more", "hello", "", "Role: of the work\nx", "x\nRole: tester"]
        url = "file:///" + os.path.join(ROOT, "lib", "sticky.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ isBrief }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map(isBrief)))"], ROOT)
        sys.path.insert(0, SCRIPTS)
        import quota_lib
        self.assertEqual(node, [quota_lib.is_brief(s) for s in samples])
        self.assertEqual(node, [True, False, True, True, True, False, False, False, False, False, False])

    def test_sender_line_equal(self):
        # hooks (lib/sticky.ts stripSenderHeader) and tools (quota_parse_codex.T3_SENDER_RE, quota_lib.strip_sender) match the T3 sender line by one pattern: same verdict and same text on every sample
        samples = ['[T3 Code: the agent in T3 thread "pm-thread-1" sent this message, not the user.]\n\nAct as the implementer sub-agent for this task.\n\nTask: x',
                   '[T3 Code: the agent in T3 thread "" sent this message, not the user.]\nRole: tester',  # empty id: still a sender line
                   '  [T3 Code: the agent in T3 thread "t" sent this message, not the user.]\r\nhello',
                   '[T3 Code: the agent in T3 thread "t" sent this message, not the user.]',  # no newline
                   '[T3 Code: the agent in T3 thread "t" sent this message, not the user.] \nhello',  # space before the newline
                   'Owner note.\n[T3 Code: the agent in T3 thread "t" sent this message, not the user.]\nhello',  # not the first line
                   '[T3 Code: the agent in T3 thread "a"b" sent this message, not the user.]\nhello',  # quote in the id
                   'Act as the reviewer and check this', ""]
        url = "file:///" + os.path.join(ROOT, "lib", "sticky.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ stripSenderHeader }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map((s) => stripSenderHeader(s))))"], ROOT)
        sys.path.insert(0, SCRIPTS)
        import quota_lib
        import quota_parse_codex
        self.assertEqual(node, [quota_lib.strip_sender(s) for s in samples])
        hit = [n != s for n, s in zip(node, samples)]
        self.assertEqual([quota_parse_codex.T3_SENDER_RE.match(s) is not None for s in samples], hit)
        self.assertEqual(hit, [True, True, True, False, False, False, False, False, False])

    def test_message_key_equal(self):
        # hooks (lib/sticky.ts MESSAGE_KEY, the key the Stop gate and the prompt hint name) and tools (_project.MSG_KEY, what `docs_state.py rec` accepts) take one key shape: same verdict on every sample
        samples = ["a1b2c3d4.9f3e21aa", "de5340d9.6f77006c", "a1b2c3d4.m7", "a1b2c3d4.9F3E21AA", "a1b2c3d4.9f3e21a", "a1b2c3d4.9f3e21aab", "a1b2c3d.9f3e21aa", "a1b2c3d45.9f3e21aa", "a1b2c3d4", "a1b2c3d4.9f3e21aa\n", "a1b2-3d4.9f3e21aa", ""]
        url = "file:///" + os.path.join(ROOT, "lib", "sticky.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ MESSAGE_KEY }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map((s) => MESSAGE_KEY.test(s))))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "project-docs", "tools"))
        import _project
        self.assertEqual(node, [_project.MSG_KEY.fullmatch(s) is not None for s in samples])
        self.assertEqual(node, [True, True, False, False, False, False, False, False, False, False, True, False])

    def test_migration_line_equal(self):
        # hooks (lib/paths.ts MIGRATION_LINE, dispatch reminder) and tools (_project.MIGRATION_LINE, docs_state show) read one `migration:` line rule
        samples = ["migration: incremental", "migration:incremental", "Migration: Incremental", "migration:", "migration: a b", " migration: x", "migrations: x", "owner: x", ""]
        url = "file:///" + os.path.join(ROOT, "lib", "paths.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ MIGRATION_LINE }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map((s) => MIGRATION_LINE.exec(s)?.[1] ?? null)))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "project-docs", "tools"))
        import _project
        self.assertEqual(node, [(m.group(1) if (m := _project.MIGRATION_LINE.match(s)) else None) for s in samples])
        self.assertEqual(node, ["incremental", "incremental", "Incremental", None, None, None, None, None, None])

    def test_seat_equal(self):
        # the seat (_project.seat, lib/seat.ts) on one session-acct fixture: a resumed session = its thread; outside T3, in a delegated child's thread or with no row = its own id; a legacy or absent id = no seat
        PLAIN, PM, RESUMED = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"
        CHILD, BLANK_FIRST, NO_ROWS = "44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555", "66666666-6666-4666-8666-666666666666"
        THREAD, CHILD_THREAD = "t3-thread-pm", "thread:delegated-task:command%3Amcp%3Aaaaaaaa%3Adelegate-task%3Abbbbbbbb"
        rows = [{"t": 1, "session_id": PLAIN, "acct": "a", "cfg": "c", "source": "startup", "thread": ""},
                {"t": 2, "session_id": PM, "acct": "a", "cfg": "c", "source": "startup", "thread": THREAD},
                {"t": 3, "session_id": RESUMED, "acct": "a", "cfg": "c", "source": "resume", "thread": THREAD},
                {"t": 4, "session_id": CHILD, "acct": "a", "cfg": "c", "source": "startup", "thread": CHILD_THREAD},
                {"t": 5, "session_id": BLANK_FIRST, "acct": "a", "cfg": "c", "source": "startup", "thread": ""},
                {"t": 6, "session_id": BLANK_FIRST, "acct": "a", "cfg": "c", "source": "compact", "thread": THREAD}]
        sessions = [PLAIN, PM, RESUMED, CHILD, BLANK_FIRST, NO_ROWS, "a1b2c3d4", None]
        want = [PLAIN, THREAD, THREAD, CHILD, THREAD, NO_ROWS, None, None, PLAIN]  # last: a session against a missing file
        with tempfile.TemporaryDirectory() as d:
            log, absent = os.path.join(d, "session-acct.jsonl"), os.path.join(d, "absent.jsonl")
            with open(log, "w", encoding="utf-8") as f:
                f.write("".join(json.dumps(r) + "\n" for r in rows) + "not json\n")
            url = "file:///" + os.path.join(ROOT, "lib", "seat.ts").replace("\\", "/").lstrip("/")
            node = run([shutil.which("node"), "--input-type=module", "-e",
                        f"import {{ seat }} from {json.dumps(url)}; const ss = {json.dumps(sessions)}; console.log(JSON.stringify([...ss.map((s) => seat(s, {json.dumps(log)})), seat({json.dumps(PLAIN)}, {json.dumps(absent)})]))"], d)
            sys.path.insert(0, os.path.join(ROOT, "skills", "project-docs", "tools"))
            import _project
            got = [_project.seat(s, log) for s in sessions] + [_project.seat(PLAIN, absent)]
        self.assertEqual(got, want)
        self.assertEqual(node, want)

    def test_session_envs_equal(self):
        # lib/platform/index.ts SESSION_ENVS / ownSession and _project.py SESSION_ENVS / own_session share one ordered list of per-platform shell session env vars
        url = "file:///" + os.path.join(ROOT, "lib", "platform", "index.ts").replace("\\", "/").lstrip("/")
        cases = [
            {},
            {"CLAUDE_CODE_SESSION_ID": "0e69b4ff-1111-4222-8333-444455556666"},
            {"CODEX_THREAD_ID": "22222222-2222-4222-8222-222222222222"},
            {"ANTIGRAVITY_CONVERSATION_ID": "11111111-1111-4111-8111-111111111111"},
            {"CLAUDE_CODE_SESSION_ID": "", "ANTIGRAVITY_CONVERSATION_ID": "11111111-1111-4111-8111-111111111111"},
            {"CODEX_THREAD_ID": "22222222-2222-4222-8222-222222222222", "ANTIGRAVITY_CONVERSATION_ID": "11111111-1111-4111-8111-111111111111"},
            {"CLAUDE_CODE_SESSION_ID": "0e69b4ff-1111-4222-8333-444455556666", "CODEX_THREAD_ID": "22222222-2222-4222-8222-222222222222"},
        ]
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ SESSION_ENVS, ownSession }} from {json.dumps(url)}; const cs = {json.dumps(cases)}; console.log(JSON.stringify([SESSION_ENVS, cs.map((e) => ownSession(e))]))"], ROOT)
        sys.path.insert(0, PROJECT_DOCS_TOOLS)
        import _project
        self.assertEqual(node, [list(_project.SESSION_ENVS), [_project.own_session(e) for e in cases]])

    def test_layer_gates_equal(self):
        # dispatch-only I1: hooks (lib/paths.ts stateOn, layoutOn, LAYOUT_LINE) and tools (_project.state_on, layout_on, LAYOUT_LINE) read one marker + one key.
        # Rows (marker text or None = no marker, [state_on, layout_on]); a bare docs/.agent is off for both; own_roots implies [""] only where layout is off.
        rows = [(None, [False, False]), ("", [True, True]), ("layout: off\n", [True, False]), ("Layout: OFF # dispatch-only\r\n", [True, False]),
                ("# layout: off\n", [True, True]), ("layout: on\n", [True, True]), ("layout:off\nowner: pm-a\n", [True, False]), ("layouts: off\n", [True, True])]
        url = "file:///" + os.path.join(ROOT, "lib", "paths.ts").replace("\\", "/").lstrip("/")
        sys.path.insert(0, PROJECT_DOCS_TOOLS)
        import _project
        from pathlib import Path
        with tempfile.TemporaryDirectory() as d:
            roots = []
            for i, (marker, _) in enumerate(rows):
                priv = os.path.join(d, f"p{i}", "docs", ".agent")
                os.makedirs(priv)
                if marker is not None:
                    with open(os.path.join(priv, ".project-docs"), "w", encoding="utf-8", newline="") as f:
                        f.write(marker)
                roots.append(os.path.join(d, f"p{i}"))
            node = run([shutil.which("node"), "--input-type=module", "-e",
                        f"import {{ stateOn, layoutOn }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(roots)}.map((r) => [stateOn(r), layoutOn(r)])))"], ROOT)
            py = [[_project.state_on(Path(r) / "docs"), _project.layout_on(Path(r) / "docs")] for r in roots]
            own = [_project.own_roots(Path(r) / "docs") for r in roots]
        want = [w for _, w in rows]
        self.assertEqual(node, want)
        self.assertEqual(py, want)
        self.assertEqual(own, [[""] if s and not l else [] for s, l in want])
        samples = ["layout: off", "layout:off", "Layout: Off", "layout:", "layout: a b", " layout: off", "layouts: off", ""]
        js = run([shutil.which("node"), "--input-type=module", "-e",
                  f"import {{ LAYOUT_LINE }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map((s) => LAYOUT_LINE.exec(s)?.[1] ?? null)))"], ROOT)
        self.assertEqual(js, [(m.group(1) if (m := _project.LAYOUT_LINE.match(s)) else None) for s in samples])
        self.assertEqual(js, ["off", "off", "Off", None, None, None, None, None])

    def test_brief_nodes_equal(self):
        # hooks (lib/brief.ts parseBrief) and tools (_project.brief_nodes) read the brief's `Nodes:` line by one rule: same list on every sample
        samples = ["Role: implementer\nTask: x\nNodes: G3c D5 Q8\n\nbody", "Nodes:G3c", "Nodes:\tG3c \t D5  ", "Nodes: G3c\r\nbody", "Nodes:", "Nodes: A\nNodes: B",
                   "  Nodes: A", "nodes: A", "no line", "", "Nodes: a.md#V8b, b.md#L11", "Nodes: A,B ,, C"]
        url = "file:///" + os.path.join(ROOT, "lib", "brief.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ parseBrief }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map((s) => parseBrief(s).nodes)))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "project-docs", "tools"))
        import _project
        self.assertEqual(node, [_project.brief_nodes(s) for s in samples])
        self.assertEqual(node, [["G3c", "D5", "Q8"], ["G3c"], ["G3c", "D5"], ["G3c"], [], ["A"], [], [], [], [], ["a.md#V8b", "b.md#L11"], ["A", "B", "C"]])

    def test_brief_task_equal(self):
        # the dispatch hook (lib/brief.ts parseBrief, the ledger task) and quota_lib.TASK_LINE_RE (routing, quota_fit, transcripts) read the brief's `Task:` line by one rule: same name on every sample
        samples = ["Role: implementer\nTask: x-1\nNodes: A", "Task: x\r\nbody", "Task: <task>", "Task: what can be turned off", "Task:x", "Task: x  ", "  Task: x",
                   "task: x", "Task: a\nTask: b", "Task:", "Task: a/b#c", ""]
        url = "file:///" + os.path.join(ROOT, "lib", "brief.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ parseBrief }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map((s) => parseBrief(s).task)))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
        import quota_lib
        self.assertEqual(node, [(m.group(1) if (m := quota_lib.TASK_LINE_RE.search(s)) else None) for s in samples])
        self.assertEqual(node, ["x-1", "x", None, None, None, "x", None, None, "a", None, "a/b#c", None])

    def test_brief_header_equal(self):
        # lib/brief.ts parseBrief (every TS reader: dispatch-log, pace, worker-run) and the quota_lib / _project line regexes read one brief header by one rule: same role, task, kind, nodes, effort on every sample
        samples = ["Role: researcher\nTask: x\nKind: research\nNodes: A B\nEffort: high\n\nbody", "Role: of the work is prose\nTask: x", "Task: x\nKind: bounded", "Role: tester  \r\nTask: t\r\nEffort: low\r\n",
                   "Role: researcher and more", "Role: Researcher", "Role: boss", "Role:reviewer", "  Role: designer", "role: designer", "Role: <role>", "x\nRole: reviewer\ny", "Role: reviewer\nRole: tester",
                   "Effort: <effort>x", "Effort: high max", "Effort: xhigh\n", "Effort:", "Task: <task>\nKind: <kind>", ""]
        url = "file:///" + os.path.join(ROOT, "lib", "brief.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ parseBrief }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map(parseBrief)))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
        sys.path.insert(0, os.path.join(ROOT, "skills", "project-docs", "tools"))
        import quota_lib, _project

        def py(s):
            t, k, e = quota_lib.TASK_LINE_RE.search(s), quota_lib.KIND_LINE_RE.search(s), quota_lib.EFFORT_LINE_RE.search(s)
            return {"role": quota_lib.role_of(s), "task": t.group(1) if t else None, "kind": k.group(1) if k else None, "nodes": _project.brief_nodes(s), "effort": e.group(1) if e else None}
        self.assertEqual(node, [py(s) for s in samples])
        self.assertEqual([n["role"] for n in node], ["researcher", "implementer", "implementer", "tester", "implementer", "implementer", "implementer", "implementer", "implementer", "implementer",
                                                      "implementer", "reviewer", "reviewer", "implementer", "implementer", "implementer", "implementer", "implementer", "implementer"])
        self.assertEqual([n["effort"] for n in node], ["high", None, None, "low", None, None, None, None, None, None, None, None, None, "<effort>x", None, "xhigh", None, None, None])
        self.assertEqual(node[0], {"role": "researcher", "task": "x", "kind": "research", "nodes": ["A", "B"], "effort": "high"})

    def test_roles_equal(self):
        # the five worker roles: one list per language
        url = "file:///" + os.path.join(ROOT, "lib", "brief.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e", f"import {{ ROLES }} from {json.dumps(url)}; console.log(JSON.stringify(ROLES))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
        import quota_lib
        self.assertEqual(node, list(quota_lib.ROLES))

    def test_brief_kind_equal(self):
        # the dispatch hook (lib/dispatch-log.ts parseRouting) and quota_lib.task_of read the brief's `Kind:` line by one rule: same value on every sample
        samples = ["Task: x\nKind: bounded", "Kind: bounded\r\n", "Kind: <kind>", "Kind: of the work is prose", "Kind:bounded", "Kind: review  ", "x\n  Kind: review",
                   "kind: review", "Kind: a\nKind: b", ""]
        url = "file:///" + os.path.join(ROOT, "lib", "dispatch-log.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ parseRouting }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map((s) => parseRouting(s).kind)))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
        import quota_lib
        self.assertEqual(node, [(m.group(1) if (m := quota_lib.KIND_LINE_RE.search(s)) else None) for s in samples])
        self.assertEqual(node, ["bounded", "bounded", None, None, None, "review", None, None, "a", None])

    def test_no_user_config_placeholder(self):
        # ${user_config.*} stays literal when the option is unset (Bash: bad substitution); tools read <state>/options.json instead
        hits = []
        for base, _, files in os.walk(ROOT):
            if os.sep + "tests" in base or os.sep + "vendor" in base:
                continue
            for n in files:
                if n.endswith((".md", ".mjs", ".py", ".json")):
                    with open(os.path.join(base, n), encoding="utf-8", errors="replace") as f:
                        if "${user_config" in f.read():
                            hits.append(os.path.relpath(os.path.join(base, n), ROOT))
        self.assertEqual(hits, [])

    def test_name_is_the_plugins(self):
        with tempfile.TemporaryDirectory() as d:
            name = python_paths(d)[0]
        with open(os.path.join(ROOT, ".claude-plugin", "plugin.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["name"], name)
        repo = os.path.join(ROOT, "..", "..")
        markets = {}
        for rel in (".claude-plugin", os.path.join("plugins", ".claude-plugin")):
            path = os.path.join(repo, rel, "marketplace.json")
            if os.path.exists(path):  # absent when only the plugin dir is installed
                with open(path, encoding="utf-8") as f:
                    markets[rel] = json.load(f)
        public = {"source": "git-subdir", "url": "https://github.com/WavJaby/" + name + ".git", "path": "plugins/" + name, "ref": "release"}
        for rel, source in ((".claude-plugin", public), (os.path.join("plugins", ".claude-plugin"), "./" + name)):
            if rel in markets:
                self.assertEqual((markets[rel]["name"], [(p["name"], p["source"]) for p in markets[rel]["plugins"]]), (name, [(name, source)]))  # same marketplace name: re-adding keeps the plugin's options

    def test_literal_state_dirs_spell_name(self):
        # shell and JSON cannot import NAME: the git shim, the statusline snippet and the pre-commit message spell the state dir out
        name = python_paths(tempfile.gettempdir())[0]
        for rel, text in (
            (os.path.join("skills", "project-docs", "tools", "git_hooks.py"), "$HOME/." + name + "/launch.mjs"),
            (os.path.join("settings", "snippets.json"), "$HOME/." + name + "/launch.mjs"),
            (os.path.join("settings", "snippets.json"), "*" + name + "*/tools/config.mjs*)"),  # permissions.allow: the plugin root path holds the name
            (os.path.join("skills", "project-docs", "hooks", "pre-commit"), "~/." + name + "/root"),
        ):
            with self.subTest(file=rel):
                with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
                    self.assertIn(text, f.read())

    def test_rules_sha_equal(self):
        # bootstrap.mjs compares lib/rules.ts rulesSha with the sha tools/setup.py recorded in setup.json
        url = "file:///" + os.path.join(ROOT, "lib", "rules.ts").replace("\\", "/").lstrip("/")
        with tempfile.TemporaryDirectory() as d:
            node = run([shutil.which("node"), "--input-type=module", "-e", f"import * as r from {json.dumps(url)}; console.log(JSON.stringify(r.rulesSha({json.dumps(ROOT)})))"], d)
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import setup
        self.assertEqual(node, setup.rules_sha())
        self.assertEqual(len(node), 64)
        # with modules: a fixture root holding the core rules + a manifest of two modules, one chosen (plus a name the manifest lacks, ignored by both)
        with tempfile.TemporaryDirectory() as d:
            rules = os.path.join(d, "rules")
            shutil.copytree(os.path.join(ROOT, "rules"), rules)
            os.makedirs(os.path.join(rules, "modules"), exist_ok=True)
            entry = {"question": "q?", "example": "e", "binds": "pm", "settings_keys": []}
            with open(os.path.join(rules, "modules.json"), "w", encoding="utf-8") as f:
                json.dump({"tidy": entry, "other": entry}, f)
            for n in ("tidy", "other"):
                with open(os.path.join(rules, "modules", f"{n}.md"), "w", encoding="utf-8") as f:
                    f.write(f"# {n}\n\n- a line\n")
            js = lambda mods: run([shutil.which("node"), "--input-type=module", "-e", f"import * as r from {json.dumps(url)}; console.log(JSON.stringify(r.rulesSha({json.dumps(d)}, {json.dumps(mods)})))"], d)
            py = lambda mods: setup.rules_sha(mods, core_dir=rules, mod_root=rules)
            self.assertEqual(js(["tidy", "gone"]), py(["tidy", "gone"]))
            self.assertEqual(js([]), py([]))
            self.assertNotEqual(py(["tidy"]), py([]))

    def test_codex_inputs_sha_equal(self):
        # bootstrap.mjs compares lib/rules.ts codexInputsSha with the inputs_sha tools/setup.py recorded
        url = "file:///" + os.path.join(ROOT, "lib", "rules.ts").replace("\\", "/").lstrip("/")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import setup
        with tempfile.TemporaryDirectory() as d:
            state, home = os.path.join(d, "state"), os.path.join(d, "codex")
            shared, index = os.path.join(state, "rules", "shared"), os.path.join(state, "personal", "index", "INDEX.md")
            seen = []
            for path in (None, os.path.join(home, "AGENTS.md"), os.path.join(shared, "b.md"), os.path.join(shared, "a.md"), os.path.join(shared, ".hidden.md"), index):
                if path:
                    os.makedirs(os.path.dirname(path), exist_ok=True)
                    with open(path, "wb") as f:
                        f.write(b"\xef\xbb\xbf" + os.path.basename(path).encode() + b"\r\n")
                node = run([shutil.which("node"), "--input-type=module", "-e", f"import * as r from {json.dumps(url)}; console.log(JSON.stringify(r.codexInputsSha({json.dumps(state)}, {json.dumps(home)})))"], d)
                with mock.patch.object(setup, "installed_dir", lambda: os.path.join(state, "rules")), mock.patch.object(setup, "personal_index", lambda: index):
                    self.assertEqual(node, setup.codex_inputs_sha(home), path)
                seen.append(node)
            head = run([shutil.which("node"), "--input-type=module", "-e", f"import * as r from {json.dumps(url)}; console.log(JSON.stringify(r.OVR_HEAD))"], d)
            self.assertEqual(head, setup.OVR_HEAD)
            self.assertEqual(len(set(seen)), 5)  # each input counts, the dot file does not

    def test_set_unchanged_equal(self):
        # bootstrap.mjs skips the setup nudge and lets `setup.py sync` record the sha on lib/rules.ts setUnchanged; sync records it on tools/setup.py set_unchanged: one decision, two languages
        url = "file:///" + os.path.join(ROOT, "lib", "rules.ts").replace("\\", "/").lstrip("/")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import setup
        with tempfile.TemporaryDirectory() as d:
            rules = os.path.join(d, "rules")
            for n in ("modules", "pm", "shared"):
                os.makedirs(os.path.join(rules, n))
            for n in ("shared/roles", "pm/git"):
                with open(os.path.join(rules, f"{n}.md"), "w", encoding="utf-8") as f:
                    f.write(f"# {n}\n")
            entry = {"question": "q?", "example": "e", "binds": "pm", "settings_keys": []}
            with open(os.path.join(rules, "modules.json"), "w", encoding="utf-8") as f:
                json.dump({"tidy": entry, "loud": {**entry, "binds": "workers"}}, f)  # manifest order is not name order
            for n in ("tidy", "loud"):
                with open(os.path.join(rules, "modules", f"{n}.md"), "w", encoding="utf-8") as f:
                    f.write(f"# {n}\n")
            recs = {  # literal expectations: core sorted by name, then chosen modules in manifest order
                "same": ({"installed": ["pm/git", "shared/roles", "pm/tidy", "worker/loud"], "modules": ["loud", "tidy"], "offered": ["tidy", "loud"]}, True),
                "none chosen": ({"installed": ["pm/git", "shared/roles"], "modules": [], "offered": ["tidy", "loud"]}, True),
                "new module offered": ({"installed": ["pm/git", "shared/roles", "pm/tidy"], "modules": ["tidy"], "offered": ["tidy"]}, False),
                "new core file": ({"installed": ["shared/roles", "pm/tidy"], "modules": ["tidy"], "offered": ["tidy", "loud"]}, False),
                "module order": ({"installed": ["pm/git", "shared/roles", "worker/loud", "pm/tidy"], "modules": ["loud", "tidy"], "offered": ["tidy", "loud"]}, False),
                "no offered (older record)": ({"installed": ["pm/git", "shared/roles"], "modules": []}, False),
                "pre-split (flat names)": ({"installed": ["git", "roles"], "modules": [], "offered": ["tidy", "loud"]}, False),
                "no installed": ({"modules": [], "offered": ["tidy", "loud"]}, False),
            }
            saved = setup.RULES_DIR, setup.MOD_ROOT[0]
            setup.RULES_DIR, setup.MOD_ROOT[0] = rules, rules
            try:
                for what, (rec, want) in recs.items():
                    with self.subTest(rec=what):
                        js = run([shutil.which("node"), "--input-type=module", "-e", f"import * as r from {json.dumps(url)}; console.log(JSON.stringify(r.setUnchanged({json.dumps(d)}, {json.dumps(rec)})))"], d)
                        self.assertEqual((js, setup.set_unchanged(rec)), (want, want))
            finally:
                setup.RULES_DIR, setup.MOD_ROOT[0] = saved

    def test_pre_split_equal(self):
        # the hooks leave a pre-split install alone on lib/rules.ts preSplit; setup refuses or skips it on tools/setup.py pre_split: one decision, two languages
        url = "file:///" + os.path.join(ROOT, "lib", "rules.ts").replace("\\", "/").lstrip("/")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import setup
        recs = [({}, False), ({"installed": []}, False), ({"installed": ["shared/git", "pm/git"], "modules": ["tidy"]}, False), ({"installed": ["shared/git", "worker"]}, True), ({"installed": ["git"]}, True),
                ({"choice": "import", "rules": ["git"]}, True), ({"choice": "skip", "rules": "declined", "modules": []}, False), ({"choice": "skip", "rules": "declined", "modules": ["tidy"]}, True),
                ({"platforms": {"codex": {"rules": ["git"]}}}, True), ({"platforms": {"codex": {"rules": ["shared/git"]}}}, False)]
        with tempfile.TemporaryDirectory() as d:
            js = run([shutil.which("node"), "--input-type=module", "-e", f"import * as r from {json.dumps(url)}; console.log(JSON.stringify({json.dumps([r for r, _ in recs])}.map(r.preSplit)))"], d)
        for (rec, want), got in zip(recs, js, strict=True):
            with self.subTest(rec=rec):
                self.assertEqual((got, setup.pre_split(rec)), (want, want))

    def test_module_on_equal(self):
        # hooks gate text on lib/modules.ts moduleOn; setup gates module-owned settings keys on tools/setup.py module_on: one decision, two languages
        url = "file:///" + os.path.join(ROOT, "lib", "modules.ts").replace("\\", "/").lstrip("/")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import setup
        recs = [None, "{bad", {"choice": "import", "rules": ["roles"]}, {"choice": "skip", "rules": "declined"}, {"choice": "import", "modules": ["tidy"]},
                {"choice": "import", "modules": []}, {"choice": "skip", "modules": ["tidy"]}, {"choice": "merge", "rules": ["git"]}, {"choice": "import", "modules": "tidy"}]
        for rec in recs:
            with tempfile.TemporaryDirectory() as d:
                if rec is not None:
                    with open(os.path.join(d, "setup.json"), "w", encoding="utf-8") as f:
                        f.write(rec if isinstance(rec, str) else json.dumps(rec))
                js = run([shutil.which("node"), "--input-type=module", "-e", f"import * as m from {json.dumps(url)}; console.log(JSON.stringify(m.moduleOn('tidy', {json.dumps(d)})))"], d)
                py = setup.module_on("tidy", {} if not isinstance(rec, dict) else rec)
                self.assertEqual(js, py, rec)

    def test_module_on_groups_equal(self):
        # rule groups on a fixture manifest: no record, a group nobody offered (default on), offered with none chosen (all off), a chosen member, declined, malformed modules
        url = "file:///" + os.path.join(ROOT, "lib", "modules.ts").replace("\\", "/").lstrip("/")
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import setup
        cs = {"group": "code-search", "question": "Which?", "example": "e", "binds": "all", "settings_keys": []}
        entries = {"tidy": {"question": "Tidy?", "example": "t", "binds": "pm", "settings_keys": []},
                   "code-search-auto": {**cs, "label": "Auto", "default": True}, "code-search-builtin": {**cs, "label": "Built-in"}}
        names = list(entries)
        recs = [None, {"choice": "import", "rules": ["roles"]}, {"choice": "import", "modules": ["tidy"], "offered": ["tidy"]},
                {"choice": "import", "modules": ["tidy"], "offered": ["tidy", "code-search-builtin"]}, {"choice": "import", "modules": ["code-search-builtin"], "offered": names},
                {"choice": "import", "modules": []}, {"choice": "skip", "rules": "declined", "modules": [], "offered": names}, {"choice": "import", "modules": "tidy"}]
        with tempfile.TemporaryDirectory() as d:
            rules = os.path.join(d, "rules")
            os.makedirs(os.path.join(rules, "modules"))
            with open(os.path.join(rules, "modules.json"), "w", encoding="utf-8") as f:
                json.dump(entries, f)
            for n in names:
                with open(os.path.join(rules, "modules", f"{n}.md"), "w", encoding="utf-8") as f:
                    f.write(f"# {n}\n\n- a line\n")
            for rec in recs:
                with self.subTest(rec=rec), tempfile.TemporaryDirectory() as st:
                    if rec is not None:
                        with open(os.path.join(st, "setup.json"), "w", encoding="utf-8") as f:
                            f.write(rec if isinstance(rec, str) else json.dumps(rec))
                    js = run([shutil.which("node"), "--input-type=module", "-e", f"import * as m from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(names)}.map((n) => m.moduleOn(n, {json.dumps(st)}, {json.dumps(d)}))))"], st)
                    py = [setup.module_on(n, {} if not isinstance(rec, dict) else rec, mod_root=rules) for n in names]
                    self.assertEqual(js, py, rec)

    def test_keepalive_poll_is_the_job_interval(self):
        # keepalive-core.ts derives its idle threshold from the tick interval that schedule.py installs
        url = "file:///" + os.path.join(ROOT, "lib", "keepalive-core.ts").replace("\\", "/").lstrip("/")
        with tempfile.TemporaryDirectory() as d:
            poll = run([shutil.which("node"), "--input-type=module", "-e", f"import * as k from {json.dumps(url)}; console.log(JSON.stringify(k.POLL_S))"], d)
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import schedule
        self.assertEqual(schedule.JOBS["keepalive"]["interval_s"], poll)


class PathsLock(unittest.TestCase):
    """_paths.locked and _paths.replace: the Python side of lib/lockfile.ts (tests/test_lockfile.mjs)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.tmp.cleanup)
        self.home = os.path.realpath(self.tmp.name)

    def test_accounts_lock_live_waits_stale_taken_over(self):
        path = os.path.join(self.home, "accounts.json")
        lock = path + ".lock"
        open(lock, "w").close()
        old = time.time() - _paths.LOCK_STALE_S - 1
        os.utime(lock, (old, old))
        with _paths.locked(path):  # stale: taken over
            self.assertTrue(os.path.exists(lock))
        self.assertFalse(os.path.exists(lock))
        open(lock, "w").close()  # live holder
        wait, _paths.LOCK_WAIT_S = _paths.LOCK_WAIT_S, 0.2
        try:
            with self.assertRaises(TimeoutError):
                with _paths.locked(path):
                    pass
        finally:
            _paths.LOCK_WAIT_S = wait
        self.assertTrue(os.path.exists(lock))  # a waiter never removes a live lock

    @unittest.skipUnless(os.name == "nt", "only Windows refuses to create over a delete-pending file")
    def test_lock_delete_pending_is_held_then_a_real_denial_raises(self):
        path = os.path.join(self.home, "accounts.json")
        real_open, calls = _paths.os.open, []

        def pending(times):  # os.open raising what the CI runner raised for a lock another process was removing
            def fake(*a):
                calls.append(a[0])
                if len(calls) <= times:
                    raise PermissionError(13, "Permission denied", a[0])
                return real_open(*a)
            return fake

        _paths.os.open = pending(3)
        try:
            with _paths.locked(path):
                self.assertEqual(len(calls), 4)
            calls.clear()
            _paths.os.open = pending(10**9)
            with self.assertRaises(PermissionError):
                with _paths.locked(path, wait=0.2):
                    pass
        finally:
            _paths.os.open = real_open
        self.assertFalse(os.path.exists(path + ".lock"))

    @unittest.skipUnless(os.name == "nt", "only Windows refuses to replace an open file")
    def test_write_json_waits_out_a_reader_then_gives_up_loudly(self):
        path = os.path.join(self.home, "r.json")
        _paths.write_json(path, {"v": 1})
        reader = open(path, encoding="utf-8")
        sleep, wait = _paths.time.sleep, _paths.LOCK_WAIT_S
        _paths.time.sleep = lambda s: reader.close()  # the reader lets go at the first retry: no timing involved
        try:
            _paths.write_json(path, {"v": 2})
            self.assertTrue(reader.closed)  # the replace did hit the open file
            self.assertEqual(_paths.read_json(path), {"v": 2})
            _paths.time.sleep, _paths.LOCK_WAIT_S = sleep, 0.2
            with open(path, encoding="utf-8"), self.assertRaises(PermissionError):  # a holder that never lets go
                _paths.write_json(path, {"v": 3})
        finally:
            _paths.time.sleep, _paths.LOCK_WAIT_S = sleep, wait
            reader.close()
        self.assertEqual(_paths.read_json(path), {"v": 2})
        self.assertEqual(glob.glob(path + ".*"), [])  # no temp file left

    def refused_replace(self, fail_times, winerror=32):
        """_paths.os.replace that raises a refusal (Windows winerror 5 / 32) fail_times times, then works; fake clock advanced by the retry sleep -> returns (calls list, restore)."""
        calls, clock, real = [], [0.0], (_paths.os.replace, _paths.time.sleep, _paths.time.monotonic)

        def replace(src, dst):
            calls.append(src)
            if len(calls) <= fail_times:
                e = PermissionError(13, "refused")
                e.winerror = winerror
                raise e
            return real[0](src, dst)

        _paths.os.replace, _paths.time.sleep, _paths.time.monotonic = replace, lambda s: clock.__setitem__(0, clock[0] + s), lambda: clock[0]

        def restore():
            _paths.os.replace, _paths.time.sleep, _paths.time.monotonic = real
        self.addCleanup(restore)
        return calls

    def temp_files(self, path):
        return glob.glob(path + ".*") + glob.glob(os.path.join(os.path.dirname(path), "." + os.path.basename(path) + ".*"))

    def test_replace_retries_a_refused_replace_then_succeeds(self):
        path = os.path.join(self.home, "r.json")
        calls = self.refused_replace(3)
        _paths.write_json(path, {"v": 1})
        self.assertEqual((len(calls), _paths.read_json(path)), (4, {"v": 1}))
        self.assertEqual(self.temp_files(path), [])

    def test_replace_raises_after_the_bound_and_removes_its_temp(self):
        path = os.path.join(self.home, "r.json")
        calls = self.refused_replace(10 ** 6, winerror=5)
        with self.assertRaises(PermissionError):
            _paths.write_json(path, {"v": 1})
        # fake clock: each retry sleeps LOCK_POLL_S, the loop ends at the first attempt at or after LOCK_WAIT_S -> 1 + LOCK_WAIT_S / LOCK_POLL_S attempts
        self.assertEqual(len(calls), 1 + round(_paths.LOCK_WAIT_S / _paths.LOCK_POLL_S))
        self.assertFalse(os.path.exists(path))
        self.assertEqual(self.temp_files(path), [])

    def test_replace_keeps_a_renamed_live_file_and_does_not_retry_other_errors(self):
        src, dst = os.path.join(self.home, "src"), os.path.join(self.home, "dst")
        open(src, "w").close()
        calls = self.refused_replace(10 ** 6, winerror=5)
        _paths.LOCK_WAIT_S, wait = 0.2, _paths.LOCK_WAIT_S
        self.addCleanup(setattr, _paths, "LOCK_WAIT_S", wait)
        with self.assertRaises(PermissionError):
            _paths.replace(src, dst, drop_tmp=False)
        self.assertTrue(os.path.exists(src))  # drop_tmp=False: the source is a live file, never deleted
        calls.clear()
        self.refused_replace(10 ** 6, winerror=None)
        with self.assertRaises(PermissionError):  # not a sharing refusal: one attempt
            _paths.replace(src, dst)
        self.assertFalse(os.path.exists(src))


class PyConfig(unittest.TestCase):
    """The Python readers route.py still uses; twins: tests/test_config.mjs, tests/test_config_tool.mjs."""

    NOW = datetime(2026, 12, 1, 18, 5).timestamp()  # an input, local

    def test_reader_past_future_absent(self):
        now = self.NOW
        pol = {
            "live": {"policy": "burn", "policy_until": now + 60},
            "passed": {"policy": "burn", "policy_until": now - 60},
            "equal": {"policy": "burn", "policy_until": now},  # the instant it ends: passed
            "permanent": {"policy": "burn"},
            "bad_end": {"policy": "burn", "policy_until": "tomorrow"},  # not a number: fail-safe pace
            "pace_live": {"policy": "pace", "policy_until": now + 60},
            "unlimited_live": {"policy": "unlimited", "policy_until": now + 60},  # twin case in tests/test_config.mjs
        }
        self.assertEqual(q.policy_of(pol, "unlimited_live", now), "unlimited")
        self.assertEqual(q.policy_of(pol, "unlimited_live", now + 61), "pace")
        self.assertEqual(q.policy_of(pol, "live", now), "burn")
        self.assertEqual(q.policy_of(pol, "passed", now), "pace")
        self.assertEqual(q.policy_of(pol, "equal", now), "pace")
        self.assertEqual(q.policy_of(pol, "permanent", now), "burn")
        self.assertEqual(q.policy_of(pol, "bad_end", now), "pace")
        self.assertEqual(q.policy_of(pol, "pace_live", now), "pace")
        self.assertEqual(q.policy_of(pol, "unlisted", now), "pace")
        self.assertFalse(q.policy_expired({"policy_until": None}, now))  # null = no end

    def test_list_choices(self):
        with open(os.path.join(ROOT, "skills", SKILL, "config.defaults.json"), encoding="utf-8") as f:
            entry = json.load(f)["worker.headless_harnesses"]
        for value, allowed in [([], True), (["codex"], True), (["antigravity"], True), (["claude-code"], True), (["codex", "antigravity", "claude-code"], True), (["nope"], False), ("codex", False)]:
            with self.subTest(value=value):
                self.assertEqual(_config.valid_for(entry, value), allowed)
        self.assertFalse(_config.valid_for({"value": ["a", "b"]}, ["a"]))

    def test_finish_temp_sub_keeps_or_drops_one_model_in_both_temp_forms(self):
        now = time.time()
        for form in ("map", "entry"):
            for keep in (True, False):
                with self.subTest(form=form, keep=keep), tempfile.TemporaryDirectory() as home:
                    skill_root = os.path.join(home, ".agent-pm-kit", SKILL)
                    os.makedirs(skill_root)
                    temp = {"route.trust": {"value": {"gpt-6.1-terra": "low", "gpt-6.2-sol": "high"}, "until": now + 600}} if form == "map" else {
                        "route.trust.gpt-6.1-terra": {"value": "low", "until": now + 600},
                        "route.trust.gpt-6.2-sol": {"value": "high", "until": now + 600},
                    }
                    with open(os.path.join(skill_root, "config.json"), "w", encoding="utf-8") as f:
                        json.dump({"_temp": temp}, f)
                    root = os.path.join(home, ".agent-pm-kit")
                    with mock.patch.object(_paths, "state_root", return_value=root), contextlib.redirect_stdout(io.StringIO()):
                        cfgtool.cmd_finish_temp_sub("route.trust.gpt-6.1-terra", "low" if keep else None, SKILL, now)
                        effective = _config.effective(SKILL, now)["route.trust"]
                        self.assertEqual(effective.get("gpt-6.1-terra"), "low" if keep else None)
                        self.assertEqual(effective["gpt-6.2-sol"], "high")
                        later = _config.effective(SKILL, now + 601)["route.trust"]
                        self.assertEqual(later.get("gpt-6.1-terra"), "low" if keep else None)
                        self.assertEqual(later["gpt-6.2-sol"], "max")


class GateBlock(unittest.TestCase):
    def test_block_text_equal(self):
        # --init writes git_hooks.BLOCK; the Stop check tests hooks/notes-stop-core.ts GATE_BLOCK. Two texts = the two checks disagree about the gate.
        sys.path.insert(0, os.path.join(ROOT, "skills", "project-docs", "tools"))
        import git_hooks
        with open(os.path.join(ROOT, "skills", "project-docs", "hooks", "notes-stop-core.ts"), encoding="utf-8") as f:
            m = re.search(r"^const GATE_BLOCK = `([^`]*)`;", f.read(), re.M)
        self.assertIsNotNone(m)
        self.assertEqual(m.group(1), git_hooks.BLOCK)


def shape(v):
    """String-table value -> its structure: dict keys, list lengths, the str.format field names of each text."""
    if isinstance(v, dict):
        return {k: shape(x) for k, x in v.items()}
    if isinstance(v, list):
        return [shape(x) for x in v]
    return sorted({f for _, f, _, _ in string.Formatter().parse(v) if f is not None})


class Strings(unittest.TestCase):
    """quota_report page strings: every language module has the same keys, list lengths and format fields as English."""

    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, SCRIPTS)
        import strings
        cls.strings = strings

    def test_key_and_field_parity(self):
        en = self.strings.load("en")
        for name in self.strings.LANGS:
            mod = importlib.import_module(f"strings.{name}")
            with self.subTest(lang=name):
                self.assertEqual(shape(mod.T), shape(en.T))
                self.assertEqual(sorted(mod.T["reasons"]), sorted(en.T["reasons"]))  # keys = quota_lib's English skip reasons

    def test_lang_codes(self):
        for code, mod in (("", "en"), ("en", "en"), ("en-GB", "en"), ("fr", "en"), ("zh", "zh_hant"), ("zh-TW", "zh_hant"), ("zh-Hant-TW", "zh_hant"), (" ZH-hk", "zh_hant")):
            with self.subTest(code=code):
                self.assertEqual(self.strings.load(code).__name__, f"strings.{mod}")
        self.assertEqual({self.strings.load(c).LANG for c in ("en", "zh-TW")}, {"en", "zh-Hant-TW"})

    def test_lang_fallback_named(self):
        for code, fb in (("", False), (" ", False), ("en", False), ("EN-gb", False), ("zh-TW", False), ("fr", True), ("ja-JP", True)):
            with self.subTest(code=code):
                self.assertIs(self.strings.fallback(code), fb)


class SkillText(unittest.TestCase):
    """delegation-orchestrator ships generic: every file it names exists (its own, or a project-docs tool it tells the PM to run); no host history, account hash or CJK outside the zh string table."""
    SKILL = os.path.join(ROOT, "skills", "delegation-orchestrator")
    BINDINGS = tuple(os.path.join("references", n) for n in ("t3.md", "claude-code.md", "antigravity.md", "antigravity-pm.md", "codex.md"))
    DOCS = ("SKILL.md", os.path.join("references", "measurements.md"), os.path.join("references", "quota-report-cache.md"), *BINDINGS)
    NOT_PLUGIN = {"CLAUDE.md", "SKILL.md", "report.md", "state.md"}  # the user's or project's files, the doc itself, worker_run's run-dir file, or the worktree state note
    # synthetic acct keys of the selftests (fixed fixtures, and sha256("uuid-default")[:12] of fake_claude.py)
    SYNTHETIC_ACCTS = {"444455556666", "aaaa00000001", "aaaa00000006", "bbbb00000002", "cccc00000003", "dddd00000004", "eeee00000005", "7bc0261905eb"}
    PATH = re.compile(r"(~/|<)?(\$\{CLAUDE_PLUGIN_ROOT\}/)?((?:[\w.-]+/)*[\w-]+\.(?:py|mjs|md))\b")

    def files(self):
        for d, dirs, names in os.walk(self.SKILL):
            dirs[:] = [x for x in dirs if x not in ("vendor", "__pycache__")]
            for n in names:
                p = os.path.join(d, n)
                yield p, open(p, encoding="utf-8").read()

    def test_named_paths_exist(self):
        for doc in self.DOCS:
            text = open(os.path.join(self.SKILL, doc), encoding="utf-8").read()
            for m in self.PATH.finditer(text):
                home, rooted, rel = m.groups()
                if home or os.path.basename(rel) in self.NOT_PLUGIN:
                    continue  # ~/.agent-pm-kit/... is created at run time; <...> is a placeholder
                bases = (ROOT,) if rooted else (ROOT, self.SKILL, SCRIPTS, PROJECT_DOCS_TOOLS)
                with self.subTest(doc=doc, path=rel):
                    self.assertTrue(any(os.path.isfile(os.path.join(b, rel)) for b in bases), f"{rel} named in {doc} does not exist")

    def test_no_host_history(self):
        import re
        # private project names are not listed here: they belong to the untracked denylist that tools/lint_public.py reads
        bad = {"manager/owner date": re.compile(r"\b(?:manager|owner) 20\d\d"),
               "Antigravity policy": re.compile(r"PERMISSION_DENIED|ToS notice")}
        for p, text in self.files():
            rel = os.path.relpath(p, self.SKILL)
            for name, rx in bad.items():
                with self.subTest(file=rel, check=name):
                    self.assertIsNone(rx.search(text))
            with self.subTest(file=rel, check="account hash"):
                self.assertEqual(set(re.findall(r"\b[0-9a-f]{12}\b", text)) - self.SYNTHETIC_ACCTS, set())
            if rel != os.path.join("scripts", "strings", "zh_hant.py"):  # localized page strings
                with self.subTest(file=rel, check="CJK"):
                    self.assertIsNone(re.search(r"[　-鿿＀-￯]", text))

    def test_bindings_cover_concepts(self):
        """Every SKILL.md §11 concept (### heading) has a section (## heading) in each binding, and no binding section names an unknown concept."""
        core = open(os.path.join(self.SKILL, "SKILL.md"), encoding="utf-8").read()
        sec = re.search(r"^## \d+\. Platform concepts$(.*?)(?=^## |\Z)", core, re.M | re.S)
        self.assertIsNotNone(sec, "SKILL.md has no Platform concepts section")
        concepts = set(re.findall(r"^### (.+?)\s*$", sec.group(1), re.M))
        self.assertGreaterEqual(len(concepts), 1)
        for b in self.BINDINGS:
            heads = set(re.findall(r"^## (.+?)\s*$", open(os.path.join(self.SKILL, b), encoding="utf-8").read(), re.M))
            with self.subTest(binding=b):
                self.assertEqual(heads, concepts)

    def test_no_claude_md_lookalike(self):
        """A file named claude.md in any case is loaded as a CLAUDE.md instruction file on a case-insensitive file system."""
        for p, _ in self.files():
            with self.subTest(file=p):
                self.assertNotEqual(os.path.basename(p).lower(), "claude.md")


class ScriptHeaders(unittest.TestCase):
    def test_requires_python(self):
        # uv picks any interpreter a header allows: without the floor a 3.10 may run a script and fail on syntax/stdlib (#4). 3.11 = README minimum = CI matrix floor.
        roots = [ROOT, os.path.join(ROOT, "..", "..", "tools")]  # plugin + repo tools/ (absent in an installed copy)
        seen = 0
        for top in roots:
            for d, _, files in os.walk(top):
                for n in files:
                    if not n.endswith(".py"):
                        continue
                    p = os.path.join(d, n)
                    with open(p, encoding="utf-8") as f:
                        m = re.search(r"^# /// script\s*$(.*?)^# ///\s*$", f.read(), re.M | re.S)
                    if m:
                        seen += 1
                        with self.subTest(file=p):
                            self.assertRegex(m.group(1), r'(?m)^# requires-python = ">=3\.11"\s*$')
        self.assertGreater(seen, 5)


class DocsLayout(unittest.TestCase):
    """docs layout: lib/paths.ts (DOCS_TABLE, projectRoot) and _project.py hold one table and one root walk; both root finders agree on one fixture tree."""
    TOOLS = os.path.join(ROOT, "skills", "project-docs", "tools")
    # _project.py's docs-layout names; lib/paths.ts DOCS_TABLE must have exactly these keys
    NAMES = {"PRIVATE", "PUBLIC_KINDS", "PLAN", "NOTES", "NOTES_INDEX", "NOTES_HASHES", "PAPERS", "PAPER_SOURCE", "OPT_IN", "DRIFT_STATE", "INDEX", "EXTERNAL_ROOTS", "DENYLIST", "LEDGER", "LEDGER_LOCK", "CODE_ROOT", "UNMANAGED", "ROOT_MARKERS"}

    @staticmethod
    def node(expr):
        url = "file:///" + os.path.join(ROOT, "lib", "paths.ts").replace("\\", "/").lstrip("/")
        code = f"import * as p from {json.dumps(url)}; console.log(JSON.stringify({expr}))"
        return json.loads(subprocess.run([shutil.which("node"), "--input-type=module", "-e", code], capture_output=True, text=True, encoding="utf-8", check=True).stdout)

    def test_table_equal(self):
        sys.path.insert(0, self.TOOLS)
        import _project

        def plain(v):
            return sorted(v) if isinstance(v, frozenset) else list(v) if isinstance(v, tuple) else v

        js = self.node("p.DOCS_TABLE")
        self.assertEqual(set(js), self.NAMES)
        self.assertEqual(js, {k: plain(getattr(_project, k)) for k in self.NAMES})

    def test_root_finders_equal(self):
        # each case: fixture dirs/files, the root both finders reach from every cwd; a corpus (docs/.agent, its own .git) is never a root
        sys.path.insert(0, self.TOOLS)
        import _project

        def norm(p):
            return os.path.normcase(os.path.realpath(p))

        cases = {
            "corpus and pyproject at the root": (["docs/.agent/.git", "docs/.agent/plan"], ["pyproject.toml"], ".", [".", "docs/.agent", "docs/.agent/plan"]),
            "monorepo: corpus at the root, pyproject in a package": ([".git", "docs/.agent/.git", "packages/app/src"], ["packages/app/pyproject.toml"], ".", ["packages/app/src", "packages/app"]),
            "git only, pyproject in a package": ([".git", "packages/app/src"], ["packages/app/pyproject.toml"], ".", ["packages/app/src"]),
            "git worktree: .git is a file": (["wt/src"], ["wt/.git"], "wt", ["wt/src"]),
            "marker inside the corpus": ([".git", "docs/.agent/.git", "docs/.agent/papers/x/.git"], ["docs/.agent/papers/x/pyproject.toml"], ".", ["docs/.agent/papers/x"]),
            "nested repo: docs/.agent above a nested .git": (["docs/.agent/plan", "S/.git", "S/src"], [], "S", ["S", "S/src"]),
            "nested repo: cwd in the corpus resolves to the corpus owner": (["docs/.agent/plan", "S/.git", "S/src"], [], ".", ["docs/.agent/plan"]),
            "no .git anywhere: docs/.agent beats a nearer pyproject.toml": (["docs/.agent/plan", "pkg/src"], ["pkg/pyproject.toml"], ".", ["pkg/src"]),
        }
        for name, (dirs, files, root, cwds) in cases.items():
            with self.subTest(case=name), tempfile.TemporaryDirectory() as d:
                d = os.path.realpath(d)
                for rel in dirs:
                    os.makedirs(os.path.join(d, rel))
                for rel in files:
                    open(os.path.join(d, rel), "w").close()
                js = self.node("[" + ",".join(f"p.projectRoot({json.dumps(os.path.join(d, c))})" for c in cwds) + "]")
                py = []
                prev = os.getcwd()
                try:
                    for c in cwds:
                        os.chdir(os.path.join(d, c))
                        py.append(str(_project.repo_root()))
                finally:
                    os.chdir(prev)
                want = [norm(os.path.join(d, root))] * len(cwds)
                self.assertEqual([norm(p) for p in js], want)
                self.assertEqual([norm(p) for p in py], want)

    def test_worktree_resolves_in_main_checkout(self):
        # P2b: a linked worktree (.git file -> <main>/.git/worktrees/<n>) resolves in its main checkout, cwd mapped (nested corpus included);
        # a submodule (.git file -> .git/modules/<x>) and a worktree of a bare repo (common dir not named .git) stay their own roots
        sys.path.insert(0, self.TOOLS)
        import _project

        def norm(p):
            return os.path.normcase(os.path.realpath(p))

        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            T = d.replace("\\", "/")
            for rel in ("main/.git/worktrees/w", "main/docs/.agent/plan", "main/sub/docs/.agent", "main/.git/modules/m", "wt/sub/src", "wt/src", "main/m/src",
                        "bare.git/worktrees/b", "bw/src", "main/.git/worktrees/s", "main/.worktrees/s/src", "main/.worktrees/s/sub/src"):
                os.makedirs(os.path.join(d, rel))
            for rel, text in (("wt/.git", f"gitdir: {T}/main/.git/worktrees/w\n"), ("main/m/.git", f"gitdir: {T}/main/.git/modules/m\n"),
                              ("bw/.git", f"gitdir: {T}/bare.git/worktrees/b\n"), ("main/.worktrees/s/.git", f"gitdir: {T}/main/.git/worktrees/s\n")):
                with open(os.path.join(d, rel), "w", encoding="utf-8") as f:
                    f.write(text)
            cases = [("wt/src", "main"), ("wt", "main"), ("wt/sub/src", "main/sub"), ("main/m/src", "main/m"), ("bw/src", "bw"),
                     ("main/.worktrees/s/src", "main"), ("main/.worktrees/s/sub/src", "main/sub")]  # a set below main (worktree_set) = one elsewhere
            js = self.node("[" + ",".join(f"p.projectRoot({json.dumps(os.path.join(d, c))})" for c, _ in cases) + "]")
            py = []
            prev = os.getcwd()
            try:
                for c, _ in cases:
                    os.chdir(os.path.join(d, c))
                    py.append(str(_project.repo_root()))
            finally:
                os.chdir(prev)
            want = [norm(os.path.join(d, r)) for _, r in cases]
            self.assertEqual([norm(p) for p in js], want)
            self.assertEqual([norm(p) for p in py], want)

    def test_worktree_docs_member_is_own_content_main_state(self):
        # S1: a linked worktree whose docs/.agent is a worktree of the main docs/.agent's repo is its own root; ledger + lock stay in main.
        # A plain dir or a foreign repo there is still refused (hooks: skipped, main). Real git: the member's gitdir file is what both sides read.
        sys.path.insert(0, self.TOOLS)
        import _project

        def norm(p):
            return os.path.normcase(os.path.realpath(p))

        def git(cwd, *args):
            subprocess.run(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)

        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:  # git objects are read-only on Windows
            d = os.path.realpath(d)
            main, wt, plain, foreign = (os.path.join(d, n) for n in ("main", "wt", "plain", "foreign"))
            corpus = os.path.join(main, "docs", ".agent")
            os.makedirs(corpus)
            for repo, name, text in ((main, ".gitignore", "/docs/.agent/\n"), (corpus, ".project-docs", "")):
                git(repo, "init", "-q")
                with open(os.path.join(repo, name), "w", encoding="utf-8") as f:
                    f.write(text)
                git(repo, "add", name)
                git(repo, "commit", "-q", "-m", "init")
            inner = os.path.join(main, ".worktrees", "s")  # a worktree_set set below main: same answers as wt
            for i, tree in enumerate((wt, plain, foreign, inner)):
                git(main, "worktree", "add", "-q", "-b", f"t{i}", tree)
            git(corpus, "worktree", "add", "-q", "-b", "t0", os.path.join(wt, "docs", ".agent"))
            git(corpus, "worktree", "add", "-q", "-b", "t3", os.path.join(inner, "docs", ".agent"))
            docs_wt = os.path.join(main, ".worktrees", "x-docs")  # a corpus worktree outside any docs/.agent path -> the project owning the corpus
            git(corpus, "worktree", "add", "-q", "-b", "t1", docs_wt)
            os.makedirs(os.path.join(docs_wt, "plan", "deep"))
            for tree in (plain, foreign):
                os.makedirs(os.path.join(tree, "docs", ".agent"))
            git(os.path.join(foreign, "docs", ".agent"), "init", "-q")
            os.makedirs(os.path.join(wt, "src"))

            want_ledger, want_lock = (norm(os.path.join(corpus, n)) for n in (".ledger.jsonl", ".ledger.lock"))
            for tree in (wt, inner):
                for cwd in (tree, os.path.join(tree, "docs", ".agent")):
                    self.assertEqual(norm(_project.project_root(cwd)), norm(tree), cwd)
            self.assertEqual(norm(_project.project_root(os.path.join(wt, "src"))), norm(wt))
            for cwd in (docs_wt, os.path.join(docs_wt, "plan", "deep")):
                self.assertEqual(norm(_project.project_root(cwd)), norm(main), cwd)
            docs = _project.Path(wt) / "docs"
            self.assertEqual(norm(_project.ledger_path(docs)), want_ledger)
            with _project.ledger_lock(docs):
                self.assertTrue(os.path.exists(want_lock))
                self.assertFalse(os.path.exists(os.path.join(wt, "docs", ".agent", ".ledger.lock")))
            self.assertEqual(norm(_project.project_state_root(_project.Path(wt))), norm(main))
            self.assertEqual(norm(_project.project_state_root(_project.Path(main))), norm(main))
            for tree in (plain, foreign):
                with self.assertRaises(SystemExit):
                    _project.project_root(tree)

            roots = [wt, os.path.join(wt, "src"), plain, foreign, docs_wt, os.path.join(docs_wt, "plan", "deep"), inner, os.path.join(inner, "docs", ".agent")]
            js = self.node("[" + ",".join(f"p.projectRoot({json.dumps(c)})" for c in roots) + "]")
            self.assertEqual([norm(p) for p in js], [norm(wt), norm(wt), norm(main), norm(main), norm(main), norm(main), norm(inner), norm(inner)])
            w = json.dumps(wt)
            got = self.node(f"[p.projectStateRoot({w}), p.projectStateRoot({json.dumps(main)}), p.docsPaths({w}).ledger, p.docsPaths({w}).ledgerLock, p.docsPaths({w}).optIn]")
            self.assertEqual([norm(p) for p in got], [norm(main), norm(main), want_ledger, want_lock, norm(os.path.join(wt, "docs", ".agent", ".project-docs"))])


class CodeRoot(unittest.TestCase):
    """S3 code-root resolver and S5b notes key: canonPath, gitdirTarget, codeKey, indexKey (lib/paths.ts) answer like canon_path, gitdir_target, code_key, index_key (_project.py) on every row.
    Rows are literal: expected values are written here, never taken from the code under test. Disk rows run on temp fixtures (fake .git files), so no WSL is needed in CI;
    UNC spellings are pure rows (canon, gitdir), because a real WSL share cannot be read here. SOURCE_SUFFIXES (the hooks' list) equals every backend's suffixes (S1)."""

    @staticmethod
    def fixture(d: str) -> str:
        """Fake checkouts under d (a realpath). code = repo; wt (gitdir with slashes) and wtb (gitdir with backslashes) = its worktrees;
        other = foreign repo; broken = gitdir missing; broken2 = no gitdir line; proj* = projects."""
        T = d.replace("\\", "/")
        if T[1:2] == ":":
            T = T[0].upper() + T[1:]

        def put(rel: str, text: str | None = None) -> None:
            p = os.path.join(d, *rel.split("/"))
            if text is None:
                os.makedirs(p, exist_ok=True)
                return
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)

        for rel in ("code/.git/worktrees/wt", "code/.git/worktrees/wtb", "other/.git", "proj3/docs/.agent", "proj4/.git", "proj4/docs/.agent",
                    "proj4/.git/worktrees/w4", "proj4/.git/worktrees/w5", "proj6/.git/worktrees/w6", "proj6/docs/.agent",
                    "proj7/.git/worktrees/w7", "proj7/docs/.agent", "proj8/.git/worktrees/w8", "proj8/docs/.agent"):
            put(rel)
        for rel in ("code/src/a.py", "code/README.md", "wt/src/a.py", "wtb/src/a.py", "other/src/x.py", "proj/src/host.py", "proj3/src/x.py", "proj4/src/own.py",
                    "broken/src/a.py", "broken2/src/a.py", "nochk/src/a.py", "proj5/src/own.py", "proj/nested/src/a.py",
                    "proj4wt/src/own.py", "proj4/wt5/src/own.py", "proj6/src/own.py", "proj6wt/src/own.py",
                    "proj7/src/own.py", "proj7wt/src/own.py", "proj8/src/own.py", "proj8wt/src/a.py"):
            put(rel, "")
        put("wt/.git", f"gitdir: {T}/code/.git/worktrees/wt\n")
        put("wtb/.git", f"gitdir: {T}\\code\\.git\\worktrees\\wtb\n")
        put("broken/.git", f"gitdir: {T}/nowhere/.git/worktrees/x\n")
        put("broken2/.git", "not a gitdir line\n")
        put("proj/docs/.agent/.code-root", f"# code checkout\n{T}/code\n")
        put("proj2/docs/.agent/.code-root", "../code\n")
        put("proj5/docs/.agent/.code-root", f"{T}/broken\n")
        put("proj/nested/.git", f"gitdir: {T}/code/.git/worktrees/wt\n")  # a worktree of the code root, nested in the project tree
        put("proj4wt/.git", f"gitdir: {T}/proj4/.git/worktrees/w4\n")  # a worktree of a project without .code-root (its own repo)
        put("proj4/wt5/.git", f"gitdir: {T}/proj4/.git/worktrees/w5\n")  # the same, nested in the project tree
        put("proj6/docs/.agent/.code-root", f"{T}/code\n")  # a project with its own repo and a code root
        put("proj6wt/.git", f"gitdir: {T}/proj6/.git/worktrees/w6\n")  # a worktree of that project's own repo, not of the code root
        put("proj7/docs/.agent/.code-root", f"{T}/gone\n")  # git checkout whose code root is missing: nothing exists at {T}/gone
        put("proj7wt/.git", f"gitdir: {T}/proj7/.git/worktrees/w7\n")  # a worktree of proj7's own repo
        put("proj8/docs/.agent/.code-root", f"{T}/proj8wt\n")  # the code root is a worktree of the project's own repo
        put("proj8wt/.git", f"gitdir: {T}/proj8/.git/worktrees/w8\n")
        return T

    @staticmethod
    def rows(T: str) -> list[tuple[str, str, list, object]]:
        """(lib/paths.ts name, _project.py name, args, expected)."""
        code, proj, proj2, proj3, proj4, proj5, proj6, proj7, proj8 = (f"{T}/code", f"{T}/proj", f"{T}/proj2", f"{T}/proj3", f"{T}/proj4", f"{T}/proj5", f"{T}/proj6",
                                                                      f"{T}/proj7", f"{T}/proj8")
        at_code = {"checkout": code, "rel": "src/a.py"}
        at_wt = {"checkout": f"{T}/wt", "rel": "src/a.py"}
        C = ("canonPath", "canon_path")
        G = ("gitdirTarget", "gitdir_target")
        K = ("codeKey", "code_key")
        I = ("indexKey", "index_key")
        return [
            # canonical spellings: wsl$ = wsl.localhost, / or \, host and distro case, dot segments, drive letter, POSIX, a non-WSL UNC share
            (*C, ["\\\\wsl$\\Distro\\u\\code\\repo"], "//wsl.localhost/distro/u/code/repo"),
            (*C, ["//wsl.localhost/Distro/u/code/repo/"], "//wsl.localhost/distro/u/code/repo"),
            (*C, ["//WSL.LOCALHOST/Distro/u/Dev"], "//wsl.localhost/distro/u/Dev"),
            (*C, ["\\\\wsl.localhost\\Distro\\u\\.\\x\\..\\y"], "//wsl.localhost/distro/u/y"),
            (*C, ["\\\\wsl$\\Distro\\..\\..\\etc"], "//wsl.localhost/distro/etc"),
            (*C, ["e:\\proj\\agent-pm-kit\\"], "E:/proj/agent-pm-kit"),
            (*C, ["E:/x//y"], "E:/x/y"),
            (*C, ["/srv/u/repo/.git/worktrees/x"], "/srv/u/repo/.git/worktrees/x"),
            (*C, ["\\\\SERVER\\Share\\Dir"], "//server/Share/Dir"),
            (*C, ["../code/./src"], "../code/src"),
            # gitdir of a worktree: POSIX under a WSL checkout maps to its distro; native POSIX as is; drive gitdir as is; relative to the .git file; POSIX under a drive: unmappable
            (*G, ["/srv/u/code/.git/worktrees/land", "//wsl.localhost/distro/u/code/wt/land"], "//wsl.localhost/distro/srv/u/code/.git/worktrees/land"),
            (*G, ["/srv/u/repo/.git/worktrees/x", "/srv/u/wt"], "/srv/u/repo/.git/worktrees/x"),
            (*G, ["E:\\proj\\repo\\.git\\worktrees\\x", "//wsl.localhost/distro/x"], "E:/proj/repo/.git/worktrees/x"),
            (*G, ["../.git/modules/sub", "E:/super/sub"], "E:/super/.git/modules/sub"),
            (*G, ["/srv/u/repo/.git/worktrees/x", "E:/proj/wt"], None),
            # disk, temp fixtures: repo file, worktree file, both slash styles, relative .code-root, host project file, foreign repo, no checkout above
            # not a source, no .code-root, missing gitdir, no gitdir line, unreadable code root
            (*K, [proj, f"{T}/code/src/a.py"], at_code),
            (*K, [proj, f"{T}\\code\\src\\a.py"], at_code),
            (*K, [proj, f"{T}/code/src/../src/a.py"], at_code),
            (*K, [proj, f"{T}/wt/src/a.py"], at_wt),
            (*K, [proj, f"{T}\\wt\\src\\a.py"], at_wt),
            (*K, [proj, f"{T}/wtb/src/a.py"], {"checkout": f"{T}/wtb", "rel": "src/a.py"}),
            (*K, [proj2, f"{T}/wt/src/a.py"], at_wt),
            (*K, [proj, f"{T}/proj/src/host.py"], "foreign"),
            (*K, [proj, f"{T}/other/src/x.py"], "foreign"),
            (*K, [proj, f"{T}/nochk/src/a.py"], "foreign"),
            (*K, [proj, f"{T}/code/README.md"], "not-a-source"),
            (*K, [proj3, f"{T}/proj3/src/x.py"], "no-code-root"),
            (*K, [proj4, f"{T}/proj4/src/own.py"], {"checkout": f"{T}/proj4", "rel": "src/own.py"}),
            (*K, [proj4, f"{T}/proj4wt/src/own.py"], {"checkout": f"{T}/proj4wt", "rel": "src/own.py"}),
            (*K, [proj6, f"{T}/proj6wt/src/own.py"], "foreign"),
            (*K, [proj, f"{T}/broken/src/a.py"], "unreadable-gitdir"),
            (*K, [proj, f"{T}/broken2/src/a.py"], "unreadable-gitdir"),
            # in-tree: judged by the checkouts inside the project only. proj5 has none: "foreign", no code-root gitdir read (its code root is unreadable).
            # proj's code root has a worktree nested in proj: that worktree is the code root's (S5b; was "foreign")
            (*K, [proj5, f"{T}/proj5/src/own.py"], "foreign"),
            (*K, [proj, f"{T}/proj/nested/src/a.py"], {"checkout": f"{T}/proj/nested", "rel": "src/a.py"}),
            (*K, [proj5, f"{T}/code/src/a.py"], "unreadable-gitdir"),
            # notes key (S5b): @code/ only for the declared code root's checkouts (primary, worktree, nested); the project's own checkouts and worktrees, and its tree, keep project-relative keys
            (*I, [proj, f"{T}/code/src/a.py"], {"key": "@code/src/a.py", "checkout": code}),
            (*I, [proj, f"{T}/wt/src/a.py"], {"key": "@code/src/a.py", "checkout": f"{T}/wt"}),
            (*I, [proj, f"{T}/wtb/src/a.py"], {"key": "@code/src/a.py", "checkout": f"{T}/wtb"}),
            (*I, [proj2, f"{T}/wt/src/a.py"], {"key": "@code/src/a.py", "checkout": f"{T}/wt"}),
            (*I, [proj, f"{T}/proj/nested/src/a.py"], {"key": "@code/src/a.py", "checkout": f"{T}/proj/nested"}),
            (*I, [proj, f"{T}/proj/src/host.py"], {"key": "src/host.py", "checkout": proj}),
            (*I, [proj3, f"{T}/proj3/src/x.py"], {"key": "src/x.py", "checkout": f"{T}/proj3"}),
            (*I, [proj4, f"{T}/proj4/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj4"}),
            (*I, [proj4, f"{T}/proj4wt/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj4wt"}),
            (*I, [proj4, f"{T}/proj4/wt5/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj4/wt5"}),
            (*I, [proj6, f"{T}/proj6/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj6"}),
            (*I, [proj6, f"{T}/proj6wt/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj6wt"}),
            (*I, [proj5, f"{T}/proj5/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj5"}),
            (*I, [proj, f"{T}/other/src/x.py"], "unmapped"),
            (*I, [proj, f"{T}/nochk/src/a.py"], "unmapped"),
            (*I, [proj, f"{T}/broken/src/a.py"], "unreadable-gitdir"),
            (*I, [proj5, f"{T}/code/src/a.py"], "unreadable-gitdir"),
            (*I, [proj, f"{T}/code/README.md"], "not-a-source"),
            # S5c: git-checkout project, .code-root missing (gone). Its own checkout and its worktrees keep project-relative keys without reading the code root;
            # a file under the missing root has no checkout in reach and is unreadable-gitdir (was foreign / unmapped)
            (*K, [proj7, f"{T}/proj7/src/own.py"], "foreign"),
            (*I, [proj7, f"{T}/proj7/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj7"}),
            (*K, [proj7, f"{T}/proj7wt/src/own.py"], "foreign"),
            (*I, [proj7, f"{T}/proj7wt/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj7wt"}),
            (*K, [proj7, f"{T}/gone/src/a.py"], "unreadable-gitdir"),
            (*I, [proj7, f"{T}/gone/src/a.py"], "unreadable-gitdir"),
            # S5c: the code root is a worktree of the project's own repo (proj8wt of proj8). The project's checkout keeps its key; the code root's worktree stays @code/ (S5b)
            (*K, [proj8, f"{T}/proj8/src/own.py"], "foreign"),
            (*I, [proj8, f"{T}/proj8/src/own.py"], {"key": "src/own.py", "checkout": f"{T}/proj8"}),
            (*K, [proj8, f"{T}/proj8wt/src/a.py"], {"checkout": f"{T}/proj8wt", "rel": "src/a.py"}),
            (*I, [proj8, f"{T}/proj8wt/src/a.py"], {"key": "@code/src/a.py", "checkout": f"{T}/proj8wt"}),
        ]

    def test_rows_equal(self):
        with tempfile.TemporaryDirectory() as d:
            T = self.fixture(os.path.realpath(d))
            rows = self.rows(T)
            self.assertGreaterEqual(len(rows), 10)
            js = DocsLayout.node("[" + ",".join(f"p.{j}({', '.join(json.dumps(a) for a in args)})" for j, _, args, _ in rows) + "]")
            sys.path.insert(0, DocsLayout.TOOLS)
            import _project
            py = [getattr(_project, k)(*args) for _, k, args, _ in rows]
        for (j, _, args, want), a, b in zip(rows, js, py):
            with self.subTest(fn=j, args=args):
                self.assertEqual(a, want, "lib/paths.ts")
                self.assertEqual(b, want, "_project.py")

    def test_rows_equal_through_an_alias(self):
        # project and file named through a dir alias (POSIX symlink, Windows junction), gitdir lines in the real form git writes: the repo identity is the
        # realpath'd common dir, so a worktree stays the code root's. CI hosts hit this as /var -> /private/var (macOS) and RUNNER~1 (Windows 8.3)
        with tempfile.TemporaryDirectory() as d:
            d = os.path.realpath(d)
            real, alias = os.path.join(d, "real"), os.path.join(d, "alias")
            os.makedirs(real)
            self.fixture(real)
            if os.name == "nt":
                import _winapi
                _winapi.CreateJunction(real, alias)
            else:
                os.symlink(real, alias)
            A = alias.replace("\\", "/")
            if A[1:2] == ":":
                A = A[0].upper() + A[1:]
            rows = [
                ("codeKey", "code_key", [f"{A}/proj2", f"{A}/wt/src/a.py"], {"checkout": f"{A}/wt", "rel": "src/a.py"}),
                ("indexKey", "index_key", [f"{A}/proj2", f"{A}/wt/src/a.py"], {"key": "@code/src/a.py", "checkout": f"{A}/wt"}),
                ("codeKey", "code_key", [f"{A}/proj4", f"{A}/proj4wt/src/own.py"], {"checkout": f"{A}/proj4wt", "rel": "src/own.py"}),
                ("codeKey", "code_key", [f"{A}/proj6", f"{A}/proj6wt/src/own.py"], "foreign"),
            ]
            js = DocsLayout.node("[" + ",".join(f"p.{j}({', '.join(json.dumps(a) for a in args)})" for j, _, args, _ in rows) + "]")
            sys.path.insert(0, DocsLayout.TOOLS)
            import _project
            py = [getattr(_project, k)(*args) for _, k, args, _ in rows]
            if os.name == "nt":
                os.rmdir(alias)  # the junction itself first: rmtree before 3.12 may descend into a junction
        for (j, _, args, want), a, b in zip(rows, js, py):
            with self.subTest(fn=j, args=args):
                self.assertEqual(a, want, "lib/paths.ts")
                self.assertEqual(b, want, "_project.py")

    def test_source_suffixes_equal(self):
        # S1: the hooks' list (lib/paths.ts SOURCE_SUFFIXES) = every language backend's (_lang.source_suffixes()): a suffix added or dropped on one side turns this red
        sys.path.insert(0, DocsLayout.TOOLS)
        import _lang
        js = DocsLayout.node("p.SOURCE_SUFFIXES")
        self.assertTrue(js)
        self.assertEqual(sorted(js), sorted(_lang.source_suffixes()))


if __name__ == "__main__":
    unittest.main()
