#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Exercise the state tools in throwaway projects, one leg per subject.

Each leg builds its own project in a temp directory and drives the real entry points (`uv run docs_*.py`, `git commit`): the failures guarded against live in the wiring.
Notes, languages, the commit gate, `tool_inventory`, `paper` and the tools that write or check documents are tested in the plugin's tests/cli/ (`test_notes.mjs`, `test_languages.mjs`, `test_docs_gate.mjs`, `test_docs_tools.mjs`, `test_docs_drift.mjs`, `test_docs_graph.mjs`, `test_docs_requests.mjs`).

Nothing outside the temp directory is read or written; the current project is untouched. One exception: a run first removes `project-docs-selftest-*`
temp dirs older than a day (a killed run cannot clean up after itself; `--keep` dirs go the same way).
A command or leg past its time bound is killed with its process tree and recorded as a failure naming it.

Default: read-only
"""

from __future__ import annotations

import argparse
import json
import locale
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from _project import MSG_KEY, PRIVATE, SESSION_ENVS, own_session

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS.parents[1] / "delegation-orchestrator" / "scripts"))
from _paths import TEST_LOAD_FACTOR, run_no_pipes  # noqa: E402

FAILURES: list[str] = []
VERBOSE = False
RUNNING: Path | None = None  # leg child: file holding the command last started, read by the parent when the leg times out
TEST_TRANSCRIPT_LOCK = threading.Lock()
TMP_PREFIX = "project-docs-selftest-"
STALE_TMP_S = 24 * 3600  # a temp dir this old has no live run: the slowest run seen took 40 min (the one killed 2026-12-08)

# Time bounds = slowest measured alone x TEST_LOAD_FACTOR. Measured 2026-12-08 with `-j 1`, Windows 11, 20 cpus. They end a hang; they are no performance gate.
CALL_ALONE_S = 7  # slowest single command: `docs_state.py show`, 6.7 s
LEG_ALONE_S = 21  # slowest leg: docs_show, 20.6 s
CALL_TIMEOUT_S = CALL_ALONE_S * TEST_LOAD_FACTOR
LEG_TIMEOUT_S = LEG_ALONE_S * TEST_LOAD_FACTOR


OLD_TS = "2000-01-01T00:00:00.000Z"  # a state written before every fixture commit: an open state over a landed commit stays an anomaly


def seed_test_messages(stdin: str | None, env: dict | None) -> None:
    """Give every rec fixture key a synthetic local typed-prompt record unless its transcript already defines that message id."""
    if not stdin:
        return
    try:
        messages = json.loads(stdin).get("msgs")
    except (ValueError, AttributeError):
        return
    if not isinstance(messages, dict):
        return
    home = (env or {}).get("USERPROFILE") or (env or {}).get("HOME") or os.environ.get("USERPROFILE") or os.environ.get("HOME")
    if not home:
        return
    session = own_session(env) or own_session() or ""
    root = Path(home) / ".claude" / "projects" / "selftest"
    grouped: dict[Path, list[tuple[str, str]]] = {}
    for key in messages:
        if not isinstance(key, str) or not MSG_KEY.fullmatch(key):
            continue
        prefix, message_id = key.split(".", 1)
        name = session if session.startswith(prefix) else prefix
        grouped.setdefault(root / f"{name}.jsonl", []).append((key, message_id))
    with TEST_TRANSCRIPT_LOCK:
        for path, keyed in grouped.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            existing = path.read_text(encoding="utf-8") if path.is_file() else ""
            known = set()
            for line in existing.splitlines():
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                attachment = row.get("attachment")
                ids = [row.get("uuid"), row.get("promptId"), attachment.get("source_uuid") if isinstance(attachment, dict) else None]
                known.update(i[:8] for i in ids if isinstance(i, str))
            stamp = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            additions = []
            for key, message_id in keyed:
                if message_id in known:
                    continue
                additions.append(json.dumps({"type": "user", "uuid": "11111111-1111-4111-8111-111111111111", "promptId": f"{message_id}-0000-4000-8000-000000000000",
                                             "promptSource": "sdk", "timestamp": stamp, "message": {"role": "user", "content": f"selftest manager message for {key}"}}))
                known.add(message_id)
            if additions:
                with path.open("a", encoding="utf-8", newline="\n") as f:
                    f.write("".join(line + "\n" for line in additions))


STATE_LINE = re.compile(r"^State:[ \t]*(.*?)[ \t]*$")
AWAY_MARK = re.compile(r"! AWAY (\d{4}-\d{2}-\d{2}): (\S.*?)[ \t]*$")
OPTIN = {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None}


def opt_in(private: Path) -> None:
    """The project opted in as `init` leaves it: the marker and the ledger's `optin` row (`rec` refuses without either)."""
    (private / ".project-docs").write_text("", encoding="utf-8")
    with open(private / ".ledger.jsonl", "a", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(OPTIN) + "\n")


def _marks(docs: Path, now: str) -> list[dict]:
    """Ledger rows for the `State:` (first per id'd section) and `! AWAY` lines of the live docs, ts = the line's docs-repo commit time (uncommitted: now)."""
    from _project import SECTION_HEAD, is_archived, now_iso

    def written(path: Path, no: int) -> str:
        r = subprocess.run(["git", "-C", str(path.parent), "blame", "--porcelain", "-L", f"{no},{no}", "--", path.name], capture_output=True, text=True, encoding="utf-8")
        m = re.search(r"^committer-time (\d+)$", r.stdout, re.M) if r.returncode == 0 and not r.stdout.startswith("0" * 40) else None
        return now_iso(datetime.fromtimestamp(int(m.group(1)), timezone.utc)) if m else now

    rows = []
    for path in sorted(docs.rglob("*.md")):
        rel = path.relative_to(docs).as_posix()
        if ".git" in path.parts or is_archived(rel):
            continue
        around: list[tuple[int, str | None]] = []  # open headings (level, section id)
        seen, fenced = set(), False
        for no, line in enumerate(path.read_text(encoding="utf-8").split("\n"), 1):
            if re.match(r"^ {0,3}(`{3,}|~{3,})", line):
                fenced = not fenced
            elif fenced:
                continue
            elif h := re.match(r"^(#{1,6})\s", line):
                m = SECTION_HEAD.match(line)
                around = [a for a in around if a[0] < len(h.group(1))] + [(len(h.group(1)), m["id"] if m else None)]
            else:
                sid = next((i for _, i in reversed(around) if i), None)
                node = f"{rel}#{sid}" if sid else rel
                if m := AWAY_MARK.search(line):
                    rows.append({"t": "away", "node": node, "date": m.group(1), "text": m.group(2), "ts": written(path, no), "session": None})
                elif (m := STATE_LINE.match(line)) and sid and sid not in seen:
                    seen.add(sid)
                    rows.append({"t": "state", "node": node, "value": m.group(1), "ts": written(path, no), "session": None})
    return rows


def seed_marks(docs: Path, ts: str | None = None) -> None:
    """Fixture shorthand: the docs under `docs` spell item state and away markers as `State:` / `! AWAY` lines (readable in the fixture), turned here into the ledger rows
    the tools read. The lines stay in the docs as prose; a row equal to the node's current mark is not appended, so a fixture re-seeds after editing a line."""
    from _project import now_iso
    ledger = docs / PRIVATE / ".ledger.jsonl"
    rows = [json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines() if x.strip()] if ledger.is_file() else []
    state = {r["node"]: r.get("value") for r in rows if r.get("t") == "state"}
    away = {(r["node"], r.get("date"), r.get("text")) for r in rows if r.get("t") == "away"}
    now = now_iso(datetime.now(timezone.utc))
    parsed = _marks(docs, now)
    new = [r for r in parsed if (r["t"] == "state" and state.get(r["node"]) != r["value"]) or (r["t"] == "away" and (r["node"], r["date"], r["text"]) not in away)]
    lines = {r["node"] for r in parsed if r["t"] == "state"}
    new += [{"t": "state", "node": n, "value": None, "ts": now, "session": None} for n, v in state.items() if v is not None and n not in lines]  # a line the fixture deleted
    for r in new if ts else []:
        r["ts"] = ts  # `ts`: every new row's time
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with open(ledger, "a", encoding="utf-8", newline="\n") as f:
        f.write("".join(json.dumps(r) + "\n" for r in new))


def write_session(session: str, *message_ids: str, project: str = "selftest") -> list[str]:
    """Write the local Claude transcript of `session` with one typed manager message per 8-hex id (none: one assistant record) -> their message keys."""
    path = Path(os.environ["HOME"]) / ".claude" / "projects" / project / f"{session}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    rows = [{"type": "user", "uuid": f"{i}-1111-4111-8111-111111111111", "promptId": f"{i}-0000-4000-8000-000000000000", "promptSource": "sdk",
             "timestamp": "2026-12-02T00:00:00.000Z", "message": {"role": "user", "content": f"message {i}"}} for i in message_ids]
    path.write_text("".join(json.dumps(r) + "\n" for r in rows or [{"type": "assistant", "message": {"role": "assistant", "content": []}}]), encoding="utf-8")
    return [f"{session[:8]}.{i}" for i in message_ids]


def bounded(args: list[str], cwd: Path | None = None, stdin: str | None = None, env: dict | None = None, encoding: str | None = None, timeout: float | None = None) -> subprocess.CompletedProcess:
    """The one way this suite starts a command: text in the locale encoding, stdin closed unless given (an inherited open one blocked a commit hook for 34 min),
    TimeoutExpired past `timeout` (CALL_TIMEOUT_S) with the whole tree killed (no pipes: a grandchild holding one would outlive the kill and block the read)."""
    enc = encoding or locale.getpreferredencoding(False)
    seed_test_messages(stdin, env)
    if RUNNING:
        RUNNING.write_text(f"{' '.join(map(str, args))} (cwd {cwd})", encoding="utf-8")
    data = None if stdin is None else stdin.replace("\n", os.linesep).encode(enc)
    timeout = timeout or CALL_TIMEOUT_S
    rc, out, err = run_no_pipes(args, timeout, data, encoding=enc, cwd=cwd, env=env)
    out, err = (t.replace("\r\n", "\n") for t in (out, err))
    if rc is None:
        raise subprocess.TimeoutExpired(args, timeout, out, err)
    return subprocess.CompletedProcess(args, rc, out, err)


def hung(what: str, e: subprocess.TimeoutExpired) -> str:
    """-> the failure line for a command bounded() killed."""
    return f"{what}: timeout after {e.timeout:g} s: {' '.join(map(str, e.cmd))}\n{(e.stderr or e.output or '')[-300:]}"


def run(args: list[str], cwd: Path, check: bool = False) -> subprocess.CompletedProcess:
    p = bounded(args, cwd)
    if VERBOSE:
        print(f"    $ {' '.join(args[:3])} ... -> {p.returncode}")
    if check and p.returncode != 0:
        raise SystemExit(f"setup command failed: {args}\n{p.stdout}\n{p.stderr}")
    return p


def tool(name: str, *args: str, cwd: Path) -> subprocess.CompletedProcess:
    return run(["uv", "run", str(TOOLS / name), *args], cwd)


def check(name: str, condition: bool, detail: str = "") -> None:
    print(f"  {'PASS' if condition else 'FAIL'}  {name}")
    if not condition:
        FAILURES.append(f"{name}{(': ' + detail) if detail else ''}")
        if detail:
            print(f"        {detail}")


def new_project(root: Path) -> None:
    """A minimal project: git, a package, one annotated function."""
    (root / "src" / "demo").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    run(["git", "init", "-q", "."], root, check=True)
    run(["git", "config", "user.email", "t@example.com"], root, check=True)
    run(["git", "config", "user.name", "t"], root, check=True)


