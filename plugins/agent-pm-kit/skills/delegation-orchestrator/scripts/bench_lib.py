"""Routing benchmark priors: shipped data/benchmarks.json (declarations, kind_proxy, anchor; no rows) plus the local download <state>/routing/benchmarks.local.json (fetch dates, rows, cost prior; bench_fetch.py).
Shape (routing-plan.md §3.5): sources[] one per board (licence, attribution, fetched, source_date, unit, ci_level, scaffold, scale); rows[] {model, effort, harness, source, source_name, score, ci [lo, hi] | null, licence}; kind_proxy {kind: quality, sources [{id, weight}], fallback [{id, weight}]};
unscored {model: reason}; anchor {high, low, logit_gap, basis}; cost (download only) {licence, attribution, fetched, source_date, basis, anchor {model, pct5h}, table [{model, effort, cost_p50_usd, pct5h}]}. Weights sum to 1 per non-empty list; quality none = no sources (priors from own data only).
Download only, never merged: optional [family] (the opt-in record), task_cost [{model, effort, harness, source, usd, per}] (a source's own $ per task / trial; no consumer yet: route_model's cost prior takes Arena's p50 ratio only).
One logit scale for every source (logit_table): zero = midpoint of the two anchor models, unit = anchor.logit_gap between them; a model's score in a source = mean of its rows there.
  scale percent: logit(score / 100), zero = anchor midpoint when the source scores both anchors, else the mean over its cells (no unit change: already a logit).
  scale linear:  logit_gap x (score - midpoint) / (high - low); needs both anchors, high > low (Arena IPS, ECI: no probability scale of their own).
  scale map:     least squares of the onto source's logits on this source's scores over their common models (>= MAP_MIN), applied to every row (a board without one anchor).
  Sources on one scale -> a kind's fallback values are comparable with its board values; route_model uses the fallback only for a model no board source scores.
Shipped: no rows, fetched and source_date null, CC-BY-4.0 declarations only, no Artificial Analysis / Vals / Terminal-Bench source (D3). The mapping (kind_proxy, unscored, anchor) is in the shipped file only.
Download: the shipped sources' declarations (drift-refused), their fetch dates, rows and cost; plus, per opted-in OPTIONAL family, that family's sources (declared here, drift-refused), rows and task_cost. Never AA or Vals (D3).
OPTIONAL family (opt-in, local only, e.g. BenchLM CC BY-NC): declarations + a kind_proxy overlay held in this module, never in the shipped file; the overlay fills only kinds the shipped file leaves at quality none and applies only when the download lists the family.
Written by bench_fetch.py only.
Library: no CLI. Download: bench_fetch.py refresh. Maintainer check: tools/bench_refresh.py check.
"""
import datetime, json, math, os, re
import _paths
from route_log import KINDS  # noqa: F401  the one kind list (route_log); kind_proxy is checked against it

