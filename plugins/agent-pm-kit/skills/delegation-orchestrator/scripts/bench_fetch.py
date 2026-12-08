#!/usr/bin/env python
"""Download routing benchmark values (Arena steering, search, agent cost; Epoch ECI) locally.

Setup step 7 runs `refresh` after a yes. Sources: the Arena configs agent_steerability, search and agent of the HF dataset lmarena-ai/leaderboard-dataset (latest split, rows API) and Epoch's eci_scores.csv. Both are CC BY 4.0; the attribution is in the shipped declarations and the cost block.
Only the models of ARENA_IDS are kept (the ids the price tables use): an unknown name or an effort outside ARENA_EFFORTS is skipped, the first row per model and effort wins. Epoch rows carry effort default.
Cost block: pct5h = Arena agent cost_per_task_p50 / that of COST_ANCHOR at the same effort x route_model COST_PRIOR["opus"] (read as AST: route_model imports numpy, this script runs under `uv run --no-project`).
BenchLM (opt-in, --benchlm yes; CC BY-NC 4.0, "Data from BenchLM.ai", non-commercial only): models.json keys of BENCHLM_KEYS only (never AA / Vals / composite scores), our ids by slug (version dot -> '-'; another slug is skipped and listed),
  plus each of our models' page (markdownUrl): tables of 'Scores by reasoning effort' give rows per (effort, harness) and $ per task / trial (-> task_cost); a model with such a table for a key drops its models.json value (one of those settings).
  Page format undocumented: parsed strictly, BenchlmFormatError on a changed header or row (the whole refresh is refused). The choice is recorded as the download's `optional`; omitted -> the existing download's choice.
The file is written only after bench_lib.local_problems accepts it (every shipped source present, declarations unchanged): else exit 1 and nothing is written. A refresh replaces the earlier download whole.

Reads: data/benchmarks.json (the shipped declarations), scripts/route_model.py (COST_PRIOR, AST), the existing download (its BenchLM choice)
Writes: <state>/routing/benchmarks.local.json (atomic replace)
Network: GET datasets-server.huggingface.co (rows API, no credentials), GET epoch.ai (eci_scores.csv); with BenchLM: GET benchlm.ai models.json + one page per model of ours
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
BENCHLM_FAMILY = "benchlm"
BENCHLM_MODELS = "https://benchlm.ai/data/models.json"
BENCHLM_MD = "https://benchlm.ai/md/models/{slug}.md"
BENCHLM_LICENSE = "CC BY-NC 4.0"  # models.json `license`; another value is a changed licence -> refused (the declaration states this one)
BENCHLM_SLUGS = {mid.replace(".", "-"): mid for mid in ARENA_IDS.values()}  # BenchLM slug -> our id (R33: '-' for the version dot)
# json key -> (source id, page table name, expected table header, task_cost per). Named third-party boards only: never aa* / gdpvalAa* / vals* / composites (D3).
BENCHLM_KEYS = {"frontierCode2": ("benchlm-frontiercode-2", "FrontierCode 2.0", ("Effort", "Score", "Cost per task"), "task"),
                "terminalBench41": ("benchlm-terminal-bench-4-1", "Terminal-Bench 4.1", ("Effort", "Tasks passed", "Cost per trial"), "trial")}
BENCHLM_HARNESS = {"Claude Code": "claude-code", "Codex": "codex", "Antigravity CLI": "antigravity"}  # table heading label -> harness; no label -> any; another -> skipped, listed
MD_EFFORTS = {"Low": "low", "Medium": "medium", "High": "high", "XHigh": "xhigh", "Max": "max"}
MD_EFFORT_SKIP = ("None",)  # reasoning off: no effort of ours -> skipped, counted
MD_SECTION = "## Scores by reasoning effort"
MD_HEADING = re.compile(r"### \[([^\]]+)\]\([^)]*\)(?: \((.+)\))?")  # "### [FrontierCode 2.0](/benchmarks/frontiercode-2) (Claude Code)"
MD_SEP = re.compile(r"\|(?:\s*:?-+:?\s*\|)+")
MD_SCORE = re.compile(r"(\d+(?:\.\d+)?)%")
MD_COST = re.compile(r"\$(\d+(?:\.\d+)?)")
MD_NO_COST = ("", "-", "—")


class BenchlmFormatError(ValueError):
    """BenchLM's undocumented page / json layout changed: nothing is written."""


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


