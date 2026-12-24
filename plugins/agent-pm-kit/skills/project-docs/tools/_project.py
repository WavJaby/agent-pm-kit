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

import bisect
import functools
import json
import os
import re
import subprocess
import sys
import threading
from collections.abc import Callable, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from _lang import source_suffixes  # light at import: no grammar loads here

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "delegation-orchestrator" / "scripts"))  # the plugin's one lock implementation
import _paths  # noqa: E402

# --- docs layout: visibility = location ----------------------------------------------------
# docs/ is the tracked public half; docs/.agent/ is the gitignored private corpus, its own local
# git repo. Values are docs-relative posix paths: a tool joins one to its own DOCS root. Private
# paths are constants here so no tool re-types them.
PRIVATE = ".agent"
PUBLIC_KINDS = frozenset({"reference", "index"})  # kinds allowed outside PRIVATE; any other kind there is a finding
PLAN = f"{PRIVATE}/plan"
NOTES = f"{PRIVATE}/hidden-note"
NOTES_INDEX = f"{NOTES}/.notes-index.json"
NOTES_HASHES = f"{NOTES}/.notes-hashes.json"
PAPERS = f"{PRIVATE}/papers"
PAPER_SOURCE = f"{PAPERS}/*/source/**"  # fetched e-prints verbatim (is_paper_source); a worktree set's corpus member leaves them out (lib/worktree-set.ts create, materialize)
OPT_IN = f"{PRIVATE}/.project-docs"
DRIFT_STATE = f"{PRIVATE}/.drift-state"
INDEX = f"{PRIVATE}/.index.json"
EXTERNAL_ROOTS = f"{PRIVATE}/.external-roots"
DENYLIST = f"{PRIVATE}/.public-denylist"
LEDGER = f"{PRIVATE}/.ledger.jsonl"  # append-only JSONL of machine-written state rows, tracked by the docs/.agent repo (manager requests live nowhere else); lib/paths.ts DOCS_TABLE.LEDGER is the same name
# The code checkout this corpus cites when it is not the project root (docs on the host, checkout in WSL). Read by code_root and code_key; lib/paths.ts DOCS_TABLE.CODE_ROOT is the same name.
CODE_ROOT = f"{PRIVATE}/.code-root"
# Key prefix of the code root's checkouts in the notes index (`@code/<rel>`); lib/paths.ts indexKey is the same rule.
CODE_PREFIX = "@code"
# Not documents: a paper's own LaTeX, machine output and the hidden-notes tree live under docs/
# and none is prose anyone maintains here. Prefixes, so `reports/x` and `.agent/hidden-note/x` both match.
UNMANAGED = ("reports", NOTES)

# Private project-rules repo layout (mirrors lib/project-rules.ts). `.claude/CLAUDE.md` is generated from `.agents/` and never listed.
AGENTS_DIR = ".agents"
AGENTS_RULES = f"{AGENTS_DIR}/rules"
AGENTS_SKILLS = f"{AGENTS_DIR}/skills"
INSTRUCTION_FILES = ("CLAUDE.md", "AGENTS.md", f"{AGENTS_DIR}/AGENTS.md")


def is_instruction_file(rel: str) -> bool:
    """True when repo-relative posix `rel` is an editable project instruction file (root CLAUDE.md/AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md; never generated .claude/CLAUDE.md)."""
    if rel in INSTRUCTION_FILES:
        return True
    return rel.startswith(AGENTS_RULES + "/") and rel.endswith(".md") and "/" not in rel[len(AGENTS_RULES) + 1:]


def instruction_files(root: Path) -> list[Path]:
    """Existing editable project instruction files under `root` (root CLAUDE.md/AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md; generated .claude/CLAUDE.md excluded). Reads disk directly: .agents is a nested git repo invisible to git ls-files."""
    out = [root / name for name in INSTRUCTION_FILES if (root / name).is_file()]
    rules = root / AGENTS_RULES
    if rules.is_dir():
        out.extend(sorted(p for p in rules.iterdir() if p.is_file() and p.name.endswith(".md")))
    return out


# --- kind and retirement: location first ---------------------------------------------------
# Retired = under ARCHIVE, nothing else (no `kind: archive`, no `status: stale`). ARCHIVE mirrors the live tree: archived path = live path
# under ARCHIVE, so archiving is a prefix added; LEGACY holds what came from older layouts and mirrors nothing.
ARCHIVE = f"{PRIVATE}/archive"
LEGACY = f"{ARCHIVE}/legacy"
ONE_LINE_MAX_WORDS = 15  # one_line of a doc (frontmatter) and of a tool (docstring first line): the same listing-row budget
LIVE_TOPS = ("report", "plan", "papers", "reference")  # live top-level dirs ARCHIVE may mirror
KINDS = frozenset({
    "plan",                 # a proposed or in-progress change
    "evidence",             # numbers from an actual run
    "state",                # the current mainline; changes as work advances
    "unscheduled-finding",  # identified, deliberately not planned; derived under report/
    "paper-study",          # notes on an external paper; derived for papers/<p>/README.md
    "reference",            # how a code module works now; derived for every doc under reference/ outside evidence/ (module mirror)
    "index",                # lists other documents; derived for a README with the index markers at .agent/ or directly under a live top dir
})
STATUSES = frozenset({"live", "superseded", "unknown"})  # superseded needs superseded_by; retired = ARCHIVE, not a status
INDEX_BEGIN, INDEX_END = "<!-- index:begin -->", "<!-- index:end -->"  # docs_readme.py regenerates between them


def is_archived(rel: str) -> bool:
    """`rel`: docs-relative posix path. True under ARCHIVE (legacy included)."""
    return rel == ARCHIVE or rel.startswith(ARCHIVE + "/")


def location_kind(rel: str, text: str = "") -> str | None:
    """Kind the path (or the index markers) already states; None = working set or public doc, where `kind` is written.
    Index markers derive `index` only at the .agent/ root or directly under a live top dir (archive/ mirrors both); a deeper README is a working-set doc and writes its own kind.
    Archived docs keep the kind of the live path they mirror; LEGACY mirrors nothing -> None."""
    if is_archived(rel):
        if rel.startswith(LEGACY + "/"):
            return None
        rel = f"{PRIVATE}/{rel[len(ARCHIVE) + 1:]}"
    parts = rel.split("/")
    if parts[0] != PRIVATE:
        return None
    home = len(parts) == 2 or (len(parts) == 3 and parts[1] in LIVE_TOPS)  # .agent/README.md, .agent/<live top>/README.md
    if home and parts[-1] == "README.md" and INDEX_BEGIN in text and INDEX_END in text:
        return "index"
    if len(parts) < 3:
        return None
    top, rest = parts[1], parts[2:]
    if top == "report":
        return "unscheduled-finding"
    if top == "reference" and EVIDENCE_DIR not in rest[:-1]:  # the module mirror (layout v3): every doc outside evidence/ is a module doc
        return "reference"
    if top == "papers" and rest[1:] == ["README.md"]:
        return "paper-study"
    return None


def doc_kind(rel: str, text: str, written: str | None) -> str | None:
    """Effective kind: the location's where it states one, else the frontmatter's."""
    return location_kind(rel, text) or written or None


def is_private(rel: str) -> bool:
    """`rel`: docs-relative posix path. True for docs/.agent itself and everything under it."""
    return rel.split("/", 1)[0] == PRIVATE


def is_unmanaged(rel: str) -> bool:
    return any(rel == u or rel.startswith(u + "/") for u in UNMANAGED)


def setting_lines(path: Path) -> list[str]:
    """Lines of a dotfile setting (`.external-roots`, `.project-docs`): `#` comment and surrounding blanks stripped, empty ones dropped; absent file -> []."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return []
    return [line for raw in text.splitlines() if (line := raw.split("#", 1)[0].strip())]


def external_root_entries(docs: Path) -> list[str]:
    """Entries of docs/.agent/.external-roots as written: one directory per line, relative to the project root (= docs.parent) or absolute; a line starting with `#` is a comment (a path may hold `#`)."""
    try:
        text = (docs / EXTERNAL_ROOTS).read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return []
    return [line.strip() for line in text.splitlines() if line.strip() and not line.lstrip().startswith("#")]


def own_roots(docs: Path) -> list[str]:
    """Docs-relative prefixes of the project's own, human-maintained documentation system: `.external-roots` entries that resolve inside docs/
    but outside docs/.agent ("" = every public doc). Read-only for every tool: not walked as the corpus, not judged by drift, never moved or
    rewritten by a migration; a name under one resolves like any external root. An entry at or inside docs/.agent is not one (drift `dangling` reports it).
    Dispatch-only (state store on, `layout: off`) implies [""] without an `.external-roots` line: the user's docs are never ours."""
    if state_on(docs) and not layout_on(docs):
        return [""]
    base = docs.resolve()
    out = []
    for entry in external_root_entries(docs):
        target = (docs.parent / entry).resolve()
        if target != base and base not in target.parents:
            continue
        rel = target.relative_to(base).as_posix() if target != base else ""
        if not is_private(rel or "."):
            out.append(rel)
    return out


def is_own(rel: str, roots: list[str]) -> bool:
    """`rel` (docs-relative posix) lies under one of `own_roots`; docs/.agent never does."""
    return not is_private(rel) and any(r == "" or rel == r or rel.startswith(r + "/") for r in roots)


def external_roots(docs: Path, extra: list[str] = ()) -> list[tuple[str, Path]]:
    """(as written, resolved) per external root: the lines of docs/.agent/.external-roots, then `extra` (a tool's --external-root flags).

    A root is a directory outside the corpus that a name may resolve under, root-relative. A relative entry is from the project root (= docs.parent); an absolute one (drive or UNC) replaces it, as pathlib joins do.
    Declared, not derived: the names are in the text, the places they name are not. The one reader: drift `dangling` and docs_links `check` both call it.
    """
    return [(entry, docs.parent / entry) for entry in [*external_root_entries(docs), *extra]]


