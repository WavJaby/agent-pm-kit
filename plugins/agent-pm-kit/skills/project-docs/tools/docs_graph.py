#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*"]
# ///
# Deps = docs_links.py's (citation states parse cited symbols through the same `_lang` backends).
"""The docs as a graph: walk edges to get oriented instead of writing greps.

Nodes (id = what NODE accepts):
  doc      docs-relative path                  .agent/plan/x/README.md
  section  doc#ID, a heading's section id       .agent/plan/x/README.md#S1
  code     cited path, or path#Symbol           src/a.c, src/m.py#K.g
  request  `req:<n>`, a manager request         req:41   (rows of the ledger `req` type, written by `docs_state.py rec`)
  data     docs-relative .csv / .jsonl          .agent/plan/x/evidence/runs.csv

Edges (from -> to):
  link      doc -> doc / doc#ID   markdown link `[t](x.md)`, `[t](x.md#R2)`
  mention   doc -> doc            backticked `dir/x.md` resolving as a path (no basename search)
  cites     doc -> code           `docs_links` citation, with its state OK/CHANGED/GONE/MOVED/UNRESOLVED/LINE
  cites     section|doc -> data   a `docs_data.py` marker or a link to .csv/.jsonl; state OK / STALE (data changed after the doc) / GONE
  cites     doc -> request       a `req:<n>` token in prose or an inline code span (fenced blocks and archive docs excluded); an id the ledger lacks is a finding
  relation  doc -> doc            frontmatter `relations:` entry {type, to}; also `superseded_by`, `derived_from` when they name a doc
  parent    child -> parent       location: `<dir>/README.md` parents the docs of its dir and the READMEs of its sub-dirs (nearest
                                  README above when a dir has none; never across the docs/.agent boundary); frontmatter `parent:` overrides;
                                  a section's parent = its doc, `path#Symbol`'s = `path`

Tolerant: a bad edge (relation or parent target missing, malformed relations entry, link anchor that is a section id the target lacks,
parent cycle) is a finding (`docs_drift.py --only graph`), never a refused load; the edge is dropped (a bad `parent:` falls back to location).
A link to a missing doc is `docs_drift`'s `dangling`, not repeated here.

around NODE [--depth N]: one line each --
  node <id> <kind> <status> <size>  size: doc `<KB> <lines>L`, section `L<first>-<end>`, code file `<lines>L`
                                  up <parent> (chain, nearest first)       down <child>
  <d> out|in <type>[:<rel>] <other> [L<line>]          d = hops (1 unless --depth > 1); `via <id>` when d > 1
  code <STATE> <path#Symbol> [detail]                  for a doc: its citations; for a code node: who cites it
Ids are printed without the leading `.agent/` where that is unambiguous; NODE accepts either form.

Item marks (see `_marks`): a section's `State:` line -> section attr `state` (the value as written); `! AWAY <date>: ...` markers -> attr `away`
  [{date, text, line}] on the innermost id'd section around them, on the doc node when there is none.

Request nodes (`req:<n>`): attrs `text`, `msg` (message key), `at` (node it concerns), `state` open | closed, `closed_by`
  (first citing doc, or the landed sha via `close_by_landing`).

  A section's `title` = its heading text (id included).

json: {"schema": 1, "nodes": [{id, type, title?, kind?, status?, one_line?, doc?, line?, end?, bytes?, lines?, state?, away?, text?, msg?, at?, closed_by?}],
       "edges": [{from, to, type, line?, rel?, state?, detail?, source?}], "findings": [str]}
  parent edges carry source = location | frontmatter | section | file; cites edges carry state + detail (docs_links.Row.detail).

git_state(code, commits) / state_anomalies(g, gs) / close_by_landing(g, gs): library calls for `docs_state.py`, no subcommand. Per node landed / review (+ branches) / gone from the recorded sha,
  plus worktrees, unpushed branches, merge / rebase / cherry-pick in progress (see their docstrings).

path A B: shortest path over all edges, either direction; prints `A -type-> B` / `A <-type- B` steps.

candidates: `split <id>  <one_line>`, `code <path>  <first docstring line>`, `merge <id> + <id>  <one_line> | <one_line>`, one per candidate.
  Nominations only: an agent judges each (one proposition per node); nothing is written. Rules, measured distribution, cutoff: candidates().

Reads: docs/, git history of the code root (citation states), module docstrings of the code root (candidates)
Default: read-only
"""

from __future__ import annotations

import argparse
import ast
import json
import posixpath
import re
import sys
from collections import defaultdict, deque
from itertools import combinations
from pathlib import Path

