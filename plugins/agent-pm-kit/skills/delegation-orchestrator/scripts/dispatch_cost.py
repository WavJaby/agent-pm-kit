#!/usr/bin/env python
"""Per-dispatch token cost by phase, derived from the ledger and transcripts (no phase markers).

One row per ledger `dispatch` row. Phases (each = tokens of every response in the span, all token types, deduped as quota_lib.load_usage does, + its list-price $):
  A  PM lookup: the PM transcript's main-thread responses from the dispatch's anchor to the dispatch tool_use (inclusive).
     Anchor = the PM transcript record of the newest ledger `msg` row (a recorded manager message, key <session 8>.<id 8>: a typed prompt's promptId, an option answer's record uuid, a steer's source_uuid) of the same session at or before the tool_use.
     Limit: one PM turn serving several requests cannot be split; dispatches with the same anchor each carry the whole span (`shared` = how many others share it): sums over A double count, medians do not.
     No msg row before the tool_use (messages recorded before ledger msg rows existed, or not recorded yet) -> A unknown.
  B  brief: chars of the tool_use's brief (delegate_task `task`, Agent `prompt`); tokens = chars / CHARS_PER_TOKEN (estimate, no tokenizer).
  C1 worker turn 1: the worker's first response = the fixed start-up load (system prompt, tools, rules, skill list) + the brief.
  C2 worker start-up: the worker's responses up to and including the one that emits its first write tool (WRITE_TOOLS, or a shell call running `git commit`); `calls` = tool calls before it, `wall_s` = first record to that tool_use.
     No write yet -> C2 unknown.
  D  worker total: every response of the worker transcript and its own sub-agent transcripts; partial while the worker runs (no `report` row): left out of D medians and the C2 share.
Worker transcript: Agent -> <PM session>/subagents/agent-<agentId>.jsonl; delegate_task -> the session whose session-acct thread is the row's thread, else the session whose first prompt is the brief (quota_lib.brief_core).
A worker on another platform (no Claude transcript) has C1 / C2 / D unknown.

Reads: <project>/docs/.agent/.ledger.jsonl (--cwd's project; a worktree reads its main checkout's), <cfg>/projects/**/*.jsonl (via quota_lib.load_usage), <state>/session-acct.jsonl
Default: read-only
"""
import argparse
import bisect
import collections
import json
import os
import re
import statistics
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import quota_lib as q  # noqa: E402

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "project-docs", "tools"))  # sibling skill: the ledger's one reader and path (appended: this dir's modules win)
from _project import LEDGER, project_root, read_ledger  # noqa: E402

DISPATCH_TOOLS = ("Agent", "mcp__t3-code__delegate_task")  # the dispatch-log hook's matcher (hooks/dispatch-log.mjs)
BRIEF_KEY = {"Agent": "prompt", "mcp__t3-code__delegate_task": "task"}
WRITE_TOOLS = frozenset({"Edit", "Write", "MultiEdit", "NotebookEdit"})
SHELL_TOOLS = frozenset({"Bash", "PowerShell"})
COMMIT_RE = re.compile(r"\bgit\b[^\n]*\bcommit\b")
# the brief's state note (`State note: <path>`): bookkeeping a worker writes first by rule (rules/worker.md), not its work -> a write to it does not end C2
STATE_NOTE_RE = re.compile(r"state note\W{0,3}\s*`?([^\s`(),;]*[\\/.][^\s`(),;]+)", re.I)  # a path or file name: holds a separator or an extension dot
# brief chars per token: median 2.82 over 23 workers' turn-1 content (system + tool schemas + CLAUDE.md + brief chars / measured turn-1 prompt tokens), Opus 2.81, Haiku 2.83; no offline tokenizer
CHARS_PER_TOKEN = 2.8
PHASES = ("A", "C1", "C2", "D")
UUID8_RE = re.compile(r'"(?:uuid|promptId)":"([0-9a-f]{8})')


