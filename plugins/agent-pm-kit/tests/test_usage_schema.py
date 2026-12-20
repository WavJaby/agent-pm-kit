"""usage-now.json as usage_refresh.py writes and reads it, against the shared fixture (fixtures/usage-now.json, also read by test_statusline.mjs)
and the statusLine's own write (fixtures/statusline/cases.json)."""
import json
import os
import sys
import unittest
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "skills", "delegation-orchestrator", "scripts"))
import usage_refresh as u  # noqa: E402

FIXTURE = os.path.join(HERE, "fixtures", "usage-now.json")
CASES = os.path.join(HERE, "fixtures", "statusline", "cases.json")
WRITTEN_AT = 1799999600  # the fixture's top-level written_at


def iso(epoch):
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat()


class UsageNowSchema(unittest.TestCase):
    def setUp(self):
        with open(FIXTURE, encoding="utf-8") as f:
            self.fixture = json.load(f)

    def test_writer_output_for_a_get_usage_reply_is_the_fixture(self):
        reply = {"response": {"response": {"rate_limits": {
            "five_hour": {"utilization": 42.5, "resets_at": iso(1800010000)},
            "seven_day": {"utilization": 87, "resets_at": iso(1800500000)},
            "model_scoped": [{"display_name": "Opus", "utilization": 12}],
            "weekly_scoped_shares": [{"limit_index": 1, "used_percent_of_weekly": 5, "allowance_percent_of_weekly": 10}],
        }}}}
        self.assertEqual(u.reading(reply, WRITTEN_AT), self.fixture)

    def test_reader_takes_the_fixture_fresh_within_max_age(self):
        self.assertTrue(u.fresh(self.fixture, "five_hour", 300, WRITTEN_AT + 100))
        self.assertFalse(u.fresh(self.fixture, "five_hour", 300, WRITTEN_AT + 400))

    def test_statusline_written_document_is_fresh_by_its_window_stamp(self):
        with open(CASES, encoding="utf-8") as f:
            doc = next(c for c in json.load(f) if c["name"] == "full-stdin")["expected"]["usage_now"]
        self.assertEqual(set(doc), {"five_hour", "seven_day", "written_at", "session_id", "source"})
        self.assertTrue(u.fresh(doc, "five_hour", 300, doc["written_at"] + 100))
        self.assertFalse(u.fresh(doc, "five_hour", 300, doc["written_at"] + 400))


class UsageLogRowKinds(unittest.TestCase):
    """load_samples judges each usage-log row by its kind: an antigravity window row is valid, not malformed."""
    ROWS = [{"t": 100, "used7": 10, "reset": 900, "used5": 1, "reset5": 200, "acct": "a"},
            {"t": 110, "platform": "codex", "used7": 5, "reset": 900, "acct": "c"},
            {"t": 120, "platform": "antigravity", "group": "G", "window": "weekly", "used_pct": 1.4, "reset_t": None},
            {"t": 130, "platform": "antigravity", "group": "G", "window": "5h", "used_pct": "x", "reset_t": None},  # bad window row
            {"t": "x", "used7": 1},  # bad sample row
            {"t": 140, "acct": "a"}]  # no used7

    def load(self, platform):
        import io
        import tempfile
        from contextlib import redirect_stderr
        import quota_lib as q
        d = tempfile.mkdtemp()
        log = os.path.join(d, "usage-log.jsonl")
        with open(log, "w", encoding="utf-8") as f:
            f.write("".join(json.dumps(r) + "\n" for r in self.ROWS) + "{torn\n")
        err = io.StringIO()
        q._MALFORMED_SEEN.discard(log)
        with redirect_stderr(err):
            rows = q.load_meters(platform, log=log) if platform == "antigravity" else q.load_samples(log=log, platform=platform)
        return rows, err.getvalue()

    def test_window_rows_are_not_counted_malformed(self):
        rows, err = self.load("claude")
        self.assertEqual([r["t"] for r in rows], [100])
        self.assertIn("skipped 4 malformed", err)  # bad window row, t "x", no used7, torn line; the valid window row is not counted

    def test_load_meters_drops_a_bad_window_row(self):
        rows, _ = self.load("antigravity")
        self.assertEqual([(r["t"], r["used7"]) for r in rows], [(120, 1.4)])


