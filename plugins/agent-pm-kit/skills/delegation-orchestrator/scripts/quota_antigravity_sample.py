#!/usr/bin/env python
"""Appends Antigravity quota readings to the usage log, one row per bucket.

Rows: platform antigravity, one per quota bucket (group, window).

quota_sample's antigravity sampler, cadence 300 s; runs only when setup recorded the user's yes (setup.json "antigravity": true).
Runs the unmodified official agy CLI: `agy -p /usage --output-format json` (a slash command: no model turn, 0 tokens, ~2 s). Never reads, refreshes or sends agy's sign-in; no Google endpoint is called from here.
argv is a list, never a shell line: an MSYS shell (Git Bash) rewrites `/usage` into a Windows path, and agy then sends it as a prompt = a model turn.
Accepts only exit 0, status SUCCESS and the bucket shape read here (window in quota_lib.WINDOW_QUOTAS, 0 <= remaining_fraction <= 1, unique (group, window)); anything else writes nothing and exits 1.
Row fields: t (sampler clock), platform, group, window ("5h" | "weekly"), used_pct ((1 - remaining_fraction) x 100, 4 decimals), reset_t (epoch s; None = unset (agy's 1970 marker) or absent).

Reads: agy (_paths.agy_path: tools.json "agy", PATH, the installer's directory)
Writes: with --write, appends the rows to the usage log (default <state>/usage-log.jsonl); agy's own log to <state>/cache/antigravity/agy-cli.log, overwritten per run
Default: dry-run
"""
import argparse, datetime as dt, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths
import quota_lib as q

AGY_ARGS = ["-p", "/usage", "--output-format", "json", "--print-timeout", "30s"]  # 30 s = agy's own print bound
AGY_ENV = {"AGY_CLI_DISABLE_AUTO_UPDATE": "true"}  # only "true" works (agy 1.5.16); else each run starts a detached updater (a console window on Windows)
AGY_TIMEOUT_S = 40  # backstop above agy's 30 s print bound; quota_sample's timeout_s (50) sits above it
LOG_DIR = os.path.join(_paths.CACHE, "antigravity")
UNSET_RESET_S = 0  # agy marks an unset reset as 1970-01-01T00:00:00Z


class SampleError(Exception):
    """A reading that must not be written; str() is the one stderr line of the run."""


def reset_epoch(s):
    """RFC 3339 reset -> epoch s; None when absent or at the 1970 unset marker."""
    if not s:
        return None
    ts = dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    return None if ts <= UNSET_RESET_S else int(ts)


def usage_rows(doc, t):
    """/usage JSON -> one row per bucket at sampler time t. SampleError unless status SUCCESS and the shape is as read here."""
    try:
        if doc["status"] != "SUCCESS":
            raise SampleError(f"agy status {doc['status']!r}")
        rows = []
        for g in doc["command"]["data"]["groups"]:
            for b in g["buckets"]:
                rem = float(b["remaining_fraction"])
                if not 0 <= rem <= 1:
                    raise SampleError(f"remaining_fraction {rem} outside 0..1")
                if b["window"] not in q.WINDOW_QUOTAS:
                    raise SampleError(f"window {b['window']!r} not in {sorted(q.WINDOW_QUOTAS)}")
                if not isinstance(g["name"], str) or not g["name"]:
                    raise SampleError("group without a name")
                rows.append({"t": int(t), "platform": "antigravity", "group": g["name"], "window": b["window"],
                             "used_pct": round((1 - rem) * 100, 4), "reset_t": reset_epoch(b.get("reset_time"))})
    except (KeyError, TypeError, ValueError, AttributeError) as e:
        raise SampleError(f"unexpected /usage shape: {e!r}") from None
    keys = [(r["group"], r["window"]) for r in rows]
    if not keys or len(set(keys)) != len(keys):
        raise SampleError(f"{len(keys)} bucket(s): need at least one, with unique (group, window)")
    return rows


def parse_reading(rc, stdout, t):
    """agy's exit code + stdout -> rows. stderr is never shown: it may hold account data. SampleError on failure."""
    if rc is None:
        raise SampleError(f"agy did not finish within {AGY_TIMEOUT_S} s")
    if rc != 0:
        raise SampleError(f"agy exit {rc}")
    try:
        doc = json.loads(stdout)
    except ValueError:
        raise SampleError("agy stdout is not JSON") from None
    if not isinstance(doc, dict):
        raise SampleError("agy stdout is not a JSON object")
    return usage_rows(doc, t)


def run_agy():
    """-> (rc, stdout) of one agy /usage; rc None on timeout. cwd = home; stdin empty; no retry."""
    path = _paths.agy_path()
    if path is None:
        raise SampleError("agy not found (tools.json, PATH, installer directory)")
    os.makedirs(LOG_DIR, exist_ok=True)
    try:
        rc, out, _err = _paths.run_no_pipes([path, *AGY_ARGS, "--log-file", os.path.join(LOG_DIR, "agy-cli.log")], AGY_TIMEOUT_S, cwd=_paths.HOME, env={**os.environ, **AGY_ENV})
    except OSError as e:
        raise SampleError(f"agy not runnable ({type(e).__name__})") from None
    return rc, out


def run(a):
    """One sample -> exit code."""
    try:
        rows = parse_reading(*run_agy(), time.time())
    except SampleError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    for row in rows:
        print(json.dumps(row, separators=(",", ":")))
    if a.write:
        log = a.log or q.LOG
        q.append_rows(log, rows)
        print(f"appended {len(rows)} row(s) to {log}")
    else:
        print("dry-run: nothing written (add --write)")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--write", action="store_true", help="append the rows to the usage log (default: print them, write nothing)")
    ap.add_argument("--log", help="usage log to append to (default: <state>/usage-log.jsonl)")
    a = ap.parse_args()
    sys.exit(run(a))


if __name__ == "__main__":
    main()
