#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Per-version migrations of user data: list a project's pending ones, preview, apply in version order.

Registry: <plugin>/migrations/<version>_<slug>.py, id = file stem. Module contract: VERSION (dotted, = the file's prefix), SCOPE ("global" | "project" | "corpus"), SUMMARY (one line), WHILE_PENDING (one line: what is off or degraded in that root until it runs);
pending(root) -> bool = cheap state probe, no writes (state, not version: a project that skipped releases gets every step it lacks, in version order); plan(root) -> list of str = dry run;
apply(root) = does it, verifies, restores what it changed on failure and raises. root = the project dir for SCOPE project and corpus, the user's home for SCOPE global. SCOPE corpus = the project's docs layout: not listed, planned or applied where layout_on is false (no docs/.agent/.project-docs marker, or a `layout: off` line).
Optional KIND = "script" (default) | "guided": a guided migration is a PM playbook, not a script. It has PLAYBOOK (path relative to the plugin root, must exist) instead of apply(); pending and plan work as above; the runner's `apply` mutates nothing and reports the playbook path.
Optional OPTIONS = tuple of >= 2 one-line choices (e.g. full now / incremental / later): the notice relays them and the Manager picks one; the PM never picks for them.
Migrations are kept indefinitely: the probe is cheap, so no deletion release and no second notice path.
One plugin version runs for every project (no per-project pin) -> a declined migration leaves new code on old state: features that depend on one check its pending() state or a marker it writes, never the plugin version.

usage: migrate.py list [--project DIR] [--scope S] | list --record KEY [--project DIR] | plan ID|--all [--project DIR] [--scope S] | apply ID|--all [--project DIR] [--scope S] | decline ID [--project DIR]
  list: JSON array of pending migrations, version order: {id, version, scope, kind, summary, while_pending, options?}; past LIST_BOUND_S: stack on stderr, rc 1, no JSON
    --record KEY: also stores it for the session hooks in <state>/migrations.json: global = {checked: KEY, pending: [SCOPE global]}, and with --project projects[DIR] = the SCOPE project and corpus ones (corpus only where layout is on); no --project -> global only.
      KEY = the hooks' registry identity (lib/migrations.ts registryKey), stored as given; an entry's declined ids are kept across keys. Under the file's lock, atomic; any failure -> nothing written (the next session start retries)
  plan: JSON array of {id, pending, lines} (+ declined: true when the record marks it declined; lines still computed): ID alone, --all = every pending one; a corpus ID where layout is off -> []
  apply: every pending one up to ID (--all: all), version order, one at a time, each verified -> JSON {applied: [ids], skipped_declined?: [ids]} (the key only when something was skipped); a declined one is skipped unless it is the named ID (--all: every declined one is skipped); the named ID runs when declined and, once applied, drops its declined mark; a guided one is not run and not counted applied: {applied, guided: [{id, playbook: absolute path}]} (the PM follows the playbook, the manager approves per project);
    first failure -> that one restored by its apply, earlier ones stay applied, later ones not run: {applied, skipped_declined?, failed, error}, exit 1
    success (exit 0, nothing due included) -> the record's owed lists of the host and --project are rewritten from the registry (checked and declined stay; an entry never checked stays absent); record lock held past its wait -> {applied, error}, exit 1, a rerun writes it
  decline: ID, --project DIR (default: the current directory): adds ID to `declined` on its record entry (global, or projects[DIR] for a project or corpus ID) under the file's lock -> {declined: ID}; the session-start notice stops offering it, and apply skips it unless named (apply). Exit 2: ID missing or unknown; 1: the record lock held past its wait
--project defaults to the current directory (not with --record). --scope global|project|corpus: only that scope's migrations are listed, planned by --all or applied; project = project and corpus. Exit 2: unknown id or a malformed registry entry.
apply: a project or corpus migration is refused for a linked worktree (it writes the ledger and the main corpus: run it in the main checkout).

Reads: migrations/*.py, whatever each migration's pending/plan reads, docs/.agent/.project-docs (corpus gate)
Writes: apply: whatever the migration changes, then <state>/migrations.json on success; list --record and decline: <state>/migrations.json
Default: read-only
"""
import argparse, faulthandler, importlib.util, json, os, sys
from pathlib import Path

PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGISTRY = os.path.join(PLUGIN_ROOT, "migrations")
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts"))
import _paths  # noqa: E402  state root, read_json, write_json, locked: the one implementation
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "skills", "project-docs", "tools"))
import _project  # noqa: E402  layout_on: the corpus gate, one implementation
SCOPES = ("global", "project", "corpus")
SCOPE_FAMILY = {"global": ("global",), "project": ("project", "corpus"), "corpus": ("corpus",)}  # --scope project: every per-project migration
KINDS = ("script", "guided")
# list's whole-process deadline (req:357: a child git that never exits hung it for days). Measured 2026-12-17 on this host, alone:
# 2.8 s on this repo; 0.7-1.9 s on the 16 recorded project roots. x _paths.TEST_LOAD_FACTOR (loaded-host headroom, same as the test runners) = 42 s.
LIST_BOUND_S = 2.8 * _paths.TEST_LOAD_FACTOR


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


def eligible(m, project):
    """SCOPE corpus: the project's docs layout is on (layout_on: marker, no `layout: off`); a missing docs dir is off too."""
    return m.SCOPE != "corpus" or (project is not None and _project.layout_on(Path(project) / "docs"))


def due(m, project):
    """Listed, planned and applied: its root exists (global: always), it is eligible, and its probe says pending."""
    return (m.SCOPE == "global" or project is not None) and eligible(m, project) and m.pending(root_of(m, project))


def pending(mods, project):
    """project None: no project root, SCOPE project and corpus ones are not probed."""
    return [m for m in mods if due(m, project)]


def listing(mods, project):
    """pending(mods, project) as `list` prints it; the record stores the same rows."""
    return [{"id": m.ID, "version": m.VERSION, "scope": m.SCOPE, "kind": m.KIND, "summary": m.SUMMARY, "while_pending": m.WHILE_PENDING,
             **({"options": list(m.OPTIONS)} if m.OPTIONS else {})} for m in pending(mods, project)]


def _put(holder, slot, found, scopes, key):
    """holder[slot] gets pending = the `found` rows of `scopes`; other fields (declined) stay. key given: checked = key, entry created.
    key None (apply's refresh): only an entry that has a `checked` is rewritten, its checked kept (the key its list was computed under). -> whether set."""
    old = holder.get(slot) if isinstance(holder.get(slot), dict) else {}
    if key is None and "checked" not in old:
        return False
    ent = {**old, "pending": [f for f in found if f["scope"] in scopes]}
    if key is not None:
        ent["checked"] = key
    holder[slot] = ent
    return True


def _record_path():
    return os.path.join(_paths.state_root(), "migrations.json")


def _entry_slot(rec, scope, project):
    """-> (holder, slot) of the record entry for a migration of `scope` in `project`: global, or projects[project] for SCOPE project and corpus."""
    if scope == "global":
        return rec, "global"
    projects = rec.get("projects") if isinstance(rec.get("projects"), dict) else {}
    rec["projects"] = projects
    return projects, project


def declined_for(rec, m, project):
    """-> set of ids `declined` on m's record entry; no entry -> empty."""
    holder, slot = _entry_slot(rec, m.SCOPE, project)
    ent = holder.get(slot)
    ids = ent.get("declined") if isinstance(ent, dict) else None
    return set(ids) if isinstance(ids, list) else set()


def _undeclined(holder, slot, ids):
    """Drops ids from holder[slot].declined -> whether it changed."""
    ent = holder.get(slot)
    if not isinstance(ent, dict) or not isinstance(ent.get("declined"), list):
        return False
    kept = [x for x in ent["declined"] if x not in ids]
    if len(kept) == len(ent["declined"]):
        return False
    holder[slot] = {**ent, "declined": kept}
    return True


def record(project, found, key=None, cleared=()):
    """Writes `found` (listing rows) to <state>/migrations.json under the file's lock, atomic: global = SCOPE global rows, projects[project] = SCOPE project and corpus rows (project not None).
    key = the registry key (list --record); None = apply's refresh, see _put. cleared = ids whose declined mark goes in the same write (apply's named ID, once applied)."""
    path = _record_path()
    with _paths.locked(path):
        rec = _paths.read_json(path)
        wrote = _put(rec, "global", found, SCOPE_FAMILY["global"], key)
        undeclined = _undeclined(rec, "global", cleared)
        wrote = wrote or undeclined
        if project is not None:
            projects = rec.get("projects") if isinstance(rec.get("projects"), dict) else {}
            put = _put(projects, project, found, SCOPE_FAMILY["project"], key)
            undeclined = _undeclined(projects, project, cleared)
            if put or undeclined:
                rec["projects"] = projects
                wrote = True
        if wrote:
            _paths.write_json(path, rec)


def decline(project, mid, scope):
    """Adds mid to `declined` of its record entry (global; projects[project] for SCOPE project and corpus) under the lock. Other entry fields stay; an entry made here has no `checked`, so no notice until the next `list --record`."""
    path = _record_path()
    with _paths.locked(path):
        rec = _paths.read_json(path)
        holder, slot = _entry_slot(rec, scope, project)
        ent = holder.get(slot) if isinstance(holder.get(slot), dict) else {}
        ids = ent.get("declined") if isinstance(ent.get("declined"), list) else []
        holder[slot] = {**ent, "declined": ids if mid in ids else ids + [mid]}
        _paths.write_json(path, rec)


def _parser():
    ap = argparse.ArgumentParser(description="per-version migrations of user data")
    ap.add_argument("cmd", choices=("list", "plan", "apply", "decline"))
    ap.add_argument("id", nargs="?")
    ap.add_argument("--all", action="store_true", help="plan/apply: every pending migration")
    ap.add_argument("--project", help="default: the current directory; with --record: none (global ones only)")
    ap.add_argument("--scope", choices=SCOPES, help="only that scope's migrations; project = project and corpus")
    ap.add_argument("--record", metavar="KEY", help="list: store the result in <state>/migrations.json for the session hooks")
    return ap


def main(argv=None):
    ap = _parser()
    a = ap.parse_args(argv)
    if a.cmd == "list":  # a blocked probe (any child, any cause) ends here: stack on stderr, exit 1. Not for apply: a hard exit skips its restore
        faulthandler.dump_traceback_later(LIST_BOUND_S, exit=True)
    try:
        return _run(ap, a)
    finally:
        faulthandler.cancel_dump_traceback_later()


def _run(ap, a):
    if a.record and a.scope:
        ap.error("--record stores both scopes: no --scope")
    project = os.path.abspath(a.project or os.getcwd()) if a.project or not a.record else None
    try:
        mods = load()
    except (ValueError, SyntaxError, ImportError) as e:
        print(json.dumps({"error": str(e)}))
        return 2
    chosen = [m for m in mods if a.scope is None or m.SCOPE in SCOPE_FAMILY[a.scope]]
    if a.cmd == "list":
        found = listing(chosen, project)
        if a.record:
            record(project, found, a.record)
        print(json.dumps(found))
        return 0
    byid = {m.ID: m for m in mods}
    if a.cmd == "decline":
        if not a.id or a.all or a.scope or a.record:
            print(json.dumps({"error": "decline takes one ID and --project DIR"}))
            return 2
        if a.id not in byid:
            print(json.dumps({"error": f"unknown migration {a.id!r}", "known": list(byid)}))
            return 2
        try:
            decline(project, a.id, byid[a.id].SCOPE)
        except TimeoutError as e:
            print(json.dumps({"error": f"record locked: {e}"}))
            return 1
        print(json.dumps({"declined": a.id}))
        return 0
    if a.all == bool(a.id):
        print(json.dumps({"error": "give ID or --all"}))
        return 2
    if a.id and a.id not in byid:
        print(json.dumps({"error": f"unknown migration {a.id!r}", "known": list(byid)}))
        return 2
    if a.cmd == "plan":
        rec = _paths.read_json(_record_path())
        sel = pending(chosen, project) if a.all else [m for m in [byid[a.id]] if eligible(m, project)]
        print(json.dumps([{"id": m.ID, "pending": bool(m.pending(root_of(m, project))), "lines": list(m.plan(root_of(m, project))), **({"declined": True} if m.ID in declined_for(rec, m, project) else {})} for m in sel]))
        return 0
    # apply: due ones up to and including the target (--all: every one), in version order; each is probed when reached, so a step can open a later corpus one in the same run; a step whose probe still says pending afterwards failed
    # declined ones are skipped unless named: naming one is the manager applying it after all, and its mark goes once it applied
    t = byid[a.id] if a.id else None
    rec = _paths.read_json(_record_path())
    done, guided, skipped = [], [], []
    for m in chosen:
        if t is not None and (_vkey(m.VERSION), m.ID) > (_vkey(t.VERSION), t.ID):
            break
        if not due(m, project):
            continue
        if m.ID in declined_for(rec, m, project) and m.ID != a.id:
            skipped.append(m.ID)
            continue
        r = root_of(m, project)
        if m.SCOPE != "global" and _project.project_state_root(Path(project)) != Path(project):
            print(json.dumps({"applied": done, "failed": m.ID, "error": "project migrations write the ledger and the main corpus: run in the main checkout, not a linked worktree"}))
            return 1
        if m.KIND == "guided":  # a playbook the PM runs with the manager's approval: nothing to execute or verify here
            guided.append({"id": m.ID, "playbook": playbook_path(m)})
            continue
        try:
            m.apply(r)
            if m.pending(r):
                raise RuntimeError("still pending after apply")
        except Exception as e:
            print(json.dumps({"applied": done, **({"guided": guided} if guided else {}), **({"skipped_declined": skipped} if skipped else {}), "failed": m.ID, "error": f"{type(e).__name__}: {e}"}))
            return 1
        done.append(m.ID)
    out = {"applied": done, **({"guided": guided} if guided else {}), **({"skipped_declined": skipped} if skipped else {})}
    try:
        record(project, listing(mods, project), cleared=[a.id] if a.id in done else [])  # the applied ones are no longer owed; checked and declined stay, except the named one just applied
    except TimeoutError as e:
        print(json.dumps({**out, "error": f"record locked: {e}"}))
        return 1
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
