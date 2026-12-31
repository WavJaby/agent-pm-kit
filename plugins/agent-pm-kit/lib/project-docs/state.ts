// SPDX-License-Identifier: MIT
// The project state, derived from the docs graph, the ledger and git on every call; nothing is stored (command line and what each group lists: state-tool.ts; the writes: record.ts, init.ts).
import fs from "node:fs";
import path from "node:path";
import { DOCS_TABLE, docsPaths, migrationMode, optInAt, stateOn } from "../paths.ts";
import { isoSeconds } from "../iso-time.ts";
import { leftoverNotes, openAttempts, projectOf, readRows, type Attempt } from "../routing/log.ts";
import { readStoredMessages } from "./around.ts";
import { backlog } from "./drift.ts";
import { branchesOf, inProgress, landedAt, sameDirKey, unpushed, worktreeSets, type Worktree } from "./git-state.ts";
import { build, ITEM_MARK_TYPES, lookup, short, splitId, UNKNOWN_REQUEST, type Graph, type Node } from "./graph.ts";
import { loadState, planCandidates, trunkOf, type State } from "./items.ts";
import { Layout } from "./layout.ts";
import { commitsOf, handedBack, resolved, rowsOf, running, type DispatchRow } from "./ledger.ts";
import { closest } from "./links.ts";
import { DRAIN_DAYS, drainNext, type Drain } from "./modules.ts";
import { dispatchNodes, drainMode, gitRunner, isArchived, moduleLabel, readLedger, stateProblem, type LedgerRow } from "./project.ts";

export const TOOL = "docs_state.mjs"; // the file the printed commands name
export const OPT_IN = `docs/${DOCS_TABLE.OPT_IN}`;
export const INCREMENTAL = "incremental";
export const MAX_CHARS = 6000; // with context_usage --state it stays under the 10,000 characters a hook may inject
const TEXT_MAX = 100; // a line is a pointer, the node holds the text
export const NEXT_PER_PLAN = 3;
export const CAPS: Partial<Record<Group, number>> = { next: 8, report: 5, git: 8 }; // the groups that grow without anyone owing an action; every line of the others is one
const ROUTING_OLDEST = 3;

const chars = (s: string): number => [...s].length;
export function clip(text: unknown, max = TEXT_MAX): string {
  const all = [
    ...String(text ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .join(" "),
  ];
  return all.length <= max ? all.join("") : `${all.slice(0, max - 3).join("")}...`;
}
const cutWord = (s: string): [string, string] => {
  const i = s.indexOf(" ");
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1).trim()];
};
const keyword = (n: Node | undefined): string => cutWord(n?.item_state ?? "")[0];
/** NaN: absent or malformed. */
const epoch = (iso: unknown): number => (typeof iso === "string" ? isoSeconds(iso) : NaN);
export const nodeOf = (g: Graph, name: string): string => lookup(g, name) ?? name;
/** The item a dispatch works on: its first node. */
export const itemOf = (g: Graph, d: DispatchRow): string | null => {
  const [first] = dispatchNodes(d);
  return first === undefined ? null : nodeOf(g, first);
};
export const isItem = (g: Graph, name: string): boolean => {
  const id = lookup(g, name);
  return g.is(id, "section") || g.is(id, "request");
};

/** What the groups of one `show` read. */
type View = {
  g: Graph;
  state: State;
  plan: string | null;
  capped: boolean;
  /** Docs in an older layout -> why. */
  legacy: ReadonlyMap<string, string>;
  sections: Node[];
  requests: Node[]; // live sections, open requests; of the plan when one is given
  running: DispatchRow[];
  /** Items whose recorded commit is on other branches only -> `<sha7> <branches>`. */
  review: () => Promise<Map<string, { sha: string; branches: string }>>;
};
const about = (v: View, id: string): boolean => {
  const at = v.g.nodes.get(id)?.type === "request" ? v.g.nodes.get(id)!.at : undefined;
  return v.plan === null || [id, at].some((x) => x === v.plan || x?.startsWith(`${v.plan}#`));
};
const name = (v: View, id: string): string => `${short(v.g, id)}${v.legacy.has(splitId(id)[0]) ? " legacy" : ""}`;
const inState = (v: View, word: string): [id: string, text: string][] => [...v.sections, ...v.requests].filter((n) => keyword(n) === word).map((n) => [n.id, cutWord(n.item_state!)[1]]);
const isLive = (g: Graph, doc: string): boolean => !isArchived(doc) && g.nodes.get(doc)?.status !== "superseded";
const byId = <T>(m: ReadonlyMap<string, T>): [string, T][] => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
const livePlans = (g: Graph): Set<string> =>
  new Set(
    g
      .ofType("doc")
      .filter((n) => n.kind === "plan" && (n.status ?? "live") === "live")
      .map((n) => n.id),
  );
