"""Quota report data model: owner / pool / run, each pool computed once; no HTML, no page strings (quota_report renders).

Owner = one quota holder (a Claude account, the Codex account, an Antigravity quota group). Pool = the owners of one (platform, plan): plan_key; a platform with no plan source is one pool, a Claude account of unknown plan its own pool.
Run = every pool of one report: load_run reads each source once (Claude transcripts once at the earliest plan start, not per plan page; each other platform once, not per plan page).
Reads: as quota_lib (usage log, transcripts, rollouts, T3 database, accounts.json, cache).
Writes: the quota_lib cache (<state>/cache/quota-report/cache.bin) through load_usage and fit.
Default: mutating (library; no CLI; load_usage and fit write the cache)
"""
import bisect, collections, os, statistics, sys
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config
import quota_lib as q
import quota_parse_codex
from quota_series import MIN_DOLLARS

MIN_ACCT_INTERVALS = _config.get("delegation-orchestrator", "fit.min_intervals")  # per-account fit shown only with >= this many intervals; derivation in the key's doc
MIN_RATE_SPAN_S = 600  # below 10 min of samples in the current window (just reset) one rounding step dominates the rate: no forecast
# forecast rate windows (--rate5 / --rate7). 5h: used5 moves ~5-20 %/h under load, so 1 h gathers enough integer steps that +-1 % rounding is <= ~20 % of the rate, and still follows a change of pace.
# 7d: used7 moves ~0-2 %/h, so 24 h gathers ~10-30 steps and spans one daily load cycle (a shorter window swings with time of day).
RATE_S = {"5h": 3600, "7d": 86400}
WINDOW_RATIO_MIN_D5 = 20.0  # minimum 5h rise (%) for a 5h window to enter k75: below 20 %, +-1 % integer rounding on d7 dominates the per-window ratio
METER_ERR = 0.5  # +-0.5 % half-step bound of a bare integer meter reading; fallback in pace_projection when fc5 carries no live err
# step-crossing base offset subtracted from shown integer meter n (n = 0 -> 0):
# claude 0.5 measured round (F3: first step 0.53-0.68 of later steps, intercept offset 0.23-0.40; floor 1.0 and ceil 0 outside p25..p75);
# codex 0.5 chosen (rounding rule unmeasured: midpoint of round/floor caps miss at 0.5 either way, and m0 0.53 sides with round).
METER_BASE = {"claude": 0.5, "codex": 0.5}
# live mid-step error bound (+-pp): F3 p10..p90 mid-step band rounded up (+-0.25 pp claude, +-0.45 pp codex); Antigravity reports continuous fractions (err 0).
EST_ERR = {"claude": 0.25, "codex": 0.45}
XCHK_TOL = 1.0  # % of seven_day: scoped_w is an integer of the same share and fable7 has 0.5 steps, so |diff| <= 1 allows either rounding
FREE_COL = "(free MTok)"  # fit column of the free MTok (free_check); never a model name
UNPRICED = "(unpriced)"  # fit column of the unpriced MTok (unpriced_check); never a model name
WEIGHT_DP = 3  # %/$ weights and bands are judged and shown at 3 decimals; quota_report_check re-derives the estimates from the same digits
EST_BAND_MAX = 2.0  # a judgement, not measured: a weight whose 90th percentile is more than 2x its 10th (hi > EST_BAND_MAX x lo) is not used; a fallback or derived weight takes its place, else a dash
COND_MAX = 30.0  # condition number of the column-normalised design above which a fit's columns are not separately identified (unpriced column, token-type fit)
KINDS = q.SESSION_SCOPES


def plan_key(platform, pol, owner):
    """Pool key of one owner -> (platform, plan): Claude = q.plan_key (an unknown plan keys on the account, never pooled); a platform without a plan source = one pool."""
    return platform, (q.plan_key(pol, owner) if platform == q.DEFAULT_PLATFORM else platform)


def accounts(rows):
    """Account keys in order of first appearance -> categorical slot (s1, s2, ...), fixed by appearance, never by rank."""
    return list(dict.fromkeys(r.get("acct") for r in rows))


def kind(m):
    return m.get("scope") or ("subagent" if m.get("child") else "delegated" if m.get("delegated") else "main")


def midnight_of(now_t):
    n = datetime.fromtimestamp(now_t)
    return datetime(n.year, n.month, n.day).timestamp()


def plan_since(a, rows_plan):
    """Start of one plan's pool: --since, else its first sample with used5."""
    return q.parse_since(a.since) if a.since else next((r["t"] for r in rows_plan if r.get("used5") is not None), rows_plan[0]["t"])


# --- forecasts ---
def forecast(rows, acct, quota, rate_s):
    """Run-out forecast of one account's quota from its recent burn rate. Base = this window's latest sample at or before last - rate_s, else the window's first sample (window = q.same_window run of the reset field).
    rate = (used_last - used_base) / (t_last - t_base); run-out = t_last + (100 - used) / rate. Integer % readings: the rate carries +-1 % / elapsed of rounding.
    -> dict: acct, quota, used, t (last sample), reset, t0 + u0 (base), rate (%/h or None), status, out (run-out t or None), at_reset (% projected at reset, capped 100, or None).
    status: full (used >= 100) | short (elapsed < MIN_RATE_SPAN_S, e.g. just reset) | idle (rate <= 0) | out (runs out before reset) | lasts (reset comes first)."""
    used, reset = q.QUOTAS[quota]
    err_k = "err5" if quota == "5h" else "err7"
    own = [r for r in rows if r.get("acct") == acct and r.get(used) is not None]
    if not own:
        return None
    last = own[-1]
    win = []
    for r in reversed(own):
        if not q.same_window(r.get(reset), last.get(reset)):
            break
        win.append(r)
    win.reverse()
    base = next((r for r in reversed(win) if r["t"] <= last["t"] - rate_s), win[0])
    dt, u = last["t"] - base["t"], last[used]
    f = {"acct": acct, "quota": quota, "used": u, "t": last["t"], "reset": last.get(reset), "t0": base["t"], "u0": base[used],
         "err": last.get(err_k), "err0": base.get(err_k), "rate": None, "out": None, "at_reset": None}
    if u >= 100:
        return {**f, "status": "full"}
    if dt < MIN_RATE_SPAN_S:
        return {**f, "status": "short"}
    rate = (u - base[used]) / dt  # % per second
    f["rate"] = rate * 3600
    if rate <= 0:
        return {**f, "status": "idle", "at_reset": u}
    f["out"] = last["t"] + (100 - u) / rate
    if f["reset"] is not None and f["out"] >= f["reset"]:
        return {**f, "status": "lasts", "at_reset": min(100.0, u + rate * (f["reset"] - last["t"]))}
    return {**f, "status": "out"}


def forecasts(rows, accts, rates):
    """forecast() of every account or group x quota that has a reading; read_t = the reading's own time (codex rows repeat the newest reading at the sampler's clock)."""
    read = {(r.get("acct"), qq): r.get("read_t", r["t"]) for r in rows for qq, (u, _) in q.QUOTAS.items() if r.get(u) is not None}
    return [{**f, "read_t": read[ac, qq]} for ac in accts for qq in q.QUOTAS for f in [forecast(rows, ac, qq, rates[qq])] if f]


