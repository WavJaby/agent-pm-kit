# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Worker routing: rank model chains per task kind, pick, record outcomes, audit.

rank: chains s -> t for a task kind, printed; writes nothing (the dispatch row is the dispatch hook's: route_log hook). record / audit: outcomes and open attempts. offer: the offered model list.

rank KIND: the top scored chains over the candidates, best first: P final (80 % interval over the Laplace draws), E[%5h], score, own outcomes vs prior n0, prior source; then BEST.
  BEST = the chosen chain among eligible ones (scored, escalation backed): top unless the top set is a tie (P(top beats next) < route_model.TIE_PROB) -> the incumbent (last dispatch of this kind) when tied,
  else the fewest own outcomes among tied chains whose P 80 % interval overlaps the top's. Escalation gate: a chain s -> t is never BEST (nor the pin's chain) below
  route_model.ESC_MIN own escalations of (kind, s cell, t cell) (a task's failed attempt on s, then its next attempt on t with a result; pooled over projects); its row shows
  'esc k/N data-only', and when it outscores BEST one DATA-ONLY line names it with k of N. Unscored chain (a link with neither own outcomes in the kind nor a benchmark prior for it):
  never BEST (route.pin may still name it), not listed: one count line. No scored chain available -> BEST = route.pin's cell when the kind has one (gated or not a candidate:
  its reason printed), else BEST none, naming the missing pin.
  Project: scores are the caller's project's (--project, default the cwd's project root, route_log.caller_project; outside a project or '?' -> the pool): route_model's p_j + q_jk + r_jck,
  sd route.sigma_p_logit. One `project` line gives the project's own closed outcomes in the kind; below route.project_min_n it says the term rests on few rows: the PM judges BEST.
  Observational: own outcomes were not randomised (the easier tasks went to the cheaper model); kind is the only adjustment.
record TASK --outcome done|fail|abandoned [--project DIR|'?']: route_log outcome, the caller's project only. audit [--all]: route_log audit, the caller's project unless --all. Both run route_log's own CLI (one implementation).
Candidates: --cand 'model effort harness @budget' (repeat; bypasses the offered list); default = every benchmark-row cell with a real effort (harness 'any' -> the vendor's: HARNESS_OF) and every outcome cell, kept by the offered list, plus the pinned cell (bypasses it), x the budgets of its harness (quota_status.statuses; antigravity: the model's quota group only). A harness without a reading -> budget 'none', gated.
Offered list: the ids this host can start, newest version first per family; family = quota_parse.family(id, offered=True) (GPT tiers, Gemini codenames).
  Discovered (offer_lib): codex's models_cache.json of every Codex home, read at rank time; antigravity's `agy models` as cached by `offer --refresh` (rank never calls the network).
  Config route.offer (space-separated ids, newest first per family; '' = discovered) is the manager's override, used as is.
  Default candidates keep each listed family's first id; a family not listed is unfiltered; older ids stay in the fit.
  Claude families are never discovered: no list command, and versions share one model key ('opus'), so neither the filter nor NEWER names a Claude version.
  rank prints NEWER <id> (<family>) for a benchmark row or logged cell of a higher version than the family's first id: run `offer --refresh` (codex's list updates when codex runs).
  A source without a list is named in one line; none at all -> no filter.
