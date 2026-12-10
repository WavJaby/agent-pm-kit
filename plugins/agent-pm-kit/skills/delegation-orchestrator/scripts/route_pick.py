"""Pure routing pick functions (req:317 D3 + A1): open cells, P, cost, room, closed, account order. No numpy, no I/O.

Open cells: trusted model (route.trust, cap), offered, on its vendor's harness. A kind on rung 0 opens to all; rung > 0 needs own results in the kind or >= route.climb_n own results on the rung below with pass rate >= route.bar; a kind on no rung opens only to models with own results in it. Open efforts = efforts with own results in the kind + lowest untried effort with P >= bar (with a benchmark prior), capped by trust.
P = (3 x p0 + done) / (3 + done + fail), p0 = sig(logit(0.9) + z - z_fallback). Good enough: P >= route.bar.
Cost = own median $ (>= OWN_MIN_N done tasks in cell x kind), else benchmark task_cost $ x fits.ratio; times plan w7 / w5.
Room = (100 - used7 - run7 - cost7) / (100 x hours_left / 168). Fable takes max(used7, scoped7).
Closed: stop, stale / no reading, used7 >= 100, used5 >= 100, left7 <= 0, used5 + run5 + spread x cost5 > 100 (skipped for unlimited), unfitted.
Order: burn / unlimited first, then highest room (cheapest cell on the same account always has highest room). No good-enough cell open -> route.fallback.<kind> on the account with most room.

Default: read-only (library; no CLI)
"""
import math
import statistics as st

import bench_lib as bl
import quota_lib as ql
import quota_parse

HARNESS_OF = {"claude": "claude-code", "gpt": "codex", "gemini": "antigravity"}
PLATFORM_OF = {"claude-code": "claude", "codex": "codex", "antigravity": "antigravity"}
FREE_POLICIES = ("burn", "unlimited")
N0 = {"good": 24, "fair": 10, "poor": 3, "none": 0}
N0_PRIOR = 3  # weight of a poor prior in P = (N0_PRIOR * p0 + done) / (N0_PRIOR + done + fail)
P_REF = 0.9  # assumed pass rate of the kind's fallback cell
OWN_MIN_N = 3  # done tasks per (model, effort, kind) before cost_of uses own median $
WEEK_S = 7 * 86400
H5_S = 5 * 3600
RUN_MAX_H = 3
DEFAULT_SPREAD = 1.53  # fallback p80 / median task size when fits.json has no spread


def model_key(m):
    """Claude ids -> their PRICE family ('claude-opus-5-5' -> 'opus'), others as given."""
    return quota_parse.family(m) or m


def vendor(key):
    """model_key -> vendor: Claude families -> 'claude', else the id's first dash part."""
    return "claude" if key in quota_parse.PRICE else key.split("-")[0]


def cell_of(c):
    return (model_key(c["model"]), c["effort"], c["harness"])


def cell_str(cell):
    return " ".join(cell)


def sig(a):
    """Logistic sigmoid, pure math, safe for large |a|."""
    a = max(-500.0, min(500.0, float(a)))
    return 1.0 / (1.0 + math.exp(-a))


# ---- benchmark prior ----------------------------------------------------------------------------------------------

def bench_view(doc):
    """bench_lib.load doc (None = no file) -> {kind_proxy, tabs {source: {(model_key, effort, harness): logit}}, task_cost {(model_key, effort): (mean $, 'task' | 'trial')}}."""
    if doc is None:
        return {"kind_proxy": {}, "tabs": {}, "task_cost": {}}
    tabs = {}
    for s in doc["sources"]:
        t = {}
        for (m, e, h), v in bl.logit_table(doc, s["id"]).items():
            t.setdefault((model_key(m), e, h), []).append(v)
        tabs[s["id"]] = {c: sum(v) / len(v) for c, v in t.items()}
    per = {}
    for r in doc.get("task_cost") or []:
        per.setdefault((model_key(r["model"]), r["effort"]), {}).setdefault(r["per"], []).append(r["usd"])
    task_cost = {k: ((sum(v["task"]) / len(v["task"]), "task") if "task" in v else (sum(v["trial"]) / len(v["trial"]), "trial")) for k, v in per.items()}
    return {"kind_proxy": doc["kind_proxy"], "tabs": tabs, "task_cost": task_cost}


