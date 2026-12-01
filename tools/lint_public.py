#!/usr/bin/env python
"""Fails when a file git would publish holds personal content.

Scans tracked and untracked-not-ignored files. --history scans every blob of every commit reachable from REV (default HEAD): a value removed in a later commit is still published with the history a clone gets. Generic patterns only; personal words live in the untracked docs/.public-denylist (one regex per line, `#` comments, case-insensitive; --denylist FILE replaces the path), absent in a clone and in CI: the summary line says whether it was read.
Reads: git ls-files (working tree) or git rev-list/ls-tree/cat-file (--history); docs/.public-denylist
Default: read-only
"""
import argparse, os, re, shutil, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
DENYLIST = os.path.join(ROOT, "docs", ".public-denylist")
PATTERNS = {
    "home path": re.compile(r"(?i)(?:\b[a-z]:(?:[\\/]{1,4})users|(?<![\w.])/(?:home|Users))[\\/]{1,4}(?!public\b|runner)[a-z0-9_][\w.-]*"),
    "email": re.compile(r"(?i)\b[\w.+-]+@(?!example\.)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b"),
    "uuid": re.compile(r"(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"),
    "account hash": re.compile(r"(?<![\w-])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{12}(?![\w-])"),
    "token": re.compile(r"\b(?:sk-ant-|ghp_|github_pat_|xox[bp]-)[\w-]{10,}"),
}
# synthetic values of the tests, exact
ALLOWED = {"7bc0261905eb", "aaaa00000001", "aaaa00000006", "bbbb00000002", "cccc00000003", "dddd00000004", "eeee00000005", "0e69b4ff-1111-4222-8333-444455556666"}


def git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, check=True).stdout


def patterns(denylist):
    """(all patterns, whether the denylist file was read)."""
    pats = dict(PATTERNS)
    have = os.path.exists(denylist)
    if have:
        with open(denylist, encoding="utf-8") as f:
            for i, line in enumerate(f, 1):
                if line.strip() and not line.startswith("#"):
                    pats[f"denylist line {i}"] = re.compile(line.strip(), re.I)
    return pats, have


def scan(name, text, pats):
    """Yields (line no, kind, match) per hit; line 0 is the file name."""
    for no, line in enumerate([name] + text.splitlines()):
        for kind, pat in pats.items():
            for m in pat.finditer(line):
                if m.group() not in ALLOWED:
                    yield no, kind, m.group()


def worktree(pats):
    hits = n = 0
    for name in filter(None, git("ls-files", "-z", "--cached", "--others", "--exclude-standard").decode().split("\0")):
        path = os.path.join(ROOT, name)
        if not os.path.isfile(path):  # deleted, not yet staged
            continue
        n += 1
        with open(path, "rb") as f:
            text = f.read().decode("utf-8", "replace")
        for no, kind, match in scan(name, text, pats):
            hits += 1
            print(f"{name}:{no}: {kind}: {match}")
    return hits, n


def blobs(shas):
    """sha -> content, one `git cat-file --batch` for all of them."""
    out = subprocess.run(["git", "cat-file", "--batch"], cwd=ROOT, input="".join(s + "\n" for s in shas).encode(),
                         capture_output=True, check=True).stdout
    got, pos = {}, 0
    for sha in shas:
        end = out.index(b"\n", pos)  # header: <sha> blob <size>
        size = int(out[pos:end].split()[2])
        got[sha] = out[end + 1:end + 1 + size]
        pos = end + 2 + size
    return got


def history(rev, pats):
    """Every (path, blob) of every commit up to rev; each hit is reported once, at the oldest commit holding that blob at that path."""
    commits = git("rev-list", "--reverse", rev).decode().split()  # oldest first
    first = {}
    for c in commits:
        for ent in filter(None, git("ls-tree", "-r", "-z", c).decode("utf-8", "replace").split("\0")):
            meta, path = ent.split("\t", 1)
            _, kind, sha = meta.split()
            if kind == "blob":
                first.setdefault((path, sha), c)
    got = blobs(sorted({sha for _, sha in first}))
    hits = 0
    for (path, sha), c in first.items():
        for no, kind, match in scan(path, got[sha].decode("utf-8", "replace"), pats):
            hits += 1
            print(f"{c[:7]} {path}:{no}: {kind}: {match}")
    return hits, len(commits), len(got)


def selftest():
    """Throwaway repos: a value committed and later removed must still fail --history; a clean history passes."""
    value = "ab" + "@" + "corp-test.invalid"  # split: this file itself must not hold a match
    fails = []

    def check(name, ok, detail=""):
        print(("PASS " if ok else "FAIL ") + name + ("" if ok else f": {detail}"))
        if not ok:
            fails.append(name)

    def git_in(repo, *args):
        return subprocess.run(["git", "-c", "commit.gpgsign=false", "-c", "user.name=selftest",
                               "-c", "user.email=selftest@example.invalid", *args],
                              cwd=repo, capture_output=True, text=True, check=True).stdout.strip()

    def lint_in(repo, *args):
        return subprocess.run([sys.executable, os.path.join(repo, "tools", "lint_public.py"), *args],
                              cwd=repo, capture_output=True, text=True)

    def make(repo, texts):
        os.makedirs(os.path.join(repo, "tools"))
        shutil.copy(os.path.abspath(__file__), os.path.join(repo, "tools", "lint_public.py"))
        git_in(repo, "init", "-q")
        for msg, text in texts:
            with open(os.path.join(repo, "notes.txt"), "w", encoding="utf-8") as f:
                f.write(text)
            git_in(repo, "add", "-A")
            git_in(repo, "commit", "-q", "-m", msg)

    with tempfile.TemporaryDirectory() as tmp:
        dirty = os.path.join(tmp, "dirty")
        make(dirty, [("first", f"contact {value}\n"), ("second", "clean\n")])
        first = git_in(dirty, "rev-parse", "HEAD~1")
        r = lint_in(dirty, "--history")
        check("removed value found in history", r.returncode == 1 and f"{first[:7]} notes.txt:1: email:" in r.stdout, r.stdout + r.stderr)
        check("working tree of the same repo passes", lint_in(dirty).returncode == 0, lint_in(dirty).stdout)
        clean = os.path.join(tmp, "clean")
        make(clean, [("only", "nothing personal\n")])
        r = lint_in(clean, "--history")
        check("clean history passes", r.returncode == 0 and " 0 hits, 1 commits" in r.stdout, r.stdout + r.stderr)
    print(f"lint_public selftest: {len(fails)} FAIL")
    return 1 if fails else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--history", nargs="?", const="HEAD", metavar="REV", help="scan every commit reachable from REV (default HEAD) instead of the working tree")
    ap.add_argument("--denylist", default=DENYLIST, metavar="FILE", help="personal patterns (default docs/.public-denylist)")
    ap.add_argument("--selftest", action="store_true", help="check --history against throwaway repos")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    pats, have = patterns(a.denylist)
    read = f"denylist {'read' if have else 'absent'}"
    if a.history:
        hits, commits, nblobs = history(a.history, pats)
        print(f"lint_public --history {a.history}: {'FAIL' if hits else 'PASS'} {hits} hits, {commits} commits, {nblobs} blobs, {read}")
        return 1 if hits or not commits else 0
    hits, n = worktree(pats)
    print(f"lint_public: {'FAIL' if hits else 'PASS'} {hits} hits, {n} files, {read}")
    return 1 if hits or not n else 0


if __name__ == "__main__":
    sys.exit(main())
