#!/usr/bin/env python
# /// script
# requires-python = ">=3.11"
# dependencies = ["mypy>=1.11", "griffe>=1.0", "tree-sitter>=0.23,<0.26", "tree-sitter-java>=0.23"]
# ///
# tree-sitter core capped at <0.26: under core 0.26.0 a node returned by child_by_field_name points at freed memory, so reading `.text` on it faults the interpreter (0xC0000005) instead of raising -- `parse` dies on any file holding a class body, and the caller sees a segfault with no traceback.
# tree-sitter-java is built against the older ABI and 0.23.5 is its latest release, so the cap lifts only when a grammar built for 0.26 ships. 0.24.0 and 0.25.2 both parse this repo's Java clean.
"""Hidden engineering notes kept beside the source as annotated, signatures-only stubs.

Source comments stay for human readers: relationships, flow, architecture, purpose.
Everything written for the agent -- experiment data, traps, measurements, "tried this, it did not work" -- lives under `docs/.agent/hidden-note/`, which is gitignored and ships nowhere.

**One core, one backend per language.** This file knows symbols, keys, digests and reports; how a language spells a definition, a doc block or a stub is a `Backend` in `_lang_<language>.py` (`_lang.py` is the contract).
Python stubs are `.pyi` written by stubgen with docstrings as notes; Java stubs are `.java` skeletons written from a tree-sitter parse with Javadoc blocks as notes. Both parse with the same function that parses their source, so a key is the same key in either tree.

**The tree mirrors the repository, not one package.** `src/resonforge/audio/buffer.py` is at `docs/.agent/hidden-note/src/resonforge/audio/buffer.pyi`, `scripts/.agent/query/run.py` at `docs/.agent/hidden-note/scripts/.agent/query/run.pyi` -- dot intact -- and `src/main/java/com/x/Foo.java` at `docs/.agent/hidden-note/src/main/java/com/x/Foo.java`.
A file's identity is its repo-relative path, dotted, and that identity is the note-key prefix in both trees.

**Project and code root.** The project (`PROJECT`) owns the corpus and the notes tree. Its code root (`CODE`, `docs/.agent/.code-root`, else the project itself) is the checkout the corpus cites -- a repository elsewhere, possibly on a WSL share.
Files of the code root's checkouts, primary or worktree (a `.code-root` other than the project), are keyed under the reserved prefix `@code/`: `src/main/java/com/x/Foo.java` of the code root is `docs/.agent/hidden-note/@code/src/main/java/com/x/Foo.java`, identity `@code.src.main.java.com.x.Foo`. Every other file keeps its project-relative key, a worktree of the project included. The rule is `_project.index_key`, the hooks' rule (`indexKey` in lib/paths.mjs). A project file or directory named `@code` is refused.
`--checkout DIR` (extract, pending) reads markers from a worktree of the code root instead of its primary checkout. Every other command, `stale` included, judges the primary checkout only.

Notes are keyed by *qualified name*, never line number: a stub is regenerated freely, and a note must not follow the formatting. A symbol that disappears produces an orphan, and an orphan blocks the write -- a renamed symbol nearly always still wants its note, so re-homing it is a decision, not a cleanup.

  sync           regenerate signatures, carry notes across   (read-only unless --write)
  drift          what changed since the last sync            (read-only)
  query          read notes back                             (read-only)
  migrate-store  copy every stub's notes into `.note` files  (read-only unless --write)

**`.note` store.** One per annotated source file, at the stub's own path with suffix `.note`: a `## <symbol>` heading (the name below the file's identity, `<module>` for the file's own note) and the note text under it, symbols in source order. A note line that would read as a heading is written with a leading backslash. Every other command still reads the stubs.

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

from _lang import Backend, Cut, Symbol, backend_for, backends, source_suffixes, stub_suffixes
from _project import CODE_PREFIX, NOTES as NOTES_REL, NOTES_HASHES, NOTES_INDEX, canon_path, code_files, code_key, code_root, git_checkout, index_key, repo_root

PROJECT = repo_root()  # the corpus root: docs/ and the notes tree live here
CODE = code_root(PROJECT, None)  # the code checkout the corpus cites; the project itself without .code-root
CHECKOUT = CODE  # the checkout whose files are read: --checkout of extract and pending, else CODE. Every other command judges the primary checkout only
NOTES = PROJECT / "docs" / NOTES_REL
BACKENDS = backends()
SOURCE_SUFFIXES = source_suffixes()
STUB_SUFFIXES = stub_suffixes()


def _same(a: Path, b: Path) -> bool:
    return canon_path(a) == canon_path(b)


@dataclass(frozen=True)
class _Mod:
    """One annotatable source file: its identity, where it lives, which language reads it.

    `key` is the file's index key (`_key`) and its place in the notes tree. `root`: the checkout it was found in. `overlay`: the primary checkout underneath a worktree run, present so the index keeps the notes of files the worktree lacks; never scanned for markers.
    """

    module: str
    source: Path
    backend: Backend
    key: str
    root: Path
    overlay: bool = False


def _key(path: Path) -> str:
    """Index key of a source file: `_project.index_key`, the hooks' rule. A file no rule places stops the run: its notes would be filed where no hook looks."""
    found = index_key(PROJECT, path)
    if not isinstance(found, dict):
        raise SystemExit(f"{path}: no notes key ({found}): neither a checkout of the project nor of its code root")
    return found["key"]


