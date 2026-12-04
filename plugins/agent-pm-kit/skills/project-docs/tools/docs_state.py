#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*"]
# ///
# Deps = docs_graph.py's (it builds the graph through docs_links, whose citation states parse cited symbols through the same `_lang` backends).
"""Record manager requests, item state and commit hashes into the docs ledger.

The ledger (docs/.agent/data/ledger.jsonl, append-only JSONL) is the only home of state that no document carries: manager requests, the commit that implemented an item, the
adoption mark. Rows: `adopt` {t, ts}; `msg` {t, key, session, ts, reqs: [req ids] | null}; `req` {t, id: "req:<n>", ts, session, msg, text, at?, src?};
`commit` {t, node, sha, ts, session}; hooks/dispatch-log.mjs adds `dispatch` and `report`. Node ids in rows are graph ids (`.agent/plan/x.md#S1`); the input accepts any form `docs_graph.py around` accepts.

adopt: writes the `adopt` row (once; a second call changes nothing). From it on the project enforces request recording; `rec` refuses before it.

rec: ONE call per turn, before the reply text, JSON on stdin, every key optional:
  {"msgs":    {"<session8>.m<n>": null | [{"text": "<request, one line>", "at": "<node>", "record": "<decision line>", "src": {<locator of the original message>}}]},
   "state":   {"<doc>#<section id>": "<State value> | null"},
   "commits": {"<doc>#<section id>" | "req:<n>": "<sha or unique prefix>"}}
  msgs: null = a plain acknowledgement, recorded as such; a list = one `req` row per request (id = max in the ledger + 1). `at` alone: open request attached to that node.
    `at` + `record`: appends `- <date> [user] <record> (req:<n>)` as the last line of that section, which closes the request in the same call (a doc citing `req:<n>` is what closes it).
    A key recorded before is refused (checked under the lock).
  state: replaces or inserts the `State:` line right under the heading (STATE_VALUES grammar); null deletes it.
  commits: the sha resolves in the code root and is stored full; the latest row per node wins. `commit_pairs(rows)` -> {node: sha} feeds `docs_graph.git_state`.
All input is validated first: any error -> exit 2, nothing written. Then, under an OS lock on data/.ledger.lock (released when the process dies, so never stale): ids are allocated, all ledger rows
are appended in one write, then each changed doc is replaced via temp file + os.replace. Ledger first on purpose: a crash in between leaves an open request, never a citation of an unknown id.
Output, one line per change: `+ req:<n> <key> "<text>" -> <at> closed | open @<at> | open`, `= <key> null`, `~ <node> State: <old> -> <new>`, `- <node> State: <old>`, `> <node> <sha7> landed | review <branches> | gone`,
then `open requests: N` and a `!` line per anomaly of the touched nodes.

Reads: docs/.agent/data/ledger.jsonl, docs/ (the graph), git of the code root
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

from _project import LEDGER, MSG_KEY, PRIVATE, REQ_ID, STATE_LINE, code_root, git, read_ledger, state_problem
from docs_graph import Graph, _sections, build, close_by_landing, git_state, lookup, short, state_anomalies, state_line_no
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
REQUEST_KEYS = ("text", "at", "record", "src")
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
    """An implementer (dispatch row `role`) whose `report` row exists but whose item (first dispatch node) has no `commit` row: the hand-back hash was never recorded.

    Other roles hand back no commit. A dispatch without nodes names no item and is judged elsewhere (brief without `Nodes:`).
    """
    committed = {lookup(g, node) or node for node in commit_pairs(rows)}
    reported = {r.get("id") for r in rows if r.get("t") == "report"}
    out = []
    for r in rows:
        if r.get("t") == "dispatch" and r.get("role") == "implementer" and r.get("id") in reported and r.get("nodes"):
            item = lookup(g, r["nodes"][0]) or r["nodes"][0]
            if item not in committed:
                out.append(f"{item}: implementer report {r['id']} has no recorded commit")
    return list(dict.fromkeys(out))


def _now_iso(now: datetime) -> str:
    return now.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")  # the shape JS `toISOString()` writes


def _validate(payload: object, g: Graph, code: Path) -> dict:
    """Input -> plan {msgs: {key: None | [{text, at, record, src}]}, state: {node: value | None}, commits: {node: full sha}}, nodes canonical; every problem listed, then RecError."""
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
            errors.append(f"msgs {key!r}: key must be <session id first 8>.m<n>")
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
            text, at, record, src = (req.get(k) for k in REQUEST_KEYS)
            if not isinstance(text, str) or not text.strip() or "\n" in text:
                errors.append(f"{where}: `text` must be one non-empty line")
            if record is not None and (not isinstance(record, str) or not record.strip() or "\n" in record or not at):
                errors.append(f"{where}: `record` must be one non-empty line and needs `at`")
            if src is not None and not isinstance(src, dict):
                errors.append(f"{where}: `src` must be an object")
            node = None
            if at is not None:
                node = lookup(g, at) if isinstance(at, str) else None
                if node is None or g.nodes[node]["type"] not in ("doc", "section"):
                    errors.append(f"{where}: `at` {at!r} is not a doc or section of the graph")
                elif record is not None and g.nodes[node]["type"] != "section":
                    errors.append(f"{where}: `record` needs `at` to be an id'd section, got {short(g, node)}")
            planned.append({"text": text, "at": node, "record": record, "src": src})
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
                                 **{k: req[k] for k in ("at", "src") if req[k] is not None}})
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
    after = read_ledger(ledger)
    g2 = build(states=False)
    gs = git_state(code, commit_pairs(after))
    close_by_landing(g2, gs)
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("rec", help="record the turn's requests / State lines / commits: JSON on stdin (module description)")
    sub.add_parser("adopt", help="write the `adopt` row: the project enforces request recording from now on")
    args = parser.parse_args()
    try:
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