const reportNo = (doc: string): number => Number(/R(\d+)\.md$/.exec(doc)?.[1] ?? 0);
const liveReports = (g: Graph): string[] =>
  g
    .ofType("doc")
    .filter((n) => n.kind === "unscheduled-finding" && isLive(g, n.id))
    .map((n) => n.id)
    .sort((a, b) => reportNo(a) - reportNo(b));
const queued = (n: Node): boolean => n.item_state === "queued";

// --- anomalies ---

type Judged = Pick<View, "g" | "state">;
const OPEN_STATES = ["queued", "held", "ask", "manager"];
/** Open states whose commit has landed. One written after the landing was looked at again (a manager action that follows it) and passes; a time that is not known flags. */
async function landedButOpen({ g, state }: Judged): Promise<string[]> {
  const flagged = byId(state.landings)
    .filter(([id, l]) => l === "landed" && OPEN_STATES.includes(keyword(g.nodes.get(id))))
    .map(([id]) => ({ id, sha: state.commits.get(id)! }));
  if (!flagged.length) return [];
  const { ref } = (await trunkOf(g.code))!,
    times = await landedAt(
      g.code,
      flagged.map((f) => f.sha),
      ref,
    );
  return flagged.filter(({ id, sha }) => !(epoch(g.nodes.get(id)!.item_state_at) > times.get(sha)!)).map(({ id, sha }) => `${id}: state \`${keyword(g.nodes.get(id))}\` but commit ${sha} is on ${ref}`);
}

/** `; did you mean ...` for a `doc#Section` whose doc exists, in the doc name as typed; "" when nothing is close. */
export function sectionNear(g: Graph, id: string): string {
  const [head, anchor] = splitId(id),
    doc = lookup(g, head);
  const near =
    doc === null
      ? []
      : closest(
          anchor,
          g
            .ofType("section")
            .filter((n) => n.id.startsWith(`${doc}#`))
            .map((n) => splitId(n.id)[1]),
        );
  return near.length ? `; did you mean ${near.map((s) => `${head}#${s}`).join(", ")}` : "";
}

/** Why a context id of a brief names nothing, judged by its form: `doc.md#ID` and `req:<n>` in the graph, another path in the graph or the code, its symbol where a language backend exists. null: it does, or it is a plain word. */
export async function contextProblem(g: Graph, id: string): Promise<string | null> {
  const [head, symbol] = splitId(id);
  if (/^req:\d+$/.test(id) || (symbol && head.endsWith(".md"))) return isItem(g, id) ? null : `names no id'd section or request${symbol ? sectionNear(g, id) : ""}`;
  if (!/[/.]/.test(head) || (!symbol && lookup(g, head) !== null)) return null;
  const file = path.resolve(g.code, head);
  if (!fs.existsSync(file) && !fs.existsSync(path.resolve(g.root, head))) return "names no file of the code root";
  return symbol && fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? g.symbols.lookup(head, symbol) : null;
}

/** What a brief's `Nodes:` ids name wrongly, one `<id>: <why>` line each; `work <id>: <why>` for the item it works on, which must be an id'd section or a request. */
export async function briefProblems(root: string, work: string | undefined, ids: readonly string[]): Promise<string[]> {
  const g = build(root),
    out: string[] = [];
  if (work && !isItem(g, work)) out.push(`work ${work}: names no id'd section or request${work.includes("#") ? sectionNear(g, work) : ""}`);
  for (const id of ids) {
    const why = await contextProblem(g, id);
    if (why) out.push(`${id}: ${why}`);
  }
  return out;
}

/** Dispatches of a broken brief or without a recorded commit, one line each. Judged from the opt-in on: an append-only ledger could never clear older ones. Context ids only while it runs: a later rename is drift. */
async function dispatchProblems({ g, state: { ledger, commits } }: Judged): Promise<string[]> {
  const since = optInAt(ledger),
    out: string[] = [];
  if (since === null) return out;
  const committed = new Set([...commits.keys()].map((n) => nodeOf(g, n))),
    back = handedBack(ledger),
    done = resolved(ledger),
    ended = new Set(rowsOf(ledger, "report").map((r) => r.id));
  for (const d of rowsOf(ledger, "dispatch")) {
    if (done.has(d.id) || (d.ts && d.ts < since)) continue;
    const [first, ...context] = dispatchNodes(d),
      item = itemOf(g, d) ?? "-",
      problems: string[] = [];
    if (first === undefined) problems.push("brief has no `Nodes:` line");
    else if (!isItem(g, first)) problems.push("names no id'd section or request");
    for (const id of ended.has(d.id) ? [] : context) {
      const why = await contextProblem(g, id);
      if (why) problems.push(`${id}: ${why}`);
    }
    if (first !== undefined && d.role === "implementer" && back.has(d.id) && !committed.has(item)) problems.push("implementer report has no recorded commit");
    const id = String(d.id).slice(-12); // a unique suffix is enough for `resolve`
    if (problems.length) out.push(`${item}: dispatch ${id} ${problems.join("; ")} (clear: rec {"resolve": {"${id}": "<reason>"}})`);
  }
  return out;
}