def benchlm_json(doc):
    """-> ({our id: item}, {(our id, key): score}, skipped slugs (sorted, those carrying a key of BENCHLM_KEYS), source date). BenchlmFormatError on a changed layout or licence."""
    if not (isinstance(doc, dict) and isinstance(doc.get("items"), list) and isinstance(doc.get("generatedAt"), str) and bl._date(doc["generatedAt"][:10])):
        raise BenchlmFormatError("benchlm models.json: expected an object with items[] and generatedAt")
    if doc.get("license") != BENCHLM_LICENSE:
        raise BenchlmFormatError(f"benchlm models.json: license {doc.get('license')!r}, expected {BENCHLM_LICENSE!r} (licence changed: review before importing)")
    items, values, skipped = {}, {}, set()
    for i, it in enumerate(doc["items"]):
        if not (isinstance(it, dict) and isinstance(it.get("slug"), str) and isinstance(it.get("model"), str) and isinstance(it.get("benchmarks"), dict)):
            raise BenchlmFormatError(f"benchlm models.json: items[{i}] lacks slug / model / benchmarks")
        found = {}
        for cat, b in it["benchmarks"].items():
            if not isinstance(b, dict):
                raise BenchlmFormatError(f"benchlm models.json: {it['slug']} benchmarks.{cat} not an object")
            for key in BENCHLM_KEYS:
                if key in b:
                    if key in found:
                        raise BenchlmFormatError(f"benchlm models.json: {it['slug']} has {key} in two categories")
                    found[key] = b[key]
        mid = BENCHLM_SLUGS.get(it["slug"])
        if mid is None:
            if any(v is not None for v in found.values()):
                skipped.add(it["slug"])
            continue
        if mid in items:
            raise BenchlmFormatError(f"benchlm models.json: slug {it['slug']} twice")
        if it.get("markdownUrl") != BENCHLM_MD.format(slug=it["slug"]):
            raise BenchlmFormatError(f"benchlm models.json: {it['slug']} markdownUrl {it.get('markdownUrl')!r}, expected {BENCHLM_MD.format(slug=it['slug'])}")
        items[mid] = it
        for key, v in found.items():
            if v is None:
                continue
            if not bl.num(v):
                raise BenchlmFormatError(f"benchlm models.json: {it['slug']} {key} = {v!r} is not a number")
            values[(mid, key)] = float(v)
    return items, values, sorted(skipped), doc["generatedAt"][:10]


def _cells(line):
    return [c.strip() for c in line.strip().strip("|").split("|")]


