// SPDX-License-Identifier: MIT
// The docs as a graph: nodes (doc, section, code, request, data) and typed edges, built from the corpus and the ledger. What each node and edge means: graph-tool.ts HELP.
import fs from "node:fs";
import path from "node:path";
import { docsPaths, DOCS_TABLE, realPath } from "../paths.ts";
import { changedAfter, changeTimes, dataRefs } from "./data.ts";
import { citedIn, resolve, Symbols, type Cited, type Row } from "./links.ts";
import { codeRoot, corpusDocs, DATE, docKind, FIELD_RELATIONS, frontmatter, isArchived, ISO_DATE, MD_MENTION, prose, readLedger, RELATION_RESERVED, RELATION_TYPE, relPosix, REQ_ID, resolveDoc, SECTION_HEAD, SECTION_ID_BODY, type Front, type LedgerRow } from "./project.ts";

const { PRIVATE } = DOCS_TABLE;
const README = "README.md";
const SCHEMA = 1;
export const UNKNOWN_REQUEST = "no such request in the ledger"; // tail of the finding for a cited `req:<n>` the ledger lacks
const HEADING = /^(#{1,6})\s/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const DOC_LINK = /(?<!!)\[[^\]\n]*\]\(([^)\s#]+\.md)(?:#([^)\s]*))?\)/g;
const SECTION_ANCHOR = new RegExp(`^${SECTION_ID_BODY}$`);

export type Decision = { key: string; ts?: string; record: string };
export type Node = {
  id: string;
  type: "doc" | "section" | "code" | "request" | "data";
  title?: string;
  kind?: string;
  status?: string;
  one_line?: string;
  date?: string; // doc, section, data: when its content is from, as written in it; absent: undated
  bytes?: number; // doc
  lines?: number; // doc, code file
  doc?: string;
  line?: number;
  end?: number; // section; line and end: code symbol too
  item_state?: string;
  item_state_at?: string;
  away?: { date: unknown; text: string }[];
  text?: string;
  texts?: { ts: unknown; text: string }[];
  ts?: string;
  msgs?: string[];
  at?: string;
  state?: string;
  closed_by?: string;
  reason?: string;
  into?: string | string[];
  decisions?: Decision[];
  decided?: Decision; // request
};
export type Edge = { from: string; to: string; type: "parent" | "link" | "mention" | "relation" | "cites" | "folded"; line?: number; rel?: string; source?: string; state?: string; detail?: Row["detail"] };

const isEmpty = (v: unknown): boolean => v === undefined || v === null || v === "" || (typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length);
const filled = <T extends object>(attrs: T): T => Object.fromEntries(Object.entries(attrs).filter(([, v]) => !isEmpty(v))) as T;
const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};
/** Lines of a \n text; the end of the last line starts no further one. */
export const linesOf = (text: string): string[] => (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
const lineCount = (text: string): number => (text ? linesOf(text).length : 0);
export const lfText = (file: string): string => fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n");

export class Graph {
  readonly nodes = new Map<string, Node>();
  readonly findings: string[] = [];
  readonly texts = new Map<string, string>(); // doc -> its \n text
  readonly symbols: Symbols;
  readonly docs: string;
  edges: Edge[] = [];
  /** Code edge -> its citation's key in cited: what judge() needs to find the edge's row. */
  readonly citations = new Map<Edge, string>();
  readonly cited = new Map<string, Cited>();
  #index: { out: Map<string, Edge[]>; in: Map<string, Edge[]> } | null = null;
  readonly root: string;
  readonly code: string;
  constructor(root: string, code: string) {
    [this.root, this.code] = [root, code];
    this.docs = docsPaths(root).docs;
    this.symbols = new Symbols(code);
  }

  node(id: string, type: Node["type"], attrs: Partial<Node> = {}): Node {
    let n = this.nodes.get(id);
    if (!n) this.nodes.set(id, (n = { id, type }));
    return Object.assign(n, filled(attrs));
  }
  edge(from: string, to: string, type: Edge["type"], attrs: Partial<Edge> = {}): Edge {
    const e: Edge = { from, to, type, ...filled(attrs) };
    this.edges.push(e);
    this.#index = null;
    return e;
  }
  keepEdges(keep: (e: Edge) => boolean): void {
    this.edges = this.edges.filter(keep);
    this.#index = null;
  }
  #ends(): { out: Map<string, Edge[]>; in: Map<string, Edge[]> } {
    if (!this.#index) {
      this.#index = { out: new Map(), in: new Map() };
      for (const e of this.edges) {
        push(this.#index.out, e.from, e);
        push(this.#index.in, e.to, e);
      }
    }
    return this.#index;
  }
  out(id: string): readonly Edge[] {
    return this.#ends().out.get(id) ?? [];
  }
  in(id: string): readonly Edge[] {
    return this.#ends().in.get(id) ?? [];
  }
  ofType(type: Node["type"]): Node[] {
    return [...this.nodes.values()].filter((n) => n.type === type);
  }
  is(id: unknown, type: Node["type"]): id is string {
    return typeof id === "string" && this.nodes.get(id)?.type === type;
  }

  /** The code node of `path` or `path#Symbol`, a symbol's with its parent edge to the file. */
  codeNode(id: string): Node {
    const [file, symbol] = splitId(id);
    this.node(file, "code");
    if (symbol && !this.nodes.has(id)) this.edge(id, file, "parent", { source: "file" });
    return this.node(id, "code");
  }
  /** Fills what a code node's line shows, read from the code: a symbol's span, a file's line count. */
  async measure(n: Node): Promise<void> {
    const [file, symbol] = splitId(n.id),
      at = path.join(this.code, file);
    if (symbol) {
      const span = await this.symbols.span(file, symbol);
      if (span) [n.line, n.end] = span;
    } else if (fs.statSync(at, { throwIfNoEntry: false })?.isFile()) n.lines = lineCount(lfText(at));
  }

  toJSON(): object {
    return { schema: SCHEMA, nodes: [...this.nodes.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), edges: this.edges, findings: this.findings };
  }
}

/** A node id -> its file or doc, and what follows the first `#` ("" without one). */
export const splitId = (id: string): [file: string, anchor: string] => {
  const i = id.indexOf("#");
  return i < 0 ? [id, ""] : [id.slice(0, i), id.slice(i + 1)];
};

// --- headings ---

/** Headings outside fenced blocks, each up to the line before the next one of its level or higher. line, end: 1-based; id: its section id. */
export function headings(lines: readonly string[]): { line: number; end: number; level: number; id: string | null }[] {
  const found: { line: number; end: number; level: number; id: string | null }[] = [];
  let fenced = false;
  lines.forEach((text, i) => {
    if (FENCE.test(text)) fenced = !fenced;
    const m = fenced ? null : HEADING.exec(text);
    if (m) found.push({ line: i + 1, end: lines.length, level: m[1]!.length, id: SECTION_HEAD.exec(text)?.groups!.id ?? null });
  });
  found.forEach((h, i) => {
    h.end = (found.slice(i + 1).find((n) => n.level <= h.level)?.line ?? lines.length + 1) - 1;
  });
  return found;
}

// --- content dates ---
// Written in the content only: a commit or file date is shared by every doc of a bulk move.

const newest = (dates: readonly string[]): string | undefined => [...dates].sort().at(-1);
const isoIn = (text: string): string | undefined => newest(text.match(ISO_DATE) ?? []);
const NAME_DATE = new RegExp(`(?<!\\d)(?:${DATE}|20\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01]))(?!\\d)`, "g");
const nameDate = (name: string): string | undefined => newest((name.match(NAME_DATE) ?? []).map((d) => (d.includes("-") ? d : `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`)));

// --- the ledger's part ---

/** Node types a ledger mark row may name. */
export const ITEM_MARK_TYPES: Readonly<Record<string, readonly Node["type"][]>> = { state: ["section", "request"], away: ["doc", "section", "request"] };

/** Item state and away markers. The ledger is their only home: a `State:` line or `! AWAY` text in a doc is prose. A row that names no node of a fitting type is skipped. */
function addMarks(g: Graph, rows: readonly LedgerRow[]): void {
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

const union = (a: readonly string[] | undefined, b: readonly string[] | undefined): string[] => [...new Set([...(a ?? []), ...(b ?? [])])];

/** Newest first; of one time, the later recorded first. */
export const newestFirst = (decisions: readonly Decision[]): Decision[] => [...decisions].reverse().sort((a, b) => ((a.ts ?? "") < (b.ts ?? "") ? 1 : (a.ts ?? "") > (b.ts ?? "") ? -1 : 0));

/** Request nodes from `req` rows, the messages and decisions of `msg` rows, and what `close` rows ended: a fold (`into` one), a split (`into` its parts) or an outcome without a doc or a landing. */
function addRequests(g: Graph, rows: readonly LedgerRow[]): void {
  for (const row of rows) {
    if (row.t !== "req" || typeof row.id !== "string") continue;
    const known = g.nodes.get(row.id);
    if (!known) g.node(row.id, "request", { text: row.text, title: typeof row.title === "string" ? row.title : undefined, ts: typeof row.ts === "string" ? row.ts : undefined, msgs: row.msg ? [row.msg] : undefined, at: row.at ? (lookup(g, row.at) ?? row.at) : undefined, state: "open" });
    else if (known.type === "request") {
      if (typeof row.text === "string") {
        // a reword: the last text wins, the earlier ones are kept
        if (known.text !== undefined && known.text !== row.text) known.texts = [...(known.texts ?? []), { ts: row.ts, text: known.text }];
        known.text = row.text;
      }
      if (typeof row.title === "string") known.title = row.title;
    }
  }
  for (const row of rows) {
    if (row.t === "msg" && typeof row.key === "string") {
      for (const id of row.reqs ?? []) if (g.is(id, "request")) g.node(id, "request", { msgs: union(g.nodes.get(id)!.msgs, [row.key]) });
      for (const [id, record] of Object.entries<string>(row.records ?? {})) if (g.is(id, "request")) (g.nodes.get(id)!.decisions ??= []).push({ key: row.key, ts: row.ts, record });
    }
    if (row.t !== "close" || !g.is(row.node, "request")) continue;
    const close = (closed_by: string): Node => g.node(row.node, "request", { state: "closed", closed_by, reason: row.reason, into: row.into });
    if (Array.isArray(row.into) && row.into.length && row.into.every((p) => g.is(p, "request"))) {
      close("split");
      for (const part of row.into) g.edge(part, row.node, "parent", { source: "split" });
    } else if (g.is(row.into, "request")) {
      // closed again even when it was closed already
      close("fold");
      g.edge(row.node, row.into, "folded");
    } else if (g.nodes.get(row.node)!.state === "open") g.node(row.node, "request", { state: "closed", closed_by: "close", reason: row.reason });
  }
  const requests = g.ofType("request");
  for (const n of requests) {
    if (typeof n.into !== "string") continue;
    const target = g.nodes.get(n.into)!; // a duplicate's messages and decisions move to the request it folded into
    target.msgs = union(target.msgs, n.msgs);
    target.decisions = [...(target.decisions ?? []), ...(n.decisions ?? [])];
  }
  for (const e of g.edges) {
    if (e.source !== "split") continue; // a part takes its source's messages; decisions stay on the source, where the landed work is
    const part = g.nodes.get(e.from)!;
    part.msgs = union(part.msgs, g.nodes.get(e.to)!.msgs);
  }
  for (const n of requests) {
    // after the folds: a moved decision can be the latest
    if (!n.msgs?.length) delete n.msgs;
    if (n.decisions?.length) n.decided = n.decisions.reduce((last, d) => ((d.ts ?? "") >= (last.ts ?? "") ? d : last));
  }
}

// --- the hierarchy ---

/** Nearest README.md at or above the doc's directory (above it for a README); never across the docs/.agent boundary. */
function locationParent(doc: string, known: ReadonlySet<string>): string | null {
  const up = (d: string): string => (d.includes("/") ? path.posix.dirname(d) : "");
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

/** Parent edges: by location, a written `parent:` on top. One that closes a cycle is dropped (finding), and its doc falls back to its location. */
function addParents(g: Graph, known: ReadonlySet<string>, written: Map<string, { target: string; as: string }>): void {
  const docs = [...known].sort(),
    location = new Map(docs.map((d) => [d, locationParent(d, known)]));
  const parent = (d: string): string | null => written.get(d)?.target ?? location.get(d)!;
  const cycle = (): string[] | null => {
    for (const start of docs) {
      const seen: string[] = [];
      let at: string | null = start;
      while (at !== null && !seen.includes(at)) {
        seen.push(at);
        at = parent(at);
      }
      if (at !== null) return seen.slice(seen.indexOf(at));
    }
    return null;
  };
  for (let round = cycle(); round; round = cycle()) {
    const drop = round.filter((d) => written.has(d)).sort()[0]!; // locations only go up: every cycle holds a written one
    g.findings.push(`${drop}: parent \`${written.get(drop)!.as}\` closes a cycle (${[...round, round[0]].join(" -> ")}); location parent used`);
    written.delete(drop);
  }
  for (const d of docs) if (parent(d)) g.edge(d, parent(d)!, "parent", { source: written.has(d) ? "frontmatter" : "location" });
}

// --- the docs' part ---

const scalar = (front: Front, name: string): string | undefined => (typeof front[name] === "string" ? front[name] : undefined);

/** A doc a frontmatter field names: a path, or a bare name (`.md` optional) only one doc has. */
function namedDoc(here: string, name: string, known: ReadonlySet<string>): string | null {
  const found = resolveDoc(here, name, known);
  if (found !== null || name.includes("/")) return found;
  const hits = [...known].filter((k) => path.posix.basename(k) === (name.endsWith(".md") ? name : `${name}.md`));
  return hits.length === 1 ? hits[0]! : null;
}

/** Edges of the frontmatter; -> the doc a valid `parent:` names. */
function addRelations(g: Graph, doc: string, front: Front, known: ReadonlySet<string>): { target: string; as: string } | null {
  const finding = (why: string): void => {
    g.findings.push(`${doc}: ${why}`);
  };
  for (const rel of FIELD_RELATIONS) {
    const value = scalar(front, rel),
      target = value ? namedDoc(doc, value.split(/\s/)[0]!, known) : null;
    if (target !== null && target !== doc) g.edge(doc, target, "relation", { rel });
  }
  const { relations } = front;
  if (typeof relations === "string") finding(`relations: must be a list of {type, to}, got \`${relations}\``);
  else
    for (const entry of relations ?? []) {
      const shown =
        typeof entry === "string"
          ? entry
          : `{${Object.entries(entry)
              .map((kv) => kv.join(": "))
              .join(", ")}}`;
      if (typeof entry === "string" || Object.keys(entry).sort().join() !== "to,type" || !RELATION_TYPE.test(entry.type!) || !entry.to) {
        finding(`relations entry \`${shown}\`: needs exactly \`type\` (lowercase word) and \`to\``);
      } else if (RELATION_RESERVED.has(entry.type!)) finding(`relations type \`${entry.type}\` has its own field or edge; write it there`);
      else {
        const [to, anchor] = splitId(entry.to),
          target = resolveDoc(doc, to, known);
        if (target === null) finding(`relation ${entry.type} -> \`${entry.to}\`: no such doc`);
        else g.edge(doc, anchor ? `${target}#${anchor}` : target, "relation", { rel: entry.type! });
      }
    }
  if (!("parent" in front)) return null;
  const as = scalar(front, "parent"),
    target = as === undefined ? null : resolveDoc(doc, as, known);
  if (as === undefined) finding("parent: must be one doc path");
  else if (target === null) finding(`parent \`${as}\`: no such doc`);
  else if (target === doc) finding("parent is itself");
  else return { target, as };
  return null;
}

/** Id of the innermost id'd section around a line, else the doc: what cites. A heading line is not inside its own section. */
function citer(doc: string, sections: readonly { line: number; end: number; id: string | null }[], line: number): string {
  const inner = sections.filter((s) => s.line < line && line <= s.end).at(-1);
  return inner ? `${doc}#${inner.id}` : doc;
}

/** The whole graph, citations unjudged: no `state` on `cites` edges until judge() and judgeData(). codeFlag: --code-root. */
export function build(root: string, codeFlag?: string): Graph {
  const g = new Graph(root, codeRoot(root, codeFlag));
  const files = corpusDocs(root),
    rels = files.map((f) => relPosix(f, g.docs)),
    known = new Set(rels),
    docs = [...rels].sort();
  files.forEach((f, i) => g.texts.set(rels[i]!, lfText(f)));
  const parsed = new Map(
    docs.map((doc) => {
      const text = g.texts.get(doc)!,
        lines = linesOf(text),
        front = frontmatter(text);
      return [doc, { text, front, lines, sections: headings(lines).filter((h) => h.id !== null) }];
    }),
  );

  for (const [doc, { text, front, lines, sections }] of parsed) {
    const measured = isoIn(JSON.stringify(front.measured ?? ""));
    g.node(doc, "doc", {
      date:
        measured ??
        isoIn(
          headings(lines)
            .map((h) => lines[h.line - 1]!)
            .join("\n"),
        ),
      title: lines
        .slice(0, 30)
        .find((l) => l.startsWith("# "))
        ?.slice(2)
        .trim(),
      kind: docKind(doc, text, scalar(front, "kind")) ?? undefined,
      status: scalar(front, "status"),
      one_line: scalar(front, "one_line"),
      bytes: fs.statSync(path.join(g.docs, doc)).size,
      lines: lineCount(text),
    } as Partial<Node>);
    for (const { id, line, end } of sections) {
      if (g.nodes.has(`${doc}#${id}`)) continue; // a duplicate id is drift's finding; the first one is the anchor
      g.node(`${doc}#${id}`, "section", { doc, line, end, title: lines[line - 1]!.replace(/^[# ]+/, "").trim(), date: isoIn(lines[line - 1]!) ?? measured });
      g.edge(`${doc}#${id}`, doc, "parent", { source: "section" });
    }
  }
  const rows = readLedger(docsPaths(root).ledger);
  addRequests(g, rows);
  addMarks(g, rows);

  const written = new Map<string, { target: string; as: string }>();
  for (const [doc, { text, front, sections }] of parsed) {
    const archived = isArchived(doc); // history: what it cites makes no edge and no finding
    const unfenced = prose(text, { spans: false }).split("\n"); // ids are written in backticks: only fences are examples
    prose(text)
      .split("\n")
      .forEach((line, i) => {
        const at = { line: i + 1 };
        for (const id of archived ? [] : new Set([...unfenced[i]!.matchAll(REQ_ID)].map((m) => m[0]))) {
          if (g.nodes.has(id)) g.edge(citer(doc, sections, at.line), id, "cites", at);
          else g.findings.push(`${doc}:${at.line}: cites \`${id}\`: ${UNKNOWN_REQUEST}`);
        }
        for (const [, name, anchor = ""] of line.matchAll(DOC_LINK)) {
          const target = resolveDoc(doc, name!, known);
          if (target === null) continue; // a missing doc is drift's `dangling`; outside the corpus: no node
          const section = SECTION_ANCHOR.test(anchor) ? `${target}#${anchor}` : null;
          if (section && !g.nodes.has(section)) g.findings.push(`${doc}:${at.line}: link to \`${section}\`: no section ${anchor} there`);
          g.edge(doc, section && g.nodes.has(section) ? section : target, "link", at);
        }
      });
    text.split("\n").forEach((line, i) => {
      for (const [, name] of line.matchAll(MD_MENTION)) {
        const target = name!.includes("/") ? resolveDoc(doc, name!, known) : null;
        if (target !== null && target !== doc) g.edge(doc, target, "mention", { line: i + 1 });
      }
    });
    const parent = addRelations(g, doc, front, known);
    if (parent) written.set(doc, parent);
  }
  for (const n of g.ofType("request")) {
    // archiving a plan finishes it, and the requests anchored there; a ledger close wins
    const at = n.state === "open" ? g.nodes.get(n.at ?? "") : undefined;
    if (at && isArchived(at.doc ?? at.id)) Object.assign(n, { state: "closed", closed_by: "archived" });
  }
  addParents(g, known, written);

  files.forEach((file, i) => {
    const doc = rels[i]!,
      cited = citedIn(root, file, g.texts.get(doc)!);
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

// --- citation states ---

const citationKey = (c: Pick<Row, "doc" | "path" | "symbol" | "form">): string => [c.doc, c.path, c.symbol ?? "", c.form].join("\0");

/** Resolves the code citations of docs against git and the language backends: `state` and `detail` on their edges. A citation the resolver leaves out (under an external root, a mention of a path never built) goes, with a code node nothing else cites. */
export async function judge(g: Graph, docs: Iterable<string>): Promise<void> {
  const asked = new Map([...docs].map((d) => [d, g.cited.get(d)!]));
  if (!asked.size || !fs.statSync(g.code, { throwIfNoEntry: false })?.isDirectory()) return;
  const rows = new Map((await resolve(g.root, g.code, asked, { symbols: g.symbols })).map((r) => [citationKey(r), r]));
  const dropped = new Set<Edge>();
  for (const [e, key] of g.citations) {
    if (!asked.has(e.from)) continue;
    const row = rows.get(key);
    if (row) Object.assign(e, filled({ state: row.state, detail: row.detail }));
    else dropped.add(e);
  }
  if (!dropped.size) return;
  const cited = new Set(g.edges.flatMap((e) => (e.type === "cites" && !dropped.has(e) ? [e.to, splitId(e.to)[0]] : [])));
  const dead = new Set([...dropped].flatMap((e) => [e.to, splitId(e.to)[0]]).filter((id) => !cited.has(id)));
  for (const id of dead) g.nodes.delete(id);
  g.keepEdges((e) => !dropped.has(e) && !(e.type === "parent" && dead.has(e.from)));
}

/** `state` of the given edges to data files: STALE = the data changed after the doc, GONE = missing. */
export async function judgeData(g: Graph, edges: readonly Edge[]): Promise<void> {
  const at = (id: string): string => path.join(g.docs, splitId(id)[0]);
  const when = await changeTimes([...new Set(edges.flatMap((e) => [at(e.from), at(e.to)]))]);
  for (const e of edges) {
    const newer = changedAfter(at(e.from), at(e.to), when);
    e.state = newer === null ? "GONE" : newer ? "STALE" : "OK";
  }
}

/** Every citation judged and every code node measured: what `json` prints. */
export async function judgeAll(g: Graph): Promise<void> {
  await Promise.all([
    judge(g, g.cited.keys()),
    judgeData(
      g,
      g.edges.filter((e) => g.is(e.to, "data")),
    ),
  ]);
  for (const n of g.ofType("code")) await g.measure(n);
}

// --- names ---

/** NODE argument -> node id: the id as printed (with or without `.agent/`), `docs/`-prefixed, a file path from cwd, or `doc#Section`; null when no node matches. */
export function lookup(g: Graph, name: string, cwd = process.cwd()): string | null {
  if (g.nodes.has(name)) return name;
  const [head, anchor] = name.includes(".md#") ? splitId(name) : [name, ""],
    bare = head.replace(/^docs\//, ""),
    file = path.resolve(cwd, head);
  const real = fs.existsSync(file) ? [realPath(file)] : [];
  const ids = [head, bare, `${PRIVATE}/${bare}`, ...real.flatMap((f) => [relPosix(f, g.docs), relPosix(f, g.root)])].map((id) => (anchor ? `${id}#${anchor}` : id));
  return ids.find((id) => g.nodes.has(id)) ?? null;
}

/** `.agent/x` -> `x` when no public node has that id. */
export function short(g: Graph, id: string): string {
  const bare = id.startsWith(`${PRIVATE}/`) ? id.slice(PRIVATE.length + 1) : id;
  return g.nodes.has(bare) ? id : bare;
}
