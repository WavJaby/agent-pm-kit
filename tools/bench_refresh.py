#!/usr/bin/env python
"""Validate routing benchmark data: shipped file, the local download, price coverage, staleness; fetches nothing.

The shipped file holds declarations, kind_proxy and anchor, no rows (routing-plan.md D3: no Artificial Analysis / Vals / Terminal-Bench source; Terminal-Bench only through the opt-in BenchLM family of the download). The download (setup step 7: bench_fetch.py refresh) is <state>/routing/benchmarks.local.json; price coverage is checked only with a download.
Warns per source fetched more than 60 d ago (bench_lib.stale).
Reads: plugins/agent-pm-kit/skills/delegation-orchestrator/data/benchmarks.json, <state>/routing/benchmarks.local.json, delegation-orchestrator scripts quota_lib.py / quota_parse.py / quota_parse_codex.py (price tables, read as AST)
Default: read-only
"""
import argparse, ast, datetime, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(ROOT, "plugins", "agent-pm-kit", "skills", "delegation-orchestrator", "scripts")
sys.path.insert(0, SCRIPTS)
import bench_lib as bl  # noqa: E402


def table_keys(name, scripts=SCRIPTS):
    """-> key set of the module-level dict `name` in <scripts>/<file>; AST read, nothing imported. name = 'file.py:VAR'."""
    fname, var = name.split(":")
    with open(os.path.join(scripts, fname), encoding="utf-8") as f:
        tree = ast.parse(f.read(), fname)
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == var for t in node.targets) and isinstance(node.value, ast.Dict):
            return {ast.literal_eval(k) for k in node.value.keys}
    raise ValueError(f"{fname}: no dict {var}")


def price_models(scripts=SCRIPTS):
    """-> (model ids priced in T3_PRICE + CODEX_PRICE, family keys of PRICE). The Claude $ table is keyed by family, not model id."""
    models = table_keys("quota_lib.py:T3_PRICE", scripts) | table_keys("quota_parse_codex.py:CODEX_PRICE", scripts)
    return models, table_keys("quota_parse.py:PRICE", scripts)


def run_check(path, state, today):
    """-> (errors, warnings, summary): the shipped file; with a download, the download against it and price-model coverage of the merged view."""
    try:
        base = bl.read_doc(path)
    except (OSError, ValueError) as e:
        return [f"{path}: {e}"], [], {}
    errs = bl.problems(base, shipped=True)
    summary = {"sources": len(base.get("sources", [])), "unscored": len(base.get("unscored", {})), "local": None}
    lp = bl.local_path(state)
    if errs or not os.path.exists(lp):
        return errs, [], summary
    try:
        local = bl.read_doc(lp)
    except (OSError, ValueError) as e:
        return [f"local {lp}: {e}"], [], summary
    errs = [f"local {lp}: {e}" for e in bl.local_problems(local, base)]
    if errs:
        return errs, [], summary
    doc = bl.merge(base, local)
    models, families = price_models()
    summary["local"] = len(local["rows"])
    return bl.coverage(doc, models, families), bl.stale(doc, today), summary


def main(argv=None):
    ap = argparse.ArgumentParser(description="Validate the routing benchmark data: shipped file, local download, price-model coverage.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check", help="schema, licence, D3 exclusion, download vs shipped, coverage (with a download), staleness (read-only)")
    c.add_argument("--file", default=bl.SHIPPED, help="shipped file (default: the plugin's data/benchmarks.json)")
    c.add_argument("--state", default=None, help="state root holding routing/benchmarks.local.json (default ~/.agent-pm-kit)")
    c.add_argument("--today", default=None, help="YYYY-MM-DD for the staleness warning (default: today)")
    args = ap.parse_args(argv)
    today = datetime.date.fromisoformat(args.today) if args.today else datetime.date.today()
    errs, warns, s = run_check(args.file, args.state, today)
    for w in warns:
        print(f"warn: {w}")
    for e in errs:
        print(f"error: {e}")
    if errs:
        print(f"verdict: FAIL ({len(errs)} problem(s))")
        return 1
    if s["local"] is None:
        print("note: no download: no benchmark rows; rank runs on own outcomes + seeds (setup step 7 downloads them)")
    local = "absent" if s["local"] is None else f"merged, {s['local']} rows"
    print(f"verdict: PASS (shipped {s['sources']} sources, {s['unscored']} unscored; local download {local})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
