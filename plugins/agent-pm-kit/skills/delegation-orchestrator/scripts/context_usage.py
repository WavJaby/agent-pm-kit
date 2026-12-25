#!/usr/bin/env python
"""Report a Claude Code session's current context size, read from its transcript.

Context = the prompt of the session's latest main-thread request: input + cache read + cache writes of the last assistant message with usage
(sidechain = native subagent messages, excluded). That is the number Claude Code compares against the window; the statusline computes the same sum from its stdin,
but T3/SDK sessions run no statusline, so the transcript is the one source that works everywhere.

Also prints every compact boundary (trigger, pre -> post tokens), the cost of one more request at the current size (cache read price, quota_lib.PRICE),
and a verdict against --warn-tokens. --active lists every session written in the last N minutes (main + T3 children share the project dir), so children near
their context cap show up too.

--state prints the PM's derived session state, one line each (the session half of the PM's state; the project half is `docs_state.py show`):
  parent <id> ctx <N>K (written <age> ago) band: <rule> -- the PM transcript's context (same sum as above) and its pacing band; model = the transcript's last main-thread model; no band part when the family's entry is "off".
    In a T3 PM session (T3CODE_THREAD_ID set, not a delegated thread; setup.json t3 not false) the land and stop rules queue /compact themselves (the exact call is in the band text); the Stop gate of hooks/project-state.mjs blocks once per band per compaction while none is queued.
    Bands = config key context.bands_k [scope, land, stop] in thousand tokens, the family's entry else `default` (bands_for) (tools/config.mjs show). Pure pacing reminders: autoCompactWindow is not read.
    Below scope normal; scope: no new side lines + no tool output over ~2K tokens; land: merge/land/dispatch/answer only, then /compact at a clean point; stop: `docs_state.py show --clean --session <id>` (clean -> /compact now, else finish the blocking item first). Outside T3 a clean point is a notice to the manager (/compact is clean). Work in flight that needs room: the PM extends itself (--extend K), stating size and reason.
    A live --extend replaces the three: normal below K, the stop text from K.
  child <task> active|ended|stopped-mid-turn <age> ago ctx <N>K [<id>] -- one per worker transcript written within --hours, newest per task name (continuations share it); task ? = no Task: line, one line each.
    active = written < 10 min ago; ended = last record is an end_turn; stopped-mid-turn = neither (interrupted, or a wait longer than 10 min).
  worker <task> running|reported:<status> <age> ago <model> acct <hash6> nodes <first id|-> [(+N)] [<id tail>] -- first node and count of remaining nodes; one per ledger `dispatch` row (docs/.agent/.ledger.jsonl of the project --cwd is in; hooks/dispatch-log.mjs): running = no `report` row for its id (always listed), reported = within --hours (age since the report); running first, then newest first, 10 lines + a "(+N more)" line.
    acct = session-acct row of the worker's thread (delegate_task) or of the dispatching session (native Agent), `?` when none records it; no project ledger or no dispatch rows -> no worker lines.
  quota <acct> 5h N% 7d N% (7d reset in <t>; read <age> ago) -- per account in <state>/accounts.json, from its usage-now.json as last written by usage_refresh.py / the statusline (not refreshed here).
  The PM session is --session, else the newest transcript within --hours that is not a worker (quota_lib.is_worker: session-acct thread row, else a brief behind its T3 sender line).

--extend K|off [--session ID]: more room (K in thousand tokens); prints one line. For a PM session it is the PM's own call (the work in flight needs room; no manager yes): its band reads "normal (extended to <K>K by the PM)" below K, then "extension <K>K reached: " + the stop rule.
  The PM's for a worker that handed back `need <K>K` (ID = the id its cap message named: a delegated worker's session id, a native subagent's agent id): its wrap-up hook (hooks/pace.mjs) stays quiet below K, then says the cap text; the one-session report (--json) carries it as "extend".
  Stored in <state>/context-extend.json as {session or agent id: {"k", "set"}}; a compaction of that thread after set ends it (a native subagent's: in its own transcript), and each write drops the void entries. K at or below the thread's context: refused, exit 2. off clears. Default session: the one --state names.

Reads: <cfg>/projects/<project>/<session>.jsonl for every config dir (CLAUDE_CONFIG_DIR first, then _paths.config_dirs()); --state also <project>/docs/.agent/.ledger.jsonl,<state>/context-extend.json, <state>/accounts.json, <state>/session-acct.jsonl, ~/<cfg>/usage-now.json, delegation-orchestrator config (context.bands_k, context.warn_k)
--platform codex: the same report for a Codex rollout jsonl (--transcript = a hook's transcript_path, or --session under the Codex homes): context = last request's input tokens of its last token_count info, window = model_context_window;
  --active, --state (parent line + band), --json and --extend work (a Codex compaction = a `compacted` record or ContextCompaction item after set); child, worker and quota lines are Claude-only.
--platform antigravity: the same report for an Antigravity brain transcript (`transcript_full.jsonl` under T3 instances `<home>/.t3/userdata/providers/antigravity/<instance>/antigravity-acp/brain/<id>/.system_generated/logs/` and CLI `<home>/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/`):
  context = `input_tokens + cache_read_tokens` of the last `PLANNER_RESPONSE` carrying token counts (same keys as `lib/platform/antigravity-transcript.ts#contextTokens`); window is null (no per-model window is measurable, so bands and caps use the `default` row);
  --active lists brains across both homes; --state (parent line + band), --json and --extend work; child, worker and quota lines are Claude-only.

Default: read-only
"""
import argparse
import datetime
import glob
import json
import os
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config  # noqa: E402
import _paths  # noqa: E402
import quota_lib  # noqa: E402
import quota_parse_codex  # noqa: E402
from quota_lib import LOCAL, PRICE, T3_DELEGATED_PREFIX, account_map, family, is_worker, session_threads, strip_sender, task_of, usage_roots  # noqa: E402

