#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*"]
# ///
# Deps = docs_graph.py's (it builds the graph through docs_links, whose citation states parse cited symbols through the same `_lang` backends).
"""Record and show project state: manager requests, item state, commits (docs ledger).

`Default: mutating` is the tool's weakest guarantee: `rec` and `adopt` write (ledger, docs); `show` never writes (its `--clean` / `--json` / `--filter` / `--plan` / `--max-chars` only change what is printed).

The ledger (docs/.agent/.ledger.jsonl, append-only JSONL, tracked by the docs/.agent repo) is the only home of state that no document carries: manager requests, the commit that implemented an item, the
adoption mark. Rows: `adopt` {t, ts}; `msg` {t, key, session, ts, reqs: [req ids] | null}; `req` {t, id: "req:<n>", ts, session, msg, text, at?};
`commit` {t, node, sha, ts, session}; hooks/dispatch-log.mjs adds `dispatch` and `report`. Node ids in rows are graph ids (`.agent/plan/x.md#S1`); the input accepts any form `docs_graph.py around` accepts.

adopt: writes the `adopt` row (once; a second call changes nothing). From it on the project enforces request recording; `rec` refuses before it.

rec: ONE call per turn, before the reply text, JSON on stdin, every key optional:
  {"msgs":    {"<session8>.<record8>": null | [{"text": "<request, one line>", "at": "<node>", "record": "<decision line>"}]},
   "state":   {"<doc>#<section id>": "<State value> | null"},
   "commits": {"<doc>#<section id>" | "req:<n>": "<sha or unique prefix>"}}
  msgs: null = a plain acknowledgement, recorded as such; a list = one `req` row per request (id = max in the ledger + 1). `at` alone: open request attached to that node.
    `at` + `record`: appends `- <date> [user] <record> (req:<n>)` as the last line of that section, which closes the request in the same call (a doc citing `req:<n>` is what closes it).
    A key recorded before is refused (checked under the lock).
  state: replaces or inserts the `State:` line right under the heading (STATE_VALUES grammar); null deletes it.
  commits: the sha resolves in the code root and is stored full; the latest row per node wins. `commit_pairs(rows)` -> {node: sha} feeds `docs_graph.git_state`.
All input is validated first: any error -> exit 2, nothing written. Then, under an OS lock on docs/.agent/.ledger.lock (released when the process dies, so never stale): ids are allocated, all ledger rows
are appended in one write, then each changed doc is replaced via temp file + os.replace. Ledger first on purpose: a crash in between leaves an open request, never a citation of an unknown id.
Output, one line per change: `+ req:<n> <key> "<text>" -> <at> closed | open @<at> | open`, `= <key> null`, `~ <node> State: <old> -> <new>`, `- <node> State: <old>`, `> <node> <sha7> landed | review <branches> | gone`,
then `open requests: N` and a `!` line per anomaly of the touched nodes.

show [--filter GROUP]... [--plan DOC] [--max-chars N] [--json] [--clean [--messages KEY...]]: the project state, derived from the graph (`State:` lines, request nodes, docs), git and the ledger; read-only.
  One line per item `<group> <node> <detail>` (`! <text>` for an anomaly), groups in this order, nothing stored:
  `!` anomaly   contradictions: a landed commit under `State: queued`, a recorded commit git cannot resolve, an implementer report with no commit row, a dispatch with no `Nodes:` line, a cited unknown `req:<n>`
  running       dispatch rows with no report row yet: `<item> <role> <id> <task> [model]`
  review        an item or request whose recorded commit is on an unmerged branch (merge owed): `<node> <sha7> <branches>`
  request       open manager requests (a request in review is listed there only): `req:<n> open [@<node>] "<text>"`
  held / ask / manager   items typed `State: held|ask|manager <text>` (`held` with a recorded unmerged commit also names it)
  away          `! AWAY` markers: `<node> <date> <what -- why -- evidence>`
  next          `State: queued` items of live plans (kind plan, status live), plan order = `relations: {type: after}`, then document order; not running, in review or already landed
  report        live docs under report/ (kind derived from the path) whose `## R<n>` section has no `State:`, or an open one no other group shows (`held` / `ask` / `manager` list it there; closed = `dropped`; done = moved to archive/report/), newest R<n> first, `[<state>]` when set
  git           merge / rebase / cherry-pick in progress, linked worktrees (`removable` = clean and merged into the default branch), branches ahead of their upstream
  Caps (the plan, Q2): anomaly, running, review, request, held, ask, manager, away uncapped (each line is an action owed); next 3 per plan and 8 in all; report 5 newest; git 8. A capped group ends in
  `(+N: docs_state.py show --filter <group>)`. `--filter` shows only the named groups, uncapped. `--max-chars` (default 6000; 0 = none) drops lines from the tail, last group first, into the same `(+N: ...)` lines.
  `--plan DOC`: only the items of that doc (no git / report group). `--json`: {groups: {group: [line]}, hidden: {group: N}}.
  `--clean`: prints `clean` and exits 0, or the reasons and exits 1: a merge / rebase / cherry-pick in progress in the code root, or a manager message with no ledger `msg` row. The messages are classified by the
  Stop-hook's classifier (JS, the only one), so the caller passes their keys: `--messages $(node <plugin>/hooks/project-state.mjs pending <transcript.jsonl>)` prints the unrecorded ones (an empty list = checked, none missing);
  without `--messages` the message check is not made and the output says so.

Reads: docs/.agent/.ledger.jsonl, docs/ (the graph), git of the code root
Default: mutating
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from _project import LEDGER, MSG_KEY, PRIVATE, REQ_ID, STATE_LINE, code_root, git, is_archived, read_ledger, state_problem
from docs_graph import UNKNOWN_REQUEST, Graph, _sections, build, close_by_landing, git_state, lookup, short, state_anomalies, state_line_no
from docs_links import DOCS, ROOT

try:  # capability probe, not an OS name: POSIX advisory locks when the module exists, the Windows byte-range lock otherwise
    import fcntl

    def _lock(f) -> None:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def _unlock(f) -> None:
        fcntl.flock(f, fcntl.LOCK_UN)
except ImportError:
    import msvcrt

    def _lock(f) -> None:
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)

    def _unlock(f) -> None:
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)

LOCK = f"{LEDGER.rpartition('/')[0]}/.ledger.lock"  # docs-relative, next to the ledger
LOCK_TIMEOUT_S = 30  # a holder keeps the lock for one ledger append + a few file replaces (milliseconds); 30 s is slow-disk headroom, not a tuned value
LOCK_POLL_S = 0.05
INPUT_KEYS = ("msgs", "state", "commits")
REQUEST_KEYS = ("text", "at", "record")
SHA = re.compile(r"[0-9a-fA-F]{4,40}")


class RecError(Exception):
    """Input or ledger state `rec` refuses: exit 2, nothing written."""


@contextmanager
def ledger_lock():
    path = DOCS / LOCK
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a+b") as f:
        deadline = time.monotonic() + LOCK_TIMEOUT_S
        while True:
            try:
                _lock(f)
                break
            except OSError:
                if time.monotonic() > deadline:
                    raise SystemExit(f"ledger lock {LOCK} busy for {LOCK_TIMEOUT_S}s")
                time.sleep(LOCK_POLL_S)
        try:
            yield
        finally:
            _unlock(f)


def commit_pairs(rows: list[dict]) -> dict[str, str]:
    """node -> sha from the ledger's `commit` rows, the latest row per node winning: the `commits` argument of `docs_graph.git_state`."""
    return {r["node"]: r["sha"] for r in rows if r.get("t") == "commit" and isinstance(r.get("node"), str) and isinstance(r.get("sha"), str)}


