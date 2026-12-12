"""Build one per-kind model table, then choose from its rows; pure, no I/O.

Rows carry P, benchmark sources, fused cost by plan, trust and effort state. Pick, board and TRY share them; no second P/cost path.
P = (3 x p0 + pass weight) / (3 + pass weight + fail weight), p0 = sig(logit(0.9) + z - z_fallback). Old done rows weigh 12/14 pass, 2/14 fail; only model-cause misses count.
Cost = exp((3 ln benchmark + sum ln own) / (3 + n)); benchmark = task_cost x fits.ratio, own = each fitted done-task cost. Without benchmark, use the geometric mean of own costs.
Room = (min(100 - used7, cap7) - run7 - cost7) / (100 x hours_left / 168) (unclamped when cap7 is None). Fable takes max(used7, scoped7).
Closed: stop, stale / no reading, used7 >= 100, used5 >= 100, left7 <= 0, used5 + run5 + spread x cost5 > 100 (skipped for unlimited), unfitted.

Default: read-only (library; no CLI)
"""
import math

import bench_lib as bl
import quota_lib as ql
import quota_parse
from quota_lib import OWN_MIN_N  # noqa: F401 - re-exported for pick/board callers

HARNESS_OF = {"claude": "claude-code", "gpt": "codex", "gemini": "antigravity"}
PLATFORM_OF = {"claude-code": "claude", "codex": "codex", "antigravity": "antigravity"}
FREE_POLICIES = ("burn", "unlimited")
N0 = {"good": 24, "fair": 10, "poor": 3, "none": 0}
N0_PRIOR = 3  # weight of a poor prior in P = (N0_PRIOR * p0 + pass) / (N0_PRIOR + pass + fail)
N0_COST = 3  # Existing calibration: benchmark cost carries the weight of three own tasks in log space.
N0_WALL = 1  # Within-pair log-wall variance / prior-error variance = 1.13 / 1.31 = 0.86, rounded (175 walls, 2026-12-13).
P_REF = 0.9  # assumed pass rate of the kind's fallback cell
OLD_DONE_PASS = 12 / 14  # 12 first-time passes among 14 regraded old done rows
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
    """bench_lib.load doc -> kind proxies, logit/raw score tables by source, task costs {cell: (usd, basis)}; empty view when no file."""
    if doc is None:
        return {"kind_proxy": {}, "tabs": {}, "scores": {}, "task_cost": {}}
    tabs, scores = {}, {}
    for s in doc["sources"]:
        t = {}
        for (m, e, h), v in bl.logit_table(doc, s["id"]).items():
            t.setdefault((model_key(m), e, h), []).append(v)
        tabs[s["id"]] = {c: sum(v) / len(v) for c, v in t.items()}
        raw = {}
        for r in doc["rows"]:
            if r["source"] == s["id"]:
                raw.setdefault((model_key(r["model"]), r["effort"], r["harness"]), []).append(float(r["score"]))
        scores[s["id"]] = {c: sum(v) / len(v) for c, v in raw.items()}
    per = {}
    for r in doc.get("task_cost") or []:
        per.setdefault((model_key(r["model"]), r["effort"]), {}).setdefault(r["per"], []).append(r["usd"])
    task_cost = {k: ((sum(v["task"]) / len(v["task"]), "task") if "task" in v else (sum(v["trial"]) / len(v["trial"]), "trial")) for k, v in per.items()}
    for r in (doc.get("cost") or {}).get("table", []):  # only where BenchLM has none; its one effort, never scaled to another
        task_cost.setdefault((model_key(r["model"]), r["effort"]), (float(r["cost_p50_usd"]), "arena"))
    return {"kind_proxy": doc["kind_proxy"], "tabs": tabs, "scores": scores, "task_cost": task_cost}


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


def _prior_detail(view, kind, cell):
    """-> z, prior weight, label, effort-measured flag and raw scores by contributing source."""
    if no_prior(view, kind):
        return 0.0, N0["none"], "none", False, {}
    kp = view["kind_proxy"][kind]
    z, exact, used = _mix(view, kp["sources"], cell)
    if used:
        scores = {sid: _lookup(view.get("scores", {}).get(sid, {}), cell)[0] for sid in used}
        scores = {sid: score for sid, score in scores.items() if score is not None}
        return z, N0[kp["quality"] if exact else "poor"], "+".join(used) + ("" if exact else "~"), exact, scores
    z, exact, used = _mix(view, kp.get("fallback", []), cell)
    if used:
        scores = {sid: _lookup(view.get("scores", {}).get(sid, {}), cell)[0] for sid in used}
        scores = {sid: score for sid, score in scores.items() if score is not None}
        return z, N0["poor"], "fallback:" + "+".join(used), exact, scores
    low = [v for x in kp["sources"] + kp.get("fallback", []) for c, v in view["tabs"].get(x["id"], {}).items() if vendor(c[0]) == vendor(cell[0])]
    if low:
        return min(low), N0["poor"], "unscored", False, {}
    return 0.0, N0["none"], "none", False, {}


