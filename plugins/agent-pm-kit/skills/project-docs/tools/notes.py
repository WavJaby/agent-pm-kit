#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23", "tree-sitter-rust==0.24.*", "tree-sitter-c==0.24.*", "tree-sitter-javascript>=0.23", "tree-sitter-typescript>=0.23"]
# ///
# tree-sitter core capped at <0.26: under core 0.26.0 a node returned by child_by_field_name points at freed memory, so reading `.text` on it faults the interpreter (0xC0000005) instead of raising -- `parse` dies on any file holding a class body, and the caller sees a segfault with no traceback.
# tree-sitter-java is built against the older ABI and 0.23.5 is its latest release, so the cap lifts only when a grammar built for 0.26 ships. 0.24.0 and 0.25.2 both parse this repo's Java clean.
# tree-sitter-rust 0.24.x is the series measured against core 0.25.2 (841 files, 2 with ERROR ranges); re-run the corpus gate on a bump, a newer grammar may read `safe fn` or cxx `type X;`.
"""Hidden engineering notes kept out of the source, one `.note` file per annotated source file.

Source comments stay for human readers: relationships, flow, architecture, purpose.
Everything written for the agent -- experiment data, traps, measurements, "tried this, it did not work" -- lives under `docs/.agent/hidden-note/`, which is gitignored and ships nowhere.

**One core, one backend per language.** This file knows symbols, keys, digests and reports; how a language spells a definition or a doc block is a `Backend` in `_lang_<language>.py` (`_lang.py` is the contract). A backend's `parse` names the symbols a note can be filed under.

**The tree mirrors the repository, not one package.** The notes of `src/resonforge/audio/buffer.py` are at `docs/.agent/hidden-note/src/resonforge/audio/buffer.py.note`, of `.agents/skills/query/run.py` at `docs/.agent/hidden-note/.agents/skills/query/run.py.note` -- dot intact -- and of `src/main/java/com/x/Foo.java` at `docs/.agent/hidden-note/src/main/java/com/x/Foo.java.note`.
A file's key path is that repo-relative path. A note is keyed `<key path>#<symbol>`, the file's own note by the bare key path: the grammar of a doc's code citation (`_lang.note_key`).

**Project and code root.** The project (`PROJECT`) owns the corpus and the notes tree. Its code root (`CODE`, `docs/.agent/.code-root`, else the project itself) is the checkout the corpus cites -- a repository elsewhere, possibly on a WSL share.
Files of the code root's checkouts, primary or worktree (a `.code-root` other than the project), are keyed under the reserved prefix `@code/`: `src/main/java/com/x/Foo.java` of the code root has its notes at `docs/.agent/hidden-note/@code/src/main/java/com/x/Foo.java.note`, key path `@code/src/main/java/com/x/Foo.java`. Every other file keeps its project-relative key, a worktree of the project included. The rule is `_project.index_key`, the hooks' rule (`indexKey` in lib/paths.ts). A project file or directory named `@code` is refused.
`extract` and `pending` started in a linked worktree (of the project or its code root) read that worktree alone: its markers, its staged set. So the commit gate judges the commit being made.
`--checkout DIR` (extract, pending) reads markers from a worktree of the code root instead of its primary checkout. Every other command, `stale` included, judges the primary checkout only.

**Index.** `.notes-index.json` (what the read hook serves) is untracked: any command rebuilds it when it is missing or older than the newest `.note`.

Notes are keyed by *qualified name*, never line number: a note must not follow the formatting. A symbol that disappears leaves its note in place, reported LOST by `stale` -- a renamed symbol nearly always still wants its note, so re-homing it is a decision, not a cleanup.

**`.note` file.** A `## <symbol>` heading (the part of the key after `#`, `<module>` for the file's own note) and the note text under it, symbols in source order, ones the source no longer has last. A note line that would read as a heading is written with a leading backslash. Only notes are stored: no signatures, so branches that disagree on code never conflict here.

  extract        move `@@` markers from source doc blocks into the store  (read-only unless --write)
  stale          notes whose code moved, lost or stranded                  (read-only)
  query          read notes back                                           (read-only)
  migrate-store  one-time conversion of the retired stub tree              (read-only unless --write)

Default: read-only
"""

from __future__ import annotations

import argparse
import functools
import hashlib
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from _lang import MODULE, Backend, Cut, Symbol, backend_for, backends, grammar_problem, is_note_key, note_key, source_suffixes
from _project import CODE_PREFIX, NOTES as NOTES_REL, NOTES_HASHES, NOTES_INDEX, canon_path, code_files, code_key, code_root, git, git_checkout, index_key, linked_worktree, repo_root, same_repo, write_doc

PROJECT = repo_root()  # the corpus root: docs/ and the notes tree live here
CODE = code_root(PROJECT, None)  # the code checkout the corpus cites; the project itself without .code-root
CHECKOUT = CODE  # the code checkout read: --checkout or the cwd's worktree (extract, pending), else CODE. Every other command judges the primary checkout only
LOCAL: Path | None = None  # linked worktree an extract / pending run was started in: the one tree it scans
NOTES = PROJECT / "docs" / NOTES_REL
SOURCE_SUFFIXES = source_suffixes()


def _same(a: Path, b: Path) -> bool:
    return canon_path(a) == canon_path(b)


@dataclass(frozen=True)
class _Mod:
    """One annotatable source file: where it lives, which language reads it. Its key path (`_key`) is the registry's key and its place in the notes tree.

    `root`: the checkout it was found in. `overlay`: a tree underneath a worktree run, present so the index keeps the notes of files the worktree lacks; never scanned for markers.
    """

    source: Path
    backend: Backend
    root: Path
    overlay: bool = False


def _key(path: Path) -> str:
    """Index key of a source file: `_project.index_key`, the hooks' rule. A file no rule places stops the run: its notes would be filed where no hook looks."""
    found = index_key(PROJECT, path)
    if not isinstance(found, dict):
        raise SystemExit(f"{path}: no notes key ({found}): neither a checkout of the project nor of its code root")
    return found["key"]


def _file(name: str) -> str:
    """Key path of a note key."""
    return name.partition("#")[0]


def _top(key: str) -> str:
    """The tree a key path sits in: its first part, and under `@code` the first part below it -- `@code` alone would be the whole code root."""
    parts = key.split("/")
    return "/".join(parts[:2] if parts[0] == CODE_PREFIX else parts[:1])


def _walks(checkout: Path) -> list[tuple[Path, bool]]:
    """(root, overlay) of every tree a run reads, later ones winning. overlay: underneath, for the index only -- never scanned for markers or staged files.

    Started in a linked worktree (`LOCAL`): that tree alone is scanned. Else: the project and `checkout`, the code root's primary underneath when `checkout` is another one.
    """
    roots = [PROJECT]
    for tree in (CODE, checkout, LOCAL):
        if tree is not None and not any(_same(tree, r) for r in roots):
            roots.append(tree)
    if LOCAL is not None:
        return [(r, not _same(r, LOCAL)) for r in roots]
    return [(r, _same(r, CODE) and not _same(checkout, CODE)) for r in roots]


def _from_cwd() -> None:
    """extract / pending without --checkout, started in a linked worktree of the code root or of the project: read that worktree."""
    global CHECKOUT, LOCAL
    worktree = linked_worktree()
    if worktree is None:
        return
    if same_repo(worktree, CODE):
        CHECKOUT = LOCAL = worktree
    elif same_repo(worktree, PROJECT):
        LOCAL = worktree


