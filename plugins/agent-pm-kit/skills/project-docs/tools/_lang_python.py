"""Python backend: griffe reads symbols, mypy's stubgen writes the `.pyi` skeleton, docstrings carry the notes.

Loads go through `griffe.visit(identity, filepath=..., code=...)`, which is *told* the module name instead of resolving one against a search path.
That is what lets a stub sit at a location Python cannot name (`docs/.agent/hidden-note/scripts/.agent/query/run.pyi`) and still key its notes by the file's real identity, and what makes a standalone script's stub readable at all -- `griffe.load` reads a top-level `.py` and a `.pyi` inside a package, but **a bare top-level `.pyi` raises**, which is exactly what a script's stub is.
"""

from __future__ import annotations

import ast
import contextlib
import io
import re
import tempfile
import textwrap
from pathlib import Path

import griffe

from _lang import Backend, Cut, Doc, Symbol, indent_of

# @dataclass and friends synthesise these; they are never hand-annotated, and listing them as "new, unannotated" on every run trains you to ignore the new-symbol list.
SYNTHETIC = {"__init__", "__post_init__", "__eq__", "__hash__", "__repr__"}

QUOTES = ('"""', "'''", '"', "'")


def _members(obj) -> dict[str, object]:
    """qualified name -> griffe object, recursive, aliases skipped.

    Unresolved import aliases (`np` -> numpy, when numpy is not on the search path) raise AliasResolutionError on almost any attribute access, so they never enter.
    """
    out: dict[str, object] = {}
    for name, member in obj.members.items():
        if member.is_alias or name in SYNTHETIC:
            continue
        out[member.path] = member
        out.update(_members(member))
    return out


def _doc_lines(lines: list[str], first: int, last: int) -> tuple[str, ...]:
    """The docstring's source lines with delimiters removed and common indentation dropped, one entry per source line.

    Built from the source rather than from griffe's cleaned value because the two do not line up: cleaning drops a leading blank line, and a marker index into the cleaned text then names the wrong source line.
    """
    raw = [lines[i] if i < len(lines) else "" for i in range(first - 1, last)]
    if not raw:
        return ()
    head = raw[0].lstrip()
    for q in QUOTES:
        if head.startswith(q):
            head = head[len(q):]
            break
    tail = raw[-1] if len(raw) > 1 else head
    for q in QUOTES:
        if tail.rstrip().endswith(q):
            tail = tail.rstrip()[: -len(q)]
            break
    if len(raw) == 1:
        return (tail.strip(),)
    body = textwrap.dedent("\n".join([*raw[1:-1], tail])).splitlines()
    return (head.strip(), *body)


def _body_lineno(lines: list[str], obj) -> int | None:
    """First line of a def/class body: the line after the header's terminating `:`."""
    if obj.kind.value not in ("function", "class") or not obj.lineno or not obj.endlineno:
        return None
    start = next((i for i in range(obj.lineno - 1, min(obj.endlineno, len(lines)))
                  if lines[i].rstrip().endswith(":")), None)
    return start + 2 if start is not None and start + 1 < obj.endlineno else None


def _blank_dunder_all(text: str) -> str:
    """The module's source with any top-level `__all__` assignment blanked out.

    ! **`--include-private` stops working for functions the moment a module declares `__all__`.**
    stubgen drops a module-level name outside `__all__` through a check `--include-private` does not reach, and applies that check to functions but **not** to classes -- so a file with `__all__` emits `_Slot` and silently omits `_helper`.
    A note on the function then has no home and returns as an ORPHAN saying the symbol is gone, while it is sitting in the source. Measured on one module: three private functions omitted, three private dataclasses kept, same file, same flag.
    Blanked rather than deleted so line numbers do not move, and only in the temporary copy stubgen reads. `__all__` carries no signature, so nothing a stub is for is lost with it.
    """
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return text
    lines = text.splitlines(keepends=True)
    for node in tree.body:
        targets = (node.targets if isinstance(node, ast.Assign)
                   else [node.target] if isinstance(node, ast.AnnAssign) else [])
        if any(isinstance(t, ast.Name) and t.id == "__all__" for t in targets):
            for i in range(node.lineno - 1, node.end_lineno or node.lineno):
                lines[i] = "\n"
    return "".join(lines)


def _genrel(path: Path, repo: Path) -> Path:
    """Where stubgen writes this file's stub, relative to its output directory.

    stubgen names its output from the file's **package context**, so this has to reproduce that rather than choose it: walk up while `__init__.py` exists, and the stub is named relative to the first directory that is not a package. A file in no package is written as a bare stem.
    """
    top = path.parent
    while top != repo and (top.parent / "__init__.py").is_file():
        top = top.parent
    if not (top / "__init__.py").is_file():
        return Path(path.name).with_suffix(".pyi")
    return path.relative_to(top.parent).with_suffix(".pyi")