def _source_scores(view, cell):
    """-> raw score and effort-exactness from every shared benchmark source."""
    scores, measured = {}, False
    for source, table in view.get("scores", {}).items():
        score, exact = _lookup(table, cell)
        if score is not None:
            scores[source] = score
            measured = measured or exact
    return scores, measured


def prior(view, kind, cell):
    """-> (z, n0, label) of cell in kind; board sources, fallback sources, vendor floor, then none."""
    return _prior_detail(view, kind, cell)[:3]


# ---- observations & costs -----------------------------------------------------------------------------------------

def log_obs(rows):
    """Routing log rows -> weighted pass observations for current Claude versions; only model-cause fails count."""
    import route_log as rl
    out = []
    for a in rl.current_attempts(rows):
        if a["kind"] is None:
            continue
        if a["outcome"] == "done":
            y = 1.0 if a["first"] else OLD_DONE_PASS
        elif a["outcome"] == "fail" and a["cause"] == "model":
            y = 0.0
        else:
            continue
        out.append({"task": a["task"], "kind": a["kind"], "cell": cell_of(a["candidate"]), "y": y})
    return out


def own_counts(obs):
    """Weighted pass observations -> {(cell, kind): (pass weight, fail weight)} as floats."""
    out = {}
    for o in obs:
        key = (o["cell"], o["kind"])
        passed, failed = out.get(key, (0.0, 0.0))
        y = float(o["y"])
        out[key] = (passed + y, failed + 1 - y)
    return out


def fits_view(doc):
    """fits.json doc (None = no file) -> {plans, k75, tasks, ratio, spread}."""
    if doc is None:
        return {"plans": {}, "k75": {}, "tasks": {}, "ratio": None, "spread": None}
    tasks = {}
    for t in doc.get("tasks", []):
        tasks.setdefault(t["task"], []).append(t)
    ratio = (doc.get("ratio") or {}).get("value") if isinstance(doc.get("ratio"), dict) else doc.get("ratio")
    spread = (doc.get("spread") or {}).get("value") if isinstance(doc.get("spread"), dict) else doc.get("spread")
    return {"plans": doc.get("plans", {}), "k75": doc.get("k75") or {}, "tasks": tasks, "ratio": ratio, "spread": spread}


# ---- config parsers -----------------------------------------------------------------------------------------------

def ladder_of(text):
    """route.ladder 'kind kind / kind' -> rungs [[kind, ...], ...], easiest first. Each kind of route_log.KINDS in one rung at most; a kind on no rung is allowed (A1)."""
    import route_log as rl
    rungs = [r.split() for r in text.split("/")]
    flat = [k for r in rungs for k in r]
    if not flat or not all(rungs) or len(set(flat)) != len(flat) or set(flat) - set(rl.KINDS):
        raise ValueError(f"route.ladder {text!r}: rungs 'kind kind / kind', each kind of route_log.KINDS in one rung at most")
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


PLATFORM_EFFORTS = tuple(e for e in bl.EFFORTS if e != "default")


def fuse(prior, n0, values, log=False):
    """Fuse a prior with own (sum, count) in probability or log space."""
    total, n = values
    if not n0:
        return (math.exp(total / n) if log else total / n) if n else None
    if not n:
        return prior
    center = math.log(prior) if log else prior
    mean = (n0 * center + total) / (n0 + n)
    return math.exp(mean) if log else mean