/** Current `state` and `away` rows that name nothing (a section renamed by hand), and states outside the grammar. */
function markProblems({ g, state: { ledger } }: Judged): string[] {
  const current = new Map<string, { kind: "state" | "away"; node: string; value: string | null }>();
  for (const r of ledger) {
    if ((r.t !== "state" && r.t !== "away") || typeof r.node !== "string") continue;
    const key = `${r.t} ${r.node}`,
      value = (r.t === "state" ? r.value : r.text) ?? null;
    if (r.t === "state" || value === null || (current.get(key)?.value ?? null) === null) {
      if (current.has(key)) current.get(key)!.value = value;
      else current.set(key, { kind: r.t, node: r.node, value });
    }
  }
  return [...current.values()].flatMap(({ kind, node, value }) => {
    if (value === null) return [];
    const id = lookup(g, node),
      types = ITEM_MARK_TYPES[kind]!,
      why = kind === "state" ? stateProblem(value) : null;
    if (id === null || !types.includes(g.nodes.get(id)!.type)) return [`${node}: ${kind} row names no ${types.join(" or ")} of the graph`];
    return why ? [`${node}: state \`${value}\`: ${why}`] : [];
  });
}

/** Queued sections `next` does not read: it takes live plans and reports only. */
function strayQueued({ g, sections }: View): string[] {
  const read = new Set([...livePlans(g), ...liveReports(g)]);
  return sections
    .filter((n) => queued(n) && !read.has(n.doc!))
    .map((n) => {
      const { kind, status } = g.nodes.get(n.doc!)!;
      return `${n.id}: state \`queued\` in a doc that is not a live plan (${kind === "plan" ? `status ${status}` : kind ? `kind ${kind}` : "no kind"}): \`next\` never lists it; move the item into a plan`;
    });
}

/** What the ledger, git and the graph say against each other. */
export async function contradictions(g: Graph, state: State): Promise<string[]> {
  return [
    ...((await trunkOf(g.code)) ? [] : ["no default branch (origin/HEAD, main, master all absent): landing not judged"]),
    ...byId(state.landings)
      .filter(([, l]) => l === "gone")
      .map(([id]) => `${id}: recorded commit ${state.commits.get(id)} is not in the repository`),
    ...(await landedButOpen({ g, state })),
    ...(await dispatchProblems({ g, state })),
    ...markProblems({ g, state }),
  ];
}
async function anomaly(v: View): Promise<string[]> {
  const { g, state, plan } = v,
    all = [...(await contradictions(g, state)), ...g.findings.filter((f) => f.endsWith(UNKNOWN_REQUEST)), ...strayQueued(v)];
  return [...new Set(all)].filter((a) => plan === null || a.startsWith(`${plan}#`) || a.startsWith(`${plan}:`)).map((a) => `! ${a}`);
}

// --- migration and routing ---

async function migration({ g, legacy, capped, plan }: View): Promise<string[]> {
  if (plan !== null) return [];
  const mode = migrationMode(g.root),
    drain = drainMode(g.root),
    out: string[] = [],
    label = `migration ${INCREMENTAL}`;
  let next: Promise<Drain | null> | null = null;
  const pick = (): Promise<Drain | null> => (next ??= drainNext(g, legacy));
  if (mode !== null && mode !== INCREMENTAL) out.push(`migration \`${mode}\`: not a mode (only \`${INCREMENTAL}\`) -- fix the \`migration:\` line of ${OPT_IN}`);
  else if (mode !== null && legacy.size) {
    out.push(`${label}: ${legacy.size} legacy doc(s) left; each task migrates the legacy docs it touches (project-docs references/incremental-migration.md)${capped ? ` -- ${TOOL} show --filter migration lists them` : ""}`);
    if (!capped) out.push(...[...legacy].map(([doc, why]) => `migration ${doc} ${why}`));
  } else if (mode !== null) {
    out.push((await pick()) ? `${label}: no legacy doc left, modules still to migrate: the flag stays until \`drain next\` is none (drain line, or a task on each module)` : `${label} done: no legacy doc left and no module open; the next \`rec\` removes the \`migration:\` line from ${OPT_IN}`);
  }
  if (drain !== null && drain !== "on" && drain !== "off") out.push(`migration-drain \`${drain}\`: not a mode (only \`on\`, \`off\`) -- fix the \`migration-drain:\` line of ${OPT_IN}`);
  else if (drain === "on" && mode === INCREMENTAL) {
    const to = await pick();
    out.push(to ? `drain next: ${moduleLabel(to.module)} (${to.legacy} legacy doc(s), ${to.commits} commits ${DRAIN_DAYS} d)` : "drain next: none -- every module migrated");
  }
  return out;
}