def walk_tree(root: Path, suffixes: tuple[str, ...] | None = None) -> tuple[list[Path], list[Path]]:
    """(files, directories) under root, sorted; dependency trees pruned while walking. suffixes=None keeps every file.
    The one corpus walker: os.walk, not Path.rglob -- on 3.11 rglob raises on a dangling junction (a broken package-cache entry) and aborted the whole run."""
    files: list[Path] = []
    dirs_seen: list[Path] = []
    for here, dirs, names in os.walk(root, onerror=lambda error: None):
        dirs[:] = [d for d in dirs if d not in {".venv", ".uv-cache", ".git"}]  # .git: docs/.agent's own repo, never a document
        dirs_seen += [Path(here, d) for d in dirs]
        files += [Path(here, n) for n in names if suffixes is None or n.endswith(suffixes)]
    return sorted(files), sorted(dirs_seen)


_PAPER_SOURCE_RE = re.compile(re.escape(PAPER_SOURCE).replace(r"/\*\*", "/.+").replace(r"\*", "[^/]+") + r"\Z")  # PAPER_SOURCE as a glob: `*` one segment, `/**` any depth


def is_paper_source(rel: str) -> bool:
    """`rel` (docs-relative posix) is a file under `papers/<paper>/source/` (PAPER_SOURCE): the fetched e-print verbatim (authors' template READMEs etc.), not ours."""
    return _PAPER_SOURCE_RE.match(rel) is not None


def materialize(docs: Path, rels: list[str], *, write: bool = True) -> list[str]:
    """Checks out the paper sources at or under each docs-relative `rel` (`.agent/papers/<p>`, a file in it, `.agent/papers`, `.agent`) when the corpus worktree is sparse
    (a worktree set's docs/.agent leaves PAPER_SOURCE out): one `git sparse-checkout add` of `/papers/<p>/source/**` per paper with a left-out file.
    -> the papers with a left-out file (added unless write=False); [] on a full checkout.
    Absent sources read as "no paper" (paper.py) and stay behind a move (docs_move: `git rm` keeps skip-worktree entries in the index), so both call this first."""
    member = docs / PRIVATE
    if not (member / ".git").exists():  # plain dir: git would answer for the outer repo
        return []

    def g(*args: str, stdin: str | None = None) -> str:
        r = subprocess.run(["git", "--literal-pathspecs", "-C", str(member), *args], input=stdin, capture_output=True, text=True, encoding="utf-8")
        if r.returncode:
            raise SystemExit(f"git {' '.join(args)} (in {member}): {(r.stderr or r.stdout).strip()}")
        return r.stdout

    if subprocess.run(["git", "-C", str(member), "config", "--bool", "core.sparseCheckout"], capture_output=True, text=True).stdout.strip() != "true":
        return []
    specs = []
    for rel in rels:
        if rel == PRIVATE or rel.startswith(PRIVATE + "/"):
            specs.append(rel[len(PRIVATE) + 1:] or ".")
    if not specs:
        return []
    papers = sorted({line[2:].split("/")[1] for line in g("ls-files", "-t", "-z", "--", *specs).split("\0")
                     if line.startswith("S ") and is_paper_source(f"{PRIVATE}/{line[2:]}")})  # S = skip-worktree: left out of this checkout
    if papers and write:
        def pattern(name: str) -> str:  # PAPER_SOURCE member-relative, the paper's name literal in gitignore syntax
            return "/" + PAPER_SOURCE[len(PRIVATE) + 1:].replace("*", re.sub(r"([\\*?\[\]!#])", r"\\\1", name), 1)
        g("sparse-checkout", "add", "--stdin", stdin="".join(pattern(p) + "\n" for p in papers))
    return papers


def rel_posix(path: Path, base: Path) -> str:
    """`path.relative_to(base).as_posix()` without Path.relative_to's per-call overhead."""
    prefix = str(base) + os.sep
    s = str(path)
    if s.startswith(prefix):
        return s[len(prefix):].replace("\\", "/") if os.sep == "\\" else s[len(prefix):]
    return path.relative_to(base).as_posix()


def corpus_docs(docs: Path) -> list[Path]:
    """The managed markdown of the corpus, sorted: not paper sources, not a declared own-docs root (`own_roots`: the project's own system, cited like any external root)."""
    own = own_roots(docs)
    return [p for p in walk_tree(docs, (".md",))[0]
            if not is_paper_source(rel := rel_posix(p, docs)) and not is_own(rel, own)]


# --- the private corpus on disk: its layout faults and its own repo. One implementation for docs_state.py init and migration 0.1.18_docs_private. ---
# Entries never legal in public docs/ (only `reference` / `index` kinds are public, Visibility): one present there = a pre-0.1.18 layout, migration 0.1.18 moves it.
# `memory`: retired dir name, never legal in public docs/ -- 0.1.18 moves it private, 0.1.32 homes it.
PRIVATE_ONLY = ("memory", "report", "plan", "papers", "archive", "HANDOFF.md", "hidden-note", ".project-docs")
# Machine data and derived state the hooks/tools rewrite: never snapshot. `*` covers the hook prefix (.codex-drift-state). The ledger (.ledger.jsonl) is tracked, not listed: its rows are the only home of manager requests.
PRIVATE_IGNORE = (".*drift-state", ".index.json", "hidden-note/.notes-index.json", ".*notes-stop-state", ".ledger.lock", ".hook-log*")


def present(p: Path) -> bool:
    """An entry that holds something: an empty directory (no file at any depth, e.g. a hidden-note/ the notes hook created) counts as absent."""
    return p.is_file() or p.is_dir() and any(f.is_file() for f in p.rglob("*"))


def misplaced_private(docs: Path) -> list[str]:
    """PRIVATE_ONLY entries present in public docs/, the project's own docs (own_roots) excepted."""
    roots = own_roots(docs)
    return [m for m in PRIVATE_ONLY if present(docs / m) and not is_own(m, roots)]


def init_private_repo(priv: Path, message: str) -> str:
    """docs/.agent/.gitignore holds every PRIVATE_IGNORE line (existing lines and endings kept); then git init + commit of everything, or a commit into the existing repo. -> what it did.

    Plain host git, not the runner: the corpus lives where the agent runs. Local core.autocrlf=false: a host `true` warned on every commit and wrote CRLF on restore, while the tools write LF.
    """
    def g(*args: str) -> subprocess.CompletedProcess[str]:
        r = subprocess.run(["git", "-C", str(priv), *args], capture_output=True, text=True, encoding="utf-8")
        if r.returncode:
            raise RuntimeError(f"git {' '.join(args)} in {priv}: {r.stderr.strip()}")
        return r

    ign = priv / ".gitignore"
    text, nl = read_doc(ign) if ign.is_file() else ("", "\n")
    have = {line.strip() for line in text.split("\n")}
    missing = [p for p in PRIVATE_IGNORE if p not in have]
    if missing:
        write_doc(ign, text + ("" if not text or text.endswith("\n") else "\n") + "".join(f"{p}\n" for p in missing), nl)
    existed = (priv / ".git").exists()
    if not existed:
        g("init", "-q")
        g("config", "core.autocrlf", "false")
    g("add", "-A")
    if existed and not g("status", "--porcelain").stdout.strip():
        return f"docs/{PRIVATE} repo: nothing to commit"
    g("commit", "-q", "-m", message)
    return f"docs/{PRIVATE} repo: {'committed' if existed else 'created, baseline committed'}"


# `.project-docs` keyed lines: `<key>: <value>`; every other non-comment line is an area `<prefix> <owner>` (notes-stop.mjs parseAreas, which skips keyed lines).
MIGRATION_LINE = re.compile(r"^migration:\s*(\S+)$", re.I)  # = lib/paths.ts MIGRATION_LINE (tests/test_parity.py); `incremental` = L11 mode
INCREMENTAL = "incremental"
DRAIN_LINE = re.compile(r"^migration-drain:\s*(\S+)$", re.I)  # S5 (req:111): `on` drains the next module while `migration: incremental` runs; absent = off


LAYOUT_LINE = re.compile(r"^layout:\s*(\S+)$", re.I)  # = lib/paths.ts LAYOUT_LINE (tests/test_parity.py); `off` = dispatch-only, absent = on


def state_on(docs: Path) -> bool:
    """PM state store on (ledger, requests, item state, Stop gate): the .project-docs marker exists. The one state gate; a bare docs/.agent dir gates nothing."""
    return (docs / OPT_IN).is_file()


def opted_in_at(rows: list[dict]) -> str | None:
    """ts of the last `optin` row of the ledger rows = the opt-in instant (`init` writes one per fresh opt-in, a re-opt-in adds one): the Stop gate checks manager messages from it, `ledger_anomalies` judges dispatches from it. None = no row (a pre-0.1.22 project: migration 0.1.22_optin_row writes it)."""
    return next((r["ts"] for r in reversed(rows) if r.get("t") == "optin" and isinstance(r.get("ts"), str)), None)


def layout_on(docs: Path) -> bool:
    """Docs layout on (corpus, drift, hidden notes, migrations): state_on and no `layout: off` line. Layout without the state store is not representable."""
    return state_on(docs) and not any((m := LAYOUT_LINE.match(line)) and m.group(1).lower() == "off" for line in setting_lines(docs / OPT_IN))


def migration_mode(docs: Path) -> str | None:
    """Value of the `migration:` line of docs/.agent/.project-docs, lower-cased; None = no line (no migration under way)."""
    return next((m.group(1).lower() for line in setting_lines(docs / OPT_IN) if (m := MIGRATION_LINE.match(line))), None)


def drain_mode(docs: Path) -> str | None:
    """Value of the `migration-drain:` line of docs/.agent/.project-docs, lower-cased; None = no line (off)."""
    return next((m.group(1).lower() for line in setting_lines(docs / OPT_IN) if (m := DRAIN_LINE.match(line))), None)


def clear_migration(docs: Path) -> bool:
    """Delete every `migration:` line of docs/.agent/.project-docs, the rest kept byte for byte (line endings too). -> True when one was deleted."""
    path = docs / OPT_IN
    try:
        text, nl = read_doc(path)
    except OSError:
        return False
    lines = text.split("\n")
    kept = [line for line in lines if not MIGRATION_LINE.match(line.split("#", 1)[0].strip())]
    if len(kept) == len(lines):
        return False
    write_doc(path, "\n".join(kept), nl)
    return True


