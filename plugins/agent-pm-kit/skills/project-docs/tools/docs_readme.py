#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Regenerate a directory's listing from its children's frontmatter. Dry-run by default.

This is the payoff for keeping `kind` and `one_line` in frontmatter and nothing else there. An
index built by hand goes stale in one direction only -- older than the files, because people
edit files and nobody edits the index -- and this corpus proved it four times before anyone
went looking. A generated listing cannot: it has no separate copy to fall behind.

A doc that `docs_drift.legacy_marks` lists (`migration: incremental`, an older layout) gets ` legacy` after its name.

Only the block between the markers is written. The prose above and below is the author's and is
never touched, so a README stays a document that happens to carry a table, not a table:

    <!-- index:begin -->
    | Document | Kind | What it is for |
    ...
    <!-- index:end -->

A directory with no markers is skipped and reported. Adding them is the opt-in, and doing it by
hand once is the point -- nothing here inserts itself into a file that did not ask.

The tools that move or rewrite docs (docs_move, docs_frontmatter, docs_split) regenerate the listings they affect themselves (`refresh`); run this
by hand after creating or editing a doc without them, or when drift reports `generated-stale`.

Default: dry-run
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from _project import FRONTMATTER, INDEX_BEGIN as BEGIN, INDEX_END as END, doc_kind, is_private, is_unmanaged, read_doc, repo_root, write_doc

ROOT = repo_root()
DOCS = ROOT / "docs"


def _fields(path: Path) -> dict[str, str]:
    """Frontmatter scalars, `kind` = the effective one (`doc_kind`: the path's where it states one)."""
    text = path.read_text(encoding="utf-8")
    fm = FRONTMATTER.match(text)
    out = {k.strip(): v.strip() for k, _, v in (line.partition(":") for line in fm.group(1).splitlines()) if v.strip()} if fm else {}
    kind = doc_kind(path.relative_to(DOCS).as_posix(), text, out.get("kind"))
    return {**out, "kind": kind} if kind else out


def _sort_key(name: str) -> tuple:
    """Numeric where the name is an id (`R2` before `R10`), alphabetical otherwise."""
    m = re.fullmatch(r"([A-Z]+)(\d+)([a-z]?)", Path(name).stem)
    return (0, m.group(1), int(m.group(2)), m.group(3)) if m else (1, name, 0, "")


def _lists(sub: Path, parent: str) -> bool:
    """A subdirectory a listing names: same half as its parent (the public root never names .agent), no unmanaged or dot dirs."""
    rel = sub.relative_to(DOCS).as_posix()
    return sub.is_dir() and not sub.name.startswith(".") and not is_unmanaged(rel) and is_private(rel) == is_private(parent)


def render(directory: Path) -> str:
    """The listing table; "" when the directory holds nothing to list."""
    from docs_drift import legacy_marks, legacy_tag  # deferred: drift imports this module too; computed once per process

    marks = legacy_marks()
    rows = []
    parent = directory.relative_to(DOCS).as_posix()
    for child in sorted(directory.glob("*.md"), key=lambda p: _sort_key(p.name)):
        if child.name == "README.md":
            continue
        f = _fields(child)
        # Listed either way. A child with no frontmatter is a gap someone has to fill, and
        # leaving it out of the table would hide exactly the document nobody has classified.
        rows.append((child.name, legacy_tag(marks, child.relative_to(DOCS).as_posix()), f.get("kind", "**?**"), f.get("one_line", "**no frontmatter**")))
    for sub in sorted(d for d in directory.iterdir() if _lists(d, parent)):
        entry = sub / "README.md"
        f = _fields(entry) if entry.exists() else {}
        rows.append((f"{sub.name}/", "", f.get("kind", "—"), f.get("one_line", "")))
    if not rows:
        return ""
    out = ["| Document | Kind | What it is for |", "| --- | --- | --- |"]
    out += [f"| [`{n}`]({n}){m} | {k} | {o} |" for n, m, k, o in rows]
    return "\n".join(out)


