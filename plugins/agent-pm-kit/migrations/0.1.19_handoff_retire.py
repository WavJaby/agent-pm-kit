# SPDX-License-Identifier: MIT
"""0.1.19: HANDOFF retires; project state is derived from `State:` lines, the ledger and git (`docs_state.py show`), manager requests are recorded per turn.

Guided (KIND = "guided"): the work is a PM playbook, skills/setup/references/handoff-retire.md, not a script; migrate.py `apply` prints its path and changes nothing.
pending: docs/.agent/HANDOFF.md exists, or docs/.agent/ exists and the ledger holds no `adopt` row (the row `docs_state.py adopt` writes), or 0.1.18
is pending (it creates docs/.agent, so this one follows it: one notice lists both, with the options, instead of a second notice after 0.1.18).
plan: what the probe found, the corpus size as it will be after 0.1.18 (the public entries it moves counted in).
OPTIONS: full now / incremental / later (L11), relayed by the migration notice; the Manager picks.
"""
import importlib.util, os, sys
from pathlib import Path

VERSION = "0.1.19"
SCOPE = "project"
KIND = "guided"
PLAYBOOK = "skills/setup/references/handoff-retire.md"
SUMMARY = "HANDOFF retired: its open frontier moves to `State:` lines, ledger records, memory and plans; `docs_state.py adopt` starts enforcing request recording; HANDOFF.md then moves verbatim to archive/legacy/ once `docs_state.py show` covers the frontier. Playbook, approved per project."
WHILE_PENDING = "the session-start hook injects no project state (`docs_state.py show`) and the Stop hook does not block on an unrecorded manager message; HANDOFF.md, where present, is no longer injected."
# L11 bootstrap choice: the Manager picks one, the PM never picks for them. Steps = the playbook's.
OPTIONS = (
    "a) full now: steps 1-9 in one pass; cost grows with the corpus (plan: its size)",
    "b) incremental: steps 1-6 (HANDOFF frontier) and 8.2 now, then `migration: incremental` in docs/.agent/.project-docs; each later task migrates the legacy docs it touches",
    "c) later: nothing now; not offered again automatically (setup step 2 lists it)",
)

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"))
from _project import LEDGER, PRIVATE, read_ledger  # noqa: E402  the one definition of the paths and the ledger reader

HANDOFF = f"{PRIVATE}/HANDOFF.md"  # the retired file this migration detects; no longer a project-docs constant


def _docs_private():
    """Migration 0.1.18 (the one definition of which public entries move into docs/.agent), loaded from its file: the id is not an identifier."""
    spec = importlib.util.spec_from_file_location("apk_migration_0_1_18_docs_private", Path(__file__).resolve().parent / "0.1.18_docs_private.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _adopted(root):
    return any(r.get("t") == "adopt" for r in read_ledger(Path(root) / "docs" / LEDGER))


def pending(root):
    docs = Path(root) / "docs"
    return (docs / HANDOFF).is_file() or ((docs / PRIVATE).is_dir() and not _adopted(root)) or _docs_private().pending(root)


def plan(root):
    docs = Path(root) / "docs"
    lines = [f"follow {PLAYBOOK} (PM playbook, manager approval per project); the Manager picks one of: " + " | ".join(OPTIONS)]
    d18 = _docs_private()
    before = d18.pending(root)
    # The corpus option a would cost is the one after 0.1.18: docs/.agent plus every public entry it moves (a hybrid layout once sized 1 doc of 1383).
    dirs = [docs / PRIVATE, *(docs / e for e in d18._entries(root))] if before else [docs / PRIVATE]
    mds = [p for d in dirs if d.exists() for p in ([d] if d.is_file() else d.rglob("*.md")) if p.suffix == ".md" and ".git" not in p.parts]
    handoff = next((h for h in (docs / HANDOFF, docs / "HANDOFF.md") if h.is_file()), None) if before else (docs / HANDOFF if (docs / HANDOFF).is_file() else None)
    if before:
        lines.append("runs after 0.1.18_docs_private (pending): apply that first; the sizes below are the corpus after its move")
    if mds:
        kb = lambda n: -(-n // 1024)  # noqa: E731  rounded up: a non-empty file is never "0 KB"
        lines.append(f"corpus size for option a: {len(mds)} docs, {kb(sum(p.stat().st_size for p in mds))} KB under docs/{PRIVATE}"
                     + (f", HANDOFF {kb(handoff.stat().st_size)} KB" if handoff else ""))
    if handoff:
        lines.append(f"docs/{HANDOFF}: classify its open frontier, then move it to archive/legacy/ once `docs_state.py show` covers that")
    if (before or (docs / PRIVATE).is_dir()) and not _adopted(root):
        lines.append(f"docs/{LEDGER}: no `adopt` row: `docs_state.py adopt`")
    return lines
