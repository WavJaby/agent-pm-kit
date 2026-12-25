# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Holds the facts that exist once per runtime equal: name, home, state root, accounts file, usage log, lock stale age, config dirs, Codex homes, effective skill config, keep-alive tick interval.

Reads: lib/paths.ts, lib/platform/index.ts, skills/project-docs/tools/_project.py, lib/account.mjs, lib/config.ts, scripts/_config.py, skills/*/config.defaults.json, lib/keepalive.mjs, tools/config.py, tools/schedule.py, scripts/_paths.py, plugin.json, marketplace.json (repo root, when present), skills/project-docs/hooks/pre-commit, skills/project-docs/hooks/notes-stop-core.ts, settings/snippets.json
Default: read-only
"""
import contextlib, glob, io, json, os, re, shutil, subprocess, sys, tempfile, time, unittest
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
            code = (f"import sys, json; sys.path[:0] = [{SCRIPTS!r}]; import quota_lib as q; "
                    f"resolve, default = q.account_map(log={log!r}, home={d!r}, samples={os.path.join(d, 'none.jsonl')!r}); "
                    f"print(json.dumps([q.CODEX_ACCT, resolve({codex!r}, 2), resolve({claude!r}, 2), default]))")
            self.assertEqual(run([sys.executable, "-c", code], d), [node, node, "7bc0261905eb", "7bc0261905eb"])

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
        # lib/brief.ts parseBrief (every TS reader: dispatch-log, pace, worker-run) and the quota_lib line regexes read one brief header by one rule: same role, task, kind, nodes, effort on every sample
        samples = ["Role: researcher\nTask: x\nKind: research\nNodes: A B\nEffort: high\n\nbody", "Role: of the work is prose\nTask: x", "Task: x\nKind: bounded", "Role: tester  \r\nTask: t\r\nEffort: low\r\n",
                   "Role: researcher and more", "Role: Researcher", "Role: boss", "Role:reviewer", "  Role: designer", "role: designer", "Role: <role>", "x\nRole: reviewer\ny", "Role: reviewer\nRole: tester",
                   "Effort: <effort>x", "Effort: high max", "Effort: xhigh\n", "Effort:", "Task: <task>\nKind: <kind>", ""]
        url = "file:///" + os.path.join(ROOT, "lib", "brief.ts").replace("\\", "/").lstrip("/")
        node = run([shutil.which("node"), "--input-type=module", "-e",
                    f"import {{ parseBrief }} from {json.dumps(url)}; console.log(JSON.stringify({json.dumps(samples)}.map(parseBrief)))"], ROOT)
        sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
        sys.path.insert(0, os.path.join(ROOT, "skills", "project-docs", "tools"))
        import quota_lib

        def py(s):
            t, k, e = quota_lib.TASK_LINE_RE.search(s), quota_lib.KIND_LINE_RE.search(s), quota_lib.EFFORT_LINE_RE.search(s)
            return {"role": quota_lib.role_of(s), "task": t.group(1) if t else None, "kind": k.group(1) if k else None, "effort": e.group(1) if e else None}
        self.assertEqual([{k: v for k, v in n.items() if k != "nodes"} for n in node], [py(s) for s in samples])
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
            (os.path.join("lib", "project-docs", "gate-block.ts"), "$HOME/." + name + "/launch.mjs"),
            (os.path.join("settings", "snippets.json"), "$HOME/." + name + "/launch.mjs"),
            (os.path.join("settings", "snippets.json"), "*" + name + "*/tools/config.mjs*)"),  # permissions.allow: the plugin root path holds the name
            (os.path.join("skills", "project-docs", "hooks", "pre-commit"), "~/." + name + "/root"),
        ):
            with self.subTest(file=rel):
                with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
                    self.assertIn(text, f.read())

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


class SkillText(unittest.TestCase):
    """delegation-orchestrator ships generic: every file it names exists (its own, or a project-docs tool it tells the PM to run); no host history, account hash or CJK outside the zh string table."""
    SKILL = os.path.join(ROOT, "skills", "delegation-orchestrator")
    BINDINGS = tuple(os.path.join("references", n) for n in ("t3.md", "claude-code.md", "antigravity.md", "antigravity-pm.md", "codex.md"))
    DOCS = ("SKILL.md", os.path.join("references", "measurements.md"), os.path.join("references", "quota-report-cache.md"), *BINDINGS)
    NOT_PLUGIN = {"CLAUDE.md", "SKILL.md", "report.md", "state.md"}  # the user's or project's files, the doc itself, worker_run's run-dir file, or the worktree state note
    # synthetic acct keys of the selftests (fixed fixtures, and sha256("uuid-default")[:12] of tests/test_quota_sample.mjs)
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
        # private project names are not listed here: they belong to the untracked denylist that tools/lint_public.ts reads
        bad = {"manager/owner date": re.compile(r"\b(?:manager|owner) 20\d\d"),
               "Antigravity policy": re.compile(r"PERMISSION_DENIED|ToS notice")}
        for p, text in self.files():
            rel = os.path.relpath(p, self.SKILL)
            for name, rx in bad.items():
                with self.subTest(file=rel, check=name):
                    self.assertIsNone(rx.search(text))
            with self.subTest(file=rel, check="account hash"):
                self.assertEqual(set(re.findall(r"\b[0-9a-f]{12}\b", text)) - self.SYNTHETIC_ACCTS, set())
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
    """lib/paths.ts projectRoot and _project.project_root agree on one fixture tree."""
    TOOLS = os.path.join(ROOT, "skills", "project-docs", "tools")

    @staticmethod
    def node(expr):
        url = "file:///" + os.path.join(ROOT, "lib", "paths.ts").replace("\\", "/").lstrip("/")
        code = f"import * as p from {json.dumps(url)}; console.log(JSON.stringify({expr}))"
        return json.loads(subprocess.run([shutil.which("node"), "--input-type=module", "-e", code], capture_output=True, text=True, encoding="utf-8", check=True).stdout)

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
                        py.append(str(_project.project_root()))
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
                    py.append(str(_project.project_root()))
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


if __name__ == "__main__":
    unittest.main()