def _ident(key: str) -> str:
    """Identity for an index key: dotted, suffix and leading dots stripped.

    One rule for every tree and every language. `src/resonforge/audio/buffer.py` is `src.resonforge.audio.buffer` and `scripts/.agent/query/run.py` is `scripts.agent.query.run` -- the dot goes because `.agent.query.run` is not a legal dotted name, and nothing else changes. A code-root file is `@code.src.resonforge.audio.buffer`.
    Anchoring on a package root instead would give `src/` a shorter name than everywhere else, which is the kind of exception that makes the next tree the special case.
    """
    return ".".join(p.lstrip(".") for p in Path(key).with_suffix("").parts)


def _top(identity: str) -> str:
    """The tree an identity sits in: its first part, and under `@code` the first part below it -- `@code` alone would be the whole code root."""
    parts = identity.split(".")
    return ".".join(parts[:2] if parts[0] == CODE_PREFIX else parts[:1])


def _walks(checkout: Path) -> list[tuple[Path, bool]]:
    """(root, overlay) of every tree a run reads: the project; the code root's primary checkout when `checkout` is another one; `checkout` itself when it is not the project."""
    walks = [(PROJECT, False)]
    if not _same(CODE, PROJECT) and not _same(CODE, checkout):
        walks.append((CODE, True))
    if not _same(checkout, PROJECT):
        walks.append((checkout, False))
    return walks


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


@functools.cache
def _registry(checkout: Path) -> dict[str, _Mod]:
    """Every annotatable file by identity, for a run whose code files are read from `checkout`. Later trees win: the checkout over the primary underneath it."""
    walks = _walks(checkout)
    out: dict[str, _Mod] = {}
    for root, overlay in walks:
        if len(walks) > 1 and not root.is_dir():
            raise SystemExit(f"{root} is not a directory (docs/.agent/.code-root names the code root)")
        inner = [r for r, _o in walks if r != root and r.is_relative_to(root)]  # a code root nested in the project is swept by its own walk
        for path in code_files(root, suffixes=SOURCE_SUFFIXES):
            backend = backend_for(path)
            if backend is None or backend.skip(path) or any(path.is_relative_to(r) for r in inner):
                continue
            key = _key(path)
            if len(walks) > 1 and _same(root, PROJECT) and key.split("/", 1)[0] == CODE_PREFIX:
                raise SystemExit(f"{path}: a project file or directory named '{CODE_PREFIX}' collides with the code root's key prefix; rename it")
            module = _ident(key)
            out[module] = _Mod(module, path, backend, key, root, overlay)
    return out


def _reg() -> dict[str, _Mod]:
    return _registry(CHECKOUT)


def _rel(module: str) -> Path:
    """Notes-tree-relative path of the module's source, suffix stripped. The mirror's shape."""
    return Path(_reg()[module].key).with_suffix("")


def _module_of_source(key: str) -> str | None:
    """Module owning an index key, as the index and git report it."""
    return next((m for m, e in _reg().items() if e.key == key), None)


def _stub_files() -> list[Path]:
    return sorted(p for suffix in STUB_SUFFIXES for p in NOTES.rglob(f"*{suffix}")) if NOTES.is_dir() else []


def _stub_identity(stub: Path) -> str:
    """Identity a stub claims by where it sits. The mirror is the only thing consulted."""
    return ".".join(p.lstrip(".") for p in stub.relative_to(NOTES).with_suffix("").parts)


@functools.cache
def _stub_paths() -> dict[str, Path]:
    """Every stub in the tree by the identity it claims, source present or not.

    A renamed-away module is not in the registry -- it has no source file -- but its stub is exactly what `stale`, `renames` and `rehome` have to find.
    The identity cannot simply be inverted back to a path: stripping the dot from `.agent` is lossy, so `scripts.agent` could name either `scripts/agent` or `scripts/.agent`. Reading the tree answers it without guessing.
    """
    return {_stub_identity(p): p for p in _stub_files()}


def _stub_path(module: str) -> Path:
    """Where this module's stub sits: mirrored from its source when it has one, else wherever the tree already holds it."""
    if module in _reg():
        entry = _reg()[module]
        return NOTES / _rel(module).with_suffix(entry.backend.stub_suffix)
    return _stub_paths().get(module, NOTES / Path(*module.split(".")))


def _backend_of(module: str) -> Backend:
    if module in _reg():
        return _reg()[module].backend
    b = backend_for(_stub_path(module))
    if b is None:
        raise SystemExit(f"{module}: no language backend for {_stub_path(module)}")
    return b


def _owning_module(qualified: str) -> str | None:
    """Module of a note key, by longest prefix. Keys are `<identity>.<symbol>`, both trees."""
    parts = qualified.split(".")
    reg = _reg()
    while parts:
        if ".".join(parts) in reg:
            return ".".join(parts)
        parts.pop()
    return None


def _default_package() -> str | None:
    """The `--package` default: the first backend with an unambiguous answer, in registration order.

    Whole-repo runs are rarely what you want -- annotate a subtree at a time -- but guessing wrong is worse than not guessing, so ambiguity leaves --package required.
    The project's own tree only: a code root's files are `@code.<path>` and are always named, since the project and its code root are two trees to choose between.
    """
    return next((p for b in BACKENDS.values() if (p := b.default_package(PROJECT))), None)


def _src_path(module: str, checkout: Path) -> Path:
    entry = _registry(checkout).get(module)
    # A module that is not in the registry has no source file; returning a path that cannot exist keeps every `.exists()` caller working without a second code path.
    return entry.source if entry else PROJECT / "\0nonexistent"


def _read(path: Path) -> str:
    # `newline=""`: the text keeps its own line endings, so a strip can write them back unchanged instead of turning a CRLF file into a whole-file diff.
    with path.open(encoding="utf-8", errors="ignore", newline="") as f:
        return f.read()


