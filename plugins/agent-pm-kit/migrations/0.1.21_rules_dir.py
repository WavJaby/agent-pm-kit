# SPDX-License-Identifier: MIT
"""0.1.21: Claude rules load through <config>/rules/agent-pm-kit (a directory link to the state copy) instead of the @-import block setup wrote into the user's CLAUDE.md.

pending: a known config dir's CLAUDE.md (_paths.config_dirs: ~/.claude, ~/.claude-* with .claude.json, accounts.json dirs) holds <!-- agent-pm-kit:begin --> (a BEGIN without END counts: apply refuses until fixed by hand).
plan: per config dir the block as it stands and the link it becomes (target <state>/rules when the block lists every rule file there, else <state>/rules-merge with the listed ones); conflicts named.
apply: refuses before any write on a conflict (a real dir or foreign link at rules/agent-pm-kit), a malformed block, or config dirs whose blocks list different rule sets (one rules-merge dir);
backs up each CLAUDE.md (tools/setup.py backup: `setup.py restore DIR` undoes), removes only the marked block (bytes outside the markers kept; in place, so a CLAUDE.md hard-linked across config dirs stays one file),
links each dir through tools/setup.py link_rules (the one implementation), verifies block gone + link resolving + rule files readable; any failure writes each CLAUDE.md's bytes back in place, undoes the links, raises.
"""
import importlib.util, os

VERSION = "0.1.21"
SCOPE = "global"  # root = the home directory
SUMMARY = "Claude rules: the @-import block in CLAUDE.md -> a <config>/rules/agent-pm-kit directory link (junction on Windows); text outside the block kept."
WHILE_PENDING = "the rules still load through the old block; setup compare and apply refuse until it runs."

SETUP = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "setup.py")


def _setup():
    spec = importlib.util.spec_from_file_location("apk_setup_for_migration", SETUP)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _found(S, root):
    """-> [(cfg, block text | None, rules listed | None, error | None)] for every config dir whose CLAUDE.md holds the block."""
    out = []
    for cfg in S.config_dirs(root):
        try:
            block = S.legacy_block(cfg)
        except ValueError as e:
            out.append((cfg, None, None, str(e)))
            continue
        if block is not None:
            out.append((cfg, block, S.block_rules(block), None))
    return out


def _target(S, rules):
    """-> (rule names that will load, link target dir): listed names the state copy still has; every one of them -> <state>/rules, else rules-merge."""
    allr, merge = S.rule_targets()
    have = sorted(os.path.splitext(n)[0] for n in os.listdir(allr) if n.endswith(".md")) if os.path.isdir(allr) else []
    names = sorted(r for r in set(rules) if r in have)
    return names, (allr if names == have else merge)


def _problems(S, found):
    """-> refusal lines; empty = apply may write."""
    out = [f"{os.path.join(cfg, 'CLAUDE.md')}: {err}" for cfg, _, _, err in found if err]
    for c in S.link_conflicts([cfg for cfg, *_ in found]):
        out.append(f"{c['path']}: {c['status']} ({c['target'] or 'not a link'}); {c['detail']}")
    sets = {tuple(_target(S, r)[0]) for _, b, r, err in found if not err}
    if len(sets) > 1:
        out.append(f"config dirs import different rule sets {sorted(sets)}: one rules-merge dir holds one set; make the blocks list the same rules, then rerun")
    if any(not s for s in sets):
        out.append(f"{S.rule_targets()[0]} holds none of the listed rule files: run /agent-pm-kit:setup (apply copies them), then rerun")
    return out


def pending(root):
    return bool(_found(_setup(), root))


def plan(root):
    S = _setup()
    found = _found(S, root)
    lines = []
    for cfg, block, rules, err in found:
        if err:
            continue
        names, target = _target(S, rules)
        lines.append(f"{os.path.join(cfg, 'CLAUDE.md')}: remove the block (text outside it kept):\n{block.rstrip()}")
        lines.append(f"{S.rules_link(cfg)} -> {target} (loads {', '.join(names)})")
    return lines + [f"refused until fixed: {p}" for p in _problems(S, found)]


def apply(root):
    S = _setup()
    found = _found(S, root)
    problems = _problems(S, found)
    if problems:
        raise RuntimeError("; ".join(problems))
    dirs = [cfg for cfg, *_ in found]
    names, _ = _target(S, found[0][2])
    backups = [S.backup(cfg) for cfg in dirs]
    paths = [os.path.join(cfg, "CLAUDE.md") for cfg in dirs]
    orig = {p: S.read_bytes(p) for p in paths}
    try:
        for cfg in dirs:
            S.drop_legacy_block(cfg)  # a shared (hard-linked) CLAUDE.md is already clean on its second dir: no write
        bad = [p for p, cfg in zip(paths, dirs) if S.legacy_block(cfg) is not None]
        if bad:
            raise RuntimeError(f"block still present in {', '.join(bad)}")
        S.link_rules(dirs, names)  # verifies each link itself; undoes its own links on failure
    except Exception as e:
        for p, data in orig.items():
            S.write_if_changed(p, data)  # in place on a hard link: the other config dirs keep sharing the file
        raise RuntimeError(f"{e}; CLAUDE.md put back (backups: {', '.join(backups)})") from e
