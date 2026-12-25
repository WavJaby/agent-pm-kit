import {
  wasmPath
} from "./chunk-5IZVCS4I.mjs";

// plugins/agent-pm-kit/lib/project-docs/lang/index.ts
import fs3 from "node:fs";
import path3 from "node:path";

// plugins/agent-pm-kit/lib/project-docs/lang/symbol.ts
var MODULE = "";
var qualify = (parent, name) => parent ? `${parent}.${name}` : name;
var moduleSym = (doc, members) => ({ name: MODULE, kind: "module", line: 0, end: 0, bodyLine: null, doc, members });
var startLine = (n) => n.startPosition.row + 1;
var endLine = (n) => n.endPosition.row + 1;
var field = (n, name) => n?.childForFieldName(name) ?? null;
function withTree(parser, text, use) {
  const tree = parser.parse(text);
  if (!tree) throw new Error("tree-sitter: the parser holds no language");
  try {
    return use(tree.rootNode);
  } finally {
    tree.delete();
  }
}
function* nodes(root, prune = () => false) {
  const stack = [root];
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (prune(n)) continue;
    yield n;
    const children = n.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}
var tokens = (root, prune) => [...nodes(root, prune)].filter((n) => !n.childCount).map((n) => n.text);

// plugins/agent-pm-kit/lib/project-docs/lang/block.ts
function blockDoc(node) {
  const raw = node.text.split("\n");
  const lines = raw.map((line, i) => {
    let s = line.trim();
    if (i === 0) s = s.replace(/^\/\*\*/, "").trim();
    if (i === raw.length - 1) s = s.replace(/\*\/$/, "").trimEnd();
    return s.replace(/^\* ?/, "").trimEnd();
  });
  return { value: lines.join("\n").trim(), line: startLine(node), end: endLine(node), lines };
}
function stripBlockDocs(text, cuts, comments) {
  const edits = cuts.map((cut) => {
    const hits = comments.filter((n) => startLine(n) === cut.first && endLine(n) === cut.last);
    if (hits.length !== 1) throw new Error(`lines ${cut.first}-${cut.last}: expected one doc block, found ${hits.length}`);
    return { node: hits[0], cut };
  }).sort((a, b) => b.node.startIndex - a.node.startIndex);
  let data = text;
  for (const { node, cut } of edits) {
    let start = node.startIndex, end = node.endIndex;
    const lineStart = data.slice(0, start).lastIndexOf("\n") + 1;
    const newline = data.indexOf("\n", end);
    const lineEnd = newline < 0 ? data.length : newline + 1;
    const indent = data.slice(lineStart, start);
    const kept = (node.text.match(/[^\n]*\n|[^\n]+$/g) ?? []).slice(0, cut.marker - cut.first);
    while (kept.length && ["", "*"].includes(kept.at(-1).trim())) kept.pop();
    let replacement;
    if (!kept.length || kept.length === 1 && kept[0].trim() === "/**") {
      if (!indent.trim() && !data.slice(end, lineEnd).trim()) [start, end] = [lineStart, lineEnd];
      else while (data[end] === " ") end++;
      replacement = "";
    } else if (kept.length === 1) replacement = `${kept[0].trimEnd()} */`;
    else replacement = `${kept.join("")}${indent.trim() ? "" : indent} */`;
    data = data.slice(0, start) + replacement + data.slice(end);
  }
  return data;
}