NO_BENCH = bench_view(None)


def _lookup(table, cell):
    """-> (logit, exact?): exact cell (harness 'any' matches every harness), else same model + effort, else same model (mean), else None."""
    m, e, h = cell
    for key in ((m, e, h), (m, e, "any")):
        if key in table:
            return table[key], True
    for match in (lambda c: c[:2] == (m, e), lambda c: c[0] == m):
        hit = [v for c, v in table.items() if match(c)]
        if hit:
            return sum(hit) / len(hit), False
    return None, False


def _mix(view, entries, cell):
    """-> (weighted mean, all exact?, ids used) over entries [{id, weight}] whose table has the cell's model."""
    num = den = 0.0
    exact, used = True, []
    for x in entries:
        v, ex = _lookup(view["tabs"].get(x["id"], {}), cell)
        if v is not None:
            num, den, exact = num + x["weight"] * v, den + x["weight"], exact and ex
            used.append(x["id"])
    return (num / den if den else 0.0), exact, used


def no_prior(view, kind):
    """True when no benchmark source proxies the kind, or its board sources hold no loaded rows."""
    kp = view["kind_proxy"].get(kind)
    return not kp or not any(view["tabs"].get(x["id"]) for x in kp.get("sources", []))


def prior(view, kind, cell):
    """-> (z, n0, label) of cell in kind. Board sources first, then fallback sources, then lowest same-vendor ('unscored'), else 'none'."""
    if no_prior(view, kind):
        return 0.0, N0["none"], "none"
    kp = view["kind_proxy"][kind]
    z, exact, used = _mix(view, kp["sources"], cell)
    if used:
        return z, N0[kp["quality"] if exact else "poor"], "+".join(used) + ("" if exact else "~")
    z, _ex, used = _mix(view, kp.get("fallback", []), cell)
    if used:
        return z, N0["poor"], "fallback:" + "+".join(used)
    low = [v for x in kp["sources"] + kp.get("fallback", []) for c, v in view["tabs"].get(x["id"], {}).items() if vendor(c[0]) == vendor(cell[0])]
    if low:
        return min(low), N0["poor"], "unscored"
    return 0.0, N0["none"], "none"


# ---- observations & costs -----------------------------------------------------------------------------------------

def log_obs(rows):
    """Routing log rows -> closed attempt dicts with outcome done | fail and a kind."""
    import route_log as rl
    out = []
    for a in rl.attempts(rows):
        if a["outcome"] in ("done", "fail") and a["kind"] is not None:
            out.append({"task": a["task"], "kind": a["kind"], "cell": cell_of(a["candidate"]), "y": float(a["outcome"] == "done")})
    return out


def own_counts(obs):
    """Observations -> {(cell, kind): (done, fail)}."""
    out = {}
    for o in obs:
        key = (o["cell"], o["kind"])
        d, f = out.get(key, (0, 0))
        out[key] = (d + 1, f) if o["y"] else (d, f + 1)
    return out


def fits_view(doc):
    """fits.json doc (None = no file) -> {plans, tasks, ratio, spread}."""
    if doc is None:
        return {"plans": {}, "tasks": {}, "ratio": None, "spread": None}
    tasks = {}
    for t in doc.get("tasks", []):
        tasks.setdefault(t["task"], []).append(t)
    ratio = (doc.get("ratio") or {}).get("value") if isinstance(doc.get("ratio"), dict) else doc.get("ratio")
    spread = (doc.get("spread") or {}).get("value") if isinstance(doc.get("spread"), dict) else doc.get("spread")
    return {"plans": doc.get("plans", {}), "tasks": tasks, "ratio": ratio, "spread": spread}


