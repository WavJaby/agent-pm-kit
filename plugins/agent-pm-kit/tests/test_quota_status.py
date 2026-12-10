"""quota_status.py: per-account state and room (route_pick.account_row) on hand-built account dicts, the printed line and --json rows,
and a real run under a temp HOME whose printed lines lib/pace.mjs summarize() reads back.

Expected values are derived by hand from the fixture numbers (comments next to each), never by calling the code under test.
Reads: skills/delegation-orchestrator/scripts/quota_status.py, route_pick.py, lib/pace.mjs (node)
Default: read-only (temp HOME only)
"""
import hashlib, json, os, subprocess, sys, tempfile, time, unittest
from datetime import datetime

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts")
sys.path.insert(0, SCRIPTS)
import route_pick as rp  # noqa: E402
import quota_status as qs  # noqa: E402

NOW = 1_800_000_000
H = 3600
WEEK_H = 168  # route_pick.WEEK_S = 7 d: time-left % = 100 x hours left / 168


def acct(ac="aaaa00000001", *, policy="pace", used7=50.0, reset7_h=84, used5=10.0, reset5_h=2, run5=0.0, stale=False, age_min=1.0,
         harness="claude-code", name=None, t3_provider=None):
    """Account dict as route.build_accounts makes it; 7 d reset 84 h ahead = half the week left (time-left 50 %)."""
    return {"acct": ac, "budget": ac, "harness": harness, "platform": "claude", "policy": policy, "plan": "pro", "reset_at": None,
            "name": name, "t3_provider": t3_provider, "used7": used7, "reset7": NOW + reset7_h * H, "scoped7": None,
            "used5": used5, "reset5": None if reset5_h is None else NOW + reset5_h * H, "age_min": age_min, "stale": stale}


def row(a, run5=0.0, run7=0.0):
    """account_row at NOW with the running dispatches the route passes in."""
    return rp.account_row(a, run7, run5, NOW)


def when(t):
    return datetime.fromtimestamp(t).strftime("%m-%d %H:%M")


class AccountRoom(unittest.TestCase):
    """route_pick.account_row: one formula for room and closing reasons (quota_status prints it, pick() uses it)."""

    def test_open_room_is_the_share_of_the_week_left(self):
        r = row(acct())
        self.assertEqual(r["closed"], "")
        self.assertEqual(r["room"], 1.0)  # left 50 % / time-left 50 % (84 of 168 h)
        self.assertEqual((r["left_pct"], r["time_left_pct"], r["used5"]), (50.0, 50.0, 10.0))

    def test_burn_and_unlimited_are_first(self):
        self.assertEqual(row(acct(policy="burn"))["first"], True)
        self.assertEqual(row(acct(policy="unlimited"))["first"], True)
        self.assertEqual(row(acct(policy="pace"))["first"], False)

    def test_each_closing_reason(self):
        cases = {
            "stop": acct(policy="stop"),  # policy stop: closed whatever the windows say
            "stale 12m": acct(stale=True, age_min=12.0),  # reading 12 min old, past the sampler's stale line
            "7d full": acct(used7=100.0),  # used7 100: left 0, room 0.00
            "5h full": acct(used5=100.0),  # used5 100 on the 5 h window
            "5h": acct(used5=10.0),  # 10 + 95 running on the 5 h window = 105 > 100
            "": acct(),
        }
        for want, a in cases.items():
            run5 = 95.0 if want == "5h" else 0.0
            got = row(a, run5=run5)["closed"]
            self.assertEqual(got, want)
        self.assertEqual(row(acct(used7=100.0))["room"], 0.0)
        self.assertEqual(row(acct(policy="stop"))["room"], 1.0)  # room is still computed for a stopped account

    def test_no_reading_has_no_room(self):
        a = acct(used7=None)
        r = row(a)
        self.assertEqual((r["closed"], r["room"], r["used5"]), ("no reading", None, None))

    def test_reset_passed_counts_the_week_as_fresh(self):
        r = row(acct(reset7_h=-1))  # window over: 0 % used, the full week left (time-left 100 %): room 100 / 100
        self.assertEqual((r["used7"], r["time_left_pct"], r["room"], r["closed"]), (0.0, 100.0, 1.0, ""))


class StateAndLine(unittest.TestCase):
    def test_state_words(self):
        self.assertEqual(qs.state_of(row(acct())), "open")
        self.assertEqual(qs.state_of(row(acct(policy="burn"))), "first")
        self.assertEqual(qs.state_of(row(acct(policy="stop"))), "closed stop")
        self.assertEqual(qs.state_of(row(acct(stale=True, age_min=12.0))), "closed stale 12m")

    def test_line_of_an_open_account_with_a_label(self):
        # room 1.00; left 50 % of the week; time-left 50 %; used5 10; resets 84 h and 2 h ahead
        r = row(acct(name="work", t3_provider="prov_w"))
        got = qs.line(dict(r, state=qs.state_of(r)))
        self.assertEqual(got, f"aaaa00000001 [work, prov_w] open room 1.00 left 50 % time-left 50 % used5 10 7d reset {when(NOW + 84 * H)} 5h reset {when(NOW + 2 * H)}")

    def test_line_of_a_closed_account_without_a_reading_prints_dashes(self):
        a = acct(used7=None)
        r = row(a)
        got = qs.line(dict(r, state=qs.state_of(r)))
        self.assertEqual(got, "aaaa00000001 closed no reading room - left - % time-left - % used5 - 7d reset - 5h reset -")  # route_pick's no-reading row carries no reset


