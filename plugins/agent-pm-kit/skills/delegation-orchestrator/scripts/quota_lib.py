"""Shared loaders + fit for the quota tools: quota samples, per-minute API-dollar spend per model family, interval regression.

Reads: <state>/usage-log.jsonl (<state> = _paths.STATE; rows t, used7, reset, used5, reset5, acct; no platform field = claude; platform codex rows from quota_codex_sample.py, antigravity window rows from quota_antigravity_sample.py (opt-in); written by usage_refresh.mjs --all-accounts: one series per acct, interleaved),
<config dir>/projects/**/*.jsonl for every _paths.config_dirs() (assistant message usage; a projects dir shared by junction is read once, so the path names no account),
$CODEX_HOME/{sessions/**,archived_sessions}/rollout-*.jsonl (codex spend, plain files only; parsed by quota_parse_codex; read only for platform codex),
~/.t3/userdata/statev2.sqlite (antigravity tokens: the turns T3 ran; parsed by quota_parse_t3, opened mode=ro),
<state>/session-acct.jsonl (hooks/session-acct.mjs: session_id -> acct) + <config dir>/history.jsonl (sessionId backfill).
Writes: <state>/cache/quota-report/cache.bin (derived state: transcript parse entries + fit/band memo, an append-only log: a run appends what changed; the CLIs' --no-cache ignores and replaces it)
Accounts: every spend record carries the acct of its session (account_map); samples, intervals and fits are per acct; a pooled fit concatenates the per-acct intervals of one plan (by_plan; plan_of: accounts.json "plan", else the tier the CLI recorded), never across plans.
The fit/band memo needs no plan in its key: it is keyed by the exact inputs, which are one plan's intervals.
Default: mutating (library; no CLI; load_usage and fit write the cache)
"""
import atexit, bisect, collections, contextlib, functools, glob, hashlib, json, marshal, math, os, re, sys, time
from datetime import datetime, timezone, timedelta

import _config
import _paths
import quota_numeric
import quota_parse
import quota_parse_codex
import quota_parse_t3
from quota_parse import CACHE_WRITE_1H_MULT, CACHE_WRITE_5M_MULT, PRICE, TOKEN_TYPES, family  # re-exported: callers use q.PRICE, q.TOKEN_TYPES, family
from quota_numeric import EXCLUDE, FLAG_REASON, HUBER_C, OTHER_LOCAL_SHARE, OTHER_TAIL_K, OUTLIER_K, ROUND_BOUND, ROUND_SD, _lstsq_b, flag, huber_b  # re-exported: callers use q.flag, q.FLAG_REASON, ...

HOME = _paths.HOME
LOG = _paths.LOG
SESSION_ACCT = _paths.SESSION_ACCT
DEFAULT_CFG = ".claude"
# other machines on the same account: <state>/quota-remote/<host>/ = output of scripts/export_usage.mjs (transcript-shaped, usage only)
REMOTE = _paths.REMOTE
LOCAL = "local"


def usage_roots(remote=REMOTE, first=None):
    """-> [(machine, root)]: the projects dir of every config dir (this machine; one per realpath, so a junction is read once), then every <remote>/<host>/ directory.
    first: config dir searched before the discovered ones (the caller's CLAUDE_CONFIG_DIR); on a realpath tie it is the one listed."""
    hosts = sorted(d for d in os.listdir(remote) if os.path.isdir(os.path.join(remote, d))) if os.path.isdir(remote) else []
    seen, local = set(), []
    for cfg in ([first] if first else []) + _paths.config_dirs():
        p = os.path.join(cfg, "projects")
        real = os.path.realpath(p)
        if real not in seen:
            seen.add(real)
            local.append((LOCAL, p))
    return local + [(h, os.path.join(remote, h)) for h in hosts]

QUOTAS = {"5h": ("used5", "reset5"), "7d": ("used7", "reset")}  # row fields per quota; codex rows use the same fields, filled by window_minutes (quota_parse_codex)
WINDOW_S = {"5h": 5 * 3600, "7d": 168 * 3600}  # window length (s) per quota key (weekly and scoped weekly = 168 h)


def linear_pct(quota, reset, now):
    """Theoretical even-pace share (%) of quota window elapsed at `now`: 100 x (now - (reset - window)) / window, clamped [0, 100]; None without an active reset ahead of now."""
    if reset is None or reset <= now:
        return None
    win = WINDOW_S[quota]
    return max(0.0, min(100.0, 100.0 * (now - (reset - win)) / win))


def even_share(reset, now, reset_at=None):
    """Even-pace share (%) of the 7 d window elapsed at now: measured to reset_at (an early reset in force) when given, else to the provider's reset (linear_pct). None without a reset to measure to."""
    if reset_at is not None and reset is not None:
        start = reset - WINDOW_S["7d"]
        return max(0.0, min(100.0, 100.0 * (now - start) / max(reset_at - start, 1)))
    return linear_pct("7d", reset, now)


PLATFORMS = ("claude", "codex")  # token/$ sample rows; quota_fit and quota_series also accept WINDOW_PLATFORMS
WINDOW_PLATFORMS = ("antigravity",)  # per-window rows {group, window, used_pct, reset_t}; T3 turns carry model $ through PLATFORM_USAGE
WINDOW_QUOTAS = {"5h": "5h", "weekly": "7d"}  # WINDOW_PLATFORMS window name -> QUOTAS key (load_meters)
DEFAULT_PLATFORM = "claude"  # usage-log rows without a platform field are Claude's (every row written before 2026-11-24)
CODEX_HOME = os.environ.get("CODEX_HOME") or os.path.join(HOME, ".codex")  # the Codex CLI's own variable and default
CODEX_ACCT = "codex"  # one Codex account per CODEX_HOME; a constant, no account id
T3_DB = os.path.join(HOME, ".t3", "userdata", "statev2.sqlite")  # live database, read-only (quota_parse_t3)
T3_GROUPS = (("Gemini Models", ("gemini",)), ("Claude and GPT models", ("claude", "gpt")))  # Antigravity's /usage groups and the model-name words they hold (its own group descriptions, 2026-11-24)
NO_GROUP = "(no group)"  # a model no group names: its tokens count, its quota window is unknown
T3_PRICE = {  # model -> $/MTok in TOKEN_TYPES order (input, output, cache_read, cache_write_5m, cache_write_1h); API list price, not a bill; no entry = unpriced
    "gemini-4-neon": (3, 15, 0.15, 0, 0),  # aistudio.google.com/docs/pricing, read 2026-11-24; Gemini caching is implicit only: cache write 0
    "gemini-4-hydrogen": (1.5, 7.5, 0.075, 0, 0),  # same page, read 2026-11-24
    "gemini-3.8-flash": (0.75, 3.75, 0.075, 0, 0),  # same page; introductory until 2026-12-31 (from 2027-01-01: 1.5, 7.5, 0.15)
}  # Carbon, Argon not listed: price change 2026-12-01, not used
NO_TURN = "(no turn_context)"  # unpriced bucket: a response whose turn has no model
# Fable's own weekly cap as % of seven_day: get_usage weekly_scoped_shares[].allowance_percent_of_weekly = 50 (read 2026-11-17). usage_refresh.mjs does not log the allowance: a constant here.
FABLE_ALLOWANCE_PCT = 50
FABLE = "fable"  # family key (PRICE)
SCOPED_FABLE = "Fable"  # display_name key of model_scoped; row["scoped"] is {SCOPED_FABLE: util 0-100 of its own cap}
# the usage endpoint's reset timestamp flips by +-60 s between samples; a real reset moves it by >= 1 h
RESET_JITTER_S = 120
OWN_MIN_N = 3  # done tasks per (model, effort, kind) needed for own median, ratio, spread and per-task wall

# Cache: one append-only log of derived state (deleting it costs time, never correctness). Sections, each validated on load:
# files = per transcript, its parsed entry (quota_parse; key = quota_parse.py's sha256 as PARSE_VER), extended by appended bytes;
# rollouts = per codex rollout file, its spend records and session meta (key = quota_parse_codex.py's sha256 as ROLLOUT_VER; re-parsed whole when size or mtime moves);
# memo = results of the pure fit/band functions (quota_numeric), keyed by their exact inputs and quota_numeric.py's sha256 (memo(code=...)).
# Writes: a save appends the frames of what changed; a whole-state snapshot is written only when the file is missing, unusable or stale, or the log is compacted.
CACHE_DIR = os.path.join(_paths.CACHE, "quota-report")
CACHE_FILE = os.path.join(CACHE_DIR, "cache.bin")
CACHE_MAGIC = b"QRC2"  # file = magic + frames; frame = u32 length + sha256(body) + marshal(op); the first op is ("snap", state)
CACHE_SCHEMA = 2  # bump when an op's or an entry's layout changes
SECTIONS = ("files", "rollouts", "memo")
MEMO_KEEP_S = 30 * 86400  # memo entries unused this long are dropped at a snapshot
MEMO_MAX = 2000  # memo entries kept, most recently used first (a band result is a few KB; one run uses about 30 entries)
COMPACT_FACTOR, COMPACT_MIN = 2, 8 << 20  # the log is rewritten as one snapshot when longer than max(COMPACT_MIN, COMPACT_FACTOR x the last snapshot); read at call time


