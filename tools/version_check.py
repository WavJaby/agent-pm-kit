#!/usr/bin/env python
"""Fails when the plugin version breaks the release policy, or the changelog lacks its section.

Policy: the plugin version changes only at a release; the release commit is tagged vX.Y.Z when released. Commits between releases keep the version (their notes go under `## [Unreleased]`), so they pass; dev installs follow content keys (migration registry, rules_sha), not the version.
Base = --base REV, else the nearest tag reachable from HEAD; no tag or no plugin.json there -> pass. HEAD's version below the base's -> FAIL (the version only moves up). Equal -> pass (between releases). Above -> pass: tagged vX.Y.Z, or `release in preparation: vX.Y.Z not tagged` (a bump may wait for its release; the tag is never required on the commit that set the version, release.yml needs only plugin.json = tag at the tagged commit). CI checks out with fetch-depth 0 so the tags exist.
plugins/agent-pm-kit/CHANGELOG.md (the only changelog): plugin.json's version needs a section with the fixed subsections. --notes TAG prints that section (the release body) and fails when plugin.json says another version.
Every v0.1.* tag needs its section too, whatever branch it was tagged on: 0.1.x releases are cut on their own branch, and the update notice reads the installed file. Exempt: a tag HEAD is an ancestor of (HEAD is older on the same line).
Reads: git tags, git log, git diff and git show of plugins/agent-pm-kit and its .claude-plugin/plugin.json; the changelog
Default: read-only
"""
import argparse, json, os, re, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
PLUGIN = "plugins/agent-pm-kit"
MANIFEST = PLUGIN + "/.claude-plugin/plugin.json"
CHANGELOG = PLUGIN + "/CHANGELOG.md"  # the one changelog: the plugin hook reads it from the installed tree, README and the release body link it
PATCH_TAG = re.compile(r"v(0\.1\.\d+)")  # the 0.1.x lane, released beside main
SUBSECTIONS = ("### Added", "### Fixed", "### Action needed")  # every version section carries all three


def git(repo, *args, check=True):
    return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=check)


def nearest_tag(repo):
    r = git(repo, "describe", "--tags", "--abbrev=0", check=False)
    return r.stdout.strip() if r.returncode == 0 else None


def version_at(repo, rev):
    r = git(repo, "show", f"{rev}:{MANIFEST}", check=False)
    return json.loads(r.stdout).get("version") if r.returncode == 0 else None


def vtuple(v):
    return tuple(int(n) for n in re.findall(r"\d+", v))


def check(repo, base=None):
    """(ok, verdict line). base: a revision; default the nearest tag."""
    if base is None:
        base = nearest_tag(repo)
        if base is None:
            return True, "pass: no release tag yet, nothing released"
    old = version_at(repo, base)
    if old is None:
        return True, f"pass: {MANIFEST} absent at {base}"
    new = version_at(repo, "HEAD")
    if new is None:
        return False, f"FAIL: {MANIFEST} absent at HEAD"
    if vtuple(new) < vtuple(old):
        return False, f"FAIL: version {new} is below {old} of {base}: the version only moves up, at a release"
    if new == old:
        return True, f"pass: version {old} as at {base}: between releases, changes stay under [Unreleased]"
    if git(repo, "rev-parse", "-q", "--verify", f"refs/tags/v{new}", check=False).returncode == 0:
        return True, f"pass: version {new} above {old} of {base}, tagged v{new}"
    return True, f"pass: release in preparation: v{new} not tagged (version {new} above {old} of {base})"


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
    """(ok, verdict): plugin.json's version has a section with every SUBSECTIONS heading."""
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
    return True, f"pass: {CHANGELOG} has section {version}"