def build_table(kind, cfg, own, bench, fits, done=(), offer=None, extra_cells=(), trial_states=None, wall=None):
    """Build the one model/effort table used by rank, board, running-cost and TRY."""
    bar = float(cfg["route.bar"])
    climb_n = int(cfg["route.climb_n"])
    rungs = ladder_of(cfg["route.ladder"])
    rung = next((i for i, group in enumerate(rungs) if kind in group), None)
    fallback = parse_fallback(cfg["route.fallback"][kind])
    trust = {model_key(m): cap for m, cap in cfg["route.trust"].items()}
    models = {}
    for ids in (offer or {}).values():
        if ids:
            models[model_key(ids[0])] = {"label": ids[0], "offered": True}
    for model, cap in cfg["route.trust"].items():
        key = model_key(model)
        listed = (offer or {}).get(quota_parse.family(model, offered=True))
        if listed and model_key(listed[0]) != key:
            continue
        models.setdefault(key, {"label": model, "offered": False})

    cells = {}
    for model, meta in models.items():
        harness = HARNESS_OF.get(vendor(model), "claude-code")
        cap = trust.get(model)
        efforts = PLATFORM_EFFORTS
        if cap in PLATFORM_EFFORTS:
            cap_i = PLATFORM_EFFORTS.index(cap)
            efforts = PLATFORM_EFFORTS[:cap_i + 1]
        for effort in efforts:
            cells[(model, effort, harness)] = {"visible": True, "label": meta["label"], "reason": None}
    for cell in (*extra_cells, fallback):
        normalized = (model_key(cell[0]), cell[1], cell[2])
        if normalized not in cells:
            key, effort, _harness = normalized
            if key not in models:
                reason = "not open: not offered"
            elif trust.get(key) in PLATFORM_EFFORTS and effort not in PLATFORM_EFFORTS[:PLATFORM_EFFORTS.index(trust[key]) + 1]:
                reason = "not open: over effort cap"
            else:
                reason = "not open: effort not offered"
            cells[normalized] = {"visible": False, "label": cell[0], "reason": reason}

    own_costs = {}
    done_keys = {(task, done_kind, cell[0], cell[1]) for task, done_kind, cell in done if done_kind == kind}
    for task, done_kind, model, effort in done_keys:
        rows = [r for r in fits["tasks"].get(task, ()) if r.get("kind") == done_kind]
        value = next((float(r["usd"][model]) for r in rows if model in r.get("usd", {})), None)
        if value is not None:
            if value > 0:
                own_costs.setdefault((model, effort), []).append(value)

    plans = fits.get("plans", {})
    wall_prior, wall_by_pair = wall if wall is not None else (None, {})
    fallback_z = _prior_detail(bench, kind, fallback)[0]
    by_cell, by_model = {}, {}
    for cell, meta in cells.items():
        model, effort, harness = cell
        passed, failed = own.get((cell, kind), (0.0, 0.0))
        prior_z, _n0, source, _source_effort, _prior_scores = _prior_detail(bench, kind, cell)
        source_scores, measured_effort = _source_scores(bench, cell)
        p0 = sig(math.log(P_REF / (1.0 - P_REF)) + prior_z - fallback_z)
        probability = fuse(p0, N0_PRIOR, (passed, passed + failed))
        own_results = int(round(passed + failed))
        samples = own_costs.get((model, effort), [])
        own_n = len(samples)
        benchmark = bench["task_cost"].get((model, effort))
        benchmark_usd = benchmark[0] if benchmark else None
        ratio = fits.get("ratio")
        scaled_benchmark = benchmark_usd * ratio if benchmark_usd is not None and ratio is not None else None
        has_benchmark = scaled_benchmark is not None and scaled_benchmark > 0
        usd = fuse(scaled_benchmark, N0_COST if has_benchmark else 0, (sum(math.log(v) for v in samples), own_n), log=True)
        if has_benchmark and own_n:
            usd_src = f"both {own_n}"
        elif has_benchmark:
            usd_src = "arena" if benchmark[1] == "arena" else "bench"
        elif own_n:
            usd_src = f"own {own_n}"
        else:
            usd_src = None
        costs = {}
        for plan, by_model_plan in plans.items():
            entry = (by_model_plan or {}).get(model, {})
            w5, w7 = entry.get("w5"), entry.get("w7")
            band = entry.get("w7_band")
            costs[plan] = {
                "usd": usd, "usd_src": usd_src,
                "pct5h": None if usd is None or w5 is None else usd * w5,
                "pct7d": None if usd is None or w7 is None else usd * w7,
                "band7": [usd * band[0], usd * band[1]] if usd is not None and isinstance(band, (list, tuple)) and len(band) == 2 else None,
                "benchmark_usd": benchmark_usd, "own_n": own_n,
            }
        wall_values = wall_by_pair.get((cell, kind), (0, 0))
        wall_n = wall_values[1]
        wall_min = None if wall_prior is None else fuse(wall_prior, N0_WALL, wall_values, log=True)
        wall_src = None if wall_min is None else (f"both {wall_n}" if wall_n else "prior")
        cap = trust.get(model)
        row = {
            "cell": cell, "model": meta["label"], "effort": effort, "harness": harness,
            "visible": meta["visible"], "trusted": cap in PLATFORM_EFFORTS, "trust_cap": cap,
            "off": cap == "off", "P": probability, "pass_weight": passed, "fail_weight": failed,
            "prior": source, "source_scores": source_scores,
            "effort_measured": bool(own_results or measured_effort),
            "own_results": own_results, "own_cost_n": own_n, "benchmark_usd": benchmark_usd,
            "usd": usd, "usd_src": usd_src, "costs": costs, "wall_min": wall_min, "wall_n": wall_n, "wall_src": wall_src,
            "trial_state": (trial_states or {}).get(model),
            "state": "not open: not evaluated", "open": False, "try_path": False, "trial_blocked": False,
        }
        by_cell[cell] = row
        by_model.setdefault(model, []).append(row)

    for model, rows in by_model.items():
        cap = trust.get(model)
        visible = [r for r in rows if r["visible"]]
        tried = [r for r in visible if r["own_results"] > 0]
        model_own_results = sum(v[0] + v[1] for (c, k), v in own.items() if c[0] == model and k == kind)
        climb_pass = climb_total = 0.0
        if rung is not None and rung > 0:
            lower = [v for (c, k), v in own.items() if c[0] == model and k in rungs[rung - 1]]
            climb_pass = sum(v[0] for v in lower)
            climb_total = sum(v[0] + v[1] for v in lower)
        climbed = climb_total > 0 and climb_total >= climb_n and climb_pass / climb_total >= bar
        try_path = rung == 0 or (rung is not None and rung > 0 and climbed)
        for row in rows:
            row["try_path"], row["model_own_results"] = try_path, model_own_results
        if not visible:
            continue
        opened = {r["cell"] for r in tried}
        if rung is not None and (tried or rung == 0 or climbed):
            effort_idx = PLATFORM_EFFORTS.index
            passing = [r for r in tried if r["P"] >= bar]
            # A1: only benchmark-costed or tried efforts participate; show every effort, but do not open a score extrapolation alone.
            untried = [r for r in visible if r["own_results"] == 0 and r["benchmark_usd"] is not None]
            if tried and not passing:
                next_rows = [r for r in untried if effort_idx(r["effort"]) > max(effort_idx(x["effort"]) for x in tried)]
                if next_rows:
                    opened.add(min(next_rows, key=lambda r: effort_idx(r["effort"]))["cell"])
            else:
                ceiling = min((effort_idx(r["effort"]) for r in passing), default=None)
                candidates = [r for r in untried if r["prior"] not in ("none", "unscored") and r["P"] >= bar
                              and (ceiling is None or effort_idx(r["effort"]) < ceiling)]
                if candidates:
                    opened.add(min(candidates, key=lambda r: effort_idx(r["effort"]))["cell"])
        for row in rows:
            if not row["visible"]:
                row["state"] = cells[row["cell"]]["reason"]
            elif row["trial_state"] and row["trial_state"].get("state") == "ended":
                row["state"], row["trial_blocked"] = "not open: trial ended", True
            elif row["trial_state"] and row["trial_state"].get("parts") is not None:
                parts = row["trial_state"]["parts"]
                selected = [part for part in parts if part.partition(":")[0] == kind and
                            (":" not in part or part.partition(":")[2] == row["effort"])]
                if not selected:
                    row["state"], row["trial_blocked"] = f"not open: trial on {', '.join(parts)} only", True
                elif all(part in row["trial_state"].get("closed_parts", ()) for part in selected):
                    row["state"], row["trial_blocked"] = f"not open: trial part {', '.join(selected)} closed", True
            elif cap == "off":
                row["state"] = "not open: off"
            elif cap not in PLATFORM_EFFORTS:
                row["state"] = "not trusted"
            elif rung is None and row["own_results"] == 0:
                row["state"] = "not open: kind has no rung"
            elif rung is not None and rung > 0 and not tried and not climbed:
                row["state"] = "not open: climb not met"
            elif row["cell"] not in opened:
                row["state"] = "not open: effort not opened"
            elif row["P"] < bar:
                row["state"] = "not open: below route.bar"
            else:
                row["state"], row["open"] = "open", True

    visible_rows = [r for r in by_cell.values() if r["visible"]]
    visible_rows.sort(key=lambda r: (r["harness"], r["model"], PLATFORM_EFFORTS.index(r["effort"])))
    return {"kind": kind, "bar": bar, "fallback": fallback, "rung": rung, "plans": list(plans),
            "rows": visible_rows, "by_cell": by_cell}


