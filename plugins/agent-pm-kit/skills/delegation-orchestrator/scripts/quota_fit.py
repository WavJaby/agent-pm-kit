# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Fits quota percent per API-dollar per model family; prints %/$ and $/%.

Huber robust fit, other-machine intervals excluded, bootstrap 10-90 %.

Fits: per account, then pooled per plan (quota_lib.plan_of: accounts.json "plan", else the tier the CLI recorded); accounts of different or unknown plans are never pooled.

--by-hour: per plan, one weight set per family x one factor per hour of day (interval midpoint, --tz), so the model mix is held fixed; factor 1 = spend-weighted average hour, < 1 = more $ per % (cheaper).
Same robust path and flags as the plain fit (flagged intervals dropped first); sparse hours shrink toward 1; bootstrap 10-90 %. Verdict: hours whose simultaneous 80 % band (max-t over hours) excludes 1, or none.

--by-task: one report per plan, over the plan's accounts only (a task that ran on two plans appears in both, each with that plan's $); same --since/--until; est = $ x the plan's pooled 5h and 7d weights of that window (the plan's pooled line of a plain run with the same flags).
A task is a worker brief's `Task:` line (quota_lib.worker_tags); a worker brief without one is untaskable; only worker sessions (subagent or T3 delegated child) carry one.
Per task: sessions, $ and est 5h / 7d per model, plan share (share of $ in Phase: plan sessions), first/last time, kind (its Kind: line; mixed when sessions disagree).
Sorted by total $. Summary per model mix: task count, median and mean est per task. Mix: <family>-only; plan+haiku (a plan session, every other session haiku, the plan session not haiku);
haiku->opus escalation (only haiku and opus, haiku first); mixed (anything else). --verbose lists each task's session ids.
Not counted: PM review cost (the PM session carries no task; not attributable yet, printed as a note, never estimated).

--platform antigravity fits every quota group x window from its meter readings and priced T3 turns. A missing T3 price leaves spend unfitted; --week does not narrow this report.

