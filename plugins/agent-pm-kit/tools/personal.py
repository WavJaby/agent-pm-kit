#!/usr/bin/env python
"""Personal memory store: validate entries, generate the index, import an entry, report the bound.

Store: <state>/personal/ (rule personal-memory.md).

Store: entries/<slug>.md, one fact each, frontmatter name (= slug = file name), description (one line), type (user | feedback | tool | reference); feedback and tool bodies hold `Why:` and `How to apply:`.
setup.py apply creates the store when absent (init_store: entries/, header-only INDEX.md, a local git repo) and never writes into an existing one.
index/INDEX.md is generated only here: one line per entry `<slug> [type] -- description`, sorted by slug; never edited by hand.
`check`: validates every entry -> JSON {entries, problems: [{file, problem}]}; rc 1 on a problem. Read-only.
`sync`: check, then the bound (at most 100 entries, INDEX.md at most 12,000 B), then writes INDEX.md when changed and regenerates each Codex AGENTS.override.md that setup wrote
  (setup.py codex_override, the rule set setup.json records for codex); a problem or a bound breach -> rc 1, nothing written. A store that is a git repo gets one commit of its changes.
`import FILE --type T [--slug S]`: writes FILE (a Claude auto-memory file or any markdown with frontmatter) as entries/<slug>.md with type T, then sync. Slug: --slug, else FILE's name field, else its stem.
  An existing entry is never overwritten (rc 1); an invalid result is removed again (rc 1).
`bound`: JSON {entries, bytes, max_entries, max_bytes, over}; read-only.
Reads: <state>/personal/entries/*.md, <state>/setup.json (codex rule set), every Codex home's AGENTS.md + AGENTS.override.md, <state>/rules
Default: mutating
"""
import argparse, json, os, re, shutil, subprocess, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _paths import personal_index
import setup  # codex_homes, codex_override, ours_head, platforms_record, write_if_changed: one override writer for setup and sync

TYPES = ("user", "feedback", "tool", "reference")
NEEDS_WHY = ("feedback", "tool")  # rule: these add Why: + How to apply:
MAX_ENTRIES = 100  # rule bound: ~25 tokens/line -> ~3k tokens per session (plan I8b "Size")
MAX_BYTES = 12000  # half of Antigravity's per-file cap setup.AGY_MAX (24,000 B): the index rides in a rule file there
SLUG = re.compile(r"[a-z0-9][a-z0-9-]*\Z")
HEAD = setup.PERSONAL_HEAD  # one literal: setup seeds an empty store's INDEX.md with it


def store():
    return os.path.dirname(os.path.dirname(personal_index()))


def entries_dir():
    return os.path.join(store(), "entries")


def _unquote(v):
    """YAML quoted scalar -> its text (Claude auto-memory writes `description: "..."`); plain -> as is."""
    if len(v) >= 2 and v[0] == v[-1] == '"':
        try:
            return json.loads(v)  # YAML double-quoted escapes used here (\" \\ \n) = JSON's
        except ValueError:
            return v[1:-1]
    if len(v) >= 2 and v[0] == v[-1] == "'":
        return v[1:-1].replace("''", "'")
    return v


def frontmatter(text):
    """-> ({key: value}, body). Flat `key: value` lines; an indented `type:` under `metadata:` (Claude auto-memory form) counts as type. No frontmatter -> ({}, text)."""
    text = text.replace("\r\n", "\n")
    m = re.match(r"---\n(.*?)\n---\n?(.*)\Z", text, re.S)
    if not m:
        return {}, text
    out = {}
    for line in m.group(1).split("\n"):
        k, sep, v = line.strip().partition(":")
        if sep and (not line[:1].isspace() or k == "type"):
            out.setdefault(k.strip(), _unquote(v.strip()))
        elif not (sep and line[:1].isspace()):  # neither key nor nested key: a value wrapped over lines
            out.setdefault("<continuation line>", line)
    return out, m.group(2)


