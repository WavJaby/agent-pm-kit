"""JavaScript backend (`.js`, `.mjs`, `.cjs`): tree-sitter reads declarations, JSDoc blocks carry the notes.

Keys: `name`, `Class.member`, `Class.#private`, `Class.[computed]`; `default` for an anonymous `export default`, `exports` for `module.exports = function`.
CommonJS `exports.x =` / `module.exports.x =` key `x`; `module.exports = {...}` keys its members bare; `X.prototype.m =` keys `X.m`; object-literal members key `obj.member`.
A repeated key is never a refusal: a getter/setter pair, a static and an instance member, a redeclared `var` or function take `[get]` / `[set]` / `[static]` when the tags tell them apart, else `[2]`, `[3]` in source order.
Not keyed: statements inside bodies, destructured bindings, values wrapped in calls (`Object.freeze({...})`), IIFEs, `exports[expr]`.

A declaration tree-sitter could not read is keyed only when its body's braces close on their own (leaf-token depth) and no error sits in its header; every other line of an error range is reported by `partial`, never dropped silently.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict

import tree_sitter_javascript
from tree_sitter import Language, Node, Parser

from _lang import MODULE, Backend, Cut, Symbol, qualify
from _lang_block import block_doc, strip_block_docs

_PARSER = Parser(Language(tree_sitter_javascript.language()))
_DECLS = {"function_declaration", "generator_function_declaration", "class_declaration"}
_FUNCTIONS = {"function_declaration", "generator_function_declaration", "function_expression", "function", "generator_function", "arrow_function", "method_definition"}
_CLASSES = {"class_declaration", "class"}
_EXPORTED_VALUES = _CLASSES | {"function_expression", "function", "generator_function", "arrow_function", "object"}
_BRACES = {"statement_block", "class_body", "object"}
_OPEN = {"{", "${"}
_KEY_JUNK = re.compile(r"[\s`]+")  # a key holds no whitespace and no backtick


def _rows(node: Node) -> tuple[int, int]:
    return node.start_point.row + 1, node.end_point.row + 1


def _is_doc(node: Node | None) -> bool:
    return node is not None and node.type == "comment" and node.text.startswith(b"/**") and not node.text.startswith(b"/**/")


def _doc_of(node: Node):
    prev = node.prev_named_sibling
    return block_doc(prev) if _is_doc(prev) else None


def _text(node: Node | None) -> str | None:
    return None if node is None else _KEY_JUNK.sub("", node.text.decode("utf-8"))


def _unwrap(node: Node | None) -> Node | None:
    while node is not None and node.type == "parenthesized_expression" and node.named_child_count:
        node = node.named_children[0]
    return node


def _body(value: Node) -> Node | None:
    """The node whose braces or extent bound a value: a function or class body, an object literal, or the expression itself."""
    if value.type in _FUNCTIONS or value.type in _CLASSES:
        return value.child_by_field_name("body")
    return value


def _leaves(node: Node):
    stack = [node]
    while stack:
        n = stack.pop()
        if n.child_count == 0:
            yield n
        else:
            stack.extend(reversed(n.children))


def _braces_close(body: Node) -> bool:
    """True when the body's first token opens a brace that the last token closes, by counting leaf tokens: independent of how the grammar recovered.

    Errors elsewhere in the body do not matter here: the end is set by the braces alone. Zero-width missing leaves are not text, so they never count.
    """
    leaves = [leaf for leaf in _leaves(body) if not leaf.is_missing]
    if not leaves or leaves[0].type != "{":
        return False
    depth = 0
    for i, leaf in enumerate(leaves):
        if leaf.type in _OPEN:
            depth += 1
        elif leaf.type == "}":
            depth -= 1
            if depth == 0:
                return i == len(leaves) - 1
    return False


def _verified(site: Node, bodies: list[Node], braces: set[str] = _BRACES) -> bool:
    """A declaration that tree-sitter read with errors counts only when each body closes on its own and the header is error-free."""
    if not site.has_error:
        return True
    if not bodies:
        return False
    if not all(_braces_close(b) if b.type in braces else not (b.has_error or b.is_missing) for b in bodies):
        return False
    skip = {b.id for b in bodies}
    stack = [site]
    while stack:
        n = stack.pop()
        if n.id in skip:
            continue
        if n.is_error or n.is_missing:
            return False
        stack.extend(n.children)
    return True


def _tags(node: Node) -> tuple[str, ...]:
    kinds = {c.type for c in node.children if not c.is_named}
    return tuple(t for t in ("static", "get", "set") if t in kinds)


def _target(left: Node | None) -> tuple[str, str] | None:
    """(owner, name) a CommonJS assignment target binds: exports.x, module.exports.x, X.prototype.m, module.exports."""
    if left is None or left.type != "member_expression":
        return None
    prop = _text(left.child_by_field_name("property"))
    obj = left.child_by_field_name("object")
    if prop is None or obj is None:
        return None
    if obj.type == "identifier" and obj.text == b"exports":
        return "", prop
    if obj.type == "member_expression" and _text(obj.child_by_field_name("property")) == "exports" and obj.child_by_field_name("object").text == b"module":
        return "", prop
    if obj.type == "member_expression" and _text(obj.child_by_field_name("property")) == "prototype" and obj.child_by_field_name("object").type == "identifier":
        return obj.child_by_field_name("object").text.decode("utf-8"), prop
    if obj.text == b"module" and prop == "exports":
        return "", "exports"
    return None


def _nodes(root: Node):
    stack = [root]
    while stack:
        n = stack.pop()
        yield n
        stack.extend(reversed(n.children))


class _Scan:
    def _unwrap(self, node: Node | None) -> Node | None:
        return _unwrap(node)

    def _body(self, value: Node) -> Node | None:
        if value.type in self._FUNCTIONS or value.type in self._CLASSES:
            return value.child_by_field_name("body")
        return value

    def __init__(self) -> None:
        self.entries: list[tuple] = []  # (owner, name, tags, kind, lineno, endlineno, body_lineno, doc)
        self.good: list[tuple[int, int]] = []  # keyed items: they cover error ranges they sit in
        self.errors: list[tuple[int, int]] = []  # ERROR nodes
        self.skipped: list[tuple[int, int]] = []  # damaged items that were not keyed: reported even inside a keyed container

    _DECLS = _DECLS
    _FUNCTIONS = _FUNCTIONS
    _CLASSES = _CLASSES
    _EXPORTED_VALUES = _EXPORTED_VALUES
    _BRACES = _BRACES

    def container(self, node: Node, owner: str) -> None:
        for child in node.children:
            if child.type == "ERROR":
                self.errors.append(_rows(child))
                self.container(child, owner)
            else:
                self.item(child, owner)

    def item(self, node: Node, owner: str) -> None:
        site, inner, anon = node, node, None
        if node.type == "export_statement":
            inner = node.child_by_field_name("declaration") or node.child_by_field_name("value")
            if inner is None:  # `export { a }`, `export * from`: nothing to key
                if node.has_error:
                    self.skipped.append(_rows(node))
                return
            if any(c.type == "default" for c in node.children):
                anon = "default"
        if not self.declare(site, inner, owner, anon):
            self.skipped.append(_rows(site))

    def bindings(self, site: Node, inner: Node, owner: str, anon: str | None):
        """(owner, name, tags, value, is_module_object) for each name `inner` declares; empty when it declares none."""
        t = inner.type
        if t in ("lexical_declaration", "variable_declaration"):
            out = []
            for d in inner.children:
                name = d.child_by_field_name("name")
                if d.type == "variable_declarator" and name is not None and name.type == "identifier":
                    out.append((owner, _text(name), (), self._unwrap(d.child_by_field_name("value")), False))
            return out
        if t in self._DECLS or t in self._EXPORTED_VALUES:  # `export default <value>` binds the anonymous name `default`
            name = _text(inner.child_by_field_name("name")) or anon
            return [(owner, name, (), inner, False)] if name else []
        if t == "method_definition":
            return [(owner, _text(inner.child_by_field_name("name")), _tags(inner), inner, False)]
        if t == "field_definition":
            return [(owner, _text(inner.child_by_field_name("property")), _tags(inner), self._unwrap(inner.child_by_field_name("value")), False)]
        if t == "pair":
            return [(owner, _text(inner.child_by_field_name("key")), (), self._unwrap(inner.child_by_field_name("value")), False)]
        if t == "expression_statement" and inner.named_child_count:
            expr = inner.named_children[0]
            if expr.type == "assignment_expression":
                target = _target(expr.child_by_field_name("left"))
                right = self._unwrap(expr.child_by_field_name("right"))
                if target is None or right is None:
                    return []
                if right.type == "object" and expr.child_by_field_name("left").text == b"module.exports":
                    return [("", None, (), right, True)]  # members of module.exports bind bare
                return [(*target, (), right, False)]
        return []

    def declare(self, site: Node, inner: Node, owner: str, anon: str | None) -> bool:
        """Record what `site` declares; True when it is clean or verified, False when it is damaged and unkeyable."""
        found = [b for b in self.bindings(site, inner, owner, anon) if b[1] is not None or b[4]]
        if not found:
            return not (site.has_error or site.is_error or site.is_missing)
        bodies = [b for b in (self._body(v) for _, _, _, v, _ in found if v is not None) if b is not None]
        if site.has_error and not _verified(site, bodies, self._BRACES):
            return False
        self.good.append(_rows(site))
        end = max((b.end_point.row + 1 for b in bodies), default=0) if site.has_error else _rows(site)[1]
        for n, (o, name, tags, value, module_object) in enumerate(found):
            if module_object:
                self.container(value, "")
                continue
            kind, body_line = "attribute", None
            if value is not None and value.type in self._FUNCTIONS:
                kind = "function"
                body = self._body(value)
                body_line = None if body is None else body.start_point.row + (2 if body.type == "statement_block" else 1)
            elif value is not None and value.type in self._CLASSES:
                kind = "class"
            self.entries.append((o, name, tags, kind, _rows(site)[0], end, body_line, _doc_of(site) if n == 0 else None))
            if value is not None and (kind == "class" or value.type == "object"):
                self.container(self._body(value), qualify(o, name))
        return True


def _resolve(entries: list[tuple]) -> dict[str, Symbol]:
    counts = Counter(qualify(o, n) for o, n, *_ in entries)
    members = defaultdict(list)
    for o, n, *_ in entries:
        members[o].append(n)
    out: dict[str, Symbol] = {}
    for o, name, tags, kind, lineno, end, body_line, doc in entries:
        base = qualify(o, name)
        key = f"{base}[{','.join(tags)}]" if tags and counts[base] > 1 else base
        final, n = key, 1
        while final in out:
            n += 1
            final = f"{key}[{n}]"
        out[final] = Symbol(final, kind, lineno, end, body_line, doc, tuple(members[base]) if kind == "class" else ())
    return out


def _module_doc(root: Node):
    """A `/**` block that opens the file and is followed by `import` or a directive: nothing else can own it."""
    kids = [c for c in root.named_children if c.type != "hash_bang_line"]
    if len(kids) < 2 or not _is_doc(kids[0]):
        return None
    second = kids[1]
    directive = second.type == "expression_statement" and second.named_child_count and second.named_children[0].type == "string"
    return block_doc(kids[0]) if second.type == "import_statement" or directive else None


def _ranges(rows) -> tuple[tuple[int, int], ...]:
    out: list[list[int]] = []
    for r in sorted(rows):
        if out and out[-1][1] == r - 1:
            out[-1][1] = r
        else:
            out.append([r, r])
    return tuple((a, b) for a, b in out)


class JsBackend(Backend):
    name = "js"
    _parser = _PARSER
    _scan_cls = _Scan

    def _scan(self, text: str):
        root = self._parser.parse(text.encode("utf-8")).root_node
        scan = self._scan_cls()
        scan.container(root, "")
        return root, scan

    def parse(self, text: str) -> dict[str, Symbol]:
        root, scan = self._scan(text)
        symbols = _resolve(scan.entries)
        top = tuple(n for o, n, *_ in scan.entries if o == "")
        return {MODULE: Symbol(MODULE, "module", 0, 0, None, _module_doc(root), top), **symbols}

    def partial(self, text: str) -> tuple[tuple[int, int], ...]:
        _, scan = self._scan(text)
        covered = {r for a, b in scan.good for r in range(a, b + 1)}
        rows = {r for a, b in scan.errors for r in range(a, b + 1)} - covered
        return _ranges(rows | {r for a, b in scan.skipped for r in range(a, b + 1)})

    def strip(self, text: str, cuts: list[Cut]) -> str:
        root = self._parser.parse(text.encode("utf-8")).root_node
        return strip_block_docs(text, cuts, (n for n in _nodes(root) if _is_doc(n)))

    def shape(self, text: str) -> str:
        root = self._parser.parse(text.encode("utf-8")).root_node
        return repr([n.text for n in _nodes(root) if not n.child_count and not _is_doc(n)])
