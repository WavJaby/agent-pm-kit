# SPDX-License-Identifier: MIT
"""docs/ (wholly gitignored) -> docs/.agent/ (private corpus, own local git repo); the product .gitignore then ignores only /docs/.agent/.

Two old layouts: (a) the corpus at docs/ top level, no docs/.agent; (b) hybrid: docs/.agent exists (HANDOFF, ledger, notes) while private-only entries
(PRIVATE_ONLY: decay dirs, HANDOFF.md, hidden-note, .project-docs) still sit in public docs/. A README or reference/ alone in public docs/ is legal and
never triggers. Both: every public entry moves into docs/.agent/; one that already exists there refuses the whole run (merge by hand).

Order is the safety: (1) refuse before anything changes, (2) drop the pre-0.1.18 Stop baselines (`.drift-state`, `.codex-drift-state`: paths and
line keys of the old layout, so every finding would re-fire; the first Stop re-seeds them), (3) move every entry through one docs_move.move (links
rewritten), (4) only then rewrite the .gitignore line -- the other way round a `git add -A` between the two steps would stage the whole corpus --
keeping the file's line endings, (5) verify nothing under docs/ is visible to git, (6) git init docs/.agent (local core.autocrlf=false; or commit,
when it already is a repo) + its .gitignore, no remote. A failure at any step restores the pre-apply state and raises: the move itself is all or nothing
(docs_move.move; a Windows rename refused because a shell or editor holds a path inside is named as such), then the .gitignore, the baselines, the
empty dirs, and a repo (6) created (removed) or staged into (unstaged).
An empty public directory (no file at any depth) counts as absent: it neither makes the layout hybrid nor refuses a merge; apply removes it.
A host folder that is not a git repo (docs on the host, code elsewhere): steps (4) and (5) do not apply and are skipped; the rest runs.
The project's own documentation system (an own-docs root declared in docs/.agent/.external-roots, `_project.own_roots`) is no entry: it never makes the
layout hybrid and never moves; an entry holding a declared root deeper down refuses. A doc-site config (SITE_CONFIGS) with nothing declared: `plan` asks first.
"""
import os, shutil, subprocess, sys
from pathlib import Path

VERSION = "0.1.18"
SCOPE = "project"
SUMMARY = "Move the private docs corpus docs/* into docs/.agent/ (its own local git repo, no remote) and narrow the .gitignore line docs/ to /docs/.agent/."
WHILE_PENDING = "docs hooks and tools see an empty corpus (no drift, notes, handoff re-injection or docs snapshots) until it runs."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
OLD_MARKERS = ("HANDOFF.md", "hidden-note", ".project-docs")  # layout (a): old-layout corpus at docs/ top level
# layout (b): entries never legal in public docs/ = _project.PRIVATE_ONLY (misplaced_private), shared with `docs_state.py init`, which refuses on them
IGNORE_FORMS = ("docs/", "/docs", "docs", "/docs/")
NEW_IGNORE = "/docs/.agent/"
NARROW_FORMS = ("/docs/.agent/", "docs/.agent/", "/docs/.agent", "docs/.agent")  # already narrowed: nothing to rewrite
OLD_BASELINES = (".drift-state", ".codex-drift-state")
# A documentation site generator's config: the project keeps its own docs system (mkdocs, Docusaurus, Sphinx, mdBook, VitePress, Antora). Only offers the declaration; never decides.
SITE_CONFIGS = ("mkdocs.yml", "mkdocs.yaml", "docusaurus.config.js", "docusaurus.config.ts", "conf.py", "book.toml", ".vitepress", "antora.yml")


if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))
from _project import PRIVATE_IGNORE, init_private_repo, misplaced_private, present as _present  # noqa: E402  the corpus layout and repo: one implementation


def _tools():
    import docs_move, _project
    return docs_move.move, _project.read_doc, _project.write_doc


def _git(root, *args, check=False):
    r = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, encoding="utf-8")
    if check and r.returncode:
        raise RuntimeError(f"git {' '.join(args)}: {r.stderr.strip()}")
    return r


def _own(docs):
    """(own_roots, is_own) of the project: its own documentation system, declared read-only in docs/.agent/.external-roots, is never ours to move."""
    import _project
    return _project.own_roots(docs), _project.is_own


def _empty_dirs(root):
    """Public docs/ entries that are empty directories: removed by apply, never moved or refused over."""
    docs = Path(root) / "docs"
    if not docs.is_dir():
        return []
    roots, is_own = _own(docs)
    return sorted(p.name for p in docs.iterdir() if p.name != ".agent" and p.is_dir() and not _present(p) and not is_own(p.name, roots))


def _hybrid(docs):
    return (docs / ".agent").is_dir() and bool(misplaced_private(docs))


def pending(root):
    docs = Path(root) / "docs"
    return _hybrid(docs) or (any(_present(docs / m) for m in OLD_MARKERS) and not (docs / ".agent").exists())


def _entries(root):
    docs = Path(root) / "docs"
    roots, is_own = _own(docs)
    return sorted(p.name for p in docs.iterdir()
                  if p.name != ".agent" and p.name not in OLD_BASELINES and not is_own(p.name, roots) and _present(p))


