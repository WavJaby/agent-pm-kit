"""dispatch_cost.analyze() stage rule and anomalies on synthetic worker transcripts, hand-counted; thresholds read from config.defaults.json, not the code's copy. Temp dirs only.

Reads: skills/delegation-orchestrator/scripts/dispatch_cost.py, skills/delegation-orchestrator/config.defaults.json
Default: read-only
"""
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SKILL_DIR = os.path.join(ROOT, "skills", "delegation-orchestrator")
sys.path.insert(0, os.path.join(SKILL_DIR, "scripts"))
import dispatch_cost as dc  # noqa: E402

with open(os.path.join(SKILL_DIR, "config.defaults.json"), encoding="utf-8") as f:
    DEFAULTS = json.load(f)
CFG = {k: DEFAULTS[f"cost.{k}"]["value"] for k in ("gate_responses_n", "read_chars_n", "repeat_n", "reread_n", "repeat_min_n", "output_max_k", "top_n", "test_re")}
GATE = "bash .tmp/t/gate.sh"
BRIEF = f"Role: implementer\nState note: notes/w-state.md (outside the repo).\nGate: {GATE}\nDo the thing.\n"
T0 = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc).timestamp()


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def tu(uid, name, **inp):
    return {"type": "tool_use", "id": uid, "name": name, "input": inp}


def bash(uid, command):
    return tu(uid, "Bash", command=command)


def resp(tok, *blocks, chars=0):
    """One response: tok input tokens; each of its tool results has chars chars."""
    return (tok, list(blocks), chars)


def write_transcript(path, brief, responses):
    """Brief = first record at T0; response k (1-based) at T0 + 10 k s, its tool results 1 s later."""
    lines = [{"type": "user", "timestamp": iso(T0), "message": {"role": "user", "content": brief}}]
    for k, (tok, blocks, chars) in enumerate(responses, 1):
        t = T0 + 10 * k
        lines.append({"type": "assistant", "timestamp": iso(t), "requestId": f"r{k}", "cwd": "/wt",
                      "message": {"id": f"m{k}", "model": "claude-opus-5-5", "usage": {"input_tokens": tok}, "content": blocks}})
        for b in blocks:
            if b["type"] == "tool_use":
                lines.append({"type": "user", "timestamp": iso(t + 1), "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": b["id"], "content": "x" * chars}]}})
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(json.dumps(x) for x in lines) + "\n")


def analyze_case(responses, brief=BRIEF):
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "worker.jsonl")
        write_transcript(path, brief, responses)
        return dc.analyze(path, brief, CFG)


# 12 responses, tok = 1000 k: I = 1-4, E = 5 6 12, G = 7-10 (gate, wait, .tmp reads), W = 11 (non-.tmp read after the gate)
MAIN = [
    resp(1000, tu("a1", "Read", file_path="a.py"), chars=100),
    resp(2000, bash("a2", "ls")),
    resp(3000, tu("a3", "Write", file_path="notes/w-state.md", content="s")),  # the brief's state note: not a work write
    resp(4000, tu("a4", "Write", file_path=".tmp/t/scratch.txt", content="s")),  # scratch: not a work write
    resp(5000, tu("a5", "Edit", file_path="a.py")),  # first work write
    resp(6000, bash("a6", "git commit -m x")),  # commit = work write
    resp(7000, bash("a7", GATE)),
    resp(8000, tu("a8", "mcp__t3-code__t3_background_wait", taskIds=["b1"])),
    resp(9000, tu("a9", "Read", file_path=".tmp/t/gate.log")),
    resp(10000, bash("a10", "tail -n 5 .tmp/t/gate.log")),
    resp(11000, bash("a11", "cat notes/w-state.md")),
    resp(12000, tu("a12", "Edit", file_path="a.py")),
]


