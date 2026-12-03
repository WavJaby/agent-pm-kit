# SPDX-License-Identifier: MIT
"""tools/migrate.py on a temp plugin copy with fixture migrations; temp HOME and projects only."""
import json, os, shutil, subprocess, sys, tempfile, unittest

TOOL = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "migrate.py")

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


class Migrate(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.plugin = os.path.join(self.tmp, "plugin")
        os.makedirs(os.path.join(self.plugin, "tools"))
        os.makedirs(os.path.join(self.plugin, "migrations"))
        shutil.copy(TOOL, os.path.join(self.plugin, "tools"))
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

    def test_unknown_id_and_malformed_entry_exit_2(self):
        self.flag("0.1.9", "nine")
        self.assertEqual(self.run_("plan", "0.9_nope")[0], 2)
        self.assertEqual(self.run_("apply")[0], 2)  # neither ID nor --all
        self.add("0.1.7_nowp", 'VERSION = "0.1.7"\nSCOPE = "project"\nSUMMARY = "x"\n')  # WHILE_PENDING missing
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)
        os.remove(os.path.join(self.plugin, "migrations", "0.1.7_nowp.py"))
        self.add("0.1.8_bad", 'VERSION = "0.1.7"\nSCOPE = "project"\nSUMMARY = "x"\nWHILE_PENDING = "y"\n')  # VERSION != file prefix
        self.assertEqual(self.run_("list", "--project", self.a)[0], 2)


if __name__ == "__main__":
    unittest.main()
