// SPDX-License-Identifier: MIT
// C backend: definitions, prototypes and type names at file scope, including preprocessor and linkage blocks.
import type { Node, Parser } from "web-tree-sitter";
import { blockDoc, stripBlockDocs } from "./block.ts";
import { MODULE, endLine, field, moduleSym, nodes, startLine, tokens, withTree, type Backend, type Cut, type Doc, type Language, type Sym } from "./symbol.ts";

const BRANCH = new Set(["preproc_if", "preproc_ifdef", "preproc_elif", "preproc_elifdef", "preproc_else"]);
const TAGS = new Set(["struct_specifier", "enum_specifier"]);
const NAMES = new Set(["identifier", "type_identifier", "primitive_type"]);
const COMMENT_OR_LITERAL = /\/\*.*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/gs;
const BRACE_OR_DIRECTIVE = /(?<![^\n])[ \t\r\f\v]*(?:#|%:)[ \t]*(\w*)[^\n]*|[{}]|<%|%>/g;

type Guards = readonly string[];
type Site = { site: Node; guards: Guards; decl: Node | null };

const isDoc = (n: Node | null | undefined): n is Node => n?.type === "comment" && n.text.startsWith("/**") && !/^\/\*\*[</]/.test(n.text);

/** Percent-encodes UTF-8 bytes, `!&|` and unreserved characters excepted: a condition as one readable, citable token. */
const quote = (s: string): string =>
  encodeURIComponent(s)
    .replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%26/g, "&")
    .replace(/%7C/g, "|");

