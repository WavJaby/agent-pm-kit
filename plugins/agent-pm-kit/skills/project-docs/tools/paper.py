#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Fetch a paper's own source into `docs/.agent/papers/` and read it locally.

An abstract is a search result, never evidence (SKILL.md). This tool covers the step that
turns one into the other: get the source, then answer questions from it rather than from a
remote reader that answers only what it was asked.

  fetch     arXiv e-print -> docs/.agent/papers/<slug>_<id>/source/, then report what is readable
  outline   section tree across every .tex, in \\input order, with labels
  tables    every table/figure/algorithm float: label, caption, file:line
  figures   per figure file: which recovery tier reaches its numbers, and reach it
  status    the one-line verdict fetch prints, without re-downloading

The recovery tiers, cheapest first -- stop at the one that answers:

  1  .tex text        prose, tabular, and TikZ/pgfplots *coordinates*
  2  figure text      a chart exported from matplotlib keeps labels and values as text
  3  render and look  glyphs placed absolutely come back shattered; render, then Read it

Tier 1 is free and often total: a paper drawing its own plots has every value in source.
Only a paper shipping \\includegraphics of rendered charts needs 2 or 3, and only for
those figures. A remote PDF reader is for a paper with no e-print at all.

PyMuPDF does both the text and the render, deliberately: `pdftotext` is not on every host
(Git for Windows ships it but no `pdftoppm`, so `Read` cannot open a PDF here at all), and
two extractors would disagree about what a figure says.