def _load_src(module: str) -> dict[str, Symbol]:
    return _reg()[module].backend.parse(_read(_src_path(module, CHECKOUT)), module)


def _docs(module: str) -> dict[str, str]:
    """Existing notes for a module, read from its stub."""
    stub = _stub_path(module)
    return _stub_notes(stub, module, _backend_of(module)) if stub.exists() else {}


def _stub_notes(stub: Path, module: str, backend: Backend) -> dict[str, str]:
    """Notes one stub holds, by qualified name.

    A stub that exists but will not parse is fatal, never "no notes": regenerating over it would destroy every note it holds, and the failure would look like a clean run.
    """
    try:
        members = backend.parse(_read(stub), module)
    except Exception as exc:  # each parser raises its own types on bad syntax
        raise SystemExit(
            f"{stub} exists but does not parse ({exc}).\n"
            "Repair it by hand; refusing to regenerate over unreadable notes."
        ) from exc
    return {name: s.doc.value for name, s in members.items() if s.doc}


def _modules(package: str) -> list[str]:
    """Every module under a dotted prefix. `scripts` and `src.resonforge.audio` both work."""
    return sorted(m for m in _reg() if m == package or m.startswith(f"{package}."))


# --- .note store ----------------------------------------------------------------------
#
# Notes without signatures: `## <symbol>` + text, one file per source file. Same {qualified name: text} map as `_docs`.
NOTE_SUFFIX = ".note"
MODULE_HEADING = "<module>"  # the file's own note; `<` starts no symbol name
# A note line reading as a heading gains one backslash on write and loses it on read; one already escaped gains another, so every text round-trips.
_HEADING_LIKE = re.compile(r"^(\\*## )", re.MULTILINE)
_ESCAPED = re.compile(r"^\\(\\*## )", re.MULTILINE)


def _store_path(module: str) -> Path:
    return _stub_path(module).with_suffix(NOTE_SUFFIX)


def _symbol(module: str, name: str) -> str:
    """Heading of a note: the qualified name below its module."""
    return MODULE_HEADING if name == module else name.removeprefix(f"{module}.")


def _store_order(module: str, notes: dict[str, str]) -> list[str]:
    """Names in source order. One the source no longer has (renamed, file gone) goes last, in the order given."""
    symbols = _load_src(module) if module in _reg() else {}
    return sorted(notes, key=lambda n: (0, symbols[n].lineno) if n in symbols else (1, 0))


def _store_read(module: str) -> dict[str, str]:
    """Notes of a module from its `.note` file. Text outside a heading, or a heading twice, is fatal: either would drop a note silently."""
    path = _store_path(module)
    if not path.exists():
        return {}
    sections: dict[str, list[str]] = {}
    body: list[str] | None = None
    for line in path.read_text(encoding="utf-8").split("\n"):
        if line.startswith("## "):
            symbol = line[3:].strip()
            name = module if symbol == MODULE_HEADING else f"{module}.{symbol}"
            if name in sections:
                raise SystemExit(f"{path}: '## {symbol}' appears twice; merge the two by hand")
            body = sections[name] = []
        elif body is not None:
            body.append(line)
        elif line.strip():
            raise SystemExit(f"{path}: text before the first '## ' heading; repair by hand")
    return {name: _ESCAPED.sub(r"\1", "\n".join(lines).strip("\n")) for name, lines in sections.items()}


def _store_write(module: str, notes: dict[str, str]) -> None:
    """Replace a module's `.note` file; no notes, no file."""
    path = _store_path(module)
    if not notes:
        path.unlink(missing_ok=True)
        return
    sections = []
    for name in _store_order(module, notes):
        text = _HEADING_LIKE.sub(r"\\\1", notes[name].strip("\n"))
        sections.append(f"## {_symbol(module, name)}\n{text}\n")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(sections), encoding="utf-8", newline="\n")


