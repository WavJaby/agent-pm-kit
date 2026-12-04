"""Rust backend: tree-sitter reads symbols, `///` and `//!` doc-comment runs carry the notes.

Identity is the path-based one every backend gets (`crates/a/src/lib.rs` -> `crates.a.src.lib`), never a `crate::module` path: `#[path]` gives one file several module paths.
Keys, appended to the identity (a `$` marks a struct field, which no Rust identifier contains, so a field and a method of one name never meet):

  `//!` at the file head          the identity itself          module
  inline `mod m { }`              `m`                          class     (its `//!` inside the body, else its `///`)
  struct, enum, union, trait,     `Name`                       class
  type alias, extern-block type
  field / variant / const /       `Type.$field` / `Enum.Variant` / `NAME`      attribute
  static
  free `fn`, extern-block `fn`    `name`                       function
  inherent impl member            `Type.name`                  function / attribute
  trait impl member               `Type<Trait>.name`           function / attribute
  trait member                    `Trait.name`                 function / attribute
  `macro_rules! m`                `m!`                         function

Self-type and trait keep only their last path segment and lose their generic arguments (`impl<T> fmt::Display for Foo<T>` -> `Foo<Display>`).
Where two members then share a key, the arguments are added to the colliding members (`Foo<u32>.new`, `Foo<u64>.new`; `From<u8>` / `From<u16>` impls); if they still share it, each one carrying a `cfg` gets `[cfg(...)]` appended (`Type.name[cfg(unix)]`, several `cfg`s -> `cfg(all(a,b))`, an impl's own `cfg` counts); if they still share it `parse` refuses with both lines -- never an ordinal, which drifts on insertion.
`r#` is stripped from every name. `const _` is not keyed. Not keyed either: macro invocations (`thread_local!`, `include!`), `use`, items inside a function body, tuple-struct fields, fields of a struct-like enum variant, a bodiless `mod m;`, and anything inside an ERROR range.

Doc block = the contiguous run of `///` lines (each alone on its line) directly above an item, stepping over its `#[attr]` siblings (in tree-sitter-rust attributes are siblings of the item, not children; the item's span starts at the first attribute below the docs).
`/** */` blocks are not read: none exists in the corpus this was written against.

Partial parse: an ERROR range is skipped and every clean item is keyed; `partial` lists the ranges. `shape` compares the whole token stream, ERROR leaves included, so the strip invariant holds on a file that does not fully parse.
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import tree_sitter_rust
from tree_sitter import Language, Node, Parser

from _lang import Backend, Cut, Doc, Symbol

_PARSER = Parser(Language(tree_sitter_rust.language()))

COMMENTS = {"line_comment", "block_comment"}
FN = {"function_item", "function_signature_item"}
STRUCTS = {"struct_item", "union_item"}
ASSOC = {"const_item", "type_item", "associated_type"}  # a trait's or impl's non-fn members


@dataclass
class _Lead:
    """What sits directly above an item: its `///` run, the first `#[attr]` below the docs, every `cfg` predicate."""

    doc: Doc | None
    first_row: int
    cfgs: list[str]


@dataclass
class _Item:
    name: str  # relative to the parent's key (or the scope's prefix)
    kind: str  # class | function | attribute
    node: Node
    lead: _Lead
    parent: _Item | None = None
    alt: str | None = None  # an impl member's name with the impl's generic arguments: tried when two members collide
    cfgs: list[str] = field(default_factory=list)
    inner: Node | None = None  # an inline mod's body
    top_level: bool = False  # counts for the module's surface digest (impl members do not)
    key: str = ""


def _text(node: Node) -> str:
    return node.text.decode("utf-8")


def _name(node: Node | None) -> str:
    return _text(node).removeprefix("r#") if node is not None else ""


def _full(node: Node) -> str:
    """A type or trait as text with its arguments: no whitespace, path prefixes and `r#` dropped (a dotted path inside a key would break its own dotted shape)."""
    return re.sub(r"(?:[\w$]+::)+|\br#", "", re.sub(r"\s+", "", _text(node)))


def _head(node: Node) -> str:
    """A type or trait without its generic arguments, last path segment only."""
    if node.type == "generic_type":
        return _head(node.child_by_field_name("type"))
    if node.type == "scoped_type_identifier":
        return _name(node.child_by_field_name("name"))
    if node.type in ("type_identifier", "identifier"):
        return _name(node)
    return _full(node)


def _outer_doc(node: Node | None, data: bytes) -> bool:
    """An outer doc comment that owns its line: one trailing code (`fn a() {} /// x`) documents nothing."""
    if node is None or node.type != "line_comment" or node.child_by_field_name("outer") is None:
        return False
    return not data[data.rfind(b"\n", 0, node.start_byte) + 1:node.start_byte].strip()


def _doc_line(node: Node) -> str:
    s = _text(node).rstrip("\r\n")[3:]
    return (s[1:] if s.startswith(" ") else s).rstrip()


def _doc_of(run: list[Node]) -> Doc | None:
    if not run:
        return None
    lines = tuple(_doc_line(n) for n in run)
    return Doc("\n".join(lines).strip(), run[0].start_point.row + 1, run[-1].start_point.row + 1, lines)


def _cfg_of(attr: Node) -> str | None:
    """`cfg(unix)` for `#[cfg(unix)]`, else None. Whitespace dropped so a key is one token."""
    a = next((c for c in attr.children if c.type == "attribute"), None)
    ident = a.children[0] if a is not None and a.children else None
    if ident is None or ident.type != "identifier" or _text(ident) != "cfg":
        return None
    args = a.child_by_field_name("arguments")
    return re.sub(r"\s+", "", _text(args))[1:-1] if args is not None else None


def _lead(node: Node, data: bytes) -> _Lead:
    row = node.start_point.row
    first, cfgs, run, closed = row, [], [], False
    p = node.prev_sibling
    while p is not None:
        if p.type == "attribute_item":
            if (c := _cfg_of(p)) is not None:
                cfgs.append(c)
            if not run:
                first = p.start_point.row
            closed = bool(run)
        elif _outer_doc(p, data):
            if not closed and (not run or p.start_point.row + 1 == run[-1].start_point.row):
                run.append(p)
            else:
                closed = True
        else:
            break
        p = p.prev_sibling
    return _Lead(_doc_of(run[::-1]), first, cfgs[::-1])


def _cfg_key(cfgs: list[str]) -> str | None:
    if not cfgs:
        return None
    return f"cfg({cfgs[0]})" if len(cfgs) == 1 else f"cfg(all({','.join(cfgs)}))"


def _inner_doc(container: Node) -> Doc | None:
    """The first run of `//!` lines at the head of a file or an inline mod body (inner attributes and plain comments may precede it)."""
    run: list[Node] = []
    for c in container.named_children:
        inner = c.type == "line_comment" and c.child_by_field_name("inner") is not None
        if inner and (not run or c.start_point.row == run[-1].start_point.row + 1):
            run.append(c)
        elif run:
            break
        elif c.type not in ("inner_attribute_item", "shebang") and c.type not in COMMENTS:
            break
    return _doc_of(run)


def _gather(container: Node, data: bytes, inherited: list[str], items: list[_Item], top: bool) -> None:
    """The keyed items of one scope (a file or a mod body), flattened: depth 0 = the scope's own names, depth 1 = their members."""

    def add(name: str, kind: str, node: Node, parent: _Item | None = None, base: list[str] = inherited, **kw) -> _Item:
        lead = _lead(node, data)
        items.append(_Item(name, kind, node, lead, parent, cfgs=base + lead.cfgs, **kw))
        return items[-1]

    for n in container.named_children:
        t = n.type
        nm = _name(n.child_by_field_name("name"))
        body = n.child_by_field_name("body")
        members = body.named_children if body is not None else ()
        if t in FN and nm:
            add(nm, "function", n, top_level=top)
        elif t in ("const_item", "static_item") and nm and nm != "_":
            add(nm, "attribute", n, top_level=top)
        elif t in ("type_item", "associated_type") and nm:
            add(nm, "class", n, top_level=top)
        elif t == "macro_definition" and nm:
            add(nm + "!", "function", n, top_level=top)
        elif t in STRUCTS and nm:
            me = add(nm, "class", n, top_level=top)
            for f in members if body is not None and body.type == "field_declaration_list" else ():
                if f.type == "field_declaration" and (fn := _name(f.child_by_field_name("name"))):
                    add(f"${fn}", "attribute", f, me)
        elif t == "enum_item" and nm:
            me = add(nm, "class", n, top_level=top)
            for v in members:
                if v.type == "enum_variant" and (vn := _name(v.child_by_field_name("name"))):
                    add(vn, "attribute", v, me)
        elif t == "trait_item" and nm:
            me = add(nm, "class", n, top_level=top)
            for m in members:
                mn = _name(m.child_by_field_name("name"))
                if m.type in FN and mn:
                    add(mn, "function", m, me)
                elif m.type in ASSOC and mn:
                    add(mn, "attribute", m, me)
        elif t == "mod_item" and nm and body is not None:
            add(nm, "class", n, top_level=top, inner=body)
        elif t == "foreign_mod_item" and body is not None:
            _gather(body, data, inherited + _lead(n, data).cfgs, items, top)
        elif t == "impl_item" and body is not None and (ty := n.child_by_field_name("type")) is not None:
            trait = n.child_by_field_name("trait")
            simple, full = _head(ty), _full(ty)
            if trait is not None:
                simple, full = f"{simple}<{_head(trait)}>", f"{full}<{_full(trait)}>"
            base = inherited + _lead(n, data).cfgs  # the impl's own `cfg` is every member's: `#[cfg(a)] impl X { fn f }` / `#[cfg(b)] impl X { fn f }` must tell apart
            for m in members:
                mn = _name(m.child_by_field_name("name"))
                if m.type in FN and mn:
                    add(f"{simple}.{mn}", "function", m, base=base, alt=f"{full}.{mn}")
                elif m.type in ASSOC and mn:
                    add(f"{simple}.{mn}", "attribute", m, base=base, alt=f"{full}.{mn}")