--write-fits: <state>/routing/fits.json, one atomic write: per plan key (quota_lib.plan_key: the plan, else unknown-<acct>, never pooled across plans) the pooled 5 h and 7 d fits of claude and codex, plus each Antigravity quota group (keyed by group; gemini-4-hydrogen borrows gemini-4-neon's weight, marked "borrowed"), as {w5, lo5, hi5, w7, lo7, hi7, n} per family (n = intervals of the 5 h fit; a null = no fit in that window); per-plan 7d/5h window ratios k75 ({value, lo, hi, n}); Claude and Codex task rows (usd per family, est5) priced with those plan weights; and own/benchmark cost ratio + task size spread (p80/median), each with n. Ignores --platform, --week, --by-*.

Reads: <state>/usage-log.jsonl, <state>/accounts.json, <config dir>/projects/**/*.jsonl (via quota_lib); --platform codex: its rows and $CODEX_HOME/{sessions,archived_sessions} rollouts; antigravity: its usage-log meter rows and T3 turns (T3_PRICE), no cache. Codex task costs leave auth-dependent free models unpriced without opening auth.json.
Writes: the cache <state>/cache/quota-report/cache.bin (--no-cache rebuilds it); --write-fits: <state>/routing/fits.json.
Default: mutating
"""
import argparse, collections, os, statistics, sys, time
from datetime import datetime, timezone
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config  # noqa: E402
import _paths  # noqa: E402
import quota_lib as q
import quota_pool as qp
from quota_lib import OWN_MIN_N

EXCLUDE_KINDS = {"none": (), "other": ("other",), "both": ("other", "outlier")}  # --exclude -> flag kinds dropped before the refit
MIX_ORDER = ["opus-only", "haiku-only", "plan+haiku", "haiku->opus escalation", "mixed"]  # --by-task summary rows; <family>-only rows follow when present
FITS = "fits.json"  # <state>/routing/: --write-fits output; route.py reads it, quota_sample.py's fit clock reads its "written"
AGY_BORROW = {"gemini-4-hydrogen": "gemini-4-neon"}  # model -> weight source when unfitted (no own spend to fit yet); marked "borrowed"


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--since", default="0", help="epoch seconds or ISO local date/time; earlier rows ignored")
    ap.add_argument("--until", default="", help="epoch seconds or ISO local date/time; later rows ignored (default: none)")
    ap.add_argument("--window", type=int, default=1800, help="interval length in seconds")
    ap.add_argument("--week", action="store_true", help="Claude/Codex: fit 7-day instead of 5-hour; Antigravity always fits both windows")
    ap.add_argument("--lsq", action="store_true", help="also print the old plain least-squares fit (no flagging) for comparison")
    ap.add_argument("--exclude", choices=["none", "other", "both"], default="other", help="flag kinds dropped before the refit: none = Huber only, other = rises mostly unexplained by local spend and above the prediction band (default, q.EXCLUDE), both = also residual outliers")
    ap.add_argument("--variants", action="store_true", help="print all three --exclude variants")
    ap.add_argument("--min-acct", type=int, default=_config.get("delegation-orchestrator", "fit.min_intervals"), help="intervals an account needs for its own fit (default: config key fit.min_intervals)")
    ap.add_argument("--by-task", action="store_true", help="per task (worker Task: line): kind (Kind: line), sessions, $, est 5h/7d per model, plan share, first/last; then the mix summary")
    ap.add_argument("--verbose", action="store_true", help="--by-task: list each task's session ids")
    ap.add_argument("--by-hour", action="store_true", help="per plan: hour-of-day factor on %%/$ with the model mix held fixed (one weight set x one factor per hour), 10-90 %% band, intervals, $; verdict names hours whose simultaneous 80 %% band excludes 1")
    ap.add_argument("--tz", choices=["local", "utc", "pt"], default="local", help="--by-hour: clock of the hour (interval midpoint); pt = America/Los_Angeles (fixed UTC-8 without tzdata)")
    ap.add_argument("--no-cache", action="store_true", help="ignore the cache (<state>/cache/quota-report/cache.bin), recompute everything and replace it; output is the same (claude only)")
    ap.add_argument("--platform", choices=q.PLATFORMS + q.WINDOW_PLATFORMS, default=q.DEFAULT_PLATFORM, help="claude (default), codex, or antigravity (per quota group and window)")
    ap.add_argument("--write-fits", action="store_true", help="write <state>/routing/fits.json: pooled 5 h / 7 d plan fits (Claude, Codex) + Claude and Codex task rows; ignores --platform, --week, --by-*")
    a = ap.parse_args()
    if a.by_task and a.by_hour:
        ap.error("--by-task and --by-hour are separate reports")
    if a.by_task and a.platform != "claude":
        ap.error("--by-task reads Claude transcripts only")
    if a.by_hour and a.platform in q.WINDOW_PLATFORMS:
        ap.error("--by-hour does not support window platforms")
    q.configure(rebuild=a.no_cache)
    since = q.parse_since(a.since)
    until = q.parse_since(a.until) if a.until else float("inf")
    if a.write_fits:
        print(write_fits(a, since, until))
        return
    if a.by_task:
        by_task(a, since, until)
        return
    if a.by_hour:
        by_hour(a, since, until)
        return
    rows = ([r for r in q.load_meters(a.platform, since) if r["t"] <= until] if a.platform in q.WINDOW_PLATFORMS
            else [r for r in q.load_samples(since, platform=a.platform) if r["t"] <= until])
    unp = {}
    spend = {ac: {k: v for k, v in b.items() if k[0] * 60 < until} for ac, b in q.load_spend(since, a.platform, unpriced=unp, local_only=True).items()}
    if a.platform in q.WINDOW_PLATFORMS:
        groups = list(dict.fromkeys([*(g for g, _ in q.T3_GROUPS), *(r["acct"] for r in rows)]))
        fams = q.families(spend)
        print(f"meter rows {len(rows)}, groups {groups}, families {fams}")
        for group in groups:
            b = spend.get(group, {})
            print(f"  group {group}: " + (", ".join(f"{f} ${sum(v for (m, fm), v in b.items() if fm == f):.2f}" for f in fams) or "none"))
        if unp:
            print("  unpriced, left out of $: " + ", ".join(f"{m} {n} responses" for m, n in unp.items()))
        for window, quota in q.WINDOW_QUOTAS.items():
            by = q.intervals_by_acct(rows, spend, quota, a.window)
            for group in groups:
                ivs = by.get(group, [])
                print(f"== {group} ({window} quota): {len(ivs)} intervals")
                fit_print(a, ivs)
        return
    by = q.intervals_by_acct(rows, spend, "7d" if a.week else "5h", a.window)
    fams = q.families(spend)
    print(f"rows {len(rows)}, families {fams}, intervals " + ", ".join(f"{ac} {len(v)}" for ac, v in by.items()))
    for ac, b in spend.items():
        print(f"  acct {ac}: " + ", ".join(f"{f} ${sum(v for (m, fm), v in b.items() if fm == f):.2f}" for f in fams))
    if unp:
        print("  unpriced, left out of $: " + ", ".join(f"{m} {n} responses" for m, n in unp.items()))
    # per account (each its own "other machine" flagging), then pooled = one weight set per plan; the per-account fits test that
    pol = q.policies()
    groups = [(f"acct {ac}", ivs) for ac, ivs in by.items() if len(ivs) >= a.min_acct]
    for key, rs in q.by_plan(rows, pol).items():
        acs = list(dict.fromkeys(r["acct"] for r in rs))
        label = f"pooled plan {key} ({', '.join(map(str, acs))})" if q.plan_of(pol, acs[0]) else f"unknown plan, not pooled: acct {acs[0]}"
        groups.append((label, q.intervals(rs, spend, "7d" if a.week else "5h", a.window)))
    for label, ivs in groups:
        print(f"== {label}: {len(ivs)} intervals")
        fit_print(a, ivs)


def fit_print(a, ivs):
    variants = EXCLUDE_KINDS
    for name in (variants if a.variants else [a.exclude]):
        ex = variants[name]
        res, rms, n, flags, sigma = q.fit(ivs, with_flags=True, exclude=ex)
        if res:
            print(f"robust, exclude={name}: {n} intervals used, rms {rms:.2f}%, sigma {sigma:.2f}%")
        else:
            print(f"no fit: {n} usable intervals")
        if name == (list(variants)[-1] if a.variants else a.exclude):
            for i, (kd, why, _) in sorted(flags.items()):
                t0, t1, x, du = ivs[i]
                print(f"  {'excluded' if kd in ex else 'kept'} {datetime.fromtimestamp(t0):%m-%d %H:%M}-{datetime.fromtimestamp(t1):%H:%M} ${sum(x.values()):.2f} +{du}%: {q.FLAG_REASON[kd]}: {why}")
        for f, (w, lo, hi) in res.items():
            print(f"  {f}: {w:.3f} %/$  (10-90 %: {lo:.3f}..{hi:.3f})  = {dpp(w, lo, hi)}")
    if a.lsq:
        res0, rms0, n0 = q.fit(ivs, robust=False)
        print(f"least squares: {n0} intervals, rms {rms0:.2f}%")
        for f, (w, lo, hi) in res0.items():
            print(f"  {f}: {w:.3f} %/$  (10-90 %: {lo:.3f}..{hi:.3f})  = {dpp(w, lo, hi)}")


def by_hour(a, since, until):
    """--by-hour: per plan (q.by_plan, never pooled across plans), local spend -> intervals -> q.fit_by_hour -> print_by_hour."""
    rows = [r for r in q.load_samples(since, platform=a.platform) if r["t"] <= until]
    spend = {ac: {k: v for k, v in b.items() if k[0] * 60 < until} for ac, b in q.load_spend(since, a.platform, local_only=True).items()}
    tz = {"local": None, "utc": timezone.utc, "pt": q.PACIFIC}[a.tz]
    for key, rs in q.by_plan(rows, q.policies()).items():
        ivs = q.intervals(rs, spend, "7d" if a.week else "5h", a.window)
        hours = [datetime.fromtimestamp((t0 + t1) / 2, tz).hour for t0, t1, _, _ in ivs]
        print(f"== plan {key} ({'7d' if a.week else '5h'} quota, tz {a.tz}): {len(ivs)} intervals")
        print_by_hour(q.fit_by_hour(ivs, hours, exclude=EXCLUDE_KINDS[a.exclude]))


def hour_verdict(hours):
    """fit_by_hour "hours" -> verdict line from the simultaneous 80 % band (all hours at once): hours wholly below 1 (cheaper: less quota per $) or above 1 (dearer)."""
    lo = [h[0] for h in hours if h and h[7] < 1]
    hi = [h[0] for h in hours if h and h[6] > 1]
    if not lo and not hi:
        return "verdict: no hour differs beyond noise (every simultaneous 80 % band includes 1.0)"
    f = lambda hs: ", ".join(f"{h:02d}" for h in hs) or "none"
    return f"verdict (simultaneous 80 % band excludes 1): cheaper than average, more $ per %: {f(lo)}; dearer: {f(hi)}"


def print_by_hour(r):
    """Text of --by-hour for one plan."""
    if not r["w"]:
        print(f"  no fit: {r['n']} usable intervals")
        return
    print(f"  {r['n']} intervals used, sigma {r['sigma']:.2f}%; family weights at the average hour: " + ", ".join(f"{f} {w:.3f} %/$ ({lo:.3f}..{hi:.3f})" for f, (w, lo, hi) in r["w"].items()))
    print("  factor = this hour's %/$ over the spend-weighted average, same model mix; < 1 = more value per $")
    print("  10-90 % = per-hour bootstrap band; simult. = 80 % band holding for all hours at once (24 per-hour bands exclude 1 for ~5 hours by chance alone)")
    print(f"  {'hour':>4}  {'factor':>6}  {'10-90 %':>13}  {'simult. 80 %':>13}  {'n':>4}  {'$':>8}")
    for h in r["hours"]:
        if h:
            print(f"  {h[0]:>4}  {h[1]:>6.2f}  {h[2]:>5.2f}..{h[3]:<6.2f}  {h[6]:>5.2f}..{h[7]:<6.2f}  {h[4]:>4}  {h[5]:>8.2f}")
    print("  " + hour_verdict(r["hours"]))


def by_task(a, since, until):
    """--by-task: per plan, load_usage records of its accounts -> per-task rollup (task_rows) -> text (print_by_task). Weights: the plan's pooled fit of this window, 5h and 7d: a % of one plan's quota is never added to another's."""
    recs, sess = q.load_usage(since)
    recs = [r for r in recs if int(r[0] // 60) * 60 < until]  # main()'s minute filter: the same spend buckets as the pooled fit
    rows = [r for r in q.load_samples(since) if r["t"] <= until]
    pol = q.policies()
    plan_rows, plan_recs = q.by_plan(rows, pol), q.by_plan(recs, pol, lambda r: r[5])
    for key in dict.fromkeys([*plan_rows, *plan_recs]):  # a plan with spend but no sample: $ listed, no weight
        mine = plan_recs.get(key, [])
        spend = q.spend_buckets(q.local_records(mine, sess))
        w = {}
        for quota in ("5h", "7d"):
            res = q.fit(q.intervals(plan_rows.get(key, []), spend, quota, a.window), with_flags=True, exclude=EXCLUDE_KINDS[a.exclude])[0]
            w[quota] = {f: v[0] for f, v in res.items()}
        print(f"== plan {key}")
        tasks, un = task_rows(mine, sess, w["5h"], w["7d"])
        print_by_task(tasks, un, w, a, sum(r[4] for r in mine))


def task_rows(recs, sess, w5, w7):
    """Priced quota_lib usage records + sessions + pooled weights {family: %/$} -> (tasks, untagged).
    tasks: one dict per task name, sorted by total $ then name. by_fam {family: ($, est 5h, est 7d)} with None where no weight; est5 / est7 None when no family has one;
    missing = families whose est is left out; plan = share of $ in Phase: plan sessions; first / last epoch s; kind = its Kind: line (mixed when sessions disagree, None when none); mix; sessions (for --verbose).
    untagged: {sessions (count), usd, worker (count of worker sessions with no task name), worker_usd, remote_usd}: records of sessions without a task
    (manager sessions, worker sessions with no name, remote imports: usage only, no prompts)."""
    grp, un = {}, {"sessions": set(), "usd": 0.0, "remote_usd": 0.0, "worker": set(), "worker_usd": 0.0}
    for t, fam, f, _, c, _ in recs:
        m = sess.get(f, {})
        if m.get("task") is None:
            un["sessions"].add(f)
            un["usd"] += c
            if m.get("machine", q.LOCAL) != q.LOCAL:
                un["remote_usd"] += c
            if m.get("child") or m.get("delegated"):
                un["worker"].add(f)
                un["worker_usd"] += c
            continue
        g = grp.setdefault(m["task"], {"recs": [], "sess": {}, "kinds": set()})
        if m.get("task_kind"):
            g["kinds"].add(m["task_kind"])
        g["recs"].append((t, fam, m.get("phase") == "plan", c))
        s = g["sess"].setdefault(f, {"label": f"{m['parent']}/{m['id']}" if m.get("parent") else m["id"], "phase": m.get("phase"),
                                     "usd": 0.0, "fams": set(), "first": t, "last": t})
        s["usd"] += c
        s["fams"].add(fam)
        s["first"], s["last"] = min(s["first"], t), max(s["last"], t)
    tasks = []
    for name, g in grp.items():
        usd = collections.defaultdict(float)
        for _, fam, _, c in g["recs"]:
            usd[fam] += c
        total = sum(usd.values())
        byf = {f: (u, u * w5[f] if f in w5 else None, u * w7[f] if f in w7 else None) for f, u in usd.items()}
        e5 = [v[1] for v in byf.values() if v[1] is not None]
        e7 = [v[2] for v in byf.values() if v[2] is not None]
        ts = [t for t, *_ in g["recs"]]
        kinds = sorted(g["kinds"])
        tasks.append({"task": name, "kind": kinds[0] if len(kinds) == 1 else "mixed" if kinds else None, "n": len(g["sess"]), "total": total, "by_fam": byf, "est5": sum(e5) if e5 else None, "est7": sum(e7) if e7 else None,
                      "missing": sorted(f for f, v in byf.items() if v[1] is None or v[2] is None),
                      "plan": sum(c for _, _, p, c in g["recs"] if p) / total if total else None, "first": min(ts), "last": max(ts),
                      "mix": mix_of([(t, fam, p) for t, fam, p, _ in g["recs"]]), "sessions": sorted(g["sess"].values(), key=lambda s: s["first"])})
    tasks.sort(key=lambda d: (-d["total"], d["task"]))
    un["sessions"], un["worker"] = len(un["sessions"]), len(un["worker"])
    return tasks, un


def mix_of(items):
    """(t, family, plan) records of one task -> model mix label (rules: module docstring)."""
    fams = {f for _, f, _ in items}
    if len(fams) == 1:
        return f"{next(iter(fams))}-only"
    plan_fams = {f for _, f, p in items if p}
    if plan_fams and plan_fams != {"haiku"} and {f for _, f, p in items if not p} == {"haiku"}:
        return "plan+haiku"
    if fams == {"haiku", "opus"} and min(items)[1] == "haiku":
        return "haiku->opus escalation"
    return "mixed"


def mix_summary(tasks):
    """-> [(mix, n tasks, (median, mean) est 5h, (median, mean) est 7d)]: MIX_ORDER, then other labels; a stat is None when no task of the mix has an estimate."""
    def stats(v):
        return (statistics.median(v), statistics.mean(v)) if v else None
    out = []
    for lab in MIX_ORDER + sorted({d["mix"] for d in tasks} - set(MIX_ORDER)):
        ds = [d for d in tasks if d["mix"] == lab]
        out.append((lab, len(ds), stats([d["est5"] for d in ds if d["est5"] is not None]), stats([d["est7"] for d in ds if d["est7"] is not None])))
    return out


def print_by_task(tasks, un, w, a, total):
    """Text of --by-task. '*' marks an est that leaves out a family's $ (no weight in this window)."""
    pf = lambda v: "n/a" if v is None else f"{v:.2f}"
    fmt = lambda d: ", ".join(f"{f} {v:.3f}" for f, v in sorted(d.items())) or "none"
    print(f"weights %/$ (pooled, exclude={a.exclude}, window {a.window} s): 5h {fmt(w['5h'])}; 7d {fmt(w['7d'])}")
    print("est = $ x weight, in % of the quota window; plan = share of $ in Phase: plan sessions; kind = the brief's Kind: line (mixed = sessions disagree)")
    g = lambda s: "-" if s is None else f"{s[0]:.2f} / {s[1]:.2f}"
    print("mix summary, est per task (median / mean):")
    for lab, n, s5, s7 in mix_summary(tasks):
        print(f"  {lab:<24} {n:>3} tasks   5h {g(s5)}   7d {g(s7)}")
    tagged = sum(d["total"] for d in tasks)
    if total:
        print(f"coverage: tagged ${tagged:.2f} of ${total:.2f} ({tagged / total:.0%} of $); untagged ${un['usd']:.2f} in {un['sessions']} sessions: "
              f"{un['worker']} worker sessions with no task name (${un['worker_usd']:.2f}), the rest manager sessions; remote imports (no prompts) ${un['remote_usd']:.2f}")
    print("not counted: PM review cost (the PM session carries no task; not attributable yet, not estimated)")
    if not tasks:
        print("no task-tagged worker sessions in this window")
    print(f"{'task':<26} {'kind':<10} {'sess':>4}  {'total $':>9}  {'est 5h':>7}  {'est 7d':>7}  {'plan':>4}  {'first..last':<11}  {'mix':<22} models [est 5h, est 7d]")
    star = False
    for d in tasks:
        star = star or bool(d["missing"])
        models = "; ".join(f"{f} ${u:.2f} [5h {pf(e5)} 7d {pf(e7)}]" for f, (u, e5, e7) in sorted(d["by_fam"].items()))
        plan = "-" if d["plan"] is None else f"{d['plan']:.0%}"
        print(f"{d['task']:<26} {(d['kind'] or '-'):<10} {d['n']:>3} sess ${d['total']:>8.2f}  est 5h {pf(d['est5'])}{'*' if d['missing'] else ''}  7d {pf(d['est7'])}  plan {plan:>4}  "
              f"{datetime.fromtimestamp(d['first']):%m-%d %H:%M}..{datetime.fromtimestamp(d['last']):%H:%M}  {d['mix']:<22} {models}")
        for s in d["sessions"] if a.verbose else []:
            print(f"    {s['label']}  phase {s['phase'] or '-'}  ${s['usd']:.2f}  {'/'.join(sorted(s['fams']))}  "
                  f"{datetime.fromtimestamp(s['first']):%m-%d %H:%M}..{datetime.fromtimestamp(s['last']):%H:%M}")
    if star:
        print("* a family with $ but no weight in this window: its $ is left out of that est")


def fits_path(state=None):
    return os.path.join(state or _paths.state_root(), "routing", FITS)


def _num(v):
    return None if v is None else float(v)


def _pack_fits(fits5, n5, fits7):
    """5 h and 7 d fit dicts -> {family: {n, w5, lo5, hi5, w7, lo7, hi7}}; missing window -> null."""
    out = {}
    for f in sorted({*fits5, *fits7}):
        ent = {"n": int(n5)}
        for res, tag in ((fits5, "5"), (fits7, "7")):
            w, lo, hi = res.get(f, (None, None, None))
            ent.update({"w" + tag: _num(w), "lo" + tag: _num(lo), "hi" + tag: _num(hi)})
        out[f] = ent
    return out


def plan_fit(rs, spend, a):
    """One plan's rows -> {family: {w5, lo5, hi5, w7, lo7, hi7, n}}; a family without a fit in one window is null there; n = intervals of the 5 h fit."""
    fits = {}
    for quota in ("5h", "7d"):
        res, _, n = q.fit(q.intervals(rs, spend, quota, a.window), with_flags=True, exclude=EXCLUDE_KINDS[a.exclude])[:3]
        fits[quota] = (res or {}, int(n))
    return _pack_fits(fits["5h"][0], fits["5h"][1], fits["7d"][0])


def window_fits(platform, since, until, a, rows=None):
    """One WINDOW_PLATFORMS platform -> {group: {family: {n, w5, ..., borrowed?}}}; groups without enough intervals stay unfitted."""
    rows = [r for r in q.load_meters(platform, since) if r["t"] <= until] if rows is None else rows
    spend = {ac: {k: v for k, v in b.items() if k[0] * 60 < until} for ac, b in q.load_spend(since, platform, local_only=True).items()}
    groups = list(dict.fromkeys([*(g for g, _ in q.T3_GROUPS), *(r["acct"] for r in rows)]))
    by = {quota: q.intervals_by_acct(rows, spend, quota, a.window) for quota in q.WINDOW_QUOTAS.values()}
    out = {}
    for group in groups:
        fits = {}
        for quota in ("5h", "7d"):
            res, _, n = q.fit(by.get(quota, {}).get(group, []), with_flags=True, exclude=EXCLUDE_KINDS[a.exclude])[:3]
            fits[quota] = (res or {}, int(n))
        ent = _pack_fits(fits["5h"][0], fits["5h"][1], fits["7d"][0])
        for dst, src in AGY_BORROW.items():
            if src in ent and dst not in ent:
                ent[dst] = dict(ent[src], borrowed=src)
        if ent:
            out[group] = ent
    return out


def cost_stats(tasks, state=None):
    """Done routing attempts of current Claude versions joined with fit tasks + benchmark task cost (route_pick.bench_view) -> (ratio, spread) dicts {value, n}.
    Cells = (model_key, effort, kind) with >= OWN_MIN_N distinct done tasks; ratio = median(own_med / bench_usd), spread = median(own_p80 / own_med)."""
    import bench_lib as bl
    import quota_parse
    import route_pick as rp
    import route_log as rl
    mkey = lambda m: quota_parse.family(m) or m  # noqa: E731
    rows, _ = rl.read_rows(state)
    doc, _ = bl.load(state)
    view = rp.bench_view(doc)
    by_task = {}
    for t in tasks:
        by_task.setdefault(t["task"], []).append(t)
    own = collections.defaultdict(list)
    seen = set()
    for att in rl.current_attempts(rows):
        if att["outcome"] != "done" or att["kind"] is None:
            continue
        fam, eff = mkey(att["candidate"]["model"]), att["candidate"]["effort"]
        key = (att["task"], att["kind"], fam, eff)
        if key in seen:
            continue
        seen.add(key)
        hit = [r for r in by_task.get(att["task"], ()) if r["kind"] == att["kind"] and r["usd"].get(fam)]
        if hit:
            own[((fam, eff), att["kind"])].append(hit[0]["usd"][fam])
    ratios, spreads = [], []
    for (cell2, _kind), xs in own.items():
        if len(xs) < OWN_MIN_N:
            continue
        xs.sort()
        med = statistics.median(xs)
        if med <= 0:
            continue
        p80 = xs[min(len(xs) - 1, int(0.8 * len(xs)))]
        spreads.append(p80 / med)
        bench = view["task_cost"].get(cell2)
        if bench and bench[0] > 0:
            ratios.append(med / bench[0])
    ratio = {"value": float(statistics.median(ratios)), "n": len(ratios)} if ratios else {"value": None, "n": 0}
    spread = {"value": float(statistics.median(spreads)), "n": len(spreads)} if spreads else {"value": None, "n": 0}
    return ratio, spread


def write_fits(a, since, until, path=None, state=None):
    """--write-fits: plan fits of every platform + Antigravity groups + per-plan k75 + task rows + cost ratio & spread -> fits.json, one atomic write."""
    pol = q.policies()
    codex_recs, codex_sess, _ = q.codex_usage(since, auth="")
    codex_recs = [r for r in codex_recs if r[4] is not None]
    for meta in codex_sess.values():
        meta.update(q.worker_tags(meta.get("first", "")) if meta.get("child") or meta.get("delegated") else q.NO_TASK)
    plans = {}
    k75 = {}
    for platform in q.PLATFORMS:
        rows = [r for r in q.load_samples(since, platform=platform) if r["t"] <= until]
        source = q.spend_buckets(codex_recs) if platform == "codex" else q.load_spend(since, platform, local_only=True)
        spend = {ac: {k: v for k, v in b.items() if k[0] * 60 < until} for ac, b in source.items()}
        for key, rs in q.by_plan(rows, pol).items():
            plans.setdefault(key, {}).update(plan_fit(rs, spend, a))
            ratio_k = qp.window_ratio(rs, pooled=True)
            if ratio_k is not None:
                k75[key] = ratio_k
    for platform in q.WINDOW_PLATFORMS:
        rows = [r for r in q.load_meters(platform, since) if r["t"] <= until]
        for group, ent in window_fits(platform, since, until, a, rows=rows).items():
            plans.setdefault(group, {}).update(ent)
        k75.update(qp.window_ratio(rows))
    tasks = []
    ref_recs = collections.defaultdict(list)
    for recs, sess in (q.load_usage(since), (codex_recs, codex_sess)):
        recs = [r for r in recs if int(r[0] // 60) * 60 < until]
        for key, mine in q.by_plan(recs, pol, lambda r: r[5]).items():
            ref_recs[key].extend(mine)
            ent = plans.get(key, {})
            rows_t, _ = task_rows(mine, sess, {f: v["w5"] for f, v in ent.items() if v["w5"] is not None}, {f: v["w7"] for f, v in ent.items() if v["w7"] is not None})
            tasks += [{"task": d["task"], "kind": d["kind"], "plan": key, "usd": {f: u for f, (u, _, _) in d["by_fam"].items()}, "est5": d["est5"]} for d in rows_t]
    for platform in q.WINDOW_PLATFORMS:
        for ac, buckets in q.load_spend(since, platform, local_only=True).items():
            ref_recs[ac].extend((0.0, fam, "", (), usd, ac) for (minute, fam), usd in buckets.items() if minute * 60 < until)
    ratio, spread = cost_stats(tasks, state=state)
    path = path or fits_path(state)
    _paths.write_json(path, {"written": int(time.time()), "window": a.window, "plans": plans, "k75": k75, "tasks": tasks, "ratio": ratio, "spread": spread})
    for key in sorted(k75):
        k = k75[key]
        fit = plans.get(key, {})
        fit5 = {f: (ent["w5"], ent["lo5"], ent["hi5"]) for f, ent in fit.items() if ent.get("w5") is not None}
        fit7 = {f: (ent["w7"], ent["lo7"], ent["hi7"]) for f, ent in fit.items() if ent.get("w7") is not None}
        ratio_of = qp.ratio_of(fit5, fit7, qp.ref_model(ref_recs[key]))
        if ratio_of is None or k["value"] <= 0:
            print(f"{key}: k75 {k['value']:.3f} ratio_of 1/R – [–..–]")
            continue
        inv_k = 1 / k["value"]
        outside = inv_k < ratio_of[1] or inv_k > ratio_of[2]
        verdict = f" OUTSIDE (1/k={inv_k:.2f})" if outside else ""
        print(f"{key}: k75 {k['value']:.3f} ratio_of 1/R {ratio_of[0]:.2f} [{ratio_of[1]:.2f}..{ratio_of[2]:.2f}]{verdict}")
    return path


def dpp(w, lo, hi):
    """%/$ fit -> '$/% (1/p90..1/p10), 100 % = $' -- the display form; a bound <= 0 inverts to unbounded."""
    f = lambda v: f"{1 / v:.2f}" if v > 0 else "inf"
    return f"{f(w)} $/% ({f(hi)}..{f(lo)}), 100 % = ${100 / w:.0f}" if w > 0 else "n/a $/%"


if __name__ == "__main__":
    main()
