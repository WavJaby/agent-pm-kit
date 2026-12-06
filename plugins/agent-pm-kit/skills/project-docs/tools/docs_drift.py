#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["griffe>=1.0"]
# ///
"""What the docs claim, against what is true. Read-only.

Every check here exists because the drift it finds was found by hand first, in this corpus.
Nothing is inferred: a check either compares two things the files actually say, or compares a
claim against the filesystem or the symbol table. Where judgement is needed the check reports
and stops -- it never decides.

Shape of the drift it catches: the index is older than the file, never the reverse, because people edit files and nobody edits the index:

  README.md            said PLAN.md was a "research plan"
  the file             said "> **Superseded YYYY-MM-DD.**"
  README.md            said the seven stages were open
  the file             said "closed YYYY-MM-DD ... Open: nothing structural"
  capacity.md          said "Updated: YYYY-MM-DD"
  its own progress log had YYYY-MM-DD entries -- and plan/README.md copied the wrong date
  plan/README.md       said progress.md was "active"
  the file             ended at "## Stage 4 gate -- passed"

Default: read-only
"""

from __future__ import annotations

import argparse
import ast
import os
import posixpath
import re
import sys
import warnings
from collections import defaultdict
from pathlib import Path

from _project import (
    ARCHIVE,
    EXTERNAL_ROOTS as EXTERNAL_ROOTS_REL,
    FRONTMATTER,
    KINDS,
    LEGACY,
    LIVE_TOPS,
    ONE_LINE_MAX_WORDS,
    STATUSES,
    HEADING_DECOR,
    HEADING_HASHES,
    INDEX_BEGIN,
    MD_HREF,
    MD_MENTION,
    PAPERS,
    SUPERSEDED_MARK,
    UNKNOWN_MARK,
    PLAN,
    PRIVATE,
    PUBLIC_KINDS,
    SECTION_ID_BODY,
    SECTION_ID_END,
    doc_kind,
    external_root_entries,
    frontmatter,
    git,
    is_archived,
    is_own,
    is_private,
    is_unmanaged,
    location_kind,
    own_roots,
    package_root,
    private_refs,
    repo_root,
    section_ids,
)

ROOT = repo_root()
DOCS = ROOT / "docs"
SRC = package_root(ROOT)

# The indexes that claim to describe other documents. Both are hand-maintained today; the whole
# point of the gate is that this is exactly the state that rots.
INDEXES = (DOCS / "README.md", DOCS / PLAN / "README.md")

# Declared, not derived: the directories outside the corpus that a name may resolve under (see `_external_roots`).
EXTERNAL_ROOTS = DOCS / EXTERNAL_ROOTS_REL

ISO_DATE = re.compile(r"\b(20\d{2}-\d{2}-\d{2})\b")
HEADER_DATE = re.compile(r"^(?:Updated|Written|Measured|Opened|Decided|Read):\s*(20\d{2}-\d{2}-\d{2})", re.M)
# Anchored at the start of a line, optionally behind a heading marker or a list bullet: a
# closure marker is a statement the document opens with, not a bolded word inside a sentence.
# Unanchored, `a phase token (P1, **done**, 9 tests)` read as "this document is closed" -- and
# it only started reading that way when the file was re-flowed and the sentence moved up into
# the window, which is the tell that a check scoped this way drifts with formatting.
CLOSED = re.compile(r"^\s{0,4}(?:[-*+]\s+|#{1,6}\s+|>\s*)?\*\*(?:CLOSED|DONE|Landed|All \w+ landed)\b",
                    re.I | re.M)
# `R20`, `T9`, `D6-1`, `S4`, `P0` -- 176 headings carry one. Stable across edits in a way line
# numbers are not, and already cross-referenced between files.
SECTION_ID = re.compile(rf"^{HEADING_HASHES}{HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")
MD_LINK = re.compile(r"(?:\]\(|`)([A-Za-z0-9_./-]+\.md)(?:\)|`)")  # either form, for a plain census
# A reference to a *directory*, which is how this corpus names an index: `[plan/paging/](plan/paging/)`
# and, in the papers index, a bare backticked `note_em_2204.13668/`. The orphan check was
# written around this convention and could not see it -- every pattern above requires `.md` --
# so all six index pages it reported were already named by their parent, in the stated form.
DIR_REF = re.compile(r"(?:\]\(|`)([A-Za-z0-9_./-]+/)(?:\)|`)")


def _resolve(here: str, name: str, docs: set[str]) -> str | None:
    """Doc-relative path for a reference, or None. `..` needs normalising; as_posix does not."""
    for cand in (posixpath.normpath(posixpath.join(posixpath.dirname(here), name)),
                 name,
                 posixpath.normpath(name.removeprefix("docs/"))):
        if cand in docs:
            return cand
    return None
IDENT = re.compile(r"`([A-Za-z_][A-Za-z0-9_.]*)(?:\(\))?`")


def _beside(path: Path, name: str) -> bool:
    """A link read as a renderer reads it: lexically from the citing file's directory. True when that lands on a file inside the repo (docs/ included)."""
    target = Path(os.path.normpath(path.parent / name))
    return ROOT in target.parents and target.is_file()


