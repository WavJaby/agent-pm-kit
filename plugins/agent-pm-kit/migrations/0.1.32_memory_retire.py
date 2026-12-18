# SPDX-License-Identifier: MIT
"""0.1.32: `memory/` retires; its entries move to archive/legacy/memory/ as-is, each homed where its fact decays (the project-docs table "Where a fact goes"): a module decision line, a private rule, a hidden note, the personal store, or archive only.

Guided (KIND = "guided"): the homes are judged by the PM and approved by the manager, skills/setup/references/memory-retire.md; migrate.py `apply` prints its path and changes nothing.
The move is run by that playbook after every home is written: `python -I <this file> <project root> <list.json>`.
pending: docs/.agent/memory/ or docs/.agent/archive/memory/ holds any file (a lone README.md too: it moves with the dir; the decision list is then empty).
plan: one row per entry: status, one_line, code citations and the module doc covering them, linked requests, inbound links, proposed home (playbook rules 1-5).
move: refuses before anything changes unless the list gives every entry a home and every non-archive target exists; then docs_move (inbound links rewritten); no deletion, no ledger write. Changes stay uncommitted in docs/.agent.
"""
import json
import re
import sys
from pathlib import Path

VERSION = "0.1.32"
SCOPE = "corpus"
KIND = "guided"
PLAYBOOK = "skills/setup/references/memory-retire.md"
SUMMARY = "memory/ retires: its entries move to archive/legacy/memory/ as-is, each homed where it decays (module decision line, private rule, hidden note, personal store) or archived. Playbook, approved per project."
WHILE_PENDING = "docs/.agent/memory/ stays a live kind: the docs tools still index it and its entries are not homed."

TOOLS = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"
sys.path.insert(0, str(TOOLS))
from _project import LEDGER, PRIVATE, code_citations, frontmatter, module_of_doc  # noqa: E402  the one definitions: paths, citations, module binding
import docs_move  # noqa: E402  the one mover: references rewritten, all or nothing

MEM = f"{PRIVATE}/memory"
ARC = f"{PRIVATE}/archive/memory"
LEGACY = f"{PRIVATE}/archive/legacy/memory"
HOMES = ("archive", "module", "rule", "note", "personal")


def _files(root, rel):
    """Files under docs/<rel> (recursive); [] when the dir is absent."""
    d = Path(root, "docs", rel)
    return sorted(p for p in d.rglob("*") if p.is_file()) if d.is_dir() else []


def _entries(root):
    """(key, path) of the .md entries under memory/ and archive/memory/; key = docs/.agent-relative. README.md is the index: moved with its dir, never homed."""
    base = Path(root, "docs", PRIVATE)
    return [(p.relative_to(base).as_posix(), p) for rel in (MEM, ARC) for p in _files(root, rel) if p.suffix == ".md" and p.name != "README.md"]


def pending(root):
    return bool(_files(root, MEM) or _files(root, ARC))


def _modules(root):
    """Live module docs under reference/ with a dir: the root README covers everything, so it bounds nothing."""
    out = []
    for p in _files(root, PRIVATE + "/reference"):
        m = module_of_doc(p.relative_to(Path(root, "docs")).as_posix()) if p.suffix == ".md" else None
        if m and m.dir:
            out.append(m)
    return out


def _module_for(modules, paths):
    """The most specific module doc covering every cited path; None when no single module does (or nothing is cited)."""
    if not paths:
        return None
    cover = [m for m in modules if all(m.covers(x) for x in paths)]
    return max(cover, key=lambda m: (len(m.dir), m.stem is not None), default=None)


