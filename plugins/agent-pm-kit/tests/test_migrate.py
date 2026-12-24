# SPDX-License-Identifier: MIT
"""tools/migrate.py on a temp plugin copy with fixture migrations; temp HOME and projects only."""
import importlib.util, json, locale, os, shutil, signal, subprocess, sys, tempfile, time, unittest
from unittest import mock

TOOL = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "migrate.py")
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "delegation-orchestrator", "scripts"))
from _paths import TEST_LOAD_FACTOR, run_no_pipes  # noqa: E402


def _setup_module():
    """tools/setup.py loaded in-process: its is_link is the one symlink/junction predicate (os.path.isjunction is 3.12+)."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("apk_setup_for_test", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "tools", "setup.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

CLASS_ALONE_S = 22  # slowest TestCase class run alone: DocsPrivate, 22.0 s (2026-12-08, Windows 11, 20 cpus)
CLASS_TIMEOUT_S = CLASS_ALONE_S * TEST_LOAD_FACTOR  # ends a hang; no performance gate

FLAG = '''import os
VERSION = "{v}"
SCOPE = "{scope}"
SUMMARY = "write {name}."
WHILE_PENDING = "{name} absent."
def pending(root):
    return not os.path.exists(os.path.join(root, "{name}"))
def plan(root):
    return ["create " + os.path.join(root, "{name}")]
def apply(root):
    open(os.path.join(root, "{name}"), "w").close()
'''

# Writes a file, then fails its verify, restores and raises: the contract for a failing apply.
BROKEN = '''import os
VERSION = "0.2.0"
SCOPE = "project"
SUMMARY = "fails."
WHILE_PENDING = "nothing."
def pending(root):
    return not os.path.exists(os.path.join(root, "broken.flag"))
def plan(root):
    return []
def apply(root):
    f = os.path.join(root, "half.txt")
    open(f, "w").close()
    os.remove(f)
    raise RuntimeError("verify failed")
'''

# KIND = "guided": a PM playbook, no apply(); pending follows a marker file.
GUIDED = '''import os
VERSION = "0.1.9"
SCOPE = "project"
KIND = "guided"
PLAYBOOK = "{playbook}"
SUMMARY = "follow the playbook."
WHILE_PENDING = "playbook not followed."
def pending(root):
    return not os.path.exists(os.path.join(root, "done.flag"))
def plan(root):
    return ["follow " + PLAYBOOK]
'''


# a project-scope migration that writes the layout marker: an earlier step that opens the corpus ones
OPEN_LAYOUT = '''import os
VERSION = "0.1.8"
SCOPE = "project"
SUMMARY = "open the layout."
WHILE_PENDING = "no marker."
def pending(root):
    return not os.path.exists(os.path.join(root, "docs", ".agent", ".project-docs"))
def plan(root):
    return ["write the marker"]
def apply(root):
    os.makedirs(os.path.join(root, "docs", ".agent"), exist_ok=True)
    open(os.path.join(root, "docs", ".agent", ".project-docs"), "w").close()
'''


class Migrate(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.plugin = os.path.join(self.tmp, "plugin")
        os.makedirs(os.path.join(self.plugin, "tools"))
        os.makedirs(os.path.join(self.plugin, "migrations"))
        shutil.copy(TOOL, os.path.join(self.plugin, "tools"))
        scripts = os.path.join(self.plugin, "skills", "delegation-orchestrator", "scripts")
        os.makedirs(scripts)
        shutil.copy(os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "delegation-orchestrator", "scripts", "_paths.py"), scripts)
        tools = os.path.join(self.plugin, "skills", "project-docs", "tools")  # migrate.py imports _project (the corpus gate), which imports _lang
        os.makedirs(tools)
        for name in ("_project.py", "_lang.py"):
            shutil.copy(os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "project-docs", "tools", name), tools)
        os.makedirs(os.path.join(self.plugin, ".claude-plugin"))
        with open(os.path.join(self.plugin, ".claude-plugin", "plugin.json"), "w") as f:
            json.dump({"version": "0.3.0"}, f)
        self.home = os.path.join(self.tmp, "home")
        self.a = os.path.join(self.tmp, "a")
        self.b = os.path.join(self.tmp, "b")
        for d in (self.home, self.a, self.b):
            os.makedirs(d)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def add(self, mid, text):
        with open(os.path.join(self.plugin, "migrations", mid + ".py"), "w") as f:
            f.write(text)

    def flag(self, v, slug, scope="project"):
        self.add(f"{v}_{slug}", FLAG.format(v=v, scope=scope, name=slug + ".flag"))

    def run_(self, *args):
        env = {**os.environ, "HOME": self.home, "USERPROFILE": self.home}
        r = subprocess.run([sys.executable, "-I", os.path.join(self.plugin, "tools", "migrate.py"), *args], capture_output=True, text=True, env=env)
        return r.returncode, json.loads(r.stdout)

    def test_empty_registry_lists_nothing(self):
        shutil.rmtree(os.path.join(self.plugin, "migrations"))
        self.assertEqual(self.run_("list", "--project", self.a), (0, []))

    def test_list_is_state_in_version_order(self):
        self.flag("0.1.10", "ten")
        self.flag("0.1.9", "nine")
        rc, out = self.run_("list", "--project", self.a)
        self.assertEqual(rc, 0)
        self.assertEqual([m["id"] for m in out], ["0.1.9_nine", "0.1.10_ten"])  # numeric, not string order
        open(os.path.join(self.a, "nine.flag"), "w").close()
        self.assertEqual([m["id"] for m in self.run_("list", "--project", self.a)[1]], ["0.1.10_ten"])

    def test_plan_writes_nothing(self):
        self.flag("0.1.9", "nine")
        rc, out = self.run_("plan", "0.1.9_nine", "--project", self.a)
        self.assertEqual((rc, out[0]["pending"], out[0]["lines"]), (0, True, ["create " + os.path.join(self.a, "nine.flag")]))
        self.assertEqual(os.listdir(self.a), [])

    def test_apply_runs_earlier_pending_first_per_project(self):
        self.flag("0.1.9", "nine")
        self.flag("0.1.10", "ten")
        self.flag("0.1.11", "eleven")
        self.assertEqual(self.run_("apply", "0.1.10_ten", "--project", self.a), (0, {"applied": ["0.1.9_nine", "0.1.10_ten"]}))
        self.assertEqual([m["id"] for m in self.run_("list", "--project", self.a)[1]], ["0.1.11_eleven"])
        self.assertEqual(len(self.run_("list", "--project", self.b)[1]), 3)  # projects independent

    def test_global_scope_runs_once(self):
        self.flag("0.1.9", "g", scope="global")
        self.assertEqual(self.run_("apply", "0.1.9_g", "--project", self.a), (0, {"applied": ["0.1.9_g"]}))
        self.assertTrue(os.path.exists(os.path.join(self.home, "g.flag")))
        self.assertEqual(self.run_("list", "--project", self.b), (0, []))

    def test_apply_failure_restores_and_exits_1(self):
        self.flag("0.1.9", "nine")
        self.add("0.2.0_broken", BROKEN)
        self.flag("0.3.0", "later")
        rc, out = self.run_("apply", "0.3.0_later", "--project", self.a)
        self.assertEqual(rc, 1)
        self.assertEqual((out["applied"], out["failed"]), (["0.1.9_nine"], "0.2.0_broken"))
        self.assertIn("verify failed", out["error"])
        self.assertEqual(sorted(os.listdir(self.a)), ["nine.flag"])  # half.txt restored away, later not run

    def test_all_plans_and_applies_every_pending_one_stopping_at_the_first_failure(self):
        self.flag("0.1.9", "nine")
        self.add("0.2.0_broken", BROKEN)
        self.flag("0.3.0", "later")
        rc, plans = self.run_("plan", "--all", "--project", self.a)
        self.assertEqual((rc, [p["id"] for p in plans]), (0, ["0.1.9_nine", "0.2.0_broken", "0.3.0_later"]))
        self.assertEqual(os.listdir(self.a), [])
        rc, out = self.run_("apply", "--all", "--project", self.a)
        self.assertEqual((rc, out["applied"], out["failed"]), (1, ["0.1.9_nine"], "0.2.0_broken"))
        self.assertEqual(sorted(os.listdir(self.a)), ["nine.flag"])  # first applied, second restored, third untouched
        os.remove(os.path.join(self.plugin, "migrations", "0.2.0_broken.py"))
        self.assertEqual(self.run_("apply", "--all", "--project", self.a), (0, {"applied": ["0.3.0_later"]}))

    def test_list_carries_while_pending(self):
        self.flag("0.1.9", "nine")
        self.assertEqual(self.run_("list", "--project", self.a)[1][0]["while_pending"], "nine.flag absent.")

    def test_apply_that_leaves_it_pending_fails(self):
        self.add("0.1.9_noop", FLAG.format(v="0.1.9", scope="project", name="x").replace('open(os.path.join(root, "x"), "w").close()', "pass"))
        self.assertEqual(self.run_("apply", "0.1.9_noop", "--project", self.a)[0], 1)

    def test_list_record_stores_pending_per_project_and_failure_writes_nothing(self):
        self.flag("0.1.0", "one")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        with open(rec, encoding="utf-8") as f:
            got = json.load(f)["projects"][os.path.abspath(self.a)]
        self.assertEqual(got["checked"], "K1")
        self.assertEqual([m["id"] for m in got["pending"]], ["0.1.0_one"])
        self.add("0.2.0_bad", "VERSION = 1\n")
        self.assertEqual(self.run_("list", "--project", self.b, "--record", "K1")[0], 2)
        with open(rec, encoding="utf-8") as f:
            self.assertNotIn(os.path.abspath(self.b), json.load(f)["projects"])

    def test_record_splits_global_from_project_and_keeps_the_declined_ids(self):
        self.flag("0.1.0", "one")
        self.add("0.1.1_host", FLAG.format(v="0.1.1", scope="global", name="host.flag"))
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")

        def read():
            with open(rec, encoding="utf-8") as f:
                return json.load(f)

        self.assertEqual(self.run_("list", "--record", "K1")[0], 0)  # no --project: global only, no project probe
        got = read()
        self.assertEqual((list(got), [m["id"] for m in got["global"]["pending"]]), (["global"], ["0.1.1_host"]))
        got["global"]["declined"] = ["0.1.1_host"]
        with open(rec, "w", encoding="utf-8") as f:
            json.dump(got, f)
        self.assertEqual(self.run_("list", "--record", "K1", "--project", self.a)[0], 0)
        got = read()
        self.assertEqual((got["global"]["declined"], [m["id"] for m in got["global"]["pending"]]), (["0.1.1_host"], ["0.1.1_host"]))
        self.assertEqual([m["id"] for m in got["projects"][os.path.abspath(self.a)]["pending"]], ["0.1.0_one"])

    def test_decline_marks_the_entry_and_list_record_keeps_the_mark(self):
        self.flag("0.1.0", "one")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        self.assertEqual(self.run_("decline", "0.1.0_one", "--project", self.a), (0, {"declined": "0.1.0_one"}))
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        with open(rec, encoding="utf-8") as f:
            got = json.load(f)["projects"][os.path.abspath(self.a)]
        self.assertEqual((got["checked"], got["declined"], [m["id"] for m in got["pending"]]), ("K1", ["0.1.0_one"], ["0.1.0_one"]))

    def test_decline_unknown_or_missing_id_exit_2_and_writes_nothing(self):
        self.flag("0.1.0", "one")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        with open(rec, encoding="utf-8") as f:
            before = f.read()
        self.assertEqual(self.run_("decline", "0.9_nope", "--project", self.a)[0], 2)
        self.assertEqual(self.run_("decline", "--project", self.a)[0], 2)
        with open(rec, encoding="utf-8") as f:
            self.assertEqual(f.read(), before)

    def test_decline_under_a_held_record_lock_exits_1_and_writes_nothing(self):
        self.flag("0.1.0", "one")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        with open(rec, encoding="utf-8") as f:
            before = f.read()
        open(rec + ".lock", "w").close()  # another writer holds the lock: decline waits LOCK_WAIT_S, then gives up
        try:
            self.assertEqual(self.run_("decline", "0.1.0_one", "--project", self.a)[0], 1)
        finally:
            os.remove(rec + ".lock")
        with open(rec, encoding="utf-8") as f:
            self.assertEqual(f.read(), before)

    def test_apply_drops_the_applied_one_from_the_owed_list_and_keeps_checked(self):
        self.flag("0.1.0", "one")
        self.flag("0.1.1", "two")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        self.assertEqual(self.run_("apply", "0.1.0_one", "--project", self.a), (0, {"applied": ["0.1.0_one"]}))
        with open(rec, encoding="utf-8") as f:
            got = json.load(f)["projects"][os.path.abspath(self.a)]
        self.assertEqual((got["checked"], [m["id"] for m in got["pending"]]), ("K1", ["0.1.1_two"]))

    def test_apply_keeps_declined_ids_in_the_owed_list(self):
        self.flag("0.1.0", "one")
        self.flag("0.1.1", "two")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        self.assertEqual(self.run_("decline", "0.1.1_two", "--project", self.a), (0, {"declined": "0.1.1_two"}))
        self.assertEqual(self.run_("apply", "0.1.0_one", "--project", self.a), (0, {"applied": ["0.1.0_one"]}))
        with open(rec, encoding="utf-8") as f:
            got = json.load(f)["projects"][os.path.abspath(self.a)]
        self.assertEqual((got["declined"], [m["id"] for m in got["pending"]]), (["0.1.1_two"], ["0.1.1_two"]))

    def test_apply_skips_a_declined_earlier_one(self):
        self.flag("0.1.9", "nine")
        self.flag("0.1.10", "ten")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("decline", "0.1.9_nine", "--project", self.a), (0, {"declined": "0.1.9_nine"}))
        self.assertEqual(self.run_("apply", "0.1.10_ten", "--project", self.a), (0, {"applied": ["0.1.10_ten"], "skipped_declined": ["0.1.9_nine"]}))
        self.assertEqual(os.listdir(self.a), ["ten.flag"])
        with open(rec, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["projects"][os.path.abspath(self.a)]["declined"], ["0.1.9_nine"])  # still declined

    def test_apply_all_skips_every_declined_one(self):
        self.flag("0.1.9", "nine")
        self.flag("0.1.10", "ten")
        self.flag("0.1.11", "eleven")
        self.assertEqual(self.run_("decline", "0.1.9_nine", "--project", self.a)[0], 0)
        self.assertEqual(self.run_("decline", "0.1.11_eleven", "--project", self.a)[0], 0)
        self.assertEqual(self.run_("apply", "--all", "--project", self.a), (0, {"applied": ["0.1.10_ten"], "skipped_declined": ["0.1.9_nine", "0.1.11_eleven"]}))
        self.assertEqual(os.listdir(self.a), ["ten.flag"])

    def test_naming_a_declined_one_applies_it_and_clears_the_mark(self):
        self.flag("0.1.9", "nine")
        self.flag("0.1.10", "ten")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("decline", "0.1.9_nine", "--project", self.a)[0], 0)
        self.assertEqual(self.run_("apply", "0.1.9_nine", "--project", self.a), (0, {"applied": ["0.1.9_nine"]}))
        with open(rec, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["projects"][os.path.abspath(self.a)]["declined"], [])  # the mark is gone
        self.assertEqual(self.run_("apply", "--all", "--project", self.a), (0, {"applied": ["0.1.10_ten"]}))

    def test_declined_global_one_is_skipped_by_a_later_apply(self):
        self.flag("0.1.9", "g", scope="global")
        self.flag("0.1.10", "ten")
        self.assertEqual(self.run_("decline", "0.1.9_g", "--project", self.a)[0], 0)  # global: the host entry takes the mark
        self.assertEqual(self.run_("apply", "0.1.10_ten", "--project", self.a), (0, {"applied": ["0.1.10_ten"], "skipped_declined": ["0.1.9_g"]}))
        self.assertFalse(os.path.exists(os.path.join(self.home, "g.flag")))

    def test_plan_marks_declined_ones_and_writes_nothing(self):
        self.flag("0.1.9", "nine")
        self.flag("0.1.10", "ten")
        self.assertEqual(self.run_("decline", "0.1.9_nine", "--project", self.a)[0], 0)
        rc, plans = self.run_("plan", "--all", "--project", self.a)
        self.assertEqual((rc, [(p["id"], p.get("declined", False)) for p in plans]), (0, [("0.1.9_nine", True), ("0.1.10_ten", False)]))
        self.assertEqual(os.listdir(self.a), [])

    def test_failed_apply_leaves_the_owed_list_as_it_was(self):
        self.add("0.2.0_broken", BROKEN)
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        with open(rec, encoding="utf-8") as f:
            before = f.read()
        self.assertEqual(self.run_("apply", "0.2.0_broken", "--project", self.a)[0], 1)
        with open(rec, encoding="utf-8") as f:
            self.assertEqual(f.read(), before)

    def test_global_apply_drops_it_from_the_host_entry(self):
        self.add("0.1.9_g", FLAG.format(v="0.1.9", scope="global", name="g.flag"))
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--record", "K1")[0], 0)
        self.assertEqual(self.run_("apply", "0.1.9_g", "--project", self.a), (0, {"applied": ["0.1.9_g"]}))
        with open(rec, encoding="utf-8") as f:
            got = json.load(f)["global"]
        self.assertEqual((got["checked"], got["pending"]), ("K1", []))

    def test_apply_writes_no_record_when_nothing_was_checked(self):
        self.flag("0.1.0", "one")
        self.assertEqual(self.run_("apply", "0.1.0_one", "--project", self.a), (0, {"applied": ["0.1.0_one"]}))
        self.assertFalse(os.path.exists(os.path.join(self.home, ".agent-pm-kit", "migrations.json")))

    def test_apply_under_a_held_record_lock_exits_1_and_a_rerun_writes_the_record(self):
        self.flag("0.1.0", "one")
        rec = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        self.assertEqual(self.run_("list", "--project", self.a, "--record", "K1")[0], 0)
        open(rec + ".lock", "w").close()  # the refresh waits LOCK_WAIT_S, then gives up; the migration itself is applied
        try:
            rc, out = self.run_("apply", "0.1.0_one", "--project", self.a)
        finally:
            os.remove(rec + ".lock")
        self.assertEqual((rc, out["applied"]), (1, ["0.1.0_one"]))
        self.assertIn("record locked", out["error"])
        self.assertEqual(self.run_("apply", "0.1.0_one", "--project", self.a), (0, {"applied": []}))  # a rerun refreshes
        self.assertEqual(self.recorded(), [])

    def test_scope_limits_list_and_apply(self):
        self.flag("0.1.0", "one")
        self.add("0.1.1_host", FLAG.format(v="0.1.1", scope="global", name="host.flag"))
        self.assertEqual([m["id"] for m in self.run_("list", "--scope", "global", "--project", self.a)[1]], ["0.1.1_host"])
        self.assertEqual(self.run_("apply", "--all", "--scope", "project", "--project", self.a), (0, {"applied": ["0.1.0_one"]}))
        self.assertFalse(os.path.exists(os.path.join(self.home, "host.flag")))

    def marker(self, layout=None):
        """docs/.agent/.project-docs of self.a (layout on); layout = the value of a `layout:` line."""
        os.makedirs(os.path.join(self.a, "docs", ".agent"), exist_ok=True)
        with open(os.path.join(self.a, "docs", ".agent", ".project-docs"), "w") as f:
            f.write("" if layout is None else f"layout: {layout}\n")

    def recorded(self):
        with open(os.path.join(self.home, ".agent-pm-kit", "migrations.json")) as f:
            return [m["id"] for m in json.load(f)["projects"][self.a]["pending"]]

    def test_corpus_is_hidden_without_marker_and_under_layout_off(self):
        self.flag("0.1.9", "corp", scope="corpus")
        self.assertEqual(self.run_("list", "--project", self.a), (0, []))  # no docs dir: layout off
        self.assertEqual(self.run_("plan", "0.1.9_corp", "--project", self.a), (0, []))
        self.assertEqual(self.run_("apply", "0.1.9_corp", "--project", self.a), (0, {"applied": []}))
        self.marker(layout="off")
        self.assertEqual(self.run_("list", "--project", self.a), (0, []))
        self.assertEqual(self.run_("plan", "0.1.9_corp", "--project", self.a), (0, []))
        self.assertEqual(self.run_("apply", "--all", "--project", self.a), (0, {"applied": []}))
        self.assertFalse(os.path.exists(os.path.join(self.a, "corp.flag")))

    def test_corpus_is_offered_with_the_marker(self):
        self.flag("0.1.9", "corp", scope="corpus")
        self.marker()
        self.assertEqual([m["id"] for m in self.run_("list", "--project", self.a)[1]], ["0.1.9_corp"])
        self.assertEqual(self.run_("apply", "--all", "--project", self.a), (0, {"applied": ["0.1.9_corp"]}))
        self.assertTrue(os.path.exists(os.path.join(self.a, "corp.flag")))

    def test_scope_project_covers_corpus_and_scope_corpus_is_only_corpus(self):
        self.flag("0.1.8", "proj")
        self.flag("0.1.9", "corp", scope="corpus")
        ids = lambda *args: [m["id"] for m in self.run_("list", "--project", self.a, *args)[1]]
        self.assertEqual(ids("--scope", "project"), ["0.1.8_proj"])
        self.marker()
        self.assertEqual(ids("--scope", "project"), ["0.1.8_proj", "0.1.9_corp"])
        self.assertEqual(ids("--scope", "corpus"), ["0.1.9_corp"])
        self.assertEqual(ids("--scope", "global"), [])

    def test_record_keeps_corpus_under_the_project_only_while_layout_is_on(self):
        self.flag("0.1.8", "proj")
        self.flag("0.1.9", "corp", scope="corpus")
        self.marker()
        self.assertEqual(self.run_("list", "--record", "K1", "--project", self.a)[0], 0)
        self.assertEqual(self.recorded(), ["0.1.8_proj", "0.1.9_corp"])
        os.remove(os.path.join(self.a, "docs", ".agent", ".project-docs"))
        self.assertEqual(self.run_("list", "--record", "K2", "--project", self.a)[0], 0)
        self.assertEqual(self.recorded(), ["0.1.8_proj"])

    def test_apply_all_probes_a_corpus_step_once_an_earlier_step_opens_it(self):
        self.add("0.1.8_open", OPEN_LAYOUT)
        self.flag("0.1.9", "corp", scope="corpus")
        self.assertEqual(self.run_("apply", "--all", "--project", self.a), (0, {"applied": ["0.1.8_open", "0.1.9_corp"]}))

    def guided(self, v="0.1.9", playbook="play.md", make=True):
        if make:
            with open(os.path.join(self.plugin, "play.md"), "w") as f:
                f.write("# playbook\n")
        self.add(f"{v}_guide", GUIDED.format(playbook=playbook).replace("0.1.9", v))

    def test_guided_is_listed_with_its_kind_and_apply_only_reports_the_playbook(self):
        self.flag("0.1.8", "eight")
        self.guided()
        rc, out = self.run_("list", "--project", self.a)
        self.assertEqual((rc, [(m["id"], m["kind"]) for m in out]), (0, [("0.1.8_eight", "script"), ("0.1.9_guide", "guided")]))
        rc, out = self.run_("apply", "--all", "--project", self.a)
        self.assertEqual((rc, out), (0, {"applied": ["0.1.8_eight"], "guided": [{"id": "0.1.9_guide", "playbook": os.path.join(self.plugin, "play.md")}]}))
        self.assertEqual(sorted(os.listdir(self.a)), ["eight.flag"])  # the guided one wrote nothing
        self.assertEqual([m["id"] for m in self.run_("list", "--project", self.a)[1]], ["0.1.9_guide"])  # still pending: only the probe ends it
        self.assertEqual(self.run_("plan", "0.1.9_guide", "--project", self.a)[1][0]["lines"], ["follow play.md"])
        open(os.path.join(self.a, "done.flag"), "w").close()
        self.assertEqual(self.run_("apply", "--all", "--project", self.a), (0, {"applied": []}))  # not pending: no playbook reported

    def test_guided_entry_needs_an_existing_playbook_and_a_script_takes_none(self):
        self.guided(make=False)  # PLAYBOOK names a file that is absent
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)
        self.guided()  # a script (no KIND guided) that names a PLAYBOOK
        self.add("0.1.9_guide", GUIDED.format(playbook="play.md").replace('KIND = "guided"', "KIND = 'script'  # same-size rewrites inside one second reuse a stale .pyc"))
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)
        self.add("0.1.9_guide", GUIDED.format(playbook=""))  # guided with an empty PLAYBOOK
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)

    def test_options_are_listed_and_recorded_for_the_notice_and_one_option_is_malformed(self):
        self.guided()
        self.add("0.1.9_guide", GUIDED.format(playbook="play.md") + 'OPTIONS = ("a) full now", "b) incremental", "c) later")\n')
        rc, out = self.run_("list", "--project", self.a, "--record", "K1")
        self.assertEqual((rc, out[0]["options"]), (0, ["a) full now", "b) incremental", "c) later"]))
        state = os.path.join(self.home, ".agent-pm-kit", "migrations.json")
        with open(state, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["projects"][os.path.abspath(self.a)]["pending"][0]["options"], ["a) full now", "b) incremental", "c) later"])
        self.flag("0.1.8", "eight")
        self.assertNotIn("options", self.run_("list", "--project", self.a)[1][0])  # none declared: no key
        self.add("0.1.9_guide", GUIDED.format(playbook="play.md") + 'OPTIONS = ("only one choice is no choice at all",)\n')
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)

    def test_unknown_id_and_malformed_entry_exit_2(self):
        self.flag("0.1.9", "nine")
        self.assertEqual(self.run_("plan", "0.9_nope")[0], 2)
        self.assertEqual(self.run_("apply")[0], 2)  # neither ID nor --all
        self.add("0.1.7_nowp", 'VERSION = "0.1.7"\nSCOPE = "project"\nSUMMARY = "x"\n')  # WHILE_PENDING missing
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)
        os.remove(os.path.join(self.plugin, "migrations", "0.1.7_nowp.py"))
        self.add("0.1.8_bad", 'VERSION = "0.1.7"\nSCOPE = "project"\nSUMMARY = "x"\nWHILE_PENDING = "y"\n')  # VERSION != file prefix
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)


DOCS_ID = "0.1.18_docs_private"
# the corpus .gitignore 0.1.18 (_project.init_private_repo) writes today
FRESH_IGNORE = ".*drift-state\n.index.json\nhidden-note/.notes-index.json\n.*notes-stop-state\n.ledger.lock\n.hook-log*\n"
# what 0.1.19_data_dotfile leaves: it adds only `.ledger.lock` to the older file
DATA_DOTFILE_IGNORE = ".*drift-state\n.index.json\nhidden-note/.notes-index.json\n.*notes-stop-state\n.ledger.lock\n"


class DocsPrivate(unittest.TestCase):
    """The shipped 0.1.18_docs_private through the real migrate.py on a fixture repo whose docs/ is wholly gitignored."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.p = os.path.join(self.tmp, "proj")
        ident = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com", "GIT_CONFIG_NOSYSTEM": "1"}
        self.env = {**os.environ, "HOME": self.tmp, "USERPROFILE": self.tmp, **ident}
        self.w(".gitignore", "node_modules/\ndocs/\nCLAUDE.md\n")
        self.w("README.md", "# x\n")
        self.git("init", "-q")
        self.git("add", "-A")
        self.git("commit", "-qm", "init")
        self.w("CLAUDE.md", "Plan: `docs/plan/a.md`.\n")  # local, ignored; cites the corpus
        self.w("docs/HANDOFF.md", "# Handoff\n\n## Now\n\n[a](plan/a.md)\n")
        self.w("docs/plan/a.md", "# A\n\n[handoff](../HANDOFF.md) [ref](../reference/r.md)\n")
        self.w("docs/reference/r.md", "# R\n")
        self.w("docs/.public-denylist", "secretword\n")
        self.w("docs/.drift-state", "{}")
        self.w("docs/data/blob.bin", "x")
        self.w("docs/.ledger.lock", "")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def w(self, rel, text):
        f = os.path.join(self.p, *rel.split("/"))
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def r(self, rel):
        with open(os.path.join(self.p, *rel.split("/")), encoding="utf-8") as fh:
            return fh.read()

    def git(self, *args, cwd=None):
        return subprocess.run(["git", "-C", cwd or self.p, *args], capture_output=True, text=True, env=self.env, check=True).stdout

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def tree(self):
        out = []
        for d, _, files in os.walk(os.path.join(self.p, "docs")):
            out += sorted(os.path.relpath(os.path.join(d, f), self.p).replace("\\", "/") for f in files)
        return sorted(out), self.r(".gitignore")

    def assertRefused(self, why, pending=True):
        before = self.tree()
        self.assertIn(why, self.mig("plan", DOCS_ID)[1][0]["lines"][0])
        rc, out = self.mig("apply", DOCS_ID)
        if pending:
            self.assertEqual((rc, out["failed"]), (1, DOCS_ID))
            self.assertIn(why, out["error"])
        else:
            self.assertEqual((rc, out), (0, {"applied": []}))  # not pending: the runner never calls apply
        self.assertEqual(self.tree(), before)  # nothing moved, .gitignore untouched

    def test_listed_and_plan_names_every_entry_writes_nothing(self):
        self.assertIn(DOCS_ID, [m["id"] for m in self.mig("list")[1]])
        before = self.tree()
        rc, out = self.mig("plan", DOCS_ID)
        self.assertEqual(rc, 0)
        lines = out[0]["lines"]
        for e in (".public-denylist", "HANDOFF.md", "data", "plan", "reference"):
            self.assertIn(f"move docs/{e} -> docs/.agent/{e}", lines)
        self.assertIn("remove docs/.drift-state (pre-0.1.18 Stop baseline; the first Stop re-seeds it)", lines)
        self.assertIn(".gitignore line 2: docs/ -> /docs/.agent/", lines)
        self.assertEqual(self.tree(), before)

    def test_apply_moves_rewrites_ignores_and_inits_the_private_repo(self):
        rc, out = self.mig("apply", DOCS_ID)
        self.assertEqual((rc, out), (0, {"applied": [DOCS_ID]}), out)
        self.assertEqual(sorted(os.listdir(os.path.join(self.p, "docs"))), [".agent"])
        self.assertEqual(self.r(".gitignore"), "node_modules/\n/docs/.agent/\nCLAUDE.md\n")
        self.assertEqual(self.r("CLAUDE.md"), "Plan: `docs/.agent/plan/a.md`.\n")
        self.assertIn("[a](plan/a.md)", self.r("docs/.agent/HANDOFF.md"))  # links resolve from the new place
        self.assertIn("[handoff](../HANDOFF.md) [ref](../reference/r.md)", self.r("docs/.agent/plan/a.md"))
        self.assertEqual(self.git("status", "--porcelain", "--untracked-files=all"), " M .gitignore\n")  # product repo: only the narrowed line, nothing under docs/
        priv = os.path.join(self.p, "docs", ".agent")
        self.assertEqual(len(self.git("log", "--oneline", cwd=priv).splitlines()), 1)
        self.assertEqual(self.git("remote", cwd=priv), "")
        self.assertEqual(self.git("config", "--local", "core.autocrlf", cwd=priv).strip(), "false")  # never inherited from the host
        committed = self.git("ls-files", cwd=priv).split()
        self.assertIn("HANDOFF.md", committed)
        self.assertIn("data/blob.bin", committed)  # data/ is no longer ignored: an ordinary dir, its files tracked
        self.assertNotIn(".ledger.lock", committed)  # derived state stays ignored
        self.assertEqual(self.r("docs/.agent/.gitignore"), FRESH_IGNORE)
        self.assertFalse(os.path.exists(os.path.join(priv, ".drift-state")))  # old-layout baseline dropped, re-seeded by the first Stop
        self.assertNotIn(DOCS_ID, [m["id"] for m in self.mig("list")[1]])  # this migration no longer pending

    def test_absolute_paths_under_the_project_root_follow_the_move(self):
        """The one rewriter (docs_move) also respells absolute paths into the project's own tree, in the spelling written; other roots, a longer sibling name and missing targets stay."""
        root = os.path.realpath(self.p)
        fwd = root.replace("\\", "/")
        drive = fwd[:1].swapcase() + fwd[1:] if os.name == "nt" else fwd  # a drive letter is case-insensitive on Windows
        other = os.path.join(os.path.dirname(root), "other")

        before = (f"State `{root}{os.sep}docs{os.sep}plan{os.sep}a.md` and {fwd}/docs/reference/r.md.\n"
                  f"Ends a sentence {root}{os.sep}docs{os.sep}plan{os.sep}a.md.\n"
                  f"Drive {drive}/docs/plan/a.md#top\n"
                  f"Not ours: {other}{os.sep}docs{os.sep}plan{os.sep}a.md, {root}2{os.sep}docs{os.sep}plan{os.sep}a.md, {fwd}/docs/plan/gone.md\n")
        esc = root.replace("\\", "\\\\")
        self.w("CLAUDE.md", before)
        self.w("docs/plan/brief.md", "# Brief\n\n" + before)
        self.w("docs/data/x.json", f'{{"p": "{esc}\\\\docs\\\\plan\\\\a.md"}}\n')
        rc, out = self.mig("apply", DOCS_ID)
        self.assertEqual((rc, out), (0, {"applied": [DOCS_ID]}), out)
        expected = (f"State `{root}{os.sep}docs{os.sep}.agent{os.sep}plan{os.sep}a.md` and {fwd}/docs/.agent/reference/r.md.\n"
                    f"Ends a sentence {root}{os.sep}docs{os.sep}.agent{os.sep}plan{os.sep}a.md.\n"
                    f"Drive {drive}/docs/.agent/plan/a.md#top\n"
                    f"Not ours: {other}{os.sep}docs{os.sep}plan{os.sep}a.md, {root}2{os.sep}docs{os.sep}plan{os.sep}a.md, {fwd}/docs/plan/gone.md\n")
        self.assertEqual(self.r("CLAUDE.md"), expected)
        self.assertEqual(self.r("docs/.agent/plan/brief.md"), "# Brief\n\n" + expected)
        self.assertEqual(self.r("docs/.agent/data/x.json"), f'{{"p": "{esc}\\\\docs\\\\.agent\\\\plan\\\\a.md"}}\n')

    def _chain_into_data_dotfile(self, dot_ledger):
        """0.1.18 then 0.1.19_data_dotfile on a pre-0.1.18 corpus holding the old ledger and lock; dot_ledger = text of a `.ledger.jsonl` written between the two (merge case)."""
        self.w("docs/data/ledger.jsonl", ADOPT_ROW)
        self.w("docs/data/.ledger.lock", "")
        self.assertEqual(self.mig("apply", DOCS_ID), (0, {"applied": [DOCS_ID]}))
        priv = os.path.join(self.p, "docs", ".agent")
        self.assertIn("data/ledger.jsonl", self.git("ls-files", cwd=priv).split())  # the baseline commit tracks the old ledger
        if dot_ledger:
            self.w("docs/.agent/.ledger.jsonl", dot_ledger)
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.git("status", "--porcelain", "--untracked-files=all", cwd=priv), "")  # one clean end state: the deletion is committed too
        tracked = self.git("ls-files", cwd=priv).split()
        self.assertIn(".ledger.jsonl", tracked)
        self.assertNotIn("data/ledger.jsonl", tracked)
        self.assertNotIn("data/.ledger.lock", tracked)
        self.assertEqual(len(self.git("log", "--oneline", cwd=priv).splitlines()), 2)
        return priv

    def test_chain_0_1_18_then_data_dotfile_plain_move_leaves_the_repo_clean(self):
        self._chain_into_data_dotfile(None)
        self.assertEqual(self.r("docs/.agent/.ledger.jsonl"), ADOPT_ROW)

    def test_chain_0_1_18_then_data_dotfile_merge_leaves_the_repo_clean(self):
        later = '{"t": "msg", "key": "a1b2c3d4.9f3e21aa", "ts": "2026-12-06T10:00:00Z"}\n'
        self._chain_into_data_dotfile(later)
        self.assertEqual(self.r("docs/.agent/.ledger.jsonl"), ADOPT_ROW + later)

    def test_real_corpus_lines_only_real_citations_rewritten(self):
        """Lines taken from the agent-pm-kit corpus the first 0.1.18 apply corrupted (234 lines); each wrong rewrite now stays as written."""
        arc = "---\nkind: archive\none_line: x\n---\n"
        unchanged = {
            # a skill's own references/ dir: no segment boundary made `reference` match `references`
            "docs/archive/rs/SKILL.md": "Shared prompt guidance for both modes lives in `references/prompting.md` and `references/sample-prompts.md`.\n",
            # bare words: `plan` names the moved docs/plan, still a JSON field name in prose; `data/` is layout prose
            "docs/archive/cm/diff.md": arc + "-- Proposal items carry a second, plan-status tag: `plan` (already in the agreed plan -- cite the section), `new`, `replan`\n",
            "docs/plan/docs-hygiene/README.md": "| `docs/.agent/` (gitignored) | today's fixed first level unchanged: `HANDOFF.md`, `data/`, dotfiles\n",
            # a verbatim archive copy citing its origin repo's docs/plan/
            "docs/archive/cm/map.md": arc + "- Origin `CLAUDE.md`: global Communication. Origin `docs/plan/origin-next/diagnostics-f4.md` \"global 'one variable'\": now DP Evidence.\n",
            # a branch name, and links between entries that move together
            "docs/HANDOFF.md": "# Handoff\n\n## Now\n\n[a](plan/a.md)\r\n`archive-exempt` merged 82ce949 (plugin + live project-docs; drift 118 -> 42).\r\n",
            "docs/plan/plugin/README.md": "| [`report-unify.md`](report-unify.md) | plan | Quota report as one template |\n",
            "docs/archive/out/README.md": "| [`plan-final/`](plan-final/) | index | Imported copies. |\n",
        }
        rewritten = {
            "docs/report/R2.md": ("B project-docs + `plan/docs-hygiene/README.md` fixes (concept check vs `git log`)\n",
                                  "B project-docs + `.agent/plan/docs-hygiene/README.md` fixes (concept check vs `git log`)\n"),
            "docs/archive/qr/README.md": (arc + "Inventory: `docs/plan/plugin/inventory-docs.md`.\n",  # resolves into this project's moved tree
                                          arc + "Inventory: `docs/.agent/plan/plugin/inventory-docs.md`.\n"),
            "docs/plan/b.md": ("Repo [readme](../../README.md), not `plan/b.md`.\n",  # leaves the tree: one level deeper now
                               "Repo [readme](../../../README.md), not `.agent/plan/b.md`.\n"),
        }
        for rel, text in unchanged.items():
            self.w(rel, text)
        for rel, (text, _) in rewritten.items():
            self.w(rel, text)
        for rel in ("plan/plugin/report-unify.md", "plan/plugin/inventory-docs.md", "archive/out/plan-final/x.md"):
            self.w(f"docs/{rel}", "# x\n")
        rc, out = self.mig("apply", DOCS_ID)
        self.assertEqual((rc, out), (0, {"applied": [DOCS_ID]}), out)

        def raw(rel):
            with open(os.path.join(self.p, *rel.split("/")), encoding="utf-8", newline="") as fh:
                return fh.read()
        for rel, text in unchanged.items():
            self.assertEqual(raw(rel.replace("docs/", "docs/.agent/", 1)), text, rel)  # CRLF lines kept byte for byte too
        for rel, (_, text) in rewritten.items():
            self.assertEqual(raw(rel.replace("docs/", "docs/.agent/", 1)), text, rel)
        for rel, link in (("plan/plugin/README.md", "report-unify.md"), ("archive/out/README.md", "plan-final"), ("HANDOFF.md", "plan/a.md")):
            self.assertTrue(os.path.exists(os.path.join(self.p, "docs", ".agent", os.path.dirname(rel), link)), (rel, link))
        self.assertEqual(self.r("CLAUDE.md"), "Plan: `docs/.agent/plan/a.md`.\n")

    def test_refuses_tracked_file_under_docs(self):
        self.git("add", "-f", "docs/reference/r.md")
        self.git("commit", "-qm", "track one")
        self.assertRefused("tracked under docs/: docs/reference/r.md")

    def test_existing_private_dir_with_only_public_entries_is_not_pending(self):
        for rel in ("docs/HANDOFF.md", "docs/.public-denylist", "docs/.ledger.lock"):
            os.remove(os.path.join(self.p, *rel.split("/")))
        for rel in ("plan", "data"):
            shutil.rmtree(os.path.join(self.p, "docs", rel))
        self.w("docs/.agent/x.md", "# x\n")  # README / reference/ in public docs/ are legal: plan names the refusal, apply skips it
        self.w("docs/README.md", "# Public\n")
        self.assertRefused("docs/.agent already exists", pending=False)

    def hybrid(self):
        """Layout (b): docs/.agent holds its own entries (here a repo with a crlf .gitignore lacking lines) while decay dirs sit in public docs/."""
        self.w("docs/.agent/README.md", "# Private\n\n[plan a](../plan/a.md)\n")
        self.w("docs/.agent/.codex-drift-state", "{}")
        os.remove(os.path.join(self.p, "docs", "HANDOFF.md"))
        self.w("docs/.agent/HANDOFF.md", "# Handoff\n\n[a](../plan/a.md)\n")

    def test_hybrid_layout_moves_public_entries_into_the_existing_private_dir_and_commits(self):
        self.hybrid()
        priv = os.path.join(self.p, "docs", ".agent")
        with open(os.path.join(priv, ".gitignore"), "w", encoding="utf-8", newline="") as fh:
            fh.write("data/\r\n")
        self.git("init", "-q", cwd=priv)
        self.git("add", "-A", cwd=priv)
        self.git("commit", "-qm", "before", cwd=priv)
        self.assertIn(DOCS_ID, [m["id"] for m in self.mig("list")[1]])
        rc, out = self.mig("apply", DOCS_ID)
        self.assertEqual((rc, out), (0, {"applied": [DOCS_ID]}), out)
        self.assertEqual(sorted(os.listdir(os.path.join(self.p, "docs"))), [".agent"])
        self.assertIn("[a](plan/a.md)", self.r("docs/.agent/HANDOFF.md"))  # the private side's links follow the move
        self.assertIn("[plan a](plan/a.md)", self.r("docs/.agent/README.md"))
        self.assertFalse(os.path.exists(os.path.join(priv, ".codex-drift-state")))
        self.assertFalse(os.path.exists(os.path.join(priv, ".drift-state")))
        with open(os.path.join(priv, ".gitignore"), encoding="utf-8", newline="") as fh:
            self.assertEqual(fh.read(), "data/\r\n" + "".join(f"{p}\r\n" for p in FRESH_IGNORE.splitlines()))  # lines added, CRLF kept
        self.assertEqual(len(self.git("log", "--oneline", cwd=priv).splitlines()), 2)  # committed into the existing repo, not re-inited
        self.assertIn("plan/a.md", self.git("ls-files", cwd=priv).split())
        self.assertEqual(self.r(".gitignore"), "node_modules/\n/docs/.agent/\nCLAUDE.md\n")

    def test_a_declared_own_docs_root_is_never_a_hybrid_entry(self):
        self.hybrid()
        self.w("docs/.agent/.external-roots", "# the project's ADR folder, kept by people\ndocs/plan\n")
        self.assertRefused("docs/.agent already exists", pending=False)  # plan/ was the only private-only entry left in public docs/

    def test_a_declared_own_docs_root_stays_while_the_rest_moves(self):
        self.hybrid()
        self.w("docs/memory/M1.md", "# M1\n")
        self.w("docs/.agent/.external-roots", "docs/plan\n")
        rc, out = self.mig("plan", DOCS_ID)
        self.assertEqual(rc, 0)
        self.assertIn("move docs/memory -> docs/.agent/memory", out[0]["lines"])
        self.assertFalse(any(line.startswith("move docs/plan") for line in out[0]["lines"]), out[0]["lines"])
        self.assertIn("docs/plan: declared own docs, stay in place; the narrowed line no longer hides them from git", out[0]["lines"])
        self.assertEqual(self.mig("apply", DOCS_ID), (0, {"applied": [DOCS_ID]}))
        self.assertEqual(self.r("docs/plan/a.md"), "# A\n\n[handoff](../HANDOFF.md) [ref](../reference/r.md)\n")  # never moved, never rewritten
        self.assertTrue(os.path.isfile(os.path.join(self.p, "docs", ".agent", "memory", "M1.md")))
        self.assertEqual(self.git("status", "--porcelain", "--untracked-files=all", "--", "docs").split(), ["??", "docs/plan/a.md"])  # the project's to track

    def test_an_entry_holding_a_declared_root_deeper_down_refuses(self):
        self.hybrid()
        self.w("docs/plan/site/index.md", "# site\n")
        self.w("docs/.agent/.external-roots", "docs/plan/site\n")
        self.assertRefused("docs/plan holds the declared own-docs root docs/plan/site")

    def test_a_doc_site_config_is_named_in_the_plan_until_declared(self):
        self.hybrid()
        self.w("mkdocs.yml", "site_name: x\n")
        lines = self.mig("plan", DOCS_ID)[1][0]["lines"]
        self.assertTrue(lines[0].startswith("mkdocs.yml: the project has its own documentation system. The Manager decides"), lines)
        self.w("docs/.agent/.external-roots", "docs/reference\n")
        self.assertFalse(any("mkdocs.yml" in line for line in self.mig("plan", DOCS_ID)[1][0]["lines"]))

    def test_an_empty_public_dir_counts_as_absent_and_is_removed(self):
        self.hybrid()
        os.makedirs(os.path.join(self.p, "docs", "hidden-note", "src"))  # empty at every depth, both sides: no refusal, no merge
        self.w("docs/.agent/hidden-note/src/a.py.note", "## f\n")
        lines = self.mig("plan", DOCS_ID)[1][0]["lines"]
        self.assertIn("remove docs/hidden-note (an empty directory)", lines)
        self.assertFalse(any(line.startswith("refuse") for line in lines), lines)
        self.assertEqual(self.mig("apply", DOCS_ID), (0, {"applied": [DOCS_ID]}))
        self.assertEqual(sorted(os.listdir(os.path.join(self.p, "docs"))), [".agent"])
        self.assertEqual(self.r("docs/.agent/hidden-note/src/a.py.note"), "## f\n")

    def test_an_empty_public_dir_alone_is_not_pending(self):
        self.hybrid()
        for rel in ("plan", "data"):
            shutil.rmtree(os.path.join(self.p, "docs", rel))
        os.remove(os.path.join(self.p, "docs", ".public-denylist"))
        os.remove(os.path.join(self.p, "docs", ".ledger.lock"))
        os.remove(os.path.join(self.p, "docs", ".drift-state"))
        os.makedirs(os.path.join(self.p, "docs", "hidden-note"))
        self.assertNotIn(DOCS_ID, [m["id"] for m in self.mig("list")[1]])

    def test_hybrid_layout_refuses_an_entry_on_both_sides(self):
        self.hybrid()
        self.w("docs/.agent/plan/b.md", "# b\n")
        self.assertRefused("docs/plan and docs/.agent/plan both exist")

    def test_host_folder_without_a_repo_skips_the_gitignore_step(self):
        shutil.rmtree(os.path.join(self.p, ".git"), onerror=lambda f, path, _: (os.chmod(path, 0o666), f(path)))  # git objects are read-only on Windows
        with open(os.path.join(self.p, ".gitignore"), "w", encoding="utf-8", newline="") as fh:
            fh.write("docs/\r\n")
        rc, out = self.mig("plan", DOCS_ID)
        self.assertTrue(any(ln.endswith("is not a git work tree: no .gitignore step") for ln in out[0]["lines"]), out)
        rc, out = self.mig("apply", DOCS_ID)
        self.assertEqual((rc, out), (0, {"applied": [DOCS_ID]}), out)
        self.assertEqual(sorted(os.listdir(os.path.join(self.p, "docs"))), [".agent"])
        with open(os.path.join(self.p, ".gitignore"), encoding="utf-8", newline="") as fh:
            self.assertEqual(fh.read(), "docs/\r\n")  # untouched
        self.assertEqual(len(self.git("log", "--oneline", cwd=os.path.join(self.p, "docs", ".agent")).splitlines()), 1)

    def test_gitignore_rewrite_keeps_crlf(self):
        with open(os.path.join(self.p, ".gitignore"), "w", encoding="utf-8", newline="") as fh:
            fh.write("node_modules/\r\ndocs/\r\nCLAUDE.md\r\n")
        rc, out = self.mig("apply", DOCS_ID)
        self.assertEqual((rc, out), (0, {"applied": [DOCS_ID]}), out)
        with open(os.path.join(self.p, ".gitignore"), encoding="utf-8", newline="") as fh:
            self.assertEqual(fh.read(), "node_modules/\r\n/docs/.agent/\r\nCLAUDE.md\r\n")

    def test_refuses_foreign_checkout(self):
        self.w("docs/papers/upstream/.git/HEAD", "ref: refs/heads/main\n")
        self.assertRefused("docs/papers/upstream holds its own .git")

    def test_refuses_unknown_gitignore_form(self):
        self.w(".gitignore", "node_modules/\ndocs/*\nCLAUDE.md\n")
        self.assertRefused("unknown form")

    def test_verify_failure_restores_gitignore_and_files(self):
        # a later negation re-includes the new private dir: invisible under docs/, visible once the line narrows to /docs/.agent/
        self.w(".gitignore", "node_modules/\ndocs/\nCLAUDE.md\n!docs/.agent/\n")
        before, claude = self.tree(), self.r("CLAUDE.md")
        rc, out = self.mig("apply", DOCS_ID)
        self.assertEqual(rc, 1)
        self.assertIn("verify failed, .gitignore restored", out["error"])
        self.assertEqual(self.tree(), before)
        self.assertEqual(self.r("CLAUDE.md"), claude)  # references rewritten back
        self.assertIn("[handoff](../HANDOFF.md)", self.r("docs/plan/a.md"))
        self.assertTrue(self.mig("list")[1])  # still pending


