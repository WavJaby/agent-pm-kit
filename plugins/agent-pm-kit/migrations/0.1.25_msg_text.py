# SPDX-License-Identifier: MIT
"""0.1.25: a manager message's text, quotes and option answers are kept in the ledger, so they outlive the transcript (cleanupPeriodDays removes it).

candidates: a `msg` key with no stored part (no row carrying text, quotes, answers, gone or auto), resolved in its session's local transcripts:
  no transcript on this host, or one transcript that does not give exactly one message for the key -> gone: marker row `gone: true`, ts = the key's first msg row's ts (a later row with text wins over it);
  one transcript, the key a manager message (sticky.managerMessages, promptId key) -> its parts, secrets masked (_project.msg_fields), ts = the message's own ts;
  one transcript, the key an automated task notice (sticky.automatedNotices) -> marker row `auto: true`, ts = the notice's ts;
  one transcript, the key a legacy key (before ec221e8: session.<uuid first 8> of a classified user record) -> that record's parts, stored under the legacy key;
  empty parts -> `text: ""` (checked, nothing to keep);
  several transcripts for the session -> skipped and listed, no row.
pending: a candidate whose session does not have several transcripts. Globs only, no transcript read: it runs at session start under a time bound.
plan: read-only, one line per skipped key and per key its transcript does not hold, + one count line. apply: the transcript reads run before the lock (one node run per session); under the ledger lock one row per key still without a stored part; verify the ledger ends with them; any failure -> the ledger restored, raise.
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
import docs_state  # noqa: E402  session_transcripts, _scan: the one transcript lookup and parser

STORED = ("text", "quotes", "answers", "gone", "auto")  # a msg row carrying one of these says the key's text state is decided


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


def _resolve(root) -> dict[str, dict]:
    """key -> {status: found | gone | auto | skipped, row: first msg row, fields (found: row fields incl. ts), masks, why (skipped; gone with a transcript)}. Transcript reads only, nothing written."""
    missing = _missing(read_ledger(_ledger(root)))
    out: dict[str, dict] = {}
    readable: list[str] = []
    for prefix, keys in _by_session(missing).items():
        matches = docs_state.session_transcripts(prefix)
        if not matches:
            out.update({k: {"status": "gone", "row": missing[k]} for k in keys})
        elif len(matches) > 1:
            out.update({k: {"status": "skipped", "row": missing[k], "why": f"{len(matches)} transcripts for session {prefix}"} for k in keys})
        else:
            readable += keys
    messages, notices = docs_state._scan(readable, None) if readable else ({}, {})
    legacy: dict[str, list[dict]] = {}  # session.<uuid first 8> -> the user records with that uuid
    for records in messages.values():
        for m in records:
            if m.get("uuid"):
                legacy.setdefault(f"{m['key'].partition('.')[0]}.{m['uuid'][:8]}", []).append(m)
    for key in readable:
        row = missing[key]
        hits = messages.get(key) or legacy.get(key) or []
        if key in notices and not hits:
            out[key] = {"status": "auto", "row": row, "ts": notices[key][0].get("ts") or row.get("ts")}
            continue
        if len(hits) != 1 or not isinstance(hits[0].get("ts"), str):
            out[key] = {"status": "gone", "row": row, "why": f"{len(hits)} manager messages for the key in its transcript"}
            continue
        fields, masks = msg_fields(hits[0].get("parts") or {})
        out[key] = {"status": "found", "row": row, "fields": {"ts": hits[0]["ts"], **(fields or {"text": ""})}, "masks": masks}
    return out


def pending(root):
    ledger = _ledger(root)
    return ledger.is_file() and any(len(docs_state.session_transcripts(prefix)) < 2 for prefix in _by_session(_missing(read_ledger(ledger))))


def plan(root):
    res = _resolve(root)
    if not res:
        return []
    lines = [f"docs/{LEDGER}: msg {k}: {'skipped' if v['status'] == 'skipped' else 'marked gone'} -- {v['why']}" for k, v in res.items() if v.get("why")]
    count = {s: sum(v["status"] == s for v in res.values()) for s in ("found", "auto", "gone", "skipped")}
    masked = sum(v["masks"] for v in res.values() if v["status"] == "found")
    return [*lines, f"docs/{LEDGER}: {count['found']} message(s) stored ({masked} secret(s) masked), {count['auto']} automated notice(s), "
                    f"{count['gone']} marked gone, {count['skipped']} skipped"]


def _row(key: str, v: dict) -> dict:
    if v["status"] == "gone":
        return {"t": "msg", "key": key, "session": None, "ts": v["row"].get("ts"), "reqs": None, "gone": True}
    if v["status"] == "auto":
        return {"t": "msg", "key": key, "session": None, "ts": v["ts"], "reqs": None, "auto": True}
    return {"t": "msg", "key": key, "session": None, "reqs": None, **v["fields"]}


def apply(root):
    if not pending(root):
        return
    res = _resolve(root)  # transcript reads: before the lock (seconds)
    rows = [_row(k, v) for k, v in res.items() if v["status"] in ("found", "gone", "auto")]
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
