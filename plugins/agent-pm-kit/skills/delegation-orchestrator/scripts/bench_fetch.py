#!/usr/bin/env python
"""Download the routing benchmark values (Arena agent steering, search, agent cost; Epoch ECI) to the local file.

Setup step 7 runs `refresh` after a yes. Sources: the Arena configs agent_steerability, search and agent of the HF dataset lmarena-ai/leaderboard-dataset (latest split, rows API) and Epoch's eci_scores.csv. Both are CC BY 4.0; the attribution is in the shipped declarations and the cost block.
Only the models of ARENA_IDS are kept (the ids the price tables use): an unknown name or an effort outside ARENA_EFFORTS is skipped, the first row per model and effort wins. Epoch rows carry effort default.
Cost block: pct5h = Arena agent cost_per_task_p50 / that of COST_ANCHOR at the same effort x route_model COST_PRIOR["opus"] (read as AST: route_model imports numpy, this script runs under `uv run --no-project`).
The file is written only after bench_lib.local_problems accepts it (every shipped source present, declarations unchanged): else exit 1 and nothing is written. A refresh replaces the earlier download whole.

Reads: data/benchmarks.json (the shipped declarations), scripts/route_model.py (COST_PRIOR, AST)
Writes: <state>/routing/benchmarks.local.json (atomic replace)
Network: GET datasets-server.huggingface.co (rows API, no credentials), GET epoch.ai (eci_scores.csv)
Default: mutating
"""
import argparse, ast, csv, datetime, io, json, os, re, sys, tempfile, urllib.parse, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bench_lib as bl  # noqa: E402

HF_ROWS = "https://datasets-server.huggingface.co/rows"
HF_DATASET = "lmarena-ai/leaderboard-dataset"
HF_SPLIT = "latest"
HF_PAGE = 100  # the rows API's maximum length per request
HF_MODEL, HF_CATEGORY, HF_DATE = "model_name", "category", "leaderboard_publish_date"  # columns checked against the live API 2026-12-09
HF_OVERALL = "overall"  # the only category value seen; another category would repeat the models, so it is skipped
HF_SOURCES = {"agent_steerability": ("arena-agent-steering", ("score", "score_ci_lower", "score_ci_upper")),
              "search": ("arena-search", ("rating", "rating_lower", "rating_upper"))}  # config -> (shipped source id, score / lower / upper columns)
HF_COST_CONFIG, HF_COST = "agent", "cost_per_task_p50"
EPOCH_CSV = "https://epoch.ai/data/eci_scores.csv"
EPOCH_ID = "epoch-eci"
EPOCH_COLS = ("Display name", "eci", "eci_ci_low", "eci_ci_high")
TIMEOUT = 30
USER_AGENT = "agent-pm-kit-bench-fetch"
LICENCE = "CC-BY-4.0"
COST_ANCHOR = "claude-opus-5-5"
COST_FAMILY = "opus"  # COST_PRIOR key of COST_ANCHOR
ROUTE_MODEL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "route_model.py")
COST_ATTRIBUTION = "Arena (formerly LMArena), lmarena-ai/leaderboard-dataset, subset agent (cost_per_task_p50); CC BY 4.0"
COST_BASIS = f"pct5h = cost_per_task_p50 / that of {COST_ANCHOR} at the same effort x anchor pct5h (route_model COST_PRIOR {COST_FAMILY})"
ARENA_EFFORTS = ("low", "medium", "high", "xhigh", "max")
NAME = re.compile(r"(.+?) \(([A-Za-z]+)\)")  # "Claude Opus 5.5 (High)" -> model name, effort
ARENA_IDS = {  # display name -> model id (the part A rows; Arena and Epoch spell the names alike)
    "Claude Fable 5.2": "claude-fable-5-2", "Claude Opus 5.5": "claude-opus-5-5", "Claude Sonnet 5.5": "claude-sonnet-5-5", "Claude Haiku 5.5": "claude-haiku-5-5",
    "Gemini 4 Neon": "gemini-4-neon", "Gemini 4 Carbon": "gemini-4-carbon", "Gemini 4 Hydrogen": "gemini-4-hydrogen", "Gemini 3.8 Flash": "gemini-3.8-flash",
    "GPT-6 Astra": "gpt-6-astra", "GPT-6 Luna": "gpt-6-luna", "GPT-6 Sol": "gpt-6-sol", "GPT-6.1 Sol": "gpt-6.1-sol", "GPT-6.1 Terra": "gpt-6.1-terra",
    "GPT-6.2 Astra": "gpt-6.2-astra", "GPT-6.2 Sol": "gpt-6.2-sol"}