class DocsPrivateRollback(unittest.TestCase):
    """0.1.18_docs_private apply in-process with a failure injected mid-move or in the repo init: the project ends byte-equal to before, a rerun succeeds.
    Its own class: DocsPrivate is already the slowest class (CLASS_ALONE_S)."""
    tearDown, w, r, git, mig = DocsPrivate.tearDown, DocsPrivate.w, DocsPrivate.r, DocsPrivate.git, DocsPrivate.mig

    def setUp(self):
        # apply runs in-process: its git commits read os.environ, not self.env -> without this a CI runner with no git identity fails ("Author identity unknown")
        DocsPrivate.setUp(self)
        self.tmp = os.path.realpath(self.tmp)  # macOS /var -> /private/var: the injected replace compares abspaths against docs
        self.p = os.path.join(self.tmp, "proj")
        saved = dict(os.environ)
        self.addCleanup(lambda: (os.environ.clear(), os.environ.update(saved)))
        os.environ.update(self.env)

    def module(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(f"docs_private_{self._testMethodName}", os.path.join(PLUGIN, "migrations", f"{DOCS_ID}.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        return m

    def state(self):
        """Every file under docs/ with its bytes, the product .gitignore and CLAUDE.md, and the product repo's status."""
        files = {}
        for d, _, names in os.walk(os.path.join(self.p, "docs")):
            for n in names:
                with open(os.path.join(d, n), "rb") as fh:
                    files[os.path.relpath(os.path.join(d, n), self.p).replace("\\", "/")] = fh.read()
        for rel in (".gitignore", "CLAUDE.md"):
            with open(os.path.join(self.p, rel), "rb") as fh:
                files[rel] = fh.read()
        return files, self.git("status", "--porcelain", "--untracked-files=all", "--ignored")

    def assertRestoredThenRerunApplies(self, before):
        self.assertEqual(self.state(), before)
        self.assertFalse(os.path.exists(os.path.join(self.p, "docs", ".agent")))  # no half-initialised private repo
        self.assertEqual(self.mig("apply", DOCS_ID), (0, {"applied": [DOCS_ID]}))
        self.assertEqual(sorted(os.listdir(os.path.join(self.p, "docs"))), [".agent"])

    def test_failure_on_a_later_entry_moves_the_earlier_ones_back(self):
        import _paths
        m, real, seen = self.module(), _paths.replace, []
        docs = os.path.join(self.p, "docs")

        def replace(src, dst, **kw):
            if os.path.dirname(os.path.abspath(src)) == docs:  # an entry rename, not a write_doc temp file
                seen.append(os.path.basename(src))
                if os.path.basename(src) == "plan":
                    raise OSError(5, "forced failure", str(src))
            return real(src, dst, **kw)

        before = self.state()
        _paths.replace = replace
        try:
            with self.assertRaisesRegex(RuntimeError, r"docs_move: moving docs/plan -> docs/\.agent/plan failed: .*forced failure.*; nothing changed"):
                m.apply(self.p)
        finally:
            _paths.replace = real
        self.assertEqual(seen[-1], "plan")
        self.assertGreaterEqual(len(seen), 3)  # entries before plan had moved
        self.assertRestoredThenRerunApplies(before)

    @unittest.skipUnless(os.name == "nt", "Windows refuses to rename a directory another process holds as its cwd")
    def test_windows_held_directory_is_named_and_nothing_moves(self):
        import _paths
        m, wait = self.module(), _paths.LOCK_WAIT_S
        before = self.state()
        holder = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], cwd=os.path.join(self.p, "docs", "plan"))
        _paths.LOCK_WAIT_S = 0.2  # the real wait rides out a transient hold; a cwd holds until the process ends
        try:
            with self.assertRaisesRegex(RuntimeError, r"moving docs/plan -> docs/\.agent/plan failed: .*(holds it open|access denied).*; nothing changed"):
                m.apply(self.p)
        finally:
            _paths.LOCK_WAIT_S = wait
            holder.kill()
            holder.wait()
        self.assertRestoredThenRerunApplies(before)

    def test_repo_init_failure_removes_the_repo_and_moves_everything_back(self):
        m = self.module()

        def init(priv, message):
            self.git("init", "-q", cwd=str(priv))
            (priv / ".gitignore").write_text(".index.json\n", encoding="utf-8")
            raise RuntimeError("forced init failure")

        m.init_private_repo = init
        before = self.state()
        with self.assertRaisesRegex(RuntimeError, "forced init failure"):
            m.apply(self.p)
        self.assertRestoredThenRerunApplies(before)


CATCH_UP_ID = "0.1.19_catch_up_pace"


class CatchUpPace(unittest.TestCase):
    """The shipped 0.1.19_catch_up_pace through the real migrate.py on a temp HOME: catch-up -> pace, every other field and key kept; a file without one is never written."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.home = os.path.join(self.tmp, "home")
        self.proj = os.path.join(self.tmp, "proj")
        self.file = os.path.join(self.home, ".agent-pm-kit", "accounts.json")
        os.makedirs(os.path.dirname(self.file))
        os.makedirs(self.proj)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def store(self, text):
        with open(self.file, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)

    def raw(self):
        with open(self.file, encoding="utf-8") as f:
            return f.read()

    def mig(self, *args):
        env = {**os.environ, "HOME": self.home, "USERPROFILE": self.home}
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.proj], capture_output=True, text=True, env=env)
        return r.returncode, json.loads(r.stdout)

    def test_rewrites_catch_up_to_pace_and_keeps_the_rest(self):
        self.store(json.dumps({"accounts": {
            "aaa111": {"policy": "catch-up", "plan": "max5x", "reset_at": 1900000000, "reset_ref": 1899000000},
            "bbb222": {"policy": "catch-up", "policy_until": 1900000000},
            "ccc333": {"policy": "burn", "policy_until": 1900000000, "policy_end": "7d_reset"},
            "ddd444": {"plan": "pro"}, "eee555": "junk"}, "dirs": ["/x/.claude-work"]}))
        before = self.raw()
        self.assertIn(CATCH_UP_ID, [m["id"] for m in self.mig("list")[1]])
        rc, plans = self.mig("plan", CATCH_UP_ID)
        self.assertEqual((rc, plans[0]["pending"], len(plans[0]["lines"])), (0, True, 1))
        self.assertTrue(plans[0]["lines"][0].endswith("policy catch-up -> pace for aaa111, bbb222"), plans[0]["lines"])
        self.assertEqual(self.raw(), before)  # plan writes nothing
        self.assertEqual(self.mig("apply", CATCH_UP_ID), (0, {"applied": [CATCH_UP_ID]}))
        self.assertEqual(json.loads(self.raw()), {"accounts": {
            "aaa111": {"policy": "pace", "plan": "max5x", "reset_at": 1900000000, "reset_ref": 1899000000},
            "bbb222": {"policy": "pace", "policy_until": 1900000000},
            "ccc333": {"policy": "burn", "policy_until": 1900000000, "policy_end": "7d_reset"},
            "ddd444": {"plan": "pro"}, "eee555": "junk"}, "dirs": ["/x/.claude-work"]})
        self.assertEqual(self.mig("list")[1], [])  # pending false afterwards

    def test_nothing_to_rewrite_writes_nothing(self):
        self.store('{"accounts": {"ccc333": {"policy": "burn"}}}\n')
        before = self.raw()
        self.assertEqual(self.mig("list")[1], [])
        self.assertEqual(self.mig("apply", CATCH_UP_ID), (0, {"applied": []}))
        self.assertEqual(self.raw(), before)

    def test_unparsable_file_is_not_pending_and_never_rewritten(self):
        self.store("{not json")
        self.assertEqual(self.mig("list")[1], [])
        self.assertEqual(self.mig("apply", CATCH_UP_ID), (0, {"applied": []}))
        self.assertEqual(self.raw(), "{not json")


NOTES_ID = "0.1.19_notes_store"
HUB = "docs/.agent/hidden-note"


class NotesStore(unittest.TestCase):
    """The shipped 0.1.19_notes_store through the real migrate.py on a fixture project holding a stub-era notes tree: stubs -> .note files, stubs gone, `query --all` text as the stubs held it."""

    FILES = {
        "pyproject.toml": '[project]\nname = "demo"\n',
        "src/demo/thing.py": "def widen(x):\n    return x * 2\n\n\nclass Reader:\n    def read(self):\n        return 1\n",
        "src/main/java/demo/Thing.java": "package demo;\n\npublic class Thing {\n    public void run() {}\n}\n",
        f"{HUB}/src/demo/thing.pyi": 'def widen(x) -> None:\n    """widen trap: overflows past 2**31"""\n\nclass Reader:\n    def read(self) -> None:\n        """read trap"""\n',
        f"{HUB}/src/main/java/demo/Thing.java": "package demo;\n\npublic class Thing {\n    /** run trap */\n    public void run();\n}\n",
        f"{HUB}/src/gone.pyi": '"""a file since deleted"""\n',
        f"{HUB}/.notes-index.json": "{}",
    }
    QUERY = ("=== src/demo/thing.py#widen ===\nwiden trap: overflows past 2**31\n\n=== src/demo/thing.py#Reader.read ===\nread trap\n\n"
             "=== src/gone.py ===\na file since deleted\n\n=== src/main/java/demo/Thing.java#Thing.run ===\nrun trap\n\n")

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.p = os.path.join(self.tmp, "proj")
        self.env = {**os.environ, "HOME": self.tmp, "USERPROFILE": self.tmp, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        self.FILES = {**self.FILES, "docs/.agent/.project-docs": ""}  # the layout marker: corpus migrations are offered only where layout is on
        for rel, text in self.FILES.items():
            f = os.path.join(self.p, *rel.split("/"))
            os.makedirs(os.path.dirname(f), exist_ok=True)
            with open(f, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def tree(self):
        out = {}
        for d, _, files in os.walk(os.path.join(self.p, *HUB.split("/"))):
            for f in files:
                path = os.path.join(d, f)
                with open(path, "rb") as fh:
                    out[os.path.relpath(path, self.p).replace("\\", "/")] = fh.read()
        return out

    def query(self):
        notes_py = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "project-docs", "tools", "notes.py")
        return subprocess.run(["uv", "run", notes_py, "query", "--all"], cwd=self.p, capture_output=True, text=True, encoding="utf-8", env=self.env).stdout

    def test_listed_and_plan_names_every_file_writes_nothing(self):
        self.assertIn(NOTES_ID, [m["id"] for m in self.mig("list")[1]])
        before = self.tree()
        rc, out = self.mig("plan", NOTES_ID)
        self.assertEqual(rc, 0)
        lines = out[0]["lines"]
        for line in (f"{HUB}/src/demo/thing.py.note  (2 notes)", f"{HUB}/src/main/java/demo/Thing.java.note  (1 notes)", f"{HUB}/src/gone.py.note  (1 notes)", "then delete 3 stub file(s)"):
            self.assertIn(line, lines)
        self.assertEqual(self.tree(), before)
        self.assertEqual(self.query(), "no notes\n")  # notes.py no longer reads a stub

    def test_apply_writes_the_store_deletes_the_stubs_and_keeps_every_note(self):
        rc, out = self.mig("apply", NOTES_ID)
        self.assertEqual((rc, out["applied"]), (0, [NOTES_ID]))
        self.assertNotIn("guided", out)  # the marker opts the project in: 0.1.19_handoff_retire is not pending
        tree = self.tree()
        self.assertEqual(sorted(k for k in tree if not k.endswith(".json")), [f"{HUB}/src/demo/thing.py.note", f"{HUB}/src/gone.py.note", f"{HUB}/src/main/java/demo/Thing.java.note"])
        self.assertEqual(tree[f"{HUB}/src/demo/thing.py.note"], b"## widen\nwiden trap: overflows past 2**31\n\n## Reader.read\nread trap\n")
        self.assertEqual(tree[f"{HUB}/src/main/java/demo/Thing.java.note"], b"## Thing.run\nrun trap\n")
        self.assertEqual(self.query(), self.QUERY)
        self.assertEqual(json.loads(tree[f"{HUB}/.notes-index.json"]), {
            "src/demo/thing.py": {"src/demo/thing.py#widen": "widen trap: overflows past 2**31", "src/demo/thing.py#Reader.read": "read trap"},
            "src/main/java/demo/Thing.java": {"src/main/java/demo/Thing.java#Thing.run": "run trap"}})
        self.assertNotIn(NOTES_ID, [m["id"] for m in self.mig("list")[1]])  # this migration no longer pending

    def test_failure_restores_the_tree(self):
        with open(os.path.join(self.p, *f"{HUB}/src/demo/thing.pyi".split("/")), "a", encoding="utf-8") as fh:
            fh.write("def broken(:\n")
        before = self.tree()
        rc, out = self.mig("apply", NOTES_ID)
        self.assertEqual((rc, out["failed"]), (1, NOTES_ID))
        self.assertIn("does not parse", out["error"])
        self.assertEqual(self.tree(), before)

    def test_verify_failure_after_the_write_restores_the_tree(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("notes_store_migration", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{NOTES_ID}.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        m._verify = lambda root, expected: "forced"
        before = self.tree()
        with self.assertRaisesRegex(RuntimeError, "restored: verify failed: forced"):
            m.apply(self.p)
        self.assertEqual(self.tree(), before)


class NotesStoreRollback(unittest.TestCase):
    """0.1.19_notes_store apply in-process with a failure injected after the stubs are deleted, in the restore itself, or (Windows) a child process holding a file in the tree:
    the notes tree, the private repo's status and the entries of docs/.agent end equal to before, and a rerun applies. Its own class: NotesStore runs uv per apply."""
    FILES = NotesStore.FILES
    tearDown, tree, query = NotesStore.tearDown, NotesStore.tree, NotesStore.query

    def setUp(self):
        NotesStore.setUp(self)
        self.priv = os.path.join(self.p, "docs", ".agent")
        self.git("init", "-q")
        self.git("config", "core.autocrlf", "false")
        self.git("add", "-A")
        self.git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base")

    def git(self, *args):
        return subprocess.run(["git", "-C", self.priv, *args], capture_output=True, text=True, env=self.env, check=True).stdout

    def module(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(f"notes_store_{self._testMethodName}", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{NOTES_ID}.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        return m

    def state(self):
        return self.tree(), self.git("status", "--porcelain", "--untracked-files=all", "--ignored"), sorted(os.listdir(self.priv))

    def assertRerunApplies(self, m):
        m.apply(self.p)
        self.assertEqual(self.query(), NotesStore.QUERY)
        self.assertFalse(any(k.endswith((".pyi", ".java")) for k in self.tree()))
        self.assertEqual(sorted(os.listdir(self.priv)), self.before[2])  # no aside or dropped directory left

    def test_failure_after_the_stubs_are_deleted_restores_the_stubs(self):
        m, calls = self.module(), []
        real = m._verify

        def verify(root, expected):
            calls.append(1)
            return "forced" if len(calls) == 2 else real(root, expected)

        m._verify = verify
        self.before = self.state()
        with self.assertRaisesRegex(RuntimeError, "notes tree restored: verify after deleting the stubs failed: forced"):
            m.apply(self.p)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.state(), self.before)
        m._verify = real
        self.assertRerunApplies(m)

    def test_restore_that_cannot_move_the_partial_tree_away_says_incomplete_and_keeps_the_original(self):
        import _paths
        m, real = self.module(), _paths.replace
        m._verify = lambda root, expected: "forced"

        def replace(src, dst, **kw):
            if os.path.basename(str(dst)).startswith("hidden-note.failed"):
                raise OSError(5, "forced hold", str(src))
            return real(src, dst, **kw)

        self.before = self.state()
        _paths.replace = replace
        try:
            with self.assertRaisesRegex(RuntimeError, r"restore incomplete: .*hidden-note still holds the half-migrated tree: .*forced hold.*the original notes are intact in .*hidden-note\.before-0\.1\.19: delete .*hidden-note, then rename .*; cause: verify failed: forced"):
                m.apply(self.p)
        finally:
            _paths.replace = real
        hub = os.path.join(self.priv, "hidden-note")
        aside = hub + ".before-0.1.19"
        self.assertEqual(sorted(os.listdir(self.priv)), sorted(self.before[2] + ["hidden-note.before-0.1.19"]))
        shutil.rmtree(hub)  # the message's fix by hand
        os.rename(aside, hub)
        self.assertEqual(self.state(), self.before)
        m._verify = self.module()._verify
        self.assertRerunApplies(m)

    def test_a_directory_left_by_an_earlier_run_refuses_before_anything_changes(self):
        m = self.module()
        os.mkdir(os.path.join(self.priv, "hidden-note.before-0.1.19"))
        self.before = self.state()
        with self.assertRaisesRegex(RuntimeError, r"hidden-note\.before-0\.1\.19 is left over from an earlier run.*nothing changed"):
            m.apply(self.p)
        self.assertEqual(self.state(), self.before)

    @unittest.skipUnless(os.name == "nt", "Windows refuses to rename a directory with a file another process holds open")
    def test_windows_held_file_is_named_and_nothing_changes(self):
        import _paths
        m, wait = self.module(), _paths.LOCK_WAIT_S
        self.before = self.state()
        held = os.path.join(self.p, *f"{HUB}/src/demo/thing.pyi".split("/"))
        holder = subprocess.Popen([sys.executable, "-c", "import sys, time; f = open(sys.argv[1], 'rb'); print('held', flush=True); time.sleep(60)", held], stdout=subprocess.PIPE, text=True)
        try:
            self.assertEqual(holder.stdout.readline().strip(), "held")
            _paths.LOCK_WAIT_S = 0.2  # the real wait rides out a transient hold; an open file holds until the process ends
            with self.assertRaisesRegex(RuntimeError, r"cannot move .*hidden-note aside: .*(holds it open|access denied).*close .*; nothing changed"):
                m.apply(self.p)
        finally:
            _paths.LOCK_WAIT_S = wait
            holder.kill()
            holder.wait()
            holder.stdout.close()
        self.assertEqual(self.state(), self.before)
        self.assertRerunApplies(m)


KEYS_ID = "0.1.20_note_keys"


class NoteKeys(unittest.TestCase):
    """The shipped 0.1.20_note_keys: dotted digest and index keys -> `path#symbol`, read off the .note files; the affirmed digests survive, so STALE still fires."""

    NOTES_PY = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "project-docs", "tools", "notes.py")
    HASHES = f"{HUB}/.notes-hashes.json"
    OLD = {"agents.run": "aaaa", "agents.run.f": "bbbb", "@code.src.K.K.run(int)": "cccc", "src.deleted.g": "dddd"}
    FILES = {
        "pyproject.toml": '[project]\nname = "demo"\n',
        ".agents/run.py": "def f():\n    return 1\n",
        f"{HUB}/.agents/run.py.note": "## <module>\nfile trap\n\n## f\nf trap\n",
        f"{HUB}/@code/src/K.java.note": "## K.run(int)\nk trap\n",
        f"{HUB}/.notes-index.json": json.dumps({".agents/run.py": {"agents.run": "file trap", "agents.run.f": "f trap"}}),
        f"{HUB}/.notes-hashes.json": json.dumps({"files": {".agents/run.py": "0"}, "symbols": OLD, "bodies": {"agents.run.f": "eeee"}, "heads": {".": "abc"}}),
    }
    setUp, tearDown, mig, tree = NotesStore.setUp, NotesStore.tearDown, NotesStore.mig, NotesStore.tree

    def notes(self, *args):
        return subprocess.run(["uv", "run", self.NOTES_PY, *args], cwd=self.p, capture_output=True, text=True, encoding="utf-8", env=self.env)

    def test_notes_py_keeps_old_digests_until_it_runs(self):
        before = self.tree()[self.HASHES]
        for args in (("stale",), ("ok", "--all", "--write")):
            r = self.notes(*args)
            self.assertNotEqual(r.returncode, 0, r.stdout)
            self.assertIn(KEYS_ID, r.stderr)
        self.assertEqual(self.notes("pending").returncode, 0)  # the commit gate keeps working
        self.assertEqual(self.tree()[self.HASHES], before)

    def test_plan_lists_every_rename_and_writes_nothing(self):
        before = self.tree()
        rc, out = self.mig("plan", KEYS_ID)
        self.assertEqual((rc, out[0]["lines"]), (0, [
            "@code.src.K.K.run(int) -> @code/src/K.java#K.run(int)", "agents.run -> .agents/run.py", "agents.run.f -> .agents/run.py#f",
            "src.deleted.g: digest of no stored note, dropped", f"docs/.agent/hidden-note/.notes-index.json: keys rewritten"]))
        self.assertEqual(self.tree(), before)

    def test_apply_rewrites_once_and_a_changed_symbol_is_still_stale(self):
        self.assertEqual(self.mig("apply", KEYS_ID)[0], 0)
        tree = self.tree()
        self.assertEqual(json.loads(tree[self.HASHES]), {
            "files": {".agents/run.py": "0"}, "heads": {".": "abc"}, "bodies": {".agents/run.py#f": "eeee"},
            "symbols": {".agents/run.py": "aaaa", ".agents/run.py#f": "bbbb", "@code/src/K.java#K.run(int)": "cccc"}})
        self.assertEqual(json.loads(tree[f"{HUB}/.notes-index.json"]), {".agents/run.py": {".agents/run.py": "file trap", ".agents/run.py#f": "f trap"}})
        self.assertNotIn(KEYS_ID, [m["id"] for m in self.mig("list")[1]])
        self.assertEqual(self.mig("apply", "--all")[0], 0)
        self.assertEqual(self.tree()[self.HASHES], tree[self.HASHES])
        os.remove(os.path.join(self.p, *f"{HUB}/@code/src/K.java.note".split("/")))  # no code root in this fixture
        stale = self.notes("stale")
        self.assertIn("STALE   .agents/run.py#f\n", stale.stdout, stale.stderr)  # "bbbb" was affirmed against other code


HANDOFF_ID = "0.1.19_handoff_retire"
PLAYBOOK_PATH = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "setup", "references", "handoff-retire.md")
ADOPT_ROW = '{"t": "adopt", "ts": "2026-12-05T00:00:00Z"}\n'


