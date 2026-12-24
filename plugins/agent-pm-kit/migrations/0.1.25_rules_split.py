# SPDX-License-Identifier: MIT
"""0.1.25: move installed rules from the flat state directory into shared/, pm/ and worker/; update Claude links and imported platform rules.

pending: setup.json has installed names without an audience, or a config-links group still points at <state>/rules.
plan: flat files, recorded names, Claude links and imported platform rules as they stand -> audience paths; kept core text stays whole.
apply: backs up write targets, rewrites platform files, then commits setup.json; a failed run rolls back, an interrupted run resumes from disk.
"""
import importlib.util, os, sys

VERSION = "0.1.25"
SCOPE = "global"  # root = the home directory
SUMMARY = "Rules: move the flat install into shared/, pm/ and worker/; refresh Claude links, Codex and Antigravity imports."
WHILE_PENDING = "rule updates and setup nudges wait for the migration, including after a decline. Personal sync regenerates the index. Its Codex override refresh waits for the migration."

SETUP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "setup.py")
PLATFORMS = ("codex", "antigravity")
FLAT_CORE_SHA = {  # LF bytes of the last shipped flat rule files, commit 20790f7.
    "decision-gate": "4eed72f996122f6fdffe3d861c63ebf9617030c59284f22c5b0c5703dc23f2bb",
    "execution": "1b24d021a3771329f6052a222ad2da9b6fe87f177b1583107b808a2ec3144e09",
    "git": "5fb48a01cb5597a68132161f2f9efe0a1697037b530e49c32af9aeb3f1f2a6bb",
    "personal-memory": "8d43068b0bdbb8c6047a46f8645c0b940a8c919691b4aa8194f935205cbadd41",
    "roles": "2b1f28df2e9da03ee54f7134ef56ffa455ea3227ff163cd2777a9841f236e678",
    "worker": "fcad167ebc2a5c01eb95435e69ae9587b4fd9b9b1cf0690da6a65ee633691bb8",
}


def _setup():
    tools = os.path.dirname(SETUP)
    if tools not in sys.path:
        sys.path.insert(0, tools)
    spec = importlib.util.spec_from_file_location("apk_setup_for_rules_split", SETUP)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _key(path):
    return os.path.normcase(os.path.abspath(path))


def pending(root):
    S = _setup()
    rec = S.setup_record()
    if S.pre_modules(rec):  # 0.1.19_rules_modules owns the earlier flat record.
        return False
    return S.split_pending(rec, root)


def _config(S, old):
    cfg = old[0] if old else S.config_dir()
    dirs = S.link_group(cfg)
    known = {S.canon(d) for d in dirs}
    dirs.extend(d for d in old if S.canon(d) not in known)
    return cfg, dirs


def _keep_name(S, name):
    """Old module -> its binds dir; split core -> shared; single core -> its shipped dir."""
    if "/" in name:
        return name
    manifest = S.manifest()
    if name in manifest:
        return S.module_name(name, manifest)
    peers = [n for n in S.core_names() if n.rsplit("/", 1)[-1] == name]
    shared = f"shared/{name}"
    return shared if len(peers) != 1 or shared in peers else peers[0]


