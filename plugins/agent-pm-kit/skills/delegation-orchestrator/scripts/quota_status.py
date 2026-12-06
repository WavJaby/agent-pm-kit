# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Per-account quota verdict: used %, forecasts, SKILL.md §2 mode with the §2.1 policy applied.

Per account: plan (accounts.json, else unknown), policy, used5 / used7, the week's linear share, the report's forecast (same function and windows), the mode.

Reads <state>/usage-log.jsonl (the sampler writes it every minute) and accounts.json; never polls. Claude and Codex accounts, Antigravity quota groups (acct = group); a reading older than --stale minutes is flagged.
  rate    = used7 rise per hour over the report's 7 d window (RATE_S, 24 h; shorter while the week is younger), from quota_pool.forecast
  need    = (100 - used7) / hours to the 7 d reset; ratio = rate / need
  rate5, need5, ratio5 = the same for the 5 h window (RATE_S 5h = 1 h); early5 = hours the 5 h forecast runs out before its reset (forecast 5h state out), the number its forecast line prints
  linear  = 100 x hours elapsed since the 7 d window began / 168; ahead = used7 - linear (points)
  table   = first matching §2 row: Stop (used5 or used7 = 100), Hold5h (early5 >= mode.hold5h_early_h), Savings (ratio > mode.savings_ratio or ahead >= mode.ahead_max_pts), Sprint (ahead <= -mode.ahead_max_pts, also without a rate; ratio < mode.sprint_ratio; reset clause),
            keep (no 7 d rate yet, |ahead| < mode.ahead_max_pts), Normal. Thresholds = config keys mode.* (tools/config.py show).
  reset_at = the manager's early 7 d reset (tools/config.py accounts --reset-at): while in force, need, ratio, linear and ahead count toward it (linear over the provider window's start .. reset_at); gone once it passes (its end at a window reset: the sampler removes it from accounts.json).
  mode    = table with the policy applied (§2.1): pace = table; burn = Sprint unless Stop or Hold5h; unlimited = Sprint unless Stop (Hold5h ignored); stop = Stop on every row, until its even rate (ahead <= 0 -> pace). Unknown policy = table, as pace.
  line    = "<acct> [<name>, <t3_provider>] <mode> (<why>) plan P policy P: ..."; mode differs from table -> why = "<policy>; table <row>: <its why>". acct + mode are what the pace hook reads.
  label   = account NAME (tools/accounts.py list) + accounts.json t3_provider, the two names routing uses beside the hash; an unknown one is left out ("[name]", "[-, provider]"), no label when both are.
  The end-of-week burst (§2.1) is not applied here.
  price   = the budget's place in route.py's account order (lambda = price / C_REF): burn / unlimited -> 0; else scarcity max(ratio, ratio5) clamped to the applied mode's band:
            Sprint [0, mode.sprint_ratio], Normal / keep [mode.sprint_ratio, mode.savings_ratio], Savings [mode.savings_ratio, inf) -> burn / unlimited, then Sprint, then Normal, Savings last;
            no rate: Sprint its top, Savings its floor, Normal / keep none (route.py reads it as 1, on pace). gate = Stop / Hold5h (applied mode) or a stale reading: no price, the budget's candidates are dropped.
  --json  = one object per account and quota group of every platform (or --platform's only): the figures above + platform, acct, name, policy, plan, price, gate, age_min, stale, t3_provider.
  forecast lines: "  forecast <5h|7d> <state>: <verdict>"; state = quota_report.meter_state code (unstarted | expired | full | short | idle | lasts | out), the field a reader keys on; verdict = quota_report text, English.
Exit 1 when no account has a reading.

Reads: <state>/usage-log.jsonl, <state>/accounts.json, delegation-orchestrator config (mode.*)
Default: read-only
"""
import argparse
import json
import math
import os
import sys
import time
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config
import quota_lib as q
import quota_pool as qpool
import quota_report as qr

WEEK_H = q.WINDOW_S["7d"] / 3600


def table(used5, used7, ratio, ahead, left_h, early5, cfg=None, falling=False):
    """First matching row of SKILL.md §2 -> (name, why). cfg = the skill's effective config (mode.* keys); None reads it. falling = the 7 d rate is negative (a reading went down): keep, said so."""
    c = cfg or _config.effective("delegation-orchestrator")
    sav, spr, ahead_max, reset_h, left_pct, early_max = (c[k] for k in ("mode.savings_ratio", "mode.sprint_ratio", "mode.ahead_max_pts", "mode.sprint_reset_h", "mode.sprint_left_pct", "mode.hold5h_early_h"))
    if (used5 or 0) >= 100 or used7 >= 100:  # the account's real limits, not a tunable
        return "Stop", f"used5 {used5} used7 {used7}"
    if early5 is not None and early5 >= early_max:
        return "Hold5h", f"5h runs out {early5:.1f} h before its reset >= {early_max} h"
    if ratio is not None and ratio > sav:
        return "Savings", f"ratio {ratio:.2f} > {sav}"
    if ahead is not None and ahead >= ahead_max:
        return "Savings", f"ahead {ahead:+.1f} >= {ahead_max}"
    if ahead is not None and ahead <= -ahead_max:  # mirror of the Savings ahead clause; holds without a rate (a week far behind after an early reset)
        return "Sprint", f"ahead {ahead:+.1f} <= -{ahead_max}"
    if ratio is None:
        return "keep", ("falling: used7 went down, no rate" if falling else "no rate yet")
    if ratio < spr:
        return "Sprint", f"ratio {ratio:.2f} < {spr}"
    if left_h <= reset_h and 100 - used7 >= left_pct:
        return "Sprint", f"reset within {reset_h} h with >= {left_pct} % left"
    return "Normal", f"ratio {ratio:.2f}"


def apply_policy(policy, row):
    """§2.1 policy over the table row -> (name, why). stop = Stop on every row; Stop holds for every policy, Hold5h for all but unlimited; pace and an unknown policy = the table."""
    name, why = row
    if policy == "stop":
        return "Stop", f"stop; table {name}: {why}"
    keep = {"unlimited": ("Stop",), "burn": ("Stop", "Hold5h")}.get(policy)
    if keep is None or name in keep or name == "Sprint":
        return row
    return "Sprint", f"{policy}; table {name}: {why}"


def per_hour(fc, now):
    """rate, need (%/h), ratio and hours to reset of one forecast row; None where not defined. A negative rate (a reading went down) keeps its sign; its ratio is None."""
    if not fc:
        return None, None, None, None
    left = (fc["reset"] - now) / 3600 if fc["reset"] else None
    need = (100 - fc["used"]) / max(left, 0.1) if left is not None else None
    rate = fc["rate"]
    return rate, need, (rate / need if rate is not None and rate >= 0 and need else None), left


def account(fc5, fc7, now, policy="pace", cfg=None, reset_at=None, even=False):
    """One account's figures from its two forecast rows; mode = table row with policy applied. reset_at (epoch s, in force) replaces the 7 d reset: need, ratio and the even share are measured toward it.
    even (policy_end "even" stop): ends at ahead <= 0 -> pace. "policy" in the result is the policy in force."""
    used7 = fc7["used"]
    linear = q.even_share(fc7["reset"], now, reset_at)
    if reset_at is not None and fc7["reset"] is not None:
        fc7 = {**fc7, "reset": reset_at}
    rate, need, ratio, left = per_hour(fc7, now)
    rate5, need5, ratio5, left5 = per_hour(fc5, now)
    ahead = used7 - linear if linear is not None else None
    if even and policy == "stop" and ahead is not None and ahead <= 0:
        policy = "pace"  # used7 back at its even rate: the stop has ended (SKILL.md §2.1)
    early5 = (fc5["reset"] - fc5["out"]) / 3600 if fc5 and qr.meter_state(fc5, now) == "out" and fc5["reset"] else None  # the 5h forecast line's own number; expired / no reset -> none
    used5 = fc5["used"] if fc5 else None
    row = table(used5, used7, ratio, ahead, left if left is not None else WEEK_H, early5, cfg, falling=rate is not None and rate < 0)
    name, why = apply_policy(policy, row)
    return {"used5": used5, "used7": used7, "linear": linear, "ahead": ahead, "left": left, "need": need, "rate": rate, "ratio": ratio,
            "rate5": rate5, "need5": need5, "ratio5": ratio5, "left5": left5, "early5": early5, "table": row[0], "policy": policy, "mode": name, "why": why}


def band(mode, cfg=None):
    """Price band (lo, hi) of an applied mode: Sprint [0, mode.sprint_ratio], Savings [mode.savings_ratio, inf), others (Normal, keep) between. The mode's own row boundaries,
    so the account order is the modes' order (Sprint before Normal before Savings) and scarcity only orders accounts inside one mode."""
    c = cfg or _config.effective("delegation-orchestrator")
    spr, sav = c["mode.sprint_ratio"], c["mode.savings_ratio"]
    return {"Sprint": (0.0, spr), "Savings": (sav, math.inf)}.get(mode, (spr, sav))


def price(s, policy, cfg=None):
    """-> (price, gate) of one account's figures (module docstring): gate = applied mode Stop / Hold5h, else None with the price.
    burn / unlimited -> 0 (first). Else scarcity max(ratio, ratio5) clamped to the applied mode's band(); no rate -> the band edge nearest on-pace (Sprint: its top, Savings: its floor),
    None in Normal / keep (route.py reads it as 1, on pace)."""
    if s["mode"] in ("Stop", "Hold5h"):
        return None, s["mode"]
    if policy in ("burn", "unlimited"):
        return 0.0, None
    lo, hi = band(s["mode"], cfg)
    vals = [v for v in (s["ratio"], s["ratio5"]) if v is not None]
    if not vals:
        return {"Sprint": hi, "Savings": lo}.get(s["mode"]), None
    return min(max(max(vals), lo), hi), None


def stale_default(platform):
    """Minutes after which a reading is stale: the platform's sampler cadence (quota_sample.PLATFORMS) + 2, at least 5. One home for the cadence: a 300 s sampler must not read STALE for part of every cycle."""
    import quota_sample
    return max(5.0, quota_sample.PLATFORMS.get(platform, {}).get("cadence_s", 60) / 60 + 2)


def statuses(platform, now, stale=None, cfg=None, log=None):
    """-> one dict per account (antigravity: per quota group) of platform with a 7 d reading: account() figures + platform, acct, name, policy, plan, price, gate, age_min, stale, t3_provider, fc."""
    stale = stale_default(platform) if stale is None else stale
    log = log or q.LOG
    if not os.path.exists(log):  # no sampler yet: no reading
        return []
    rows = q.load_meters(platform, now - 8 * 86400, log=log)
    pol = q.policies()
    by = {}
    for f in qpool.forecasts(rows, qpool.accounts(rows), qr.RATE_S):
        by.setdefault(f["acct"], {})[f["quota"]] = f
    out = []
    for ac, fc in by.items():
        if "7d" not in fc:
            continue
        policy = q.policy_of(pol, ac, now)
        ra = q.reset_at_of(pol, ac, now)
        s = account(fc.get("5h"), fc["7d"], now, policy, cfg, ra, even=q.stop_even(pol, ac))
        policy = s["policy"]  # a stop at its even rate reads pace
        age = (now - fc["7d"]["t"]) / 60
        pr, gate = price(s, policy, cfg)
        if gate is None and age > stale:
            gate = f"stale reading {age:.0f} min"
        out.append({**s, "platform": platform, "acct": ac, "name": q.name_of(ac), "policy": policy, "plan": q.plan_of(pol, ac), "price": pr, "gate": gate, "age_min": round(age, 1),
                    "stale": age > stale, "t3_provider": (pol.get(ac) or {}).get("t3_provider"), "fc": fc,
                    "reset_at": ra})
    return out


def label(s):
    """" [name, provider]" beside the hash; unknown parts left out (never guessed), "" when both are."""
    if s["t3_provider"]:
        return f" [{s['name'] or '-'}, {s['t3_provider']}]"
    return f" [{s['name']}]" if s["name"] else ""


def print_text(sts, now):
    n = lambda v, p=1: "-" if v is None else f"{v:.{p}f}"  # noqa: E731
    for s in sts:
        ac, fc = s["acct"], s["fc"]
        print(f"{ac or '?'}{label(s)} {s['mode']} ({s['why']}) plan {s['plan'] or 'unknown'} policy {s['policy']}: used5 {'-' if s['used5'] is None else s['used5']} used7 {s['used7']} linear {n(s['linear'])} ahead {'-' if s['ahead'] is None else format(s['ahead'], '+.1f')}; "
              f"rate {n(s['rate'], 2)} need {n(s['need'], 2)} %/h ratio {n(s['ratio'], 2)}; 7d reset in {n(s['left'])} h; "
              f"rate5 {n(s['rate5'], 2)} need5 {n(s['need5'], 2)} %/h ratio5 {n(s['ratio5'], 2)}; 5h reset in {n(s['left5'])} h"
              + (f"; reset_at {datetime.fromtimestamp(s['reset_at']):%m-%d %H:%M}" if s["reset_at"] else "")
              + (f"; STALE reading {s['age_min']:.0f} min old" if s["stale"] else ""))
        for qq in ("5h", "7d"):
            if qq in fc:
                f = fc[qq]
                at = f" ({datetime.fromtimestamp(f['out']):%m-%d %H:%M})" if f["status"] == "out" else ""
                print(f"  forecast {qq} {qr.meter_state(f, now)}: {qr.fc_verdict(f, now)}{at}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--platform", choices=list(q.PLATFORMS + q.WINDOW_PLATFORMS), default=None, help=f"accounts of this platform (default {q.DEFAULT_PLATFORM}; --json: every platform)")
    ap.add_argument("--stale", type=float, default=None, metavar="MIN",
                    help="flag a reading older than this many minutes (default: the platform's sampler cadence in quota_sample.PLATFORMS + 2, at least 5)")
    ap.add_argument("--json", action="store_true", help="JSON list, one object per account / quota group (fields: module docstring)")
    a = ap.parse_args()
    now = time.time()
    plats = [a.platform] if a.platform else list(q.PLATFORMS + q.WINDOW_PLATFORMS) if a.json else [q.DEFAULT_PLATFORM]
    sts = [s for p in plats for s in statuses(p, now, a.stale)]
    if a.json:
        print(json.dumps([{k: v for k, v in s.items() if k != "fc"} for s in sts], indent=1))
    else:
        print_text(sts, now)
    if not sts and not os.path.exists(q.LOG):  # no sampler has written the log; stderr only (pace reads stdout)
        print(f"no usage log at {q.LOG}: the usage-sample job has not written one; set it up (setup SKILL step 7)", file=sys.stderr)
    return 0 if sts else 1


if __name__ == "__main__":
    sys.exit(main())
