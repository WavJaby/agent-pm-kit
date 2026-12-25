#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*", "tree-sitter-c==0.24.*", "tree-sitter-javascript>=0.23", "tree-sitter-typescript>=0.23"]
# ///
# Backend deps = the `_lang` backends' parsers.
# tree-sitter core capped at <0.26: under core 0.26.0 a node returned by child_by_field_name points at freed memory, so reading `.text` on it faults the interpreter (0xC0000005) instead of raising -- `parse` dies on any file holding a class body, and the caller sees a segfault with no traceback.
# tree-sitter-java is built against the older ABI and 0.23.5 is its latest release, so the cap lifts only when a grammar built for 0.26 ships. 0.24.0 and 0.25.2 both parse this repo's Java clean.
# tree-sitter-rust 0.24.x is the series measured against core 0.25.2 (841 files, 2 with ERROR ranges); re-run the corpus gate on a bump, a newer grammar may read `safe fn` or cxx `type X;`.
"""Resolve doc -> code citations against git: OK, CHANGED, GONE, MOVED, UNRESOLVED.

One resolver for every question about a cited path's fate.

A doc cites code as `[label](path#Symbol)` / `[label](path)` (declared) or a backticked `src/a.c` (mention); grammar: `_project.code_citations`.
Each citation resolves to one state:

  OK          path exists (symbol found when one is named), unchanged since the baseline
  CHANGED     path changed since the baseline: the doc's `code_at`, else `--since BASE`; no baseline -> never CHANGED
  GONE        path absent, deleted in HEAD's history (commit + date) or in the work tree
  MOVED       path absent, git saw a rename in the deleting commit (new path)
  UNRESOLVED  symbol not found by a language backend; source does not parse; declared link to a path never in history; `code_at` not a commit
  LINE        `path#12`: line citation, refused -- cite `path#Symbol`

A mention whose path never existed is silent (a plan names files not yet built). Default doc set: every live doc (not under `archive/`, `status` not
done/superseded) + project instruction files (root `CLAUDE.md` / `AGENTS.md`, `.agents/AGENTS.md`, `.agents/rules/*.md`; generated `.claude/CLAUDE.md` excluded); docs named on the command line are checked regardless of status.

`code_at: <sha>` (frontmatter) = the code commit the doc was last reviewed against. `affirm DOC` sets it to HEAD (or `--at REV`) only when every
citation then resolves OK and no cited path has uncommitted changes: a doc is never ahead of the code it describes.

`check --since BASE` (a worker's done step): only citations of paths changed in BASE..work tree; silent and exit 0 when none needs attention.

A cited path absent from the code root but present under a root declared in `docs/.agent/.external-roots` (the same reader as drift `dangling`) is outside this check: no row.

Code root = `--code-root DIR`, else the first line of `docs/.agent/.code-root`, else the project root: a corpus on the host may cite a checkout elsewhere (WSL).

Reads: git history of the code root, docs/ frontmatter, docs/.agent/.external-roots
Default: read-only
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

from _project import CODE_ROOT, FRONTMATTER, Citation, code_citations, code_root, external_roots, frontmatter, git, instruction_files, is_archived, is_own, own_roots, repo_root
from docs_drift import _docs

if TYPE_CHECKING:
    from _lang import Symbol

ROOT = repo_root()
DOCS = ROOT / "docs"
STATES = ("OK", "CHANGED", "GONE", "MOVED", "UNRESOLVED", "LINE")
# First word of `status:`. `superseded` is the skill's own; `done` is what plan corpora write in practice. Retired = under archive/, judged by path.
CLOSED_STATUS = {"done", "superseded"}


@dataclass
class Row:
    doc: str
    path: str
    symbol: str | None
    form: str
    line: int
    state: str = "OK"
    detail: dict = field(default_factory=dict)


# --- docs side ----------------------------------------------------------------------------

def scalar(fields: dict, name: str) -> str:
    """A scalar field; '' when absent or written as a list."""
    value = fields.get(name, "")
    return value if isinstance(value, str) else ""


def live(path: Path, text: str) -> bool:
    f = frontmatter(text)
    return not (DOCS in path.parents and is_archived(path.relative_to(DOCS).as_posix())) and (scalar(f, "status").split() or [""])[0].rstrip(",").lower() not in CLOSED_STATUS


def label(path: Path) -> str:
    return path.relative_to(DOCS).as_posix() if DOCS in path.parents else path.relative_to(ROOT).as_posix()


def citations(path: Path, text: str) -> list[Citation]:
    """A doc's code citations; a link target that is a file next to the doc (corpus data, an image) is not code."""
    return code_citations(text, local=lambda target: (path.parent / target).is_file() and DOCS in path.parents)