sys.path.append(os.path.join(os.path.dirname(os.path.realpath(__file__)), "..", "..", "project-docs", "tools"))  # sibling skill of the same plugin: the ledger's one reader and path (appended: this dir's _config/_paths win)
from _project import ledger_path, project_root, read_ledger  # noqa: E402

# Context window per model family: 1M for every current model (claude-api skill shared/models.md: Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5).
# Auto-compact fires at ~97 % of the window.
WINDOW = {"fable": 1_000_000, "opus": 1_000_000, "sonnet": 1_000_000, "haiku": 1_000_000}
TAIL_BYTES = 4 << 20  # the last main-thread assistant message is always within the tail; whole-file scan only for compact boundaries
# --state pacing bands: index into bands_for(family) ([scope, land, stop], thousand tokens; defaults + derivation in the key's doc) + rule, highest first. Rule text: SKILL.md section 7. A live extension (extension_of) replaces the bands in band(); the land and stop texts name it.
BANDS = [
    (2, "stop: run `docs_state.py show --clean --session {session}`; clean -> tell the manager once that /compact is clean (a notice, not a question); not clean -> finish the blocking item first"),  # stop: one report cycle left
    (1, "land: merge/land/dispatch/answer only; at a clean point (`docs_state.py show --clean --session {session}` exits 0) tell the manager once that /compact is clean (a notice); work in flight needs more room -> extend yourself (`context_usage.mjs --extend K`), stating the size and reason"),  # land: two to four report cycles left
    (0, "scope: no new side lines; no tool output over ~2K tokens into the PM"),  # scope: top of the measured cost optimum, stop growing the scope
]
# The T3 texts (a PM session, t3_thread): the PM queues /compact itself; {thread} is filled by rule_text. references/t3.md Compact at a clean point.
T3_RULES = {
    2: "stop: queue /compact now (`docs_state.py show --clean --session {session}` must exit 0, else finish the blocking item first): t3_thread_send mode queue, threadId {thread}, message `/compact`; then the same call with message `[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.`",
    1: "land: merge/land/dispatch/answer only; at the next clean point (`docs_state.py show --clean --session {session}` exits 0) queue /compact: t3_thread_send mode queue, threadId {thread}, message `/compact`; then the same call with message `[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.`",
}


def t3_thread(env=None):
    """The PM's own thread id in a T3 PM session, else "": T3CODE_THREAD_ID set and not a delegated child's thread, unless setup recorded t3: false (<state>/setup.json)."""
    env = os.environ if env is None else env
    thread = env.get("T3CODE_THREAD_ID") or ""
    if not thread or thread.startswith(T3_DELEGATED_PREFIX):
        return ""
    return "" if _paths.read_json(os.path.join(_paths.state_root(), "setup.json")).get("t3") is False else thread
ACTIVE_SECS = 600  # a worker transcript written this recently is active; longest normal silence = one foreground job wait (540 s)
CHILDREN_SHOWN = 10


def local_roots():
    """<cfg>/projects of every local config dir, CLAUDE_CONFIG_DIR first."""
    env = os.environ.get("CLAUDE_CONFIG_DIR")
    return [root for m, root in usage_roots(first=os.path.abspath(env) if env else None) if m == LOCAL]


def project_dirs(cwd):
    """<root>/<project> of every local config dir that has one, for cwd or else its nearest ancestor that has one; <project> = the dir with every non-alphanumeric character replaced by '-'.
    Ancestors: a shell that cd'd into a subdir of the project still names the project the session was started in."""
    roots, d = local_roots(), os.path.abspath(cwd)
    while True:
        key = "".join(c if c.isalnum() else "-" for c in d)
        found = [os.path.join(r, key) for r in roots if os.path.isdir(os.path.join(r, key))]
        up = os.path.dirname(d)
        if found or up == d:
            return found
        d = up


def session_dirs(dirs, session):
    """[dir of the session's transcript]: dirs when one holds it, else the project dir find_transcript finds (a session id is unique); dirs unchanged when none does."""
    if session_path(dirs, session):
        return dirs
    hit = find_transcript(session)
    return [os.path.dirname(hit)] if hit else dirs


def agent_path(path, agent):
    """Own transcript of native subagent `agent` of the session whose transcript is path (Claude Code 2.1.337 layout: <dir>/<session>/subagents/agent-<id>.jsonl; hooks get the parent's transcript_path + agent_id)."""
    return os.path.join(os.path.dirname(path), os.path.splitext(os.path.basename(path))[0], "subagents", f"agent-{agent}.jsonl")


def last_usage(path, sidechain=False):
    """Last assistant record with usage of the file's own thread: main-thread records, or with sidechain=True (a subagent's own file, every record isSidechain) the sidechain ones."""
    with open(path, "rb") as f:
        f.seek(max(0, os.path.getsize(path) - TAIL_BYTES))
        lines = f.read().decode("utf-8", "replace").splitlines()
    for line in reversed(lines):
        if '"usage"' not in line:
            continue
        try:
            o = json.loads(line)
        except Exception:
            continue
        if o.get("type") == "assistant" and bool(o.get("isSidechain")) == sidechain and (o.get("message") or {}).get("usage"):
            return o
    return None


def compacts(path):
    out = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if '"compact_boundary"' not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            m = o.get("compactMetadata") or {}
            if o.get("subtype") == "compact_boundary":
                out.append((o.get("timestamp", "?"), m.get("trigger"), m.get("preTokens"), m.get("postTokens")))
    return out


