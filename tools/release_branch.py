#!/usr/bin/env python
"""Publish the tested plugin tree and verify the release branch stays reproducible.

Snapshot .build/plugin before running its tests. Publish checks that snapshot against the current output, commits the matching tree and pushes it. A tag above every published version goes on top of origin's release branch, branch and distribution tag pushed atomically. A lower tag (a patch of an older version line) gets only its distribution tag, on top of the newest distribution below it.
Is-latest says whether a published tag is the highest one, for GitHub's "latest" mark.
Drift-tag selects the latest source tag using the fetched refs. After rebuilding it, check-drift compares that tree with the fetched release branch; run it from the rebuilt worktree.

Reads: .build/plugin, local source tags and origin's release branch and distribution tags
Default: read-only
"""

import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory


ARTIFACT = Path(".build/plugin")
PLUGIN_PREFIX = "plugins/agent-pm-kit/"
RELEASE_REF = "refs/heads/release"
TRACKING_REF = "refs/remotes/origin/release"
SOURCE_TAG = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+")
DIST_REF = re.compile(rf"refs/tags/({SOURCE_TAG.pattern})-dist")


class ReleaseError(Exception):
    pass


def git(repo, *args, index=None, check=True):
    env = None if index is None else {**os.environ, "GIT_INDEX_FILE": str(index)}
    result = subprocess.run(["git", *args], cwd=repo, env=env, capture_output=True, text=True, encoding="utf-8")
    if check and result.returncode:
        raise ReleaseError(result.stderr.strip() or f"git {args[0]} exited {result.returncode}")
    return result


def git_output(repo, *args, index=None):
    return git(repo, *args, index=index).stdout.strip()


def snapshot(repo):
    """Stage the built output under its install path using a temporary index."""
    output = repo / ARTIFACT
    if not output.is_dir():
        raise ReleaseError(f"missing built plugin directory {output}")
    git_dir = git_output(repo, "rev-parse", "--absolute-git-dir")
    with TemporaryDirectory() as tmp:
        index = Path(tmp) / "index"
        git(output, "-c", "core.autocrlf=false", f"--git-dir={git_dir}", f"--work-tree={output}",
            "add", "--force", "--all", "--", ".", index=index)
        tree = git_output(repo, "write-tree", index=index)
        git(repo, "read-tree", "--empty", index=index)
        git(repo, "read-tree", f"--prefix={PLUGIN_PREFIX}", tree, index=index)
        return git_output(repo, "write-tree", index=index)


def version(tag):
    if not SOURCE_TAG.fullmatch(tag):
        raise ReleaseError(f"expected a source version tag vX.Y.Z, got {tag!r}")
    return tuple(int(part) for part in tag[1:].split("."))


def published(repo):
    """(origin's release tip or None, {version: distribution commit})."""
    refs = {ref: oid for oid, ref in (
        line.split() for line in git_output(repo, "ls-remote", "--refs", "origin", RELEASE_REF, "refs/tags/v*-dist").splitlines()
    )}
    return refs.get(RELEASE_REF), {version(match[1]): oid for ref, oid in refs.items() if (match := DIST_REF.fullmatch(ref))}


def is_latest(repo, tag):
    current = version(tag)
    _, dists = published(repo)
    if current not in dists:
        raise ReleaseError(f"{tag}-dist is not published")
    return current == max(dists)


def publish(repo, tag, tested_tree):
    current = version(tag)
    source = git_output(repo, "rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}")
    if source != git_output(repo, "rev-parse", "HEAD"):
        raise ReleaseError(f"check out the source tag {tag} before publishing")
    tree = snapshot(repo)
    if tree != tested_tree:
        raise ReleaseError(f"built tree changed since testing: expected {tested_tree}, got {tree}")

    dist_ref = f"refs/tags/{tag}-dist"
    release, dists = published(repo)
    existing = dists.get(current)
    newest = all(current >= other for other in dists)
    below = [other for other in dists if other < current]
    if newest:
        parent = release
    else:
        parent = dists[max(below)] if below else None
    needed = {oid for oid in (parent, existing) if oid}
    if needed:
        git(repo, "fetch", "--no-tags", "origin", *needed)
    if existing:
        if git_output(repo, "rev-parse", f"{existing}^{{tree}}") != tree:
            raise ReleaseError(f"{tag}-dist already names a different tree")
        if newest and (not parent or git(repo, "merge-base", "--is-ancestor", existing, parent, check=False).returncode):
            raise ReleaseError(f"{tag}-dist is outside release branch history")
        print(f"release: {tag}-dist already published at {existing}")
        return

    parents = ["-p", parent] if parent else []
    commit = git_output(repo, "commit-tree", tree, *parents, "-m", f"release {tag} from {source}")
    targets = [RELEASE_REF, dist_ref] if newest else [dist_ref]
    git(repo, "push", "--atomic", "origin", *(f"{commit}:{ref}" for ref in targets))
    print(f"release: published {tag}-dist at {commit}" + ("" if newest else ", release branch unchanged: a higher version is published"))


