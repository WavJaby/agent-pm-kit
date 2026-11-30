"""quota_lib.append_rows under concurrent writers: PROCS processes append ROWS rows each to one file; each row present once, each line valid JSON.

Reads: skills/delegation-orchestrator/scripts/quota_lib.py; a temp directory
Default: read-only (library test; writes a temp file only)
"""
import json, os, subprocess, sys, tempfile, unittest

SCRIPTS = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "skills", "delegation-orchestrator", "scripts"))
PROCS, ROWS = 4, 100
CHILD = (
    "import os, sys, time\n"
    "sys.path.insert(0, sys.argv[1])\n"
    "import quota_lib as q\n"
    "gate, path, wid, n = sys.argv[2:6]\n"
    "while not os.path.exists(gate):\n"
    "    time.sleep(0.001)\n"
    "for i in range(int(n)):\n"
    "    q.append_rows(path, [{'w': int(wid), 'i': i, 'pad': 'x' * 150}])\n"
)


class ConcurrentAppend(unittest.TestCase):
    def test_every_row_once_every_line_whole(self):
        with tempfile.TemporaryDirectory() as d:
            path, gate = os.path.join(d, "usage-log.jsonl"), os.path.join(d, "go")
            procs = [subprocess.Popen([sys.executable, "-c", CHILD, SCRIPTS, gate, path, str(w), str(ROWS)]) for w in range(PROCS)]
            open(gate, "w").close()
            codes = [p.wait(timeout=120) for p in procs]
            self.assertEqual(codes, [0] * PROCS)
            with open(path, encoding="utf-8") as f:
                rows = [json.loads(line) for line in f]
            self.assertEqual(sorted((r["w"], r["i"]) for r in rows), [(w, i) for w in range(PROCS) for i in range(ROWS)])


if __name__ == "__main__":
    unittest.main()
