"""Python backend: the stdlib `ast` reads symbols, docstrings carry the notes.

The symbol model is griffe's static visitor (griffe 1.x `agents/visitor.py`), re-derived on `ast` so the tool needs no third-party parser and every key written under griffe stays the same key:
members of a module or class are its defs, classes and `Name` assignments found anywhere in its body except inside a function; a class also gets `self.<name>` assignments of its `__init__`; `@property` / `cached_property` make an attribute spanning the def line (decorators excluded), its setter/deleter adds nothing; `@overload` defs add nothing; an import shadows a name as an alias, which never keys a note; a reassignment under `if` / `except` keeps the first, any other the last; a decorated def or class starts at its first decorator; an attribute's docstring is the string statement right after it.
"""

from __future__ import annotations

import ast
import inspect
import re
import textwrap
from pathlib import Path

from _lang import MODULE, Backend, Cut, Doc, Symbol, indent_of

# @dataclass and friends synthesise these; they are never hand-annotated, and listing them as "new, unannotated" on every run trains you to ignore the new-symbol list.
SYNTHETIC = {"__init__", "__post_init__", "__eq__", "__hash__", "__repr__"}

QUOTES = ('"""', "'''", '"', "'")
PROPERTY = {"property", "functools.cached_property", "cached_property.cached_property"}
OVERLOAD = {"typing.overload", "typing_extensions.overload"}
_ALIAS = "alias"  # kind of an import-bound name: occupies the name, never keys a note
_ROOT = "<module>"  # the visitor's name for the file: no identifier, so a module's own `property` never resolves to the builtin


class _Obj:
    """One node of the symbol tree while it is built: griffe's Object reduced to what a note key and a digest read."""

    def __init__(self, name: str, kind: str, parent: _Obj | None, lineno: int = 0, endlineno: int = 0,
                 doc: ast.Constant | None = None, target: str = "") -> None:
        self.name, self.kind, self.parent = name, kind, parent
        self.lineno, self.endlineno, self.doc, self.target = lineno, endlineno, doc, target
        self.members: dict[str, _Obj] = {}
        self.imports: dict[str, str] = {}
        self.labels: set[str] = set()

    @property
    def path(self) -> str:
        return f"{self.parent.path}.{self.name}" if self.parent else self.name

    def resolve(self, name: str) -> str:
        """griffe `Object.resolve`: member (alias -> its target), import, enclosing class name, then the parent scope; unresolved -> the bare name (a builtin)."""
        if name in self.members:
            m = self.members[name]
            return m.target if m.kind == _ALIAS else m.path
        if name in self.imports:
            return self.imports[name]
        if self.parent is None:
            return name
        if name == self.parent.name and self.parent.kind != "module":
            return self.parent.path
        return self.parent.resolve(name)


def _children(node: ast.AST):
    """griffe `ast_children`: AST-valued fields in field order, lists flattened."""
    for field in node._fields:
        value = getattr(node, field, None)
        if isinstance(value, ast.AST):
            yield value
        elif isinstance(value, list):
            yield from (c for c in value if isinstance(c, ast.AST))


def _string(node: ast.AST | None) -> ast.Constant | None:
    if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
        return node.value
    return None


def _first_doc(node: ast.AST) -> ast.Constant | None:
    body = getattr(node, "body", None)
    return _string(body[0]) if isinstance(body, list) and body else None


def _dotted(node: ast.AST, scope: _Obj) -> str | None:
    """Canonical path of a decorator expression: call stripped, leftmost name resolved in `scope`."""
    if isinstance(node, ast.Call):
        node = node.func
    if isinstance(node, ast.Name):
        return scope.resolve(node.id)
    if isinstance(node, ast.Attribute):
        head = _dotted(node.value, scope)
        return f"{head}.{node.attr}" if head else None
    return None


def _target_name(node: ast.AST) -> str:
    """griffe `get_name`: `Name` or dotted `Attribute`; anything else raises KeyError, which drops the whole assignment."""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return f"{_target_name(node.value)}.{node.attr}"
    raise KeyError(type(node))


