#!/usr/bin/env python
"""Writes this machine's Claude usage records as tar.gz on stdout.

For quota calibration on another machine. No conversation content is written.
Run it on the remote without copying it there: the script is read from stdin and needs only the stdlib.
  ssh HOST 'python3 -' < export_usage.py | tar -xzf - -C ~/.agent-pm-kit/quota-remote/HOST
  ssh HOST 'python3 - --since DATE' < export_usage.py | tar -xzf - -C ~/.agent-pm-kit/quota-remote/HOST

Why: the quota (used5/used7) is account-wide, but spend is computed from local transcripts only; a second machine on the same account inflates %/$ unless its usage is imported.
Assumes the remote runs on the local default account: no session-acct or history rows travel, so its spend lands on that account; a remote on another account is misattributed.
Fits and quota_report read every <state>/quota-remote/<host>/ (create the dir first); the report flags an import older than the newest sample by > quota_report.STALE_IMPORT_S: re-export before a report.
Per assistant message it keeps: timestamp, model, message id, requestId and the usage block. Prompts, outputs, tool calls, paths and titles are dropped.
Project and session names become 16-hex SHA-256 prefixes; a subagents/ layer keeps its name, so the loader still marks those as children.
Tree: <project-hash>/<session-hash>.jsonl in transcript line shape, so the quota loader reads it like projects/.
--since DATE skips files last modified before DATE (ISO date or datetime, local time). A file without usage records is not written.
Stdout carries only the archive; a progress line goes to stderr. Nothing is written to disk.

Reads: ${CLAUDE_CONFIG_DIR:-~/.claude}/projects/**/*.jsonl
Default: read-only
"""
import argparse, datetime, hashlib, io, json, os, subprocess, sys, tarfile, tempfile, time


def h(s):
    """Name hiding: 16 hex of SHA-256, the same in every export."""
    return hashlib.sha256(s.encode()).hexdigest()[:16]


def usage_lines(path):
    """Kept records of one transcript as compact JSON lines; a line without a complete assistant usage record is dropped."""
    kept = []
    with open(path, encoding="utf-8", errors="ignore") as fh:
        for line in fh:
            if '"usage"' not in line:
                continue
            try:
                d = json.loads(line)
            except Exception:
                continue
            m = d.get("message") if isinstance(d, dict) else None
            if not isinstance(m, dict) or not m.get("usage") or not m.get("model") or not d.get("timestamp"):
                continue
            kept.append(json.dumps({"type": d.get("type", "assistant"), "timestamp": d["timestamp"], "requestId": d.get("requestId"),
                                    "message": {"id": m.get("id"), "model": m["model"], "usage": m["usage"]}}, separators=(",", ":")))
    return kept


def export(root, out, cut):
    """Writes the tar.gz of every kept transcript to out (a binary stream) -> (files, records)."""
    tar = tarfile.open(fileobj=out, mode="w|gz")
    now, made, files, records = int(time.time()), set(), 0, 0
    for dirpath, _, names in os.walk(root):
        for n in names:
            if not n.endswith(".jsonl"):
                continue
            src = os.path.join(dirpath, n)
            if os.path.getmtime(src) < cut:
                continue
            parts = os.path.relpath(src, root).split(os.sep)
            dst = [h(p) if p != "subagents" else p for p in parts[:-1]] + [h(os.path.splitext(parts[-1])[0]) + ".jsonl"]
            kept = usage_lines(src)
            if not kept:
                continue
            for i in range(1, len(dst)):
                sub = "/".join(dst[:i])
                if sub not in made:
                    made.add(sub)
                    info = tarfile.TarInfo(sub)
                    info.type, info.mode, info.mtime = tarfile.DIRTYPE, 0o755, now
                    tar.addfile(info)
            # text-mode newlines, as a text-mode write gives them on each platform (LF on the Unix hosts this runs on)
            data = ("\n".join(kept) + "\n").replace("\n", os.linesep).encode("utf-8")
            info = tarfile.TarInfo("/".join(dst))
            info.size, info.mode, info.mtime = len(data), 0o644, now
            tar.addfile(info, io.BytesIO(data))
            files += 1
            records += len(kept)
    tar.close()
    return files, records


