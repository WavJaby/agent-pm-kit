# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Routing model: P(success) per (kind, candidate) from benchmark priors + own outcomes, chains s -> t, net-value score, gates, ties. Library of route.py.

logit P(attempt succeeds | kind k, cell c, task u, project j) = b_k + z_ck + s_ck (sqrt(rho) alpha_c + sqrt(1 - rho) gamma_ck) + p_j + q_jk + r_jck - u,  u ~ N(0, sigma_u^2)
  cell c = (model, effort, harness); budget does not enter P. z_ck = benchmark logit of the kind's proxy on bench_lib's common scale (differences only; level from b_k).
  s_ck^2 = 4 / (n0 + 1) = prior variance of the cell (tau^2 = 1 / ((n0 + 1) p (1 - p)) at p = 0.5), n0 by proxy quality (N0); no prior -> n0 = 0 -> sd 2.
  alpha_c shared by c's kinds (share rho of the cell variance), gamma_ck kind-specific: a cell borrows the cell's other kinds. alpha, gamma ~ N(0, 1); b_k ~ N(0, B_SD^2).
  Project j (route_log project): p_j, q_jk, r_jck ~ N(0, sigma_p^2 x rho^2 | rho (1 - rho) | 1 - rho), total sd sigma_p (config route.sigma_p_logit, unfitted). r_jck = a project's own cell
  preference (the term that moves its routing; p_j + q_jk shift every cell of the kind alike). Partially pooled: few rows of j -> shrink to 0 -> the pool's pick. Project '?' (older rows) or none -> pool only.
  Task effect u integrated by Gauss-Hermite in the likelihood (attempts of one task share u) and in chains.
  Benchmark logits from bench_lib (one scale over sources: anchor pair midpoint = 0, their gap = anchor.logit_gap). A kind without a proxy (no_prior) has z = 0, n0 = 0.
Fit: MAP by Newton on the exact gradient and Hessian of the GH marginal likelihood; Laplace normal around it; DRAWS draws give score distributions.
Chain s -> t (t only after s failed): P = P_s + E_u[(1 - p_s(u)) p_t(u)]. score = P - lam_s C_s - (1 - P_s) lam_t C_t - lam_pm C_pm (1 + (1 - P_s)); single s: P_s - lam_s C_s - lam_pm C_pm.
  lam_b = price_b / C_REF(plan_b): on pace (price 1) one median task's quota must buy one full success. Costs in %5h per attempt on the budget's plan (cost_of); unfitted costs = C_REF(plan).
Escalation gate: p_t(u | s failed) rests on sigma_u (unfitted) + t's marginal prior; no benchmark measures it. A chain is eligible (BEST, exploration, pin) only when its link pair
  (kind, cell s, cell t) has ESC_MIN own escalations (escalations(): a task whose attempt on s failed and whose next attempt, on t, has a result); else data-only.
  ESC_MIN = N0["poor"]: a benchmark marginal standing in for the conditional is an inexact proxy, which prior() rates poor -> worth that many own outcomes; the gate asks
  the measured escalations to weigh at least as much as the modelled conditional.

