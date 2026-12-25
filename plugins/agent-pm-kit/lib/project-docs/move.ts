// SPDX-License-Identifier: MIT
// Moves documents and rewrites every reference in one operation (entry: skills/project-docs/tools/docs_move.mjs); docs_split shares the reference rule.
import fs from "node:fs";
import path from "node:path";
import { renameRetry } from "../lockfile.ts";
import { DOCS_TABLE, docsPaths, KEYED_LINE, SKILLS_DIR } from "../paths.ts";
import { DRY_RUN, runCli, say, UsageError } from "./cli.ts";
import { instructionFiles, isArchived, isInstructionFile, isOwn, materialize, ownRoots, readDoc, Refusal, relPosix, requireRoot, resolveRef, rewriteLedgerNodes, sorted, walkTree, writeDoc, type Newline } from "./project.ts";
import { refresh } from "./readme.ts";

const { PRIVATE, ARCHIVE } = DOCS_TABLE;
const HELP = `usage: docs_move.mjs [--write] [--allow-basename-change] (OLD:NEW | OLD NEW | --archive DOC | --copied-from SRC DOC) ...

Move a document, data file or directory and rewrite every reference. Dry-run by default.

One rule for every reference, any suffix, inbound or outbound: resolve the token before the move (relative to the citing file, then docs-relative, then root-relative); it must name an existing file or directory. Map that target and the citing file through the moves; if the token as written still resolves to the mapped target it stays, else it is rewritten in the form it was written in (relative, docs-relative, \`docs/...\`).
=> a tree moved together keeps every link inside it; a moved file's links out of the tree follow its new depth; a token naming nothing that exists is never touched. Absolute paths under the project root follow too.

Rewritten: .md / .json under docs/ and the project instruction files (root CLAUDE.md / AGENTS.md, .agents/AGENTS.md, .agents/rules/*.md; not the generated .claude/CLAUDE.md). A match anywhere else scanned (scripts/, .agents/skills/, .py, .txt, the project's own docs) is listed for a hand check. A doc moved into archive/: instruction files are listed too, since a project rule must not come to name history as current.
The ledger's \`node\` / \`at\` / \`nodes\` fields and the area lines of docs/.agent/.project-docs follow in their own form. From a linked worktree a move that would rewrite the ledger is refused: it is the main checkout's.
Marked index READMEs on the parent chains of the old and new paths are regenerated; none is created. Own docs (docs/.agent/.external-roots) are read-only: a pair into or out of them is refused. Line endings are kept per file.
In a sparse corpus worktree the paper sources under each OLD are checked out first, dry run included.

--write is all or nothing: each pair is one rename; a failure on any pair (Windows: a shell or editor whose cwd is inside the source) undoes the renames and rewrites already done and names the path. Ctrl-C takes effect after the write phase.

Default: dry-run

  OLD:NEW, OLD NEW         docs-relative source and destination (Git Bash rewrites a colon pair of paths: pass two arguments there)
  --archive                each argument is a doc or directory under .agent/, moved to its mirrored path under .agent/archive/ (.agent/plan/x/a.md -> .agent/archive/plan/x/a.md); kind and status stay
  --copied-from SRC        nothing moves: each argument is a doc holding text copied out of SRC; its paths written relative to SRC are respelled for its own location, those written for the doc stay
  --allow-basename-change  a rename whose old basename names several files here: its bare mentions were read, none means this document
  --write                  apply; default prints the plan
`;

// Everything that can name a document is scanned: a script naming an evidence file is a reference too.
const SUFFIXES = [".md", ".py", ".json", ".txt"];
const LINK = /(\]\()([^)\s]+)(\))/g;
const SPAN = /(`)([^`\n]+)(`)/g;
const PATH_TOKEN = /^([A-Za-z0-9_./-]+)((?:#|:)[^`\s]*)?$/;
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|#|\/|<)/; // URL, in-page anchor, absolute path, placeholder
const SEP = String.raw`[\\/]+`;

const { dirname, basename, normalize } = path.posix;
const dirOf = (rel: string): string => {
  const d = dirname(rel);
  return d === "." ? "" : d;
};
/** Docs-relative argument in one spelling. */
export const spelled = (arg: string): string => normalize(arg.replaceAll("\\", "/")).replace(/(?<=.)\/$/, "");
/** Posix path of `to` seen from directory `from`, both repo-relative; "." for itself. */
export const relTo = (to: string, from: string): string => path.posix.relative(`/${from}`, `/${to}`) || ".";
const within = (p: string, base: string): boolean => p === base || p.startsWith(`${base}/`);