class SinceBoundedReaders(unittest.TestCase):
    """since-bounded reads match full reads filtered by since (multi-block seek, boundary out-of-order rows, partial last line, mtime skip)."""

    def _write_multiblock_log(self, path, since):
        # Pad >2x LOG_BLOCK_BYTES of old rows before since - LOG_ORDER_MARGIN_S so backward seek stops before byte 0.
        old_t = since - 10_000
        pad = "".join(
            json.dumps({"t": old_t + i, "used7": 1, "reset": old_t + 604800, "used5": 0, "reset5": old_t + 18000, "acct": "a1"}) + "\n"
            for i in range(1600)
        )
        # Rows around the boundary, intentionally out of order (within LOG_ORDER_MARGIN_S), plus a malformed line and a partial last line.
        tail = [
            json.dumps({"t": since + 15, "used7": 21, "reset": since + 604800, "used5": 5, "reset5": since + 18000, "acct": "a1"}),
            json.dumps({"t": since - 40, "used7": 20, "reset": since + 604800, "used5": 4, "reset5": since + 18000, "acct": "a1"}),
            json.dumps({"t": since + 5, "used7": 20, "reset": since + 604800, "used5": 4, "reset5": since + 18000, "acct": "a1"}),
            json.dumps({"t": since + 10, "platform": "codex", "used7": 12, "reset": since + 604800, "used5": 3, "reset5": since + 18000, "acct": "codex"}),
            json.dumps({"t": since - 20, "platform": "codex", "used7": 11, "reset": since + 604800, "used5": 2, "reset5": since + 18000, "acct": "codex"}),
            json.dumps({"t": since + 30, "platform": "antigravity", "group": "G", "window": "weekly", "used_pct": 14.5, "reset_t": since + 500000}),
            json.dumps({"t": since - 10, "platform": "antigravity", "group": "G", "window": "weekly", "used_pct": 14.0, "reset_t": since + 500000}),
            json.dumps({"t": since + 30, "platform": "antigravity", "group": "G", "window": "5h", "used_pct": 6.25, "reset_t": since + 18000}),
            "{malformed-terminated",
        ]
        # UTF-8 BOM at byte 0 + padded old rows + boundary tail + unterminated partial last line.
        with open(path, "w", encoding="utf-8-sig", newline="\n") as f:
            f.write(pad + "\n".join(tail) + "\n" + '{"t": 9999999999, "used7": 50')

    def test_load_samples_since_bounded_and_no_resource_warning(self):
        import gc, io, shutil, tempfile, warnings
        from contextlib import redirect_stderr
        import quota_lib as q
        since = 1_800_000_000
        d = tempfile.mkdtemp()
        try:
            log = os.path.join(d, "usage-log.jsonl")
            self._write_multiblock_log(log, since)
            self.assertGreater(os.path.getsize(log), 2 * q.LOG_BLOCK_BYTES)
            q._MALFORMED_SEEN.discard(log)
            err = io.StringIO()
            with warnings.catch_warnings(record=True) as ws:
                warnings.simplefilter("always", ResourceWarning)
                with redirect_stderr(err):
                    got = q.load_samples(since=since, log=log, platform="claude")
                    full = [r for r in q.load_samples(since=0, log=log, platform="claude") if r["t"] >= since]
                gc.collect()
            self.assertEqual([w for w in ws if issubclass(w.category, ResourceWarning)], [])
            expected = [
                {"t": since + 5, "used7": 20, "reset": since + 604800, "used5": 4, "reset5": since + 18000, "acct": "a1", "fable7": None},
                {"t": since + 15, "used7": 21, "reset": since + 604800, "used5": 5, "reset5": since + 18000, "acct": "a1", "fable7": None},
            ]
            self.assertEqual(got, expected)
            self.assertEqual(got, full)
            # Only the 1 terminated malformed line is counted; the unterminated partial last line is ignored.
            self.assertIn("skipped 1 malformed", err.getvalue())
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_load_windows_and_load_meters_since_bounded(self):
        import shutil, tempfile
        import quota_lib as q
        since = 1_800_000_000
        d = tempfile.mkdtemp()
        try:
            log = os.path.join(d, "usage-log.jsonl")
            self._write_multiblock_log(log, since)
            q._MALFORMED_SEEN.add(log)  # silence stderr warning already tested above
            got_w = q.load_windows("antigravity", since=since, log=log)
            full_w = [r for r in q.load_windows("antigravity", since=0, log=log) if r["t"] >= since]
            expected_w = [
                {"t": since + 30, "platform": "antigravity", "group": "G", "window": "weekly", "used_pct": 14.5, "reset_t": since + 500000},
                {"t": since + 30, "platform": "antigravity", "group": "G", "window": "5h", "used_pct": 6.25, "reset_t": since + 18000},
            ]
            self.assertEqual(got_w, expected_w)
            self.assertEqual(got_w, full_w)

            got_ag = q.load_meters("antigravity", since=since, log=log)
            full_ag = [r for r in q.load_meters("antigravity", since=0, log=log) if r["t"] >= since]
            expected_ag = [{
                "t": since + 30, "platform": "antigravity", "acct": "G",
                "used5": 6.25, "reset5": since + 18000, "used7": 14.5, "reset": since + 500000,
            }]
            self.assertEqual(got_ag, expected_ag)
            self.assertEqual(got_ag, full_ag)

            got_cx = q.load_meters("codex", since=since, log=log)
            full_cx = [r for r in q.load_meters("codex", since=0, log=log) if r["t"] >= since]
            expected_cx = [{
                "t": since + 10, "platform": "codex", "used7": 12, "reset": since + 604800,
                "used5": 3, "reset5": since + 18000, "acct": "codex", "fable7": None,
            }]
            self.assertEqual(got_cx, expected_cx)
            self.assertEqual(got_cx, full_cx)
            self.assertEqual(q.load_windows("antigravity", since=since, log=os.path.join(d, "missing.jsonl")), [])
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_load_usage_since_skips_old_mtime_and_matches_full(self):
        import shutil, tempfile
        import quota_lib as q
        since = 1_800_000_000
        d = tempfile.mkdtemp()
        try:
            proj = os.path.join(d, "projA")
            sub = os.path.join(proj, "sess-new", "subagents")
            os.makedirs(sub)
            old_f = os.path.join(proj, "sess-old.jsonl")
            new_f = os.path.join(proj, "sess-new.jsonl")
            child_f = os.path.join(sub, "agent-1.jsonl")

            def _asst(ts, mid, rid, inp, out):
                return json.dumps({
                    "type": "assistant", "timestamp": iso(ts), "requestId": rid,
                    "message": {"id": mid, "model": "claude-haiku-4-5", "usage": {"input_tokens": inp, "output_tokens": out}},
                })

            with open(old_f, "w", encoding="utf-8") as f:
                f.write(_asst(since - 200, "m0", "r0", 1_000_000, 0) + "\n")
            with open(new_f, "w", encoding="utf-8") as f:
                f.write(_asst(since - 50, "m1", "r1", 1_000_000, 0) + "\n")
                f.write(_asst(since + 20, "m2", "r2", 1_000_000, 0) + "\n")
                f.write('{"type": "assistant", "timestamp":')  # partial last line
            with open(child_f, "w", encoding="utf-8") as f:
                f.write(_asst(since + 30, "m3", "r3", 0, 1_000_000) + "\n")

            os.utime(old_f, (since - 100, since - 100))
            os.utime(new_f, (since + 100, since + 100))
            os.utime(child_f, (since + 100, since + 100))

            q.configure(enabled=False)
            try:
                recs, sess = q.load_usage(since=since, roots=[(q.LOCAL, d)], resolve=lambda _sid, _t: "a1", acct_log=os.path.join(d, "none.jsonl"))
                full_recs, _ = q.load_usage(since=0, roots=[(q.LOCAL, d)], resolve=lambda _sid, _t: "a1", acct_log=os.path.join(d, "none.jsonl"))
            finally:
                q.configure(enabled=True)

            # Haiku 5.5 PRICE=(0.10, 0.50, 0.01) with 5x tier above 100K prompt: 1M in -> 0.10*5=$0.50; 0 in + 1M out -> 0.50*1=$0.50.
            expected = [
                (float(since + 20), "haiku", new_f, (1_000_000, 0, 0, 0, 0), 0.5, "a1"),
                (float(since + 30), "haiku", child_f, (0, 1_000_000, 0, 0, 0), 0.5, "a1"),
            ]
            self.assertEqual(sorted(recs), sorted(expected))
            self.assertEqual(sorted(recs), sorted(r for r in full_recs if r[0] >= since))
            self.assertNotIn(old_f, sess)
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_codex_responses_since_skips_old_mtime_and_matches_full(self):
        import shutil, tempfile
        import quota_lib as q
        since = 1_800_000_000
        d = tempfile.mkdtemp()
        try:
            sdir = os.path.join(d, "sessions", "2026", "12", "12")
            adir = os.path.join(d, "archived_sessions")
            os.makedirs(sdir)
            os.makedirs(adir)
            old_f = os.path.join(sdir, "rollout-old.jsonl")
            new_f = os.path.join(adir, "rollout-new.jsonl")

            def _turn(ts, tid):
                return json.dumps({"timestamp": iso(ts), "type": "turn_context", "payload": {"turn_id": tid, "model": "gpt-6-luna"}})

            def _resp(ts, tid, rid, inp, out):
                return json.dumps({
                    "timestamp": iso(ts), "type": "token_usage_record",
                    "payload": {"turn_id": tid, "response_id": rid, "usage": {"input_tokens": inp, "cached_input_tokens": 0, "output_tokens": out}},
                })

            with open(old_f, "w", encoding="utf-8") as f:
                f.write(_turn(since - 250, "t0") + "\n" + _resp(since - 200, "t0", "resp0", 1_000_000, 0) + "\n")
            with open(new_f, "w", encoding="utf-8") as f:
                f.write(_turn(since - 60, "t1") + "\n" + _resp(since - 50, "t1", "resp1", 1_000_000, 0) + "\n")
                f.write(_resp(since + 25, "t1", "resp2", 1_000_000, 2_000_000) + "\n")
                f.write('{"timestamp": "2026-12-12T00:00:00Z", "type":')  # partial last line

            os.utime(old_f, (since - 100, since - 100))
            os.utime(new_f, (since + 100, since + 100))

            q.configure(enabled=False)
            try:
                recs, sess, _ = q.codex_usage(since=since, root=d, auth="chatgpt")
                got = q.codex_responses(since=since, root=d, auth="chatgpt")
                full = q.codex_responses(since=0, root=d, auth="chatgpt")
            finally:
                q.configure(enabled=True)

            # gpt-6-luna above-tier (>272k input): $0.2/MTok input, $0.75/MTok output -> 1*0.2 + 2*0.75 = $1.70.
            expected = [(float(since + 25), "gpt-6-luna", new_f, (1_000_000, 2_000_000, 0, 0, 0), 1.7, q.CODEX_ACCT)]
            self.assertEqual(got, expected)
            self.assertEqual(recs, expected)
            self.assertEqual(got, [r for r in full if r[0] >= since])
            self.assertNotIn(old_f, sess)
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_codex_usage_excludes_guardian_and_tmp_probe_from_workers(self):
        import shutil, tempfile
        import quota_fit as qf
        import quota_lib as q
        import quota_pool as qpool
        since = 1_800_000_000
        d = tempfile.mkdtemp()
        try:
            sdir = os.path.join(d, "sessions", "2026", "12", "18")
            os.makedirs(sdir)

            def _write(name, meta_payload, prompt, model, rid, inp, out):
                p = os.path.join(sdir, name)
                lines = [
                    {"timestamp": iso(since), "type": "session_meta", "payload": meta_payload},
                    {"timestamp": iso(since + 1), "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": prompt}]}},
                    {"timestamp": iso(since + 2), "type": "turn_context", "payload": {"turn_id": "t1", "model": model}},
                    {"timestamp": iso(since + 10), "type": "token_usage_record", "payload": {"turn_id": "t1", "response_id": rid, "usage": {"input_tokens": inp, "cached_input_tokens": 0, "output_tokens": out}}},
                ]
                with open(p, "w", encoding="utf-8") as f:
                    f.write("".join(json.dumps(x, separators=(",", ":")) + "\n" for x in lines))
                os.utime(p, (since + 100, since + 100))
                return p

            p_guard = _write(
                "rollout-guardian.jsonl",
                {"id": "s-guard", "source": {"subagent": {"other": "guardian"}}, "thread_source": "guardian_review", "cwd": "C:\\work\\proj"},
                "Act as the reviewer sub-agent.\nTask: quoted-task",
                "codex-auto-review", "r-guard", 10_000, 500,
            )
            p_probe = _write(
                "rollout-probe.jsonl",
                {"id": "s-probe", "source": "vscode", "cwd": "C:\\temp\\agent-pm-kit-tmp-abc123\\repo"},
                '[T3 Code: the agent in T3 thread "pm-1" sent this message, not the user.]\n\nRole: implementer\nTask: probe-task\n',
                "gpt-6-luna", "r-probe", 100_000, 100_000,
            )
            p_worker = _write(
                "rollout-worker.jsonl",
                {"id": "s-worker", "source": "vscode", "cwd": "C:\\work\\proj"},
                '[T3 Code: the agent in T3 thread "pm-1" sent this message, not the user.]\n\nRole: implementer\nTask: real-task\n',
                "gpt-6-luna", "r-worker", 100_000, 100_000,
            )
            p_sub = _write(
                "rollout-subagent.jsonl",
                {"id": "s-sub", "source": {"subagent": {"thread_spawn": {"parent_thread_id": "s-worker"}}}, "parent_thread_id": "s-worker", "cwd": "C:\\work\\proj"},
                "Role: researcher\nTask: sub-task\n",
                "gpt-6-luna", "r-sub", 100_000, 0,
            )

            q.configure(enabled=False)
            try:
                recs, sess, _ = q.codex_usage(since=since, root=d, auth="chatgpt")
            finally:
                q.configure(enabled=True)

            # All 4 usage rows remain in recs so totals stay intact.
            self.assertEqual(len(recs), 4)
            # Guardian review: excluded from workers, kept under scope "guardian".
            self.assertEqual(sess[p_guard]["scope"], "guardian")
            self.assertFalse(sess[p_guard]["child"])
            self.assertFalse(sess[p_guard]["delegated"])
            self.assertIsNone(sess[p_guard]["task"])
            self.assertFalse(q.is_worker_session(sess[p_guard]))
            self.assertEqual(qpool.kind(sess[p_guard]), "guardian")
            # Tmp probe (cwd path component agent-pm-kit-tmp-*): excluded from workers, kept under scope "probe".
            self.assertEqual(sess[p_probe]["scope"], "probe")
            self.assertFalse(sess[p_probe]["child"])
            self.assertFalse(sess[p_probe]["delegated"])
            self.assertIsNone(sess[p_probe]["task"])
            self.assertFalse(q.is_worker_session(sess[p_probe]))
            self.assertEqual(qpool.kind(sess[p_probe]), "probe")
            # Real delegated worker and real subagent remain workers with their Task tags.
            self.assertEqual(sess[p_worker]["scope"], "delegated")
            self.assertTrue(sess[p_worker]["delegated"])
            self.assertTrue(q.is_worker_session(sess[p_worker]))
            self.assertEqual(sess[p_worker]["task"], "real-task")
            self.assertEqual(sess[p_sub]["scope"], "subagent")
            self.assertTrue(sess[p_sub]["child"])
            self.assertTrue(q.is_worker_session(sess[p_sub]))
            self.assertEqual(sess[p_sub]["task"], "sub-task")

            # quota_fit.task_rows counts neither guardian nor probe as untagged workers, while keeping their $ in untagged total.
            priced = [r for r in recs if r[4] is not None]
            tasks, untagged = qf.task_rows(priced, sess, {}, {})
            self.assertEqual([t["task"] for t in tasks], ["real-task", "sub-task"])
            self.assertEqual(untagged["worker"], 0)
            self.assertEqual(untagged["sessions"], 2)
            self.assertAlmostEqual(untagged["usd"], 0.06, places=9)  # gpt-6-luna 0.1M*0.1 + 0.1M*0.5 = $0.06; guardian $0.00
        finally:
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
