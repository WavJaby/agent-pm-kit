#!/usr/bin/env python
"""Per-dispatch worker cost by part and stage, derived from the ledger and transcripts.

Parts of a dispatch row (token sums of every response, all token types, deduped as quota_lib.load_usage does, + list-price $):
  A   PM lookup: the PM transcript's main-thread responses from the dispatch's anchor to the dispatch tool_use (inclusive).
      Anchor = the PM transcript record of the newest ledger `msg` row (a recorded manager message, key <session 8>.<id 8>) of the same session at or before the tool_use.
      Limit: one PM turn serving several requests cannot be split; dispatches with the same anchor each carry the whole span (`shared`): sums over A double count, medians do not.
      No msg row before the tool_use -> A unknown.
  B   brief: chars of the tool_use's brief; tokens = chars / CHARS_PER_TOKEN (estimate, no tokenizer).
  C1  worker turn 1: the worker's first response = the fixed start-up load + the brief.
  I   worker intake = stage I of analyze(): the responses before the first work write (its own response is E). No work write: every response is I. calls / wall_s (first record to the write) are I's.
  D   worker total: every response of the worker transcript and its own sub-agent transcripts; partial while the worker runs (no `report` row): left out of D medians and the I share.
Worker transcript: Agent -> <PM session>/subagents/agent-<agentId>.jsonl; delegate_task -> the session whose session-acct thread is the row's thread, else the session whose first prompt is the brief (quota_lib.brief_core).
A worker on another platform (no Claude transcript) has C1 / I / D unknown.

Stages of one worker run (analyze), per response in order; a work write = Edit / Write / MultiEdit / NotebookEdit / apply_patch outside the run's cwd/.tmp/ and not the brief's state note, or a shell `git commit`:
  I  before the first work write
  E  the first work write's response, then every response holding a write
  G  shell call containing the brief's `Gate:` line, after the first work write, plus the responses right after it that only wait or read the gate's output under .tmp/ (the gate ritual)
  W  no write, after the last G (no G: after the last work write)
  T  no write, before that point, a shell call matching cost.test_re
  E  the rest after the first work write
Anomalies: no Gate: line (implementer / tester); no gate call (after a write); gate responses > cost.gate_responses_n; whole Read > cost.read_chars_n; tool output > cost.output_max_k K tokens; a command key run >= cost.repeat_n times with mean length >= cost.repeat_min_n;
  a file + range Read again in a later response with no write to it between, >= cost.reread_n times; a whole Read of a file the brief's `Nodes:` line names a `#` id in (the intake gave its span).
Top results: the cost.top_n largest tool results; est re-read = chars / CHARS_PER_TOKEN x later responses. Notes: `Now: <phrase>` lines of the responses (never a stage input).

Reads: <project>/docs/.agent/.ledger.jsonl (--cwd's project; a worktree reads its main checkout's), <cfg>/projects/**/*.jsonl (via quota_lib.load_usage), <state>/session-acct.jsonl, --transcript FILE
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
import _config  # noqa: E402
import quota_lib as q  # noqa: E402
import quota_parse as qp  # noqa: E402

sys.path.append(os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "..", "project-docs", "tools"))  # sibling skill: the ledger's one reader and path (appended: this dir's modules win)
from _project import brief_nodes, ledger_path, project_root, read_ledger  # noqa: E402

SKILL = "delegation-orchestrator"
DISPATCH_TOOLS = ("Agent", "mcp__t3-code__delegate_task")  # the dispatch-log hook's matcher (lib/dispatch-log.ts)
BRIEF_KEY = {"Agent": "prompt", "mcp__t3-code__delegate_task": "task"}
WRITE_TOOLS = frozenset({"Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"})  # apply_patch: Codex
SHELL_TOOLS = frozenset({"Bash", "PowerShell"})
WAIT_TOOLS = frozenset({"t3_background_wait", "Monitor", "TaskOutput", "TaskStop", "ToolSearch"})  # short names (MCP prefix dropped)
READ_ONLY = frozenset({"cat", "ls", "grep", "sed", "tail", "head", "wc", "date", "rg", "find", "for", "while", "foreach", "Get-Content", "Get-ChildItem", "Select-String", "git status"})
COMMIT_RE = re.compile(r"\bgit\b[^\n]*\bcommit\b")
SCRATCH_RE = re.compile(r"\.tmp[\\/]")  # a path under a run's .tmp/ (the gate's logs and verdicts)
# the brief's state note (`State note: <path>`): bookkeeping a worker writes first by rule (rules/worker/worker.md), not its work
STATE_NOTE_RE = re.compile(r"state note[\s:*=]*(?:`([^`\n]*[\\/.][^`\n]+)`|([^\s`(),;]*[\\/.][^\s`(),;]+))", re.I)  # a path or file name: holds a separator or an extension dot; backticked may hold spaces (a home dir)
GATE_RE = re.compile(r"^Gate: (?!<)(.+?)[ \t\r]*$", re.M)  # the one gate command (brief line); a placeholder `<...>` is none
NOW_RE = re.compile(r"^Now: (.+?)\s*$", re.M)
# brief chars per token: median 2.82 over 23 workers' turn-1 content (system + tool schemas + CLAUDE.md + brief chars / measured turn-1 prompt tokens), Opus 2.81, Haiku 2.83; no offline tokenizer
CHARS_PER_TOKEN = 2.8
PARTS = ("A", "C1", "I", "D")  # dispatch-row parts with token sums (quota_report reads them)
STAGES = ("I", "E", "T", "G", "W")
COST_KEYS = ("gate_responses_n", "read_chars_n", "repeat_n", "reread_n", "repeat_min_n", "output_max_k", "top_n", "test_re")  # config cost.<key>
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


def _short(name):
    return (name or "").rsplit("__", 1)[-1]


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
    """Normalised paths the brief names as its state note: absolute, or relative to the worker's checkout (matched as a path suffix, path_in)."""
    return {norm((m.group(1) or m.group(2)).rstrip(".")) for m in STATE_NOTE_RE.finditer(brief or "")}