from _project import (
    AWAY_MARK,
    HEADING_DECOR,
    HEADING_HASHES,
    FIELD_RELATIONS,
    LEDGER,
    MD_MENTION,
    PRIVATE,
    RELATION_RESERVED as RESERVED,
    RELATION_TYPE,
    REQ_ID,
    SECTION_ID_BODY,
    SECTION_ID_END,
    STATE_LINE,
    doc_kind,
    frontmatter,
    is_archived,
    prose,
    read_ledger,
    state_problem,
)
from docs_data import changed_after, refs as data_refs
from docs_drift import _docs
from docs_index import resolve as resolve_doc
from _project import code_files, code_root, git
from docs_links import DOCS, ROOT, Row, citations, load, resolve, scalar
from tool_inventory import first_line

SCHEMA = 1
UNKNOWN_REQUEST = "no such request in the ledger"  # tail of the finding for a cited `req:<n>` the ledger lacks; `docs_state.py show` lists those findings as anomalies by it
SECTION =re.compile(rf"^({HEADING_HASHES}){HEADING_DECOR}({SECTION_ID_BODY}){SECTION_ID_END}")
HEADING = re.compile(r"^(#{1,6})\s")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
DOC_LINK = re.compile(r"(?<!!)\[[^\]\n]*\]\(([^)\s#]+\.md)(?:#([^)\s]*))?\)")
SECTION_ANCHOR = re.compile(rf"{SECTION_ID_BODY}")


def _rel(path: Path) -> str:
    return path.relative_to(DOCS).as_posix()


def _unfenced(lines: list[str]):
    """(1-based line number, line) outside fenced code blocks; the fence lines themselves are skipped too."""
    fenced = False
    for no, line in enumerate(lines, 1):
        if FENCE.match(line):
            fenced = not fenced
        elif not fenced:
            yield no, line


def _sections(lines: list[str]) -> list[tuple[str, int, int, int]]:
    """(id, level, first line, last line) per id-bearing heading; a section ends before the next heading of its level or higher."""
    heads: list[tuple[int, int, str | None]] = []  # (line, level, id or None)
    for no, line in _unfenced(lines):
        h = HEADING.match(line)
        if h:
            m = SECTION.match(line)
            heads.append((no, len(h.group(1)), m.group(2) if m else None))
    out = []
    for i, (no, level, sid) in enumerate(heads):
        if sid is None:
            continue
        end = next((n - 1 for n, lv, _ in heads[i + 1:] if lv <= level), len(lines))
        out.append((sid, level, no, end))
    return out


def _owner(sections: list[tuple[str, int, int, int]], no: int) -> str | None:
    """Id of the innermost id'd section around line `no` (a heading line is not inside its own section); None when there is none."""
    around = [sec for sec in sections if sec[2] < no <= sec[3]]
    return max(around, key=lambda sec: sec[2])[0] if around else None


def state_line_no(lines: list[str], sections: list[tuple[str, int, int, int]], sid: str) -> int | None:
    """1-based line of the first `State:` line of section `sid` (fenced blocks skipped), None when it has none; `docs_state.py rec` edits there."""
    return next((no for no, line in _unfenced(lines) if STATE_LINE.match(line) and _owner(sections, no) == sid), None)


def _marks(lines: list[str], sections: list[tuple[str, int, int, int]]) -> tuple[dict[str, str], dict[str | None, list[dict]], list[tuple[int, str]]]:
    """Item marks of one doc: (`State:` value per section id, `! AWAY` markers per section id (None = outside every id'd section), problems).

    A line belongs to the innermost id'd section around it. `State:` is judged against STATE_VALUES; one outside an id'd section, a second one in a section and a bad value are
    problems (line, text), which docs_drift check `state` reports. The graph keeps the value as written, so a consumer sees what the doc says.
    """
    state: dict[str, str] = {}
    away: dict[str | None, list[dict]] = {}
    problems: list[tuple[int, str]] = []
    for no, line in _unfenced(lines):
        s = STATE_LINE.match(line)
        a = AWAY_MARK.search(line)
        if not (s or a):
            continue
        sid = _owner(sections, no)
        if a:
            away.setdefault(sid, []).append({"date": a.group(1), "text": a.group(2), "line": no})
        if not s:
            continue
        if sid is None:
            problems.append((no, "`State:` outside an id'd section"))
        elif sid in state:
            problems.append((no, f"second `State:` in section {sid}"))
        else:
            reason = state_problem(s.group(1))
            if reason:
                problems.append((no, f"`State: {s.group(1)}`: {reason}"))
            state[sid] = s.group(1)
    return state, away, problems


