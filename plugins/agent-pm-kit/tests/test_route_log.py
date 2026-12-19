"""route_log: row schema, attempts, the open-attempt audit, quota_lib.task_of's Kind: line, the --by-task kind column, and the CLI on a temp state root.

Reads: skills/delegation-orchestrator/scripts (route_log, quota_lib, quota_fit); temp directories only
Default: read-only (library and CLI tests; writes temp files only, never the real state root)
"""
import argparse, contextlib, io, json, os, re, subprocess, sys, tempfile, unittest
from unittest import mock

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
PROJECT_TOOLS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "project-docs", "tools"))
sys.path.insert(0, SCRIPTS)
sys.path.insert(0, PROJECT_TOOLS)
import quota_fit as qf  # noqa: E402
import quota_lib as q  # noqa: E402
import route_log as rl  # noqa: E402
import docs_state as ds  # noqa: E402

S = "claude-haiku-5-5 xhigh claude-code @aaaa00000001"  # s: the first candidate of a chain
T = "claude-opus-5-5 medium claude-code @aaaa00000001"  # t: the escalation


class Schema(unittest.TestCase):
    def test_current_versions_and_legacy_rows(self):
        opus = "opus medium claude-code @acct"
        gpt = "gpt-6.2-sol medium codex @acct"
        rows = []
        for t, task, model_id, cand in [(1, "before", None, opus), (2, "old", "claude-opus-5-5", opus), (3, "between", None, opus), (4, "new", "claude-opus-5-10", opus), (5, "after", None, opus), (6, "gpt", "gpt-6.2-sol", gpt)]:
            rows.append(rl.dispatch_row(t, task, "bounded", cand, model_id=model_id))
            rows.append(rl.outcome_row(t + 0.1, task, cand, "done"))
        self.assertEqual([a["task"] for a in rl.current_attempts(rows)], ["new", "after", "gpt"])
        self.assertEqual(rl.current_versions(rows), {"opus": (5, 10)})
        self.assertNotIn("model_id", rl.check_row(rows[0]))
        self.assertEqual(rl.check_row(rows[2])["model_id"], "claude-opus-5-5")
        with self.assertRaises(ValueError):
            rl.dispatch_row(1, "bad", "bounded", opus, model_id="not valid")
        legacy = [r for r in rows if r["task"] in ("before", "between", "after")]
        self.assertEqual([a["task"] for a in rl.current_attempts(legacy)], ["before", "between", "after"])

    def test_release_date_in_an_id_is_no_version_part(self):
        opus = "opus medium claude-code @acct"
        rows = [rl.dispatch_row(1, "dated", "bounded", opus, model_id="claude-opus-5-5-20261120"), rl.dispatch_row(2, "plain", "bounded", opus, model_id="claude-opus-5-5")]
        self.assertEqual(rl.current_versions(rows), {"opus": (5, 5)})
        self.assertEqual([a["task"] for a in rl.current_attempts(rows)], ["dated", "plain"])

    def test_current_version_controls_results_and_costs(self):
        import route_pick as rp
        import bench_lib as bl
        cand = "opus medium claude-code @acct"
        rows, tasks = [], []
        for t, name, version, usd in [(1, "old", "claude-opus-5-5", 100), (2, "new1", "claude-opus-5-10", 2), (3, "new2", None, 4), (4, "new3", None, 6)]:
            rows.extend([rl.dispatch_row(t, name, "bounded", cand, model_id=version), rl.outcome_row(t + 0.1, name, cand, "done")])
            tasks.append({"task": name, "kind": "bounded", "usd": {"opus": usd}})
        self.assertEqual([o["task"] for o in rp.log_obs(rows)], ["new1", "new2", "new3"])
        with tempfile.TemporaryDirectory() as d, mock.patch.object(rl, "read_rows", return_value=(rows, 0)), mock.patch.object(bl, "load", return_value=({}, None)), mock.patch.object(rp, "bench_view", return_value={"task_cost": {("opus", "medium"): (2, "test")}}):
            self.assertEqual(qf.cost_stats(tasks, d), ({"value": 2.0, "n": 1}, {"value": 1.5, "n": 1}))  # median 4 / benchmark 2; p80 6 / median 4

    def test_candidate_text_and_dict_agree(self):
        c = rl.candidate(S)
        self.assertEqual(c, {"model": "claude-haiku-5-5", "effort": "xhigh", "harness": "claude-code", "budget": "aaaa00000001"})
        self.assertEqual(rl.candidate(c), c)
        self.assertEqual(rl.cand_str(c), S)

    def test_rows_hold_schema_keys_only(self):
        d = rl.dispatch_row(10.5, "t1", "bounded", S, chain=[S, T], session="thread:delegated-task:1")
        self.assertEqual(set(d), {"v", "type", "t", "task", "kind", "chain", "candidate", "session"})
        old = {**d, "rank": 1, "score": 0.31, "best": {"chain": [T], "gate": None}, "tie": False, "x": {"files": 7, "root_cause": True}}
        self.assertEqual(rl.check_row(old), d)
        self.assertEqual(d["chain"], [rl.candidate(S), rl.candidate(T)])
        routed = rl.dispatch_row(10.5, "t1", "bounded", S, id="agent-1")
        self.assertEqual(routed["id"], "agent-1")
        self.assertNotIn("id", rl.check_row(d))  # old dispatch rows still load
        o = rl.outcome_row(11, "t1", S, "fail", cause="model")
        self.assertEqual(set(o), {"v", "type", "t", "task", "candidate", "outcome", "cause"})
        done = rl.outcome_row(12, "t1", S, "done")
        self.assertIs(done["first"], True)
        with self.assertRaisesRegex(ValueError, "requires --cause"):
            rl.outcome_row(13, "t1", S, "fail")
        with self.assertRaisesRegex(ValueError, "only valid with fail"):
            rl.outcome_row(14, "t1", S, "done", cause="model")
        report = rl.report_row(12, "t1", S, "agent-1", project="C:/repo")
        self.assertEqual(set(report), {"v", "type", "t", "task", "candidate", "id", "project"})
        self.assertEqual(rl.check_row(json.loads(json.dumps(report))), report)
        reasoned = rl.dispatch_row(13, "t1", "bounded", S, project="C:/repo", reason="manager choice")
        self.assertEqual(reasoned["reason"], "manager choice")
        self.assertEqual(rl.check_row(reasoned), reasoned)

    def test_legacy_outcomes_load_with_model_cause_and_ungraded_done(self):
        with tempfile.TemporaryDirectory() as d:
            old_rows = [
                {"v": 1, "type": "outcome", "t": 1, "task": "old-fail", "candidate": rl.candidate(S), "outcome": "fail"},
                {"v": 1, "type": "outcome", "t": 2, "task": "old-done", "candidate": rl.candidate(S), "outcome": "done"},
            ]
            path = rl.log_path(d)
            os.makedirs(os.path.dirname(path))
            original = "".join(json.dumps(row) + "\n" for row in old_rows)
            with open(path, "w", encoding="utf-8") as f:
                f.write(original)
            rows, bad = rl.read_rows(d)
            self.assertEqual(bad, 0)
            self.assertEqual((rows[0]["outcome"], rows[0]["cause"]), ("fail", "model"))
            self.assertNotIn("first", rows[1])
            with open(path, encoding="utf-8") as f:
                self.assertEqual(f.read(), original)

    def test_pick_row_schema_and_empty_result(self):
        selected = {"model": "gpt-6.2-sol", "effort": "max", "harness": "codex", "budget": "codex"}
        got = rl.pick_row(10.5, "bounded", "C:/repo", selected, 0.9, 1.25)
        want = {"v": 1, "type": "pick", "t": 10.5, "kind": "bounded", "project": "C:/repo", "pick": selected, "P": 0.9, "room": 1.25}
        self.assertEqual(got, want)
        self.assertEqual(rl.check_row(got), want)
        unknown = rl.pick_row(11, "bounded", "C:/repo", {**selected, "budget": "quota-unknown"}, 0.9, None)
        self.assertEqual((unknown["pick"]["budget"], unknown["P"], unknown["room"]), ("quota-unknown", 0.9, None))
        self.assertEqual(rl.check_row(unknown), unknown)
        none = rl.pick_row(11, "bounded", "C:/repo", None, None, None)
        self.assertEqual(none, {"v": 1, "type": "pick", "t": 11.0, "kind": "bounded", "project": "C:/repo", "pick": None, "P": None, "room": None})
        sp_wall = rl.pick_row(12, "bounded", "C:/repo", selected, 0.9, 1.25, surplus={"basis": "wall", "n": 12})
        self.assertEqual(sp_wall["surplus"], {"basis": "wall", "n": 12})
        self.assertEqual(rl.check_row(json.loads(json.dumps(sp_wall))), sp_wall)
        sp_prior = rl.pick_row(12, "bounded", "C:/repo", selected, 0.9, 1.25, surplus={"basis": "prior", "n": 0})
        self.assertEqual(sp_prior["surplus"], {"basis": "prior", "n": 0})
        self.assertEqual(rl.check_row(json.loads(json.dumps(sp_prior))), sp_prior)
        sp_none = rl.pick_row(13, "bounded", "C:/repo", selected, 0.9, 1.25, surplus={"basis": "no timed cell", "n": 0})
        self.assertEqual(sp_none["surplus"], {"basis": "no timed cell", "n": 0})
        self.assertEqual(rl.check_row(json.loads(json.dumps(sp_none))), sp_none)

    def test_rejects_invalid_values(self):
        cases = [
            lambda: rl.candidate("claude-haiku-5-5 xhigh claude-code"),  # no @budget
            lambda: rl.candidate("claude-haiku-5-5 xhigh codex-cli @aaaa00000001"),  # harness outside the list
            lambda: rl.candidate("claude-haiku-5-5 xhigh claude-code @E:/work"),  # a path as budget
            lambda: rl.dispatch_row(1, "t1", "bogus", S),  # kind outside the list
            lambda: rl.dispatch_row(1, "E:/work/t1", "bounded", S),  # task names a path
            lambda: rl.dispatch_row(1, "t1", "bounded", S, chain=[S, T, T]),  # chain longer than s -> t
            lambda: rl.dispatch_row(1, "t1", "bounded", T, chain=[S]),  # dispatched candidate not in the chain
            lambda: rl.outcome_row(1, "t1", S, "capped"),  # a capped round writes no row
            lambda: rl.report_row(1, "t1", S, ""),  # empty dispatch id
            lambda: rl.dispatch_row(1, "t1", "bounded", S, reason="two\nlines"),
            lambda: rl.pick_row(1, "bounded", "C:/repo", S, 1.1, 1.0),
            lambda: rl.pick_row(1, "bounded", "C:/repo", None, 0.9, None),
            lambda: rl.pick_row(1, "bounded", None, None, None, None),
            lambda: rl.pick_row(1, "bounded", "C:/repo", S, 0.9, 1.0, surplus={"basis": "bogus", "n": 3}),
            lambda: rl.pick_row(1, "bounded", "C:/repo", S, 0.9, 1.0, surplus={"basis": "wall", "n": 0}),
            lambda: rl.pick_row(1, "bounded", "C:/repo", S, 0.9, 1.0, surplus={"basis": "wall", "n": True}),
            lambda: rl.pick_row(1, "bounded", "C:/repo", None, None, None, surplus={"basis": "no timed cell", "n": 0}),
        ]
        for case in cases:
            with self.subTest(case=case):
                with self.assertRaises(ValueError):
                    case()


