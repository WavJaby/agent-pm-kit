// SPDX-License-Identifier: MIT
// Doc -> code citations resolved against git and the language backends: the one resolver for a cited path's fate (entry: skills/project-docs/tools/docs_links.mjs).
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE, realPath } from "../paths.ts";
import { runCli, say, UsageError } from "./cli.ts";
import { codeCitations, codeRoot, corpusDocs, externalRoots, FRONTMATTER, frontmatter, git, instructionFiles, isArchived, isOwn, ownRoots, readDoc, Refusal, relPosix, requireRoot, writeDoc, type Citation } from "./project.ts";
import { backendFor, MODULE, type Sym } from "./lang/index.ts";

const HELP = `usage: docs_links.mjs [--code-root DIR] (check [--since BASE] [--json] [--all] [DOC ...] | affirm [--at REV] DOC)

Resolve doc -> code citations against git: OK, CHANGED, GONE, MOVED, UNRESOLVED.

A doc cites code as \`[label](path#Symbol)\` / \`[label](path)\` (declared) or a backticked \`src/a.c\` (mention). Each citation resolves to one state:

  OK          path exists (symbol found when one is named), unchanged since the baseline
  CHANGED     path changed since the baseline: the doc's \`code_at\`, else \`--since BASE\`; no baseline -> never CHANGED
  GONE        path absent, deleted in HEAD's history (commit + date) or in the work tree
  MOVED       path absent, git saw a rename in the deleting commit (new path)
  UNRESOLVED  symbol not found by a language backend; source does not parse; declared link to a path never in history; \`code_at\` not a commit
  LINE        \`path#12\`: line citation, refused -- cite \`path#Symbol\`

A mention whose path never existed is silent (a plan names files not yet built). A cited path absent from the code root but present under a root declared in docs/.agent/.external-roots is outside this check: no row.

\`code_at: <sha>\` (frontmatter) = the code commit the doc was last reviewed against. \`affirm DOC\` sets it to HEAD (or \`--at REV\`) only when every citation then resolves OK and no cited path has uncommitted changes: a doc is never ahead of the code it describes.

\`check --since BASE\` (a worker's done step): only citations of paths changed in BASE..work tree; exit 0 when none needs attention.

Reads: git history of the code root, docs/ frontmatter, docs/.agent/.external-roots
Default: read-only

  check            resolve citations; exit 1 when any is not OK
    DOC            path, docs-relative or root-relative; checked whatever its status. Default: every live doc (not under archive/, status not done or superseded) and the project instruction files (root CLAUDE.md / AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md; not the generated .claude/CLAUDE.md)
    --since BASE   only paths changed in BASE..work tree; BASE is also the baseline of docs without code_at
    --json         every row as JSON
    --all          print OK rows too
  affirm           set the doc's code_at after review
    --at REV       commit to record (default: HEAD); must be in HEAD's history
  --code-root DIR  code checkout the docs cite; default: the first line of docs/${DOCS_TABLE.CODE_ROOT}, else the project root
`;

export const STATES = ["OK", "CHANGED", "GONE", "MOVED", "UNRESOLVED", "LINE"] as const;
/** Where a path went. sha: `worktree` when HEAD still has it; new: the rename's target. */
type Fate = { sha: string; date: string | null; new?: string };
export type Row = { doc: string; path: string; symbol: string | null; form: Citation["form"]; line: number; state: (typeof STATES)[number]; detail: Partial<Fate> & { reason?: string; since?: string } };
export type Cited = { citations: Citation[]; codeAt: string | null };

// --- docs side ---

const CLOSED_STATUS = ["done", "superseded"]; // first word of `status:`; superseded is the skill's own, done what plan corpora write
const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
const textOf = (file: string): string => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
/** A scalar field; "" when absent or written as a list. */
const scalar = (text: string, name: string): string => {
  const v = frontmatter(text)[name];
  return typeof v === "string" ? v : "";
};
/** Docs-relative; null for a file outside docs/. */
const inDocs = (root: string, file: string): string | null => {
  const rel = relPosix(file, path.join(root, "docs"));
  return rel.startsWith("../") || path.isAbsolute(rel) ? null : rel;
};
/** The name of a doc in rows: docs-relative, an instruction file root-relative. */
const label = (root: string, file: string): string => inDocs(root, file) ?? relPosix(file, root);