def _location_parent(doc: str, known: set[str]) -> str | None:
    """Nearest README.md at or above the doc's directory (above it, for a README itself); never across the docs/.agent boundary."""
    d = posixpath.dirname(doc)
    if posixpath.basename(doc) == "README.md":
        if not d:
            return None
        d = posixpath.dirname(d)
    while True:
        cand = posixpath.join(d, "README.md") if d else "README.md"
        if cand != doc and cand in known:
            return cand
        if not d or d == PRIVATE:
            return None
        d = posixpath.dirname(d)


def _target(here: str, name: str, known: set[str]) -> str | None:
    """A doc reference written in `here` (link-relative, docs-relative or `docs/`-prefixed) -> doc id, or a bare `<value>.md` basename when unique."""
    found = resolve_doc(here, name, known)
    if found or "/" in name:
        return found
    hits = [k for k in known if posixpath.basename(k) == (name if name.endswith(".md") else name + ".md")]
    return hits[0] if len(hits) == 1 else None


class Graph:
    def __init__(self) -> None:
        self.nodes: dict[str, dict] = {}
        self.edges: list[dict] = []
        self.findings: list[str] = []

    def node(self, nid: str, ntype: str, **attrs) -> dict:
        n = self.nodes.setdefault(nid, {"id": nid, "type": ntype})
        n.update({k: v for k, v in attrs.items() if v not in (None, "")})
        return n

    def edge(self, a: str, b: str, etype: str, **attrs) -> None:
        self.edges.append({"from": a, "to": b, "type": etype, **{k: v for k, v in attrs.items() if v not in (None, "", {})}})

    def as_json(self) -> dict:
        return {"schema": SCHEMA, "nodes": sorted(self.nodes.values(), key=lambda n: n["id"]), "edges": self.edges, "findings": self.findings}


def _code_lines(code: Path, rel: str, counted: dict[str, int | None]) -> int | None:
    """Line count of a cited code file under the code root; None when it is not a file (GONE). Memoised in `counted`."""
    if rel not in counted:
        f = code / rel
        counted[rel] = len(f.read_text(encoding="utf-8", errors="ignore").splitlines()) if f.is_file() else None
    return counted[rel]