/** Descends only through file-scope containers. A damaged declaration comes whole, never its recovery children. */
function* scope(node: Node, guards: Guards = []): Generator<{ site: Node; guards: Guards }> {
  if (BRANCH.has(node.type)) {
    const condition = field(node, "condition") ?? field(node, "name");
    if (condition?.hasError) return yield { site: node, guards };
    const directive = node.child(0)!.text.replace(/^#/, "").trim(); // `#  if`: a key holds no whitespace
    guards = [...guards, condition ? `${directive}=${quote(condition.text)}` : directive];
  } else if (node.type === "linkage_specification") {
    const body = field(node, "body");
    if (body?.type !== "declaration_list") return yield { site: node, guards };
    for (const child of node.children) if (child.id === body.id || child.hasError) yield* scope(child, guards);
    return;
  } else if (node.type !== "translation_unit" && node.type !== "declaration_list") return yield { site: node, guards };
  for (const child of node.children) if (child.isNamed || child.isMissing) yield* scope(child, guards);
}

/** The declared name and its nearest operator, which tells f returning a pointer from a pointer to f. */
function binding(declarator: Node): { name: string; operator: string | null } | null {
  let node = declarator,
    operator: string | null = null;
  while (!NAMES.has(node.type)) {
    let child = field(node, "declarator");
    if (node.type === "parenthesized_declarator" || node.type === "attributed_declarator") child = node.namedChildren.find((c) => c.type.endsWith("declarator") || NAMES.has(c.type)) ?? null;
    else {
      if (node.type === "function_declarator" && (operator === "function_declarator" || operator === "array_declarator")) return null; // F(name)(args) may be a macro: C functions cannot return functions or arrays
      operator = node.type;
    }
    if (!child) return null;
    node = child;
  }
  return { name: node.text, operator };
}

/** name -> namespace and body of one top-level declaration. A shared doc belongs to its first name. */
function namesOf(node: Node): Map<string, { namespace: string; body: Node | null }> {
  const names = new Map<string, { namespace: string; body: Node | null }>();
  const typ = TAGS.has(node.type) ? node : field(node, "type");
  const tagged = typ && TAGS.has(typ.type) ? typ : null;
  const body = field(tagged, "body");
  if (["type_definition", "declaration", "function_definition"].includes(node.type)) {
    for (const decl of node.childrenForFieldName("declarator")) {
      const b = binding(decl);
      if (b?.name && node.type === "type_definition") names.set(b.name, { namespace: "typedef", body });
      else if (b?.name && b.operator === "function_declarator") names.set(b.name, { namespace: "function", body: field(node, "body") });
    }
  }
  const tag = tagged && (body || tagged.id === node.id) ? field(tagged, "name")?.text : undefined;
  if (tag !== undefined && !names.has(tag)) names.set(tag, { namespace: tagged!.type.replace("_specifier", ""), body });
  return names;
}

/** Verifies the parser's closing brace against C tokens. Conditional branches must each restore their entry depth. */
function bodyClosed(body: Node): boolean {
  const raw = body.text;
  const closing = body.lastChild;
  if (closing?.type !== "}" || closing.isMissing || !raw.startsWith("{") || !raw.endsWith("}")) return false;
  // C splices physical lines before it lexes comments, directives and literals. Trigraphs can introduce a splice or a brace.
  if (/\?\?[=/!'()<>-]/.test(raw)) return false;
  const code = raw.replace(/\\\r?\n/g, "").replace(COMMENT_OR_LITERAL, (m) => (m.startsWith("/") ? " " : "0"));
  if (/\/\*|["']/.test(code)) return false;
  let depth = 0;
  const branches: number[] = [];
  for (const m of code.matchAll(BRACE_OR_DIRECTIVE)) {
    const directive = m[1];
    if (directive !== undefined) {
      if (["if", "ifdef", "ifndef"].includes(directive)) branches.push(depth);
      else if (["elif", "elifdef", "elifndef", "else", "endif"].includes(directive)) {
        if (!branches.length || depth !== branches.at(-1)) return false;
        if (directive === "endif") branches.pop();
      }
    } else if (m[0] === "{" || m[0] === "<%") depth++;
    else if (--depth === 0) return m.index + m[0].length === code.length && !branches.length;
  }
  return false;
}

function readable(site: Node, decl: Node | null): boolean {
  if (!site.hasError) return true;
  if (decl?.type !== "function_definition") return false;
  if (site.id !== decl.id && site.children.some((c) => c.id !== decl.id && c.hasError)) return false;
  const body = field(decl, "body"),
    declarator = field(decl, "declarator");
  if (!body || !declarator || binding(declarator)?.operator !== "function_declarator") return false;
  // Attribute macros appear as extra words among return and parameter types. A missing token or a larger recovery can swallow a previous declaration.
  for (const child of decl.children) {
    if (child.id === body.id || !child.hasError) continue;
    for (const bad of nodes(child)) if (bad.isMissing || (bad.isError && !/^[A-Za-z_]\w*$/.test(bad.text))) return false;
  }
  return bodyClosed(body);
}

/** One eligibility decision for both the symbol table and the reported gaps. */
function declarations(root: Node): Site[] {
  return [...scope(root)].map(({ site, guards }) => {
    const decl = site.type === "linkage_specification" ? field(site, "body") : site;
    return { site, guards, decl: readable(site, decl) ? decl : null };
  });
}

type Entry = { namespace: string; guards: Guards; defined: boolean; sym: Sym };

function collect(root: Node): Map<string, Entry[]> {
  const groups = new Map<string, Entry[]>();
  for (const { site, guards, decl } of declarations(root)) {
    if (!decl) continue;
    const names = namesOf(decl);
    if (!names.size) continue;
    const prev = site.previousNamedSibling,
      next = TAGS.has(site.type) ? site.nextSibling : null;
    let doc: Doc | null = isDoc(prev) ? blockDoc(prev) : null;
    const end = endLine(next?.type === ";" ? next : site);
    for (const [name, { namespace, body }] of names) {
      const sym: Sym = { name, kind: namespace === "function" ? "function" : "class", line: startLine(site), end, bodyLine: body && startLine(body) + 1, doc, members: [] };
      const group = groups.get(name) ?? [];
      groups.set(name, group);
      const first = group.find((e) => e.namespace === namespace && e.defined === !!body && e.guards.join("\n") === guards.join("\n"))?.sym;
      if (!first) group.push({ namespace, guards, defined: !!body, sym });
      else if (body) throw new SyntaxError(`C key '${name}' is shared by definitions at lines ${first.line} and ${sym.line}`);
      else first.doc ??= doc; // stable first span; the first documented redeclaration owns the note even after an undocumented prototype
      doc = null;
    }
  }
  return groups;
}

class CBackend implements Backend {
  readonly #parser: Parser;
  constructor(parser: Parser) {
    this.#parser = parser;
  }

  parse(text: string): Map<string, Sym> {
    return withTree(this.#parser, text, (root) => {
      const symbols = new Map<string, Sym>();
      for (const [name, entries] of collect(root)) {
        for (const { namespace, guards, defined, sym } of entries) {
          let key = name;
          if (entries.length > 1) {
            if (["struct", "enum"].includes(namespace) && entries.some((e) => e.namespace !== namespace)) key += `[${namespace}]`;
            if (!defined && entries.some((e) => e.namespace === namespace && e.defined)) key += "[decl]";
            if (guards.length) key += `[${guards.join(",")}]`;
          }
          const taken = symbols.get(key);
          if (taken) throw new SyntaxError(`C key '${key}' is shared by declarations at lines ${taken.line} and ${sym.line}`);
          symbols.set(key, { ...sym, name: key });
        }
      }
      const [first, second] = root.namedChildren;
      const doc = isDoc(first) && second?.type.startsWith("preproc_") ? blockDoc(first) : null;
      return new Map([[MODULE, moduleSym(doc, [...symbols.keys()])], ...symbols]);
    });
  }

  partial(text: string): [number, number][] {
    return withTree(this.#parser, text, (root) => (root.hasError ? declarations(root) : []).filter(({ site, decl }) => !decl && site.hasError).map(({ site: n }) => [startLine(n), Math.max(startLine(n), n.endPosition.row + (n.endPosition.column ? 1 : 0))]));
  }

  strip(text: string, cuts: readonly Cut[]): string {
    return withTree(this.#parser, text, (root) => stripBlockDocs(text, cuts, root.descendantsOfType("comment").filter(isDoc)));
  }

  shape(text: string): string {
    return withTree(this.#parser, text, (root) => JSON.stringify(tokens(root, isDoc)));
  }
}

export const C: Language = { name: "c", suffixes: [".c", ".h"], grammar: "tree-sitter-c.wasm", open: (parser) => new CBackend(parser) };
