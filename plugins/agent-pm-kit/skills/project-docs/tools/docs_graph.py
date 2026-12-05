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

git_state(code, commits) / landed_at / state_written_at / close_by_landing(g, gs): library calls for `docs_state.py`, no subcommand. Per node landed / review (+ branches) / gone from the recorded sha,
  plus worktrees, unpushed branches, merge / rebase / cherry-pick in progress (see their docstrings). git_state caches its walks per code root under the plugin's per-user state dir (git_cache_file).

path A B: shortest path over all edges, either direction; prints `A -type-> B` / `A <-type- B` steps.

candidates: `size <id>  <KB> <lines>L  <one_line>`, `growth <id>  +<KB> since <sha> (<n> commits)  <one_line>`, `unmeasurable <id>  <why>`.
  Nominations only: an agent judges each (one proposition per node); nothing is written. Limits and their derivation: candidates().

Reads: docs/, git history of the code root (citation states), git history of the repos holding the docs (candidates)
Default: read-only
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import posixpath
import re
import subprocess
import sys
import time
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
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
    read_doc,
    read_ledger,
    state_problem,
)
from docs_data import changed_after, refs as data_refs
from docs_drift import _docs
from docs_index import resolve as resolve_doc
from _project import _git_argv, code_root, git
import _paths  # noqa: E402  -- on sys.path via _project: the plugin's per-user state dir and its JSON writer
from docs_links import DOCS, ROOT, Row, citations, load, resolve, scalar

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
    """The whole graph. states=False skips the code root: no git resolution of citations (no `state` on cites edges), no `lines` on code nodes -- drift and `docs_state` need neither."""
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
        # line counts only with states: printed by `around` / `json` alone; reading every cited file costs `show` and drift most of their time on a remote code root
        g.node(r.path, "code", **({"lines": _code_lines(code, r.path, counted)} if states else {}))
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


REFS_FORMAT = "%(objectname)\t%(refname)\t%(refname:short)\t%(upstream)\t%(symref)"  # tab: a refname holds no control character
ARGV_BUDGET = 16_000  # chars of refnames one git call may take as arguments: half the Windows command-line limit (32,767), the rest left to git's own argv


def git_refs(code: Path) -> dict[str, dict]:
    """refname -> {sha, short, upstream, symref} of refs/heads and refs/remotes, in git's order (by refname): one git call.
    Every cached git fact (`git_state`) is a function of these tips, so the listing is the cache's key."""
    out: dict[str, dict] = {}
    for ln in (git(code, "for-each-ref", f"--format={REFS_FORMAT}", "refs/heads", "refs/remotes") or "").splitlines():
        sha, ref, short_name, upstream, symref = (ln.split("\t") + [""] * 5)[:5]
        out[ref] = {"sha": sha, "short": short_name, "upstream": upstream, "symref": symref}
    return out


def _default_ref(refs: dict[str, dict]) -> str | None:
    head = refs.get("refs/remotes/origin/HEAD", {}).get("symref")
    if head:
        return head
    return next((f"refs/heads/{b}" for b in DEFAULT_BRANCH_FALLBACK if f"refs/heads/{b}" in refs), None)


def default_branch(code: Path, refs: dict[str, dict] | None = None) -> str | None:
    """Ref commits must be reachable from to count as landed: the `origin/HEAD` target, else the first existing of DEFAULT_BRANCH_FALLBACK; None when neither. `refs` = `git_refs(code)` when the caller has it."""
    ref = _default_ref(git_refs(code) if refs is None else refs)
    return ref.removeprefix("refs/remotes/").removeprefix("refs/heads/") if ref else None


WSL_SHARE = re.compile(r"^([\\/])\1(?:wsl\.localhost|wsl\$)\1[^\\/]+", re.IGNORECASE)  # \\wsl.localhost\<distro> or \\wsl$\<distro> (either slash): WSL's UNC share of one distro's root


