# SPDX-License-Identifier: MIT
"""0.1.25: move installed rules from the flat state directory into shared/, pm/ and worker/; update Claude links and imported platform rules.

pending: setup.json has installed names without an audience, or a config-links group still points at <state>/rules.
plan: flat files, recorded names, Claude links and imported platform rules as they stand -> audience paths; kept core text stays whole.
apply: backs up setup.json, <state>/rules/** and imported platform targets; moves kept and added files, removes installed flat copies,
rewrites the record, then calls setup.apply and setup.platform_apply; a failure restores the backup and every Claude link target.
"""
import importlib.util, os, shutil

VERSION = "0.1.25"
SCOPE = "global"  # root = the home directory
SUMMARY = "Rules: move the flat install into shared/, pm/ and worker/; refresh Claude links, Codex and Antigravity imports."
WHILE_PENDING = "the existing flat rules continue to load; setup compare and apply refuse until migration 0.1.25_rules_split runs."

SETUP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "setup.py")
PLATFORMS = ("codex", "antigravity")


def _setup():
    spec = importlib.util.spec_from_file_location("apk_setup_for_rules_split", SETUP)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _key(path):
    return os.path.normcase(os.path.abspath(path))


def _config_dirs(S, root):
    dirs = S.config_dirs(root)
    links = S.read_json(os.path.join(S.state_root(), "config-links.json"))
    if isinstance(links, dict):
        dirs.extend(p for p in [links.get("primary"), *(links.get("mirrors") or [])] if isinstance(p, str))
    out, seen = [], set()
    for d in dirs:
        key = S.canon(d)
        if key not in seen:
            seen.add(key)
            out.append(d)
    return out


def _legacy_links(S, root):
    old = _key(S.installed_dir())
    return [cfg for cfg in _config_dirs(S, root) if S.link_target(S.rules_link(cfg)) == old]


def pending(root):
    S = _setup()
    rec = S.setup_record()
    if S.pre_modules(rec):  # 0.1.19_rules_modules owns the earlier flat record.
        return False
    return S.pre_split(rec) or bool(_legacy_links(S, root))


def _config(S, root):
    old = _legacy_links(S, root)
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
    cfg, dirs = _config(S, root)
    old_links = _legacy_links(S, root)
    choice = rec.get("choice")
    if old_links:
        choice = "import"  # a live link is authoritative: these rules are currently imported.
    if choice not in ("import", "skip"):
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
    flat = sorted(os.path.join(rules_dir, n) for n in os.listdir(rules_dir) if n.endswith(".md")) if os.path.isdir(rules_dir) else []
    for source in flat:
        stem = os.path.basename(source)[:-3]
        if S.is_link(source) or not os.path.isfile(source):
            raise ValueError(f"{source} is not a regular file; move it aside, then rerun")
        if stem in old_names:
            target_name = _keep_name(S, stem) if stem in old_keep else None
        else:
            target_name = f"shared/{stem}"
            if target_name in wanted:
                installed_kept.append(target_name)
        if target_name is None:
            moves.append((source, None))
            paths.append((source, None))
            continue
        target = S.installed_path(target_name)
        data = S.read_bytes(source)
        if os.path.lexists(target):
            if S.is_link(target) or not os.path.isfile(target):
                raise ValueError(f"{target} is not a regular file; move it aside, then rerun")
            if S.read_bytes(target) != data:
                raise ValueError(f"{target} already has different text; move it aside, then rerun")
        paths.extend(((target, data), (source, None)))
        moves.append((source, target_name))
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
        "flat": flat,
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
    rec["rules"] = data["wanted"] if data["choice"] == "import" else "declined"
    rec["modules"] = data["modules"]
    rec["offered"] = list(S.manifest())
    if data["keep"]:
        rec["keep"] = data["keep"]
    else:
        rec.pop("keep", None)
    return rec


def _backup_paths(S, data):
    paths = []
    rules = S.installed_dir()
    for base, dirs, files in os.walk(rules):
        dirs[:] = [d for d in dirs if not S.is_link(os.path.join(base, d))]
        for name in files:
            path = os.path.join(base, name)
            if not S.is_link(path):
                paths.append(path)
    paths.extend(S.installed_path(name) for name in data["wanted"])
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
    return {(kind, d): (S.is_link(S.rules_link(d, kind)), os.path.lexists(S.rules_link(d, kind)), S.link_target(S.rules_link(d, kind)), os.path.isdir(os.path.dirname(S.rules_link(d, kind))))
            for kind in ("rules", "personal") for d in dirs}


