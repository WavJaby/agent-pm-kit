#!/usr/bin/env python
"""Validate the routing benchmark data: shipped file, local override, price-model coverage, staleness; validates only, fetches and refreshes nothing.

Shipped rows are Arena and Epoch only (CC BY 4.0, attribution in the file); the check rejects Artificial Analysis, Vals and Terminal-Bench sources in the shipped file (routing-plan.md D3).
Warns per source fetched more than 60 d ago (bench_lib.stale); refreshing the data is the fetchers' job (Arena, Epoch: routing-plan R6, not built).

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
    """-> (errors, warnings, summary) for the shipped file, the local override when present, and price-model coverage of the merged view."""
    try:
        base = bl.read_doc(path)
    except (OSError, ValueError) as e:
        return [f"{path}: {e}"], [], {}
    errs = bl.problems(base, shipped=True)
    lp = bl.local_path(state)
    local = None
    if os.path.exists(lp):
        try:
            local = bl.read_doc(lp)
            errs += [f"local {lp}: {e}" for e in bl.problems(local, shipped=False)]
        except (OSError, ValueError) as e:
            errs.append(f"local {lp}: {e}")
    summary = {"sources": len(base.get("sources", [])), "rows": len(base.get("rows", [])), "unscored": len(base.get("unscored", {})), "local": None}
    if errs:
        return errs, [], summary
    doc = bl.merge(base, local) if local is not None else base
    errs = bl.problems(doc, shipped=False)  # merged view: duplicates and references across both files
    models, families = price_models()
    errs += bl.coverage(doc, models, families)
    if local is not None:
        summary["local"] = len(local["rows"])
    return errs, bl.stale(doc, today), summary


def main(argv=None):
    ap = argparse.ArgumentParser(description="Validate the routing benchmark data: shipped file, local override, price-model coverage.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check", help="schema, licence, D3 exclusion, weights, coverage, staleness (read-only)")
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
    local = f"merged, {s['local']} rows" if s["local"] is not None else "absent"
    print(f"verdict: PASS (shipped {s['sources']} sources, {s['rows']} rows, {s['unscored']} unscored; local override {local})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
