#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Renumber a section id and rewrite its references in one operation. Dry-run by default.

Same rule as `docs_move.py`, one level down: the id change and the reference rewrite are one
write or the second half does not happen. Two dangling references in this corpus are what a
split operation leaves behind.

A section id is **not** a path, and that is what makes this tool different from `docs_move.py`.
`S1` names a mixed-batch step, a scheduler contract in `CLAUDE.md`, and nothing at all in half
the files that contain the token; `A3` names a model-workers step and a paging step; `O4` names
an occupancy step and an output contract. The namespace is the file, so a global rewrite of a
bare id is not a rename, it is corruption. Three of the seven ids renumbered here had a
same-token collision in another namespace, so this is the normal case, not the pathological one.

⇒ nothing is rewritten by pattern. The tool finds every mention, groups it by how strong the
attribution is, and **refuses to write while any mention in the owning file is unclassified**.
The operator says which mentions follow the renamed heading (`--ref`) and which stay with the
id that keeps the name (`--keep`); both are applied in the same write as the heading.

  FILE:LINE:NEW   the heading at LINE gets id NEW; the old id is read from the heading
  --prefix        keep the heading text verbatim and prepend `NEW -- `

`--prefix` exists because substituting the token can make the heading false. `### G1 landed` becomes `### G1b landed`, which says a step named G1b landed, and no such step exists -- the section is G1's own close-out. Prefixing keeps the sentence true and leaves the quoted heading text intact for anything citing it by phrase, which one archive entry does.

Default: dry-run
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

from _project import HEADING_DECOR, HEADING_HASHES, INDEX as INDEX_REL, SECTION_ID_BODY, SECTION_ID_END, instruction_files, read_doc, repo_root, write_doc

ROOT = repo_root()
DOCS = ROOT / "docs"
# Same reach as docs_move.py: a gate manifest or a script comment naming an id is a reference.
SCAN = ("docs", "scripts")
# group 1 is the heading prefix, kept so a rewrite puts the new id back under the same heading.
SECTION_ID = re.compile(rf"^({HEADING_HASHES}{HEADING_DECOR})({SECTION_ID_BODY}){SECTION_ID_END}")


def _files() -> list[Path]:
    out: list[Path] = instruction_files(ROOT)
    for entry in SCAN:
        target = ROOT / entry
        if target.is_file():
            out.append(target)
        elif target.is_dir():
            # `.index.json` is derived from the corpus by query/docs_index.py -- rewriting it
            # here would put a hand-edited value where the extractor's is the only true one.
            out += [p for p in target.rglob("*")
                    if p.is_file() and ".uv-cache" not in p.parts and p != DOCS / INDEX_REL
                    and p.suffix in {".md", ".py", ".json", ".txt"}]
    return sorted(out)


def _mention(old: str) -> re.Pattern:
    """`O4` in `O1-O4` is a mention and must be reported; `A2e` in `A2e-2` is a different id.

    Hence the asymmetry: a hyphen before the token joins nothing (it is a range or a dash), a
    hyphen after it is part of a compound id and means this is not the token at all.
    """
    return re.compile(rf"(?<![A-Za-z0-9_]){re.escape(old)}(?![A-Za-z0-9-])")


def _names(text: str, owner: str, citing: Path) -> bool:
    """Does this file name the owning document? Only then can a bare id be attributed to it.

    A bare basename counts only from the same directory: `PLAN.md` names six files here, so
    outside the owner's own folder it attributes nothing.
    """
    if any(form in text for form in (f"docs/{owner}", owner)):
        return True
    return citing.parent == (DOCS / owner).parent and Path(owner).name in text


def _spec(raw: str) -> tuple[str, int, str]:
    parts = raw.split(":")
    if len(parts) != 3 or not parts[1].isdigit():
        raise SystemExit(f"'{raw}' is not FILE:LINE:NEW")
    return parts[0], int(parts[1]), parts[2]


def _site(raw: str) -> tuple[str, str]:
    file, _, line = raw.rpartition(":")
    if not file or not (line.isdigit() or line == "*"):
        raise SystemExit(f"'{raw}' is not FILE:LINE (or FILE:* for every remaining mention)")
    return file, line


