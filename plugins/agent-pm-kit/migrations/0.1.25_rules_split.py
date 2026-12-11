# SPDX-License-Identifier: MIT
"""0.1.25: move installed rules from the flat state directory into shared/, pm/ and worker/; update Claude links and imported platform rules.

pending: setup.json has installed names without an audience, or a config-links group still points at <state>/rules.
plan: flat files, recorded names, Claude links and imported platform rules as they stand -> audience paths; kept core text stays whole.
apply: backs up all write targets and Claude links, rewrites platform files, then commits setup.json; a failure or interrupted run restores the backup.
"""
import importlib.util, json, os, shutil

VERSION = "0.1.25"
SCOPE = "global"  # root = the home directory
SUMMARY = "Rules: move the flat install into shared/, pm/ and worker/; refresh Claude links, Codex and Antigravity imports."
WHILE_PENDING = "rule updates and setup nudges wait for the migration, including after a decline."

SETUP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "setup.py")
PLATFORMS = ("codex", "antigravity")


def _setup():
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
    old_links = S.flat_rule_links(root)
    cfg, dirs = _config(S, old_links)
    choice = rec.get("choice")
    if old_links:
        choice = "import"  # a live link is authoritative: these rules are currently imported.
    if choice not in (None, "import", "skip"):
        raise ValueError(f"setup.json choice {choice!r}: expected import or skip")
    old_names = {n for n in S.recorded_names(rec) if isinstance(n, str) and "/" not in n}
    old_keep = [n for n in rec.get("keep", []) if isinstance(n, str)] if isinstance(rec.get("keep"), list) else []
    kept = list(dict.fromkeys(_keep_name(S, n) for n in old_keep))
    installed_kept = [n for n in kept if n in wanted]
    paths = []
    moves = []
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
            if target_name in wanted:
                installed_kept.append(target_name)
        if target_name is None and stem in old_names:
            shipped = [n for n in wanted if n.rsplit("/", 1)[-1] == stem]
            edited = all(S.read_bytes(source) != S.read_bytes(S.source_file(n)) for n in shipped)
            moves.append((source, None, edited))
            paths.append((source, None))
            continue
        target = S.installed_path(target_name) if target_name else os.path.join(rules_dir, "shared", relative)
        parent = os.path.dirname(target)
        while parent != rules_dir:
            if os.path.lexists(parent) and (S.is_link(parent) or not os.path.isdir(parent)):
                raise ValueError(f"{parent} is not a regular directory; move it aside, then rerun")
            parent = os.path.dirname(parent)
        data = S.read_bytes(source)
        if os.path.lexists(target):
            if S.is_link(target) or not os.path.isfile(target):
                raise ValueError(f"{target} is not a regular file; move it aside, then rerun")
            if S.read_bytes(target) != data:
                raise ValueError(f"{target} already has different text; move it aside, then rerun")
        paths.extend(((target, data), (source, None)))
        moves.append((source, target, False))
    for name in wanted:
        target = S.installed_path(name)
        if not os.path.lexists(target):
            continue
        if S.is_link(target) or not os.path.isfile(target):
            raise ValueError(f"{target} is not a regular file; move it aside, then rerun")
        if name not in installed_kept and S.read_bytes(target) != S.read_bytes(S.source_file(name)):
            raise ValueError(f"{target} already has different text; move it aside, then rerun")
    installed_kept = [n for n in wanted if n in set(installed_kept)]
    return {
        "record": rec,
        "modules": modules,
        "wanted": wanted,
        "keep": installed_kept,
        "choice": choice,
        "cfg": cfg,
        "dirs": dirs,
        "old_links": old_links,
        "paths": paths,
        "moves": moves,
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
            paths.extend(S.t3_manifest(d) for d in S.t3_instances())
        paths.append(S.personal_index())
    if data["choice"] == "import":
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
            if now_link:
                S.remove_link(path)
            elif os.path.lexists(path):
                raise OSError(f"{path}: cannot restore link over a non-link")
            if not target:
                raise OSError(f"{path}: original link target cannot be resolved")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            S.make_dir_link(target, path)

    S.restore_files((S.rules_link(row[1], row[0]), lambda row=row: restore_one(*row)) for row in before)


def _remove_created_store(S, created):
    if not created:
        return
    store = S.personal_store()
    if _key(store) != _key(os.path.join(S.state_root(), "personal")):
        raise OSError(f"{store}: unexpected personal store path")
    if os.path.isdir(store) and not S.is_link(store):
        shutil.rmtree(store)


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
    if os.path.lexists(S.split_recovery_path()):
        return ["Restore the previous attempt from its backup, then retry the split."]
    try:
        data = _prepare(S, root)
    except (OSError, ValueError, SystemExit) as e:
        return [f"refused until fixed: {e}"]
    rec, wanted = data["record"], data["wanted"]
    choice = data["choice"] or "Claude setup unanswered"
    lines = [f"{os.path.join(S.state_root(), 'setup.json')}: flat installed names -> {', '.join(wanted)}; choice {choice}"]
    for source, target, edited in data["moves"]:
        if target is None:
            detail = "differs from the shipped text, kept in the backup only" if edited else "remove installed flat copy (backed up first)"
            lines.append(f"{source}: {detail}")
        else:
            lines.append(f"{source} -> {target.replace(os.sep, '/')}")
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
    if (data["choice"] == "import" or any((rec.get("platforms") or {}).get(p, {}).get("choice") == "import" for p in PLATFORMS)) and not os.path.lexists(S.personal_store()):
        lines.append(f"initialize {S.personal_store()} if absent")
    lines.append("A failure restores setup.json, rules, imported platform files and the Claude links.")
    return lines


def apply(root):
    S = _setup()
    if not pending(root):
        return
    with S.locked(os.path.join(S.state_root(), "setup.json"), wait=S.LOCK_STALE_S + S.LOCK_WAIT_S):
        _apply_locked(S, root)


def _recover(S, journal):
    backup = journal["backup"]
    S.restore_files([
        (backup, lambda: S.restore(backup)),
        ("Claude links", lambda: _restore_links(S, journal["links"])),
        ("rules directories", lambda: _remove_new_rule_dirs(journal["rule_dirs"])),
        (S.personal_store(), lambda: _remove_created_store(S, not journal["store_existed"])),
    ])
    S.remove_file(S.split_recovery_path())


def _apply_locked(S, root):
    recovery = S.split_recovery_path()
    if os.path.lexists(recovery):
        journal = S.read_json(recovery)
        if not journal:
            raise RuntimeError(f"{recovery}: recovery record unreadable")
        _recover(S, journal)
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
    journal = {"backup": bdir, "links": _link_state(S, data["dirs"]), "rule_dirs": _rule_dirs(S, data),
               "store_existed": os.path.lexists(S.personal_store())}
    S.write_if_changed(recovery, json.dumps(journal).encode("utf-8"))
    saved_read, saved_write = S.setup_record, S.write_record
    record = _record_after(S, data)

    def stage(rec):
        nonlocal record
        record = rec

    S.setup_record, S.write_record = lambda: dict(record), stage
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
            extra = [d for d in data["old_links"] if S.canon(d) not in group]
            if extra:
                S.link_rules(extra)
        if data["choice"] == "import" or any((record.get("platforms") or {}).get(p, {}).get("choice") == "import" for p in PLATFORMS):
            S.init_store()
            import personal
            out, rc = personal.index_update()
            if rc:
                raise RuntimeError(f"cannot regenerate the personal index: {out}")
        for platform in PLATFORMS:
            pr = (data["record"].get("platforms") or {}).get(platform) or {}
            if pr.get("choice") != "import":
                continue
            result = S.platform_apply(platform, "import")
            if result.get("conflicts"):
                raise RuntimeError(f"{platform} rules conflict: {result['conflicts']}")
        if S.pre_split(record) or S.flat_rule_links(root):
            raise RuntimeError("setup.json still records flat rules after the split")
        saved_write(record)
        S.remove_file(recovery)
    except BaseException as e:
        try:
            _recover(S, journal)
        except OSError as restore_error:
            raise RuntimeError(f"{e}; rollback failed: {restore_error}; backup: {bdir}") from e
        raise RuntimeError(f"{e}; setup.json, rules and imported platform files put back; Claude links restored (backup: {bdir})") from e
    finally:
        S.setup_record, S.write_record = saved_read, saved_write
