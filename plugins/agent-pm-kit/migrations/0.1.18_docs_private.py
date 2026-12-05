# SPDX-License-Identifier: MIT
"""docs/ (wholly gitignored) -> docs/.agent/ (private corpus, own local git repo); the product .gitignore then ignores only /docs/.agent/.

Order is the safety: (1) refuse before anything changes, (2) move every first-level entry through one docs_move.move (links rewritten), (3) only then rewrite the
.gitignore line -- the other way round a `git add -A` between the two steps would stage the whole corpus, (4) verify nothing under docs/ is visible to git, else
restore the line and the files and raise, (5) git init docs/.agent + its .gitignore + baseline commit, no remote.
"""
import os, subprocess, sys
from pathlib import Path

VERSION = "0.1.18"
SCOPE = "project"
SUMMARY = "Move the private docs corpus docs/* into docs/.agent/ (its own local git repo, no remote) and narrow the .gitignore line docs/ to /docs/.agent/."
WHILE_PENDING = "docs hooks and tools see an empty corpus (no drift, notes, handoff re-injection or docs snapshots) until it runs."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
OLD_MARKERS = ("HANDOFF.md", "hidden-note", ".project-docs")  # old-layout corpus at docs/ top level
IGNORE_FORMS = ("docs/", "/docs", "docs", "/docs/")
NEW_IGNORE = "/docs/.agent/"
# Machine data and derived state the hooks/tools rewrite: never snapshot. `*` covers the hook prefix (.codex-drift-state). The ledger (.ledger.jsonl) is tracked, not listed: its rows are the only home of manager requests.
PRIVATE_IGNORE = (".*drift-state", ".index.json", "hidden-note/.notes-index.json", ".*notes-stop-state", ".ledger.lock")


def _mover():
    if str(TOOLS) not in sys.path:
        sys.path.insert(0, str(TOOLS))
    import docs_move
    return docs_move.move


def _git(root, *args, check=False):
    r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, encoding="utf-8")
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r


def pending(root):
    docs = Path(root) / "docs"
    return any((docs / m).exists() for m in OLD_MARKERS) and not (docs / ".agent").exists()


def _entries(root):
    return sorted(p.name for p in (Path(root) / "docs").iterdir())


def _ignore_line(root):
    """-> (lines, index of the docs ignore line); None index = no known form."""
    f = Path(root) / ".gitignore"
    lines = f.read_text(encoding="utf-8").split("\n") if f.exists() else []
    return lines, next((i for i, l in enumerate(lines) if l.strip() in IGNORE_FORMS), None)


def _refusal(root):
    """First reason not to touch this project, or None."""
    docs = Path(root) / "docs"
    if (docs / ".agent").exists():
        return "docs/.agent already exists"
    if _git(root, "rev-parse", "--is-inside-work-tree").stdout.strip() != "true":
        return f"{root} is not a git work tree"
    tracked = _git(root, "ls-files", "--", "docs").stdout.split()
    if tracked:
        return f"tracked under docs/: {', '.join(tracked[:5])} -- docs/ was expected wholly gitignored"
    for d, dirs, files in os.walk(docs):
        if ".git" in dirs or ".git" in files:
            return f"{Path(d).relative_to(root).as_posix()} holds its own .git (a foreign checkout); move it out of docs/ first"
    if _ignore_line(root)[1] is None:
        return f".gitignore has no line in {IGNORE_FORMS}: unknown form, edit it by hand"
    return None


def plan(root):
    why = _refusal(root)
    if why:
        return [f"refuse: {why}"]
    lines = [f"move docs/{e} -> docs/.agent/{e}" for e in _entries(root)]
    old = _ignore_line(root)
    lines.append(f".gitignore line {old[1] + 1}: {old[0][old[1]].strip()} -> {NEW_IGNORE}")
    lines.append(f"git init docs/.agent; .gitignore: {', '.join(PRIVATE_IGNORE)}; baseline commit; no remote")
    return lines


def _verify(root, first):
    st = _git(root, "status", "--porcelain", "--untracked-files=all", "--", "docs").stdout.strip()
    if st:
        return f"visible to git after the rewrite: {st.splitlines()[:5]}"
    if _git(root, "check-ignore", "-q", f"docs/.agent/{first}").returncode:
        return f"docs/.agent/{first} is not ignored"
    return None


def apply(root):
    root = Path(root).resolve()
    why = _refusal(root)  # (1)
    if why:
        raise RuntimeError(f"refused, nothing moved: {why}")
    move, quiet = _mover(), (lambda *_: None)
    entries = _entries(root)
    moved = False
    try:
        # (2) one move of every entry together: links between entries stay as written, only links into the tree from outside and out of it change
        move(root, [(e, f".agent/{e}") for e in entries], write=True, allow_basename_change=True, say=quiet)
        moved = True
        lines, i = _ignore_line(root)  # (3) only after every entry is under .agent/
        old = lines[i]
        lines[i] = NEW_IGNORE
        (root / ".gitignore").write_text("\n".join(lines), encoding="utf-8")
        err = _verify(root, entries[0])  # (4)
        if err:
            lines[i] = old
            (root / ".gitignore").write_text("\n".join(lines), encoding="utf-8")
            raise RuntimeError(f"verify failed, .gitignore restored: {err}")
    except BaseException as ex:  # files back by the inverse move; docs_move refuses by SystemExit -> the runner's RuntimeError
        if moved:
            move(root, [(f".agent/{e}", e) for e in entries], write=True, allow_basename_change=True, say=quiet)
        agent = root / "docs" / ".agent"
        if agent.is_dir() and not any(agent.iterdir()):
            agent.rmdir()
        if isinstance(ex, SystemExit):
            raise RuntimeError(f"docs_move refused: {ex}") from ex
        raise
    priv = root / "docs" / ".agent"  # (5)
    (priv / ".gitignore").write_text("".join(f"{p}\n" for p in PRIVATE_IGNORE), encoding="utf-8")
    _git(priv, "init", "-q", check=True)
    _git(priv, "add", "-A", check=True)
    _git(priv, "commit", "-q", "-m", "docs: baseline of the private corpus (migration 0.1.18_docs_private)", check=True)