/** The files whose text can cite a document, absolute, in path order. dirs: root-relative. */
export function citingFiles(root: string, dirs: readonly string[] = ["docs", "scripts", SKILLS_DIR]): string[] {
  return sorted([...instructionFiles(root), ...dirs.flatMap((d) => walkTree(path.join(root, d), SUFFIXES).files)]);
}

/** readDoc; null for a file that cannot be read or is not UTF-8 text. */
export function readText(file: string): { text: string; newline: Newline } | null {
  try {
    return readDoc(file);
  } catch {
    return null;
  }
}

/** May a mover rewrite the repo-relative file? Others are listed: code that names an old path on purpose (an importer of the old layout) cannot be told apart from prose about the corpus. */
export const rewritable = (rel: string): boolean => isInstructionFile(rel) || (rel.startsWith("docs/") && [".md", ".json"].includes(path.posix.extname(rel)));

/** Where a repo-relative path goes under a set of docs-relative OLD -> NEW pairs, applied as one move. */
export class Moves {
  readonly root: string;
  readonly #byOld: (readonly [string, string])[];
  readonly #byNew: (readonly [string, string])[];
  readonly #absolute: RegExp;

  constructor(root: string, pairs: readonly (readonly [string, string])[]) {
    this.root = root;
    const all = pairs.map(([o, n]) => [spelled(`docs/${o}`), spelled(`docs/${n}`)] as const);
    this.#byOld = [...all].sort((a, b) => b[0].length - a[0].length); // the innermost pair wins
    this.#byNew = [...all].sort((a, b) => b[1].length - a[1].length);
    // The root as written with either separator, any count (JSON escapes `\\`), then names; never ending in a dot (a sentence period), never a longer directory name (`ATL2`).
    const base = root
      .split(path.sep)
      .join("/")
      .replace(/\/+$/, "")
      .split("/")
      .map((s) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"))
      .join(SEP);
    this.#absolute = new RegExp(String.raw`(?<![\p{L}\p{N}_.\\/\-])(${base})((?:${SEP}[A-Za-z0-9_.\-]*[A-Za-z0-9_\-])+)`, process.platform === "win32" ? "giu" : "gu");
  }

  after(p: string): string {
    const hit = this.#byOld.find(([old]) => within(p, old));
    return hit ? hit[1] + p.slice(hit[0].length) : p;
  }

  readonly before = (p: string): boolean => fs.existsSync(path.join(this.root, p));

  /** Will p exist once the moves are done? */
  readonly exists = (p: string): boolean => {
    const into = this.#byNew.find(([, now]) => within(p, now));
    if (into) return this.before(into[0] + p.slice(into[1].length));
    if (this.#byNew.some(([, now]) => within(now, p))) return true; // a parent the move creates
    return !this.#byOld.some(([old]) => within(p, old)) && this.before(p);
  };

  /** Absolute paths under the root that name a moved target; the root and the separator stay as written. */
  absolute(text: string): { text: string; count: number } {
    let count = 0;
    const out = text.replace(this.#absolute, (all: string, base: string, tail: string) => {
      const names = tail.split(/[\\/]+/).filter(Boolean),
        target = names.join("/"),
        goal = this.after(target);
      if (names.includes(".") || names.includes("..") || goal === target || !this.before(target)) return all;
      count++;
      const sep = /^[\\/]+/.exec(tail)![0];
      return base + sep + goal.split("/").join(sep);
    });
    return { text: out, count };
  }
}

/** archive: only references to a moved target change (an archived doc is history). rebase: a token that resolves from newDir at all stays, it was written there. */
export type RewriteOptions = { archive?: boolean; rebase?: boolean };

/** The new spelling of path token name cited from oldDir (before the move) and newDir (after); null = leave it. word: a bare name in backticks. */
function retarget(name: string, oldDir: string, newDir: string, moves: Moves, { archive = false, rebase = false }: RewriteOptions, word: boolean): string | null {
  const bare = name.replace(/\/+$/, "") || name;
  const hit = resolveRef(oldDir, bare, moves.before);
  if (!hit) return null;
  const goal = moves.after(hit.target);
  if ((archive || word) && goal === hit.target) return null;
  if (word && basename(goal) === basename(hit.target)) return null;
  const now = resolveRef(newDir, bare, moves.exists);
  if (now && (rebase || now.target === goal)) return null;
  let out = goal;
  if (hit.form === "rel") {
    out = relTo(goal, newDir);
    if (name.startsWith("./") && !out.startsWith("../")) out = `./${out}`;
  } else if (hit.form === "docs" && within(goal, "docs")) out = relTo(goal, "docs");
  return name.endsWith("/") && !out.endsWith("/") ? `${out}/` : out;
}

/** Rewrites every link target, backticked path and absolute path of text; oldDir, newDir: the citing file's repo-relative directory before and after. */
export function rewrite(text: string, oldDir: string, newDir: string, moves: Moves, options: RewriteOptions = {}): { text: string; count: number } {
  let count = 0;
  const respell = (raw: string, link: boolean): string => {
    let name = raw,
      tail = "";
    if (link) {
      if (EXTERNAL.test(raw)) return raw;
      const at = raw.indexOf("#");
      if (at >= 0) [name, tail] = [raw.slice(0, at), raw.slice(at)];
    } else {
      const m = PATH_TOKEN.exec(raw);
      if (!m || raw.startsWith("/")) return raw;
      [name, tail] = [m[1]!, m[2] ?? ""];
    }
    if (["", ".", ".."].includes(name)) return raw;
    const to = retarget(name, oldDir, newDir, moves, options, !link && !name.replace(/\/+$/, "").includes("/"));
    return to === null ? raw : to + (tail === "#" ? "" : tail);
  };
  const pass = (s: string, pattern: RegExp, link: boolean): string =>
    s.replace(pattern, (all: string, open: string, raw: string, close: string) => {
      const to = respell(raw, link);
      if (to === raw) return all;
      count++;
      return open + to + close;
    });
  const absolute = moves.absolute(pass(pass(text, LINK, true), SPAN, false));
  return { text: absolute.text, count: count + absolute.count };
}

/** Text copied out of docs-relative src into each of docs keeps paths written for src's directory, which dangle from the new one: the move rule with no move. */
function rebase(root: string, src: string, docs: readonly string[], write: boolean): void {
  const own = ownRoots(root),
    from = spelled(src),
    targets = docs.map(spelled);
  for (const d of targets) if (isOwn(d, own) || !fs.statSync(path.join(root, "docs", d), { throwIfNoEntry: false })?.isFile()) throw new Refusal(`docs/${d}: not a document of the corpus`);
  for (const d of targets) {
    const file = path.join(root, "docs", d),
      { text, newline } = readDoc(file);
    const r = rewrite(text, dirOf(`docs/${from}`), dirOf(`docs/${d}`), new Moves(root, []), { rebase: true });
    say(`  docs/${d}: ${r.count} reference(s) respelled from docs/${from}'s directory`);
    if (write && r.count) writeDoc(file, r.text, newline);
  }
}

type Pair = readonly [old: string, now: string];

function movePairs(args: readonly string[]): Pair[] {
  const pairs: Pair[] = [];
  let pending: string | null = null;
  for (const arg of args) {
    const at = arg.indexOf(":");
    if (at >= 0) {
      if (pending !== null) throw new Refusal(`'${pending}' has no NEW: an OLD NEW pair cannot be split by '${arg}'`);
      if (at === 0 || at === arg.length - 1) throw new Refusal(`'${arg}' is not OLD:NEW`);
      pairs.push([arg.slice(0, at), arg.slice(at + 1)]);
    } else if (pending === null) pending = arg;
    else {
      pairs.push([pending, arg]);
      pending = null;
    }
  }
  if (pending !== null) throw new Refusal(`'${pending}' has no NEW: pass OLD:NEW or OLD NEW${pending.includes(";") ? " (a ';' in it: Git Bash rewrote an OLD:NEW argument; pass OLD NEW as two arguments)" : ""}`);
  return pairs;
}

function archivePair(arg: string): Pair {
  const doc = spelled(arg);
  if (!doc.startsWith(`${PRIVATE}/`)) throw new Refusal(`'${doc}' is not under ${PRIVATE}/; --archive retires private docs only`);
  if (isArchived(doc)) throw new Refusal(`'${doc}' is already under ${ARCHIVE}/`);
  return [doc, `${ARCHIVE}/${doc.slice(PRIVATE.length + 1)}`];
}

/** .project-docs with the prefix of every area line (`<docs-relative prefix> <owner>`) at or under a moved path mapped, in the form written; null = none changes. */
function areaRewrite(root: string, moves: Moves): { text: string; count: number; newline: Newline } | null {
  const { optIn } = docsPaths(root);
  if (!fs.existsSync(optIn)) return null;
  const { text, newline } = readDoc(optIn);
  let count = 0;
  const lines = text.split("\n").map((line) => {
    const words = line.replace(/#.*/, "").trim().split(/\s+/);
    if (words.length < 2 || KEYED_LINE.test(words.join(" "))) return line;
    const token = words[0]!,
      [, lead, file, slash] = /^((?:\.\/)?(?:docs\/)?)(.*?)(\/?)$/.exec(token)!;
    const to = file ? moves.after(`docs/${file}`).slice("docs/".length) : file;
    if (to === file) return line;
    count++;
    return line.replace(token, () => `${lead}${to}${slash}`);
  });
  return count ? { text: lines.join("\n"), count, newline } : null;
}

/** Refuses a pair the move cannot take; nothing has changed yet. */
function check(root: string, pairs: readonly Pair[], renameOk: boolean): void {
  const docs = path.join(root, "docs"),
    own = ownRoots(root);
  for (const [old, now] of pairs) {
    if (isOwn(old, own) || isOwn(now, own)) throw new Refusal(`'${old}:${now}': the project's own docs (an own-docs root in docs/${DOCS_TABLE.EXTERNAL_ROOTS}) are read-only: no move into or out of them`);
    if (!fs.existsSync(path.join(docs, old))) throw new Refusal(`docs/${old} does not exist`);
    if (fs.existsSync(path.join(docs, now))) throw new Refusal(`docs/${now} already exists; refusing to overwrite`);
    // Only an ambiguous old basename makes a rename unsafe: a distinctive name has one referent, so its bare mentions are rewritten.
    const name = basename(spelled(old));
    if (name === basename(spelled(now)) || renameOk) continue;
    const { files, dirs } = walkTree(docs),
      twins = [...files, ...dirs].filter((f) => path.basename(f) === name).length;
    if (twins < 2) continue;
    const bare = citingFiles(root)
      .filter((f) => readText(f)?.text.includes(`\`${name}\``))
      .map((f) => relPosix(f, root));
    throw new Refusal(
      `'${old}:${now}' renames, and \`${name}\` names ${twins} files here -- a bare mention cannot be attributed, so it cannot be rewritten safely.\n` + `${bare.length} file(s) mention it barely; read them, and pass --allow-basename-change if none of them means this document:\n  ${bare.slice(0, 12).join("\n  ")}`,
    );
  }
}

type Edit = { file: string; text: string; newline: Newline };

async function move(root: string, pairs: readonly Pair[], { write, renameOk }: { write: boolean; renameOk: boolean }): Promise<void> {
  // Dry run too: a source the sparse worktree left out resolves as no target, and `git rm` of its paper dir would keep it in the index.
  const papers = await materialize(
    root,
    pairs.map(([old]) => old),
  );
  if (papers.length) say(`checked out the sources of ${papers.length} paper(s) this worktree left out: ${papers.join(", ")}`);
  check(root, pairs, renameOk);
  const moves = new Moves(root, pairs),
    own = ownRoots(root);
  // What replaces a retired doc in a project rule is the manager's decision: listed and left to dangle, where drift shows it.
  const retiring = pairs.some(([old, now]) => old.startsWith(`${PRIVATE}/`) && !isArchived(old) && isArchived(now));
  const edits: Edit[] = [],
    listed: string[] = [];
  let total = 0;
  for (const file of citingFiles(root)) {
    const found = readText(file),
      rel = relPosix(file, root);
    if (!found) continue;
    const inDocs = rel.startsWith("docs/") ? rel.slice("docs/".length) : null;
    const { text, count } = rewrite(found.text, dirOf(rel), dirOf(moves.after(rel)), moves, { archive: rel.endsWith(".md") && inDocs !== null && isArchived(inDocs) });
    if (!count) continue;
    if (retiring && isInstructionFile(rel)) listed.push(`${rel}: ${count} reference(s), not rewritten -- a project rule naming a doc moved into archive/: the manager decides its new text`);
    else if (rewritable(rel) && !(inDocs !== null && isOwn(inDocs, own))) {
      edits.push({ file, text, newline: found.newline });
      total += count;
      say(`  ${rel}: ${count} reference(s)`);
    } else listed.push(`${rel}: ${count} reference(s), not rewritten`);
  }
  const ledger = (apply: boolean): number => rewriteLedgerNodes(root, (p) => moves.after(p), { write: apply });
  const nodes = ledger(false),
    areas = areaRewrite(root, moves),
    { optIn } = docsPaths(root);
  if (nodes) say(`  docs/${DOCS_TABLE.LEDGER}: ${nodes} node field(s)`);
  if (areas) say(`  ${relPosix(optIn, root)}: ${areas.count} area prefix(es)`);
  if (listed.length) say([`\n${listed.length} file(s) outside the rewritten set name a moved path -- check each by hand:`, ...listed.map((l) => `  ${l}`)].join("\n"));
  say([`\n${pairs.length} file(s) to move, ${total} reference(s) to rewrite in ${edits.length} file(s):`, ...pairs.map(([old, now]) => `  docs/${old} -> docs/${now}`)].join("\n"));
  if (!write) return;
  writeAll(
    root,
    pairs,
    edits,
    nodes
      ? () => {
          ledger(true);
        }
      : null,
    areas && { file: optIn, ...areas },
  );
  say(`\nRewrote ${total} reference(s), moved ${pairs.length} file(s). Run the drift gate to confirm nothing dangles.`);
}

/** Windows' refusal of a rename: almost always a process whose cwd or open file is inside the source. */
function heldHint(e: unknown): string {
  const code = process.platform === "win32" ? (e as NodeJS.ErrnoException).code : undefined;
  if (code === "EBUSY") return " -- another process holds it open: close shells / editors whose cwd or open file is inside it, then rerun";
  return code === "EPERM" || code === "EACCES" ? " -- access denied: often a shell / editor whose cwd is inside it; close those, then rerun" : "";
}

/** The write phase, all or nothing: references, one rename per pair (never a copy: a refused rename once left a half-deleted source beside a full copy), ledger, areas. A failure undoes all of it. No probe first: a rename is the only reliable test of a rename. */
function writeAll(root: string, pairs: readonly Pair[], edits: readonly Edit[], ledger: (() => void) | null, areas: Edit | null): void {
  const docs = path.join(root, "docs");
  const saved: [file: string, bytes: Buffer][] = [],
    done: Pair[] = [],
    made: string[] = [];
  const keep = (file: string): void => {
    saved.push([file, fs.readFileSync(file)]);
  };
  const put = ({ file, text, newline }: Edit): void => {
    keep(file);
    writeDoc(file, text, newline);
  };
  let step = "rewriting references";
  const hold = (): void => {}; // a handled signal waits for the event loop, so none ends this synchronous phase half-way
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, hold);
  try {
    edits.forEach(put); // references first: a rewrite that fails leaves every path naming a file that is still there
    for (const [old, now] of pairs) {
      const src = path.join(docs, old),
        dst = path.join(docs, now);
      step = `moving docs/${old} -> docs/${now}`;
      const missing: string[] = [];
      for (let d = path.dirname(dst); !fs.existsSync(d); d = path.dirname(d)) missing.unshift(d);
      for (const d of missing) {
        fs.mkdirSync(d);
        made.push(d);
      }
      renameRetry(src, dst, { dropTmp: false });
      done.push([src, dst]);
    }
    step = "rewriting the ledger / area lines";
    if (ledger) {
      keep(docsPaths(root).ledger);
      ledger();
    }
    if (areas) put(areas);
  } catch (e) {
    const stuck: string[] = [];
    for (const [src, dst] of done.reverse()) {
      try {
        renameRetry(dst, src, { dropTmp: false });
      } catch (back) {
        stuck.push(`docs/${relPosix(dst, docs)} (not moved back: ${(back as Error).message})`);
      }
    }
    for (const [file, bytes] of saved.reverse()) {
      // after the renames: every saved path is in its old place again
      try {
        fs.writeFileSync(file, bytes);
      } catch (back) {
        stuck.push(`${file} (old bytes not restored: ${(back as Error).message})`);
      }
    }
    for (const d of made.reverse())
      try {
        fs.rmdirSync(d);
      } catch {} // holds what could not be moved back
    throw new Refusal(`${step} failed: ${(e as Error).message}${heldHint(e)}; ${stuck.length ? `restore incomplete, fix by hand: ${stuck.join("; ")}` : "nothing changed"}`);
  } finally {
    for (const s of ["SIGINT", "SIGTERM"] as const) process.off(s, hold);
  }
}

export const main = (argv: readonly string[]): Promise<number> =>
  runCli(
    HELP,
    {
      archive: { type: "boolean" },
      "allow-basename-change": { type: "boolean" },
      "copied-from": { type: "string" },
      write: { type: "boolean" },
    },
    argv,
    async ({ values, positionals }) => {
      if (!positionals.length) throw new UsageError("nothing to move");
      const root = requireRoot(),
        write = values.write === true,
        src = values["copied-from"];
      if (typeof src === "string") rebase(root, src, positionals, write);
      else {
        const pairs = values.archive ? positionals.map(archivePair) : movePairs(positionals);
        await move(root, pairs, { write, renameOk: values["allow-basename-change"] === true });
        await refresh(root, pairs.flat(), { write });
      }
      if (!write) say(`\n${DRY_RUN}`);
      return 0;
    },
  );
