// SPDX-License-Identifier: MIT
// Directory listings generated from the frontmatter of what a directory holds (entry: skills/project-docs/tools/docs_readme.mjs).
import fs from "node:fs";
import path from "node:path";
import { migrationMode, realPath } from "../paths.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { runToolBounded } from "../run-tool-core.ts";
import { DRY_RUN, runCli, say } from "./cli.ts";
import { docKind, frontmatter, INDEX_BEGIN, INDEX_END, isPrivate, isUnmanaged, readDoc, Refusal, relPosix, requireRoot, sorted, walkTree, writeDoc } from "./project.ts";

const HELP = `usage: docs_readme.mjs [--write] [DIR ...]

Regenerate a directory's listing from its children's frontmatter. Dry-run by default.

Only the block between the markers is written; prose above and below is the author's:

    <!-- index:begin -->
    | Document | Kind | What it is for |
    ...
    <!-- index:end -->

A directory with nothing to list gets an empty block. A README without markers is skipped and reported: adding them by hand is the opt-in.
A document with no frontmatter is listed with its gap. While \`migration: incremental\` is on, a doc in an older layout gets \` legacy\` after its name.
The public root never names docs/.agent; a subdirectory is listed by its README.

The tools that move or rewrite docs (docs_move, docs_frontmatter, docs_split) regenerate the listings they affect themselves. Run this after creating or editing a doc without them, or when drift reports \`generated-stale\`.

Default: dry-run

  DIR      docs-relative (.agent/plan/x), root-relative (docs/.agent/plan/x) or a path; default: every directory holding a README
  --write  apply; default prints the plan
`;

const README = "README.md";
const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
const docsOf = (root: string): string => path.join(root, "docs");

/** Documents a directory's listing names, by file name. */
const children = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name.endsWith(".md") && e.name !== README && isFile(path.join(dir, e.name))).map((e) => e.name);

/** Ids by letter and number (`R2` before `R10`), before every other name. */
function byId(a: string, b: string): number {
  const key = (name: string): [number, string, number, string] => { const m = /^([A-Z]+)(\d+)([a-z]?)\.md$/.exec(name); return m ? [0, m[1]!, Number(m[2]), m[3]!] : [1, name, 0, ""]; };
  const [x, y] = [key(a), key(b)];
  const i = x.findIndex((v, k) => v !== y[k]);
  return i < 0 ? 0 : x[i]! < y[i]! ? -1 : 1;
}

const ARGV_BUDGET = 12_000; // characters of nodes per call; Windows caps a command line at 32,767
const LEGACY_MS = 300_000; // ends a hang, no performance gate: one judgement of a 770-doc corpus took 7 s

/** The docs-relative names among rels that are still in an older layout; none unless `migration: incremental` is on. The rule is docs_drift's, asked of its CLI. */
async function legacyDocs(root: string, rels: readonly string[]): Promise<Set<string>> {
  const asked = migrationMode(root) === "incremental" ? rels.filter(isPrivate) : []; // a public doc is not ours to lay out
  const found = new Set<string>();
  for (let from = 0, to = 0; from < asked.length; from = to) {
    for (let size = 0; to < asked.length && (to === from || size + asked[to]!.length < ARGV_BUDGET); to++) size += asked[to]!.length + 3;
    const some = asked.slice(from, to);
    const r = await runToolBounded(path.join(PLUGIN_ROOT, "skills", "project-docs", "tools", "docs_drift.py"), ["--legacy", ...some], { cwd: root, timeoutMs: LEGACY_MS });
    if (r.status !== 0) throw new Refusal(`which docs are legacy could not be read (docs_drift.py --legacy): ${r.timedOut ? "timed out" : r.stderr.trim() || r.error}`);
    const lines = r.stdout.split(/\r?\n/);
    for (const rel of some) if (lines.some((l) => l.startsWith(`${rel} `))) found.add(rel);
  }
  return found;
}

/** The listing table of dir; "" when it holds nothing to list. */
function render(root: string, dir: string, legacy: ReadonlySet<string>): string {
  const docs = docsOf(root), parent = relPosix(dir, docs);
  const fields = (file: string): { kind: string | null; line: string | undefined } => {
    const { text } = readDoc(file), front = frontmatter(text);
    const scalar = (name: string): string | undefined => (typeof front[name] === "string" ? front[name] : undefined);
    return { kind: docKind(relPosix(file, docs), text, scalar("kind")), line: scalar("one_line") };
  };
  const rows = children(dir).sort(byId).map((name) => {
    const file = path.join(dir, name), { kind, line } = fields(file);
    return `| [\`${name}\`](${name})${legacy.has(relPosix(file, docs)) ? " legacy" : ""} | ${kind ?? "**?**"} | ${line ?? "**no frontmatter**"} |`;
  });
  const subs = fs.readdirSync(dir).filter((n) => !n.startsWith(".")).map((n) => path.join(dir, n)).filter((d) => {
    const rel = relPosix(d, docs);
    return fs.statSync(d, { throwIfNoEntry: false })?.isDirectory() && !isUnmanaged(rel) && isPrivate(rel) === isPrivate(parent);
  });
  for (const sub of sorted(subs)) {
    const entry = path.join(sub, README), name = `${path.basename(sub)}/`;
    const { kind, line } = isFile(entry) ? fields(entry) : { kind: null, line: "" };
    rows.push(`| [\`${name}\`](${name}) | ${kind ?? "—"} | ${line ?? ""} |`);
  }
  return rows.length ? ["| Document | Kind | What it is for |", "| --- | --- | --- |", ...rows].join("\n") : "";
}