class HandoffRetire(unittest.TestCase):
    """The shipped 0.1.19_handoff_retire (guided) through the real migrate.py: each pending condition fires on its own, the not-pending cases stay silent, apply prints the playbook and writes nothing."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.p = os.path.join(self.tmp, "proj")
        os.makedirs(self.p)
        self.env = {**os.environ, "HOME": self.tmp, "USERPROFILE": self.tmp}

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def w(self, rel, text):
        f = os.path.join(self.p, *rel.split("/"))
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def pending(self):
        return HANDOFF_ID in [m["id"] for m in self.mig("list")[1]]

    def files(self):
        return sorted(os.path.relpath(os.path.join(d, f), self.p) for d, _, fs in os.walk(self.p) for f in fs)

    def test_nothing_under_docs_is_not_pending(self):
        self.assertFalse(self.pending())
        self.w("docs/reference/r.md", "# R\n")  # public docs without docs/.agent: no private corpus to migrate
        self.assertFalse(self.pending())

    def test_handoff_present_is_pending_even_when_adopted(self):
        self.w("docs/.agent/HANDOFF.md", "# Handoff\n")
        self.w("docs/.agent/.project-docs", "")
        self.assertTrue(self.pending())
        lines = self.mig("plan", HANDOFF_ID)[1][0]["lines"]
        self.assertTrue(lines[0].startswith("follow skills/setup/references/handoff-retire.md (PM playbook, manager approval per project); the Manager picks one of: a) full now"), lines)
        self.assertEqual(lines[1:], ["corpus size for option a: 1 docs, 1 KB under docs/.agent, HANDOFF 1 KB",  # 11 bytes, rounded up
                                     "docs/.agent/HANDOFF.md: classify its open frontier, then move it to archive/legacy/ once `docs_state.py show` covers that"])

    def test_the_three_options_reach_the_list_for_the_notice(self):
        self.w("docs/.agent/HANDOFF.md", "# Handoff\n")
        entry = next(m for m in self.mig("list")[1] if m["id"] == HANDOFF_ID)
        self.assertEqual([o[:3] for o in entry["options"]], ["a) ", "b) ", "c) "])
        self.assertIn("migration: incremental", entry["options"][1])

    def test_private_corpus_without_marker_is_pending(self):
        self.w("docs/.agent/plan/a.md", "# A\n")
        self.assertTrue(self.pending())
        self.w("docs/.agent/.ledger.jsonl", ADOPT_ROW)  # an old `adopt` row is ignored: only the marker opts in
        self.assertTrue(self.pending())
        self.assertEqual(self.mig("plan", HANDOFF_ID)[1][0]["lines"][1:], ["corpus size for option a: 1 docs, 1 KB under docs/.agent",
                                                                          "docs/.agent/.project-docs: no opt-in marker: `docs_state.py init`"])

    def test_opted_in_without_handoff_is_not_pending(self):
        self.w("docs/.agent/plan/a.md", "# A\n")
        self.w("docs/.agent/.project-docs", "")
        self.assertFalse(self.pending())

    def test_before_0_1_18_it_is_listed_after_it_and_sized_as_the_corpus_after_its_move(self):
        self.w("docs/HANDOFF.md", "# Handoff\n")  # layout (a): no docs/.agent yet; 10 + 4 + 4 bytes in 3 docs
        self.w("docs/plan/a.md", "# A\n")
        self.w("docs/memory/M1.md", "# M\n")
        ids = [m["id"] for m in self.mig("list")[1]]
        self.assertEqual([i for i in ids if i in (DOCS_ID, HANDOFF_ID)], [DOCS_ID, HANDOFF_ID])  # one notice carries both, options included
        lines = self.mig("plan", HANDOFF_ID)[1][0]["lines"]
        self.assertIn("runs after 0.1.18_docs_private (pending): apply that first; the sizes below are the corpus after its move", lines)
        self.assertIn("corpus size for option a: 3 docs, 1 KB under docs/.agent, HANDOFF 1 KB", lines)

    def test_a_hybrid_corpus_is_sized_with_its_public_entries(self):
        self.w("docs/.agent/HANDOFF.md", "# Handoff\n")
        self.w("docs/plan/a.md", "# A\n")  # public, moved in by 0.1.18
        self.w("docs/plan/b.md", "# B\n")
        self.assertIn("corpus size for option a: 3 docs, 1 KB under docs/.agent, HANDOFF 1 KB", self.mig("plan", HANDOFF_ID)[1][0]["lines"])

    def test_apply_prints_the_playbook_and_writes_nothing(self):
        self.w("docs/.agent/HANDOFF.md", "# Handoff\n")
        before = self.files()
        self.assertEqual(self.mig("apply", HANDOFF_ID), (0, {"applied": [], "guided": [{"id": HANDOFF_ID, "playbook": PLAYBOOK_PATH}]}))
        self.assertTrue(os.path.isfile(PLAYBOOK_PATH))
        self.assertEqual(self.files(), before)
        self.assertTrue(self.pending())  # ends only when the PM deletes HANDOFF and the marker exists


DATA_ID = "0.1.19_data_dotfile"
DATA_MIGRATION = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{DATA_ID}.py")
OLD_IGNORE = "data/\n.*drift-state\n.index.json\nhidden-note/.notes-index.json\n.*notes-stop-state\n"  # 0.1.18 as released


class DataDotfile(unittest.TestCase):
    """The shipped 0.1.19_data_dotfile through the real migrate.py on a fixture corpus (a git repo, as 0.1.18 leaves it): the ledger moves beside the state and is tracked, data/ goes when empty, a second apply changes nothing, two ledgers merge by ts or refuse on overlap."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.p = os.path.join(self.tmp, "proj")
        self.priv = os.path.join(self.p, "docs", ".agent")
        ident = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com", "GIT_CONFIG_NOSYSTEM": "1"}
        self.env = {**os.environ, "HOME": self.tmp, "USERPROFILE": self.tmp, **ident}
        self.w("docs/.agent/.gitignore", OLD_IGNORE)
        self.w("docs/.agent/data/ledger.jsonl", ADOPT_ROW)
        self.w("docs/.agent/data/.ledger.lock", "")  # the retired lock: rec left it there
        self.w("docs/.agent/plan/a.md", "# A\n")
        self.git("init", "-q")
        self.git("add", "-A")
        self.git("commit", "-qm", "init")  # the ledger is under data/ in the old ignore list: not committed

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def w(self, rel, text):
        f = os.path.join(self.p, *rel.split("/"))
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def r(self, rel):
        with open(os.path.join(self.p, *rel.split("/")), encoding="utf-8") as fh:
            return fh.read()

    def git(self, *args):
        return subprocess.run(["git", "-C", self.priv, *args], capture_output=True, text=True, env=self.env, check=True).stdout

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def pending(self):
        return DATA_ID in [m["id"] for m in self.mig("list")[1]]

    def tree(self):
        files, dirs = {}, []
        for d, subdirs, names in os.walk(os.path.join(self.p, "docs")):
            subdirs[:] = [s for s in subdirs if s != ".git"]
            dirs += [os.path.relpath(os.path.join(d, s), self.p) for s in subdirs]
            for n in names:
                with open(os.path.join(d, n), "rb") as fh:
                    files[os.path.relpath(os.path.join(d, n), self.p).replace("\\", "/")] = fh.read()
        return files, sorted(dirs)

    def drop_old_state(self):
        for rel in ("ledger.jsonl", ".ledger.lock"):
            os.remove(os.path.join(self.priv, "data", rel))
        os.rmdir(os.path.join(self.priv, "data"))

    def test_listed_before_the_handoff_probe_and_the_plan_names_each_step(self):
        self.w("docs/.agent/HANDOFF.md", "# Handoff\n")
        ids = [m["id"] for m in self.mig("list")[1]]
        self.assertLess(ids.index(DATA_ID), ids.index(HANDOFF_ID))  # the move runs before the handoff probe reads the ledger
        self.assertEqual(self.mig("plan", DATA_ID)[1][0]["lines"], [
            "move docs/.agent/data/ledger.jsonl -> docs/.agent/.ledger.jsonl",
            "remove docs/.agent/data/.ledger.lock (retired; docs/.agent/.ledger.lock is created on demand)",
            "remove docs/.agent/data/ (empty after the moves)",
            "docs/.agent/.gitignore: drop `data/`, add `.ledger.lock`",
            "commit docs/.agent/.ledger.jsonl and docs/.agent/.gitignore in the docs/.agent repo"])

    def test_apply_moves_the_ledger_drops_data_and_the_ledger_is_tracked_the_lock_is_not(self):
        self.w("docs/.agent/.ledger.lock", "")  # machine state
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.r("docs/.agent/.ledger.jsonl"), ADOPT_ROW)
        self.assertFalse(os.path.exists(os.path.join(self.priv, "data")))
        self.assertEqual(self.r("docs/.agent/.gitignore"), DATA_DOTFILE_IGNORE)
        self.assertEqual(self.git("status", "--porcelain"), "")  # ledger + ignore file committed; lock ignored
        self.assertEqual(self.git("ls-files", ".ledger.jsonl", ".ledger.lock"), ".ledger.jsonl\n")
        self.assertEqual(self.git("log", "-1", "--format=%s"), "docs: project ledger moved to .ledger.jsonl (migration 0.1.19_data_dotfile)\n")
        self.assertFalse(self.pending())

    def test_the_commit_takes_only_its_own_paths(self):
        self.w("docs/.agent/plan/b.md", "# B\n")  # unrelated work in progress in the corpus
        self.git("add", "plan/b.md")
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.git("status", "--porcelain"), "A  plan/b.md\n")
        self.assertEqual(self.git("show", "--name-only", "--format=", "HEAD"), ".gitignore\n.ledger.jsonl\n")

    def test_the_repo_ends_clean_when_it_tracked_the_old_ledger_and_lock(self):
        """0.1.18's baseline commit tracks data/ledger.jsonl (its ignore file no longer lists data/): the deletion goes in the migration's commit."""
        self.git("add", "-f", "data")
        self.git("commit", "-qm", "baseline tracks the retired state")
        self.assertEqual(sorted(self.git("ls-files", "data").split()), ["data/.ledger.lock", "data/ledger.jsonl"])
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.git("status", "--porcelain", "--untracked-files=all"), "")
        self.assertEqual(self.git("ls-files", "data").split(), [])
        self.assertEqual(self.git("show", "--no-renames", "--name-status", "--format=", "HEAD").splitlines(),
                         ["M\t.gitignore", "A\t.ledger.jsonl", "D\tdata/.ledger.lock", "D\tdata/ledger.jsonl"])

    def test_the_repo_ends_clean_when_both_ledgers_merge_over_a_tracked_old_one(self):
        self.git("add", "-f", "data")
        self.git("commit", "-qm", "baseline tracks the retired state")
        self.w("docs/.agent/.ledger.jsonl", '{"t": "msg", "key": "k", "ts": "2026-12-06T10:00:00Z"}\n')
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.git("status", "--porcelain", "--untracked-files=all"), "")
        self.assertEqual(self.git("ls-files", "data").split(), [])

    def test_second_apply_changes_nothing(self):
        self.mig("apply", DATA_ID)
        before = self.tree()
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": []}))
        self.assertEqual(self.tree(), before)

    def test_other_files_in_data_stay_and_the_plan_names_them(self):
        self.w("docs/.agent/data/import-2026-12-01.json", "{}")
        self.assertIn("keep docs/.agent/data/: 1 other file(s) (import-2026-12-01.json), tracked from now on: move them out first", self.mig("plan", DATA_ID)[1][0]["lines"])
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(os.listdir(os.path.join(self.priv, "data")), ["import-2026-12-01.json"])
        self.assertEqual(self.r("docs/.agent/.ledger.jsonl"), ADOPT_ROW)

    def test_both_ledgers_disjoint_in_time_are_merged_older_first(self):
        later = '{"t": "msg", "key": "a1b2c3d4.9f3e21aa", "ts": "2026-12-06T10:00:00Z"}\n{"t": "torn'  # written by new hooks while pending; a torn tail kept as is
        self.w("docs/.agent/.ledger.jsonl", later)
        self.assertIn("merge docs/.agent/data/ledger.jsonl into docs/.agent/.ledger.jsonl by ts (disjoint spans), then remove it", self.mig("plan", DATA_ID)[1][0]["lines"])
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.r("docs/.agent/.ledger.jsonl"), ADOPT_ROW + later)
        self.assertFalse(os.path.exists(os.path.join(self.priv, "data")))

    def test_the_dot_ledger_older_goes_first(self):
        earlier = '{"t": "msg", "key": "k", "ts": "2026-12-01T00:00:00+00:00"}'  # no trailing newline: one is added between the files
        self.w("docs/.agent/.ledger.jsonl", earlier)
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.r("docs/.agent/.ledger.jsonl"), earlier + "\n" + ADOPT_ROW)

    def test_both_ledgers_overlapping_in_time_refuse_and_change_nothing(self):
        self.w("docs/.agent/data/ledger.jsonl", ADOPT_ROW + '{"t": "msg", "key": "x", "ts": "2026-12-07T00:00:00Z"}\n')
        self.w("docs/.agent/.ledger.jsonl", '{"t": "msg", "key": "a1b2c3d4.9f3e21aa", "ts": "2026-12-06T00:00:00Z"}\n')
        before = self.tree()
        self.assertIn("overlap", self.mig("plan", DATA_ID)[1][0]["lines"][0])
        rc, out = self.mig("apply", DATA_ID)
        self.assertEqual((rc, out["failed"]), (1, DATA_ID))
        self.assertIn("spans 2026-12-05T00:00:00+00:00..2026-12-07T00:00:00+00:00 and docs/.agent/.ledger.jsonl spans 2026-12-06", out["error"])
        self.assertEqual(self.tree(), before)

    def test_a_stale_ignore_file_alone_is_pending_and_gets_fixed(self):
        self.drop_old_state()
        self.assertTrue(self.pending())
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertEqual(self.r("docs/.agent/.gitignore"), DATA_DOTFILE_IGNORE)
        self.assertFalse(self.pending())

    def test_a_retired_lock_alone_is_pending_and_removed_with_data(self):
        os.remove(os.path.join(self.priv, "data", "ledger.jsonl"))
        self.assertTrue(self.pending())
        self.assertEqual(self.mig("apply", DATA_ID), (0, {"applied": [DATA_ID]}))
        self.assertFalse(os.path.exists(os.path.join(self.priv, "data")))
        self.assertFalse(self.pending())

    def test_a_corpus_as_0_1_18_writes_it_now_is_not_pending(self):
        self.drop_old_state()
        self.w("docs/.agent/.gitignore", FRESH_IGNORE)
        self.assertFalse(self.pending())

    def test_failed_verify_restores_the_ledger_the_data_dir_and_the_ignore_file(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("data_dotfile_migration", DATA_MIGRATION)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        m._verify = lambda root, ledger: "forced"
        before = self.tree()
        with self.assertRaisesRegex(RuntimeError, "ledger move restored: verify failed: forced"):
            m.apply(self.p)
        self.assertEqual(self.tree(), before)


HOOK_ID = "0.1.19_hook_log_ignore"
HOOK_MIGRATION = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{HOOK_ID}.py")
HOOK_ROW = '{"time": "2026-12-06T10:00:00Z", "session": "a1b2c3d4", "event": "PostToolUse", "tool": "Edit", "file": "plan/a.md", "outcome": "doc"}\n'
HOOK_SUBJECT = "docs: notes hook log ignored and untracked (migration 0.1.19_hook_log_ignore)\n"


class HookLogIgnore(unittest.TestCase):
    """The shipped 0.1.19_hook_log_ignore through the real migrate.py on a fixture corpus as P5 leaves it (a git repo whose snapshots committed both logs, the ignore file without `.hook-log*`): the line is added, both logs leave the index and stay on disk with their newest rows, the commit takes only those paths, staged work refuses, a failed verify restores, a second apply changes nothing."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.p = os.path.join(self.tmp, "proj")
        self.priv = os.path.join(self.p, "docs", ".agent")
        ident = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com", "GIT_CONFIG_NOSYSTEM": "1"}
        self.env = {**os.environ, "HOME": self.tmp, "USERPROFILE": self.tmp, **ident}
        self.w("docs/.agent/.project-docs", "")  # layout on: the corpus migration is offered
        self.w("docs/.agent/.gitignore", DATA_DOTFILE_IGNORE)  # what 0.1.19 leaves: no .hook-log* yet
        self.w("docs/.agent/.ledger.jsonl", ADOPT_ROW)  # opted in (marker above): 0.1.19_handoff_retire stays quiet
        self.w("docs/.agent/plan/a.md", "# A\n")
        self.w("docs/.agent/.hook-log", HOOK_ROW)
        self.w("docs/.agent/.hook-log.1", HOOK_ROW)
        self.git("init", "-q")
        self.git("add", "-A")
        self.git("commit", "-qm", "init")  # the snapshots committed both logs

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def w(self, rel, text):
        f = os.path.join(self.p, *rel.split("/"))
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def r(self, rel):
        with open(os.path.join(self.p, *rel.split("/")), encoding="utf-8") as fh:
            return fh.read()

    def git(self, *args):
        return subprocess.run(["git", "-C", self.priv, *args], capture_output=True, text=True, env=self.env, check=True).stdout

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def pending(self):
        return HOOK_ID in [m["id"] for m in self.mig("list")[1]]

    def tree(self):
        files = {}
        for d, subdirs, names in os.walk(os.path.join(self.p, "docs")):
            subdirs[:] = [s for s in subdirs if s != ".git"]
            for n in names:
                with open(os.path.join(d, n), "rb") as fh:
                    files[os.path.relpath(os.path.join(d, n), self.p).replace("\\", "/")] = fh.read()
        return files

    def test_listed_and_plan_names_each_step_writes_nothing(self):
        self.assertTrue(self.pending())
        index, tree = self.git("ls-files"), self.tree()
        self.assertEqual(self.mig("plan", HOOK_ID)[1][0]["lines"], [
            "docs/.agent/.gitignore: add `.hook-log*`",
            "untrack docs/.agent/.hook-log, docs/.agent/.hook-log.1 (tracked; the files stay on disk)",
            "commit the changes in the docs/.agent repo"])
        self.assertEqual((self.git("ls-files"), self.tree()), (index, tree))

    def test_apply_adds_the_line_untracks_both_logs_and_keeps_them_on_disk(self):
        self.w("docs/.agent/.hook-log", HOOK_ROW * 2)  # rows written since the last snapshot
        self.assertEqual(self.mig("apply", HOOK_ID), (0, {"applied": [HOOK_ID]}))
        self.assertEqual(self.r("docs/.agent/.gitignore"), FRESH_IGNORE)
        self.assertEqual(self.r("docs/.agent/.hook-log"), HOOK_ROW * 2)
        self.assertEqual(self.r("docs/.agent/.hook-log.1"), HOOK_ROW)
        self.assertEqual(self.git("ls-files"), ".gitignore\n.ledger.jsonl\n.project-docs\nplan/a.md\n")  # the layout marker is tracked too
        self.assertEqual(self.git("status", "--porcelain"), "")  # both logs are ignored now
        self.assertEqual(self.git("log", "-1", "--format=%s"), HOOK_SUBJECT)
        self.assertEqual(self.git("show", "--no-renames", "--name-status", "--format=", "HEAD"), "M\t.gitignore\nD\t.hook-log\nD\t.hook-log.1\n")
        self.assertFalse(self.pending())

    def test_second_apply_changes_nothing(self):
        self.mig("apply", HOOK_ID)
        before = (self.tree(), self.git("ls-files"), self.git("log", "--format=%H"))
        self.assertEqual(self.mig("apply", HOOK_ID), (0, {"applied": []}))
        self.assertEqual((self.tree(), self.git("ls-files"), self.git("log", "--format=%H")), before)

    def test_staged_work_of_another_writer_refuses_and_changes_nothing(self):
        self.w("docs/.agent/plan/b.md", "# B\n")
        self.git("add", "plan/b.md")
        before = (self.tree(), self.git("ls-files", "-s"), self.git("status", "--porcelain"))
        self.assertIn("refuse", self.mig("plan", HOOK_ID)[1][0]["lines"][0])
        rc, out = self.mig("apply", HOOK_ID)
        self.assertEqual((rc, out["failed"]), (1, HOOK_ID))
        self.assertIn("staged changes", out["error"])
        self.assertEqual((self.tree(), self.git("ls-files", "-s"), self.git("status", "--porcelain")), before)

    def test_a_failed_verify_restores_the_ignore_file_and_the_index(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("hook_log_ignore_migration", HOOK_MIGRATION)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        m._verify = lambda docs, tracked: "forced"
        before = (self.tree(), self.git("ls-files", "-s"))
        with self.assertRaisesRegex(RuntimeError, "restored: verify failed: forced"):
            m.apply(self.p)
        self.assertEqual((self.tree(), self.git("ls-files", "-s")), before)
        self.assertEqual(self.git("status", "--porcelain"), "")

    def test_the_line_present_with_the_log_still_tracked_is_pending_and_only_untracked(self):
        self.w("docs/.agent/.gitignore", FRESH_IGNORE)  # docs_state.py init ran after P5; the snapshots kept tracking the log
        self.assertTrue(self.pending())
        self.assertEqual(self.mig("plan", HOOK_ID)[1][0]["lines"], [
            "untrack docs/.agent/.hook-log, docs/.agent/.hook-log.1 (tracked; the files stay on disk)",
            "commit the changes in the docs/.agent repo"])
        self.assertEqual(self.mig("apply", HOOK_ID), (0, {"applied": [HOOK_ID]}))
        self.assertEqual(self.git("ls-files"), ".gitignore\n.ledger.jsonl\n.project-docs\nplan/a.md\n")  # the layout marker is tracked too
        self.assertEqual(self.r("docs/.agent/.hook-log"), HOOK_ROW)
        self.assertFalse(self.pending())

    def test_already_ignored_and_untracked_is_not_pending(self):
        self.w("docs/.agent/.gitignore", FRESH_IGNORE)
        self.git("rm", "-q", "--cached", "--", ".hook-log", ".hook-log.1")
        self.git("commit", "-qm", "untrack")
        self.assertFalse(self.pending())

    def test_no_repo_gets_the_line_and_keeps_the_log(self):
        os.rename(os.path.join(self.priv, ".git"), os.path.join(self.tmp, "git-away"))  # git's read-only objects resist rmtree on Windows
        self.assertEqual(self.mig("plan", HOOK_ID)[1][0]["lines"], ["docs/.agent/.gitignore: add `.hook-log*`"])
        self.assertEqual(self.mig("apply", HOOK_ID), (0, {"applied": [HOOK_ID]}))
        self.assertEqual(self.r("docs/.agent/.gitignore"), FRESH_IGNORE)
        self.assertEqual(self.r("docs/.agent/.hook-log"), HOOK_ROW)

    def test_no_ignore_file_and_no_tracked_log_is_not_pending(self):
        os.remove(os.path.join(self.priv, ".gitignore"))
        self.git("rm", "-q", "--cached", "--", ".hook-log", ".hook-log.1")
        self.git("commit", "-qm", "untrack")
        self.assertFalse(self.pending())


RULES_ID = "0.1.19_rules_dir"
PLUGIN = os.path.dirname(os.path.dirname(TOOL))
SETUP = _setup_module()
CORE = ["decision-gate", "execution", "git", "personal-memory", "roles", "worker"]
NEW_CORE = ["pm/decision-gate", "pm/execution", "pm/git", "pm/personal-memory", "pm/roles", "shared/decision-gate", "shared/execution", "shared/git", "shared/project-rules", "shared/role-rules", "shared/roles", "worker/worker"]
MODULE_PATHS = {"language": "shared/language", "reply-shape": "pm/reply-shape", "source-tags": "shared/source-tags", "writing": "shared/writing", "line-breaks": "shared/line-breaks", "commits": "shared/commits", "efficiency": "shared/efficiency", "code-search-auto": "shared/code-search-auto", "web-research": "shared/web-research"}
BLOCK_ALL = "<!-- agent-pm-kit:begin -->\n" + "".join(f"@~/.agent-pm-kit/rules/{n}.md\n" for n in sorted(CORE)) + "<!-- agent-pm-kit:end -->\n"


class RulesDir(unittest.TestCase):
    """The shipped 0.1.19_rules_dir through the real migrate.py on a temp HOME: the retired CLAUDE.md block -> a rules/agent-pm-kit link (junction on Windows); text outside the markers kept;
    a conflict or a failure changes nothing."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.home = os.path.join(self.tmp, "home")
        self.proj = os.path.join(self.tmp, "proj")
        self.cfg = os.path.join(self.home, ".claude")
        self.state_rules = os.path.join(self.home, ".agent-pm-kit", "rules")
        for d in (self.cfg, self.proj, self.state_rules):
            os.makedirs(d)
        for n in CORE:  # core rule names from the retired flat layout
            with open(os.path.join(self.state_rules, f"{n}.md"), "w", encoding="utf-8") as f:
                f.write(f"# old {n}\n")
        self.env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        self.env.update(HOME=self.home, USERPROFILE=self.home)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.proj], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def put(self, data, cfg=None):
        with open(os.path.join(cfg or self.cfg, "CLAUDE.md"), "wb") as f:
            f.write(data)

    def raw(self, cfg=None):
        with open(os.path.join(cfg or self.cfg, "CLAUDE.md"), "rb") as f:
            return f.read()

    def link(self, cfg=None):
        return os.path.join(cfg or self.cfg, "rules", "agent-pm-kit")

    def tree(self):
        out = {}
        for d, dirs, files in os.walk(self.home):
            rel = os.path.relpath(d, self.home)
            if rel.startswith(os.path.join(".agent-pm-kit", "backup")):
                continue
            for n in dirs + files:
                p = os.path.join(d, n)
                if SETUP.is_link(p):
                    out[os.path.join(rel, n)] = os.readlink(p)
                elif os.path.isfile(p):
                    with open(p, "rb") as f:
                        out[os.path.join(rel, n)] = f.read()
                else:
                    out[os.path.join(rel, n)] = "dir"
        return out

    def test_plan_shows_the_block_and_the_link_and_writes_nothing(self):
        self.put(b"# Mine\n\nkeep\n\n" + BLOCK_ALL.encode())
        before = self.tree()
        self.assertIn(RULES_ID, [m["id"] for m in self.mig("list")[1]])
        rc, plans = self.mig("plan", RULES_ID)
        text = "\n".join(plans[0]["lines"])
        self.assertEqual(rc, 0)
        self.assertIn(BLOCK_ALL.rstrip(), text)
        self.assertIn(f"{self.link()} -> {self.state_rules}", text)
        self.assertNotIn("refused", text)
        self.assertEqual(self.tree(), before)

    def test_apply_removes_only_the_block_keeps_bom_and_crlf_and_links_every_rule(self):
        mine = "﻿# Mine\r\n\r\nkeep\r\n".encode()
        self.put(mine + b"\r\n" + BLOCK_ALL.replace("\n", "\r\n").encode())  # setup appended the block after one blank line
        self.assertEqual(self.mig("apply", RULES_ID), (0, {"applied": [RULES_ID]}))
        self.assertEqual(self.raw(), mine)
        if os.name == "nt":
            self.assertTrue(SETUP.is_link(self.link()) and not os.path.islink(self.link()))  # junction, not a symlink
        self.assertEqual(sorted(os.listdir(self.link())), sorted(os.listdir(self.state_rules)))
        with open(os.path.join(self.link(), "git.md"), "rb") as a, open(os.path.join(self.state_rules, "git.md"), "rb") as b:
            self.assertEqual(a.read(), b.read())
        pending = [m["id"] for m in self.mig("list")[1]]
        self.assertNotIn(RULES_ID, pending)
        self.assertIn("0.1.25_rules_split", pending)
        self.assertEqual(self.mig("apply", RULES_ID), (0, {"applied": []}))

    def test_block_mid_file_text_on_both_sides_kept(self):
        self.put(b"A\n\n<!-- agent-pm-kit:begin -->\n@~/.agent-pm-kit/rules/git.md\n<!-- agent-pm-kit:end -->\nB\n")
        self.assertEqual(self.mig("apply", RULES_ID)[0], 0)
        self.assertEqual(self.raw(), b"A\n\nB\n")

    def test_subset_block_links_every_rule_and_the_plan_names_the_added_ones(self):
        # per-rule selection is retired: a block listing fewer rules gets the whole set, shown in the plan before the yes
        self.put(b"<!-- agent-pm-kit:begin -->\n@~/.agent-pm-kit/rules/worker.md\n@~/.agent-pm-kit/rules/git.md\n@~/.agent-pm-kit/rules/old-dropped.md\n<!-- agent-pm-kit:end -->\n")
        text = "\n".join(self.mig("plan", RULES_ID)[1][0]["lines"])
        added = sorted(n[:-3] for n in os.listdir(self.state_rules) if n not in ("git.md", "worker.md"))
        self.assertIn("per-rule selection is retired, so the link also loads: " + ", ".join(added), text)
        self.assertEqual(self.mig("apply", RULES_ID)[0], 0)
        self.assertEqual(sorted(os.listdir(self.link())), sorted(os.listdir(self.state_rules)))
        self.assertEqual(self.raw(), b"")

    def test_empty_state_copy_refuses_and_changes_nothing(self):
        self.put(BLOCK_ALL.encode())
        for n in os.listdir(self.state_rules):
            os.remove(os.path.join(self.state_rules, n))
        before = self.tree()
        self.assertIn("refused until fixed: " + self.state_rules + " holds no rule file", "\n".join(self.mig("plan", RULES_ID)[1][0]["lines"]))
        rc, out = self.mig("apply", RULES_ID)
        self.assertEqual((rc, out["applied"]), (1, []))
        self.assertIn("holds no rule file", out["error"])
        self.assertEqual(self.tree(), before)

    def test_hard_linked_mirror_keeps_one_file_and_gets_its_own_link(self):
        mirror = os.path.join(self.home, ".claude-mirror")
        os.makedirs(mirror)
        open(os.path.join(mirror, ".claude.json"), "w").close()
        self.put(b"# Shared\n\n" + BLOCK_ALL.encode())
        os.link(os.path.join(self.cfg, "CLAUDE.md"), os.path.join(mirror, "CLAUDE.md"))
        self.assertEqual(self.mig("apply", RULES_ID)[0], 0)
        self.assertTrue(os.path.samefile(os.path.join(self.cfg, "CLAUDE.md"), os.path.join(mirror, "CLAUDE.md")))
        self.assertEqual(self.raw(mirror), b"# Shared\n")
        for c in (self.cfg, mirror):
            self.assertTrue(os.path.isfile(os.path.join(self.link(c), "roles.md")), c)

    def test_real_dir_at_the_link_path_refuses_and_changes_nothing(self):
        self.put(BLOCK_ALL.encode())
        os.makedirs(self.link())
        with open(os.path.join(self.link(), "mine.md"), "w") as f:
            f.write("# my own\n")
        before = self.tree()
        self.assertIn("refused until fixed", "\n".join(self.mig("plan", RULES_ID)[1][0]["lines"]))
        rc, out = self.mig("apply", RULES_ID)
        self.assertEqual((rc, out["applied"]), (1, []))
        self.assertIn("real", out["error"])
        self.assertEqual(self.tree(), before)

    def test_link_failure_puts_claude_md_back(self):
        self.put(b"# Mine\n\n" + BLOCK_ALL.encode())
        before = self.raw()
        with open(os.path.join(self.cfg, "rules"), "w") as f:  # a file where the rules dir goes: the link cannot be made
            f.write("x")
        rc, out = self.mig("apply", RULES_ID)
        self.assertEqual(rc, 1)
        self.assertIn("put back", out["error"])
        self.assertEqual(self.raw(), before)
        self.assertIn(RULES_ID, [m["id"] for m in self.mig("list")[1]])

    def test_unterminated_block_is_pending_and_refused(self):
        self.put(b"# Mine\n<!-- agent-pm-kit:begin -->\n@~/.agent-pm-kit/rules/git.md\n")
        before = self.raw()
        self.assertIn(RULES_ID, [m["id"] for m in self.mig("list")[1]])
        rc, out = self.mig("apply", RULES_ID)
        self.assertEqual(rc, 1)
        self.assertIn("without", out["error"])
        self.assertEqual(self.raw(), before)

    def test_no_block_is_not_pending(self):
        self.put(b"# Mine\n")
        self.assertNotIn(RULES_ID, [m["id"] for m in self.mig("list")[1]])