SHIPPED = os.path.join(_paths.PLUGIN_ROOT, "skills", "delegation-orchestrator", "data", "benchmarks.json")
EFFORTS = ("low", "medium", "high", "xhigh", "max", "default")  # default = the source's API-default settings (no effort)
HARNESSES = ("any", "claude-code", "codex", "antigravity")  # any = the source fixes no harness
QUALITY = ("good", "fair", "poor", "none")
CI_LEVELS = ("95", "unstated")  # unstated: the source does not say which level its bounds are
SHIPPABLE = ("CC-BY-4.0",)  # routing-r0.md §1: the only licences the shipped file may carry
STALE_DAYS = 60  # routing-plan §3.5: a source fetched more than this many days ago is stale (stale(): rank and bench_refresh warn per source)
FORBIDDEN = re.compile(r"artificial|vals\.ai|\bvals\b", re.I)  # D3: Artificial Analysis and Vals never, shipped or downloaded
SHIPPED_FORBIDDEN = re.compile(r"terminal-?bench|tbench", re.I)  # D3 + req:200 (2026-12-09): Terminal-Bench only in the download (opt-in family), never shipped
P_CLIP = 0.01  # a percent score of 0 or 100 -> finite logit
MAP_MIN = 3  # common models a map scale needs: two always fit exactly
SCALES = ("percent", "linear", "map")
TOP = ("v", "sources", "kind_proxy", "unscored", "rows", "anchor", "cost")  # cost: download only
LOCAL = ("v", "sources", "rows", "cost", "optional", "task_cost")  # the download's keys: the mapping is shipped (or OPTIONAL) only
SOURCE = ("id", "url", "subset", "licence", "attribution", "fetched", "source_date", "unit", "ci_level", "scaffold", "scale")
DATES = ("fetched", "source_date")  # the download's facts; every other source field is a shipped declaration
ANCHOR = ("high", "low", "logit_gap", "basis")
ROW = ("model", "effort", "harness", "source", "source_name", "score", "ci", "licence")
PROXY = ("quality", "sources", "fallback")
COST = ("licence", "attribution", "fetched", "source_date", "basis", "anchor", "table")
COST_ROW = ("model", "effort", "cost_p50_usd", "pct5h")
TASK_COST = ("model", "effort", "harness", "source", "usd", "per")
TASK_COST_PER = ("task", "trial")  # the unit the source states: FrontierCode $ per task (mean per rollout), Terminal-Bench $ per trial
BENCHLM_LICENCE = "CC-BY-NC-4.0"
BENCHLM_ATTRIBUTION = "Data from BenchLM.ai (https://benchlm.ai); CC BY-NC 4.0, non-commercial use only, commercial use needs a BenchLM license"
# Opt-in local-only source families (req:200, 2026-12-09). BenchLM carries third-party boards; bench_fetch imports the keys of BENCHLM_KEYS only (never AA, Vals or composites).
# Rows per effort from each model page's effort tables (harness from the table heading), else the models.json value (effort default, harness any).
OPTIONAL = {
    "benchlm": {
        "sources": [
            {"id": "benchlm-frontiercode-2", "url": "https://benchlm.ai/data/models.json", "subset": "frontierCode2 (models.json) + model pages, Scores by reasoning effort",
             "licence": BENCHLM_LICENCE, "attribution": BENCHLM_ATTRIBUTION + "; FrontierCode 2.0 run by Cognition", "fetched": None, "source_date": None,
             "unit": "percent of tasks solved, higher is better", "ci_level": "unstated",
             "scaffold": "vendor CLI per effort row (Claude Code / Codex / Antigravity CLI); models.json value: unstated", "scale": {"type": "percent"}},
            {"id": "benchlm-terminal-bench-4-1", "url": "https://benchlm.ai/data/models.json", "subset": "terminalBench41 (models.json) + model pages, Scores by reasoning effort",
             "licence": BENCHLM_LICENCE, "attribution": BENCHLM_ATTRIBUTION + "; Terminal-Bench 4.1 run by tbench.ai", "fetched": None, "source_date": None,
             "unit": "percent of tasks passed, higher is better", "ci_level": "unstated",
             "scaffold": "Terminal-Bench harness; agent per effort row (e.g. Codex); models.json value: unstated", "scale": {"type": "percent"}},
        ],
        "kind_proxy": {  # fills shipped quality-none kinds only (local_problems checks); fallback ECI as the shipped proxies have
            "bounded": {"quality": "poor", "sources": [{"id": "benchlm-frontiercode-2", "weight": 1}], "fallback": [{"id": "epoch-eci", "weight": 1}]},
            "unknown": {"quality": "poor", "sources": [{"id": "benchlm-terminal-bench-4-1", "weight": 1}], "fallback": [{"id": "epoch-eci", "weight": 1}]},
            "test": {"quality": "poor", "sources": [{"id": "benchlm-terminal-bench-4-1", "weight": 1}], "fallback": [{"id": "epoch-eci", "weight": 1}]},
        },
    },
}