def own_usd(done, fits, min_n=OWN_MIN_N):
    """done = [(task, kind, cell)] -> {(family, effort, kind): median $} for cells with >= min_n distinct done tasks."""
    by = {}
    for task, kind, fam, eff in {(t, k, c[0], c[1]) for t, k, c in done}:
        rows = [r for r in fits["tasks"].get(task, ()) if r["kind"] == kind]
        if rows and fam in rows[0]["usd"]:
            by.setdefault((fam, eff, kind), []).append(rows[0]["usd"][fam])
    return {k: float(st.median(v)) for k, v in by.items() if len(v) >= min_n}


def cost_of(cell, kind, plan, bench, fits, own):
    """-> {usd, usd_src, pct5h, pct7d, band7}: own median $ (>= OWN_MIN_N), else benchmark task_cost x fits.ratio; times plan w5 / w7."""
    fam, eff = cell[0], cell[1]
    usd, src = own.get((fam, eff, kind)), "own"
    if usd is None and (fam, eff) in bench["task_cost"]:
        ratio = fits.get("ratio")
        if ratio is not None:
            usd, src = bench["task_cost"][(fam, eff)][0] * ratio, "bench"
    if usd is None:
        src = None
    ent = (fits["plans"].get(plan) or {}).get(fam, {}) if plan else {}
    w5, w7 = ent.get("w5"), ent.get("w7")
    pct5h = None if usd is None or w5 is None else usd * w5
    pct7d = None if usd is None or w7 is None else usd * w7
    b7 = ent.get("w7_band")
    band7 = [usd * b7[0], usd * b7[1]] if usd is not None and isinstance(b7, (list, tuple)) and len(b7) == 2 else None
    return {"usd": usd, "usd_src": src, "pct5h": pct5h, "pct7d": pct7d, "band7": band7}


# ---- config parsers -----------------------------------------------------------------------------------------------

OFF_LADDER = ("design", "plan")  # A1: on no rung; they open only to tried efforts, the fallback serves the rest


def ladder_of(text):
    """route.ladder 'kind kind / kind' -> rungs [[kind, ...], ...], easiest first. Each kind of route_log.KINDS in one rung at most; design and plan never."""
    import route_log as rl
    rungs = [r.split() for r in text.split("/")]
    flat = [k for r in rungs for k in r]
    if not flat or not all(rungs) or len(set(flat)) != len(flat) or set(flat) - set(rl.KINDS) or set(flat) & set(OFF_LADDER):
        raise ValueError(f"route.ladder {text!r}: rungs 'kind kind / kind', each kind of route_log.KINDS in one rung at most, design and plan excluded")
    return rungs


def parse_fallback(text):
    """route.fallback.<kind> 'model effort[@harness]' -> (model_key, effort, harness)."""
    import re
    import route_log as rl
    m = re.fullmatch(r"(\S+)\s+(\S+?)(?:@(\S+))?", (text or "").strip())
    if not m:
        raise ValueError(f"route.fallback {text!r}: want 'model effort[@harness]'")
    key = model_key(m.group(1))
    h = m.group(3) or HARNESS_OF.get(vendor(key))
    if h not in rl.HARNESSES:
        raise ValueError(f"route.fallback {text!r}: harness {h!r} not one of {', '.join(rl.HARNESSES)}")
    return (key, m.group(2), h)


def offered(key, offer):
    """True when offer has no list for key's family, or key is the family's newest offered id."""
    if not offer:
        return True
    ids = offer.get(quota_parse.family(key, offered=True))
    return not ids or model_key(ids[0]) == key


def not_trusted(offer, trust):
    """Offered model ids (newest per family) not on the active route.trust list."""
    trusted = {model_key(k) for k, v in trust.items() if v != "off"}
    return sorted({ids[0] for ids in (offer or {}).values() if ids and model_key(ids[0]) not in trusted})


# ---- D3 + A1 pick -------------------------------------------------------------------------------------------------

def cell_p(kind, cell, own, bench, fallback):
    """-> (P, done, fail, prior_src) for cell in kind: P = (3 * p0 + done) / (3 + done + fail)."""
    zf = prior(bench, kind, fallback)[0]
    z, _, src = prior(bench, kind, cell)
    d, f = own.get((cell, kind), (0, 0))
    p0 = sig(math.log(P_REF / (1.0 - P_REF)) + z - zf)
    return (N0_PRIOR * p0 + d) / (N0_PRIOR + d + f), d, f, src


