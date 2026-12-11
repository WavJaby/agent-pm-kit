# SPDX-License-Identifier: MIT
"""0.1.19: the rule files split into core + opt-in rule modules (rules/modules.json); setup.json records the person's module set ("modules"), per-rule merge is retired.

pending: <state>/setup.json records a rules choice and no "modules" (an older setup), or choice "merge" (tools/setup.py pre_modules; setup compare and apply refuse such a record).
plan: the record before -> after, the module set and why (import -> every module, a group's default member only; skip -> none; merge -> each module whose source rule file the merge picked:
reporting -> language, reply-shape, source-tags; writing -> writing, line-breaks; git -> commits; execution -> efficiency), the core rules a merge left out (core installs whole now),
and the <state>/rules files written or removed. rules_sha and version stay as recorded: the setup nudge still fires, and setup asks the module questions with this set as the default.
apply: backs up setup.json + every <state>/rules/*.md it touches (tools/setup.py backup_files: `setup.py restore DIR` undoes), writes the record and <state>/rules = core + the set
through setup.write_set (verifies each file, puts every one back on failure), then checks the record is no longer pre-module; a failure restores and raises.
"""
import importlib.util, json, os

VERSION = "0.1.19"
SCOPE = "global"  # root = the home directory
SUMMARY = "Rules: reporting and writing split into opt-in modules (git and execution lose their preference lines to modules too); setup.json records your module set, matching what you had installed."
WHILE_PENDING = "setup compare and apply refuse (they never guess a module set); the installed rule texts stay the old ones."

SETUP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "setup.py")
SOURCE = {"reporting": ("language", "reply-shape", "source-tags"), "writing": ("writing", "line-breaks"), "git": ("commits",), "execution": ("efficiency",)}  # retired-file text -> its modules


def _setup():
    spec = importlib.util.spec_from_file_location("apk_setup_for_migration", SETUP)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _target(S, rec):
    """-> (choice, modules, core rules a merge left out) or raises ValueError on a choice this migration does not know."""
    m = S.manifest()
    listed = [n for n in m if S.counted_in(n, m, {})]  # a group contributes its default member only (never two); {} = no record
    choice = rec.get("choice")
    if choice == "import":
        return "import", listed, []
    if choice == "skip":
        return "skip", [], []
    if choice == "merge":
        picked = rec.get("rules") if isinstance(rec.get("rules"), list) else []
        mods = [m for m in listed if any(m in SOURCE.get(r, ()) for r in picked)]
        return "import", mods, [n for n in S.core_names() if n not in picked]
    raise ValueError(f"setup.json choice {choice!r}: not import, merge or skip; rerun /agent-pm-kit:setup after fixing it by hand")


def _record_path(S):
    return os.path.join(S.state_root(), "setup.json")


def _changes(S, rec):
    """-> (new record, [(path, bytes | None)]) for setup.json + <state>/rules."""
    choice, mods, _ = _target(S, rec)
    new = {**rec, "choice": choice, "rules": S.installed_names(mods) if choice == "import" else "declined", "modules": mods}
    plan = [(_record_path(S), (json.dumps(new, indent=1, ensure_ascii=False) + "\n").encode("utf-8"))]
    d = S.installed_dir()
    want = {f"{n}.md": S.read_bytes(S.source_file(n)) for n in S.installed_names(mods)}
    have = sorted(n for n in os.listdir(d) if n.endswith(".md")) if os.path.isdir(d) else []
    plan += [(os.path.join(d, n), data) for n, data in sorted(want.items()) if S.read_bytes(os.path.join(d, n)) != data]
    plan += [(os.path.join(d, n), None) for n in have if n not in want]
    return new, plan


def pending(root):
    S = _setup()
    return S.pre_modules(S.setup_record())


def plan(root):
    S = _setup()
    rec = S.setup_record()
    if not S.pre_modules(rec):
        return []
    try:
        choice, mods, left_out = _target(S, rec)
    except ValueError as e:
        return [f"refused until fixed: {e}"]
    _, changes = _changes(S, rec)
    was = rec.get("rules") if isinstance(rec.get("rules"), list) else rec.get("rules")
    lines = [f"{_record_path(S)}: choice {rec['choice']} (rules {was}) -> choice {choice}, modules [{', '.join(mods)}]"]
    if rec["choice"] == "merge":
        lines.append("modules from the rule files the merge picked (reporting -> language, reply-shape, source-tags; writing -> writing, line-breaks; git -> commits; execution -> efficiency)")
        if left_out:
            lines.append(f"per-rule merge is retired, core rules install whole: also loads {', '.join(left_out)} (answer skip at the next setup to decline the rules)")
    d = S.installed_dir()
    written = [os.path.basename(p) for p, data in changes[1:] if data is not None]
    removed = [os.path.basename(p) for p, data in changes[1:] if data is None]
    if written:
        lines.append(f"{d}: writes {', '.join(written)}")
    if removed:
        lines.append(f"{d}: removes {', '.join(removed)} (backed up first)")
    lines.append("rules_sha kept: the setup nudge still fires; /agent-pm-kit:setup then asks one question per module, this set as the default")
    return lines


def apply(root):
    S = _setup()
    rec = S.setup_record()
    if not S.pre_modules(rec):
        return
    try:
        _, changes = _changes(S, rec)
    except ValueError as e:
        raise RuntimeError(str(e)) from e
    bdir = S.backup_files([p for p, _ in changes])
    try:
        S.write_set(changes)  # verifies each file; puts every one back on failure
        if S.pre_modules(S.setup_record()):
            raise RuntimeError("setup.json still pre-module after the write")
    except Exception as e:
        S.restore(bdir)
        raise RuntimeError(f"{e}; setup.json and {S.installed_dir()} put back (backup: {bdir})") from e