def _check_checkout(checkout: Path) -> None:
    """`--checkout` must be the code root or a worktree of it: one probe file through `code_key`, which reads the gitdirs."""
    if _same(checkout, CODE):
        return
    probe = next(iter(code_files(checkout, suffixes=SOURCE_SUFFIXES)), None)
    if probe is None:
        raise SystemExit(f"--checkout {checkout}: no source files, so it cannot be told from a foreign checkout")
    found = code_key(PROJECT, probe)
    if not isinstance(found, dict) or not _same(found["checkout"], checkout):
        raise SystemExit(f"--checkout {checkout}: not a worktree of the code root {CODE} ({found if isinstance(found, str) else 'a checkout inside another'})")


def _backend(path: Path) -> Backend:
    """Backend of a source suffix. Grammar missing -> refuse the run: a registry without that language reads its notes STRANDED, drops them from the index and prunes their digests."""
    backend = backend_for(path)
    if backend is None:
        raise SystemExit(f"{path}: its grammar does not import ({grammar_problem(path)}); nothing is read or written without it. Run notes.py through `uv run`.")
    return backend


@functools.cache
def _walk_roots(checkout: Path) -> tuple[tuple[Path, bool, tuple[Path, ...], bool], ...]:
    """Per walk tree in `_walks(checkout)`: (root, overlay, inner_roots, is_code_tree). Validates code-root dirs once."""
    walks = _walks(checkout)
    separate_code = not _same(CODE, PROJECT)
    out = []
    for root, overlay in walks:
        if len(walks) > 1 and not root.is_dir():
            raise SystemExit(f"{root} is not a directory (docs/.agent/.code-root names the code root)")
        inner = tuple(r for r, _o in walks if r != root and r.is_relative_to(root))  # a code root nested in the project is swept by its own walk
        is_code_tree = separate_code and (_same(root, CODE) or _same(root, checkout))
        out.append((root, overlay, inner, is_code_tree))
    return tuple(out)


@functools.cache
def _resolve_key(key: str, checkout: Path) -> _Mod | None:
    """Resolve one note key path directly to its `_Mod` (inverse of `_key`), without walking the repo. Later trees in `_walks(checkout)` win."""
    is_code_key = key.startswith(f"{CODE_PREFIX}/")
    rel = key.removeprefix(f"{CODE_PREFIX}/") if is_code_key else key
    if not rel or not rel.endswith(SOURCE_SUFFIXES):
        return None
    for root, overlay, inner, is_code_tree in reversed(_walk_roots(checkout)):
        if is_code_key != is_code_tree:
            continue
        path = root / rel
        if any(path.is_relative_to(r) for r in inner):
            continue
        if not path.is_file():
            continue
        backend = _backend(path)
        if backend.skip(path):
            continue
        return _Mod(path, backend, root, overlay)
    return None


def _resolve(key: str) -> _Mod | None:
    return _resolve_key(key, CHECKOUT)


@functools.cache
def _registry(checkout: Path) -> dict[str, _Mod]:
    """Every annotatable file by key path, for a run whose code files are read from `checkout`. Later trees win: the checkout over the primary underneath it."""
    walks = _walk_roots(checkout)
    out: dict[str, _Mod] = {}
    for root, overlay, inner, _is_code_tree in walks:
        check_prefix = len(walks) > 1 and _same(root, PROJECT)
        for path in code_files(root, suffixes=SOURCE_SUFFIXES):
            if any(path.is_relative_to(r) for r in inner):
                continue
            backend = _backend(path)
            if backend.skip(path):
                continue
            key = _key(path)
            if check_prefix and key.split("/", 1)[0] == CODE_PREFIX:
                raise SystemExit(f"{path}: a project file or directory named '{CODE_PREFIX}' collides with the code root's key prefix; rename it")
            out[key] = _Mod(path, backend, root, overlay)
    return out


def _reg() -> dict[str, _Mod]:
    return _registry(CHECKOUT)


NOTE_SUFFIX = ".note"


@functools.cache
def _note_paths() -> dict[str, Path]:
    """Every `.note` file in the tree by the key path it names, source present or not.

    A renamed-away file is not in the registry, but its notes are exactly what `stale`, `renames` and `rehome` have to find.
    """
    files = sorted(NOTES.rglob(f"*{NOTE_SUFFIX}")) if NOTES.is_dir() else []
    return {p.relative_to(NOTES).as_posix().removesuffix(NOTE_SUFFIX): p for p in files}


def _store_path(key: str) -> Path:
    """The `.note` file of a source file: its key path, full file name kept, plus `.note` (`src/a.py` -> `src/a.py.note`)."""
    return NOTES / (key + NOTE_SUFFIX)


def _default_package() -> str | None:
    """The `--package` default: the first backend with an unambiguous answer, in registration order.

    Whole-repo runs are rarely what you want -- annotate a subtree at a time -- but guessing wrong is worse than not guessing, so ambiguity leaves --package required.
    The project's own tree only: a code root's files are `@code/<path>` and are always named, since the project and its code root are two trees to choose between.
    """
    return next((p for b in backends().values() if (p := b.default_package(PROJECT))), None)


def _src_path(key: str, checkout: Path) -> Path:
    entry = _resolve_key(key, checkout)
    # A key that resolves to no source file returns a path that cannot exist, keeping every `.exists()` caller working without a second code path.
    return entry.source if entry else PROJECT / "\0nonexistent"


def _read(path: Path) -> str:
    # `newline=""`: the text keeps its own line endings, so a strip can write them back unchanged instead of turning a CRLF file into a whole-file diff.
    with path.open(encoding="utf-8", errors="ignore", newline="") as f:
        return f.read()


def _parse(backend: Backend, path: Path, key: str) -> dict[str, Symbol]:
    """Symbols of one file by note key."""
    return {note_key(key, symbol): s for symbol, s in backend.parse(_read(path)).items()}


def _load_src(key: str) -> dict[str, Symbol]:
    entry = _resolve(key)
    assert entry is not None
    return _parse(entry.backend, entry.source, key)


def _modules(prefix: str) -> list[str]:
    """Key paths of every file at or under a path. `scripts` and `src/resonforge/audio` both work."""
    prefix = prefix.rstrip("/")
    return sorted(m for m in _reg() if m == prefix or m.startswith(f"{prefix}/"))


# --- .note store ----------------------------------------------------------------------
#
# Notes without signatures: `## <symbol>` + text, one file per source file, read as {note key: text}.
MODULE_HEADING = "<module>"  # the file's own note; `<` starts no symbol name
# A note line reading as a heading gains one backslash on write and loses it on read; one already escaped gains another, so every text round-trips.
_HEADING_LIKE = re.compile(r"^(\\*## )", re.MULTILINE)
_ESCAPED = re.compile(r"^\\(\\*## )", re.MULTILINE)


def _symbol(name: str) -> str:
    """Heading of a note: the part of its key after `#`."""
    return name.partition("#")[2] or MODULE_HEADING


def _store_order(key: str, notes: dict[str, str]) -> list[str]:
    """Names in source order. One the source no longer has (renamed, file gone) goes last, in the order given."""
    symbols = _load_src(key) if _resolve(key) else {}
    return sorted(notes, key=lambda n: (0, symbols[n].lineno) if n in symbols else (1, 0))