def _prepare(S, root):
    rec = S.setup_record()
    if S.pre_modules(rec):
        raise ValueError("migration 0.1.19_rules_modules must run first")
    modules = S.recorded_modules()
    wanted = S.installed_names(modules)
    live_links = [d for d in S.split_config_dirs(root)
                  if any(S.link_reaches(d, target) for target in (S.installed_dir(), S.link_dir()))]
    cfg, dirs = _config(S, live_links)
    choice = "import" if live_links else rec.get("choice")
    if choice not in (None, "import", "skip"):
        raise ValueError(f"setup.json choice {choice!r}: expected import or skip")
    manifest = S.manifest()
    recorded = S.recorded_names(rec)
    old_names = {n for n in recorded if isinstance(n, str) and "/" not in n}
    old_keep = [n for n in rec.get("keep", []) if isinstance(n, str)] if isinstance(rec.get("keep"), list) else []
    kept = {_keep_name(S, n) for n in old_keep}
    paths = {}
    moves = []
    rewrites, adopted = [], []
    rules_dir = S.installed_dir()
    for path in (rules_dir, *(os.path.join(rules_dir, audience) for audience in S.AUDIENCES)):
        if os.path.lexists(path) and (S.is_link(path) or not os.path.isdir(path)):
            raise ValueError(f"{path} is not a regular directory; move it aside, then rerun")
    sources = []
    for base, children, files in os.walk(rules_dir):
        if base == rules_dir:
            children[:] = [d for d in children if d not in S.AUDIENCES]
            files = [n for n in files if n.endswith(".md")]
        for d in children:
            path = os.path.join(base, d)
            if S.is_link(path):
                raise ValueError(f"{path} is not a regular directory; move it aside, then rerun")
        sources.extend(os.path.join(base, n) for n in files)
    for source in sorted(sources):
        relative = os.path.relpath(source, rules_dir).replace(os.sep, "/")
        stem = relative.removesuffix(".md")
        if S.is_link(source) or not os.path.isfile(source):
            raise ValueError(f"{source} is not a regular file; move it aside, then rerun")
        if relative.endswith(".md") and stem in old_names:
            target_name = _keep_name(S, stem) if stem in old_keep else None
        else:
            target_name = f"shared/{stem}" if relative.endswith(".md") else None
        if target_name is None and stem in old_names:
            flat = S.read_bytes(source).replace(b"\r\n", b"\n")
            expected = FLAT_CORE_SHA.get(stem)
            if expected is None and stem in manifest:
                expected = S.sha(S.read_bytes(S.source_file(S.module_name(stem, manifest))).replace(b"\r\n", b"\n"))
            edited = S.sha(flat) != expected
            moves.append((source, None, edited))
            paths[source] = None
            continue
        target = S.installed_path(target_name) if target_name else os.path.join(rules_dir, "shared", relative)
        parent = os.path.dirname(target)
        while parent != rules_dir:
            if os.path.lexists(parent) and (S.is_link(parent) or not os.path.isdir(parent)):
                raise ValueError(f"{parent} is not a regular directory; move it aside, then rerun")
            parent = os.path.dirname(parent)
        exists = os.path.lexists(target)
        if exists:
            if S.is_link(target) or not os.path.isfile(target):
                raise ValueError(f"{target} is not a regular file; move it aside, then rerun")
        else:
            paths[target] = S.read_bytes(source)
        if not os.access(source, os.W_OK):
            raise ValueError(f"{source} is read-only; clear that, then rerun")
        paths[source] = None
        moves.append((source, target, None if not exists else "same" if S.read_bytes(target) == S.read_bytes(source) else "other"))
    for name in wanted:
        target = S.installed_path(name)
        exists = os.path.lexists(target)
        if exists and (S.is_link(target) or not os.path.isfile(target)):
            raise ValueError(f"{target} is not a regular file; move it aside, then rerun")
        current = S.read_bytes(target) if exists else paths.get(target)
        if current is None or current == S.read_bytes(S.source_file(name)):
            continue
        if name.startswith("shared/") and name not in recorded and name.split("/", 1)[1] not in old_names:
            kept.add(name)  # previously unowned file under a new shipped name, whether flat or already moved
            adopted.append(target)
        if exists and name not in kept:
            rewrites.append(target)
    index = choice == "import" or any((rec.get("platforms") or {}).get(p, {}).get("choice") == "import" for p in PLATFORMS)
    if index:
        import personal
        report, index = personal.index_plan()
        if index is None:
            problems = [f"{p['file']}: {p['problem']}" for p in report["problems"]]
            if report["bound"]["over"]:
                b = report["bound"]
                problems.append(f"personal index limit: {b['entries']}/{b['max_entries']} entries, {b['bytes']}/{b['max_bytes']} bytes")
            raise ValueError("; ".join(problems))
    return {
        "record": rec,
        "modules": modules,
        "wanted": wanted,
        "keep": [n for n in wanted if n in kept],
        "choice": choice,
        "cfg": cfg,
        "dirs": dirs,
        "paths": list(paths.items()),
        "moves": moves,
        "rewrites": rewrites,
        "adopted": adopted,
        "index": index,
    }


def _repeated_lines(S, old_name, target_name):
    if old_name in S.manifest():
        return []
    stem = old_name.rsplit("/", 1)[-1]
    peers = [n for n in S.core_names() if n.rsplit("/", 1)[-1] == stem and n != target_name]
    if not peers:
        return []
    old_file = os.path.join(S.installed_dir(), f"{old_name}.md")
    if not os.path.isfile(old_file):
        return []
    own = S.read_text(old_file).split("\n")
    own_set = {line.strip() for line in own if line.strip()}
    out = []
    for peer in peers:
        lines = S.read_text(S.source_file(peer)).split("\n")
        for number, line in enumerate(lines, 1):
            if line.strip() and line.strip() in own_set:
                out.append(f"{peer}.md line {number}: {line.strip()!r}")
    return out


def _record_after(S, data):
    rec = dict(data["record"])
    rec["installed"] = data["wanted"]
    if data["choice"] is not None:
        rec["choice"] = data["choice"]
        rec["rules"] = data["wanted"] if data["choice"] == "import" else "declined"
    rec["modules"] = data["modules"]
    rec["offered"] = list(S.manifest())
    if "platforms" in rec:
        rec["platforms"] = {p: ({**r, "rules": data["wanted"]} if p in PLATFORMS and r.get("choice") == "import" else r)
                            for p, r in rec["platforms"].items()}
    if data["keep"]:
        rec["keep"] = data["keep"]
    else:
        rec.pop("keep", None)
    return rec


