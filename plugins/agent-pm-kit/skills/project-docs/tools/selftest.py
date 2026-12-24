#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# ///
"""Exercise the state tools in throwaway projects, one leg per subject.

Each leg builds its own project in a temp directory and drives the real entry points (`uv run docs_*.py`, `git commit`): the failures guarded against live in the wiring.
Notes, languages, the commit gate, `tool_inventory`, `paper` and the tools that write or check documents are tested in the plugin's tests/cli/ (`test_notes.mjs`, `test_languages.mjs`, `test_docs_gate.mjs`, `test_docs_tools.mjs`, `test_docs_drift.mjs`, `test_docs_graph.mjs`).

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
from datetime import date, datetime, timezone
from pathlib import Path

from _project import MSG_KEY, PRIVATE, SEAT_UNKNOWN, SESSION_ENVS, own_session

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
    if not stdin or (env or {}).get("SELFTEST_NO_MESSAGE_SEED") == "1":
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


def together(calls: list[tuple[Path, str]]) -> list[subprocess.CompletedProcess]:
    """`docs_state.py rec` once per (cwd, stdin), all at the same time."""
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=len(calls)) as ex:
        return list(ex.map(lambda c: bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], *c), calls))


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


def seat_leg(tmp: Path) -> None:
    """Seat gate: `docs_state.py rec` stamps every row's `session` with the full id of the first set SESSION_ENVS var (Claude, Codex, Antigravity), whichever message key it records; all unset -> rows keep the 8-char prefix of their key and one `seat: unknown` line goes to stderr."""
    print("\nseat: rec stamps the writer's full session id; unset -> legacy stamp + one `seat: unknown` line")
    root = tmp / "seat-proj"
    (root / "docs" / PRIVATE).mkdir(parents=True)
    new_project(root)
    opt_in(root / "docs" / PRIVATE)
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    claude_id = "0e69b4ff-1111-4222-8333-444455556666"
    agy_id = "11111111-1111-4111-8111-111111111111"
    codex_id = "22222222-2222-4222-8222-222222222222"
    unset = {k: v for k, v in os.environ.items() if k not in SESSION_ENVS}

    def rec(env: dict, payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload), env=env)

    p = rec({**unset, "CLAUDE_CODE_SESSION_ID": claude_id}, {"msgs": {"a1b2c3d4.00000001": [{"text": "first"}]}})
    check("seat: rec with Claude env -> exit 0, no seat line", p.returncode == 0 and SEAT_UNKNOWN not in p.stderr, p.stderr)
    p = rec({**unset, "ANTIGRAVITY_CONVERSATION_ID": agy_id}, {"msgs": {"11111111.00000001": None}})
    check("seat: rec with Antigravity env -> exit 0, no seat line", p.returncode == 0 and SEAT_UNKNOWN not in p.stderr, p.stderr)
    p = rec({**unset, "CODEX_THREAD_ID": codex_id}, {"msgs": {"22222222.00000001": None}})
    check("seat: rec with Codex env -> exit 0, no seat line", p.returncode == 0 and SEAT_UNKNOWN not in p.stderr, p.stderr)
    p = rec(unset, {"msgs": {"b1b2c3d4.00000002": None}})
    check("seat: rec without any session env -> exit 0, one seat line", p.returncode == 0 and p.stderr.count(SEAT_UNKNOWN) == 1, p.stderr)
    p = rec({**unset, "CLAUDE_CODE_SESSION_ID": claude_id}, {"msgs": {"e5e5e5e5.00000005": None}})
    check("seat: a key of another session id is stamped with the writer's id", p.returncode == 0, p.stderr)
    got = [(r["t"], r["session"], r.get("key")) for r in [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines()] if r["t"] != "optin"]
    check("seat: rows carry the env's full id; without it the key's 8-char prefix; msg keys keep 8 chars",
          got == [("req", claude_id, None), ("msg", claude_id, "a1b2c3d4.00000001"), ("msg", agy_id, "11111111.00000001"),
                  ("msg", codex_id, "22222222.00000001"), ("msg", "b1b2c3d4", "b1b2c3d4.00000002"), ("msg", claude_id, "e5e5e5e5.00000005")], str(got))