def _records(path, keep):
    """(record, raw line) of each transcript line keep(line) accepts (raw prefilter: a PM transcript of ~70 MB is parsed only where it matters); a missing file -> none."""
    try:
        f = open(path, encoding="utf-8", errors="replace")
    except OSError:
        return
    with f:
        for line in f:
            if keep(line):
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                if isinstance(o, dict):
                    yield o, line


def _blocks(o):
    c = (o.get("message") or {}).get("content")
    return [b for b in c if isinstance(b, dict)] if isinstance(c, list) else []


def _epoch(ts):
    try:
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def pm_scan(path, ids, keys):
    """One pass over a PM transcript -> ({ledger id: (tool_use epoch, tool name, brief)}, {msg key uuid8: epoch}).
    ids = dispatch ids to find (a tool_result naming the id joins its tool_use); keys = id8 of the session's msg rows (typed prompt promptId -> its turn's first record, option answer record uuid, steer source_uuid)."""
    uses, owner, stamps = {}, {}, {}
    want = set(keys)
    names = [f'"name":"{n}"' for n in DISPATCH_TOOLS]

    def keep(line):
        return any(m in want for m in UUID8_RE.findall(line)) or '"source_uuid"' in line or any(n in line for n in names) or any(i in line for i in ids)
    for o, line in _records(path, keep):
        t = _epoch(o.get("timestamp"))
        if o.get("isSidechain") or t is None:
            continue
        for u in (o.get("uuid"), o.get("promptId"), (o.get("attachment") or {}).get("source_uuid")):
            if isinstance(u, str) and u[:8] in want:
                stamps.setdefault(u[:8], t)
        for b in _blocks(o):
            if b.get("type") == "tool_use" and b.get("name") in DISPATCH_TOOLS:
                uses[b.get("id")] = (t, b["name"], str((b.get("input") or {}).get(BRIEF_KEY[b["name"]]) or ""))
            elif b.get("type") == "tool_result" and b.get("tool_use_id") in uses:
                for i in ids:  # the id sits in the result text (delegate_task taskId) or in toolUseResult (Agent agentId)
                    if i in line:
                        owner.setdefault(i, b["tool_use_id"])
    return {i: uses[u] for i, u in owner.items()}, stamps


def norm(p):
    return os.path.normcase(os.path.normpath(p))


def state_notes(brief):
    """Normalised paths the brief names as its state note: absolute, or relative to the worker's checkout (matched as a path suffix, is_note)."""
    return {norm(m.group(1).rstrip(".")) for m in STATE_NOTE_RE.finditer(brief or "")}


def is_note(target, notes):
    """True when a write target is one of the brief's state notes (an absolute one equal, a relative one its trailing path)."""
    p = norm(target)
    return any(p == n or p.endswith(os.sep + n) for n in notes)


def worker_scan(path, skip=frozenset()):
    """-> (first record epoch, first write tool_use epoch or None, tool calls before it) of a worker transcript; a write to a state note in skip (state_notes) is a call, not the first write.
    Every record counts: a native Agent worker's file is all sidechain records, and a session's own sub-agents write files of their own."""
    first, seen = None, set()
    for o, _ in _records(path, lambda line: '"timestamp"' in line):
        t = _epoch(o.get("timestamp"))
        if t is None:
            continue
        first = t if first is None else first
        if o.get("type") != "assistant":
            continue
        for b in _blocks(o):
            if b.get("type") != "tool_use" or b.get("id") in seen:
                continue
            inp = b.get("input") or {}
            target = inp.get("file_path") or inp.get("notebook_path")
            if b.get("name") in WRITE_TOOLS and not (isinstance(target, str) and is_note(target, skip)) or b.get("name") in SHELL_TOOLS and COMMIT_RE.search(str(inp.get("command") or "")):
                return first, t, len(seen)
            seen.add(b.get("id"))
    return first, None, len(seen)


def _sum(rs):
    """Phase of responses rs [(t, tokens tuple, $)] -> {tok, types, usd, n}; None when empty."""
    if not rs:
        return None
    types = tuple(sum(r[1][i] for r in rs) for i in range(len(q.TOKEN_TYPES)))
    return {"tok": sum(types), "types": types, "usd": sum(r[2] for r in rs), "n": len(rs)}