def path_in(target, paths):
    """True when target is one of the normalised paths (an absolute one equal, a relative one its trailing path)."""
    p = norm(target)
    return any(p == n or p.endswith(os.sep + n) for n in paths)


def _scratch(target, cwd):
    """A write under the run's cwd/.tmp/ (rules: scratch files); a path outside cwd is not scratch."""
    p = target
    if cwd and os.path.isabs(p):
        try:
            p = os.path.relpath(p, cwd)
        except ValueError:  # another drive
            return False
    return os.path.normpath(p).split(os.sep)[0] == ".tmp"


def _chars(content):
    if isinstance(content, list):
        return sum(len(x.get("text") or "") for x in content if isinstance(x, dict))
    return len(content) if isinstance(content, str) else 0


def _responses(path):
    """One Claude transcript -> (first record epoch, [response], {tool_use id: result chars}).
    A response = the records sharing (message id, requestId), as quota_parse dedupes: usage from its first record, content blocks from all of them.
    A tool_use block logged in several records (same tool_use id) counts once, in the response of its first record."""
    first, rs, by_key, chars, seen = None, [], {}, {}, set()
    for o, _ in _records(path, lambda line: True):
        t = _epoch(o.get("timestamp"))
        if first is None and t is not None:
            first = t
        for b in _blocks(o):
            if b.get("type") == "tool_result" and isinstance(b.get("tool_use_id"), str):
                chars[b["tool_use_id"]] = _chars(b.get("content"))
        msg = o.get("message") if isinstance(o.get("message"), dict) else {}
        if o.get("type") != "assistant" or t is None:
            continue
        key = (msg.get("id"), o.get("requestId"))
        if key not in by_key:
            u, fam = msg.get("usage"), qp.family(msg.get("model"))
            if not u or not fam:
                continue
            by_key[key] = {"ts": t, "cwd": o.get("cwd"), "model": msg.get("model"), "tok": qp._tokens(u), "usd": qp.cost(fam, u), "tools": [], "text": []}
            rs.append(by_key[key])
        for b in _blocks(o):
            if b.get("type") == "tool_use":
                uid = b.get("id")
                if uid is not None:
                    if uid in seen:
                        continue
                    seen.add(uid)
                by_key[key]["tools"].append((b.get("id"), b.get("name") or "", b.get("input") or {}))
            elif b.get("type") == "text":
                by_key[key]["text"].append(b.get("text") or "")
    return first, rs, chars


