# SPDX-License-Identifier: MIT
"""0.1.33: retires `(req:<n>)` doc-citation closure; only ledger rows (or an archived `at` doc) close a manager request.

candidates: a request still open under the current derivation (`docs_state.load_state`: close/fold/split rows, archived `at` doc, landed commit held by running dispatches)
  that was closed before 0.1.33 by a parenthesized `(req:<n>)` in prose or inline code of any doc (live or archived; fenced blocks excluded). First citing doc in sorted corpus order names the outcome.
pending: a candidate exists. plan: one `close` line per candidate.
apply: candidates computed before the lock (a `load_state` call can take seconds); under the ledger lock a candidate closed since is skipped, one `close` row per rest, session null, reason `migrated: cited as (req:<n>) in <doc>`; verify (the ledger ends with them); any failure -> the ledger restored, raise. A rerun finds no candidate and writes nothing.
Docs are never rewritten.
"""
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

VERSION = "0.1.33"
SCOPE = "project"
SUMMARY = "Retires `(req:<n>)` doc-citation closure: appends a ledger `close` row for each request still closed only by a `(req:<n>)` line in a live or archived doc, naming the citing doc."
WHILE_PENDING = "docs_state.py show lists requests closed only by a `(req:<n>)` doc line as open until the migration appends their `close` rows."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
sys.path.insert(0, str(TOOLS))
from _project import LEDGER, PRIVATE, corpus_docs, is_archived, ledger_lock, now_iso, prose, read_ledger  # noqa: E402

_REQ_RECORD = re.compile(r"\(req:(\d+)\)")  # historical pre-0.1.33 record form (removed from _project)


def _now():
    return now_iso(datetime.now(timezone.utc))


def _is_archived_at(at: str) -> bool:
    doc = at.split("#", 1)[0].removeprefix("docs/")
    return is_archived(doc) or is_archived(f"{PRIVATE}/{doc}")


def _recorded_cites(docs: Path, open_ids: set[str]) -> dict[str, str]:
    """req id -> first citing doc in sorted docs-relative order for ids in open_ids, across live and archived docs (matching pre-0.1.33 docs_graph)."""
    recorded: dict[str, str] = {}
    pairs = sorted(((p.relative_to(docs).as_posix(), p) for p in corpus_docs(docs)), key=lambda x: x[0])
    for rel, p in pairs:
        text = p.read_text(encoding="utf-8", errors="ignore").replace("\r\n", "\n")
        for line in prose(text, spans=False).split("\n"):
            for n in _REQ_RECORD.findall(line):
                rid = f"req:{n}"
                if rid in open_ids:
                    recorded.setdefault(rid, rel)
    return recorded


def _open_requests(root: Path) -> set[str]:
    """Request ids open under the full derivation (docs_state.load_state: close/fold/split rows, archived `at`, and `close_by_landing` with running-dispatch hold)."""
    code = (
        f"import json, sys; sys.path.insert(0, {str(TOOLS)!r}); "
        "from _project import code_root; from docs_links import ROOT; from docs_state import load_state; "
        "g, _, _ = load_state(code_root(ROOT, None)); "
        "print(json.dumps([n['id'] for n in g.nodes.values() if n.get('type') == 'request' and n.get('state') == 'open']))"
    )
    run = subprocess.run([sys.executable, "-c", code], cwd=root, capture_output=True, text=True, encoding="utf-8")
    if run.returncode != 0:
        raise RuntimeError(f"docs_state.load_state: exit {run.returncode}: {run.stderr.strip()[-400:]}")
    return set(json.loads(run.stdout))


def _candidates(root: Path, probe: bool = False) -> dict[str, str]:
    """req id -> citing doc, for each request open now that a doc cites as `(req:<n>)`. Close rows are judged in-process; commit rows (landed?) and archived `at` targets spawn `load_state` only when needed.
    probe: enough to know whether one exists: candidates needing no graph check answer it immediately."""
    docs = root / "docs"
    if not (docs / LEDGER).is_file():
        return {}
    rows = read_ledger(docs / LEDGER)
    reqs = {r.get("id") for r in rows if r.get("t") == "req" and r.get("id")}
    closed = {r.get("node") for r in rows if r.get("t") == "close"}
    open_ids = reqs - closed
    if not open_ids:
        return {}
    cands = _recorded_cites(docs, open_ids)
    if not cands:
        return {}
    committed = {r.get("node") for r in rows if r.get("t") == "commit"}
    maybe_archived = {r["id"] for r in rows if r.get("t") == "req" and r.get("id") and isinstance(r.get("at"), str) and _is_archived_at(r["at"])}
    needs_graph = committed | maybe_archived
    sure = {rid: doc for rid, doc in cands.items() if rid not in needs_graph}
    if len(sure) == len(cands) or (probe and sure):
        return sure
    open_now = _open_requests(root)
    return {rid: doc for rid, doc in cands.items() if rid in open_now}


def pending(root):
    return bool(_candidates(Path(root), probe=True))


def plan(root):
    return [f"docs/{LEDGER}: close {rid} -- migrated: cited as ({rid}) in {doc}" for rid, doc in _candidates(Path(root)).items()]


def apply(root):
    docs = Path(root) / "docs"
    cands = _candidates(Path(root))
    if not cands:
        return
    ledger = docs / LEDGER
    with ledger_lock(docs):
        closed = {r.get("node") for r in read_ledger(ledger) if r.get("t") == "close"}  # re-read under the lock: a close since the scan wins
        ts = _now()
        rows = [{"t": "close", "node": rid, "reason": f"migrated: cited as ({rid}) in {doc}", "ts": ts, "session": None}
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