def worker_path(row, sess, threads, pm_sid, brief):
    """Worker transcript of a dispatch row (module docstring), None when none is loaded."""
    if row.get("tool") == "Agent":
        name = f"agent-{row.get('id')}"
        return next((p for p, m in sess.items() if m["child"] and m["parent"] == pm_sid and m["id"] == name), None)
    sid = next((s for s, th in threads.items() if th and th == row.get("thread")), None)
    hit = next((p for p, m in sess.items() if not m["child"] and m["id"] == sid), None) if sid else None
    if hit or not brief:
        return hit
    core = brief.strip()
    return next((p for p, m in sess.items() if not m["child"] and m.get("first") and q.brief_core(q.strip_sender(m["first"]).lstrip()) == core), None)


def measure(rows, recs, sess, threads=None):
    """Ledger rows + quota_lib.load_usage (recs, sess) -> one dict per dispatch row whose PM session has a loaded transcript, oldest first:
    {id, task, role, model, tool, ts, pm, worker, running, shared, A, B_chars, B_tok, C1, C2, calls, wall_s, D, share}; a phase = _sum dict or None (unknown)."""
    threads = q.session_threads() if threads is None else threads
    by_path = collections.defaultdict(list)
    for t, _, p, tok, usd, _ in recs:
        by_path[p].append((t, tok, usd))
    for v in by_path.values():
        v.sort(key=lambda r: r[0])
    since = min((r[0] for r in recs), default=0)
    pm_of = {m["id"]: p for p, m in sess.items() if not m["child"]}
    reported = {r.get("id") for r in rows if r.get("t") == "report"}
    disp = [r for r in rows if r.get("t") == "dispatch" and isinstance(r.get("id"), str) and r.get("session") in pm_of]
    msgs = collections.defaultdict(list)  # session 8 -> uuid8 of its msg rows
    for r in rows:
        if r.get("t") == "msg" and isinstance(r.get("key"), str) and "." in r["key"]:
            s8, _, u8 = r["key"].partition(".")
            msgs[s8].append(u8[:8])
    scans = {}
    for sid in {r["session"] for r in disp}:
        scans[sid] = pm_scan(pm_of[sid], [r["id"] for r in disp if r["session"] == sid], msgs.get(sid[:8], []))

    def span(path, lo, hi):
        rs = by_path.get(path, [])
        times = [r[0] for r in rs]
        return rs[bisect.bisect_left(times, lo):bisect.bisect_right(times, hi)]

    out = []
    for r in disp:
        sid, pm = r["session"], pm_of[r["session"]]
        found, stamps = scans[sid]
        use = found.get(r["id"])
        ts, _, brief = use if use else (_epoch(r.get("ts")), r.get("tool"), "")
        anchor = max((v for v in stamps.values() if v <= ts), default=None) if use else None
        d = {"id": r["id"], "task": r.get("task"), "role": r.get("role"), "model": r.get("model"), "tool": r.get("tool"), "ts": ts, "pm": pm, "anchor": anchor,
             "running": r["id"] not in reported, "B_chars": len(brief) if use else None, "B_tok": round(len(brief) / CHARS_PER_TOKEN) if use else None}
        d["A"] = _sum(span(pm, anchor, ts)) if anchor is not None and anchor >= since else None
        wp = worker_path(r, sess, threads, sid, brief)
        d["worker"] = wp
        d["C1"] = d["C2"] = d["D"] = d["share"] = d["calls"] = d["wall_s"] = None
        if wp:
            mine = by_path.get(wp, [])
            wid = sess[wp]["id"]
            subs = [x for p, m in sess.items() if m["child"] and m["parent"] == wid for x in by_path.get(p, [])]
            d["C1"] = _sum(mine[:1])
            first, write, calls = worker_scan(wp, state_notes(brief))
            if write is not None:
                d["C2"], d["calls"], d["wall_s"] = _sum([x for x in mine if x[0] <= write]), calls, write - first
            d["D"] = _sum(mine + subs)
            if d["C2"] and d["D"] and not d["running"]:
                d["share"] = d["C2"]["tok"] / d["D"]["tok"]
        out.append(d)
    out.sort(key=lambda d: d["ts"] or 0)
    anchors = collections.Counter((d["pm"], d["anchor"]) for d in out if d["A"] is not None)
    for d in out:
        d["shared"] = anchors[(d["pm"], d["anchor"])] - 1 if d["A"] is not None else None
    return out