def untried_open(kind, mk, h, effs, tried, own, bench, fb, bar):
    """A1 untried effort -> [effort] or []. No tried effort -> the lowest untried effort reaching bar. Tried ones pass -> the lowest untried
    passing effort, only below the lowest passing tried one. None passes -> the effort next up from the highest tried one."""
    idx = bl.EFFORTS.index
    passing = [e for e in tried if cell_p(kind, (mk, e, h), own, bench, fb)[0] >= bar]
    if tried and not passing:
        return [e for e in effs if idx(e) > idx(max(tried, key=idx))][:1]
    ceiling = min(passing, key=idx) if passing else None
    for e in effs:
        if e in tried:
            continue
        p, _, _, src = cell_p(kind, (mk, e, h), own, bench, fb)
        if src not in ("none", "unscored") and p >= bar:
            return [e] if ceiling is None or idx(e) < idx(ceiling) else []
    return []


def open_cells(kind, cfg, own, bench, offer=None):
    """-> ({cell: (P, done, fail, prior_src)}, fallback_cell) of trusted cells open for kind (D3 + A1)."""
    rungs = ladder_of(cfg["route.ladder"])
    rung = next((i for i, r in enumerate(rungs) if kind in r), None)
    bar = float(cfg["route.bar"])
    climb_n = int(cfg["route.climb_n"])
    fb = parse_fallback(cfg["route.fallback"][kind])
    out = {}
    for m, cap in cfg["route.trust"].items():
        if cap == "off" or cap not in bl.EFFORTS:
            continue
        mk = model_key(m)
        if not offered(mk, offer):
            continue
        h = HARNESS_OF.get(vendor(mk), "claude-code")
        cap_i = bl.EFFORTS.index(cap)
        effs = [e for e in bl.EFFORTS[:cap_i + 1] if (mk, e) in bench["task_cost"] or sum(own.get(((mk, e, h), kind), (0, 0))) > 0]
        if not effs:
            continue
        tried = [e for e in effs if sum(own.get(((mk, e, h), kind), (0, 0))) > 0]
        if not tried:
            if rung is None:
                continue  # A1: a kind on no rung opens only to a model with own results in that kind
            if rung > 0:
                low = [v for (c, k), v in own.items() if c[0] == mk and k in rungs[rung - 1]]
                n = sum(d + f for d, f in low)
                if n == 0 or n < climb_n or sum(d for d, _ in low) / n < bar:
                    continue  # no result below to take a pass rate from: no climb (climb_n 0 included)
        opened = list(tried)
        if rung is not None:  # a kind on no rung: tried efforts only
            opened += untried_open(kind, mk, h, effs, tried, own, bench, fb, bar)
        for e in opened:
            c = (mk, e, h)
            out[c] = cell_p(kind, c, own, bench, fb)
    return out, fb


def running_cost(dispatches, rise7, rise5, spread):
    """Open dispatches [(cost7, cost5)] on one account + meter rise since oldest started -> (run7, run5)."""
    a7 = sum(c7 for c7, _ in dispatches)
    a5 = sum(c5 * spread for _, c5 in dispatches)
    return max(0.0, a7 - max(0.0, rise7)), max(0.0, a5 - max(0.0, rise5))


