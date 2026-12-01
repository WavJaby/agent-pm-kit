#!/usr/bin/env python
"""Routing log: dispatch and outcome rows, attempts, and the open-attempt audit.

Schema v1. dispatch = a brief went out: task, kind, x (files, root cause), chain s -> t, candidate dispatched, rank, score, best + gate, tie, session.
outcome = an attempt ended: done | fail | abandoned (a capped round writes no row). Outcomes carry no kind: join on task.
Attempt = (task, candidate) from its first dispatch to its outcome; a repeat dispatch while open is a continuation, not a new attempt.
audit = open attempts with each task's last worker activity (Claude transcripts via quota_lib.load_usage, cache off). The PM clears one with outcome --outcome abandoned.
Local state only, never a repo: task names stay here (they may name private projects); budgets are acct hashes or quota groups.
Rows written by this CLI leave rank, score, best and tie null; dispatch_row takes them when a caller knows them.
dispatch and outcome append one row; show and audit only read; a bare run prints help.

Reads: <state>/routing/log.jsonl; audit also reads Claude transcripts (quota_lib.load_usage)
Writes: <state>/routing/log.jsonl (dispatch, outcome)
Default: read-only
"""
import argparse, json, os, re, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths  # noqa: E402
import quota_lib as q  # noqa: E402

V = 1
KINDS = ("mechanical", "bounded", "unknown", "design", "research", "review", "test", "plan")  # the one kind list; a brief's Kind: line is checked against it here
HARNESSES = ("claude-code", "codex", "antigravity")
OUTCOMES = ("done", "fail", "abandoned")  # done = gates passed and merged; fail = gates not passed; abandoned = cleared without a result
TYPES = ("dispatch", "outcome")
CAND_KEYS = ("model", "effort", "harness", "budget")
CAND_RE = re.compile(r"(\S+)\s+(\S+)\s+(\S+)\s+@(\S+)")  # candidate text: model effort harness @budget
PLAIN_RE = re.compile(r"\S{1,200}")
PATHISH_RE = re.compile(r"[\\/]|^[A-Za-z]:")  # a file or drive path: never written to a row


def _one(name, v, allowed):
    if v not in allowed:
        raise ValueError(f"{name} {v!r}: want one of {', '.join(allowed)}")
    return v


def _plain(name, v):
    """-> v when one token that names no file or drive, else ValueError."""
    if not isinstance(v, str) or not PLAIN_RE.fullmatch(v) or PATHISH_RE.search(v):
        raise ValueError(f"{name} {v!r}: want one plain token (no spaces, no path)")
    return v


def _count(name, v):
    """-> v when None or an int >= 0 (bool excluded)."""
    if v is not None and (isinstance(v, bool) or not isinstance(v, int) or v < 0):
        raise ValueError(f"{name} {v!r}: want an int >= 0 or null")
    return v


def _flag(name, v):
    """-> v when None or a bool, else ValueError."""
    if v is not None and not isinstance(v, bool):
        raise ValueError(f"{name} {v!r}: want true, false or null")
    return v


def _score(v):
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ValueError(f"score {v!r}: want a number or null")
    return float(v)


def candidate(c):
    """Candidate text 'model effort harness @budget' or its dict -> {model, effort, harness, budget}; ValueError when it is not one."""
    if isinstance(c, str):
        m = CAND_RE.fullmatch(c.strip())
        if not m:
            raise ValueError(f"candidate {c!r}: want 'model effort harness @budget'")
        c = dict(zip(CAND_KEYS, m.groups()))
    if not isinstance(c, dict) or sorted(c) != sorted(CAND_KEYS):
        raise ValueError(f"candidate {c!r}: want keys {', '.join(CAND_KEYS)}")
    _one("harness", c["harness"], HARNESSES)
    return {k: _plain(k, c[k]) for k in CAND_KEYS}


def cand_str(c):
    """{model, effort, harness, budget} -> 'model effort harness @budget'."""
    return f"{c['model']} {c['effort']} {c['harness']} @{c['budget']}"


def _chain(chain):
    out = [candidate(c) for c in chain]
    if not 1 <= len(out) <= 2:
        raise ValueError(f"chain of {len(out)}: want 1 or 2 candidates (s, then t)")
    return out


def _best(b):
    if b is None:
        return None
    if not isinstance(b, dict) or sorted(b) != ["chain", "gate"]:
        raise ValueError("best: want {chain, gate}")
    if b["gate"] is not None and not isinstance(b["gate"], str):
        raise ValueError(f"best gate {b['gate']!r}: want a reason string or null")
    return {"chain": _chain(b["chain"]), "gate": b["gate"]}