def measure_ledger(path, recs, sess, threads=None):
    """measure() over the ledger file at path."""
    return measure(read_ledger(Path(path)), recs, sess, threads)


def values(ds, key):
    """Known values of one metric over dispatches ds: phase tokens, B tokens, or the C2 share; D and share only from finished workers."""
    if key in PHASES:
        return [d[key]["tok"] for d in ds if d[key] is not None and not (key == "D" and d["running"])]
    return [d[key] for d in ds if d[key] is not None]


def medians(ds):
    """{metric: (n, median, min, max)} for A, B_tok, C1, C2, D, share; a metric with no value -> (0, None, None, None)."""
    out = {}
    for k in ("A", "B_tok", "C1", "C2", "D", "share"):
        vs = values(ds, k)
        out[k] = (len(vs), statistics.median(vs), min(vs), max(vs)) if vs else (0, None, None, None)
    return out


def by_day(ds):
    """[(local date ISO, dispatches of that day)] oldest first: the trend of the per-dispatch medians."""
    days = collections.defaultdict(list)
    for d in ds:
        if d["ts"] is not None:
            days[datetime.fromtimestamp(d["ts"]).date().isoformat()].append(d)
    return sorted(days.items())


def ledger_of(cwd):
    """The ledger path of cwd's project (a worktree reads its main checkout's); None without a project."""
    root = project_root(Path(cwd))
    return root / "docs" / LEDGER if root is not None else None


def ktok(v):
    return "-" if v is None else f"{v / 1e3:,.0f}K" if v < 1e6 else f"{v / 1e6:.2f}M"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cwd", default=os.getcwd(), help="a directory of the project whose ledger is read (default: current dir)")
    ap.add_argument("--days", type=float, default=7, help="transcripts and dispatches of the last N days (default 7)")
    ap.add_argument("--json", action="store_true", help="print the rows as JSON")
    a = ap.parse_args()
    led = ledger_of(a.cwd)
    if led is None:
        sys.exit(f"no project above {a.cwd}")
    since = datetime.now().timestamp() - a.days * 86400
    recs, sess = q.load_usage(since)
    ds = [d for d in measure_ledger(led, recs, sess) if d["ts"] is None or d["ts"] >= since]
    if a.json:
        print(json.dumps(ds, indent=1, default=str))
        return
    print(f"ledger {led}: {len(ds)} dispatches since {datetime.fromtimestamp(since):%Y-%m-%d %H:%M}")
    for d in ds:
        tok = lambda k: ktok(d[k]["tok"]) if d[k] else "-"
        sh = f" (shared+{d['shared']})" if d["shared"] else ""
        st = " running" if d["running"] else ""
        print(f"{datetime.fromtimestamp(d['ts']):%m-%d %H:%M} {d['task'] or '?'} {d['role'] or '?'}: A {tok('A')}{sh} B {d['B_chars'] if d['B_chars'] is not None else '-'} ch ~{d['B_tok'] if d['B_tok'] is not None else '-'} tok"
              f" C1 {tok('C1')} C2 {tok('C2')} ({d['calls'] if d['calls'] is not None else '-'} calls) D {tok('D')}{st} share {'-' if d['share'] is None else format(d['share'], '.0%')}")
    for k, (n, med, lo, hi) in medians(ds).items():
        fmt = (lambda v: f"{v:.0%}") if k == "share" else (lambda v: str(round(v))) if k == "B_tok" else ktok
        print(f"median {k}: n {n}" + (f" {fmt(med)} ({fmt(lo)}-{fmt(hi)})" if n else ""))


if __name__ == "__main__":
    main()
