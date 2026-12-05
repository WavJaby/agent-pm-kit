# SPDX-License-Identifier: MIT
"""docs/ (wholly gitignored) -> docs/.agent/ (private corpus, own local git repo); the product .gitignore then ignores only /docs/.agent/.

Two old layouts: (a) the corpus at docs/ top level, no docs/.agent; (b) hybrid: docs/.agent exists (HANDOFF, ledger, notes) while private-only entries
(PRIVATE_ONLY: decay dirs, HANDOFF.md, hidden-note, .project-docs) still sit in public docs/. A README or reference/ alone in public docs/ is legal and
never triggers. Both: every public entry moves into docs/.agent/; one that already exists there refuses the whole run (merge by hand).

Order is the safety: (1) refuse before anything changes, (2) drop the pre-0.1.18 Stop baselines (`.drift-state`, `.codex-drift-state`: paths and
line keys of the old layout, so every finding would re-fire; the first Stop re-seeds them), (3) move every entry through one docs_move.move (links
rewritten), (4) only then rewrite the .gitignore line -- the other way round a `git add -A` between the two steps would stage the whole corpus --
keeping the file's line endings, (5) verify nothing under docs/ is visible to git, else restore the line, the files and the baselines and raise,
(6) git init docs/.agent (or commit, when it already is a repo) + its .gitignore, no remote.
A host folder that is not a git repo (docs on the host, code elsewhere): steps (4) and (5) do not apply and are skipped; the rest runs.
"""
import os, subprocess, sys
from pathlib import Path

VERSION = "0.1.18"
SCOPE = "project"
SUMMARY = "Move the private docs corpus docs/* into docs/.agent/ (its own local git repo, no remote) and narrow the .gitignore line docs/ to /docs/.agent/."
WHILE_PENDING = "docs hooks and tools see an empty corpus (no drift, notes, handoff re-injection or docs snapshots) until it runs."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
OLD_MARKERS = ("HANDOFF.md", "hidden-note", ".project-docs")  # layout (a): old-layout corpus at docs/ top level
# layout (b): entries that are never legal in public docs/ (only `reference` and `index` kinds are public, see project-docs Visibility)
PRIVATE_ONLY = ("memory", "report", "plan", "papers", "archive", *OLD_MARKERS)
IGNORE_FORMS = ("docs/", "/docs", "docs", "/docs/")
NEW_IGNORE = "/docs/.agent/"
NARROW_FORMS = ("/docs/.agent/", "docs/.agent/", "/docs/.agent", "docs/.agent")  # already narrowed: nothing to rewrite
# Machine data and derived state the hooks/tools rewrite: never snapshot. `*` covers the hook prefix (.codex-drift-state). The ledger (.ledger.jsonl) is tracked, not listed: its rows are the only home of manager requests.
PRIVATE_IGNORE = (".*drift-state", ".index.json", "hidden-note/.notes-index.json", ".*notes-stop-state", ".ledger.lock")
OLD_BASELINES = (".drift-state", ".codex-drift-state")


def _tools():
    if str(TOOLS) not in sys.path:
        sys.path.insert(0, str(TOOLS))
    import docs_move, _project
    return docs_move.move, _project.read_doc, _project.write_doc


def _git(root, *args, check=False):
    r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, encoding="utf-8")
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r


def _hybrid(docs):
    return (docs / ".agent").is_dir() and any((docs / m).exists() for m in PRIVATE_ONLY)


def pending(root):
    docs = Path(root) / "docs"
    return _hybrid(docs) or (any((docs / m).exists() for m in OLD_MARKERS) and not (docs / ".agent").exists())


def _entries(root):
    return sorted(p.name for p in (Path(root) / "docs").iterdir() if p.name != ".agent" and p.name not in OLD_BASELINES)


def _baselines(root):
    """The pre-0.1.18 Stop baselines, in docs/ or docs/.agent/: {path: bytes}."""
    docs = Path(root) / "docs"
    return {f: f.read_bytes() for d in (docs, docs / ".agent") for f in (d / n for n in OLD_BASELINES) if f.is_file()}


def _in_repo(root):
    return _git(root, "rev-parse", "--is-inside-work-tree").stdout.strip() == "true"


def _ignore_line(root):
    """-> (lines, index of the docs ignore line, newline); index None = already narrowed, False = no known form."""
    f = Path(root) / ".gitignore"
    text, nl = _tools()[1](f) if f.exists() else ("", "\n")
    lines = text.split("\n")
    i = next((i for i, l in enumerate(lines) if l.strip() in IGNORE_FORMS), None)
    if i is None and not any(l.strip() in NARROW_FORMS for l in lines):
        i = False
    return lines, i, nl


