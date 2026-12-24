"""tools/config.py under a temp HOME (merge, validation, show, temporary overrides, budget NAME resolution, reset cleanup, listing) and the rule that skill and rule text name config keys, never their default numbers.

Reads: tools/config.py, skills/*/config.defaults.json, skills/*/SKILL.md, rules/*.md
Default: read-only (temp HOME only)
"""
import contextlib, glob, hashlib, io, json, os, re, subprocess, sys, tempfile, time, unittest
from datetime import datetime, timezone
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
TOOL = os.path.join(ROOT, "tools", "config.py")
SKILL = "delegation-orchestrator"
SCRIPTS = os.path.join(ROOT, "skills", SKILL, "scripts")
DEFAULTS = os.path.join(ROOT, "skills", SKILL, "config.defaults.json")
AMBIENT = ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID", "AGENT_PM_KIT_WORKER")
sys.path.insert(0, os.path.dirname(TOOL))  # in process: the same parse and listing code the CLI runs
sys.path.insert(0, os.path.join(ROOT, "skills", SKILL, "scripts"))
import config as cfgtool  # noqa: E402
import quota_lib as q  # noqa: E402  the one reader of an account's policy in force
import quota_sample  # noqa: E402  the one writer of the end at a 7 d window reset
import _config  # noqa: E402  the same parser the tool and readers share
import _paths  # noqa: E402


