# /// script
# requires-python = ">=3.11"
# ///
"""Worker routing: pick model, effort and account for a task kind; record outcomes; audit; offer.

rank KIND [--providers ...] [--json]: pure D3 + A1 pick (route_pick.py) on the tail of usage-log.jsonl, routing log, fits.json and benchmarks; appends one pick row.
  Prints the PICK line, one row per account (best cell, room, 5 h sum, or why closed) and a NOT TRUSTED line for offered models not on route.trust.
offer [--refresh]: prints the discovered offered model list; --refresh runs `agy models` first.
record TASK --outcome done|fail|abandoned [--cause model|brief|outside] [--project DIR|'?']: route_log outcome.
audit [--all]: route_log audit.

Reads: <state>/routing/log.jsonl, <state>/usage-log.jsonl (tail), <state>/accounts.json, <state>/routing/fits.json, benchmark files, delegation-orchestrator config (route.*), offered-list sources (offer_lib)
Writes: <state>/routing/log.jsonl (rank pick, record outcome); <state>/routing/agy-models.json (offer --refresh)
Default: mutating
"""
import argparse, bisect, collections, datetime, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _config  # noqa: E402
import _paths  # noqa: E402
import bench_lib  # noqa: E402
import offer_lib  # noqa: E402
import quota_lib as ql  # noqa: E402
import quota_sample  # noqa: E402
import route_log as rl  # noqa: E402
import route_pick as rp  # noqa: E402

TAIL_BYTES = 2 * 1024 * 1024  # tail of usage-log.jsonl to read: covers > 3 h of 1-min samples without parsing the whole file


def _stale_min(platform):
    return max(5.0, quota_sample.PLATFORMS.get(platform, {}).get("cadence_s", 60) / 60 + 2)


def read_fits(state=None):
    """-> (fits.json doc, written epoch) from <state>/routing/fits.json; missing -> (None, None)."""
    import quota_fit
    path = quota_fit.fits_path(state)
    if not os.path.exists(path):
        return None, None
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    return doc, doc.get("written")


def read_usage_tail(now, state=None, tail_bytes=TAIL_BYTES):
    """Read tail of <state>/usage-log.jsonl -> {platform: {acct: {'7d': [(t, u, reset, scoped7)], '5h': [(t, u, reset)]}}}."""
    path = os.path.join(state or _paths.state_root(), "usage-log.jsonl")
    out = collections.defaultdict(lambda: collections.defaultdict(lambda: {"7d": [], "5h": []}))
    if not os.path.exists(path):
        return out
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        if size > tail_bytes:
            f.seek(size - tail_bytes)
            f.readline()  # skip partial line
        for raw in f:
            try:
                r = json.loads(raw)
            except ValueError:
                continue
            plat = r.get("platform") or ql.DEFAULT_PLATFORM
            if plat in ql.WINDOW_PLATFORMS:
                u = r.get("used_pct")
                if u is None or not r.get("group"):
                    continue
                w = "5h" if r.get("window") == "5h" else "7d"
                if w == "7d":
                    out[plat][r["group"]]["7d"].append((r["t"], float(u), r.get("reset_t"), None))
                else:
                    out[plat][r["group"]]["5h"].append((r["t"], float(u), r.get("reset_t")))
            elif r.get("acct"):
                ac = r["acct"]
                if r.get("used7") is not None:
                    sc = (r.get("scoped") or {}).get(ql.SCOPED_FABLE)
                    out[plat][ac]["7d"].append((r["t"], float(r["used7"]), r.get("reset"), float(sc) if sc is not None else None))
                if r.get("used5") is not None:
                    out[plat][ac]["5h"].append((r["t"], float(r["used5"]), r.get("reset5")))
    for by_ac in out.values():
        for ws in by_ac.values():
            ws["7d"].sort(key=lambda x: x[0])
            ws["5h"].sort(key=lambda x: x[0])
    return out


def _latest_at(series, t):
    """Last entry with entry[0] <= t, or None."""
    if not series:
        return None
    i = bisect.bisect_right(series, t, key=lambda x: x[0]) - 1
    return series[i] if i >= 0 else None