const openHere = (project: string | null): Attempt[] => (project === null ? [] : openAttempts(readRows(), project));

function routing({ plan }: View): string[] {
  const project = plan === null ? projectOf(process.cwd()) : null,
    open = openHere(project),
    notes = project === null ? [] : leftoverNotes(project);
  const oldest = [...new Set(open.toSorted((a, b) => a.t_open - b.t_open).map((a) => a.task))].slice(0, ROUTING_OLDEST);
  return [
    ...(open.length ? [`routing ${open.length} open attempt(s), this project; oldest: ${oldest.join(", ")} (route.mjs audit)`] : []),
    ...(notes.length ? [`routing ${notes.length} leftover state note(s): ${notes.map((n) => `${n.task} (${n.outcome ?? "no outcome"})`).join(", ")}; remove those no continuation will read: route.mjs note --remove ${notes.map((n) => n.task).join(" ")}`] : []),
  ];
}

// --- items ---

const runningLines = (v: View): string[] =>
  v.running.flatMap((d) => {
    const item = itemOf(v.g, d);
    return (item === null ? v.plan === null : about(v, item)) ? [`running ${item === null ? "-" : name(v, item)} ${d.role || "implementer"} ${d.id} ${clip(d.task)}${d.model ? ` ${d.model}` : ""}`] : [];
  });

async function review(v: View): Promise<string[]> {
  const listed = new Set(inState(v, "held").map(([id]) => id)); // their line names the commit
  return [...(await v.review())].filter(([id]) => about(v, id) && !listed.has(id)).map(([id, r]) => `review ${name(v, id)} ${r.sha} ${r.branches}`);
}
const held = async (v: View): Promise<string[]> => {
  const commits = await v.review();
  return inState(v, "held").map(([id, why]) => {
    const r = commits.get(id);
    return `held ${name(v, id)} ${clip(why)}${r ? ` (${r.sha} on ${r.branches})` : ""}`;
  });
};

/** `owed <req>: <section> landed <sha7>` for each open request a landed section cites, until a row that is no message names the request at or after the landing: someone acted on it. sections, doc: only of these sections, of this doc. */
export function owedLines(g: Graph, { ledger, commits, landings }: State, { sections, doc }: { sections?: ReadonlySet<string>; doc?: string | null } = {}): string[] {
  const cites = g.edges.filter((e) => {
    const from = g.nodes.get(e.from),
      to = g.nodes.get(e.to);
    return e.type === "cites" && from?.type === "section" && landings.get(e.from) === "landed" && to?.type === "request" && to.state === "open" && !to.item_state?.startsWith("dropped") && (!sections || sections.has(e.from)) && (doc == null || from.doc === doc);
  });
  if (!cites.length) return [];
  const ids = new Map<string, string>(),
    idOf = (n: string): string => {
      let id = ids.get(n);
      if (id === undefined) ids.set(n, (id = nodeOf(g, n)));
      return id;
    }; // few names over thousands of rows
  const landed = new Map(
      rowsOf(ledger, "commit")
        .filter((r) => typeof r.node === "string")
        .map((r) => [idOf(r.node), epoch(r.ts)]),
    ),
    acted = new Map<string, number>();
  for (const r of ledger) {
    const at = epoch(r.ts);
    if (!Number.isNaN(at)) for (const id of [r.node, ...(r.t === "dispatch" ? dispatchNodes(r).map(idOf) : [])]) if (typeof id === "string") acted.set(id, Math.max(at, acted.get(id) ?? at));
  }
  return [...new Set(cites.filter((e) => !(acted.get(e.to)! >= landed.get(e.from)!)).map((e) => `owed ${e.to}: ${short(g, e.from)} landed ${commits.get(e.from)!.slice(0, 7)}`))];
}
const owed = ({ g, state, plan }: View): string[] => [
  ...owedLines(g, state, { doc: plan }),
  ...planCandidates(g, state)
    .filter((d) => plan === null || d === plan)
    .map((d) => `archive? ${d}: docs_move.mjs --archive ${d}`),
];