offer [--refresh]: prints the discovered list, its sources and any override; --refresh runs `agy models` first.
Account (the chain's @budget): one mechanism, the score. quota_status 'price' per budget (none = 1, on pace) puts burn / unlimited first (0), then Sprint, then Normal, Savings last
  (price clamped to the applied mode's band; inside a band the lower scarcity first, equal prices: furthest behind its linear share first, budget_order); 'gate' (Stop, Hold5h,
  stale reading, kind_gates: research in Savings) drops a budget. route.separate keeps each model family on its class of account (burn / pace) while that class has a usable budget, so each account's quota log
  is dominated by one model (quota_fit weights): a hard preference, not a score term (its worth has no measured price); off once the weights are fitted.
  Unconstrained best gated -> one SUBSTITUTE line:
  SUBSTITUTE best=<chain> (P, E%5h) blocked: <gate> -> using <chain> (P, E%5h); expected: P, cost, score deltas (used - best; a budget gated by quota has no price: scored at 1).
TRIAL (one line per kind, under BEST): a model on its lowest open rung of route.trial.ladder is tried on that rung's kinds; open lines print before stopped ones.
  Count: own closed outcomes per model x kind, pooled over projects; each kind of the rung needs route.trial.min_n. Climb: the model's best cell per kind has a P 80 % lower bound >=
  the next rung's scored pinned cells' highest lower bound - route.trial.margin_p; no scored pin -> the rung stays open. A failed climb prints 'TRIAL <model>: stopped at rung N'.
  No line on a Savings, Stop or Hold5h budget, or for a model in route.trial.off. The manager approves each trial pin: tools/config.py set route.pin.KIND '<cell>' --for DUR.
Config (tools/config.py): route.pin {kind: 'model effort[@harness]' | off} -> BEST = the top scored chain starting with that cell, else that cell alone; the data pick printed beside it;
  route.forbid {name: {model?, harness?, kind?} | off} -> gate; route.separate {family: burn | pace | off} -> separate(); route.seed_weight_n -> pseudo-count of the backfill seeds per cell; route.trial.* -> the TRIAL line; route.offer -> overrides the discovered offered list.
Data: route_model.SEEDS (backfill) + the log's closed attempts; benchmark prior via bench_lib.load (data/benchmarks.json + <state>/routing/benchmarks.local.json). No download (setup step 7): no benchmark rows, so no benchmark candidates and no prior; rank runs on own outcomes + seeds (--cand for other models). A kind no source proxies prints 'no prior for kind X'.

Reads: <state>/routing/log.jsonl, <state>/usage-log.jsonl, accounts.json, the benchmark files, delegation-orchestrator config (route.*), the offered-list sources (offer_lib); audit also reads Claude transcripts (route_log)
Writes: <state>/routing/log.jsonl (record); <state>/routing/agy-models.json (offer --refresh)
Default: read-only
"""
import argparse, datetime, json, os, re, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
import _config  # noqa: E402
import _paths  # noqa: E402
import bench_lib  # noqa: E402
import offer_lib  # noqa: E402
import quota_lib  # noqa: E402
import quota_parse  # noqa: E402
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
    pol = quota_lib.policies()
    out = {}
    for h, p in PLATFORM_OF.items():
        sts = qs.statuses(p, now, log=os.path.join(state or _paths.state_root(), "usage-log.jsonl"))
        out[h] = sorted(({"budget": rl.budget_id(x["acct"]), "group": x["acct"], "plan": x["acct"] if p in quota_lib.WINDOW_PLATFORMS else quota_lib.plan_key(pol, x["acct"]), "price": x["price"], "gate": x["gate"], "mode": x["mode"], "policy": x["policy"], "ahead": x["ahead"]}
                         for x in sts), key=budget_order)
    return out


def read_fits(state=None):
    """-> (fits.json doc, its written epoch) from <state>/routing/fits.json (quota_fit --write-fits); no file -> (None, None): every cost unfitted."""
    import quota_fit
    path = quota_fit.fits_path(state)
    if not os.path.exists(path):
        return None, None
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    return doc, doc.get("written")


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


def offers(cfg):
    """route.offer ('id id ...', newest first per family) -> {family: [ids]}; '' -> {} (no filter). An id with no family is refused: it could never match a candidate."""
    out = {}
    for i in cfg["route.offer"].split():
        f = quota_parse.family(i, offered=True)
        if f is None:
            raise ValueError(f"route.offer {i!r}: no family (Claude PRICE family, GPT tier or Gemini codename)")
        out.setdefault(f, []).append(i)
    return out


def offered(key, offer):
    """Candidate model key kept by route.offer: True for a family not listed and for its first (newest) id; False for a later id of a listed family."""
    ids = offer.get(quota_parse.family(key, offered=True))
    return not ids or rm.model_key(ids[0]) == key


def newer(offer, rows, keys):
    """-> sorted [(id, family)]: ids that benchmark rows (raw model) or logged cells (model key) name in a listed family, of a higher version than its first id and not listed
    (an older unlisted id is a retired one). Claude versions share one key: never NEWER."""
    out = set()
    for name in [r["model"] for r in rows] + list(keys):
        f = quota_parse.family(name, offered=True)
        if f in offer and rm.model_key(name) not in {rm.model_key(i) for i in offer[f]} and offer_lib.version(name) > offer_lib.version(offer[f][0]):
            out.add((name, f))
    return sorted(out)


def candidates(a, doc, obs, buds, pin, offer):
    """-> (candidate dicts, prices {budget: price}, blocked {budget: reason}). --cand (bypasses offer), else every benchmark / outcome cell offer keeps, and the pinned cell (bypasses it), x its harness's budgets."""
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
    cells = {c for c in bench_cells(doc) | {o["cell"] for o in obs} if offered(c[0], offer)} | ({pin} if pin else set())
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


def ladder_of(text):
    """route.trial.ladder 'kind kind / kind' -> rungs [[kind, ...], ...], easiest first. Each kind of route_log.KINDS in one rung at most."""
    rungs = [r.split() for r in text.split("/")]
    flat = [k for r in rungs for k in r]
    if not flat or not all(rungs) or len(set(flat)) != len(flat) or set(flat) - set(rl.KINDS):
        raise ValueError(f"route.trial.ladder {text!r}: rungs 'kind kind / kind', each kind of route_log.KINDS in one rung at most")
    return rungs


def trial(kind, cands, modes, obs, own_obs, view, cfg, sigma_u, costed):
    """-> None, or the TRIAL line's state (trial_text). cands: past the gates; modes {budget: quota mode}; obs: fit observations (own + seeds); own_obs: own closed outcomes.
    Rung climb: each kind of the rung reaches route.trial.min_n own outcomes; then the model's best cell per kind has a P 80 % lower bound >= the next rung's scored
    pinned cells' highest lower bound - route.trial.margin_p; no scored pin -> the rung stays open. Savings budgets and route.trial.off models get no line."""
    rungs = ladder_of(cfg["route.trial.ladder"])
    rung_k = next((i for i, r in enumerate(rungs) if kind in r), None)
    off = {rm.model_key(k) for k, v in cfg["route.trial.off"].items() if v == "off"}
    usable = [c for c in cands if modes.get(c["budget"]) != "Savings" and rm.model_key(c["model"]) not in off]
    if rung_k is None or not usable:
        return None
    n_min, margin = cfg["route.trial.min_n"], cfg["route.trial.margin_p"]
    pins = {k: parse_pin(cfg["route.pin"].get(k, "off")) for r in rungs for k in r}
    own, own_w = {}, {}
    for o in own_obs:
        own[(o["cell"][0], o["kind"])] = own.get((o["cell"][0], o["kind"]), 0) + 1
    for o in obs:
        own_w[(o["cell"], o["kind"])] = own_w.get((o["cell"], o["kind"]), 0.0) + o.get("w", 1.0)
    query = {(rm.cell_of(c), kind) for c in usable} | {(p, k) for k, p in pins.items() if p}
    m = rm.fit(obs, sorted(query), view, sigma_u=sigma_u, sigma_p=cfg["route.sigma_p_logit"])
    D, memo = m.draws(rm.DRAWS), {}

    def p_of(cell, k):
        """-> (mean, P 80 % lower, upper, scored, prior source) of the cell's P in kind k, pooled (no project term)."""
        if (cell, k) not in memo:
            r, z = m.row(cell, k)
            P = rm.chain_p(z + D @ r, None, sigma_u)[1]
            src = m.pri[(cell, k)][2]
            memo[(cell, k)] = (float(P.mean()), float(np.quantile(P, 0.1)), float(np.quantile(P, 0.9)), rm.scored(src, own_w.get((cell, k), 0.0)), src)
        return memo[(cell, k)]

    def best_lo(mod, k):
        cells = sorted({o["cell"] for o in own_obs if o["cell"][0] == mod and o["kind"] == k})
        return p_of(max(cells, key=lambda c: p_of(c, k)[0]), k)[1] if cells else 0.0

    def threshold(k):
        """-> highest P 80 % lower bound of rung k's scored pinned cells - margin; None when none of them is scored."""
        lows = [p_of(pins[x], x)[1] for x in rungs[k] if pins[x] and p_of(pins[x], x)[3]]
        return max(lows) - margin if lows else None

    def state(mod):
        """-> (state, rung index): open = a rung short of min_n, or its climb undecidable; stopped = climb failed; done = every rung passed."""
        for k, r in enumerate(rungs):
            if any(own.get((mod, x), 0) < n_min for x in r):
                return "open", k
            if k + 1 == len(rungs):
                break
            T = threshold(k + 1)
            if T is None:
                return "open", k
            if min(best_lo(mod, x) for x in r) < T:
                return "stopped", k
        return "done", len(rungs) - 1

    picks = []
    for mod in sorted({rm.model_key(c["model"]) for c in usable}):
        st, k = state(mod)
        if k != rung_k or st == "done":
            continue
        mine = [c for c in usable if rm.model_key(c["model"]) == mod]
        best = max(mine, key=lambda c: (p_of(rm.cell_of(c), kind)[3], p_of(rm.cell_of(c), kind)[0]))
        mean, _lo, _hi, scored, _src = p_of(rm.cell_of(best), kind)
        picks.append((st != "open", not scored, -mean, mod, st, best))
    if not picks:
        return None
    _, _, _, mod, st, c = min(picks, key=lambda p: p[:4])
    cell = rm.cell_of(c)
    mean, lo, hi, scored, src = p_of(cell, kind)
    info = costed(c)
    return {"model": mod, "cell": rm.cell_str(cell), "budget": c["budget"], "mode": modes.get(c["budget"]), "usd": info["usd"], "pct5h": info["pct5h"],
            "state": st, "rung": rung_k + 1, "rungs": len(rungs), "counts": {x: own.get((mod, x), 0) for x in rungs[rung_k]}, "min_n": n_min,
            "P": [mean, lo, hi] if scored else None, "prior": src}


def trial_text(t):
    """TRIAL line (one per kind, under BEST): an open rung -> the facts of the manager question; a failed climb -> stopped at that rung."""
    if t["state"] == "stopped":
        return f"TRIAL {t['model']}: stopped at rung {t['rung']}"
    budget = f"@{t['budget']}" + (f" ({t['mode']})" if t["mode"] else "")
    own = ", ".join(f"{k} {n}/{t['min_n']}" for k, n in t["counts"].items())
    P = "P unscored" if t["P"] is None else f"P {t['P'][0]:.2f} ({t['P'][1]:.2f}-{t['P'][2]:.2f}) prior {t['prior']}"
    usd = "unpriced" if t["usd"] is None else f"{t['usd']:.3f} $/task"
    pct = "unfitted" if t["pct5h"] is None else f"{t['pct5h']:.2f} %5h"
    return f"TRIAL {t['cell']} {budget}: own {own} (rung {t['rung']}/{t['rungs']}); {P}; cost {usd}, {pct}; ask the manager before a trial pin"


def run_rank(a):
    cfg = _config.effective("delegation-orchestrator")
    rows, bad = rl.read_rows(a.state)
    own_obs = rm.log_obs(rows)
    obs = ([] if a.no_seeds else rm.seed_obs(cfg["route.seed_weight_n"])) + own_obs
    doc, _lp = bench_lib.load(a.state)
    view = rm.bench_view(doc)
    pin = parse_pin(cfg["route.pin"].get(a.kind, "off"))
    buds = kind_gates(budgets(time.time(), a.state), a.kind)
    plans = {b["budget"]: b["plan"] for lst in buds.values() for b in lst}
    fdoc, fwritten = read_fits(a.state)
    fits = rm.fits_view(fdoc)
    done = [(x["task"], x["kind"], rm.cell_of(x["candidate"])) for x in rl.attempts(rows) if x["outcome"] == "done"]
    own_cost, ref, ref_src = rm.cost_refs(done, fits, view)
    costed =lambda c: rm.cost_of(rm.cell_of(c), a.kind, plans.get(c["budget"]), view, fits, own_cost, ref)  # noqa: E731
    offer, missing = (offers(cfg), []) if cfg["route.offer"].split() else offer_lib.discover(a.state)
    cands, prices, blocked = candidates(a, doc, obs, buds, pin, offer)
    nw = newer(offer, [] if doc is None else doc["rows"], [o["cell"][0] for o in own_obs])
    cands, apart = separate(cands, buds, cfg)
    if not cands:
        raise ValueError("no candidates: pass --cand, or add outcomes (benchmark rows come from the setup step 7 download)")
    fb = forbids(cfg)
    modes = {b["budget"]: b["mode"] for lst in buds.values() for b in lst}
    usable = [c for c in cands if rm.gate(c, a.kind, a.providers, fb, blocked) is None]
    tr = trial(a.kind, usable, modes, obs, own_obs, view, cfg, a.sigma_task, costed)
    kw = dict(prices=prices, providers=a.providers, forbid=fb, blocked=blocked, incumbent=incumbent(rows, a.kind), plans=plans, fits=fits, done=done)
    try:
        proj = rl.caller_project(a.project)
    except ValueError:
        proj = rl.LEGACY  # outside a project: pool only
    proj = None if proj == rl.LEGACY else proj
    res = rm.rank(a.kind, cands, obs, view, sigma_u=a.sigma_task, sigma_p=cfg["route.sigma_p_logit"], project=proj, **kw)
    res["pinned"] = None
    if pin:
        own = [i for i, e in enumerate(res["chains"]) if e["eligible"] and rm.cell_of(e["chain"][0]) == pin]
        alone = [i for i, e in enumerate(res["chains"]) if len(e["chain"]) == 1 and rm.cell_of(e["chain"][0]) == pin]
        hit = own or alone  # an unscored or escalation-unbacked chain never stands for the pin: its order among chains carries no evidence
        res["pinned"] = {"cell": rm.cell_str(pin), "data_pick": res["pick"], "index": hit[0] if hit else None}
        if hit:
            res["pick"], res["tie"] = hit[0], False
        elif res["pick"] is None:  # no data pick and no available pinned chain: the pin is still the manager's choice for the kind -> it is the answer, with why it is not available
            why = sorted({v for k, v in res["gated"].items() if rm.cell_of(rl.candidate(k)) == pin})
            res["pinned"]["fallback"] = "; ".join(why) or "not a candidate"
    proj_n = sum(1 for o in obs if proj and o.get("project") == proj and o["kind"] == a.kind)
    return {"res": res, "doc": doc, "view": view, "bad": bad, "project": proj, "project_n": proj_n, "project_min": cfg["route.project_min_n"], "n_obs": len(obs), "n_eff": round(sum(o["w"] for o in obs), 1), "buds": buds, "apart": apart, "trial": tr, "offer": offer, "offer_missing": missing, "newer": nw,
            "fits_written": fwritten, "c_ref": ref, "c_ref_src": ref_src}


def _summary(e):
    P = np.asarray(e["P"])
    return {"chain": [rl.cand_str(c) for c in e["chain"]], "P": round(float(P.mean()), 3), "P80": [round(float(np.quantile(P, q)), 3) for q in (0.1, 0.9)],
            "cost": round(e["cost"], 2), "usd": e["usd"], "usd_src": e["usd_src"], "pct5h": e["pct5h"], "score": round(float(np.mean(e["S"])), 3), "own_n": round(e["own_n"], 1), "n0": e["n0"], "prior": e["src"], "scored": e["scored"],
            "esc": e["esc"], "eligible": e["eligible"]}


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
            "data_only": None if res["data_only"] is None else _summary(res["data_only"]), "esc_min": rm.ESC_MIN,
            "substitute": substitute(res), "trial": run["trial"], "pinned": res["pinned"], "gated": res["gated"],
            "budgets": {h: [{k: b[k] for k in ("budget", "mode", "policy", "price", "gate")} for b in lst] for h, lst in run["buds"].items()},
            "separated": [rl.cand_str(c) for c in run["apart"]],
            "bench_file": os.path.exists(bench_lib.local_path(a.state)), "bench_stale": bench_lib.stale(doc, datetime.date.today()), "bad_rows": run["bad"], "offer": run["offer"], "offer_missing": run["offer_missing"], "newer": [{"id": i, "family": f} for i, f in run["newer"]],
            "fits_written": run["fits_written"], "c_ref": {(k or "pooled"): v for k, v in run["c_ref"].items()}, "c_ref_src": run["c_ref_src"]}


