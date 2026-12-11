# SPDX-License-Identifier: MIT
"""0.1.19: Claude rules load through <config>/rules/agent-pm-kit (a directory link to the state copy) instead of the @-import block setup wrote into the user's CLAUDE.md.

pending: a known config dir's CLAUDE.md (_paths.config_dirs: ~/.claude, ~/.claude-* with .claude.json, accounts.json dirs) holds <!-- agent-pm-kit:begin --> (a BEGIN without END counts: apply refuses until fixed by hand).
plan: per config dir the block as it stands and the link it becomes (always <state>/rules with every rule file there: per-rule selection is retired, so a block listing fewer names the files it adds); conflicts named.
apply: refuses before any write on a conflict (a real dir or foreign link at rules/agent-pm-kit), a malformed block, or a <state>/rules holding no rule file;
backs up each CLAUDE.md (tools/setup.py backup: `setup.py restore DIR` undoes), removes only the marked block (bytes outside the markers kept; in place, so a CLAUDE.md hard-linked across config dirs stays one file),
links each dir through tools/setup.py link_rules (the one implementation), verifies block gone + link resolving + rule files readable; any failure writes each CLAUDE.md's bytes back in place, undoes the links, raises.
"""
import importlib.util, os

VERSION = "0.1.19"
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


def _loads(S):
    """-> rule names the link will load: every .md of <state>/rules."""
    d = S.installed_dir()
    return sorted(os.path.splitext(n)[0] for n in os.listdir(d) if n.endswith(".md")) if os.path.isdir(d) else []


def _problems(S, found):
    """-> refusal lines; empty = apply may write."""
    out = [f"{os.path.join(cfg, 'CLAUDE.md')}: {err}" for cfg, _, _, err in found if err]
    for c in S.link_conflicts([cfg for cfg, *_ in found]):
        out.append(f"{c['path']}: {c['status']} ({c['target'] or 'not a link'}); {c['detail']}")
    if found and not _loads(S):
        out.append(f"{S.installed_dir()} holds no rule file: run /agent-pm-kit:setup (apply copies them), then rerun")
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
        names = _loads(S)
        lines.append(f"{os.path.join(cfg, 'CLAUDE.md')}: remove the block (text outside it kept):\n{block.rstrip()}")
        lines.append(f"{S.rules_link(cfg)} -> {S.installed_dir()} (loads {', '.join(names)})")
        added = [n for n in names if n not in rules]
        if added:
            lines.append(f"the block lists fewer rules; per-rule selection is retired, so the link also loads: {', '.join(added)}")
    return lines + [f"refused until fixed: {p}" for p in _problems(S, found)]


def apply(root):
    S = _setup()
    found = _found(S, root)
    problems = _problems(S, found)
    if problems:
        raise RuntimeError("; ".join(problems))
    dirs = [cfg for cfg, *_ in found]
    backups = [S.backup(cfg) for cfg in dirs]
    paths = [os.path.join(cfg, "CLAUDE.md") for cfg in dirs]
    orig = {p: S.read_bytes(p) for p in paths}
    try:
        for cfg in dirs:
            S.drop_legacy_block(cfg)  # a shared (hard-linked) CLAUDE.md is already clean on its second dir: no write
        bad = [p for p, cfg in zip(paths, dirs) if S.legacy_block(cfg) is not None]
        if bad:
            raise RuntimeError(f"block still present in {', '.join(bad)}")
        S.link_rules(dirs, target=S.installed_dir())  # this migration predates the audience split
    except Exception as e:
        for p, data in orig.items():
            S.write_if_changed(p, data)  # in place on a hard link: the other config dirs keep sharing the file
        raise RuntimeError(f"{e}; CLAUDE.md put back (backups: {', '.join(backups)})") from e