function isLive(root: string, file: string): boolean {
  const rel = inDocs(root, file);
  return !(rel !== null && isArchived(rel)) && !CLOSED_STATUS.includes(scalar(textOf(file), "status").split(/\s/)[0]!.replace(/,+$/, "").toLowerCase());
}
const defaultDocs = (root: string): string[] => [...corpusDocs(root), ...instructionFiles(root)].filter((f) => isLive(root, f));

function namedDoc(root: string, name: string): string {
  const file = [process.cwd(), path.join(root, "docs"), root].map((base) => path.resolve(base, name)).find(isFile);
  if (file === undefined) throw new Refusal(`no such document: ${name}`);
  return realPath(file);
}

/** The code citations and baseline of a doc's text. A link to a file beside the doc (corpus data, an image) is no code. */
export function citedIn(root: string, file: string, text: string): Cited {
  const beside = inDocs(root, file) !== null;
  return { citations: codeCitations(text, (target) => beside && isFile(path.join(path.dirname(file), target))), codeAt: scalar(text, "code_at") || null };
}
/** label -> citedIn. */
const load = (root: string, files: readonly string[]): Map<string, Cited> => new Map(files.map((file) => [label(root, file), citedIn(root, file, textOf(file))]));

// --- code side ---

const lines = (out: string | null): string[] => (out ?? "").split("\n").filter(Boolean);
/** The path and every directory above it: a cited directory stands for what it holds. */
const withDirs = (file: string): string[] => file.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

/** The paths that differ between base and the work tree, themselves or below, untracked included; null: base is no commit. */
async function changedSince(code: string, base: string, paths: readonly string[]): Promise<Set<string> | null> {
  if (!paths.length) return new Set();
  // Whole-tree name lists, filtered here: no pathspec on argv, which has a length cap. `^{commit}` fails the diff where base is no commit.
  const [diff, untracked] = await Promise.all([git(code, ["diff", "--relative", "--name-only", `${base}^{commit}`]), git(code, ["ls-files", "--others", "--exclude-standard"])]);
  if (diff === null) return null;
  const names = new Set([...lines(diff), ...lines(untracked)].flatMap(withDirs));
  return new Set(paths.filter((p) => names.has(p)));
}

/** Absent path -> its newest deleting commit in HEAD's history, with the rename's target. Two batched git calls, never one per path: a pathspec-limited `log` finds the commits cheaply but reads a rename out of the pathspec as a deletion, so `show -M` reads those commits again, unlimited.
 * Measured on a 4k-commit repo: unlimited `log -M` 4.1 s, pathspec log 0.8 s. HEAD, not --all: a deletion on an unmerged branch says nothing about this tree. */
async function removed(code: string, names: readonly string[]): Promise<Map<string, Fate>> {
  const found = new Map<string, Fate>();
  if (!names.length) return found;
  const inHead = new Set(lines(await git(code, ["ls-tree", "-r", "--name-only", "HEAD"])).flatMap(withDirs));
  for (const n of names) if (inHead.has(n)) found.set(n, { sha: "worktree", date: null });
  const asked = new Set(names.filter((n) => !found.has(n)));
  if (!asked.size) return found;
  const log = await git(code, ["log", "--relative", "--no-renames", "--diff-filter=D", "--name-status", "--format=%x01%h %as", "--stdin"], `HEAD\n--\n${[...asked].sort().join("\n")}\n`); // stdin: no argv length cap
  let sha = "",
    date = "";
  for (const line of lines(log)) {
    if (line.startsWith("\x01")) [sha, date] = line.slice(1).split(" ") as [string, string];
    else if (line.startsWith("D\t")) for (const n of withDirs(line.slice(2))) if (asked.has(n) && !found.has(n)) found.set(n, { sha, date }); // newest first
  }
  const shas = [...new Set([...found.values()].map((f) => f.sha))].filter((s) => s !== "worktree").sort();
  for (const line of lines(shas.length ? await git(code, ["show", "--relative", "-M", "--name-status", "--format=%x01%h", ...shas]) : null)) {
    if (line.startsWith("\x01")) sha = line.slice(1);
    else if (line.startsWith("R")) {
      const [, old, now] = line.split("\t"),
        fate = found.get(old!);
      if (fate?.sha === sha) fate.new = now!;
    }
  }
  return found;
}