def cmd_migrate_store(args: argparse.Namespace) -> int:
    """Every stub's notes into its `.note` file, stranded stubs included. Stubs are left in place and stay authoritative, so a rerun rewrites from them.

    Walks stub files, not source modules: each is parsed by its own suffix, so a stub whose source changed language or vanished is still read.
    """
    found: dict[str, list[tuple[Path, dict[str, str]]]] = {}
    for stub in _stub_files():
        module = _stub_identity(stub)
        found.setdefault(module, []).append((stub, _stub_notes(stub, module, backend_for(stub))))
    plan: dict[str, dict[str, str]] = {}
    for module, stubs in sorted(found.items()):
        annotated = [(stub, notes) for stub, notes in stubs if notes]
        if len(annotated) > 1:
            raise SystemExit(f"{' and '.join(str(s) for s, _n in annotated)}: annotated stubs sharing one identity '{module}' "
                             "would share one .note file; merge them by hand")
        plan[module] = annotated[0][1] if annotated else {}
    for module, notes in plan.items():
        if notes:
            print(f"{_store_path(module).relative_to(PROJECT).as_posix()}  ({len(notes)} notes)")
            for name in _store_order(module, notes):
                print(f"    {_symbol(module, name)}")
    print(f"\n{sum(map(len, plan.values()))} notes in {sum(1 for n in plan.values() if n)} files")
    if not args.write:
        print("read-only; pass --write to write the .note files")
        return 0
    for module, notes in plan.items():
        _store_write(module, notes)
    print("written; stubs left in place")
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
    stub_notes: dict[str, dict[str, str]],
    affirmed: set[str],
    retire: set[str],
    *,
    where: str,
) -> None:
    """Re-home `old` onto `target` (a symbol) or `module` (a whole file), in place.

    One implementation for both entry points. `@@move` reaches it from inside an edit; the `move` command reaches it from a report, which is where a re-home is actually decided -- at stop time, usually with the file nowhere near context.
    """
    tree = _all_notes()
    notes = stub_notes.setdefault(module, dict(_docs(module)))
    # The module test comes first: a module's own file-level note is keyed by the module's name, so `old` can be both a note and a module at once, and the whole-file move is the one that carries everything -- the module note included, as the empty-suffix case below.
    # Tested the other way round, a git rename proposal on an annotated file re-homed the file note alone and left every other note stranded.
    if any(m == old for m, _ in tree.values()) and target == module:
        # A module path: the file was renamed or moved. Re-home every note in it by swapping the module prefix, which is exactly what a file rename does to a qualified name.
        # Anything with no counterpart in the new file stays behind and is reported -- a rename that also deleted a symbol is two changes, and the second is not ours to guess at.
        objs = _load_src(module)
        moved = 0
        for name, (src_module, text) in sorted(tree.items()):
            if src_module != old:
                continue
            landed = f"{module}{name[len(old):]}"
            if landed in objs:
                notes[landed] = text
                affirmed.add(landed)
                moved += 1
        retire.add(old)
        print(f"         {moved} notes re-homed {old} -> {module}")
        return
    if old in tree:  # one symbol, from anywhere in the tree
        src_module, text = tree[old]
        notes[target] = text
        affirmed.add(target)
        stub_notes.setdefault(src_module, dict(_docs(src_module))).pop(old, None)
        print(f"         re-homed {old} -> {target}")
        return
    raise SystemExit(f"{where}: move source '{old}' matches no note and no annotated module")


def _commit(stub_notes, affirmed, retire) -> int:
    """Write the stubs for every package touched, retire emptied ones, republish the index.

    Only packages with a source file regenerate: a stranded module in `stub_notes` (a note moved *out* of it) has nothing to regenerate from, and its stub is retired or deleted by hand as the STRANDED report says.
    """
    packages = {m.rsplit(".", 1)[0] if "." in m else m for m in stub_notes if m in _reg()}
    for package in sorted(packages):
        if _regenerate(package, write=True, accept_orphans=False, verbose=False,
                       overrides=stub_notes) != 0:
            return 1
    for module in sorted(retire):
        _stub_path(module).unlink(missing_ok=True)
        print(f"retired {_stub_path(module).relative_to(PROJECT)}")
    _write_index(affirmed)
    return 0


