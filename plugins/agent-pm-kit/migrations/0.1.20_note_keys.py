# SPDX-License-Identifier: MIT
"""0.1.20: one note key form, `<key path>#<symbol>` (the file's own note: the bare path), replaces the dotted `src.a.f`.

`.note` files name symbols below the file only and stay as they are. Rewritten: the keys of `.notes-hashes.json` (tracked: the affirmed digests behind STALE) and of the untracked `.notes-index.json`.
Old -> new is read off the `.note` files, never guessed from the dotted string; a digest of no stored note is dropped, as the next notes.py write would drop it.
pending: either file holds a dotted key. plan: every rename. apply: rewrite, verify; any failure -> both files restored, raise. A rerun is a no-op.
"""
import json
import sys
from pathlib import Path, PurePosixPath

VERSION = "0.1.20"
SCOPE = "project"
SUMMARY = "Hidden-note keys: dotted `src.a.f` -> `src/a.py#f`, the doc citation form (digests and index rewritten; .note files unchanged)."
WHILE_PENDING = "notes.py refuses `stale` and every write (it would drop the old digests), and the read hook shows old dotted keys."

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "skills" / "project-docs" / "tools"))
from _lang import is_note_key, note_key  # noqa: E402  no grammar loads
from _project import NOTES, NOTES_HASHES, NOTES_INDEX, read_doc, write_doc  # noqa: E402


def _dotted(key):
    """The retired identity of a key path: dotted, suffix and leading dots stripped."""
    return ".".join(p.lstrip(".") for p in PurePosixPath(key).with_suffix("").parts)


def _renames(docs):
    """{dotted note key: [note keys]} of every stored note."""
    tree, out = docs / NOTES, {}
    for note in sorted(tree.rglob("*.note")):
        key = note.relative_to(tree).as_posix().removesuffix(".note")
        for line in note.read_text(encoding="utf-8").split("\n"):
            if line.startswith("## "):
                symbol = "" if line[3:].strip() == "<module>" else line[3:].strip()
                old = f"{_dotted(key)}.{symbol}" if symbol else _dotted(key)
                out.setdefault(old, []).append(note_key(key, symbol))
    return out


def _load(path):
    """The JSON object in `path`; absent or unreadable -> {} (nothing to rewrite: notes.py reports a broken file itself)."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _old_digests(hashes):
    return sorted({k for part in ("symbols", "bodies") for k in hashes.get(part, {}) if not is_note_key(k)})


def _old_index(index):
    return [key for key, notes in index.items() if any(n != key and not n.startswith(f"{key}#") for n in notes)]


def pending(root):
    docs = Path(root) / "docs"
    return bool(_old_digests(_load(docs / NOTES_HASHES)) or _old_index(_load(docs / NOTES_INDEX)))


def plan(root):
    docs = Path(root) / "docs"
    renames = _renames(docs)
    lines = [f"{old} -> {', '.join(renames[old])}" if old in renames else f"{old}: digest of no stored note, dropped" for old in _old_digests(_load(docs / NOTES_HASHES))]
    if _old_index(_load(docs / NOTES_INDEX)):
        lines.append(f"docs/{NOTES_INDEX}: keys rewritten")
    return lines


def _new_digests(old, renames):
    out = {}
    for key, digest in old.items():
        for new in renames.get(key) or ([key] if is_note_key(key) else []):
            out[new] = digest
    return out


def _new_index(index):
    out = {}
    for key, notes in index.items():
        dotted = _dotted(key)
        out[key] = {(note_key(key, n[len(dotted) + 1:]) if n == dotted or n.startswith(f"{dotted}.") else n): text for n, text in notes.items()}
    return out


def _write(path, data, **dumps):
    write_doc(path, json.dumps(data, indent=1, **dumps), read_doc(path)[1])


def apply(root):
    docs = Path(root) / "docs"
    hashes, index = docs / NOTES_HASHES, docs / NOTES_INDEX
    before = {p: p.read_bytes() for p in (hashes, index) if p.is_file()}
    renames = _renames(docs)
    try:
        data = _load(hashes)
        if _old_digests(data):
            _write(hashes, {**data, **{part: _new_digests(data.get(part, {}), renames) for part in ("symbols", "bodies")}})
        held = _load(index)
        if _old_index(held):
            _write(index, _new_index(held), ensure_ascii=False)
        if pending(root):
            raise RuntimeError(f"dotted keys left: {', '.join(_old_digests(_load(hashes))[:5]) or 'in the index'}")
    except BaseException as ex:
        for path, raw in before.items():
            path.write_bytes(raw)
        raise RuntimeError(f"digests and index restored: {ex}") from ex