def ledger_anomalies(g: Graph, rows: list[dict]) -> list[str]:
    """Contradictions of the ledger itself: a dispatch whose brief had no `Nodes:` line (it names no item), and an implementer (dispatch row `role`) whose `report` row exists
    but whose item (first dispatch node) has no `commit` row: the hand-back hash was never recorded. Other roles hand back no commit.
    Dispatches appended before the `adopt` row are not judged: they predate the brief and recording rules, and an append-only ledger could never clear them.
    """
    committed = {lookup(g, node) or node for node in commit_pairs(rows)}
    reported = {r.get("id") for r in rows if r.get("t") == "report"}
    start = next((i for i, r in enumerate(rows) if r.get("t") == "adopt"), 0)
    out = []
    for r in rows[start:]:
        if r.get("t") == "dispatch" and not r.get("nodes"):
            out.append(f"{r.get('id')}: dispatch brief has no `Nodes:` line")
        if r.get("t") == "dispatch" and r.get("role") == "implementer" and r.get("id") in reported and r.get("nodes"):
            item = lookup(g, r["nodes"][0]) or r["nodes"][0]
            if item not in committed:
                out.append(f"{item}: implementer report {r['id']} has no recorded commit")
    return list(dict.fromkeys(out))


def _now_iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")  # the shape JS `toISOString()` writes


