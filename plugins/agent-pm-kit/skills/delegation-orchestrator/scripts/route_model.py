# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy"]
# ///
"""Routing model: P(success) per (kind, candidate) from benchmark priors + own outcomes, chains s -> t, net-value score, gates, ties. Library of route.py.

logit P(attempt succeeds | kind k, cell c, task u) = b_k + z_ck + s_ck (sqrt(rho) alpha_c + sqrt(1 - rho) gamma_ck) + beta . x - u,  u ~ N(0, sigma_u^2)
  cell c = (model, effort, harness); budget does not enter P. z_ck = benchmark logit of the kind's proxy, centred per source (differences only; level from b_k).
  s_ck^2 = 4 / (n0 + 1) = prior variance of the cell (tau^2 = 1 / ((n0 + 1) p (1 - p)) at p = 0.5), n0 by proxy quality (N0); no prior -> n0 = 0 -> sd 2.
  alpha_c shared by c's kinds (share rho of the cell variance), gamma_ck kind-specific: a cell borrows the cell's other kinds. alpha, gamma ~ N(0, 1); b_k ~ N(0, B_SD^2); beta ~ N(0, 1).
  x = (wide: files named > WIDE_FILES, root_cause). Task effect u integrated by Gauss-Hermite in the likelihood (attempts of one task share u) and in chains.
Fit: MAP by Newton on the exact gradient and Hessian of the GH marginal likelihood; Laplace normal around it; DRAWS draws give score distributions.
Chain s -> t (t only after s failed): P = P_s + E_u[(1 - p_s(u)) p_t(u)]. score = P - lam_s C_s - (1 - P_s) lam_t C_t - lam_pm C_pm (1 + (1 - P_s)); single s: P_s - lam_s C_s - lam_pm C_pm.
  lam_b = price_b / C_REF: on pace (price 1) one median task's quota must buy one full success. Costs in %5h per attempt (COST_PRIOR); unpriced models cost C_REF.

Reads: <plugin>/skills/delegation-orchestrator/data/benchmarks.json and <state>/routing/benchmarks.json (local-only rows) when present
Default: read-only
"""
import json, math, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _paths  # noqa: E402
import quota_parse  # noqa: E402
import route_log as rl  # noqa: E402

# Prior strength = own outcomes a benchmark prior is worth, by the kind's proxy quality (a chosen trust level, not fitted); "none" = no benchmark prior.
N0 = {"good": 24, "fair": 10, "poor": 3, "none": 0}
B_SD = 2.0  # kind difficulty: flat-ish on the logit scale
BETA_SD = 1.0
RHO = 0.5  # share of a cell's prior variance common to the cell's kinds; no data to fit until one cell has outcomes in two kinds -> even split
SIGMA_TASK = 1.0  # task effect sd: unfitted until tasks with two attempts exist; rank prints the top chain at x0.5 and x2 instead of trusting it
GH_NODES = 20
TIE_PROB = 0.8  # incumbent hysteresis: flip off the incumbent only when P(score_top > score_next) >= this
DRAWS = 2000
SEED = 0  # draws reproducible: same log -> same ranking
WIDE_FILES = 12  # files named in the brief: above this the 2026-11-07 file-count rule split the outcomes (measurements.md Routing evidence)
FEATURES = ("wide", "root_cause")
P_CLIP = 0.01  # a benchmark score of 0 or 100 % -> finite logit
STALE_DAYS = 60
# Cost per attempt in %5h, by family: medians of single-model tasks, quota_fit --by-task 2026-12-02 (opus-only 2.20, haiku-only 0.87, sonnet-only 0.83);
# fable = opus x list-price ratio 2 (no fable worker task). Units cancel in lam C = price C / C_REF, so %5h vs %7d does not matter while both use one.
COST_PRIOR = {"opus": 2.20, "haiku": 0.87, "sonnet": 0.83, "fable": 4.40}
C_REF = 2.20  # median quota per successful task; fallback = opus-only median (575 of 842 single-model tasks) until the log has successes with cost
C_PM = 0.57  # PM steering per round: $2.5 of a $9.6 Opus slice (measurements.md 2026-11-07) x C_REF
DEFAULT_FORBID = ({"harness": "antigravity", "kind": "unknown"},)  # antigravity.md Routing step 5 field failures; a config key replaces it later
# Backfill, unit = attempt: Haiku-started tasks of quota_fit --by-task (all history 2026-10-16..12-02, both plans, task names deduplicated):
# 202 haiku-only = attempt successes, 20 haiku->opus escalations = attempt failures; mixed tasks (no order) left out. Success = not escalated (no merge check): biased up.
# Kind bounded + effort max = routing.bounded, the only kind Haiku was routed first on. Opus: no seed, no Opus attempt failure is recorded.
# Not seeds: the 2026-11-07 one-round DONE counts (per round, not per attempt: a capped round continues).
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