def docs_state_leg(tmp: Path) -> None:
    """G3a gate (I2): item state and away markers come from ledger rows only -- latest `state` row per node wins, null deletes, a request is an item too,
    an `away` row with text null clears the node's markers; a `State:` / `! AWAY` line in a doc is prose. Rows naming no item and bad values are `show` anomalies."""
    print("\nstate: ledger `state` / `away` rows in the graph and in show anomalies")
    root = tmp / "state-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    new_project(root)
    (topic / "README.md").write_text("# Topic\n", encoding="utf-8")
    (topic / "a.md").write_text("# Plan\n\n## S1 Good\n\n## S2 Bad\n\n## S3 Dropped then cleared\n\n## S4 Prose only\nState: queued\n! AWAY 2026-12-01: prose -- not -- read\n\n"
                                "## S5 Away cleared\n", encoding="utf-8")
    t = f"{PRIVATE}/plan/topic/a.md"
    ts = "2026-12-05T00:00:00.000Z"
    rows = [{"t": "req", "id": "req:1", "ts": ts, "msg": "a1b2c3d4.00000001", "text": "a request"},
            {"t": "state", "node": f"{t}#S1", "value": "held P0 probe", "ts": ts}, {"t": "state", "node": f"{t}#S1", "value": "queued", "ts": "2026-12-06T00:00:00.000Z"},
            {"t": "state", "node": f"{t}#S2", "value": "waiting", "ts": ts},
            {"t": "state", "node": f"{t}#S3", "value": "dropped 2026-12-05 no", "ts": ts}, {"t": "state", "node": f"{t}#S3", "value": None, "ts": ts},
            {"t": "state", "node": "req:1", "value": "ask which?", "ts": ts},
            {"t": "state", "node": f"{t}#S9", "value": "queued", "ts": ts},
            {"t": "away", "node": t, "date": "2026-12-03", "text": "top -- why -- ev", "ts": ts},
            {"t": "away", "node": f"{t}#S5", "date": "2026-12-04", "text": "x -- y -- z", "ts": ts}, {"t": "away", "node": f"{t}#S5", "date": "2026-12-05", "text": None, "ts": ts},
            {"t": "away", "node": "req:1", "date": "2026-12-04", "text": "picked B -- cheaper -- R3", "ts": ts}]
    (root / "docs" / PRIVATE / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    g = json.loads(tool("docs_graph.py", "json", cwd=root).stdout)
    nodes = {n["id"]: n for n in g["nodes"]}
    state = {i.removeprefix(f"{t}#"): (n["item_state"], n["item_state_at"]) for i, n in nodes.items() if "item_state" in n}
    check("graph: item state = the latest row per node as written, null deletes, a request is an item, a doc line is prose", state == {
        "S1": ("queued", "2026-12-06T00:00:00.000Z"), "S2": ("waiting", ts), "req:1": ("ask which?", ts)}, str(state))
    away = {i.removeprefix(f"{t}#") if i != t else "": n["away"] for i, n in nodes.items() if "away" in n}
    check("graph: away rows on doc, section and request nodes; a null row clears the node; a doc marker is prose", away == {
        "": [{"date": "2026-12-03", "text": "top -- why -- ev"}], "req:1": [{"date": "2026-12-04", "text": "picked B -- cheaper -- R3"}]}, str(away))
    p = tool("docs_state.py", "show", "--filter", "anomaly", "--filter", "away", "--filter", "ask", cwd=root)
    check("show: a state row naming no item and a value outside the grammar are anomalies; away and ask list the request", p.stdout.splitlines() == [
        "! no default branch (origin/HEAD, main, master all absent): landing not judged",
        f"! {t}#S2: state `waiting`: unknown state `waiting`; known: queued, held, ask, manager, dropped",
        f"! {t}#S9: state row names no section or request of the graph",
        f"! {t}#S1: state `queued` in a doc that is not a live plan (no kind): `next` never lists it; move the item into a plan",
        "ask req:1 which?",
        "away plan/topic/a.md 2026-12-03 top -- why -- ev",
        "away req:1 2026-12-04 picked B -- cheaper -- R3"], p.stdout + p.stderr)
    from _project import state_problem
    check("state grammar: queued bare, held/ask/manager need an argument, dropped needs date + why",
          [state_problem(v) is None for v in ("queued", "queued x", "held P0", "ask q?", "manager do it", "dropped 2026-12-05 why", "dropped why", "dropped 2026-12-05", "")]
          == [True, False, True, True, True, True, False, False, False])


def git_state_leg(tmp: Path) -> None:
    """G3b gate: `git_state` in a temp repo -- landed, review + branch, gone (gc'd), queued + landed join, origin/HEAD default + unpushed, no default branch, in-progress markers (per worktree)."""
    print("\ngit_state: landed / review / gone, worktrees, unpushed, in-progress markers")
    root = tmp / "gs-proj"
    (root / "docs" / PRIVATE).mkdir(parents=True)

    def repo(path: Path, branch: str) -> None:
        run(["git", "init", "-q", "-b", branch, "."], path, check=True)
        run(["git", "config", "user.email", "t@example.com"], path, check=True)
        run(["git", "config", "user.name", "t"], path, check=True)

    def commit(path: Path, name: str) -> str:
        (path / name).write_text(name, encoding="utf-8")
        run(["git", "add", name], path, check=True)
        run(["git", "commit", "-qm", name], path, check=True)
        return run(["git", "rev-parse", "HEAD"], path, check=True).stdout.strip()

    repo(root, "main")
    base = commit(root, "base")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    review = commit(root, "feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "checkout", "-qb", "lost"], root, check=True)
    lost = commit(root, "lost")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "branch", "-qD", "lost"], root, check=True)
    run(["git", "reflog", "expire", "--expire=now", "--all"], root, check=True)
    run(["git", "gc", "-q", "--prune=now"], root, check=True)
    landed = commit(root, "landed")
    wt = tmp / "gs-wt"
    run(["git", "worktree", "add", "-q", str(wt), "-b", "wtb"], root, check=True)
    check("setup: the deleted branch's commit is gone after gc", run(["git", "cat-file", "-e", f"{lost}^{{commit}}"], root).returncode != 0)

    cwd = os.getcwd()
    os.chdir(root)  # docs_links resolves ROOT at import: needs a project above the cwd
    try:
        import docs_graph as dg
    finally:
        os.chdir(cwd)
    L, R, X = "p.md#L", "p.md#R", "p.md#X"
    gs = dg.git_state(root, {L: landed, R: review, X: lost})
    check("git_state: sha on main -> landed; sha on an unmerged branch -> review + that branch; gc'd sha -> gone + anomaly", gs["default"] == "main" and gs["nodes"] == {
        L: {"sha": landed, "state": "landed", "branches": []},
        R: {"sha": review, "state": "review", "branches": ["feat"]},
        X: {"sha": lost, "state": "gone", "branches": []}} and gs["anomalies"] == [f"{X}: recorded commit {lost} is not in the repository"], str(gs))
    check("git_state: worktree list (main + linked), no upstream -> no unpushed, nothing in progress",
          sorted(w["branch"] for w in gs["worktrees"]) == ["main", "wtb"] and gs["unpushed"] == [] and gs["in_progress"] == [], str(gs))

    # V8e: a code root opened over WSL's UNC share lists worktrees added inside WSL as POSIX paths; they map onto the same share and distro.
    porcelain = "worktree //wsl.localhost/Distro/srv/repo\nHEAD aaa\nbranch refs/heads/main\n\nworktree /srv/wt-feat\nHEAD bbb\nbranch refs/heads/feat\n"
    real_git = dg.git
    dg.git = lambda _code, *args, **_kw: porcelain if args[:2] == ("worktree", "list") else None
    try:
        unc = dg._worktrees(Path(r"\\wsl.localhost\Distro\srv\repo"))
        legacy = dg._worktrees(Path(r"\\wsl$\Other\srv\repo"))
        plain = dg._worktrees(root)
    finally:
        dg.git = real_git
    check("WSL UNC root: a POSIX worktree path -> the root's share and distro; the main entry git already spelled for Windows stays",
          [w["path"] for w in unc] == ["//wsl.localhost/Distro/srv/repo", r"\\wsl.localhost\Distro\srv\wt-feat"], str(unc))
    check("WSL root in the \\\\wsl$ spelling keeps that spelling and its own distro", legacy[1]["path"] == r"\\wsl$\Other\srv\wt-feat", str(legacy))
    check("a root outside WSL's share: worktree paths unchanged", [w["path"] for w in plain] == ["//wsl.localhost/Distro/srv/repo", "/srv/wt-feat"], str(plain))

    os.chdir(root)
    try:
        import docs_state as ds
    finally:
        os.chdir(cwd)
    g = dg.Graph()
    for nid, st in ((L, "queued"), (R, "queued"), (X, "queued")):
        g.node(nid, "section", item_state=st)
    check("queued + landed -> anomaly; queued + review / gone -> none", ds.state_anomalies(g, gs) == [f"{L}: state `queued` but commit {landed} is on main"])
    # Every open state waits on something; a landed commit under any of them is a line nobody updated (a PM reported "blocked on a decision" for work merged a week before).
    for st, kw in (("held P0 probe", "held"), ("manager pick the cache layout", "manager"), ("ask keep the v1 format?", "ask")):
        g.node(L, "section", item_state=st)
        check(f"{kw} + landed -> one anomaly naming item and commit", ds.state_anomalies(g, gs) == [f"{L}: state `{kw}` but commit {landed} is on main"], str(ds.state_anomalies(g, gs)))
    g.nodes[L].pop("item_state")
    check("no State + landed -> no anomaly", ds.state_anomalies(g, gs) == [])
    pre = [{"t": "dispatch", "id": "old", "ts": "2026-12-04T00:00:00.000Z", "nodes": []}, {"t": "adopt", "ts": "2026-12-05T00:00:00.000Z"}, {"t": "optin", "ts": "2026-12-05T00:00:00.000Z", "session": None}, {"t": "dispatch", "id": "new", "ts": "2026-12-06T00:00:00.000Z", "nodes": []}]
    check("ledger anomalies judge dispatches from the optin row on only; an old `adopt` row is no row", ds.ledger_anomalies(g, pre) == ['-: dispatch new brief has no `Nodes:` line (clear: rec {"resolve": {"new": "<reason>"}})'], str(ds.ledger_anomalies(g, pre)))
    ctx = [{"t": "optin", "ts": "2026-12-05T00:00:00.000Z"}, {"t": "dispatch", "id": "d-ctx", "ts": "2026-12-06T00:00:00.000Z", "role": "researcher", "nodes": [L, "gone/renamed.py#Sym"]}]
    g.node(L, "section")
    check("running dispatch: a context node that no longer resolves is still a line", len(ds.ledger_anomalies(g, ctx)) == 1 and "names no file" in ds.ledger_anomalies(g, ctx)[0], str(ds.ledger_anomalies(g, ctx)))
    for st in ("completed", "cancelled"):
        done = ctx + [{"t": "report", "id": "d-ctx", "status": st}]
        check(f"{st} dispatch: context renamed after the hand-back / end -> no line", ds.ledger_anomalies(g, done) == [], str(ds.ledger_anomalies(g, done)))
    impl = [dict(r, role="implementer") if r["t"] == "dispatch" else r for r in ctx] + [{"t": "report", "id": "d-ctx", "status": "completed"}]
    check("handed-back implementer keeps the missing-commit check", len(ds.ledger_anomalies(g, impl)) == 1 and "no recorded commit" in ds.ledger_anomalies(g, impl)[0], str(ds.ledger_anomalies(g, impl)))
    g.nodes.pop(L, None)
    no_row = [r for r in pre if r["t"] != "optin"]
    check("ledger anomalies: no optin row, no dispatch judged", ds.ledger_anomalies(g, no_row) == [], str(ds.ledger_anomalies(g, no_row)))

    run(["git", "update-ref", "refs/remotes/origin/main", base], root, check=True)
    run(["git", "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], root, check=True)
    for key, value in (("remote.origin.url", "."), ("remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"), ("branch.main.remote", "origin"), ("branch.main.merge", "refs/heads/main")):
        run(["git", "config", key, value], root, check=True)
    gs = dg.git_state(root, {L: landed, "p.md#B": base})
    check("origin/HEAD is the default: a commit past origin/main -> review on main, the base -> landed; main is 1 ahead of its upstream",
          gs["default"] == "origin/main" and gs["nodes"] == {
              L: {"sha": landed, "state": "review", "branches": ["main", "wtb"]},
              "p.md#B": {"sha": base, "state": "landed", "branches": []}} and gs["unpushed"] == [{"branch": "main", "ahead": 1}], str(gs))

    (root / ".git" / "MERGE_HEAD").write_text(base + "\n", encoding="utf-8")
    check("MERGE_HEAD present -> in progress; the linked worktree has its own git dir and stays clear",
          dg.git_state(root, {})["in_progress"] == ["MERGE_HEAD"] and dg.git_state(wt, {})["in_progress"] == [])
    (root / ".git" / "rebase-merge").mkdir()
    check("rebase-merge dir adds its marker", dg.git_state(root, {})["in_progress"] == ["MERGE_HEAD", "rebase-merge"])

    odd = tmp / "gs-trunk"
    odd.mkdir()
    repo(odd, "trunk")
    only = commit(odd, "only")
    gs = dg.git_state(odd, {"p.md#T": only})
    check("no origin/HEAD, no main / master -> anomaly, existing sha not judged", gs["default"] is None and gs["nodes"] == {} and gs["anomalies"] == [
        "no default branch (origin/HEAD, main, master all absent): landing not judged"], str(gs))
    check("next line: the heading after its id, decoration and separator dropped; a bare id heading adds nothing",
          ds._heading_rest({"title": "**R10**: Fix the cap"}, "x.md#R10") == "Fix the cap" and ds._heading_rest({"title": "R10"}, "x.md#R10") == "")
    runner_leg(root, gs)


def _local_sh() -> str | None:
    """A POSIX sh on this host: PATH, else the one Git for Windows ships next to git (`Git/cmd/git.exe` -> `Git/bin/sh.exe` or `Git/usr/bin/sh.exe`)."""
    found = shutil.which("sh")
    if found or not shutil.which("git"):
        return found
    base = Path(shutil.which("git")).resolve().parents[1]
    return next((str(p) for p in (base / "bin" / "sh.exe", base / "usr" / "bin" / "sh.exe") if p.is_file()), None)


def framing_checks(co, where: str) -> None:
    """The coprocess frame carries any git answer byte-exact: NUL + past the 64 KiB pipe buffer, empty, stderr only, rc 1 vs 128, stdin and args sh would expand."""
    import threading as th

    blob, arg = b"a'b\n\n$(x) `y` \\ \xc3\xbc", "a\n'$HOME' \"q\" \\"
    cases = [
        (["head", "-c", "70000", "/dev/zero"], None, (0, b"\0" * 70000, b"")),
        (["printf", "%s", ""], None, (0, b"", b"")),
        (["sh", "-c", "echo e >&2; exit 1"], None, (1, b"", b"e\n")),
        (["sh", "-c", "exit 128"], None, (128, b"", b"")),
        (["cat"], blob, (0, blob, b"")),
        (["printf", "%s", arg], None, (0, arg.encode("utf-8"), b"")),
        (["exit", "3"], None, (3, b"", b"")),  # a builtin name runs in a subshell: the loop survives (next case)
        (["cd", "/"], None, (0, b"", b"")),
    ]
    got = [co.run(argv, stdin) for argv, stdin, _ in cases]
    bad = [(c[0], g) for c, g in zip(cases, got) if g != c[2]]
    check(f"coprocess frame byte-exact ({where}): NUL > 64 KiB, empty, stderr only, rc 1 / 128 / 3, stdin + args with quotes, $(), newlines; loop survives `exit`",
          not bad and co.dead is None, repr(bad)[:300])
    answers: dict[int, object] = {}
    threads = [th.Thread(target=lambda i=i: answers.__setitem__(i, co.run(["printf", "%s", str(i)]))) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    check(f"concurrent callers each get their own frame ({where})", answers == {i: (0, str(i).encode(), b"") for i in range(8)}, repr(answers)[:300])


def coprocess_leg() -> None:
    """R28-S2: one long-lived shell per distro carries the WSL tier's git calls. The shipped loop under a local sh; every way it can stop answering
    (closed, malformed, short, hung, pipe gone) -> one reason, later calls None, `_git_run` reruns per-call; then the real wsl.exe, gated by the probe."""
    import contextlib
    import io
    import time

    import _project as pj

    sh = _local_sh()
    check("a local POSIX sh runs the transport test", sh is not None, "no sh on PATH or beside git")
    if sh is None:
        return
    co = pj._Coprocess([sh, "-c", pj.COPROC_LOOP], deadline=CALL_TIMEOUT_S)  # a live shell: the product's COPROC_FRAME_S would turn a loaded host into "dead"
    try:
        framing_checks(co, "local sh")
    finally:
        co.proc.stdin.close()
        co.proc.wait()
    check("EOF on stdin ends the loop rc 0 (its temp dir trap runs)", co.proc.returncode == 0, str(co.proc.returncode))

    py = [sys.executable, "-c"]
    hang_s = 0.5  # the one wait this test pays: a fake that never answers is killed at its deadline
    slack_s = CALL_TIMEOUT_S  # interpreter start, kill and reap on a loaded host
    fakes = {  # fake coprocesses, one failure each; python, so kill() ends the pipe's only writer
        "output closed": "import sys; sys.stdin.readline()",
        "bad header": "import sys; sys.stdin.readline(); sys.stdout.buffer.write(b'W\\0S\\0L\\0\\n'); sys.stdout.flush()",
        "short frame (3 of 10 bytes)": "import sys; sys.stdin.readline(); sys.stdout.buffer.write(b'0 10 0\\nabc'); sys.stdout.flush()",
        f"no frame in {hang_s:g} s": "import sys, time; sys.stdin.readline(); time.sleep(60)",
    }
    for why, src in fakes.items():
        deadline = hang_s if why.startswith("no frame") else slack_s  # an answering fake fails by itself: its deadline is out of reach, so a slow interpreter start is not read as a hang
        fake = pj._Coprocess([*py, src], deadline=deadline)
        t0 = time.monotonic()
        try:
            fake.run(["git", "status"])
            raised = None
        except pj._CoprocDead as e:
            raised = str(e)
        took = time.monotonic() - t0
        check(f"coprocess stops answering -> _CoprocDead {why!r}, killed, later calls None (no hang: {took:.1f} s)",
              raised is not None and raised.startswith(why) and fake.run(["git", "status"]) is None and fake.proc.wait() is not None and took < deadline + slack_s, f"{raised!r} {took:.1f}s")
    gone = pj._Coprocess([*py, "pass"])
    gone.proc.wait()
    try:
        gone.run(["git", "status"])
        raised = None
    except pj._CoprocDead as e:
        raised = str(e)
    check("coprocess already exited -> _CoprocDead (pipe failed or output closed), stdin closed (no GC re-flush of the frame -> `Exception ignored ... OSError`)",
          raised is not None and (raised.startswith("pipe failed") or raised == "output closed") and gone.proc.stdin.closed, repr(raised))

    unc = r"\\wsl.localhost\Distro\repo"
    real_probe, real_run = pj._probe_wsl, subprocess.run
    calls: list[list[str]] = []
    co = pj._Coprocess([sh, "-c", pj.COPROC_LOOP], deadline=CALL_TIMEOUT_S)  # a live shell: the product's COPROC_FRAME_S would turn a loaded host into "dead"
    try:
        pj._PROBES.clear()
        pj._probe_wsl = lambda d: None
        pj._COPROCS["Distro"] = co
        pj.subprocess.run = lambda argv, **kw: calls.append(argv) or subprocess.CompletedProcess(argv, 0, b"per-call", b"")
        framed = pj._git_run(Path(unc), "--version")
        check("WSL root with a live coprocess -> the call goes through it (no subprocess.run), argv = git -C <posix> --no-optional-locks",
              calls == [] and framed.args == ["git", "-C", "/repo", "--no-optional-locks", "--version"] and isinstance(framed.returncode, int) and framed.stdout + framed.stderr,
              f"{calls} {framed.args} {framed.stdout[:40]!r}")
        co.proc.kill()
        co.proc.wait()
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            first, second = pj._git_run(Path(unc), "status"), pj._git_run(Path(unc), "status")
        check("coprocess died mid-run -> this and later calls run one wsl.exe each (`_git_argv`), one stderr line naming why",
              [c[:2] for c in calls] == [["wsl.exe", "-d"]] * 2 and first.stdout == second.stdout == b"per-call" and err.getvalue().count("\n") == 1 and "git coprocess wsl:Distro stopped" in err.getvalue(),
              f"{calls} {err.getvalue()!r}")
    finally:
        pj._probe_wsl, pj.subprocess.run = real_probe, real_run
        pj._PROBES.clear()
        pj._COPROCS.pop("Distro", None)

    try:  # real wsl.exe, gated by the same probe the product uses; prints which ran
        listed = bounded(["wsl.exe", "-l", "-q"], encoding="utf-16-le").stdout.split()
    except OSError:
        listed = []
    distro = listed[0] if listed else None
    why = pj._probe_wsl(distro) if distro else "no wsl.exe or no distro"
    if why is None:
        try:
            pj._COPROCS[distro].deadline = CALL_TIMEOUT_S
            framing_checks(pj._COPROCS[distro], "real wsl.exe")
        finally:
            live = pj._COPROCS.pop(distro)
            live.proc.stdin.close()
            live.proc.wait()
            pj._PROBES.clear()
    print(f"  real wsl.exe coprocess: {'ran' if why is None else f'skipped ({why})'}")


def runner_leg(root: Path, gs: dict) -> None:
    """R28: git runs where the files live. Tier by probe (stubbed, counted: the guard is shown to fire both ways), paths across the seam, the fallback line."""
    import _project as pj
    import docs_graph as dg
    import docs_state as ds

    check("a plain checkout runs host git, recorded", gs["runner"] == {"name": "host", "fallback": None}, str(gs["runner"]))
    unc, legacy = r"\\wsl.localhost\Distro\a b\ü", r"\\wsl$\Other\srv"
    check("to_runner: share -> distro POSIX path (spaces, non-ASCII kept); share root -> /; other paths unchanged",
          [pj.to_runner(unc), pj.to_runner(legacy), pj.to_runner("//wsl.localhost/Distro"), pj.to_runner(str(root))] == ["/a b/ü", "/srv", "/", str(root)])
    check("to_host(to_runner(p)) == p in either spelling; a POSIX path under a non-WSL root, or a UNC path, unchanged",
          pj.to_host(unc, pj.to_runner(unc)) == unc and pj.to_host(legacy, pj.to_runner(legacy)) == legacy
          and pj.to_host(root, "/srv/x") == "/srv/x" and pj.to_host(unc, "//host/s") == "//host/s")
    real_probe, calls = pj._probe_wsl, []
    try:
        for answer in (None, "rc -1: WSL_E_DISTRO_NOT_FOUND"):
            pj._PROBES.clear()
            pj._probe_wsl = lambda d, a=answer: calls.append(d) or a
            argv, again = pj._git_argv(Path(unc), "status"), pj._git_argv(Path(unc + r"\sub"), "status")
            if answer is None:
                check("WSL root + probe ok -> wsl.exe --exec git, POSIX -C, no safe.directory, --no-optional-locks",
                      argv == ["wsl.exe", "-d", "Distro", "--exec", "git", "-C", "/a b/ü", "--no-optional-locks", "status"] and pj.git_runner(unc) == ("wsl:Distro", None), str(argv))
            else:
                check("WSL root + probe failed -> host argv with safe.directory, reason recorded",
                      argv[:2] == ["git", "-C"] and f"safe.directory={Path(unc)}" in argv and pj.git_runner(unc) == ("host", answer), str(argv))
            check("probe memoized per distro per process (one call for two roots on one share)", calls == ["Distro"], str(calls))
            calls.clear()
        host = pj._git_argv(root, "status")
        check("non-WSL root -> host argv, probe never asked", host[:2] == ["git", "-C"] and "--no-optional-locks" in host and calls == [], str(calls))
    finally:
        pj._probe_wsl = real_probe
        pj._PROBES.clear()
    missing = pj._probe_wsl("NoSuchDistro-selftest")  # real wsl.exe: rc -1 + UTF-16 text; no wsl.exe: OSError. Either -> not None
    check("real probe of a missing distro -> refused with a reason (rc + text checked, not error parsing)", isinstance(missing, str) and missing, repr(missing))
    fb = {**gs, "worktrees": gs["worktrees"][:1], "unpushed": [], "in_progress": [], "runner": {"name": "host", "fallback": "rc -1"}}
    lines = ds.derive(dg.Graph(), fb, [])[0]["git"]
    check("WSL root fell back -> one git line first naming the reason; host / wsl runners print none",
          lines == ["git runner host: wsl.exe probe failed (rc -1); worktree dirty may be false (symlinks, autocrlf)"]
          and ds.derive(dg.Graph(), {**fb, "runner": {"name": "wsl:D", "fallback": None}}, [])[0]["git"] == [], str(lines))


def docs_show_leg(tmp: Path) -> None:
    """G3d gate: `docs_state.py show` -- every group's line shape, per-plan / total / report caps with their `(+N: ...)` lines, `--filter` / `--plan` / `--max-chars` / `--json`, and `--clean` exit codes."""
    print("\nshow: groups, caps, overflow lines, --clean")
    root = tmp / "show-proj"
    agent = root / "docs" / PRIVATE
    (agent / "plan" / "topic").mkdir(parents=True)
    (agent / "report").mkdir()
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    for cmd in (["git", "init", "-q", "-b", "main", "."], ["git", "config", "user.email", "t@example.com"], ["git", "config", "user.name", "t"]):
        run(cmd, root, check=True)

    def commit(name: str, text: str | None = None) -> str:
        (root / name).write_text(text or name, encoding="utf-8")
        run(["git", "add", name], root, check=True)
        run(["git", "commit", "-qm", name], root, check=True)
        return run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()

    main_sha = commit("base")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    feat_sha = commit("feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "worktree", "add", "-q", str(tmp / "wt-feat"), "feat"], root, check=True)
    run(["git", "worktree", "add", "-q", "-b", "done", str(tmp / "wt-done"), "main"], root, check=True)

    P = "plan/topic/p.md"
    N = f"{PRIVATE}/{P}"
    plan_lines = ["---", "kind: plan", "one_line: demo plan", "status: live", "---", "", "# P", ""]
    for sid, title, body in (("S1", "First", "State: queued"), ("S2", "Second", "State: queued"), ("S10", "Tenth", "State: queued"), ("S3", "Held", "State: held waiting for X"),
                             ("S4", "Ask", "State: ask which option?"), ("S5", "Manager", "State: manager approve the merge"), ("S8", "Landed", "State: queued"),
                             ("S9", "Held with commit", "State: held review owed"), ("S11", "Review", "body"), ("S12", "Gone", "body"), ("S13", "Thirteenth", "State: queued"),
                             ("D1", "Decision", "! AWAY 2026-12-01: chose A -- manager away -- test\nCites (req:3) and `req:99`.")):  # citations are references only; req:3 is closed by a ledger row below
        plan_lines += [f"## {sid} {title}", body, ""]
    (agent / P).write_text("\n".join(plan_lines), encoding="utf-8")
    cite_line = "\n".join(plan_lines).split("\n").index("Cites (req:3) and `req:99`.") + 1
    for name, titles, extra in (("q", ["Q1", "Q2", "Q3", "Q4", "Q5"], ["relations:", "  - {type: after, to: r.md}"]), ("r", ["T1", "T2", "T3", "T4"], [])):
        body = ["---", "kind: plan", f"one_line: plan {name}", "status: live", *extra, "---", "", f"# {name}", ""]
        for t in titles:
            body += [f"## {t} Item {t}", "State: queued", ""]
        (agent / "plan" / "topic" / f"{name}.md").write_text("\n".join(body), encoding="utf-8")
    for n in range(1, 8):  # kind derived from report/; R1 is queued (older than the 5 newest: the report cap would hide it), the rest have no State yet
        state = "State: queued\n" if n == 1 else ""
        (agent / "report" / f"R{n}.md").write_text(f"---\none_line: finding {n}\n---\n\n## R{n} finding\n{state}", encoding="utf-8")
    (agent / "report" / "R0.md").write_text("---\none_line: closed one\n---\n\n## R0 closed\nState: dropped 2026-12-01 fixed\n", encoding="utf-8")  # closed State: not listed
    (agent / "archive" / "report").mkdir(parents=True)
    (agent / "archive" / "report" / "R9.md").write_text("---\none_line: done one\n---\n\n## R9 done\n", encoding="utf-8")  # done = archived: not listed
    (agent / "report" / "R8.md").write_text("---\none_line: asked finding\n---\n\n## R8 asked\nState: ask which way?\n", encoding="utf-8")  # open State listed in ask: not again in report

    gone = "0" * 40
    ledger_rows = [
        {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
        {"t": "req", "id": "req:1", "text": "review me", "msg": "a1b2c3d4.00000001"},
        {"t": "req", "id": "req:2", "text": "open one", "msg": "a1b2c3d4.00000001", "at": f"{N}#D1"},
        {"t": "req", "id": "req:3", "text": "closed by ledger", "msg": "a1b2c3d4.00000001"},
        {"t": "close", "node": "req:3", "reason": "done"},
        {"t": "msg", "key": "a1b2c3d4.00000001", "reqs": ["req:1", "req:2", "req:3"]},
        {"t": "dispatch", "id": "agent-run", "role": "implementer", "nodes": [f"{P}#S2"], "task": "build thing", "model": "sonnet"},
        {"t": "dispatch", "id": "agent-nonode", "task": "no nodes"},
        {"t": "dispatch", "id": "agent-done", "role": "implementer", "nodes": [f"{P}#S11"], "task": "t"},
        {"t": "dispatch", "id": "agent-bad", "role": "implementer", "nodes": [f"{P}#S13"], "task": "t"},
        {"t": "report", "id": "agent-done", "status": "completed"},
        {"t": "report", "id": "agent-bad", "status": "completed"},
        {"t": "commit", "node": f"{N}#S8", "sha": main_sha},
        {"t": "commit", "node": f"{N}#S9", "sha": feat_sha},
        {"t": "commit", "node": f"{N}#S11", "sha": feat_sha},
        {"t": "commit", "node": f"{N}#S12", "sha": gone},
        {"t": "commit", "node": "req:1", "sha": feat_sha},
    ]
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in ledger_rows), encoding="utf-8")
    seed_marks(agent.parent, ts=OLD_TS)

    f7 = feat_sha[:7]
    expected = [
        f"! {N}#S12: recorded commit {gone} is not in the repository",
        f"! {N}#S8: state `queued` but commit {main_sha} is on main",
        "! -: dispatch agent-nonode brief has no `Nodes:` line (clear: rec {\"resolve\": {\"agent-nonode\": \"<reason>\"}})",
        f"! {N}#S13: dispatch agent-bad implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"agent-bad\": \"<reason>\"}}}})",
        f"! {N}:{cite_line}: cites `req:99`: no such request in the ledger",
        f"running {P}#S2 implementer agent-run build thing sonnet",
        "running - implementer agent-nonode no nodes",
        f"review {P}#S11 {f7} feat",
        f"review req:1 {f7} feat",
        f'request req:2 open @{P}#D1 "open one"',
        f"held {P}#S3 waiting for X",
        f"held {P}#S9 review owed ({f7} on feat)",
        f"ask {P}#S4 which option?",
        "ask report/R8.md#R8 which way?",
        f"manager {P}#S5 approve the merge",
        f"away {P}#D1 2026-12-01 chose A -- manager away -- test",
        f"next {P}#S1 First", f"next {P}#S10 Tenth", f"next {P}#S13 Thirteenth",
        "next plan/topic/r.md#T1 Item T1", "next plan/topic/r.md#T2 Item T2", "next plan/topic/r.md#T3 Item T3",
        "next plan/topic/q.md#Q1 Item Q1", "next plan/topic/q.md#Q2 Item Q2",
        "(+5: docs_state.py show --filter next)",
        "report report/R7.md finding 7", "report report/R6.md finding 6", "report report/R5.md finding 5", "report report/R4.md finding 4", "report report/R3.md finding 3",
        "(+1: docs_state.py show --filter report)",
    ]
    p = tool("docs_state.py", "show", cwd=root)
    got = p.stdout.splitlines()
    worktrees = got[len(expected):]
    check("show: every group in order -- anomaly (gone sha, queued+landed, no Nodes, implementer w/o commit, unknown req:), running, review, request, held, ask, manager, away, "
          "next (3 per plan, 8 in all, plan order by `after`, the heading after its id), report (5 newest; no State or an open one no other group shows; dropped, archived, held/ask/manager and queued excluded) with `(+N: ...)` lines", p.returncode == 0 and got[:len(expected)] == expected, "\n".join(got) + p.stderr)
    check("show: git group lists the linked worktrees (unmerged branch, removable merged one), not the main one",
          sorted((w.split()[2], w.split()[-1]) for w in worktrees) == [("done", "removable"), ("feat", "unmerged")] and all(w.startswith("git worktree ") for w in worktrees), str(worktrees))  # git's list order is its own
    check("show: default output fits 6000 chars", len(p.stdout) <= 6000, str(len(p.stdout)))

    p = tool("docs_state.py", "show", "--filter", "request", "--filter", "next", cwd=root)
    out = p.stdout.splitlines()
    check("--filter: only the named groups, uncapped (3 + 4 + 5 plan items + 1 queued report = 13 `next` lines, no overflow line)",
          out[0].startswith("request req:2") and [ln.split()[0] for ln in out[1:]] == ["next"] * 13 and "(+" not in p.stdout, p.stdout)
    # A queued item homed in report/ (no fitting plan) is queue, not a finding: under the report group's 5-newest cap, 24 of them were listed nowhere in one migration.
    check("--filter next: a queued report older than the 5 newest is listed in `next`, after the plans, never in `report`",
          out[-1] == "next report/R1.md#R1 finding" and "report/R1.md" not in tool("docs_state.py", "show", "--filter", "report", cwd=root).stdout, p.stdout)
    p = tool("docs_state.py", "show", "--plan", "plan/topic/q.md", cwd=root)
    check("--plan: that doc's items only, capped as usual, no git / report", p.stdout.splitlines() == [
        "next plan/topic/q.md#Q1 Item Q1", "next plan/topic/q.md#Q2 Item Q2", "next plan/topic/q.md#Q3 Item Q3", "(+2: docs_state.py show --filter next)"], p.stdout + p.stderr)

    # --max-chars: the tail goes first and every cut line is counted into its group's overflow line (shown + hidden is conserved)
    def totals(out: str) -> int:
        lines = out.splitlines()
        return sum(not ln.startswith("(+") for ln in lines) + sum(int(m.group(1)) for ln in lines if (m := re.match(r"\(\+(\d+): ", ln)))

    p = tool("docs_state.py", "show", "--max-chars", "700", cwd=root)
    last_group = p.stdout.splitlines()[-1]
    check("--max-chars 700: output within the bound, the tail group cut into `(+N: ...)`, lines + hidden conserved",
          len(p.stdout) <= 700 and last_group.startswith("(+") and "--filter" in last_group and totals(p.stdout) == totals("\n".join(got) + "\n"), f"{len(p.stdout)}\n{p.stdout}")
    p = tool("docs_state.py", "show", "--json", "--filter", "ask", cwd=root)
    check("--json: groups + hidden + git_runner", json.loads(p.stdout) == {"groups": {"ask": [f"ask {P}#S4 which option?", "ask report/R8.md#R8 which way?"]}, "hidden": {"ask": 0}, "git_runner": "host"}, p.stdout + p.stderr)

    # --clean: clean / unrecorded message / merge in progress, each shown to fire
    SHOW = "sess-show"
    key = write_session(SHOW, "00000001")[0]
    with (root / "docs" / PRIVATE / ".ledger.jsonl").open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "msg", "key": key, "session": SHOW, "ts": "2026-12-01T00:00:00.000Z", "reqs": None}) + "\n")
    p = tool("docs_state.py", "show", "--clean", "--session", SHOW, cwd=root)
    check("--clean, every message recorded -> `clean`, exit 0", p.returncode == 0 and p.stdout.strip() == "clean", p.stdout + p.stderr)
    p = tool("docs_state.py", "show", "--clean", cwd=root)
    check("--clean without --session -> exit 2, never `clean`", p.returncode == 2 and p.stdout == "" and "--clean needs --session" in p.stderr, p.stdout + p.stderr)
    run(["git", "checkout", "-qb", "c1"], root, check=True)
    commit("x.txt", "one")
    run(["git", "checkout", "-qb", "c2", "main"], root, check=True)
    commit("x.txt", "two")
    run(["git", "checkout", "-q", "c1"], root, check=True)
    merge = run(["git", "merge", "c2"], root)
    p = tool("docs_state.py", "show", "--clean", "--session", SHOW, cwd=root)
    shown = tool("docs_state.py", "show", "--filter", "git", cwd=root)
    check("--clean, merge in progress (conflicted `git merge`) -> exit 1 naming MERGE_HEAD; the git group lists it first",
          merge.returncode != 0 and p.returncode == 1 and p.stdout.strip() == "git operation in progress in the code root: MERGE_HEAD" and shown.stdout.splitlines()[0] == "git in-progress MERGE_HEAD",
          p.stdout + p.stderr + shown.stdout)
    run(["git", "merge", "--abort"], root, check=True)
    p = tool("docs_state.py", "show", "--clean", "--session", SHOW, cwd=root)
    check("--clean after the merge is aborted -> `clean`, exit 0", p.returncode == 0 and p.stdout.strip() == "clean", p.stdout + p.stderr)


