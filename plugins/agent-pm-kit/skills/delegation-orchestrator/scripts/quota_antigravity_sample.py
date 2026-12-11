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
import argparse, datetime as dt, json, os, subprocess, sys, tempfile, time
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


def agy_argv(agy, log_dir):
    """-> the child argv: agy + AGY_ARGS + --log-file. A list, handed to Popen without a shell."""
    return [*agy, *AGY_ARGS, "--log-file", os.path.join(log_dir, "agy-cli.log")]


def run_agy(agy=None, log_dir=LOG_DIR):
    """-> (rc, stdout) of one agy /usage; rc None on timeout. agy: argv prefix (tests pass a fake); default _paths.agy_path(). cwd = home; stdin empty; no retry."""
    if agy is None:
        path = _paths.agy_path()
        if path is None:
            raise SampleError("agy not found (tools.json, PATH, installer directory)")
        agy = [path]
    os.makedirs(log_dir, exist_ok=True)
    try:
        rc, out, _err = _paths.run_no_pipes(agy_argv(agy, log_dir), AGY_TIMEOUT_S, cwd=_paths.HOME, env={**os.environ, **AGY_ENV})
    except OSError as e:
        raise SampleError(f"agy not runnable ({type(e).__name__})") from None
    return rc, out


def run(a, agy=None, log_dir=LOG_DIR, out=print, err=lambda s: print(s, file=sys.stderr)):
    """One sample -> exit code."""
    try:
        rows = parse_reading(*run_agy(agy, log_dir), time.time())
    except SampleError as e:
        err(f"error: {e}")
        return 1
    for row in rows:
        out(json.dumps(row, separators=(",", ":")))
    if a.write:
        log = a.log or q.LOG
        q.append_rows(log, rows)
        out(f"appended {len(rows)} row(s) to {log}")
    else:
        out("dry-run: nothing written (add --write)")
    return 0


