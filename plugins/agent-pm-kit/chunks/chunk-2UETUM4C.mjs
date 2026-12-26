import {
  MODULE,
  backendFor
} from "./chunk-VLGYXELY.mjs";
import {
  UsageError,
  runCli,
  say
} from "./chunk-R5YPHG3R.mjs";
import {
  FRONTMATTER,
  Refusal,
  codeCitations,
  codeRoot,
  corpusDocs,
  externalRoots,
  frontmatter,
  git,
  instructionFiles,
  isArchived,
  isOwn,
  ownRoots,
  readDoc,
  relPosix,
  requireRoot,
  writeDoc
} from "./chunk-GU7OSSWG.mjs";
import {
  DOCS_TABLE,
  realPath
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/links.ts
import fs from "node:fs";
import path from "node:path";
var HELP = `usage: docs_links.mjs [--code-root DIR] (check [--since BASE] [--json] [--all] [DOC ...] | affirm [--at REV] DOC)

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
var STATES = ["OK", "CHANGED", "GONE", "MOVED", "UNRESOLVED", "LINE"];
var CLOSED_STATUS = ["done", "superseded"];
var isFile = (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
var textOf = (file) => fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
var scalar = (text, name) => {
  const v = frontmatter(text)[name];
  return typeof v === "string" ? v : "";
};
var inDocs = (root, file) => {
  const rel = relPosix(file, path.join(root, "docs"));
  return rel.startsWith("../") || path.isAbsolute(rel) ? null : rel;
};
var label = (root, file) => inDocs(root, file) ?? relPosix(file, root);
function isLive(root, file) {
  const rel = inDocs(root, file);
  return !(rel !== null && isArchived(rel)) && !CLOSED_STATUS.includes(scalar(textOf(file), "status").split(/\s/)[0].replace(/,+$/, "").toLowerCase());
}
var defaultDocs = (root) => [...corpusDocs(root), ...instructionFiles(root)].filter((f) => isLive(root, f));
function namedDoc(root, name) {
  const file = [process.cwd(), path.join(root, "docs"), root].map((base) => path.resolve(base, name)).find(isFile);
  if (file === void 0) throw new Refusal(`no such document: ${name}`);
  return realPath(file);
}
function citedIn(root, file, text) {
  const beside = inDocs(root, file) !== null;
  return { citations: codeCitations(text, (target) => beside && isFile(path.join(path.dirname(file), target))), codeAt: scalar(text, "code_at") || null };
}
var load = (root, files) => new Map(files.map((file) => [label(root, file), citedIn(root, file, textOf(file))]));
var lines = (out) => (out ?? "").split("\n").filter(Boolean);
var withDirs = (file) => file.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));
async function changedSince(code, base, paths) {
  if (!paths.length) return /* @__PURE__ */ new Set();
  const [diff, untracked] = await Promise.all([git(code, ["diff", "--relative", "--name-only", `${base}^{commit}`]), git(code, ["ls-files", "--others", "--exclude-standard"])]);
  if (diff === null) return null;
  const names = new Set([...lines(diff), ...lines(untracked)].flatMap(withDirs));
  return new Set(paths.filter((p) => names.has(p)));
}
async function removed(code, names) {
  const found = /* @__PURE__ */ new Map();
  if (!names.length) return found;
  const inHead = new Set(lines(await git(code, ["ls-tree", "-r", "--name-only", "HEAD"])).flatMap(withDirs));
  for (const n of names) if (inHead.has(n)) found.set(n, { sha: "worktree", date: null });
  const asked = new Set(names.filter((n) => !found.has(n)));
  if (!asked.size) return found;
  const log = await git(code, ["log", "--relative", "--no-renames", "--diff-filter=D", "--name-status", "--format=%x01%h %as", "--stdin"], `HEAD
--
${[...asked].sort().join("\n")}
`);
  let sha = "", date = "";
  for (const line of lines(log)) {
    if (line.startsWith("")) [sha, date] = line.slice(1).split(" ");
    else if (line.startsWith("D	")) {
      for (const n of withDirs(line.slice(2))) if (asked.has(n) && !found.has(n)) found.set(n, { sha, date });
    }
  }
  const shas = [...new Set([...found.values()].map((f) => f.sha))].filter((s) => s !== "worktree").sort();
  for (const line of lines(shas.length ? await git(code, ["show", "--relative", "-M", "--name-status", "--format=%x01%h", ...shas]) : null)) {
    if (line.startsWith("")) sha = line.slice(1);
    else if (line.startsWith("R")) {
      const [, old, now] = line.split("	"), fate = found.get(old);
      if (fate?.sha === sha) fate.new = now;
    }
  }
  return found;
}
var GROUP = /<[^<>]*>|\([^()]*\)|\[[^[\]]*\]/g;
function owner(key) {
  let depth = 0, cut = 0;
  for (let i = 0; i < key.length; i++) {
    const c = key[i];
    if ("(<[".includes(c)) depth++;
    else if (c === ")" || c === "]" || c === ">" && key[i - 1] !== "-")
      depth--;
    else if (c === "." && depth === 0) cut = i;
  }
  return key.slice(0, cut);
}
function shared(a, b) {
  let size = 0, atA = 0, atB = 0, above = [];
  for (let i = 0; i < a.length; i++) {
    const row = [];
    for (let j = 0; j < b.length; j++) {
      if (a[i] !== b[j]) continue;
      const run = row[j] = (above[j - 1] ?? 0) + 1;
      if (run > size) [size, atA, atB] = [run, i - run + 1, j - run + 1];
    }
    above = row;
  }
  return size && size + shared(a.slice(0, atA), b.slice(0, atB)) + shared(a.slice(atA + size), b.slice(atB + size));
}
var CLOSE = 0.6;
var CLOSEST = 3;
function closest(word, names) {
  const like = (n, common) => 2 * common / (n.length + word.length || 1);
  return [...names].filter((n) => like(n, Math.min(n.length, word.length)) >= CLOSE).map((n) => ({ n, score: like(n, shared(n, word)) })).filter(({ score }) => score >= CLOSE).sort((x, y) => y.score - x.score || (x.n < y.n ? 1 : -1)).slice(0, CLOSEST).map(({ n }) => n);
}
var Symbols = class {
  #code;
  #tables = /* @__PURE__ */ new Map();
  constructor(code) {
    this.#code = code;
  }
  /** Qualified name -> symbol, the module left out; a string: why its symbols cannot resolve; null: no language owns it, or no file. */
  table(file) {
    let table = this.#tables.get(file);
    if (!table) this.#tables.set(file, table = this.#read(path.join(this.#code, file)));
    return table;
  }
  async #read(file) {
    const backend = isFile(file) ? await backendFor(file) : null;
    if (!backend) return null;
    try {
      const known = backend.parse(readDoc(file).text.replace(/^\ufeff/, ""));
      known.delete(MODULE);
      return known;
    } catch (e) {
      return `source does not parse: ${e.message}`;
    }
  }
  /** Why the symbol does not resolve; null: found, or not checkable. */
  async lookup(file, symbol) {
    const known = await this.table(file);
    if (known === null || typeof known === "string") return known;
    if (known.has(symbol)) return null;
    const close = closest(symbol, known.keys());
    return `symbol not found${close.length ? `; did you mean ${close.join(", ")}` : ""}`;
  }
  /** 1-based inclusive lines of a symbol; null: not found, or not checkable. */
  async span(file, symbol) {
    const known = await this.table(file), sym = known instanceof Map ? known.get(symbol) : void 0;
    return sym ? [sym.line, sym.end] : null;
  }
  /** The top-level and class-member symbols of a file by line; [] when not checkable. */
  async outline(file) {
    const known = await this.table(file);
    if (!(known instanceof Map)) return [];
    const shown = (key) => {
      let parent = owner(key);
      for (let bare = ""; parent && !known.has(parent) && (bare = parent.replace(GROUP, "")) !== parent; ) parent = bare;
      return !parent || known.get(parent)?.kind === "class";
    };
    return [...known].filter(([key]) => shown(key)).sort(([, a], [, b]) => a.line - b.line);
  }
};
async function resolve(root, code, docs, { since = null, symbols = new Symbols(code) } = {}) {
  const external = externalRoots(root).map(({ dir }) => dir);
  const all = [...docs].flatMap(([doc, { citations, codeAt }]) => citations.map((c) => ({ doc, c, base: codeAt ?? since })));
  const paths = new Set(all.map(({ c }) => c.path)), present = new Set([...paths].filter((p) => fs.existsSync(path.join(code, p))));
  for (const p of paths) if (!present.has(p) && external.some((dir) => fs.existsSync(path.join(dir, p)))) paths.delete(p);
  const gone = await removed(
    code,
    [...paths].filter((p) => !present.has(p))
  );
  const inRange = since === null ? null : await changedSince(code, since, [...paths]);
  if (since !== null && inRange === null) throw new Refusal(`--since ${since}: not a commit in ${code}`);
  const changed = /* @__PURE__ */ new Map();
  for (const base of new Set(all.map((x) => x.base)))
    if (base !== null)
      changed.set(
        base,
        await changedSince(
          code,
          base,
          all.filter((x) => x.base === base && present.has(x.c.path)).map((x) => x.c.path)
        )
      );
  const judge = async (c, base) => {
    if (c.refused) return { state: "LINE", detail: { reason: `line citation refused; cite ${c.path}#<Symbol>` } };
    if (!present.has(c.path)) {
      const fate = gone.get(c.path);
      if (fate) return { state: fate.new === void 0 ? "GONE" : "MOVED", detail: fate };
      return c.form === "link" ? { state: "UNRESOLVED", detail: { reason: "no such path, never in HEAD's history" } } : null;
    }
    const reason = c.symbol === null ? null : await symbols.lookup(c.path, c.symbol);
    if (reason !== null) return { state: "UNRESOLVED", detail: { reason } };
    if (base === null) return { state: "OK", detail: {} };
    const since2 = changed.get(base);
    if (!since2) return { state: "UNRESOLVED", detail: { reason: `code_at ${base} is not a commit in the code root` } };
    return since2.has(c.path) ? { state: "CHANGED", detail: { since: base } } : { state: "OK", detail: {} };
  };
  const rows = [];
  for (const { doc, c, base } of all) {
    if (!paths.has(c.path) || inRange && !inRange.has(c.path)) continue;
    const judged = await judge(c, base);
    if (judged) rows.push({ doc, path: c.path, symbol: c.symbol, form: c.form, line: c.line, ...judged });
  }
  return rows;
}
var why = ({ state, detail: d }) => state === "GONE" ? `deleted in ${d.sha}${d.date ? ` (${d.date})` : ""}` : state === "MOVED" ? `renamed to \`${d.new}\` in ${d.sha} (${d.date})` : state === "CHANGED" ? `changed since ${d.since.slice(0, 12)}` : d.reason ?? "";
function report(rows, docs, all = false) {
  const bad = rows.filter((r) => r.state !== "OK");
  for (const r of all ? rows : bad) say(`  ${r.state.padEnd(10)} ${r.doc}:${r.line}  \`${r.path}${r.symbol === null ? "" : `#${r.symbol}`}\`  ${why(r)}`.trimEnd());
  const counts = STATES.map((s) => [s, rows.filter((r) => r.state === s).length]).filter(([s, n]) => n || s === "OK");
  say(`${docs} docs, ${rows.length} citations: ${counts.map((c) => c.join(" ")).join(", ")}`);
  return bad.length ? 1 : 0;
}
function setCodeAt(file, sha) {
  const { text, newline } = readDoc(file), block = FRONTMATTER.exec(text), field = `code_at: ${sha}`;
  const front = !block ? field : /^code_at:/m.test(block[1]) ? block[1].replace(/^code_at:.*$/m, field) : `${block[1]}
${field}`;
  writeDoc(file, `---
${front}
---
${text.slice(block?.[0].length ?? 0)}`, newline);
}
async function affirm(root, code, file, rev) {
  const doc = label(root, file);
  if (inDocs(root, file) !== null && isOwn(doc, ownRoots(root))) throw new Refusal(`affirm: ${doc}: the project's own docs (an own-docs root in .external-roots) are read-only`);
  const sha = (await git(code, ["rev-parse", "--verify", `${rev}^{commit}`]))?.trim();
  if (!sha) throw new Refusal(`affirm: ${rev} is not a commit in ${code}`);
  if (await git(code, ["merge-base", "--is-ancestor", sha, "HEAD"]) === null) throw new Refusal(`affirm: ${rev} is not in HEAD's history -- a doc is never ahead of the code it describes`);
  const citations = load(root, [file]).get(doc).citations;
  const there = [...new Set(citations.map((c) => c.path))].filter((p) => fs.existsSync(path.join(code, p)));
  const dirty = there.length ? await git(code, ["status", "--porcelain", "--", ...there]) : null;
  if (dirty?.trim()) throw new Refusal(`affirm: cited paths have uncommitted changes -- commit the code first:
${dirty.trimEnd()}`);
  const bad = (await resolve(root, code, /* @__PURE__ */ new Map([[doc, { citations, codeAt: sha }]]))).filter((r) => r.state !== "OK");
  if (bad.length) {
    say(`affirm: ${doc} has citations that do not resolve at ${sha.slice(0, 12)}; fix them first:`);
    return report(bad, 1);
  }
  setCodeAt(file, sha);
  say(`${doc}: code_at = ${sha}`);
  return 0;
}
var TAKES = { check: ["since", "json", "all"], affirm: ["at"] };
var main = (argv) => runCli(
  HELP,
  {
    "code-root": { type: "string" },
    since: { type: "string" },
    json: { type: "boolean" },
    all: { type: "boolean" },
    at: { type: "string" }
  },
  argv,
  async ({ values, positionals: [command = "", ...names] }) => {
    const takes = TAKES[command];
    if (!takes) throw new UsageError(`a command is required: ${Object.keys(TAKES).join(" or ")}`);
    const foreign = Object.keys(values).find((v) => v !== "code-root" && !takes.includes(v));
    if (foreign !== void 0) throw new UsageError(`${command} takes no --${foreign}`);
    if (command === "affirm" && names.length !== 1) throw new UsageError("affirm takes one DOC");
    const root = requireRoot(), code = codeRoot(root, values["code-root"]);
    if (!fs.statSync(code, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal(`code root ${code} is not a directory`);
    if (command === "affirm") return affirm(root, code, namedDoc(root, names[0]), values.at ?? "HEAD");
    const docs = load(root, names.length ? names.map((n) => namedDoc(root, n)) : defaultDocs(root));
    const rows = await resolve(root, code, docs, { since: values.since ?? null });
    if (!values.json) return report(rows, docs.size, values.all === true);
    say(JSON.stringify({ docs: docs.size, citations: rows }, null, 1));
    return rows.some((r) => r.state !== "OK") ? 1 : 0;
  }
);

export {
  citedIn,
  closest,
  Symbols,
  resolve,
  main
};
//# sourceMappingURL=chunk-2UETUM4C.mjs.map
