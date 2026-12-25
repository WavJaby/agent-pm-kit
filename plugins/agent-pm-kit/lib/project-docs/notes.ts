// SPDX-License-Identifier: MIT
// Hidden engineering notes, one `.note` file per annotated source file under docs/.agent/hidden-note/ (entry: skills/project-docs/tools/notes.mjs; the Stop hook calls staleReport).
// This module knows symbols, keys, digests and reports; how a language spells a definition or a doc block is a Backend in lang/.
//
// Key = `<key path>#<symbol>`, the file's own note the bare key path: the grammar of a doc's code citation. Key path = repo-relative, under `@code/` for a file of a code root elsewhere (docs/.agent/.code-root); the rule is indexKey, the hooks' rule.
// Keyed by qualified name, never line: a note must not follow the formatting. A symbol that disappears leaves its note in place, reported LOST: a renamed symbol nearly always still wants it, so re-homing is a decision, not a cleanup.
// .notes-index.json (read hook) and .notes-hashes.json (staleness) are derived and untracked; any command rebuilds an index that is missing or older than a `.note`.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonPath, CODE_KEY, codeKey, docsPaths, indexKey, nodeRun, realPath, sameRepo } from "../paths.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { exitCode, parseCommand, say as toStdout, type Command } from "./cli.ts";
import { backendFor, defaultPackage, languageFor, LANGUAGES, MODULE, noteKey, sourceSuffixes, type Backend, type Cut, type Language, type Sym } from "./lang/index.ts";
import { codeFiles, codeRoot, git, gitCheckout, linkedWorktree, Refusal, relPosix, requireRoot, walkTree, writeDoc } from "./project.ts";

const HELP = `usage: notes.mjs [--package PATH] COMMAND ...

Hidden engineering notes kept out of the source, one \`.note\` file per annotated source file.

Source comments stay for human readers: relationships, flow, architecture, purpose.
Everything written for the agent -- experiment data, traps, measurements, "tried this, it did not work" -- lives under docs/.agent/hidden-note/, which is gitignored and ships nowhere.

The tree mirrors the repository: the notes of src/pkg/mod.py are at docs/.agent/hidden-note/src/pkg/mod.py.note. A note's key is <path>#<symbol>, the file's own note the bare path.
A code root elsewhere (docs/.agent/.code-root) has its files under the reserved prefix @code/. A project file or directory named @code is refused.

extract and pending started in a linked worktree (of the project or its code root) read that worktree alone: its markers, its staged set.
--checkout DIR (extract, pending) reads markers from a worktree of the code root instead. Every other command judges the primary checkout only.

A .note file holds "## <symbol>" headings (<module> for the file's own note) with the text under them, symbols in source order, ones the source no longer has last. A note line that would read as a heading is written with a leading backslash.

commands:
  extract [--write] [--checkout DIR]           move @@ markers from source doc blocks into the store
  pending [--staged] [--checkout DIR]          markers written but not yet extracted; exit 1 if any. --staged: only files staged for commit
  stale                                        notes whose code moved, lost or stranded
  ok NAME... | --all [--write]                 affirm notes: the code moved, they still hold. --all: every stale one
  move OLD NEW | --stdin [--write]             re-home a note (key, or file path) without editing the source. --stdin: whitespace-separated OLD NEW pairs, UTF-8
  drop NAME... [--write]                       delete notes, including ones whose symbol is gone
  renames [--accept --write]                   propose where lost notes went; --accept takes every proposal
  rehome OLD NEW [--write]                     move a .note file or directory to follow moved source
  query TEXT | --all                           notes whose key or text holds TEXT; --all: every note, source gone included

options:
  --package PATH   file or directory query reads, e.g. src/pkg; @code/src/pkg for the code root (default: the project's one unambiguous tree)

Default: read-only
`;

const WRITE = { write: { type: "boolean" } } as const;
const CHECKOUT = { checkout: { type: "string" } } as const;
const COMMANDS = {
  extract: { usage: "extract [--write] [--checkout DIR]", options: { ...WRITE, ...CHECKOUT } },
  pending: { usage: "pending [--staged] [--checkout DIR]", options: { staged: { type: "boolean" }, ...CHECKOUT } },
  stale: { usage: "stale" },
  ok: { usage: "ok NAME... | --all [--write]", options: { all: { type: "boolean" }, ...WRITE }, args: [0, Infinity] },
  move: { usage: "move OLD NEW | --stdin [--write]", options: { stdin: { type: "boolean" }, ...WRITE }, args: [0, 2] },
  drop: { usage: "drop NAME... [--write]", options: WRITE, args: [1, Infinity] },
  renames: { usage: "renames [--accept --write]", options: { accept: { type: "boolean" }, ...WRITE } },
  rehome: { usage: "rehome OLD NEW [--write]", options: WRITE, args: [2, 2] },
  query: { usage: "query TEXT | --all", options: { all: { type: "boolean" } }, args: [0, 1] },
} as const satisfies Record<string, Command>;

/** One annotatable source file. root: the checkout it was found in. overlay: a tree underneath a worktree run, there so the index keeps the notes of files the worktree lacks; never scanned for markers. */
type Source = { file: string; language: Language; root: string; overlay: boolean };
type Walk = { root: string; overlay: boolean; inner: string[]; code: boolean }; // inner: walk roots nested in this one, swept by their own walk; code: its files are keyed under @code/
type Notes = Map<string, string>; // note key -> text
type Marker = { target: string; op: string; arg: string; text: string; first: number; last: number; line: number }; // line: the first marker of its doc block
type Digests = { files?: Record<string, string>; symbols?: Record<string, string>; bodies?: Record<string, string>; heads?: Record<string, string> };
type Rename = { to: string; score: string };
/** What a run is about to write. affirmed: notes whose digests are stamped anew. */
class Change {
  readonly store = new Map<string, Notes>();
  readonly affirmed = new Set<string>();
  readonly retired = new Set<string>();
}

