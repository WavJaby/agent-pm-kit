"""Routing benchmark priors: shipped data/benchmarks.json, optionally layered with the local override <state>/routing/benchmarks.local.json.

Shape (routing-plan.md §3.5): sources[] one per board (licence, attribution, fetched, source_date, unit, ci_level, scaffold, scale);
rows[] {model, effort, harness, source, source_name, score, ci [lo, hi] | null, licence}; kind_proxy {kind: quality, sources [{id, weight}], fallback [{id, weight}]};
unscored {model: reason}; anchor {high, low, logit_gap, basis}. Weights sum to 1 per non-empty list; quality none = no sources (priors from own data only).
One logit scale for every source (logit_table): zero = midpoint of the two anchor models, unit = anchor.logit_gap between them; a model's score in a source = mean of its rows there.
  scale percent: logit(score / 100), zero = anchor midpoint when the source scores both anchors, else the mean over its cells (no unit change: already a logit).
  scale linear:  logit_gap x (score - midpoint) / (high - low); needs both anchors, high > low (Arena IPS, ECI: no probability scale of their own).
  scale map:     least squares of the onto source's logits on this source's scores over their common models (>= MAP_MIN), applied to every row (a board without one anchor).
  Sources on one scale -> a kind's fallback values are comparable with its board values; route_model uses the fallback only for a model no board source scores.
Shipped: CC-BY-4.0 rows only, no Artificial Analysis / Vals / Terminal-Bench source (D3). Local: any licence string; Terminal-Bench rows live there, never committed.
Library: no CLI. The maintainer check is tools/bench_refresh.py.
"""
import datetime, json, math, os, re
import _paths

SHIPPED = os.path.join(_paths.PLUGIN_ROOT, "skills", "delegation-orchestrator", "data", "benchmarks.json")
KINDS = ("mechanical", "bounded", "unknown", "design", "research", "review", "test", "plan")  # routing-plan §3.5 kind list
EFFORTS = ("low", "medium", "high", "xhigh", "max", "default")  # default = the source's API-default settings (no effort)
HARNESSES = ("any", "claude-code", "codex", "antigravity")  # any = the source fixes no harness
QUALITY = ("good", "fair", "poor", "none")
CI_LEVELS = ("95", "unstated")  # unstated: the source does not say which level its bounds are
SHIPPABLE = ("CC-BY-4.0",)  # routing-r0.md §1: the only licences the shipped file may carry
STALE_DAYS = 60  # routing-plan §3.5: route.py warns when the newest fetched date is older than this
FORBIDDEN = re.compile(r"artificial|vals\.ai|\bvals\b|terminal-?bench|tbench", re.I)  # D3: never in the shipped file
P_CLIP = 0.01  # a percent score of 0 or 100 -> finite logit
MAP_MIN = 3  # common models a map scale needs: two always fit exactly
SCALES = ("percent", "linear", "map")
TOP = ("v", "sources", "kind_proxy", "unscored", "rows", "anchor")
SOURCE = ("id", "url", "subset", "licence", "attribution", "fetched", "source_date", "unit", "ci_level", "scaffold", "scale")
ANCHOR = ("high", "low", "logit_gap", "basis")
ROW = ("model", "effort", "harness", "source", "source_name", "score", "ci", "licence")
PROXY = ("quality", "sources", "fallback")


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


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _ref(v, ids):
    return isinstance(v, str) and v in ids


def _keys(obj, allowed, where):
    return [f"{where}: unknown key {k!r}" for k in sorted(set(obj) - set(allowed))] + [f"{where}: missing {k!r}" for k in allowed if k not in obj]