// plugins/agent-pm-kit/lib/project-docs/lang/c.ts
var BRANCH = /* @__PURE__ */ new Set(["preproc_if", "preproc_ifdef", "preproc_elif", "preproc_elifdef", "preproc_else"]);
var TAGS = /* @__PURE__ */ new Set(["struct_specifier", "enum_specifier"]);
var NAMES = /* @__PURE__ */ new Set(["identifier", "type_identifier", "primitive_type"]);
var COMMENT_OR_LITERAL = /\/\*.*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/gs;
var BRACE_OR_DIRECTIVE = /(?<![^\n])[ \t\r\f\v]*(?:#|%:)[ \t]*(\w*)[^\n]*|[{}]|<%|%>/g;
var isDoc = (n) => n?.type === "comment" && n.text.startsWith("/**") && !/^\/\*\*[</]/.test(n.text);
var quote = (s) => encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%26/g, "&").replace(/%7C/g, "|");
function* scope(node, guards = []) {
  if (BRANCH.has(node.type)) {
    const condition = field(node, "condition") ?? field(node, "name");
    if (condition?.hasError) return yield { site: node, guards };
    const directive = node.child(0).text.replace(/^#/, "").trim();
    guards = [...guards, condition ? `${directive}=${quote(condition.text)}` : directive];
  } else if (node.type === "linkage_specification") {
    const body = field(node, "body");
    if (body?.type !== "declaration_list") return yield { site: node, guards };
    for (const child of node.children) if (child.id === body.id || child.hasError) yield* scope(child, guards);
    return;
  } else if (node.type !== "translation_unit" && node.type !== "declaration_list") return yield { site: node, guards };
  for (const child of node.children) if (child.isNamed || child.isMissing) yield* scope(child, guards);
}
function binding(declarator) {
  let node = declarator, operator = null;
  while (!NAMES.has(node.type)) {
    let child = field(node, "declarator");
    if (node.type === "parenthesized_declarator" || node.type === "attributed_declarator") child = node.namedChildren.find((c) => c.type.endsWith("declarator") || NAMES.has(c.type)) ?? null;
    else {
      if (node.type === "function_declarator" && (operator === "function_declarator" || operator === "array_declarator")) return null;
      operator = node.type;
    }
    if (!child) return null;
    node = child;
  }
  return { name: node.text, operator };
}
function namesOf(node) {
  const names = /* @__PURE__ */ new Map();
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
  const tag = tagged && (body || tagged.id === node.id) ? field(tagged, "name")?.text : void 0;
  if (tag !== void 0 && !names.has(tag)) names.set(tag, { namespace: tagged.type.replace("_specifier", ""), body });
  return names;
}
function bodyClosed(body) {
  const raw = body.text;
  const closing = body.lastChild;
  if (closing?.type !== "}" || closing.isMissing || !raw.startsWith("{") || !raw.endsWith("}")) return false;
  if (/\?\?[=/!'()<>-]/.test(raw)) return false;
  const code = raw.replace(/\\\r?\n/g, "").replace(COMMENT_OR_LITERAL, (m) => m.startsWith("/") ? " " : "0");
  if (/\/\*|["']/.test(code)) return false;
  let depth = 0;
  const branches = [];
  for (const m of code.matchAll(BRACE_OR_DIRECTIVE)) {
    const directive = m[1];
    if (directive !== void 0) {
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
function readable(site, decl) {
  if (!site.hasError) return true;
  if (decl?.type !== "function_definition") return false;
  if (site.id !== decl.id && site.children.some((c) => c.id !== decl.id && c.hasError)) return false;
  const body = field(decl, "body"), declarator = field(decl, "declarator");
  if (!body || !declarator || binding(declarator)?.operator !== "function_declarator") return false;
  for (const child of decl.children) {
    if (child.id === body.id || !child.hasError) continue;
    for (const bad of nodes(child)) if (bad.isMissing || bad.isError && !/^[A-Za-z_]\w*$/.test(bad.text)) return false;
  }
  return bodyClosed(body);
}
function declarations(root) {
  return [...scope(root)].map(({ site, guards }) => {
    const decl = site.type === "linkage_specification" ? field(site, "body") : site;
    return { site, guards, decl: readable(site, decl) ? decl : null };
  });
}
function collect(root) {
  const groups2 = /* @__PURE__ */ new Map();
  for (const { site, guards, decl } of declarations(root)) {
    if (!decl) continue;
    const names = namesOf(decl);
    if (!names.size) continue;
    const prev = site.previousNamedSibling, next = TAGS.has(site.type) ? site.nextSibling : null;
    let doc = isDoc(prev) ? blockDoc(prev) : null;
    const end = endLine(next?.type === ";" ? next : site);
    for (const [name, { namespace, body }] of names) {
      const sym = { name, kind: namespace === "function" ? "function" : "class", line: startLine(site), end, bodyLine: body && startLine(body) + 1, doc, members: [] };
      const group = groups2.get(name) ?? [];
      groups2.set(name, group);
      const first = group.find((e) => e.namespace === namespace && e.defined === !!body && e.guards.join("\n") === guards.join("\n"))?.sym;
      if (!first) group.push({ namespace, guards, defined: !!body, sym });
      else if (body) throw new SyntaxError(`C key '${name}' is shared by definitions at lines ${first.line} and ${sym.line}`);
      else first.doc ??= doc;
      doc = null;
    }
  }
  return groups2;
}
var CBackend = class {
  #parser;
  constructor(parser) {
    this.#parser = parser;
  }
  parse(text) {
    return withTree(this.#parser, text, (root) => {
      const symbols = /* @__PURE__ */ new Map();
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
  partial(text) {
    return withTree(this.#parser, text, (root) => (root.hasError ? declarations(root) : []).filter(({ site, decl }) => !decl && site.hasError).map(({ site: n }) => [startLine(n), Math.max(startLine(n), n.endPosition.row + (n.endPosition.column ? 1 : 0))]));
  }
  strip(text, cuts) {
    return withTree(this.#parser, text, (root) => stripBlockDocs(text, cuts, root.descendantsOfType("comment").filter(isDoc)));
  }
  shape(text) {
    return withTree(this.#parser, text, (root) => JSON.stringify(tokens(root, isDoc)));
  }
};
var C = { name: "c", suffixes: [".c", ".h"], grammar: "tree-sitter-c.wasm", open: (parser) => new CBackend(parser) };

// plugins/agent-pm-kit/lib/project-docs/lang/java.ts
import fs from "node:fs";
import path from "node:path";
var TYPE_DECLS = /* @__PURE__ */ new Set(["class_declaration", "interface_declaration", "enum_declaration", "record_declaration", "annotation_type_declaration"]);
var FIELD_DECLS = /* @__PURE__ */ new Set(["field_declaration", "constant_declaration"]);
var COMMENTS = /* @__PURE__ */ new Set(["block_comment", "line_comment"]);
var UNKEYED = /* @__PURE__ */ new Set(["block", "static_initializer", "compact_constructor_declaration", ";"]);
var isDoc2 = (n) => n?.type === "block_comment" && n.text.startsWith("/**") && !n.text.startsWith("/**/");
function docOf(node) {
  const prev = node.previousNamedSibling;
  return isDoc2(prev) ? blockDoc(prev) : null;
}
function paramTypes(params) {
  const out = [];
  for (const p of params?.namedChildren ?? []) {
    const spread = p.type === "spread_parameter";
    const t = spread ? p.namedChildren.find((c) => c.type !== "modifiers" && !COMMENTS.has(c.type)) : field(p, "type");
    if (t) out.push(t.text.replace(/\s+/g, "").replace(/[\p{L}\p{N}_$]+\./gu, "") + (spread ? "..." : ""));
  }
  return out;
}
var decls = (body) => (body?.namedChildren ?? []).flatMap((c) => c.type === "enum_body_declarations" ? c.namedChildren : COMMENTS.has(c.type) || UNKEYED.has(c.type) ? [] : [c]);
function methodKeys(body) {
  const groups2 = /* @__PURE__ */ new Map();
  for (const m of body) {
    if (TYPE_DECLS.has(m.type) || FIELD_DECLS.has(m.type) || m.type === "enum_constant") continue;
    const name = field(m, "name")?.text;
    if (name !== void 0) groups2.set(name, [...groups2.get(name) ?? [], m]);
  }
  return new Map([...groups2].flatMap(([name, ms]) => ms.map((m) => [m.id, ms.length === 1 ? name : `${name}(${paramTypes(field(m, "parameters")).join(",")})`])));
}
function walk(body, prefix, out) {
  const members = decls(body);
  const keys = methodKeys(members);
  for (const d of members) {
    const name = field(d, "name")?.text;
    const put = (n, kind, doc, inner = null, names = []) => {
      const key = qualify(prefix, n);
      out.set(key, { name: key, kind, line: startLine(d), end: endLine(d), bodyLine: inner && startLine(inner) + 1, doc, members: names });
      return key;
    };
    if (TYPE_DECLS.has(d.type) && name !== void 0) {
      const inner = field(d, "body");
      const key = put(
        name,
        "class",
        docOf(d),
        inner,
        decls(inner).flatMap((m) => field(m, "name")?.text ?? [])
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
    } else if (d.type === "enum_constant" && name !== void 0) put(name, "attribute", docOf(d));
    else if (keys.has(d.id)) put(keys.get(d.id), "function", docOf(d), field(d, "body"));
  }
}
function checked(root) {
  if (!root.hasError) return root;
  const bad = [...nodes(root)].find((n) => n.isError || n.isMissing) ?? root;
  throw new SyntaxError(`Java syntax error at line ${startLine(bad)}`);
}
var JavaBackend = class {
  #parser;
  constructor(parser) {
    this.#parser = parser;
  }
  parse(text) {
    return withTree(this.#parser, text, (tree) => {
      const root = checked(tree);
      const [first, second] = root.namedChildren;
      const doc = isDoc2(first) && second && ["package_declaration", "import_declaration"].includes(second.type) ? blockDoc(first) : null;
      const out = /* @__PURE__ */ new Map([
        [
          MODULE,
          moduleSym(
            doc,
            root.namedChildren.flatMap((d) => TYPE_DECLS.has(d.type) && field(d, "name")?.text || [])
          )
        ]
      ]);
      walk(root, MODULE, out);
      return out;
    });
  }
  partial() {
    return [];
  }
  strip(text, cuts) {
    return withTree(this.#parser, text, (root) => stripBlockDocs(text, cuts, checked(root).descendantsOfType("block_comment").filter(isDoc2)));
  }
  shape(text) {
    return withTree(this.#parser, text, (root) => tokens(checked(root), (n) => COMMENTS.has(n.type)).join(" "));
  }
};
var JAVA = {
  name: "java",
  suffixes: [".java"],
  grammar: "tree-sitter-java.wasm",
  open: (parser) => new JavaBackend(parser),
  skip: (base) => base === "package-info.java" || base === "module-info.java",
  defaultPackage: (repo) => fs.statSync(path.join(repo, "src"), { throwIfNoEntry: false })?.isDirectory() ? "src" : null
};

// plugins/agent-pm-kit/lib/project-docs/lang/js.ts
var DECLS = ["function_declaration", "generator_function_declaration", "class_declaration"];
var FUNCTIONS = ["function_declaration", "generator_function_declaration", "function_expression", "function", "generator_function", "arrow_function", "method_definition"];
var CLASSES = ["class_declaration", "class"];
var EXPORTED_VALUES = [...CLASSES, "function_expression", "function", "generator_function", "arrow_function", "object"];
var BRACES = ["statement_block", "class_body", "object"];
var rows = (n) => [startLine(n), endLine(n)];
var isDoc3 = (n) => n?.type === "comment" && n.text.startsWith("/**") && !n.text.startsWith("/**/");
var damaged = (n) => n.hasError || n.isError || n.isMissing;
var keyText = (n) => n?.text.replace(/[\s`]+/g, "") ?? null;
var tags = (n) => ["static", "get", "set"].filter((t) => n.children.some((c) => !c.isNamed && c.type === t));
function bracesClose(body) {
  const leaves = [...nodes(body)].filter((n) => !n.childCount && !n.isMissing);
  if (leaves[0]?.type !== "{") return false;
  let depth = 0;
  for (const [i, leaf] of leaves.entries()) {
    if (leaf.type === "{" || leaf.type === "${") depth++;
    else if (leaf.type === "}" && --depth === 0) return i === leaves.length - 1;
  }
  return false;
}
function target(left) {
  if (left?.type !== "member_expression") return null;
  const name = keyText(field(left, "property")), object = field(left, "object");
  if (name === null || !object) return null;
  if (object.type === "identifier" && object.text === "exports") return { owner: "", name };
  if (object.type === "member_expression") {
    const via = keyText(field(object, "property")), base = field(object, "object");
    if (via === "exports" && base.text === "module") return { owner: "", name };
    if (via === "prototype" && base.type === "identifier") return { owner: base.text, name };
  }
  return object.text === "module" && name === "exports" ? { owner: "", name } : null;
}
var Scan = class {
  entries = [];
  good = [];
  // keyed items: they cover error ranges they sit in
  errors = [];
  // ERROR nodes
  skipped = [];
  // damaged items that were not keyed: reported even inside a keyed container
  decls = new Set(DECLS);
  functions = new Set(FUNCTIONS);
  classes = new Set(CLASSES);
  exportedValues = new Set(EXPORTED_VALUES);
  braces = new Set(BRACES);
  unwrap(node) {
    while (node?.type === "parenthesized_expression" && node.namedChildCount) node = node.namedChild(0);
    return node;
  }
  /** The node whose braces or extent bound a value: a function or class body, an object literal, or the expression itself. */
  #body(value) {
    return this.functions.has(value.type) || this.classes.has(value.type) ? field(value, "body") : value;
  }
  container(node, owner) {
    for (const child of node.children) {
      if (child.isError) {
        this.errors.push(rows(child));
        this.container(child, owner);
      } else this.item(child, owner);
    }
  }
  /** What an export wrapper exports, null when it names nothing to key (`export { a }`, `export * from`). */
  exported(node) {
    return { inner: field(node, "declaration") ?? field(node, "value"), anon: node.children.some((c) => c.type === "default") ? "default" : null };
  }
  item(site, owner) {
    const { inner, anon } = site.type === "export_statement" ? this.exported(site) : { inner: site, anon: null };
    if (inner ? !this.record(site, inner, owner, anon) : site.hasError) this.skipped.push(rows(site));
  }
  /** The names `inner` declares; empty when it declares none. */
  bindings(inner, owner, anon) {
    const bind = (name, value2) => [{ owner, name: keyText(field(inner, name)), tags: tags(inner), value: this.unwrap(field(inner, value2)) }];
    const t = inner.type;
    if (t === "lexical_declaration" || t === "variable_declaration") {
      return inner.children.filter((d) => d.type === "variable_declarator" && field(d, "name")?.type === "identifier").map((d) => ({ owner, name: keyText(field(d, "name")), tags: [], value: this.unwrap(field(d, "value")) }));
    }
    if (this.decls.has(t) || this.exportedValues.has(t)) {
      const name = keyText(field(inner, "name")) || anon;
      return name ? [{ owner, name, tags: [], value: inner }] : [];
    }
    if (t === "method_definition") return [{ owner, name: keyText(field(inner, "name")), tags: tags(inner), value: inner }];
    if (t === "field_definition") return bind("property", "value");
    if (t === "pair") return bind("key", "value");
    const expr = t === "expression_statement" ? inner.namedChild(0) : null;
    if (expr?.type !== "assignment_expression") return [];
    const left = field(expr, "left"), to = target(left), value = this.unwrap(field(expr, "right"));
    if (!to || !value) return [];
    return value.type === "object" && left.text === "module.exports" ? [{ owner: "", name: null, tags: [], value, bare: true }] : [{ ...to, tags: [], value }];
  }
  /** A declaration read with errors counts only when each body closes on its own and the header is error-free. */
  #verified(site, bodies) {
    if (!bodies.length || !bodies.every((b) => this.braces.has(b.type) ? bracesClose(b) : !(b.hasError || b.isMissing))) return false;
    const skip = new Set(bodies.map((b) => b.id));
    return ![...nodes(site, (n) => skip.has(n.id))].some((n) => n.isError || n.isMissing);
  }
  /** Records what `site` declares; true when it is clean or verified, false when it is damaged and cannot be keyed. */
  record(site, inner, owner, anon) {
    const found = this.bindings(inner, owner, anon).filter((b) => b.name !== null || b.bare);
    if (!found.length) return !damaged(site);
    const bodies = found.flatMap((b) => (b.value && this.#body(b.value)) ?? []);
    if (site.hasError && !this.#verified(site, bodies)) return false;
    this.good.push(rows(site));
    const end = site.hasError ? Math.max(0, ...bodies.map(endLine)) : endLine(site);
    const prev = site.previousNamedSibling;
    for (const [n, { owner: o, name, tags: tags2, value }] of found.entries()) {
      if (name === null) {
        this.container(value, "");
        continue;
      }
      const kind = value && this.functions.has(value.type) ? "function" : value && this.classes.has(value.type) ? "class" : "attribute";
      const body = value && this.#body(value);
      const bodyLine2 = kind === "function" && body ? startLine(body) + (body.type === "statement_block" ? 1 : 0) : null;
      this.entries.push({ owner: o, name, tags: tags2, kind, line: startLine(site), end, bodyLine: bodyLine2, doc: n === 0 && isDoc3(prev) ? blockDoc(prev) : null });
      if (body && (kind === "class" || value.type === "object")) this.container(body, qualify(o, name));
    }
    return true;
  }
  /** Runs once after the whole file was read. */
  finish() {
  }
};
function resolve(entries) {
  const members = /* @__PURE__ */ new Map(), counts = /* @__PURE__ */ new Map();
  for (const e of entries) {
    members.set(e.owner, [...members.get(e.owner) ?? [], e.name]);
    counts.set(qualify(e.owner, e.name), (counts.get(qualify(e.owner, e.name)) ?? 0) + 1);
  }
  const out = /* @__PURE__ */ new Map();
  for (const { owner, name, tags: tags2, kind, line, end, bodyLine: bodyLine2, doc } of entries) {
    const base = qualify(owner, name);
    const key = tags2.length && counts.get(base) > 1 ? `${base}[${tags2.join(",")}]` : base;
    let final = key;
    for (let n = 2; out.has(final); n++) final = `${key}[${n}]`;
    out.set(final, { name: final, kind, line, end, bodyLine: bodyLine2, doc, members: kind === "class" ? members.get(base) ?? [] : [] });
  }
  return out;
}
function moduleDoc(root) {
  const [first, second] = root.namedChildren.filter((c) => c.type !== "hash_bang_line");
  if (!isDoc3(first) || !second) return null;
  const directive = second.type === "expression_statement" && second.namedChild(0)?.type === "string";
  return second.type === "import_statement" || directive ? blockDoc(first) : null;
}
var span = ([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
var JsBackend = class {
  #parser;
  #scan;
  constructor(parser, scan = () => new Scan()) {
    this.#parser = parser;
    this.#scan = scan;
  }
  #read(text, use) {
    return withTree(this.#parser, text, (root) => {
      const scan = this.#scan();
      scan.container(root, "");
      scan.finish();
      return use(scan, root);
    });
  }
  parse(text) {
    return this.#read(
      text,
      (scan, root) => new Map([
        [
          MODULE,
          moduleSym(
            moduleDoc(root),
            scan.entries.filter((e) => e.owner === "").map((e) => e.name)
          )
        ],
        ...resolve(scan.entries)
      ])
    );
  }
  partial(text) {
    return this.#read(text, (scan) => {
      const covered = new Set(scan.good.flatMap(span));
      const gaps = /* @__PURE__ */ new Set([...scan.errors.flatMap(span).filter((r) => !covered.has(r)), ...scan.skipped.flatMap(span)]);
      const out = [];
      for (const r of [...gaps].sort((a, b) => a - b)) {
        const last = out.at(-1);
        if (last?.[1] === r - 1) last[1] = r;
        else out.push([r, r]);
      }
      return out;
    });
  }
  strip(text, cuts) {
    return withTree(this.#parser, text, (root) => stripBlockDocs(text, cuts, root.descendantsOfType("comment").filter(isDoc3)));
  }
  shape(text) {
    return withTree(this.#parser, text, (root) => JSON.stringify(tokens(root, isDoc3)));
  }
};
var JS = { name: "js", suffixes: [".js", ".mjs", ".cjs"], grammar: "tree-sitter-javascript.wasm", open: (parser) => new JsBackend(parser) };

// plugins/agent-pm-kit/lib/project-docs/lang/python.ts
import fs2 from "node:fs";
import path2 from "node:path";
var SYNTHETIC = /* @__PURE__ */ new Set(["__init__", "__post_init__", "__eq__", "__hash__", "__repr__"]);
var PROPERTY = /* @__PURE__ */ new Set(["property", "functools.cached_property", "cached_property.cached_property"]);
var OVERLOAD = /* @__PURE__ */ new Set(["typing.overload", "typing_extensions.overload"]);
var DECLARED = /^[A-Z][A-Za-z]+:\s+\S/;
var QUOTE = /^[rRuU]?("""|'''|"|')/;
var ROOT = "<module>";
var Obj = class {
  name;
  kind;
  parent;
  line;
  end;
  doc;
  target;
  property = false;
  members = /* @__PURE__ */ new Map();
  imports = /* @__PURE__ */ new Map();
  constructor(name, kind, parent, line = 0, end = 0, doc = null, target2 = "") {
    [this.name, this.kind, this.parent, this.line, this.end, this.doc, this.target] = [name, kind, parent, line, end, doc, target2];
  }
  get path() {
    return this.parent ? `${this.parent.path}.${this.name}` : this.name;
  }
  /** Member (alias -> its target), import, enclosing class name, then the parent scope; unresolved -> the bare name (a builtin). */
  resolve(name) {
    const m = this.members.get(name);
    if (m) return m.kind === "alias" ? m.target : m.path;
    const imported = this.imports.get(name);
    if (imported !== void 0) return imported;
    if (!this.parent) return name;
    return name === this.parent.name && this.parent.kind !== "module" ? this.parent.path : this.parent.resolve(name);
  }
};
var ident = (n) => n.text.replace(/\s+/g, "").normalize("NFKC");
var parts = (n) => n.namedChildren.filter((c) => c.type !== "comment" && c.type !== "line_continuation");
function codeEnd(n) {
  for (; ; ) {
    const tail = parts(n).at(-1);
    if (!tail || !(n.type === "block" || tail.type === "block" || tail.type.endsWith("_clause"))) return endLine(n);
    n = tail;
  }
}
function bare(n) {
  while (n?.type === "parenthesized_expression") n = parts(n)[0];
  return n ?? null;
}
function docString(n) {
  if (n?.type !== "expression_statement" || parts(n).length !== 1 || n.children.some((c) => c.type === ",")) return null;
  const s = bare(parts(n)[0]);
  const literals = s?.type === "concatenated_string" ? parts(s) : s?.type === "string" ? [s] : [];
  return literals.length && literals.every((l) => QUOTE.test(l.text)) ? s : null;
}
function dotted(expr, scope2) {
  const n = bare(expr);
  if (n?.type === "call") return dotted(field(n, "function"), scope2);
  if (n?.type === "identifier") return scope2.resolve(ident(n));
  const owner = n?.type === "attribute" ? dotted(field(n, "object"), scope2) : null;
  return owner && `${owner}.${ident(field(n, "attribute"))}`;
}
function targetName(target2) {
  const n = target2?.type === "tuple_pattern" && !target2.children.some((c) => c.type === ",") ? bare(parts(target2)[0]) : bare(target2);
  if (n?.type === "identifier") return ident(n);
  const owner = n?.type === "attribute" ? targetName(field(n, "object")) : null;
  return owner && `${owner}.${ident(field(n, "attribute"))}`;
}
var Visitor = class {
  module;
  #scope;
  constructor(root) {
    this.#scope = this.module = new Obj(ROOT, "module", null, 0, 0, docString(parts(root)[0]));
    this.#block(parts(root));
  }
  /** `keepFirst`: directly under `if` / `except`, where the first binding of a name wins. */
  #block(items, keepFirst = false) {
    for (const [i, item] of items.entries()) {
      const next = items[i + 1];
      if (typeof item === "function") item();
      else this.#statement(item, typeof next === "function" ? null : next ?? null, keepFirst);
    }
  }
  #statement(n, next, keepFirst) {
    const block = (owner) => {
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
        let name = field(n, "left") ?? parts(n)[0];
        while (name.type !== "identifier" && parts(name)[0]) name = parts(name)[0];
        this.#scope.members.set(ident(name), new Obj(ident(name), "type alias", this.#scope, startLine(n), endLine(n), docString(next)));
        return;
      }
      case "class_definition":
        return this.#class(n, startLine(n));
      case "function_definition":
        return this.#function(n, startLine(n), []);
      case "decorated_definition": {
        const decorators = n.namedChildren.filter((c) => c.type === "decorator").map((d) => parts(d)[0]);
        const def = field(n, "definition"), line = startLine(decorators[0]);
        return def.type === "class_definition" ? this.#class(def, line) : this.#function(def, line, decorators);
      }
      // Below: one list per CPython node, its clause bodies flattened in source order, so "the next statement" can lie in the next clause.
      case "if_statement": {
        const chain = (body, rest) => {
          const [alt, ...more] = rest;
          this.#block([...block(body), ...alt?.type === "elif_clause" ? [() => chain(alt, more)] : block(alt ?? null)], true);
        };
        return chain(field(n, "consequence"), clauses);
      }
      case "try_statement":
        return this.#block([...block(field(n, "body")), ...clauses.flatMap((c) => c.type.startsWith("except") ? [() => this.#block(block(c), true)] : block(c))]);
      case "match_statement":
        for (const c of field(n, "body")?.namedChildren ?? []) if (c.type === "case_clause") this.#block(block(c));
        return;
      case "for_statement":
      case "while_statement":
      case "with_statement":
        return this.#block([...block(field(n, "body")), ...block(clauses.find((c) => c.type === "else_clause") ?? null)]);
    }
  }
  #class(n, line) {
    const name = ident(field(n, "name")), body = parts(field(n, "body")), outer = this.#scope;
    const cls = new Obj(name, "class", outer, line, codeEnd(n), docString(body[0]));
    outer.members.set(name, cls);
    this.#scope = cls;
    this.#block(body);
    this.#scope = outer;
  }
  #function(n, line, decorators) {
    const scope2 = this.#scope, name = ident(field(n, "name")), body = parts(field(n, "body")), doc = docString(body[0]);
    const paths = decorators.map((d) => dotted(d, scope2) ?? "");
    if (paths.some((p) => PROPERTY.has(p))) {
      const attr = new Obj(name, "attribute", scope2, startLine(n), codeEnd(n), doc);
      attr.property = true;
      scope2.members.set(name, attr);
      return;
    }
    if (paths.some((p) => OVERLOAD.has(p))) return;
    const own = `${scope2.path}.${name}`;
    if (scope2.members.get(name)?.property && paths.some((p) => p === `${own}.setter` || p === `${own}.deleter`)) return;
    const func = new Obj(name, "function", scope2, line, codeEnd(n), doc);
    scope2.members.set(name, func);
    if (scope2.kind !== "class" || name !== "__init__") return;
    this.#scope = func;
    this.#block(body);
    this.#scope = scope2;
  }
  /** A relative module stays as spelled: it names nothing in PROPERTY / OVERLOAD, the only readers of a target. `import *` binds no name a file shows. */
  #bindImports(n) {
    const from = n.type === "future_import_statement" ? "__future__" : n.type === "import_from_statement" ? ident(field(n, "module_name")) : null;
    for (const c of n.childrenForFieldName("name")) {
      const alias = field(c, "alias"), spelled = ident(field(c, "name") ?? c);
      const name = alias ? ident(alias) : from === null ? spelled.split(".", 1)[0] : spelled;
      const target2 = from !== null ? `${from}.${spelled}` : alias ? spelled : name;
      this.#scope.imports.set(name, target2);
      this.#scope.members.set(name, new Obj(name, "alias", this.#scope, 0, 0, null, target2));
    }
  }
  #assign(first, statement, own, keepFirst) {
    let names = [];
    for (let a = first; a?.type === "assignment"; a = field(a, "right")) {
      const name = targetName(field(a, "left"));
      if (name === null) return;
      names.push(name);
    }
    let parent = this.#scope;
    if (parent.kind === "function") {
      names = names.filter((x) => x.startsWith("self.")).map((x) => x.slice("self.".length));
      parent = parent.parent;
    }
    let doc = own, property = false;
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
};
var ESCAPE = /\\(\n|[\\'"abfnrtv]|[0-7]{1,3}|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})/g;
var SIMPLE = { "\n": "", a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "	", v: "\v" };
var unescaped = (s) => s.replace(ESCAPE, (_, e) => /^[0-7]/.test(e) ? String.fromCodePoint(parseInt(e, 8)) : /^[xuU]./.test(e) ? String.fromCodePoint(parseInt(e.slice(1), 16)) : SIMPLE[e] ?? e);
function stringValue(literal) {
  return (literal.type === "string" ? [literal] : parts(literal)).map((l) => {
    const text = l.text, [open, quote2] = QUOTE.exec(text);
    const body = text.slice(open.length, -quote2.length);
    return /^[rR]/.test(open) ? body : unescaped(body);
  }).join("");
}
function expandTabs(s) {
  let column = 0, out = "";
  for (const c of s) {
    const add = c === "	" ? " ".repeat(8 - column % 8) : c;
    column = c === "\n" || c === "\r" ? 0 : column + (c === "	" ? add.length : 1);
    out += add;
  }
  return out;
}
function cleandoc(doc) {
  const [first, ...rest] = expandTabs(doc).split("\n");
  const margin = Math.min(...rest.filter((l) => l.trimStart()).map((l) => l.length - l.trimStart().length));
  const lines = [first.trimStart(), ...rest.map((l) => Number.isFinite(margin) ? l.slice(margin) : l)];
  while (lines.length && !lines.at(-1)) lines.pop();
  while (lines.length && !lines[0]) lines.shift();
  return lines.join("\n");
}
function dedent(lines) {
  const clean = lines.map((l) => /^[ \t]+$/.test(l) ? "" : l);
  const indents = clean.filter((l) => l).map((l) => /^[ \t]*/.exec(l)[0]);
  let margin = indents[0] ?? "";
  for (const i of indents) while (!i.startsWith(margin)) margin = margin.slice(0, -1);
  return clean.map((l) => l.slice(margin.length));
}
function docOf2(literal) {
  const raw = literal.text.split("\n");
  raw[raw.length - 1] = raw.at(-1).replace(/("""|'''|"|')$/, "");
  const head2 = raw[0].replace(QUOTE, "");
  const lines = raw.length === 1 ? [head2.trim()] : [head2.trim(), ...dedent(raw.slice(1))];
  return { value: cleandoc(stringValue(literal).trimEnd()), line: startLine(literal), end: endLine(literal), lines };
}
function bodyLine(lines, obj) {
  if (obj.kind !== "function" && obj.kind !== "class") return null;
  for (let i = obj.line - 1; i < obj.end - 1; i++) if (lines[i]?.trimEnd().endsWith(":")) return i + 2;
  return null;
}
function checked2(root) {
  let bad;
  if (root.hasError) bad = root.descendantsOfType("ERROR")[0] ?? root;
  else bad = root.descendantsOfType(["block", "print_statement", "exec_statement"]).find((n) => n.type !== "block" || !parts(n).length);
  if (bad) throw new SyntaxError(`Python syntax error at line ${startLine(bad)}`);
  return root;
}
var unix = (text) => text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
var sourceLines = (text) => unix(text).replace(/\n$/, "").split("\n");
var PythonBackend = class {
  #parser;
  constructor(parser) {
    this.#parser = parser;
  }
  parse(text) {
    const lines = sourceLines(text);
    return withTree(this.#parser, unix(text), (root) => {
      const { module } = new Visitor(checked2(root));
      const out = /* @__PURE__ */ new Map();
      const add = (scope2, prefix) => {
        for (const [name, m] of scope2.members) {
          if (m.kind === "alias" || SYNTHETIC.has(name)) continue;
          const key = prefix + name;
          out.set(key, { name: key, kind: m.kind, line: m.line, end: m.end, bodyLine: bodyLine(lines, m), doc: m.doc && docOf2(m.doc), members: [] });
          add(m, `${key}.`);
        }
      };
      add(module, "");
      const names = [...module.members].filter(([, m]) => m.kind !== "alias").map(([name]) => name);
      return out.set(MODULE, moduleSym(module.doc && docOf2(module.doc), names));
    });
  }
  partial() {
    return [];
  }
  /** Line-based on purpose: re-emitting the human half from the cleaned value would reformat a docstring nobody asked to have rewritten. */
  strip(text, cuts) {
    const lines = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
    for (const { first, last, marker } of [...cuts].sort((a, b) => b.first - a.first)) {
      const kept = lines.slice(first - 1, marker - 1);
      while (kept.length && !kept.at(-1).trim()) kept.pop();
      const tail = lines.slice(marker - 1, last - 1).filter((l) => DECLARED.test(l.trim()));
      if (!tail.length && (!kept.length || /^[rRuU]?("""|''')$/.test(kept[0].trim()))) {
        lines.splice(first - 1, last - first + 1);
        continue;
      }
      const indent = /^\s*/.exec(lines[first - 1])[0];
      if (tail.length) {
        if (!kept.length) kept.push(indent + '"""');
        kept.push("", ...tail);
      }
      const quote2 = kept[0].includes('"""') ? '"""' : "'''";
      if (kept.length === 1)
        kept[0] = kept[0].trimEnd() + quote2;
      else if (!kept.at(-1).trimEnd().endsWith(quote2)) {
        const closing = lines[last - 1];
        kept.push(['"""', "'''"].includes(closing.trim()) ? closing : indent + quote2);
      }
      lines.splice(first - 1, last - first + 1, ...kept);
    }
    const nl = text.includes("\r\n") ? "\r\n" : "\n";
    return lines.join(nl) + (text.endsWith("\n") ? nl : "");
  }
  /**
   * The tree with every bare string statement and comment removed, node types included: tokens alone would not show a changed indentation.
   * Every bare string, not only the first: an attribute docstring is a free-standing statement in any position.
   */
  shape(text) {
    const show = (n) => {
      if (n.type === "string" || !n.childCount) return JSON.stringify(n.text);
      return `(${n.type} ${n.children.filter((c) => c.type !== "comment" && !docString(c)).map(show).join(" ")})`;
    };
    return withTree(this.#parser, unix(text), (root) => show(checked2(root)));
  }
};
var PYTHON = {
  name: "python",
  suffixes: [".py"],
  grammar: "tree-sitter-python.wasm",
  open: (parser) => new PythonBackend(parser),
  skip: (base) => base === "__init__.py",
  declared: DECLARED,
  /** The repo's single top-level package (`src/pkg`), when there is exactly one. */
  defaultPackage: (repo) => {
    const isDir = (p) => fs2.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
    const src = isDir(path2.join(repo, "src")) ? "src/" : "";
    const packages = fs2.readdirSync(path2.join(repo, src)).filter((d) => fs2.existsSync(path2.join(repo, src, d, "__init__.py")));
    return packages.length === 1 ? src + packages[0] : null;
  }
};

// plugins/agent-pm-kit/lib/project-docs/lang/rust.ts
var COMMENTS2 = /* @__PURE__ */ new Set(["line_comment", "block_comment"]);
var FN = /* @__PURE__ */ new Set(["function_item", "function_signature_item"]);
var ASSOC = /* @__PURE__ */ new Set(["const_item", "type_item", "associated_type"]);
var nameOf = (n) => n?.text.replace(/^r#/, "") ?? "";
var compact = (s) => s.replace(/\s+/g, "");
var full = (n) => compact(n.text).replace(/(?:[\p{L}\p{N}_$]+::)+|(?<![\p{L}\p{N}_])r#/gu, "");
function head(n) {
  if (n.type === "generic_type") return head(field(n, "type"));
  if (n.type === "scoped_type_identifier") return nameOf(field(n, "name"));
  return n.type === "type_identifier" || n.type === "identifier" ? nameOf(n) : full(n);
}
var docLine = (n) => n.text.replace(/[\r\n]+$/, "").slice(3).replace(/^ /, "").trimEnd();
function docOf3(run) {
  if (!run.length) return null;
  const lines = run.map(docLine);
  return { value: lines.join("\n").trim(), line: startLine(run[0]), end: startLine(run.at(-1)), lines };
}
function cfgOf(attr) {
  const a = attr.children.find((c) => c.type === "attribute");
  const ident2 = a?.child(0);
  const args = ident2?.type === "identifier" && ident2.text === "cfg" ? field(a, "arguments") : null;
  return args && compact(args.text).slice(1, -1);
}
var cfgKey = (cfgs) => cfgs.length ? `[cfg(${cfgs.length === 1 ? cfgs[0] : `all(${cfgs.join(",")})`})]` : "";
function innerDoc(container) {
  const run = [];
  for (const c of container.namedChildren) {
    const inner = c.type === "line_comment" && field(c, "inner") !== null;
    if (inner && (!run.length || c.startPosition.row === run.at(-1).startPosition.row + 1)) run.push(c);
    else if (run.length || !(["inner_attribute_item", "shebang"].includes(c.type) || COMMENTS2.has(c.type))) break;
  }
  return docOf3(run);
}
function groups(items) {
  const out = /* @__PURE__ */ new Map();
  for (const i of items) out.set(i.key, [...out.get(i.key) ?? [], i]);
  return out;
}
function resolve2(items, prefix) {
  for (const level of [items.filter((i) => !i.parent), items.filter((i) => i.parent)]) {
    for (const i of level) i.key = qualify(i.parent ? i.parent.key : prefix, i.name);
    for (const g of groups(level).values()) {
      if (g.length > 1 && new Set(g.map((i) => i.alt)).size > 1) {
        for (const i of g) if (i.alt) i.key = qualify(prefix, i.alt);
      }
    }
    for (const g of groups(level).values()) if (g.length > 1) for (const i of g) i.key += cfgKey(i.cfgs);
    for (const [key, g] of groups(level)) {
      if (g.length > 1) throw new SyntaxError(`Rust: key '${key}' is shared by the items at lines ${g.map((i) => startLine(i.node)).join(" and ")}; no cfg tells them apart`);
    }
  }
}
var Reader = class {
  #text;
  out = /* @__PURE__ */ new Map();
  constructor(text) {
    this.#text = text;
  }
  /** An outer doc comment that owns its line: one trailing code (`fn a() {} /// x`) documents nothing. */
  #outerDoc(n) {
    if (n.type !== "line_comment" || !field(n, "outer")) return false;
    return !this.#text.slice(this.#text.lastIndexOf("\n", n.startIndex) + 1, n.startIndex).trim();
  }
  #lead(node) {
    const run = [], cfgs = [];
    let line = startLine(node), closed = false;
    for (let p = node.previousSibling; p; p = p.previousSibling) {
      if (p.type === "attribute_item") {
        const c = cfgOf(p);
        if (c !== null) cfgs.unshift(c);
        if (run.length) closed = true;
        else line = startLine(p);
      } else if (this.#outerDoc(p)) {
        if (!closed && (!run.length || startLine(p) + 1 === startLine(run[0]))) run.unshift(p);
        else closed = true;
      } else break;
    }
    return { doc: docOf3(run), line, cfgs };
  }
  /** The keyed items of one scope (a file or a mod body), flattened: the scope's own names, and their members with `parent` set. */
  #gather(container, inherited, items) {
    const add = (name, kind, node, parent = null, base = inherited, alt = null) => {
      const lead = this.#lead(node);
      const item = { name, kind, node, lead, parent, alt, cfgs: [...base, ...lead.cfgs], key: "" };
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
        const base = [...inherited, ...this.#lead(n).cfgs];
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
  emit(container, prefix) {
    const items = [];
    this.#gather(container, [], items);
    resolve2(items, prefix);
    for (const { key, kind, node, lead } of items) {
      const body = kind !== "attribute" && node.type !== "type_item" ? field(node, "body") : null;
      const mod = node.type === "mod_item" ? body : null;
      this.out.set(key, { name: key, kind, line: lead.line, end: endLine(node), bodyLine: body && startLine(body) + 1, doc: (mod && innerDoc(mod)) ?? lead.doc, members: [] });
      if (mod) this.emit(mod, key);
    }
    return items.filter((i) => !i.parent && i.alt === null).map((i) => i.name);
  }
};
function errors(root) {
  const out = [];
  const visit = (n) => {
    if (n.isError || n.isMissing)
      out.push([startLine(n), Math.max(startLine(n), n.endPosition.row + (n.endPosition.column ? 1 : 0))]);
    else if (n.hasError) n.children.forEach(visit);
  };
  visit(root);
  return out;
}
var RustBackend = class {
  #parser;
  constructor(parser) {
    this.#parser = parser;
  }
  parse(text) {
    return withTree(this.#parser, text, (root) => {
      const reader = new Reader(text);
      const members = reader.emit(root, MODULE);
      return new Map([[MODULE, moduleSym(innerDoc(root), members)], ...reader.out]);
    });
  }
  partial(text) {
    return withTree(this.#parser, text, errors);
  }
  /** Whole lines: every doc line of a cut is alone on its row, so the note half goes with the empty doc lines just above it. A `\r` stays on its line. */
  strip(text, cuts) {
    const lines = text.split("\n"), drop = /* @__PURE__ */ new Set();
    for (const { first, last, marker } of cuts) {
      for (let i = first; i <= last; i++) if (!/^\s*\/\/[/!]/.test(lines[i - 1] ?? "")) throw new Error(`line ${i}: no doc comment here; the file changed under the extract`);
      let keep = marker - 1;
      while (keep >= first && !lines[keep - 1].trimStart().slice(3).trim()) keep--;
      for (let i = keep + 1; i <= last; i++) drop.add(i);
    }
    return lines.filter((_, i) => !drop.has(i + 1)).join("\n");
  }
  shape(text) {
    return withTree(this.#parser, text, (root) => tokens(root, (n) => COMMENTS2.has(n.type)).join(" "));
  }
};
var RUST = { name: "rust", suffixes: [".rs"], grammar: "tree-sitter-rust.wasm", open: (parser) => new RustBackend(parser) };

// plugins/agent-pm-kit/lib/project-docs/lang/ts.ts
var SIGNATURES = ["function_signature", "method_signature"];
var TS_CLASSES = ["abstract_class_declaration", "interface_declaration", "enum_declaration", "internal_module", "module"];
var UNWRAP_FIRST = /* @__PURE__ */ new Set(["parenthesized_expression", "as_expression", "satisfies_expression", "non_null_expression"]);
var unquoted = (n) => (n?.type === "string" ? keyText(n).replace(/^["']+|["']+$/g, "") : keyText(n)) || null;
var TsScan = class extends Scan {
  #signatures = /* @__PURE__ */ new Set();
  classes = /* @__PURE__ */ new Set([...CLASSES, ...TS_CLASSES]);
  decls = /* @__PURE__ */ new Set([...DECLS, ...this.classes, "type_alias_declaration", "function_signature"]);
  functions = /* @__PURE__ */ new Set([...FUNCTIONS, ...SIGNATURES, "abstract_method_signature"]);
  exportedValues = /* @__PURE__ */ new Set([...EXPORTED_VALUES, ...this.classes]);
  braces = /* @__PURE__ */ new Set([...BRACES, "interface_body", "enum_body"]);
  unwrap(node) {
    while (node?.namedChildCount) {
      if (UNWRAP_FIRST.has(node.type)) node = node.namedChild(0);
      else if (node.type === "type_assertion") node = node.namedChild(node.namedChildCount - 1);
      else break;
    }
    return node;
  }
  /** `export declare namespace A {}` nests its wrappers in any order the grammar allows. */
  item(site, owner) {
    let inner = site, anon = null;
    while (inner) {
      if (inner.type === "export_statement") {
        const to = this.exported(inner);
        inner = to.inner;
        if (inner) anon = to.anon ?? anon;
      } else if (inner.type === "ambient_declaration") inner = inner.namedChildren.find((c) => c.type !== "global") ?? null;
      else if (inner.type === "expression_statement" && inner.namedChildCount === 1 && inner.namedChild(0).type === "internal_module") inner = inner.namedChild(0);
      else break;
    }
    if (inner ? !this.record(site, inner, owner, anon) : site.hasError) this.skipped.push(rows(site));
  }
  bindings(inner, owner, anon) {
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
  record(site, inner, owner, anon) {
    const before = this.entries.length;
    const ok = super.record(site, inner, owner, anon);
    if (ok && SIGNATURES.includes(inner.type)) for (const e of this.entries.slice(before)) this.#signatures.add(e);
    return ok;
  }
  finish() {
    const id = (e) => JSON.stringify([e.owner, e.name, e.tags]);
    const implemented = (e) => e.kind === "function" && !this.#signatures.has(e);
    const impls = new Set(this.entries.filter(implemented).map(id));
    const docs = /* @__PURE__ */ new Map();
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
};
var TS = { name: "ts", suffixes: [".ts", ".mts", ".cts"], grammar: "tree-sitter-typescript.wasm", open: (parser) => new JsBackend(parser, () => new TsScan()) };
var TSX = { ...TS, name: "tsx", suffixes: [".tsx"], grammar: "tree-sitter-tsx.wasm" };

// plugins/agent-pm-kit/lib/project-docs/lang/index.ts
var LANGUAGES = [PYTHON, JAVA, RUST, C, JS, TS, TSX];
var sourceSuffixes = LANGUAGES.flatMap((l) => l.suffixes);
var noteKey = (file, symbol) => symbol ? `${file}#${symbol}` : file;
var isNoteKey = (name) => sourceSuffixes.some((s) => name.split("#", 1)[0].endsWith(s));
var languageFor = (file) => LANGUAGES.find((l) => l.suffixes.includes(path3.extname(file))) ?? null;
function defaultPackage(repo) {
  for (const l of LANGUAGES) {
    const dir = l.defaultPackage?.(repo);
    if (dir) return dir;
  }
  return null;
}
var runtime;
var parsers = /* @__PURE__ */ new Map();
var opened = /* @__PURE__ */ new Map();
async function newParser(language) {
  runtime ??= import("./web-tree-sitter-EKZAQPNS.mjs").then(async (ts) => {
    await ts.Parser.init({ locateFile: () => wasmPath("web-tree-sitter.wasm") });
    return ts;
  });
  const { Language: Grammar, Parser } = await runtime;
  return new Parser().setLanguage(await Grammar.load(await fs3.promises.readFile(wasmPath(language.grammar))));
}
function parserOf(language) {
  let parser = parsers.get(language);
  if (!parser) parsers.set(language, parser = newParser(language));
  return parser;
}
async function backendFor(file) {
  const language = languageFor(file);
  if (!language) return null;
  const parser = await parserOf(language);
  let backend = opened.get(language);
  if (!backend) opened.set(language, backend = language.open(parser));
  return backend;
}
async function readTree(file, text, use) {
  const language = languageFor(file);
  return language && withTree(await parserOf(language), text, use);
}

export {
  MODULE,
  qualify,
  field,
  nodes,
  stringValue,
  LANGUAGES,
  sourceSuffixes,
  noteKey,
  isNoteKey,
  languageFor,
  defaultPackage,
  backendFor,
  readTree
};
//# sourceMappingURL=chunk-VLGYXELY.mjs.map