Default: mutating
"""

from __future__ import annotations

import argparse
import fnmatch
import re
import shutil
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path

from _project import PAPERS as PAPERS_REL, materialize, repo_root

DOCS = repo_root() / "docs"
PAPERS = DOCS / PAPERS_REL
ARXIV_EPRINT = "https://arxiv.org/e-print/{id}"
# arXiv asks for a contactable agent on automated fetches; a bare urllib UA gets 403.
USER_AGENT = "project-docs-paper/1.0 (agent tooling; one e-print per invocation)"

# A .tex-relative id: 2606.22417, 2408.03910v2, or an old-style hep-th/9901001.
ARXIV_ID = re.compile(r"(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)")

FLOAT_ENVS = ("table", "table*", "figure", "figure*", "algorithm")

# Share of extracted tokens that are whole words or decimals rather than loose glyphs.
# A text layer scores ~1, a figure without one 0: in practice this separates "has text" from "has none"; the ambiguous band has never fired.
# ! the shattered case is REAL but belongs to the extractor, not the file: `pdftotext
#   -layout` returns one diagram here as interleaved single characters that read as
#   unusable, while PyMuPDF orders the same file correctly at 0.97. That is why there is
#   one extractor. Rotated text and Type3 subset fonts can still shatter under any
#   extractor, which is what the low branch is for -- it has no observed case here, so
#   treat a tier-3-by-shattering verdict as unproven and look at the render.
LONG_TOKEN = re.compile(r"[A-Za-z]{3,}|\d+\.\d+")
SCRAMBLED_BELOW = 0.20
READABLE_ABOVE = 0.35


def _docs_rel(paper: Path) -> str | None:
    """docs-relative posix path of a paper dir (a direct child of PAPERS); None for any other dir: a broad path must never check out every paper."""
    paper = paper.resolve()
    return f"{PAPERS_REL}/{paper.name}" if paper.parent == PAPERS.resolve() else None


def _materialized(paper: Path) -> Path:
    """paper, its source checked out first when this corpus worktree left it out (a worktree set: _project.materialize)."""
    if rel := _docs_rel(paper):
        materialize(DOCS, [rel])
    return paper


def _papers() -> set[str]:
    """Names of the fetched papers: a source on disk, or one a worktree set left out -- git creates no dir for a paper holding only `source/`, so its dir may not exist."""
    on_disk = {p.name for p in PAPERS.iterdir() if (p / "source").is_dir()} if PAPERS.is_dir() else set()
    return on_disk | set(materialize(DOCS, [PAPERS_REL], write=False))


def _paper_dir(name: str) -> Path:
    """Accept a slug, a directory name, or a path; fail with what is actually there. A source a worktree set left out counts as there; only the match is checked out."""
    papers = _papers()
    for candidate in (PAPERS / name, Path(name)):
        if (rel := _docs_rel(candidate)) and rel.rsplit("/", 1)[1] in papers:
            return _materialized(candidate)
        if (candidate / "source").is_dir():  # a paper dir outside PAPERS (an archived one)
            return candidate
    matches = sorted(n for n in papers if fnmatch.fnmatch(n, f"*{name}*"))
    if len(matches) == 1:
        return _materialized(PAPERS / matches[0])
    listed = "\n  ".join(matches if matches else sorted(papers)) or "(none)"
    raise SystemExit(f"{name!r} matches {len(matches)} papers:\n  {listed}" if matches else f"no paper source for {name!r}. Fetched papers:\n  {listed}")


def _tex_files(paper: Path) -> list[Path]:
    return sorted(p for p in (paper / "source").rglob("*.tex") if ".uv-cache" not in p.parts)


def _figure_files(paper: Path) -> list[Path]:
    suffixes = {".pdf", ".png", ".jpg", ".jpeg", ".eps"}
    return sorted(p for p in (paper / "source").rglob("*") if p.suffix.lower() in suffixes)


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="ignore")


# --------------------------------------------------------------------------- fetch


def fetch(identifier: str, slug: str | None, force: bool) -> int:
    found = ARXIV_ID.search(identifier)
    if not found:
        raise SystemExit(
            f"no arXiv id in {identifier!r}. Pass an id (2606.22417) or an arXiv URL.\n"
            "A paper with no e-print is the one case for a remote PDF reader (SKILL.md)."
        )
    paper_id = found.group(1)
    name = f"{slug}_{paper_id}" if slug else paper_id
    target = PAPERS / name
    # before both checks: a left-out source reads as "not fetched", and --force over one would leave the old files' index entries behind
    _materialized(target)

    if (target / "source").is_dir() and not force:
        print(f"{target.relative_to(repo_root())} already fetched; --force to replace")
        return status(target)

    url = ARXIV_EPRINT.format(id=paper_id)
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = response.read()
    except urllib.error.HTTPError as error:
        # 403 is what arXiv returns for a withdrawn or source-less submission, and it is
        # the fallback trigger rather than a failure -- say so instead of a traceback.
        raise SystemExit(
            f"{url} -> HTTP {error.code}. No e-print available; this is the case where a "
            "remote PDF reader is the right tool (SKILL.md, 'Where a paper-search MCP fits')."
        ) from error

    source = target / "source"
    if source.exists():
        shutil.rmtree(source)
    source.mkdir(parents=True)
    with tempfile.NamedTemporaryFile(suffix=".tar.gz", delete=False) as handle:
        handle.write(payload)
        archive = Path(handle.name)
    try:
        with tarfile.open(archive) as tar:
            # `data` refuses absolute paths and traversal; an e-print is untrusted input.
            tar.extractall(source, filter="data")
    except tarfile.ReadError:
        # A single-file submission arrives as a bare gzipped .tex, not a tarball.
        import gzip

        (source / "main.tex").write_bytes(gzip.decompress(payload))
    finally:
        archive.unlink(missing_ok=True)

    print(f"{url} -> {source.relative_to(repo_root())} ({len(payload):,} bytes)")
    return status(target)


# -------------------------------------------------------------------------- status


def status(paper: Path | str) -> int:
    paper = paper if isinstance(paper, Path) else _paper_dir(paper)
    tex = _tex_files(paper)
    figures = _figure_files(paper)
    includes = sum(len(re.findall(r"\\includegraphics", _read(f))) for f in tex)
    floats = sum(1 for _ in _floats(paper))
    body = "\n".join(_read(f) for f in tex)
    plots = len(re.findall(r"\\begin\{(?:tikzpicture|axis|semilogxaxis|loglogaxis|ybar)", body))

    print(
        f"{paper.name}: {len(tex)} tex, {floats} floats, {plots} inline plot envs, "
        f"{includes} includegraphics, {len(figures)} figure files"
    )
    if includes == 0:
        print("  tier 1 -- every figure is inline TikZ/pgfplots; coordinates are in the source")
    else:
        print(f"  tier 1 for text and tables; {includes} figures need `figures` (tier 2/3)")
    return 0


# ------------------------------------------------------------------------- outline


def _input_order(paper: Path) -> list[Path]:
    """Main file first, then each \\input/\\include in the order it is pulled in.

    Reading a sections/ directory alphabetically is close but not the same thing, and the
    difference is exactly where an appendix or a commented-out section sits.
    """
    tex = _tex_files(paper)
    roots = [f for f in tex if re.search(r"\\begin\{document\}", _read(f))]
    if not roots:
        return tex
    ordered: list[Path] = []
    seen: set[Path] = set()

    def walk(current: Path) -> None:
        if current in seen:
            return
        seen.add(current)
        ordered.append(current)
        for match in re.finditer(r"^[^%\n]*\\(?:input|include)\{([^}]+)\}", _read(current), re.M):
            name = match.group(1)
            for candidate in (current.parent / name, current.parent / f"{name}.tex",
                              paper / "source" / name, paper / "source" / f"{name}.tex"):
                if candidate.is_file():
                    walk(candidate)
                    break

    walk(roots[0])
    ordered.extend(f for f in tex if f not in seen)
    return ordered


def outline(name: str) -> int:
    paper = _paper_dir(name)
    root = paper / "source"
    # The command must OPEN the line. Allowing a prefix let `\titleformat{\section}` in a
    # preamble read as three untitled sections -- styling declarations name these macros as
    # arguments, and a real heading never hides behind text on its own line.
    heading = re.compile(r"^(\s*)\\(section|subsection|subsubsection|appendix)\*?(?=[{\s]|$)")
    label = re.compile(r"\\label\{([^}]+)\}")
    depth = {"section": 0, "subsection": 1, "subsubsection": 2, "appendix": 0}

    for tex in _input_order(paper):
        text = _read(tex)
        lines = text.splitlines()
        printed_file = False
        for number, line in enumerate(lines, 1):
            found = heading.match(line)
            if not found:
                continue
            if not printed_file:
                print(f"\n{tex.relative_to(root)}")
                printed_file = True
            kind = found.group(2)
            title = _brace_after(line, found.end() - 1) if kind != "appendix" else "(appendix)"
            # A \label usually sits on the heading line or the one after it.
            nearby = line + (lines[number] if number < len(lines) else "")
            tag = label.search(nearby)
            marker = f"  [{tag.group(1)}]" if tag else ""
            print(f"  {'  ' * depth[kind]}{number:>5}  {title}{marker}")
    return 0


def _brace_after(text: str, start: int) -> str:
    """Balanced-brace argument starting at or after `start`; nested braces are normal here."""
    opening = text.find("{", start)
    if opening < 0:
        return ""
    level = 0
    for index in range(opening, len(text)):
        if text[index] == "{":
            level += 1
        elif text[index] == "}":
            level -= 1
            if level == 0:
                return re.sub(r"\s+", " ", text[opening + 1:index]).strip()
    return re.sub(r"\s+", " ", text[opening + 1:]).strip()


# -------------------------------------------------------------------------- tables


def _floats(paper: Path) -> Iterator[tuple[Path, int, str, str, str]]:
    root = paper / "source"
    for tex in _input_order(paper):
        text = _read(tex)
        for match in re.finditer(r"\\begin\{(" + "|".join(re.escape(e) for e in FLOAT_ENVS) + r")\}", text):
            start = match.end()
            end = text.find(f"\\end{{{match.group(1)}}}", start)
            body = text[start:end if end > 0 else len(text)]
            caption_at = body.find("\\caption")
            caption = _brace_after(body, caption_at) if caption_at >= 0 else ""
            tag = re.search(r"\\label\{([^}]+)\}", body)
            line = text.count("\n", 0, match.start()) + 1
            yield tex.relative_to(root), line, match.group(1), tag.group(1) if tag else "", caption


def tables(name: str, captions: bool) -> int:
    paper = _paper_dir(name)
    for path, line, env, tag, caption in _floats(paper):
        head = f"{env:<9} {tag or '(no label)':<28} {path}:{line}"
        print(head if not captions else f"{head}\n    {caption[:400]}")
    return 0


# ------------------------------------------------------------------------- figures


def _text_layer(path: Path) -> tuple[str, float]:
    """Extracted text and the share of it that is whole tokens rather than loose glyphs."""
    import pymupdf

    if path.suffix.lower() in {".png", ".jpg", ".jpeg"}:
        return "", 0.0
    try:
        with pymupdf.open(path) as document:
            text = "\n".join(page.get_text() for page in document)
    except Exception as error:  # a figure that will not open is a tier-3 candidate, not a crash
        return f"({type(error).__name__}: {error})", 0.0
    tokens = text.split()
    if not tokens:
        return "", 0.0
    return text, len(LONG_TOKEN.findall(text)) / len(tokens)


def figures(name: str, extract: bool, dpi: int, pattern: str | None) -> int:
    paper = _paper_dir(name)
    root = paper / "source"
    cited = {}
    for tex in _tex_files(paper):
        for match in re.finditer(r"\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}", _read(tex)):
            cited.setdefault(Path(match.group(1)).name, f"{tex.relative_to(root)}")

    render_dir = paper / "render"
    selected = [f for f in _figure_files(paper) if not pattern or pattern in str(f)]
    if not selected:
        print(f"no figure files under {root.relative_to(repo_root())}" + (f" matching {pattern!r}" if pattern else ""))
        return 0

    for figure in selected:
        relative = figure.relative_to(root)
        text, share = _text_layer(figure)
        where = cited.get(figure.name, cited.get(figure.stem + figure.suffix, "(not cited)"))
        if share >= READABLE_ABOVE:
            verdict = "tier 2  text layer readable"
        elif share <= SCRAMBLED_BELOW and text.strip():
            verdict = "tier 3  text layer shattered -- render it"
        elif not text.strip():
            verdict = "tier 3  no text layer -- render it"
        else:
            verdict = f"tier ?  ambiguous ({share:.2f}) -- read both"
        print(f"{relative}  [{where}]\n    {verdict}")
        if not extract:
            continue
        if share >= READABLE_ABOVE:
            for line in (l for l in text.splitlines() if l.strip()):
                print(f"      {line.rstrip()}")
        else:
            render_dir.mkdir(exist_ok=True)
            out = render_dir / (str(relative).replace("/", "_").replace("\\", "_") + ".png")
            _render(figure, out, dpi)
            print(f"      rendered -> {out.relative_to(repo_root())}   (open it with Read)")
    return 0


def _render(figure: Path, out: Path, dpi: int) -> None:
    import pymupdf

    if figure.suffix.lower() in {".png", ".jpg", ".jpeg"}:
        shutil.copyfile(figure, out)
        return
    with pymupdf.open(figure) as document:
        document[0].get_pixmap(dpi=dpi).save(out)


# ---------------------------------------------------------------------------- main


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("fetch", help="download and extract an arXiv e-print")
    p.add_argument("identifier", help="arXiv id or URL")
    p.add_argument("--slug", help="short name prefixed to the id for the directory")
    p.add_argument("--force", action="store_true", help="replace an existing source/")

    for command, help_text in (("status", "what is readable, without re-downloading"),
                               ("outline", "section tree in \\input order, with labels")):
        p = sub.add_parser(command, help=help_text)
        p.add_argument("paper", help=f"slug, directory name, or path under docs/{PAPERS_REL}/")

    p = sub.add_parser("tables", help="every table/figure/algorithm float")
    p.add_argument("paper")
    p.add_argument("--captions", action="store_true", help="print each caption too")

    p = sub.add_parser("figures", help="which recovery tier reaches each figure's numbers")
    p.add_argument("paper")
    p.add_argument("--extract", action="store_true", help="print tier-2 text, render tier-3 files")
    p.add_argument("--dpi", type=int, default=150, help="render resolution (default: %(default)s)")
    p.add_argument("--match", dest="pattern", help="only figures whose path contains this")

    args = parser.parse_args()
    if args.command == "fetch":
        return fetch(args.identifier, args.slug, args.force)
    if args.command == "status":
        return status(args.paper)
    if args.command == "outline":
        return outline(args.paper)
    if args.command == "tables":
        return tables(args.paper, args.captions)
    return figures(args.paper, args.extract, args.dpi, args.pattern)


if __name__ == "__main__":
    sys.exit(main())