const request = (v: View): string[] =>
  v.requests
    .filter((n) => v.state.landings.get(n.id) !== "review" && !n.item_state)
    .map((n) => {
      const [head, text] = n.decided ? [`decided ${(n.decided.ts ?? "").slice(0, 10)}`, n.decided.record] : ["open", n.text];
      return `request ${n.id} ${head}${n.at ? ` @${name(v, n.at)}` : ""} ${JSON.stringify(clip(text))}`;
    });

const away = (v: View): string[] => [...v.g.nodes.values()].filter((n) => ITEM_MARK_TYPES.away!.includes(n.type) && (n.type === "request" || isLive(v.g, n.doc ?? n.id)) && about(v, n.id)).flatMap((n) => (n.away ?? []).map((a) => `away ${name(v, n.id)} ${a.date} ${clip(a.text)}`));

/** Plans, each after those its `relations: {type: after}` names, else by id. */
function inPlanOrder(g: Graph, plans: ReadonlySet<string>): string[] {
  const out = new Set<string>(),
    seen = new Set<string>();
  const visit = (doc: string): void => {
    if (seen.has(doc)) return;
    seen.add(doc);
    for (const e of g.out(doc)) {
      const to = splitId(e.to)[0];
      if (e.type === "relation" && e.rel === "after" && plans.has(to)) visit(to);
    }
    out.add(doc);
  };
  for (const doc of [...plans].sort()) visit(doc);
  return [...out];
}
/** A heading's text after its id, which the line names already. */
function headingRest(n: Node): string {
  const id = splitId(n.id)[1],
    title = n.title ?? "",
    bare = title.replace(/^[*_`~ ]+/, "");
  return bare.startsWith(id) ? bare.slice(id.length).replace(/^[*_`~]*[ :.-]*/, "") : title; // marks that close around the id go; one after the space opens the text
}
function next(v: View): { lines: string[]; hidden: number } {
  const { g, state } = v,
    busy = new Set(v.running.map((d) => itemOf(g, d))),
    waits = (n: Node): boolean => queued(n) && !busy.has(n.id) && !state.landings.has(n.id);
  const sections = v.sections.filter(waits),
    lines: string[] = [];
  let hidden = 0;
  for (const doc of new Set([...inPlanOrder(g, livePlans(g)), ...liveReports(g)])) {
    const all = sections.filter((n) => n.doc === doc),
      shown = v.capped ? all.slice(0, NEXT_PER_PLAN) : all;
    hidden += all.length - shown.length;
    lines.push(...shown.map((n) => `next ${name(v, n.id)} ${clip(headingRest(n))}`.trimEnd()));
  }
  return { hidden, lines: [...lines, ...v.requests.filter(waits).map((n) => `next ${n.id} ${JSON.stringify(clip(n.text))}`)] };
}

const LISTED_ELSEWHERE = ["dropped", "held", "ask", "manager"];
const report = (v: View): string[] =>
  v.plan !== null
    ? []
    : liveReports(v.g)
        .sort((a, b) => reportNo(b) - reportNo(a))
        .flatMap((doc) => {
          const item = v.g.nodes.get(`${doc}#${path.posix.basename(doc, ".md")}`),
            n = v.g.nodes.get(doc)!; // its own section has the file's name
          return item && (queued(item) || LISTED_ELSEWHERE.includes(keyword(item))) ? [] : [`report ${name(v, doc)}${item?.item_state ? ` [${item.item_state}]` : ""} ${clip(n.one_line || n.title)}`];
        });

const unfiled = ({ g, state, plan }: View): string[] => {
  if (plan !== null) return [];
  const { unnamed, candidates } = backlog(g, state);
  const counts = [...(unnamed ? [`${unnamed} docs/evidence nothing names`] : []), ...(candidates ? [`${candidates} live plan(s) to archive?`] : [])];
  return counts.length ? [`backlog ${counts.join(", ")}: docs_drift.mjs --only orphan --only plan-closed`] : [];
};

// --- git ---

