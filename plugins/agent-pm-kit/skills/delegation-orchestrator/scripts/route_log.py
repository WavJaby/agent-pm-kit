#!/usr/bin/env python
"""Routing log: pick, dispatch, report and outcome rows, attempts, and the open-attempt audit.

Schema v1. pick = one route.py rank result: t, kind, project, pick (candidate), P, room, surplus?; room is null when quota is unknown, surplus = {basis, n} when picked on a surplus account. Readers match a later dispatch by project and kind, with the pick no more than 30 min earlier.
dispatch = a brief went out: task, kind, chain s -> t, candidate dispatched (model, effort, harness, budget), reason?, session, src, id, model_id?; old rows may lack id or model_id. report = its dispatch id completed: task, candidate, id. outcome = its candidate attempt ended; consult = a PM answer to a worker's question in an open attempt.
Older rows' `x` (files, root cause) is read and dropped: the model reads no x features.
Hook rows (src "hook") come from the dispatch hook (lib/dispatch-log.ts) through `hook`: one JSON object on stdin, one row appended; the task is the brief's Task: name (quota_lib.worker_tags).
outcome = an attempt ended: done (first-time pass: gates passed, review has no must-fix, no rule broken) | fail (not a first-time pass; cause model|brief|outside required; old missing cause = model) | abandoned (replaced or lost). New done rows carry first=true. Outcomes carry no kind: join on task. consult = a PM answer to a worker's question in an open attempt: by pm | review, no outcome and no text; attempts count it (consults).
project = the project root of the dispatching session (project_key: _project.project_root, absolute, forward slashes; a linked worktree maps to its main checkout), on hook and outcome rows. A row without one (older log, no project root) belongs to project "?".
Attempt = (project, task, candidate) from its first dispatch to its outcome; a repeat dispatch while open is a continuation, not a new attempt.
audit = the caller's project's open attempts with each task's last worker activity (Claude transcripts via quota_lib.load_usage, cache off); --all: every project. The PM clears one with outcome --outcome abandoned, which closes only an attempt of its own project (--project '?' for the legacy rows).
Local state only, never a repo: task names stay here (they may name private projects); budgets are acct hashes or quota groups.
hook, outcome and consult append one row; report appends one row per matched id; close_landed appends first-time done rows only for one-dispatch attempts; show and audit only read; a bare run prints help.
State note (_paths.state_note_path) = one per task, deleted here and nowhere else (drop_notes): once the task's last outcome is done or abandoned, no attempt of it is open and no dispatch of it runs.
Tried after each write that can make the last of these true: outcome, close_landed, and report (the PM records an outcome in the turn that brings the worker's report, the ledger holds that report only from the turn's Stop on). fail keeps it: the task goes on and its continuation reads the note.

Reads: <state>/routing/log.jsonl; report, outcome and close_landed also read the project's ledger (docs/.agent/.ledger.jsonl); hook also reads <state>/accounts.json, <state>/session-acct.jsonl; audit also reads Claude transcripts (quota_lib.load_usage)
Writes: <state>/routing/log.jsonl (hook, report, outcome, consult, close_landed); deletes <state>/state-notes/<project key>/<task>.md (report, outcome, close_landed)
Default: read-only
"""
import argparse, collections, json, math, os, re, sys, time
from pathlib import Path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths  # noqa: E402
import quota_lib as q  # noqa: E402
import quota_parse  # noqa: E402
sys.path.append(os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "..", "project-docs", "tools"))  # sibling skill of the same plugin: the one project root (_project.project_root); appended: this dir's modules win
from _project import ledger_path, project_root, project_state_root, read_ledger, running_dispatches  # noqa: E402

