#!/usr/bin/env python
"""Deterministic steps of the setup skill: backup, rules, settings, config links, memory.

The skill (skills/setup/SKILL.md) asks the user; this tool only does what a choice settles. Config dir = --config-dir, else CLAUDE_CONFIG_DIR, else ~/.claude.
`backup`: copies <config>/CLAUDE.md + settings.json into <state>/backup/<time>/ with manifest.json (which existed); prints the dir. `restore DIR`: puts them back byte-identical, removes those that did not exist.
`compare`: JSON row per rule section (core rules/<audience>/*.md and every module of rules/modules.json, split at headings; module rows carry "module": true): new | same (every line already in the user's CLAUDE.md) | differs (same heading or some lines present; both texts given) | imported (shared/: loaded through <config>/rules/agent-pm-kit; pm/, worker/: through the role-rules hook while that link is ours). Rule names are installed names "<audience>/<stem>".
`apply --choice import|skip [--modules a,b] [--keep a,b]`: installs the rule set into <state>/rules/{shared,pm,worker}/ = core rules/<audience>/*.md + the chosen modules (rules/modules/<name>.md into the dir of its binds: all -> shared, pm -> pm, workers -> worker);
  import links <config>/rules/agent-pm-kit -> <state>/rules/shared (junction on Windows, symlink elsewhere): only shared/ is global, hooks/role-rules.mjs gives pm/ or worker/ by role; skip links nothing.
  --modules: one set per person, shared by every platform (setup.json "modules"); omitted -> the recorded set (none recorded yet -> non-group modules + each group's default member: the fresh-install default); "" -> none.
  Removes only a file setup installed earlier and the set no longer holds (setup.json "installed"); any other .md there is the user's: never removed, listed by compare as a row {rule, status "foreign", path}
    (every platform loads it: Claude through the link, Codex and Antigravity through their files, see shared_delivered).
  --keep: installed rule names (".md" optional) whose file in <state>/rules is the user's: no apply, --platform included, overwrites it (a missing one is still installed).
    A kit name whose file is the user's (not installed before, other bytes) and not kept -> refused before any write (rename it or keep it). `sync` never refuses: a module new to the record whose file is the user's is left as it is and out of "installed"; compare lists each such name as a row {rule, status "shadowed", path}.
    Recorded as setup.json "keep"; omitted -> the recorded set; "" -> none (shipped text back). A name outside the installed set -> refused, nothing changed; a recorded one that left the set is removed with its file.
    compare marks each row of a kept file "kept": true.
  Module questions come from rules/modules.json {name: {question, example, binds, settings_keys, group?, default?, label?}}; a group (members share group, one question, one label each, one default) is one question with one answer. A module is on = rules imported and the set counts it; no set recorded yet -> on, a group member only as its default (module_on = lib/modules.ts moduleOn).
  The link goes into every dir of this config dir's config-links group (primary + mirrors share CLAUDE.md, not rules/). CLAUDE.md is never written. A rules/agent-pm-kit that is a real dir or a link elsewhere = conflict: JSON {conflicts}, rc 1, nothing changed.
  An old 0.1.x layout on this host -> apply, sync and remove refuse (every platform), nothing written, and print the command that converts it (tools/migrate.mjs check); compare only reads and is not checked.
  Records <state>/setup.json {version, rules_sha, choice, rules, modules, offered, installed, keep (when any)}; rules_sha covers core + chosen modules + the manifest; offered = the manifest's module names the user answered; skip records rules "declined" (reviewed, not imported: the nudge returns only when the shipped rules change). A second run with the same choice changes no byte.
  <state>/rules holds copies, not links: an unprivileged Windows file symlink fails (WinError 1314 / EPERM without Developer Mode) and a hard link breaks when the plugin or an editor replaces the file; `sync` keeps the copies current.
`sync`: run detached by the bootstrap hook when an installed copy differs from this plugin root's file or a Codex override's inputs changed. Rewrites each installed, not kept file of <state>/rules from the plugin, regenerates each Codex override setup wrote (personal.py codex_sync), writes or removes the Antigravity import files when imported (agy_sync);
  when the set is unchanged (set_unchanged: same core names, chosen modules and offered modules) also records the shipped rules_sha on the Claude record and each platform record whose choice is import (no setup nudge).
  A new core file, a dropped or new module: texts of the installed set still synced, rules_sha kept -> the setup nudge asks. No "installed" recorded -> nothing done. JSON {written, codex, recorded}.
  import also creates the personal store <state>/personal/ when absent (personal.py init_store: entries/, header-only index/INDEX.md, git repo; an existing store is never written)
  and links <config>/rules/agent-pm-kit-personal -> <state>/personal/index/ per group dir (output "personal": {store_created, linked}; a real dir or foreign link there = conflict as above).
`remove`: deletes our rules/agent-pm-kit and rules/agent-pm-kit-personal links in each dir of the group (never the store) (a real dir or foreign link is listed as kept) and reverts the recorded settings changes.
`--platform antigravity|codex` (default claude) on backup, compare, apply, remove, settings, drop-old: the same rules for the other platforms; one with no home (~/.gemini; CODEX_HOME, ~/.codex, ~/.codex-*) -> {"present": false}, nothing written.
  Antigravity: apply writes ~/.gemini/config/rules/agent-pm-kit-<stem>.md per shared_delivered rule (kit rules of shared/ + the user's own shared/ files; `trigger: always_on` + `@[<rule>](<absolute path of <state>/rules/shared/<rule>.md>)`, inlined at load); output agy_bytes = the inlined bytes (reported, never refused);
  plus agent-pm-kit-personal.md importing <state>/personal/index/INDEX.md the same way; a state path holding ")" or a line break is refused (agy's include pattern ends the path at the first ")"; spaces and "(" pass).
  Codex: apply generates <home>/AGENTS.override.md whole = AGENTS.md + the shared_delivered rule texts + <state>/personal/index/INDEX.md when present (Codex reads it instead of AGENTS.md); AGENTS.md is never written; setup.json keeps per home inputs_sha over what it was generated from (compare: inputs_changed); a changed input -> the bootstrap hook starts sync.
  Import on either platform creates the personal store as Claude's does. --writable-root NAME=yes|no (codex, repeatable; NAME = personal): adds / removes that kit dir in each home's config.toml [sandbox_workspace_write] writable_roots
  (setup.json platforms."codex-store-root"; a multi-line or non-list value = conflict, rc 1); remove --platform codex removes setup's entries.
  settings --platform codex: <home>/rules/agent-pm-kit.rules = prefix_rule(decision="forbidden") per snippets permissions.deny entry, checked with `codex execpolicy check` when codex is on PATH.
  compare lists `older_pm_kit` sections of the user's files (match same | differs); apply refuses while a `same` one is loaded; drop-old removes them (+ --sections named differs ones) on the user's yes.
  A file at setup's path that setup did not write = conflict, rc 1, nothing changed; a failed write puts every file of that apply back. backup --platform saves every file setup may write; `restore DIR` undoes.
`hooks --platform codex|antigravity [--remove]`:
  codex: per Codex home, appends one group per dispatcher event (SessionStart UserPromptSubmit PreToolUse PostToolUse PreCompact Stop) at the end of that event's list in <home>/hooks.json,
    command `node "<state>/launch.mjs" hook <Event> --platform codex`, timeout HOOK_TIMEOUT; foreign groups and their positions unchanged; idempotent; records them in setup.json platforms."codex-hooks";
    --remove deletes only recorded groups. Backup first. Never writes config.toml [hooks.state]: the user trusts the 6 hooks once (output "next": Codex CLI /hooks or the app's Settings > Hooks).
  antigravity: per Antigravity home (~/.gemini when present, plus every T3 Code instance), writes the named `agent-pm-kit` key (SessionStart PreInvocation PreToolUse PostToolUse Stop,
    command `node "<state>/launch.mjs" hook <Event> --platform antigravity`, timeout HOOK_TIMEOUT, matcher "" on tool events) into <home>/config/hooks.json; foreign keys untouched; idempotent;
    records them in setup.json platforms."antigravity-hooks"; --remove deletes only the recorded `agent-pm-kit` key. Backup first.
`own-rules scan`: read-only JSON, one row per section of the person's global instruction files on every target (Claude config dirs, Codex homes, Antigravity; kit files and the generated override excluded):
  {key "<platform>:<path>#<title>", platform, paths (hard-linked names), title, sha, text, recorded, state new | changed | answered (setup.json "own_rules"), twins (same text), rivals (same title, other text), signals}.
`language [TAG]`: writes <state>/options.json reply_language, the one source every platform's hooks and tools read (other keys kept); no TAG shows it; TAG a BCP-47 tag (en, zh-TW), "" = none.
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
`memory status|list|off|delete|remove [--project ROOT] [--platform P]`: project facts live only in docs/.agent; ROOT = the main checkout (default cwd).
  status: per Claude config dir {on (no layer of settings.json, <ROOT>/.claude/settings{,.local}.json sets autoMemoryEnabled false), files of <config>/projects/<key>/memory};
  Codex {homes: [{home, keys, on}]} (the global config.toml keys); Antigravity's workspace rule. list: the project's Claude memory files (the PM sorts each into docs/.agent or a cross-project home; the tool never moves).
  off --platform claude|codex|antigravity (backup first, idempotent; ask the user per platform):
  claude -> autoMemoryEnabled false in settings.json of the config dir and of every other dir of its config-links group (every project, checkout and worktree; no project file); a hard link is written in place; other members, order and formatting kept; created when absent; another value there -> conflicts, kept, rc 1;
  codex -> [features] memories, [memories] use_memories + generate_memories = false in each Codex home's global config.toml (not the project layer: it loads only under a path-exact trust key and is a tracked file); other lines kept;
  antigravity -> <ROOT>/.agents/rules/agent-pm-kit-memory.md telling the agent not to store project facts in Knowledge Items or the native memory (memory_write, MEMORY.md); no switch exists.
  delete --files a,b: deletes those store files after backup, on the user's yes; a file outside the project's stores -> refused. remove: reverts every off where the file still holds what setup wrote.

Reads: rules/{shared,pm,worker}/*.md, rules/modules.json, rules/modules/*.md, settings/snippets.json, <config>/rules/agent-pm-kit, ~/.gemini, every Codex home, .claude-plugin/plugin.json, <config>/{CLAUDE.md,settings.json}, every account's config dir, <state>/{setup.json,config-links.json,tools.json}, PATH
Writes: backup, restore, settings change the files named above; sync: <state>/rules/{shared,pm,worker}, <state>/setup.json, <codex home>/AGENTS.override.md; apply/remove: <state>/rules, <state>/setup.json, <config>/rules/agent-pm-kit{,-personal} per group dir, <state>/personal/ when absent; --platform: ~/.gemini/config/{rules/agent-pm-kit-*.md,hooks.json (hooks)}, <t3 instance>/config/hooks.json (hooks), <codex home>/{AGENTS.override.md,rules/agent-pm-kit.rules,config.toml (--writable-root),hooks.json (hooks)}, drop-old: the user's AGENTS.md / GEMINI.md; links apply writes a backup, <state>/config-links.json and the links in each mirror dir
Default: mutating
"""
import argparse, glob, hashlib, json, os, re, shutil, stat, subprocess, sys
from datetime import datetime