def wsl_path(code: Path, path: str) -> str:
    """A POSIX path git printed for a code root opened from Windows over WSL's UNC share -> the same file under that share; any other root or path unchanged.
    A worktree added inside WSL is recorded as /home/...: Windows git cannot open it, so it read `unmerged` and never `removable` / `dirty`.
    Distro and share spelling come from the code root's own path, never from the environment (several distros may be installed)."""
    m = WSL_SHARE.match(str(code))
    if not m or not path.startswith("/") or path.startswith("//"):
        return path
    return m.group(0) + path.replace("/", m.group(1))


def _worktrees(code: Path) -> list[dict]:
    """`worktree list --porcelain` -> [{path, head, branch | None (detached / bare)}]; blocks are blank-line separated. Paths through `wsl_path`."""
    found: list[dict] = []
    for block in (git(code, "worktree", "list", "--porcelain") or "").split("\n\n"):
        fields = dict(ln.partition(" ")[::2] for ln in block.strip().split("\n") if ln)
        if "worktree" in fields:
            branch = fields.get("branch")
            found.append({"path": wsl_path(code, fields["worktree"]), "head": fields.get("HEAD"), "branch": branch.removeprefix("refs/heads/") if branch else None})
    return found


def _unpushed(code: Path, refs: dict[str, dict], cached: object) -> tuple[list[dict], dict[str, list]]:
    """Local branches ahead of their upstream: ([{branch, ahead}], cache entry {refname: [tip, upstream tip, ahead]}).
    A branch with no upstream, or whose upstream ref is gone, has nothing to be ahead of and is not listed.
    `ahead` is a function of the two tips: a cached count is reused while both are unchanged, the rest are counted in one call (`upstream:track` walks both sides, seconds per call on a remote code root)."""
    cached = cached if isinstance(cached, dict) else {}
    keys = {ref: [r["sha"], refs[r["upstream"]]["sha"]] for ref, r in refs.items() if ref.startswith("refs/heads/") and r["upstream"] in refs}
    ahead = {ref: c[2] for ref, key in keys.items() if isinstance(c := cached.get(ref), list) and len(c) == 3 and c[:2] == key and isinstance(c[2], int)}
    miss = [ref for ref in keys if ref not in ahead]
    if miss:
        patterns = miss if sum(len(r) + 1 for r in miss) <= ARGV_BUDGET else ["refs/heads"]  # a pattern also matches refs below it: filtered by `miss`
        for ln in (git(code, "for-each-ref", "--format=%(refname)\t%(upstream:track,nobracket)", *patterns) or "").splitlines():
            ref, _, track = ln.partition("\t")
            if ref in keys and ref not in ahead:
                m = re.match(r"ahead (\d+)", track)
                ahead[ref] = int(m.group(1)) if m else 0
    listed = [{"branch": refs[ref]["short"], "ahead": ahead[ref]} for ref in keys if ahead.get(ref)]
    return listed, {ref: [*keys[ref], n] for ref, n in ahead.items()}


def _in_progress(code: Path) -> list[str]:
    """Markers of IN_PROGRESS_MARKERS present in the code root's own git dir (per worktree: `--git-path`)."""
    out = (git(code, "rev-parse", *(a for m in IN_PROGRESS_MARKERS for a in ("--git-path", m))) or "").splitlines()  # one line per marker, in order
    return [m for m, p in zip(IN_PROGRESS_MARKERS, out) if (code / p.strip()).exists()]  # relative to the code root, or absolute (joins keep the absolute one)


def _commits_present(code: Path, shas: list[str]) -> set[str]:
    """The shas that name a commit in the object database: one `cat-file --batch-check` call (output = one line per input, in order)."""
    if not shas:
        return set()
    out = (git(code, "cat-file", "--batch-check=%(objecttype)", stdin="".join(f"{sha}^{{commit}}\n" for sha in shas)) or "").splitlines()
    return {sha for sha, ln in zip(shas, out) if ln == "commit"}


