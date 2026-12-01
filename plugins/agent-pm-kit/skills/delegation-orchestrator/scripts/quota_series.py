# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Per-interval 5h-quota %/$ per account; --rate: 5h-per-7d exchange rate and end-of-week burst check.

Series mode (SINCE given): per-interval %/$ (all model families summed) with local and US-Pacific start times, then per-account quartiles. Flags come from a fit pooled per plan (quota_lib.plan_of), never across plans.
--rate HOURS: per account, from the quota log only (no transcripts): used5 and used7 rise over the last HOURS (a window reset adds the new window's reading),
the exchange rate = 5 h points per 7 d point, the 7 d burn per hour, and the end-of-week burst check of the
orchestrator skill (section 2.1): (100 - used7) x rate <= --stop5 - used5. Rate needs used7 to have risen; integer readings make a rise of a few points coarse, so the raw rises print beside it.

Reads: <state>/usage-log.jsonl; series mode also <state>/accounts.json, <config dir>/projects/**/*.jsonl (via quota_lib) and the cache <state>/cache/quota-report/cache.bin.
--platform codex: the codex rows of the same log and the rollouts under $CODEX_HOME/{sessions,archived_sessions} (no transcripts, no cache; unpriced models are listed, not estimated).
--platform antigravity: its window rows, per group and window (each reading where used % or reset changed); no $, no transcripts.
Writes: series mode updates that cache (--no-cache rebuilds it); --rate writes nothing.
Default: mutating
"""
import argparse, os, sys, time
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import quota_lib as q

MIN_DOLLARS = 3.0  # below this an integer-% step dominates the ratio
STOP5 = 90  # orchestrator skill section 2: the 5 h Stop row starts at used5 >= 90


def series(since, window, min_dollars=MIN_DOLLARS, platform=q.DEFAULT_PLATFORM, unpriced=None):
    """-> list of (t0, $, delta_used5, %/$, acct, flag kind); each account's samples paired with its own spend. unpriced: see quota_lib.load_codex."""
    rows, spend = q.load_samples(since, platform=platform), q.load_spend(since, platform, unpriced=unpriced, local_only=True)
    out = []
    by, flag_by_id = {}, {}
    for rs in q.by_plan(rows, q.policies()).values():  # flags come from the plan's pooled fit
        mine = q.intervals_by_acct(rs, spend, "5h", window)
        pooled = sorted((iv for ivs in mine.values() for iv in ivs), key=lambda iv: iv[0])
        _, _, _, flags, _ = q.fit(pooled, with_flags=True)
        flag_by_id.update({id(pooled[i]): kind for i, (kind, *_) in flags.items()})
        by.update(mine)
    for ac, ivs in by.items():
        for iv in ivs:
            t0, _, x, du = iv
            s = sum(x.values())
            kind = flag_by_id.get(id(iv))
            if s > min_dollars or kind:
                out.append((t0, s, du, du / s if s else None, ac, kind))
    return sorted(out)


def rise(rs, used, reset):
    """Quota consumed across one account's rows: sum of rises inside a window; a window change adds the new window's reading (consumed since its reset)."""
    tot = 0
    for a, b in zip(rs, rs[1:]):
        if a.get(used) is None or b.get(used) is None:
            continue
        tot += max(b[used] - a[used], 0) if q.same_window(a.get(reset), b.get(reset)) else b[used]
    return tot


def rates(hours, now=None, stop5=STOP5, platform=q.DEFAULT_PLATFORM):
    """-> {acct: dict} over the last `hours` of the log: d5, d7, span_h, rate (5h per 7d point, None if d7 = 0), burn7 (%/h), used5, used7,
    h_reset7, h_reset5, need5 = (100 - used7) x rate, head5 = stop5 - used5, burst_fits."""
    now = now or time.time()
    by = {}
    for r in q.load_samples(now - hours * 3600, platform=platform):
        by.setdefault(r.get("acct"), []).append(r)
    out = {}
    for ac, rs in by.items():
        last, span = rs[-1], (rs[-1]["t"] - rs[0]["t"]) / 3600
        d5, d7 = rise(rs, "used5", "reset5"), rise(rs, "used7", "reset")
        rate = d5 / d7 if d7 else None
        burn7 = d7 / span if span > 0 else None
        h7 = (last["reset"] - now) / 3600 if last.get("reset") else None
        h5 = (last["reset5"] - now) / 3600 if last.get("reset5") else None
        u5, u7 = last.get("used5"), last["used7"]
        need5 = (100 - u7) * rate if rate is not None else None
        head5 = stop5 - u5 if u5 is not None else None
        out[ac] = {"d5": d5, "d7": d7, "span_h": span, "rate": rate, "burn7": burn7, "used5": u5, "used7": u7, "h_reset7": h7, "h_reset5": h5,
                   "need5": need5, "head5": head5, "burst_fits": need5 <= head5 if need5 is not None and head5 is not None else None}
    return out


def windows(since, platform):
    """Per (group, window) of one WINDOW_PLATFORMS platform: reading count, latest used % and reset (reset in N h), then each reading where used % or reset changed."""
    rows = q.load_windows(platform, since)
    if not rows:
        print(f"no {platform} rows in {q.LOG}")
        return
    now = time.time()
    by = {}
    for r in rows:
        by.setdefault((r["group"], r["window"]), []).append(r)
    for (group, window), rs in by.items():
        last = rs[-1]
        if last["reset_t"] is None:
            left = "reset unknown"
        else:
            left = f"reset in {(last['reset_t'] - now) / 3600:.1f} h" if last["reset_t"] > now else "reset passed"
        print(f"{group} / {window}: {len(rs)} readings, latest {last['used_pct']:g} % used at {datetime.fromtimestamp(last['t']):%m-%d %H:%M}, {left}")
        prev = None
        for r in rs:
            if prev is None or (r["used_pct"], r["reset_t"]) != (prev["used_pct"], prev["reset_t"]):
                reset = "unknown" if r["reset_t"] is None else f"{datetime.fromtimestamp(r['reset_t']):%m-%d %H:%M}"
                print(f"  {datetime.fromtimestamp(r['t']):%m-%d %H:%M}  {r['used_pct']:6.2f} %  reset {reset}")
            prev = r


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("since", nargs="?", help="series mode: epoch seconds or ISO local date/time")
    ap.add_argument("window", type=int, nargs="?", default=3600, help="series mode: interval length in seconds")
    ap.add_argument("--rate", type=float, metavar="HOURS", help="print the 5h-per-7d exchange rate and the burst check over the last HOURS (log only; the forecast is quota_status.py)")
    ap.add_argument("--stop5", type=float, default=STOP5, help=f"used5 ceiling for the burst check (default {STOP5}: the 5 h Stop row)")
    ap.add_argument("--no-cache", action="store_true", help="ignore the cache (<state>/cache/quota-report/cache.bin), recompute everything and replace it; output is the same (claude only)")
    ap.add_argument("--platform", choices=q.PLATFORMS + q.WINDOW_PLATFORMS, default=q.DEFAULT_PLATFORM, help="claude (transcripts + usage-log rows, default), codex (~/.codex rollouts + codex rows, no cache) or antigravity (window rows: used % and reset per group, no $)")
    a = ap.parse_args()
    if a.platform in q.WINDOW_PLATFORMS:
        if a.rate is not None:
            ap.error(f"--rate needs used5/used7 rows; {a.platform} rows carry one used % per window")
        windows(q.parse_since(a.since), a.platform)
        return
    if a.rate is not None:
        f = lambda v, p=1: "-" if v is None else f"{v:.{p}f}"
        for ac, r in rates(a.rate, stop5=a.stop5, platform=a.platform).items():
            print(f"{ac} last {f(r['span_h'])}h: +{r['d5']} used5 / +{r['d7']} used7 -> rate {f(r['rate'])} 5h/7d; burn7 {f(r['burn7'], 2)} %/h; "
                  f"used5 {r['used5']} used7 {r['used7']}; 7d reset in {f(r['h_reset7'])}h (5h in {f(r['h_reset5'])}h); "
                  f"burst needs {f(r['need5'])} of {f(r['head5'], 0)} 5h -> {'fits' if r['burst_fits'] else 'no' if r['burst_fits'] is not None else '-'}")
        return
    if a.since is None:
        ap.error("SINCE is required unless --rate is given")
    q.configure(rebuild=a.no_cache)
    unp = {}
    out = series(q.parse_since(a.since), a.window, platform=a.platform, unpriced=unp)
    for t0, s, du, r, ac, kind in out:
        dstr = f"{du:3d}" if isinstance(du, int) else f"{du:4.1f}"  # claude used % are integers; codex readings are floats
        ratio = f"{r:.3f} %/$" if r is not None else "-"
        print(f"{ac} {datetime.fromtimestamp(t0):%m-%d %H:%M} local / {datetime.fromtimestamp(t0, q.PACIFIC):%H:%M} PT  ${s:6.1f}  +{dstr}%  {ratio}" + (f"  {q.FLAG_REASON[kind]}" if kind else ""))
    if unp:
        print("unpriced, left out of $:", ", ".join(f"{m} {n} responses" for m, n in unp.items()))
    for ac in dict.fromkeys(o[4] for o in out):
        rs = sorted(o[3] for o in out if o[4] == ac and o[5] not in q.EXCLUDE and o[1] > MIN_DOLLARS)
        if not rs:
            continue
        print(ac, "n", len(rs), "min %.3f p25 %.3f median %.3f p75 %.3f max %.3f" % (rs[0], rs[len(rs) // 4], rs[len(rs) // 2], rs[3 * len(rs) // 4], rs[-1]))


if __name__ == "__main__":
    main()