def owed_leg(tmp: Path) -> None:
    """S3 gate: a landing lists the open requests its section cites (`rec` output and `show` group owed) until a ledger row names the request; a cite outside any id'd section lists nothing; archive candidates (one derivation) are held by an open item or a running dispatch and never an archived doc."""
    print("\nowed: dependents of a landing, archive candidates")
    root = tmp / "owed-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    for cmd in (["git", "init", "-q", "-b", "main", "."], ["git", "config", "user.email", "t@example.com"], ["git", "config", "user.name", "t"]):
        run(cmd, root, check=True)
    opt_in(root / "docs" / PRIVATE)
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def owed() -> list[str]:
        out = tool("docs_state.py", "show", "--filter", "owed", cwd=root).stdout.splitlines()
        return [] if out == ["no open state"] else out

    (root / "base").write_text("base", encoding="utf-8")
    run(["git", "add", "base"], root, check=True)
    run(["git", "commit", "-qm", "base"], root, check=True)
    sha = run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()
    p = rec({"msgs": {"a1b2c3d4.00000001": [{"text": "waits on the first section"}, {"text": "cited outside any section"}]}})
    check("owed: setup requests", p.returncode == 0, p.stdout + p.stderr)
    P, N = "plan/topic/p.md", f"{PRIVATE}/plan/topic/p.md"
    (topic / "p.md").write_text("---\nkind: plan\none_line: p\n---\n\n# Plan\n\nIntro cites req:2 outside any section.\n\n## S1 First\nUnblocks req:1.\n\n## S2 Second\nbody\n", encoding="utf-8")
    (root / "docs" / PRIVATE / "archive" / "plan" / "topic").mkdir(parents=True)
    (root / "docs" / PRIVATE / "archive" / "plan" / "topic" / "old.md").write_text("---\nkind: plan\none_line: old\n---\n\n# Old\n\n## A1 Done\nbody\n", encoding="utf-8")
    p = rec({"state": {f"{P}#S2": "queued"}, "commits": {f"{P}#S1": sha[:7]}})
    lines = p.stdout.splitlines()
    check("owed: rec landing S1 lists the open request it cites, then the count", f"owed req:1: {P}#S1 landed {sha[:7]}" in lines and lines[-1] == "owed: 1 (docs_state.py show --filter owed)"
          and not any("req:2" in ln and ln.startswith("owed ") for ln in lines), p.stdout + p.stderr)
    check("owed: show lists the same line; a plan with an open item (S2 queued) and an archived doc are no candidate", owed() == [f"owed req:1: {P}#S1 landed {sha[:7]}"], str(owed()))
    p = rec({"state": {"req:1": "queued"}})
    check("owed: a state row on the request clears it", p.returncode == 0 and owed() == [] and "owed:" not in p.stdout, p.stdout + p.stderr + str(owed()))
    p = rec({"state": {f"{P}#S2": None}})
    check("owed: nothing open in the plan -> `archive?` candidate", owed() == [f"archive? {N}: docs_move.py --archive {N}"], p.stdout + p.stderr + str(owed()))
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "dispatch", "id": "d1", "nodes": [f"{N}#S2"], "task": "t", "role": "implementer", "ts": "2999-01-01T00:00:00.000Z"}) + "\n")
    check("owed: a running dispatch on one of its nodes holds the plan", owed() == [], str(owed()))
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "report", "id": "d1", "status": "completed", "ts": "2999-01-01T00:00:01.000Z"}) + "\n")
    check("owed: the dispatch handed back -> candidate again", owed() == [f"archive? {N}: docs_move.py --archive {N}"], str(owed()))
    drift = tool("docs_drift.py", "--only", "plan-closed", cwd=root).stdout
    check("owed: drift plan-closed names the same candidate, not the archived doc", f"{N}: candidate" in drift and "old.md" not in drift, drift)
    (topic / "README.md").write_text("---\nkind: plan\none_line: topic index\n---\n\n# Topic\n", encoding="utf-8")
    (topic / "parent.md").write_text("---\nkind: plan\none_line: parent\n---\n\n# Parent\n", encoding="utf-8")
    (topic / "child.md").write_text("---\nkind: plan\nparent: parent.md\none_line: child\n---\n\n# Child\n\n## C1 Open\nbody\n", encoding="utf-8")
    (topic / "done.md").write_text("---\nkind: plan\none_line: done\n---\n\n# Done\n\n## D1 Done\nbody\n", encoding="utf-8")
    p = rec({"state": {"plan/topic/child.md#C1": "queued", "plan/topic/done.md#D1": "dropped 2026-12-01 superseded"}})
    check("owed: setup child/done state", p.returncode == 0, p.stdout + p.stderr)
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "req", "id": "req:9", "text": "anchored on p", "at": f"{N}#S1", "ts": "2999-01-01T00:00:02.000Z"}) + "\n")
    got = owed()
    check("owed: README with open child, parent with open child, and doc with open @req stay off; true candidate stays on",
          f"archive? {PRIVATE}/plan/topic/done.md: docs_move.py --archive {PRIVATE}/plan/topic/done.md" in got
          and all(f"{PRIVATE}/plan/topic/{name}" not in ln for name in ("README.md", "parent.md", "child.md", "p.md") for ln in got), str(got))
    drift2 = tool("docs_drift.py", "--only", "plan-closed", cwd=root).stdout
    check("owed: drift plan-closed matches the same filtered candidates",
          f"{PRIVATE}/plan/topic/done.md: candidate" in drift2
          and all(f"{PRIVATE}/plan/topic/{name}: candidate" not in drift2 for name in ("README.md", "parent.md", "p.md")), drift2)