# (corpus, repo, project). The nearest .git that is not the corpus's own is the repo; it bounds the corpus search: the nearest
# docs/.agent inside it wins, else the repo. No repo above cwd: the nearest docs/.agent, else the nearest pyproject.toml, so a
# non-git checkout still counts. The hooks read this list through lib/paths.ts DOCS_TABLE.ROOT_MARKERS; test_parity.py holds both equal.
ROOT_MARKERS = (f"docs/{PRIVATE}", ".git", "pyproject.toml")


def _private_repo(directory: Path) -> bool:
    """docs/.agent holds the private corpus's own .git: never the project root, the project is above it."""
    return directory.name == PRIVATE and directory.parent.name == "docs"


def _find_root(markers: tuple[str, ...], bound: Path | None, start: Path) -> Path | None:
    """Nearest dir at or above start holding one of markers; bound: stop after it (inclusive), None = whole chain. Dirs at or below the topmost docs/.agent are the corpus: never candidates."""
    chain = [start, *start.parents]
    dirs = chain[max((i for i, d in enumerate(chain) if _private_repo(d)), default=-1) + 1:]
    scope = dirs if bound is None else dirs[: dirs.index(bound) + 1]
    return next((d for d in scope if any((d / m).exists() for m in markers)), None)


def main_checkout(checkout: Path) -> Path:
    """The main worktree of the linked worktree at checkout (its .git file names <main>/.git/worktrees/<n>); else checkout itself.
    Itself: a main checkout, a submodule (gitdir .git/modules/x), a worktree of a bare repo or of a submodule (no main checkout above the common dir), an unreadable gitdir. Twin: paths.ts mainCheckout."""
    if not (checkout / ".git").is_file():
        return checkout
    common = _common_dir(canon_path(checkout))
    return Path(_parent(common)) if common is not None and common.endswith("/.git") else checkout


def linked_worktree(cwd: Path | None = None) -> Path | None:
    """The linked worktree (or submodule) cwd sits in: the nearest checkout when its .git is a file; else None."""
    git = _find_root((ROOT_MARKERS[1],), None, Path(cwd if cwd is not None else Path.cwd()).resolve())
    return git if git is not None and (git / ".git").is_file() else None


def same_repo(a: Path, b: Path) -> bool:
    """Both checkouts have one git common dir; False when either has none."""
    common = _common_dir(canon_path(a))
    return common is not None and common == _common_dir(canon_path(b))


def project_root(cwd: Path | None = None) -> Path | None:
    """The project root of cwd (default: the process cwd); None when no marker is above it. Twin: paths.ts projectRoot.
    The corpus belongs to the repo, not the checkout: a linked worktree resolves in its main checkout (cwd mapped to the same relative dir there).
    Except a worktree whose docs/.agent is a worktree of the main docs/.agent's repo: own content, so the worktree is the root (state: project_state_root).
    Any other docs/.agent in a linked worktree (plain dir, foreign repo) is never read: refused (SystemExit), its contents belong in the main corpus.
    A linked worktree of the corpus repo itself at any path (e.g. <proj>/.worktrees/<x>-docs): its main checkout is <proj>/docs/.agent -> the project owning that corpus."""
    cwd = Path(cwd if cwd is not None else Path.cwd()).resolve()  # the form git reports: 8.3 names expanded (RUNNER~1), symlinks followed (/var -> /private/var)
    corpus, repo, project = ROOT_MARKERS
    git = _find_root((repo,), None, cwd)  # the nearest .git that is not the corpus's own
    start = cwd
    if git is not None and (main := main_checkout(git)) != git:
        if _private_repo(main):
            return project_root(main)  # main is excluded from its own walk -> no loop
        if own := _find_root((corpus,), git, cwd):
            theirs = main / own.relative_to(git) / "docs" / PRIVATE
            if same_repo(own / "docs" / PRIVATE, theirs):
                return own
            raise SystemExit(f"{own / 'docs' / PRIVATE} is in a linked worktree and is no worktree of {theirs}'s repo: the corpus belongs to the repo"
                             " and is read from the main checkout. Move what it holds there, then delete it.")
        start, git = main / cwd.relative_to(git), main
    return _find_root((corpus,), git, start) or git or _find_root((project,), None, cwd)  # corpus bounded by the repo; the whole chain with none


def project_state_root(root: Path) -> Path:
    """Where the PM state of the project at root (ledger, per-project identity) lives: the same dir in the main checkout; root itself outside a linked worktree.
    Twin: paths.ts projectStateRoot."""
    real = Path(root).resolve()
    git = _find_root((ROOT_MARKERS[1],), None, real)
    if git is None or (main := main_checkout(git)) == git:
        return Path(root)
    return main / real.relative_to(git)


def ledger_path(docs: Path) -> Path:
    """The one ledger of the corpus at docs (<project>/docs): the main checkout's, never a worktree's tracked copy. Twin: paths.ts docsPaths().ledger."""
    return project_state_root(docs.parent) / "docs" / LEDGER


def repo_root() -> Path:
    """project_root of the process cwd; SystemExit when there is none."""
    root = project_root()
    if root is None:
        raise SystemExit(
            "no project root above the working directory: looked for "
            + ", ".join(ROOT_MARKERS)
            + f"\n`mkdir -p docs/{PRIVATE}` at the project root marks it as one (a git repo needs nothing); then `docs_state.py init` starts project-docs there."
        )
    return root


# --- git runner: git runs where the files live ------------------------------------------------------------------------------------
# A code root on a WSL distro's UNC share (\\wsl.localhost\<d>\..., \\wsl$\<d>\...) runs git inside that distro: Windows git reads every object over 9P
# (`status` 2.2-3.7 s vs 0.14-0.6 s per call), cannot read WSL symlinks and applies the host's core.autocrlf, so it reports clean worktrees `dirty`.
# Tier = capability probe, memoized per distro per process: the root's own path names the distro AND `wsl.exe -d <d> --exec git --version` answers
# rc 0 + `git version`. Never an env var or "is this host WSL". Probe failed -> host tier for the process, recorded (`git_runner`); a failing call on
# the WSL tier is not retried on the host (same VM serves 9P; no mechanism for an exceptional path). `--no-optional-locks` on every call: a read
# never refreshes an index, and a killed call leaves no index.lock.
_PROBES: dict[str, str | None] = {}  # distro -> None (git answers in it) | why not
_PROBE_LOCK = threading.Lock()  # git_state calls git from a thread pool: one probe per distro


def _wsl_share(path: str | os.PathLike) -> re.Match[str] | None:
    """Match of `\\\\wsl.localhost\\<d>` / `\\\\wsl$\\<d>` (either slash) at the start of path: group 1 = the slash, group 2 = the distro."""
    return _WSL_SHARE.match(os.fspath(path))


def to_runner(path: str | os.PathLike) -> str:
    """A Windows path -> the path the root's git runner sees: under a WSL share -> the distro's POSIX path; anything else unchanged. For `-C` only (pathspecs stay relative)."""
    s = os.fspath(path)
    m = _wsl_share(s)
    return (s[m.end():].replace("\\", "/") or "/") if m else s


def to_host(root: str | os.PathLike, path: str) -> str:
    """A POSIX path git printed for root -> the same file seen from Windows, under root's share (distro and slash spelling from root, never from the environment). Any other root or path unchanged.
    Both runners print POSIX for a WSL checkout: worktrees added inside WSL are recorded as /home/..., the WSL runner prints every path so."""
    m = _wsl_share(root)
    if not m or not path.startswith("/") or path.startswith("//"):
        return path
    return m.group(0) + path.replace("/", m.group(1))


# WSL transport: one long-lived `wsl.exe -d <d> --exec sh -c COPROC_LOOP` per distro per process carries every one-shot git call, so a run pays one
# wsl.exe launch (~0.2 s; launches serialize host-wide, ~0.18 s each) + in-VM git (ms) instead of a launch per call. Its first frame is the probe.
# Request: `<n>\n` + n lines of POSIX-sh-quoted command (quoted args may hold newlines; `read` is the one exact reader every sh has, `head -c` is not).
# Reply: `<rc> <stdout bytes> <stderr bytes>\n` + stdout + stderr, captured to temp files first (git output holds NUL: `ls-files -z`). The command
# runs in a subshell: a builtin name or a `cd` in it cannot end or move the loop. EOF on stdin (this process exits) ends the loop and its temp dir.
COPROC_LOOP = r"""t=$(mktemp -d) || exit 1
trap 'rm -rf "$t"' EXIT
trap 'exit 1' HUP INT TERM
while IFS= read -r n; do
  s=
  while [ "$n" -gt 0 ] && IFS= read -r l; do s="$s$l
"; n=$((n - 1)); done
  (eval "$s") >"$t/o" 2>"$t/e" </dev/null
  rc=$?
  printf '%s %s %s\n' "$rc" $(wc -c <"$t/o") $(wc -c <"$t/e")
  cat "$t/o" "$t/e"
done"""
# A frame not back in half the SessionStart hook's budget (hooks/project-state.mjs TOOL_TIMEOUT_MS = 20 s) = a hung coprocess: it is killed and the call
# reruns per-call, with the other half for that rerun. Any one in-VM git call of these tools measured <= 0.6 s, so a live frame never comes near it.
COPROC_FRAME_S = 10
_FRAME_HEAD = re.compile(rb"\d+ +\d+ +\d+\n")  # rc is a sh `$?`: 0-255, never negative

def _sq(b: bytes) -> bytes:
    """POSIX sh single-quoted literal of b: no expansion inside; `'` closes, escapes, reopens."""
    return b"'" + b.replace(b"'", b"'\\''") + b"'"


class _CoprocDead(Exception):
    """The coprocess stopped answering (exited, short or malformed frame, no frame within its deadline). Raised once, by the call that found it."""