def http_get(url):
    """-> response bytes; the only network call (tests inject another fetch)."""
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": USER_AGENT}), timeout=TIMEOUT) as r:
        return r.read()


def arena_id(name):
    """-> (model id, effort) of an Arena name like 'Claude Opus 5.5 (High)'; None for an unknown model or an effort outside ARENA_EFFORTS."""
    m = NAME.fullmatch(name.strip()) if isinstance(name, str) else None
    mid = ARENA_IDS.get(m[1]) if m else None
    return (mid, m[2].lower()) if mid and m[2].lower() in ARENA_EFFORTS else None


def _col(row, name, where):
    if name not in row:
        raise ValueError(f"{where}: column {name!r} missing")
    return row[name]


def _float(s):
    try:
        v = float(s)
    except (TypeError, ValueError):
        return None
    return v if bl.num(v) else None


def _ci(lo, hi):
    return [lo, hi] if bl.num(lo) and bl.num(hi) and lo <= hi else None


def hf_rows(config, fetch):
    """-> every row dict of one config of the latest split, HF_PAGE per request; ValueError on a malformed reply or a row count that differs from num_rows_total."""
    out, total = [], None
    while total is None or len(out) < total:
        q = urllib.parse.urlencode({"dataset": HF_DATASET, "config": config, "split": HF_SPLIT, "offset": len(out), "length": HF_PAGE})
        page = json.loads(fetch(f"{HF_ROWS}?{q}"))
        if not (isinstance(page, dict) and isinstance(page.get("rows"), list) and isinstance(page.get("num_rows_total"), int)):
            raise ValueError(f"{config}: unexpected rows API reply")
        total = page["num_rows_total"]
        if not page["rows"]:
            break
        for r in page["rows"]:
            if not (isinstance(r, dict) and isinstance(r.get("row"), dict)):
                raise ValueError(f"{config}: unexpected rows API row")
            out.append(r["row"])
    if len(out) != total:
        raise ValueError(f"{config}: got {len(out)} of {total} rows")
    return out


def _overall(config, data):
    """-> (rows of category overall, count of the others, newest publish date); a missing column is a ValueError naming it."""
    keep, dates = [], []
    for r in data:
        _col(r, HF_MODEL, config)
        d = _col(r, HF_DATE, config)
        if not isinstance(d, str):
            raise ValueError(f"{config}: {HF_DATE} {d!r} is not a string")
        dates.append(d)
        if _col(r, HF_CATEGORY, config) == HF_OVERALL:
            keep.append(r)
    return keep, len(data) - len(keep), max(dates, default="")


def arena_source(config, sid, cols, data):
    """-> (rows, skipped count, source date) of one Arena config; ci = [lower, upper] when both are finite and ordered, else null."""
    keep, skipped, date = _overall(config, data)
    out, seen = [], set()
    for r in keep:
        score, lo, hi = (_col(r, c, config) for c in cols)
        key = arena_id(r[HF_MODEL])
        if key is None or not bl.num(score) or key in seen:
            skipped += 1
            continue
        seen.add(key)
        out.append({"model": key[0], "effort": key[1], "harness": "any", "source": sid, "source_name": r[HF_MODEL], "score": float(score), "ci": _ci(lo, hi), "licence": LICENCE})
    return out, skipped, date