def derived_landing_leg(tmp: Path) -> None:
    """V8b-2: landed judged from `commit` rows only (a dispatch's worktree branch derives nothing), `in use` worktrees, `Nodes:` comma normalisation, the undefined-node anomaly,
    and the landed-under-open-State anomaly gated on the State line's last write (docs repo commit time) vs the merge time. All times are fixed commit dates."""
    print("\nshow: commit-row landing, in-use worktrees, Nodes normalisation, State-write gate")
    root = tmp / "derived-proj"
    agent = root / "docs" / PRIVATE
    (agent / "plan" / "t").mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    (root / ".gitignore").write_text(f"docs/{PRIVATE}/\n", encoding="utf-8")
    D_TIP, D_WRITE0, D_MERGE, D_WRITE1 = "2026-01-01T00:00:00Z", "2026-01-01T12:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"  # tip < first State write < merge < rewrite

    def git_at(when: str, args: list[str], cwd: Path) -> str:
        env = {**os.environ, "GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when}
        p = bounded(["git", *args], cwd, env=env)
        if p.returncode != 0:
            raise SystemExit(f"setup command failed: git {args}\n{p.stderr}")
        return p.stdout.strip()

    for repo_dir in (root, agent):
        for cmd in (["init", "-q", "-b", "main", "."], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]):
            git_at(D_TIP, cmd, repo_dir)
    git_at(D_TIP, ["add", ".gitignore", "pyproject.toml"], root)
    git_at(D_TIP, ["commit", "-qm", "base"], root)
    base = git_at(D_TIP, ["rev-parse", "HEAD"], root)
    tips = {}
    for b in ("wa", "wb", "wc", "wd"):  # one commit each, dated before every State write
        git_at(D_TIP, ["checkout", "-qb", b, base], root)
        (root / f"{b}.txt").write_text(b, encoding="utf-8")
        git_at(D_TIP, ["add", f"{b}.txt"], root)
        git_at(D_TIP, ["commit", "-qm", b], root)
        tips[b] = git_at(D_TIP, ["rev-parse", "HEAD"], root)
    git_at(D_TIP, ["checkout", "-q", "main"], root)
    for b in ("wa", "wb"):
        git_at(D_MERGE, ["merge", "-q", "--no-ff", "-m", f"merge {b}", b], root)
    # dispatch rows record the worktrees through a directory link, `worktree list` prints the resolved path: CI's temp dirs differ the same way
    # (macOS /var -> /private/var, Windows RUNNER~1), and a normpath compare missed every one there while a local run passed
    real, alias = tmp / "dl-real", tmp / "dl-alias"
    real.mkdir()
    made = run(["cmd", "/c", "mklink", "/J", str(alias), str(real)], tmp) if os.name == "nt" else None
    if os.name != "nt":
        os.symlink(real, alias, target_is_directory=True)
    check("the worktree dir link exists", alias.is_dir() and os.path.realpath(alias) != os.path.normpath(alias), "" if made is None else made.stdout + made.stderr)
    wt_c, wt_e, wt_f = real / "dl-wt-c", real / "dl-wt-e", real / "dl-wt-f"
    git_at(D_MERGE, ["worktree", "add", "-q", str(wt_c), "wc"], root)
    git_at(D_MERGE, ["worktree", "add", "-q", "-b", "we", str(wt_e), "main"], root)  # fresh worktree of a running worker: clean, at main's HEAD
    git_at(D_MERGE, ["worktree", "add", "-q", "-b", "wf", str(wt_f), "main"], root)  # same shape, no dispatch: removable

    P = "plan/t/p.md"
    N = f"{PRIVATE}/{P}"

    def write_plan(a2_state: str) -> None:
        lines = ["---", "kind: plan", "one_line: derived landing plan", "status: live", "---", "", "# P", ""]
        for sid, state in (("A1", "manager verify on hardware"), ("A2", a2_state), ("A3", "queued"), ("A4", "queued"), ("A5", "queued")):
            lines += [f"## {sid} Item {sid}", f"State: {state}", ""]
        (agent / P).write_text("\n".join(lines), encoding="utf-8")

    write_plan("manager verify the release")
    git_at(D_WRITE0, ["add", P], agent)
    git_at(D_WRITE0, ["commit", "-qm", "plan"], agent)
    wt = lambda path: {"path": str(alias / path.relative_to(real)) if path.is_relative_to(real) else str(path)}  # noqa: E731
    ledger_rows = [
        OPTIN,
        {"t": "state", "node": f"{N}#A1", "value": None, "ts": OPTIN["ts"], "session": None},  # item state lives in the ledger: the fixture's `State:` lines are prose
        {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
        {"t": "dispatch", "id": "dA", "role": "implementer", "nodes": [f"{P}#A1"], "task": "a", "worktrees": [wt(root / "gone-a")]},
        {"t": "dispatch", "id": "dB", "role": "implementer", "nodes": [f"{P}#A2"], "task": "b", "worktrees": [wt(root / "gone-b")]},
        {"t": "dispatch", "id": "dC", "role": "implementer", "nodes": [f"{P}#A3"], "task": "c", "worktrees": [wt(wt_c)]},
        {"t": "dispatch", "id": "dD", "role": "implementer", "nodes": [f"{P}#A4"], "task": "d", "worktrees": [wt(root / "gone-d")]},
        {"t": "dispatch", "id": "dE", "role": "implementer", "nodes": [f"{P}#A5,", f"{P}#A1"], "task": "e", "worktrees": [wt(wt_e)]},  # pre-split row: trailing comma
        {"t": "dispatch", "id": "dF", "role": "researcher", "nodes": [f"{P}#Z9"], "task": "f"},
        {"t": "report", "id": "dA", "status": "completed"},
        {"t": "report", "id": "dB", "status": "completed"},
        {"t": "report", "id": "dD", "status": "completed"},
        *({"t": "commit", "node": f"{N}#{sid}", "sha": tips[b]} for sid, b in (("A1", "wa"), ("A2", "wb"))),
    ]
    (agent / ".project-docs").write_text("", encoding="utf-8")  # opted in: `rec` needs the marker
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in ledger_rows), encoding="utf-8")

    def show() -> list[str]:
        seed_marks(agent.parent)  # the ledger is rewritten between calls: re-seed; a row's ts = the line's docs-repo commit time, as the migration writes it
        p = tool("docs_state.py", "show", "--max-chars", "0", cwd=root)
        if p.returncode != 0:
            check("show runs", False, p.stderr)
        return p.stdout.splitlines()

    out = show()
    a1 = f"! {N}#A1: state `manager` but commit {tips['wa']} is on main"
    a2 = f"! {N}#A2: state `manager` but commit {tips['wb']} is on main"
    check("commit row of a merged branch -> landed: open State written before the merge -> anomaly (merge time judged, not the earlier tip time)", a1 in out and a2 in out, "\n".join(out))
    check("reported implementer with no commit row -> anomaly, merged-or-not branch alike; one with a row -> none",
          [ln for ln in out if "has no recorded commit" in ln] == [f"! {N}#A4: dispatch dD implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"dD\": \"<reason>\"}}}})"], "\n".join(out))
    check("dispatch branch with a commit, unmerged, running -> `running`, no review line", f"running {P}#A3 implementer dC c" in out and not any(ln.startswith(f"review {P}#A3") for ln in out), "\n".join(out))
    check("dispatch branch with a commit, unmerged, reported, no commit row -> no review line", not any(ln.startswith("review ") for ln in out), "\n".join(out))
    check("landed / running items are not `next`; the reported item with no commit row still is", [ln.split()[1] for ln in out if ln.startswith("next ")] == [f"{P}#A4"], "\n".join(out))
    check("pre-split ledger row `#A5,` -> normalised on read: running line names A5, no undefined-node anomaly for it", f"running {P}#A5 implementer dE e" in out and not any("#A5," in ln for ln in out), "\n".join(out))
    check("dispatch node no doc defines -> `!` anomaly naming node and dispatch", f"! {P}#Z9: dispatch dF names no id'd section or request (clear: rec {{\"resolve\": {{\"dF\": \"<reason>\"}}}})" in out, "\n".join(out))
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("worktree of a running dispatch -> `in use` (fresh at main's HEAD and unmerged alike); same shape with no dispatch -> removable",
          labels == {"dl-wt-c": "in use", "dl-wt-e": "in use", "dl-wt-f": "removable"}, str(labels))

    write_plan("manager verify the release on hardware")  # A2's State rewritten after the merge
    git_at(D_WRITE1, ["commit", "-qam", "revisit A2"], agent)
    out = show()
    check("State line rewritten after the landing -> its anomaly clears; the untouched one stays", a1 in out and a2 not in out, "\n".join(out))
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*ledger_rows, {"t": "report", "id": "dE", "status": "completed"}]), encoding="utf-8")
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("dispatch reported -> its worktree is no longer `in use` (clean, at main -> removable)", labels.get("dl-wt-e") == "removable", str(labels))

    # F12: T3 delegate_task returns before T3 adds the worktree -> the row (ledger 2026-12-06, task L3a-docs-review) holds isolation but no `worktrees`
    t3_row = {"ts": "2026-12-06T19:51:26.079Z", "t": "dispatch", "tool": "delegate_task", "id": "dG", "task": "L3a-docs-review", "role": "researcher",
              "nodes": [f"{P}#A3"], "model": "claude-haiku-5-5", "isolation": "worktree"}
    done_rows = [*ledger_rows, {"t": "report", "id": "dE", "status": "completed"}]

    def labels_with(*extra: dict) -> dict[str, str]:
        (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*done_rows, *extra]), encoding="utf-8")
        return {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in show() if ln.startswith("git worktree ")}
    labels = labels_with(t3_row)
    check("running worktree-isolated dispatch with no recorded worktree (T3 row, `ts` only) -> unrecorded worktrees born after it `in use`; one a dispatch row records (dE, reported) stays removable",
          labels == {"dl-wt-c": "in use", "dl-wt-e": "removable", "dl-wt-f": "in use"}, str(labels))
    labels = labels_with({**t3_row, "since": "2999-01-01T00:00:00.000Z"})  # `since` wins over `ts`: every worktree here was born before it
    check("worktrees born before the dispatch's `since` -> not claimed by it (dl-wt-f removable)", labels.get("dl-wt-f") == "removable", str(labels))
    labels = labels_with(t3_row, {"t": "report", "id": "dG", "status": "cancelled"})
    check("the T3 dispatch cancelled -> its worktree is judged like any other (removable)", labels.get("dl-wt-f") == "removable", str(labels))
    labels = labels_with({**t3_row, "isolation": "shared"})
    check("running dispatch without worktree isolation -> claims no worktree", labels.get("dl-wt-f") == "removable", str(labels))
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in done_rows), encoding="utf-8")

    # R10: a cancelled / closed dispatch ends without a hand-back -- not running, no review, no missing-commit anomaly; its worktree is judged like any other
    running_ids = lambda lines: [ln.split()[3] for ln in lines if ln.startswith("running ")]  # noqa: E731
    ended = [{"t": "report", "id": "dC", "status": "cancelled", "reason": "wrong account"}, {"t": "report", "id": "dE", "status": "killed"}]
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*ledger_rows, *ended]), encoding="utf-8")
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("cancelled / killed dispatch -> not running, no `no recorded commit` anomaly for it (dD's stays)",
          running_ids(out) == ["dF"] and [ln for ln in out if "has no recorded commit" in ln] == [f"! {N}#A4: dispatch dD implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"dD\": \"<reason>\"}}}})"], "\n".join(out))
    check("cancelled dispatch's worktrees: clean at main -> removable; a commit not merged -> unmerged", labels == {"dl-wt-c": "unmerged", "dl-wt-e": "removable", "dl-wt-f": "removable"}, str(labels))

    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in ledger_rows), encoding="utf-8")
    rec = lambda payload: bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))  # noqa: E731
    p = rec({"close": {"dX": "lost"}})
    check("rec close: an id no running dispatch has -> refused, nothing written", p.returncode == 2 and "close 'dX': no running dispatch" in p.stderr and len((agent / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()) == len(ledger_rows), p.stdout + p.stderr)
    p = rec({"close": {"dA": "done already"}})
    check("rec close: a reported dispatch -> refused", p.returncode == 2 and "close 'dA': no running dispatch" in p.stderr, p.stdout + p.stderr)
    p = rec({"close": {"dC": ""}})
    check("rec close: empty reason -> refused", p.returncode == 2 and "close 'dC': the reason must be one non-empty line" in p.stderr, p.stdout + p.stderr)
    p = rec({"close": {"dC": "thread stopped", f"{P}#A5": "session gone"}})
    new = [json.loads(ln) for ln in (agent / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()[len(ledger_rows):]]
    check("rec close by id and by item -> one `closed` report row each with the reason; output names both",
          p.returncode == 0 and [(r["t"], r["id"], r["status"], r["reason"]) for r in new] == [("report", "dC", "closed", "thread stopped"), ("report", "dE", "closed", "session gone")]
          and "x dC closed: thread stopped" in p.stdout and "x dE closed: session gone" in p.stdout, p.stdout + p.stderr + str(new))
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("after rec close: only the untouched dF running, dl-wt-e removable", running_ids(out) == ["dF"] and labels.get("dl-wt-e") == "removable", "\n".join(out) + str(labels))

    # parallel dispatches in one window record several worktrees: every one stays in use
    (agent / P).write_text((agent / P).read_text(encoding="utf-8") + "\n## A6 Item A6\nState: queued\n", encoding="utf-8")
    git_at(D_WRITE0, ["commit", "-qam", "A6"], agent)
    text = (agent / P).read_text(encoding="utf-8").replace("State: manager verify on hardware\n", "State: manager verify on hardware again\n")  # A1 rewritten, not committed yet
    (agent / P).write_text(text, encoding="utf-8")
    parallel = {"t": "dispatch", "id": "dG", "role": "implementer", "nodes": [f"{P}#A6"], "task": "g", "worktrees": [wt(wt_f), wt(root / "gone-a")]}
    (agent / ".ledger.jsonl").write_text("".join(json.dumps(r) + "\n" for r in [*ledger_rows, {"t": "report", "id": "dE", "status": "completed"}, parallel]), encoding="utf-8")
    out = show()
    labels = {Path(ln.split()[3]).name: ln.split(" ", 4)[-1] for ln in out if ln.startswith("git worktree ")}
    check("several worktrees on one running dispatch -> each `in use`", labels.get("dl-wt-f") == "in use" and f"running {P}#A6 implementer dG g" in out, str(labels) + "\n" + "\n".join(out))
    check("State line changed since the last docs commit counts as written now -> the anomaly clears", a1 not in out, "\n".join(out))


def drain_leg(tmp: Path) -> None:
    """S5 drain (req:111): `migration-drain: on` with `migration: incremental` -> `show` names the module with the most commits in 30 d that is not migrated
    (reference doc past its stub, no legacy doc mapped to it); a legacy doc mapped to a module keeps it open; the switch off -> no line."""
    print("\ndrain: next module by commits, migrated modules skipped, switch off = no line")
    root = tmp / "drain-proj"
    agent = root / "docs" / PRIVATE
    for d in ("report", "plan/u", "reference"):
        (agent / d).mkdir(parents=True)
    new_project(root)
    def put(rel: str, text: str) -> None:
        (agent / rel).parent.mkdir(parents=True, exist_ok=True)
        (agent / rel).write_text(text, encoding="utf-8")
        seed_marks(agent.parent)

    for d in ("t", "u", "v"):
        (root / d).mkdir()
        (root / d / "x.py").write_text("X = 1\n", encoding="utf-8")
    run(["git", "add", "t", "u", "v"], root, check=True)  # not pyproject.toml: a root commit would tie u/ at 1 and win by label
    run(["git", "commit", "-qm", "code 1"], root, check=True)
    for d, value in (("v", 2), ("t", 2), ("t", 3)):  # commits in 30 d: t 3, v 2, u 1
        (root / d / "x.py").write_text(f"X = {value}\n", encoding="utf-8")
        run(["git", "commit", "-qam", f"{d} {value}"], root, check=True)
    put("report/R1.md", "---\nkind: plan\none_line: kind contradicts the path\n---\n\n# R1\n")  # legacy, maps to no module
    put("plan/u/b.md", "# b\n\n### P1 cites v\nState: queued\n\nSee `v/x.py`.\n")  # legacy (no one_line), maps to v/ through its citation; an open item, so not plan-closed
    opt = agent / ".project-docs"
    opt_in(agent)
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\n")

    def drain() -> list[str]:
        p = tool("docs_state.py", "show", cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("drain")]

    check("switch absent: no drain line", drain() == [], str(drain()))
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\nmigration-drain: on\r\n")
    check("switch on: t/ first (3 commits, no reference doc, no legacy doc)", drain() == ["drain next: t/ (0 legacy doc(s), 3 commits 30 d)"], str(drain()))
    put("reference/t/README.md", "---\none_line: t module\n---\n\n# t\n")
    check("reference doc past its stub: t/ skipped, v/ next (2 commits), its legacy doc counted",
          drain() == ["drain next: v/ (1 legacy doc(s), 2 commits 30 d)"], str(drain()))
    put("reference/v/README.md", "---\none_line: v module\n---\n\n# v\n")
    check("a legacy doc mapped to v/ keeps it open despite its reference doc", drain() == ["drain next: v/ (1 legacy doc(s), 2 commits 30 d)"], str(drain()))
    put("plan/u/b.md", "---\nkind: plan\none_line: plan of u, cites v\n---\n\n# b\n\n### P1 cites v\nState: queued\n\nSee `v/x.py`.\n")
    check("legacy doc migrated: v/ skipped, u/ next (1 commit)", drain() == ["drain next: u/ (0 legacy doc(s), 1 commits 30 d)"], str(drain()))
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\nmigration-drain: off\r\n")
    check("switch off: no drain line", drain() == [], str(drain()))
    opt.write_bytes(b"owner: pm-a\r\nmigration: incremental\r\nmigration-drain: on\r\n")
    put("report/R1.md", "---\none_line: fixed in its task\n---\n\n# R1\n")  # no legacy doc left, u/ still open
    head = [line for line in tool("docs_state.py", "show", cwd=root).stdout.splitlines() if line.startswith("migration")]
    check("no legacy doc left, u/ open: show says the flag stays", len(head) == 1 and head[0].startswith("migration incremental: no legacy doc left, modules still to migrate"), str(head))

    def rec(key: str) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps({"msgs": {key: None}}))

    check("rec keeps the flag while u/ is open", rec("a1b2c3d4.00000003").returncode == 0 and b"migration: incremental" in opt.read_bytes(), str(opt.read_bytes()))
    put("reference/u/README.md", "---\none_line: u module\n---\n\n# u\n")
    put("reference/README.md", "---\none_line: root module\n---\n\n# root\n")
    check("every module migrated: rec removes the flag", rec("a1b2c3d4.00000004").returncode == 0 and b"migration:" not in opt.read_bytes(), str(opt.read_bytes()))


def incremental_migration_leg(tmp: Path) -> None:
    """L11: `migration: incremental` in .project-docs -> `show` carries one line with the legacy docs left (derived, never stored), lists them under
    `--filter migration`, reports zero read-only; the next `rec` removes the flag line (the rest of the file byte for byte), a rerun is a no-op."""
    print("\nincremental migration: derived progress, flag removed by rec at zero")
    root = tmp / "incr-proj"
    agent = root / "docs" / PRIVATE
    for d in ("report", "plan/t"):
        (agent / d).mkdir(parents=True)
    new_project(root)
    put = lambda rel, text: ((agent / rel).write_text(text, encoding="utf-8"), seed_marks(agent.parent))  # noqa: E731  fixture State: lines -> ledger rows
    put("report/R1.md", "---\none_line: clean, kind from the path\n---\n\n# R1\n")
    (root / "t").mkdir()  # plan/t/ mirrors code dir t/ (plan-path) and each plan holds an open item (plan-closed): neither is legacy here
    (root / "t" / "x.py").write_text("X = 1\n", encoding="utf-8")
    run(["git", "add", "t"], root, check=True)
    run(["git", "commit", "-qm", "code"], root, check=True)
    put("plan/t/README.md", "---\nkind: plan\none_line: clean working-set README\n---\n\n# t\n\n## S1 Open\nState: queued\n")
    put("report/R1.md", "---\nkind: plan\none_line: kind contradicts the path\n---\n\n# R1\n")  # legacy 1: kind
    put("plan/t/a.md", "# no frontmatter at all\n\n## S1 Open\nState: queued\n")                                            # legacy 2: no one_line
    put("plan/t/b.md", "---\none_line: no kind in a working set\n---\n\n# b\n\n## S1 Open\nState: queued\n")                # legacy 3: no kind
    (agent / "archive" / "plan" / "t").mkdir(parents=True)
    (agent / "archive" / "legacy").mkdir()
    put("archive/plan/t/old.md", "---\nkind: working-state\none_line: archived as-is, kind kept\nstatus: done\n---\n\n# old\n")  # history: not legacy
    put("archive/legacy/HANDOFF.md", "---\nkind: archive\n---\n\n# Handoff\n")  # older layout, never re-sorted: not legacy
    opt = agent / ".project-docs"
    opt_in(agent)
    opt.write_bytes(b"owner: pm-a\r\nplan/ pm-a\r\nmigration: incremental\r\n")

    def migration_lines(*extra: str) -> list[str]:
        p = tool("docs_state.py", "show", *extra, cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("migration")]

    head = migration_lines()
    check("show: one line naming the mode and the 3 legacy docs left",
          len(head) == 1 and head[0].startswith("migration incremental: 3 legacy doc(s) left") and "--filter migration" in head[0], str(head))
    listed = migration_lines("--filter", "migration")
    check("show --filter migration: one line per legacy doc with its reason",
          len(listed) == 4 and f"migration {PRIVATE}/report/R1.md kind `plan` contradicts its path (`unscheduled-finding`)" in listed
          and f"migration {PRIVATE}/plan/t/a.md no `one_line`" in listed and f"migration {PRIVATE}/plan/t/b.md no `kind` (its path states none)" in listed, str(listed))
    check("show leaves the flag while legacy docs remain", opt.read_bytes().endswith(b"migration: incremental\r\n"))
    put("report/R1.md", "---\none_line: kind dropped\n---\n\n# R1\n")
    put("plan/t/a.md", "---\nkind: state\none_line: migrated in its task\n---\n\n# a\n\n## S1 Open\nState: queued\n")
    put("plan/t/b.md", "---\nkind: evidence\none_line: migrated in its task\n---\n\n# b\n\n## S1 Open\nState: queued\n")
    (agent / "reference" / "t").mkdir(parents=True)  # the root and t/ modules migrated too: the flag waits for every module (S5)
    put("reference/README.md", "---\none_line: root module\n---\n\n# root\n")
    put("reference/t/README.md", "---\none_line: t module\n---\n\n# t\n")
    flagged = b"owner: pm-a\r\nplan/ pm-a\r\nmigration: incremental\r\n"
    done = migration_lines()
    check("show at zero: says the migration is done and that the next rec removes the line; the file byte-identical (show is read-only)",
          done == [f"migration incremental done: no legacy doc left and no module open; the next `rec` removes the `migration:` line from docs/{PRIVATE}/.project-docs"]
          and opt.read_bytes() == flagged, f"{done} {opt.read_bytes()!r}")

    def rec_lines(key: str) -> tuple[int, list[str]]:
        p = bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps({"msgs": {key: None}}))
        return p.returncode, [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("migration")]

    code, cleared = rec_lines("a1b2c3d4.00000001")
    check("rec at zero: removes the flag line once and says so, the rest kept byte for byte",
          code == 0 and cleared == [f"migration incremental done: no legacy doc left and no module open; removed the `migration:` line from docs/{PRIVATE}/.project-docs"]
          and opt.read_bytes() == b"owner: pm-a\r\nplan/ pm-a\r\n", f"{code} {cleared} {opt.read_bytes()!r}")
    code, again = rec_lines("a1b2c3d4.00000002")
    check("rec rerun: no-op, no migration line", code == 0 and again == [] and opt.read_bytes() == b"owner: pm-a\r\nplan/ pm-a\r\n", f"{code} {again}")
    check("show without the flag: no migration line", migration_lines() == [])