def drift_tag(repo):
    branch = git(repo, "show-ref", "--verify", "--quiet", TRACKING_REF, check=False)
    if branch.returncode == 1:
        print("release drift: no release branch yet", file=sys.stderr)
        return None
    if branch.returncode:
        raise ReleaseError(branch.stderr.strip())
    tags = git_output(repo, "tag", "--list", "--sort=-version:refname").splitlines()
    tag = next((tag for tag in tags if SOURCE_TAG.fullmatch(tag)), None)
    if not tag:
        raise ReleaseError("release branch exists but no vX.Y.Z source tag was fetched")
    return tag


def check_drift(repo):
    tree = snapshot(repo)
    diff = git(repo, "diff", "--exit-code", "--name-status", f"{TRACKING_REF}^{{tree}}", tree, check=False)
    if diff.returncode:
        if diff.returncode == 1:
            raise ReleaseError(f"rebuilt release differs from origin/release:\n{diff.stdout.rstrip()}")
        raise ReleaseError(diff.stderr.strip())
    print("release drift: rebuilt tree matches origin/release")


def selftest():
    """Exercise the publishing and drift paths using a local bare origin."""
    with TemporaryDirectory() as tmp:
        repo = Path(tmp) / "source"
        origin = Path(tmp) / "origin.git"
        repo.mkdir()
        git(repo, "init", "--quiet", "--bare", str(origin))
        git(repo, "init", "--quiet", "-b", "main")
        git(repo, "remote", "add", "origin", str(origin))
        git(repo, "config", "user.name", "Release selftest")
        git(repo, "config", "user.email", "release@example.invalid")
        assert drift_tag(repo) is None

        output = repo / ARTIFACT
        output.mkdir(parents=True)
        asset = output / "bundle.mjs"
        first_tag, second_tag = "v1.0.9", "v1.0.10"
        git(repo, "commit", "--quiet", "--allow-empty", "-m", "first source")
        git(repo, "tag", "-a", first_tag, "-m", first_tag)
        asset.write_bytes(b"first\n")
        first_tree = snapshot(repo)
        publish(repo, first_tag, first_tree)
        first = git_output(origin, "rev-parse", RELEASE_REF)
        assert git_output(origin, "rev-list", "--parents", "-n", "1", first) == first
        assert git_output(origin, "rev-parse", f"refs/tags/{first_tag}-dist") == first
        assert git_output(origin, "show", f"{first}:{PLUGIN_PREFIX}bundle.mjs") == "first"
        assert git_output(origin, "show", "-s", "--format=%s", first) == f"release {first_tag} from {git_output(repo, 'rev-parse', 'HEAD')}"

        git(repo, "commit", "--quiet", "--allow-empty", "-m", "second source")
        git(repo, "tag", second_tag)
        asset.write_bytes(b"second\n")
        second_tree = snapshot(repo)
        asset.write_bytes(b"changed after testing\n")
        try:
            publish(repo, second_tag, second_tree)
        except ReleaseError as error:
            assert "built tree changed since testing" in str(error), error
        else:
            raise AssertionError("changed artifact published")
        assert git_output(origin, "rev-parse", RELEASE_REF) == first
        assert git(origin, "show-ref", "--verify", "--quiet", f"refs/tags/{second_tag}-dist", check=False).returncode == 1

        asset.write_bytes(b"second\n")
        publish(repo, second_tag, second_tree)
        second = git_output(origin, "rev-parse", RELEASE_REF)
        assert git_output(origin, "rev-list", "--parents", "-n", "1", second) == f"{second} {first}"
        assert git_output(origin, "rev-parse", f"refs/tags/{second_tag}-dist") == second
        publish(repo, second_tag, second_tree)
        assert git_output(origin, "rev-parse", RELEASE_REF) == second

        git(repo, "fetch", "origin")
        assert drift_tag(repo) == second_tag
        check_drift(repo)
        asset.write_bytes(b"drift\n")
        try:
            check_drift(repo)
        except ReleaseError as error:
            assert f"{PLUGIN_PREFIX}bundle.mjs" in str(error), error
        else:
            raise AssertionError("drift passed")

        git(repo, "checkout", "--quiet", "--detach", first_tag)
        asset.write_bytes(b"first\n")
        publish(repo, first_tag, first_tree)
        assert git_output(origin, "rev-parse", RELEASE_REF) == second
        assert git_output(origin, "rev-parse", f"refs/tags/{first_tag}-dist") == first

        # two lanes: v1.1.0 is out, then the 1.0 line gets a patch
        def tip(ref):
            return git_output(origin, "rev-parse", ref)

        def release(tag, base):
            git(repo, "checkout", "--quiet", "--detach", base)
            git(repo, "commit", "--quiet", "--allow-empty", "-m", f"source of {tag}")
            git(repo, "tag", tag)
            asset.write_bytes(tag.encode())
            publish(repo, tag, snapshot(repo))
            return tip(f"refs/tags/{tag}-dist")

        minor = release("v1.1.0", second_tag)
        assert tip(RELEASE_REF) == minor
        patch = release("v1.0.11", second_tag)
        assert tip(RELEASE_REF) == minor, "a lower tag moved the release branch"
        assert git_output(origin, "rev-list", "--parents", "-n", "1", patch) == f"{patch} {second}"
        publish(repo, "v1.0.11", snapshot(repo))
        assert (tip(RELEASE_REF), tip("refs/tags/v1.0.11-dist")) == (minor, patch)
        assert (is_latest(repo, "v1.1.0"), is_latest(repo, "v1.0.11")) == (True, False)
        root = release("v1.0.1", second_tag)
        assert git_output(origin, "rev-list", "--parents", "-n", "1", root) == root
        newest = release("v1.1.1", "v1.1.0")
        assert tip(RELEASE_REF) == newest
        assert git_output(origin, "rev-list", "--parents", "-n", "1", newest) == f"{newest} {minor}"
        assert (is_latest(repo, "v1.1.1"), is_latest(repo, "v1.1.0")) == (True, False)
        try:
            is_latest(repo, "v1.1.2")
        except ReleaseError as error:
            assert "not published" in str(error), error
        else:
            raise AssertionError("unpublished tag got a latest answer")

        # drift: the tag is built in its own worktree, the checkout stays on another commit with another build
        git(repo, "fetch", "origin")
        assert drift_tag(repo) == "v1.1.1"
        git(repo, "checkout", "--quiet", "main")
        asset.write_bytes(b"build of main\n")
        source = Path(tmp) / "tag-source"
        git(repo, "worktree", "add", "--quiet", "--detach", str(source), "refs/tags/v1.1.1")
        (source / ARTIFACT).mkdir(parents=True)
        (source / ARTIFACT / "bundle.mjs").write_bytes(b"v1.1.1")
        check_drift(source)

        git(repo, "checkout", "--quiet", "--detach", "v1.1.1")
        asset.write_bytes(b"v1.1.1")
        git(origin, "update-ref", RELEASE_REF, minor)
        try:
            publish(repo, "v1.1.1", snapshot(repo))
        except ReleaseError as error:
            assert "outside release branch history" in str(error), error
        else:
            raise AssertionError("newest distribution outside the release branch accepted")
    print("release branch selftest: ok")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("snapshot", help="print the built plugin's Git tree ID before running its tests")
    push = commands.add_parser("publish", help="push the tested tree to origin as a distribution release")
    push.add_argument("tag", help="source tag for the checked-out commit")
    push.add_argument("tested_tree", help="tree ID recorded before the tests ran")
    latest = commands.add_parser("is-latest", help="print true when no published version is above TAG, else false; fails when TAG has no distribution")
    latest.add_argument("tag", help="published source tag")
    commands.add_parser("drift-tag", help="print the latest source tag, or nothing if origin has no release branch")
    commands.add_parser("check-drift", help="compare the rebuilt tree with the fetched origin/release")
    commands.add_parser("selftest", help="run the publishing and drift checks against a temporary bare repository")
    args = parser.parse_args()
    repo = Path.cwd()
    try:
        match args.command:
            case "snapshot":
                print(snapshot(repo))
            case "publish":
                publish(repo, args.tag, args.tested_tree)
            case "is-latest":
                print(str(is_latest(repo, args.tag)).lower())
            case "drift-tag":
                tag = drift_tag(repo)
                if tag:
                    print(tag)
            case "check-drift":
                check_drift(repo)
            case "selftest":
                selftest()
    except ReleaseError as error:
        print(f"release: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