def _parse_store(path: Path, key: str) -> dict[str, str]:
    """Notes one `.note` file holds. Text outside a heading, or a heading twice, is fatal: either would drop a note silently."""
    sections: dict[str, list[str]] = {}
    body: list[str] | None = None
    for line in path.read_text(encoding="utf-8").split("\n"):
        if line.startswith("## "):
            symbol = line[3:].strip()
            name = note_key(key, MODULE if symbol == MODULE_HEADING else symbol)
            if name in sections:
                raise SystemExit(f"{path}: '## {symbol}' appears twice; merge the two by hand")
            body = sections[name] = []
        elif body is not None:
            body.append(line)
        elif line.strip():
            raise SystemExit(f"{path}: text before the first '## ' heading; repair by hand")
    return {name: _ESCAPED.sub(r"\1", "\n".join(lines).strip("\n")) for name, lines in sections.items()}


def _store_read(key: str) -> dict[str, str]:
    """Notes of a source file, {note key: text}; none -> {}."""
    path = _store_path(key)
    return _parse_store(path, key) if path.exists() else {}


def _store_write(key: str, notes: dict[str, str]) -> None:
    """Replace a source file's `.note` file and read it back; no notes, no file.

    The read-back is the write's own check: every caller drops the only other copy of a note (a stripped marker, a retired file) after this returns.
    """
    path = _store_path(key)
    _note_paths.cache_clear()
    if not notes:
        path.unlink(missing_ok=True)
        return
    sections = []
    for name in _store_order(key, notes):
        text = _HEADING_LIKE.sub(r"\\\1", notes[name].strip("\n"))
        sections.append(f"## {_symbol(name)}\n{text}\n")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(sections), encoding="utf-8", newline="\n")
    if _parse_store(path, key) != {k: v.strip("\n") for k, v in notes.items()}:
        raise SystemExit(f"{path}: read back differs from what was written; the notes are still in their previous place")


# The retired stub tree: signatures-only skeletons whose doc blocks held the notes, parsed by the backend of the language they mirror. Read by migrate-store only.
# stub suffix -> source suffix: picks the backend, and a stub whose source is gone still gets the `.note` name of the source it mirrored.
_OLD_TREE = {".pyi": ".py", ".java": ".java"}


def _old_tree_notes(path: Path, key: str) -> dict[str, str]:
    """Notes one retired stub holds. A stub that will not parse is fatal, never "no notes": the run would drop every note in it and look clean."""
    backend = _backend(Path(key))
    try:
        members = _parse(backend, path, key)
    except Exception as exc:  # each parser raises its own types on bad syntax
        raise SystemExit(f"{path} exists but does not parse ({exc}); repair it by hand") from exc
    return {name: s.doc.value for name, s in members.items() if s.doc}


def cmd_migrate_store(args: argparse.Namespace) -> int:
    """Every retired stub's notes into its `.note` file, stranded stubs included; stubs are left for the caller (the plugin migration) to delete once the store is verified.

    Walks stub files, not source modules: each is parsed by its own suffix, so a stub whose source changed language or vanished is still read.
    A `.note` file already there (an `extract` run after the update, before the migration) is merged, never overwritten: a name both hold with different text is refused, to merge by hand. A rerun is a no-op.
    `--json`: every note the store holds after --write, as {note key: text}; nothing else printed.
    """
    files = sorted(p for suffix in _OLD_TREE for p in NOTES.rglob(f"*{suffix}")) if NOTES.is_dir() else []
    plan: dict[str, dict[str, str]] = {}
    for stub in files:
        key = stub.relative_to(NOTES).with_suffix(_OLD_TREE[stub.suffix]).as_posix()
        notes = _old_tree_notes(stub, key)
        if not notes:
            continue
        held = _store_read(key)
        clash = sorted(n for n in notes.keys() & held.keys() if notes[n].strip("\n") != held[n])
        if clash:
            raise SystemExit(f"{_store_path(key)}: {', '.join(clash)} differ between the stub {stub.name} and the .note file; merge them by hand, then rerun")
        plan[key] = {**{n: t.strip("\n") for n, t in notes.items()}, **held}
    kept = [m for m in _note_paths() if m not in plan]  # .note files no stub feeds stay as they are
    if args.json:
        final = {n: t for m in kept for n, t in _store_read(m).items()} | {n: t for notes in plan.values() for n, t in notes.items()}
        print(json.dumps(final, indent=1, ensure_ascii=False))
        return 0
    for key, notes in sorted(plan.items()):
        print(f"{_store_path(key).relative_to(PROJECT).as_posix()}  ({len(notes)} notes)")
        for name in _store_order(key, notes):
            print(f"    {_symbol(name)}")
    print(f"\n{sum(map(len, plan.values()))} notes in {len(plan)} files from {len(files)} stubs; {len(kept)} other .note file(s) kept")
    if not args.write:
        print("read-only; pass --write to write the .note files")
        return 0
    for key, notes in sorted(plan.items()):
        _store_write(key, notes)
    # Old-form digests stay untouched for the key migration, which runs after the stub one.
    _publish_index() if _legacy_digests() else _write_index()
    print("written and read back; stubs left in place")
    return 0


# --- @@ markers -----------------------------------------------------------------------
#
# A note is written where the code is being written -- inline, in the doc block of the thing it is about -- and this moves it out. Movement is the point: text left in source is experiment data in a source comment, which is the exact thing this whole tree exists to prevent.
#
# `@@` was chosen by measurement, not taste. Zero occurrences across src/scripts/test; not valid Python or Java anywhere outside a comment or string; carries no meaning to ruff, black, mypy, Sphinx, doctest, javadoc or pytest -- every shorter candidate is already owned (Sphinx's colon form, 85 hits here; shebang; doctest's chevrons; Javadoc's own `@tag` form is single).
# Anchored at the start of a doc line, so a `@@` inside prose, a URL, or a pasted diff hunk header never fires.
MARKER = re.compile(r"^\s*@@(\w*)\s*(.*)$")

# Markers and the ok/drop/move commands are complements, not duplicates -- one implementation, two entry points, chosen by *when you know*:
#   marker  -- you know while editing. The read hook injected this file's notes before the Edit, so an affirmation or a re-home folds into the edit already being made, at no extra call, and the Stop hook never has to interrupt at all.
#   command -- you were told by a report. The file is not in context, so re-opening it to write one line is the expensive route; also the only route for N notes at once, and the only one that can reach a note whose symbol is already deleted.
OPS = {"": "append", "append": "append", "replace": "replace", "drop": "drop",
       "move": "move", "ok": "ok"}


