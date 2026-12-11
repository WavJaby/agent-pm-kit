# SPDX-License-Identifier: MIT
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills" / "project-docs" / "tools"))
import docs_state


class HeadlessStateTest(unittest.TestCase):
    def test_headless_dispatch_worktree_and_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            worktree = str(Path(tmp) / "worker")
            dispatch = {"t": "dispatch", "tool": "headless", "id": "worker", "task": "example", "worktrees": [{"path": worktree}]}
            git = {"worktrees": [{"path": tmp}, {"path": worktree, "branch": "worker", "dirty": False, "merged": True}]}
            for status in ("completed", "failed", "cancelled", "closed"):
                running = docs_state.running_dispatches([dispatch])
                self.assertIn("worker", running)
                self.assertTrue(docs_state._worktree_lines(git, list(running.values()), [dispatch])[0].endswith(" in use"))
                rows = [dispatch, {"t": "report", "id": "worker", "status": status}]
                self.assertFalse(docs_state.running_dispatches(rows))
                self.assertTrue(docs_state._worktree_lines(git, [], rows)[0].endswith(" removable"))


if __name__ == "__main__":
    unittest.main()
