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


if __name__ == "__main__":
    unittest.main()