class PythonBackend(Backend):
    name = "python"
    source_suffixes = (".py",)
    stub_suffix = ".pyi"
    # The trailing `Key: value` block a runnable tool declares (see `tool_inventory.py`). A note must not run into it: they are two different tails of the same docstring, read by two tools.
    declared = re.compile(r"^[A-Z][A-Za-z]+:\s+\S")

    def skip(self, path: Path) -> bool:
        return path.stem == "__init__"

    def parse(self, text: str, identity: str) -> dict[str, Symbol]:
        mod = griffe.visit(identity, filepath=Path(*identity.split(".")).with_suffix(".py"), code=text)
        lines = text.splitlines()
        out: dict[str, Symbol] = {}
        objs = _members(mod)
        # **The module is a symbol like any other**, and its docstring is a file-level note. It is not in `mod.members` -- nothing is its own member -- so it is added here or a marker written at module scope has no possible owner.
        # Added unconditionally, docstring or not: `sync` computes orphans as `set(old) - set(new)`, so a key that appears only when a note exists would report every file-level note as an orphan on the next sync and block the write.
        objs[mod.path] = mod
        for path, obj in objs.items():
            doc = None
            if obj.docstring is not None and obj.docstring.lineno:
                first, last = obj.docstring.lineno, obj.docstring.endlineno or obj.docstring.lineno
                doc = Doc(obj.docstring.value, first, last, _doc_lines(lines, first, last))
            members = tuple(n for n, m in obj.members.items() if not getattr(m, "is_alias", False)) if obj.kind.value == "module" else ()
            out[path] = Symbol(path, obj.kind.value, obj.lineno or 0, obj.endlineno or 0,
                               _body_lineno(lines, obj), doc, members)
        return out

    def stubs(self, sources: dict[str, Path], repo: Path) -> dict[str, str]:
        # mypy ships compiled, so `-m mypy.stubgen` has no code object -- call the API.
        from mypy.stubgen import generate_stubs, parse_options

        # No --include-docstrings: source docstrings belong to the human reader and stay in the source. Copying them here would maintain the same text twice, and the copy never updates -- transplant always prefers the note already in the tree.
        # `--include-private` is required, not cosmetic: stubgen omits `_`-prefixed members by default, so a note on a private symbol had no home in the stub and came back as an **orphan**, which blocks the write -- and private implementation detail is exactly where traps live. Measured: migrating 25 traps produced 2 orphans, both private functions.
        # Necessary and NOT sufficient -- see `_blank_dunder_all`, which is why stubgen reads a staged copy rather than the source tree.
        # The layout is reproduced rather than flattened: stubgen names a module by walking up while `__init__.py` exists, the same rule `_genrel` uses. The `__init__.py` markers are recreated empty -- only their existence is read.
        out: dict[str, str] = {}
        with tempfile.TemporaryDirectory() as staging, tempfile.TemporaryDirectory() as gen:
            staged = []
            for identity, src in sources.items():
                rel = src.relative_to(repo)
                dest = Path(staging) / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text(_blank_dunder_all(src.read_text(encoding="utf-8", errors="ignore")), encoding="utf-8")
                staged.append(str(dest))
                for parent in rel.parents:
                    if (repo / parent / "__init__.py").is_file():
                        marker = Path(staging) / parent / "__init__.py"
                        marker.parent.mkdir(parents=True, exist_ok=True)
                        marker.touch()
            with contextlib.redirect_stdout(io.StringIO()):  # "Processed N modules" is not a result
                generate_stubs(parse_options(["--include-private", "-o", gen, *staged]))
            for identity, src in sources.items():
                out[identity] = (Path(gen) / _genrel(src, repo)).read_text(encoding="utf-8")
        return out

    def transplant(self, stub: str, notes: dict[str, str], identity: str) -> str:
        """Insert each note as a docstring under its symbol in freshly generated stub text.

        Anchoring is by qualified name: the stub is parsed and each symbol's line in *this* text is used, so the line number never outlives the call.
        """
        objs = self.parse(stub, identity)
        lines = stub.splitlines()

        def anchor(sym: Symbol) -> tuple[int, bool] | None:
            """(index of the line the docstring goes *after*, is it a def or class).

            An attribute is a single line and owns the string literal directly beneath it, so it anchors on itself, at its own indent.
            A def or class does not: griffe reports a decorated symbol's lineno at its first decorator, so anchoring there would wedge the docstring between `@classmethod` and `def` -- invalid syntax, the file then fails to parse on the next run, and that is how notes get lost.
            In stub text every definition terminates in `: ...` or `:`, including one whose signature wraps over several lines, so scan down to that terminator instead.
            ! **the two cannot be told apart by kind.** A `@property` is a `def` in the text and an *attribute* in the model; treated as an attribute its docstring goes in at the def's own indent while the `: ...` body is stripped off, and the stub stops parsing. So the text decides: a line that opens a definition is a definition.
            """
            start = sym.lineno
            head = lines[start - 1].lstrip() if 0 < start <= len(lines) else ""
            opens_def = head.startswith(("def ", "async def ", "class ", "@"))
            if sym.kind == "attribute" and not opens_def:
                return start - 1, False
            for i in range(start - 1, min(start + 30, len(lines))):
                if lines[i].rstrip().endswith(("...", ":")):
                    return i, True
            return None

        # The module's own note has no anchor line -- a module docstring is the file's *first statement*, so it is prepended rather than inserted.
        mod = objs.get(identity)
        module_note = notes.get(identity) if mod is not None and mod.doc is None else None

        insertions: list[tuple[int, str, bool]] = []
        for path, note in notes.items():
            sym = objs.get(path)
            if sym is None or sym.kind == "module" or not sym.lineno or sym.doc is not None:
                continue
            placed = anchor(sym)
            if placed is not None:
                insertions.append((placed[0], note, placed[1]))

        for at, note, nested in sorted(insertions, reverse=True):
            head = lines[at]
            # A def/class docstring sits inside the body (+4); an attribute docstring is a sibling statement and must stay at the attribute's own indent.
            indent = " " * (len(head) - len(head.lstrip()) + (4 if nested else 0))
            body = "\n".join(indent + ln if ln else "" for ln in note.strip().splitlines())
            # The trailing `...` is a *body* -- `def f() -> int: ...` -- and the docstring replaces it. On an attribute the same three characters are a **default value** (`flag: bool = ...`), and stripping them leaves `flag: bool =`, which does not parse. Guarded on `nested` rather than on the text, because the two are spelled identically.
            if nested and head.rstrip().endswith("..."):
                lines[at] = head.rstrip()[: -len("...")].rstrip()
            lines[at + 1 : at + 1] = [f'{indent}"""', body, f'{indent}"""']
        if module_note:
            lines[0:0] = ['"""', module_note.strip(), '"""', ""]
        return "\n".join(lines) + "\n"

    def strip(self, text: str, cuts: list[Cut]) -> str:
        """Line-based on purpose: re-emitting the human half from griffe's cleaned value would reformat a docstring the author wrote and did not ask to have rewritten."""
        lines = text.splitlines()
        for cut in sorted(cuts, key=lambda c: -c.first):
            first, last, marker = cut.first, cut.last, cut.marker
            kept = lines[first - 1: marker - 1]
            while kept and not kept[-1].strip():
                kept.pop()
            # The trailing declaration block belongs to the *tool*, not to the note, and sits after it. It has to survive the strip -- deleting it would silently undo a tool's `Default:` and leave `tool_inventory.py --check` failing for a reason nothing points at.
            tail = [ln for ln in lines[marker - 1: last - 1] if self.declared.match(ln.strip())]
            opening = kept[0].strip() if kept else ""
            only_quote = opening in ('"""', "'''") or not kept
            if only_quote and not tail:
                lines[first - 1: last] = []  # the docstring was nothing but the note
                continue
            if tail:
                indent = indent_of(kept[0]) if kept else ""
                if not kept:
                    kept = [f'{indent}"""']
                kept += ["", *[indent + t for t in tail]]
            quote = '"""' if '"""' in kept[0] else "'''"
            if kept[-1].rstrip().endswith(quote) and len(kept) > 1:
                pass  # already closed on its own last line
            elif len(kept) == 1:
                # What is left is a one-line docstring, so close it on that line rather than leaving a lone `\"\"\"` underneath -- the author reads this file.
                kept[0] = kept[0].rstrip() + quote
            else:
                closing = lines[last - 1]
                kept.append(closing if closing.strip() in ('"""', "'''") else indent_of(kept[0]) + quote)
            lines[first - 1: last] = kept
        nl = "\r\n" if "\r\n" in text else "\n"  # keep the file's own line ending: a strip must not rewrite every line of a CRLF file
        return nl.join(lines) + (nl if text.endswith("\n") else "")

    def shape(self, text: str) -> str:
        """`ast.dump` of the code with every docstring removed, so two versions can be compared.

        Only the docstring *statement* is dropped -- a bare string expression in a body. Anything else that happens to be a string stays, so a rewrite that damaged real code still shows up as a difference.
        Every bare string statement, not just the first one: an **attribute** docstring is not a docstring in the AST's sense at all -- `WINDOW: int = 4096` followed by a string is a free-standing expression in position two -- and dropping only leading ones made this check refuse every correct strip of one.
        """
        def is_doc(stmt) -> bool:
            return (isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant)
                    and isinstance(stmt.value.value, str))

        tree = ast.parse(text)
        for node in ast.walk(tree):
            for field in ("body", "orelse", "finalbody"):
                body = getattr(node, field, None)
                if not isinstance(body, list):
                    continue
                kept = [s for s in body if not is_doc(s)]
                if len(kept) != len(body):
                    setattr(node, field, kept or [ast.Pass()])
        return ast.dump(ast.fix_missing_locations(tree))

    def default_package(self, repo: Path) -> str | None:
        """The repo's single top-level package, as a repo-relative dotted prefix (`src.pkg`), when there is exactly one."""
        src = repo / "src" if (repo / "src").is_dir() else repo
        candidates = [p for p in sorted(src.iterdir()) if (p / "__init__.py").is_file()]
        if len(candidates) != 1:
            return None
        return ".".join(p.lstrip(".") for p in candidates[0].relative_to(repo).parts)