def _doc_notes(module: str) -> list[dict]:
    """Every marked doc block in a module, with its owner already known.

    **A note lives in the doc block of the thing it is about**, so ownership is the language's own and there is no positional heuristic here to get wrong.
    The old comment marker had to be attributed by where it sat, its last rule was "the next symbol below", and a marker left unextracted while code was inserted above its target silently re-homed onto the wrong symbol. A doc block moves with its symbol.

    A marker is `@@<verb>` at the **start of a line** inside the block; everything from there to the end of the block is the note, and everything above it stays as the human documentation. `@@` mid-sentence is prose, not a marker.
    """
    declared = _reg()[module].backend.declared
    out: list[dict] = []
    for target, sym in _load_src(module).items():
        doc = sym.doc
        if doc is None or "@@" not in doc.value:
            continue
        clean = list(doc.lines)
        # **Every** marker in the block, not just the first. One docstring routinely carries several notes about the same symbol -- four of one tool's traps are about the same module -- and reading only the first left the rest sitting inside its text as a literal `@@`, which is neither a note nor prose. Measured while migrating 25 traps: 16 markers were seen and 9 were swallowed. Each marker runs to the next, or to the end of the block.
        marks = [j for j, ln in enumerate(clean) if ln.strip().startswith("@@")]
        if not marks:
            continue
        # A note stops at the next marker **or at the trailing declaration block**, whichever comes first. Without the second clause the note swallowed `Reads:`/`Default:` -- and since the strip removes exactly the note's lines, extracting would have deleted the declaration out of the source. Measured before it ran: 9 of 11 files were affected.
        decl = next((j for j, ln in enumerate(clean) if declared and declared.match(ln.strip())), len(clean))
        marker_line = doc.lineno + marks[0]
        for k, at in enumerate(marks):
            stop = min(marks[k + 1] if k + 1 < len(marks) else len(clean),
                       decl if decl > at else len(clean))
            m = MARKER.match(clean[at])
            verb, head = m.group(1), m.group(2)
            if verb not in OPS:
                known = ", ".join(sorted(name for name in OPS if name))
                raise SystemExit(f"{_src_path(module, CHECKOUT)}:{doc.lineno + at}: unknown op '@@{verb}' (known: {known})")
            op = OPS[verb]
            arg, _, head = head.partition(" ") if op == "move" else ("", "", head)
            text = "\n".join([head.strip(), *clean[at + 1:stop]]).strip()
            out.append({"target": target, "op": op, "arg": arg.strip(), "text": text,
                        "first": doc.lineno, "last": doc.endlineno, "marker": marker_line})
    return out


def _cuts(entries: list[dict]) -> list[Cut]:
    """One cut per doc block. Several notes can share a block, contiguous from the first marker on, so the earliest marker bounds all of them -- one rewrite per block, never per note."""
    per_doc: dict[tuple[int, int], int] = {}
    for e in entries:
        key = (e["first"], e["last"])
        per_doc[key] = min(per_doc.get(key, e["marker"]), e["marker"])
    return [Cut(first, last, marker) for (first, last), marker in per_doc.items()]


def _marked() -> list[str]:
    """Modules holding at least one marker, found by scanning the whole source root.

    No --package here on purpose: a marker lands wherever the code being written is, and requiring the author to also name the package is exactly the extra step this mechanism exists to remove.
    A plain substring test first, so a parser only ever loads the files that could carry a note; `_doc_notes` decides what is really a marker.
    """
    return sorted(module for module, entry in _reg().items() if not entry.overlay and "@@" in _read(entry.source))


def _move(
    old: str,
    target: str,
    module: str,
    store: dict[str, dict[str, str]],
    affirmed: set[str],
    retire: set[str],
    *,
    where: str,
) -> None:
    """Re-home `old` onto `target` (a symbol) or `module` (a whole file), in place.

    One implementation for both entry points. `@@move` reaches it from inside an edit; the `move` command reaches it from a report, which is where a re-home is actually decided -- at stop time, usually with the file nowhere near context.
    """
    tree = _all_notes()
    notes = store.setdefault(module, _store_read(module))
    # The module test comes first: a module's own file-level note is keyed by the module's name, so `old` can be both a note and a module at once, and the whole-file move is the one that carries everything -- the module note included, as the empty-suffix case below.
    # Tested the other way round, a git rename proposal on an annotated file re-homed the file note alone and left every other note stranded.
    if any(m == old for m, _ in tree.values()) and target == module:
        # A key path: the file was renamed or moved. Re-home every note in it by swapping the path, which is exactly what a file rename does to a note key.
        # Anything with no counterpart in the new file stays behind and is reported -- a rename that also deleted a symbol is two changes, and the second is not ours to guess at. So does a note whose place already holds another text.
        objs = _load_src(module)
        left = store.setdefault(old, _store_read(old))
        moved = 0
        for name in sorted(left):
            landed = f"{module}{name[len(old):]}"
            if landed not in objs or notes.get(landed, left[name]) != left[name]:
                why = "already has another note" if landed in objs else "is no symbol there"
                print(f"kept     {name}  ({landed} {why}) in {_store_path(old).relative_to(PROJECT).as_posix()}")
                continue
            notes[landed] = left.pop(name)
            affirmed.add(landed)
            moved += 1
        retire.add(old)
        print(f"         {moved} notes re-homed {old} -> {module}")
        return
    if old in tree:  # one symbol, from anywhere in the tree
        src_module, text = tree[old]
        notes[target] = text
        affirmed.add(target)
        store.setdefault(src_module, _store_read(src_module)).pop(old, None)
        print(f"         re-homed {old} -> {target}")
        return
    raise SystemExit(f"{where}: move source '{old}' matches no note and no annotated module")


def _write_store(store: dict[str, dict[str, str]], retire: set[str]) -> None:
    """Write every touched module's `.note` file; the sources of a whole-file move (`retire`) last, once their notes are read back at the new place. One left empty is deleted.

    A stranded module (source gone) is written like any other: a note moved *out* of it leaves the rest where they were.
    """
    for module, notes in sorted(store.items(), key=lambda item: (item[0] in retire, item[0])):
        _store_write(module, notes)
        if module in retire and not notes:
            print(f"retired {_store_path(module).relative_to(PROJECT)}")


def _commit(store: dict[str, dict[str, str]], affirmed: set[str], retire: set[str]) -> int:
    """Write the store, republish the index."""
    _write_store(store, retire)
    _write_index(affirmed)
    return 0


def cmd_move(args: argparse.Namespace) -> int:
    """Re-home a note without touching the source file.

    The marker form costs a Read plus an Edit and then a second write pass to strip what it just wrote; this is one call and leaves the source alone. It is the cheaper answer to a report, which is the situation a re-home almost always arrives from.
    Pairs from stdin, so an ambiguous bulk rename -- several symbols whose bodies are byte-identical, which no digest can tell apart -- is still one call.
    """
    if args.stdin:
        words = sys.stdin.buffer.read().decode("utf-8").split()  # bytes: piped stdin takes the locale encoding
        if len(words) % 2:
            raise SystemExit(f"stdin holds {len(words)} words; pairs must come two at a time")
        pairs = list(zip(words[::2], words[1::2], strict=True))
    elif args.old and args.new:
        pairs = [(args.old, args.new)]
    else:
        raise SystemExit("give OLD and NEW, or --stdin with whitespace-separated pairs")

    store: dict[str, dict[str, str]] = {}
    affirmed: set[str] = set()
    retire: set[str] = set()
    for old, new in pairs:
        module = _file(new)
        if not _resolve(module):
            raise SystemExit(f"no source file under '{new}'")
        _move(old, new, module, store, affirmed, retire, where="move")
    print(f"\n{len(pairs)} move(s)")
    if not args.write:
        print("read-only; pass --write to apply")
        return 0
    return _commit(store, affirmed, retire)


def cmd_ok(args: argparse.Namespace) -> int:
    """Affirm notes in bulk: the code moved, these notes still hold.

    Affirmation changes no note text; it only re-stamps the digest, so the worst case of a mistake here is a note that keeps a stale claim, which is exactly the state it was already in.
    `--all` still prints every note it touches. Affirming without reading is the one way to turn this tree into a liability, and no flag can check that for you.
    """
    if not INDEX.exists():
        print("no notes yet")
        return 0
    index = json.loads(INDEX.read_text(encoding="utf-8"))
    known = {name for notes in index.values() for name in notes}

    if args.all:
        names = sorted(_stale_names())
        if not names:
            print("nothing stale")
            return 0
    else:
        names = args.names
        unknown = [n for n in names if n not in known]
        if unknown:
            raise SystemExit("no note filed under: " + ", ".join(unknown))

    for name in names:
        note = next((v[name] for v in index.values() if name in v), "")
        print(f"ok      {name}\n        {note.strip().splitlines()[0] if note else ''}")
    print(f"\n{len(names)} note(s)")
    if not args.write:
        print("read-only; pass --write to affirm")
        return 0
    _write_index(set(names))
    print("digests re-stamped; note text untouched")
    return 0