def substitute_line(s):
    if s["used"] is None:
        return f"SUBSTITUTE best={' -> '.join(s['best'])} (P {s['best_P']:.2f}, {s['best_cost']:.2f} %5h) blocked: {s['gate']} -> none available"
    return (f"SUBSTITUTE best={' -> '.join(s['best'])} (P {s['best_P']:.2f}, {s['best_cost']:.2f} %5h) blocked: {s['gate']} -> using {' -> '.join(s['used'])} "
            f"(P {s['used_P']:.2f}, {s['used_cost']:.2f} %5h); expected: P {s['dP']:+.2f}, cost {s['dcost']:+.2f} %5h, score {s['dscore']:+.3f}")


def print_report(rep, res):
    print(f"kind {rep['kind']}  sigma_u {rep['sigma_u']}  outcomes {rep['outcomes']} (effective {rep['outcomes_eff']}; observational: own outcomes not randomised)")
    if rep["project"] is None:
        print("project none (outside a project or '?'): pooled scores")
    else:
        print(f"project {rep['project']}: {rep['project_outcomes']} own outcome(s) in {rep['kind']}"
              + ("; below route.project_min_n: the project term rests on few rows, the PM judges whether to follow BEST" if rep["project_thin"] else ""))
    if rep["no_prior"]:
        print(f"no prior for kind {rep['kind']}: no benchmark data for it (no proxy, or no download: setup step 7); P from own outcomes + seeds only")
    if not rep["bench_file"]:
        print("no benchmark download (setup step 7): no prior (n0 0)")
    fw = rep["fits_written"]
    print("fits: none (quota_fit --write-fits has not run): every cost unfitted" if fw is None
          else f"fits: written {datetime.datetime.fromtimestamp(fw):%Y-%m-%d %H:%M} ({(time.time() - fw) / 3600:.1f} h old)")
    if rep["c_ref"]:
        src = {"own": "own done tasks", "prior": "benchmark prior (task_cost x plan w5)"}[rep["c_ref_src"]]
        print(f"C_REF from {src}: " + ", ".join(f"{k} {v:.2f}" for k, v in rep["c_ref"].items()))
    else:
        print("C_REF: none (no done task with a fits row, no benchmark task_cost on a plan weight): cost terms off")
    for w in rep["bench_stale"]:
        print("benchmarks " + w)
    if rep["offer_missing"]:
        print(f"offered list: none from {', '.join(rep['offer_missing'])}; " + ("those families are unfiltered" if rep["offer"] else "no filter (every benchmark row and logged cell is a candidate)"))
    for n in rep["newer"]:
        print(f"NEWER {n['id']} ({n['family']})")
    print(f"{'#':>2}  {'chain':<58} {'P':>4} {'(80 %)':<11} {'$/task':>14} {'%5h':>9} {'score':>6}  own/n0   prior")
    for i, e in enumerate(rep["chains"], 1):
        p80 = f"({e['P80'][0]:.2f}-{e['P80'][1]:.2f})"
        src = "+".join(s or "?" for s in e.get("usd_src", ()))
        usd = "unpriced" if e["usd"] is None else (f"{e['usd']:.3f} {src}" if src else f"{e['usd']:.3f}")
        pct = "unfitted" if e["pct5h"] is None else f"{e['pct5h']:.2f}"
        esc = "" if e["esc"] is None else f"  esc {e['esc']}/{rep['esc_min']}" + ("" if e["eligible"] else " data-only")
        print(f"{i:>2}  {' -> '.join(e['chain']):<58} {e['P']:.2f} {p80:<11} {usd:>14} {pct:>9} {e['score']:>6.2f}  {e['own_n']:g}/{'+'.join(map(str, e['n0']))}   {'+'.join(e['prior'])}{esc}")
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
    if rep["data_only"]:
        d = rep["data_only"]
        print(f"DATA-ONLY {' -> '.join(d['chain'])} (P {d['P']:.2f}, score {d['score']:.2f}): own escalations {d['esc']} of {rep['esc_min']}; "
              "its second link after a failure is modelled (sigma_u), not measured: not BEST")
    if rep["substitute"]:
        print(substitute_line(rep["substitute"]))
    if rep["trial"]:
        print(trial_text(rep["trial"]))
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


