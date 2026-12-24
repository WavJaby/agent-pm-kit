"""Manager-message words, read from the local transcripts at query time: `docs_graph.py around` prints them, `docs_state.py rec` checks that a key resolves, `docs_state.py show --clean` lists a session's keys.

A message key = session prefix + message id prefix (_project.MSG_KEY). Its record is the one lib/sticky.ts `managerMessages` gives in the session's one local transcript (one node run per session). The ledger keeps keys only. Failures raise TranscriptError; nothing is written.
Imported by docs_state and docs_graph: this module imports neither, so the two do not cycle.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

from _project import own_session

ROUTE_SCRIPTS = Path(__file__).resolve().parents[2] / "delegation-orchestrator" / "scripts"  # context_usage lives there
TRANSCRIPTS = Path(__file__).resolve().parents[3] / "lib" / "transcripts.mjs"
MANAGER_MESSAGE_TIMEOUT_S = 20  # bound Node startup + the shared transcript classifier before `rec` writes anything; `around` waits at most this per session


class TranscriptError(Exception):
    """A transcript lookup failed: no context_usage, several or no transcript where one is needed, a timeout, a bad node reply."""


def _context_usage():
    """delegation-orchestrator's context_usage (transcript lookups); TranscriptError when it does not load."""
    if str(ROUTE_SCRIPTS) not in sys.path:
        sys.path.append(str(ROUTE_SCRIPTS))
    try:
        import context_usage
    except Exception as e:
        raise TranscriptError(f"context_usage could not locate local transcripts: {e}") from e
    return context_usage


