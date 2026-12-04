"""Where a project starts, and the corpus grammar every tool has to agree on.

These tools live in the skill directory of the plugin and are invoked against whatever project is current, so anchoring on `__file__` would point at the plugin, not the project. One home for the walk: notes.py and both hooks used to carry their own copy, and three walkers disagreeing on where a project starts resolves a file to notes in one place and not the other.

The same argument covers the markdown grammar below. It is here because the PEP 723
single-file form -- free while there was one script -- made every script standalone and
therefore unable to import a sibling, so `SECTION_ID` was copied into four tools and
`O3-medium` had to be fixed in two of them, the second carrying a comment saying it was
"kept identical" to the first. Consistency maintained by discipline is the admission that it
will eventually not be.
"""

from __future__ import annotations

import re
from pathlib import Path

# --- docs layout: visibility = location ----------------------------------------------------
# docs/ is the tracked public half; docs/.agent/ is the gitignored private corpus, its own local
# git repo. Values are docs-relative posix paths: a tool joins one to its own DOCS root. Private
# paths are constants here so no tool re-types them.
PRIVATE = ".agent"
PUBLIC_KINDS = frozenset({"reference", "index"})  # kinds allowed outside PRIVATE; any other kind there is a finding
PLAN = f"{PRIVATE}/plan"
HANDOFF = f"{PRIVATE}/HANDOFF.md"
NOTES = f"{PRIVATE}/hidden-note"
NOTES_INDEX = f"{NOTES}/.notes-index.json"
NOTES_HASHES = f"{NOTES}/.notes-hashes.json"
PAPERS = f"{PRIVATE}/papers"
OPT_IN = f"{PRIVATE}/.project-docs"
DRIFT_STATE = f"{PRIVATE}/.drift-state"
INDEX = f"{PRIVATE}/.index.json"
EXTERNAL_ROOTS = f"{PRIVATE}/.external-roots"
DENYLIST = f"{PRIVATE}/.public-denylist"
# Not documents: a paper's own LaTeX, machine output and the hidden-notes stub tree live under docs/
# and none is prose anyone maintains here. Prefixes, so `reports/x` and `.agent/hidden-note/x` both match.
UNMANAGED = ("reports", NOTES)


def is_private(rel: str) -> bool:
    """`rel`: docs-relative posix path. True for docs/.agent itself and everything under it."""
    return rel.split("/", 1)[0] == PRIVATE


def is_unmanaged(rel: str) -> bool:
    return any(rel == u or rel.startswith(u + "/") for u in UNMANAGED)


# (corpus, repo, project). The nearest .git that is not the corpus's own is the repo; it bounds the corpus search: the nearest
# docs/.agent inside it wins, else the repo. No repo above cwd: the nearest docs/.agent, else the nearest pyproject.toml, so a
# non-git checkout still counts. The hooks read this list through lib/paths.mjs DOCS_TABLE.ROOT_MARKERS; test_parity.py holds both equal.
ROOT_MARKERS = (f"docs/{PRIVATE}", ".git", "pyproject.toml")


def _private_repo(directory: Path) -> bool:
    """docs/.agent holds the private corpus's own .git: never the project root, the project is above it."""
    return directory.name == PRIVATE and directory.parent.name == "docs"


def _find_root(markers: tuple[str, ...], bound: Path | None = None) -> Path | None:
    """Nearest dir at or above cwd holding one of markers; bound: stop after it (inclusive), None = whole chain. Dirs at or below the topmost docs/.agent are the corpus: never candidates."""
    chain = [Path.cwd(), *Path.cwd().parents]
    dirs = chain[max((i for i, d in enumerate(chain) if _private_repo(d)), default=-1) + 1:]
    scope = dirs if bound is None else dirs[: dirs.index(bound) + 1]
    return next((d for d in scope if any((d / m).exists() for m in markers)), None)


def repo_root() -> Path:
    corpus, repo, project = ROOT_MARKERS
    git = _find_root((repo,))  # the nearest .git that is not the corpus's own
    root = _find_root((corpus,), bound=git)  # bounded by the repo; the whole chain with none
    if root is None:
        root = git
    if root is None:
        root = _find_root((project,))
    if root is None:
        raise SystemExit(
            "no project root above the working directory: looked for "
            + ", ".join(ROOT_MARKERS)
            + f"\n`mkdir -p docs/{PRIVATE}` at the project root opts in -- that dir is the marker."
        )
    return root