def _src_sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


ROLLOUT_VER = _src_sha(quota_parse_codex.__file__)  # codex rollout entries ("rollouts" section) depend on quota_parse_codex.py only
PARSE_VER = _src_sha(quota_parse.__file__)  # transcript entries depend on quota_parse.py only (its docstring: why one file)


def _canon(x):
    """Exact text of plain data (None, bool, int, float, str, list, tuple, dict). Other types raise TypeError: never keyed by repr."""
    t = type(x)
    if x is None or t in (bool, int, str):
        return repr(x)
    if t is float:
        return "f" + repr(x)
    if t is list:
        return "[" + ",".join(map(_canon, x)) + "]"
    if t is tuple:
        return "(" + ",".join(map(_canon, x)) + ")"
    if t is dict:
        return "{" + ",".join(_canon(k) + ":" + _canon(v) for k, v in x.items()) + "}"
    raise TypeError(t.__name__)


def _np_ver():
    import numpy
    return numpy.__version__


def _base_ver():
    return (CACHE_SCHEMA, sys.version_info[:2])


def _empty():
    return {"ver": _base_ver(), "parse": PARSE_VER, "files": {}, "memo": {}, "rollout_ver": ROLLOUT_VER, "rollouts": {}}


def _frame(op):
    body = marshal.dumps(op)
    return len(body).to_bytes(4, "big") + hashlib.sha256(body).digest() + body


def _ext(state, op):
    """("ext", section, key, base, sets, adds, tail): the entry must still be in the state it was extended from (recs, off, head); otherwise it is dropped and parsed again on use.
    sets = changed scalar fields; adds = {dict field: items new or changed} (uses / results only gain keys)."""
    _, sec, key, base, sets, adds, tail = op
    cur = state[sec].get(key)
    if cur is None or (len(cur["recs"]), cur["off"], cur["head"]) != base:
        state[sec].pop(key, None)
        return
    cur.update(sets)
    for k, items in adds.items():
        cur.setdefault(k, {}).update(items)
    cur["recs"].extend(tail)


def _replay(blob):
    """-> (state, end, snap_end): state = the snapshot with every valid frame after it applied (None: no valid snapshot first); end = offset after the last valid frame; snap_end = offset after the snapshot.
    A frame failing its length, checksum or marshal check ends the replay: the bytes after it are dropped by the next save (the state before it is kept)."""
    state, snap_end, pos, n = None, 0, len(CACHE_MAGIC), len(blob)
    while pos + 36 <= n:
        ln = int.from_bytes(blob[pos:pos + 4], "big")
        body = blob[pos + 36:pos + 36 + ln]
        if len(body) != ln or hashlib.sha256(body).digest() != blob[pos + 4:pos + 36]:
            break
        try:
            op = marshal.loads(body)
            if op[0] == "snap" and state is None:
                state, snap_end = op[1], pos + 36 + ln
            elif op[0] == "put" and state is not None and op[1] in SECTIONS:
                state[op[1]][op[2]] = op[3]
            elif op[0] == "ext" and state is not None and op[1] == "files":
                _ext(state, op)
            else:
                break
        except Exception:
            break
        pos += 36 + ln
    return state, pos, snap_end


def _read(path):
    """-> (state, end, snap_end, due). due None: the file is a valid log, appended to as it is. Else (reason): the next save writes a snapshot; state is empty, or kept but stale (parser changed).
    Missing, truncated, corrupt or another schema/Python version: empty (time cost only, never a wrong result); a present but unusable file says so on stderr."""
    if not os.path.exists(path):
        return _empty(), 0, 0, "missing"
    why, usable, state, end, snap_end = None, False, None, 0, 0
    try:
        with open(path, "rb") as f:
            blob = f.read()
        if blob[:4] != CACHE_MAGIC:
            why = "corrupt or other format (magic)"
        else:
            state, end, snap_end = _replay(blob)
            if state is None:
                why = "corrupt (no snapshot)"
            elif state.get("ver") != _base_ver() or not all(isinstance(state.get(s), dict) for s in SECTIONS):
                why = "other schema or Python version"
            else:
                usable = True
                if end < len(blob):
                    why = "torn tail (bad frame)"  # the valid prefix is the state; the next save rewrites the file
    except Exception as e:
        why = f"unreadable ({type(e).__name__})"
    if not usable:
        print(f"quota cache {path}: {why}; rebuilt", file=sys.stderr)
        return _empty(), 0, 0, why
    if why:
        print(f"quota cache {path}: {why}; tail dropped", file=sys.stderr)
    if state.get("parse") != PARSE_VER:  # parse code changed: file entries stale (memo keys carry their own code hashes)
        state["files"], state["parse"] = {}, PARSE_VER
        print("quota cache: quota_parse.py changed, transcripts re-parsed", file=sys.stderr)
        why = why or "parser changed"
    if state.get("rollout_ver") != ROLLOUT_VER:  # parser changed, or a cache written before the section existed
        state["rollouts"], state["rollout_ver"] = {}, ROLLOUT_VER
        why = why or "rollout parser changed"
    return state, end, snap_end, why


def _load(path):
    """-> the store dict of the file (see _read); what the selftests read."""
    return _read(path)[0]


@contextlib.contextmanager
def _cache_lock(path):
    """Exclusive <path>.lock, a sidecar as append_rows uses: concurrent appends and snapshots do not interleave."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path + ".lock", os.O_RDWR | os.O_CREAT, 0o644)
    try:
        _lock(fd)
        try:
            yield
        finally:
            _unlock(fd)
    finally:
        os.close(fd)


class _Store:
    """The cache log in memory. A mutation queues one frame (none while a snapshot is due: the snapshot holds the state); save() appends the queued frames under the lock, or writes a snapshot (atomic replace) when one is due or the log is too long.
    Nothing changed -> nothing written. A snapshot drops entries of deleted transcripts and memo entries past MEMO_KEEP_S or beyond MEMO_MAX (least recently used first)."""

    def __init__(self, path, fresh=False):
        """fresh: ignore the file (every lookup misses) and replace it on save."""
        self.path, self.pending = path, []
        if fresh:
            self.data, self.end, self.snap_end, self.due = _empty(), 0, 0, "rebuild"
        else:
            self.data, self.end, self.snap_end, self.due = _read(path)

    def _put(self, sec, key, value):
        self.data[sec][key] = value
        if self.due is None:
            self.pending.append(_frame(("put", sec, key, value)))

    def file(self, path):
        return self.data["files"].get(path)

    def put_file(self, path, ent):
        self._put("files", path, ent)

    def extend_file(self, path, base, prev, ent):
        """ent (= data files[path]) was extended in place from base = (recs, off, head) before the call; prev = its fields before, recs left out (dict fields copied).
        Frame = the changed scalars, the new or changed dict items and the appended records: a write proportional to the append, not to the entry."""
        if self.due is None:
            sets, adds = {}, {}
            for k, v in ent.items():
                if k == "recs":
                    continue
                old = prev.get(k)
                if isinstance(v, dict):
                    items = {kk: vv for kk, vv in v.items() if kk not in (old or {}) or old[kk] != vv}
                    if items:
                        adds[k] = items
                elif old != v:
                    sets[k] = v
            self.pending.append(_frame(("ext", "files", path, base, sets, adds, ent["recs"][base[0]:])))

    def rollout(self, path):
        return self.data["rollouts"].get(path)

    def put_rollout(self, path, ent):
        self._put("rollouts", path, ent)

    def memo_get(self, key):
        hit = self.data["memo"].get(key)
        if hit is None:
            return None
        # the access stamp only feeds MEMO_KEEP_S expiry: refreshed once a quarter of it has passed (one frame), not on every hit
        if time.time() - hit[0] > MEMO_KEEP_S / 4:
            self.memo_put(key, hit[1])
        return hit[1]

    def memo_put(self, key, blob):
        self._put("memo", key, (time.time(), blob))

    def save(self):
        if self.due is None and not self.pending:
            return
        try:
            with _cache_lock(self.path):
                size = sum(map(len, self.pending))
                if self.due is not None or not os.path.exists(self.path) or self.end + size > max(COMPACT_MIN, COMPACT_FACTOR * self.snap_end):
                    self._snapshot()
                else:
                    with open(self.path, "ab") as f:
                        f.write(b"".join(self.pending))
                    self.end += size
            self.pending, self.due = [], None
        except Exception as e:  # the report does not depend on the cache: say so, do not fail; the next save rewrites the file
            self.pending, self.due = [], "write failed"
            print(f"quota cache not written ({self.path}): {e}", file=sys.stderr)

    def _snapshot(self):
        now = time.time()
        self.data["files"] = {p: e for p, e in self.data["files"].items() if os.path.exists(p)}
        self.data["rollouts"] = {p: e for p, e in self.data["rollouts"].items() if os.path.exists(p)}
        live = {k: v for k, v in self.data["memo"].items() if now - v[0] <= MEMO_KEEP_S}
        self.data["memo"] = dict(sorted(live.items(), key=lambda kv: kv[1][0], reverse=True)[:MEMO_MAX])
        body = marshal.dumps(("snap", self.data))
        tmp = f"{self.path}.{os.getpid()}.tmp"
        with open(tmp, "wb") as f:
            f.write(CACHE_MAGIC + len(body).to_bytes(4, "big") + hashlib.sha256(body).digest())
            f.write(body)
        _paths.replace(tmp, self.path)
        self.end = self.snap_end = len(CACHE_MAGIC) + 36 + len(body)


_CFG = {"enabled": True, "path": CACHE_FILE, "store": None, "rebuild": False}


def _store():
    if not _CFG["enabled"]:
        return None
    if _CFG["store"] is None:
        _CFG["store"] = _Store(_CFG["path"], fresh=_CFG["rebuild"])
    return _CFG["store"]


def _save_open():
    if _CFG["store"] is not None:
        _CFG["store"].save()


def configure(enabled=True, path=None, rebuild=False):
    """enabled=False: no cache read or write (selftest references). rebuild=True: read nothing, compute everything, replace the file (CLI --no-cache).
    path: cache file (tests use a temp one). Saves the open store first."""
    _save_open()
    _CFG.update(enabled=enabled, path=path or CACHE_FILE, store=None, rebuild=rebuild)


atexit.register(_save_open)


def memo(fn=None, *, code):
    """Cache fn's result under its exact arguments, the sha256 of each file in `code` (the code its result depends on) and the numpy version.
    Sound because fn is a pure function of its arguments and of the files in `code` (fixed seeds inside; nothing time- or environment-dependent may reach it).
    Results are stored with marshal and returned as fresh objects. Arguments outside plain data, or results marshal cannot store, run uncached."""
    tag = "|".join(_src_sha(p) for p in code)

    def deco(f):
        qual = f.__qualname__

        @functools.wraps(f)
        def wrapper(*args, **kwargs):
            st = _store()
            if st is None:
                return f(*args, **kwargs)
            try:
                key = hashlib.sha256(f"{qual}|{tag}|{_np_ver()}|{_canon(args)}|{_canon(sorted(kwargs.items()))}".encode()).hexdigest()
            except TypeError:
                return f(*args, **kwargs)
            hit = st.memo_get(key)
            if hit is not None:
                try:
                    return marshal.loads(hit)
                except Exception:
                    pass  # unreadable entry: recompute, overwrite below
            r = f(*args, **kwargs)
            try:
                st.memo_put(key, marshal.dumps(r))
            except ValueError:
                pass  # result type marshal cannot store
            return r
        return wrapper
    return deco if fn is None else deco(fn)

try:
    from zoneinfo import ZoneInfo
    PACIFIC = ZoneInfo("America/Los_Angeles")
except Exception:  # no tzdata on Windows -> PST; wrong by 1 h during US DST
    PACIFIC = timezone(timedelta(hours=-8))


def fable7(r):
    """Row -> Fable's used % of seven_day = scoped.Fable x FABLE_ALLOWANCE_PCT / 100 (1 util step = 0.5 %). None when the row lacks the field (rows older than the scoped field)."""
    u = (r.get("scoped") or {}).get(SCOPED_FABLE)
    return None if u is None else u * FABLE_ALLOWANCE_PCT / 100


