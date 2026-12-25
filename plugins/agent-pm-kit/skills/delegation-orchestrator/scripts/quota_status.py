# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Per-account quota state, clamped room, live used5/used7, burn rates, 7d target and resets.

One line per account of --platform (default claude). Figures come from route.account_rows, i.e. route_pick.account_row, the same function route.py rank uses for an account with no good-enough cell: room and closing reasons have one formula.
  state     = first (policy burn / unlimited: filled first) | open | closed <why>: stop, stale <N> m, 7d full, 5h full, 5h (open dispatches past 100 on the 5 h window), no open cell (rank only)
  room      = (min(left7, cap7) - running7) / time-left % (unclamped when cap7 is None): 1 = on the even share of the week, below 1 = ahead (route.room_min is the pace hook's line)
  left %    = 100 - used7 (live estimate); time-left % = share of the 7 d window left
  used5 / used7 = <meter> (~<est>) when a live fractional estimate exists, else <meter> (used5 "-" when absent)
  r5 / r7   = trailing 5 h (60 min) and 7 d (24 h) meter rates (%/h), from the last reset or refill (redeemed bank) on, "-" until the readings since span enough time; projection uses max(r5, r7 / k), where k is the 7d/5h ratio
  now7      = P / T (%/h); target = left7 / T (%/h); clamp = min(left7, cap7) / T (%/h)
  at-reset = min(100, used7 + P); full = when used7 + cumulative projected use reaches 100 before reset, with each 5 h window capped at 100; optional tag surplus | bind5
  7d / 5h reset = the reset time in force: an early 7 d reset (the manager's --reset-at, else bank-derived, quota_lib.reset_plan) counts, then "(provider <when>)" shows the provider's own; "-" when none
  bank <n> redeem <when> (expires <when>) = n banked resets count in this window: redeem the earliest-expiring at <when> (the early 7 d reset), "redeem now" once 7 d use is full; none counted or a manual reset_at in force -> absent
  stop without an end: closed stop until the sampler ends it at the even rate (quota_lib.end_at_even_rate)
  Accounts are rows of the usage log: Claude and Codex accounts (acct = hash), Antigravity quota groups (acct = group).
  --json    = one object per account and quota group (--platform's only, else every platform): route_pick.account_row fields + platform, state
    Fields include used5/used7 live estimates, meter5, meter7, err5, err7, k, k_n, r5, r7_24h, now7, target7, clamp7, cap7, at_reset7, full_at7, surplus, bind5,
    reset7 (in force), reset7_provider, bank ({reset_at, n, expires, now, spent} = quota_lib.bank_plan, or null).
Last line, only when the sample job's last %/$ fit failed and fits.json is no newer: `fits.json ...` with the reason and the repair (route.fits_note; not in --json).
Exit 1 when no account has a reading.
Reads: <state>/usage-log.jsonl, <state>/accounts.json, <state>/routing (log, fits, benchmarks), <state>/cache/quota-sample/fit.log, delegation-orchestrator config (route.*); once <state>/routing/fits.json holds a plan fit also the transcripts (<config dir>/projects/**/*.jsonl, Codex rollouts) for the live estimates
Writes: the transcript cache <state>/cache/quota-report/cache.bin, updated by that spend load
Default: mutating
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import quota_lib as q  # noqa: E402
import quota_pool as qp  # noqa: E402
import route  # noqa: E402
import route_pick as rp  # noqa: E402


def state_of(r):
    """route_pick.account_row -> 'closed <why>' | 'first' | 'open'."""
    if r["closed"]:
        return f"closed {r['closed']}"
    return "first" if r["first"] else "open"


def statuses(platform=None, now=None, root=None):
    """Account rows of one platform (None = every platform), each with platform and state."""
    out = []
    for r in route.account_rows(root, now):
        plat = rp.PLATFORM_OF[r["harness"]]
        if platform is None or plat == platform:
            out.append({**r, "platform": plat, "state": state_of(r)})
    return out


def _num(v, p=0):
    return "-" if v is None else f"{v:.{p}f}"


def _when(t):
    return "-" if t is None else f"{datetime.fromtimestamp(t):%m-%d %H:%M}"


def _used(est, meter, err):
    if est is None:
        return "-"
    if meter is not None and err is not None and 0 < err < qp.METER_ERR:
        return f"{meter:.0f} (~{est:.1f})"
    return f"{est:.0f}"


def _reset7(r):
    """'7d reset <in force>[ (provider <own>)][ bank <n> redeem <when>|now (expires <when>)]'."""
    s = f"7d reset {_when(r['reset7'])}"
    prov = r.get("reset7_provider")
    if prov is not None and r["reset7"] is not None and not q.same_window(prov, r["reset7"]):
        s += f" (provider {_when(prov)})"
    b = r.get("bank")
    if b:
        s += f" bank {b['n']} redeem {'now' if b['now'] else _when(b['reset_at'])} (expires {_when(b['expires'])})"
    return s


def line(r):
    """One account: '<acct> [<name>, <t3_provider>] <state> room <r> left <l> % time-left <t> % used5 <m>[ (~<e>)] used7 <m>[ (~<e>)] r5 <x> %/h r7 <24h> %/h now7 <x> %/h target <t> %/h clamp <c> %/h at-reset <total> % full <MM-DD HH:MM>|- [surplus|bind5] 7d reset <when>[ (provider <when>)][ bank ...] 5h reset <when>'."""
    lbl = f" [{r['name'] or '-'}, {r['t3_provider']}]" if r["t3_provider"] else (f" [{r['name']}]" if r["name"] else "")
    room = "-" if r["room"] is None else f"{r['room']:.2f}"
    u5 = _used(r.get("used5"), r.get("meter5"), r.get("err5"))
    u7 = _used(r.get("used7"), r.get("meter7"), r.get("err7"))
    flag = " bind5" if r.get("bind5") else (" surplus" if r.get("surplus") else "")
    return (f"{r['acct']}{lbl} {r['state']} room {room} left {_num(r['left_pct'])} % time-left {_num(r['time_left_pct'])} % "
            f"used5 {u5} used7 {u7} r5 {_num(r.get('r5'), 1)} %/h r7 {_num(r.get('r7_24h'), 2)} %/h "
            f"now7 {_num(r.get('now7'), 2)} %/h target {_num(r.get('target7'), 2)} %/h clamp {_num(r.get('clamp7'), 2)} %/h "
            f"at-reset {_num(r.get('at_reset7'))} % full {_when(r.get('full_at7'))}{flag} {_reset7(r)} 5h reset {_when(r['reset5'])}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--platform", choices=list(q.PLATFORMS + q.WINDOW_PLATFORMS), default=None, help=f"accounts of this platform (default {q.DEFAULT_PLATFORM}; --json: every platform)")
    ap.add_argument("--json", action="store_true", help="JSON list, one object per account / quota group (fields: module docstring)")
    a = ap.parse_args()
    rows = statuses(a.platform or (None if a.json else q.DEFAULT_PLATFORM), time.time())
    if a.json:
        print(json.dumps(rows, indent=1))
    else:
        for r in rows:
            print(line(r))
        if note := route.failed_fit_note():
            print(note)
    if not rows and not os.path.exists(q.LOG):  # no sampler has written the log; stderr only (pace reads stdout)
        print(f"no usage log at {q.LOG}: the usage-sample job has not written one; set it up (setup SKILL step 7)", file=sys.stderr)
    return 0 if rows else 1


if __name__ == "__main__":
    sys.exit(main())
