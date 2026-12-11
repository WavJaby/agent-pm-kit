# SPDX-License-Identifier: MIT
"""0.1.19: hidden notes move from annotated stubs (`.pyi` / `.java` skeletons under docs/.agent/hidden-note/) to `.note` files; notes.py reads only the store.

pending: a stub file under the notes tree. plan: `notes.py migrate-store` dry run.
apply: (1) rename the notes tree aside (one rename) and copy it back as the working tree, (2) expected = `migrate-store --json` (every note the stubs hold), (3) `migrate-store --write`, (4) `query --all` must list exactly the expected notes,
(5) delete the stubs and the directories they leave empty, (6) delete the aside copy. Any failure -> the working tree renamed away and the aside copy renamed back, raise: a restore is two renames, never a copy or a delete that a held file can stop half way.
Windows refuses to rename a directory a process holds open: that stops (1) before anything changed and the error names the path. A restore that cannot finish says `restore incomplete` and lists what is left.
"""
import json, os, shutil, subprocess, sys
from pathlib import Path

VERSION = "0.1.19"
SCOPE = "corpus"
SUMMARY = "Hidden notes: stub files (.pyi / .java skeletons) under docs/.agent/hidden-note/ -> one .note file per annotated source file; the stubs are deleted once the store is verified."
WHILE_PENDING = "notes.py and the hooks see none of the notes still held in stubs: no injection on Read/Edit, no stale report for them; `extract` starts a .note file beside the stub."

NOTES_PY = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools" / "notes.py"
TOOLS = NOTES_PY.parent
NOTES = ("docs", ".agent", "hidden-note")  # _project.NOTES under docs/
STUB_SUFFIXES = (".pyi", ".java")  # the retired tree's two languages


def _tree(root):
    return Path(root).joinpath(*NOTES)


def _stubs(root):
    tree = _tree(root)
    return sorted(p for s in STUB_SUFFIXES for p in tree.rglob(f"*{s}")) if tree.is_dir() else []


def pending(root):
    tree = _tree(root)
    return tree.is_dir() and any(next(tree.rglob(f"*{s}"), None) for s in STUB_SUFFIXES)


def _notes(root, *args):
    uv = shutil.which("uv")
    if uv is None:
        raise RuntimeError("uv not on PATH: notes.py runs through uv")
    r = subprocess.run([uv, "run", str(NOTES_PY), *args], cwd=root, capture_output=True, text=True, encoding="utf-8", stdin=subprocess.DEVNULL)
    if r.returncode:
        raise RuntimeError(f"notes.py {' '.join(args)}: exit {r.returncode}: {(r.stderr or r.stdout).strip()[-600:]}")
    return r.stdout


def plan(root):
    try:
        return _notes(root, "migrate-store").rstrip("\n").splitlines() + [f"then delete {len(_stubs(root))} stub file(s)"]
    except RuntimeError as ex:
        return [f"refuse: {ex}"]


def _verify(root, expected):
    """None when `query --all` (the store, through notes.py's reader) lists exactly the expected notes; else the first difference."""
    got = _notes(root, "query", "--all")
    if not expected:
        return None if got == "no notes\n" else f"store holds notes the stubs did not: {got[:300]}"
    blocks = [f"=== {name} ===\n{text.strip()}\n\n" for name, text in expected.items()]
    missing = [b.split("\n", 1)[0] for b in blocks if b not in got]
    if missing:
        return f"missing from the store: {', '.join(missing[:5])}"
    if len(got) != sum(map(len, blocks)):
        return "the store holds more than the stubs"
    return None


def _tools():
    if str(TOOLS) not in sys.path:
        sys.path.insert(0, str(TOOLS))
    import docs_move, _paths  # docs_move puts the plugin's _paths on sys.path via _project
    return _paths.replace, docs_move.held_hint


def _restore(tree, aside, dropped, replace, hint):
    """The working tree out of the way (rename), the aside copy back (rename), the dropped tree deleted. -> (state, what is left): state 'restored' | 'incomplete'."""
    try:
        if tree.exists():
            replace(tree, dropped, drop_tmp=False)
    except OSError as ex:
        return "incomplete", [f"{tree} still holds the half-migrated tree: {ex}{hint(ex)}", f"the original notes are intact in {aside}: delete {tree}, then rename {aside} to {tree}"]
    try:
        replace(aside, tree, drop_tmp=False)
    except OSError as ex:
        return "incomplete", [f"{aside} (the original notes) not renamed back to {tree}: {ex}{hint(ex)}"] + ([f"the half-migrated tree is in {dropped}"] if dropped.exists() else [])
    if dropped.exists():
        shutil.rmtree(dropped, ignore_errors=True)
        if dropped.exists():
            return "restored", [f"{dropped} (the half-migrated tree) could not be deleted: delete it by hand"]
    return "restored", []


def apply(root):
    root = Path(root).resolve()
    tree = _tree(root)
    replace, hint = _tools()
    aside, dropped = (tree.with_name(f"{tree.name}.{tag}-{VERSION}") for tag in ("before", "failed"))
    for left in (aside, dropped):
        if left.exists():
            raise RuntimeError(f"{left} is left over from an earlier run: check what it holds, delete it, rerun; nothing changed")
    try:
        replace(tree, aside, drop_tmp=False)  # (1) the original leaves in one rename; a Windows hold on anything inside stops here
    except OSError as ex:
        raise RuntimeError(f"cannot move {tree} aside: {ex}{hint(ex)}; nothing changed") from ex
    try:
        shutil.copytree(aside, tree)  # (1)
        expected = json.loads(_notes(root, "migrate-store", "--json"))  # (2)
        _notes(root, "migrate-store", "--write")  # (3)
        err = _verify(root, expected)  # (4)
        if err:
            raise RuntimeError(f"verify failed: {err}")
        for stub in _stubs(root):  # (5)
            stub.unlink()
        for d, _dirs, _files in sorted(os.walk(tree), key=lambda w: -len(w[0])):
            if Path(d) != tree and not os.listdir(d):
                os.rmdir(d)
        err = _verify(root, expected)
        if err:
            raise RuntimeError(f"verify after deleting the stubs failed: {err}")
    except BaseException as ex:
        state, left = _restore(tree, aside, dropped, replace, hint)
        if state == "incomplete":
            raise RuntimeError(f"restore incomplete: {'; '.join(left)}; cause: {ex}{hint(ex)}") from ex
        raise RuntimeError(f"notes tree restored: {ex}{hint(ex)}" + (f"; {'; '.join(left)}" if left else "")) from ex
    shutil.rmtree(aside, ignore_errors=True)  # (6) the migration is done: a leftover copy is only noise, named below
    if aside.exists():
        print(f"warning: {aside} (the pre-migration notes) could not be deleted: delete it by hand", file=sys.stderr)