def local_path(state=None):
    """-> <state>/routing/benchmarks.local.json; state default: the state root (~/.agent-pm-kit)."""
    return os.path.join(state or _paths.state_root(), "routing", "benchmarks.local.json")


def read_doc(path):
    """-> parsed JSON object; raises OSError / ValueError (the caller reports them)."""
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    if not isinstance(doc, dict):
        raise ValueError("not a JSON object")
    return doc


def _date(v):
    try:
        datetime.date.fromisoformat(v)
        return True
    except (TypeError, ValueError):
        return False


def num(v):
    """-> True for a finite int / float (not bool): the one number test of the file and of bench_fetch."""
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _ref(v, ids):
    return isinstance(v, str) and v in ids


def _keys(obj, allowed, where):
    return [f"{where}: unknown key {k!r}" for k in sorted(set(obj) - set(allowed))] + [f"{where}: missing {k!r}" for k in allowed if k not in obj]


def _decl(s):
    """-> a source's declaration: every field but the download dates."""
    return {k: v for k, v in s.items() if k not in DATES}


def problems(doc, shipped):
    """-> error strings for one file (schema, licence, D3 exclusion, weights, refs); [] = valid. shipped=True: no rows, null dates, every kind, no cost."""
    if not isinstance(doc, dict):
        return ["not a JSON object"]
    errs = [f"unknown top-level key {k!r}" for k in sorted(set(doc) - set(TOP))]
    if doc.get("v") != 1:
        errs.append("v must be 1")
    srcs, rows, kp, un = doc.get("sources"), doc.get("rows"), doc.get("kind_proxy"), doc.get("unscored")
    if not (isinstance(srcs, list) and isinstance(rows, list) and isinstance(kp, dict) and isinstance(un, dict)):
        return errs + ["sources and rows must be lists; kind_proxy and unscored objects"]
    an = doc.get("anchor")
    if an is not None or shipped:
        if not isinstance(an, dict):
            errs.append("anchor: missing or not an object")
            an = None
        else:
            errs += _keys(an, ANCHOR, "anchor")
            if not (isinstance(an.get("high"), str) and isinstance(an.get("low"), str) and an.get("high") and an.get("high") != an.get("low")):
                errs.append("anchor: high and low must be two model ids")
            if not (num(an.get("logit_gap")) and an["logit_gap"] > 0):
                errs.append("anchor: logit_gap must be a number > 0")
            if not (isinstance(an.get("basis"), str) and an.get("basis")):
                errs.append("anchor: basis empty")
    ids = {}  # source id -> source object
    for i, s in enumerate(srcs):
        w = f"sources[{i}]"
        if not isinstance(s, dict):
            errs.append(f"{w}: not an object")
            continue
        errs += _keys(s, SOURCE, w)
        sid = s.get("id")
        if not (isinstance(sid, str) and re.fullmatch(r"[a-z0-9][a-z0-9-]*", sid)):
            errs.append(f"{w}: bad id {sid!r}")
        elif sid in ids:
            errs.append(f"{w}: duplicate id {sid}")
        else:
            ids[sid] = s
        for k in ("url", "subset", "licence", "attribution", "unit", "scaffold"):
            if not (isinstance(s.get(k), str) and s.get(k)):
                errs.append(f"{w}: {k} empty")
        for k in DATES:
            if shipped and s.get(k) is not None:
                errs.append(f"{w}: {k} must be null in the shipped file (the download sets it)")
            elif not shipped and not _date(s.get(k)):
                errs.append(f"{w}: {k} not YYYY-MM-DD: {s.get(k)!r}")
        sc = s.get("scale")
        if not (isinstance(sc, dict) and sc.get("type") in SCALES and set(sc) == ({"type", "onto"} if sc.get("type") == "map" else {"type"})):
            errs.append(f"{w}: scale {sc!r} not {{type: percent | linear}} or {{type: map, onto: source id}}")
        if s.get("ci_level") not in CI_LEVELS:
            errs.append(f"{w}: ci_level {s.get('ci_level')!r} not in {CI_LEVELS}")
        if shipped and s.get("licence") not in SHIPPABLE:
            errs.append(f"{w}: licence {s.get('licence')!r} not shippable")
        text = " ".join(str(s.get(k, "")) for k in ("id", "url", "subset", "attribution"))
        if FORBIDDEN.search(text) or (shipped and SHIPPED_FORBIDDEN.search(text)):
            errs.append(f"{w}: forbidden source (AA / Vals never; Terminal-Bench never shipped)")
    if shipped and rows:
        errs.append("rows: none shipped (setup step 7 downloads them to <state>/routing/benchmarks.local.json)")
    seen = set()
    for i, r in enumerate(rows):
        w = f"rows[{i}]"
        if not isinstance(r, dict):
            errs.append(f"{w}: not an object")
            continue
        errs += _keys(r, ROW, w)
        sid = r.get("source")
        if not _ref(sid, ids):
            errs.append(f"{w}: source {sid!r} not in sources")
        if not (isinstance(r.get("model"), str) and r.get("model")):
            errs.append(f"{w}: model empty")
        if r.get("effort") not in EFFORTS:
            errs.append(f"{w}: effort {r.get('effort')!r} not in {EFFORTS}")
        if r.get("harness") not in HARNESSES:
            errs.append(f"{w}: harness {r.get('harness')!r} not in {HARNESSES}")
        if not (isinstance(r.get("source_name"), str) and r.get("source_name")):
            errs.append(f"{w}: source_name empty")
        if not num(r.get("score")):
            errs.append(f"{w}: score not a finite number")
        ci = r.get("ci")
        if ci is not None and not (isinstance(ci, list) and len(ci) == 2 and all(num(x) for x in ci) and ci[0] <= ci[1]):
            errs.append(f"{w}: ci must be null or [lo, hi] with lo <= hi")
        lic = r.get("licence")
        if not (isinstance(lic, str) and lic):
            errs.append(f"{w}: licence missing")
        elif _ref(sid, ids) and lic != ids[sid].get("licence"):
            errs.append(f"{w}: licence {lic!r} differs from source {sid}")
        if shipped and lic not in SHIPPABLE:
            errs.append(f"{w}: licence {lic!r} not shippable")
        key = (r.get("model"), r.get("effort"), r.get("harness"), sid)
        if key in seen:
            errs.append(f"{w}: duplicate {key}")
        seen.add(key)
    for k in kp:
        if k not in KINDS:
            errs.append(f"kind_proxy: unknown kind {k!r}")
    if shipped:
        errs += [f"kind_proxy: missing kind {k!r}" for k in KINDS if k not in kp]
    for k, p in kp.items():
        w = f"kind_proxy.{k}"
        if not isinstance(p, dict):
            errs.append(f"{w}: not an object")
            continue
        errs += _keys(p, PROXY, w)
        if p.get("quality") not in QUALITY:
            errs.append(f"{w}: quality {p.get('quality')!r} not in {QUALITY}")
        for part in ("sources", "fallback"):
            lst = p.get(part)
            if not isinstance(lst, list):
                errs.append(f"{w}: {part} not a list")
                continue
            for x in lst:
                if not (isinstance(x, dict) and _ref(x.get("id"), ids) and num(x.get("weight")) and x["weight"] > 0):
                    errs.append(f"{w}: {part} entry {x!r} needs a known source id and weight > 0")
            if lst and all(isinstance(x, dict) and num(x.get("weight")) for x in lst) and abs(sum(x["weight"] for x in lst) - 1) > 1e-9:
                errs.append(f"{w}: {part} weights sum to {sum(x['weight'] for x in lst):.6g}, not 1")
        if p.get("quality") == "none" and (p.get("sources") or p.get("fallback")):
            errs.append(f"{w}: quality none takes no sources or fallback")
        if p.get("quality") not in (None, "none") and not p.get("sources"):
            errs.append(f"{w}: quality {p.get('quality')} needs sources")
    if not errs and an is not None:  # scales need a valid file: computed per source, errors name the source
        for sid in ids:
            try:
                logit_table(doc, sid)
            except ValueError as e:
                errs.append(f"sources {sid}: {e}")
    for m, reason in un.items():
        if not (isinstance(reason, str) and reason):
            errs.append(f"unscored.{m}: reason empty")
        if any(isinstance(r, dict) and r.get("model") == m for r in rows):
            errs.append(f"unscored.{m}: model also has rows")
    if "cost" in doc:
        errs += ["cost: not shipped (the download writes it)"] if shipped else _cost_problems(doc["cost"])
    return errs