def default_docs() -> list[Path]:
    return [p for p in [*_docs(), *instruction_files(ROOT)] if p.is_file() and live(p, p.read_text(encoding="utf-8", errors="ignore"))]


def named_doc(name: str) -> Path:
    for cand in (Path(name), DOCS / name, ROOT / name):
        if cand.is_file():
            return cand.resolve()
    raise SystemExit(f"no such document: {name}")


# --- code side ----------------------------------------------------------------------------

def _under(name: str, cited: str) -> bool:
    return name == cited or name.startswith(cited.rstrip("/") + "/")


def changed_since(code: Path, base: str, paths: list[str]) -> set[str] | None:
    """Paths (or files under a cited dir) that differ between base and the work tree, untracked included. None: base is no commit."""
    if not paths:
        return set()
    # `^{commit}` makes the diff fail exactly where `cat-file -e` did (base not a commit): one spawn for both.
    diff = git(code, "diff", "--relative", "--name-only", f"{base}^{{commit}}")
    if diff is None:
        return None
    # Whole-tree name lists, filtered here: no pathspec on argv (no length cap), and a deletion since base is listed too.
    names = set(diff.splitlines())
    names |= set((git(code, "ls-files", "--others", "--exclude-standard") or "").splitlines())
    return {p for p in paths if any(_under(n, p) for n in names)}


def removed(code: Path, names: set[str]) -> dict[str, dict]:
    """path -> {sha, date, new?} for an absent path: newest deleting commit in HEAD's history (rename target via `show -M`), or `worktree` when HEAD still has it.

    Two batched git calls, never one per path. A pathspec-limited `log` finds the deleting commits cheaply but cannot see a rename whose target is
    outside the pathspec (it reads as D), so `show -M` re-reads only those commits unlimited. Measured on a 4k-commit repo: unlimited `log -M` 4.1 s,
    pathspec log 0.8 s. HEAD, not --all: a deletion on an unmerged branch says nothing about this tree.
    """
    if not names:
        return {}
    in_head = set((git(code, "ls-tree", "-r", "--name-only", "HEAD") or "").splitlines())
    found: dict[str, dict] = {n: {"sha": "worktree", "date": None} for n in names if any(_under(t, n) for t in in_head)}
    log = git(code, "log", "--relative", "--no-renames", "--diff-filter=D", "--name-status", "--format=%x01%h %as",
              "--stdin", stdin="HEAD\n--\n" + "\n".join(sorted(names - set(found))) + "\n")  # stdin: no argv length cap
    commit = {}
    for line in (log or "").splitlines():
        if line.startswith("\x01"):
            sha, date = line[1:].split(" ", 1)
            commit = {"sha": sha, "date": date}
        elif line.startswith("D\t"):
            for n in names - set(found):
                if _under(line[2:], n):
                    found[n] = dict(commit)  # log is newest first
    shas = sorted({d["sha"] for d in found.values() if d["sha"] != "worktree"})
    shown = git(code, "show", "--relative", "-M", "--name-status", "--format=%x01%h", *shas) if shas else None
    sha = ""
    for line in (shown or "").splitlines():
        if line.startswith("\x01"):
            sha = line[1:]
        elif line.startswith("R"):
            _status, old, new = line.split("\t")
            if old in found and found[old]["sha"] == sha:
                found[old]["new"] = new
    return found


GROUP = re.compile(r"<[^<>]*>|\([^()]*\)|\[[^\[\]]*\]")  # generic arguments, parameters, a cfg or redeclaration tag


def owner(key: str) -> str:
    """What a symbol key's member name sits in: the part before its last dot outside brackets (`K.run(int,String...)` -> `K`, `Foo<u32>.new` -> `Foo<u32>`); "" at top level."""
    depth, cut = 0, 0
    for i, c in enumerate(key):
        if c in "(<[":
            depth += 1
        elif c in ")]" or (c == ">" and key[i - 1] != "-"):  # `->` closes nothing
            depth -= 1
        elif c == "." and depth == 0:
            cut = i
    return key[:cut]