def _backup_paths(S, data):
    paths = [S.installed_path(name) for name in data["wanted"]]
    paths.extend(S.installed_path(name) for name in S.recorded_names(data["record"]) if "/" in name)
    paths.extend(path for path, _ in data["paths"])
    platforms = data["record"].get("platforms") or {}
    for platform in PLATFORMS:
        pr = platforms.get(platform) or {}
        if pr.get("choice") != "import":
            continue
        if platform == "codex":
            paths.extend(S.codex_paths(home)[1] for home in S.codex_homes())
        else:
            paths.extend(S.agy_paths().values())
            # own rules the moves bring into shared/ get import files too; agy_paths() runs before the moves
            shared = os.path.join(S.installed_dir(), "shared")
            paths.extend(S.agy_file(os.path.basename(path)[:-3]) for path, body in data["paths"]
                         if body is not None and os.path.dirname(path) == shared and path.endswith(".md"))
    if data["index"] and os.path.lexists(S.personal_store()):
        paths.append(S.personal_index())
    paths.append(os.path.join(S.state_root(), "setup.json"))  # restore the record after the files it describes.
    out, seen = [], set()
    for path in paths:
        key = _key(path)
        if key not in seen:
            seen.add(key)
            out.append(path)
    return out


def _link_state(S, dirs):
    return [(kind, d, S.is_link(S.rules_link(d, kind)), os.path.lexists(S.rules_link(d, kind)), S.link_target(S.rules_link(d, kind)), os.path.isdir(os.path.dirname(S.rules_link(d, kind))))
            for kind in ("rules", "personal") for d in dirs]


def _restore_links(S, before):
    def restore_one(kind, d, was_link, existed, target, parent_existed):
        path = S.rules_link(d, kind)
        now_link = S.is_link(path)
        now_target = S.link_target(path) if now_link else None
        if was_link and now_link and now_target == target:
            return
        if not was_link and (not existed or not now_link):
            if now_link:
                S.remove_link(path)
            if not parent_existed and os.path.isdir(os.path.dirname(path)) and not os.listdir(os.path.dirname(path)):
                os.rmdir(os.path.dirname(path))
            return
        if was_link:
            if not target:
                raise OSError(f"{path}: original link target cannot be resolved")
            if now_link:
                S.remove_link(path)
            elif os.path.lexists(path):
                raise OSError(f"{path}: cannot restore link over a non-link")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            S.make_dir_link(target, path)

    S.restore_files((S.rules_link(row[1], row[0]), lambda row=row: restore_one(*row)) for row in before)


def _rule_dirs(S, data):
    root = S.installed_dir()
    dirs = {os.path.join(root, audience) for audience in S.AUDIENCES}
    for path, _ in data["paths"]:
        parent = os.path.dirname(path)
        while parent != root:
            dirs.add(parent)
            parent = os.path.dirname(parent)
    return {path: os.path.isdir(path) for path in dirs}


def _remove_new_rule_dirs(before):
    for path, existed in sorted(before.items(), key=lambda row: len(row[0]), reverse=True):
        if not existed and os.path.isdir(path) and not os.listdir(path):
            os.rmdir(path)