def row_platform(r):
    return r.get("platform", DEFAULT_PLATFORM)


POLICY_FILE = _paths.ACCOUNTS  # "accounts": {budget_key: {plan, policy, policy_until, policy_end, reset_at, t3_provider, ...}}, owned by the orchestrator (SKILL.md §2.1)
POLICIES = ("pace", "burn", "unlimited", "stop")  # SKILL.md §2.1, applied by route.build_accounts; unlisted budget = pace; tools/config.py accepts these


def policies():
    """-> POLICY_FILE's "accounts" {acct: entry}; {} when missing or unreadable (every account is then of unknown plan)."""
    return _paths.read_json(POLICY_FILE).get("accounts") or {}


def policy_expired(entry, now=None):
    """policy_until (epoch s) at or before now -> True. A value that is not a number -> True: a burn override with an unreadable end must not persist."""
    until = (entry or {}).get("policy_until")
    return until is not None and not _config.live(until, now)


def window_reset_since(ref_reset, latest_reset):
    """The 7 d window reset after a reference reading: the latest reading's resets_at lies past ref's (beyond RESET_JITTER_S). None on either side -> False."""
    return ref_reset is not None and latest_reset is not None and not same_window(ref_reset, latest_reset) and latest_reset > ref_reset


def policy_of(pol, ac, now=None):
    """The one reader of an account's policy in force: stored policy; pace when unlisted or its override has expired. An unknown stored name is returned as stored (apply_policy keeps the table row). Time rule only: the ends at a 7 d window reset and stop's even rate are written into the file (end_at_window_reset, end_at_even_rate).
    Read-only: config.py drops expired overrides on its next write."""
    e = pol.get(ac) or {}
    if policy_expired(e, now):
        return "pace"
    return e.get("policy") or "pace"


def reset_at_of(pol, ac, now=None, rows=None, k=None):
    """Budget key's early 7 d reset in force -> epoch s or None: reset_plan's first element. The one reader every caller uses, so all agree."""
    return reset_plan(pol, ac, now, rows, k)[0]


def reset_plan(pol, ac, now=None, rows=None, k=None):
    """-> (reset_at, bank): the manager's reset_at (config.py accounts --reset-at) while in force wins, bank None; else bank_plan(rows, now, k) -> (its reset_at, it), or (None, None).
    rows = the account's usage-log rows, oldest first (the newest is the reading; those since its banked_at show a spent bank); None or [] -> manual only. k = the 7d/5h ratio pace_projection takes, None = unknown.
    Derived at read time, never written: end_at_window_reset ends only the manual one."""
    at = (pol.get(ac) or {}).get("reset_at")
    if _config.live(at, now):
        return at, None
    b = bank_plan(rows, time.time() if now is None else now, k) if rows else None
    return (b["reset_at"], b) if b else (None, None)


REFILL_NOISE_PCT = 1  # used % drop within one window up to this = rounding, not a refill (refilled): every in-window drop in the 2026-12-24 log (130 k rows, 3 accounts) outside a redeem was exactly 1 point; a redeem refills to ~0


def banks_spent(rows, platform):
    """Redeems seen in rows (the account's, oldest first, all read since the bank read): Claude: a 7 d refill (refilled); Codex: the 7 d reset moves before the old one passed (a redeem restarts the window)."""
    n = 0
    seen = [r for r in rows if r.get("used7") is not None and r.get("reset") is not None]
    for a, b in zip(seen, seen[1:]):
        if platform == "codex":
            n += not same_window(a["reset"], b["reset"]) and b["t"] < a["reset"] - RESET_JITTER_S
        else:
            n += refilled(a, b, "7d")
    return n


def bank_plan(rows, now, k=None):
    """When to redeem the next banked reset, from the newest reading of rows (one account's, oldest first; banked = sorted bank expiries, banked_at = their read time). None when no bank counts.
    L = 100 - used7, R = the provider's 7 d reset, E_i = unexpired expiries, less one per redeem since banked_at (banks_spent: the earliest went; the next bank read lists the rest).
    Codex (a redeem restarts the window): reset_at = E_1 when E_1 < R.
    Claude (a redeem refills, R stays): m = 100 k / 5 (%/h: every 5 h window full; k None -> no cap). Bank i counts when E_i <= R, or with k when using it now gains more than keeping it: min(100, max(0, m (R-now) - L - 100 c)) > min(100, m (E_i - R)), c = banks counted before it.
      n counted; D_j = min(E_(j+1), R) for j < n, D_n = R; rate = min(m, max_j (L + 100 j) / (D_j - now)); reset_at = min(now + L / rate, D_0): the pace that uses every counted bank and ends at 0 at R.
    -> {reset_at, n, expires (E_1), now (L = 0: redeem now), spent}. Antigravity rows hold no banks -> None."""
    r = next((x for x in reversed(rows) if x.get("used7") is not None), None)
    if r is None or not r.get("banked") or r.get("reset") is None or r["reset"] <= now:
        return None
    plat = row_platform(r)
    R, L = float(r["reset"]), max(0.0, 100.0 - float(r["used7"]))
    spent = banks_spent([x for x in rows if x.get("acct") == r.get("acct") and x["t"] >= (r.get("banked_at") or r["t"])], plat)
    E = sorted(float(e) for e in r["banked"] if e > now)[spent:]
    if not E:
        return None
    if plat == "codex":
        return {"reset_at": E[0], "n": 1, "expires": E[0], "now": L == 0, "spent": spent} if E[0] < R else None
    h = lambda t: (t - now) / 3600.0  # noqa: E731 -- hours from now
    m = 100.0 * k / 5.0 if k else None
    n = 0
    for e in E:
        if e <= R or (m is not None and min(100.0, max(0.0, m * h(R) - L - 100.0 * n)) > min(100.0, m * (h(e) - h(R)))):
            n += 1
        else:
            break  # later expiries gain more by keeping
    if not n:
        return None
    D = [min(E[j], R) for j in range(n)] + [R]
    rate = max((L + 100.0 * j) / max(h(D[j]), 1e-9) for j in range(n + 1))
    if m is not None:
        rate = min(rate, m)
    at = min(now + 3600.0 * L / rate, D[0])
    return {"reset_at": at, "n": n, "expires": E[0], "now": L == 0, "spent": spent}


