#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Move a document, data file or directory and rewrite every reference. Dry-run by default.

A path is a path: a `.sql` dump cited by a stage log and a `.md` cited by an index break the same
way, so the rewrite rule does not care about the suffix. Only two things are `.md`-specific and
both are guarded below -- the ambiguous-basename check, and repointing the moved file's own
outbound relative links, which a `.json` does not have.

Moving a file by hand is what produced two of the dangling references the drift gate reports:
`docs/model-workers-inventory.md` and `docs/mt3_pop_music_failure_analysis.md` are both named
with authority by documents that were never updated when the target moved or was renamed. The
move and the rewrite have to be one operation or the second half does not happen.

References are rewritten in three shapes, because the corpus uses all three:

  [text](path/to/doc.md)   a link, and its path is relative to the citing file
  `path/to/doc.md`         a backticked path
  `doc.md`                 a bare basename, left alone unless the basename itself changes

The last is why a rename is riskier than a move: `PLAN.md`, `README.md` and `EVIDENCE.md` each
name six or more files here, so a bare mention cannot be rewritten safely and is reported for a
human instead.

Default: dry-run
"""

from __future__ import annotations

import argparse
import posixpath
import re
import shutil
import sys
from pathlib import Path

from _project import repo_root

# Everything that can name a document, not only prose: a gate manifest or a script comment
# citing an evidence file is a reference like any other, and breaking one is silent.
SCAN = ("docs", "scripts", "CLAUDE.md", "AGENTS.md")


def _files(root: Path) -> list[Path]:
    out: list[Path] = []
    for entry in SCAN:
        target = root / entry
        if target.is_file():
            out.append(target)
        elif target.is_dir():
            out += [p for p in target.rglob("*")
                    if p.is_file() and ".uv-cache" not in p.parts and p.suffix in {".md", ".py", ".json", ".txt"}]
    return sorted(out)


def _read(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def _rewrite(root: Path, text: str, citing: Path, old: str, new: str, *, directory: bool = False) -> tuple[str, int]:
    """Rewrite references to `old` (docs-relative) as `new`, from `citing`'s point of view.

    A **directory** move must also rewrite everything *inside* it: renaming `reports/` to `data/`
    left `docs/reports/output-retain.txt` in four documents, because only references to the moved
    path itself were matched and every reference here names a file, not the directory. So a
    directory match accepts a path tail.
    """
    hits = 0
    ROOT, DOCS = root, root / "docs"
    here = citing.parent
    old_abs, new_abs = f"docs/{old}", f"docs/{new}"

    def rel(target: str) -> str:
        try:
            return posixpath.relpath(f"docs/{target}", here.relative_to(ROOT).as_posix())
        except ValueError:
            return f"docs/{target}"

    forms = [(old_abs, new_abs), (old, new)]
    # A file inside a moved directory moves with it: its relative links into the directory stay valid, and its links out are
    # repointed in main(). From inside, rel(old) is "." or "..", and that prefix matched every `.dotfile` token and `./x` link
    # (20 corrupted references in one archive move) -- so the relative form is only for citing files outside the directory.
    inside = directory and (DOCS / old) in citing.parents
    if citing.suffix == ".md" and DOCS in citing.parents and not inside:
        forms.insert(0, (rel(old), rel(new)))
    table: dict[str, str] = {}
    for was, becomes in forms:
        if was != becomes and was in text:
            table.setdefault(was, becomes)
    if not table:
        return text, 0
    # Only inside a link target or backticks -- never bare prose, where the same string can be part of a sentence about something else.
    # One pass over all forms: form by form, a span the relative form produced (`../plan` -> `plan`) was matched again by the docs-relative
    # form (`plan` -> `.agent/plan`) whenever the new path contains the old one.
    tail = r"[A-Za-z0-9_./-]*" if directory else ""
    alt = "|".join(re.escape(w) for w in sorted(table, key=len, reverse=True))
    pattern = re.compile(rf"(\]\(|`)({alt})({tail}(?:#[^)`]*)?)(\)|`)")
    text, hits = pattern.subn(lambda m: f"{m.group(1)}{table[m.group(2)]}{m.group(3)}{m.group(4)}", text)
    return text, hits


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("moves", nargs="+", metavar="OLD:NEW",
                        help="docs-relative source and destination, e.g. vram-accounting.md:reference/vram-accounting.md")
    parser.add_argument("--allow-basename-change", action="store_true",
                        help="the basename changes and its bare mentions were read; none means this document")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan and changes nothing")
    args = parser.parse_args()
    pairs: list[tuple[str, str]] = []
    for move_ in args.moves:
        old, _, new = move_.partition(":")
        if not new:
            raise SystemExit(f"'{move_}' is not OLD:NEW")
        pairs.append((old, new))
    move(repo_root(), pairs, write=args.write, allow_basename_change=args.allow_basename_change)
    if not args.write:
        print("\nDry run. Nothing changed. Pass --write to apply.")
    return 0


def move(root: Path, pairs: list[tuple[str, str]], *, write: bool, allow_basename_change: bool = False, say=print) -> int:
    """Move docs-relative OLD -> NEW pairs under root/docs and rewrite every reference; write False = report only. -> references rewritten.
    Invalid pair -> SystemExit before anything changes. The one mover: docs migrations import this, never a second copy."""
    ROOT, DOCS = root, root / "docs"
    for old, new in pairs:
        if not (DOCS / old).exists():
            raise SystemExit(f"docs/{old} does not exist")
        if (DOCS / new).exists():
            raise SystemExit(f"docs/{new} already exists; refusing to overwrite")
        # A rename is only unsafe when the *old* basename is ambiguous. `PLAN.md`, `README.md`
        # and `EVIDENCE.md` each name six or more files here, so a bare mention of one cannot be
        # attributed to a single document and must not be rewritten. A distinctive name like
        # `vram-accounting.md` has exactly one referent, so rewriting every mention of it is
        # sound -- and refusing was blocking the whole `x.md` -> `x/README.md` shape.
        if Path(old).name != Path(new).name and not allow_basename_change:
            twins = [p for p in DOCS.rglob(Path(old).name) if ".uv-cache" not in p.parts]
            if len(twins) > 1:
                bare = sorted({p.relative_to(ROOT).as_posix() for p in _files(root)
                               if re.search(rf"`{re.escape(Path(old).name)}`", _read(p) or "")})
                raise SystemExit(
                    f"'{old}:{new}' renames, and `{Path(old).name}` names {len(twins)} files here "
                    "-- a bare mention cannot be attributed, so it cannot be rewritten safely.\n"
                    f"{len(bare)} file(s) mention it barely; read them, and pass "
                    "--allow-basename-change if none of them means this document:\n  "
                    + "\n  ".join(bare[:12]))

    moved_dirs = {old for old, _ in pairs if (DOCS / old).is_dir()}
    edits: dict[Path, str] = {}
    total = 0
    for citing in _files(root):
        try:
            text = original = citing.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        count = 0
        for old, new in pairs:
            text, n = _rewrite(root, text, citing, old, new, directory=(DOCS / old).is_dir() or old in moved_dirs)
            count += n
        if count and text != original:
            edits[citing] = text
            total += count
            say(f"  {citing.relative_to(ROOT).as_posix()}: {count} reference(s)")

    say(f"\n{len(pairs)} file(s) to move, {total} reference(s) to rewrite in {len(edits)} file(s):")
    for old, new in pairs:
        say(f"  docs/{old} -> docs/{new}")
    if not write:
        return total

    # A moved file's *own* outbound relative links change too: `../report/R19.md` is correct
    # from `run-evidence/` and wrong from `plan/paging/evidence/`. Rewriting only the inbound
    # half is the same mistake as moving without rewriting at all, one level down -- it broke a
    # link the moment the first evidence file went two directories deeper.
    # A directory move does this for every document inside it, for links that leave the directory (inside ones move along).
    # Applied on top of the inbound edits: writing the two separately let the later write discard the earlier one.
    for old, new in pairs:
        members = [(old, new)] if (DOCS / old).suffix == ".md" else \
            [(f"{old}/{p.relative_to(DOCS / old).as_posix()}", f"{new}/{p.relative_to(DOCS / old).as_posix()}") for p in sorted((DOCS / old).rglob("*.md"))] if (DOCS / old).is_dir() else []
        for file_old, file_new in members:
            source = DOCS / file_old
            old_dir, new_dir = posixpath.dirname(file_old), posixpath.dirname(file_new)
            if old_dir == new_dir:
                continue
            def repoint(match: re.Match, o=old_dir, n=new_dir, d=old if (DOCS / old).is_dir() else None) -> str:
                target = posixpath.normpath(posixpath.join(o, match.group(2)))  # docs-relative, may climb out of docs
                if d and (target == d or target.startswith(d + "/")):
                    return match.group(0)  # moves with the directory, still valid
                if not (DOCS / target).exists():
                    return match.group(0)  # not ours to guess; the drift gate reports it
                return f"{match.group(1)}{posixpath.relpath(target, n) if n else target}{match.group(3)}"
            text = edits.get(source) or source.read_text(encoding="utf-8")
            # Markdown link targets of any file type, plus backticked .md paths; never URLs or in-page anchors.
            text = re.sub(r"(\]\()(?![a-z]+:|#|/)([^)\s#]+)((?:#[^)]*)?\))", repoint, text)
            text = re.sub(r"(`)([A-Za-z0-9_./-]+\.md)((?:#[^`]*)?`)", repoint, text)
            edits[source] = text

    # References first: a rewrite that fails leaves every path still pointing at a file that is
    # still there. Moving first would leave the window in the other order.
    for path, text in edits.items():
        path.write_text(text, encoding="utf-8")
    for old, new in pairs:
        (DOCS / new).parent.mkdir(parents=True, exist_ok=True)
        shutil.move(DOCS / old, DOCS / new)
    say(f"\nRewrote {total} reference(s), moved {len(pairs)} file(s). "
        "Run the drift gate to confirm nothing dangles.")
    return total


if __name__ == "__main__":
    sys.exit(main())