def _work_write(r, notes):
    for _, name, inp in r["tools"]:
        if _short(name) in WRITE_TOOLS:
            target = inp.get("file_path") or inp.get("notebook_path")
            if isinstance(target, str) and (_scratch(target, r["cwd"]) or path_in(target, notes)):
                continue
            return True
        if name in SHELL_TOOLS and COMMIT_RE.search(str(inp.get("command") or "")):
            return True
    return False


def _shell(r):
    return [str(inp.get("command") or "") for _, name, inp in r["tools"] if name in SHELL_TOOLS]


def _read_only(words):
    """Segment words lead with a READ_ONLY entry: one word (`cat`) or a multi-word one (`git status`) matched word for word."""
    return any(words[: len(e.split())] == e.split() for e in READ_ONLY)


def _reads_scratch(name, inp):
    """A read-only call on a path under .tmp/ (the gate's log, a verdict grep): reads the gate's output, writes nothing."""
    short = _short(name)
    if short in ("Read", "Grep", "Glob"):
        return any(isinstance(v, str) and SCRATCH_RE.search(v) for v in inp.values())
    if name in SHELL_TOOLS:
        cmd = str(inp.get("command") or "")
        segs = [s.split() for s in re.split(r"&&|;|\|", cmd)]
        return bool(SCRATCH_RE.search(cmd)) and all(not w or _read_only(w) or w[0] == "cd" for w in segs)
    return False


def _gate_follow(r):
    """Response right after a gate call: only waits or reads the gate's output = the gate ritual (wait, ls, Monitor, verdict grep), still G."""
    return bool(r["tools"]) and all(_short(name) in WAIT_TOOLS or _reads_scratch(name, inp) for _, name, inp in r["tools"])


def _labels(rs, notes, gate, test_re):
    """Stage per response (module docstring). Responses left for W / T / E get None first, then W, T, E."""
    writes = [_work_write(r, notes) for r in rs]
    w = next((i for i, x in enumerate(writes) if x), None)
    lab, in_gate = [], False
    for i, r in enumerate(rs):
        if w is None or i < w:
            lab.append("I")
            in_gate = False
        elif writes[i]:
            lab.append("E")
            in_gate = False
        else:
            in_gate = (gate is not None and any(gate in c for c in _shell(r))) or (in_gate and _gate_follow(r))
            lab.append("G" if in_gate else None)
    gs = [i for i, x in enumerate(lab) if x == "G"]
    last = gs[-1] if gs else max((i for i, x in enumerate(writes) if x), default=None)
    for i, r in enumerate(rs):
        if lab[i] is None:
            if last is not None and i > last:
                lab[i] = "W"
            elif test_re and any(re.search(test_re, c) for c in _shell(r)):
                lab[i] = "T"
            else:
                lab[i] = "E"
    return lab


def _ctx(r):
    return r["tok"][0] + r["tok"][2] + r["tok"][3] + r["tok"][4]


def _sum(rs):
    """Phase of responses rs [(t, tokens tuple, $)] -> {tok, types, usd, n}; None when empty."""
    if not rs:
        return None
    types = tuple(sum(r[1][i] for r in rs) for i in range(len(q.TOKEN_TYPES)))
    return {"tok": sum(types), "types": types, "usd": sum(r[2] for r in rs), "n": len(rs)}


def _agg(rs):
    """Responses of one stage -> _sum + calls, ctx [first, last] (prompt tokens), wall (s, first to last response); None when empty."""
    if not rs:
        return None
    a = _sum([(r["ts"], r["tok"], r["usd"]) for r in rs])
    a.update(calls=sum(len(r["tools"]) for r in rs), ctx=[_ctx(rs[0]), _ctx(rs[-1])], wall=rs[-1]["ts"] - rs[0]["ts"])
    return a


def cmd_key(cmd):
    """Repeat key of a shell command: program + first two non-option words of its first segment that is not cd / export / an assignment; None if none."""
    seg = next((s.strip() for s in re.split(r"&&|;|\|", cmd or "") if s.strip() and not re.match(r"(cd\s|export\s|\w+=)", s.strip())), "")
    words = seg.split()
    if not words:
        return None
    return " ".join([words[0], *[w for w in words[1:] if not w.startswith("-")][:2]])


