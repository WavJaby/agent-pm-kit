"""Codex rollout -> spend records and rate readings, one rollout file at a time (stdlib only; quota_lib dedups and filters).

Source: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl and $CODEX_HOME/archived_sessions/rollout-*.jsonl (flat; T3 moves ended delegated threads there), plain files only (the .zst copies of older sessions are not read: no zstd in the toolchain).
Spend: a token_usage_record is one response (payload.response_id, payload.usage); its model is turn_context.payload.model of the same file, joined by payload.turn_id.
Readings: event_msg token_count with payload.rate_limits of limit_id "codex" (other ids, e.g. "premium", are another meter).
Windows are keyed by window_minutes, never by slot name: primary held 5 h in some periods and 7 d in others.
Tokens: input = input_tokens - cached_input_tokens (input price), cached_input_tokens (cache-read price), output_tokens (reasoning is inside it, output price); cache writes stay 0 (no billing rule known).
Prices: CODEX_PRICE; a model without an entry is unpriced (usd None) and quota_lib counts it. CODEX_FREE: $0 under a ChatGPT sign-in, applied by quota_lib at load time (the rollout cache holds no sign-in).
Session: the first session_meta of a file names the session, its parent and whether it is a sub-agent; the first user prompt carries the task lines.
Cache: quota_lib keeps each file's spend records and session (key = this file's sha256, size, mtime); a cold parse of the plain set is the cost the cache avoids.
"""
import json
import os
import re
from datetime import datetime

CODEX_LIMIT_ID = "codex"
WINDOW_QUOTA = {300: "5h", 10080: "7d"}  # window_minutes -> quota key of quota_lib.QUOTAS; 300 = 5 h, 10080 = 7 d; other windows (43200 seen) are not recorded
TOKEN_TYPES = ("input", "output", "cache_read", "cache_write_5m", "cache_write_1h")  # quota_parse layout; Codex fills the first three
CODEX_TIER_TOKENS = 272_000  # input tokens (cached included) above which a response takes the above-tier rates (catalog *_above_272k_tokens)
# $/MTok per model: (input, output, cache read) standard, and above CODEX_TIER_TOKENS (None = no tier).
# Source: T3 local catalog %USERPROFILE%\.t3\userdata\usage-model-rates.json, bare openai keys, document fetched 2026-11-23T22:04Z (LiteLLM-style per-token values x 1e6).
# Not an official price list: confirm against the Codex pricing page before a $ figure is quoted.
# codex-auto-review has no catalog key: see CODEX_FREE (free under a ChatGPT sign-in, unpriced under an API key).
CODEX_PRICE = {
    "gpt-6.1-sol": ((2, 10, 0.1), (4, 15, 0.2)),
    "gpt-6.2-sol": ((2, 10, 0.1), (4, 15, 0.2)),
    "gpt-6.1-terra": ((1, 5, 0.05), (2, 7.5, 0.1)),
    "gpt-6-luna": ((0.1, 0.5, 0.01), (0.2, 0.75, 0.02)),
}
# Free models: $0 under the sign-in named here, so no CODEX_PRICE entry (a zero there would read as a price).
# Source: OpenAI Help Center 11369540 "Auto-review" (read 2026-11-24): with a ChatGPT sign-in, checks are free and do not count toward
# plan usage limits; announced 2026-10-06 (X post; secondary articles). The developer docs still say "can add to Codex usage": not the rule used.
# API-key sign-in: the same responses are charged at API rates, not known here -> unpriced (quota_lib.codex_usage).
# The quota cost is measured (quota_report.free_check); the measured band picks the fit rule, not this table.
CODEX_FREE = {"codex-auto-review": {"since": datetime(2026, 10, 6).timestamp(), "auth": "chatgpt"}}  # since: local midnight; auth: auth_mode in ~/.codex/auth.json


def is_free(model, t, auth):
    """One response of model at epoch t costs $0: a CODEX_FREE model on or after its date, under the sign-in it names (auth: lower-case auth_mode or None)."""
    f = CODEX_FREE.get(model)
    return f is not None and t >= f["since"] and auth == f["auth"]
