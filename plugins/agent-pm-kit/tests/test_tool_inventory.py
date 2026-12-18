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


def _tool(path, *, declared, purpose="Fixture inventory command."):
    doc = f'"""{purpose}\n'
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


class SkillInventory(unittest.TestCase):
    """`--skill` / `--check` on a temp `.agents/skills`."""

    def run_tool(self, root, *args):
        tool = root / "plugins" / "agent-pm-kit" / "skills" / "project-docs" / "tools" / "tool_inventory.py"
        return subprocess.run([sys.executable, os.fspath(tool), *args], cwd=root,
                              capture_output=True, text=True, encoding="utf-8", timeout=60)

    def test_skill_rewrites_listing_and_description_and_check_follows(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            root = Path(d)
            tools = root / "plugins" / "agent-pm-kit" / "skills" / "project-docs" / "tools"
            tools.mkdir(parents=True)
            for name in TOOL_FILES:
                shutil.copy2(TOOLS / name, tools / name)
            shared = root / "plugins" / "agent-pm-kit" / "skills" / "delegation-orchestrator" / "scripts"
            shared.mkdir(parents=True)
            shutil.copy2(PATHS, shared / "_paths.py")
            skill = root / ".agents" / "skills" / "demo"
            skill.mkdir(parents=True)
            _tool(skill / "ctx_extract.py", declared=True, purpose="Extracts rows.")
            _tool(skill / "ctx_fit.py", declared=True, purpose="Fits curves.")
            _tool(skill / "find_docs.py", declared=True, purpose="Ranks docs.")
            _git(root, "init", "-q")

            checked = self.run_tool(root, "--check")
            self.assertEqual(checked.returncode, 1, checked.stdout + checked.stderr)
            self.assertIn("tools but no SKILL.md", checked.stdout)

            self.run_tool(root, "--skill", ".agents/skills/demo").check_returncode()
            text = (skill / "SKILL.md").read_text(encoding="utf-8")
            self.assertIn('description: "ctx_*: Extracts rows / Fits curves. find_docs: Ranks docs."', text)
            self.assertIn("- `.agents/skills/demo/ctx_fit.py` -- Fits curves.\n", text)
            self.assertEqual(self.run_tool(root, "--check").returncode, 0, self.run_tool(root, "--check").stdout)

            _tool(skill / "find_docs.py", declared=True, purpose="Ranks documents.")
            self.assertIn("tool listing is stale", self.run_tool(root, "--check").stdout)
            self.run_tool(root, "--skill", ".agents/skills/demo").check_returncode()

            (skill / "SKILL.md").write_text(text + "\nRun `find_docs.py` or `scripts/ctx_fit.py`.\n", encoding="utf-8")
            out = self.run_tool(root, "--check").stdout
            self.assertIn("`find_docs.py` is not named by its root-relative path", out)
            self.assertIn("`ctx_fit.py` is not named by its root-relative path", out)

            (skill / "SKILL.md").write_text(text.replace(text.split("\n")[2], 'description: "ctx_extract.py, ctx_fit.py, find_docs.py"'), encoding="utf-8")
            self.assertIn("list of file names", self.run_tool(root, "--check").stdout)
            (skill / "SKILL.md").write_text(text.replace(text.split("\n")[2], "description:"), encoding="utf-8")
            self.assertIn("no frontmatter description", self.run_tool(root, "--check").stdout)

    def test_check_reads_agents_instruction_files_and_skips_generated_claude(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            root = Path(d)
            tools = root / "plugins" / "agent-pm-kit" / "skills" / "project-docs" / "tools"
            tools.mkdir(parents=True)
            for name in TOOL_FILES:
                shutil.copy2(TOOLS / name, tools / name)
            shared = root / "plugins" / "agent-pm-kit" / "skills" / "delegation-orchestrator" / "scripts"
            shared.mkdir(parents=True)
            shutil.copy2(PATHS, shared / "_paths.py")
            (root / ".agents" / "rules").mkdir(parents=True)
            (root / ".agents" / "AGENTS.md").write_text("## Script inventory\nSupports --ghost-agents.\n", encoding="utf-8")
            (root / ".agents" / "rules" / "r.md").write_text("## Script inventory\nSupports --ghost-rule.\n", encoding="utf-8")
            (root / ".claude").mkdir(parents=True)
            (root / ".claude" / "CLAUDE.md").write_text("## Script inventory\nSupports --ghost-generated.\n", encoding="utf-8")
            _git(root, "init", "-q")

            checked = self.run_tool(root, "--check")
            self.assertEqual(checked.returncode, 1, checked.stdout + checked.stderr)
            self.assertIn(".agents/AGENTS.md: `--ghost-agents`", checked.stdout)
            self.assertIn(".agents/rules/r.md: `--ghost-rule`", checked.stdout)
            self.assertNotIn("--ghost-generated", checked.stdout)

    def test_skill_without_project_root_uses_cwd(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            root = Path(d)
            skill = root / ".agents" / "skills" / "demo"
            skill.mkdir(parents=True)
            _tool(skill / "helper.py", declared=True, purpose="Demo helper.")
            tool = TOOLS / "tool_inventory.py"
            ran = subprocess.run([sys.executable, os.fspath(tool), "--skill", ".agents/skills/demo"], cwd=root, capture_output=True, text=True)
            self.assertEqual(ran.returncode, 0, ran.stderr)
            self.assertIn(".agents/skills/demo/helper.py", (skill / "SKILL.md").read_text(encoding="utf-8"))
            no_skill = subprocess.run([sys.executable, os.fspath(tool)], cwd=root, capture_output=True, text=True)
            self.assertNotEqual(no_skill.returncode, 0)


if __name__ == "__main__":
    unittest.main()