MODS_ID = "0.1.19_rules_modules"
ALL_MODS = ["language", "reply-shape", "source-tags", "writing", "line-breaks", "commits", "efficiency", "code-search-auto", "web-research"]  # rules/modules.json, manifest order, a group's default member only (literal: the expectation, not a read of the code under test)
OLD_SET = CORE + ["reporting", "writing"]  # the rule files of 0.1.18 and earlier


class RulesModules(unittest.TestCase):
    """The shipped 0.1.19_rules_modules through the real migrate.py on a temp HOME: a pre-module setup.json -> its module set (import all, skip none, merge by picked file),
    <state>/rules = core + the set; rules_sha kept; a failure changes nothing."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.home = os.path.join(self.tmp, "home")
        self.proj = os.path.join(self.tmp, "proj")
        self.state = os.path.join(self.home, ".agent-pm-kit")
        self.rules = os.path.join(self.state, "rules")
        for d in (os.path.join(self.home, ".claude"), self.proj, self.rules):
            os.makedirs(d)
        for n in OLD_SET:  # what an older setup copied there
            with open(os.path.join(self.rules, f"{n}.md"), "w", encoding="utf-8") as f:
                f.write(f"# old {n}\n")
        self.env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        self.env.update(HOME=self.home, USERPROFILE=self.home)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.proj], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def record(self, rec=None):
        p = os.path.join(self.state, "setup.json")
        if rec is not None:
            with open(p, "w", encoding="utf-8") as f:
                json.dump(rec, f)
        with open(p, encoding="utf-8") as f:
            return json.load(f)

    def tree(self):
        out = {}
        for d, _, files in os.walk(self.home):
            if os.path.relpath(d, self.home).startswith(os.path.join(".agent-pm-kit", "backup")):
                continue
            for n in files:
                with open(os.path.join(d, n), "rb") as f:
                    out[os.path.relpath(os.path.join(d, n), self.home)] = f.read()
        return out

    def files(self):
        return sorted(os.path.splitext(os.path.relpath(os.path.join(root, n), self.rules))[0].replace(os.sep, "/") for root, _, files in os.walk(self.rules) for n in files if n.endswith(".md"))

    def test_import_gets_every_module_plan_first_writes_nothing(self):
        self.record({"version": "0.1.11", "rules_sha": "x" * 64, "choice": "import", "rules": OLD_SET, "t3": True})
        before = self.tree()
        self.assertIn(MODS_ID, [m["id"] for m in self.mig("list")[1]])
        text = "\n".join(self.mig("plan", MODS_ID)[1][0]["lines"])
        self.assertIn(f"choice import (rules {OLD_SET}) -> choice import, modules [{', '.join(ALL_MODS)}]", text)
        self.assertIn("reporting.md", text)
        self.assertIn("backed up first", text)
        self.assertEqual(self.tree(), before)
        self.assertEqual(self.mig("apply", MODS_ID), (0, {"applied": [MODS_ID]}))
        rec = self.record()
        installed = NEW_CORE + [MODULE_PATHS[n] for n in ALL_MODS]
        self.assertEqual(rec, {"version": "0.1.11", "rules_sha": "x" * 64, "choice": "import", "rules": installed, "modules": ALL_MODS, "t3": True})
        self.assertEqual(self.files(), sorted(installed))
        self.assertNotIn("code-search-builtin", rec["modules"])  # a group never gets two members
        with open(os.path.join(self.rules, "shared", "commits.md"), "rb") as a, open(os.path.join(PLUGIN, "rules", "modules", "commits.md"), "rb") as b:
            self.assertEqual(a.read(), b.read())
        pending = [m["id"] for m in self.mig("list")[1]]
        self.assertNotIn(MODS_ID, pending)
        self.assertIn(SPLIT_ID, pending)
        self.assertEqual(self.mig("apply", MODS_ID), (0, {"applied": []}))
        # the backup holds the retired file; setup compare no longer refuses
        backups = [os.path.join(self.state, "backup", d) for d in os.listdir(os.path.join(self.state, "backup"))]
        saved = {n for d in backups for n in os.listdir(d)}
        self.assertTrue(any(n.endswith("-reporting.md") for n in saved), saved)
        r = subprocess.run([sys.executable, "-I", os.path.join(PLUGIN, "tools", "setup.py"), "compare"], capture_output=True, text=True, env=self.env)
        self.assertEqual(r.returncode, 1)
        self.assertIn("migration 0.1.25_rules_split", r.stderr)

    def test_merge_maps_picked_files_to_modules_and_installs_the_whole_core(self):
        self.record({"version": "0.1.18", "rules_sha": "y" * 64, "choice": "merge", "rules": ["worker", "git", "reporting"]})
        text = "\n".join(self.mig("plan", MODS_ID)[1][0]["lines"])
        self.assertIn("core rules install whole: also loads " + ", ".join(NEW_CORE), text)
        self.assertEqual(self.mig("apply", MODS_ID)[0], 0)
        rec = self.record()
        mods = ["language", "reply-shape", "source-tags", "commits"]
        installed = NEW_CORE + [MODULE_PATHS[n] for n in mods]
        self.assertEqual((rec["choice"], rec["modules"], rec["rules"], rec["rules_sha"]), ("import", mods, installed, "y" * 64))
        self.assertEqual(self.files(), sorted(installed))

    def test_skip_gets_no_module_and_stays_skip(self):
        self.record({"version": "0.1.18", "rules_sha": "z" * 64, "choice": "skip", "rules": "declined"})
        self.assertEqual(self.mig("apply", MODS_ID)[0], 0)
        rec = self.record()
        self.assertEqual((rec["choice"], rec["modules"], rec["rules"]), ("skip", [], "declined"))
        self.assertEqual(self.files(), sorted(NEW_CORE))

    def test_no_setup_or_a_module_record_is_not_pending(self):
        self.assertNotIn(MODS_ID, [m["id"] for m in self.mig("list")[1]])
        self.record({"choice": "import", "rules": CORE, "modules": []})
        self.assertNotIn(MODS_ID, [m["id"] for m in self.mig("list")[1]])
        self.record({"t3": True})  # other steps ran, no rules choice yet
        self.assertNotIn(MODS_ID, [m["id"] for m in self.mig("list")[1]])

    def test_unknown_choice_is_refused_and_changes_nothing(self):
        self.record({"choice": "partial", "rules": CORE})
        before = self.tree()
        self.assertIn("refused until fixed", "\n".join(self.mig("plan", MODS_ID)[1][0]["lines"]))
        rc, out = self.mig("apply", MODS_ID)
        self.assertEqual((rc, out["applied"]), (1, []))
        self.assertIn("'partial'", out["error"])
        self.assertEqual(self.tree(), before)

    def test_write_failure_puts_every_file_back(self):
        self.record({"version": "0.1.18", "rules_sha": "x" * 64, "choice": "import", "rules": OLD_SET})
        before = self.tree()
        import importlib.util
        spec = importlib.util.spec_from_file_location("mods_mig", os.path.join(PLUGIN, "migrations", MODS_ID + ".py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        real = m._setup

        def failing():  # setup.py's own write-failure hook: the write of language.md raises after earlier files went
            S = real()
            S.FAIL_WRITE.add(S.canon(os.path.join(self.rules, MODULE_PATHS["language"] + ".md")))
            return S
        m._setup = failing
        saved = {k: os.environ.get(k) for k in ("HOME", "USERPROFILE")}
        os.environ.update(HOME=self.home, USERPROFILE=self.home)
        try:
            with self.assertRaisesRegex(RuntimeError, "selftest write failure.*put back"):
                m.apply(self.home)
        finally:
            for k, v in saved.items():
                os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        self.assertEqual(self.tree(), before)
        self.assertIn(MODS_ID, [x["id"] for x in self.mig("list")[1]])


SPLIT_ID = "0.1.25_rules_split"
SPLIT_REPEAT = "**Load skill `agent-pm-kit:design-principles` before a non-trivial decision** (design, architecture, process, optimisation, replacing or extending a mechanism, first change in unfamiliar code): the full rule behind each line. Answer before deciding and again before reporting done:"
SPLIT_OVERLAP = "- Read before answering. A question about a design, a plan or an earlier decision (\"didn't we decide...?\") is answered from the plan and decision records, read in this turn and cited; never from memory of the session."


class RulesSplit(unittest.TestCase):
    """0.1.25_rules_split: flat rule copies, Claude links and imported platform files -> audience directories; failures restore the old install."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def fixture(self, name, choice="import", platforms=(), linked=False, keep=None, store=True):
        base = os.path.join(self.tmp, name)
        home = os.path.join(base, "home")
        state = os.path.join(home, ".agent-pm-kit")
        rules = os.path.join(state, "rules")
        claude = os.path.join(home, ".claude")
        mirror = os.path.join(home, ".claude-work")
        codex = os.path.join(home, ".codex")
        gemini = os.path.join(home, ".gemini")
        os.makedirs(rules)
        os.makedirs(claude)
        os.makedirs(mirror)
        mods = ["language"] if choice == "import" else []
        old = CORE + mods
        keep = list(keep or [])
        for item in old:
            body = f"# old {item}\n"
            if item == "decision-gate" and item in keep:
                body = SPLIT_REPEAT + "\n" + SPLIT_OVERLAP + "\n# user's whole kept file\n"
            elif item == "worker" and item in keep:
                body = "# user's whole worker file\n"
            elif item == "personal-memory" and item in keep:
                body = "# user's kept personal-memory file\n"
            elif item == "language" and item in keep:
                body = "# user's kept module file\n"
            with open(os.path.join(rules, item + ".md"), "w", encoding="utf-8", newline="") as f:
                f.write(body)
        with open(os.path.join(rules, "local.md"), "w", encoding="utf-8", newline="") as f:
            f.write("# user's added flat file\n")
        if store:
            os.makedirs(os.path.join(state, "personal", "entries"), exist_ok=True)
            os.makedirs(os.path.join(state, "personal", "index"), exist_ok=True)
            with open(os.path.join(state, "personal", "index", "INDEX.md"), "w", encoding="utf-8") as f:
                f.write("# Personal memory\n")
        imported = {p: {"choice": "import", "rules": old, "rules_sha": "old", "files": {}} for p in platforms}
        rec = {"version": "0.1.24", "rules_sha": "old", "choice": choice, "rules": old if choice == "import" else "declined",
               "modules": mods, "offered": ALL_MODS, "installed": old, "keep": keep, "platforms": imported}
        with open(os.path.join(state, "setup.json"), "w", encoding="utf-8") as f:
            json.dump(rec, f)
        if linked:
            with open(os.path.join(state, "config-links.json"), "w", encoding="utf-8") as f:
                json.dump({"primary": claude, "mirrors": [mirror]}, f)
        if "codex" in platforms:
            os.makedirs(codex)
        if "antigravity" in platforms:
            os.makedirs(gemini)
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "CODEX_HOME")}
        env.update(HOME=home, USERPROFILE=home, CLAUDE_CONFIG_DIR=claude, CODEX_HOME=codex)
        if linked:
            with mock.patch.dict(os.environ, env):
                S = _setup_module()
                for cfg in (claude, mirror):
                    os.makedirs(os.path.join(cfg, "rules"), exist_ok=True)
                    S.make_dir_link(rules, S.rules_link(cfg))
        return {"home": home, "state": state, "rules": rules, "claude": claude, "mirror": mirror, "codex": codex, "gemini": gemini, "env": env, "old": old}

    def tree(self, home):
        out = {}
        for root, dirs, files in os.walk(home):
            dirs[:] = [d for d in dirs if not os.path.relpath(os.path.join(root, d), home).startswith(os.path.join(".agent-pm-kit", "backup"))]
            for name in files:
                path = os.path.join(root, name)
                with open(path, "rb") as f:
                    out[os.path.relpath(path, home)] = f.read()
        return out

    def migration(self):
        path = os.path.join(PLUGIN, "migrations", SPLIT_ID + ".py")
        spec = importlib.util.spec_from_file_location("split_migration_under_test", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def links(self, S, fixture):
        configs = [fixture["claude"], fixture["mirror"], *([fixture["extra"]] if fixture.get("extra") else [])]
        return {(kind, cfg): S.link_target(S.rules_link(cfg, kind)) for kind in ("rules", "personal") for cfg in configs}

    def test_all_platform_plan_is_read_only_and_apply_moves_kept_and_added_files(self):
        f = self.fixture("all", platforms=("codex", "antigravity"), linked=True, keep=("decision-gate", "personal-memory", "worker", "language"))
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            before, links = self.tree(f["home"]), self.links(S, f)
            run = subprocess.run([sys.executable, "-I", TOOL, "plan", SPLIT_ID, "--scope", "global"], capture_output=True, text=True, env=f["env"])
            self.assertEqual(run.returncode, 0, run.stderr)
            row = next(x for x in json.loads(run.stdout) if x["id"] == SPLIT_ID)
            text = "\n".join(row["lines"])
            self.assertIn("shared/decision-gate.md", text)
            self.assertIn("pm/decision-gate.md line 5:", text)
            self.assertIn(repr(SPLIT_OVERLAP), text)
            self.assertIn("local.md ->", text)
            self.assertIn("Codex: rewrite", text)
            self.assertIn("Antigravity: rewrite", text)
            self.assertEqual(self.tree(f["home"]), before)
            self.assertEqual(self.links(S, f), links)
            migration = self.migration()
            migration.apply(f["home"])
            record = S.setup_record()
            self.assertFalse(S.pre_split(record))
            self.assertEqual(set(record["keep"]), {"shared/decision-gate", "pm/personal-memory", "worker/worker", "shared/language"})
            self.assertEqual(S.read_bytes(os.path.join(f["rules"], "shared", "decision-gate.md")), (SPLIT_REPEAT + "\n" + SPLIT_OVERLAP + "\n# user's whole kept file\n").encode())
            self.assertEqual(S.read_bytes(os.path.join(f["rules"], "worker", "worker.md")), b"# user's whole worker file\n")
            self.assertEqual(S.read_bytes(os.path.join(f["rules"], "pm", "personal-memory.md")), b"# user's kept personal-memory file\n")
            self.assertEqual(S.read_bytes(os.path.join(f["rules"], "shared", "language.md")), b"# user's kept module file\n")
            self.assertEqual(S.read_bytes(os.path.join(f["rules"], "shared", "local.md")), b"# user's added flat file\n")
            self.assertTrue(os.path.isfile(os.path.join(f["rules"], "pm", "personal-memory.md")))
            shared = os.path.join(f["rules"], "shared")
            self.assertEqual(self.links(S, f)[("rules", f["claude"])], S._key(shared))
            self.assertEqual(self.links(S, f)[("rules", f["mirror"])], S._key(shared))
            self.assertTrue(os.path.isfile(os.path.join(f["codex"], "AGENTS.override.md")))
            agy = os.path.join(f["gemini"], "config", "rules", "agent-pm-kit-decision-gate.md")
            self.assertIn(os.path.join(shared, "decision-gate.md").replace(os.sep, "/"), S.read_text(agy))
            self.assertTrue(all("/" in n for n in record["platforms"]["codex"]["rules"]))
            self.assertTrue(all("/" in n for n in record["platforms"]["antigravity"]["rules"]))
            after = self.tree(f["home"])
            migration.apply(f["home"])
            self.assertEqual(self.tree(f["home"]), after)
            self.assertEqual(migration.plan(f["home"]), [])

    def test_plan_names_nested_files_and_edited_unkept_copies(self):
        f = self.fixture("nested", platforms=("codex", "antigravity"), linked=True)
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            source = os.path.join(f["rules"], "custom", "nested", "local.md")
            S.write_bytes(source, b"# Nested user rules\n")
            migration = self.migration()
            plan = "\n".join(migration.plan(f["home"]))
            self.assertIn(f"{source} -> ", plan)
            self.assertIn(f"{os.path.join(f['rules'], 'git.md')}: differs from the shipped text, kept in the backup only", plan)
            migration.apply(f["home"])
            self.assertFalse(os.path.exists(source))
            target = os.path.join(f["rules"], "shared", "custom", "nested", "local.md")
            self.assertEqual(S.read_bytes(target), b"# Nested user rules\n")

    def test_pending_notice_explains_updates_and_nudges_wait_after_decline(self):
        notice = self.migration().WHILE_PENDING
        self.assertIn("rule updates and setup nudges wait", notice)
        self.assertIn("after a decline", notice)
        self.assertIn("Personal sync regenerates the index", notice)
        self.assertIn("Codex override refresh waits", notice)

    def test_plan_compares_last_shipped_flat_core_and_names_target_rewrite(self):
        f = self.fixture("old-text", keep=("decision-gate",))
        # Flat git.md from 20790f7, installed with Windows checkout line endings.
        old_git = """# Git

- Never skip hooks (`--no-verify`, `--no-gpg-sign`) or bypass a pre-commit gate unless the manager asks; fix the failing check instead.
- Create worktrees one at a time: parallel `git worktree add` races on `.git/config`.
- Remove a worktree once its branch is merged or landed, in the same turn: `git worktree remove` (branch kept), worktrees a tool created per thread or task included; the rest at wrap-up (skill `agent-pm-kit:delegation-orchestrator` §8a).
"""
        with mock.patch.dict(os.environ, f["env"]):
            S, migration = _setup_module(), self.migration()
            source, target = (os.path.join(f["rules"], *p.split("/")) for p in ("git.md", "shared/git.md"))
            current = S.installed_path("shared/decision-gate")
            edited = b"# Interim edit to a generated copy\n"
            S.write_bytes(source, old_git.replace("\n", "\r\n").encode())
            S.write_bytes(target, edited)
            S.write_bytes(current, b"# Keep my current decision-gate text\n")
            plan = migration.plan(f["home"])
            self.assertIn(f"{source}: remove installed flat copy (backed up first)", plan)
            self.assertIn(f"{target}: differs from the shipped text; back up and replace installed copy", plan)
            S.write_bytes(source, S.read_bytes(S.source_file("shared/git")))
            self.assertIn(f"{source}: differs from the shipped text, kept in the backup only", migration.plan(f["home"]))
            migration.apply(f["home"])
            self.assertEqual(S.read_bytes(target), S.read_bytes(S.source_file("shared/git")))
            self.assertEqual(S.read_bytes(current), b"# Keep my current decision-gate text\n")
            backup = os.path.join(f["state"], "backup")
            self.assertIn(edited, self.tree(backup).values())

    def test_plan_refuses_invalid_personal_entries_and_index_over_bound(self):
        f = self.fixture("preflight")
        with mock.patch.dict(os.environ, f["env"]):
            S, migration = _setup_module(), self.migration()
            entry = os.path.join(S.personal_store(), "entries", "broken.md")
            for data, problem in ((b"# Invalid entry\n", "description missing or empty"),
                                  (b"---\nname: broken\ntype: user\ndescription: " + b"x" * 12000 + b"\n---\n\nBody.\n", "personal index limit")):
                with self.subTest(problem=problem):
                    S.write_bytes(entry, data)
                    before = self.tree(f["home"])
                    self.assertIn(problem, "\n".join(migration.plan(f["home"])))
                    with self.assertRaisesRegex(RuntimeError, problem):
                        migration.apply(f["home"])
                    self.assertEqual(self.tree(f["home"]), before)
                    self.assertFalse(os.path.exists(os.path.join(f["state"], "backup")))

    def test_pending_personal_sync_and_import_leave_override_for_the_migration(self):
        f = self.fixture("personal-sync", platforms=("codex",))
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            override = os.path.join(f["codex"], "AGENTS.override.md")
            old = (S.OVR_HEAD + "\n\n# Flat rules\n").encode()
            S.write_bytes(override, old)
            personal = os.path.join(PLUGIN, "tools", "personal.py")
            import_src = os.path.join(f["home"], "mine.md")
            S.write_bytes(import_src, b"---\nname: mine\ntype: user\ndescription: My preference\n---\n\nBody.\n")
            for args in (("sync",), ("import", import_src, "--type", "user")):
                run = subprocess.run([sys.executable, "-I", personal, *args], env=f["env"], capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                out = json.loads(run.stdout)
                self.assertEqual(out["written"], [S.personal_index()])
                self.assertIn(SPLIT_ID, out["notice"])
                self.assertEqual(S.read_bytes(override), old)
            self.assertTrue(os.path.isfile(out["imported"]))
            self.assertIn("mine [user] -- My preference", S.read_text(S.personal_index()))

    def test_created_personal_store_stays_after_error(self):
        f = self.fixture("new-store-error", platforms=("codex",), linked=True, store=False)
        with mock.patch.dict(os.environ, f["env"]):
            migration = self.migration()
            S = migration._setup()
            before, links = self.tree(f["home"]), self.links(S, f)
            with mock.patch.object(migration, "_setup", return_value=S), mock.patch.object(S, "platform_apply", side_effect=OSError("forced platform error")):
                with self.assertRaisesRegex(RuntimeError, "forced platform error.*put back"):
                    migration.apply(f["home"])
            tree = {p: data for p, data in self.tree(f["home"]).items() if not p.startswith(os.path.join(".agent-pm-kit", "personal") + os.sep)}
            self.assertEqual(tree, before)
            self.assertEqual(self.links(S, f), links)
            self.assertTrue(os.path.isdir(os.path.join(S.personal_store(), ".git")))
            self.assertIn("# Personal memory index", S.read_text(S.personal_index()))

    def test_codex_override_keeps_its_header_if_interrupted_before_writing_a_hardlink(self):
        f = self.fixture("hardlinked-override", platforms=("codex",))
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            path = os.path.join(f["codex"], "AGENTS.override.md")
            mirror = os.path.join(f["codex"], "same-override.md")
            old = (S.OVR_HEAD + "\n\n# Flat rules\n").encode()
            S.write_bytes(path, old)
            os.link(path, mirror)
            real = open

            def stop_after_open(name, mode, *args, **kwargs):
                file = real(name, mode, *args, **kwargs)
                if name == path and ("+" in mode or "w" in mode):
                    file.close()
                    raise KeyboardInterrupt
                return file

            with mock.patch("builtins.open", stop_after_open), self.assertRaises(KeyboardInterrupt):
                S.write_if_changed(path, (S.OVR_HEAD + "\n\n# Split rules\n").encode())
            self.assertEqual(S.read_bytes(path), old)
            self.migration().apply(f["home"])
            self.assertTrue(os.path.samefile(path, mirror))
            self.assertNotEqual(S.read_bytes(path), old)

    def test_sharing_violation_on_delete_fails_once_and_rolls_back(self):
        f = self.fixture("sharing-after-move")
        with mock.patch.dict(os.environ, f["env"]):
            migration = self.migration()
            S = migration._setup()
            source = os.path.join(f["rules"], "local.md")
            before = self.tree(f["home"])
            real = os.remove
            attempts = []

            def deny_first(path, *args, **kwargs):
                if path == source and not attempts:
                    attempts.append(path)
                    error = PermissionError("forced sharing violation")
                    error.winerror = 32
                    raise error
                return real(path, *args, **kwargs)

            with mock.patch.object(migration, "_setup", return_value=S), mock.patch.object(os, "remove", deny_first):
                with self.assertRaisesRegex(RuntimeError, "forced sharing violation.*put back"):
                    migration.apply(f["home"])
            self.assertEqual(attempts, [source])
            self.assertEqual(self.tree(f["home"]), before)

    def test_personal_index_regenerated_before_codex_override(self):
        f = self.fixture("index", platforms=("codex",), linked=True)
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            entry = os.path.join(S.personal_store(), "entries", "keep.md")
            S.write_bytes(entry, b"---\nname: keep\ntype: user\ndescription: Keep this preference\n---\n\nBody.\n")
            self.migration().apply(f["home"])
            index = S.read_text(S.personal_index())
            self.assertIn("read `entries/<slug>.md` beside this index first", index)
            self.assertIn("keep [user] -- Keep this preference\n", index)
            self.assertTrue(S.read_text(os.path.join(f["codex"], "AGENTS.override.md")).endswith(index))

    @unittest.skipUnless(os.name == "nt", "Windows open handles prevent replacement")
    def test_locked_codex_and_antigravity_files_leave_old_install_intact(self):
        import _paths
        for platform in ("codex", "antigravity"):
            with self.subTest(platform=platform):
                f = self.fixture("held-" + platform, platforms=("codex", "antigravity"), linked=True)
                with mock.patch.dict(os.environ, f["env"]), mock.patch.object(_paths, "LOCK_WAIT_S", 0.2):
                    S = _setup_module()
                    if platform == "codex":
                        path = os.path.join(f["codex"], "AGENTS.override.md")
                        S.write_bytes(path, (S.OVR_HEAD + "\n\n# Old rules\n").encode())
                    else:
                        path = S.agy_file("decision-gate")
                        old = S.agy_text("decision-gate").replace(b"/shared/", b"/")
                        S.write_bytes(path, old)
                        rec = S.setup_record()
                        rec["platforms"][platform]["files"][os.path.basename(path)] = S.sha(old)
                        S.write_record(rec)
                    before, links = self.tree(f["home"]), self.links(S, f)
                    migration = self.migration()
                    with open(path, "rb"), self.assertRaisesRegex(RuntimeError, "put back"):
                        migration.apply(f["home"])
                    self.assertEqual(self.tree(f["home"]), before)
                    self.assertEqual(self.links(S, f), links)
                    self.assertTrue(migration.pending(f["home"]))
                    migration.apply(f["home"])
                    self.assertFalse(migration.pending(f["home"]))

    @unittest.skipUnless(os.name == "nt", "Windows open handles prevent replacement")
    def test_blocked_restore_names_file_and_still_restores_rules_links_and_record(self):
        import _paths
        f = self.fixture("held-on-rollback", platforms=("codex", "antigravity"), linked=True)
        with mock.patch.dict(os.environ, f["env"]), mock.patch.object(_paths, "LOCK_WAIT_S", 0.2):
            migration = self.migration()
            S = migration._setup()
            migration._setup = lambda: S
            path = os.path.join(f["codex"], "AGENTS.override.md")
            S.write_bytes(path, (S.OVR_HEAD + "\n\n# Old rules\n").encode())
            before, links = self.tree(f["home"]), self.links(S, f)
            platform_apply = S.platform_apply
            handles = []

            def lock_after_write(platform, *args, **kwargs):
                result = platform_apply(platform, *args, **kwargs)
                if platform == "codex":
                    handles.append(open(path, "rb"))
                    raise OSError("forced rollback with the new override open")
                return result

            try:
                with mock.patch.object(S, "platform_apply", lock_after_write), self.assertRaisesRegex(RuntimeError, r"rollback failed: .*AGENTS\.override\.md"):
                    migration.apply(f["home"])
                self.assertTrue(migration.pending(f["home"]))
                self.assertEqual(self.links(S, f), links)
                partial = self.tree(f["home"])
                partial.pop(os.path.relpath(path, f["home"]))
                before.pop(os.path.relpath(path, f["home"]))
                self.assertEqual(partial, before)
            finally:
                for handle in handles:
                    handle.close()
            migration.apply(f["home"])
            self.assertFalse(migration.pending(f["home"]))

    def test_killed_at_each_write_step_resumes_from_current_files(self):
        child = """
import sys, os
sys.path.insert(0, os.path.dirname(sys.argv[1]))
from test_migrate import RulesSplit
migration = RulesSplit().migration()
setup = migration._setup()
migration._setup = lambda: setup
stage = sys.argv[3]
if stage == 'copy-personal':
    name, match = 'write_if_changed', lambda p, data: p == setup.installed_path('shared/local')
elif stage == 'index':
    name, match = 'write_if_changed', lambda p, data: p == setup.personal_index()
elif stage == 'rules-link':
    name, match = 'make_dir_link', lambda target, link: link == setup.rules_link(setup.config_dir())
elif stage == 'legacy-extra':
    name, match = 'link_rules', lambda dirs, *args: any(d.endswith('.claude-alt') for d in dirs)
elif stage in ('codex', 'antigravity'):
    name, match = 'platform_apply', lambda p, *args: p == stage
else:
    name, match = stage, lambda *args: True
real = getattr(setup, name)
def crash(*args, **kwargs):
    result = real(*args, **kwargs)
    if match(*args):
        os._exit(79)
    return result
setattr(setup, name, crash)
migration.apply(sys.argv[2])
"""
        edit = b"# Edit made while the process was down\n"
        clean = self.interruption_fixture("clean")
        with mock.patch.dict(os.environ, clean["env"]):
            S = _setup_module()
            S.write_bytes(os.path.join(clean["rules"], "local.md"), edit)
            self.migration().apply(clean["home"])
            expected = self.interruption_result(S, clean)

        for stage in ("backup_files", "copy-personal", "write_set", "rules-link", "init_store", "apply", "legacy-extra", "index", "codex", "antigravity", "write_record"):
            with self.subTest(stage=stage):
                f = self.interruption_fixture(stage)
                with mock.patch.dict(os.environ, f["env"]):
                    S, migration = _setup_module(), self.migration()
                    rec = S.setup_record()
                    run = subprocess.run([sys.executable, "-c", child, __file__, f["home"], stage], env=f["env"],
                                         capture_output=True, text=True)
                    self.assertEqual(run.returncode, 79, run.stderr)
                    committed = stage == "write_record"
                    self.assertEqual(migration.pending(f["home"]), not committed)
                    target = S.installed_path("shared/local")
                    S.write_bytes(target if os.path.isfile(target) else os.path.join(f["rules"], "local.md"), edit)
                    expired = time.time() - S.LOCK_STALE_S - 1
                    lock = os.path.join(f["state"], "setup.json.lock")
                    os.utime(lock, (expired, expired))
                    if committed:
                        os.remove(lock)  # completed apply has no remaining work to acquire the lock for
                    else:
                        before, links = self.tree(f["home"]), self.links(S, f)
                        self.assertEqual(S.sync_rules(), {"written": [], "codex": [], "recorded": False})
                        self.assertEqual(self.tree(f["home"]), before)
                        self.assertEqual(S.setup_record(), rec)
                        rerun = migration._setup()
                        real = rerun.platform_apply

                        def fail_on_rerun(*args, **kwargs):
                            real(*args, **kwargs)
                            raise OSError("forced after writing platform files in the rerun")

                        with mock.patch.object(migration, "_setup", return_value=rerun), mock.patch.object(rerun, "platform_apply", fail_on_rerun):
                            with self.assertRaisesRegex(RuntimeError, "forced after writing platform files in the rerun"):
                                migration.apply(f["home"])
                        before.pop(os.path.relpath(lock, f["home"]))
                        self.assertEqual(self.tree(f["home"]), before)
                        self.assertEqual(self.links(S, f), links)
                    migration.apply(f["home"])
                    self.assertFalse(migration.pending(f["home"]))
                    if committed:
                        S.sync_rules()  # an edit after the commit reaches the Codex override through sync, not the migration
                    if stage == "init_store":
                        self.assertTrue(os.path.isdir(os.path.join(S.personal_store(), ".git")))
                    tree, links = self.interruption_result(S, f)
                    self.assertEqual(links, expected[1])
                    self.assertEqual(set(tree), set(expected[0]))
                    for path in tree:
                        self.assertEqual(tree[path], expected[0][path], path)

    def test_kill_during_rollback_loses_no_moved_file(self):
        child = """
import sys, os
sys.path.insert(0, os.path.dirname(sys.argv[1]))
from test_migrate import RulesSplit
migration = RulesSplit().migration()
setup = migration._setup()
migration._setup = lambda: setup
def fail(*args, **kwargs):
    raise OSError('forced rollback')
setup.platform_apply = fail
real = os.remove
def crash(path, *args, **kwargs):
    real(path, *args, **kwargs)
    if str(path) == setup.installed_path('shared/local'):
        os._exit(79)
os.remove = crash
migration.apply(sys.argv[2])
"""
        f = self.interruption_fixture("killed-rollback")
        with mock.patch.dict(os.environ, f["env"]):
            S, migration = _setup_module(), self.migration()
            flat = os.path.join(f["rules"], "local.md")
            text = S.read_bytes(flat)
            self.assertIsNotNone(text)
            run = subprocess.run([sys.executable, "-c", child, __file__, f["home"]], env=f["env"], capture_output=True, text=True)
            self.assertEqual(run.returncode, 79, run.stderr)
            self.assertEqual(S.read_bytes(flat), text)
            expired = time.time() - S.LOCK_STALE_S - 1
            os.utime(os.path.join(f["state"], "setup.json.lock"), (expired, expired))
            migration.apply(f["home"])
            self.assertEqual(S.read_bytes(S.installed_path("shared/local")), text)
            self.assertFalse(migration.pending(f["home"]))

    def test_skip_after_the_split_is_not_pending_while_another_dir_is_linked(self):
        f = self.interruption_fixture("skip-later")
        with mock.patch.dict(os.environ, f["env"]):
            S, migration = _setup_module(), self.migration()
            migration.apply(f["home"])
            S.write_record({**S.setup_record(), "choice": "skip"})
            self.assertFalse(migration.pending(f["home"]))

    def test_plan_names_a_flat_copy_with_other_text_than_its_target(self):
        f = self.interruption_fixture("two-copies")
        with mock.patch.dict(os.environ, f["env"]):
            S, migration = _setup_module(), self.migration()
            S.write_bytes(S.installed_path("shared/local"), b"# Earlier copy\n")
            self.assertTrue(any("local.md exists already and stays; this flat copy has other text, kept in the backup only" in line for line in migration.plan(f["home"])))

    def interruption_fixture(self, name):
        f = self.fixture(name, choice="skip", platforms=("codex", "antigravity"), linked=True, keep=("decision-gate",), store=name != "init_store")
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            S.write_bytes(os.path.join(f["rules"], "role-rules.md"), b"# User rule under a new shipped name\n")
            f["extra"] = os.path.join(f["home"], ".claude-alt")
            S.write_bytes(os.path.join(f["extra"], ".claude.json"), b"{}")
            extra = S.rules_link(f["extra"])
            os.makedirs(os.path.dirname(extra))
            S.make_dir_link(f["rules"], extra)
            instances = os.path.join(f["home"], ".t3", "userdata", "providers", "antigravity")
            missing, existing = (os.path.join(instances, n) for n in ("missing", "existing"))
            os.makedirs(missing)
            manifest = os.path.join(existing, "config", "rules.json")
            manifest_data = json.dumps({"entries": [{"path": S.agy_rules_dir()}]}, separators=(",", ":")).encode()
            S.write_bytes(manifest, manifest_data)
            rec = S.setup_record()
            owned = {S.canon(manifest): {"created": False}}
            rec["platforms"]["antigravity"]["t3"] = owned
            S.write_record(rec)
            f["t3"], f["manifest"], f["manifest_data"], f["missing"] = owned, manifest, manifest_data, os.path.join(missing, "config", "rules.json")
            f["codex_config"] = os.path.join(f["codex"], "config.toml")
            S.write_bytes(f["codex_config"], b'[sandbox_workspace_write]\nwritable_roots = ["leave as recorded"]\n')
            self.assertFalse(any("T3" in line for line in self.migration().plan(f["home"])))
        return f

    def interruption_result(self, S, f):
        self.assertEqual(S.setup_record()["choice"], "import")
        self.assertIn("shared/role-rules", S.setup_record()["keep"])
        self.assertEqual(S.read_bytes(S.installed_path("shared/role-rules")), b"# User rule under a new shipped name\n")
        self.assertEqual(S.setup_record()["platforms"]["antigravity"]["t3"], f["t3"])
        self.assertEqual(S.read_bytes(f["manifest"]), f["manifest_data"])
        self.assertIsNone(S.read_bytes(f["missing"]))
        self.assertEqual(S.read_bytes(f["codex_config"]), b'[sandbox_workspace_write]\nwritable_roots = ["leave as recorded"]\n')
        home = f["home"]
        bases = (home, os.path.realpath(home))  # setup records real paths; a Windows temp dir may come as its 8.3 short name
        spellings = {s.encode() for b in bases for p in (b, os.path.normcase(b), b.replace(os.sep, "/")) for s in (p, json.dumps(p)[1:-1])}
        git_dir = os.path.join(".agent-pm-kit", "personal", ".git") + os.sep
        tree = {path: data for path, data in self.tree(home).items() if not path.startswith(git_dir)}
        record_path = os.path.join(".agent-pm-kit", "setup.json")
        rec = json.loads(tree[record_path])
        files = rec["platforms"]["antigravity"]["files"]
        for name, digest in files.items():
            path = os.path.join(".gemini", "config", "rules", name)
            self.assertEqual(digest, S.sha(tree[path]), path)
        for p, data in tree.items():
            for spelling in sorted(spellings, key=len, reverse=True):  # longest first: macOS real path contains the given one (/private/var, /var)
                data = data.replace(spelling, b"<home>")
            tree[p] = data
        rec = json.loads(tree[record_path])
        for name in files:
            path = os.path.join(".gemini", "config", "rules", name)
            rec["platforms"]["antigravity"]["files"][name] = S.sha(tree[path])
        tree[record_path] = json.dumps(rec, ensure_ascii=False).encode()
        links = {kind + "/" + os.path.relpath(cfg, home): os.path.relpath(target, home) if target else None
                 for (kind, cfg), target in self.links(S, f).items()}
        return tree, links

    def test_platform_flat_record_blocks_sync_even_with_split_installed_names(self):
        f = self.fixture("platform-flat", platforms=("codex",), choice="skip")
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            S.write_record({**S.setup_record(), "installed": S.installed_names([])})
            before = self.tree(f["home"])
            self.assertTrue(self.migration().pending(f["home"]))
            self.assertEqual(S.sync_rules(), {"written": [], "codex": [], "recorded": False})
            self.assertEqual(self.tree(f["home"]), before)

    def test_platform_only_import_preserves_unanswered_claude_setup(self):
        f = self.fixture("codex-only", platforms=("codex",))
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            rec = S.setup_record()
            S.write_record({k: v for k, v in rec.items() if k not in ("choice", "rules")})
            migration = self.migration()
            migration.apply(f["home"])
            self.assertFalse(migration.pending(f["home"]))
            self.assertNotIn("choice", S.setup_record())
            self.assertTrue(os.path.isfile(os.path.join(f["codex"], "AGENTS.override.md")))

    def test_relinks_every_legacy_config_link_and_reports_foreign_links(self):
        f = self.fixture("links", platforms=("codex", "antigravity"), linked=True)
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            extra = os.path.join(f["home"], ".claude-alt")
            foreign = os.path.join(f["home"], ".claude-foreign")
            for cfg in (extra, foreign):
                os.makedirs(cfg)
                with open(os.path.join(cfg, ".claude.json"), "w", encoding="utf-8") as stream:
                    stream.write("{}")
                os.makedirs(os.path.dirname(S.rules_link(cfg)), exist_ok=True)
            intermediary = os.path.join(f["home"], "indirect-rules")
            S.make_dir_link(f["rules"], intermediary)
            S.make_dir_link(intermediary, S.rules_link(extra))
            elsewhere = os.path.join(f["home"], "elsewhere")
            os.makedirs(elsewhere)
            S.make_dir_link(elsewhere, S.rules_link(foreign))
            plan = self.migration().plan(f["home"])
            self.assertIn(S.rules_link(extra), next(line for line in plan if line.startswith("Claude: link ")))
            self.assertIn(f"Claude: leave {S.rules_link(foreign)} untouched (foreign)", plan)
            self.migration().apply(f["home"])
            shared = os.path.join(f["rules"], "shared")
            self.assertEqual(S.link_target(S.rules_link(extra)), S._key(shared))
            self.assertTrue(S.is_link(intermediary))
            self.assertEqual(S.link_target(S.rules_link(foreign)), S._key(elsewhere))

    def test_claude_only_and_no_rules_imported(self):
        f = self.fixture("claude", linked=True, keep=("decision-gate",))
        with mock.patch.dict(os.environ, f["env"]):
            migration = self.migration()
            migration.apply(f["home"])
            S = _setup_module()
            self.assertEqual(self.links(S, f)[("rules", f["claude"])], S._key(os.path.join(f["rules"], "shared")))
            self.assertFalse(os.path.isdir(f["codex"]))
            self.assertFalse(os.path.isdir(f["gemini"]))
        f = self.fixture("skip", choice="skip")
        with mock.patch.dict(os.environ, f["env"]):
            migration = self.migration()
            migration.apply(f["home"])
            S = _setup_module()
            record = S.setup_record()
            self.assertEqual(record["choice"], "skip")
            self.assertEqual(record["rules"], "declined")
            self.assertFalse(S.is_link(S.rules_link(f["claude"])))
            self.assertFalse(migration.pending(f["home"]))

    def test_audience_directory_link_is_refused_before_writes(self):
        f = self.fixture("linked-audience", choice="skip")
        outside = os.path.join(self.tmp, "outside")
        os.makedirs(outside)
        with mock.patch.dict(os.environ, f["env"]):
            S = _setup_module()
            S.make_dir_link(outside, os.path.join(f["rules"], "shared"))
            migration = self.migration()
            before = self.tree(f["home"])
            self.assertIn("not a regular directory", "\n".join(migration.plan(f["home"])))
            with self.assertRaisesRegex(RuntimeError, "not a regular directory"):
                migration.apply(f["home"])
            self.assertEqual(self.tree(f["home"]), before)
            self.assertEqual(os.listdir(outside), [])

    def test_failure_after_each_write_step_restores_files_record_and_links(self):
        for step in ("moves", "record", "claude", "legacy-extra", "codex", "antigravity"):
            with self.subTest(step=step):
                f = self.fixture(step, platforms=("codex", "antigravity"), linked=True, keep=("decision-gate",))
                with mock.patch.dict(os.environ, f["env"]):
                    migration = self.migration()
                    setup = migration._setup()
                    extra = None
                    if step == "legacy-extra":
                        extra = os.path.join(f["home"], ".claude-alt")
                        os.makedirs(extra)
                        with open(os.path.join(extra, ".claude.json"), "w", encoding="utf-8") as stream:
                            stream.write("{}")
                        os.makedirs(os.path.dirname(setup.rules_link(extra)), exist_ok=True)
                        setup.make_dir_link(f["rules"], setup.rules_link(extra))
                        f["extra"] = extra
                    before, links = self.tree(f["home"]), self.links(setup, f)
                    if step == "moves":
                        real = setup.write_set
                        setup.write_set = lambda plan: (real(plan), (_ for _ in ()).throw(OSError("forced after moves")))[0]
                    elif step == "record":
                        real = setup.write_record
                        calls = [0]
                        def write_record(record):
                            result = real(record)
                            calls[0] += 1
                            if calls[0] == 1:
                                raise OSError("forced after record")
                            return result
                        setup.write_record = write_record
                    elif step == "claude":
                        real = setup.apply
                        def apply(*args, **kwargs):
                            result = real(*args, **kwargs)
                            raise OSError("forced after claude")
                        setup.apply = apply
                    elif step == "legacy-extra":
                        real = setup.link_rules
                        def link_rules(dirs, *args, **kwargs):
                            result = real(dirs, *args, **kwargs)
                            if extra in dirs:
                                raise OSError("forced after legacy-extra")
                            return result
                        setup.link_rules = link_rules
                    else:
                        real = setup.platform_apply
                        def platform_apply(platform, *args, **kwargs):
                            result = real(platform, *args, **kwargs)
                            if platform == step:
                                raise OSError(f"forced after {step}")
                            return result
                        setup.platform_apply = platform_apply
                    migration._setup = lambda: setup
                    expected = "forced after legacy-extra" if step == "legacy-extra" else f"forced after {step}"
                    with self.assertRaisesRegex(RuntimeError, expected):
                        migration.apply(f["home"])
                    self.assertEqual(self.tree(f["home"]), before)
                    self.assertEqual(self.links(setup, f), links)


PINS_ID = "0.1.19_routing_pins"


class RoutingPins(unittest.TestCase):
    """The shipped 0.1.19_routing_pins through the real migrate.py on a temp HOME: routing.<class> -> route.pin.<kind>, escalation / sprint dropped, other keys kept."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.home = os.path.join(self.tmp, "home")
        self.proj = os.path.join(self.tmp, "proj")
        self.file = os.path.join(self.home, ".agent-pm-kit", "delegation-orchestrator", "config.json")
        os.makedirs(os.path.dirname(self.file))
        os.makedirs(self.proj)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def store(self, obj):
        with open(self.file, "w", encoding="utf-8", newline="\n") as f:
            f.write(obj if isinstance(obj, str) else json.dumps(obj))

    def raw(self):
        with open(self.file, encoding="utf-8") as f:
            return f.read()

    def mig(self, *args):
        env = {**os.environ, "HOME": self.home, "USERPROFILE": self.home}
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.proj], capture_output=True, text=True, env=env)
        return r.returncode, json.loads(r.stdout)

    def test_converts_classes_drops_escalation_sprint_and_keeps_the_rest(self):
        self.store({"mode.savings_ratio": 1.5, "routing.design": "opus high", "routing.bounded": "haiku max", "routing.unknown": "sonnet low",
                    "routing.research": "opus low", "routing.escalation": "opus low", "routing.sprint": "opus medium", "routing.foo": "x y",
                    "route.pin": {"research": "haiku high"},
                    "_temp": {"routing.mechanical": {"value": "opus low", "until": 4e9}, "routing.test": {"value": "x y", "until": 1},
                              "routing.design": {"value": "opus max", "until": 1}, "mode.sprint_ratio": {"value": 0.4, "until": 4e9}}})
        before = self.raw()
        self.assertIn(PINS_ID, [m["id"] for m in self.mig("list")[1]])
        rc, plans = self.mig("plan", PINS_ID)
        self.assertEqual((rc, plans[0]["pending"]), (0, True))
        self.assertEqual(plans[0]["lines"][1:], [
            "routing.design = 'opus high' -> route.pin.design",
            "routing.bounded = 'haiku max': dropped (same as the shipped route.pin.bounded)",
            "routing.unknown = 'sonnet low' -> route.pin.unknown",
            "routing.research = 'opus low': dropped (route.pin.research = 'haiku high' already set)",
            "routing.escalation = 'opus low': dropped (escalation = the next step of the route.py chain)",
            "routing.sprint = 'opus medium': dropped (Sprint routes by kind like Normal)",
            "routing.foo = 'x y': dropped (no such class or not a 'model effort' string)",
            "temporary routing.mechanical = 'opus low' -> temporary route.pin.mechanical",
            "temporary routing.test = 'x y': dropped (no such class or not a 'model effort' string)",
            "temporary routing.design = 'opus max': dropped (expired)"])
        self.assertEqual(self.raw(), before)  # plan writes nothing
        self.assertEqual(self.mig("apply", PINS_ID), (0, {"applied": [PINS_ID]}))
        self.assertEqual(json.loads(self.raw()), {
            "mode.savings_ratio": 1.5, "route.pin": {"research": "haiku high", "design": "opus high", "unknown": "sonnet low"},
            "_temp": {"mode.sprint_ratio": {"value": 0.4, "until": 4e9}, "route.pin.mechanical": {"value": "opus low", "until": 4e9}}})
        with open(self.file + ".pre-0.1.19", encoding="utf-8") as f:
            self.assertEqual(f.read(), before)  # backup = the original bytes
        self.assertNotIn(PINS_ID, [m["id"] for m in self.mig("list")[1]])

    def test_no_routing_key_or_unparsable_file_is_not_pending_and_never_written(self):
        for text in ('{"route.pin": {"design": "opus high"}}\n', "{not json"):
            self.store(text)
            self.assertNotIn(PINS_ID, [m["id"] for m in self.mig("list")[1]])
            self.assertEqual(self.mig("apply", PINS_ID), (0, {"applied": []}))
            self.assertEqual(self.raw(), text)
            self.assertFalse(os.path.exists(self.file + ".pre-0.1.19"))

    def test_verify_failure_puts_the_original_bytes_back(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("pins_mig", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", PINS_ID + ".py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        P = m._lib()[1]
        self.store({"routing.design": "opus high"})
        before = self.raw()
        real = P.write_json
        P.write_json = lambda path, obj: real(path, {"routing.design": "left"})  # a write that leaves a routing key: verify must catch it
        try:
            with self.assertRaisesRegex(RuntimeError, "put back"):
                m.apply(self.home)
        finally:
            P.write_json = real
        self.assertEqual(self.raw(), before)


def run_class(name, timeout):
    """`test_migrate.py <name> -v` as a child -> (name, rc, output). Past `timeout` s: tree killed, rc 1, the last output line names it and the test it was in."""
    rc, out, err = run_no_pipes([sys.executable, "-u", os.path.abspath(__file__), name, "-v"], timeout, encoding=locale.getpreferredencoding(False))
    text = (out + err).replace("\r\n", "\n")
    if rc is None:
        running = next((ln for ln in reversed(err.splitlines()) if ln.startswith("test")), "no test started")
        return name, 1, f"{text}\n{name}: timeout after {timeout:g} s in: {running}"
    return name, rc, text


class ChildTimeout(unittest.TestCase):
    def test_hung_class_is_killed_and_named(self):
        name, rc, out = run_class("RoutingPins", 0.01)  # shorter than any interpreter start
        self.assertEqual((name, rc), ("RoutingPins", 1))
        self.assertIn("RoutingPins: timeout after 0.01 s in: ", out.splitlines()[-1])


STATE_ID = "0.1.20_state_ledger"


class StateLedger(unittest.TestCase):
    """The shipped 0.1.20_state_ledger: `State:` lines and `! AWAY` markers of live docs -> ledger rows, the lines gone; fences, archive and stray lines as its docstring says."""

    PLAN = "docs/.agent/plan/x.md"
    FILES = {
        "docs/.agent/.project-docs": "",
        "docs/.agent/.ledger.jsonl": '{"t": "adopt", "ts": "2026-01-01T00:00:00.000Z"}\n',
        PLAN: ("---\nkind: plan\n---\n\n# X\n\nState: queued\n\n## S1 First\n\nState: held P0\n\nBody.\n\n- ! AWAY 2026-12-01: kept S2 -- why -- ev\n\n"
               "### S2 Inner\nState: ask which?\nState: queued\nSee ! AWAY 2026-12-02: inline -- w -- e\n\n```\nState: queued\n```\n"),
        "docs/.agent/archive/plan/old.md": "# Old\n\n## S1 Old\n\nState: queued\n",
    }
    setUp, tearDown, mig = NotesStore.setUp, NotesStore.tearDown, NotesStore.mig

    def read(self, rel):
        with open(os.path.join(self.p, *rel.split("/")), encoding="utf-8", newline="") as fh:
            return fh.read()

    def test_plan_lists_rows_and_strays_and_writes_nothing(self):
        before = self.read(self.PLAN)
        rc, out = self.mig("plan", STATE_ID)
        self.assertEqual((rc, out[0]["lines"]), (0, [
            ".agent/plan/x.md:7: `State:` outside an id'd section: no item, line deleted",
            ".agent/plan/x.md:11: state row .agent/plan/x.md#S1 = held P0",
            ".agent/plan/x.md:15: away row .agent/plan/x.md#S1 2026-12-01",
            ".agent/plan/x.md:18: state row .agent/plan/x.md#S2 = ask which?",
            ".agent/plan/x.md:19: `State:` second in section S2: no item, line deleted",
            ".agent/plan/x.md:20: away row .agent/plan/x.md#S2 2026-12-02"]), out)
        self.assertEqual(self.read(self.PLAN), before)

    def test_apply_moves_marks_into_rows_once(self):
        self.assertEqual(self.mig("apply", STATE_ID), (0, {"applied": [STATE_ID]}))
        rows = [json.loads(x) for x in self.read("docs/.agent/.ledger.jsonl").splitlines()][1:]
        self.assertEqual([{k: r.get(k) for k in ("t", "node", "value", "date", "text")} for r in rows], [
            {"t": "state", "node": ".agent/plan/x.md#S1", "value": "held P0", "date": None, "text": None},
            {"t": "away", "node": ".agent/plan/x.md#S1", "value": None, "date": "2026-12-01", "text": "kept S2 -- why -- ev"},
            {"t": "state", "node": ".agent/plan/x.md#S2", "value": "ask which?", "date": None, "text": None},
            {"t": "away", "node": ".agent/plan/x.md#S2", "value": None, "date": "2026-12-02", "text": "inline -- w -- e"}])
        self.assertTrue(all(r["ts"].endswith("Z") and r["session"] is None for r in rows), rows)
        self.assertEqual(self.read(self.PLAN), "---\nkind: plan\n---\n\n# X\n\n## S1 First\n\nBody.\n\n### S2 Inner\nSee\n\n```\nState: queued\n```\n")
        self.assertIn("State: queued", self.read("docs/.agent/archive/plan/old.md"))  # history: untouched
        self.assertEqual(self.mig("plan", STATE_ID), (0, [{"id": STATE_ID, "pending": False, "lines": []}]))  # nothing pending: a rerun is a no-op


OPTIN_ID = "0.1.22_optin_row"
LEDGER_REL = "docs/.agent/.ledger.jsonl"


class OptinRow(unittest.TestCase):
    """The shipped 0.1.22_optin_row through the real migrate.py: a marker with no `optin` row gets one (ts = the first ledger row's ts, the apply time when no row has one); no marker or a row already -> not pending; a rerun is a no-op."""

    FIRST = "2026-12-01T09:00:00.000Z"
    FILES = {
        "docs/.agent/.project-docs": "",
        LEDGER_REL: ('{"t": "msg", "key": "abcd1234.0123abcd", "session": "abcd1234", "ts": "2026-12-01T09:00:00.000Z", "reqs": null}\n'
                     '{"t": "req", "id": "req:1", "ts": "2026-12-02T09:00:00.000Z", "session": "abcd1234", "msg": "abcd1234.0123abcd", "text": "x"}\n'),
    }
    setUp, tearDown, mig = NotesStore.setUp, NotesStore.tearDown, NotesStore.mig

    def rows(self):
        with open(os.path.join(self.p, *LEDGER_REL.split("/")), encoding="utf-8") as fh:
            return [json.loads(x) for x in fh.read().splitlines()]

    def ids(self):
        return [m["id"] for m in self.mig("list")[1]]

    def test_plan_names_the_first_row_ts_and_writes_nothing(self):
        before = self.rows()
        self.assertIn(OPTIN_ID, self.ids())
        self.assertEqual(self.mig("plan", OPTIN_ID), (0, [{"id": OPTIN_ID, "pending": True, "lines": [f"docs/.agent/.ledger.jsonl: `optin` row, ts {self.FIRST}"]}]))
        self.assertEqual(self.rows(), before)

    def test_apply_appends_one_row_with_the_first_ts_and_a_rerun_is_a_no_op(self):
        before = self.rows()
        self.assertEqual(self.mig("apply", OPTIN_ID), (0, {"applied": [OPTIN_ID]}))
        after = before + [{"t": "optin", "ts": self.FIRST, "session": None}]
        self.assertEqual(self.rows(), after)
        self.assertEqual(self.mig("apply", OPTIN_ID), (0, {"applied": []}))
        self.assertEqual(self.rows(), after)
        self.assertNotIn(OPTIN_ID, self.ids())

    def test_no_marker_or_a_row_already_is_not_pending(self):
        before = self.rows()
        marker = os.path.join(self.p, "docs", ".agent", ".project-docs")
        os.remove(marker)
        self.assertNotIn(OPTIN_ID, self.ids())
        rc, out = self.mig("apply", OPTIN_ID)  # 0.1.19_handoff_retire is listed as guided here (docs/.agent without the marker): not applied
        self.assertEqual((rc, out["applied"]), (0, []))
        self.assertEqual(self.rows(), before)
        open(marker, "w", encoding="utf-8").close()
        with open(os.path.join(self.p, *LEDGER_REL.split("/")), "a", encoding="utf-8") as fh:
            fh.write('{"t": "optin", "ts": "2026-12-03T09:00:00.000Z", "session": null}\n')
        self.assertNotIn(OPTIN_ID, self.ids())

    def test_no_timestamped_row_takes_the_apply_time(self):
        from datetime import datetime, timezone
        os.remove(os.path.join(self.p, *LEDGER_REL.split("/")))
        before = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        self.assertEqual(self.mig("apply", OPTIN_ID), (0, {"applied": [OPTIN_ID]}))
        after = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        (row,) = self.rows()
        self.assertEqual(row["t"], "optin")
        self.assertTrue(before <= row["ts"] <= after, row)


FOLD_ID = "0.1.25_fold_decisions"
FOLD_PATH = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", "0.1.25_fold_decisions.py")


class FoldDecisions(unittest.TestCase):
    """The shipped 0.1.25_fold_decisions through the real migrate.py: a decision `req` row (`at` a request + `record`, not folded yet) moves to its message (`msg` row with `records`) and its request closes into the one it decided; a row without `msg` only closes; a folded row and a row with no `record` stay as they are; plan lists each fold + the count; a rerun writes nothing. In process: a failed verify puts the ledger bytes back."""

    TS = "2026-12-01T09:00:00.000Z"
    ROWS = [{"t": "optin", "ts": TS, "session": None},  # else 0.1.22_optin_row is pending too
            {"t": "req", "id": "req:1", "ts": TS, "session": "aaaa1111", "msg": "aaaa1111.00000001", "text": "replan the ledger"},
            {"t": "req", "id": "req:2", "ts": "2026-12-01T10:00:00.000Z", "session": "bbbb2222", "msg": "bbbb2222.00000002", "text": "good, go with B", "at": "req:1", "record": "chose option B"},
            {"t": "req", "id": "req:3", "ts": TS, "session": "cccc3333", "msg": "cccc3333.00000003", "text": "older decision", "at": "req:1", "record": "older"},
            {"t": "close", "node": "req:3", "into": "req:1", "reason": "migrated: decision on req:1", "ts": TS, "session": None},  # already folded
            {"t": "req", "id": "req:4", "ts": TS, "session": "dddd4444", "msg": "dddd4444.00000004", "text": "see req:1", "at": "req:1"},  # a reference, no record: stays open
            {"t": "req", "id": "req:5", "ts": TS, "session": None, "text": "no message key", "at": "req:1", "record": "kept"}]  # no msg: only the close row

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.p = os.path.join(self.tmp, "proj")
        self.env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "CLAUDE_CODE_SESSION_ID")}
        self.env.update(HOME=self.tmp, USERPROFILE=self.tmp, CLAUDE_CONFIG_DIR=os.path.join(self.tmp, "claude"))
        self.w("docs/.agent/.project-docs", "")
        self.w(LEDGER_REL, "".join(json.dumps(r) + "\n" for r in self.ROWS))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def w(self, rel, text):
        f = os.path.join(self.p, *rel.split("/"))
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def rows(self):
        with open(os.path.join(self.p, *LEDGER_REL.split("/")), encoding="utf-8") as fh:
            return [json.loads(x) for x in fh.read().splitlines()]

    def test_plan_lists_each_fold_and_writes_nothing(self):
        before = self.rows()
        rc, out = self.mig("plan", FOLD_ID)
        self.assertEqual(rc, 0)
        (entry,) = out
        self.assertTrue(entry["pending"])
        self.assertEqual(entry["lines"], [
            "docs/.agent/.ledger.jsonl: fold req:2 -> req:1",
            "docs/.agent/.ledger.jsonl: fold req:5 -> req:1",
            "docs/.agent/.ledger.jsonl: 2 decision(s) moved to their message, 2 request(s) folded"])
        self.assertEqual(self.rows(), before)

    def test_apply_moves_decisions_to_their_message_and_a_rerun_writes_nothing(self):
        before = self.rows()
        self.assertEqual(self.mig("apply", FOLD_ID), (0, {"applied": [FOLD_ID]}))
        self.assertEqual(self.rows()[:len(before)], before)
        added = self.rows()[len(before):]
        self.assertEqual(added[0], {"t": "msg", "key": "bbbb2222.00000002", "session": None, "ts": "2026-12-01T10:00:00.000Z", "reqs": ["req:1"], "records": {"req:1": "chose option B"}})
        self.assertEqual([{k: v for k, v in r.items() if k != "ts"} for r in added[1:]], [
            {"t": "close", "node": "req:2", "into": "req:1", "reason": "migrated: decision on req:1", "session": None},
            {"t": "close", "node": "req:5", "into": "req:1", "reason": "migrated: decision on req:1", "session": None}])
        self.assertRegex(added[1]["ts"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
        after = self.rows()
        self.assertEqual(self.mig("apply", FOLD_ID), (0, {"applied": []}))  # folded: not pending, nothing written
        self.assertEqual(self.rows(), after)
        self.assertNotIn(FOLD_ID, [m["id"] for m in self.mig("list")[1]])

    def test_failed_verify_restores_the_ledger(self):
        spec = importlib.util.spec_from_file_location("fold_decisions_0_1_25", FOLD_PATH)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        ledger = os.path.join(self.p, *LEDGER_REL.split("/"))
        with open(ledger, "rb") as fh:
            raw = fh.read()
        real, calls = m.read_ledger, []

        def read(path):  # 1st read: the candidates under the lock; 2nd: the verify, which sees one row short
            calls.append(path)
            rows = real(path)
            return rows[:-1] if len(calls) == 2 else rows

        with mock.patch.object(m, "read_ledger", side_effect=read), self.assertRaisesRegex(RuntimeError, "verify: the ledger does not end with the fold rows"):
            m.apply(self.p)
        with open(ledger, "rb") as fh:
            self.assertEqual(fh.read(), raw)


# A probe that waits on a child which never exits; the child's pid goes to pidfile so the test can kill it (the deadline's exit leaves it behind).
BLOCKED_DRIVER = '''import subprocess, sys
sys.path.insert(0, {tools!r})
import migrate
migrate.LIST_BOUND_S = {bound}
class Blocked:
    ID, VERSION, SCOPE, KIND, SUMMARY, WHILE_PENDING, OPTIONS = "0.9.0_blocked", "0.9.0", "global", "script", "blocks.", "blocks.", ()
    def pending(root):
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(600)"])
        open({pidfile!r}, "w").write(str(child.pid))
        child.wait()
        return False
migrate.load = lambda: [Blocked]
sys.exit(migrate.main(["list"]))
'''
LIST_BOUND_TEST_S = 2  # the driver's bound; the test's own timeout is this x TEST_LOAD_FACTOR, so a missing deadline fails in bounded time


class ListRobust(unittest.TestCase):
    """list ends at its deadline with a stack on stderr when a probe never returns; list with cwd and --project both outside any project exits 0 (0.1.25 no longer imports docs_state)."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "CLAUDE_CODE_SESSION_ID")}
        self.env.update(HOME=self.tmp, USERPROFILE=self.tmp, CLAUDE_CONFIG_DIR=os.path.join(self.tmp, "claude"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_blocked_probe_exits_at_the_deadline_with_a_stack(self):
        driver, pidfile = os.path.join(self.tmp, "driver.py"), os.path.join(self.tmp, "child.pid")
        with open(driver, "w", encoding="utf-8") as fh:
            fh.write(BLOCKED_DRIVER.format(tools=os.path.dirname(TOOL), bound=LIST_BOUND_TEST_S, pidfile=pidfile))
        try:
            rc, out, err = run_no_pipes([sys.executable, "-I", driver], LIST_BOUND_TEST_S * TEST_LOAD_FACTOR, cwd=self.tmp, env=self.env)  # rc None: the deadline did not fire
            self.assertEqual(rc, 1, err)
            self.assertEqual(out, "")
            self.assertIn("most recent call first", err)
            self.assertIn("in pending", err)
        finally:  # the deadline's exit leaves the child running: kill it here, by pid (no Popen to hand kill_tree)
            if os.path.exists(pidfile):
                with open(pidfile, encoding="utf-8") as fh:
                    pid = int(fh.read())
                if os.name == "nt":
                    subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=CLASS_TIMEOUT_S)
                else:
                    os.kill(pid, signal.SIGKILL)

    def test_list_outside_any_project_exits_zero(self):
        with tempfile.TemporaryDirectory() as cwd, tempfile.TemporaryDirectory() as proj:
            rc, out, err = run_no_pipes([sys.executable, "-I", TOOL, "list", "--project", proj], CLASS_TIMEOUT_S, cwd=cwd, env=self.env)
        self.assertEqual(rc, 0, err)
        self.assertIsInstance(json.loads(out), list)


class CostUsdOnly(unittest.TestCase):
    """migrations/0.1.23_cost_usd_only.py on a temp root (never the live ~/.agent-pm-kit): pending, plan, apply, rerun, unparseable, restore on a failed verify."""
    PATH = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", "0.1.23_cost_usd_only.py")
    OLD = {"v": 1, "sources": [{"name": "fixture"}], "rows": [{"model": "claude-opus-5-5"}],
           "cost": {"basis": "old", "anchor": {"model": "claude-opus-5-5", "pct5h": 1.0},
                    "table": [{"model": "claude-opus-5-5", "effort": "high", "cost_p50_usd": 0.5, "pct5h": 2.2}, {"model": "claude-haiku-5-5", "effort": "low", "cost_p50_usd": 0.05}]}}

    def setUp(self):
        spec = importlib.util.spec_from_file_location("cost_usd_only_0_1_23", self.PATH)
        self.m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.m)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = tmp.name
        self.path = self.m._path(self.root)
        os.makedirs(os.path.dirname(self.path))

    def write(self, raw):
        with open(self.path, "wb") as f:
            f.write(raw)

    def read(self):
        with open(self.path, "rb") as f:
            return f.read()

    def write_old(self):
        self.write(json.dumps(self.OLD, indent=2).encode("utf-8"))

    def test_pending_only_for_old_keys(self):
        self.assertFalse(self.m.pending(self.root))  # absent
        self.write(b"{not json")
        self.assertFalse(self.m.pending(self.root))  # unparseable: not pending, never rewritten
        self.write_old()
        self.assertTrue(self.m.pending(self.root))
        self.m.apply(self.root)
        self.assertFalse(self.m.pending(self.root))

    def test_plan_names_each_change(self):
        self.write_old()
        self.assertEqual(self.m.plan(self.root), [f"backup -> {self.path}.pre-0.1.23", "cost.anchor: dropped", "cost.table: pct5h dropped on 1 row(s)", "cost.basis: $-only text"])
        self.m.apply(self.root)
        self.assertEqual(self.m.plan(self.root), [])

    def test_apply_drops_anchor_and_pct5h_keeps_the_rest(self):
        self.write_old()
        raw = self.read()
        self.m.apply(self.root)
        doc = json.loads(self.read())
        self.assertEqual(doc["cost"], {"basis": self.m.BASIS, "table": [{"model": "claude-opus-5-5", "effort": "high", "cost_p50_usd": 0.5}, {"model": "claude-haiku-5-5", "effort": "low", "cost_p50_usd": 0.05}]})
        self.assertEqual({k: v for k, v in doc.items() if k != "cost"}, {k: v for k, v in self.OLD.items() if k != "cost"})
        with open(self.path + ".pre-0.1.23", "rb") as f:
            self.assertEqual(f.read(), raw)  # the undo copy is the original bytes

    def test_rerun_is_a_noop(self):
        self.write_old()
        self.m.apply(self.root)
        once = self.read()
        self.m.apply(self.root)
        self.assertEqual(self.read(), once)

    def test_unparseable_file_is_left_alone(self):
        self.write(b"{not json")
        self.m.apply(self.root)
        self.assertEqual(self.read(), b"{not json")
        self.assertFalse(os.path.exists(self.path + ".pre-0.1.23"))

    def test_failed_verify_restores_the_original_bytes(self):
        self.write_old()
        raw = self.read()
        with mock.patch.object(self.m, "_verify", return_value=["forced"]), self.assertRaises(RuntimeError):
            self.m.apply(self.root)
        self.assertEqual(self.read(), raw)


class TestMigration0125RoutingKeys(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.root = os.path.realpath(self.tmp.name)
        self.path = os.path.join(self.root, ".agent-pm-kit", "delegation-orchestrator", "config.json")
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        self.m = importlib.util.module_from_spec(spec := importlib.util.spec_from_file_location("routing_keys_0_1_25", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", "0.1.25_routing_keys.py")))
        spec.loader.exec_module(self.m)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, doc):
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(doc, f)

    def read(self):
        with open(self.path, encoding="utf-8") as f:
            return json.load(f)

    def test_host_forbids_temp_pin_trial_and_drops_modes(self):
        future = 4_000_000_000
        self.write({
            "mode.savings_ratio": 1.4,
            "route.pin": {"bounded": "haiku max"},
            "route.forbid": {
                "antigravity-unknown": {"harness": "antigravity", "kind": "unknown"},
                "antigravity-gemini-4-carbon": {"model": "gemini-4-carbon", "harness": "antigravity"},
                "no-neon": {"model": "gemini-4-neon", "harness": "antigravity"},
            },
            "route.trial.off": {"fable": "off", "gemini-3.8-flash": "off"},
            "route.trial.ladder": "mechanical / bounded",
            "route.trial.min_n": 7,
            "route.offer": "gpt-6-luna",
            "route.separate": {"opus": "burn"},
            "_temp": {
                "route.pin.bounded": {"value": "opus low", "until": future},
                "mode.sprint_ratio": {"value": 0.6, "until": future},
            },
        })
        self.assertTrue(self.m.pending(self.root))
        lines = self.m.plan(self.root)
        joined = "\n".join(lines)
        self.assertIn("route.pin", joined)
        self.assertIn("route.trust.gemini-4-neon = 'off'", joined)
        self.assertIn("route.trust.fable = 'off'", joined)
        self.assertIn("-> route.ladder", joined)
        self.assertIn("-> route.climb_n", joined)
        self.assertIn("mode.savings_ratio = 1.4: dropped", joined)
        self.assertIn("temporary mode.sprint_ratio = 0.6: dropped", joined)
        self.m.apply(self.root)
        self.assertFalse(self.m.pending(self.root))
        self.assertTrue(os.path.exists(self.path + ".pre-0.1.25"))
        got = self.read()
        self.assertNotIn("mode.savings_ratio", got)
        self.assertEqual(got["route.trust"], {"gemini-4-neon": "off", "fable": "off"})
        self.assertEqual(got["route.ladder"], "mechanical / bounded")
        self.assertEqual(got["route.climb_n"], 7)
        self.assertNotIn("_temp", got)  # its only entries were route.pin.bounded (dropped) and mode.sprint_ratio (dropped)
        for old in ("route.pin", "route.forbid", "route.trial.off", "route.trial.ladder", "route.trial.min_n", "route.offer", "route.separate"):
            self.assertNotIn(old, got)
        # rerun is a noop
        self.m.apply(self.root)
        self.assertEqual(self.read(), got)

    def test_mode_keys_permanent_and_temporary_dropped_and_printed_rest_kept(self):
        future = 4_000_000_000
        self.write({
            "mode.savings_ratio": 1.4,
            "route.bar": 0.7,
            "route.room_min": 0.8,
            "_temp": {"mode.sprint_ratio": {"value": 0.6, "until": future}},
        })
        joined = "\n".join(self.m.plan(self.root))
        self.assertIn("mode.savings_ratio = 1.4: dropped", joined)
        self.assertIn("temporary mode.sprint_ratio = 0.6: dropped", joined)
        self.m.apply(self.root)
        self.assertEqual(self.read(), {"route.bar": 0.7, "route.room_min": 0.8})  # nothing else changed

    def test_v1_3_forbid_on_another_harness_is_dropped_not_a_model_off(self):
        # opus lives on claude-code: a ban on codex is no model-wide off; a ban on its own harness still is
        self.write({"route.forbid": {"opus-codex": {"model": "opus", "harness": "codex"}}})
        lines = "\n".join(self.m.plan(self.root))
        self.assertIn("route.forbid.opus-codex", lines)
        self.assertIn("dropped (harness 'codex'", lines)
        self.m.apply(self.root)
        self.assertNotIn("route.trust", self.read())
        self.write({"route.forbid": {"opus-cc": {"model": "opus", "harness": "claude-code"}}})
        self.m.apply(self.root)
        self.assertEqual(self.read()["route.trust"], {"opus": "off"})

    def test_v1_4_temporary_forbid_and_whole_key_trial_off_convert_with_their_end_time(self):
        future = 4_000_000_000
        self.write({"_temp": {
            "route.forbid.no-neon": {"value": {"model": "gemini-4-neon", "harness": "antigravity"}, "until": future},
            "route.trial.off": {"value": {"fable": "off"}, "until": future},
        }})
        lines = "\n".join(self.m.plan(self.root))
        self.assertIn("temporary route.trust.gemini-4-neon = 'off' until 4000000000", lines)
        self.assertIn("temporary route.trust.fable = 'off' until 4000000000", lines)
        self.m.apply(self.root)
        got = self.read()
        self.assertEqual(got["_temp"], {
            "route.trust.gemini-4-neon": {"value": "off", "until": future},
            "route.trust.fable": {"value": "off", "until": future},
        })
        self.assertFalse(self.m.pending(self.root))

    def test_v1_6_trial_ladder_with_plan_is_dropped_and_printed(self):
        self.write({"route.trial.ladder": "mechanical / bounded plan"})
        lines = "\n".join(self.m.plan(self.root))
        self.assertIn("route.trial.ladder = 'mechanical / bounded plan': dropped", lines)
        self.m.apply(self.root)
        self.assertNotIn("route.ladder", self.read())

    def test_v1_6_trial_ladder_with_design_is_dropped_and_printed(self):  # A1: route_pick accepts design on a rung; the migration still drops it
        self.write({"route.trial.ladder": "mechanical / design bounded"})
        lines = "\n".join(self.m.plan(self.root))
        self.assertIn("route.trial.ladder = 'mechanical / design bounded': dropped", lines)
        self.m.apply(self.root)
        self.assertNotIn("route.ladder", self.read())

    def test_v1_6_second_apply_keeps_the_first_backup(self):
        self.write({"route.pin": {"bounded": "haiku max"}})
        self.m.apply(self.root)
        with open(self.path + ".pre-0.1.25", encoding="utf-8") as f:
            first = f.read()
        self.write({"route.offer": "gpt-6-luna"})  # retired keys back: a second conversion
        self.m.apply(self.root)
        with open(self.path + ".pre-0.1.25", encoding="utf-8") as f:
            self.assertEqual(f.read(), first)


class FastProbes(unittest.TestCase):
    def test_req_citations_in_process_and_personal_memory_short_circuit(self):
        root = tempfile.mkdtemp(prefix="mig-fast-probes-")
        self.addCleanup(shutil.rmtree, root, True)
        docs = os.path.join(root, "docs", ".agent")
        os.makedirs(docs, exist_ok=True)
        with open(os.path.join(docs, ".ledger.jsonl"), "w", encoding="utf-8") as f:
            f.write(json.dumps({"t": "req", "id": "req:1", "text": "open bare"}) + "\n")
            f.write(json.dumps({"t": "req", "id": "req:2", "text": "closed by record"}) + "\n")
        with open(os.path.join(docs, "note.md"), "w", encoding="utf-8") as f:
            f.write("See req:1 and (req:2).\n")
        import importlib.util
        def load_mig(name):
            spec = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(__file__), "..", "migrations", f"{name}.py"))
            m = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(m)
            return m
        m22 = load_mig("0.1.22_req_citations")
        with mock.patch("subprocess.run", side_effect=AssertionError("must not spawn subprocess")):
            self.assertTrue(m22.pending(root))
            self.assertEqual(m22.plan(root), ["docs/.agent/.ledger.jsonl: close req:1 -- migrated: cited as req:1 in .agent/note.md"])
        # a commit row: landing closes a request too, only the graph (git) knows
        with open(os.path.join(docs, ".ledger.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps({"t": "commit", "node": "req:1", "sha": "0" * 40}) + "\n")
        with mock.patch.object(m22, "_open_requests", return_value=set()) as graph:
            self.assertFalse(m22.pending(root))
            graph.assert_called_once()
        m33 = load_mig("0.1.33_req_record_retire")
        with mock.patch("subprocess.run", side_effect=AssertionError("must not spawn subprocess")):
            self.assertTrue(m33.pending(root))
            self.assertEqual(m33.plan(root), ["docs/.agent/.ledger.jsonl: close req:2 -- migrated: cited as (req:2) in .agent/note.md"])
        with open(os.path.join(docs, ".ledger.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps({"t": "commit", "node": "req:2", "sha": "0" * 40}) + "\n")
        with mock.patch.object(m33, "_open_requests", return_value=set()) as graph:
            self.assertFalse(m33.pending(root))
            graph.assert_called_once()
        m20 = load_mig("0.1.20_personal_memory")
        p = m20._personal()
        mem = os.path.join(root, ".claude", "projects", "p1", "memory")
        os.makedirs(mem, exist_ok=True)
        with open(os.path.join(mem, "a.md"), "w", encoding="utf-8") as f:
            f.write("---\nname: a\ndescription: test\ntype: feedback\n---\nbody\n")
        with mock.patch.object(p, "project_cwd", side_effect=AssertionError("must not scan transcripts")):
            self.assertTrue(p.has_pending_migration(root))


def run_classes_in_parallel(jobs):
    """Each TestCase class in its own interpreter, `jobs` at a time: every test builds its own temp HOME and project, and spends its time waiting on migrate.py / git subprocesses, so classes overlap their waits. -> exit code."""
    from concurrent.futures import ThreadPoolExecutor
    names = [n for n, c in sorted(globals().items()) if isinstance(c, type) and issubclass(c, unittest.TestCase)]
    with ThreadPoolExecutor(max_workers=jobs) as ex:
        results = list(ex.map(lambda name: run_class(name, CLASS_TIMEOUT_S), names))
    for name, rc, out in results:
        print(f"{'ok  ' if rc == 0 else 'FAIL'} {name}: {out.strip().splitlines()[-1] if out.strip() else 'no output'}")
        if rc:
            print(out)
    return int(any(rc for _, rc, _ in results))


REPLY_LANGUAGE_ID = "0.1.28_reply_language"


class ReplyLanguageMigration(unittest.TestCase):
    """The shipped 0.1.28_reply_language through the real migrate.py on a temp HOME: <home>/.claude/settings.json's plugin option copied into options.json once; an existing key and CLAUDE_CONFIG_DIR are never read."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.home = os.path.join(self.tmp, "home")
        self.proj = os.path.join(self.tmp, "proj")
        self.opts = os.path.join(self.home, ".agent-pm-kit", "options.json")
        self.settings = os.path.join(self.home, ".claude", "settings.json")
        os.makedirs(os.path.dirname(self.settings))
        os.makedirs(os.path.dirname(self.opts))
        os.makedirs(self.proj)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def settings_at(self, path, tag):
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"pluginConfigs": {"agent-pm-kit@marketplace": {"options": {"reply_language": tag}}}}, f)

    def mig(self, *args, env_extra=None):
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}  # the runner's account dir never leaks in
        env.update({"HOME": self.home, "USERPROFILE": self.home, **(env_extra or {})})
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.proj], capture_output=True, text=True, env=env)
        return r.returncode, json.loads(r.stdout)

    def test_copies_the_claude_option_once(self):
        self.settings_at(self.settings, "zh-TW")
        self.assertIn(REPLY_LANGUAGE_ID, [m["id"] for m in self.mig("list")[1]])
        self.assertEqual(self.mig("apply", REPLY_LANGUAGE_ID), (0, {"applied": [REPLY_LANGUAGE_ID]}))
        with open(self.opts, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["reply_language"], "zh-TW")
        self.assertEqual(self.mig("list")[1], [])

    def test_existing_key_is_kept(self):
        self.settings_at(self.settings, "zh-TW")
        with open(self.opts, "w", encoding="utf-8") as f:
            json.dump({"reply_language": "en"}, f)
        self.assertEqual(self.mig("list")[1], [])
        self.assertEqual(self.mig("apply", REPLY_LANGUAGE_ID), (0, {"applied": []}))
        with open(self.opts, encoding="utf-8") as f:
            self.assertEqual(json.load(f), {"reply_language": "en"})

    def test_only_the_default_config_dir_is_read(self):
        acct = os.path.join(self.tmp, "acct")
        os.makedirs(acct)
        self.settings_at(os.path.join(acct, "settings.json"), "zh-TW")
        extra = {"CLAUDE_CONFIG_DIR": acct}
        self.assertEqual(self.mig("list", env_extra=extra)[1], [])
        self.assertEqual(self.mig("apply", REPLY_LANGUAGE_ID, env_extra=extra), (0, {"applied": []}))
        self.assertFalse(os.path.exists(self.opts))