def _restore_links(S, before):
    for (kind, d), (was_link, existed, target, parent_existed) in before.items():
        path = S.rules_link(d, kind)
        now_link = S.is_link(path)
        now_target = S.link_target(path) if now_link else None
        if was_link and now_link and now_target == target:
            continue
        if not was_link and (not existed or not now_link):
            if now_link:
                S.remove_link(path)
            if not parent_existed and os.path.isdir(os.path.dirname(path)) and not os.listdir(os.path.dirname(path)):
                os.rmdir(os.path.dirname(path))
            continue
        if was_link:
            if now_link:
                S.remove_link(path)
            elif os.path.lexists(path):
                raise OSError(f"{path}: cannot restore link over a non-link")
            if not target:
                raise OSError(f"{path}: original link target cannot be resolved")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            S.make_dir_link(target, path)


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
    dirs.update(os.path.dirname(path) for path, _ in data["paths"] if os.path.dirname(path) != root)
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
    lines = [f"{os.path.join(S.state_root(), 'setup.json')}: flat installed names -> {', '.join(wanted)}; choice {data['choice']}"]
    for source, target_name in data["moves"]:
        if target_name is None:
            lines.append(f"{source}: remove installed flat copy (backed up first)")
        else:
            lines.append(f"{source} -> {S.installed_dir()}/{target_name}.md")
    for old in (rec.get("keep") or []):
        if not isinstance(old, str) or "/" in old:
            continue
        target = _keep_name(S, old)
        repeated = _repeated_lines(S, old, target)
        if repeated:
            lines.append(f"kept {old}.md stays whole at {target}.md; repeated beside it: {'; '.join(repeated)}")
    touched = {S.canon(d) for d in data["dirs"]}
    configs = _config_dirs(S, root)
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
    try:
        data = _prepare(S, root)
    except (OSError, ValueError, SystemExit) as e:
        raise RuntimeError(str(e)) from e
    if data["choice"] == "import":
        conflicts = S.link_conflicts(data["dirs"])
        if conflicts:
            raise RuntimeError("; ".join(f"{c['path']}: {c['status']}" for c in conflicts))
    before = _link_state(S, data["dirs"])
    rule_dirs_before = _rule_dirs(S, data)
    store_created = [False]
    store_existed = os.path.lexists(S.personal_store())
    init_store = S.init_store
    def tracked_init_store():
        try:
            created = init_store()
        except BaseException:
            store_created[0] = not store_existed and os.path.lexists(S.personal_store())
            raise
        store_created[0] = store_created[0] or created
        return created
    S.init_store = tracked_init_store
    bdir = S.backup_files(_backup_paths(S, data))
    try:
        if data["paths"]:
            S.write_set(data["paths"])
        S.write_record(_record_after(S, data))
        result = S.apply(data["cfg"], data["choice"], data["modules"], data["keep"])
        if result.get("conflicts"):
            raise RuntimeError(f"Claude rules conflict: {result['conflicts']}")
        if data["choice"] == "import":
            group = {S.canon(d) for d in S.link_group(data["cfg"])}
            extra = [d for d in data["old_links"] if S.canon(d) not in group]
            if extra:
                S.link_rules(extra)
        for platform in PLATFORMS:
            pr = (data["record"].get("platforms") or {}).get(platform) or {}
            if pr.get("choice") != "import":
                continue
            result = S.platform_apply(platform, "import")
            if result.get("conflicts"):
                raise RuntimeError(f"{platform} rules conflict: {result['conflicts']}")
            if result.get("present") is False:
                updated = S.platforms_record().get(platform) or {}
                S.save_platform(platform, {**updated, "rules": data["wanted"]})
        if S.pre_split(S.setup_record()):
            raise RuntimeError("setup.json still records flat rules after the split")
    except BaseException as e:
        try:
            S.restore(bdir)
            _restore_links(S, before)
            _remove_new_rule_dirs(rule_dirs_before)
            _remove_created_store(S, store_created[0])
        except BaseException as restore_error:
            raise RuntimeError(f"{e}; rollback failed: {restore_error}; backup: {bdir}") from e
        raise RuntimeError(f"{e}; setup.json, rules and imported platform files put back; Claude links restored (backup: {bdir})") from e