def _cost_problems(c):
    """-> errors of the download's cost block: Arena agent cost_per_task_p50 per (model, effort); pct5h = cost / Opus cost at that effort x anchor pct5h (bench_fetch.cost_table)."""
    if not isinstance(c, dict):
        return ["cost: not an object"]
    errs = _keys(c, COST, "cost")
    for k in ("licence", "attribution", "basis"):
        if not (isinstance(c.get(k), str) and c.get(k)):
            errs.append(f"cost: {k} empty")
    for k in ("fetched", "source_date"):
        if not _date(c.get(k)):
            errs.append(f"cost: {k} not YYYY-MM-DD: {c.get(k)!r}")
    an = c.get("anchor")
    if not (isinstance(an, dict) and set(an) == {"model", "pct5h"} and isinstance(an.get("model"), str) and num(an.get("pct5h")) and an["pct5h"] > 0):
        errs.append("cost: anchor needs model and pct5h > 0")
    if not isinstance(c.get("table"), list):
        return errs + ["cost: table not a list"]
    seen = set()
    for i, r in enumerate(c["table"]):
        w = f"cost.table[{i}]"
        if not isinstance(r, dict):
            errs.append(f"{w}: not an object")
            continue
        errs += _keys(r, COST_ROW, w)
        if not (isinstance(r.get("model"), str) and r.get("model")):
            errs.append(f"{w}: model empty")
        if r.get("effort") not in EFFORTS:
            errs.append(f"{w}: effort {r.get('effort')!r} not in {EFFORTS}")
        for k in ("cost_p50_usd", "pct5h"):
            if not (num(r.get(k)) and r[k] > 0):
                errs.append(f"{w}: {k} must be a number > 0")
        key = (r.get("model"), r.get("effort"))
        if key in seen:
            errs.append(f"{w}: duplicate {key}")
        seen.add(key)
    return errs