PLUGIN_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts"))
from _paths import BCP47, NAME, agy_path, codex_homes, config_dirs, locked, old_layout, personal_index, replace, dir_key, state_notes_dir, state_root  # the one Python home of the name and the state root (lib/paths.ts is the other)
TOOL_NAMES = os.path.join(PLUGIN_ROOT, "lib", "platform", "tools.json")  # {platform: {kind: [tool name]}}, the one table: the adapters import it too
RULES_DIR = os.path.join(PLUGIN_ROOT, "rules")  # core rule files in shared/ pm/ worker/; modules.json + modules/ beside them (MOD_ROOT)
AUDIENCES = ("shared", "pm", "worker")  # one dir per audience, the same in <state>/rules; only shared/ reaches a platform's global rules, pm/ + worker/ come from the role-rules hook
BINDS_DIR = {"all": "shared", "pm": "pm", "workers": "worker"}  # a module's binds -> its audience dir
MOD_ROOT = [RULES_DIR]  # one-item list: the tests' --fake-modules points it at a fixture manifest
MOD_FIELDS = {"question": str, "example": str, "binds": str, "settings_keys": list}
MOD_OPTIONAL = {"group": str, "default": bool, "label": str}  # group: members share one question, one answer; default: the member on with no choice recorded
MOD_BINDS = ("pm", "workers", "all")
SNIPPETS = os.path.join(PLUGIN_ROOT, "settings", "snippets.json")
PERSONAL_LINK = ("rules", f"{NAME}-personal")  # -> <store>/index: that dir holds only INDEX.md, so the recursive rules/ scan never loads an entry body
PERSONAL_HEAD = "<!-- generated by personal.py sync from ../entries/*.md; never edit by hand -->\n# Personal memory index\nA line that bears on the task -> read `entries/<slug>.md` beside this index first; each entry is what was true when written, so check it against its source. Repeated errors or confusing behaviour mid-task -> scan this index again.\n"  # an empty store's INDEX.md; personal.py writes the same head
RULES_LINK = ("rules", NAME)  # <config>/rules/agent-pm-kit -> <state>/rules/shared: Claude Code loads every <config>/rules/**/*.md unconditionally, through a junction too (probe on 2.1.334); rule files carry no paths: frontmatter (buggy at user level)
TARGETS = ("CLAUDE.md", "settings.json")
NT = os.name == "nt"
# config links (section below): one setup shared by several Claude config dirs
LINK_FILES = ("CLAUDE.md", "settings.json")  # hard links: one file id, every dir sees each edit
LINK_DIRS = ("plugins", "skills", "agents", "commands")  # junction on Windows, symlink elsewhere
LINK_OPTIONAL = ("projects",)  # session history and --resume across accounts: only when listed in --share
LINK_NEVER = (".credentials.json", ".claude.json")  # per-account login state: never linked
LINK_DEFAULT = LINK_FILES + LINK_DIRS
REPARSE = 0x400  # FILE_ATTRIBUTE_REPARSE_POINT: a junction on Windows
FAKE_VOLUME = set()  # tests only (--fake-volume): dirs reported as on another volume than the primary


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
    """-> <state>/rules/<audience>/<stem>.md of an installed name."""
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
    A chosen module's text, the module list and the core change it; an unchosen module's text does not. lib/rules.ts rulesSha computes the same (tests/test_parity.py)."""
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
        # originals back first, created files gone last: a kill in between never leaves a moved text in neither place
        return restore_files((rec["path"], lambda rec=rec: restore_one(rec)) for rec in sorted(m["files"], key=lambda r: not r["existed"]))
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


# ---- markdown sections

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


def refuse_old():
    """Before a write: SystemExit while this host holds an old 0.1.x layout."""
    text = old_layout("global")
    if text:
        raise SystemExit(text)


def all_sources():
    """-> [(installed name, path, is module)]: every core rule file, then every module the manifest lists (chosen or not)."""
    m = manifest()
    return [(n, f, False) for n, f in rule_files()] + [(module_name(n, m), module_file(n), True) for n in m]


def compare(cfg):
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
    prev, keep = installed_before(), set(setup_record().get("keep") or [])
    rows += [{"rule": n, "status": "shadowed", "path": installed_path(n)} for n in installed_names(recorded_modules()) if users_file(n, prev, keep)]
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
    """-> (status, target) of the kind's link: absent | ours (a link to link_dir(kind), resolving or not) | foreign (a link elsewhere) | real (not a link)."""
    p, target = rules_link(cfg, kind), link_dir(kind)
    if not os.path.lexists(p):
        return "absent", None
    t = link_target(p)
    if t is None:
        return "real", None
    return ("ours" if link_reaches(cfg, target, kind) else "foreign"), t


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
    the link goes into each dir."""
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


def link_rules(dirs, kind="rules"):
    """Links the kind's link in each dir to link_dir(kind). Caller checked link_conflicts. Verifies each dir (exactly the target's .md files load, each with the target's bytes);
    any failure puts every dir's link back as it was, removes a rules/ dir this run made, then raises. -> dirs changed."""
    target = link_dir(kind)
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
            if before[d] is not None:
                remove_link(p)
            changed.append(d)
            make_dir_link(target, p)
        for d in dirs:
            got = linked_rules(d, kind)
            if got != names or any(read_bytes(os.path.join(rules_link(d, kind), f"{n}.md")) != read_bytes(os.path.join(target, f"{n}.md")) for n in names):
                raise OSError(f"{rules_link(d, kind)}: verify failed: loads {got}, want {names}")
    except Exception:
        for d in changed:
            p = rules_link(d, kind)
            if is_link(p):
                remove_link(p)
            if before[d] is not None:
                make_dir_link(before[d], p)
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
    """-> rule names rec says setup put into <state>/rules ("installed")."""
    return set(rec["installed"]) if isinstance(rec.get("installed"), list) else set()


def installed_before():
    return recorded_names(setup_record())


def users_file(rule, prev, keep=()):
    """-> True when the file at this plugin rule name is the person's: not installed before (prev), not kept, other bytes than the shipped ones."""
    if rule in keep or rule in prev or not os.path.isfile(installed_path(rule)):
        return False
    return read_bytes(installed_path(rule)) != read_bytes(source_file(rule))


