"""TypeScript backend (`.ts`, `.mts`, `.cts`, `.tsx`): subclasses JsBackend with `tree-sitter-typescript` (TS + TSX grammars).

Adds TS-only declarations (`interface`, `type` alias, `enum`, `namespace`/`module`, `abstract` classes and members, `public_field_definition`, `property_signature`) and `.d.ts` ambient declarations (`declare ...`).
Overload signatures (`function_signature`, `method_signature`) are dropped when an implementation with the same `(owner, name, tags)` exists in the file (inheriting the first overload's JSDoc when the implementation has none), and keyed normally when bodiless (interfaces, `.d.ts`).
"""

from __future__ import annotations

import tree_sitter_typescript
from tree_sitter import Language, Node, Parser

from _lang_js import JsBackend, _CLASSES, _DECLS, _EXPORTED_VALUES, _FUNCTIONS, _Scan, _rows, _tags, _text

_TS_PARSER = Parser(Language(tree_sitter_typescript.language_typescript()))
_TSX_PARSER = Parser(Language(tree_sitter_typescript.language_tsx()))
_UNWRAP_FIRST = {"parenthesized_expression", "as_expression", "satisfies_expression", "non_null_expression"}


def _ts_name(node: Node | None) -> str | None:
    raw = _text(node)
    if raw and node is not None and node.type == "string":
        raw = raw.strip("\"'")
    return raw or None


class _TsScan(_Scan):
    _CLASSES = _CLASSES | {"abstract_class_declaration", "interface_declaration", "enum_declaration", "internal_module", "module"}
    _DECLS = _DECLS | _CLASSES | {"type_alias_declaration", "function_signature"}
    _FUNCTIONS = _FUNCTIONS | {"function_signature", "method_signature", "abstract_method_signature"}
    _EXPORTED_VALUES = _EXPORTED_VALUES | _CLASSES
    _BRACES = _Scan._BRACES | {"interface_body", "enum_body"}

    def __init__(self) -> None:
        super().__init__()
        self._sig_indices: set[int] = set()

    def _unwrap(self, node: Node | None) -> Node | None:
        while node is not None and node.named_child_count:
            if node.type in _UNWRAP_FIRST:
                node = node.named_children[0]
            elif node.type == "type_assertion":
                node = node.named_children[-1]
            else:
                break
        return node

    def item(self, node: Node, owner: str) -> None:
        site, inner, anon = node, node, None
        while inner is not None:
            if inner.type == "export_statement":
                nxt = inner.child_by_field_name("declaration") or inner.child_by_field_name("value")
                if nxt is None:
                    if site.has_error:
                        self.skipped.append(_rows(site))
                    return
                if any(c.type == "default" for c in inner.children):
                    anon = "default"
                inner = nxt
            elif inner.type == "ambient_declaration":
                nxt = next((c for c in inner.named_children if c.type != "global"), None)
                if nxt is None:
                    if site.has_error:
                        self.skipped.append(_rows(site))
                    return
                inner = nxt
            elif inner.type == "expression_statement" and inner.named_child_count == 1 and inner.named_children[0].type == "internal_module":
                inner = inner.named_children[0]
            else:
                break
        if not self.declare(site, inner, owner, anon):
            self.skipped.append(_rows(site))

    def bindings(self, site: Node, inner: Node, owner: str, anon: str | None):
        t = inner.type
        if t == "type_alias_declaration":
            return [(owner, _text(inner.child_by_field_name("name")), (), None, False)]
        if t in ("internal_module", "module"):
            return [(owner, _ts_name(inner.child_by_field_name("name")) or anon, (), inner, False)]
        if t == "public_field_definition":
            return [(owner, _text(inner.child_by_field_name("name")), _tags(inner), self._unwrap(inner.child_by_field_name("value")), False)]
        if t == "property_signature":
            return [(owner, _text(inner.child_by_field_name("name")), _tags(inner), None, False)]
        if t in ("function_signature", "method_signature", "abstract_method_signature"):
            return [(owner, _text(inner.child_by_field_name("name")), _tags(inner), inner, False)]
        if t == "enum_assignment":
            return [(owner, _ts_name(inner.child_by_field_name("name")), (), None, False)]
        if t in ("property_identifier", "string") and inner.parent is not None and inner.parent.type == "enum_body":
            return [(owner, _ts_name(inner), (), None, False)]
        return super().bindings(site, inner, owner, anon)

    def declare(self, site: Node, inner: Node, owner: str, anon: str | None) -> bool:
        before = len(self.entries)
        ok = super().declare(site, inner, owner, anon)
        if ok and inner.type in ("function_signature", "method_signature"):
            self._sig_indices.update(range(before, len(self.entries)))
        return ok

    def drop_overloads(self) -> None:
        if not self._sig_indices:
            return
        impls = {(e[0], e[1], e[2]) for i, e in enumerate(self.entries) if i not in self._sig_indices and e[3] == "function"}
        if not impls:
            return
        sig_docs: dict[tuple, object] = {}
        kept = []
        for i, e in enumerate(self.entries):
            key = (e[0], e[1], e[2])
            if i in self._sig_indices and key in impls:
                if e[7] is not None and key not in sig_docs:
                    sig_docs[key] = e[7]
                continue
            if i not in self._sig_indices and e[3] == "function" and e[7] is None and key in sig_docs:
                e = (*e[:7], sig_docs.pop(key))
            kept.append(e)
        self.entries = kept


class TsBackend(JsBackend):
    name = "ts"
    _parser = _TS_PARSER
    _scan_cls = _TsScan

    def _scan(self, text: str):
        root, scan = super()._scan(text)
        scan.drop_overloads()
        return root, scan


class TsxBackend(TsBackend):
    name = "tsx"
    _parser = _TSX_PARSER