def _task_cost_problems(tc, ids):
    """-> errors of the download's task_cost list; ids = the download's source ids."""
    if not isinstance(tc, list):
        return ["task_cost: not a list"]
    errs, seen = [], set()
    for i, r in enumerate(tc):
        w = f"task_cost[{i}]"
        if not isinstance(r, dict):
            errs.append(f"{w}: not an object")
            continue
        errs += _keys(r, TASK_COST, w)
        if not (isinstance(r.get("model"), str) and r.get("model")):
            errs.append(f"{w}: model empty")
        if r.get("effort") not in EFFORTS:
            errs.append(f"{w}: effort {r.get('effort')!r} not in {EFFORTS}")
        if r.get("harness") not in HARNESSES:
            errs.append(f"{w}: harness {r.get('harness')!r} not in {HARNESSES}")
        if r.get("source") not in ids:
            errs.append(f"{w}: source {r.get('source')!r} not in the download's sources")
        if not (num(r.get("usd")) and r["usd"] > 0):
            errs.append(f"{w}: usd must be a number > 0")
        if r.get("per") not in TASK_COST_PER:
            errs.append(f"{w}: per {r.get('per')!r} not in {TASK_COST_PER}")
        key = (r.get("model"), r.get("effort"), r.get("harness"), r.get("source"))
        if key in seen:
            errs.append(f"{w}: duplicate {key}")
        seen.add(key)
    return errs