def _resolve(items: list[_Item], prefix: str) -> None:
    """Final keys. Parents first (a member's key builds on its parent's), each level: arguments, then `cfg`, then refuse."""
    for level in (0, 1):
        mine = [i for i in items if (i.parent is not None) == bool(level)]
        for i in mine:
            i.key = f"{i.parent.key if i.parent else prefix}.{i.name}"
        groups = _groups(mine)
        for g in groups.values():
            if len(g) > 1 and len({i.alt for i in g}) > 1:
                for i in g:
                    if i.alt:
                        i.key = f"{prefix}.{i.alt}"
        for g in _groups(mine).values():
            if len(g) > 1:
                for i in g:
                    if c := _cfg_key(i.cfgs):
                        i.key = f"{i.key}[{c}]"
        for key, g in _groups(mine).items():
            if len(g) > 1:
                where = " and ".join(str(i.node.start_point.row + 1) for i in g)
                raise SyntaxError(f"Rust: key '{key}' is shared by the items at lines {where}; no cfg tells them apart")


def _groups(items: list[_Item]) -> dict[str, list[_Item]]:
    out: dict[str, list[_Item]] = defaultdict(list)
    for i in items:
        out[i.key].append(i)
    return out


def _emit(container: Node, prefix: str, data: bytes, inherited: list[str], out: dict[str, Symbol]) -> list[str]:
    items: list[_Item] = []
    _gather(container, data, inherited, items, True)
    _resolve(items, prefix)
    for it in items:
        n = it.node
        body = n.child_by_field_name("body")
        body_line = body.start_point.row + 2 if body is not None and it.kind != "attribute" and n.type != "type_item" else None
        out[it.key] = Symbol(it.key, it.kind, it.lead.first_row + 1, n.end_point.row + 1, body_line, _item_doc(it), ())
        if it.inner is not None:
            _emit(it.inner, it.key, data, [], out)
    return [i.name for i in items if i.top_level]