Reads: nothing itself (library: route.py passes bench_lib.load's doc, the log rows and quota prices)
Default: read-only
"""
import functools, math, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bench_lib as bl  # noqa: E402
import quota_parse  # noqa: E402
import route_log as rl  # noqa: E402

# Prior strength = own outcomes a benchmark prior is worth, by the kind's proxy quality (a chosen trust level, not fitted); "none" = no benchmark prior.
N0 = {"good": 24, "fair": 10, "poor": 3, "none": 0}
# Own escalations a chain needs to be eligible: the conditional p_t(u | s failed) has no proxy but t's benchmark marginal = inexact -> poor (prior()'s rule) -> N0["poor"] outcomes.
ESC_MIN = N0["poor"]
B_SD = 2.0  # kind difficulty: flat-ish on the logit scale
RHO = 0.5  # share of a cell's prior variance common to the cell's kinds; no data to fit until one cell has outcomes in two kinds -> even split
SIGMA_TASK = 1.0  # task effect sd: unfitted until tasks with two attempts exist (route.py --sigma-task overrides)
GH_NODES = 20
TIE_PROB = 0.8  # incumbent hysteresis: flip off the incumbent only when P(score_top > score_next) >= this
DRAWS = 2000
SEED = 0  # draws reproducible: same log -> same ranking
# Cost per attempt (cost_of): API $ per task x the budget's plan weight (fits.json plans[plan][family].w5) = %5h on that plan. No weight -> unfitted, scored at C_REF(plan).
# C_REF(plan) = median %5h of own done tasks on that plan (fits.json est5); the pooled median when the plan has none. No done task with a fits row -> prior_table: median task_cost $ x plan w5. Neither -> cost terms off (route.py prints it).
C_PM = 2.5 / 9.6  # PM steering per round as a share of one median task: $2.5 of a $9.6 Opus slice (measurements.md 2026-11-07); PM cost is not attributable per task (quota_fit)
OWN_MIN_N = 3  # done tasks per (model, effort, kind) required before cost_of uses own median $ instead of scaled benchmark $
# Backfill, unit = attempt: Haiku-started tasks of quota_fit --by-task (all history 2026-10-16..12-02, both plans, task names deduplicated):
# 202 haiku-only = attempt successes, 20 haiku->opus escalations = attempt failures; mixed tasks (no order) left out. Success = not escalated (no merge check): biased up.
# Kind bounded + effort max = route.pin.bounded's cell, the only kind Haiku was routed first on. Opus: no seed, no Opus attempt failure is recorded.
# Not seeds: the 2026-11-07 one-round DONE counts (per round, not per attempt: a capped round continues).
# Weight: config route.seed_weight_n = total pseudo-count per seed cell; each seed attempt counts seed_weight_n / n, so a cell's own logged outcomes outweigh the seed after ~that many.
SEEDS = (("haiku", "max", "claude-code", "bounded", 202, 222),)


def model_key(m):
    """Claude ids -> their PRICE family ('claude-opus-5-5' -> 'opus'), others as given: log, benchmark rows and candidates meet on one key."""
    return quota_parse.family(m) or m


def vendor(key):
    """model_key -> vendor: Claude families -> 'claude', else the id's first dash part ('gemini-4-neon' -> 'gemini')."""
    return "claude" if key in quota_parse.PRICE else key.split("-")[0]


def cell_of(c):
    return (model_key(c["model"]), c["effort"], c["harness"])


def cell_str(cell):
    return " ".join(cell)


def sig(a):
    return 1.0 / (1.0 + np.exp(-a))


@functools.lru_cache(maxsize=None)
def gh(sigma_u):
    """-> (nodes u, weights) of E over u ~ N(0, sigma_u^2), GH_NODES points; sigma_u 0 -> one node. Cached: hermgauss per chain was a quarter of rank's time; callers never write the arrays."""
    if sigma_u <= 0:
        return np.zeros(1), np.ones(1)
    x, w = np.polynomial.hermite.hermgauss(GH_NODES)
    return math.sqrt(2.0) * sigma_u * x, w / math.sqrt(math.pi)


# ---- benchmark prior ----------------------------------------------------------------------------------------------

def bench_view(doc):
    """bench_lib.load doc (None = no file) -> {kind_proxy, tabs {source: {(model_key, effort, harness): logit}}, cost {(model_key, effort): Arena $ per task},
    task_cost {(model_key, effort): (mean $, 'task' | 'trial')}}: every source on bench_lib's one logit scale. Two ids of one family (model_key) -> their mean."""
    if doc is None:
        return {"kind_proxy": {}, "tabs": {}, "cost": {}, "task_cost": {}}
    tabs = {}
    for s in doc["sources"]:
        t = {}
        for (m, e, h), v in bl.logit_table(doc, s["id"]).items():
            t.setdefault((model_key(m), e, h), []).append(v)
        tabs[s["id"]] = {c: sum(v) / len(v) for c, v in t.items()}
    cost, per = {}, {}
    for r in (doc.get("cost") or {}).get("table", []):
        cost.setdefault((model_key(r["model"]), r["effort"]), []).append(r["cost_p50_usd"])
    for r in doc.get("task_cost") or []:
        per.setdefault((model_key(r["model"]), r["effort"]), {}).setdefault(r["per"], []).append(r["usd"])
    task_cost = {k: ((sum(v["task"]) / len(v["task"]), "task") if "task" in v else (sum(v["trial"]) / len(v["trial"]), "trial")) for k, v in per.items()}
    return {"kind_proxy": doc["kind_proxy"], "tabs": tabs, "cost": {k: sum(v) / len(v) for k, v in cost.items()}, "task_cost": task_cost}


NO_BENCH = bench_view(None)


def _lookup(table, cell):
    """-> (logit, exact?): exact cell (a row of harness 'any' matches every harness), else same model + effort, else same model (mean over its rows), else None."""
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
    """-> (weighted mean, all exact?, ids used) over the entries [{id, weight}] whose table has the cell's model; weights renormalised over those."""
    num = den = 0.0
    exact, used = True, []
    for x in entries:
        v, ex = _lookup(view["tabs"].get(x["id"], {}), cell)
        if v is not None:
            num, den, exact = num + x["weight"] * v, den + x["weight"], exact and ex
            used.append(x["id"])
    return (num / den if den else 0.0), exact, used


def no_prior(view, kind):
    """True when no benchmark source proxies the kind, or its board sources hold no loaded rows (no download): P comes from own outcomes + seeds only."""
    kp = view["kind_proxy"].get(kind)
    return not kp or not any(view["tabs"].get(x["id"]) for x in kp.get("sources", []))


def prior(view, kind, cell):
    """-> (z, n0, label) of cell in kind. Board sources first (kind quality; any inexact match -> poor, label ~). No board row for the model: the kind's fallback
    sources (poor, label fallback:..), never mixed with board values. Neither: lowest same-vendor value of either, poor ('unscored'). No proxy -> (0, 0, 'none')."""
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


# ---- observations -------------------------------------------------------------------------------------------------

def seed_obs(weight_n=None):
    """SEEDS -> observations, each outcome its own task (counts carry no task identity), weight w = weight_n / n per attempt (None = 1: full count)."""
    out = []
    for i, (m, e, h, k, done, n) in enumerate(SEEDS):
        w = 1.0 if weight_n is None else weight_n / n
        out += [{"task": f"seed{i}-{j}", "kind": k, "cell": (m, e, h), "y": float(j < done), "w": w} for j in range(n)]
    return out


def log_obs(rows):
    """Routing log rows -> observations: closed attempts with outcome done | fail and a kind (abandoned, open and dispatch-less attempts carry no result)."""
    out = []
    for a in rl.attempts(rows):
        if a["outcome"] in ("done", "fail") and a["kind"] is not None:
            j = None if a["project"] == rl.LEGACY else a["project"]
            out.append({"task": a["task"], "kind": a["kind"], "cell": cell_of(a["candidate"]), "y": float(a["outcome"] == "done"), "w": 1.0, "project": j})
    return out


def escalations(obs, kind):
    """-> {(cell s, cell t): own escalations} in kind: per task (project, task; obs in attempt order), an attempt on s that failed followed by one on another cell t with a result.
    Pooled over projects. Seeds never count: each seed outcome is its own task."""
    seq = {}
    for o in obs:
        if o["kind"] == kind:
            seq.setdefault((o.get("project"), o["task"]), []).append(o)
    out = {}
    for lst in seq.values():
        for a, b in zip(lst, lst[1:]):
            if a["y"] == 0 and a["cell"] != b["cell"]:
                out[(a["cell"], b["cell"])] = out.get((a["cell"], b["cell"]), 0) + 1
    return out


# ---- fit ----------------------------------------------------------------------------------------------------------

class Model:
    """Laplace posterior over theta = (b_k, alpha_c, gamma_ck, p_j, q_jk, r_jck), all standardised (sd 1 but b_k). Built by fit(); predicts eta draws for (cell, kind, project)."""

    def __init__(self, kinds, cells, pairs, pri, rho, sigma_u, sigma_p=0.0, projects=(), pk=(), pck=()):
        self.kinds, self.cells, self.pairs, self.pri, self.rho, self.sigma_u, self.sigma_p = kinds, cells, pairs, pri, rho, sigma_u, sigma_p
        self.ib = {k: i for i, k in enumerate(kinds)}
        o = len(kinds)
        idx = []
        for keys in (cells, pairs, projects, pk, pck):
            idx.append({x: o + i for i, x in enumerate(keys)})
            o += len(keys)
        self.ia, self.ig, self.ip, self.iq, self.ir = idx
        self.P = o
        self.var = np.ones(self.P)
        self.var[:len(kinds)] = B_SD ** 2
        self.mean = np.zeros(self.P)
        self.cov = np.diag(self.var)

    def row(self, cell, kind, project=None):
        """-> (design row, offset): eta = offset + row . theta. project None or without parameters -> pool (its effects at their prior mean 0)."""
        z, n0, _ = self.pri[(cell, kind)]
        s = math.sqrt(4.0 / (n0 + 1))
        r = np.zeros(self.P)
        r[self.ib[kind]] = 1.0
        r[self.ia[cell]] = s * math.sqrt(self.rho)
        r[self.ig[(cell, kind)]] = s * math.sqrt(1 - self.rho)
        if project in self.ip:
            sp, rho = self.sigma_p, self.rho
            r[self.ip[project]] = sp * rho
            r[self.iq[(project, kind)]] = sp * math.sqrt(rho * (1 - rho))
            r[self.ir[(project, cell, kind)]] = sp * math.sqrt(1 - rho)
        return r, z

    def draws(self, n=DRAWS, seed=SEED):
        return np.random.default_rng(seed).multivariate_normal(self.mean, self.cov, size=n, method="cholesky")


def _post(theta, X, off, y, task_idx, n_tasks, var, u, w, need_hess, tw=None):
    """-> (log posterior, gradient, Hessian or None) of the GH-marginal likelihood + Gaussian prior. Exact: H_eta = -diag(E_pi s') + Cov_pi(r) per task.
    tw: per-task weight on its log marginal (None = 1): a weighted task = tw copies of it (seed down-weighting)."""
    tw = np.ones(n_tasks) if tw is None else tw
    eta = off + X @ theta
    A = eta[:, None] - u[None, :]  # obs x nodes
    sgn = 2 * y - 1
    ll = -np.logaddexp(0.0, -sgn[:, None] * A)  # log sigma(+-A)
    S = np.zeros((n_tasks, len(u)))
    np.add.at(S, task_idx, ll)
    L = S + np.log(w)[None, :]
    mx = L.max(axis=1, keepdims=True)
    lse = mx[:, 0] + np.log(np.exp(L - mx).sum(axis=1))
    pi = np.exp(L - lse[:, None])  # task x nodes: posterior weight of each node given the task's outcomes
    p = sig(A)
    r = y[:, None] - p
    pio = pi[task_idx]  # obs x nodes
    wo = tw[task_idx]
    g_eta = (pio * r).sum(axis=1)
    logp = (tw * lse).sum() - 0.5 * (theta ** 2 / var).sum()
    grad = X.T @ (wo * g_eta) - theta / var
    if not need_hess:
        return logp, grad, None
    d = wo * (pio * p * (1 - p)).sum(axis=1)
    H = -(X.T * d) @ X
    Q = np.zeros((n_tasks, len(u), X.shape[1]))
    np.add.at(Q, task_idx, (r - g_eta[:, None])[:, :, None] * X[:, None, :])
    H += np.einsum("tj,tjp,tjq->pq", pi * tw[:, None], Q, Q)
    H -= np.diag(1.0 / var)
    return logp, grad, H


def fit(obs, query, bench, sigma_u=SIGMA_TASK, rho=RHO, sigma_p=0.0, project=None):
    """obs + query [(cell, kind)] of project (None = pool) -> Model at the MAP with Laplace covariance. Parameters span every kind, every cell and (cell, kind) seen in
    obs or query, and per project (obs' projects + the query's; sigma_p 0 -> none) its p_j, q_jk, r_jck seen there; one with no data keeps its prior exactly."""
    pairs = sorted({(o["cell"], o["kind"]) for o in obs} | set(query))
    cells = sorted({c for c, _ in pairs})
    pri = {p: prior(bench, p[1], p[0]) for p in pairs}
    trip = set()
    if sigma_p > 0:
        trip = {(o["project"], o["cell"], o["kind"]) for o in obs if o.get("project")} | ({(project, c, k) for c, k in query} if project else set())
    trip = sorted(trip)
    m = Model(list(rl.KINDS), cells, pairs, pri, rho, sigma_u, sigma_p, sorted({j for j, _c, _k in trip}), sorted({(j, k) for j, _c, k in trip}), trip)
    if not obs:
        return m
    rows = [m.row(o["cell"], o["kind"], o.get("project")) for o in obs]
    X = np.array([r for r, _ in rows])
    off = np.array([z for _, z in rows])
    y = np.array([o["y"] for o in obs])
    tasks = {}
    task_idx = np.array([tasks.setdefault(o["task"], len(tasks)) for o in obs])
    tw = np.ones(len(tasks))
    tw[task_idx] = [o.get("w", 1.0) for o in obs]  # one weight per task: a task's attempts share it
    u, w = gh(sigma_u)
    theta = np.zeros(m.P)
    lp, g, H = _post(theta, X, off, y, task_idx, len(tasks), m.var, u, w, True, tw)
    for _ in range(100):
        step = np.linalg.solve(H, -g)
        t = 1.0
        while True:  # a task's GH mixture need not be log-concave: halve the step until the log posterior does not fall
            lp2, _g, _ = _post(theta + t * step, X, off, y, task_idx, len(tasks), m.var, u, w, False, tw)
            if lp2 >= lp - 1e-12 or t < 1e-6:
                break
            t /= 2
        theta = theta + t * step
        lp, g, H = _post(theta, X, off, y, task_idx, len(tasks), m.var, u, w, True, tw)
        if np.max(np.abs(g)) < 1e-9:
            break
    m.mean = theta
    neg = -H
    m.cov = np.linalg.inv(neg)
    m.cov = (m.cov + m.cov.T) / 2
    return m


# ---- chains, score, ties, gates -----------------------------------------------------------------------------------

def chain_p(eta_s, eta_t, sigma_u):
    """Arrays of eta (draws) -> (P_s, P_final) with u integrated: P_final = P_s + E_u[(1 - p_s(u)) p_t(u)]; eta_t None = single."""
    u, w = gh(sigma_u)
    ps = sig(np.asarray(eta_s, dtype=float)[..., None] - u)
    p_s = (ps * w).sum(axis=-1)
    if eta_t is None:
        return p_s, p_s
    pt = sig(np.asarray(eta_t, dtype=float)[..., None] - u)
    return p_s, p_s + ((1 - ps) * pt * w).sum(axis=-1)


def chain_score(p_s, p_final, cost_s, lam_s, cost_t=None, lam_t=None, lam_pm=1.0, c_pm=C_PM):
    """Net value of a chain (module docstring); cost_t None = single."""
    if cost_t is None:
        return p_final - lam_s * cost_s - lam_pm * c_pm
    return p_final - lam_s * cost_s - (1 - p_s) * lam_t * cost_t - lam_pm * c_pm * (2 - p_s)


def fits_view(doc):
    """fits.json doc (None = no file) -> {plans {plan: {family: {w5, ...}}}, tasks {task name: [rows]}, ratio, spread}; old fits.json without ratio/spread loads with None."""
    if doc is None:
        return {"plans": {}, "tasks": {}, "ratio": None, "spread": None}
    tasks = {}
    for t in doc.get("tasks", []):
        tasks.setdefault(t["task"], []).append(t)
    ratio = (doc.get("ratio") or {}).get("value") if isinstance(doc.get("ratio"), dict) else doc.get("ratio")
    spread = (doc.get("spread") or {}).get("value") if isinstance(doc.get("spread"), dict) else doc.get("spread")
    return {"plans": doc.get("plans", {}), "tasks": tasks, "ratio": ratio, "spread": spread}


def own_usd(done, fits, min_n=OWN_MIN_N):
    """done = [(task, kind, cell)] of the attempts that ended done -> {(family, effort, kind): median $ per task} for cells with >= min_n distinct done tasks.
    Joined by task name + kind; each task counts once per (family, effort, kind) so a repeat attempt does not weigh twice."""
    by = {}
    for task, kind, fam, eff in {(t, k, c[0], c[1]) for t, k, c in done}:
        rows = [r for r in fits["tasks"].get(task, ()) if r["kind"] == kind]
        if rows and fam in rows[0]["usd"]:
            by.setdefault((fam, eff, kind), []).append(rows[0]["usd"][fam])
    return {k: float(np.median(v)) for k, v in by.items() if len(v) >= min_n}


def ref_table(done, fits):
    """done -> {plan: C_REF}: median est5 (%5h) of the distinct done (task, kind) rows per plan; key None = pooled median over all plans (the fallback of a plan with none). Empty = no done task with a row."""
    by = {}
    for task, kind in {(t, k) for t, k, _ in done}:
        for r in fits["tasks"].get(task, ()):
            if r["kind"] == kind and r.get("est5") is not None:
                by.setdefault(r["plan"], []).append(r["est5"])
    if not by:
        return {}
    out = {p: float(np.median(v)) for p, v in by.items()}
    out[None] = float(np.median([x for v in by.values() for x in v]))
    return out


def prior_table(bench, fits):
    """-> {plan: C_REF} of the no-done-task case: median of the download's per-task $ (task_cost, 'task' rows) x ratio x the plan's w5 = %5h, cost_of's scale; key None = pooled. Empty = no ratio or no priced cell with a weight.
    Over every task_cost cell, not the candidates: a candidate-dependent C_REF would break the pool independence of a chain's score."""
    ratio = fits.get("ratio")
    if ratio is None:
        return {}
    by = {}
    for (fam, _eff), (usd, per) in bench["task_cost"].items():
        if per != "task":
            continue
        for plan, fams in fits["plans"].items():
            w = (fams.get(fam) or {}).get("w5")
            if w is not None:
                by.setdefault(plan, []).append(usd * ratio * w)
    if not by:
        return {}
    out = {p: float(np.median(v)) for p, v in by.items()}
    out[None] = float(np.median([x for v in by.values() for x in v]))
    return out


def cost_refs(done, fits, bench):
    """-> (own $ per (family, kind), C_REF table, src): C_REF from the own done tasks (ref_table) when any has a fits row, else the benchmark prior (prior_table); src own | prior | None = cost terms off."""
    own_cost, ref = own_usd(done, fits), ref_table(done, fits)
    if ref:
        return own_cost, ref, "own"
    ref = prior_table(bench, fits)
    return own_cost, ref, "prior" if ref else None


def cost_of(cell, kind, plan, bench, fits, own, ref):
    """-> {usd, usd_src, pct5h, pct7d, ref, ref_src, score}: API $ per task (own median with >= OWN_MIN_N tasks -> 'own', else benchmark task_cost x fits.ratio -> 'bench'; no ratio -> unfitted, never raw benchmark $)
    x the plan's w5 / w7 = %5h / %7d (None = unfitted). score = pct5h, or C_REF(plan) when unfitted (0 with no reference, flagged by rank); ref = C_REF of the plan, ref_src plan | pooled | None."""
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
    rv = ref[plan] if plan in ref else ref.get(None)
    ref_src = None if rv is None else ("plan" if plan in ref else "pooled")
    return {"usd": usd, "usd_src": src, "pct5h": pct5h, "pct7d": pct7d, "ref": rv, "ref_src": ref_src, "score": pct5h if pct5h is not None else (rv or 0.0)}


def expect(s, t, p_s, key):
    """E[key] of a chain s (-> t after s failed): s + (1 - P_s) x t; None when a link lacks the key (usd unpriced, pct5h unfitted)."""
    if t is None:
        return s[key]
    if s[key] is None or t[key] is None:
        return None
    return s[key] + float(np.mean(1 - p_s)) * t[key]


def gate(cand, kind, providers=None, forbid=(), blocked=None):
    """-> reason the candidate is dropped, or None. providers: allowed harnesses (None = all); forbid: [{model?, harness?, kind?}] (config route.forbid);
    blocked: {budget: reason} (quota_status gate: Stop, Hold5h, stale or no reading)."""
    if providers is not None and cand["harness"] not in providers:
        return f"harness {cand['harness']} not offered"
    if (blocked or {}).get(cand["budget"]):
        return f"@{cand['budget']} {blocked[cand['budget']]}"
    for f in forbid:
        if all({"kind": kind, "harness": cand["harness"], "model": model_key(cand["model"])}[k] == (model_key(v) if k == "model" else v) for k, v in f.items()):
            return "forbidden " + " ".join(f"{k}={v}" for k, v in sorted(f.items()))
    return None


def scored(src, own_n):
    """A (cell, kind) is scored when it has own outcomes (seeds count) or a benchmark prior for the kind (label not none / unscored). Unscored = P is the bare prior:
    every unscored cell ties with every other, so it may never be BEST or an exploration pick (only route.pin names it)."""
    return own_n > 0 or src not in ("none", "unscored")


def choose(mean_scores, S, p80, chain_keys, incumbent, own_n, eligible, tie_prob=TIE_PROB):
    """Incumbent hysteresis + fewest-n exploration over eligible chains only (scored, escalation backed: rank()). mean_scores, S (chains x draws), p80 [(lo, hi)] of P, keys in rank order.
    Leader = top eligible; tie set = leader + every eligible j with P(S_lead > S_j) < tie_prob. -> (index, tie): the incumbent when in the tie set, else the fewest own
    outcomes among tied chains whose P interval overlaps the leader's (rank order breaks equal n). No eligible chain -> (None, False)."""
    pool = [j for j in range(len(mean_scores)) if eligible[j]]
    if not pool:
        return None, False
    top = max(pool, key=lambda j: mean_scores[j])
    tied = [j for j in pool if j == top or float(np.mean(S[top] > S[j])) < tie_prob]
    if len(tied) == 1:
        return top, False
    if incumbent is not None and incumbent in [chain_keys[j] for j in tied]:
        return chain_keys.index(incumbent), True
    lo, hi = p80[top]
    near = [j for j in tied if p80[j][0] <= hi and p80[j][1] >= lo]
    return min(near, key=lambda j: (own_n[j], -mean_scores[j])), True


def rank(kind, cands, obs, bench, prices=None, sigma_u=SIGMA_TASK, providers=None, forbid=(), blocked=None,
         incumbent=None, pm_price=1.0, tie_prob=TIE_PROB, draws=DRAWS, sigma_p=0.0, project=None, plans=None, fits=None, done=()):
    """Scores for project (None = pool; sigma_p = config route.sigma_p_logit). -> {chains: [..] best first (available only), pick: index, tie, best: {chain, gate, entry}, data_only, gated: {cand: reason}}.
    bench = bench_view(). prices: {budget: scarcity price} (quota_status 'price'); missing = 1 (on pace). Entry: scored (every link), esc (k own escalations of the link pair; None = single),
    eligible = scored and (single or k >= ESC_MIN). best = the top eligible chain over every candidate, gated ones included, each budget at its price (none: 1); entry = its chain.
    data_only = the top scored available chain when it is not eligible and outscores the pick (shown, never picked).
    Cost: own $ per (family, kind) from the done tasks (own_usd; fits tasks carry no effort), C_REF per plan (cost_refs: own done tasks, else the benchmark prior); neither -> cost terms off (lambda 0).
    Order: best mean first (ties: stable input order; price enters only through the cost term)."""
    prices = prices or {}
    plans = plans or {}  # {budget: plan key}; a budget without one (no reading, no fit) is unfitted
    fits = fits or {"plans": {}, "tasks": {}}
    own_cost, ref, _src = cost_refs(done, fits, bench)
    gated ={rl.cand_str(c): gate(c, kind, providers, forbid, blocked) for c in cands}
    m = fit(obs, [(cell_of(c), kind) for c in cands], bench, sigma_u, sigma_p=sigma_p, project=project)
    D = m.draws(draws)
    eta = {}  # per cell, not per candidate: budget does not enter P
    for cell in {cell_of(c) for c in cands}:
        r, z = m.row(cell, kind, project)
        eta[cell] = z + D @ r
    pc = {}  # (cell_s, cell_t) -> chain_p: candidates on several budgets share one P

    def p_of(cs, ct):
        if (cs, ct) not in pc:
            pc[(cs, ct)] = chain_p(eta[cs], None if ct is None else eta[ct], sigma_u)
        return pc[(cs, ct)]

    own = {}
    for o in obs:
        if o["kind"] == kind:
            own[o["cell"]] = own.get(o["cell"], 0) + o.get("w", 1.0)  # effective n: a seed attempt counts its weight
    esc = escalations(obs, kind)
    def cost(c):  # the candidate's cost on its budget's plan (cost_of)
        return cost_of(cell_of(c), kind, plans.get(c["budget"]), bench, fits, own_cost, ref)

    def lam(c, info):  # scarcity price per C_REF of the plan (on pace = 1; no reference: 0, the cost term is off)
        return prices.get(c["budget"], 1.0) / info["ref"] if info["ref"] else 0.0

    out = []
    for s in cands:
        for t in [None] + [t for t in cands if cell_of(t) != cell_of(s)]:
            p_s, p_f = p_of(cell_of(s), None if t is None else cell_of(t))
            i_s = cost(s)
            i_t = None if t is None else cost(t)
            sc = chain_score(p_s, p_f, i_s["score"], lam(s, i_s), None if t is None else i_t["score"], None if t is None else lam(t, i_t), pm_price, C_PM)
            chain = [s] if t is None else [s, t]
            k = None if t is None else esc.get((cell_of(s), cell_of(t)), 0)
            usd = expect(i_s, i_t, p_s, "usd")
            out.append({"chain": chain, "key": tuple(rl.cand_str(c) for c in chain), "S": sc, "mean": float(np.mean(sc)), "P": p_f, "P_s": p_s,
                        "cost": expect(i_s, i_t, p_s, "score"), "usd": usd, "usd_src": [i_s["usd_src"]] if i_t is None else [i_s["usd_src"], i_t["usd_src"]],
                        "pct5h": expect(i_s, i_t, p_s, "pct5h"), "priced": usd is not None,
                        "own_n": sum(own.get(cell_of(c), 0) for c in chain),
                        "scored": all(scored(m.pri[(cell_of(c), kind)][2], own.get(cell_of(c), 0)) for c in chain),
                        "n0": [m.pri[(cell_of(c), kind)][1] for c in chain], "src": [m.pri[(cell_of(c), kind)][2] for c in chain], "esc": k})
            e = out[-1]
            e["eligible"] = e["scored"] and (k is None or k >= ESC_MIN)
    full = sorted(out, key=lambda e: -e["mean"])
    best = next((e for e in full if e["eligible"]), None)  # unscored or escalation-unbacked chains are never best (choose())
    best_gate = None if best is None else next((gated[k] for k in best["key"] if gated[k]), None)
    avail = [e for e in full if not any(gated[k] for k in e["key"])]  # a chain's score does not depend on the pool: filter, never re-score
    res = {"chains": avail, "pick": None, "tie": False, "gated": {k: v for k, v in gated.items() if v}, "data_only": None,
           "best": None if best is None else {"chain": best["chain"], "gate": best_gate, "entry": best}, "model": m}
    if avail:
        means = np.array([e["mean"] for e in avail])
        S = np.array([e["S"] for e in avail])
        p80 = [tuple(map(float, q)) for q in np.quantile(np.array([e["P"] for e in avail]), (0.1, 0.9), axis=1).T]
        res["pick"], res["tie"] = choose(means, S, p80, [e["key"] for e in avail], incumbent, [e["own_n"] for e in avail], [e["eligible"] for e in avail], tie_prob)
        top = next((e for e in avail if e["scored"]), None)
        if top is not None and not top["eligible"] and (res["pick"] is None or top["mean"] > avail[res["pick"]]["mean"]):
            res["data_only"] = top
    return res
