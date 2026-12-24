#!/usr/bin/env python
"""Personal memory store: validate entries, generate the index, import an entry, report the bound.

Store: <state>/personal/ (rule personal-memory.md).

Store: entries/<slug>.md, one fact each, frontmatter name (= slug = file name), description (one line), type (user | feedback | tool | reference); feedback and tool bodies hold `Why:` and `How to apply:`.
setup.py apply creates the store when absent (init_store: entries/, header-only INDEX.md, a local git repo) and never writes into an existing one.
index/INDEX.md is generated only here: one line per entry `<slug> [type] -- description`, sorted by slug; never edited by hand.
`check`: validates every entry -> JSON {entries, problems: [{file, problem}]}; rc 1 on a problem. Read-only.
`sync`: check, then the bound (at most 100 entries, INDEX.md at most 12,000 B), then writes INDEX.md when changed and regenerates each Codex AGENTS.override.md that setup wrote
  (setup.py codex_override, the rule set setup.json records for codex); a problem or a bound breach -> rc 1, nothing written. A store that is a git repo gets one commit of its changes.
  While the rules split is pending, sync writes the index and leaves the Codex override for the migration.
`import FILE --type T [--slug S]`: writes FILE (a Claude auto-memory file or any markdown with frontmatter) as entries/<slug>.md with type T, then sync. Slug: --slug, else FILE's name field, else its stem.
  An existing entry is never overwritten (rc 1); an invalid result is removed again (rc 1).
`bound`: JSON {entries, bytes, max_entries, max_bytes, over}; read-only.
`migrate plan`: platform memory not yet migrated: unique entries under every <config>/projects/*/memory/*.md (MEMORY.md excluded; mirrored config dirs deduped by content hash), each {hash, sources, project, root
  (cwd of the project's transcripts), name, type, description, proposed {home, type}} + counts; proposal: Claude `project` -> that project's docs/.agent/report/ (the inbox), else store, a tool-ish description -> type tool. Read-only.
`migrate apply FILE`: FILE = the classification the manager saw, JSON {hash: {home: store|project|skip|defer, type (store), slug?, one_line?, root?}}; every pending hash must be classified, else refused, nothing written.
  store -> entries/<slug> (import form), one sync; project -> <root>/docs/.agent/report/R<n>.md (one_line, `## R<n>` heading: an inbox finding the PM homes later by project-docs "Where a fact goes"); skip -> ledger only;
  defer -> nothing (stays pending, `migrate plan` keeps listing it): a file may decide some hashes now and apply the rest.
  Ledger <store>/migrated.json: a rerun skips what it lists (no-op). Sources are never touched. Failure -> this run's files removed, rc 1. Verify: re-lists, rc 1 if anything but the deferred stays pending.
Reads: <state>/personal/entries/*.md, <config>/projects/*/memory/*.md + *.jsonl (migrate), <state>/setup.json (codex rule set), every Codex home's AGENTS.md + AGENTS.override.md, <state>/rules
Default: mutating
"""
import argparse, datetime, hashlib, json, os, re, shutil, subprocess, sys, tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "skills", "delegation-orchestrator", "scripts"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _paths import personal_index, state_root
import setup  # codex_homes, codex_override, ours_head, platforms_record, write_if_changed: one override writer for setup and sync
import migrate  # record(): the one writer of migrations.json, shared with migrate.py apply's refresh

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
            rec = setup.setup_record()
            if setup.split_pending(rec):
                if ((rec.get("platforms") or {}).get("codex") or {}).get("choice") == "import":
                    out["notice"] = f"Codex override refresh waits for migration {setup.SPLIT_MIGRATION}."
            else:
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


# ---- migration of platform memory (Claude Code auto-memory) into its homes: the store or a project's docs/.agent/report/ inbox
HOMES = ("store", "project", "skip", "defer")  # skip = the PM judged it not worth keeping (duplicate in other words, stale, secret); defer = not decided yet, stays pending (req:108)
TOOL_WORDS = re.compile(r"\b(tool|cli|hook|harness|shell|powershell|pwsh|bash|wsl|git|npm|uv|python|node|windows|codex|antigravity|agy|sandbox|junction|symlink|path)\b", re.I)  # a proposal only; the PM decides
ONE_LINE_MAX_WORDS = 15  # project-docs _project.ONE_LINE_MAX_WORDS: docs_frontmatter refuses longer