def _source_label(source):
    parts = source.lower().split("-")
    return next((name for name in ("terminal", "frontiercode", "steering", "eci") if name in parts), source)


def try_for(table, picked):
    """Best eligible underused cell vs the pick, using shared source scores and precomputed costs."""
    if picked is None:
        return None
    chosen = table["by_cell"].get(picked["cell"])
    if chosen is None:
        return None
    plan = picked.get("plan")
    chosen_cost = chosen["costs"].get(plan, {})
    chosen_share = chosen_cost.get("pct7d") if plan is not None else (chosen["benchmark_usd"] if chosen["benchmark_usd"] is not None else chosen["usd"])
    options = []
    for row in table["rows"]:
        trial = row.get("trial_state") or {}
        if (row["cell"] == chosen["cell"] or row["off"] or not row["try_path"] or row["model_own_results"] >= 5
                or trial.get("state") in ("running", "ended") or trial.get("skip_try")):
            continue
        if row["own_results"] and row["P"] < table["bar"]:
            continue
        # no price or no measured effort -> only the lowest effort: a higher one spends more on an unknown
        if (row["usd"] is None or not row["effort_measured"]) and row["effort"] != PLATFORM_EFFORTS[0]:
            continue
        for source in sorted(set(row["source_scores"]) & set(chosen["source_scores"])):
            score, picked_score = row["source_scores"][source], chosen["source_scores"][source]
            if row["usd"] is None:
                if score <= picked_score:
                    continue
                saving = 0.0
                cost_text = "cost unknown"
            else:
                candidate_share = row["costs"].get(plan, {}).get("pct7d") if plan is not None else (row["benchmark_usd"] if row["benchmark_usd"] is not None else row["usd"])
                if chosen_share is None or candidate_share is None or candidate_share > chosen_share * 0.8 or score < picked_score:
                    continue
                saving = chosen_share - candidate_share
                cost_text = f"{candidate_share:.2f} vs {chosen_share:.2f} %7d"
            trust_text = "not trusted: ask the manager" if row["state"] == "not trusted" else row["state"] if row["state"] != "open" else ""
            suffix = f" ({trust_text})" if trust_text else ""
            line = (f"TRY {cell_str(row['cell'])} instead of {cell_str(chosen['cell'])}: {_source_label(source)} "
                    f"{score:.4g} vs {picked_score:.4g}, {cost_text}, own results {row['own_results']} vs {chosen['own_results']}{suffix}")
            options.append((saving, score, line, row, source))
    if not options:
        return None
    saving, score, line, row, source = max(options, key=lambda x: (x[0], x[1]))
    return {"line": line, "cell": row["cell"], "source": source, "saving": saving, "score": score}