CODEX_MEMORY_ID = "0.1.31_codex_memory_global"


class CodexMemoryGlobalMigration(unittest.TestCase):
    """The shipped 0.1.31_codex_memory_global on a temp HOME whose setup.json records the old project-layer writes: the project file setup wrote goes, a changed one stays, the old rule text is rewritten, the trust entry stays."""

    OLD_RULE = ("---\ntrigger: always_on\n---\n\n"
                "Do not store facts about this project in Knowledge Items: they live in docs/.agent of this project, where every platform's agent reads them.\n").encode()

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.home = os.path.join(self.tmp, "home")
        self.proj = os.path.join(self.tmp, "proj")
        os.makedirs(os.path.join(self.home, ".agent-pm-kit"))
        os.makedirs(self.proj)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, path, data):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)

    def sha(self, data):
        import hashlib
        return hashlib.sha256(data).hexdigest()

    def mig(self, *args):
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        env.update({"HOME": self.home, "USERPROFILE": self.home})
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--scope", "global", "--project", self.proj], capture_output=True, text=True, env=env)
        return r.returncode, json.loads(r.stdout)

    def record(self, **platforms):
        self.write(os.path.join(self.home, ".agent-pm-kit", "setup.json"), json.dumps({"platforms": platforms}).encode())

    def test_old_records_retired_once(self):
        keys = b"[features]\nmemories = false\n"
        pf, kept = os.path.join(self.proj, ".codex", "config.toml"), os.path.join(self.tmp, "other", ".codex", "config.toml")
        rule = os.path.join(self.proj, ".agents", "rules", "agent-pm-kit-memory.md")
        trust = os.path.join(self.home, ".codex", "config.toml")
        self.write(pf, keys)
        self.write(kept, keys)
        self.write(rule, self.OLD_RULE)
        self.write(trust, b"[projects.'x']\ntrust_level = \"trusted\"\n")
        self.record(**{"memory-codex": {pf: {"was": None, "now": self.sha(keys)}, kept: {"was": None, "now": self.sha(b"other")}},
                       "memory-codex-trust": {trust: {"was": "", "now": self.sha(b"x")}},
                       "memory-antigravity": {rule: {"was": None, "now": self.sha(self.OLD_RULE)}}})
        self.assertIn(CODEX_MEMORY_ID, [m["id"] for m in self.mig("list")[1]])
        self.assertEqual(self.mig("apply", CODEX_MEMORY_ID), (0, {"applied": [CODEX_MEMORY_ID]}))
        self.assertFalse(os.path.exists(pf))
        self.assertFalse(os.path.exists(os.path.dirname(pf)))
        self.assertTrue(os.path.exists(kept))  # changed since setup wrote it
        self.assertTrue(os.path.exists(trust))
        with open(rule, "rb") as f:
            text = f.read()
        self.assertIn(b"memory_write", text)
        with open(os.path.join(self.home, ".agent-pm-kit", "setup.json"), encoding="utf-8") as f:
            platforms = json.load(f)["platforms"]
        self.assertEqual(sorted(platforms), ["memory-antigravity"])
        self.assertEqual(self.mig("list")[1], [])