def copy_rules(modules, keep=()):
    """Writes core rules/<audience>/*.md + the chosen modules' rules/modules/<name>.md into <state>/rules/<audience>/ and records the names as setup.json "installed".
    Removes only what installed_before names and the set no longer holds (a module no longer chosen, a rule a newer version dropped): any other file is the user's.
    A name in keep whose file exists stays as it is: the user's text. A wanted name whose file is the user's (not installed before, not kept, other bytes) -> SystemExit before any write."""
    want = installed_names(modules)

    def change(rec):  # files + record under one lock: a session start's `sync` rewrites the same copies from the same list
        prev = recorded_names(rec)
        theirs = [r for r in want if users_file(r, prev, keep)]
        if theirs:
            raise SystemExit(f"{NAME}: {', '.join(theirs)} in {installed_dir()} is your own file under a plugin rule name: rename it, or keep it (apply --keep), then rerun")
        for rule in want:
            path = installed_path(rule)
            if rule not in keep or not os.path.isfile(path):
                write_if_changed(path, read_bytes(source_file(rule)))
        for rule in prev - set(want):
            path = installed_path(rule)
            if os.path.isfile(path):
                os.remove(path)
        return {**rec, "installed": want}
    update_record(change)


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
    update_record(lambda rec: {**{k: v for k, v in rec.items() if k != "keep"}, **({"keep": keep} if keep else {})})


def counted_in(name, m, rec):
    """-> whether the record counts module name, choice aside (lib/modules.ts counted decides the same, tests/test_parity.py). rec {} = no record.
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
    lib/modules.ts moduleOn decides the same for the hooks (tests/test_parity.py)."""
    m = manifest(mod_root)
    rec = setup_record() if rec is None else rec
    if not isinstance(rec, dict) or "modules" not in rec:
        return counted_in(name, m, {})
    return rec.get("choice") == "import" and counted_in(name, m, rec)


def apply(cfg, choice, modules=None, keep=None):
    """import | skip; modules / keep None = the recorded set. Both are recorded with either choice: skip on Claude still sets what the other platforms install."""
    refuse_old()
    mods = recorded_modules() if modules is None else pick_modules(modules)
    keep = pick_keep(keep, mods)
    dirs = link_group(cfg)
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
    kept_keys = ("installed", "settings", "t3", "antigravity", "platforms")  # the other steps' records outlive a rules choice
    update_record(lambda cur: {**rec, **{k: v for k, v in cur.items() if k in kept_keys}})
    return {"linked": [rules_link(d) for d in changed], **({"personal": personal} if personal else {}), **rec}


def set_unchanged(rec):
    """-> True when this plugin ships the rule set rec installed: offered == the manifest's module names (no new module question) and installed == core names + the chosen modules' installed names in manifest order.
    Then only texts changed, which sync applies without asking. lib/rules.ts setUnchanged decides the same (tests/test_parity.py)."""
    if not all(isinstance(rec.get(k), list) for k in ("installed", "modules", "offered")):
        return False
    m = list(manifest())
    return rec["offered"] == m and rec["installed"] == installed_names([n for n in m if n in rec["modules"]])


def sync_rules():
    """`sync`: the installed copies follow this plugin root (module docstring). Serialised on setup.json's lock: parallel session starts each start one."""
    nothing = {"written": [], "codex": [], "recorded": False}
    rec = setup_record()
    if not isinstance(rec.get("installed"), list):  # before the lock: it would create <state>
        return nothing
    refuse_old()
    with locked(os.path.join(state_root(), "setup.json")):
        rec = setup_record()
        if not isinstance(rec.get("installed"), list):
            return nothing
        keep = set(rec.get("keep") or [])
        if isinstance(rec.get("modules"), list):  # a group the record never offered: its default member joins the installed set now, not when the unanswered nudge is answered
            m = manifest()
            new = [module_name(n, m) for n in recorded_modules() if module_name(n, m) not in rec["installed"]]
            new = [n for n in new if not users_file(n, rec["installed"], keep)]  # the person's file stays and stays theirs: compare lists it as shadowed (no refusal at session start)
            if new:
                rec = {**rec, "installed": rec["installed"] + new}
                write_record(rec)
        written = [r for r in rec["installed"] if r not in keep and os.path.isfile(source_file(r))
                   and write_if_changed(installed_path(r), read_bytes(source_file(r)))]
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import personal
        codex = personal.codex_sync(shared_delivered(recorded_modules()))  # the override inlines <state>/rules: regenerated from the copies just written
        agy_sync(rec)  # import files follow the set too: an own file added since the last setup reaches Antigravity at this session start
        rec = setup_record()  # agy_sync saved platforms.antigravity.files: the write below must keep it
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
FAIL_WRITE = set()  # tests only (--fail-write): canon paths whose write raises, to exercise the restore


def gemini_dir():
    return os.path.join(os.path.expanduser("~"), ".gemini")


def agy_rules_dir():
    return os.path.join(gemini_dir(), "config", "rules")


def agy_file(rule):
    """rule = a shared/ stem or PERSONAL: only shared/ reaches Antigravity's global rules."""
    return os.path.join(agy_rules_dir(), f"{NAME}-{rule}.md")


def own_shared():
    """-> stems of the .md files in <state>/rules/shared/ that no kit name (core or any module, chosen or not) covers: the person's own rules."""
    m = manifest()
    kit = {n.split("/", 1)[1] for n in core_names() + [module_name(x, m) for x in m] if n.startswith("shared/")}
    d = os.path.join(installed_dir(), "shared")
    stems = [os.path.splitext(os.path.basename(f))[0] for f in glob.glob(os.path.join(d, "*.md"))] if os.path.isdir(d) else []
    return sorted(s for s in stems if s not in kit)


def shared_delivered(mods):
    """-> stems every platform's global rules carry: the chosen kit rules of shared/ plus own_shared(). A module not chosen never (its file, if any, is off)."""
    return sorted({n.split("/", 1)[1] for n in installed_names(mods) if n.startswith("shared/")} | set(own_shared()))


PERSONAL = "personal"  # agy file agent-pm-kit-personal.md imports the store's INDEX.md (no rule file of that name)


def agy_text(rule):
    """Import form: Antigravity inlines @[label](path) at load -> <state>/rules (or the store's INDEX.md for PERSONAL) stays the one copy, an update rewrites nothing here.
    Absolute path: the only form a live agy run was shown to load (`~/` rests on docs alone). Forward slashes: a backslash is a markdown escape inside the link."""
    src = personal_index() if rule == PERSONAL else installed_path(f"shared/{rule}")
    path = os.path.abspath(src).replace(os.sep, "/")
    return f"---\ntrigger: always_on\n---\n\n@[{rule}]({path})\n".encode()


def refuse_agy_path():
    """A state path agy cannot carry in @[label](path): ")" ends it early, a line break leaves the line. Spaces and "(" pass: agy's include pattern is @\\[([^\\]]*)\\]\\(([^)]+)\\) (a string in agy.exe, 2026-12)."""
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
        for t, body in sections(read_text(f)):  # a heading cut across audience files: one section, every part's lines, named after the file most of its lines are in
            by_title.setdefault(norm(t), []).append((rule, {norm(x) for x in body if norm(x)}))
    out = []
    for t, h, s, e in spans(lines):
        if h is None or norm(t) not in by_title:
            continue
        parts = by_title[norm(t)]
        mine = [norm(x) for x in lines[s:e] if norm(x)]
        rule = max(parts, key=lambda p: sum(x in p[1] for x in mine))[0]
        found = sum(1 for x in mine if any(x in ls for _, ls in parts))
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


# ---- own rules: the person's sections in every platform's global instruction files (read-only scan)

def all_config_dirs():
    """-> every Claude config dir: the discovered ones, then the config-links group's."""
    links = read_json(os.path.join(state_root(), "config-links.json"))
    unique = {}
    for d in config_dirs(os.path.expanduser("~")) + [p for p in [links.get("primary"), *(links.get("mirrors") or [])] if isinstance(p, str)]:
        unique.setdefault(canon(d), d)
    return list(unique.values())


def own_files():
    """-> [(platform, path)] of the files each platform loads globally that are the person's, present or not: per Claude config dir CLAUDE.md + rules/**/*.md,
    per Codex home AGENTS.md (never the generated override), Antigravity AGY_USER_FILES + config/rules/*.md. Kit files out: anything resolving into the state root (the two links), agent-pm-kit-*.md."""
    ours = canon(state_root()) + os.sep
    out = []
    for d in all_config_dirs():
        out.append(("claude", os.path.join(d, TARGETS[0])))
        out += [("claude", f) for f in sorted(glob.glob(os.path.join(glob.escape(d), "rules", "**", "*.md"), recursive=True)) if not canon(f).startswith(ours)]
    out += [("codex", codex_paths(h)[0]) for h in codex_homes()]
    out += [("antigravity", f) for f in user_files("antigravity")]
    out += [("antigravity", f) for f in sorted(glob.glob(os.path.join(glob.escape(agy_rules_dir()), "*.md"))) if not os.path.basename(f).startswith(f"{NAME}-")]
    return out


