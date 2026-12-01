"""Quota report data model: owner / pool / run, each pool computed once; no HTML, no page strings (quota_report renders).

Owner = one quota holder (a Claude account, the Codex account, an Antigravity quota group). Pool = the owners of one (platform, plan): plan_key; a platform with no plan source is one pool, a Claude account of unknown plan its own pool.
Run = every pool of one report: load_run reads each source once (Claude transcripts once at the earliest plan start, not per plan page; each other platform once, not per plan page).
Reads: as quota_lib (usage log, transcripts, rollouts, T3 database, accounts.json, cache).
Writes: the quota_lib cache (<state>/cache/quota-report/cache.bin) through load_usage and fit.
Default: mutating (library; no CLI; load_usage and fit write the cache)
"""
import bisect, collections, os, sys
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config
import quota_lib as q
import quota_parse_codex
from quota_series import MIN_DOLLARS

MIN_ACCT_INTERVALS = _config.get("delegation-orchestrator", "fit.min_intervals")  # per-account fit shown only with >= this many intervals; derivation in the key's doc
MIN_RATE_SPAN_S = 600  # below 10 min of samples in the current window (just reset) one rounding step dominates the rate: no forecast
XCHK_TOL = 1.0  # % of seven_day: scoped_w is an integer of the same share and fable7 has 0.5 steps, so |diff| <= 1 allows either rounding
FREE_COL = "(free MTok)"  # fit column of the free MTok (free_check); never a model name
KINDS = ("main", "subagent", "delegated")


def plan_key(platform, pol, owner):
    """Pool key of one owner -> (platform, plan): Claude = q.plan_key (an unknown plan keys on the account, never pooled); a platform without a plan source = one pool."""
    return platform, (q.plan_key(pol, owner) if platform == q.DEFAULT_PLATFORM else platform)


def accounts(rows):
    """Account keys in order of first appearance -> categorical slot (s1, s2, ...), fixed by appearance, never by rank."""
    return list(dict.fromkeys(r.get("acct") for r in rows))


def kind(m):
    return "subagent" if m["child"] else "delegated" if m["delegated"] else "main"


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
    f = {"acct": acct, "quota": quota, "used": u, "t": last["t"], "reset": last.get(reset), "t0": base["t"], "u0": base[used], "rate": None, "out": None, "at_reset": None}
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