def gh(sigma_u):
    """-> (nodes u, weights) of E over u ~ N(0, sigma_u^2), GH_NODES points; sigma_u 0 -> one node."""
    if sigma_u <= 0:
        return np.zeros(1), np.ones(1)
    x, w = np.polynomial.hermite.hermgauss(GH_NODES)
    return math.sqrt(2.0) * sigma_u * x, w / math.sqrt(math.pi)


# ---- benchmark prior ----------------------------------------------------------------------------------------------

def bench_paths(state=None):
    return [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "benchmarks.json"),
            os.path.join(state or _paths.state_root(), "routing", "benchmarks.json")]


def load_bench(paths):
    """Benchmark files ({sources [{id, url, licence, attribution, fetched, scale?}], rows [{model, effort, harness, source, score, ci95}],
    kind_proxy {kind: {sources [{id, weight}], quality good|fair|poor}}}) -> one {sources {id: src}, rows [..], kind_proxy {kind: ..}}; later files add sources/rows and replace a kind's proxy. Missing file = skipped."""
    out = {"sources": {}, "rows": [], "kind_proxy": {}}
    for p in paths:
        try:
            with open(p, encoding="utf-8") as f:
                d = json.load(f)
        except FileNotFoundError:
            continue
        out["sources"].update({s["id"]: s for s in d.get("sources", [])})
        out["rows"] += d.get("rows", [])
        out["kind_proxy"].update(d.get("kind_proxy", {}))
    return out


def _logit_of(row, src):
    """Row score -> logit. Source 'scale': percent (default, 0-100) or logit (already mapped, e.g. Arena via its least-squares map)."""
    if (src or {}).get("scale") == "logit":
        return float(row["score"])
    p = min(max(float(row["score"]) / 100.0, P_CLIP), 1 - P_CLIP)
    return math.log(p / (1 - p))


def _source_table(bench, sid):
    """-> {cell: centred logit} for one source: logit minus the source's mean over its cells (the file holds our model set only)."""
    src = bench["sources"].get(sid)
    by = {}
    for r in bench["rows"]:
        if r.get("source") == sid:
            by.setdefault((model_key(r["model"]), r.get("effort"), r.get("harness")), []).append(_logit_of(r, src))
    if not by:
        return {}
    cells = {c: sum(v) / len(v) for c, v in by.items()}
    mean = sum(cells.values()) / len(cells)
    return {c: v - mean for c, v in cells.items()}


def _lookup(table, cell):
    """-> (centred logit, exact?): exact cell, else same model + effort, else same model (mean over its rows), else None."""
    if cell in table:
        return table[cell], True
    for match in (lambda c: c[:2] == cell[:2], lambda c: c[0] == cell[0]):
        hit = [v for c, v in table.items() if match(c)]
        if hit:
            return sum(hit) / len(hit), False
    return None, False