def own_targets():
    """-> [{platform, key, paths}] per existing own file: one row per file id and platform, paths = its hard-linked names; key = "<platform>:<canon first path>"."""
    groups = {}
    for plat, p in own_files():
        if not os.path.isfile(p):
            continue
        st = os.stat(p)
        names = groups.setdefault((plat, st.st_dev, st.st_ino), [])
        if canon(p) not in map(canon, names):  # two config dirs reaching one rules dir: one name
            names.append(p)
    return [{"platform": k[0], "key": f"{k[0]}:{canon(v[0])}", "paths": v} for k, v in groups.items()]


def section_sha(body):
    """-> sha256 of the non-empty norm()ed body lines joined by one space: a re-wrap or an indentation change is no change."""
    return sha(" ".join(x for x in map(norm, body) if x).encode("utf-8"))


def adapter_tools(plat):
    """-> plat's tool names in TOOL_NAMES. Plain words (Read, Bash, Agent) out: they read as prose. No name left -> SystemExit: an empty set would drop the signal silently."""
    kinds = read_json(TOOL_NAMES).get(plat) or {}
    names = {n for arr in kinds.values() for n in arr if re.search(r"_|[a-z][A-Z]", n)}
    if not names:
        raise SystemExit(f"{NAME}: no {plat} tool names in {TOOL_NAMES}: missing or damaged plugin file, reinstall the plugin")
    return names


def own_signals():
    """OWN_SIGNALS -> {platform: names that belong to it}: its adapter's tool names, its home dir and instruction files. A name two platforms share signals only in a third one's file."""
    paths = {"claude": (".claude", TARGETS[0]),
             "codex": (".codex", *(os.path.basename(p) for p in codex_paths("")[:2])),
             "antigravity": (os.path.basename(gemini_dir()), *(os.path.basename(f) for f in AGY_USER_FILES))}
    return {plat: adapter_tools(plat) | set(paths[plat]) for plat in PLATFORMS}


def model_families():
    """-> model family names of route.py's trusted models (config.defaults.json route.trust): "gpt-6-luna" -> "gpt"."""
    with open(os.path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "config.defaults.json"), encoding="utf-8") as f:
        return sorted({m.split("-")[0] for m in json.load(f)["route.trust"]["value"]})


def own_scan():
    """-> one row per non-empty section (preamble title "" included) of every own_targets file: {key, platform, paths, title, sha, text, recorded: answer | None,
    state: new | changed | answered (against setup.json own_rules), twins: keys of equal sha, rivals: keys of equal title and other sha, signals}. Signals are facts, never a verdict."""
    names = own_signals()
    model = re.compile(rf"(?<![\w./\\-])({'|'.join(map(re.escape, model_families()))})(?![\w/\\]|\.\w)", re.I)  # not inside a path or file name
    record = setup_record().get("own_rules") or {}
    rows = []
    for t in own_targets():
        path, plat = t["paths"][0], t["platform"]
        try:
            lines = read_text(path).split("\n")
        except UnicodeDecodeError:
            raise SystemExit(f"{NAME}: {path} is not UTF-8 text")
        kit = {x["start"]: x["rule"] for x in older_pm_kit(path)}
        seen = {}
        for title, head, start, end in spans(lines):
            body = lines[start:end]
            if not any(map(norm, body)):  # a heading over sub-sections only, an empty preamble
                continue
            name = norm(title)
            seen[name] = seen.get(name, 0) + 1
            key = f"{t['key']}#{name}" + (f"~{seen[name]}" if seen[name] > 1 else "")  # one title twice in a file
            text = "\n".join(lines[start if head is None else head:end]).strip("\n")
            signals = [{"kind": "platform", "platform": other, "name": n} for other in PLATFORMS if other != plat
                       for n in sorted(names[other] - names[plat]) if re.search(rf"(?<!\w){re.escape(n)}(?![\w-])", text)]
            signals += [{"kind": "model", "name": n} for n in sorted({m.lower() for m in model.findall(text)})]
            if head in kit:
                signals.append({"kind": "kit", "rule": kit[head]})
            row = record.get(key)
            digest = section_sha(body)
            rows.append({"key": key, "platform": plat, "paths": t["paths"], "title": title, "sha": digest, "text": text, "recorded": row.get("answer") if row else None,
                         "state": "new" if not row else "answered" if row.get("sha") == digest else "changed", "signals": signals})
    for r in rows:
        r["twins"] = [o["key"] for o in rows if o is not r and o["sha"] == r["sha"]]
        r["rivals"] = [o["key"] for o in rows if r["title"] and norm(o["title"]) == norm(r["title"]) and o["sha"] != r["sha"]]
    return rows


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
                raise OSError(f"{p}: --fail-write")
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

        files = [(p, lambda p=p: restore_one(p)) for p in sorted(prev, key=lambda p: prev[p] is None)]  # as restore: originals first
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
    update_platform(key, lambda _: value)


def update_platform(key, change):
    """setup.json "platforms".<key> = change(its value now, None when absent) under the record lock: a value derived from the recorded one is derived here."""
    update_record(lambda rec: with_platform(rec, key, change((rec.get("platforms") or {}).get(key))))


def with_platform(rec, key, value):
    """-> rec with "platforms".<key> = value (None drops it)."""
    p = {k: v for k, v in {**(rec.get("platforms") or {}), key: value}.items() if v is not None}
    return {k: v for k, v in {**rec, "platforms": p}.items() if k != "platforms" or p}


def sha(data):
    return None if data is None else hashlib.sha256(data).hexdigest()


def agy_status(path, rule, recorded):
    """-> absent | ours (bytes setup writes now, or a sha setup recorded) | conflict (the user's own file under our name)."""
    b = read_bytes(path)
    if b is None:
        return "absent"
    return "ours" if b == agy_text(rule) or sha(b) in recorded else "conflict"


def agy_paths():
    """-> {stem: path} for every shared/ rule shared_delivered, every module plus every agent-pm-kit-*.md already in the rules dir."""
    out = {n: None for n in shared_delivered(recorded_modules())}
    out.update({n: None for n in manifest()})  # a pm or workers module: its file from an older set is removed
    out[PERSONAL] = None
    for f in glob.glob(os.path.join(agy_rules_dir(), f"{NAME}-*.md")):
        out[os.path.basename(f)[len(NAME) + 1:-3]] = None
    return {r: agy_file(r) for r in sorted(out)}


def agy_plan():
    """-> ([(path, bytes | None = remove)], conflicts) for the import files: every shared_delivered stem and the personal file written, every other file of ours removed.
    A file of the user's under our name is a conflict, never replaced (listed only when a write was planned)."""
    rec = platforms_record().get("antigravity") or {}
    recorded = set((rec.get("files") or {}).values())
    dlv = set(shared_delivered(recorded_modules()))
    plan, conflicts = [], []
    for r, p in agy_paths().items():
        st = agy_status(p, r, recorded)
        want = agy_text(r) if r in dlv or r == PERSONAL else None
        if st == "conflict":
            if want is not None:
                conflicts.append({"path": p, "status": st, "detail": "not ours: never replaced; move it aside, then rerun"})
            continue
        plan.append((p, want))
    return plan, conflicts


def agy_sync(rec):
    """sync (caller holds setup.json's lock): with Antigravity imported, its import files follow the installed set (written when missing or older, removed when gone); a conflict is left for apply to name. -> written paths."""
    agy = (rec.get("platforms") or {}).get("antigravity") or {}
    if agy.get("choice") != "import" or not os.path.isdir(gemini_dir()):
        return []
    plan, _ = agy_plan()
    changed = write_set(plan)
    files = {os.path.basename(p): sha(d) for p, d in plan if d is not None}
    if files != agy.get("files"):
        write_record(with_platform(setup_record(), "antigravity", {**agy, "files": files}))
    return changed


def codex_paths(h):
    return os.path.join(h, "AGENTS.md"), os.path.join(h, "AGENTS.override.md"), os.path.join(h, *DENY_FILE)


def ours_head(path, head):
    """-> absent | ours (first line is our generated header) | conflict."""
    b = read_bytes(path)
    if b is None:
        return "absent"
    return "ours" if b.decode("utf-8-sig", "replace").split("\n", 1)[0].rstrip("\r") == head else "conflict"


def codex_inputs_sha(home):
    """-> sha256 over name NUL bytes NUL per existing input of home's override: AGENTS.md, <state>/rules/shared/*.md (sorted; a superset of the delivered set, so no module logic), the personal INDEX.md.
    setup.json platforms.codex.homes.<home>.inputs_sha = the value the override was last generated from. lib/rules.ts codexInputsSha computes the same (tests/test_parity.py)."""
    d = os.path.join(installed_dir(), "shared")
    names = sorted(n for n in os.listdir(d) if n.endswith(".md") and not n.startswith(".")) if os.path.isdir(d) else []
    h = hashlib.sha256()
    for name, f in [("AGENTS.md", codex_paths(home)[0]), *((f"shared/{n}", os.path.join(d, n)) for n in names), ("personal/INDEX.md", personal_index())]:
        data = read_bytes(f)
        if data is not None:
            h.update(name.encode() + b"\0" + data + b"\0")
    return h.hexdigest()


