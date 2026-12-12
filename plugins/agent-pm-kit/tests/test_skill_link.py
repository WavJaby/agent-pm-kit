"""Skill scripts run through a link to their skill dir (Codex: ~/.agents/skills/<skill> -> repo).

route.py finds plugin tools/ from its own path: with abspath(__file__) the link path leaks into '..' and the import fails.
Default: read-only (temp dirs and temp HOME only)
"""
import os
import subprocess
import sys
import tempfile
import unittest

TESTS = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.realpath(os.path.join(TESTS, "..", "skills", "delegation-orchestrator"))
ROUTE = os.path.join("scripts", "route.py")


def link_dir(target, link):
    """Dir symlink; a Windows junction where symlink creation is refused (no developer mode)."""
    try:
        os.symlink(target, link, target_is_directory=True)
    except OSError:
        if os.name != "nt":
            raise
        r = subprocess.run(["cmd", "/c", "mklink", "/J", link, target], capture_output=True, text=True)
        if r.returncode != 0:
            raise OSError(f"mklink /J failed: {r.stdout}{r.stderr}")


def unlink_dir(link):
    """Removes the link only: rmdir on a Windows junction or dir symlink, unlink on POSIX; never recurses into the target."""
    if os.name == "nt":
        os.rmdir(link)
    else:
        os.unlink(link)


class SkillLinkTest(unittest.TestCase):
    def test_route_help_through_dir_link(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = os.path.join(tmp, "home")
            os.mkdir(home)
            link = os.path.join(tmp, "skills", "delegation-orchestrator")
            os.makedirs(os.path.dirname(link))
            link_dir(SKILL, link)
            try:
                self.assertTrue(os.path.isfile(os.path.join(link, ROUTE)))
                env = {**os.environ, "HOME": home, "USERPROFILE": home}
                r = subprocess.run([sys.executable, os.path.join(link, ROUTE), "--help"], env=env, cwd=tmp, capture_output=True, text=True, timeout=60)
                self.assertEqual(r.returncode, 0, r.stderr[-800:])
            finally:
                unlink_dir(link)


if __name__ == "__main__":
    unittest.main()