def problems(doc, shipped):
    """-> error strings for one file (schema, licence, D3 exclusion, weights, refs); [] = valid. shipped=True also needs every kind."""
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
            if not (_num(an.get("logit_gap")) and an["logit_gap"] > 0):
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
        for k in ("fetched", "source_date"):
            if not _date(s.get(k)):
                errs.append(f"{w}: {k} not YYYY-MM-DD: {s.get(k)!r}")
        sc = s.get("scale")
        if not (isinstance(sc, dict) and sc.get("type") in SCALES and set(sc) == ({"type", "onto"} if sc.get("type") == "map" else {"type"})):
            errs.append(f"{w}: scale {sc!r} not {{type: percent | linear}} or {{type: map, onto: source id}}")
        if s.get("ci_level") not in CI_LEVELS:
            errs.append(f"{w}: ci_level {s.get('ci_level')!r} not in {CI_LEVELS}")
        if shipped:
            if s.get("licence") not in SHIPPABLE:
                errs.append(f"{w}: licence {s.get('licence')!r} not shippable")
            if FORBIDDEN.search(" ".join(str(s.get(k, "")) for k in ("id", "url", "subset", "attribution"))):
                errs.append(f"{w}: forbidden source (AA / Vals / Terminal-Bench are never shipped)")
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
        if not _num(r.get("score")):
            errs.append(f"{w}: score not a finite number")
        ci = r.get("ci")
        if ci is not None and not (isinstance(ci, list) and len(ci) == 2 and all(_num(x) for x in ci) and ci[0] <= ci[1]):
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
                if not (isinstance(x, dict) and _ref(x.get("id"), ids) and _num(x.get("weight")) and x["weight"] > 0):
                    errs.append(f"{w}: {part} entry {x!r} needs a known source id and weight > 0")
            if lst and all(isinstance(x, dict) and _num(x.get("weight")) for x in lst) and abs(sum(x["weight"] for x in lst) - 1) > 1e-9:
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
    return errs


def merge(base, local):
    """-> base with local layered on: sources by id (local wins), rows appended, kind_proxy and unscored per key (local wins), anchor whole (local wins). Inputs unchanged."""
    out = {"v": 1, "sources": [dict(s) for s in base["sources"]], "kind_proxy": dict(base["kind_proxy"]),
           "unscored": dict(base["unscored"]), "rows": list(base["rows"]), "anchor": dict(local.get("anchor") or base["anchor"])}
    pos = {s["id"]: i for i, s in enumerate(out["sources"])}
    for s in local["sources"]:
        if s["id"] in pos:
            out["sources"][pos[s["id"]]] = dict(s)
        else:
            out["sources"].append(dict(s))
    out["kind_proxy"].update(local["kind_proxy"])
    out["unscored"].update(local["unscored"])
    out["rows"] += local["rows"]
    return out


def load(state=None, path=SHIPPED):
    """-> (merged doc, local path or None). Raises ValueError listing every problem in either file."""
    base = read_doc(path)
    errs = problems(base, shipped=True)
    lp = local_path(state)
    local = read_doc(lp) if os.path.exists(lp) else None
    if local is not None:
        errs += [f"local: {e}" for e in problems(local, shipped=False)]
    if errs:
        raise ValueError("; ".join(errs))
    if local is None:
        return base, None
    merged = merge(base, local)
    errs = problems(merged, shipped=False)
    if errs:
        raise ValueError("; ".join(errs))
    return merged, lp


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


def newest_fetched(doc):
    """-> the newest source 'fetched' date, None without sources."""
    ds = [datetime.date.fromisoformat(s["fetched"]) for s in doc["sources"]]
    return max(ds) if ds else None


def coverage(doc, models, families):
    """-> errors: every priced model id needs a row or an unscored entry; every PRICE family needs a model id carrying it as a hyphen/dot token."""
    have = {r["model"] for r in doc["rows"]} | set(doc["unscored"])
    errs = [f"no row or unscored entry for priced model {m}" for m in sorted(models - have)]
    tokens = {t for m in have for t in re.split(r"[-.]", m)}
    errs += [f"no model for price family {f!r}" for f in sorted(families - tokens)]
    return errs


def stale(doc, today):
    """-> warnings for sources fetched more than STALE_DAYS before today."""
    out = []
    for s in doc["sources"]:
        age = (today - datetime.date.fromisoformat(s["fetched"])).days
        if age > STALE_DAYS:
            out.append(f"source {s['id']}: fetched {s['fetched']}, {age} d ago (> {STALE_DAYS} d): refresh")
    return out
