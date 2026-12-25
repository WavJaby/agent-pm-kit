// SPDX-License-Identifier: MIT
// Python backend: docstrings carry the notes.
//
// Symbol model (it decides every note key, so a change to it orphans written notes): members of a module or class are its defs, classes and name assignments found anywhere in its body except inside a function; a class also gets the `self.<name>` assignments of its `__init__`.
// `@property` / `cached_property` make an attribute spanning the def (decorators excluded), whose setter and deleter add nothing; `@overload` defs add nothing; an import shadows a name as an alias, which never keys a note.
// A reassignment under `if` / `except` keeps the first binding, any other the last; a decorated def or class starts at its first decorator; an attribute's docstring is the string statement right after it.
//
// The grammar accepts some text CPython rejects (Python 2 statements and empty blocks are refused here, `return` at module level is not); a `\N{...}` escape stays as written in a doc's value.
import fs from "node:fs";
import path from "node:path";
import type { Node, Parser } from "web-tree-sitter";
import { MODULE, endLine, field, moduleSym, startLine, withTree, type Backend, type Cut, type Doc, type Language, type Sym } from "./symbol.ts";

// @dataclass and friends synthesise these; never hand-annotated, and listing them as "new, unannotated" on every run trains the reader to ignore the new-symbol list.
const SYNTHETIC = new Set(["__init__", "__post_init__", "__eq__", "__hash__", "__repr__"]);
const PROPERTY = new Set(["property", "functools.cached_property", "cached_property.cached_property"]);
const OVERLOAD = new Set(["typing.overload", "typing_extensions.overload"]);
const DECLARED = /^[A-Z][A-Za-z]+:\s+\S/; // the block a runnable tool declares (`Reads:` / `Default:`): another tail of the same docstring, read by another tool
const QUOTE = /^[rRuU]?("""|'''|"|')/;
const ROOT = "<module>"; // no identifier, so a module's own `property` never resolves to the builtin

/** One node of the symbol tree while it is built. `target` = what an import binds; an alias occupies its name and never keys a note. */
class Obj {
  readonly name: string;
  readonly kind: Sym["kind"] | "alias";
  readonly parent: Obj | null;
  readonly line: number;
  readonly end: number;
  readonly doc: Node | null;
  readonly target: string;
  property = false;
  readonly members = new Map<string, Obj>();
  readonly imports = new Map<string, string>();

  constructor(name: string, kind: Obj["kind"], parent: Obj | null, line = 0, end = 0, doc: Node | null = null, target = "") {
    [this.name, this.kind, this.parent, this.line, this.end, this.doc, this.target] = [name, kind, parent, line, end, doc, target];
  }

  get path(): string {
    return this.parent ? `${this.parent.path}.${this.name}` : this.name;
  }

  /** Member (alias -> its target), import, enclosing class name, then the parent scope; unresolved -> the bare name (a builtin). */
  resolve(name: string): string {
    const m = this.members.get(name);
    if (m) return m.kind === "alias" ? m.target : m.path;
    const imported = this.imports.get(name);
    if (imported !== undefined) return imported;
    if (!this.parent) return name;
    return name === this.parent.name && this.parent.kind !== "module" ? this.parent.path : this.parent.resolve(name);
  }
}

/** CPython compares identifiers in NFKC; a dotted name may hold whitespace around its dots. */
const ident = (n: Node): string => n.text.replace(/\s+/g, "").normalize("NFKC");
const parts = (n: Node): Node[] => n.namedChildren.filter((c) => c.type !== "comment" && c.type !== "line_continuation");

/** Last line of a def or class. The grammar puts comments after the last statement into the block; CPython ends the block at the statement. */
function codeEnd(n: Node): number {
  for (;;) {
    const tail = parts(n).at(-1);
    if (!tail || !(n.type === "block" || tail.type === "block" || tail.type.endsWith("_clause"))) return endLine(n);
    n = tail;
  }
}

function bare(n: Node | null | undefined): Node | null {
  while (n?.type === "parenthesized_expression") n = parts(n)[0];
  return n ?? null;
}

/** The literal of a statement that is one plain string (implicit concatenation included; bytes, f- and t-strings are not). */
function docString(n: Node | null | undefined): Node | null {
  if (n?.type !== "expression_statement" || parts(n).length !== 1 || n.children.some((c) => c.type === ",")) return null;
  const s = bare(parts(n)[0]);
  const literals = s?.type === "concatenated_string" ? parts(s) : s?.type === "string" ? [s] : [];
  return literals.length && literals.every((l) => QUOTE.test(l.text)) ? s : null;
}

/** Canonical path of a decorator expression: calls stripped, leftmost name resolved in `scope`. */
function dotted(expr: Node | null, scope: Obj): string | null {
  const n = bare(expr);
  if (n?.type === "call") return dotted(field(n, "function"), scope);
  if (n?.type === "identifier") return scope.resolve(ident(n));
  const owner = n?.type === "attribute" ? dotted(field(n, "object"), scope) : null;
  return owner && `${owner}.${ident(field(n, "attribute")!)}`;
}

/** An assignment target as a dotted name; null for any other target, which drops the whole assignment. */
function targetName(target: Node | null): string | null {
  const n = target?.type === "tuple_pattern" && !target.children.some((c) => c.type === ",") ? bare(parts(target)[0]) : bare(target); // `(x) = 1` reads as a pattern
  if (n?.type === "identifier") return ident(n);
  const owner = n?.type === "attribute" ? targetName(field(n, "object")) : null;
  return owner && `${owner}.${ident(field(n, "attribute")!)}`;
}

/** A statement, or a nested clause list that CPython's tree holds as one node (an `elif`, an `except`). */
type Item = Node | (() => void);

class Visitor {
  readonly module: Obj;
  #scope: Obj;

  constructor(root: Node) {
    this.#scope = this.module = new Obj(ROOT, "module", null, 0, 0, docString(parts(root)[0]));
    this.#block(parts(root));
  }

  /** `keepFirst`: directly under `if` / `except`, where the first binding of a name wins. */
  #block(items: Item[], keepFirst = false): void {
    for (const [i, item] of items.entries()) {
      const next = items[i + 1];
      if (typeof item === "function") item();
      else this.#statement(item, typeof next === "function" ? null : (next ?? null), keepFirst);
    }
  }

  #statement(n: Node, next: Node | null, keepFirst: boolean): void {
    const block = (owner: Node | null): Node[] => {
      const b = owner?.type === "block" ? owner : owner?.namedChildren.findLast((c) => c.type === "block");
      return b ? parts(b) : [];
    };
    const clauses = n.namedChildren.filter((c) => c.type.endsWith("_clause"));
    switch (n.type) {
      case "expression_statement": {
        const first = parts(n)[0];
        if (first?.type === "assignment") this.#assign(first, n, docString(next), keepFirst);
        return;
      }
      case "import_statement":
      case "import_from_statement":
      case "future_import_statement":
        return this.#bindImports(n);
      case "type_alias_statement": {
        let name = field(n, "left") ?? parts(n)[0]!;
        while (name.type !== "identifier" && parts(name)[0]) name = parts(name)[0]!; // `type A[T] = ...`
        this.#scope.members.set(ident(name), new Obj(ident(name), "type alias", this.#scope, startLine(n), endLine(n), docString(next)));
        return;
      }
      case "class_definition":
        return this.#class(n, startLine(n));
      case "function_definition":
        return this.#function(n, startLine(n), []);
      case "decorated_definition": {
        const decorators = n.namedChildren.filter((c) => c.type === "decorator").map((d) => parts(d)[0]!);
        const def = field(n, "definition")!,
          line = startLine(decorators[0]!);
        return def.type === "class_definition" ? this.#class(def, line) : this.#function(def, line, decorators);
      }
      // Below: one list per CPython node, its clause bodies flattened in source order, so "the next statement" can lie in the next clause.
      case "if_statement": {
        const chain = (body: Node | null, rest: Node[]): void => {
          const [alt, ...more] = rest;
          this.#block([...block(body), ...(alt?.type === "elif_clause" ? [() => chain(alt, more)] : block(alt ?? null))], true);
        };
        return chain(field(n, "consequence"), clauses);
      }
      case "try_statement":
        return this.#block([...block(field(n, "body")), ...clauses.flatMap((c): Item[] => (c.type.startsWith("except") ? [() => this.#block(block(c), true)] : block(c)))]);
      case "match_statement":
        for (const c of field(n, "body")?.namedChildren ?? []) if (c.type === "case_clause") this.#block(block(c));
        return;
      case "for_statement":
      case "while_statement":
      case "with_statement":
        return this.#block([...block(field(n, "body")), ...block(clauses.find((c) => c.type === "else_clause") ?? null)]);
    }
  }

  #class(n: Node, line: number): void {
    const name = ident(field(n, "name")!),
      body = parts(field(n, "body")!),
      outer = this.#scope;
    const cls = new Obj(name, "class", outer, line, codeEnd(n), docString(body[0]));
    outer.members.set(name, cls);
    this.#scope = cls;
    this.#block(body);
    this.#scope = outer;
  }

  #function(n: Node, line: number, decorators: Node[]): void {
    const scope = this.#scope,
      name = ident(field(n, "name")!),
      body = parts(field(n, "body")!),
      doc = docString(body[0]);
    const paths = decorators.map((d) => dotted(d, scope) ?? "");
    if (paths.some((p) => PROPERTY.has(p))) {
      const attr = new Obj(name, "attribute", scope, startLine(n), codeEnd(n), doc);
      attr.property = true;
      scope.members.set(name, attr);
      return;
    }
    if (paths.some((p) => OVERLOAD.has(p))) return;
    const own = `${scope.path}.${name}`;
    if (scope.members.get(name)?.property && paths.some((p) => p === `${own}.setter` || p === `${own}.deleter`)) return;
    const func = new Obj(name, "function", scope, line, codeEnd(n), doc);
    scope.members.set(name, func);
    if (scope.kind !== "class" || name !== "__init__") return;
    this.#scope = func;
    this.#block(body);
    this.#scope = scope;
  }

  /** A relative module stays as spelled: it names nothing in PROPERTY / OVERLOAD, the only readers of a target. `import *` binds no name a file shows. */
  #bindImports(n: Node): void {
    const from = n.type === "future_import_statement" ? "__future__" : n.type === "import_from_statement" ? ident(field(n, "module_name")!) : null;
    for (const c of n.childrenForFieldName("name")) {
      const alias = field(c, "alias"),
        spelled = ident(field(c, "name") ?? c);
      const name = alias ? ident(alias) : from === null ? spelled.split(".", 1)[0]! : spelled;
      const target = from !== null ? `${from}.${spelled}` : alias ? spelled : name;
      this.#scope.imports.set(name, target);
      this.#scope.members.set(name, new Obj(name, "alias", this.#scope, 0, 0, null, target));
    }
  }

  #assign(first: Node, statement: Node, own: Node | null, keepFirst: boolean): void {
    let names: string[] = [];
    for (let a: Node | null = first; a?.type === "assignment"; a = field(a, "right")) {
      const name = targetName(field(a, "left"));
      if (name === null) return;
      names.push(name);
    }
    let parent = this.#scope;
    if (parent.kind === "function") {
      // only ever an `__init__`
      names = names.filter((x) => x.startsWith("self.")).map((x) => x.slice("self.".length));
      parent = parent.parent!;
    }
    // One docstring and one label for every name of the assignment: a docstring forwarded from an earlier binding of one name carries to the names after it.
    let doc = own,
      property = false;
    for (const name of names) {
      if (name.includes(".")) continue;
      const existing = parent.members.get(name);
      if (existing && keepFirst) continue;
      if (existing && existing.kind !== "alias") {
        property ||= existing.property;
        doc ??= existing.doc;
      }
      const attr = new Obj(name, "attribute", parent, startLine(statement), endLine(statement), doc);
      attr.property = property;
      parent.members.set(name, attr);
    }
  }
}

const ESCAPE = /\\(\n|[\\'"abfnrtv]|[0-7]{1,3}|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})/g;
const SIMPLE: Record<string, string> = { "\n": "", a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
const unescaped = (s: string): string => s.replace(ESCAPE, (_, e: string) => (/^[0-7]/.test(e) ? String.fromCodePoint(parseInt(e, 8)) : /^[xuU]./.test(e) ? String.fromCodePoint(parseInt(e.slice(1), 16)) : (SIMPLE[e] ?? e)));

export function stringValue(literal: Node): string {
  return (literal.type === "string" ? [literal] : parts(literal))
    .map((l) => {
      const text = l.text,
        [open, quote] = QUOTE.exec(text)! as unknown as [string, string];
      const body = text.slice(open.length, -quote.length);
      return /^[rR]/.test(open) ? body : unescaped(body);
    })
    .join("");
}

function expandTabs(s: string): string {
  let column = 0,
    out = "";
  for (const c of s) {
    const add = c === "\t" ? " ".repeat(8 - (column % 8)) : c;
    column = c === "\n" || c === "\r" ? 0 : column + (c === "\t" ? add.length : 1);
    out += add;
  }
  return out;
}

/** `inspect.cleandoc`: tabs expanded, the common margin of all lines but the first removed, blank lines at both ends dropped. */
function cleandoc(doc: string): string {
  const [first, ...rest] = expandTabs(doc).split("\n");
  const margin = Math.min(...rest.filter((l) => l.trimStart()).map((l) => l.length - l.trimStart().length));
  const lines = [first!.trimStart(), ...rest.map((l) => (Number.isFinite(margin) ? l.slice(margin) : l))];
  while (lines.length && !lines.at(-1)) lines.pop();
  while (lines.length && !lines[0]) lines.shift();
  return lines.join("\n");
}

/** `textwrap.dedent` on lines: the common leading whitespace removed, a whitespace-only line emptied. */
function dedent(lines: string[]): string[] {
  const clean = lines.map((l) => (/^[ \t]+$/.test(l) ? "" : l));
  const indents = clean.filter((l) => l).map((l) => /^[ \t]*/.exec(l)![0]);
  let margin = indents[0] ?? "";
  for (const i of indents) while (!i.startsWith(margin)) margin = margin.slice(0, -1);
  return clean.map((l) => l.slice(margin.length));
}

/** The docstring as the core reads it. `lines` comes from the literal's own span, not from the cleaned value: cleaning drops a leading blank line, and a marker index into it then names the wrong source line. */
function docOf(literal: Node): Doc {
  const raw = literal.text.split("\n");
  raw[raw.length - 1] = raw.at(-1)!.replace(/("""|'''|"|')$/, "");
  const head = raw[0]!.replace(QUOTE, "");
  const lines = raw.length === 1 ? [head.trim()] : [head.trim(), ...dedent(raw.slice(1))];
  return { value: cleandoc(stringValue(literal).trimEnd()), line: startLine(literal), end: endLine(literal), lines };
}

/** First line of a def or class body: the line after the first one that ends in `:`. */
function bodyLine(lines: string[], obj: Obj): number | null {
  if (obj.kind !== "function" && obj.kind !== "class") return null;
  for (let i = obj.line - 1; i < obj.end - 1; i++) if (lines[i]?.trimEnd().endsWith(":")) return i + 2;
  return null;
}

/** Refuses what CPython refuses and the grammar reads: damaged text, a block left empty (a strip that took a body's only statement), Python 2 statements. */
function checked(root: Node): Node {
  let bad: Node | undefined;
  if (root.hasError) bad = root.descendantsOfType("ERROR")[0] ?? root;
  else bad = root.descendantsOfType(["block", "print_statement", "exec_statement"]).find((n) => n.type !== "block" || !parts(n).length);
  if (bad) throw new SyntaxError(`Python syntax error at line ${startLine(bad)}`);
  return root;
}

/** Line endings as CPython's tokenizer reads them. */
const unix = (text: string): string => text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
const sourceLines = (text: string): string[] => unix(text).replace(/\n$/, "").split("\n");

class PythonBackend implements Backend {
  readonly #parser: Parser;
  constructor(parser: Parser) {
    this.#parser = parser;
  }

  parse(text: string): Map<string, Sym> {
    const lines = sourceLines(text);
    return withTree(this.#parser, unix(text), (root) => {
      const { module } = new Visitor(checked(root));
      const out = new Map<string, Sym>();
      const add = (scope: Obj, prefix: string): void => {
        for (const [name, m] of scope.members) {
          if (m.kind === "alias" || SYNTHETIC.has(name)) continue; // with everything under it
          const key = prefix + name;
          out.set(key, { name: key, kind: m.kind, line: m.line, end: m.end, bodyLine: bodyLine(lines, m), doc: m.doc && docOf(m.doc), members: [] });
          add(m, `${key}.`);
        }
      };
      add(module, "");
      // The module is a symbol like any other and its docstring a file-level note; nothing is its own member, so it is added here or a marker at module scope has no owner.
      const names = [...module.members].filter(([, m]) => m.kind !== "alias").map(([name]) => name);
      return out.set(MODULE, moduleSym(module.doc && docOf(module.doc), names));
    });
  }

  partial(): [number, number][] {
    return [];
  }

  /** Line-based on purpose: re-emitting the human half from the cleaned value would reformat a docstring nobody asked to have rewritten. */
  strip(text: string, cuts: readonly Cut[]): string {
    const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
    for (const { first, last, marker } of [...cuts].sort((a, b) => b.first - a.first)) {
      const kept = lines.slice(first - 1, marker - 1);
      while (kept.length && !kept.at(-1)!.trim()) kept.pop();
      // The declaration block belongs to the tool, not to the note, and sits after it: deleting it would silently undo a tool's `Default:`.
      const tail = lines.slice(marker - 1, last - 1).filter((l) => DECLARED.test(l.trim()));
      if (!tail.length && (!kept.length || /^[rRuU]?("""|''')$/.test(kept[0]!.trim()))) {
        // nothing but the note
        lines.splice(first - 1, last - first + 1);
        continue;
      }
      const indent = /^\s*/.exec(lines[first - 1]!)![0];
      if (tail.length) {
        if (!kept.length) kept.push(indent + '"""');
        kept.push("", ...tail); // source lines: they bring their own indentation
      }
      const quote = kept[0]!.includes('"""') ? '"""' : "'''";
      if (kept.length === 1)
        kept[0] = kept[0]!.trimEnd() + quote; // a one-line docstring closes on its line
      else if (!kept.at(-1)!.trimEnd().endsWith(quote)) {
        const closing = lines[last - 1]!;
        kept.push(['"""', "'''"].includes(closing.trim()) ? closing : indent + quote);
      }
      lines.splice(first - 1, last - first + 1, ...kept);
    }
    const nl = text.includes("\r\n") ? "\r\n" : "\n"; // the file's own line ending
    return lines.join(nl) + (text.endsWith("\n") ? nl : "");
  }

  /**
   * The tree with every bare string statement and comment removed, node types included: tokens alone would not show a changed indentation.
   * Every bare string, not only the first: an attribute docstring is a free-standing statement in any position.
   */
  shape(text: string): string {
    const show = (n: Node): string => {
      if (n.type === "string" || !n.childCount) return JSON.stringify(n.text); // a literal's own text lies between its child nodes
      return `(${n.type} ${n.children
        .filter((c) => c.type !== "comment" && !docString(c))
        .map(show)
        .join(" ")})`;
    };
    return withTree(this.#parser, unix(text), (root) => show(checked(root)));
  }
}

export const PYTHON: Language = {
  name: "python",
  suffixes: [".py"],
  grammar: "tree-sitter-python.wasm",
  open: (parser) => new PythonBackend(parser),
  skip: (base) => base === "__init__.py",
  declared: DECLARED,
  /** The repo's single top-level package (`src/pkg`), when there is exactly one. */
  defaultPackage: (repo) => {
    const isDir = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
    const src = isDir(path.join(repo, "src")) ? "src/" : "";
    const packages = fs.readdirSync(path.join(repo, src)).filter((d) => fs.existsSync(path.join(repo, src, d, "__init__.py"))); // existsSync: false, not a throw, for a directory this user cannot read
    return packages.length === 1 ? src + packages[0]! : null;
  },
};