def local_problems(local, base):
    """-> errors of the download against the shipped file: keys of LOCAL only; every source a shipped one or one of an opted-in OPTIONAL family, declaration unchanged (drift refused);
    an OPTIONAL kind_proxy overlay fills only kinds the shipped file leaves at quality none; merged view valid (a partial download fails: its missing source keeps null dates)."""
    errs = [f"unknown top-level key {k!r}" for k in sorted(set(local) - set(LOCAL))] + [f"missing {k!r}" for k in ("v", "sources", "rows") if k not in local]
    if local.get("v") != 1:
        errs.append("v must be 1")
    srcs, rows, opt = local.get("sources"), local.get("rows"), local.get("optional", [])
    if not (isinstance(srcs, list) and isinstance(rows, list)):
        return errs + ["sources and rows must be lists"]
    if not (isinstance(opt, list) and all(isinstance(f, str) and f in OPTIONAL for f in opt) and len(set(opt)) == len(opt)):
        return errs + [f"optional: must be a list of distinct families from {sorted(OPTIONAL)}"]
    decl = {s["id"]: _decl(s) for s in base["sources"]}
    for f in opt:
        decl.update({s["id"]: _decl(s) for s in OPTIONAL[f]["sources"]})
        for k in OPTIONAL[f]["kind_proxy"]:
            if base["kind_proxy"].get(k, {}).get("quality") != "none":
                errs.append(f"optional {f}: kind_proxy.{k} would override a shipped proxy (overlays fill quality-none kinds only)")
    for i, s in enumerate(srcs):
        if not (isinstance(s, dict) and s.get("id") in decl):
            errs.append(f"sources[{i}]: not declared in data/benchmarks.json or an opted-in optional family")
        elif _decl(s) != decl[s["id"]]:
            errs.append(f"sources[{i}] {s['id']}: declaration differs from its declaration (refresh)")
    if "task_cost" in local:
        errs += _task_cost_problems(local["task_cost"], {s.get("id") for s in srcs if isinstance(s, dict)})
    if errs:
        return errs
    return problems(merge(base, local), shipped=False)


def merge(base, local):
    """-> base with the download layered on: its opted-in OPTIONAL families (declarations + kind_proxy overlay), its source dates (by id), its rows and its cost;
    unscored and anchor stay the shipped file's; optional and task_cost are not carried. Inputs unchanged; local checked by local_problems first."""
    out = {"v": 1, "sources": [dict(s) for s in base["sources"]], "kind_proxy": dict(base["kind_proxy"]), "unscored": dict(base["unscored"]),
           "rows": list(base["rows"]) + list(local["rows"]), "anchor": dict(base["anchor"])}
    for f in local.get("optional", []):
        out["sources"] += [dict(s) for s in OPTIONAL[f]["sources"]]
        out["kind_proxy"].update(OPTIONAL[f]["kind_proxy"])
    pos = {s["id"]: i for i, s in enumerate(out["sources"])}
    for s in local["sources"]:
        out["sources"][pos[s["id"]]] = dict(s)
    if "cost" in local:
        out["cost"] = dict(local["cost"])
    return out


def load(state=None, path=SHIPPED):
    """-> (doc, local path or None): the shipped file alone, or merged with the download. Raises ValueError listing every problem."""
    base = read_doc(path)
    errs = problems(base, shipped=True)
    if errs:
        raise ValueError("; ".join(errs))
    lp = local_path(state)
    if not os.path.exists(lp):
        return base, None
    local = read_doc(lp)
    errs = [f"local: {e}" for e in local_problems(local, base)]
    if errs:
        raise ValueError("; ".join(errs))
    return merge(base, local), lp