def eval_cell_on_account(cell, p_info, cost, acct, run7, run5, spread, now, uncosted=False):
    """Evaluate one cell on one account -> row dict with room, fit5, closed reason. uncosted: no fit (fallback with no fits.json or benchmark):
    room without the cost7 term, no 5 h check, closed only by the windows themselves."""
    p, d, f, src = p_info
    pol = acct.get("policy", "pace")
    first = pol in FREE_POLICIES
    u7_raw = acct.get("used7")
    r7 = acct.get("reset7")
    u5_raw = acct.get("used5")
    r5 = acct.get("reset5")
    scoped7 = acct.get("scoped7")

    if u7_raw is None:
        return {"cell": cell, "P": p, "done": d, "fail": f, "prior": src, "acct": acct["acct"], "budget": acct["budget"],
                "name": acct.get("name"), "t3_provider": acct.get("t3_provider"), "harness": acct["harness"], "policy": pol,
                "first": first, "c7": cost["pct7d"], "c5": cost["pct5h"], "usd": cost["usd"], "usd_src": cost["usd_src"],
                "band7": cost["band7"], "used7": None, "left_pct": None, "time_left_pct": None, "room": None,
                "used5": None, "run5": run5, "c5_p80": None, "fit5": None, "closed": "no reading"}

    # 7d window: unstarted / expired -> 0% used, full week left
    eff_reset = acct.get("reset_at") if acct.get("reset_at") and acct["reset_at"] > now else r7
    if eff_reset is None or eff_reset <= now:
        u7, left_s = 0.0, float(WEEK_S)
    else:
        u7 = float(u7_raw)
        if cell[0] == ql.FABLE and scoped7 is not None:
            u7 = max(u7, float(scoped7))
        left_s = max(float(eff_reset - now), 1.0)

    # 5h window: unstarted / expired -> 0% used
    if r5 is None or r5 <= now or u5_raw is None:
        u5 = 0.0
    else:
        u5 = float(u5_raw)

    c7, c5 = cost["pct7d"], cost["pct5h"]
    c5_p80 = None if c5 is None else c5 * spread
    time_left_pct = 100.0 * left_s / WEEK_S

    closed = ""
    room = None
    left7 = None
    fit5 = None

    if pol == "stop":
        closed = "stop"
    elif acct.get("stale"):
        closed = f"stale {acct.get('age_min', 0):.0f}m"
    elif u7 >= 100.0:
        closed = "7d full"
    elif u5 >= 100.0:
        closed = "5h full"

    if c7 is not None and c5 is not None:
        left7 = 100.0 - u7 - run7 - c7
        room = left7 / time_left_pct
        fit5 = u5 + run5 + c5_p80
        if not closed:
            if left7 <= 0.0:
                closed = "7d full"
            elif fit5 > 100.0 and pol != "unlimited":
                closed = "5h"
    elif uncosted:
        left7 = 100.0 - u7 - run7
        room = left7 / time_left_pct
        if not closed and left7 <= 0.0:
            closed = "7d full"
    elif not closed:
        closed = "unfitted"

    return {"cell": cell, "P": p, "done": d, "fail": f, "prior": src, "acct": acct["acct"], "budget": acct["budget"],
            "name": acct.get("name"), "t3_provider": acct.get("t3_provider"), "harness": acct["harness"], "policy": pol,
            "first": first, "c7": c7, "c5": c5, "usd": cost["usd"], "usd_src": cost["usd_src"], "band7": cost["band7"],
            "used7": u7, "left_pct": 100.0 - u7, "time_left_pct": time_left_pct, "room": room,
            "used5": u5, "run5": run5, "c5_p80": c5_p80, "fit5": fit5, "closed": closed}


def _acct_matches_cell(acct, cell):
    if acct["harness"] != cell[2]:
        return False
    if acct["harness"] == "antigravity":
        return acct["acct"] == ql.quota_group(vendor(cell[0]))
    return True


def fallback_for(acct, fb, cfg, offer):
    """Fallback cell for one account: fb when its model is trusted; else the account's strongest trusted model (first in route.trust order
    on the account's harness) at its cap; None when there is none."""
    trust = {model_key(m): cap for m, cap in cfg["route.trust"].items()}
    if trust.get(fb[0], "off") != "off":
        return fb
    for m, cap in cfg["route.trust"].items():
        mk = model_key(m)
        if cap == "off" or cap not in bl.EFFORTS or not offered(mk, offer):
            continue
        if HARNESS_OF.get(vendor(mk), "claude-code") == acct["harness"]:
            return (mk, cap, acct["harness"])
    return None