def bank_rows(row, log=LOG):
    """Newest reading -> the rows bank_plan needs: the account's since its banked_at (read from the log), [row] without banks. For callers holding only the newest reading (sampler, config.py)."""
    if not row or not row.get("banked"):
        return [row] if row else []
    since = row.get("banked_at") or row["t"]
    return [r for r in load_samples(since, log, row_platform(row)) if r.get("acct") == row.get("acct")] or [row]


def window_bound(e):
    """Entry holds a field the sampler ends: a policy_end 7d_reset / even override (7 d window reset; even also its even rate), or a reset_at."""
    return isinstance(e, dict) and (e.get("policy_end") in ("7d_reset", "even") or "reset_at" in e)


def end_at_window_reset(entries, latest):
    """The one writer of the 7 d window-reset end (quota_sample --write after any platform sampling). entries = accounts.json "accounts", changed in place; latest = latest_7d {budget_key: {used, reset}} of the newest reading.
    Per budget with a reading: a policy_end 7d_reset or even override whose window reset before policy_until -> dropped whole (policy too); a reset_at whose window reset after reset_ref -> dropped with reset_ref; a reset_at without reset_ref (set before any reading) -> reset_ref = that reading's reset.
    -> True when entries changed."""
    changed = False
    for acct in list(entries):
        e, r = entries[acct], (latest.get(acct) or {}).get("reset")
        if r is None or not window_bound(e):
            continue
        if e.get("policy_end") in ("7d_reset", "even") and window_reset_since(e.get("policy_until"), r):
            for k in ("policy", "policy_until", "policy_end"):
                e.pop(k, None)
            changed = True
        if "reset_at" in e:
            if e.get("reset_ref") is None:
                e["reset_ref"] = r
                changed = True
            elif window_reset_since(e["reset_ref"], r):
                e.pop("reset_at")
                e.pop("reset_ref")
                changed = True
        if not e:
            entries.pop(acct)
    return changed


def stop_even(pol, ac):
    """Stop that ends at the even rate: policy_end "even" (tools/config.py --policy stop alone). Readers: stop until policy_until or until the sampler drops it from the file (end_at_even_rate)."""
    e = pol.get(ac) or {}
    return e.get("policy") == "stop" and e.get("policy_end") == "even"


def end_at_even_rate(entries, latest, now, rows=None):
    """The one writer of stop's even-rate end (quota_sample --write, with end_at_window_reset). A stop with policy_end "even" -> policy, policy_until, policy_end dropped once used7 <= the even share of its newest reading (even_share, toward reset_at_of when in force).
    latest as end_at_window_reset; rows = {budget: bank_rows of its newest reading} for a bank-derived reset_at (k unknown here); no reading or no reset ahead -> kept. -> True when entries changed."""
    changed = False
    for acct in list(entries):
        e, rd = entries[acct], latest.get(acct) or {}
        if not stop_even(entries, acct) or rd.get("used") is None or rd.get("reset") is None:
            continue
        share = even_share(rd["reset"], now, reset_at_of(entries, acct, now, (rows or {}).get(acct)))
        if share is None or rd["used"] > share:
            continue
        for k in ("policy", "policy_until", "policy_end"):
            e.pop(k, None)
        changed = True
        if not e:
            entries.pop(acct)
    return changed


TAIL_BYTES = 1 << 20  # ~1 MB of log = hours of rows at today's ~3 rows/min: holds every sampling account's newest row


def latest_7d(accts, log=LOG, platform=DEFAULT_PLATFORM):
    """-> {budget key: {"used": 7 d used %, "reset": 7 d resets_at, "row": the raw row}}; platform=None scans all usage-log formats. Reads the log's last TAIL_BYTES, the whole log only when a requested key is missing there; {} without a log."""
    want, found = set(accts), {}
    used_key, reset_key = QUOTAS["7d"]

    def scan(lines):
        for line in lines:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if not isinstance(r, dict):
                continue
            plat = row_platform(r)
            if platform is not None and plat != platform:
                continue
            if plat in WINDOW_PLATFORMS:
                if not window_ok(r) or WINDOW_QUOTAS.get(r.get("window")) != "7d":
                    continue
                acct, used, reset = r["group"], r.get("used_pct"), r.get("reset_t")
            else:
                if not sample_ok(r):
                    continue
                acct, used, reset = r.get("acct"), r.get(used_key), r.get(reset_key)
            if acct in want and _num(reset):
                found[acct] = {"used": used if _num(used) else None, "reset": reset, "row": r}  # append-only log: last reading wins

    try:
        size = os.path.getsize(log)
        with open(log, "rb") as f:
            f.seek(max(0, size - TAIL_BYTES))
            tail = f.read().decode("utf-8", "ignore").splitlines()
        scan(tail[1:] if size > TAIL_BYTES else tail)  # the first tail line may be cut
        if size > TAIL_BYTES and want - set(found):
            found.clear()
            with open(log, encoding="utf-8-sig", errors="ignore") as f:
                scan(f)
    except OSError:
        return {}
    return found


def canon_plan(v):
    """Plan label -> pooling key: case, spaces, "_" and "-" dropped ("Max 5x" = "max-5x" = "max5x"; "pro" stays); None for a non-string or blank value."""
    s = re.sub(r"[\s_-]+", "", v).lower() if isinstance(v, str) else ""
    return s or None


@functools.lru_cache(maxsize=None)  # the detected tiers, read once per process (account_entries spawns node)
def detected_plans():
    """-> {acct: canon_plan(plan)} each account's own CLI reports: Claude's tier (lib/account.mjs candidates: "max 5x", "pro"), Codex's plan in its newest reading (lib/quota/sample-codex.ts); accounts without one are absent."""
    out = {c["acct"]: canon_plan(c["tier"]) for c in _paths.account_entries() if c.get("acct") and c.get("tier")}
    codex = canon_plan(latest_7d([CODEX_ACCT], LOG, "codex").get(CODEX_ACCT, {}).get("row", {}).get("plan"))
    return {**out, CODEX_ACCT: codex} if codex else out


def name_of(ac):
    """acct -> account NAME (lib/account.mjs nameOf = tools/accounts.mjs list); None for a key no config dir holds (Codex, Antigravity group, logged out): never guessed."""
    return next((target["display_name"] for target in budget_targets() if ac and target["acct"] == ac), None)


def budget_targets():
    """User-facing NAMEs -> existing quota keys: Claude candidates, Codex, and Antigravity groups."""
    out = [{"name": c.get("name"), "display_name": c.get("name"), "acct": c.get("acct"), "platform": DEFAULT_PLATFORM, "dir": c.get("dir")}
           for c in _paths.account_entries()]
    out.append({"name": CODEX_ACCT, "display_name": None, "acct": CODEX_ACCT, "platform": "codex", "dir": None})
    out.extend({"name": group, "display_name": None, "acct": group, "platform": "antigravity", "dir": None} for group, _ in T3_GROUPS)
    return out


def plan_of(pol, ac):
    """The one plan resolver (badge, tabs, fits, quota_status): accounts.json "plan" when set, else the detected tier of ac; None = neither, so the account is never pooled."""
    return canon_plan((pol.get(ac) or {}).get("plan")) or detected_plans().get(ac)


def plan_key(pol, ac):
    """Pooling key of one account: its plan; an unknown plan keys on the account itself, so it is never pooled with another. Codex's plans carry its name: Claude sells a "pro" too."""
    plan = plan_of(pol, ac)
    return f"unknown-{ac}" if not plan else f"{CODEX_ACCT}-{plan}" if ac == CODEX_ACCT else plan


def by_plan(items, pol, acct=lambda r: r.get("acct")):
    """Sample rows (or records, with acct = their account getter) -> {plan_key: [items]}, keys in order of first appearance, items in input order. Anything pooled across accounts takes one value of this."""
    out = {}
    for x in items:
        out.setdefault(plan_key(pol, acct(x)), []).append(x)
    return out


LOG_BLOCK_BYTES = 1 << 16  # backward-seek read step for usage-log.jsonl when since > 0 (I/O step, same as quota_parse_codex.TAIL_BYTES)
LOG_ORDER_MARGIN_S = 3600  # backward scan stops once a block reaches t < since - margin; absorbs concurrent sampler fetch delays (measured host max recent inversion: 0 s)
_MALFORMED_SEEN = set()
_num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def sample_ok(r):
    """Usage-log row shape every consumer relies on: object, finite numeric t, used7 present and numeric or null, used5 numeric or null when present, scoped an object when present."""
    return (isinstance(r, dict) and _num(r.get("t")) and "used7" in r and (r["used7"] is None or _num(r["used7"]))
            and (r.get("used5") is None or _num(r["used5"])) and isinstance(r.get("scoped") or {}, dict))