V = 1
KINDS = ("mechanical", "bounded", "unknown", "design", "research", "review", "test", "plan")  # the one kind list; a brief's Kind: line is checked against it here
HARNESSES = ("claude-code", "codex", "antigravity")
OUTCOMES = ("done", "fail", "abandoned")  # done = first-time pass; fail = not a first-time pass; abandoned = cleared without a result
CAUSES = ("model", "brief", "outside")  # only model counts against the model
TYPES = ("pick", "dispatch", "outcome", "consult", "report")
PICK_DISPATCH_WINDOW_S = 30 * 60  # a dispatch joins only a same-project, same-kind pick from the prior 30 min
BY = ("pm", "review")  # who answered a worker's question: the PM, or a review worker's answer the PM relayed ([by review] prefix)
SRCS = ("hook",)  # dispatch rows written by the dispatch hook; hand-written or test rows carry no src
SURPLUS_BASES = ("wall", "prior", "no timed cell")  # Shortest fused wall, or cheapest when timing is unavailable.
CAND_KEYS = ("model", "effort", "harness", "budget")
CAND_RE = re.compile(r"(\S+)\s+(\S+)\s+(\S+)\s+@(\S+)")  # candidate text: model effort harness @budget
PLAIN_RE = re.compile(r"\S{1,200}")
PATHISH_RE = re.compile(r"[\\/]|^[A-Za-z]:")  # a file or drive path: never in a task or candidate token (project is the one path field)


def _one(name, v, allowed):
    if v not in allowed:
        raise ValueError(f"{name} {v!r}: want one of {', '.join(allowed)}")
    return v


def _plain(name, v):
    """-> v when one token that names no file or drive, else ValueError."""
    if not isinstance(v, str) or not PLAIN_RE.fullmatch(v) or PATHISH_RE.search(v):
        raise ValueError(f"{name} {v!r}: want one plain token (no spaces, no path)")
    return v


def _project(v):
    """-> v when None or a non-empty one-line string (a project root path), else ValueError."""
    if v is not None and (not isinstance(v, str) or not v or "\n" in v or len(v) > 1000):
        raise ValueError(f"project {v!r}: want a repo root path or null")
    return v


def _id(v):
    """-> v when a non-empty, one-token dispatch id, else ValueError."""
    if not isinstance(v, str) or not v or any(c.isspace() for c in v):
        raise ValueError(f"id {v!r}: want a non-empty token")
    return v


def _refusal(where):
    return ValueError(f"{where}: not in a git repo; pass --project <repo dir> (or '?' for rows without a project)")


def project_key(path):
    """-> project_state_root(project_root(path)) as absolute forward-slash text (a linked worktree maps to its main checkout); None when no project root above it. A stray docs/.agent in a linked worktree (project_root's SystemExit) -> ValueError."""
    try:
        root = project_root(Path(path))
    except SystemExit:
        raise _refusal(path) from None
    return None if root is None else project_state_root(root).as_posix()


LEGACY = "?"  # project of a row without one


def proj_key(r):
    """Row or attempt -> its project key: the project, else LEGACY."""
    return r.get("project") or LEGACY


def _reason(v):
    if v is not None and (not isinstance(v, str) or "\n" in v or "\r" in v):
        raise ValueError("reason: want one line of text or null")
    return v


def _number(name, v):
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ValueError(f"{name} {v!r}: want a finite number or null")
    try:
        n = float(v)
    except (OverflowError, ValueError):
        raise ValueError(f"{name} {v!r}: want a finite number or null") from None
    if not math.isfinite(n):
        raise ValueError(f"{name} {v!r}: want a finite number or null")
    return n


def _probability(v):
    n = _number("P", v)
    if n is not None and not 0 <= n <= 1:
        raise ValueError(f"P {v!r}: want 0..1 or null")
    return n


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


def dispatch_row(t, task, kind, cand, chain=None, session=None, src=None, project=None, id=None, reason=None, model_id=None):
    """-> one validated dispatch row. cand: the candidate dispatched now; chain: [s] or [s, t], default [cand]."""
    cand = candidate(cand)
    chain = _chain(chain or [cand])
    if cand not in chain:
        raise ValueError("candidate is not in the chain")
    row = {"v": V, "type": "dispatch", "t": float(t), "task": _plain("task", task), "kind": _one("kind", kind, KINDS), "chain": chain, "candidate": cand,
           "session": None if session is None else _plain("session", session)}
    if src is not None:
        row["src"] = _one("src", src, SRCS)
    if project is not None:
        row["project"] = _project(project)
    if id is not None:
        row["id"] = _id(id)
    if reason is not None:
        row["reason"] = _reason(reason)
    if model_id is not None:
        row["model_id"] = _plain("model_id", model_id)
    return row