def validate(path):
    """-> [problem] of one entry file."""
    fm, body = frontmatter(open(path, encoding="utf-8").read())
    stem, out = os.path.basename(path)[:-3], []
    if not SLUG.match(stem):
        out.append(f"file name {stem!r} is no slug (a-z, 0-9, -)")
    if fm.get("name") != stem:
        out.append(f"name {fm.get('name')!r} != file name {stem!r}")
    if not fm.get("description"):
        out.append("description missing or empty")  # frontmatter() reads one line per key: a wrapped description leaves a stray line, caught below
    if fm.get("type") not in TYPES:
        out.append(f"type {fm.get('type')!r} not in {'/'.join(TYPES)}")
    stray = set(fm) - {"name", "description", "type", "metadata"}
    if stray:
        out.append(f"unknown frontmatter keys {sorted(stray)} (a description over two lines?)")
    if not body.strip():
        out.append("empty body")
    if fm.get("type") in NEEDS_WHY and not ("Why:" in body and "How to apply:" in body):
        out.append(f"type {fm.get('type')} needs Why: and How to apply: lines")
    return out


def load():
    """-> (rows [(slug, type, description)], problems [{file, problem}])."""
    d, rows, problems = entries_dir(), [], []
    names = sorted(n for n in os.listdir(d) if n.endswith(".md")) if os.path.isdir(d) else []
    for n in names:
        p = os.path.join(d, n)
        bad = validate(p)
        problems += [{"file": p, "problem": b} for b in bad]
        if not bad:
            fm, _ = frontmatter(open(p, encoding="utf-8").read())
            rows.append((fm["name"], fm["type"], fm["description"]))
    return rows, problems


def index_text(rows):
    return HEAD + "".join(f"{s} [{t}] -- {d}\n" for s, t, d in rows)


def bound(rows):
    data = index_text(rows).encode("utf-8")
    return {"entries": len(rows), "bytes": len(data), "max_entries": MAX_ENTRIES, "max_bytes": MAX_BYTES, "over": len(rows) > MAX_ENTRIES or len(data) > MAX_BYTES}


def codex_sync(delivered=None):
    """Regenerates each Codex override setup wrote (header ours) and records its inputs_sha; caller holds setup.json's lock -> [written path]. delivered = setup.shared_delivered of the caller (None: this module's own view, the store's index command).
    Declined or never set up (no codex rules record) -> none."""
    rec = setup.platforms_record().get("codex") or {}
    rules = rec.get("rules")
    if not isinstance(rules, list):
        return []
    if delivered is None:
        delivered = setup.shared_delivered(setup.recorded_modules())
    out, homes = [], dict(rec.get("homes") or {})
    found = {setup.canon(h): h for h in [*homes, *setup.codex_homes()]}  # recorded too: a CODEX_HOME unset in this session must not stay stale
    for h in found.values():
        agents, ovr, _ = setup.codex_paths(h)
        if setup.ours_head(ovr, setup.OVR_HEAD) != "ours":
            continue
        digest = setup.codex_inputs_sha(h)  # before the reads
        if setup.write_if_changed(ovr, setup.codex_override(agents, delivered)):
            out.append(ovr)
        homes[setup.canon(h)] = {"inputs_sha": digest}
    if homes != (rec.get("homes") or {}):
        setup.write_record(setup.with_platform(setup.setup_record(), "codex", {**rec, "homes": homes}))
    return out


def git_commit(msg):
    """Store is a local git repo (setup creates it) -> commit every change; plain dir -> nothing. -> commit made."""
    if not os.path.isdir(os.path.join(store(), ".git")):
        return False
    g = lambda *a: subprocess.run(["git", "-C", store(), *a], capture_output=True, text=True)
    g("add", "-A")
    if g("diff", "--cached", "--quiet").returncode == 0:
        return False
    r = g("-c", "user.name=personal.py", "-c", "user.email=personal@localhost", "commit", "-q", "-m", msg)
    if r.returncode:
        raise SystemExit(f"personal.py: git commit in {store()} failed: {r.stderr.strip()}")
    return True


