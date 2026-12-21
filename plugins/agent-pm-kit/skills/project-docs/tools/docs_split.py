#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Split one document into a file per identified section, rewriting every reference.

`REPORT.md` is twenty-two findings in one file: R1 through R20, each with its own status (R18 DONE, R20 not scheduled), its own date, and 99 lines to itself at the median. One file-level `status` is false for all of them at once, which is the argument for the split.

The objection that killed splitting *by section* elsewhere -- 503 sections at a 23-line median, and an order that would have to be encoded in filenames -- does not apply here. `R18` is an **identity**, not a position: adding R21 renames nothing, and the file keeps its own number as its name. That is the same reason qualified names beat line numbers everywhere else in this tree.

Only sections whose heading carries an id are split out. Anything before the first one is the preamble and goes to the set's `README.md`, with the source's frontmatter and index markers (the listing is generated). INTO = the source's own directory and the source is that directory's README.md: the README stays in place as the set README (`plan/x/README.md` -> `plan/x/<id>.md` + `plan/x/README.md`), so the topic keeps its index and nobody repoints to it. Otherwise INTO must be new or empty and the source is removed.

Each section file gets stub frontmatter: `one_line` = the heading text after the id (first 15 words), `kind` = the source's, written only where the new location states none. Relative links inside a moved section follow its new depth (docs_move's rewrite, one implementation).