def build(states: bool = True, code_flag: str | None = None) -> Graph:
    """The whole graph. states=False skips the git resolution of citations (no `state` on cites edges): the drift check needs only findings."""
    g = Graph()
    paths = _docs()
    known = {_rel(p) for p in paths}
    texts = {_rel(p): p.read_text(encoding="utf-8", errors="ignore") for p in paths}
    sizes = {_rel(p): p.stat().st_size for p in paths}  # on-disk bytes (read_text's newline translation would skew them)
    overrides: dict[str, tuple[str, str]] = {}  # doc -> (parent target, as written)

    for doc, text in sorted(texts.items()):
        fields = frontmatter(text)
        lines = text.replace("\r\n", "\n").split("\n")
        title = next((ln[2:].strip() for ln in lines[:30] if ln.startswith("# ")), None)
        g.node(doc, "doc", title=title, kind=doc_kind(doc, text, scalar(fields, "kind")), status=scalar(fields, "status"), one_line=scalar(fields, "one_line"),
               bytes=sizes[doc], lines=len(text.splitlines()))
        sections = _sections(lines)
        state, away, _problems = _marks(lines, sections)  # problems: docs_drift check `state`
        g.node(doc, "doc", away=away.get(None))
        for sid, _level, first, last in sections:
            if f"{doc}#{sid}" in g.nodes:
                continue  # duplicate id: docs_drift's duplicate-id; the first one is the anchor
            g.node(f"{doc}#{sid}", "section", doc=doc, line=first, end=last, title=lines[first - 1].lstrip("# ").strip(), state=state.get(sid), away=away.get(sid))
            g.edge(f"{doc}#{sid}", doc, "parent", source="section")

    for row in read_ledger(DOCS / LEDGER):  # manager requests: ledger `req` rows are their only home; open until a doc cites them or their commit lands (`close_by_landing`)
        if row.get("t") == "req" and isinstance(row.get("id"), str) and row["id"] not in g.nodes:
            at = row.get("at")
            g.node(row["id"], "request", text=row.get("text"), msg=row.get("msg"), at=(lookup(g, at) or at) if at else None, state="open")

    for doc, text in sorted(texts.items()):
        fields = frontmatter(text)
        body = prose(text.replace("\r\n", "\n"))
        cited = prose(text.replace("\r\n", "\n"), spans=False).split("\n")  # ids are written in backticks: only fences are examples
        for no, line in enumerate(body.split("\n"), 1):
            if not is_archived(doc):  # history: its citations neither close nor dangle (drift exempts archives the same way)
                for n in dict.fromkeys(REQ_ID.findall(cited[no - 1])):
                    rid = f"req:{n}"
                    if rid not in g.nodes:
                        g.findings.append(f"{doc}:{no}: cites `{rid}`: {UNKNOWN_REQUEST}")
                        continue
                    g.edge(doc, rid, "cites", line=no)
                    if g.nodes[rid]["state"] == "open":
                        g.node(rid, "request", state="closed", closed_by=doc)
            for m in DOC_LINK.finditer(line):
                target = resolve_doc(doc, m.group(1), known)
                if target is None:
                    continue  # missing doc -> `dangling`; outside the corpus -> not a node
                anchor = m.group(2) or ""
                if SECTION_ANCHOR.fullmatch(anchor):
                    if f"{target}#{anchor}" not in g.nodes:
                        g.findings.append(f"{doc}:{no}: link to `{target}#{anchor}`: no section {anchor} there")
                        g.edge(doc, target, "link", line=no)
                        continue
                    g.edge(doc, f"{target}#{anchor}", "link", line=no)
                else:
                    g.edge(doc, target, "link", line=no)
        for no, line in enumerate(text.split("\n"), 1):
            for name in MD_MENTION.findall(line):
                if "/" in name:
                    target = resolve_doc(doc, name, known)
                    if target and target != doc:
                        g.edge(doc, target, "mention", line=no)

        for name in FIELD_RELATIONS:
            value = scalar(fields, name)
            target = _target(doc, value.split()[0], known) if value else None
            if target and target != doc:
                g.edge(doc, target, "relation", rel=name)
        rels = fields.get("relations")
        if rels is not None and not isinstance(rels, list):
            g.findings.append(f"{doc}: relations: must be a list of {{type, to}}, got `{rels}`")
            rels = []
        for entry in rels or []:
            if not (isinstance(entry, dict) and set(entry) == {"type", "to"} and RELATION_TYPE.fullmatch(entry["type"]) and entry["to"]):
                g.findings.append(f"{doc}: relations entry `{entry}`: needs exactly `type` (lowercase word) and `to`")
                continue
            if entry["type"] in RESERVED:
                g.findings.append(f"{doc}: relations type `{entry['type']}` has its own field or edge; write it there")
                continue
            to, _, anchor = entry["to"].partition("#")
            target = resolve_doc(doc, to, known)
            if target is None:
                g.findings.append(f"{doc}: relation {entry['type']} -> `{entry['to']}`: no such doc")
                continue
            g.edge(doc, f"{target}#{anchor}" if anchor else target, "relation", rel=entry["type"])

        parent = scalar(fields, "parent")
        if parent:
            target = resolve_doc(doc, parent, known)
            if target is None or target == doc:
                g.findings.append(f"{doc}: parent `{parent}`: no such doc" if target is None else f"{doc}: parent is itself")
            else:
                overrides[doc] = (target, parent)
        elif "parent" in fields:
            g.findings.append(f"{doc}: parent: must be one doc path")

    # Hierarchy: location, overrides on top; an override that closes a cycle is dropped (finding) and that doc falls back to location.
    location = {d: _location_parent(d, known) for d in known}
    while True:
        parents = {d: (overrides[d][0] if d in overrides else location[d]) for d in known}
        cycle = None
        for start in sorted(known):
            seen: list[str] = []
            cur: str | None = start
            while cur is not None and cur not in seen:
                seen.append(cur)
                cur = parents[cur]
            if cur is not None:
                cycle = seen[seen.index(cur):]
                break
        if cycle is None:
            break
        drop = min(d for d in cycle if d in overrides)  # location parents only go up: every cycle holds an override
        g.findings.append(f"{drop}: parent `{overrides[drop][1]}` closes a cycle ({' -> '.join([*cycle, cycle[0]])}); location parent used")
        del overrides[drop]
    for d in sorted(known):
        if parents[d]:
            g.edge(d, parents[d], "parent", source="frontmatter" if d in overrides else "location")

    # Code: citations as edges, state per citing doc (each doc has its own code_at).
    code = code_root(ROOT, code_flag)
    if states and code.is_dir():
        rows = resolve(code, load(paths))
    else:  # no states: every citation, unjudged
        rows = [Row(doc, c.path, c.symbol, c.form, c.line, state=None) for doc, text in texts.items() for c in citations(DOCS / doc, text)]
    counted: dict[str, int | None] = {}
    for r in rows:
        if r.doc not in g.nodes:
            continue
        g.node(r.path, "code", lines=_code_lines(code, r.path, counted))
        target = r.path
        if r.symbol:
            target = f"{r.path}#{r.symbol}"
            if target not in g.nodes:
                g.node(target, "code")
                g.edge(target, r.path, "parent", source="file")
        g.edge(r.doc, target, "cites", line=r.line, state=r.state, detail=r.detail)

    # Data files: a `data:` marker or a link to .csv/.jsonl -> `cites` edge from the innermost id'd section (else the doc); state = STALE when the
    # data changed after the doc (docs_data.changed_after), GONE when missing, OK otherwise.
    for doc, text in sorted(texts.items()):
        lines = text.replace("\r\n", "\n").split("\n")
        sections = None
        for no, rel in data_refs(doc, text):
            sections = sections if sections is not None else _sections(lines)
            sid = _owner(sections, no)
            g.node(rel, "data")
            state = None
            if states:
                newer = changed_after(DOCS / doc, DOCS / rel)
                state = "GONE" if newer is None else "STALE" if newer else "OK"
            g.edge(f"{doc}#{sid}" if sid and f"{doc}#{sid}" in g.nodes else doc, rel, "cites", line=no, state=state)
    return g


