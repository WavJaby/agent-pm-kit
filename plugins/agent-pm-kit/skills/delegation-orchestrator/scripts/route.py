# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Worker routing: rank model chains per task kind, pick, record outcomes, audit.

rank / pick: chains s -> t for a task kind; pick writes the dispatch row. record / audit: outcomes and open attempts.

rank KIND: chains over the candidates, best first: P final (80 % interval over the Laplace draws), E[%5h], score, own outcomes vs prior n0, prior source; then BEST.
  BEST = the chosen chain: top unless the top set is a tie (P(top beats next) < route_model.TIE_PROB) -> the incumbent (last dispatch of this kind) when tied, else the fewest own outcomes.
  When the unconstrained best (gated budgets at price 1) is gated, a 'best' line names it and its gate. Sensitivity: the top chain at sigma_u x0.5 and x2; FLIP when it changes.
  Observational: own outcomes were not randomised (the easier tasks went to the cheaper model); kind and the x features are the only adjustment.
pick KIND --task T: rank, then append the dispatch row of BEST (route_log.dispatch_row: chain, candidate s, rank, score, best + gate, tie).
record TASK --outcome done|fail|abandoned: route_log outcome. audit: route_log audit. Both run route_log's own CLI (one implementation).
Candidates: --cand 'model effort harness @budget' (repeat); default = every cell of the benchmark rows and of the outcomes x the budgets --budget names for its harness (default 'any').
Prices: --price BUDGET=PI scarcity per budget (default 1 = on pace); placeholder until quota_status prints 'price'. --stop BUDGET: gate (later: the budget's applied mode Stop).
Data: route_model.SEEDS (backfill) + the log's closed attempts; benchmark prior from data/benchmarks.json + <state>/routing/benchmarks.json; no file = no prior (n0 0).

Reads: <state>/routing/log.jsonl, the benchmark files; audit also reads Claude transcripts (route_log)
Writes: <state>/routing/log.jsonl (pick, record)
Default: read-only
"""
import argparse, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
import _paths  # noqa: E402
import route_log as rl  # noqa: E402
import route_model as rm  # noqa: E402

TOP = 5  # chains printed


def _pairs(vals, name):
    """['K=V', ..] -> [(K, V), ..]; ValueError on an item without '='."""
    out = []
    for v in vals or []:
        k, sep, x = v.partition("=")
        if not sep or not k:
            raise ValueError(f"{name} {v!r}: want KEY=VALUE")
        out.append((k, x))
    return out


def prices(a):
    try:
        return {k: float(v) for k, v in _pairs(a.price, "--price")}
    except ValueError as e:
        raise ValueError(f"--price: {e}") from None


def candidates(a, bench, obs):
    """-> candidate dicts: --cand, else every benchmark-row cell and outcome cell x its harness's --budget list."""
    if a.cand:
        return [rl.candidate(c) for c in a.cand]
    budgets = {}
    for h, b in _pairs(a.budget, "--budget"):
        budgets.setdefault(h, []).append(b)
    cells = {(rm.model_key(r["model"]), r.get("effort"), r.get("harness")) for r in bench["rows"]} | {o["cell"] for o in obs}
    out = []
    for m, e, h in sorted(c for c in cells if None not in c and c[2] in rl.HARNESSES):
        for b in budgets.get(h, ["any"]):
            out.append(rl.candidate({"model": m, "effort": e, "harness": h, "budget": b}))
    return out


def incumbent(rows, kind):
    """-> key tuple of the last dispatched chain of this kind, None when none."""
    last = [r for r in rows if r["type"] == "dispatch" and r["kind"] == kind]
    return None if not last else tuple(rl.cand_str(c) for c in last[-1]["chain"])


def run_rank(a):
    rows, bad = rl.read_rows(a.state)
    obs = ([] if a.no_seeds else rm.seed_obs()) + rm.log_obs(rows)
    bench = rm.load_bench(rm.bench_paths(a.state))
    cands = candidates(a, bench, obs)
    if not cands:
        raise ValueError("no candidates: pass --cand, or add benchmark rows / outcomes")
    kw = dict(prices=prices(a), files=a.files, root_cause=a.root_cause, providers=a.providers, stop=tuple(a.stop or ()),
              incumbent=incumbent(rows, a.kind))
    res = rm.rank(a.kind, cands, obs, bench, sigma_u=a.sigma_task, **kw)
    sens = {f: rm.rank(a.kind, cands, obs, bench, sigma_u=a.sigma_task * f, **kw) for f in (0.5, 2.0)}
    return res, sens, bench, bad, len(obs)


def _summary(e):
    P = np.asarray(e["P"])
    return {"chain": [rl.cand_str(c) for c in e["chain"]], "P": round(float(P.mean()), 3), "P80": [round(float(np.quantile(P, q)), 3) for q in (0.1, 0.9)],
            "cost": round(e["cost"], 2), "priced": e["priced"], "score": round(float(np.mean(e["S"])), 3), "own_n": e["own_n"], "n0": e["n0"], "prior": e["src"]}


def _top_key(r):
    return None if r["pick"] is None else r["chains"][r["pick"]]["key"]


def report(a, res, sens, bench, bad, n_obs):
    """-> JSON-able dict of the ranking (rank --json, pick's row source)."""
    age = rm.stale_days(bench, time.time())
    return {"kind": a.kind, "x": dict(zip(rm.FEATURES, rm.features(a.files, a.root_cause).tolist())), "sigma_u": a.sigma_task, "outcomes": n_obs,
            "chains": [_summary(e) for e in res["chains"][:TOP]], "pick": res["pick"], "tie": res["tie"],
            "best": None if res["best"] is None else {"chain": [rl.cand_str(c) for c in res["best"]["chain"]], "gate": res["best"]["gate"]},
            "gated": res["gated"], "flip": {str(f): _top_key(s) != _top_key(res) for f, s in sens.items()},
            "bench_age_days": None if age is None else round(age, 1), "bad_rows": bad}


def print_report(rep, res):
    print(f"kind {rep['kind']}  x {rep['x']}  sigma_u {rep['sigma_u']}  outcomes {rep['outcomes']} (observational: own outcomes not randomised)")
    if rep["bench_age_days"] is None:
        print("no benchmark file: no prior (n0 0)")
    elif rep["bench_age_days"] > rm.STALE_DAYS:
        print(f"benchmarks {rep['bench_age_days']:.0f} d old (> {rm.STALE_DAYS}): refresh them")
    print(f"{'#':>2}  {'chain':<58} {'P':>4} {'(80 %)':<11} {'E%5h':>5} {'score':>6}  own/n0   prior")
    for i, e in enumerate(rep["chains"], 1):
        p80 = f"({e['P80'][0]:.2f}-{e['P80'][1]:.2f})"
        cost = f"{e['cost']:.2f}" + ("" if e["priced"] else "?")
        print(f"{i:>2}  {' -> '.join(e['chain']):<58} {e['P']:.2f} {p80:<11} {cost:>5} {e['score']:>6.2f}  {e['own_n']}/{'+'.join(map(str, e['n0']))}   {'+'.join(e['prior'])}")
    if rep["pick"] is None:
        print("BEST none: every candidate gated")
    else:
        why = "" if not rep["tie"] else "  (tie: incumbent or fewest own outcomes)"
        print(f"BEST {' -> '.join(rl.cand_str(c) for c in res['chains'][rep['pick']]['chain'])}{why}")
    b = rep["best"]
    if b and b["gate"]:
        print(f"best if available: {' -> '.join(b['chain'])}  blocked: {b['gate']}")
    flips = [f for f, v in rep["flip"].items() if v]
    print("sensitivity sigma_u x0.5 / x2: " + ("FLIP at x" + ", x".join(flips) if flips else "same top"))
    for k, v in rep["gated"].items():
        print(f"gated {k}: {v}")
    if rep["bad_rows"]:
        print(f"{rep['bad_rows']} log line(s) not a v1 routing row, skipped", file=sys.stderr)


def cmd_rank(a):
    res, sens, bench, bad, n = run_rank(a)
    rep = report(a, res, sens, bench, bad, n)
    if a.json:
        print(json.dumps(rep, indent=1))
    else:
        print_report(rep, res)


def cmd_pick(a):
    res, sens, bench, bad, n = run_rank(a)
    if res["pick"] is None:
        raise ValueError("every candidate gated: nothing to dispatch")
    e = res["chains"][res["pick"]]
    row = rl.dispatch_row(time.time(), a.task, a.kind, e["chain"][0], chain=e["chain"], files=a.files, root_cause=a.root_cause, rank=res["pick"] + 1,
                          score=float(np.mean(e["S"])), best=res["best"], tie=res["tie"], session=a.session)
    rl.append([row], a.state)
    print_report(report(a, res, sens, bench, bad, n), res)
    print(f"dispatch {row['task']} {row['kind']} {rl.cand_str(row['candidate'])}")


def _log_cli(a, args):
    rl.main((["--state", a.state] if a.state else []) + args)


def cmd_record(a):
    _log_cli(a, ["outcome", a.task, "--outcome", a.outcome] + (["--candidate", a.candidate] if a.candidate else []))


def cmd_audit(a):
    _log_cli(a, ["audit"])


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--state", help="state root (default ~/.agent-pm-kit)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, fn, hlp in (("rank", cmd_rank, "rank chains for a kind (read-only)"), ("pick", cmd_pick, "rank, then append the dispatch row of BEST")):
        p = sub.add_parser(name, help=hlp)
        p.add_argument("kind", choices=rl.KINDS)
        p.add_argument("--files", type=int, help=f"files the brief names (> {rm.WIDE_FILES} = wide)")
        p.add_argument("--root-cause", action="store_true", help="the brief leaves a root cause open")
        p.add_argument("--providers", nargs="+", choices=rl.HARNESSES, help="harnesses this session offers (default all)")
        p.add_argument("--cand", action="append", help="candidate 'model effort harness @budget' (repeat; default: benchmark + outcome cells)")
        p.add_argument("--budget", action="append", help="HARNESS=BUDGET for default candidates (repeat; default 'any')")
        p.add_argument("--price", action="append", help="BUDGET=PI scarcity price (default 1 = on pace)")
        p.add_argument("--stop", action="append", help="budget in Stop: its candidates are gated")
        p.add_argument("--sigma-task", type=float, default=rm.SIGMA_TASK, help=f"task-effect sd (default {rm.SIGMA_TASK}; unfitted)")
        p.add_argument("--no-seeds", action="store_true", help="leave out the backfill seeds (own log only)")
        if name == "rank":
            p.add_argument("--json", action="store_true")
        else:
            p.add_argument("--task", required=True, help="task name: one token, no path")
            p.add_argument("--session", help="thread or session id, when known")
        p.set_defaults(run=fn)
    r = sub.add_parser("record", help="append an outcome row (route_log outcome)")
    r.add_argument("task")
    r.add_argument("--outcome", required=True, choices=rl.OUTCOMES)
    r.add_argument("--candidate", help="attempt candidate (default: the task's only open attempt)")
    r.set_defaults(run=cmd_record)
    sub.add_parser("audit", help="open attempts with their worker's last activity (route_log audit)").set_defaults(run=cmd_audit)
    a = ap.parse_args(argv)
    try:
        a.run(a)
    except ValueError as e:
        ap.error(str(e))


if __name__ == "__main__":
    main()