class _Coprocess:
    """A shell running COPROC_LOOP over pipes: `run(argv)` = `argv` run in that shell, framed. One caller at a time (git_state calls from a thread pool).
    Dead stays dead: a later `run` returns None and the caller takes the per-call path; nothing restarts it (an exceptional path gets no mechanism)."""

    def __init__(self, argv: list[str], deadline: float = COPROC_FRAME_S):
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)  # OSError: did not start
        self.deadline = deadline
        self.lock = threading.Lock()
        self.dead: str | None = None
        self.junk = b""  # what came instead of a header: a wsl.exe that failed prints its UTF-16 reason there

    def run(self, argv: list[str], stdin: bytes | None = None) -> tuple[int, bytes, bytes] | None:
        cmd = b" ".join(_sq(a.encode("utf-8")) for a in argv)
        if stdin is not None:
            cmd = b"printf %s " + _sq(stdin) + b" | " + cmd  # pipeline rc = the last command's
        with self.lock:
            if self.dead is not None:
                return None
            hung: list[bool] = []
            timer = threading.Timer(self.deadline, lambda: hung.append(True) or self.proc.kill())
            timer.start()
            try:
                self.proc.stdin.write(b"%d\n%s\n" % (cmd.count(b"\n") + 1, cmd))
                self.proc.stdin.flush()
                head = self.proc.stdout.readline()
                if not _FRAME_HEAD.fullmatch(head):
                    self.junk = head
                    raise ValueError(f"bad header {head[:40]!r}" if head else "output closed")
                rc, n_out, n_err = map(int, head.split())
                out, err = self.proc.stdout.read(n_out), self.proc.stdout.read(n_err)
                if (len(out), len(err)) != (n_out, n_err):
                    raise ValueError(f"short frame ({len(out) + len(err)} of {n_out + n_err} bytes)")
            except (OSError, ValueError) as e:
                self.dead = f"no frame in {self.deadline:g} s" if hung else str(e) if isinstance(e, ValueError) else f"pipe failed ({e})"
                if self.proc.poll() is None:
                    self.proc.kill()
                try:  # a failed flush leaves the frame in stdin's buffer: closed here (raw fd closed even though the flush raises), else GC re-flushes it into the dead pipe -> `Exception ignored ... OSError` on stderr
                    self.proc.stdin.close()
                except OSError:
                    pass
                raise _CoprocDead(self.dead) from e
            finally:
                timer.cancel()
            return rc, out, err


_COPROCS: dict[str, _Coprocess] = {}  # distro -> its live coprocess (set by a successful probe)


def _runner_git(root: str | os.PathLike, args: tuple[str, ...]) -> list[str]:
    """`git ARGS` for root as the WSL runner runs it: POSIX `-C`, no safe.directory (the distro user owns the checkout)."""
    return ["git", "-C", to_runner(root), "--no-optional-locks", *args]


def _probe_wsl(distro: str) -> str | None:
    """None when `git --version` answers inside distro through a fresh coprocess (kept in _COPROCS), else why not.
    rc and text both: a missing distro answers rc -1 with UTF-16 text on stdout, which arrives as a malformed header."""
    try:
        co = _Coprocess(["wsl.exe", "-d", distro, "--exec", "sh", "-c", COPROC_LOOP])
    except OSError as e:
        return f"wsl.exe did not start ({e})"
    try:
        rc, out, err = co.run(["git", "--version"])
    except _CoprocDead as e:
        text = (co.junk + co.proc.stdout.read()).replace(b"\0", b"").decode("utf-8", "replace").strip()
        return f"rc {co.proc.wait()}" + (f": {text[:120]}" if text else f" ({e})")
    if rc == 0 and out.startswith(b"git version"):
        _COPROCS[distro] = co
        return None
    co.proc.stdin.close()
    co.proc.wait()
    text = (out or err).decode("utf-8", "replace").strip()
    return f"rc {rc}" + (f": {text[:120]}" if text else "")


def git_runner(root: str | os.PathLike) -> tuple[str, str | None]:
    """(runner, fallback) for root: ("wsl:<distro>", None) | ("host", None) | ("host", why the WSL probe failed) for a WSL root that fell back."""
    m = _wsl_share(root)
    if not m:
        return "host", None
    distro = m.group(2)
    with _PROBE_LOCK:
        if distro not in _PROBES:
            _PROBES[distro] = _probe_wsl(distro)
        why = _PROBES[distro]
    return ("host", why) if why else (f"wsl:{distro}", None)


def _git_argv(root: Path, *args: str) -> list[str]:
    """argv of `git ARGS` run in root by its runner (`git_runner`).
    WSL: `wsl.exe -d <d> --exec git -C <posix>` (`--exec`: no shell, args arrive verbatim; the distro user owns the checkout, so no safe.directory).
    Host: `git -C root` with `safe.directory=root` for this call only: Windows git refuses a checkout another user owns (a WSL share: rc 128, dubious ownership) unless its own path is listed; no config is written."""
    runner, _ = git_runner(root)
    if runner != "host":
        return ["wsl.exe", "-d", runner.removeprefix("wsl:"), "--exec", *_runner_git(root, args)]
    return ["git", "-C", str(root), "-c", f"safe.directory={root}", "--no-optional-locks", *args]


def _git_run(root: Path, *args: str, stdin: bytes | None = None) -> subprocess.CompletedProcess[bytes]:
    """`git ARGS` in root, bytes in and out; OSError when the runner cannot start. The one entry: every one-shot git call goes through here.
    WSL tier: through the distro's coprocess; none live (probe stubbed, or it died / hung: one stderr line) -> one `wsl.exe` for this call, as `_git_argv`."""
    runner, _ = git_runner(root)
    co = _COPROCS.get(runner.removeprefix("wsl:")) if runner != "host" else None
    if co is not None:
        argv = _runner_git(root, args)
        try:
            framed = co.run(argv, stdin)
        except _CoprocDead as e:
            print(f"git coprocess {runner} stopped ({e}); later git calls start one wsl.exe each", file=sys.stderr)
            framed = None
        if framed is not None:
            return subprocess.CompletedProcess(argv, *framed)
    return subprocess.run(_git_argv(root, *args), input=stdin, capture_output=True)


def _text(b: bytes) -> str:
    """UTF-8 (replace) with universal newlines: what text-mode subprocess gave before the transport went bytes."""
    return b.decode("utf-8", "replace").replace("\r\n", "\n").replace("\r", "\n")


