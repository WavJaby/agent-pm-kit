// SPDX-License-Identifier: MIT
// Java backend: Javadoc blocks carry the notes.
//
// A doc block is the `/**` comment that is the declaration's immediate previous sibling. Annotations sit inside the declaration (`modifiers`), so `@Override` between Javadoc and `void run()` does not separate them.
// File-level note = a `/**` block before `package` or `import`: the only position no declaration can claim. A file without either has none; a note written there lands on the first type.
//
// Keys: `Outer.Inner.method`. A method is keyed by bare name unless the class overloads it, then `name(Type,Type)` with qualifying prefixes dropped (`Map<String,T>`), so a dot in a key always means nesting.
// The first overload of an annotated method therefore re-keys its note: reported LOST, and the body digest proposes the new key.
// A field with several declarators (`int a, b;`) is one symbol per declarator; its Javadoc attaches to the first.
import fs from "node:fs";
import path from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import { blockDoc, stripBlockDocs } from "./block.ts";
import { MODULE, endLine, field, moduleSym, nodes, qualify, startLine, tokens, withTree, type Backend, type Cut, type Doc, type Language, type Sym } from "./symbol.ts";

const TYPE_DECLS = new Set(["class_declaration", "interface_declaration", "enum_declaration", "record_declaration", "annotation_type_declaration"]);
const FIELD_DECLS = new Set(["field_declaration", "constant_declaration"]);
const COMMENTS = new Set(["block_comment", "line_comment"]);
// No signature of their own to key: initializer blocks, a record's compact constructor (`R { ... }`).
const UNKEYED = new Set(["block", "static_initializer", "compact_constructor_declaration", ";"]);

const isDoc = (n: Node | null | undefined): n is Node => n?.type === "block_comment" && n.text.startsWith("/**") && !n.text.startsWith("/**/");

function docOf(node: Node): Doc | null {
  const prev = node.previousNamedSibling;
  return isDoc(prev) ? blockDoc(prev) : null;
}

function paramTypes(params: Node | null): string[] {
  const out: string[] = [];
  for (const p of params?.namedChildren ?? []) {
    const spread = p.type === "spread_parameter"; // the grammar gives it no `type` field: the type is the child after any modifiers
    const t = spread ? p.namedChildren.find((c) => c.type !== "modifiers" && !COMMENTS.has(c.type)) : field(p, "type");
    if (t) out.push(t.text.replace(/\s+/g, "").replace(/[\p{L}\p{N}_$]+\./gu, "") + (spread ? "..." : "")); // java.util.Map -> Map
  }
  return out;
}

/** The declarations directly inside a type body. An enum keeps its methods one level down, in `enum_body_declarations`. */
const decls = (body: Node | null): Node[] => (body?.namedChildren ?? []).flatMap((c) => (c.type === "enum_body_declarations" ? c.namedChildren : COMMENTS.has(c.type) || UNKEYED.has(c.type) ? [] : [c]));

/** node id -> member name for the methods of one body, bare unless overloaded. */
function methodKeys(body: Node[]): Map<number, string> {
  const groups = new Map<string, Node[]>();
  for (const m of body) {
    if (TYPE_DECLS.has(m.type) || FIELD_DECLS.has(m.type) || m.type === "enum_constant") continue;
    const name = field(m, "name")?.text;
    if (name !== undefined) groups.set(name, [...(groups.get(name) ?? []), m]);
  }
  return new Map([...groups].flatMap(([name, ms]) => ms.map((m): [number, string] => [m.id, ms.length === 1 ? name : `${name}(${paramTypes(field(m, "parameters")).join(",")})`])));
}

function walk(body: Node, prefix: string, out: Map<string, Sym>): void {
  const members = decls(body);
  const keys = methodKeys(members);
  for (const d of members) {
    const name = field(d, "name")?.text;
    const put = (n: string, kind: Sym["kind"], doc: Doc | null, inner: Node | null = null, names: string[] = []): string => {
      const key = qualify(prefix, n);
      out.set(key, { name: key, kind, line: startLine(d), end: endLine(d), bodyLine: inner && startLine(inner) + 1, doc, members: names });
      return key;
    };
    if (TYPE_DECLS.has(d.type) && name !== undefined) {
      const inner = field(d, "body");
      const key = put(
        name,
        "class",
        docOf(d),
        inner,
        decls(inner).flatMap((m) => field(m, "name")?.text ?? []),
      );
      if (inner) walk(inner, key, out);
    } else if (FIELD_DECLS.has(d.type)) {
      let doc = docOf(d);
      for (const v of d.childrenForFieldName("declarator")) {
        const n = field(v, "name");
        if (!n) continue;
        put(n.text, "attribute", doc);
        doc = null;
      }
    } else if (d.type === "enum_constant" && name !== undefined) put(name, "attribute", docOf(d));
    else if (keys.has(d.id)) put(keys.get(d.id)!, "function", docOf(d), field(d, "body"));
  }
}

function checked(root: Node): Node {
  if (!root.hasError) return root;
  const bad = [...nodes(root)].find((n) => n.isError || n.isMissing) ?? root;
  throw new SyntaxError(`Java syntax error at line ${startLine(bad)}`);
}

class JavaBackend implements Backend {
  readonly #parser: Parser;
  constructor(parser: Parser) {
    this.#parser = parser;
  }

  parse(text: string): Map<string, Sym> {
    return withTree(this.#parser, text, (tree) => {
      const root = checked(tree);
      const [first, second] = root.namedChildren;
      const doc = isDoc(first) && second && ["package_declaration", "import_declaration"].includes(second.type) ? blockDoc(first) : null;
      const out = new Map([
        [
          MODULE,
          moduleSym(
            doc,
            root.namedChildren.flatMap((d) => (TYPE_DECLS.has(d.type) && field(d, "name")?.text) || []),
          ),
        ],
      ]);
      walk(root, MODULE, out);
      return out;
    });
  }

  partial(): [number, number][] {
    return [];
  }

  strip(text: string, cuts: readonly Cut[]): string {
    return withTree(this.#parser, text, (root) => stripBlockDocs(text, cuts, checked(root).descendantsOfType("block_comment").filter(isDoc)));
  }

  shape(text: string): string {
    return withTree(this.#parser, text, (root) => tokens(checked(root), (n) => COMMENTS.has(n.type)).join(" "));
  }
}

export const JAVA: Language = {
  name: "java",
  suffixes: [".java"],
  grammar: "tree-sitter-java.wasm",
  open: (parser) => new JavaBackend(parser),
  skip: (base) => base === "package-info.java" || base === "module-info.java",
  defaultPackage: (repo) => (fs.statSync(path.join(repo, "src"), { throwIfNoEntry: false })?.isDirectory() ? "src" : null),
};