def _sites(root):
    """Config files of a documentation site generator at the project root or in docs/ (L12: the project's own system, offered read-only)."""
    return [f"{d}{n}" for d in ("", "docs/") for n in SITE_CONFIGS if (Path(root) / d / n).exists()]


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
    roots = _own(docs)[0]
    for e in _entries(root):
        inside = [r for r in roots if r.startswith(e + "/")]
        if inside:
            return f"docs/{e} holds the declared own-docs root docs/{inside[0]}: moving it would move that root; move the rest of docs/{e} by hand"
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
    docs = Path(root) / "docs"
    sites = [] if _own(docs)[0] else _sites(root)
    own = [f"{', '.join(sites)}: the project has its own documentation system. The Manager decides before applying: declare its directory read-only "
           f"(a line in docs/.agent/.external-roots, skill project-docs \"Own docs\"; never moved or judged), or let it move into docs/.agent"] if sites else []
    why = _refusal(root)
    if why:
        return [*own, f"refuse: {why}"]
    lines = [*own, *(f"move docs/{e} -> docs/.agent/{e}" for e in _entries(root))]
    lines += [f"remove docs/{e} (an empty directory)" for e in _empty_dirs(root)]
    lines += [f"remove {f.relative_to(root).as_posix()} (pre-0.1.18 Stop baseline; the first Stop re-seeds it)" for f in _baselines(root)]
    if not _in_repo(root):
        lines.append(f"{root} is not a git work tree: no .gitignore step")
    else:
        old = _ignore_line(root)
        lines.append(f".gitignore line {old[1] + 1}: {old[0][old[1]].strip()} -> {NEW_IGNORE}" if old[1] is not None
                     else f".gitignore already ignores {NEW_IGNORE}: unchanged")
        if old[1] is not None:
            lines += [f"docs/{r}: declared own docs, stay in place; the narrowed line no longer hides them from git" for r in _own(docs)[0]]
    if (docs / ".agent" / ".git").exists():
        lines.append(f"docs/.agent is a repo: .gitignore gains any of {', '.join(PRIVATE_IGNORE)} it lacks; commit the merge")
    else:
        lines.append(f"git init docs/.agent; .gitignore: {', '.join(PRIVATE_IGNORE)}; baseline commit; no remote")
    return lines


def _verify(root, first):
    own = [f":(exclude)docs/{r}" for r in _own(Path(root) / "docs")[0]]  # the project's own docs: its git state is the project's, not the corpus's
    st = _git(root, "status", "--porcelain", "--untracked-files=all", "--", "docs", *own).stdout.strip()
    if st:
        return f"visible to git after the rewrite: {st.splitlines()[:5]}"
    if first and _git(root, "check-ignore", "-q", f"docs/.agent/{first}").returncode:
        return f"docs/.agent/{first} is not ignored"
    return None


def apply(root):
    root = Path(root).resolve()
    why = _refusal(root)  # (1)
    if why:
        raise RuntimeError(f"refused, nothing moved: {why}")
    move, read_doc, write_doc = _tools()
    quiet = lambda *_: None  # noqa: E731
    entries, baselines, repo, empty = _entries(root), _baselines(root), _in_repo(root), _empty_dirs(root)
    agent = root / "docs" / ".agent"
    agent_existed = agent.is_dir()
    ignore = root / ".gitignore"
    ign_bytes = ignore.read_bytes() if ignore.is_file() else None
    had_repo = (agent / ".git").exists()
    priv_ign = agent / ".gitignore"
    priv_ign_bytes = priv_ign.read_bytes() if priv_ign.is_file() else None
    moved = initing = False
    try:
        for f in baselines:  # (2)
            f.unlink()
        for e in empty:
            shutil.rmtree(root / "docs" / e)
        # (3) one move of every entry together: links between entries stay as written, only links into the tree from outside and out of it change.
        # All or nothing: a failure on any entry undoes the others inside move() (SystemExit naming the path), so `moved` stays False here.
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
        msg = "docs: public corpus entries merged into docs/.agent" if had_repo else "docs: baseline of the private corpus"
        initing = True
        init_private_repo(agent, f"{msg} (migration 0.1.18_docs_private)")  # (6) last: its commit is the only step not undone below
    except BaseException as ex:  # files back by the inverse move; docs_move fails by SystemExit -> the runner's RuntimeError
        if ign_bytes is not None:
            ignore.write_bytes(ign_bytes)
        if initing:  # a failed (6): a new repo goes; an existing one loses what (6) staged; its .gitignore gets the old bytes
            if had_repo:
                _git(agent, "reset", "-q", "--", ".gitignore", *entries)
            elif (agent / ".git").exists():  # git objects are read-only on Windows
                shutil.rmtree(agent / ".git", **{"onexc" if sys.version_info >= (3, 12) else "onerror": lambda f, path, _: (os.chmod(path, 0o666), f(path))})
            if priv_ign_bytes is None:
                priv_ign.unlink(missing_ok=True)
            else:
                priv_ign.write_bytes(priv_ign_bytes)
        if moved:
            move(root, [(f".agent/{e}", e) for e in entries], write=True, allow_basename_change=True, say=quiet)
        if not agent_existed and agent.is_dir() and not any(agent.iterdir()):
            agent.rmdir()
        for f, b in baselines.items():
            f.write_bytes(b)
        for e in empty:
            (root / "docs" / e).mkdir(exist_ok=True)
        if isinstance(ex, SystemExit):
            raise RuntimeError(f"docs_move: {ex}") from ex
        raise
