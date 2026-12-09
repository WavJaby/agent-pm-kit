# SPDX-License-Identifier: MIT
"""0.1.23: the routing download's cost block is $ per task only. `cost.anchor` and each `cost.table[].pct5h` go; `cost.basis` gets the $-only text.
route_model.cost_of converts $ to %5h with the fitted plan weights now, so the download no longer carries a quota conversion.

pending: <home>/.agent-pm-kit/routing/benchmarks.local.json parses and its cost holds `anchor` or a row holds `pct5h`. A file that does not parse is not pending (never rewritten).
plan: one line per change; the backup path.
apply: copies the file to benchmarks.local.json.pre-0.1.23 (undo: copy it back), one atomic replace (tmp + os.replace), verifies the rewritten file (no anchor, no pct5h, rows = model, effort, cost_p50_usd; everything else unchanged); any failure -> the original bytes written back, raise. A rerun is a no-op.
"""
import json
import os
import shutil

VERSION = "0.1.23"
SCOPE = "global"  # root = the home directory
SUMMARY = "routing download: cost is $ per task only (anchor and per-row pct5h dropped); route_model.cost_of converts with the fitted plan weights."
WHILE_PENDING = "route.py rank fails to load the routing download (unknown cost keys): every routing command stops until this runs."

BASIS = "cost_per_task_p50 = $ per task of the agent config's (model, effort) cell; quota weights are route_model.cost_of's, not this file's"  # bench_fetch.COST_BASIS at 0.1.23
ROW_KEYS = ("model", "effort", "cost_p50_usd")


def _path(root):
    return os.path.join(root, ".agent-pm-kit", "routing", "benchmarks.local.json")


def _read(path):
    """-> (raw bytes, parsed doc) or (None, None) when the file is absent or does not parse."""
    if not os.path.isfile(path):
        return None, None
    with open(path, "rb") as f:
        raw = f.read()
    try:
        return raw, json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None, None


def _old_cost(doc):
    """-> (anchor present, rows holding pct5h) of the download's cost block; (False, 0) when there is none."""
    cost = doc.get("cost") if isinstance(doc, dict) else None
    if not isinstance(cost, dict):
        return False, 0
    rows = cost.get("table") if isinstance(cost.get("table"), list) else []
    return "anchor" in cost, sum(1 for r in rows if isinstance(r, dict) and "pct5h" in r)


def pending(root):
    raw, doc = _read(_path(root))
    if doc is None:
        return False
    anchor, n = _old_cost(doc)
    return anchor or n > 0


def convert(doc):
    """download dict -> the $-only dict. Pure: no I/O. Keys and row order kept; only the removed keys and the basis change."""
    out = dict(doc)
    cost = dict(doc["cost"])
    cost.pop("anchor", None)
    cost["basis"] = BASIS
    cost["table"] = [{k: v for k, v in r.items() if k != "pct5h"} if isinstance(r, dict) else r for r in cost.get("table", [])]
    out["cost"] = cost
    return out


def plan(root):
    if not pending(root):
        return []
    _, doc = _read(_path(root))
    anchor, n = _old_cost(doc)
    lines = [f"backup -> {_path(root)}.pre-0.1.23"]
    if anchor:
        lines.append("cost.anchor: dropped")
    if n:
        lines.append(f"cost.table: pct5h dropped on {n} row(s)")
    lines.append("cost.basis: $-only text")
    return lines


def _write(path, raw):
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(raw)
    os.replace(tmp, path)


def _verify(doc, old):
    """-> problems of the rewritten download against the original doc (empty = good)."""
    errs = []
    if _old_cost(doc) != (False, 0):
        errs.append("anchor or pct5h still present")
    if doc["cost"]["table"] != [{k: r[k] for k in ROW_KEYS} for r in old["cost"]["table"]]:
        errs.append("table rows changed beyond pct5h")
    if {k: v for k, v in doc.items() if k != "cost"} != {k: v for k, v in old.items() if k != "cost"}:
        errs.append("keys outside cost changed")
    return errs


def apply(root):
    path = _path(root)
    if not pending(root):
        return
    raw, doc = _read(path)
    shutil.copyfile(path, path + ".pre-0.1.23")
    try:
        _write(path, (json.dumps(convert(doc), indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
        _, back = _read(path)
        errs = ["rewritten file does not parse"] if back is None else _verify(back, doc)
        if errs or pending(root):
            raise RuntimeError("verify: " + ("; ".join(errs) or "still pending"))
    except BaseException:
        _write(path, raw)
        raise