def package_root(repo: Path) -> Path:
    """`src/` layout if present, else the repo itself (flat layout)."""
    return repo / "src" if (repo / "src").is_dir() else repo


# **No tree is special.** Naming `src/` or `scripts/` here would be a policy the next project
# does not share -- and naming `src/` is exactly what made the agent tooling invisible to every
# sweep. The rule is subtractive: walk from the root, prune what is provably not source.
#
# Dot-directories are pruned by allow-list, not deny-list. The junk is project-specific and
# enormous -- measured on one repo: `.venv` 15,516 `.py`, `.uv-python` 1,492, `.backup` 550, out
# of 28,546 -- so a global tool cannot enumerate what to exclude, but it can enumerate what to
# include. `.agent` is the house location for agent tools, not a project quirk.
# `docs/` is pruned because the notes tree lives inside it: mirroring it would mirror itself.
#
# In a git work tree the candidate set is what git considers the project -- tracked + untracked-not-ignored -- plus every
# ignored tree whose own path has a kept dot-dir (`scripts/.agent/` is gitignored by house policy yet is exactly what must be swept).
# Name rules alone scanned gitignored data: on one repo 212 of 223 "tools" were copies under `private/` (lab runs, pilots), 33 s a run.
# An ignored tree is reported collapsed (`private/`), so a `.agent` nested *inside* one is not seen -- the house location is never there.
# Outside git there is nothing to ask, so the name-rule walk is the whole rule.
DOT_DIRS_KEPT = {PRIVATE}
PRUNED = {"__pycache__", "docs"}


def _kept(parts: tuple[str, ...]) -> bool:
    """Name rules every candidate directory component must pass, git or not."""
    return not any(p in PRUNED or (p.startswith(".") and p not in DOT_DIRS_KEPT) for p in parts)


def _walk(directory: Path, out: list[Path]) -> None:
    try:
        entries = sorted(directory.iterdir())
    except OSError:
        return  # a dangling junction or unreadable dir is not source, and must not abort the sweep
    for entry in entries:
        if entry.is_dir():
            if _kept((entry.name,)):
                _walk(entry, out)
        else:
            out.append(entry)


def _git_paths(repo: Path) -> list[Path] | None:
    """Files git considers the project, plus ignored kept-dot-dir trees walked by name rules. None when repo is not a work tree."""
    import subprocess

    def ls(*args: str) -> list[str] | None:
        try:
            done = subprocess.run(["git", "-C", str(repo), "ls-files", "-z", *args], capture_output=True)
        except OSError:
            return None
        return [p for p in done.stdout.decode("utf-8", "replace").split("\0") if p] if done.returncode == 0 else None

    listed = ls("--cached", "--others", "--exclude-standard")
    if listed is None:
        return None
    out = [repo / p for p in listed]
    for ignored in ls("--others", "--ignored", "--exclude-standard", "--directory") or []:
        if ignored.endswith("/") and DOT_DIRS_KEPT & set(ignored.rstrip("/").split("/")):
            _walk(repo / ignored.rstrip("/"), out)
    return out


def code_files(repo: Path, *, suffixes: tuple[str, ...] = (".py",), skip_dunder_init: bool = True) -> list[Path]:
    """Every source file in the project that could be annotated or inventoried, by suffix.

    One rule, because two walkers disagreeing about which files count is how a file ends up in a place nothing sweeps. `notes-stop.mjs` carries the same rule in JavaScript and says so -- a hook cannot import this.
    Which suffixes count is the caller's: the inventory wants `.py` only, the notes tool asks every language backend it has.
    """
    candidates = _git_paths(repo)
    if candidates is None:
        candidates = []
        _walk(repo, candidates)
    found = {p for p in candidates
             if p.suffix in suffixes and not (skip_dunder_init and p.name == "__init__.py")
             and _kept(p.relative_to(repo).parts[:-1]) and p.is_file()}  # is_file: --cached still lists a file deleted in the work tree
    return sorted(found)


