# SPDX-License-Identifier: MIT
import json
import os
import subprocess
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

    def test_show_git_reports_private_members_and_unlanded_branches(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            main, wt = root / "main", root / "worker"
            env = {**os.environ, "HOME": str(root), "USERPROFILE": str(root), "XDG_CONFIG_HOME": str(root), "GIT_CONFIG_NOSYSTEM": "1"}

            def git(repo, *args):
                subprocess.run(["git", "-C", str(repo), "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", *args], env=env, capture_output=True, check=True)

            def init(repo, base):
                git(repo, "init", "-qb", base)
                git(repo, "add", ".")
                git(repo, "commit", "-qm", "baseline")

            def show():
                run = subprocess.run([sys.executable, docs_state.__file__, "show", "--filter", "git", "--json"], cwd=main, env=env, capture_output=True, text=True)
                self.assertEqual(run.returncode, 0, run.stderr)
                return json.loads(run.stdout)["groups"]["git"]

            main.mkdir()
            (main / ".gitignore").write_text("/docs/.agent/\n/.agents/\n/vendor/\n", encoding="utf-8")
            init(main, "main")
            for rel, base in (("docs/.agent", "master"), (".agents", "rules"), ("vendor", "main")):
                repo = main / rel
                repo.mkdir(parents=True)
                (repo / "README.md").write_text("baseline\n", encoding="utf-8")
                init(repo, base)
            git(main / "vendor", "remote", "add", "origin", "https://example.invalid/vendor.git")
            git(main, "worktree", "add", "-qb", "worker", str(wt))
            for rel in ("docs/.agent", ".agents", "vendor"):
                git(main / rel, "worktree", "add", "-qb", "worker", str(wt / rel))
            git(main, "config", "status.showUntrackedFiles", "no")
            stray = wt / "untracked.txt"
            stray.write_text("outer work\n", encoding="utf-8")
            self.assertIn(f"git worktree worker {wt.as_posix()} dirty", show())
            stray.unlink()
            (wt / ".agents/README.md").write_text("new rules\n", encoding="utf-8")
            self.assertIn(f"git worktree worker {wt.as_posix()} dirty", show())
            git(wt / ".agents", "commit", "-qam", "update rules")
            git(main / ".agents", "branch", "saved", "worker")
            lines = show()
            self.assertIn(f"git worktree worker {wt.as_posix()} unmerged", lines)
            self.assertIn(f"git member docs/.agent worker {(wt / 'docs/.agent').as_posix()} landed", lines)
            self.assertIn(f"git member .agents worker {(wt / '.agents').as_posix()} unmerged", lines)
            self.assertIn("git unlanded member .agents saved", lines)
            self.assertIn("git unlanded member .agents worker", lines)
            self.assertFalse(any(line.startswith("git member vendor ") for line in lines))
            git(main / ".agents", "merge", "--ff-only", "worker")
            lines = show()
            self.assertIn(f"git worktree worker {wt.as_posix()} removable", lines)
            self.assertFalse(any(line.startswith("git unlanded member ") for line in lines))


if __name__ == "__main__":
    unittest.main()