def _validate(payload: object, g: Graph, code: Path) -> dict:
    """Input -> plan {msgs: {key: None | [{text, at, record}]}, state: {node: value | None}, commits: {node: full sha}}, nodes canonical; every problem listed, then RecError."""
    errors: list[str] = []
    if not isinstance(payload, dict) or not set(payload) <= set(INPUT_KEYS):
        raise RecError(f"input must be a JSON object with keys from {', '.join(INPUT_KEYS)}")
    plan: dict = {"msgs": {}, "state": {}, "commits": {}}
    for part in INPUT_KEYS:
        if not isinstance(payload.get(part, {}), dict):
            errors.append(f"{part}: must be an object")
            payload = {**payload, part: {}}

    for key, reqs in payload.get("msgs", {}).items():
        if not MSG_KEY.fullmatch(key):
            errors.append(f"msgs {key!r}: key must be <session id first 8>.<record id first 8 hex>")
        if reqs is None:
            plan["msgs"][key] = None
            continue
        if not isinstance(reqs, list) or not reqs:
            errors.append(f"msgs {key}: null (acknowledgement) or a non-empty list of requests")
            continue
        planned = []
        for i, req in enumerate(reqs):
            where = f"msgs {key}[{i}]"
            if not isinstance(req, dict) or not set(req) <= set(REQUEST_KEYS):
                errors.append(f"{where}: an object with keys from {', '.join(REQUEST_KEYS)}")
                continue
            text, at, record = (req.get(k) for k in REQUEST_KEYS)
            if not isinstance(text, str) or not text.strip() or "\n" in text:
                errors.append(f"{where}: `text` must be one non-empty line")
            if record is not None and (not isinstance(record, str) or not record.strip() or "\n" in record or not at):
                errors.append(f"{where}: `record` must be one non-empty line and needs `at`")
            node = None
            if at is not None:
                node = lookup(g, at) if isinstance(at, str) else None
                if node is None or g.nodes[node]["type"] not in ("doc", "section"):
                    errors.append(f"{where}: `at` {at!r} is not a doc or section of the graph")
                elif record is not None and g.nodes[node]["type"] != "section":
                    errors.append(f"{where}: `record` needs `at` to be an id'd section, got {short(g, node)}")
            planned.append({"text": text, "at": node, "record": record})
        plan["msgs"][key] = planned

    for node_in, value in payload.get("state", {}).items():
        node = lookup(g, node_in)
        if node is None or g.nodes[node]["type"] != "section":
            errors.append(f"state {node_in!r}: not an id'd section of the graph")
        elif node in plan["state"]:
            errors.append(f"state {node_in!r}: node given twice")
        elif value is None:
            plan["state"][node] = None
        elif not isinstance(value, str) or (why := state_problem(value)):
            errors.append(f"state {node_in!r}: {why if isinstance(value, str) else 'value must be a string or null'}")
        else:
            plan["state"][node] = value

    for node_in, sha in payload.get("commits", {}).items():
        node = lookup(g, node_in)
        if node is None or g.nodes[node]["type"] not in ("section", "request"):
            errors.append(f"commits {node_in!r}: not an id'd section or request of the graph")
        elif node in plan["commits"]:
            errors.append(f"commits {node_in!r}: node given twice")
        elif not isinstance(sha, str) or not SHA.fullmatch(sha):
            errors.append(f"commits {node_in!r}: {sha!r} is not a hex sha or prefix of 4-40 digits")
        else:
            full = git(code, "rev-parse", "--verify", "-q", f"{sha}^{{commit}}")
            if full is None:
                errors.append(f"commits {node_in!r}: {sha} is not a commit of the code root (or the prefix is ambiguous)")
            else:
                plan["commits"][node] = full.strip()
    if errors:
        raise RecError("\n".join(errors))
    return plan