def epoch_source(text, sid=EPOCH_ID):
    """-> (rows, skipped count) of the Epoch ECI csv: effort default, first row per model."""
    out, seen, skipped = [], set(), 0
    try:
        reader = csv.DictReader(io.StringIO(text))
        missing = [c for c in EPOCH_COLS if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError(f"epoch: column {missing[0]!r} missing")
        for r in reader:
            name = (r["Display name"] or "").strip()
            mid, score = ARENA_IDS.get(name), _float(r["eci"])
            if mid is None or score is None or mid in seen:
                skipped += 1
                continue
            seen.add(mid)
            out.append({"model": mid, "effort": "default", "harness": "any", "source": sid, "source_name": name, "score": score,
                        "ci": _ci(_float(r["eci_ci_low"]), _float(r["eci_ci_high"])), "licence": LICENCE})
    except csv.Error as e:
        raise ValueError(f"epoch: {e}") from e
    return out, skipped


def cost_block(data, fetched, anchor_pct5h):
    """-> (cost block, skipped count) from the Arena agent config; a (model, effort) with no COST_ANCHOR cost at that effort has no ratio and is skipped."""
    keep, skipped, date = _overall(HF_COST_CONFIG, data)
    costs = {}
    for r in keep:
        c, key = _col(r, HF_COST, HF_COST_CONFIG), arena_id(r[HF_MODEL])
        if key is None or key in costs or not (bl.num(c) and c > 0):
            skipped += 1
            continue
        costs[key] = float(c)
    anchor = {e: c for (m, e), c in costs.items() if m == COST_ANCHOR}
    table = []
    for (m, e), c in costs.items():
        if e in anchor:
            table.append({"model": m, "effort": e, "cost_p50_usd": c, "pct5h": c / anchor[e] * anchor_pct5h})
        else:
            skipped += 1
    return {"licence": LICENCE, "attribution": COST_ATTRIBUTION, "fetched": fetched, "source_date": date, "basis": COST_BASIS,
            "anchor": {"model": COST_ANCHOR, "pct5h": anchor_pct5h}, "table": table}, skipped


def cost_prior(family, path=ROUTE_MODEL):
    """-> route_model.COST_PRIOR[family] (%5h per attempt), read as AST: route_model imports numpy at module level."""
    with open(path, encoding="utf-8") as f:
        tree = ast.parse(f.read(), path)
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "COST_PRIOR" for t in node.targets):
            v = ast.literal_eval(node.value).get(family)
            if not (bl.num(v) and v > 0):
                raise ValueError(f"route_model.py: COST_PRIOR[{family!r}] is not a number > 0")
            return v
    raise ValueError("route_model.py: no COST_PRIOR")


def build(base, today, fetch, pct5h):
    """-> (download doc, summary lines); writes nothing. Every shipped source gets the fetch date; its source date is the data's newest publish date (Epoch: the fetch date, the csv has no snapshot date)."""
    iso = today.isoformat()
    rows, dates, lines = [], {}, []
    for config, (sid, cols) in HF_SOURCES.items():
        got, skipped, dates[sid] = arena_source(config, sid, cols, hf_rows(config, fetch))
        rows += got
        lines.append(f"{sid}: {len(got)} rows, {skipped} skipped, source date {dates[sid]}")
    got, skipped = epoch_source(fetch(EPOCH_CSV).decode("utf-8-sig"))
    rows += got
    dates[EPOCH_ID] = iso
    lines.append(f"{EPOCH_ID}: {len(got)} rows, {skipped} skipped, fetched {iso}")
    block, skipped = cost_block(hf_rows(HF_COST_CONFIG, fetch), iso, pct5h)
    lines.append(f"cost: {len(block['table'])} entries, {skipped} skipped, source date {block['source_date']}")
    sources = [dict(s, fetched=iso, source_date=dates.get(s["id"], "")) for s in base["sources"]]
    return {"v": 1, "sources": sources, "rows": rows, "cost": block}, lines


def write_atomic(path, doc):
    """Write doc as JSON to path: a temp file in the same directory, then os.replace; the temp file is removed on any failure."""
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".benchmarks-", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            json.dump(doc, f, indent=2, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def refresh(state=None, today=None, fetch=http_get):
    """-> (written path, summary lines). ValueError / OSError when the shipped file is invalid, a source misbehaves or the download fails bench_lib.local_problems (nothing written then)."""
    base = bl.read_doc(bl.SHIPPED)
    errs = bl.problems(base, shipped=True)
    if errs:
        raise ValueError("shipped benchmarks.json invalid: " + "; ".join(errs))
    doc, lines = build(base, today or datetime.date.today(), fetch, cost_prior(COST_FAMILY))
    errs = bl.local_problems(doc, base)
    if errs:
        raise ValueError("download refused, nothing written: " + "; ".join(errs))
    path = bl.local_path(state)
    write_atomic(path, doc)
    return path, lines


def main(argv=None, fetch=http_get):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("refresh", help="download the benchmark values (without them rank runs on own outcomes + seeds, no benchmark rows)")
    r.add_argument("--state", help="state root (default ~/.agent-pm-kit)")
    a = ap.parse_args(argv)
    try:
        path, lines = refresh(a.state, fetch=fetch)
    except (OSError, ValueError) as e:
        print(f"error: {e}", file=sys.stderr)
        print("verdict: FAIL (nothing written)")
        return 1
    print("\n".join(lines))
    print(f"written {path}")
    print("verdict: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