# --- git state ----------------------------------------------------------------------------

DEFAULT_BRANCH_FALLBACK = ("main", "master")  # tried in order when origin/HEAD is unset; the first that exists as a local branch
IN_PROGRESS_MARKERS = ("MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD")  # git-dir entries present while an operation is unfinished (state Q4)


def _default_branch(code: Path) -> str | None:
    """Ref commits must be reachable from to count as landed: the `origin/HEAD` target, else the first existing of DEFAULT_BRANCH_FALLBACK; None when neither."""
    out = git(code, "symbolic-ref", "-q", "refs/remotes/origin/HEAD")
    if out and out.strip():
        return out.strip().removeprefix("refs/remotes/")
    return next((b for b in DEFAULT_BRANCH_FALLBACK if git(code, "rev-parse", "--verify", "-q", f"refs/heads/{b}") is not None), None)


def _worktrees(code: Path) -> list[dict]:
    """`worktree list --porcelain` -> [{path, head, branch | None (detached / bare)}]; blocks are blank-line separated."""
    found: list[dict] = []
    for block in (git(code, "worktree", "list", "--porcelain") or "").split("\n\n"):
        fields = dict(ln.partition(" ")[::2] for ln in block.strip().split("\n") if ln)
        if "worktree" in fields:
            branch = fields.get("branch")
            found.append({"path": fields["worktree"], "head": fields.get("HEAD"), "branch": branch.removeprefix("refs/heads/") if branch else None})
    return found


def _unpushed(code: Path) -> list[dict]:
    """Local branches ahead of their upstream: [{branch, ahead}]. A branch with no upstream has nothing to be ahead of and is not listed."""
    ahead = []
    for ln in (git(code, "for-each-ref", "--format=%(refname:short)\t%(upstream:track,nobracket)", "refs/heads") or "").splitlines():
        name, _, track = ln.partition("\t")
        m = re.match(r"ahead (\d+)", track)
        if m:
            ahead.append({"branch": name, "ahead": int(m.group(1))})
    return ahead


def _in_progress(code: Path) -> list[str]:
    """Markers of IN_PROGRESS_MARKERS present in the code root's own git dir (per worktree: `--git-path`)."""
    present = []
    for marker in IN_PROGRESS_MARKERS:
        out = git(code, "rev-parse", "--git-path", marker)
        if out and (code / out.strip()).exists():  # relative to the code root, or absolute (joins keep the absolute one)
            present.append(marker)
    return present


def git_state(code: Path, commits: dict[str, str]) -> dict:
    """What git says about the code root. `commits` = node id -> recorded sha (the ledger's `commit` rows, read by the caller).
    -> {default: ref | None, nodes: {node: {sha, state: landed | review | gone, branches}}, worktrees, unpushed: [{branch, ahead}], in_progress: [marker], anomalies: [str]}
    landed = sha reachable from `default`; review = on local branches only (`branches`: those containing it, maybe none); gone = sha not in the object database.
    No default branch -> anomaly, and the nodes whose sha exists are left out (nothing to judge them against)."""
    default = _default_branch(code)
    nodes: dict[str, dict] = {}
    anomalies: list[str] = []
    if default is None:
        anomalies.append(f"no default branch ({', '.join(['origin/HEAD', *DEFAULT_BRANCH_FALLBACK])} all absent): landing not judged")
    for node, sha in sorted(commits.items()):
        if git(code, "cat-file", "-e", f"{sha}^{{commit}}") is None:
            nodes[node] = {"sha": sha, "state": "gone", "branches": []}
            anomalies.append(f"{node}: recorded commit {sha} is not in the repository")
        elif default is not None:
            if git(code, "merge-base", "--is-ancestor", sha, default) is not None:
                nodes[node] = {"sha": sha, "state": "landed", "branches": []}
            else:
                held = (git(code, "for-each-ref", "--format=%(refname:short)", "--contains", sha, "refs/heads") or "").split()
                nodes[node] = {"sha": sha, "state": "review", "branches": held}
    return {"default": default, "nodes": nodes, "worktrees": _worktrees(code), "unpushed": _unpushed(code),
            "in_progress": _in_progress(code), "anomalies": anomalies}