def _line_value(rx, text):
    m = rx.search(text or "")
    return m.group(1) if m else None


def _target(inp):
    if inp.get("file_path"):
        return os.path.basename(str(inp["file_path"]))
    return " ".join(str(inp.get("pattern") or inp.get("command") or "").split())[:40]


def _shown(p, cwd):
    """A path for an anomaly line: relative to the run's cwd when under it, else as logged."""
    if cwd and os.path.isabs(p):
        try:
            rel = os.path.relpath(p, cwd)
        except ValueError:  # another drive
            return p
        if not rel.startswith(".."):
            return rel.replace(os.sep, "/")
    return p


def _rereads(rs):
    """{shown path: n} of Reads repeating an earlier response's Read of the same file and range (offset, limit; None = whole) with no write to the file in between.
    A repeat inside one response is not a re-read (parallel calls share one prompt)."""
    first, n = {}, collections.Counter()  # first: norm path -> {(offset, limit): response index}
    for k, r in enumerate(rs):
        for _, name, inp in r["tools"]:
            target = inp.get("file_path") or inp.get("notebook_path")
            if not isinstance(target, str):
                continue
            if _short(name) in WRITE_TOOLS:
                first.pop(norm(target), None)
            elif _short(name) == "Read":
                seen = first.setdefault(norm(target), {})
                k0 = seen.setdefault((inp.get("offset"), inp.get("limit")), k)
                if k0 < k:
                    n[_shown(target, r["cwd"])] += 1
    return n


def analyze(path, brief, cfg):
    """One worker transcript -> {role, gate, model, resp, total, stages {I,E,T,G,W: _agg or None}, wall_I, anoms [str], top [str], notes [str]}.
    brief = the brief text (Gate:, Role:, State note, Nodes: lines); cfg = cost_cfg(). wall_I = first record to the first write (None: no write)."""
    first, rs, chars = _responses(path)
    notes, gate, role = state_notes(brief), _line_value(GATE_RE, brief), q.role_of(brief)
    lab = _labels(rs, notes, gate, cfg["test_re"])
    stages = {s: _agg([r for r, x in zip(rs, lab) if x == s]) for s in STAGES}
    fe = next((r for r, x in zip(rs, lab) if x == "E"), None)  # the first write's response (E by construction)
    wall_i = fe["ts"] - first if fe is not None and first is not None else None
    anoms = []
    if gate is None and role in ("implementer", "tester"):
        anoms.append("no Gate: line")
    elif gate is not None and role in ("implementer", "tester") and fe is not None and stages["G"] is None:
        anoms.append("no gate call")
    ng = stages["G"]["n"] if stages["G"] else 0
    if ng > cfg["gate_responses_n"]:
        anoms.append(f"gate {ng} responses (> {cfg['gate_responses_n']})")
    whole = [1 for r in rs for i, name, inp in r["tools"] if _short(name) == "Read" and "offset" not in inp and "limit" not in inp and chars.get(i, 0) > cfg["read_chars_n"]]
    if whole:
        anoms.append(f"whole read > {cfg['read_chars_n']} ch x{len(whole)}")
    rereads = _rereads(rs)
    anoms += [f"re-read {p} x{n}" for p, n in rereads.items() if n >= cfg["reread_n"]]
    spans = {norm(n.split("#", 1)[0]) for n in brief_nodes(brief or "") if "#" in n}  # path#Symbol / doc#Section: intake printed a read: span for it
    wide = collections.Counter(_shown(inp["file_path"], r["cwd"]) for r in rs for _, name, inp in r["tools"]
                               if _short(name) == "Read" and isinstance(inp.get("file_path"), str) and "offset" not in inp and "limit" not in inp and path_in(inp["file_path"], spans))
    anoms += [f"whole read where span given {p} x{n}" for p, n in wide.items()]
    limit = cfg["output_max_k"] * 1000 * CHARS_PER_TOKEN  # chars
    big = [(chars[i], k) for k, r in enumerate(rs) for i, _, _ in r["tools"] if chars.get(i, 0) > limit]
    if big:
        c, k = max(big)
        anoms.append(f"output > {cfg['output_max_k']}K tok x{len(big)} (largest {ktok(c / CHARS_PER_TOKEN)} at response {k + 1})")
    keys = collections.defaultdict(list)
    for r in rs:
        for c in _shell(r):
            k = cmd_key(c)
            if k and k.split()[0] not in READ_ONLY and k not in READ_ONLY:
                keys[k].append(len(c))
    anoms += [f"repeat {k} x{len(v)}" for k, v in keys.items() if len(v) >= cfg["repeat_n"] and statistics.mean(v) >= cfg["repeat_min_n"]]
    calls = sorted(((chars[i], k, name, inp) for k, r in enumerate(rs) for i, name, inp in r["tools"] if chars.get(i)), key=lambda x: -x[0])
    top = [f"{_short(name)} {_target(inp)} {c / 1000:.0f}K ch ({lab[k]}, ~{ktok(c / CHARS_PER_TOKEN * (len(rs) - 1 - k))} re-read)" for c, k, name, inp in calls[: cfg["top_n"]]]
    notes_out = [f'{lab[k]}@{k + 1} "{p}"' for k, r in enumerate(rs) for t in r["text"] for p in NOW_RE.findall(t)]
    return {"role": role, "gate": gate, "model": rs[0]["model"] if rs else None, "resp": len(rs), "total": _agg(rs), "stages": stages,
            "wall_I": wall_i, "anoms": anoms, "top": top, "notes": notes_out}