def _item_doc(it: _Item) -> Doc | None:
    if it.inner is not None:  # an inline mod: the `//!` inside it is its own, else the `///` above
        return _inner_doc(it.inner) or it.lead.doc
    return it.lead.doc


def _nodes(node: Node):
    """Every node outside a comment, in source order. A comment's own tokens (`//`, the doc marker) are part of it, not code."""
    stack = [node]
    while stack:
        n = stack.pop()
        if n.type in COMMENTS:
            continue
        yield n
        stack.extend(reversed(n.children))


def _errors(root: Node) -> list[tuple[int, int]]:
    """Outermost ERROR and MISSING nodes as 1-based inclusive line ranges."""
    out: list[tuple[int, int]] = []
    stack = [root]
    while stack:
        n = stack.pop()
        if n.type == "ERROR" or n.is_missing:
            end = n.end_point.row + (1 if n.end_point.column else 0)  # ends at column 0 = the previous line's newline
            out.append((n.start_point.row + 1, max(n.start_point.row + 1, end)))
        elif n.has_error:
            stack.extend(reversed(n.children))
    return out


class RustBackend(Backend):
    name = "rust"
    source_suffixes = (".rs",)

    def parse(self, text: str, identity: str) -> dict[str, Symbol]:
        data = text.encode("utf-8")
        root = _PARSER.parse(data).root_node
        symbols: dict[str, Symbol] = {}
        members = _emit(root, identity, data, [], symbols)
        return {identity: Symbol(identity, "module", 0, 0, None, _inner_doc(root), tuple(members)), **symbols}

    def partial(self, text: str) -> tuple[tuple[int, int], ...]:
        root = _PARSER.parse(text.encode("utf-8")).root_node
        return tuple(_errors(root)) if root.has_error else ()

    def strip(self, text: str, cuts: list[Cut]) -> str:
        """Whole lines: every doc line of a cut is a `///` or `//!` line alone on its row, so the note half (marker line on) goes, plus the empty doc lines just above it. Line endings are the file's own (a `\\r` stays on its line)."""
        lines = text.split("\n")
        drop: set[int] = set()
        for cut in cuts:
            for i in range(cut.first, cut.last + 1):
                if not lines[i - 1].lstrip().startswith(("///", "//!")):
                    raise SystemExit(f"line {i}: no doc comment here; the file changed under the extract")
            keep = cut.marker - 1
            while keep >= cut.first and not lines[keep - 1].lstrip()[3:].strip():
                keep -= 1
            drop.update(range(keep + 1, cut.last + 1))
        return "\n".join(ln for i, ln in enumerate(lines, 1) if i not in drop)

    def shape(self, text: str) -> str:
        """Every token that is not a comment, in order, ERROR leaves included: never raises, and a strip that touched anything but a comment changes the string."""
        root = _PARSER.parse(text.encode("utf-8")).root_node
        return " ".join(_text(n) for n in _nodes(root) if not n.children)
