#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*", "tree-sitter-c==0.24.*", "tree-sitter-javascript>=0.23", "tree-sitter-typescript>=0.23"]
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
  cites     section|doc -> request  a `req:<n>` token in prose or an inline code span, from the innermost id'd section around it, else the doc (fenced blocks and archive docs excluded); bare and parenthesized forms add reference edges only and never close a request
  folded    request -> request    a duplicate request folded into another (ledger `close` row with `into`; its messages and decisions move to the target)
  relation  doc -> doc            frontmatter `relations:` entry {type, to}; also `superseded_by`, `derived_from` when they name a doc
  parent    child -> parent       location: `<dir>/README.md` parents the docs of its dir and the READMEs of its sub-dirs (nearest
                                  README above when a dir has none; never across the docs/.agent boundary); frontmatter `parent:` overrides;
                                  a section's parent = its doc, `path#Symbol`'s = `path`

Tolerant: a bad edge (relation or parent target missing, malformed relations entry, link anchor that is a section id the target lacks,
parent cycle) is a finding (`docs_drift.py --only graph`), never a refused load; the edge is dropped (a bad `parent:` falls back to location).
A link to a missing doc is `docs_drift`'s `dangling`, not repeated here.

around NODE [NODE...] [--depth N] [--best-effort]: one line each (blocks separated by a blank line; --best-effort prints inline `error <id>: <reason>` on unresolved ids and exits 0) --
  node <id> <kind> <status> <size>  size: doc `<KB> <lines>L`, section `L<first>-<end>`, code file `<lines>L`
                                  up <parent> (chain, nearest first)       down <child>
  msg <key> <date>                                     a request only: each message linked to it (`<session8>.<record8>`), then its words read from the local transcript: `  | ` text lines,
                                  `  > quote -- comment`, `  ? question -> answer (notes: ...)`; `msg <key> (<why>)` = no words: `no transcript on this host`, `ambiguous: N transcripts`, `automated notice`, `not found in its transcript`; bare `msg <key>` = lookup failed (`_transcripts.stored_text`)
  <d> out|in <type>[:<rel>] <other> [L<line>]          d = hops (1 unless --depth > 1); `via <id>` when d > 1
  code <STATE> <path#Symbol> [detail]                  for a doc: its citations; for a code node: who cites it
  intake (under the node line; a code `path#Symbol` or a doc `doc#Section` with a span): `read: Read <path> offset=<a> limit=<n>` (the body channel);
                                  a code symbol also `calls (same file):`, one level: each same-file callee's header, joined, + its doc's first line
                                  (`symbol_intake`); over SYMBOL_READ_MAX lines: a class reads per member, a function in parts
                                  a whole doc: its id'd sections' reads (its `##` sections when none); a whole code file: `read: Read <path>` if it fits, else its
                                  top-level spans; a request: the sections citing it and the code they cite; one SYMBOL_READ_MAX-line budget per node
  decision <date> <key> <record>                        a request only: each decision on it (a `msg` row's `records`), after its messages
  folded into req:<m> / fold req:<k>                    a request folded into m / m's duplicates (edge `folded` is printed as these lines only)
  split into req:<a>,req:<b> / up req:<k>               a request split into its parts / a split part's source (edge `parent` source `split`, part -> source)
  text <date> before: "<old>"                          a reworded request: the texts it replaced, oldest first
Ids are printed without the leading `.agent/` where that is unambiguous; NODE accepts either form.
While `migration: incremental` is on, the node, up and down lines of a legacy doc (or a section of one) end ` legacy (<reason>)` (`docs_drift.legacy_marks`, the one rule).

Item marks (`_ledger_marks`), ledger rows only, never parsed from docs: the latest `state` row per node -> attr `item_state` (the value as written, null = none) +
  `item_state_at` (its row ts); `away` rows -> attr `away` [{date, text}] (a row with text null clears the node's list). Any item kind: section, request, doc (away only).

Request nodes (`req:<n>`): attrs `text`, `msgs` (every message key linked to it, the one that opened it first; the words are not in the graph: `around` reads them), `at` (node it concerns), `state` open | closed, `closed_by`
  (`archived`: its `at` node is in an archived doc; `close`: a ledger `close` row, `reason` attr; a `close` row with `into`: a fold, `closed_by` fold, `into` attr, edge `folded` -> req:<m>; `into` a list: a split, `closed_by` split, `into` = the parts, edge `parent` part -> req:<k> (source `split`);
  `texts` [{ts, text}] the replaced texts of a reword (a later `req` row with the same id: the last text wins);
  a decision on it: `decisions` [{key, ts, record}] from `msg` rows' `records`, a fold's target gets its duplicate's messages and decisions; `decided` = the latest of them by ts;
  or the landed sha via `close_by_landing`, held while a dispatch of the request runs or is in review).

  A section's `title` = its heading text (id included).

json: {"schema": 1, "nodes": [{id, type, title?, kind?, status?, one_line?, doc?, line?, end?, bytes?, lines?, state?, item_state?, item_state_at?, away?, text?, msgs?, at?, decisions?, decided?, into?, closed_by?, reason?}],
       "edges": [{from, to, type, line?, rel?, state?, detail?, source?}], "findings": [str]}
  parent edges carry source = location | frontmatter | section | file; cites edges carry state + detail (docs_links.Row.detail).

git_state(code, commits) / landed_at / close_by_landing(g, gs): library calls for `docs_state.py`, no subcommand. Per node landed / review (+ branches) / gone from the recorded sha,
  plus worktrees, unpushed branches, merge / rebase / cherry-pick in progress (see their docstrings).

path A B: shortest path over all edges, either direction; prints `A -type-> B` / `A <-type- B` steps.

candidates: `size <id>  <KB> <lines>L  <one_line>`, `growth <id>  +<KB> since <sha> (<n> commits)  <one_line>`, `unmeasurable <id>  <why>`.
  Nominations only: an agent judges each (one proposition per node); nothing is written. Limits and their derivation: candidates().

Reads: docs/, git history of the code root (citation states), git history of the repos holding the docs (candidates)
Default: read-only
"""

from __future__ import annotations

import argparse
import json
import math
import posixpath
import re
import subprocess
import sys
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from _project import (
    INDEX_BEGIN,
    INDEX_END,
    CodeFile,
    Module,
    group_stem,
    in_stem_group,
    module_chars,
    module_code,
    module_stem_min,
    module_of_doc,
    write_doc,
    HEADING_DECOR,
    HEADING_HASHES,
    FIELD_RELATIONS,
    ledger_path,
    MD_MENTION,
    PRIVATE,
    RELATION_RESERVED as RESERVED,
    RELATION_TYPE,
    REQ_ID,
    SECTION_ID_BODY,
    SECTION_ID_END,
    doc_kind,
    frontmatter,
    is_archived,
    prose,
    read_doc,
    read_ledger,
)
from docs_data import change_times, changed_after, refs as data_refs
from docs_drift import _docs, legacy_marks, legacy_tag
from docs_index import resolve as resolve_doc
from _project import _git_argv, code_root, git, git_runner, to_host
from _transcripts import TranscriptError, stored_text  # `around` reads message words here, at query time; no cycle (_transcripts imports neither docs module)
from _lang import Symbol
from docs_links import DOCS, ROOT, Row, Symbols, citations, load, resolve, scalar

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


ITEM_MARK_TYPES = {"state": ("section", "request"), "away": ("doc", "section", "request")}  # node types each ledger mark row may name; `rec` validates the same table


def _ledger_marks(g: Graph, rows: list[dict]) -> None:
    """Item state and away markers from ledger rows onto their nodes (module docstring); a row naming no node of a fitting type is skipped here, listed by
    `docs_state.ledger_anomalies`. The ledger is their only home: a `State:` line or `! AWAY` text in a doc is prose."""
    for row in rows:
        kind, node = row.get("t"), row.get("node")
        n = g.nodes.get(node) if isinstance(node, str) else None
        if kind not in ITEM_MARK_TYPES or n is None or n["type"] not in ITEM_MARK_TYPES[kind]:
            continue
        if kind == "state":
            n.pop("item_state", None)
            n.pop("item_state_at", None)
            if isinstance(row.get("value"), str):
                n.update(item_state=row["value"], item_state_at=row.get("ts"))
        elif isinstance(row.get("text"), str):
            n.setdefault("away", []).append({"date": row.get("date"), "text": row["text"]})
        else:
            n.pop("away", None)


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


def _apply_code_rows(g: Graph, code: Path, rows: list[Row], symbols: Symbols, *, fill: bool, replace_docs: set[str] | None = None) -> None:
    """Attach code nodes and `cites` edges for `rows`. `replace_docs`: splice resolved edges into each doc's existing slot in `g.edges` (preserves code-before-data order) and drop edges/nodes `resolve()` filtered out (external roots, unbuilt mentions)."""
    counted: dict[str, int | None] = {}
    by_doc: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        if r.doc not in g.nodes:
            continue
        # line counts and symbol spans only with fill: printed by `around` / `json` alone; reading every cited file costs `show` and drift most of their time on a remote code root
        g.node(r.path, "code", **({"lines": _code_lines(code, r.path, counted)} if fill else {}))
        target = f"{r.path}#{r.symbol}" if r.symbol else r.path
        if r.symbol and target not in g.nodes:
            code_node(g, code, target, symbols if fill else None)
        if replace_docs is None:
            g.edge(r.doc, target, "cites", line=r.line, state=r.state, detail=r.detail)
        else:
            by_doc[r.doc].append({"from": r.doc, "to": target, "type": "cites",
                                  **{k: v for k, v in (("line", r.line), ("state", r.state), ("detail", r.detail)) if v not in (None, "", {})}})
    if replace_docs is None:
        return
    # resolve() is a subsequence of citations() per doc (drops external-root and unbuilt-mention rows, never adds): splice each doc's resolved edges at its first old code-cite slot.
    out_edges: list[dict] = []
    dropped: set[str] = set()
    kept: set[str] = set()
    for e in g.edges:
        if e["type"] == "cites" and e["from"] in replace_docs and g.nodes.get(e["to"], {}).get("type") == "code":
            if e["from"] in by_doc:
                new = by_doc.pop(e["from"])
                out_edges.extend(new)
                kept.update(x["to"] for x in new)
            dropped.add(e["to"])
        else:
            out_edges.append(e)
    g.edges[:] = out_edges
    if gone := dropped - kept:
        cited = {e["to"] for e in g.edges if e["type"] == "cites"}
        cited |= {t.partition("#")[0] for t in cited if "#" in t}
        dead = {t for t in gone | {t.partition("#")[0] for t in gone} if t not in cited and g.nodes.get(t, {}).get("type") == "code"}
        if dead:
            for t in dead:
                g.nodes.pop(t, None)
            g.edges[:] = [e for e in g.edges if not (e["type"] == "parent" and e["from"] in dead)]


def _apply_data_states(g: Graph, edges: list[dict], when: dict[Path, float | None] | None = None) -> None:
    rows = [e for e in edges if e["type"] == "cites" and g.nodes.get(e["to"], {}).get("type") == "data"]
    rows = list({id(e): e for e in rows}.values())
    if not rows:
        return
    docs = {e["from"].partition("#")[0] for e in rows}
    data = {e["to"] for e in rows}
    when = when if when is not None else change_times([*(DOCS / doc for doc in sorted(docs)), *(DOCS / rel for rel in sorted(data))])
    for e in rows:
        doc = e["from"].partition("#")[0]
        newer = changed_after(DOCS / doc, DOCS / e["to"], when)
        e["state"] = "GONE" if newer is None else "STALE" if newer else "OK"


def code_node(g: Graph, code: Path, nid: str, symbols: Symbols | None) -> str:
    """Add code node `path` or `path#Symbol` (+ its parent edge to the file); a symbol's `line` / `end` = its span when `symbols` resolves it. -> nid."""
    path, _, symbol = nid.partition("#")
    if not symbol:
        g.node(path, "code")
        return nid
    span = symbols.span(path, symbol) if symbols is not None else None
    g.node(nid, "code", **({"line": span[0], "end": span[1]} if span else {}))
    g.edge(nid, path, "parent", source="file")
    return nid


def build(states: bool = True, code_flag: str | None = None, symbols: Symbols | None = None) -> Graph:
    """The whole graph. states=False skips the code root: no git resolution of citations (no `state` on cites edges), no `lines` on code nodes -- drift and `docs_state` need neither."""
    g = Graph()
    paths = _docs()
    known = {_rel(p) for p in paths}
    texts = {_rel(p): p.read_text(encoding="utf-8", errors="ignore") for p in paths}
    sizes = {_rel(p): p.stat().st_size for p in paths}  # on-disk bytes (read_text's newline translation would skew them)
    overrides: dict[str, tuple[str, str]] = {}  # doc -> (parent target, as written)

    for doc, text in sorted(texts.items()):
        fields = frontmatter(text)
        lines = text.replace("\r\n", "\n").removesuffix("\n").split("\n")  # no phantom line after the final newline: a section at EOF ends on the last line
        title = next((ln[2:].strip() for ln in lines[:30] if ln.startswith("# ")), None)
        g.node(doc, "doc", title=title, kind=doc_kind(doc, text, scalar(fields, "kind")), status=scalar(fields, "status"), one_line=scalar(fields, "one_line"),
               bytes=sizes[doc], lines=len(text.splitlines()))
        sections = _sections(lines)
        for sid, _level, first, last in sections:
            if f"{doc}#{sid}" in g.nodes:
                continue  # duplicate id: docs_drift's duplicate-id; the first one is the anchor
            g.node(f"{doc}#{sid}", "section", doc=doc, line=first, end=last, title=lines[first - 1].lstrip("# ").strip())
            g.edge(f"{doc}#{sid}", doc, "parent", source="section")

    for row in read_ledger(ledger_path(DOCS)):  # manager requests: ledger `req` rows are their only home; open until a fold, a split, a `close` row, an archived `at` doc, or their commit lands (`close_by_landing`)
        if row.get("t") == "req" and isinstance(row.get("id"), str) and row["id"] not in g.nodes:
            at = row.get("at")
            g.node(row["id"], "request", text=row.get("text"), msgs=[row["msg"]] if row.get("msg") else None, at=(lookup(g, at) or at) if at else None, state="open")
        elif row.get("t") == "req" and g.nodes.get(row.get("id"), {}).get("type") == "request" and isinstance(row.get("text"), str):  # a reword: the last text wins, the earlier ones are kept
            n = g.nodes[row["id"]]
            if isinstance(n.get("text"), str) and n["text"] != row["text"]:
                n["texts"] = [*(n.get("texts") or []), {"ts": row.get("ts"), "text": n["text"]}]
            n["text"] = row["text"]
    for row in read_ledger(ledger_path(DOCS)):  # `msg` rows link messages to requests and carry decisions; `close` rows end requests: a fold (`into`) or an outcome without a doc or a landing
        if row.get("t") == "msg" and isinstance(row.get("key"), str):
            for rid in row.get("reqs") or []:
                if g.nodes.get(rid, {}).get("type") == "request" and row["key"] not in (keys := g.nodes[rid].get("msgs") or []):
                    g.node(rid, "request", msgs=[*keys, row["key"]])
            for rid, line in (row.get("records") or {}).items():
                if g.nodes.get(rid, {}).get("type") == "request":
                    g.nodes[rid].setdefault("decisions", []).append({"key": row["key"], "ts": row.get("ts"), "record": line})
        if row.get("t") == "close" and row.get("node") in g.nodes and g.nodes[row["node"]]["type"] == "request":
            if isinstance(row.get("into"), list) and row["into"] and all(p in g.nodes and g.nodes[p]["type"] == "request" for p in row["into"]):  # a split: its parts are children (`parent` edges)
                g.node(row["node"], "request", state="closed", closed_by="split", reason=row.get("reason"), into=row["into"])
                for p in row["into"]:
                    g.edge(p, row["node"], "parent", source="split")
            elif row.get("into") in g.nodes and g.nodes[row["into"]]["type"] == "request":  # a fold: closed even when it was closed already
                g.node(row["node"], "request", state="closed", closed_by="fold", reason=row.get("reason"), into=row["into"])
                g.edge(row["node"], row["into"], "folded")
            elif g.nodes[row["node"]]["state"] == "open":
                g.node(row["node"], "request", state="closed", closed_by="close", reason=row.get("reason"))
    for n in [n for n in g.nodes.values() if isinstance(n.get("into"), str)]:  # a fold: the duplicate's messages and decisions move to the request it folded into
        target = g.nodes[n["into"]]
        target["msgs"] = [*(target.get("msgs") or []), *(k for k in n.get("msgs") or [] if k not in (target.get("msgs") or []))] or None
        target["decisions"] = [*(target.get("decisions") or []), *(n.get("decisions") or [])]
    for e in [e for e in g.edges if e["type"] == "parent" and e.get("source") == "split"]:  # a split part inherits its source's messages; decisions stay on the source (landed work stays there)
        part, src = g.nodes[e["from"]], g.nodes[e["to"]]
        part["msgs"] = [*(part.get("msgs") or []), *(k for k in src.get("msgs") or [] if k not in (part.get("msgs") or []))] or None
    for n in g.nodes.values():  # after the folds: a moved decision can be the latest
        if n.get("type") == "request" and n.get("decisions"):
            n["decided"] = sorted(n["decisions"], key=lambda d: d.get("ts") or "")[-1]
    _ledger_marks(g, read_ledger(ledger_path(DOCS)))

    for doc, text in sorted(texts.items()):
        fields = frontmatter(text)
        body = prose(text.replace("\r\n", "\n"))
        cited = prose(text.replace("\r\n", "\n"), spans=False).split("\n")  # ids are written in backticks: only fences are examples
        sections = _sections(text.replace("\r\n", "\n").removesuffix("\n").split("\n"))
        archived = is_archived(doc)  # history: its citations make no edge and dangle nowhere (drift exempts archives the same way)
        for no, line in enumerate(body.split("\n"), 1):
            if not archived:
                for n in dict.fromkeys(REQ_ID.findall(cited[no - 1])):
                    rid = f"req:{n}"
                    if rid not in g.nodes:
                        g.findings.append(f"{doc}:{no}: cites `{rid}`: {UNKNOWN_REQUEST}")
                        continue
                    sid = _owner(sections, no)  # innermost id'd section around the line: "what does this section link to" (docs_state.owed_lines)
                    g.edge(f"{doc}#{sid}" if sid and f"{doc}#{sid}" in g.nodes else doc, rid, "cites", line=no)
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

    for n in g.nodes.values():  # a request whose `at` node lives in an archived doc: archiving = the plan is finished -> closed (a ledger close above wins)
        at = g.nodes.get(n.get("at") or "")
        if n["type"] == "request" and n["state"] == "open" and at and is_archived(at.get("doc", at["id"])):
            n["state"], n["closed_by"] = "closed", "archived"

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
    symbols = symbols or Symbols(code)
    if states and code.is_dir():
        rows = resolve(code, load(paths), symbols=symbols)
    else:  # no states: every citation, unjudged
        rows = [Row(doc, c.path, c.symbol, c.form, c.line, state=None) for doc, text in texts.items() for c in citations(DOCS / doc, text)]
    _apply_code_rows(g, code, rows, symbols, fill=states)

    # Data files: a `data:` marker or a link to .csv/.jsonl -> `cites` edge from the innermost id'd section (else the doc); state = STALE when the
    # data changed after the doc (docs_data.changed_after), GONE when missing, OK otherwise.
    refs ={doc: list(data_refs(doc, text)) for doc, text in sorted(texts.items())}
    when = change_times([p for doc, rs in refs.items() if rs for p in (DOCS / doc, *(DOCS / rel for _no, rel in rs))]) if states else {}
    data_edges = []
    for doc, text in sorted(texts.items()):
        lines = text.replace("\r\n", "\n").removesuffix("\n").split("\n")  # no phantom line after the final newline: a section at EOF ends on the last line
        sections = None
        for no, rel in refs[doc]:
            sections = sections if sections is not None else _sections(lines)
            sid = _owner(sections, no)
            g.node(rel, "data")
            g.edge(f"{doc}#{sid}" if sid and f"{doc}#{sid}" in g.nodes else doc, rel, "cites", line=no)
            data_edges.append(g.edges[-1])
    if states:
        _apply_data_states(g, data_edges, when)
    return g


# --- git state ----------------------------------------------------------------------------

DEFAULT_BRANCH_FALLBACK = ("main", "master")  # tried in order when origin/HEAD is unset; the first that exists as a local branch
IN_PROGRESS_MARKERS = ("MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD")  # git-dir entries present while an operation is unfinished (state Q4)


REFS_FORMAT = "%(objectname)\t%(refname)\t%(refname:short)\t%(upstream)\t%(symref)"  # tab: a refname holds no control character


def git_refs(code: Path) -> dict[str, dict]:
    """refname -> {sha, short, upstream, symref} of refs/heads and refs/remotes, in git's order (by refname): one git call."""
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


def _worktrees(code: Path) -> list[dict]:
    """`worktree list --porcelain` -> [{path, head, branch | None (detached / bare)}]; blocks are blank-line separated. Paths through `to_host`: a worktree added inside WSL is recorded as /home/...; read as is, it never resolved, so it read `unmerged` and never `removable` / `dirty`."""
    found: list[dict] = []
    for block in (git(code, "worktree", "list", "--porcelain") or "").split("\n\n"):
        fields = dict(ln.partition(" ")[::2] for ln in block.strip().split("\n") if ln)
        if "worktree" in fields:
            branch = fields.get("branch")
            found.append({"path": to_host(code, fields["worktree"]), "head": fields.get("HEAD"), "branch": branch.removeprefix("refs/heads/") if branch else None})
    return found


def _unpushed(code: Path, refs: dict[str, dict]) -> list[dict]:
    """Local branches ahead of their upstream: [{branch, ahead}], counted in one call (`upstream:track` walks both sides).
    A branch with no upstream, or whose upstream ref is gone, has nothing to be ahead of and is not listed."""
    tracked = [ref for ref, r in refs.items() if ref.startswith("refs/heads/") and r["upstream"] in refs]
    if not tracked:
        return []
    ahead: dict[str, int] = {}
    for ln in (git(code, "for-each-ref", "--format=%(refname)\t%(upstream:track,nobracket)", "refs/heads") or "").splitlines():
        ref, _, track = ln.partition("\t")
        if m := re.match(r"ahead (\d+)", track):
            ahead[ref] = int(m.group(1))
    return [{"branch": refs[ref]["short"], "ahead": ahead[ref]} for ref in tracked if ahead.get(ref)]


def _in_progress(code: Path) -> list[str]:
    """Markers of IN_PROGRESS_MARKERS present in the code root's own git dir (per worktree: `--git-path`)."""
    out = (git(code, "rev-parse", *(a for m in IN_PROGRESS_MARKERS for a in ("--git-path", m))) or "").splitlines()  # one line per marker, in order
    return [m for m, p in zip(IN_PROGRESS_MARKERS, out) if (code / to_host(code, p.strip())).exists()]  # relative to the code root, or absolute (POSIX from a WSL checkout -> its share; a join keeps an absolute path)


def _commits_present(code: Path, shas: list[str]) -> set[str]:
    """The shas that name a commit in the object database: one `cat-file --batch-check` call (output = one line per input, in order)."""
    if not shas:
        return set()
    out = (git(code, "cat-file", "--batch-check=%(objecttype)", stdin="".join(f"{sha}^{{commit}}\n" for sha in shas)) or "").splitlines()
    return {sha for sha, ln in zip(shas, out) if ln == "commit"}


def _reachable(code: Path, tip: str) -> set[str]:
    """Every commit reachable from `tip`: one `rev-list` walk (O(history), ~ms per thousand commits) replaces one `merge-base --is-ancestor` spawn per recorded sha
    (52 spawns, 2.5-4.5 s on a loaded Windows host, 2026-12-09: spawn cost, not git work, dominates)."""
    return set((git(code, "rev-list", tip) or "").split())


def _judge(code: Path, sha: str, landed: set[str]) -> dict:
    """{sha, state: landed | review, branches} of one existing full sha; `landed` = `_reachable` from the default branch's tip."""
    if sha in landed:
        return {"sha": sha, "state": "landed", "branches": []}
    held = (git(code, "for-each-ref", "--format=%(refname:short)", "--contains", sha, "refs/heads") or "").split()
    return {"sha": sha, "state": "review", "branches": held}


def _worktree_probe(wt: dict, landed: set[str] | None) -> dict:
    """wt + merged (HEAD in `landed`) + dirty (includes untracked files, None if unreadable) + born (mtime of `.git`, None if unreadable). One status spawn per worktree."""
    try:
        born = (Path(wt["path"]) / ".git").stat().st_mtime
    except OSError:
        born = None
    merged = landed is not None and bool(wt["head"]) and wt["head"] in landed
    status = git(Path(wt["path"]), "status", "--porcelain", "--untracked-files=all")
    return {**wt, "merged": merged, "dirty": bool(status.strip()) if status is not None else None, "born": born}


def git_state(code: Path, commits: dict[str, str], refs: dict[str, dict] | None = None, nodes_only: bool = False) -> dict:
    """What git says about the code root. `commits` = node id -> recorded sha (the ledger's `commit` rows, read by the caller); `refs` = `git_refs(code)` when the caller has it.
    -> {default: ref | None, code: str, nodes: {node: {sha, state: landed | review | gone, branches}}, worktrees: [{path, head, branch} + {merged, dirty} on linked ones],
        unpushed: [{branch, ahead}], in_progress: [marker], anomalies: [str], runner: {name: "wsl:<distro>" | "host", fallback: why a WSL root runs host git | None}}
    landed = sha reachable from `default`; review = on local branches only (`branches`: those containing it, maybe none); gone = sha not in the object database.
    No default branch -> anomaly, and the nodes whose sha exists are left out (nothing to judge them against); worktrees then never read as merged.
    `nodes_only`: judge the commits alone; worktrees, unpushed and in_progress come back empty with no git call (a caller reading nodes only: `load_state` for plan items).
    Calls: one ref listing (passed in or taken here), one batched existence check, one reachability walk from the default tip, one `--contains` listing per unlanded sha,
    and unless nodes_only one worktree listing, one in-progress call, one ahead count, one `status` per linked worktree; the independent calls run concurrently."""
    refs = git_refs(code) if refs is None else refs
    dref, default = _default_ref(refs), default_branch(code, refs)
    tip = refs[dref]["sha"] if dref in refs else None
    anomalies: list[str] = []
    if default is None:
        anomalies.append(f"no default branch ({', '.join(['origin/HEAD', *DEFAULT_BRANCH_FALLBACK])} all absent): landing not judged")
    shas = sorted(set(commits.values()))
    nodes: dict[str, dict] = {}
    with ThreadPoolExecutor() as pool:
        present = pool.submit(_commits_present, code, shas)
        side = None if nodes_only else (pool.submit(_unpushed, code, refs), pool.submit(_in_progress, code))
        found = [] if nodes_only else _worktrees(code)
        landed = pool.submit(_reachable, code, tip) if default is not None and tip else None
        exist = present.result()
        landed_set = landed.result() if landed is not None else None
        probes = [pool.submit(_worktree_probe, wt, landed_set) for wt in found[1:]]
        judged = {sha: pool.submit(_judge, code, sha, landed_set) for sha in shas if sha in exist and landed_set is not None}
        for node, sha in sorted(commits.items()):
            if sha not in exist:
                nodes[node] = {"sha": sha, "state": "gone", "branches": []}
            elif sha in judged:
                nodes[node] = judged[sha].result()
        worktrees = [found[0], *(p.result() for p in probes)] if found else []
        unpushed, in_progress = (side[0].result(), side[1].result()) if side else ([], [])
        result = {"default": default, "code": str(code), "nodes": nodes, "worktrees": worktrees,
                  "unpushed": unpushed, "in_progress": in_progress, "anomalies": anomalies,
                  "runner": dict(zip(("name", "fallback"), git_runner(code)))}
    anomalies += [f"{node}: recorded commit {r['sha']} is not in the repository" for node, r in nodes.items() if r["state"] == "gone"]
    return result


def landed_at(code: Path, shas: list[str], default: str) -> dict[str, int | None]:
    """sha -> Unix time it reached `default`: committer time of the oldest first-parent commit of `default` containing it -- the merge that brought it in, or
    the sha itself when it sits on that first-parent line (fast-forward, rebase, squash). None when git cannot say (sha not on `default`).
    One `git log` of `default`'s history, each commit visited once (was 1-3 spawns per sha: 4.1 s for 3 shas on a loaded Windows host, 2026-12-09)."""
    if not shas:
        return {}
    info: dict[str, tuple[int, list[str]]] = {}
    tip = None
    for ln in (git(code, "log", "--format=%H %ct %P", default) or "").splitlines():
        h, ct, *parents = ln.split()
        tip = tip or h
        info[h] = (int(ct), parents)
    chain = []
    while tip in info:
        chain.append(tip)
        tip = (info[tip][1] or [None])[0]
    landing: dict[str, str] = {}
    for c in reversed(chain):  # oldest first: a commit belongs to the first first-parent commit that reaches it
        todo = [c]
        while todo:
            h = todo.pop()
            if h in landing or h not in info:
                continue
            landing[h] = c
            todo.extend(info[h][1])
    return {sha: info[landing[sha]][0] if sha in landing else None for sha in shas}


def close_by_landing(g: Graph, gs: dict, hold: object = ()) -> None:
    """Request nodes still open whose recorded commit (a ledger `commit` row keyed `req:<n>`) is landed -> `closed`, `closed_by` = the sha. A commit on an unmerged branch closes nothing: `gs` carries it as `review`.
    `hold` = requests with a dispatch still running (`docs_state.running_items`): not closed by landing."""
    for node, r in gs["nodes"].items():
        n = g.nodes.get(node)
        if n and n["type"] == "request" and n["state"] == "open" and r["state"] == "landed" and node not in hold:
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
    """Size column of the node line: doc `<KB> <lines>L`, section and code symbol `L<first>-<end>`, code file `<lines>L`; '' otherwise."""
    if n["type"] == "section" or n["type"] == "code" and "end" in n:
        return f"L{n['line']}-{n['end']}"
    if n["type"] == "doc" and "bytes" in n:
        return f"{n['bytes'] / 1024:.1f}KB {n['lines']}L"
    return f"{n['lines']}L" if "lines" in n else ""


# Intake cap (`symbol_intake`), plan req272 S1 / D3. Derivation: the Haiku p90 of the reads workers chose on the edited file that held the edited
# line is 150, the Opus median of the same reads about 135; under 150, 99.6 % of Python functions and 93 % of classes print as one read.
SYMBOL_READ_MAX = 150


def _read(path: str, a: int, b: int) -> str:
    return f"read: Read {path} offset={a} limit={b - a + 1}"


def _span_reads(path: str, a: int, b: int) -> list[str]:
    """One read line for a span within SYMBOL_READ_MAX lines; longer: an `in parts` line, then one read line per part."""
    if b - a + 1 <= SYMBOL_READ_MAX:
        return [_read(path, a, b)]
    parts = [_read(path, s, min(s + SYMBOL_READ_MAX - 1, b)) for s in range(a, b + 1, SYMBOL_READ_MAX)]
    return [f"read: in parts of <= {SYMBOL_READ_MAX} lines", *parts]


def _header(src: list[str], sym: Symbol) -> tuple[int, str]:
    """(last header line, header joined to one line). The header is the lines before the body; a symbol with no body is its whole span."""
    last = sym.body_lineno - 1 if sym.body_lineno else sym.endlineno
    return last, " ".join(x.strip() for x in src[sym.lineno - 1:last])


def _doc_first(sym: Symbol) -> str:
    text = sym.doc.value.strip() if sym.doc else ""
    return text.splitlines()[0] if text else ""


def _callees(src: list[str], table: dict[str, Symbol], key: str) -> list[str]:
    """Same-file keys named in `key`'s span, one level: its identifiers matched on each key's last segment. `key`, its members and attributes are out
    (a field is not a callee); an identifier naming one of its members is its own def, not a mention, so it is dropped first. An ambiguous name lists every match."""
    sym = table[key]
    names = set(re.findall(r"\b[A-Za-z_]\w*\b", "\n".join(src[sym.lineno - 1:sym.endlineno])))
    own = {k for k in table if k.startswith(key + ".")}
    names -= {k.rpartition(".")[2] for k in own}
    hits = [k for k in table if k != key and k not in own and table[k].kind != "attribute" and k.rpartition(".")[2] in names]
    return sorted(hits, key=lambda k: table[k].lineno)


# Whole-node intake (a doc, a request, a code file) spends the same SYMBOL_READ_MAX lines as one symbol's block: the line budget per node.
# The char budget across nodes is intake.ts INTAKE_BODY_MAX, enforced by packIntake (whole blocks dropped), so no second number here.
def _budgeted(items: list[tuple[str, int, int, str]]) -> list[str]:
    """Read lines for (path, first, last, label) spans in order, one shared SYMBOL_READ_MAX-line budget. The first span always prints (in parts when over the cap);
    a later span that does not fit stops the list: `+k more: <labels>`. The label rides the span's first read line."""
    out: list[str] = []
    used = 0
    for k, (path, a, b, label) in enumerate(items):
        if k and used + b - a + 1 > SYMBOL_READ_MAX:
            return [*out, f"+{len(items) - k} more: " + ", ".join(i[3] for i in items[k:])]
        reads = _span_reads(path, a, b)
        reads[0] += f"  L{a}-{b} {label}"
        out += reads
        used += b - a + 1
    return out


def _doc_intake(g: Graph, nid: str) -> list[str]:
    """A whole doc: its id'd sections in document order, a section inside one already printed left out. No id'd section: its `##` sections."""
    path = f"docs/{nid}"
    secs = sorted((n for n in g.nodes.values() if n["type"] == "section" and n["doc"] == nid), key=lambda n: n["line"])
    if secs:
        spans, covered = [], 0
        for n in secs:
            if n["line"] > covered:  # sorted by line: a section starting inside the last printed span is its nested child
                spans.append((path, n["line"], n["end"], n["id"].partition("#")[2]))
                covered = n["end"]
        return _budgeted(spans)
    lines = (DOCS / nid).read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n").removesuffix("\n").split("\n")
    heads = [(no, len(h.group(1))) for no, line in _unfenced(lines) if (h := HEADING.match(line))]
    spans = []
    for i, (no, level) in enumerate(heads):
        if level == 2:
            end = next((n - 1 for n, lv in heads[i + 1:] if lv <= 2), len(lines))  # same end rule as _sections
            spans.append((path, no, end, lines[no - 1].lstrip("#").strip()))
    return _budgeted(spans)


def _request_intake(g: Graph, nid: str) -> list[str]:
    """A request: each section whose `cites` edge names it, then the code symbols that section cites. Only edges already in the graph; no citation resolution."""
    out, inc = _index(g)
    spans, seen = [], set()
    for e in inc[nid]:
        sec = g.nodes.get(e["from"], {})
        if e["type"] != "cites" or sec.get("type") != "section" or sec["id"] in seen:
            continue
        seen.add(sec["id"])
        spans.append((f"docs/{sec['doc']}", sec["line"], sec["end"], short(g, sec["id"])))
        for x in _edges_of(g, sec["id"], out, inc)[0]:
            code = g.nodes.get(x["to"], {})
            if x["type"] == "cites" and code.get("type") == "code" and "end" in code and x["to"] not in seen:
                seen.add(x["to"])
                spans.append((x["to"].partition("#")[0], code["line"], code["end"], short(g, x["to"])))
    return _budgeted(spans)


def symbol_intake(g: Graph, nid: str, symbols: Symbols) -> list[str]:
    """Lines under a node's line: the read of its span (the body channel), and for a code symbol its same-file callees. [] when the node has no span.
    A whole doc / request / code file: `_doc_intake` / `_request_intake` / one read when the file fits, else its top-level spans (`_budgeted`)."""
    n = g.nodes[nid]
    if n["type"] == "section":
        return _span_reads(f"docs/{n['doc']}", n["line"], n["end"])
    if n["type"] == "doc":
        return _doc_intake(g, nid)
    if n["type"] == "request":
        return _request_intake(g, nid)
    if n["type"] == "code" and "#" not in nid:
        if not n.get("lines"):
            return []
        if n["lines"] <= SYMBOL_READ_MAX:
            return [f"read: Read {nid}"]
        tops = sorted((s for s in symbols.outline(nid) if "." not in s.name), key=lambda s: s.lineno)
        return _budgeted([(nid, s.lineno, s.endlineno, s.name) for s in tops])
    if n["type"] != "code" or "end" not in n:
        return []
    path, _, key = nid.partition("#")
    table = symbols.table(path)
    src = (symbols.code / path).read_text(encoding="utf-8", errors="ignore").splitlines()
    sym = table[key]
    if sym.kind == "class" and sym.endlineno - sym.lineno + 1 > SYMBOL_READ_MAX:
        members = sorted((m for m in table if m.rpartition(".")[0] == key), key=lambda m: table[m].lineno)
        lines = [f"{_read(path, table[m].lineno, table[m].endlineno)}  L{table[m].lineno}-{table[m].endlineno} {m}" for m in members]
    else:
        lines = _span_reads(path, sym.lineno, sym.endlineno)
    callees = _callees(src, table, key)
    if not callees:
        return lines
    # The intake block (read lines + `calls` line + callees; the node line is not counted) stays within SYMBOL_READ_MAX lines.
    # Over it: the first callees that fit, then one `+k more callees:` line with the rest's names.
    room = SYMBOL_READ_MAX - len(lines) - 1
    shown = callees if len(callees) <= room else callees[:max(room - 1, 0)]
    block = ["calls (same file):"]
    for k in shown:
        s = table[k]
        last, header = _header(src, s)
        doc = _doc_first(s)
        block.append(f"  L{s.lineno}-{last} {header}" + (f" -- {doc}" if doc else ""))
    if len(shown) < len(callees):
        block.append(f"+{len(callees) - len(shown)} more callees: " + ", ".join(callees[len(shown):]))
    return [*lines, *block]


def outline_lines(symbols: Symbols, path: str) -> list[str]:
    return [f"outline {path}:", *(f"L{s.lineno}-{s.endlineno} {s.name}" for s in symbols.outline(path))]


def _marked(marker: str, text: str) -> list[str]:
    return [f"  {marker} {ln}".rstrip() for ln in text.split("\n")]


def _message_lines(keys: list[str]) -> list[str]:
    """`msg <key> <date>` per linked message, then its words from the transcript (`_transcripts.stored_text`): `  | ` text, `  > quote -- comment`, `  ? question -> answer (notes: ...)`.
    No words: `msg <key> (<why>)`; a failed lookup never fails `around`: bare `msg <key>`. Full text, no clip."""
    if not keys:
        return []
    try:
        found = stored_text(keys)
    except (TranscriptError, OSError):
        return [f"msg {key}" for key in keys]
    out: list[str] = []
    for key in keys:
        entry = found[key]
        if "why" in entry:
            out.append(f"msg {key} ({entry['why']})")
        elif entry.get("notice"):
            out.append(f"msg {key} (automated notice)")
        else:
            parts = entry["parts"]
            out.append(f"msg {key}" + (f" {entry['ts'][:10]}" if isinstance(entry.get("ts"), str) else ""))
            if parts.get("text"):
                out += _marked("|", parts["text"])
            for q in parts.get("quotes") or []:
                out += _marked(">", " -- ".join(x for x in (q.get("text"), q.get("comment")) if x))
            for a in parts.get("answers") or []:
                out += _marked("?", f"{a.get('question')} -> {a.get('answer')}" + (f" (notes: {a['notes']})" if a.get("notes") else ""))
    return out


def around(g: Graph, nid: str, depth: int, legacy: dict[str, str] | None = None) -> list[str]:
    """`legacy` = docs_drift.legacy_marks(): the node, up and down lines of a legacy doc (or a section of one) end ` legacy (<reason>)`."""
    out, inc = _index(g)
    s = lambda x: short(g, x)  # noqa: E731
    mark = lambda x: legacy_tag(legacy or {}, x, reason=True)  # noqa: E731
    n = g.nodes[nid]
    lines = [" ".join(x for x in ("node", s(nid), n.get("kind", "" if n["type"] == "doc" else n["type"]), n.get("status", ""), _size(n)) if x)]
    if n.get("one_line"):
        lines[0] += f" -- {n['one_line']}"
    lines[0] += mark(nid)
    parent_of = {e["from"]: e["to"] for e in g.edges if e["type"] == "parent"}
    cur, seen = parent_of.get(nid), {nid}
    while cur and cur not in seen:
        seen.add(cur)
        lines.append(f"up {s(cur)}{mark(cur)}")
        cur = parent_of.get(cur)
    lines += [f"down {s(e['from'])}{mark(e['from'])}" for e in sorted(inc[nid], key=lambda e: e["from"]) if e["type"] == "parent"]
    lines += [f"text {(t.get('ts') or '')[:10]} before: {json.dumps(t['text'], ensure_ascii=False)}" for t in n.get("texts") or []]  # a reword: the texts it replaced, oldest first
    lines += _message_lines(n.get("msgs") or [])
    lines += [f"decision {(d.get('ts') or '')[:10]} {d['key']} {d['record']}" for d in n.get("decisions") or []]
    if isinstance(n.get("into"), str):
        lines.append(f"folded into {s(n['into'])}")
    elif n.get("into"):
        lines.append("split into " + ",".join(s(p) for p in n["into"]))
    lines += [f"fold {s(e['from'])}" for e in inc[nid] if e["type"] == "folded"]
    if n.get("closed_by") == "archived":
        lines.append(f"closed by archived: its `at` {s(n['at'])} is in an archived doc")

    printed: set[tuple] = set()
    frontier, visited = [nid], {nid}
    for d in range(1, depth + 1):
        nxt = []
        for here in frontier:
            o, i = _edges_of(g, here, out, inc)
            for direction, edges in (("out", o), ("in", i)):
                for e in edges:
                    if e["type"] == "folded":  # printed by the fold lines above
                        continue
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


def _walk_cites(g: Graph, starts: list[str], depth: int) -> tuple[set[str], list[dict]]:
    """Docs with a code `cites` edge within `depth` hops of `starts`, plus direct data `cites` edges."""
    out, inc = _index(g)
    code_docs: set[str] = set()
    data_edges: list[dict] = []
    for nid in starts:
        frontier, visited = [nid], {nid}
        for _ in range(depth):
            nxt = []
            for here in frontier:
                o, i = _edges_of(g, here, out, inc)
                for direction, edges in (("out", o), ("in", i)):
                    for e in edges:
                        if e["type"] == "folded":
                            continue
                        other = e["to"] if direction == "out" else e["from"]
                        to_type = g.nodes[e["to"]]["type"]
                        if e["type"] == "cites" and to_type == "code":
                            src = g.nodes[e["from"]]
                            code_docs.add(src["doc"] if src["type"] == "section" else e["from"])
                        if e["type"] == "cites" and here == nid and to_type != "request":
                            if to_type == "data":
                                data_edges.append(e)
                            continue
                        if other != nid and other not in visited:
                            visited.add(other)
                            nxt.append(other)
            frontier = nxt
    return code_docs, data_edges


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


# --- modules (layout v3 M0 preview, M1 stubs) ----------------------------------------------------

def module_tree(files: list[CodeFile], stem_min: int = 0) -> dict[Module, tuple[int, int]]:
    """Proposed modules -> (counted chars, counted files), from the counted files (`_project.module_exclusion` = None).
    Dir modules (README): the root, and every dir holding a counted file directly or two or more child dirs that do; a dir that only passes
    through to one child gets none (I1: a level with one child and nothing to say has no README).
    Stem groups (O1), per dir: each counted file joins the shortest stem among its dir's files that its own stem equals or extends by `_<more>`
    (route.py + route_model.py + route_log.py -> `route*`); a dir with two or more groups gets one module per group, one group = its README alone.
    `README` is never a stem (the dir's own doc has that name); a dotfile or a markdown file (group_stem) has no stem and counts for the README
    only. A group under `stem_min` counted chars (`module-stem-min`, req:107) gets no module: its dir README covers it. Import clusters (O1) are
    not proposed: the design names no rule for them."""
    counted = [f for f in files if f.excluded is None]
    direct: dict[str, list[CodeFile]] = defaultdict(list)
    children: dict[str, set[str]] = defaultdict(set)
    for f in counted:
        d = posixpath.dirname(f.rel)
        direct[d].append(f)
        while d:
            parent = posixpath.dirname(d)
            children[parent].add(d)
            d = parent
    out: dict[Module, tuple[int, int]] = {}
    for d in sorted({""} | set(direct) | set(children)):
        if d == "" or direct.get(d) or len(children.get(d, ())) > 1:
            m = Module(d)
            out[m] = (module_chars(m, counted), sum(1 for f in counted if m.covers(f.rel)))
        stems = sorted({s for f in direct.get(d, []) if (s := group_stem(posixpath.basename(f.rel))) and s != "README"}, key=len)
        groups: dict[str, list[CodeFile]] = defaultdict(list)
        for f in direct.get(d, []):
            s = group_stem(posixpath.basename(f.rel))
            owner = next((t for t in stems if s == t or s.startswith(t + "_")), None)
            if owner:
                groups[owner].append(f)
        if len(groups) > 1:
            for stem, fs in sorted(groups.items()):
                if (chars := sum(f.chars for f in fs)) >= stem_min:
                    out[Module(d, stem)] = (chars, len(fs))
    return out


def module_for(path: str, tree: dict[Module, tuple[int, int]]) -> Module | None:
    """The most specific proposed module covering code path `path` (a file or a dir): its stem group, else the nearest dir module at or above it.
    A path not in the tree (a plan's file not built yet, a gone path) maps by its dir all the same. None: a path whose top dir holds no counted
    file (`docs/`, `.github/`, `.git/config`) -- the root README covers only files directly at the root, not a fallback for every path."""
    d, _, name = path.rpartition("/")
    stem = next((m for m in tree if m.stem is not None and m.dir == d and in_stem_group(name, m.stem)), None)
    if stem:
        return stem
    top = path.partition("/")[0]
    if "/" in path and not any(m.dir == top or m.dir.startswith(top + "/") for m in tree):
        return None
    cur = path if Module(path) in tree else d
    while Module(cur) not in tree:
        cur = posixpath.dirname(cur)
    return Module(cur)


def common_module(mods: set[Module], tree: dict[Module, tuple[int, int]]) -> Module:
    """Lowest common ancestor of modules: the dir module at or above every one's dir."""
    parts = [m.dir.split("/") if m.dir else [] for m in mods]
    common = []
    for seg in zip(*parts):
        if len(set(seg)) > 1:
            break
        common.append(seg[0])
    return (module_for("/".join(common), tree) or Module("")) if common else Module("")


def _units(g: Graph, docs: list[str]) -> dict[str, list[str]]:
    """Mapping units -> cited code paths. Unit = an id'd section, holding the citations whose innermost id'd section it is; a doc's citations outside
    every section form the unit `<doc>`; a doc without sections is one unit. A section that only holds sub-sections (no citation of its own, a child
    section) is a container, not a unit."""
    secs: dict[str, list[dict]] = defaultdict(list)
    for n in g.nodes.values():
        if n["type"] == "section":
            secs[n["doc"]].append(n)
    units: dict[str, list[str]] = {}
    wanted = set(docs)
    for doc in docs:
        mine = secs.get(doc, [])
        for s in mine:
            if not any(o is not s and s["line"] < o["line"] <= s["end"] for o in mine):
                units[s["id"]] = []
        if not mine:
            units[doc] = []
    for e in g.edges:
        if e["type"] != "cites" or e["from"] not in g.nodes or g.nodes[e["to"]]["type"] != "code":
            continue
        doc = e["from"]
        if doc not in wanted:  # a doc outside `docs` (archived, legacy) has no units, sections or not
            continue
        inner = [s for s in secs.get(doc, []) if s["line"] < e.get("line", 0) <= s["end"]]
        unit = max(inner, key=lambda s: s["line"])["id"] if inner else doc
        units.setdefault(unit, []).append(e["to"].partition("#")[0])
    return {u: units[u] for u in units if u in g.nodes and (units[u] or g.nodes[u]["type"] == "section" or not secs.get(u))}


def _unit_text(g: Graph, unit: str) -> str:
    n = g.nodes[unit]
    doc = n.get("doc", unit)
    lines = (DOCS / doc).read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n").split("\n")
    return "\n".join(lines[n["line"] - 1:n["end"]]) if n["type"] == "section" else "\n".join(lines)


def _landed_candidate(g: Graph, unit: str, cache: dict) -> str:
    """docs_landed's top candidate for an open item: ` ?landed <sha7> <date> <subject> (score <s>; judge it)`, '' when none.
    SINCE = the earliest date written in the item's section, else its doc's `measured:` date; neither -> not searched (said so)."""
    import docs_landed

    n = g.nodes[unit]
    text = _unit_text(g, unit)
    measured = str(frontmatter((DOCS / n["doc"]).read_text(encoding="utf-8", errors="ignore")).get("measured") or "")
    dates = sorted(re.findall(r"\b20\d{2}-\d{2}-\d{2}\b", text)) or re.findall(r"\b20\d{2}-\d{2}-\d{2}\b", measured)
    if not dates:
        return " (docs_landed: no date in the item, not searched)"
    since = dates[0]
    best = None
    for code in cache.setdefault("repos", docs_landed.repos(ROOT, None)):
        if (code, since) not in cache:
            refs = git(code, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes") or ""
            cache[(code, since)] = (docs_landed.window(code, since), {r.split("/", 1)[1] if r.startswith("origin/") else r for r in refs.split()},
                                    cache.setdefault(("default", code), docs_landed.default_branch_name(code)))
        commits, branches, default = cache[(code, since)]
        sid = unit.rpartition("#")[2]
        terms = docs_landed.names(text, sid, branches)
        ranked, _dropped = docs_landed.rank(commits, terms, docs_landed.feature_words(text, terms), default)
        if ranked and (best is None or ranked[0][0] > best[0]):
            best = ranked[0]
    return f" ?landed {best[1].sha[:7]} {best[1].date} {best[1].subject} (docs_landed score {best[0]:.1f}; a candidate, judge it)" if best else ""


def unit_modules(g: Graph, docs: list[str], full: dict[Module, tuple[int, int]]) -> dict[str, tuple[str, Module | None, set[Module]]]:
    """The one doc -> module mapping (modules preview, drain pick): unit -> (mapped | mixed | unmapped, module, modules), by module_for of its cited code."""
    mapped: dict[str, tuple[str, Module | None, set[Module]]] = {}
    for unit, paths_ in _units(g, docs).items():
        mods = {m for p in paths_ if (m := module_for(p, full))}
        if not mods:
            mapped[unit] = ("unmapped", None, mods)
        elif len(mods) == 1:
            mapped[unit] = ("mapped", next(iter(mods)), mods)
        else:
            mapped[unit] = ("mixed", common_module(mods, full), mods)
    return mapped


def modules(g: Graph, code: Path, prefixes: list[str], with_candidates: bool = True) -> tuple[list[str], dict[Module, tuple[int, int]]]:
    """The M0 preview, read-only: (lines, proposed tree). Summary first, then one block per kind. `prefixes`: code-root-relative paths the tree
    is cut to (modules at or under one, plus the root); [] = all."""
    from docs_drift import DATA_TABLE_SHARE, check_plan_closed, plan_items
    from docs_data import numeric_share, tables
    from docs_state import load_state

    files = module_code(code, DOCS)
    full = module_tree(files, module_stem_min(DOCS))
    keep = lambda m: not prefixes or not m.dir and m.stem is None or any(m.dir == p.strip("/") or m.dir.startswith(p.strip("/") + "/") for p in prefixes)  # noqa: E731
    tree = {m: v for m, v in full.items() if keep(m)}
    excluded = defaultdict(int)
    for f in files:
        if f.excluded:
            excluded[f.excluded.split(" ", 1)[0]] += f.chars

    live = sorted(n["id"] for n in g.nodes.values() if n["type"] == "doc" and n["id"].startswith(PRIVATE + "/") and not is_archived(n["id"]))
    mapped = unit_modules(g, live, full)
    in_view = {u: v for u, v in mapped.items() if v[1] is None or keep(v[1])}

    state = load_state(code)
    plan_docs = [d for d in live if d.startswith(f"{PRIVATE}/plan/")]
    items = {nid: st for d in plan_docs for nid, st in plan_items(state[0], state[1], d).items()}
    cache: dict = {}
    item_lines = [f"item {short(g, nid)} {st}" + (_landed_candidate(g, nid, cache) if st == "open" and with_candidates else "") for nid, st in sorted(items.items())]
    closed = [line.partition(": ")[0] for line in check_plan_closed([DOCS / d for d in plan_docs], state)]

    ref = f"{PRIVATE}/reference/"
    sizes: dict[Module, int] = defaultdict(int)
    data_lines = []
    for unit, (kind, m, _mods) in in_view.items():
        doc = g.nodes[unit].get("doc", unit)
        if not doc.startswith(ref) or m is None:
            continue
        text = _unit_text(g, unit)
        sizes[m] += len(text)
        if "<!-- data:begin" in text or re.search(r"^measured:[ \t]*\S", text, re.M) or any(numeric_share(b) >= DATA_TABLE_SHARE for _no, b in tables(text.split("\n"))):
            data_lines.append(f"data {short(g, unit)} -> {m.label}")
    over = [f"overrun {m.label} {chars:,} doc chars > {full.get(m, (0, 0))[0]:,} code chars" for m, chars in sorted(sizes.items(), key=lambda kv: kv[0].label)
            if chars > full.get(m, (0, 0))[0]]
    map_lines = []
    for unit, (kind, m, mods) in sorted(in_view.items()):
        if kind == "mapped":
            map_lines.append(f"map {short(g, unit)} -> {m.label}")
        elif kind == "mixed":
            map_lines.append(f"map {short(g, unit)} -> {m.label} mixed ({', '.join(sorted(x.label for x in mods))})")
        else:
            map_lines.append(f"map {short(g, unit)} unmapped")

    count = lambda k: sum(1 for v in in_view.values() if v[0] == k)  # noqa: E731
    open_single = sum(1 for nid, st in items.items() if st == "open" and mapped.get(nid, ("",))[0] == "mapped")
    legacy_ref = [d for d in live if d.startswith(ref) and module_of_doc(d) and not any(module_of_doc(d).covers(f.rel) for f in files)]
    targets = {m for _u, (k, m, _x) in in_view.items() if k == "mapped" and g.nodes[_u].get("doc", _u).startswith(ref)}
    by_state = defaultdict(int)
    for st in items.values():
        by_state[st] += 1
    n_stem = sum(1 for m in tree if m.stem)
    lines = [
        f"modules: {len(tree) - n_stem} dir + {n_stem} stem group(s), {sum(v[0] for m, v in tree.items() if m.stem is None and m.dir == ''):,} code chars counted; excluded: "
        + (", ".join(f"{k} {v:,}" for k, v in sorted(excluded.items())) or "none"),
        f"sections: {count('mapped')} mapped, {count('mixed')} mixed (lowest common ancestor), {count('unmapped')} unmapped, of {len(live)} live private doc(s)",
        f"plan items: " + (", ".join(f"{k} {v}" for k, v in sorted(by_state.items())) or "none") + f"; {len(closed)} plan doc(s) closed",
        f"after migration: {len(over)} size overrun(s), {len(data_lines)} data in reference, {len(closed)} closed plan(s)",
        f"estimate: mechanical {open_single + len(closed) + len(legacy_ref)} (open items to one module {open_single}, closed plans {len(closed)}, legacy reference docs {len(legacy_ref)}); "
        f"judgment {len(targets) + count('mixed') + count('unmapped')} (module docs {len(targets)}, mixed {count('mixed')}, unmapped {count('unmapped')}); "
        "per-item cost unknown until the pilot (S4) measures it: rounds, $ and 7 d quota % not estimated",
        "",
        *(f"module {m.label} {chars:,} chars {n} file(s)" + (" doc" if (DOCS / m.doc).is_file() else "") for m, (chars, n) in sorted(tree.items(), key=lambda kv: (kv[0].dir, kv[0].stem or ""))),
        "", *map_lines, "", *item_lines, "", *over, *data_lines, *(f"closed {short(g, d)}" for d in closed),
    ]
    return lines, tree


STUB_ONE_LINE = "{label} -- module stub, written in migration M3"


def write_stubs(tree: dict[Module, tuple[int, int]], *, write: bool, say=print) -> int:
    """M1: one stub per proposed module whose doc is absent: frontmatter `one_line`, a title, and (README) the index markers, nothing else;
    the READMEs' index blocks are then regenerated (docs_readme.refresh). An existing doc is never touched. -> stubs (to be) written."""
    import docs_readme

    made = []
    for m in sorted(tree, key=lambda m: (m.dir, m.stem or "")):
        path = DOCS / m.doc
        if path.exists():
            continue
        body = f"---\none_line: {STUB_ONE_LINE.format(label=m.label)}\n---\n\n# {m.label}\n" + (f"\n{INDEX_BEGIN}\n{INDEX_END}\n" if m.stem is None else "")
        say(f"  stub docs/{m.doc}")
        if write:
            path.parent.mkdir(parents=True, exist_ok=True)
            write_doc(path, body)
        made.append(m.doc)
    if write and made:
        docs_readme.refresh(made, write=True, say=lambda _line: None)
    return len(made)


DRAIN_DAYS = 30  # S5 churn window: a commit counts for a module when it touches the module's counted code within these days


def _churn(code: Path, counted: set[str], tree: dict[Module, tuple[int, int]]) -> dict[Module, int]:
    """Commits in DRAIN_DAYS per module; a commit counts once for each module its counted files map to (module_for)."""
    out: dict[Module, int] = defaultdict(int)
    log = git(code, "log", "--relative", f"--since={DRAIN_DAYS} days ago", "--format=%x1e", "--name-only") or ""
    for block in log.split("\x1e")[1:]:
        for m in {module_for(f, tree) for f in block.splitlines() if f in counted}:
            if m is not None:
                out[m] += 1
    return out


def drain_next(g: Graph, code: Path, legacy: dict[str, str]) -> tuple[Module, int, int] | None:
    """S5 drain pick, read-only: (module, legacy docs mapped to it, commits in DRAIN_DAYS) of the not-yet-migrated module with the most commits (ties: label).
    Migrated = reference doc present and no longer the write_stubs stub, and no legacy doc maps to it (unit_modules). None = every module migrated."""
    files = module_code(code, DOCS)
    full = module_tree(files, module_stem_min(DOCS))
    counted = {f.rel for f in files if f.excluded is None}
    live = sorted(n["id"] for n in g.nodes.values() if n["type"] == "doc" and n["id"].startswith(PRIVATE + "/") and not is_archived(n["id"]))
    by_doc: dict[str, set[Module]] = defaultdict(set)
    for unit, (_kind, _m, mods) in unit_modules(g, live, full).items():
        by_doc[g.nodes[unit].get("doc", unit)] |= mods
    legacy_n: dict[Module, int] = defaultdict(int)
    for doc in legacy:
        for m in by_doc.get(doc, ()):
            legacy_n[m] += 1
    churn = _churn(code, counted, full)
    pick: tuple[tuple[int, str], Module] | None = None
    for m in full:
        path = DOCS / m.doc
        stub = not path.is_file() or frontmatter(path.read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n")).get("one_line") == STUB_ONE_LINE.format(label=m.label)
        if not stub and not legacy_n[m]:
            continue
        key = (-churn[m], m.label)
        if pick is None or key < pick[0]:
            pick = (key, m)
    return None if pick is None else (pick[1], legacy_n[pick[1]], churn[pick[1]])


def _around_one(g: Graph, code: Path, symbols: Symbols, name: str, depth: int, best_effort: bool) -> list[str]:
    """One NODE's `around` lines (+ `symbol_intake`); under `best_effort`, unresolved ids return an inline `error <id>: ...` line instead of raising SystemExit."""
    rel, _, key = name.partition("#")
    nid = lookup(g, name)
    uncited = nid is None and (code / rel).is_file()  # an uncited code path or path#Symbol: a brief names spans before a doc cites them
    if uncited:
        nid = code_node(g, code, name, symbols)
    if nid is None:
        if best_effort:
            return [f"error {name}: no node (a doc path, doc#Section, or a cited code path)"]
        nid = find(g, name)
    node = g.nodes[nid]
    if node["type"] == "code":
        if "#" in nid and "end" not in node:
            span = symbols.span(*nid.split("#", 1))
            if span:
                g.node(nid, "code", line=span[0], end=span[1])
        elif "#" not in nid and "lines" not in node:
            g.node(nid, "code", lines=_code_lines(code, nid, {}))
    if node["type"] == "code" and "#" in nid and "end" not in node:
        if isinstance(symbols.table(rel), dict):  # a stale id: the did-you-mean, then the file's outline; exit 0
            return [f"`{name}`: {symbols.lookup(rel, key)}", *outline_lines(symbols, rel)]
        if uncited:
            g.nodes.pop(nid, None)
            if g.edges and g.edges[-1].get("from") == nid:
                g.edges.pop()
            reason = f"no symbol span ({symbols.lookup(rel, key) or 'no language backend for the file'})"
            if best_effort:
                return [f"error {name}: {reason}"]
            raise SystemExit(f"`{name}`: {reason}")
    parent_of = {e["from"]: e["to"] for e in g.edges if e["type"] == "parent"}
    marked = [nid]
    cur, seen = parent_of.get(nid), {nid}
    while cur and cur not in seen:
        seen.add(cur)
        marked.append(cur)
        cur = parent_of.get(cur)
    marked += [e["from"] for e in g.edges if e["type"] == "parent" and e["to"] == nid]
    doc_ids = list({x.partition("#")[0] for x in marked if g.nodes.get(x, {}).get("type") in ("doc", "section")})
    from docs_drift import legacy_among
    lines = around(g, nid, depth, legacy_among(doc_ids, graph=g))
    return [lines[0], *symbol_intake(g, nid, symbols), *lines[1:]]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--code-root", metavar="DIR", help="code checkout the docs cite (default: as docs_links.py)")
    sub = parser.add_subparsers(dest="command", required=True)
    a = sub.add_parser("around", help="one or more nodes' parent chain, children, neighbours and code status, one line each; a span's read line and same-file callees")
    a.add_argument("nodes", nargs="+", metavar="NODE", help="doc path, doc#Section, or cited code path")
    a.add_argument("--depth", type=int, default=1, help="hops of neighbours (default: %(default)s)")
    a.add_argument("--best-effort", action="store_true", help="print an inline `error <id>: <reason>` for unresolved ids and keep going (exit 0)")
    sub.add_parser("json", help="the whole graph as JSON (schema in the description)")
    p = sub.add_parser("path", help="shortest edge path between two nodes, either direction")
    p.add_argument("a")
    p.add_argument("b")
    sub.add_parser("candidates", help="split nominations among live docs by size and growth, one line each (nominations only)")
    m = sub.add_parser("modules", help="layout v3 preview (M0): proposed module tree, section -> module map, plan items, post-migration findings, estimate")
    m.add_argument("paths", nargs="*", metavar="PATH", help="cut the tree to these code-root-relative dirs (default: the whole code root)")
    m.add_argument("--write-stubs", action="store_true", help="MUTATES: create the stub doc of every proposed module that has none (M1)")
    m.add_argument("--no-candidates", action="store_true", help="skip the docs_landed search for open items (faster)")
    args = parser.parse_args()

    if args.command == "modules":
        code = code_root(ROOT, args.code_root)
        lines, tree = modules(build(states=False, code_flag=args.code_root), code, args.paths, not args.no_candidates)
        if args.write_stubs:
            lines += ["", f"wrote {write_stubs(tree, write=True, say=lambda _l: None)} stub(s)"]
        print("\n".join(lines))
        return 0

    if args.command == "candidates":  # no citation states needed: skip the git resolution
        print("\n".join(candidates(build(states=False, code_flag=args.code_root)) or ["none"]))
        return 0
    code = code_root(ROOT, args.code_root)
    symbols = Symbols(code)
    g = build(states=args.command != "around", code_flag=args.code_root, symbols=symbols)
    if args.command == "json":
        print(json.dumps(g.as_json(), indent=1, ensure_ascii=False))
        return 0
    if args.command == "around":
        depth = max(1, args.depth)
        starts = [nid for name in args.nodes if (nid := lookup(g, name)) is not None]
        code_docs, data_edges = _walk_cites(g, starts, depth)
        if code_docs and code.is_dir():
            _apply_code_rows(g, code, resolve(code, load([DOCS / d for d in sorted(code_docs)]), symbols=symbols), symbols, fill=False, replace_docs=code_docs)
        _apply_data_states(g, data_edges)
        blocks = ["\n".join(_around_one(g, code, symbols, name, depth, args.best_effort)) for name in args.nodes]
        print("\n\n".join(blocks))
        return 0
    steps = path(g, find(g, args.a), find(g, args.b))
    if steps is None:
        print("no path")
        return 1
    print("\n".join(steps))
    return 0


if __name__ == "__main__":
    sys.exit(main())