def _read_doc(doc: str) -> tuple[str, str]:
    """(text with \\n newlines, the file's newline style): a CRLF doc stays CRLF."""
    raw = (DOCS / doc).read_bytes().decode("utf-8")
    return raw.replace("\r\n", "\n"), "\r\n" if "\r\n" in raw else "\n"


def _edit(text: str, doc: str, ops: list[tuple]) -> tuple[str, dict[str, tuple[str, str]]]:
    """Apply ops [("state", sid, value | None) | ("record", sid, line)] to one doc's text -> (new text, {sid: (report symbol, `State: ...` tail)} per state op)."""
    notes: dict[str, tuple[str, str]] = {}
    for op in ops:
        lines = text.split("\n")
        secs: dict[str, tuple[int, int]] = {}
        for sid, _level, first, end in _sections(lines):
            secs.setdefault(sid, (first, end))  # a duplicate id: the first is the anchor, as in the graph
        kind, sid = op[0], op[1]
        if sid not in secs:
            raise RecError(f"{doc}#{sid}: section no longer in the doc")
        first, end = secs[sid]
        if kind == "state":
            value = op[2]
            at = state_line_no(lines, _sections(lines), sid)
            old = STATE_LINE.match(lines[at - 1]).group(1) if at else None  # type: ignore[union-attr]
            if value is None:
                if at:
                    del lines[at - 1]
                notes[sid] = ("-", f"State: {old}") if at else ("=", "State: (none)")
            elif old == value:
                notes[sid] = ("=", f"State: {value}")
            else:
                if at:
                    lines[at - 1] = f"State: {value}"
                else:
                    lines.insert(first, f"State: {value}")  # right under the heading (first is 1-based: the heading is index first-1)
                    if first + 1 < len(lines) and lines[first + 1].strip():
                        lines.insert(first + 1, "")  # a following paragraph must not fuse with the State line
                notes[sid] = ("~", f"State: {old if old is not None else '(none)'} -> {value}")
        else:
            last = max(no for no in range(first, min(end, len(lines)) + 1) if lines[no - 1].strip())  # the heading itself is non-blank: always found
            lines.insert(last, op[2])
        text = "\n".join(lines)
    return text, notes