def cmd_offer(a):
    """Prints the offered list rank would use; --refresh first re-reads `agy models`. A failed refresh keeps the cache and exits 1."""
    failed = None
    if a.refresh:
        try:
            print(f"antigravity: {offer_lib.refresh_agy(a.state)} id(s) cached in {offer_lib.agy_cache(a.state)}")
        except ValueError as e:
            failed = f"antigravity refresh failed, cache unchanged: {e}"
    cfg = _config.effective("delegation-orchestrator")
    offer, missing = offer_lib.discover(a.state)
    t = offer_lib.agy_cached(a.state)[1]
    if t:
        print(f"antigravity list fetched {datetime.datetime.fromtimestamp(t).isoformat(sep=' ', timespec='minutes')}")
    for m in missing:
        print(f"no list from {m}")
    if cfg["route.offer"].split():
        print(f"route.offer is set: rank uses it, not the discovered list ({cfg['route.offer']})")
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
    p.add_argument("--cand", action="append", help="candidate 'model effort harness @budget' (repeat; default: benchmark + outcome cells, newest per offered family)")
    p.add_argument("--sigma-task", type=float, default=rm.SIGMA_TASK, help=f"task-effect sd (default {rm.SIGMA_TASK}; unfitted)")
    p.add_argument("--no-seeds", action="store_true", help="leave out the backfill seeds (own log only)")
    p.add_argument("--project", help="project dir whose outcomes the scores learn from (default: the current dir's project root); '?' = pool only")
    p.add_argument("--json", action="store_true")
    p.set_defaults(run=cmd_rank)
    o = sub.add_parser("offer", help="print the offered model list; --refresh re-reads `agy models`")
    o.add_argument("--refresh", action="store_true", help="run `agy models` (network, a few seconds) and cache its ids; codex's list is read live")
    o.set_defaults(run=cmd_offer)
    r = sub.add_parser("record", help="append an outcome row (route_log outcome): done = gates passed, review accepted, merged; fail = gates not passed or review rejected; abandoned = replaced or lost")
    r.add_argument("task")
    r.add_argument("--outcome", required=True, choices=rl.OUTCOMES)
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
