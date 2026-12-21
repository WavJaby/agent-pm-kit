"""The language boundary of the hidden-notes tool: what a backend owes the core, and nothing else.

notes.py's core knows *symbols* -- a qualified name, where it sits in its file, what documentation it carries -- and never a parser.
Everything that depends on how a language spells a definition or a doc comment lives in one `Backend` per language (registered in `_LANGUAGES`), and the core reaches it only through the methods below.
This is what lets a note on a Java method and a note on a Python function share one index, one marker grammar, one stale/lost/stranded report and one set of commands.

One note key form, `<key path>#<symbol>` (`note_key`), the grammar of a doc's code citation: `src/pkg/mod.py#K.g`, `src/main/java/com/x/Foo.java#Foo.method`; the file's own note is the bare key path.
A backend names symbols below the file only, so the path is spelled once, by the core.
"""

from __future__ import annotations

import functools
import importlib
import re
from dataclasses import dataclass
from pathlib import Path


MODULE = ""  # symbol of the file itself


def qualify(parent: str, name: str) -> str:
    """Symbol of `name` inside `parent`."""
    return f"{parent}.{name}" if parent else name


def note_key(key: str, symbol: str) -> str:
    return f"{key}#{symbol}" if symbol else key


def is_note_key(name: str) -> bool:
    """False for the retired dotted form (`src.a.f`): the part before `#` of a note key is a source file's path."""
    return name.partition("#")[0].endswith(source_suffixes())


@dataclass(frozen=True)
class Doc:
    """One documentation block as a backend read it.

    `value` is the cleaned text (delimiters and comment leaders removed) -- what `__doc__` or a Javadoc renderer would show.
    `lines` is that same text **one entry per source line**, `lineno..endlineno` inclusive, so the core can find which *source* line a `@@` marker sits on without knowing how the language delimits a doc block.
    """

    value: str
    lineno: int
    endlineno: int
    lines: tuple[str, ...]


@dataclass(frozen=True)
class Symbol:
    """One annotatable thing: a module (the file itself), a class, a function/method, or an attribute/field.

    `lineno..endlineno` is the whole definition including its header; `body_lineno` is the first line *after* the header, or None when there is no body (a bodiless declaration, a field).
    The span digest hashes the whole thing (a changed signature is a change a note may no longer describe); the body digest hashes from `body_lineno` on, which is what makes "same code, new name" an exact match across a rename.
    `members` is the direct member names, used only for the module's surface digest.
    A module has no line span (`lineno` 0) -- it is the file.
    """

    name: str
    kind: str  # module | class | function | attribute
    lineno: int
    endlineno: int
    body_lineno: int | None = None
    doc: Doc | None = None
    members: tuple[str, ...] = ()


@dataclass(frozen=True)
class Cut:
    """One marked doc block the core wants stripped: keep `first..marker-1` as the human half, drop the rest.

    Line numbers are 1-based source lines; `marker` is the line the first `@@` sits on.
    """

    first: int
    last: int
    marker: int


class Backend:
    """What one language owes the core. Subclass per language; register in `_LANGUAGES`."""

    name: str
    # A trailing `Key: value` block at the end of a doc that belongs to *another* tool and a note must not swallow (Python: the `Reads:`/`Default:` lines `tool_inventory.py` reads). None when the language has no such convention.
    declared: re.Pattern[str] | None = None

    def skip(self, path: Path) -> bool:
        """Source files that exist but carry nothing annotatable (`__init__.py`)."""
        return False

    def parse(self, text: str) -> dict[str, Symbol]:
        """Every symbol in `text`, keyed by its qualified name inside the file, **including the module itself under `MODULE`**.

        A key holds no whitespace and no backtick, so it can be cited (`_project._SYMBOL`).

        Raises on text that will not parse -- the core turns that into a refusal, never into "no symbols".
        """
        raise NotImplementedError

    def partial(self, text: str) -> tuple[tuple[int, int], ...]:
        """1-based inclusive line ranges `parse` skipped because the grammar could not read them (every other symbol is still keyed); empty for a language whose `parse` raises instead."""
        return ()

    def strip(self, text: str, cuts: list[Cut]) -> str:
        """Remove the note half of each cut doc block, keeping the human half verbatim; delete a block that was nothing but note."""
        raise NotImplementedError

    def shape(self, text: str) -> str:
        """The code with documentation set aside, as a comparable string. Raises SyntaxError-like on text that will not parse.

        The invariant `extract` checks: everything that is not documentation survives the strip byte-identical.
        """
        raise NotImplementedError

    def default_package(self, repo: Path) -> str | None:
        """The repo-relative directory `--package` defaults to for this language, or None when nothing is unambiguous."""
        return None


def indent_of(line: str) -> str:
    return line[: len(line) - len(line.lstrip())]


# One row per language: (module, class, suffixes), in registration order -- the order `default_package` is consulted in.
# Listing suffixes imports no grammar: the core still sees a missing parser's files, and refuses them (notes.py `_backend`) rather than read the tree without that language.
_LANGUAGES: tuple[tuple[str, str, tuple[str, ...]], ...] = (
    ("_lang_python", "PythonBackend", (".py",)),
    ("_lang_java", "JavaBackend", (".java",)),
    ("_lang_rust", "RustBackend", (".rs",)),
    ("_lang_c", "CBackend", (".c", ".h")),
    ("_lang_js", "JsBackend", (".js", ".mjs", ".cjs")),
    ("_lang_ts", "TsBackend", (".ts", ".mts", ".cts")),
    ("_lang_ts", "TsxBackend", (".tsx",)),
)
_UNAVAILABLE: dict[str, str] = {}  # module -> why its grammar did not import


@functools.cache
def _load(module: str, cls: str) -> Backend | None:
    """One backend, imported on first use; None (reason in `_UNAVAILABLE`) when its grammar does not import."""
    try:
        return getattr(importlib.import_module(module), cls)()
    except ImportError as error:
        _UNAVAILABLE[module] = str(error)
        return None


def _owner(path: Path) -> tuple[str, str] | None:
    return next(((module, cls) for module, cls, suffixes in _LANGUAGES if path.suffix in suffixes), None)


@functools.cache
def backends() -> dict[str, Backend]:
    """Every language whose grammar imports, in registration order.

    Loaded on first call, not at import: each backend imports this module for the types above, so an import-time load would re-enter a half-initialised module the moment a backend is imported directly (a test, a debug script).
    Adding a language is one row in `_LANGUAGES` plus one `_lang_<name>.py`.
    """
    return {b.name: b for b in (_load(module, cls) for module, cls, _ in _LANGUAGES) if b is not None}


def source_suffixes() -> tuple[str, ...]:
    return tuple(s for _, _, suffixes in _LANGUAGES for s in suffixes)


def backend_for(path: Path) -> Backend | None:
    """The backend owning a source file, by suffix; None for anything else or when its grammar does not import. Imports only that grammar."""
    owner = _owner(path)
    return _load(*owner) if owner else None


def grammar_problem(path: Path) -> str | None:
    """Why the grammar owning `path` does not import; None when it does or no backend owns `path`."""
    owner = _owner(path)
    if owner is None:
        return None
    _load(*owner)
    return _UNAVAILABLE.get(owner[0])
