#!/usr/bin/env python
"""Appends one Codex quota reading to the usage log as a codex row.

quota_sample's codex sampler, cadence 300 s.

Default: one active read of account/rateLimits/read through `codex app-server` (stdio JSON-RPC, the Codex sign-in, no model call). Row t = read_t = now.
A failed read (cannot start, timeout, not signed in, error reply, no codex 5h/7d window): no row, one stderr line, exit 1; quota_sample retries at its cadence. No passive fallback.
--backfill: one row per change of reading in every plain rollout, at that reading's time (t = read_t). It needs --log: a backfill never targets the default log.
Row fields: t, platform, acct, read_t, then the quota_lib QUOTAS fields (used5, reset5, used7, reset). A window the reading lacks, or whose reset is at or before now, is None (an old window).
Live rows also: banked = sorted expiry times (epoch s) of the available full resets (rateLimitResetCredits, resetType codexRateLimits: weekly + 5 h), banked_at = read_t; absent when the reply has no readable credit list, [] = none.

Reads: codex app-server over stdio (network: the Codex backend, through the sign-in in $CODEX_HOME/auth.json; the call makes no model call); $CODEX_HOME/{sessions/**,archived_sessions}/rollout-*.jsonl (--backfill only)
Writes: with --write, appends rows to the usage log (default <state>/usage-log.jsonl)
Default: dry-run
"""
import argparse, collections, json, os, queue, subprocess, sys, threading, time
from datetime import datetime, timezone
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths
import quota_lib as q
import quota_parse_codex as qc

EXCHANGE_S = 20  # whole app-server exchange, spawn to reply; waybar-quota measured ~0.7 s; quota_sample's timeout_s (30) sits above it
CREATE_NO_WINDOW = 0x08000000  # quota_sample's child flag, passed on: the app-server opens no console window
ID_INIT, ID_READ = 1, 2  # JSON-RPC request ids of the handshake and of the read


class ReadError(Exception):
    """A failed live read; str() is the one stderr line of the run."""


def codex_argv():
    """-> [codex CLI, "app-server"]; the CLI from _paths.tool (stored path, else PATH). PATHEXT order picks codex.EXE over an npm .cmd shim in the same dir."""
    path = _paths.tool("codex")
    if path is None:
        raise ReadError("codex not found on PATH")
    return [path, "app-server"]


def codex_row(t, read_t, windows, now, banked=None):
    """-> usage-log row. windows: {quota: (used_percent, resets_at)}; a window the reading lacks, or whose reset is at or before now, is None (an old window). banked None = not read: no bank fields."""
    row = {"t": int(t), "platform": "codex", "acct": q.CODEX_ACCT, "read_t": int(read_t)}
    for quota, (used_key, reset_key) in q.QUOTAS.items():
        used, reset = windows.get(quota, (None, None))
        if reset is None or reset <= now:
            used, reset = None, None
        row[used_key], row[reset_key] = used, reset
    if banked is not None:
        row["banked"], row["banked_at"] = banked, int(read_t)
    return row


def banked_of(result, now):
    """account/rateLimits/read result -> sorted expiries (epoch s) of available, unexpired codexRateLimits (full: weekly + 5 h) credits; None when the reply has no readable list.
    credits null with availableCount 0 is a read of none -> []."""
    rc = result.get("rateLimitResetCredits") if isinstance(result, dict) else None
    if not isinstance(rc, dict):
        return None
    credits = rc.get("credits")
    if credits is None:
        return [] if rc.get("availableCount") == 0 else None
    if not isinstance(credits, list):
        return None
    return sorted(int(c["expiresAt"]) for c in credits if isinstance(c, dict) and c.get("status") == "available" and c.get("resetType") == "codexRateLimits"
                  and isinstance(c.get("expiresAt"), (int, float)) and c["expiresAt"] > now)


def backfill_rows(root):
    """-> one row per change of reading over all plain rollouts under root, in time order.
    File order is not time order: concurrent sessions interleave, so readings are merged, sorted, then collapsed."""
    readings = sorted((r for path in qc.rollout_paths(root) for r in qc.parse_rollout(path)[1]), key=lambda r: r[0])
    rows, last = [], None
    for t, windows in readings:
        if windows != last:
            rows.append(codex_row(t, t, windows, t))
            last = windows
    return rows


