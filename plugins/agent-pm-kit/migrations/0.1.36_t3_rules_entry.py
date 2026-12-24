# SPDX-License-Identifier: MIT
"""0.1.36: setup's entry leaves the config/rules.json of T3 Code's Antigravity instances: T3 links each instance's config/rules to ~/.gemini/config/rules at launch, so the entry names the same rules a second time.

pending: setup.json platforms.antigravity holds a `t3` record ({rules.json path: {created}}), the only proof that setup wrote an entry.
plan: one line per recorded file, then the record.
apply: backs up the files it changes (`setup.py restore DIR` undoes), takes out setup's entry (exactly {"path": <~/.gemini/config/rules>}; every other entry and key stays), deletes a file setup created that holds nothing else, drops the record.
A recorded file that does not parse -> raises, nothing changed: its record is needed once the user fixed it or moved it aside. A failed write puts every file back.
"""
import importlib.util
import json
import os
import sys
from pathlib import Path

VERSION = "0.1.36"
SCOPE = "global"  # root = the home directory; the files come from setup.json
SUMMARY = "Remove setup's rules entry from T3 Code's Antigravity instances (config/rules.json); T3 links the rules directory itself."
WHILE_PENDING = "T3 Code's Antigravity instances list the shared rules directory twice, and `setup.py remove --platform antigravity` refuses."

PLUGIN = Path(__file__).resolve().parent.parent


def _setup():
    spec = importlib.util.spec_from_file_location("apk_setup_for_migration", PLUGIN / "tools" / "setup.py")
    m = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = m
    spec.loader.exec_module(m)
    return m


def _record(s):
    return s.platforms_record().get("antigravity") or {}


def _changes(s):
    """-> ([(rules.json, new bytes | None = delete)], [recorded files that do not parse])."""
    want = s.canon(s.agy_rules_dir())
    ours = lambda e: isinstance(e, dict) and set(e) == {"path"} and isinstance(e["path"], str) and s.canon(e["path"]) == want
    changes, bad = [], []
    for p, row in (_record(s).get("t3") or {}).items():
        raw = s.read_bytes(p)
        if raw is None:
            continue
        try:
            obj = json.loads(raw.decode("utf-8-sig"))
        except ValueError:
            obj = None
        if not isinstance(obj, dict) or not isinstance(obj.get("entries", []), list):
            bad.append(p)
            continue
        kept = [e for e in obj.get("entries", []) if not ours(e)]
        if len(kept) == len(obj.get("entries", [])):
            continue
        obj["entries"] = kept
        gone = row.get("created") and obj == {"entries": []}
        changes.append((p, None if gone else (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode("utf-8")))
    return changes, bad


def pending(root):
    return "t3" in _record(_setup())


def plan(root):
    s = _setup()
    if "t3" not in _record(s):
        return []
    changes, bad = _changes(s)
    lines = [f"delete {p} (setup made it; only setup's entry is in it)" if data is None else f"remove setup's entry from {p} (other entries stay)" for p, data in changes]
    lines += [f"BLOCKED by {p}: not {{\"entries\": [...]}} JSON; fix it or move it aside first" for p in bad]
    return lines + ["drop the T3 record of platforms.antigravity in setup.json"]


def apply(root):
    s = _setup()
    with s.locked(os.path.join(s.state_root(), "setup.json")):
        if "t3" not in _record(s):
            return
        changes, bad = _changes(s)
        if bad:
            raise RuntimeError(f"not {{\"entries\": [...]}} JSON, nothing changed; fix or move aside, then rerun: {', '.join(bad)}")
        bdir = s.backup_files([p for p, _ in changes]) if changes else None
        try:
            s.write_set(changes)
            s.write_record(s.with_platform(s.setup_record(), "antigravity", {k: v for k, v in _record(s).items() if k != "t3"} or None))
            if "t3" in _record(s):
                raise RuntimeError("setup.json still holds the T3 record")
        except BaseException as e:
            if bdir:
                s.restore(bdir)
            raise RuntimeError(f"{e}; rules.json files put back (backup: {bdir})") from e