def block(label, res):
    """The PM's cost block (§I4 format) of one analyzed worker run: stage line, top results, ! anomalies, notes."""
    tot = res["total"]
    stage = [f"{s} {a['n']}r {ktok(a['tok'])} {a['tok'] / tot['tok']:.0%}" if a and tot and tot["tok"] else f"{s} -" for s in STAGES for a in [res["stages"][s]]]
    head = f"cost {label} ({res['role'] or '?'}, {res['model'] or '?'}, {res['resp']} resp, D {ktok(tot and tot['tok'])}, ${tot['usd'] if tot else 0:.2f}): " + " | ".join(stage)
    lines = [head]
    if res["top"]:
        lines.append("top: " + "; ".join(res["top"]))
    if res["anoms"]:
        lines.append("! " + "; ".join(res["anoms"]))
    if res["notes"]:
        lines.append("notes: " + "; ".join(res["notes"]))
    return "\n".join(lines)


def cost_cfg():
    """cost.* keys of config.defaults.json, keyed without the prefix (COST_KEYS)."""
    return {k: _config.get(SKILL, f"cost.{k}") for k in COST_KEYS}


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


def measure(rows, recs, sess, threads=None, cfg=None):
    """Ledger rows + quota_lib.load_usage (recs, sess) -> one dict per dispatch row whose PM session has a loaded transcript, oldest first:
    {id, task, role, model, tool, ts, pm, worker, running, shared, A, B_chars, B_tok, C1, I, calls, wall_s, D, share, stages}; a part = _sum dict or None (unknown).
    I / calls / wall_s / stages = analyze() of the worker's own transcript (stage I); D from load_usage (its sub-agents too)."""
    threads = q.session_threads() if threads is None else threads
    cfg = cost_cfg() if cfg is None else cfg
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
        d["C1"] = d["I"] = d["D"] = d["share"] = d["calls"] = d["wall_s"] = d["stages"] = None
        if wp:
            mine = by_path.get(wp, [])
            wid = sess[wp]["id"]
            subs = [x for p, m in sess.items() if m["child"] and m["parent"] == wid for x in by_path.get(p, [])]
            d["C1"] = _sum(mine[:1])
            res = analyze(wp, brief, cfg)
            d["stages"] = res
            d["I"] = res["stages"]["I"]
            d["calls"] = d["I"]["calls"] if d["I"] else 0
            d["wall_s"] = res["wall_I"]
            d["D"] = _sum(mine + subs)
            if d["I"] and d["D"] and not d["running"]:
                d["share"] = d["I"]["tok"] / d["D"]["tok"]
        out.append(d)
    out.sort(key=lambda d: d["ts"] or 0)
    anchors = collections.Counter((d["pm"], d["anchor"]) for d in out if d["A"] is not None)
    for d in out:
        d["shared"] = anchors[(d["pm"], d["anchor"])] - 1 if d["A"] is not None else None
    return out