class Symbols:
    """Symbols per cited file, parsed once, through the hidden-notes language backends (`_lang`): the one parse that citation states and docs_graph's intake share."""

    def __init__(self, code: Path):
        self.code, self.cache = code, {}

    def table(self, path: str) -> dict[str, Symbol] | str | None:
        """{qualified name: Symbol} of a file, module excluded; a str = why its symbols cannot resolve; None = no backend (path-level only)."""
        if path not in self.cache:
            from _lang import backend_for, grammar_problem

            target = self.code / path
            backend = backend_for(target)
            why = grammar_problem(target) if backend is None and target.is_file() else None
            if why:  # owned suffix, grammar missing: its symbols cannot resolve; the path itself still counts
                self.cache[path] = f"grammar for {target.suffix} does not import: {why}"
            elif backend is None or not target.is_file():
                self.cache[path] = None  # no backend: path-level only
            else:
                try:
                    self.cache[path] = {k: s for k, s in backend.parse(target.read_text(encoding="utf-8-sig")).items() if k}
                except Exception as error:  # a backend raises its own parser's errors; any of them = cannot resolve
                    self.cache[path] = f"source does not parse: {type(error).__name__}"
        return self.cache[path]

    def lookup(self, path: str, symbol: str) -> str | None:
        """None = found or not checkable; else the reason it does not resolve."""
        known = self.table(path)
        if known is None:
            return None
        if isinstance(known, str):
            return known
        if symbol in known:
            return None
        close = difflib.get_close_matches(symbol, sorted(known), n=3)
        return "symbol not found" + (f"; did you mean {', '.join(close)}" if close else "")

    def span(self, path: str, symbol: str) -> tuple[int, int] | None:
        """1-based inclusive line span of a symbol the backend keyed; None when not found or not checkable (no backend, no parse)."""
        known = self.table(path)
        if not isinstance(known, dict) or symbol not in known or not known[symbol].lineno:
            return None
        return known[symbol].lineno, known[symbol].endlineno

    def outline(self, path: str) -> list[Symbol]:
        """Top-level and class-member symbols of a file, by line; [] when its symbols are not checkable."""
        known = self.table(path)
        if not isinstance(known, dict):
            return []

        def shown(name: str) -> bool:
            parent = owner(name)
            if parent == "":
                return True
            while parent not in known and (bare := GROUP.sub("", parent)) != parent:  # `Foo<u32>`, `Foo<Display>`: the type itself is keyed bare
                parent = bare
            return parent in known and known[parent].kind == "class"

        return sorted((s for k, s in known.items() if shown(k)), key=lambda s: s.lineno)


# --- resolver -----------------------------------------------------------------------------

def resolve(code: Path, docs: dict[str, tuple[list[Citation], str | None]], since: str | None = None, symbols: Symbols | None = None) -> list[Row]:
    """One row per citation. docs: label -> (citations, code_at or None). since: baseline for docs without code_at, and the range filter.
    symbols: a caller's Symbols, to reuse its parses (docs_graph's symbol spans)."""
    external = [root for _written, root in external_roots(DOCS) if root.is_dir()]
    rows = [Row(doc, c.path, c.symbol, c.form, c.line) for doc, (cites, _at) in docs.items() for c in cites]
    paths = {r.path for r in rows}
    present = {p for p in paths if (code / p).exists()}
    outside = {p for p in paths - present if any((root / p).exists() for root in external)}  # a declared external root holds it: not this code root's to judge
    rows = [r for r in rows if r.path not in outside]
    paths -= outside
    gone = removed(code, paths - present)
    in_range = None
    if since is not None:
        in_range = changed_since(code, since, sorted(paths))
        if in_range is None:
            raise SystemExit(f"--since {since}: not a commit in {code}")
    baselines: dict[str, set[str] | None] = {}
    symbols = symbols or Symbols(code)
    out = []
    for r in rows:
        at = docs[r.doc][1]
        if in_range is not None and r.path not in in_range:
            continue
        cite = next(c for c in docs[r.doc][0] if (c.path, c.symbol, c.form) == (r.path, r.symbol, r.form))
        if cite.refused:
            r.state, r.detail = "LINE", {"reason": f"line citation refused; cite {r.path}#<Symbol>"}
        elif r.path not in present:
            if r.path in gone:
                r.state = "MOVED" if "new" in gone[r.path] else "GONE"
                r.detail = gone[r.path]
            elif r.form == "link":
                r.state, r.detail = "UNRESOLVED", {"reason": "no such path, never in HEAD's history"}
            else:
                continue  # a mention of a path never built: silent
        else:
            reason = symbols.lookup(r.path, r.symbol) if r.symbol else None
            base = at or since
            if base is not None and base not in baselines:
                baselines[base] = changed_since(code, base, sorted({x.path for x in rows if (docs[x.doc][1] or since) == base and x.path in present}))
            if reason:
                r.state, r.detail = "UNRESOLVED", {"reason": reason}
            elif base is not None and baselines[base] is None:
                r.state, r.detail = "UNRESOLVED", {"reason": f"code_at {base} is not a commit in the code root"}
            elif base is not None and r.path in baselines[base]:
                r.state, r.detail = "CHANGED", {"since": base}
        out.append(r)
    return out


def load(paths: list[Path]) -> dict[str, tuple[list[Citation], str | None]]:
    out = {}
    for p in paths:
        text = p.read_text(encoding="utf-8", errors="ignore")
        out[label(p)] = (citations(p, text), scalar(frontmatter(text), "code_at") or None)
    return out