def _landed_known(code: Path, cached: object, default: str, tip: str) -> set[str]:
    """Shas a previous run found reachable from `default` at tip T0 (cache entry {default, tip, shas}).
    Still landed when T0 is an ancestor of the current tip (one short walk, T0..tip); a rewound or replaced default branch, or another default, voids the entry."""
    if not (isinstance(cached, dict) and cached.get("default") == default and isinstance(cached.get("shas"), list) and isinstance(t0 := cached.get("tip"), str)):
        return set()
    if t0 == tip or git(code, "merge-base", "--is-ancestor", t0, tip) is not None:
        return {s for s in cached["shas"] if isinstance(s, str)}
    return set()


def _judge(code: Path, sha: str, tip: str) -> dict:
    """{sha, state: landed | review, branches} of one existing sha against the default branch's tip."""
    if git(code, "merge-base", "--is-ancestor", sha, tip) is not None:
        return {"sha": sha, "state": "landed", "branches": []}
    held = (git(code, "for-each-ref", "--format=%(refname:short)", "--contains", sha, "refs/heads") or "").split()
    return {"sha": sha, "state": "review", "branches": held}


def _worktree_probe(wt: dict, tip: str | None) -> dict:
    """wt + merged (HEAD reachable from the default branch's tip) + dirty (`status --porcelain` not empty), asked in the worktree itself."""
    merged = tip is not None and bool(wt["head"]) and git(Path(wt["path"]), "merge-base", "--is-ancestor", wt["head"], tip) is not None
    return {**wt, "merged": merged, "dirty": bool((git(Path(wt["path"]), "status", "--porcelain") or "").strip())}


def git_cache_file(code: Path) -> Path:
    """Per code root, under the plugin's per-user state dir (outside docs/.agent: its repo snapshots every file there)."""
    key = hashlib.sha256(os.path.normcase(os.path.abspath(code)).encode("utf-8")).hexdigest()[:16]
    return Path(_paths.state_root()) / "cache" / "git-state" / f"{key}.json"


def git_state(code: Path, commits: dict[str, str], refs: dict[str, dict] | None = None) -> dict:
    """What git says about the code root. `commits` = node id -> recorded sha (the ledger's `commit` rows, read by the caller); `refs` = `git_refs(code)` when the caller has it.
    -> {default: ref | None, code: str, nodes: {node: {sha, state: landed | review | gone, branches}}, worktrees: [{path, head, branch} + {merged, dirty} on linked ones],
        unpushed: [{branch, ahead}], in_progress: [marker], anomalies: [str]}
    landed = sha reachable from `default`; review = on local branches only (`branches`: those containing it, maybe none); gone = sha not in the object database.
    No default branch -> anomaly, and the nodes whose sha exists are left out (nothing to judge them against); worktrees then never read as merged.
    Cost: on a code root behind a network share (a WSL checkout opened from Windows) a git call takes 0.1 to several seconds, and the walks (landed, ahead) took most of the SessionStart hook's budget.
    So the walks' answers are cached per code root (`git_cache_file`) as functions of the ref tips (`_landed_known`, `_unpushed`): exact, recomputed when a tip they depend on moved.
    Existence (`gone`), `review` and worktrees are asked every run; the independent calls run concurrently."""
    refs = git_refs(code) if refs is None else refs
    dref, default = _default_ref(refs), default_branch(code, refs)
    tip = refs[dref]["sha"] if dref in refs else None
    anomalies: list[str] = []
    if default is None:
        anomalies.append(f"no default branch ({', '.join(['origin/HEAD', *DEFAULT_BRANCH_FALLBACK])} all absent): landing not judged")
    path = git_cache_file(code)
    cache = _paths.read_json(str(path))
    shas = sorted(set(commits.values()))
    nodes: dict[str, dict] = {}
    with ThreadPoolExecutor() as pool:
        present = pool.submit(_commits_present, code, shas)
        unpushed, in_progress = pool.submit(_unpushed, code, refs, cache.get("ahead")), pool.submit(_in_progress, code)
        found = _worktrees(code)
        worktrees = [found[0], *(pool.submit(_worktree_probe, wt, tip) for wt in found[1:])] if found else []
        known = _landed_known(code, cache.get("landed"), default, tip) if default is not None and tip else set()
        exist = present.result()
        judged = {sha: pool.submit(_judge, code, sha, tip) for sha in shas if sha in exist and sha not in known and default is not None and tip}
        for node, sha in sorted(commits.items()):
            if sha not in exist:
                nodes[node] = {"sha": sha, "state": "gone", "branches": []}
            elif sha in known:
                nodes[node] = {"sha": sha, "state": "landed", "branches": []}
            elif sha in judged:
                nodes[node] = judged[sha].result()
        listed, ahead = unpushed.result()
        result = {"default": default, "code": str(code), "nodes": nodes, "worktrees": [w if isinstance(w, dict) else w.result() for w in worktrees],
                  "unpushed": listed, "in_progress": in_progress.result(), "anomalies": anomalies}
    anomalies += [f"{node}: recorded commit {r['sha']} is not in the repository" for node, r in nodes.items() if r["state"] == "gone"]
    landed = sorted({r["sha"] for r in nodes.values() if r["state"] == "landed"})
    fresh = {"code": str(code), "ahead": ahead, "landed": {"default": default, "tip": tip, "shas": landed} if default is not None and tip else None}
    if fresh != cache:
        try:
            _paths.write_json(str(path), fresh)
        except OSError:
            pass  # an unwritable cache costs the next run its walks, nothing else
    return result