def cmd_drop(args: argparse.Namespace) -> int:
    """Delete notes by name, including notes whose symbol is already gone.

    The `@@drop` marker cannot reach those: it is written at the symbol, and a deleted function has nowhere to put one.
    """
    if not INDEX.exists():
        print("no notes yet")
        return 0
    index = json.loads(INDEX.read_text(encoding="utf-8"))
    store: dict[str, dict[str, str]] = {}
    missing = []
    for name in args.names:
        key = next((k for k, notes in index.items() if name in notes), None)
        if key is None:
            missing.append(name)
            continue
        if not _resolve(key):
            continue
        notes = store.setdefault(key, _store_read(key))
        print(f"drop    {name}\n        {notes[name].strip().splitlines()[0]}")
        notes.pop(name, None)
    if missing:
        raise SystemExit("no note filed under: " + ", ".join(missing))
    print(f"\n{len(args.names)} note(s)")
    if not args.write:
        print("read-only; pass --write to delete -- the note text goes with them")
        return 0
    return _commit(store, set(), set())


def _stale_names() -> list[str]:
    """Qualified names whose span digest no longer matches the affirmed one."""
    if not HASHES.exists() or not INDEX.exists():
        return []
    stored = json.loads(HASHES.read_text(encoding="utf-8"))["symbols"]
    index = json.loads(INDEX.read_text(encoding="utf-8"))
    out = []
    for key, notes in index.items():
        if not _resolve(key):
            continue
        current = _spans(key)
        out += [n for n in notes if n in stored and n in current and stored[n] != current[n]]
    return out


def cmd_extract(args: argparse.Namespace) -> int:
    store: dict[str, dict[str, str]] = {}
    edits: dict[Path, str] = {}
    affirmed: set[str] = set()
    retire: set[str] = set()
    found = 0

    for module in _marked():
        path = _src_path(module, CHECKOUT)
        entries = _doc_notes(module)
        if not entries:
            continue  # `@@` in prose or a string, not a marker
        notes = store.setdefault(module, _store_read(module))
        for e in entries:
            target, op, arg, body = e["target"], e["op"], e["arg"], e["text"]
            affirmed.add(target)
            found += 1
            print(f"{op:8}{target}\n        {body.splitlines()[0] if body else '(no text)'}")
            if op == "ok":
                pass  # affirmation only: re-stamp the digest, leave the note alone
            elif op == "drop":
                notes.pop(target, None)
            elif op == "move":
                _move(arg, target, module, store, affirmed, retire, where=f"{path}:{e['marker']}")
            elif op == "replace":
                notes[target] = body
            else:
                notes[target] = f"{notes[target]}\n\n{body}" if target in notes else body
        backend = _reg()[module].backend
        edits[path] = (backend, backend.strip(_read(path), _cuts(entries)))

    print(f"\n{found} markers in {len(edits)} files")
    if not found:
        return 0
    if not args.write:
        print("read-only; pass --write to apply")
        return 0

    # Order is the safety property: the note reaches the store and is read back there before the only other copy is removed from source. A failure between the two leaves the note duplicated, which is recoverable; the reverse order loses it.
    _write_store(store, retire)

    for path, (backend, text) in edits.items():
        before = _read(path)
        # The code must be identical **once documentation is set aside** -- an exact invariant, not a heuristic: everything that is not a doc block must survive byte-identical, and that is the last thing between a bug in a backend's `strip` and a silently mangled source file.
        # The parse is guarded too: a strip bad enough to break the syntax would otherwise surface as a raw parser error from inside the check, reading like a bug in the user's code rather than a refusal.
        try:
            same = backend.shape(before) == backend.shape(text)
        except SyntaxError as exc:
            same = False
            exc_note = f" ({exc.msg} at line {exc.lineno})" if exc.lineno else f" ({exc})"
        else:
            exc_note = ""
        if not same:
            raise SystemExit(
                f"{path}: stripping the markers would change the code{exc_note}; source not written.\n"
                "The notes are already in the store, so nothing is lost -- delete the markers by hand."
            )
        path.write_text(text, encoding="utf-8", newline="")

    # Last, and only now: the digests must describe the source as it will sit on disk, with the markers already gone.
    _write_index(affirmed)
    print(f"wrote {len(store)} .note files, stripped {len(edits)} source files")
    return 0


INDEX = PROJECT / "docs" / NOTES_INDEX
HASHES = PROJECT / "docs" / NOTES_HASHES


def _digest(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:16]


def _spans(module: str) -> dict[str, str]:
    """Digest of each symbol's own source lines, for the symbols in this module.

    Includes the signature line, deliberately: for staleness a changed signature is a change the note may no longer describe. That is also why it is useless for matching a rename -- see _bodies.
    """
    lines = _read(_src_path(module, CHECKOUT)).splitlines()
    objs = _load_src(module)
    out = {}
    for path, sym in objs.items():
        if sym.lineno and sym.endlineno:
            out[path] = _digest("\n".join(lines[sym.lineno - 1 : sym.endlineno]))
    # The module has no line span, and leaving it out is not "no digest" -- it reads as the symbol having disappeared, so every file-level note is reported LOST forever.
    # Its span is a **judgement about sensitivity**, not a measurement. The whole file is too sensitive: a file-level note ("this tool reads the telemetry db") should not go stale because an unrelated body changed. So the digest is the file's *surface* -- its stated purpose plus its top-level names -- which moves when the file's shape or its own description moves, and stays put when an implementation detail does.
    mod = objs.get(module)
    if mod is not None:
        surface = [mod.doc.value.strip() if mod.doc else "", *sorted(mod.members)]
        out[module] = _digest("\n".join(surface))
    return out


def _bodies(module: str) -> dict[str, str]:
    """Digest of each function or class body, signature excluded.

    A rename changes the signature line and nothing else, so a span digest that includes it can never match across one -- matching renames on _spans is self-defeating. Excluding the signature makes "same code, new name" an exact comparison.
    Attributes are left out: they are one line, most of which is the name, so what would remain matches far too much to be evidence of anything.
    """
    lines = _read(_src_path(module, CHECKOUT)).splitlines()
    out = {}
    for path, sym in _load_src(module).items():
        if sym.body_lineno and sym.body_lineno <= sym.endlineno:
            out[path] = _digest("\n".join(lines[sym.body_lineno - 1 : sym.endlineno]))
    return out


def _stranded() -> list[tuple[Path, str]]:
    """`.note` files whose source file is gone: (path, key path).

    A renamed or deleted file leaves its `.note` file holding every note in it under a path no source answers to: not lost so much as unreachable, and nothing else reports it.
    """
    return [(path, module) for module, path in sorted(_note_paths().items()) if not _resolve(module)]


def _report_stranded() -> int:
    for path, module in _stranded():
        first = next(iter(_store_read(module).values()), "").strip().splitlines()
        print(f"STRANDED {module}  ({path.relative_to(PROJECT)} has no source file)"
              + (f"\n         {first[0]}" if first else ""))
    n = len(_stranded())
    if n:
        print(f"{n} .note file(s) whose source is gone -- if the file was renamed, put "
              f"`@@move <old path>` in the new one's file-level doc; if deleted, delete the .note file.")
    return n