def _walk(root: Path, suffixes: tuple[str, ...] | None = None) -> tuple[list[Path], list[Path]]:
    """(files, directories) under root, sorted; dependency trees pruned while walking. suffixes=None keeps every file.
    The one walker here: os.walk, not Path.rglob -- on 3.11 rglob raises on a dangling junction (a broken package-cache entry) and aborted the whole drift run."""
    files: list[Path] = []
    dirs_seen: list[Path] = []
    for here, dirs, names in os.walk(root, onerror=lambda error: None):
        dirs[:] = [d for d in dirs if d not in {".venv", ".uv-cache", ".git"}]  # .git: docs/.agent's own repo, never a document
        dirs_seen += [Path(here, d) for d in dirs]
        files += [Path(here, n) for n in names if suffixes is None or n.endswith(suffixes)]
    return sorted(files), sorted(dirs_seen)


def _docs() -> list[Path]:
    """Managed markdown only: `papers/<paper>/source/` is the fetched e-print verbatim (authors' template READMEs etc.), not ours to index or link;
    a declared own-docs root (`_project.own_roots`) is the project's own system: outside the corpus, cited like any external root."""
    own = own_roots(DOCS)
    return [p for p in _walk(DOCS, (".md",))[0] if not _is_paper_source(p) and not is_own(p.relative_to(DOCS).as_posix(), own)]


def _is_paper_source(path: Path) -> bool:
    rel = path.relative_to(DOCS).as_posix()
    if not rel.startswith(PAPERS + "/"):
        return False
    parts = rel[len(PAPERS) + 1:].split("/")  # <paper>/source/<file>
    return len(parts) > 2 and parts[1] == "source"


def _text(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="ignore")


def _is_archive(path: Path) -> bool:
    """Under archive/ (path, not a field): history. Its own references and ids are not judged by stale-symbol, dangling or duplicate-id. A path outside docs/ (root CLAUDE.md / AGENTS.md, scanned by dangling) is never archive."""
    return DOCS in path.parents and is_archived(path.relative_to(DOCS).as_posix())


def check_stale_header_date(paths: list[Path]) -> list[str]:
    """A file whose own header date is older than the newest date in its body.

    The header is written once and forgotten; the body grows. Shape: `Updated: YYYY-MM-DD` above a progress log with later entries; an index that copied the header date spreads the error.
    """
    out = []
    for path in paths:
        text = _text(path)
        header = HEADER_DATE.search(text)
        if not header:
            continue
        body_dates = sorted(set(ISO_DATE.findall(text[header.end():])))
        if body_dates and body_dates[-1] > header.group(1):
            out.append(f"{path.relative_to(ROOT).as_posix()}: header says {header.group(1)}, "
                       f"body has {body_dates[-1]}")
    return out


def check_index_vs_file(paths: list[Path]) -> list[str]:
    """An index row that calls a file live while the file declares itself superseded or closed.

    Only the unambiguous direction is reported: the file carrying an explicit marker while the
    index says otherwise. The reverse -- an index calling something done that reads open -- is
    a judgement and is left alone.
    """
    live_words = ("active", "progress", "planning", "research plan", "the plan of record", "open")
    out = []
    for index in INDEXES:
        if not index.exists():
            continue
        for line in _text(index).splitlines():
            if not line.startswith("| `"):
                continue
            names = MD_LINK.findall(line)
            if not names:
                continue
            said_live = any(w in line.lower() for w in live_words)
            for name in names:
                target = (index.parent / name) if (index.parent / name).exists() else (DOCS / name)
                if not target.exists() or not said_live:
                    continue
                # Characters, not lines. "The head of the document" has to mean the same span
                # whatever its wrapping: re-flowing one corpus cut it from 33,043 lines to
                # 19,738 without changing a word, and a 40-line window silently grew to cover
                # twice the prose. 3,000/2,000 is what 40/25 lines were worth at the old width.
                body = _text(target)
                head, tail = body[:3000], body[-2000:]
                if SUPERSEDED_MARK.search(head):
                    out.append(f"{index.relative_to(ROOT).as_posix()}: calls `{name}` live; "
                               f"the file declares itself superseded")
                elif UNKNOWN_MARK.search(head):
                    out.append(f"{index.relative_to(ROOT).as_posix()}: calls `{name}` live; "
                               f"the file marks a claim `! UNKNOWN` (known bad)")
                elif CLOSED.search(head) or CLOSED.search(tail):
                    out.append(f"{index.relative_to(ROOT).as_posix()}: calls `{name}` live; "
                               f"the file reads closed (a DONE/CLOSED/landed marker at its head or tail)")
    return out