def init_store():
    """Creates <store>: entries/, index/INDEX.md (header only), a local git repo (D4: undo + history for a hand-edited store) with one commit. -> True when created.
    Anything already at <store> -> False, nothing written: setup never writes into an existing store."""
    if os.path.lexists(store()):
        return False
    os.makedirs(entries_dir())
    setup.write_if_changed(personal_index(), index_text([]).encode("utf-8"))
    if shutil.which("git"):
        subprocess.run(["git", "init", "-q", store()], check=True, capture_output=True)
        git_commit("init")
    return True


def index_plan():
    """Validate entries and the bound, then return (report, index bytes or None)."""
    rows, problems = load()
    b = bound(rows)
    return {"problems": problems, "bound": b, "written": []}, None if problems or b["over"] else index_text(rows).encode("utf-8")


def index_update():
    """Validate entries and regenerate the index without touching the platform files or git."""
    out, data = index_plan()
    if data is None:
        return out, 1
    if setup.write_if_changed(personal_index(), data):
        out["written"].append(personal_index())
    return out, 0


def sync(msg="sync"):
    with setup.locked(os.path.join(setup.state_root(), "setup.json")):
        out, rc = index_update()
        if not rc:
            out["written"] += codex_sync()
            out["committed"] = git_commit(msg)
        return out, rc


def write_entry(src, typ, slug=None):
    """FILE -> entries/<slug>.md with type typ, no sync. -> (path, None) or (None, error dict); an existing entry is never overwritten, an invalid result is removed."""
    fm, body = frontmatter(open(src, encoding="utf-8").read())
    slug = slug or fm.get("name") or os.path.splitext(os.path.basename(src))[0]
    dst = os.path.join(entries_dir(), f"{slug}.md")
    if os.path.exists(dst):
        return None, {"error": f"{dst} exists: never overwritten; update it by hand, then sync"}
    os.makedirs(entries_dir(), exist_ok=True)
    with open(dst, "w", encoding="utf-8", newline="\n") as f:
        f.write(f"---\nname: {slug}\ndescription: {fm.get('description', '')}\ntype: {typ}\n---\n\n{body.strip()}\n")
    bad = validate(dst)
    if bad:
        os.remove(dst)
        return None, {"error": f"invalid entry {slug}, not written", "problems": bad}
    return dst, None


def do_import(src, typ, slug=None):
    dst, err = write_entry(src, typ, slug)
    if err:
        return err, 1
    slug = os.path.splitext(os.path.basename(dst))[0]
    out, rc = sync(f"import {slug}")
    if rc:
        os.remove(dst)
        return {"error": "sync refused, entry removed again", **out}, 1
    return {"imported": dst, **out}, 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    sub.add_parser("check", help="validate every entry; read-only")
    sub.add_parser("sync", help="validate, bound, regenerate INDEX.md and Codex overrides")
    sub.add_parser("bound", help="entry count and index bytes against the bound; read-only")
    im = sub.add_parser("import", help="write FILE as a store entry, then sync")
    im.add_argument("file")
    im.add_argument("--type", required=True, choices=TYPES)
    im.add_argument("--slug")
    a = ap.parse_args()
    if a.cmd in ("sync", "import"):
        setup.refuse_old()  # sync regenerates the Codex override from <state>/rules
    if a.cmd == "check":
        rows, problems = load()
        out, rc = {"entries": len(rows), "problems": problems}, 1 if problems else 0
    elif a.cmd == "sync":
        out, rc = sync()
    elif a.cmd == "bound":
        out, rc = bound(load()[0]), 0
    elif a.cmd == "import":
        out, rc = do_import(a.file, a.type, a.slug)
    else:
        ap.print_help()
        return 2
    print(json.dumps(out, indent=1))
    return rc


if __name__ == "__main__":
    sys.exit(main())
