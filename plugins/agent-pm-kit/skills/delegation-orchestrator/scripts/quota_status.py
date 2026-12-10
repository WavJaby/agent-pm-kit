# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Per-account quota state: first | open | closed <why>, room, left %, time-left %, used5, the 7 d and 5 h reset times.

One line per account of --platform (default claude). Figures come from route.account_rows, i.e. route_pick.account_row, the same
function route.py rank uses for an account with no good-enough cell: room and closing reasons have one formula.
  state     = first (policy burn / unlimited: filled first) | open | closed <why>: stop, stale <N> m, 7d full, 5h full, 5h (open dispatches
              past 100 on the 5 h window), no open cell (rank only)
  room      = (100 - used7 - running7) / time-left %: 1 = on the even share of the week, below 1 = ahead (route.room_min is the pace hook's line)
  left %    = 100 - used7; time-left % = share of the 7 d window left; used5 = the 5 h window's used %
  7d / 5h reset = the reset time in force (a manager's early 7 d reset counts); "-" when none
  stop without an end ends when room is back at 1 (quota_lib.stop_even: the sampler's even-share check, applied in route.build_accounts)
  Accounts are rows of the usage log: Claude and Codex accounts (acct = hash), Antigravity quota groups (acct = group).
  --json   = one object per account and quota group (--platform's only, else every platform): route_pick.account_row fields + platform, state.
Exit 1 when no account has a reading.
Reads: <state>/usage-log.jsonl, <state>/accounts.json, <state>/routing (log, fits, benchmarks), delegation-orchestrator config (route.*)
Default: read-only
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import quota_lib as q  # noqa: E402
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


def line(r):
    """One account: '<acct> [<name>, <t3_provider>] <state> room <r> left <l> % time-left <t> % used5 <u> 7d reset <when> 5h reset <when>'."""
    lbl = f" [{r['name'] or '-'}, {r['t3_provider']}]" if r["t3_provider"] else (f" [{r['name']}]" if r["name"] else "")
    room = "-" if r["room"] is None else f"{r['room']:.2f}"
    return (f"{r['acct']}{lbl} {r['state']} room {room} left {_num(r['left_pct'])} % time-left {_num(r['time_left_pct'])} % "
            f"used5 {_num(r['used5'])} 7d reset {_when(r['reset7'])} 5h reset {_when(r['reset5'])}")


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
    if not rows and not os.path.exists(q.LOG):  # no sampler has written the log; stderr only (pace reads stdout)
        print(f"no usage log at {q.LOG}: the usage-sample job has not written one; set it up (setup SKILL step 7)", file=sys.stderr)
    return 0 if rows else 1


if __name__ == "__main__":
    sys.exit(main())
