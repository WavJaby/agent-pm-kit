// SPDX-License-Identifier: MIT
// Item state: what the graph, the ledger and git together say about plan items and requests. The one derivation every reader takes.
import path from "node:path";
import { DOCS_TABLE, docsPaths } from "../paths.ts";
import { lookup, splitId, type Graph } from "./graph.ts";
import { commitsOf } from "./ledger.ts";
import { dispatchNodes, EVIDENCE_DIR, git, isArchived, readLedger, runningDispatches, type LedgerRow } from "./project.ts";

const { PLAN, PRIVATE } = DOCS_TABLE;

/** The branch commits must reach to count as landed: origin/HEAD's target, else main, else master. ref: as git shortens it (`origin/main`); name: without `origin/`; null when none exists. */
export async function defaultBranch(code: string): Promise<{ ref: string; name: string; tip: string } | null> {
  const listed = (await git(code, ["for-each-ref", "--format=%(refname)%09%(symref)%09%(objectname)", "refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"])) ?? "";
  const refs = new Map(
    listed
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("\t") as [string, string, string])
      .map(([ref, target, tip]) => [ref, { ref: (target || ref).replace(/^refs\/(?:heads|remotes)\//, ""), name: (target || ref).replace(/^refs\/(?:heads|remotes\/origin)\//, ""), tip }]),
  );
  return refs.get("refs/remotes/origin/HEAD") ?? refs.get("refs/heads/main") ?? refs.get("refs/heads/master") ?? null;
}

export type Trunk = { ref: string; commits: ReadonlySet<string> };
const trunks = new Map<string, Promise<Trunk | null>>();
/** The default branch with every commit on it, read once per process: item state and worktrees are judged against the same one. */
export function trunkOf(code: string): Promise<Trunk | null> {
  let trunk = trunks.get(code);
  if (!trunk) trunks.set(code, (trunk = defaultBranch(code).then(async (b) => b && { ref: b.ref, commits: new Set(((await git(code, ["rev-list", b.tip])) ?? "").split("\n").filter(Boolean)) })));
  return trunk;
}

/** landed: on the default branch; review: elsewhere only; gone: no commit of the repository. */
export type Landing = "landed" | "review" | "gone";
/** ledger: its rows; commits: node -> recorded commit; landings: node -> state of its recorded commit, none where no default branch judges it. */
export type State = { ledger: LedgerRow[]; commits: Map<string, string>; landings: Map<string, Landing> };

/** Three git calls however many commits: one existence check, the default branch, one walk of its history (a `merge-base` per commit cost seconds of process starts). */
async function landings(code: string, commits: ReadonlyMap<string, string>): Promise<Map<string, Landing>> {
  if (!commits.size) return new Map();
  const shas = [...new Set(commits.values())];
  const [types, trunk] = await Promise.all([git(code, ["cat-file", "--batch-check=%(objecttype)"], shas.map((s) => `${s}^{commit}\n`).join("")), trunkOf(code)]);
  const answers = (types ?? "").split("\n"),
    present = new Set(shas.filter((_, i) => answers[i] === "commit"));
  return new Map([...commits].flatMap(([node, sha]): [string, Landing][] => (!present.has(sha) ? [[node, "gone"]] : trunk ? [[node, trunk.commits.has(sha) ? "landed" : "review"]] : [])));
}

const states = new WeakMap<Graph, Promise<State>>();
/** The state of g's corpus, read once per graph. Closes the open requests of g whose recorded commit has landed, unless a dispatch of one still runs. */
export function loadState(g: Graph): Promise<State> {
  let state = states.get(g);
  if (!state) states.set(g, (state = readState(g)));
  return state;
}
async function readState(g: Graph): Promise<State> {
  const ledger = readLedger(docsPaths(g.root).ledger);
  const commits = commitsOf(ledger);
  const state = { ledger, commits, landings: await landings(g.code, commits) };
  const running = new Set(
    runningDispatches(ledger)
      .flatMap((r) => dispatchNodes(r).slice(0, 1))
      .map((id) => lookup(g, id) ?? id),
  );
  for (const [id, landing] of state.landings) {
    const n = g.nodes.get(id);
    if (landing === "landed" && n?.type === "request" && n.state === "open" && !running.has(id)) Object.assign(n, { state: "closed", closed_by: commits.get(id) });
  }
  return state;
}

export type ItemState = "open" | "landed" | "dropped" | "review";

/** Every item: an id'd section with an item state or a recorded commit, the two marks that make a section one. An item state left open outranks a landing. */
export function items(g: Graph, state: State): Map<string, ItemState> {
  return new Map(
    g.ofType("section").flatMap((n): [string, ItemState][] => {
      const landing = state.landings.get(n.id);
      if (n.item_state === undefined && landing === undefined) return [];
      return [[n.id, n.item_state?.split(" ")[0] === "dropped" ? "dropped" : n.item_state !== undefined || landing === "gone" ? "open" : landing!]];
    }),
  );
}

/** Archive candidates: live plans where neither the doc nor any descendant (by `parent` edges, and for a README every live doc below its directory) has an open or review item, an open request anchored at it, or a running dispatch on one of its nodes.
 * A plan without items is one too: whether unstarted work is left is not derivable, so a reader decides. */
export function planCandidates(g: Graph, state: State): string[] {
  const docOf = (name: string): string => {
    const id = lookup(g, name);
    return id === null ? (lookup(g, splitId(name)[0]) ?? splitId(name)[0]) : (g.nodes.get(id)!.doc ?? id);
  };
  const isLive = (doc: string): boolean => g.is(doc, "doc") && !isArchived(doc) && g.nodes.get(doc)!.status !== "superseded";
  const busy = new Set(
    [
      ...runningDispatches(state.ledger).flatMap(dispatchNodes).map(docOf),
      ...g
        .ofType("request")
        .filter((n) => n.state === "open" && n.at)
        .map((n) => docOf(n.at!)),
      ...[...items(g, state)].filter(([, s]) => s === "open" || s === "review").map(([id]) => g.nodes.get(id)!.doc!),
    ].filter(isLive),
  );
  for (const doc of busy) {
    // grows while it is walked
    for (const e of g.out(doc)) if (e.type === "parent" && g.is(e.to, "doc")) busy.add(e.to);
    if (!isLive(doc)) continue;
    for (let dir = path.posix.dirname(doc); dir !== "." && dir !== PRIVATE; dir = path.posix.dirname(dir)) if (g.nodes.has(`${dir}/README.md`)) busy.add(`${dir}/README.md`);
  }
  return g
    .ofType("doc")
    .filter(({ id, kind, status }) => kind === "plan" && (status === undefined || status === "live") && id.startsWith(`${PLAN}/`) && !id.split("/").slice(0, -1).includes(EVIDENCE_DIR) && !busy.has(id))
    .map((n) => n.id)
    .sort();
}