def state_anomalies(g: Graph, gs: dict) -> list[str]:
    """Join of `git_state` and the graph: a node still typed `State: queued` / `held` whose commit is on the default branch (the work landed, the node says it has not started or is parked)."""
    out = []
    for node, r in gs["nodes"].items():
        kw = (g.nodes.get(node, {}).get("state") or "").split(" ")[0]
        if r["state"] == "landed" and kw in ("queued", "held"):
            out.append(f"{node}: `State: {kw}` but commit {r['sha']} is on {gs['default']}")
    return out


def close_by_landing(g: Graph, gs: dict) -> None:
    """Request nodes still open whose recorded commit (a ledger `commit` row keyed `req:<n>`) is landed -> `closed`, `closed_by` = the sha. A commit on an unmerged branch closes nothing: `gs` carries it as `review`."""
    for node, r in gs["nodes"].items():
        n = g.nodes.get(node)
        if n and n["type"] == "request" and n["state"] == "open" and r["state"] == "landed":
            g.node(node, "request", state="closed", closed_by=r["sha"])


# --- queries ------------------------------------------------------------------------------

def lookup(g: Graph, name: str) -> str | None:
    """NODE argument -> node id: id as printed (with or without `.agent/`), `docs/`-prefixed, a file path, or `doc#Section`; None when no node matches."""
    if name in g.nodes:
        return name
    head, sep, frag = name.partition("#") if ".md#" in name else (name, "", "")
    cands = [head, head.removeprefix("docs/"), f"{PRIVATE}/{head.removeprefix('docs/')}"]
    p = Path(head)
    if p.exists():
        try:
            cands.append(_rel(p.resolve()))
        except ValueError:
            pass
        try:
            cands.append(p.resolve().relative_to(ROOT).as_posix())
        except ValueError:
            pass
    for c in cands:
        nid = f"{c}{sep}{frag}"
        if nid in g.nodes:
            return nid
    return None


def find(g: Graph, name: str) -> str:
    """`lookup` for a command-line NODE: no match exits."""
    nid = lookup(g, name)
    if nid is None:
        raise SystemExit(f"no node `{name}` (a doc path, doc#Section, or a cited code path)")
    return nid


def short(g: Graph, nid: str) -> str:
    """`.agent/x` -> `x` when no public node has that id."""
    if nid.startswith(PRIVATE + "/"):
        bare = nid[len(PRIVATE) + 1:]
        if bare not in g.nodes:
            return bare
    return nid


def _index(g: Graph) -> tuple[dict[str, list[dict]], dict[str, list[dict]]]:
    out, inc = defaultdict(list), defaultdict(list)
    for e in g.edges:
        out[e["from"]].append(e)
        inc[e["to"]].append(e)
    return out, inc


def _state_tail(e: dict) -> str:
    d = e.get("detail") or {}
    tail = {"GONE": lambda: f"deleted {d.get('sha')}", "MOVED": lambda: f"-> {d.get('new')} {d.get('sha')}",
            "CHANGED": lambda: f"since {str(d.get('since'))[:10]}"}.get(e.get("state") or "", lambda: d.get("reason", ""))()
    return f" {tail}" if tail else ""


def _edges_of(g: Graph, nid: str, out: dict, inc: dict) -> tuple[list[dict], list[dict]]:
    """(outgoing, incoming) non-hierarchy edges; a section's outgoing = its doc's edges written inside its line span."""
    node = g.nodes[nid]
    if node["type"] == "section":
        o = [e for e in out[node["doc"]] if e["type"] != "parent" and node["line"] <= e.get("line", 0) <= node["end"]]
    else:
        o = [e for e in out[nid] if e["type"] != "parent"]
    return o, [e for e in inc[nid] if e["type"] != "parent"]