def cmd_move(args: argparse.Namespace) -> int:
    """Re-home a note without touching the source file.

    The marker form costs a Read plus an Edit and then a second write pass to strip what it just wrote; this is one call and leaves the source alone. It is the cheaper answer to a report, which is the situation a re-home almost always arrives from.
    Pairs from stdin, so an ambiguous bulk rename -- several symbols whose bodies are byte-identical, which no digest can tell apart -- is still one call.
    """
    if args.stdin:
        words = sys.stdin.read().split()
        if len(words) % 2:
            raise SystemExit(f"stdin holds {len(words)} words; pairs must come two at a time")
        pairs = list(zip(words[::2], words[1::2], strict=True))
    elif args.old and args.new:
        pairs = [(args.old, args.new)]
    else:
        raise SystemExit("give OLD and NEW, or --stdin with whitespace-separated pairs")

    stub_notes: dict[str, dict[str, str]] = {}
    affirmed: set[str] = set()
    retire: set[str] = set()
    for old, new in pairs:
        # By identity prefix, not by stripping until a path exists: a script's notes are keyed `scripts.agent.query.run.foo`, and nested classes make the walk more than one step.
        module = _owning_module(new)
        if not module:
            raise SystemExit(f"no source file under '{new}'")
        _move(old, new, module, stub_notes, affirmed, retire, where="move")
    print(f"\n{len(pairs)} move(s)")
    if not args.write:
        print("read-only; pass --write to apply")
        return 0
    return _commit(stub_notes, affirmed, retire)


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

    The `@@drop` marker cannot reach those: it is written at the symbol, and a deleted function has nowhere to put one. `--accept-orphans` discards *every* orphan in the run -- a blunt instrument for one deliberate deletion. Naming them is the point.
    """
    if not INDEX.exists():
        print("no notes yet")
        return 0
    index = json.loads(INDEX.read_text(encoding="utf-8"))
    stub_notes: dict[str, dict[str, str]] = {}
    missing = []
    for name in args.names:
        key = next((k for k, notes in index.items() if name in notes), None)
        if key is None:
            missing.append(name)
            continue
        module = _module_of_source(key)
        if module is None:
            continue
        notes = stub_notes.setdefault(module, dict(_docs(module)))
        print(f"drop    {name}\n        {notes[name].strip().splitlines()[0]}")
        notes.pop(name, None)
    if missing:
        raise SystemExit("no note filed under: " + ", ".join(missing))
    print(f"\n{len(args.names)} note(s)")
    if not args.write:
        print("read-only; pass --write to delete -- the note text goes with them")
        return 0
    return _commit(stub_notes, set(), set())


def _stale_names() -> list[str]:
    """Qualified names whose span digest no longer matches the affirmed one."""
    if not HASHES.exists() or not INDEX.exists():
        return []
    stored = json.loads(HASHES.read_text(encoding="utf-8"))["symbols"]
    index = json.loads(INDEX.read_text(encoding="utf-8"))
    out = []
    for key, notes in index.items():
        module = _module_of_source(key)
        if module is None:
            continue
        current = _spans(module)
        out += [n for n in notes if n in stored and n in current and stored[n] != current[n]]
    return out


def cmd_extract(args: argparse.Namespace) -> int:
    stub_notes: dict[str, dict[str, str]] = {}
    edits: dict[Path, str] = {}
    packages: set[str] = set()
    affirmed: set[str] = set()
    retire: set[str] = set()
    found = 0

    for module in _marked():
        path = _src_path(module, CHECKOUT)
        entries = _doc_notes(module)
        if not entries:
            continue  # `@@` in prose or a string, not a marker
        packages.add(module.rsplit(".", 1)[0] if "." in module else module)
        notes = stub_notes.setdefault(module, dict(_docs(module)))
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
                _move(arg, target, module, stub_notes, affirmed, retire, where=f"{path}:{e['marker']}")
            elif op == "replace":
                notes[target] = body
            else:
                notes[target] = f"{notes[target]}\n\n{body}" if target in notes else body
        edits[path] = _reg()[module].backend.strip(_read(path), _cuts(entries))

    print(f"\n{found} markers in {len(edits)} files")
    if not found:
        return 0
    if not args.write:
        print("read-only; pass --write to apply")
        return 0

    # Order is the safety property: the note reaches the stub and is verified there before the only other copy is removed from source. A failure between the two leaves the note duplicated, which is recoverable; the reverse order loses it.
    # Writing goes through _regenerate, the same path `sync` uses. Transplanting onto the existing stub instead would be a second route to the same result -- and a wrong one: transplant skips a symbol that already has a docstring, so replace and append would both silently no-op.
    # Regenerating the marked module's *parent* package pulls its siblings through too. That is sync's normal behaviour and harmless -- their notes are read back out of their own stubs -- but it is why a marker on a top-level module costs a whole-package stub run.
    for package in sorted(packages):
        if _regenerate(package, write=True, accept_orphans=False, verbose=False,
                       overrides=stub_notes) != 0:
            return 1

    for path, text in edits.items():
        backend = backend_for(path)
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
                "The notes are already in the stubs, so nothing is lost -- delete the markers by hand."
            )
        path.write_text(text, encoding="utf-8", newline="")

    for module in sorted(retire):
        _stub_path(module).unlink(missing_ok=True)
        print(f"retired {_stub_path(module).relative_to(PROJECT)}")

    # Last, and only now: the digests must describe the source as it will sit on disk, with the markers already gone.
    _write_index(affirmed)
    print(f"wrote {len(stub_notes)} stubs, stripped {len(edits)} source files")
    return 0


def _regenerate(
    package: str,
    *,
    write: bool,
    accept_orphans: bool,
    verbose: bool,
    overrides: dict[str, dict[str, str]] | None = None,
) -> int:
    """Rebuild the stub tree from source, carrying notes across by qualified name.

    `overrides[module]` replaces that module's note map wholesale -- extract hands over the map it has already merged, so a dropped note is simply an absent key. Everything else reads its notes back out of the existing stubs.
    Each backend writes its own files' stubs in one call, so a language whose generator is a batch tool (stubgen) pays its startup once per package.
    """
    overrides = overrides or {}
    modules = _modules(package)
    if not modules:
        print(f"no source files under '{package}'")
        return 1
    texts: dict[str, str] = {}
    for backend in BACKENDS.values():
        by_root: dict[Path, dict[str, Path]] = {}  # identities are relative to the checkout a file was found in
        for m in modules:
            if _reg()[m].backend is backend:
                by_root.setdefault(_reg()[m].root, {})[m] = _reg()[m].source
        for root, mine in by_root.items():
            texts.update(backend.stubs(mine, root))
    carried = orphaned = added = 0
    pending: list[tuple[Path, str, Backend, str]] = []
    for module in modules:
        backend = _reg()[module].backend
        new = backend.parse(texts[module], module)
        old = overrides[module] if module in overrides else _docs(module)
        orphans = sorted(set(old) - set(new))
        fresh = sorted(n for n in new if n not in old)
        keep = {k: v for k, v in old.items() if k in new}
        carried += len(keep)
        orphaned += len(orphans)
        added += len(fresh)
        for name in orphans:
            print(f"ORPHAN  {name}\n        {old[name].strip().splitlines()[0]}")
        if verbose:
            for name in fresh:
                print(f"new     {name}")
        pending.append((_stub_path(module), backend.transplant(texts[module], keep, module), backend, module))

    print(f"\n{package}: {carried} notes carried, {orphaned} orphaned, {added} unannotated symbols")
    if not write:
        print("read-only; pass --write to apply")
        return 0
    if orphaned and not accept_orphans:
        print("refusing to write: re-home the orphaned notes first, or pass --accept-orphans")
        return 1
    for dest, text, backend, module in pending:
        try:
            backend.parse(text, module)
        except Exception as exc:
            raise SystemExit(f"{dest}: generated stub does not parse ({exc}); nothing written") from exc
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, encoding="utf-8")
    print(f"wrote {len(pending)} stubs under {NOTES.relative_to(PROJECT)}")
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
    """Stubs whose source file is gone: (stub path, module).

    A renamed or deleted file leaves its stub holding the only copy of every note in it, and the orphan guard cannot see it -- orphans are computed per module, and a module with no source is never visited. Without this the notes are not lost so much as unreachable, and the run that stranded them reports success.
    """
    return [(stub, module) for module, stub in sorted(_stub_paths().items()) if module not in _reg()]


def _report_stranded() -> int:
    for stub, module in _stranded():
        first = next(iter(_docs(module).values()), "").strip().splitlines()
        print(f"STRANDED {module}  ({stub.relative_to(PROJECT)} has no source file)"
              + (f"\n         {first[0]}" if first else ""))
    n = len(_stranded())
    if n:
        print(f"{n} stub(s) whose source is gone -- if the file was renamed, put "
              f"`@@move <old.module>` in the new one's file-level doc; if deleted, delete the stub.")
    return n


def _all_notes() -> dict[str, tuple[str, str]]:
    """Every note in the tree: qualified name -> (module, text).

    `@@move` searches this rather than the target module's own map: a symbol that moved between files is the ordinary case, and looking only where it landed can never find it. Stranded stubs are included -- theirs are exactly the notes a move is looking for.
    """
    out: dict[str, tuple[str, str]] = {}
    for module in sorted(_stub_paths()):
        for name, text in _docs(module).items():
            out[name] = (module, text)
    return out


def _write_index(affirmed: set[str] | None = None) -> None:
    """Publish the derived state the fast readers use: notes by file, plus source digests.

    The read-side hooks fire on every Read and every Edit, so they cannot afford `uv run` plus a parser load -- a second of latency per tool call would cost far more than the notes are worth. They read these instead: two small JSON files, no Python, no dependency resolution.
    Notes are rebuilt wholesale from the tree, so the index cannot accumulate a stale entry.
    Digests are *merged*, and that asymmetry is the whole staleness mechanism: a digest records the source as it stood when the note was last affirmed -- written, edited, or `@@ok`-ed -- so a later edit to that symbol makes the two differ and the note is flagged as possibly describing code that no longer exists. Rebuilding them wholesale would re-stamp every note on every write and the flag could never fire.
    """
    _stub_paths.cache_clear()  # stubs were just written or removed; the cached listing predates them
    index: dict[str, dict[str, str]] = {}
    modules: dict[str, str] = {}
    # A stranded stub has no source to key an index entry on or to digest. Skipping it here keeps the index publishable; _report_stranded is what makes it visible.
    for module in sorted(_stub_paths()):
        if module not in _reg():
            continue
        notes = _docs(module)
        if notes:
            key = _reg()[module].key
            index[key] = notes
            modules[key] = module
    INDEX.write_text(json.dumps(index, indent=1, ensure_ascii=False), encoding="utf-8")

    prior = json.loads(HASHES.read_text(encoding="utf-8")) if HASHES.exists() else {}
    symbols = {k: v for k, v in prior.get("symbols", {}).items()
               if any(k in notes for notes in index.values())}
    for key, module in modules.items():
        current = _spans(module)
        for name in index[key]:
            if name in current and (name not in symbols or name in (affirmed or ())):
                symbols[name] = current[name]
    # File-level digests exist so the Stop hook can answer "could anything be stale?" without starting Python at all; only a file whose digest moved is worth the precise per-symbol comparison.
    files = {key: _digest(_read(_src_path(modules[key], CHECKOUT))) for key in index}
    # Body digests are the rename-matching key and follow the same affirm-time rule as the span digests: what the code looked like when the note was last vouched for.
    bodies = {k: v for k, v in prior.get("bodies", {}).items() if any(k in notes for notes in index.values())}
    for key, module in modules.items():
        current = _bodies(module)
        for name in index[key]:
            if name in current and (name not in bodies or name in (affirmed or ())):
                bodies[name] = current[name]
    HASHES.write_text(json.dumps({"files": files, "symbols": symbols, "bodies": bodies}, indent=1), encoding="utf-8")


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
            names = None if overlay else git_checkout(root, "diff", "--cached", "--name-only", "--diff-filter=ACM")
            if names is not None:
                asked = True
                staged |= {(root / line).resolve() for line in names.split() if line.endswith(SOURCE_SUFFIXES)}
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
    where = _reg()[marked[0]].key
    print(f"\n{len(marked)} file(s) carry unextracted notes, e.g. {where}")
    print("They are readable in the source as they stand. To move them into the stubs:")
    print(f'  uv run "{Path(__file__).resolve()}" extract' + (f' --checkout "{CHECKOUT}"' if not _same(CHECKOUT, CODE) else "") + " --write")
    print("then re-stage the files it rewrites.")
    return 1


def cmd_stale(args: argparse.Namespace) -> int:
    """Notes whose symbol's source moved since the note was last affirmed."""
    if not HASHES.exists():
        print("no digests yet; run `extract --write` or `sync --write` first")
        return 0
    stored = json.loads(HASHES.read_text(encoding="utf-8"))["symbols"]
    index = json.loads(INDEX.read_text(encoding="utf-8"))
    # Stranded first, and skipped below. A file rename leaves the index pointing at a source that is gone, and reaching it mid-comparison would die on exactly the change this report exists to report.
    stranded = _report_stranded()
    hits = 0
    for key, notes in index.items():
        module = _module_of_source(key)
        if module is None:
            continue
        current = _spans(module)
        for name in notes:
            if name in stored and name in current and stored[name] != current[name]:
                hits += 1
                print(f"STALE   {name}\n        {notes[name].strip().splitlines()[0]}")
    # A symbol renamed in place is neither STALE (it is not in the current spans at all) nor STRANDED (its file is right there). Without this it was the one loss the Stop hook could not see.
    lost = _lost_notes()
    stranded_modules = {m for _s, m in _stranded()}
    in_place = {n: t for n, t in lost.items() if not any(n == m or n.startswith(f"{m}.") for m in stranded_modules)}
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