def _all_notes() -> dict[str, tuple[str, str]]:
    """Every note in the tree: note key -> (key path, text).

    `@@move` searches this rather than the target module's own map: a symbol that moved between files is the ordinary case, and looking only where it landed can never find it. Stranded `.note` files are included -- theirs are exactly the notes a move is looking for.
    """
    out: dict[str, tuple[str, str]] = {}
    for module in sorted(_note_paths()):
        for name, text in _store_read(module).items():
            out[name] = (module, text)
    return out


def _publish_index() -> dict[str, dict[str, str]]:
    """Write the notes index, rebuilt wholesale from the tree (it cannot accumulate a stale entry) -> the index. Touches no tracked file."""
    _note_paths.cache_clear()  # .note files were just written or removed; the cached listing predates them
    index: dict[str, dict[str, str]] = {}
    # A stranded .note file has no source to key an index entry on or to digest. Skipping it here keeps the index publishable; _report_stranded is what makes it visible.
    for key in sorted(_note_paths()):
        if _resolve(key) and (notes := _store_read(key)):
            index[key] = notes
    write_doc(INDEX, json.dumps(index, indent=1, ensure_ascii=False))
    return index


def _index_outdated() -> bool:
    """The index is untracked: a clone, a checkout or pull of the corpus, or a delete leaves it missing or behind the `.note` files. = notes-stop.mjs indexOutdated, plus the digests-only case (`stale` reads both)."""
    notes = _note_paths().values()
    if not notes and not HASHES.exists():
        return False
    return not INDEX.exists() or INDEX.stat().st_mtime_ns < max((p.stat().st_mtime_ns for p in notes), default=0)


def _heads() -> dict[str, str]:
    """HEAD of each primary tree: "." the project, `@code` a code root elsewhere. The base later renames are paired from."""
    roots = {".": PROJECT} if _same(CODE, PROJECT) else {".": PROJECT, CODE_PREFIX: CODE}
    return {name: out.strip() for name, root in roots.items() if (out := git(root, "rev-parse", "--verify", "-q", "HEAD"))}


def _stored_digests() -> dict:
    return json.loads(HASHES.read_text(encoding="utf-8")) if HASHES.exists() else {}


def _legacy_digests() -> bool:
    """Digests still under the retired dotted keys (migration 0.1.20_note_keys pending): a write would prune them as digests of no note."""
    prior = _stored_digests()
    return not all(map(is_note_key, [*prior.get("symbols", {}), *prior.get("bodies", {})]))


def _write_index(affirmed: set[str] | None = None) -> None:
    """Publish the derived state the fast readers use: notes by file, plus source digests.

    The read-side hooks fire on every Read and every Edit, so they cannot afford `uv run` plus a parser load -- a second of latency per tool call would cost far more than the notes are worth. They read these instead: two small JSON files, no Python, no dependency resolution.
    Digests are *merged*, and that asymmetry is the whole staleness mechanism: a digest records the source as it stood when the note was last affirmed -- written, edited, or `@@ok`-ed -- so a later edit to that symbol makes the two differ and the note is flagged as possibly describing code that no longer exists. Rebuilding them wholesale would re-stamp every note on every write and the flag could never fire.
    """
    index = _publish_index()

    prior = _stored_digests()
    held = set(_all_notes())  # stranded notes keep their digests: a rename proposal is matched on them
    symbols = {k: v for k, v in prior.get("symbols", {}).items() if k in held}
    for key in index:
        current = _spans(key)
        for name in index[key]:
            if name in current and (name not in symbols or name in (affirmed or ())):
                symbols[name] = current[name]
    # File-level digests exist so the Stop hook can answer "could anything be stale?" without starting Python at all; only a file whose digest moved is worth the precise per-symbol comparison.
    # Of the primary's file where it has one, whatever tree this run read: that is what the hook compares.
    files = {}
    for key in index:
        primary = CODE / key.removeprefix(f"{CODE_PREFIX}/") if key.startswith(f"{CODE_PREFIX}/") else PROJECT / key
        files[key] = _digest(_read(primary if primary.is_file() else _src_path(key, CHECKOUT)))
    # Body digests are the rename-matching key and follow the same affirm-time rule as the span digests: what the code looked like when the note was last vouched for.
    bodies = {k: v for k, v in prior.get("bodies", {}).items() if k in held}
    for key in index:
        current = _bodies(key)
        for name in index[key]:
            if name in current and (name not in bodies or name in (affirmed or ())):
                bodies[name] = current[name]
    # A stranded note still needs the old base: advancing past the commit that moved its file would lose the pairing.
    heads = {**_heads(), **prior.get("heads", {})} if _stranded() else _heads()
    write_doc(HASHES, json.dumps({"files": files, "symbols": symbols, "bodies": bodies, "heads": heads}, indent=1))


def cmd_pending(args: argparse.Namespace) -> int:
    """Markers written but not yet extracted. Read-only; exits 1 when any remain.

    Extraction is deliberately deferred -- it rewrites the source, and the next edit of a rewritten file has to re-read it -- so markers accumulate until a boundary. This is how a boundary asks.
    `--staged` narrows to what a commit is actually about, which is the only honest scope for a pre-commit check: the whole-tree answer would fail a commit over a file the author did not touch.
    """
    marked = _marked()
    if args.staged:
        # Each tree the run reads is its own repository: the index of one says nothing about another. Git paths are relative to the repository root, which is the walk root here.
        staged: set[Path] = set()
        asked = False
        for root, overlay in _walks(CHECKOUT):
            names = None if overlay else git_checkout(root, "diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR")  # R: a renamed file's new path
            if names is not None:
                asked = True
                staged |= {(root / line).resolve() for line in names.split("\0") if line.endswith(SOURCE_SUFFIXES)}
        if not asked:
            raise SystemExit("pending --staged: not a git checkout, so there is no staged set to check")
        marked = [m for m in marked if _reg()[m].source.resolve() in staged]
    marked = [m for m in marked if _doc_notes(m)]
    if not marked:
        print("no unextracted markers" + (" in staged files" if args.staged else ""))
        return 0
    for module in marked:
        for e in _doc_notes(module):
            first = e["text"].splitlines()[0] if e["text"] else "(no text)"
            print(f"{e['op']:8}{e['target']}\n        {first}")
    where = marked[0]
    print(f"\n{len(marked)} file(s) carry unextracted notes, e.g. {where}")
    print("They are readable in the source as they stand. To move them into the store:")
    flag = f' --checkout "{CHECKOUT}"' if LOCAL is None and not _same(CHECKOUT, CODE) else ""
    print(f'  uv run "{Path(__file__).resolve()}" extract{flag} --write' + (f"   (from {LOCAL})" if LOCAL else ""))
    print("then re-stage the files it rewrites.")
    return 1