def _refusal(root):
    """First reason not to touch this project, or None."""
    docs = Path(root) / "docs"
    agent = docs / ".agent"
    if agent.exists() and not _hybrid(docs):
        return "docs/.agent already exists"
    for e in _entries(root):
        if (agent / e).exists():
            return f"docs/{e} and docs/.agent/{e} both exist: merge them by hand"
    for e in _entries(root):
        for d, dirs, files in os.walk(docs / e):
            if ".git" in dirs or ".git" in files:
                return f"{Path(d).relative_to(root).as_posix()} holds its own .git (a foreign checkout); move it out of docs/ first"
    if not _in_repo(root):
        return None  # host folder with no product repo: no .gitignore step, nothing tracked to check
    tracked = _git(root, "ls-files", "--", *(f"docs/{e}" for e in _entries(root))).stdout.split()
    if tracked:
        return f"tracked under docs/: {', '.join(tracked[:5])} -- docs/ was expected wholly gitignored"
    if _ignore_line(root)[1] is False:
        return f".gitignore has no line in {IGNORE_FORMS}: unknown form, edit it by hand"
    return None


def plan(root):
    why = _refusal(root)
    if why:
        return [f"refuse: {why}"]
    docs = Path(root) / "docs"
    lines = [f"move docs/{e} -> docs/.agent/{e}" for e in _entries(root)]
    lines += [f"remove {f.relative_to(root).as_posix()} (pre-0.1.18 Stop baseline; the first Stop re-seeds it)" for f in _baselines(root)]
    if not _in_repo(root):
        lines.append(f"{root} is not a git work tree: no .gitignore step")
    else:
        old = _ignore_line(root)
        lines.append(f".gitignore line {old[1] + 1}: {old[0][old[1]].strip()} -> {NEW_IGNORE}" if old[1] is not None
                     else f".gitignore already ignores {NEW_IGNORE}: unchanged")
    if (docs / ".agent" / ".git").exists():
        lines.append(f"docs/.agent is a repo: .gitignore gains any of {', '.join(PRIVATE_IGNORE)} it lacks; commit the merge")
    else:
        lines.append(f"git init docs/.agent; .gitignore: {', '.join(PRIVATE_IGNORE)}; baseline commit; no remote")
    return lines


def _verify(root, first):
    st = _git(root, "status", "--porcelain", "--untracked-files=all", "--", "docs").stdout.strip()
    if st:
        return f"visible to git after the rewrite: {st.splitlines()[:5]}"
    if first and _git(root, "check-ignore", "-q", f"docs/.agent/{first}").returncode:
        return f"docs/.agent/{first} is not ignored"
    return None


def _private_repo(priv, write_doc, read_doc):
    """docs/.agent/.gitignore holds every PRIVATE_IGNORE line (existing lines and endings kept); then init + baseline, or commit into the existing repo."""
    ign = priv / ".gitignore"
    text, nl = read_doc(ign) if ign.is_file() else ("", "\n")
    have = {l.strip() for l in text.split("\n")}
    missing = [p for p in PRIVATE_IGNORE if p not in have]
    if missing:
        write_doc(ign, text + ("" if not text or text.endswith("\n") else "\n") + "".join(f"{p}\n" for p in missing), nl)
    existed = (priv / ".git").exists()
    if not existed:
        _git(priv, "init", "-q", check=True)
    _git(priv, "add", "-A", check=True)
    if existed and not _git(priv, "status", "--porcelain").stdout.strip():
        return
    msg = "docs: public corpus entries merged into docs/.agent" if existed else "docs: baseline of the private corpus"
    _git(priv, "commit", "-q", "-m", f"{msg} (migration 0.1.18_docs_private)", check=True)


def apply(root):
    root = Path(root).resolve()
    why = _refusal(root)  # (1)
    if why:
        raise RuntimeError(f"refused, nothing moved: {why}")
    move, read_doc, write_doc = _tools()
    quiet = lambda *_: None  # noqa: E731
    entries, baselines, repo = _entries(root), _baselines(root), _in_repo(root)
    agent = root / "docs" / ".agent"
    agent_existed = agent.is_dir()
    ignore = root / ".gitignore"
    ign_bytes = ignore.read_bytes() if ignore.is_file() else None
    moved = False
    try:
        for f in baselines:  # (2)
            f.unlink()
        # (3) one move of every entry together: links between entries stay as written, only links into the tree from outside and out of it change
        move(root, [(e, f".agent/{e}") for e in entries], write=True, allow_basename_change=True, say=quiet)
        moved = True
        if repo:
            lines, i, nl = _ignore_line(root)  # (4) only after every entry is under .agent/
            if i is not None:
                lines[i] = NEW_IGNORE
                write_doc(ignore, "\n".join(lines), nl)
            err = _verify(root, entries[0] if entries else None)  # (5)
            if err:
                raise RuntimeError(f"verify failed, .gitignore restored: {err}")
    except BaseException as ex:  # files back by the inverse move; docs_move refuses by SystemExit -> the runner's RuntimeError
        if ign_bytes is not None:
            ignore.write_bytes(ign_bytes)
        if moved:
            move(root, [(f".agent/{e}", e) for e in entries], write=True, allow_basename_change=True, say=quiet)
        if not agent_existed and agent.is_dir() and not any(agent.iterdir()):
            agent.rmdir()
        for f, b in baselines.items():
            f.write_bytes(b)
        if isinstance(ex, SystemExit):
            raise RuntimeError(f"docs_move refused: {ex}") from ex
        raise
    _private_repo(agent, write_doc, read_doc)  # (6)