def prior(bench, kind, cell):
    """-> (z, n0, label) of cell in kind. Weighted proxy sources the cell has rows in; any inexact match -> poor. No row: lowest same-vendor cell, poor ('unscored');
    no proxy for the kind or no file -> (0, 0, 'none')."""
    kp = bench["kind_proxy"].get(kind)
    if not kp or not kp.get("sources"):
        return 0.0, N0["none"], "none"
    tabs = [(_source_table(bench, s["id"]), float(s.get("weight", 1.0)), s["id"]) for s in kp["sources"]]
    num = den = 0.0
    exact, used = True, []
    for tab, w, sid in tabs:
        v, ex = _lookup(tab, cell)
        if v is not None:
            num, den, exact = num + w * v, den + w, exact and ex
            used.append(sid)
    if den > 0:
        q = kp.get("quality", "poor") if exact else "poor"
        return num / den, N0[q], "+".join(used) + ("" if exact else "~")
    low = [v for tab, _w, _s in tabs for c, v in tab.items() if vendor(c[0]) == vendor(cell[0])]
    if low:
        return min(low), N0["poor"], "unscored"
    return 0.0, N0["none"], "none"


def stale_days(bench, now):
    """-> days since the newest source 'fetched' (YYYY-MM-DD), None when no source has one."""
    import datetime as dt
    ts = []
    for s in bench["sources"].values():
        try:
            ts.append(dt.datetime.strptime(s["fetched"], "%Y-%m-%d").replace(tzinfo=dt.timezone.utc).timestamp())
        except (KeyError, TypeError, ValueError):
            pass
    return None if not ts else (now - max(ts)) / 86400.0


# ---- observations -------------------------------------------------------------------------------------------------

def features(files, root_cause):
    return np.array([float(files is not None and files > WIDE_FILES), float(bool(root_cause))])


def seed_obs():
    """SEEDS -> observations, each outcome its own task (counts carry no task identity)."""
    out = []
    for i, (m, e, h, k, done, n) in enumerate(SEEDS):
        out += [{"task": f"seed{i}-{j}", "kind": k, "cell": (m, e, h), "x": features(None, None), "y": float(j < done)} for j in range(n)]
    return out


def log_obs(rows):
    """Routing log rows -> observations: closed attempts with outcome done | fail and a kind (abandoned, open and dispatch-less attempts carry no result)."""
    out = []
    for a in rl.attempts(rows):
        if a["outcome"] in ("done", "fail") and a["kind"] is not None:
            x = a["dispatch"]["x"]
            out.append({"task": a["task"], "kind": a["kind"], "cell": cell_of(a["candidate"]), "x": features(x["files"], x["root_cause"]), "y": float(a["outcome"] == "done")})
    return out


# ---- fit ----------------------------------------------------------------------------------------------------------

class Model:
    """Laplace posterior over theta = (b_k, alpha_c, gamma_ck, beta). Built by fit(); predicts eta draws for (cell, kind, x)."""

    def __init__(self, kinds, cells, pairs, pri, rho, sigma_u):
        self.kinds, self.cells, self.pairs, self.pri, self.rho, self.sigma_u = kinds, cells, pairs, pri, rho, sigma_u
        self.ib = {k: i for i, k in enumerate(kinds)}
        o = len(kinds)
        self.ia = {c: o + i for i, c in enumerate(cells)}
        o += len(cells)
        self.ig = {p: o + i for i, p in enumerate(pairs)}
        o += len(pairs)
        self.ix = o
        self.P = o + len(FEATURES)
        self.var = np.ones(self.P)
        self.var[:len(kinds)] = B_SD ** 2
        self.var[self.ix:] = BETA_SD ** 2
        self.mean = np.zeros(self.P)
        self.cov = np.diag(self.var)

    def row(self, cell, kind, x):
        """-> (design row, offset): eta = offset + row . theta."""
        z, n0, _ = self.pri[(cell, kind)]
        s = math.sqrt(4.0 / (n0 + 1))
        r = np.zeros(self.P)
        r[self.ib[kind]] = 1.0
        r[self.ia[cell]] = s * math.sqrt(self.rho)
        r[self.ig[(cell, kind)]] = s * math.sqrt(1 - self.rho)
        r[self.ix:] = x
        return r, z

    def draws(self, n=DRAWS, seed=SEED):
        return np.random.default_rng(seed).multivariate_normal(self.mean, self.cov, size=n, method="cholesky")