def selftest():
    """Temp HOME, this file run from stdin as the ssh form does; expected names and lines are written out here, not derived by the tool."""
    fails = []

    def verdict(name, ok):
        print(f"{'PASS' if ok else 'FAIL'} {name}")
        if not ok:
            fails.append(name)

    def hx(s):
        return hashlib.sha256(s.encode()).hexdigest()[:16]

    def write(p, lines, mtime=None):
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        if mtime is not None:
            os.utime(p, (mtime, mtime))

    user = '{"type":"user","timestamp":"2026-11-01T10:00:00Z","message":{"role":"user","content":"secret prompt"}}'
    # input carries content and cwd; the kept shape drops both
    kept1_in = '{"type":"assistant","timestamp":"2026-11-01T10:00:05Z","requestId":"req-1","cwd":"/work/secret-project","message":{"id":"msg-1","model":"model-a","usage":{"input_tokens":10,"output_tokens":5},"content":[{"type":"text","text":"reply"}]}}'
    kept1 = '{"type":"assistant","timestamp":"2026-11-01T10:00:05Z","requestId":"req-1","message":{"id":"msg-1","model":"model-a","usage":{"input_tokens":10,"output_tokens":5}}}'
    kept2 = '{"type":"assistant","timestamp":"2026-11-01T10:00:07Z","requestId":null,"message":{"id":"msg-4","model":"model-b","usage":{"output_tokens":3}}}'
    kept_sub = '{"type":"assistant","timestamp":"2026-11-01T11:00:00Z","requestId":"req-9","message":{"id":"msg-9","model":"model-a","usage":{"input_tokens":7}}}'
    kept_old = '{"type":"assistant","timestamp":"2019-01-01T00:00:00Z","requestId":"req-0","message":{"id":"msg-0","model":"model-a","usage":{"input_tokens":1}}}'
    drop = [
        user,
        '{"type":"assistant","timestamp":"2026-11-01T10:00:06Z","message":{"id":"msg-2","usage":{"input_tokens":1}}}',  # no model
        '{"usage": broken',  # not JSON
        '{"type":"assistant","message":{"id":"msg-3","model":"model-a","usage":{"input_tokens":2}}}',  # no timestamp
        '["usage", 1]',  # JSON, not an object
    ]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
        d = os.path.realpath(d)
        proj = os.path.join(d, ".claude", "projects")
        write(os.path.join(proj, "-proj-a", "s1.jsonl"), drop[:1] + [kept1_in] + drop[1:] + [kept2])
        write(os.path.join(proj, "-proj-a", "old.jsonl"), [kept_old], mtime=1577836800)  # 2020-01-01
        write(os.path.join(proj, "-proj-a", "subagents", "sub1.jsonl"), [kept_sub])
        write(os.path.join(proj, "-proj-b", "s2.jsonl"), [user])
        write(os.path.join(proj, "-proj-b", "notes.txt"), [kept1_in])  # not a transcript
        a, b, s1, old, sub1 = "-proj-a", "-proj-b", "s1", "old", "sub1"
        everything = {
            f"{hx(a)}/{hx(s1)}.jsonl": [kept1, kept2],
            f"{hx(a)}/{hx(old)}.jsonl": [kept_old],
            f"{hx(a)}/subagents/{hx(sub1)}.jsonl": [kept_sub],
        }
        recent = {k: v for k, v in everything.items() if "/" + hx(old) not in k}
        env = dict(os.environ, HOME=d, USERPROFILE=d)
        env.pop("CLAUDE_CONFIG_DIR", None)

        def run(*args, home=None):
            e = dict(env, HOME=home or d, USERPROFILE=home or d)
            with open(__file__, "rb") as src:
                return subprocess.run([sys.executable, "-", *args], stdin=src, env=e, capture_output=True, timeout=120)

        def members(data):
            got = {}
            with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as t:
                for m in t.getmembers():
                    if m.isfile():
                        got[m.name] = t.extractfile(m).read().decode("utf-8").splitlines()
            return got

        r = run()
        verdict("all files: names hashed, lines in transcript shape", r.returncode == 0 and members(r.stdout) == everything)
        verdict("progress line on stderr: 3 files, 4 records", b"export_usage: 3 session files, 4 usage records" in r.stderr)
        r = run("--since", "2024-01-01")
        verdict("--since skips files last modified before the date", r.returncode == 0 and members(r.stdout) == recent)
        r = run("--since", "not-a-date")
        verdict("bad --since: exit 2, no archive", r.returncode == 2 and r.stdout == b"")
        r = run(home=os.path.join(d, "empty"))
        verdict("no projects dir: exit 1, no archive", r.returncode == 1 and r.stdout == b"")
    return 1 if fails else 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog="export_usage.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--since", default="", metavar="DATE", help="skip files last modified before DATE (ISO date or datetime, local time; default: all)")
    ap.add_argument("--selftest", action="store_true", help="synthetic checks (temp HOME, this file run from stdin as the ssh form does)")
    a = ap.parse_args(argv)
    if a.selftest:
        return selftest()
    try:
        cut = datetime.datetime.fromisoformat(a.since).timestamp() if a.since else 0
    except ValueError:
        print(f"export_usage: bad --since {a.since!r}", file=sys.stderr)
        return 2
    base = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    root = os.path.join(base, "projects")
    if not os.path.isdir(root):
        print(f"export_usage: no {root}", file=sys.stderr)
        return 1
    files, records = export(root, sys.stdout.buffer, cut)
    sys.stderr.write(f"export_usage: {files} session files, {records} usage records\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