def _surplus(v):
    """-> validated {basis, n} or None; ValueError when malformed."""
    if v is None:
        return None
    if not isinstance(v, dict) or sorted(v) != ["basis", "n"]:
        raise ValueError(f"surplus {v!r}: want {{basis, n}} or null")
    basis = _one("surplus.basis", v["basis"], SURPLUS_BASES)
    n = v["n"]
    if isinstance(n, bool) or not isinstance(n, int) or n < 0 or (basis == "wall" and n < 1):
        raise ValueError(f"surplus.n {n!r}: want a non-negative int (>= 1 for wall)")
    return {"basis": basis, "n": n}


def pick_row(t, kind, project, pick, P, room, surplus=None):
    """-> one validated rank result; readers match a later dispatch by project/kind within 30 min."""
    if project is None:
        raise ValueError("pick project: want a project root")
    pick = None if pick is None else candidate(pick)
    P = _probability(P)
    room = _number("room", room)
    surplus = _surplus(surplus)
    if (pick is None and (P is not None or room is not None or surplus is not None)) or (pick is not None and P is None):
        raise ValueError("pick and P must be present together; room is optional when quota is unknown")
    row = {"v": V, "type": "pick", "t": float(t), "kind": _one("kind", kind, KINDS), "project": _project(project), "pick": pick, "P": P, "room": room}
    if surplus is not None:
        row["surplus"] = surplus
    return row


def outcome_row(t, task, cand, outcome, project=None, cause=None):
    """-> one validated outcome row; project None -> absent (LEGACY). cause belongs to fail; first belongs to done."""
    outcome = _one("outcome", outcome, OUTCOMES)
    if outcome == "fail":
        if cause is None:
            raise ValueError("fail requires --cause model|brief|outside")
        cause = _one("cause", cause, CAUSES)
    elif cause is not None:
        raise ValueError("--cause is only valid with fail")
    row = {"v": V, "type": "outcome", "t": float(t), "task": _plain("task", task), "candidate": candidate(cand), "outcome": outcome}
    if outcome == "done":
        row["first"] = True
    if cause is not None:
        row["cause"] = cause
    if project is not None:
        row["project"] = _project(project)
    return row


def consult_row(t, task, cand, by, project=None):
    """-> one validated consult row: the PM answered a worker's question in the attempt (project, task, candidate). No outcome, no text; by: pm | review."""
    row = {"v": V, "type": "consult", "t": float(t), "task": _plain("task", task), "candidate": candidate(cand), "by": _one("by", by, BY)}
    if project is not None:
        row["project"] = _project(project)
    return row


def report_row(t, task, cand, id, project=None):
    """-> one validated report row for a dispatch id; project None -> absent (LEGACY)."""
    row = {"v": V, "type": "report", "t": float(t), "task": _plain("task", task), "candidate": candidate(cand), "id": _id(id)}
    if project is not None:
        row["project"] = _project(project)
    return row


def check_row(r):
    """One parsed log line -> its row rebuilt by the constructors above; ValueError (KeyError, TypeError, AttributeError) when it is not a v1 row."""
    if not isinstance(r, dict) or r.get("v") != V or r.get("type") not in TYPES:
        raise ValueError("not a v1 routing row")
    if r["type"] == "pick":
        return pick_row(r["t"], r["kind"], r.get("project"), r.get("pick"), r.get("P"), r.get("room"), surplus=r.get("surplus"))
    if r["type"] == "dispatch":
        return dispatch_row(r["t"], r["task"], r["kind"], r["candidate"], chain=r["chain"], session=r.get("session"), src=r.get("src"), project=r.get("project"), id=r.get("id"), reason=r.get("reason"), model_id=r.get("model_id"))
    if r["type"] == "consult":
        return consult_row(r["t"], r["task"], r["candidate"], r["by"], project=r.get("project"))
    if r["type"] == "report":
        return report_row(r["t"], r["task"], r["candidate"], r["id"], project=r.get("project"))
    outcome = r["outcome"]
    if outcome != "fail" and "cause" in r:
        raise ValueError("cause is only valid with fail")
    if outcome != "done" and "first" in r:
        raise ValueError("first is only valid with done")
    if outcome == "done" and "first" in r and r["first"] is not True:
        raise ValueError("done first must be true")
    cause = r.get("cause", "model" if outcome == "fail" else None)
    row = outcome_row(r["t"], r["task"], r["candidate"], outcome, project=r.get("project"), cause=cause)
    if outcome == "done" and "first" not in r:
        row.pop("first")
    return row