def build_accounts(tail, now, state=None):
    """Tail readings + accounts.json -> list of account dicts for route_pick.pick."""
    pol = _paths.read_json(os.path.join(state, "accounts.json")).get("accounts", {}) if state else ql.policies()
    accts = []
    for harness, plat in rp.PLATFORM_OF.items():
        stale_m = _stale_min(plat)
        for ac, ws in sorted(tail.get(plat, {}).items()):
            r7 = ws["7d"][-1] if ws["7d"] else None
            if r7 is None:
                continue
            r5 = ws["5h"][-1] if ws["5h"] else None
            t7, u7, reset7, scoped7 = r7
            age_min = (now - t7) / 60.0
            policy = ql.policy_of(pol, ac, now)
            ra = ql.reset_at_of(pol, ac, now)
            if policy == "stop" and ql.stop_even(pol, ac):
                lin = ql.even_share(reset7, now, ra)
                if lin is not None and u7 - lin <= 0:
                    policy = "pace"
            plan = ac if plat in ql.WINDOW_PLATFORMS else ql.plan_key(pol, ac)
            accts.append({
                "acct": ac, "budget": rl.budget_id(ac), "harness": harness, "platform": plat,
                "plan": plan, "policy": policy, "reset_at": ra,
                "name": ql.name_of(ac), "t3_provider": (pol.get(ac) or {}).get("t3_provider"),
                "used7": u7, "reset7": reset7, "scoped7": scoped7,
                "used5": r5[1] if r5 else None, "reset5": r5[2] if r5 else None,
                "age_min": round(age_min, 1), "stale": age_min > stale_m,
            })
    return accts


def build_running(rows, accounts, tail, bench, fits, own_cost, now):
    """Open dispatches (< RUN_MAX_H old) -> {acct: (run7, run5)}."""
    spread = fits.get("spread") or rp.DEFAULT_SPREAD
    by_budget = {a["budget"]: a for a in accounts}
    rep_ids = {r["id"] for r in rows if r["type"] == "report" and r.get("id")}
    closed_pairs = {(a["task"], rl.cand_str(a["candidate"])) for a in rl.attempts(rows) if a["outcome"] in ("done", "fail", "abandoned")}
    open_by_ac = collections.defaultdict(list)
    first_by_ac = {}
    for r in rows:
        if r.get("type") != "dispatch":
            continue
        t0 = r.get("t", 0)
        if not (t0 < now < t0 + rp.RUN_MAX_H * 3600):
            continue
        if r.get("id") and r["id"] in rep_ids:
            continue
        if (r.get("task"), rl.cand_str(r["candidate"])) in closed_pairs:
            continue
        b = r["candidate"].get("budget")
        a = by_budget.get(b)
        if a is None:
            continue
        c = rp.cost_of(rp.cell_of(r["candidate"]), r.get("kind"), a.get("plan"), bench, fits, own_cost)
        if c["pct7d"] is not None and c["pct5h"] is not None:
            open_by_ac[a["acct"]].append((c["pct7d"], c["pct5h"]))
            first_by_ac[a["acct"]] = min(first_by_ac.get(a["acct"], now), t0)
    out = {}
    for a in accounts:
        ac = a["acct"]
        disps = open_by_ac.get(ac)
        if not disps:
            continue
        t0 = first_by_ac[ac]
        ws = tail.get(a["platform"], {}).get(ac, {"7d": [], "5h": []})
        rise = [0.0, 0.0]
        for i, w in enumerate(("7d", "5h")):
            x, y = _latest_at(ws[w], t0), _latest_at(ws[w], now)
            if x and y:
                rx, ry = x[2], y[2]
                same_win = rx is not None and ry is not None and abs(rx - ry) < 600
                rise[i] = (y[1] - x[1]) if same_win else y[1]
        out[ac] = rp.running_cost(disps, rise[0], rise[1], spread)
    return out


def _acct_label(r):
    return r.get("name") or r.get("budget") or r.get("acct")


def _inputs(state=None, now=None):
    """Everything a pick or an account state reads, once: routing rows, own / bench / fits views, usage tail, accounts, open dispatches, offered list."""
    now = time.time() if now is None else now
    rows, bad = rl.read_rows(state)
    own = rp.own_counts(rp.log_obs(rows))
    doc, bench_local = bench_lib.load(state)
    bench = rp.bench_view(doc)
    fdoc, fwritten = read_fits(state)
    fits = rp.fits_view(fdoc)
    done = [(x["task"], x["kind"], rp.cell_of(x["candidate"])) for x in rl.attempts(rows) if x["outcome"] == "done"]
    own_cost = rp.own_usd(done, fits)
    tail = read_usage_tail(now, state)
    accounts = build_accounts(tail, now, state)
    running = build_running(rows, accounts, tail, bench, fits, own_cost, now)
    offer, missing = offer_lib.discover(state)
    return {"now": now, "cfg": _config.effective("delegation-orchestrator"), "bad": bad, "own": own, "bench": bench, "bench_local": bench_local is not None,
            "fits": fits, "fwritten": fwritten, "done": done, "accounts": accounts, "running": running, "offer": offer, "missing": missing, "doc": doc}