def cmd_stale(args: argparse.Namespace) -> int:
    """Notes whose symbol's source moved since the note was last affirmed."""
    if not HASHES.exists():
        print("no digests yet; run `extract --write` first")
        return 0
    stored = json.loads(HASHES.read_text(encoding="utf-8"))["symbols"]
    index = json.loads(INDEX.read_text(encoding="utf-8"))
    # Stranded first, and skipped below. A file rename leaves the index pointing at a source that is gone, and reaching it mid-comparison would die on exactly the change this report exists to report.
    stranded = _report_stranded()
    hits = 0
    for key, notes in index.items():
        mod = _resolve(key)
        if mod is None:
            continue
        current = _spans(key)
        # A file the grammar read only in part has no key for what sits in its ERROR ranges: a note there would otherwise read LOST with no hint why.
        gaps = mod.backend.partial(_read(mod.source))
        if gaps:
            spans = ", ".join(f"{a}-{z}" if z > a else str(a) for a, z in gaps)
            print(f"PARTIAL {key}\n        unparsed lines, no keys there: {spans}")
        for name in notes:
            if name in stored and name in current and stored[name] != current[name]:
                hits += 1
                print(f"STALE   {name}\n        {notes[name].strip().splitlines()[0]}")
    # A symbol renamed in place is neither STALE (it is not in the current spans at all) nor STRANDED (its file is right there). Without this it was the one loss the Stop hook could not see.
    lost = _lost_notes()
    stranded_modules = {m for _s, m in _stranded()}
    in_place = {n: t for n, t in lost.items() if _file(n) not in stranded_modules}
    for name in sorted(in_place):
        print(f"LOST    {name}\n        {in_place[name].strip().splitlines()[0]}")

    renames = _renames()
    if lost or renames:
        proposals, ambiguous = _proposals(lost, renames)
        for name, n in ambiguous:
            print(f"?       {name}: {n} symbols share its digest -- too ambiguous to propose")
        for old, new, why in proposals:
            print(f"        proposal: {old}\n               -> {new}  ({why})")

    print(f"\n{hits} stale, {len(in_place)} lost, {stranded} stranded"
          + ("; `@@ok` or `@@replace` for stale, `@@move` for lost" if hits or lost else ""))
    return 0


def _git_renames(root: Path, base: str | None) -> dict[str, tuple[str, str]]:
    """Index key of old -> (key of new, score) for the source renames git pairs in the repository at `root`: each commit since `base` (the HEAD stamped at the last write), oldest first, then the staged set.

    Per commit, not `diff base`: a file first committed after the stamp (extract runs before the commit) is absent from the base tree and would pair with nothing.
    An untracked new file is not a rename candidate, so an unstaged move reads as ` D old` + `?? new` and git offers nothing.
    Similarity, not name, is what git matches on, so a file that was moved *and* had a symbol renamed still pairs (measured at R095 on a 30-line file) -- the pairing survives exactly the case where matching by qualified name cannot.
    """
    args = ("-M", "--relative", "--diff-filter=R", "--name-status", "-z")
    # git(), not git_checkout(): a base that is gone (rebased, pruned) costs the committed half, never the report
    committed = git(root, "log", "--reverse", "--format=", *args, f"{base}..HEAD") if base else None
    renames: dict[str, tuple[str, str]] = {}
    for out in (committed, git_checkout(root, "diff", "--cached", *args)):
        parts = (out or "").split("\0")
        for status, before, after in zip(parts[::3], parts[1::3], parts[2::3]):
            if not (before.endswith(SOURCE_SUFFIXES) and after.endswith(SOURCE_SUFFIXES)):
                continue
            old, new = _key(root / before), _key(root / after)
            # "R095" -> keep the score: it is git's similarity judgement, the only match degree anywhere in this tool, and it is what tells a certain pairing from a marginal one before you accept it.
            score = status.strip()[1:] or "100"
            for first, (mid, _score) in list(renames.items()):
                if mid == old:  # a -> b -> c is one move of a
                    renames[first] = (new, score)
            renames[old] = (new, score)
    return renames


def _renames() -> dict[str, tuple[str, str]]:
    """`_git_renames` over every repository the run reads. A rename across two of them is two changes, never a pair."""
    heads = _stored_digests().get("heads", {})
    return {old: new for root, overlay in _walks(CHECKOUT) if not overlay
            for old, new in _git_renames(root, heads.get("." if _same(root, PROJECT) else CODE_PREFIX)).items()}


def _lost_notes() -> dict[str, str]:
    """Notes whose symbol no longer resolves: gone with its file, or renamed in place. From the store: the index holds no stranded note."""
    lost: dict[str, str] = {}
    for module in sorted(_note_paths()):
        notes = _store_read(module)
        if not _resolve(module):
            lost.update(notes)
            continue
        current = _spans(module)
        lost.update({n: t for n, t in notes.items() if n not in current})
    return lost


def cmd_renames(args: argparse.Namespace) -> int:
    """Propose where lost notes went. Proposals only -- see the module docstring on why.

    Two independent signals, neither of which needs the author to have written anything:
      digest  the note's symbol was affirmed against a source span, and exactly one symbol in the repo now has that same span. Byte-identical body under a new name is a rename. Required to be unique: two functions whose bodies are both `return None` share a digest and must never be paired on that basis.
      git     git pairs the file's rename, committed since the last write or staged. File-level only, and it says nothing about which symbol inside became which.
    """
    if not HASHES.exists():
        print("no digests yet; nothing to match against")
        return 0
    lost = _lost_notes()
    renames = _renames()
    if not lost and not renames:
        print("no lost notes")
        return 0

    proposals, ambiguous = _proposals(lost, renames)
    for name, n in ambiguous:
        print(f"?       {name}\n        {n} symbols share its digest -- too ambiguous to propose")
    for old, new, why in proposals:
        print(f"{old}\n     -> {new}\n        ({why})")
    print(f"\n{len(proposals)} proposal(s), {len(lost)} lost note(s)")
    if not proposals:
        return 0
    if not getattr(args, "accept", False):
        print("Not applied. `renames --accept --write` takes all of them, "
              "`move <old> <new> --write` takes one, `@@move <old>` does it from inside the file.")
        return 0
    if not args.write:
        print("--accept is a mutation; add --write")
        return 0

    # Every proposal here is unambiguous by construction -- a digest match had to be unique, and a git pairing is git's own judgement carried through with its score. Taking them wholesale is the same decision as taking them one at a time, in one call instead of N.
    store: dict[str, dict[str, str]] = {}
    affirmed: set[str] = set()
    retire: set[str] = set()
    for old, new, _why in proposals:
        module = _file(new)
        if not _resolve(module):
            print(f"skip {old}: no source file under {new}")
            continue
        _move(old, new, module, store, affirmed, retire, where="renames --accept")
    return _commit(store, affirmed, retire)


def _proposals(lost: dict[str, str], renames: dict[str, tuple[str, str]]):
    """(proposals, ambiguous) -- see cmd_renames for what the two signals are and why."""
    stored = json.loads(HASHES.read_text(encoding="utf-8")).get("bodies", {})
    # Candidate digests from every top-level tree that holds notes or gained a renamed file. Only reached when something is actually lost, so the cost lands on a rare path. No `src/` prefix here: a rename inside scripts/ or test/ is the same event.
    roots = {_top(_file(n)) for n in lost} | {_top(v) for v, _score in renames.values() if v in _reg()}
    seen: dict[str, list[str]] = {}
    for root in sorted(roots):
        for module in _modules(root):
            for name, digest in _bodies(module).items():
                seen.setdefault(digest, []).append(name)

    proposals: list[tuple[str, str, str]] = []
    ambiguous: list[tuple[str, int]] = []
    for name in sorted(lost):
        match = seen.get(stored.get(name, ""), [])
        if len(match) == 1 and match[0] != name:
            proposals.append((name, match[0], "digest: body is byte-identical"))
        elif len(match) > 1:
            ambiguous.append((name, len(match)))

    for old, (new, score) in sorted(renames.items()):
        if old not in _reg() and new in _reg() and _store_path(old).exists():
            proposals.append((old, new, f"git: file rename, similarity {score}%"))
    return proposals, ambiguous


