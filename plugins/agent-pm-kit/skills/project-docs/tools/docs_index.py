#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["griffe>=1.0"]
# ///
"""Everything about the docs that can be derived. One extractor, several consumers.

The split this file exists to enforce: **derived facts are never hand-written, and judgements
are never guessed**. A date, a link, a section id, a status marker, a code citation -- all of
those are in the files already and are read out here. What a document is *for*, and what its
status is when it carries no marker, are decisions; this reports them as gaps and stops.

That line is the whole design. Two hand-maintained indexes already exist in this corpus, and
every drift found in them so far runs the same way: the index is older than the file, never the
reverse, because people edit files and nobody edits the index. Anything derivable that is also
typed by hand will drift the same way, so it is not typed by hand.

`gates/docs_drift.py` reads this index rather than re-parsing; one extraction, one set of
patterns, no second route to the same quantity.

Default: read-only
"""

from __future__ import annotations

import argparse
import json
import posixpath
import re
import sys
from collections import defaultdict
from pathlib import Path

from _project import (
    HEADING_DECOR,
    HEADING_HASHES,
    INDEX as INDEX_REL,
    MD_HREF,
    MD_MENTION,
    PLAN,
    SECTION_ID_BODY,
    SECTION_ID_END,
    location_kind,
    repo_root,
)
from docs_links import citations

ROOT = repo_root()
DOCS = ROOT / "docs"
SRC = ROOT / "src"
INDEX = DOCS / INDEX_REL

# The indexes that claim to describe other documents. Both hand-maintained today.
INDEX_FILES = ("README.md", f"{PLAN}/README.md")
# Everything that can name a document -- a gate manifest citing an evidence file is a reference
# like any other, and an orphan check blind to them would condemn load-bearing evidence.
REFERRERS = ("docs", "scripts", "CLAUDE.md", "AGENTS.md")

ISO_DATE = re.compile(r"\b(20\d{2}-\d{2}-\d{2})\b")
HEADER_DATE = re.compile(r"^(?:Updated|Written|Measured|Opened|Decided|Read):\s*(20\d{2}-\d{2}-\d{2})", re.M)
STATUS_LINE = re.compile(r"^Status:\s*(.+)$", re.M)
# Three spellings of one concept, all present. Normalising them is a separate change; the
# extractor has to read all three or it under-reports.
MARKERS = {
    "superseded": re.compile(r"\*\*\s*SUPERSEDED\b|\*\*Superseded\b|>\s*\*\*Superseded\b", re.I),
    "closed": re.compile(r"\*\*(?:CLOSED|DONE|Landed|All \w+ landed)\b", re.I),
    "retracted": re.compile(r"\bRETRACTED\b", re.I),
    "correction": re.compile(r"^!\s+"),
}
SECTION_ID = re.compile(rf"^{HEADING_HASHES}{HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")
HEADING = re.compile(r"^(#{1,3})\s+(.*)$")
IDENT = re.compile(r"`([A-Za-z_][A-Za-z0-9_.]*)(?:\(\))?`")
FILE_SUFFIX = (".py", ".md", ".json", ".sql", ".cu", ".tex", ".ps1")


def docs() -> list[Path]:
    return sorted(p for p in DOCS.rglob("*.md") if ".uv-cache" not in p.parts)


def rel(path: Path) -> str:
    return path.relative_to(DOCS).as_posix()


def resolve(here: str, name: str, known: set[str]) -> str | None:
    """Doc-relative path for a reference, or None. `..` needs normalising; as_posix does not."""
    for cand in (posixpath.normpath(posixpath.join(posixpath.dirname(here), name)),
                 name,
                 posixpath.normpath(name.removeprefix("docs/"))):
        if cand in known:
            return cand
    return None


def _symbols() -> set[str]:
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
    return names


