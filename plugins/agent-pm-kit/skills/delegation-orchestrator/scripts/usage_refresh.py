#!/usr/bin/env python
"""Prints an account's current 5h / 7d quota use as JSON and logs it.

Fresh = <config dir>/usage-now.json with both windows read within --max-age s (the statusLine writes it too, each window with its own written_at). Else, or with --force: polls the CLI's get_usage control request
(`claude -p` stream-json: account-level, no model call, the CLI owns token refresh) and rewrites usage-now.json with source get_usage. A failed poll leaves usage-now.json as is and exits 1.
Every reading is appended to the usage log, at most one row per --log-every s and account, or when the 7 d reset moved. Row: t, used7, reset, used5, reset5, acct; with model-scoped limits also scoped {model: use of its own cap} and scoped_w.
--all-accounts: every config dir lib/account.mjs finds, polled in parallel -> one object {acct: {cfg, policy, t3_provider, five_hour, ...}}. A failed dir carries "error" and is not polled again for BACKOFF_S.
Exit 1 if an account's poll failed in this run; a dir with neither an OAuth record nor an earlier success is no known account: its error is listed, the exit code stays 0.
A reading of a dir without an account key is printed but not logged: readers take a row without acct as another account's.

Reads: <config dir>/usage-now.json, <state>/{accounts,tools}.json, the usage log's tail, <state>/cache/usage-refresh/polls.json
Default: mutating
"""
import argparse, json, os, signal, sys, tempfile, threading, time
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths
import quota_lib as q

REQUEST = json.dumps({"type": "control_request", "request_id": "usage-refresh", "request": {"subtype": "get_usage", "skip_behaviors": True}}) + "\n"
# --setting-sources project + cwd = temp dir (no project settings there): user hooks do not fire, a per-minute poll adds no session row. Not --bare: it drops OAuth.
CLI_ARGS = ["-p", "--setting-sources", "project", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence"]
BACKOFF_S = 900  # every probe spawns a CLI process: a failing dir is retried at 15 min, not each minute
TAIL_BYTES = 1 << 20  # hours of rows; an account absent from the tail was last logged longer ago than any --log-every -> due
POLLS = os.path.join(_paths.CACHE, "usage-refresh", "polls.json")  # {dir: {ok: last success t, fail: last failure t, 0 after a success}}
NT = os.name == "nt"


def account(command):
    """lib/account.mjs current | candidates -> its JSON (_paths.account_mjs: the one spawn route)."""
    return _paths.account_mjs(command)


def candidates():
    return account("candidates")


def window(w):
    """get_usage window -> statusLine shape. resets_at empty = no use since the last reset: null, never fresh."""
    if not w:
        return None
    r = w.get("resets_at")
    return {"used_percentage": w.get("utilization"), "resets_at": int(datetime.fromisoformat(r).timestamp()) if r else None}


def reading(reply, now):
    """control_response message -> reading; ValueError when it holds no rate limits (the request is undocumented: any other shape is a failed poll, never an empty reading)."""
    try:
        rl = reply["response"]["response"]["rate_limits"]
        if not isinstance(rl, dict) or not {"five_hour", "seven_day"} & set(rl):
            raise ValueError("no rate_limits windows")
        # model_scoped and weekly_scoped_shares have no shared key: kept as two lists, paired by order
        return {"five_hour": window(rl.get("five_hour")), "seven_day": window(rl.get("seven_day")),
                "scoped": {m["display_name"]: m.get("utilization") for m in rl.get("model_scoped") or [] if m},
                "scoped_weekly": [{"index": s.get("limit_index"), "used_pct_of_weekly": s.get("used_percent_of_weekly"), "allowance_pct_of_weekly": s.get("allowance_percent_of_weekly")}
                                  for s in rl.get("weekly_scoped_shares") or [] if s],
                "written_at": now, "session_id": None, "source": "get_usage"}
    except (KeyError, TypeError, AttributeError, ValueError) as e:
        raise ValueError(f"unexpected reply ({type(e).__name__})") from e


def poll(cand, timeout):
    """The only get_usage call -> reading; ValueError with the reason on any failure."""
    cli = _paths.tool("claude")
    if not cli:
        raise ValueError("poll failed: claude not found on PATH")
    env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
    if not cand["isDefault"]:  # default dir: unset, a set value would move the state file into the dir
        env["CLAUDE_CONFIG_DIR"] = cand["dir"]
    try:  # an npm install runs the CLI under a .cmd shim: the tree is killed; output before a hang or the kill still counts
        _, out, _ = _paths.run_no_pipes([cli] + CLI_ARGS, timeout, stdin_data=REQUEST.encode(), env=env, cwd=tempfile.gettempdir())
    except OSError as e:
        raise ValueError(f"poll failed: {e}") from e
    for line in out.splitlines():
        if '"control_response"' in line:
            try:
                return reading(json.loads(line), int(time.time()))
            except ValueError as e:
                raise ValueError(f"poll failed: {e}") from e
    raise ValueError("poll failed: get_usage gave no response")


def last_row(log, acct):
    """-> newest claude row of the account in the log's tail, or None."""
    try:
        with open(log, "rb") as f:
            size = f.seek(0, os.SEEK_END)
            f.seek(max(0, size - TAIL_BYTES))
            lines = f.read().decode("utf-8", "ignore").splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if isinstance(r, dict) and r.get("acct") == acct and q.row_platform(r) == "claude" and isinstance(r.get("t"), (int, float)):
            return r
    return None


_LOG_LOCK = threading.Lock()


def log_row(rd, acct, log, every, now):
    w = rd.get("seven_day")
    if not acct or not w or not w.get("resets_at"):
        return
    with _LOG_LOCK:
        last = last_row(log, acct)
        if last and now - last["t"] < every and last.get("reset") == w["resets_at"]:
            return
        f = rd.get("five_hour") or {}
        row = {"t": now, "used7": w.get("used_percentage"), "reset": w["resets_at"], "used5": f.get("used_percentage"), "reset5": f.get("resets_at"), "acct": acct}
        if rd.get("scoped"):
            row["scoped"], row["scoped_w"] = rd["scoped"], [s["used_pct_of_weekly"] for s in rd.get("scoped_weekly") or []]
        os.makedirs(os.path.dirname(os.path.abspath(log)), exist_ok=True)
        q.append_rows(log, [row])


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f)
    os.replace(tmp, path)


