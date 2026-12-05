#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Apply the judgement fields as YAML frontmatter. Dry-run by default.

Merge, not replace: each map entry names the fields to set; null deletes a field; a field the entry does not name stays as written (a wholesale
rewrite once dropped `measured:` and `status:` from docs whose entry named kind + one_line). Per entry, the fields it names and the presence of
the required ones (`one_line`; `kind` where the path states none) are validated; a field it leaves alone is kept unjudged (drift reports it). A
refused entry is listed and its file untouched, the rest are applied, exit 1. Marked index READMEs above each written doc are regenerated.

**Nothing derivable is typed by hand.** Dates, links, section ids, code citations and inbound
references are all read out of the files by `docs_index.py`. Two hand-maintained indexes in
this corpus have drifted, always the same way -- the index older than the file, because people
edit files and nobody edits the index -- and anything derivable that is also typed rots like
that. Every field below fails that test in the other direction: it cannot be recovered from
the document's own text, which is why it has to be written.

`kind` and `one_line` are the original two: a document's job, and what it is for. Neither
decays. `kind` is written only where the path does not already state it (`_project.location_kind`: memory/, report/, top-level
reference/ docs, papers/<p>/README.md, index READMEs at .agent/ or directly under a live top dir, and their archive/ mirrors derive it); a written kind the path contradicts or
restates is refused -- a field that can disagree with its own path is a second name for one fact.

The rest were added because they *do* decay, and storing them as prose is what let them rot. Each one was a measured defect first:

- `status` -- was a prose cell in a hand-written table, recovered by substring-matching a
  hardcoded word list. That check saw **45%** of rows; the row `CLAUDE.md` calls the next step
  ("**P0, the next step**") was invisible to it. Retirement is not a status: it is the path (`archive/`), so `stale` is gone. The vocabulary is borrowed rather than
  invented: STALE's CUPMem adjudicates every write into {KEEP, STALE, REPLACE, UNKNOWN} and
  measured 8.7% -> 68.0% doing so (`docs/.agent/papers/stale-memory_2605.06527`).
- `measured` -- the validity window of a number: when, on what host, on what build. Four
  entries had lost it, and **every missing qualifier was still sitting in the source
  document**: it is dropped at extraction, because the scope reads as context belonging to the
  working set, and the working set is what gets deleted.
- `derived_from` -- that source document, named. Not an edge and not traversable: it is the
  qualifier's address, so a fact extracted out of a set that later closes can still be checked.
- `superseded_by` / `retires_when` -- the successor, and the condition that ends this entry.
  An entry that cannot say what would retire it is never retired.

- `code_at` -- the code commit the body was last reviewed against; written by `docs_links.py affirm`, never typed. CHANGED = a cited path differs since it.

Flat scalars except `relations`, and all optional. **The body must read correctly with the whole block
stripped** -- frontmatter locates a document, it never explains one. Reasoning stays in prose.