/** What to do with each worktree set. In use: a running dispatch records it; or it was born after a running one asked for a worktree and recorded none, and no row has it: T3 adds the worktree after its call returned. */
function worktreeLines(trees: readonly Worktree[], live: readonly DispatchRow[], rows: readonly LedgerRow[]): string[] {
  const recorded = (ds: readonly DispatchRow[]): Set<string> =>
    new Set(
      ds
        .flatMap((d) => (Array.isArray(d.worktrees) ? d.worktrees : []))
        .filter((w) => typeof w?.path === "string")
        .map((w) => sameDirKey(w.path)),
    );
  const used = recorded(live),
    claimed = recorded(rowsOf(rows, "dispatch"));
  const pending = Math.min(
    ...live
      .filter((d) => d.isolation === "worktree" && !d.worktrees?.length)
      .map((d) => epoch(d.since ?? d.ts))
      .filter((t) => !Number.isNaN(t)),
  );
  return trees.flatMap((t) => {
    const key = sameDirKey(t.path),
      has = (verdict: string): boolean => t.members.some((m) => m.verdict === verdict);
    const verdict = used.has(key) || (t.born !== null && t.born >= pending && !claimed.has(key)) ? "in use" : t.dirty || has("dirty") ? "dirty" : t.dirty === null || has("unknown") ? "unknown" : t.merged && !has("unmerged") ? "removable" : "unmerged";
    return [`git worktree ${t.branch ?? "(detached)"} ${t.path} ${verdict}`, ...t.members.map((m) => `git member ${m.repo} ${m.branch ?? "(detached)"} ${m.path} ${m.verdict}`)];
  });
}
async function gitLines({ g: { code }, plan, running: live, state }: View): Promise<string[]> {
  if (plan !== null) return [];
  const [{ fallback }, busy, { trees, unlanded }, ahead] = await Promise.all([gitRunner(code), inProgress(code), worktreeSets(code), unpushed(code)]);
  return [
    ...(fallback ? [`git runner host: wsl.exe probe failed (${fallback}); worktree dirty may be false (symlinks, autocrlf)`] : []), // first: it qualifies the verdicts below
    ...(busy ?? []).map((m) => `git in-progress ${m}`),
    ...worktreeLines(trees, live, state.ledger),
    ...unlanded.map((u) => `git unlanded member ${u.repo} ${u.branch}`),
    ...ahead.map((u) => `git unpushed ${u.branch} ahead ${u.ahead}`),
  ];
}

// --- show ---

type Lines = string[] | { lines: string[]; hidden: number };
/** In print order = priority: a character bound cuts the last ones first. */
const GROUPS = {
  anomaly,
  migration,
  backlog: unfiled,
  running: runningLines,
  routing,
  review,
  owed,
  request,
  held,
  ask: (v) => inState(v, "ask").map(([id, text]) => `ask ${name(v, id)} ${clip(text)}`),
  manager: (v) => inState(v, "manager").map(([id, text]) => `manager ${name(v, id)} ${clip(text)}`),
  away,
  next,
  report,
  git: gitLines,
} satisfies Record<string, (v: View) => Lines | Promise<Lines>>;
export type Group = keyof typeof GROUPS;
export const NAMES = Object.keys(GROUPS) as Group[];

type Shown = { group: Group; lines: string[]; hidden: number };
export type StateItemMessage = { key: string; ts?: string | null; text?: string | null; why?: string };
export type StateItem = {
  id: string;
  type: "request" | "section";
  title: string | null;
  text: string | null;
  state: "ask" | "manager" | "decided" | "open" | "held" | "queued";
  state_text: string | null;
  since: string | null;
  opened: string | null;
  decision: { ts: string | null; key: string; text: string } | null;
  at: string | null;
  messages: StateItemMessage[];
};
export const more = ({ group, hidden }: Shown): string[] => (hidden ? [`(+${hidden}: ${TOOL} show --filter ${group})`] : []);

async function buildView(g: Graph, asked: readonly Group[], plan: string | null): Promise<View> {
  const state = await loadState(g);
  const reviewed = async (): ReturnType<View["review"]> => {
    const pending = byId(state.landings)
        .filter(([, l]) => l === "review")
        .map(([id]) => ({ id, sha: state.commits.get(id)! })),
      on = await branchesOf(
        g.code,
        pending.map((p) => p.sha),
      );
    return new Map(pending.map(({ id, sha }) => [id, { sha: sha.slice(0, 7), branches: on.get(sha)!.join(",") || "(no local branch)" }]));
  };
  let inReview: ReturnType<View["review"]> | null = null;
  const v: View = {
    g,
    state,
    plan,
    capped: !asked.length,
    running: running(state.ledger),
    sections: [],
    requests: [],
    legacy: plan === null && migrationMode(g.root) === INCREMENTAL ? await new Layout(g).legacy(g.texts.keys()) : new Map(),
    review: () => (inReview ??= reviewed()),
  };
  v.sections = g.ofType("section").filter((n) => isLive(g, n.doc!) && about(v, n.id));
  v.requests = g.ofType("request").filter((n) => n.state === "open" && about(v, n.id));
  return v;
}