def plan(root):
    S = _setup()
    if not pending(root):
        return []
    try:
        data = _prepare(S, root)
    except (OSError, ValueError, SystemExit) as e:
        return [f"refused until fixed: {e}"]
    rec, wanted = data["record"], data["wanted"]
    choice = data["choice"] or "Claude setup unanswered"
    lines = [f"{os.path.join(S.state_root(), 'setup.json')}: flat installed names -> {', '.join(wanted)}; choice {choice}"]
    for source, target, differs in data["moves"]:
        if target is None:
            detail = "differs from the shipped text, kept in the backup only" if differs else "remove installed flat copy (backed up first)"
            lines.append(f"{source}: {detail}")
        elif differs:
            detail = "this flat copy has other text, kept in the backup only" if differs == "other" else "same text, remove flat copy (backed up first)"
            lines.append(f"{source}: {target} exists already and stays; {detail}")
        else:
            lines.append(f"{source} -> {target.replace(os.sep, '/')}")
    for target in data["adopted"]:
        lines.append(f"{target}: not the shipped text of that name; kept as your own file, without rule updates")
    for target in data["rewrites"]:
        lines.append(f"{target}: differs from the shipped text; back up and replace installed copy")
    for old in (rec.get("keep") or []):
        if not isinstance(old, str) or "/" in old:
            continue
        target = _keep_name(S, old)
        repeated = _repeated_lines(S, old, target)
        if repeated:
            lines.append(f"kept {old}.md stays whole at {target}.md; repeated beside it: {'; '.join(repeated)}")
    touched = {S.canon(d) for d in data["dirs"]}
    configs = S.split_config_dirs(root)
    known = {S.canon(d) for d in configs}
    configs.extend(d for d in data["dirs"] if S.canon(d) not in known)
    for conflict in S.link_conflicts(configs):
        if data["choice"] == "import" and S.canon(conflict["dir"]) in touched:
            lines.append(f"refused until fixed: {conflict['path']}: {conflict['status']}")
        else:
            lines.append(f"Claude: leave {conflict['path']} untouched ({conflict['status']})")
    if data["choice"] == "import":
        lines.append(f"Claude: link {', '.join(S.rules_link(d) for d in data['dirs'])} -> {S.link_dir()}")
    else:
        lines.append("Claude: rules remain unlinked")
    for platform in PLATFORMS:
        pr = (rec.get("platforms") or {}).get(platform) or {}
        if pr.get("choice") != "import":
            continue
        if platform == "codex":
            homes = S.codex_homes()
            paths = [S.codex_paths(home)[1] for home in homes]
            lines.append(f"Codex: rewrite {', '.join(paths) if paths else 'recorded imported rules'}")
        else:
            lines.append(f"Antigravity: rewrite imported shared rule files under {S.agy_rules_dir()}")
    if data["index"] and not os.path.lexists(S.personal_store()):
        lines.append(f"initialize {S.personal_store()} if absent")
    lines.append("A failure restores setup.json, rules, imported platform files and the Claude links.")
    return lines


def apply(root):
    S = _setup()
    if not pending(root):
        return
    with S.locked(os.path.join(S.state_root(), "setup.json"), wait=S.LOCK_STALE_S + S.LOCK_WAIT_S):
        _apply_locked(S, root)


def _apply_locked(S, root):
    if not S.split_pending(S.setup_record(), root):
        return
    try:
        data = _prepare(S, root)
    except (OSError, ValueError, SystemExit) as e:
        raise RuntimeError(str(e)) from e
    if data["choice"] == "import":
        conflicts = S.link_conflicts(data["dirs"]) + S.link_conflicts(data["dirs"], "personal")
        if conflicts:
            raise RuntimeError("; ".join(f"{c['path']}: {c['status']}" for c in conflicts))
    bdir = S.backup_files(_backup_paths(S, data))
    links, rule_dirs = _link_state(S, data["dirs"]), _rule_dirs(S, data)
    saved_read, saved_write, saved_update = S.setup_record, S.write_record, S.update_record
    record = _record_after(S, data)

    def stage(rec):
        nonlocal record
        record = rec

    # This process holds setup.json's lock (apply): setup's own update_record would wait for it, so updates go to the staged record.
    S.setup_record, S.write_record, S.update_record = lambda: dict(record), stage, lambda change: stage(change(dict(record)))
    try:
        if data["paths"]:
            S.write_set(data["paths"])
        if data["choice"] is None:
            S.copy_rules(data["modules"], data["keep"])
        else:
            result = S.apply(data["cfg"], data["choice"], data["modules"], data["keep"])
            if result.get("conflicts"):
                raise RuntimeError(f"Claude rules conflict: {result['conflicts']}")
        if data["choice"] == "import":
            group = {S.canon(d) for d in S.link_group(data["cfg"])}
            extra = [d for d in data["dirs"] if S.canon(d) not in group]
            if extra:
                S.link_rules(extra)
        if data["index"]:
            S.init_store()
            S.write_if_changed(S.personal_index(), data["index"])
        for platform in PLATFORMS:
            pr = (data["record"].get("platforms") or {}).get(platform) or {}
            if pr.get("choice") != "import":
                continue
            result = S.platform_apply(platform, "import", update_t3=False)
            if result.get("conflicts"):
                raise RuntimeError(f"{platform} rules conflict: {result['conflicts']}")
        if S.pre_split(record) or S.flat_rule_links(root):
            raise RuntimeError("setup.json still records flat rules after the split")
        saved_write(record)
    except BaseException as e:
        try:
            S.restore_files([
                (bdir, lambda: S.restore(bdir)),
                ("Claude links", lambda: _restore_links(S, links)),
                ("rules directories", lambda: _remove_new_rule_dirs(rule_dirs)),
            ])
        except OSError as restore_error:
            raise RuntimeError(f"{e}; rollback failed: {restore_error}; everything else is put back. Close the program that holds the named file, then rerun (backup: {bdir})") from e
        raise RuntimeError(f"{e}; setup.json, rules and imported platform files put back; Claude links restored (backup: {bdir})") from e
    finally:
        S.setup_record, S.write_record, S.update_record = saved_read, saved_write, saved_update