CONTEXT_PREFIXES = ("# AGENTS.md instructions", "<")  # user-role items the client injects before the prompt (AGENTS.md, <environment_context> and other tags)
FIRST_CHARS = 4000  # first-prompt characters kept: the brief's Task: / Phase: lines stand at its top (quota_lib.task_of); bounds the cache entry
GUARDIAN = "guardian_review"  # thread_source of approval reviews: their first user item is the reviewed conversation, not a prompt
EMPTY_META = {"id": "", "child": False, "parent": None, "thread_source": "", "project": "", "cwd": "", "first": "", "sender": ""}  # child = session_meta source.subagent (spawned thread or guardian review); cwd = session_meta cwd; sender = T3 thread that sent the first prompt
# T3 sender line on a prompt an agent sent (delegate_task): `[T3 Code: the agent in T3 thread "<id>" sent this message, not the user.]` + newline. The only Python copy.
# quota_lib.strip_sender and parse_rollout (sender = group 1) use it. Same text as lib/sticky.ts SENDER_LINE; tests/test_parity.py holds them equal.
T3_SENDER_RE = re.compile(r'^\s*\[T3 Code: the agent in T3 thread "([^"\n]*)" sent this message, not the user\.\]\r?\n')
TAIL_BYTES = 1 << 16  # first read of latest_reading's backward scan; doubles until a reading is found or the file starts (I/O step, not a tuning result)
MODEL_SCAN_BYTES = TAIL_BYTES << 8  # 16 MiB: context_of's reach back for the turn_context of a long turn (it sat 208 KB before the end in a live run); pace runs it per tool call -> not the whole file


ROLLOUT_DIRS = ("sessions", "archived_sessions")  # under CODEX_HOME: sessions/**/rollout-*.jsonl + flat archived_sessions/rollout-*.jsonl


def rollout_paths(root):
    """-> sorted plain rollout files under root/sessions/** and root/archived_sessions (empty when missing)."""
    return sorted(os.path.join(d, f) for sub in ROLLOUT_DIRS for d, _, fs in os.walk(os.path.join(root, sub))
                  for f in fs if f.startswith("rollout-") and f.endswith(".jsonl"))


def _ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def _load(raw):
    try:
        return json.loads(raw)
    except ValueError:
        return None


def cost(model, inp, cached, out):
    """One response -> $ at the model's rates; None when unpriced. inp = total input (cached included): above the tier threshold the whole response takes the above-tier rates."""
    std, above = CODEX_PRICE[model]
    i, o, c = above if above and inp > CODEX_TIER_TOKENS else std
    return ((inp - cached) * i + out * o + cached * c) / 1e6


def reading_windows(rate_limits):
    """rate_limits -> {quota: (used_percent, resets_at)} by window_minutes; slot names ignored; the first slot naming a window wins."""
    out = {}
    for slot in ("primary", "secondary"):
        w = rate_limits.get(slot)
        quota = WINDOW_QUOTA.get(w.get("window_minutes")) if isinstance(w, dict) else None
        if quota and quota not in out:
            out[quota] = (w.get("used_percent"), w.get("resets_at"))
    return out


def reading_of(d):
    """Parsed line -> (t, windows) for a codex token_count reading; None for other events, other limit ids and readings with no known window."""
    pl = d.get("payload") if isinstance(d.get("payload"), dict) else {}
    if d.get("type") != "event_msg" or pl.get("type") != "token_count":
        return None
    rl = pl.get("rate_limits")
    if not isinstance(rl, dict) or rl.get("limit_id") != CODEX_LIMIT_ID:
        return None
    win = reading_windows(rl)
    return (_ts(d["timestamp"]), win) if win else None