const GROUP = /<[^<>]*>|\([^()]*\)|\[[^[\]]*\]/g; // generic arguments, parameters, a cfg or redeclaration tag

/** What a symbol key's member name sits in: the part before its last dot outside brackets (`K.run(int,String...)` -> `K`, `Foo<u32>.new` -> `Foo<u32>`); "" at top level. */
function owner(key: string): string {
  let depth = 0,
    cut = 0;
  for (let i = 0; i < key.length; i++) {
    const c = key[i]!;
    if ("(<[".includes(c)) depth++;
    else if (c === ")" || c === "]" || (c === ">" && key[i - 1] !== "-"))
      depth--; // `->` closes nothing
    else if (c === "." && depth === 0) cut = i;
  }
  return key.slice(0, cut);
}

/** Characters a and b share: their longest common run, then the same on each side of it (Ratcliff / Obershelp). */
function shared(a: string, b: string): number {
  let size = 0,
    atA = 0,
    atB = 0,
    above: number[] = [];
  for (let i = 0; i < a.length; i++) {
    const row: number[] = [];
    for (let j = 0; j < b.length; j++) {
      if (a[i] !== b[j]) continue;
      const run = (row[j] = (above[j - 1] ?? 0) + 1);
      if (run > size) [size, atA, atB] = [run, i - run + 1, j - run + 1];
    }
    above = row;
  }
  return size && size + shared(a.slice(0, atA), b.slice(0, atB)) + shared(a.slice(atA + size), b.slice(atB + size));
}

const CLOSE = 0.6,
  CLOSEST = 3; // difflib.get_close_matches' own defaults, which the graph's did-you-mean uses too
/** The names most like word, best first. */
export function closest(word: string, names: Iterable<string>): string[] {
  const like = (n: string, common: number): number => (2 * common) / (n.length + word.length || 1);
  return [...names]
    .filter((n) => like(n, Math.min(n.length, word.length)) >= CLOSE)
    .map((n) => ({ n, score: like(n, shared(n, word)) }))
    .filter(({ score }) => score >= CLOSE)
    .sort((x, y) => y.score - x.score || (x.n < y.n ? 1 : -1))
    .slice(0, CLOSEST)
    .map(({ n }) => n);
}

/** The symbols of cited files, each file parsed once: what citation states and the graph's intake share. */
export class Symbols {
  readonly #code: string;
  readonly #tables = new Map<string, Promise<Map<string, Sym> | string | null>>();
  constructor(code: string) {
    this.#code = code;
  }

  /** Qualified name -> symbol, the module left out; a string: why its symbols cannot resolve; null: no language owns it, or no file. */
  table(file: string): Promise<Map<string, Sym> | string | null> {
    let table = this.#tables.get(file);
    if (!table) this.#tables.set(file, (table = this.#read(path.join(this.#code, file))));
    return table;
  }
  async #read(file: string): Promise<Map<string, Sym> | string | null> {
    const backend = isFile(file) ? await backendFor(file) : null;
    if (!backend) return null;
    try {
      const known = backend.parse(readDoc(file).text.replace(/^\ufeff/, ""));
      known.delete(MODULE);
      return known;
    } catch (e) {
      return `source does not parse: ${(e as Error).message}`;
    }
  }
  /** Why the symbol does not resolve; null: found, or not checkable. */
  async lookup(file: string, symbol: string): Promise<string | null> {
    const known = await this.table(file);
    if (known === null || typeof known === "string") return known;
    if (known.has(symbol)) return null;
    const close = closest(symbol, known.keys());
    return `symbol not found${close.length ? `; did you mean ${close.join(", ")}` : ""}`;
  }
  /** 1-based inclusive lines of a symbol; null: not found, or not checkable. */
  async span(file: string, symbol: string): Promise<[number, number] | null> {
    const known = await this.table(file),
      sym = known instanceof Map ? known.get(symbol) : undefined;
    return sym ? [sym.line, sym.end] : null;
  }
  /** The top-level and class-member symbols of a file by line; [] when not checkable. */
  async outline(file: string): Promise<[key: string, sym: Sym][]> {
    const known = await this.table(file);
    if (!(known instanceof Map)) return [];
    const shown = (key: string): boolean => {
      let parent = owner(key);
      for (let bare = ""; parent && !known.has(parent) && (bare = parent.replace(GROUP, "")) !== parent; ) parent = bare; // `Foo<u32>`, `Foo<Display>`: the type itself is keyed bare
      return !parent || known.get(parent)?.kind === "class";
    };
    return [...known].filter(([key]) => shown(key)).sort(([, a], [, b]) => a.line - b.line);
  }
}