const NOTE = ".note";
const MODULE_HEADING = "<module>"; // `<` starts no symbol name
// A note line reading as a heading gains one backslash on write and loses it on read; one already escaped gains another, so every text round-trips.
const HEADING_LIKE = /^(\\*## )/gm;
const ESCAPED = /^\\(\\*## )/gm;
// `@@` by measurement: no occurrence in source, valid in no language outside a comment or string, claimed by no doc tool. Anchored at the start of a doc line: prose, a URL or a pasted hunk header never fires.
const MARKER = /^\s*@@([\p{L}\p{N}_]*)\s*([^\n]*)$/u;
// Markers and the ok / drop / move commands are complements: the marker while editing (it folds into the edit being made), the command after a report (the file is not in context, or the symbol is already gone).
const OPS = new Map([
  ["", "append"],
  ["append", "append"],
  ["replace", "replace"],
  ["drop", "drop"],
  ["move", "move"],
  ["ok", "ok"],
]);

const same = (a: string, b: string): boolean => canonPath(a) === canonPath(b);
const isIn = (file: string, dir: string): boolean => canonPath(file).startsWith(`${canonPath(dir)}/`);
const stat = (p: string): fs.Stats | undefined => {
  try {
    return fs.statSync(p);
  } catch {
    return undefined;
  }
};
const isFile = (p: string): boolean => stat(p)?.isFile() ?? false;
const isDir = (p: string): boolean => stat(p)?.isDirectory() ?? false;
const digest = (data: string | Buffer): string => createHash("sha1").update(data).digest("hex").slice(0, 16);
const lead = (text: string): string => text.trim().split("\n", 1)[0]!;
const fileOf = (key: string): string => key.split("#", 1)[0]!;
const byKey = <T>(m: ReadonlyMap<string, T>): [string, T][] => [...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
/** The tree a key path sits in: its first part, under @code the first below it (`@code` alone would be the whole code root). */
const topOf = (key: string): string =>
  key
    .split("/")
    .slice(0, key.startsWith(CODE_KEY) ? 2 : 1)
    .join("/");
const unquoted = (text: string): string => text.replace(/^\n+|\n+$/g, "");

/** Notes one `.note` file holds. Text outside a heading, or a heading twice, is refused: either would drop a note silently. */
function parseStore(file: string, key: string): Notes {
  const sections = new Map<string, string[]>();
  let body: string[] | null = null;
  for (const line of fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n").split("\n")) {
    if (line.startsWith("## ")) {
      const symbol = line.slice(3).trim(),
        name = noteKey(key, symbol === MODULE_HEADING ? MODULE : symbol);
      if (sections.has(name)) throw new Refusal(`${file}: '## ${symbol}' appears twice; merge the two by hand`);
      sections.set(name, (body = []));
    } else if (body) body.push(line);
    else if (line.trim()) throw new Refusal(`${file}: text before the first '## ' heading; repair by hand`);
  }
  return new Map([...sections].map(([name, lines]) => [name, unquoted(lines.join("\n")).replace(ESCAPED, "$1")]));
}

class NotesTree {
  readonly #project: string;
  readonly #code: string;
  readonly #checkout: string; // the code checkout read: --checkout or the cwd's worktree (extract, pending), else #code
  readonly #local: string | null; // linked worktree an extract / pending run was started in: the one tree it scans
  readonly #walks: Walk[];
  readonly #home: string;
  readonly #index: string;
  readonly #hashes: string;
  readonly #print: (line: string) => void;
  readonly #resolved = new Map<string, Source | null>();
  readonly #keyDirs = new Map<string, string>(); // directory -> key path prefix of its files
  readonly #parsed = new Map<string, { text: string; symbols: Map<string, Sym> }>();
  #sources: Map<string, Source> | null = null;
  #files: Map<string, string> | null = null; // key path -> `.note` file, source present or not

  private constructor(project: string, code: string, checkout: string, local: string | null, print: (line: string) => void) {
    [this.#project, this.#code, this.#checkout, this.#local, this.#print] = [project, code, checkout, local, print];
    ({ notes: this.#home, notesIndex: this.#index, notesHashes: this.#hashes } = docsPaths(project));
    // Later trees win. Started in a linked worktree: that tree alone is scanned; else the project and the checkout, the code root's primary underneath when the checkout is another one.
    const roots = [project];
    for (const tree of [code, checkout, local]) if (tree !== null && !roots.some((r) => same(r, tree))) roots.push(tree);
    this.#walks = roots.map((root) => {
      if (roots.length > 1 && !isDir(root)) throw new Refusal(`${root} is not a directory (docs/.agent/.code-root names the code root)`);
      return {
        root,
        overlay: local !== null ? !same(root, local) : same(root, code) && !same(checkout, code),
        inner: roots.filter((r) => isIn(r, root)),
        code: !same(code, project) && (same(root, code) || same(root, checkout)),
      };
    });
  }

  /** checkout: --checkout's value; undefined = the cwd's linked worktree; null = the primary checkouts, whatever the cwd. */
  static async open(cwd: string, print: (line: string) => void, checkout: string | null | undefined): Promise<NotesTree> {
    const project = requireRoot(cwd),
      code = codeRoot(project);
    let read = code,
      local: string | null = null;
    if (typeof checkout === "string") await NotesTree.#check(project, code, (read = realPath(path.resolve(cwd, checkout))));
    else if (checkout === undefined) {
      const worktree = linkedWorktree(cwd);
      if (worktree !== null && sameRepo(worktree, code)) read = local = worktree;
      else if (worktree !== null && sameRepo(worktree, project)) local = worktree;
    }
    const tree = new NotesTree(project, code, read, local, print);
    if (tree.#outdated()) tree.#publish();
    return tree;
  }

  /** --checkout must be the code root or a worktree of it: one probe file through codeKey, which reads the gitdirs. */
  static async #check(project: string, code: string, checkout: string): Promise<void> {
    if (same(checkout, code)) return;
    const [probe] = await codeFiles(checkout, sourceSuffixes);
    if (probe === undefined) throw new Refusal(`--checkout ${checkout}: no source files, so it cannot be told from a foreign checkout`);
    const found = codeKey(project, probe);
    if (typeof found === "string" || !same(found.checkout, checkout)) throw new Refusal(`--checkout ${checkout}: not a worktree of the code root ${code} (${typeof found === "string" ? found : "a checkout inside another"})`);
  }

  // --- source files and their symbols ---

  /** Key of a source file, one indexKey call per directory: its files share a checkout. A file no rule places stops the run: its notes would be filed where no hook looks. */
  #keyOf(file: string): string {
    const dir = path.dirname(file),
      base = path.basename(file);
    let prefix = this.#keyDirs.get(dir);
    if (prefix === undefined) {
      const found = indexKey(this.#project, file);
      if (typeof found === "string") throw new Refusal(`${file}: no notes key (${found}): neither a checkout of the project nor of its code root`);
      this.#keyDirs.set(dir, (prefix = found.key.slice(0, -base.length)));
    }
    return prefix + base;
  }

  #source(file: string, { root, overlay }: Walk): Source | null {
    const language = languageFor(file);
    return language && !language.skip?.(path.basename(file)) ? { file, language, root, overlay } : null;
  }

  /** The source file of a key path, found without walking the repository; null when it is gone. */
  #resolve(key: string): Source | null {
    let found = this.#resolved.get(key);
    if (found === undefined) {
      found = null;
      const code = key.startsWith(CODE_KEY),
        rel = code ? key.slice(CODE_KEY.length) : key;
      for (const walk of rel && languageFor(rel) ? this.#walks.toReversed() : []) {
        const file = path.join(walk.root, rel);
        if (code !== walk.code || walk.inner.some((r) => isIn(file, r)) || !isFile(file)) continue;
        if ((found = this.#source(file, walk))) break;
      }
      this.#resolved.set(key, found);
    }
    return found;
  }

  /** Every annotatable file by key path. */
  async #registry(): Promise<Map<string, Source>> {
    if (this.#sources) return this.#sources;
    const out = new Map<string, Source>();
    for (const walk of this.#walks) {
      for (const file of await codeFiles(walk.root, sourceSuffixes)) {
        const source = walk.inner.some((r) => isIn(file, r)) ? null : this.#source(file, walk);
        if (!source) continue;
        const key = this.#keyOf(file);
        if (this.#walks.length > 1 && same(walk.root, this.#project) && key.startsWith(CODE_KEY)) throw new Refusal(`${file}: a project file or directory named '${CODE_KEY.slice(0, -1)}' collides with the code root's key prefix; rename it`);
        out.set(key, source);
      }
    }
    return (this.#sources = out);
  }

  async #backend(source: Source): Promise<Backend> {
    try {
      return (await backendFor(source.file))!;
    } catch (e) {
      throw new Refusal(`${source.file}: its grammar does not load (${(e as Error).message}); nothing is read or written without it`);
    }
  }

  /** Symbols of a source file by note key, and the text they were read from. */
  async #read(key: string, source: Source): Promise<{ text: string; symbols: Map<string, Sym> }> {
    const text = fs.readFileSync(source.file, "utf8"),
      held = this.#parsed.get(source.file);
    if (held?.text === text) return held;
    const backend = await this.#backend(source);
    let symbols;
    try {
      symbols = backend.parse(text);
    } catch (e) {
      throw new Refusal(`${source.file}: ${(e as Error).message}`);
    }
    const read = { text, symbols: new Map([...symbols].map(([name, s]) => [noteKey(key, name), s])) };
    this.#parsed.set(source.file, read);
    return read;
  }

  /**
   * Digests per note key. spans: the symbol's own lines, signature included: a changed signature is a change the note may no longer describe.
   * bodies: function and class bodies without it: a rename changes the signature alone, so only this digest matches across one. Attributes have none: one line, mostly the name, matches too much.
   * The module's span is its surface, docstring + top-level names: the whole file would make a file-level note stale on every unrelated change, no digest at all would read as LOST.
   */
  async #digests(key: string, source: Source): Promise<{ spans: Map<string, string>; bodies: Map<string, string> }> {
    const { text, symbols } = await this.#read(key, source),
      lines = text.split(/\r\n?|\n/);
    const spans = new Map<string, string>(),
      bodies = new Map<string, string>();
    for (const [name, s] of symbols) {
      if (name === key) spans.set(name, digest([s.doc?.value.trim() ?? "", ...s.members.toSorted()].join("\n")));
      else spans.set(name, digest(lines.slice(s.line - 1, s.end).join("\n")));
      if (s.bodyLine && s.bodyLine <= s.end) bodies.set(name, digest(lines.slice(s.bodyLine - 1, s.end).join("\n")));
    }
    return { spans, bodies };
  }

  // --- the .note store ---

  #noteFiles(): Map<string, string> {
    return (this.#files ??= new Map(
      walkTree(this.#home, [NOTE])
        .files.map((f): [string, string] => [relPosix(f, this.#home).slice(0, -NOTE.length), f])
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    ));
  }

  #noteFile = (key: string): string => path.join(this.#home, key + NOTE);

  #notesOf(key: string): Notes {
    const file = this.#noteFile(key);
    return isFile(file) ? parseStore(file, key) : new Map();
  }

  /** Every note, stranded ones included: a move looks for exactly those. */
  #all(): Map<string, { file: string; text: string }> {
    return new Map([...this.#noteFiles().keys()].flatMap((file) => [...this.#notesOf(file)].map(([name, text]) => [name, { file, text }] as const)));
  }

  /** The notes whose source file exists, by key path: what the index holds. */
  #live(): Map<string, Notes> {
    return new Map(
      [...this.#noteFiles().keys()]
        .filter((key) => this.#resolve(key))
        .map((key): [string, Notes] => [key, this.#notesOf(key)])
        .filter(([, notes]) => notes.size),
    );
  }

  #stranded = (): string[] => [...this.#noteFiles().keys()].filter((key) => !this.#resolve(key));

  /** Replaces a source file's `.note` file and reads it back; no notes, no file. The read-back is the write's own check: every caller drops the only other copy of a note after this returns. */
  async #writeNotes(key: string, notes: Notes): Promise<void> {
    const file = this.#noteFile(key),
      source = this.#resolve(key);
    this.#files = null;
    if (!notes.size) return fs.rmSync(file, { force: true });
    const symbols = source ? (await this.#read(key, source)).symbols : new Map<string, Sym>();
    const at = (name: string): number => symbols.get(name)?.line ?? Infinity; // a symbol the source no longer has goes last
    const wanted = new Map([...notes].sort(([a], [b]) => (at(a) === at(b) ? 0 : at(a) - at(b))).map(([name, text]) => [name, unquoted(text.replace(/\r\n?/g, "\n"))]));
    writeDoc(file, [...wanted].map(([name, text]) => `## ${name.slice(key.length + 1) || MODULE_HEADING}\n${text.replace(HEADING_LIKE, "\\$1")}\n`).join("\n"));
    const back = parseStore(file, key);
    if (back.size !== wanted.size || [...wanted].some(([name, text]) => back.get(name) !== text)) throw new Refusal(`${file}: read back differs from what was written; the notes are still in their previous place`);
  }

  // --- the derived files ---

  /** Missing, or behind a `.note` file: a clone, a pull or a delete does that. = indexOutdated of the Stop hook, plus the digests-only case. */
  #outdated(): boolean {
    const files = [...this.#noteFiles().values()],
      index = stat(this.#index);
    if (!files.length && !isFile(this.#hashes)) return false;
    return !index || files.some((f) => fs.statSync(f).mtimeMs > index.mtimeMs);
  }

  /** Rewrites the index wholesale from the tree, so it cannot gather a stale entry. A stranded file has no source to key an entry on; `stale` makes it visible. */
  #publish(): Map<string, Notes> {
    const live = this.#live();
    writeDoc(this.#index, JSON.stringify(Object.fromEntries([...live].map(([key, notes]) => [key, Object.fromEntries(notes)])), null, 1));
    return live;
  }

  #stored(): Digests {
    return isFile(this.#hashes) ? (JSON.parse(fs.readFileSync(this.#hashes, "utf8")) as Digests) : {};
  }

  /**
   * Publishes index and digests. A digest records the source as it stood when the note was last affirmed, so digests are merged: stamping every note on every write would mean no note is ever stale.
   * files: whole-file digests of the primary checkout's files, the Stop hook's cheap "could anything be stale". heads: the commit later renames are paired from.
   */
  async #writeDerived(affirmed: ReadonlySet<string> = new Set()): Promise<void> {
    const live = this.#publish(),
      prior = this.#stored(),
      held = this.#all(); // stranded notes keep their digests: a rename proposal is matched on them
    const kept = (d: Record<string, string> = {}): Map<string, string> => new Map(Object.entries(d).filter(([name]) => held.has(name)));
    const symbols = kept(prior.symbols),
      bodies = kept(prior.bodies),
      files: Record<string, string> = {};
    for (const [key, notes] of live) {
      const source = this.#resolve(key)!,
        now = await this.#digests(key, source);
      const primary = key.startsWith(CODE_KEY) ? path.join(this.#code, key.slice(CODE_KEY.length)) : path.join(this.#project, key);
      files[key] = digest(fs.readFileSync(isFile(primary) ? primary : source.file));
      for (const name of notes.keys()) {
        for (const [stamped, current] of [
          [symbols, now.spans],
          [bodies, now.bodies],
        ] as const) {
          if (current.has(name) && (!stamped.has(name) || affirmed.has(name))) stamped.set(name, current.get(name)!);
        }
      }
    }
    const heads: Record<string, string> = {};
    for (const [name, root] of same(this.#code, this.#project)
      ? [[".", this.#project]]
      : [
          [".", this.#project],
          ["@code", this.#code],
        ]) {
      const head = await git(root!, ["rev-parse", "--verify", "-q", "HEAD"]);
      if (head) heads[name!] = head.trim();
    }
    if (this.#stranded().length) Object.assign(heads, prior.heads); // advancing past the commit that moved a file would lose the pairing
    writeDoc(this.#hashes, JSON.stringify({ files, symbols: Object.fromEntries(symbols), bodies: Object.fromEntries(bodies), heads }, null, 1));
  }

  /** Everything the write will parse, parsed first: a source or grammar that cannot be read stops the run before the first file changes. */
  async #ready(change: Change): Promise<void> {
    for (const key of new Set([...this.#noteFiles().keys(), ...change.store.keys()])) {
      const source = this.#resolve(key);
      if (source) await this.#read(key, source);
    }
  }

  async #commit(change: Change): Promise<void> {
    await this.#ready(change);
    await this.#writeStore(change);
    await this.#writeDerived(change.affirmed);
  }

  async #writeStore({ store, retired }: Change): Promise<void> {
    for (const [key, notes] of byKey(store)) await this.#writeNotes(key, notes);
    for (const key of [...retired].sort()) this.#print(`retired ${relPosix(this.#noteFile(key), this.#project)}`);
  }

  /** The notes of a key path as this change will write them. */
  #edit(change: Change, key: string): Notes {
    let notes = change.store.get(key);
    if (!notes) change.store.set(key, (notes = this.#notesOf(key)));
    return notes;
  }

  #save(write: unknown, how: string): boolean {
    if (!write) this.#print(`read-only; pass --write to ${how}`);
    return Boolean(write);
  }

  // --- markers ---

  /**
   * Every marker of a file with its owner: a note lives in the doc block of the thing it is about, so ownership is the language's own and moves with the symbol.
   * A marker is `@@<verb>` at the start of a line. Its note runs to the next marker or the trailing declaration block (`Default:`), which belongs to another tool; all above the first marker stays as documentation.
   */
  async #markers(key: string, source: Source): Promise<Marker[]> {
    const { declared } = source.language,
      out: Marker[] = [];
    for (const [target, { doc }] of (await this.#read(key, source)).symbols) {
      const lines = doc?.lines ?? [],
        marks = lines.flatMap((l, i) => (l.trim().startsWith("@@") ? [i] : []));
      if (!doc || !marks.length) continue;
      const tail = lines.findIndex((l) => declared?.test(l.trim()));
      for (const [k, at] of marks.entries()) {
        const stop = Math.min(marks[k + 1] ?? lines.length, tail > at ? tail : lines.length);
        const [, verb, rest] = MARKER.exec(lines[at]!) as unknown as [string, string, string],
          op = OPS.get(verb);
        if (op === undefined) throw new Refusal(`${source.file}:${doc.line + at}: unknown op '@@${verb}' (known: ${[...OPS.keys()].filter(Boolean).sort().join(", ")})`);
        const [arg, ...words] = op === "move" ? rest.split(" ") : ["", rest];
        out.push({ target, op, arg: arg!.trim(), text: [words.join(" ").trim(), ...lines.slice(at + 1, stop)].join("\n").trim(), first: doc.line, last: doc.end, line: doc.line + marks[0]! });
      }
    }
    return out;
  }

  /** Files holding a marker, by key path. The whole tree: a marker lands wherever the code being written is. A byte test first, so only files that could carry one are parsed. */
  async #marked(wanted: (source: Source) => boolean = () => true): Promise<[string, Source, Marker[]][]> {
    const out: [string, Source, Marker[]][] = [];
    for (const [key, source] of byKey(await this.#registry())) {
      if (source.overlay || !wanted(source) || !fs.readFileSync(source.file).includes("@@")) continue;
      const markers = await this.#markers(key, source);
      if (markers.length) out.push([key, source, markers]); // else `@@` in prose or a string
    }
    return out;
  }

  #show = ({ op, target, text }: Marker): void => this.#print(`${op.padEnd(8)}${target}\n        ${lead(text) || "(no text)"}`);

  /** Re-homes `old` onto `target`, a symbol, or a whole file onto a file. A whole-file move swaps the path of every note whose symbol the new file has; the others stay, stranded and reported: what became of them is not ours to guess. */
  async #move(old: string, target: string, change: Change, where: string): Promise<void> {
    if (old === target) throw new Refusal(`${where}: '${old}' is already there`);
    const key = fileOf(target),
      source = this.#resolve(key);
    if (!source) throw new Refusal(`no source file under '${target}'`);
    const notes = this.#edit(change, key);
    // The file test first: a file's own note is keyed by its path, so `old` can be a note and a file at once, and the whole-file move carries both.
    if (target === key && this.#noteFiles().has(old)) {
      const { symbols } = await this.#read(key, source),
        from = this.#edit(change, old);
      let moved = 0;
      for (const [name, text] of [...from]) {
        const landed = key + name.slice(old.length);
        if (!symbols.has(landed)) continue;
        notes.set(landed, text);
        change.affirmed.add(landed);
        from.delete(name);
        moved++;
      }
      if (!from.size) change.retired.add(old);
      this.#print(`         ${moved} notes re-homed ${old} -> ${key}${from.size ? `; ${from.size} without a counterpart stay` : ""}`);
      return;
    }
    const from = this.#edit(change, fileOf(old)),
      text = from.get(old);
    if (text === undefined) throw new Refusal(`${where}: move source '${old}' matches no note and no annotated module`);
    from.delete(old);
    notes.set(target, text);
    change.affirmed.add(target);
    this.#print(`         re-homed ${old} -> ${target}`);
  }

  async extract(write: unknown): Promise<number> {
    const change = new Change(),
      edits: { file: string; text: string }[] = [];
    let found = 0;
    for (const [key, source, markers] of await this.#marked()) {
      const notes = this.#edit(change, key),
        cuts = new Map<string, Cut>(); // one cut per doc block: its notes are contiguous from the first marker on
      for (const m of markers) {
        found++;
        change.affirmed.add(m.target);
        cuts.set(`${m.first}-${m.last}`, { first: m.first, last: m.last, marker: m.line });
        this.#show(m);
        if (m.op === "drop") notes.delete(m.target);
        else if (m.op === "move") await this.#move(m.arg, m.target, change, `${source.file}:${m.line}`);
        else if (m.op === "replace" || (m.op === "append" && !notes.has(m.target))) notes.set(m.target, m.text);
        else if (m.op === "append") notes.set(m.target, `${notes.get(m.target)}\n\n${m.text}`);
      }
      edits.push({ file: source.file, text: await this.#stripped(source, [...cuts.values()]) });
    }
    this.#print(`\n${found} markers in ${edits.length} files`);
    if (!found || !this.#save(write, "apply")) return 0;
    // Order is the safety property: the note is in the store and read back before its only other copy leaves the source. A failure between the two leaves it twice, the reverse order loses it.
    await this.#ready(change);
    await this.#writeStore(change);
    for (const { file, text } of edits) fs.writeFileSync(file, text); // in place: mode, links and line ends stay
    await this.#writeDerived(change.affirmed); // last: digests describe the source with the markers gone
    this.#print(`wrote ${change.store.size} .note files, stripped ${edits.length} source files`);
    return 0;
  }

  /** The source without its markers. Refused unless the code is identical once documentation is set aside: the last thing between a bug in a backend's strip and a mangled source file. */
  async #stripped(source: Source, cuts: Cut[]): Promise<string> {
    const backend = await this.#backend(source),
      before = fs.readFileSync(source.file, "utf8");
    if (!Buffer.from(before).equals(fs.readFileSync(source.file))) throw new Refusal(`${source.file}: not UTF-8, so it cannot be rewritten; nothing was written`);
    let why = "";
    try {
      const text = backend.strip(before, cuts);
      if (backend.shape(before) === backend.shape(text)) return text;
    } catch (e) {
      why = ` (${(e as Error).message})`;
    }
    throw new Refusal(`${source.file}: stripping the markers would change the code${why}; nothing was written`);
  }

  /** Exits 1 when a marker remains: how a boundary asks. staged: only files staged for commit, since a commit must not fail over a file its author did not touch. */
  async pending(staged: unknown): Promise<number> {
    let wanted: ((source: Source) => boolean) | undefined;
    if (staged) {
      const names = new Set<string>(); // each tree is its own repository, its root the walk root
      let asked = false;
      for (const { root } of this.#walks.filter((w) => !w.overlay)) {
        const out = await gitCheckout(root, ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"]); // R: a renamed file's new path
        asked ||= out !== null;
        for (const name of out?.split("\0").filter(Boolean) ?? []) names.add(canonPath(realPath(path.join(root, name))));
      }
      if (!asked) throw new Refusal("pending --staged: not a git checkout, so there is no staged set to check");
      wanted = (s) => names.has(canonPath(realPath(s.file)));
    }
    const marked = await this.#marked(wanted);
    if (!marked.length) {
      this.#print(`no unextracted markers${staged ? " in staged files" : ""}`);
      return 0;
    }
    for (const [, , markers] of marked) markers.forEach(this.#show);
    this.#print(`\n${marked.length} file(s) carry unextracted notes, e.g. ${marked[0]![0]}`);
    this.#print("They are readable in the source as they stand. To move them into the store:");
    const checkout = this.#local === null && !same(this.#checkout, this.#code) ? ` --checkout "${this.#checkout}"` : "";
    this.#print(`  ${nodeRun(NOTES_TOOL, `extract${checkout} --write`)}${this.#local === null ? "" : `   (from ${this.#local})`}`);
    this.#print("then re-stage the files it rewrites.");
    return 1;
  }

  // --- reports ---

  async stale(): Promise<number> {
    if (!isFile(this.#hashes)) {
      this.#print("no digests yet; run `extract --write` first");
      return 0;
    }
    const stranded = this.#stranded();
    for (const key of stranded) {
      const [first] = this.#notesOf(key).values();
      this.#print(`STRANDED ${key}  (${relPosix(this.#noteFile(key), this.#project)} has no source file)${first ? `\n         ${lead(first)}` : ""}`);
    }
    if (stranded.length) this.#print(`${stranded.length} .note file(s) whose source is gone -- if the file was renamed, put \`@@move <old path>\` in the new one's file-level doc; if deleted, delete the .note file.`);
    for (const key of this.#live().keys()) {
      const source = this.#resolve(key)!;
      // No key exists for what sits in lines the grammar could not read: a note there would read LOST with no hint why.
      const gaps = (await this.#backend(source)).partial((await this.#read(key, source)).text);
      if (gaps.length) this.#print(`PARTIAL ${key}\n        unparsed lines, no keys there: ${gaps.map(([a, z]) => (z > a ? `${a}-${z}` : a)).join(", ")}`);
    }
    const stale = await this.#stale(),
      lost = await this.#lost(),
      inPlace = byKey(lost).filter(([name]) => !stranded.includes(fileOf(name)));
    for (const [name, text] of stale) this.#print(`STALE   ${name}\n        ${lead(text)}`);
    for (const [name, text] of inPlace) this.#print(`LOST    ${name}\n        ${lead(text)}`);
    const { proposals, ambiguous } = await this.#proposals(lost);
    for (const [name, n] of ambiguous) this.#print(`?       ${name}: ${n} symbols share its digest -- too ambiguous to propose`);
    for (const { from, to, why } of proposals) this.#print(`        proposal: ${from}\n               -> ${to}  (${why})`);
    this.#print(`\n${stale.size} stale, ${inPlace.length} lost, ${stranded.length} stranded${stale.size || lost.size ? "; `@@ok` or `@@replace` for stale, `@@move` for lost" : ""}`);
    return 0;
  }

  /** Notes whose code changed since they were affirmed. */
  async #stale(): Promise<Notes> {
    const { symbols = {} } = this.#stored(),
      out: Notes = new Map();
    for (const [key, notes] of this.#live()) {
      const { spans } = await this.#digests(key, this.#resolve(key)!);
      for (const [name, text] of notes) if (name in symbols && spans.has(name) && spans.get(name) !== symbols[name]) out.set(name, text);
    }
    return out;
  }

  /** Notes whose symbol is gone, with its file or renamed in place. */
  async #lost(): Promise<Notes> {
    const out: Notes = new Map();
    for (const key of this.#noteFiles().keys()) {
      const source = this.#resolve(key),
        symbols = source && (await this.#read(key, source)).symbols;
      for (const [name, text] of this.#notesOf(key)) if (!symbols?.has(name)) out.set(name, text);
    }
    return out;
  }

  /**
   * Source renames git pairs, old key -> new: each commit since the base stamped at the last write, oldest first, then the staged set, per repository (a rename across two is two changes).
   * Per commit, not `diff base`: a file first committed after the stamp is absent from the base tree and pairs with nothing. Git matches by similarity, so a file moved and edited still pairs.
   */
  async #renames(): Promise<Map<string, Rename>> {
    const { heads = {} } = this.#stored(),
      out = new Map<string, Rename>();
    for (const { root } of this.#walks.filter((w) => !w.overlay)) {
      const base = heads[same(root, this.#project) ? "." : "@code"],
        args = ["-M", "--relative", "--diff-filter=R", "--name-status", "-z"],
        renames = new Map<string, Rename>();
      const committed = base ? await git(root, ["log", "--reverse", "--format=", ...args, `${base}..HEAD`]) : null; // git(): a base that is gone (rebased, pruned) costs the committed half, never the report
      for (const listed of [committed, await gitCheckout(root, ["diff", "--cached", ...args])]) {
        const parts = (listed ?? "").split("\0");
        for (let i = 0; i + 2 < parts.length; i += 3) {
          const [status, before, after] = parts.slice(i, i + 3) as [string, string, string];
          if (!languageFor(before) || !languageFor(after)) continue;
          const from = this.#keyOf(path.join(root, before)),
            rename = { to: this.#keyOf(path.join(root, after)), score: status.trim().slice(1) || "100" };
          for (const [first, { to }] of renames) if (to === from) renames.set(first, rename); // a -> b -> c is one move of a
          renames.set(from, rename);
        }
      }
      for (const [from, rename] of renames) out.set(from, rename);
    }
    return out;
  }

  /** Where lost notes went, by two signals that need nothing written by the author: a body now found under exactly one other name (two bodies `return None` share a digest and prove nothing), and git's own file renames. */
  async #proposals(lost: Notes): Promise<{ proposals: { from: string; to: string; why: string }[]; ambiguous: [string, number][] }> {
    const renames = await this.#renames(),
      proposals: { from: string; to: string; why: string }[] = [],
      ambiguous: [string, number][] = [];
    if (!lost.size && !renames.size) return { proposals, ambiguous };
    const { bodies = {} } = this.#stored(),
      registry = await this.#registry(),
      named = new Map<string, string[]>();
    const tops = new Set([...lost.keys()].map((n) => topOf(fileOf(n))).concat([...renames.values()].filter((r) => registry.has(r.to)).map((r) => topOf(r.to))));
    for (const [key, source] of byKey(registry)) {
      if (!tops.has(topOf(key))) continue;
      for (const [name, body] of (await this.#digests(key, source)).bodies) named.set(body, [...(named.get(body) ?? []), name]);
    }
    for (const [name] of byKey(lost)) {
      const match = named.get(bodies[name] ?? "") ?? [];
      if (match.length > 1) ambiguous.push([name, match.length]);
      else if (match.length && match[0] !== name) proposals.push({ from: name, to: match[0]!, why: "digest: body is byte-identical" });
    }
    for (const [from, { to, score }] of byKey(renames)) {
      if (!registry.has(from) && registry.has(to) && isFile(this.#noteFile(from))) proposals.push({ from, to, why: `git: file rename, similarity ${score}%` });
    }
    return { proposals, ambiguous };
  }

  async renames(accept: unknown, write: unknown): Promise<number> {
    if (!isFile(this.#hashes)) {
      this.#print("no digests yet; nothing to match against");
      return 0;
    }
    const lost = await this.#lost(),
      { proposals, ambiguous } = await this.#proposals(lost);
    if (!lost.size && !proposals.length) {
      this.#print("no lost notes");
      return 0;
    }
    for (const [name, n] of ambiguous) this.#print(`?       ${name}\n        ${n} symbols share its digest -- too ambiguous to propose`);
    for (const { from, to, why } of proposals) this.#print(`${from}\n     -> ${to}\n        (${why})`);
    this.#print(`\n${proposals.length} proposal(s), ${lost.size} lost note(s)`);
    if (!proposals.length) return 0;
    if (!accept) {
      this.#print("Not applied. `renames --accept --write` takes all of them, `move <old> <new> --write` takes one, `@@move <old>` does it from inside the file.");
      return 0;
    }
    if (!this.#save(write, "apply")) return 0;
    const change = new Change();
    // Whole files first; a digest match is then left only for a note its file did not carry.
    const isWhole = (p: { from: string }): boolean => !p.from.includes("#");
    for (const { from, to } of [...proposals.filter(isWhole), ...proposals.filter((p) => !isWhole(p))]) {
      if (from.includes("#") && !this.#edit(change, fileOf(from)).has(from)) continue;
      await this.#move(from, to, change, "renames --accept");
    }
    await this.#commit(change);
    return 0;
  }

  // --- the commands of a report ---

  /** Pairs in one call: several symbols with byte-identical bodies are a rename no digest can tell apart. */
  async move(pairs: [string, string][], write: unknown): Promise<number> {
    const change = new Change();
    for (const [old, target] of pairs) await this.#move(old, target, change, "move");
    this.#print(`\n${pairs.length} move(s)`);
    if (this.#save(write, "apply")) await this.#commit(change);
    return 0;
  }

  #named(names: string[], notes: Notes): void {
    const unknown = names.filter((n) => !notes.has(n));
    if (unknown.length) throw new Refusal(`no note filed under: ${unknown.join(", ")}`);
  }

  /** Stamps digests, changes no text. --all still prints every note it touches: affirming without reading is the one way to turn this tree into a liability, and no flag can check that. */
  async ok(names: string[], all: unknown, write: unknown): Promise<number> {
    const notes: Notes = new Map([...this.#live().values()].flatMap((n) => [...n]));
    if (!notes.size) {
      this.#print("no notes yet");
      return 0;
    }
    if (all) names = byKey(await this.#stale()).map(([name]) => name);
    if (all && !names.length) {
      this.#print("nothing stale");
      return 0;
    }
    this.#named(names, notes);
    for (const name of names) this.#print(`ok      ${name}\n        ${lead(notes.get(name)!)}`);
    this.#print(`\n${names.length} note(s)`);
    if (!this.#save(write, "affirm")) return 0;
    await this.#writeDerived(new Set(names));
    this.#print("digests re-stamped; note text untouched");
    return 0;
  }

  /** Reaches what the `@@drop` marker cannot: a note whose symbol, or file, is gone. */
  async drop(names: string[], write: unknown): Promise<number> {
    const change = new Change(),
      all = this.#all();
    this.#named(names, new Map([...all].map(([name, { text }]) => [name, text])));
    for (const name of names) {
      this.#print(`drop    ${name}\n        ${lead(all.get(name)!.text)}`);
      this.#edit(change, all.get(name)!.file).delete(name);
    }
    this.#print(`\n${names.length} note(s)`);
    if (this.#save(write, "delete -- the note text goes with them")) await this.#commit(change);
    return 0;
  }

  /** Moves `.note` files after a moved file or directory: a directory move edits no file, so there is nowhere to put a marker. A key is the path its file sits at, so nothing else changes. */
  async rehome(from: string, to: string, write: unknown): Promise<number> {
    const [old, next] = [from, to].map((p) => p.replace(/\/+$/, "")) as [string, string],
      [oldDir, nextDir] = [path.join(this.#home, old), path.join(this.#home, next)];
    let pairs: [string, string][];
    if (isFile(this.#noteFile(old))) {
      if (!languageFor(next)) throw new Refusal(`'${to}' is no source file's path; the .note file would answer to nothing`);
      pairs = [[this.#noteFile(old), this.#noteFile(next)]];
    } else if (old && isDir(oldDir)) {
      // Files already at the destination would be moved into themselves, and a half-applied run looks like a finished one.
      if (same(oldDir, nextDir) || isIn(nextDir, oldDir) || isIn(oldDir, nextDir)) throw new Refusal(`'${to}' is nested inside '${from}' (or the reverse); move the specific subtrees rather than the enclosing one`);
      pairs = walkTree(oldDir, [NOTE]).files.map((f) => [f, path.join(nextDir, path.relative(oldDir, f))]);
    } else throw new Refusal(`no .note file or directory for '${from}' under ${relPosix(this.#home, this.#project)}`);
    for (const [src, dest] of pairs) this.#print(`${relPosix(src, this.#home)} -> ${relPosix(dest, this.#home)}${fs.existsSync(dest) ? " (destination exists -- refusing)" : ""}`);
    if (pairs.some(([, dest]) => fs.existsSync(dest))) throw new Refusal("refusing to overwrite an existing .note file; resolve by hand");
    this.#print(`\n${pairs.length} .note file(s)`);
    if (!this.#save(write, "apply")) return 0;
    for (const [src, dest] of pairs) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(src, dest);
    }
    const left = walkTree(oldDir);
    if (isDir(oldDir) && !left.files.length && !left.dirs.length) fs.rmdirSync(oldDir);
    this.#files = null;
    await this.#writeDerived();
    this.#print("moved; `stale` reports any note that lost its symbol in the move");
    return 0;
  }

  /** Matches the text too: half of what one looks for is a symptom ("zeros", "float64"), not the symbol one would have guessed. */
  query(text: string | undefined, inPackage: string | undefined): number {
    const prefix = text === undefined ? "" : (inPackage ?? defaultPackage(this.#project))?.replace(/\/+$/, "");
    if (prefix === undefined) throw new Refusal(`--package is required here: no single package could be inferred (languages: ${LANGUAGES.map((l) => l.name).join(", ")})`);
    const needle = (text ?? "").toLowerCase(),
      of = (file: string): boolean => text === undefined || ((file === prefix || file.startsWith(`${prefix}/`)) && this.#resolve(file) !== null);
    const hits = [...this.#all()].filter(([name, note]) => of(note.file) && (name.toLowerCase().includes(needle) || note.text.toLowerCase().includes(needle)));
    for (const [name, note] of hits) this.#print(`=== ${name} ===\n${note.text.trim()}\n`);
    if (!hits.length) this.#print(text === undefined ? "no notes" : `no notes matching '${text}'`);
    return 0;
  }
}

const NOTES_TOOL = path.join(PLUGIN_ROOT, "skills", "project-docs", "tools", "notes.mjs");

/** The `stale` report of the project at cwd, for a caller in another thread: a refusal is a value there, since an Error arrives as its stack. */
export async function staleReport(cwd: string): Promise<{ report: string } | { refused: string }> {
  const lines: string[] = [];
  try {
    await (
      await NotesTree.open(
        cwd,
        (line) => {
          lines.push(line);
        },
        null,
      )
    ).stale();
    return { report: lines.join("\n") };
  } catch (e) {
    if (e instanceof Refusal) return { refused: e.message };
    throw e;
  }
}

export const main = (argv: string[]): Promise<number> =>
  exitCode(async () => {
    const parsed = parseCommand(argv, COMMANDS, { package: { type: "string" } });
    if (!parsed) {
      process.stdout.write(HELP);
      return 0;
    }
    const { args, values: v } = parsed,
      command = parsed.command as keyof typeof COMMANDS;
    if (command === "query" && (args.length === 1) === Boolean(v.all)) throw new Refusal("query: give TEXT or --all, one of them");
    let pairs: [string, string][] = [];
    if (command === "move") {
      if (!v.stdin && args.length !== 2) throw new Refusal("give OLD and NEW, or --stdin with whitespace-separated pairs");
      const words = v.stdin
        ? fs
            .readFileSync(0, "utf8")
            .replace(/^\ufeff/, "")
            .split(/\s+/)
            .filter(Boolean)
        : args;
      if (words.length % 2) throw new Refusal(`stdin holds ${words.length} words; pairs must come two at a time`);
      pairs = words.flatMap((w, i) => (i % 2 ? [] : [[w, words[i + 1]!] as [string, string]]));
    }
    const reads = command === "extract" || command === "pending"; // the two that judge the worktree they are started in
    const tree = await NotesTree.open(process.cwd(), toStdout, reads ? (v.checkout as string | undefined) : null);
    switch (command) {
      case "extract":
        return tree.extract(v.write);
      case "pending":
        return tree.pending(v.staged);
      case "stale":
        return tree.stale();
      case "ok":
        return tree.ok(args, v.all, v.write);
      case "move":
        return tree.move(pairs, v.write);
      case "drop":
        return tree.drop(args, v.write);
      case "renames":
        return tree.renames(v.accept, v.write);
      case "rehome":
        return tree.rehome(args[0]!, args[1]!, v.write);
      case "query":
        return tree.query(args[0], v.package as string | undefined);
    }
  });