def parse_rollout(path):
    """One rollout file -> (spend, readings, meta).
    spend: [(response_id, t, model or None, tokens in TOKEN_TYPES order, usd or None)] in file order; model None = no turn_context for its turn.
    readings: [(t, windows)] in file order. meta: session_meta of the file (the first one), see EMPTY_META. Lines are prefiltered on bytes before json: the 468 MB plain set is mostly lines that matter nowhere."""
    models, usage, readings, meta, started = {}, [], [], dict(EMPTY_META), False
    with open(path, "rb") as f:
        for raw in f:
            want_first = not meta["first"] and b'"role":"user"' in raw
            if not (want_first or b'"turn_context"' in raw or b'"token_usage_record"' in raw or b'"rate_limits"' in raw or (not started and b'"session_meta"' in raw)):
                continue
            d = _load(raw)
            if not isinstance(d, dict):
                continue
            pl = d.get("payload") if isinstance(d.get("payload"), dict) else {}
            kind = d.get("type")
            if kind == "session_meta":
                if not started:
                    started, sub = True, isinstance(pl.get("source"), dict) and "subagent" in pl["source"]
                    cwd = pl.get("cwd") or ""
                    meta.update(id=pl.get("id") or "", child=sub, parent=pl.get("parent_thread_id"), thread_source=pl.get("thread_source") or "", project=os.path.basename(cwd.rstrip("\\/")), cwd=cwd)
            elif kind == "response_item" and pl.get("type") == "message" and pl.get("role") == "user":
                if not meta["first"]:
                    text = next((x["text"] for x in pl.get("content") or [] if isinstance(x, dict) and x.get("text") and not x["text"].startswith(CONTEXT_PREFIXES)), "")
                    m = T3_SENDER_RE.match(text)
                    rest = text[m.end():].lstrip() if m else text  # the brief: lstrip drops the blank line after the sender line
                    meta.update(first=rest[:FIRST_CHARS], sender=m.group(1) if m else "")
            elif kind == "turn_context":
                models[pl.get("turn_id")] = pl.get("model")
            elif kind == "token_usage_record" and isinstance(pl.get("usage"), dict):
                usage.append((pl.get("response_id"), _ts(d["timestamp"]), pl.get("turn_id"), pl["usage"]))
            else:
                r = reading_of(d)
                if r is not None:
                    readings.append(r)
    spend = []
    for rid, t, turn, u in usage:
        model = models.get(turn)
        inp, cached, out = u.get("input_tokens", 0), u.get("cached_input_tokens", 0), u.get("output_tokens", 0)
        usd = cost(model, inp, cached, out) if model in CODEX_PRICE else None
        spend.append((rid, t, model, (inp - cached, out, cached, 0, 0), usd))
    return spend, readings, meta


def _last_reading(path):
    """Newest codex reading in one file: backward scan of its tail, the window doubling until a reading is found or the file starts."""
    size = os.path.getsize(path)
    n = TAIL_BYTES
    while True:
        with open(path, "rb") as f:
            f.seek(max(0, size - n))
            lines = f.read().split(b"\n")
        if size > n:  # the first piece starts mid-line
            lines = lines[1:]
        for raw in reversed(lines):
            d = _load(raw) if b'"rate_limits"' in raw else None
            r = reading_of(d) if isinstance(d, dict) else None
            if r is not None:
                return r
        if n >= size:
            return None
        n *= 2


def context_of(path):
    """Newest context reading of one rollout -> {t, tokens, window, model}, None when no token_count with info yet.
    tokens = last_token_usage.input_tokens: the prompt of the last request, cached included (CODEX_TIER_TOKENS counts it the same way); window = model_context_window.
    model = the newest turn_context's model; None when none sits in the last MODEL_SCAN_BYTES. Backward tail scan, window doubling as _last_reading."""
    size = os.path.getsize(path)
    n = TAIL_BYTES
    while True:
        with open(path, "rb") as f:
            f.seek(max(0, size - n))
            lines = f.read().split(b"\n")
        if size > n:  # the first piece starts mid-line
            lines = lines[1:]
        found, model = None, None
        for raw in reversed(lines):
            if found is None and b'"token_count"' in raw:
                found = _token_info(_load(raw))
            if model is None and b'"turn_context"' in raw:
                d = _load(raw)
                if isinstance(d, dict) and d.get("type") == "turn_context":
                    model = (d.get("payload") or {}).get("model")
            if found is not None and model is not None:
                break
        if found is not None and (model is not None or n >= min(size, MODEL_SCAN_BYTES)):  # one turn_context opens a turn: its output can be far past the first window
            return {"t": found[0], "tokens": found[1], "window": found[2], "model": model}
        if n >= size:
            return None
        n *= 2


def _token_info(d):
    """Parsed line -> (t, input tokens of the last request, model_context_window) for an event_msg token_count with info; None otherwise."""
    pl = d.get("payload") if isinstance(d, dict) and isinstance(d.get("payload"), dict) else {}
    info = pl.get("info")
    if not isinstance(d, dict) or d.get("type") != "event_msg" or pl.get("type") != "token_count" or not isinstance(info, dict):
        return None
    last = info.get("last_token_usage")
    if not isinstance(last, dict) or not isinstance(last.get("input_tokens"), int):
        return None
    return (_ts(d["timestamp"]), last["input_tokens"], info.get("model_context_window"))


def latest_reading(root):
    """-> (t, windows) of the newest codex reading under root, or None (passive source: no network, no model call).
    Files are tried newest mtime first; a file holds no reading newer than its mtime, so the scan stops at the first file older than the best reading."""
    best = None
    for path in sorted(rollout_paths(root), key=os.path.getmtime, reverse=True):
        if best is not None and os.path.getmtime(path) < best[0]:
            break
        r = _last_reading(path)
        if r is not None and (best is None or r[0] > best[0]):
            best = r
    return best