def landed_at(code: Path, sha: str, default: str) -> int | None:
    """Unix time `sha` reached `default`: committer time of the first-parent commit of `default` that brought it in (the merge), or of `sha` itself when it sits on
    that first-parent line (fast-forward, rebase, squash: no merge commit to read). None when git cannot say (sha not on `default`)."""
    chain = (git(code, "rev-list", "--first-parent", "--ancestry-path", "--reverse", f"{sha}..{default}") or "").split()
    if chain:
        first = chain[0]
        if (git(code, "rev-parse", "-q", "--verify", f"{first}^1") or "").strip() != sha:
            sha = first  # the merge commit; else sha was on the first-parent line and landed as itself
    elif git(code, "merge-base", "--is-ancestor", sha, default) is None:
        return None
    out = git(code, "show", "-s", "--format=%ct", sha)
    return int(out.strip()) if out and out.strip().isdigit() else None


def state_written_at(node: str) -> int | None:
    """Unix time the item's `State:` line was last written: committer time of the commit that last changed that line in the repo holding the doc (`_repo_of`:
    docs/.agent's own repo, snapshotted by the docs-snap hook at every Stop). A line changed since the last commit counts as written now; None when no repo holds
    the doc, the section has no State line, or git cannot blame it. Covers every writer (`rec`, a hand edit, a move), which the ledger does not."""
    doc, _, sid = node.partition("#")
    try:
        text, _nl = read_doc(DOCS / doc)
    except (OSError, UnicodeDecodeError):
        return None
    lines = text.split("\n")
    no = state_line_no(lines, _sections(lines), sid)
    if not no:
        return None
    repo, rel = _repo_of(doc)
    out = git(repo, "blame", "--porcelain", "-L", f"{no},{no}", "--", rel)
    if out is None:
        return None
    if re.match(r"0{40} ", out):
        return int(time.time())  # not committed yet: written after the last snapshot
    m = re.search(r"^committer-time (\d+)$", out, re.M)
    return int(m.group(1)) if m else None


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