def md_effort_rows(text, slug):
    """-> (section found?, rows [(key, effort, harness, label, score, usd | None)], skipped notes) of one model page; BenchlmFormatError on a changed table.
    Only tables of BENCHLM_KEYS under MD_SECTION count; such a table heading elsewhere is a layout change."""
    lines = text.splitlines()
    starts = [i for i, ln in enumerate(lines) if ln.strip() == MD_SECTION]
    if len(starts) > 1:
        raise BenchlmFormatError(f"benchlm {slug}.md: {MD_SECTION!r} twice")
    lo = starts[0] if starts else len(lines)
    hi = next((i for i in range(lo + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    names = {v[1]: k for k, v in BENCHLM_KEYS.items()}
    rows, notes = [], []
    for i, ln in enumerate(lines):
        m = MD_HEADING.fullmatch(ln.strip())
        if not (m and m[1] in names):
            continue
        key, (_sid, name, header, _per) = names[m[1]], BENCHLM_KEYS[names[m[1]]]
        where = f"benchlm {slug}.md: table {ln.strip()!r}"
        if not lo < i < hi:
            raise BenchlmFormatError(f"{where} outside {MD_SECTION!r}")
        label = m[2] or ""
        harness = BENCHLM_HARNESS.get(label) if label else "any"
        if harness is None:
            notes.append(f"{slug} {name} harness {label!r}")
            continue
        j = i + 1
        while j < hi and not lines[j].lstrip().startswith(("|", "#")):
            j += 1
        if j >= hi or not lines[j].lstrip().startswith("|"):
            raise BenchlmFormatError(f"{where}: no table")
        if tuple(_cells(lines[j])) != header:
            raise BenchlmFormatError(f"{where}: header {_cells(lines[j])}, expected {list(header)}")
        if j + 1 >= hi or not MD_SEP.fullmatch(lines[j + 1].strip()):
            raise BenchlmFormatError(f"{where}: no separator row under the header")
        j, got = j + 2, 0
        while j < hi and lines[j].lstrip().startswith("|"):
            cells = _cells(lines[j])
            if len(cells) != len(header):
                raise BenchlmFormatError(f"{where}: row {lines[j].strip()!r} has {len(cells)} cells")
            eff, sc, usd = cells
            if eff in MD_EFFORT_SKIP:
                notes.append(f"{slug} {name} effort {eff}")
            elif eff not in MD_EFFORTS:
                raise BenchlmFormatError(f"{where}: effort {eff!r} not in {sorted(MD_EFFORTS) + list(MD_EFFORT_SKIP)}")
            else:
                ms, mc = MD_SCORE.fullmatch(sc), MD_COST.fullmatch(usd)
                if not ms:
                    raise BenchlmFormatError(f"{where}: score {sc!r} is not 'N%'")
                if not mc and usd not in MD_NO_COST:
                    raise BenchlmFormatError(f"{where}: cost {usd!r} is not '$N'")
                rows.append((key, MD_EFFORTS[eff], harness, f"{eff}, {label}" if label else eff, float(ms[1]), float(mc[1]) if mc and float(mc[1]) > 0 else None))
            got += 1
            j += 1
        if not got:
            raise BenchlmFormatError(f"{where}: no rows")
    return bool(starts), rows, notes


def benchlm_source(fetch, iso):
    """-> (dated source declarations, rows, task_cost, summary lines) of the opt-in BenchLM family; BenchlmFormatError when the json or any page changed layout."""
    items, values, skipped, date = benchlm_json(json.loads(fetch(BENCHLM_MODELS)))
    rows, task_cost, notes, sections = [], [], [], 0
    for mid in sorted(items):
        it = items[mid]
        found, md, n = md_effort_rows(fetch(BENCHLM_MD.format(slug=it["slug"])).decode("utf-8"), it["slug"])
        sections += found
        notes += n
        per_key = {}
        for key, eff, harness, label, score, usd in md:
            per_key.setdefault(key, []).append((eff, harness, label, score, usd))
        for key, (sid, _name, _hdr, per) in BENCHLM_KEYS.items():
            lic = bl.BENCHLM_LICENCE
            if per_key.get(key):
                for eff, harness, label, score, usd in per_key[key]:
                    rows.append({"model": mid, "effort": eff, "harness": harness, "source": sid, "source_name": f"{it['model']} ({label})", "score": score, "ci": None, "licence": lic})
                    if usd is not None:
                        task_cost.append({"model": mid, "effort": eff, "harness": harness, "source": sid, "usd": usd, "per": per})
            elif (mid, key) in values:
                rows.append({"model": mid, "effort": "default", "harness": "any", "source": sid, "source_name": it["model"], "score": values[(mid, key)], "ci": None, "licence": lic})
    if items and not sections:
        raise BenchlmFormatError(f"benchlm: no page of ours has {MD_SECTION!r} (layout changed)")
    srcs = [dict(s, fetched=iso, source_date=date) for s in bl.OPTIONAL[BENCHLM_FAMILY]["sources"]]
    lines = [f"{s['id']}: {sum(r['source'] == s['id'] for r in rows)} rows ({sum(r['source'] == s['id'] and r['effort'] != 'default' for r in rows)} per effort), source date {date}" for s in srcs]
    lines.append(f"benchlm task_cost: {len(task_cost)} entries; {len(items)} of {len(BENCHLM_SLUGS)} models found; missing: {', '.join(sorted(set(BENCHLM_SLUGS.values()) - set(items))) or 'none'}")
    lines.append(f"benchlm skipped slugs (not ours): {len(skipped)}" + (f": {', '.join(skipped)}" if skipped else ""))
    if notes:
        lines.append(f"benchlm skipped tables / rows: {'; '.join(notes)}")
    return srcs, rows, task_cost, lines


def build(base, today, fetch, pct5h, optional=()):
    """-> (download doc, summary lines); writes nothing. Every shipped source gets the fetch date; its source date is the data's newest publish date (Epoch: the fetch date, the csv has no snapshot date).
    optional: opted-in families (BENCHLM_FAMILY): their sources, rows and task_cost are added and the choice recorded as `optional`."""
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
    doc = {"v": 1, "optional": list(optional), "sources": sources, "rows": rows, "cost": block}
    if BENCHLM_FAMILY in optional:
        srcs, got, task_cost, more = benchlm_source(fetch, iso)
        doc["sources"] += srcs
        doc["rows"] += got
        doc["task_cost"] = task_cost
        lines += more
    return doc, lines


def recorded_optional(state=None):
    """-> the existing download's opted-in families ([] without a download); ValueError when it cannot be read (then pass --benchlm)."""
    path = bl.local_path(state)
    if not os.path.exists(path):
        return []
    try:
        opt = bl.read_doc(path).get("optional", [])
    except (OSError, ValueError) as e:
        raise ValueError(f"existing download unreadable ({e}): pass --benchlm yes|no") from e
    if not (isinstance(opt, list) and all(f in bl.OPTIONAL for f in opt)):
        raise ValueError("existing download: optional is not a list of known families: pass --benchlm yes|no")
    return opt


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


def refresh(state=None, today=None, fetch=http_get, benchlm=None):
    """-> (written path, summary lines). benchlm True / False = the opt-in answer, None = the existing download's choice.
    ValueError / OSError when the shipped file is invalid, a source misbehaves (BenchlmFormatError included) or the download fails bench_lib.local_problems (nothing written then)."""
    base = bl.read_doc(bl.SHIPPED)
    errs = bl.problems(base, shipped=True)
    if errs:
        raise ValueError("shipped benchmarks.json invalid: " + "; ".join(errs))
    optional = recorded_optional(state) if benchlm is None else ([BENCHLM_FAMILY] if benchlm else [])
    doc, lines = build(base, today or datetime.date.today(), fetch, cost_prior(COST_FAMILY), optional)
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
    r.add_argument("--benchlm", choices=("yes", "no"), help="opt-in BenchLM rows (CC BY-NC 4.0, non-commercial; commercial use needs a BenchLM license); omitted = the existing download's choice")
    a = ap.parse_args(argv)
    try:
        path, lines = refresh(a.state, fetch=fetch, benchlm=None if a.benchlm is None else a.benchlm == "yes")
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