class Log(unittest.TestCase):
    def test_round_trip_sorted_and_bad_lines_counted(self):
        with tempfile.TemporaryDirectory() as d:
            written = [rl.outcome_row(2, "t1", S, "fail", cause="model"), rl.dispatch_row(1, "t1", "bounded", S)]
            rl.append(written, d)
            with open(rl.log_path(d), "a", encoding="utf-8") as f:
                f.write("not json\n")
                f.write('{"v": 2, "type": "dispatch"}\n')
                f.write('{"v": 1, "type": "outcome", "t": 3, "task": "t1", "candidate": {"model": "m"}, "outcome": "done"}\n')
            got, bad = rl.read_rows(d)
            self.assertEqual(got, sorted(written, key=lambda r: r["t"]))
            self.assertEqual(bad, 3)

    def test_missing_log_reads_empty(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(rl.read_rows(d), ([], 0))

    def test_pick_for_dispatch_uses_project_kind_and_prior_30_minutes(self):
        selected = {"model": "gpt-6.2-sol", "effort": "max", "harness": "codex", "budget": "codex"}
        rows = [
            {"v": 1, "type": "pick", "t": 199, "kind": "bounded", "project": "C:/repo", "pick": selected, "P": 0.8, "room": 1.0},
            {"v": 1, "type": "pick", "t": 200, "kind": "bounded", "project": "C:/repo", "pick": selected, "P": 0.85, "room": 1.1},
            {"v": 1, "type": "pick", "t": 500, "kind": "bounded", "project": "C:/repo", "pick": selected, "P": 0.9, "room": 1.25},
            {"v": 1, "type": "pick", "t": 1000, "kind": "bounded", "project": "C:/other", "pick": selected, "P": 0.9, "room": 1.25},
            {"v": 1, "type": "pick", "t": 1100, "kind": "research", "project": "C:/repo", "pick": selected, "P": 0.9, "room": 1.25},
            {"v": 1, "type": "pick", "t": 2001, "kind": "bounded", "project": "C:/repo", "pick": selected, "P": 0.9, "room": 1.25},
            rl.dispatch_row(2000, "task-x", "bounded", selected, project="C:/repo"),
        ]
        dispatch = rows[-1]
        self.assertEqual(rl.pick_for_dispatch(rows, dispatch), rows[2])
        self.assertEqual([(a["task"], a["n"]) for a in rl.attempts(rows)], [("task-x", 1)])


class Attempts(unittest.TestCase):
    def test_fail_then_escalate_is_two_attempts(self):
        rows = [rl.dispatch_row(1, "t1", "bounded", S, chain=[S, T]), rl.outcome_row(2, "t1", S, "fail", cause="model"),
                rl.dispatch_row(3, "t1", "bounded", T, chain=[S, T]), rl.outcome_row(4, "t1", T, "done")]
        a = rl.attempts(rows)
        self.assertEqual([(x["candidate"]["model"], x["outcome"]) for x in a], [("claude-haiku-5-5", "fail"), ("claude-opus-5-5", "done")])
        self.assertEqual([x["kind"] for x in a], ["bounded", "bounded"])
        self.assertEqual(rl.open_attempts(rows), [])

    def test_repeat_dispatch_is_one_open_attempt(self):
        rows = [rl.dispatch_row(1, "t1", "design", S), rl.dispatch_row(2, "t1", "design", S)]
        a = rl.open_attempts(rows)
        self.assertEqual((len(a), a[0]["n"], a[0]["t_open"]), (1, 2, 1.0))

    def test_wall_sums_reported_rounds_and_counts_a_round_without_a_report(self):
        rows = [rl.dispatch_row(10, "wall-t", "bounded", S, id="round-1"), rl.report_row(14, "wall-t", S, "round-1"),
                rl.dispatch_row(20, "wall-t", "bounded", S, id="round-2"), rl.report_row(25, "wall-t", S, "round-2"),
                rl.dispatch_row(30, "wall-t", "bounded", S, id="round-3")]
        attempt = rl.attempts(rows)[0]
        self.assertEqual((attempt["n"], attempt["wall"]), (3, 9.0))  # 4 + 5 seconds; round 3 has no report but remains in n

    def test_wall_ignores_report_for_old_dispatch_without_id(self):
        old = rl.dispatch_row(10, "legacy-t", "bounded", S)
        attempt = rl.attempts([old, rl.report_row(14, "legacy-t", S, "other-id")])[0]
        self.assertEqual((attempt["n"], attempt["wall"]), (1, 0.0))

    def test_outcome_without_dispatch_is_a_closed_attempt(self):
        a = rl.attempts([rl.outcome_row(5, "t9", S, "abandoned")])
        self.assertEqual((a[0]["dispatch"], a[0]["kind"], a[0]["outcome"], a[0]["n"]), (None, None, "abandoned", 0))

    def test_audit_shows_worker_activity_after_dispatch_only(self):
        rows = [rl.dispatch_row(100, "open-late", "bounded", S), rl.dispatch_row(100, "open-quiet", "bounded", T),
                rl.dispatch_row(100, "closed", "bounded", S), rl.outcome_row(120, "closed", S, "done")]
        got = rl.audit(rl.open_attempts(rows), {"open-late": 150, "open-quiet": 90, "closed": 130})
        self.assertEqual({x["task"]: x["last"] for x in got}, {"open-late": 150.0, "open-quiet": None})

    def test_worker_activity_takes_last_time_per_task(self):
        recs = [(100.0, "opus", "f1", (1,), 1.0, None), (150.0, "haiku", "f2", (1,), 1.0, None), (120.0, "opus", "f3", (1,), 1.0, None)]
        sess = {"f1": {"task": "a"}, "f2": {"task": "a"}, "f3": {"task": None}}
        with mock.patch.object(q, "load_usage", lambda since, **kw: (recs, sess)):
            self.assertEqual(rl.worker_activity(0), {"a": 150.0})


class TaskKind(unittest.TestCase):
    def test_kind_with_task_line(self):
        got = q.task_of("Role: implementer\nTask: r2-x\nKind: bounded\nPhase: plan\nbody")
        self.assertEqual(got, {"task": "r2-x", "phase": "plan", "task_kind": "bounded"})

    def test_crlf_brief(self):
        self.assertEqual(q.task_of("Task: r2-x\r\nKind: research\r\n")["task_kind"], "research")

    def test_older_brief_is_untaskable(self):
        got = q.task_of("Role: researcher\nRead state/old-one.md first.\nKind: unknown")
        self.assertEqual(got, {"task": None, "phase": None, "task_kind": None})  # no Task: line: no task, so no kind

    def test_placeholder_and_prose_are_no_kind(self):
        self.assertIsNone(q.task_of("Task: x\nKind: <kind>")["task_kind"])
        self.assertIsNone(q.task_of("Task: x\nKind: of the work is prose")["task_kind"])
        self.assertIsNone(q.task_of("Task: x")["task_kind"])

    def test_no_task_has_no_kind(self):
        self.assertEqual(q.task_of("no brief here\nKind: bounded"), {"task": None, "phase": None, "task_kind": None})


class ByTaskKind(unittest.TestCase):
    def sessions(self):
        recs, sess = [], {}
        for name, task, kind, usd in [("s1", "t-one", "bounded", 1.0), ("s2", "t-one", "bounded", 2.0), ("s3", "t-two", None, 3.0),
                                      ("s4", "t-three", "research", 4.0), ("s5", "t-three", "design", 5.0)]:
            sess[name] = {"task": task, "task_kind": kind, "phase": None, "machine": q.LOCAL, "child": True,
                          "parent": None, "delegated": False, "id": name}
            recs.append((1000.0, "opus", name, (1, 1, 1, 1, 1), usd, "aaaa00000001"))
        return recs, sess

    def test_kind_per_task(self):
        recs, sess = self.sessions()
        tasks, _ = qf.task_rows(recs, sess, {}, {})
        self.assertEqual({d["task"]: d["kind"] for d in tasks}, {"t-one": "bounded", "t-two": None, "t-three": "mixed"})

    def test_kind_column_in_text(self):
        recs, sess = self.sessions()
        tasks, un = qf.task_rows(recs, sess, {}, {})
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            qf.print_by_task(tasks, un, {"5h": {}, "7d": {}}, argparse.Namespace(exclude="other", window=1800, verbose=False), 15.0)
        lines = buf.getvalue().splitlines()
        self.assertEqual(next(x for x in lines if x.startswith("task ")).split()[1], "kind")
        self.assertEqual({x.split()[0]: x.split()[1] for x in lines if x.startswith(("t-one", "t-two", "t-three"))},
                         {"t-one": "bounded", "t-two": "-", "t-three": "mixed"})


def git_repo(d, name):
    """-> path of a fresh git repo <d>/<name>."""
    p = os.path.join(d, name)
    os.makedirs(p)
    subprocess.run(["git", "init", "-q", p], check=True)
    return p


class Cli(unittest.TestCase):
    def run_cli(self, state, *args):
        return subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "route_log.py"), "--state", state, *args],
                              capture_output=True, text=True, encoding="utf-8", timeout=120)

    def test_bare_run_prints_help_and_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d)
            self.assertEqual(r.returncode, 2)
            self.assertFalse(os.path.exists(rl.log_path(d)))

    def run_hook(self, state, obj):
        return subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "route_log.py"), "--state", state, "hook"], input=json.dumps(obj),
                              capture_output=True, text=True, encoding="utf-8", timeout=120)

    def test_dispatch_subcommand_retired(self):  # the hand-written dispatch writer is gone; the dispatch row comes from the hook only
        with tempfile.TemporaryDirectory() as d:
            r = self.run_cli(d, "dispatch", "--task", "x", "--kind", "bounded", "--candidate", S)
            self.assertEqual(r.returncode, 2)
            self.assertFalse(os.path.exists(rl.log_path(d)))

    def test_hook_writes_dispatch_then_outcome_show_audit(self):
        with tempfile.TemporaryDirectory() as d:
            repo = git_repo(d, "proj")
            rl.append([rl.pick_row(90, "bounded", rl.project_key(repo), {"model": "opus", "effort": "medium", "harness": "claude-code", "budget": "100000000001"}, 0.9, 1.25)], d)
            r = self.run_hook(d, {"t": 100, "brief": "Task: cli-t\nKind: bounded\n", "kind": "bounded", "session": None, "model": "claude-haiku-5-5", "id": "cli-id",
                                  "provider": None, "options": {}, "cwd": repo})
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(r.stdout, "")
            r = self.run_cli(d, "outcome", "cli-t", "--outcome", "done", "--project", repo)
            self.assertEqual(r.returncode, 0, r.stderr)
            r = self.run_cli(d, "show")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("done/first", r.stdout)
            self.assertIn("pick opus medium claude-code @100000000001 P 0.90 room 1.25", r.stdout)
            r = self.run_cli(d, "outcome", "cli-t", "--outcome", "done", "--project", repo)  # no open attempt left
            self.assertEqual(r.returncode, 2)
            r = self.run_cli(d, "outcome", "cli-t", "--outcome", "abandoned", "--project", repo, "--if-open")  # the hook's cancel: none open -> nothing, rc 0
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(len(rl.read_rows(d)[0]), 3)
            r = self.run_cli(d, "audit", "--project", repo)  # nothing open: no transcript read
            self.assertEqual((r.returncode, r.stdout.strip()), (0, f"no open attempts (project {rl.project_key(repo)})"))

    def test_show_handles_a_joined_empty_pick(self):
        with tempfile.TemporaryDirectory() as d:
            repo = git_repo(d, "proj")
            project = rl.project_key(repo)
            rl.append([rl.pick_row(90, "bounded", project, None, None, None), rl.dispatch_row(100, "cli-empty-pick", "bounded", S, project=project)], d)
            r = self.run_cli(d, "show")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("pick none", r.stdout)

    def test_show_distinguishes_legacy_and_cause_tagged_outcomes(self):
        with tempfile.TemporaryDirectory() as d:
            repo = git_repo(d, "proj")
            project = rl.project_key(repo)
            rl.append([rl.dispatch_row(1, "old-fail", "bounded", S, project=project),
                       rl.dispatch_row(3, "brief-fail", "bounded", S, project=project),
                       rl.outcome_row(4, "brief-fail", S, "fail", cause="brief", project=project),
                       rl.dispatch_row(5, "first-done", "bounded", S, project=project),
                       rl.outcome_row(6, "first-done", S, "done", project=project)], d)
            with open(rl.log_path(d), "a", encoding="utf-8") as f:
                f.write(json.dumps({"v": 1, "type": "outcome", "t": 2, "task": "old-fail", "candidate": rl.candidate(S), "outcome": "fail"}) + "\n")
            r = self.run_cli(d, "show")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertIn("fail/model", r.stdout)
            self.assertIn("fail/brief", r.stdout)
            self.assertIn("done/first", r.stdout)

    def test_report_subcommand_matches_dispatch_id_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as d:
            repo = git_repo(d, "proj")
            project = rl.project_key(repo)
            rl.append([rl.dispatch_row(100, "cli-report", "bounded", S, project=project, id="agent-report")], d)
            r = self.run_cli(d, "report", "agent-report", "--project", repo)
            self.assertEqual(r.returncode, 0, r.stderr)
            rows = rl.read_rows(d)[0]
            self.assertEqual([(x["type"], x.get("id")) for x in rows], [("dispatch", "agent-report"), ("report", "agent-report")])
            self.assertEqual((rows[1]["task"], rows[1]["candidate"], rows[1]["project"]), ("cli-report", rl.candidate(S), project))
            r = self.run_cli(d, "report", "agent-report", "--project", repo)
            self.assertEqual(r.returncode, 0, r.stderr)
            r = self.run_cli(d, "report", "no-routing-row", "--project", repo)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(len(rl.read_rows(d)[0]), 2)

    def test_project_scopes_outcome_and_audit(self):
        # F3: attempt key (project, task, candidate); outcome closes only the caller's project's attempt; '?' = rows without a project; audit lists the caller's, --all every one
        with tempfile.TemporaryDirectory() as d:
            a, b = git_repo(d, "a"), git_repo(d, "b")
            pa, pb = rl.project_key(a), rl.project_key(b)
            rl.append([rl.dispatch_row(100, "fixes", "bounded", S, project=pa), rl.dispatch_row(101, "fixes", "bounded", S, project=pb),
                       rl.dispatch_row(102, "old", "bounded", S)], d)
            self.assertEqual([(x["project"], x["n"]) for x in rl.open_attempts(rl.read_rows(d)[0])], [(pa, 1), (pb, 1), ("?", 1)])  # same task + cell, two projects: two attempts
            r = self.run_cli(d, "outcome", "old", "--outcome", "abandoned", "--project", a)  # another project's (legacy) attempt: refused
            self.assertEqual(r.returncode, 2)
            r = self.run_cli(d, "outcome", "fixes", "--outcome", "done", "--project", a)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual({x["project"] for x in rl.open_attempts(rl.read_rows(d)[0])}, {pb, "?"})
            self.assertEqual(rl.read_rows(d)[0][-1]["project"], pa)
            r = self.run_cli(d, "outcome", "old", "--outcome", "abandoned", "--project", "?")
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertNotIn("project", rl.read_rows(d)[0][-1])
            self.assertEqual([x["project"] for x in rl.open_attempts(rl.read_rows(d)[0], pa)], [])
            self.assertEqual([x["project"] for x in rl.open_attempts(rl.read_rows(d)[0], pb)], [pb])
            r = self.run_cli(d, "outcome", "fixes", "--outcome", "done", "--project", os.path.join(d, "not-a-repo"))
            self.assertEqual(r.returncode, 2)
            self.assertIn("not in a git repo", r.stderr)

    def test_note_prints_one_path_per_project_and_task(self):  # route.py note: <state>/state-notes/<dir key of the project root>/<task>.md; a linked worktree names its main checkout's
        with tempfile.TemporaryDirectory() as d:
            main = git_repo(d, "main")
            subprocess.run(["git", "-C", main, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], check=True)
            wt, state = os.path.join(d, "wt"), os.path.join(d, "st")
            subprocess.run(["git", "-C", main, "worktree", "add", "-q", wt, "-b", "wt"], check=True)
            route = os.path.join(os.path.dirname(rl.__file__), "route.py")

            def note(*args):
                return subprocess.run([sys.executable, route, "--state", state, "note", *args], capture_output=True, encoding="utf-8", cwd=d)

            got = note("w1", "--project", wt)
            self.assertEqual(got.returncode, 0, got.stderr)
            key = re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(rl.project_key(main)))
            self.assertEqual(got.stdout.strip(), os.path.join(state, "state-notes", key, "w1.md").replace(os.sep, "/"))
            self.assertEqual(note("w1", "--project", main).stdout, got.stdout)
            self.assertFalse(os.path.exists(state))  # read-only
            for bad in ("a/b", "..", "two words"):
                r = note(bad, "--project", main)
                self.assertEqual(r.returncode, 2, bad)
                self.assertIn("usable as a file name", r.stderr)

    def test_project_key_is_the_project_root(self):  # _project.project_root: a linked worktree -> its main checkout; a non-git dir with docs/.agent -> itself; nothing -> refusal; a stray corpus in a linked worktree -> refusal
        with tempfile.TemporaryDirectory() as d:
            main = git_repo(d, "main")
            subprocess.run(["git", "-C", main, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i"], check=True)
            wt = os.path.join(d, "wt")
            subprocess.run(["git", "-C", main, "worktree", "add", "-q", wt, "-b", "wt"], check=True)
            got = rl.project_key(wt)
            self.assertEqual(got, rl.project_key(main))
            self.assertNotIn("\\", got)
            self.assertTrue(os.path.isabs(got))
            self.assertEqual(os.path.normcase(os.path.realpath(got)), os.path.normcase(os.path.realpath(main)))
            plain = os.path.join(d, "plain")
            os.makedirs(os.path.join(plain, "docs", ".agent"))
            self.assertEqual(os.path.normcase(os.path.realpath(rl.caller_project(plain))), os.path.normcase(os.path.realpath(plain)))
            self.assertIsNone(rl.project_key(d))
            with self.assertRaisesRegex(ValueError, "not in a git repo"):
                rl.caller_project(d)
            os.makedirs(os.path.join(wt, "docs", ".agent"))  # a stray corpus in the linked worktree: refused, not keyed to main
            with self.assertRaisesRegex(ValueError, "not in a git repo"):
                rl.caller_project(wt)

    def test_hook_row_keys_a_non_git_project(self):  # docs/.agent, no .git: the dispatch row carries the project root, not '?'
        with tempfile.TemporaryDirectory() as d:
            plain = os.path.join(d, "nogit")
            os.makedirs(os.path.join(plain, "docs", ".agent"))
            r = self.run_hook(d, {"t": 100, "brief": "Task: nogit-t\nKind: bounded\n", "kind": "bounded", "session": None, "model": "claude-haiku-5-5", "id": "nogit-id",
                                  "provider": None, "options": {}, "cwd": plain})
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(rl.read_rows(d)[0][-1]["project"], rl.project_key(plain))

    def test_bad_hook_input_is_refused(self):  # kind outside the list, no task, not JSON, not an object: rc 2, nothing written
        base = {"t": 1, "brief": "Task: x\nKind: bounded\n", "kind": "bounded", "session": None, "model": "claude-haiku-5-5", "provider": None, "id": "hook-id"}
        with tempfile.TemporaryDirectory() as d:
            for bad in ({**base, "kind": "bogus"}, {**base, "brief": "Kind: bounded\n"}, {**base, "provider": "gpt"}, {**base, "id": None}):  # gpt: no PROVIDERS prefix; explicit null id is invalid
                r = self.run_hook(d, bad)
                self.assertEqual(r.returncode, 2, bad)
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "route_log.py"), "--state", d, "hook"], input="[1]",
                               capture_output=True, text=True, encoding="utf-8", timeout=120)
            self.assertEqual(r.returncode, 2)
            self.assertFalse(os.path.exists(rl.log_path(d)))

    def test_hook_row_fields_and_budget_sources(self):
        # literal expectations: haiku family key; native Agent -> the session's account (session-acct.jsonl, last row of the session); T3 delegate -> the accounts.json
        # account whose t3_provider is the call's providerInstanceId; antigravity -> its model's quota group (words of T3_GROUPS); unknown -> '?'
        with tempfile.TemporaryDirectory() as d:
            with open(os.path.join(d, "session-acct.jsonl"), "w", encoding="utf-8") as f:
                f.write(json.dumps({"t": 1, "session_id": "s9", "acct": "old000000000"}) + "\n" + json.dumps({"t": 2, "session_id": "s9", "acct": "300000000003"}) + "\n")
            with open(os.path.join(d, "accounts.json"), "w", encoding="utf-8") as f:
                json.dump({"accounts": {"200000000002": {"t3_provider": "claudeAgent_claude_x"}, "100000000001": {"t3_provider": "claudeAgent"}}}, f)
            base = {"t": 100, "brief": "Task: hk-1\nKind: review\n", "kind": "review", "session": "s9", "model": "claude-haiku-5-5", "provider": None, "options": {}, "id": "hook-id"}
            # PROVIDERS: harness + effort option id per provider (T3 orchestrator_capabilities shapes, 2026-12-07); another provider's option id is ignored
            cases = [
                (base, {"model": "haiku", "effort": "?", "harness": "claude-code", "budget": "300000000003"}),
                ({**base, "session": "nobody"}, {"model": "haiku", "effort": "?", "harness": "claude-code", "budget": "?"}),
                ({**base, "provider": "claudeAgent_claude_x", "model": "claude-opus-5-5", "options": {"effort": "low"}}, {"model": "opus", "effort": "low", "harness": "claude-code", "budget": "200000000002"}),
                ({**base, "provider": "antigravity", "model": "gemini-4-neon", "options": {"thought_level": "high"}}, {"model": "gemini-4-neon", "effort": "high", "harness": "antigravity", "budget": "Gemini_Models"}),
                ({**base, "provider": "antigravity", "model": "claude-opus-5-5", "options": {"thought_level": "high", "effort": "low"}},
                 {"model": "opus", "effort": "high", "harness": "antigravity", "budget": "Claude_and_GPT_models"}),
                ({**base, "provider": "codex", "model": "gpt-6.2-sol", "options": {"reasoningEffort": "xhigh"}}, {"model": "gpt-6.2-sol", "effort": "xhigh", "harness": "codex", "budget": "codex"}),
                ({**base, "brief": "Task: hk-1\nKind: review\nEffort: medium\n", "provider": "codex", "model": "gpt-6.1-terra"}, {"model": "gpt-6.1-terra", "effort": "medium", "harness": "codex", "budget": "codex"}),
                ({**base, "provider": "claude-code", "model": "claude-sonnet-5-5", "options": {"effort": "medium"}, "acct": "400000000004"}, {"model": "sonnet", "effort": "medium", "harness": "claude-code", "budget": "400000000004"}),
                ({**base, "provider": "claude-code", "model": "claude-sonnet-5-5", "options": {"effort": "low"}, "acct": None}, {"model": "sonnet", "effort": "low", "harness": "claude-code", "budget": "?"}),
            ]
            for obj, cand in cases:
                row = rl.hook_row(obj, d)
                self.assertEqual(row["model_id"], obj["model"])
                self.assertEqual((row["src"], row["candidate"], row["chain"], row["kind"], row["session"], row["id"]),
                                 ("hook", cand, [cand], "review", obj["session"], "hook-id"), obj)
                self.assertNotIn("reason", row)
                self.assertEqual(rl.read_rows(d)[1], 0)  # hook_row only builds: nothing written
            self.assertNotIn("model_id", rl.hook_row({**base, "model": "haiku"}, d))
            self.assertFalse(os.path.exists(rl.log_path(d)))
            rl.append([rl.hook_row(base, d)], d)
            rows, bad = rl.read_rows(d)
            self.assertEqual((bad, rows[0]["src"], "x" in rows[0]), (0, "hook", False))  # round trip through check_row keeps src

    def test_hand_rows_carry_no_src(self):
        self.assertNotIn("src", rl.dispatch_row(1, "t1", "bounded", S))

    def test_hook_task_is_the_task_line_name(self):  # quota_lib.worker_tags: the Task: line's one token, behind a T3 sender line; placeholder, prose or no Task: line -> refused
        base = {"t": 1, "kind": "bounded", "session": None, "model": "claude-haiku-5-5", "provider": None, "id": "task-id"}
        with tempfile.TemporaryDirectory() as d:
            for brief, task in (("Task: plan_x-P4\nKind: bounded", "plan_x-P4"),
                                ('[T3 Code: the agent in T3 thread "t-1" sent this message, not the user.]\nTask: sent-x\nKind: bounded\n', "sent-x")):
                self.assertEqual(rl.hook_row({**base, "brief": brief}, d)["task"], task, brief)
            for brief in ("Kind: bounded\n", "Task: <name>\nKind: bounded\n", "Nodes: plan/x.md#P4\nKind: bounded\n",
                          "Role: implementer\nNodes: plan/x.md#P4\nTask: what can be turned off here\nKind: bounded\n"):
                with self.assertRaises(ValueError, msg=brief):
                    rl.hook_row({**base, "brief": brief}, d)

    def test_hook_reads_the_brief_as_utf8(self):  # the hook's stdin is the brief's UTF-8 bytes, whatever the locale encoding
        obj = {"t": 1, "brief": "Task: utf8-x\nKind: bounded\nNote: ō\n", "kind": "bounded", "session": None, "model": "claude-haiku-5-5",
               "provider": None, "id": "utf8-id"}
        with tempfile.TemporaryDirectory() as d:
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "route_log.py"), "--state", d, "hook"], input=json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                               capture_output=True, timeout=120)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertEqual(rl.read_rows(d)[0][0]["task"], "utf8-x")