def cmd_rehome(args: argparse.Namespace) -> int:
    """Move a `.note` file or subtree to follow a moved or renamed source file or directory.

    `@@move` cannot cover this: a directory move edits no file's contents, so there is nowhere to put a marker. Nothing but the paths change -- a note's key is the path its `.note` file sits at, so relocating the files renames every note in them.
    """
    old, new = _store_path(args.old.rstrip("/")), _store_path(args.new.rstrip("/"))
    old_dir, new_dir = NOTES / args.old.rstrip("/"), NOTES / args.new.rstrip("/")
    if old.is_file():
        if not args.new.endswith(SOURCE_SUFFIXES):
            raise SystemExit(f"'{args.new}' is no source file's path; the .note file would answer to nothing")
        pairs = [(old, new)]
    elif old_dir.is_dir():
        # Nesting either way makes the move ambiguous: files already at the destination are inside the source and would be moved into themselves, and a partially applied run is indistinguishable from a finished one. Name the exact subtrees instead.
        if old_dir in new_dir.parents or new_dir in old_dir.parents:
            raise SystemExit(f"'{args.new}' is nested inside '{args.old}' (or the reverse); "
                             "move the specific subtrees rather than the enclosing one")
        pairs = [(p, new_dir / p.relative_to(old_dir)) for p in sorted(old_dir.rglob(f"*{NOTE_SUFFIX}"))]
    else:
        raise SystemExit(f"no .note file or directory for '{args.old}' under {NOTES.relative_to(PROJECT)}")

    for src, dest in pairs:
        exists = " (destination exists -- refusing)" if dest.exists() else ""
        print(f"{src.relative_to(NOTES)} -> {dest.relative_to(NOTES)}{exists}")
    if any(dest.exists() for _src, dest in pairs):
        raise SystemExit("refusing to overwrite an existing .note file; resolve by hand")
    if not args.write:
        print(f"\n{len(pairs)} .note file(s); read-only, pass --write to apply")
        return 0
    for src, dest in pairs:
        dest.parent.mkdir(parents=True, exist_ok=True)
        src.rename(dest)
    if old_dir.is_dir() and not any(old_dir.rglob("*")):
        old_dir.rmdir()
    _note_paths.cache_clear()
    _write_index()
    print(f"\nmoved {len(pairs)} .note file(s); `stale` reports any note that lost its symbol in the move")
    return 0


def cmd_query(args: argparse.Namespace) -> int:
    if args.all:
        notes = [(name, text) for name, (_module, text) in _all_notes().items()]
    else:
        notes = [item for module in _modules(args.package) for item in _store_read(module).items()]
    needle = (args.symbol or "").lower()
    hits = 0
    for path, note in notes:
        # Match the note body too: half of what you look for is a symptom ("zeros", "float64"), not the symbol name you would have guessed.
        if needle not in path.lower() and needle not in note.lower():
            continue
        print(f"=== {path} ===\n{note.strip()}\n")
        hits += 1
    if not hits:
        print("no notes" if args.all else f"no notes matching {args.symbol!r}")
    return 0


def _need_package(args: argparse.Namespace) -> None:
    args.package = args.package or _default_package()
    if not args.package:
        raise SystemExit("--package is required here: no single package could be inferred "
                         f"(languages: {', '.join(backends())})")


def main() -> int:
    global CHECKOUT
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument(
        "--package",
        help="repo-relative file or directory, e.g. src/pkg or src/main/java/com/x; `@code/src/pkg` for the code root (default: the project's one unambiguous tree)",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_extract = sub.add_parser("extract", help="move @@ markers from source doc blocks into the store")
    p_extract.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_extract.add_argument("--checkout", metavar="DIR", help="read the code root's markers from this worktree of it (default: the cwd's linked worktree, else the code root)")
    p_extract.set_defaults(func=cmd_extract)

    p_renames = sub.add_parser("renames", help="propose where lost notes went (read-only)")
    p_renames.add_argument("--accept", action="store_true", help="apply every proposal (needs --write)")
    p_renames.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_renames.set_defaults(func=cmd_renames)

    p_move = sub.add_parser("move", help="re-home a note without editing the source file")
    p_move.add_argument("old", nargs="?", help="note key `path#symbol`, or file path, the note is filed under now")
    p_move.add_argument("new", nargs="?", help="note key, or file path, it should be filed under")
    p_move.add_argument("--stdin", action="store_true", help="read whitespace-separated OLD NEW pairs instead")
    p_move.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_move.set_defaults(func=cmd_move)

    p_rehome = sub.add_parser("rehome", help="move a .note file or directory to follow moved source")
    p_rehome.add_argument("old", help="file or directory path the notes are filed under now")
    p_rehome.add_argument("new", help="file or directory path they should be filed under")
    p_rehome.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_rehome.set_defaults(func=cmd_rehome)

    p_ok = sub.add_parser("ok", help="affirm notes in bulk: code moved, the notes still hold")
    p_ok.add_argument("names", nargs="*", help="note keys to affirm")
    p_ok.add_argument("--all", action="store_true", help="every currently-stale note")
    p_ok.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_ok.set_defaults(func=cmd_ok)

    p_drop = sub.add_parser("drop", help="delete notes by name, including ones whose symbol is gone")
    p_drop.add_argument("names", nargs="+", help="note keys to delete")
    p_drop.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_drop.set_defaults(func=cmd_drop)

    p_pending = sub.add_parser("pending", help="markers written but not yet extracted (exit 1 if any)")
    p_pending.add_argument("--staged", action="store_true", help="only files staged for commit")
    p_pending.add_argument("--checkout", metavar="DIR", help="read the code root's markers from this worktree of it (default: the cwd's linked worktree, else the code root)")
    p_pending.set_defaults(func=cmd_pending)

    p_stale = sub.add_parser("stale", help="notes whose symbol changed since the note was affirmed")
    p_stale.set_defaults(func=cmd_stale)

    p_query = sub.add_parser("query", help="read notes back")
    what = p_query.add_mutually_exclusive_group(required=True)
    what.add_argument("symbol", nargs="?", help="substring of a note key or a note body")
    what.add_argument("--all", action="store_true", help="every note in the tree, source gone included; no --package")
    p_query.set_defaults(func=cmd_query, needs_package=True)

    p_migrate = sub.add_parser("migrate-store", help="copy every retired stub's notes into .note files (stubs stay)")
    p_migrate.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_migrate.add_argument("--json", action="store_true", help="print the plan as {note key: text}, nothing else")
    p_migrate.set_defaults(func=cmd_migrate_store)

    args = parser.parse_args()
    if getattr(args, "checkout", None):
        CHECKOUT = Path(args.checkout).resolve()
        _check_checkout(CHECKOUT)
    elif hasattr(args, "checkout"):
        _from_cwd()
    digest_free = args.cmd in ("query", "pending", "migrate-store") or (args.cmd == "extract" and not args.write)
    if not digest_free and _legacy_digests():
        raise SystemExit(f"{HASHES}: digests still under the retired dotted keys; apply migration 0.1.20_note_keys first (plugin tools/migrate.py), or this run would drop them")
    if _index_outdated():
        _publish_index()
    if getattr(args, "needs_package", False) and not getattr(args, "all", False):
        _need_package(args)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