def _git_renames(root: Path) -> dict[str, tuple[str, str]]:
    """Index key of old -> (key of new, score) for the renames git can pair in the repository at `root`, as `R<score> old new`.

    Only the staged index pairs: an untracked new file is not a rename candidate, so an unstaged move reads as ` D old` + `?? new` and git offers nothing.
    Similarity, not name, is what git matches on, so a file that was moved *and* had a symbol renamed still pairs (measured at R095 on a 30-line file) -- the pairing survives exactly the case where matching by qualified name cannot.
    """
    parts = (git_checkout(root, "diff", "--cached", "-M", "--name-status", "-z") or "").split("\0")
    renames = {}
    i = 0
    while i < len(parts) - 2:
        if parts[i].startswith("R"):
            # "R095" -> keep the score: it is git's similarity judgement, the only match degree anywhere in this tool, and it is what tells a certain pairing from a marginal one before you accept it.
            renames[_key(root / parts[i + 1])] = (_key(root / parts[i + 2]), parts[i][1:] or "100")
            i += 3
        else:
            i += 2
    return renames


def _renames() -> dict[str, tuple[str, str]]:
    """`_git_renames` over every repository the run reads. A rename across two of them is two changes, never a pair."""
    return {old: new for root, overlay in _walks(CHECKOUT) if not overlay for old, new in _git_renames(root).items()}