def label(path, width=60):
    """First user prompt's opening text: names a T3 child by its brief (transcripts carry no thread title)."""
    with open(path, encoding="utf-8", errors="replace") as f:
        for i, line in enumerate(f):
            if i > 200:
                break
            if '"type":"user"' not in line.replace(" ", ""):
                continue
            try:
                c = json.loads(line)["message"]["content"]
            except Exception:
                continue
            text = c if isinstance(c, str) else " ".join(p.get("text", "") for p in c if isinstance(p, dict))
            text = " ".join(text.split())
            # T3 prefixes every brief with the same role sentence; the state-note / brief file name the brief cites is the task's name
            m = re.search(r"(?:state-notes[\\/]+[\w-]+|state|briefs)[\\/]+([\w.-]+?)\.md", text)
            if m:
                return m.group(1)
            if text and not text.startswith("<"):
                return text[:width]
    return ""


def first_prompt(path):
    """Text of the first user prompt that is not a harness tag, within the first 200 records."""
    with open(path, encoding="utf-8", errors="replace") as f:
        for i, line in enumerate(f):
            if i > 200:
                break
            if '"user"' not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            if o.get("type") != "user":
                continue
            c = (o.get("message") or {}).get("content")
            if isinstance(c, list):
                c = " ".join(p.get("text", "") for p in c if isinstance(p, dict))
            text = c.lstrip() if isinstance(c, str) else ""
            if text and not text.startswith("<"):
                return text
    return None


def child_name(prompt, thread=None):
    """A worker's task name: quota_lib.task_of on the prompt minus its sender line (its Task: line); "?" if none; None = not a worker (quota_lib.is_worker)."""
    if not is_worker(thread, prompt):
        return None
    return task_of(strip_sender(prompt))["task"] or "?"


def bands_for(fam, cfg=None):
    """[scope, land, stop] thousand tokens for model family fam: its context.bands_k entry, else `default` (_config.for_family)."""
    return _config.for_family((cfg or _config.effective("delegation-orchestrator"))["context.bands_k"], fam)


def rule_text(i, t3="", session=""):
    """Rule text of band index i (BANDS); the T3_RULES text with the PM's thread id t3 (t3_thread) when t3 and it has one. {session} -> the PM's session id (the `--clean --session` check); none -> `<session id>`."""
    text = T3_RULES[i].replace("{thread}", t3) if t3 and i in T3_RULES else dict(BANDS)[i]
    return text.replace("{session}", session or "<session id>")


def band(tokens, fam, cfg=None, t3="", ext=None, session=""):
    """(threshold tokens, rule) of the highest band reached for model family fam; threshold 0 = normal; None when the family's bands are "off". cfg = effective config; None reads it. t3: the PM's thread id (t3_thread): the T3_RULES texts with it. session: the PM's session id, filled into the clean-point check. ext: the session's live extension in thousand tokens (extension_of): normal below it, the stop rule from it; the configured bands do not apply."""
    ks = bands_for(fam, cfg)
    if ks is None:
        return None
    if ext:
        if tokens < ext * 1000:
            return 0, f"normal (extended to {ext}K by the PM)"
        return ext * 1000, f"extension {ext}K reached: {rule_text(2, t3, session)}"  # 2 = the stop band
    for i, _ in BANDS:
        at = ks[i] * 1000
        if tokens >= at:
            return at, rule_text(i, t3, session)
    return 0, "normal"


def extend_file():
    """<state>/context-extend.json: {full session or agent id: {"k": thousand tokens, "set": ISO-UTC}}, one entry per extended PM session or worker (--extend); read at call time, so a test's HOME applies."""
    return os.path.join(_paths.state_root(), "context-extend.json")


def utc_epoch(stamp):
    """Epoch s of an ISO-8601 UTC stamp ('...Z' or '+00:00': transcript timestamps, set); None when it does not parse. Same parse as quota_parse."""
    try:
        return datetime.datetime.fromisoformat(str(stamp).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def iso_utc(t):
    """Epoch s -> ISO-8601 UTC with milliseconds and Z, the form of a transcript timestamp."""
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def entry_of(e):
    """(thousand tokens, set epoch) of a well-formed extension entry, else None."""
    if not isinstance(e, dict) or type(e.get("k")) is not int or e["k"] < 1:
        return None
    t = utc_epoch(e.get("set"))
    return None if t is None else (e["k"], t)


def compacted_after(path, since, sidechain=False, platform="claude"):
    """True when the transcript has a compaction of its own thread newer than epoch since: a compaction ends an extension. Own thread = main-thread records, or with sidechain=True (a native subagent's own file) the sidechain ones; a subagent's compaction never ends its parent's. platform='codex': codex_compacted_after; platform='antigravity': False (no compaction record observed)."""
    if platform == "codex":
        return codex_compacted_after(path, since)
    if platform == "antigravity":
        return False
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if '"compact_boundary"' not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            t = utc_epoch(o.get("timestamp"))
            if o.get("subtype") == "compact_boundary" and bool(o.get("isSidechain")) == sidechain and t is not None and t > since:
                return True
    return False


def extension_of(key, path, sidechain=False, platform="claude"):
    """Thousand tokens of the live extension of key (session id, or agent id with sidechain=True), None when none; void (None) once its transcript at path has a compaction of its own thread newer than set."""
    got = entry_of(_paths.read_json(extend_file()).get(key))
    return None if got is None or compacted_after(path, got[1], sidechain, platform) else got[0]


def find_transcript(session):
    """The session's transcript in the project dirs of any local config dir (a session id is unique); None when none holds it."""
    return next((p for r in local_roots() for p in glob.glob(os.path.join(glob.escape(r), "*", glob.escape(session) + ".jsonl"))), None)


def own_transcript(key):
    """(transcript, sidechain) of key: a session's own file (find_transcript, False), else a native subagent's <session>/subagents/agent-<key>.jsonl in any local project dir (True); (None, False) when neither exists."""
    t = find_transcript(key)
    if t:
        return t, False
    pat = os.path.join("*", "*", "subagents", f"agent-{glob.escape(key)}.jsonl")
    return next(((p, True) for r in local_roots() for p in glob.glob(os.path.join(glob.escape(r), pat))), (None, False))


def extension_transcript(key):
    """(path, sidechain, platform) of an extension key: its Claude transcript (own_transcript), else its Codex rollout (codex_path), else its Antigravity brain (antigravity_path); (None, False, None) when none."""
    t, side = own_transcript(key)
    if t:
        return t, side, "claude"
    t = codex_path(key)
    if t:
        return t, False, "codex"
    t = antigravity_path(key)
    return (t, False, "antigravity") if t else (None, False, None)


def pruned_extensions():
    """The state file's entries minus malformed and void ones (a compaction of the thread after set); an entry whose transcript is not found is kept."""
    out = {}
    for key, e in _paths.read_json(extend_file()).items():
        got = entry_of(e)
        if got is None:
            continue
        t, side, plat = extension_transcript(key)
        if not (t and compacted_after(t, got[1], side, plat)):
            out[key] = e
    return out


def tail_state(path):
    """(context tokens of the last main-thread usage, its model, whether the last main-thread user/assistant record is an end_turn).
    A compact_boundary newer than any usage -> its postTokens: /compact appends to the same transcript, so the usage behind it is the pre-compact size."""
    with open(path, "rb") as f:
        f.seek(max(0, os.path.getsize(path) - TAIL_BYTES))
        lines = f.read().decode("utf-8", "replace").splitlines()
    tokens = model = ended = None
    for line in reversed(lines):
        if tokens is not None and ended is not None and model is not None:
            break
        if tokens is None and '"compact_boundary"' in line:
            try:
                o = json.loads(line)
            except Exception:
                o = {}
            if o.get("subtype") == "compact_boundary" and not o.get("isSidechain"):
                tokens = (o.get("compactMetadata") or {}).get("postTokens") or 0
                continue
        if '"user"' not in line and '"assistant"' not in line:
            continue
        try:
            o = json.loads(line)
        except Exception:
            continue
        if o.get("isSidechain"):
            continue
        if o.get("type") == "assistant":
            m = o.get("message") or {}
            if ended is None:
                ended = m.get("stop_reason") == "end_turn"
            if isinstance(m.get("usage"), dict):
                if tokens is None:
                    u = m["usage"]
                    tokens = u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0)
                if model is None:
                    model = m.get("model")
        elif o.get("type") == "user" and ended is None:
            ended = False
    return tokens, model, bool(ended)


