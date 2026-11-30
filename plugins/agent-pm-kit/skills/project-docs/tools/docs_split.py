#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Split one document into a file per identified section, rewriting every reference.

`REPORT.md` is twenty-two findings in one file: R1 through R20, each with its own status (R18
DONE, R20 not scheduled), its own date, and 99 lines to itself at the median. One file-level
`status` is false for all of them at once, which is the argument for the split.

The objection that killed splitting *by section* elsewhere -- 503 sections at a 23-line median,
and an order that would have to be encoded in filenames -- does not apply here. `R18` is an
**identity**, not a position: adding R21 renames nothing, and the file keeps its own number as
its name. That is the same reason qualified names beat line numbers everywhere else in this
tree.

Only sections whose heading carries an id are split out. Anything before the first one is the
preamble and stays in the original file, which becomes the set's `README.md`.

References are rewritten in the same pass, for the same reason `docs_move.py` does it: doing
the two halves separately is what left `docs/model-workers-inventory.md` dangling.

Default: dry-run
"""

from __future__ import annotations

import argparse
import posixpath
import re
import sys
from pathlib import Path

from _project import (
    FRONTMATTER,
    HEADING_DECOR,
    HEADING_HASHES,
    SECTION_ID_BODY,
    SECTION_ID_END,
    repo_root,
)

ROOT = repo_root()
DOCS = ROOT / "docs"
SCAN = ("docs", "scripts", "CLAUDE.md", "AGENTS.md")

# group 1 is the heading level, which is what decides where a split cuts.
SECTION_ID = re.compile(rf"^({HEADING_HASHES}){HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")


def _files() -> list[Path]:
    out: list[Path] = []
    for entry in SCAN:
        target = ROOT / entry
        if target.is_file():
            out.append(target)
        elif target.is_dir():
            out += [p for p in target.rglob("*")
                    if p.is_file() and ".uv-cache" not in p.parts
                    and p.suffix in {".md", ".py", ".json", ".txt"}]
    return sorted(out)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", help="docs-relative file to split, e.g. REPORT.md")
    parser.add_argument("into", help="docs-relative directory to split it into, e.g. report")
    parser.add_argument("--level", type=int, default=2, help="heading level that starts a section (default: %(default)s)")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan")
    args = parser.parse_args()

    src = DOCS / args.source
    if not src.is_file():
        raise SystemExit(f"docs/{args.source} does not exist")
    if (DOCS / args.into).exists() and any((DOCS / args.into).iterdir()):
        raise SystemExit(f"docs/{args.into} already exists and is not empty")

    text = src.read_text(encoding="utf-8")
    fm = FRONTMATTER.match(text)
    body = text[fm.end():] if fm else text
    lines = body.splitlines()

    starts = [(i, m.group(2)) for i, line in enumerate(lines)
              if (m := SECTION_ID.match(line)) and len(m.group(1)) == args.level]
    if not starts:
        raise SystemExit(f"no level-{args.level} headings carrying an id; nothing to split")

    seen: dict[str, int] = {}
    for _i, sid in starts:
        if sid in seen:
            raise SystemExit(f"id `{sid}` appears twice; resolve the duplicate before splitting "
                             "-- two files cannot share a name, and a reference to it is already ambiguous")
        seen[sid] = 1

    preamble = "\n".join(lines[:starts[0][0]]).rstrip()
    pieces: list[tuple[str, str]] = []
    for k, (i, sid) in enumerate(starts):
        end = starts[k + 1][0] if k + 1 < len(starts) else len(lines)
        pieces.append((sid, "\n".join(lines[i:end]).rstrip() + "\n"))

    # A reference to `REPORT.md` R19 becomes a reference to `report/R19.md`. Both the prose form
    # (`` `REPORT.md`, R11 ``) and the anchor form survive here, so both are rewritten.
    old_name = args.source
    edits: dict[Path, str] = {}
    manual: list[str] = []
    total = 0
    for citing in _files():
        if citing == src:
            continue
        try:
            content = citing.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        here = citing.relative_to(DOCS).as_posix() if DOCS in citing.parents else ""
        count = 0
        # Section-specific references first, then whatever still names the old file. Doing only
        # the first left fourteen bare `REPORT.md` mentions pointing at a file this command had
        # just deleted -- the split repaired the references it understood and broke the rest.
        # A general reference belongs to the set, so it lands on the set's README.
        for sid, _ in pieces:
            target = f"{args.into}/{sid}.md"
            rel = posixpath.relpath(f"docs/{target}", posixpath.dirname(f"docs/{here}")) if here else f"docs/{target}"
            for pattern in (
                rf"`{re.escape(old_name)}`((?:[^`\n]{{0,40}}?))\b{re.escape(sid)}\b",
                rf"\]\({re.escape(old_name)}#[^)]*{re.escape(sid.lower())}[^)]*\)",
            ):
                # `rel` bound as a default: the lambda is called inside subn so late binding
                # happens to work today, and would stop working the moment this is deferred.
                content, n = re.subn(
                    pattern,
                    lambda m, to=rel: f"`{to}`" + (m.group(1) if m.lastindex else ""),
                    content,
                )
                count += n
        readme = posixpath.relpath(f"docs/{args.into}/README.md",
                                   posixpath.dirname(f"docs/{here}")) if here else f"docs/{args.into}/README.md"
        content, n = re.subn(rf"`(?:docs/)?{re.escape(old_name)}`", f"`{readme}`", content)
        count += n
        if not count:
            continue
        # A `.md` or a `.json` manifest naming a document is a reference: something a reader or
        # a gate follows, and rewriting it is the whole point. Prose *about* the corpus inside a
        # tool's own docstring is not -- this script's own explanation of why REPORT.md is split
        # matched three times, and rewriting it would have mangled the sentence that documents
        # the behaviour. Code cannot be told apart from prose automatically, so it is reported.
        if citing.suffix in {".md", ".json"}:
            edits[citing] = content
            total += count
            print(f"  {citing.relative_to(ROOT).as_posix()}: {count} reference(s)")
        else:
            manual.append(f"{citing.relative_to(ROOT).as_posix()}: {count} match(es), not rewritten")

    print(f"\n{len(pieces)} section(s) out of docs/{args.source} into docs/{args.into}/:")
    for sid, chunk in pieces:
        print(f"  {args.into}/{sid}.md   {len(chunk.splitlines()):4} lines")
    print(f"  {args.into}/README.md  {len(preamble.splitlines()):4} lines (preamble)")
    print(f"{total} reference(s) to rewrite in {len(edits)} file(s)")
    if manual:
        print(f"\n{len(manual)} match(es) in code, left alone -- check by hand:")
        for line in manual:
            print(f"  {line}")

    if not args.write:
        print("\nDry run. Nothing changed. Pass --write to apply.")
        return 0

    out = DOCS / args.into
    out.mkdir(parents=True, exist_ok=True)
    head = fm.group(1) if fm else ""
    for sid, chunk in pieces:
        (out / f"{sid}.md").write_text(chunk, encoding="utf-8")
    (out / "README.md").write_text((f"---\n{head}\n---\n" if head else "") + preamble + "\n", encoding="utf-8")
    for path, content in edits.items():
        path.write_text(content, encoding="utf-8")
    src.unlink()
    print(f"\nwrote {len(pieces) + 1} file(s), rewrote {total} reference(s), removed docs/{args.source}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