class StageRule(unittest.TestCase):
    def test_stages_and_totals(self):
        res = analyze_case(MAIN)
        got = {s: None if res["stages"][s] is None else (res["stages"][s]["n"], res["stages"][s]["tok"], res["stages"][s]["calls"]) for s in ("I", "E", "T", "G", "W")}
        want = {"I": (4, 10_000, 4), "E": (3, 23_000, 3), "T": None, "G": (4, 34_000, 4), "W": (1, 11_000, 1)}
        self.assertEqual(got, want)
        self.assertEqual((res["resp"], res["total"]["tok"]), (12, 78_000))
        self.assertEqual(res["wall_I"], 50.0)  # brief record (T0) to the first write, response 5
        self.assertEqual(res["anoms"], [])

    def test_block_lines(self):
        head = dc.block("w", analyze_case(MAIN)).splitlines()[0]
        self.assertIn("12 resp, D 78K", head)
        self.assertIn("I 4r 10K 13% | E 3r 23K 29% | T - | G 4r 34K 44% | W 1r 11K 14%", head)

    def test_state_note_backticked_path_with_spaces(self):  # <state>/state-notes under a home dir with a space
        p = "D:/a b/.agent-pm-kit/state-notes/E--p/w.md"
        self.assertEqual(dc.state_notes(f"**State note**: `{p}` (outside git)."), {os.path.normcase(os.path.normpath(p))})

    def test_state_note_path(self):
        self.assertEqual(dc.state_notes("State note: notes/w-state.md (outside the repo)."), {os.path.normcase(os.path.normpath("notes/w-state.md"))})

    def test_no_write_is_all_intake(self):
        res = analyze_case([resp(1000, tu("r1", "Read", file_path="a.py"), chars=5), resp(2000, bash("r2", "ls"))], "Role: researcher\nDo it.\n")
        self.assertEqual((res["stages"]["I"]["n"], res["stages"]["I"]["tok"], res["stages"]["I"]["calls"]), (2, 3_000, 2))
        self.assertIsNone(res["wall_I"])
        self.assertTrue(all(res["stages"][s] is None for s in ("E", "T", "G", "W")))

    def test_test_stage_only_between_writes(self):
        res = analyze_case([resp(1000, tu("e1", "Edit", file_path="a.py")), resp(2000, bash("t1", "python -I tests/test_x.py")), resp(3000, tu("e2", "Edit", file_path="a.py"))])
        self.assertEqual({s: (res["stages"][s] or {}).get("tok") for s in ("E", "T")}, {"E": 4_000, "T": 2_000})

    def test_multi_word_read_only_entry(self):
        # `git status` (READ_ONLY, two words) on the gate's .tmp output stays G; hand count: E r1+r4 = 1K+4K, G r2+r3 = 2K+3K, W none
        res = analyze_case([resp(1000, tu("e1", "Edit", file_path="a.py")), resp(2000, bash("g1", GATE)), resp(3000, bash("g2", "git status .tmp/t/gate.log")), resp(4000, tu("e2", "Edit", file_path="a.py"))])
        got = {s: None if res["stages"][s] is None else (res["stages"][s]["n"], res["stages"][s]["tok"], res["stages"][s]["calls"]) for s in ("E", "G", "W")}
        self.assertEqual(got, {"E": (2, 5_000, 2), "G": (2, 5_000, 2), "W": None})


