#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Per-version migrations of user data: list a project's pending ones, preview, apply in version order.

Registry: <plugin>/migrations/<version>_<slug>.py, id = file stem. Module contract: VERSION (dotted, = the file's prefix), SCOPE ("global" | "project"), SUMMARY (one line), WHILE_PENDING (one line: what is off or degraded in that root until it runs);
pending(root) -> bool = cheap state probe, no writes (state, not version: a project that skipped releases gets every step it lacks, in version order); plan(root) -> list of str = dry run;
apply(root) = does it, verifies, restores what it changed on failure and raises. root = the project dir for SCOPE project, the user's home for SCOPE global.
Migrations are kept indefinitely: the probe is cheap, so no deletion release and no second notice path.
One plugin version runs for every project (no per-project pin) -> a declined migration leaves new code on old state: features that depend on one check its pending() state or a marker it writes, never the plugin version.

usage: migrate.py list [--project DIR] | plan ID|--all [--project DIR] | apply ID|--all [--project DIR]
  list: JSON array of pending migrations, version order: {id, version, scope, summary, while_pending}
  plan: JSON array of {id, pending, lines}: ID alone, --all = every pending one
  apply: every pending one up to ID (--all: all), version order, one at a time, each verified -> JSON {applied: [ids]};
    first failure -> that one restored by its apply, earlier ones stay applied, later ones not run: {applied, failed, error}, exit 1
--project defaults to the current directory. Exit 2: unknown id or a malformed registry entry.

Reads: migrations/*.py, whatever each migration's pending/plan reads
Writes: apply only, whatever the migration changes
Default: read-only
"""
import argparse, importlib.util, json, os, sys

REGISTRY = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "migrations")
SCOPES = ("global", "project")


def _vkey(v):
    return tuple(int(x) for x in v.split("."))


def load():
    """-> registry modules sorted by (version, id); a malformed entry raises ValueError."""
    out = []
    names = sorted(os.listdir(REGISTRY)) if os.path.isdir(REGISTRY) else []
    for name in names:
        if not name.endswith(".py") or name.startswith("_"):
            continue
        mid = name[:-3]
        spec = importlib.util.spec_from_file_location(f"apk_migration_{mid}", os.path.join(REGISTRY, name))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        m.ID = mid
        if getattr(m, "SCOPE", None) not in SCOPES or not getattr(m, "SUMMARY", "") or not getattr(m, "WHILE_PENDING", "") or not mid.startswith(f"{getattr(m, 'VERSION', '?')}_"):
            raise ValueError(f"{name}: needs VERSION = file prefix, SCOPE in {SCOPES}, SUMMARY, WHILE_PENDING")
        _vkey(m.VERSION)
        out.append(m)
    return sorted(out, key=lambda m: (_vkey(m.VERSION), m.ID))


def root_of(m, project):
    return os.path.expanduser("~") if m.SCOPE == "global" else project


def pending(mods, project):
    return [m for m in mods if m.pending(root_of(m, project))]


def main(argv=None):
    ap = argparse.ArgumentParser(description="per-version migrations of user data")
    ap.add_argument("cmd", choices=("list", "plan", "apply"))
    ap.add_argument("id", nargs="?")
    ap.add_argument("--all", action="store_true", help="plan/apply: every pending migration")
    ap.add_argument("--project", default=os.getcwd())
    a = ap.parse_args(argv)
    project = os.path.abspath(a.project)
    try:
        mods = load()
    except (ValueError, SyntaxError, ImportError) as e:
        print(json.dumps({"error": str(e)}))
        return 2
    if a.cmd == "list":
        print(json.dumps([{"id": m.ID, "version": m.VERSION, "scope": m.SCOPE, "summary": m.SUMMARY, "while_pending": m.WHILE_PENDING} for m in pending(mods, project)]))
        return 0
    byid = {m.ID: m for m in mods}
    if a.all == bool(a.id):
        print(json.dumps({"error": "give ID or --all"}))
        return 2
    if a.id and a.id not in byid:
        print(json.dumps({"error": f"unknown migration {a.id!r}", "known": list(byid)}))
        return 2
    if a.cmd == "plan":
        sel = pending(mods, project) if a.all else [byid[a.id]]
        print(json.dumps([{"id": m.ID, "pending": bool(m.pending(root_of(m, project))), "lines": list(m.plan(root_of(m, project)))} for m in sel]))
        return 0
    # apply: pending ones up to and including the target (--all: every one), in order; a step whose probe still says pending afterwards failed
    todo = pending(mods, project)
    if a.id:
        t = byid[a.id]
        todo = [m for m in todo if (_vkey(m.VERSION), m.ID) <= (_vkey(t.VERSION), t.ID)]
    done = []
    for m in todo:
        r = root_of(m, project)
        try:
            m.apply(r)
            if m.pending(r):
                raise RuntimeError("still pending after apply")
        except Exception as e:
            print(json.dumps({"applied": done, "failed": m.ID, "error": f"{type(e).__name__}: {e}"}))
            return 1
        done.append(m.ID)
    print(json.dumps({"applied": done}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