# Size: a doc one `Read` call cannot take whole (handoff-retire step 7's definition), from the harness's Read limits:
READ_MAX_LINES = 2000  # Read returns the first 2000 lines unless given offset/limit (Claude Code Read tool description)
READ_MAX_TOKENS = 25_000  # Read refuses a file whose content exceeds this many tokens (Claude Code default, env CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS); measured on a real corpus: a README over ~25k tokens refused, a 67 KB doc read whole
BYTES_PER_TOKEN = 4  # the harness's rough token estimate (characters / 4) for English prose; CJK text runs fewer bytes per token, so this under-nominates it
READ_MAX_BYTES = READ_MAX_TOKENS * BYTES_PER_TOKEN
# Growth: bytes added since the commit where the doc's one_line took its current value. V6 (evidence/v6, 2026-12-06, this corpus, two revisions):
# the distribution has one gap, largest below it 4110 B (docs-hygiene README pre-split, history-censored) and smallest above it 11427 B
# (12-layout-v2.md, judged mixed); above it also graph-state README 18272 B (mixed, a ground-truth split) and P0.md 12374 B (a stub filled with
# results, one_line still true: the one false hit). Threshold = geometric midpoint of the gap edges (the values span a x3 jump, so the scale is
# multiplicative): sqrt(4110 * 11427) ~= 6853 B. Re-derive when a corpus with longer history shows where its gap sits.
GROWTH_GAP = (4110, 11427)
GROWTH_MIN_BYTES = round(math.sqrt(GROWTH_GAP[0] * GROWTH_GAP[1]))
ONE_LINE_FIELD = re.compile(rb"^one_line:[ \t]*(.*?)[ \t]*$", re.M)


def _one_line_of(blob: bytes) -> bytes | None:
    """The frontmatter one_line value of a doc's bytes (CR dropped), None when there is none."""
    m = re.match(rb"---\n(.*?)\n---\n", blob, re.S)
    f = ONE_LINE_FIELD.search(m.group(1)) if m else None
    return f.group(1).strip(b"'\"") if f else None


def _repo_of(doc: str) -> tuple[Path, str]:
    """(repo root, repo-relative path) holding a docs-relative doc: docs/.agent's own repo when it has one, else the project."""
    private = DOCS / PRIVATE
    if (doc == PRIVATE or doc.startswith(PRIVATE + "/")) and (private / ".git").exists():
        return private, doc[len(PRIVATE) + 1:]
    return ROOT, f"docs/{doc}"