def fresh(cached, key, max_age, now):
    """A window kept by the statusLine merge carries its own, older written_at."""
    w = cached.get(key)
    if not isinstance(w, dict):
        return False
    return (w.get("resets_at") or 0) > now and now - (w.get("written_at") or cached.get("written_at") or 0) < max_age


def refresh(cand, a):
    """One account: cached or polled reading, logged -> (reading, polled). ValueError: the poll failed."""
    path, now = os.path.join(cand["dir"], "usage-now.json"), int(time.time())
    rd = _paths.read_json(path)
    polled = a.force or not all(fresh(rd, k, a.max_age, now) for k in ("five_hour", "seven_day"))
    if polled:
        rd = poll(cand, a.timeout)
        write_json(path, rd)
    log_row(rd, cand["acct"], a.log, a.log_every, now)
    return rd, polled


def refresh_all(a):
    """-> ({acct or cfg: entry}, exit code)."""
    cands, polls, now, results = candidates(), _paths.read_json(POLLS), time.time(), {}

    def one(c):
        try:
            results[c["dir"]] = (*refresh(c, a), None)
        except (ValueError, OSError) as e:
            results[c["dir"]] = (None, True, str(e))

    held = {c["dir"] for c in cands if now - (polls.get(c["dir"]) or {}).get("fail", 0) < BACKOFF_S}
    # parallel: the caller's time limit covers one --timeout, not one per dir
    threads = [threading.Thread(target=one, args=(c,)) for c in cands if c["dir"] not in held]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    policy, out, rc = _paths.read_json(_paths.ACCOUNTS).get("accounts") or {}, {}, 0
    for c in cands:
        st = polls.setdefault(c["dir"], {})
        key = c["acct"] if c["acct"] and c["acct"] not in out else c["cfg"]  # two dirs on one login: both listed
        if c["dir"] in held:
            out[key] = {"cfg": c["cfg"], "error": "poll failed", "retry_at": int(st["fail"] + BACKOFF_S)}
            continue
        rd, polled, err = results.get(c["dir"], (None, True, "poll failed: internal error"))
        if err:
            st["fail"] = int(now)
            out[key] = {"cfg": c["cfg"], "error": err}
            rc |= bool(c["acct"] or st.get("ok"))
            continue
        if polled:
            st.update(ok=int(now), fail=0)
        p = policy.get(c["acct"]) or {}
        out[key] = {"cfg": c["cfg"], "policy": q.policy_of(policy, c["acct"]), "t3_provider": p.get("t3_provider"), **rd}
    write_json(POLLS, {c["dir"]: polls[c["dir"]] for c in cands})
    return out, int(rc)


def emit(obj):
    print(json.dumps(obj, separators=(",", ":")))