def _links() -> tuple[dict[str, set[str]], dict[str, set[str]], set[str]]:
    """(outbound, inbound, directories named) over docs, plus references from scripts/ and manifests.

    Scripts count. `reference/forcing-stream/evidence/quality-refactor-260905.md` is named by no document and would
    read as an orphan, while its numbers are what a gate is checked against -- an orphan check
    that only looks at prose would delete load-bearing evidence.

    A document naming **itself** is not an inbound reference. Two sentences of prose about index
    files, inside an index file, took a genuinely unreached document off the orphan list: bare
    `README.md` in backticks resolves against the citing file's own directory first, which is
    itself. Self-reference is dropped here rather than in the check, so every consumer sees the
    same corrected graph.
    """
    out: dict[str, set[str]] = defaultdict(set)
    inbound: dict[str, set[str]] = defaultdict(set)
    dirs: set[str] = set()
    docs = {p.relative_to(DOCS).as_posix() for p in _docs()}
    known_dirs = {p.relative_to(DOCS).as_posix() for p in _walk(DOCS)[1]}
    for path in _docs():
        here = path.relative_to(DOCS).as_posix()
        text = _text(path)
        for name in MD_LINK.findall(text):
            cand = _resolve(here, name, docs)
            if cand and cand != here:
                out[here].add(cand)
                inbound[cand].add(here)
        dirs |= _named_dirs(here, text, known_dirs)
    for extra in (ROOT / "scripts", ROOT / "CLAUDE.md", ROOT / "AGENTS.md"):
        if not extra.exists():
            continue
        files = [extra] if extra.is_file() else _walk(extra)[0]
        for path in files:
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            for name in MD_LINK.findall(text):
                if name in docs:
                    inbound[name].add(path.relative_to(ROOT).as_posix())
            dirs |= _named_dirs("", text, known_dirs)
    return out, inbound, dirs


def _named_dirs(here: str, text: str, known: set[str]) -> set[str]:
    """Directories this text names, resolved the way a link is -- from where it is written."""
    found = set()
    for name in DIR_REF.findall(text):
        stripped = name.rstrip("/")
        for cand in (posixpath.normpath(posixpath.join(posixpath.dirname(here), stripped)),
                     stripped,
                     posixpath.normpath(stripped.removeprefix("docs/"))):
            if cand in known:
                found.add(cand)
                break
    return found


def check_orphans(inbound: dict[str, set[str]], named_dirs: set[str]) -> list[str]:
    """A document nothing reaches. An index is reached through its directory, not by name.

    A parent listing writes `[plan/paging/](plan/paging/)`, never `.../README.md`, so judging a
    README by its own filename condemned every index page the moment one was generated -- nine
    orphans became eighteen and every new one was a false positive.

    Two ways a directory is reached, and both count: **named outright** (`DIR_REF`, the stated
    convention) or **implied** by a document inside it being named. Only the second was
    implemented, so the convention's own form went unseen and reported six index pages that every
    parent already listed. A check that does not implement the rule its docstring states is worse
    than one that states nothing.

    Archive exempt: a retired doc is found by its mirrored path, not by citation; an archived doc nothing links is the normal case.
    """
    named_dirs = set(named_dirs) | {posixpath.dirname(r) for r in inbound}
    out = []
    for path in _docs():
        rel = path.relative_to(DOCS).as_posix()
        if inbound.get(rel) or is_unmanaged(rel) or is_archived(rel):
            continue
        # Corpus-root indexes are reached by being the root: docs/README.md, and docs/.agent/README.md (the private corpus's top index).
        if path.name == "README.md" and (posixpath.dirname(rel) in named_dirs or posixpath.dirname(rel) in ("", PRIVATE)):
            continue
        out.append(f"{rel}: nothing in docs, scripts or CLAUDE.md names it")
    return out


def _external_roots(flags: list[str]) -> list[tuple[str, Path]]:
    """(as written, resolved) per external root: the lines of docs/.agent/.external-roots, then --external-root.

    A root is a directory outside the corpus that a name may resolve under, root-relative. A relative
    entry is from the project root; an absolute one (drive or UNC) replaces it, as pathlib joins do.
    Declared, not derived: the names are in the text, the places they name are not.
    """
    return [(entry, ROOT / entry) for entry in [*external_root_entries(DOCS), *flags]]