def dispatch_row(t, task, kind, cand, chain=None, files=None, root_cause=None, rank=None, score=None, best=None, tie=None, session=None):
    """-> one validated dispatch row. cand: the candidate dispatched now (text or dict); chain: [s] or [s, t], default [cand]; best: {chain, gate} of the unconstrained best, or None.
    rank, score, best, tie, session: None when unknown (hand-logged rows)."""
    cand = candidate(cand)
    chain = _chain(chain or [cand])
    if cand not in chain:
        raise ValueError("candidate is not in the chain")
    return {"v": V, "type": "dispatch", "t": float(t), "task": _plain("task", task), "kind": _one("kind", kind, KINDS),
            "x": {"files": _count("files", files), "root_cause": bool(_flag("root_cause", root_cause))}, "chain": chain, "candidate": cand,
            "rank": _count("rank", rank), "score": _score(score), "best": _best(best), "tie": _flag("tie", tie),
            "session": None if session is None else _plain("session", session)}


def outcome_row(t, task, cand, outcome, rework=None):
    """-> one validated outcome row: the attempt (task, candidate) ended. rework = fix rounds after the first gate pass; key omitted when None."""
    row = {"v": V, "type": "outcome", "t": float(t), "task": _plain("task", task), "candidate": candidate(cand), "outcome": _one("outcome", outcome, OUTCOMES)}
    if rework is not None:
        row["rework"] = _count("rework", rework)
    return row


def check_row(r):
    """One parsed log line -> its row rebuilt by the constructors above; ValueError (KeyError, TypeError, AttributeError) when it is not a v1 row."""
    if not isinstance(r, dict) or r.get("v") != V or r.get("type") not in TYPES:
        raise ValueError("not a v1 routing row")
    if r["type"] == "dispatch":
        x = r.get("x") or {}
        return dispatch_row(r["t"], r["task"], r["kind"], r["candidate"], chain=r["chain"], files=x.get("files"), root_cause=x.get("root_cause"),
                            rank=r.get("rank"), score=r.get("score"), best=r.get("best"), tie=r.get("tie"), session=r.get("session"))
    return outcome_row(r["t"], r["task"], r["candidate"], r["outcome"], rework=r.get("rework"))


def log_path(state=None):
    return os.path.join(state or _paths.state_root(), "routing", "log.jsonl")


def append(rows, state=None):
    """Validated rows -> the log, one line each; quota_lib.append_rows takes the lock (concurrent writers)."""
    path = log_path(state)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    q.append_rows(path, rows)


def read_rows(state=None):
    """-> (rows, bad): the log's v1 rows sorted by t (file order within a tie), and the count of non-empty lines that are not one."""
    try:
        with open(log_path(state), encoding="utf-8-sig", errors="replace") as f:
            lines = f.readlines()
    except FileNotFoundError:
        return [], 0
    rows, bad = [], 0
    for line in lines:
        if not line.strip():
            continue
        try:
            rows.append(check_row(json.loads(line)))
        except (ValueError, KeyError, TypeError, AttributeError):
            bad += 1
    rows.sort(key=lambda r: r["t"])
    return rows, bad


def attempts(rows):
    """Time-ordered rows -> attempts [{task, kind, candidate, t_open, t_close, outcome, rework, dispatch, n}] in open order.
    An attempt runs from the first dispatch of (task, candidate) to its outcome; a repeat dispatch while open is a continuation (capped round): n, no new attempt.
    An outcome with no open dispatch makes a closed attempt with dispatch None. outcome None = open."""
    out, live = [], {}
    for r in rows:
        key = (r["task"], cand_str(r["candidate"]))
        if r["type"] == "dispatch":
            if key in live:
                live[key]["n"] += 1
                continue
            live[key] = {"task": r["task"], "kind": r["kind"], "candidate": r["candidate"], "t_open": r["t"], "t_close": None, "outcome": None, "rework": None, "dispatch": r, "n": 1}
            out.append(live[key])
            continue
        a = live.pop(key, None)
        if a is None:
            a = {"task": r["task"], "kind": None, "candidate": r["candidate"], "t_open": r["t"], "t_close": None, "outcome": None, "rework": None, "dispatch": None, "n": 0}
            out.append(a)
        a["t_close"], a["outcome"], a["rework"] = r["t"], r["outcome"], r.get("rework")
    return out


def open_attempts(rows):
    return [a for a in attempts(rows) if a["outcome"] is None]


