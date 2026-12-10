# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Per-interval 5h-quota %/$ per account.

Series mode (SINCE given): per-interval %/$ (all model families summed) with local and US-Pacific start times, then per-account quartiles. Flags come from a fit pooled per plan (quota_lib.plan_of), never across plans.
Reads: <state>/usage-log.jsonl; series mode also <state>/accounts.json, <config dir>/projects/**/*.jsonl (via quota_lib) and the cache <state>/cache/quota-report/cache.bin.
--platform codex: the codex rows of the same log and the rollouts under $CODEX_HOME/{sessions,archived_sessions} (no transcripts, no cache; unpriced models are listed, not estimated).
--platform antigravity: its window rows, per group and window (each reading where used % or reset changed); no $, no transcripts.
Writes: series mode updates that cache (--no-cache rebuilds it).
Default: mutating
"""
import argparse, os, sys, time
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import quota_lib as q

MIN_DOLLARS = 3.0  # below this an integer-% step dominates the ratio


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
    ap.add_argument("--no-cache", action="store_true", help="ignore the cache (<state>/cache/quota-report/cache.bin), recompute everything and replace it; output is the same (claude only)")
    ap.add_argument("--platform", choices=q.PLATFORMS + q.WINDOW_PLATFORMS, default=q.DEFAULT_PLATFORM, help="claude (transcripts + usage-log rows, default), codex (~/.codex rollouts + codex rows, no cache) or antigravity (window rows: used % and reset per group, no $)")
    a = ap.parse_args()
    if a.platform in q.WINDOW_PLATFORMS:
        windows(q.parse_since(a.since), a.platform)
        return
    if a.since is None:
        ap.error("SINCE is required")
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