def _lines(path: Path, nls: dict[Path, str]) -> list[str]:
    """The file's lines, split on \\n so the join restores it byte for byte; its line ending goes into `nls` for write_doc."""
    text, nls[path] = read_doc(path)
    return text.split("\n")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("renames", nargs="+", metavar="FILE:LINE:NEW",
                        help="docs-relative file, the heading's line, and the id it takes")
    parser.add_argument("--prefix", action="store_true",
                        help="prepend `NEW -- ` instead of substituting the id token in the heading")
    parser.add_argument("--ref", action="append", default=[], metavar="FILE:LINE",
                        help="a mention that follows the renamed heading; rewritten in the same write")
    parser.add_argument("--keep", action="append", default=[], metavar="FILE:LINE",
                        help="a mention that stays with the id keeping its name; `FILE:*` for all remaining")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan and changes nothing")
    args = parser.parse_args()

    refs = {_site(r) for r in args.ref}
    keeps = {_site(k) for k in args.keep}
    edits: dict[Path, list[str]] = {}
    nls: dict[Path, str] = {}  # each edited file's own line ending, kept on write
    unresolved: list[str] = []

    for raw in args.renames:
        rel, line_no, new = _spec(raw)
        path = DOCS / rel
        if not path.is_file():
            raise SystemExit(f"docs/{rel} does not exist")
        lines = edits.get(path) or _lines(path, nls)
        edits[path] = lines
        if not 1 <= line_no <= len(lines):
            raise SystemExit(f"docs/{rel} has no line {line_no}")
        heading = SECTION_ID.match(lines[line_no - 1])
        if not heading:
            raise SystemExit(f"docs/{rel}:{line_no} is not a heading carrying a section id:\n  {lines[line_no - 1]}")
        old = heading.group(2)
        # An id that already exists in this file is not a renumbering, it is a second duplicate.
        # The resolution this ran under proposed `A2e-3` for a file that already had one.
        clash = [i for i, ln in enumerate(lines, 1)
                 if (m := SECTION_ID.match(ln)) and m.group(2) == new and i != line_no]
        if clash:
            raise SystemExit(f"docs/{rel} already uses `{new}` at line {clash[0]}; pick an unused id")

        before = lines[line_no - 1]
        if args.prefix:
            lines[line_no - 1] = f"{heading.group(1)}{new} -- {before[len(heading.group(1)):]}"
        else:
            lines[line_no - 1] = before.replace(old, new, 1)
        print(f"docs/{rel}:{line_no}  `{old}` -> `{new}`")
        print(f"  - {before}")
        print(f"  + {lines[line_no - 1]}")

        pattern = _mention(old)
        census: dict[str, list[tuple[Path, int, str]]] = defaultdict(list)
        for citing in _files():
            try:
                text = citing.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            # The renamed heading itself is not a mention of its own old id.
            hits = [(i, ln) for i, ln in enumerate(text.splitlines(), 1)
                    if pattern.search(ln) and not (citing == path and i == line_no)]
            if not hits:
                continue
            where = "own file" if citing == path else (
                "names the owning document" if _names(text, rel, citing) else "another namespace, untouched")
            census[where] += [(citing, i, ln) for i, ln in hits]

        for where in ("own file", "names the owning document", "another namespace, untouched"):
            sites = census.get(where, [])
            if not sites:
                continue
            print(f"  {len(sites)} mention(s) of `{old}` -- {where}")
            for citing, i, ln in sites:
                cite = citing.relative_to(ROOT).as_posix()
                key, wild = (cite.removeprefix("docs/"), str(i)), (cite.removeprefix("docs/"), "*")
                mark = " "
                if (key[0], key[1]) in refs:
                    text_lines = edits.get(citing) or _lines(citing, nls)
                    edits[citing] = text_lines
                    text_lines[i - 1] = pattern.sub(new, text_lines[i - 1])
                    mark = "R"
                elif key in keeps or wild in keeps:
                    mark = "K"
                elif where == "own file":
                    unresolved.append(f"{cite}:{i}")
                print(f"    [{mark}] {cite}:{i}  {ln.strip()[:110]}")
        print()

    if unresolved:
        print(f"{len(unresolved)} mention(s) in an owning file are unclassified. A bare id cannot be\n"
              "attributed by pattern -- read each and pass --ref (follows the renamed heading) or\n"
              "--keep (stays with the id that keeps its name). `FILE:*` keeps every remaining one.")
        for site in unresolved:
            print(f"  {site}")
        return 1
    if not args.write:
        print("Dry run. Nothing changed. Pass --write to apply.")
        return 0

    for path, lines in edits.items():
        write_doc(path, "\n".join(lines), nls[path])
    print(f"Wrote {len(edits)} file(s). Run the drift gate to confirm the duplicate is gone and "
          "nothing new dangles.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