def spend_terms(recs, sess, midnight):
    """Claude estimate inputs, one pass: $ by (account, model) per session, per clock hour, per kind, in total and today; $ per model today. quota_report_check re-derives every estimate from the data-spend built on these."""
    sess_af = collections.defaultdict(lambda: collections.defaultdict(float))
    hour_af = collections.defaultdict(lambda: collections.defaultdict(float))
    tot_af = collections.defaultdict(float)
    today_af = collections.defaultdict(float)
    today = collections.defaultdict(float)
    for ts, fam, sid, _, c, ac in recs:
        sess_af[sid][(ac, fam)] += c
        hour_af[int(ts // 3600) * 3600][(ac, fam)] += c
        tot_af[(ac, fam)] += c
        if ts >= midnight:
            today_af[(ac, fam)] += c
            today[fam] += c
    kind_af = collections.defaultdict(lambda: collections.defaultdict(float))
    for sid, d in sess_af.items():
        for key, c in d.items():
            kind_af[kind(sess[sid])][key] += c
    return {"sess_af": sess_af, "hour_af": hour_af, "tot_af": tot_af, "today_af": today_af, "today": today, "kind_af": kind_af}


def session_totals(recs, sess):
    """-> (by_s {session: [$, tokens]}, split {kind: [$, tokens]}, mach {machine: [$, records, newest t]})."""
    by_s = collections.defaultdict(lambda: [0.0, 0])
    mach = collections.defaultdict(lambda: [0.0, 0, 0.0])
    for ts, _, f, tok, c, _ in recs:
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


# --- Claude fits, flags and hourly series ---
def fable_fits(by7, rows, accounts=None):
    """by7 = intervals_by_acct of used7 (sample-anchored). Keeps the intervals whose two end samples both carry fable7 (read at the same t0/t1 samples, so both fits share one interval set)
    -> (direct, remainder), each sorted by t0. direct: (t0, t1, {fable: $}, d fable7). remainder: (t0, t1, non-Fable $, d used7 - d fable7)."""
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


def pool_fits(rows, fit_spend, accts, window5, window7):
    """Claude %/$ fits of one pool. Pooled = every owner's intervals (each paired with its own spend), one weight per model; ac5 / ac7 name each pooled interval's owner. Least squares beside it (old estimator, comparison).
    Fable 7 d: direct + remainder fit on the same joined intervals. Per owner: from MIN_ACCT_INTERVALS intervals, only with several owners (pooled = one weight set per plan; the per-owner rows test that)."""
    by5, by7 = q.intervals_by_acct(rows, fit_spend, "5h", window5), q.intervals_by_acct(rows, fit_spend, "7d", window7)
    pool = lambda by: sorted(((iv, ac) for ac, ivs in by.items() for iv in ivs), key=lambda p: p[0][0])
    p5, p7 = pool(by5), pool(by7)
    f = {"by5": by5, "by7": by7, "ivs5": [p[0] for p in p5], "ac5": [p[1] for p in p5], "ivs7": [p[0] for p in p7], "ac7": [p[1] for p in p7]}
    f["fit5"], f["rms5"], f["n5"], f["fl5"], f["sig5"] = q.fit(f["ivs5"], with_flags=True)
    f["fit7"], f["rms7"], f["n7"], f["fl7"], f["sig7"] = q.fit(f["ivs7"], with_flags=True)
    f["ls5"], f["ls7"] = q.fit(f["ivs5"], robust=False), q.fit(f["ivs7"], robust=False)
    f["fab_accounts"] = []
    f["fab_d"], f["fab_r"] = fable_fits(by7, rows, f["fab_accounts"])
    f["fable_d"], f["fable_r"] = q.fit(f["fab_d"], with_flags=True), q.fit(f["fab_r"], with_flags=True)  # (res, rms, n, flags, sigma)
    f["n7_all"] = sum(len(v) for v in by7.values())
    acct_fits = {}  # (window, owner) -> (res, rms, n) from q.fit; robust + flag-exclusion, same estimator as the pooled rows
    if len(accts) > 1:
        for k, by in (("5h", by5), ("7d", by7)):
            for ac in accts:
                if len(by.get(ac, [])) >= MIN_ACCT_INTERVALS:
                    acct_fits[k, ac] = q.fit(by[ac])
    f["acct_fits"] = acct_fits
    f["acct_fit5"] = {ac: r[0] for (k, ac), r in acct_fits.items() if k == "5h"}
    f["acct_fit7"] = {ac: r[0] for (k, ac), r in acct_fits.items() if k == "7d"}
    return f


def pool_hours(rows, fit_spend, f):
    """Claude flags + clock-hour series of one pool. Fit flags (q.EXCLUDE kinds dropped from the fits by q.fit, others only down-weighted) and hourly flags: an hour's flag compares that owner's quota rise with that owner's own spend.
    -> (excluded, sus_line, sus_hr, sers). excluded = [(t0, t1, $ or None, du or None, why)] unsorted, why = (tag, owner, window, kind, info): tag fit | hourly | spend | nostep | skip (info = skip reason).
    sus_line {used5|used7: [(t0, t1, kind, info, owner)]} (quota-% charts; an interval a fit flag marks is listed once); sus_hr {(window, owner): {t0: kind}}; sers {(window, owner): [(t0, $, du)]} hours above MIN_DOLLARS."""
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
    sus_hr, sers = {}, {}
    for nm, fit_, sig in (("5h", f["fit5"], f["sig5"]), ("7d", f["fit7"], f["sig7"])):
        skipped = []
        key = "used5" if nm == "5h" else "used7"
        for ac, ivc in q.intervals_by_acct(rows, fit_spend, nm, skipped=skipped, clock=True).items():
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
        excluded += [(t0, t1, None, None, ("skip", ac, nm, None, why)) for t0, t1, why, ac in skipped]
    return excluded, sus_line, sus_hr, sers


def claude_pool(a, plan, rows_plan, recs_all, sess, pol, now_t):
    """One Claude plan's pool: its samples since its start, its accounts' records, forecasts, fits, flags, hourly series, estimate inputs, session / machine totals."""
    since = plan_since(a, rows_plan)
    rows = [r for r in rows_plan if r["t"] >= since]
    recs = [r for r in recs_all if r[0] >= since and plan_key(q.DEFAULT_PLATFORM, pol, r[5]) == (q.DEFAULT_PLATFORM, plan)]
    accts = accounts(rows)
    fit_spend = q.spend_buckets(q.local_records(recs, sess))
    f = pool_fits(rows, fit_spend, accts, a.window5, a.window7)
    excluded, sus_line, sus_hr, sers = pool_hours(rows, fit_spend, f)
    by_s, split, mach = session_totals(recs, sess)
    return {"platform": q.DEFAULT_PLATFORM, "plan": plan, "since": since, "rows": rows, "recs": recs, "sess": sess, "accts": accts, "fcs": forecasts(rows, accts, {"5h": a.rate5, "7d": a.rate7}),
            "fits": f, "excluded": excluded, "sus_line": sus_line, "sus_hr": sus_hr, "sers": sers, "xcheck": xcheck(rows), "by_s": by_s, "split": split, "mach": mach,
            **spend_terms(recs, sess, midnight_of(now_t))}


# --- other platforms: free and unpriced responses exist, spend may be tokens only ---
def spend_fits(rows, recs, windows, rules):
    """Quota-% fits of a platform whose spend may hold unpriced or free responses: intervals holding one are left out (q.split_priced with the window's rule), so a weight never sets their quota against priced $.
    -> {quota: {fit (q.fit), rms, n_all, n_kept, samples {model: kept intervals with its spend}}}; a model's weight is shown from MIN_ACCT_INTERVALS samples."""
    spend = q.spend_buckets(priced_recs(recs))
    out = {}
    for qq, win in windows.items():
        ivs, kept = [], []
        for ac, v in q.intervals_by_acct(rows, spend, qq, win).items():
            ivs += v
            kept += q.split_priced(v, [r for r in recs if r[5] == ac], rules[qq])[0]  # a left-out response spoils its own account's or group's interval only
        kept.sort(key=lambda iv: iv[0])
        fit, rms, _ = q.fit(kept)
        out[qq] = {"fit": fit, "rms": rms, "n_all": len(ivs), "n_kept": len(kept), "samples": {m: sum(iv[2].get(m, 0) > 0 for iv in kept) for m in {r[1] for r in priced_recs(recs)}}}
    return out


def spend_hours(rows, recs, rules):
    """Clock-hour series of a platform -> ({(quota, acct): [(t0, $, du)]}, {quota: (priced hours kept, hours left out for an unpriced or excluded free response)}), hours above MIN_DOLLARS as on the claude charts."""
    spend = q.spend_buckets(priced_recs(recs))
    sers, count = {}, {qq: [0, 0] for qq in q.QUOTAS}
    for qq in q.QUOTAS:
        for ac, ivs in q.intervals_by_acct(rows, spend, qq, clock=True).items():
            kept, left = q.split_priced([iv for iv in ivs if sum(iv[2].values()) > MIN_DOLLARS], [r for r in recs if r[5] == ac], rules[qq])
            sers[qq, ac] = [(t0, sum(x.values()), du) for t0, _, x, du in kept]
            count[qq][0] += len(kept)
            count[qq][1] += len(left)
    return sers, count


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


def platform_pool(platform, a, rates):
    """One non-Claude platform's pool: rows, accounts or groups, forecasts, records + sessions + turns left out, free-response check and rule, hourly series (sers) + counts (hours), fits, token-type intervals. priced = any record has a $."""
    since = q.parse_since(a.since) if a.since else 0
    rows = q.load_meters(platform, since)
    accts = accounts(rows)
    recs, sess, left = q.PLATFORM_USAGE[platform](since)
    d = {"platform": platform, "rows": rows, "accts": accts, "fcs": forecasts(rows, accts, rates), "recs": recs, "sess": sess, "left": left, "priced": any(r[4] is not None for r in recs)}
    windows = {"5h": a.window5, "7d": a.window7}
    d["free"] = {qq: free_check(rows, recs, qq, w) for qq, w in windows.items()}
    d["pairs"] = {qq: pair_rates(rows, recs, qq) for qq in windows} if any(d["free"].values()) else {}
    d["rules"] = {qq: (c["rule"] if c else "exclude") for qq, c in d["free"].items()}  # no free response: nothing to leave out
    d["sers"], d["hours"] = spend_hours(rows, recs, d["rules"])
    d["fits"] = spend_fits(rows, recs, windows, d["rules"])
    d["toks"] = tok_fits(rows, recs, accts, a.window5, d["rules"]["5h"])
    return d


def load_run(a, now_t):
    """Every pool of one report -> {(platform, plan): pool}: Claude plans with a sample since their start (first appearance order), then every other platform. Claude records load once, from the earliest plan start; each plan keeps its own."""
    pol = q.policies()
    plans = {k: v for k, v in q.by_plan(q.load_samples(0), pol).items() if v[-1]["t"] >= plan_since(a, v)}
    pools = {}
    if plans:
        recs, sess = q.load_usage(min(plan_since(a, v) for v in plans.values()))
        pools = {(q.DEFAULT_PLATFORM, k): claude_pool(a, k, v, recs, sess, pol, now_t) for k, v in plans.items()}
    rates = {"5h": a.rate5, "7d": a.rate7}
    pools.update({(p, p): platform_pool(p, a, rates) for p in q.PLATFORMS + q.WINDOW_PLATFORMS if p != q.DEFAULT_PLATFORM})
    return pools