def window_ok(r):
    """WINDOW_PLATFORMS row shape (load_windows, load_meters): finite numeric t, str group, window, used_pct numeric or null, reset_t numeric or null."""
    return (_num(r.get("t")) and isinstance(r.get("group"), str) and isinstance(r.get("window"), str)
            and (r.get("used_pct") is None or _num(r["used_pct"])) and (r.get("reset_t") is None or _num(r["reset_t"])))


def row_ok(r):
    """Any usage-log row valid for its kind: a WINDOW_PLATFORMS row by window_ok, every other row by sample_ok."""
    return isinstance(r, dict) and (window_ok(r) if r.get("platform") in WINDOW_PLATFORMS else sample_ok(r))


def _log_lines_since(path, since=0, errors="strict"):
    """Yield lines of an append-only JSONL usage log covering t >= since in file order (trailing newline preserved).
    since <= 0 streams forward from byte 0; since > 0 seeks backward from EOF in LOG_BLOCK_BYTES blocks until a block's first valid row has t < since - LOG_ORDER_MARGIN_S."""
    if since <= 0:
        with open(path, encoding="utf-8-sig", errors=errors) as f:
            yield from f
        return
    cutoff = since - LOG_ORDER_MARGIN_S
    blocks = []
    with open(path, "rb") as f:
        pos = f.seek(0, os.SEEK_END)
        carry = b""
        stop = False
        while pos > 0 and not stop:
            step = min(pos, LOG_BLOCK_BYTES)
            pos -= step
            f.seek(pos)
            buf = f.read(step) + carry
            parts = buf.splitlines(keepends=True)
            if pos > 0:
                carry = parts[0] if parts else b""
                chunk = parts[1:]
            else:
                carry = b""
                chunk = parts
                if chunk and chunk[0].startswith(b"\xef\xbb\xbf"):
                    chunk[0] = chunk[0][3:]
            if chunk:
                blocks.append(chunk)
                for raw in chunk:
                    try:
                        r = json.loads(raw)
                    except ValueError:
                        continue
                    if isinstance(r, dict) and _num(r.get("t")):
                        if r["t"] < cutoff:
                            stop = True
                        break
    for chunk in reversed(blocks):
        for raw in chunk:
            yield raw.decode("utf-8", errors=errors)


def load_samples(since=0, log=LOG, platform=DEFAULT_PLATFORM):
    """-> rows of one platform sorted by t; every row has "acct" (rows logged before the sampler recorded it take the first logged acct: they belong to the original account) and "fable7" (fable7(), None without scoped)."""
    rows, bad = [], 0
    for line in _log_lines_since(log, since):
        try:
            r = json.loads(line)
        except ValueError:
            bad += line.endswith("\n") and bool(line.strip())  # an unterminated last line is a write in progress, not damage
            continue
        if not row_ok(r):
            bad += 1
            continue
        if r["t"] >= since and row_platform(r) == platform:
            rows.append(r)
    if bad and log not in _MALFORMED_SEEN:  # one line per log and process: the report loads each platform separately
        _MALFORMED_SEEN.add(log)
        print(f"quota_lib: {log}: skipped {bad} malformed row(s) (not JSON, or fields invalid for the row's kind: sample_ok / window_ok)", file=sys.stderr)
    rows.sort(key=lambda r: r["t"])
    first = next((r["acct"] for r in rows if r.get("acct")), None)
    for r in rows:
        r["acct"] = r.get("acct") or first
        r["fable7"] = fable7(r)
    return rows


def load_windows(platform, since=0, log=LOG):
    """-> rows of one WINDOW_PLATFORMS platform with t >= since, sorted by t. No acct: a row is one (group, window) reading."""
    rows = []
    try:
        for line in _log_lines_since(log, since, errors="ignore"):
            try:
                r = json.loads(line)
            except Exception:
                continue
            if isinstance(r, dict) and r.get("platform") == platform and window_ok(r) and r["t"] >= since:
                rows.append(r)
    except OSError:
        return []
    rows.sort(key=lambda r: r["t"])
    return rows


def load_meters(platform=DEFAULT_PLATFORM, since=0, log=LOG):
    """-> rows of any platform in load_samples' shape, so intervals, forecast and charts have one input: acct = the account, or a WINDOW_PLATFORMS row's group.
    The windows of one (t, group) merge into one row (used5/reset5, used7/reset; a window without a reading is None). A window name outside WINDOW_QUOTAS raises: it would otherwise vanish."""
    if platform in PLATFORMS:
        return load_samples(since, log=log, platform=platform)
    out = {}
    for r in load_windows(platform, since, log=log):
        if r["window"] not in WINDOW_QUOTAS:
            raise ValueError(f"{platform}: window {r['window']!r} not in WINDOW_QUOTAS")
        row = out.setdefault((r["t"], r["group"]), {"t": r["t"], "platform": platform, "acct": r["group"], **{k: None for pair in QUOTAS.values() for k in pair}})
        used, reset = QUOTAS[WINDOW_QUOTAS[r["window"]]]
        row[used], row[reset] = r["used_pct"], r["reset_t"]
    return list(out.values())


def _lock(fd):
    """Blocks until this process holds the exclusive lock on fd: msvcrt byte lock (retried) on Windows, flock elsewhere."""
    if os.name != "nt":
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_EX)
        return
    import msvcrt
    os.lseek(fd, 0, os.SEEK_SET)
    while True:
        try:
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            return
        except OSError:
            time.sleep(0.001)


def _unlock(fd):
    if os.name != "nt":
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_UN)
        return
    import msvcrt
    os.lseek(fd, 0, os.SEEK_SET)
    msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)


def append_rows(path, rows):
    """Rows -> one JSON line each, appended under <path>.lock (_paths.locked, the lock the TypeScript writers take): Windows O_APPEND is seek + write, not atomic across processes,
    so concurrent writers overwrite each other's rows. A log whose last byte is not a newline gets one first, so no row joins another line."""
    payload = "".join(json.dumps(row, separators=(",", ":")) + "\n" for row in rows).encode("utf-8")
    with _paths.locked(path):
        need_nl = False
        if os.path.exists(path) and os.path.getsize(path):
            with open(path, "rb") as f:
                f.seek(-1, os.SEEK_END)
                need_nl = f.read(1) != b"\n"
        with open(path, "ab") as f:
            f.write((b"\n" if need_nl else b"") + payload)


def refilled(a, b, quota):
    """Quota refilled between consecutive readings a -> b of one account with the reset time unmoved (a redeemed Claude bank): used % fell by > REFILL_NOISE_PCT. Live rows compare meter5 / meter7: estimates step back at a crossing."""
    used, reset = QUOTAS[quota]
    meter = used.replace("used", "meter")
    u0, u1 = (r[used] if r.get(meter) is None else r[meter] for r in (a, b))
    return same_window(a.get(reset), b.get(reset)) and u1 < u0 - REFILL_NOISE_PCT


def same_span(r, prev, quota):
    """Reading r continues the span of prev, the reading just before it: one account, one window, no refill between. Within a span used % only rises, so every rate, rise or interval stays inside one."""
    reset = QUOTAS[quota][1]
    return r.get("acct") == prev.get("acct") and same_window(r.get(reset), prev.get(reset)) and not refilled(prev, r, quota)


def last_span(rows, quota):
    """One account's readings of quota, oldest first -> the trailing ones in the newest reading's window, from its last refill on; [] -> []."""
    reset = QUOTAS[quota][1]
    i = len(rows) - 1
    while i > 0 and same_window(rows[i - 1].get(reset), rows[-1].get(reset)) and same_span(rows[i], rows[i - 1], quota):
        i -= 1
    return rows[max(i, 0):]


def _jsonl(path):
    try:
        f = open(path, encoding="utf-8-sig", errors="ignore")
    except OSError:
        return
    with f:
        for line in f:
            try:
                yield json.loads(line)
            except Exception:
                continue


def account_map(log=SESSION_ACCT, home=HOME, samples=LOG):
    """-> (resolve(session_id, t) -> acct, default acct). Order: session-acct row (latest with row t <= t, else the session's first row);
    no row -> the config dir whose history.jsonl names the session, else default (the DEFAULT_CFG dir's acct, else the first acct in the usage log)."""
    by_sess, cfg_acct = collections.defaultdict(list), {}
    for r in _jsonl(log):
        if r.get("session_id") and r.get("acct"):
            by_sess[r["session_id"]].append((r.get("t", 0), r["acct"]))
            cfg_acct.setdefault(r.get("cfg"), r["acct"])
    for v in by_sess.values():
        v.sort()
    default = cfg_acct.get(DEFAULT_CFG) or next((r["acct"] for r in _jsonl(samples) if r.get("acct") and row_platform(r) == DEFAULT_PLATFORM), None)
    hist = {}
    for d in _paths.config_dirs(home):
        a = cfg_acct.get(os.path.basename(d))
        if a:
            for r in _jsonl(os.path.join(d, "history.jsonl")):
                if r.get("sessionId"):
                    hist.setdefault(r["sessionId"], a)

    def resolve(sid, t):
        rs = by_sess.get(sid)
        if rs:
            return next((a for rt, a in reversed(rs) if rt <= t), rs[0][1])
        return hist.get(sid, default)
    return resolve, default


