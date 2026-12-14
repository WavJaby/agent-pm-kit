"""Manager-message words, read from the local transcripts at query time: `docs_graph.py around` prints them, `docs_state.py rec` checks that a key resolves.

A message key = session prefix + message id prefix (_project.MSG_KEY). Its record is the one lib/sticky.ts `managerMessages` gives in the session's one local transcript (one node run per session). The ledger keeps keys only. Failures raise TranscriptError; nothing is written.
Imported by docs_state and docs_graph: this module imports neither, so the two do not cycle.
"""
import json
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


def platform_of(path: Path) -> str:
    """Transcript format of a local file: a Codex rollout (`rollout-<time>-<session>.jsonl`), else Claude Code's `<session>.jsonl`. Same name rule as _paths/quota_parse_codex.rollout_paths."""
    return "codex" if path.name.startswith("rollout-") else "claude"


def _codex_rollouts(prefix: str) -> set[Path]:
    """Codex rollouts under every Codex home whose session id (UUIDv7) ends in the key prefix: a Codex key = the rollout's last 8 hex."""
    _context_usage()  # puts delegation-orchestrator's scripts on sys.path
    import _paths
    import quota_parse_codex
    from context_usage import codex_session
    return {Path(p).resolve() for root in _paths.codex_homes() for p in quota_parse_codex.rollout_paths(root) if codex_session(p)[-8:] == prefix}


def session_transcripts(prefix: str) -> set[Path]:
    """Local transcript files of a message key's session (its 8-char prefix): the own session's file, else `<prefix>*.jsonl` in every local config dir, plus the Codex rollouts ending in the prefix. Callers need exactly one."""
    cu = _context_usage()
    own = own_session()
    if own and own.startswith(prefix):
        path = cu.find_transcript(own)
        return {Path(path).resolve()} if path else set()
    claude = {p.resolve() for root in cu.local_roots() for p in Path(root).glob(f"*/{prefix}*.jsonl")}
    return claude | _codex_rollouts(prefix)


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
        args = ["node", str(TRANSCRIPTS), "messages", str(path)]
        if since is not None:
            args.append(since)
        args += ["--platform", platform_of(path)]
        try:
            run = subprocess.run(args, text=True, encoding="utf-8", capture_output=True, timeout=MANAGER_MESSAGE_TIMEOUT_S, check=False)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise TranscriptError(f"msgs {session_keys}: sticky.managerMessages failed: {e}") from e
        if run.returncode:
            raise TranscriptError(f"msgs {session_keys}: sticky.managerMessages failed: {(run.stderr or '').strip() or f'rc {run.returncode}'}")
        try:
            out = json.loads(run.stdout)
            for message in out["messages"]:
                message = {key: message[key] for key in ("key", "ts", "parts", "uuid") if key in message}
                result.setdefault(message["key"], []).append(message)
            for notice in out["notices"]:
                notices.setdefault(notice["key"], []).append(notice)
        except (ValueError, KeyError, TypeError) as e:
            raise TranscriptError(f"msgs {session_keys}: sticky.managerMessages returned invalid output") from e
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