def codex_override(agents_md, delivered):
    """-> AGENTS.override.md bytes: header, the user's AGENTS.md as it is, the text of each delivered stem (shared_delivered), then the personal store's INDEX.md when present.
    delivered comes from the caller: personal.py imports a second copy of this module that never sees a fixture manifest.
    Codex has no import syntax -> the index is copied in; personal.py sync regenerates the override through this function after each index change."""
    own = read_text(agents_md).rstrip("\n")
    texts = [read_text(installed_path(f"shared/{r}")).rstrip("\n") for r in delivered]  # by name, as Claude's rules/ dir and agy's file names
    parts = [OVR_HEAD] + ([own] if own.strip() else []) + [t for t in texts if t.strip()]  # an absent or empty rule adds no part: "" joined by "\n\n" is a blank-line run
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
        own = set(own_shared())
        files = [{"rule": r, "path": p, "status": agy_status(p, r, recorded), **({"own": True} if r in own else {})} for r, p in agy_paths().items()]
        return {"present": True, "dir": gemini_dir(), "files": files, "older_pm_kit": olds(user_files(plat)),
                "recorded": {k: rec.get(k) for k in ("choice", "rules")} if rec else None}
    homes = codex_homes()
    if not homes:
        return {"present": False}
    out = []
    for h in homes:
        agents, ovr, deny = codex_paths(h)
        mine = (rec.get("homes") or {}).get(canon(h))
        out.append({"dir": h, "agents_md": agents if os.path.isfile(agents) else None, "override": ours_head(ovr, OVR_HEAD), "deny_rules": ours_head(deny, DENY_HEAD),
                    "inputs_changed": None if mine is None else mine.get("inputs_sha") != codex_inputs_sha(h), "older_pm_kit": olds([agents])})
    return {"present": True, "homes": out, "recorded": {k: rec.get(k) for k in ("choice", "rules")} if rec else None}


def platform_apply(plat, choice, roots=None, keep=None):
    """import: writes the pm-kit files of every target of plat from the installed set (core + the modules setup.json records), creates the personal store when absent; skip: records "declined", writes nothing.
    keep None = the recorded kept names; a list is recorded (either choice).
    roots (codex import only): {name: bool} for codex_writable_roots; None leaves them.
    Conflicts -> {conflicts}, nothing changed. Refuses while a file the platform loads holds older pm-kit text (refuse_older). Absent platform -> {present: false}."""
    if not platform_compare(plat)["present"]:
        return {"present": False}
    refuse_old()
    mods = recorded_modules()
    kept = pick_keep(keep, mods)
    rules = installed_names(mods) if choice == "import" else None
    if rules is not None:
        refuse_older(plat)
    head = {"version": plugin_version(), "rules_sha": rules_sha(mods), "choice": choice, "rules": "declined" if rules is None else rules}
    if plat == "antigravity":
        if rules is None:
            if keep is not None:
                save_keep(kept)
            update_platform(plat, lambda cur: {"files": {}, **(cur or {}), **head})
            return {"written": [], **head}
        refuse_agy_path()
        own = set(own_shared())
        inlined = {}  # the text agy will load: the person's own file, a kept kit file, else the shipped one
        for r in shared_delivered(mods):
            p = installed_path(f"shared/{r}")
            inlined[r] = p if r in own or (f"shared/{r}" in kept and os.path.isfile(p)) else source_file(f"shared/{r}")
        big = [f"{r}.md ({os.path.getsize(p)} B)" for r, p in inlined.items() if os.path.getsize(p) > AGY_MAX]
        if big:
            raise SystemExit(f"{NAME}: over Antigravity's {AGY_MAX} B per-file cap (would be truncated): {', '.join(big)}")
        agy_bytes = sum(os.path.getsize(p) for p in inlined.values())  # reported only (manager decision O3): no token-budget refusal
        plan, conflicts = agy_plan()
        if conflicts:
            return {"conflicts": conflicts}
        copy_rules(mods, kept)
        if keep is not None:
            save_keep(kept)
        created = init_store()
        changed = write_set(plan)
        files = {os.path.basename(p): sha(d) for p, d in plan if d is not None}
        update_platform(plat, lambda cur: {**(cur or {}), **head, "dir": gemini_dir(), "files": files})
        return {"written": changed, "store_created": created, "agy_bytes": agy_bytes, **head}
    homes = codex_homes()
    if rules is None:
        if keep is not None:
            save_keep(kept)
        update_platform(plat, lambda cur: {**head, "homes": (cur or {}).get("homes") or {}})
        return {"written": [], **head}
    conflicts = [{"path": codex_paths(h)[1], "status": "conflict", "detail": "AGENTS.override.md not written by setup: never replaced; merge it into AGENTS.md or move it aside, then rerun"}
                 for h in homes if ours_head(codex_paths(h)[1], OVR_HEAD) == "conflict"]
    if conflicts:
        return {"conflicts": conflicts}
    copy_rules(mods, kept)
    if keep is not None:
        save_keep(kept)
    created = init_store()  # before the overrides: each carries the store's INDEX.md as its tail
    inputs = {canon(h): {"inputs_sha": codex_inputs_sha(h)} for h in homes}  # before the reads: a concurrent edit reads as stale, never as fresh
    plan = [(codex_paths(h)[1], codex_override(codex_paths(h)[0], shared_delivered(mods))) for h in homes]
    changed = write_set(plan)
    save_platform(plat, {**head, "homes": inputs})
    out = {"written": changed, "store_created": created, **head}
    has_retired = any(n in (m.get("added") or ()) for m in (platforms_record().get(WR_RECORD) or {}).values() for n in RETIRED_WRITABLE_ROOTS)
    if roots or has_retired:
        out["writable_roots"] = codex_writable_roots(roots or {})
    return out


# ---- Codex writable roots for the kit's own dirs (D2, on the user's yes, one per root). workspace-write lets Codex write only under the workspace, temp and
# [sandbox_workspace_write] writable_roots (probe 2026-12-07, codex-cli 0.174.0, `codex sandbox`: a dir outside both denied, allowed once listed)
# -> a Codex PM can write entries and run sync.
WR_TABLE, WR_KEY = "sandbox_workspace_write", "writable_roots"
WR_RECORD = "codex-store-root"  # setup.json platforms.<key>: {config path: {created_key, added: [names]}}; an entry without "added" predates a second root = ["personal"]
WRITABLE_ROOTS = {"personal": personal_store}  # name -> dir; this order in the config line
RETIRED_WRITABLE_ROOTS = {"state-notes": state_notes_dir}  # dropped automatically on next codex apply or remove when setup recorded them


def wr_value(name):
    return (WRITABLE_ROOTS | RETIRED_WRITABLE_ROOTS)[name]().replace(os.sep, "/")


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


def codex_writable_roots(want):
    """want {name of WRITABLE_ROOTS: bool}, a name left out stays as it is. True adds that dir to writable_roots in each Codex home's config.toml (and creates it), recorded per file
    (WR_RECORD); False removes what setup added, never the user's own line. A config that is no TOML, a non-list value or a multi-line array -> conflict, kept. -> {written, conflicts}."""
    out = {"written": [], "conflicts": []}
    for name, on in want.items():
        if on:
            os.makedirs(WRITABLE_ROOTS[name](), exist_ok=True)
    update_platform(WR_RECORD, lambda cur: wr_apply(dict(cur or {}), want, out))
    return out


def wr_apply(rec, want, out):
    """codex_writable_roots' file edits, reported in out. -> the WR_RECORD value after them."""
    for h in codex_homes():
        p = os.path.join(h, "config.toml")
        text = (read_bytes(p) or b"").decode("utf-8-sig")
        roots, one = wr_roots(text)
        mine = rec.get(canon(p))
        added = set(mine.get("added", ["personal"])) if mine else set()
        listed = {canon(x) for x in roots or [] if isinstance(x, str)}
        add = [n for n in WRITABLE_ROOTS if want.get(n) is True and canon(wr_value(n)) not in listed]
        drop = [n for n in WRITABLE_ROOTS if want.get(n) is False and n in added] + [n for n in RETIRED_WRITABLE_ROOTS if n in added]
        if not add and not drop:
            continue
        if roots is None or not one:
            todo = ", ".join([f"add {wr_value(n)}" for n in add] + [f"remove {wr_value(n)}" for n in drop])
            out["conflicts"].append({"path": p, "detail": f"[{WR_TABLE}] {WR_KEY} is not a one-line list: {todo} by hand"})
            continue
        gone = {canon(wr_value(n)) for n in drop}
        new_roots = [x for x in roots if not (isinstance(x, str) and canon(x) in gone)] + [wr_value(n) for n in add]
        created = mine.get("created_key") if mine else not roots
        new = toml_set(text, WR_TABLE, wr_line(new_roots), WR_KEY) if new_roots or not created else toml_del(text, WR_TABLE, WR_KEY)
        added = (added - set(drop)) | set(add)
        if added:
            rec[canon(p)] = {"created_key": created, "added": [n for n in WRITABLE_ROOTS if n in added]}
        else:
            rec.pop(canon(p), None)
        if write_if_changed(p, new.encode("utf-8")):
            out["written"].append(p)
    return rec or None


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
        rec = platforms_record().get(plat) or {}
        recorded = set((rec.get("files") or {}).values())
        for r, p in agy_paths().items():
            st = agy_status(p, r, recorded)
            if st == "ours":
                out["removed"] += write_set([(p, None)])
            elif st == "conflict":
                out["kept"].append({"path": p, "status": st})
        save_platform(plat, None)
        return out
    for h in codex_homes():
        for p, hd in ((codex_paths(h)[1], OVR_HEAD), (codex_paths(h)[2], DENY_HEAD)):
            st = ours_head(p, hd)
            if st == "ours":
                out["removed"] += write_set([(p, None)])
            elif st == "conflict":
                out["kept"].append({"path": p, "status": st})
    out["writable_roots"] = codex_writable_roots({n: False for n in WRITABLE_ROOTS})
    save_platform(plat, None)
    save_platform("codex-deny", None)
    return out


