# SPDX-License-Identifier: MIT
"""0.1.19: hidden notes move from annotated stubs (`.pyi` / `.java` skeletons under docs/.agent/hidden-note/) to `.note` files; notes.py reads only the store.

pending: a stub file under the notes tree. plan: `notes.py migrate-store` dry run.
apply: (1) copy the notes tree aside, (2) expected = `migrate-store --json` (every note the stubs hold), (3) `migrate-store --write`, (4) `query --all` must list exactly the expected notes,
(5) delete the stubs and the directories they leave empty; any failure -> the tree restored from the copy, raise.
"""
import json, os, shutil, subprocess, tempfile
from pathlib import Path

VERSION = "0.1.19"
SCOPE = "project"
SUMMARY = "Hidden notes: stub files (.pyi / .java skeletons) under docs/.agent/hidden-note/ -> one .note file per annotated source file; the stubs are deleted once the store is verified."
WHILE_PENDING = "notes.py and the hooks see none of the notes still held in stubs: no injection on Read/Edit, no stale report for them; `extract` starts a .note file beside the stub."

NOTES_PY = Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools" / "notes.py"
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


def apply(root):
    root = Path(root).resolve()
    tree = _tree(root)
    with tempfile.TemporaryDirectory(prefix="notes-store-") as tmp:
        backup = Path(tmp) / "hidden-note"
        shutil.copytree(tree, backup)  # (1)
        try:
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
            shutil.rmtree(tree, ignore_errors=True)
            shutil.copytree(backup, tree)
            raise RuntimeError(f"notes tree restored: {ex}") from ex