// --- resolver ---

/** One row per citation, in the order of docs. since: the baseline of a doc without codeAt, and only paths changed since it. symbols: the caller's, to reuse its parses. */
export async function resolve(root: string, code: string, docs: ReadonlyMap<string, Cited>, { since = null, symbols = new Symbols(code) }: { since?: string | null; symbols?: Symbols } = {}): Promise<Row[]> {
  const external = externalRoots(root).map(({ dir }) => dir);
  const all = [...docs].flatMap(([doc, { citations, codeAt }]) => citations.map((c) => ({ doc, c, base: codeAt ?? since })));
  const paths = new Set(all.map(({ c }) => c.path)),
    present = new Set([...paths].filter((p) => fs.existsSync(path.join(code, p))));
  for (const p of paths) if (!present.has(p) && external.some((dir) => fs.existsSync(path.join(dir, p)))) paths.delete(p); // a declared external root holds it: not this code root's to judge
  const gone = await removed(
    code,
    [...paths].filter((p) => !present.has(p)),
  );
  const inRange = since === null ? null : await changedSince(code, since, [...paths]);
  if (since !== null && inRange === null) throw new Refusal(`--since ${since}: not a commit in ${code}`);
  const changed = new Map<string, Set<string> | null>();
  for (const base of new Set(all.map((x) => x.base)))
    if (base !== null)
      changed.set(
        base,
        await changedSince(
          code,
          base,
          all.filter((x) => x.base === base && present.has(x.c.path)).map((x) => x.c.path),
        ),
      );

  const judge = async (c: Citation, base: string | null): Promise<Pick<Row, "state" | "detail"> | null> => {
    if (c.refused) return { state: "LINE", detail: { reason: `line citation refused; cite ${c.path}#<Symbol>` } };
    if (!present.has(c.path)) {
      const fate = gone.get(c.path);
      if (fate) return { state: fate.new === undefined ? "GONE" : "MOVED", detail: fate };
      return c.form === "link" ? { state: "UNRESOLVED", detail: { reason: "no such path, never in HEAD's history" } } : null; // a mention of a path never built: silent
    }
    const reason = c.symbol === null ? null : await symbols.lookup(c.path, c.symbol);
    if (reason !== null) return { state: "UNRESOLVED", detail: { reason } };
    if (base === null) return { state: "OK", detail: {} };
    const since = changed.get(base);
    if (!since) return { state: "UNRESOLVED", detail: { reason: `code_at ${base} is not a commit in the code root` } };
    return since.has(c.path) ? { state: "CHANGED", detail: { since: base } } : { state: "OK", detail: {} };
  };
  const rows: Row[] = [];
  for (const { doc, c, base } of all) {
    if (!paths.has(c.path) || (inRange && !inRange.has(c.path))) continue;
    const judged = await judge(c, base);
    if (judged) rows.push({ doc, path: c.path, symbol: c.symbol, form: c.form, line: c.line, ...judged });
  }
  return rows;
}

const why = ({ state, detail: d }: Row): string => (state === "GONE" ? `deleted in ${d.sha}${d.date ? ` (${d.date})` : ""}` : state === "MOVED" ? `renamed to \`${d.new}\` in ${d.sha} (${d.date})` : state === "CHANGED" ? `changed since ${d.since!.slice(0, 12)}` : (d.reason ?? ""));

