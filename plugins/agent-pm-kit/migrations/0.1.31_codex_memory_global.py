# SPDX-License-Identifier: MIT
"""0.1.31: Codex memory off is global (each Codex home's config.toml), not a project file plus a trust entry; the Antigravity memory rule names both native mechanisms.

pending: setup.json records the old project-layer writes (platforms.memory-codex, memory-codex-trust), or a recorded Antigravity rule file still holds the old one-mechanism text.
plan: each recorded project `.codex/config.toml` still holding what setup wrote is removed (it may be tracked in that repo: the deletion is left uncommitted); the old records are dropped, trust entries in Codex homes stay (inert, the user's file); each recorded rule file still holding the old text gets the new text.
apply: per file, only while it still holds the bytes setup wrote; a file the user changed is kept. A failure restores the files it changed and the records, then raises. Codex memory itself is switched off by `setup.py memory off --platform codex` (asks the user), never here.
"""
import importlib.util
import os
import sys
from pathlib import Path

VERSION = "0.1.31"
SCOPE = "global"  # root = the home directory; the files come from setup.json, every project setup touched
SUMMARY = "Codex memory off moves to each home's global config.toml (project .codex/config.toml and trust entry retired); the Antigravity memory rule names Knowledge Items and the native memory."
WHILE_PENDING = "a recorded project keeps its old Codex project-layer file and the one-mechanism Antigravity rule until it runs."

PLUGIN = Path(__file__).resolve().parent.parent
OLD_AGY_RULE = (b"---\ntrigger: always_on\n---\n\n"
                b"Do not store facts about this project in Knowledge Items: they live in docs/.agent of this project, where every platform's agent reads them.\n")
OLD_KEYS = ("memory-codex", "memory-codex-trust")


def _setup():
    spec = importlib.util.spec_from_file_location("apk_setup_for_migration", PLUGIN / "tools" / "setup.py")
    m = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = m
    spec.loader.exec_module(m)
    return m


def _todo(s):
    """-> (project files to restore, rule files to rewrite): only where the file still holds what setup wrote."""
    rec = s.platforms_record()
    files = [(p, r) for p, r in (rec.get("memory-codex") or {}).items() if s.sha(s.read_bytes(p)) == r["now"]]
    rules = [p for p in (rec.get("memory-antigravity") or {}) if s.read_bytes(p) == OLD_AGY_RULE]
    return files, rules


def pending(root):
    s = _setup()
    rec = s.platforms_record()
    return any(k in rec for k in OLD_KEYS) or bool(_todo(s)[1])


def plan(root):
    s = _setup()
    files, rules = _todo(s)
    rec = s.platforms_record()
    lines = [f"remove {p} (Codex project layer written by setup)" if r["was"] is None else f"restore {p} (before setup's Codex memory keys)" for p, r in files]
    lines += [f"drop the record of {p} (changed since setup wrote it: kept)" for p, r in (rec.get("memory-codex") or {}).items() if (p, r) not in files]
    lines += [f"keep the trust entries of memory-codex-trust in {p} (inert, in your Codex config)" for p in (rec.get("memory-codex-trust") or {})]
    lines += [f"rewrite {p}: the rule names Knowledge Items and the native memory" for p in rules]
    return lines


def apply(root):
    s = _setup()
    files, rules = _todo(s)
    saved = {k: s.platforms_record().get(k) for k in (*OLD_KEYS, "memory-antigravity")}
    before = {p: s.read_bytes(p) for p, _ in files}
    before.update({p: s.read_bytes(p) for p in rules})
    try:
        for p, r in files:
            if r["was"] is None:
                os.remove(p)
                try:
                    os.rmdir(os.path.dirname(p))  # the .codex dir setup made, when empty
                except OSError:
                    pass
            else:
                s.write_if_changed(p, r["was"].encode("utf-8"))
        for p in rules:
            s.record_write("memory-antigravity", p, s.AGY_MEMORY_RULE)
        for k in OLD_KEYS:
            s.save_platform(k, None)
        if any(s.read_bytes(p) == OLD_AGY_RULE for p in rules) or any(k in s.platforms_record() for k in OLD_KEYS):
            raise RuntimeError("codex memory migration: state not as expected after apply")
    except BaseException:
        for p, data in before.items():
            if data is None:
                if os.path.exists(p):
                    os.remove(p)
            else:
                s.write_bytes(p, data)
        for k, v in saved.items():
            s.save_platform(k, v)
        raise