def _size(n: dict) -> str:
    """Size column of the node line: doc `<KB> <lines>L`, section `L<first>-<end>`, code file `<lines>L`; '' otherwise."""
    if n["type"] == "section":
        return f"L{n['line']}-{n['end']}"
    if n["type"] == "doc" and "bytes" in n:
        return f"{n['bytes'] / 1024:.1f}KB {n['lines']}L"
    return f"{n['lines']}L" if "lines" in n else ""


def around(g: Graph, nid: str, depth: int) -> list[str]:
    out, inc = _index(g)
    s = lambda x: short(g, x)  # noqa: E731
    n = g.nodes[nid]
    lines = [" ".join(x for x in ("node", s(nid), n.get("kind", "" if n["type"] == "doc" else n["type"]), n.get("status", ""), _size(n)) if x)]
    if n.get("one_line"):
        lines[0] += f" -- {n['one_line']}"
    parent_of = {e["from"]: e["to"] for e in g.edges if e["type"] == "parent"}
    cur, seen = parent_of.get(nid), {nid}
    while cur and cur not in seen:
        seen.add(cur)
        lines.append(f"up {s(cur)}")
        cur = parent_of.get(cur)
    lines += [f"down {s(e['from'])}" for e in sorted(inc[nid], key=lambda e: e["from"]) if e["type"] == "parent"]

    printed: set[tuple] = set()
    frontier, visited = [nid], {nid}
    for d in range(1, depth + 1):
        nxt = []
        for here in frontier:
            o, i = _edges_of(g, here, out, inc)
            for direction, edges in (("out", o), ("in", i)):
                for e in edges:
                    other = e["to"] if direction == "out" else e["from"]
                    at = f" L{e['line']}" if e.get("line") else ""
                    if e["type"] == "cites" and here == nid and g.nodes[e["to"]]["type"] != "request":  # the node's own code status; a doc cited from code nowhere
                        if ("code", other) not in printed:
                            printed.add(("code", other))
                            lines.append(f"{g.nodes[e['to']]['type']} {e.get('state') or '?'} {s(other)}{at}{_state_tail(e)}")  # code | data
                        continue
                    kind = e["type"] + (f":{e['rel']}" if e.get("rel") else "")
                    key = (direction, kind, other)
                    if key in printed or other == nid:
                        continue
                    printed.add(key)
                    via = f" via {s(here)}" if d > 1 else ""
                    lines.append(f"{d} {direction} {kind} {s(other)}{at}{via}")
                    if other not in visited:
                        visited.add(other)
                        nxt.append(other)
        frontier = nxt
    return lines


def path(g: Graph, a: str, b: str) -> list[str] | None:
    adj: dict[str, list[tuple[str, dict, bool]]] = defaultdict(list)
    for e in g.edges:
        adj[e["from"]].append((e["to"], e, True))
        adj[e["to"]].append((e["from"], e, False))
    prev: dict[str, tuple[str, dict, bool] | None] = {a: None}
    queue = deque([a])
    while queue:
        cur = queue.popleft()
        if cur == b:
            break
        for other, e, forward in adj[cur]:
            if other not in prev:
                prev[other] = (cur, e, forward)
                queue.append(other)
    if b not in prev:
        return None
    steps, cur = [], b
    while prev[cur] is not None:
        frm, e, forward = prev[cur]  # type: ignore[misc]
        kind = e["type"] + (f":{e['rel']}" if e.get("rel") else "")
        steps.append(f"{short(g, frm)} -{kind}-> {short(g, cur)}" if forward else f"{short(g, frm)} <-{kind}- {short(g, cur)}")
        cur = frm
    return steps[::-1] or [short(g, a)]


# --- candidates (read-only) ----------------------------------------------------------------

MERGE_CUTOFF = 0.5  # strict: more than half of the combined vocabulary shared; derivation in candidates()
TOKEN = re.compile(r"[a-z0-9]+")
JOINER = re.compile(r"\s(?:and|plus|\+)\s")  # `;` is tested apart: it always joins two clauses


def joins_two(text: str) -> bool:
    """True when `text` states two predicates: a `;`, or a conjunction with two or more words on each side."""
    return ";" in text or any(len(text[:m.start()].split()) >= 2 and len(text[m.end():].split()) >= 2 for m in JOINER.finditer(text))


def jaccard(a: str, b: str) -> float:
    """Token-set Jaccard, |A & B| / |A | B|; tokens are lowercase [a-z0-9]+ runs, no stopword list."""
    x, y = set(TOKEN.findall(a.lower())), set(TOKEN.findall(b.lower()))
    return len(x & y) / len(x | y) if x | y else 0.0