# Live shape, agy 1.5.16, 2026-12-02 (descriptions cut): the buckets and their order as agy printed them.
FIXTURE = {"conversation_id": "", "status": "SUCCESS", "num_turns": 0,
           "command": {"name": "usage", "data": {"groups": [
               {"name": "Gemini Models", "buckets": [
                   {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.986, "reset_time": "2026-12-08T16:42:13Z"},
                   {"id": "gemini-5h", "window": "5h", "remaining_fraction": 0.976, "reset_time": "2026-12-01T21:42:13Z"}]},
               {"name": "Claude and GPT models", "buckets": [
                   {"id": "3p-weekly", "window": "weekly", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z"},
                   {"id": "3p-5h", "window": "5h", "remaining_fraction": 1, "reset_time": "1970-01-01T00:00:00Z"}]}]}}}
E_WEEK = 1796748133  # 2026-12-08T16:42:13Z = 1767225600 (2026-01-01T00:00Z) + 341 d x 86400 + 60133 s
E_5H = 1796161333  # 2026-12-01T21:42:13Z = 1767225600 + 334 d x 86400 + 78133 s
FAKE_AGY = '''import json, sys
mode, record, doc = sys.argv[1], sys.argv[2], sys.argv[3]
open(record, "w", encoding="utf-8").write(json.dumps(sys.argv[4:]))
if mode == "exit": sys.exit(3)
sys.stdout.write(doc)
'''


def selftest():
    """Parser on the live shape (hand-derived rows); fake agy for each failure mode (nothing written, exit 1) and the argv it receives. Temp files only. -> 0 PASS, 1 FAIL."""
    fails = []

    def verdict(name, ok):
        print(f"{'PASS' if ok else 'FAIL'} {name}")
        if not ok:
            fails.append(name)

    T = 1800000000
    want = [{"t": T, "platform": "antigravity", "group": "Gemini Models", "window": "weekly", "used_pct": 1.4, "reset_t": E_WEEK},
            {"t": T, "platform": "antigravity", "group": "Gemini Models", "window": "5h", "used_pct": 2.4, "reset_t": E_5H},
            {"t": T, "platform": "antigravity", "group": "Claude and GPT models", "window": "weekly", "used_pct": 0.0, "reset_t": None},
            {"t": T, "platform": "antigravity", "group": "Claude and GPT models", "window": "5h", "used_pct": 0.0, "reset_t": None}]
    verdict("live shape -> 4 hand-derived rows (1970 reset -> None)", parse_reading(0, json.dumps(FIXTURE), T) == want)
    loaded = None
    with tempfile.TemporaryDirectory() as d:
        log = os.path.join(d, "log.jsonl")
        q.append_rows(log, want)
        loaded = q.load_meters("antigravity", log=log)
    verdict("rows load as quota_lib meters: one row per group, 5h + 7d", sorted((r["acct"], r["used5"], r["used7"]) for r in loaded) == [("Claude and GPT models", 0.0, 0.0), ("Gemini Models", 2.4, 1.4)])

    def bad(mutate):
        doc = json.loads(json.dumps(FIXTURE))
        mutate(doc)
        try:
            usage_rows(doc, T)
        except SampleError:
            return True
        return False

    buckets = lambda doc: doc["command"]["data"]["groups"][0]["buckets"]
    verdict("status ERROR -> refused", bad(lambda doc: doc.update(status="ERROR")))
    verdict("no command (text-only reply) -> refused", bad(lambda doc: doc.pop("command")))
    verdict("unknown window -> refused", bad(lambda doc: buckets(doc)[0].update(window="daily")))
    verdict("remaining_fraction 1.2 -> refused", bad(lambda doc: buckets(doc)[0].update(remaining_fraction=1.2)))
    verdict("remaining_fraction renamed -> refused", bad(lambda doc: buckets(doc)[0].pop("remaining_fraction")))
    verdict("duplicate (group, window) -> refused", bad(lambda doc: buckets(doc).append(dict(buckets(doc)[0]))))
    verdict("no buckets -> refused", bad(lambda doc: doc["command"]["data"].update(groups=[])))

    with tempfile.TemporaryDirectory() as d:
        fake, record, log = os.path.join(d, "fake_agy.py"), os.path.join(d, "argv.json"), os.path.join(d, "usage-log.jsonl")
        with open(fake, "w", encoding="utf-8") as f:
            f.write(FAKE_AGY)

        def go(mode, doc, write=True):
            open(log, "w").close()
            msgs, errs = [], []
            a = argparse.Namespace(write=write, log=log)
            rc = run(a, agy=[sys.executable, "-I", fake, mode, record, doc], log_dir=os.path.join(d, "agylog"), out=msgs.append, err=errs.append)
            return rc, os.path.getsize(log), msgs, errs

        rc, size, msgs, _ = go("ok", json.dumps(FIXTURE))
        written = [json.loads(line) for line in open(log, encoding="utf-8")]
        verdict("fake agy ok: exit 0, 4 rows appended", rc == 0 and len(written) == 4 and {r["platform"] for r in written} == {"antigravity"})
        argv = json.load(open(record, encoding="utf-8"))
        verdict("argv reaches agy unconverted: '/usage' as given, no shell", argv[:len(AGY_ARGS)] == AGY_ARGS and argv[1] == "/usage")
        rc, size, _, _ = go("ok", json.dumps(FIXTURE), write=False)
        verdict("dry-run: exit 0, nothing written", rc == 0 and size == 0)
        for name, mode, doc in (("non-zero exit", "exit", "{}"), ("status != SUCCESS", "ok", json.dumps(dict(FIXTURE, status="ERROR"))),
                                ("shape change", "ok", json.dumps({"status": "SUCCESS", "response": "Gemini Models\tWeekly Limit Remaining\t98%"})),
                                ("not JSON", "ok", "Usage: ...")):
            rc, size, _, errs = go(mode, doc)
            verdict(f"fake agy {name}: exit 1, nothing written, one error line", rc == 1 and size == 0 and len(errs) == 1)
        try:
            run_agy([os.path.join(d, "no-such-agy.exe")], os.path.join(d, "agylog"))
            verdict("missing binary -> SampleError", False)
        except SampleError:
            verdict("missing binary -> SampleError", True)
    print("selftest:", "FAIL " + ", ".join(fails) if fails else "PASS")
    return 1 if fails else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--write", action="store_true", help="append the rows to the usage log (default: print them, write nothing)")
    ap.add_argument("--log", help="usage log to append to (default: <state>/usage-log.jsonl)")
    ap.add_argument("--selftest", action="store_true", help="synthetic checks with a fake agy (temp files only; never runs agy)")
    a = ap.parse_args()
    if a.selftest:
        sys.exit(selftest())
    sys.exit(run(a))


if __name__ == "__main__":
    main()