def ago(now, t):
    s = max(0, int(now - t))
    return f"{s // 60}m" if s < 3600 else f"{s // 3600}h{s % 3600 // 60:02d}m" if s < 172_800 else f"{s // 86_400}d"


def read_json(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return None


def parent_line(path, now):
    sid = os.path.basename(path)[:8]
    tokens, model, _ = tail_state(path)
    if tokens is None:
        return f"parent {sid}: no main-thread usage in {path}"
    age = ago(now, os.path.getmtime(path))
    head = f"parent {sid} ctx {tokens // 1000}K (written {age} ago)"
    stem = os.path.splitext(os.path.basename(path))[0]
    b = band(tokens, family(model), t3=t3_thread(), ext=extension_of(stem, path), session=stem)
    if b is None:  # bands "off" for this family: context only
        return head
    at, rule = b
    return f"{head} band: {at // 1000}K: {rule}" if at else f"{head} band: {rule}"


def child_lines(files, kinds, now, cwd, hours):
    seen, rows = set(), []
    for p in files:
        name = kinds[p]
        if name is None or (name in seen and name != "?"):  # a continuation worker reuses its task name: the newest transcript speaks for the task; "?" = no Task: line, one line each
            continue
        seen.add(name)
        tokens, _, ended = tail_state(p)
        mt = os.path.getmtime(p)
        st = "active" if now - mt < ACTIVE_SECS else "ended" if ended else "stopped-mid-turn"
        ctx = f"{tokens // 1000}K" if tokens is not None else "?"
        rows.append(f"child {name} {st} {ago(now, mt)} ago ctx {ctx} [{os.path.basename(p)[:8]}]")
    more = len(rows) - CHILDREN_SHOWN
    rows = rows[:CHILDREN_SHOWN] + ([f"child (+{more} older)"] if more > 0 else [])
    rows = rows or ["child none written in the window"]
    return rows + worker_lines(cwd, hours, now)


def ledger_rows(cwd):
    """Rows of the ledger (docs/.agent/.ledger.jsonl) of cwd's project (_project.project_root: a worktree reads its main checkout's); none when there is no project or no ledger."""
    root = project_root(Path(cwd))
    return read_ledger(ledger_path(root / "docs")) if root is not None else []


def epoch(ts):
    """ISO-8601 UTC string of a ledger row -> epoch seconds; None when absent or unparsable."""
    try:
        return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()
    except (AttributeError, ValueError):
        return None


def worker_lines(cwd, hours, now):
    """One `worker` line per ledger dispatch: running (no report row for its id) always, reported within hours; running first, newest first, CHILDREN_SHOWN lines.
    task, nodes, model = the dispatch row; account = session-acct row of the worker's thread (delegate_task) or of the dispatching session (native Agent), "?" when none records it. No dispatch row -> no lines."""
    rows = ledger_rows(cwd)
    reports = {r.get("id"): r for r in rows if r.get("t") == "report"}
    lines = []  # (running, ts, line)
    resolve = None
    for r in rows:
        if r.get("t") != "dispatch" or not isinstance(r.get("id"), str):
            continue
        t, rep = epoch(r.get("ts")), reports.get(r["id"])
        shown = epoch(rep.get("ts")) if rep else t
        if rep and (shown is None or now - shown > hours * 3600):
            continue
        if resolve is None:
            resolve, _ = account_map()
            by_thread = {th: sid for sid, th in session_threads().items() if th}
        sid = by_thread.get(r["thread"]) if r.get("thread") else r.get("session")
        acct = resolve(sid, t or now) if sid else None
        state = f"reported:{rep.get('status', '?')}" if rep else "running"
        age = f" {ago(now, shown)} ago" if shown is not None else ""
        nodes = r.get('nodes') or []
        node = (nodes[0] + (f" (+{len(nodes) - 1})" if len(nodes) > 1 else "")) if nodes else "-"
        lines.append((rep is None, shown or 0, f"worker {r.get('task') or '?'} {state}{age} {r.get('model') or '?'} acct {acct[:6] if acct else '?'} nodes {node} [{r['id'][-8:]}]"))
    lines.sort(key=lambda x: (not x[0], -x[1]))
    out = [x[2] for x in lines[:CHILDREN_SHOWN]]
    return out + ([f"worker (+{len(lines) - CHILDREN_SHOWN} more)"] if len(lines) > CHILDREN_SHOWN else [])


def quota_lines(now):
    """One line per account in accounts.json ("accounts"): from that account's usage-now.json when `cfg` is set, else from its platform's latest usage-log.jsonl reading (quota_lib.load_meters), never another account's."""
    accts = _paths.read_json(_paths.ACCOUNTS).get("accounts")
    if not isinstance(accts, dict):
        return ["quota: accounts.json has no accounts"]
    rows = []
    meters_by_plat: dict[str, list[dict]] = {}
    for acct, a in accts.items():
        cfg = (a or {}).get("cfg")
        if cfg:
            u = read_json(os.path.join(_paths.HOME, cfg, "usage-now.json"))
            if not isinstance(u, dict):
                rows.append(f"quota {acct[:6]}: {cfg}/usage-now.json unreadable")
                continue

            def pct(w):
                v = (u.get(w) or {}).get("used_percentage")
                return f"{v}%" if v is not None else "?"
            reset, wrote = (u.get("seven_day") or {}).get("resets_at"), u.get("written_at")
            rows.append(f"quota {acct[:6]} 5h {pct('five_hour')} 7d {pct('seven_day')} (7d reset in {ago(reset, now) if reset else '?'}; read {ago(now, wrote) if wrote else '?'} ago)")
            continue
        plat = (a or {}).get("platform") or (acct if acct in quota_lib.PLATFORMS + quota_lib.WINDOW_PLATFORMS else None)
        if not plat or not os.path.exists(quota_lib.LOG):
            rows.append(f"quota {acct[:6]}: no reading")
            continue
        if plat not in meters_by_plat:
            meters_by_plat[plat] = quota_lib.load_meters(plat, now - 8 * 86400, log=quota_lib.LOG)
        mine = [r for r in meters_by_plat[plat] if r.get("acct") == acct]
        last = max(mine, key=lambda r: r["t"], default=None)
        if last is None:
            rows.append(f"quota {acct[:6]}: no reading")
            continue
        p5 = f"{last['used5']}%" if last.get("used5") is not None else "?"
        p7 = f"{last['used7']}%" if last.get("used7") is not None else "?"
        reset, wrote = last.get("reset"), last.get("t")
        rows.append(f"quota {acct[:6]} 5h {p5} 7d {p7} (7d reset in {ago(reset, now) if reset else '?'}; read {ago(now, wrote) if wrote else '?'} ago)")
    return rows


def transcripts(dirs):
    return [p for d in dirs for p in glob.glob(os.path.join(d, "*.jsonl"))]


def session_path(dirs, session):
    """The session's transcript in the first dir holding it (CLAUDE_CONFIG_DIR first); None when no dir does."""
    return next((p for p in (os.path.join(d, session + ".jsonl") for d in dirs) if os.path.exists(p)), None)


def recent(dirs, hours, now):
    """(transcripts written within hours, newest first; {path: child_name}: task name, None = the PM, "?" = a worker with no Task: line)."""
    files = sorted((p for p in transcripts(dirs) if now - os.path.getmtime(p) <= hours * 3600), key=os.path.getmtime, reverse=True)
    threads = session_threads()  # session-acct: session id -> T3 thread, the recorded role of each session
    return files, {p: child_name(first_prompt(p), threads.get(os.path.splitext(os.path.basename(p))[0])) for p in files}


def pm_path(dirs, session, files, kinds):
    """The PM transcript: --session's, else the newest non-worker one in files (None = none)."""
    return session_path(dirs, session) if session else next((p for p in files if kinds[p] is None), None)


def state_lines(dirs, session, hours, now, cwd):
    files, kinds = recent(dirs, hours, now)
    path = pm_path(dirs, session, files, kinds)
    head = parent_line(path, now) if path else "parent: no non-worker transcript in the window; pass --session"
    return [head] + child_lines(files, kinds, now, cwd, hours) + quota_lines(now)


def refuse(msg):
    """One line on stderr, exit 2: a --extend that cannot be set (K not above the thread's context)."""
    print(msg, file=sys.stderr)
    sys.exit(2)


def extend(a, dirs, now):
    """--extend K|off: store or clear the extension of a PM session or worker (--session: a session or native agent id), else of the PM session --state names; --platform codex|antigravity: keyed by session/conversation id; prints one line."""
    side, plat = False, a.platform
    if plat == "codex":
        path = codex_rollout(a)
    elif plat == "antigravity":
        path = antigravity_transcript(a)
    elif a.session:
        path = session_path(dirs, a.session)
        if not path:
            path, side = own_transcript(a.session)
    else:
        files, kinds = recent(dirs, a.hours, now)
        path = pm_path(dirs, None, files, kinds)
    if not path:
        sys.exit("no transcript for --extend: pass --session, or no non-worker transcript in the window")
    if plat == "codex":
        sid = codex_session(path)
    elif plat == "antigravity":
        sid = antigravity_session(path)
    else:
        sid = a.session if side else os.path.splitext(os.path.basename(path))[0]
    entries = pruned_extensions()
    if a.extend == "off":
        entries.pop(sid, None)
        _paths.write_json(extend_file(), entries)
        print(f"extension of {sid[:8]} cleared")
        return
    try:
        k = int(a.extend)
    except ValueError:
        k = 0
    if k < 1:
        refuse(f"--extend takes thousand tokens (a whole number above 0) or off, not {a.extend!r}")
    if plat == "codex":
        tokens = (codex_measure(path) or {}).get("tokens", 0)
    elif plat == "antigravity":
        tokens = (antigravity_measure(path) or {}).get("tokens", 0)
    elif side:
        tokens = (measure(path, True) or {}).get("tokens", 0)
    else:
        tokens = tail_state(path)[0] or 0
    if k * 1000 <= tokens:
        refuse(f"refused: {sid[:8]} is at {tokens // 1000}K already; --extend {k}K must be above that")
    entries[sid] = {"k": k, "set": iso_utc(now)}
    _paths.write_json(extend_file(), entries)
    print(f"extension of {sid[:8]} set to {k}K: normal below it, the stop text from it; a compaction ends it; --extend off clears")


def measure(path, sidechain=False):
    o = last_usage(path, sidechain)
    if not o:
        return None
    u = o["message"]["usage"]
    tokens = u.get("input_tokens", 0) + u.get("cache_read_input_tokens", 0) + u.get("cache_creation_input_tokens", 0)
    fam = family(o["message"].get("model")) or "opus"
    window = WINDOW[fam]
    return {"session": os.path.splitext(os.path.basename(path))[0], "model": o["message"].get("model"), "at": o.get("timestamp"),
            "tokens": tokens, "window": window, "pct": round(100 * tokens / window, 1),
            "read_cost_usd": round(tokens * PRICE[fam][2] / 1e6, 3)}


def win_path(p):
    """Strip the Windows verbatim prefix Codex may put on transcript_path (`\\\\?\\`)."""
    return p[4:] if p.startswith("\\\\?\\") else p


def codex_session(path):
    """Session id of a rollout: the UUID ending its name rollout-<timestamp>-<uuid>.jsonl (the timestamp is the stem's start, not the id)."""
    return os.path.splitext(os.path.basename(path))[0][-36:]


def codex_measure(path):
    """{session, model, at, tokens, window, pct} of a Codex rollout: quota_parse_codex.context_of (last token_count info); None when it has none yet."""
    c = quota_parse_codex.context_of(path)
    if not c:
        return None
    tokens, window = c["tokens"], c["window"]
    return {"session": codex_session(path), "model": c["model"], "at": iso_utc(c["t"]), "tokens": tokens, "window": window,
            "pct": round(100 * tokens / window, 1) if window else None}


def codex_parent_line(path, now):
    """--state line for a Codex rollout, same shape as parent_line (its extension included); no child/worker lines."""
    r = codex_measure(path)
    if not r:
        return f"parent {codex_session(path)[:8]}: no token_count with info in {path}"
    head = f"parent {r['session'][:8]} ctx {r['tokens'] // 1000}K (written {ago(now, os.path.getmtime(path))} ago)"
    b = band(r["tokens"], family(r["model"]), t3=t3_thread(), ext=extension_of(r["session"], path, platform="codex"), session=r["session"])
    if b is None:
        return head
    at, rule = b
    return f"{head} band: {at // 1000}K: {rule}" if at else f"{head} band: {rule}"


def codex_path(session):
    """The rollout of a session id under every Codex home (sessions and archived_sessions); None when none has it."""
    return next((p for root in _paths.codex_homes() for p in quota_parse_codex.rollout_paths(root) if codex_session(p) == session), None)


def codex_compacted_after(path, since):
    """True when the rollout has a compaction newer than epoch since: a `compacted` record, or an event_msg item_completed ContextCompaction (the two boundaries codex-transcript.ts reads)."""
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if '"compacted"' not in line and '"ContextCompaction"' not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            if not isinstance(o, dict):
                continue
            pl = o.get("payload") if isinstance(o.get("payload"), dict) else {}
            item = pl.get("item") if isinstance(pl.get("item"), dict) else {}
            boundary = o.get("type") == "compacted" or (o.get("type") == "event_msg" and pl.get("type") == "item_completed" and item.get("type") == "ContextCompaction")
            t = utc_epoch(o.get("timestamp"))
            if boundary and t is not None and t > since:
                return True
    return False


def codex_rollout(a):
    """The rollout a --platform codex call names: --transcript, else --session's rollout under the Codex homes, else the newest one; None when none is a file."""
    if a.transcript:
        p = win_path(a.transcript)
    elif a.session:
        p = codex_path(a.session)
    else:
        newest = sorted((p for root in _paths.codex_homes() for p in quota_parse_codex.rollout_paths(root)), key=os.path.getmtime, reverse=True)
        p = newest[0] if newest else None
    return p if p and os.path.isfile(p) else None


def codex_main(a):
    """--platform codex: one Codex rollout (codex_rollout). --active lists rollouts written in the last MIN minutes; --state prints the parent line; --extend as for Claude
    (same store, keyed by session id). Child, worker and quota lines are Claude-only."""
    if a.extend is not None:
        return extend(a, None, time.time())
    if a.active is not None:
        cut = time.time() - a.active * 60
        files = [p for root in _paths.codex_homes() for p in quota_parse_codex.rollout_paths(root) if os.path.getmtime(p) >= cut]
        rows = [r for r in (codex_measure(p) for p in files) if r]
        if a.json:
            print(json.dumps(rows, indent=1))
        else:
            for r in sorted(rows, key=lambda r: -r["tokens"]):
                flag = "  WARN" if r["tokens"] >= a.warn_tokens else ""
                print(f"{r['session'][:8]}  {r['tokens']:>9,}  {str(r['pct']):>5}%  {str(r['model']):<16}{flag}")
        return
    path = codex_rollout(a)
    if not path:
        sys.exit(f"no Codex rollout for {a.transcript or a.session or 'the newest session'}")
    if a.state:
        print(codex_parent_line(path, time.time()))
        return
    r = codex_measure(path)
    if not r:
        sys.exit(f"no token_count with info in {path}")
    r["extend"], r["compacts"] = extension_of(r["session"], path, platform="codex"), []
    r["verdict"] = "compact-now" if r["tokens"] >= a.warn_tokens else "ok"
    if a.json:
        print(json.dumps(r, indent=1))
        return
    print(f"session {r['session']}  model {r['model']}  at {r['at']}")
    print(f"context {r['tokens']:,} / {r['window']:,} = {r['pct']} %")
    print(f"verdict: {r['verdict']} (warn at {a.warn_tokens:,})")


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def antigravity_brain_paths():
    """All Antigravity brain transcripts (`transcript_full.jsonl`) under T3 instances and the headless CLI home."""
    home = os.path.expanduser("~")
    pats = (
        os.path.join(glob.escape(home), ".t3", "userdata", "providers", "antigravity", "*", "antigravity-acp", "brain", "*", ".system_generated", "logs", "transcript_full.jsonl"),
        os.path.join(glob.escape(home), ".gemini", "antigravity-cli", "brain", "*", ".system_generated", "logs", "transcript_full.jsonl"),
    )
    out, seen = [], set()
    for pat in pats:
        for p in glob.glob(pat):
            key = os.path.normcase(os.path.realpath(p))
            if os.path.isfile(p) and key not in seen:
                seen.add(key)
                out.append(p)
    return out


def antigravity_session(path):
    """Conversation id of an Antigravity brain transcript: `<id>` from `.../brain/<id>/.system_generated/logs/<file>`, else the stem (same regex as antigravity-transcript.ts#antigravitySessionKey)."""
    norm = win_path(path).replace("\\", "/")
    m = re.search(r"/brain/([^/]+)/\.system_generated/logs/[^/]+$", norm)
    return m.group(1) if m else os.path.splitext(os.path.basename(norm))[0]


def antigravity_path(session):
    """The brain transcript for conversation id `session` across T3 and CLI homes; None when absent."""
    return next((p for p in antigravity_brain_paths() if antigravity_session(p) == session), None)


def antigravity_measure(path):
    """{session, model, at, tokens, window, pct} of an Antigravity brain transcript; None when it has no `PLANNER_RESPONSE` with token counts.
    Reads only the keys `lib/platform/antigravity-transcript.ts#contextTokens` reads (`type == "PLANNER_RESPONSE"`, `input_tokens + cache_read_tokens`), plus `model` and `created_at` for reporting. window/pct are None (no per-model window is measurable)."""
    with open(path, "rb") as f:
        f.seek(max(0, os.path.getsize(path) - TAIL_BYTES))
        lines = f.read().decode("utf-8", "replace").splitlines()
    for line in reversed(lines):
        if '"PLANNER_RESPONSE"' not in line:
            continue
        try:
            o = json.loads(line)
        except Exception:
            continue
        if not isinstance(o, dict) or o.get("type") != "PLANNER_RESPONSE":
            continue
        has_in, has_cache = _is_num(o.get("input_tokens")), _is_num(o.get("cache_read_tokens"))
        if not (has_in or has_cache):
            continue
        tokens = int((o["input_tokens"] if has_in else 0) + (o["cache_read_tokens"] if has_cache else 0))
        model = o.get("model") if isinstance(o.get("model"), str) else None
        at = o.get("created_at") if isinstance(o.get("created_at"), str) else None
        return {"session": antigravity_session(path), "model": model, "at": at, "tokens": tokens, "window": None, "pct": None}
    return None


def antigravity_parent_line(path, now):
    """--state line for an Antigravity brain transcript, same shape as parent_line (its extension included); no child/worker lines."""
    r = antigravity_measure(path)
    if not r:
        return f"parent {antigravity_session(path)[:8]}: no main-thread usage in {path}"
    head = f"parent {r['session'][:8]} ctx {r['tokens'] // 1000}K (written {ago(now, os.path.getmtime(path))} ago)"
    b = band(r["tokens"], family(r["model"]), t3=t3_thread(), ext=extension_of(r["session"], path, platform="antigravity"), session=r["session"])
    if b is None:
        return head
    at, rule = b
    return f"{head} band: {at // 1000}K: {rule}" if at else f"{head} band: {rule}"


def antigravity_transcript(a):
    """The brain transcript a --platform antigravity call names: --transcript, else --session under T3/CLI homes, else the newest brain; None when none is a file."""
    if a.transcript:
        p = win_path(a.transcript)
    elif a.session:
        p = antigravity_path(a.session)
    else:
        newest = sorted(antigravity_brain_paths(), key=os.path.getmtime, reverse=True)
        p = newest[0] if newest else None
    return p if p and os.path.isfile(p) else None


def antigravity_main(a):
    """--platform antigravity: one brain transcript (antigravity_transcript). --active lists brains written in the last MIN minutes; --state prints the parent line; --extend shares the Claude/Codex store keyed by conversation id."""
    if a.extend is not None:
        return extend(a, None, time.time())
    if a.active is not None:
        cut = time.time() - a.active * 60
        files = [p for p in antigravity_brain_paths() if os.path.getmtime(p) >= cut]
        rows = [r for r in (antigravity_measure(p) for p in files) if r]
        if a.json:
            print(json.dumps(rows, indent=1))
        else:
            for r in sorted(rows, key=lambda r: -r["tokens"]):
                flag = "  WARN" if r["tokens"] >= a.warn_tokens else ""
                pct = f"{r['pct']}%" if r["pct"] is not None else "-"
                print(f"{r['session'][:8]}  {r['tokens']:>9,}  {pct:>6}  {str(r['model'] or '?'):<22}{flag}")
        return
    path = antigravity_transcript(a)
    if not path:
        sys.exit(f"no Antigravity brain transcript for {a.transcript or a.session or 'the newest session'}")
    if a.state:
        print(antigravity_parent_line(path, time.time()))
        return
    r = antigravity_measure(path)
    if not r:
        sys.exit(f"no PLANNER_RESPONSE token usage in {path}")
    r["extend"], r["compacts"] = extension_of(r["session"], path, platform="antigravity"), []
    r["verdict"] = "compact-now" if r["tokens"] >= a.warn_tokens else "ok"
    if a.json:
        print(json.dumps(r, indent=1))
        return
    print(f"session {r['session']}  model {r['model']}  at {r['at']}")
    print(f"context {r['tokens']:,}" + (f" / {r['window']:,} = {r['pct']} %" if r["window"] else ""))
    print(f"verdict: {r['verdict']} (warn at {a.warn_tokens:,})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--platform", choices=["claude", "codex", "antigravity"], default="claude", help="transcript format: claude (default), codex (a Codex rollout jsonl), or antigravity (a brain transcript_full.jsonl); non-Claude supports --transcript / --session / --active / --state / --json / --extend")
    ap.add_argument("--session", help="session id (transcript file stem); default: the newest transcript in the project dir -- check the printed id")
    ap.add_argument("--cwd", default=os.getcwd(), help="project working directory that names the transcript dir, else its nearest ancestor with one (default: current dir)")
    ap.add_argument("--active", type=float, metavar="MIN", help="list every session written in the last MIN minutes instead of one session")
    ap.add_argument("--warn-tokens", type=int, default=None, help="verdict threshold in tokens (default: config key context.warn_k x 1000)")
    ap.add_argument("--json", action="store_true", help="print JSON instead of text")
    ap.add_argument("--state", action="store_true", help="print the PM's parent / child / quota lines (see the description) instead of one session's report")
    ap.add_argument("--hours", type=float, default=12, help="--state: transcripts written within this many hours count (default 12)")
    ap.add_argument("--transcript", help="transcript path (a hook's transcript_path): sets --session from its stem and the project dir from it when the file exists; else the session is looked up in every project dir, so a session whose shell moved to another cwd is still found")
    ap.add_argument("--agent", metavar="ID", help="one-session report of native subagent ID of the session (--session / --transcript = its parent, a hook's agent_id): its own transcript <session>/subagents/agent-<ID>.jsonl")
    ap.add_argument("--extend", metavar="K|off", help="more room for a PM session (the PM's own call, no manager yes) or a worker (the PM's answer to its `need`; --session = the id it names): quiet until K thousand tokens, then the stop / cap text; off clears; prints one line (see the description)")
    a = ap.parse_args()
    if a.warn_tokens is None:
        a.warn_tokens = _config.get("delegation-orchestrator", "context.warn_k") * 1000
    if a.platform == "codex":
        return codex_main(a)
    if a.platform == "antigravity":
        return antigravity_main(a)

    dirs = project_dirs(a.cwd)
    if a.transcript:  # a harness may derive transcript_path from the shell's current cwd: a dir that need not exist -> only its stem counts then
        a.session = os.path.splitext(os.path.basename(a.transcript))[0]
        if os.path.isfile(a.transcript):
            dirs = [os.path.dirname(a.transcript)]
    if a.session:
        dirs = session_dirs(dirs, a.session)
    if a.extend is not None:
        return extend(a, dirs, time.time())
    if a.state:
        print("\n".join(state_lines(dirs, a.session, a.hours, time.time(), a.cwd)))
        return
    files = sorted(transcripts(dirs), key=os.path.getmtime, reverse=True)
    if not files:
        sys.exit(f"no transcripts for {a.cwd} in {', '.join(dirs) or 'any config dir'}")
    if a.active is not None:
        cut = time.time() - a.active * 60
        rows = [r for r in (measure(p) for p in files if os.path.getmtime(p) >= cut) if r]
        if a.json:
            print(json.dumps(rows, indent=1))
        else:
            for r in sorted(rows, key=lambda r: -r["tokens"]):
                flag = "  WARN" if r["tokens"] >= a.warn_tokens else ""
                print(f"{r['session'][:8]}  {r['tokens']:>9,}  {r['pct']:>5}%  {r['model']:<16}  {label(session_path(dirs, r['session']))}{flag}")
        return
    path = session_path(dirs, a.session) if a.session else files[0]
    if not path:
        sys.exit(f"no transcript {a.session}.jsonl in {', '.join(dirs)}")
    if a.agent:
        path = agent_path(path, a.agent)
        if not os.path.isfile(path):
            sys.exit(f"no subagent transcript {path}")
    r = measure(path, sidechain=bool(a.agent))
    if not r:
        sys.exit(f"no {'subagent' if a.agent else 'main-thread'} usage in {path}")
    r["extend"] = extension_of(a.agent if a.agent else r["session"], path, bool(a.agent))
    r["compacts"] = compacts(path)
    r["verdict"] = "compact-now" if r["tokens"] >= a.warn_tokens else "ok"
    if a.json:
        print(json.dumps(r, indent=1))
        return
    print(f"session {r['session']}  model {r['model']}  at {r['at']}")
    print(f"context {r['tokens']:,} / {r['window']:,} = {r['pct']} %   next request reads ~${r['read_cost_usd']}")
    for t, trig, pre, post in r["compacts"]:
        print(f"  compact {t} {trig}: {pre:,} -> {post:,}" if pre and post else f"  compact {t} {trig}")
    print(f"verdict: {r['verdict']} (warn at {a.warn_tokens:,})")


if __name__ == "__main__":
    main()
