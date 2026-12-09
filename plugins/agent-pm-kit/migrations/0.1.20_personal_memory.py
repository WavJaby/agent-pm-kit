# SPDX-License-Identifier: MIT
"""0.1.20: platform memory (Claude Code auto-memory) moves into its homes: cross-project facts -> the personal store, project facts -> that project's docs/.agent/memory/.

Guided (KIND = "guided"): classifying each entry is the PM's judgement and the manager sees one table before any write; playbook skills/setup/references/personal-migration.md.
The writes are `tools/personal.py migrate apply FILE` (FILE = that classification); it never guesses a home.
pending: `personal.py migrate plan` lists an entry its ledger (<store>/migrated.json) does not. plan: the counts and the table rows.
"""
import importlib.util
from pathlib import Path

VERSION = "0.1.20"
SCOPE = "global"
KIND = "guided"
PLAYBOOK = "skills/setup/references/personal-migration.md"
SUMMARY = "Platform memory (every <config>/projects/*/memory/*.md) is classified once into the personal store or the project's docs/.agent/memory/; the manager sees the table first, the sources stay for setup's `memory delete`."
WHILE_PENDING = "facts saved in Claude Code auto-memory load only on that platform, for that project and config dir; the personal index does not list them."
OPTIONS = (
    "a) migrate now: the PM classifies every listed entry, shows the table, writes on a yes",
    "b) later: nothing now; declined: run `migrate.py decline` (setup step 2 lists it)",
)


def _personal():
    spec = importlib.util.spec_from_file_location("apk_personal", Path(__file__).resolve().parent.parent / "tools" / "personal.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def pending(root):
    return _personal().migrate_plan(root)["counts"]["pending"] > 0


def plan(root):
    p = _personal().migrate_plan(root)
    c = p["counts"]
    lines = [f"follow {PLAYBOOK}; the Manager picks one of: " + " | ".join(OPTIONS),
             f"{c['pending']} pending of {c['unique']} unique entries ({c['files']} files); proposed: {c['proposed_store']} store ({c['proposed_tool']} as tool), {c['proposed_project']} project docs"]
    return lines + [f"{e['hash']} {e['project']}/{e['name']} [{e['type']}] -> {e['proposed']['home']}{' ' + e['proposed']['type'] if e['proposed']['type'] else ''}: {e['description']}" for e in p["entries"]]