def _lost_notes() -> dict[str, str]:
    """Notes whose symbol no longer resolves: gone with its file, or renamed in place."""
    index = json.loads(INDEX.read_text(encoding="utf-8")) if INDEX.exists() else {}
    lost: dict[str, str] = {}
    for key, notes in index.items():
        module = _module_of_source(key)
        if module is None:
            lost.update(notes)
            continue
        current = _spans(module)
        lost.update({n: t for n, t in notes.items() if n not in current})
    return lost


def cmd_renames(args: argparse.Namespace) -> int:
    """Propose where lost notes went. Proposals only -- see the module docstring on why.

    Two independent signals, neither of which needs the author to have written anything:
      digest  the note's symbol was affirmed against a source span, and exactly one symbol in the repo now has that same span. Byte-identical body under a new name is a rename. Required to be unique: two functions whose bodies are both `return None` share a digest and must never be paired on that basis.
      git     the file was staged as a rename. File-level only, and it says nothing about which symbol inside became which.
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
    stub_notes: dict[str, dict[str, str]] = {}
    affirmed: set[str] = set()
    retire: set[str] = set()
    for old, new, _why in proposals:
        module = _owning_module(new)
        if not module:
            print(f"skip {old}: no source file under {new}")
            continue
        _move(old, new, module, stub_notes, affirmed, retire, where="renames --accept")
    return _commit(stub_notes, affirmed, retire)


def _proposals(lost: dict[str, str], renames: dict[str, tuple[str, str]]):
    """(proposals, ambiguous) -- see cmd_renames for what the two signals are and why."""
    stored = json.loads(HASHES.read_text(encoding="utf-8")).get("bodies", {})
    # Candidate digests from every top-level tree that holds notes or gained a renamed file. Only reached when something is actually lost, so the cost lands on a rare path. No `src/` prefix here: a rename inside scripts/ or test/ is the same event.
    roots = {_top(n) for n in lost} | {
        _top(_ident(v))
        for v, _score in renames.values() if _ident(v) in _reg()
    }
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
        if not (old.endswith(SOURCE_SUFFIXES) and new.endswith(SOURCE_SUFFIXES)):
            continue
        om, nm = _ident(old), _ident(new)
        if om != nm and _stub_path(om).exists():
            proposals.append((om, nm, f"git: staged file rename, similarity {score}%"))
    return proposals, ambiguous


def cmd_rehome(args: argparse.Namespace) -> int:
    """Move a stub subtree to follow a moved or renamed source directory.

    `@@move` cannot cover this: a directory move edits no file's contents, so there is nowhere to put a marker. Nothing but the paths change -- a note's qualified name is derived from where its stub sits, so relocating the files renames every note in them.
    """
    old, new = _stub_path(args.old), _stub_path(args.new)

    # A dotted prefix names a directory in the mirror through any module under it, because the mirror's shape is the repository's and not the dotted name's -- `scripts.agent.query` is `docs/.agent/hidden-note/scripts/.agent/query`, dot restored.
    def _dir_of(prefix: str) -> Path:
        under = _modules(prefix)
        if not under:
            return NOTES / Path(*prefix.split("."))
        depth = len(prefix.split("."))
        first = _rel(under[0])
        return NOTES / Path(*first.parts[: len(first.parts) - (len(under[0].split(".")) - depth)])

    old_dir, new_dir = _dir_of(args.old), _dir_of(args.new)
    if old.exists():
        pairs = [(old, new)]
    elif old_dir.is_dir():
        # Nesting either way makes the move ambiguous: files already at the destination are inside the source and would be moved into themselves, and a partially applied run is indistinguishable from a finished one. Name the exact subtrees instead.
        if old_dir in new_dir.parents or new_dir in old_dir.parents:
            raise SystemExit(f"'{args.new}' is nested inside '{args.old}' (or the reverse); "
                             "move the specific subtrees rather than the enclosing one")
        pairs = [(p, new_dir / p.relative_to(old_dir)) for p in sorted(old_dir.rglob("*")) if p.is_file()]
    else:
        raise SystemExit(f"no stub or stub directory for '{args.old}' under {NOTES.relative_to(PROJECT)}")

    for src, dest in pairs:
        exists = " (destination exists -- refusing)" if dest.exists() else ""
        print(f"{src.relative_to(NOTES)} -> {dest.relative_to(NOTES)}{exists}")
    if any(dest.exists() for _src, dest in pairs):
        raise SystemExit("refusing to overwrite an existing stub; resolve by hand")
    if not args.write:
        print(f"\n{len(pairs)} stub(s); read-only, pass --write to apply")
        return 0
    for src, dest in pairs:
        dest.parent.mkdir(parents=True, exist_ok=True)
        src.rename(dest)
    if old_dir.is_dir() and not any(old_dir.rglob("*")):
        old_dir.rmdir()
    _stub_paths.cache_clear()
    _write_index()
    print(f"\nmoved {len(pairs)} stub(s); run `sync --write --package {args.new.split('.')[0]}` "
          "to re-check them against the source")
    return 0


def cmd_sync(args: argparse.Namespace) -> int:
    rc = _regenerate(args.package, write=args.write, accept_orphans=args.accept_orphans,
                     verbose=args.verbose)
    if rc == 0 and args.write:
        _stub_paths.cache_clear()
        _write_index()
    return rc


def cmd_drift(args: argparse.Namespace) -> int:
    return _regenerate(args.package, write=False, accept_orphans=False, verbose=args.verbose)


def cmd_query(args: argparse.Namespace) -> int:
    if args.all:
        notes = [(name, text) for name, (_module, text) in _all_notes().items()]
    else:
        notes = [item for module in _modules(args.package) for item in _docs(module).items()]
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
    if not args.package:
        raise SystemExit("--package is required here: no single package could be inferred "
                         f"(languages: {', '.join(BACKENDS)})")


def main() -> int:
    global CHECKOUT
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument(
        "--package",
        default=_default_package(),
        help="dotted path prefix, e.g. src.pkg or src.main.java.com.x; `@code.src.pkg` for the code root (default: %(default)s)",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sync = sub.add_parser("sync", help="regenerate signatures, carry notes across")
    p_sync.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_sync.add_argument("--accept-orphans", action="store_true", help="write even though notes lost their symbol")
    p_sync.add_argument("-v", "--verbose", action="store_true", help="also list unannotated symbols")
    p_sync.set_defaults(func=cmd_sync, needs_package=True)

    p_drift = sub.add_parser("drift", help="report only: what changed since the last sync")
    p_drift.add_argument("-v", "--verbose", action="store_true", help="also list unannotated symbols")
    p_drift.set_defaults(func=cmd_drift, needs_package=True)

    p_extract = sub.add_parser("extract", help="move @@ markers from source doc blocks into the stubs")
    p_extract.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_extract.add_argument("--checkout", metavar="DIR", help="read the code root's markers from this worktree of it (default: the code root)")
    p_extract.set_defaults(func=cmd_extract)

    p_renames = sub.add_parser("renames", help="propose where lost notes went (read-only)")
    p_renames.add_argument("--accept", action="store_true", help="apply every proposal (needs --write)")
    p_renames.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_renames.set_defaults(func=cmd_renames)

    p_move = sub.add_parser("move", help="re-home a note without editing the source file")
    p_move.add_argument("old", nargs="?", help="qualified name, or dotted module, the note is filed under now")
    p_move.add_argument("new", nargs="?", help="qualified name, or dotted module, it should be filed under")
    p_move.add_argument("--stdin", action="store_true", help="read whitespace-separated OLD NEW pairs instead")
    p_move.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_move.set_defaults(func=cmd_move)

    p_rehome = sub.add_parser("rehome", help="move a stub or stub directory to follow moved source")
    p_rehome.add_argument("old", help="dotted module or package the stubs are filed under now")
    p_rehome.add_argument("new", help="dotted module or package they should be filed under")
    p_rehome.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_rehome.set_defaults(func=cmd_rehome)

    p_ok = sub.add_parser("ok", help="affirm notes in bulk: code moved, the notes still hold")
    p_ok.add_argument("names", nargs="*", help="qualified names to affirm")
    p_ok.add_argument("--all", action="store_true", help="every currently-stale note")
    p_ok.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_ok.set_defaults(func=cmd_ok)

    p_drop = sub.add_parser("drop", help="delete notes by name, including ones whose symbol is gone")
    p_drop.add_argument("names", nargs="+", help="qualified names to delete")
    p_drop.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_drop.set_defaults(func=cmd_drop)

    p_pending = sub.add_parser("pending", help="markers written but not yet extracted (exit 1 if any)")
    p_pending.add_argument("--staged", action="store_true", help="only files staged for commit")
    p_pending.add_argument("--checkout", metavar="DIR", help="read the code root's markers from this worktree of it (default: the code root)")
    p_pending.set_defaults(func=cmd_pending)

    p_stale = sub.add_parser("stale", help="notes whose symbol changed since the note was affirmed")
    p_stale.set_defaults(func=cmd_stale)

    p_query = sub.add_parser("query", help="read notes back")
    what = p_query.add_mutually_exclusive_group(required=True)
    what.add_argument("symbol", nargs="?", help="substring of a qualified name or a note body")
    what.add_argument("--all", action="store_true", help="every note in the tree, source gone included; no --package")
    p_query.set_defaults(func=cmd_query, needs_package=True)

    p_migrate = sub.add_parser("migrate-store", help="copy every stub's notes into .note files (stubs stay)")
    p_migrate.add_argument("--write", action="store_true", help="apply; default is read-only")
    p_migrate.set_defaults(func=cmd_migrate_store)

    args = parser.parse_args()
    if getattr(args, "checkout", None):
        CHECKOUT = Path(args.checkout).absolute()
        _check_checkout(CHECKOUT)
    if getattr(args, "needs_package", False) and not getattr(args, "all", False):
        _need_package(args)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
