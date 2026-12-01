"""tools/config.py under a temp HOME (merge, validation, show, accounts by NAME) and the rule that skill and rule text name config keys, never their default numbers.

Reads: tools/config.py, skills/*/config.defaults.json, skills/*/SKILL.md, rules/*.md
Default: read-only (temp HOME only)
"""
import glob, hashlib, json, os, re, subprocess, sys, tempfile, unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
TOOL = os.path.join(ROOT, "tools", "config.py")
SKILL = "delegation-orchestrator"
DEFAULTS = os.path.join(ROOT, "skills", SKILL, "config.defaults.json")
AMBIENT = ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")


def defaults():
    with open(DEFAULTS, encoding="utf-8") as f:
        return json.load(f)


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.home = os.path.realpath(self.tmp.name)
        self.user = os.path.join(self.home, ".agent-pm-kit", SKILL, "config.json")

    def tearDown(self):
        self.tmp.cleanup()

    def cfg(self, *args):
        env = {k: v for k, v in os.environ.items() if k not in AMBIENT}
        env.update(HOME=self.home, USERPROFILE=self.home)
        return subprocess.run([sys.executable, "-I", TOOL, *args], env=env, capture_output=True, text=True, encoding="utf-8", timeout=120)

    def user_file(self):
        with open(self.user, encoding="utf-8") as f:
            return json.load(f)

    def test_set_get_show_unset(self):
        d = defaults()
        r = self.cfg("set", "mode.savings_ratio", "1.5")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.cfg("set", "routing.design", "opus", "high").returncode, 0)  # words -> one string
        self.assertEqual(self.cfg("set", "context.bands_k.opus", "[4, 5, 6]").returncode, 0)
        self.assertEqual(self.user_file(), {"mode.savings_ratio": 1.5, "routing.design": "opus high", "context.bands_k": dict(d["context.bands_k"]["value"], opus=[4, 5, 6])})  # changed keys only
        self.assertEqual(json.loads(self.cfg("get", "mode.savings_ratio").stdout), 1.5)
        self.assertEqual(json.loads(self.cfg("get", "mode.sprint_ratio").stdout), d["mode.sprint_ratio"]["value"])
        self.assertEqual(json.loads(self.cfg("get", "context.bands_k.opus").stdout), [4, 5, 6])
        show = self.cfg("show").stdout
        self.assertIn(f"mode.savings_ratio = 1.5  user (default {json.dumps(d['mode.savings_ratio']['value'])})", show)
        self.assertRegex(show, r"mode\.sprint_ratio = \S+  default\n")
        self.assertIn("      " + d["mode.sprint_ratio"]["doc"], self.cfg("show", "--doc").stdout)
        # a value equal to the default and unset both drop the key
        self.assertEqual(self.cfg("unset", "context.bands_k.opus").returncode, 0)  # last non-default entry gone -> key dropped
        self.assertEqual(self.cfg("unset", "routing.design").returncode, 0)
        self.assertEqual(self.user_file(), {"mode.savings_ratio": 1.5})

    def test_set_rejects_unknown_key_and_wrong_type(self):
        for args in (["no.such", "1"], ["mode.ahead_max_pts", "many"], ["mode.ahead_max_pts", "true"], ["context.bands_k", '{"opus": [1, 2, 3]}'], ["context.bands_k", '[1, 2, 3]'], ["context.bands_k.opus", "[1, 2]"], ["mode.sprint_ratio.x", "1"], ["routing.design", "3"]):
            r = self.cfg("set", *args)
            self.assertEqual(r.returncode, 2, args)
            self.assertTrue(r.stderr.startswith("config: "), r.stderr)
        self.assertFalse(os.path.exists(self.user))  # nothing written
        self.assertEqual(self.cfg("show", "--skill", "nosuch").returncode, 2)

    def test_show_lists_ignored_user_keys(self):
        os.makedirs(os.path.dirname(self.user))
        with open(self.user, "w", encoding="utf-8") as f:
            json.dump({"no.such": 1, "mode.sprint_ratio": "fast"}, f)
        show = self.cfg("show").stdout
        self.assertIn("ignored no.such: unknown key", show)
        self.assertIn('ignored mode.sprint_ratio: wrong type: "fast"', show)
        self.assertRegex(show, r"mode\.sprint_ratio = \S+  default\n")

    def test_accounts_by_name(self):
        acct = hashlib.sha256(b"uuid-work").hexdigest()[:12]
        os.makedirs(os.path.join(self.home, ".claude"))
        os.makedirs(os.path.join(self.home, ".claude-work"))
        os.makedirs(os.path.join(self.home, ".claude-nologin"))
        with open(os.path.join(self.home, ".claude-work", ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": "uuid-work"}}, f)
        r = self.cfg("accounts", "work", "--policy", "burn", "--plan", "max5x")
        self.assertEqual(r.returncode, 0, r.stderr)
        accounts = os.path.join(self.home, ".agent-pm-kit", "accounts.json")
        with open(accounts, encoding="utf-8") as f:
            self.assertEqual(json.load(f), {"accounts": {acct: {"policy": "burn", "plan": "max5x"}}})
        self.assertIn(f"work         {acct} policy burn plan max5x", self.cfg("accounts").stdout)
        self.assertEqual(self.cfg("accounts", "work", "--plan", "").returncode, 0)  # empty removes the field
        with open(accounts, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["accounts"][acct], {"policy": "burn"})
        self.assertEqual(self.cfg("accounts", "work", "--policy", "sometimes").returncode, 2)
        self.assertEqual(self.cfg("accounts", "nologin", "--policy", "burn").returncode, 2)  # no acct key to store under
        self.assertEqual(self.cfg("accounts", "nosuch", "--policy", "burn").returncode, 2)
        self.assertEqual(self.cfg("accounts", "--policy", "burn").returncode, 2)


# Unit each numeric key's suffix declares -> how that number would be written in prose. A numeric key without a known suffix fails: it has to declare its unit.
UNIT = {
    "_ratio": lambda v: rf"(?<![\w.]){re.escape(str(v))}(?![\w.]?\d)",
    "_h": lambda v: rf"(?<![\w.]){v} ?(h|hours?)\b",
    "_pct": lambda v: rf"(?<![\w.]){v} ?%",
    "_k": lambda v: rf"(?<![\w.]){v} ?[kK]\b",
    "_intervals": lambda v: rf"(?<![\w.]){v} (?:new )?intervals",
    "_pts": lambda v: rf"(?:[≥>]=? ?{v}(?![\w.]?\d)|(?<![\w.]){v} points)",
}


class NoNumbersInText(unittest.TestCase):
    def patterns(self):
        out = []
        for skill_dir in glob.glob(os.path.join(ROOT, "skills", "*", "config.defaults.json")):
            with open(skill_dir, encoding="utf-8") as f:
                for k, e in json.load(f).items():
                    v = e["value"]
                    if isinstance(v, list) and len(v) == 2 and all(type(x) is int for x in v):  # a fraction [num, den]
                        out.append((k, rf"(?<![\w.]){v[0]} ?/ ?{v[1]}(?![\w.]?\d)"))
                    elif type(v) in (int, float):
                        unit = [s for s in UNIT if k.endswith(s)]
                        self.assertTrue(unit, f"numeric key {k} has no unit suffix ({', '.join(UNIT)})")
                        out.append((k, UNIT[unit[0]](v)))
        return out

    def test_skill_and_rule_text_name_keys_not_numbers(self):
        texts = glob.glob(os.path.join(ROOT, "skills", "*", "SKILL.md")) + glob.glob(os.path.join(ROOT, "rules", "*.md"))
        pats = self.patterns()
        self.assertTrue(pats)
        hits = []
        for t in texts:
            with open(t, encoding="utf-8") as f:
                for n, line in enumerate(f, 1):
                    hits += [f"{os.path.relpath(t, ROOT)}:{n}: {k} default {m.group(0)!r}" for k, p in pats for m in re.finditer(p, line)]
        self.assertEqual(hits, [], "name the config key instead of its number")

    def test_probe_responds(self):
        # the patterns must catch the forms the old text used
        pats = dict(self.patterns())
        for k, text in (("mode.savings_ratio", "ratio > 1.3, or"), ("mode.ahead_max_pts", "ahead ≥ 10 (used7"), ("fit.min_intervals", "has >= 20 new intervals;"),
                        ("worker.cap_impl_other_k", "| ~300k |"), ("worker.wrap_up_pct", "about 70 % of it"), ("mode.sprint_reset_h", "within 24 h with")):
            self.assertRegex(text, pats[k], k)


if __name__ == "__main__":
    unittest.main()
