"""Java backend: tree-sitter reads symbols, Javadoc blocks carry the notes.

tree-sitter rather than a Java-in-Python parser: `javalang` stops at Java 8 (no records, sealed types, switch expressions, text blocks), and tree-sitter's per-language grammar is the same API the next language will use.

A doc block is the `/**` comment that is the declaration's immediate previous sibling. Annotations sit *inside* the declaration (`modifiers`), so `@Override` between the Javadoc and `void run()` does not separate them.
The file-level note is a `/**` block *before* `package` -- the only position no declaration can claim. A file with no `package` line has no such position; a note written there lands on the first type, which is where a reader of that file would look anyway.

Keys: `Outer.Inner.method`. A method is keyed by bare name unless the class overloads it, then by `name(Type,Type)` with qualifying prefixes dropped (`Map<String,T>`, not `java.util.Map<String,T>`) so a dot in a key always means nesting.
Adding the first overload of an annotated method therefore re-keys its note -- reported as LOST, and the body digest proposes the new key by itself.
A field declaration with several declarators (`int a, b;`) is one symbol per declarator; its Javadoc attaches to the first.
"""

from __future__ import annotations

import re
from pathlib import Path

import tree_sitter_java
from tree_sitter import Language, Node, Parser

from _lang import MODULE, Backend, Cut, Doc, Symbol, qualify

_PARSER = Parser(Language(tree_sitter_java.language()))

TYPE_DECLS = {"class_declaration", "interface_declaration", "enum_declaration",
              "record_declaration", "annotation_type_declaration"}
FIELD_DECLS = {"field_declaration", "constant_declaration"}
COMMENTS = {"block_comment", "line_comment"}
# Not declarations a note can own: initializer blocks and a record's compact constructor (`R { ... }`) have no signature of their own to key.
UNKEYED = {"block", "static_initializer", "compact_constructor_declaration", ";"}


def _text(node: Node) -> str:
    return node.text.decode("utf-8")


def _is_doc(node: Node | None) -> bool:
    return node is not None and node.type == "block_comment" and node.text.startswith(b"/**")


def _clean(raw: list[str]) -> tuple[str, ...]:
    """The comment's own lines with `/**`, the ` * ` leaders and `*/` removed, one entry per line."""
    out = []
    for i, line in enumerate(raw):
        s = line.strip()
        if i == 0 and s.startswith("/**"):
            s = s[3:].strip()
        if i == len(raw) - 1 and s.endswith("*/"):
            s = s[:-2].rstrip()
        if s.startswith("*"):
            s = s[1:]
            if s.startswith(" "):
                s = s[1:]
        out.append(s.rstrip())
    return tuple(out)


def _doc(comment: Node) -> Doc:
    # The comment's own text, not the source lines: a one-line Javadoc can share its line with the declaration (`/** @@ x */ A,`), and a marker has to be at the start of the *comment's* line, not the file's.
    raw = _text(comment).splitlines()
    first, last = comment.start_point.row + 1, comment.end_point.row + 1
    dl = _clean(raw)
    return Doc("\n".join(dl).strip(), first, last, dl)


def _doc_of(node: Node) -> Doc | None:
    prev = node.prev_named_sibling
    return _doc(prev) if _is_doc(prev) else None


def _param_types(params: Node | None) -> list[str]:
    out = []
    for p in params.named_children if params else ():
        spread = p.type == "spread_parameter"  # the grammar gives it no `type` field: the type is the child after any modifiers
        t = next((c for c in p.named_children if c.type != "modifiers" and c.type not in COMMENTS), None) if spread else p.child_by_field_name("type")
        if t is None:
            continue
        s = re.sub(r"\s+", "", _text(t))
        s = re.sub(r"\b[\w$]+\.", "", s)  # java.util.Map -> Map: a dot in a key means nesting
        out.append(s + ("..." if spread else ""))
    return out


def _method_keys(body: Node) -> dict[int, str]:
    """node id -> member name for the methods of one body, bare unless overloaded."""
    groups: dict[str, list[Node]] = {}
    for m in _decls(body):
        if m.type in TYPE_DECLS or m.type in FIELD_DECLS or m.type == "enum_constant":
            continue
        name = m.child_by_field_name("name")
        if name is not None:
            groups.setdefault(_text(name), []).append(m)
    keys = {}
    for name, nodes in groups.items():
        for n in nodes:
            keys[n.id] = name if len(nodes) == 1 else f"{name}({','.join(_param_types(n.child_by_field_name('parameters')))})"
    return keys


def _decls(body: Node):
    """The declarations directly inside a type body. An enum keeps its methods one level down, in `enum_body_declarations`."""
    for c in body.named_children:
        if c.type == "enum_body_declarations":
            yield from c.named_children
        elif c.type not in COMMENTS and c.type not in UNKEYED:
            yield c