# T3 records each delegated child's thread id in session-acct.jsonl ("thread", from T3CODE_THREAD_ID). A child's thread starts with this prefix; the owner's own threads are plain UUIDs, '' outside T3.
T3_DELEGATED_PREFIX = "thread:delegated-task:"
# T3 composes a child's first prompt as this preamble (when delegate_task sets a role) followed by the task text.
T3_ROLE_PREAMBLE_RE = re.compile(r"Act as the \S+ sub-agent for this task\.\n\n")
# Codex only (codex_usage): a rollout has no delegate_task record, so this prompt shape is the fallback signal. Not exact: children that open otherwise are missed, owner prompts that match are misread.
DELEGATED_RE = re.compile(r"(Act as|You are) (the |an? )?\S*\s*(sub-?agent|child)", re.I)
PROBE_DIR_PREFIX = "agent-pm-kit-tmp-"  # temporary probe directory prefix; sessions under it are classified as scope "probe", not workers
PROBE_PROJECT_RE = re.compile(r"(?:^|-)" + re.escape(PROBE_DIR_PREFIX))  # Claude project dir name encodes path separators as "-"
SESSION_SCOPES = ("main", "subagent", "delegated", "guardian", "probe")
WORKER_SCOPES = frozenset({"subagent", "delegated"})


def is_probe_cwd(cwd):
    """True when any path component of cwd starts with PROBE_DIR_PREFIX."""
    return any(part.startswith(PROBE_DIR_PREFIX) for part in (cwd or "").replace("\\", "/").split("/"))


def is_probe_project(project):
    """True when an encoded Claude project dir name contains a PROBE_DIR_PREFIX path segment."""
    return bool(PROBE_PROJECT_RE.search(project or ""))


def is_worker_session(meta):
    """True when a session dict (load_usage / codex_usage / t3_usage) is a worker (subagent or delegated), excluding main, guardian and probe."""
    sc = (meta or {}).get("scope")
    if sc is not None:
        return sc in WORKER_SCOPES
    return bool((meta or {}).get("child") or (meta or {}).get("delegated"))


def session_threads(log=SESSION_ACCT):
    """-> {session_id: thread} from the first session-acct row that carries a thread (the session's start). Rows from before the hook recorded threads are skipped."""
    out = {}
    for r in sorted(_jsonl(log), key=lambda r: r.get("t", 0)):
        if r.get("session_id") and "thread" in r and r["session_id"] not in out:
            out[r["session_id"]] = r["thread"] or ""
    return out


def brief_core(first):
    """A session's first prompt minus the T3 role preamble -> the task text that delegate_task was given."""
    m = T3_ROLE_PREAMBLE_RE.match(first or "")
    return (first[m.end():] if m else (first or "")).strip()


# Brief header lines (Role, Task, Kind, Effort): the one Python set; TS twin lib/brief.ts, tests/test_parity.py holds both equal. Each value is the WHOLE line (prose "Role: of the work" is none); `<...>` = unfilled template.
# Nodes: _project.NODES_LINE.
ROLES = ("implementer", "researcher", "designer", "reviewer", "tester")  # the five worker roles (rules section Worker)
ROLE_LINE_RE = re.compile(r"^Role: (" + "|".join(ROLES) + r")[ \t\r]*$", re.M)


def role_of(text):
    """A brief's Role: line value; none (or not one of ROLES) = implementer (rules section Worker)."""
    m = ROLE_LINE_RE.search(text or "")
    return m.group(1) if m else "implementer"


# Brief signals = exactly what the kit's own dispatch paths write (lib/sticky.ts isBrief; tests/test_parity.py holds them equal):
# T3's wrapper sentence on its own line, or a first line `Role: <one of the five roles>`. Never a bare prefix a person may type ("Act as the reviewer and ...").
BRIEF_HEAD_RE = re.compile(r"Act as the \S+ sub-agent for this task\.(\r?\n|$)")


def is_brief(prompt):
    """True when a first prompt is a worker brief the kit itself wrote."""
    t = (prompt or "").lstrip()
    return bool(BRIEF_HEAD_RE.match(t) or ROLE_LINE_RE.match(t.split("\n", 1)[0]))


# T3 sender line on a delegated child's first prompt: the pattern is quota_parse_codex.T3_SENDER_RE (the one Python copy; quota_lib imports that module, not the reverse).
# Only that leading line goes; is_brief runs on the rest.
def strip_sender(first):
    """First prompt minus its leading T3 sender line; other text unchanged."""
    return quota_parse_codex.T3_SENDER_RE.sub("", first or "")


def is_worker(thread, first):
    """True for a T3 worker session. thread = its session-acct thread, None when no row carries one.
    A row decides on its own (recorded fact: delegated prefix = child). No row: the first prompt is a brief once its sender line is stripped."""
    if thread is not None:
        return thread.startswith(T3_DELEGATED_PREFIX)
    return is_brief(strip_sender(first))


# Task = whole `Task: <name>` line of a worker brief (`<name>` = placeholder, no match), optional `Phase: plan`. No such line = untaskable; no older-pattern
# fallback (task `x`, state/x.md): do not add one back.
TASK_LINE_RE = re.compile(r"^Task: (?!<)(\S+)[ \t\r]*$", re.M)  # whole line, one token: "Task: observe the ..." is prose, no task (every platform, routing included)
PHASE_LINE_RE = re.compile(r"^Phase: (\S+)", re.M)
KIND_LINE_RE = re.compile(r"^Kind: (?!<)(\S+)[ \t\r]*$", re.M)  # routing kind; whole line, so prose "Kind: of ..." is none
EFFORT_LINE_RE = re.compile(r"^Effort: (\S+)[ \t\r]*$", re.M)  # brief-side effort
NO_TASK = {"task": None, "phase": None, "task_kind": None}


def task_of(first):
    """First prompt -> {task, phase, task_kind}: task = its Task: line (phase = its Phase: line or None); no such line -> NO_TASK (untaskable).
    task_kind = the Kind: line (raw, no check against the kind list) when a task is found, else None. Key is task_kind, not kind: quota_pool.kind() is the session type (main/subagent/delegated).
    First match wins. Which sessions count as workers is the caller's rule (load_usage)."""
    text = first or ""
    kd = KIND_LINE_RE.search(text)
    kind = kd.group(1) if kd else None
    m = TASK_LINE_RE.search(text)
    if m:
        ph = PHASE_LINE_RE.search(text)
        return {"task": m.group(1), "phase": ph.group(1) if ph else None, "task_kind": kind}
    return dict(NO_TASK)


def worker_tags(first):
    """First prompt of a worker session -> task_of tags as load_usage reads them: T3 sender line stripped, lstrip, then task_of. The routing log's task is worker_tags(brief)["task"]."""
    return task_of(strip_sender(first).lstrip())


def _transcript(path, st):
    """Parsed entry of one transcript through the store: quota_parse.update decides reuse, extension or re-parse; st None = no cache (always from byte 0)."""
    s = os.stat(path)
    old = st.file(path) if st is not None else None
    base = (len(old["recs"]), old["off"], old["head"]) if old is not None else None  # state update() extends from
    prev = {k: dict(v) if isinstance(v, dict) else v for k, v in old.items() if k != "recs"} if old is not None else None
    ent, changed = quota_parse.update(path, old, s.st_size, s.st_mtime_ns)
    if changed and st is not None:
        if ent is old:  # extended in place
            st.extend_file(path, base, prev, ent)
        else:
            st.put_file(path, ent)
    return ent


def _jsonl_files_since(root, since=0):
    """-> sorted *.jsonl paths under root whose mtime >= since; uses scandir so Windows reuses FindFirstFile stat without extra syscalls."""
    out = []
    stack = [root]
    while stack:
        d = stack.pop()
        try:
            with os.scandir(d) as it:
                for e in it:
                    try:
                        if e.is_dir(follow_symlinks=False):
                            stack.append(e.path)
                        elif e.name.endswith(".jsonl"):
                            if e.stat(follow_symlinks=e.is_symlink()).st_mtime >= since:
                                out.append(e.path)
                    except OSError:
                        continue
        except OSError:
            continue
    out.sort()
    return out