/** Prints the rows that are not OK (all: every row) and the counts; -> the exit code. */
function report(rows: readonly Row[], docs: number, all = false): number {
  const bad = rows.filter((r) => r.state !== "OK");
  for (const r of all ? rows : bad) say(`  ${r.state.padEnd(10)} ${r.doc}:${r.line}  \`${r.path}${r.symbol === null ? "" : `#${r.symbol}`}\`  ${why(r)}`.trimEnd());
  const counts = STATES.map((s) => [s, rows.filter((r) => r.state === s).length] as const).filter(([s, n]) => n || s === "OK");
  say(`${docs} docs, ${rows.length} citations: ${counts.map((c) => c.join(" ")).join(", ")}`);
  return bad.length ? 1 : 0;
}

// --- affirm ---

function setCodeAt(file: string, sha: string): void {
  const { text, newline } = readDoc(file),
    block = FRONTMATTER.exec(text),
    field = `code_at: ${sha}`;
  const front = !block ? field : /^code_at:/m.test(block[1]!) ? block[1]!.replace(/^code_at:.*$/m, field) : `${block[1]}\n${field}`;
  writeDoc(file, `---\n${front}\n---\n${text.slice(block?.[0].length ?? 0)}`, newline);
}

async function affirm(root: string, code: string, file: string, rev: string): Promise<number> {
  const doc = label(root, file);
  if (inDocs(root, file) !== null && isOwn(doc, ownRoots(root))) throw new Refusal(`affirm: ${doc}: the project's own docs (an own-docs root in .external-roots) are read-only`);
  const sha = (await git(code, ["rev-parse", "--verify", `${rev}^{commit}`]))?.trim();
  if (!sha) throw new Refusal(`affirm: ${rev} is not a commit in ${code}`);
  if ((await git(code, ["merge-base", "--is-ancestor", sha, "HEAD"])) === null) throw new Refusal(`affirm: ${rev} is not in HEAD's history -- a doc is never ahead of the code it describes`);
  const citations = load(root, [file]).get(doc)!.citations;
  const there = [...new Set(citations.map((c) => c.path))].filter((p) => fs.existsSync(path.join(code, p)));
  const dirty = there.length ? await git(code, ["status", "--porcelain", "--", ...there]) : null;
  if (dirty?.trim()) throw new Refusal(`affirm: cited paths have uncommitted changes -- commit the code first:\n${dirty.trimEnd()}`);
  const bad = (await resolve(root, code, new Map([[doc, { citations, codeAt: sha }]]))).filter((r) => r.state !== "OK");
  if (bad.length) {
    say(`affirm: ${doc} has citations that do not resolve at ${sha.slice(0, 12)}; fix them first:`);
    return report(bad, 1);
  }
  setCodeAt(file, sha);
  say(`${doc}: code_at = ${sha}`);
  return 0;
}

const TAKES: Record<string, readonly string[]> = { check: ["since", "json", "all"], affirm: ["at"] };

export const main = (argv: readonly string[]): Promise<number> =>
  runCli(
    HELP,
    {
      "code-root": { type: "string" },
      since: { type: "string" },
      json: { type: "boolean" },
      all: { type: "boolean" },
      at: { type: "string" },
    },
    argv,
    async ({ values, positionals: [command = "", ...names] }) => {
      const takes = TAKES[command];
      if (!takes) throw new UsageError(`a command is required: ${Object.keys(TAKES).join(" or ")}`);
      const foreign = Object.keys(values).find((v) => v !== "code-root" && !takes.includes(v));
      if (foreign !== undefined) throw new UsageError(`${command} takes no --${foreign}`);
      if (command === "affirm" && names.length !== 1) throw new UsageError("affirm takes one DOC");
      const root = requireRoot(),
        code = codeRoot(root, values["code-root"] as string | undefined);
      if (!fs.statSync(code, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal(`code root ${code} is not a directory`);
      if (command === "affirm") return affirm(root, code, namedDoc(root, names[0]!), (values.at as string | undefined) ?? "HEAD");
      const docs = load(root, names.length ? names.map((n) => namedDoc(root, n)) : defaultDocs(root));
      const rows = await resolve(root, code, docs, { since: (values.since as string | undefined) ?? null });
      if (!values.json) return report(rows, docs.size, values.all === true);
      say(JSON.stringify({ docs: docs.size, citations: rows }, null, 1));
      return rows.some((r) => r.state !== "OK") ? 1 : 0;
    },
  );
