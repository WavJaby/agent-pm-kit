"""Transcript -> entry of the quota tools: usage records, title and first prompt, delegation evidence, one *.jsonl at a time; $ priced per record.

Cache key = sha256 of this file (quota_lib.PARSE_VER). One file, not a list of functions, because a list can miss a definition (a constant read
at call time, a helper, a method on the store): every definition that can change an entry is here (line parse, token layout, pricing, the
reuse / append / re-parse rule, the entry layout). Imports are stdlib only (quota_report_check --selftest checks it), so nothing this module
reads lives elsewhere and an edit outside it cannot change an entry. The Python version is in the cache file header (quota_lib._base_ver).
"""
import hashlib
import json
import re
from datetime import datetime

# $/MTok: input, output, cache read (claude-api skill table). Cache write: 5-minute TTL 1.25x input, 1-hour TTL 2x input (skill shared/cost-optimization.md + per-model price lines, e.g. Opus 5.5 $5 / $8).
# Claude Code writes almost all main/child cache at the 1-hour TTL, so pricing every write at 1.25x under-counts cold starts.
# Sonnet 5.5 = $2 / $10, cache read $0.10. Haiku 5.5 is tiered on prompt size: $0.10 / $0.50 up to 100K prompt tokens, $0.50 / $2.50 above (skill models.md);
# the table gives no cache-read price for Haiku, 0.01 = 0.1x input as for the other families, scaled with the tier.
PRICE = {"fable": (8, 40, 0.20), "opus": (4, 20, 0.20), "sonnet": (2, 10, 0.10), "haiku": (0.10, 0.50, 0.01)}
# family -> (prompt-token threshold, multiplier on every component above it); prompt = input + cache read + cache writes of one request
PRICE_TIER = {"haiku": (100_000, 5.0)}
CACHE_WRITE_5M_MULT, CACHE_WRITE_1H_MULT = 1.25, 2.0

CHUNK = 8 << 20  # bytes read per step while parsing a transcript (bounds memory; not a tuning result)
EDGE = 4096  # bytes fingerprinted at the head and before the consumed offset: an appended file keeps its entry, a rewritten one is parsed from byte 0

TOKEN_TYPES = ("input", "output", "cache_read", "cache_write_5m", "cache_write_1h")


# Vendor tokens dropped from an offered id's family; the family list itself comes from the platforms (offer_lib), never from a table here.
OFFERED_VENDORS = ("claude", "gpt", "gemini")


def family(model, offered=False):
    """Model id -> its family. PRICE families by substring ('claude-opus-5-5' -> 'opus'). offered=True also derives a family for any other id by rule: split on '-' and '.', drop vendor and numeric tokens, join the rest with '-' ('gpt-6.2-sol' -> 'sol', 'gemini-pro-orchestrator-neon' -> 'pro-orchestrator-neon', 'claude-mythos-5-2' -> 'mythos'); no token left -> None. Such an id has no price and keeps its full id as its routing key (route_pick.model_key)."""
    m = (model or "").lower()
    f = next((f for f in PRICE if f in m), None)
    if f is None and offered:
        f = "-".join(t for t in re.split(r"[-.]", m) if t and not t.isdigit() and t not in OFFERED_VENDORS) or None
    return f


def cost(fam, u):
    i, o, cr = PRICE[fam]
    t_in, t_out, t_cr, t_w5, t_w1h = _tokens(u)
    limit, mult = PRICE_TIER.get(fam, (None, 1.0))
    k = mult if limit is not None and t_in + t_cr + t_w5 + t_w1h > limit else 1.0
    return k * (t_in * i + t_out * o + t_cr * cr + t_w5 * i * CACHE_WRITE_5M_MULT + t_w1h * i * CACHE_WRITE_1H_MULT) / 1e6


def _collect_delegation(line, uses, results):
    """A delegate_task tool_use (input.task) and its tool_result (childThreadId), joined by tool_use id."""
    try:
        d = json.loads(line)
    except Exception:
        return
    msg = d.get("message") if isinstance(d.get("message"), dict) else {}
    content = msg.get("content")
    for b in (content if isinstance(content, list) else []):
        if not isinstance(b, dict):
            continue
        if b.get("type") == "tool_use" and "delegate_task" in str(b.get("name", "")):
            task = (b.get("input") or {}).get("task")
            if isinstance(task, str) and task.strip() and b.get("id"):
                uses[b["id"]] = task.strip()
        elif b.get("type") == "tool_result" and b.get("tool_use_id"):
            body = b.get("content")
            if isinstance(body, list):
                body = " ".join(x.get("text", "") for x in body if isinstance(x, dict))
            m = re.search(r'"childThreadId":\s*"([^"]+)"', str(body))
            if m:
                results[b["tool_use_id"]] = m.group(1)