def report(rows: list[Row], docs: int, as_json: bool, show_ok: bool) -> int:
    bad = [r for r in rows if r.state != "OK"]
    if as_json:
        print(json.dumps({"docs": docs, "citations": [asdict(r) for r in rows]}, indent=1, ensure_ascii=False))
        return 1 if bad else 0
    for r in rows if show_ok else bad:
        d = r.detail
        tail = {"GONE": lambda: f"deleted in {d['sha']}" + (f" ({d['date']})" if d.get("date") else ""),
                "MOVED": lambda: f"renamed to `{d.get('new')}` in {d['sha']} ({d['date']})",
                "CHANGED": lambda: f"changed since {d['since'][:12]}"}.get(r.state, lambda: d.get("reason", ""))()
        print(f"  {r.state:10} {r.doc}:{r.line}  `{r.path}{'#' + r.symbol if r.symbol else ''}`  {tail}".rstrip())
    counts = {s: sum(r.state == s for r in rows) for s in STATES}
    print(f"{docs} docs, {len(rows)} citations: " + ", ".join(f"{s} {n}" for s, n in counts.items() if n or s == "OK"))
    return 1 if bad else 0


# --- affirm -------------------------------------------------------------------------------

def set_code_at(path: Path, sha: str) -> None:
    raw = path.read_bytes().decode("utf-8")
    nl = "\r\n" if "\r\n" in raw else "\n"
    text = raw.replace("\r\n", "\n")
    m = FRONTMATTER.match(text)
    if m:
        block = m.group(1)
        block = re.sub(r"^code_at:.*$", f"code_at: {sha}", block, flags=re.M) if re.search(r"^code_at:", block, re.M) else f"{block}\ncode_at: {sha}"
        text = f"---\n{block}\n---\n" + text[m.end():]
    else:
        text = f"---\ncode_at: {sha}\n---\n" + text
    path.write_bytes(text.replace("\n", nl).encode("utf-8"))


def affirm(code: Path, doc: Path, rev: str) -> int:
    if DOCS in doc.parents and is_own(label(doc), own_roots(DOCS)):
        raise SystemExit(f"affirm: {label(doc)}: the project's own docs (an own-docs root in .external-roots) are read-only")
    sha = (git(code, "rev-parse", "--verify", f"{rev}^{{commit}}") or "").strip()
    if not sha:
        raise SystemExit(f"affirm: {rev} is not a commit in {code}")
    if git(code, "merge-base", "--is-ancestor", sha, "HEAD") is None:
        raise SystemExit(f"affirm: {rev} is not in HEAD's history -- a doc is never ahead of the code it describes")
    text = doc.read_text(encoding="utf-8", errors="ignore")
    cites = citations(doc, text)
    there = sorted({c.path for c in cites if (code / c.path).exists()})  # none: no pathspec, and status would answer for the whole tree
    dirty = (git(code, "status", "--porcelain", "--", *there) or "").strip() if there else ""
    if dirty:
        raise SystemExit("affirm: cited paths have uncommitted changes -- commit the code first:\n" + dirty)
    rows = [r for r in resolve(code, {label(doc): (cites, sha)}) if r.state != "OK"]
    if rows:
        print(f"affirm: {label(doc)} has citations that do not resolve at {sha[:12]}; fix them first:")
        report(rows, 1, False, False)
        return 1
    set_code_at(doc, sha)
    print(f"{label(doc)}: code_at = {sha}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--code-root", metavar="DIR", help=f"code checkout the docs cite (default: docs/{CODE_ROOT} or the project root)")
    sub = parser.add_subparsers(dest="command", required=True)
    c = sub.add_parser("check", help="resolve citations; exit 1 when any is not OK")
    c.add_argument("docs", nargs="*", help="docs to check (path, docs-relative or root-relative); default: every live doc + project instruction files")
    c.add_argument("--since", metavar="BASE", help="only paths changed in BASE..work tree; BASE is also the baseline of docs without code_at")
    c.add_argument("--json", action="store_true", help="every row as JSON (for the docs graph)")
    c.add_argument("--all", action="store_true", help="print OK rows too")
    a = sub.add_parser("affirm", help="set the doc's code_at after review; refused unless every citation resolves OK")
    a.add_argument("doc")
    a.add_argument("--at", default="HEAD", metavar="REV", help="commit to record (default: %(default)s); must be in HEAD's history")
    args = parser.parse_args()

    code = code_root(ROOT, args.code_root)
    if not code.is_dir():
        raise SystemExit(f"code root {code} is not a directory")
    if args.command == "affirm":
        return affirm(code, named_doc(args.doc), args.at)
    paths = [named_doc(n) for n in args.docs] if args.docs else default_docs()
    docs = load(paths)
    rows = resolve(code, docs, args.since)
    return report(rows, len(docs), args.json, args.all)


if __name__ == "__main__":
    sys.exit(main())
