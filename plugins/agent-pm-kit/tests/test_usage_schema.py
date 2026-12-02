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


if __name__ == "__main__":
    unittest.main()