def load_usage(since=0, roots=None, resolve=None, acct_log=SESSION_ACCT):
    """One pass over transcripts of every root -> (records, sessions).
    roots: [(machine, dir)] (default usage_roots(): local projects + each remote import). Remote files carry usage only (no prompts/titles).
    resolve: (session_id, t) -> acct (default account_map()[0]); a subagent file takes its parent session's id.
    records: list of (epoch_s, family, session_path, tokens tuple in TOKEN_TYPES order, $, acct).
    sessions: {path: {project, machine, child, parent, title, prompt, delegated, id, acct}}; project = remote:<host>/<hash> for imports;
    child = file under <session>/subagents/; delegated = T3 delegated child: its session-acct thread (acct_log), else an exact delegate_task brief (brief_core); acct = acct of its last record.
    task, phase, task_kind = task_of(first prompt) for worker sessions only (child or delegated); NO_TASK otherwise, so a manager prompt that pastes a Task: line stays untagged.
    Dedup by (message id, requestId) across all roots, since resumed transcripts repeat messages.
    Transcripts are parsed per file through the cache (_transcript); dedup, `since` and attribution run here in file order, so the result does not depend on the cache."""
    recs, sess, seen = [], {}, set()
    resolve = resolve or account_map()[0]
    threads, uses, results = session_threads(acct_log), {}, {}
    files = [(m, root, f) for m, root in (roots or usage_roots()) for f in _jsonl_files_since(root, since)]
    st = _store() if files else None
    for machine, root, f in files:
        try:
            ent = _transcript(f, st)
        except OSError:
            continue
        rel = os.path.relpath(f, root).split(os.sep)
        child = "subagents" in rel
        meta = {"project": rel[0] if machine == LOCAL else f"remote:{machine}/{rel[0]}", "machine": machine, "child": child, "parent": rel[1] if child else None,
                "title": ent["title"], "prompt": ent["prompt"], "first": ent["first"], "delegated": False, "id": os.path.splitext(rel[-1])[0], "acct": None}
        sid = meta["parent"] if child else meta["id"]
        uses.update(ent["uses"])
        results.update(ent["results"])
        for key, t, fam, tok, c in ent["recs"]:
            if key in seen:
                continue
            seen.add(key)
            if t >= since:
                meta["acct"] = resolve(sid, t)
                recs.append((t, fam, f, tok, c, meta["acct"]))
        sess[f] = meta
    briefs = {task: results[tid] for tid, task in uses.items() if results.get(tid, "").startswith(T3_DELEGATED_PREFIX)}
    for meta in sess.values():
        first = strip_sender(meta["first"]).lstrip()  # T3's sender line stands in front of the composed brief: classify the brief behind it (lstrip: the anchored matches need it at 0)
        if meta["machine"] == LOCAL and is_probe_project(meta["project"]):
            meta["child"], meta["delegated"], meta["scope"] = False, False, "probe"
        else:
            if not meta["child"]:  # subagent transcripts keep their own kind (quota_report.kind checks child first)
                if meta["machine"] == LOCAL and meta["id"] in threads:  # the session-acct row: a recorded fact
                    meta["delegated"] = threads[meta["id"]].startswith(T3_DELEGATED_PREFIX)
                else:  # history: an exact delegate_task brief (T3 composed the first prompt from it); no prompt-shape regex: an owner prompt that looks like a brief is misread (do not add it back)
                    meta["delegated"] = brief_core(first) in briefs
            meta["scope"] = "subagent" if meta["child"] else "delegated" if meta["delegated"] else "main"
        meta.update(worker_tags(meta["first"]) if meta["scope"] in WORKER_SCOPES else NO_TASK)
    return recs, sess