def _replace(path: Path, data: bytes) -> None:
    """Temp file in the same directory + os.replace: a reader sees the old doc or the new one, never half."""
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def record(payload: object, now: datetime | None = None) -> list[str]:
    """`rec`: validate, then ledger rows + doc edits under the lock (module docstring) -> the output lines. Raises RecError before anything is written."""
    now = now or datetime.now(timezone.utc)
    ledger = DOCS / LEDGER
    if not any(r.get("t") == "adopt" for r in read_ledger(ledger)):
        raise RecError("project not adopted: run `docs_state.py adopt` first")
    g = build(states=False)
    code = code_root(ROOT, None)
    plan = _validate(payload, g, code)
    ts = _now_iso(now)
    today = now.astimezone().date().isoformat()
    prefixes = {k.partition(".")[0] for k in plan["msgs"]}
    session = prefixes.pop() if len(prefixes) == 1 else None  # rows know only the 8-char prefix of the PM's session id: the message keys carry it

    with ledger_lock():
        rows = read_ledger(ledger)
        taken = {r.get("key") for r in rows if r.get("t") == "msg"}
        if taken & set(plan["msgs"]):
            raise RecError(f"msgs {sorted(taken & set(plan['msgs']))}: already recorded (a concurrent rec)")
        next_id = max((int(m.group(1)) for r in rows if r.get("t") == "req" for m in [REQ_ID.fullmatch(str(r.get("id")))] if m), default=0) + 1
        out: list[str] = []
        new_rows: list[dict] = []
        ops: dict[str, list[tuple]] = {}
        touched: list[str] = []
        for key, reqs in plan["msgs"].items():
            if reqs is None:
                new_rows.append({"t": "msg", "key": key, "session": key.partition(".")[0], "ts": ts, "reqs": None})
                out.append(f"= {key} null")
                continue
            ids = []
            for req in reqs:
                rid = f"req:{next_id}"
                next_id += 1
                ids.append(rid)
                new_rows.append({"t": "req", "id": rid, "ts": ts, "session": key.partition(".")[0], "msg": key, "text": req["text"],
                                 **({"at": req["at"]} if req["at"] is not None else {})})
                where = short(g, req["at"]) if req["at"] else None
                if req["record"]:
                    ops.setdefault(g.nodes[req["at"]]["doc"], []).append(("record", req["at"].partition("#")[2], f"- {today} [user] {req['record']} ({rid})"))
                    tail = f"-> {where} closed"
                else:
                    tail = f"open @{where}" if where else "open"
                touched += [rid, *([req["at"]] if req["at"] else [])]
                out.append(f"+ {rid} {key} {json.dumps(req['text'], ensure_ascii=False)} {tail}")
            new_rows.append({"t": "msg", "key": key, "session": key.partition(".")[0], "ts": ts, "reqs": ids})
        for node, value in plan["state"].items():
            ops.setdefault(g.nodes[node]["doc"], []).append(("state", node.partition("#")[2], value))
            touched.append(node)
        for node, sha in plan["commits"].items():
            new_rows.append({"t": "commit", "node": node, "sha": sha, "ts": ts, "session": session})
            touched.append(node)

        edited: dict[str, bytes] = {}
        state_notes: dict[str, tuple[str, str]] = {}  # node -> report line parts
        for doc, doc_ops in ops.items():  # all computed before the first write: a vanished section refuses the whole call
            text, nl = _read_doc(doc)
            new, notes = _edit(text, doc, doc_ops)
            state_notes.update({f"{doc}#{sid}": note for sid, note in notes.items()})
            if new != text:
                edited[doc] = new.replace("\n", nl).encode("utf-8")
        ledger.parent.mkdir(parents=True, exist_ok=True)
        if new_rows:
            with open(ledger, "ab") as f:
                f.write("".join(f"{json.dumps(r, ensure_ascii=False)}\n" for r in new_rows).encode("utf-8"))  # one write: the request exists before anything cites it
                f.flush()
                os.fsync(f.fileno())
        for doc, data in edited.items():
            _replace(DOCS / doc, data)

    out += [f"{sym} {short(g, node)} {tail}" for node, (sym, tail) in ((n, state_notes[n]) for n in plan["state"])]
    g2, gs, after = load_state(code)
    for node, sha in plan["commits"].items():
        r = gs["nodes"].get(node)
        out.append(f"> {short(g, node)} {sha[:7]} " + (f"{r['state']}{' ' + ','.join(r['branches']) if r['state'] == 'review' and r['branches'] else ''}" if r else "(no default branch: landing not judged)"))
    out.append(f"open requests: {sum(1 for n in g2.nodes.values() if n['type'] == 'request' and n['state'] == 'open')} (docs_state.py show --filter request)")
    mine = tuple(f"{n}:" for n in dict.fromkeys(touched))
    for a in [*gs["anomalies"], *state_anomalies(g2, gs), *ledger_anomalies(g2, after)]:
        if a.startswith(mine) or not re.match(r"\S+: ", a):
            out.append(f"! {a}")
    return out