def measure_ledger(path, recs, sess, threads=None, cfg=None):
    """measure() over the ledger file at path."""
    return measure(read_ledger(Path(path)), recs, sess, threads, cfg)


def values(ds, key):
    """Known values of one metric over dispatches ds: part tokens, B tokens, or the I share; D and share only from finished workers."""
    if key in PARTS:
        return [d[key]["tok"] for d in ds if d[key] is not None and not (key == "D" and d["running"])]
    return [d[key] for d in ds if d[key] is not None]


def medians(ds):
    """{metric: (n, median, min, max)} for A, B_tok, C1, I, D, share; a metric with no value -> (0, None, None, None)."""
    out = {}
    for k in ("A", "B_tok", "C1", "I", "D", "share"):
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
    return ledger_path(root / "docs") if root is not None else None


def ktok(v):
    return "-" if v is None else f"{v / 1e3:,.0f}K" if v < 1e6 else f"{v / 1e6:.2f}M"



def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cwd", default=os.getcwd(), help="a directory of the project whose ledger is read (default: current dir)")
    ap.add_argument("--days", type=float, default=7, help="transcripts and dispatches of the last N days (default 7)")
    ap.add_argument("--json", action="store_true", help="print the rows (or the --transcript analysis) as JSON")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--id", help="one ledger dispatch row: its worker's stages, anomalies, top results and notes")
    mode.add_argument("--transcript", help="one worker transcript (Claude .jsonl): the same analysis, no ledger")
    ap.add_argument("--brief-file", help="with --transcript: the brief (Gate:, Role:, state note lines)")
    a = ap.parse_args()
    if a.brief_file and not a.transcript:
        ap.error("--brief-file needs --transcript")
    if a.transcript:
        brief = Path(a.brief_file).read_text(encoding="utf-8") if a.brief_file else ""
        res = analyze(a.transcript, brief, cost_cfg())
        print(json.dumps(res, indent=1, default=str) if a.json else block(Path(a.transcript).stem, res))
        return
    led = ledger_of(a.cwd)
    if led is None:
        sys.exit(f"no project above {a.cwd}")
    since = datetime.now().timestamp() - a.days * 86400
    recs, sess = q.load_usage(since)
    ds = [d for d in measure_ledger(led, recs, sess) if d["ts"] is None or d["ts"] >= since]
    if a.id:
        row = next((d for d in ds if d["id"] == a.id), None)
        if row is None:
            sys.exit(f"no dispatch {a.id} with a PM transcript in the last {a.days:g} days (ledger {led})")
        if row["stages"] is None:
            sys.exit(f"{a.id}: no Claude transcript for this worker (no stages)")
        print(json.dumps(row["stages"], indent=1, default=str) if a.json else block(row["task"] or a.id, row["stages"]))
        return
    if a.json:
        print(json.dumps([{k: v for k, v in d.items() if k != "stages"} for d in ds], indent=1, default=str))
        return
    print(f"ledger {led}: {len(ds)} dispatches since {datetime.fromtimestamp(since):%Y-%m-%d %H:%M}")
    for d in ds:
        tok = lambda k: ktok(d[k]["tok"]) if d[k] else "-"
        sh = f" (shared+{d['shared']})" if d["shared"] else ""
        st = " running" if d["running"] else ""
        print(f"{datetime.fromtimestamp(d['ts']):%m-%d %H:%M} {d['task'] or '?'} {d['role'] or '?'}: A {tok('A')}{sh} B {d['B_chars'] if d['B_chars'] is not None else '-'} ch ~{d['B_tok'] if d['B_tok'] is not None else '-'} tok"
              f" C1 {tok('C1')} I {tok('I')} ({d['calls'] if d['calls'] is not None else '-'} calls) D {tok('D')}{st} share {'-' if d['share'] is None else format(d['share'], '.0%')}")
    for k, (n, med, lo, hi) in medians(ds).items():
        fmt = (lambda v: f"{v:.0%}") if k == "share" else (lambda v: str(round(v))) if k == "B_tok" else ktok
        print(f"median {k}: n {n}" + (f" {fmt(med)} ({fmt(lo)}-{fmt(hi)})" if n else ""))


if __name__ == "__main__":
    main()