class _Visitor:
    def __init__(self) -> None:
        self.module = self.current = _Obj(_ROOT, "module", None)
        self.parents: dict[int, ast.AST] = {}

    def visit(self, node: ast.AST) -> None:
        handler = getattr(self, f"visit_{type(node).__name__}", None)
        if handler:
            handler(node)
        else:
            self.generic(node)

    def generic(self, node: ast.AST) -> None:
        for child in _children(node):
            self.parents[id(child)] = node
            self.visit(child)

    def _next(self, node: ast.AST) -> ast.AST | None:
        siblings = list(_children(self.parents[id(node)]))
        at = next(i for i, s in enumerate(siblings) if s is node)
        return siblings[at + 1] if at + 1 < len(siblings) else None

    def visit_Module(self, node: ast.Module) -> None:
        self.module.doc = _first_doc(node)
        self.generic(node)

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        lineno = node.decorator_list[0].lineno if node.decorator_list else node.lineno
        cls = _Obj(node.name, "class", self.current, lineno, node.end_lineno or 0, _first_doc(node))
        self.current.members[node.name] = cls
        self.current = cls
        self.generic(node)
        self.current = cls.parent

    def visit_FunctionDef(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        scope = self.current
        paths = [_dotted(d, scope) for d in node.decorator_list]
        if any(p in PROPERTY for p in paths):
            attr = _Obj(node.name, "attribute", scope, node.lineno, node.end_lineno or 0, _first_doc(node))
            attr.labels.add("property")
            scope.members[node.name] = attr
            return
        if any(p in OVERLOAD for p in paths):
            return
        own = f"{scope.path}.{node.name}"
        existing = scope.members.get(node.name)
        if existing is not None and "property" in existing.labels and any(p in (f"{own}.setter", f"{own}.deleter") for p in paths):
            return
        lineno = node.decorator_list[0].lineno if node.decorator_list else node.lineno
        func = _Obj(node.name, "function", scope, lineno, node.end_lineno or 0, _first_doc(node))
        scope.members[node.name] = func
        if scope.kind == "class" and node.name == "__init__":
            self.current = func
            self.generic(node)
            self.current = scope

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_TypeAlias(self, node: ast.AST) -> None:
        name = node.name.id
        self.current.members[name] = _Obj(name, "type alias", self.current, node.lineno, node.end_lineno or 0, _string(self._next(node)))

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            path = alias.name if alias.asname else alias.name.split(".", 1)[0]
            name = alias.asname or path.split(".", 1)[0]
            self.current.imports[name] = path
            self.current.members[name] = _Obj(name, _ALIAS, self.current, target=path)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        base = node.module or ""
        if node.level:  # relative: kept as spelled -- it names nothing in PROPERTY / OVERLOAD, the only readers of a target
            base = "." * node.level + base
        for alias in node.names:
            path = f"{base}.{alias.name}" if base else alias.name
            if alias.name == "*":
                name, path = path.replace(".", "/"), path.replace(".*", "")
            else:
                name = alias.asname or alias.name
                self.current.imports[name] = path
            if path != f"{self.current.path}.{name}":
                self.current.members[name] = _Obj(name, _ALIAS, self.current, target=path)

    def visit_Assign(self, node: ast.Assign | ast.AnnAssign) -> None:
        parent = self.current
        try:
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            names = [_target_name(t) for t in targets]
        except KeyError:
            return
        if parent.kind == "function":
            if parent.name != "__init__":
                return
            names = [n.split(".", 1)[1] for n in names if n.startswith("self.")]
            parent = parent.parent
        if not names or parent is None:
            return
        # One docstring and one label set for every name of the assignment, as in griffe: a docstring forwarded from an earlier binding of one name carries to the names after it.
        doc = _string(self._next(node))
        labels: set[str] = set()
        for name in names:
            if "." in name:
                continue
            if name in parent.members:
                if isinstance(self.parents[id(node)], (ast.If, ast.ExceptHandler)):
                    continue  # griffe prefers the no-exception, first-branch binding
                existing = parent.members[name]
                if existing.kind != _ALIAS:
                    labels |= existing.labels
                    doc = doc or existing.doc
            attr = parent.members[name] = _Obj(name, "attribute", parent, node.lineno, node.end_lineno or 0, doc)
            attr.labels |= labels

    visit_AnnAssign = visit_Assign


def _members(obj: _Obj) -> dict[str, _Obj]:
    """qualified name -> object, recursive; aliases and SYNTHETIC names skipped, with everything under them."""
    out: dict[str, _Obj] = {}
    for name, member in obj.members.items():
        if member.kind == _ALIAS or name in SYNTHETIC:
            continue
        out[member.path] = member
        out.update(_members(member))
    return out


def _lines(text: str) -> list[str]:
    """Source lines as `ast` numbers them. `str.splitlines` also breaks at a form feed or U+2028, which shifts every line after it."""
    lines = re.split(r"\r\n|\r|\n", text)
    return lines if lines[-1] else lines[:-1]


def _doc_lines(lines: list[str], doc: ast.Constant) -> tuple[str, ...]:
    """The docstring's source lines with delimiters removed and common indentation dropped, one entry per source line.

    Built from the literal's own span (prefix, code before it and a comment after it are not text), not from the cleaned value: cleaning drops a leading blank line, and a marker index into the cleaned text then names the wrong source line.
    """
    raw = lines[doc.lineno - 1:doc.end_lineno]
    raw[-1] = raw[-1].encode()[:doc.end_col_offset].decode()  # end first: a one-line literal is cut on both sides
    raw[0] = raw[0].encode()[doc.col_offset:].decode()
    head = raw[0].lstrip("rRuU")
    head = head[len(next(q for q in QUOTES if head.startswith(q))):]
    tail = raw[-1] if len(raw) > 1 else head
    tail = tail[:-len(next(q for q in QUOTES if tail.endswith(q)))]
    if len(raw) == 1:
        return (tail.strip(),)
    return (head.strip(), *textwrap.dedent("\n".join([*raw[1:-1], tail])).split("\n"))


def _body_lineno(lines: list[str], obj: _Obj) -> int | None:
    """First line of a def/class body: the line after the header's terminating `:`."""
    if obj.kind not in ("function", "class") or not obj.lineno or not obj.endlineno:
        return None
    start = next((i for i in range(obj.lineno - 1, min(obj.endlineno, len(lines)))
                  if lines[i].rstrip().endswith(":")), None)
    return start + 2 if start is not None and start + 1 < obj.endlineno else None


class PythonBackend(Backend):
    name = "python"
    # The trailing `Key: value` block a runnable tool declares (see `tool_inventory.py`). A note must not run into it: they are two different tails of the same docstring, read by two tools.
    declared = re.compile(r"^[A-Z][A-Za-z]+:\s+\S")

    def skip(self, path: Path) -> bool:
        return path.stem == "__init__"

    def parse(self, text: str) -> dict[str, Symbol]:
        visitor = _Visitor()
        visitor.visit(ast.parse(text))
        mod = visitor.module
        lines = _lines(text.removeprefix("\ufeff"))  # ast columns do not count a BOM
        objs = _members(mod)
        # **The module is a symbol like any other**, and its docstring is a file-level note. Nothing is its own member, so it is added here or a marker written at module scope has no possible owner.
        objs[mod.path] = mod
        out: dict[str, Symbol] = {}
        for path, obj in objs.items():
            doc = None
            if obj.doc is not None:
                first, last = obj.doc.lineno, obj.doc.end_lineno or obj.doc.lineno
                doc = Doc(inspect.cleandoc(obj.doc.value.rstrip()), first, last, _doc_lines(lines, obj.doc))
            members = tuple(n for n, m in obj.members.items() if m.kind != _ALIAS) if obj.kind == "module" else ()
            key = MODULE if obj is mod else path.removeprefix(f"{_ROOT}.")
            out[key] = Symbol(key, obj.kind, obj.lineno, obj.endlineno, _body_lineno(lines, obj), doc, members)
        return out

    def strip(self, text: str, cuts: list[Cut]) -> str:
        """Line-based on purpose: re-emitting the human half from the cleaned value would reformat a docstring the author wrote and did not ask to have rewritten."""
        lines = _lines(text)
        for cut in sorted(cuts, key=lambda c: -c.first):
            first, last, marker = cut.first, cut.last, cut.marker
            kept = lines[first - 1: marker - 1]
            while kept and not kept[-1].strip():
                kept.pop()
            # The trailing declaration block belongs to the *tool*, not to the note, and sits after it. It has to survive the strip -- deleting it would silently undo a tool's `Default:` and leave `tool_inventory.py --check` failing for a reason nothing points at.
            tail = [ln for ln in lines[marker - 1: last - 1] if self.declared.match(ln.strip())]
            opening = kept[0].strip() if kept else ""
            only_quote = opening.lstrip("rRuU") in ('"""', "'''") or not kept
            if only_quote and not tail:
                lines[first - 1: last] = []  # the docstring was nothing but the note
                continue
            if tail:
                if not kept:
                    kept = [indent_of(lines[first - 1]) + '"""']
                kept += ["", *tail]  # source lines: they bring their own indentation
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
        """The repo's single top-level package, as a repo-relative path (`src/pkg`), when there is exactly one."""
        src = repo / "src" if (repo / "src").is_dir() else repo
        candidates = [p for p in sorted(src.iterdir()) if (p / "__init__.py").is_file()]
        if len(candidates) != 1:
            return None
        return candidates[0].relative_to(repo).as_posix()