class Consult(unittest.TestCase):
    run_cli = Cli.run_cli  # the Cli helper: the script as a subprocess

    def test_consult_row_schema_and_by(self):
        r = rl.consult_row(1, "t1", S, "pm")
        self.assertEqual(set(r), {"v", "type", "t", "task", "candidate", "by"})  # no answer or question text
        self.assertEqual(rl.consult_row(1, "t1", S, "review")["by"], "review")
        with self.assertRaises(ValueError):
            rl.consult_row(1, "t1", S, "worker")
        self.assertEqual(rl.check_row(json.loads(json.dumps(r))), r)

    def test_consult_counts_into_its_open_attempt_only(self):
        rows = [rl.dispatch_row(1, "t1", "bounded", S), rl.consult_row(2, "t1", S, "pm"), rl.consult_row(3, "t1", S, "review"),
                rl.consult_row(4, "t1", T, "pm")]  # T has no open attempt: not counted
        a = rl.attempts(rows)
        self.assertEqual([(x["candidate"]["model"], x["outcome"], x["consults"], x["n"]) for x in a], [("claude-haiku-5-5", None, 2, 1)])

    def test_consult_before_dispatch_or_after_outcome_is_ignored(self):
        rows = [rl.consult_row(1, "t1", S, "pm"), rl.dispatch_row(2, "t1", "bounded", S), rl.outcome_row(3, "t1", S, "done"),
                rl.consult_row(4, "t1", S, "pm")]
        self.assertEqual([(x["outcome"], x["consults"]) for x in rl.attempts(rows)], [("done", 0)])
        self.assertEqual(rl.attempts(rows[:1]), [])  # a consult opens nothing

    def test_consult_subcommand_writes_one_row_or_nothing_with_if_open(self):
        with tempfile.TemporaryDirectory() as d:
            repo = git_repo(d, "proj")
            rl.append([rl.dispatch_row(100, "cli-c", "bounded", S, project=rl.project_key(repo))], d)
            r = self.run_cli(d, "consult", "cli-c", "--by", "review", "--project", repo)
            self.assertEqual((r.returncode, r.stdout.strip()), (0, f"consult cli-c review {S}"), r.stderr)
            rows = rl.read_rows(d)[0]
            self.assertEqual([(x["type"], x.get("by")) for x in rows], [("dispatch", None), ("consult", "review")])
            r = self.run_cli(d, "consult", "nobody", "--by", "pm", "--project", repo, "--if-open")  # none open: nothing, rc 0
            self.assertEqual((r.returncode, r.stdout), (0, ""))
            self.assertEqual(len(rl.read_rows(d)[0]), 2)
            r = self.run_cli(d, "consult", "nobody", "--by", "pm", "--project", repo)  # none open, no --if-open: refused
            self.assertEqual(r.returncode, 2)
            r = self.run_cli(d, "consult", "cli-c", "--by", "worker", "--project", repo)  # by outside BY: argparse refuses
            self.assertEqual(r.returncode, 2)
            self.assertEqual(len(rl.read_rows(d)[0]), 2)