def _index_claims(known: set[str]) -> dict[str, list[dict]]:
    """What each hand-maintained index says about each document, verbatim."""
    claims: dict[str, list[dict]] = defaultdict(list)
    for name in INDEX_FILES:
        index = DOCS / name
        if not index.exists():
            continue
        for i, line in enumerate(index.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
            if not line.startswith("| `"):
                continue
            cells = [c.strip().strip("`") for c in line.strip("|").split("|")]
            for ref in MD_HREF.findall(line) + MD_MENTION.findall(line):
                target = resolve(name, ref, known)
                if target:
                    claims[target].append({"index": name, "line": i,
                                           "says": cells[1] if len(cells) > 1 else ""})
    return claims


def build() -> dict:
    paths = docs()
    known = {rel(p) for p in paths}
    symbols = _symbols()
    claims = _index_claims(known)
    inbound: dict[str, set[str]] = defaultdict(set)
    entries: dict[str, dict] = {}
    cited_by: dict[str, set[str]] = defaultdict(set)

    for path in paths:
        here = rel(path)
        text = path.read_text(encoding="utf-8", errors="ignore")
        lines = text.splitlines()

        header = HEADER_DATE.search(text)
        after = text[header.end():] if header else text
        body_dates = sorted(set(ISO_DATE.findall(after)))
        title = next((m.group(2) for m in (HEADING.match(ln) for ln in lines[:20])
                      if m and len(m.group(1)) == 1), None)

        found: dict[str, list[int]] = defaultdict(list)
        section_ids: list[dict] = []
        sections: list[dict] = []
        for i, line in enumerate(lines, 1):
            for kind, pattern in MARKERS.items():
                if pattern.search(line):
                    found[kind].append(i)
            sid = SECTION_ID.match(line)
            if sid:
                section_ids.append({"id": sid.group(1), "line": i})
            head = HEADING.match(line)
            if head and len(head.group(1)) == 2:
                sections.append({"line": i, "heading": head.group(2),
                                 "date": (ISO_DATE.search(head.group(2)) or [None])[0]
                                 if ISO_DATE.search(head.group(2)) else None})

        cited: set[str] = set()
        for line in lines:
            if ".py" not in line:
                continue  # a doc naming a symbol it means as code says which file, nearby
            for token in IDENT.findall(line):
                if token.endswith(FILE_SUFFIX):
                    continue
                base = token.split(".")[-1]
                if ("_" in token or (token[:1].isupper() and any(c.isupper() for c in token[1:]))) and base in symbols:
                    cited.add(base)

        out_links, unresolved = set(), set()
        for name in set(MD_HREF.findall(text)) | set(MD_MENTION.findall(text)):
            target = resolve(here, name, known)
            if target:
                out_links.add(target)
                inbound[target].add(here)
            elif not (ROOT / name).exists():
                unresolved.add(name)

        code = [{"path": c.path, "symbol": c.symbol, "form": c.form, "line": c.line} for c in citations(path, text)]
        for c in code:
            cited_by[c["path"]].add(here)
        entries[here] = {
            "lines": len(lines),
            "title": title,
            "header_date": header.group(1) if header else None,
            "newest_body_date": body_dates[-1] if body_dates else None,
            "status_line": (STATUS_LINE.search(text) or [None, None])[1]
            if STATUS_LINE.search(text) else None,
            "markers": {k: v for k, v in sorted(found.items())},
            "section_ids": section_ids,
            "sections": sections,
            "symbols": sorted(cited),
            "code": code,  # path citations, grammar `_project.code_citations`; states come from `docs_links.py check`
            "links_out": sorted(out_links),
            "unresolved": sorted(unresolved),
            "index_claims": claims.get(here, []),
        }

    for here, entry in entries.items():
        entry["links_in"] = sorted(inbound.get(here, ()))

    for extra in REFERRERS:
        target = ROOT / extra
        if not target.exists() or target.as_posix().endswith("/docs"):
            continue
        files = [target] if target.is_file() else [
            p for p in target.rglob("*")
            if p.is_file() and p.suffix in {".md", ".py", ".json", ".txt"} and ".uv-cache" not in p.parts]
        for path in files:
            try:
                text = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            for name in set(MD_HREF.findall(text)) | set(MD_MENTION.findall(text)):
                target_doc = resolve("", name, known)
                if target_doc:
                    entries[target_doc]["links_in"].append(path.relative_to(ROOT).as_posix())
    for entry in entries.values():
        entry["links_in"] = sorted(set(entry["links_in"]))
    return {"docs": entries, "cited_by": {p: sorted(d) for p, d in sorted(cited_by.items())}}


def judgement_gaps(index: dict) -> list[str]:
    """What no extraction can supply. These are the questions an agent has to be asked.

    `one_line` is never derivable; `kind` is, only where the path states it (`location_kind`) -- elsewhere a document's job is not
    stated in its own text in any regular way. `status` is derivable only where a marker exists; where none does, the
    file is silent and guessing is how an index starts lying.
    """
    gaps = []
    for path, entry in sorted(index["docs"].items()):
        derived = location_kind(path, (DOCS / path).read_text(encoding="utf-8", errors="ignore"))
        missing = ["one_line"] if derived else ["kind", "one_line"]
        if not entry["markers"] and not entry["status_line"]:
            missing.append("status (no marker, no Status: line -- the file says nothing)")
        gaps.append(f"{path}: {', '.join(missing)}")
    return gaps


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--write", action="store_true", help=f"write {INDEX.relative_to(ROOT).as_posix()}")
    parser.add_argument("--gaps", action="store_true", help="list what needs a human or an agent to decide")
    args = parser.parse_args()

    index = build()
    entries = index["docs"]
    dated = sum(1 for e in entries.values() if e["header_date"] or e["newest_body_date"])
    marked = sum(1 for e in entries.values() if e["markers"] or e["status_line"])
    print(f"{len(entries)} documents")
    print(f"  {dated} carry a date, {len(entries) - dated} carry none")
    print(f"  {marked} carry a status marker or Status: line, {len(entries) - marked} are silent")
    print(f"  {sum(len(e['section_ids']) for e in entries.values())} sections carry an id "
          f"({sum(len(e['sections']) for e in entries.values())} H2 sections in total)")
    print(f"  {sum(len(e['symbols']) for e in entries.values())} resolved code citations")
    print(f"  {sum(len(e['code']) for e in entries.values())} path citations to {len(index['cited_by'])} code paths")
    print(f"  {sum(1 for e in entries.values() if e['index_claims'])} named by a hand-maintained index")

    if args.gaps:
        gaps = judgement_gaps(index)
        print(f"\n=== needs judgement: {len(gaps)} ===")
        for line in gaps:
            print(f"  {line}")

    if args.write:
        INDEX.write_text(json.dumps(index, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"\nwrote {INDEX.relative_to(ROOT).as_posix()}")
    else:
        print("\nread-only; pass --write to save the index")
    return 0


if __name__ == "__main__":
    sys.exit(main())
