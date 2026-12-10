"""Check project tool inventory in a linked worktree.

Default: read-only
"""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "skills" / "project-docs" / "tools"
TOOL_FILES = ("tool_inventory.py", "_project.py", "_lang.py")
PATHS = ROOT / "skills" / "delegation-orchestrator" / "scripts" / "_paths.py"


def _git(cwd, *args):
    env = os.environ.copy()
    env.update(GIT_AUTHOR_NAME="test", GIT_AUTHOR_EMAIL="test@example.invalid",
               GIT_COMMITTER_NAME="test", GIT_COMMITTER_EMAIL="test@example.invalid")
    return subprocess.run(["git", "-C", os.fspath(cwd), *args], check=True, capture_output=True, text=True, env=env)


def _tool(path, *, declared):
    doc = '"""Fixture inventory command.\n'
    if declared:
        doc += "Default: read-only\n"
    doc += '"""\n'
    path.write_text("#!/usr/bin/env python\n" + doc +
                    "import argparse\n"
                    "if __name__ == '__main__':\n"
                    "    parser = argparse.ArgumentParser()\n"
                    "    parser.add_argument('--value')\n"
                    "    parser.parse_args()\n", encoding="utf-8")


class LinkedWorktreeInventory(unittest.TestCase):
    def test_gate_reads_the_active_checkout(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            main = Path(d) / "main"
            main.mkdir()
            tools = main / "plugins" / "agent-pm-kit" / "skills" / "project-docs" / "tools"
            tools.mkdir(parents=True)
            for name in TOOL_FILES:
                shutil.copy2(TOOLS / name, tools / name)
            shared = main / "plugins" / "agent-pm-kit" / "skills" / "delegation-orchestrator" / "scripts"
            shared.mkdir(parents=True)
            shutil.copy2(PATHS, shared / "_paths.py")
            (main / "AGENTS.md").write_text("## Script inventory\nTool inventory supports `--json`.\n", encoding="utf-8")
            _tool(tools / "main_only.py", declared=False)
            _git(main, "init", "-q")
            _git(main, "add", ".")
            _git(main, "commit", "-qm", "fixture")

            worktree = Path(d) / "worktree"
            _git(main, "worktree", "add", "-q", "-b", "inventory-worktree", os.fspath(worktree))
            worktree_tools = worktree / "plugins" / "agent-pm-kit" / "skills" / "project-docs" / "tools"
            (worktree_tools / "main_only.py").unlink()
            _tool(worktree_tools / "worktree_only.py", declared=True)
            (worktree / "AGENTS.md").write_text("## Script inventory\nTool inventory supports --missing.\n", encoding="utf-8")
            _git(worktree, "add", "-A")

            result = subprocess.run([sys.executable, os.fspath(worktree_tools / "tool_inventory.py"), "--check"],
                                    cwd=worktree, capture_output=True, text=True, encoding="utf-8", timeout=60)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("tools; 0 need a declaration", result.stdout)


if __name__ == "__main__":
    unittest.main()