async function renderShown(v: View, asked: readonly Group[], maxChars: number, left: readonly Group[] = []): Promise<Shown[]> {
  const shown = await Promise.all(
    NAMES.filter((n) => (v.capped ? !left.includes(n) : asked.includes(n))).map(async (group): Promise<Shown> => {
      const got: Lines = await GROUPS[group](v),
        { lines, hidden } = Array.isArray(got) ? { lines: got, hidden: 0 } : got,
        cap = v.capped ? (CAPS[group] ?? Infinity) : Infinity;
      return { group, lines: lines.slice(0, cap), hidden: hidden + Math.max(lines.length - cap, 0) };
    }),
  );
  if (!maxChars) return shown;
  const size = (lines: readonly string[]): number => lines.reduce((sum, l) => sum + chars(l) + 1, 0);
  let total = shown.reduce((sum, s) => sum + size(s.lines) + size(more(s)), 0);
  for (const s of shown.toReversed()) {
    while (total > maxChars && s.lines.length) {
      const before = size(more(s)),
        line = s.lines.pop()!;
      s.hidden++;
      total += size(more(s)) - before - chars(line) - 1;
    }
  }
  return shown;
}

async function renderItems(v: View, asked: readonly Group[], withMessages: boolean): Promise<StateItem[]> {
  const want = (group: Group): boolean => !asked.length || asked.includes(group);
  const byState = (word: "ask" | "manager" | "held"): Node[] => [...v.sections, ...v.requests].filter((n) => keyword(n) === word);
  const queuedNodes = (): Node[] => {
    const sections = v.sections.filter(queued),
      ordered: Node[] = [],
      seen = new Set<string>();
    for (const doc of new Set([...inPlanOrder(v.g, livePlans(v.g)), ...liveReports(v.g)])) {
      for (const n of sections)
        if (n.doc === doc && !seen.has(n.id)) {
          seen.add(n.id);
          ordered.push(n);
        }
    }
    for (const n of sections) if (!seen.has(n.id)) ordered.push(n);
    return [...ordered, ...v.requests.filter(queued)];
  };
  const nodes: [Node, StateItem["state"]][] = [
    ...(want("ask") ? byState("ask").map((n): [Node, StateItem["state"]] => [n, "ask"]) : []),
    ...(want("manager") ? byState("manager").map((n): [Node, StateItem["state"]] => [n, "manager"]) : []),
    ...(want("request") ? v.requests.filter((n) => !n.item_state).map((n): [Node, StateItem["state"]] => [n, n.decided ? "decided" : "open"]) : []),
    ...(want("held") ? byState("held").map((n): [Node, StateItem["state"]] => [n, "held"]) : []),
    ...(want("next") ? queuedNodes().map((n): [Node, StateItem["state"]] => [n, "queued"]) : []),
  ];
  const keys = withMessages ? [...new Set(nodes.flatMap(([n]) => n.msgs ?? []))] : [];
  const stored = keys.length ? await readStoredMessages(keys) : null;
  const formatMessage = (key: string): StateItemMessage => {
    if (!withMessages) return { key };
    const m = stored?.get(key);
    if (!m) return { key, ts: null, text: null, why: "not found" };
    if ("why" in m) return { key, ts: null, text: null, why: m.why };
    return { key, ts: m.ts, text: [...m.typed, ...m.quotes.map((l) => `> ${l}`.trimEnd()), ...m.answers.map((l) => `? ${l}`.trimEnd())].join("\n") };
  };
  return nodes.map(([n, state]) => {
    const isReq = n.type === "request",
      opened = isReq ? (n.ts ?? null) : null;
    const stateText = state === "ask" || state === "manager" || state === "held" ? cutWord(n.item_state!)[1] || null : null;
    const since = state === "open" ? opened : state === "decided" ? (n.decided?.ts ?? null) : (n.item_state_at ?? null);
    return {
      id: n.id,
      type: isReq ? "request" : "section",
      title: isReq ? (n.title ?? null) : headingRest(n) || null,
      text: isReq ? (n.text ?? null) : null,
      state,
      state_text: stateText,
      since,
      opened,
      decision: n.decided ? { ts: n.decided.ts ?? null, key: n.decided.key, text: n.decided.record } : null,
      at: isReq ? (n.at ?? null) : null,
      messages: (n.msgs ?? []).map(formatMessage),
    };
  });
}