def selftest():
    """End to end in a temp HOME: this file as a child, the fake CLI through a shim (.cmd / sh) as an npm install has."""
    fails = []

    def verdict(name, ok):
        print(f"{'PASS' if ok else 'FAIL'} {name}")
        if not ok:
            fails.append(name)

    fake, key = os.path.join(_paths.PLUGIN_ROOT, "tests", "fake_claude.py"), "7bc0261905eb"  # sha256("uuid-default")[:12]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
        d = os.path.realpath(d)
        state, shim = os.path.join(d, "." + _paths.NAME), os.path.join(d, "claude.cmd" if NT else "claude")
        with open(shim, "w", newline="") as f:
            f.write(f'@"{sys.executable}" "{fake}" %*\r\n' if NT else f'#!/bin/sh\n"{sys.executable}" "{fake}" "$@"\n')
        os.chmod(shim, 0o755)
        write_json(os.path.join(state, "tools.json"), {"claude": shim})
        log, calls_dir, polls = os.path.join(state, "usage-log.jsonl"), os.path.join(d, "calls"), os.path.join(state, "cache", "usage-refresh", "polls.json")
        os.makedirs(calls_dir)
        dirs = {"default": os.path.join(d, ".claude"), "x": os.path.join(d, ".claude-x"), "empty": os.path.join(d, ".claude-empty")}
        for k in ("default", "x"):
            os.makedirs(dirs[k])
            write_json(os.path.join(d if k == "default" else dirs[k], ".claude.json"), {"oauthAccount": {"accountUuid": "uuid-" + k}})
        write_json(os.path.join(dirs["empty"], ".claude.json"), {})  # CLI started there, never logged in: a candidate without a key

        def mode(k, m):
            write_json(os.path.join(dirs[k], "fake.json"), {"mode": m})

        def lines(path):
            with open(path, encoding="utf-8") as f:
                return [json.loads(s) for s in f]

        def calls():
            return [_paths.read_json(os.path.join(calls_dir, n)) for n in sorted(os.listdir(calls_dir))]

        def edit_polls(fn):
            st = _paths.read_json(polls)
            for v in st.values():
                v["fail"] = fn(v.get("fail", 0))
            write_json(polls, st)

        def run(*args, cfg=None, timeout="30"):
            env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
            env.update(HOME=d, USERPROFILE=d, FAKE_CLAUDE_CALLS=calls_dir)
            if cfg:
                env["CLAUDE_CONFIG_DIR"] = cfg
            t0 = time.time()
            rc, so, se = _paths.run_no_pipes([sys.executable, "-I", os.path.abspath(__file__), "--timeout", timeout, *args], 90, env=env)
            return rc, (json.loads(so) if so.strip() else None), se, time.time() - t0

        # fake reply: 12 %, 2033-05-18T04:33:20Z = 2e9 + 3600 s; 34 %, 2033-05-19T03:33:20Z = 2e9 + 86400 s (2e9 = 2033-05-18T03:33:20Z)
        mode("default", "reply")
        rc, o, err, _ = run("--force")
        verdict("reply: rc 0, windows converted", rc == 0 and o["five_hour"] == {"used_percentage": 12, "resets_at": 2_000_003_600} and o["seven_day"] == {"used_percentage": 34, "resets_at": 2_000_086_400})
        verdict("reply: usage-now.json written", _paths.read_json(os.path.join(dirs["default"], "usage-now.json")) == o)
        c = calls()
        verdict("default dir: CLAUDE_CONFIG_DIR unset in the CLI", len(c) == 1 and c[0]["cfg"] is None)
        verdict("CLI argv + cwd", c[0]["argv"] == CLI_ARGS and os.path.realpath(c[0]["cwd"]) == os.path.realpath(tempfile.gettempdir()))
        r = lines(log)
        verdict("log row: fields, key, no scoped", len(r) == 1 and {k: v for k, v in r[0].items() if k != "t"} == {"used7": 34, "reset": 2_000_086_400, "used5": 12, "reset5": 2_000_003_600, "acct": key})
        rc, o, _, _ = run()
        verdict("fresh cache: not polled, row rate-limited", rc == 0 and len(calls()) == 1 and len(lines(log)) == 1)
        run("--force", "--log-every", "0")
        verdict("log-every elapsed: second row", len(lines(log)) == 2)

        mode("default", "scoped")
        rc, o, _, _ = run("--force", "--log-every", "0")
        verdict("scoped limits: reading + row", o["scoped"] == {"Fable": 9} and o["scoped_weekly"] == [{"index": 0, "used_pct_of_weekly": 5, "allowance_pct_of_weekly": 50}]
                and lines(log)[-1]["scoped"] == {"Fable": 9} and lines(log)[-1]["scoped_w"] == [5])
        mode("default", "no-window")
        n = len(lines(log))
        rc, o, _, _ = run("--force", "--log-every", "0")
        verdict("no window: rc 0, reset null, no row", rc == 0 and o["five_hour"] is None and o["seven_day"] == {"used_percentage": 0, "resets_at": None} and len(lines(log)) == n)

        kept = _paths.read_json(os.path.join(dirs["default"], "usage-now.json"))
        for m in ("error", "changed"):
            mode("default", m)
            rc, o, err, _ = run("--force")
            verdict(f"{m}: rc 1, message, cache kept, no row", rc == 1 and o is None and "poll failed" in err and len(lines(log)) == n and _paths.read_json(os.path.join(dirs["default"], "usage-now.json")) == kept)
        # fake hangs 60 s: returning within 20 s proves the whole tree under the shim died
        mode("default", "hang")
        rc, o, err, took = run("--force", timeout="2")
        verdict("hang: rc 1, process tree killed", rc == 1 and "poll failed" in err and took < 20)
        mode("default", "reply-hang")
        rc, o, err, took = run("--force", timeout="3")
        verdict("reply then hang: reading kept", rc == 0 and o["five_hour"]["used_percentage"] == 12 and took < 20)
        mode("default", "orphan")  # replies and exits; a grandchild keeps the stdout the poll reads
        rc, o, err, took = run("--force", timeout="30")
        verdict("exit with a grandchild on stdout: reading kept, not waited for", rc == 0 and o["five_hour"]["used_percentage"] == 12 and took < 20)
        gc = os.path.join(d, "orphan.pid")  # cleanup: the grandchild sleeps 60 s
        if os.path.exists(gc):
            with open(gc) as f:
                os.kill(int(f.read()), signal.SIGTERM)
        rc, o, _, _ = run("--force", cfg=dirs["x"])  # no fake.json there: reply
        verdict("CLAUDE_CONFIG_DIR passed through", rc == 0 and calls()[-1]["cfg"] == dirs["x"])

        mode("default", "reply")
        mode("x", "error")
        write_json(os.path.join(dirs["empty"], "fake.json"), {"mode": "error"})
        write_json(os.path.join(state, "accounts.json"), {"accounts": {key: {"policy": "burn", "t3_provider": "p"}}})
        n = len(calls())
        rc, o, _, _ = run("--force", "--all-accounts")
        by = {v["cfg"]: v for v in o.values()}
        verdict("all: one failing, others reported, rc 1", rc == 1 and o[key]["policy"] == "burn" and o[key]["t3_provider"] == "p" and "error" in by[".claude-x"] and "error" in by[".claude-empty"] and len(calls()) == n + 3)
        rc, o, _, _ = run("--force", "--all-accounts")
        by = {v["cfg"]: v for v in o.values()}
        verdict("backoff: failed dirs not polled, rc 0", rc == 0 and len(calls()) == n + 4 and "retry_at" in by[".claude-x"] and "retry_at" in by[".claude-empty"])
        edit_polls(lambda t: max(0, t - BACKOFF_S - 1))
        mode("x", "reply")
        rc, o, _, _ = run("--force", "--all-accounts")
        by = {v["cfg"]: v for v in o.values()}
        verdict("backoff over: polled again; unknown dir's error keeps rc 0", rc == 0 and len(calls()) == n + 7 and "error" not in by[".claude-x"] and "error" in by[".claude-empty"])
        edit_polls(lambda t: 0)
        mode("empty", "reply")
        n = len(lines(log))
        rc, o, _, _ = run("--force", "--all-accounts", "--log-every", "0")
        verdict("dir without account key: read, not logged", rc == 0 and o[".claude-empty"]["five_hour"]["used_percentage"] == 12 and len(lines(log)) == n + 2)

        verdict("log tail: row found", (last_row(log, key) or {}).get("acct") == key)
        filler = (json.dumps({"t": int(time.time()), "platform": "codex", "used7": 1}) + "\n").encode()
        with open(log, "ab") as f:
            f.write(filler * (TAIL_BYTES // len(filler) + 1))
        verdict("log tail: row before the tail unread; a codex row without acct is no match", last_row(log, key) is None and last_row(log, None) is None)
    print("selftest:", "FAIL " + ", ".join(fails) if fails else "PASS")
    return 1 if fails else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--max-age", type=int, default=300, help="seconds a cached reading stays fresh (default 300)")
    ap.add_argument("--timeout", type=float, default=40, help="seconds one poll may take (default 40)")
    ap.add_argument("--force", action="store_true", help="poll even when the cache is fresh")
    ap.add_argument("--log-every", type=int, default=600, help="minimum seconds between an account's log rows (default 600)")
    ap.add_argument("--all-accounts", action="store_true", help="every discovered config dir (default: this process's account)")
    ap.add_argument("--log", default=_paths.LOG, help="usage log to append to (default: <state>/usage-log.jsonl); tests point it at a copy")
    ap.add_argument("--selftest", action="store_true", help="synthetic checks (temp HOME, fake CLI)")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if a.all_accounts:
        out, rc = refresh_all(a)
        emit(out)
        return rc
    try:
        emit(refresh(account("current"), a)[0])
    except ValueError as e:
        print(f"usage-refresh: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