def running_cost(dispatches, rise7, rise5, spread):
    """Open dispatches [(cost7, cost5)] on one account + meter rise since oldest started -> (run7, run5)."""
    a7 = sum(c7 for c7, _ in dispatches)
    a5 = sum(c5 * spread for _, c5 in dispatches)
    return max(0.0, a7 - max(0.0, rise7)), max(0.0, a5 - max(0.0, rise5))


def table_cost(row, plan):
    """Read one plan's fused cost from a table row; no fit for plan -> cost-only values."""
    if plan in row["costs"]:
        return row["costs"][plan]
    return {"usd": row["usd"], "usd_src": row["usd_src"], "pct5h": None, "pct7d": None, "band7": None,
            "benchmark_usd": row["benchmark_usd"], "own_n": row["own_cost_n"]}


def eval_cell_on_account(cell, p_info, cost, acct, run7, run5, spread, now, uncosted=False):
    """Evaluate one cell on one account -> row dict with room, fit5, closed reason. uncosted: no fit (fallback with no fits.json or benchmark):
    room without the cost7 term, no 5 h check, closed only by the windows themselves."""
    p, passed, failed, src = p_info
    pol = acct.get("policy", "pace")
    first = pol in FREE_POLICIES
    u7_raw = acct.get("used7")
    r7 = acct.get("reset7")
    u5_raw = acct.get("used5")
    r5 = acct.get("reset5")
    scoped7 = acct.get("scoped7")

    if u7_raw is None:
        return {"cell": cell, "P": p, "pass_weight": passed, "fail_weight": failed, "prior": src, "acct": acct["acct"], "budget": acct["budget"],
                "name": acct.get("name"), "t3_provider": acct.get("t3_provider"), "harness": acct["harness"], "policy": pol,
                "first": first, "c7": cost["pct7d"], "c5": cost["pct5h"], "usd": cost["usd"], "usd_src": cost["usd_src"],
                "band7": cost["band7"], "used7": None, "meter7": None, "err7": None, "left_pct": None, "time_left_pct": None, "room": None,
                "benchmark_usd": cost.get("benchmark_usd"), "uncosted": uncosted, "quota_unknown": False, "plan": acct.get("plan"),
                "used5": None, "meter5": None, "err5": None, "run5": run5, "c5_p80": None, "fit5": None, "closed": "no reading", "reset7": None, "reset5": None,
                "k": acct.get("k"), "k_n": acct.get("k_n", 0), "r5": None, "r7_24h": None, "now7": None,
                "target7": None, "clamp7": None, "cap7": None, "at_reset7": None, "full_at7": None, "surplus": False, "bind5": False}

    # 7d window: unstarted / expired -> 0% used, full week left
    eff_reset = acct.get("reset_at") if acct.get("reset_at") and acct["reset_at"] > now else r7
    if eff_reset is None or eff_reset <= now:
        u7, meter7, err7, left_s = 0.0, None, None, float(WEEK_S)
    else:
        u7, meter7, err7 = float(u7_raw), acct.get("meter7"), acct.get("err7")
        if cell is not None and cell[0] == ql.FABLE and scoped7 is not None:
            u7 = max(u7, float(scoped7))
        left_s = max(float(eff_reset - now), 1.0)

    # 5h window: unstarted / expired -> 0% used
    if r5 is None or r5 <= now or u5_raw is None:
        u5, meter5, err5 = 0.0, None, None
    else:
        u5, meter5, err5 = float(u5_raw), acct.get("meter5"), acct.get("err5")

    c7, c5 = cost["pct7d"], cost["pct5h"]
    c5_p80 = None if c5 is None else c5 * spread
    time_left_pct = 100.0 * left_s / WEEK_S
    avail7 = 100.0 - u7
    cap7 = acct.get("cap7")
    deliv7 = min(avail7, float(cap7)) if cap7 is not None else avail7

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
        left7 = avail7 - run7 - c7
        room = (deliv7 - run7 - c7) / time_left_pct
        fit5 = u5 + run5 + c5_p80
        if not closed:
            if left7 <= 0.0:
                closed = "7d full"
            elif fit5 > 100.0 and pol != "unlimited":
                closed = "5h"
    elif uncosted:
        left7 = avail7 - run7
        room = (deliv7 - run7) / time_left_pct
        if not closed and left7 <= 0.0:
            closed = "7d full"
    elif not closed:
        closed = "unfitted"

    return {"cell": cell, "P": p, "pass_weight": passed, "fail_weight": failed, "prior": src, "acct": acct["acct"], "budget": acct["budget"],
            "name": acct.get("name"), "t3_provider": acct.get("t3_provider"), "harness": acct["harness"], "policy": pol,
            "first": first, "c7": c7, "c5": c5, "usd": cost["usd"], "usd_src": cost["usd_src"], "band7": cost["band7"],
            "benchmark_usd": cost.get("benchmark_usd"), "uncosted": uncosted, "quota_unknown": False, "plan": acct.get("plan"),
            "used7": u7, "meter7": meter7, "err7": err7, "left_pct": avail7, "time_left_pct": time_left_pct, "room": room,
            "used5": u5, "meter5": meter5, "err5": err5, "run5": run5, "c5_p80": c5_p80, "fit5": fit5, "closed": closed, "reset7": eff_reset, "reset5": r5,
            "k": acct.get("k"), "k_n": acct.get("k_n", 0), "r5": acct.get("r5"), "r7_24h": acct.get("r7_24h"),
            "now7": acct.get("now7"), "target7": acct.get("target7"), "clamp7": acct.get("clamp7"), "cap7": cap7,
            "at_reset7": acct.get("at_reset7"), "full_at7": acct.get("full_at7"),
            "surplus": bool(acct.get("surplus", False)) and pol == "pace" and not acct.get("stale") and not closed,
            "bind5": bool(acct.get("bind5", False))}