/** The asked groups (none named: all, capped), cut from the tail until they print in maxChars (0: no bound). A line left out is counted, never dropped silently. */
export async function show(g: Graph, asked: readonly Group[], maxChars: number, plan: string | null): Promise<Shown[]> {
  return renderShown(await buildView(g, asked, plan), asked, maxChars);
}

/** `show` plus the uncapped structured `items` built from the same view. `backlog` scans every text for a count no item holds: only when asked for. */
export async function showData(g: Graph, asked: readonly Group[], maxChars: number, plan: string | null, { messages = false }: { messages?: boolean } = {}): Promise<{ shown: Shown[]; items: StateItem[] }> {
  const v = await buildView(g, asked, plan),
    [shown, items] = await Promise.all([renderShown(v, asked, maxChars, ["backlog"]), renderItems(v, asked, messages)]);
  return { shown, items };
}

export const showText = (shown: readonly Shown[]): string => shown.flatMap((s) => [...s.lines, ...more(s)]).join("\n") || "no open state";
/** `show` without options, for a hook. */
export const showAll = async (root: string): Promise<string> => showText(await show(build(root), [], MAX_CHARS, null));

// --- the clean point ---

/** Why session has manager messages without a row, or why that is not known. */
async function messageReasons(root: string, rows: readonly LedgerRow[], session: string): Promise<string[]> {
  if (!stateOn(root)) return []; // nothing is recorded there
  const since = optInAt(rows);
  if (since === null) return ["manager messages and hand-backs not checked: the ledger has no `optin` row"];
  const { sessionKeys, TranscriptError } = await import("../transcripts-scan.ts"); // loads every platform's readers
  try {
    const known = new Set(rowsOf(rows, "msg").map((r) => r.key)),
      missing = [...new Set(await sessionKeys(session, since))].filter((k) => !known.has(k));
    return missing.length ? [`unrecorded manager messages: ${missing.join(", ")} (record with ${TOOL} rec)`] : [];
  } catch (e) {
    if (e instanceof TranscriptError) return [`manager messages not checked: ${e.message}`];
    throw e;
  }
}

async function gitReasons(code: string): Promise<string[]> {
  const found = await inProgress(code);
  if (found?.length) return [`git operation in progress in the code root: ${found.join(", ")}`];
  return found === null && fs.existsSync(path.join(code, ".git")) ? ["git operation in progress not checked: git failed in the code root"] : [];
}

/** Attempts and implementer hand-backs of session's own dispatches that nobody recorded. One does not block while a later-started dispatch of its task runs; rows of other sessions, or without one, never do. */
function dispatchReasons(g: Graph, rows: readonly LedgerRow[], session: string): string[] {
  const live = running(rows),
    latest = new Map<string, number>(),
    dispatches = rowsOf(rows, "dispatch");
  for (const { task, ts } of live) if (typeof task === "string" && task.trim()) latest.set(task, Math.max(epoch(ts) || -Infinity, latest.get(task) ?? -Infinity));
  const continued = (task: unknown, started: number): boolean => typeof task === "string" && latest.get(task)! > started;
  const liveIds = new Set(live.map((d) => d.id)),
    ended = new Map(dispatches.filter((d) => !liveIds.has(d.id)).map((d) => [d.id, d]));
  const open = openHere(projectOf(process.cwd())).filter(({ dispatch, task }) => {
    const row = dispatch?.session === session ? ended.get(dispatch.id ?? "") : undefined;
    return row && !continued(task, epoch(row.ts));
  });
  const committed = new Set([...commitsOf(rows).keys()].map((n) => nodeOf(g, n))),
    back = handedBack(rows),
    done = resolved(rows),
    since = epoch(optInAt(rows));
  const owing = dispatches.filter((d) => d.session === session && back.has(d.id) && !done.has(d.id) && (d.role || "implementer") === "implementer" && epoch(d.ts) >= since && !continued(d.task, epoch(d.ts)));
  return [
    ...(open.length ? [`open routing attempts: ${open.length} (route.mjs audit)`] : []),
    ...owing.flatMap((d) => {
      const item = itemOf(g, d);
      return item === null ? [`implementer hand-back ${d.id} has no Nodes item or commit row`] : committed.has(item) ? [] : [`implementer hand-back ${d.id} has no commit row for ${item}`];
    }),
  ];
}

/** Why this is no clean point for session to compact at; none: it is one. */
export async function cleanReasons(g: Graph, session: string): Promise<string[]> {
  const rows = readLedger(docsPaths(g.root).ledger),
    [git, messages] = await Promise.all([gitReasons(g.code), messageReasons(g.root, rows, session)]);
  return [...git, ...dispatchReasons(g, rows, session), ...messages];
}
