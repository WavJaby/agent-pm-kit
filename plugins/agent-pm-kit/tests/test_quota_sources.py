# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Checks the usage sources of the quota tools: usage log, account attribution, transcripts (Claude), rollouts (Codex), delegated / task classification, dispatch cost, transcript titles.

Fixtures are written to temp dirs; every expected value is worked out by hand in the test's docstring or comment.

Reads: skills/delegation-orchestrator/scripts; writes only temp dirs
Default: read-only
"""
import argparse, contextlib, io, json, os, re, shutil, sys, tempfile, time, unittest
from datetime import datetime, timezone

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, SCRIPTS)
import context_usage as cu  # noqa: E402
import quota_codex_sample as qs  # noqa: E402
import quota_fit as qf  # noqa: E402
import quota_lib as q  # noqa: E402
import quota_parse_codex as qc  # noqa: E402
import quota_pool as qpool  # noqa: E402
import quota_report as qr  # noqa: E402

SYN_A, SYN_B = "aaaa00000001", "bbbb00000002"


def interleaved():
    base = 1794682800  # a whole UTC hour
    rows = []
    for i in range(361):
        rows.append({"t": base + 10 + i * 60, "used7": 10 + i // 30, "reset": base + 86400 * 3, "used5": 10 + i // 30, "reset5": base + 5 * 3600 + 7200, "acct": SYN_A})
        rows.append({"t": base + 20 + i * 60, "used7": 2 + i // 20, "reset": base + 86400 * 4, "used5": 2 + i // 20, "reset5": base + 4 * 3600 + 7200, "acct": SYN_B})
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "usage-log.jsonl")
        with open(p, "w", encoding="utf-8") as f:
            f.write("\n".join(map(json.dumps, rows)))
        return q.load_samples(0, log=p)


class Sources(unittest.TestCase):
    def setUp(self):
        q.configure(enabled=False)  # never the real cache

    def test_interleaved_accounts(self):
        """Interleaved log of two accounts (usage_refresh.mjs --all-accounts shape), sampled every 60 s for 6 h from HH:00:10 / HH:00:20: 6 clock hours each; A +1 % per 30 samples = 2 %/h, B +1 % per 20 = 3 %/h; 360 min / 30 min = 12 sample-anchored intervals."""
        rows = interleaved()
        by = q.intervals_by_acct(rows, {}, "5h", clock=True)
        self.assertEqual({ac: [iv[3] for iv in v] for ac, v in by.items()}, {SYN_A: [2] * 6, SYN_B: [3] * 6})
        self.assertEqual({ac: len(v) for ac, v in q.intervals_by_acct(rows, {}, "5h", 1800).items()}, {SYN_A: 12, SYN_B: 12})

    def test_samples_damaged_log(self):
        """load_samples on a damaged log: malformed rows skipped and counted on one stderr line per log, valid rows kept, nothing raised."""
        good = [{"t": 1000 + i, "used7": i, "used5": None, "acct": SYN_A} for i in range(3)]
        damaged = ['{"t": "x", "used7": 1}', '{"t": 5, "used5": 1}', '{"t": 6, "used7": "9"}', '{"t": true, "used7": 1}', '{"t": 7, "used7": 1, "used5": "a"}', '[1, 2]',
                   '{"t": 8, "used7": 1, "scoped": 3}', 'not json']  # 8 malformed
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "usage-log.jsonl")
            with open(p, "w", encoding="utf-8") as f:
                f.write("\n".join([json.dumps(good[0]), *damaged, json.dumps(good[1]), json.dumps(good[2])]) + '\n{"t": 9, "us')  # unterminated last line: a write in progress, not counted
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                rows = q.load_samples(0, log=p)
                again = q.load_samples(0, log=p, platform="codex")
            lines = err.getvalue().splitlines()
        ok = [r["t"] for r in rows] == [1000, 1001, 1002] and again == [] and len(lines) == 1 and "skipped 8 malformed" in lines[0]
        self.assertTrue(ok, f"usage log: damaged rows skipped and counted: kept {[r['t'] for r in rows]}, stderr {lines}")

    def test_attribution(self):
        """account_map on temp files: a session-acct row wins; no row -> the history.jsonl of B's config dir, else default."""
        with tempfile.TemporaryDirectory() as d:
            sa, ul = os.path.join(d, "session-acct.jsonl"), os.path.join(d, "usage-log.jsonl")
            open(sa, "w").write("\n".join(json.dumps(r) for r in ({"t": 1, "session_id": "s-a", "acct": SYN_A, "cfg": ".claude"}, {"t": 1, "session_id": "s-b", "acct": SYN_B, "cfg": ".claude-x"})))
            open(ul, "w").write("")
            os.makedirs(os.path.join(d, ".claude-x"))
            open(os.path.join(d, ".claude-x", ".claude.json"), "w").write("{}")  # what makes a ~/.claude-* sibling a config dir (lib/account.mjs candidates)
            open(os.path.join(d, ".claude-x", "history.jsonl"), "w").write(json.dumps({"sessionId": "s-h"}))
            res, default = q.account_map(log=sa, home=d, samples=ul)
            got = [res("s-a", 60), res("s-b", 60), res("s-h", 60), res("s-x", 60)]
        ok = default == SYN_A and got == [SYN_A, SYN_B, SYN_B, SYN_A]
        self.assertTrue(ok, f"attribution: row A, row B, history -> B, unknown -> default: {got}")

    def test_remote_root(self):
        """Synthetic local root + remote import root (export_usage.mjs shape): remote spend is loaded with machine/project labels,
        a message present in both roots counts once (dedup key unchanged), subagents layer marks a child."""
        u = {"input_tokens": 1000, "output_tokens": 1000}
        line = lambda mid, rid, ts: json.dumps({"type": "assistant", "timestamp": ts, "requestId": rid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": u}})
        with tempfile.TemporaryDirectory() as d:
            loc, rem = os.path.join(d, "projects", "projA"), os.path.join(d, "remote", "mac", "abcd1234")
            os.makedirs(loc)
            os.makedirs(os.path.join(rem, "s1", "subagents"))
            open(os.path.join(loc, "s0.jsonl"), "w").write(line("m1", "r1", "2026-11-15T01:00:00Z") + "\n")
            open(os.path.join(rem, "s1.jsonl"), "w").write(line("m2", "r2", "2026-11-15T01:05:00Z") + "\n" + line("m1", "r1", "2026-11-15T01:00:00Z") + "\n")
            open(os.path.join(rem, "s1", "subagents", "c1.jsonl"), "w").write(line("m3", "r3", "2026-11-15T01:06:00Z") + "\n")
            roots = [(q.LOCAL, os.path.join(d, "projects"))] + [(h, os.path.join(d, "remote", h)) for h in os.listdir(os.path.join(d, "remote"))]
            recs, sess = q.load_usage(0, roots=roots)
        machines = sorted(sess[f]["machine"] for _, _, f, _, _, _ in recs)
        projs = {sess[f]["project"] for _, _, f, _, _, _ in recs if sess[f]["machine"] == "mac"}
        child = [sess[f]["child"] for _, _, f, _, _, _ in recs if sess[f]["machine"] == "mac"]
        ok = len(recs) == 3 and machines == ["local", "mac", "mac"] and projs == {"remote:mac/abcd1234"} and sorted(child) == [False, True]
        self.assertTrue(ok, f"remote root: {len(recs)} records (3 expected: 1 dup dropped), machines {machines}, projects {sorted(projs)}, child {child}")

    def test_delegated_kind(self):
        """Delegated-child classification on synthetic transcripts. Expected values are written out by hand here, not taken from quota_lib.
        c1 recorded child: session-acct thread 'thread:delegated-task:...'; no brief behind it -> delegated (the record decides).
        m1 recorded main: thread = a plain UUID; its prompt 'Act as the test sub-agent ...' -> not delegated (the row decides; prompt shape is no evidence).
        L1 legacy, no row: its first prompt is the task text exactly (no preamble) that parent P delegated, and P's result returned a delegated thread -> delegated by brief evidence.
        L2 legacy, no row, no brief: 'Act as a reviewer sub-agent ...' -> not delegated (prompt shape alone is no evidence; guards against a fallback coming back).
        P: no row, an owner prompt; its delegate_task call created L1 -> not delegated."""
        brief = "Demo-app implementation child: slice X9 of the snapshot build dirs. Read first: CLAUDE.md. No repo edits outside the slice."
        thread_c = "thread:delegated-task:command%3Amcp%3Aaaaaaaa%3Adelegate-task%3Abbbbbbbb"
        thread_l1 = "thread:delegated-task:command%3Amcp%3Acccccccc%3Adelegate-task%3Adddddddd"
        thread_m = "0e69b4ff-1111-4222-8333-444455556666"  # a plain UUID: the owner's own T3 thread
        ts = "2026-11-16T01:00:00Z"

        def prompt(text):
            return {"type": "user", "timestamp": ts, "message": {"role": "user", "content": text}}

        def usage(mid, content=None):
            msg = {"id": mid, "model": "claude-opus-5-5", "usage": {"input_tokens": 1000, "output_tokens": 1000}}
            if content is not None:
                msg["content"] = content
            return {"type": "assistant", "timestamp": ts, "requestId": "req-" + mid, "message": msg}

        files = {
            "c1": [prompt("Demo-app implementation child: slice X8 (no brief here)"), usage("c1-1")],
            "m1": [prompt("Act as the test sub-agent for this task.\n\nCheck the quota report."), usage("m1-1")],
            "L1": [prompt(brief), usage("l1-1")],
            "L2": [prompt("Act as a reviewer sub-agent for this task."), usage("l2-1")],
            "P": [prompt("Owner: plan the next demo round."),
                  usage("p-1", [{"type": "tool_use", "id": "tu1", "name": "mcp__t3-code__delegate_task", "input": {"task": brief, "role": "implementation"}}]),
                  {"type": "user", "timestamp": ts, "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "tu1", "content": json.dumps({"childThreadId": thread_l1})}]}}],
        }
        rows = [{"t": 1794700000, "session_id": "c1", "acct": "A", "cfg": ".claude", "source": "startup", "thread": thread_c},
                {"t": 1794700100, "session_id": "m1", "acct": "A", "cfg": ".claude", "source": "startup", "thread": thread_m}]
        with tempfile.TemporaryDirectory() as d:
            proj = os.path.join(d, "projects", "proj")
            os.makedirs(proj)
            for sid, recs_ in files.items():
                with open(os.path.join(proj, sid + ".jsonl"), "w", encoding="utf-8") as fh:
                    fh.write("\n".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) for r in recs_) + "\n")
            log = os.path.join(d, "session-acct.jsonl")
            with open(log, "w", encoding="utf-8") as fh:
                fh.write("\n".join(json.dumps(r) for r in rows) + "\n")
            _, sess = q.load_usage(0, roots=[(q.LOCAL, os.path.join(d, "projects"))], resolve=lambda sid, t: "A", acct_log=log)
        got = {m["id"]: m["delegated"] for m in sess.values()}
        want = {"c1": True, "m1": False, "L1": True, "L2": False, "P": False}  # L2: prompt shape without a brief is no evidence
        ok = got == want
        self.assertTrue(ok, f"delegated classification: {got} (expect {want})")

    def test_task_parse_and_rollup(self):
        """Worker task parse and the --by-task rollup on temp transcripts. Expected values are written out here by hand, not taken from quota_lib or quota_fit.
        Parse: line, placeholder, older patterns (task `x`, state path) untaskable, prose none; context_usage.child_name agrees (one parser). Rollup, task qtc-fixture: three worker sessions with the T3 role preamble:
        s1 Phase: plan on opus (1000 in, 500 out: (1000 x 4 + 500 x 20) / 1e6 = 0.014 $), s2 haiku (2000 in, 1000 out: (2000 x 0.10 + 1000 x 0.50) / 1e6 = 0.0007 $),
        s3 haiku (3000 in, 1000 out: (3000 x 0.10 + 1000 x 0.50) / 1e6 = 0.0008 $). Total 0.0155 $, plan share 0.014 / 0.0155, mix plan+haiku, first 10:00Z, last 10:20Z.
        Weights set by the test: 5h opus 2.0, haiku 0.5 %/$; 7d opus 0.5, haiku 0.1 %/$ -> est 5h 0.014 x 2.0 + 0.0015 x 0.5 = 0.02875 %, est 7d 0.014 x 0.5 + 0.0015 x 0.1 = 0.00715 %.
        Decoy: a manager session pasting 'Task: qtc-fixture' on a line -> untagged (not a worker), opus 1000 in / 1000 out = (4000 + 20000) / 1e6 = 0.024 $, outside the task.
        w-none: a reviewer worker (T3 preamble) with no task name -> untagged and counted as a worker with no name, opus 1000 / 1000 = 0.024 $."""
        ts0 = datetime(2026, 11, 20, 10, 0, tzinfo=timezone.utc).timestamp()  # 10:00Z, derived here
        cases = [  # (first prompt, expected (task, phase))
            ("Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: qtc-fixture\nPhase: plan\n\nGoal: x", ("qtc-fixture", "plan")),
            ("Act as the test sub-agent for this task.\n\nRole: tester\nTask: <name>\n", (None, None)),
            ("Act as the test sub-agent for this task.\n\nWrite the report for task `old-one` now.", (None, None)),  # older pattern: untaskable
            ("Act as the test sub-agent for this task.\n\nNotes: docs\\plan\\demo-app\\state\\old-two.md", (None, None)),  # older pattern: untaskable
            ("Owner: write up task `not-a-brief` for me", (None, None)),
            ("Owner note.\r\nTask: crlf-name\r\nPhase: plan\r\n", ("crlf-name", "plan")),  # task_of reads any prompt; load_usage gates to workers
        ]
        ok_parse = all(tuple(q.task_of(p)[k] for k in ("task", "phase")) == want for p, want in cases)
        child = [cu.child_name(cases[i][0]) for i in (0, 1, 2, 4)]
        ok_child = child == ["qtc-fixture", "?", "?", None]
        self.assertTrue(ok_parse and ok_child, f"task parse: {len(cases)} prompt cases; child_name {child} (expect ['qtc-fixture', '?', '?', None])")
        pre = "Act as the implementer sub-agent for this task.\n\n"
        head = lambda text, ts: {"type": "user", "timestamp": ts, "message": {"role": "user", "content": text}}
        use = lambda mid, model, i, o, ts: {"type": "assistant", "timestamp": ts, "requestId": "req-" + mid,
                                            "message": {"id": mid, "model": model, "usage": {"input_tokens": i, "output_tokens": o}}}
        # T3 composes each child's first prompt from its delegate_task brief: the owner's calls and their results are the evidence, not the prompt shape
        dispatch = {"tu-s1": "Role: implementer\nTask: qtc-fixture\nPhase: plan\n\nGoal: plan the change.", "tu-s2": "Role: implementer\nTask: qtc-fixture\n\nGoal: implement.",
                    "tu-s3": "Role: implementer\nTask: qtc-fixture\n\nGoal: continue after review.", "tu-w": "Review the diff of the last merge."}
        dispatch_recs = [{"type": "assistant", "timestamp": "2026-11-20T10:05:00Z", "requestId": "req-pm-1",
                          "message": {"id": "pm-1", "model": "claude-opus-5-5", "usage": {"input_tokens": 1000, "output_tokens": 1000},
                                      "content": [{"type": "tool_use", "id": tid, "name": "mcp__t3-code__delegate_task", "input": {"task": task, "role": "implementation"}} for tid, task in dispatch.items()]}},
                         {"type": "user", "timestamp": "2026-11-20T10:05:01Z", "message": {"role": "user", "content": [
                             {"type": "tool_result", "tool_use_id": tid, "content": json.dumps({"childThreadId": "thread:delegated-task:command%3Amcp%3A" + tid})} for tid in dispatch]}}]
        files = {
            "s1": [head(pre + "Role: implementer\nTask: qtc-fixture\nPhase: plan\n\nGoal: plan the change.", "2026-11-20T10:00:00Z"), use("s1-1", "claude-opus-5-5", 1000, 500, "2026-11-20T10:00:00Z")],
            "s2": [head(pre + "Role: implementer\nTask: qtc-fixture\n\nGoal: implement.", "2026-11-20T10:10:00Z"), use("s2-1", "claude-haiku-5-5", 2000, 1000, "2026-11-20T10:10:00Z")],
            "s3": [head(pre + "Role: implementer\nTask: qtc-fixture\n\nGoal: continue after review.", "2026-11-20T10:20:00Z"), use("s3-1", "claude-haiku-5-5", 3000, 1000, "2026-11-20T10:20:00Z")],
            "pm": [head("Owner: this brief is for you to dispatch.\n\nTask: qtc-fixture\nPhase: plan", "2026-11-20T10:05:00Z"), *dispatch_recs],
            "w": [head("Act as the reviewer sub-agent for this task.\n\nReview the diff of the last merge.", "2026-11-20T10:30:00Z"), use("w-1", "claude-opus-5-5", 1000, 1000, "2026-11-20T10:30:00Z")],
        }
        with tempfile.TemporaryDirectory() as d:
            proj = os.path.join(d, "projects", "proj")
            os.makedirs(proj)
            for sid, recs_ in files.items():
                with open(os.path.join(proj, sid + ".jsonl"), "w", encoding="utf-8") as fh:
                    fh.write("\n".join(json.dumps(r, separators=(",", ":"), ensure_ascii=False) for r in recs_) + "\n")
            recs, sess = q.load_usage(0, roots=[(q.LOCAL, os.path.join(d, "projects"))], resolve=lambda sid, t: "A", acct_log=os.path.join(d, "absent.jsonl"))
        tasks, un = qf.task_rows(recs, sess, {"opus": 2.0, "haiku": 0.5}, {"opus": 0.5, "haiku": 0.1})
        t = tasks[0] if len(tasks) == 1 else {"task": None, "n": 0, "total": 0.0, "by_fam": {}, "est5": None, "est7": None, "missing": None, "plan": None, "first": 0, "last": 0, "mix": None}
        ok_t = (t["task"] == "qtc-fixture" and t["n"] == 3 and abs(t["by_fam"]["opus"][0] - 0.014) < 1e-12 and abs(t["by_fam"]["haiku"][0] - 0.0015) < 1e-12
                and abs(t["total"] - 0.0155) < 1e-12 and abs(t["est5"] - 0.02875) < 1e-12 and abs(t["est7"] - 0.00715) < 1e-12 and abs(t["plan"] - 0.014 / 0.0155) < 1e-12
                and t["first"] == ts0 and t["last"] == ts0 + 1200 and t["mix"] == "plan+haiku" and t["missing"] == [])
        ok_un = (un["sessions"] == 2 and abs(un["usd"] - 0.048) < 1e-12 and un["worker"] == 1 and abs(un["worker_usd"] - 0.024) < 1e-12 and un["remote_usd"] == 0)
        summ = {lab: (n, s5, s7) for lab, n, s5, s7 in qf.mix_summary(tasks)}
        near = lambda x, y: abs(x - y) < 1e-12
        (n_ph, (m5, a5), (m7, a7)) = summ["plan+haiku"]
        ok_sum = n_ph == 1 and all(near(v, 0.02875) for v in (m5, a5)) and all(near(v, 0.00715) for v in (m7, a7)) and summ["opus-only"][0] == 0
        mix_cases = [([(1, "opus", False)], "opus-only"), ([(1, "haiku", False), (2, "haiku", False)], "haiku-only"), ([(1, "opus", True), (2, "haiku", False)], "plan+haiku"),
                     ([(1, "haiku", False), (2, "opus", False)], "haiku->opus escalation"), ([(1, "opus", False), (2, "haiku", False)], "mixed"), ([(1, "fable", False)], "fable-only")]
        ok_mix = all(qf.mix_of(items) == want for items, want in mix_cases)
        self.assertTrue(ok_t and ok_un and ok_sum and ok_mix, f"by-task rollup: qtc-fixture {t['n']} sessions, ${t['total']:.4f} (opus {t['by_fam'].get('opus', (0,))[0]:.4f}, haiku {t['by_fam'].get('haiku', (0,))[0]:.4f}), "
              f"est 5h {t['est5']} / 7d {t['est7']} %, plan {t['plan']:.4f}, mix {t['mix']}; untagged {un['sessions']} sessions ${un['usd']:.3f}, of them {un['worker']} worker ${un['worker_usd']:.3f}; mix cases {sum(qf.mix_of(i) == w for i, w in mix_cases)}/{len(mix_cases)}")

    def test_dispatch_phases(self):
        """dispatch_cost phases on temp transcripts + ledger, through quota_lib.load_usage (dedup, timestamps) and the report's dispatch item. Expected values written out here from the construction.
        PM session (T0 = 10:00Z): response P0 at T0-10 s (1,000,000 tok, before the anchor), dispatch d0 (Agent, id ag0, no transcript) at T0-5 s (50,000), manager message uuid aaaaaaaa at T0 (ledger msg row),
        P1 T0+10 (200,000), d1 delegate_task (id task-1, thread th-1) in P2 T0+20 (30,000), d2 Agent (id ag2) in P3 T0+30 (4,000). Expected A: d0 unknown (no msg row before it), d1 230K, d2 234K, shared 1 each.
        Worker w1 (thread th-1, reported): R1 W0 50,000 Read; R2 W0+10 6,000 Write of the brief's state note notes/w1-state.md (not a first write); R3 W0+20 700,000 Edit; R4 W0+30 80,000.
          -> C1 50K, I 56K (R1 Read 50K + R2 state-note write 6K: not work writes), calls 2, wall 21 s (from the brief record at W0-1 to R3), D 836K, share 56/836 = 7 %; R3 Edit = E, R4 = W. Worker ag2 (sub-agent file, running: no report row): R1 90,000 Bash git commit = E (first write, so I empty); R2 3,000,000 = W -> C1 90K, I none, calls 0, wall 0.0, D 3.09M partial.
        Briefs (chars / 2.8, rounded): d0 22 -> 8, d1 18 + 9 + 50 + 13 = 90 -> 32, d2 27 -> 10; median 10, n 3.
        Medians: A (230K, 234K) -> 232K; C1 (50K, 90K) -> 70K; I (56K) n 1 -> 56K; D finished only -> 836K (n 1); share n 1 -> 7 %."""
        import dispatch_cost as dc
        t0 = datetime(2026, 11, 20, 10, 0, tzinfo=timezone.utc).timestamp()
        pm, w1 = "pm-session", "w1-session"
        brief1 = "Role: implementer\nTask: w1\nState note: notes/w1-state.md (outside the repo).\nDo the thing."
        iso = lambda t: datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        n = iter(range(1000))

        def resp(t, tok, *blocks, side=False):
            i = next(n)
            return {"type": "assistant", "timestamp": iso(t), "requestId": f"r{i}", "isSidechain": side, "uuid": f"b{i:07d}-x",
                    "message": {"id": f"m{i}", "model": "claude-opus-5-5", "usage": {"input_tokens": tok}, "content": list(blocks)}}
        use = lambda uid, name, **inp: {"type": "tool_use", "id": uid, "name": name, "input": inp}
        result = lambda t, uid, text, tur=None: {"type": "user", "timestamp": iso(t), "uuid": f"c{next(n):07d}-x", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": uid, "content": text}]}, **({"toolUseResult": tur} if tur else {})}
        pm_lines = [resp(t0 - 10, 1_000_000), resp(t0 - 5, 50_000, use("tu0", "Agent", prompt="Role: tester\nTask: w0\n")), result(t0 - 4, "tu0", "started", {"agentId": "ag0"}),
                    {"type": "user", "timestamp": iso(t0), "uuid": "aaaaaaaa-msg", "message": {"role": "user", "content": "do w1 and w2"}},
                    resp(t0 + 10, 200_000), resp(t0 + 20, 30_000, use("tu1", "mcp__t3-code__delegate_task", task=brief1)), result(t0 + 21, "tu1", '{"taskId":"task-1","childThreadId":"th-1"}'),
                    resp(t0 + 30, 4_000, use("tu2", "Agent", prompt="Role: implementer\nTask: w2\n")), result(t0 + 31, "tu2", "started", {"agentId": "ag2"})]
        w0 = t0 + 60
        w1_lines = [{"type": "user", "timestamp": iso(w0 - 1), "uuid": "d0000000-x", "message": {"role": "user", "content": brief1}},
                    resp(w0, 50_000, use("x1", "Read", file_path="a.py")), resp(w0 + 10, 6_000, use("x2", "Write", file_path=os.path.join("C:" + os.sep, "wt", "notes", "w1-state.md"), content="s")),
                    resp(w0 + 20, 700_000, use("x3", "Edit", file_path="a.py")), resp(w0 + 30, 80_000)]
        ag2_lines = [{"type": "user", "timestamp": iso(w0), "uuid": "e0000000-x", "isSidechain": True, "message": {"role": "user", "content": "Role: implementer\nTask: w2\n"}},
                     resp(w0, 90_000, use("y1", "Bash", command="git add -A && git commit -m x"), side=True), resp(w0 + 40, 3_000_000, side=True)]
        ledger = [{"t": "msg", "key": f"{pm[:8]}.aaaaaaaa", "session": pm[:8], "ts": iso(t0 + 500), "reqs": None},
                  {"t": "dispatch", "ts": iso(t0 - 4), "session": pm, "tool": "Agent", "id": "ag0", "task": "w0", "role": "tester"},
                  {"t": "dispatch", "ts": iso(t0 + 21), "session": pm, "tool": "delegate_task", "id": "task-1", "thread": "th-1", "task": "w1", "role": "implementer"},
                  {"t": "dispatch", "ts": iso(t0 + 31), "session": pm, "tool": "Agent", "id": "ag2", "task": "w2", "role": "implementer"},
                  {"t": "report", "ts": iso(t0 + 900), "session": pm, "id": "task-1", "status": "completed"}]

        check = lambda name, ok, detail="": self.assertTrue(ok, f"{name} {detail}")
        with tempfile.TemporaryDirectory() as d:
            proj = os.path.join(d, "projects", "p")
            os.makedirs(os.path.join(proj, pm, "subagents"))
            for path, lines in ((os.path.join(proj, pm + ".jsonl"), pm_lines), (os.path.join(proj, w1 + ".jsonl"), w1_lines), (os.path.join(proj, pm, "subagents", "agent-ag2.jsonl"), ag2_lines)):
                with open(path, "w", encoding="utf-8") as f:
                    f.write("\n".join(json.dumps(x, separators=(",", ":")) for x in lines) + "\n")
            led = os.path.join(d, "ledger.jsonl")
            with open(led, "w", encoding="utf-8") as f:
                f.write("\n".join(map(json.dumps, ledger)) + "\n")
            recs, sess = q.load_usage(0, roots=[(q.LOCAL, os.path.join(d, "projects"))], resolve=lambda sid, t: "A", acct_log=os.path.join(d, "absent.jsonl"))
            ds = {x["task"]: x for x in dc.measure_ledger(led, recs, sess, threads={w1: "th-1"})}
            tok = lambda x, k: None if x[k] is None else x[k]["tok"]
            got = {k: (tok(x, "A"), x["shared"], tok(x, "C1"), tok(x, "I"), x["calls"], x["wall_s"], tok(x, "D"), x["running"]) for k, x in ds.items()}
            want = {"w0": (None, None, None, None, None, None, None, True), "w1": (230_000, 1, 50_000, 56_000, 2, 21.0, 836_000, False), "w2": (234_000, 1, 90_000, None, 0, 0.0, 3_090_000, True)}
            check("phases per dispatch (A, shared, C1, I, calls, wall, D, running)", got == want, f"{got}")
            b = {k: (x["B_chars"], x["B_tok"]) for k, x in ds.items()}
            check("brief chars and token estimate", b == {"w0": (22, 8), "w1": (90, 32), "w2": (27, 10)}, str(b))
            check("share finished only", ds["w1"]["share"] == 56_000 / 836_000 and ds["w2"]["share"] is None, f"{ds['w1']['share']} {ds['w2']['share']}")
            med = dc.medians(list(ds.values()))
            check("medians", (med["A"][:2], med["C1"][:2], med["I"][:2], med["D"][:2], med["share"][0]) == ((2, 232_000), (2, 70_000), (1, 56_000), (1, 836_000), 1), str(med))
            led_nomsg = os.path.join(d, "nomsg.jsonl")
            with open(led_nomsg, "w", encoding="utf-8") as f:
                f.write("\n".join(json.dumps(r) for r in ledger if r["t"] != "msg") + "\n")
            none_a = all(x["A"] is None for x in dc.measure_ledger(led_nomsg, recs, sess, threads={w1: "th-1"}))
            check("no msg row -> A unknown for every dispatch", none_a)
            live = [{"platform": q.DEFAULT_PLATFORM, "recs": recs, "sess": sess}]
            env = {"ledger": led, "dispatch": dc.measure_ledger(led, recs, sess, threads={w1: "th-1"})}
            res = qr.dispatch_item({"pools": live, "all": False}, env)
            cells = [[re.sub(r"<[^>]+>", "", c) for c in re.findall(r"<td>(.*?)</td>", r)] for r in re.findall(r"<tr>(.*?)</tr>", re.search(r'<table class="dsum"[^>]*>(.*?)</table>', res[1], re.S).group(1))] if res[0] == "ok" else []
            shown = [(c[1], c[2]) for c in cells[1:]]  # (n, median) per phase row; thead row first
            check("report summary table: n and median per phase", shown == [("2", "232K"), ("3", "10"), ("2", "70K"), ("1", "56K"), ("1", "836K"), ("1", "7%")], str(shown))
            check("cannot without a Claude pool", qr.dispatch_item({"pools": [{"platform": "codex", "recs": [], "sess": {}}], "all": False}, env)[:3] == ("empty", "cannot", "why_nodispatch"))
            check("few without a dispatch of the tab's PM sessions", qr.dispatch_item({"pools": live, "all": False}, {**env, "dispatch": []})[:3] == ("empty", "few", "u_dispatch"))

    def test_titles(self):
        """Transcript title extraction (quota_parse): last non-empty customTitle wins (including incremental append), else last summary, else first prompt."""
        ts = "2026-11-16T01:00:00Z"
        usr = lambda txt: json.dumps({"type": "user", "timestamp": ts, "message": {"role": "user", "content": txt}}, separators=(",", ":"))
        use = lambda mid: json.dumps({"type": "assistant", "timestamp": ts, "requestId": "r-" + mid, "message": {"id": mid, "model": "claude-opus-5-5", "usage": {"input_tokens": 100, "output_tokens": 10}}}, separators=(",", ":"))
        ct = lambda s: json.dumps({"type": "custom-title", "customTitle": s}, separators=(",", ":"))
        sm = lambda s: json.dumps({"type": "summary", "summary": s}, separators=(",", ":"))
        with tempfile.TemporaryDirectory() as d:
            proj, cache = os.path.join(d, "projects", "p"), os.path.join(d, "cache.bin")
            os.makedirs(proj)
            p_multi, p_sum, p_none = [os.path.join(proj, n) for n in ("multi.jsonl", "sum.jsonl", "none.jsonl")]
            open(p_multi, "w", encoding="utf-8").write("\n".join([usr("raw prompt"), ct("first raw title"), ct("final summary title"), ct("   "), sm("later summary"), use("m1")]) + "\n")
            open(p_sum, "w", encoding="utf-8").write("\n".join([usr("sum prompt"), sm("first summary"), sm("last summary"), sm(""), use("s1")]) + "\n")
            open(p_none, "w", encoding="utf-8").write("\n".join([usr("fallback prompt"), use("n1")]) + "\n")
            roots = [(q.LOCAL, os.path.join(d, "projects"))]
            q.configure(enabled=True, path=cache)
            _, s1 = q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=os.path.join(d, "none.jsonl"))
            open(p_multi, "a", encoding="utf-8").write(ct("appended newer title") + "\n")
            t_ns = os.stat(p_multi).st_mtime_ns + 10 ** 9
            os.utime(p_multi, ns=(t_ns, t_ns))
            _, s2 = q.load_usage(0, roots=roots, resolve=lambda sid, t: "A", acct_log=os.path.join(d, "none.jsonl"))
            q.configure(enabled=False)
        got = {"multi": s1[p_multi]["title"], "appended": s2[p_multi]["title"], "summary": s1[p_sum]["title"],
               "none_title": s1[p_none]["title"], "none_disp": s1[p_none]["title"] or s1[p_none]["prompt"] or s1[p_none]["id"]}
        want = {"multi": "final summary title", "appended": "appended newer title", "summary": "last summary", "none_title": None, "none_disp": "fallback prompt"}
        self.assertEqual(got, want)

    def test_codex_parse_spend_rows(self):
        """Codex platform on synthetic rollouts (temp files only). Expected values are hand arithmetic from the construction, never from the code under test.
        Prices per MTok (quota_parse_codex.CODEX_PRICE): gpt-6.1-sol 2 in / 10 out / 0.1 cached; gpt-6-luna 0.1 / 0.5 / 0.01, above 272K input 0.2 / 0.75 / 0.02.
        resp-1 gpt-6.1-sol 1000 in (400 cached) 200 out: 600 x 2 + 200 x 10 + 400 x 0.1 = 3240 per MTok -> $0.00324.
        resp-2 gpt-6-luna 300000 in (above 272K) 1000 out: 300000 x 0.2 + 1000 x 0.75 = 60750 per MTok -> $0.06075.
        resp-5 gpt-6.1-sol 2000 in 0 out: $0.004; resp-1 again in the second file: a duplicate, not counted.
        resp-3 has no turn_context (no model); resp-4 is codex-auto-review (no price): both unpriced.
        Readings in file A: codex 5 h 12.5 % at +30 s; premium at +90 s (ignored); codex 10080-min window in the primary slot 20.0 % at +150 s; null at +200 s.
        Second file (mtime +400 s, after file A's +300 s): no reading; its turn_context joins a response in the same file.
        Third file (path order between A and B, mtime +350 s): a reading equal to file A's +30 s one; the time-ordered backfill drops it, a file-order collapse would keep it (3 rows)."""
        B = int(datetime(2026, 11, 24, tzinfo=timezone.utc).timestamp())  # independent calendar calculation
        iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        tc = lambda t, turn, model: {"type": "turn_context", "timestamp": iso(t), "payload": {"turn_id": turn, "model": model}}
        tu = lambda t, rid, turn, inp, cached, out: {"type": "token_usage_record", "timestamp": iso(t),
                                                      "payload": {"response_id": rid, "turn_id": turn, "usage": {"input_tokens": inp, "cached_input_tokens": cached, "output_tokens": out}}}
        win = lambda used, minutes, reset: {"used_percent": used, "window_minutes": minutes, "resets_at": reset}
        rl = lambda t, limit, **slots: {"type": "event_msg", "timestamp": iso(t), "payload": {"type": "token_count", "rate_limits": None if limit is None else {"limit_id": limit, **slots}}}
        file_a = [{"type": "session_meta", "timestamp": iso(B), "payload": {"id": "synth-a"}}, tc(B, "turn-A", "gpt-6.1-sol"), tc(B, "turn-B", "gpt-6-luna"), tc(B, "turn-C", "codex-auto-review"),
                  rl(B + 30, "codex", primary=win(12.5, 300, B + 18000), secondary=win(40.0, 10080, B + 604800)),
                  tu(B + 60, "resp-1", "turn-A", 1000, 400, 200), rl(B + 90, "premium", primary=win(99.0, 300, B + 18000)),
                  tu(B + 120, "resp-2", "turn-B", 300000, 0, 1000), tu(B + 130, "resp-3", "turn-X", 100, 0, 10), tu(B + 135, "resp-4", "turn-C", 500, 100, 50),
                  rl(B + 150, "codex", primary=win(20.0, 10080, B + 604800), secondary=None), rl(B + 200, None)]
        file_b = [tc(B + 200, "turn-A", "gpt-6.1-sol"), tu(B + 60, "resp-1", "turn-A", 1000, 400, 200), tu(B + 240, "resp-5", "turn-A", 2000, 0, 0)]
        file_c = [rl(B + 40, "codex", primary=win(12.5, 300, B + 18000), secondary=win(40.0, 10080, B + 604800))]  # equal to file A's +30 s reading, between A's readings
        with tempfile.TemporaryDirectory() as d:
            day = os.path.join(d, "sessions", "2026", "11", "24")
            os.makedirs(day)
            pa = os.path.join(day, "rollout-2026-11-24T00-00-00-synth-a.jsonl")
            pb = os.path.join(day, "rollout-2026-11-24T06-00-00-synth-b.jsonl")
            pc = os.path.join(day, "rollout-2026-11-24T03-00-00-synth-c.jsonl")  # path order A, C, B
            for p, lines, mt in ((pa, file_a, B + 300), (pb, file_b, B + 400), (pc, file_c, B + 350)):
                open(p, "w", encoding="utf-8").write("".join(json.dumps(x) + "\n" for x in lines))
                os.utime(p, (mt, mt))
            root = d
            spend_a, readings_a, _ = qc.parse_rollout(pa)
            by_id = {s[0]: s for s in spend_a}
            r1, r2 = by_id["resp-1"], by_id["resp-2"]
            p1 = r1[3] == (600, 200, 400, 0, 0) and r1[2] == "gpt-6.1-sol" and abs(r1[4] - 0.00324) < 1e-12
            p2 = r2[3] == (300000, 1000, 0, 0, 0) and abs(r2[4] - 0.06075) < 1e-12
            p3 = by_id["resp-3"][2] is None and by_id["resp-3"][4] is None and by_id["resp-4"][2] == "codex-auto-review" and by_id["resp-4"][4] is None
            p4 = readings_a == [(B + 30, {"5h": (12.5, B + 18000), "7d": (40.0, B + 604800)}), (B + 150, {"7d": (20.0, B + 604800)})]
            self.assertTrue(p1 and p2 and p3 and p4, f"codex parse: resp-1 {r1[3]} ${r1[4]:.5f} (hand 0.00324), resp-2 above-tier ${r2[4]:.5f} (hand 0.06075), "
                  f"unjoined and unpriced kept as None ({p3}), readings by window_minutes with premium and null dropped ({p4})")
            unp = {}
            recs = q.load_codex(0, root=root, unpriced=unp, auth="chatgpt")  # hand: codex-auto-review is free under a ChatGPT sign-in (CODEX_FREE)
            total = sum(r[4] for r in recs)
            s1 = len(recs) == 4 and abs(total - 0.06799) < 1e-12 and sum(1 for r in recs if r[1] == "gpt-6.1-sol") == 2 and unp == {q.NO_TURN: 1} and [r[4] for r in recs if r[1] == "codex-auto-review"] == [0.0]
            recs_s = q.load_codex(B + 100, root=root, auth="chatgpt")
            s2 = len(recs_s) == 3 and abs(sum(r[4] for r in recs_s) - 0.06475) < 1e-12  # since drops resp-1 (+60 s); its duplicate in file B drops too; resp-4 (free, $0) stays
            lr = qc.latest_reading(root)
            s3 = lr == (B + 150, {"7d": (20.0, B + 604800)})
            bf = [(r["t"], r["used5"], r["used7"]) for r in qs.backfill_rows(root)]
            s4 = bf == [(B + 30, 12.5, 40.0), (B + 150, None, 20.0)]
            self.assertTrue(s1 and s2 and s3 and s4, f"codex spend: 3 priced + 1 free responses ${total:.5f} (hand 0.06799 = 0.00324 + 0.06075 + 0.004 + 0), dedup by response_id "
                  f"(gpt-6.1-sol 2 responses), unpriced {unp} (hand NO_TURN 1), since +100 s -> {len(recs_s)} responses (hand 3), newest reading {lr is not None and lr[0] - B} s (hand +150), backfill rows {bf}")
            claude_log, mixed = os.path.join(d, "usage-log.jsonl"), os.path.join(d, "mixed.jsonl")
            open(claude_log, "w", encoding="utf-8").write(json.dumps({"t": B, "used5": 5, "reset5": B + 18000, "used7": 3, "reset": B + 604800, "acct": "A"}) + "\n"
                                                          + json.dumps({"t": B + 60, "platform": "codex", "acct": "codex", "used5": None, "reset5": None, "used7": 20.0, "reset": B + 604800}) + "\n")
            c1 = [r["acct"] for r in q.load_samples(0, log=claude_log)] == ["A"]
            c2 = [r["acct"] for r in q.load_samples(0, log=claude_log, platform="codex")] == ["codex"]
            row = qs.codex_row(B + 200, B + 150, {"7d": (20.0, B + 604800)}, B + 200)
            c3 = row == {"t": B + 200, "platform": "codex", "acct": "codex", "read_t": B + 150, "used5": None, "reset5": None, "used7": 20.0, "reset": B + 604800}
            c4 = qs.codex_row(B + 200, B + 150, {"7d": (20.0, B + 604800)}, B + 604800)["used7"] is None  # reset == now: the window has reset
            open(mixed, "w", encoding="utf-8").write(json.dumps({"t": B, "acct": "A"}))  # no trailing newline
            q.append_rows(mixed, [row])
            lines = open(mixed, encoding="utf-8").read().splitlines()
            c5 = len(lines) == 2 and json.loads(lines[1])["platform"] == "codex"
            self.assertTrue(c1 and c2 and c3 and c4 and c5, f"codex rows: claude filter {c1}, codex filter {c2}, sampler row {c3}, window reset at now -> None {c4}, "
                  f"append after a log without trailing newline keeps lines apart {c5}")

    def test_codex_archived(self):
        """Archived Codex rollouts ($CODEX_HOME/archived_sessions/rollout-*.jsonl, flat): a delegated session lying only in archived_sessions appears with its Task name, spend and reading;
        the same rollout present in both sessions/ and archived_sessions/ counts once (dedup by response_id); a brief behind T3's sender prefix is delegated with its Task name, prefix stripped."""
        B = int(datetime(2026, 11, 24, tzinfo=timezone.utc).timestamp())
        iso = lambda ts: datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        meta = lambda sid: {"type": "session_meta", "timestamp": iso(B), "payload": {"id": sid, "source": "vscode", "cwd": "C:\\w\\proj"}}
        user = lambda text: {"type": "response_item", "timestamp": iso(B), "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": text}]}}
        tc = lambda t, turn, model: {"type": "turn_context", "timestamp": iso(t), "payload": {"turn_id": turn, "model": model}}
        tu = lambda t, rid, turn, inp, out: {"type": "token_usage_record", "timestamp": iso(t),
                                             "payload": {"response_id": rid, "turn_id": turn, "usage": {"input_tokens": inp, "cached_input_tokens": 0, "output_tokens": out}}}
        rl = lambda t, u5: {"type": "event_msg", "timestamp": iso(t), "payload": {"type": "token_count", "rate_limits": {"limit_id": "codex", "primary": {"used_percent": u5, "window_minutes": 300, "resets_at": B + 18000}}}}
        # arch-only: gpt-6.1-sol 1000 in (2/MTok) + 500 out (10/MTok) = $0.007; newest reading at +500 s
        arch_lines = [meta("arch-1"), user("Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: arch-task\n\nGoal: x"),
                      tc(B, "turn-a", "gpt-6.1-sol"), tu(B + 100, "arch-r1", "turn-a", 1000, 500), rl(B + 500, 33.0)]
        # dup: gpt-6.1-sol 2000 in + 0 out = $0.004; identical file in sessions/2026/11/24 and archived_sessions
        dup_lines = [meta("dup-1"), user("Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: dup-task\n\nGoal: y"),
                     tc(B, "turn-d", "gpt-6.1-sol"), tu(B + 200, "dup-r1", "turn-d", 2000, 0), rl(B + 200, 11.0)]
        # t3-sent: T3's sender prefix before the brief (delegate_task); gpt-6.1-sol 500 in + 0 out = $0.001; reading older than arch's
        sent_lines = [meta("sent-1"), user('[T3 Code: the agent in T3 thread "pm-thread-1" sent this message, not the user.]\n\nAct as the review sub-agent for this task.\n\nRole: reviewer\nTask: sent-task\n'),
                      tc(B, "turn-s", "gpt-6.1-sol"), tu(B + 300, "sent-r1", "turn-s", 500, 0), rl(B + 300, 22.0)]
        with tempfile.TemporaryDirectory() as d:
            sdir = os.path.join(d, "sessions", "2026", "11", "24")
            adir = os.path.join(d, "archived_sessions")
            os.makedirs(sdir)
            os.makedirs(adir)
            p_arch = os.path.join(adir, "rollout-2026-11-24T01-00-00-arch.jsonl")
            p_dup_s = os.path.join(sdir, "rollout-2026-11-24T02-00-00-dup.jsonl")
            p_dup_a = os.path.join(adir, "rollout-2026-11-24T02-00-00-dup.jsonl")
            p_sent = os.path.join(adir, "rollout-2026-11-24T03-00-00-sent.jsonl")
            for p, ls, mt in ((p_arch, arch_lines, B + 500), (p_dup_s, dup_lines, B + 200), (p_dup_a, dup_lines, B + 200), (p_sent, sent_lines, B + 300)):
                open(p, "w", encoding="utf-8").write("".join(json.dumps(x, separators=(",", ":")) + "\n" for x in ls))
                os.utime(p, (mt, mt))
            paths = qc.rollout_paths(d)
            recs, sess, _ = q.codex_usage(0, d, auth="chatgpt")
            by_task = qpool.spend_groups(recs, lambda r: sess[r[2]]["task"])
            got = {k: (g["n"], round(g["usd"], 9)) for k, g in by_task.items()}
            self.assertEqual(len(paths), 4)
            self.assertEqual(got, {"arch-task": (1, 0.007), "dup-task": (1, 0.004), "sent-task": (1, 0.001)})  # dup-task: two files, one response
            self.assertEqual(qc.latest_reading(d), (B + 500, {"5h": (33.0, B + 18000)}))
            self.assertEqual({qpool.kind(sess[r[2]]) for r in recs}, {"delegated"})
            self.assertFalse(sess[p_sent]["first"].startswith("[T3"))

    def test_codex_free_rule(self):
        """Free-model rule (quota_parse_codex.CODEX_FREE, quota_lib.fit_left_out) on synthetic rollouts; hand values from the construction, never the code under test.
        c0 is_free: free under a ChatGPT sign-in from 2026-10-06 (local midnight) only: not under an API key, not before that date, not for gpt-6.1-sol.
        c1 free model only: one response, 1000 in 500 out -> $0.0, not unpriced; its 5 h interval left out under "exclude", kept under "keep".
        c2 free + priced: + gpt-6.1-sol 1000 in 2000 out = (1000 x 2 + 2000 x 10) / 1e6 = $0.022 in the same interval: left out under "exclude", kept under "keep".
        c3 API key, same responses: codex-auto-review unpriced (usd None), left out under both rules; sol $0.022."""
        B = int(datetime(2026, 11, 24, tzinfo=timezone.utc).timestamp())  # independent calendar calculation
        iso = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        tc = lambda t, turn, model: {"type": "turn_context", "timestamp": iso(t), "payload": {"turn_id": turn, "model": model}}
        tu = lambda t, rid, turn, inp, cached, out: {"type": "token_usage_record", "timestamp": iso(t), "payload": {"response_id": rid, "turn_id": turn, "usage": {"input_tokens": inp, "cached_input_tokens": cached, "output_tokens": out}}}
        free_lines = [tc(B, "turn-C", "codex-auto-review"), tu(B + 100, "f-1", "turn-C", 1000, 0, 500)]
        mixed_lines = free_lines + [tc(B, "turn-S", "gpt-6.1-sol"), tu(B + 200, "p-1", "turn-S", 1000, 0, 2000)]
        iv_free = [(B, B + 1800, {}, 1.0)]  # one 5 h interval holding f-1 only
        iv_mixed = [(B, B + 1800, {"gpt-6.1-sol": 0.022}, 1.0)]  # holds f-1 (+100 s) and p-1 (+200 s)
        on, before = datetime(2026, 10, 6, 12).timestamp(), datetime(2026, 10, 5, 12).timestamp()  # noon: the date itself is local midnight
        text = {"c0": "is_free: ChatGPT sign-in from 2026-10-06 only", "c1": "free only: $0.0, not unpriced, left out under exclude, kept under keep",
                "c2": "free + priced: sol $0.022, interval left out under exclude, kept under keep", "c3": "API key: codex-auto-review unpriced, left out under both rules, sol $0.022"}
        with tempfile.TemporaryDirectory() as d:
            roots = {}
            for name, ls in (("free", free_lines), ("mixed", mixed_lines)):
                day = os.path.join(d, name, "sessions", "2026", "11", "24")
                os.makedirs(day)
                open(os.path.join(day, f"rollout-{name}.jsonl"), "w", encoding="utf-8").write("".join(json.dumps(x) + "\n" for x in ls))
                roots[name] = os.path.join(d, name)
            recs_f = q.codex_usage(0, roots["free"], "chatgpt")[0]
            recs_m = q.codex_usage(0, roots["mixed"], "chatgpt")[0]
            recs_k = q.codex_usage(0, roots["mixed"], "apikey")[0]
        usd = lambda recs, m: [None if r[4] is None else round(r[4], 9) for r in recs if r[1] == m]
        split = lambda ivs, recs, rule: tuple(map(len, q.split_priced(ivs, recs, rule)[:2]))  # (kept, left out)
        with self.subTest("c0"):
            self.assertEqual([qc.is_free(*a) for a in (("codex-auto-review", B, "chatgpt"), ("codex-auto-review", B, "apikey"), ("codex-auto-review", on, "chatgpt"), ("codex-auto-review", before, "chatgpt"), ("gpt-6.1-sol", B, "chatgpt"))],
                             [True, False, True, False, False])
        with self.subTest("c1"):
            self.assertEqual((len(recs_f), usd(recs_f, "codex-auto-review"), split(iv_free, recs_f, "exclude"), split(iv_free, recs_f, "keep")), (1, [0.0], (0, 1), (1, 0)))
        with self.subTest("c2"):
            self.assertEqual((usd(recs_m, "gpt-6.1-sol"), usd(recs_m, "codex-auto-review"), split(iv_mixed, recs_m, "exclude"), split(iv_mixed, recs_m, "keep")), ([0.022], [0.0], (0, 1), (1, 0)))
        with self.subTest("c3"):
            self.assertEqual((usd(recs_k, "gpt-6.1-sol"), usd(recs_k, "codex-auto-review"), split(iv_mixed, recs_k, "exclude"), split(iv_mixed, recs_k, "keep")), ([0.022], [None], (0, 1), (0, 1)))

    def test_is_worker_row_decides_else_brief_after_leading_sender_line(self):
        sender = '[T3 Code: the agent in T3 thread "pm-thread-1" sent this message, not the user.]\n'
        brief = "Act as the reviewer sub-agent for this task.\n\nTask: x"
        self.assertTrue(q.is_worker(None, brief))  # no row: the brief itself
        self.assertTrue(q.is_worker(None, sender + "\n" + brief))  # no row: the brief behind the sender line
        self.assertFalse(q.is_worker(None, sender + "\nReview it."))  # no row, no brief: a PM started by an agent
        self.assertFalse(q.is_worker(None, "Owner note.\n" + sender + "\n" + brief))  # only the first line is a sender line
        self.assertTrue(q.is_worker("thread:delegated-task:x", "Review it."))  # a delegated row decides, brief or not
        self.assertFalse(q.is_worker("0e69b4ff-1111-4222-8333-444455556666", brief))  # a row that is not delegated decides
        self.assertEqual(q.strip_sender(sender + "\n" + brief), "\n" + brief)  # exactly the one leading line goes
        self.assertEqual(q.strip_sender("no sender\nline"), "no sender\nline")

    def test_sender_line_stripped_before_brief_detection(self):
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


if __name__ == "__main__":
    unittest.main(warnings="ignore")