type Listing = { readme: string; text: string | null; newline: "\n" | "\r\n"; next: string; rows: number }; // text null: no markers

/** Every readme with its index block rendered again; the legacy question is asked once for all of them. */
async function regenerate(root: string, readmes: readonly string[]): Promise<Listing[]> {
  const read = readmes.map((readme) => ({ readme, ...readDoc(readme) })).map((r) => ({ ...r, marked: r.text.includes(INDEX_BEGIN) && r.text.includes(INDEX_END) }));
  const legacy = await legacyDocs(root, read.filter((r) => r.marked).flatMap(({ readme }) => children(path.dirname(readme)).map((n) => relPosix(path.join(path.dirname(readme), n), docsOf(root)))));
  return read.map(({ readme, text, newline, marked }) => {
    if (!marked) return { readme, text: null, newline, next: text, rows: 0 };
    const head = text.slice(0, text.indexOf(INDEX_BEGIN)), rest = text.slice(head.length + INDEX_BEGIN.length);
    const table = render(root, path.dirname(readme), legacy);
    const end = rest.indexOf(INDEX_END);
    if (end < 0) return { readme, text: null, newline, next: text, rows: 0 }; // the end marker stands before the begin marker
    return { readme, text, newline, next: `${head}${INDEX_BEGIN}\n${table && `${table}\n`}${rest.slice(end)}`, rows: table ? table.split("\n").length - 2 : 0 };
  });
}

/** Keeps the listings current after a tool changed docs: every marked README on the parent chain of each docs-relative path in rels (its own directory lists it, each ancestor lists a subdirectory by its README) is regenerated.
 * Pass the old and the new paths of a move. Creates no README. write false: names those that may change (nothing is written yet, so nothing can be rendered). */
export async function refresh(root: string, rels: readonly string[], { write, quiet = false }: { write: boolean; quiet?: boolean }): Promise<void> {
  const docs = docsOf(root), dirs = new Set<string>();
  for (const rel of rels) {
    const parts = rel.replace(/^\/+|\/+$/g, "").split("/").slice(0, -1);
    for (let i = parts.length; i >= 0; i--) dirs.add(path.join(docs, ...parts.slice(0, i)));
  }
  const readmes = [...dirs].map((d) => path.join(d, README)).filter((f) => isFile(f) && readDoc(f).text.includes(INDEX_BEGIN));
  if (!write) {
    for (const f of readmes) say(`  docs/${relPosix(f, docs)}: index may change -- regenerated on --write`);
    return;
  }
  for (const { readme, text, newline, next } of await regenerate(root, readmes)) {
    if (text === null || next === text) continue;
    writeDoc(readme, next, newline);
    if (!quiet) say(`  docs/${relPosix(readme, docs)}: index regenerated`);
  }
}

/** A directory argument -> its path under docs/. */
function directory(root: string, arg: string): string {
  const docs = realPath(docsOf(root));
  for (const dir of [docsOf(root), root, process.cwd()].map((base) => realPath(path.resolve(base, arg)))) {
    const rel = relPosix(dir, docs);
    if (rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel) && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return path.join(docsOf(root), rel);
  }
  throw new Refusal(`'${arg}' is not a directory under docs/ (docs-relative \`.agent/plan/x\`, root-relative \`docs/.agent/plan/x\` or a path)`);
}

export const main = (argv: readonly string[]): Promise<number> => runCli(HELP, { write: { type: "boolean" } }, argv, async ({ values, positionals }) => {
  const root = requireRoot(), docs = docsOf(root);
  const dirs = positionals.length ? positionals.map((d) => directory(root, d)) : sorted(walkTree(docs, [README]).files.filter((f) => path.basename(f) === README).map((f) => path.dirname(f)));
  const skipped = dirs.filter((d) => !isFile(path.join(d, README))).map((d) => `${relPosix(d, docs) || "."}: no README.md`);
  const listings = await regenerate(root, dirs.map((d) => path.join(d, README)).filter(isFile));
  skipped.push(...listings.filter((l) => l.text === null).map((l) => `${relPosix(l.readme, docs)}: no index markers`));
  const planned = listings.filter((l) => l.text !== null && l.next !== l.text);
  for (const l of planned) say(`  ${relPosix(l.readme, docs).padEnd(40)} ${l.rows} row(s)`);
  if (skipped.length) say([`\n${skipped.length} skipped:`, ...skipped.map((l) => `  ${l}`)].join("\n"));
  say(`\n${planned.length} README(s) to regenerate.`);
  if (!values.write) {
    say(DRY_RUN);
    return 0;
  }
  for (const l of planned) writeDoc(l.readme, l.next, l.newline);
  say(`regenerated ${planned.length} README(s).`);
  return 0;
});