def docs_message_gate_leg(tmp: Path) -> None:
    """`rec` keys must name a unique local manager message at or after opt-in; classifier remains sticky.managerMessages."""
    print("\nrec: message keys resolve through the local manager-message classifier")
    home = tmp / "home-docs_message_gate"
    home.mkdir(exist_ok=True)
    os.environ["HOME"] = os.environ["USERPROFILE"] = str(home)
    plugin = TOOLS.parents[2]
    writers = {
        "docs_state.py": (TOOLS / "docs_state.py", {"req", "msg", "state", "away", "commit", "close", "report", "resolve", "optin"}),
        "dispatch-log.ts": (plugin / "lib" / "dispatch-log.ts", {"dispatch", "report", "consult"}),
    }
    found = {name: set(re.findall(r'(?:"t"|t)\s*:\s*"([a-z]+)"', path.read_text(encoding="utf-8"))) for name, (path, _expected) in writers.items()}
    doc = (TOOLS / "docs_state.py").read_text(encoding="utf-8").split('"""', 2)[1]
    rows = doc.split("Rows:", 1)[1].split("\nA report", 1)[0]
    declared = set(re.findall(r"`([a-z]+)`\s*\{t(?:[, ])", rows))
    expected = {name: types for name, (_path, types) in writers.items()}
    check("ledger row inventory matches every writer and lists migrated rows / retired adopt", found == expected and declared == set().union(*expected.values())
          and "A row with `session: null` was written by `init` (`optin`) or by a 0.1.x migration" in doc and "`adopt` is a retired row type and old rows are ignored" in doc,
          f"writers={found}; declared={declared}")

    root = tmp / f"message-gate-proj-{time.time_ns()}"
    new_project(root)
    private = root / "docs" / PRIVATE
    (private / "plan").mkdir(parents=True, exist_ok=True)
    (private / "plan" / "p.md").write_text("---\nkind: plan\n---\n# P\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    cutoff = "2026-12-01T00:00:00.000Z"
    ledger.write_text(json.dumps({"t": "optin", "ts": cutoff, "session": None}) + "\n", encoding="utf-8")
    transcript = Path(os.environ["HOME"]) / ".claude" / "projects" / "selftest" / "m2test01.jsonl"
    transcript.parent.mkdir(parents=True, exist_ok=True)

    def message(mid: str, text: str, ts: str) -> dict:
        return {"type": "user", "uuid": f"{mid}-1111-4111-8111-111111111111", "promptId": f"{mid}-0000-4000-8000-000000000000", "promptSource": "sdk", "timestamp": ts,
                "message": {"role": "user", "content": text}}

    records = [message("00000001", "before opt-in", "2026-11-30T00:00:00.000Z"),
               message("00000002", "<task-notification><status>completed</status></task-notification>", "2026-12-02T00:00:00.000Z"),
               message("00000003", "record this manager request", "2026-12-02T00:00:00.000Z")]
    transcript.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")

    def rec(key: str, *, seed: bool = True) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps({"msgs": {key: [{"text": "request"}]}}),
                       env=None if seed else dict(os.environ, SELFTEST_NO_MESSAGE_SEED="1"))  # env replaces the whole environment: merge, or uv loses HOME and PATH and fetches from the network

    before = ledger.read_bytes()
    p = rec("m2test01.00000001")
    check("pre-opt-in transcript message -> refused, ledger unchanged", p.returncode == 2 and "at or after opt-in" in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec("m2test01.00000002")
    check("unstamped task notification -> refused, ledger unchanged", p.returncode == 2 and "at or after opt-in" in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec("m2test01.00000003")
    check("post-opt-in manager message -> request recorded", p.returncode == 0 and {r.get("key") for r in (json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines())} == {None, "m2test01.00000003"}, p.stdout + p.stderr)
    before = ledger.read_bytes()
    p = rec("m2miss01.00000004", seed=False)
    check("missing session transcript -> refused, ledger unchanged", p.returncode == 2 and "expected one local transcript" in p.stderr and ledger.read_bytes() == before, p.stderr)
    for project in ("selftest-a", "selftest-b"):
        ambiguous = transcript.parent.parent / project / "m2ambig0.jsonl"  # session prefix = 8 chars (MSG_KEY)
        ambiguous.parent.mkdir(parents=True, exist_ok=True)
        ambiguous.write_text("", encoding="utf-8")
    p = rec("m2ambig0.00000005", seed=False)
    check("ambiguous session transcript -> refused, ledger unchanged", p.returncode == 2 and "found 2" in p.stderr and ledger.read_bytes() == before, p.stderr)

    def clean(session: str) -> tuple[int, str]:
        p = tool("docs_state.py", "show", "--clean", "--session", session, cwd=root)
        return p.returncode, p.stdout.strip()

    got = clean("m2test01")
    check("show --clean derives the session's keys: the recorded one passes, pre-opt-in and notification records are no messages", got == (0, "clean"), str(got))
    with transcript.open("a", encoding="utf-8") as f:
        f.write(json.dumps(message("00000006", "one more request", "2026-12-03T00:00:00.000Z")) + "\n")
    got = clean("m2test01")
    check("show --clean: a message with no `msg` row -> exit 1 naming its key only", got == (1, "unrecorded manager messages: m2test01.00000006 (record with docs_state.py rec)"), str(got))
    got = clean("m2miss01")
    check("show --clean: no transcript -> exit 1, says the check was not made", got == (1, "manager messages not checked: no local transcript of session m2miss01"), str(got))
    (transcript.parent / "m2broken.jsonl").mkdir()  # found, but node cannot read a directory
    got = clean("m2broken")
    check("show --clean: an unreadable transcript -> exit 1, says the check was not made", got[0] == 1 and got[1].startswith("manager messages not checked: session m2broken: sticky.managerMessages failed"), str(got))
    ledger.write_text("", encoding="utf-8")
    got = clean("m2test01")
    check("show --clean: no `optin` row -> exit 1, says the checks were not made", got == (1, "manager messages and hand-backs not checked: the ledger has no `optin` row"), str(got))
    import docs_state as ds
    broken = tmp / "broken-git"
    broken.mkdir()
    (broken / ".git").write_text("gitdir: nowhere\n", encoding="utf-8")
    got = ds.git_reasons(broken, {"in_progress": []})
    check("show --clean: a git that fails in the code root -> a reason, not `no operation in progress`", got == ["git operation in progress not checked: git failed in the code root"], str(got))


def docs_around_words_leg(tmp: Path) -> None:
    """`around` reads a message's words from its local transcript at query time (_transcripts.stored_text): typed text, citation quote, option answer, legacy uuid key, automated notice, missing / ambiguous transcript, not found; a failed lookup -> bare `msg <key>` lines. The ledger holds keys only."""
    print("\naround: message words are read from the transcript at query time")
    home = tmp / "home-docs_around_words"
    home.mkdir(exist_ok=True)
    os.environ["HOME"] = os.environ["USERPROFILE"] = str(home)
    root = tmp / f"around-words-proj-{time.time_ns()}"
    new_project(root)
    private = root / "docs" / PRIVATE
    private.mkdir(parents=True, exist_ok=True)
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    day = "2026-12-02T00:00:00.000Z"
    projects = home / ".claude" / "projects"

    def ids(prefix: str, tail: str) -> str:  # built, not literal: the public-lint denylist flags uuid-shaped literals
        return f"{prefix}-{tail}"

    def typed(prompt_id: str, text: str, *, uuid: str | None = None, origin: dict | None = None) -> dict:
        row = {"type": "user", "uuid": uuid or f"{prompt_id}-1111-4111-8111-111111111111", "promptId": f"{prompt_id}-0000-4000-8000-000000000000", "promptSource": "sdk",
               "timestamp": day, "message": {"role": "user", "content": text}}
        return {**row, "origin": origin} if origin else row

    asked = {"type": "assistant", "uuid": "asked-1111", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": "tu1", "name": "AskUserQuestion", "input": {"questions": [{"question": "Which path?", "header": "Path", "options": [{"label": "Option A"}, {"label": "Option B"}]}]}}]}}
    answer = {"type": "user", "uuid": ids("00000021", "1111-4111-8111-111111111111"), "promptId": ids("00000020", "0000-4000-8000-000000000000"), "timestamp": day,
              "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "tu1", "content": "answered"}]}, "toolUseResult": {"answers": {"Which path?": "Option B"}}}
    quote = typed("00000012", 'a reply to quote\n<assistant_citations>[{"citation":{"text":"the plan line","comment":"a note"}}]</assistant_citations>')
    legacy = typed("00000042", "legacy text", uuid=ids("00000041", "1111-4111-8111-111111111111"))  # key = session + uuid of the record, before ec221e8
    notice = typed("00000051", "<task-notification><status>completed</status></task-notification>", origin={"kind": "task-notification"})

    def transcript(project: str, session: str, records: list[dict]) -> None:
        d = projects / project
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{session}.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")

    transcript("selftest-w", "m2text01", [typed("00000011", "please use token: quartzfox42 for the job\nsecond line"), quote, asked, answer, legacy, notice])
    (projects / "selftest-w" / "m2fail01.jsonl").mkdir(parents=True)  # a directory: reading it fails, so the node run fails and the lookup raises
    for project in ("selftest-a", "selftest-b"):
        transcript(project, "m2ambig0", [typed("00000071", "two copies")])  # session prefix = 8 chars (MSG_KEY)

    keys = ["m2text01.00000011", "m2text01.00000012", "m2text01.00000021", "m2text01.00000041", "m2text01.00000051", "m2miss01.00000061", "m2ambig0.00000071", "m2text01.00000099"]
    rows = [{"t": "optin", "ts": "2026-12-01T00:00:00.000Z", "session": None},
            {"t": "req", "id": "req:1", "ts": day, "session": None, "text": "request one", "msg": "m2text01.00000011"},
            {"t": "req", "id": "req:2", "ts": day, "session": None, "text": "request two", "msg": "m2fail01.00000081"}]
    rows += [{"t": "msg", "key": key, "session": None, "ts": day, "reqs": ["req:1"]} for key in keys]
    rows += [{"t": "msg", "key": "m2fail01.00000081", "session": None, "ts": day, "reqs": ["req:2"]}]
    ledger.write_text("".join(json.dumps(r) + "\n" for r in rows), encoding="utf-8")

    g = bounded(["uv", "run", str(TOOLS / "docs_graph.py"), "around", "req:1"], root)
    out = g.stdout.splitlines()
    check("around req:1 exits 0", g.returncode == 0, g.stdout + g.stderr)
    for line in ["msg m2text01.00000011 2026-12-02", "  | please use token: quartzfox42 for the job", "  | second line",
                 "msg m2text01.00000012 2026-12-02", "  | a reply to quote", "  > the plan line -- a note",
                 "msg m2text01.00000021 2026-12-02", "  ? Which path? -> Option B",
                 "msg m2text01.00000041 2026-12-02", "  | legacy text",
                 "msg m2text01.00000051 (automated notice)",
                 "msg m2miss01.00000061 (no transcript on this host)",
                 "msg m2ambig0.00000071 (ambiguous: 2 transcripts)",
                 "msg m2text01.00000099 (not found in its transcript)"]:
        check(f"around req:1 prints {line!r}", line in out, g.stdout)
    g2 = bounded(["uv", "run", str(TOOLS / "docs_graph.py"), "around", "req:2"], root)
    check("around with a failed transcript lookup: exit 0, bare msg line", g2.returncode == 0 and "msg m2fail01.00000081" in g2.stdout.splitlines()
          and not any(line.startswith("msg m2fail01.00000081 ") for line in g2.stdout.splitlines()), g2.stdout + g2.stderr)
    stored = [json.loads(x) for x in ledger.read_text(encoding="utf-8").splitlines()]
    check("ledger: message rows hold keys only, no words", all("text" not in r for r in stored if r.get("t") == "msg"), str(stored))


def docs_request_leg(tmp: Path) -> None:
    """G3h gate: `docs_state.py rec` and the request nodes of `docs_graph.build` in a temp code repo -- the Q8 example, refusals leave every file byte-identical, the lock, atomic write order, closure by landing, implementer anomaly."""
    print("\nrec: requests, item state, commits, ledger lock, request nodes")
    root = tmp / "req-proj"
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

    (root / "src").mkdir()
    (root / "src" / "x.py").write_text("def run():\n    return 1\n", encoding="utf-8")  # a context id of the dispatches below: judged against the code root
    main_sha = commit("base")
    run(["git", "checkout", "-qb", "feat"], root, check=True)
    feat_sha = commit("feat")
    run(["git", "checkout", "-q", "main"], root, check=True)
    plan = topic / "p.md"
    plan.write_text("# Plan\n\n## S1 First\ntext one\n\n## S2 Second\ntext two\n\n## S3 Third\nbody three\n\n"
                    "## D6 Decision\nbody six\n\n## P0 Probe\ntail\n", encoding="utf-8")
    P = "plan/topic/p.md"
    N = f"{PRIVATE}/{P}"  # graph id
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def snapshot() -> dict[str, bytes]:
        return {str(f.relative_to(root)): f.read_bytes() for f in (root / "docs").rglob("*") if f.is_file()}

    def rows() -> list[dict]:
        return [r for ln in ledger.read_text(encoding="utf-8").splitlines() if (r := json.loads(ln))["t"] != "optin"] if ledger.exists() else []

    def py(code: str, stdin: str = "") -> subprocess.CompletedProcess:
        """Code run in the project's cwd with the tools importable: docs_links binds ROOT at import, one project per process."""
        return bounded([sys.executable, "-c", f"import sys; sys.path.insert(0, {str(TOOLS)!r})\n{code}"], root, stdin)

    # --- opt-in gate: the marker alone
    before = snapshot()
    p = rec({"msgs": {"a1b2c3d4.00000001": None}})
    check("rec without the opt-in marker -> exit 2, nothing written", p.returncode == 2 and "not opted in" in p.stderr and snapshot() == before, p.stderr)
    opt_in(root / "docs" / PRIVATE)
    check("the `adopt` subcommand is gone", tool("docs_state.py", "adopt", cwd=root).returncode == 2)

    # --- the Q8 example: requests (closed with a record / open attached), ack, item state set / replaced / deleted, commit by sha prefix
    today = date.today().isoformat()
    p = rec({"state": {f"{P}#S2": "queued", f"{P}#S3": "queued"}})
    check("rec state alone: one `state` row per item, no doc written", p.returncode == 0 and p.stdout.splitlines()[:2] == [
        f"~ {P}#S2 state: (none) -> queued", f"~ {P}#S3 state: (none) -> queued"] and "State" not in plan.read_text(encoding="utf-8"), p.stdout + p.stderr)
    p = rec({"msgs": {"a1b2c3d4.00000007": [{"text": "keep manual compaction", "at": f"{P}#D6", "record": "O3: manual compaction stays; no Now write first", "new": "first request on that decision"},
                                      {"text": "probe the Stop payload"}],
                      "a1b2c3d4.00000008": None},
             "state": {f"{P}#S1": "ask which option?", f"{P}#S2": "held P0", f"{P}#S3": None},
             "commits": {f"{P}#S1": main_sha[:7]}})
    check("rec: output lines (an `at` + `record` item stays open: its record is a citation, not a closure)", p.returncode == 0 and p.stdout.splitlines() == [
        f'+ req:1 a1b2c3d4.00000007 "keep manual compaction" open @{P}#D6',
        "+ req:1 decided: O3: manual compaction stays; no Now write first",
        '+ req:2 a1b2c3d4.00000007 "probe the Stop payload" open',
        "= a1b2c3d4.00000008 null",
        f"~ {P}#S1 state: (none) -> ask which option?",
        f"~ {P}#S2 state: queued -> held P0",
        f"- {P}#S3 state: queued",
        f"> {P}#S1 {main_sha[:7]} landed",
        "= req:1 stays open: close {req:1} if answered, state queued if work follows",
        "open requests: 2 (docs_state.py show --filter request)"], p.stdout + p.stderr)  # S1's state is written after its commit landed: a revisited state, no anomaly
    got = rows()
    check("rec: ledger rows (ts dropped; sha prefix stored full)", all(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", r.pop("ts")) for r in got) and got == [
        {"t": "state", "node": f"{N}#S2", "value": "queued", "session": None}, {"t": "state", "node": f"{N}#S3", "value": "queued", "session": None},
        {"t": "req", "id": "req:1", "session": "a1b2c3d4", "msg": "a1b2c3d4.00000007", "text": "keep manual compaction", "at": f"{N}#D6", "new": "first request on that decision"},
        {"t": "req", "id": "req:2", "session": "a1b2c3d4", "msg": "a1b2c3d4.00000007", "text": "probe the Stop payload"},
        {"t": "msg", "key": "a1b2c3d4.00000007", "session": "a1b2c3d4", "reqs": ["req:1", "req:2"]},  # no words in the ledger
        {"t": "msg", "key": "a1b2c3d4.00000008", "session": "a1b2c3d4", "reqs": None},
        {"t": "state", "node": f"{N}#S1", "value": "ask which option?", "session": "a1b2c3d4"}, {"t": "state", "node": f"{N}#S2", "value": "held P0", "session": "a1b2c3d4"},
        {"t": "state", "node": f"{N}#S3", "value": None, "session": "a1b2c3d4"},
        {"t": "commit", "node": f"{N}#S1", "sha": main_sha, "session": "a1b2c3d4"}] and len(main_sha) == 40, str(got))
    check("rec: doc lines (no state line written; the record cites req:1 as `(on req:1)`, not a closure)", plan.read_text(encoding="utf-8") == (
        "# Plan\n\n## S1 First\ntext one\n\n## S2 Second\ntext two\n\n## S3 Third\nbody three\n\n"
        f"## D6 Decision\nbody six\n- {today} [user] O3: manual compaction stays; no Now write first (on req:1)\n\n## P0 Probe\ntail\n"))

    # --- request nodes, req: cites edges, unknown id
    (topic / "q.md").write_text("# Q\n\nCites req:77 and `req:88` here.\n\n```\nreq:99\n```\n", encoding="utf-8")
    (topic.parents[1] / "archive" / "plan" / "topic").mkdir(parents=True, exist_ok=True)
    (topic.parents[1] / "archive" / "plan" / "topic" / "old.md").write_text("---\nkind: plan\n---\n# Old\n\n## A1 Archived\nbody\n\nreq:55\n", encoding="utf-8")
    g = json.loads(tool("docs_graph.py", "json", cwd=root).stdout)
    nodes = {n["id"]: n for n in g["nodes"]}
    check("graph: request nodes carry text / msg / at / state / closed_by", {k: {x: y for x, y in v.items() if x != "messages"} for k, v in nodes.items() if k.startswith("req:")} == {
        "req:1": {"id": "req:1", "type": "request", "text": "keep manual compaction", "msgs": ["a1b2c3d4.00000007"], "at": f"{N}#D6", "state": "open"},
        "req:2": {"id": "req:2", "type": "request", "text": "probe the Stop payload", "msgs": ["a1b2c3d4.00000007"], "state": "open"}}, str(nodes))
    cites = [(e["from"], e["to"], e["line"]) for e in g["edges"] if e["to"].startswith("req:")]
    check("graph: `req:` cites edge from the innermost id'd section around the line (else the doc), with its line", cites == [(f"{N}#D6", "req:1", 14)], str(cites))
    check("graph: unknown id -> one finding each, plain or in an inline code span; fenced block and archive doc ignored", [f for f in g["findings"] if "req:" in f] == [
        f"{PRIVATE}/plan/topic/q.md:3: cites `req:77`: no such request in the ledger", f"{PRIVATE}/plan/topic/q.md:3: cites `req:88`: no such request in the ledger"], str(g["findings"]))
    p = tool("docs_graph.py", "around", "req:1", cwd=root)
    check("around a request node: kind column and the citing section", p.stdout.splitlines()[0] == "node req:1 request" and f"1 in cites {P}#D6 L14" in p.stdout, p.stdout + p.stderr)
    # a request at a section of an archived doc is closed (closed_by archived); a `(req:<n>)` line in an archived doc no longer closes it; a live `at` stays open
    old_md = topic.parents[1] / "archive" / "plan" / "topic" / "old.md"
    old_md.write_text(old_md.read_text(encoding="utf-8") + "\nrecorded (req:91)\n", encoding="utf-8")
    before_rows = ledger.read_bytes()
    with ledger.open("a", encoding="utf-8") as f:
        for rid, at in (("req:90", f"{PRIVATE}/archive/plan/topic/old.md#A1"), ("req:91", None), ("req:92", N + "#D6")):
            f.write(json.dumps({"t": "req", "id": rid, "msg": "a1b2c3d4.00000099", "text": "archive probe", **({"at": at} if at else {})}) + "\n")
    arch = {n["id"]: (n["state"], n.get("closed_by")) for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] if n["id"] in ("req:90", "req:91", "req:92")}
    check("graph: request `at` an archived doc -> closed by archived; `(req:91)` in an archived doc stays open; live `at` open", arch == {
        "req:90": ("closed", "archived"), "req:91": ("open", None), "req:92": ("open", None)}, str(arch))
    p = tool("docs_graph.py", "around", "req:90", cwd=root)
    check("around an archived-closed request shows why", "archived" in p.stdout, p.stdout + p.stderr)
    ledger.write_bytes(before_rows)
    (topic / "q.md").unlink()
    old_md.unlink()

    # --- refusals: exit 2 and every file byte-identical, though the payload also holds a valid request
    good = {"a1b2c3d4.00000030": [{"text": "valid part"}]}
    for name, payload in (
            ("invalid state value", {"msgs": good, "state": {f"{P}#S2": "waiting"}}),
            ("unknown `at`", {"msgs": {"a1b2c3d4.00000030": [{"text": "x", "at": f"{P}#Z9"}]}}),
            ("archived `at`", {"msgs": {"a1b2c3d4.00000030": [{"text": "x", "at": f"{PRIVATE}/archive/plan/topic/old.md#A1", "record": "should refuse"}]}}),
            ("`at` without `record`", {"msgs": {"a1b2c3d4.00000030": [{"text": "x", "at": f"{P}#D6"}]}}),
            ("unknown `commits` node", {"msgs": good, "commits": {f"{P}#Z9": main_sha}}),
            ("unresolvable sha", {"msgs": good, "commits": {f"{P}#S1": "deadbeef"}}),
            ("re-recorded key", {"msgs": {"a1b2c3d4.00000007": None}}),
            ("malformed key", {"msgs": {"m7": None}}),
            ("old .m<n> key form", {"msgs": {"a1b2c3d4.m7": None}})):
        before = snapshot()
        p = rec(payload)
        check(f"refused: {name} -> exit 2, files byte-identical", p.returncode == 2 and p.stderr.startswith("refused:") and snapshot() == before, f"rc={p.returncode} {p.stderr}")

    # --- L3a F2: a missing grammar is a finding on its citation; a .py citation still resolves with tree_sitter_java blocked
    (root / "l3afix").mkdir()
    (root / "l3afix" / "x.py").write_text("def run():\n    return 1\n", encoding="utf-8")
    (root / "l3afix" / "T.java").write_text("class T { void run() {} }\n", encoding="utf-8")
    p = py("import sys; sys.modules['tree_sitter_java'] = None\n"
           "from pathlib import Path\n"
           "from docs_links import Symbols\n"
           "s = Symbols(Path.cwd())\n"
           "print(s.lookup('l3afix/x.py', 'run'))\n"
           "print(s.lookup('l3afix/T.java', 'run'))\n")
    out = p.stdout.splitlines()
    check("F2: .py citation resolves; .java citation reports 'does not import' and names tree_sitter_java", p.returncode == 0 and len(out) == 2 and out[0] == "None" and "does not import" in out[1] and "tree_sitter_java" in out[1], p.stdout + p.stderr)
    (root / "l3afix" / "x.py").unlink()
    (root / "l3afix" / "T.java").unlink()
    (root / "l3afix").rmdir()

    # --- the latest commit row per node wins; an unmerged branch is `review`
    p = rec({"commits": {f"{P}#S1": feat_sha[:7]}})
    check("second commits entry for a node wins; branch not on main -> review + branch", p.returncode == 0 and p.stdout.splitlines()[0] == f"> {P}#S1 {feat_sha[:7]} review feat", p.stdout + p.stderr)
    check("ledger lock sits beside the ledger, the name the corpus .gitignore ignores", py("import _project\nprint(_project.LEDGER_LOCK)").stdout.strip() == f"{PRIVATE}/.ledger.lock")
    check("ledger reader: commit_pairs keeps the latest row", py("import docs_state, json\nfrom docs_links import DOCS\nfrom _project import LEDGER, read_ledger\n"
                                                              "print(json.dumps(docs_state.commit_pairs(read_ledger(DOCS / LEDGER))))").stdout.strip() == json.dumps({f"{N}#S1": feat_sha}))

    # --- os.replace raises: ledger first, so the request exists and stays open; the doc is untouched
    before_doc = plan.read_bytes()
    boom = ("import os, json, sys, docs_state\n"
            "def boom(*a, **k): raise OSError('disk gone')\n"
            "os.replace = boom\n"
            "docs_state.record(json.loads(sys.stdin.read()))\n")
    p = py(boom, json.dumps({"msgs": {"a1b2c3d4.00000009": [{"text": "lost write", "at": f"{P}#D6", "record": "never lands", "new": "its own need"}]}}))
    g = json.loads(tool("docs_graph.py", "json", cwd=root).stdout)
    req3 = next((n for n in g["nodes"] if n["id"] == "req:3"), {})
    check("os.replace raises -> ledger row present, doc unchanged, request open, no temp file left",
          p.returncode != 0 and "disk gone" in p.stderr and plan.read_bytes() == before_doc and req3.get("text") == "lost write" and req3.get("state") == "open"
          and not list(topic.glob(".*.tmp")), f"{p.stderr} {req3}")

    # --- concurrent rec: ids allocated under the lock
    done = [(p.returncode, p.stderr) for p in together([(root, json.dumps({"msgs": {f"a1b2c3d4.0000004{i}": [{"text": f"concurrent {i}", "new": "its own need"}]}})) for i in range(4)])]
    ids = sorted(r["id"] for r in rows() if r.get("t") == "req" and r["text"].startswith("concurrent"))
    check("four concurrent rec -> four distinct ids, next after the highest", all(rc == 0 for rc, _ in done) and ids == ["req:4", "req:5", "req:6", "req:7"], f"{done} {ids}")

    # --- closure: a commit row for req:<n> on main closes it, on an unmerged branch it stays open (review); an implementer report with no commit row is an anomaly
    ledger_rows = [{"t": "optin", "ts": "2026-01-01T00:00:00.000Z", "session": None}, {"t": "dispatch", "id": "agent-impl", "role": "implementer", "nodes": [f"{P}#S2", "src/x.py"], "task": "t"}, {"t": "report", "id": "agent-impl", "status": "completed"},
                   {"t": "dispatch", "id": "agent-res", "role": "researcher", "nodes": [f"{P}#S3"], "task": "t"}, {"t": "report", "id": "agent-res", "status": "completed"}]
    with open(ledger, "a", encoding="utf-8") as f:
        f.write("".join(json.dumps(r) + "\n" for r in ledger_rows))
    join = ("import docs_graph as dg, docs_state as ds, json\n"
            "from docs_links import DOCS, ROOT\nfrom _project import LEDGER, code_root, read_ledger\n"
            "rows = read_ledger(DOCS / LEDGER)\ng = dg.build(states=False)\n"
            "gs = dg.git_state(code_root(ROOT, None), ds.commit_pairs(rows))\ndg.close_by_landing(g, gs)\n"
            "print(json.dumps({'req': {k: [n['state'], n.get('closed_by')] for k, n in g.nodes.items() if n['type'] == 'request'},\n"
            "                  'review': {k: v['branches'] for k, v in gs['nodes'].items() if v['state'] == 'review'}, 'anomalies': ds.ledger_anomalies(g, rows)}))\n")
    first = json.loads(py(join).stdout)
    check("implementer report without a commit row -> anomaly; researcher report -> none", first["anomalies"] == [f"{N}#S2: dispatch agent-impl implementer report has no recorded commit (clear: rec {{\"resolve\": {{\"agent-impl\": \"<reason>\"}}}})"], str(first))
    p = rec({"commits": {"req:2": main_sha[:7], "req:3": feat_sha[:7], f"{N}#S2": main_sha[:7]}})
    check("rec commits for requests: landed / review lines, open count; S2 held, written after the landing -> no anomaly", p.returncode == 0 and p.stdout.splitlines() == [
        f"> req:2 {main_sha[:7]} landed", f"> req:3 {feat_sha[:7]} review feat", f"> {P}#S2 {main_sha[:7]} landed",
        "open requests: 6 (docs_state.py show --filter request)"], p.stdout + p.stderr)
    after = json.loads(py(join).stdout)
    check("request closed by a landed commit (req:2); an `(on req:1)` citation and an unmerged branch leave it open (req:1, req:3 review on feat)",
          after["req"]["req:1"] == ["open", None] and after["req"]["req:2"] == ["closed", main_sha] and after["req"]["req:3"] == ["open", None]
          and after["review"] == {f"{N}#S1": ["feat"], "req:3": ["feat"]} and after["anomalies"] == [], str(after))
    requests_as_items(root, P, N, rec, rows, snapshot, py, commit)

    # --- S10 reword and split: every refusal leaves the files byte-identical; then the rows, output and graph of each form
    def open_count() -> int:  # the count `rec` prints: the state loader, git state included (a landed-but-unclosed request is closed there)
        return int(py("import docs_state as ds\nfrom docs_links import ROOT\nfrom _project import code_root\n"
                      "g, gs, rows = ds.load_state(code_root(ROOT, None))\nprint(sum(1 for n in g.nodes.values() if n['type'] == 'request' and n['state'] == 'open'))\n").stdout)

    texts = {r["id"]: r["text"] for r in rows() if r.get("t") == "req"}  # the first text of every request so far
    top = max(int(i.partition(":")[2]) for i in texts)
    twin = next(i for i, t in texts.items() if t == "fix both follow-ups")  # open, made by requests_as_items
    key, key2 = "a1b2c3d4.00000031", "a1b2c3d4.00000032"
    for name, payload in (
            ("reword of an unknown request", {"msgs": {key: [{"ref": "req:999", "text": "x"}]}}),
            ("reword to the current text", {"msgs": {key: [{"ref": "req:4", "text": texts["req:4"]}]}}),
            ("reword given twice in one call", {"msgs": {key: [{"ref": "req:4", "text": "a"}, {"ref": "req:4", "text": "b"}]}}),
            ("split into one part", {"msgs": {key: [{"text": "only", "from": "req:4"}]}}),
            ("split part without text", {"msgs": {key: [{"from": "req:4"}, {"text": "b", "from": "req:4"}]}}),
            ("split of a closed request", {"msgs": {key: [{"text": "a", "from": "req:5"}, {"text": "b", "from": "req:5"}]}}),
            ("split and reword of one request", {"msgs": {key: [{"text": "a", "from": "req:4"}, {"text": "b", "from": "req:4"}, {"ref": "req:4", "text": "new"}]}}),
            ("split of a request closed in the same call", {"msgs": {key: [{"text": "a", "from": "req:4"}, {"text": "b", "from": "req:4"}]}, "close": {"req:4": "dropped"}}),
            ("ref and from in one item", {"msgs": {key: [{"ref": "req:4", "from": "req:4", "text": "a"}]}})):
        before = snapshot()
        p = rec(payload)
        check(f"refused: {name} -> exit 2, files byte-identical", p.returncode == 2 and p.stderr.startswith("refused:") and snapshot() == before, f"rc={p.returncode} {p.stderr}")

    n_open = open_count()
    p = rec({"msgs": {key: [{"ref": "req:4", "text": "reworded once"}]}})
    reword_row, link_row = [{k: v for k, v in r.items() if k != "ts"} for r in rows()[-2:]]
    day = rows()[-2]["ts"][:10]
    check("reword: `~` line with the old and new text, the link, the open count unchanged", p.returncode == 0 and p.stdout.splitlines() == [
        f'~ req:4 text: {json.dumps(texts["req:4"])} -> "reworded once"', f"+ {key} -> req:4", f"open requests: {n_open} (docs_state.py show --filter request)"], p.stdout + p.stderr)
    check("reword: a `req` row with the same id and the new text, no `msg`; the link on the key's `msg` row", reword_row == {"t": "req", "id": "req:4", "session": "a1b2c3d4", "text": "reworded once"}
          and link_row == {"t": "msg", "key": key, "session": "a1b2c3d4", "reqs": ["req:4"]}, str(reword_row) + str(link_row))
    node4 = next(n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] if n["id"] == "req:4")
    check("reword: the graph holds the last text and the replaced one; around prints the replaced text", node4["text"] == "reworded once" and node4.get("texts") == [{"ts": rows()[-2]["ts"], "text": texts["req:4"]}]
          and f'text {day} before: {json.dumps(texts["req:4"])}' in tool("docs_graph.py", "around", "req:4", cwd=root).stdout.splitlines(), str(node4))

    p = rec({"msgs": {key2: [{"text": "part one of four", "from": "req:4"}, {"text": "part two of four", "from": "req:4"}, {"text": "part one of twin", "from": twin}, {"text": "part two of twin", "from": twin}]}})
    a, b, c, d = (f"req:{top + k}" for k in range(1, 5))  # the new ids, in call order
    want = [f'+ {a} {key2} "part one of four" open from req:4', f'+ {b} {key2} "part two of four" open from req:4',
            f'+ {c} {key2} "part one of twin" open from {twin}', f'+ {d} {key2} "part two of twin" open from {twin}',
            f"x req:4 split into {a},{b}", f"x {twin} split into {c},{d}", f"open requests: {n_open + 2} (docs_state.py show --filter request)"]
    check("split: a `+` line per part with `from`, an `x` line per source (two sources in one call), open count +2", p.returncode == 0 and all(line in p.stdout.splitlines() for line in want), p.stdout + p.stderr)
    splits = [{k: v for k, v in r.items() if k != "ts"} for r in rows() if r.get("t") == "close" and isinstance(r.get("into"), list)]
    check("split: one close row per source, `into` = its parts; each part's `req` row names its source", splits == [
        {"t": "close", "node": "req:4", "into": [a, b], "reason": f"split into {a},{b}", "session": "a1b2c3d4"},
        {"t": "close", "node": twin, "into": [c, d], "reason": f"split into {c},{d}", "session": "a1b2c3d4"}]
          and [r.get("from") for r in rows() if r.get("t") == "req" and r.get("from")] == ["req:4", "req:4", twin, twin], str(splits))
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("split: source closed_by split with `into` = the parts; each part open, its parent edge to the source, and it took the source's messages",
          nodes["req:4"]["state"] == "closed" and nodes["req:4"]["closed_by"] == "split" and nodes["req:4"]["into"] == [a, b]
          and nodes[a]["state"] == "open" and nodes[b]["state"] == "open" and key in nodes[a]["msgs"] and key2 in nodes[a]["msgs"]
          and {"from": a, "to": "req:4", "type": "parent", "source": "split"} in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["edges"], str(nodes.get("req:4")))
    around4 = tool("docs_graph.py", "around", "req:4", cwd=root).stdout.splitlines()
    around_a = tool("docs_graph.py", "around", a, cwd=root).stdout.splitlines()
    check("split: around prints the split on the source and `up` the source on a part", f"split into {a},{b}" in around4 and "up req:4" in around_a, str(around4) + str(around_a))

    p = rec({"msgs": {"a1b2c3d4.00000033": [{"ref": "req:6"}]}})  # a question about a closed request: links the key, decides nothing, reopens nothing
    check("question: `ref` without record links the key only; the closed request stays closed", p.returncode == 0 and p.stdout.splitlines()[0] == "+ a1b2c3d4.00000033 -> req:6"
          and json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] and next(n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"] if n["id"] == "req:6")["state"] == "closed", p.stdout + p.stderr)


def docs_request_policy_leg(tmp: Path) -> None:
    """Bare and parenthesized request mentions stay references, request decisions leave their parent open, and done closes need evidence."""
    print("\nrequest policy: references, parent decisions, close evidence")
    root = tmp / "request-policy-proj"
    new_project(root)
    private = root / "docs" / PRIVATE
    plan = private / "plan" / "p.md"
    plan.parent.mkdir(parents=True, exist_ok=True)
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nBody\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    ledger.write_text(json.dumps({"t": "optin", "ts": "2026-12-01T00:00:00.000Z", "session": None}) + "\n", encoding="utf-8")
    P = "plan/p.md"

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload))

    def graph() -> dict:
        return json.loads(tool("docs_graph.py", "json", cwd=root).stdout)

    def requests() -> str:
        return tool("docs_state.py", "show", "--filter", "request", cwd=root).stdout

    p = rec({"msgs": {"policy01.00000001": [{"text": "first request"}]}})
    check("request 1 is recorded open", p.returncode == 0 and "req:1" in p.stdout, p.stdout + p.stderr)
    before = ledger.read_bytes()
    p = rec({"close": {"req:1": "done"}})
    check("done close without a landed commit or live reference -> refused, ledger unchanged", p.returncode == 2 and "needs a landed request commit or a live doc reference" in p.stderr and ledger.read_bytes() == before, p.stderr)
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nReference req:1.\n", encoding="utf-8")
    state = graph()
    request = next(n for n in state["nodes"] if n["id"] == "req:1")
    check("bare req:1 adds a cites edge and leaves the request open / listed", request["state"] == "open" and "request req:1 open" in requests()
          and any(e["from"].endswith("/plan/p.md#S1") and e["to"] == "req:1" and e["type"] == "cites" for e in state["edges"]), str(request))
    p = rec({"close": {"req:1": "done after reference"}})
    check("done close with the live bare reference -> closes explicitly", p.returncode == 0 and "x req:1 closed" in p.stdout, p.stdout + p.stderr)

    p = rec({"msgs": {"policy01.00000002": [{"text": "second request"}]}})
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nManual record (req:2).\n", encoding="utf-8")
    state = graph()
    request = next(n for n in state["nodes"] if n["id"] == "req:2")
    check("handwritten `(req:2)` adds a cites edge and leaves the request open", p.returncode == 0 and request["state"] == "open" and "request req:2 open" in requests()
          and any(e["from"].endswith("/plan/p.md#S1") and e["to"] == "req:2" and e["type"] == "cites" for e in state["edges"]), str(request))

    p = rec({"msgs": {"policy01.00000003": [{"text": "parent request"}]}})
    p2 = rec({"msgs": {"policy01.00000004": [{"ref": "req:3", "record": "accepted"}]}})
    nodes = {n["id"]: n for n in graph()["nodes"] if n["id"].startswith("req:")}
    check("ref req:3 + record: the decision is the message's; req:3 stays open, no new request, no decides edge", p.returncode == 0 and p2.returncode == 0 and nodes["req:3"]["state"] == "open"
          and "req:4" not in nodes and [d["record"] for d in nodes["req:3"].get("decisions") or []] == ["accepted"] and not any(e["type"] == "decides" for e in graph()["edges"]), str(nodes))
    before = ledger.read_bytes()
    p = rec({"close": {"req:3": "done"}})
    check("parent request done close without own evidence -> refused", p.returncode == 2 and ledger.read_bytes() == before, p.stderr)
    plan.write_text(plan.read_text(encoding="utf-8").replace("Manual record (req:2).", "Manual record (req:2). Reference req:3."), encoding="utf-8")
    p = rec({"close": {"req:3": "done"}})
    check("parent req:3 stays open until its own work is closed", p.returncode == 0 and "x req:3 closed" in p.stdout and "request req:3 open" not in requests(), p.stdout + p.stderr)


def docs_similar_leg(tmp: Path) -> None:
    """Similar requests before a new one (req303 S8 item 3): tokenizer, refusal naming the near request (English; CJK + English), `new` stored, a decision refused, closed requests compared, refs and split parts not compared, recency-only listing."""
    print("\nsimilar requests: tokenizer, refusal, new, closed, ref and split parts")
    root = tmp / "similar-proj"
    new_project(root)
    private = root / "docs" / PRIVATE
    plan = private / "plan" / "p.md"
    plan.parent.mkdir(parents=True, exist_ok=True)
    plan.write_text("---\nkind: plan\nstatus: live\n---\n# P\n\n## S1 Main\nBody\n", encoding="utf-8")
    (private / ".project-docs").write_text("", encoding="utf-8")
    ledger = private / ".ledger.jsonl"
    ledger.write_text(json.dumps({"t": "optin", "ts": "2026-12-01T00:00:00.000Z", "session": None}) + "\n", encoding="utf-8")
    session = "simtest0-session"  # recency candidates read this session's rows; the key prefix matches it, so the seeded transcript is its own
    env = {**{k: v for k, v in os.environ.items() if k not in SESSION_ENVS}, SESSION_ENVS[0]: session}
    cjk = "\u8d26\u672c\u8bf7\u6c42\u8bf4\u660e\u6587\u6863"  # 账本请求说明文档 (the ledger request note doc)

    def rec(payload: object) -> subprocess.CompletedProcess:
        return bounded(["uv", "run", str(TOOLS / "docs_state.py"), "rec"], root, json.dumps(payload), env=env)

    def rows() -> list[dict]:
        return [json.loads(ln) for ln in ledger.read_text(encoding="utf-8").splitlines()]

    def reqs() -> list[dict]:
        return [r for r in rows() if r.get("t") == "req"]

    # five open requests with distinct words: shared words get idf above zero
    for i, text in enumerate(["fix the parser follow-ups in the ledger", cjk, "release the plugin to the marketplace", "ledger request dedupe for the reviewer", "rotate the signing key next week"], 1):
        p = rec({"msgs": {f"simtest0.0000000{i}": [{"text": text}]}})
        check(f"base request {i} recorded as req:{i}", p.returncode == 0 and f"+ req:{i} " in p.stdout, p.stdout + p.stderr)

    code = ("import sys; sys.path.insert(0, " + repr(str(TOOLS)) + ")\n"
            "import docs_state as ds, json\n"
            "print(json.dumps([ds._tokens('the parser follow-ups for the ledger, 2026.12 x'), ds._tokens('\\u8d26\\u672c\\u8bf7\\u6c42'), ds._tokens('\\u8d26')]))\n")
    p = bounded([sys.executable, "-c", code], root)
    want = [["parser", "follow", "ledger", "2026.1"], ["\u8d26\u672c", "\u672c\u8bf7", "\u8bf7\u6c42"], ["\u8d26"]]  # stopwords and tokens under 3 chars dropped; CJK bigrams; a single char as itself
    check("tokenizer: Latin stem and filter, CJK bigrams, single CJK char", p.returncode == 0 and json.loads(p.stdout) == want, p.stdout + p.stderr)

    before = ledger.read_bytes()
    p = rec({"msgs": {"simtest0.00000011": [{"text": "parser follow-ups in the ledger for the reviewer"}]}})
    check("English near-duplicate refused, naming req:1 with its score and both ways on; nothing written",
          p.returncode == 2 and "near req:1 (open, lexical " in p.stderr and '"ref"' in p.stderr and '"new"' in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec({"msgs": {"simtest0.00000012": [{"text": "\u8d26\u672c\u8bf7\u6c42 \u8bf4\u660e the ledger"}]}})  # 账本请求 说明 the ledger: CJK bigrams + one English word
    check("CJK + English near-duplicate refused, naming req:2", p.returncode == 2 and "near req:2 (open, lexical " in p.stderr and ledger.read_bytes() == before, p.stderr)
    p = rec({"msgs": {"simtest0.00000013": [{"text": "accept option B", "record": "B: smaller ledger"}]}})
    check("a new request with a record is a decision: refused without `new`, nothing written", p.returncode == 2 and "makes it a decision" in p.stderr and ledger.read_bytes() == before, p.stderr)

    p = rec({"msgs": {"simtest0.00000014": [{"text": "parser follow-ups in the ledger for the reviewer", "new": "the reviewer's own copy, a separate need"}]}})
    last = reqs()[-1]
    check("`new` accepts the near request: the reason is on its row, the candidates print (req:1 first, best score)",
          p.returncode == 0 and last["id"] == "req:6" and last.get("new") == "the reviewer's own copy, a separate need" and "? req:6 near req:1 0." in p.stdout and "? req:6 near req:4 0." in p.stdout, p.stdout + p.stderr)

    p = rec({"close": {"req:1": "dropped"}})
    check("req:1 closed for the closed-request check", p.returncode == 0, p.stdout + p.stderr)
    before = ledger.read_bytes()
    p = rec({"msgs": {"simtest0.00000015": [{"text": "fix the parser follow-ups in the ledger"}]}})
    check("a closed request is compared too: identical text refused, req:1 named as closed", p.returncode == 2 and "near req:1 (closed, lexical " in p.stderr and ledger.read_bytes() == before, p.stderr)

    p = rec({"msgs": {"simtest0.00000016": [{"text": "vacation photos of the garden"}]}})
    qs = [ln for ln in p.stdout.splitlines() if ln.startswith("? ")]
    check("an unrelated request is accepted; its `?` lines are recency candidates only", p.returncode == 0 and qs and all(" recent " in ln for ln in qs), p.stdout + p.stderr)
    p = rec({"msgs": {"simtest0.00000017": [{"ref": "req:2"}]}})
    check("a ref item is not compared: a question about req:2 is accepted", p.returncode == 0, p.stdout + p.stderr)
    p = rec({"msgs": {"simtest0.00000018": [{"text": "fix the parser follow-ups in the ledger", "from": "req:5"}, {"text": "fix the parser follow-ups in the ledger", "from": "req:5"}]}})
    check("split parts are not compared: two parts identical to the closed req:1 are accepted, with no `?` line",
          p.returncode == 0 and "x req:5 split into" in p.stdout and not any(ln.startswith("? ") for ln in p.stdout.splitlines()), p.stdout + p.stderr)


def requests_as_items(root: Path, P: str, N: str, rec, rows, snapshot, py, commit) -> None:
    """dispatch-only I3 (mode-free): decision recorded `at` a request, `rec close req:<n>`, context ids judged by kind, a request with a running dispatch not closed by landing.
    Continues docs_request_leg's project: req:4..7 open, src/x.py defines `run`."""
    ledger = root / "docs" / PRIVATE / ".ledger.jsonl"
    state = ("import docs_state as ds, json\nfrom docs_links import ROOT\nfrom _project import code_root\n"
             "g, gs, rows = ds.load_state(code_root(ROOT, None))\n"
             "print(json.dumps({'req': {k: [n['state'], n.get('closed_by')] for k, n in g.nodes.items() if n['type'] == 'request'}, 'anomalies': ds.ledger_anomalies(g, rows)}))\n")

    def append(*new: dict) -> None:
        with open(ledger, "a", encoding="utf-8") as f:
            f.write("".join(json.dumps(r) + "\n" for r in new))

    # --- an `at` naming a request is refused, with or without record: the decision is `ref` + `record`
    before = snapshot()
    for name, item in (("with record", {"text": "use option B", "at": "req:4", "record": "B: smaller ledger"}), ("without record", {"text": "x", "at": "req:4"})):
        p = rec({"msgs": {"a1b2c3d4.00000050": [item]}})
        check(f"`at` a request {name} -> refused with the ref hint, nothing written", p.returncode == 2 and 'use {"ref": "req:<m>", "record": ...}' in p.stderr and snapshot() == before, p.stderr)

    # --- I3 bullet 2: context ids judged by kind
    (root / "docs" / "guide.md").write_text("# User guide\n", encoding="utf-8")
    append({"t": "dispatch", "id": "d-ctx", "role": "researcher", "task": "ctx",
            "nodes": ["req:5", "src/x.py", "src/x.py#run", "src/x.py#nope", "src/missing.py", "docs/guide.md", f"{P}#S1", f"{P}#Z9", "req:99", "freeform"]})  # running: only a dispatch without a report row has its context judged
    got = json.loads(py(state).stdout)["anomalies"]
    check("I3 context ids by kind: symbol not found, missing file, unknown section and request flagged; existing file + symbol, user doc, section, plain word pass",
          sorted(got) == [f"req:5: dispatch d-ctx src/x.py#nope: symbol not found; src/missing.py: names no file of the code root; {P}#Z9: names no id'd section or request; req:99: names no id'd section or request (clear: rec {{\"resolve\": {{\"d-ctx\": \"<reason>\"}}}})"], str(got))
    append({"t": "report", "id": "d-ctx", "status": "completed"})
    check("I3 the same dispatch handed back: its unresolved context ids are no longer judged", json.loads(py(state).stdout)["anomalies"] == [], str(json.loads(py(state).stdout)["anomalies"]))

    # --- I3 bullet 4: `rec close req:<n>` -> close row, request closed, its running dispatches end
    append({"t": "dispatch", "id": "d-r6", "role": "researcher", "task": "r6", "nodes": ["req:6"]})
    n = len(rows())
    p = rec({"close": {"req:5": "answered: no change needed", "req:6": "dropped"}})
    new = [{k: v for k, v in r.items() if k not in ("ts", "session")} for r in rows()[n:]]
    check("I3 rec close req: close rows + a closed report for the running dispatch; output lines",
          p.returncode == 0 and new == [{"t": "close", "node": "req:5", "reason": "answered: no change needed"}, {"t": "close", "node": "req:6", "reason": "dropped"},
                                        {"t": "report", "id": "d-r6", "status": "closed", "reason": "dropped"}]
          and "x req:5 closed: answered: no change needed" in p.stdout and "x d-r6 closed: dropped" in p.stdout, p.stdout + p.stderr + str(new))
    got = json.loads(py(state).stdout)["req"]
    check("I3 rec close req: graph state closed, closed_by close", got["req:5"] == ["closed", "close"] and got["req:6"] == ["closed", "close"], str(got))
    for name, key, want in (("already closed", "req:5", "already closed"), ("unknown", "req:99", "no such request")):
        before = snapshot()
        p = rec({"close": {key: "again"}})
        check(f"I3 rec close req {name} -> refused, nothing written", p.returncode == 2 and want in p.stderr and snapshot() == before, p.stderr)

    # --- message links: a pure question is null; a later confirmation opens a request and pulls the question in (`also`), `ref` links to an existing one
    q, yes, more = "a1b2c3d4.00000060", "a1b2c3d4.00000061", "a1b2c3d4.00000062"
    p = rec({"msgs": {q: None}})
    check("question -> `msg` row reqs null, no `req` row", p.returncode == 0 and p.stdout.splitlines()[0] == f"= {q} null" and (rows()[-1]["t"], rows()[-1]["key"], rows()[-1]["reqs"]) == ("msg", q, None), p.stdout + p.stderr)
    n = len(rows())
    p = rec({"msgs": {yes: [{"text": "fix both follow-ups", "also": [q]}, {"ref": "req:4"}]}})
    new = [(r["t"], r.get("key") or r.get("id"), r.get("reqs")) for r in rows()[n:]]
    made = next((i for t, i, _ in new if t == "req"), None)
    check("confirmation: one new request + one ref -> its row names both, the earlier null key gets a further row with the new one only (append-only)",
          p.returncode == 0 and made and new == [("req", made, None), ("msg", yes, [made, "req:4"]), ("msg", q, [made])]
          and p.stdout.splitlines()[:3] == [f'+ {made} {yes} "fix both follow-ups" open', f"+ {yes} -> req:4", f"+ {q} -> {made}"], p.stdout + p.stderr + str(new))
    n = len(rows())
    p = rec({"msgs": {more: [{"ref": "req:4", "also": [q]}]}})
    new = [(r["t"], r.get("key"), r.get("reqs")) for r in rows()[n:]]
    check("ref only -> no `req` row; `also` adds the link to the earlier key", p.returncode == 0 and new == [("msg", more, ["req:4"]), ("msg", q, ["req:4"])], p.stdout + p.stderr + str(new))
    p = tool("docs_graph.py", "around", "req:4", cwd=root)
    got = [ln.split()[1] for ln in p.stdout.splitlines() if ln.startswith("msg ")]
    opener = next(r["msg"] for r in rows() if r.get("id") == "req:4")  # whichever concurrent rec won the lock
    check("around req:4 lists every linked key once: the opening one, then ref / also links", got == [opener, yes, more, q], p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", made or "req:0", cwd=root)
    check("around the confirmed request: the confirmation and the question", [ln.split()[1] for ln in p.stdout.splitlines() if ln.startswith("msg ")] == [yes, q], p.stdout + p.stderr)
    # --- decisions: `ref` + `record` keeps req:4 open and stores the record on the msg row; `at` a section + `ref` cites `(on req:4)`, never closes; fold
    p = rec({"msgs": {"a1b2c3d4.00000050": [{"ref": "req:4", "record": "B: smaller ledger"}]}})
    new = rows()[-1]
    check("ref req:4 + record: output `+ req:4 decided`, msg row carries records {req:4: line}, no req row",
          p.returncode == 0 and "+ req:4 decided: B: smaller ledger" in p.stdout.splitlines() and new.get("t") == "msg" and new.get("key") == "a1b2c3d4.00000050"
          and new.get("reqs") == ["req:4"] and new.get("records") == {"req:4": "B: smaller ledger"}, p.stdout + p.stderr + str(new))
    prompt = "= req:4 stays open: close {req:4} if answered, state queued if work follows"
    check("decision on a request with no item state: one close-or-queue prompt", p.stdout.splitlines().count(prompt) == 1, p.stdout)

    def request_lines() -> dict[str, str]:
        return {ln.split()[1]: ln for ln in tool("docs_state.py", "show", "--filter", "request", cwd=root).stdout.splitlines() if ln.startswith("request ")}

    got = request_lines()
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("show: a decided request reads `decided <date> \"<record>\"`, an undecided one stays `open \"<text>\"`; graph JSON carries `decided` on the decided one only",
          got.get("req:4") == f'request req:4 decided {new.get("ts", "")[:10]} "B: smaller ledger"' and got.get(made, "").startswith(f'request {made} open "')
          and nodes["req:4"]["decided"]["record"] == "B: smaller ledger" and "decided" not in nodes[made], str(got))
    p = rec({"msgs": {"a1b2c3d4.00000055": [{"ref": "req:4", "record": "B2: smallest ledger"}]}, "state": {"req:4": "queued"}})
    check("decision with an item state set in the same call: no prompt", p.returncode == 0 and "stays open" not in p.stdout, p.stdout + p.stderr)
    p = rec({"msgs": {"a1b2c3d4.00000056": [{"ref": "req:4", "record": "B3: keep the ledger"}]}})
    check("decision on a request that already has an item state: no prompt", p.returncode == 0 and "stays open" not in p.stdout, p.stdout + p.stderr)
    p = rec({"state": {"req:4": None}})
    check("item state cleared: the request is listed again with its latest decision", p.returncode == 0 and request_lines().get("req:4", "").endswith('"B3: keep the ledger"'), p.stdout + p.stderr)
    p = tool("docs_graph.py", "around", "req:4", cwd=root)
    check("ref req:4 + record: `around req:4` prints the decision line", " a1b2c3d4.00000050 B: smaller ledger" in p.stdout, p.stdout + p.stderr)
    doc = root / "docs" / PRIVATE / P
    p = rec({"msgs": {"a1b2c3d4.00000052": [{"ref": "req:4", "record": "C: keep the D6 note", "at": f"{P}#D6"}]}})
    new = rows()[-1]
    check("ref + at a section: the section line cites `(on req:4)`, the msg row holds no records, req:4 stays open",
          p.returncode == 0 and doc.read_text(encoding="utf-8").count("C: keep the D6 note (on req:4)") == 1 and "records" not in new
          and json.loads(py(state).stdout)["req"]["req:4"] == ["open", None], p.stdout + p.stderr + str(new))
    p = rec({"msgs": {"a1b2c3d4.00000053": [{"text": "duplicate of req:4"}]}})
    dup = p.stdout.split()[1]
    p = rec({"fold": {dup: "req:4"}})
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("fold: the duplicate closes into req:4 (`x <dup> folded into req:4`), its messages move to req:4; close row carries into",
          p.returncode == 0 and f"x {dup} folded into req:4" in p.stdout.splitlines() and (rows()[-1]["t"], rows()[-1].get("node"), rows()[-1].get("into")) == ("close", dup, "req:4")
          and nodes[dup]["state"] == "closed" and nodes[dup]["closed_by"] == "fold" and "a1b2c3d4.00000053" in nodes["req:4"]["msgs"], p.stdout + p.stderr)
    before = snapshot()
    p = rec({"msgs": {"a1b2c3d4.00000054": [{"text": "fix both follow-ups"}]}})  # the folded request is among this session's recent ones
    check("a near-duplicate right after a fold: refused with the near request named, no traceback", p.returncode == 2 and made in p.stderr and "Traceback" not in p.stderr and snapshot() == before, p.stdout + p.stderr)
    for name, payload in (("again (already folded)", {dup: "req:4"}), ("unknown", {"req:99": "req:4"}), ("into itself", {"req:4": "req:4"})):
        before = snapshot()
        p = rec({"fold": payload})
        check(f"fold refused: {name} -> exit 2, nothing written", p.returncode == 2 and snapshot() == before, p.stderr)
    p = rec({"fold": {"req:5": "req:4"}})  # req:5 is closed by its close row: a fold still closes it (closed_by fold)
    nodes = {n["id"]: n for n in json.loads(tool("docs_graph.py", "json", cwd=root).stdout)["nodes"]}
    check("fold of a request closed by a close row: accepted, closed_by fold", p.returncode == 0 and "x req:5 folded into req:4" in p.stdout.splitlines()
          and nodes["req:5"]["closed_by"] == "fold", p.stdout + p.stderr)
    closed = {k: json.loads(py(state).stdout)["req"][k] for k in ("req:2", "req:5", dup)}  # req:5, dup: closed by fold
    n = len(rows())
    p = rec({"msgs": {"a1b2c3d4.00000064": [{"ref": k} for k in ("req:2", "req:5", dup)]}})
    got = json.loads(py(state).stdout)["req"]
    check("ref to closed requests (landing, close row, fold) -> one `msg` row, still closed",
          p.returncode == 0 and [(r["t"], r.get("reqs")) for r in rows()[n:]] == [("msg", ["req:2", "req:5", dup])]
          and all(closed[k][0] == "closed" and got[k] == closed[k] for k in ("req:2", "req:5", dup)), p.stdout + p.stderr + str(got))
    for name, item, want in (("unknown", {"ref": "req:99"}, "no such request"),
                             ("`also` an unrecorded key", {"ref": "req:4", "also": ["a1b2c3d4.000000ff"]}, "`also`"), ("ref and from", {"ref": "req:4", "from": "req:4", "text": "x"}, "in one item")):
        before = snapshot()
        p = rec({"msgs": {"a1b2c3d4.00000063": [{"text": "valid part"}, item]}})
        check(f"refused link: {name} -> exit 2, nothing written", p.returncode == 2 and want in p.stderr and snapshot() == before, f"rc={p.returncode} {p.stderr}")

    # --- I3 bullet 5: split request (two dispatches) closes by landing only when every dispatch is done
    run(["git", "checkout", "-qb", "s1", "main"], root, check=True)
    commit("s1.txt")
    run(["git", "checkout", "-q", "main"], root, check=True)
    run(["git", "merge", "-q", "--no-ff", "-m", "merge s1", "s1"], root, check=True)
    sha = run(["git", "rev-parse", "s1"], root, check=True).stdout.strip()
    append({"t": "dispatch", "id": "d-s1", "role": "implementer", "task": "s1", "nodes": ["req:7"]},
           {"t": "commit", "node": "req:7", "sha": sha})
    got = json.loads(py(state).stdout)["req"]["req:7"]
    check("I3 landed commit row, a dispatch still running -> request stays open", got == ["open", None], str(got))
    append({"t": "report", "id": "d-s1", "status": "completed"})
    got = json.loads(py(state).stdout)["req"]["req:7"]
    check("I3 every dispatch handed back, commit row landed -> request closed by landing", got == ["closed", sha], str(got))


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


LEGS = ("time_bounds", "docs_state", "git_state", "docs_request", "seat", "docs_message_gate", "docs_around_words", "docs_request_policy", "docs_similar", "docs_show", "owed", "derived_landing", "incremental_migration", "drain", "routing_audit", "clean_continuation", "routing_landing", "init", "coprocess")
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
        os.environ.pop(k, None)  # the legs pin the legacy stamp; seat_leg sets the env for its own calls
    sys.exit(main())