def log_path(state=None):
    return os.path.join(state or _paths.state_root(), "routing", "log.jsonl")


def budget_id(acct):
    """quota_status acct (hash, or an Antigravity group name with spaces) -> one candidate token."""
    return re.sub(r"\s+", "_", acct or "?")


def _session_accts(session, state):
    """acct values of the session's rows in <state>/session-acct.jsonl (session-acct hook), in file order; none when the session is None or absent."""
    if session is None:
        return []
    try:
        with open(os.path.join(state or _paths.state_root(), "session-acct.jsonl"), encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
    except FileNotFoundError:
        return []
    out = []
    for line in lines:
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if isinstance(r, dict) and r.get("session_id") == session and isinstance(r.get("acct"), str):
            out.append(r["acct"])
    return out


# T3 providerInstanceId prefix -> (route harness, its target.options effort id): the one table of a delegate's provider (orchestrator_capabilities, 2026-12-07).
# A native Agent (provider None) = claude-code, effort from the brief's Effort: line only. Prefix: T3 names extra instances of one provider '<id>_<suffix>'.
PROVIDERS = (("claudeAgent", "claude-code", "effort"), ("claude-code", "claude-code", "effort"), ("codex", "codex", "reasoningEffort"), ("antigravity", "antigravity", "thought_level"))


def provider_of(provider):
    """providerInstanceId -> (harness, effort option id); None -> native Agent; an id no PROVIDERS prefix names -> ValueError (no row)."""
    if provider is None:
        return "claude-code", None
    hit = next((h for h in PROVIDERS if isinstance(provider, str) and provider.startswith(h[0])), None)
    if hit is None:
        raise ValueError(f"providerInstanceId {provider!r} has no routing harness (PROVIDERS)")
    return hit[1], hit[2]


def budget_of(harness, model, provider, session, state=None, acct=None):
    """-> the candidate's budget token, as route.py budgets() names it per harness. antigravity -> the model's quota group (quota_lib.quota_group);
    codex -> CODEX_ACCT (one account); claude-code: an explicit acct (headless worker_run) -> that acct, a T3 delegate -> the accounts.json account whose t3_provider is the providerInstanceId, a native Agent ->
    the session's account (session-acct.jsonl, last row); none -> '?'."""
    if harness == "antigravity":
        return budget_id(q.quota_group(model))
    if harness == "codex":
        return budget_id(q.CODEX_ACCT)
    if acct is not None:
        return budget_id(acct)
    if provider is None:
        accts = _session_accts(session, state)
    else:
        accounts = _paths.read_json(os.path.join(state or _paths.state_root(), "accounts.json")).get("accounts")
        accts = [k for k, v in (accounts if isinstance(accounts, dict) else {}).items() if isinstance(v, dict) and v.get("t3_provider") == provider]
    return budget_id(accts[-1]) if accts else "?"


def hook_row(d, state=None):
    """Hook input {t, brief, kind, reason?, session, model, provider, options, cwd, id?, acct?} (lib/dispatch-log.ts routingInput) -> one validated dispatch row, src hook; project = project_key(cwd).
    task = the brief's Task: name (quota_lib.worker_tags, the transcript's rule); no Task: line -> None -> refused (ValueError).
    harness + effort option: provider_of; effort = options[that id], else the brief's Effort: line, else '?'.
    model -> its price family (quota_parse.family, the key route_pick.model_key gives; no numpy here), any harness: a Claude model on antigravity is cell (opus, e, antigravity); model_id preserves a versioned dispatched id."""
    brief = d.get("brief") if isinstance(d.get("brief"), str) else ""
    provider = d.get("provider")
    harness, eff_id = provider_of(provider)
    opts = d.get("options") if isinstance(d.get("options"), dict) else {}
    m = q.EFFORT_LINE_RE.search(brief)  # the brief's Effort: line, used when the call options name none
    effort = (opts.get(eff_id) if eff_id else None) or (m.group(1) if m else None) or "?"
    model = d.get("model") or "?"
    cand = {"model": quota_parse.family(model) or model, "effort": effort, "harness": harness, "budget": budget_of(harness, model, provider, d.get("session"), state, d.get("acct"))}
    task = q.worker_tags(brief)["task"]
    cwd = d.get("cwd")
    if "id" in d and d["id"] is None:
        raise ValueError("hook input: id must be a non-empty token")
    return dispatch_row(d.get("t"), task, d.get("kind"), cand, session=d.get("session"), src="hook", project=project_key(cwd) if isinstance(cwd, str) else None, id=d.get("id"), reason=d.get("reason"), model_id=model if re.search(r"\d", model) else None)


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


def pick_for_dispatch(rows, dispatch):
    """Rows + dispatch -> latest same-project/kind pick in the prior 30 min; no project or match -> None."""
    if dispatch.get("type") != "dispatch" or dispatch.get("project") is None:
        return None
    hits = [(i, r) for i, r in enumerate(rows)
            if r["type"] == "pick" and r["project"] == dispatch["project"] and r["kind"] == dispatch["kind"]
            and 0 <= dispatch["t"] - r["t"] <= PICK_DISPATCH_WINDOW_S]
    return max(hits, key=lambda pair: (pair[1]["t"], pair[0]))[1] if hits else None


def attempts(rows):
    """Rows -> attempts [{project, task, kind, candidate, model_id, t_open, t_close, outcome, cause, first, dispatch, n, consults, wall}] in open order; model_id is the first dispatch's id; project = proj_key (LEGACY when the row has none).
    An attempt runs from the first dispatch of (project, task, candidate) to its outcome; a repeat dispatch while open is a continuation (capped round): n, no new attempt.
    `wall` sums report t - dispatch t for rounds matched by id; `n` includes rounds without a report. An outcome with no open dispatch makes a closed attempt with dispatch None. outcome None = open; consults = the attempt's consult rows (no outcome)."""
    reports = {}
    for r in rows:
        if r["type"] == "report":
            key = (r["id"], proj_key(r), r["task"], cand_str(r["candidate"]))
            reports.setdefault(key, r["t"])
    out, live = [], {}
    timed = set()
    for r in rows:
        if r["type"] == "pick":
            continue
        key = (proj_key(r), r["task"], cand_str(r["candidate"]))
        if r["type"] == "report":
            continue
        if r["type"] == "consult":  # a PM answer: counted into its open attempt; no outcome, opens nothing
            if key in live:
                live[key]["consults"] += 1
            continue
        if r["type"] == "dispatch":
            if key in live:
                attempt = live[key]
                attempt["n"] += 1
            else:
                attempt = {"project": key[0], "task": r["task"], "kind": r["kind"], "candidate": r["candidate"], "model_id": r.get("model_id"), "t_open": r["t"], "t_close": None, "outcome": None, "cause": None, "first": None, "dispatch": r, "n": 1, "consults": 0, "wall": 0.0}
                live[key] = attempt
                out.append(attempt)
            dispatch_id = r.get("id")
            report_key = (dispatch_id, key[0], r["task"], cand_str(r["candidate"]))
            if dispatch_id is not None and report_key in reports and report_key not in timed:
                attempt["wall"] += reports[report_key] - r["t"]
                timed.add(report_key)
                continue
            continue
        a = live.pop(key, None)
        if a is None:
            a = {"project": key[0], "task": r["task"], "kind": None, "candidate": r["candidate"], "model_id": None, "t_open": r["t"], "t_close": None, "outcome": None, "cause": None, "first": None, "dispatch": None, "n": 0, "consults": 0, "wall": 0.0}
            out.append(a)
        a["t_close"], a["outcome"], a["cause"], a["first"] = r["t"], r["outcome"], r.get("cause"), r.get("first")
    return out


def _version(row):
    """Dispatch row -> (5, 5) from 'claude-opus-5-5' or 'claude-opus-5-5-20261120' (a release date is no version part); None without a versioned Claude id."""
    family = row["candidate"]["model"]
    m = re.search(rf"\b{re.escape(family)}-(\d{{1,2}}(?:-\d{{1,2}})*)(?!\d)", row.get("model_id") or "") if family in quota_parse.PRICE else None
    return tuple(map(int, m.group(1).split("-"))) if m else None


def current_versions(rows):
    """Claude family -> newest version recorded in its dispatch rows."""
    out = {}
    for r in rows:
        v = _version(r) if r["type"] == "dispatch" else None
        if v:
            out[r["candidate"]["model"]] = max(v, out.get(r["candidate"]["model"], v))
    return out


def current_attempts(rows):
    """Attempts of each Claude family's newest version. A dispatch without an id counts as the last version recorded before it, else the first after it. Other models, and a family with no recorded version, pass through."""
    latest, at = current_versions(rows), {}  # at: id(dispatch row) -> version
    for seq in (rows, reversed(rows)):  # forward fills from the row before; backward only what is still open (rows before the first id)
        last = {}
        for r in seq:
            if r["type"] == "dispatch":
                family = r["candidate"]["model"]
                last[family] = at.get(id(r)) or _version(r) or last.get(family)
                at[id(r)] = last[family]
    return [a for a in attempts(rows) if at.get(id(a["dispatch"])) == latest.get(a["candidate"]["model"])]


def open_attempts(rows, project=None):
    """Open attempts; project given -> only that project's (LEGACY = the rows without one)."""
    return [a for a in attempts(rows) if a["outcome"] is None and project in (None, a["project"])]


NOTE_ENDS = ("done", "abandoned")  # outcomes that end a task, so its state note goes; fail: the task continues


def live_tasks(project, rows):
    """Tasks of the project with an open attempt or a running ledger dispatch: their state note is in use. A project without a ledger records no completion: open attempts alone decide."""
    ledger = [] if project == LEGACY else read_ledger(ledger_path(Path(project) / "docs"))
    return {a["task"] for a in open_attempts(rows, project)} | {r.get("task") for r in running_dispatches(ledger).values()}


def last_outcome(project, task, rows):
    """The task's latest outcome in the project; None = none recorded."""
    return next((r["outcome"] for r in reversed(rows) if r["type"] == "outcome" and r["task"] == task and proj_key(r) == project), None)


def drop_notes(project, tasks, state=None):
    """Delete the state note of each task that ended (module docstring). A note that cannot be deleted (open in another program) is named on stderr and stays a leftover: the row this follows is already written."""
    if project == LEGACY:
        return
    rows = read_rows(state)[0]
    live = live_tasks(project, rows)
    for task in sorted(set(tasks) - live):
        if last_outcome(project, task, rows) not in NOTE_ENDS:
            continue
        try:
            os.remove(_paths.state_note_path(project, task, state))
        except (FileNotFoundError, ValueError):  # ValueError: the task is no file name, so it never had a note
            pass
        except OSError as e:
            print(f"state note of {task} not deleted: {e}", file=sys.stderr)


def leftover_notes(project, state=None):
    """-> [(task, last outcome | None)] of the project's state notes whose task is not live, by name."""
    try:
        names = os.listdir(os.path.dirname(_paths.state_note_path(project, "x", state)))
    except FileNotFoundError:
        return []
    rows = read_rows(state)[0]
    live = live_tasks(project, rows)
    return [(t, last_outcome(project, t, rows)) for t in sorted(n[:-3] for n in names if n.endswith(".md")) if t not in live]


def close_landed(project, tasks, state=None, t=None):
    """One landed item's candidate tasks -> closes the sole one-dispatch open attempt as done; ambiguous (several open tasks or attempts) or multi-dispatch attempts stay open with their record instruction. -> (closed attempts, task -> instruction)."""
    opens = [a for a in open_attempts(read_rows(state)[0], project) if a["task"] in tasks]
    grouped = collections.defaultdict(list)
    for attempt in opens:
        grouped[attempt["task"]].append(attempt)
    closed, left = [], {}
    if len(grouped) > 1:
        for task in grouped:
            left[task] = "several open tasks: record done or fail --cause"
    else:
        for task, task_attempts in grouped.items():
            if len(task_attempts) > 1:
                left[task] = "several open attempts: record --candidate"
            elif task_attempts[0]["n"] != 1:
                left[task] = f"{task_attempts[0]['n']} rounds: record done or fail --cause"
            else:
                closed.append(task_attempts[0])
    if closed:
        now = time.time() if t is None else t
        append([outcome_row(now, a["task"], a["candidate"], "done", project=None if project == LEGACY else project) for a in closed], state)
        drop_notes(project, {a["task"] for a in closed}, state)
    return closed, dict(sorted(left.items()))


def caller_project(arg):
    """--project value -> project key: '?' -> LEGACY; a path -> project_key(path); None -> the cwd's. ValueError outside a project root."""
    if arg == LEGACY:
        return LEGACY
    where = arg or os.getcwd()
    p = project_key(where)
    if p is None:
        raise _refusal(where)
    return p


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


def cmd_hook(a):
    """stdin: one JSON object (hook_row's input, UTF-8 bytes) -> its dispatch row appended; prints nothing."""
    try:
        d = json.loads(sys.stdin.buffer.read().decode("utf-8"))  # bytes: piped stdin takes the locale encoding (the ANSI code page on most Windows machines), a brief can hold any character
    except ValueError as e:
        raise ValueError(f"hook input: not JSON ({e})")
    if not isinstance(d, dict):
        raise ValueError("hook input: want one JSON object")
    append([hook_row(d, a.state)], a.state)


def cmd_report(a):
    """Dispatch ids -> append their report rows; no match or an existing report -> nothing."""
    proj = caller_project(a.project)
    rows = read_rows(a.state)[0]
    now = time.time()
    out, seen, tasks = [], set(), set()
    for id in a.ids:
        _id(id)
        if id in seen:
            continue
        seen.add(id)
        dispatches = [r for r in rows if r["type"] == "dispatch" and r.get("id") == id and proj_key(r) == proj]
        if not dispatches:
            continue
        identities = {(r["task"], cand_str(r["candidate"])) for r in dispatches}
        if len(identities) != 1:
            raise ValueError(f"dispatch id {id!r} names more than one routing attempt in project {proj}")
        task, candidate_text = next(iter(identities))
        tasks.add(task)
        existing = [r for r in rows if r["type"] == "report" and r["id"] == id and proj_key(r) == proj]
        if existing:
            if any(r["task"] != task or cand_str(r["candidate"]) != candidate_text for r in existing):
                raise ValueError(f"report id {id!r} does not match its dispatch in project {proj}")
            continue
        dispatch = dispatches[0]
        out.append(report_row(now, dispatch["task"], dispatch["candidate"], id, project=None if proj == LEGACY else proj))
    if out:
        append(out, a.state)
    drop_notes(proj, tasks, a.state)


def _attempt_candidate(a, proj):
    """The attempt a command names: --candidate, else the task's only open attempt in proj. None = none open and --if-open (write nothing)."""
    if a.candidate is not None:
        return a.candidate
    mine = [x for x in open_attempts(read_rows(a.state)[0], proj) if x["task"] == a.task]
    if not mine and a.if_open:
        return None
    if len(mine) != 1:
        raise ValueError(f"{len(mine)} open attempts for {a.task} in project {proj}: pass --candidate (audit lists them)")
    return mine[0]["candidate"]


def cmd_outcome(a):
    proj = caller_project(a.project)
    cand = _attempt_candidate(a, proj)
    if cand is None:
        return
    row = outcome_row(time.time(), a.task, cand, a.outcome, project=None if proj == LEGACY else proj, cause=a.cause)
    append([row], a.state)
    drop_notes(proj, {a.task}, a.state)
    detail = f" cause {row['cause']}" if "cause" in row else (" first" if row.get("first") else "")
    print(f"outcome {row['task']} {row['outcome']}{detail} {cand_str(row['candidate'])}")


def cmd_consult(a):
    proj = caller_project(a.project)
    cand = _attempt_candidate(a, proj)
    if cand is None:
        return
    row = consult_row(time.time(), a.task, cand, a.by, project=None if proj == LEGACY else proj)
    append([row], a.state)
    print(f"consult {row['task']} {row['by']} {cand_str(row['candidate'])}")


def cmd_show(a):
    rows, bad = read_rows(a.state)
    got = [x for x in attempts(rows) if a.task in (None, x["task"])]
    for x in got:
        joined = pick_for_dispatch(rows, x["dispatch"]) if x["dispatch"] else None
        picked = "" if joined is None else ("  pick none" if joined["pick"] is None else f"  pick {cand_str(joined['pick'])} P {joined['P']:.2f} room {joined['room']:.2f}")
        outcome = x["outcome"] or "open"
        if outcome == "fail":
            outcome += f"/{x['cause']}"
        elif outcome == "done":
            outcome += "/first" if x["first"] else "/old"
        print(f"{x['task']:<26} {(x['kind'] or '-'):<10} {_when(x['t_open'])}  {outcome:<12} n {x['n']}  {cand_str(x['candidate'])}{picked}")
    if not got:
        print("no attempts")
    if bad:
        print(f"{bad} line(s) not a v1 routing row, skipped", file=sys.stderr)


def cmd_audit(a):
    proj = None if a.all else caller_project(a.project)
    rows, bad = read_rows(a.state)
    opens = open_attempts(rows, proj)
    where = "all projects" if proj is None else f"project {proj}"
    if not opens:
        print(f"no open attempts ({where})")
    else:
        print(f"{len(opens)} open attempt(s), {where}; clear one: outcome TASK --outcome abandoned (add --candidate when the task has several; --project for another project's)")
        for x in audit(opens, worker_activity(min(y["t_open"] for y in opens))):
            last = "-" if x["last"] is None else _when(x["last"])
            print(f"{x['task']:<26} {(x['kind'] or '-'):<10} dispatched {_when(x['t_open'])}  worker last active {last}  {cand_str(x['candidate'])}" + ("" if proj else f"  {x['project']}"))
    if bad:
        print(f"{bad} line(s) not a v1 routing row, skipped", file=sys.stderr)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--state", help="state root (default ~/.agent-pm-kit); the log is <state>/routing/log.jsonl")
    sub = ap.add_subparsers(dest="cmd", required=True)
    h = sub.add_parser("hook", help="append the dispatch row of one hook input (JSON object on stdin, from dispatch-log.ts)")
    h.set_defaults(run=cmd_hook)
    r = sub.add_parser("report", help="append report rows for dispatched worker ids; no matching dispatch -> write nothing")
    r.add_argument("ids", nargs="+", help="Agent agentId or delegate_task taskId")
    r.add_argument("--project", help="project dir whose dispatch this reports (default: current dir's project root); '?' = rows without a project")
    r.set_defaults(run=cmd_report)
    o = sub.add_parser("outcome", help="append an outcome row: done = first-time pass; fail = not a first-time pass (cause required)")
    o.add_argument("task", help="task name")
    o.add_argument("--outcome", required=True, choices=OUTCOMES)
    o.add_argument("--cause", choices=CAUSES, help="required for fail: model, brief, or outside")
    o.add_argument("--candidate", help="attempt candidate 'model effort harness @budget' (default: the task's only open attempt in the project)")
    o.add_argument("--if-open", action="store_true", help="no open attempt for the task -> write nothing, exit 0 (the dispatch hook's cancel: the dispatch may have had no Kind: line)")
    o.add_argument("--project", help="project dir whose attempt this closes (default: the current dir's project root); '?' = rows without a project")
    o.set_defaults(run=cmd_outcome)
    c = sub.add_parser("consult", help="count a PM answer to a worker's question in an open attempt (no outcome, no text): by pm, or review for a review worker's answer the PM relayed")
    c.add_argument("task", help="task name")
    c.add_argument("--by", default="pm", choices=BY)
    c.add_argument("--candidate", help="attempt candidate 'model effort harness @budget' (default: the task's only open attempt in the project)")
    c.add_argument("--if-open", action="store_true", help="no open attempt for the task -> write nothing, exit 0 (the dispatch hook: the dispatch may have had no Kind: line)")
    c.add_argument("--project", help="project dir whose attempt this counts for (default: the current dir's project root); '?' = rows without a project")
    c.set_defaults(run=cmd_consult)
    s = sub.add_parser("show", help="list attempts")
    s.add_argument("--task", help="only this task")
    s.set_defaults(run=cmd_show)
    u = sub.add_parser("audit", help="the project's open attempts with their worker's last activity")
    u.add_argument("--project", help="project dir (default: the current dir's project root); '?' = rows without a project")
    u.add_argument("--all", action="store_true", help="every project, '?' included")
    u.set_defaults(run=cmd_audit)
    a = ap.parse_args(argv)
    try:
        a.run(a)
    except (ValueError, TypeError) as e:  # TypeError: a hook input's t or a field of the wrong type
        ap.error(str(e))


if __name__ == "__main__":
    main()