# --- pace projection (7d/5h window ratio + 5h-clamped 7d projection) ---
def _window_deltas(rows):
    """Meter rows -> {acct: [(d5, d7), ...]} over 5h windows (same reset5 and same reset7) with both meters present, d5 >= WINDOW_RATIO_MIN_D5 and d7 >= 0."""
    by_acct = collections.defaultdict(list)
    for r in rows:
        if r.get("used5") is not None and r.get("used7") is not None and r.get("reset5") is not None:
            by_acct[r.get("acct")].append(r)
    out = {}
    for ac, rs in by_acct.items():
        rs.sort(key=lambda r: r["t"])
        segs = []
        for r in rs:
            if segs and q.same_window(r.get("reset5"), segs[-1][-1].get("reset5")) and q.same_window(r.get("reset"), segs[-1][-1].get("reset")):
                segs[-1].append(r)
            else:
                segs.append([r])
        deltas = []
        for seg in segs:
            d5 = float(seg[-1]["used5"]) - float(seg[0]["used5"])
            d7 = float(seg[-1]["used7"]) - float(seg[0]["used7"])
            if d5 >= WINDOW_RATIO_MIN_D5 and d7 >= 0.0:
                deltas.append((d5, d7))
        if deltas:
            out[ac] = deltas
    return out


def _ratio_stats(deltas):
    """[(d5, d7), ...] -> {value: sum d7 / sum d5, lo: p10, hi: p90, n}; None when empty."""
    if not deltas:
        return None
    sum5 = sum(d5 for d5, _ in deltas)
    sum7 = sum(d7 for _, d7 in deltas)
    ks = [d7 / d5 for d5, d7 in deltas]
    if len(ks) >= 2:
        qs = statistics.quantiles(ks, n=10, method="inclusive")
        lo, hi = qs[0], qs[-1]
    else:
        lo = hi = ks[0]
    return {"value": sum7 / sum5, "lo": lo, "hi": hi, "n": len(deltas)}


def window_ratio(rows, pooled=False):
    """5h-window 7d/5h ratio k75 from meter rows: pooled sum d7 / sum d5 over 5h windows with d5 >= WINDOW_RATIO_MIN_D5, lo/hi = p10/p90 of per-window k.
    pooled=False -> {acct: {value, lo, hi, n}}; pooled=True -> one {value, lo, hi, n} across all accounts in rows (or None when empty)."""
    by = _window_deltas(rows)
    if pooled:
        return _ratio_stats([d for ds in by.values() for d in ds])
    return {ac: st for ac, ds in by.items() if (st := _ratio_stats(ds)) is not None}


def _project_7d(k, u5, t5, T, n5, rate):
    """7d % added by reset at rate (%/h), each 5h window capped at 100 %."""
    r = max(0.0, float(rate))
    cur = min(max(0.0, 100.0 - u5), r * min(t5, T)) if t5 > 0 else 0.0
    h5 = q.WINDOW_S["5h"] / 3600.0
    return k * (cur + n5 * min(100.0, h5 * r))


def _full_at7(used7, u5, t5, T, k, r, now):
    """First 7d-full time before reset, with 5h caps and reset gaps."""
    h5 = q.WINDOW_S["5h"] / 3600.0
    r = max(0.0, float(r))
    need = (100.0 - float(used7)) / float(k)
    horizon = float(now) + float(T) * 3600.0
    if need <= 0.0:
        return float(now) if now < horizon else None
    if r <= 0.0:
        return None

    if t5 > 0.0:
        active_h = min(float(t5), float(T))
        delivered = min(max(0.0, 100.0 - float(u5)), r * active_h)
        if need <= delivered:
            full_at = float(now) + need / r * 3600.0
            return full_at if full_at < horizon else None
        need -= delivered
        start = float(now) + active_h * 3600.0
        if active_h < t5 or start >= horizon:
            return None
    else:
        start = float(now)

    while start < horizon:
        active_h = min(h5, (horizon - start) / 3600.0)
        delivered = min(100.0, r * active_h)
        if need <= delivered:
            full_at = start + need / r * 3600.0
            return full_at if full_at < horizon else None
        need -= delivered
        start += h5 * 3600.0
    return None


def k_value(k):
    """k = {value, n, ...} (window_ratio, fits k75) -> its value when measured (n > 0, value > 0), else None: the k pace_projection and quota_lib.reset_plan use."""
    v = k.get("value") if isinstance(k, dict) and k.get("n", 0) > 0 else None
    return v if v is not None and v > 0 else None


def pace_projection(acct, fc5, k, now, r7_24h=None):
    """Pure two-window 7d pace projection for one account at `now`, with 5h quota caps.
    Inputs: acct dict (used7, reset7, reset_at?, used5?, reset5?, policy?, stale?), fc5 = forecast(..., '5h', RATE_S['5h']) or None, k = {value, lo, hi, n} or None.
    r7_24h = the existing 24h forecast rate (%7d/h), converted to 5h-equivalent by dividing by k.
    -> dict: k, k_n, r5, r5_hi, target7, cap7 (D), clamp7, pace_added7 (P), at_reset7 (capped total), full_at7, now7, surplus, bind5."""
    k_val = k_value(k)
    k_ok = k_val is not None
    k_n = int(k.get("n", 0)) if isinstance(k, dict) else 0
    k_hi = float(k["hi"]) if k_ok and k.get("hi") is not None else (float(k_val) if k_ok else None)

    out = {"k": float(k_val) if k_ok else None, "k_n": k_n, "r5": None, "r5_hi": None,
           "target7": None, "cap7": None, "clamp7": None, "pace_added7": None, "at_reset7": None, "full_at7": None,
           "now7": None, "surplus": False, "bind5": False}
    u7_raw = acct.get("used7")
    if u7_raw is None:
        return out

    # 7d window: honour early reset_at, matching route_pick.eval_cell_on_account
    r7 = acct.get("reset7")
    eff_reset = acct.get("reset_at") if acct.get("reset_at") and acct["reset_at"] > now else r7
    if eff_reset is None or eff_reset <= now:
        u7, T = 0.0, q.WINDOW_S["7d"] / 3600.0
    else:
        u7 = float(u7_raw)
        T = max(float(eff_reset - now), 1.0) / 3600.0
    left7 = max(0.0, 100.0 - u7)
    out["target7"] = left7 / T

    # 5h window: active window contributes remaining (100 - u5) and t5 hours; inactive -> 0, 0
    r5_reset, u5_raw = acct.get("reset5"), acct.get("used5")
    if r5_reset is not None and r5_reset > now and u5_raw is not None:
        u5 = float(u5_raw)
        t5 = float(r5_reset - now) / 3600.0
    else:
        u5, t5 = 0.0, 0.0
    h5 = q.WINDOW_S["5h"] / 3600.0
    n5 = max(0.0, T - t5) / h5

    r5 = fc5.get("rate") if isinstance(fc5, dict) else None
    if r5 is not None:
        r5 = float(r5)
        out["r5"] = r5
        dt_s = (fc5["t"] - fc5["t0"]) if fc5.get("t") is not None and fc5.get("t0") is not None else 0.0
        err_last = METER_ERR if fc5.get("err") is None else float(fc5["err"])
        err_base = METER_ERR if fc5.get("err0") is None else float(fc5["err0"])
        out["r5_hi"] = r5 + (err_last + err_base) / (dt_s / 3600.0) if dt_s > 0 else r5
    out["bind5"] = bool(t5 > 0 and (u5 >= 100.0 or (r5 is not None and r5 * t5 >= 100.0 - u5)))

    if not k_ok:
        return out
    cur_cap = max(0.0, 100.0 - u5) if t5 > 0 else 0.0
    D = float(k_val) * (cur_cap + 100.0 * n5)
    cap_left = min(left7, D)
    out["cap7"] = D
    out["clamp7"] = cap_left / T

    r24_equiv = float(r7_24h) / float(k_val) if r7_24h is not None else None
    rates = [float(v) for v in (r5, r24_equiv) if v is not None]
    if not rates:
        return out
    r = max(0.0, max(rates))
    P = _project_7d(float(k_val), u5, t5, T, n5, r)
    out["pace_added7"] = P
    out["at_reset7"] = min(100.0, u7 + P)
    out["full_at7"] = _full_at7(u7, u5, t5, T, k_val, r, now)
    out["now7"] = P / T
    pol = acct.get("policy", "pace")
    if pol == "pace" and not acct.get("stale") and u7 < 100.0 and u5 < 100.0:
        rates_hi = [out["r5_hi"]] if out["r5_hi"] is not None else []
        if r7_24h is not None:
            rates_hi.append(float(r7_24h) / float(k_val))
        out["surplus"] = bool(rates_hi) and all(_project_7d(k_hi, u5, t5, T, n5, rate) < cap_left for rate in rates_hi)
    return out