def check_dangling(paths: list[Path], external: list[tuple[str, Path]]) -> list[str]:
    """A reference that resolves to nothing. Links and mentions are judged differently.

    A link is a path and must resolve from where it is written. A bare mention only has to name
    a file that exists *somewhere* -- `PLAN.md` alone is how this corpus refers to a sibling,
    and demanding it resolve as a path reported 26 findings of which none were real.

    A name outside the corpus resolves only from an external root, root-relative, and is never
    searched for: a basename search of a repository tree matches any file of that name in it. A
    root that is not a directory is itself a finding, since every name under it would otherwise
    read as dangling with nothing to say why.

    An archive document is not judged as a source; a live link into one still resolves, since the file exists.
    """
    docs = {p.relative_to(DOCS).as_posix() for p in _docs()}
    basenames = {Path(d).name for d in docs}
    out = []
    roots = []
    private = (DOCS / PRIVATE).resolve()
    for written, root in external:
        if not root.is_dir():
            out.append(f"external root `{written}` is not a directory -- names that resolve only under it are dangling")
        elif root.resolve() == private or private in root.resolve().parents:
            out.append(f"external root `{written}` is inside docs/{PRIVATE} -- the corpus is never its own external root; drop the line")
        else:
            roots.append(root)
    own = own_roots(DOCS)

    def outside(name: str, here: str = "") -> bool:
        """Under an external root, root-relative; or (own-docs roots) a relative link from `here` landing on a file of one."""
        if any((root / name).is_file() for root in roots):
            return True
        if not own:
            return False
        cand = posixpath.normpath(posixpath.join(posixpath.dirname(here), name))
        return is_own(cand, own) and (DOCS / cand).is_file()

    # `CLAUDE.md` and `AGENTS.md` are scanned too, and they earn it: the corpus split
    # `PROJECT_MEMORY.md` and `REPORT.md` into `memory/` and `report/`, and **eight** references
    # in `CLAUDE.md` still pointed at the two files that no longer exist -- including contract
    # R6's only citation. Nothing reported them, because this check saw `docs/` alone while the
    # orphan check counted `CLAUDE.md` as a referrer. A document every turn reads is the last
    # place a dangling reference should be invisible.
    for path in [*paths, *(f for f in (ROOT / "CLAUDE.md", ROOT / "AGENTS.md") if f.is_file())]:
        if _is_archive(path):
            continue
        here = path.relative_to(DOCS).as_posix() if DOCS in path.parents else ""
        label = here or path.relative_to(ROOT).as_posix()
        text = _text(path)
        for name in sorted(set(MD_HREF.findall(text))):
            if _resolve(here, name, docs) is None and not (ROOT / name).exists() and not outside(name, here) and not _beside(path, name):
                out.append(f"{label}: links to `{name}`, which does not exist")
        for name in sorted(set(MD_MENTION.findall(text))):
            if (ROOT / name).exists():
                continue
            # A mention carrying a separator is a path even in backticks, and must resolve like
            # one. Skipping those was how `docs/model-workers-inventory.md` -- named by
            # forcing-stream-extraction and absent from the tree -- read as no finding at all.
            if "/" in name:
                if _resolve(here, name, docs) is None and not outside(name, here):
                    out.append(f"{label}: names `{name}`, which does not exist")
            elif name not in basenames and not outside(name):
                out.append(f"{label}: names `{name}`, and no file of that name in the corpus or a declared root")
    return out


def check_paper_source(paths: list[Path]) -> list[str]:
    """A paper-study document's directory (kind from `doc_kind`; archived ones exempt) holding no copy of the paper it studies.

    Reading a paper produces notes; the notes are only re-checkable while the source they
    were taken from is still there. Without it the reading cannot be re-run, a quoted number
    cannot be traced back to its table, and the document is exactly the state the papers rule
    exists to prevent -- a claim resting on someone's recollection of an abstract.

    `paper.py fetch` puts it in `source/`; a paper with no e-print (not on arXiv, or paywalled)
    has no local source to check, and says so in a `no-source:` line in its own README rather
    than being silently exempt -- an exemption nobody can see is one nobody re-examines.
    """
    out = []
    for path in paths:
        rel, text = path.relative_to(DOCS).as_posix(), _text(path)
        if is_archived(rel) or doc_kind(rel, text, str(frontmatter(text).get("kind") or "")) != "paper-study":
            continue
        directory = path.parent
        if (directory / "source").is_dir() and _walk(directory / "source", (".tex",))[0]:
            continue
        if _walk(directory, (".pdf",))[0]:
            continue
        readme = directory / "README.md"
        if readme.is_file() and "no-source:" in _text(readme):
            continue
        rel = path.relative_to(DOCS).as_posix()
        out.append(f"{rel}: paper-study with no source/*.tex and no PDF -- run `paper.py fetch`, "
                   "or record why in a `no-source:` line in the directory README")
    return out


def check_uncovered(paths: list[Path]) -> list[str]:
    """A document its own directory's README does not list.

    Coverage is per directory, not global. The top index names sections; each section's README
    names its files. Demanding that one index name all 89 documents is what a hand-maintained
    index cannot do, and it is the reason the two here covered 19 of 65.

    Exempt: archive/ (found by its mirrored path) and any `evidence/` dir (found through the doc that cites it; an evidence doc nothing cites
    is still an `orphan`, so only the listing is waived).
    """
    out = []
    for path in paths:
        rel = path.relative_to(DOCS).as_posix()
        if path.name == "README.md" or is_unmanaged(rel) or is_archived(rel) or "evidence" in rel.split("/")[:-1]:
            continue
        readme = path.parent / "README.md"
        if not readme.exists():
            out.append(f"{rel}: no README.md in its directory to list it")
        elif path.name not in _text(readme):
            out.append(f"{rel}: its directory's README does not name it")
    return out