def _post(theta, X, off, y, task_idx, n_tasks, var, u, w, need_hess):
    """-> (log posterior, gradient, Hessian or None) of the GH-marginal likelihood + Gaussian prior. Exact: H_eta = -diag(E_pi s') + Cov_pi(r) per task."""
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
    g_eta = (pio * r).sum(axis=1)
    logp = lse.sum() - 0.5 * (theta ** 2 / var).sum()
    grad = X.T @ g_eta - theta / var
    if not need_hess:
        return logp, grad, None
    d = (pio * p * (1 - p)).sum(axis=1)
    H = -(X.T * d) @ X
    Q = np.zeros((n_tasks, len(u), X.shape[1]))
    np.add.at(Q, task_idx, (r - g_eta[:, None])[:, :, None] * X[:, None, :])
    H += np.einsum("tj,tjp,tjq->pq", pi, Q, Q)
    H -= np.diag(1.0 / var)
    return logp, grad, H


def fit(obs, query, bench, sigma_u=SIGMA_TASK, rho=RHO):
    """obs + query [(cell, kind)] -> Model at the MAP with Laplace covariance. Parameters span every kind, every cell and (cell, kind) seen in obs or query;
    one with no data keeps its prior exactly."""
    pairs = sorted({(o["cell"], o["kind"]) for o in obs} | set(query))
    cells = sorted({c for c, _ in pairs})
    pri = {p: prior(bench, p[1], p[0]) for p in pairs}
    m = Model(list(rl.KINDS), cells, pairs, pri, rho, sigma_u)
    if not obs:
        return m
    rows = [m.row(o["cell"], o["kind"], o["x"]) for o in obs]
    X = np.array([r for r, _ in rows])
    off = np.array([z for _, z in rows])
    y = np.array([o["y"] for o in obs])
    tasks = {}
    task_idx = np.array([tasks.setdefault(o["task"], len(tasks)) for o in obs])
    u, w = gh(sigma_u)
    theta = np.zeros(m.P)
    lp, g, H = _post(theta, X, off, y, task_idx, len(tasks), m.var, u, w, True)
    for _ in range(100):
        step = np.linalg.solve(H, -g)
        t = 1.0
        while True:  # a task's GH mixture need not be log-concave: halve the step until the log posterior does not fall
            lp2, _g, _ = _post(theta + t * step, X, off, y, task_idx, len(tasks), m.var, u, w, False)
            if lp2 >= lp - 1e-12 or t < 1e-6:
                break
            t /= 2
        theta = theta + t * step
        lp, g, H = _post(theta, X, off, y, task_idx, len(tasks), m.var, u, w, True)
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


def chain_score(p_s, p_final, cost_s, lam_s, cost_t=None, lam_t=None, lam_pm=1.0 / C_REF, c_pm=C_PM):
    """Net value of a chain (module docstring); cost_t None = single."""
    if cost_t is None:
        return p_final - lam_s * cost_s - lam_pm * c_pm
    return p_final - lam_s * cost_s - (1 - p_s) * lam_t * cost_t - lam_pm * c_pm * (2 - p_s)


def cost_of(cell):
    """-> (%5h per attempt, priced?): COST_PRIOR by family; unpriced = C_REF (a neutral median task), flagged."""
    c = COST_PRIOR.get(cell[0])
    return (C_REF, False) if c is None else (c, True)


def gate(cand, kind, providers=None, forbid=DEFAULT_FORBID, stop=()):
    """-> reason the candidate is dropped, or None. providers: allowed harnesses (None = all); forbid: [{model?, harness?, kind?}]; stop: budgets in Stop."""
    if providers is not None and cand["harness"] not in providers:
        return f"harness {cand['harness']} not offered"
    if cand["budget"] in stop:
        return f"@{cand['budget']} Stop"
    for f in forbid:
        if all({"kind": kind, "harness": cand["harness"], "model": model_key(cand["model"])}[k] == (model_key(v) if k == "model" else v) for k, v in f.items()):
            return "forbidden " + " ".join(f"{k}={v}" for k, v in sorted(f.items()))
    return None