# --- live fractional meter estimate (req:331) ---
def _w5_val(w5, fam):
    """Extract float w5 for fam from {family: float} or {family: {'w5': float}}; None when absent."""
    v = w5.get(fam)
    if isinstance(v, dict):
        v = v.get("w5")
    return None if v is None else float(v)


def _crossing_t(own, used_k, reset_k, quota):
    """Step-crossing timestamp tc for own[-1] within its current window, or None when no lower reading exists."""
    last = own[-1]
    n = float(last[used_k])
    reset = last.get(reset_k)
    first_eq = last
    for i in range(len(own) - 1, -1, -1):
        r = own[i]
        if not q.same_window(r.get(reset_k), reset):
            break
        v = float(r[used_k])
        if v < n:
            return 0.5 * (r["t"] + first_eq["t"])
        if v == n:
            first_eq = r
    if n == 0.0 and reset is not None:
        return reset - q.WINDOW_S[quota]
    return None


def _live_used_own(own, spend, w5, k, err, t, quota, plat, since, _spend_ts, tc_cache=None):
    used_k, reset_k = q.QUOTAS[quota]
    last = own[-1]
    n = float(last[used_k])
    if plat in q.WINDOW_PLATFORMS or err == 0:
        return n, 0.0
    if n >= 100.0:
        if tc_cache is not None:
            tc_cache[0] = None
        return 100.0, METER_ERR
    if spend is None or not w5:
        return n, METER_ERR
    if quota == "7d":
        if k is None or k <= 0:
            return n, METER_ERR
        mult = float(k)
    else:
        mult = 1.0 if k is None else float(k)

    reset = last.get(reset_k)
    cache_hit = tc_cache is not None and tc_cache[0] == n and tc_cache[1] == reset
    if cache_hit:
        tc = tc_cache[2]
    else:
        tc = _crossing_t(own, used_k, reset_k, quota)
        if tc_cache is not None:
            tc_cache[:] = [n, reset, tc, None, 0.0, False]

    if tc is None or (since is not None and tc < since):
        return n, METER_ERR

    base = 0.0 if n == 0.0 else n - METER_BASE.get(plat, METER_ERR)
    acct = last.get("acct")
    if _spend_ts is not None:
        hi = bisect.bisect_right(_spend_ts, t)
        if cache_hit and tc_cache[3] is not None and hi >= tc_cache[3]:
            if tc_cache[5]:
                return n, METER_ERR
            lo, inc5 = tc_cache[3], tc_cache[4]
        else:
            lo, inc5 = bisect.bisect_right(_spend_ts, tc), 0.0
        recs = spend[lo:hi]
    else:
        inc5 = 0.0
        recs = (r for r in spend if tc < r[0] <= t)
    for rec in recs:
        if acct is not None and rec[5] != acct:
            continue
        usd = rec[4]
        if usd is None:
            if tc_cache is not None and _spend_ts is not None:
                tc_cache[3], tc_cache[5] = hi, True
            return n, METER_ERR
        if usd == 0.0:
            continue
        w = _w5_val(w5, rec[1])
        if w is None:
            if tc_cache is not None and _spend_ts is not None:
                tc_cache[3], tc_cache[5] = hi, True
            return n, METER_ERR
        inc5 += w * float(usd)
    if tc_cache is not None and _spend_ts is not None:
        tc_cache[3], tc_cache[4] = hi, inc5

    est = min(base + mult * inc5, n + 0.5)
    return est, float(err)


def live_used(win, spend, w5, k, err, t, *, quota="5h", plat=q.DEFAULT_PLATFORM, since=None, _spend_ts=None):
    """Live fractional meter estimate (est, err) at time t from meter window rows + spend records.
    win: meter rows (load_meters shape) of one account; spend: [(t, family, path, tok, usd, acct)] or None (no spend loaded);
    w5: {family: w5} (or {family: {'w5': float}}); k: 7d/5h ratio (used for 7d; ignored/1.0 for 5h); err: EST_ERR[plat] or 0 for Antigravity.
    -> (est, err), or (None, None) when win has no reading <= t for quota."""
    used_k, _ = q.QUOTAS[quota]
    own = [r for r in win if r["t"] <= t and r.get(used_k) is not None]
    if not own:
        return None, None
    return _live_used_own(own, spend, w5, k, err, t, quota, plat, since, _spend_ts)