def _module_lines(code: Path) -> list[tuple[str, str]]:
    """(path, first docstring line) per Python module of the code root; a file that does not parse is skipped."""
    out = []
    for f in code_files(code) if code.is_dir() else []:
        try:
            out.append((f.relative_to(code).as_posix(), first_line(ast.parse(f.read_text(encoding="utf-8", errors="ignore")))))
        except (OSError, SyntaxError, ValueError):  # ValueError: a null byte
            continue
    return out


def candidates(g: Graph, code: Path) -> list[str]:
    """Split, code and merge candidates, one line each. Nominations only: an agent judges, nothing is written.

    split: a live doc whose one_line joins_two (a `;`, or and/plus/+ with 2+ words on each side). Sections carry no one_line, so none are tested.
    code: joins_two on each Python module's first docstring line (tool_inventory.first_line, the line its inventory reads).
    merge: two live docs of one kind, kind not `index`, jaccard > MERGE_CUTOFF. Code modules have no kind, so they are not merge pairs.

    Measured 2026-12-05 on main 53ea4b6: 152 live docs, 151 with one_line and a kind (the 152nd: rule-sync SKILL.md, neither).
      same-kind pairs 2268; excluding index 2037 (index one_lines name their directory: 69 of the 91 pairs >= 0.5 were index READMEs `Imported copies under reference/<x>/...`).
      jaccard over 2037 pairs: p50 0.043  p75 0.083  p90 0.143  p95 0.200  p98 0.333  p99 0.500  max 0.714
      histogram per 0.1 from 0: 1638 280 60 24 13 21 0 1 0 0
      >= 0.5: 22 pairs = 21 `S<n> implementer state` siblings at exactly 0.5 + `Manager decisions of <date>` at 0.714. > 0.5: 1 pair (the date one).
    Cutoff: strict majority, jaccard > 0.5 = more than half the combined vocabulary shared. Principle, not fitted: the corpus shows where it cuts.
      Exactly 0.5 is one swapped word in a three-word line (2 shared of 4): siblings differing in scope, which stay separate (kg rule: different scope, different node).
      On this corpus every pair above the cutoff is a sibling, for the agent to reject.
    Not candidates: sections (no one_line), archived docs (retired = history, not restructured), code modules as merge pairs (no kind).
    """
    docs = sorted((n for n in g.nodes.values() if n["type"] == "doc" and n.get("one_line") and not is_archived(n["id"])), key=lambda n: n["id"])
    lines = [f"split  {short(g, n['id'])}  {n['one_line']}" for n in docs if joins_two(n["one_line"])]
    lines += [f"code   {rel}  {line}" for rel, line in _module_lines(code) if joins_two(line)]
    for a, b in combinations(docs, 2):
        kind = a.get("kind")
        if kind in (None, "index") or kind != b.get("kind"):
            continue
        if jaccard(a["one_line"], b["one_line"]) > MERGE_CUTOFF:
            lines.append(f"merge  {short(g, a['id'])} + {short(g, b['id'])}  {a['one_line']} | {b['one_line']}")
    return lines


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--code-root", metavar="DIR", help="code checkout the docs cite (default: as docs_links.py)")
    sub = parser.add_subparsers(dest="command", required=True)
    a = sub.add_parser("around", help="a node's parent chain, children, neighbours and code status, one line each")
    a.add_argument("node", help="doc path, doc#Section, or cited code path")
    a.add_argument("--depth", type=int, default=1, help="hops of neighbours (default: %(default)s)")
    sub.add_parser("json", help="the whole graph as JSON (schema in the description)")
    p = sub.add_parser("path", help="shortest edge path between two nodes, either direction")
    p.add_argument("a")
    p.add_argument("b")
    sub.add_parser("candidates", help="split, code and merge candidates among live docs and code modules, one line each (nominations only)")
    args = parser.parse_args()

    if args.command == "candidates":  # no citation states needed: skip the git resolution
        print("\n".join(candidates(build(states=False, code_flag=args.code_root), code_root(ROOT, args.code_root)) or ["none"]))
        return 0
    g = build(code_flag=args.code_root)
    if args.command == "json":
        print(json.dumps(g.as_json(), indent=1, ensure_ascii=False))
        return 0
    if args.command == "around":
        print("\n".join(around(g, find(g, args.node), max(1, args.depth))))
        return 0
    steps = path(g, find(g, args.a), find(g, args.b))
    if steps is None:
        print("no path")
        return 1
    print("\n".join(steps))
    return 0


if __name__ == "__main__":
    sys.exit(main())