def worker_activity(since):
    """-> {task: last epoch s of a worker session with that task, t >= since}: Claude transcripts via quota_lib.load_usage. Cache off; no account mapping (not needed here)."""
    q.configure(enabled=False)
    recs, sess = q.load_usage(since, resolve=lambda sid, t: None)
    last = {}
    for t, _fam, f, _tok, _c, _acct in recs:
        task = sess.get(f, {}).get("task")
        if task is not None:
            last[task] = max(t, last.get(task, t))
    return last


def audit(opens, act):
    """Open attempts + worker_activity's {task: last t} -> the same rows with 'last': the task's worker activity at or after the attempt's dispatch, else None."""
    out = []
    for a in opens:
        last = act.get(a["task"])
        out.append({**a, "last": last if last is not None and last >= a["t_open"] else None})
    return out


def _when(t):
    return time.strftime("%m-%d %H:%M", time.localtime(t))


def cmd_dispatch(a):
    row = dispatch_row(time.time(), a.task, a.kind, a.candidate, chain=a.chain, files=a.files, root_cause=a.root_cause, session=a.session)
    append([row], a.state)
    print(f"dispatch {row['task']} {row['kind']} {cand_str(row['candidate'])}")


def cmd_outcome(a):
    cand = a.candidate
    if cand is None:
        mine = [x for x in open_attempts(read_rows(a.state)[0]) if x["task"] == a.task]
        if len(mine) != 1:
            raise ValueError(f"{len(mine)} open attempts for {a.task}: pass --candidate (audit lists them)")
        cand = mine[0]["candidate"]
    row = outcome_row(time.time(), a.task, cand, a.outcome, rework=a.rework)
    append([row], a.state)
    print(f"outcome {row['task']} {row['outcome']} {cand_str(row['candidate'])}")


def cmd_show(a):
    rows, bad = read_rows(a.state)
    got = [x for x in attempts(rows) if a.task in (None, x["task"])]
    for x in got:
        rework = "-" if x["rework"] is None else x["rework"]
        print(f"{x['task']:<26} {(x['kind'] or '-'):<10} {_when(x['t_open'])}  {(x['outcome'] or 'open'):<9} rework {rework}  n {x['n']}  {cand_str(x['candidate'])}")
    if not got:
        print("no attempts")
    if bad:
        print(f"{bad} line(s) not a v1 routing row, skipped", file=sys.stderr)


def cmd_audit(a):
    rows, bad = read_rows(a.state)
    opens = open_attempts(rows)
    if not opens:
        print("no open attempts")
    else:
        print(f"{len(opens)} open attempt(s); clear one: outcome TASK --outcome abandoned (add --candidate when the task has several)")
        for x in audit(opens, worker_activity(min(y["t_open"] for y in opens))):
            last = "-" if x["last"] is None else _when(x["last"])
            print(f"{x['task']:<26} {(x['kind'] or '-'):<10} dispatched {_when(x['t_open'])}  worker last active {last}  {cand_str(x['candidate'])}")
    if bad:
        print(f"{bad} line(s) not a v1 routing row, skipped", file=sys.stderr)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--state", help="state root (default ~/.agent-pm-kit); the log is <state>/routing/log.jsonl")
    sub = ap.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("dispatch", help="append a dispatch row (hand-logged: rank, score, best, tie left null)")
    d.add_argument("--task", required=True, help="task name: one token, no path")
    d.add_argument("--kind", required=True, choices=KINDS, help="the brief's Kind: line")
    d.add_argument("--candidate", required=True, help="candidate dispatched: 'model effort harness @budget'")
    d.add_argument("--chain", action="append", help="chain candidate, repeat for s then t (default: --candidate alone)")
    d.add_argument("--files", type=int, help="files the brief names")
    d.add_argument("--root-cause", action="store_true", help="the brief leaves a root cause open")
    d.add_argument("--session", help="thread or session id, when known")
    d.set_defaults(run=cmd_dispatch)
    o = sub.add_parser("outcome", help="append an outcome row for an attempt")
    o.add_argument("task", help="task name")
    o.add_argument("--outcome", required=True, choices=OUTCOMES)
    o.add_argument("--candidate", help="attempt candidate 'model effort harness @budget' (default: the task's only open attempt)")
    o.add_argument("--rework", type=int, help="fix rounds after the first gate pass")
    o.set_defaults(run=cmd_outcome)
    s = sub.add_parser("show", help="list attempts")
    s.add_argument("--task", help="only this task")
    s.set_defaults(run=cmd_show)
    sub.add_parser("audit", help="open attempts with their worker's last activity").set_defaults(run=cmd_audit)
    a = ap.parse_args(argv)
    try:
        a.run(a)
    except ValueError as e:
        ap.error(str(e))


if __name__ == "__main__":
    main()
