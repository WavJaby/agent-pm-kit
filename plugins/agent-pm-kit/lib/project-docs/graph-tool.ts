// SPDX-License-Identifier: MIT
// Command line of the docs graph (entry: skills/project-docs/tools/docs_graph.mjs).
import { around } from "./around.ts";
import { candidates } from "./candidates.ts";
import { exitCode, parseCommand, say, UsageError, type Command } from "./cli.ts";
import { build, judgeAll, lookup, short, type Edge, type Graph } from "./graph.ts";
import { preview, writeStubs } from "./modules.ts";
import { Refusal, requireRoot } from "./project.ts";

const HELP = `usage: docs_graph.mjs [--code-root DIR] COMMAND ...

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

const flag = { type: "boolean" } as const;
const COMMANDS = {
  around: { usage: "docs_graph.mjs around NODE... [--depth N] [--best-effort]", args: [1, Infinity], options: { depth: { type: "string" }, "best-effort": flag } },
  json: { usage: "docs_graph.mjs json" },
  path: { usage: "docs_graph.mjs path A B", args: [2, 2] },
  candidates: { usage: "docs_graph.mjs candidates" },
  modules: { usage: "docs_graph.mjs modules [DIR...] [--no-candidates] [--write-stubs]", args: [0, Infinity], options: { "no-candidates": flag, "write-stubs": flag } },
} satisfies Record<string, Command>;

/** The steps of a shortest path between two node ids; null: none. */
function pathBetween(g: Graph, a: string, b: string): string[] | null {
  const adjacent = new Map([...g.nodes.keys()].map((id) => [id, [] as { edge: Edge; from: string; to: string }[]]));
  for (const edge of g.edges)
    for (const [from, to] of [
      [edge.from, edge.to],
      [edge.to, edge.from],
    ] as const)
      adjacent.get(from)?.push({ edge, from, to });
  const by = new Map<string, { edge: Edge; from: string; to: string } | null>([[a, null]]);
  for (const id of by.keys()) {
    // grows while it is walked: breadth first
    if (id === b) break;
    for (const step of adjacent.get(id) ?? []) if (!by.has(step.to)) by.set(step.to, step);
  }
  if (!by.has(b)) return null;
  const steps: string[] = [];
  for (let step = by.get(b); step; step = by.get(step.from)) {
    const kind = `${step.edge.type}${step.edge.rel ? `:${step.edge.rel}` : ""}`;
    steps.unshift(`${short(g, step.from)} ${step.from === step.edge.from ? `-${kind}->` : `<-${kind}-`} ${short(g, step.to)}`);
  }
  return steps.length ? steps : [short(g, a)];
}

function find(g: Graph, name: string): string {
  const id = lookup(g, name);
  if (id === null) throw new Refusal(`no node \`${name}\` (a doc path, doc#Section, or a cited code path)`);
  return id;
}

export const main = (argv: readonly string[]): Promise<number> =>
  exitCode(async () => {
    const parsed = parseCommand(argv, COMMANDS, { "code-root": { type: "string" } });
    if (!parsed) {
      process.stdout.write(HELP);
      return 0;
    }
    const { args, values: v } = parsed,
      command = parsed.command as keyof typeof COMMANDS,
      codeRoot = v["code-root"] as string | undefined;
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
      say([...lines, ...(v["write-stubs"] ? ["", `wrote ${await writeStubs(g, tree)} stub(s)`] : [])].join("\n"));
    } else {
      await judgeAll(g);
      if (command === "json") say(JSON.stringify(g, null, 1));
      else {
        const steps = pathBetween(g, find(g, args[0]!), find(g, args[1]!));
        say(steps?.join("\n") ?? "no path");
        return steps ? 0 : 1;
      }
    }
    return 0;
  });
