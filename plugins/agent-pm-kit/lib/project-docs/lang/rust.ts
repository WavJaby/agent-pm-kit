// SPDX-License-Identifier: MIT
// Rust backend: `///` and `//!` doc-comment runs carry the notes.
//
// A note is keyed by the file's path, never a `crate::module` path: `#[path]` gives one file several module paths.
// Keys inside the file (`$` marks a struct field, which no Rust identifier contains, so a field and a method of one name never meet):
//   `//!` at the file head                                          the file itself      module
//   inline `mod m { }`                                              `m`                  class (its `//!` inside the body, else its `///`)
//   struct, enum, union, trait, type alias, extern-block type       `Name`               class
//   field / variant / const, static                                 `Type.$field` / `Enum.Variant` / `NAME`   attribute
//   free `fn`, extern-block `fn`                                    `name`               function
//   inherent impl member / trait impl member / trait member         `Type.name` / `Type<Trait>.name` / `Trait.name`   function or attribute
//   `macro_rules! m`                                                `m!`                 function
//
// Self type and trait keep their last path segment and lose generic arguments (`impl<T> fmt::Display for Foo<T>` -> `Foo<Display>`).
// Members that then share a key get the arguments back (`Foo<u32>.new`, `Foo<u64>.new`); if they still share it, each one under a `cfg` gets `[cfg(...)]` (several -> `cfg(all(a,b))`, the impl's own `cfg` counts);
// if they still share it `parse` refuses with the lines: never an ordinal, which drifts on insertion.
// `r#` is stripped from every name. Not keyed: `const _`, macro invocations, `use`, items inside a function body, tuple-struct fields, fields of a struct-like variant, a bodiless `mod m;`, anything inside an ERROR range.
//
// Doc block = the contiguous run of `///` lines, each alone on its line, directly above an item, stepping over its `#[attr]` siblings. The item's span starts at the first attribute below the docs. `/** */` blocks are not read.
// Partial parse: an ERROR range is skipped and every clean item is keyed; `shape` compares the whole token stream, ERROR leaves included.
// tree-sitter-rust 0.24.0, the newest on npm, cannot read `unsafe extern "C" { }` (0.24.1 can): the block is a gap and its items have no key.
import type { Node, Parser } from "web-tree-sitter";
import { MODULE, endLine, field, moduleSym, qualify, startLine, tokens, withTree, type Backend, type Cut, type Doc, type Language, type Sym } from "./symbol.ts";

const COMMENTS = new Set(["line_comment", "block_comment"]);
const FN = new Set(["function_item", "function_signature_item"]);
const ASSOC = new Set(["const_item", "type_item", "associated_type"]); // a trait's or impl's non-fn members

/** What sits directly above an item: its `///` run, the first line of its attributes below the docs, every `cfg` predicate. */
type Lead = { doc: Doc | null; line: number; cfgs: string[] };
type Item = {
  name: string; // relative to the parent's key, or to the scope's prefix
  kind: "class" | "function" | "attribute";
  node: Node;
  lead: Lead;
  parent: Item | null;
  alt: string | null; // an impl member's name with the impl's generic arguments, tried when two members collide
  cfgs: string[];
  key: string;
};