class Anomalies(unittest.TestCase):
    def test_gate_line_by_role(self):
        self.assertIn("no Gate: line", analyze_case(MAIN, "Role: implementer\nDo the thing.\n")["anoms"])
        self.assertNotIn("no Gate: line", analyze_case(MAIN, "Role: researcher\nDo the thing.\n")["anoms"])

    def test_no_gate_call_after_write(self):
        res = analyze_case([resp(1000, tu("e1", "Edit", file_path="a.py")), resp(2000, bash("l1", "ls"))])
        self.assertIn("no gate call", res["anoms"])

    def test_gate_threshold(self):
        m = CFG["gate_responses_n"]
        for n, flagged in ((m, False), (m + 1, True)):
            res = analyze_case([resp(1000, tu("e1", "Edit", file_path="a.py"))] + [resp(2000, bash(f"g{i}", GATE)) for i in range(n)])
            self.assertEqual(res["stages"]["G"]["n"], n)
            self.assertEqual(any(a.startswith(f"gate {n} responses") for a in res["anoms"]), flagged)

    def test_whole_read_threshold(self):
        n = CFG["read_chars_n"]
        for chars, flagged in ((n, False), (n + 1, True)):
            res = analyze_case([resp(1000, tu("r", "Read", file_path="a.py"), chars=chars)])
            self.assertEqual(any(a.startswith("whole read") for a in res["anoms"]), flagged)

    def test_repeat_threshold(self):
        cmd = "python tool.py --pad=" + "p" * CFG["repeat_min_n"]
        k = CFG["repeat_n"]
        for n, flagged in ((k, True), (k - 1, False)):
            res = analyze_case([resp(1000, bash(f"c{i}", cmd)) for i in range(n)])
            self.assertEqual(any(a.startswith("repeat python tool.py") for a in res["anoms"]), flagged)

    def test_tool_use_logged_twice_counts_once(self):
        # Claude logs one tool_use block in more than one record (same id): one call, one whole read, one top entry
        n = CFG["read_chars_n"]
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "worker.jsonl")
            write_transcript(path, BRIEF, [resp(1000, tu("r", "Read", file_path="a.py"), chars=n + 1)])
            with open(path, encoding="utf-8") as f:
                lines = f.read().splitlines()
            with open(path, "w", encoding="utf-8") as f:
                f.write("\n".join(lines[:2] + [lines[1]] + lines[2:]) + "\n")  # the response record again, before its result
            res = dc.analyze(path, BRIEF, CFG)
        self.assertEqual(res["total"]["calls"], 1)
        self.assertEqual(len(res["top"]), 1)
        self.assertIn(f"whole read > {n} ch x1", res["anoms"])

    def test_reread_threshold(self):
        k = CFG["reread_n"]
        for n, flagged in ((k, True), (k - 1, False)):
            res = analyze_case([resp(1000, tu(f"r{i}", "Read", file_path="a.py")) for i in range(n + 1)])
            self.assertEqual(f"re-read a.py x{n}" in res["anoms"], flagged)

    def test_reread_not_flagged(self):
        cases = {
            "same response": [resp(1000, tu("r1", "Read", file_path="a.py"), tu("r2", "Read", file_path="a.py"))],
            "other range": [resp(1000, tu("r1", "Read", file_path="a.py")), resp(2000, tu("r2", "Read", file_path="a.py", offset=5, limit=10))],
            "write between": [resp(1000, tu("r1", "Read", file_path="a.py")), resp(2000, tu("e1", "Edit", file_path="a.py")), resp(3000, tu("r2", "Read", file_path="a.py"))],
        }
        for case, rs in cases.items():
            self.assertFalse(any(a.startswith("re-read") for a in analyze_case(rs)["anoms"]), case)

    def test_whole_read_where_span_given(self):
        brief = BRIEF + "Nodes: req:1 src/a.py#f docs/x.md\n"
        res = analyze_case([resp(1000, tu("r1", "Read", file_path="/wt/src/a.py"))], brief)
        self.assertEqual([a for a in res["anoms"] if a.startswith("whole read where span given")], [f"whole read where span given {SPAN_SHOWN} x1"])
        for case, inp in {"ranged": {"file_path": "/wt/src/a.py", "offset": 1, "limit": 9}, "no # id": {"file_path": "/wt/docs/x.md"}, "other file": {"file_path": "/wt/src/b.py"}}.items():
            res = analyze_case([resp(1000, tu("r1", "Read", **inp))], brief)
            self.assertFalse(any(a.startswith("whole read where span given") for a in res["anoms"]), case)


SPAN_SHOWN = "src/a.py" if os.path.isabs("/wt") else "/wt/src/a.py"  # the span anomaly path: relative to the run's cwd /wt where the OS treats /wt as absolute, else as logged


if __name__ == "__main__":
    unittest.main()
