"""The language boundary of the hidden-notes tool: what a backend owes the core, and nothing else.

notes.py's core knows *symbols* -- a qualified name, where it sits in its file, what documentation it carries -- and never a parser.
Everything that depends on how a language spells a definition, a doc comment or a stub lives in one `Backend` per language (`_lang_python.py`, `_lang_java.py`), and the core reaches it only through the methods below.
This is what lets a note on a Java method and a note on a Python function share one index, one marker grammar, one stale/lost/stranded report and one set of commands.

**Same parser for source and stub.** A backend parses its own stub text with the very function that parses source, so a key computed from the stub is the key computed from the source by construction -- there is no second naming rule to drift.

Identity is language-neutral and path-based: `src/main/java/com/x/Foo.java` is `src.main.java.com.x.Foo`, exactly as `src/pkg/mod.py` is `src.pkg.mod`.
A Java class therefore keys as `<identity>.Foo.method`, which reads twice as `Foo` -- accepted, because one naming rule for every language beats a shorter key that only Java could compute.
"""

from __future__ import annotations

import functools
import re
from dataclasses import dataclass
from pathlib import Path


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

    `lineno..endlineno` is the whole definition including its header; `body_lineno` is the first line *after* the header, or None when there is no body (a stub signature, a field).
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
    """What one language owes the core. Subclass per language; register in `BACKENDS`."""

    name: str
    source_suffixes: tuple[str, ...]
    stub_suffix: str
    # A trailing `Key: value` block at the end of a doc that belongs to *another* tool and a note must not swallow (Python: the `Reads:`/`Default:` lines `tool_inventory.py` reads). None when the language has no such convention.
    declared: re.Pattern[str] | None = None

    def skip(self, path: Path) -> bool:
        """Source files that exist but carry nothing annotatable (`__init__.py`)."""
        return False

    def parse(self, text: str, identity: str) -> dict[str, Symbol]:
        """Every symbol in `text`, keyed by qualified name, **including the module itself under `identity`**.

        Raises on text that will not parse -- the core turns that into a refusal, never into "no symbols".
        Must be the same function for source and stub text.
        """
        raise NotImplementedError

    def stubs(self, sources: dict[str, Path], repo: Path) -> dict[str, str]:
        """identity -> stub text carrying signatures only, no documentation. `repo` is the root the identities are relative to."""
        raise NotImplementedError

    def transplant(self, stub: str, notes: dict[str, str], identity: str) -> str:
        """Insert each note as the documentation of its symbol in freshly generated stub text."""
        raise NotImplementedError

    def strip(self, text: str, cuts: list[Cut]) -> str:
        """Remove the note half of each cut doc block, keeping the human half verbatim; delete a block that was nothing but note."""
        raise NotImplementedError

    def shape(self, text: str) -> str:
        """The code with documentation set aside, as a comparable string. Raises SyntaxError-like on text that will not parse.

        The invariant `extract` checks: everything that is not documentation survives the strip byte-identical.
        """
        raise NotImplementedError

    def default_package(self, repo: Path) -> str | None:
        """The dotted prefix `--package` defaults to for this language, or None when nothing is unambiguous."""
        return None


def indent_of(line: str) -> str:
    return line[: len(line) - len(line.lstrip())]


@functools.cache
def backends() -> dict[str, Backend]:
    """Every language, in registration order -- the order `default_package` is consulted in.

    Loaded on first call, not at import: each backend imports this module for the types above, so an import-time load would re-enter a half-initialised module the moment a backend is imported directly (a test, a debug script).
    Adding a language is one line here plus one `_lang_<name>.py`.
    """
    from _lang_java import JavaBackend
    from _lang_python import PythonBackend

    return {b.name: b for b in (PythonBackend(), JavaBackend())}


def source_suffixes() -> tuple[str, ...]:
    return tuple(s for b in backends().values() for s in b.source_suffixes)


def stub_suffixes() -> tuple[str, ...]:
    return tuple(b.stub_suffix for b in backends().values())


def backend_for(path: Path) -> Backend | None:
    """The backend owning a source file or a stub, by suffix; None for anything else."""
    for b in backends().values():
        if path.suffix in b.source_suffixes or path.suffix == b.stub_suffix:
            return b
    return None