def live_rows(rows, spend, w5_of, k_of, plat, now, since=None):
    """Map live_used over every reading of every account in rows plus one row at `now`.
    Returns load_meters-shaped rows with used5/used7 replaced by live estimates, meter5/meter7 preserving raw readings, and err5/err7."""
    by_ac = collections.defaultdict(list)
    for r in rows:
        by_ac[r.get("acct")].append(r)
    is_win = plat in q.WINDOW_PLATFORMS
    est_err = 0.0 if is_win else EST_ERR.get(plat, METER_ERR)
    spend_by_ac = None
    if not is_win and spend is not None:
        spend_by_ac = collections.defaultdict(list)
        for rec in spend:
            spend_by_ac[rec[5]].append(rec)
        for recs in spend_by_ac.values():
            recs.sort(key=lambda x: x[0])

    out = []
    for ac, ac_rows in by_ac.items():
        ac_rows.sort(key=lambda r: r["t"])
        w5 = w5_of(ac) if w5_of else None
        k = k_of(ac) if k_of else None
        ac_spend = None if spend_by_ac is None else spend_by_ac.get(ac, [])
        ac_ts = None if ac_spend is None else [rec[0] for rec in ac_spend]

        own5, own7 = [], []
        cache5, cache7 = [None, None, None, None, 0.0, False], [None, None, None, None, 0.0, False]
        for r in ac_rows:
            nr = dict(r)
            if r.get("used5") is not None:
                own5.append(r)
                e5_val, e5_err = _live_used_own(own5, ac_spend, w5, 1.0, est_err, r["t"], "5h", plat, since, ac_ts, cache5)
                nr["meter5"], nr["used5"], nr["err5"] = float(r["used5"]), e5_val, e5_err
            if r.get("used7") is not None:
                own7.append(r)
                e7_val, e7_err = _live_used_own(own7, ac_spend, w5, k, est_err, r["t"], "7d", plat, since, ac_ts, cache7)
                nr["meter7"], nr["used7"], nr["err7"] = float(r["used7"]), e7_val, e7_err
            out.append(nr)

        all_le_now = bool(ac_rows) and ac_rows[-1]["t"] <= now
        le_now = ac_rows if all_le_now else [r for r in ac_rows if r["t"] <= now]
        if le_now and le_now[-1]["t"] < now:
            last = le_now[-1]
            own5_now = own5 if all_le_now else [r for r in own5 if r["t"] <= now]
            own7_now = own7 if all_le_now else [r for r in own7 if r["t"] <= now]
            nr = {"t": now, "read_t": last["t"], "platform": plat, "acct": ac,
                  "used5": None, "reset5": None, "used7": None, "reset": None}
            if own5_now:
                last5 = own5_now[-1]
                e5_val, e5_err = _live_used_own(own5_now, ac_spend, w5, 1.0, est_err, now, "5h", plat, since, ac_ts, cache5 if all_le_now else None)
                nr.update(used5=e5_val, reset5=last5.get("reset5"), meter5=float(last5["used5"]), err5=e5_err)
            if own7_now:
                last7 = own7_now[-1]
                e7_val, e7_err = _live_used_own(own7_now, ac_spend, w5, k, est_err, now, "7d", plat, since, ac_ts, cache7 if all_le_now else None)
                nr.update(used7=e7_val, reset=last7.get("reset"), meter7=float(last7["used7"]), err7=e7_err)
                if last7.get("scoped") is not None:
                    nr["scoped"] = last7["scoped"]
            out.append(nr)

    out.sort(key=lambda r: r["t"])
    return out


# --- record groupings ---
def priced_recs(recs):
    """Responses that enter the $ columns: priced, and not free (a free response is $0 by its sign-in, not a price)."""
    return [r for r in recs if r[4] is not None and r[1] not in quota_parse_codex.CODEX_FREE]


def model_spend(recs, now_t):
    """recs [(t, model, path, tokens, usd or None, acct)] -> one dict per model, priced ones by $ desc, then unpriced by tokens: n responses, tok (TOKEN_TYPES sums), usd (None = unpriced), d1 / d7 = $ of the last 24 h / 7 d."""
    by = {}
    for ts, model, _, tok, usd, _ in recs:
        m = by.setdefault(model, {"model": model, "n": 0, "tok": [0] * len(q.TOKEN_TYPES), "usd": None, "d1": 0.0, "d7": 0.0})
        m["n"] += 1
        m["tok"] = [x + y for x, y in zip(m["tok"], tok)]
        if usd is not None:
            m["usd"] = (m["usd"] or 0.0) + usd
            for k, s in (("d1", 86400), ("d7", 7 * 86400)):
                m[k] += usd if ts >= now_t - s else 0.0
    return sorted(by.values(), key=lambda m: (m["usd"] is None, -(m["usd"] or 0.0), -sum(m["tok"])))


def spend_groups(recs, key):
    """Records -> {key(record): {n, usd (priced $), tok (all tokens), utok (tokens of unpriced records)}}; records whose key is None are left out."""
    out = {}
    for r in recs:
        k = key(r)
        if k is not None:
            g = out.setdefault(k, {"n": 0, "usd": 0.0, "tok": 0, "utok": 0, "nf": 0})
            s = sum(r[3])
            g["n"] += 1
            g["tok"] += s
            g["usd"] += r[4] or 0.0
            g["utok"] += s if r[4] is None else 0
            g["nf"] += r[1] in quota_parse_codex.CODEX_FREE and r[4] is not None
    return out


def term_kind(r):
    """Estimate term kind of one record: unpriced (no $) | free (quota_parse_codex.CODEX_FREE: $0 by its sign-in, weighed per MTok) | priced. A price entry is per model, so the kind is too."""
    return "unpriced" if r[4] is None else "free" if r[1] in quota_parse_codex.CODEX_FREE else "priced"


def term_amount(r):
    """What a term's weight multiplies: $ of a priced record, MTok of a free or unpriced one."""
    return r[4] if term_kind(r) == "priced" else sum(r[3]) / 1e6


def terms_of(recs):
    """Records -> [(owner, model, amount)], amounts summed per (owner, model) in first-appearance order."""
    d = collections.defaultdict(float)
    for r in recs:
        d[r[5], r[1]] += term_amount(r)
    return [(ac, m, v) for (ac, m), v in d.items()]