def spend_buckets(recs):
    """-> {acct: {(epoch_minute, family): $}}."""
    b = collections.defaultdict(lambda: collections.defaultdict(float))
    for t, fam, _, _, c, a in recs:
        b[a][(int(t // 60), fam)] += c
    return b


def token_buckets(recs, fam="opus"):
    """-> {acct: {(epoch_minute, token_type): MTok}} for one family."""
    b = collections.defaultdict(lambda: collections.defaultdict(float))
    for t, f, _, tok, _, a in recs:
        if f == fam:
            for k, v in zip(TOKEN_TYPES, tok):
                b[a][(int(t // 60), k)] += v / 1e6
    return b


def _rollout_parsed(path, st):
    """(spend records, session meta) of one rollout file through the store (st None = no cache): reused on equal (size, mtime_ns), else the file is re-parsed."""
    f = os.stat(path)
    ent = st.rollout(path) if st is not None else None
    if ent is None or ent[0] != f.st_size or ent[1] != f.st_mtime_ns:
        spend, _, meta = quota_parse_codex.parse_rollout(path)
        ent = (f.st_size, f.st_mtime_ns, spend, meta)
        if st is not None:
            st.put_rollout(path, ent)
    return ent[2], ent[3]


def _session(sid, first, title="", project="", child=False, parent=None, delegated=False, scope=None):
    """Session entry of a non-claude platform, load_usage's shape (what quota_report's kind, session label and task readers use)."""
    if scope is None:
        scope = "subagent" if child else "delegated" if delegated else "main"
    elif scope not in WORKER_SCOPES:
        child, delegated = False, False
    tags = task_of(first) if scope in WORKER_SCOPES else NO_TASK
    return {"project": project, "machine": LOCAL, "child": child, "parent": parent, "title": title, "prompt": first[:160], "first": first, "delegated": delegated, "scope": scope, "id": sid, "acct": None, **tags}


def codex_auth_mode():
    """auth_mode of the Codex sign-in (CODEX_HOME/auth.json), lower-case ('chatgpt', 'apikey', ...); None when unreadable. Only this field is read: the file holds tokens."""
    try:
        with open(os.path.join(CODEX_HOME, "auth.json"), encoding="utf-8") as f:
            v = json.load(f).get("auth_mode")
    except (OSError, ValueError, AttributeError):
        return None
    return v.lower() if isinstance(v, str) else None


def codex_usage(since=0, root=None, auth=None):
    """-> (records, sessions, {}) of the plain rollouts under root (CODEX_HOME: sessions/** and archived_sessions; PLATFORM_USAGE shape). records: every response, t >= since: [(t, model or NO_TURN, path, tokens, usd or None, acct)]; usd None = unpriced model; usd 0.0 = free (quota_parse_codex.is_free under the sign-in: auth, default codex_auth_mode()).
    Dedup by response_id across files in path order (first copy wins). sessions {path: _session}: scope is guardian (thread_source == GUARDIAN), probe (cwd path component under agent-pm-kit-tmp-*), subagent (session_meta names a spawned sub-agent), delegated (T3 sender line or DELEGATED_RE on the first prompt), or main. Guardian and probe sessions keep their usage rows in records with child=False and delegated=False so worker counts exclude them while totals stay intact."""
    auth = codex_auth_mode() if auth is None else auth
    recs, sess, seen, st = [], {}, set(), None
    for path in quota_parse_codex.rollout_paths(CODEX_HOME if root is None else root):
        try:
            if os.path.getmtime(path) < since:
                continue
        except OSError:
            continue
        if st is None:
            st = _store()
        spend, m = _rollout_parsed(path, st)
        for rid, t, model, tok, usd in spend:
            if rid is not None and rid in seen:
                continue
            seen.add(rid)
            if t >= since:
                usd = 0.0 if quota_parse_codex.is_free(model, t, auth) else usd
                recs.append((t, model or NO_TURN, path, tok, usd, CODEX_ACCT))
                if path not in sess:
                    review = m["thread_source"] == quota_parse_codex.GUARDIAN
                    if review:
                        scope = "guardian"
                    elif is_probe_cwd(m.get("cwd")):
                        scope = "probe"
                    elif m["child"]:
                        scope = "subagent"
                    elif m["sender"] or DELEGATED_RE.match(m["first"]):
                        # Codex only: a rollout has no delegate_task record, so the T3 sender line or the prompt shape is its one delegation signal; Claude history has no shape fallback
                        scope = "delegated"
                    else:
                        scope = "main"
                    sess[path] = _session(m["id"] or os.path.basename(path), "" if review else m["first"], m["thread_source"] if review else "", m["project"],
                                          child=(scope == "subagent"), parent=m["parent"], delegated=(scope == "delegated"), scope=scope)
    return recs, sess, {}


def codex_responses(since=0, root=None, auth=None):
    """-> codex_usage's records."""
    return codex_usage(since, root, auth)[0]


def quota_group(model):
    """Antigravity model id -> the quota group whose windows it draws on (T3_GROUPS), or NO_GROUP."""
    return next((g for g, words in T3_GROUPS for w in words if w in (model or "").lower()), NO_GROUP)


def t3_usage(platform, since=0, db=T3_DB, prices=None):
    """-> (records, sessions, left out) of one platform's T3 turns (quota_parse_t3), t >= since. records: one per complete turn, acct = its quota group; usd None unless prices has the model.
    prices: {model: $/MTok}; None = the shipped T3_PRICE (read at call time). The selftest injects its own table, so the checks never depend on the shipped one.
    sessions {thread_id: _session}: delegated = T3's delegated-task thread (a recorded fact). left out {usageStatus: turns}: turns whose tokens are not complete, never added."""
    prices = T3_PRICE if prices is None else prices
    turns, threads = quota_parse_t3.load_turns(db, platform)
    recs, sess, left = [], {}, {}
    for x in turns:
        if x["t"] < since:
            continue
        if x["tokens"] is None:
            left[x["status"]] = left.get(x["status"], 0) + 1
            continue
        model = x["model"] or NO_TURN
        price = prices.get(model)
        usd = sum(n * p for n, p in zip(x["tokens"], price)) / 1e6 if price else None
        recs.append((x["t"], model, x["thread"], x["tokens"], usd, quota_group(model)))
        th = threads[x["thread"]]
        sess[x["thread"]] = _session(x["thread"].rsplit("%3A", 1)[-1], th["first"], th["title"], "T3", delegated=x["thread"].startswith(T3_DELEGATED_PREFIX))
    return recs, sess, left


PLATFORM_USAGE = {"codex": codex_usage, "antigravity": functools.partial(t3_usage, "antigravity")}  # platform -> (since) -> (records, sessions, left out); claude: load_usage


def load_codex(since=0, root=None, unpriced=None, auth=None):
    """-> codex_responses with a $ (priced and free, load_usage's record shape). unpriced: optional dict, filled {model or NO_TURN: responses} with the responses left out."""
    recs = codex_responses(since, root, auth)
    if unpriced is not None:
        for r in recs:
            if r[4] is None:
                unpriced[r[1]] = unpriced.get(r[1], 0) + 1
    return [r for r in recs if r[4] is not None]


def fit_left_out(r, rule="exclude"):
    """Response r leaves its interval out of the $/% fits: unpriced; or free while rule is "exclude" (the measured free band excludes 0, quota_report.free_rule)."""
    return r[4] is None or (rule == "exclude" and r[1] in quota_parse_codex.CODEX_FREE)


def split_priced(ivs, recs, rule="exclude"):
    """Intervals (t0, t1, {key: $}, d used) -> (kept, left out): left out = one holding a response fit_left_out(rule) (its quota rise has no usable $).
    Same minute arithmetic as _intervals: response minutes floor(t0 / 60) .. floor(t1 / 60) - 1."""
    mins = sorted({int(r[0] // 60) for r in recs if fit_left_out(r, rule)})
    out = ([], [])
    for iv in ivs:
        i = bisect.bisect_left(mins, int(iv[0] // 60))
        out[i < len(mins) and mins[i] < int(iv[1] // 60)].append(iv)
    return out


def local_records(recs, sessions):
    """Usage attributed to transcripts under this machine's local root."""
    return (r for r in recs if sessions[r[2]]["machine"] == LOCAL)


def load_spend(since=0, platform=DEFAULT_PLATFORM, unpriced=None, local_only=False):
    """-> {acct: {(epoch_minute, family): $}}. Codex/Antigravity families are model names; unpriced fills for either; Claude ignores it."""
    if platform == "codex":
        return spend_buckets(load_codex(since, unpriced=unpriced))
    if platform in WINDOW_PLATFORMS:
        recs, _, _ = PLATFORM_USAGE[platform](since)
        if unpriced is not None:
            for r in recs:
                if r[4] is None:
                    unpriced[r[1]] = unpriced.get(r[1], 0) + 1
        return spend_buckets(r for r in recs if r[4] is not None)
    recs, sessions = load_usage(since)
    return spend_buckets(local_records(recs, sessions) if local_only else recs)


def families(spend):
    return sorted({k[1] for b in spend.values() for k in b})


def same_window(a, b):
    """Reset timestamps a, b name the same quota window (None = no active window)."""
    return a == b or (a is not None and b is not None and abs(a - b) <= RESET_JITTER_S)


# clock-aligned intervals: a boundary sample counts if within this of HH:00; sampler cadence 60 s -> 1.5 periods tolerates one late/jittered sample, never a missed one
ALIGN_TOL_S = 90


def _clock_hours(rows, by_min, quota, skipped):
    """[HH:00, HH+1:00) local hours (UTC-offset whole hours assumed; true for the zones in use) fully inside one span (same_span). rows: one account's series."""
    used = QUOTAS[quota][0]
    segs = []
    for r in rows:
        if r.get(used) is None:
            continue
        if segs and same_span(r, segs[-1][-1], quota):
            segs[-1].append(r)
        else:
            segs.append([r])
    out = []
    for k, seg in enumerate(segs):
        first, last = seg[0]["t"], seg[-1]["t"]
        ts = [r["t"] for r in seg]  # sorted (rows are)

        def near(b):
            """Sample nearest to b; ties -> the earliest, as min() over seg gives."""
            i = bisect.bisect_left(ts, b)
            j = i - 1 if i == len(ts) or (i > 0 and b - ts[i - 1] <= ts[i] - b) else i
            return seg[bisect.bisect_left(ts, ts[j])]
        h = int(first) // 3600 * 3600
        while h < last:
            a, b = near(h), near(h + 3600)
            if abs(a["t"] - h) <= ALIGN_TOL_S and abs(b["t"] - h - 3600) <= ALIGN_TOL_S:
                x = collections.defaultdict(float)
                for m in range(h // 60, (h + 3600) // 60):
                    for f, v in by_min.get(m, {}).items():
                        x[f] += v
                out.append((h, h + 3600, dict(x), b[used] - a[used]))
            elif skipped is not None:
                why = ("partial clock hour: window starts mid-hour (reset)" if h < first - ALIGN_TOL_S else
                       ("open: current clock hour" if k == len(segs) - 1 else "partial clock hour: cut by quota reset") if h + 3600 > last + ALIGN_TOL_S else
                       f"sample gap > {ALIGN_TOL_S} s at an hour boundary")
                skipped.append((max(h, first), min(h + 3600, last), why))
            h += 3600
    return out


def intervals_by_acct(rows, spend, quota="5h", window=1800, skipped=None, clock=False):
    """-> {acct: list of (t0, t1, {key: value}, delta_used)}: each account's samples are one series (the log interleaves accounts), paired with that account's spend.
    spend: {acct: {(epoch_minute, key): value}} (spend_buckets or token_buckets).
    skipped: optional list; receives (t0, t1, reason, acct) for stretches shorter than window: cut by a reset or refill, or still open at the last sample.
    clock: True -> window ignored; intervals are clock hours [HH:00, HH+1:00) clipped to one span (_clock_hours); partial hours go to skipped. Fits keep the default (sample-anchored) so their numbers do not move."""
    series = collections.defaultdict(list)
    for r in rows:
        series[r.get("acct")].append(r)
    out = {}
    for a, rs in series.items():
        sk = [] if skipped is not None else None
        out[a] = _intervals(rs, spend.get(a, {}), quota, window, sk, clock)
        if sk:
            skipped += [(*s, a) for s in sk]
    return out


def intervals(rows, spend, quota="5h", window=1800, skipped=None, clock=False, acct=None):
    """intervals_by_acct of one account (acct) or of all in rows, concatenated in time order (pooled fit: one weight set, so rows must hold one plan only: by_plan)."""
    by = intervals_by_acct(rows, spend, quota, window, skipped, clock)
    return sorted((iv for a, ivs in by.items() if acct is None or a == acct for iv in ivs), key=lambda iv: iv[0])


def _intervals(rows, spend, quota, window, skipped, clock):
    """One account's series -> intervals (see intervals_by_acct)."""
    used, reset = QUOTAS[quota]
    by_min = collections.defaultdict(dict)
    for (m, f), v in spend.items():
        by_min[m][f] = v
    if clock:
        return _clock_hours(rows, by_min, quota, skipped)
    out, start, prev = [], None, None
    for r in rows:
        if r.get(used) is None:
            continue
        if start is None or not same_window(r.get(reset), start.get(reset)) or not same_span(r, prev, quota):
            if skipped is not None and start is not None and prev is not start:
                skipped.append((start["t"], prev["t"], "cut by quota reset (< window)"))
            start = prev = r
            continue
        prev = r
        if r["t"] - start["t"] >= window:
            m0, m1 = start["t"] // 60, r["t"] // 60
            x = collections.defaultdict(float)
            for m in range(int(m0), int(m1)):
                for f, v in by_min.get(m, {}).items():
                    x[f] += v
            out.append((start["t"], r["t"], dict(x), r[used] - start[used]))
            start = r
    if skipped is not None and start is not None and prev is not start:
        skipped.append((start["t"], prev["t"], "open: last sample < window after start"))
    return out


# fit, fit_by_hour, boot_band, ratio_band: numerics in quota_numeric.py; their memo key is that file's sha256 and nothing else (not this module, not quota_report)
fit = memo(quota_numeric.fit, code=(quota_numeric.__file__,))
fit_by_hour = memo(quota_numeric.fit_by_hour, code=(quota_numeric.__file__,))
boot_band = memo(quota_numeric.boot_band, code=(quota_numeric.__file__,))
ratio_band = memo(quota_numeric.ratio_band, code=(quota_numeric.__file__,))


def parse_since(s):
    """Epoch seconds, or ISO date/datetime in local time."""
    if s in (None, ""):
        return 0.0
    try:
        return float(s)
    except ValueError:
        return datetime.fromisoformat(s).timestamp()