def choose(mean_scores, S, chain_keys, incumbent, own_n, tie_prob=TIE_PROB):
    """Incumbent hysteresis + fewest-n exploration. mean_scores, S (chains x draws), keys in rank order (index 0 = top). Tie set = top + every chain j with P(S_top > S_j) < tie_prob.
    -> (index, tie): the incumbent when in the tie set, else the fewest own outcomes (rank order breaks equal n)."""
    top = int(np.argmax(mean_scores))
    tied = [j for j in range(len(mean_scores)) if j == top or float(np.mean(S[top] > S[j])) < tie_prob]
    if len(tied) == 1:
        return top, False
    if incumbent is not None and incumbent in [chain_keys[j] for j in tied]:
        return chain_keys.index(incumbent), True
    return min(tied, key=lambda j: (own_n[j], -mean_scores[j])), True


def rank(kind, cands, obs, bench, prices=None, files=None, root_cause=None, sigma_u=SIGMA_TASK, providers=None, forbid=DEFAULT_FORBID, stop=(),
         incumbent=None, pm_price=1.0, tie_prob=TIE_PROB, draws=DRAWS):
    """-> {chains: [..] best first (available only), pick: index, tie, best: {chain, gate}, gated: {cand: reason}}.
    prices: {budget: scarcity price} (later: quota_status 'price'); missing = 1 (on pace). best = the top chain with every gated budget at price 1."""
    prices = prices or {}
    x = features(files, root_cause)
    gated = {rl.cand_str(c): gate(c, kind, providers, forbid, stop) for c in cands}
    m = fit(obs, [(cell_of(c), kind) for c in cands], bench, sigma_u)
    D = m.draws(draws)
    eta = {}
    for c in cands:
        r, z = m.row(cell_of(c), kind, x)
        eta[rl.cand_str(c)] = z + D @ r
    own = {}
    for o in obs:
        if o["kind"] == kind:
            own[o["cell"]] = own.get(o["cell"], 0) + 1
    lam_pm = pm_price / C_REF

    def score_all(pool, unconstrained):
        out = []
        for s in pool:
            for t in [None] + [t for t in pool if cell_of(t) != cell_of(s)]:
                ks, kt = rl.cand_str(s), None if t is None else rl.cand_str(t)
                p_s, p_f = chain_p(eta[ks], None if t is None else eta[kt], sigma_u)
                lam = lambda c: (1.0 if unconstrained and gated[rl.cand_str(c)] else prices.get(c["budget"], 1.0)) / C_REF  # noqa: E731
                cs, _ = cost_of(cell_of(s))
                ct = None if t is None else cost_of(cell_of(t))[0]
                sc = chain_score(p_s, p_f, cs, lam(s), ct, None if t is None else lam(t), lam_pm)
                chain = [s] if t is None else [s, t]
                out.append({"chain": chain, "key": tuple(rl.cand_str(c) for c in chain), "S": sc, "P": p_f, "P_s": p_s,
                            "cost": cs + (0 if t is None else float(np.mean(1 - p_s)) * ct), "priced": all(cost_of(cell_of(c))[1] for c in chain),
                            "own_n": sum(own.get(cell_of(c), 0) for c in chain),
                            "n0": [m.pri[(cell_of(c), kind)][1] for c in chain], "src": [m.pri[(cell_of(c), kind)][2] for c in chain]})
        out.sort(key=lambda e: -float(np.mean(e["S"])))
        return out

    full = score_all(cands, True)
    best = full[0] if full else None
    best_gate = None if best is None else next((gated[k] for k in best["key"] if gated[k]), None)
    avail = score_all([c for c in cands if not gated[rl.cand_str(c)]], False)
    res = {"chains": avail, "pick": None, "tie": False, "gated": {k: v for k, v in gated.items() if v},
           "best": None if best is None else {"chain": best["chain"], "gate": best_gate}, "model": m}
    if avail:
        means = np.array([float(np.mean(e["S"])) for e in avail])
        S = np.array([e["S"] for e in avail])
        res["pick"], res["tie"] = choose(means, S, [e["key"] for e in avail], incumbent, [e["own_n"] for e in avail], tie_prob)
    return res