def pick(kind, cfg, own, bench, fits, accounts, running_by_acct, now, providers=None, offer=None, done=()):
    """Pure D3 + A1 pick. Returns {kind, bar, pick, fallback_used, fallback, accounts, not_trusted, open_cells}."""
    bar = float(cfg["route.bar"])
    spread = fits.get("spread") or DEFAULT_SPREAD
    own_cost = own_usd(done, fits)
    cells, fb = open_cells(kind, cfg, own, bench, offer)
    good = {c: v for c, v in cells.items() if v[0] >= bar}
    accts = [a for a in accounts if providers is None or a["harness"] in providers]

    acct_rows = []
    open_good = []
    for a in accts:
        run7, run5 = running_by_acct.get(a["acct"], (0.0, 0.0))
        cands = [(c, v) for c, v in good.items() if _acct_matches_cell(a, c)]
        if not cands:
            # Show account status even when no good-enough cell exists for its harness
            pol = a.get("policy", "pace")
            u7 = a.get("used7")
            r7 = a.get("reset7")
            eff_r = a.get("reset_at") if a.get("reset_at") and a["reset_at"] > now else r7
            if u7 is None:
                room, closed = None, "no reading"
            else:
                u7_eff, left_s = (0.0, float(WEEK_S)) if eff_r is None or eff_r <= now else (float(u7), max(float(eff_r - now), 1.0))
                room = (100.0 - u7_eff - run7) / (100.0 * left_s / WEEK_S)
                closed = "stop" if pol == "stop" else (f"stale {a.get('age_min', 0):.0f}m" if a.get("stale") else ("7d full" if u7_eff >= 100 else "no open cell"))
            acct_rows.append({"cell": None, "P": None, "done": 0, "fail": 0, "prior": None, "acct": a["acct"], "budget": a["budget"],
                              "name": a.get("name"), "t3_provider": a.get("t3_provider"), "harness": a["harness"], "policy": pol,
                              "first": pol in FREE_POLICIES, "c7": None, "c5": None, "usd": None, "usd_src": None, "band7": None,
                              "used7": u7, "left_pct": None if u7 is None else 100.0 - u7, "time_left_pct": None, "room": room,
                              "used5": a.get("used5"), "run5": run5, "c5_p80": None, "fit5": None, "closed": closed})
            continue
        evaluated = [eval_cell_on_account(c, v, cost_of(c, kind, a.get("plan"), bench, fits, own_cost), a, run7, run5, spread, now) for c, v in cands]
        # Best cell on this account: open first, then highest room (cheapest c7)
        evaluated.sort(key=lambda r: (r["closed"] != "", -(r["room"] if r["room"] is not None else -1e9)))
        best_a = evaluated[0]
        acct_rows.append(best_a)
        if not best_a["closed"]:
            open_good.append(best_a)

    open_good.sort(key=lambda r: (not r["first"], -(r["room"] if r["room"] is not None else -1e9)))
    chosen = open_good[0] if open_good else None
    fallback_used = False

    if chosen is None:
        fb_rows = []
        for a in accts:
            fb_a = fallback_for(a, fb, cfg, offer)
            if fb_a is None or not _acct_matches_cell(a, fb_a):
                continue
            run7, run5 = running_by_acct.get(a["acct"], (0.0, 0.0))
            r = eval_cell_on_account(fb_a, cell_p(kind, fb_a, own, bench, fb), cost_of(fb_a, kind, a.get("plan"), bench, fits, own_cost), a, run7, run5, spread, now, uncosted=True)
            if not r["closed"]:
                r["replaces"] = None if fb_a == fb else cell_str(fb)
                fb_rows.append(r)
        fb_rows.sort(key=lambda r: (not r["first"], -(r["room"] if r["room"] is not None else -1e9)))
        if fb_rows:
            chosen = fb_rows[0]
            fallback_used = True

    acct_rows.sort(key=lambda r: (r["closed"] != "", not r["first"], -(r["room"] if r["room"] is not None else -1e9)))
    return {"kind": kind, "bar": bar, "pick": chosen, "fallback_used": fallback_used, "fallback": fb,
            "accounts": acct_rows, "not_trusted": not_trusted(offer, cfg["route.trust"]), "open_cells": cells}