Graph fields (`docs_graph.py`): `parent` -- one doc path, written only where the location default is wrong (the default parent is the
`README.md` of the doc's directory, or of the nearest directory above that has one). `relations` -- the one list field: typed edges
to other docs, `[{"type": "extends", "to": "../x.md"}]` in the JSON map, written as `- {type: extends, to: ../x.md}` lines. Types are
free lowercase words; `superseded_by` / `derived_from` / `parent` already have their own field and are refused as a type.

Default: dry-run
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from _project import (FRONTMATTER, KINDS, ONE_LINE_MAX_WORDS, RELATION_RESERVED as RESERVED, RELATION_TYPE, STATUSES, frontmatter, is_own, location_kind,
                      own_roots, read_doc, repo_root, write_doc)

ROOT = repo_root()
DOCS = ROOT / "docs"

# The frontmatter set, in write order: fixed so a diff of two files compares the same line to the same line.
KNOWN = ("kind", "one_line", "status", "measured", "derived_from", "superseded_by", "retires_when", "parent", "code_at", "relations")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("data", help="JSON: {docs-relative path: {field: value | null}}; fields merge into the existing block, null deletes; kind only where the path states none")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan")
    args = parser.parse_args()

    entries = json.loads(Path(args.data).read_text(encoding="utf-8"))
    planned: list[tuple[Path, str, str]] = []
    problems: list[str] = []

    own = own_roots(DOCS)
    for rel, fields in sorted(entries.items()):
        path = DOCS / rel
        if is_own(rel, own):
            problems.append(f"{rel}: the project's own docs (an own-docs root in .external-roots) are read-only")
            continue
        if not path.is_file():
            problems.append(f"{rel}: no such document")
            continue
        text, nl = read_doc(path)
        new, why = merge(rel, text, fields)
        if why:
            problems.append(f"{rel}: {why}")
            continue
        planned.append((path, new, nl))
        kind = frontmatter(new).get("kind")
        print(f"  {rel:58} {kind or str(location_kind(rel, new)) + ' (from path)'}")

    # Only the docs the map names are listed: a per-task map of one entry once listed 1382 others. What is left to annotate is drift's answer
    # (`docs_drift.legacy_docs`, `docs_state.py show --filter migration`), not this tool's.
    print(f"\n{len(planned)} document(s) to annotate")
    # Refusal is per entry: one bad entry in a 773-entry migration map must not hold back the other 772; each refused one is listed, exit 1.
    if problems:
        print(f"\n{len(problems)} entr{'y' if len(problems) == 1 else 'ies'} refused, file(s) untouched:")
        for line in problems:
            print(f"  REFUSED {line}")
    import docs_readme  # a listing row is the child's kind + one_line: the marked READMEs above each written doc change with it
    written = [p.relative_to(DOCS).as_posix() for p, _, _ in planned]
    if not args.write:
        docs_readme.refresh(written, write=False)
        print("\nDry run. Nothing changed. Pass --write to apply.")
        return 1 if problems else 0
    for path, new, nl in planned:
        write_doc(path, new, nl)
    docs_readme.refresh(written, write=True)
    print(f"\nwrote frontmatter to {len(planned)} document(s)" + (f"; {len(problems)} refused." if problems else "."))
    return 1 if problems else 0


def merge(rel: str, text: str, fields: dict) -> tuple[str, str | None]:
    """(text with `fields` merged into its frontmatter block, None) or ("", why refused). A map value null deletes that field; a field the map does not
    name is kept as written, unjudged (see _invalid)."""
    if not isinstance(fields, dict):
        return "", "entry is not a JSON object of fields"
    # A name outside the set is a typo in the map, never written: it would land in the block as a field nothing reads.
    unknown = sorted(k for k, v in fields.items() if k not in KNOWN and v is not None)
    if unknown:
        return "", f"unknown field(s) {', '.join(unknown)}; known: {', '.join(KNOWN)} (null deletes any field)"
    m = FRONTMATTER.match(text)
    body = text[m.end():] if m else text
    # A body that still opens with a delimiter means the block's end was misread, and wrapping it produces `one_line: ---`. Caught here.
    if body.lstrip("\n").startswith("---") or (not m and text.startswith("---\n")):
        return "", "frontmatter is malformed; repair it by hand before rewriting"
    merged: dict = dict(frontmatter(text))
    for name, value in fields.items():
        if value is None:
            merged.pop(name, None)
        else:
            merged[name] = value if name == "relations" else str(value).strip()
    merged = {k: v for k, v in merged.items() if v not in ("", [])}
    why = _invalid(rel, body, merged, set(fields))
    if why:
        return "", why
    lines = []
    for name in [*KNOWN, *(k for k in merged if k not in KNOWN)]:
        if name not in merged:
            continue
        value = merged[name]
        if isinstance(value, list):
            lines += [f"{name}:", *(f"  - {{type: {r['type']}, to: {str(r['to']).strip()}}}" if isinstance(r, dict) else f"  - {r}" for r in value)]
        else:
            lines.append(f"{name}: {value}")
    return "---\n" + "\n".join(lines) + "\n---\n" + body, None


def _invalid(rel: str, body: str, merged: dict, named: set[str]) -> str | None:
    """Why the merged block is refused; None = valid. Judged: each field the entry names, and the presence of the required ones (`one_line`
    everywhere, `kind` where the path states none). A field the entry leaves alone is not judged: an untouched over-long `one_line` or legacy
    `status` once refused an entry that only set `kind` (V8c: 87 of 104 refusals). Drift reports those (`kind`, `one-line`), each fixed by its own entry."""
    kind = merged.get("kind")
    derived = location_kind(rel, body)
    if "kind" in named and derived and kind:
        return (f"kind {kind!r} -- the path already says {derived!r}; kind is written only inside a working set, map it to null" if kind == derived
                else f"kind {kind!r} contradicts its path, which says {derived!r}")
    if not derived and not kind:
        return f"kind is missing and the path states none: one of {sorted(KINDS)}"
    if not derived and "kind" in named and kind not in KINDS:
        return f"kind {kind!r} is not one of {sorted(KINDS)}"
    one_line = merged.get("one_line") or ""
    if not one_line:
        return "one_line is empty"
    if "one_line" in named and len(one_line.split()) > ONE_LINE_MAX_WORDS:
        return f"one_line is {len(one_line.split())} words, over {ONE_LINE_MAX_WORDS}"
    status = merged.get("status") or ""
    if "status" in named and status and status not in STATUSES:
        return f"status {status!r} is not one of {sorted(STATUSES)}"
    if named & {"status", "superseded_by"} and status == "superseded" and not merged.get("superseded_by"):
        return "status is superseded with no superseded_by -- a reader who remembers the finding must be given its successor, not nothing"
    relations = (merged.get("relations") or []) if "relations" in named else []
    bad = [r for r in relations if not (isinstance(r, dict) and set(r) == {"type", "to"} and RELATION_TYPE.fullmatch(str(r["type"]))
                                        and str(r["to"]).strip() and r["type"] not in RESERVED)] if isinstance(relations, list) else [relations]
    if bad:
        return f"relations entries {bad} -- each needs exactly a lowercase `type` (not {sorted(RESERVED)}) and a `to`"
    return None


if __name__ == "__main__":
    sys.exit(main())