# Codex hooks (S2 H1 a): one launcher group per event the dispatcher (hooks/run.mjs via `launch.mjs hook`) serves, in each home's hooks.json.
# Codex trusts a user hooks.json handler by its definition hash (event, matcher, handler config) under a positional key
# `<hooks file>:<event_snake>:<group i>:<handler j>` in config.toml [hooks.state] -> command + timeout fixed, groups only appended (an insert shifts a foreign group's i
# and drops its trust); plugin updates never re-ask. [hooks.state] is the user's consent: never written here.
CODEX_HOOK_EVENTS = ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreCompact", "Stop")
HOOK_ENTRY_MAX = 130  # largest per-entry timeout in hooks/hooks.json (Stop entries) = the dispatcher's own outer bound (hook-run.ts outerTimeoutSec); tests/cli/test_setup_platforms.mjs checks it
HOOK_START = 10  # node start + dispatcher load + merge around the parallel entries: P6 measured hooks <= 3 ms inside node, node start unmeasured -> the smallest entry timeout in hooks.json as margin
HOOK_TIMEOUT = HOOK_ENTRY_MAX + HOOK_START  # seconds; shared by Codex and Antigravity dispatcher hooks (on Codex, a change re-asks trust for all 6 groups)
# Past a handler's additionalContextLimit Codex writes its additionalContext to a temp file and gives the model a truncated preview (unset = 2,500; 0 = never; codex-rs/hooks/src/output_spill.rs).
# hooks.json key `additionalContextLimit`: codex-rs/protocol/src/hooks.rs HookHandlerConfig::Command; tokens = UTF-8 bytes / 4 (codex-rs/utils/string/src/truncate.rs approx_token_count).
# The dispatcher merges every entry of an event into one output -> one limit holds them all. Measured PM first-prompt note, every rule module, full ledger: 3,665 tokens English, 5,958 Chinese; a live run 4,327.
# Ceiling of the entries' own char caps: rules 9,000 + project rules 9,000, both ASCII, + project state 10,000 all CJK (3 bytes each) + 2,000 other -> (18,000 + 30,000 + 2,000) / 4 = 12,500.
# Past the limit only with every cap full at once. A limit, not 0: that case, like a runaway note, goes to a file.
CODEX_CONTEXT_LIMIT = 12_000
CODEX_CONTEXT_EVENTS = ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse")  # the events that emit additionalContext; on PreCompact / Stop Codex warns and ignores the key (hooks/src/engine/discovery.rs)
CODEX_TRUST_STEP = "trust the agent-pm-kit hooks once per Codex home: Codex CLI `/hooks`, or the Codex app's Settings > Hooks"
AGY_HOOK_EVENTS = ("SessionStart", "PreInvocation", "PreToolUse", "PostToolUse", "Stop")
AGY_TOOL_EVENTS = ("PreToolUse", "PostToolUse")  # matcher groups; non-tool events hold handler lists directly


def codex_hook_group(event):
    state = state_root().replace("\\", "/")
    handler = {"type": "command", "command": f'node "{state}/launch.mjs" hook {event} --platform codex', "timeout": HOOK_TIMEOUT}
    if event in CODEX_CONTEXT_EVENTS:
        handler["additionalContextLimit"] = CODEX_CONTEXT_LIMIT
    return {"hooks": [handler]}


def codex_hooks_file(h):
    return os.path.join(h, "hooks.json")


def codex_hooks(remove=False):
    """`hooks --platform codex [--remove]`: appends setup's groups to each home's hooks.json (never inserts or reorders), records them in setup.json platforms."codex-hooks"
    {home: {event: group}}; a recorded group that differs from today's (state dir or timeout changed) is replaced in place (same i). --remove deletes only recorded groups.
    Unparseable hooks.json or a non-list event value = conflict, that home untouched. Backup first; `restore DIR` undoes."""
    homes = codex_homes()
    if not homes:
        return {"present": False}
    out = {"backup": backup_files([codex_hooks_file(h) for h in homes]), "homes": [], "conflicts": []}
    update_platform("codex-hooks", lambda cur: codex_hooks_apply(dict(cur or {}), homes, remove, out))
    if not remove:
        out["next"] = CODEX_TRUST_STEP
    return out


