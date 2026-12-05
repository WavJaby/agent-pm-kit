#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Per-version migrations of user data: list a project's pending ones, preview, apply in version order.

Registry: <plugin>/migrations/<version>_<slug>.py, id = file stem. Module contract: VERSION (dotted, = the file's prefix), SCOPE ("global" | "project"), SUMMARY (one line), WHILE_PENDING (one line: what is off or degraded in that root until it runs);
pending(root) -> bool = cheap state probe, no writes (state, not version: a project that skipped releases gets every step it lacks, in version order); plan(root) -> list of str = dry run;
apply(root) = does it, verifies, restores what it changed on failure and raises. root = the project dir for SCOPE project, the user's home for SCOPE global.
Optional KIND = "script" (default) | "guided": a guided migration is a PM playbook, not a script. It has PLAYBOOK (path relative to the plugin root, must exist) instead of apply(); pending and plan work as above; the runner's `apply` mutates nothing and reports the playbook path.
Optional OPTIONS = tuple of >= 2 one-line choices (e.g. full now / incremental / later): the notice relays them and the Manager picks one; the PM never picks for them.
Migrations are kept indefinitely: the probe is cheap, so no deletion release and no second notice path.
One plugin version runs for every project (no per-project pin) -> a declined migration leaves new code on old state: features that depend on one check its pending() state or a marker it writes, never the plugin version.

usage: migrate.py list [--project DIR] [--record] | plan ID|--all [--project DIR] | apply ID|--all [--project DIR]
  list: JSON array of pending migrations, version order: {id, version, scope, kind, summary, while_pending, options?}
    --record: also stores it for the session hooks: <state>/migrations.json projects[DIR] = {checked: plugin version, pending: [...]}, under the file's lock, atomic; any failure -> nothing written (the next session start retries)
  plan: JSON array of {id, pending, lines}: ID alone, --all = every pending one
  apply: every pending one up to ID (--all: all), version order, one at a time, each verified -> JSON {applied: [ids]}; a guided one is not run and not counted applied: {applied, guided: [{id, playbook: absolute path}]} (the PM follows the playbook, the manager approves per project);
    first failure -> that one restored by its apply, earlier ones stay applied, later ones not run: {applied, failed, error}, exit 1
--project defaults to the current directory. Exit 2: unknown id or a malformed registry entry.

Reads: migrations/*.py, whatever each migration's pending/plan reads
Writes: apply: whatever the migration changes; list --record: <state>/migrations.json
Default: read-only
"""
import argparse, importlib.util, json, os, sys

PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGISTRY = os.path.join(PLUGIN_ROOT, "migrations")
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts"))
import _paths  # noqa: E402  state root, read_json, write_json, locked: the one implementation
SCOPES = ("global", "project")
KINDS = ("script", "guided")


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
        m.KIND = getattr(m, "KIND", "script")
        if m.KIND not in KINDS or (m.KIND == "guided") != bool(getattr(m, "PLAYBOOK", "")) or (m.KIND == "guided" and not os.path.isfile(playbook_path(m))):
            raise ValueError(f"{name}: KIND in {KINDS}; guided needs PLAYBOOK = an existing file relative to the plugin root, script takes none")
        m.OPTIONS = getattr(m, "OPTIONS", ())
        if not isinstance(m.OPTIONS, tuple) or not all(isinstance(o, str) and o for o in m.OPTIONS) or len(m.OPTIONS) == 1:
            raise ValueError(f"{name}: OPTIONS = a tuple of two or more non-empty strings, or absent")
        out.append(m)
    return sorted(out, key=lambda m: (_vkey(m.VERSION), m.ID))


def playbook_path(m):
    return os.path.join(PLUGIN_ROOT, *m.PLAYBOOK.split("/"))


def root_of(m, project):
    return os.path.expanduser("~") if m.SCOPE == "global" else project


def pending(mods, project):
    return [m for m in mods if m.pending(root_of(m, project))]


def record(project, found):
    """projects[project] = {checked, pending} in <state>/migrations.json; replaces any delivered mark (a new check is a new notice). No plugin version -> ValueError, nothing written."""
    version = _paths.read_json(os.path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json")).get("version")
    if not version:
        raise ValueError("no plugin version in .claude-plugin/plugin.json")
    path = os.path.join(_paths.state_root(), "migrations.json")
    with _paths.locked(path):
        rec = _paths.read_json(path)
        projects = rec.get("projects") if isinstance(rec.get("projects"), dict) else {}
        projects[project] = {"checked": version, "pending": found}
        rec["projects"] = projects
        _paths.write_json(path, rec)


def main(argv=None):
    ap = argparse.ArgumentParser(description="per-version migrations of user data")
    ap.add_argument("cmd", choices=("list", "plan", "apply"))
    ap.add_argument("id", nargs="?")
    ap.add_argument("--all", action="store_true", help="plan/apply: every pending migration")
    ap.add_argument("--project", default=os.getcwd())
    ap.add_argument("--record", action="store_true", help="list: store the result in <state>/migrations.json for the session hooks")
    a = ap.parse_args(argv)
    project = os.path.abspath(a.project)
    try:
        mods = load()
    except (ValueError, SyntaxError, ImportError) as e:
        print(json.dumps({"error": str(e)}))
        return 2
    if a.cmd == "list":
        found = [{"id": m.ID, "version": m.VERSION, "scope": m.SCOPE, "kind": m.KIND, "summary": m.SUMMARY, "while_pending": m.WHILE_PENDING,
                  **({"options": list(m.OPTIONS)} if m.OPTIONS else {})} for m in pending(mods, project)]
        if a.record:
            record(project, found)
        print(json.dumps(found))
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
    done, guided = [], []
    for m in todo:
        r = root_of(m, project)
        if m.KIND == "guided":  # a playbook the PM runs with the manager's approval: nothing to execute or verify here
            guided.append({"id": m.ID, "playbook": playbook_path(m)})
            continue
        try:
            m.apply(r)
            if m.pending(r):
                raise RuntimeError("still pending after apply")
        except Exception as e:
            print(json.dumps({"applied": done, **({"guided": guided} if guided else {}), "failed": m.ID, "error": f"{type(e).__name__}: {e}"}))
            return 1
        done.append(m.ID)
    print(json.dumps({"applied": done, **({"guided": guided} if guided else {})}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