def check_stale_symbols(paths: list[Path], limit: int, extra_roots: list[Path]) -> list[str]:
    """Backticked identifiers cited by docs that no longer exist in src/.

    Shape-filtered the same way the doc-to-symbol index is: a dotted path, a leading or embedded
    underscore, or CamelCase. Plain lowercase words (`decode`, `resume`, `acquire`) are domain
    vocabulary far more often than citations, and including them buries the real hits.
    """
    import griffe

    names: set[str] = set()

    def walk(obj) -> None:
        for member in obj.members.values():
            if getattr(member, "is_alias", False):
                continue
            names.add(member.name)
            walk(member)

    for pkg in sorted(p.name for p in SRC.iterdir() if (p / "__init__.py").is_file()):
        walk(griffe.load(pkg, search_paths=[str(SRC)]))
    # `--source-root` = an editable source dependency (path dependency in pyproject.toml, not a wheel) the corpus cites
    # like `src/`; loading only `src/` reported its live symbols as gone -> check too narrow, not docs stale.
    # Each root is the directory the package sits *in* (`third_party/<dep>` holds `<dep>/`).
    for root in extra_roots:
        for pkg in sorted(p.name for p in root.iterdir() if (p / "__init__.py").is_file()):
            walk(griffe.load(pkg, search_paths=[str(root)]))
    # The agent tools and the suite are cited too, and both are standalone modules rather than a
    # package, so they are read with `ast`. Names only -- what is asked here is "does this
    # identifier exist", never where. `test/` matters more than it looks: thirteen findings were
    # fixtures and helpers a document names because that is where the behaviour is pinned
    # (`spill_claims_per_row`, `condition_span_bounds`, `background_workers`).
    # `src/` and the source roots go through this pass too, not only griffe: griffe never lists parameters, so a
    # keyword-only argument a doc names read as deleted code. Virtualenvs and dependency caches are skipped (third-party code).
    sources = [p for root in (ROOT / "scripts", ROOT / "test", SRC, *extra_roots) for p in _walk(root, (".py",))[0]]
    for script in sources:
        try:
            # A project file with an invalid escape ('\i') makes ast warn on stderr: someone else's code, not a drift finding.
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", SyntaxWarning)
                tree = ast.parse(script.read_text(encoding="utf-8", errors="ignore"))
        except (OSError, SyntaxError):
            continue
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.add(node.name)
            elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
                names.add(node.id)
            elif isinstance(node, ast.arg):
                names.add(node.arg)

    cited: dict[str, set[str]] = defaultdict(set)
    for path in paths:
        here = path.relative_to(DOCS).as_posix()
        # An archived doc records what was true then -- naming code that has since been deleted
        # is its job, not a defect, and the project rule says a historical fact is written as
        # what was true then. `ARCHITECTURE-BEFORE.md` exists to catalogue removed and dead
        # paths "with exact locations"; asking it whether they still exist is the wrong question.
        if _is_archive(path):
            continue
        for i, line in enumerate(_text(path).splitlines(), 1):
            # The line must point at code. Without this the check reported telemetry keys and
            # action names -- `hot_admit`, `capacity_blocked`, `first_token`, `producer_queue_wait`
            # -- which are field names in JSON, correctly absent from src/, and drowned the real
            # hits nine to one. A doc naming a symbol it means as code says which file, nearby.
            if ".py" not in line:
                continue
            for token in IDENT.findall(line):
                if token.endswith((".py", ".md", ".json", ".sql", ".cu", ".tex", ".ps1")):
                    continue  # a filename; its last segment is an extension, not a symbol
                base = token.split(".")[-1]
                shaped = "_" in token or (token[:1].isupper() and any(c.isupper() for c in token[1:]))
                if shaped and base not in names:
                    cited[base].add(f"{here}:{i}")
    ranked = sorted(cited.items(), key=lambda kv: -len(kv[1]))
    rel = lambda r: r.relative_to(ROOT).as_posix() + "/" if r.is_relative_to(ROOT) else r.as_posix()  # noqa: E731
    where = ", ".join(rel(r) for r in (SRC, *extra_roots, ROOT / "scripts", ROOT / "test"))
    rows = [f"`{name}` cited in {len(places)} place(s), no such symbol in {where} -- e.g. {sorted(places)[0]}"
            for name, places in ranked[:limit]]
    # The summary counts rows, so a silently truncated list reads as a finding count and stops
    # anyone looking further. It did: `stale-symbol 25` was quoted as the size of this problem in
    # three places, including the handover, and `--symbol-limit 500` says **87**. A cap that
    # cannot be seen is worse than no cap.
    if len(ranked) > limit:
        rows.append(f"... and {len(ranked) - limit} more not listed -- this is `--symbol-limit`, "
                    f"not the total; {len(ranked)} symbols are cited and missing")
    # Ranking by symbol hid the only thing that decides what to do about them: **which document
    # owns them**. Three files in one working set held 57 of 54 distinct symbols' sites, and all
    # three declare in their own frontmatter that they record removed code -- BEFORE catalogues
    # dead paths, STAGE-LOG records "what left the tree", AFTER names them in the *from* column
    # of a current->target mapping. Read the owner before editing a single citation.
    per_doc: dict[str, int] = defaultdict(int)
    for _name, places in ranked:
        for place in places:
            per_doc[place.split(":")[0]] += 1
    if per_doc:
        top = sorted(per_doc.items(), key=lambda kv: -kv[1])[:5]
        rows.append("by document: " + " · ".join(f"{doc} {n}" for doc, n in top))
    return rows


