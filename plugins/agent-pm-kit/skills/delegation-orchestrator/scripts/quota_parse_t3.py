"""T3 provider turns -> spend rows of one provider instance (stdlib only; quota_lib turns them into records). Read-only: the database is live, opened mode=ro.

Source: T3's state database, table orchestration_v2_projection_provider_turns (one row per provider turn, primary key provider_turn_id), payload_json.turnTokenUsage; model from the run's modelSelection, thread and first prompt from the same database.
Covers only turns T3 itself ran: the provider's own app or CLI leaves nothing here. usageScope main_agent: sub-agents the provider started inside a turn are not in the turn's tokens (a possible undercount; hasSubagents is kept).
Tokens: inputTokens INCLUDES cached and cache-creation tokens, reasoningTokens are inside outputTokens. Established from Antigravity's own per-call records (conversations/*.db gen_metadata, usage fields 1.4.2 uncached, 1.4.5 cached, 1.4.3 output, 1.4.9 reasoning, 1.4.10 rest):
turn 1 = 31926 + (2698 + 30119 cached) = 64743 = inputTokens, output 104 + 312 = 416 = outputTokens; per-call context grows monotonically only under this reading. The Claude turns of the table agree (input >= cached + created in 9368 of 9368).
Status: only usageStatus complete carries the whole turn; partial, unavailable and turns without a usage record are counted, never added.
Time: a turn is one record at its completion (a turn can last minutes; its calls are not timed here).
"""
import json
import os
import sqlite3
from datetime import datetime

TOKEN_TYPES = ("input", "output", "cache_read", "cache_write_5m", "cache_write_1h")  # quota_parse layout; T3 does not split cache writes by TTL: all in cache_write_5m
BUSY_S = 5  # wait for a lock: T3 writes in short transactions
QUERY = """select t.provider_turn_id, t.thread_id, t.started_at, t.completed_at, t.payload_json, r.payload_json
from orchestration_v2_projection_run_attempts a
join orchestration_v2_projection_provider_turns t on t.run_attempt_id = a.attempt_id
join orchestration_v2_projection_runs r on r.run_id = a.run_id
where a.provider_instance_id = ? order by t.started_at, t.provider_turn_id"""


def _ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def tokens_of(u):
    """turnTokenUsage -> tokens in TOKEN_TYPES order (input = uncached)."""
    inp, cached, made = u["inputTokens"], u.get("cachedInputTokens") or 0, u.get("cacheCreationTokens") or 0
    return (inp - cached - made, u["outputTokens"], cached, made, 0)


def load_turns(path, instance):
    """-> (turns, threads) of one provider instance; ([], {}) without a database.
    turns: [{id, t (completion, else start), thread, model or None, status, subagents, tokens or None}], tokens only when status is complete. threads: {thread_id: {title, first}} (first = its first user message)."""
    if not os.path.isfile(path):
        return [], {}
    c = sqlite3.connect("file:" + path.replace("\\", "/") + "?mode=ro", uri=True, timeout=BUSY_S)
    try:
        turns, threads = {}, {}
        for tid, thread, start, end, payload, run in c.execute(QUERY, (instance,)):
            u = json.loads(payload).get("turnTokenUsage") or {}
            status = u.get("usageStatus") or "none"
            turns[tid] = {"id": tid, "t": _ts(end or start) if end or start else 0.0, "thread": thread, "model": (json.loads(run).get("modelSelection") or {}).get("model"),
                          "status": status, "subagents": bool(u.get("hasSubagents")), "tokens": tokens_of(u) if status == "complete" else None}
        for thread in {x["thread"] for x in turns.values()}:
            title = c.execute("select title from orchestration_v2_projection_threads where thread_id = ?", (thread,)).fetchone()
            first = c.execute("select payload_json from orchestration_v2_projection_messages where thread_id = ? and role = 'user' order by created_at limit 1", (thread,)).fetchone()
            threads[thread] = {"title": title[0] if title else "", "first": (json.loads(first[0]).get("text") or "") if first else ""}
        return list(turns.values()), threads
    finally:
        c.close()
