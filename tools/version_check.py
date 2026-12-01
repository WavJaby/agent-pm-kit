#!/usr/bin/env python
"""Fails when the plugin changed without a version bump, or CHANGELOG.md lacks its section.

Base = --base REV, else the nearest tag reachable from HEAD. The range base..HEAD is judged, whichever push or PR brought it in. No tag -> pass: nothing is released, so no installed copy can miss the change. A commit base (the parent) is not used: the manifest stayed 0.1.0 across every plugin commit, so it would demand a bump on each one. A base without plugin.json -> pass. CI checks out with fetch-depth 0 so the tags exist.
CHANGELOG.md: plugin.json's version needs a section with the fixed subsections; plugins/agent-pm-kit/CHANGELOG.md must be its byte-identical copy (an installed plugin holds only its own tree, so the hook reads the copy). --notes TAG prints that section (the release body) and fails when plugin.json says another version.
Reads: git tags, git diff and git show of plugins/agent-pm-kit and its .claude-plugin/plugin.json; CHANGELOG.md and its plugin copy
Default: read-only
"""
import argparse, json, os, re, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
PLUGIN = "plugins/agent-pm-kit"
MANIFEST = PLUGIN + "/.claude-plugin/plugin.json"
CHANGELOG = "CHANGELOG.md"  # authored at the repo root
PLUGIN_CHANGELOG = PLUGIN + "/CHANGELOG.md"  # exact copy: the hook reads it from the installed plugin, which holds only its own tree
SUBSECTIONS = ("### Added", "### Fixed", "### Action needed")  # every version section carries all three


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


def read_bytes(repo, rel):
    """File bytes, or None when absent."""
    try:
        with open(os.path.join(repo, rel), "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None


def manifest_version(repo):
    return json.loads(read_bytes(repo, MANIFEST)).get("version")


def section(text, version):
    """Lines under `## [version]` up to the next `## ` heading, heading excluded; None when absent."""
    head = re.compile(r"## \[" + re.escape(version) + r"\](\s|$)")
    body = None
    for line in text.splitlines():
        if body is None:
            if head.match(line):
                body = []
        elif line.startswith("## "):
            break
        else:
            body.append(line)
    return body


def changelog(repo):
    """(ok, verdict): plugin.json's version has a section with every SUBSECTIONS heading; the plugin's copy is byte-identical."""
    version = manifest_version(repo)
    text = read_bytes(repo, CHANGELOG)
    if text is None:
        return False, f"FAIL: {CHANGELOG} is missing"
    body = section(text.decode("utf-8"), version)
    if body is None:
        return False, f"FAIL: {CHANGELOG} has no `## [{version}]` section"
    missing = [h for h in SUBSECTIONS if h not in body]
    if missing:
        return False, f"FAIL: `## [{version}]` in {CHANGELOG} lacks {', '.join(missing)}"
    if read_bytes(repo, PLUGIN_CHANGELOG) != text:
        return False, f"FAIL: {PLUGIN_CHANGELOG} is not a copy of {CHANGELOG}: cp {CHANGELOG} {PLUGIN_CHANGELOG}"
    return True, f"pass: {CHANGELOG} has section {version}; {PLUGIN_CHANGELOG} is an exact copy"


def notes(repo, tag):
    """(ok, text): the CHANGELOG section of the tag's version (the release body); fails unless plugin.json says that version."""
    version = tag[1:] if tag.startswith("v") else tag
    manifest = manifest_version(repo)
    if manifest != version:
        return False, f"FAIL: tag {tag} but {MANIFEST} says {manifest}"
    text = read_bytes(repo, CHANGELOG)
    body = None if text is None else section(text.decode("utf-8"), version)
    if body is None:
        return False, f"FAIL: {CHANGELOG} has no `## [{version}]` section: the release for {tag} needs it"
    return True, "\n".join(body).strip() + "\n"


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

        def tree(name, files):
            d = os.path.join(tmp, name)
            for rel, text in files.items():
                path = os.path.join(d, rel)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8", newline="\n") as f:
                    f.write(text)
            return d

        def expect(name, want, ok, verdict):
            print(("PASS " if ok == want else "FAIL ") + name + ": " + verdict)
            if ok != want:
                fails.append(name)

        good = "# Changelog\n\n## [0.1.0] - 2026-12-01\n\n### Added\n- a\n\n### Fixed\nNone.\n\n### Action needed\nNone.\n"
        man = {MANIFEST: json.dumps({"name": "agent-pm-kit", "version": "0.1.0"}) + "\n"}
        ok_files = {**man, CHANGELOG: good, PLUGIN_CHANGELOG: good}
        no_action = good.replace("### Action needed\nNone.\n", "")
        expect("changelog: section and plugin copy present: passes", True, *changelog(tree("cl-ok", ok_files)))
        expect("changelog: no section for the manifest version: fails", False, *changelog(tree("cl-other", {**man, CHANGELOG: good.replace("0.1.0", "0.0.9"), PLUGIN_CHANGELOG: good.replace("0.1.0", "0.0.9")})))
        expect("changelog: section lacks ### Action needed: fails", False, *changelog(tree("cl-no-action", {**man, CHANGELOG: no_action, PLUGIN_CHANGELOG: no_action})))
        expect("changelog: plugin copy differs: fails", False, *changelog(tree("cl-copy", {**man, CHANGELOG: good, PLUGIN_CHANGELOG: good + "x\n"})))
        expect("changelog: no plugin copy: fails", False, *changelog(tree("cl-no-copy", {**man, CHANGELOG: good})))
        expect("changelog: no CHANGELOG.md: fails", False, *changelog(tree("cl-none", man)))
        ok, body = notes(tree("notes-ok", ok_files), "v0.1.0")
        expect("notes: prints the section body of the tag's version", True, ok and body == "### Added\n- a\n\n### Fixed\nNone.\n\n### Action needed\nNone.\n", body)
        expect("notes: tag names another version than plugin.json: fails", False, *notes(tree("notes-tag", ok_files), "v0.1.1"))
        expect("notes: section missing: fails", False, *notes(tree("notes-none", {**man, CHANGELOG: "# Changelog\n"}), "v0.1.0"))

    print(f"version_check selftest: {len(fails)} FAIL")
    return 1 if fails else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--base", help="revision to compare with (default: nearest tag reachable from HEAD)")
    ap.add_argument("--notes", metavar="TAG", help="print the CHANGELOG section of TAG's version (release body); fails when it is missing or plugin.json says another version")
    ap.add_argument("--selftest", action="store_true", help="check the rules on throwaway repos")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if a.notes:
        ok, out = notes(ROOT, a.notes)
        if ok:
            sys.stdout.write(out)
        else:
            print(out, file=sys.stderr)
        return 0 if ok else 1
    results = [check(ROOT, a.base), changelog(ROOT)]
    for _, verdict in results:
        print(verdict)
    return 0 if all(ok for ok, _ in results) else 1


if __name__ == "__main__":
    sys.exit(main())