class StateNotes(unittest.TestCase):
    """One note per task, deleted when the task ends (route_log.drop_notes), never while it runs or has an open attempt."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.d = tmp.name
        self.state = os.path.join(self.d, "st")
        repo = git_repo(self.d, "repo")
        self.proj = rl.project_key(repo)
        self.ledger = os.path.join(repo, "docs", ".agent", ".ledger.jsonl")
        os.makedirs(os.path.dirname(self.ledger))

    def note(self, task):
        p = rl._paths.state_note_path(self.proj, task, self.state)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write("x")
        return p

    def ledger_rows(self, *rows):
        with open(self.ledger, "w", encoding="utf-8") as f:
            f.writelines(json.dumps(r) + "\n" for r in rows)

    def dispatched(self, *cands, task="t1"):
        rl.append([rl.dispatch_row(i + 1, task, "bounded", c, project=self.proj, id=f"d{i}") for i, c in enumerate(cands)], self.state)

    def route(self, *args):
        return subprocess.run([sys.executable, os.path.join(SCRIPTS, "route.py"), "--state", self.state, *args, "--project", self.proj], capture_output=True, encoding="utf-8", cwd=self.d)

    def test_done_and_abandoned_delete_the_note_fail_keeps_it(self):
        for outcome, args, kept in (("done", (), False), ("abandoned", (), False), ("fail", ("--cause", "model"), True)):
            with self.subTest(outcome):
                self.dispatched(S, task=outcome)
                p, other = self.note(outcome), self.note("other")
                r = self.route("record", outcome, "--outcome", outcome, *args)
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertEqual((os.path.exists(p), os.path.exists(other)), (kept, True))

    def test_landing_deletes_the_note(self):
        self.dispatched(S)
        p = self.note("t1")
        rl.close_landed(self.proj, {"t1"}, state=self.state)
        self.assertFalse(os.path.exists(p))

    def test_open_attempt_keeps_the_note(self):  # a replacement on another candidate dispatched before the first is recorded abandoned
        self.dispatched(S, T)
        p = self.note("t1")
        self.assertEqual(self.route("record", "t1", "--outcome", "abandoned", "--candidate", S).returncode, 0)
        self.assertTrue(os.path.exists(p))
        self.assertEqual(self.route("record", "t1", "--outcome", "done").returncode, 0)
        self.assertFalse(os.path.exists(p))

    def test_running_dispatch_keeps_the_note_until_its_report(self):
        self.dispatched(S)
        p = self.note("t1")
        self.ledger_rows({"t": "dispatch", "id": "d0", "task": "t1"})
        self.assertEqual(self.route("record", "t1", "--outcome", "done").returncode, 0)
        self.assertTrue(os.path.exists(p))
        self.ledger_rows({"t": "dispatch", "id": "d0", "task": "t1"}, {"t": "report", "id": "d0", "status": "completed"})
        rl.main(["--state", self.state, "report", "d0", "--project", self.proj])
        self.assertFalse(os.path.exists(p))

    def test_leftovers_and_remove(self):
        self.dispatched(S, task="open")
        rl.append([rl.outcome_row(5, "failed", S, "fail", cause="brief", project=self.proj)], self.state)
        self.ledger_rows({"t": "dispatch", "id": "r0", "task": "runs"})
        notes = {t: self.note(t) for t in ("open", "failed", "runs", "stray")}
        self.assertEqual(rl.leftover_notes(self.proj, self.state), [("failed", "fail"), ("stray", None)])
        for live in ("open", "runs"):
            r = self.route("note", "--remove", "stray", live)
            self.assertEqual(r.returncode, 2)
            self.assertIn(live, r.stderr)
        self.assertTrue(all(map(os.path.exists, notes.values())))  # refused: nothing deleted
        self.assertEqual(self.route("note", "--remove", "failed", "stray").returncode, 0)
        self.assertEqual([t for t, p in notes.items() if os.path.exists(p)], ["open", "runs"])


class Landing(unittest.TestCase):
    A, B = "C:/repo/a", "C:/repo/b"  # projects

    def test_landing_closes_the_one_open_attempt_per_task_as_done(self):
        with tempfile.TemporaryDirectory() as d:
            rl.append([rl.dispatch_row(1, "t1", "bounded", S, project=self.A), rl.dispatch_row(2, "t2", "bounded", T, project=self.A),
                       rl.dispatch_row(3, "t1", "bounded", S, project=self.B)], d)
            closed, left = rl.close_landed(self.A, {"t1"}, state=d, t=5.0)
            self.assertEqual(([(x["task"], x["candidate"]) for x in closed], left), ([("t1", rl.candidate(S))], {}))
            rows = rl.read_rows(d)[0]
            self.assertEqual([(x["project"], x["task"]) for x in rl.attempts(rows) if x["outcome"] == "done"], [(self.A, "t1")])
            self.assertIs(next(x for x in rows if x["type"] == "outcome")["first"], True)
            self.assertEqual(sorted((x["project"], x["task"]) for x in rl.open_attempts(rows)), [(self.A, "t2"), (self.B, "t1")])  # another task, another project: still open

    def test_second_landing_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            rl.append([rl.dispatch_row(1, "t1", "bounded", S, project=self.A)], d)
            rl.close_landed(self.A, {"t1"}, state=d, t=5.0)
            self.assertEqual(rl.close_landed(self.A, {"t1"}, state=d, t=6.0), ([], {}))
            self.assertEqual(len(rl.read_rows(d)[0]), 2)  # the dispatch and its one done row

    def test_landing_leaves_a_recorded_fail_closed(self):
        with tempfile.TemporaryDirectory() as d:
            rl.append([rl.dispatch_row(1, "t1", "bounded", S, project=self.A),
                       rl.outcome_row(2, "t1", S, "fail", cause="brief", project=self.A)], d)
            self.assertEqual(rl.close_landed(self.A, {"t1"}, state=d, t=3.0), ([], {}))
            rows = rl.read_rows(d)[0]
            outcome = next(r for r in rows if r["type"] == "outcome")
            self.assertEqual((outcome["outcome"], outcome["cause"]), ("fail", "brief"))

    def test_several_open_attempts_of_a_task_close_none(self):
        with tempfile.TemporaryDirectory() as d:
            rl.append([rl.dispatch_row(1, "t1", "bounded", S, project=self.A), rl.dispatch_row(2, "t1", "bounded", T, project=self.A)], d)
            self.assertEqual(rl.close_landed(self.A, {"t1"}, state=d, t=3.0), ([], {"t1": "several open attempts: record --candidate"}))
            self.assertEqual(len(rl.read_rows(d)[0]), 2)  # nothing written

    def test_two_dispatches_stay_open_and_name_the_round_count(self):
        with tempfile.TemporaryDirectory() as d:
            rl.append([rl.dispatch_row(1, "t1", "bounded", S, project=self.A),
                       rl.dispatch_row(2, "t1", "bounded", S, project=self.A)], d)
            closed, left = rl.close_landed(self.A, {"t1"}, state=d, t=3.0)
            self.assertEqual(closed, [])
            self.assertEqual(left, {"t1": "2 rounds: record done or fail --cause"})
            opened = rl.open_attempts(rl.read_rows(d)[0], self.A)
            self.assertEqual([(a["task"], a["n"], a["outcome"]) for a in opened], [("t1", 2, None)])

            fake = mock.Mock()
            fake.caller_project.return_value = self.A
            fake.close_landed.return_value = ([], left)
            with mock.patch.object(ds, "_route_log", return_value=fake), \
                 mock.patch.object(ds, "dispatch_nodes", return_value=["n1"]), \
                 mock.patch.object(ds, "lookup", return_value="n1"):
                lines = ds.landing_routes(None, {"nodes": {"n1": {"state": "landed"}}},
                                          [{"t": "dispatch", "id": "d1", "task": "t1", "role": "implementer"},
                                           {"t": "report", "id": "d1", "status": "completed"}], {"n1": "sha"})
            self.assertEqual(lines, ["! t1 routing: 2 rounds: record done or fail --cause"])

    def test_several_open_tasks_on_one_item_close_none(self):
        with tempfile.TemporaryDirectory() as d:
            rl.append([rl.dispatch_row(1, "t1", "bounded", S, project=self.A),
                       rl.dispatch_row(2, "t2", "bounded", T, project=self.A)], d)
            self.assertEqual(rl.close_landed(self.A, {"t1", "t2"}, state=d, t=3.0),
                             ([], {"t1": "several open tasks: record done or fail --cause", "t2": "several open tasks: record done or fail --cause"}))
            self.assertEqual(len(rl.read_rows(d)[0]), 2)  # nothing written
            rl.append([rl.outcome_row(4, "t1", S, "done", project=self.A)], d)  # once t1 is closed, t2 is the sole open task and closes
            closed, left = rl.close_landed(self.A, {"t1", "t2"}, state=d, t=5.0)
            self.assertEqual(([a["task"] for a in closed], left), (["t2"], {}))

    def test_landing_routes_skips_running_and_ended_without_handback_and_flags_ambiguous(self):
        with tempfile.TemporaryDirectory() as d:
            rl.append([rl.dispatch_row(1, "done-a", "bounded", S, project=self.A),
                       rl.dispatch_row(2, "run-b", "bounded", T, project=self.A),
                       rl.dispatch_row(3, "cancel-c", "bounded", S, project=self.A),
                       rl.dispatch_row(4, "cont-d", "bounded", S, project=self.A)], d)
            ledger = [
                {"t": "dispatch", "id": "d1", "task": "done-a", "role": "implementer", "nodes": ["n1"]},
                {"t": "report", "id": "d1", "status": "completed"},
                {"t": "dispatch", "id": "d2", "task": "run-b", "role": "implementer", "nodes": ["n1"]},  # still running
                {"t": "dispatch", "id": "d3", "task": "cancel-c", "role": "implementer", "nodes": ["n1"]},
                {"t": "report", "id": "d3", "status": "cancelled"},  # ended without hand-back
                {"t": "dispatch", "id": "d4", "task": "cont-d", "role": "implementer", "nodes": ["n1"]},
                {"t": "report", "id": "d4", "status": "completed"},
                {"t": "dispatch", "id": "d5", "task": "cont-d", "role": "implementer", "nodes": ["n1"]},  # running continuation
            ]
            orig_close = rl.close_landed
            with mock.patch.object(ds, "_route_log", return_value=rl), \
                 mock.patch.object(rl, "caller_project", return_value=self.A), \
                 mock.patch.object(rl, "close_landed", side_effect=lambda proj, tasks: orig_close(proj, tasks, state=d, t=5.0)), \
                 mock.patch.object(ds, "lookup", side_effect=lambda _g, n: n):
                lines = ds.landing_routes(None, {"nodes": {"n1": {"state": "landed"}}}, ledger, {"n1": "sha"})
            self.assertEqual(lines, [f"x done-a routing closed: done {S}"])
            self.assertEqual(sorted(a["task"] for a in rl.open_attempts(rl.read_rows(d)[0], self.A)), ["cancel-c", "cont-d", "run-b"])

            # Two handed-back tasks on n2: close neither, emit `!` instructions for both
            rl.append([rl.dispatch_row(6, "both-a", "bounded", S, project=self.A),
                       rl.dispatch_row(7, "both-b", "bounded", T, project=self.A)], d)
            ledger2 = [
                {"t": "dispatch", "id": "d6", "task": "both-a", "role": "implementer", "nodes": ["n2"]},
                {"t": "report", "id": "d6", "status": "completed"},
                {"t": "dispatch", "id": "d7", "task": "both-b", "role": "implementer", "nodes": ["n2"]},
                {"t": "report", "id": "d7", "status": "completed"},
            ]
            with mock.patch.object(ds, "_route_log", return_value=rl), \
                 mock.patch.object(rl, "caller_project", return_value=self.A), \
                 mock.patch.object(rl, "close_landed", side_effect=lambda proj, tasks: orig_close(proj, tasks, state=d, t=8.0)), \
                 mock.patch.object(ds, "lookup", side_effect=lambda _g, n: n):
                lines2 = ds.landing_routes(None, {"nodes": {"n2": {"state": "landed"}}}, ledger2, {"n2": "sha2"})
            self.assertEqual(lines2, [
                "! both-a routing: several open tasks: record done or fail --cause",
                "! both-b routing: several open tasks: record done or fail --cause",
            ])
            self.assertIn("both-a", {a["task"] for a in rl.open_attempts(rl.read_rows(d)[0], self.A)})
            self.assertIn("both-b", {a["task"] for a in rl.open_attempts(rl.read_rows(d)[0], self.A)})


if __name__ == "__main__":
    unittest.main()


if __name__ == "__main__":
    unittest.main()
