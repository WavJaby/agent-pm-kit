"""What a landing recorded by docs_state rec does to the open routing attempts of its item.

Reads: skills/project-docs/tools/docs_state.py, delegation-orchestrator scripts/route_log.py
Default: read-only (in-memory graphs only; no repo or filesystem writes)
"""
import os
import sys
import tempfile
import unittest
from unittest import mock

TOOLS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "project-docs", "tools"))
sys.path.insert(0, TOOLS)
sys.path.insert(0, os.path.join(TOOLS, "..", "..", "delegation-orchestrator", "scripts"))

import docs_state  # noqa: E402
import route_log as rl  # noqa: E402


S = "claude-haiku-5-5 xhigh claude-code @aaaa00000001"  # s: the first candidate of a chain
T = "claude-opus-5-5 medium claude-code @aaaa00000001"  # t: the escalation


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
            with mock.patch.object(docs_state, "_route_log", return_value=fake), \
                 mock.patch.object(docs_state, "dispatch_nodes", return_value=["n1"]), \
                 mock.patch.object(docs_state, "lookup", return_value="n1"):
                lines = docs_state.landing_routes(None, {"nodes": {"n1": {"state": "landed"}}},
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
            with mock.patch.object(docs_state, "_route_log", return_value=rl), \
                 mock.patch.object(rl, "caller_project", return_value=self.A), \
                 mock.patch.object(rl, "close_landed", side_effect=lambda proj, tasks: orig_close(proj, tasks, state=d, t=5.0)), \
                 mock.patch.object(docs_state, "lookup", side_effect=lambda _g, n: n):
                lines = docs_state.landing_routes(None, {"nodes": {"n1": {"state": "landed"}}}, ledger, {"n1": "sha"})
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
            with mock.patch.object(docs_state, "_route_log", return_value=rl), \
                 mock.patch.object(rl, "caller_project", return_value=self.A), \
                 mock.patch.object(rl, "close_landed", side_effect=lambda proj, tasks: orig_close(proj, tasks, state=d, t=8.0)), \
                 mock.patch.object(docs_state, "lookup", side_effect=lambda _g, n: n):
                lines2 = docs_state.landing_routes(None, {"nodes": {"n2": {"state": "landed"}}}, ledger2, {"n2": "sha2"})
            self.assertEqual(lines2, [
                "! both-a routing: several open tasks: record done or fail --cause",
                "! both-b routing: several open tasks: record done or fail --cause",
            ])
            self.assertIn("both-a", {a["task"] for a in rl.open_attempts(rl.read_rows(d)[0], self.A)})
            self.assertIn("both-b", {a["task"] for a in rl.open_attempts(rl.read_rows(d)[0], self.A)})


if __name__ == "__main__":
    unittest.main()