def check_section_ids(paths: list[Path]) -> list[str]:
    """Section IDs (`R20`, `T9`, `D6-1`) reused for different things, or cited but absent.

    These are the corpus's own stable anchors -- already cross-referenced between files -- so a
    duplicate silently redirects a reference. Line numbers rot; these are what an index should
    key on, which only works while they stay unique per file.

    An archive document is exempt: its ids belong to the text it was written in, not to a live anchor.
    """
    out = []
    for path in paths:
        if _is_archive(path):
            continue
        seen: dict[str, int] = {}
        for i, line in enumerate(_text(path).splitlines(), 1):
            m = SECTION_ID.match(line)
            if not m:
                continue
            if m.group(1) in seen:
                out.append(f"{path.relative_to(DOCS).as_posix()}: section id `{m.group(1)}` "
                           f"used at line {seen[m.group(1)]} and again at {i}")
            seen[m.group(1)] = i
    return out


def _staged_public() -> dict[str, str] | None:
    """docs-relative path -> index blob text of each staged public `.md` under docs/; None outside git."""
    names = git(ROOT, "diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--", "docs")
    if names is None:
        return None
    out = {}
    for name in filter(None, names.split("\0")):
        rel = name.removeprefix("docs/")
        if name.endswith(".md") and not is_private(rel):
            out[rel] = git(ROOT, "show", f":{name}") or ""
    return out


def _public_texts(paths: list[Path], staged: bool) -> dict[str, str]:
    """docs-relative path -> text of the public docs judged: the index blobs of staged ones under --staged, else every one in the tree."""
    if staged:
        return _staged_public() or {}
    return {rel: _text(p) for p in paths if not is_private(rel := p.relative_to(DOCS).as_posix())}


def check_leak(paths: list[Path], staged: bool) -> list[str]:
    """A public doc citing the private half: a path under docs/.agent/, or a section id defined only in a private doc.

    One direction: private may cite public. A clone has no `.agent/`, so every such citation dangles there and names what was meant to stay home.
    """
    private_ids: set[str] = set()
    public_ids: set[str] = set()
    for p in paths:
        (private_ids if is_private(p.relative_to(DOCS).as_posix()) else public_ids).update(section_ids(_text(p)))
    only_private = frozenset(private_ids - public_ids)
    out = []
    for rel, text in sorted(_public_texts(paths, staged).items()):
        if is_unmanaged(rel):
            continue
        out += [f"{rel}:{no}: cites private `{target}`" for no, target in private_refs(text, rel, only_private)]
    return out


def check_visibility(paths: list[Path], staged: bool) -> list[str]:
    """The private half reachable by git, or a private kind in the public half.

    - files under docs/.agent/ that `git add -A` would pick up (not ignored);
    - anything under docs/.agent in the index: a tracked file, or a gitlink (mode 160000: `git add -f docs/.agent` on its own repo);
    - a public doc whose `kind` is not a public kind.
    No git -> only the kind rule.
    """
    out = []
    private = f"docs/{PRIVATE}"
    if (ROOT / private).exists():
        loose = git(ROOT, "ls-files", "-z", "--others", "--exclude-standard", "--", private)
        if loose:
            n = len(list(filter(None, loose.split("\0"))))
            out.append(f"{private}/: not gitignored, `git add -A` would add {n} entr{'y' if n == 1 else 'ies'} -- ignore `/{private}/`")
    for line in filter(None, (git(ROOT, "ls-files", "-s", "-z", "--", private) or "").split("\0")):
        meta, name = line.split("\t", 1)
        if meta.split()[0] == "160000":
            out.append(f"{name}: staged or tracked as a gitlink (its own repo added with -f) -- `git rm --cached {name}`")
        else:
            out.append(f"{name}: private file is tracked -- `git rm --cached {name}`")
    for rel, text in sorted(_public_texts(paths, staged).items()):
        front = FRONTMATTER.match(text)
        kind = re.search(r"^kind:\s*(\S+)", front.group(1), re.M) if front else None
        if kind and kind.group(1) not in PUBLIC_KINDS and not is_unmanaged(rel):
            out.append(f"{rel}: kind `{kind.group(1)}` outside {PRIVATE}/ -- public kinds: {', '.join(sorted(PUBLIC_KINDS))}")
    return out


def check_graph() -> list[str]:
    """A bad edge in the docs graph: a `relations:` entry or `parent:` naming no doc, a malformed entry, a link anchor that is a section id the target lacks, a parent cycle.

    The graph loads anyway (the edge is dropped, a bad parent falls back to location); this is where the drop is seen. Citation states are not resolved here.
    """
    from docs_graph import build  # imports this module: deferred, not at the top

    return build(states=False).findings


