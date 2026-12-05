#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Regenerate markdown tables from the data files they cite. Dry-run by default.

A measurement is a data file (`.csv` / `.jsonl`, usually in the working set's `evidence/`) plus the command that produced it; the table a reader sees is
generated from it, so a hand-copied number cannot drift from its source. Only the block between the markers is written; a hand edit inside is overwritten:

    <!-- data:begin evidence/runs.csv cols=host,ms where=arm=b -->
    | host | ms |
    ...
    <!-- data:end -->

Path: relative to the doc, inside docs/. Args, each optional, space separated:
  cols=a,b,c        columns in this order (default: all; csv = header order, jsonl = keys in first-seen order)
  where=col=value   keep rows whose `col` equals `value` as text; repeatable, all must hold

Provenance, required: a csv's first line `# <command>`, or `<stem>.cmd` beside the data file holding the command. A data file with neither is refused:
an extracted table with no command is the same hand copy under another name.

Refused (listed, exit 1, the doc untouched): a marker with no `data:end`, a path outside docs/ or missing, an unknown suffix or arg, an unknown
column in cols= or where=, no provenance, a malformed jsonl line. A changed data file marks its citing section stale in `docs_graph.py`.

Reads: docs/**/*.md and the data files their markers name
Default: dry-run
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import posixpath
import re
import sys
from pathlib import Path

from _project import git, repo_root

ROOT = repo_root()
DOCS = ROOT / "docs"
BEGIN = re.compile(r"^<!-- data:begin (\S+)((?: [^ ]+)*) -->[ \t]*$")
END = "<!-- data:end -->"
SUFFIXES = (".csv", ".jsonl")
DATA_LINK = re.compile(r"(?<!!)\[[^\]\n]*\]\(([^)\s#]+\.(?:csv|jsonl))\)")  # a prose link to a data file: a `cites` edge too, no table
ARGS = ("cols", "where")


class DataError(Exception):
    """A refusal: the message names what to fix."""


def target(doc: str, name: str) -> str | None:
    """Docs-relative path of `name` written in docs-relative `doc`; None when it leaves docs/ or is absolute."""
    if name.startswith("/") or re.match(r"[A-Za-z]:", name):
        return None
    p = posixpath.normpath(posixpath.join(posixpath.dirname(doc), name))
    return None if p == ".." or p.startswith("../") else p


def markers(lines: list[str]) -> tuple[list[tuple[int, int, str, str]], list[tuple[int, str]]]:
    """((begin index, end index, path as written, args) per block, (1-based line, problem) per unbalanced marker); indices 0-based."""
    blocks, problems, open_at = [], [], None
    for i, line in enumerate(lines):
        m = BEGIN.match(line)
        if m:
            if open_at is not None:
                problems.append((open_at[0] + 1, "`data:begin` with no `data:end`"))
            open_at = (i, m.group(1), m.group(2).strip())
        elif line.strip() == END:
            if open_at is None:
                problems.append((i + 1, "`data:end` with no `data:begin`"))
            else:
                blocks.append((open_at[0], i, open_at[1], open_at[2]))
                open_at = None
    if open_at is not None:
        problems.append((open_at[0] + 1, "`data:begin` with no `data:end`"))
    return blocks, problems


def refs(doc: str, text: str) -> list[tuple[int, str]]:
    """(1-based line, docs-relative data path) per marker and per markdown link to a .csv/.jsonl: the graph's `cites` edges. Paths leaving docs/ are dropped."""
    lines = text.replace("\r\n", "\n").split("\n")
    out = [(b + 1, path) for b, _e, path, _a in markers(lines)[0]]
    out += [(no, m.group(1)) for no, line in enumerate(lines, 1) for m in DATA_LINK.finditer(line)]
    return [(no, t) for no, name in out if (t := target(doc, name))]


def provenance(path: Path) -> str | None:
    """The producing command: a csv's first `# ` line, else `<stem>.cmd` beside the file; None when neither."""
    if path.suffix == ".csv":
        with path.open(encoding="utf-8") as f:
            first = f.readline().strip()
        if first.startswith("# ") and first[2:].strip():
            return first[2:].strip()
    cmd = path.with_suffix(".cmd")
    return (cmd.read_text(encoding="utf-8").strip() or None) if cmd.is_file() else None


def rows(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    """(columns, rows as text) of a data file. csv: the `# command` line skipped, the next line is the header. jsonl: one object per line."""
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".csv":
        lines = text.splitlines()
        if lines and lines[0].startswith("#"):
            lines = lines[1:]
        reader = csv.DictReader(io.StringIO("\n".join(lines)))
        return list(reader.fieldnames or []), [{k: (v or "") for k, v in r.items() if k is not None} for r in reader]
    cols: dict[str, None] = {}
    out = []
    for no, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as e:
            raise DataError(f"line {no}: not JSON ({e.msg})") from None
        if not isinstance(obj, dict):
            raise DataError(f"line {no}: not a JSON object")
        cols.update(dict.fromkeys(obj))
        out.append({k: v if isinstance(v, str) else json.dumps(v) for k, v in obj.items()})
    return list(cols), out


def parse_args(args: str) -> tuple[list[str] | None, list[tuple[str, str]]]:
    """`cols=a,b where=c=v ...` -> (cols or None, [(col, value)])."""
    cols, where = None, []
    for tok in args.split():
        key, eq, value = tok.partition("=")
        if not eq or key not in ARGS or not value:
            raise DataError(f"arg `{tok}`: expected one of {', '.join(a + '=' for a in ARGS)}")
        if key == "cols":
            cols = value.split(",")
        else:
            col, eq, want = value.partition("=")
            if not eq:
                raise DataError(f"arg `{tok}`: where= needs col=value")
            where.append((col, want))
    return cols, where


def _cell(v: str) -> str:
    return v.replace("|", "\\|").replace("\n", " ")


def render(path: Path, args: str) -> str:
    """The markdown table for one marker; DataError on any refusal."""
    if path.suffix not in SUFFIXES:
        raise DataError(f"`{path.name}`: suffix not one of {', '.join(SUFFIXES)}")
    if not path.is_file():
        raise DataError(f"`{path.name}`: no such file")
    if provenance(path) is None:
        raise DataError(f"`{path.name}`: no provenance -- first line `# <command>` (csv) or `{path.stem}.cmd` beside it")
    cols, where = parse_args(args)
    have, data = rows(path)
    unknown = [c for c in [*(cols or []), *(c for c, _ in where)] if c not in have]
    if unknown:
        raise DataError(f"`{path.name}`: no column {', '.join(unknown)} (has {', '.join(have)})")
    cols = cols or have
    data = [r for r in data if all(r.get(c, "") == v for c, v in where)]
    out = ["| " + " | ".join(_cell(c) for c in cols) + " |", "|" + " --- |" * len(cols)]
    out += ["| " + " | ".join(_cell(r.get(c, "")) for c in cols) + " |" for r in data]
    return "\n".join(out)


def regenerate(doc: str, text: str) -> tuple[str, list[str]]:
    """(new text, refusals as `doc:line: why`). A doc with any refusal comes back unchanged."""
    nl = "\r\n" if "\r\n" in text else "\n"
    lines = text.replace("\r\n", "\n").split("\n")
    blocks, problems = markers(lines)
    refused = [f"{doc}:{no}: {why}" for no, why in problems]
    for b, e, name, args in reversed(blocks):
        rel = target(doc, name)
        try:
            if rel is None:
                raise DataError(f"`{name}`: outside docs/")
            table = render(DOCS / rel, args)
        except DataError as err:
            refused.append(f"{doc}:{b + 1}: {err}")
            continue
        lines[b + 1:e] = table.split("\n")
    return (text if refused else nl.join(lines)), refused


FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
TABLE_RULE = re.compile(r"^\s*\|?\s*:?-{3,}")
# A measured value: optional ~/</>/sign, a number (thousands commas, decimals), an optional short unit or %, an optional ±/ spread; bold/backticks stripped first.
NUMBER = re.compile(r"[~≈<>±+\-−]?\s*\d[\d,]*(?:\.\d+)?\s*(?:%|x|×|[a-zA-Zµ/]{1,4})?(?:\s*[±/]\s*[\d.]+\s*%?)?")
EMPTY_CELLS = {"", "-", "—", "–", "?", "n/a"}


def tables(lines: list[str]) -> list[tuple[int, list[list[str]]]]:
    """(1-based header line, body rows as stripped cells) per pipe table outside fenced blocks and outside data markers."""
    inside = {i for b, e, _p, _a in markers(lines)[0] for i in range(b, e + 1)}
    out, fenced, i = [], False, 0
    while i < len(lines):
        line = lines[i]
        if FENCE.match(line):
            fenced = not fenced
        elif not fenced and i not in inside and line.lstrip().startswith("|") and i + 1 < len(lines) and TABLE_RULE.match(lines[i + 1]):
            j = i + 2
            body = []
            while j < len(lines) and lines[j].lstrip().startswith("|"):
                body.append([c.strip().strip("`*").strip() for c in lines[j].strip().strip("|").split("|")])
                j += 1
            out.append((i + 1, body))
            i = j
            continue
        i += 1
    return out


def numeric_share(body: list[list[str]]) -> float:
    """Share of non-empty body cells, first column excluded (the row label), that read as a measured number; 0.0 for a table with none."""
    cells = [c for row in body for c in row[1:] if c not in EMPTY_CELLS]
    return sum(1 for c in cells if NUMBER.fullmatch(c)) / len(cells) if cells else 0.0


def _docs_with_markers() -> list[Path]:
    out = []
    for here, dirs, names in os.walk(DOCS, onerror=lambda error: None):
        dirs[:] = [d for d in dirs if d not in {".venv", ".uv-cache", ".git"}]
        out += [Path(here, n) for n in names if n.endswith(".md")]
    return sorted(p for p in out if "<!-- data:begin" in p.read_text(encoding="utf-8", errors="ignore"))


def changed_after(doc: Path, data: Path) -> bool | None:
    """Did `data` change after `doc`? None when `data` is missing.

    Signal: the last commit touching each file, from the repo holding it (docs/.agent is its own repo, snapshotted by the docs-snap hook), so a
    checkout or clone that resets mtimes cannot fake it. A file with uncommitted changes, untracked, or outside git -> its mtime (that edit is the
    newest change). Same commit -> not stale: written together.
    """
    if not data.is_file():
        return None

    def when(p: Path) -> float:
        d = p.parent
        dirty = git(d, "status", "--porcelain", "--", p.name)
        if dirty is None or dirty.strip():
            return p.stat().st_mtime
        last = (git(d, "log", "-1", "--format=%ct", "--", p.name) or "").strip()
        return float(last) if last else p.stat().st_mtime

    return when(data) > when(doc)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("docs", nargs="*", help="docs-relative .md files; default every doc carrying a data:begin marker")
    parser.add_argument("--write", action="store_true", help="apply; default prints the plan")
    args = parser.parse_args()

    paths = [DOCS / d for d in args.docs] if args.docs else _docs_with_markers()
    planned, refused = [], []
    for path in paths:
        if not path.is_file():
            refused.append(f"{path}: no such doc")
            continue
        doc = path.relative_to(DOCS).as_posix()
        text = path.read_bytes().decode("utf-8")  # bytes: keep CRLF as written
        new, why = regenerate(doc, text)
        refused += why
        if new != text:
            planned.append((path, new))
    for path, _new in planned:
        print(f"  {path.relative_to(DOCS).as_posix()}: regenerate")
    for line in refused:
        print(f"  REFUSED {line}")
    print(f"\n{len(planned)} doc(s) to regenerate, {len(refused)} refused.")
    if args.write:
        for path, new in planned:
            path.write_bytes(new.encode("utf-8"))
        print(f"regenerated {len(planned)} doc(s).")
    else:
        print("Dry run. Nothing changed. Pass --write to apply.")
    return 1 if refused else 0


if __name__ == "__main__":
    sys.exit(main())