# --- corpus grammar -----------------------------------------------------------------------
#
# A section id is the durable anchor, so what an id *is* has to be one definition. What each
# tool captures *around* it must not be: the four copies were never identical and could not
# have been. `docs_drift` and `docs_index` want the id alone; `docs_renumber` needs the
# heading prefix as its own group so it can rewrite in place; `docs_split` needs the level.
# ⇒ share the grammar as fragments and let each tool compose its own groups. Sharing a
# compiled pattern instead would force two tools to re-derive group numbers from a definition
# they do not own, and a silently renumbered group is how a rewrite tool corrupts a file
# rather than failing.
#
# Compose, do not re-type:
#   id only     rf"^{HEADING_HASHES}{HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}"
#   + prefix    rf"^({HEADING_HASHES}{HEADING_DECOR})({SECTION_ID_BODY}){SECTION_ID_END}"
#   + level     rf"^({HEADING_HASHES}){HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}"
HEADING_HASHES = r"#{2,3}"
HEADING_DECOR = r"\s+(?:[*_`~ ]*)"  # bold/code/tilde decoration between the hashes and the id
# `R20`, `T9`, `D6-1` -- already cross-referenced between files, and stable where line numbers
# are not. Compound ids are real and must be captured whole: `O3-medium`, `O3-arena`, `G1-1b`,
# `A3-3d-1`. Truncating them to the numeric prefix reported three false duplicates -- `O3-medium`
# and `O3-arena` are different experiments, not two `O3`s, and `G1-1b` is not a `G1` at all. The
# hyphen must be tight: a corpus writes a genuine id as `O4 - batch ...` with spaces around the
# dash, so `-[A-Za-z0-9]+` only ever joins what is actually part of the id. A trailing bare
# letter (`R18b`) is the convention for splitting one entry into its finding and its close-out.
SECTION_ID_BODY = r"[A-Z]\d+[a-z]?(?:-[A-Za-z0-9]+)*"
SECTION_ID_END = r"(?![A-Za-z0-9])"  # zero-width: never changes what the id group captures

# Two different things, and conflating them buried the real hits under 26 false ones. A
# markdown link is a path and must resolve from the citing file's directory; a backticked
# mention is usually conversational ("see `PLAN.md`") and resolves by basename anywhere, since
# `PLAN.md`, `README.md` and `EVIDENCE.md` each name six or more files in a tree this size.
MD_HREF = re.compile(r"\]\(([A-Za-z0-9_./-]+\.md)(?:#[^)]*)?\)")
MD_MENTION = re.compile(r"`([A-Za-z0-9_./-]+\.md)`")
FRONTMATTER = re.compile(r"\A---\n(.*?)\n---\n", re.S)


# --- leak predicate: one direction, public -> private -------------------------------------
# A path naming the private half: any path-shaped token with a `.agent/` segment. A link or backtick that
# resolves under docs/.agent/ necessarily spells the segment, so the literal is the whole test, and it also
# catches prose (`see .agent/plan/x.md`) and `scripts/.agent/` (agent-only, gitignored by house policy too).
_PRIVATE_PATH = re.compile(rf"(?<![\w.-])((?:[\w.-]+/)*{re.escape(PRIVATE)}/[\w./-]*)")
_SECTION_DEF = re.compile(rf"^{HEADING_HASHES}{HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}", re.M)
_SECTION_CITE = re.compile(rf"(?<![\w.-])({SECTION_ID_BODY}){SECTION_ID_END}")


def section_ids(text: str) -> set[str]:
    """Section ids a document defines (its headings)."""
    return set(_SECTION_DEF.findall(text))


def private_refs(text: str, rel: str, private_ids: frozenset[str] | set[str] = frozenset()) -> list[tuple[int, str]]:
    """(1-based line, target) per reference from a public doc into the private corpus; [] for a private doc (private may cite public).

    `rel`: docs-relative posix path of the doc. Target = the path as resolved docs-relative when it is relative to the doc, else as written.
    `private_ids`: ids defined only in private docs (caller subtracts public definitions); a citation of one is a leak, a reader of the clone cannot follow it.
    """
    if is_private(rel):
        return []
    import posixpath
    out = []
    for no, line in enumerate(text.splitlines(), 1):
        for m in _PRIVATE_PATH.finditer(line):
            name = m.group(1)
            local = posixpath.normpath(posixpath.join(posixpath.dirname(rel), name))
            out.append((no, local if is_private(local) else name))
        out += [(no, i) for i in _SECTION_CITE.findall(line) if i in private_ids]
    return out
