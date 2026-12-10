# SPDX-License-Identifier: MIT
"""0.1.25: a manager message's text, quotes and option answers are kept in the ledger, so they outlive the transcript (cleanupPeriodDays removes it).

candidates: a `msg` key with no stored part (no row carrying text, quotes, answers or gone), by its session's local transcripts (docs_state.session_transcripts):
  none -> gone: marker row `gone: true`, ts = the key's first msg row's ts;
  one, holding the key's message once with a timestamp -> its parts (docs_state._manager_messages = sticky.managerMessages), secrets masked (_project.msg_fields), ts = the message's own ts;
    empty parts -> `text: ""` (checked, nothing to keep);
  one, without that message -> gone (the only transcript holds nothing for the key);
  several -> skipped and listed, never gone; not pending, so the runner's pending-after-apply check holds.
pending: a candidate whose session has 0 or 1 transcript (ledger + directory listing; no node run). plan: read-only, one line per skipped or gone-with-reason key + one count line.
apply: the transcript reads run before the lock (one node run per session); under the ledger lock one row per key still without a stored part; verify the ledger ends with them; any failure -> the ledger restored, raise.
A rerun finds no candidate and writes nothing.
"""
import json
import sys
from pathlib import Path

VERSION = "0.1.25"
SCOPE = "project"
SUMMARY = "Keeps each manager message's text in the ledger before its transcript is cleaned up; a message whose transcript is already gone gets a marker."
WHILE_PENDING = "The text of older manager messages is not kept: once their transcripts are removed (cleanupPeriodDays), it is lost."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
sys.path.insert(0, str(TOOLS))
from _project import LEDGER, MSG_KEY, ledger_lock, msg_fields, read_ledger  # noqa: E402
import docs_state  # noqa: E402  session_transcripts, _manager_messages: the one transcript lookup and parser

STORED = ("text", "quotes", "answers", "gone")  # a msg row carrying one of these says the key's text state is decided


def _ledger(root) -> Path:
    return Path(root) / "docs" / LEDGER


def _missing(rows: list[dict]) -> dict[str, dict]:
    """msg key -> its first msg row, for each well-formed key no row gives a stored part."""
    stored = {r.get("key") for r in rows if r.get("t") == "msg" and any(f in r for f in STORED)}
    first: dict[str, dict] = {}
    for r in rows:
        if r.get("t") == "msg" and isinstance(r.get("key"), str) and MSG_KEY.fullmatch(r["key"]):
            first.setdefault(r["key"], r)
    return {k: r for k, r in first.items() if k not in stored}


def _by_session(missing: dict[str, dict]) -> dict[str, list[str]]:
    by: dict[str, list[str]] = {}
    for key in sorted(missing):
        by.setdefault(key.partition(".")[0], []).append(key)
    return by


def pending(root):
    ledger = _ledger(root)
    return ledger.is_file() and any(len(docs_state.session_transcripts(p)) <= 1 for p in _by_session(_missing(read_ledger(ledger))))


def _resolve(root) -> dict[str, dict]:
    """key -> {status: found | gone | skipped, row: first msg row, fields (found: row fields incl. ts), masks, why}. Transcript reads only, nothing written."""
    missing = _missing(read_ledger(_ledger(root)))
    out: dict[str, dict] = {}
    readable: list[str] = []
    for prefix, keys in _by_session(missing).items():
        matches = docs_state.session_transcripts(prefix)
        if not matches:
            out.update({k: {"status": "gone", "row": missing[k], "why": ""} for k in keys})
        elif len(matches) > 1:
            out.update({k: {"status": "skipped", "row": missing[k], "why": f"{len(matches)} transcripts for session {prefix}"} for k in keys})
        else:
            readable += keys
    hits = docs_state._manager_messages(readable, None) if readable else {}
    for key in readable:
        found = hits.get(key, [])
        if len(found) == 1 and isinstance(found[0].get("ts"), str):
            fields, masks = msg_fields(found[0].get("parts") or {})
            out[key] = {"status": "found", "row": missing[key], "fields": {"ts": found[0]["ts"], **(fields or {"text": ""})}, "masks": masks}
        else:
            out[key] = {"status": "gone", "row": missing[key], "why": "no timestamped manager message for the key in its only transcript"}
    return out


def plan(root):
    res = _resolve(root)
    lines = []
    for key, v in res.items():
        if v["status"] == "skipped":
            lines.append(f"docs/{LEDGER}: msg {key}: skipped -- {v['why']}")
        elif v["status"] == "gone" and v["why"]:
            lines.append(f"docs/{LEDGER}: msg {key}: marked gone -- {v['why']}")
    if not res:
        return []
    found = [v for v in res.values() if v["status"] == "found"]
    gone = sum(v["status"] == "gone" for v in res.values())
    skipped = sum(v["status"] == "skipped" for v in res.values())
    masked = sum(v["masks"] for v in found)
    return [*lines, f"docs/{LEDGER}: {len(found)} message(s) stored ({masked} secret(s) masked), {gone} marked gone, {skipped} skipped"]


def _row(key: str, v: dict) -> dict:
    if v["status"] == "gone":
        return {"t": "msg", "key": key, "session": None, "ts": v["row"].get("ts"), "reqs": None, "gone": True}
    return {"t": "msg", "key": key, "session": None, "reqs": None, **v["fields"]}


def apply(root):
    if not pending(root):
        return
    res = _resolve(root)  # transcript reads: before the lock (seconds)
    rows = [_row(k, v) for k, v in res.items() if v["status"] in ("found", "gone")]
    ledger = _ledger(root)
    with ledger_lock(Path(root) / "docs"):
        todo = _missing(read_ledger(ledger))  # re-read under the lock: a key stored since the reads wins
        rows = [r for r in rows if r["key"] in todo]
        if not rows:
            return
        before = ledger.read_bytes()
        try:
            with open(ledger, "ab") as f:
                f.write((b"\n" if before and not before.endswith(b"\n") else b"") + b"".join(json.dumps(r, ensure_ascii=False).encode("utf-8") + b"\n" for r in rows))
            if read_ledger(ledger)[-len(rows):] != rows:
                raise RuntimeError("verify: the ledger does not end with the msg rows")
        except BaseException:
            ledger.write_bytes(before)
            raise