def _row(root, key, path, modules, ledger, corpus):
    text = path.read_text(encoding="utf-8", errors="ignore")
    fm = frontmatter(text)
    stem = re.escape(path.stem)
    hits = [ln for ln in ledger if re.search(rf"memory/{stem}(?!\w)", ln)]  # ledger rows naming the entry
    reqs = sorted({int(n) for n in re.findall(r"req:(\d+)", "\n".join([text, *hits]))})
    inbound = [p for p, t in corpus if p != path and re.search(rf"memory/{stem}\.md(?!\w)", t)]
    cites = code_citations(text, local=lambda target: (path.parent / target).is_file())  # a corpus file next to the doc is not code
    paths = sorted({c.path for c in cites})
    mod = _module_for(modules, paths)
    if str(fm.get("status", "")) in ("superseded", "unknown") or "! RETRACTED" in text:
        home = "archive"  # rule 1
    elif mod:
        home = f"module docs/{mod.doc}"  # rules 2-3: one decision line in the covering module doc
    elif reqs:
        home = "? rule | module, on the linked request (rule 4)"
    else:
        home = "? rule | personal | note | archive, from the text (rule 5)"
    req = ",".join(f"req:{n}" for n in reqs) or "-"
    one_line = str(fm.get("one_line", ""))[:80]
    return (f"{key} | {fm.get('status', '-')} | {one_line} | cites {len(cites)} ({len(paths)} path) | {req} | "
            f"inbound {len(inbound)} | {home}")


def plan(root):
    root = Path(root)
    entries = _entries(root)
    modules = _modules(root)
    ledger = Path(root, "docs", LEDGER).read_text(encoding="utf-8", errors="ignore").splitlines() if Path(root, "docs", LEDGER).is_file() else []
    corpus = [(p, p.read_text(encoding="utf-8", errors="ignore")) for p in _files(root, "") if p.suffix == ".md"
              and not p.relative_to(Path(root, "docs")).as_posix().startswith((MEM + "/", ARC + "/"))]
    lines = [f"follow {PLAYBOOK} (PM playbook, manager approval per project); the list {{key: {{home, to}}}}, homes: {' | '.join(HOMES)}"]
    lines += [_row(root, key, p, modules, ledger, corpus) for key, p in entries]
    return lines


def apply_list(root, list_path):
    """The move, run by the playbook after the homes are written. Refuses before anything changes unless every entry has a home and every non-archive `to` is a file under the project.
    Then docs_move: each file of memory/ -> archive/legacy/memory/, each file of archive/memory/ -> archive/legacy/memory/archive/ (kept apart, no basename clash); empty dirs removed. -> {moved, references}."""
    root = Path(root)
    homes = json.loads(Path(list_path).read_text(encoding="utf-8"))
    keys = {k for k, _ in _entries(root)}
    problems = [f"{k}: no home" for k in sorted(keys - set(homes))] + [f"{k}: not a memory entry" for k in sorted(set(homes) - keys)]
    for k in sorted(keys & set(homes)):
        home, to = homes[k].get("home"), homes[k].get("to")
        if home not in HOMES:
            problems.append(f"{k}: home {home!r} is not one of {', '.join(HOMES)}")
        elif home != "archive" and not (to and Path(root, to).is_file()):
            problems.append(f"{k}: {home} target {to!r} is not a file under the project")
    if problems:
        raise SystemExit("\n".join(problems))
    pairs = []
    for src, dst in ((MEM, LEGACY), (ARC, f"{LEGACY}/archive")):
        base = Path(root, "docs", src)
        for p in _files(root, src):
            rel = p.relative_to(base).as_posix()
            pairs.append((f"{src}/{rel}", f"{dst}/{rel}"))
    clash = [new for _, new in pairs if Path(root, "docs", new).exists()]
    if clash:
        raise SystemExit("already exist, refusing to overwrite: " + ", ".join(clash))
    refs = docs_move.move(root, pairs, write=True, say=lambda *_: None) if pairs else 0
    for src, dst in pairs:
        if Path(root, "docs", src).exists() or not Path(root, "docs", dst).is_file():
            raise RuntimeError(f"memory retire: {src} -> {dst} is not as expected; docs/.agent holds the partial move (uncommitted): inspect it")
    for base in (MEM, ARC):
        top = Path(root, "docs", base)
        for d in ([*sorted(top.rglob("*"), reverse=True), top] if top.is_dir() else []):
            if d.is_dir() and not any(d.iterdir()):
                d.rmdir()
    return {"moved": len(pairs), "references": refs}


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: python -I 0.1.32_memory_retire.py <project root> <list.json>")
    print(json.dumps(apply_list(sys.argv[1], sys.argv[2])))
