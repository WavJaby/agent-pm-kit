import {
  Layout
} from "./chunk-KVNIKE5K.mjs";
import {
  build
} from "./chunk-JMXD4LL6.mjs";
import {
  DRY_RUN,
  runCli,
  say
} from "./chunk-R5YPHG3R.mjs";
import {
  INDEX_BEGIN,
  INDEX_END,
  Refusal,
  docKind,
  frontmatter,
  isPrivate,
  isUnmanaged,
  readDoc,
  relPosix,
  requireRoot,
  sorted,
  walkTree,
  writeDoc
} from "./chunk-GU7OSSWG.mjs";
import {
  migrationMode,
  realPath
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/readme.ts
import fs from "node:fs";
import path from "node:path";
var HELP = `usage: docs_readme.mjs [--write] [DIR ...]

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
var README = "README.md";
var isFile = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
var docsOf = (root) => path.join(root, "docs");
var children = (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name.endsWith(".md") && e.name !== README && isFile(path.join(dir, e.name))).map((e) => e.name);
function byId(a, b) {
  const key = (name) => {
    const m = /^([A-Z]+)(\d+)([a-z]?)\.md$/.exec(name);
    return m ? [0, m[1], Number(m[2]), m[3]] : [1, name, 0, ""];
  };
  const [x, y] = [key(a), key(b)];
  const i = x.findIndex((v, k) => v !== y[k]);
  return i < 0 ? 0 : x[i] < y[i] ? -1 : 1;
}
function render(root, dir, legacy) {
  const docs = docsOf(root), parent = relPosix(dir, docs);
  const fields = (file) => {
    const { text } = readDoc(file), front = frontmatter(text);
    const scalar = (name) => typeof front[name] === "string" ? front[name] : void 0;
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
    rows.push(`| [\`${name}\`](${name}) | ${kind ?? "\u2014"} | ${line ?? ""} |`);
  }
  return rows.length ? ["| Document | Kind | What it is for |", "| --- | --- | --- |", ...rows].join("\n") : "";
}
async function regenerate(root, readmes, graph = () => build(root)) {
  const read = readmes.map((readme) => ({ readme, ...readDoc(readme) })).map((r) => ({ ...r, marked: r.text.includes(INDEX_BEGIN) && r.text.includes(INDEX_END) }));
  const listed = read.filter((r) => r.marked).flatMap(({ readme }) => children(path.dirname(readme)).map((n) => relPosix(path.join(path.dirname(readme), n), docsOf(root))));
  const legacy = migrationMode(root) === "incremental" ? await new Layout(graph()).legacy(listed) : /* @__PURE__ */ new Map();
  return read.map(({ readme, text, newline, marked }) => {
    if (!marked) return { readme, text: null, newline, next: text, rows: 0 };
    const head = text.slice(0, text.indexOf(INDEX_BEGIN)), rest = text.slice(head.length + INDEX_BEGIN.length);
    const table = render(root, path.dirname(readme), legacy);
    const end = rest.indexOf(INDEX_END);
    if (end < 0) return { readme, text: null, newline, next: text, rows: 0 };
    return { readme, text, newline, next: `${head}${INDEX_BEGIN}
${table && `${table}
`}${rest.slice(end)}`, rows: table ? table.split("\n").length - 2 : 0 };
  });
}
async function refresh(root, rels, { write, quiet = false }) {
  const docs = docsOf(root), dirs = /* @__PURE__ */ new Set();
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
function directory(root, arg) {
  const docs = realPath(docsOf(root));
  for (const dir of [docsOf(root), root, process.cwd()].map((base) => realPath(path.resolve(base, arg)))) {
    const rel = relPosix(dir, docs);
    if (rel !== ".." && !rel.startsWith("../") && !path.isAbsolute(rel) && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return path.join(docsOf(root), rel);
  }
  throw new Refusal(`'${arg}' is not a directory under docs/ (docs-relative \`.agent/plan/x\`, root-relative \`docs/.agent/plan/x\` or a path)`);
}
var main = (argv) => runCli(HELP, { write: { type: "boolean" } }, argv, async ({ values, positionals }) => {
  const root = requireRoot(), docs = docsOf(root);
  const dirs = positionals.length ? positionals.map((d) => directory(root, d)) : sorted(
    walkTree(docs, [README]).files.filter((f) => path.basename(f) === README).map((f) => path.dirname(f))
  );
  const skipped = dirs.filter((d) => !isFile(path.join(d, README))).map((d) => `${relPosix(d, docs) || "."}: no README.md`);
  const listings = await regenerate(root, dirs.map((d) => path.join(d, README)).filter(isFile));
  skipped.push(...listings.filter((l) => l.text === null).map((l) => `${relPosix(l.readme, docs)}: no index markers`));
  const planned = listings.filter((l) => l.text !== null && l.next !== l.text);
  for (const l of planned) say(`  ${relPosix(l.readme, docs).padEnd(40)} ${l.rows} row(s)`);
  if (skipped.length) say([`
${skipped.length} skipped:`, ...skipped.map((l) => `  ${l}`)].join("\n"));
  say(`
${planned.length} README(s) to regenerate.`);
  if (!values.write) {
    say(DRY_RUN);
    return 0;
  }
  for (const l of planned) writeDoc(l.readme, l.next, l.newline);
  say(`regenerated ${planned.length} README(s).`);
  return 0;
});

export {
  regenerate,
  refresh,
  main
};
//# sourceMappingURL=chunk-5CF3I3FM.mjs.map