_AGY_RECORD_TYPES = frozenset({"USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "SYSTEM_MESSAGE", "ERROR_MESSAGE"})
_CODEX_RECORD_TYPES = frozenset({"session_meta", "turn_context", "event_msg", "response_item", "compacted"})
_CLAUDE_RECORD_TYPES = frozenset({"user", "assistant", "system", "attachment", "progress", "summary", "file-history-snapshot"})
_AGY_BRAIN_RE = re.compile(r"/brain/[^/]+/\.system_generated/logs/[^/]+$")


def _platform_from_record(o: dict) -> str | None:
    t = o.get("type") if isinstance(o.get("type"), str) else ""
    step = o.get("step_index")
    if (isinstance(step, int) and not isinstance(step, bool)) or t in _AGY_RECORD_TYPES:
        return "antigravity"
    if t in _CODEX_RECORD_TYPES:
        return "codex"
    if t in _CLAUDE_RECORD_TYPES or "message" in o or "promptId" in o or "uuid" in o:
        return "claude"
    return None


def _platform_from_path(path: Path) -> str:
    norm = str(path).replace("\\", "/")
    if path.name.startswith("rollout-"):
        return "codex"
    if path.name in ("transcript_full.jsonl", "transcript.jsonl") or _AGY_BRAIN_RE.search(norm):
        return "antigravity"
    return "claude"


def platform_of(path: Path) -> str:
    """Transcript format of a local file: first recognizable JSONL record's keys (same rules as lib/platform/index.ts#transcriptPlatform), falling back to the path shape when empty or missing."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                s = line.strip()
                if not s:
                    continue
                try:
                    o = json.loads(s)
                except ValueError:
                    continue
                if isinstance(o, dict):
                    hit = _platform_from_record(o)
                    if hit:
                        return hit
    except OSError:
        pass
    return _platform_from_path(path)


def _codex_rollouts(prefix: str) -> set[Path]:
    """Codex rollouts under every Codex home whose session id (UUIDv7) ends in the key prefix: a Codex key = the rollout's last 8 hex."""
    _context_usage()  # puts delegation-orchestrator's scripts on sys.path
    import _paths
    import quota_parse_codex
    from context_usage import codex_session
    return {Path(p).resolve() for root in _paths.codex_homes() for p in quota_parse_codex.rollout_paths(root) if codex_session(p)[-8:] == prefix}


def _antigravity_brains(prefix: str) -> set[Path]:
    """Antigravity brain transcripts across T3 instances and CLI whose conversation id starts with the key prefix."""
    cu = _context_usage()
    return {Path(p).resolve() for p in cu.antigravity_brain_paths() if cu.antigravity_session(p).startswith(prefix)}


def session_transcripts(prefix: str) -> set[Path]:
    """Local transcript files of a message key's session (its 8-char prefix): the own session's file, else `<prefix>*.jsonl` in every local config dir, Codex rollouts ending in the prefix, and Antigravity brains starting with it. Callers need exactly one."""
    cu = _context_usage()
    own = own_session()
    if own and own.startswith(prefix):
        path = cu.find_transcript(own) or cu.antigravity_path(own)
        return {Path(path).resolve()} if path else set()
    claude = {p.resolve() for root in cu.local_roots() for p in Path(root).glob(f"*/{prefix}*.jsonl")}
    return claude | _codex_rollouts(prefix) | _antigravity_brains(prefix)


def _read(path: Path, since: str | None, what: str) -> dict[str, list[dict]]:
    """{messages, notices} of one transcript (one node run of lib/transcripts.mjs), each message cut to {key, ts, parts, uuid?}. `what` opens the TranscriptError text."""
    args = ["node", str(TRANSCRIPTS), "messages", str(path)]
    if since is not None:
        args.append(since)
    args += ["--platform", platform_of(path)]
    try:
        run = subprocess.run(args, text=True, encoding="utf-8", capture_output=True, timeout=MANAGER_MESSAGE_TIMEOUT_S, check=False)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise TranscriptError(f"{what}: sticky.managerMessages failed: {e}") from e
    if run.returncode:
        raise TranscriptError(f"{what}: sticky.managerMessages failed: {(run.stderr or '').strip() or f'rc {run.returncode}'}")
    try:
        out = json.loads(run.stdout)
        return {"messages": [{key: m[key] for key in ("key", "ts", "parts", "uuid") if key in m} | {"key": m["key"]} for m in out["messages"]],
                "notices": [n | {"key": n["key"]} for n in out["notices"]]}
    except (ValueError, KeyError, TypeError) as e:
        raise TranscriptError(f"{what}: sticky.managerMessages returned invalid output") from e


def session_keys(session: str, since: str | None) -> list[str]:
    """Manager message keys at or after `since` of the session with this full id, in transcript order, from its one local transcript (Claude, Codex or Antigravity; an id is unique across them). TranscriptError when none is found or it cannot be read."""
    cu = _context_usage()
    path = cu.find_transcript(session) or cu.codex_path(session) or cu.antigravity_path(session)
    if not path:
        raise TranscriptError(f"no local transcript of session {session}")
    return [m["key"] for m in _read(Path(path), since, f"session {session}")["messages"]]


def scan(keys: list[str], since: str | None, paths: dict[str, Path] | None = None) -> tuple[dict[str, list[dict]], dict[str, list[dict]]]:
    """(key -> managerMessages records of its session, key -> automatedNotices records) for the sessions of `keys`; one node run per session. Each message record: {key, ts, parts, uuid?, promptId?}. TranscriptError unless each session has exactly one transcript."""
    by_session: dict[str, list[str]] = {}
    for key in keys:
        by_session.setdefault(key.partition(".")[0], []).append(key)
    result: dict[str, list[dict]] = {}
    notices: dict[str, list[dict]] = {}
    for prefix, session_keys in by_session.items():
        if paths and prefix in paths:
            path = paths[prefix]
        else:
            matches = session_transcripts(prefix)
            if len(matches) != 1:
                raise TranscriptError(f"msgs {session_keys}: expected one local transcript for session {prefix}, found {len(matches)}")
            path = matches.pop()
        out = _read(path, since, f"msgs {session_keys}")
        for message in out["messages"]:
            result.setdefault(message["key"], []).append(message)
        for notice in out["notices"]:
            notices.setdefault(notice["key"], []).append(notice)
    return result, notices


def stored_text(keys: list[str]) -> dict[str, dict]:
    """key -> {ts, parts} (a manager message; parts = {text, quotes, answers}) | {notice: True} (automated task notice) | {why: <marker>}: `no transcript on this host`, `ambiguous: N transcripts`, `ambiguous: N messages`, `not found in its transcript`.
    A key with no record under its own key resolves by its legacy key (before ec221e8: session.<uuid first 8> of the user record). TranscriptError when a node run fails."""
    by_session: dict[str, list[str]] = {}
    for key in keys:
        by_session.setdefault(key.partition(".")[0], []).append(key)
    out: dict[str, dict] = {}
    readable: list[str] = []
    resolved: dict[str, Path] = {}
    for prefix, session_keys in by_session.items():
        matches = session_transcripts(prefix)
        n = len(matches)
        if n == 0:
            out.update({k: {"why": "no transcript on this host"} for k in session_keys})
        elif n > 1:
            out.update({k: {"why": f"ambiguous: {n} transcripts"} for k in session_keys})
        else:
            resolved[prefix] = matches.pop()
            readable += session_keys
    messages, notices = scan(readable, None, paths=resolved) if readable else ({}, {})
    legacy: dict[str, list[dict]] = {}
    for records in messages.values():
        for m in records:
            if m.get("uuid"):
                legacy.setdefault(f"{m['key'].partition('.')[0]}.{m['uuid'][:8]}", []).append(m)
    for key in readable:
        hits = messages.get(key) or legacy.get(key) or []
        if len(hits) == 1:
            out[key] = {"ts": hits[0].get("ts"), "parts": hits[0].get("parts") or {}}
        elif len(hits) > 1:
            out[key] = {"why": f"ambiguous: {len(hits)} messages"}
        elif key in notices:
            out[key] = {"notice": True}
        else:
            out[key] = {"why": "not found in its transcript"}
    return out