def adopt(now: datetime | None = None) -> str:
    """Write the `adopt` row unless the ledger has one."""
    ledger = DOCS / LEDGER
    if not (DOCS / PRIVATE).is_dir():
        raise RecError(f"no docs/{PRIVATE} in this project")
    with ledger_lock():
        found = next((r for r in read_ledger(ledger) if r.get("t") == "adopt"), None)
        if found:
            return f"already adopted {found.get('ts')}"
        ts = _now_iso(now or datetime.now(timezone.utc))
        with open(ledger, "ab") as f:
            f.write(f"{json.dumps({'t': 'adopt', 'ts': ts})}\n".encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
    return f"adopted {ts}"


def load_state(code: Path) -> tuple[Graph, dict, list[dict]]:
    """(graph with request nodes closed by landing, `git_state` of the code root, ledger rows): the one derivation `rec` and `show` both read."""
    rows = read_ledger(DOCS / LEDGER)
    g = build(states=False)
    gs = git_state(code, commit_pairs(rows))
    close_by_landing(g, gs)
    return g, gs, rows


# --- show ---------------------------------------------------------------------------------

GROUPS = ("anomaly", "running", "review", "request", "held", "ask", "manager", "away", "next", "report", "git")  # print order = priority: a char-bound cut takes the tail first
NEXT_PER_PLAN = 3  # caps below: the plan's Q2 -- every uncapped group's line is an action owed, so those are never cut by count; these three are the groups that grow without an action behind them
CAPS = {"next": 8, "report": 5, "git": 8}  # next: in all (NEXT_PER_PLAN per plan); report: newest; git: lines
DEFAULT_MAX_CHARS = 6000  # plan Q2: state output + context_usage --state stay under the 10,000-char hook-injection limit
TEXT_MAX = 100  # request text / task / title clipped here: the line is a pointer, the node holds the full text
PLAN_KIND, REPORT_KIND = "plan", "unscheduled-finding"
DEAD_STATUS = ("superseded",)  # a doc with this status, or one under archive/, is history: its items are not state
CLOSED_STATES = ("dropped",)  # a report whose State keyword is one of these is closed; it belongs in archive/report/
SECTION_GROUPS = ("held", "ask", "manager")  # State keywords that list their section in that group (derive); a report under one is listed there only


def _clip(text: object) -> str:
    s = " ".join(str(text).split())
    return s if len(s) <= TEXT_MAX else s[: TEXT_MAX - 3] + "..."


def _live(g: Graph, doc: str) -> bool:
    n = g.nodes.get(doc, {})
    return not is_archived(doc) and n.get("status") not in DEAD_STATUS


def _report_state(g: Graph, doc: str) -> str | None:
    """`State:` of the report's own `## R<n>` section (id = file stem); None = none yet."""
    return g.nodes.get(f"{doc}#{doc.rsplit('/', 1)[-1].removesuffix('.md')}", {}).get("state")


def _plan_order(g: Graph, plans: set[str]) -> list[str]:
    """Live plans, each after the plans its `relations: {type: after, to: X}` names (depth first), otherwise by doc id; a cycle falls back to doc id order for the rest."""
    after: dict[str, list[str]] = {}
    for e in g.edges:
        if e["type"] == "relation" and e.get("rel") == "after":
            after.setdefault(e["from"], []).append(e["to"].partition("#")[0])
    out: list[str] = []
    seen: set[str] = set()

    def visit(doc: str) -> None:
        if doc in seen:
            return
        seen.add(doc)
        for target in after.get(doc, []):
            if target in plans:
                visit(target)
        out.append(doc)

    for doc in sorted(plans):
        visit(doc)
    return out


def _worktree_lines(gs: dict, default: str | None) -> list[str]:
    """Linked worktrees (the first `worktree list` entry is the main one): `removable` = clean and HEAD merged into the default branch, else `unmerged` / `dirty`."""
    out = []
    for wt in gs["worktrees"][1:]:
        merged = default is not None and wt["head"] and git(Path(wt["path"]), "merge-base", "--is-ancestor", wt["head"], default) is not None
        dirty = bool((git(Path(wt["path"]), "status", "--porcelain") or "").strip())
        out.append(f"git worktree {wt['branch'] or '(detached)'} {wt['path']} " + ("dirty" if dirty else "removable" if merged else "unmerged"))
    return out


def derive(g: Graph, gs: dict, rows: list[dict], plan: str | None = None, capped: bool = True) -> tuple[dict[str, list[str]], dict[str, int]]:
    """Every group's lines in order and the count each cap hid (module docstring, `show`). `plan` = a doc id: only that doc's items, no git / report group."""
    s = lambda n: short(g, n)  # noqa: E731

    def keep(nid: str) -> bool:
        if plan is None:
            return True
        node = g.nodes.get(nid, {})
        at = node.get("at") if node.get("type") == "request" else None
        return any(x == plan or (x or "").startswith(plan + "#") for x in (nid, at))

    groups: dict[str, list[str]] = {name: [] for name in GROUPS}
    hidden = {name: 0 for name in GROUPS}
    sections = [(nid, n) for nid, n in g.nodes.items() if n["type"] == "section" and _live(g, n["doc"]) and keep(nid)]
    by_state = lambda kw: [(nid, (n["state"].partition(" ")[2]).strip()) for nid, n in sections if (n.get("state") or "").partition(" ")[0] == kw]  # noqa: E731
    in_review = {nid: r for nid, r in gs["nodes"].items() if r["state"] == "review"}

    anomalies = [*gs["anomalies"], *state_anomalies(g, gs), *ledger_anomalies(g, rows), *[f for f in g.findings if f.endswith(UNKNOWN_REQUEST)]]
    groups["anomaly"] = [f"! {a}" for a in dict.fromkeys(anomalies) if plan is None or a.startswith(plan + "#") or a.startswith(plan + ":")]

    reported = {r.get("id") for r in rows if r.get("t") == "report"}
    running: dict[str, dict] = {}
    for r in rows:
        if r.get("t") == "dispatch" and r.get("id") not in reported:
            running[r.get("id")] = r  # one line per task id; a re-dispatch of the id replaces the row
    busy: set[str] = set()
    for r in running.values():
        item = (lookup(g, r["nodes"][0]) or r["nodes"][0]) if r.get("nodes") else None
        if item:
            busy.add(item)
        if keep(item) if item else plan is None:
            groups["running"].append(f"running {s(item) if item else '-'} {r.get('role') or 'implementer'} {r.get('id')} {_clip(r.get('task') or '')}" + (f" {r['model']}" if r.get("model") else ""))

    held = dict(by_state("held"))
    for nid, r in in_review.items():
        where = f"{r['sha'][:7]} {','.join(r['branches']) or '(no local branch)'}"
        if nid not in held and keep(nid):
            groups["review"].append(f"review {s(nid)} {where}")
    for nid, blocker in held.items():
        r = in_review.get(nid)
        groups["held"].append(f"held {s(nid)} {_clip(blocker)}" + (f" ({r['sha'][:7]} on {','.join(r['branches']) or '(no local branch)'})" if r else ""))
    for nid, n in g.nodes.items():
        if n["type"] == "request" and n["state"] == "open" and nid not in in_review and keep(nid):
            groups["request"].append(f"request {nid} open" + (f" @{s(n['at'])}" if n.get("at") else "") + f" {json.dumps(_clip(n.get('text') or ''), ensure_ascii=False)}")
    groups["ask"] = [f"ask {s(nid)} {_clip(q)}" for nid, q in by_state("ask")]
    groups["manager"] = [f"manager {s(nid)} {_clip(a)}" for nid, a in by_state("manager")]
    for nid, n in g.nodes.items():
        if n["type"] in ("doc", "section") and _live(g, n.get("doc", nid)) and keep(nid):
            groups["away"] += [f"away {s(nid)} {a['date']} {_clip(a['text'])}" for a in n.get("away") or []]

    plans = {d for d, n in g.nodes.items() if n["type"] == "doc" and n.get("kind") == PLAN_KIND and n.get("status") in (None, "live")}
    queued = {d: [(nid, n) for nid, n in sections if n["doc"] == d and n.get("state") == "queued" and nid not in busy and nid not in gs["nodes"]] for d in plans}
    for d in _plan_order(g, plans):
        take = queued[d][:NEXT_PER_PLAN] if capped else queued[d]
        hidden["next"] += len(queued[d]) - len(take)
        groups["next"] += [f"next {s(nid)} {_clip(n['title'])}" for nid, n in take]

    if plan is None:
        reports = sorted((d for d, n in g.nodes.items() if n["type"] == "doc" and n.get("kind") == REPORT_KIND and _live(g, d)
                          and (_report_state(g, d) or "").partition(" ")[0] not in CLOSED_STATES + SECTION_GROUPS),
                         key=lambda d: -int(m.group(1)) if (m := re.search(r"R(\d+)\.md$", d)) else 0)
        groups["report"] = [f"report {s(d)}" + (f" [{st}]" if (st := _report_state(g, d)) else "") + f" {_clip(g.nodes[d].get('one_line') or g.nodes[d].get('title') or '')}" for d in reports]
        groups["git"] = [*(f"git in-progress {m}" for m in gs["in_progress"]), *_worktree_lines(gs, gs["default"]),
                         *(f"git unpushed {u['branch']} ahead {u['ahead']}" for u in gs["unpushed"])]

    if capped:
        for name, cap in CAPS.items():
            total = len(groups[name])
            if total > cap:
                hidden[name] += total - cap
                groups[name] = groups[name][:cap]
    return groups, hidden


def _flat(names: list[str], groups: dict[str, list[str]], hidden: dict[str, int]) -> list[str]:
    return [line for n in names for line in [*groups[n], *([f"(+{hidden[n]}: docs_state.py show --filter {n})"] if hidden[n] else [])]]


def view(g: Graph, gs: dict, rows: list[dict], filters: tuple[str, ...] = (), max_chars: int = DEFAULT_MAX_CHARS, plan: str | None = None) -> tuple[dict[str, list[str]], dict[str, int]]:
    """`derive`, then the groups in `filters` (all when empty; named groups are uncapped) cut from the tail, last group first, until the output fits `max_chars` (0 = no bound).
    A cut line is counted into its group's `(+N: ...)` line, never dropped silently."""
    groups, hidden = derive(g, gs, rows, plan, capped=not filters)
    names = [n for n in GROUPS if not filters or n in filters]
    groups = {n: groups[n] for n in names}
    hidden = {n: hidden[n] for n in names}
    while max_chars and sum(len(line) + 1 for line in _flat(names, groups, hidden)) > max_chars:
        victim = next((n for n in reversed(names) if groups[n]), None)
        if victim is None:
            break
        groups[victim].pop()
        hidden[victim] += 1
    return groups, hidden


def show(g: Graph, gs: dict, rows: list[dict], filters: tuple[str, ...] = (), max_chars: int = DEFAULT_MAX_CHARS, plan: str | None = None) -> list[str]:
    """The output lines of `docs_state.py show` (module docstring)."""
    groups, hidden = view(g, gs, rows, filters, max_chars, plan)
    return _flat(list(groups), groups, hidden) or ["no open state"]


def clean_reasons(gs: dict, rows: list[dict], messages: list[str] | None) -> list[str]:
    """Why the project is not at a clean point (compaction precondition): a git operation unfinished in the code root, a manager message with no ledger `msg` row. [] = clean."""
    reasons = []
    if gs["in_progress"]:
        reasons.append(f"git operation in progress in the code root: {', '.join(gs['in_progress'])}")
    recorded = {r.get("key") for r in rows if r.get("t") == "msg"}
    missing = [k for k in messages or [] if k not in recorded]
    if missing:
        reasons.append(f"unrecorded manager messages: {', '.join(missing)} (record with docs_state.py rec)")
    return reasons


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("rec", help="MUTATES: record the turn's requests / State lines / commits: JSON on stdin (module description)")
    sub.add_parser("adopt", help="MUTATES: write the `adopt` row: the project enforces request recording from now on")
    sh = sub.add_parser("show", help="read-only: the project state derived from graph, git and ledger (module description)")
    sh.add_argument("--filter", action="append", choices=GROUPS, default=[], metavar="GROUP", help=f"only this group, uncapped; repeatable; one of {', '.join(GROUPS)}")
    sh.add_argument("--plan", metavar="DOC", help="only the items of this doc")
    sh.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS, help="output bound, tail cut into `(+N: ...)` lines; 0 = none")
    sh.add_argument("--json", action="store_true", help="{groups, hidden} instead of lines")
    sh.add_argument("--clean", action="store_true", help="print `clean` and exit 0, or the reasons and exit 1 (compaction precondition)")
    sh.add_argument("--messages", nargs="*", metavar="KEY", help="with --clean: the session's manager message keys (<session8>.<record8>; `project-state.mjs pending <transcript>` lists the unrecorded ones) to check against the ledger")
    args = parser.parse_args()
    try:
        if args.command == "show":
            g, gs, rows = load_state(code_root(ROOT, None))
            if args.clean:
                bad = [k for k in args.messages or [] if not MSG_KEY.fullmatch(k)]
                if bad:
                    raise RecError(f"--messages {bad}: keys must be <session id first 8>.<record id first 8 hex>")
                reasons = clean_reasons(gs, rows, args.messages)
                print("\n".join(reasons) if reasons else "clean" + ("" if args.messages is not None else " (manager messages not checked: pass --messages KEY...)"))
                return 1 if reasons else 0
            plan = None
            if args.plan:
                plan = lookup(g, args.plan)
                if plan is None or g.nodes[plan]["type"] != "doc":
                    raise RecError(f"--plan {args.plan!r}: not a doc of the graph")
            if args.json:
                groups, hidden = view(g, gs, rows, tuple(args.filter), args.max_chars, plan)
                print(json.dumps({"groups": groups, "hidden": hidden}, ensure_ascii=False, indent=1))
            else:
                print("\n".join(show(g, gs, rows, tuple(args.filter), args.max_chars, plan)))
            return 0
        if args.command == "adopt":
            print(adopt())
            return 0
        try:
            payload = json.load(sys.stdin)
        except ValueError as e:
            raise RecError(f"stdin is not JSON: {e}")
        print("\n".join(record(payload)))
        return 0
    except RecError as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
