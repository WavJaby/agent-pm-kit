#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Apply the judgement fields as YAML frontmatter. Dry-run by default.

**Nothing derivable is typed by hand.** Dates, links, section ids, code citations and inbound
references are all read out of the files by `docs_index.py`. Two hand-maintained indexes in
this corpus have drifted, always the same way -- the index older than the file, because people
edit files and nobody edits the index -- and anything derivable that is also typed rots like
that. Every field below fails that test in the other direction: it cannot be recovered from
the document's own text, which is why it has to be written.

`kind` and `one_line` are the original two: a document's job, and what it is for. Neither
decays.

The rest were added because they *do* decay, and storing them as prose is what let them rot. Each one was a measured defect first:

- `status` -- was a prose cell in a hand-written table, recovered by substring-matching a
  hardcoded word list. That check saw **45%** of rows; the row `CLAUDE.md` calls the next step
  ("**P0, the next step**") was invisible to it. The vocabulary is borrowed rather than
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

from _project import RELATION_RESERVED as RESERVED, RELATION_TYPE, repo_root

ROOT = repo_root()
DOCS = ROOT / "docs"

KINDS = {
    "working-state",        # the current mainline; changes as work advances
    "durable-decision",     # conclusions, rejected approaches, traps -- true next month
    "unscheduled-finding",  # identified, deliberately not planned
    "plan",                 # a proposed or in-progress change
    "run-evidence",         # numbers from an actual run
    "paper-study",          # notes on an external paper
    "archive",              # explicitly superseded, kept as history
    "reference",            # how a subsystem works; stable explanation
    "index",                # its job is to list other documents
}

# Borrowed from STALE's CUPMem write-side adjudicator, not invented here: every write is
# resolved into exactly one of these, which is what took it from 8.7% to 68.0%. The names are
# theirs; only the spelling is ours.
#   live       KEEP     -- still the basis for an answer
#   stale      STALE    -- archived, not deleted; true then, do not quote as current
#   superseded REPLACE  -- a successor exists and `superseded_by` names it
#   unknown    UNKNOWN  -- known bad, no established replacement. The state a corpus with only
#                          "live" and "struck through elsewhere" has nowhere to put.
STATUSES = {"live", "stale", "superseded", "unknown"}

# Order is fixed so a diff of two files compares the same line to the same line.
OPTIONAL = ("status", "measured", "derived_from", "superseded_by", "retires_when", "parent", "code_at")


def _split(text: str) -> tuple[str | None, str]:
    """(existing frontmatter, body). A file may already have one; it is replaced, not stacked."""
    if not text.startswith("---\n"):
        return None, text
    end = text.find("\n---\n", 4)
    if end == -1:
        return None, text
    return text[4:end], text[end + 5:]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("data", help="JSON: {docs-relative path: {kind, one_line, parent?, relations?}}")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan")
    args = parser.parse_args()

    entries = json.loads(Path(args.data).read_text(encoding="utf-8"))
    planned: list[tuple[Path, str]] = []
    problems: list[str] = []

    for rel, fields in sorted(entries.items()):
        path = DOCS / rel
        if not path.is_file():
            problems.append(f"{rel}: no such document")
            continue
        kind = fields.get("kind")
        if kind not in KINDS:
            problems.append(f"{rel}: kind {kind!r} is not one of the nine")
            continue
        one_line = (fields.get("one_line") or "").strip()
        if not one_line:
            problems.append(f"{rel}: one_line is empty")
            continue
        if len(one_line.split()) > 15:
            problems.append(f"{rel}: one_line is {len(one_line.split())} words, over 15")
            continue
        # This tool rewrites the whole block, so a mistyped field name is not ignored -- it is
        # deleted, silently, and the next reader sees a document that never had it. Refuse.
        unknown = sorted(set(fields) - {"kind", "one_line", "relations", *OPTIONAL})
        if unknown:
            problems.append(f"{rel}: unknown field(s) {', '.join(unknown)} -- this tool rewrites "
                            f"the block, so an unrecognised name would be dropped, not kept")
            continue
        status = str(fields.get("status") or "").strip()
        if status and status not in STATUSES:
            problems.append(f"{rel}: status {status!r} is not one of {sorted(STATUSES)}")
            continue
        if status == "superseded" and not str(fields.get("superseded_by") or "").strip():
            problems.append(f"{rel}: status is superseded with no superseded_by -- a reader who "
                            f"remembers the finding must be given its successor, not nothing")
            continue

        relations = fields.get("relations") or []
        bad = [r for r in relations if not (isinstance(r, dict) and set(r) == {"type", "to"} and RELATION_TYPE.fullmatch(str(r["type"]))
                                             and str(r["to"]).strip() and r["type"] not in RESERVED)] if isinstance(relations, list) else [relations]
        if bad:
            problems.append(f"{rel}: relations entries {bad} -- each needs exactly a lowercase `type` (not {sorted(RESERVED)}) and a `to`")
            continue

        text = path.read_text(encoding="utf-8")
        existing, body = _split(text)
        # A body that still opens with a delimiter means the split found the wrong end of the
        # block, and wrapping it produces `one_line: ---` -- a file that parses as YAML, reads
        # as nonsense, and only shows up when a generated index prints it. Caught once, here.
        if body.lstrip("\n").startswith("---"):
            problems.append(f"{rel}: frontmatter is malformed; repair it by hand before rewriting")
            continue
        lines = [f"kind: {kind}", f"one_line: {one_line}"]
        for name in OPTIONAL:
            value = str(fields.get(name) or "").strip()
            if value:
                lines.append(f"{name}: {value}")
        if relations:
            lines += ["relations:", *(f"  - {{type: {r['type']}, to: {str(r['to']).strip()}}}" for r in relations)]
        planned.append((path, "---\n" + "\n".join(lines) + "\n---\n" + body))
        print(f"  {rel:58} {kind}" + ("   (replacing existing frontmatter)" if existing else ""))

    if problems:
        print(f"\n{len(problems)} problem(s):")
        for line in problems:
            print(f"  {line}")
        raise SystemExit("refusing to write while any entry is invalid")

    covered = {p.relative_to(DOCS).as_posix() for p, _ in planned}
    missing = sorted({p.relative_to(DOCS).as_posix() for p in DOCS.rglob("*.md")
                      if ".uv-cache" not in p.parts} - covered)
    print(f"\n{len(planned)} document(s) to annotate; {len(missing)} not covered by this data:")
    for rel in missing:
        print(f"  {rel}")
    if not args.write:
        print("\nDry run. Nothing changed. Pass --write to apply.")
        return 0
    for path, text in planned:
        path.write_text(text, encoding="utf-8")
    print(f"\nwrote frontmatter to {len(planned)} document(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