def codex_hooks_apply(rec, homes, remove, out):
    """codex_hooks' file edits, reported in out. -> the "codex-hooks" value after them."""
    for h in homes:
        p = codex_hooks_file(h)
        key = os.path.abspath(h)
        raw = read_bytes(p)
        try:
            doc = json.loads(raw.decode("utf-8-sig")) if raw and raw.strip() else {}
            hooks = doc.setdefault("hooks", {}) if isinstance(doc, dict) else None
            if not isinstance(hooks, dict) or any(not isinstance(hooks.get(e, []), list) for e in CODEX_HOOK_EVENTS):
                raise ValueError("hooks is not an object of event lists")
        except ValueError as e:
            out["conflicts"].append({"path": p, "status": "conflict", "error": str(e)[:200]})
            continue
        mine = dict(rec.get(key) or {})
        row = {"home": h, "file": p, "added": [], "replaced": [], "removed": [], "same": []}
        for ev in CODEX_HOOK_EVENTS:
            arr, old = hooks.get(ev, []), mine.get(ev)
            if remove:
                if old is not None and old in arr:
                    arr.remove(old)
                    row["removed"].append(ev)
                mine.pop(ev, None)
                if ev in hooks and not arr:
                    del hooks[ev]
                continue
            new = codex_hook_group(ev)
            if new in arr:
                row["same"].append(ev)
            elif old is not None and old in arr:
                arr[arr.index(old)] = new
                row["replaced"].append(ev)
            else:
                arr.append(new)
                row["added"].append(ev)
            hooks[ev] = arr
            mine[ev] = new
        if mine:
            rec[key] = mine
        else:
            rec.pop(key, None)
        if row["added"] or row["replaced"] or row["removed"]:
            write_bytes(p, (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
        out["homes"].append(row)
    return rec or None


def t3_instances():
    return sorted(d for d in glob.glob(os.path.join(os.path.expanduser("~"), ".t3", "userdata", "providers", "antigravity", "*")) if os.path.isdir(d))


def agy_hook_homes():
    """Antigravity homes that carry config/hooks.json: ~/.gemini (when present, for agy CLI/App/IDE) plus every T3 Code instance (T3 reads only its instance file)."""
    return ([gemini_dir()] if os.path.isdir(gemini_dir()) else []) + t3_instances()


def agy_hooks_file(h):
    return os.path.join(h, "config", "hooks.json")


def agy_hook_def():
    state = state_root().replace("\\", "/")
    out = {}
    for ev in AGY_HOOK_EVENTS:
        handler = {"type": "command", "command": f'node "{state}/launch.mjs" hook {ev} --platform antigravity', "timeout": HOOK_TIMEOUT}
        out[ev] = [{"matcher": "", "hooks": [handler]}] if ev in AGY_TOOL_EVENTS else [handler]
    return out


def agy_hooks(remove=False):
    """`hooks --platform antigravity [--remove]`: writes the named `agent-pm-kit` key into each home's config/hooks.json (~/.gemini and every T3 instance), keeping foreign keys untouched;
    records each home's definition in setup.json platforms."antigravity-hooks" {home: def}. --remove deletes only the recorded key (and removes an empty file).
    Unparseable JSON, non-object JSON, or an unrecorded `agent-pm-kit` key = conflict, that home untouched. Backup first; `restore DIR` undoes."""
    homes = agy_hook_homes()
    if not homes:
        return {"present": False}
    out = {"backup": backup_files([agy_hooks_file(h) for h in homes]), "homes": [], "conflicts": []}
    update_platform("antigravity-hooks", lambda cur: agy_hooks_apply(dict(cur or {}), homes, remove, out))
    return out


def agy_hooks_apply(rec, homes, remove, out):
    """agy_hooks' file edits, reported in out. -> the "antigravity-hooks" value after them."""
    want = None if remove else agy_hook_def()
    for h in homes:
        p = agy_hooks_file(h)
        key = os.path.abspath(h)
        raw = read_bytes(p)
        try:
            doc = json.loads(raw.decode("utf-8-sig")) if raw and raw.strip() else {}
            if not isinstance(doc, dict):
                raise ValueError("hooks.json is not a JSON object")
        except ValueError as e:
            out["conflicts"].append({"path": p, "status": "conflict", "error": str(e)[:200]})
            continue
        old = rec.get(key)
        row = {"home": h, "file": p, "status": "absent"}
        if remove:
            if old is not None and doc.get(NAME) == old:
                del doc[NAME]
                row["status"] = "removed"
                if doc:
                    write_bytes(p, (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
                elif os.path.exists(p):
                    os.remove(p)
            rec.pop(key, None)
        elif doc.get(NAME) == want:
            row["status"] = "same"
            rec[key] = want
        elif NAME not in doc:
            doc[NAME] = want
            row["status"] = "added"
            rec[key] = want
            write_bytes(p, (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
        elif old is not None and doc.get(NAME) == old:
            doc[NAME] = want
            row["status"] = "replaced"
            rec[key] = want
            write_bytes(p, (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
        else:
            out["conflicts"].append({"path": p, "status": "conflict", "error": f"{NAME} key exists and was not written by setup"})
            continue
        out["homes"].append(row)
    if remove:
        for k in [k for k in rec if not os.path.exists(agy_hooks_file(k))]:
            rec.pop(k, None)
    return rec or None


def platform_targets(plat):
    """-> every path setup may write for plat: what backup --platform saves."""
    if plat == "antigravity":
        return user_files(plat) + list(agy_paths().values()) + [agy_hooks_file(h) for h in agy_hook_homes()]
    return [p for h in codex_homes() for p in (*codex_paths(h), os.path.join(h, "config.toml"), codex_hooks_file(h))]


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


def update_record(change):
    """setup.json = change(the record as it is now), read and written under the lock `sync` holds. The one read-modify-write of a caller that does not hold that lock.
    The lock is not re-entrant: change never calls update_record / save_platform, and code already under the lock (sync_rules, personal.sync) uses write_record."""
    with locked(os.path.join(state_root(), "setup.json")):
        write_record(change(setup_record()))


def write_record(rec):
    """Caller holds setup.json's lock; anything else goes through update_record."""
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
        def add_ops(rec):
            mine = rec.setdefault("settings", {}).setdefault(canon(cfg), {"created": not existed, "ops": []})
            mine["ops"] += ops
            return rec
        update_record(add_ops)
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
    out = {"reverted": [], "kept": []}
    if canon(cfg) in (setup_record().get("settings") or {}):  # before the lock: it would create <state>
        update_record(lambda rec: revert_ops(rec, cfg, only, out))
    return out


def revert_ops(rec, cfg, only, out):
    """revert_settings' file edits, reported in out. -> rec without the ops it undid."""
    mine = rec.get("settings", {}).pop(canon(cfg), None)
    if mine and only is not None:
        rest = [op for op in mine["ops"] if op["path"][0] not in only]
        if len(rest) == len(mine["ops"]):
            rec["settings"][canon(cfg)] = mine
            return rec
        if rest:
            rec["settings"][canon(cfg)] = {**mine, "ops": rest}
        mine = {**mine, "ops": [op for op in mine["ops"] if op["path"][0] in only]}
    if not mine:
        return rec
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
    return rec


# ---- project memory: project facts live in docs/.agent only; each platform's own memory is turned off where it has a switch

# Codex keys in each Codex home's global config.toml: all false = memory off; the store is one per CODEX_HOME. Not the project layer <root>/.codex/config.toml:
# it loads only under a path-exact [projects.'<root>'] trust key (forward-slash and worktree paths miss; R65, codex-cli 0.178.0) and is a tracked file in the user's repo.
CODEX_OFF = (("features", "memories"), ("memories", "use_memories"), ("memories", "generate_memories"))
AGY_MEMORY_RULE = (b"---\ntrigger: always_on\n---\n\n"
                   b"Do not store facts about this project in Antigravity's native memory (Knowledge Items, the memory_write tool, MEMORY.md): they live in docs/.agent of this project, where every platform's agent reads them.\n")
AGY_MEMORY_FILE = (".agents", "rules", f"{NAME}-memory.md")  # workspace rule dir Antigravity loads from cwd up to the .git root; neither mechanism has a switch (R65)


PROJECT_SETTINGS = ("settings.json", "settings.local.json")  # read at the checkout Claude runs in; a linked worktree does not read the main checkout's (probe 2026-12-07, 2.1.337) (= lib/memory.ts)


project_key = dir_key  # Claude Code's dir name for a project under <config>/projects/ (memory_dir)


def memory_dir(cfg, root):
    return os.path.join(cfg, "projects", project_key(root), "memory")


def claude_settings_files(cfg):
    """settings.json of cfg and of the other dirs of its config-links group: what `memory off --platform claude` writes."""
    return [os.path.join(d, "settings.json") for d in link_group(cfg)]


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


def codex_keys(t):
    return {f"{tb}.{k}": (t.get(tb) or {}).get(k) if isinstance(t.get(tb), dict) else None for tb, k in CODEX_OFF}


def codex_memory():
    """-> {homes: [{home, keys, on}]}: keys = raw values of CODEX_OFF in the home's global config.toml (null = unset); on = some key true."""
    homes = []
    for h in codex_homes():
        keys = codex_keys(read_toml(os.path.join(h, "config.toml")))
        homes.append({"home": h, "keys": keys, "on": any(v is True for v in keys.values())})
    return {"homes": homes}


def memory_status(root):
    agy = os.path.join(root, *AGY_MEMORY_FILE)
    return {"project": os.path.abspath(root), "claude": claude_memory(root), "codex": codex_memory(),
            "antigravity": {"present": os.path.isdir(gemini_dir()), "rule": agy if read_bytes(agy) == AGY_MEMORY_RULE else None,
                            "store": "Knowledge Items: one global pool, entries not identifiable per project"}}


def memory_targets(plat, root, cfg):
    """-> files `memory off` may write for plat: what it backs up first."""
    if plat == "claude":
        return claude_settings_files(cfg)
    if plat == "codex":
        return [os.path.join(h, "config.toml") for h in codex_homes()]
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


def memory_off(plat, root, cfg):
    """Turns plat's memory off (claude: in cfg's config-links group; others: for the project at root), backup first, idempotent; one function per platform. -> {backup, written, conflicts?}."""
    backup = backup_files(memory_targets(plat, root, cfg))
    if plat == "claude":
        return {"backup": backup, **claude_memory_off(cfg)}
    return {"backup": backup, **(codex_memory_off() if plat == "codex" else agy_memory_off(root))}


def record_write(key, p, new):
    """Writes p = new, keeping the first prior bytes in setup.json platforms.<key> for memory_remove. -> True when written."""
    old = read_bytes(p)
    if old == new:
        return False

    def change(cur):
        rec = cur or {}
        rec.setdefault(canon(p), {"was": None if old is None else old.decode("utf-8")})["now"] = sha(new)
        write_if_changed(p, new)
        return rec
    update_platform(key, change)
    return True


def claude_memory_off(cfg):
    """Claude: autoMemoryEnabled false in settings.json of each dir of cfg's config-links group. Every file is parsed before the first write.
    key absent -> appended (json_set_top); false -> unchanged; another value -> conflicts, kept, rc 1. -> {written, conflicts}."""
    files = claude_settings_files(cfg)
    for p in files:
        try:
            cur = read_settings(p)
        except ValueError as e:
            raise SystemExit(f"memory off --platform claude: {p} is not valid JSON ({e}); nothing written")
        if not isinstance(cur, dict):
            raise SystemExit(f"memory off --platform claude: {p} is not a JSON object; nothing written")
    out = {"written": [], "conflicts": []}
    for p in files:
        cur = read_settings(p)  # read in turn: writing a hard-linked twin already changed this one
        if "autoMemoryEnabled" in cur:
            if cur["autoMemoryEnabled"] is not False:
                out["conflicts"].append({"path": p, "autoMemoryEnabled": cur["autoMemoryEnabled"]})
            continue
        raw = read_bytes(p) or b""
        bom = b"\xef\xbb\xbf" if raw.startswith(b"\xef\xbb\xbf") else b""
        if record_write("memory-claude", p, bom + json_set_top(raw.decode("utf-8-sig"), "autoMemoryEnabled", "false").encode("utf-8")):
            out["written"].append(p)
    return out


def codex_memory_off():
    """Codex: every CODEX_OFF key false in each Codex home's config.toml (global; other lines kept, an explicit true flipped on the user's yes). -> {written}."""
    out = {"written": []}
    for h in codex_homes():
        hp = os.path.join(h, "config.toml")
        if record_write("memory-codex-home", hp, codex_toml_off((read_bytes(hp) or b"").decode("utf-8-sig")).encode("utf-8")):
            out["written"].append(hp)
    return out


def agy_memory_off(root):
    """Antigravity: no switch; <root>/.agents/rules/agent-pm-kit-memory.md tells the agent not to store project facts in Knowledge Items or its native memory. -> {written, conflicts?}."""
    p = os.path.join(root, *AGY_MEMORY_FILE)
    cur = read_bytes(p)
    if cur is not None:
        return {"written": []} if cur == AGY_MEMORY_RULE else {"written": [], "conflicts": [p]}
    record_write("memory-antigravity", p, AGY_MEMORY_RULE)
    return {"written": [p]}


def memory_remove():
    """Reverts `memory off` on every platform, each file only while it still holds what setup wrote. -> {reverted, kept}."""
    out = {"reverted": [], "kept": []}

    def revert(cur):  # -> None: the record goes
        for p, r in (cur or {}).items():
            if sha(read_bytes(p)) != r["now"]:
                out["kept"].append(p)
            elif r["was"] is None:
                os.remove(p)
                out["reverted"].append(p)
            else:
                write_if_changed(p, r["was"].encode("utf-8"))
                out["reverted"].append(p)
    for plat in ("claude", "codex-home", "antigravity"):
        update_platform(f"memory-{plat}", revert)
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
    """Hard links need one volume; FAKE_VOLUME is the tests' stand-in for a second one."""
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


def read_json(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def platform_main(a, split):
    """backup | compare | apply | remove | settings | drop-old for Antigravity or Codex."""
    plat = a.platform
    if a.mode == "backup":
        print(backup_files(platform_targets(plat)))
    elif a.mode == "compare":
        emit(platform_compare(plat))
    elif a.mode == "apply":
        if not a.choice:
            raise SystemExit("apply needs --choice")
        try:
            if a.modules is not None:
                raise SystemExit("apply --platform takes no --modules: the set is one per person, chosen by `apply` (Claude) and recorded in setup.json")
            if a.writable_root and plat != "codex":
                raise SystemExit("--writable-root: Codex only (a Codex sandbox grant)")
            roots = {}
            for item in a.writable_root or []:
                name, _, answer = item.partition("=")
                if name not in WRITABLE_ROOTS or answer not in ("yes", "no"):
                    raise SystemExit(f"--writable-root {item}: want NAME=yes|no, NAME one of {', '.join(WRITABLE_ROOTS)}")
                roots[name] = answer == "yes"
            out = platform_apply(plat, a.choice, roots, None if a.keep is None else split(a.keep))
        except OSError as e:
            sys.exit(f"{NAME}: apply failed, every file put back as it was: {e}")
        emit(out)
        return 1 if out.get("conflicts") or (out.get("writable_roots") or {}).get("conflicts") else 0
    elif a.mode == "remove":
        refuse_old()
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
    ap.add_argument("mode", nargs="?", choices=["backup", "restore", "compare", "apply", "remove", "settings", "drop-old", "links", "t3", "language", "antigravity", "memory", "sync", "hooks", "own-rules"])
    ap.add_argument("path", nargs="?", help="restore: backup dir; own-rules: scan; links: plan or apply; t3: yes or no; language: BCP-47 tag or \"\" (none), omitted = show; antigravity: yes, no or nothing (detect); memory: status, off, list, delete or remove")
    ap.add_argument("--config-dir", help="Claude config dir (default: CLAUDE_CONFIG_DIR, else ~/.claude)")
    ap.add_argument("--choice", choices=["import", "skip"], help="apply: import = link core rules + the chosen modules to Claude; skip = remove our Claude rules link, with the module set still recorded")
    ap.add_argument("--modules", help="apply: comma-separated module names from rules/modules.json (\"\" = none; omitted = the recorded set)")
    ap.add_argument("--keep", help="apply (any --platform): comma-separated installed rule names whose file in <state>/rules is left as it is (\"\" = none, shipped text back; omitted = the recorded set)")
    ap.add_argument("--fake-modules", help=argparse.SUPPRESS)  # tests: a dir holding modules.json + modules/ replaces rules/ as the module source
    ap.add_argument("--keys", default="", help="settings: comma-separated top-level snippet keys (default: all)")
    ap.add_argument("--take", default="", help="settings: comma-separated dotted paths whose snippet value replaces a different current value")
    ap.add_argument("--primary", help="links: the config dir the others link to (plan without it lists the dirs)")
    ap.add_argument("--share", default="", help="links: comma-separated items; default CLAUDE.md,settings.json,plugins,skills,agents,commands (add projects to share history)")
    ap.add_argument("--fake-volume", action="append", default=[], help=argparse.SUPPRESS)  # tests: dir reported on another volume
    ap.add_argument("--writable-root", action="append", metavar="NAME=yes|no", help="apply --platform codex: the user's answer, per kit dir (personal = the personal store), to letting Codex write it (yes adds it to [sandbox_workspace_write] writable_roots, no removes what setup added); a name left out stays")
    ap.add_argument("--platform", choices=PLATFORMS, default="claude", help="backup, compare, apply, remove, settings, drop-old: claude (default; the config dir), antigravity (~/.gemini), codex (every Codex home); memory off: claude = settings.json of the config dir's config-links group")
    ap.add_argument("--sections", default="", help="drop-old: comma-separated section titles compare listed as match differs, dropped too on the user's yes")
    ap.add_argument("--fail-write", action="append", default=[], help=argparse.SUPPRESS)  # tests: a write to this path raises (restore path)
    ap.add_argument("--project", help="memory: the project's main checkout root (default: cwd)")
    ap.add_argument("--files", default="", help="memory delete: comma-separated files from `memory list`")
    ap.add_argument("--remove", action="store_true", help="hooks --platform codex|antigravity: delete only the hooks setup recorded")
    a = ap.parse_args()
    cfg = config_dir(a.config_dir)
    split = lambda s: [x.strip() for x in s.split(",") if x.strip()]
    FAIL_WRITE.update(canon(x) for x in a.fail_write)
    if a.fake_modules:
        MOD_ROOT[0] = a.fake_modules
    if a.modules is not None and a.mode != "apply":
        ap.error("--modules goes with apply")
    if a.keep is not None and a.mode != "apply":
        ap.error("--keep goes with apply")
    if a.remove and a.mode != "hooks":
        ap.error("--remove goes with hooks")
    if a.mode == "hooks":
        if a.platform not in ("codex", "antigravity"):
            ap.error("hooks needs --platform codex or --platform antigravity (Claude loads the plugin's own hooks)")
        out = codex_hooks(a.remove) if a.platform == "codex" else agy_hooks(a.remove)
        emit(out)
        return 1 if out.get("conflicts") else 0
    if a.platform != "claude" and a.mode in ("backup", "compare", "apply", "remove", "settings", "drop-old"):
        return platform_main(a, split)
    if a.mode == "own-rules":
        if a.path != "scan":
            ap.error("own-rules needs scan")
        emit(own_scan())
        return 0
    if a.mode == "memory":
        root = os.path.abspath(a.project or os.getcwd())
        if a.path == "status":
            emit(memory_status(root))
        elif a.path == "list":
            emit({"claude": [f for e in claude_memory(root) for f in e["files"]],
                  "codex": "memories are global per Codex home; entries not identifiable per project",
                  "antigravity": "Knowledge Items: one global pool; entries not identifiable per project"})
        elif a.path == "off":
            out = memory_off(a.platform, root, cfg)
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
        ap.error("drop-old needs --platform antigravity or codex")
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
        update_record(lambda rec: {**rec, "t3": a.path == "yes"})
        emit({"t3": a.path == "yes"})
    elif a.mode == "language":
        opts = os.path.join(state_root(), "options.json")
        if a.path is None:
            emit({"reply_language": read_json(opts).get("reply_language")})
        else:
            tag = a.path.strip()
            if tag and not BCP47.match(tag):
                ap.error("language takes a BCP-47 tag (en, zh-TW) or \"\" for none")
            with locked(opts):
                write_if_changed(opts, (json.dumps({**read_json(opts), "reply_language": tag}, indent=1, ensure_ascii=False) + "\n").encode("utf-8"))
            emit({"reply_language": tag})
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
                with locked(tj):  # read-modify-write: schedule.mjs install stores the other tools in the same file
                    write_if_changed(tj, (json.dumps({**read_json(tj), "agy": os.path.abspath(agy)}, indent=1) + "\n").encode("utf-8"))
            update_record(lambda rec: {**rec, "antigravity": a.path == "yes"})
            emit({"antigravity": a.path == "yes", "agy": agy if a.path == "yes" else None})
    elif a.mode == "remove":
        refuse_old()
        emit({"rules_link": unlink_rules(cfg), "personal_link": unlink_rules(cfg, "personal"), "settings": revert_settings(cfg)})
    elif a.mode == "settings":
        emit(settings(cfg, split(a.keys), split(a.take)))
    else:
        ap.error("mode required")
    return 0


if __name__ == "__main__":
    sys.exit(main())