def spend_terms(recs, sess, midnight):
    """Estimate inputs, one pass: amount (term_amount) by (owner, model) per session, per clock hour, per kind, in total and today; $ per model today. quota_report_check re-derives every estimate from the data-spend built on these."""
    sess_af = collections.defaultdict(lambda: collections.defaultdict(float))
    hour_af = collections.defaultdict(lambda: collections.defaultdict(float))
    tot_af = collections.defaultdict(float)
    today_af = collections.defaultdict(float)
    today = collections.defaultdict(float)
    for r in recs:
        ts, fam, sid, _, _, ac = r
        c = term_amount(r)
        sess_af[sid][(ac, fam)] += c
        hour_af[int(ts // 3600) * 3600][(ac, fam)] += c
        tot_af[(ac, fam)] += c
        if ts >= midnight:
            today_af[(ac, fam)] += c
            today[fam] += r[4] or 0.0
    kind_af = collections.defaultdict(lambda: collections.defaultdict(float))
    for sid, d in sess_af.items():
        for key, c in d.items():
            kind_af[kind(sess[sid])][key] += c
    return {"sess_af": sess_af, "hour_af": hour_af, "tot_af": tot_af, "today_af": today_af, "today": today, "kind_af": kind_af}


def session_totals(recs, sess):
    """-> (by_s {session: [$, tokens]}, split {kind: [$, tokens]}, mach {machine: [$, records, newest t]})."""
    by_s = collections.defaultdict(lambda: [0.0, 0])
    mach = collections.defaultdict(lambda: [0.0, 0, 0.0])
    for ts, _, f, tok, usd, _ in recs:
        c = usd or 0.0
        by_s[f][0] += c
        by_s[f][1] += sum(tok)
        mm = mach[sess[f]["machine"]]
        mm[0] += c
        mm[1] += 1
        mm[2] = max(mm[2], ts)
    split = {k: [0.0, 0] for k in KINDS}
    for f, (c, tk) in by_s.items():
        k = kind(sess[f])
        split[k][0] += c
        split[k][1] += tk
    return by_s, split, mach


# --- fits, flags and hourly series: one path for every platform ---
def fable_fits(by7, rows, accounts=None):
    """by7 = intervals_by_acct of used7 (sample-anchored). Keeps the intervals whose two end samples both carry fable7 (read at the same t0/t1 samples, so both fits share one interval set)
    -> (direct, remainder), each sorted by t0. direct: (t0, t1, {fable: $}, d fable7). remainder: (t0, t1, non-Fable $, d used7 - d fable7). A platform without fable7 readings -> both empty."""
    at = {(r.get("acct"), r["t"]): r for r in rows}
    direct, rem = [], []
    for ac, ivs in by7.items():
        for t0, t1, x, du7 in ivs:
            a, b = at.get((ac, t0)), at.get((ac, t1))
            if a is None or b is None or a.get("fable7") is None or b.get("fable7") is None:
                continue
            dF = b["fable7"] - a["fable7"]
            direct.append(((t0, t1, {q.FABLE: x[q.FABLE]} if q.FABLE in x else {}, dF), ac))
            rem.append((t0, t1, {f: v for f, v in x.items() if f != q.FABLE}, du7 - dF))
    direct.sort(key=lambda pair: pair[0][0])
    if accounts is not None:
        accounts.extend(ac for _, ac in direct)
    return [iv for iv, _ in direct], sorted(rem, key=lambda iv: iv[0])


def xcheck(rows):
    """scoped_w (the API's own integer share, positional) vs fable7, on rows where the pairing is unambiguous (one scoped model, one scoped_w entry) -> (rows, rows with |diff| > XCHK_TOL)."""
    pairs = [r for r in rows if r.get("fable7") is not None and len(r.get("scoped") or {}) == 1 and len(r.get("scoped_w") or []) == 1 and r["scoped_w"][0] is not None]
    return len(pairs), sum(abs(r["fable7"] - r["scoped_w"][0]) > XCHK_TOL for r in pairs)


def samples(ivs, models):
    """{model: intervals holding its spend} -- the count the fit tables print beside each weight."""
    return {m: sum(iv[2].get(m, 0) > 0 for iv in ivs) for m in models}


def fit_spend_of(recs, sess):
    """$ buckets the fits read: priced records (no unpriced, no free one) of this machine's own transcripts (another machine's spend is the "other" flag's business)."""
    return q.spend_buckets(q.local_records(priced_recs(recs), sess))


def pool_fits(rows, recs, sess, accts, windows, rules):
    """%/$ fits of one pool, every platform. Intervals per owner (each paired with its own spend); an interval holding a response q.fit_left_out(rule of its window) leaves (q.split_priced: unpriced, or free under "exclude"),
    so a weight never sets that rise against priced $. Pooled = every owner's kept intervals, one weight per model (robust, flags; least squares beside it, comparison); ac5 / ac7 name each pooled interval's owner.
    Fable 7 d: direct + remainder fit on the same joined intervals. Per owner: from MIN_ACCT_INTERVALS intervals, only with several owners (pooled = one weight set per pool; the per-owner rows test that).
    n_all / n_kept {window: intervals before / after the split}; samples {window: {model: kept intervals holding its spend}} (models = the priced ones)."""
    fit_spend = fit_spend_of(recs, sess)
    models = sorted({r[1] for r in priced_recs(recs)})
    f = {"fit_spend": fit_spend, "n_all": {}, "n_kept": {}, "samples": {}}
    by = {}
    for qq in ("5h", "7d"):
        by[qq] = {}
        n_all = 0
        for ac, v in q.intervals_by_acct(rows, fit_spend, qq, windows[qq]).items():
            n_all += len(v)
            kept = q.split_priced(v, [r for r in recs if r[5] == ac], rules[qq])[0]  # a left-out response spoils its own owner's interval only
            if kept:
                by[qq][ac] = kept
        pooled = sorted(((iv, ac) for ac, ivs in by[qq].items() for iv in ivs), key=lambda p: p[0][0])
        k = qq[0]
        f["ivs" + k], f["ac" + k] = [p[0] for p in pooled], [p[1] for p in pooled]
        f["n_all"][qq], f["n_kept"][qq] = n_all, len(pooled)
        f["samples"][qq] = samples(f["ivs" + k], models)
    by5, by7 = by["5h"], by["7d"]
    f["by5"], f["by7"] = by5, by7
    f["fit5"], f["rms5"], f["n5"], f["fl5"], f["sig5"] = q.fit(f["ivs5"], with_flags=True)
    f["fit7"], f["rms7"], f["n7"], f["fl7"], f["sig7"] = q.fit(f["ivs7"], with_flags=True)
    f["ls5"], f["ls7"] = q.fit(f["ivs5"], robust=False), q.fit(f["ivs7"], robust=False)
    f["fab_accounts"] = []
    f["fab_d"], f["fab_r"] = fable_fits(by7, rows, f["fab_accounts"])
    f["fable_d"], f["fable_r"] = q.fit(f["fab_d"], with_flags=True), q.fit(f["fab_r"], with_flags=True)  # (res, rms, n, flags, sigma)
    f["n7_all"] = sum(len(v) for v in by7.values())
    acct_fits = {}  # (window, owner) -> (res, rms, n) from q.fit; robust + flag-exclusion, same estimator as the pooled rows
    if len(accts) > 1:
        for k, b in (("5h", by5), ("7d", by7)):
            for ac in accts:
                if len(b.get(ac, [])) >= MIN_ACCT_INTERVALS:
                    acct_fits[k, ac] = q.fit(b[ac])
    f["acct_fits"] = acct_fits
    f["acct_fit5"] = {ac: r[0] for (k, ac), r in acct_fits.items() if k == "5h"}
    f["acct_fit7"] = {ac: r[0] for (k, ac), r in acct_fits.items() if k == "7d"}
    f["acct_samples"] = {(k, ac): samples((by5 if k == "5h" else by7)[ac], models) for k, ac in acct_fits}
    return f


def pool_hours(rows, recs, f, rules):
    """Flags + clock-hour series of one pool, every platform. Fit flags (q.EXCLUDE kinds dropped from the fits by q.fit, others only down-weighted) and hourly flags: an hour's flag compares that owner's quota rise with that owner's own spend.
    An hour holding a response q.fit_left_out(rule) has no complete $ for its rise: left out of the series (reason "left").
    -> (excluded, sus_line, sus_hr, sers, hours). excluded = [(t0, t1, $ or None, du or None, why)] unsorted, why = (tag, owner, window, kind, info): tag fit | hourly | spend | nostep | left | skip (info = skip reason).
    sus_line {used5|used7: [(t0, t1, kind, info, owner)]} (quota-% charts; an interval a fit flag marks is listed once); sus_hr {(window, owner): {t0: kind}}; sers {(window, owner): [(t0, $, du)]} hours above MIN_DOLLARS;
    hours {window: (hours in sers, hours above MIN_DOLLARS left out)}."""
    excluded = []
    sus_line = {"used5": [], "used7": []}
    for nm, ivs, fl, acs in (("5h", f["ivs5"], f["fl5"], f["ac5"]), ("7d", f["ivs7"], f["fl7"], f["ac7"])):
        for i, (kd, _, info) in fl.items():
            t0, t1, x, du = ivs[i]
            excluded.append((t0, t1, sum(x.values()), du, ("fit", acs[i], nm, kd, info)))
            sus_line["used5" if nm == "5h" else "used7"].append((t0, t1, kd, info, acs[i]))
    for i, (kd, _, info) in f["fable_d"][3].items():
        t0, t1, x, du = f["fab_d"][i]
        excluded.append((t0, t1, sum(x.values()), du, ("fit", f["fab_accounts"][i], "Fable 7d", kd, info)))
    sus_hr, sers, hours = {}, {}, {}
    for nm, fit_, sig in (("5h", f["fit5"], f["sig5"]), ("7d", f["fit7"], f["sig7"])):
        skipped = []
        key = "used5" if nm == "5h" else "used7"
        n_ser = n_left = 0
        for ac, ivall in q.intervals_by_acct(rows, f["fit_spend"], nm, skipped=skipped, clock=True).items():
            ivc, left = q.split_priced(ivall, [r for r in recs if r[5] == ac], rules[nm])
            for t0, t1, x, du in left:
                excluded.append((t0, t1, sum(x.values()), du, ("left", ac, nm, None, None)))
            n_left += sum(sum(iv[2].values()) > MIN_DOLLARS for iv in left)
            flc = q.flag(ivc, fit_, sig)
            sus_hr[nm, ac] = {ivc[i][0]: kd for i, (kd, *_) in flc.items()}
            for i, (t0, t1, x, du) in enumerate(ivc):
                s = sum(x.values())
                if i in flc:
                    kd, _, info = flc[i]
                    excluded.append((t0, t1, s, du, ("hourly", ac, nm, kd, info)))
                    if not any(abs(e[1] - t1) < 1800 and e[4] == ac for e in sus_line[key]):
                        sus_line[key].append((t0, t1, kd, info, ac))
                elif s <= MIN_DOLLARS:
                    if nm == "5h":
                        excluded.append((t0, t1, s, du, ("spend", ac, nm, None, None)))
                elif du < 1:  # $/% undefined; the hour still feeds the trend (its $ and Δ% enter the kernel sums)
                    excluded.append((t0, t1, s, du, ("nostep", ac, nm, None, None)))
            sers[nm, ac] = [(t0, s, du) for t0, _, x, du in ivc if (s := sum(x.values())) > MIN_DOLLARS]
            n_ser += len(sers[nm, ac])
        excluded += [(t0, t1, None, None, ("skip", ac, nm, None, why)) for t0, t1, why, ac in skipped]
        hours[nm] = (n_ser, n_left)
    return excluded, sus_line, sus_hr, sers, hours


# --- quota estimate: amount x fitted weight; the weights are exactly the rows the fit tables show, at the shown precision ---
def usable(row):
    """(w, lo, hi) -> None when the band excludes 0 and is at most x EST_BAND_MAX wide, else the rule it breaks: "zero" | "wide". Judged at the shown precision (WEIGHT_DP)."""
    w, lo, hi = (round(v, WEIGHT_DP) for v in row)
    if w <= 0 or lo <= 0:
        return "zero"
    if hi > EST_BAND_MAX * lo:
        return "wide"
    return None


def displayed(rows):
    """Fit rows at the precision the page shows, so every estimate can be re-derived from the page's own digits."""
    return {m: tuple(round(v, WEIGHT_DP) for v in row) for m, row in rows.items()}


def ref_model(recs):
    """Model whose 5h/7d weight ratio derives the others' 7d weights: the pool's priced model with the most $ (most spend -> most information in both fits); ties by name. None without a priced record."""
    usd = collections.defaultdict(float)
    for r in priced_recs(recs):
        usd[r[1]] += r[4]
    return min(usd, key=lambda m: (-usd[m], m)) if usd else None


def ratio_of(pool5, pool7, ref):
    """ref's 5h/7d ratio from its pooled rows -> (R, R_lo, R_hi), band = lo5/hi7 .. hi5/lo7; None unless both rows are usable."""
    a, b = pool5.get(ref), pool7.get(ref)
    if a is None or b is None or usable(a) or usable(b):
        return None
    return a[0] / b[0], a[1] / b[2], a[2] / b[1]


def weight_ctx(fit5, fit7, acct5, acct7, ref, k75, kinds=None, free=None, samples=None):
    """Estimator context of one pool: {'5h': (pooled {model: row}, {owner: {model: row}}), '7d': (...), 'ref', 'ratio': inverse k75 or None, 'ratio_of': fit cross-check,
    'kinds': {model: term kind} (default priced), 'free': {window: row or None} (free model: (0, 0, 0) under rule "keep", the measured %/MTok row under "exclude"), 'samples': {window: {model: n}}}; rows at the shown precision."""
    p5, p7 = displayed(fit5), displayed(fit7)
    ratio = None
    if isinstance(k75, dict) and k75.get("n", 0) > 0 and k75.get("value") is not None and k75["value"] > 0:
        k, lo, hi = float(k75["value"]), float(k75["lo"]), float(k75["hi"])
        ratio = (1 / k, 1 / hi, float("inf") if lo == 0 else 1 / lo)
    return {"5h": (p5, {ac: displayed(r) for ac, r in acct5.items()}), "7d": (p7, {ac: displayed(r) for ac, r in acct7.items()}), "ref": ref, "ratio": ratio,
            "ratio_of": ratio_of(p5, p7, ref),
            "kinds": kinds or {}, "free": free or {}, "samples": samples or {}}


def pool_ctx(pool):
    """weight_ctx of one pool from its fits, records and free-model check."""
    f = pool["fits"]
    free = {}
    for qq, c in pool["free"].items():
        free[qq] = (0.0, 0.0, 0.0) if c is None or c["rule"] == "keep" else (tuple(round(v, WEIGHT_DP) for v in c["w"]) if c["w"] else None)
    return weight_ctx(f["fit5"], f["fit7"], f["acct_fit5"], f["acct_fit7"], ref_model(pool["recs"]), pool["k75"],
                      {r[1]: term_kind(r) for r in pool["recs"]}, free, f["samples"])


def resolve(ctx, win, ac, m):
    """-> (row or None, basis, why). why = tuple of reasons (key, *values), rendered by quota_report.
    Basis: own (the owner's usable row) | pooled | fallback (the owner's row is unusable, pooled used) | derived (7d only: pooled 5h / the ref ratio) | free | none. Unpriced -> none ("unp")."""
    kd = ctx["kinds"].get(m, "priced")
    if kd == "unpriced":
        return None, "none", (("unp",),)
    if kd == "free":
        row = ctx["free"].get(win)
        if row is not None and (row == (0.0, 0.0, 0.0) or not usable(row)):
            return row, "free", ()
        return None, "none", (("free",) if row is None else ("free_band", row[1], row[2], usable(row)),)
    pool, per = ctx[win]
    own = per.get(ac, {}).get(m)
    why = () if own is None or not usable(own) else (("own_band", own[1], own[2], usable(own)),)
    if own is not None and not why:
        return own, "own", ()
    pooled = pool.get(m)
    if pooled is not None and not usable(pooled):
        return pooled, ("fallback" if own is not None else "pooled"), ()
    why += (("nofit",) if pooled is None else ("band", pooled[1], pooled[2], usable(pooled)),)
    return derive(ctx, m, why) if win == "7d" else (None, "none", why)


def derive(ctx, m, why):
    """7d weight = the model's pooled 5h weight / the ref model's 5h/7d ratio; band = the 5h band over the ratio band (corners). why: the 7d reasons so far, kept."""
    five, r = ctx["5h"][0].get(m), ctx["ratio"]
    if five is None or usable(five):
        return None, "none", why + (("no5h",),)
    if r is None:
        return None, "none", why + (("noratio",),)
    R, Rlo, Rhi = r
    w5, lo5, hi5 = five
    row = (w5 / R, lo5 / Rhi, hi5 / Rlo)
    if usable(row):
        return None, "none", why + (("derived_band", row[1], row[2], usable(row)),)
    return row, "derived", ()


def estimate(ctx, win, terms):
    """[(owner, model, amount)] -> (estimate % or None, details [(owner, model, amount, row or None, basis, why, value or None)], sorted bases). None as soon as one term has no weight: never a partial sum."""
    total, details, bases, ok = 0.0, [], set(), True
    for ac, m, amt in terms:
        row, basis, why = resolve(ctx, win, ac, m)
        v = None if row is None else amt * row[0]
        details.append((ac, m, amt, row, basis, why, v))
        bases.add(basis)
        if v is None:
            ok = False
        else:
            total += v
    return (total if ok else None), details, sorted(bases)


def owner_pct(ctx, win, terms):
    """One share per owner (a % of one quota is never summed across owners) -> [(owner, value or None, why, few)]. why: None | "unp" (an unpriced term) | "few" (a priced term without weight; few = {model: samples}
    of those below MIN_ACCT_INTERVALS samples, empty = their bands were rejected) | "free" (the free model's weight unusable); that precedence."""
    out = []
    for ac in dict.fromkeys(x[0] for x in terms):
        v, details, _ = estimate(ctx, win, [x for x in terms if x[0] == ac])
        why, few = None, {}
        for _, m, _, row, _, _, _ in details:
            if row is not None:
                continue
            kd = ctx["kinds"].get(m, "priced")
            if kd == "unpriced":
                why = "unp"
            elif kd == "free":
                why = why or "free"
            else:
                n = ctx["samples"].get(win, {}).get(m, 0)
                if n < MIN_ACCT_INTERVALS:
                    few[m] = n
                why = why if why == "unp" else "few"
        out.append((ac, v, why, few))
    return out


# --- free and unpriced responses: measured checks ---
def free_check(rows, recs, qq, win):
    """Quota cost of the free responses, measured: fit over every interval with the priced $ columns and one more column, the free MTok (unpriced_check's design), 10-90 % bootstrap band (q.fit).
    -> None without free responses, else {n, used, cond, rms, w: (weight, p10, p90) or None, rule}. rule "keep" (the free claim: intervals with free + priced responses fit) only when the band includes 0; else "exclude" (left out, like unpriced)."""
    free = [r for r in recs if r[1] in quota_parse_codex.CODEX_FREE and r[4] is not None]
    if not free:
        return None
    spend = q.spend_buckets(priced_recs(recs))
    for ts, _, _, tok, _, ac in free:
        spend[ac][(int(ts // 60), FREE_COL)] += sum(tok) / 1e6
    ivs = q.intervals(rows, spend, qq, win)
    fit, rms, used, cond = q.fit(ivs, with_cond=True)
    w = fit.get(FREE_COL)
    return {"n": len(ivs), "used": used, "cond": cond, "rms": rms, "w": w, "rule": "keep" if w and w[1] <= 0 <= w[2] else "exclude"}


def unpriced_check(rows, recs, qq, win):
    """Could the unpriced tokens be a fitted unknown, so that no interval is left out? Fit over every interval with one more column, the unpriced MTok, then four conditions, all required:
    the column-normalised design is conditioned below COND_MAX; the unpriced weight is usable (band excludes 0, not wider than EST_BAND_MAX); no priced model's weight is negative or crosses 0;
    and each priced model's band from the intervals without unpriced responses (a direct measurement of the same weight) overlaps its band here, with at least MIN_ACCT_INTERVALS such samples to compare.
    -> None without unpriced records, else {n, cond, rms, fit, clean {model: (band row, samples)}, why [reasons it is not used: (key, *values)]}."""
    priced, unp = priced_recs(recs), [r for r in recs if r[4] is None]
    if not priced or not unp:
        return None
    spend = q.spend_buckets(priced)
    clean_iv, _ = q.split_priced(q.intervals(rows, spend, qq, win), recs)
    cfit = q.fit(clean_iv)[0]
    for ts, _, _, tok, _, ac in unp:
        spend[ac][(int(ts // 60), UNPRICED)] += sum(tok) / 1e6
    ivs = q.intervals(rows, spend, qq, win)
    fit, rms, n, cond = q.fit(ivs, with_cond=True)
    clean = {m: (cfit[m], sum(iv[2].get(m, 0) > 0 for iv in clean_iv)) for m in cfit}
    why = []
    if UNPRICED not in fit or cond is None:
        why.append(("none",))
    else:
        if cond >= COND_MAX:
            why.append(("cond", cond))
        rule = usable(fit[UNPRICED])
        if rule:
            why.append(("band", rule))
        why += [("neg", m) for m, v in fit.items() if m != UNPRICED and v[1] <= 0]
        compared = [m for m, (_, k) in clean.items() if k >= MIN_ACCT_INTERVALS and m in fit]
        why += [("differs", m, clean[m][0][1], clean[m][0][2], fit[m][1], fit[m][2]) for m in compared if clean[m][0][1] > fit[m][2] or fit[m][1] > clean[m][0][2]]
        if not compared:
            why.append(("few", max((k for _, k in clean.values()), default=0)))
    return {"n": len(ivs), "cond": cond, "rms": rms, "fit": fit, "clean": clean, "why": why}


def pair_rates(rows, recs, qq, maxgap=3600):
    """Readings pairs <= maxgap apart (consecutive, same account and window), exact response times: a pair (t0, t1] takes the responses with t0 <= ts < t1. Class "A": only free responses in it; "O": only other responses (priced or unpriced), no free one.
    -> {"A": [pairs, rise %, MTok], "O": [...]}; rate = rise / MTok of the class. The readings are whole %, so one pair mostly reads 0 or +-1: the rates are a check, not a weight."""
    used, reset = q.QUOTAS[qq]
    rs = [r for r in rows if r.get(used) is not None]
    P = {}
    for c in ("A", "O"):
        v = sorted((ts, sum(tok) / 1e6) for ts, m, _, tok, _, _ in recs if (m in quota_parse_codex.CODEX_FREE) == (c == "A"))
        mt, n = [0.0], [0]
        for _, x in v:
            mt.append(mt[-1] + x)
            n.append(n[-1] + 1)
        P[c] = ([x[0] for x in v], mt, n)

    def take(c, t0, t1):
        ts, mt, n = P[c]
        i, j = bisect.bisect_left(ts, t0), bisect.bisect_left(ts, t1)
        return n[j] - n[i], mt[j] - mt[i]

    out = {"A": [0, 0.0, 0.0], "O": [0, 0.0, 0.0]}
    for a, b in zip(rs, rs[1:]):
        if not (a["acct"] == b["acct"] and q.same_window(a.get(reset), b.get(reset)) and 0 < b["t"] - a["t"] <= maxgap and b[used] >= a[used]):  # a drop = a reset the reset field missed: not a cost
            continue
        na, ma = take("A", a["t"], b["t"])
        no, mo = take("O", a["t"], b["t"])
        c = "A" if na and not no else "O" if no and not na else None
        if c:
            out[c][0] += 1
            out[c][1] += b[used] - a[used]
            out[c][2] += ma if c == "A" else mo
    return out


def tok_fits(rows, recs, accts, win, rule):
    """Per model of a platform: the 5 h intervals the token-type fit may use (no unpriced response where prices exist, and no free one under rule "exclude": there the other model's tokens have a quota cost no column holds) and how many hold the model's tokens. A free model has no $ to fit: not listed."""
    priced = any(r[4] is not None for r in recs)
    out = {}
    for m in sorted({r[1] for r in recs if not priced or (r[4] is not None and r[1] not in quota_parse_codex.CODEX_FREE)}):
        ivs = []
        for ac, v in q.intervals_by_acct(rows, q.token_buckets(recs, m), "5h", win).items():
            ivs += q.split_priced(v, [r for r in recs if r[5] == ac], rule)[0] if priced else v
        ivs.sort(key=lambda iv: iv[0])
        out[m] = {"ivs": ivs, "n": sum(sum(iv[2].values()) > 0 for iv in ivs)}
    return out


# --- pools ---
def pool_of(platform, rows, recs, sess, a, now_t, pol=None):
    """Everything one pool computes, the same for every platform: forecasts; free-response check + fit rule and unpriced-column check per window; fits, flags, hourly series; estimate inputs and context; session / machine totals; token-type intervals."""
    pol = q.policies() if pol is None else pol
    accts = accounts(rows)
    windows = {"5h": a.window5, "7d": a.window7}
    k75 = window_ratio(rows, pooled=True)
    k75_by_acct = window_ratio(rows) if platform in q.WINDOW_PLATFORMS else {}
    d = {"platform": platform, "rows": rows, "recs": recs, "sess": sess, "accts": accts, "k75": k75, "priced": any(r[4] is not None for r in recs)}
    d["free"] = {qq: free_check(rows, recs, qq, w) for qq, w in windows.items()}
    d["pairs"] = {qq: pair_rates(rows, recs, qq) for qq in windows} if any(d["free"].values()) else {}
    d["rules"] = {qq: (c["rule"] if c else "exclude") for qq, c in d["free"].items()}  # no free response: nothing to leave out
    d["unp"] = {qq: unpriced_check(rows, recs, qq, w) for qq, w in windows.items()}
    d["fits"] = pool_fits(rows, recs, sess, accts, windows, d["rules"])
    d["ctx"] = pool_ctx(d)
    w5 = {fam: row[0] for fam, row in d["ctx"]["5h"][0].items()}
    live = live_rows(rows, recs, lambda _: w5, lambda ac: (k75_by_acct.get(ac) or {}).get("value") if k75_by_acct else (k75 or {}).get("value"),
                     platform, now_t, since=now_t - RATE_S["7d"])
    d["fcs"] = forecasts(live, accounts(live), {"5h": a.rate5, "7d": a.rate7})
    fc_by = {(f["acct"], f["quota"]): f for f in d["fcs"]}
    for f7 in d["fcs"]:
        if f7["quota"] != "7d":
            continue
        ac = f7["acct"]
        own = [r for r in live if r.get("acct") == ac]
        last7 = next((r for r in reversed(own) if r.get("used7") is not None), None)
        last5 = next((r for r in reversed(own) if r.get("used5") is not None), None)
        if last7 is None:
            continue
        k = k75_by_acct.get(ac) if k75_by_acct else k75
        acct = {"used7": last7["used7"], "reset7": last7.get("reset"), "reset_at": q.reset_at_of(pol, ac, now_t, own, k_value(k)),
                "used5": last5.get("used5") if last5 else None, "reset5": last5.get("reset5") if last5 else None,
                "policy": q.policy_of(pol, ac, now_t)}
        p = pace_projection(acct, fc_by.get((ac, "5h")), k, now_t, f7.get("rate"))
        f7["at_reset"] = p["at_reset7"]
    d["excluded"], d["sus_line"], d["sus_hr"], d["sers"], d["hours"] = pool_hours(rows, recs, d["fits"], d["rules"])
    d["xcheck"] = xcheck(rows)
    d["by_s"], d["split"], d["mach"] = session_totals(recs, sess)
    d.update(spend_terms(recs, sess, midnight_of(now_t)))
    d["toks"] = tok_fits(rows, recs, accts, a.window5, d["rules"]["5h"])
    d["left"] = {}
    return d


def claude_pool(a, plan, rows_plan, recs_all, sess, pol, now_t):
    """One Claude plan's pool: its samples since its start, its accounts' records."""
    since = plan_since(a, rows_plan)
    rows = [r for r in rows_plan if r["t"] >= since]
    recs = [r for r in recs_all if r[0] >= since and plan_key(q.DEFAULT_PLATFORM, pol, r[5]) == (q.DEFAULT_PLATFORM, plan)]
    return {**pool_of(q.DEFAULT_PLATFORM, rows, recs, sess, a, now_t, pol), "plan": plan, "since": since}


def platform_pool(platform, a, now_t, pol=None):
    """One non-Claude platform's pool: its readings and records since --since, + turns left out (T3 turns without complete tokens)."""
    since = q.parse_since(a.since) if a.since else 0
    rows = q.load_meters(platform, since)
    recs, sess, left = q.PLATFORM_USAGE[platform](since)
    return {**pool_of(platform, rows, recs, sess, a, now_t, pol), "left": left, "since": since}


def load_run(a, now_t):
    """Every pool of one report -> {(platform, plan): pool}: Claude plans with a sample since their start (first appearance order), then every other platform. Claude records load once, from the earliest plan start; each plan keeps its own."""
    pol = q.policies()
    plans = {k: v for k, v in q.by_plan(q.load_samples(0), pol).items() if v[-1]["t"] >= plan_since(a, v)}
    pools = {}
    if plans:
        recs, sess = q.load_usage(min(plan_since(a, v) for v in plans.values()))
    pools = {(q.DEFAULT_PLATFORM, k): claude_pool(a, k, v, recs, sess, pol, now_t) for k, v in plans.items()}
    pools.update({(p, p): platform_pool(p, a, now_t, pol) for p in q.PLATFORMS + q.WINDOW_PLATFORMS if p != q.DEFAULT_PLATFORM})
    return pools
