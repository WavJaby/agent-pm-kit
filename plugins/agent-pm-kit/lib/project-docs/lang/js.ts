// SPDX-License-Identifier: MIT
// JavaScript backend (`.js`, `.mjs`, `.cjs`): JSDoc blocks carry the notes.
//
// Keys: `name`, `Class.member`, `Class.#private`, `Class.[computed]`; `default` for an anonymous `export default`, `exports` for `module.exports = function`.
// CommonJS `exports.x =` / `module.exports.x =` key `x`; `module.exports = {...}` keys its members bare; `X.prototype.m =` keys `X.m`; object-literal members key `obj.member`.
// A repeated key is never a refusal: a getter/setter pair, a static and an instance member, a redeclared `var` or function take `[get]` / `[set]` / `[static]` when the tags tell them apart, else `[2]`, `[3]` in source order.
// Not keyed: statements inside bodies, destructured bindings, values wrapped in calls (`Object.freeze({...})`), IIFEs, `exports[expr]`.
//
// A declaration the grammar could not read is keyed only when its body's braces close on their own (leaf-token depth) and no error sits in its header; every other line of an error range is reported by `partial`.
import type { Node, Parser } from "web-tree-sitter";
import { blockDoc, stripBlockDocs } from "./block.ts";
import { MODULE, endLine, field, moduleSym, nodes, qualify, startLine, tokens, withTree, type Backend, type Cut, type Doc, type Language, type Sym } from "./symbol.ts";

type Rows = [number, number];
/** A name `inner` declares. */
export type Binding = { owner: string; name: string | null; tags: string[]; value: Node | null; bare?: true };
export type Entry = { owner: string; name: string; tags: string[]; kind: "attribute" | "function" | "class"; line: number; end: number; bodyLine: number | null; doc: Doc | null };

export const DECLS = ["function_declaration", "generator_function_declaration", "class_declaration"];
export const FUNCTIONS = ["function_declaration", "generator_function_declaration", "function_expression", "function", "generator_function", "arrow_function", "method_definition"];
export const CLASSES = ["class_declaration", "class"];
export const EXPORTED_VALUES = [...CLASSES, "function_expression", "function", "generator_function", "arrow_function", "object"];
export const BRACES = ["statement_block", "class_body", "object"];

export const rows = (n: Node): Rows => [startLine(n), endLine(n)];
const isDoc = (n: Node | null | undefined): n is Node => n?.type === "comment" && n.text.startsWith("/**") && !n.text.startsWith("/**/");
const damaged = (n: Node): boolean => n.hasError || n.isError || n.isMissing;

