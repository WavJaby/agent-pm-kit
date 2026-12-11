# SPDX-License-Identifier: MIT
"""0.1.22: the opt-in instant is the ledger's `optin` row, not the `.project-docs` marker's mtime (a rewritten marker moved the Stop gate's start).

pending: the marker docs/.agent/.project-docs exists and the ledger holds no `optin` row.
ts = the first ledger row's ts (the earliest evidence of the opt-in); no row with a ts: the apply time.
apply: under the ledger lock, pending re-checked, the row appended (a torn last line gets a newline first); verify (the ledger ends with it); any failure -> the ledger restored, raise. A rerun is a no-op.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

VERSION = "0.1.22"
SCOPE = "project"
SUMMARY = "The opt-in instant moves from the `.project-docs` mtime into a ledger `optin` row (`docs_state.py init` writes it); rewriting the marker moves nothing."
WHILE_PENDING = "the Stop gate checks no manager message and `ledger_anomalies` judges no dispatch in this project until it runs (no opt-in instant)."

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"))
from _project import LEDGER, OPT_IN, ledger_lock, opted_in_at, read_ledger  # noqa: E402


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")  # docs_state._now_iso's shape


def _instant(rows):
    return next((r["ts"] for r in rows if isinstance(r.get("ts"), str)), _now())


def pending(root):
    docs = Path(root) / "docs"
    return (docs / OPT_IN).is_file() and opted_in_at(read_ledger(docs / LEDGER)) is None


def plan(root):
    docs = Path(root) / "docs"
    if not pending(root):
        return []
    return [f"docs/{LEDGER}: `optin` row, ts {_instant(read_ledger(docs / LEDGER))}"]


def apply(root):
    docs = Path(root) / "docs"
    if not pending(root):
        return
    ledger = docs / LEDGER
    with ledger_lock(docs):
        if not pending(root):  # re-checked under the lock: a concurrent `init` may have written the row
            return
        before = ledger.read_bytes() if ledger.is_file() else None
        row = {"t": "optin", "ts": _instant(read_ledger(ledger)), "session": None}
        try:
            with open(ledger, "ab") as f:
                f.write((b"\n" if before and not before.endswith(b"\n") else b"") + json.dumps(row).encode("utf-8") + b"\n")
            if read_ledger(ledger)[-1:] != [row]:
                raise RuntimeError("verify: the ledger does not end with the optin row")
        except BaseException:
            if before is None:
                ledger.unlink(missing_ok=True)
            else:
                ledger.write_bytes(before)
            raise