T3_ENTRY_ID = "0.1.36_t3_rules_entry"


class T3RulesEntryMigration(unittest.TestCase):
    """The shipped 0.1.36_t3_rules_entry on a temp HOME: only the entry setup recorded leaves an instance's config/rules.json."""

    def setUp(self):
        self.home = os.path.realpath(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.home, ignore_errors=True)
        self.env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        self.env.update(HOME=self.home, USERPROFILE=self.home)
        self.ours = {"path": os.path.join(self.home, ".gemini", "config", "rules").replace(os.sep, "/")}
        self.sj = os.path.join(self.home, ".agent-pm-kit", "setup.json")

    def put(self, path, data):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data if isinstance(data, bytes) else json.dumps(data).encode())

    def read(self, path):
        with open(path, "rb") as f:
            return f.read()

    def manifest(self, inst, data):
        path = os.path.join(self.home, ".t3", "userdata", "providers", "antigravity", inst, "config", "rules.json")
        if data is not None:
            self.put(path, data)
        return path

    def record(self, t3):
        self.put(self.sj, {"t3": True, "platforms": {"antigravity": {"choice": "skip", "t3": t3}, "codex": {"choice": "skip"}}})

    def mig(self, *args, rc=0):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--scope", "global", "--project", self.home], capture_output=True, text=True, env=self.env)
        self.assertEqual(r.returncode, rc, r.stdout + r.stderr)
        return json.loads(r.stdout)

    def listed(self):
        return T3_ENTRY_ID in [m["id"] for m in self.mig("list")]

    def test_only_the_recorded_entry_goes(self):
        mine = {"path": "D:/mine"}
        noted = {**self.ours, "note": "the user's"}
        made = self.manifest("made", {"entries": [self.ours]})
        shared = self.manifest("shared", {"entries": [mine, self.ours, noted], "other": 1})
        emptied = self.manifest("emptied", {"entries": [self.ours]})  # the user's file: stays, though empty
        added = self.manifest("added", {"entries": [self.ours, mine]})  # setup's file, the user added to it
        absent = self.manifest("absent", None)
        hand = self.manifest("hand", {"entries": [self.ours]})  # no record: the user wrote it
        before = {p: self.read(p) for p in (made, shared, emptied, added, hand)}
        self.record({made: {"created": True}, shared: {"created": False}, emptied: {"created": False}, added: {"created": True}, absent: {"created": True}})
        self.assertTrue(self.listed())
        lines = self.mig("plan", T3_ENTRY_ID)[0]["lines"]
        self.assertEqual(len(lines), 5, lines)
        self.assertEqual({p: self.read(p) for p in before}, before)
        self.assertEqual(self.mig("apply", T3_ENTRY_ID), {"applied": [T3_ENTRY_ID]})
        self.assertFalse(os.path.exists(made))
        self.assertFalse(os.path.exists(absent))
        self.assertEqual(json.loads(self.read(shared)), {"entries": [mine, noted], "other": 1})
        self.assertEqual(json.loads(self.read(emptied)), {"entries": []})
        self.assertEqual(json.loads(self.read(added)), {"entries": [mine]})
        self.assertEqual(self.read(hand), before[hand])
        self.assertEqual(json.loads(self.read(self.sj)), {"t3": True, "platforms": {"antigravity": {"choice": "skip"}, "codex": {"choice": "skip"}}})
        # backup first: restore brings back the bytes of every changed file
        root = os.path.join(self.home, ".agent-pm-kit", "backup")
        backups = os.listdir(root)
        self.assertEqual(len(backups), 1)
        after = {p: self.read(p) for p in (shared, emptied, added, hand, self.sj)}
        self.assertFalse(self.listed())
        self.assertEqual(self.mig("apply", T3_ENTRY_ID), {"applied": []})
        self.assertEqual({p: self.read(p) for p in after}, after)
        self.assertEqual(os.listdir(root), backups)
        subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(TOOL), "setup.py"), "restore", os.path.join(root, backups[0])], env=self.env, check=True, capture_output=True)
        self.assertEqual({p: self.read(p) for p in before}, before)

    def test_unparseable_file_blocks_with_nothing_changed(self):
        good, bad = self.manifest("good", {"entries": [self.ours]}), self.manifest("bad", b"{not json")
        self.record({good: {"created": True}, bad: {"created": False}})
        before = {p: self.read(p) for p in (good, bad, self.sj)}
        r = self.mig("apply", T3_ENTRY_ID, rc=1)
        self.assertEqual(r["failed"], T3_ENTRY_ID)
        self.assertIn("rules.json", r["error"])
        self.assertEqual({p: self.read(p) for p in before}, before)
        os.remove(bad)  # moved aside
        self.assertEqual(self.mig("apply", T3_ENTRY_ID), {"applied": [T3_ENTRY_ID]})
        self.assertFalse(os.path.exists(good))

    def test_failed_record_write_puts_the_files_back(self):
        made = self.manifest("made", {"entries": [self.ours]})
        self.record({made: {"created": True}})
        before = {p: self.read(p) for p in (made, self.sj)}
        with mock.patch.dict(os.environ, self.env):
            spec = importlib.util.spec_from_file_location("apk_t3_entry_for_test", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", T3_ENTRY_ID + ".py"))
            m = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(m)
            S = m._setup()
            with mock.patch.object(m, "_setup", return_value=S), mock.patch.object(S, "write_record", side_effect=OSError("disk full")):
                with self.assertRaisesRegex(RuntimeError, "disk full"):
                    m.apply(self.home)
        self.assertEqual({p: self.read(p) for p in before}, before)

    def test_no_record_is_not_pending(self):
        self.manifest("hand", {"entries": [self.ours]})
        self.put(self.sj, {"platforms": {"antigravity": {"choice": "skip"}}})
        self.assertFalse(self.listed())


PRIVATE_REPOS_ID = "0.1.30_private_repos"


class PrivateReposFixture:
    """Temp project + temp HOME for the shipped 0.1.30_private_repos through the real migrate.py; a mixin, so no class of its own runs."""

    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp())
        self.home = os.path.join(self.tmp, "home")
        self.proj = os.path.join(self.tmp, "proj")
        os.makedirs(os.path.join(self.home, ".claude"))
        os.makedirs(self.proj)
        self.config_memory(False)
        self.env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR" and not k.startswith("GIT_")}
        self.env.update(HOME=self.home, USERPROFILE=self.home, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")

    def config_memory(self, on):
        """The temp HOME's one config dir: memory on = no setting; off = autoMemoryEnabled false (setup `memory off`)."""
        with open(os.path.join(self.home, ".claude", "settings.json"), "w", encoding="utf-8") as f:
            f.write("{}\n" if on else '{"autoMemoryEnabled": false}\n')

    def tearDown(self):
        def writable(func, path, _):
            os.chmod(path, 0o666)
            func(path)
        shutil.rmtree(self.tmp, **{"onexc" if sys.version_info >= (3, 12) else "onerror": writable})

    def run_in(self, argv, rc=0):
        r = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", env=self.env, cwd=self.proj)  # the temp project: an older migration resolves a project root from the cwd at load
        self.assertEqual(r.returncode, rc, f"{argv}: {r.stdout}{r.stderr}")
        return r.stdout

    def git(self, *args, at=""):
        return self.run_in(["git", "-C", os.path.join(self.proj, at), *args]).strip()

    def mig(self, *args, rc=0):
        return json.loads(self.run_in([sys.executable, "-I", TOOL, *args, "--project", self.proj], rc))

    def listed(self):
        return PRIVATE_REPOS_ID in [m["id"] for m in self.mig("list")]

    def put(self, rel, text):
        path = os.path.join(self.proj, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)

    def text(self, rel):
        with open(os.path.join(self.proj, rel), encoding="utf-8") as f:
            return f.read()

    def exists(self, rel):
        return os.path.exists(os.path.join(self.proj, rel))

    def project(self, ignore, tracked=(), files=()):
        """A git project with its docs layout on; `tracked` committed (forced past the ignore rules), `files` left as they are."""
        self.git("init", "-q", "-b", "main")
        self.git("config", "core.autocrlf", "false")
        self.put(".gitignore", ignore)
        self.put("docs/.agent/.project-docs", "")
        self.put("docs/.agent/.ledger.jsonl", '{"t": "optin", "ts": "2026-01-01T00:00:00Z"}\n')  # no earlier migration is left pending
        for rel, text in (*tracked, *files):
            self.put(rel, text)
        self.git("add", ".gitignore")
        if tracked:
            self.git("add", "-f", "--", *(rel for rel, _ in tracked))
        self.git("commit", "-q", "-m", "init")

    def tree(self):
        """Every file of the project outside .git dirs, plus its index."""
        out = {}
        for d, dirs, names in os.walk(self.proj):
            dirs[:] = [x for x in dirs if x != ".git"]
            for n in names:
                with open(os.path.join(d, n), "rb") as f:
                    out[os.path.relpath(os.path.join(d, n), self.proj)] = f.read()
        with open(os.path.join(self.proj, ".git", "index"), "rb") as f:
            out["index"] = f.read()
        return out

    def assert_private(self, *repos):
        for repo in repos:
            self.assertEqual((self.git("remote", at=repo), self.git("status", "--porcelain", at=repo)), ("", ""), repo)
            self.git("check-ignore", "-q", f"{repo}/")

    def kit_layout(self):
        self.project("/docs/.agent/\nCLAUDE.md\nscripts/.agent/\n__pycache__/\n",
                     tracked=[(".agents/rules/agent-pm-kit-memory.md", "---\ntrigger: always_on\n---\n\nfacts in docs.\n"), (".claude/settings.json", '{\n  "autoMemoryEnabled": false\n}\n')],
                     files=[("CLAUDE.md", "# Private\n\nSee @docs/notes.md and `@docs/notes.md`.\n" "@AGENTS.md\nRun scripts/.agent/b_meter.py first.\n"), ("docs/notes.md", "n\n"),
                            ("scripts/.agent/b_meter.py", '"""Meter the thing."""\nimport argparse\nif __name__ == "__main__":\n    argparse.ArgumentParser().add_argument("--x")\n    print(__file__)\n'), ("scripts/.agent/q/run.py", "pass\n"),
                            ("scripts/.agent/__pycache__/x.pyc", "x"), ("docs/.agent/memory/m.md", "`scripts/.agent/q/run.py`, scripts/.agent/b_meter.py and scripts/.agent/.\n")])


class PrivateReposMigration(PrivateReposFixture, unittest.TestCase):
    """Fresh project, second run, refusals, a failed run restored."""

    def test_fresh_project_then_a_second_run_changes_nothing(self):
        self.project("/docs/.agent/\n")
        self.assertTrue(self.listed())
        self.assertEqual(self.mig("apply", PRIVATE_REPOS_ID), {"applied": [PRIVATE_REPOS_ID]})
        self.assert_private(".agents", ".claude")
        self.assertEqual((self.text("CLAUDE.md"), self.text("AGENTS.md")), ("@AGENTS.md\n", "# proj\n"))
        self.assertEqual(self.text(".gitignore"), "/docs/.agent/\n/.agents/\n/.claude/\n")
        self.assertEqual(self.text(".claude/.gitignore"), "settings.local.json\nworktrees/\n")
        self.assertFalse(self.listed())
        before = (self.tree(), self.git("rev-parse", "HEAD", at=".agents"), self.git("rev-parse", "HEAD", at=".claude"))
        self.assertEqual(self.mig("apply", PRIVATE_REPOS_ID), {"applied": []})
        self.assertEqual(self.mig("plan", PRIVATE_REPOS_ID)[0]["lines"], [])
        self.assertEqual((self.tree(), self.git("rev-parse", "HEAD", at=".agents"), self.git("rev-parse", "HEAD", at=".claude")), before)

    def test_refusals_change_nothing(self):
        self.project("/docs/.agent/\n", tracked=[(".claude/commands/team.md", "t\n")], files=[(".claude/settings.json", '{"autoMemoryEnabled": false, "model": "x"}')])
        before = self.tree()
        lines = self.mig("plan", PRIVATE_REPOS_ID)[0]["lines"]
        self.assertEqual([ln.startswith("refuse: ") for ln in lines], [True, True], lines)
        self.assertIn(".claude/commands/team.md", lines[0])
        out = self.mig("apply", PRIVATE_REPOS_ID, rc=1)
        self.assertIn(".claude/commands/team.md", out["error"])
        self.assertEqual(self.tree(), before)
        self.assertFalse(self.exists(".agents") or self.exists(".claude/.git"))

    def test_memory_on_in_a_config_dir_refuses_the_settings_deletion(self):
        self.config_memory(True)
        self.project("/docs/.agent/\n", tracked=[(".claude/settings.json", '{\n  "autoMemoryEnabled": false\n}\n')])
        before = self.tree()
        lines = self.mig("plan", PRIVATE_REPOS_ID)[0]["lines"]
        self.assertEqual(len(lines), 1, lines)
        self.assertTrue(lines[0].startswith("refuse: Claude auto-memory is on"), lines)
        self.mig("apply", PRIVATE_REPOS_ID, rc=1)
        self.assertEqual(self.tree(), before)

    def test_a_failure_before_the_deletion_restores_files_and_index(self):
        self.kit_layout()
        before = self.tree()
        spec = importlib.util.spec_from_file_location("apk_private_repos", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{PRIVATE_REPOS_ID}.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        with mock.patch.dict(os.environ, self.env, clear=True), mock.patch.object(m, "_project_rules", side_effect=RuntimeError("boom")):
            with self.assertRaisesRegex(RuntimeError, "boom"):
                m.apply(self.proj)
        self.assertEqual(self.tree(), before)
        self.assertFalse(self.exists(".agents/.git") or self.exists(".claude/.git") or self.exists(".agents/skills"))


class PrivateReposKitLayout(PrivateReposFixture, unittest.TestCase):
    """The kit repo's own layout, its reference rewrite, and a hand-written .claude/CLAUDE.md."""

    def test_the_kit_layout(self):
        self.kit_layout()
        lines = "\n".join(self.mig("plan", PRIVATE_REPOS_ID)[0]["lines"])
        for want in ("copy scripts/.agent/b_meter.py -> .agents/skills/agent-tools/b_meter.py", "check scripts/.agent/b_meter.py: resolves paths from __file__",
                     "docs/.agent/memory/m.md:1:", "sections: Private"):
            self.assertIn(want, lines)
        self.assertNotIn("WARNING: no config dir", lines)
        self.mig("apply", PRIVATE_REPOS_ID)
        self.assert_private(".agents", ".claude")
        self.assertEqual(self.git("diff", "--cached", "--name-status").split("\n"), ["D\t.agents/rules/agent-pm-kit-memory.md", "D\t.claude/settings.json"])
        self.assertFalse(self.exists(".claude/settings.json") or self.exists("scripts/.agent"))
        self.assertEqual(sorted(self.git("ls-files", at=".agents").split("\n")),
                         [".gitignore", "AGENTS.md", "rules/agent-pm-kit-memory.md", "skills/agent-tools/SKILL.md", "skills/agent-tools/b_meter.py", "skills/q/SKILL.md", "skills/q/run.py"])
        self.assertIn("- `.agents/skills/agent-tools/b_meter.py` -- Meter the thing.\n", self.text(".agents/skills/agent-tools/SKILL.md"))
        self.assertIn('description: "b_meter: Meter the thing."', self.text(".agents/skills/agent-tools/SKILL.md"))  # written by tool_inventory.py --skill
        self.assertEqual(self.text(".agents/AGENTS.md"), "# Private\n\nSee @../docs/notes.md and `@docs/notes.md`.\nRun scripts/.agent/b_meter.py first.\n")
        self.assertEqual(self.text("CLAUDE.md"), "@AGENTS.md\n")
        self.assertIn("@../.agents/AGENTS.md", self.text(".claude/CLAUDE.md"))
        self.assertEqual(self.text(".claude/skills/q/SKILL.md"), self.text(".agents/skills/q/SKILL.md"))
        self.assertIn(".claude/CLAUDE.md".split("/")[1], self.git("ls-files", at=".claude"))
        migration = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{PRIVATE_REPOS_ID}.py")
        doc = self.text("docs/.agent/memory/m.md")
        self.run_in([sys.executable, "-I", migration, "refs", self.proj])
        self.assertEqual(self.text("docs/.agent/memory/m.md"), doc)
        self.run_in([sys.executable, "-I", migration, "refs", self.proj, "--write"])
        self.assertEqual(self.text("docs/.agent/memory/m.md"), "`.agents/skills/q/run.py`, .agents/skills/agent-tools/b_meter.py and .agents/skills/.\n")
        self.assertIn("Run .agents/skills/agent-tools/b_meter.py first.", self.text(".agents/AGENTS.md"))
        worktree_set = os.path.join(os.path.dirname(TOOL), "worktree_set.mjs")
        self.assertEqual(json.loads(self.run_in([shutil.which("node"), worktree_set, "repos", "--project", self.proj])), [".agents", ".claude"])

    def test_a_hand_written_claude_file_of_the_private_dir_moves_too(self):
        self.project("/docs/.agent/\nCLAUDE.md\n.claude/\n", files=[(".agents/AGENTS.md", "kept\n"), (".claude/CLAUDE.md", "claude only\n"), ("CLAUDE.md", "root\n")])
        self.mig("apply", PRIVATE_REPOS_ID)
        self.assertEqual(self.text(".agents/AGENTS.md"), "kept\n\nroot\n\nclaude only\n")
        self.assertTrue(self.text(".claude/CLAUDE.md").startswith("<!-- agent-pm-kit:generated "))


class PrivateReposNonGit(PrivateReposFixture, unittest.TestCase):
    """Non-git roots (a corpus project, a non-corpus project), exclusions, and non-git rollback."""

    def _assert_clean_private(self, *repos):
        for repo in repos:
            self.assertEqual((self.git("remote", at=repo), self.git("status", "--porcelain", at=repo)), ("", ""), repo)

    def test_atl_shape_non_git_with_corpus_and_claude_md(self):
        self.put("docs/.agent/.project-docs", "")
        self.put("docs/.agent/.ledger.jsonl", '{"t": "optin", "ts": "2026-01-01T00:00:00Z"}\n')
        self.git("init", "-q", "-b", "main", at="docs/.agent")
        self.git("add", "-A", at="docs/.agent")
        self.git("commit", "-q", "-m", "docs", at="docs/.agent")
        self.put(".agents/deny.py", "pass\n")
        self.put(".claude/CLAUDE.md", "hand-written claude note\n")
        self.put("scripts/.agent/helper.py", '"""Helper tool."""\n')
        self.put("CLAUDE.md", "# proj\n")
        self.assertTrue(self.listed())
        lines = "\n".join(self.mig("plan", PRIVATE_REPOS_ID)[0]["lines"])
        for want in (
            "skip git rm --cached (root is not a git repo)",
            "skip foreign-tracked file check under .agents/ and .claude/ (root is not a git repo)",
            "skip .gitignore update (root is not a git repo)",
            "skip ignore verification and worktree-set commit reminder (root is not a git repo)",
            "CLAUDE.md is public text",
            "copy scripts/.agent/helper.py -> .agents/skills/agent-tools/helper.py",
            "move the text of .claude/CLAUDE.md -> .agents/AGENTS.md",
            "git init + commit .agents",
            "git init + commit .claude",
        ):
            self.assertIn(want, lines)
        self.assertNotIn("refuse:", lines)
        self.assertEqual(self.mig("apply", PRIVATE_REPOS_ID), {"applied": [PRIVATE_REPOS_ID]})
        self._assert_clean_private(".agents", ".claude")
        self.assertEqual(self.text("CLAUDE.md"), "# proj\n")
        self.assertEqual(self.text(".agents/AGENTS.md"), "hand-written claude note\n")
        self.assertTrue(self.text(".claude/CLAUDE.md").startswith("<!-- agent-pm-kit:generated "))
        self.assertFalse(self.exists("scripts/.agent") or self.exists(".gitignore"))
        self.assertTrue(self.exists(".agents/skills/agent-tools/helper.py") and self.exists(".agents/skills/agent-tools/SKILL.md"))
        self.assertFalse(self.listed())

    def test_autowriter_shape_non_git_without_corpus_or_claude(self):
        self.put(".agents/skills/existing/SKILL.md", "---\nname: existing\ndescription: keep\n---\n")
        self.put("scripts/.agent/run.py", '"""Run lecture flow."""\nimport argparse\nif __name__ == "__main__":\n    argparse.ArgumentParser().add_argument("--in")\n')
        self.put(".gitignore", "*.pyc\n")
        self.assertTrue(self.listed())
        lines = "\n".join(self.mig("plan", PRIVATE_REPOS_ID)[0]["lines"])
        for want in (
            "skip git rm --cached (root is not a git repo)",
            "skip .gitignore update (root is not a git repo)",
            "copy scripts/.agent/run.py -> .agents/skills/agent-tools/run.py",
            "write .agents/skills/agent-tools/SKILL.md",
            "git init + commit .agents",
            "git init + commit .claude",
        ):
            self.assertIn(want, lines)
        self.assertEqual(self.mig("apply", PRIVATE_REPOS_ID), {"applied": [PRIVATE_REPOS_ID]})
        self._assert_clean_private(".agents", ".claude")
        self.assertEqual(self.text(".gitignore"), "*.pyc\n")
        self.assertFalse(self.exists("scripts/.agent"))
        self.assertIn(".agents/skills/agent-tools/run.py", self.text(".agents/skills/agent-tools/SKILL.md"))
        self.assertEqual((self.text("CLAUDE.md"), self.text("AGENTS.md")), ("@AGENTS.md\n", "# proj\n"))
        self.assertFalse(self.listed())

    def test_exclusions_home_unrelated_and_git_subdir(self):
        home_ids = [m["id"] for m in json.loads(self.run_in([sys.executable, "-I", TOOL, "list", "--project", self.home]))]
        self.assertNotIn(PRIVATE_REPOS_ID, home_ids)
        self.assertFalse(self.listed())
        self.git("init", "-q", "-b", "main")
        self.put(".gitignore", "*.log\n")
        self.git("add", ".gitignore")
        self.git("commit", "-q", "-m", "init")
        self.assertFalse(self.listed())
        self.put("sub/.agents/note.txt", "x\n")
        sub_ids = [m["id"] for m in json.loads(self.run_in([sys.executable, "-I", TOOL, "list", "--project", os.path.join(self.proj, "sub")]))]
        self.assertNotIn(PRIVATE_REPOS_ID, sub_ids)

    def test_non_git_apply_failure_restores_without_index(self):
        self.put(".agents/skills/existing/SKILL.md", "---\nname: existing\ndescription: keep\n---\n")
        self.put("scripts/.agent/run.py", '"""Run."""\n')
        spec = importlib.util.spec_from_file_location("apk_private_repos_ng", os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{PRIVATE_REPOS_ID}.py"))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        with mock.patch.dict(os.environ, self.env, clear=True), mock.patch.object(m, "_project_rules", side_effect=RuntimeError("boom")):
            with self.assertRaisesRegex(RuntimeError, "boom"):
                m.apply(self.proj)
        self.assertTrue(self.exists("scripts/.agent/run.py"))
        self.assertFalse(any(self.exists(p) for p in (".agents/.git", ".claude", ".agents/skills/agent-tools", "CLAUDE.md", "AGENTS.md")))


MEM_ID = "0.1.32_memory_retire"
MEM_MIGRATION = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "migrations", f"{MEM_ID}.py")
MEM_PLAYBOOK_PATH = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "setup", "references", "memory-retire.md")


class MemoryRetire(unittest.TestCase):
    """The shipped 0.1.32_memory_retire (guided) through the real migrate.py and its move: pending with any file under memory/ or archive/memory/, one plan row per entry with its home by rule, apply refuses before anything changes, the move keeps every file and rewrites inbound links."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.p = os.path.join(self.tmp, "proj")
        os.makedirs(self.p)
        self.env = {**os.environ, "HOME": self.tmp, "USERPROFILE": self.tmp, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        self.w("docs/.agent/.project-docs", "")  # layout on: SCOPE corpus is offered
        self.w("pkg/mod.py", "def f():\n    return 1\n")  # code a memory entry can cite
        self.w("docs/.agent/reference/pkg/README.md", "# pkg\n")  # the module doc covering pkg/

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def w(self, rel, text):
        f = os.path.join(self.p, *rel.split("/"))
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def r(self, rel):
        with open(os.path.join(self.p, *rel.split("/")), encoding="utf-8") as fh:
            return fh.read()

    def entry(self, key, status="live", one="one line", body="Plain."):
        self.w(f"docs/.agent/{key}", f"---\none_line: {one}\nstatus: {status}\n---\n\n# {key}\n\n{body}\n")

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout)

    def listed(self):
        return [m["id"] for m in self.mig("list")[1]]

    def rows(self):
        return self.mig("plan", MEM_ID)[1][0]["lines"][1:]

    def files(self):
        return sorted(os.path.relpath(os.path.join(d, f), self.p) for d, _, fs in os.walk(self.p) for f in fs)

    def move(self, homes):
        list_path = os.path.join(self.tmp, "list.json")  # the decision list is scratch, outside the project
        with open(list_path, "w", encoding="utf-8") as fh:
            json.dump(homes, fh)
        return subprocess.run([sys.executable, "-I", MEM_MIGRATION, self.p, list_path], capture_output=True, text=True, env=self.env)

    def test_pending_with_any_file_under_memory_or_archive_memory(self):
        self.assertNotIn(MEM_ID, self.listed())
        self.w("docs/.agent/memory/README.md", "# memory\n")  # the index alone is pending too: it moves with the dir
        self.assertIn(MEM_ID, self.listed())
        self.assertEqual(self.rows(), [])  # ... with no entry to home
        os.remove(os.path.join(self.p, "docs", ".agent", "memory", "README.md"))
        self.assertNotIn(MEM_ID, self.listed())
        self.entry("memory/M1.md")
        self.assertIn(MEM_ID, self.listed())
        self.assertEqual(self.mig("plan", MEM_ID)[1][0]["lines"][0].split(" (")[0], "follow skills/setup/references/memory-retire.md")

    def test_an_archive_dir_alone_is_pending(self):
        self.w("docs/.agent/archive/memory/README.md", "# old\n")
        self.assertIn(MEM_ID, self.listed())

    def test_plan_gives_one_row_per_entry_with_its_home_by_rule_and_writes_nothing(self):
        self.entry("memory/M1.md", one="cites the code", body="The rule lives in `pkg/mod.py`.")
        self.entry("memory/M2.md", status="superseded", body="Old.")
        self.entry("memory/M3.md", body="Decided in req:7.")
        self.entry("memory/M4.md", body="Nothing linked.")
        before = self.files()
        rows = self.rows()
        self.assertEqual([r.split(" | ")[0] for r in rows], ["memory/M1.md", "memory/M2.md", "memory/M3.md", "memory/M4.md"])
        self.assertIn("module docs/.agent/reference/pkg/README.md", rows[0])  # rules 2-3: the covering module doc
        self.assertTrue(rows[1].endswith("| archive"))  # rule 1: superseded
        self.assertIn("req:7", rows[2])
        self.assertTrue(rows[2].endswith("module, on the linked request (rule 4)"))
        self.assertTrue(rows[3].endswith("(rule 5)"))
        self.assertEqual(self.files(), before)

    def test_a_ledger_row_naming_the_entry_links_its_request(self):
        self.entry("memory/M5.md", body="Plain.")
        self.w("docs/.agent/.ledger.jsonl", '{"t": "close", "node": "req:9", "reason": "landed, memory/M5", "ts": "2026-12-12T18:11:51.828Z"}\n')
        self.assertIn("| req:9 |", self.rows()[0])

    def test_apply_refuses_a_missing_home_or_target_and_changes_nothing(self):
        self.entry("memory/M1.md")
        self.entry("memory/M2.md")
        before = self.files()
        r = self.move({"memory/M1.md": {"home": "archive", "to": None}})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("memory/M2.md: no home", r.stderr)
        r = self.move({"memory/M1.md": {"home": "rule", "to": ".agents/rules/x.md"}, "memory/M2.md": {"home": "archive", "to": None}})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("rule target '.agents/rules/x.md' is not a file", r.stderr)
        r = self.move({"memory/M1.md": {"home": "tbd", "to": None}, "memory/M2.md": {"home": "archive", "to": None}})
        self.assertIn("home 'tbd' is not one of", r.stderr)
        self.assertEqual(self.files(), before)

    def test_apply_refuses_an_existing_legacy_target(self):
        self.entry("memory/M1.md")
        self.w("docs/.agent/archive/legacy/memory/M1.md", "kept\n")
        before = self.files()
        r = self.move({"memory/M1.md": {"home": "archive", "to": None}})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("already exist", r.stderr)
        self.assertEqual(self.files(), before)

    def test_apply_moves_both_dirs_as_is_and_rewrites_inbound_links(self):
        self.entry("memory/M1.md", body="Plain.")
        self.w("docs/.agent/memory/README.md", "# memory\n")
        self.w("docs/.agent/archive/memory/M9.md", "# M9\n")  # an older archived entry: kept apart under archive/legacy/memory/archive/
        self.w("docs/.agent/plan/a.md", "# A\n\nSee [M1](../memory/M1.md).\n")
        self.w("docs/.agent/.ledger.jsonl", '{"t": "close", "node": "req:9", "reason": "landed"}\n')
        ledger = self.r("docs/.agent/.ledger.jsonl")
        r = self.move({"memory/M1.md": {"home": "module", "to": "docs/.agent/reference/pkg/README.md"}, "archive/memory/M9.md": {"home": "archive", "to": None}})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["moved"], 3)  # M1, memory/README.md, M9
        self.assertFalse(os.path.exists(os.path.join(self.p, "docs", ".agent", "memory")))
        self.assertFalse(os.path.exists(os.path.join(self.p, "docs", ".agent", "archive", "memory")))
        self.assertTrue(self.r("docs/.agent/archive/legacy/memory/M1.md").startswith("---"))
        self.assertTrue(self.r("docs/.agent/archive/legacy/memory/README.md").startswith("# memory"))
        self.assertEqual(self.r("docs/.agent/archive/legacy/memory/archive/M9.md"), "# M9\n")
        self.assertIn("[M1](../archive/legacy/memory/M1.md)", self.r("docs/.agent/plan/a.md"))  # inbound link follows the move
        self.assertEqual(self.r("docs/.agent/.ledger.jsonl"), ledger)  # no ledger write
        self.assertNotIn(MEM_ID, self.listed())  # nothing left to home: no longer pending

    def test_a_readme_only_memory_moves_with_an_empty_list_and_readme_write_refreshes_the_index(self):
        self.w("docs/.agent/memory/README.md", "# memory\n")
        self.w("docs/.agent/README.md", "---\none_line: root\n---\n\n# agent\n\n<!-- index:begin -->\n| memory/ | stale |\n<!-- index:end -->\n")
        r = self.move({})
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(r.stdout)["moved"], 1)
        self.assertTrue(os.path.isfile(os.path.join(self.p, "docs", ".agent", "archive", "legacy", "memory", "README.md")))
        self.assertNotIn(MEM_ID, self.listed())
        readme = os.path.join(os.path.dirname(os.path.dirname(TOOL)), "skills", "project-docs", "tools", "docs_readme.py")
        done = subprocess.run([sys.executable, readme, "--write"], capture_output=True, text=True, cwd=self.p, env=self.env)  # the playbook's refresh step
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertNotIn("memory/", self.r("docs/.agent/README.md"))

    def test_apply_prints_the_playbook_and_leaves_the_entries_alone(self):
        self.entry("memory/M1.md")
        text = self.r("docs/.agent/memory/M1.md")
        code, out = self.mig("apply", MEM_ID)  # earlier pending script migrations of this fixture may run too: only the guided entry is judged here
        self.assertEqual((code, out["guided"]), (0, [{"id": MEM_ID, "playbook": MEM_PLAYBOOK_PATH}]))
        self.assertTrue(os.path.isfile(MEM_PLAYBOOK_PATH))
        self.assertEqual(self.r("docs/.agent/memory/M1.md"), text)
        self.assertIn(MEM_ID, self.listed())  # the guided entry stays pending until its playbook moves the entries


REQ_RETIRE_ID = "0.1.33_req_record_retire"


class ReqRecordRetire(unittest.TestCase):
    """The shipped 0.1.33_req_record_retire through migrate.py: closes requests cited only via `(req:<n>)` in live or archived docs; skips bare citations, fenced blocks, already-closed rows, landed commits, and archived `at` docs; keeps unmerged commits."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="mig-req-retire-")
        self.p = os.path.join(self.tmp, "proj")
        os.makedirs(self.p)
        self.env = {**os.environ, "HOME": self.tmp, "USERPROFILE": self.tmp, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid", "GIT_TERMINAL_PROMPT": "0"}
        for args in (("init", "-q", "-b", "main"), ("config", "user.name", "t"), ("config", "user.email", "t@example.invalid")):
            subprocess.run(["git", *args], cwd=self.p, env=self.env, check=True)
        self.w("README.md", "# demo\n")
        subprocess.run(["git", "add", "README.md"], cwd=self.p, env=self.env, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "init"], cwd=self.p, env=self.env, check=True)
        self.main_sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=self.p, env=self.env, check=True, capture_output=True, text=True).stdout.strip()
        subprocess.run(["git", "checkout", "-q", "-b", "feat"], cwd=self.p, env=self.env, check=True)
        self.w("feat.txt", "x\n")
        subprocess.run(["git", "add", "feat.txt"], cwd=self.p, env=self.env, check=True)
        subprocess.run(["git", "commit", "-q", "-m", "feat"], cwd=self.p, env=self.env, check=True)
        self.feat_sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=self.p, env=self.env, check=True, capture_output=True, text=True).stdout.strip()
        subprocess.run(["git", "checkout", "-q", "main"], cwd=self.p, env=self.env, check=True)
        self.w("docs/.agent/.project-docs", "")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def w(self, rel, text):
        f = os.path.join(self.p, *rel.split("/"))
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)

    def mig(self, *args):
        r = subprocess.run([sys.executable, "-I", TOOL, *args, "--project", self.p], capture_output=True, text=True, env=self.env)
        return r.returncode, json.loads(r.stdout), r.stderr

    def close_rows(self):
        path = os.path.join(self.p, "docs", ".agent", ".ledger.jsonl")
        with open(path, encoding="utf-8") as fh:
            return [json.loads(ln) for ln in fh if ln.strip() and json.loads(ln).get("t") == "close"]

    def test_closes_only_parenthesized_open_requests_and_is_idempotent(self):
        rows = [
            {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
            {"t": "req", "id": "req:1", "text": "live recorded"},
            {"t": "req", "id": "req:2", "text": "archived recorded"},
            {"t": "req", "id": "req:3", "text": "bare only"},
            {"t": "req", "id": "req:4", "text": "already closed"},
            {"t": "close", "node": "req:4", "reason": "done"},
            {"t": "req", "id": "req:5", "text": "landed commit"},
            {"t": "commit", "node": "req:5", "sha": self.main_sha},
            {"t": "req", "id": "req:6", "text": "unmerged commit"},
            {"t": "commit", "node": "req:6", "sha": self.feat_sha},
            {"t": "req", "id": "req:7", "text": "archived at", "at": ".agent/archive/plan/old.md#A1"},
            {"t": "req", "id": "req:8", "text": "fenced only"},
            {"t": "req", "id": "req:9", "text": "uncited"},
        ]
        self.w("docs/.agent/.ledger.jsonl", "".join(json.dumps(r) + "\n" for r in rows))
        self.w("docs/.agent/plan/live.md", "---\nkind: plan\nstatus: live\n---\n# Live\n\n- done (req:1)\n- bare req:3\n- already (req:4)\n- landed (req:5)\n- unmerged (req:6)\n- archived-at (req:7)\n\n```\n(req:8)\n```\n")
        self.w("docs/.agent/archive/plan/old.md", "---\nkind: plan\n---\n# Old\n\n## A1 Archived\n- kept (req:2)\n")
        # decline 0.1.22 so only 0.1.33 runs and bare req:3 is left to verify 0.1.33 skips bare citations
        rc, _, err = self.mig("decline", "0.1.22_req_citations")
        self.assertEqual(rc, 0, err)
        rc, listed, err = self.mig("list")
        self.assertEqual(rc, 0, err)
        self.assertIn(REQ_RETIRE_ID, [m["id"] for m in listed])
        rc, plans, err = self.mig("plan", REQ_RETIRE_ID)
        self.assertEqual(rc, 0, err)
        self.assertEqual(plans[0]["lines"], [
            "docs/.agent/.ledger.jsonl: close req:2 -- migrated: cited as (req:2) in .agent/archive/plan/old.md",
            "docs/.agent/.ledger.jsonl: close req:1 -- migrated: cited as (req:1) in .agent/plan/live.md",
            "docs/.agent/.ledger.jsonl: close req:6 -- migrated: cited as (req:6) in .agent/plan/live.md",
        ])
        rc, out, err = self.mig("apply", REQ_RETIRE_ID)
        self.assertEqual(rc, 0, err)
        self.assertIn(REQ_RETIRE_ID, out["applied"])
        migrated = [(r["node"], r["reason"], r["session"]) for r in self.close_rows() if r.get("node") != "req:4"]
        self.assertEqual(migrated, [
            ("req:2", "migrated: cited as (req:2) in .agent/archive/plan/old.md", None),
            ("req:1", "migrated: cited as (req:1) in .agent/plan/live.md", None),
            ("req:6", "migrated: cited as (req:6) in .agent/plan/live.md", None),
        ])
        # rerun is a no-op
        ledger_path = os.path.join(self.p, "docs", ".agent", ".ledger.jsonl")
        with open(ledger_path, "rb") as fh:
            before = fh.read()
        rc, out2, err = self.mig("apply", REQ_RETIRE_ID)
        self.assertEqual(rc, 0, err)
        self.assertEqual(out2.get("applied", []), [])
        with open(ledger_path, "rb") as fh:
            self.assertEqual(fh.read(), before)
        rc, listed2, err = self.mig("list")
        self.assertNotIn(REQ_RETIRE_ID, [m["id"] for m in listed2])


if __name__ == "__main__":
    if len(sys.argv) > 1:  # `test_migrate.py <Class[.test]> ...`: plain unittest, what each child runs
        unittest.main()
    sys.exit(run_classes_in_parallel(max(1, (os.cpu_count() or 2) // 2)))