def regenerate(readme: Path, text: str) -> tuple[str | None, str | None]:
    """(text with the index block re-rendered, None) or (None, why skipped). The one splice `--write` and drift `generated-stale` share."""
    if BEGIN not in text or END not in text:
        return None, "no index markers"
    table = render(readme.parent)
    table = f"{table}\n" if table else ""  # nothing to list: an empty block, so no row outlives its file
    head, rest = text.split(BEGIN, 1)
    _old, tail = rest.split(END, 1)
    return f"{head}{BEGIN}\n{table}{END}{tail}", None


def refresh(rels: list[str], *, write: bool, say=print) -> int:
    """The one way a doc-changing tool keeps listings current (docs_move, docs_frontmatter, docs_split call it after writing): every README with
    index markers on the parent chain of each docs-relative path in `rels` -- its own directory's (lists it) and each ancestor's (lists a
    subdirectory by its README, and a move adds or empties one) -- is regenerated. Pass old and new paths of a move. Creates no README.
    write False: names the READMEs that may change (the files are not written yet, so nothing can be rendered). -> READMEs rewritten."""
    dirs: dict[Path, None] = {}
    for rel in rels:
        parts = rel.strip("/").split("/")[:-1]
        for i in range(len(parts), -1, -1):
            dirs[DOCS.joinpath(*parts[:i])] = None
    n = 0
    for directory in dirs:
        readme = directory / "README.md"
        if not readme.is_file():
            continue
        text, nl = read_doc(readme)
        if BEGIN not in text:
            continue
        rel = readme.relative_to(DOCS).as_posix()
        if not write:
            say(f"  docs/{rel}: index may change -- regenerated on --write")
            continue
        new, _why = regenerate(readme, text)
        if new is not None and new != text:
            write_doc(readme, new, nl)
            say(f"  docs/{rel}: index regenerated")
            n += 1
    return n


def _directory(arg: str) -> Path:
    """A directory argument -> its path under docs/: docs-relative (`.agent/plan/x`), root-relative (`docs/.agent/plan/x`) or a filesystem path.
    Not an existing directory under docs/ -> SystemExit naming the forms, never a misleading "no README.md"."""
    for cand in (DOCS / arg, ROOT / arg, Path(arg)):
        cand = cand.resolve()
        if cand.is_dir() and (cand == DOCS.resolve() or DOCS.resolve() in cand.parents):
            return DOCS / cand.relative_to(DOCS.resolve())
    raise SystemExit(f"'{arg}' is not a directory under docs/ (docs-relative `.agent/plan/x`, root-relative `docs/.agent/plan/x` or a path)")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("dirs", nargs="*", help="docs-relative directories; default every one holding a README")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan")
    args = parser.parse_args()

    targets = [_directory(d) for d in args.dirs] if args.dirs else sorted(
        {p.parent for p in DOCS.rglob("README.md") if ".uv-cache" not in p.parts})
    skipped, planned = [], []

    for directory in targets:
        readme = directory / "README.md"
        if not readme.is_file():
            skipped.append(f"{directory.relative_to(DOCS).as_posix()}: no README.md")
            continue
        text, nl = read_doc(readme)
        new, why = regenerate(readme, text)
        if new is None:
            skipped.append(f"{readme.relative_to(DOCS).as_posix()}: {why}")
        elif new != text:
            planned.append((readme, new, max(new.split(BEGIN, 1)[1].split(END, 1)[0].count("\n") - 3, 0), nl))

    for readme, _new, rows, _nl in planned:
        print(f"  {readme.relative_to(DOCS).as_posix():40} {rows} row(s)")
    if skipped:
        print(f"\n{len(skipped)} skipped:")
        for line in skipped:
            print(f"  {line}")
    print(f"\n{len(planned)} README(s) to regenerate.")
    if not args.write:
        print("Dry run. Nothing changed. Pass --write to apply.")
        return 0
    for readme, new, _rows, nl in planned:
        write_doc(readme, new, nl)
    print(f"regenerated {len(planned)} README(s).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
