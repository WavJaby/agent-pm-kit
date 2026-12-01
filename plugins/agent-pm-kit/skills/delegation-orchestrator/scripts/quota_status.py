# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Per-account quota verdict for the PM: used %, linear share, forecast and SKILL.md §2 mode.

Per account: plan (accounts.json, else unknown), used5 / used7, the week's linear share, the report's forecast (same function and windows), the mode.

Reads <state>/usage-log.jsonl (the sampler writes it every minute) and accounts.json; never polls. Claude and Codex accounts, Antigravity quota groups (acct = group); a reading older than --stale minutes is flagged.
  rate    = used7 rise per hour over the report's 7 d window (RATE_S, 24 h; shorter while the week is younger), from quota_pool.forecast
  need    = (100 - used7) / hours to the 7 d reset; ratio = rate / need
  linear  = 100 x hours elapsed since the 7 d window began / 168; ahead = used7 - linear (points)
  mode    = first matching row of SKILL.md §2: Stop, Savings, Sprint, Normal; thresholds = config keys mode.* (tools/config.py show). The end-of-week burst and the burn / catch-up policies are not applied here: the policy is printed, the PM applies §2.1.
  forecast lines: "  forecast <5h|7d> <state>: <verdict>"; state = quota_report.meter_state code (unstarted | expired | full | short | idle | lasts | out), the field a reader keys on; verdict = quota_report text, English.
Exit 1 when no account has a reading.

Reads: <state>/usage-log.jsonl, <state>/accounts.json, delegation-orchestrator config (mode.*)
Default: read-only
"""
import argparse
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


def mode(used5, used7, ratio, ahead, left_h, cfg=None):
    """First matching row of SKILL.md §2 -> (name, why). cfg = the skill's effective config (mode.* keys); None reads it."""
    c = cfg or _config.effective("delegation-orchestrator")
    sav, spr, ahead_max, reset_h, left_pct = (c[k] for k in ("mode.savings_ratio", "mode.sprint_ratio", "mode.ahead_max_pts", "mode.sprint_reset_h", "mode.sprint_left_pct"))
    if (used5 or 0) >= 100 or used7 >= 100:  # the account's real limits, not a tunable
        return "Stop", f"used5 {used5} used7 {used7}"
    if ratio is not None and ratio > sav:
        return "Savings", f"ratio {ratio:.2f} > {sav}"
    if ahead is not None and ahead >= ahead_max:
        return "Savings", f"ahead {ahead:+.1f} >= {ahead_max}"
    if ratio is None:
        return "keep", "no rate yet"
    if ratio < spr:
        return "Sprint", f"ratio {ratio:.2f} < {spr}"
    if left_h <= reset_h and 100 - used7 >= left_pct:
        return "Sprint", f"reset within {reset_h} h with >= {left_pct} % left"
    return "Normal", f"ratio {ratio:.2f}"


def account(fc5, fc7, now):
    """One account's figures from its two forecast rows."""
    used7, reset = fc7["used"], fc7["reset"]
    left = (reset - now) / 3600 if reset else None
    need = (100 - used7) / max(left, 0.1) if left is not None else None
    linear = q.linear_pct("7d", reset, now)
    ahead = used7 - linear if linear is not None else None
    rate = fc7["rate"]
    if rate is not None and rate < 0:
        rate = None
    ratio = rate / need if rate is not None and need else None
    name, why = mode(fc5["used"] if fc5 else None, used7, ratio, ahead, left if left is not None else WEEK_H)
    return {"used5": fc5["used"] if fc5 else None, "used7": used7, "linear": linear, "ahead": ahead, "left": left, "need": need, "rate": rate, "ratio": ratio, "mode": name, "why": why}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--platform", choices=list(q.PLATFORMS + q.WINDOW_PLATFORMS), default=q.DEFAULT_PLATFORM, help="accounts of this platform (default %(default)s)")
    ap.add_argument("--stale", type=float, default=None, metavar="MIN",
                    help="flag a reading older than this many minutes (default: the platform's sampler cadence in quota_sample.PLATFORMS + 2, at least 5)")
    a = ap.parse_args()
    if a.stale is None:  # one home for the cadence: a 300 s sampler must not read STALE for part of every cycle
        import quota_sample
        a.stale = max(5.0, quota_sample.PLATFORMS.get(a.platform, {}).get("cadence_s", 60) / 60 + 2)
    now = time.time()
    rows = q.load_meters(a.platform, now - 8 * 86400)  # antigravity: one "account" per quota group
    pol = q.policies()
    by = {}
    for f in qpool.forecasts(rows, qpool.accounts(rows), qr.RATE_S):
        by.setdefault(f["acct"], {})[f["quota"]] = f
    n = lambda v, p=1: "-" if v is None else f"{v:.{p}f}"
    shown = 0
    for ac, fc in by.items():
        if "7d" not in fc:
            continue
        shown += 1
        s = account(fc.get("5h"), fc["7d"], now)
        age = (now - fc["7d"]["t"]) / 60
        print(f"{ac or '?'} {s['mode']} ({s['why']}) plan {q.plan_of(pol, ac) or 'unknown'} policy {q.policy_of(pol, ac)}: used5 {s['used5']} used7 {s['used7']} linear {n(s['linear'])} ahead {'-' if s['ahead'] is None else format(s['ahead'], '+.1f')}; "
              f"rate {n(s['rate'], 2)} need {n(s['need'], 2)} %/h ratio {n(s['ratio'], 2)}; 7d reset in {n(s['left'])} h"
              + (f"; STALE reading {age:.0f} min old" if age > a.stale else ""))
        for qq in ("5h", "7d"):
            if qq in fc:
                f = fc[qq]
                at = f" ({datetime.fromtimestamp(f['out']):%m-%d %H:%M})" if f["status"] == "out" else ""
                print(f"  forecast {qq} {qr.meter_state(f, now)}: {qr.fc_verdict(f, now)}{at}")
        tp = (pol.get(ac) or {}).get("t3_provider")
        if tp:
            print(f"  t3_provider {tp}")
    return 0 if shown else 1


if __name__ == "__main__":
    sys.exit(main())