class _History:
    """One repo's first-parent history as (sha, parents, [(status, path, old path)]), newest first, read once; blobs through one cat-file process."""

    def __init__(self, repo: Path):
        self.repo, self.commits, self._cat = repo, [], None
        out = git(repo, "log", "--first-parent", "--diff-merges=first-parent", "-M", "--name-status", "-z", "--format=%x01%H %P", "HEAD")
        for chunk in (out or "").split("\x01")[1:]:
            head, _, rest = chunk.partition("\x00")  # `-z`: "<sha> <parents>\0\n<status>\0<path>\0..."
            sha, *parents = head.split()
            fields, changes, i = rest.lstrip("\n").split("\x00"), [], 0
            while i < len(fields) and fields[i]:
                st = fields[i].strip()
                if st[:1] in "RC":
                    changes.append((st[0], fields[i + 2], fields[i + 1]))
                    i += 3
                else:
                    changes.append((st[:1], fields[i + 1], None))
                    i += 2
            self.commits.append((sha, parents, changes))

    def blob(self, sha: str, path: str) -> bytes | None:
        if self._cat is None:
            self._cat = subprocess.Popen(_git_argv(self.repo, "cat-file", "--batch"), stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self._cat.stdin.write(f"{sha}:{path}\n".encode())
        self._cat.stdin.flush()
        head = self._cat.stdout.readline().split()
        if len(head) < 3 or head[1] != b"blob":
            return None
        data = self._cat.stdout.read(int(head[2]))
        self._cat.stdout.read(1)
        return data.replace(b"\r", b"")

    def close(self) -> None:
        if self._cat is not None:
            self._cat.stdin.close()
            self._cat.wait()


def growth(hist: _History, path: str, now: bytes) -> tuple[int, str, int] | str:
    """(bytes added, sha where the one_line took its current value, commits since) or the reason growth is unmeasurable.

    Walks the commits touching `path` newest first (renames followed) while each version's one_line equals the work tree's; the oldest such
    version is the baseline. Unmeasurable: never committed, or the walk reaches the history's root commit with the value unchanged (the doc
    predates the history, so any growth before it is invisible). A work-tree one_line differing from HEAD's is a fresh baseline: growth 0.
    """
    cur, base, since, touched = _one_line_of(now), None, 0, False
    for sha, parents, changes in hist.commits:
        hit = next((c for c in changes if c[1] == path), None)
        if hit is None:
            continue
        touched = True
        blob = hist.blob(sha, path)
        if blob is None or _one_line_of(blob) != cur:
            break
        base = (len(blob), sha)
        since += 1
        if not parents:
            return "history starts with its current one_line"
        if hit[0] in "RC":
            path = hit[2]
        elif hit[0] == "A":
            break
    if not touched:
        return "never committed"
    return (len(now) - base[0], base[1][:7], since - 1) if base else (0, "work tree", 0)


def candidates(g: Graph) -> list[str]:
    """Split nominations among live docs, one line each. Nominations only: an agent judges (one proposition per node), nothing is written.

    size: a doc one Read cannot take whole: more than READ_MAX_LINES lines, or more than READ_MAX_BYTES bytes (READ_MAX_TOKENS at BYTES_PER_TOKEN).
    growth: >= GROWTH_MIN_BYTES added since the commit where the doc's one_line took its current value (git of the repo holding the doc,
      docs/.agent's own when it has one; first-parent history, renames followed, CR dropped). A doc whose growth cannot be measured is listed
      as `unmeasurable` with the reason (growth()), never skipped silently.
    Retired 2026-12-06 (plan docs-hygiene L7b, measured V5b/V6/V6b): the `one_line` wording split (conjunction / `;`), the one_line Jaccard
      merge and the module-docstring wording split. 0 real of 78 nominations; wording cannot see whether the content outgrew the line.
      A doc or module that outgrows its one_line is asked about at write time instead (the project-docs Stop hook, oneLineCheck).
    Not candidates: sections (no one_line), archived docs (retired = history, not restructured), docs without a one_line (drift's job).
    """
    docs = sorted((n for n in g.nodes.values() if n["type"] == "doc" and n.get("one_line") and not is_archived(n["id"])), key=lambda n: n["id"])
    lines = [f"size   {short(g, n['id'])}  {n['bytes'] / 1024:.1f}KB {n['lines']}L  {n['one_line']}"
             for n in docs if n["lines"] > READ_MAX_LINES or n["bytes"] > READ_MAX_BYTES]
    hists: dict[Path, _History] = {}
    unmeasurable = []
    try:
        for n in docs:
            repo, path_ = _repo_of(n["id"])
            if repo not in hists:
                hists[repo] = _History(repo)
            r = growth(hists[repo], path_, (DOCS / n["id"]).read_bytes().replace(b"\r", b""))
            if isinstance(r, str):
                unmeasurable.append(f"unmeasurable  {short(g, n['id'])}  {r}")
            elif r[0] >= GROWTH_MIN_BYTES:
                lines.append(f"growth {short(g, n['id'])}  +{r[0] / 1024:.1f}KB since {r[1]} ({r[2]} commits)  {n['one_line']}")
    finally:
        for h in hists.values():
            h.close()
    return lines + unmeasurable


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
    sub.add_parser("candidates", help="split nominations among live docs by size and growth, one line each (nominations only)")
    args = parser.parse_args()

    if args.command == "candidates":  # no citation states needed: skip the git resolution
        print("\n".join(candidates(build(states=False, code_flag=args.code_root)) or ["none"]))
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