def account_row(acct, run7, run5, now, spread=DEFAULT_SPREAD):
    """Kind-free account state: eval_cell_on_account at zero task cost (room before any task; closed = stop, stale, 7d full, 5h full or
    running past 100 on the 5 h window, no reading). quota_status prints it; pick() uses it for accounts with no good-enough cell."""
    zero = {"pct7d": 0.0, "pct5h": 0.0, "usd": None, "usd_src": None, "band7": None, "benchmark_usd": None}
    return eval_cell_on_account(None, (None, 0, 0, None), zero, acct, run7, run5, spread, now)


def _acct_matches_cell(acct, cell):
    if acct["harness"] != cell[2]:
        return False
    if acct["harness"] == "antigravity":
        return acct["acct"] == ql.quota_group(vendor(cell[0]))
    return True


def fallback_for(acct, fb, cfg, offer, blocked_models=(), blocked_cells=()):
    """Fallback at/below cap on this harness; else first active trusted model on its harness at cap."""
    trust = {model_key(m): cap for m, cap in cfg["route.trust"].items()}
    cap = trust.get(fb[0])
    if fb[0] not in blocked_models and fb not in blocked_cells and fb[2] == acct["harness"] and offered(fb[0], offer) and cap in PLATFORM_EFFORTS and PLATFORM_EFFORTS.index(fb[1]) <= PLATFORM_EFFORTS.index(cap):
        return fb
    for m, cap in cfg["route.trust"].items():
        mk = model_key(m)
        cell = (mk, cap, HARNESS_OF.get(vendor(mk), "claude-code"))
        if mk in blocked_models or cell in blocked_cells or cap not in PLATFORM_EFFORTS or not offered(mk, offer):
            continue
        if HARNESS_OF.get(vendor(mk), "claude-code") == acct["harness"]:
            return (mk, cap, acct["harness"])
    return None


