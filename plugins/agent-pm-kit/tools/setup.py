#!/usr/bin/env python
"""Deterministic steps of the setup skill: checks, backup, rules, settings, config links, report.

The skill (skills/setup/SKILL.md) asks the user; this tool only does what a choice settles. Config dir = --config-dir, else CLAUDE_CONFIG_DIR, else ~/.claude.
`check`: node, uv, claude, git -> JSON {name: {path, version} | null}; rc 1 when one is missing.
`backup`: copies <config>/CLAUDE.md + settings.json into <state>/backup/<time>/ with manifest.json (which existed); prints the dir. `restore DIR`: puts them back byte-identical, removes those that did not exist.
`compare`: JSON row per rule section (core rules/<audience>/*.md and every module of rules/modules.json, split at headings; module rows carry "module": true): new | same (every line already in the user's CLAUDE.md) | differs (same heading or some lines present; both texts given) | imported (shared/: loaded through <config>/rules/agent-pm-kit; pm/, worker/: through the role-rules hook while that link is ours). Rule names are installed names "<audience>/<stem>".
`apply --choice import|skip [--modules a,b] [--keep a,b]`: installs the rule set into <state>/rules/{shared,pm,worker}/ = core rules/<audience>/*.md + the chosen modules (rules/modules/<name>.md into the dir of its binds: all -> shared, pm -> pm, workers -> worker);
  import links <config>/rules/agent-pm-kit -> <state>/rules/shared (junction on Windows, symlink elsewhere): only shared/ is global, hooks/role-rules.mjs gives pm/ or worker/ by role; skip links nothing.
  --modules: one set per person, shared by every platform (setup.json "modules"); omitted -> the recorded set (none recorded yet -> non-group modules + each group's default member: the fresh-install default); "" -> none.
  Removes only a file setup installed earlier and the set no longer holds (setup.json "installed"); any other .md there is the user's: never removed, listed by compare as a row {rule, status "foreign", path}
    (Claude loads it through the link; Antigravity and Codex get the installed set only).
  --keep: installed rule names (".md" optional) whose file in <state>/rules is the user's: no apply, --platform included, overwrites it (a missing one is still installed).
    Recorded as setup.json "keep"; omitted -> the recorded set; "" -> none (shipped text back). A name outside the installed set -> refused, nothing changed; a recorded one that left the set is removed with its file.
    compare marks each row of a kept file "kept": true.
  Module questions come from rules/modules.json {name: {question, example, binds, settings_keys, group?, default?, label?}}; a group (members share group, one question, one label each, one default) is one question with one answer. A module is on = rules imported and the set counts it; no set recorded yet -> on, a group member only as its default (module_on = lib/modules.mjs moduleOn).
  The link goes into every dir of this config dir's config-links group (primary + mirrors share CLAUDE.md, not rules/). CLAUDE.md is never written. A rules/agent-pm-kit that is a real dir or a link elsewhere = conflict: JSON {conflicts}, rc 1, nothing changed.
  A CLAUDE.md still holding the retired @-import block (<!-- agent-pm-kit:begin --> .. end) -> compare and apply refuse until migration 0.1.19_rules_dir moved it. A setup.json from before modules (a choice, no "modules"; or choice "merge", per-rule merge retired) -> compare and apply refuse until migration 0.1.19_rules_modules converted it.
  A setup.json naming flat installed names (one-directory <state>/rules, before the audience split) -> compare and apply refuse, sync does nothing, until migration 0.1.25_rules_split converted it.
  Records <state>/setup.json {version, rules_sha, choice, rules, modules, offered, installed, keep (when any)}; rules_sha covers core + chosen modules + the manifest; offered = the manifest's module names the user answered; skip records rules "declined" (reviewed, not imported: the nudge returns only when the shipped rules change). A second run with the same choice changes no byte.
  <state>/rules holds copies, not links: an unprivileged Windows file symlink fails (WinError 1314 / EPERM without Developer Mode) and a hard link breaks when the plugin or an editor replaces the file; `sync` keeps the copies current.
`sync`: run detached by the bootstrap hook when an installed copy differs from this plugin root's file. Rewrites each installed, not kept file of <state>/rules from the plugin, regenerates each Codex override setup wrote (personal.py codex_sync);
  when the set is unchanged (set_unchanged: same core names, chosen modules and offered modules) also records the shipped rules_sha on the Claude record and each platform record whose choice is import (no setup nudge).
  A new core file, a dropped or new module: texts of the installed set still synced, rules_sha kept -> the setup nudge asks. No "installed" recorded -> nothing done. JSON {written, codex, recorded}.
  import also creates the personal store <state>/personal/ when absent (personal.py init_store: entries/, header-only index/INDEX.md, git repo; an existing store is never written)
  and links <config>/rules/agent-pm-kit-personal -> <state>/personal/index/ per group dir (output "personal": {store_created, linked}; a real dir or foreign link there = conflict as above).
`remove`: deletes our rules/agent-pm-kit and rules/agent-pm-kit-personal links in each dir of the group (never the store) (a real dir or foreign link is listed as kept) and reverts the recorded settings changes.
`--platform antigravity|codex` (default claude) on backup, compare, apply, remove, settings, drop-old: the same rules for the other platforms; one with no home (~/.gemini; CODEX_HOME, ~/.codex, ~/.codex-*) -> {"present": false}, nothing written.
  Antigravity: apply writes ~/.gemini/config/rules/agent-pm-kit-<stem>.md per installed shared/ rule file (`trigger: always_on` + `@[<rule>](<absolute path of <state>/rules/<rule>.md>)`, inlined at load);
  plus agent-pm-kit-personal.md importing <state>/personal/index/INDEX.md the same way; a state path holding ")" or a line break is refused (agy's include pattern ends the path at the first ")"; spaces and "(" pass).
  Each T3 Code instance (~/.t3/userdata/providers/antigravity/<id>/) gets {"path": "<~/.gemini/config/rules>"} in config/rules.json (other entries kept; unparseable = conflict; an instance with its own config/rules/ is left out,
  t3_own_rules); compare lists each under t3; skip and remove take out only the entry setup added, and delete the file when setup made it and nothing is left.
  Codex: apply generates <home>/AGENTS.override.md whole = AGENTS.md + the installed shared/ rule texts + <state>/personal/index/INDEX.md when present (Codex reads it instead of AGENTS.md); AGENTS.md is never written; setup.json keeps its sha (compare: agents_md_changed).
  Import on either platform creates the personal store as Claude's does. --store-root yes|no (codex): adds / removes the store in each home's config.toml [sandbox_workspace_write] writable_roots
  (setup.json platforms."codex-store-root"; a multi-line or non-list value = conflict, rc 1); remove --platform codex removes setup's entry.
  settings --platform codex: <home>/rules/agent-pm-kit.rules = prefix_rule(decision="forbidden") per snippets permissions.deny entry, checked with `codex execpolicy check` when codex is on PATH.
  compare lists `older_pm_kit` sections of the user's files (match same | differs); apply refuses while a `same` one is loaded; drop-old removes them (+ --sections named differs ones) on the user's yes.
  A file at setup's path that setup did not write = conflict, rc 1, nothing changed; a failed write puts every file of that apply back. backup --platform saves every file setup may write; `restore DIR` undoes.
`t3 yes|no`: records the user's T3 Code answer as setup.json "t3" (true|false); false keeps the pacing bands' T3 text (self-queued /compact) off even inside a T3 session.
`antigravity [yes|no]`: no answer -> JSON {"agy": path | null} (tools.json, PATH, the installer's directory). yes -> stores agy's path in <state>/tools.json "agy" (scheduled jobs start with a minimal PATH) and records setup.json "antigravity": true,
so quota_sample runs the official agy `/usage` (0 tokens) every 300 s; rc 1 when agy is not found. no -> records false: the sampler stays off.
`settings [--keys k,..] [--take path,..]`: merges settings/snippets.json into <config>/settings.json: objects recurse, arrays append missing items, absent scalars are set,
a different scalar is a conflict, listed and kept unless its dotted path is in --take. File rewritten only when its object changed. Each change is recorded in setup.json "settings" per config dir;
  a key a rule module owns (its settings_keys, e.g. attribution <- commits) is merged only while that module is on; off -> listed in "skipped" and what setup wrote there earlier reverted where unchanged (as remove does);
`remove` undoes each whose value is still the one setup wrote (others listed as kept) and deletes a settings.json it created that ends empty.
`links plan|apply [--primary DIR] [--share LIST]`: one setup for several Claude config dirs (lib/account.mjs candidates). Default share: CLAUDE.md + settings.json (hard links), plugins, skills, agents, commands (junctions); projects only when listed. Never credentials or .claude.json.
  plan: per mirror dir and item: new | identical | differs (both texts) | empty-dir | linked | real-dir | primary-lacks | absent | foreign-link | type-mismatch. A mirror on another volume, or with a blocking link, is excluded (manifest lists are shared by all mirrors).
  apply: backs up what it replaces (<state>/backup/<time>/; `restore DIR` undoes it), writes <state>/config-links.json, runs `config-links relink` through the launcher. What relink refuses is reported, not forced.
`report [--out F] [--probe-poll]`: runs the shipped selftests + probes P1-P3, prints a Markdown report redacted of home paths, user and host names, emails, UUIDs, account hashes, tokens. `## Other tools`: enabled plugin keys, skill dir names, claude-mem / knowledge-graph notes; read-only.
`memory status|list|off|delete|remove [--project ROOT] [--platform P]`: project facts live only in docs/.agent; ROOT = the main checkout (default cwd).
  status: per Claude config dir {on (no layer of settings.json, <ROOT>/.claude/settings{,.local}.json sets autoMemoryEnabled false), files of <config>/projects/<key>/memory};
  Codex {project: <ROOT>/.codex/config.toml keys, homes: [{home, trusted, keys, on}]}; Antigravity's workspace rule. list: the project's Claude memory files (the PM sorts each into docs/.agent or a cross-project home; the tool never moves).
  off --platform claude|codex|antigravity (backup first, idempotent; ask the user per platform):
  claude -> autoMemoryEnabled false in <ROOT>/.claude/settings.json (tracked: git brings it to every clone and linked worktree; a worktree does not read the main checkout's settings.local.json); other members, order and formatting kept; created when absent; another value there -> conflicts, kept, rc 1;
  codex -> [features] memories, [memories] use_memories + generate_memories = false in <ROOT>/.codex/config.toml (tracked), then [projects.'<ROOT>'] trust_level = "trusted"
  in each Codex home's config.toml lacking it (the project layer loads only when trusted); another trust_level there -> conflicts, kept, rc 1;
  antigravity -> <ROOT>/.agents/rules/agent-pm-kit-memory.md telling the agent not to store project facts in Knowledge (no switch exists).
  delete --files a,b: deletes those store files after backup, on the user's yes; a file outside the project's stores -> refused. remove: reverts every off where the file still holds what setup wrote.
`file-report F [--repo OWNER/NAME]`: files F as an issue labelled install-report with gh; no gh or gh fails -> prints the prefilled issue URL. Run it only after the user said yes.

Reads: rules/{shared,pm,worker}/*.md, rules/modules.json, rules/modules/*.md, settings/snippets.json, <config>/rules/agent-pm-kit, ~/.gemini, every Codex home, .claude-plugin/plugin.json, <config>/{CLAUDE.md,settings.json}, every account's config dir, <state>/{probe.json,options.json,setup.json,session-acct.jsonl,usage-log.jsonl,config-links.json}, PATH
Writes: backup, restore, settings change the files named above; sync: <state>/rules/{shared,pm,worker}, <state>/setup.json, <codex home>/AGENTS.override.md; apply/remove: <state>/rules, <state>/setup.json, <config>/rules/agent-pm-kit{,-personal} per group dir, <state>/personal/ when absent; --platform: ~/.gemini/config/rules/agent-pm-kit-*.md, <codex home>/{AGENTS.override.md,rules/agent-pm-kit.rules,config.toml (--store-root)}, drop-old: the user's AGENTS.md / GEMINI.md; links apply writes a backup, <state>/config-links.json and the links in each mirror dir; report writes --out; file-report creates a GitHub issue
Default: mutating
"""
import argparse, glob, hashlib, json, os, platform, re, shutil, stat, subprocess, sys, tempfile, time, urllib.parse
from datetime import datetime

PLUGIN_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts"))
from _paths import LOCK_STALE_S, LOCK_WAIT_S, NAME, agy_path, codex_homes, config_dirs, locked, personal_index, replace, state_root  # the one Python home of the name and the state root (lib/paths.mjs is the other)
RULES_DIR = os.path.join(PLUGIN_ROOT, "rules")  # core rule files in shared/ pm/ worker/; modules.json + modules/ beside them (MOD_ROOT)
AUDIENCES = ("shared", "pm", "worker")  # one dir per audience, the same in <state>/rules; only shared/ reaches a platform's global rules, pm/ + worker/ come from the role-rules hook
BINDS_DIR = {"all": "shared", "pm": "pm", "workers": "worker"}  # a module's binds -> its audience dir
MOD_ROOT = [RULES_DIR]  # one-item list: selftest --fake-modules points it at a fixture manifest
MOD_FIELDS = {"question": str, "example": str, "binds": str, "settings_keys": list}
MOD_OPTIONAL = {"group": str, "default": bool, "label": str}  # group: members share one question, one answer; default: the member on with no choice recorded
MOD_BINDS = ("pm", "workers", "all")
SNIPPETS = os.path.join(PLUGIN_ROOT, "settings", "snippets.json")
BEGIN, END = f"<!-- {NAME}:begin -->", f"<!-- {NAME}:end -->"  # retired @-import block: only detected (refusal) and removed (migration 0.1.19_rules_dir)
PERSONAL_LINK = ("rules", f"{NAME}-personal")  # -> <store>/index: that dir holds only INDEX.md, so the recursive rules/ scan never loads an entry body
RULES_LINK = ("rules", NAME)  # <config>/rules/agent-pm-kit -> <state>/rules/shared: Claude Code loads every <config>/rules/**/*.md unconditionally, through a junction too (probe on 2.1.334); rule files carry no paths: frontmatter (buggy at user level)
MIGRATION = "0.1.19_rules_dir"
MODULES_MIGRATION = "0.1.19_rules_modules"
SPLIT_MIGRATION = "0.1.25_rules_split"
TARGETS = ("CLAUDE.md", "settings.json")
PREREQS = ("node", "uv", "claude", "git")
NT = os.name == "nt"
# config links (section below): one setup shared by several Claude config dirs
LINK_FILES = ("CLAUDE.md", "settings.json")  # hard links: one file id, every dir sees each edit
LINK_DIRS = ("plugins", "skills", "agents", "commands")  # junction on Windows, symlink elsewhere
LINK_OPTIONAL = ("projects",)  # session history and --resume across accounts: only when listed in --share
LINK_NEVER = (".credentials.json", ".claude.json")  # per-account login state: never linked
LINK_DEFAULT = LINK_FILES + LINK_DIRS
REPARSE = 0x400  # FILE_ATTRIBUTE_REPARSE_POINT: a junction on Windows
FAKE_VOLUME = set()  # selftest only (--fake-volume): dirs reported as on another volume than the primary


def config_dir(arg=None):
    return arg or os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")


def plugin_version():
    with open(os.path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), encoding="utf-8") as f:
        return json.load(f)["version"]


def rule_files(core_dir=None):
    """-> [(name, path)] of the core rule files (rules/<audience>/*.md), sorted by name = "<audience>/<stem>": installed for every import, never chosen one by one."""
    root = core_dir or RULES_DIR
    return sorted((f"{a}/{os.path.splitext(os.path.basename(f))[0]}", f) for a in AUDIENCES for f in glob.glob(os.path.join(root, a, "*.md")))


def core_names():
    return [n for n, _ in rule_files()]


def module_name(name, m):
    """-> the installed name of module name: "<audience dir of its binds>/<name>"."""
    return f"{BINDS_DIR[m[name]['binds']]}/{name}"


def manifest(mod_root=None):
    """-> rules/modules.json {name: {question, example, binds, settings_keys}}, checked: every entry has its fields, binds pm | workers | all, its file rules/modules/<name>.md,
    and a name no core rule of its audience dir has (installed as <audience>/<name>). Groups (entries sharing "group"): one question, a label per member, exactly one member default true.
    Broken -> SystemExit naming the entry, or the group."""
    root = mod_root or MOD_ROOT[0]
    path = os.path.join(root, "modules.json")
    try:
        with open(path, encoding="utf-8") as f:
            m = json.load(f)
    except (OSError, ValueError) as e:
        raise SystemExit(f"{NAME}: {path}: {e}")
    if not isinstance(m, dict):
        raise SystemExit(f"{NAME}: {path}: not an object")
    core = set(core_names())
    groups = {}
    for name, e in m.items():
        bad = [k for k, t in MOD_FIELDS.items() if not isinstance(e, dict) or not isinstance(e.get(k), t)]
        bad += [k for k, t in MOD_OPTIONAL.items() if isinstance(e, dict) and k in e and not isinstance(e[k], t)]
        why = (f"fields {', '.join(bad)} missing or of the wrong type" if bad else f"binds {e['binds']!r} not one of {', '.join(MOD_BINDS)}" if e["binds"] not in MOD_BINDS
               else "default without group" if "default" in e and "group" not in e
               else "group name empty" if "group" in e and not e["group"].strip()
               else "a core rule of its audience dir has this name" if f"{BINDS_DIR[e['binds']]}/{name}" in core else None if os.path.isfile(module_file(name, root)) else f"no {module_file(name, root)}")
        if why:
            raise SystemExit(f"{NAME}: {path}: module {name!r}: {why}")
        if "group" in e:
            groups.setdefault(e["group"], []).append(name)
    for g, names in groups.items():
        defaults = sum(m[n].get("default") is True for n in names)
        why = ("members with different questions" if len({m[n]["question"] for n in names}) > 1
               else f"members without a label: {', '.join(n for n in names if not m[n].get('label'))}" if any(not m[n].get("label") for n in names)
               else f"{defaults} members with default true, needs exactly one" if defaults != 1 else None)
        if why:
            raise SystemExit(f"{NAME}: {path}: group {g!r}: {why}")
    return m


def module_file(name, mod_root=None):
    return os.path.join(mod_root or MOD_ROOT[0], "modules", f"{name}.md")


def source_file(name):
    """-> the plugin's file of an installed rule name "<audience>/<stem>": core rules/<audience>/<stem>.md, else module rules/modules/<stem>.md."""
    core = os.path.join(RULES_DIR, *name.split("/")) + ".md"
    return core if os.path.isfile(core) else module_file(name.split("/")[-1])


def installed_path(name):
    """-> <state>/rules/<audience>/<stem>.md of an installed name (a pre-split flat name -> <state>/rules/<name>.md)."""
    return os.path.join(installed_dir(), *name.split("/")) + ".md"


def pick_modules(names):
    """-> the chosen module names in manifest order (same record for the same set); an unknown name -> SystemExit listing the known ones; two members of one group -> SystemExit naming the group."""
    m = manifest()
    unknown = [n for n in names if n not in m]
    if unknown:
        raise SystemExit(f"{NAME}: unknown module(s): {', '.join(unknown)}; known: {', '.join(m) or 'none'}")
    picked, seen = [n for n in m if n in names], {}
    for n in picked:
        g = m[n].get("group")
        if g is not None and g in seen:
            raise SystemExit(f"{NAME}: group {g!r}: two members chosen ({seen[g]}, {n}); pick one")
        if g is not None:
            seen[g] = n
    return picked


def rules_sha(modules=(), core_dir=None, mod_root=None):
    """sha256 over name NUL bytes NUL per core rule file ("<audience>/<stem>.md", sorted), then modules.json, then modules/<name>.md per chosen module the manifest lists (sorted).
    A chosen module's text, the module list and the core change it; an unchosen module's text does not. lib/rules.mjs rulesSha computes the same (tests/test_parity.py)."""
    root = mod_root or core_dir or MOD_ROOT[0]
    h = hashlib.sha256()
    parts = [(f"{n}.md", f) for n, f in rule_files(core_dir)] + [("modules.json", os.path.join(root, "modules.json"))]
    listed = manifest(root)
    parts += [(f"modules/{n}.md", module_file(n, root)) for n in sorted(set(modules)) if n in listed]
    for name, f in parts:
        h.update(name.encode() + b"\0")
        with open(f, "rb") as fh:
            h.update(fh.read() + b"\0")
    return h.hexdigest()