def check_state(paths: list[Path]) -> list[str]:
    """A `State:` line the item-state grammar rejects (STATE_VALUES), one outside an id'd section, or a second in one section.

    Judged by the graph's own section walk (`docs_graph._marks`), so "inside a section" has one definition. An archive document is exempt.
    """
    from docs_graph import _marks, _sections  # imports this module: deferred, not at the top

    out = []
    for path in paths:
        if _is_archive(path):
            continue
        lines = _text(path).replace("\r\n", "\n").split("\n")
        out += [f"{path.relative_to(DOCS).as_posix()}:{no}: {text}" for no, text in _marks(lines, _sections(lines))[2]]
    return out


def check_kind(paths: list[Path]) -> list[str]:
    """A private doc's written `kind` / `status` the vocabulary or the path refuses: a kind outside KINDS (retired names included), a kind the path
    already states (`location_kind`) -- restated or contradicted -- and a status outside STATUSES (`stale` = move to archive/). Public docs: `visibility`.
    Archive docs are exempt: retired = the path, not a field, and an archived doc keeps the kind and status it had (history, never rewritten), so
    judging them would keep every archived legacy doc a finding forever and an incremental migration could never end."""
    out = []
    for path in paths:
        rel = path.relative_to(DOCS).as_posix()
        if not is_private(rel) or is_unmanaged(rel) or is_archived(rel):
            continue
        text = _text(path)
        fields = frontmatter(text)
        kind, status = str(fields.get("kind") or "").strip(), str(fields.get("status") or "").strip()
        derived = location_kind(rel, text)
        if kind and derived:
            out.append(f"{rel}: kind `{kind}` " + ("restates its path -- drop it" if kind == derived else f"contradicts its path (`{derived}`)"))
        elif kind and kind not in KINDS:
            out.append(f"{rel}: kind `{kind}` is not one of {', '.join(sorted(KINDS))}")
        if status and status not in STATUSES:
            out.append(f"{rel}: status `{status}` is not one of {', '.join(sorted(STATUSES))}" + (" -- retired = under archive/" if status == "stale" else ""))
    return out


def check_one_line(paths: list[Path]) -> list[str]:
    """A `one_line` over ONE_LINE_MAX_WORDS: the limit docs_frontmatter.py refuses on write, one constant. A doc carrying one was written by hand or
    before the limit; the field no longer reads as one listing row. Fix: rewrite it (docs_frontmatter.py). Archive documents are exempt (history)."""
    out = []
    for path in paths:
        if _is_archive(path):
            continue
        words = len(str(frontmatter(_text(path)).get("one_line") or "").split())
        if words > ONE_LINE_MAX_WORDS:
            out.append(f"{path.relative_to(DOCS).as_posix()}: one_line is {words} words, over {ONE_LINE_MAX_WORDS}")
    return out


def check_archive_mirror(paths: list[Path]) -> list[str]:
    """A doc under archive/ outside legacy/ whose first path part is not a live top-level dir: archive mirrors the live tree, older layouts go to legacy/."""
    out = []
    for path in paths:
        rel = path.relative_to(DOCS).as_posix()
        if not rel.startswith(ARCHIVE + "/") or rel.startswith(LEGACY + "/"):
            continue
        rest = rel[len(ARCHIVE) + 1:].split("/")
        if len(rest) > 1 and rest[0] not in LIVE_TOPS or len(rest) == 1 and rest[0] != "README.md":
            out.append(f"{rel}: mirrors no live dir ({', '.join(LIVE_TOPS)}) -- `{LEGACY}/` holds older layouts")
    return out


def legacy_docs(paths: list[Path]) -> dict[str, str]:
    """Docs still in an older layout -> the first reason: the progress of an incremental migration (`migration: incremental`, L11), derived, never stored.
    Layout = the `kind` findings (live docs only, see check_kind) and `archive-mirror` findings (an archive doc outside legacy/ that mirrors no live dir:
    it moves to legacy/), plus frontmatter: a live private doc with no `one_line`, or no `kind` where its path states none (the fields
    docs_frontmatter.py requires). Archive docs need no kind or frontmatter (history), so a full migration reaches 0; public and own-docs docs are not
    ours to lay out. An over-long `one_line` is drift (`one-line`), not legacy: the field exists, its wording is judged per task."""
    out: dict[str, str] = {}
    for line in [*check_kind(paths), *check_archive_mirror(paths)]:
        rel, _, why = line.partition(": ")
        out.setdefault(rel, why)
    for path in paths:
        rel = path.relative_to(DOCS).as_posix()
        if rel in out or not is_private(rel) or is_unmanaged(rel) or is_archived(rel):
            continue
        text = _text(path)
        fields = frontmatter(text)
        if not str(fields.get("one_line") or "").strip():
            out[rel] = "no `one_line`"
        elif not location_kind(rel, text) and not str(fields.get("kind") or "").strip():
            out[rel] = "no `kind` (its path states none)"
    return dict(sorted(out.items()))