def _utc(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat(timespec="seconds")


def codex_snapshot(result):
    """account/rateLimits/read result -> the codex limit's RateLimitSnapshot: rateLimitsByLimitId['codex'], else rateLimits when its limitId is codex (single-bucket view); None otherwise.
    Other limit ids are another meter, as quota_parse_codex.reading_of drops them."""
    if not isinstance(result, dict):
        return None
    by_id = result.get("rateLimitsByLimitId")
    snap = by_id.get(qc.CODEX_LIMIT_ID) if isinstance(by_id, dict) else None
    single = result.get("rateLimits")
    if snap is None and isinstance(single, dict) and single.get("limitId") == qc.CODEX_LIMIT_ID:
        snap = single
    return snap if isinstance(snap, dict) else None


def windows_of(snap):
    """RateLimitSnapshot -> {quota: (usedPercent, resetsAt)} by windowDurationMins (quota_parse_codex.WINDOW_QUOTA: 300 -> 5h, 10080 -> 7d); slot names ignored.
    Fields renamed to the rollout shape, then qc.reading_windows maps them: one duration map. Other durations are not recorded."""
    shape = {}
    for slot in ("primary", "secondary"):
        w = snap.get(slot)
        if isinstance(w, dict):
            shape[slot] = {"window_minutes": w.get("windowDurationMins"), "used_percent": w.get("usedPercent"), "resets_at": w.get("resetsAt")}
    return qc.reading_windows(shape)


def _pump_out(stream, lines):
    """Thread: stdout lines -> queue; None marks EOF."""
    for line in iter(stream.readline, ""):
        lines.put(line)
    lines.put(None)


def _pump_err(stream, tail):
    """Thread: stderr lines -> deque of the last few; they only feed the EOF message. Drained, so the child never blocks on a full pipe."""
    for line in iter(stream.readline, ""):
        if line.strip():
            tail.append(line.strip())


def _send(proc, msg):
    try:
        proc.stdin.write(json.dumps(msg, separators=(",", ":")) + "\n")
        proc.stdin.flush()
    except OSError as e:
        raise ReadError(f"app-server closed its input: {e}") from None


def _reply(lines, tail, rid, deadline, bound):
    """-> result of the reply to request rid. Notifications and replies to other ids are skipped; ReadError on timeout, EOF or an error reply."""
    late = ReadError(f"timeout: no reply to request {rid} within {bound:g} s")
    while True:
        left = deadline - time.monotonic()
        if left <= 0:
            raise late
        try:
            line = lines.get(timeout=left)
        except queue.Empty:
            raise late from None
        if line is None:
            raise ReadError("app-server exited before replying" + (f": {tail[-1]}" if tail else ""))
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if not isinstance(msg, dict) or "method" in msg or msg.get("id") != rid:
            continue
        if "error" in msg:
            err = msg["error"]
            raise ReadError(f"error reply to request {rid}: {err.get('message', err) if isinstance(err, dict) else err}")
        return msg.get("result")


def exchange(argv, root, bound):
    """-> result of account/rateLimits/read from the app-server argv: stdio JSON-RPC, initialize (id 1), initialized, read (id 2); the child gets CODEX_HOME = root.
    The whole exchange is bounded by `bound` s; the child is killed afterwards, always. Raises ReadError."""
    deadline = time.monotonic() + bound
    try:
        proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                                env=dict(os.environ, CODEX_HOME=root), creationflags=CREATE_NO_WINDOW if os.name == "nt" else 0)
    except OSError as e:
        raise ReadError(f"cannot start {argv[0]}: {e}") from None
    lines, tail = queue.Queue(), collections.deque(maxlen=5)
    threading.Thread(target=_pump_out, args=(proc.stdout, lines), daemon=True).start()
    threading.Thread(target=_pump_err, args=(proc.stderr, tail), daemon=True).start()
    try:
        _send(proc, {"id": ID_INIT, "method": "initialize", "params": {"clientInfo": {"name": "quota-sample", "version": "1"}}})
        _reply(lines, tail, ID_INIT, deadline, bound)
        _send(proc, {"method": "initialized"})
        _send(proc, {"id": ID_READ, "method": "account/rateLimits/read", "params": {}})  # credit details kept: banked_of reads their expiries
        return _reply(lines, tail, ID_READ, deadline, bound)
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait()


def active_row(root):
    """-> usage-log row of one live read: t = read_t = now, taken after the reply. ReadError: failed read, or no codex 5h/7d window in the reply."""
    result = exchange(codex_argv(), root, EXCHANGE_S)
    now = time.time()
    snap = codex_snapshot(result)
    if snap is None:
        raise ReadError("reply has no codex limit (rateLimitsByLimitId.codex, or rateLimits with limitId codex)")
    windows = windows_of(snap)
    if not windows:
        raise ReadError("codex limit has no 5h or 7d window")
    return codex_row(now, now, windows, now, banked_of(result, now))


def run(a):
    """-> exit code. Dry run unless a.write. A failed live read writes no row and prints one stderr line."""
    log = a.log or q.LOG
    if a.backfill:
        rows = backfill_rows(a.root)
        if not rows:
            print(f"no codex readings under {a.root}", file=sys.stderr)
            return 1
        print(f"{len(rows)} rows, {_utc(rows[0]['t'])} .. {_utc(rows[-1]['t'])}; first: {json.dumps(rows[0], separators=(',', ':'))}")
    else:
        try:
            rows = [active_row(a.root)]
        except ReadError as e:
            print(f"codex read failed: {e}", file=sys.stderr)
            return 1
        print(json.dumps(rows[0], separators=(",", ":")))
    if a.write:
        q.append_rows(log, rows)
        print(f"appended {len(rows)} row(s) to {log}")
    else:
        print("dry-run: nothing written (add --write)")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--backfill", action="store_true", help="one row per change of reading in every plain rollout (needs --log); default: one live read")
    ap.add_argument("--write", action="store_true", help="append the row(s) to the usage log (default: print them and write nothing)")
    ap.add_argument("--log", help="usage log to append to (default: <state>/usage-log.jsonl); required with --backfill")
    ap.add_argument("--root", default=q.CODEX_HOME, help="Codex home: CODEX_HOME of the app-server (the live read's sign-in) and the rollouts of --backfill (default: $CODEX_HOME, else ~/.codex)")
    a = ap.parse_args()
    if a.backfill and not a.log:
        ap.error("--backfill needs --log PATH (a backfill never writes the default log)")
    sys.exit(run(a))


if __name__ == "__main__":
    main()