def read_bytes(path):
    try:
        with open(path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None


def write_if_changed(path, data):
    """-> True when written. temp + replace: an interrupted write leaves the old file. A hard link (st_nlink > 1) is written in place:
    replace would give this name a new file id, and config-links.mjs would then see the link broken."""
    if read_bytes(path) == data:
        return False
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if os.path.exists(path) and os.stat(path).st_nlink > 1:
        with open(path, "r+b") as f:  # same file id; an unchanged ownership header survives interruption
            f.write(data)
            f.truncate()
        return True
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    replace(tmp, path)
    return True


def write_bytes(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


def emit(obj):
    print(json.dumps(obj, indent=1, ensure_ascii=False))


# ---- check

def version_of(path):
    try:
        r = subprocess.run([path, "--version"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30)
        return (r.stdout or r.stderr).strip().splitlines()[0] if (r.stdout or r.stderr).strip() else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def check():
    out = {}
    for t in PREREQS:
        p = shutil.which(t)
        out[t] = {"path": p, "version": version_of(p)} if p else None
    return out


# ---- backup / restore

def new_backup_dir():
    """-> fresh <state>/backup/<time>/; a -n suffix when two runs share a second."""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    base = os.path.join(state_root(), "backup")
    d, n = os.path.join(base, stamp), 1
    while os.path.exists(d):
        n += 1
        d = os.path.join(base, f"{stamp}-{n}")
    os.makedirs(d)
    return d


def backup(cfg):
    d = new_backup_dir()
    manifest = {"config_dir": os.path.abspath(cfg), "files": {}}
    for t in TARGETS:
        src = os.path.join(cfg, t)
        data = read_bytes(src)
        manifest["files"][t] = data is not None
        if data is not None:
            shutil.copy2(src, os.path.join(d, t))
    with open(os.path.join(d, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1)
    return d


def put_back(src, dst):
    """Restore differing bytes via replacement, without writing through a hard link."""
    data = read_bytes(src)
    if data is None:
        raise FileNotFoundError(src)
    if read_bytes(dst) != data:
        tmp = f"{dst}.{os.getpid()}.tmp"
        shutil.copy2(src, tmp)
        replace(tmp, dst)


def restore_files(actions):
    """Attempt every named restore action even when one target is blocked."""
    done, errors = {}, []
    for path, action in actions:
        try:
            done[path] = action()
        except OSError as e:
            errors.append(f"{path}: {e}")
    if errors:
        raise OSError("; ".join(errors))
    return done


def restore(d):
    with open(os.path.join(d, "manifest.json"), encoding="utf-8") as f:
        m = json.load(f)
    if m.get("kind") == "links":
        return restore_links(d, m)
    if m.get("kind") == "files":  # backup --platform
        def restore_one(rec):
            p = rec["path"]
            if rec["existed"]:
                os.makedirs(os.path.dirname(p), exist_ok=True)
                put_back(os.path.join(d, rec["saved"]), p)
                return "restored"
            if os.path.lexists(p):
                os.remove(p)
                return "removed"
            return "absent"
        return restore_files((rec["path"], lambda rec=rec: restore_one(rec)) for rec in m["files"])
    done = {}
    for t, existed in m["files"].items():
        dst = os.path.join(m["config_dir"], t)
        if existed:
            os.makedirs(m["config_dir"], exist_ok=True)
            put_back(os.path.join(d, t), dst)
            done[t] = "restored"
        elif os.path.exists(dst):
            os.remove(dst)
            done[t] = "removed"
        else:
            done[t] = "absent"
    return done


# ---- markdown sections; the retired @-import block

def split_block(text):
    """-> (before, block or None, after). block includes both marker lines; text is str with \n line ends. BEGIN without END -> ValueError."""
    i = text.find(BEGIN)
    if i < 0:
        return text, None, ""
    j = text.find(END, i)
    if j < 0:
        raise ValueError(f"{BEGIN} without {END}: fix the file by hand or restore a backup")
    j += len(END)
    if text[j:j + 1] == "\n":
        j += 1
    return text[:i], text[i:j], text[j:]


def block_rules(block):
    return re.findall(r"^@\S*/rules/([\w-]+)\.md\s*$", block or "", re.M)


def legacy_block(cfg):
    """-> the retired block in <config>/CLAUDE.md (marker lines included), None when absent. BEGIN without END -> ValueError."""
    return split_block(read_text(os.path.join(cfg, "CLAUDE.md")))[1]


def refuse_legacy(dirs):
    """compare and apply read the rules state from the link: a CLAUDE.md still importing them would load every rule twice once linked."""
    hits = []
    for d in dirs:
        try:
            if legacy_block(d) is not None:
                hits.append(os.path.join(d, "CLAUDE.md"))
        except ValueError:
            hits.append(os.path.join(d, "CLAUDE.md"))
    if hits:
        raise SystemExit(f"{NAME}: {', '.join(hits)} still holds the retired {BEGIN} import block: run migration {MIGRATION} first "
                         f"(tools/migrate.py plan {MIGRATION}, then apply {MIGRATION} on the user's yes)")


def drop_legacy_block(cfg):
    """Removes the retired block from <config>/CLAUDE.md; every byte outside the markers stays (BOM, line ends; the blank line setup put before an appended block goes with it).
    In place on a hard link (write_if_changed). -> True when the file changed."""
    path = os.path.join(cfg, "CLAUDE.md")
    raw = read_bytes(path)
    if raw is None:
        return False
    bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    eol = "\r\n" if "\r\n" in text else "\n"
    before, block, after = split_block(text.replace("\r\n", "\n"))
    if block is None:
        return False
    if not after and before.endswith("\n\n"):
        before = before[:-1]
    return write_if_changed(path, (b"\xef\xbb\xbf" if bom else b"") + (before + after).replace("\n", eol).encode("utf-8"))


def spans(lines):
    """-> [(title, heading index | None, body start, end)] over lines, split at ATX headings outside fenced code; the first span is the preamble (title "")."""
    out, title, head, start, fence = [], "", None, 0, False
    for i, line in enumerate(lines):
        if line.lstrip().startswith("```"):
            fence = not fence
        m = None if fence else re.match(r"^#{1,6}\s+(.*?)\s*#*\s*$", line)
        if m:
            out.append((title, head, start, i))
            title, head, start = m.group(1), i, i + 1
    out.append((title, head, start, len(lines)))
    return out


def sections(text):
    """-> [(title, body lines)] split at ATX headings outside fenced code."""
    lines = text.split("\n")
    return [(t, lines[s:e]) for t, _, s, e in spans(lines) if t or any(x.strip() for x in lines[s:e])]


def norm(line):
    s = re.sub(r"\s+", " ", line.strip())
    s = re.sub(r"^(?:[-*+]|\d+\.)\s+", "", s)
    return s.casefold()


def read_text(path):
    data = read_bytes(path)
    return "" if data is None else data.decode("utf-8-sig").replace("\r\n", "\n")


def pre_modules(rec):
    """A record from before rule modules: a rules choice without "modules", or choice merge (per-rule merge, retired). Migration 0.1.19_rules_modules converts it and reads it to do so."""
    return "choice" in rec and (rec["choice"] == "merge" or "modules" not in rec)


def pre_split(rec):
    """A record from before the audience split: an installed name without its audience dir (flat <state>/rules/<name>.md). Migration 0.1.25_rules_split converts it and reads it to do so."""
    imported = [p.get("rules") for p in (rec.get("platforms") or {}).values() if isinstance(p, dict) and p.get("choice") == "import"]
    return any(isinstance(n, str) and "/" not in n for n in recorded_names(rec)) or any(
        isinstance(n, str) and "/" not in n for rules in imported if isinstance(rules, list) for n in rules)


def split_config_dirs(root=None):
    dirs = config_dirs(root if root is not None else os.path.expanduser("~"))
    links = read_json(os.path.join(state_root(), "config-links.json"))
    dirs.extend(p for p in [links.get("primary"), *(links.get("mirrors") or [])] if isinstance(p, str))
    unique = {}
    for d in dirs:
        unique.setdefault(canon(d), d)
    return list(unique.values())


def flat_rule_links(root=None):
    return [d for d in split_config_dirs(root) if link_reaches(d, installed_dir())]


def split_pending(rec, root=None):
    if pre_split(rec) or flat_rule_links(root):
        return True
    return rec.get("choice") != "import" and any(link_reaches(d, link_dir()) for d in split_config_dirs(root))


def refuse_unmigrated():
    """compare and apply never read a pre-module or pre-split record: its module set or layout would be guessed (one path: the migration)."""
    rec = setup_record()
    if pre_modules(rec):
        what = "choice merge (per-rule merge, retired)" if rec["choice"] == "merge" else f"choice {rec['choice']} and no module set (an older setup)"
        raise SystemExit(f"{NAME}: {os.path.join(state_root(), 'setup.json')} records {what}: migration {MODULES_MIGRATION} converts it "
                         f"(tools/migrate.py list); compare and apply refuse until it has run")
    if pre_split(rec):
        raise SystemExit(f"{NAME}: {installed_dir()} holds the rules in one directory (an older setup): migration {SPLIT_MIGRATION} moves them into shared/ pm/ worker/ "
                         f"(tools/migrate.py list); compare and apply refuse until it has run")


def all_sources():
    """-> [(installed name, path, is module)]: every core rule file, then every module the manifest lists (chosen or not)."""
    m = manifest()
    return [(n, f, False) for n, f in rule_files()] + [(module_name(n, m), module_file(n), True) for n in m]


def compare(cfg):
    refuse_legacy([cfg])
    refuse_unmigrated()
    own = read_text(os.path.join(cfg, "CLAUDE.md"))
    ours_link = link_status(cfg)[0] == "ours"  # pm/ and worker/ arrive through the role-rules hook while the shared/ link is ours
    imported = {f"shared/{n}" for n in linked_rules(cfg)} | ({n for n in installed_names(recorded_modules()) if not n.startswith("shared/")} if ours_link else set())
    own_lines = {norm(x) for x in own.split("\n") if norm(x)}
    kept = {n for n in recorded_keep(recorded_modules()) if os.path.isfile(installed_path(n))}
    own_sections = {norm(t): t for t, _ in sections(own) if t}
    by_title = {norm(t): b for t, b in sections(own) if t}
    rows = []
    for rule, f, is_mod in all_sources():
        for title, body in sections(read_text(f)):
            lines = [norm(x) for x in body if norm(x)]
            if not lines:  # heading over sub-sections only
                continue
            found = sum(1 for x in lines if x in own_lines)
            row = {"rule": rule, "section": title, "found": found, "total": len(lines), **({"module": True} if is_mod else {}), **({"kept": True} if rule in kept else {})}
            if rule in imported:
                row["status"] = "imported"
            elif lines and found == len(lines):
                row["status"] = "same"
            elif norm(title) in own_sections or found:
                row["status"] = "differs"
                row["rule_text"] = "\n".join(body).strip()
                ub = by_title.get(norm(title))
                row["user_text"] = "\n".join(ub).strip() if ub is not None else "\n".join(x for x in own.split("\n") if norm(x) in set(lines))
            else:
                row["status"] = "new"
            rows.append(row)
    ours = installed_before() | set(installed_names(recorded_modules()))
    for f in sorted(glob.glob(os.path.join(installed_dir(), "**", "*.md"), recursive=True)):
        name = os.path.splitext(os.path.relpath(f, installed_dir()))[0].replace(os.sep, "/")
        if name not in ours:
            rows.append({"rule": name, "status": "foreign", "path": f})
    return rows


# ---- the rules link: <config>/rules/agent-pm-kit -> <state>/rules/shared (import)

def rules_link(cfg, kind="rules"):
    """-> <config>/rules/agent-pm-kit (kind rules) or <config>/rules/agent-pm-kit-personal (kind personal)."""
    return os.path.join(cfg, *(RULES_LINK if kind == "rules" else PERSONAL_LINK))


def link_dir(kind="rules"):
    """-> the dir a link of kind points to: <state>/rules/shared or the personal store's index/."""
    return os.path.join(installed_dir(), "shared") if kind == "rules" else os.path.dirname(personal_index())


def personal_store():
    return os.path.dirname(os.path.dirname(personal_index()))


def init_store():
    """-> True when this call created the personal store (personal.py init_store: the store's layout has one owner); an existing store is never written."""
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import personal
    return personal.init_store()


def installed_dir():
    """<state>/rules: the installed set (core + chosen modules) in shared/ pm/ worker/; the one source of every platform's rules."""
    return os.path.join(state_root(), "rules")


def _key(p):
    return os.path.normcase(os.path.abspath(p))


def link_target(p):
    """-> where link p points (normalised, junction prefix \\\\?\\ dropped; resolving or not), None when p is no link."""
    if not is_link(p):
        return None
    try:
        t = os.readlink(p)
    except OSError:
        return ""
    t = t[4:] if t.startswith("\\\\?\\") else t
    return _key(os.path.join(os.path.dirname(p), t))


def link_reaches(cfg, target, kind="rules"):
    """-> whether cfg's link of kind resolves to target, including equivalent canonical paths."""
    p = rules_link(cfg, kind)
    t = link_target(p)
    return t == _key(target) or (t is not None and os.path.exists(p) and os.path.exists(target) and canon(p) == canon(target))


def link_status(cfg, kind="rules"):
    """-> (status, target) of the kind's link: absent | ours (a link to link_dir(kind), resolving or not; kind rules: also <state>/rules itself, the pre-split link apply replaces) | foreign (a link elsewhere) | real (not a link)."""
    p, target = rules_link(cfg, kind), link_dir(kind)
    if not os.path.lexists(p):
        return "absent", None
    t = link_target(p)
    if t is None:
        return "real", None
    ours = link_reaches(cfg, target, kind) or (kind == "rules" and link_reaches(cfg, installed_dir(), kind))
    return ("ours" if ours else "foreign"), t


def link_conflicts(dirs, kind="rules"):
    """-> [{dir, path, status, target}] per dir whose link of kind setup must not replace: a real dir or file, a link elsewhere."""
    out = []
    for d in dirs:
        st, t = link_status(d, kind)
        if st in ("real", "foreign"):
            out.append({"dir": d, "path": rules_link(d, kind), "status": st, "target": t,
                        "detail": "not ours: never replaced; move it aside or move pm-kit rules into ~/.agent-pm-kit/rules/shared/ (PMs and workers), ~/.agent-pm-kit/rules/pm/ (PMs), or ~/.agent-pm-kit/rules/worker/ (workers), then rerun"})
    return out


def linked_rules(cfg, kind="rules"):
    """-> .md names Claude loads through our link of kind (rule names; INDEX for personal); [] without one."""
    p = rules_link(cfg, kind)
    if link_status(cfg, kind)[0] != "ours" or not os.path.isdir(p):
        return []
    return sorted(os.path.splitext(n)[0] for n in os.listdir(p) if n.endswith(".md"))


def link_group(cfg):
    """-> cfg, then the other dirs of its config-links group (<state>/config-links.json primary + mirrors). The group shares CLAUDE.md by hard link but not rules/:
    the link goes into each dir, as the retired block reached each through the shared CLAUDE.md."""
    m = read_json(os.path.join(state_root(), "config-links.json"))
    group = ([m["primary"]] + list(m.get("mirrors") or [])) if m.get("primary") else []
    if canon(cfg) not in {canon(d) for d in group}:
        return [cfg]
    return [cfg] + [d for d in group if canon(d) != canon(cfg)]


def make_dir_link(target, link):
    """Directory link without admin rights: junction on Windows (mklink /J; a symlink needs a privilege), symlink elsewhere."""
    if NT:
        r = subprocess.run(["cmd", "/c", "mklink", "/J", link, target], capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode:
            raise OSError(f"mklink /J {link} {target}: {(r.stderr or r.stdout).strip()}")
    else:
        os.symlink(target, link, target_is_directory=True)


def retarget_dir_link(target, link):
    """Replace a live link's destination without a gap where the link is absent."""
    if not NT:
        with tempfile.TemporaryDirectory(dir=os.path.dirname(os.path.dirname(link))) as d:
            staged = os.path.join(d, "link")
            make_dir_link(target, staged)
            os.replace(staged, link)
        return

    import ctypes
    from ctypes import wintypes as w
    import struct

    # MoveFileEx cannot replace a Windows directory junction. Set the existing
    # reparse point in place with the same tag (winioctl.h FSCTL_SET_REPARSE_POINT).
    tag = os.lstat(link).st_reparse_tag
    target = os.path.abspath(target)
    native = "\\??\\UNC\\" + target[2:] if target.startswith("\\\\") else "\\??\\" + target
    sub, display = native.encode("utf-16le"), target.encode("utf-16le")
    data = struct.pack("<4H", 0, len(sub), len(sub) + 2, len(display))
    if tag == stat.IO_REPARSE_TAG_SYMLINK:
        data += struct.pack("<I", 0)  # absolute symbolic link
    data += sub + b"\0\0" + display + b"\0\0"
    buf = struct.pack("<IHH", tag, len(data), 0) + data
    api = ctypes.WinDLL("kernel32", use_last_error=True)
    api.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
    api.CreateFileW.restype = w.HANDLE
    api.DeviceIoControl.argtypes = [w.HANDLE, w.DWORD, w.LPVOID, w.DWORD, w.LPVOID, w.DWORD, ctypes.POINTER(w.DWORD), w.LPVOID]
    api.CloseHandle.argtypes = [w.HANDLE]
    write, share_all, open_existing = 0x40000000, 7, 3
    open_reparse_point, backup_semantics = 0x00200000, 0x02000000
    fd = api.CreateFileW(link, write, share_all, None, open_existing, open_reparse_point | backup_semantics, None)
    if fd == w.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        set_reparse_point = 0x900A4
        if not api.DeviceIoControl(fd, set_reparse_point, buf, len(buf), None, 0, ctypes.byref(w.DWORD()), None):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        api.CloseHandle(fd)


def link_rules(dirs, kind="rules", target=None):
    """Links the kind's link in each dir to target (default link_dir(kind); migration 0.1.19_rules_dir names the pre-split <state>/rules). Caller checked link_conflicts. Verifies each dir (exactly the target's .md files load, each with the target's bytes);
    any failure puts every dir's link back as it was, removes a rules/ dir this run made, then raises. -> dirs changed."""
    target = target or link_dir(kind)
    names = sorted(os.path.splitext(n)[0] for n in os.listdir(target) if n.endswith(".md")) if os.path.isdir(target) else []
    before = {d: link_target(rules_link(d, kind)) for d in dirs}  # None = absent: link_conflicts refused real dirs and foreign links
    changed, made = [], []
    try:
        for d in dirs:
            p = rules_link(d, kind)
            if link_reaches(d, target, kind):
                continue
            if not os.path.isdir(os.path.dirname(p)):
                os.makedirs(os.path.dirname(p))
                made.append(os.path.dirname(p))
            if before[d] is None:
                make_dir_link(target, p)
            else:
                retarget_dir_link(target, p)
            changed.append(d)
        for d in dirs:
            got = linked_rules(d, kind)
            if got != names or any(read_bytes(os.path.join(rules_link(d, kind), f"{n}.md")) != read_bytes(os.path.join(target, f"{n}.md")) for n in names):
                raise OSError(f"{rules_link(d, kind)}: verify failed: loads {got}, want {names}")
    except Exception:
        for d in changed:
            p = rules_link(d, kind)
            if before[d] is None:
                remove_link(p)
            else:
                retarget_dir_link(before[d], p)
        for m in made:
            if os.path.isdir(m) and not os.listdir(m):
                os.rmdir(m)
        raise
    return changed


def unlink_rules(cfg, kind="rules"):
    """-> {removed: [path], kept: [{path, status}]}: our link of kind goes from each group dir; a real dir or a foreign link stays. The store behind the personal link is never touched."""
    out = {"removed": [], "kept": []}
    for d in link_group(cfg):
        st, _ = link_status(d, kind)
        if st == "ours":
            remove_link(rules_link(d, kind))
            out["removed"].append(rules_link(d, kind))
        elif st != "absent":
            out["kept"].append({"path": rules_link(d, kind), "status": st})
    return out


def installed_names(modules):
    """-> the installed set: core rule names, then the chosen modules (manifest order), each "<audience>/<stem>"."""
    m = manifest()
    return core_names() + [module_name(n, m) for n in modules]


def recorded_names(rec):
    """-> rule names rec says setup put into <state>/rules: "installed"; a record written without it names them in rules, per platform too (modules: the 0.1.19 flat names)."""
    if "installed" in rec:
        return set(rec["installed"]) if isinstance(rec["installed"], list) else set()
    lists = [rec.get("rules"), rec.get("modules")] + [p.get("rules") for p in (rec.get("platforms") or {}).values() if isinstance(p, dict)]
    return {n for x in lists if isinstance(x, list) for n in x}


def installed_before():
    return recorded_names(setup_record())


def copy_rules(modules, keep=()):
    """Writes core rules/<audience>/*.md + the chosen modules' rules/modules/<name>.md into <state>/rules/<audience>/ and records the names as setup.json "installed".
    Removes only what installed_before names and the set no longer holds (a module no longer chosen, a rule a newer version dropped): any other file is the user's.
    A name in keep whose file exists stays as it is: the user's text."""
    want = installed_names(modules)
    for rule in want:
        path = installed_path(rule)
        if rule not in keep or not os.path.isfile(path):
            write_if_changed(path, read_bytes(source_file(rule)))
    for rule in installed_before() - set(want):
        path = installed_path(rule)
        if os.path.isfile(path):
            os.remove(path)
    rec = setup_record()
    if rec.get("installed") != want:
        write_record({**rec, "installed": want})


def recorded_keep(modules):
    """-> the kept names setup.json records (one per person, every platform) that are in the installed set of modules."""
    rec = setup_record().get("keep") or []
    return [n for n in installed_names(modules) if n in rec]


def pick_keep(names, modules):
    """names None = the recorded set; else the named rules in installed order (".md" optional), a name outside the installed set -> SystemExit."""
    if names is None:
        return recorded_keep(modules)
    names = [n.removesuffix(".md") for n in names]
    known = installed_names(modules)
    unknown = [n for n in names if n not in known]
    if unknown:
        raise SystemExit(f"{NAME}: --keep: not in the installed rule set: {', '.join(unknown)}; installed: {', '.join(known)}")
    return [n for n in known if n in names]


def save_keep(keep):
    """setup.json "keep" = keep (empty drops it); every other record stays."""
    rec = {k: v for k, v in setup_record().items() if k != "keep"}
    write_record({**rec, **({"keep": keep} if keep else {})})


def counted_in(name, m, rec):
    """-> whether the record counts module name, choice aside (lib/modules.mjs counted decides the same, tests/test_parity.py). rec {} = no record.
    A group no member of rec["offered"] belongs to (the setup never asked it) -> its default member, so its rule loads before any answer; a group offered with no member chosen -> none; else rec["modules"]; no "modules" -> every non-group module."""
    e = m.get(name, {})
    g = e.get("group")
    offered = rec.get("offered") if isinstance(rec.get("offered"), list) else []
    if g is not None and not any(m[o].get("group") == g for o in offered if o in m):
        return e.get("default") is True
    if "modules" not in rec:
        return g is None
    return name in (rec["modules"] if isinstance(rec["modules"], list) else [])


def recorded_modules():
    """-> the module set setup.json counts (one per person, every platform; choice aside), manifest order; no record -> non-group modules + each group's default member (the fresh-install default)."""
    m, rec = manifest(), setup_record()
    return [n for n in m if counted_in(n, m, rec)]


def module_on(name, rec=None, mod_root=None):
    """Module choice recorded -> on iff rules imported and counted_in (declined rules: all off); no "modules" recorded (no setup yet, an older record) -> counted_in for no record.
    lib/modules.mjs moduleOn decides the same for the hooks (tests/test_parity.py)."""
    m = manifest(mod_root)
    rec = setup_record() if rec is None else rec
    if not isinstance(rec, dict) or "modules" not in rec:
        return counted_in(name, m, {})
    return rec.get("choice") == "import" and counted_in(name, m, rec)


def apply(cfg, choice, modules=None, keep=None):
    """import | skip; modules / keep None = the recorded set. Both are recorded with either choice: skip on Claude still sets what the other platforms install."""
    refuse_unmigrated()
    mods = recorded_modules() if modules is None else pick_modules(modules)
    keep = pick_keep(keep, mods)
    dirs = link_group(cfg)
    refuse_legacy(dirs)
    conflicts = link_conflicts(dirs) + link_conflicts(dirs, "personal") if choice == "import" else []
    if conflicts:
        return {"conflicts": conflicts}
    copy_rules(mods, keep)
    changed = link_rules(dirs) if choice == "import" else []
    if choice == "skip":
        unlink_rules(cfg)
    personal = {}
    if choice == "import":  # the index loads with the rules: without the personal-memory rule it would be an unexplained list
        personal["store_created"] = init_store()
        personal["linked"] = [rules_link(d, "personal") for d in link_rules(dirs, "personal")] if os.path.isdir(link_dir("personal")) else []
    rec = {"version": plugin_version(), "rules_sha": rules_sha(mods), "choice": choice, "rules": installed_names(mods) if choice == "import" else "declined", "modules": mods, "offered": list(manifest()), **({"keep": keep} if keep else {})}
    others = {k: v for k, v in setup_record().items() if k in ("installed", "settings", "t3", "antigravity", "platforms")}  # the other steps' records outlive a rules choice
    write_record({**rec, **others})
    return {"linked": [rules_link(d) for d in changed], **({"personal": personal} if personal else {}), **rec}


def set_unchanged(rec):
    """-> True when this plugin ships the rule set rec installed: offered == the manifest's module names (no new module question) and installed == core names + the chosen modules' installed names in manifest order.
    Then only texts changed, which sync applies without asking. lib/rules.mjs setUnchanged decides the same (tests/test_parity.py)."""
    if not all(isinstance(rec.get(k), list) for k in ("installed", "modules", "offered")):
        return False
    m = list(manifest())
    return rec["offered"] == m and rec["installed"] == installed_names([n for n in m if n in rec["modules"]])


def sync_rules():
    """`sync`: the installed copies follow this plugin root (module docstring). Serialised on setup.json's lock: parallel session starts each start one."""
    nothing = {"written": [], "codex": [], "recorded": False}
    rec = setup_record()
    if not isinstance(rec.get("installed"), list) or split_pending(rec):  # before the lock: it would create <state>
        return nothing
    with locked(os.path.join(state_root(), "setup.json")):
        rec = setup_record()
        if not isinstance(rec.get("installed"), list) or split_pending(rec):
            return nothing
        keep = set(rec.get("keep") or [])
        if isinstance(rec.get("modules"), list):  # a group the record never offered: its default member joins the installed set now, not when the unanswered nudge is answered
            m = manifest()
            new = [module_name(n, m) for n in recorded_modules() if module_name(n, m) not in rec["installed"]]
            if new:
                rec = {**rec, "installed": rec["installed"] + new}
                write_record(rec)
        written = [r for r in rec["installed"] if r not in keep and os.path.isfile(source_file(r))
                   and write_if_changed(installed_path(r), read_bytes(source_file(r)))]
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import personal
        codex = personal.codex_sync()  # the override inlines <state>/rules: regenerated from the copies just written
        same = set_unchanged(rec)
        if same:
            shipped = rules_sha(rec["modules"])
            plats = {p: ({**r, "rules_sha": shipped} if p in PLATFORMS and isinstance(r, dict) and r.get("choice") == "import" else r) for p, r in (rec.get("platforms") or {}).items()}
            write_record({**rec, **({"rules_sha": shipped} if rec.get("choice") == "import" else {}), **({"platforms": plats} if "platforms" in rec else {})})
        return {"written": written, "codex": codex, "recorded": same}


# ---- other platforms: Antigravity rule files, Codex AGENTS.override.md + deny rules. One source: <state>/rules (copy_rules).
# Antigravity loads every ~/.gemini/config/rules/*.md with `trigger:` frontmatter (none -> silently dropped), cumulative with the user's own, 24,000 B per file after
# @[label](path) expansion. Codex reads <CODEX_HOME>/AGENTS.override.md instead of AGENTS.md (only the first non-empty file; no import syntax) -> the override is
# generated whole = AGENTS.md + rule texts; AGENTS.md itself is written only by drop-old on the user's yes. <CODEX_HOME>/rules/*.rules = command policy (Starlark prefix_rule).

PLATFORMS = ("claude", "antigravity", "codex")
AGY_MAX = 24000  # Antigravity per-file cap, bytes after import expansion; over it the file is truncated
AGY_USER_FILES = ("AGENTS.md", "GEMINI.md", "config/AGENTS.md", "config/GEMINI.md")  # global instruction files Antigravity loads besides config/rules/
OVR_HEAD = f"<!-- {NAME}:generated by /{NAME}:setup = AGENTS.md + ~/.{NAME}/rules; edit those, then rerun setup -->"
DENY_FILE = ("rules", f"{NAME}.rules")
DENY_HEAD = f"# {NAME}:generated by /{NAME}:setup from settings/snippets.json permissions.deny; rerun setup to update"
FAIL_WRITE = set()  # selftest only (--fail-write): canon paths whose write raises, to exercise the restore


def gemini_dir():
    return os.path.join(os.path.expanduser("~"), ".gemini")


def agy_rules_dir():
    return os.path.join(gemini_dir(), "config", "rules")


def agy_file(rule):
    """rule = a shared/ stem or PERSONAL: only shared/ reaches Antigravity's global rules."""
    return os.path.join(agy_rules_dir(), f"{NAME}-{rule}.md")


def shared_stems(rules):
    """-> stems of the installed names in shared/, in the given order: the part of an installed set a platform's global rules carry."""
    return [r.split("/", 1)[1] for r in rules if r.startswith("shared/")]


PERSONAL = "personal"  # agy file agent-pm-kit-personal.md imports the store's INDEX.md (no rule file of that name)


def agy_text(rule):
    """Import form: Antigravity inlines @[label](path) at load -> <state>/rules (or the store's INDEX.md for PERSONAL) stays the one copy, an update rewrites nothing here.
    Absolute path: the only form a live agy run was shown to load (`~/` rests on docs alone). Forward slashes: a backslash is a markdown escape inside the link."""
    src = personal_index() if rule == PERSONAL else installed_path(f"shared/{rule}")
    path = os.path.abspath(src).replace(os.sep, "/")
    return f"---\ntrigger: always_on\n---\n\n@[{rule}]({path})\n".encode()


AGY_INCLUDE = re.compile(r"@\[([^\]]*)\]\(([^)]+)\)")  # agy's own include pattern (a string in agy.exe, 2026-12): the path ends at the first ")"


def refuse_agy_path():
    """A state path agy cannot carry in @[label](path): ")" ends it early, a line break leaves the line. Spaces and "(" pass the pattern."""
    p = os.path.abspath(state_root())  # <state>/rules and the personal store both live under it
    if any(c in p for c in ")\r\n"):
        raise SystemExit(f"{NAME}: {p} holds \")\" or a line break: Antigravity's include @[label](path) would end the path there and load nothing; "
                         "answer skip for Antigravity (the import needs a home path without \")\")")


def user_files(plat):
    """-> instruction files of the user's own that the platform loads (scanned for older pm-kit text, never written but by drop-old)."""
    if plat == "antigravity":
        return [os.path.join(gemini_dir(), *f.split("/")) for f in AGY_USER_FILES]
    return [os.path.join(h, "AGENTS.md") for h in codex_homes()]


def older_pm_kit(path, every=False):
    """-> [{section, rule, match, found, total, start, end}] per section of path under a pm-kit rule heading. match "same": at least half its body lines are in that rule
    section (a heading over sub-sections only counts on the heading) -> pm-kit text, older or current. "differs" (only with every): fewer -> older pm-kit wording or the user's own,
    classified by the PM from both texts; dropped only when named (drop-old --sections)."""
    text = read_text(path)
    lines = text.split("\n")
    by_title = {}
    for rule, f, _ in all_sources():
        for t, body in sections(read_text(f)):  # a heading cut across audience files: one section, every part's lines, the first file's name
            first, seen = by_title.get(norm(t), (rule, set()))
            by_title[norm(t)] = (first, seen | {norm(x) for x in body if norm(x)})
    out = []
    for t, h, s, e in spans(lines):
        if h is None or norm(t) not in by_title:
            continue
        rule, theirs = by_title[norm(t)]
        mine = [norm(x) for x in lines[s:e] if norm(x)]
        found = sum(1 for x in mine if x in theirs)
        match = "same" if 2 * found >= len(mine) else "differs"
        if every or match == "same":
            out.append({"section": t, "rule": rule, "match": match, "found": found, "total": len(mine), "start": h, "end": e})
    return out


def drop_older(path, named=()):
    """Removes the "same" older_pm_kit sections from path, plus "differs" ones whose title is in named; bytes outside them stay (BOM, line ends). -> titles removed."""
    raw = read_bytes(path)
    want = {norm(n) for n in named}
    hits = [x for x in older_pm_kit(path, every=True) if x["match"] == "same" or norm(x["section"]) in want] if raw is not None else []
    if not hits:
        return []
    bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    eol = "\r\n" if "\r\n" in text else "\n"
    lines = text.replace("\r\n", "\n").split("\n")
    cut = {i for x in hits for i in range(x["start"], x["end"])}
    keep = [x for i, x in enumerate(lines) if i not in cut]
    if lines[-1] == "" and keep and keep[-1] != "":  # the cut took the final newline with the last section
        keep.append("")
    write_set([(path, (b"\xef\xbb\xbf" if bom else b"") + "\n".join(keep).replace("\n", eol).encode("utf-8"))])
    return [x["section"] for x in hits]


def refuse_older(plat):
    hits = [p for p in user_files(plat) if os.path.isfile(p) and older_pm_kit(p)]
    if hits:
        raise SystemExit(f"{NAME}: {', '.join(hits)} still holds pm-kit rule text (older pm-kit): the rules would load twice; show `compare --platform {plat}`, "
                         f"then on the user's yes run `drop-old --platform {plat}` (backup first), or answer skip")


def write_set(plan):
    """plan = [(path, bytes | None = delete)]. Writes, then verifies each; any failure puts every path back as it was (and removes dirs this call made), then raises. -> paths changed."""
    prev = {p: read_bytes(p) for p, _ in plan}
    made = []
    for p, _ in plan:
        d = os.path.dirname(p)
        while d and not os.path.isdir(d) and d not in made:
            made.append(d)
            d = os.path.dirname(d)
    changed = []
    try:
        for p, data in plan:
            if canon(p) in FAIL_WRITE:
                raise OSError(f"{p}: selftest write failure")
            if data is None:
                if os.path.lexists(p):
                    os.remove(p)
                    changed.append(p)
            elif write_if_changed(p, data):
                changed.append(p)
        bad = [p for p, data in plan if read_bytes(p) != data]
        if bad:
            raise OSError(f"verify failed: {', '.join(bad)}")
    except Exception as e:
        def restore_one(p):
            if prev[p] is None:
                if os.path.lexists(p):
                    os.remove(p)
            else:
                write_if_changed(p, prev[p])

        def remove_empty(d):
            if os.path.isdir(d) and not os.listdir(d):
                os.rmdir(d)

        files = [(p, lambda p=p: restore_one(p)) for p in prev]
        dirs = [(d, lambda d=d: remove_empty(d)) for d in sorted(made, key=len, reverse=True)]
        try:
            restore_files(files + dirs)
        except OSError as rollback:
            raise OSError(f"{e}; rollback incomplete: {rollback}") from e
        raise
    return changed


def platforms_record():
    return setup_record().get("platforms") or {}


def save_platform(key, value):
    """setup.json "platforms".<key> = value (None drops it); every other record stays."""
    rec = setup_record()
    p = dict(rec.get("platforms") or {})
    if value is None:
        p.pop(key, None)
    else:
        p[key] = value
    if p:
        rec["platforms"] = p
    else:
        rec.pop("platforms", None)
    write_record(rec)


def sha(data):
    return None if data is None else hashlib.sha256(data).hexdigest()


def agy_status(path, rule, recorded):
    """-> absent | ours (bytes setup writes now, or a sha setup recorded) | conflict (the user's own file under our name)."""
    b = read_bytes(path)
    if b is None:
        return "absent"
    return "ours" if b == agy_text(rule) or sha(b) in recorded else "conflict"


def agy_paths():
    """-> {stem: path} for every shared/ core rule and every module plus every agent-pm-kit-*.md already in the rules dir."""
    out = {n.split("/", 1)[1]: None for n, _ in rule_files() if n.startswith("shared/")}
    out.update({n: None for n in manifest()})  # a pm or workers module: its file from an older set is removed
    out[PERSONAL] = None
    for f in glob.glob(os.path.join(agy_rules_dir(), f"{NAME}-*.md")):
        out[os.path.basename(f)[len(NAME) + 1:-3]] = None
    return {r: agy_file(r) for r in sorted(out)}


# T3 Code runs `agy acp --gemini-dir <instance>` and brings no config/rules/ into <instance>; agy also loads the folders <instance>/config/rules.json
# lists -> one entry there naming ~/.gemini/config/rules. The file is otherwise the user's: only an entry setup added (platforms.antigravity.t3) is ever removed.
def t3_instances():
    return sorted(d for d in glob.glob(os.path.join(os.path.expanduser("~"), ".t3", "userdata", "providers", "antigravity", "*")) if os.path.isdir(d))


def t3_manifest(inst):
    return os.path.join(inst, "config", "rules.json")


def t3_read(path):
    """-> (object, indexes of the entries naming the rules dir); absent -> ({}, []); not {"entries": [...]}-shaped JSON -> (None, [])."""
    raw = read_bytes(path)
    if raw is None:
        return {}, []
    try:
        obj = json.loads(raw.decode("utf-8-sig"))
    except ValueError:
        return None, []
    if not isinstance(obj, dict) or not isinstance(obj.get("entries", []), list):
        return None, []
    me = canon(agy_rules_dir())
    return obj, [i for i, e in enumerate(obj.get("entries", [])) if isinstance(e, dict) and isinstance(e.get("path"), str) and canon(e["path"]) == me]


def t3_status(inst):
    """-> own_rules (the instance has config/rules/: an entry would load the rules twice) | conflict (unparseable) | present | missing."""
    if os.path.isdir(os.path.join(inst, "config", "rules")):
        return "own_rules"
    obj, mine = t3_read(t3_manifest(inst))
    return "conflict" if obj is None else "present" if mine else "missing"


def t3_plan(on, recorded):
    """on: every instance gets the entry, but one with its own config/rules/ loses setup's; off: setup's entries go. recorded = {canon(rules.json): {"created": setup made the file}}.
    -> (write_set plan, the new record, conflicts, instances skipped for their own config/rules/)."""
    plan, rec, conflicts, skipped = [], dict(recorded), [], []
    for inst in t3_instances():
        p = t3_manifest(inst)
        key, st = canon(p), t3_status(inst)
        add = on and st != "own_rules"
        if on and st == "own_rules":
            skipped.append(inst)
        if not add and key not in rec:
            continue
        obj, mine = t3_read(p)
        if obj is None:
            conflicts.append({"path": p, "status": "conflict", "detail": 'not {"entries": [...]} JSON: left unchanged; fix or move it aside, then rerun'})
        elif add and not mine:
            rec[key] = {"created": read_bytes(p) is None}
            obj["entries"] = obj.get("entries", []) + [{"path": os.path.abspath(agy_rules_dir()).replace(os.sep, "/")}]
            plan.append((p, (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode("utf-8")))
        elif not add:
            created = rec.pop(key)["created"]
            if mine:
                obj["entries"] = [e for i, e in enumerate(obj["entries"]) if i not in mine]
                plan.append((p, None if created and obj == {"entries": []} else (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode("utf-8")))
    return plan, rec, conflicts, skipped


def codex_paths(h):
    return os.path.join(h, "AGENTS.md"), os.path.join(h, "AGENTS.override.md"), os.path.join(h, *DENY_FILE)


def ours_head(path, head):
    """-> absent | ours (first line is our generated header) | conflict."""
    b = read_bytes(path)
    if b is None:
        return "absent"
    return "ours" if b.decode("utf-8-sig", "replace").split("\n", 1)[0].rstrip("\r") == head else "conflict"


def codex_override(agents_md, rules):
    """-> AGENTS.override.md bytes: header, the user's AGENTS.md as it is, the text of each shared/ rule of the installed names rules from <state>/rules/shared, then the personal store's INDEX.md when present.
    Codex has no import syntax -> the index is copied in; personal.py sync regenerates the override through this function after each index change."""
    own = read_text(agents_md).rstrip("\n")
    parts = [OVR_HEAD] + ([own] if own.strip() else []) + [read_text(installed_path(f"shared/{r}")).rstrip("\n") for r in sorted(shared_stems(rules))]  # by name, as Claude's rules/ dir and agy's file names; no text depends on the order
    index = read_text(personal_index()).rstrip("\n")
    parts += [index] if index.strip() else []
    return ("\n\n".join(parts) + "\n").encode("utf-8")


def platform_compare(plat):
    """Read-only. -> {present, ...}: per target the pm-kit files' status and the user's files' older pm-kit sections (text included for the preview)."""
    def olds(paths):
        out = []
        for p in paths:
            if os.path.isfile(p):
                lines = read_text(p).split("\n")
                for x in older_pm_kit(p, every=True):
                    row = {"path": p, "section": x["section"], "rule": x["rule"], "match": x["match"], "found": x["found"], "total": x["total"],
                           "user_text": "\n".join(lines[x["start"]:x["end"]]).strip()}
                    if x["match"] == "differs":
                        row["rule_text"] = next(("\n".join(b).strip() for t, b in sections(read_text(source_file(x["rule"]))) if norm(t) == norm(x["section"])), "")
                    out.append(row)
        return out

    rec = platforms_record().get(plat) or {}
    if plat == "antigravity":
        if not os.path.isdir(gemini_dir()):
            return {"present": False}
        recorded = set((rec.get("files") or {}).values())
        files = [{"rule": r, "path": p, "status": agy_status(p, r, recorded)} for r, p in agy_paths().items()]
        t3 = [{"dir": d, "path": t3_manifest(d), "status": t3_status(d)} for d in t3_instances()]
        return {"present": True, "dir": gemini_dir(), "files": files, **({"t3": t3} if t3 else {}), "older_pm_kit": olds(user_files(plat)),
                "recorded": {k: rec.get(k) for k in ("choice", "rules")} if rec else None}
    homes = codex_homes()
    if not homes:
        return {"present": False}
    out = []
    for h in homes:
        agents, ovr, deny = codex_paths(h)
        mine = (rec.get("homes") or {}).get(canon(h))
        out.append({"dir": h, "agents_md": agents if os.path.isfile(agents) else None, "override": ours_head(ovr, OVR_HEAD), "deny_rules": ours_head(deny, DENY_HEAD),
                    "agents_md_changed": None if mine is None else mine.get("agents_md_sha") != sha(read_bytes(agents)), "older_pm_kit": olds([agents])})
    return {"present": True, "homes": out, "recorded": {k: rec.get(k) for k in ("choice", "rules")} if rec else None}


def platform_apply(plat, choice, store_root=None, keep=None, *, update_t3=True):
    """import: writes the pm-kit files of every target of plat from the installed set (core + the modules setup.json records), creates the personal store when absent; skip: records "declined", writes nothing
    (antigravity: takes setup's entry out of each T3 instance's config/rules.json again).
    keep None = the recorded kept names; a list is recorded (either choice).
    store_root (codex import only): True / False adds / removes the store in each home's writable_roots (codex_store_root); None leaves it.
    update_t3 (Antigravity import): False leaves the T3 manifests and their ownership as recorded.
    Conflicts -> {conflicts}, nothing changed. Refuses while a file the platform loads holds older pm-kit text (refuse_older). Absent platform -> {present: false}."""
    if not platform_compare(plat)["present"]:
        return {"present": False}
    refuse_unmigrated()
    mods = recorded_modules()
    kept = pick_keep(keep, mods)
    rules = installed_names(mods) if choice == "import" else None
    if rules is not None:
        refuse_older(plat)
    head = {"version": plugin_version(), "rules_sha": rules_sha(mods), "choice": choice, "rules": "declined" if rules is None else rules}
    rec = platforms_record().get(plat) or {}
    if plat == "antigravity":
        if rules is None:
            plan, t3, conflicts, _ = t3_plan(False, rec.get("t3") or {})
            changed = write_set(plan)
            if keep is not None:
                save_keep(kept)
            save_platform(plat, {**head, "files": rec.get("files") or {}, **({"t3": t3} if t3 else {})})
            return {"written": changed, **head, **({"conflicts": conflicts} if conflicts else {})}
        refuse_agy_path()
        recorded = set((rec.get("files") or {}).values())
        inlined = {r: installed_path(r) for r in rules if r.startswith("shared/")}
        inlined = {r: p if r in kept and os.path.isfile(p) else source_file(r) for r, p in inlined.items()}  # the text agy will load
        big = [f"{r}.md ({os.path.getsize(p)} B)" for r, p in inlined.items() if os.path.getsize(p) > AGY_MAX]
        if big:
            raise SystemExit(f"{NAME}: over Antigravity's {AGY_MAX} B per-file cap (would be truncated): {', '.join(big)}")
        plan, conflicts = [], []
        for r, p in agy_paths().items():
            st = agy_status(p, r, recorded)
            want = agy_text(r) if r in shared_stems(rules) or r == PERSONAL else None
            if st == "conflict":
                if want is not None:
                    conflicts.append({"path": p, "status": st, "detail": "not ours: never replaced; move it aside, then rerun"})
                continue
            plan.append((p, want))
        t3_writes, t3, t3_conflicts, skipped = [], rec.get("t3"), [], []
        if update_t3:
            t3_writes, t3, t3_conflicts, skipped = t3_plan(True, t3 or {})
        if conflicts or t3_conflicts:
            return {"conflicts": conflicts + t3_conflicts}
        copy_rules(mods, kept)
        if keep is not None:
            save_keep(kept)
        created = init_store()
        changed = write_set(plan + t3_writes)
        t3_record = {"t3": t3} if t3 or (not update_t3 and "t3" in rec) else {}
        save_platform(plat, {**head, "dir": gemini_dir(), "files": {os.path.basename(p): sha(d) for p, d in plan if d is not None}, **t3_record})
        return {"written": changed, "store_created": created, **({"t3_own_rules": skipped} if skipped else {}), **head}
    homes = codex_homes()
    if rules is None:
        if keep is not None:
            save_keep(kept)
        save_platform(plat, {**head, "homes": rec.get("homes") or {}})
        return {"written": [], **head}
    conflicts = [{"path": codex_paths(h)[1], "status": "conflict", "detail": "AGENTS.override.md not written by setup: never replaced; merge it into AGENTS.md or move it aside, then rerun"}
                 for h in homes if ours_head(codex_paths(h)[1], OVR_HEAD) == "conflict"]
    if conflicts:
        return {"conflicts": conflicts}
    copy_rules(mods, kept)
    if keep is not None:
        save_keep(kept)
    created = init_store()  # before the overrides: each carries the store's INDEX.md as its tail
    plan = [(codex_paths(h)[1], codex_override(codex_paths(h)[0], rules)) for h in homes]
    changed = write_set(plan)
    save_platform(plat, {**head, "homes": {canon(h): {"agents_md_sha": sha(read_bytes(codex_paths(h)[0]))} for h in homes}})
    out = {"written": changed, "store_created": created, **head}
    if store_root is not None:
        out["store_root"] = codex_store_root(store_root)
    return out


# ---- Codex writable root for the personal store (D2, on the user's yes). workspace-write lets Codex write only under the workspace, temp and
# [sandbox_workspace_write] writable_roots (probe 2026-12-07, codex-cli 0.174.0, `codex sandbox`: a dir outside both denied, allowed once listed) -> a Codex PM can write entries and run sync.
WR_TABLE, WR_KEY = "sandbox_workspace_write", "writable_roots"


def store_root_value():
    return personal_store().replace(os.sep, "/")


def wr_line(items):
    return f"{WR_KEY} = [" + ", ".join(json.dumps(x, ensure_ascii=False) for x in items) + "]"


def wr_roots(text):
    """-> (list of writable_roots, the key's line is one line) from config text; key absent -> ([], True)."""
    import tomllib
    try:
        cur = (tomllib.loads(text).get(WR_TABLE) or {}).get(WR_KEY)
    except ValueError:
        return None, False
    if cur is None:
        return [], True
    one = any(re.match(rf"\s*{WR_KEY}\s*=\s*\[[^\]]*\]\s*(#.*)?$", l) for l in text.splitlines())
    return (cur if isinstance(cur, list) else None), one


def codex_store_root(on):
    """on: adds the store to writable_roots in each Codex home's config.toml (recorded in setup.json platforms."codex-store-root" per file: whether setup created the key);
    off: removes what setup added. A config that is no TOML, a non-list value or a multi-line array -> conflict, kept. -> {written, conflicts}."""
    rec = dict(platforms_record().get("codex-store-root") or {})
    me, out = store_root_value(), {"written": [], "conflicts": []}
    for h in codex_homes():
        p = os.path.join(h, "config.toml")
        text = (read_bytes(p) or b"").decode("utf-8-sig")
        roots, one = wr_roots(text)
        mine = [x for x in (roots or []) if isinstance(x, str) and canon(x) == canon(me)]
        if on and mine or not on and canon(p) not in rec:
            continue
        if roots is None or not one:
            out["conflicts"].append({"path": p, "detail": f"[{WR_TABLE}] {WR_KEY} is not a one-line list: add {me} by hand"})
            continue
        if on:
            new, rec[canon(p)] = toml_set(text, WR_TABLE, wr_line(roots + [me]), WR_KEY), {"created_key": not roots}
        else:
            rest = [x for x in roots if x not in mine]
            new = toml_set(text, WR_TABLE, wr_line(rest), WR_KEY) if rest or not rec[canon(p)].get("created_key") else toml_del(text, WR_TABLE, WR_KEY)
            rec.pop(canon(p))
        if write_if_changed(p, new.encode("utf-8")):
            out["written"].append(p)
    save_platform("codex-store-root", rec or None)
    return out


def deny_rules_text():
    """settings/snippets.json permissions.deny `Bash(<cmd> *)` entries -> Codex prefix_rule(..., decision="forbidden"); Codex matches an exact token prefix, as Claude's `<cmd> *` does."""
    with open(SNIPPETS, encoding="utf-8") as f:
        deny = json.load(f)["permissions"]["deny"]
    out = [DENY_HEAD]
    for d in deny:
        m = re.fullmatch(r"Bash\((.+?)(?: \*)?\)", d)
        if not m:
            continue
        toks = m.group(1).split()
        q = json.dumps(toks)
        out.append(f"prefix_rule(\n    pattern = {q},\n    decision = \"forbidden\",\n    justification = {json.dumps(NAME + ': never skip git hooks or signing')},\n"
                   f"    match = [{json.dumps(toks + ['x'])}],\n)")
    return ("\n\n".join(out) + "\n").encode("utf-8")


def codex_deny():
    """Writes <home>/rules/agent-pm-kit.rules in every Codex home (settings step). A file there not written by setup = conflict, nothing changed.
    Verified with `codex execpolicy check` when codex is on PATH: the first deny command must come back forbidden."""
    homes = codex_homes()
    if not homes:
        return {"present": False}
    conflicts = [{"path": codex_paths(h)[2], "status": "conflict"} for h in homes if ours_head(codex_paths(h)[2], DENY_HEAD) == "conflict"]
    if conflicts:
        return {"conflicts": conflicts}
    text = deny_rules_text()
    changed = write_set([(codex_paths(h)[2], text) for h in homes])
    save_platform("codex-deny", {"homes": [canon(h) for h in homes]})
    codex = shutil.which("codex")
    verified = "codex not found"
    if codex:
        cmd = re.findall(r'pattern = (\[.*?\])', text.decode())[0]
        r = subprocess.run([codex, "execpolicy", "check", "--rules", codex_paths(homes[0])[2], "--", *json.loads(cmd), "x"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
        try:
            verified = json.loads(r.stdout).get("decision") or "no decision"
        except ValueError:
            verified = f"rc {r.returncode}: {(r.stderr or r.stdout).strip()[-200:]}"
    return {"written": changed, "execpolicy": verified}


def platform_remove(plat):
    """Deletes setup's own files of plat (ours only; a conflict is listed as kept); the user's files are never touched. -> {removed, kept}."""
    out = {"removed": [], "kept": []}
    if plat == "antigravity":
        recorded = set(((platforms_record().get(plat) or {}).get("files") or {}).values())
        for r, p in agy_paths().items():
            st = agy_status(p, r, recorded)
            if st == "ours":
                out["removed"] += write_set([(p, None)])
            elif st == "conflict":
                out["kept"].append({"path": p, "status": st})
        plan, _, conflicts, _ = t3_plan(False, (platforms_record().get(plat) or {}).get("t3") or {})
        changed = write_set(plan)
        for p, data in plan:
            if p in changed:
                out["removed" if data is None else "edited"] = out.get("removed" if data is None else "edited", []) + [p]
        out["kept"] += [{"path": c["path"], "status": c["status"]} for c in conflicts]
        save_platform(plat, None)
        return out
    for h in codex_homes():
        for p, hd in ((codex_paths(h)[1], OVR_HEAD), (codex_paths(h)[2], DENY_HEAD)):
            st = ours_head(p, hd)
            if st == "ours":
                out["removed"] += write_set([(p, None)])
            elif st == "conflict":
                out["kept"].append({"path": p, "status": st})
    out["store_root"] = codex_store_root(False)
    save_platform(plat, None)
    save_platform("codex-deny", None)
    return out


def platform_targets(plat):
    """-> every path setup may write for plat: what backup --platform saves."""
    if plat == "antigravity":
        return user_files(plat) + list(agy_paths().values()) + [t3_manifest(d) for d in t3_instances()]
    return [p for h in codex_homes() for p in (*codex_paths(h), os.path.join(h, "config.toml"))]


def backup_files(paths):
    """Backup of named files -> <state>/backup/<time>/ with manifest {kind: files, files: [{path, existed, saved}]}; `restore DIR` puts them back, removes those that did not exist."""
    d = new_backup_dir()
    files = []
    for k, p in enumerate(paths):
        data = read_bytes(p)
        rec = {"path": os.path.abspath(p), "existed": data is not None}
        if data is not None:
            rec["saved"] = f"f{k}-{os.path.basename(p)}"
            write_bytes(os.path.join(d, rec["saved"]), data)
        files.append(rec)
    with open(os.path.join(d, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({"kind": "files", "files": files}, f, indent=1)
    return d


# ---- settings

def merge(cur, snip, path, take, report, keys=()):
    """report["ops"]: what changed, structured for remove (set = key added, append = array item added, take = scalar replaced)."""
    for k, v in snip.items():
        p, kp = (f"{path}.{k}" if path else k), [*keys, k]
        if k not in cur:
            cur[k] = v
            report["added"].append(p)
            report["ops"].append({"op": "set", "path": kp, "value": v})
        elif isinstance(v, dict) and isinstance(cur[k], dict):
            merge(cur[k], v, p, take, report, kp)
        elif isinstance(v, list) and isinstance(cur[k], list):
            for item in v:
                if item not in cur[k]:
                    cur[k].append(item)
                    report["added"].append(f"{p}[]={json.dumps(item)}")
                    report["ops"].append({"op": "append", "path": kp, "item": item})
        elif cur[k] != v:
            if p in take:
                report["taken"].append({"path": p, "was": cur[k], "now": v})
                report["ops"].append({"op": "take", "path": kp, "was": cur[k], "now": v})
                cur[k] = v
            else:
                report["conflicts"].append({"path": p, "current": cur[k], "snippet": v})


def setup_record():
    return read_json(os.path.join(state_root(), "setup.json"))


def write_record(rec):
    write_if_changed(os.path.join(state_root(), "setup.json"), (json.dumps(rec, indent=1, ensure_ascii=False) + "\n").encode("utf-8"))


def read_settings(path):
    raw = read_bytes(path)
    return json.loads(raw.decode("utf-8-sig")) if raw and raw.strip() else {}


def dump_settings(path, obj):
    return write_if_changed(path, (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))


def module_keys():
    """-> {snippet key: module} for every settings key a rule module owns (manifest settings_keys)."""
    return {k: n for n, e in manifest().items() for k in e["settings_keys"]}


def settings(cfg, keys, take):
    """Merges the snippets (keys: a subset). A key whose module is off: not merged, listed in "skipped", setup's earlier change there reverted where unchanged ("off_reverted")."""
    with open(SNIPPETS, encoding="utf-8") as f:
        snip = json.load(f)
    if keys:
        missing = [k for k in keys if k not in snip]
        if missing:
            raise SystemExit(f"no snippet for: {', '.join(missing)}; have: {', '.join(snip)}")
    owned = module_keys()
    off = [k for k in (keys or snip) if k in owned and not module_on(owned[k])]
    snip = {k: snip[k] for k in (keys or snip) if k not in off}
    undone = revert_settings(cfg, only=set(off)) if off else None
    path = os.path.join(cfg, "settings.json")
    existed = read_bytes(path) is not None
    cur = read_settings(path)
    orig = json.loads(json.dumps(cur))
    report = {"added": [], "taken": [], "conflicts": [], "ops": []}
    merge(cur, snip, "", set(take), report)
    report["changed"] = cur != orig and write_if_changed(path, (json.dumps(cur, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    ops = report.pop("ops")
    if ops:  # setup.json "settings" {canon cfg: {created, ops}}: what remove reverts
        rec = setup_record()
        mine = rec.setdefault("settings", {}).setdefault(canon(cfg), {"created": not existed, "ops": []})
        mine["ops"] += ops
        write_record(rec)
    if off:
        report["skipped"] = [{"key": k, "module": owned[k]} for k in off]
        report["off_reverted"] = undone
    return report


def _at(obj, keys):
    """-> (parent dict, last key) when every parent along keys is an object, else (None, None)."""
    for k in keys[:-1]:
        obj = obj.get(k) if isinstance(obj, dict) else None
    return (obj, keys[-1]) if isinstance(obj, dict) else (None, None)


def revert_settings(cfg, only=None):
    """Undoes the settings ops setup recorded for cfg, newest first, each only where the value is still the one setup wrote; a settings.json setup created and left empty is removed.
    only: top-level keys whose ops go (the rest stay recorded); None = every op. -> {reverted: [dotted], kept: [dotted, changed since]}."""
    rec = setup_record()
    mine = rec.get("settings", {}).pop(canon(cfg), None)
    out = {"reverted": [], "kept": []}
    if mine and only is not None:
        rest = [op for op in mine["ops"] if op["path"][0] not in only]
        if len(rest) == len(mine["ops"]):
            return out
        if rest:
            rec["settings"][canon(cfg)] = {**mine, "ops": rest}
        mine = {**mine, "ops": [op for op in mine["ops"] if op["path"][0] in only]}
    if not mine:
        return out
    path = os.path.join(cfg, "settings.json")
    cur = read_settings(path)
    orig = json.loads(json.dumps(cur))
    for op in reversed(mine["ops"]):
        parent, k = _at(cur, op["path"])
        name = ".".join(op["path"]) + (f"[]={json.dumps(op['item'])}" if op["op"] == "append" else "")
        here = parent is not None and k in parent
        if op["op"] == "set" and here and parent[k] == op["value"]:
            del parent[k]
        elif op["op"] == "append" and here and isinstance(parent[k], list) and op["item"] in parent[k]:
            parent[k].remove(op["item"])
        elif op["op"] == "take" and here and parent[k] == op["now"]:
            parent[k] = op["was"]
        else:
            out["kept"].append(name)
            continue
        out["reverted"].append(name)
    if mine.get("created") and cur == {}:
        if read_bytes(path) is not None:
            os.remove(path)
    elif cur != orig:
        dump_settings(path, cur)
    if not rec["settings"]:
        rec.pop("settings")
    write_record(rec)
    return out


# ---- project memory: project facts live in docs/.agent only; each platform's own memory is turned off where it has a switch

# Codex project layer <root>/.codex/config.toml: these keys false turn memory off for the project; loaded only while a user config trusts it,
# [projects.'<abs root>'] trust_level = "trusted", else silently ignored (probe codex-cli 0.174.0, 2026-12-07). Store: one per CODEX_HOME, global.
CODEX_OFF = (("features", "memories"), ("memories", "use_memories"), ("memories", "generate_memories"))
AGY_MEMORY_RULE = (b"---\ntrigger: always_on\n---\n\n"
                   b"Do not store facts about this project in Knowledge Items: they live in docs/.agent of this project, where every platform's agent reads them.\n")
AGY_MEMORY_FILE = (".agents", "rules", f"{NAME}-memory.md")  # workspace rule dir Antigravity loads from cwd up to the .git root; Knowledge has no switch


PROJECT_SETTINGS = ("settings.json", "settings.local.json")  # read at the checkout Claude runs in; a linked worktree does not read the main checkout's (probe 2026-12-07, 2.1.337) (= lib/memory.mjs)


def project_key(root):
    """Claude Code's dir name for a project under <config>/projects/: every char but [A-Za-z0-9] -> "-" (= lib/memory.mjs projectKey). Very long paths get a hash suffix upstream: not handled."""
    return re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(root))


def memory_dir(cfg, root):
    return os.path.join(cfg, "projects", project_key(root), "memory")


def claude_project_file(root):
    return os.path.join(root, ".claude", "settings.json")


def claude_memory(root):
    """-> per config dir {dir, on, files}: on = settings.json autoMemoryEnabled is not false; files = the project's store, sorted. Env CLAUDE_CODE_DISABLE_AUTO_MEMORY counts as off."""
    env_off = os.environ.get("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "") not in ("", "0", "false")
    out = []
    for cfg in config_dirs(os.path.expanduser("~")):
        try:
            on = all(read_settings(f).get("autoMemoryEnabled") is not False for f in [os.path.join(cfg, "settings.json")] + [os.path.join(root, ".claude", n) for n in PROJECT_SETTINGS])
        except ValueError:
            on = None  # unreadable settings file: unknown
        d = memory_dir(cfg, root)
        files = sorted(os.path.join(d, f) for f in os.listdir(d) if os.path.isfile(os.path.join(d, f))) if os.path.isdir(d) else []
        out.append({"dir": cfg, "on": False if env_off else on, "files": files})
    return out


def read_toml(path):
    import tomllib
    try:
        return tomllib.loads((read_bytes(path) or b"").decode("utf-8-sig"))
    except ValueError:
        return {}


def codex_project_file(root):
    return os.path.join(root, ".codex", "config.toml")


def codex_trusted(home, root):
    """-> True when <home>/config.toml has [projects.'<root>'] trust_level = "trusted" (path compared canonically)."""
    return any(canon(k) == canon(root) and isinstance(v, dict) and v.get("trust_level") == "trusted" for k, v in (read_toml(os.path.join(home, "config.toml")).get("projects") or {}).items())


def codex_keys(t):
    return {f"{tb}.{k}": (t.get(tb) or {}).get(k) if isinstance(t.get(tb), dict) else None for tb, k in CODEX_OFF}


def codex_memory(root):
    """-> {project: {file, keys}, homes: [{home, trusted, keys, on}]}: keys = raw values (null = unset); on = some key true in the user config and not every project key false
    while trusted, or a project key true while trusted (the project layer wins only when trusted)."""
    proj = codex_keys(read_toml(codex_project_file(root)))
    homes = []
    for h in codex_homes():
        user, trusted = codex_keys(read_toml(os.path.join(h, "config.toml"))), codex_trusted(h, root)
        eff = {k: (proj[k] if trusted and proj[k] is not None else user[k]) for k in user}
        homes.append({"home": h, "trusted": trusted, "keys": user, "on": any(v is True for v in eff.values())})
    return {"project": {"file": codex_project_file(root), "keys": proj}, "homes": homes}


def memory_status(root):
    agy = os.path.join(root, *AGY_MEMORY_FILE)
    return {"project": os.path.abspath(root), "claude": claude_memory(root), "codex": codex_memory(root),
            "antigravity": {"present": os.path.isdir(gemini_dir()), "rule": agy if read_bytes(agy) == AGY_MEMORY_RULE else None,
                            "store": "Knowledge Items: one global pool, entries not identifiable per project"}}


def memory_targets(plat, root):
    """-> files `memory off` may write for plat: what it backs up first."""
    if plat == "claude":
        return [claude_project_file(root)]
    if plat == "codex":
        return [codex_project_file(root)] + [os.path.join(h, "config.toml") for h in codex_homes()]
    return [os.path.join(root, *AGY_MEMORY_FILE)]


def toml_del(text, header, key):
    """-> text without the `key =` line under table [header]; a table left with no line goes too (setup made it). Line ends kept."""
    lines, start = text.splitlines(keepends=True), None
    for i, l in enumerate(lines):
        m = re.match(r"\s*\[([^\[\]]+)\]\s*(#.*)?$", l)
        if m:
            start = i if m.group(1).strip() == header else None
        elif start is not None and re.match(rf"\s*{re.escape(key)}\s*=", l):
            del lines[i]
            j = start + 1
            while j < len(lines) and not lines[j].strip():
                j += 1
            if j == len(lines) or re.match(r"\s*\[", lines[j]):
                del lines[start:j]
            return "".join(lines)
    return text


def toml_set(text, header, line, key):
    """-> text with `line` under table [header]: the line holding `key =` replaced, else inserted after the header, else the table appended. Line ends kept."""
    lines = text.splitlines(keepends=True)
    nl = "\r\n" if "\r\n" in text else "\n"
    for i, l in enumerate(lines):
        m = re.match(r"\s*\[([^\[\]]+)\]\s*(#.*)?$", l)
        if m and m.group(1).strip() == header:
            j = i + 1
            while j < len(lines) and not re.match(r"\s*\[", lines[j]):
                if re.match(rf"\s*{re.escape(key)}\s*=", lines[j]):
                    lines[j] = line + nl
                    return "".join(lines)
                j += 1
            lines.insert(i + 1, line + nl)
            return "".join(lines)
    if text and not text.endswith(("\n", "\r\n")):
        text += nl
    return text + (nl if text else "") + f"[{header}]" + nl + line + nl


def codex_toml_off(text):
    """-> text with every CODEX_OFF key = false."""
    for tb, k in CODEX_OFF:
        text = toml_set(text, tb, f"{k} = false", k)
    return text


def toml_key(s):
    """TOML quoted key: literal '...' (Codex's own form) unless s holds a quote, then a basic string."""
    return f"'{s}'" if "'" not in s and "\n" not in s else json.dumps(s)


def json_set_top(text, key, lit):
    """-> text with "key": lit appended as the last member (caller: key absent, text one JSON object). Other members, order, indent and line ends kept; a one-line object stays one line; blank text -> new 2-space object."""
    nl = "\r\n" if "\r\n" in text else "\n"
    body = text.rstrip()
    if not body:
        return "{" + nl + '  "' + key + '": ' + lit + nl + "}" + nl
    tail, inner = text[len(body):], body[:-1].rstrip()  # body ends with the object's "}"
    sep = "" if inner.endswith("{") else ","
    if "\n" not in body:
        return inner + sep + f'"{key}":{lit}' + "}" + tail
    m = re.search(r"\n([ \t]+)\S", text)
    return inner + sep + nl + (m.group(1) if m else "  ") + f'"{key}": {lit}' + nl + "}" + tail


def memory_off(plat, root):
    """Turns plat's memory off for the project at root, backup first, idempotent; one function per platform (claude_memory_off, codex_memory_off, agy_memory_off). -> {backup, written, conflicts?}."""
    fn = {"claude": claude_memory_off, "codex": codex_memory_off}.get(plat, agy_memory_off)
    return {"backup": backup_files(memory_targets(plat, root)), **fn(root)}


def record_write(key, p, new):
    """Writes p = new, keeping the first prior bytes in setup.json platforms.<key> for memory_remove. -> True when written."""
    old = read_bytes(p)
    if old == new:
        return False
    rec = platforms_record().get(key) or {}
    rec.setdefault(canon(p), {"was": None if old is None else old.decode("utf-8")})["now"] = sha(new)
    write_if_changed(p, new)
    save_platform(key, rec)
    return True


def claude_memory_off(root):
    """Claude: autoMemoryEnabled false in <root>/.claude/settings.json, the tracked file (git brings it to every clone and linked worktree; settings.local.json is per checkout).
    key absent -> appended (json_set_top); false -> unchanged; another value -> conflicts, kept, rc 1. -> {written, conflicts}."""
    p = claude_project_file(root)
    raw = read_bytes(p) or b""
    try:
        cur = read_settings(p)
    except ValueError as e:
        raise SystemExit(f"memory off --platform claude: {p} is not valid JSON ({e}); nothing written")
    if not isinstance(cur, dict):
        raise SystemExit(f"memory off --platform claude: {p} is not a JSON object; nothing written")
    if "autoMemoryEnabled" in cur:
        return {"written": [], "conflicts": [] if cur["autoMemoryEnabled"] is False else [{"path": p, "autoMemoryEnabled": cur["autoMemoryEnabled"]}]}
    bom = b"\xef\xbb\xbf" if raw.startswith(b"\xef\xbb\xbf") else b""
    new = bom + json_set_top(raw.decode("utf-8-sig"), "autoMemoryEnabled", "false").encode("utf-8")
    return {"written": [p] if record_write("memory-claude", p, new) else [], "conflicts": []}


def codex_memory_off(root):
    """Codex: every CODEX_OFF key false in <root>/.codex/config.toml (tracked in the repo), then the trust entry the project layer needs (manager 2026-12-07):
    [projects.'<root>'] trust_level = "trusted" in each Codex home's config.toml lacking it; another trust_level there -> conflicts, never overwritten. -> {written, conflicts}."""
    p = codex_project_file(root)
    new = codex_toml_off((read_bytes(p) or b"").decode("utf-8-sig")).encode("utf-8")
    out = {"written": [p] if record_write("memory-codex", p, new) else [], "conflicts": []}
    for h in codex_homes():
        hp = os.path.join(h, "config.toml")
        if codex_trusted(h, root):
            continue
        other = [v.get("trust_level") for k, v in (read_toml(hp).get("projects") or {}).items() if canon(k) == canon(root) and isinstance(v, dict)]
        if other:
            out["conflicts"].append({"path": hp, "trust_level": other[0]})
            continue
        text = (read_bytes(hp) or b"").decode("utf-8-sig")
        if record_write("memory-codex-trust", hp, toml_set(text, f"projects.{toml_key(os.path.abspath(root))}", 'trust_level = "trusted"', "trust_level").encode("utf-8")):
            out["written"].append(hp)
    return out


def agy_memory_off(root):
    """Antigravity: no switch; <root>/.agents/rules/agent-pm-kit-memory.md tells the agent not to store project facts in Knowledge. -> {written, conflicts?}."""
    p = os.path.join(root, *AGY_MEMORY_FILE)
    cur = read_bytes(p)
    if cur is not None:
        return {"written": []} if cur == AGY_MEMORY_RULE else {"written": [], "conflicts": [p]}
    record_write("memory-antigravity", p, AGY_MEMORY_RULE)
    return {"written": [p]}


def memory_remove():
    """Reverts `memory off` on every platform, each file only while it still holds what setup wrote. -> {reverted, kept}."""
    out = {"reverted": [], "kept": []}
    for plat in ("claude", "codex", "codex-trust", "antigravity"):
        for p, r in (platforms_record().get(f"memory-{plat}") or {}).items():
            if sha(read_bytes(p)) != r["now"]:
                out["kept"].append(p)
            elif r["was"] is None:
                os.remove(p)
                out["reverted"].append(p)
            else:
                write_if_changed(p, r["was"].encode("utf-8"))
                out["reverted"].append(p)
        save_platform(f"memory-{plat}", None)
    return out


def memory_delete(root, files):
    """Deletes named files of the project's Claude stores only (after the PM moved their facts, on the manager's yes); backup first. Any name outside the stores -> refused, nothing deleted."""
    stores = {canon(f) for e in claude_memory(root) for f in e["files"]}
    bad = [f for f in files if canon(f) not in stores]
    if bad:
        raise SystemExit(f"memory delete: not a file of this project's Claude memory store: {', '.join(bad)}; see `memory list`")
    d = backup_files(files)
    for f in files:
        if os.path.exists(f):
            os.remove(f)
    return {"backup": d, "deleted": files}


# ---- config links: several Claude config dirs share one setup

def is_link(p):
    """Symlink or Windows junction: removing it never touches the target."""
    try:
        st = os.lstat(p)
    except OSError:
        return False
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & REPARSE)


def remove_link(p):
    """Removes the link itself: os.unlink refuses a junction on Windows, rmdir takes it."""
    try:
        os.unlink(p)
    except OSError:
        os.rmdir(p)


def same_item(a, b):
    try:
        return os.path.exists(a) and os.path.exists(b) and os.path.samefile(a, b)
    except OSError:
        return False


def canon(p):
    return os.path.normcase(os.path.realpath(p))


def volume_of(p):
    """Hard links need one volume; FAKE_VOLUME is the selftest's stand-in for a second one."""
    return ("fake", canon(p)) if canon(p) in FAKE_VOLUME else os.stat(p).st_dev


def find_dir(dirs, arg):
    for d in dirs:
        if canon(d) == canon(arg):
            return d
    raise SystemExit(f"{NAME}: {arg} is not a config dir of this account set: {', '.join(dirs)}")


def link_row(primary, mirror, name):
    """-> one share item of one mirror dir: status + detail."""
    src, dst = os.path.join(primary, name), os.path.join(mirror, name)
    kind = "file" if name in LINK_FILES else "dir"
    row = {"item": name, "kind": kind, "primary": src, "mirror": dst}

    def done(status, detail):
        row["status"], row["detail"] = status, detail
        return row

    if not (os.path.isfile(src) if kind == "file" else os.path.isdir(src)):
        if os.path.lexists(dst):
            return done("primary-lacks", "mirror has it, primary does not: move it into the primary, or pick this dir as primary")
        return done("absent", "neither has it: not shared")
    if not os.path.lexists(dst):
        return done("new", "link will be created")
    if same_item(src, dst):
        return done("linked", "already shared")
    if is_link(dst):
        return done("foreign-link", "points elsewhere: not touched; this dir is excluded")
    wrong = os.path.isdir(dst) if kind == "file" else not os.path.isdir(dst)
    if wrong:
        return done("type-mismatch", "file/dir kind differs: not touched; this dir is excluded")
    if kind == "dir":
        return done("real-dir", "has contents: not touched; move them into the primary, then rerun") if os.listdir(dst) else done("empty-dir", "empty: removed, then linked")
    if read_bytes(src) == read_bytes(dst):
        return done("identical", "same bytes: backed up, then linked")
    row["primary_text"] = read_bytes(src).decode("utf-8", "replace")
    row["mirror_text"] = read_bytes(dst).decode("utf-8", "replace")
    return done("differs", "different bytes: not touched; keep one, copy it over the other, then rerun")


def link_plan(primary, dirs, share):
    """-> [{dir, excluded: reason | None, items}] for every config dir but the primary."""
    out = []
    for m in dirs:
        if canon(m) == canon(primary):
            continue
        items = [link_row(primary, m, n) for n in share]
        blocked = [f"{r['item']}: {r['status']}" for r in items if r["status"] in ("foreign-link", "type-mismatch")]
        reason = None
        if volume_of(primary) != volume_of(m):
            reason = "other volume: hard links need one volume; excluded"
        elif blocked:
            reason = "blocked (" + ", ".join(blocked) + "); excluded until fixed"
        out.append({"dir": m, "excluded": reason, "items": items})
    return out


def link_manifest(primary, plan, share):
    """<state>/config-links.json: the linked mirrors, and the share items the primary has (relink needs both sides)."""
    return {
        "primary": primary,
        "mirrors": [m["dir"] for m in plan if not m["excluded"]],
        "hardlinks": [n for n in share if n in LINK_FILES and os.path.isfile(os.path.join(primary, n))],
        "junctions": [n for n in share if n not in LINK_FILES and os.path.isdir(os.path.join(primary, n))],
    }


def relink(launcher):
    """The launcher's `config-links relink`: `fixed:` lines on stdout, `not fixed:` lines on stderr (config-links.mjs)."""
    r = subprocess.run([shutil.which("node"), launcher, "config-links", "relink"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
    err = r.stderr.splitlines()
    return {
        "rc": r.returncode,
        "fixed": [x.removeprefix("fixed: ") for x in r.stdout.splitlines() if x.startswith("fixed: ")],
        "not_fixed": [x.removeprefix("not fixed: ") for x in err if x.startswith("not fixed: ")],
        "other": [x for x in err if x.strip() and not x.startswith("not fixed: ")],
    }


def links_apply(primary, dirs, share):
    """Plan, back up what changes, write <state>/config-links.json, relink. A second run: no backup, no byte changed."""
    state = state_root()
    launcher, root_ptr = os.path.join(state, "launch.mjs"), os.path.join(state, "root")
    if not (os.path.isfile(launcher) and os.path.isfile(root_ptr)):
        raise SystemExit(f"{NAME}: no launcher in {state}: start a Claude session (bootstrap writes it), then rerun")
    plan = link_plan(primary, dirs, share)
    text = (json.dumps(link_manifest(primary, plan, share), indent=1) + "\n").encode("utf-8")
    mpath = os.path.join(state, "config-links.json")
    acts = [(k, r) for k, m in enumerate(plan) if not m["excluded"] for r in m["items"] if r["status"] in ("new", "identical", "empty-dir")]
    bdir = None
    if acts or read_bytes(mpath) != text:
        bdir = new_backup_dir()
        files = {}
        for n in ("config-links.json", "config-links.state"):
            data = read_bytes(os.path.join(state, n))
            files[n] = data is not None
            if data is not None:
                write_bytes(os.path.join(bdir, n), data)
        items = []
        for k, r in acts:
            rec = {"mirror": plan[k]["dir"], "item": r["item"], "before": "absent"}
            if r["status"] == "identical":  # relink replaces it with a hard link: keep the bytes
                rec.update(before="file", saved=f"mirror{k}-{r['item']}")
                shutil.copy2(r["mirror"], os.path.join(bdir, rec["saved"]))
            elif r["status"] == "empty-dir":  # relink makes a junction only where nothing is
                rec["before"] = "empty-dir"
            items.append(rec)
        with open(os.path.join(bdir, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump({"kind": "links", "primary": primary, "files": files, "items": items}, f, indent=1)
        for rec in items:
            if rec["before"] == "empty-dir":
                os.rmdir(os.path.join(rec["mirror"], rec["item"]))
    changed = write_if_changed(mpath, text)
    return {
        "primary": primary,
        "backup": bdir,
        "manifest_changed": changed,
        "mirrors": [{"dir": m["dir"], "excluded": m["excluded"], "items": [{"item": r["item"], "status": r["status"], "detail": r["detail"]} for r in m["items"]]} for m in plan],
        "relink": relink(launcher),
    }


def restore_links(d, m):
    """Undoes links apply: removes only links (never writes through one), puts back what it replaced and the config-links files."""
    out = {}
    for rec in m["items"]:
        src, dst = os.path.join(m["primary"], rec["item"]), os.path.join(rec["mirror"], rec["item"])
        acts = []
        if same_item(src, dst):
            if is_link(dst):
                remove_link(dst)
            else:
                os.remove(dst)
            acts.append("link removed")
        if not os.path.lexists(dst) and rec["before"] == "file":
            put_back(os.path.join(d, rec["saved"]), dst)
            acts.append("restored")
        elif not os.path.lexists(dst) and rec["before"] == "empty-dir":
            os.mkdir(dst)
            acts.append("empty dir restored")
        out[dst] = acts or ["unchanged"]
    state = state_root()
    for name, existed in m["files"].items():
        p = os.path.join(state, name)
        if existed:
            put_back(os.path.join(d, name), p)
            out[p] = ["restored"]
        elif os.path.lexists(p):
            os.remove(p)
            out[p] = ["removed"]
    return out


# ---- report

def name_re(n):
    """Whole-token, case-insensitive match of a name: the one rule redactor() applies and its selftest checks. Host `Mac` matches `Mac`, not inside `macOS`."""
    return re.compile(r"(?<![\w-])" + re.escape(n) + r"(?![\w-])", re.I)


def redactor():
    """-> f(text) replacing everything that identifies the machine or the person.
    Account name (home basename, USERNAME, USER): masked as a path segment or as an identity field's value, never as a bare word (`user` is English). Host name: whole token anywhere."""
    home = os.path.expanduser("~")
    subs = []
    for h in {home, os.path.realpath(home)}:
        for v in {h, h.replace("\\", "/"), h.replace("\\", "\\\\"), h.replace("\\", "/").lower(), h.lower()}:
            if len(v) > 3:
                subs.append(v)
    subs.sort(key=len, reverse=True)
    accounts = {v for v in (os.path.basename(home.rstrip("\\/")), os.environ.get("USERNAME"), os.environ.get("USER")) if v and len(v) >= 3}
    hosts = {v for v in (platform.node(), platform.node().split(".")[0]) if v and len(v) >= 3}
    pats = [
        (re.compile(r"\b[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b", re.I), "<email>"),
        (re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b", re.I), "<uuid>"),
        (re.compile(r"(?<![\w-])[0-9a-f]{12,64}(?![\w-])"), "<hex>"),  # account hashes (12 hex) and longer digests
        (re.compile(r"\b(?:sk-ant-|ghp_|github_pat_|xox[bp]-)[\w-]{10,}"), "<token>"),
        (re.compile(r"(?i)(?:\b[a-z]:(?:[\\/]{1,4})users|(?<![\w.])/(?:home|Users))[\\/]{1,4}(?!public\b)[\w.-]+"), "~"),  # another user's home
    ]
    if accounts:
        alt = "|".join(re.escape(a) for a in sorted(accounts, key=len, reverse=True))
        pats += [
            # path segment: /c/Users/user/x, x\user\y
            (re.compile(rf"(?:(?<=[\\/])(?:{alt})(?![\w.-])|(?<![\w.-])(?:{alt})(?=[\\/]))", re.I), "<name>"),
            # identity field: USERNAME=user, "user": "user", account: user
            (re.compile(rf"(\b(?:user|username|logname|login|account)\b[\"']?\s*[=:]\s*[\"`]?)(?:{alt})(?![\w.-])", re.I), r"\1<name>"),
        ]

    def f(text):
        for s in subs:
            text = re.sub(re.escape(s), "~", text, flags=re.I)
        for p, r in pats:
            text = p.sub(r, text)
        for n in hosts:
            text = name_re(n).sub("<name>", text)
        return text
    return f


def default_checks():
    """-> [(label, argv)] of the selftests this install ships; absent files are skipped."""
    py, S = sys.executable, os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts")
    uv = shutil.which("uv") or "uv"
    cands = [
        ("quota_sample", [py, "-I", os.path.join(S, "quota_sample.py"), "--selftest"]),
        ("usage_refresh", [py, "-I", os.path.join(S, "usage_refresh.py"), "--selftest"]),
        ("accounts", [py, "-I", os.path.join(PLUGIN_ROOT, "tools", "accounts.py"), "--selftest"]),
        ("export_usage", [py, "-I", os.path.join(S, "export_usage.py"), "--selftest"]),
        ("setup", [py, "-I", os.path.abspath(__file__), "--selftest"]),
        ("project-docs", [uv, "run", "--no-project", "--quiet", os.path.join(PLUGIN_ROOT, "skills", "project-docs", "tools", "selftest.py")]),
        ("quota_report_check", [uv, "run", "--no-project", "--quiet", os.path.join(S, "quota_report_check.py"), "--selftest"]),
        ("test_parity", [py, os.path.join(PLUGIN_ROOT, "tests", "test_parity.py")]),
        ("test_schedule", [py, os.path.join(PLUGIN_ROOT, "tests", "test_schedule.py")]),
    ]
    out = [(n, a) for n, a in cands if os.path.exists(next(x for x in a if x.endswith(".py")))]
    mjs = sorted(glob.glob(os.path.join(PLUGIN_ROOT, "tests", "*.mjs")))
    if mjs and shutil.which("node"):
        out.append(("node tests", [shutil.which("node"), "--test"] + [m for m in mjs if os.path.basename(m) != "harness.mjs"]))
    return out


VERDICT_MAX = 200  # one table cell; full logs stay on the user's machine


def run_check(argv, timeout=600):
    """-> (rc, seconds, verdict). Verdict: rc 0 -> last PASS/OK-style line of stdout; else the last stderr line (the exception), so a crash after PASS lines is not shown as a pass."""
    t0 = time.monotonic()
    try:
        r = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, cwd=tempfile.gettempdir())
        rc, out, err = r.returncode, r.stdout, r.stderr
    except subprocess.TimeoutExpired:
        rc, out, err = "timeout", "", ""
    except OSError as e:
        rc, out, err = "error", "", str(e)
    lines = lambda t: [x.strip() for x in t.splitlines() if x.strip()]
    o, e = lines(out), lines(err)
    if rc == 0:
        both = o + e  # node --test and unittest report on stderr
        verdict = next((x for x in reversed(both) if re.search(r"\b(PASS|FAIL|OK|FAILED|pass|fail)\b", x)), both[-1] if both else "")
    else:
        verdict = (e or o or [""])[-1]
    return rc, round(time.monotonic() - t0, 1), verdict


def read_json(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def count_lines(path):
    try:
        with open(path, "rb") as f:
            return sum(1 for _ in f)
    except OSError:
        return 0


def probes(cfg, poll):
    out = []
    # P1: does a hook see CLAUDE_PLUGIN_OPTION_REPLY_LANGUAGE? bootstrap.mjs records it per SessionStart; the configured value is the user's settings.
    seen = read_json(os.path.join(state_root(), "probe.json")).get("reply_language_env", "no session recorded")
    conf = "unset"
    for k, v in read_json(os.path.join(cfg, "settings.json")).get("pluginConfigs", {}).items():
        if k.split("@")[0] == NAME and isinstance(v, dict):
            val = v.get("options", v).get("reply_language")
            conf = "set" if val else ("empty" if val == "" else conf)
    saved = read_json(os.path.join(state_root(), "options.json")).get("reply_language")  # what bootstrap.mjs handed to the Bash-run tools
    out.append(("P1 option env in hooks", f"configured {conf}, hook saw {seen}, options.json {'absent' if saved is None else 'empty' if saved == '' else 'set'}"))
    # P2: does the sampler's poll fire plugin hooks? Counts session-acct rows around one real poll.
    if poll:
        acct_log = os.path.join(state_root(), "session-acct.jsonl")
        before = count_lines(acct_log)
        with tempfile.TemporaryDirectory() as d:
            rc, s, verdict = run_check([sys.executable, "-I", os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts", "usage_refresh.py"),
                                        "--force", "--log", os.path.join(d, "log.jsonl")], timeout=120)
        added = count_lines(acct_log) - before
        out.append(("P2 poll fires no hooks", f"poll rc {rc} in {s} s; session rows added {added} -> " +
                    ("PASS" if rc == 0 and added == 0 else "FAIL" if rc == 0 else "not observed (poll failed: no login?)")))
    else:
        out.append(("P2 poll fires no hooks", "not run (needs --probe-poll and a login)"))
    # P3: scheduled sampler reaches every account (macOS Keychain question; reported on every OS).
    log = os.path.join(state_root(), "usage-log.jsonl")
    accts, now = set(), time.time()
    try:
        with open(log, "rb") as f:
            f.seek(max(0, os.path.getsize(log) - (1 << 20)))
            for line in f.read().decode("utf-8", "replace").splitlines():
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                if isinstance(o, dict) and o.get("acct") and now - float(o.get("t", 0)) < 900:
                    accts.add(o["acct"])
    except OSError:
        pass
    sched = os.path.join(PLUGIN_ROOT, "tools", "schedule.py")
    st = run_check([sys.executable, "-I", sched, "status", "--job", "sample"], timeout=60)[2] if os.path.exists(sched) else "schedule.py absent"
    out.append(("P3 scheduled sampler" + (" (macOS)" if sys.platform == "darwin" else ""), f"accounts with a row in the last 15 min: {len(accts)}; job: {st}"))
    return out


CM_NOTE = ("hidden notes miss Reads that claude-mem's file-read gate denies; `CLAUDE_MEM_FILE_READ_GATE_ENABLED=false` in `~/.claude-mem/settings.json` "
           "turns the gate off if notes matter more")  # R8 row 4
KG_NOTE = "one design corpus per project: pick kg or project-docs per repo"  # R8 row 7


def other_tools(cfg):
    """-> lines of `## Other tools`. Read-only, names only: collision notes, enabled plugin keys (value true; own plugin left out), skill dir names."""
    plugins = read_json(os.path.join(cfg, "settings.json")).get("enabledPlugins")
    enabled = sorted(k for k, v in (plugins if isinstance(plugins, dict) else {}).items() if v is True)
    lines = []
    if any(k.startswith("claude-mem@") for k in enabled) or os.path.isdir(os.path.join(os.path.expanduser("~"), ".claude-mem")):
        lines.append(f"- claude-mem: {CM_NOTE}")
    if any(k.startswith("knowledge-graph@") for k in enabled):
        lines.append(f"- knowledge-graph: {KG_NOTE}")
    lines += [f"- enabled plugin: `{k}`" for k in enabled if k.split("@")[0] != NAME]
    skills = os.path.join(cfg, "skills")
    try:
        lines += [f"- skill dir: `{n}`" for n in sorted(os.listdir(skills)) if not n.startswith(".") and os.path.isdir(os.path.join(skills, n))]
    except OSError:
        pass
    return lines or ["- none detected"]


def build_report(cfg, checks, poll=False):
    tools = check()
    lines = [f"# {NAME} install report", "",
             f"- plugin: {plugin_version()}",
             f"- os: {platform.system()} {platform.release()} ({platform.machine()})",
             f"- python: {platform.python_version()}"]
    lines += [f"- {t}: {v['version'] if v else 'missing'}" for t, v in tools.items()]
    lines += ["", "## Other tools", ""] + other_tools(cfg)
    lines += ["", "## Selftests", "", "| check | rc | s | verdict |", "|---|---|---|---|"]
    red = redactor()
    for label, argv in checks:
        rc, s, verdict = run_check(argv)
        lines.append(f"| {label} | {rc} | {s} | {red(verdict)[:VERDICT_MAX].replace('|', '/')} |")  # cut after redaction: a cut token or path escapes its pattern
    lines += ["", "## Probes", ""] + [f"- {k}: {v}" for k, v in probes(cfg, poll)]
    return red("\n".join(lines) + "\n")


def repo_from_manifest():
    with open(os.path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), encoding="utf-8") as f:
        m = json.load(f)
    r = m.get("repository")
    r = r.get("url") if isinstance(r, dict) else r
    mm = re.search(r"github\.com[/:]([\w.-]+/[\w.-]+?)(?:\.git)?/?$", r or "")
    return mm.group(1) if mm else None


ISSUE_URL_MAX = 7000  # browsers and GitHub reject longer prefilled URLs; the body is cut, the user pastes the rest


def file_report(path, repo):
    with open(path, encoding="utf-8") as f:
        body = redactor()(f.read())  # again: the user may have edited it
    title = f"install report: {platform.system()} {plugin_version()}"
    gh = shutil.which("gh")
    if gh:
        r = subprocess.run([gh, "issue", "create", "--repo", repo, "--label", "install-report", "--title", title, "--body", body],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode == 0:
            return {"filed": r.stdout.strip()}
        err = r.stderr.strip().splitlines()[-1:] or [""]
    else:
        err = ["gh not found"]
    q = lambda b: urllib.parse.urlencode({"labels": "install-report", "title": title, "body": b})
    url = f"https://github.com/{repo}/issues/new?" + q(body)
    if len(url) > ISSUE_URL_MAX:
        url = f"https://github.com/{repo}/issues/new?" + q(body[:ISSUE_URL_MAX // 3] + "\n\n(cut: paste the rest of the report file here)")
    return {"filed": None, "reason": err[0], "url": url}


# ---- selftest

def tree_snapshot(root, skip=(".agent-pm-kit/backup",)):
    """-> {relpath: ("dir",) | ("file", sha256) | ("link", realpath)} under root. Links are recorded, never followed."""
    out = {}

    def walk(rel):
        for n in sorted(os.listdir(os.path.join(root, rel))):
            r = f"{rel}/{n}" if rel else n
            if r in skip:
                continue
            p = os.path.join(root, r)
            if is_link(p):
                out[r] = ("link", os.path.realpath(p))
            elif os.path.isdir(p):
                out[r] = ("dir",)
                walk(r)
            else:
                out[r] = ("file", hashlib.sha256(read_bytes(p)).hexdigest())

    walk("")
    return out


def links_home(home, case):
    """Temp home: primary ~/.claude, mirror ~/.claude-mirror, and the launcher bootstrap.mjs writes at SessionStart. -> (primary, mirror)."""
    P, M = os.path.join(home, ".claude"), os.path.join(home, ".claude-mirror")
    own = {"CLAUDE.md": b"# Shared\n", "settings.json": b'{"model": "x"}\n', "plugins/installed.json": b"{}\n", "skills/a/SKILL.md": b"skill a\n", "agents/x.md": b"agent x\n"}
    for rel, data in own.items():
        write_bytes(os.path.join(P, rel), data)
    state = os.path.join(home, "." + NAME)
    write_bytes(os.path.join(state, "root"), PLUGIN_ROOT.encode("utf-8"))
    shutil.copy2(os.path.join(PLUGIN_ROOT, "lib", "launch.mjs"), os.path.join(state, "launch.mjs"))
    write_bytes(os.path.join(M, ".claude.json"), b"{}")  # what makes a ~/.claude-* sibling a config dir (lib/account.mjs candidates)
    if case == "differs":
        write_bytes(os.path.join(M, "CLAUDE.md"), own["CLAUDE.md"])  # same bytes: identical
        write_bytes(os.path.join(M, "settings.json"), b'{"model": "y"}\n')
        os.makedirs(os.path.join(M, "agents"))  # empty real dir
    if case == "real-skills":
        write_bytes(os.path.join(M, "skills", "own.md"), b"own\n")
        write_bytes(os.path.join(M, "commands", "c.md"), b"cmd\n")  # primary has no commands dir
    if case == "foreign-link":
        other = os.path.join(home, "other-agents")
        write_bytes(os.path.join(other, "o.md"), b"o\n")
        make_dir_link(other, os.path.join(M, "agents"))
    return P, M


def links_selftest(ok, run):
    """Primary ~/.claude + mirror ~/.claude-mirror per case: plan, apply, second apply (no change), restore (byte-identical).
    The primary never changes. Cases: fresh mirror, differing settings, real skills dir, a junction pointing elsewhere, a mirror on another volume (simulated)."""
    new = {"CLAUDE.md": "new", "settings.json": "new", "plugins": "new", "skills": "new", "agents": "new", "commands": "absent"}
    linked = {"CLAUDE.md": "linked", "settings.json": "linked", "plugins": "linked", "skills": "linked", "agents": "linked", "commands": "absent"}
    cases = {
        "fresh": dict(status=new, rc=0, after=linked, mirror=True),
        "differs": dict(status={**new, "CLAUDE.md": "identical", "settings.json": "differs", "agents": "empty-dir"}, rc=1,
                        after={**linked, "settings.json": "kept"}, mirror=True),
        "real-skills": dict(status={**new, "skills": "real-dir", "commands": "primary-lacks"}, rc=1,
                            after={**linked, "skills": "kept", "commands": "kept"}, mirror=True),
        "foreign-link": dict(status={**new, "agents": "foreign-link"}, rc=0,
                             after={"CLAUDE.md": "absent", "settings.json": "absent", "plugins": "absent", "skills": "absent", "agents": "kept", "commands": "absent"}, mirror=False),
        "other-volume": dict(status=new, rc=0, after={k: "absent" for k in new}, mirror=False, fake=True),
    }
    for case, want in cases.items():
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            P, M = links_home(home, case)
            fake = ["--fake-volume", M] if want.get("fake") else []
            before = tree_snapshot(home)
            plan = run(home, "links", "plan", "--primary", P, *fake)
            mir = (plan.get("mirrors") or [{}])[0] if isinstance(plan, dict) else {}
            st = {r["item"]: r["status"] for r in mir.get("items", [])}
            ok(isinstance(plan, dict) and plan.get("needed") is True and st == want["status"], f"links {case}: plan statuses {st}")
            ok(bool(mir.get("excluded")) == (not want["mirror"]), f"links {case}: excluded {mir.get('excluded')!r}")
            if case == "differs":
                row = next((r for r in mir.get("items", []) if r["item"] == "settings.json"), {})
                ok(row.get("primary_text") == '{"model": "x"}\n' and row.get("mirror_text") == '{"model": "y"}\n', f"links {case}: texts {row}")
            a1 = run(home, "links", "apply", "--primary", P, *fake, rc=want["rc"])
            snap1 = tree_snapshot(home)
            ok(isinstance(a1, dict) and str(a1.get("backup") or "").startswith(home), f"links {case}: backup {a1!r:.200}")
            prim = lambda s: {k: v for k, v in s.items() if k == ".claude" or k.startswith(".claude/")}
            ok(prim(snap1) == prim(before), f"links {case}: the primary changed")
            for name, how in want["after"].items():
                key = f".claude-mirror/{name}"
                sub = lambda s: {k: v for k, v in s.items() if k == key or k.startswith(key + "/")}
                good = same_item(os.path.join(P, name), os.path.join(M, name)) if how == "linked" else (not sub(snap1) if how == "absent" else sub(snap1) == sub(before))
                ok(good, f"links {case}: {name} is not {how} after apply")
            man = read_json(os.path.join(home, "." + NAME, "config-links.json"))
            ok([canon(x) for x in man.get("mirrors", [])] == ([canon(M)] if want["mirror"] else []) and man.get("hardlinks") == ["CLAUDE.md", "settings.json"]
               and man.get("junctions") == ["plugins", "skills", "agents"], f"links {case}: manifest {man}")
            a2 = run(home, "links", "apply", "--primary", P, *fake, rc=want["rc"])
            ok(a2.get("backup") is None and a2.get("manifest_changed") is False and tree_snapshot(home) == snap1, f"links {case}: second apply changed something: {a2!r:.300}")
            res = run(home, "restore", a1["backup"])
            ok(tree_snapshot(home) == before, f"links {case}: restore not byte-identical: {res!r:.300}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:  # a pre-link backup restored after linking must not write into the primary
        P, M = links_home(home, "differs")
        old = run(home, "backup", "--config-dir", M).strip()
        run(home, "links", "apply", "--primary", P, rc=1)  # settings.json differs: left alone
        with open(os.path.join(P, "CLAUDE.md"), "wb") as f:  # in place: the file id both dirs share
            f.write(b"# Edited after linking\n")
        run(home, "restore", old)
        ok(read_bytes(os.path.join(P, "CLAUDE.md")) == b"# Edited after linking\n", "links: restore of a pre-link backup wrote through the hard link into the primary")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
        P, M = links_home(home, "fresh")
        run(home, "links", "plan", "--primary", P, "--share", ".credentials.json", rc=2)  # login state is never linked
        run(home, "links", "apply", rc=2)  # apply needs --primary
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
        os.makedirs(os.path.join(home, ".claude"))
        one = run(home, "links", "apply", "--primary", os.path.join(home, ".claude"))
        ok(isinstance(one, dict) and one.get("needed") is False, f"links: one config dir is not a case for links: {one!r:.200}")


def hardlink_write_selftest(ok):
    """write_if_changed on a hard link keeps the file id (the other name sees the bytes); a plain file leaves no temp file behind."""
    with tempfile.TemporaryDirectory() as d:
        a, b, solo = (os.path.join(d, n) for n in ("a.json", "b.json", "solo.json"))
        write_bytes(a, b"v1\n")
        os.link(a, b)
        ok(os.stat(b).st_nlink == 2, "st_nlink does not count the hard link on this OS: the in-place branch is not reached")
        ok(write_if_changed(b, b"v2\n") is True, "hard link: write_if_changed reported no change")
        ok(read_bytes(a) == b"v2\n" and os.path.samefile(a, b), "hard link: write broke the link to the other name")
        write_bytes(solo, b"v1\n")
        ok(write_if_changed(solo, b"v2\n") is True and read_bytes(solo) == b"v2\n", "plain file: not rewritten")
        ok(sorted(os.listdir(d)) == ["a.json", "b.json", "solo.json"], f"temp file left behind: {sorted(os.listdir(d))}")


def rules_link_selftest(ok, run):
    """The rules link's edges, each on a fresh temp home: a real dir and a foreign link are conflicts left untouched (remove keeps them too); a broken link of ours is replaced;
    a config-links group gets the link in every dir; a failure mid-apply puts every link back as it was."""
    def home_with(h, mirror=False):
        cfg = os.path.join(h, ".claude")
        os.makedirs(cfg)
        if not mirror:
            return cfg, None
        m = os.path.join(h, ".claude-mirror")
        write_bytes(os.path.join(m, ".claude.json"), b"{}")
        write_bytes(os.path.join(h, "." + NAME, "config-links.json"), json.dumps({"primary": cfg, "mirrors": [m], "hardlinks": [], "junctions": []}).encode())
        return cfg, m

    for case in ("real-dir", "foreign-link", "broken-foreign"):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
            cfg, _ = home_with(h)
            link = rules_link(cfg)
            other = os.path.join(h, "elsewhere")
            os.makedirs(os.path.dirname(link))
            if case == "real-dir":
                write_bytes(os.path.join(link, "mine.md"), b"# my own rules\n")
            else:
                os.makedirs(other)
                make_dir_link(other, link)
                if case == "broken-foreign":
                    os.rmdir(other)
            before = tree_snapshot(h)
            a = run(h, "apply", "--choice", "import", rc=1)
            c = (a.get("conflicts") or [{}])[0] if isinstance(a, dict) else {}
            want = "real" if case == "real-dir" else "foreign"
            ok(c.get("status") == want and c.get("path") == link, f"rules link {case}: conflict {a!r:.300}")
            if case == "foreign-link":
                detail = c.get("detail", "")
                ok(all(x in detail for x in ("rules/shared/", "rules/pm/", "rules/worker/", "PMs and workers")), f"rules link conflict advice: {detail!r}")
            ok(tree_snapshot(h) == before, f"rules link {case}: apply with a conflict wrote something")
            rm = run(h, "remove")["rules_link"]
            ok(rm == {"removed": [], "kept": [{"path": link, "status": want}]} and tree_snapshot(h) == before, f"rules link {case}: remove {rm}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:  # a link of ours whose target is gone (state copy deleted): replaced, not a conflict
        cfg, _ = home_with(h)
        gone = os.path.join(h, "." + NAME, "rules")
        os.makedirs(gone)
        os.makedirs(os.path.dirname(rules_link(cfg)))
        make_dir_link(gone, rules_link(cfg))
        os.rmdir(gone)
        ok(not os.path.exists(rules_link(cfg)) and os.path.lexists(rules_link(cfg)), "rules link broken-ours: fixture link is not broken")
        a = run(h, "apply", "--choice", "import")  # not a conflict: the pre-split target <state>/rules is ours too; apply recreates the state copy and relinks to shared/
        ok(not a.get("conflicts") and link_target(rules_link(cfg)) == _key(os.path.join(h, "." + NAME, "rules", "shared")) and os.path.isfile(os.path.join(rules_link(cfg), "git.md")),
           f"rules link broken-ours: not repaired {a!r:.300}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:  # config-links group: the mirror shares CLAUDE.md, not rules/, so it gets its own link
        cfg, m = home_with(h, mirror=True)
        a = run(h, "apply", "--choice", "import", "--config-dir", m)  # run from the mirror: the primary is linked too
        ok(sorted(a.get("linked") or []) == sorted([rules_link(cfg), rules_link(m)]) and all(os.path.isfile(os.path.join(rules_link(d), "git.md")) for d in (cfg, m)), f"rules link group: apply {a!r:.300}")
        rm = run(h, "remove")["rules_link"]
        ok(sorted(rm["removed"]) == sorted([rules_link(cfg), rules_link(m)]) and not any(os.path.lexists(rules_link(d)) for d in (cfg, m)), f"rules link group: remove {rm}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        cfg, m = home_with(h, mirror=True)
        run(h, "apply", "--choice", "import", "--config-dir", m)
        skipped = run(h, "apply", "--choice", "skip", "--config-dir", m)
        links = [rules_link(d) for d in (cfg, m)]
        ok(skipped.get("choice") == "skip" and not any(os.path.lexists(p) for p in links), f"rules link skip: link survived or choice missing: {skipped}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:  # failure: the mirror's rules is a file -> its link cannot be made; the primary's link this run made goes again
        cfg, m = home_with(h, mirror=True)
        run(h, "apply", "--choice", "import", "--config-dir", m)
        for d in (cfg, m):
            remove_link(rules_link(d))
            remove_link(rules_link(d, "personal"))
        os.rmdir(os.path.dirname(rules_link(m)))
        write_bytes(os.path.join(m, "rules"), b"not a dir\n")
        before = tree_snapshot(h, skip=(f".{NAME}/backup", f".{NAME}/setup.json"))
        r = run(h, "apply", "--choice", "import", rc=1)  # primary first: its link is made, then the mirror's fails
        ok("put back" in str(r), f"rules link failure: message {r!r:.300}")
        ok(tree_snapshot(h, skip=(f".{NAME}/backup", f".{NAME}/setup.json")) == before and not os.path.lexists(rules_link(cfg)), "rules link failure: links not put back as they were")


PERSONAL_HEAD = "<!-- generated by personal.py sync from ../entries/*.md; never edit by hand -->\n# Personal memory index\nA line that bears on the task -> read `entries/<slug>.md` beside this index first; each entry is what was true when written, so check it against its source.\n"  # literal: an empty store's INDEX.md


def personal_selftest(ok, run):
    """Personal store: Claude apply creates it (entries/, header-only INDEX.md, git) and links its index/; an existing store is never written; remove takes the link, never the store;
    Codex --store-root adds / removes the store in writable_roots, a multi-line array is a conflict. Expected bytes are literals."""
    st = f".{NAME}"
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        cfg = os.path.join(h, ".claude")
        os.makedirs(cfg)
        store = os.path.join(h, st, "personal")
        a = run(h, "apply", "--choice", "import")
        link = os.path.join(cfg, "rules", "agent-pm-kit-personal")
        ok(a.get("personal") == {"store_created": True, "linked": [link]}, f"personal apply: {a.get('personal')}")
        ok(sorted(os.listdir(link)) == ["INDEX.md"] and read_text(os.path.join(link, "INDEX.md")) == PERSONAL_HEAD and os.path.isdir(os.path.join(store, "entries")), "personal apply: store layout")
        ok(not shutil.which("git") or os.path.isdir(os.path.join(store, ".git")), "personal apply: store is no git repo")
        write_bytes(os.path.join(store, "entries", "who.md"), b"---\nname: who\ndescription: the manager\ntype: user\n---\n\nfact\n")
        t1 = tree_snapshot(store)
        a = run(h, "apply", "--choice", "import")
        ok(a.get("personal") == {"store_created": False, "linked": []} and tree_snapshot(store) == t1, f"personal rerun wrote into the store: {a.get('personal')}")
        rm = run(h, "remove")
        ok(rm.get("personal_link") == {"removed": [link], "kept": []} and not os.path.lexists(link) and tree_snapshot(store) == t1, f"personal remove: {rm.get('personal_link')}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:  # a store the user made (no index/): untouched, nothing linked
        os.makedirs(os.path.join(h, ".claude"))
        write_bytes(os.path.join(h, st, "personal", "entries", "x.md"), b"mine\n")
        t0 = tree_snapshot(os.path.join(h, st, "personal"))
        a = run(h, "apply", "--choice", "import")
        ok(a.get("personal") == {"store_created": False, "linked": []} and tree_snapshot(os.path.join(h, st, "personal")) == t0, f"personal foreign store: {a.get('personal')}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:  # Codex writable root
        cx = os.path.join(h, ".codex")
        cfgt = os.path.join(cx, "config.toml")
        me = os.path.join(h, st, "personal").replace("\\", "/")
        orig = b'model = "x"\n\n[sandbox_workspace_write]\nnetwork_access = true\n'
        write_bytes(cfgt, orig)
        a = run(h, "apply", "--platform", "codex", "--choice", "import", "--store-root", "yes")
        want = b'model = "x"\n\n[sandbox_workspace_write]\nwritable_roots = ["' + me.encode() + b'"]\nnetwork_access = true\n'
        ok(a.get("store_root") == {"written": [cfgt], "conflicts": []} and read_bytes(cfgt) == want, f"codex store root: {read_bytes(cfgt)!r}")
        ok(read_text(os.path.join(cx, "AGENTS.override.md")).endswith("\n\n" + PERSONAL_HEAD), "codex: override lacks the index tail")
        ok(run(h, "apply", "--platform", "codex", "--choice", "import", "--store-root", "yes")["store_root"]["written"] == [] and read_bytes(cfgt) == want, "codex store root: rerun wrote")
        rm = run(h, "remove", "--platform", "codex")
        ok(rm.get("store_root") == {"written": [cfgt], "conflicts": []} and read_bytes(cfgt) == orig and os.path.isdir(os.path.join(h, st, "personal")), f"codex store root remove: {read_bytes(cfgt)!r}")
        write_bytes(cfgt, b"[sandbox_workspace_write]\nwritable_roots = ['C:/work']\n")  # the user's own root: appended to, kept on remove
        run(h, "apply", "--platform", "codex", "--choice", "import", "--store-root", "yes")
        ok(read_bytes(cfgt) == b'[sandbox_workspace_write]\nwritable_roots = ["C:/work", "' + me.encode() + b'"]\n', f"codex store root append: {read_bytes(cfgt)!r}")
        run(h, "apply", "--platform", "codex", "--choice", "import", "--store-root", "no")
        ok(read_bytes(cfgt) == b'[sandbox_workspace_write]\nwritable_roots = ["C:/work"]\n', f"codex store root no: {read_bytes(cfgt)!r}")
        multi = b"[sandbox_workspace_write]\nwritable_roots = [\n  'C:/work',\n]\n"
        write_bytes(cfgt, multi)
        c = run(h, "apply", "--platform", "codex", "--choice", "import", "--store-root", "yes", rc=1)
        ok([x["path"] for x in c.get("store_root", {}).get("conflicts", [])] == [cfgt] and read_bytes(cfgt) == multi, f"codex store root multi-line: {c.get('store_root')}")
        ok("--store-root" in str(run(h, "apply", "--platform", "antigravity", "--choice", "import", "--store-root", "yes", rc=1)), "store-root accepted for antigravity")


def platforms_selftest(ok, run):
    """Antigravity and Codex on temp homes: absent -> skipped; import / skip; idempotent rerun; an older `~/` import body rewritten; conflict untouched; older pm-kit text refused, shown, dropped on request;
    a write failure puts every file back; remove takes only setup's files; backup --platform + restore round trip. Expected bytes are literals."""
    st = f".{NAME}"
    no_state = lambda t: {k: v for k, v in t.items() if not k.startswith(st)}
    git_txt = read_text(os.path.join(RULES_DIR, "shared", "git.md"))
    allr = sorted(n[len("shared/"):] for n in fresh_installed() if n.startswith("shared/"))  # no set recorded in these homes: the shared/ stems of core + the fresh-install set
    # ---- Antigravity
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        before = tree_snapshot(h)
        ok(run(h, "compare", "--platform", "antigravity") == {"present": False}, "agy absent: compare")
        ok(run(h, "apply", "--platform", "antigravity", "--choice", "import") == {"present": False} and tree_snapshot(h) == before, "agy absent: apply wrote")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        rd = os.path.join(h, ".gemini", "config", "rules")
        os.makedirs(os.path.join(h, ".gemini"))
        bdir = run(h, "backup", "--platform", "antigravity").strip()
        before = no_state(tree_snapshot(h))
        a = run(h, "apply", "--platform", "antigravity", "--choice", "import")
        ok(sorted(os.listdir(rd)) == sorted(f"agent-pm-kit-{r}.md" for r in allr + ["personal"]) and len(a.get("written", [])) == len(allr) + 1, f"agy import: {sorted(os.listdir(rd))}")
        idx_abs = os.path.join(h, st, "personal", "index", "INDEX.md").replace("\\", "/")
        ok(read_bytes(os.path.join(rd, "agent-pm-kit-personal.md")) == b"---\ntrigger: always_on\n---\n\n@[personal](" + idx_abs.encode() + b")\n" and a.get("store_created") is True
           and read_text(os.path.join(h, st, "personal", "index", "INDEX.md")) == PERSONAL_HEAD, f"agy import: personal file {read_bytes(os.path.join(rd, 'agent-pm-kit-personal.md'))!r}")
        git_abs = os.path.join(h, st, "rules", "shared", "git.md").replace("\\", "/")  # the absolute form, the only one a live agy run loaded
        ok(read_bytes(os.path.join(rd, "agent-pm-kit-git.md")) == b"---\ntrigger: always_on\n---\n\n@[git](" + git_abs.encode() + b")\n", f"agy import: file bytes {read_bytes(os.path.join(rd, 'agent-pm-kit-git.md'))!r}")
        ok(read_text(os.path.join(h, st, "rules", "shared", "git.md")) == git_txt, "agy import: the import target <state>/rules/shared/git.md is missing")
        ok({f["status"] for f in run(h, "compare", "--platform", "antigravity")["files"] if f["rule"] in allr + ["personal"]} == {"ours"}, "agy import: compare not ours")  # an unchosen group member is not ours
        t1 = tree_snapshot(h)
        ok(run(h, "apply", "--platform", "antigravity", "--choice", "import")["written"] == [] and tree_snapshot(h) == t1, "agy rerun changed something")
        # a file an earlier setup wrote in the `~/` form (its sha recorded): ours, rewritten to the absolute form
        old = b"---\ntrigger: always_on\n---\n\n@[git](~/.agent-pm-kit/rules/git.md)\n"
        write_bytes(os.path.join(rd, "agent-pm-kit-git.md"), old)
        rec = read_json(os.path.join(h, st, "setup.json"))
        rec["platforms"]["antigravity"]["files"]["agent-pm-kit-git.md"] = hashlib.sha256(old).hexdigest()
        write_bytes(os.path.join(h, st, "setup.json"), json.dumps(rec).encode())
        a = run(h, "apply", "--platform", "antigravity", "--choice", "import")
        ok(a["written"] == [os.path.join(rd, "agent-pm-kit-git.md")] and tree_snapshot(h) == t1, f"agy old ~/ form: not rewritten {a!r:.300}")
        for f in os.listdir(rd):  # two files left: what the failure below must keep
            if f not in ("agent-pm-kit-git.md", "agent-pm-kit-commits.md"):
                os.remove(os.path.join(rd, f))
        t2 = tree_snapshot(h)
        sk = run(h, "apply", "--platform", "antigravity", "--choice", "skip")
        ok(no_state(tree_snapshot(h)) == no_state(t2) and sk["rules"] == "declined", f"agy skip: wrote {sk}")
        ok(read_json(os.path.join(h, st, "setup.json"))["platforms"]["antigravity"]["rules"] == "declined", "agy skip: not recorded")
        r = run(h, "apply", "--platform", "antigravity", "--choice", "import", "--modules", "", rc=1)  # the set is chosen once, by the Claude apply
        ok("takes no --modules" in str(r) and no_state(tree_snapshot(h)) == no_state(t2), f"agy --modules: not refused {r!r:.200}")
        # failure on the 4th write: the 3 written before go again, the two left stay
        bad = os.path.join(rd, "agent-pm-kit-execution.md")
        r = run(h, "apply", "--platform", "antigravity", "--choice", "import", "--fail-write", bad, rc=1)
        ok("put back" in str(r) and sorted(os.listdir(rd)) == ["agent-pm-kit-commits.md", "agent-pm-kit-git.md"], f"agy failure: not restored {sorted(os.listdir(rd))}")
        # conflict: the user's own file under our name; never replaced, kept by remove
        write_bytes(os.path.join(rd, "agent-pm-kit-roles.md"), b"# my roles\n")
        t3 = tree_snapshot(h)
        c = run(h, "apply", "--platform", "antigravity", "--choice", "import", rc=1)
        ok([x["path"] for x in c.get("conflicts", [])] == [os.path.join(rd, "agent-pm-kit-roles.md")] and tree_snapshot(h) == t3, f"agy conflict: {c!r:.300}")
        rm = run(h, "remove", "--platform", "antigravity")
        ok(sorted(os.listdir(rd)) == ["agent-pm-kit-roles.md"] and rm["kept"] == [{"path": os.path.join(rd, "agent-pm-kit-roles.md"), "status": "conflict"}] and len(rm["removed"]) == 2,
           f"agy remove: {rm}")
        ok("platforms" not in read_json(os.path.join(h, st, "setup.json")), "agy remove: record left")
        run(h, "restore", bdir)
        files = lambda t: {k: v for k, v in no_state(t).items() if v[0] != "dir"}  # restore puts files back; dirs setup made stay
        ok(files(tree_snapshot(h)) == files(before), "agy restore: not as before")
        # older pm-kit text in GEMINI.md: refused, dropped on request, then import goes
        write_bytes(os.path.join(h, ".gemini", "GEMINI.md"), ("# Mine\n\n" + git_txt).encode())
        r = run(h, "apply", "--platform", "antigravity", "--choice", "import", rc=1)
        ok("drop-old --platform antigravity" in str(r) and os.listdir(rd) == [], f"agy older: not refused {r!r:.200}")
        ok(run(h, "drop-old", "--platform", "antigravity") == {os.path.join(h, ".gemini", "GEMINI.md"): ["Git"]}, "agy drop-old")
        ok(read_bytes(os.path.join(h, ".gemini", "GEMINI.md")) == b"# Mine\n", f"agy drop-old: {read_bytes(os.path.join(h, '.gemini', 'GEMINI.md'))!r}")
        run(h, "apply", "--platform", "antigravity", "--choice", "import")
    # ---- T3 Code instances: a fresh one (no config/) and one whose rules.json holds the user's entry
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        os.makedirs(os.path.join(h, ".gemini"))
        base = os.path.join(h, ".t3", "userdata", "providers", "antigravity")
        new, old = os.path.join(base, "aaa"), os.path.join(base, "bbb")
        os.makedirs(new)
        pn, po = os.path.join(new, "config", "rules.json"), os.path.join(old, "config", "rules.json")
        foreign = b'{"entries": [{"path": "D:/mine"}]}'
        write_bytes(po, foreign)
        ours = {"path": os.path.join(h, ".gemini", "config", "rules").replace("\\", "/")}
        statuses = lambda: [x["status"] for x in run(h, "compare", "--platform", "antigravity").get("t3", [])]
        ok(statuses() == ["missing", "missing"], "t3 compare before apply")
        bdir = run(h, "backup", "--platform", "antigravity").strip()
        a = run(h, "apply", "--platform", "antigravity", "--choice", "import")
        ok({pn, po} <= set(a["written"]) and read_json(pn) == {"entries": [ours]} and read_json(po) == {"entries": [{"path": "D:/mine"}, ours]}, f"t3 import: {read_json(pn)} {read_json(po)}")
        ok(statuses() == ["present", "present"] and run(h, "apply", "--platform", "antigravity", "--choice", "import")["written"] == [], "t3 rerun")
        sk = run(h, "apply", "--platform", "antigravity", "--choice", "skip")
        ok(sk["written"] == [pn, po] and not os.path.exists(pn) and read_json(po) == {"entries": [{"path": "D:/mine"}]}, f"t3 skip: {sk}")
        run(h, "apply", "--platform", "antigravity", "--choice", "import")
        rm = run(h, "remove", "--platform", "antigravity")
        ok(pn in rm["removed"] and rm["edited"] == [po] and read_json(po) == {"entries": [{"path": "D:/mine"}]}, f"t3 remove: {rm}")
        write_bytes(po, foreign)
        run(h, "apply", "--platform", "antigravity", "--choice", "import")
        run(h, "restore", bdir)
        ok(not os.path.exists(pn) and read_bytes(po) == foreign, "t3 restore")
        run(h, "remove", "--platform", "antigravity")  # drops the records restore left
        # an entry the user wrote is theirs: not recorded, so remove leaves it
        hand = json.dumps({"entries": [ours]}).encode()
        write_bytes(pn, hand)
        run(h, "apply", "--platform", "antigravity", "--choice", "import")
        run(h, "remove", "--platform", "antigravity")
        ok(read_bytes(pn) == hand, "t3 hand-written entry touched")
        # unparseable: conflict, nothing at all written
        write_bytes(po, b"{not json")
        t = tree_snapshot(h)
        c = run(h, "apply", "--platform", "antigravity", "--choice", "import", rc=1)
        ok([x["path"] for x in c.get("conflicts", [])] == [po] and tree_snapshot(h) == t, f"t3 unparseable: {c!r:.300}")
        # an instance that gained its own config/rules/: left out, setup's earlier entry taken out again
        write_bytes(po, foreign)
        run(h, "apply", "--platform", "antigravity", "--choice", "import")
        os.makedirs(os.path.join(old, "config", "rules"))
        a = run(h, "apply", "--platform", "antigravity", "--choice", "import")
        ok(a.get("t3_own_rules") == [old] and read_json(po) == {"entries": [{"path": "D:/mine"}]} and statuses() == ["present", "own_rules"], f"t3 own rules: {a!r:.300}")
    # ---- Codex
    head = "<!-- agent-pm-kit:generated by /agent-pm-kit:setup = AGENTS.md + ~/.agent-pm-kit/rules; edit those, then rerun setup -->"
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        ok(run(h, "compare", "--platform", "codex") == {"present": False}, "codex absent: compare")
        ok(run(h, "settings", "--platform", "codex") == {"present": False}, "codex absent: settings")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        cx, other = os.path.join(h, ".codex"), os.path.join(h, "codex-two")
        agents = os.path.join(cx, "AGENTS.md")
        own = b"\xef\xbb\xbf# Mine\r\n\r\nKeep me.\r\n\r\n" + git_txt.replace("\n", "\r\n").encode() + b"# Efficiency\r\n\r\n- my own efficiency line\r\n"
        write_bytes(agents, own)
        rows = [(x["section"], x["match"]) for x in run(h, "compare", "--platform", "codex")["homes"][0]["older_pm_kit"]]
        ok(rows == [("Git", "same"), ("Efficiency", "differs")], f"codex older: rows {rows}")
        r = run(h, "apply", "--platform", "codex", "--choice", "import", rc=1)
        ok("drop-old --platform codex" in str(r) and not os.path.exists(os.path.join(cx, "AGENTS.override.md")), f"codex older: not refused {r!r:.200}")
        bdir = run(h, "backup", "--platform", "codex").strip()
        ok(run(h, "drop-old", "--platform", "codex") == {agents: ["Git"]}, "codex drop-old")
        ok(read_bytes(agents) == b"\xef\xbb\xbf# Mine\r\n\r\nKeep me.\r\n\r\n# Efficiency\r\n\r\n- my own efficiency line\r\n", f"codex drop-old bytes {read_bytes(agents)!r}")
        run(h, "restore", bdir)
        ok(read_bytes(agents) == own, "codex restore after drop-old")
        ok(run(h, "drop-old", "--platform", "codex", "--sections", "Efficiency") == {agents: ["Git", "Efficiency"]}, "codex drop-old --sections")
        ok(read_bytes(agents) == b"\xef\xbb\xbf# Mine\r\n\r\nKeep me.\r\n", f"codex drop-old --sections bytes {read_bytes(agents)!r}")
        # import: override = header + AGENTS.md + every rule; AGENTS.md untouched
        a = run(h, "apply", "--platform", "codex", "--choice", "import")
        ovr = read_text(os.path.join(cx, "AGENTS.override.md"))
        ok(a.get("written") == [os.path.join(cx, "AGENTS.override.md")] and ovr.startswith(head + "\n\n# Mine\n\nKeep me.\n\n# Code search\n") and ovr.endswith(read_text(os.path.join(RULES_DIR, "modules", "writing.md")).rstrip("\n") + "\n\n" + PERSONAL_HEAD)
           and "# Personal memory" not in ovr.replace(PERSONAL_HEAD, "")
           and git_txt in ovr, f"codex import: override {ovr[:200]!r}")
        ok(read_bytes(agents) == b"\xef\xbb\xbf# Mine\r\n\r\nKeep me.\r\n", "codex import: AGENTS.md written")
        t1 = tree_snapshot(h)
        ok(run(h, "apply", "--platform", "codex", "--choice", "import")["written"] == [] and tree_snapshot(h) == t1, "codex rerun changed something")
        ok(run(h, "compare", "--platform", "codex")["homes"][0]["agents_md_changed"] is False, "codex: unchanged AGENTS.md reported changed")
        write_bytes(agents, b"# Mine\n\nNew line.\n")
        ok(run(h, "compare", "--platform", "codex")["homes"][0]["agents_md_changed"] is True, "codex: AGENTS.md change not seen")
        run(h, "apply", "--platform", "codex", "--choice", "import")
        ovr = read_text(os.path.join(cx, "AGENTS.override.md"))
        ok(ovr.startswith(head + "\n\n# Mine\n\nNew line.\n\n# Code search\n") and git_txt in ovr, f"codex: changed AGENTS.md not regenerated {ovr[:200]!r}")
        sk = run(h, "apply", "--platform", "codex", "--choice", "skip")
        ok(sk["rules"] == "declined" and read_text(os.path.join(cx, "AGENTS.override.md")) == ovr, "codex skip: changed the override")
        # deny rules (settings step)
        s1 = run(h, "settings", "--platform", "codex")
        deny = read_text(os.path.join(cx, "rules", "agent-pm-kit.rules"))
        ok(deny.startswith("# agent-pm-kit:generated by /agent-pm-kit:setup from settings/snippets.json permissions.deny; rerun setup to update\n\nprefix_rule(\n"
                           "    pattern = [\"git\", \"commit\", \"--no-verify\"],\n    decision = \"forbidden\",\n") and deny.count("prefix_rule(") == 4, f"codex deny: {deny[:300]!r}")
        ok(s1["execpolicy"] == ("forbidden" if shutil.which("codex") else "codex not found"), f"codex deny: execpolicy {s1['execpolicy']!r}")
        ok(run(h, "settings", "--platform", "codex")["written"] == [], "codex deny: rerun wrote")
        # second home through CODEX_HOME; a failure on its override puts the first home's back too
        os.makedirs(other)
        env2 = {"CODEX_HOME": other}
        t2 = tree_snapshot(h)
        r = run(h, "apply", "--platform", "codex", "--choice", "import", "--fail-write", os.path.join(other, "AGENTS.override.md"), rc=1, env=env2)
        ok("put back" in str(r) and no_state(tree_snapshot(h)) == no_state(t2), f"codex failure: not restored {r!r:.200}")
        a2 = run(h, "apply", "--platform", "codex", "--choice", "import", env=env2)
        ok(a2["written"] == [os.path.join(other, "AGENTS.override.md")] and os.path.isfile(os.path.join(cx, "AGENTS.override.md")), f"codex two homes: {a2['written']}")  # the first home's is current already
        ok(read_text(os.path.join(other, "AGENTS.override.md")).startswith(head + "\n\n# Code search\n"), "codex two homes: override without AGENTS.md")
        # conflict: an override setup did not write
        write_bytes(os.path.join(other, "AGENTS.override.md"), b"# hand written\n")
        t3 = tree_snapshot(h)
        c = run(h, "apply", "--platform", "codex", "--choice", "import", rc=1, env=env2)
        ok([x["path"] for x in c.get("conflicts", [])] == [os.path.join(other, "AGENTS.override.md")] and tree_snapshot(h) == t3, f"codex conflict: {c!r:.300}")
        rm = run(h, "remove", "--platform", "codex", env=env2)
        ok(sorted(rm["removed"]) == sorted([os.path.join(cx, "AGENTS.override.md"), os.path.join(cx, "rules", "agent-pm-kit.rules")])
           and rm["kept"] == [{"path": os.path.join(other, "AGENTS.override.md"), "status": "conflict"}], f"codex remove: {rm}")
        ok(read_bytes(agents) == b"# Mine\n\nNew line.\n" and read_bytes(os.path.join(other, "AGENTS.override.md")) == b"# hand written\n", "codex remove touched the user's files")
        ok("platforms" not in read_json(os.path.join(h, st, "setup.json")), "codex remove: record left")


def modules_selftest(ok, run):
    """Rule modules on a fixture manifest (--fake-modules; the shipped set is empty): compare rows, the flat installed set, the recorded set (kept when --modules is omitted,
    shared by Antigravity and Codex), rules_sha scope, a retired merge record refused, a broken manifest refused. Expected values are literals or spec_sha."""
    st = f".{NAME}"
    entry = {"question": "Keep it tidy?", "example": "tidy", "binds": "all", "settings_keys": []}  # tidy -> shared/, loud -> pm/ (never global)
    core = [f"{n}.md" for n, _ in spec_core()]
    shared_core = [n[len("shared/"):] for n in core if n.startswith("shared/")]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        mods = os.path.join(h, "fixture-mods")
        write_bytes(os.path.join(mods, "modules.json"), json.dumps({"tidy": entry, "loud": {**entry, "binds": "pm"}}).encode())
        write_bytes(os.path.join(mods, "modules", "tidy.md"), b"# Tidy\n\n- keep it tidy\n")
        write_bytes(os.path.join(mods, "modules", "loud.md"), b"# Loud\n\n- say it loud\n")
        fm = ("--fake-modules", mods)
        cfg = os.path.join(h, ".claude")
        write_bytes(os.path.join(cfg, "CLAUDE.md"), b"# Mine\n\n## Tidy\n\n- keep it tidy\n")
        ok("--modules goes with apply" in str(run(h, "compare", "--modules", "tidy", *fm, rc=2)), "modules: --modules outside apply not refused")
        rows = {r["rule"]: r for r in run(h, "compare", *fm)}
        ok(rows["shared/tidy"].get("module") is True and rows["shared/tidy"]["status"] == "same" and rows["pm/loud"]["status"] == "new" and "module" not in rows["shared/git"], f"modules compare: {rows.get('shared/tidy')} {rows.get('pm/loud')}")
        before = tree_snapshot(h)
        r = run(h, "apply", "--choice", "import", "--modules", "tidy,nope", *fm, rc=1)
        ok("unknown module(s): nope; known: tidy, loud" in str(r) and tree_snapshot(h) == before, f"modules: unknown name not refused {r!r:.200}")
        a = run(h, "apply", "--choice", "import", "--modules", "loud,tidy", *fm)
        state_rules = os.path.join(h, st, "rules")
        ok(tree_md(state_rules) == sorted(core + ["pm/loud.md", "shared/tidy.md"]) and sorted(os.listdir(rules_link(cfg))) == sorted(shared_core + ["tidy.md"]), f"modules import: {tree_md(state_rules)}")
        ok(read_bytes(os.path.join(rules_link(cfg), "tidy.md")) == b"# Tidy\n\n- keep it tidy\n", "modules import: tidy.md through the link")
        rec = read_json(os.path.join(h, st, "setup.json"))
        ok(rec["modules"] == ["tidy", "loud"] and rec["rules"] == [f[:-3] for f in core] + ["shared/tidy", "pm/loud"] and a["modules"] == ["tidy", "loud"], f"modules record (manifest order) {rec}")
        ok(rec["rules_sha"] == spec_sha(mods, ["loud", "tidy"]), "modules: rules_sha is not over core + manifest + chosen modules")
        cmp = {r["rule"]: r["status"] for r in run(h, "compare", *fm)}
        ok(cmp["shared/tidy"] == cmp["pm/loud"] == "imported", f"modules compare after import: tidy or loud not imported {cmp}")
        # --modules tidy only: loud.md leaves the installed set; the sha ignores the unchosen module's text
        run(h, "apply", "--choice", "import", "--modules", "tidy", *fm)
        ok(sorted(os.listdir(rules_link(cfg))) == sorted(shared_core + ["tidy.md"]) and not os.path.exists(os.path.join(state_rules, "pm", "loud.md")), f"modules narrowed: {sorted(os.listdir(rules_link(cfg)))}")
        sha1 = read_json(os.path.join(h, st, "setup.json"))["rules_sha"]
        write_bytes(os.path.join(mods, "modules", "loud.md"), b"# Loud\n\n- say it louder\n")
        run(h, "apply", "--choice", "import", *fm)  # omitted -> the recorded set
        rec = read_json(os.path.join(h, st, "setup.json"))
        ok(rec["modules"] == ["tidy"] and rec["rules_sha"] == sha1 == spec_sha(mods, ["tidy"]), f"modules: omitted --modules lost the set or an unchosen text moved the sha {rec}")
        # Antigravity and Codex install the same set
        os.makedirs(os.path.join(h, ".gemini"))
        os.makedirs(os.path.join(h, ".codex"))
        run(h, "apply", "--platform", "antigravity", "--choice", "import", *fm)
        rd = os.path.join(h, ".gemini", "config", "rules")
        ok(sorted(os.listdir(rd)) == sorted(f"agent-pm-kit-{f}" for f in shared_core + ["tidy.md", "personal.md"]), f"modules agy: {sorted(os.listdir(rd))}")
        tidy_abs = os.path.join(h, st, "rules", "shared", "tidy.md").replace("\\", "/")
        ok(read_bytes(os.path.join(rd, "agent-pm-kit-tidy.md")) == b"---\ntrigger: always_on\n---\n\n@[tidy](" + tidy_abs.encode() + b")\n", "modules agy: tidy file bytes")
        run(h, "apply", "--platform", "codex", "--choice", "import", *fm)
        ovr = read_text(os.path.join(h, ".codex", "AGENTS.override.md"))
        ok("\n\n# Tidy\n\n- keep it tidy\n\n" in ovr and ovr.endswith(read_text(os.path.join(h, "fixture-mods", "modules", "tidy.md")).rstrip("\n") + "\n\n" + PERSONAL_HEAD), f"modules codex: override tail {ovr[-80:]!r}")
        # skip records the set for the other platforms; none chosen -> their module files go
        sk = run(h, "apply", "--choice", "skip", "--modules", "", *fm)
        ok(sk["rules"] == "declined" and sk["modules"] == [] and not os.path.exists(os.path.join(state_rules, "shared", "tidy.md")), f"modules skip: {sk}")
        run(h, "apply", "--platform", "antigravity", "--choice", "import", *fm)
        ok(sorted(os.listdir(rd)) == sorted(f"agent-pm-kit-{f}" for f in shared_core + ["personal.md"]), f"modules agy: unchosen module file left {sorted(os.listdir(rd))}")
        # a retired per-rule merge record: compare and apply refuse on every platform, nothing written
        rec = read_json(os.path.join(h, st, "setup.json"))
        write_bytes(os.path.join(h, st, "setup.json"), json.dumps({**rec, "choice": "merge", "rules": ["git"]}).encode())
        before = tree_snapshot(h)
        for args in (("compare",), ("apply", "--choice", "import"), ("compare", "--platform", "codex"), ("apply", "--platform", "antigravity", "--choice", "import")):
            r = run(h, *args, *fm, rc=1)
            ok("records choice merge" in str(r) and MODULES_MIGRATION in str(r), f"merge record: {args} not refused {r!r:.200}")
        ok(tree_snapshot(h) == before, "merge record: a refusal wrote something")
        # a record from before modules (a choice, no set): refused the same way; its set is the migration's to decide, never guessed
        old = {k: v for k, v in rec.items() if k != "modules"}
        write_bytes(os.path.join(h, st, "setup.json"), json.dumps(old).encode())
        before = tree_snapshot(h)
        for args in (("compare",), ("apply", "--choice", "skip", "--modules", ""), ("apply", "--platform", "codex", "--choice", "import")):
            r = run(h, *args, *fm, rc=1)
            ok("no module set (an older setup)" in str(r) and MODULES_MIGRATION in str(r), f"pre-module record: {args} not refused {r!r:.200}")
        ok(tree_snapshot(h) == before, "pre-module record: a refusal wrote something")
    # a broken manifest: refused before anything is read or written
    bad = {
        "a core rule of its audience dir has this name": ({"git": entry}, ["git"]),
        "no ": ({"ghost": entry}, []),
        "fields example, binds, settings_keys missing": ({"x": {"question": "q"}}, ["x"]),
        "binds 'everyone' not one of pm, workers, all": ({"x": {**entry, "binds": "everyone"}}, ["x"]),
        "not an object": ([], []),
    }
    for want, (man, files) in bad.items():
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
            mods = os.path.join(h, "fixture-mods")
            write_bytes(os.path.join(mods, "modules.json"), json.dumps(man).encode())
            for n in files:
                write_bytes(os.path.join(mods, "modules", f"{n}.md"), b"# X\n\n- x\n")
            os.makedirs(os.path.join(h, ".claude"))
            before = tree_snapshot(h)
            r = run(h, "compare", "--fake-modules", mods, rc=1)
            r2 = run(h, "apply", "--choice", "import", "--fake-modules", mods, rc=1)
            ok(want in str(r) and want in str(r2) and tree_snapshot(h) == before, f"broken manifest {want!r}: {r!r:.200}")


def group_selftest(ok, run):
    """Rule groups on fixture manifests: each manifest refusal names its group or module; pick_modules refuses two members of one group; counted_in and module_on give the same
    answers on the record cases (tests/test_parity.py runs them against lib/modules.mjs); sync after a group appears in an unchanged-offered record installs its default member."""
    cs = {"group": "cs", "question": "Which?", "example": "e", "binds": "pm", "settings_keys": []}
    tidy = {"question": "Tidy?", "example": "t", "binds": "pm", "settings_keys": []}

    def member(label, default=None, **extra):
        e = {**cs, "label": label, **extra}
        return e if default is None else {**e, "default": default}

    def fixture(root, entries):
        write_bytes(os.path.join(root, "modules.json"), json.dumps(entries).encode())
        for n in entries:
            write_bytes(os.path.join(root, "modules", f"{n}.md"), f"# {n}\n\n- {n}\n".encode())
        return root

    def refusal(entries):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
            try:
                manifest(fixture(h, entries))
            except SystemExit as e:
                return str(e.code)
        return None

    good = {"tidy": tidy, "cs-auto": member("Auto", True), "cs-built": member("Built-in")}
    nolabel = {k: v for k, v in member("Built-in").items() if k != "label"}
    bad = {
        "two defaults": ({"tidy": tidy, "cs-auto": member("Auto", True), "cs-built": member("Built-in", True)}, "group 'cs': 2 members with default true"),
        "no default": ({"tidy": tidy, "cs-auto": member("Auto"), "cs-built": member("Built-in")}, "group 'cs': 0 members with default true"),
        "unequal questions": ({"tidy": tidy, "cs-auto": member("Auto", True), "cs-built": member("Built-in", question="Other?")}, "group 'cs': members with different questions"),
        "member without label": ({"tidy": tidy, "cs-auto": member("Auto", True), "cs-built": nolabel}, "group 'cs': members without a label: cs-built"),
        "default without group": ({"tidy": {**tidy, "default": True}}, "module 'tidy': default without group"),
    }
    for what, (entries, want) in bad.items():
        got = refusal(entries)
        ok(got is not None and want in got, f"group refusal {what!r}: {got}")
    ok(refusal(good) is None, f"group manifest refused: {refusal(good)}")

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        rules = fixture(os.path.join(h, "rules"), good)
        saved, MOD_ROOT[0] = MOD_ROOT[0], rules
        try:
            try:
                pick_modules(["cs-auto", "cs-built"])
                got = None
            except SystemExit as e:
                got = str(e.code)
            ok(got is not None and "group 'cs': two members chosen" in got, f"pick_modules: two members of one group: {got}")
            ok(pick_modules(["cs-built", "tidy"]) == ["tidy", "cs-built"], "pick_modules: manifest order, one member per group")
        finally:
            MOD_ROOT[0] = saved
        m = manifest(rules)
        ok([n for n in m if counted_in(n, m, {})] == ["tidy", "cs-auto"], "counted_in: no record = non-group + default member")
        cases = [
            ({}, {"tidy": True, "cs-auto": True, "cs-built": False}),
            ({"choice": "import", "modules": ["tidy"], "offered": ["tidy"]}, {"tidy": True, "cs-auto": True, "cs-built": False}),
            ({"choice": "import", "modules": ["tidy"], "offered": ["tidy", "cs-built"]}, {"tidy": True, "cs-auto": False, "cs-built": False}),
            ({"choice": "import", "modules": ["cs-built"], "offered": ["tidy", "cs-auto", "cs-built"]}, {"tidy": False, "cs-auto": False, "cs-built": True}),
            ({"choice": "skip", "rules": "declined", "modules": [], "offered": ["tidy", "cs-auto", "cs-built"]}, {"tidy": False, "cs-auto": False, "cs-built": False}),
        ]
        for rec, want in cases:
            for n, on in want.items():
                ok(module_on(n, rec, mod_root=rules) is on and counted_in(n, m, rec) is on, f"module_on/counted_in {n} for {rec}: want {on}")

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:  # a group a record never offered: sync installs its default, nothing else changes
        mods = fixture(os.path.join(h, "fixture-mods"), {"tidy": tidy})
        fm = ("--fake-modules", mods)
        run(h, "apply", "--choice", "import", "--modules", "tidy", *fm)
        fixture(mods, good)
        s = run(h, "sync", *fm)
        rec = read_json(os.path.join(h, f".{NAME}", "setup.json"))
        ok("pm/cs-auto" in s.get("written", []) and "pm/cs-auto" in rec.get("installed", []) and "pm/cs-built" not in rec.get("installed", []), f"group sync: installed {rec.get('installed')} written {s}")
        ok(os.path.isfile(os.path.join(h, f".{NAME}", "rules", "pm", "cs-auto.md")) and not os.path.exists(os.path.join(h, f".{NAME}", "rules", "pm", "cs-built.md")), "group sync: default member file")
        ok(rec.get("offered") == ["tidy"] and rec.get("modules") == ["tidy"], f"group sync: offered or modules changed {rec}")


def keep_selftest(ok, run):
    """--keep on a temp home: the user's text survives later applies of every platform and reaches the Codex override; "" restores; unknown refused; a kept name that leaves the set goes."""
    st = f".{NAME}"
    mine, longer = b"# Git\n\n- my own git line\n", b"# Git\n\n" + b"x" * 24000 + b"\n"
    shipped = read_bytes(os.path.join(RULES_DIR, "shared", "git.md"))
    other = read_bytes(os.path.join(RULES_DIR, "shared", "execution.md"))
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        os.makedirs(os.path.join(h, ".gemini"))
        os.makedirs(os.path.join(h, ".codex"))
        git, exe = (os.path.join(h, st, "rules", "shared", f) for f in ("git.md", "execution.md"))
        rec = lambda: read_json(os.path.join(h, st, "setup.json"))
        kept_rows = lambda: {r["rule"] for r in run(h, "compare") if r.get("kept")}
        run(h, "apply", "--choice", "import")
        write_bytes(git, mine)
        for args in (("apply", "--choice", "import"), ("apply", "--platform", "codex", "--choice", "import"), ("apply", "--platform", "antigravity", "--choice", "skip")):
            before = tree_snapshot(h)
            r = run(h, *args, "--keep", "shared/git,nope", rc=1)
            ok("--keep: not in the installed rule set: nope" in str(r) and tree_snapshot(h) == before, f"keep unknown {args}: not refused {r!r:.200}")
        ok("--keep goes with apply" in str(run(h, "compare", "--keep", "shared/git", rc=2)), "keep: --keep outside apply not refused")
        a = run(h, "apply", "--choice", "import", "--keep", "shared/git.md")
        ok(a.get("keep") == ["shared/git"] and rec()["keep"] == ["shared/git"] and read_bytes(git) == mine and kept_rows() == {"shared/git"}, f"keep: {a!r:.300}")
        # (args, whether it installs the rule set: a platform skip writes no rule file)
        for args, installs in ((("apply", "--choice", "import"), True), (("apply", "--choice", "skip"), True), (("apply", "--platform", "codex", "--choice", "import"), True),
                               (("apply", "--platform", "antigravity", "--choice", "import"), True), (("apply", "--platform", "antigravity", "--choice", "skip"), False)):
            write_bytes(exe, b"# stale\n")
            run(h, *args)
            ok(read_bytes(git) == mine and read_bytes(exe) == (other if installs else b"# stale\n") and rec()["keep"] == ["shared/git"], f"keep lost by {args}")
        ok("- my own git line" in read_text(os.path.join(h, ".codex", "AGENTS.override.md")), "keep: codex override lacks the kept text")
        write_bytes(git, longer)
        r = run(h, "apply", "--platform", "antigravity", "--choice", "import", rc=1)
        ok("per-file cap" in str(r) and "git.md (" in str(r), f"keep: agy cap not measured on the kept file {r!r:.200}")
        write_bytes(git, mine)
        run(h, "apply", "--choice", "import", "--keep", "")
        ok(read_bytes(git) == shipped and "keep" not in rec() and kept_rows() == set(), "keep \"\": shipped text not back")
        # recorded through a platform apply; a missing kept file is installed
        os.remove(git)
        run(h, "apply", "--platform", "codex", "--choice", "import", "--keep", "shared/git")
        ok(read_bytes(git) == shipped and rec()["keep"] == ["shared/git"], "keep: missing file not installed or not recorded by --platform")
        # a file setup never installed: survives every apply, listed by compare; a recorded one the set no longer holds goes
        foreign, dropped = (os.path.join(h, st, "rules", "shared", f) for f in ("mine.md", "olden.md"))
        write_bytes(foreign, b"# Mine\n")
        write_bytes(dropped, b"# Olden\n")
        write_bytes(os.path.join(h, st, "setup.json"), json.dumps({**rec(), "installed": rec()["installed"] + ["shared/olden"]}).encode())
        for args in (("apply", "--choice", "import"), ("apply", "--platform", "codex", "--choice", "import"), ("apply", "--platform", "antigravity", "--choice", "import")):
            run(h, *args)
            ok(read_bytes(foreign) == b"# Mine\n" and not os.path.exists(dropped), f"foreign: {args} removed it or left the dropped rule")
        rows = [r for r in run(h, "compare") if r["status"] == "foreign"]
        ok(rows == [{"rule": "shared/mine", "status": "foreign", "path": foreign}], f"foreign: compare {rows}")
        # a pre-split record (flat names, or none recorded as "installed"): apply refuses naming the migration, nothing written; sync leaves the old copies
        now = rec()
        for old in ({**now, "installed": ["git", "worker"]}, {k: v for k, v in now.items() if k != "installed"}):
            write_bytes(os.path.join(h, st, "setup.json"), json.dumps(old).encode())
            before = tree_snapshot(h)
            r = run(h, "apply", "--choice", "import", rc=1)
            ok("0.1.25_rules_split" in str(r) and run(h, "sync") == {"written": [], "codex": [], "recorded": False} and tree_snapshot(h) == before, f"pre-split record: not refused or written {r!r:.200}")
        write_bytes(os.path.join(h, st, "setup.json"), json.dumps(now).encode())
        gone = fresh_default()[-1]
        run(h, "apply", "--choice", "import", "--modules", ",".join(fresh_default()[:-1]))
        ok(not os.path.exists(os.path.join(h, st, "rules", "shared", f"{gone}.md")) and os.path.isfile(foreign), f"foreign: unchosen {gone} left or the user's file removed")
        # a kept module that leaves the set: file and record go
        mod = fresh_default()[0]
        run(h, "apply", "--choice", "import", "--keep", f"shared/{mod}")
        run(h, "apply", "--choice", "import", "--modules", "")
        ok(not os.path.exists(os.path.join(h, st, "rules", "shared", f"{mod}.md")) and "keep" not in rec(), f"keep: unchosen module {mod} left")


def sync_selftest(ok, run):
    """sync on a fixture manifest (--fake-modules): a changed module text reaches the installed copy and the Codex override, a kept file stays, the unchanged set records the shipped rules_sha
    (Claude + Codex import records; a declined record keeps its sha); a new module in the manifest = set changed: texts synced, every sha kept; no "installed" -> nothing. Expected shas: spec_sha."""
    st = f".{NAME}"
    entry = {"question": "Keep it tidy?", "example": "tidy", "binds": "all", "settings_keys": []}
    old_tidy, new_tidy, mine = b"# Tidy\n\n- keep it tidy\n", b"# Tidy\n\n- keep it tidier\n", b"# Git\n\n- mine\n"
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        mods = os.path.join(h, "fixture-mods")
        write_bytes(os.path.join(mods, "modules.json"), json.dumps({"tidy": entry}).encode())
        write_bytes(os.path.join(mods, "modules", "tidy.md"), old_tidy)
        fm = ("--fake-modules", mods)
        rec = lambda: read_json(os.path.join(h, st, "setup.json"))
        copy = lambda n: read_bytes(os.path.join(h, st, "rules", *f"{n}.md".split("/")))
        ovr = os.path.join(h, ".codex", "AGENTS.override.md")
        ok(run(h, "sync", *fm) == {"written": [], "codex": [], "recorded": False} and not os.path.exists(os.path.join(h, st)), "sync before setup wrote something")
        os.makedirs(os.path.join(h, ".codex"))
        run(h, "apply", "--choice", "import", "--modules", "tidy", "--keep", "shared/git", *fm)
        run(h, "apply", "--platform", "codex", "--choice", "import", *fm)
        ok(rec()["offered"] == ["tidy"], f"sync: apply did not record offered {rec()}")
        old_sha = rec()["rules_sha"]
        ok(run(h, "sync", *fm) == {"written": [], "codex": [], "recorded": True} and rec()["rules_sha"] == old_sha, "sync: a current install changed")
        write_bytes(os.path.join(h, st, "rules", "shared", "git.md"), mine)
        write_bytes(os.path.join(h, st, "rules", "shared", "execution.md"), b"# stale\n")
        write_bytes(os.path.join(mods, "modules", "tidy.md"), new_tidy)
        s = run(h, "sync", *fm)
        ok(sorted(s["written"]) == ["shared/execution", "shared/tidy"] and s["codex"] == [ovr] and s["recorded"] is True, f"sync: {s}")
        ok(copy("shared/tidy") == new_tidy and copy("shared/git") == mine and copy("shared/execution") == read_bytes(os.path.join(RULES_DIR, "shared", "execution.md")), "sync: copies not current or the kept file overwritten")
        ok("- keep it tidier" in read_text(ovr) and "- mine" in read_text(ovr), "sync: codex override not regenerated from the copies")
        want = spec_sha(mods, ["tidy"])
        ok(want != old_sha and rec()["rules_sha"] == want and rec()["platforms"]["codex"]["rules_sha"] == want, f"sync: shas not recorded {rec()['rules_sha']} {want}")
        # declined Claude record: texts synced, its sha kept (the declined nudge re-asks)
        run(h, "apply", "--choice", "skip", *fm)
        write_bytes(os.path.join(mods, "modules", "tidy.md"), old_tidy)
        s = run(h, "sync", *fm)
        ok(s["written"] == ["shared/tidy"] and rec()["rules_sha"] == want and rec()["platforms"]["codex"]["rules_sha"] == spec_sha(mods, ["tidy"]), f"sync declined: {s} {rec()['rules_sha']}")
        # a new module offered: set changed -> texts synced, shas kept (the nudge asks the module question)
        before = rec()
        write_bytes(os.path.join(mods, "modules.json"), json.dumps({"tidy": entry, "loud": entry}).encode())
        write_bytes(os.path.join(mods, "modules", "loud.md"), b"# Loud\n")
        write_bytes(os.path.join(mods, "modules", "tidy.md"), new_tidy)
        s = run(h, "sync", *fm)
        ok(s["written"] == ["shared/tidy"] and s["recorded"] is False and rec() == before and copy("shared/loud") is None, f"sync set changed: {s}")


SPEC_DIRS = {"all": "shared", "pm": "pm", "workers": "worker"}  # selftest expectation of BINDS_DIR, written out


def spec_core(root=RULES_DIR):
    """selftest expectation: [(installed name, path)] of the core files, globbed per audience dir and sorted by name (not rule_files, the code under test)."""
    return sorted((f"{a}/{os.path.basename(f)[:-3]}", f) for a in ("shared", "pm", "worker") for f in glob.glob(os.path.join(root, a, "*.md")))


def fresh_installed(root=RULES_DIR):
    """selftest expectation: installed names of a fresh install = core names, then the fresh-default modules under their binds' dir (manifest order)."""
    with open(os.path.join(root, "modules.json"), encoding="utf-8") as f:
        m = json.load(f)
    return [n for n, _ in spec_core(root)] + [f"{SPEC_DIRS[m[n]['binds']]}/{n}" for n in fresh_default(root)]


def tree_md(d):
    """-> sorted relative names ("shared/git.md") of every .md under d."""
    return sorted(os.path.relpath(f, d).replace(os.sep, "/") for f in glob.glob(os.path.join(d, "**", "*.md"), recursive=True))


def fresh_default(root=RULES_DIR):
    """selftest expectation: the fresh-install module set = non-group modules + each group's default member, read from modules.json (not counted_in, the code under test)."""
    with open(os.path.join(root, "modules.json"), encoding="utf-8") as f:
        m = json.load(f)
    return [n for n, e in m.items() if "group" not in e or e.get("default") is True]


def rule_tree_problems(root=RULES_DIR):
    """-> problems of a shipped rules tree (root = rules/: core <audience>/*.md, modules.json, modules/*.md); [] = sound. Three invariants:
    manifest keys == modules/*.md stems (a stray file is never installed, an entry without file breaks setup);
    no core file names a module (`name`, name.md, modules/name, or its H1 title, case-sensitive) -- core is always installed, a module may be off -> dangling reference;
    every line with a letter or digit lives once across all files (one home per rule; a copy in core survives the module being off, a copy in two modules drifts), except
    a line shared only by members of one group (alternatives, never installed together) and a heading shared by the audience parts of one core file (shared/git.md, pm/git.md). Lines of markup only (`|---|`) are exempt."""
    probs = []
    try:
        with open(os.path.join(root, "modules.json"), encoding="utf-8") as f:
            entries = json.load(f)
    except (OSError, ValueError, TypeError) as e:
        return [f"modules.json: {e}"]
    keys = set(entries)
    group_of = {f"modules/{n}.md": e.get("group") for n, e in entries.items() if isinstance(e, dict)}
    stems = {os.path.splitext(os.path.basename(p))[0] for p in glob.glob(os.path.join(root, "modules", "*.md"))}
    probs += [f"modules/{n}.md: no modules.json entry" for n in sorted(stems - keys)]
    probs += [f"modules.json: {n}: no modules/{n}.md" for n in sorted(keys - stems)]
    texts = {f"modules/{n}.md": read_text(os.path.join(root, "modules", f"{n}.md")) for n in sorted(stems)}
    core = {f"{n}.md": read_text(p) for n, p in rule_files(root)}
    for n in sorted(stems):
        title = next((ln[2:].strip() for ln in texts[f"modules/{n}.md"].splitlines() if ln.startswith("# ")), None)
        ref = re.compile("|".join([re.escape(f"`{n}`"), rf"\b{re.escape(n)}\.md\b", rf"\bmodules/{re.escape(n)}\b"] + ([rf"\b{re.escape(title)}\b"] if title else [])))
        for fname, text in core.items():
            for i, ln in enumerate(text.splitlines(), 1):
                if ref.search(ln):
                    probs.append(f"{fname}:{i}: names module {n}")
    seen = {}
    for fname, text in {**core, **texts}.items():
        for i, ln in enumerate(text.splitlines(), 1):
            if re.search(r"[^\W_]", ln):
                seen.setdefault(ln.strip(), []).append(f"{fname}:{i}")
    def alternatives(at):  # every place a module of one group: only one of them is ever installed
        gs = {group_of.get(a.rsplit(":", 1)[0]) for a in at}
        return len(gs) == 1 and None not in gs
    def parts(ln, at):  # the same heading over the audience parts of one core file
        files = [a.rsplit(":", 1)[0] for a in at]
        return ln.startswith("#") and len(set(files)) == len(files) and all(f in core for f in files) and len({f.split("/")[1] for f in files}) == 1
    probs += [f"line in {len(at)} places ({', '.join(at)}): {ln[:80]}" for ln, at in seen.items() if len(at) > 1 and not alternatives(at) and not parts(ln, at)]
    return probs


def rule_tree_selftest(ok):
    """rule_tree_problems on the shipped tree (sound) and on one mutated copy per invariant; each mutation must yield exactly its own problem."""
    ok(rule_tree_problems() == [], f"shipped rules tree: {rule_tree_problems()}")
    mods = manifest(RULES_DIR)
    first = next(iter(mods))
    last = next(n for n in reversed(mods) if "group" not in mods[n])  # a group member's title is its alternatives' too
    line = next(ln for ln in read_text(module_file(first, RULES_DIR)).splitlines() if ln.startswith("- "))
    title = read_text(module_file(last, RULES_DIR)).splitlines()[0][2:]
    git_text, pm_lines = read_text(os.path.join(RULES_DIR, "shared", "git.md")).splitlines(), len(read_text(os.path.join(RULES_DIR, "pm", "git.md")).splitlines())
    git_lines = len(git_text)
    git_rule = next(ln for ln in git_text if ln.startswith("- "))
    git_at = git_text.index(git_rule) + 1
    first_at = read_text(module_file(first, RULES_DIR)).splitlines().index(line) + 1
    mutations = {
        "stray module file": (lambda r: write_bytes(os.path.join(r, "modules", "stray.md"), b"# Stray\n\n- stray rule\n"), ["modules/stray.md: no modules.json entry"]),
        "entry without file": (lambda r: os.remove(os.path.join(r, "modules", f"{first}.md")), [f"modules.json: {first}: no modules/{first}.md"]),
        "core names a module (backticks)": (lambda r: append(os.path.join(r, "shared", "git.md"), f"- see `{first}`\n"), [f"shared/git.md:{git_lines + 1}: names module {first}"]),
        "core names a module (title)": (lambda r: append(os.path.join(r, "shared", "git.md"), f"- see {title}\n"), [f"shared/git.md:{git_lines + 1}: names module {last}"]),
        "line in two files": (lambda r: append(os.path.join(r, "shared", "git.md"), line + "\n"), [f"line in 2 places (shared/git.md:{git_lines + 1}, modules/{first}.md:{first_at}): {line[:80]}"]),
        "rule line in two audience parts": (lambda r: append(os.path.join(r, "pm", "git.md"), git_rule + "\n"), [f"line in 2 places (pm/git.md:{pm_lines + 1}, shared/git.md:{git_at}): {git_rule[:80]}"]),
        "heading in two core files": (lambda r: append(os.path.join(r, "shared", "git.md"), "# Execution\n"), [f"line in 4 places (pm/execution.md:1, shared/execution.md:1, shared/git.md:{git_lines + 1}, worker/execution.md:1): # Execution"]),
    }
    for what, (mutate, want) in mutations.items():
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
            r = os.path.join(h, "rules")
            shutil.copytree(RULES_DIR, r)
            mutate(r)
            got = rule_tree_problems(r)
            ok(got == want, f"rule tree guard {what!r}: {got} != {want}")


def append(path, text):
    with open(path, "a", encoding="utf-8", newline="\n") as f:
        f.write(text)


def spec_sha(mod_root, mods):
    """The rules_sha contract written out on its own (selftest expectation, not a call of rules_sha): core rules/<audience>/*.md by "<audience>/<stem>.md", modules.json, then each chosen module's file by name."""
    blobs = [(f"{n}.md".encode(), read_bytes(f)) for n, f in spec_core()]
    blobs.append((b"modules.json", read_bytes(os.path.join(mod_root, "modules.json"))))
    blobs += [(f"modules/{n}.md".encode(), read_bytes(os.path.join(mod_root, "modules", f"{n}.md"))) for n in sorted(mods)]
    return hashlib.sha256(b"".join(n + b"\0" + d + b"\0" for n, d in blobs)).hexdigest()


def memory_selftest(ok, run):
    """memory on a temp home: status/list see the store and a project layer; codex off writes the project keys + the trust entry (absent -> written, trusted -> unchanged, other value -> reported), remove restores the bytes; agy rule written once; claude off on the tracked settings.json (absent -> written, false -> unchanged, true -> reported; formats kept; remove restores); delete refuses a foreign file."""
    for text, want in (("", "[features]\nm = false\n"), ("model = 'x'", "model = 'x'\n\n[features]\nm = false\n"),
                       ("[features]\nother = 1\n[x]\n", "[features]\nm = false\nother = 1\n[x]\n"), ("[features]\r\nm = true\r\n", "[features]\r\nm = false\r\n")):
        ok(toml_set(text, "features", "m = false", "m") == want, f"toml_set({text!r}) = {toml_set(text, 'features', 'm = false', 'm')!r}")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as h:
        root = os.path.join(h, "proj")
        os.makedirs(os.path.join(root, "docs", ".agent"))
        store = os.path.join(h, ".claude", "projects", project_key(root), "memory")
        write_bytes(os.path.join(store, "fact.md"), b"x\n")
        st = run(h, "memory", "status", "--project", root)
        ok([(e["on"], [os.path.basename(f) for f in e["files"]]) for e in st["claude"]] == [(True, ["fact.md"])], f"memory status: {st['claude']!r}")
        write_bytes(os.path.join(root, ".claude", "settings.local.json"), b'{"autoMemoryEnabled": false}\n')
        ok([e["on"] for e in run(h, "memory", "status", "--project", root)["claude"]] == [False], "memory status: project settings.local.json false not seen")
        ok(run(h, "memory", "list", "--project", root)["claude"] == [os.path.join(store, "fact.md")], "memory list")
        cp = claude_project_file(root)
        off_c = run(h, "memory", "off", "--platform", "claude", "--project", root)  # absent -> written
        ok(off_c["written"] == [cp] and off_c["conflicts"] == [] and read_bytes(cp) == b'{\n  "autoMemoryEnabled": false\n}\n', f"claude off absent: {off_c!r} {read_bytes(cp)!r}")
        ok(run(h, "memory", "off", "--platform", "claude", "--project", root)["written"] == [] and read_bytes(cp) == b'{\n  "autoMemoryEnabled": false\n}\n', "claude off rerun (already false) wrote")
        tp = os.path.join(h, "proj-true")  # the user's own true: reported, kept
        tp_file = claude_project_file(tp)
        write_bytes(tp_file, b'{\n  "autoMemoryEnabled": true,\n  "model": "x"\n}\n')
        o3 = run(h, "memory", "off", "--platform", "claude", "--project", tp, rc=1)
        ok(o3["conflicts"] == [{"path": tp_file, "autoMemoryEnabled": True}] and read_bytes(tp_file) == b'{\n  "autoMemoryEnabled": true,\n  "model": "x"\n}\n', f"claude true: {o3!r}")
        fmts = [(b'{\n  "model": "x",\n  "permissions": {\n    "deny": ["Bash(rm -rf /)"]\n  }\n}\n', b'{\n  "model": "x",\n  "permissions": {\n    "deny": ["Bash(rm -rf /)"]\n  },\n  "autoMemoryEnabled": false\n}\n'),
                (b'{"model":"x"}', b'{"model":"x","autoMemoryEnabled":false}'),
                (b"{\n}\n", b'{\n  "autoMemoryEnabled": false\n}\n'),
                (b'{\r\n  "model": "x"\r\n}\r\n', b'{\r\n  "model": "x",\r\n  "autoMemoryEnabled": false\r\n}\r\n')]
        fps = [os.path.join(h, "fmt", str(i), ".claude", "settings.json") for i in range(len(fmts))]
        for i, (before, after) in enumerate(fmts):
            write_bytes(fps[i], before)
            run(h, "memory", "off", "--platform", "claude", "--project", os.path.dirname(os.path.dirname(fps[i])))
            ok(read_bytes(fps[i]) == after, f"claude off format {i}: {read_bytes(fps[i])!r}")
        ok(all(e["on"] is False for e in run(h, "memory", "status", "--project", os.path.dirname(os.path.dirname(fps[0])))["claude"]), "claude status: tracked settings.json false not seen")
        rmc = run(h, "memory", "remove")
        ok(sorted(rmc["reverted"]) == sorted(canon(p) for p in [cp, *fps]) and read_bytes(cp) is None and all(read_bytes(fps[i]) == fmts[i][0] for i in range(len(fmts))) and read_bytes(tp_file) == b'{\n  "autoMemoryEnabled": true,\n  "model": "x"\n}\n', f"claude remove: {rmc!r}")
        home_toml, toml = os.path.join(h, ".codex", "config.toml"), os.path.join(root, ".codex", "config.toml")
        write_bytes(home_toml, b"[features]\nmemories = true\n")
        cs = run(h, "memory", "status", "--project", root)["codex"]
        ok([(x["trusted"], x["on"]) for x in cs["homes"]] == [(False, True)], f"codex status: {cs!r}")
        off = run(h, "memory", "off", "--platform", "codex", "--project", root)  # trust absent -> written
        ok(read_bytes(toml) == b"[features]\nmemories = false\n\n[memories]\ngenerate_memories = false\nuse_memories = false\n" and off["written"] == [toml, home_toml]
           and read_bytes(home_toml) == f"[features]\nmemories = true\n\n[projects.'{os.path.abspath(root)}']\ntrust_level = \"trusted\"\n".encode(), f"codex off: {read_bytes(toml)!r} {read_bytes(home_toml)!r} {off!r}")
        ok([(x["trusted"], x["on"]) for x in run(h, "memory", "status", "--project", root)["codex"]["homes"]] == [(True, False)], "codex: trusted project layer not counted")
        ok(run(h, "memory", "off", "--platform", "codex", "--project", root)["written"] == [], "codex off rerun (already trusted) wrote")
        h2 = os.path.join(h, ".codex-b")  # a second home whose entry for the project has another trust_level -> reported, kept
        other = f"[projects.'{os.path.abspath(root)}']\ntrust_level = \"untrusted\"\n".encode()
        write_bytes(os.path.join(h2, "config.toml"), other)
        o2 = run(h, "memory", "off", "--platform", "codex", "--project", root, rc=1)
        ok(o2["conflicts"] == [{"path": os.path.join(h2, "config.toml"), "trust_level": "untrusted"}] and read_bytes(os.path.join(h2, "config.toml")) == other, f"codex other trust_level: {o2!r}")
        rule = os.path.join(root, ".agents", "rules", f"{NAME}-memory.md")
        ok(run(h, "memory", "off", "--platform", "antigravity", "--project", root)["written"] == [rule] and read_bytes(rule) == AGY_MEMORY_RULE, "agy off: rule not written")
        rm = run(h, "memory", "remove")
        ok(read_bytes(home_toml) == b"[features]\nmemories = true\n" and read_bytes(toml) is None and read_bytes(rule) is None
           and sorted(rm["reverted"]) == sorted([canon(toml), canon(home_toml), canon(rule)]), f"memory remove: {rm!r}")
        foreign = os.path.join(h, "other.md")
        write_bytes(foreign, b"y\n")
        ok("not a file of this project" in run(h, "memory", "delete", "--project", root, "--files", foreign, rc=1) and read_bytes(foreign) == b"y\n", "memory delete: foreign file not refused")
        d = run(h, "memory", "delete", "--project", root, "--files", os.path.join(store, "fact.md"))
        ok(not os.path.exists(os.path.join(store, "fact.md")) and os.path.isdir(d["backup"]), f"memory delete: {d!r}")


def selftest():
    """Fixture homes: none / same rule / contradicting rule / already imported. Each run as a subprocess under a temp HOME + USERPROFILE."""
    fails = []
    real = config_dir()
    real_before = {t: hashlib.sha256(read_bytes(os.path.join(real, t)) or b"").hexdigest() for t in TARGETS}
    real_state = os.path.join(os.path.expanduser("~"), "." + NAME)
    real_state_before = sorted(os.listdir(real_state)) if os.path.isdir(real_state) else None
    real_other = lambda: {p: sha(read_bytes(p)) for p in user_files("codex") + platform_targets("codex") + platform_targets("antigravity")}  # this host's ~/.codex, ~/.gemini
    real_other_before = real_other()

    def ok(cond, msg):
        if not cond:
            fails.append(msg)
            print(f"FAIL {msg}")

    def run(home, *args, rc=0, env=None):
        extra, env = env or {}, {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CONFIG_DIR", "CODEX_HOME")}
        env.update(HOME=home, USERPROFILE=home, **extra)
        r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), *args], env=env, capture_output=True, text=True, encoding="utf-8")
        ok(r.returncode == rc, f"{args}: rc {r.returncode} != {rc}: {r.stderr.strip()[-300:]}")
        try:
            return json.loads(r.stdout)
        except ValueError:
            return r.stdout or r.stderr  # a refusal speaks on stderr

    def snapshot(home):
        cfg = os.path.join(home, ".claude")
        return {t: read_bytes(os.path.join(cfg, t)) for t in TARGETS}

    def mtimes(home):
        cfg = os.path.join(home, ".claude")
        return {t: os.stat(os.path.join(cfg, t)).st_mtime_ns for t in TARGETS if os.path.exists(os.path.join(cfg, t))}

    git_rule = read_text(os.path.join(RULES_DIR, "shared", "git.md"))
    allr = fresh_installed()  # fresh homes: no set recorded -> the fresh-install set
    all_md = sorted(f"{n}.md" for n in allr)
    shared_md = sorted(f"{n[len('shared/'):]}.md" for n in allr if n.startswith("shared/"))
    fixtures = {
        "none": {},
        # CRLF + BOM + own text: restore must give these bytes back, the block must keep the file's line ends
        "same": {"CLAUDE.md": b"\xef\xbb\xbf# Mine\r\n\r\nKeep this.\r\n\r\n" + git_rule.replace("\n", "\r\n").encode(),
                 "settings.json": b'{\n  "permissions": {"deny": ["Bash(rm -rf /)"]}, "model": "x"\n}\n'},
        "contradicts": {"CLAUDE.md": b"# Commits\n\n- Always add a Co-authored-by trailer naming the agent.\n",
                        "settings.json": b'{"attribution": {"commit": "Co-authored-by: bot", "pr": ""}}'},
        "legacy": {"CLAUDE.md": f"# Mine\n\n{BEGIN}\n@~/.{NAME}/rules/roles.md\n{END}\n".encode()},
    }
    for label, files in fixtures.items():
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
            cfg = os.path.join(home, ".claude")
            os.makedirs(cfg)
            for t, data in files.items():
                with open(os.path.join(cfg, t), "wb") as f:
                    f.write(data)
            orig = snapshot(home)
            bdir = run(home, "backup").strip()
            ok(os.path.isdir(bdir) and bdir.startswith(home), f"{label}: backup dir {bdir!r} not under the temp home")
            if label == "legacy":  # the retired block: compare and apply refuse, nothing written
                for args in (("compare",), ("apply", "--choice", "import")):
                    r = run(home, *args, rc=1)
                    ok(MIGRATION in str(r), f"legacy: {args} does not name the migration: {r!r:.200}")
                ok(snapshot(home) == orig and not os.path.lexists(rules_link(cfg)), "legacy: refusal wrote something")
                continue
            cmp = run(home, "compare")
            st = {(r["rule"], r["section"]): r["status"] for r in cmp}
            if label == "none":
                ok(set(st.values()) == {"new"}, f"none: statuses {set(st.values())}")
            if label == "same":
                ok(st[("shared/git", "Git")] == "same", f"same: git status {st[('shared/git', 'Git')]}")
                ok(st[("shared/roles", "Roles")] == "new", f"same: roles status {st[('shared/roles', 'Roles')]}")
            if label == "contradicts":
                row = next(r for r in cmp if (r["rule"], r["section"]) == ("shared/commits", "Commits"))
                ok(row["status"] == "differs" and row.get("module") is True and "Co-authored-by trailer naming" in row["user_text"] and "Never add" in row["rule_text"], f"contradicts: {row}")
            a1 = run(home, "apply", "--choice", "import")
            ok(a1["rules"] == allr and len(a1["rules_sha"]) == 64 and a1["linked"] == [rules_link(cfg)], f"{label}: apply {a1}")
            link = rules_link(cfg)
            ok(is_link(link) and link_target(link) == _key(os.path.join(home, "." + NAME, "rules", "shared")), f"{label}: link {link_target(link)!r}")
            if NT:  # junction, not a symlink: no admin right needed
                ok(not os.path.islink(link) and bool(os.lstat(link).st_file_attributes & REPARSE), f"{label}: not a junction")
            ok(sorted(os.listdir(link)) == shared_md, f"{label}: rule files through the link {os.listdir(link)}")
            ok(snapshot(home)["CLAUDE.md"] == orig["CLAUDE.md"], f"{label}: apply wrote CLAUDE.md")
            ok({r["status"] for r in run(home, "compare") if not r.get("module") or r["rule"].split("/")[-1] in fresh_default()} == {"imported"}, f"{label}: compare after import does not read the link")  # an unchosen group member's row stays new
            s1 = run(home, "settings")
            after1, m1 = snapshot(home), mtimes(home)
            if label == "same":
                ok(json.loads(after1["settings.json"])["model"] == "x" and "Bash(rm -rf /)" in json.loads(after1["settings.json"])["permissions"]["deny"], "same: settings lost a user key")
            if label == "contradicts":
                ok(s1["conflicts"] == [{"path": "attribution.commit", "current": "Co-authored-by: bot", "snippet": ""}], f"contradicts: conflicts {s1['conflicts']}")
                ok(json.loads(after1["settings.json"])["attribution"]["commit"] == "Co-authored-by: bot", "contradicts: conflict overwritten without --take")
            # second run: no byte, no mtime, no link changed
            tree1 = tree_snapshot(home)
            a2 = run(home, "apply", "--choice", "import")
            s2 = run(home, "settings")
            ok(a2["linked"] == [] and tree_snapshot(home) == tree1 and snapshot(home) == after1 and mtimes(home) == m1 and s2["changed"] is False and not s2["added"], f"{label}: second run changed something: {a2} {s2}")
            if label == "contradicts":
                s3 = run(home, "settings", "--take", "attribution.commit")
                ok(json.loads(snapshot(home)["settings.json"])["attribution"]["commit"] == "" and s3["taken"], f"contradicts: --take {s3}")
            # skip removes this install's link; per-rule merge is gone from the CLI; an unknown module changes nothing
            sk = run(home, "apply", "--choice", "skip")
            ok(not os.path.lexists(link) and sk["choice"] == "skip" and sk["modules"] == fresh_default() and snapshot(home)["CLAUDE.md"] == after1["CLAUDE.md"], f"{label}: skip left a rules link or changed CLAUDE.md")
            run(home, "apply", "--choice", "merge", rc=2)
            ok(tree_md(os.path.join(home, "." + NAME, "rules")) == all_md, f"{label}: rules copy")
            # restore: byte-identical, absent files removed
            res = run(home, "restore", bdir)
            ok(snapshot(home) == orig, f"{label}: restore not byte-identical: {res}")
            run(home, "apply", "--choice", "import")
            rm0 = run(home, "remove")
            ok(rm0["rules_link"] == {"removed": [link], "kept": []} and not os.path.lexists(link) and snapshot(home)["CLAUDE.md"] == orig["CLAUDE.md"], f"{label}: remove {rm0['rules_link']}")
            ok(tree_md(os.path.join(home, "." + NAME, "rules")) == all_md, f"{label}: remove went through the link into the rules copy")
            # remove also reverts the settings step: every recorded change whose value is still setup's; a file setup created goes again
            run(home, "settings")
            if label == "none":
                cur = json.loads(snapshot(home)["settings.json"])
                cur["attribution"]["commit"] = "mine"  # the user changed one value setup set: kept
                write_bytes(os.path.join(home, ".claude", "settings.json"), json.dumps(cur).encode())
            rm = run(home, "remove")["settings"]
            after = snapshot(home)["settings.json"]
            if label == "none":
                ok(json.loads(after) == {"attribution": {"commit": "mine", "pr": ""}} and rm["kept"] == ["attribution"] and rm["reverted"], f"none: settings revert {rm} -> {after!r}")
            else:
                ok((after is None if orig["settings.json"] is None else json.loads(after) == json.loads(orig["settings.json"])) and rm["reverted"] and not rm["kept"], f"{label}: settings revert {rm} -> {after!r}")
            ok("settings" not in read_json(os.path.join(home, "." + NAME, "setup.json")), f"{label}: settings record left after remove")
            ok(run(home, "remove")["settings"] == {"reverted": [], "kept": []}, f"{label}: second remove did something")
    # a snippet key a module owns (attribution <- commits) follows the module: off -> skipped, setup's own earlier value reverted, the user's kept, other keys untouched
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as home:
        sj = os.path.join(home, ".claude", "settings.json")
        os.makedirs(os.path.dirname(sj))
        run(home, "apply", "--choice", "import", "--modules", "language")
        s = run(home, "settings")
        ok(s["skipped"] == [{"key": "attribution", "module": "commits"}] and "attribution" not in read_json(sj) and "permissions" in read_json(sj), f"settings commits off: {s}")
        run(home, "apply", "--choice", "import", "--modules", "language,commits")
        s = run(home, "settings")
        ok("skipped" not in s and read_json(sj)["attribution"] == {"commit": "", "pr": ""}, f"settings commits on: {s}")
        run(home, "apply", "--choice", "import", "--modules", "language")
        s = run(home, "settings", "--keys", "attribution")
        ok(s["skipped"] == [{"key": "attribution", "module": "commits"}] and s["off_reverted"]["reverted"] == ["attribution"] and "attribution" not in read_json(sj), f"settings commits off again: {s}")
        ops = read_json(os.path.join(home, "." + NAME, "setup.json"))["settings"][canon(os.path.join(home, ".claude"))]["ops"]
        ok({op["path"][0] for op in ops} == {"permissions", "statusLine"}, f"settings: the other keys' records lost {ops}")
        ok(run(home, "settings")["off_reverted"] == {"reverted": [], "kept": []}, "settings: a second run reverted again")
        run(home, "apply", "--choice", "skip", "--modules", "commits")  # rules declined: every module off, its key too
        ok(run(home, "settings")["skipped"] == [{"key": "attribution", "module": "commits"}], "settings: commits chosen but rules declined still merged attribution")
    # Antigravity body: a home path with spaces and "(" -> the absolute path whole, as agy's include pattern captures it; ")" -> refused, nothing written
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        h = os.path.join(tmp, "Jo Doe (work")
        os.makedirs(os.path.join(h, ".gemini"))
        run(h, "apply", "--platform", "antigravity", "--choice", "import")
        body = read_text(os.path.join(h, ".gemini", "config", "rules", "agent-pm-kit-git.md"))
        want = os.path.join(h, "." + NAME, "rules", "shared", "git.md").replace("\\", "/")
        m = AGY_INCLUDE.search(body)
        ok(m is not None and m.group(2) == want and os.path.isfile(m.group(2)), f"agy spaced path: {body!r}")
        h2 = os.path.join(tmp, "Jo Doe (work)")
        os.makedirs(os.path.join(h2, ".gemini"))
        before = tree_snapshot(h2)
        r = run(h2, "apply", "--platform", "antigravity", "--choice", "import", rc=1)
        ok("would end the path there" in str(r) and tree_snapshot(h2) == before, f"agy ')' path: not refused {r!r:.200}")
    # setup.json carries the sha bootstrap.mjs compares
    with tempfile.TemporaryDirectory() as home:
        os.makedirs(os.path.join(home, ".claude"))
        run(home, "apply", "--choice", "skip")
        rec = read_json(os.path.join(home, "." + NAME, "setup.json"))
        ok(rec == {"version": plugin_version(), "rules_sha": spec_sha(RULES_DIR, fresh_default()), "choice": "skip", "rules": "declined", "modules": fresh_default(), "offered": list(manifest()), "installed": allr}, f"setup.json {rec}")
        ok(run(home, "t3", "no") == {"t3": False} and read_json(os.path.join(home, "." + NAME, "setup.json"))["rules"] == "declined", "t3 no: record")
        run(home, "apply", "--choice", "skip")
        ok(read_json(os.path.join(home, "." + NAME, "setup.json")).get("t3") is False, "apply dropped the t3 answer")
        ok(run(home, "t3", "yes") == {"t3": True}, "t3 yes: record")
        fake_agy = os.path.join(home, "fake-agy.exe")
        open(fake_agy, "w").close()
        with open(os.path.join(home, "." + NAME, "tools.json"), "w", encoding="utf-8") as f:
            json.dump({"uv": "kept", "agy": fake_agy}, f)  # stored path wins over PATH (the runner may have a real agy)
        ok(run(home, "antigravity") == {"agy": fake_agy}, "antigravity: detect via tools.json")
        ok(run(home, "antigravity", "yes") == {"antigravity": True, "agy": fake_agy}, "antigravity yes: record")
        tj = read_json(os.path.join(home, "." + NAME, "tools.json"))
        ok(tj == {"uv": "kept", "agy": fake_agy}, f"antigravity yes: tools.json {tj}")
        run(home, "apply", "--choice", "skip")
        ok(read_json(os.path.join(home, "." + NAME, "setup.json")).get("antigravity") is True, "apply dropped the antigravity answer")
        ok(run(home, "antigravity", "no") == {"antigravity": False, "agy": None}, "antigravity no: record")
        run(home, "antigravity", "maybe", rc=2)
        # report: fake checks print personal data; the report holds none of it
        fake = os.path.join(home, "fake.py")
        with open(fake, "w", encoding="utf-8") as f:
            # synthetic values lint_public allows, or built at run time: it scans this file
            f.write("import os\nh=os.path.expanduser('~')\nprint('PASS fake', h + '/mark', h.replace(chr(92),'/'), 'mail a.b@example.org acct 7bc0261905eb uuid 0e69b4ff-1111-4222-8333-444455556666', 'token sk-'+'ant-abcdefghijkl')\n")  # the verdict line is what the report keeps
        env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        env.update(HOME=home, USERPROFILE=home)
        r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "report", "--fake-check", fake], env=env, capture_output=True, text=True, encoding="utf-8")
        rep = r.stdout
        ok(r.returncode == 0 and "PASS fake" in rep and "## Probes" in rep, f"report rc {r.returncode}: {r.stderr[-300:]}")
        ok("~/mark" in rep, "report: home not replaced by ~ (the generic patterns alone leave ~/<temp dirs>)")
        ok(all(m in rep for m in ("<email>", "<hex>", "<uuid>", "<token>")), "report: a synthetic value did not reach the report, the checks below prove nothing")
        for bad in (home, home.replace("\\", "/"), "a.b@example", "7bc0261905eb", "0e69b4ff-1111", "sk-" + "ant-"):
            ok(bad.lower() not in rep.lower(), f"report holds {bad!r}")
        for n in (os.path.basename(home), platform.node()):  # names: the redactor's whole-token rule, so host `Mac` vs `macOS` is no leak
            ok(not name_re(n).search(rep), f"report holds name {n!r}")
        crash = os.path.join(home, "crash.py")
        with open(crash, "w", encoding="utf-8") as f:
            f.write("print('PASS part one')\n1/0\n")
        r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "report", "--fake-check", crash], env=env, capture_output=True, text=True, encoding="utf-8")
        ok("| fake | 1 |" in r.stdout and "ZeroDivisionError" in r.stdout and "PASS part one" not in r.stdout, f"report: crash after a PASS line shown as {r.stdout!r}")
        real_node = platform.node
        platform.node = lambda: "Mac"  # short host name that is also a prefix of ordinary report text
        try:
            red_mac = redactor()("macOS 15 on Mac (mac); host=MAC.")
        finally:
            platform.node = real_node
        ok(red_mac == "macOS 15 on <name> (<name>); host=<name>.", f"host Mac: whole tokens only -> {red_mac!r}")
        ok(not name_re("Mac").search("macOS 15 / Darwin"), "host Mac: 'macOS' read as a leak")
        red = redactor()
        for s in ("C:\\" + "Users\\someone\\x", "/" + "home/someone/x", "/" + "Users/someone/x", "x@" + "y.io"):
            ok("someone" not in red(s) and "y.io" not in red(s), f"redact {s!r} -> {red(s)!r}")
        # account `user` is an English word: masked as a path segment or an identity field, kept in prose
        def as_account(name):
            keys = ("HOME", "USERPROFILE", "USERNAME", "USER")
            saved = {k: os.environ.get(k) for k in keys}
            try:
                acct_home = os.path.join(tempfile.gettempdir(), name)  # its basename is the account name
                os.environ.update(HOME=acct_home, USERPROFILE=acct_home, USERNAME=name, USER=name)
                return redactor()
            finally:
                for k, v in saved.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
        red_user = as_account("user")
        prose = "the user skill, `user` label, user-level, a user said"
        ok(red_user(prose) == prose, f"account user: prose changed -> {red_user(prose)!r}")
        segs = red_user("/c/Users/user/notes.md and x\\user\\y")
        ok(segs == "/c/Users/<name>/notes.md and x\\<name>\\y", f"account user: path segment -> {segs!r}")
        ident = red_user('USERNAME=user "user": "user" account: user')
        ok(ident == 'USERNAME=<name> "user": "<name>" account: <name>', f"account user: identity field -> {ident!r}")
        # file-report without gh (empty PATH): prefilled URL, redacted again, nothing sent
        rf = os.path.join(home, "r.md")
        with open(rf, "w", encoding="utf-8") as f:
            f.write(f"report {home} x@" + "y.io\n")
        r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "file-report", rf, "--repo", "someone/agent-pm-kit"],
                           env={**env, "PATH": ""}, capture_output=True, text=True, encoding="utf-8")
        try:
            fr = json.loads(r.stdout)
        except ValueError:
            fr = {}
        ok(fr.get("filed") is None and fr.get("url", "").startswith("https://github.com/someone/agent-pm-kit/issues/new?labels=install-report"), f"file-report {r.stdout!r} {r.stderr[-200:]}")
        ok(os.path.basename(home).lower() not in fr.get("url", "").lower() and "y.io" not in fr.get("url", ""), "file-report URL holds personal data")
    # other tools: one report run per fixture home; the home basename (the account name) is masked only as a path segment or identity value
    with tempfile.TemporaryDirectory() as d:
        check = os.path.join(d, "pass.py")
        with open(check, "w", encoding="utf-8") as f:
            f.write("print('PASS other tools fake')\n")
        cases = [
            # label, settings.json, skill dirs, ~/.claude-mem exists, must list, must not list
            ("case-two", {"enabledPlugins": {"plain-one@market": True, "plain-two@market": True, "off@market": False, f"{NAME}@market": True}}, ["my-skill"], False,
             ["`plain-one@market`", "`plain-two@market`", "`my-skill`"], ["off@market", f"{NAME}@market", "file-read gate", "one design corpus", "none detected"]),
            ("case-collision", {"enabledPlugins": {"claude-mem@thedotmack": True, "knowledge-graph@kg-market": True}}, [], False,
             ["file-read gate", "one design corpus", "`claude-mem@thedotmack`", "`knowledge-graph@kg-market`"], ["none detected"]),
            ("case-cm-dir", {}, [], True, ["file-read gate"], ["one design corpus", "none detected"]),
            ("case-none", {}, [], False, ["- none detected"], ["file-read gate", "one design corpus", "enabled plugin", "skill dir"]),
        ]
        for label, settings, skills, cm_dir, must, must_not in cases:
            home = os.path.join(d, label)
            cfg = os.path.join(home, ".claude")
            os.makedirs(cfg)
            if settings:
                with open(os.path.join(cfg, "settings.json"), "w", encoding="utf-8") as f:
                    json.dump(settings, f)
            for s in skills:
                os.makedirs(os.path.join(cfg, "skills", s))
            if cm_dir:
                os.makedirs(os.path.join(home, ".claude-mem"))
            env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
            env.update(HOME=home, USERPROFILE=home)
            r = subprocess.run([sys.executable, "-I", os.path.abspath(__file__), "report", "--fake-check", check], env=env, capture_output=True, text=True, encoding="utf-8")
            rep = r.stdout
            sec = rep[rep.find("## Other tools"):rep.find("## Selftests")]
            ok(r.returncode == 0 and "## Other tools" in rep and "## Selftests" in rep, f"other tools {label}: rc {r.returncode}: {r.stderr[-200:]}")
            for m in must:
                ok(m in sec, f"other tools {label}: {m!r} not listed in {sec!r}")
            for m in must_not:
                ok(m not in sec, f"other tools {label}: {m!r} listed in {sec!r}")
            ok(home.lower() not in rep.lower(), f"other tools {label}: home path in the report")
    hardlink_write_selftest(ok)
    links_selftest(ok, run)
    rules_link_selftest(ok, run)
    platforms_selftest(ok, run)
    personal_selftest(ok, run)
    modules_selftest(ok, run)
    group_selftest(ok, run)
    rule_tree_selftest(ok)
    memory_selftest(ok, run)
    keep_selftest(ok, run)
    sync_selftest(ok, run)
    real_after = {t: hashlib.sha256(read_bytes(os.path.join(real, t)) or b"").hexdigest() for t in TARGETS}
    ok(real_after == real_before, "the real config dir changed")
    ok((sorted(os.listdir(real_state)) if os.path.isdir(real_state) else None) == real_state_before, "the real state root changed")
    ok(real_other() == real_other_before, "a real Codex home or ~/.gemini changed")
    print(f"{'FAIL' if fails else 'PASS'} selftest: {len(fails)} failures, rules, rules-link, rule modules, rules sync, rule tree guards, config-links, Antigravity and Codex fixture homes, personal store")
    return 1 if fails else 0


def platform_main(a, split):
    """backup | compare | apply | remove | settings | drop-old for Antigravity or Codex."""
    plat = a.platform
    if a.mode == "backup":
        print(backup_files(platform_targets(plat)))
    elif a.mode == "compare":
        refuse_unmigrated()
        emit(platform_compare(plat))
    elif a.mode == "apply":
        if not a.choice:
            raise SystemExit("apply needs --choice")
        try:
            if a.modules is not None:
                raise SystemExit("apply --platform takes no --modules: the set is one per person, chosen by `apply` (Claude) and recorded in setup.json")
            if a.store_root is not None and plat != "codex":
                raise SystemExit("--store-root: Codex only (Claude and Antigravity read the store without a sandbox grant)")
            out = platform_apply(plat, a.choice, None if a.store_root is None else a.store_root == "yes", None if a.keep is None else split(a.keep))
        except OSError as e:
            sys.exit(f"{NAME}: apply failed, every file put back as it was: {e}")
        emit(out)
        return 1 if out.get("conflicts") or (out.get("store_root") or {}).get("conflicts") else 0
    elif a.mode == "remove":
        emit(platform_remove(plat))
    elif a.mode == "settings":
        if plat != "codex":
            raise SystemExit("settings --platform: only codex has a counterpart (the deny rules file); Antigravity has none")
        out = codex_deny()
        emit(out)
        return 1 if out.get("conflicts") else 0
    elif a.mode == "drop-old":
        emit({p: t for p in user_files(plat) if os.path.isfile(p) for t in [drop_older(p, split(a.sections))] if t})
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("mode", nargs="?", choices=["check", "backup", "restore", "compare", "apply", "remove", "settings", "drop-old", "links", "report", "file-report", "t3", "antigravity", "memory", "sync"])
    ap.add_argument("path", nargs="?", help="restore: backup dir; file-report: report file; links: plan or apply; t3: yes or no; antigravity: yes, no or nothing (detect); memory: status, off, list, delete or remove")
    ap.add_argument("--config-dir", help="Claude config dir (default: CLAUDE_CONFIG_DIR, else ~/.claude)")
    ap.add_argument("--choice", choices=["import", "skip"], help="apply: import = link core rules + the chosen modules to Claude; skip = remove our Claude rules link, with the module set still recorded")
    ap.add_argument("--modules", help="apply: comma-separated module names from rules/modules.json (\"\" = none; omitted = the recorded set)")
    ap.add_argument("--keep", help="apply (any --platform): comma-separated installed rule names whose file in <state>/rules is left as it is (\"\" = none, shipped text back; omitted = the recorded set)")
    ap.add_argument("--fake-modules", help=argparse.SUPPRESS)  # selftest: a dir holding modules.json + modules/ replaces rules/ as the module source
    ap.add_argument("--keys", default="", help="settings: comma-separated top-level snippet keys (default: all)")
    ap.add_argument("--take", default="", help="settings: comma-separated dotted paths whose snippet value replaces a different current value")
    ap.add_argument("--out", help="report: also write it to this file")
    ap.add_argument("--probe-poll", action="store_true", help="report: run probe P2 (one real get_usage poll of this account; needs a login)")
    ap.add_argument("--fake-check", help=argparse.SUPPRESS)  # selftest: replaces the shipped checks with this script
    ap.add_argument("--repo", help="file-report: OWNER/NAME (default: repository in plugin.json)")
    ap.add_argument("--primary", help="links: the config dir the others link to (plan without it lists the dirs)")
    ap.add_argument("--share", default="", help="links: comma-separated items; default CLAUDE.md,settings.json,plugins,skills,agents,commands (add projects to share history)")
    ap.add_argument("--fake-volume", action="append", default=[], help=argparse.SUPPRESS)  # selftest: dir reported on another volume
    ap.add_argument("--store-root", choices=["yes", "no"], help="apply --platform codex: the user's answer to letting Codex write the personal store (yes adds it to [sandbox_workspace_write] writable_roots, no removes what setup added); omitted = unchanged")
    ap.add_argument("--platform", choices=PLATFORMS, default="claude", help="backup, compare, apply, remove, settings, drop-old: claude (default; the config dir), antigravity (~/.gemini), codex (every Codex home); memory off: claude = <ROOT>/.claude/settings.json")
    ap.add_argument("--sections", default="", help="drop-old: comma-separated section titles compare listed as match differs, dropped too on the user's yes")
    ap.add_argument("--fail-write", action="append", default=[], help=argparse.SUPPRESS)  # selftest: a write to this path raises (restore path)
    ap.add_argument("--project", help="memory: the project's main checkout root (default: cwd)")
    ap.add_argument("--files", default="", help="memory delete: comma-separated files from `memory list`")
    ap.add_argument("--selftest", action="store_true", help="fixture homes in temp dirs; never touches the real config dir")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    cfg = config_dir(a.config_dir)
    split = lambda s: [x.strip() for x in s.split(",") if x.strip()]
    FAIL_WRITE.update(canon(x) for x in a.fail_write)
    if a.fake_modules:
        MOD_ROOT[0] = a.fake_modules
    if a.modules is not None and a.mode != "apply":
        ap.error("--modules goes with apply")
    if a.keep is not None and a.mode != "apply":
        ap.error("--keep goes with apply")
    if a.platform != "claude" and a.mode in ("backup", "compare", "apply", "remove", "settings", "drop-old"):
        return platform_main(a, split)
    if a.mode == "memory":
        root = os.path.abspath(a.project or os.getcwd())
        if a.path == "status":
            emit(memory_status(root))
        elif a.path == "list":
            emit({"claude": [f for e in claude_memory(root) for f in e["files"]],
                  "codex": "memories are global per Codex home; entries not identifiable per project",
                  "antigravity": "Knowledge Items: one global pool; entries not identifiable per project"})
        elif a.path == "off":
            out = memory_off(a.platform, root)
            emit(out)
            return 1 if out.get("conflicts") else 0
        elif a.path == "delete":
            emit(memory_delete(root, split(a.files)))
        elif a.path == "remove":
            emit(memory_remove())
        else:
            ap.error("memory needs status, off, list, delete or remove")
        return 0
    if a.mode == "drop-old":
        ap.error("drop-old needs --platform antigravity or codex (Claude's retired block: migration " + MIGRATION + ")")
    if a.mode == "links":
        if a.path not in ("plan", "apply"):
            ap.error("links needs plan or apply")
        share = split(a.share) or list(LINK_DEFAULT)
        bad = [n for n in share if n in LINK_NEVER or n not in LINK_DEFAULT + LINK_OPTIONAL]
        if bad:
            ap.error(f"--share: not shareable: {', '.join(bad)}; allowed: {', '.join(LINK_DEFAULT + LINK_OPTIONAL)} (login state is never linked)")
        FAKE_VOLUME.update(canon(x) for x in a.fake_volume)
        dirs = config_dirs(os.path.expanduser("~"))  # lib/account.mjs candidates, the one discovery (sampler, accounts.py list)
        if len(dirs) < 2:
            emit({"needed": False, "dirs": dirs})
            return 0
        if not a.primary:
            if a.path == "apply":
                ap.error("links apply needs --primary DIR (see links plan)")
            emit({"needed": True, "dirs": dirs, "primary": None})
            return 0
        primary = find_dir(dirs, a.primary)
        if a.path == "plan":
            emit({"needed": True, "dirs": dirs, "primary": primary, "share": share, "mirrors": link_plan(primary, dirs, share)})
            return 0
        out = links_apply(primary, dirs, share)
        emit(out)
        return out["relink"]["rc"]
    if a.mode == "check":
        r = check()
        emit(r)
        return 0 if all(r.values()) else 1
    if a.mode == "backup":
        print(backup(cfg))
    elif a.mode == "restore":
        if not a.path:
            ap.error("restore needs the backup dir")
        emit(restore(a.path))
    elif a.mode == "compare":
        emit(compare(cfg))
    elif a.mode == "apply":
        if not a.choice:
            ap.error("apply needs --choice")
        try:
            out = apply(cfg, a.choice, None if a.modules is None else split(a.modules), None if a.keep is None else split(a.keep))
        except OSError as e:
            sys.exit(f"{NAME}: apply failed, every rules link put back as it was: {e}")
        emit(out)
        return 1 if out.get("conflicts") else 0
    elif a.mode == "sync":
        emit(sync_rules())
    elif a.mode == "t3":
        if a.path not in ("yes", "no"):
            ap.error("t3 needs yes or no")
        write_record({**setup_record(), "t3": a.path == "yes"})
        emit({"t3": a.path == "yes"})
    elif a.mode == "antigravity":
        agy = agy_path()
        if a.path is None:
            emit({"agy": agy})
        elif a.path not in ("yes", "no"):
            ap.error("antigravity takes yes, no or nothing")
        elif a.path == "yes" and agy is None:
            sys.exit("antigravity: agy not found on PATH or in the installer's directory; install the Antigravity CLI, then rerun")
        else:
            if a.path == "yes":
                tj = os.path.join(state_root(), "tools.json")
                with locked(tj):  # read-modify-write: schedule.py install stores the other tools in the same file
                    write_if_changed(tj, (json.dumps({**read_json(tj), "agy": os.path.abspath(agy)}, indent=1) + "\n").encode("utf-8"))
            write_record({**setup_record(), "antigravity": a.path == "yes"})
            emit({"antigravity": a.path == "yes", "agy": agy if a.path == "yes" else None})
    elif a.mode == "remove":
        emit({"rules_link": unlink_rules(cfg), "personal_link": unlink_rules(cfg, "personal"), "settings": revert_settings(cfg)})
    elif a.mode == "settings":
        emit(settings(cfg, split(a.keys), split(a.take)))
    elif a.mode == "report":
        checks = [("fake", [sys.executable, "-I", a.fake_check])] if a.fake_check else default_checks()
        text = build_report(cfg, checks, a.probe_poll)
        if a.out:
            with open(a.out, "w", encoding="utf-8") as f:
                f.write(text)
        sys.stdout.write(text)
    elif a.mode == "file-report":
        repo = a.repo or repo_from_manifest()
        if not a.path or not repo:
            ap.error("file-report needs the report file and --repo OWNER/NAME (plugin.json has no GitHub repository)")
        emit(file_report(a.path, repo))
    else:
        ap.error("mode required")
    return 0


if __name__ == "__main__":
    sys.exit(main())