References are rewritten in the same pass, for the same reason `docs_move.py` does it: doing the two halves separately is what left `docs/model-workers-inventory.md` dangling. Rewritten: what docs_move rewrites (`docs_move.rewritable`: .md / .json under docs/, root CLAUDE.md / AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md; generated .claude/CLAUDE.md excluded); any other match is listed. Ledger `node` / `at` / `nodes` fields follow too, under the ledger lock (`_project.rewrite_ledger_nodes`, docs_move's implementation): `<source>#<id>` of a split section -> `<into>/<id>.md#<id>`, any other naming of the source -> the set README. Line endings: each file keeps its own; new files take the source's. From a linked worktree a split that would rewrite them is refused.

Default: dry-run
"""

from __future__ import annotations

import argparse
import posixpath
import re
import sys

from _project import (
    FRONTMATTER,
    HEADING_DECOR,
    HEADING_HASHES,
    INDEX_BEGIN,
    INDEX_END,
    LEDGER,
    ONE_LINE_MAX_WORDS,
    SECTION_ID_BODY,
    SECTION_ID_END,
    doc_kind,
    frontmatter,
    location_kind,
    read_doc,
    repo_root,
    rewrite_ledger_nodes,
    write_doc,
)
from docs_move import _files, _Moves, _read, _rewrite, rewritable

ROOT = repo_root()
DOCS = ROOT / "docs"

# group 1 is the heading level, which is what decides where a split cuts.
SECTION_ID = re.compile(rf"^({HEADING_HASHES}){HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")


def _one_line(heading: str, sid: str) -> str:
    """Heading text after the id, markdown decoration and leading separators dropped, cut to the one_line budget; the id when nothing is left."""
    m = SECTION_ID.match(heading)
    rest = re.sub(r"[*_`~]", "", heading[m.end():] if m else heading).strip().lstrip(".:-–— ").strip()
    words = rest.split()[:ONE_LINE_MAX_WORDS]
    return " ".join(words) or sid


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", help="docs-relative file to split, e.g. REPORT.md")
    parser.add_argument("into", help="docs-relative directory to split it into, e.g. report; the source's own directory when the source is its README.md")
    parser.add_argument("--level", type=int, default=2, help="heading level that starts a section (default: %(default)s)")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan")
    args = parser.parse_args()

    source = posixpath.normpath(args.source.replace("\\", "/"))
    into = posixpath.normpath(args.into.replace("\\", "/"))
    src = DOCS / source
    if not src.is_file():
        raise SystemExit(f"docs/{source} does not exist")
    in_place = into == posixpath.dirname(source)
    if in_place and posixpath.basename(source) != "README.md":
        raise SystemExit(f"into is docs/{source}'s own directory: allowed only when the source is that directory's README.md (it stays as the set README)")
    if not in_place and (DOCS / into).exists() and any((DOCS / into).iterdir()):
        raise SystemExit(f"docs/{into} already exists and is not empty")

    text, nl = read_doc(src)
    fm = FRONTMATTER.match(text)
    body = text[fm.end():] if fm else text
    lines = body.split("\n")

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
    taken = [f"{into}/{sid}.md" for _i, sid in starts if (DOCS / into / f"{sid}.md").exists()]
    if taken:
        raise SystemExit(f"target(s) already exist: {', '.join(taken)}")

    kind = doc_kind(source, text, str(frontmatter(text).get("kind") or "") or None)
    # A general reference to the source belongs to the set, so it lands on the set's README; the moved sections' own links follow the new depth.
    moves = _Moves(ROOT, [(source, f"{into}/README.md")])
    old_dir, new_dir = posixpath.dirname(f"docs/{source}"), f"docs/{into}"
    pieces: list[tuple[str, str]] = []
    unkinded: list[str] = []
    relinked = 0
    for k, (i, sid) in enumerate(starts):
        end = starts[k + 1][0] if k + 1 < len(starts) else len(lines)
        chunk = "\n".join(lines[i:end]).rstrip() + "\n"
        chunk, n = _rewrite(chunk, old_dir, new_dir, moves, archive=False)
        relinked += n
        rel = f"{into}/{sid}.md"
        front = f"one_line: {_one_line(lines[i], sid)}\n"
        if not location_kind(rel, chunk):
            if kind:
                front = f"kind: {kind}\n{front}"
            else:
                unkinded.append(rel)
        pieces.append((sid, f"---\n{front}---\n\n{chunk}"))
    preamble, n = _rewrite("\n".join(lines[:starts[0][0]]).rstrip(), old_dir, new_dir, moves, archive=False)
    relinked += n
    if INDEX_BEGIN not in preamble:
        preamble = f"{preamble}\n\n{INDEX_BEGIN}\n{INDEX_END}" if preamble.strip() else f"\n{INDEX_BEGIN}\n{INDEX_END}"
    readme_text = (fm.group(0) if fm else "") + preamble + "\n"

    # A reference to `REPORT.md` R19 becomes a reference to `report/R19.md`. Both the prose form (`` `REPORT.md`, R11 ``) and the anchor form
    # survive here, so both are rewritten.
    edits: dict = {}
    manual: list[str] = []
    total = 0
    for citing in _files(ROOT):
        if citing == src:
            continue
        found = _read(citing)
        if found is None:
            continue
        content, cnl = found
        here = citing.relative_to(DOCS).as_posix() if DOCS in citing.parents else ""
        count = 0
        # Section-specific references first, then whatever still names the old file. Doing only the first left fourteen bare `REPORT.md`
        # mentions pointing at a file this command had just deleted -- the split repaired the references it understood and broke the rest.
        for sid, _ in pieces:
            target = f"{into}/{sid}.md"
            rel = posixpath.relpath(f"docs/{target}", posixpath.dirname(f"docs/{here}")) if here else f"docs/{target}"
            for pattern in (
                rf"`{re.escape(source)}`((?:[^`\n]{{0,40}}?))\b{re.escape(sid)}\b",
                rf"\]\({re.escape(source)}#[^)]*{re.escape(sid.lower())}[^)]*\)",
            ):
                # `rel` bound as a default: the lambda is called inside subn; late binding would break the moment this is deferred.
                content, n = re.subn(pattern, lambda m, to=rel: f"`{to}`" + (m.group(1) if m.lastindex else ""), content)
                count += n
        # Then every other form (relative link, docs-relative, `docs/...`) of a general reference, by docs_move's rule: it lands on the set README.
        # In place the README is the source itself, so nothing changes.
        rel_dir = posixpath.dirname(citing.relative_to(ROOT).as_posix())
        content, n = _rewrite(content, rel_dir, rel_dir, moves, archive=False)
        count += n
        if not count:
            continue
        rel_path = citing.relative_to(ROOT).as_posix()
        if rewritable(rel_path):
            edits[citing] = (content, cnl)
            total += count
            print(f"  {rel_path}: {count} reference(s)")
        else:
            manual.append(f"{rel_path}: {count} match(es), not rewritten")

    # Ledger rows cite sections as `doc#id` (commit, dispatch, request rows): a split section's anchor lands on its own file, anchor kept (the
    # section heading, and so the graph node docs_state joins on, is `into/<id>.md#<id>`); any other naming of the source goes to the set README.
    split_ids = {sid for sid, _ in pieces}
    src_path = posixpath.normpath(f"docs/{source}")

    def ledger_after(path: str, anchor: str) -> str:
        return f"docs/{into}/{anchor}.md" if path == src_path and anchor in split_ids else moves.after(path)

    ledger_hits = rewrite_ledger_nodes(DOCS, ledger_after, write=False)
    if ledger_hits:
        print(f"  docs/{LEDGER}: {ledger_hits} node field(s)")

    print(f"\n{len(pieces)} section(s) out of docs/{source} into docs/{into}/:")
    for sid, chunk in pieces:
        print(f"  {into}/{sid}.md   {len(chunk.splitlines()):4} lines")
    print(f"  {into}/README.md  {len(preamble.splitlines()):4} lines (preamble + index{', the source in place' if in_place else ''})")
    print(f"{relinked} link(s) inside moved sections follow the new depth; {total} reference(s) to rewrite in {len(edits)} file(s)")
    if unkinded:
        print(f"\nno kind for {len(unkinded)} file(s): the source has none and the location states none -- write one (docs_frontmatter.py):")
        for rel in unkinded:
            print(f"  {rel}")
    if manual:
        print(f"\n{len(manual)} match(es) outside the rewritten set, left alone -- check by hand:")
        for line in manual:
            print(f"  {line}")

    if not args.write:
        print("\nDry run. Nothing changed. Pass --write to apply.")
        return 0

    out = DOCS / into
    for sid, chunk in pieces:
        write_doc(out / f"{sid}.md", chunk, nl)
    write_doc(out / "README.md", readme_text, nl)
    for path, (content, cnl) in edits.items():
        write_doc(path, content, cnl)
    if not in_place:
        src.unlink()
    if ledger_hits:
        rewrite_ledger_nodes(DOCS, ledger_after, write=True)
    import docs_readme  # listings are generated from the new files' frontmatter, so after they exist: the set README and every marked one above
    docs_readme.refresh([source, f"{into}/README.md"], write=True)
    print(f"\nwrote {len(pieces) + 1} file(s), rewrote {total} reference(s)" + ("." if in_place else f", removed docs/{source}."))
    return 0


if __name__ == "__main__":
    sys.exit(main())