def routing_audit_leg(tmp: Path) -> None:
    """`show` carries one `routing` line naming the open routing attempts (dispatch rows with no outcome) of <home>/.agent-pm-kit/routing/log.jsonl, this project's only: another project's and project-less (older) rows are not listed; none open -> no line."""
    print("\nrouting: open attempts in show")
    root = tmp / "routing-proj"
    (root / "docs" / PRIVATE / "plan").mkdir(parents=True)
    new_project(root)
    log = Path(os.environ["HOME"]) / ".agent-pm-kit" / "routing" / "log.jsonl"
    log.parent.mkdir(parents=True, exist_ok=True)
    c1 = {"model": "haiku", "effort": "max", "harness": "claude-code", "budget": "aaa"}
    c2 = {"model": "opus", "effort": "low", "harness": "claude-code", "budget": "aaa"}
    here = run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], root, check=True).stdout.strip()  # main checkout: toplevel = common dir's parent
    pr = {"project": here}
    ME, OTHER = "sess-me", "sess-other"  # the PM session under test; another PM session of this project
    disp = lambda t, task, c, p=pr, s=ME: {"v": 1, "type": "dispatch", "t": t, "task": task, "kind": "bounded", "x": {"files": None, "root_cause": None},  # noqa: E731
                                           "chain": [c], "candidate": c, "rank": None, "score": None, "best": None, "tie": None, "session": s, "src": "hook", "id": f"d-{task}-{t}", **p}
    rows = [disp(1.0, "alpha", c1), disp(2.0, "beta", c1), disp(3.0, "beta", c2, s=OTHER), disp(3.5, "other", c1, {"project": "C:/elsewhere"}), disp(3.6, "legacy", c1, {}),
            {"v": 1, "type": "outcome", "t": 4.0, "task": "beta", "candidate": c1, "outcome": "fail", **pr}]
    log.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    def routing() -> list[str]:
        p = tool("docs_state.py", "show", cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("routing")]

    got = routing()
    check("show: one routing line, 2 open attempts of this project (alpha; beta's opus round; not `other`'s project, not project-less `legacy`), the oldest named, route.py audit named",
          len(got) == 1 and got[0] == "routing 2 open attempt(s), this project; oldest: alpha, beta (route.py audit)", str(got))
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "dispatch", "id": "d-alpha-1.0", "ts": "2026-12-10T00:00:00.000Z", "session": ME}) + "\n")
    clean = tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)
    check("--clean --session: alpha's worker still running (ledger dispatch row, no report row) does not block", clean.returncode == 0 and clean.stdout.strip() == "clean", clean.stdout + clean.stderr)
    with ledger.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"t": "report", "id": "d-alpha-1.0", "status": "cancelled"}) + "\n")
    clean = tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)
    check("--clean --session: alpha's worker ended (report row, status cancelled: any status counts) with no outcome -> blocks on alpha only, not the other session's (beta's opus round)", clean.returncode == 1 and clean.stdout.strip() == "open routing attempts: 1 (route.py audit)", clean.stdout + clean.stderr)
    clean = tool("docs_state.py", "show", "--clean", "--session", "sess-new", cwd=root)
    check("--clean --session of a session with no open rows -> exit 0: other sessions' open attempts never block", clean.returncode == 0 and clean.stdout.strip() == "clean", clean.stdout + clean.stderr)
    with log.open("a", encoding="utf-8") as f:
        for task, c in (("alpha", c1), ("beta", c2)):
            f.write(json.dumps({"v": 1, "type": "outcome", "t": 5.0, "task": task, "candidate": c, "outcome": "done", **pr}) + "\n")
    check("show: every attempt of this project closed -> no routing line (other projects' still open)", routing() == [], str(routing()))
    log.unlink()
    log.write_text("".join(json.dumps(r) + "\n" for r in [disp(1.0, "alpha", c1), disp(3.0, "beta", c2), disp(5.0, "gamma", c1), disp(6.0, "delta", c1)]), encoding="utf-8")
    check("show: 4 open attempts -> count 4, the 3 oldest named by open time",
          routing() == ["routing 4 open attempt(s), this project; oldest: alpha, beta, gamma (route.py audit)"], str(routing()))
    notes = log.parent.parent / "state-notes" / re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(here))
    notes.mkdir(parents=True)
    for task in ("alpha", "stray"):
        (notes / f"{task}.md").write_text("x", encoding="utf-8")
    check("show: a state note whose task has no open attempt and no running dispatch is a leftover with its remove command; an open task's is not",
          routing()[1:] == ["routing 1 leftover state note(s): stray (no outcome); remove those no continuation will read: route.py note --remove stray"], str(routing()))
    shutil.rmtree(notes)
    log.unlink()
    private = root / "docs" / PRIVATE
    plan = private / "plan" / "p.md"
    plan.parent.mkdir(parents=True, exist_ok=True)
    plan.write_text("---\nkind: plan\n---\n# P\n\n## S1 Item\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    ledger.write_text("".join(json.dumps(r) + "\n" for r in [
        {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None},
        {"t": "dispatch", "id": "impl-handback", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [f"{PRIVATE}/plan/p.md#S1"], "session": ME},
        {"t": "report", "id": "impl-handback", "status": "completed"},
        {"t": "resolve", "id": "impl-handback", "reason": "checked by hand"}]), encoding="utf-8")
    with ledger.open("a", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in [
            {"t": "dispatch", "id": "impl-open", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [f"{PRIVATE}/plan/p.md#S1"], "session": ME},
            {"t": "report", "id": "impl-open", "status": "completed"},
            {"t": "dispatch", "id": "impl-nodes-done", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [], "session": OTHER},
            {"t": "report", "id": "impl-nodes-done", "status": "completed"},
            {"t": "resolve", "id": "impl-nodes-done", "reason": "checked by hand"},
            {"t": "dispatch", "id": "impl-nodes-open", "ts": "2026-12-08T00:00:00.000Z", "role": "implementer", "nodes": [], "session": OTHER},
            {"t": "report", "id": "impl-nodes-open", "status": "completed"}]))
    clean = tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)
    check("--clean --session: a resolved commit-less hand-back does not block; this session's unresolved one does; the other session's does not", clean.returncode == 1
          and "implementer hand-back impl-open has no commit row" in clean.stdout and "impl-handback" not in clean.stdout and "impl-nodes" not in clean.stdout, clean.stdout + clean.stderr)
    clean = tool("docs_state.py", "show", "--clean", "--session", OTHER, cwd=root)
    check("--clean --session OTHER: its resolved hand-back without a Nodes item does not block; its unresolved one does", clean.returncode == 1
          and "implementer hand-back impl-nodes-open has no Nodes item or commit row" in clean.stdout and "impl-nodes-done" not in clean.stdout and "impl-open" not in clean.stdout, clean.stdout + clean.stderr)


