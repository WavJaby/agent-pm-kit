import {
  changeTimes,
  changedAfter,
  dataRefs
} from "./chunk-GUVAZA3E.mjs";
import {
  Symbols,
  citedIn,
  resolve
} from "./chunk-E7XBG645.mjs";
import {
  commitsOf
} from "./chunk-Z44TYTPB.mjs";
import {
  DATE,
  EVIDENCE_DIR,
  FIELD_RELATIONS,
  ISO_DATE,
  MD_MENTION,
  RELATION_RESERVED,
  RELATION_TYPE,
  REQ_ID,
  SECTION_HEAD,
  SECTION_ID_BODY,
  codeRoot,
  corpusDocs,
  dispatchNodes,
  docKind,
  frontmatter,
  git,
  isArchived,
  prose,
  readLedger,
  relPosix,
  resolveDoc,
  runningDispatches
} from "./chunk-CPVQB5ZM.mjs";
import {
  DOCS_TABLE,
  docsPaths,
  realPath
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/graph.ts
import fs from "node:fs";
import path from "node:path";
var { PRIVATE } = DOCS_TABLE;
var README = "README.md";
var SCHEMA = 1;
var UNKNOWN_REQUEST = "no such request in the ledger";
var HEADING = /^(#{1,6})\s/;
var FENCE = /^ {0,3}(`{3,}|~{3,})/;
var DOC_LINK = /(?<!!)\[[^\]\n]*\]\(([^)\s#]+\.md)(?:#([^)\s]*))?\)/g;
var SECTION_ANCHOR = new RegExp(`^${SECTION_ID_BODY}$`);
var isEmpty = (v) => v === void 0 || v === null || v === "" || typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length;
var filled = (attrs) => Object.fromEntries(Object.entries(attrs).filter(([, v]) => !isEmpty(v)));
var push = (map, key, value) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};
var linesOf = (text) => (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
var lineCount = (text) => text ? linesOf(text).length : 0;
var lfText = (file) => fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
var Graph = class {
  nodes = /* @__PURE__ */ new Map();
  findings = [];
  texts = /* @__PURE__ */ new Map();
  // doc -> its \n text
  symbols;
  docs;
  edges = [];
  /** Code edge -> its citation's key in cited: what judge() needs to find the edge's row. */
  citations = /* @__PURE__ */ new Map();
  cited = /* @__PURE__ */ new Map();
  #index = null;
  root;
  code;
  constructor(root, code) {
    [this.root, this.code] = [root, code];
    this.docs = docsPaths(root).docs;
    this.symbols = new Symbols(code);
  }
  node(id, type, attrs = {}) {
    let n = this.nodes.get(id);
    if (!n) this.nodes.set(id, n = { id, type });
    return Object.assign(n, filled(attrs));
  }
  edge(from, to, type, attrs = {}) {
    const e = { from, to, type, ...filled(attrs) };
    this.edges.push(e);
    this.#index = null;
    return e;
  }
  keepEdges(keep) {
    this.edges = this.edges.filter(keep);
    this.#index = null;
  }
  #ends() {
    if (!this.#index) {
      this.#index = { out: /* @__PURE__ */ new Map(), in: /* @__PURE__ */ new Map() };
      for (const e of this.edges) {
        push(this.#index.out, e.from, e);
        push(this.#index.in, e.to, e);
      }
    }
    return this.#index;
  }
  out(id) {
    return this.#ends().out.get(id) ?? [];
  }
  in(id) {
    return this.#ends().in.get(id) ?? [];
  }
  ofType(type) {
    return [...this.nodes.values()].filter((n) => n.type === type);
  }
  is(id, type) {
    return typeof id === "string" && this.nodes.get(id)?.type === type;
  }
  /** The code node of `path` or `path#Symbol`, a symbol's with its parent edge to the file. */
  codeNode(id) {
    const [file, symbol] = splitId(id);
    this.node(file, "code");
    if (symbol && !this.nodes.has(id)) this.edge(id, file, "parent", { source: "file" });
    return this.node(id, "code");
  }
  /** Fills what a code node's line shows, read from the code: a symbol's span, a file's line count. */
  async measure(n) {
    const [file, symbol] = splitId(n.id), at = path.join(this.code, file);
    if (symbol) {
      const span = await this.symbols.span(file, symbol);
      if (span) [n.line, n.end] = span;
    } else if (fs.statSync(at, { throwIfNoEntry: false })?.isFile()) n.lines = lineCount(lfText(at));
  }
  toJSON() {
    return { schema: SCHEMA, nodes: [...this.nodes.values()].sort((a, b) => a.id < b.id ? -1 : 1), edges: this.edges, findings: this.findings };
  }
};
var splitId = (id) => {
  const i = id.indexOf("#");
  return i < 0 ? [id, ""] : [id.slice(0, i), id.slice(i + 1)];
};
function headings(lines) {
  const found = [];
  let fenced = false;
  lines.forEach((text, i) => {
    if (FENCE.test(text)) fenced = !fenced;
    const m = fenced ? null : HEADING.exec(text);
    if (m) found.push({ line: i + 1, end: lines.length, level: m[1].length, id: SECTION_HEAD.exec(text)?.groups.id ?? null });
  });
  found.forEach((h, i) => {
    h.end = (found.slice(i + 1).find((n) => n.level <= h.level)?.line ?? lines.length + 1) - 1;
  });
  return found;
}
var newest = (dates) => [...dates].sort().at(-1);
var isoIn = (text) => newest(text.match(ISO_DATE) ?? []);
var NAME_DATE = new RegExp(`(?<!\\d)(?:${DATE}|20\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01]))(?!\\d)`, "g");
var nameDate = (name) => newest((name.match(NAME_DATE) ?? []).map((d) => d.includes("-") ? d : `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`));
var ITEM_MARK_TYPES = { state: ["section", "request"], away: ["doc", "section", "request"] };
function addMarks(g, rows) {
  for (const row of rows) {
    const n = g.nodes.get(row.node);
    if (!n || !ITEM_MARK_TYPES[row.t]?.includes(n.type)) continue;
    if (row.t === "state") {
      delete n.item_state;
      delete n.item_state_at;
      if (typeof row.value === "string") Object.assign(n, { item_state: row.value, item_state_at: row.ts });
    } else if (typeof row.text === "string") (n.away ??= []).push({ date: row.date, text: row.text });
    else delete n.away;
  }
}
var union = (a, b) => [.../* @__PURE__ */ new Set([...a ?? [], ...b ?? []])];
var newestFirst = (decisions) => [...decisions].reverse().sort((a, b) => (a.ts ?? "") < (b.ts ?? "") ? 1 : (a.ts ?? "") > (b.ts ?? "") ? -1 : 0);
function addRequests(g, rows) {
  for (const row of rows) {
    if (row.t !== "req" || typeof row.id !== "string") continue;
    const known = g.nodes.get(row.id);
    if (!known) g.node(row.id, "request", { text: row.text, title: typeof row.title === "string" ? row.title : void 0, ts: typeof row.ts === "string" ? row.ts : void 0, msgs: row.msg ? [row.msg] : void 0, at: row.at ? lookup(g, row.at) ?? row.at : void 0, state: "open" });
    else if (known.type === "request") {
      if (typeof row.text === "string") {
        if (known.text !== void 0 && known.text !== row.text) known.texts = [...known.texts ?? [], { ts: row.ts, text: known.text }];
        known.text = row.text;
      }
      if (typeof row.title === "string") known.title = row.title;
    }
  }
  for (const row of rows) {
    if (row.t === "msg" && typeof row.key === "string") {
      for (const id of row.reqs ?? []) if (g.is(id, "request")) g.node(id, "request", { msgs: union(g.nodes.get(id).msgs, [row.key]) });
      for (const [id, record] of Object.entries(row.records ?? {})) if (g.is(id, "request")) (g.nodes.get(id).decisions ??= []).push({ key: row.key, ts: row.ts, record });
    }
    if (row.t !== "close" || !g.is(row.node, "request")) continue;
    const close = (closed_by) => g.node(row.node, "request", { state: "closed", closed_by, reason: row.reason, into: row.into });
    if (Array.isArray(row.into) && row.into.length && row.into.every((p) => g.is(p, "request"))) {
      close("split");
      for (const part of row.into) g.edge(part, row.node, "parent", { source: "split" });
    } else if (g.is(row.into, "request")) {
      close("fold");
      g.edge(row.node, row.into, "folded");
    } else if (g.nodes.get(row.node).state === "open") g.node(row.node, "request", { state: "closed", closed_by: "close", reason: row.reason });
  }
  const requests = g.ofType("request");
  for (const n of requests) {
    if (typeof n.into !== "string") continue;
    const target = g.nodes.get(n.into);
    target.msgs = union(target.msgs, n.msgs);
    target.decisions = [...target.decisions ?? [], ...n.decisions ?? []];
  }
  for (const e of g.edges) {
    if (e.source !== "split") continue;
    const part = g.nodes.get(e.from);
    part.msgs = union(part.msgs, g.nodes.get(e.to).msgs);
  }
  for (const n of requests) {
    if (!n.msgs?.length) delete n.msgs;
    if (n.decisions?.length) n.decided = n.decisions.reduce((last, d) => (d.ts ?? "") >= (last.ts ?? "") ? d : last);
  }
}
function locationParent(doc, known) {
  const up = (d) => d.includes("/") ? path.posix.dirname(d) : "";
  let dir = up(doc);
  if (path.posix.basename(doc) === README) {
    if (!dir) return null;
    dir = up(dir);
  }
  for (; ; dir = up(dir)) {
    const readme = dir ? `${dir}/${README}` : README;
    if (readme !== doc && known.has(readme)) return readme;
    if (!dir || dir === PRIVATE) return null;
  }
}
function addParents(g, known, written) {
  const docs = [...known].sort(), location = new Map(docs.map((d) => [d, locationParent(d, known)]));
  const parent = (d) => written.get(d)?.target ?? location.get(d);
  const cycle = () => {
    for (const start of docs) {
      const seen = [];
      let at = start;
      while (at !== null && !seen.includes(at)) {
        seen.push(at);
        at = parent(at);
      }
      if (at !== null) return seen.slice(seen.indexOf(at));
    }
    return null;
  };
  for (let round = cycle(); round; round = cycle()) {
    const drop = round.filter((d) => written.has(d)).sort()[0];
    g.findings.push(`${drop}: parent \`${written.get(drop).as}\` closes a cycle (${[...round, round[0]].join(" -> ")}); location parent used`);
    written.delete(drop);
  }
  for (const d of docs) if (parent(d)) g.edge(d, parent(d), "parent", { source: written.has(d) ? "frontmatter" : "location" });
}
var scalar = (front, name) => typeof front[name] === "string" ? front[name] : void 0;
function namedDoc(here, name, known) {
  const found = resolveDoc(here, name, known);
  if (found !== null || name.includes("/")) return found;
  const hits = [...known].filter((k) => path.posix.basename(k) === (name.endsWith(".md") ? name : `${name}.md`));
  return hits.length === 1 ? hits[0] : null;
}
function addRelations(g, doc, front, known) {
  const finding = (why) => {
    g.findings.push(`${doc}: ${why}`);
  };
  for (const rel of FIELD_RELATIONS) {
    const value = scalar(front, rel), target2 = value ? namedDoc(doc, value.split(/\s/)[0], known) : null;
    if (target2 !== null && target2 !== doc) g.edge(doc, target2, "relation", { rel });
  }
  const { relations } = front;
  if (typeof relations === "string") finding(`relations: must be a list of {type, to}, got \`${relations}\``);
  else
    for (const entry of relations ?? []) {
      const shown = typeof entry === "string" ? entry : `{${Object.entries(entry).map((kv) => kv.join(": ")).join(", ")}}`;
      if (typeof entry === "string" || Object.keys(entry).sort().join() !== "to,type" || !RELATION_TYPE.test(entry.type) || !entry.to) {
        finding(`relations entry \`${shown}\`: needs exactly \`type\` (lowercase word) and \`to\``);
      } else if (RELATION_RESERVED.has(entry.type)) finding(`relations type \`${entry.type}\` has its own field or edge; write it there`);
      else {
        const [to, anchor] = splitId(entry.to), target2 = resolveDoc(doc, to, known);
        if (target2 === null) finding(`relation ${entry.type} -> \`${entry.to}\`: no such doc`);
        else g.edge(doc, anchor ? `${target2}#${anchor}` : target2, "relation", { rel: entry.type });
      }
    }
  if (!("parent" in front)) return null;
  const as = scalar(front, "parent"), target = as === void 0 ? null : resolveDoc(doc, as, known);
  if (as === void 0) finding("parent: must be one doc path");
  else if (target === null) finding(`parent \`${as}\`: no such doc`);
  else if (target === doc) finding("parent is itself");
  else return { target, as };
  return null;
}
function citer(doc, sections, line) {
  const inner = sections.filter((s) => s.line < line && line <= s.end).at(-1);
  return inner ? `${doc}#${inner.id}` : doc;
}
function build(root, codeFlag) {
  const g = new Graph(root, codeRoot(root, codeFlag));
  const files = corpusDocs(root), rels = files.map((f) => relPosix(f, g.docs)), known = new Set(rels), docs = [...rels].sort();
  files.forEach((f, i) => g.texts.set(rels[i], lfText(f)));
  const parsed = new Map(
    docs.map((doc) => {
      const text = g.texts.get(doc), lines = linesOf(text), front = frontmatter(text);
      return [doc, { text, front, lines, sections: headings(lines).filter((h) => h.id !== null) }];
    })
  );
  for (const [doc, { text, front, lines, sections }] of parsed) {
    const measured = isoIn(JSON.stringify(front.measured ?? ""));
    g.node(doc, "doc", {
      date: measured ?? isoIn(
        headings(lines).map((h) => lines[h.line - 1]).join("\n")
      ),
      title: lines.slice(0, 30).find((l) => l.startsWith("# "))?.slice(2).trim(),
      kind: docKind(doc, text, scalar(front, "kind")) ?? void 0,
      status: scalar(front, "status"),
      one_line: scalar(front, "one_line"),
      bytes: fs.statSync(path.join(g.docs, doc)).size,
      lines: lineCount(text)
    });
    for (const { id, line, end } of sections) {
      if (g.nodes.has(`${doc}#${id}`)) continue;
      g.node(`${doc}#${id}`, "section", { doc, line, end, title: lines[line - 1].replace(/^[# ]+/, "").trim(), date: isoIn(lines[line - 1]) ?? measured });
      g.edge(`${doc}#${id}`, doc, "parent", { source: "section" });
    }
  }
  const rows = readLedger(docsPaths(root).ledger);
  addRequests(g, rows);
  addMarks(g, rows);
  const written = /* @__PURE__ */ new Map();
  for (const [doc, { text, front, sections }] of parsed) {
    const archived = isArchived(doc);
    const unfenced = prose(text, { spans: false }).split("\n");
    prose(text).split("\n").forEach((line, i) => {
      const at = { line: i + 1 };
      for (const id of archived ? [] : new Set([...unfenced[i].matchAll(REQ_ID)].map((m) => m[0]))) {
        if (g.nodes.has(id)) g.edge(citer(doc, sections, at.line), id, "cites", at);
        else g.findings.push(`${doc}:${at.line}: cites \`${id}\`: ${UNKNOWN_REQUEST}`);
      }
      for (const [, name, anchor = ""] of line.matchAll(DOC_LINK)) {
        const target = resolveDoc(doc, name, known);
        if (target === null) continue;
        const section = SECTION_ANCHOR.test(anchor) ? `${target}#${anchor}` : null;
        if (section && !g.nodes.has(section)) g.findings.push(`${doc}:${at.line}: link to \`${section}\`: no section ${anchor} there`);
        g.edge(doc, section && g.nodes.has(section) ? section : target, "link", at);
      }
    });
    text.split("\n").forEach((line, i) => {
      for (const [, name] of line.matchAll(MD_MENTION)) {
        const target = name.includes("/") ? resolveDoc(doc, name, known) : null;
        if (target !== null && target !== doc) g.edge(doc, target, "mention", { line: i + 1 });
      }
    });
    const parent = addRelations(g, doc, front, known);
    if (parent) written.set(doc, parent);
  }
  for (const n of g.ofType("request")) {
    const at = n.state === "open" ? g.nodes.get(n.at ?? "") : void 0;
    if (at && isArchived(at.doc ?? at.id)) Object.assign(n, { state: "closed", closed_by: "archived" });
  }
  addParents(g, known, written);
  files.forEach((file, i) => {
    const doc = rels[i], cited = citedIn(root, file, g.texts.get(doc));
    g.cited.set(doc, cited);
    for (const c of cited.citations) {
      const id = c.symbol === null ? c.path : `${c.path}#${c.symbol}`;
      g.codeNode(id);
      g.citations.set(g.edge(doc, id, "cites", { line: c.line }), citationKey({ doc, ...c }));
    }
  });
  for (const [doc, { text, sections }] of parsed) {
    for (const { line, target } of dataRefs(doc, text)) {
      g.node(target, "data", { date: nameDate(path.posix.basename(splitId(target)[0])) });
      g.edge(citer(doc, sections, line), target, "cites", { line });
    }
  }
  return g;
}
var citationKey = (c) => [c.doc, c.path, c.symbol ?? "", c.form].join("\0");
async function judge(g, docs) {
  const asked = new Map([...docs].map((d) => [d, g.cited.get(d)]));
  if (!asked.size || !fs.statSync(g.code, { throwIfNoEntry: false })?.isDirectory()) return;
  const rows = new Map((await resolve(g.root, g.code, asked, { symbols: g.symbols })).map((r) => [citationKey(r), r]));
  const dropped = /* @__PURE__ */ new Set();
  for (const [e, key] of g.citations) {
    if (!asked.has(e.from)) continue;
    const row = rows.get(key);
    if (row) Object.assign(e, filled({ state: row.state, detail: row.detail }));
    else dropped.add(e);
  }
  if (!dropped.size) return;
  const cited = new Set(g.edges.flatMap((e) => e.type === "cites" && !dropped.has(e) ? [e.to, splitId(e.to)[0]] : []));
  const dead = new Set([...dropped].flatMap((e) => [e.to, splitId(e.to)[0]]).filter((id) => !cited.has(id)));
  for (const id of dead) g.nodes.delete(id);
  g.keepEdges((e) => !dropped.has(e) && !(e.type === "parent" && dead.has(e.from)));
}
async function judgeData(g, edges) {
  const at = (id) => path.join(g.docs, splitId(id)[0]);
  const when = await changeTimes([...new Set(edges.flatMap((e) => [at(e.from), at(e.to)]))]);
  for (const e of edges) {
    const newer = changedAfter(at(e.from), at(e.to), when);
    e.state = newer === null ? "GONE" : newer ? "STALE" : "OK";
  }
}
async function judgeAll(g) {
  await Promise.all([
    judge(g, g.cited.keys()),
    judgeData(
      g,
      g.edges.filter((e) => g.is(e.to, "data"))
    )
  ]);
  for (const n of g.ofType("code")) await g.measure(n);
}
function lookup(g, name, cwd = process.cwd()) {
  if (g.nodes.has(name)) return name;
  const [head, anchor] = name.includes(".md#") ? splitId(name) : [name, ""], bare = head.replace(/^docs\//, ""), file = path.resolve(cwd, head);
  const real = fs.existsSync(file) ? [realPath(file)] : [];
  const ids = [head, bare, `${PRIVATE}/${bare}`, ...real.flatMap((f) => [relPosix(f, g.docs), relPosix(f, g.root)])].map((id) => anchor ? `${id}#${anchor}` : id);
  return ids.find((id) => g.nodes.has(id)) ?? null;
}
function short(g, id) {
  const bare = id.startsWith(`${PRIVATE}/`) ? id.slice(PRIVATE.length + 1) : id;
  return g.nodes.has(bare) ? id : bare;
}

// plugins/agent-pm-kit/lib/project-docs/items.ts
import path2 from "node:path";
var { PLAN, PRIVATE: PRIVATE2 } = DOCS_TABLE;
async function defaultBranch(code) {
  const listed = await git(code, ["for-each-ref", "--format=%(refname)%09%(symref)%09%(objectname)", "refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"]) ?? "";
  const refs = new Map(
    listed.split("\n").filter(Boolean).map((l) => l.split("	")).map(([ref, target, tip]) => [ref, { ref: (target || ref).replace(/^refs\/(?:heads|remotes)\//, ""), name: (target || ref).replace(/^refs\/(?:heads|remotes\/origin)\//, ""), tip }])
  );
  return refs.get("refs/remotes/origin/HEAD") ?? refs.get("refs/heads/main") ?? refs.get("refs/heads/master") ?? null;
}
var trunks = /* @__PURE__ */ new Map();
function trunkOf(code) {
  let trunk = trunks.get(code);
  if (!trunk) trunks.set(code, trunk = defaultBranch(code).then(async (b) => b && { ref: b.ref, commits: new Set((await git(code, ["rev-list", b.tip]) ?? "").split("\n").filter(Boolean)) }));
  return trunk;
}
async function landings(code, commits) {
  if (!commits.size) return /* @__PURE__ */ new Map();
  const shas = [...new Set(commits.values())];
  const [types, trunk] = await Promise.all([git(code, ["cat-file", "--batch-check=%(objecttype)"], shas.map((s) => `${s}^{commit}
`).join("")), trunkOf(code)]);
  const answers = (types ?? "").split("\n"), present = new Set(shas.filter((_, i) => answers[i] === "commit"));
  return new Map([...commits].flatMap(([node, sha]) => !present.has(sha) ? [[node, "gone"]] : trunk ? [[node, trunk.commits.has(sha) ? "landed" : "review"]] : []));
}
var states = /* @__PURE__ */ new WeakMap();
function loadState(g) {
  let state = states.get(g);
  if (!state) states.set(g, state = readState(g));
  return state;
}
async function readState(g) {
  const ledger = readLedger(docsPaths(g.root).ledger);
  const commits = commitsOf(ledger);
  const state = { ledger, commits, landings: await landings(g.code, commits) };
  const running = new Set(
    runningDispatches(ledger).flatMap((r) => dispatchNodes(r).slice(0, 1)).map((id) => lookup(g, id) ?? id)
  );
  for (const [id, landing] of state.landings) {
    const n = g.nodes.get(id);
    if (landing === "landed" && n?.type === "request" && n.state === "open" && !running.has(id)) Object.assign(n, { state: "closed", closed_by: commits.get(id) });
  }
  return state;
}
function items(g, state) {
  return new Map(
    g.ofType("section").flatMap((n) => {
      const landing = state.landings.get(n.id);
      if (n.item_state === void 0 && landing === void 0) return [];
      return [[n.id, n.item_state?.split(" ")[0] === "dropped" ? "dropped" : n.item_state !== void 0 || landing === "gone" ? "open" : landing]];
    })
  );
}
function planCandidates(g, state) {
  const docOf = (name) => {
    const id = lookup(g, name);
    return id === null ? lookup(g, splitId(name)[0]) ?? splitId(name)[0] : g.nodes.get(id).doc ?? id;
  };
  const isLive = (doc) => g.is(doc, "doc") && !isArchived(doc) && g.nodes.get(doc).status !== "superseded";
  const busy = new Set(
    [
      ...runningDispatches(state.ledger).flatMap(dispatchNodes).map(docOf),
      ...g.ofType("request").filter((n) => n.state === "open" && n.at).map((n) => docOf(n.at)),
      ...[...items(g, state)].filter(([, s]) => s === "open" || s === "review").map(([id]) => g.nodes.get(id).doc)
    ].filter(isLive)
  );
  for (const doc of busy) {
    for (const e of g.out(doc)) if (e.type === "parent" && g.is(e.to, "doc")) busy.add(e.to);
    if (!isLive(doc)) continue;
    for (let dir = path2.posix.dirname(doc); dir !== "." && dir !== PRIVATE2; dir = path2.posix.dirname(dir)) if (g.nodes.has(`${dir}/README.md`)) busy.add(`${dir}/README.md`);
  }
  return g.ofType("doc").filter(({ id, kind, status }) => kind === "plan" && (status === void 0 || status === "live") && id.startsWith(`${PLAN}/`) && !id.split("/").slice(0, -1).includes(EVIDENCE_DIR) && !busy.has(id)).map((n) => n.id).sort();
}

export {
  UNKNOWN_REQUEST,
  linesOf,
  lfText,
  splitId,
  headings,
  ITEM_MARK_TYPES,
  newestFirst,
  build,
  judge,
  judgeData,
  judgeAll,
  lookup,
  short,
  defaultBranch,
  trunkOf,
  loadState,
  items,
  planCandidates
};
//# sourceMappingURL=chunk-7Z2Y7XLG.mjs.map