def forward_ported(repo):
    """(ok, verdict): the changelog has a section for every PATCH_TAG tag, except those HEAD is an ancestor of."""
    text = (read_bytes(repo, CHANGELOG) or b"").decode("utf-8")
    versions = [m[1] for tag in git(repo, "tag", "--list", "--sort=version:refname").stdout.splitlines() if (m := PATCH_TAG.fullmatch(tag))]
    missing = [v for v in versions if section(text, v) is None and git(repo, "merge-base", "--is-ancestor", "HEAD", f"refs/tags/v{v}", check=False).returncode]
    if missing:
        return False, f"FAIL: {CHANGELOG} lacks the section of released {', '.join('v' + v for v in missing)}: copy it from the tag"
    return True, f"pass: {CHANGELOG} has the section of every v0.1.* tag HEAD must carry"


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
        case("between releases, version same: passes", True, r)

        r = fresh("release-awaits-tag")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.0")
        commit(r, {**manifest("0.1.1"), PLUGIN + "/x.md": "b\n"}, "release commit")
        case("version above the tag, not tagged: passes (release in preparation)", True, r)

        r = fresh("release-tagged")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.0")
        commit(r, {**manifest("0.1.1"), PLUGIN + "/x.md": "b\n"}, "release commit", tag="v0.1.1")
        commit(r, {PLUGIN + "/x.md": "c\n"}, "content after the tag")
        case("release tagged, content after it: passes", True, r)

        r = fresh("release-untagged")
        commit(r, {**manifest("0.1.0"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.0")
        commit(r, {**manifest("0.1.1"), PLUGIN + "/x.md": "b\n"}, "bump")
        commit(r, {PLUGIN + "/x.md": "c\n"}, "content after the untagged bump")
        case("bump untagged, content after it: passes (the tag may sit on a later commit)", True, r)

        r = fresh("downgrade")
        commit(r, {**manifest("0.1.1"), PLUGIN + "/x.md": "a\n"}, "release", tag="v0.1.1")
        commit(r, {**manifest("0.1.0")}, "version back")
        case("version below the tag's: fails", False, r)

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
        ok_files = {**man, CHANGELOG: good}
        no_action = good.replace("### Action needed\nNone.\n", "")
        expect("changelog: section present: passes", True, *changelog(tree("cl-ok", ok_files)))
        expect("changelog: no section for the manifest version: fails", False, *changelog(tree("cl-other", {**man, CHANGELOG: good.replace("0.1.0", "0.0.9")})))
        expect("changelog: section lacks ### Action needed: fails", False, *changelog(tree("cl-no-action", {**man, CHANGELOG: no_action})))
        expect("changelog: no changelog file: fails", False, *changelog(tree("cl-none", man)))
        ok, body = notes(tree("notes-ok", ok_files), "v0.1.0")
        expect("notes: prints the section body of the tag's version", True, ok and body == "### Added\n- a\n\n### Fixed\nNone.\n\n### Action needed\nNone.\n", body)
        expect("notes: tag names another version than plugin.json: fails", False, *notes(tree("notes-tag", ok_files), "v0.1.1"))
        expect("notes: section missing: fails", False, *notes(tree("notes-none", {**man, CHANGELOG: "# Changelog\n"}), "v0.1.0"))

        def log(*versions):
            return {CHANGELOG: "# Changelog\n" + "".join(f"\n## [{v}] - 2026-12-01\n" for v in versions)}

        r = fresh("lanes")
        commit(r, {**manifest("0.1.0"), **log("0.1.0")}, "last common release", tag="v0.1.0")
        git(r, "branch", "main-lane")
        commit(r, {**manifest("0.1.1"), **log("0.1.1", "0.1.0")}, "patch on 0.1.x", tag="v0.1.1")
        git(r, "tag", "v0.1.1-dist")
        expect("lanes: the patch branch itself: passes", True, *forward_ported(r))
        git(r, "checkout", "-q", "main-lane")
        expect("lanes: HEAD older on the patch's own line: passes", True, *forward_ported(r))
        commit(r, {**manifest("0.2.0"), **log("0.2.0", "0.1.0")}, "0.2.0", tag="v0.2.0")
        ok, verdict = forward_ported(r)
        expect("lanes: the patch's section not copied to main: fails and names it", False, ok or "v0.1.1:" not in verdict, verdict)
        commit(r, log("0.2.0", "0.1.1", "0.1.0"), "forward-port the section")
        expect("lanes: section copied to main: passes", True, *forward_ported(r))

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
    results = [check(ROOT, a.base), changelog(ROOT), forward_ported(ROOT)]
    for _, verdict in results:
        print(verdict)
    return 0 if all(ok for ok, _ in results) else 1


if __name__ == "__main__":
    sys.exit(main())
