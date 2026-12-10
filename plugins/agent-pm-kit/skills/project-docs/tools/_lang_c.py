"""C definitions, prototypes and type names at file scope, including preprocessor and linkage blocks."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import replace
from urllib.parse import quote

import tree_sitter_c
from tree_sitter import Language, Node, Parser

from _lang import MODULE, Backend, Cut, Symbol
from _lang_block import block_doc, strip_block_docs

_PARSER = Parser(Language(tree_sitter_c.language()))
_BRANCH = {"preproc_if", "preproc_ifdef", "preproc_elif", "preproc_elifdef", "preproc_else"}
_TAGS = {"struct_specifier", "enum_specifier"}


def _is_doc(node: Node | None) -> bool:
    return node is not None and node.type == "comment" and node.text.startswith(b"/**") and not node.text.startswith(b"/**<")


def _nodes(root: Node):
    stack = [root]
    while stack:
        node = stack.pop()
        yield node
        stack.extend(reversed(node.children))


def _scope(node: Node, guards: tuple[str, ...] = ()):
    """Descend only through file-scope containers. Yield damaged declarations whole, never their recovery children."""
    if node.type in _BRANCH:
        condition = node.child_by_field_name("condition") or node.child_by_field_name("name")
        if condition is not None and condition.has_error:
            yield node, guards
            return
        directive = node.children[0].text.decode().removeprefix("#")
        if condition:
            directive += "=" + quote(condition.text.decode(), safe="!&|")
        guards = (*guards, directive)
    elif node.type == "linkage_specification":
        body = node.child_by_field_name("body")
        if body is not None and body.type == "declaration_list":
            for child in node.children:
                if child == body or child.has_error:
                    yield from _scope(child, guards)
        else:
            yield node, guards
        return
    elif node.type not in ("translation_unit", "declaration_list"):
        yield node, guards
        return
    for child in node.children:
        if child.is_named or child.is_missing:
            yield from _scope(child, guards)


def _binding(node: Node):
    """The identifier's nearest operator distinguishes f returning a pointer from a pointer to f."""
    operator = None
    while node.type not in ("identifier", "type_identifier", "primitive_type"):
        child = node.child_by_field_name("declarator")
        if node.type in ("parenthesized_declarator", "attributed_declarator"):
            child = next((c for c in node.named_children if c.type.endswith("declarator") or c.type in ("identifier", "type_identifier", "primitive_type")), None)
        else:
            operator = node.type
        if child is None:
            return None, None
        node = child
    return node.text.decode(), operator


def _names(node: Node):
    """(key, namespace, body) of a single top-level declaration. A shared doc belongs to its first key."""
    names = {}
    typ = node if node.type in _TAGS else node.child_by_field_name("type")
    body = typ.child_by_field_name("body") if typ is not None and typ.type in _TAGS else None
    if node.type in ("type_definition", "declaration", "function_definition"):
        for decl in node.children_by_field_name("declarator"):
            name, operator = _binding(decl)
            if name and node.type == "type_definition":
                names[name] = ("typedef", body)
            elif name and operator == "function_declarator":
                names[name] = ("function", node.child_by_field_name("body"))
    if typ is not None and typ.type in _TAGS and (body is not None or typ == node):
        tag = typ.child_by_field_name("name")
        if tag is not None:
            names.setdefault(tag.text.decode(), (typ.type.removesuffix("_specifier"), body))
    return names


class CBackend(Backend):
    name = "c"

    def parse(self, text: str) -> dict[str, Symbol]:
        root = _PARSER.parse(text.encode()).root_node
        groups = defaultdict(list)
        for site, guards in _scope(root):
            if site.has_error:
                continue
            decl = site.child_by_field_name("body") if site.type == "linkage_specification" else site
            if decl is None:
                continue
            names = _names(decl)
            if not names:
                continue
            prev = site.prev_named_sibling
            doc = block_doc(prev) if _is_doc(prev) else None
            end = site.end_point.row + 1
            if site.type in _TAGS and (semi := site.next_sibling) is not None and semi.type == ";":
                end = semi.end_point.row + 1
            for name, (namespace, body) in names.items():
                kind = "function" if namespace == "function" else "class"
                sym = Symbol(name, kind, site.start_point.row + 1, end, body.start_point.row + 2 if body else None, doc)
                groups[name].append((sym, namespace, guards))
                doc = None

        symbols = {}
        for name, entries in groups.items():
            for sym, namespace, guards in entries:
                key = name
                if len(entries) > 1:
                    if namespace in ("struct", "enum") and any(other != namespace for _, other, _ in entries):
                        key += f"[{namespace}]"
                    if sym.body_lineno is None and any(s.body_lineno is not None and ns == namespace for s, ns, _ in entries):
                        key += "[decl]"
                    if guards:
                        key += "[" + ",".join(guards) + "]"
                if key in symbols:
                    raise SyntaxError(f"C key '{key}' is shared by declarations at lines {symbols[key].lineno} and {sym.lineno}")
                symbols[key] = replace(sym, name=key)
        kids = root.named_children
        file_doc = block_doc(kids[0]) if len(kids) >= 2 and _is_doc(kids[0]) and kids[1].type.startswith("preproc_") else None
        return {MODULE: Symbol(MODULE, "module", 0, 0, None, file_doc, tuple(symbols)), **symbols}

    def partial(self, text: str) -> tuple[tuple[int, int], ...]:
        root = _PARSER.parse(text.encode()).root_node
        if not root.has_error:
            return ()
        return tuple((n.start_point.row + 1, max(n.start_point.row + 1, n.end_point.row + bool(n.end_point.column))) for n, _ in _scope(root) if n.has_error)

    def strip(self, text: str, cuts: list[Cut]) -> str:
        root = _PARSER.parse(text.encode()).root_node
        return strip_block_docs(text, cuts, (n for n in _nodes(root) if _is_doc(n)))

    def shape(self, text: str) -> str:
        root = _PARSER.parse(text.encode()).root_node
        return repr([n.text for n in _nodes(root) if not n.child_count and not _is_doc(n)])