def defaults():
    with open(DEFAULTS, encoding="utf-8") as f:
        return json.load(f)


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.home = os.path.realpath(self.tmp.name)
        self.state = os.path.join(self.home, ".agent-pm-kit")
        self.user = os.path.join(self.home, ".agent-pm-kit", SKILL, "config.json")

    def tearDown(self):
        self.tmp.cleanup()

    def cfg(self, *args):
        return self.run_script(TOOL, *args)

    def run_script(self, script, *args):
        env = {k: v for k, v in os.environ.items() if k not in AMBIENT}
        env.update(HOME=self.home, USERPROFILE=self.home)
        env.pop("CODEX_HOME", None)
        return subprocess.run([*(["node"] if script.endswith(".mjs") else [sys.executable, "-I"]), script, *args], env=env, capture_output=True, text=True, encoding="utf-8", timeout=120)

    def user_file(self):
        with open(self.user, encoding="utf-8") as f:
            return json.load(f)

    def login_work(self):
        os.makedirs(os.path.join(self.home, ".claude-work"), exist_ok=True)
        with open(os.path.join(self.home, ".claude-work", ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": "uuid-work"}}, f)
        return hashlib.sha256(b"uuid-work").hexdigest()[:12]

    def accounts(self):
        with open(os.path.join(self.home, ".agent-pm-kit", "accounts.json"), encoding="utf-8") as f:
            return json.load(f)["accounts"]

    def test_set_get_show_unset(self):
        d = defaults()
        r = self.cfg("set", "route.room_min", "0.8")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.cfg("set", "route.fallback.design", "opus", "high").returncode, 0)  # words -> one string
        self.assertEqual(self.cfg("set", "context.bands_k.opus", "[4, 5, 6]").returncode, 0)
        self.assertEqual(self.user_file(), {"route.room_min": 0.8, "route.fallback": dict(d["route.fallback"]["value"], design="opus high"), "context.bands_k": dict(d["context.bands_k"]["value"], opus=[4, 5, 6])})  # changed keys only
        self.assertEqual(json.loads(self.cfg("get", "route.room_min").stdout), 0.8)
        self.assertEqual(json.loads(self.cfg("get", "route.bar").stdout), d["route.bar"]["value"])
        self.assertEqual(json.loads(self.cfg("get", "context.bands_k.opus").stdout), [4, 5, 6])
        show = self.cfg("show").stdout
        self.assertIn(f"route.room_min = 0.8  user (default {json.dumps(d['route.room_min']['value'])})", show)
        self.assertRegex(show, r"route\.bar = \S+  default\n")
        self.assertIn("      " + d["route.bar"]["doc"], self.cfg("show", "--doc").stdout)
        # a value equal to the default and unset both drop the key
        self.assertEqual(self.cfg("unset", "context.bands_k.opus").returncode, 0)  # last non-default entry gone -> key dropped
        self.assertEqual(self.cfg("unset", "route.fallback.design").returncode, 0)  # back to the shipped entry -> key dropped
        self.assertEqual(self.user_file(), {"route.room_min": 0.8})

    def test_dotted_model_id_set_get_and_unset(self):
        key = "route.trust.gpt-6.2-sol"
        r = self.cfg("set", key, "off")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(json.loads(self.cfg("get", key).stdout), "off")
        self.assertEqual(self.user_file(), {"route.trust": dict(defaults()["route.trust"]["value"], **{"gpt-6.2-sol": "off"})})
        r = self.cfg("unset", key)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.user_file(), {})
        self.assertEqual(json.loads(self.cfg("get", key).stdout), defaults()["route.trust"]["value"]["gpt-6.2-sol"])

    def test_list_choices_and_headless_harness_config(self):
        key = "worker.headless_harnesses"
        entry = defaults()[key]
        for value, allowed in [([], True), (["codex"], True), (["antigravity"], True), (["claude-code"], True), (["codex", "antigravity", "claude-code"], True), (["nope"], False), ("codex", False)]:
            with self.subTest(value=value):
                self.assertEqual(_config.valid_for(entry, value), allowed)
        self.assertFalse(_config.valid_for({"value": ["a", "b"]}, ["a"]))
        result = self.cfg("set", key, '["codex"]')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f'{key} = ["codex"]  user (default [])', self.cfg("show").stdout)

    def test_temporary_set_show_and_plain_set_drops_it(self):
        d = defaults()
        t0 = time.time()
        r = self.cfg("set", "context.bands_k.opus", "off", "--for", "2h")
        self.assertEqual(r.returncode, 0, r.stderr)
        row = self.user_file()["_temp"]["context.bands_k.opus"]
        self.assertEqual(row["value"], "off")
        self.assertTrue(t0 + 7200 - 1 <= row["until"] <= time.time() + 7200)
        self.assertNotIn("context.bands_k", self.user_file())  # the permanent value is untouched
        self.assertEqual(json.loads(self.cfg("get", "context.bands_k.opus").stdout), "off")
        self.assertRegex(self.cfg("show").stdout, r"temporary context\.bands_k\.opus = \"off\"  until \S+")
        self.assertEqual(self.cfg("set", "worker.caps_k.haiku", "x", "--for", "1h").returncode, 2)  # wrong type: nothing written
        self.assertEqual(list(self.user_file()["_temp"]), ["context.bands_k.opus"])
        self.assertEqual(self.cfg("set", "context.bands_k.opus", "[1, 2, 3]").returncode, 0)  # plain set replaces the temporary one
        self.assertEqual(self.user_file(), {"context.bands_k": dict(d["context.bands_k"]["value"], opus=[1, 2, 3])})

    def test_temporary_expired_reads_permanent_and_is_listed(self):
        os.makedirs(os.path.dirname(self.user))
        with open(self.user, "w", encoding="utf-8") as f:
            json.dump({"worker.wrap_up_pct": 60, "_temp": {"worker.wrap_up_pct": {"value": 50, "until": time.time() - 60}, "worker.caps_k.haiku": {"value": {"impl": 9}, "until": time.time() + 600}}}, f)
        self.assertEqual(json.loads(self.cfg("get", "worker.wrap_up_pct").stdout), 60)
        self.assertEqual(json.loads(self.cfg("get", "worker.caps_k.haiku").stdout), {"impl": 9})
        self.assertIn("temporary worker.wrap_up_pct = 50  expired at", self.cfg("show").stdout)
        self.assertEqual(self.cfg("set", "route.bar", "0.5").returncode, 0)  # any write drops expired rows
        self.assertEqual(list(self.user_file()["_temp"]), ["worker.caps_k.haiku"])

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

    def test_set_rejects_unknown_key_and_wrong_type(self):
        for args in (["no.such", "1"], ["route.room_min", "many"], ["route.room_min", "true"], ["context.bands_k", '[1, 2, 3]'], ["context.bands_k.opus", "[1, 2]"], ["route.bar.x", "1"], ["route.fallback.design", "3"]):
            r = self.cfg("set", *args)
            self.assertEqual(r.returncode, 2, args)
            self.assertTrue(r.stderr.startswith("config: "), r.stderr)
        self.assertFalse(os.path.exists(self.user))  # nothing written
        self.assertEqual(self.cfg("show", "--skill", "nosuch").returncode, 2)

    def test_show_lists_ignored_user_keys(self):
        os.makedirs(os.path.dirname(self.user))
        with open(self.user, "w", encoding="utf-8") as f:
            json.dump({"no.such": 1, "route.bar": "fast"}, f)
        show = self.cfg("show").stdout
        self.assertIn("ignored no.such: unknown key", show)
        self.assertIn('ignored route.bar: wrong type: "fast"', show)
        self.assertRegex(show, r"route\.bar = \S+  default\n")

    def test_accounts_by_name(self):
        acct = hashlib.sha256(b"uuid-work").hexdigest()[:12]
        os.makedirs(os.path.join(self.home, ".claude"))
        os.makedirs(os.path.join(self.home, ".claude-work"))
        os.makedirs(os.path.join(self.home, ".claude-nologin"))
        with open(os.path.join(self.home, ".claude-work", ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": "uuid-work"}}, f)
        r = self.cfg("accounts", "work", "--policy", "pace", "--plan", "max5x")
        self.assertEqual(r.returncode, 0, r.stderr)
        accounts = os.path.join(self.home, ".agent-pm-kit", "accounts.json")
        with open(accounts, encoding="utf-8") as f:
            self.assertEqual(json.load(f), {"accounts": {acct: {"policy": "pace", "plan": "max5x"}}})
        self.assertIn(f"work         {acct} policy pace plan max5x", self.cfg("accounts").stdout)
        self.assertEqual(self.cfg("accounts", "work", "--plan", "").returncode, 0)  # empty removes the field
        with open(accounts, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["accounts"][acct], {"policy": "pace"})
        self.assertEqual(self.cfg("accounts", "work", "--policy", "sometimes").returncode, 2)
        self.assertEqual(self.cfg("accounts", "nologin", "--policy", "burn").returncode, 2)  # no acct key to store under
        self.assertEqual(self.cfg("accounts", "nosuch", "--policy", "burn").returncode, 2)
        self.assertEqual(self.cfg("accounts", "--policy", "burn").returncode, 2)

    def test_non_claude_budgets_accept_overrides_and_list(self):
        group = "Claude and GPT models"
        now = time.time()
        reset = int(now + 3 * 86400)
        reset_at = datetime.fromtimestamp(now + 86400).isoformat(timespec="minutes")
        until = datetime.fromtimestamp(now + 3 * 3600).isoformat(timespec="minutes")
        self.write_budget_reading("codex", "codex", reset)
        self.write_budget_reading(group, "antigravity", reset, append=True)
        before_ag = next(r for r in self.quota_rows("antigravity") if r["acct"] == group)

        codex = self.cfg("accounts", "codex", "--policy", "burn", "--for", "2h", "--reset-at", reset_at)
        self.assertEqual(codex.returncode, 0, codex.stderr)
        agy = self.cfg("accounts", group, "--policy", "unlimited", "--until", until, "--reset-at", reset_at)
        self.assertEqual(agy.returncode, 0, agy.stderr)
        after_ag = next(r for r in self.quota_rows("antigravity") if r["acct"] == group)
        self.assertGreater(after_ag["room"], before_ag["room"])
        stored = self.accounts()
        self.assertEqual(stored["codex"]["reset_ref"], reset)
        self.assertEqual(stored[group]["reset_ref"], reset)
        listing = self.cfg("accounts").stdout
        self.assertRegex(listing, r"codex\s+codex policy burn until ")
        self.assertIn(f"{group} {group} policy unlimited until ", listing)
        self.assertIn(" reset-at ", listing)

        before = self.accounts()
        for budget in ("codex", group):
            for flag, value in (("--plan", "pro"), ("--provider", "instance-1")):
                r = self.cfg("accounts", budget, flag, value)
                self.assertEqual(r.returncode, 2, (budget, flag, r.stderr))
                self.assertIn("apply only to Claude accounts", r.stderr)
        self.assertEqual(self.accounts(), before)

        self.assertEqual(self.cfg("accounts", "codex", "--policy", "", "--for", "", "--reset-at", "").returncode, 0)
        self.assertEqual(self.cfg("accounts", group, "--policy", "", "--until", "", "--reset-at", "").returncode, 0)
        self.assertNotIn("codex", self.accounts())
        self.assertNotIn(group, self.accounts())

    def test_codex_reset_at_changes_quota_status_and_route_rank_room(self):
        now = time.time()
        reset = int(now + 84 * 3600)
        early_text = datetime.fromtimestamp(now + 42 * 3600).isoformat(timespec="minutes")
        self.write_budget_reading("codex", "codex", reset)

        before_status = next(r for r in self.quota_rows("codex") if r["acct"] == "codex")
        self.assertAlmostEqual(before_status["room"], 1.0, delta=0.15)  # 50 % used with 84 h of the 168 h week left
        before_rank = self.run_script(os.path.join(SCRIPTS, "route.py"), "--state", self.state, "rank", "bounded", "--json")
        self.assertEqual(before_rank.returncode, 0, before_rank.stderr)
        before_doc = json.loads(before_rank.stdout)
        before_row = next(r for r in before_doc["accounts"] if r["acct"] == "codex")

        set_reset = self.cfg("accounts", "codex", "--reset-at", early_text)
        self.assertEqual(set_reset.returncode, 0, set_reset.stderr)
        after_status = next(r for r in self.quota_rows("codex") if r["acct"] == "codex")
        self.assertGreater(after_status["room"], before_status["room"])
        self.assertAlmostEqual(after_status["room"], 2.0, delta=0.2)  # 50 % used with 42 h of the 168 h week left

        after_rank = self.run_script(os.path.join(SCRIPTS, "route.py"), "--state", self.state, "rank", "bounded", "--json")
        self.assertEqual(after_rank.returncode, 0, after_rank.stderr)
        after_doc = json.loads(after_rank.stdout)
        after_row = next(r for r in after_doc["accounts"] if r["acct"] == "codex")
        self.assertGreater(after_row["room"], before_row["room"])

        removed = self.cfg("accounts", "codex", "--reset-at", "")
        self.assertEqual(removed.returncode, 0, removed.stderr)
        self.assertNotIn("codex", self.accounts())

    def test_window_reset_cleanup_handles_codex_and_antigravity_budgets(self):
        group = "Gemini Models"
        now = time.time()
        reset = int(now + 3 * 86400)
        reset_at = datetime.fromtimestamp(now + 86400).isoformat(timespec="minutes")
        self.write_budget_reading("codex", "codex", reset)
        self.write_budget_reading(group, "antigravity", reset, append=True)
        for budget in ("codex", group):
            r = self.cfg("accounts", budget, "--reset-at", reset_at)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(self.accounts()[budget]["reset_ref"], reset)

        next_reset = reset + 7 * 86400
        self.write_budget_reading("codex", "codex", next_reset, append=True)
        self.write_budget_reading(group, "antigravity", next_reset, append=True)
        self.assertTrue(self.sampler_pass())
        self.assertNotIn("codex", self.accounts())
        self.assertNotIn(group, self.accounts())

    def test_for_and_until_store_an_end_between_the_clock_readings(self):
        acct = self.login_work()
        b = time.time()
        r = self.cfg("accounts", "work", "--policy", "burn", "--for", "2h")
        a = time.time()
        self.assertEqual(r.returncode, 0, r.stderr)
        until = self.accounts()[acct]["policy_until"]
        self.assertIsInstance(until, int)  # epoch seconds
        self.assertTrue(int(b) + 2 * 3600 <= until <= int(a) + 2 * 3600)  # now + 2 h, now read inside the call
        self.assertIn("policy burn until ", self.cfg("accounts").stdout)
        b = time.time()
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--until", "09:00").returncode, 0)
        a = time.time()
        until = self.accounts()[acct]["policy_until"]
        self.assertTrue(b < until <= a + 24 * 3600)  # the next 09:00 is within one day
        self.assertEqual(datetime.fromtimestamp(until).strftime("%H:%M"), "09:00")

    def test_plain_policy_is_permanent_and_empty_end_removes_it(self):
        acct = self.login_work()
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--for", "30m").returncode, 0)
        self.assertEqual(self.cfg("accounts", "work", "--until", "").returncode, 0)  # the end goes, the policy stays
        self.assertEqual(self.accounts()[acct], {"policy": "burn"})
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--for", "30m").returncode, 0)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "pace").returncode, 0)  # a plain set replaces the override
        self.assertEqual(self.accounts()[acct], {"policy": "pace"})

    def test_every_policy_name_accepted_unknown_exit_2(self):
        acct = self.login_work()
        for pol in ("pace", "burn", "unlimited", "stop"):  # SKILL §2.1; quota_status.apply_policy handles each
            self.assertEqual(self.cfg("accounts", "work", "--policy", pol, "--until", "").returncode, 0, pol)  # --until "": permanent, burn too
            self.assertEqual(self.accounts()[acct], {"policy": pol})
        self.assertEqual(self.cfg("accounts", "work", "--policy", "unlimited", "--for", "2h").returncode, 0)  # an override like the others
        self.assertIn("policy unlimited until ", self.cfg("accounts").stdout)
        r = self.cfg("accounts", "work", "--policy", "turbo")
        self.assertEqual(r.returncode, 2)
        self.assertIn("unlimited", r.stderr)  # the error lists the names

    def write_log(self, acct, reset, used7=5):
        os.makedirs(os.path.join(self.home, ".agent-pm-kit"), exist_ok=True)
        with open(os.path.join(self.home, ".agent-pm-kit", "usage-log.jsonl"), "w", encoding="utf-8") as f:
            for t, r in ((time.time() - 7200, reset - 7 * 86400), (time.time() - 60, reset)):  # the latest reading's window is the one in force
                f.write(json.dumps({"t": t, "acct": acct, "used5": 1, "reset5": t + 3600, "used7": used7, "reset": r}) + "\n")

    def write_budget_reading(self, budget, platform, reset, used7=50, append=False):
        os.makedirs(self.state, exist_ok=True)
        t = time.time()
        if platform == "antigravity":
            row = {"t": t, "platform": platform, "group": budget, "window": "weekly", "used_pct": used7, "reset_t": reset}
        else:
            row = {"t": t, "platform": platform, "acct": budget, "used7": used7, "reset": reset}
        with open(os.path.join(self.state, "usage-log.jsonl"), "a" if append else "w", encoding="utf-8") as f:
            f.write(json.dumps(row) + "\n")

    def quota_rows(self, platform):
        r = self.run_script(os.path.join(SCRIPTS, "quota_status.mjs"), "--json", "--platform", platform)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    def test_burn_and_unlimited_without_end_stop_at_the_7d_reset(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        for pol in ("burn", "unlimited"):
            self.assertEqual(self.cfg("accounts", "work", "--policy", pol).returncode, 0, pol)
            self.assertEqual(self.accounts()[acct], {"policy": pol, "policy_until": reset, "policy_end": "7d_reset"})
            self.assertIn(f"policy {pol} until ", self.cfg("accounts").stdout)
            self.assertIn("(7d reset)", self.cfg("accounts").stdout)
            e = self.accounts()
            self.assertEqual(q.policy_of(e, acct, reset - 1), pol)
            self.assertEqual(q.policy_of(e, acct, reset), "pace")  # the reset passed: pace (twin: tests/test_config.mjs policyOf)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--for", "2h").returncode, 0)  # an explicit end is the manager's: no reset marker
        self.assertNotIn("policy_end", self.accounts()[acct])
        self.assertEqual(self.cfg("accounts", "work", "--policy", "pace").returncode, 0)  # other policies stay permanent
        self.assertEqual(self.accounts()[acct], {"policy": "pace"})

    def test_burn_without_reading_ends_within_one_week(self):
        acct = self.login_work()
        b = time.time()
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn").returncode, 0)  # no usage log: now + 7 d, the latest a reset can be
        e = self.accounts()[acct]
        self.assertEqual(set(e), {"policy", "policy_until"})
        self.assertTrue(int(b) + 7 * 86400 <= e["policy_until"] <= time.time() + 7 * 86400)
        self.write_log(acct, int(time.time()) - 60)  # a reading whose reset has passed: the same bound
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn").returncode, 0)
        self.assertNotIn("policy_end", self.accounts()[acct])

    def test_stop_alone_ends_at_its_even_rate_or_the_7d_reset(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "stop").returncode, 0)
        self.assertEqual(self.accounts()[acct], {"policy": "stop", "policy_until": reset, "policy_end": "even"})
        self.assertIn("policy stop until ", self.cfg("accounts").stdout)
        self.assertIn("(even rate or 7d reset)", self.cfg("accounts").stdout)
        e = self.accounts()
        self.assertEqual(q.policy_of(e, acct, reset - 1), "stop")  # in force until the file drops it or the reset
        self.assertEqual(q.policy_of(e, acct, reset), "pace")  # twin: tests/test_config.mjs policyOf

    def test_stop_with_for_or_until_is_a_plain_time_end(self):
        acct = self.login_work()
        self.write_log(acct, int(time.time()) + 3 * 86400)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "stop", "--for", "2h").returncode, 0)
        self.assertEqual(set(self.accounts()[acct]), {"policy", "policy_until"})  # an explicit end: no even marker
        self.assertEqual(self.cfg("accounts", "work", "--until", "").returncode, 0)  # the end goes: permanent
        self.assertEqual(self.accounts()[acct], {"policy": "stop"})

    def test_stop_ends_when_the_sampler_sees_used7_at_its_even_rate(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400  # 4 of 7 d elapsed: even share 57.1 %
        self.write_log(acct, reset, used7=90)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "stop").returncode, 0)
        self.assertFalse(self.sampler_pass())  # ahead +33: stays
        self.assertEqual(self.accounts()[acct]["policy_end"], "even")
        self.write_log(acct, reset, used7=40)
        self.assertTrue(self.sampler_pass())  # ahead -17: policy, policy_until, policy_end dropped; the empty entry goes
        self.assertNotIn(acct, self.accounts())
        self.assertIn("policy pace", self.cfg("accounts").stdout)

    def sampler_pass(self):
        """The sampler's write after a quota sample, on this temp HOME's files. -> True when it rewrote accounts.json."""
        st = os.path.join(self.home, ".agent-pm-kit")
        return quota_sample.end_window_overrides(os.path.join(st, "accounts.json"), os.path.join(st, "usage-log.jsonl"), time.time())

    def test_burn_ends_early_when_the_window_resets_before_its_end(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--plan", "max5x").returncode, 0)
        self.assertFalse(self.sampler_pass())  # same window: nothing to write
        self.assertIn("policy burn until ", self.cfg("accounts").stdout)
        self.write_log(acct, int(time.time()) + 7 * 86400)  # the manager's early reset: resets_at a week out
        self.assertIn("policy burn until ", self.cfg("accounts").stdout)  # readers: time rule only, until the sampler writes
        self.assertTrue(self.sampler_pass())
        self.assertEqual(self.accounts()[acct], {"plan": "max5x"})  # the override went whole, the plan stays
        self.assertIn("policy pace", self.cfg("accounts").stdout)
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn").returncode, 0)  # set again in the new window: ends at its reset
        self.assertEqual(self.accounts()[acct]["policy_end"], "7d_reset")

    def test_unknown_stored_policy_reads_as_stored_and_survives_a_write(self):
        """No shim: a stored name outside POLICIES reads as itself (quota_lib.policy_of), and a write drops only expired overrides, so it stays until the owner changes it."""
        acct = self.login_work()
        os.makedirs(os.path.join(self.home, ".agent-pm-kit"), exist_ok=True)
        with open(os.path.join(self.home, ".agent-pm-kit", "accounts.json"), "w", encoding="utf-8") as f:
            json.dump({"accounts": {acct: {"policy": "nope", "plan": "max5x"}}}, f)
        self.assertIn("policy nope plan max5x", self.cfg("accounts").stdout)
        self.assertEqual(self.cfg("accounts", "work", "--provider", "p1").returncode, 0)
        self.assertEqual(self.accounts()[acct], {"policy": "nope", "plan": "max5x", "t3_provider": "p1"})

    def test_reset_at_stored_with_its_reference_listed_and_removed(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        b = time.time()
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "09:00").returncode, 0)
        e = self.accounts()[acct]
        self.assertEqual(e["reset_ref"], reset)
        self.assertTrue(b < e["reset_at"] <= b + 86400)
        self.assertNotIn("policy", e)  # independent of --policy
        self.assertIn(" reset-at ", self.cfg("accounts").stdout)
        self.write_log(acct, int(time.time()) + 7 * 86400)  # the window reset: the sampler ends reset_at
        self.assertTrue(self.sampler_pass())
        self.assertNotIn(acct, self.accounts())  # nothing else was stored
        self.assertNotIn(" reset-at ", self.cfg("accounts").stdout)
        self.assertEqual(self.cfg("accounts", "work", "--plan", "pro").returncode, 0)
        self.assertEqual(self.accounts()[acct], {"plan": "pro"})
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "09:00").returncode, 0)
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "").returncode, 0)
        self.assertEqual(self.accounts()[acct], {"plan": "pro"})
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "2000-01-01T00:00").returncode, 2)  # past

    def test_reset_at_after_the_provider_reset_exit_2(self):
        acct = self.login_work()
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)
        after = datetime.fromtimestamp(reset + 3600).isoformat(timespec="minutes")
        r = self.cfg("accounts", "work", "--reset-at", after)
        self.assertEqual(r.returncode, 2)
        self.assertIn("after the provider's own 7 d reset", r.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.home, ".agent-pm-kit", "accounts.json")))  # nothing written

    def test_reset_at_without_a_live_reading_gets_its_reference_from_the_sampler(self):
        acct = self.login_work()
        self.write_log(acct, int(time.time()) - 60)  # newest reading's reset passed: it names an old window
        self.assertEqual(self.cfg("accounts", "work", "--reset-at", "2099-01-01T00:00").returncode, 0)  # no live provider reset: no bound
        self.assertNotIn("reset_ref", self.accounts()[acct])
        reset = int(time.time()) + 3 * 86400
        self.write_log(acct, reset)  # the next reading: the window in force
        self.assertTrue(self.sampler_pass())
        self.assertEqual(self.accounts()[acct]["reset_ref"], reset)
        self.write_log(acct, reset + 7 * 86400)  # that window reset: the reset-at ends
        self.assertTrue(self.sampler_pass())
        self.assertNotIn(acct, self.accounts())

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

    def test_end_flags_errors_exit_2_and_write_nothing(self):
        acct = self.login_work()
        self.assertEqual(self.cfg("accounts", "work", "--policy", "burn", "--for", "2h").returncode, 0)
        before = self.accounts()
        for args in (["accounts", "work", "--for", "2h"],  # no --policy
                     ["accounts", "work", "--until", "09:00"],  # no --policy
                     ["accounts", "work", "--policy", "burn", "--until", "09:00", "--for", "2h"],  # both: mutually exclusive
                     ["accounts", "work", "--policy", "burn", "--for", "1x"],
                     ["accounts", "work", "--policy", "burn", "--until", "2000-01-01T00:00"],  # already past
                     ["accounts", "work", "--policy", "burn", "--until", "25:00"],
                     ["accounts", "--until", "09:00"]):  # no NAME
            r = self.cfg(*args)
            self.assertEqual(r.returncode, 2, (args, r.stderr))
        self.assertEqual(self.accounts(), before)
        self.assertIn(acct, before)

    def test_write_drops_expired_override_with_its_policy(self):
        acct = self.login_work()
        os.makedirs(os.path.join(self.home, ".agent-pm-kit"), exist_ok=True)
        expired = int(time.time()) - 3600  # an hour ago
        with open(os.path.join(self.home, ".agent-pm-kit", "accounts.json"), "w", encoding="utf-8") as f:
            json.dump({"accounts": {acct: {"policy": "burn", "policy_until": expired, "plan": "max5x"}}}, f)
        self.assertIn("policy pace (burn expired at ", self.cfg("accounts").stdout)  # read-only: the file is not rewritten
        with open(os.path.join(self.home, ".agent-pm-kit", "accounts.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["accounts"][acct]["policy_until"], expired)
        self.assertEqual(self.cfg("accounts", "work", "--plan", "pro").returncode, 0)
        self.assertEqual(self.accounts(), {acct: {"plan": "pro"}})  # keeping only the end would revive burn


class Expiry(unittest.TestCase):
    """In process, `now` injected: the expectations are local-clock constructors, never the code under test."""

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

    def test_parse_when_hhmm_rolls_over_when_passed(self):
        now = self.NOW
        self.assertEqual(cfgtool.parse_when("18:06", now), int(datetime(2026, 12, 1, 18, 6).timestamp()))
        self.assertEqual(cfgtool.parse_when("23:59", now), int(datetime(2026, 12, 1, 23, 59).timestamp()))
        self.assertEqual(cfgtool.parse_when("18:05", now), int(datetime(2026, 12, 2, 18, 5).timestamp()))  # equal to now = passed
        self.assertEqual(cfgtool.parse_when("09:00", now), int(datetime(2026, 12, 2, 9, 0).timestamp()))
        self.assertEqual(cfgtool.parse_when("0:00", now), int(datetime(2026, 12, 2, 0, 0).timestamp()))
        for bad in ("24:00", "12:60"):
            with self.assertRaises(cfgtool.UsageError, msg=bad):
                cfgtool.parse_when(bad, now)

    def test_parse_when_iso(self):
        now = self.NOW
        self.assertEqual(cfgtool.parse_when("2026-12-02T09:00", now), int(datetime(2026, 12, 2, 9, 0).timestamp()))  # naive = local
        self.assertEqual(cfgtool.parse_when("2026-12-02T01:00+00:00", now), int(datetime(2026, 12, 2, 1, 0, tzinfo=timezone.utc).timestamp()))
        for bad in ("2026-12-01T18:05", "2026-12-01T10:00", "2026-13-01T10:00", "soon"):  # equal, past, invalid date, not a time
            with self.assertRaises(cfgtool.UsageError, msg=bad):
                cfgtool.parse_when(bad, self.NOW)

    def test_parse_for_units(self):
        now = self.NOW
        self.assertEqual(cfgtool.parse_for("30m", now), int(now) + 30 * 60)  # spec: m = 60 s
        self.assertEqual(cfgtool.parse_for("3h", now), int(now) + 3 * 3600)
        self.assertEqual(cfgtool.parse_for("2d", now), int(now) + 2 * 24 * 3600)
        for bad in ("0m", "1.5h", "3", "h", "2w", "-1h", ""):
            with self.assertRaises(cfgtool.UsageError, msg=bad):
                cfgtool.parse_for(bad, now)

    def test_listing_text(self):
        now = self.NOW
        entries = {
            "live": {"policy": "burn", "policy_until": datetime(2026, 12, 1, 20, 0).timestamp()},  # after NOW (18:05)
            "passed": {"policy": "burn", "policy_until": datetime(2026, 12, 1, 9, 0).timestamp()},
            "later": {"policy": "burn", "policy_until": datetime(2026, 12, 3, 9, 0).timestamp()},
            "permanent": {"policy": "pace"},
        }
        self.assertEqual(cfgtool.policy_text(entries, "live", now), "policy burn until 20:00")
        self.assertEqual(cfgtool.policy_text(entries, "passed", now), "policy pace (burn expired at 09:00)")
        self.assertEqual(cfgtool.policy_text(entries, "later", now), "policy burn until 2026-12-03 09:00")
        self.assertEqual(cfgtool.policy_text(entries, "permanent", now), "policy pace")
        self.assertEqual(cfgtool.policy_text(entries, "unlisted", now), "policy pace")

    def test_expire_stale_drops_whole_override(self):
        now = self.NOW
        entries = {"a": {"policy": "burn", "policy_until": now - 60, "plan": "max5x"},
                   "b": {"policy": "burn", "policy_until": now + 60},
                   "c": {}}
        cfgtool.expire_stale(entries, now)
        self.assertEqual(entries, {"a": {"plan": "max5x"}, "b": {"policy": "burn", "policy_until": now + 60}})


# Unit each numeric key's suffix declares -> how that number would be written in prose. A numeric key without a known suffix fails: it has to declare its unit.
UNIT = {
    "_s": lambda v: rf"(?<![\w.]){v} ?(s|seconds?)\b",
    "_min": lambda v: rf"(?<![\w.]){v} ?min(utes?)?\b",
    "_ratio": lambda v: rf"(?<![\w.]){re.escape(str(v))}(?![\w.]?\d)",
    "_logit": lambda v: rf"(?<![\w.]){re.escape(str(v))}(?![\w.]?\d)",  # an sd on the log-odds scale: a bare number
    "_p": lambda v: rf"(?<![\w.]){re.escape(str(v))}(?![\w.]?\d)",  # a probability (0-1): the decimal as written
    "_h": lambda v: rf"(?<![\w.]){v} ?(h|hours?)\b",
    "_pct": lambda v: rf"(?<![\w.]){v} ?%",
    "_k": lambda v: rf"(?<![\w.]){v} ?[kK]\b",
    "_kb": lambda v: rf"(?<![\w.]){v} ?(KB|kB|kilobytes?)\b",
    "_intervals": lambda v: rf"(?<![\w.]){v} (?:new )?intervals",
    "_pts": lambda v: rf"(?:[≥>]=? ?{v}(?![\w.]?\d)|(?<![\w.]){v} points)",
    "_wakes": lambda v: rf"(?<![\w.]){v} (?:\w+ )?wakes",
    "_sends": lambda v: rf"(?<![\w.]){v} (?:\w+ )?(?:sends|attempts)",
    "_n": lambda v: rf"(?<![\w.]){v} (?:\w+ )?(?:outcomes|attempts|pseudo-counts?)",
    ".bar": lambda v: rf"(?<![\w.]){re.escape(str(v))}(?!\d)",
}


class Trial(unittest.TestCase):
    """route.* shipped values: the ladder string parses to disjoint rungs of route_log kinds; bar, climb_n and trust keep their types."""

    def test_shipped_ladder_and_numbers(self):
        import route_log as rl
        d = defaults()
        kinds = [k for rung in d["route.ladder"]["value"].split("/") for k in rung.split()]
        self.assertEqual(len(kinds), len(set(kinds)))  # each kind in one rung
        self.assertLessEqual(set(kinds), set(rl.KINDS))
        self.assertIs(type(d["route.climb_n"]["value"]), int)
        self.assertGreaterEqual(d["route.climb_n"]["value"], 1)
        self.assertIsInstance(d["route.bar"]["value"], float)
        self.assertTrue(0 < d["route.bar"]["value"] < 1)
        self.assertTrue(d["route.trust"]["allow_off"])

    def test_shipped_model_effort_caps_are_uniform(self):
        trust = defaults()["route.trust"]["value"]
        self.assertTrue({"gemini-4-neon", "gemini-4-hydrogen"} <= set(trust))
        self.assertEqual(set(trust.values()), {"max"})


class Choices(unittest.TestCase):
    def test_default_range_choices_are_the_report_presets(self):
        # the config entry's choices restate quota_report.RANGE_PRESETS names: read that table from source (importing the report pulls the whole tool)
        with open(os.path.join(ROOT, "skills", SKILL, "scripts", "quota_report.py"), encoding="utf-8") as f:
            line = next(x for x in f if x.startswith("RANGE_PRESETS = "))
        self.assertEqual(defaults()["report.default_range"]["choices"], re.findall(r'\["(\w+)",', line))

    def test_value_outside_choices_ignored_and_listed(self):
        with tempfile.TemporaryDirectory() as home:
            os.makedirs(os.path.join(home, ".agent-pm-kit", SKILL))
            with open(os.path.join(home, ".agent-pm-kit", SKILL, "config.json"), "w", encoding="utf-8") as f:
                json.dump({"report.default_range": {"5h": "2d"}}, f)
            env = {k: v for k, v in os.environ.items() if k not in AMBIENT}
            env.update(HOME=home, USERPROFILE=home)
            run = lambda *a: subprocess.run([sys.executable, "-I", TOOL, *a], env=env, capture_output=True, text=True, encoding="utf-8", timeout=120)
            self.assertEqual(json.loads(run("get", "report.default_range").stdout), defaults()["report.default_range"]["value"])
            self.assertIn("ignored report.default_range: wrong type", run("show").stdout)
            self.assertEqual(run("set", "report.default_range.5h", "2d").returncode, 2)
            self.assertEqual(run("set", "report.default_range.5h", "3d").returncode, 0)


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
                    elif isinstance(v, dict) and k.endswith("_k"):  # `default` + family entries (worker.caps_k): every numeric leaf
                        leaves = [x for e in v.values() for x in (e.values() if isinstance(e, dict) else [e]) if type(x) in (int, float)]
                        out += [(f"{k} {x}", UNIT["_k"](x)) for x in leaves]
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
        for k, text in (("fit.min_intervals", "has >= 20 new intervals;"),
                        ("worker.caps_k 300", "| ~300k |"), ("worker.wrap_up_pct", "about 70 % of it"),
                        ("route.climb_n", "worth 5 own outcomes")):
            self.assertRegex(text, pats[k], k)


if __name__ == "__main__":
    unittest.main()