def clean_continuation_leg(tmp: Path) -> None:
    """`show --clean --session`: an ended routing attempt or commit-less implementer hand-back does not block while a later-started dispatch of the same task is still running; blocks on no continuation, ended continuation, another task, earlier/same-time running dispatch, or missing task name on either side."""
    print("\nclean: continuation of a capped worker")
    import docs_state as ds

    root = tmp / "clean-cont"
    private = root / "docs" / PRIVATE
    (private / "plan").mkdir(parents=True)
    new_project(root)
    (private / "plan" / "p.md").write_text("---\nkind: plan\n---\n# P\n\n## S1 Item\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    here = run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], root, check=True).stdout.strip()
    log = Path(os.environ["HOME"]) / ".agent-pm-kit" / "routing" / "log.jsonl"
    log.parent.mkdir(parents=True, exist_ok=True)
    ledger = private / ".ledger.jsonl"
    ME, OTHER = "sess-me", "sess-other"
    write_session(ME)  # a transcript with no manager message: the message check passes
    NODE = f"{PRIVATE}/plan/p.md#S1"
    c1 = {"model": "haiku", "effort": "max", "harness": "claude-code", "budget": "aaa"}
    optin = {"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None}
    rdisp = lambda t, task, rid, s=ME: {"v": 1, "type": "dispatch", "t": t, "task": task, "kind": "bounded", "x": {"files": None, "root_cause": None}, "chain": [c1], "candidate": c1, "rank": None, "score": None, "best": None, "tie": None, "session": s, "src": "hook", "id": rid, "project": here}  # noqa: E731
    ldisp = lambda rid, ts, task, s=ME: {"t": "dispatch", "id": rid, "ts": ts, "role": "implementer", "nodes": [NODE], "session": s, **({"task": task} if task is not None else {})}  # noqa: E731
    rep = lambda rid, status="completed": {"t": "report", "id": rid, "status": status}  # noqa: E731
    ended_r = [rdisp(1.0, "cap-task", "d1")]
    ended_l = [ldisp("d1", "2026-12-10T01:00:00.000Z", "cap-task"), rep("d1")]

    def run_clean(route_rows: list[dict], ledger_rows: list[dict]) -> subprocess.CompletedProcess:
        log.write_text("".join(json.dumps(r) + "\n" for r in route_rows), encoding="utf-8")
        ledger.write_text("".join(json.dumps(r) + "\n" for r in [optin, *ledger_rows]), encoding="utf-8")
        return tool("docs_state.py", "show", "--clean", "--session", ME, cwd=root)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "cap-task")])
    check("clean_continuation_pass: later running continuation of same task clears ended routing attempt and commit-less implementer hand-back",
          p.returncode == 0 and p.stdout.strip() == "clean", p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "cap-task", s=OTHER)])
    check("clean_continuation_pass_other_session: later running continuation from another session of this project also clears both checks",
          p.returncode == 0 and p.stdout.strip() == "clean", p.stdout + p.stderr)

    p = run_clean(ended_r, ended_l)
    check("clean_continuation_block_none: no continuation blocks on both open routing attempt and commit-less implementer hand-back",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "cap-task"), rep("d2", "cancelled")])
    check("clean_continuation_block_ended: continuation that has ended too blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", "other-task")])
    check("clean_continuation_block_other_task: running worker of another task blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [ldisp("d0", "2026-12-10T00:30:00.000Z", "cap-task"), *ended_l])
    check("clean_continuation_block_earlier: running dispatch started before the ended one blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T01:00:00.000Z", "cap-task")])
    check("clean_continuation_block_same_time: running dispatch with same start timestamp as the ended one blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean(ended_r, [*ended_l, ldisp("d2", "2026-12-10T02:00:00.000Z", None)])
    check("clean_continuation_block_running_missing_task: running dispatch with missing task name blocks on both checks",
          p.returncode == 1 and "open routing attempts: 1 (route.py audit)" in p.stdout and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    p = run_clean([], [ldisp("d1", "2026-12-10T01:00:00.000Z", None), rep("d1"), ldisp("d2", "2026-12-10T02:00:00.000Z", None), ldisp("d3", "2026-12-10T02:00:00.000Z", "cap-task")])
    check("clean_continuation_block_ended_handback_missing_task: ended hand-back with missing task name blocks even with later running dispatches",
          p.returncode == 1 and "implementer hand-back d1 has no commit row" in p.stdout, p.stdout + p.stderr)

    direct_rows = [optin, ldisp("d1", "2026-12-10T01:00:00.000Z", None), rep("d1"), ldisp("d2", "2026-12-10T02:00:00.000Z", None), ldisp("d3", "2026-12-10T02:00:00.000Z", "cap-task")]
    direct_reasons = ds.clean_reasons(ds.Graph(), direct_rows, [{"task": None, "dispatch": {"id": "d1", "session": ME}}], ME)
    check("clean_continuation_block_attempt_missing_task: routing attempt with missing task name blocks even with later running dispatches",
          "open routing attempts: 1 (route.py audit)" in direct_reasons, str(direct_reasons))


def routing_landing_leg(tmp: Path) -> None:
    """A landing closes the sole handed-back, non-running implementer attempt on its item as done; a running sibling is skipped silently; two handed-back siblings stay open with `!` instructions; a review hand-back closes nothing; a second rec writes nothing."""
    print("\nrouting: a landing closes its item's attempts as done")
    root = tmp / "landing-proj"
    topic = root / "docs" / PRIVATE / "plan" / "topic"
    topic.mkdir(parents=True)
    (root / "pyproject.toml").write_text('[project]\nname = "demo"\n', encoding="utf-8")
    for cmd in (["git", "init", "-q", "-b", "main", "."], ["git", "config", "user.email", "t@example.com"], ["git", "config", "user.name", "t"]):
        run(cmd, root, check=True)

    def commit(name: str) -> str:
        (root / name).write_text(name, encoding="utf-8")
        run(["git", "add", name], root, check=True)
        run(["git", "commit", "-qm", name], root, check=True)
        return run(["git", "rev-parse", "HEAD"], root, check=True).stdout.strip()

    main_sha = commit("base")
    main_sha2 = commit("second")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    feat_sha = commit("feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    P = "plan/topic/p.md"
    (topic / "p.md").write_text("# Plan\n\n## S1 First\ntext one\n\n## S2 Second\ntext two\n", encoding="utf-8")
    (root / "docs" / PRIVATE / ".project-docs").write_text("", encoding="utf-8")  # the opt-in marker: rec refuses without it
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    ledger.write_text("".join(json.dumps(r) + "\n" for r in [
        OPTIN,
        {"t": "dispatch", "id": "d-a", "task": "land-a", "role": "implementer", "nodes": [f"{P}#S1"]},
        {"t": "report", "id": "d-a", "status": "completed"},
        {"t": "dispatch", "id": "d-run", "task": "land-run", "role": "implementer", "nodes": [f"{P}#S1"]},  # still running on S1
        {"t": "dispatch", "id": "d-b", "task": "land-b", "role": "implementer", "nodes": [f"{P}#S2"]},
        {"t": "report", "id": "d-b", "status": "completed"},
        {"t": "dispatch", "id": "d-c", "task": "land-c", "role": "implementer", "nodes": [f"{P}#S2"]},
        {"t": "report", "id": "d-c", "status": "completed"}]), encoding="utf-8")
    here = run(["git", "rev-parse", "--path-format=absolute", "--show-toplevel"], root, check=True).stdout.strip()  # the project key, as routing_audit_leg
    log = Path(os.environ["HOME"]) / ".agent-pm-kit" / "routing" / "log.jsonl"
    log.parent.mkdir(parents=True, exist_ok=True)
    cand = {"model": "haiku", "effort": "max", "harness": "claude-code", "budget": "aaa"}
    dispatch = lambda t, task: {"v": 1, "type": "dispatch", "t": t, "task": task, "kind": "bounded", "chain": [cand], "candidate": cand, "rank": None, "score": None, "best": None, "tie": None, "session": None, "src": "hook", "project": here}  # noqa: E731
    log.write_text("".join(json.dumps(r) + "\n" for r in [dispatch(1.0, "land-a"), dispatch(2.0, "land-run"), dispatch(3.0, "land-b"), dispatch(4.0, "land-c")]), encoding="utf-8")

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def routing() -> list[str]:
        p = tool("docs_state.py", "show", cwd=root)
        return [line for line in (p.stdout + p.stderr).splitlines() if line.startswith("routing")]

    def done_rows() -> list[tuple]:
        rows = [json.loads(ln) for ln in log.read_text(encoding="utf-8").splitlines()]
        return [(r["task"], r["outcome"], r.get("project")) for r in rows if r["type"] == "outcome"]

    p = rec({"commits": {f"{P}#S1": feat_sha[:7]}})  # a review hand-back: judged review, closes nothing
    check("rec of a review hand-back closes no attempt", p.returncode == 0 and not [ln for ln in p.stdout.splitlines() if "routing" in ln] and done_rows() == [], p.stdout + p.stderr)
    p = rec({"commits": {f"{P}#S1": main_sha[:7]}})  # landed on main: land-a closes, running sibling land-run is skipped silently
    closes = [ln for ln in p.stdout.splitlines() if ln.startswith("x ")]
    warns = [ln for ln in p.stdout.splitlines() if ln.startswith("! ") and "routing:" in ln]
    check("rec of the landed commit closes only the handed-back attempt and skips the running sibling silently", p.returncode == 0 and len(closes) == 1 and closes[0].startswith("x land-a routing closed: done ") and not warns and done_rows() == [("land-a", "done", here)], p.stdout + p.stderr)
    got = routing()
    check("running sibling and other item's attempts stay open", got == ["routing 3 open attempt(s), this project; oldest: land-run, land-b, land-c (route.py audit)"], str(got))
    p = rec({"commits": {f"{P}#S1": main_sha[:7]}})  # again: nothing open for land-a, land-run still skipped
    check("a second rec of the landed commit writes no outcome row", p.returncode == 0 and not [ln for ln in p.stdout.splitlines() if ln.startswith("x ")] and done_rows() == [("land-a", "done", here)], p.stdout + p.stderr)
    p = rec({"commits": {f"{P}#S2": main_sha2[:7]}})  # two handed-back tasks on S2: close neither, emit `!` instructions for both
    closes2 = [ln for ln in p.stdout.splitlines() if ln.startswith("x ")]
    warns2 = [ln for ln in p.stdout.splitlines() if ln.startswith("! ") and "routing:" in ln]
    check("two handed-back tasks on one item close neither and emit record instructions",
          p.returncode == 0 and not closes2 and done_rows() == [("land-a", "done", here)]
          and warns2 == ["! land-b routing: several open tasks: record done or fail --cause", "! land-c routing: several open tasks: record done or fail --cause"], p.stdout + p.stderr)


# Literals of the gate block: the selftest states what the hook must hold; it does not import the text it tests.
BEGIN_LINE = "# >>> project-docs pre-commit >>>"
def git_repo(root: Path) -> Path:
    """A fresh repository with an identity; returns its root."""
    root.mkdir()
    for args in (["init", "-q", "."], ["config", "user.email", "t@example.com"], ["config", "user.name", "t"]):
        run(["git", *args], root, check=True)
    return root


def init_leg(tmp: Path) -> None:
    """`docs_state.py init`: an empty git project -> a checked private corpus (drift runs, `rec` accepted, docs-snap commits); --gate installs the gate, without it none;
    refusals write nothing; a failure after the first write restores the project."""
    print("\ninit: empty project -> private corpus")
    ident = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}

    def init(repo: Path, *extra: str) -> subprocess.CompletedProcess:
        return tool("docs_state.py", "init", *extra, cwd=repo)

    def files(repo: Path) -> list[str]:
        return sorted(p.relative_to(repo).as_posix() for p in repo.rglob("*") if ".git" not in p.relative_to(repo).parts)

    saved = {k: os.environ.get(k) for k in ident}
    os.environ.update(ident)
    try:
        # Failure after the marker and exclude line are written: docs/.agent/.git is a file git cannot read, so the corpus repo step fails.
        repo = git_repo(tmp / "init-fail")
        (repo / ".gitignore").write_bytes(b"build/\r\n")
        (repo / "docs" / PRIVATE).mkdir(parents=True)
        (repo / "docs" / PRIVATE / ".git").write_text("not a gitdir\n", encoding="utf-8")
        excl = (repo / ".git" / "info" / "exclude").read_bytes()
        p = init(repo)
        check("init: a failing step (the corpus repo) -> exit 2, `restored, nothing changed`",
              p.returncode == 2 and "restored, nothing changed" in p.stderr, p.stdout + p.stderr)
        check("init: after the failure marker, ledger and corpus .gitignore are gone, .gitignore and info/exclude hold their old bytes",
              files(repo) == [".gitignore", "docs", f"docs/{PRIVATE}"] and (repo / ".gitignore").read_bytes() == b"build/\r\n"
              and (repo / ".git" / "info" / "exclude").read_bytes() == excl, str(files(repo)))

        # Refusals: nothing written.
        repo = git_repo(tmp / "init-old")
        (repo / "docs" / "plan").mkdir(parents=True)
        (repo / "docs" / "plan" / "a.md").write_text("# A\n", encoding="utf-8")
        before = files(repo)
        p = init(repo)
        check("init: docs/plan in public docs/ -> refused naming where it goes, nothing written",
              p.returncode == 2 and "docs/plan: a private-only name" in p.stderr and files(repo) == before, p.stdout + p.stderr)
        repo = git_repo(tmp / "init-pyhook")
        hook = repo / ".git" / "hooks" / "pre-commit"
        hook.write_text("#!/usr/bin/env python3\nprint('x')\n", encoding="utf-8", newline="\n")
        p = init(repo, "--gate")
        check("init --gate: a non-shell pre-commit -> refused before any write",
              p.returncode == 2 and "not a shell script" in p.stderr and not (repo / "docs").exists() and not (repo / ".gitignore").exists()
              and hook.read_text(encoding="utf-8") == "#!/usr/bin/env python3\nprint('x')\n", p.stdout + p.stderr)

        # No: the manager said yes to project-docs, no to the gate.
        repo = git_repo(tmp / "init-no")
        priv = repo / "docs" / PRIVATE
        # A key seeds its transcript record once, stamped now: the pre-init call uses its own key, or the record it seeds (before the opt-in) would be the one after init reads.
        rec = lambda key="abcd1234.0123abcd": run_in(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], repo, json.dumps({"msgs": {key: None}}))  # noqa: E731
        check("before init, `rec` refuses", rec("abcd1234.0bef0001").returncode == 2)
        p = init(repo)
        check("init: exit 0", p.returncode == 0, p.stdout + p.stderr)
        ledger_rows = [json.loads(x) for x in (priv / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()]
        check("init: opt-in marker and one `optin` ledger row (the instant)", (priv / ".project-docs").is_file() and [r["t"] for r in ledger_rows] == ["optin"] and ledger_rows[0]["ts"].endswith("Z"), str(ledger_rows))
        check("init: /docs/.agent/ in info/exclude, no .gitignore, git ignores the corpus",
              "/docs/.agent/" in (repo / ".git" / "info" / "exclude").read_text(encoding="utf-8") and not (repo / ".gitignore").exists()
              and run(["git", "check-ignore", "-q", "docs/.agent/x"], repo).returncode == 0)
        log = run(["git", "log", "--format=%s", "--name-only"], priv).stdout
        check("init: docs/.agent is its own repo, baseline holds marker, .gitignore",
              all(n in log for n in (".project-docs", ".gitignore")) and "docs_state.py init" in log, log)
        check("init: the product repo sees nothing", run(["git", "status", "--porcelain", "--untracked-files=all"], repo).stdout == "",
              run(["git", "status", "--porcelain"], repo).stdout)
        before_rows = (priv / ".ledger.jsonl").read_bytes()
        again = init(repo)  # run again: changes nothing it finds done
        check("init again: exit 0, the ledger unchanged", again.returncode == 0 and (priv / ".ledger.jsonl").read_bytes() == before_rows, again.stdout + again.stderr)
        check("init without --gate: no pre-commit installed", not (repo / ".git" / "hooks" / "pre-commit").exists())
        p = tool("docs_drift.py", "--only", "visibility", cwd=repo)
        check("drift runs on the new corpus: visibility 0", p.returncode == 0 and "=== visibility: 0 ===" in p.stdout, p.stdout + p.stderr)
        p = rec()
        check("after init, `rec` is accepted", p.returncode == 0, p.stdout + p.stderr)
        (priv / "report").mkdir()
        (priv / "report" / "R1.md").write_text("---\none_line: first finding\n---\n# R1\n", encoding="utf-8")
        snap = run_in(["node", str(TOOLS.parents[2] / "hooks" / "docs-snap.mjs"), "--platform", "claude"], repo, json.dumps({"cwd": str(repo), "session_id": "init-leg", "hook_event_name": "Stop"}))
        subjects = run(["git", "log", "--format=%s"], priv).stdout.splitlines()
        check("docs-snap commits the new corpus on Stop", snap.returncode == 0 and subjects[0].startswith("docs(snap): init-leg") and len(subjects) == 2,
              str(subjects) + snap.stderr)
        state = (files(repo), (repo / ".git" / "info" / "exclude").read_bytes(), len(subjects))
        p = init(repo)
        check("init again: exit 0, nothing changed", p.returncode == 0 and (files(repo), (repo / ".git" / "info" / "exclude").read_bytes(),
              len(run(["git", "log", "--format=%s"], priv).stdout.splitlines())) == state, p.stdout + p.stderr)

        # Yes to the gate.
        repo = git_repo(tmp / "init-yes")
        p = init(repo, "--gate")
        check("init --gate: exit 0, gate installed and checked ok",
              p.returncode == 0 and BEGIN_LINE in (repo / ".git" / "hooks" / "pre-commit").read_text(encoding="utf-8")
              and tool("git_hooks.py", "--check", cwd=repo).returncode == 0, p.stdout + p.stderr)

        # Dispatch-only (I6/I7): --layout off.
        repo = git_repo(tmp / "init-off")
        p = init(repo, "--layout", "off", "--gate")
        check("init --layout off --gate: refused, nothing written", p.returncode == 2 and "--gate" in p.stderr and not (repo / "docs").exists(), p.stdout + p.stderr)
        p = init(repo, "--layout", "off")
        priv = repo / "docs" / PRIVATE
        check("init --layout off: marker `layout: off`, one `optin` ledger row, docs/.agent repo, info/exclude line, no gate, product repo clean",
              p.returncode == 0 and (priv / ".project-docs").read_text(encoding="utf-8") == "layout: off\n"
              and [json.loads(x)["t"] for x in (priv / ".ledger.jsonl").read_text(encoding="utf-8").splitlines()] == ["optin"]
              and (priv / ".git").is_dir() and "/docs/.agent/" in (repo / ".git" / "info" / "exclude").read_text(encoding="utf-8")
              and not (repo / ".git" / "hooks" / "pre-commit").exists()
              and run(["git", "status", "--porcelain", "--untracked-files=all"], repo).stdout == "", p.stdout + p.stderr)
        check("init --layout off again: nothing changed", init(repo, "--layout", "off").returncode == 0
              and (priv / ".project-docs").read_text(encoding="utf-8") == "layout: off\n")
        p = init(repo)
        check("init on dispatch-only -> full: `layout: off` removed, `docs` in .external-roots",
              p.returncode == 0 and "layout" not in (priv / ".project-docs").read_text(encoding="utf-8")
              and (priv / ".external-roots").read_text(encoding="utf-8") == "docs\n"
             , p.stdout + p.stderr)
        (priv / "plan").mkdir()
        (priv / "plan" / "a.md").write_text("# A\n", encoding="utf-8")
        before = (priv / ".project-docs").read_bytes()
        p = init(repo, "--layout", "off")
        check("init --layout off on full with a live corpus: refused naming the doc, marker unchanged",
              p.returncode == 2 and "plan/a.md" in p.stderr and (priv / ".project-docs").read_bytes() == before, p.stdout + p.stderr)
        (priv / "archive").mkdir()
        (priv / "plan" / "a.md").rename(priv / "archive" / "a.md")
        p = init(repo, "--layout", "off")
        check("init --layout off on full, corpus archived: `layout: off` added",
              p.returncode == 0 and "layout: off" in (priv / ".project-docs").read_text(encoding="utf-8"), p.stdout + p.stderr)
    finally:
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def run_in(args: list[str], cwd: Path, stdin: str) -> subprocess.CompletedProcess:
    """run() with stdin text instead of an empty stdin."""
    return bounded(args, cwd, stdin)


def time_bounds_leg(tmp: Path) -> None:
    """The suite's own guards, each made to fire: a command past its bound, a leg past its bound, a leg that raises, a stale temp dir."""
    global LEG_TIMEOUT_S
    print("\ntime bounds: hung command, hung leg, leftover temp dirs")
    work = tmp / "bounds"
    work.mkdir()
    (work / "beat.py").write_text("import time\nwhile True:\n    open('beat', 'a').write('x')\n    time.sleep(0.1)\n", encoding="utf-8")
    (work / "spawn.py").write_text("import subprocess, sys\nsubprocess.run([sys.executable, 'beat.py'])\n", encoding="utf-8")
    bound = 10  # long enough for two interpreters to start on a loaded host
    try:
        bounded([sys.executable, "spawn.py"], work, timeout=bound)
        line = ""
    except subprocess.TimeoutExpired as e:
        line = hung("leg x", e)
    check("a command past its bound -> a failure naming the leg and the command", line.startswith(f"leg x: timeout after {bound} s: ") and "spawn.py" in line, line)
    beat = work / "beat"
    size = beat.stat().st_size if beat.is_file() else 0
    time.sleep(1)
    check("and its grandchild is dead", size > 0 and beat.stat().st_size == size, f"{size}")

    home = work / "home"
    home.mkdir()
    pool = LegPool.__new__(LegPool)  # one leg through the runner, no pool of all of them
    pool.tmp, pool.home, pool.env = work, home, dict(os.environ)
    real, LEG_TIMEOUT_S = LEG_TIMEOUT_S, 0.01  # shorter than any interpreter start
    try:
        _, failed = pool._one("docs_state")
    finally:
        LEG_TIMEOUT_S = real
    check("a leg past its bound -> a failure naming it and its last command",
          len(failed) == 1 and failed[0].startswith("leg docs_state: timeout after 0.01 s, last command: "), str(failed))  # the kill itself takes time: the leg may have started one
    pool.env = {**pool.env, "PATH": ""}  # no git: the leg raises on its first command
    _, failed = pool._one("docs_state")
    check("a leg that raises is a failure, not a silent pass", len(failed) == 1 and failed[0].startswith("leg docs_state died (rc 1): "), str(failed))

    old, fresh, other = (work / n for n in (TMP_PREFIX + "old", TMP_PREFIX + "fresh", "other-old"))
    for d in (old, fresh, other):
        d.mkdir()
        (d / "object").write_text("x", encoding="utf-8")
        (d / "object").chmod(0o400)  # as git writes its objects
    past = time.time() - STALE_TMP_S - 60
    for d in (old, other):
        os.utime(d, (past, past))
    sweep_stale(work)
    check("the sweep removes an old selftest dir with read-only files, keeps a fresh one and other names",
          [d.exists() for d in (old, fresh, other)] == [False, True, True], str([d.exists() for d in (old, fresh, other)]))


DEFAULT_JOBS = max(1, (os.cpu_count() or 2) // 2)


LEGS = ("time_bounds", "docs_state", "git_state", "docs_show", "owed", "derived_landing", "incremental_migration", "drain", "routing_audit", "clean_continuation", "routing_landing", "init", "coprocess")
# Legs build their own `tmp / <name>` dirs: each runs as a `--leg <name>` child.
# A leg is latency-bound (one `uv run` or hook-driven `git commit` after another, 0.5-1.5 s each), so concurrent legs overlap their waits; alone a leg costs what it cost in sequence.


def _leg_call(name: str, tmp: Path) -> None:
    fn = globals()[f"{name}_leg"]
    fn() if name == "coprocess" else fn(tmp)


class LegPool:
    """Runs LEGS as child interpreters, `jobs` at a time. Each child gets its own copy of the scratch HOME (legs write the routing log, registries and hooks under it), the env as it is at construction, and reports its failures as JSON."""

    def __init__(self, tmp: Path, home: Path, jobs: int):
        from concurrent.futures import ThreadPoolExecutor
        self.tmp, self.home, self.env = tmp, home, dict(os.environ)
        self.pool = ThreadPoolExecutor(max_workers=max(1, jobs))
        self.futures = {n: self.pool.submit(self._one, n) for n in LEGS}

    def _one(self, name: str) -> tuple[str, list[str]]:
        home = self.tmp / f"home-{name}"
        shutil.copytree(self.home, home)
        result = self.tmp / f"result-{name}.json"
        env = {**self.env, "HOME": str(home), "USERPROFILE": str(home)}
        t0 = time.monotonic()
        rc, stdout, stderr = run_no_pipes([sys.executable, "-u", str(Path(__file__).resolve()), "--leg", name, "--tmp", str(self.tmp), "--result", str(result), *(["-v"] if VERBOSE else [])],
                                          LEG_TIMEOUT_S, env=env)  # -u: a killed leg still shows how far it got
        remove_tree(home)
        out = f"\n[{name}] {time.monotonic() - t0:.1f} s\n{stdout}{stderr}".replace("\r\n", "\n")
        failed = json.loads(result.read_text(encoding="utf-8")) if result.is_file() else []
        if rc is None:
            running = result.with_suffix(".running")
            last = running.read_text(encoding="utf-8") if running.is_file() else "none"
            failed.append(f"leg {name}: timeout after {LEG_TIMEOUT_S:g} s, last command: {last}")
            out += f"  FAIL  {failed[-1]}\n"
        elif rc != 0 or not result.is_file():  # rc too: leg_main's `finally` writes the result of a leg that raised
            failed.append(f"leg {name} died (rc {rc}): {(stderr or stdout)[-300:]}")
        return out, failed

    def finish(self) -> None:
        """Print each leg's output in LEGS order, add its failures to FAILURES."""
        for n in LEGS:
            out, failed = self.futures[n].result()
            print(out, end="")
            FAILURES.extend(failed)
        self.pool.shutdown()


def remove_tree(path: Path) -> None:
    """rmtree that also removes git's read-only object files (Windows refuses to unlink them: every run used to leave its temp dir behind)."""
    def writable(func, p, _):
        try:
            os.chmod(p, 0o700)
            func(p)
        except OSError:
            pass  # still held or already gone: leave it for a later sweep
    shutil.rmtree(path, **{"onexc" if sys.version_info >= (3, 12) else "onerror": writable})


def sweep_stale(temp: Path) -> None:
    """Removes selftest temp dirs in `temp` that no live run can own."""
    for d in temp.glob(TMP_PREFIX + "*"):
        try:
            stale = d.is_dir() and not d.is_symlink() and time.time() - d.stat().st_mtime > STALE_TMP_S
        except OSError:
            continue  # another run removed it
        if stale:
            remove_tree(d)


def leg_main(name: str, tmp: Path, result: Path) -> int:
    global RUNNING
    RUNNING = result.with_suffix(".running")
    try:
        _leg_call(name, tmp)
    except subprocess.TimeoutExpired as e:
        FAILURES.append(hung(f"leg {name}", e))
        print(f"  FAIL  {FAILURES[-1]}")
    finally:
        result.write_text(json.dumps(FAILURES), encoding="utf-8")
    return 0


def main() -> int:
    global VERBOSE
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-v", "--verbose", action="store_true", help="echo each command")
    ap.add_argument("--keep", action="store_true", help="leave the temp directory in place")
    ap.add_argument("-j", "--jobs", type=int, default=DEFAULT_JOBS, help="legs run concurrently (default %(default)s)")
    ap.add_argument("--leg", choices=LEGS, help=argparse.SUPPRESS)  # child mode: run one leg of LEGS in --tmp, write its failures to --result
    ap.add_argument("--tmp", type=Path, help=argparse.SUPPRESS)
    ap.add_argument("--result", type=Path, help=argparse.SUPPRESS)
    args = ap.parse_args()
    VERBOSE = args.verbose
    os.environ.pop("CLAUDE_CONFIG_DIR", None)  # the caller's session dir: local_roots reads it beside the throwaway home
    if args.leg:
        if not Path(os.environ.get("USERPROFILE") or os.environ.get("HOME") or "/").is_relative_to(args.tmp):  # a leg started by hand, not by LegPool: seed_test_messages would write into the real home
            (args.tmp / "home").mkdir(parents=True, exist_ok=True)
            os.environ["HOME"] = os.environ["USERPROFILE"] = str(args.tmp / "home")
        return leg_main(args.leg, args.tmp, args.result)

    sweep_stale(Path(tempfile.gettempdir()))
    tmp = Path(tempfile.mkdtemp(prefix=TMP_PREFIX))
    pool = None
    try:
        # The shim execs the plugin launcher in $HOME/.agent-pm-kit, which a session start fills. A throwaway home filled the same way keeps the gate runnable here and the real home untouched.
        home = tmp / "home"
        home.mkdir()
        os.environ["HOME"] = os.environ["USERPROFILE"] = str(home)
        run(["node", str(TOOLS.parents[2] / "hooks" / "bootstrap.mjs"), "--platform", "claude"], tmp, check=True)
        pool = LegPool(tmp, home, args.jobs)
        pool.finish()
    except subprocess.TimeoutExpired as e:
        FAILURES.append(hung("setup", e))
        pool and pool.finish()  # the legs' verdicts still count
    finally:
        if pool:
            pool.pool.shutdown(wait=True, cancel_futures=True)  # children still running would lose their tmp
        if args.keep:
            print(f"\nkept: {tmp}")
        else:
            remove_tree(tmp)

    print(f"\n{'FAILED' if FAILURES else 'OK'} -- {len(FAILURES)} failure(s)")
    for line in FAILURES:
        print(f"  {line}")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    os.environ.setdefault("GIT_TERMINAL_PROMPT", "0")
    for k in SESSION_ENVS:
        os.environ.pop(k, None)  # the legs pin the legacy stamp
    sys.exit(main())