DATA_TABLE_SHARE = 0.5
"""`data-table` threshold: numeric share of a table's body cells (first column = row label, excluded; `docs_data.numeric_share`).
Derived from this skill's own corpus (agent-pm-kit docs/, 2026-12-05, every pipe table incl. archive): 370 tables; 312 below 0.1 (prose, config,
option tables), 5 in [0.1,0.2), 3 in [0.2,0.3), 16 in [0.3,0.4) (mixed tables: a number column beside text), **0 in [0.4,0.5)**, 34 at >= 0.5 (result
tables: runs, timings, counts). 0.5 = "mostly" and sits in the one empty band, so a small change to NUMBER or to a table moves no table across it."""


def check_data_table(paths: list[Path]) -> list[str]:
    """A markdown table whose body cells are mostly numeric (>= DATA_TABLE_SHARE) and that is not between `data:` markers: a measurement copied by
    hand. Fix: put the numbers in a data file with its command and generate the table (`docs_data.py`). Archive documents are exempt (history)."""
    from docs_data import numeric_share, tables

    out = []
    for path in paths:
        if _is_archive(path):
            continue
        lines = _text(path).replace("\r\n", "\n").split("\n")
        for no, body in tables(lines):
            share = numeric_share(body)
            if share >= DATA_TABLE_SHARE:
                out.append(f"{path.relative_to(DOCS).as_posix()}:{no}: table {share:.0%} numeric, no `data:` marker -- generate it from a data file (docs_data.py)")
    return out


def check_generated_stale(paths: list[Path]) -> list[str]:
    """A generated block whose regeneration differs from what the doc holds: `index:` blocks (docs_readme.regenerate) and `data:` blocks
    (docs_data.regenerate), rendered in-process by the tools' own functions. A `data:` block the tool refuses is its own finding; a doc with a
    refusal is not judged stale (docs_data renders none of its blocks). Archive documents are exempt (history). Fix: run the tool with `--write`."""
    import docs_data
    import docs_readme

    out = []
    for path in paths:
        if _is_archive(path):
            continue
        rel, text = path.relative_to(DOCS).as_posix(), _text(path)
        if path.name == "README.md" and INDEX_BEGIN in text:
            new, _why = docs_readme.regenerate(path, text)
            if new is not None and new != text:
                out.append(f"{rel}: index block stale -- run docs_readme.py --write")
        if "<!-- data:begin" in text:
            new, refused = docs_data.regenerate(rel, text)
            out += [f"{line} -- data block refused (docs_data.py)" for line in refused]
            if not refused and new != text:
                out.append(f"{rel}: data block stale -- run docs_data.py --write")
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", action="append", help="run only these checks (repeatable)")
    parser.add_argument("--symbol-limit", type=int, default=25, help="stale symbols to list (default: %(default)s)")
    parser.add_argument("--quiet", action="store_true", help="counts only, no detail")
    parser.add_argument("--source-root", action="append", default=[], metavar="DIR",
                        help="extra package root the docs cite as their own, e.g. an editable "
                             "path dependency (repeatable; relative to the project root)")
    parser.add_argument("--external-root", action="append", default=[], metavar="DIR",
                        help="directory outside the corpus that a name may resolve under, root-relative, e.g. "
                             "`project-docs/SKILL.md` (repeatable; added to docs/.agent/.external-roots; relative to"
                             "the project root)")
    parser.add_argument("--staged", action="store_true",
                        help="leak/visibility judge the index blobs of staged public docs, not the tree; exit 1 on any finding (the pre-commit gate)")
    args = parser.parse_args()

    paths = _docs()
    _out, inbound, named_dirs = _links()
    external = _external_roots(args.external_root)
    checks = {
        "stale-date": lambda: check_stale_header_date(paths),
        "index-vs-file": lambda: check_index_vs_file(paths),
        "dangling": lambda: check_dangling(paths, external),
        "orphan": lambda: check_orphans(inbound, named_dirs),
        "uncovered": lambda: check_uncovered(paths),
        "paper-source": lambda: check_paper_source(paths),
        "duplicate-id": lambda: check_section_ids(paths),
        "stale-symbol": lambda: check_stale_symbols(paths, args.symbol_limit, extra_roots),
        "leak": lambda: check_leak(paths, args.staged),
        "visibility": lambda: check_visibility(paths, args.staged),
        "graph": check_graph,
        "state": lambda: check_state(paths),
        "kind": lambda: check_kind(paths),
        "one-line": lambda: check_one_line(paths),
        "archive-mirror": lambda: check_archive_mirror(paths),
        "data-table": lambda: check_data_table(paths),
        "generated-stale": lambda: check_generated_stale(paths),
    }
    extra_roots = [d for d in ((ROOT / r) for r in args.source_root) if d.is_dir()]
    selected = args.only or list(checks)
    unknown = [c for c in selected if c not in checks]
    if unknown:
        raise SystemExit(f"unknown check(s): {', '.join(unknown)}; known: {', '.join(checks)}")

    total = 0
    for name in selected:
        found = checks[name]()
        total += len(found)
        print(f"\n=== {name}: {len(found)} ===")
        if not args.quiet:
            for line in found:
                print(f"  {line}")
    print(f"\n{len(paths)} documents, {total} findings. Read-only: nothing was changed.")
    return 1 if args.staged and total else 0


if __name__ == "__main__":
    sys.exit(main())