/** A node's text as a key part: no whitespace, no backtick. */
export const keyText = (n: Node | null): string | null => n?.text.replace(/[\s`]+/g, "") ?? null;
export const tags = (n: Node): string[] => ["static", "get", "set"].filter((t) => n.children.some((c) => !c.isNamed && c.type === t));

/**
 * True when the body's first token opens a brace that its last token closes, by counting leaf tokens: independent of how the grammar recovered.
 * Zero-width missing leaves are not text, so they never count.
 */
function bracesClose(body: Node): boolean {
  const leaves = [...nodes(body)].filter((n) => !n.childCount && !n.isMissing);
  if (leaves[0]?.type !== "{") return false;
  let depth = 0;
  for (const [i, leaf] of leaves.entries()) {
    if (leaf.type === "{" || leaf.type === "${") depth++;
    else if (leaf.type === "}" && --depth === 0) return i === leaves.length - 1;
  }
  return false;
}

/** Owner and name a CommonJS assignment target binds: exports.x, module.exports.x, X.prototype.m, module.exports. */
function target(left: Node | null): { owner: string; name: string } | null {
  if (left?.type !== "member_expression") return null;
  const name = keyText(field(left, "property")),
    object = field(left, "object");
  if (name === null || !object) return null;
  if (object.type === "identifier" && object.text === "exports") return { owner: "", name };
  if (object.type === "member_expression") {
    const via = keyText(field(object, "property")),
      base = field(object, "object")!;
    if (via === "exports" && base.text === "module") return { owner: "", name };
    if (via === "prototype" && base.type === "identifier") return { owner: base.text, name };
  }
  return object.text === "module" && name === "exports" ? { owner: "", name } : null;
}

export class Scan {
  entries: Entry[] = [];
  readonly good: Rows[] = []; // keyed items: they cover error ranges they sit in
  readonly errors: Rows[] = []; // ERROR nodes
  readonly skipped: Rows[] = []; // damaged items that were not keyed: reported even inside a keyed container
  protected readonly decls = new Set(DECLS);
  protected readonly functions = new Set(FUNCTIONS);
  protected readonly classes = new Set(CLASSES);
  protected readonly exportedValues = new Set(EXPORTED_VALUES);
  protected readonly braces = new Set(BRACES);

  protected unwrap(node: Node | null): Node | null {
    while (node?.type === "parenthesized_expression" && node.namedChildCount) node = node.namedChild(0);
    return node;
  }

  /** The node whose braces or extent bound a value: a function or class body, an object literal, or the expression itself. */
  #body(value: Node): Node | null {
    return this.functions.has(value.type) || this.classes.has(value.type) ? field(value, "body") : value;
  }

  container(node: Node, owner: string): void {
    for (const child of node.children) {
      if (child.isError) {
        this.errors.push(rows(child));
        this.container(child, owner);
      } else this.item(child, owner);
    }
  }

  /** What an export wrapper exports, null when it names nothing to key (`export { a }`, `export * from`). */
  protected exported(node: Node): { inner: Node | null; anon: string | null } {
    return { inner: field(node, "declaration") ?? field(node, "value"), anon: node.children.some((c) => c.type === "default") ? "default" : null };
  }

  protected item(site: Node, owner: string): void {
    const { inner, anon } = site.type === "export_statement" ? this.exported(site) : { inner: site, anon: null };
    if (inner ? !this.record(site, inner, owner, anon) : site.hasError) this.skipped.push(rows(site));
  }

  /** The names `inner` declares; empty when it declares none. */
  protected bindings(inner: Node, owner: string, anon: string | null): Binding[] {
    const bind = (name: string, value: string): Binding[] => [{ owner, name: keyText(field(inner, name)), tags: tags(inner), value: this.unwrap(field(inner, value)) }];
    const t = inner.type;
    if (t === "lexical_declaration" || t === "variable_declaration") {
      return inner.children.filter((d) => d.type === "variable_declarator" && field(d, "name")?.type === "identifier").map((d) => ({ owner, name: keyText(field(d, "name")), tags: [], value: this.unwrap(field(d, "value")) }));
    }
    if (this.decls.has(t) || this.exportedValues.has(t)) {
      // `export default <value>` binds the anonymous name `default`
      const name = keyText(field(inner, "name")) || anon;
      return name ? [{ owner, name, tags: [], value: inner }] : [];
    }
    if (t === "method_definition") return [{ owner, name: keyText(field(inner, "name")), tags: tags(inner), value: inner }];
    if (t === "field_definition") return bind("property", "value");
    if (t === "pair") return bind("key", "value");
    const expr = t === "expression_statement" ? inner.namedChild(0) : null;
    if (expr?.type !== "assignment_expression") return [];
    const left = field(expr, "left"),
      to = target(left),
      value = this.unwrap(field(expr, "right"));
    if (!to || !value) return [];
    return value.type === "object" && left!.text === "module.exports"
      ? [{ owner: "", name: null, tags: [], value, bare: true }] // its members bind bare
      : [{ ...to, tags: [], value }];
  }

  /** A declaration read with errors counts only when each body closes on its own and the header is error-free. */
  #verified(site: Node, bodies: Node[]): boolean {
    if (!bodies.length || !bodies.every((b) => (this.braces.has(b.type) ? bracesClose(b) : !(b.hasError || b.isMissing)))) return false;
    const skip = new Set(bodies.map((b) => b.id));
    return ![...nodes(site, (n) => skip.has(n.id))].some((n) => n.isError || n.isMissing);
  }

  /** Records what `site` declares; true when it is clean or verified, false when it is damaged and cannot be keyed. */
  protected record(site: Node, inner: Node, owner: string, anon: string | null): boolean {
    const found = this.bindings(inner, owner, anon).filter((b) => b.name !== null || b.bare);
    if (!found.length) return !damaged(site);
    const bodies = found.flatMap((b) => (b.value && this.#body(b.value)) ?? []);
    if (site.hasError && !this.#verified(site, bodies)) return false;
    this.good.push(rows(site));
    const end = site.hasError ? Math.max(0, ...bodies.map(endLine)) : endLine(site);
    const prev = site.previousNamedSibling;
    for (const [n, { owner: o, name, tags, value }] of found.entries()) {
      if (name === null) {
        this.container(value!, "");
        continue;
      }
      const kind = value && this.functions.has(value.type) ? "function" : value && this.classes.has(value.type) ? "class" : "attribute";
      const body = value && this.#body(value);
      const bodyLine = kind === "function" && body ? startLine(body) + (body.type === "statement_block" ? 1 : 0) : null;
      this.entries.push({ owner: o, name, tags, kind, line: startLine(site), end, bodyLine, doc: n === 0 && isDoc(prev) ? blockDoc(prev) : null });
      if (body && (kind === "class" || value.type === "object")) this.container(body, qualify(o, name));
    }
    return true;
  }

  /** Runs once after the whole file was read. */
  finish(): void {}
}

function resolve(entries: Entry[]): Map<string, Sym> {
  const members = new Map<string, string[]>(),
    counts = new Map<string, number>();
  for (const e of entries) {
    members.set(e.owner, [...(members.get(e.owner) ?? []), e.name]);
    counts.set(qualify(e.owner, e.name), (counts.get(qualify(e.owner, e.name)) ?? 0) + 1);
  }
  const out = new Map<string, Sym>();
  for (const { owner, name, tags, kind, line, end, bodyLine, doc } of entries) {
    const base = qualify(owner, name);
    const key = tags.length && counts.get(base)! > 1 ? `${base}[${tags.join(",")}]` : base;
    let final = key;
    for (let n = 2; out.has(final); n++) final = `${key}[${n}]`;
    out.set(final, { name: final, kind, line, end, bodyLine, doc, members: kind === "class" ? (members.get(base) ?? []) : [] });
  }
  return out;
}

/** A `/**` block that opens the file and is followed by `import` or a directive: nothing else can own it. */
function moduleDoc(root: Node): Doc | null {
  const [first, second] = root.namedChildren.filter((c) => c.type !== "hash_bang_line");
  if (!isDoc(first) || !second) return null;
  const directive = second.type === "expression_statement" && second.namedChild(0)?.type === "string";
  return second.type === "import_statement" || directive ? blockDoc(first) : null;
}

const span = ([a, b]: Rows): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i);

export class JsBackend implements Backend {
  readonly #parser: Parser;
  readonly #scan: () => Scan;
  constructor(parser: Parser, scan: () => Scan = () => new Scan()) {
    this.#parser = parser;
    this.#scan = scan;
  }

  #read<T>(text: string, use: (scan: Scan, root: Node) => T): T {
    return withTree(this.#parser, text, (root) => {
      const scan = this.#scan();
      scan.container(root, "");
      scan.finish();
      return use(scan, root);
    });
  }

  parse(text: string): Map<string, Sym> {
    return this.#read(
      text,
      (scan, root) =>
        new Map([
          [
            MODULE,
            moduleSym(
              moduleDoc(root),
              scan.entries.filter((e) => e.owner === "").map((e) => e.name),
            ),
          ],
          ...resolve(scan.entries),
        ]),
    );
  }

  partial(text: string): Rows[] {
    return this.#read(text, (scan) => {
      const covered = new Set(scan.good.flatMap(span));
      const gaps = new Set([...scan.errors.flatMap(span).filter((r) => !covered.has(r)), ...scan.skipped.flatMap(span)]);
      const out: Rows[] = [];
      for (const r of [...gaps].sort((a, b) => a - b)) {
        const last = out.at(-1);
        if (last?.[1] === r - 1) last[1] = r;
        else out.push([r, r]);
      }
      return out;
    });
  }

  strip(text: string, cuts: readonly Cut[]): string {
    return withTree(this.#parser, text, (root) => stripBlockDocs(text, cuts, root.descendantsOfType("comment").filter(isDoc)));
  }

  shape(text: string): string {
    return withTree(this.#parser, text, (root) => JSON.stringify(tokens(root, isDoc)));
  }
}

export const JS: Language = { name: "js", suffixes: [".js", ".mjs", ".cjs"], grammar: "tree-sitter-javascript.wasm", open: (parser) => new JsBackend(parser) };