def _walk(body: Node, prefix: str, out: dict[str, Symbol]) -> None:
    keys = _method_keys(body)
    for d in _decls(body):
        name = d.child_by_field_name("name")
        lineno, end = d.start_point.row + 1, d.end_point.row + 1
        if d.type in TYPE_DECLS and name is not None:
            key = qualify(prefix, _text(name))
            inner = d.child_by_field_name("body")
            members = tuple(_text(n) for m in (_decls(inner) if inner else ()) if (n := m.child_by_field_name("name")))
            out[key] = Symbol(key, "class", lineno, end, inner.start_point.row + 2 if inner else None, _doc_of(d), members)
            if inner:
                _walk(inner, key, out)
        elif d.type in FIELD_DECLS:
            doc = _doc_of(d)
            for v in d.children_by_field_name("declarator"):
                n = v.child_by_field_name("name")
                if n is None:
                    continue
                key = qualify(prefix, _text(n))
                out[key] = Symbol(key, "attribute", lineno, end, None, doc)
                doc = None
        elif d.type == "enum_constant" and name is not None:
            key = qualify(prefix, _text(name))
            out[key] = Symbol(key, "attribute", lineno, end, None, _doc_of(d))
        elif d.id in keys:
            key = qualify(prefix, keys[d.id])
            block = d.child_by_field_name("body")
            out[key] = Symbol(key, "function", lineno, end, block.start_point.row + 2 if block else None, _doc_of(d))


def _module_doc(root: Node) -> Doc | None:
    """A `/**` block that opens the file *and* is followed by `package`/`import`: nothing else can own it."""
    kids = root.named_children
    if kids and _is_doc(kids[0]) and len(kids) > 1 and kids[1].type in ("package_declaration", "import_declaration"):
        return _doc(kids[0])
    return None


class JavaBackend(Backend):
    name = "java"

    def skip(self, path: Path) -> bool:
        return path.name in ("package-info.java", "module-info.java")

    def _tree(self, text: str):
        tree = _PARSER.parse(text.encode("utf-8"))
        if tree.root_node.has_error:
            bad = next((n for n in _nodes(tree.root_node) if n.type == "ERROR" or n.is_missing), tree.root_node)
            raise SyntaxError(f"Java syntax error at line {bad.start_point.row + 1}")
        return tree

    def parse(self, text: str) -> dict[str, Symbol]:
        root = self._tree(text).root_node
        out: dict[str, Symbol] = {}
        members = tuple(_text(n) for d in root.named_children if d.type in TYPE_DECLS and (n := d.child_by_field_name("name")))
        out[MODULE] = Symbol(MODULE, "module", 0, 0, None, _module_doc(root), members)
        _walk(root, MODULE, out)
        return out

    def strip(self, text: str, cuts: list[Cut]) -> str:
        """Byte-range based, on the comment node itself, so a Javadoc that shares a line with code (`/** @@ x */ A,` in an enum) is cut exactly and the code around it is untouched.

        A comment that owned whole lines disappears with its lines; one that shared a line takes the space after it along. Line endings are the file's own.
        """
        data = text.encode("utf-8")
        nl = b"\r\n" if b"\r\n" in data else b"\n"
        root = self._tree(text).root_node
        by_row = {n.start_point.row + 1: n for n in _nodes(root) if _is_doc(n)}
        for cut in sorted(cuts, key=lambda c: -c.first):
            node = by_row.get(cut.first)
            if node is None:
                raise SystemExit(f"line {cut.first}: no Javadoc starts here; the file changed under the extract")
            start, end = node.start_byte, node.end_byte
            line_start = data.rfind(b"\n", 0, start) + 1
            line_end = data.find(b"\n", end)
            line_end = len(data) if line_end < 0 else line_end + 1
            alone = not data[line_start:start].strip() and not data[end:line_end].strip()
            raw = node.text.decode("utf-8").splitlines()
            kept = raw[: cut.marker - cut.first]
            while kept and kept[-1].strip() in ("", "*"):
                kept.pop()
            if not kept or (len(kept) == 1 and kept[0].strip() == "/**"):
                # The Javadoc was nothing but the note.
                if alone:
                    data = data[:line_start] + data[line_end:]
                else:
                    trail = end
                    while trail < len(data) and data[trail:trail + 1] == b" ":
                        trail += 1
                    data = data[:start] + data[trail:]
                continue
            if len(kept) == 1:
                kept[0] = kept[0].rstrip() + " */"
            else:
                lead = data[line_start:start].decode("utf-8")
                kept.append((lead if not lead.strip() else "") + " */")
            data = data[:start] + nl.join(k.encode("utf-8") for k in kept) + data[end:]
        return data.decode("utf-8")

    def shape(self, text: str) -> str:
        """Every token that is not a comment, in order. Stricter than an AST dump and needs no printer: a strip that touched anything but a comment changes this string."""
        root = self._tree(text).root_node
        return " ".join(_text(n) for n in _nodes(root) if not n.children and n.type not in COMMENTS)

    def default_package(self, repo: Path) -> str | None:
        return "src" if (repo / "src").is_dir() else None


def _nodes(node: Node):
    stack = [node]
    while stack:
        n = stack.pop()
        yield n
        stack.extend(reversed(n.children))
