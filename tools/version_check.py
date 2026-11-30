#!/usr/bin/env python
"""Fails when plugins/agent-pm-kit changed since the last tag without a version bump.

Base = --base REV, else the nearest tag reachable from HEAD. The range base..HEAD is judged, whichever push or PR brought it in. No tag -> pass: nothing is released, so no installed copy can miss the change. A commit base (the parent) is not used: the manifest stayed 0.1.0 across every plugin commit, so it would demand a bump on each one. A base without plugin.json -> pass. CI checks out with fetch-depth 0 so the tags exist.
Reads: git tags, git diff and git show of plugins/agent-pm-kit and its .claude-plugin/plugin.json
Default: read-only
"""
import argparse, json, os, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
PLUGIN = "plugins/agent-pm-kit"
MANIFEST = PLUGIN + "/.claude-plugin/plugin.json"


def git(repo, *args, check=True):
    return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=check)


def nearest_tag(repo):
    r = git(repo, "describe", "--tags", "--abbrev=0", check=False)
    return r.stdout.strip() if r.returncode == 0 else None


def version_at(repo, rev):
    r = git(repo, "show", f"{rev}:{MANIFEST}", check=False)
    return json.loads(r.stdout).get("version") if r.returncode == 0 else None


def check(repo, base=None):
    """(ok, verdict line). base: a revision; default the nearest tag."""
    if base is None:
        base = nearest_tag(repo)
        if base is None:
            return True, "pass: no release tag yet, nothing installed to update"
    old = version_at(repo, base)
    if old is None:
        return True, f"pass: {MANIFEST} absent at {base}"
    changed = git(repo, "diff", "--name-only", base, "HEAD", "--", PLUGIN).stdout.split()
    if not changed:
        return True, f"pass: nothing under {PLUGIN} changed since {base}"
    new = version_at(repo, "HEAD")
    if new != old:
        return True, f"pass: {len(changed)} file(s) changed since {base}, version {old} -> {new}"
    return False, f"FAIL: {len(changed)} file(s) under {PLUGIN} changed since {base}, {MANIFEST} still says {old}: bump the version"


def selftest():
    """Throwaway repos, each case one history shape; the base is the tag, not the parent commit."""
    fails = []

    def case(name, want, repo, base=None):
        ok, verdict = check(repo, base)
        print(("PASS " if ok == want else "FAIL ") + name + ": " + verdict)
        if ok != want:
            fails.append(name)

    def commit(repo, files, msg, tag=None):
        for rel, text in files.items():
            path = os.path.join(repo, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        git(repo, "add", "-A")
        git(repo, "-c", "commit.gpgsign=false", "-c", "user.name=selftest", "-c", "user.email=selftest@example.invalid",
            "commit", "-q", "-m", msg)
        if tag:
            git(repo, "tag", tag)

    def manifest(version):
        return {MANIFEST: json.dumps({"name": "agent-pm-kit", "version": version}) + "\n"}

    with tempfile.TemporaryDirectory() as tmp:
        def fresh(name):
            d = os.path.join(tmp, name)
            os.makedirs(d)
            git(d, "init", "-q")
            return d

        r = fresh("no-tag")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "first")
        commit(r, {PLUGIN + "/x.md": "b\n"}, "content, no tag")
        case("no tag: passes", True, r)

        r = fresh("no-bump")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.0")
        commit(r, {PLUGIN + "/x.md": "b\n"}, "content, same version")
        case("changed since tag, version same: fails", False, r)

        r = fresh("bumped")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.0")
        commit(r, {**manifest("0.1.1"), PLUGIN + "/x.md": "b\n"}, "content + bump")
        case("changed since tag, version bumped: passes", True, r)

        r = fresh("outside")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.0")
        commit(r, {"README.md": "outside the plugin\n"}, "repo root only")
        case("nothing under the plugin changed: passes", True, r)

        r = fresh("tag-not-parent")  # parent C2 changed content with a bump; the tag still judges C3 against 0.1.0
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.0")
        commit(r, {**manifest("0.1.1"), PLUGIN + "/x.md": "b\n"}, "bump")
        commit(r, {PLUGIN + "/x.md": "c\n"}, "content after the bump")
        case("base is the tag, not the parent: passes", True, r)

        r = fresh("no-manifest-at-tag")
        commit(r, {PLUGIN + "/x.md": "a\n"}, "before the manifest", tag="v0.1.0")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "b\n"}, "manifest added")
        case("tag without plugin.json: passes", True, r)

    print(f"version_check selftest: {len(fails)} FAIL")
    return 1 if fails else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--base", help="revision to compare with (default: nearest tag reachable from HEAD)")
    ap.add_argument("--selftest", action="store_true", help="check the rule on throwaway repos")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    ok, verdict = check(ROOT, a.base)
    print(verdict)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