def _model_means(doc, sid):
    """-> {model: mean score of its rows in source sid}."""
    by = {}
    for r in doc["rows"]:
        if r["source"] == sid:
            by.setdefault(r["model"], []).append(float(r["score"]))
    return {m: sum(v) / len(v) for m, v in by.items()}


def _pct_logit(score):
    p = min(max(score / 100.0, P_CLIP), 1 - P_CLIP)
    return math.log(p / (1 - p))


def logit_table(doc, sid):
    """-> {(model, effort, harness): logit} of source sid on the common scale (module docstring). ValueError when the source's scale cannot be computed."""
    src = next(s for s in doc["sources"] if s["id"] == sid)
    an, sc = doc["anchor"], src["scale"]
    rows = [r for r in doc["rows"] if r["source"] == sid]
    if not rows:
        return {}
    cell = lambda r: (r["model"], r["effort"], r["harness"])  # noqa: E731
    means = _model_means(doc, sid)
    both = an["high"] in means and an["low"] in means
    if sc["type"] == "percent":
        raw = {cell(r): _pct_logit(float(r["score"])) for r in rows}
        mm = {}
        for (m, _e, _h), v in raw.items():
            mm.setdefault(m, []).append(v)
        zero = (sum(mm[an["high"]]) / len(mm[an["high"]]) + sum(mm[an["low"]]) / len(mm[an["low"]])) / 2 if both else sum(raw.values()) / len(raw)
        return {c: v - zero for c, v in raw.items()}
    if sc["type"] == "linear":
        if not both:
            raise ValueError(f"scale linear needs rows for both anchors {an['high']} and {an['low']}")
        hi, lo = means[an["high"]], means[an["low"]]
        if hi <= lo:
            raise ValueError(f"scale linear: anchor {an['high']} scores {hi} <= {an['low']} {lo}")
        k, mid = an["logit_gap"] / (hi - lo), (hi + lo) / 2
        return {cell(r): k * (float(r["score"]) - mid) for r in rows}
    onto = next((s for s in doc["sources"] if s["id"] == sc["onto"]), None)
    if onto is None or onto["id"] == sid or onto["scale"].get("type") == "map":
        raise ValueError(f"scale map onto {sc['onto']!r}: needs another source with scale percent or linear")
    ot = logit_table(doc, onto["id"])
    om = {}
    for (m, _e, _h), v in ot.items():
        om.setdefault(m, []).append(v)
    common = sorted(set(means) & set(om))
    if len(common) < MAP_MIN:
        raise ValueError(f"scale map onto {onto['id']}: {len(common)} common models, needs >= {MAP_MIN}")
    xs, ys = [means[m] for m in common], [sum(om[m]) / len(om[m]) for m in common]
    mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx == 0:
        raise ValueError(f"scale map onto {onto['id']}: common models all score the same")
    b = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    return {cell(r): my + b * (float(r["score"]) - mx) for r in rows}


def coverage(doc, models, families):
    """-> errors: every priced model id needs a row or an unscored entry; every PRICE family needs a model id carrying it as a hyphen/dot token. Checked only with a download (no rows, nothing to cover)."""
    have = {r["model"] for r in doc["rows"]} | set(doc["unscored"])
    errs = [f"no row or unscored entry for priced model {m}" for m in sorted(models - have)]
    tokens = {t for m in have for t in re.split(r"[-.]", m)}
    errs += [f"no model for price family {f!r}" for f in sorted(families - tokens)]
    return errs


def stale(doc, today):
    """-> warnings for sources fetched more than STALE_DAYS before today; shipped declarations (no download) carry no date, so not checked."""
    out = []
    for s in doc["sources"]:
        if not s["fetched"]:
            continue
        age = (today - datetime.date.fromisoformat(s["fetched"])).days
        if age > STALE_DAYS:
            out.append(f"source {s['id']}: fetched {s['fetched']}, {age} d ago (> {STALE_DAYS} d): refresh")
    return out