def _unknown_quota_rows(table, cfg, offer, providers):
    """One best trusted cell per available harness when no quota readings exist."""
    by_harness = {}
    blocked_models = {row["cell"][0] for row in table["rows"]
                      if row.get("trial_state") and row["trial_state"].get("state") == "ended"}
    blocked_cells = {row["cell"] for row in table["rows"] if row.get("trial_blocked")}
    for row in table["rows"]:
        if not row.get("trial_blocked") and (providers is None or row["harness"] in providers):
            by_harness.setdefault(row["harness"], []).append(row)
    fallback = table["fallback"]
    rows, ranked = [], []
    for harness, candidates in by_harness.items():
        fallback_cell = fallback_for({"harness": harness}, fallback, cfg, offer, blocked_models, blocked_cells)
        fallback_row = table["by_cell"].get(fallback_cell)
        priced = [r for r in candidates if r["state"] == "open" and r["P"] >= table["bar"] and r["benchmark_usd"] is not None]
        if priced:
            lowest = min(r["benchmark_usd"] for r in priced)
            tied = [r for r in priced if math.isclose(r["benchmark_usd"], lowest, rel_tol=1e-9, abs_tol=1e-12)]
            selected = min(tied, key=lambda r: (r["cell"] != fallback_cell, PLATFORM_EFFORTS.index(r["effort"]), r["model"]))
            rankable = True
        else:
            selected = fallback_row or (min(candidates, key=lambda r: (not r["open"], -r["P"], PLATFORM_EFFORTS.index(r["effort"]))) if candidates else None)
            rankable = False
        if selected is None:
            continue
        cost = table_cost(selected, None)
        row = {
            "cell": selected["cell"], "P": selected["P"], "pass_weight": selected["pass_weight"], "fail_weight": selected["fail_weight"],
            "prior": selected["prior"], "acct": "quota-unknown", "budget": "quota-unknown", "name": f"{harness} quota unknown",
            "t3_provider": None, "harness": harness, "policy": "pace", "first": False,
            "c7": None, "c5": None, "usd": cost["usd"], "usd_src": cost["usd_src"], "band7": None,
            "benchmark_usd": selected["benchmark_usd"], "uncosted": cost["usd"] is None, "quota_unknown": True, "plan": None,
            "wall_min": selected["wall_min"], "wall_n": selected["wall_n"],
            "used7": None, "left_pct": None, "time_left_pct": None, "room": None, "used5": None, "run5": 0.0,
            "c5_p80": None, "fit5": None, "closed": "", "reset7": None, "reset5": None,
        }
        rows.append(row)
        ranked.append((row, rankable, selected["cell"] == fallback_cell))
    if not ranked:
        return [], None, False
    rankable = [item for item in ranked if item[1]]
    if rankable:
        lowest = min(item[0]["benchmark_usd"] for item in rankable)
        tied = [item for item in rankable if math.isclose(item[0]["benchmark_usd"], lowest, rel_tol=1e-9, abs_tol=1e-12)]
        chosen = next((item for item in tied if item[0]["harness"] == fallback[2]), tied[0])
    else:
        chosen = next((item for item in ranked if item[0]["harness"] == fallback[2]), ranked[0])
    return rows, chosen[0], chosen[2]