class Printed(unittest.TestCase):
    """quota_status.py run under a temp HOME: one line per account, the states and rooms that lib/pace.mjs reads back."""

    def _home(self, home, claude_rows, accounts, antigravity_rows=()):
        st = os.path.join(home, ".agent-pm-kit")
        os.makedirs(st)
        os.makedirs(os.path.join(home, ".claude-work"))
        with open(os.path.join(home, ".claude-work", ".claude.json"), "w", encoding="utf-8") as f:
            json.dump({"oauthAccount": {"accountUuid": "uuid-work"}}, f)
        with open(os.path.join(st, "usage-log.jsonl"), "w", encoding="utf-8") as f:
            f.writelines(json.dumps(r) + "\n" for r in [*claude_rows, *antigravity_rows])
        with open(os.path.join(st, "accounts.json"), "w", encoding="utf-8") as f:
            json.dump({"accounts": accounts}, f)

    def _run(self, home, *args):
        env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID")}
        env.update(HOME=home, USERPROFILE=home)
        return subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "quota_status.py"), *args], env=env, capture_output=True, text=True, encoding="utf-8", timeout=120)

    def test_real_run_states_rooms_and_pace_reads_them(self):
        work = hashlib.sha256(b"uuid-work").hexdigest()[:12]  # lib/account.mjs key of ~/.claude-work -> name work
        now = int(time.time())
        def cl(ac, t=now, used7=50, used5=10, reset7_h=84, reset5_h=2):  # one usage-log row per account, at its reading time
            return {"t": t, "acct": ac, "used5": used5, "reset5": t + reset5_h * H, "used7": used7, "reset": t + reset7_h * H}
        claude = [cl(work, used7=52, used5=88, reset7_h=26.8),  # 48 left, 15.95 % of the week left: room 48 / 15.95 = 3.01
                  cl("bbbb00000002"),  # burn: first, room 1.00
                  cl("cccc00000003", t=now - 1200, used7=20),  # 20 min old: past the 5 min stale line
                  cl("dddd00000004", used7=100),  # 7 d full: room 0.00
                  cl("eeee00000005")]  # stop by policy: room 1.00
        ag = [{"t": now, "platform": "antigravity", "group": "Claude and GPT models", "window": "7d", "used_pct": 30.0, "reset_t": now + 84 * H},
              {"t": now, "platform": "antigravity", "group": "Claude and GPT models", "window": "5h", "used_pct": 5.0, "reset_t": now + 2 * H}]
        accounts = {work: {"policy": "pace", "plan": "pro", "t3_provider": "prov_w"}, "bbbb00000002": {"policy": "burn", "plan": "pro"},
                    "cccc00000003": {"policy": "pace", "plan": "pro"}, "dddd00000004": {"policy": "pace", "plan": "pro"},
                    "eeee00000005": {"policy": "stop", "plan": "pro"}}
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            self._home(home, claude, accounts, ag)
            r = self._run(home)
            self.assertEqual(r.returncode, 0, r.stderr)
            lines = r.stdout.strip().split("\n")
            self.assertEqual(len(lines), 5, r.stdout)
            by = {ln.split(" ")[0]: ln for ln in lines}
            self.assertIn(f"{work} [work, prov_w] open room 3.01 left 48 % time-left 16 % used5 88 ", by[work])  # 48 / 15.95 = 3.01 (26.8 h of 168 h)
            self.assertIn("bbbb00000002 first room 1.00 left 50 % time-left 50 % used5 10 ", by["bbbb00000002"])
            self.assertIn("cccc00000003 closed stale 20m room 1.61 ", by["cccc00000003"])  # left 80 / time-left 83.67 h of 168 = 49.8 % -> 1.61
            self.assertIn("dddd00000004 closed 7d full room 0.00 left 0 % ", by["dddd00000004"])
            self.assertIn("eeee00000005 closed stop room 1.00 ", by["eeee00000005"])
            js = self._run(home, "--json", "--platform", "claude")
            self.assertEqual(js.returncode, 0, js.stderr)
            rows = json.loads(js.stdout)
            self.assertEqual({x["acct"]: x["state"] for x in rows}[work], "open")
            g = self._run(home, "--platform", "antigravity")
            self.assertEqual(g.returncode, 0, g.stderr)
            # left 70 / 50 = 1.40; the group's name has spaces and is the key
            self.assertIn("Claude and GPT models open room 1.40 left 70 % time-left 50 % used5 5 ", g.stdout)
            self._pace_reads(g.stdout, {"Claude and GPT models": ("open", 1.4)})
            self._pace_reads(r.stdout, {work: ("open", 3.01), "bbbb00000002": ("first", 1.0), "cccc00000003": ("closed", 1.61),
                                        "dddd00000004": ("closed", 0.0), "eeee00000005": ("closed", 1.0)})

    def _pace_reads(self, text, want):
        js = "import { summarize } from './lib/pace.mjs'; let t = ''; process.stdin.on('data', (d) => (t += d)).on('end', () => process.stdout.write(JSON.stringify(summarize('', t.replace(/\\r\\n/g, '\\n')).accts)));"
        p = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, input=text, capture_output=True, text=True, encoding="utf-8", timeout=60)
        self.assertEqual(p.returncode, 0, p.stderr)
        got = json.loads(p.stdout)
        self.assertEqual(set(got), set(want), text)
        for k, (state, room) in want.items():
            self.assertEqual(got[k]["closed"], state == "closed", k)
            self.assertAlmostEqual(got[k]["room"], room, places=2, msg=k)


class NoLog(unittest.TestCase):
    def test_stderr_names_log_and_setup_step(self):
        with tempfile.TemporaryDirectory() as home:
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "quota_status.py")], capture_output=True, text=True, env=dict(os.environ, HOME=home, USERPROFILE=home))
        self.assertEqual((r.returncode, r.stdout), (1, ""))
        self.assertIn("no usage log", r.stderr)
        self.assertIn("setup SKILL step 7", r.stderr)


if __name__ == "__main__":
    unittest.main()
