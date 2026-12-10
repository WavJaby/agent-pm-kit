# SPDX-License-Identifier: MIT
"""0.1.25: a decision on a request is the message's decision, not a request: `req` rows with `at: req:<m>` + `record` move to their message (`records: {req:<m>: record}`), and their request folds into m.

candidates: a `req` row whose `at` names a request and whose `record` is set, with no `close` row `into` yet (49 at the 0.1.25 plan).
pending: a candidate exists. Ledger read only: no graph run, no transcript.
plan: read-only, one line per candidate (`req:<k> -> req:<m>`), one per candidate duplicate pair among open requests (lexical >= docs_state.SIMILAR_SHOW, or a text naming an earlier open req:<n>), + one count line. No request or message text printed.
apply: under the ledger lock, per candidate one `msg` row {key, session null, ts = the request's ts, reqs [m], records {m: record}} and one `close` row {node k, into m, session null, reason `migrated: decision on m`}; verify the ledger ends with them; any failure -> the ledger restored, raise.
Open duplicate pairs are not folded here: the PM judges each pair and folds it with `docs_state.py rec` `fold`.
"""
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

VERSION = "0.1.25"
SCOPE = "project"
SUMMARY = "A decision on a request moves to its message, and the request folds into the one it decided: each such request closes with a `fold` row (the decision is kept)."
WHILE_PENDING = "Until it runs, the requests closed by a decision (`at` a request + `record`) read open in docs_state.py show."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
sys.path.insert(0, str(TOOLS))
from _project import LEDGER, REQ_ID, ledger_lock, read_ledger  # noqa: E402
import docs_state  # noqa: E402  lexical_pairs, SIMILAR_SHOW, _now_iso: the one request scorer and clock


def _ledger(root) -> Path:
    return Path(root) / "docs" / LEDGER


def _candidates(rows: list[dict]) -> list[dict]:
    """The `req` rows whose decision is still on the request: `at` a request, `record` set, not folded yet."""
    folded = {r.get("node") for r in rows if r.get("t") == "close" and r.get("into")}
    return [r for r in rows if r.get("t") == "req" and isinstance(r.get("at"), str) and REQ_ID.fullmatch(r["at"])
            and isinstance(r.get("record"), str) and r.get("id") not in folded]


def pending(root):
    ledger = _ledger(root)
    return ledger.is_file() and bool(_candidates(read_ledger(ledger)))


def _pairs(rows: list[dict], todo: list[dict]) -> list[str]:
    """Candidate duplicate pairs among open requests: lexical score, or a text naming an earlier open request."""
    gone = {r.get("node") for r in rows if r.get("t") == "close"} | {r["id"] for r in todo}
    reqs = [r for r in rows if r.get("t") == "req" and isinstance(r.get("id"), str)]
    open_ids = {r["id"] for r in reqs if r["id"] not in gone}
    texts = {r["id"]: r["text"] for r in reqs if isinstance(r.get("text"), str)}
    found: dict[tuple[str, str], str] = {}
    for a, b, score in docs_state.lexical_pairs(texts):
        if a in open_ids and b in open_ids:
            found[(a, b)] = f"lexical {score}"
    for rid, text in texts.items():
        if rid not in open_ids:
            continue
        for n in re.findall(r"req:(\d+)", text):
            named = f"req:{n}"
            if named in open_ids and named != rid and int(n) < int(rid.partition(":")[2]):
                found.setdefault(tuple(sorted((named, rid))), f"names {named}")
    return [f"docs/{LEDGER}: candidate pair {a} ~ {b} ({why})" for (a, b), why in sorted(found.items())]


def plan(root):
    ledger = _ledger(root)
    if not ledger.is_file():
        return []
    rows = read_ledger(ledger)
    todo = _candidates(rows)
    if not todo:
        return []
    folds = [f"docs/{LEDGER}: fold {r['id']} -> {r['at']}" for r in todo]
    return [*folds, *_pairs(rows, todo), f"docs/{LEDGER}: {len(todo)} decision(s) moved to their message, {len(folds)} request(s) folded"]


def apply(root):
    ledger = _ledger(root)
    if not ledger.is_file():
        return
    with ledger_lock(Path(root) / "docs"):
        todo = _candidates(read_ledger(ledger))  # re-read under the lock: a fold since the plan wins
        if not todo:
            return
        ts = docs_state._now_iso(datetime.now(timezone.utc))
        new: list[dict] = []
        for r in todo:
            m = r["at"]
            if r.get("msg"):
                new.append({"t": "msg", "key": r["msg"], "session": None, "ts": r.get("ts"), "reqs": [m], "records": {m: r["record"]}})
            new.append({"t": "close", "node": r["id"], "into": m, "reason": f"migrated: decision on {m}", "ts": ts, "session": None})
        before = ledger.read_bytes()
        try:
            with open(ledger, "ab") as f:
                f.write((b"\n" if before and not before.endswith(b"\n") else b"") + b"".join(json.dumps(r, ensure_ascii=False).encode("utf-8") + b"\n" for r in new))
            if read_ledger(ledger)[-len(new):] != new:
                raise RuntimeError("verify: the ledger does not end with the fold rows")
        except BaseException:
            ledger.write_bytes(before)
            raise