def pick(kind, cfg, table, fits, accounts, running_by_acct, now, providers=None, offer=None):
    """Choose only from the per-kind table; fallback and account order remain A1."""
    bar = table["bar"]
    spread = fits.get("spread") or DEFAULT_SPREAD
    fb = table["fallback"]
    good = {row["cell"]: row for row in table["rows"] if row["state"] == "open"}
    accts = [a for a in accounts if providers is None or a["harness"] in providers]

    acct_rows = []
    open_good = []
    surplus_by_acct = {}
    for a in accts:
        run7, run5 = running_by_acct.get(a["acct"], (0.0, 0.0))
        cands = [(cell, row) for cell, row in good.items() if _acct_matches_cell(a, cell)]
        if not cands:  # no good-enough cell for this harness: the account's own state, no cell
            row = account_row(a, run7, run5, now, spread)
            row.update(cell=None, P=None, pass_weight=0.0, fail_weight=0.0, prior=None, c7=None, c5=None, c5_p80=None, fit5=None, usd=None, usd_src=None, band7=None,
                       benchmark_usd=None, wall_min=None, wall_n=0, uncosted=False, quota_unknown=False, plan=a.get("plan"), closed=row["closed"] or "no open cell")
            acct_rows.append(row)
            continue
        evaluated = []
        for cell, cell_row in cands:
            cost = table_cost(cell_row, a.get("plan"))
            uncosted = cost["usd"] is None and cost["benchmark_usd"] is not None
            p_info = (cell_row["P"], cell_row["pass_weight"], cell_row["fail_weight"], cell_row["prior"])
            result = eval_cell_on_account(cell, p_info, cost, a, run7, run5, spread, now, uncosted=uncosted)
            result["benchmark_usd"], result["plan"] = cell_row["benchmark_usd"], a.get("plan")
            result["wall_min"], result["wall_n"] = cell_row["wall_min"], cell_row["wall_n"]
            result["uncosted"] = uncosted
            evaluated.append(result)
        # Best cell on this account: open first, then highest room (cheapest c7); surplus + !bind5 picks fastest timed open cell (tie -> cheapest).
        def _cheapest_key(r):
            return (r["closed"] != "", -(r["room"] if r["room"] is not None else -1e9),
                    r["benchmark_usd"] if r["uncosted"] and r["benchmark_usd"] is not None else float("inf"))
        evaluated.sort(key=_cheapest_key)
        cheapest_a = evaluated[0]
        best_a = cheapest_a
        open_cells = [r for r in evaluated if not r["closed"]]
        if open_cells and cheapest_a["surplus"] and not cheapest_a["bind5"]:
            timed = [r for r in open_cells if r["wall_min"] is not None]
            if timed:
                best_a = min(timed, key=lambda r: (r["wall_min"], _cheapest_key(r)))
                surplus_by_acct[a["acct"]] = {
                    "basis": "wall" if best_a["wall_n"] >= OWN_MIN_N else "prior", "wall_min": best_a["wall_min"], "wall_n": int(best_a["wall_n"]),
                    "cheapest_cell": cheapest_a["cell"], "cheapest_wall_min": cheapest_a["wall_min"], "cheapest_wall_n": int(cheapest_a["wall_n"] or 0),
                    "pace_added7": a.get("pace_added7"),
                }
            else:
                surplus_by_acct[a["acct"]] = {
                    "basis": "no timed cell", "wall_min": None, "wall_n": 0,
                    "cheapest_cell": cheapest_a["cell"], "cheapest_wall_min": cheapest_a["wall_min"], "cheapest_wall_n": int(cheapest_a["wall_n"] or 0),
                    "pace_added7": a.get("pace_added7"),
                }
        acct_rows.append(best_a)
        if not best_a["closed"]:
            open_good.append(best_a)

    open_good.sort(key=lambda r: (not r["first"], -(r["room"] if r["room"] is not None else -1e9)))
    chosen = open_good[0] if open_good else None
    fallback_used = False

    if chosen is None:
        fb_rows = []
        blocked_models = {row["cell"][0] for row in table["rows"]
                          if row.get("trial_state") and row["trial_state"].get("state") == "ended"}
        blocked_cells = {row["cell"] for row in table["rows"] if row.get("trial_blocked")}
        for a in accts:
            fb_a = fallback_for(a, fb, cfg, offer, blocked_models, blocked_cells)
            if fb_a is None or not _acct_matches_cell(a, fb_a):
                continue
            fb_row = table["by_cell"].get(fb_a)
            if fb_row is None:
                continue
            run7, run5 = running_by_acct.get(a["acct"], (0.0, 0.0))
            cost = table_cost(fb_row, a.get("plan"))
            p_info = (fb_row["P"], fb_row["pass_weight"], fb_row["fail_weight"], fb_row["prior"])
            r = eval_cell_on_account(fb_a, p_info, cost, a, run7, run5, spread, now,
                                     uncosted=cost["pct7d"] is None or cost["pct5h"] is None)
            r["benchmark_usd"], r["plan"] = fb_row["benchmark_usd"], a.get("plan")
            r["wall_min"], r["wall_n"] = fb_row["wall_min"], fb_row["wall_n"]
            r["uncosted"] = cost["usd"] is None
            if not r["closed"]:
                r["replaces"] = None if fb_a == fb else cell_str(fb)
                fb_rows.append(r)
        fb_rows.sort(key=lambda r: (not r["first"], -(r["room"] if r["room"] is not None else -1e9)))
        if fb_rows:
            chosen = fb_rows[0]
            fallback_used = True

    acct_rows.sort(key=lambda r: (r["closed"] != "", not r["first"], -(r["room"] if r["room"] is not None else -1e9)))
    quota_unknown = not accts
    if quota_unknown:
        acct_rows, chosen, fallback_used = _unknown_quota_rows(table, cfg, offer, providers)
    surplus_info = None if (chosen is None or fallback_used or quota_unknown) else surplus_by_acct.get(chosen["acct"])
    return {"kind": kind, "bar": bar, "pick": chosen, "fallback_used": fallback_used, "fallback": fb,
            "accounts": acct_rows, "quota_unknown": quota_unknown, "surplus": surplus_info, "try": try_for(table, chosen)}
