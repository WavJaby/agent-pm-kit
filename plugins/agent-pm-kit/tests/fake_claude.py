"""Fake Claude CLI for usage_refresh.py --selftest: answers one get_usage control request as <config dir>/fake.json says ({"mode": ...}; no file = reply).

Modes: reply, scoped, no-window, error (exit 1), changed (a reply without rate_limits), hang, reply-hang (replies, then hangs), orphan (replies, exits, a grandchild keeps stdout).
Writes {cfg, argv, cwd} of every call to its own file in $FAKE_CLAUDE_CALLS.
Reads: <config dir>/fake.json, stdin
Default: mutating
"""
import json, os, subprocess, sys, time

HANG_S = 60  # far above any --timeout of the selftest
cfg = os.environ.get("CLAUDE_CONFIG_DIR")
with open(os.path.join(os.environ["FAKE_CLAUDE_CALLS"], f"{time.time_ns()}-{os.getpid()}.json"), "x") as f:  # a file each: parallel appends lose lines on Windows
    json.dump({"cfg": cfg, "argv": sys.argv[1:], "cwd": os.getcwd()}, f)
try:
    with open(os.path.join(cfg or os.path.join(os.path.expanduser("~"), ".claude"), "fake.json")) as f:
        mode = json.load(f)["mode"]
except FileNotFoundError:
    mode = "reply"
req = json.loads(sys.stdin.readline())
if mode == "error" or req.get("request", {}).get("subtype") != "get_usage":
    sys.exit(1)
if mode == "hang":
    time.sleep(HANG_S)
    sys.exit(0)
limits = {"five_hour": {"utilization": 12, "resets_at": "2033-05-18T04:33:20.000000+00:00"}, "seven_day": {"utilization": 34, "resets_at": "2033-05-19T03:33:20Z"}}
if mode == "scoped":
    limits["model_scoped"] = [{"display_name": "Fable", "utilization": 9}]
    limits["weekly_scoped_shares"] = [{"limit_index": 0, "used_percent_of_weekly": 5, "allowance_percent_of_weekly": 50}]
if mode == "no-window":
    limits = {"five_hour": None, "seven_day": {"utilization": 0, "resets_at": None}}
body = {} if mode == "changed" else {"rate_limits": limits}
print(json.dumps({"type": "system", "subtype": "init"}))
print(json.dumps({"type": "control_response", "response": {"subtype": "success", "request_id": req["request_id"], "response": body}}), flush=True)
if mode == "reply-hang":
    time.sleep(HANG_S)
if mode == "orphan":  # exits now; the grandchild keeps the stdout the caller reads
    g = subprocess.Popen([sys.executable, "-c", f"import time; time.sleep({HANG_S})"])
    with open(os.path.join(os.path.dirname(os.environ["FAKE_CLAUDE_CALLS"]), "orphan.pid"), "w") as f:
        f.write(str(g.pid))
