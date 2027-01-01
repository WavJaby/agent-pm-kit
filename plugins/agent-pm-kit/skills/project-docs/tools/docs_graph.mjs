#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  preview,
  writeStubs
} from "../../../chunks/chunk-ZNQB3NYS.mjs";
import {
  around
} from "../../../chunks/chunk-YHTSS3GM.mjs";
import "../../../chunks/chunk-U2QIVPLY.mjs";
import "../../../chunks/chunk-5HKQR2ZX.mjs";
import "../../../chunks/chunk-7VKFXJSH.mjs";
import {
  build,
  judgeAll,
  lookup,
  short
} from "../../../chunks/chunk-7Z2Y7XLG.mjs";
import "../../../chunks/chunk-GUVAZA3E.mjs";
import "../../../chunks/chunk-E7XBG645.mjs";
import "../../../chunks/chunk-VLGYXELY.mjs";
import {
  UsageError,
  exitCode,
  parseCommand,
  say
} from "../../../chunks/chunk-LSDA6NVX.mjs";
import "../../../chunks/chunk-Z44TYTPB.mjs";
import {
  Refusal,
  git,
  gitRun,
  isArchived,
  isPrivate,
  requireRoot
} from "../../../chunks/chunk-CPVQB5ZM.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import "../../../chunks/chunk-NZAMWIVQ.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  DOCS_TABLE
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/project-docs/candidates.ts
import fs from "node:fs";
import path from "node:path";
var { PRIVATE } = DOCS_TABLE;
var READ_LINES = 2e3;
var READ_BYTES = 25e3 * 4;
var GROWTH_BYTES = Math.round(Math.sqrt(4110 * 11427));
var kb = (bytes) => `${(bytes / 1024).toFixed(1)}KB`;
var bytesOf = (b) => b.toString("latin1").replaceAll("\r", "");
var oneLine = (bytes) => /^one_line:[ \t]*(.*?)[ \t]*$/m.exec(/^---\n([^]*?)\n---\n/.exec(bytes)?.[1] ?? "")?.[1].replace(/^['"]+|['"]+$/g, "") ?? null;
async function history(repo) {
  const log = await git(repo, ["log", "--first-parent", "--diff-merges=first-parent", "-M", "--name-status", "-z", "--format=%x01%H %P", "HEAD"]) ?? "";
  return log.split("").slice(1).map((chunk) => {
    const [head = "", ...fields] = chunk.split("\0"), [sha, ...parents] = head.trim().split(" "), changes = [];
    for (let i = 0; fields[i]?.trim(); ) {
      const status = fields[i].trim()[0], renamed = "RC".includes(status), was = fields[i + 1];
      changes.push({ status, was, file: renamed ? fields[i + 2] : was });
      i += renamed ? 3 : 2;
    }
    return { sha, root: !parents.length, changes };
  });
}
function versions(commits, file) {
  const out = [];
  for (const { sha, root, changes } of commits) {
    const hit = changes.find((c) => c.file === file);
    if (!hit) continue;
    out.push({ sha, file, root });
    if (hit.status === "A") break;
    file = hit.was;
  }
  return out;
}
async function blobs(repo, wanted) {
  const { stdout } = await gitRun(repo, ["cat-file", "--batch"], wanted.map((v) => `${v.sha}:${v.file}
`).join(""));
  let at = 0;
  return wanted.map(() => {
    const end = stdout.indexOf(10, at), [, type, size] = stdout.toString("utf8", at, end).split(" ");
    at = end + 1;
    if (type !== "blob") return null;
    at += Number(size) + 1;
    return bytesOf(stdout.subarray(at - 1 - Number(size), at - 1));
  });
}
function step(w, version, bytes) {
  if (bytes === null || oneLine(bytes) !== oneLine(w.now)) w.left = [];
  else {
    w.base = { bytes: bytes.length, sha: version.sha };
    w.seen++;
    if (version.root) w.result = { why: "history starts with its current one_line" };
  }
}
async function growths(repo, docs, docsDir) {
  const commits = await history(repo);
  const walks = docs.map((node) => {
    const file = path.join(docsDir, node.id), left = versions(commits, path.relative(repo, file).split(path.sep).join("/"));
    return { node, now: bytesOf(fs.readFileSync(file)), left, base: null, seen: 0, result: left.length ? null : { why: "never committed" } };
  });
  for (let size = 4, open = walks; (open = open.filter((w) => !w.result && w.left.length)).length; size *= 2) {
    const asked = open.flatMap((w) => w.left.splice(0, size).map((version) => ({ w, version }))), got = await blobs(
      repo,
      asked.map((a) => a.version)
    );
    const ended = /* @__PURE__ */ new Set();
    asked.forEach(({ w, version }, i) => {
      if (ended.has(w)) return;
      const before = w.seen;
      step(w, version, got[i]);
      if (w.result || w.seen === before) ended.add(w);
    });
  }
  return walks.map((w) => [w.node, w.result ?? (w.base ? { bytes: w.now.length - w.base.bytes, sha: w.base.sha.slice(0, 7), commits: w.seen - 1 } : { bytes: 0, sha: "", commits: 0 })]);
}
async function candidates(g) {
  const docs = g.ofType("doc").filter((n) => n.one_line && !isArchived(n.id)).sort((a, b) => a.id < b.id ? -1 : 1);
  const own = path.join(g.docs, PRIVATE), apart = fs.existsSync(path.join(own, ".git"));
  const [inside, outside] = [docs.filter((n) => apart && isPrivate(n.id)), docs.filter((n) => !(apart && isPrivate(n.id)))];
  const found = new Map((await Promise.all([growths(own, inside, g.docs), growths(g.root, outside, g.docs)])).flat());
  const size = docs.filter((n) => n.lines > READ_LINES || n.bytes > READ_BYTES).map((n) => `size   ${short(g, n.id)}  ${kb(n.bytes)} ${n.lines}L  ${n.one_line}`);
  const grown = docs.flatMap((n) => {
    const r = found.get(n);
    return "bytes" in r && r.bytes >= GROWTH_BYTES ? [`growth ${short(g, n.id)}  +${kb(r.bytes)} since ${r.sha} (${r.commits} commits)  ${n.one_line}`] : [];
  });
  return [
    ...size,
    ...grown,
    ...docs.flatMap((n) => {
      const r = found.get(n);
      return "why" in r ? [`unmeasurable  ${short(g, n.id)}  ${r.why}`] : [];
    })
  ];
}

// plugins/agent-pm-kit/lib/project-docs/graph-tool.ts
var HELP = `usage: docs_graph.mjs [--code-root DIR] COMMAND ...

The docs as a graph: walk edges to get oriented instead of writing greps.

  around NODE... [--depth N] [--best-effort]  each node's parent chain, children, neighbours and code status, one line each, and what to read for it
  json                                        the whole graph
  path A B                                    shortest path over all edges, either direction: \`A -type-> B\`, \`A <-type- B\`; exit 1 when there is none
  candidates                                  live docs to split, by size and growth: nominations, a reader judges
  modules [DIR...] [--no-candidates] [--write-stubs]  the module tree the code proposes (cut to DIR, code-root-relative), section -> module map, plan items, what a migration leaves to do

Nodes (id = what NODE accepts, a leading \`.agent/\` optional):
  doc      docs-relative path                  .agent/plan/x/README.md
  section  doc#ID, a heading's section id      .agent/plan/x/README.md#S1
  code     cited path, or path#Symbol          src/a.c, src/m.py#K.g (\`around\` takes an uncited one too)
  request  \`req:<n>\`, a manager request        req:41 (ledger rows, written by \`docs_state.mjs rec\`)
  data     docs-relative .csv / .jsonl         .agent/plan/x/evidence/runs.csv

Edges (from -> to):
  parent    doc -> doc, section -> doc, symbol -> file, split part -> request (\`source\` = location, frontmatter, section, file, split)
  link      doc -> doc / doc#ID    markdown link
  mention   doc -> doc             backticked \`dir/x.md\` that resolves as a path
  cites     doc -> code            a code citation, with its state (docs_links.mjs)
  cites     section|doc -> data    a \`data:\` marker or a link; OK, STALE (the data changed after the doc), GONE
  cites     section|doc -> request  a \`req:<n>\` in prose or inline code, from the innermost id'd section; it never closes a request
  relation  doc -> doc             frontmatter \`relations:\` {type, to}, \`superseded_by\`, \`derived_from\`
  folded    request -> request     a duplicate, folded into another
A link to a missing doc is \`docs_drift\`'s \`dangling\`, not repeated here.

around prints per node (blocks split by a blank line):
  node <id> <kind> <status> <size> <date>  doc \`<KB> <lines>L\`, section and symbol \`L<first>-<end>\`, file \`<lines>L\`
  read: Read <path> offset=<a> limit=<n>  what to read: a span; a doc's sections; a file whole or its top-level symbols; for a request the sections citing it and the code they cite. At most 150 lines per node, the rest named
  calls (same file):                    a symbol's same-file callees, one level: header and first doc line
  up <parent> / down <child>            the chain, nearest first; the children
  text <date> before: "<old>"           a reworded request: the texts it replaced
  msg <key> <date>                      a request's messages, then the words from the local transcript: \`| \` text, \`> quote -- comment\`, \`? question -> answer\`; \`(<why>)\` = no words, bare = the lookup failed
  decision <date> <key> <record>        a request's decisions, newest first, ahead of its messages; \`folded into\`, \`split into\`, \`fold\`: what became of it
  code|data <STATE> <other> [detail]    a doc's citations; for a code or data node, who cites it
  <d> out|in <type>[:<rel>] <other> [L<line>] [via <id>]  d = hops
<date>: of a doc, section or data node, when its content is from: \`measured:\`, else the newest ISO date in the headings (a section: its own heading, else the doc's \`measured:\`); data: a date in the file name; \`undated\`. Never a commit or file date.
Neighbour lines end with it too; within one hop and direction the newest come first, undated last.
While \`migration: incremental\` is on, node, up and down lines of a doc in an older layout end \` legacy (<reason>)\`.
A stale symbol prints a did-you-mean and the file's outline.

json: {schema: 1, nodes: [{id, type, ...}], edges: [{from, to, type, line?, rel?, state?, detail?, source?}], findings: [text]}
  doc: title, kind, status, one_line, date, bytes, lines; section: doc, line, end, title, date; data: date (no date: undated); code: lines, or line and end; request: text, texts, msgs, at, state, closed_by, reason, into, decisions, decided
  from the ledger's \`state\` and \`away\` rows: item_state, item_state_at, away [{date, text}]

candidates: \`size\` = more than one Read takes; \`growth\` = bytes added since the one_line took its value; \`unmeasurable\` = no usable history

Reads: docs/, the ledger, git history of the code root and of the repos holding the docs; for a request the local session transcripts
Writes: --write-stubs: the stub doc of every proposed module that has none, and the listings above it
Default: read-only

  --code-root DIR  code checkout the docs cite; default: the first line of docs/.agent/.code-root, else the project root
  --depth N        hops of neighbours (default 1)
  --best-effort    an id that resolves to nothing prints \`error <id>: <reason>\` in its place (exit 0)
  --no-candidates  skip the search for the commits of open items (faster)
`;
var flag = { type: "boolean" };
var COMMANDS = {
  around: { usage: "docs_graph.mjs around NODE... [--depth N] [--best-effort]", args: [1, Infinity], options: { depth: { type: "string" }, "best-effort": flag } },
  json: { usage: "docs_graph.mjs json" },
  path: { usage: "docs_graph.mjs path A B", args: [2, 2] },
  candidates: { usage: "docs_graph.mjs candidates" },
  modules: { usage: "docs_graph.mjs modules [DIR...] [--no-candidates] [--write-stubs]", args: [0, Infinity], options: { "no-candidates": flag, "write-stubs": flag } }
};
function pathBetween(g, a, b) {
  const adjacent = new Map([...g.nodes.keys()].map((id) => [id, []]));
  for (const edge of g.edges)
    for (const [from, to] of [
      [edge.from, edge.to],
      [edge.to, edge.from]
    ])
      adjacent.get(from)?.push({ edge, from, to });
  const by = /* @__PURE__ */ new Map([[a, null]]);
  for (const id of by.keys()) {
    if (id === b) break;
    for (const step2 of adjacent.get(id) ?? []) if (!by.has(step2.to)) by.set(step2.to, step2);
  }
  if (!by.has(b)) return null;
  const steps = [];
  for (let step2 = by.get(b); step2; step2 = by.get(step2.from)) {
    const kind = `${step2.edge.type}${step2.edge.rel ? `:${step2.edge.rel}` : ""}`;
    steps.unshift(`${short(g, step2.from)} ${step2.from === step2.edge.from ? `-${kind}->` : `<-${kind}-`} ${short(g, step2.to)}`);
  }
  return steps.length ? steps : [short(g, a)];
}
function find(g, name) {
  const id = lookup(g, name);
  if (id === null) throw new Refusal(`no node \`${name}\` (a doc path, doc#Section, or a cited code path)`);
  return id;
}
var main = (argv) => exitCode(async () => {
  const parsed = parseCommand(argv, COMMANDS, { "code-root": { type: "string" } });
  if (!parsed) {
    process.stdout.write(HELP);
    return 0;
  }
  const { args, values: v } = parsed, command = parsed.command, codeRoot = v["code-root"];
  if (command === "around") {
    const depth = String(v.depth ?? 1);
    if (!/^[1-9]\d*$/.test(depth)) throw new UsageError(`--depth ${depth}: a number of hops, 1 or more`);
    say(await around(process.cwd(), args, { depth: Number(depth), bestEffort: v["best-effort"] === true, codeRoot }));
    return 0;
  }
  const g = build(requireRoot(), codeRoot);
  if (command === "candidates") say((await candidates(g)).join("\n") || "none");
  else if (command === "modules") {
    const { lines, tree } = await preview(g, args, { search: !v["no-candidates"] });
    say([...lines, ...v["write-stubs"] ? ["", `wrote ${await writeStubs(g, tree)} stub(s)`] : []].join("\n"));
  } else {
    await judgeAll(g);
    if (command === "json") say(JSON.stringify(g, null, 1));
    else {
      const steps = pathBetween(g, find(g, args[0]), find(g, args[1]));
      say(steps?.join("\n") ?? "no path");
      return steps ? 0 : 1;
    }
  }
  return 0;
});

// plugins/agent-pm-kit/skills/project-docs/tools/docs_graph.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=docs_graph.mjs.map