def _git_text(root: Path, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess[str] | None:
    """Text-mode `git -C root ...`; None when git cannot start. quotePath off: names come back raw, not C-quoted. stdin goes as UTF-8 with `\\n` (a WSL git keeps a `\\r`)."""
    try:
        done = _git_run(root, "-c", "core.quotePath=false", "--literal-pathspecs", *args, stdin=None if stdin is None else stdin.encode("utf-8"))
    except OSError:
        return None
    return subprocess.CompletedProcess(done.args, done.returncode, _text(done.stdout), _text(done.stderr))


def _checkout_fault(root: Path, detail: str) -> None:
    """git could not answer for root. `.git` present: a checkout git cannot read is fatal -- a walk would sweep what git excludes, an empty answer would hide what git lists. No .git: returns, and the caller takes its no-git answer."""
    if (root / ".git").exists():
        raise SystemExit(f"git cannot read the checkout {root}: {detail}")


def git(root: Path, *args: str, stdin: str | None = None) -> str | None:
    """stdout of `git -C root ...` (literal pathspecs, unquoted paths); None when git is absent, root is no work tree, or the command fails. None is a probe's answer (`cat-file -e` of an unknown rev), so this never raises; a listing a tool depends on goes through `git_checkout`."""
    done = _git_text(root, *args, stdin=stdin)
    return done.stdout if done is not None and done.returncode == 0 else None


def git_checkout(root: Path, *args: str) -> str | None:
    """`git()` for an answer a tool depends on: git fails in a dir holding `.git` -> SystemExit (`_checkout_fault`). None only outside git, where the caller takes its no-git answer."""
    done = _git_text(root, *args)
    if done is not None and done.returncode == 0:
        return done.stdout
    _checkout_fault(root, done.stderr.strip() if done is not None else "git did not start")
    return None


def repo_top(d: Path) -> Path | None:
    """Work-tree root git finds for d: the nearest `.git` (dir or file) at or above d; None outside git. Walks the filesystem, so a batch
    asks git once per repo, not once per directory."""
    return next((a for a in (d, *d.parents) if (a / ".git").exists()), None)


def git_batch(top: Path, *args: str) -> bytes | None:
    """Raw stdout of one batched `git -C top ARGS` (pass `-z`; pathspecs literal); None when git fails or cannot start."""
    try:
        done = _git_run(top, "-c", "core.quotePath=false", "--literal-pathspecs", *args)
    except OSError:
        return None
    return done.stdout if done.returncode == 0 else None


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
# include. `.agents` is the house location for agent tools, not a project quirk.
# `docs/` is pruned because the notes tree lives inside it: mirroring it would mirror itself.
#
# In a git work tree the candidate set is what git considers the project -- tracked + untracked-not-ignored -- plus every
# ignored tree whose own path has a kept dot-dir (`.agents/` is a private repo, ignored by the code repo, yet is exactly what must be swept).
# Name rules alone scanned gitignored data: on one repo 212 of 223 "tools" were copies under `private/` (lab runs, pilots), 33 s a run.
# An ignored tree is reported collapsed (`private/`), so a `.agent` nested *inside* one is not seen -- the house location is never there.
# Outside git there is nothing to ask, so the name-rule walk is the whole rule. A .git that git cannot read is a fault, never a walk (_checkout_fault).
DOT_DIRS_KEPT = {".agents"}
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
    """Files git considers the project, plus ignored kept-dot-dir trees walked by name rules. None outside git (no .git, git refuses it): the name rules are then the whole rule. A .git git cannot read raises (`_checkout_fault`)."""

    def ls(*args: str) -> list[str] | None:
        try:
            done = _git_run(repo, "ls-files", "-z", *args)
        except OSError as e:
            _checkout_fault(repo, str(e))
            return None
        if done.returncode != 0:
            _checkout_fault(repo, done.stderr.decode("utf-8", "replace").strip())
            return None
        return [p for p in done.stdout.decode("utf-8", "replace").split("\0") if p]

    listed = ls("--cached", "--others", "--exclude-standard")
    if listed is None:
        return None
    out = [repo / p for p in listed]
    for ignored in ls("--others", "--ignored", "--exclude-standard", "--directory") or []:
        if ignored.endswith("/") and DOT_DIRS_KEPT & set(ignored.rstrip("/").split("/")):
            _walk(repo / ignored.rstrip("/"), out)
    return out


def project_files(repo: Path) -> list[Path]:
    """Every file the project holds, any suffix: git's candidate set (or the name-rule walk outside git), name rules applied, present on disk. code_files filters it by suffix."""
    candidates = _git_paths(repo)
    if candidates is None:
        candidates = []
        _walk(repo, candidates)
    return sorted({p for p in candidates if _kept(rel_posix(p, repo).split("/")[:-1]) and p.is_file()})  # is_file: --cached still lists a file deleted in the work tree


def code_files(repo: Path, *, suffixes: tuple[str, ...] = (".py",), skip_dunder_init: bool = True) -> list[Path]:
    """Every source file in the project that could be annotated or inventoried, by suffix.

    One rule, because two walkers disagreeing about which files count is how a file ends up in a place nothing sweeps. `notes-stop.mjs` carries the same rule in JavaScript and says so -- a hook cannot import this.
    Which suffixes count is the caller's: the inventory wants `.py` only, the notes tool asks every language backend it has.
    """
    return [p for p in project_files(repo) if p.suffix in suffixes and not (skip_dunder_init and p.name == "__init__.py")]


# --- module mirror (layout v3): reference/<code path>/ mirrors the code tree; the doc's path is the binding, no field -------------------
# `reference/<a>/<b>/README.md` covers code dir `<a>/<b>/` and its subtree (`reference/README.md`: the whole repo); `reference/<a>/<b>/<stem>.md`
# covers the files directly in `<a>/<b>/` whose stem (name up to its first dot) is `<stem>` or starts `<stem>_` (route.py, route_model.py).
# Markdown code files (SKILL.md, references/*.md) have no stem: covered by their dir README only (req:107).
# `evidence/` at any depth is data a study produced, never a code dir. Code side of the size bound (module-size) excludes tests, vendored and generated
# files (module_exclusion).
REFERENCE = f"{PRIVATE}/reference"
EVIDENCE_DIR = "evidence"
README = "README.md"


@dataclass(frozen=True)
class Module:
    dir: str  # code-root-relative posix dir; "" = the repo root
    stem: str | None = None  # None = the dir's README: the whole subtree

    @property
    def label(self) -> str:
        """`dir/` for a README module, `dir/stem*` for a stem group; `./` for the root."""
        base = f"{self.dir}/" if self.dir else "./"
        return base if self.stem is None else f"{base if self.dir else ''}{self.stem}*"

    @property
    def doc(self) -> str:
        """Docs-relative path of the module's doc."""
        return "/".join(p for p in (REFERENCE, self.dir, f"{self.stem}.md" if self.stem else README) if p)

    def covers(self, rel: str) -> bool:
        """`rel`: code-root-relative posix file path."""
        d, _, name = rel.rpartition("/")
        if self.stem is None:
            return not self.dir or d == self.dir or d.startswith(self.dir + "/")
        return d == self.dir and in_stem_group(name, self.stem)


def file_stem(name: str) -> str:
    """Name up to its first dot: `route_model.py` -> `route_model`, `a.test.mjs` -> `a`; a dotfile -> ''."""
    return name.split(".", 1)[0]


def group_stem(name: str) -> str:
    """Stem a file joins a stem group by: file_stem, '' for markdown (req:107: a .md file counts for its dir README, never its own stem doc)."""
    return "" if name.lower().endswith(".md") else file_stem(name)


def in_stem_group(name: str, stem: str) -> bool:
    s = group_stem(name)
    return bool(s) and (s == stem or s.startswith(stem + "_"))


def module_of_doc(rel: str) -> Module | None:
    """Docs-relative doc -> the code module its path binds; None outside REFERENCE, under an `evidence/` dir, or not markdown."""
    if not rel.startswith(REFERENCE + "/") or not rel.endswith(".md"):
        return None
    *dirs, name = rel[len(REFERENCE) + 1:].split("/")
    if EVIDENCE_DIR in dirs:
        return None
    return Module("/".join(dirs), None if name == README else name[:-3])


# Q2 (manager 2026-12-07, req:96): the code side of the bound counts what a maintainer writes. Each class is recognised without a repo path:
# tests = a dir component in TEST_DIRS or a file name TEST_FILE matches (the test runners' own discovery conventions);
# vendored = a dir component in VENDOR_DIRS (GitHub Linguist's vendor names), generated = GENERATED_MARK in the first GENERATED_HEAD lines
# (Go `Code generated ... DO NOT EDIT.`, `@generated`); the git attributes `linguist-vendored` / `linguist-generated` override both ways
# (set -> excluded, unset/false -> counted), the convention GitHub reads; `module-exclude: <glob>` lines in docs/.agent/.project-docs name
# the rest (a hand-written string table, a repo's own test-runner name): `dir/` = that subtree, else fnmatch with `*` crossing `/`.
TEST_DIRS = frozenset({"test", "tests", "__tests__", "testdata"})
TEST_FILE = re.compile(r"^(?:test_.*|.*_test\..*|.*\.(?:test|spec)\..*|conftest\.py)$")
VENDOR_DIRS = frozenset({"vendor", "vendored", "third_party", "third-party", "node_modules"})
GENERATED_MARK = re.compile(r"@generated\b|DO NOT EDIT")
GENERATED_HEAD = 5
MODULE_EXCLUDE_LINE = re.compile(r"^module-exclude:\s*(\S+)$", re.I)
# req:107 (manager 2026-12-07): `module-stem-min: <chars>` = stem size floor; a stem group under it gets no module of its own, its chars count in
# the dir README's subtree. 0 (unset) = every group.
MODULE_STEM_MIN_LINE = re.compile(r"^module-stem-min:\s*(\d+)$", re.I)
_LINGUIST = ("linguist-vendored", "linguist-generated")


def module_excludes(docs: Path) -> list[str]:
    """`module-exclude:` values of docs/.agent/.project-docs, as written."""
    return [m.group(1) for line in setting_lines(docs / OPT_IN) if (m := MODULE_EXCLUDE_LINE.match(line))]


def module_stem_min(docs: Path) -> int:
    """`module-stem-min:` of docs/.agent/.project-docs (last line wins); 0 when unset."""
    found = [int(m.group(1)) for line in setting_lines(docs / OPT_IN) if (m := MODULE_STEM_MIN_LINE.match(line))]
    return found[-1] if found else 0


def _setting_hit(rel: str, globs: list[str]) -> str | None:
    import fnmatch

    return next((g for g in globs if (rel.startswith(g) if g.endswith("/") else fnmatch.fnmatchcase(rel, g))), None)


def _attributes(code: Path, rels: list[str]) -> dict[str, dict[str, str]]:
    """rel -> {attr: value} for the linguist attributes a .gitattributes sets (`set`, `unset`, `true`, `false`...); one batched `check-attr`; {} outside git."""
    if not rels:
        return {}
    out = git(code, "check-attr", "-z", "--stdin", *_LINGUIST, stdin="\0".join(rels) + "\0") if (code / ".git").exists() else None
    fields = (out or "").split("\0")
    found: dict[str, dict[str, str]] = {}
    for i in range(0, len(fields) - 2, 3):
        path, attr, value = fields[i:i + 3]
        if value != "unspecified":
            found.setdefault(path, {})[attr] = value
    return found


def module_exclusion(rel: str, head: str, attrs: dict[str, str], globs: list[str]) -> str | None:
    """Why `rel` (code-root-relative) is outside the code side of the bound -- `setting <glob>`, `test`, `vendored`, `generated` -- or None. `head` = its first lines."""
    if (g := _setting_hit(rel, globs)) is not None:
        return f"setting {g}"
    *dirs, name = rel.split("/")
    if set(dirs) & TEST_DIRS or TEST_FILE.match(name):
        return "test"
    for attr, why in zip(_LINGUIST, ("vendored", "generated")):
        value = attrs.get(attr)
        if value is not None:
            if value in ("set", "true"):
                return why
            return None  # explicitly counted: overrides the name and header rules
    if set(dirs) & VENDOR_DIRS:
        return "vendored"
    if GENERATED_MARK.search(head):
        return "generated"
    return None


@dataclass(frozen=True)
class CodeFile:
    rel: str  # code-root-relative posix
    chars: int  # characters, line endings normalised to \n
    excluded: str | None  # module_exclusion reason; None = counted


_MODULE_CODE: dict[tuple[Path, Path], list[CodeFile]] = {}


def module_code(code: Path, docs: Path) -> list[CodeFile]:
    """Every text file of the code root (project_files: tracked + untracked-not-ignored, name rules), with its size and exclusion. A file that is not UTF-8 or holds a NUL is binary: skipped.
    Read once per process per (code, docs): drift and drain_next both ask in one `show` (1.4 s each on a loaded host, 2026-12-09); the tools are one-shot."""
    key = (code, docs)
    if key not in _MODULE_CODE:
        _MODULE_CODE[key] = _module_code(code, docs)
    return _MODULE_CODE[key]


def _module_code(code: Path, docs: Path) -> list[CodeFile]:
    files: list[tuple[str, str]] = []
    for p in project_files(code):
        try:
            text = p.read_bytes().decode("utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if "\0" in text:
            continue
        files.append((rel_posix(p, code), text.replace("\r\n", "\n")))
    attrs = _attributes(code, [rel for rel, _ in files])
    globs = module_excludes(docs)
    return [CodeFile(rel, len(text), module_exclusion(rel, "\n".join(text.split("\n", GENERATED_HEAD)[:GENERATED_HEAD]), attrs.get(rel, {}), globs))
            for rel, text in files]


def module_chars(m: Module, files: list[CodeFile]) -> int:
    """Characters of the counted files `m` covers: the code side of the module-size bound."""
    return sum(f.chars for f in files if f.excluded is None and m.covers(f.rel))


# --- code root (S3) and notes key (S5b): which checkout a source file belongs to, and the key its notes sit under -----------------
# _place(base, root, f) (S5c): the one resolver, twin of placeOf in lib/paths.ts. ("code" | "project", checkout) | "unreadable-gitdir" | "foreign". Same rules as there.
# code_key(project, file) -> {"checkout", "rel"} for role "code" (a file in the code root or a worktree of it; rel relative to its checkout); else "not-a-source" | "no-code-root" | "unreadable-gitdir" | "foreign".
# JS twin: codeKey in lib/paths.ts; test_parity.py holds both equal. Same rules as canonPath there.
# index_key(project, file) -> {"key", "checkout"}: `@code/<rel>` for role "code" when the code root is not the project; project-relative otherwise. JS twin: indexKey.
_WSL_HOST_NAME = r"wsl(?:\.localhost|\$)"  # WSL's UNC host, either spelling: the one definition of "a WSL share" (JS twin in lib/paths.ts)
_WSL_HOST = re.compile(_WSL_HOST_NAME + "$", re.IGNORECASE)
_WSL_SHARE = re.compile(r"([\\/])\1" + _WSL_HOST_NAME + r"\1([^\\/]+)", re.IGNORECASE)  # one distro's root share, raw or canonical spelling
_ABS = re.compile(r"(?:[A-Za-z]:)?[\\/]")
_DRIVE = re.compile(r"[A-Za-z]:(?:/|$)")
_ROOT = re.compile(r"/|[A-Z]:/|//[^/]+(?:/[^/]+)?")  # a canonical root, fullmatch


def _segs(parts: list[str], rooted: bool) -> list[str]:
    """`.` and empty dropped; `..` climbs only inside the path: a rooted path stops at its root, a relative one keeps leading `..`."""
    out: list[str] = []
    for x in parts:
        if x in ("", "."):
            continue
        if x != "..":
            out.append(x)
        elif out and out[-1] != "..":
            out.pop()
        elif not rooted:
            out.append("..")
    return out


def canon_path(p: str | os.PathLike) -> str:
    """Comparison key: forward slashes, no `.`/`..`/empty segments; UNC host lower-cased, wsl$ = wsl.localhost, WSL distro lower-cased, rest case-sensitive; drive letter upper-cased."""
    s = os.fspath(p).replace("\\", "/")
    if s.startswith("//"):
        parts = s[2:].split("/")
        host = parts[0]
        share = parts[1] if len(parts) > 1 else ""
        wsl = _WSL_HOST.match(host) is not None
        head = "//" + ("wsl.localhost" if wsl else host.lower())
        if share:
            head += "/" + (share.lower() if wsl else share)
        out = _segs(parts[2:], rooted=True)
        return head + "/" + "/".join(out) if out else head
    if _DRIVE.match(s):
        return s[0].upper() + ":/" + "/".join(_segs(s[2:].split("/"), rooted=True))
    if s.startswith("/"):
        return "/" + "/".join(_segs(s[1:].split("/"), rooted=True))
    return "/".join(_segs(s.split("/"), rooted=False))


def _absolute(base: str, p: str) -> str:
    return p if _ABS.match(p) else f"{base}/{p}"


def _child(d: str, name: str) -> str:
    return d + name if d.endswith("/") else f"{d}/{name}"


def _under(f: str, d: str) -> bool:
    """f is d or below it (canonical paths)."""
    return f == d or f.startswith(d if d.endswith("/") else d + "/")


def _parent(c: str) -> str | None:
    """Parent of a canonical dir; None at its root."""
    if _ROOT.fullmatch(c):
        return None
    p = c[: c.rfind("/")]
    if p == "":
        return "/"
    if re.fullmatch(r"[A-Z]:", p):
        return p + "/"
    return p


def gitdir_target(raw: str, d: str) -> str | None:
    """The gitdir a .git file names, canonical, from its checkout dir d (canonical). POSIX: as is in a native checkout, under the distro in a WSL checkout; else None (cannot map)."""
    s = raw.replace("\\", "/")
    if s.startswith("//") or re.match(r"[A-Za-z]:/", s):
        return canon_path(s)
    if s.startswith("/"):
        distro = _wsl_share(d)
        if distro:
            return canon_path(distro.group(0) + s)
        return canon_path(s) if d.startswith("/") and not d.startswith("//") else None
    return canon_path(f"{d}/{s}")


@functools.cache
def _common_dir(d: str) -> str | None:
    """Canonical git common dir of the checkout at d: its .git dir, or the gitdir a .git file names reduced to the common dir above worktrees/<name>.
    Realpath'd: the repo's identity, whatever alias d or the gitdir line uses (8.3 RUNNER~1, /var -> /private/var; git writes its own realpath).
    None: missing, unreadable, no gitdir line, or not a dir."""
    dotgit = _child(d, ".git")
    if os.path.isdir(dotgit):
        return canon_path(os.path.realpath(dotgit))
    try:
        with open(dotgit, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return None
    m = re.search(r"^gitdir:[ \t]*(.*?)[ \t\r]*$", text, re.M)
    target = gitdir_target(m.group(1), d) if m and m.group(1) else None
    if target is None or not os.path.isdir(target):
        return None
    target = canon_path(os.path.realpath(target))
    up = _parent(target)
    return _parent(up) if up is not None and up.rsplit("/", 1)[-1] == "worktrees" else target


@functools.cache
def _nearest_checkout_dir(d: str, bound: str | None) -> str | None:
    if os.path.exists(_child(d, ".git")):
        return d
    if d == bound:
        return None
    up = _parent(d)
    return None if up is None else _nearest_checkout_dir(up, bound)


def _nearest_checkout(f: str, bound: str | None = None) -> str | None:
    """Nearest dir at or above f's dir that holds .git (dir or file); None when none. bound: the walk stops after it (inclusive). The first .git is the answer, readable or not."""
    d = _parent(f)
    return None if d is None else _nearest_checkout_dir(d, bound)


def _declared_code_root(project) -> str | None:
    """First non-comment line of docs/.agent/.code-root; None when the file is absent or holds no entry."""
    declared = f"{os.fspath(project)}/docs/{CODE_ROOT}"
    if not os.path.exists(declared):
        return None
    with open(declared, encoding="utf-8") as f:
        lines = [ln.strip() for ln in f.read().split("\n")]
    return next((ln for ln in lines if ln and not ln.startswith("#")), None)


def code_root(project: Path, flag: str | None) -> Path:
    """The code checkout the docs cite: `flag` (--code-root, relative to cwd like any CLI path: `--code-root .` in a worktree = that worktree), else docs/.agent/.code-root (relative to the project), else the project."""
    if flag is not None:
        return Path(flag).resolve()
    entry = _declared_code_root(project)
    return (project / entry).resolve() if entry else project


@functools.cache
def _code_root_of(base: str) -> str | None:
    """Canonical code root of the project at base: the checkout .code-root names, else base. None: none declared and base holds no .git."""
    entry = _declared_code_root(base)
    if entry is None:
        return base if os.path.exists(_child(base, ".git")) else None
    return canon_path(_absolute(base, entry))


def _rel(f: str, d: str) -> str:
    """Canonical f below canonical dir d."""
    return f[len(d) + (0 if d.endswith("/") else 1):]


def _place(base: str, root: str, f: str) -> tuple[str, str] | str:
    """(base, root, f) -> ("code" | "project", checkout) | "unreadable-gitdir" | "foreign". S5c: the project's own checkout never reads root's gitdir."""
    checkout = _nearest_checkout(f, base if _under(f, base) else None)
    if checkout is None:
        return "unreadable-gitdir" if _under(f, root) and _common_dir(root) is None else "foreign"
    if checkout == base:
        if root != base:
            return ("project", checkout)
        return "unreadable-gitdir" if _common_dir(base) is None else ("code", checkout)
    common = _common_dir(checkout)
    if common is None:
        return "unreadable-gitdir"
    root_common = _common_dir(root)
    if root_common is not None and root_common == common:
        return ("code", checkout)
    if common == _common_dir(base):
        return ("project", checkout)
    return "unreadable-gitdir" if root_common is None else "foreign"


def code_key(project: Path | str | None, file: Path | str) -> dict[str, str] | str:
    """(project, file) -> {"checkout", "rel"} for a file in the project's code root or a worktree of it; else a reason (see the section header)."""
    if not os.fspath(file).endswith(tuple(source_suffixes())):
        return "not-a-source"
    if project is None:
        return "no-code-root"
    base = canon_path(project)
    root = _code_root_of(base)
    if root is None:
        return "no-code-root"
    f = canon_path(_absolute(base, os.fspath(file)))
    placed = _place(base, root, f)
    if isinstance(placed, str):
        return placed
    role, checkout = placed
    if role == "project":
        return "foreign"  # the project's own checkout is not the code root's, even when both share one repo (S5c)
    return {"checkout": checkout, "rel": _rel(f, checkout)}


def index_key(project: Path | str | None, file: Path | str) -> dict[str, str] | str:
    """(project, file) -> {"key", "checkout"}: the file's notes key (section header); else "unreadable-gitdir" | "unmapped" | "not-a-source". Python twin of indexKey."""
    if not os.fspath(file).endswith(tuple(source_suffixes())):
        return "not-a-source"
    if project is None:
        return "unmapped"
    base = canon_path(project)
    f = canon_path(_absolute(base, os.fspath(file)))
    root = _code_root_of(base)
    placed = "foreign" if root is None else _place(base, root, f)  # no code root declared, no .git: no checkout can be the project's
    if placed == "unreadable-gitdir":
        return placed
    if isinstance(placed, tuple):
        role, checkout = placed
        key = f"{CODE_PREFIX}/{_rel(f, checkout)}" if role == "code" and root != base else _rel(f, checkout)
        return {"key": key, "checkout": checkout}
    return {"key": _rel(f, base), "checkout": base} if _under(f, base) else "unmapped"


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
NODES_LINE = re.compile(r"^Nodes:[ \t]*(.*)$", re.M)  # brief line 3: `Nodes: <item id> [<context ids>...]`, separated by spaces and/or commas
NODES_SEP = re.compile(r"[\s,]+")  # = lib/dispatch-log.ts NODES_SEP; a comma is never part of an id (`a#V8b, b#L11` once stored `a#V8b,`)


def brief_nodes(text: str) -> list[str]:
    """Node ids on the brief's `Nodes:` line, in order (first = work item); [] when there is no such line."""
    m = NODES_LINE.search(text)
    return [n for n in NODES_SEP.split(m.group(1)) if n] if m else []


def running_dispatches(rows: list[dict]) -> dict[str, dict]:
    """id -> dispatch row for each dispatch with no `report` row (any status); a re-dispatch of the id replaces the row."""
    reported = {r.get("id") for r in rows if r.get("t") == "report"}
    return {r.get("id"): r for r in rows if r.get("t") == "dispatch" and r.get("id") not in reported}


def dispatch_nodes(row: dict) -> list[str]:
    """Nodes of a ledger `dispatch` row, split as `brief_nodes` splits: rows written before the comma split hold `a#V8b,`; normalised on read, the ledger stays append-only."""
    nodes = row.get("nodes")
    return [n for raw in nodes if isinstance(raw, str) for n in NODES_SEP.split(raw) if n] if isinstance(nodes, list) else []


# Item state: one `State: <value>` line inside an id'd section (the section is the item); the value grammar is this table, the only place it is written.
# keyword -> fullmatch regex of the argument after the keyword, None = no argument.
STATE_VALUES: dict[str, str | None] = {
    "queued": None,
    "held": r"\S.*",  # <blocker>
    "ask": r"\S.*",  # <question; options at X>
    "manager": r"\S.*",  # <action owed by the manager>
    "dropped": r"\d{4}-\d{2}-\d{2} \S.*",  # <date> <why>
}
STATE_LINE = re.compile(r"^State:[ \t]*(.*?)[ \t]*$")  # matched per line (fenced blocks are skipped by the caller); group 1 = the value as written
AWAY_MARK = re.compile(r"! AWAY (\d{4}-\d{2}-\d{2}): (\S.*?)[ \t]*$")  # searched per line, anywhere in it; group 2 = `what -- why -- evidence`, not split here
# Head markers read by docs_index and docs_drift. SUPERSEDED: `! SUPERSEDED <date> by <id>` (case-sensitive) or one of the three bold spellings the corpus already has. Three spellings of one concept; normalising them is a separate change, and the gate has to read all three or it under-reports.
SUPERSEDED_MARK = re.compile(r"\*\*\s*SUPERSEDED\b|\*\*Superseded\b|>\s*\*\*Superseded\b|(?-i:!\s+SUPERSEDED\b)", re.I)
UNKNOWN_MARK = re.compile(r"!\s+UNKNOWN\b")  # `! UNKNOWN <date> -- <why>`: the claim is known bad


# Manager requests (`docs_state.py rec`): `req:<n>` is a project-wide id; all mentions (bare or parenthesized) are reference edges, and only ledger rows (or an archived `at` doc) close a request. A message key is `<session id first 8>.<message id first 8 hex>` (lib/sticky.ts `managerMessages`: typed prompt promptId, option answer record uuid, steer source_uuid; the key locates the original message, so a request carries no `src`).
REQ_ID = re.compile(r"(?<![A-Za-z0-9_])req:(\d+)(?![A-Za-z0-9_])")  # reference match searched per line; group 1 = n. Callers blank fenced blocks (`prose(text, spans=False)`), where `req:41` is an example; inline code counts (docs write ids in backticks)
MSG_KEY = re.compile(r"[0-9A-Za-z-]{8}\.[0-9a-f]{8}")  # fullmatch; = lib/sticky.ts MESSAGE_KEY (tests/test_parity.py)

# Seat: a PM's identity = its T3 thread unless that is a delegated child's, else its session id. Rows store the full session id; seat() derives the seat on read. lib/seat.ts is the twin (tests/test_parity.py holds both to one fixture).
SESSION_ENVS = ("CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID")  # ordered per-platform shell session env vars (= lib/platform/index.ts SESSION_ENVS; tests/test_parity.py)
SEAT_UNKNOWN = f"seat: unknown (no {', '.join(SESSION_ENVS)})"  # `rec` prints it on stderr when all are unset: its rows then keep the message keys' 8-char prefix
SESSION_ID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")  # fullmatch; an 8-char key prefix is no session id: a legacy row has no seat
T3_DELEGATED = "thread:delegated-task:"  # = quota_lib.T3_DELEGATED_PREFIX: a delegated child's T3 thread is no seat


def own_session(env: Mapping[str, str] | None = None) -> str | None:
    """The writer's full session id from the first non-empty SESSION_ENVS var; None when all are unset (the caller keeps the legacy 8-char stamp)."""
    src = os.environ if env is None else env
    for name in SESSION_ENVS:
        if val := src.get(name):
            return val
    return None


def seat(session: str | None, log: str | None = None) -> str | None:
    """-> the seat of `session`: the T3 thread of its first session-acct row that carries one, unless that is a delegated child's; else the session id. None for a legacy or absent id. `log`: session-acct.jsonl, default under the state root."""
    if not session or not SESSION_ID.fullmatch(session):
        return None
    rows = _acct_rows(log or os.path.join(_paths.state_root(), "session-acct.jsonl"))
    thread = next((r["thread"] for r in rows if r.get("session_id") == session and isinstance(r.get("thread"), str) and r["thread"]), "")
    return thread if thread and not thread.startswith(T3_DELEGATED) else session


def _acct_rows(path: str) -> list[dict]:
    """session-acct rows in file order; absent file -> none, a torn or non-object line is skipped (the hook appends whole rows)."""
    try:
        text = Path(path).read_text(encoding="utf-8", errors="replace")
    except FileNotFoundError:
        return []
    rows = []
    for line in text.split("\n"):
        try:
            row = json.loads(line) if line.strip() else None
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


LEDGER_LOCK = f"{LEDGER.rpartition('/')[0]}/.ledger.lock"  # docs-relative, next to the ledger; lib/paths.ts DOCS_TABLE.LEDGER_LOCK is the same name
LEDGER_LOCK_WAIT_S = 30  # a holder keeps the lock for one ledger append + a few file replaces (milliseconds); 30 s is slow-disk headroom, not a tuned value


@contextmanager
def ledger_lock(docs: Path):
    """Exclusive lock file LEDGER_LOCK of the corpus at docs, beside ledger_path(docs) (_paths.locked: exclusive create, a lock older than _paths.LOCK_STALE_S is taken over). Every ledger writer takes it, the dispatch hook (lib/lockfile.ts, waits <= 2 s then appends anyway) included."""
    try:
        ledger = ledger_path(docs)
        with _paths.locked(str(ledger), lock=str(ledger.parents[1] / LEDGER_LOCK), wait=LEDGER_LOCK_WAIT_S):
            yield
    except TimeoutError as e:
        raise SystemExit(f"ledger lock busy: {e}")


def now_iso(now: datetime) -> str:
    """The ledger's ts shape (JS `toISOString()`): UTC, milliseconds, `Z`. Owned here so migrations do not import docs_state (its import resolves the project root)."""
    return now.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def read_ledger(path: Path) -> list[dict]:
    """Rows of the ledger JSONL in file order; absent file -> none, a torn or non-object line is skipped (lib/dispatch-log.ts `readLedger` does the same)."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    rows = []
    for line in text.split("\n"):
        try:
            row = json.loads(line) if line.strip() else None
        except ValueError:
            continue
        if isinstance(row, dict):
            rows.append(row)
    return rows


def ledger_node_rows(rows: list[dict], after: Callable[[str, str], str]) -> int:
    """Rewrite each row's `node` / `at` (str) and `nodes` (list) naming a relocated doc or `doc#anchor`, in place. -> fields changed.
    `after(path, anchor)`: repo-relative `docs/...` path + anchor ('' when none) -> the path after the change (docs_move: the moved path; docs_split: `into/<id>.md` for a split section's anchor), the path itself when untouched; the anchor is kept.
    A node is written in any form docs_graph.lookup reads -- docs-relative (`.agent/report/R27.md`), bare (`report/R27.md`, as a brief's `Nodes:` line
    names it) or `docs/`-prefixed -- and keeps its form; a form the new path cannot take (bare, moved out of .agent/) falls back to docs-relative."""
    def mapped(node):
        if not isinstance(node, str):
            return node
        path, sep, anchor = node.partition("#")
        for prefix, cand in (("", f"docs/{path}"), (f"{PRIVATE}/", f"docs/{PRIVATE}/{path}"), ("docs/", path)):
            if not cand.startswith("docs/") or (moved := after(cand, anchor)) == cand:
                continue
            rel = moved[len("docs/"):]
            if prefix == "docs/":
                rel = moved
            elif prefix and rel.startswith(prefix):
                rel = rel[len(prefix):]
            return rel + sep + anchor
        return node
    changed = 0
    for row in rows:
        for key in ("node", "at"):
            if key in row and (new := mapped(row[key])) != row[key]:
                row[key], changed = new, changed + 1
        if isinstance(row.get("nodes"), list):
            new = [mapped(n) for n in row["nodes"]]
            changed += sum(a != b for a, b in zip(new, row["nodes"]))
            row["nodes"] = new
    return changed


def rewrite_ledger_nodes(docs: Path, after: Callable[[str, str], str], *, write: bool) -> int:
    """The ledger's node fields under `docs` through ledger_node_rows. -> fields changed (write False: counted, nothing written).
    From a linked worktree a change is refused (SystemExit), counted or written: the ledger is main's, and the move it would follow is not landed there.
    The ledger is a citation store: a doc tool that relocates a doc or section (docs_move, docs_split) rewrites its rows in place, not an appended `moved` row, so no reader replays a mapping.
    Write: under the ledger lock (every writer, the dispatch hook included, takes it), re-read, rewrite, replace via temp file."""
    ledger = ledger_path(docs)
    if not ledger.is_file():
        return 0
    if project_state_root(docs.parent) != docs.parent and (changed := ledger_node_rows(read_ledger(ledger), after)):
        raise SystemExit(f"{changed} ledger node field(s) cite what this moves, and the ledger is the main checkout's: not from a worktree."
                         " Land this branch first, then move in the main checkout.")
    if not write:
        return ledger_node_rows(read_ledger(ledger), after)
    with ledger_lock(docs):
        rows = read_ledger(ledger)
        changed = ledger_node_rows(rows, after)
        if changed:
            write_doc(ledger, "".join(f"{json.dumps(r, ensure_ascii=False)}\n" for r in rows))
    return changed


def read_doc(path: Path) -> tuple[str, str]:
    """(text with \\n newlines, the file's newline). Every tool that rewrites a file reads it here and hands both to write_doc: tools edit \\n text,
    the file keeps its CRLF or LF. Plain write_text translates \\n to os.linesep -> a Windows run turned 282 LF docs into CRLF whole-file diffs.
    Mixed endings: the majority wins for the whole file. Raises OSError / UnicodeDecodeError like read_text."""
    raw = path.read_bytes().decode("utf-8")
    crlf = raw.count("\r\n")
    return raw.replace("\r\n", "\n"), "\r\n" if crlf and crlf * 2 >= raw.count("\n") else "\n"


def write_doc(path: Path, text: str, newline: str = "\n") -> None:
    """Write \\n text with `newline` (read_doc's second value; a new file: LF, or the endings of the file it was cut from), through a temp file in the
    same directory + os.replace: a reader sees the old file or the new one, never half. Creates missing parent directories."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        text = text.replace("\r\n", "\n")  # a caller's stray CRLF must not become \r\r\n
        tmp.write_bytes((text.replace("\n", newline) if newline != "\n" else text).encode("utf-8"))
        _paths.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def state_problem(value: str) -> str | None:
    """Why a `State:` value is not in the STATE_VALUES grammar; None when it is."""
    keyword, _, arg = value.partition(" ")
    if keyword not in STATE_VALUES:
        return f"unknown state `{keyword}`; known: {', '.join(STATE_VALUES)}"
    pattern = STATE_VALUES[keyword]
    if pattern is None:
        return f"`{keyword}` takes no argument" if arg.strip() else None
    return None if re.fullmatch(pattern, arg.strip()) else f"`{keyword}` argument must match `{pattern}`"


# Two different things, and conflating them buried the real hits under 26 false ones. A
# markdown link is a path and must resolve from the citing file's directory; a backticked
# mention is usually conversational ("see `PLAN.md`") and resolves by basename anywhere, since
# `PLAN.md`, `README.md` and `EVIDENCE.md` each name six or more files in a tree this size.
MD_HREF = re.compile(r"\]\(([A-Za-z0-9_./-]+\.md)(?:#[^)]*)?\)")
MD_MENTION = re.compile(r"`([A-Za-z0-9_./-]+\.md)`")
FRONTMATTER = re.compile(r"\A---\n(.*?)\n---\n", re.S)
_FLOW_MAP = re.compile(r"^\{(.*)\}$")
# Graph frontmatter (docs_graph reads, docs_frontmatter writes): a `relations:` type is a free lowercase word. Scalars that already name
# another doc are read as relation edges themselves, so `relations:` never carries them (or an edge type) under a second name.
RELATION_TYPE = re.compile(r"[a-z][a-z0-9_-]*")
FIELD_RELATIONS = ("superseded_by", "derived_from")
RELATION_RESERVED = frozenset({*FIELD_RELATIONS, "parent", "link", "mention", "cites"})


def frontmatter(text: str) -> dict[str, str | list]:
    """The frontmatter block: flat `key: value` scalars, plus one list form (`relations:`) whose items are `- {type: a, to: b}` or `- type: a` + indented `to: b`.

    Tolerant: a line it cannot read is skipped, a list item it cannot read is kept as its raw string; the caller judges entries (the graph reports them).
    """
    m = FRONTMATTER.match(text.replace("\r\n", "\n"))
    if not m:
        return {}
    out: dict[str, str | list] = {}
    key = None  # the list being filled, if any
    for line in m.group(1).splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if key and line[:1] in " \t-":
            items = out[key]
            assert isinstance(items, list)
            if stripped.startswith("- "):
                body = stripped[2:].strip()
                flow = _FLOW_MAP.match(body)
                if flow:
                    items.append({k.strip(): v.strip() for k, _, v in (p.partition(":") for p in flow.group(1).split(",")) if _})
                elif ":" in body:
                    k, _, v = body.partition(":")
                    items.append({k.strip(): v.strip()})
                else:
                    items.append(body)
            elif ":" in stripped and items and isinstance(items[-1], dict):
                k, _, v = stripped.partition(":")
                items[-1][k.strip()] = v.strip()
            continue
        k, sep, v = line.partition(":")
        if not sep:
            continue
        key = None
        if v.strip():
            out[k.strip()] = v.strip()
        else:
            key = k.strip()
            out[key] = []
    return out


# --- leak predicate: one direction, public -> private -------------------------------------
# A path naming the private half: any path-shaped token with a `.agent/` segment. A link or backtick that
# resolves under docs/.agent/ necessarily spells the segment, so the literal is the whole test, and it also
# catches prose (`see .agent/plan/x.md`).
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


# --- code citations: doc -> code ----------------------------------------------------------
# Two forms, one result type. A link `[label](path)` / `[label](path#Symbol)` is a declared citation: path code-root-relative
# POSIX, fragment = qualified name inside the file (a symbol key survives edits elsewhere in the file). A line fragment
# (`path#12`, `path#12-20`) is refused: one inserted line shifts every later one. A backticked path with a `/` (`src/a.c`,
# `src/a.c:12`, `src/a.c#Sym`, `src/kb.c/.h` = both files) is a mention: a guess that it names code, so an absent path never
# in history is silent for it. `.md` targets, URLs, anchors, `..` and absolute paths are never citations.
_FENCE = re.compile(r"^( {0,3})(`{3,}|~{3,}).*?^\1\2[`~]*[ \t]*$", re.M | re.S)
_CODE_SPAN = re.compile(r"(`+)(?!`).+?(?<!`)\1", re.S)
_CITE_LINK = re.compile(r"(?<!!)\[([^\]\n]+)\]\(")  # up to the destination: `_destination` reads that
_LINE_FRAGMENT = re.compile(r"[1-9]\d*(?:-[1-9]\d*)?")
# A symbol = the part of a note key after `#`, in every language's spelling: `K.g`, `run(int,String)`, `Type<Trait>.name`, `m!`, `Type.$field`, `f[cfg(unix)]`, a Rust self type `&T`, `*constT`, `(A,B)`, `[T;4]`.
# Never starts with a digit (`#12` is a line) or `<` (`#<name>` in prose is a placeholder).
_SYMBOL = r"(?:[^\W\d]|[$&*(\[])[^\s`]*"
_CITE_MENTION = re.compile(rf"`(?:\./)?([A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+)(?:#({_SYMBOL})|:[^`]*)?`")
_SIBLING_EXT = re.compile(r"^(.+?)(\.[A-Za-z0-9]+)((?:/\.[A-Za-z0-9]+)+)$")


@dataclass(frozen=True)
class Citation:
    path: str  # code-root-relative POSIX
    symbol: str | None  # None = whole file
    form: str  # link | mention
    line: int  # 1-based line in the doc
    refused: bool = False  # line-number fragment


def _citable(path: str) -> bool:
    parts = path.split("/")
    return (bool(path) and "\\" not in path and ":" not in path and not path.startswith("/") and ".." not in parts
            and "." not in parts and not path.endswith(".md") and "" not in parts)


def _destination(text: str, start: int) -> int | None:
    """End of the link destination opening at `start`: the `)` closing the link, parentheses inside pairing up as in CommonMark (`#run(int)`, `#f[cfg(all(a,b))]`). None: empty, or whitespace first."""
    depth = 0
    for i in range(start, len(text)):
        c = text[i]
        if c.isspace():
            return None
        if c == "(":
            depth += 1
        elif c == ")":
            if not depth:
                return i if i > start else None
            depth -= 1
    return None


def prose(text: str, spans: bool = True) -> str:
    """text with fenced blocks and (spans=True) code spans blanked to spaces: same length, same line breaks, so offsets and line numbers still hold."""
    def blank(m: re.Match[str]) -> str:
        return re.sub(r"[^\n]", " ", m.group(0))

    unfenced = _FENCE.sub(blank, text)
    return _CODE_SPAN.sub(blank, unfenced) if spans else unfenced


def code_citations(text: str, local: Callable[[str], bool] = lambda _p: False) -> list[Citation]:
    """Every code citation in a doc, first occurrence per (path, symbol, form). `local(target)`: True when a link target is a corpus file next to the doc -> not code."""
    prose_text = prose(text)
    starts = [0, *(i + 1 for i, c in enumerate(text) if c == "\n")]

    def line_of(offset: int) -> int:
        return bisect.bisect_right(starts, offset)

    out: dict[tuple[str, str | None, str], Citation] = {}
    for m in _CITE_LINK.finditer(prose_text):
        end = _destination(prose_text, m.end())
        if end is None:
            continue
        url = text[m.end():end]
        if "://" in url or url.startswith(("#", "mailto:")):
            continue
        path, _, fragment = url.partition("#")
        if not _citable(path) or local(path):
            continue
        refused = bool(_LINE_FRAGMENT.fullmatch(fragment))
        out.setdefault((path, fragment or None, "link"), Citation(path, fragment or None, "link", line_of(m.start()), refused))
    for m in _CITE_MENTION.finditer(text):
        name, symbol = m.group(1), m.group(2)
        sib = _SIBLING_EXT.match(name)
        for path in ([sib.group(1) + ext for ext in (sib.group(2), *sib.group(3).split("/")[1:])] if sib else [name]):
            if _citable(path):
                out.setdefault((path, symbol, "mention"), Citation(path, symbol, "mention", line_of(m.start())))
    return list(out.values())