def run_rank(a, now=None):
    i = _inputs(a.state, now)
    res = rp.pick(a.kind, i["cfg"], i["own"], i["bench"], i["fits"], i["accounts"], i["running"], i["now"], providers=a.providers, offer=i["offer"], done=i["done"])
    fits_age_h = None if i["fwritten"] is None else (i["now"] - i["fwritten"]) / 3600.0
    return {"res": res, "now": i["now"], "bad": i["bad"], "fits_age_h": fits_age_h, "fits_stale": fits_age_h is not None and i["now"] - i["fwritten"] > quota_sample.fit_refresh_s(),
            "bench_local": i["bench_local"], "offer_missing": i["missing"], "bench_stale": bench_lib.stale(i["doc"], datetime.date.today())}


def account_rows(state=None, now=None):
    """quota_status: one route_pick.account_row per account with a 7 d reading (kind-free state; open dispatches counted)."""
    i = _inputs(state, now)
    spread = i["fits"].get("spread") or rp.DEFAULT_SPREAD
    return [rp.account_row(a, *i["running"].get(a["acct"], (0.0, 0.0)), i["now"], spread) for a in i["accounts"]]


def _json_row(r):
    if r is None:
        return None
    return {**r, "cell": None if r["cell"] is None else rp.cell_str(r["cell"])}


def report(run):
    res = run["res"]
    return {
        "kind": res["kind"], "bar": res["bar"], "fallback_used": res["fallback_used"],
        "fallback": rp.cell_str(res["fallback"]), "pick": _json_row(res["pick"]),
        "accounts": [_json_row(r) for r in res["accounts"]], "not_trusted": res["not_trusted"],
        "fits_age_h": run["fits_age_h"], "fits_stale": run["fits_stale"], "bench_local": run["bench_local"],
        "offer_missing": run["offer_missing"], "bench_stale": run["bench_stale"], "bad_rows": run["bad"],
    }


HERE = os.path.dirname(os.path.abspath(__file__))


def _cmd(script, args):
    return f"uv run --no-project python {os.path.join(HERE, script)} {args}"


def notes(rep):
    """Inputs missing or stale, each with its repair command (V1.2): the picks above are then uncosted or on the fallback."""
    out = []
    if rep["fits_age_h"] is None:
        out.append(f"fits.json missing (no cost fit): repair: {_cmd('quota_fit.py', '--write-fits')}")
    elif rep["fits_stale"]:
        out.append(f"fits.json written {rep['fits_age_h']:.0f} h ago (older than fit.refresh_h): repair: {_cmd('quota_fit.py', '--write-fits')}")
    if not rep["bench_local"]:
        out.append(f"no benchmark download (no prior): repair: {_cmd('bench_fetch.py', 'refresh')}")
    for w in rep["bench_stale"]:
        out.append(f"benchmark {w}; repair: {_cmd('bench_fetch.py', 'refresh')}")
    for m in rep["offer_missing"]:
        fix = _cmd("route.py", "offer --refresh") if m.startswith("antigravity") else "open codex once (writes its models_cache.json)"
        out.append(f"no offered list from {m}; repair: {fix}")
    return out


def print_report(rep):
    for line in notes(rep):
        print(line)
    p = rep["pick"]
    if p is None:
        print(f"PICK none ({rep['kind']}): no open account")
    else:
        fb = " [fallback]" if rep["fallback_used"] else ""
        if p.get("replaces"):
            fb += f" [{p['replaces']} is off or not trusted: strongest trusted on this account]"
        band = f" ({p['band7'][0]:.2f}-{p['band7'][1]:.2f})" if p.get("band7") else ""
        c5_str = "-" if p["c5_p80"] is None else f"{p['used5']:.0f}+{p['run5']:.0f}+{p['c5_p80']:.0f}"
        cost = "uncosted (no fit)" if p["c7"] is None else f"cheapest there {p['c7']:.2f}{band} %7d; 5h {c5_str} of 100"
        own_count = f"{p['pass_weight']:.1f}/{p['pass_weight'] + p['fail_weight']:.1f}"
        print(f"PICK {p['cell']} @{_acct_label(p)}{fb}: passes {p['P']:.2f} (own {own_count}, bar {rep['bar']:.2f}); "
              f"most room {p['room']:.2f} ({p['left_pct']:.0f} % left, {p['time_left_pct']:.0f} % of the week left); {cost}")
    for r in rep["accounts"]:
        lbl = _acct_label(r)
        cell = r["cell"] or "-"
        room = "-" if r["room"] is None else f"{r['room']:.2f}"
        fit5 = "-" if r["fit5"] is None else f"{r['fit5']:.0f}"
        tag = f"closed: {r['closed']}" if r["closed"] else ("first" if r["first"] else "open")
        print(f"  {lbl:<18} {cell:<34} room {room:>6}  5h {fit5:>4}  {tag}")
    if rep["not_trusted"]:
        print(f"NOT TRUSTED: {', '.join(rep['not_trusted'])}")
    if rep["bad_rows"]:
        print(f"{rep['bad_rows']} log line(s) not a v1 routing row, skipped", file=sys.stderr)