const nameOf = (n: Node | null): string => n?.text.replace(/^r#/, "") ?? "";
const compact = (s: string): string => s.replace(/\s+/g, "");
/** A type or trait with its arguments: no whitespace, path prefixes and `r#` dropped, so a dot in a key always means nesting. */
const full = (n: Node): string => compact(n.text).replace(/(?:[\p{L}\p{N}_$]+::)+|(?<![\p{L}\p{N}_])r#/gu, "");

/** A type or trait without its generic arguments, last path segment only. */
function head(n: Node): string {
  if (n.type === "generic_type") return head(field(n, "type")!);
  if (n.type === "scoped_type_identifier") return nameOf(field(n, "name"));
  return n.type === "type_identifier" || n.type === "identifier" ? nameOf(n) : full(n);
}

const docLine = (n: Node): string => n.text.replace(/[\r\n]+$/, "").slice(3).replace(/^ /, "").trimEnd();

function docOf(run: Node[]): Doc | null {
  if (!run.length) return null;
  const lines = run.map(docLine);
  return { value: lines.join("\n").trim(), line: startLine(run[0]!), end: startLine(run.at(-1)!), lines };
}

/** The predicate of `#[cfg(unix)]`, else null. */
function cfgOf(attr: Node): string | null {
  const a = attr.children.find((c) => c.type === "attribute");
  const ident = a?.child(0);
  const args = ident?.type === "identifier" && ident.text === "cfg" ? field(a, "arguments") : null;
  return args && compact(args.text).slice(1, -1);
}

const cfgKey = (cfgs: string[]): string => (cfgs.length ? `[cfg(${cfgs.length === 1 ? cfgs[0] : `all(${cfgs.join(",")})`})]` : "");

/** The first run of `//!` lines at the head of a file or an inline mod body; inner attributes and plain comments may precede it. */
function innerDoc(container: Node): Doc | null {
  const run: Node[] = [];
  for (const c of container.namedChildren) {
    const inner = c.type === "line_comment" && field(c, "inner") !== null;
    if (inner && (!run.length || c.startPosition.row === run.at(-1)!.startPosition.row + 1)) run.push(c);
    else if (run.length || !(["inner_attribute_item", "shebang"].includes(c.type) || COMMENTS.has(c.type))) break;
  }
  return docOf(run);
}

function groups(items: Item[]): Map<string, Item[]> {
  const out = new Map<string, Item[]>();
  for (const i of items) out.set(i.key, [...(out.get(i.key) ?? []), i]);
  return out;
}

/** Final keys. Parents first, since a member's key builds on its parent's; each level: arguments, then `cfg`, then refuse. */
function resolve(items: Item[], prefix: string): void {
  for (const level of [items.filter((i) => !i.parent), items.filter((i) => i.parent)]) {
    for (const i of level) i.key = qualify(i.parent ? i.parent.key : prefix, i.name);
    for (const g of groups(level).values()) {
      if (g.length > 1 && new Set(g.map((i) => i.alt)).size > 1) for (const i of g) if (i.alt) i.key = qualify(prefix, i.alt);
    }
    for (const g of groups(level).values()) if (g.length > 1) for (const i of g) i.key += cfgKey(i.cfgs);
    for (const [key, g] of groups(level)) {
      if (g.length > 1) throw new SyntaxError(`Rust: key '${key}' is shared by the items at lines ${g.map((i) => startLine(i.node)).join(" and ")}; no cfg tells them apart`);
    }
  }
}

/** One file's symbols; `text` backs the "alone on its line" test. */
class Reader {
  readonly #text: string;
  readonly out = new Map<string, Sym>();
  constructor(text: string) {
    this.#text = text;
  }

  /** An outer doc comment that owns its line: one trailing code (`fn a() {} /// x`) documents nothing. */
  #outerDoc(n: Node): boolean {
    if (n.type !== "line_comment" || !field(n, "outer")) return false;
    return !this.#text.slice(this.#text.lastIndexOf("\n", n.startIndex) + 1, n.startIndex).trim();
  }

  #lead(node: Node): Lead {
    const run: Node[] = [], cfgs: string[] = [];
    let line = startLine(node), closed = false;
    for (let p = node.previousSibling; p; p = p.previousSibling) {
      if (p.type === "attribute_item") {
        const c = cfgOf(p);
        if (c !== null) cfgs.unshift(c);
        if (run.length) closed = true;
        else line = startLine(p);
      } else if (this.#outerDoc(p)) {
        if (!closed && (!run.length || startLine(p) + 1 === startLine(run[0]!))) run.unshift(p);
        else closed = true;
      } else break;
    }
    return { doc: docOf(run), line, cfgs };
  }

  /** The keyed items of one scope (a file or a mod body), flattened: the scope's own names, and their members with `parent` set. */
  #gather(container: Node, inherited: string[], items: Item[]): void {
    const add = (name: string, kind: Item["kind"], node: Node, parent: Item | null = null, base = inherited, alt: string | null = null): Item => {
      const lead = this.#lead(node);
      const item: Item = { name, kind, node, lead, parent, alt, cfgs: [...base, ...lead.cfgs], key: "" };
      items.push(item);
      return item;
    };
    for (const n of container.namedChildren) {
      const t = n.type, name = nameOf(field(n, "name")), body = field(n, "body");
      const members = (body?.namedChildren ?? []).map((m) => ({ m, name: nameOf(field(m, "name")) })).filter((x) => x.name);
      if (t === "impl_item") {
        const type = field(n, "type"), trait = field(n, "trait");
        if (!body || !type) continue;
        const simple = head(type) + (trait ? `<${head(trait)}>` : ""), exact = full(type) + (trait ? `<${full(trait)}>` : "");
        const base = [...inherited, ...this.#lead(n).cfgs]; // the impl's own `cfg` is every member's: `#[cfg(a)] impl X { fn f }` / `#[cfg(b)] impl X { fn f }` must tell apart
        for (const { m, name: mn } of members) if (FN.has(m.type) || ASSOC.has(m.type)) add(`${simple}.${mn}`, FN.has(m.type) ? "function" : "attribute", m, null, base, `${exact}.${mn}`);
      } else if (t === "foreign_mod_item") {
        if (body) this.#gather(body, [...inherited, ...this.#lead(n).cfgs], items);
      } else if (!name) continue;
      else if (FN.has(t)) add(name, "function", n);
      else if (t === "const_item" || t === "static_item") {
        if (name !== "_") add(name, "attribute", n);
      } else if (t === "type_item" || t === "associated_type") add(name, "class", n);
      else if (t === "macro_definition") add(`${name}!`, "function", n);
      else if (t === "struct_item" || t === "union_item") {
        const me = add(name, "class", n);
        for (const { m, name: mn } of members) if (m.type === "field_declaration") add(`$${mn}`, "attribute", m, me);
      } else if (t === "enum_item") {
        const me = add(name, "class", n);
        for (const { m, name: mn } of members) if (m.type === "enum_variant") add(mn, "attribute", m, me);
      } else if (t === "trait_item") {
        const me = add(name, "class", n);
        for (const { m, name: mn } of members) if (FN.has(m.type) || ASSOC.has(m.type)) add(mn, FN.has(m.type) ? "function" : "attribute", m, me);
      } else if (t === "mod_item" && body) add(name, "class", n);
    }
  }

  /** Keys one scope and the inline mods in it; returns the scope's own names (no impl member, no nested one). */
  emit(container: Node, prefix: string): string[] {
    const items: Item[] = [];
    this.#gather(container, [], items);
    resolve(items, prefix);
    for (const { key, kind, node, lead } of items) {
      const body = kind !== "attribute" && node.type !== "type_item" ? field(node, "body") : null;
      const mod = node.type === "mod_item" ? body : null;
      this.out.set(key, { name: key, kind, line: lead.line, end: endLine(node), bodyLine: body && startLine(body) + 1, doc: (mod && innerDoc(mod)) ?? lead.doc, members: [] });
      if (mod) this.emit(mod, key);
    }
    return items.filter((i) => !i.parent && i.alt === null).map((i) => i.name);
  }
}

