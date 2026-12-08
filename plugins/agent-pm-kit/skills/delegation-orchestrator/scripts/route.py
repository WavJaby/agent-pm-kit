# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Worker routing: rank model chains per task kind, pick, record outcomes, audit.

rank: chains s -> t for a task kind, printed; writes nothing (the dispatch row is the dispatch hook's: route_log hook). record / audit: outcomes and open attempts.

rank KIND: the top scored chains over the candidates, best first: P final (80 % interval over the Laplace draws), E[%5h], score, own outcomes vs prior n0, prior source; then BEST.
  BEST = the chosen chain among scored ones: top unless the top set is a tie (P(top beats next) < route_model.TIE_PROB) -> the incumbent (last dispatch of this kind) when tied,
  else the fewest own outcomes among tied chains whose P 80 % interval overlaps the top's. Unscored chain (a link with neither own outcomes in the kind nor a benchmark prior for it):
  never BEST (route.pin may still name it), not listed: one count line. No scored chain available -> BEST = route.pin's cell when the kind has one (gated or not a candidate:
  its reason printed), else BEST none, naming the missing pin.
  Project: scores are the caller's project's (--project, default the cwd's repo, route_log.caller_project; outside a repo or '?' -> the pool): route_model's p_j + q_jk + r_jck,
  sd route.sigma_p_logit. One `project` line gives the project's own closed outcomes in the kind; below route.project_min_n it says the term rests on few rows: the PM judges BEST.
  Observational: own outcomes were not randomised (the easier tasks went to the cheaper model); kind is the only adjustment.
record TASK --outcome done|fail|abandoned [--project DIR|'?']: route_log outcome, the caller's project only. audit [--all]: route_log audit, the caller's project unless --all. Both run route_log's own CLI (one implementation).
Candidates: --cand 'model effort harness @budget' (repeat); default = every benchmark-row cell with a real effort (harness 'any' -> the vendor's: HARNESS_OF), every outcome cell
  and the pinned cell, x the budgets of its harness (quota_status.statuses; antigravity: the model's quota group only). A harness without a reading -> budget 'none', gated.
Account (the chain's @budget): one mechanism, the score. quota_status 'price' per budget (none = 1, on pace) puts burn / unlimited first (0), then Sprint, then Normal, Savings last
  (price clamped to the applied mode's band; inside a band the lower scarcity first, equal prices: furthest behind its linear share first, budget_order); 'gate' (Stop, Hold5h,
  stale reading, kind_gates: research in Savings) drops a budget. route.separate keeps each model family on its class of account (burn / pace) while that class has a usable budget, so each account's quota log
  is dominated by one model (quota_fit weights): a hard preference, not a score term (its worth has no measured price); off once the weights are fitted.
  Unconstrained best gated -> one SUBSTITUTE line:
  SUBSTITUTE best=<chain> (P, E%5h) blocked: <gate> -> using <chain> (P, E%5h); expected: P, cost, score deltas (used - best; a budget gated by quota has no price: scored at 1).
Config (tools/config.py): route.pin {kind: 'model effort[@harness]' | off} -> BEST = the top scored chain starting with that cell, else that cell alone; the data pick printed beside it;
  route.forbid {name: {model?, harness?, kind?} | off} -> gate; route.separate {family: burn | pace | off} -> separate(); route.seed_weight_n -> pseudo-count of the backfill seeds per cell.
Data: route_model.SEEDS (backfill) + the log's closed attempts; benchmark prior via bench_lib.load (data/benchmarks.json + <state>/routing/benchmarks.local.json). A kind no source proxies prints 'no prior for kind X'.

Reads: <state>/routing/log.jsonl, <state>/usage-log.jsonl, accounts.json, the benchmark files, delegation-orchestrator config (route.*); audit also reads Claude transcripts (route_log)
Writes: <state>/routing/log.jsonl (record)
Default: read-only
"""
import argparse, datetime, json, os, re, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
import _config  # noqa: E402
import _paths  # noqa: E402
import bench_lib  # noqa: E402
import quota_lib  # noqa: E402
import route_log as rl  # noqa: E402
import route_model as rm  # noqa: E402

TOP = 5  # scored chains printed


HARNESS_OF = {"claude": "claude-code", "gpt": "codex", "gemini": "antigravity"}  # model vendor (route_model.vendor) -> the harness default candidates run it on
PLATFORM_OF = {"claude-code": "claude", "codex": "codex", "antigravity": "antigravity"}  # harness -> quota platform whose budgets it draws on
NO_READING = "none"  # budget token of a harness without any quota reading: its candidates are gated


def budget_order(b):
    """Sort key of one budget: ungated first, then price (none = 1, on pace), then ahead (furthest behind its linear share first). Equal prices (two burn accounts at 0, Sprint
    accounts at the band top) score equal, and an exact score tie keeps candidate order (route_model.choose): ahead is what then decides."""
    return (b["gate"] is not None, 1.0 if b["price"] is None else b["price"], 0.0 if b["ahead"] is None else b["ahead"])


def budgets(now, state=None):
    """-> {harness: [{budget, group, price, gate, mode, policy, ahead}] in budget_order} from quota_status.statuses (every platform, <state>/usage-log.jsonl).
    Stale = quota_status.stale_default: the platform's cadence rule."""
    import quota_status as qs
    out = {}
    for h, p in PLATFORM_OF.items():
        sts = qs.statuses(p, now, log=os.path.join(state or _paths.state_root(), "usage-log.jsonl"))
        out[h] = sorted(({"budget": rl.budget_id(x["acct"]), "group": x["acct"], "price": x["price"], "gate": x["gate"], "mode": x["mode"], "policy": x["policy"], "ahead": x["ahead"]}
                         for x in sts), key=budget_order)
    return out


FREE_POLICIES = ("burn", "unlimited")  # quota_status.price 0: the budgets route.separate calls "burn"
MODE_BLOCKS = {"research": ("Savings",)}  # kind -> quota modes whose budgets gate it: no new research worker in Savings


def kind_gates(buds, kind):
    """-> buds with each ungated budget in a mode MODE_BLOCKS[kind] names gated 'Savings: no new <kind> worker' (copies; buds unchanged)."""
    blocked = MODE_BLOCKS.get(kind, ())
    return {h: [dict(b, gate=f"{b['mode']}: no new {kind} worker") if not b["gate"] and b["mode"] in blocked else b for b in lst] for h, lst in buds.items()}


def separate(cands, buds, cfg):
    """route.separate {family: burn | pace | off}: a family's candidates on the other class's budgets are dropped while its own class has a budget of the same harness that is
    not gated and not in Savings; else all stay (the fallback). Class: burn = policy burn / unlimited, pace = any other. A budget with no reading (--cand) has no class: kept.
    -> (kept, dropped)."""
    rules = {rm.model_key(f): c for f, c in cfg["route.separate"].items() if c != "off"}
    cls = {b["budget"]: ("burn" if b["policy"] in FREE_POLICIES else "pace", h, not b["gate"] and b["mode"] != "Savings") for h, lst in buds.items() for b in lst}
    kept, dropped = [], []
    for c in cands:
        want = rules.get(rm.model_key(c["model"]))
        own = cls.get(c["budget"])
        if want and own and own[0] != want and any(k == want and h == c["harness"] and ok for k, h, ok in cls.values()):
            dropped.append(c)
        else:
            kept.append(c)
    return kept, dropped


def parse_pin(text):
    """route.pin value 'model effort[@harness]' -> cell (model_key, effort, harness); harness default = the model vendor's (HARNESS_OF). 'off' / '' -> None."""
    if text in ("off", ""):
        return None
    m = re.fullmatch(r"(\S+)\s+(\S+?)(?:@(\S+))?", text.strip())
    if not m:
        raise ValueError(f"route.pin {text!r}: want 'model effort[@harness]'")
    key = rm.model_key(m.group(1))
    h = m.group(3) or HARNESS_OF.get(rm.vendor(key))
    if h not in rl.HARNESSES:
        raise ValueError(f"route.pin {text!r}: harness {h!r} not one of {', '.join(rl.HARNESSES)}")
    return (key, m.group(2), h)


def forbids(cfg):
    """route.forbid {name: {model?, harness?, kind?} | 'off'} -> rule list; an entry with another key is refused (it would never match, silently)."""
    out = []
    for name, f in cfg["route.forbid"].items():
        if f == "off":
            continue
        bad = set(f) - {"model", "harness", "kind"}
        if bad or not f:
            raise ValueError(f"route.forbid.{name}: keys {sorted(bad) or 'none'}; want model, harness, kind")
        out.append(f)
    return out


def bench_cells(doc):
    """Benchmark rows -> candidate cells: real efforts only ('default' = no effort setting), harness 'any' -> the vendor's harness."""
    out = set()
    for r in [] if doc is None else doc["rows"]:
        key = rm.model_key(r["model"])
        h = HARNESS_OF.get(rm.vendor(key)) if r["harness"] == "any" else r["harness"]
        if r["effort"] != "default" and h in rl.HARNESSES:
            out.add((key, r["effort"], h))
    return out


def candidates(a, doc, obs, buds, pin):
    """-> (candidate dicts, prices {budget: price}, blocked {budget: reason}). --cand, else every benchmark / outcome / pinned cell x its harness's budgets."""
    prices, blocked = {}, {}
    for h, lst in buds.items():
        for b in lst:
            if b["gate"]:
                blocked[b["budget"]] = b["gate"]
            elif b["price"] is not None:
                prices[b["budget"]] = b["price"]
        if not lst:
            blocked[NO_READING] = "no quota reading"
    if a.cand:
        return [rl.candidate(c) for c in a.cand], prices, blocked
    cells = bench_cells(doc) | {o["cell"] for o in obs} | ({pin} if pin else set())
    out = []
    for m, e, h in sorted(cells):
        lst = buds.get(h) or [{"budget": NO_READING, "group": None}]
        if h == "antigravity":  # a model draws on its own quota group only; by vendor: a Claude key ('opus') names no group word itself
            g = quota_lib.quota_group(rm.vendor(m))
            lst = [b for b in lst if b["group"] == g] or [{"budget": NO_READING, "group": None}]
        for b in lst:
            out.append(rl.candidate({"model": m, "effort": e, "harness": h, "budget": b["budget"]}))
    return out, prices, blocked


def incumbent(rows, kind):
    """-> key tuple of the last dispatched chain of this kind, None when none."""
    last = [r for r in rows if r["type"] == "dispatch" and r["kind"] == kind]
    return None if not last else tuple(rl.cand_str(c) for c in last[-1]["chain"])


def run_rank(a):
    cfg = _config.effective("delegation-orchestrator")
    rows, bad = rl.read_rows(a.state)
    obs = ([] if a.no_seeds else rm.seed_obs(cfg["route.seed_weight_n"])) + rm.log_obs(rows)
    doc, _lp = bench_lib.load(a.state)
    view = rm.bench_view(doc)
    pin = parse_pin(cfg["route.pin"].get(a.kind, "off"))
    buds = kind_gates(budgets(time.time(), a.state), a.kind)
    cands, prices, blocked = candidates(a, doc, obs, buds, pin)
    cands, apart = separate(cands, buds, cfg)
    if not cands:
        raise ValueError("no candidates: pass --cand, or add benchmark rows / outcomes")
    kw = dict(prices=prices, providers=a.providers, forbid=forbids(cfg), blocked=blocked, incumbent=incumbent(rows, a.kind))
    try:
        proj = rl.caller_project(a.project)
    except ValueError:
        proj = rl.LEGACY  # outside a repo: pool only
    proj = None if proj == rl.LEGACY else proj
    res = rm.rank(a.kind, cands, obs, view, sigma_u=a.sigma_task, sigma_p=cfg["route.sigma_p_logit"], project=proj, **kw)
    res["pinned"] = None
    if pin:
        own = [i for i, e in enumerate(res["chains"]) if e["scored"] and rm.cell_of(e["chain"][0]) == pin]
        alone = [i for i, e in enumerate(res["chains"]) if len(e["chain"]) == 1 and rm.cell_of(e["chain"][0]) == pin]
        hit = own or alone  # an unscored escalation never stands for the pin: its order among chains carries no evidence
        res["pinned"] = {"cell": rm.cell_str(pin), "data_pick": res["pick"], "index": hit[0] if hit else None}
        if hit:
            res["pick"], res["tie"] = hit[0], False
        elif res["pick"] is None:  # no data pick and no available pinned chain: the pin is still the manager's choice for the kind -> it is the answer, with why it is not available
            why = sorted({v for k, v in res["gated"].items() if rm.cell_of(rl.candidate(k)) == pin})
            res["pinned"]["fallback"] = "; ".join(why) or "not a candidate"
    proj_n = sum(1 for o in obs if proj and o.get("project") == proj and o["kind"] == a.kind)
    return {"res": res, "doc": doc, "view": view, "bad": bad, "project": proj, "project_n": proj_n, "project_min": cfg["route.project_min_n"], "n_obs": len(obs), "n_eff": round(sum(o["w"] for o in obs), 1), "buds": buds, "apart": apart}


def _summary(e):
    P = np.asarray(e["P"])
    return {"chain": [rl.cand_str(c) for c in e["chain"]], "P": round(float(P.mean()), 3), "P80": [round(float(np.quantile(P, q)), 3) for q in (0.1, 0.9)],
            "cost": round(e["cost"], 2), "priced": e["priced"], "score": round(float(np.mean(e["S"])), 3), "own_n": round(e["own_n"], 1), "n0": e["n0"], "prior": e["src"], "scored": e["scored"]}


def top_entries(chains):
    """Scored chains, best first, one per cell chain (its first entry = its best budget); the TOP of them."""
    seen, out = set(), []
    for e in chains:
        key = tuple(rm.cell_of(c) for c in e["chain"])
        if e["scored"] and key not in seen:
            seen.add(key)
            out.append(e)
    return out[:TOP]


def substitute(res):
    """-> {best, gate, used, dP, dcost, dscore} when the unconstrained best is gated, else None. used None = nothing available. A budget gated by quota scores at price 1."""
    b = res["best"]
    if not b or not b["gate"]:
        return None
    B = _summary(b["entry"])
    U = None if res["pick"] is None else _summary(res["chains"][res["pick"]])
    out = {"best": B["chain"], "best_P": B["P"], "best_cost": B["cost"], "gate": b["gate"], "used": None if U is None else U["chain"]}
    if U:
        out.update(used_P=U["P"], used_cost=U["cost"], dP=round(U["P"] - B["P"], 3), dcost=round(U["cost"] - B["cost"], 2), dscore=round(U["score"] - B["score"], 3))
    return out


def report(a, run):
    """-> JSON-able dict of the ranking (rank --json, pick's row source)."""
    res, view = run["res"], run["view"]
    doc = run["doc"]
    return {"kind": a.kind, "sigma_u": a.sigma_task, "project": run["project"], "project_outcomes": run["project_n"], "project_thin": run["project_n"] < run["project_min"], "outcomes": run["n_obs"], "outcomes_eff": run["n_eff"],
            "no_prior": rm.no_prior(view, a.kind), "chains": [_summary(e) for e in top_entries(res["chains"])],
            "unscored": sum(not e["scored"] for e in res["chains"]), "pick": None if res["pick"] is None else [rl.cand_str(c) for c in res["chains"][res["pick"]]["chain"]], "tie": res["tie"],
            "best": None if res["best"] is None else {"chain": [rl.cand_str(c) for c in res["best"]["chain"]], "gate": res["best"]["gate"]},
            "substitute": substitute(res), "pinned": res["pinned"], "gated": res["gated"],
            "budgets": {h: [{k: b[k] for k in ("budget", "mode", "policy", "price", "gate")} for b in lst] for h, lst in run["buds"].items()},
            "separated": [rl.cand_str(c) for c in run["apart"]],
            "bench_file": doc is not None, "bench_stale": [] if doc is None else bench_lib.stale(doc, datetime.date.today()), "bad_rows": run["bad"]}


def substitute_line(s):
    if s["used"] is None:
        return f"SUBSTITUTE best={' -> '.join(s['best'])} (P {s['best_P']:.2f}, {s['best_cost']:.2f} %5h) blocked: {s['gate']} -> none available"
    return (f"SUBSTITUTE best={' -> '.join(s['best'])} (P {s['best_P']:.2f}, {s['best_cost']:.2f} %5h) blocked: {s['gate']} -> using {' -> '.join(s['used'])} "
            f"(P {s['used_P']:.2f}, {s['used_cost']:.2f} %5h); expected: P {s['dP']:+.2f}, cost {s['dcost']:+.2f} %5h, score {s['dscore']:+.3f}")


def print_report(rep, res):
    print(f"kind {rep['kind']}  sigma_u {rep['sigma_u']}  outcomes {rep['outcomes']} (effective {rep['outcomes_eff']}; observational: own outcomes not randomised)")
    if rep["project"] is None:
        print("project none (outside a repo or '?'): pooled scores")
    else:
        print(f"project {rep['project']}: {rep['project_outcomes']} own outcome(s) in {rep['kind']}"
              + ("; below route.project_min_n: the project term rests on few rows, the PM judges whether to follow BEST" if rep["project_thin"] else ""))
    if rep["no_prior"]:
        print(f"no prior for kind {rep['kind']}: no benchmark source proxies it (a local Terminal-Bench file could); P from own outcomes + seeds only")
    if not rep["bench_file"]:
        print("no benchmark file: no prior (n0 0)")
    for w in rep["bench_stale"]:
        print("benchmarks " + w)
    print(f"{'#':>2}  {'chain':<58} {'P':>4} {'(80 %)':<11} {'E%5h':>5} {'score':>6}  own/n0   prior")
    for i, e in enumerate(rep["chains"], 1):
        p80 = f"({e['P80'][0]:.2f}-{e['P80'][1]:.2f})"
        cost = f"{e['cost']:.2f}" + ("" if e["priced"] else "?")
        print(f"{i:>2}  {' -> '.join(e['chain']):<58} {e['P']:.2f} {p80:<11} {cost:>5} {e['score']:>6.2f}  {e['own_n']:g}/{'+'.join(map(str, e['n0']))}   {'+'.join(e['prior'])}")
    if rep["unscored"]:
        print(f"    {rep['unscored']} unscored chain(s) not listed: a link has neither own outcomes in the kind nor a benchmark prior for it")
    pn = rep["pinned"]
    if rep["pick"] is None and pn:
        print(f"BEST {pn['cell']}  (route.pin.{rep['kind']}; no scored chain; pin not available: {pn['fallback']})")
    elif rep["pick"] is None:
        why = "every candidate gated" if not res["chains"] else "no scored chain available (own outcomes or a benchmark prior for the kind)"
        print(f"BEST none: {why}, and no route.pin.{rep['kind']}")
    else:
        why = "" if not rep["tie"] else "  (tie: incumbent or fewest own outcomes)"
        print(f"BEST {' -> '.join(rep['pick'])}{why}")
    if pn and rep["pick"] is not None:
        data = "none" if pn["data_pick"] is None else " -> ".join(rl.cand_str(c) for c in res["chains"][pn["data_pick"]]["chain"])
        print(f"PIN route.pin.{rep['kind']} = {pn['cell']}" + (" (gated or not a candidate: data pick used)" if pn["index"] is None else "") + f"; data would pick {data}")
    if rep["substitute"]:
        print(substitute_line(rep["substitute"]))
    if rep["separated"]:
        print(f"separate: {len(rep['separated'])} candidate(s) kept off the other class's budgets (route.separate)")
    for k, v in rep["gated"].items():
        print(f"gated {k}: {v}")
    if rep["bad_rows"]:
        print(f"{rep['bad_rows']} log line(s) not a v1 routing row, skipped", file=sys.stderr)


def cmd_rank(a):
    run = run_rank(a)
    rep = report(a, run)
    if a.json:
        print(json.dumps(rep, indent=1))
    else:
        print_report(rep, run["res"])


def _log_cli(a, args):
    rl.main((["--state", a.state] if a.state else []) + args)


def cmd_record(a):
    _log_cli(a, ["outcome", a.task, "--outcome", a.outcome] + (["--candidate", a.candidate] if a.candidate else []) + (["--project", a.project] if a.project else []))


def cmd_audit(a):
    _log_cli(a, ["audit"] + (["--all"] if a.all else []) + (["--project", a.project] if a.project else []))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--state", help="state root (default ~/.agent-pm-kit)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("rank", help="rank chains for a kind and print BEST (read-only; the dispatch row is the hook's)")
    p.add_argument("kind", choices=rl.KINDS)
    p.add_argument("--providers", nargs="+", choices=rl.HARNESSES, help="harnesses this session offers (default all)")
    p.add_argument("--cand", action="append", help="candidate 'model effort harness @budget' (repeat; default: benchmark + outcome cells)")
    p.add_argument("--sigma-task", type=float, default=rm.SIGMA_TASK, help=f"task-effect sd (default {rm.SIGMA_TASK}; unfitted)")
    p.add_argument("--no-seeds", action="store_true", help="leave out the backfill seeds (own log only)")
    p.add_argument("--project", help="repo dir whose outcomes the scores learn from (default: the current dir's repo); '?' = pool only")
    p.add_argument("--json", action="store_true")
    p.set_defaults(run=cmd_rank)
    r = sub.add_parser("record", help="append an outcome row (route_log outcome)")
    r.add_argument("task")
    r.add_argument("--outcome", required=True, choices=rl.OUTCOMES)
    r.add_argument("--candidate", help="attempt candidate (default: the task's only open attempt in the project)")
    r.add_argument("--project", help="repo dir whose attempt this closes (default: the current dir's repo); '?' = rows without a project")
    r.set_defaults(run=cmd_record)
    u = sub.add_parser("audit", help="the project's open attempts with their worker's last activity (route_log audit)")
    u.add_argument("--project", help="repo dir (default: the current dir's repo); '?' = rows without a project")
    u.add_argument("--all", action="store_true", help="every project, '?' included")
    u.set_defaults(run=cmd_audit)
    a = ap.parse_args(argv)
    try:
        a.run(a)
    except ValueError as e:
        ap.error(str(e))


if __name__ == "__main__":
    main()