def _tokens(u):
    cc = u.get("cache_creation") or {}
    cw = u.get("cache_creation_input_tokens", 0)
    w1h = cc.get("ephemeral_1h_input_tokens", 0) if cc else 0
    return (u.get("input_tokens", 0), u.get("output_tokens", 0), u.get("cache_read_input_tokens", 0), cw - w1h, w1h)


def _prompt_text(msg):
    c = msg.get("content")
    if isinstance(c, list):
        c = " ".join(x.get("text", "") for x in c if isinstance(x, dict) and x.get("type") == "text")
    return c if isinstance(c, str) else ""


def _new_entry():
    """Empty transcript entry: parse position, validation stamps, parsed content (see _line)."""
    return {"off": 0, "size": 0, "mtime": None, "head": "", "tail": "", "title": None, "custom_title": None, "summary": None, "prompt": None, "first": None, "uses": {}, "results": {}, "recs": []}


def _fp(path, a, b):
    """sha256 of bytes [a, b) of path: the append check of update."""
    with open(path, "rb") as f:
        f.seek(a)
        return hashlib.sha256(f.read(b - a)).hexdigest()


def _line(line, ent):
    """One transcript line -> ent. Usage records are kept unfiltered: dedup and `since` run in load_usage, in file order, as before."""
    if "delegate_task" in line or "childThreadId" in line:
        _collect_delegation(line, ent["uses"], ent["results"])
    if '"usage"' not in line:
        if '"customTitle"' in line or '"summary"' in line or ent["prompt"] is None and '"type":"user"' in line:
            try:
                d = json.loads(line)
            except Exception:
                return
            ct = d.get("customTitle")
            if isinstance(ct, str) and ct.strip():
                ent["custom_title"] = ct.strip()
                ent["title"] = ent["custom_title"]
            elif d.get("type") == "summary":
                sm = d.get("summary")
                if isinstance(sm, str) and sm.strip():
                    ent["summary"] = sm.strip()
                    if not ent["custom_title"]:
                        ent["title"] = ent["summary"]
            elif d.get("type") == "user" and not ent["prompt"] and not d.get("isMeta") and isinstance(d.get("message"), dict):
                t = _prompt_text(d["message"]).strip()
                if t and not t.startswith("<"):
                    ent["prompt"], ent["first"] = t[:90], t
        return
    try:
        d = json.loads(line)
    except Exception:
        return
    msg = d.get("message") or {}
    if not isinstance(msg, dict):
        return
    u, fam, ts = msg.get("usage"), family(msg.get("model")), d.get("timestamp")
    if not u or not fam or not ts:
        return
    t = datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()
    ent["recs"].append(((msg.get("id"), d.get("requestId")), t, fam, _tokens(u), cost(fam, u)))


def _advance(path, ent, end):
    """Parse the complete lines of path in [ent.off, end) into ent. A trailing partial line is not consumed: ent.off stays at the end of the last complete line, so it is read again next time."""
    with open(path, "rb") as f:
        f.seek(ent["off"])
        pos, carry = ent["off"], b""
        while pos < end:
            chunk = f.read(min(CHUNK, end - pos))
            if not chunk:
                break
            pos += len(chunk)
            *lines, carry = (carry + chunk).split(b"\n")
            for ln in lines:
                ent["off"] += len(ln) + 1
                _line(ln.decode("utf-8", errors="ignore"), ent)
    ent["size"] = end


def update(path, ent, size, mtime_ns):
    """-> (entry, changed) for a transcript of `size` bytes and `mtime_ns`; ent = the cached entry or None (no cache).
    Same size and mtime: ent, False. Grown, mtime not moved back, head and tail fingerprints still match: ent extended in place by the appended complete lines, True.
    Anything else (new, shrunk, rewritten, mtime moved back): a new entry parsed from byte 0, True."""
    if ent is not None and ent["size"] == size and ent["mtime"] == mtime_ns:
        return ent, False
    grown = ent is not None and mtime_ns >= ent["mtime"] and size > ent["off"]
    if not grown or _fp(path, 0, min(EDGE, ent["off"])) != ent["head"] or _fp(path, max(0, ent["off"] - EDGE), ent["off"]) != ent["tail"]:
        ent = _new_entry()
    _advance(path, ent, size)
    ent["mtime"] = mtime_ns
    ent["head"] = _fp(path, 0, min(EDGE, ent["off"]))
    ent["tail"] = _fp(path, max(0, ent["off"] - EDGE), ent["off"])
    return ent, True