def ledger_path():
    """<store>/migrated.json {hash: {home, path?}}: what apply already did; in the store's git, so its history shows each run."""
    return os.path.join(store(), "migrated.json")


def read_ledger():
    try:
        return json.load(open(ledger_path(), encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def project_cwd(pdir):
    """-> the project root a Claude project dir stands for: `cwd` of its first session transcript line holding one (the dir name maps every non-alphanumeric char to '-', not reversible); None when no transcript has it."""
    for n in sorted(os.listdir(pdir)):
        if not n.endswith(".jsonl"):
            continue
        try:
            with open(os.path.join(pdir, n), encoding="utf-8") as f:
                for _, line in zip(range(50), f):
                    try:
                        cwd = json.loads(line).get("cwd")
                    except (ValueError, AttributeError):
                        continue
                    if isinstance(cwd, str) and cwd:
                        return cwd
        except OSError:
            continue
    return None


def platform_entries(home=None):
    """-> unique entries under every <config>/projects/*/memory/*.md (MEMORY.md excluded: a hand-kept index), deduped by content hash (mirrored config dirs hold copies), sorted by (project, name).
    Each: {hash, sources, project, root, name, type, description, proposed: {home, type}}. Read-only."""
    from _paths import config_dirs
    by = {}
    for cfg in config_dirs(home or os.path.expanduser("~")):
        pr = os.path.join(cfg, "projects")
        for key in sorted(os.listdir(pr)) if os.path.isdir(pr) else []:
            md = os.path.join(pr, key, "memory")
            for n in sorted(os.listdir(md)) if os.path.isdir(md) else []:
                p = os.path.join(md, n)
                if not n.endswith(".md") or n == "MEMORY.md" or not os.path.isfile(p):
                    continue
                text = open(p, encoding="utf-8").read().replace("\r\n", "\n")
                h = hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]
                if h in by:
                    by[h]["sources"].append(p)
                    continue
                fm, _ = frontmatter(text)
                typ = fm.get("type", "")
                desc = fm.get("description", "")
                home_ = "project" if typ == "project" else "store"
                ptype = None if home_ == "project" else ("tool" if typ != "user" and TOOL_WORDS.search(desc) else typ if typ in TYPES else "feedback")
                by[h] = {"hash": h, "sources": [p], "project": key, "root": project_cwd(os.path.join(pr, key)), "name": fm.get("name") or n[:-3], "type": typ,
                         "description": desc, "proposed": {"home": home_, "type": ptype}}
    return sorted(by.values(), key=lambda e: (e["project"], e["name"], e["hash"]))


def has_pending_migration(home=None):
    """True when any <config>/projects/*/memory/*.md (excluding MEMORY.md) has a content hash not in the ledger; stops at the first hit and skips project_cwd / frontmatter."""
    from _paths import config_dirs
    led = read_ledger()
    for cfg in config_dirs(home or os.path.expanduser("~")):
        pr = os.path.join(cfg, "projects")
        for key in sorted(os.listdir(pr)) if os.path.isdir(pr) else []:
            md = os.path.join(pr, key, "memory")
            for n in sorted(os.listdir(md)) if os.path.isdir(md) else []:
                p = os.path.join(md, n)
                if not n.endswith(".md") or n == "MEMORY.md" or not os.path.isfile(p):
                    continue
                text = open(p, encoding="utf-8").read().replace("\r\n", "\n")
                if hashlib.sha256(text.encode("utf-8")).hexdigest()[:12] not in led:
                    return True
    return False


def migrate_plan(home=None):
    """-> {entries: [pending ones], done, counts}: pending = not in the ledger."""
    led = read_ledger()
    es = platform_entries(home)
    todo = [e for e in es if e["hash"] not in led]
    counts = {"unique": len(es), "files": sum(len(e["sources"]) for e in es), "done": len(es) - len(todo), "pending": len(todo)}
    for k in ("user", "feedback", "reference", "project"):
        counts[f"type_{k}"] = sum(e["type"] == k for e in todo)
    for k in ("store", "project"):
        counts[f"proposed_{k}"] = sum(e["proposed"]["home"] == k for e in todo)
    counts["proposed_tool"] = sum(e["proposed"]["type"] == "tool" for e in todo)
    return {"entries": todo, "counts": counts}


def next_report_ids(rdir, n):
    """-> n fresh R<k> ids after the highest under rdir and its archive mirror (an archived R keeps its id)."""
    dirs = (rdir, os.path.join(os.path.dirname(rdir), "archive", "report"))
    ks = [int(m.group(1)) for d in dirs for f in (os.listdir(d) if os.path.isdir(d) else []) for m in [re.match(r"R(\d+)\.md\Z", f)] if m]
    top = max(ks, default=0)
    return [f"R{top + i}" for i in range(1, n + 1)]


def migrate_apply(cls_file, home=None):
    """Classification {hash: {home, type?, slug?, one_line?, root?}} -> store entries (one sync), project memory copies, ledger. Preflight refuses before any write; a later failure removes what this run wrote.
    Sources are never touched (setup.py `memory delete` archives / switches off). -> (out, rc)."""
    try:
        cls = json.load(open(cls_file, encoding="utf-8"))
    except (OSError, ValueError) as ex:
        return {"error": f"classification file unreadable: {ex}"}, 1
    if not os.path.isdir(entries_dir()):
        return {"error": f"no store at {store()}: run setup (apply --choice import) first"}, 1
    todo = migrate_plan(home)["entries"]
    if not todo:
        return {"written": [], "skipped": 0, "deferred": 0, "verify": {"pending": 0}}, 0
    problems, slugs, plans = [], set(), []
    for e in todo:
        c = cls.get(e["hash"]) if isinstance(cls, dict) else None
        where = f"{e['hash']} ({e['project']}/{e['name']})"
        if not isinstance(c, dict) or c.get("home") not in HOMES:
            problems.append(f"{where}: no classification with home in {HOMES}")
            continue
        if c["home"] == "store":
            slug = c.get("slug") or e["name"]
            if c.get("type") not in TYPES:
                problems.append(f"{where}: store needs type in {TYPES}")
            elif not SLUG.match(slug) or slug in slugs or os.path.exists(os.path.join(entries_dir(), f"{slug}.md")):
                problems.append(f"{where}: slug {slug!r} invalid, taken by another entry of this run, or already in the store: give `slug`")
            slugs.add(slug)
            plans.append((e, c, slug))
        elif c["home"] == "project":
            root, one = c.get("root") or e["root"], c.get("one_line") or e["description"]
            if not root or not os.path.isdir(os.path.join(root, "docs", ".agent")):
                problems.append(f"{where}: project root {root!r} has no docs/.agent: give `root` or adopt project-docs there first")
            elif not one or len(one.split()) > ONE_LINE_MAX_WORDS or "\n" in one:
                problems.append(f"{where}: one_line empty or over {ONE_LINE_MAX_WORDS} words: give `one_line`")
            plans.append((e, c, root))
        elif c["home"] == "skip":
            plans.append((e, c, None))
    if problems:
        return {"error": "classification refused, nothing written", "problems": problems}, 1
    written, led, today = [], read_ledger(), datetime.date.today().isoformat()
    try:
        ids = {}
        for e, c, x in plans:
            if c["home"] == "store":
                dst, err = write_entry(e["sources"][0], c["type"], x)
                if err:
                    raise RuntimeError(json.dumps(err))
                written.append(dst)
                led[e["hash"]] = {"home": "store", "path": dst}
            elif c["home"] == "project":
                mdir = os.path.join(x, "docs", ".agent", "report")
                os.makedirs(mdir, exist_ok=True)
                ids.setdefault(mdir, iter(next_report_ids(mdir, len(plans))))
                mid = next(ids[mdir])
                _, body = frontmatter(open(e["sources"][0], encoding="utf-8").read())
                one = c.get("one_line") or e["description"]
                dst = os.path.join(mdir, f"{mid}.md")
                with open(dst, "x", encoding="utf-8", newline="\n") as f:
                    f.write(f"---\none_line: {one}\n---\n\n## {mid} {one}\n\n{body.strip()}\n\nSource: Claude Code auto-memory `{e['name']}`, migrated {today}.\n")
                written.append(dst)
                led[e["hash"]] = {"home": "project", "path": dst}
            else:
                led[e["hash"]] = {"home": "skip"}
        with open(ledger_path(), "w", encoding="utf-8", newline="\n") as f:
            json.dump(led, f, indent=1, sort_keys=True)
            f.write("\n")
        out, rc = sync("migrate platform memory")
        if rc:
            raise RuntimeError(json.dumps({"error": "sync refused", **out})[:2000])
    except BaseException as ex:
        for p in written:
            if os.path.exists(p):
                os.remove(p)
        led = {k: v for k, v in led.items() if k not in {e["hash"] for e, _, _ in plans}}
        with open(ledger_path(), "w", encoding="utf-8", newline="\n") as f:
            json.dump(led, f, indent=1, sort_keys=True)
            f.write("\n")
        return {"error": f"apply failed, this run's files removed: {ex}"}, 1
    deferred = {e["hash"] for e in todo if isinstance(cls, dict) and (cls.get(e["hash"]) or {}).get("home") == "defer"}
    left = migrate_plan(home)["counts"]["pending"]
    mdirs = sorted({os.path.dirname(p) for p in written if not p.startswith(entries_dir())})
    return {"written": written, "skipped": sum(c["home"] == "skip" for _, c, _ in plans), "deferred": len(deferred), "readme_dirs": mdirs, "sync": out,
            "verify": {"pending": left}}, 1 if left > len(deferred) else 0


def selftest():
    """Temp HOME per case, each run as a subprocess: never the real store."""
    fails = []

    def ok(cond, msg):
        if not cond:
            fails.append(msg)
            print(f"FAIL {msg}")

    def run(home, *args, rc=0):
        env = {k: v for k, v in os.environ.items() if k != "CODEX_HOME"}
        env.update(HOME=home, USERPROFILE=home)
        r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), *args], env=env, capture_output=True, text=True, encoding="utf-8")
        ok(r.returncode == rc, f"{args}: rc {r.returncode} != {rc}: {(r.stdout + r.stderr).strip()[-300:]}")
        try:
            return json.loads(r.stdout)
        except ValueError:
            return {}

    def entry(home, slug, typ="user", desc="d", body="fact", name=None, extra=""):
        p = os.path.join(home, ".agent-pm-kit", "personal", "entries", f"{slug}.md")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(f"---\nname: {name or slug}\ndescription: {desc}\ntype: {typ}\n{extra}---\n\n{body}\n")
        return p

    for raw, want in (('"a \\"b\\" `c`"', 'a "b" `c`'), ("'it''s'", "it's"), ("plain: x", "plain: x")):
        got = frontmatter(f"---\ndescription: {raw}\n---\n")[0].get("description")
        ok(got == want, f"unquote {raw!r}: {got!r} != {want!r}")

    def index(home):
        p = os.path.join(home, ".agent-pm-kit", "personal", "index", "INDEX.md")
        return open(p, encoding="utf-8").read() if os.path.isfile(p) else None

    tmp = tempfile.mkdtemp()
    try:
        # valid store -> generated index, sorted, one line per entry
        h = os.path.join(tmp, "ok")
        entry(h, "zeta", "reference", "where dashboards live")
        entry(h, "alpha", "tool", "uv trap", "x\nWhy: cost a cycle\nHow to apply: before uv run -> pin")
        run(h, "sync")
        ok(index(h) == HEAD + "alpha [tool] -- uv trap\nzeta [reference] -- where dashboards live\n", f"index text: {index(h)!r}")
        ok(run(h, "check").get("problems") == [], "check on a valid store reports problems")

        # each invalid frontmatter -> sync rc 1, index untouched
        bad = {"name-mismatch": dict(name="other"), "bad-type": dict(typ="project"), "no-desc": dict(desc=""), "no-why": dict(typ="feedback"),
               "wrapped-desc": dict(desc="first\n  second"), "Upper": {}, "empty-body": dict(body="")}
        for slug, kw in bad.items():
            hb = os.path.join(tmp, "bad-" + slug.lower())
            entry(hb, "fine")
            run(hb, "sync")
            before = index(hb)
            p = entry(hb, slug, **kw)
            out = run(hb, "sync", rc=1)
            ok([x["file"] for x in out.get("problems", [])][:1] == [p] and index(hb) == before, f"invalid {slug}: {out!r:.300}")
            run(hb, "check", rc=1)

        # bound: entry count and bytes, refused before any write
        hc = os.path.join(tmp, "count")
        for i in range(MAX_ENTRIES):
            entry(hc, f"e{i:03d}")
        run(hc, "sync")
        entry(hc, "e999")
        out = run(hc, "sync", rc=1)
        ok(out.get("bound", {}).get("over") and "e999" not in (index(hc) or ""), f"bound entries: {out.get('bound')}")
        hy = os.path.join(tmp, "bytes")
        entry(hy, "big", desc="x" * (MAX_BYTES - len(HEAD) - 10))
        out = run(hy, "sync", rc=1)
        ok(out.get("bound", {}).get("over") and index(hy) is None, f"bound bytes: {out.get('bound')}")
        b = run(hy, "bound")
        ok(b.get("over") is True and b.get("bytes", 0) > MAX_BYTES, f"bound report: {b}")

        # Codex override: ours regenerated with the index tail, foreign one untouched, AGENTS.md never written
        hx = os.path.join(tmp, "codex")
        st = os.path.join(hx, ".agent-pm-kit")
        os.makedirs(os.path.join(st, "rules", "shared"))
        with open(os.path.join(st, "rules", "shared", "git.md"), "w", encoding="utf-8") as f:
            f.write("# Git\n\n- rule\n")
        with open(os.path.join(st, "setup.json"), "w", encoding="utf-8") as f:
            json.dump({"platforms": {"codex": {"choice": "import", "rules": ["shared/git"]}}}, f)
        mine, other = os.path.join(hx, ".codex"), os.path.join(hx, ".codex-b")
        for d, head in ((mine, setup.OVR_HEAD), (other, "# my own override")):
            os.makedirs(d)
            open(os.path.join(d, "config.toml"), "w").close()
            with open(os.path.join(d, "AGENTS.md"), "w", encoding="utf-8") as f:
                f.write("my agents\n")
            with open(os.path.join(d, "AGENTS.override.md"), "w", encoding="utf-8") as f:
                f.write(head + "\nold\n")
        entry(hx, "who", "user", "the manager")
        out = run(hx, "sync")
        got = open(os.path.join(mine, "AGENTS.override.md"), encoding="utf-8").read()
        want = f"{setup.OVR_HEAD}\n\nmy agents\n\n# Git\n\n- rule\n\n{HEAD}who [user] -- the manager\n"
        ok(got == want, f"codex override: {got!r:.400}")
        ok(open(os.path.join(other, "AGENTS.override.md"), encoding="utf-8").read() == "# my own override\nold\n", "foreign override written")
        ok(open(os.path.join(mine, "AGENTS.md"), encoding="utf-8").read() == "my agents\n", "AGENTS.md written")
        ok(run(hx, "sync").get("written") == [], "second sync wrote again")

        # import: type set, store entry never overwritten, invalid import leaves nothing; git store gets a commit
        hi = os.path.join(tmp, "import")
        src = os.path.join(tmp, "claude-mem.md")
        with open(src, "w", encoding="utf-8") as f:
            f.write("---\nname: role\ndescription: manager is a PM\nmetadata:\n  type: user\n---\n\nBody.\n")
        p = os.path.join(hi, ".agent-pm-kit", "personal", "entries", "role.md")
        os.makedirs(os.path.dirname(p))
        git = shutil.which("git")
        if git:
            subprocess.run([git, "init", "-q", os.path.dirname(os.path.dirname(p))], check=True)
        out = run(hi, "import", src, "--type", "user")
        ok(out.get("imported") == p and "role [user] -- manager is a PM" in (index(hi) or ""), f"import: {out!r:.300}")
        ok(not git or out.get("committed") is True, f"git store not committed: {out!r:.200}")
        before = open(p, "rb").read()
        run(hi, "import", src, "--type", "reference", rc=1)
        ok(open(p, "rb").read() == before, "import overwrote an existing entry")
        run(hi, "import", src, "--type", "feedback", "--slug", "role-fb", rc=1)  # feedback without Why: -> refused
        ok(not os.path.exists(p.replace("role.md", "role-fb.md")), "invalid import left a file")

        # import whose sync the bound refuses: the entry goes again, index unchanged
        hf = os.path.join(tmp, "import-full")
        for i in range(MAX_ENTRIES):
            entry(hf, f"e{i:03d}")
        run(hf, "sync")
        before = index(hf)
        out = run(hf, "import", src, "--type", "user", rc=1)
        ok(out.get("error") == "sync refused, entry removed again" and out.get("bound", {}).get("entries") == MAX_ENTRIES + 1, f"import over bound: {out!r:.300}")
        ok(not os.path.exists(os.path.join(hf, ".agent-pm-kit", "personal", "entries", "role.md")) and index(hf) == before, "import over bound: entry left or index changed")
        # migrate: two mirrored config dirs -> one entry per content; classification refused when missing; store + project + skip; rerun no-op
        hm = os.path.join(tmp, "migrate")
        proj = os.path.join(tmp, "proj")
        os.makedirs(os.path.join(proj, "docs", ".agent", "report"))
        with open(os.path.join(proj, "docs", ".agent", "report", "R3.md"), "w", encoding="utf-8") as f:
            f.write("---\none_line: older\n---\n\n## R3 older\n")
        mems = {"role.md": "---\nname: role\ndescription: manager is a PM\nmetadata:\n  type: user\n---\n\nBody.\n",
                "uv-pin.md": "---\nname: uv-pin\ndescription: uv run needs --no-project in hooks\nmetadata:\n  type: feedback\n---\n\nPin it.\nWhy: cost a cycle\nHow to apply: hooks -> --no-project\n",
                "build.md": "---\nname: build\ndescription: Gradle build needs JDK 21\nmetadata:\n  type: project\n---\n\nUse JDK 21.\n",
                "old.md": "---\nname: old\ndescription: stale pointer\nmetadata:\n  type: reference\n---\n\nGone.\n",
                "MEMORY.md": "- [role](role.md)\n"}
        key = setup.project_key(proj)
        for cfg in (".claude", ".claude-b"):
            d = os.path.join(hm, cfg, "projects", key, "memory")
            os.makedirs(d)
            for n, t in mems.items():
                with open(os.path.join(d, n), "w", encoding="utf-8", newline="\r\n" if cfg == ".claude-b" else "\n") as f:  # CRLF mirror: same hash
                    f.write(t)
            with open(os.path.join(hm, cfg, "projects", key, "s.jsonl"), "w", encoding="utf-8") as f:
                f.write('{"type":"summary"}\n' + json.dumps({"cwd": proj}) + "\n")
        open(os.path.join(hm, ".claude-b", ".claude.json"), "w").close()
        p = run(hm, "migrate", "plan")
        es = {e["name"]: e for e in p.get("entries", [])}
        ok(p.get("counts", {}).get("unique") == 4 and p["counts"]["files"] == 8 and sorted(es) == ["build", "old", "role", "uv-pin"], f"migrate plan dedupe: {p.get('counts')}")
        ok(es.get("build", {}).get("proposed") == {"home": "project", "type": None} and es["build"]["root"] == proj, f"proposal project: {es.get('build')}")
        ok(es.get("uv-pin", {}).get("proposed") == {"home": "store", "type": "tool"} and es.get("role", {}).get("proposed") == {"home": "store", "type": "user"}, "proposal store/tool")
        hs = {n: e["hash"] for n, e in es.items()}
        cls = {hs["role"]: {"home": "store", "type": "user"}, hs["uv-pin"]: {"home": "store", "type": "tool"}, hs["build"]: {"home": "project"}}
        cf = os.path.join(tmp, "cls.json")
        with open(cf, "w", encoding="utf-8") as f:
            json.dump(cls, f)
        out = run(hm, "migrate", "apply", cf, rc=1)  # no store yet
        ok("no store" in out.get("error", ""), f"apply without store: {out!r:.200}")
        os.makedirs(os.path.join(hm, ".agent-pm-kit", "personal", "entries"))
        out = run(hm, "migrate", "apply", cf, rc=1)  # `old` unclassified -> refused, nothing written
        ok(out.get("error") == "classification refused, nothing written" and any("/old)" in x for x in out.get("problems", [])), f"missing classification: {out!r:.300}")
        ok(os.listdir(os.path.join(hm, ".agent-pm-kit", "personal", "entries")) == [] and sorted(os.listdir(os.path.join(proj, "docs", ".agent", "report"))) == ["R3.md"], "refused apply wrote")
        cls[hs["old"]] = {"home": "defer"}  # req:108: decide the rest now, `old` later
        with open(cf, "w", encoding="utf-8") as f:
            json.dump(cls, f)
        out = run(hm, "migrate", "apply", cf)
        m4 = os.path.join(proj, "docs", ".agent", "report", "R4.md")
        ok(out.get("skipped") == 0 and out.get("deferred") == 1 and out.get("verify") == {"pending": 1} and len(out.get("written", [])) == 3, f"apply: {out!r:.300}")
        ok(hs["old"] not in json.load(open(os.path.join(hm, ".agent-pm-kit", "personal", "migrated.json"), encoding="utf-8"))
           and [e["name"] for e in run(hm, "migrate", "plan").get("entries", [])] == ["old"], "deferred hash in the ledger or gone from plan")
        cls[hs["old"]] = {"home": "skip"}
        with open(cf, "w", encoding="utf-8") as f:
            json.dump(cls, f)
        recf = os.path.join(hm, ".agent-pm-kit", "migrations.json")  # the owed entry a session start wrote while the migration was pending
        with open(recf, "w", encoding="utf-8") as f:
            json.dump({"global": {"checked": "K1", "pending": [{"id": "0.1.20_personal_memory", "version": "0.1.20", "scope": "global", "kind": "guided", "summary": "s", "while_pending": "w"}]}}, f)
        out = run(hm, "migrate", "apply", cf)
        ok(out.get("written") == [] and out.get("skipped") == 1 and out.get("verify") == {"pending": 0}, f"apply deferred later: {out!r:.300}")
        with open(recf, encoding="utf-8") as f:
            owed = [m["id"] for m in json.load(f)["global"]["pending"]]
        ok(owed == [] and json.load(open(recf, encoding="utf-8"))["global"]["checked"] == "K1", f"record kept the finished migration owed: {owed}")
        ok(index(hm) == HEAD + "role [user] -- manager is a PM\nuv-pin [tool] -- uv run needs --no-project in hooks\n", f"apply index: {index(hm)!r}")
        got = open(m4, encoding="utf-8").read() if os.path.isfile(m4) else ""
        want = f"---\none_line: Gradle build needs JDK 21\n---\n\n## R4 Gradle build needs JDK 21\n\nUse JDK 21.\n\nSource: Claude Code auto-memory `build`, migrated {datetime.date.today().isoformat()}.\n"
        ok(got == want, f"project copy: {got!r}")
        ok(all(os.path.isfile(os.path.join(hm, c, "projects", key, "memory", n)) for c in (".claude", ".claude-b") for n in mems), "sources touched")
        again = run(hm, "migrate", "apply", cf)
        ok(again.get("written") == [] and run(hm, "migrate", "plan").get("counts", {}).get("pending") == 0 and sorted(os.listdir(os.path.dirname(m4))) == ["R3.md", "R4.md"], f"rerun not a no-op: {again!r:.200}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"{'FAIL' if fails else 'PASS'} selftest: {len(fails)} failures, personal store: index, invalid frontmatter, bound, Codex override, import, import over bound, migrate")
    return 1 if fails else 0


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
    mg = sub.add_parser("migrate", help="platform memory -> store / project docs: plan (read-only) or apply a classification")
    mg.add_argument("step", choices=("plan", "apply"))
    mg.add_argument("file", nargs="?", help="apply: the classification JSON")
    ap.add_argument("--selftest", action="store_true", help="fixture stores under temp HOMEs; never the real store")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if a.cmd == "check":
        rows, problems = load()
        out, rc = {"entries": len(rows), "problems": problems}, 1 if problems else 0
    elif a.cmd == "sync":
        out, rc = sync()
    elif a.cmd == "bound":
        out, rc = bound(load()[0]), 0
    elif a.cmd == "import":
        out, rc = do_import(a.file, a.type, a.slug)
    elif a.cmd == "migrate" and a.step == "plan":
        out, rc = migrate_plan(), 0
    elif a.cmd == "migrate":
        if not a.file:
            ap.error("migrate apply needs FILE")
        out, rc = migrate_apply(a.file)
        if rc == 0:  # the global migration may be finished: refresh its owed entry, as migrate.py apply does for its scope
            try:
                migrate.record(None, migrate.listing(migrate.load(), None))
            except TimeoutError as e:
                out, rc = {**out, "error": f"record locked: {e}"}, 1
    else:
        ap.print_help()
        return 2
    print(json.dumps(out, indent=1))
    return rc


if __name__ == "__main__":
    sys.exit(main())