def pick_log_row(run):
    res = run["res"]
    p = res["pick"]
    pick = None if p is None else {"model": p["cell"][0], "effort": p["cell"][1], "harness": p["cell"][2], "budget": rl.budget_id(p["budget"])}
    return rl.pick_row(run["now"], res["kind"], rl.caller_project(None), pick, None if p is None else p["P"], None if p is None else p["room"])


def cmd_rank(a):
    run = run_rank(a)
    rep = report(run)
    try:
        rl.append([pick_log_row(run)], a.state)
    except Exception as e:
        print(f"routing log append failed; the PICK output is still available: {e}", file=sys.stderr)
    if a.json:
        print(json.dumps(rep, indent=1))
    else:
        print_report(rep)


def cmd_offer(a):
    """Prints the discovered offered list; --refresh first re-reads `agy models`. A failed refresh keeps the cache and exits 1."""
    failed = None
    if a.refresh:
        try:
            print(f"antigravity: {offer_lib.refresh_agy(a.state)} id(s) cached in {offer_lib.agy_cache(a.state)}")
        except ValueError as e:
            failed = f"antigravity refresh failed, cache unchanged: {e}"
    offer, missing = offer_lib.discover(a.state)
    t = offer_lib.agy_cached(a.state)[1]
    if t:
        print(f"antigravity list fetched {datetime.datetime.fromtimestamp(t).isoformat(sep=' ', timespec='minutes')}")
    for m in missing:
        print(f"no list from {m}")
    for f, ids in sorted(offer.items()):
        print(f"{f}: {' '.join(ids)}")
    if not offer:
        print("discovered: nothing (no filter)")
    if failed:
        print(failed, file=sys.stderr)
        raise SystemExit(1)


def _log_cli(a, args):
    rl.main((["--state", a.state] if a.state else []) + args)


def cmd_record(a):
    args = ["outcome", a.task, "--outcome", a.outcome]
    if a.cause:
        args += ["--cause", a.cause]
    _log_cli(a, args + (["--candidate", a.candidate] if a.candidate else []) + (["--project", a.project] if a.project else []))


def cmd_audit(a):
    _log_cli(a, ["audit"] + (["--all"] if a.all else []) + (["--project", a.project] if a.project else []))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--state", help="state root (default ~/.agent-pm-kit)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("rank", help="pick model, effort and account for a kind; append the pick row")
    p.add_argument("kind", choices=rl.KINDS)
    p.add_argument("--providers", nargs="+", choices=rl.HARNESSES, help="harnesses this session offers (default all)")
    p.add_argument("--json", action="store_true")
    p.set_defaults(run=cmd_rank)
    o = sub.add_parser("offer", help="print the offered model list; --refresh re-reads `agy models`")
    o.add_argument("--refresh", action="store_true", help="run `agy models` (network, a few seconds) and cache its ids")
    o.set_defaults(run=cmd_offer)
    r = sub.add_parser("record", help="append an outcome row (route_log outcome)")
    r.add_argument("task")
    r.add_argument("--outcome", required=True, choices=rl.OUTCOMES)
    r.add_argument("--cause", choices=rl.CAUSES, help="required for fail: model, brief, or outside")
    r.add_argument("--candidate", help="attempt candidate (default: the task's only open attempt in the project)")
    r.add_argument("--project", help="project dir whose attempt this closes (default: the current dir's project root); '?' = rows without a project")
    r.set_defaults(run=cmd_record)
    u = sub.add_parser("audit", help="the project's open attempts with their worker's last activity (route_log audit)")
    u.add_argument("--project", help="project dir (default: the current dir's project root); '?' = rows without a project")
    u.add_argument("--all", action="store_true", help="every project, '?' included")
    u.set_defaults(run=cmd_audit)
    a = ap.parse_args(argv)
    try:
        a.run(a)
    except ValueError as e:
        ap.error(str(e))


if __name__ == "__main__":
    main()
