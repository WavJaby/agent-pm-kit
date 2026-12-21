# SPDX-License-Identifier: MIT
"""0.1.22: only `(req:<n>)` closes a manager request; before it, a bare `req:<n>` in a live doc closed it, so those requests read open now.

candidates: a request open under the current rule (docs_graph json, run in the project: it owns the derivation: records, landings, close rows) that a live doc cites bare before the rule
  (any `req:<n>` in prose outside fences, archive docs excluded: the pre-0.1.22 closure). The first citing doc in corpus order names the outcome.
pending: a candidate exists. plan: one `close` line per candidate.
apply: candidates computed before the lock (the graph run takes seconds); under the ledger lock a candidate closed since is skipped, one `close` row per rest, session null, reason `migrated: cited as req:<n> in <doc>`; verify (the ledger ends with them); any failure -> the ledger restored, raise. A rerun finds no candidate and writes nothing.
Docs are never rewritten.
"""
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

VERSION = "0.1.22"
SCOPE = "project"
SUMMARY = "A request cited bare (`req:<n>`) in a doc before the `(req:<n>)` rule closed it; the migration appends a ledger `close` row for each one still open, naming the citing doc."
WHILE_PENDING = "docs_state.py show keeps those requests open (a bare citation only adds a reference edge), so the `request` group lists them as open manager requests."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
sys.path.insert(0, str(TOOLS))
from _project import LEDGER, REQ_ID, corpus_docs, is_archived, ledger_lock, now_iso, prose, read_ledger  # noqa: E402

_REQ_RECORD = re.compile(r"\(req:(\d+)\)")  # historical 0.1.22 record form (retired in 0.1.33, removed from _project)


def _now():
    return now_iso(datetime.now(timezone.utc))


def _doc_cites(docs: Path, open_ids: set[str]) -> tuple[dict[str, str], set[str]]:
    """(bare: req id -> first citing doc in corpus order for ids in open_ids, recorded: req ids closed by `(req:<n>)` in a live doc)."""
    bare: dict[str, str] = {}
    recorded: set[str] = set()
    for p in corpus_docs(docs):
        rel = p.relative_to(docs).as_posix()
        if is_archived(rel):  # history: its citations never closed a request
            continue
        text = p.read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n")
        for line in prose(text, spans=False).split("\n"):
            for n in _REQ_RECORD.findall(line):
                rid = f"req:{n}"
                if rid in open_ids:
                    recorded.add(rid)
            for n in REQ_ID.findall(line):
                rid = f"req:{n}"
                if rid in open_ids:
                    bare.setdefault(rid, rel)
    return bare, recorded


def _open_requests(root: Path) -> set[str]:
    """Request ids open under the current rule, as docs_graph derives them (run in the project: it reads the project's docs and git)."""
    run = subprocess.run([sys.executable, str(TOOLS / "docs_graph.py"), "json"], cwd=root, capture_output=True, text=True, encoding="utf-8")
    if run.returncode != 0:
        raise RuntimeError(f"docs_graph.py json: exit {run.returncode}: {run.stderr.strip()[-400:]}")
    return {n["id"] for n in json.loads(run.stdout)["nodes"] if n.get("type") == "request" and n.get("state") == "open"}


def _candidates(root: Path, probe: bool = False) -> dict[str, str]:
    """req id -> citing doc, for each request open now that a live doc cites bare. Close rows and record citations are judged here; a landed commit closes too and needs git, so the graph runs only when a candidate has a commit row.
    probe: enough to know whether one exists: candidates without a commit row answer it, no graph."""
    docs = root / "docs"
    if not (docs / LEDGER).is_file():
        return {}
    rows = read_ledger(docs / LEDGER)
    reqs = {r.get("id") for r in rows if r.get("t") == "req" and r.get("id")}
    closed = {r.get("node") for r in rows if r.get("t") == "close"}
    open_ids = reqs - closed
    if not open_ids:
        return {}
    bare, recorded = _doc_cites(docs, open_ids)
    cands = {rid: doc for rid, doc in bare.items() if rid not in recorded}
    committed = {r.get("node") for r in rows if r.get("t") == "commit"}
    sure = {rid: doc for rid, doc in cands.items() if rid not in committed}
    if len(sure) == len(cands) or (probe and sure):
        return sure
    open_now = _open_requests(root)
    return {rid: doc for rid, doc in cands.items() if rid in open_now}


def pending(root):
    return bool(_candidates(Path(root), probe=True))


def plan(root):
    return [f"docs/{LEDGER}: close {rid} -- migrated: cited as {rid} in {doc}" for rid, doc in _candidates(Path(root)).items()]


def apply(root):
    docs = Path(root) / "docs"
    cands = _candidates(Path(root))
    if not cands:
        return
    ledger = docs / LEDGER
    with ledger_lock(docs):
        closed = {r.get("node") for r in read_ledger(ledger) if r.get("t") == "close"}  # re-read under the lock: a close since the graph run wins
        ts = _now()
        rows = [{"t": "close", "node": rid, "reason": f"migrated: cited as {rid} in {doc}", "ts": ts, "session": None}
                for rid, doc in cands.items() if rid not in closed]
        if not rows:
            return
        before = ledger.read_bytes() if ledger.is_file() else None
        try:
            with open(ledger, "ab") as f:
                f.write((b"\n" if before and not before.endswith(b"\n") else b"") + b"".join(json.dumps(r).encode("utf-8") + b"\n" for r in rows))
            if read_ledger(ledger)[-len(rows):] != rows:
                raise RuntimeError("verify: the ledger does not end with the close rows")
        except BaseException:
            if before is None:
                ledger.unlink(missing_ok=True)
            else:
                ledger.write_bytes(before)
            raise
