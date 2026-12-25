// SPDX-License-Identifier: MIT
// TypeScript backends (`.ts`, `.mts`, `.cts`; `.tsx` has its own grammar): the JavaScript backend plus TS-only declarations.
//
// Adds `interface`, `type` alias, `enum`, `namespace` / `module`, `abstract` classes and members, class fields, property signatures and ambient declarations (`declare ...`).
// An overload signature is dropped when an implementation with the same owner, name and tags exists in the file, which inherits the first overload's JSDoc when it has none; a bodiless one (interface, `.d.ts`) is keyed.
import type { Node } from "web-tree-sitter";
import { BRACES, CLASSES, DECLS, EXPORTED_VALUES, FUNCTIONS, JsBackend, Scan, rows, keyText, tags, type Binding, type Entry } from "./js.ts";
import { field, type Doc, type Language } from "./symbol.ts";

const SIGNATURES = ["function_signature", "method_signature"];
const TS_CLASSES = ["abstract_class_declaration", "interface_declaration", "enum_declaration", "internal_module", "module"];
const UNWRAP_FIRST = new Set(["parenthesized_expression", "as_expression", "satisfies_expression", "non_null_expression"]);

/** keyText without a string name's quotes (`declare module "x"`, `enum E { "a" }`). */
const unquoted = (n: Node | null): string | null => (n?.type === "string" ? keyText(n)!.replace(/^["']+|["']+$/g, "") : keyText(n)) || null;

class TsScan extends Scan {
  readonly #signatures = new Set<Entry>();
  protected override readonly classes = new Set([...CLASSES, ...TS_CLASSES]);
  protected override readonly decls = new Set([...DECLS, ...this.classes, "type_alias_declaration", "function_signature"]);
  protected override readonly functions = new Set([...FUNCTIONS, ...SIGNATURES, "abstract_method_signature"]);
  protected override readonly exportedValues = new Set([...EXPORTED_VALUES, ...this.classes]);
  protected override readonly braces = new Set([...BRACES, "interface_body", "enum_body"]);

  protected override unwrap(node: Node | null): Node | null {
    while (node?.namedChildCount) {
      if (UNWRAP_FIRST.has(node.type)) node = node.namedChild(0);
      else if (node.type === "type_assertion") node = node.namedChild(node.namedChildCount - 1);
      else break;
    }
    return node;
  }

  /** `export declare namespace A {}` nests its wrappers in any order the grammar allows. */
  protected override item(site: Node, owner: string): void {
    let inner: Node | null = site,
      anon: string | null = null;
    while (inner) {
      if (inner.type === "export_statement") {
        const to = this.exported(inner);
        inner = to.inner;
        if (inner) anon = to.anon ?? anon;
      } else if (inner.type === "ambient_declaration") inner = inner.namedChildren.find((c) => c.type !== "global") ?? null;
      else if (inner.type === "expression_statement" && inner.namedChildCount === 1 && inner.namedChild(0)!.type === "internal_module") inner = inner.namedChild(0);
      else break;
    }
    if (inner ? !this.record(site, inner, owner, anon) : site.hasError) this.skipped.push(rows(site));
  }

  protected override bindings(inner: Node, owner: string, anon: string | null): Binding[] {
    const name = field(inner, "name");
    switch (inner.type) {
      case "type_alias_declaration":
        return [{ owner, name: keyText(name), tags: [], value: null }];
      case "internal_module":
      case "module":
        return [{ owner, name: unquoted(name) ?? anon, tags: [], value: inner }];
      case "public_field_definition":
        return [{ owner, name: keyText(name), tags: tags(inner), value: this.unwrap(field(inner, "value")) }];
      case "property_signature":
        return [{ owner, name: keyText(name), tags: tags(inner), value: null }];
      case "function_signature":
      case "method_signature":
      case "abstract_method_signature":
        return [{ owner, name: keyText(name), tags: tags(inner), value: inner }];
      case "enum_assignment":
        return [{ owner, name: unquoted(name), tags: [], value: null }];
      case "property_identifier":
      case "string":
        if (inner.parent?.type === "enum_body") return [{ owner, name: unquoted(inner), tags: [], value: null }];
    }
    return super.bindings(inner, owner, anon);
  }

  protected override record(site: Node, inner: Node, owner: string, anon: string | null): boolean {
    const before = this.entries.length;
    const ok = super.record(site, inner, owner, anon);
    if (ok && SIGNATURES.includes(inner.type)) for (const e of this.entries.slice(before)) this.#signatures.add(e);
    return ok;
  }

  override finish(): void {
    const id = (e: Entry): string => JSON.stringify([e.owner, e.name, e.tags]);
    const implemented = (e: Entry): boolean => e.kind === "function" && !this.#signatures.has(e);
    const impls = new Set(this.entries.filter(implemented).map(id));
    const docs = new Map<string, Doc>();
    this.entries = this.entries.filter((e) => {
      const key = id(e);
      if (this.#signatures.has(e) && impls.has(key)) {
        if (e.doc && !docs.has(key)) docs.set(key, e.doc);
        return false;
      }
      if (implemented(e) && !e.doc) {
        e.doc = docs.get(key) ?? null;
        docs.delete(key);
      }
      return true;
    });
  }
}

export const TS: Language = { name: "ts", suffixes: [".ts", ".mts", ".cts"], grammar: "tree-sitter-typescript.wasm", open: (parser) => new JsBackend(parser, () => new TsScan()) };
export const TSX: Language = { ...TS, name: "tsx", suffixes: [".tsx"], grammar: "tree-sitter-tsx.wasm" };