/** Outermost ERROR and MISSING nodes as 1-based inclusive line ranges. */
function errors(root: Node): [number, number][] {
  const out: [number, number][] = [];
  const visit = (n: Node): void => {
    if (n.isError || n.isMissing) out.push([startLine(n), Math.max(startLine(n), n.endPosition.row + (n.endPosition.column ? 1 : 0))]); // ends at column 0 = the previous line's newline
    else if (n.hasError) n.children.forEach(visit);
  };
  visit(root);
  return out;
}

class RustBackend implements Backend {
  readonly #parser: Parser;
  constructor(parser: Parser) {
    this.#parser = parser;
  }

  parse(text: string): Map<string, Sym> {
    return withTree(this.#parser, text, (root) => {
      const reader = new Reader(text);
      const members = reader.emit(root, MODULE);
      return new Map([[MODULE, moduleSym(innerDoc(root), members)], ...reader.out]);
    });
  }

  partial(text: string): [number, number][] {
    return withTree(this.#parser, text, errors);
  }

  /** Whole lines: every doc line of a cut is alone on its row, so the note half goes with the empty doc lines just above it. A `\r` stays on its line. */
  strip(text: string, cuts: readonly Cut[]): string {
    const lines = text.split("\n"), drop = new Set<number>();
    for (const { first, last, marker } of cuts) {
      for (let i = first; i <= last; i++) if (!/^\s*\/\/[/!]/.test(lines[i - 1] ?? "")) throw new Error(`line ${i}: no doc comment here; the file changed under the extract`);
      let keep = marker - 1;
      while (keep >= first && !lines[keep - 1]!.trimStart().slice(3).trim()) keep--;
      for (let i = keep + 1; i <= last; i++) drop.add(i);
    }
    return lines.filter((_, i) => !drop.has(i + 1)).join("\n");
  }

  shape(text: string): string {
    return withTree(this.#parser, text, (root) => tokens(root, (n) => COMMENTS.has(n.type)).join(" "));
  }
}

export const RUST: Language = { name: "rust", suffixes: [".rs"], grammar: "tree-sitter-rust.wasm", open: (parser) => new RustBackend(parser) };
