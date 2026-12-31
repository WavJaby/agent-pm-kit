// SPDX-License-Identifier: MIT
// `docs_state rec`: one call records what a turn decided. The whole input is judged first, then written under the ledger lock.
// Ledger before docs: a crash in between leaves an open request, never a citation of an id nobody has.
import fs from "node:fs";
import path from "node:path";
import { isoSeconds } from "../iso-time.ts";
import { replyLanguage } from "../options.ts";
import { DOCS_TABLE, docsPaths, migrationMode, MIGRATION_LINE, optInAt, stateOn } from "../paths.ts";
import { ownSession } from "../platform/index.ts";
import type { ManagerMessage } from "../platform/types.ts";
import { openAttempts, projectOf, readRows, recordOutcome, candStr, type Attempt } from "../routing/log.ts";
import { MESSAGE_KEY } from "../sticky.ts";
import { UsageError } from "./cli.ts";
import { branchesOf } from "./git-state.ts";
import { build, headings, ITEM_MARK_TYPES, lookup, newestFirst, short, splitId, type Decision, type Graph } from "./graph.ts";
import { loadState, planCandidates, trunkOf, type State } from "./items.ts";
import { Layout } from "./layout.ts";
import { commitsOf, handedBack, resolved, rowsOf, running, type Row } from "./ledger.ts";
import { drainNext } from "./modules.ts";
import { git, isArchived, readDoc, readLedger, REQ_ID, stateProblem, withLedgerLock, writeDoc, type LedgerRow } from "./project.ts";
import { clip, contradictions, INCREMENTAL, itemOf, OPT_IN, owedLines, TOOL } from "./state.ts";

/** Input or project state a write refuses: exit 2, nothing written. */
export const refusal = (why: string): UsageError => new UsageError(`refused: ${why}`);

const PARTS = ["msgs", "title", "state", "away", "commits", "close", "resolve", "fold"] as const;
const REQUEST_KEYS = ["text", "title", "at", "record", "new"],
  SPLIT_KEYS = ["text", "title", "from", "at", "record"],
  REF_KEYS = ["ref", "text", "at", "record"]; // `also` goes on each

// --- requests near a new one ---

const SIMILAR_SHOW = 0.3; // lexical floor of a listed candidate: a shared-word pair this strong is worth a look; measured on a ledger of 114 requests
const SIMILAR_REFUSE = 0.35; // refused from here unless `new`: 2 of those 114 reached it, both duplicates
const RECENT = 5; // the last requests a session touched: they held the parent of 37 of 49 decisions of that ledger
const SHOW_MAX = 3;
const NEAR_CHARS = 60;
const STOPWORDS = new Set("a an and are as at be by for from has have in is it of on or that the this to was were with".split(" "));

/** Latin words without stopwords and those under 3 letters, cut to 6 letters (a crude stem); CJK runs as overlapping pairs, a single character as itself. */
function tokens(text: string): string[] {
  const s = text.toLowerCase();
  return [...(s.match(/[a-z0-9_.\-/]+/g) ?? []).filter((t) => t.length >= 3 && !STOPWORDS.has(t)).map((t) => t.slice(0, 6)), ...(s.match(/[㐀-鿿]+/g) ?? []).flatMap((run) => (run.length === 1 ? [run] : Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2))))];
}
function counts(words: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of words) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}
/** Cosine of probe to each text: tf-idf with the idf of texts. */
function lexicalScores(texts: ReadonlyMap<string, string>, probe: string): Map<string, number> {
  const words = new Map([...texts].map(([id, t]) => [id, tokens(t)])),
    seen = counts([...words.values()].flatMap((w) => [...new Set(w)]));
  const vector = (of: readonly string[]): Map<string, number> => {
    const w = [...counts(of)].map(([t, n]): [string, number] => [t, (1 + Math.log(n)) * Math.log((texts.size + 1) / ((seen.get(t) ?? 0) + 1))]);
    const norm = Math.sqrt(w.reduce((sum, [, v]) => sum + v * v, 0));
    return new Map(norm ? w.map(([t, v]) => [t, v / norm]) : []);
  };
  const p = [...vector(tokens(probe))];
  return new Map(
    [...words].map(([id, w]) => {
      const q = vector(w);
      return [id, p.reduce((sum, [t, v]) => sum + v * (q.get(t) ?? 0), 0)];
    }),
  );
}

/** The last RECENT requests rows of session name, newest first. */
function recent(rows: readonly LedgerRow[], session: string | null): string[] {
  const out = new Set<string>();
  if (session === null) return [];
  for (const r of rows.toReversed()) {
    if (r.session !== session) continue;
    for (const [id] of JSON.stringify([r.id, r.node, r.reqs, r.nodes, r.into, r.records]).matchAll(REQ_ID)) out.add(id);
    if (out.size >= RECENT) break;
  }
  return [...out].slice(0, RECENT);
}

type Candidate = { id: string; kind: "lexical" | "doc" | "recent"; score: number; state: string; text: string };
/** Earlier requests a new one (its section: at) may repeat, best first: like it in words, in or cited by the same doc, touched last by the session. Folded ones are skipped, closed ones are not. */
function near(text: string, at: string | null, g: Graph, rows: readonly LedgerRow[], session: string | null): Candidate[] {
  const requests = new Map(
    g
      .ofType("request")
      .filter((n) => n.closed_by !== "fold")
      .map((n) => [n.id, n]),
  );
  const scores = lexicalScores(new Map([...requests].map(([id, n]) => [id, n.text ?? ""])), text),
    score = (id: string): number => scores.get(id)!;
  const doc = at === null ? null : (g.nodes.get(at)?.doc ?? null);
  const cited = new Set(doc === null ? [] : g.edges.filter((e) => e.type === "cites" && (g.nodes.get(e.from)?.doc ?? e.from) === doc).map((e) => e.to));
  const inDoc = doc === null ? [] : [...requests.values()].filter((n) => cited.has(n.id) || (n.at !== undefined && g.nodes.get(n.at)?.doc === doc)).map((n) => n.id);
  const kinds: [Candidate["kind"], string[]][] = [
    [
      "lexical",
      [...requests.keys()]
        .filter((id) => score(id) >= SIMILAR_SHOW)
        .sort((a, b) => score(b) - score(a))
        .slice(0, 3),
    ],
    ["doc", inDoc.reverse().slice(0, 3)],
    ["recent", recent(rows, session).filter((id) => requests.has(id))],
  ];
  const out = new Map<string, Candidate>();
  for (const [kind, ids] of kinds) for (const id of ids) if (!out.has(id)) out.set(id, { id, kind, score: score(id), state: requests.get(id)!.state!, text: requests.get(id)!.text ?? "" });
  return [...out.values()].slice(0, SHOW_MAX);
}

/** Why a new request is refused, and the two ways on. top: the earlier request most like it. */
function nearRefusal(where: string, top: Candidate | undefined, decision: boolean): string {
  const why = decision ? "`record` makes it a decision" : `lexical score >= ${SIMILAR_REFUSE}`;
  const named = top ? `near ${top.id} (${top.state}, lexical ${top.score.toFixed(2)}) ${JSON.stringify(clip(top.text, NEAR_CHARS))}` : "no earlier request near it";
  const ref = top ? `{"ref": "${top.id}"} if it is that request (with \`record\`: its decision)` : '{"ref": "req:<n>"} on the request it decides (with `record`)';
  return `${where}: ${why}; ${named}: ${ref}, or "new": "<why no request covers it>" on the item`;
}

// --- the input, judged ---

/** One item of a message, read. ref: an existing request; else a new one, from: the request it is a part of. at: a section. */
type Item = { ref: string | null; text: string; title: string | null; reword: boolean; from: string | null; at: string | null; record: string | null; also: string[]; reason: string | null; near: Candidate[] };
/** The input with canonical node ids. close, resolve: dispatch id -> reason; requests: request -> outcome; fold: request -> its target. */
type Plan = {
  msgs: Map<string, Item[]>;
  title: Map<string, string>;
  state: Map<string, string | null>;
  away: Map<string, string | null>;
  commits: Map<string, string>;
  close: Map<string, string>;
  resolve: Map<string, string>;
  requests: Map<string, string>;
  fold: Map<string, string>;
};

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const oneLine = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && !v.includes("\n");
const isRequestId = (v: unknown): v is string => typeof v === "string" && /^req:\d+$/.test(v);
const quote = (v: unknown): string => (typeof v !== "string" ? (JSON.stringify(v) ?? "none") : v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replaceAll("'", "\\'")}'`);
/** Dispatch ids a key names: itself, else each one it ends. */
const dispatchHits = (key: string, ids: readonly string[]): string[] => (ids.includes(key) ? [key] : key ? ids.filter((id) => id.endsWith(key)) : []);

/** The manager messages of the keys not recorded yet, since the opt-in. */
async function managerMessages(keys: readonly string[], since: string | null): Promise<Map<string, ManagerMessage[]>> {
  if (!keys.length) return new Map();
  const { scan, TranscriptError } = await import("../transcripts-scan.ts"); // loads every platform's readers
  try {
    return await scan(keys, since ?? undefined);
  } catch (e) {
    throw e instanceof TranscriptError ? refusal(e.message) : e;
  }
}

/** Reads the whole input against the graph and the ledger; every problem is listed in one refusal. */
async function validate(input: unknown, g: Graph, rows: readonly LedgerRow[]): Promise<Plan> {
  if (!isObject(input) || Object.keys(input).some((k) => !(PARTS as readonly string[]).includes(k))) throw refusal(`input must be a JSON object with keys from ${PARTS.join(", ")}`);
  const errors: string[] = [],
    plan: Plan = { msgs: new Map(), title: new Map(), state: new Map(), away: new Map(), commits: new Map(), close: new Map(), resolve: new Map(), requests: new Map(), fold: new Map() };
  const part = (name: (typeof PARTS)[number]): [string, unknown][] => {
    const value = input[name];
    if (value === undefined) return [];
    if (isObject(value)) return Object.entries(value);
    errors.push(`${name}: must be an object`);
    return [];
  };
  const isRequest = (id: unknown): id is string => isRequestId(id) && g.is(id, "request");
  const given = Object.fromEntries(PARTS.map((name) => [name, part(name)])) as Record<(typeof PARTS)[number], [string, unknown][]>;

  const since = optInAt(rows),
    session = ownSession();
  const recorded = new Set<unknown>(rowsOf(rows, "msg").map((r) => r.key)),
    known = new Set([...recorded, ...given.msgs.map(([key]) => key)]);
  const fresh = given.msgs.map(([key]) => key).filter((key) => MESSAGE_KEY.test(key) && !recorded.has(key)),
    messages = await managerMessages(fresh, since);
  for (const key of fresh) if (messages.get(key)?.length !== 1) errors.push(`msgs ${key}: no unique manager message at or after opt-in in the local transcript`);

  const readItem = (where: string, req: unknown): Item | null => {
    if (isObject(req) && "ref" in req && "from" in req) {
      errors.push(`${where}: \`ref\` and \`from\` in one item: \`from\` names the request a split part comes from; \`ref\` + \`text\` rewords`);
      return null;
    }
    const allowed = isObject(req) && "ref" in req ? REF_KEYS : isObject(req) && "from" in req ? SPLIT_KEYS : REQUEST_KEYS;
    if (!isObject(req) || Object.keys(req).some((k) => k !== "also" && !allowed.includes(k))) {
      errors.push(`${where}: an object with keys from ${allowed.join(", ")}, also`);
      return null;
    }
    const { text, title, record = null, at = null, new: reason = null, also = [] } = req,
      isRef = "ref" in req,
      isNew = !isRef && !("from" in req),
      hasTitle = "title" in req;
    const item: Item = { ref: null, text: text as string, title: hasTitle && oneLine(title) ? title : null, reword: isRef && "text" in req, from: null, at: null, record: record as string | null, also: [], reason: reason as string | null, near: [] };
    if (Array.isArray(also) && also.every((k) => known.has(k))) item.also = also;
    else errors.push(`${where}: \`also\` must list message keys recorded already or in this call's \`msgs\`, got ${quote(also)}`);
    if (hasTitle && !oneLine(title)) errors.push(`${where}: \`title\` must be one non-empty line`);
    if (isRef) {
      if (!isRequest(req.ref)) errors.push(`${where}: \`ref\` ${quote(req.ref)}: no such request in the ledger`);
      else {
        item.ref = req.ref;
        if (item.reword && !oneLine(text)) errors.push(`${where}: \`text\` (a reword) must be one non-empty line`);
        else if (item.reword && item.text.trim() === (g.nodes.get(req.ref)!.text ?? "").trim()) errors.push(`${where}: \`text\` is the current text of ${req.ref}: nothing to reword`);
      }
    } else {
      if (!oneLine(text)) errors.push(`${where}: \`text\` must be one non-empty line`);
      if ("from" in req) {
        const source = isRequest(req.from) ? g.nodes.get(req.from)! : null;
        if (!source) errors.push(`${where}: \`from\` ${quote(req.from)}: no such request in the ledger`);
        else if (source.state !== "open") errors.push(`${where}: \`from\` ${source.id}: already closed (by ${source.closed_by}): a split takes an open request`);
        else item.from = source.id;
      }
    }
    if (record !== null && !oneLine(record)) errors.push(`${where}: \`record\` must be one non-empty line`);
    if (reason !== null && !oneLine(reason)) errors.push(`${where}: \`new\` must be one non-empty line: why no listed request covers it`);
    if (at !== null) {
      if (record === null) errors.push(`${where}: \`at\` without \`record\`: add \`record\` (the decision line) or drop \`at\` (an open request)`);
      item.at = typeof at === "string" ? lookup(g, at) : null;
      const node = item.at === null ? undefined : g.nodes.get(item.at)!;
      if (!node) errors.push(`${where}: \`at\` ${quote(at)} is not a node of the graph`);
      else if (node.type === "request") errors.push(`${where}: \`at\` ${quote(at)} is a request: use {"ref": "req:<m>", "record": ...}`);
      else if (node.type !== "section") errors.push(`${where}: \`at\` ${quote(at)} is not an id'd section`);
      else if (isArchived(node.doc!)) errors.push(`${where}: \`at\` ${quote(at)} is in an archived doc`);
    }
    if (isNew && oneLine(text)) {
      item.near = near(text.trim(), item.at, g, rows, session);
      const top = item.near.find((c) => c.kind === "lexical"),
        alike = top !== undefined && top.score >= SIMILAR_REFUSE;
      if (reason === null && (record !== null || alike)) errors.push(nearRefusal(where, top, !alike));
    }
    return item;
  };
  for (const [key, reqs] of given.msgs) {
    if (!MESSAGE_KEY.test(key)) errors.push(`msgs ${quote(key)}: key must be <session id first 8>.<message id first 8 hex>`);
    if (reqs !== null && (!Array.isArray(reqs) || !reqs.length)) errors.push(`msgs ${key}: null (opens and decides nothing) or a non-empty list of items`);
    else
      plan.msgs.set(
        key,
        (reqs ?? []).flatMap((req: unknown, i: number) => readItem(`msgs ${key}[${i}]`, req) ?? []),
      );
  }

  for (const [key, value] of given.title) {
    if (!isRequest(key)) errors.push(`title ${quote(key)}: not a request of the ledger`);
    else if (!oneLine(value)) errors.push(`title ${quote(key)}: must be one non-empty line`);
    else if (value.trim() === (g.nodes.get(key)!.title ?? "").trim()) errors.push(`title ${quote(key)}: already the current title: nothing to change`);
    else plan.title.set(key, value.trim());
  }

  /** The node a key of `state`, `away` or `commits` names, once per part. */
  const target = (kind: "state" | "away" | "commits", name: string, types: readonly string[], what: string): string | null => {
    const id = lookup(g, name);
    if (id === null || !types.includes(g.nodes.get(id)!.type)) errors.push(`${kind} ${quote(name)}: not ${what} of the graph`);
    else if (plan[kind].has(id)) errors.push(`${kind} ${quote(name)}: node given twice`);
    else return id;
    return null;
  };
  for (const [name, value] of given.state) {
    const id = target("state", name, ITEM_MARK_TYPES.state!, "an id'd section or request");
    if (id === null) continue;
    const why = value === null ? null : typeof value === "string" ? stateProblem(value) : "value must be a string or null";
    if (why) errors.push(`state ${quote(name)}: ${why}`);
    else plan.state.set(id, value as string | null);
  }
  for (const [name, text] of given.away) {
    const id = target("away", name, ITEM_MARK_TYPES.away!, "a doc, id'd section or request");
    if (id === null) continue;
    if (text !== null && !oneLine(text)) errors.push(`away ${quote(name)}: one non-empty line (what -- why -- evidence) or null`);
    else plan.away.set(id, text === null ? null : (text as string).trim());
  }
  for (const [name, sha] of given.commits) {
    const id = target("commits", name, ["section", "request"], "an id'd section or request");
    if (id === null) continue;
    if (typeof sha !== "string" || !/^[0-9a-fA-F]{4,40}$/.test(sha)) {
      errors.push(`commits ${quote(name)}: ${quote(sha)} is not a hex sha or prefix of 4-40 digits`);
      continue;
    }
    const full = (await git(g.code, ["rev-parse", "--verify", "-q", `${sha}^{commit}`]))?.trim();
    if (full) plan.commits.set(id, full);
    else errors.push(`commits ${quote(name)}: ${sha} is not a commit of the code root (or the prefix is ambiguous)`);
  }

  const folded = new Set(
    rowsOf(rows, "close")
      .filter((r) => r.into)
      .map((r) => r.node),
  );
  for (const [from, into] of given.fold) {
    if (!isRequest(from) || !isRequest(into)) errors.push(`fold ${quote(from)} -> ${quote(into)}: both must be requests of the ledger (req:<n>)`);
    else if (from === into) errors.push(`fold ${quote(from)}: a request folds into another one`);
    else if (folded.has(from) || folded.has(into)) errors.push(`fold ${quote(from)} -> ${quote(into)}: a folded or split request cannot be a duplicate or a target`);
    else plan.fold.set(from, into);
  }
  for (const [from, into] of plan.fold) if (plan.fold.has(into)) errors.push(`fold ${quote(from)} -> ${quote(into)}: the target is folded in this call too`);

  const live = running(rows),
    liveIds = new Set(live.map((d) => d.id)),
    dispatches = rowsOf(rows, "dispatch"),
    dispatchIds = [...new Set(dispatches.map((d) => d.id).filter((id) => typeof id === "string"))];
  /** A landed outcome is claimed only of a landed commit, or of a request a live doc cites. */
  const hasLanded = async (id: string): Promise<boolean> => {
    const sha = plan.commits.get(id) ?? commitsOf(rows).get(id);
    if (sha !== undefined && (await trunkOf(g.code))?.commits.has(sha)) return true;
    return g.edges.some((e) => {
      const doc = g.nodes.get(e.from)?.doc ?? e.from;
      return e.to === id && e.type === "cites" && !isArchived(doc) && g.is(doc, "doc") && g.nodes.get(doc)!.status !== "superseded";
    });
  };
  for (const [key, reason] of given.close) {
    if (!oneLine(reason)) {
      errors.push(`close ${quote(key)}: the reason must be one non-empty line`);
      continue;
    }
    const id = liveIds.has(key) ? null : lookup(g, key),
      why = reason.trim();
    if (isRequestId(key)) {
      const n = g.is(id, "request") ? g.nodes.get(id!)! : null;
      if (!n) {
        errors.push(`close ${quote(key)}: no such request in the ledger`);
        continue;
      }
      if (n.state !== "open") {
        errors.push(`close ${quote(key)}: already closed (by ${n.closed_by})`);
        continue;
      }
      if (/\b(landed|merged|released|done)\b/i.test(reason) && !(await hasLanded(n.id))) {
        errors.push(`close ${quote(key)}: a landed/done outcome needs a landed request commit or a live doc reference`);
        continue;
      }
      plan.requests.set(n.id, why);
    }
    let ids: string[];
    if (liveIds.has(key)) ids = [key];
    else if (id !== null) ids = live.filter((d) => itemOf(g, d) === id).map((d) => d.id);
    else {
      const hits = dispatchHits(key, dispatchIds);
      if (hits.length > 1) {
        errors.push(`close ${quote(key)}: several dispatches end with it, give the full id: ${hits.join(", ")}`);
        continue;
      }
      ids = hits.filter((h) => liveIds.has(h));
    }
    if (!ids.length && !(id !== null && plan.requests.has(id))) errors.push(`close ${quote(key)}: no running dispatch has this id or item (${TOOL} show --filter running)`);
    for (const d of ids) plan.close.set(d, why);
  }

  const all = [...plan.msgs.values()].flat(),
    rewords = counts(all.flatMap((it) => (it.ref !== null && it.reword ? [it.ref] : []))),
    splits = counts(all.flatMap((it) => it.from ?? []));
  for (const [id, n] of rewords) if (n > 1) errors.push(`reword ${id}: given twice in this call`);
  for (const [id, n] of splits) {
    if (n < 2) errors.push(`split of ${id}: one part is no split: at least two parts in one call (a rename is \`ref\` + \`text\`)`);
    if (plan.requests.has(id) || rewords.has(id) || [...plan.fold].flat().includes(id)) errors.push(`split of ${id}: the request is also closed, folded or reworded in this call`);
    else if (plan.title.has(id)) errors.push(`split of ${id}: the request is also retitled in this call`);
  }

  for (const [key, reason] of given.resolve) {
    if (!oneLine(reason)) {
      errors.push(`resolve ${quote(key)}: the reason must be one non-empty line`);
      continue;
    }
    const hits = dispatchHits(key, dispatchIds),
      [id] = hits;
    if (id === undefined || hits.length > 1) {
      errors.push(`resolve ${quote(key)}: ${id === undefined ? "no dispatch of the ledger has this id or suffix" : `several dispatches end with it, give the full id: ${hits.join(", ")}`}`);
      continue;
    }
    if (plan.resolve.has(id)) {
      errors.push(`resolve ${quote(key)}: dispatch ${id} is given twice`);
      continue;
    }
    if (isoSeconds(dispatches.findLast((d) => d.id === id)!.ts ?? "") >= isoSeconds(since ?? "") && !isRequest(/\bmanager,\s*(req:\d+)\b/i.exec(reason)?.[1])) {
      errors.push(`resolve ${quote(key)}: post-opt-in reasons must name a manager request as \`manager, req:<n>\``);
      continue;
    }
    plan.resolve.set(id, reason.trim());
  }
  if (errors.length) throw refusal(errors.join("\n"));
  return plan;
}

// --- the write ---

/** text with line after the last non-blank line of section id. A repeated id: the first section, as in the graph. */
function appendTo(text: string, doc: string, id: string, line: string): string {
  const lines = text.split("\n"),
    at = headings(lines).find((h) => h.id === id);
  if (!at) throw refusal(`${doc}#${id}: section no longer in the doc`);
  let last = Math.min(at.end, lines.length);
  while (!lines[last - 1]!.trim()) last--; // ends at the heading at the latest
  return lines.toSpliced(last, 0, line).join("\n");
}
/** A row spaced like the ones older versions wrote, so one grep finds both. JSON escapes newlines in strings: each one left is layout. */
export const ledgerLine = (row: object): string => `${JSON.stringify(row, null, 1).replace(/,\n */g, ", ").replace(/\n */g, "")}\n`;
export function appendRows(ledger: string, rows: readonly object[]): void {
  fs.appendFileSync(ledger, rows.map(ledgerLine).join(""), { flush: true }); // one write
}
const localDate = (d: Date): string => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

/** Closes the routing attempt a landed commit ends: the item's one implementer task with a hand-back, none running, one open attempt of one dispatch. Any other is named with what to record. */
function closeRoutes(g: Graph, { ledger, landings }: State, items: Iterable<string>): string[] {
  const project = projectOf(process.cwd()),
    landed = [...items].filter((id) => landings.get(id) === "landed"),
    out: string[] = [];
  if (project === null || !landed.length) return out;
  const back = handedBack(ledger),
    busy = new Set(running(ledger).map((d) => d.task));
  for (const id of landed) {
    const tasks = new Set(
      rowsOf(ledger, "dispatch")
        .filter((d) => typeof d.task === "string" && (d.role || "implementer") === "implementer" && back.has(d.id) && !busy.has(d.task) && itemOf(g, d) === id)
        .map((d) => d.task),
    );
    const open = new Map<string, Attempt[]>();
    for (const a of openAttempts(readRows(), project)) if (tasks.has(a.task)) open.set(a.task, [...(open.get(a.task) ?? []), a]);
    for (const [task, attempts] of [...open].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const { n, candidate } = attempts[0]!;
      const owes = open.size > 1 ? "several open tasks: record done or fail --cause" : attempts.length > 1 ? "several open attempts: record --candidate" : n !== 1 ? `${n} rounds: record done or fail --cause` : null;
      if (owes === null) recordOutcome(task, "done", project, { candidate: candStr(candidate) });
      out.push(owes === null ? `x ${task} routing closed: done ${candStr(candidate)}` : `! ${task} routing: ${owes}`);
    }
  }
  return out;
}

/** Drops the `migration:` line once no legacy doc and no open module is left; the rest of the marker stays byte for byte. */
async function finishMigration(g: Graph): Promise<string[]> {
  if (migrationMode(g.root) !== INCREMENTAL) return [];
  const legacy = await new Layout(g).legacy(g.texts.keys());
  if (legacy.size || (await drainNext(g, legacy))) return [];
  const { optIn } = docsPaths(g.root),
    { text, newline } = readDoc(optIn);
  writeDoc(
    optIn,
    text
      .split("\n")
      .filter((l) => !MIGRATION_LINE.test(l.replace(/#.*/, "").trim()))
      .join("\n"),
    newline,
  );
  return [`migration ${INCREMENTAL} done: no legacy doc left and no module open; removed the \`migration:\` line from ${OPT_IN}`];
}

/** Earlier decisions of a request shown under a new one, whole; the rest are counted. Covers all of most requests at a few hundred tokens. */
const EARLIER_SHOWN = 8;
function earlierLines(id: string, earlier: readonly Decision[]): string[] {
  if (!earlier.length) return [];
  const rest = earlier.length - EARLIER_SHOWN;
  return [
    ...newestFirst(earlier)
      .slice(0, EARLIER_SHOWN)
      .map((d) => `  earlier ${(d.ts ?? "").slice(0, 10)} ${d.record}`),
    ...(rest > 0 ? [`  (+${rest} earlier: docs_graph.mjs around ${id})`] : []),
    `= ${id}: if the new decision changes or drops one of these, name that one to the Manager in this turn's reply`,
  ];
}

/** The rows and doc lines of a judged plan, written under the lock -> the output lines and the nodes they touch. rows read under the lock win over what was judged. */
function write(plan: Plan, g: Graph, now: Date): { out: string[]; touched: Set<string>; decided: Set<string>; checkTitle: Set<string> } {
  const { ledger } = docsPaths(g.root),
    ts = now.toISOString(),
    today = localDate(now),
    own = ownSession();
  const prefixes = new Set([...plan.msgs.keys()].map((k) => k.split(".")[0]!)),
    session = own ?? (prefixes.size === 1 ? [...prefixes][0]! : null); // the 8 characters the keys carry
  const seat = (key: string): string => own ?? key.split(".")[0]!;
  return withLedgerLock(g.root, () => {
    const rows = readLedger(ledger),
      messages = rowsOf(rows, "msg"),
      taken = [...plan.msgs.keys()].filter((key) => messages.some((r) => r.key === key)).sort();
    if (taken.length) throw refusal(`msgs ${taken.map(quote).join(", ")}: already recorded (to link it: \`also\` on an item of a new message)`);
    let id = Math.max(0, ...rowsOf(rows, "req").map((r) => (isRequestId(r.id) ? Number(r.id.slice(4)) : 0)));
    const out: string[] = [],
      add: (Row | (Row & { new?: string }))[] = [],
      touched = new Set<string>(),
      decided = new Set<string>(),
      checkTitle = new Set<string>();
    const links = new Map<string, Set<string>>([...plan.msgs.keys()].map((key) => [key, new Set()])),
      created = new Set<string>(); // message -> its requests; `<message> <request>` a `+` line shows already
    const records = new Map<string, Record<string, string>>(),
      sectionLines: { at: string; line: string }[] = [],
      parts = new Map<string, string[]>();
    for (const [key, items] of plan.msgs)
      for (const it of items) {
        const req = it.ref ?? `req:${++id}`,
          text = JSON.stringify(it.text);
        for (const k of [key, ...it.also]) links.set(k, (links.get(k) ?? new Set()).add(req));
        touched.add(req);
        if (it.ref === null) {
          created.add(`${key} ${req}`);
          checkTitle.add(req);
          add.push({ t: "req", id: req, ts, session: seat(key), msg: key, text: it.text, ...(it.title !== null && { title: it.title }), ...(it.at !== null && { at: it.at }), ...(it.from !== null && { from: it.from }), ...(it.reason !== null && { new: it.reason }) });
          if (it.from !== null) parts.set(it.from, [...(parts.get(it.from) ?? []), req]);
          out.push(
            [`+ ${req} ${key} ${text} open`, ...(it.at !== null ? [`@${short(g, it.at)}`] : []), ...(it.from !== null ? [`from ${it.from}`] : [])].join(" "),
            ...it.near.map((c) => `? ${req} near ${c.id} ${c.kind === "lexical" ? c.score.toFixed(2) : c.kind} ${c.state} ${JSON.stringify(clip(c.text, NEAR_CHARS))}`),
          );
        } else if (it.reword) {
          add.push({ t: "req", id: req, ts, session: seat(key), text: it.text } as Row);
          checkTitle.add(req);
          out.push(`~ ${req} text: ${JSON.stringify(clip(g.nodes.get(req)!.text))} -> ${text}`);
        }
        if (it.record === null) continue;
        if (it.at !== null) {
          sectionLines.push({ at: it.at, line: `- ${today} [user] ${it.record} (on ${req})` });
          touched.add(it.at);
        } else records.set(key, { ...records.get(key), [req]: it.record });
        out.push(`+ ${req} decided: ${clip(it.record)}`, ...(decided.has(req) ? [] : earlierLines(req, g.nodes.get(req)?.decisions ?? [])));
        decided.add(req);
      }
    for (const [key, reqs] of links) {
      // after the `req` rows: a request exists before a message names it
      const had = new Set(messages.filter((r) => r.key === key).flatMap((r) => r.reqs ?? [])),
        fresh = [...reqs].filter((r) => !had.has(r)),
        linked = fresh.filter((r) => !created.has(`${key} ${r}`));
      if (plan.msgs.has(key) || fresh.length) add.push({ t: "msg", key, session: seat(key), ts, reqs: fresh.length ? fresh : null, ...(records.has(key) && { records: records.get(key)! }) });
      if (!reqs.size) out.push(`= ${key} null`);
      else if (!fresh.length) out.push(`= ${key} -> ${[...reqs].join(",")}`);
      else if (linked.length) out.push(`+ ${key} -> ${linked.join(",")}`);
    }
    for (const [id, title] of plan.title) {
      touched.add(id);
      add.push({ t: "req", id, title, ts, session });
      out.push(`~ ${id} title: ${g.nodes.get(id)!.title ?? "(none)"} -> ${title}`);
    }
    for (const [node, value] of plan.state) {
      const old = g.nodes.get(node)?.item_state ?? null,
        name = short(g, node);
      touched.add(node);
      if (old !== value) add.push({ t: "state", node, value, ts, session });
      out.push(old === value ? `= ${name} state: ${value ?? "(none)"}` : value === null ? `- ${name} state: ${old}` : `~ ${name} state: ${old ?? "(none)"} -> ${value}`);
    }
    for (const [node, text] of plan.away) {
      const marks = g.nodes.get(node)?.away?.length ?? 0;
      touched.add(node);
      if (text !== null || marks) add.push({ t: "away", node, date: today, text, ts, session });
      out.push(text === null ? `- ${short(g, node)} away: ${marks} cleared` : `+ ${short(g, node)} away ${today} ${clip(text)}`);
    }
    for (const [node, sha] of plan.commits) {
      add.push({ t: "commit", node, sha, ts, session });
      touched.add(node);
    }
    const closes = rowsOf(rows, "close"),
      closed = new Set(closes.map((r) => r.node)),
      folded = new Set(closes.filter((r) => r.into).map((r) => r.node));
    for (const [node, reason] of plan.requests) {
      touched.add(node);
      if (closed.has(node)) continue;
      add.push({ t: "close", node, reason, ts, session });
      out.push(`x ${node} closed: ${reason}`);
    }
    for (const [node, into] of plan.fold) {
      if (folded.has(node)) continue;
      add.push({ t: "close", node, into, reason: `folded into ${into}`, ts, session });
      out.push(`x ${node} folded into ${into}`);
      touched.add(node).add(into);
    }
    for (const [node, into] of parts) {
      if (closed.has(node)) throw refusal(`split of ${node}: closed or folded since validation, nothing written: give the call again`);
      const reason = `split into ${into.join(",")}`;
      add.push({ t: "close", node, into, reason, ts, session });
      out.push(`x ${node} ${reason}`);
      touched.add(node);
      for (const p of into) touched.add(p);
    }
    const ended = new Set(rowsOf(rows, "report").map((r) => r.id)),
      done = resolved(rows);
    for (const [d, reason] of plan.close) {
      if (ended.has(d)) continue;
      add.push({ t: "report", id: d, status: "closed", reason, ts, session });
      out.push(`x ${d} closed: ${reason}`);
    }
    for (const [d, reason] of plan.resolve) {
      if (!done.has(d)) add.push({ t: "resolve", id: d, reason, ts, session });
      out.push(done.has(d) ? `= ${d} resolved` : `+ ${d} resolved: ${reason}`);
    }

    const docs = new Map<string, ReturnType<typeof readDoc>>(); // all computed before the first write: a section that is gone refuses the call
    for (const { at, line } of sectionLines) {
      const [doc, anchor] = splitId(at),
        was = docs.get(doc) ?? readDoc(path.join(g.docs, doc));
      docs.set(doc, { ...was, text: appendTo(was.text, doc, anchor, line) });
    }
    if (add.length) appendRows(ledger, add);
    for (const [doc, { text, newline }] of docs) writeDoc(path.join(g.docs, doc), text, newline);
    return { out, touched, decided, checkTitle };
  });
}

/** `rec`: input judged, written, and what the turn still owes -> the output lines. */
export async function record(root: string, input: unknown, now = new Date()): Promise<string[]> {
  if (!stateOn(root)) throw refusal(`project not opted in: no docs/${DOCS_TABLE.OPT_IN}; run \`${TOOL} init\` (after the manager's yes)`);
  const before = build(root),
    plan = await validate(input, before, readLedger(docsPaths(root).ledger)),
    { out, touched, decided, checkTitle } = write(plan, before, now);

  const g = build(root),
    state = await loadState(g),
    trunk = await trunkOf(g.code);
  const branches = await branchesOf(
    g.code,
    [...plan.commits].filter(([id]) => state.landings.get(id) === "review").map(([, sha]) => sha),
  );
  for (const [id, sha] of plan.commits) {
    const landing = state.landings.get(id),
      on = landing === "review" ? branches.get(sha)?.join(",") : "";
    out.push(`> ${short(g, id)} ${sha.slice(0, 7)} ${trunk || landing === "gone" ? `${landing}${on ? ` ${on}` : ""}` : "(no default branch: landing not judged)"}`);
  }
  out.push(...closeRoutes(g, state, plan.commits.keys()), ...owedLines(g, state, { sections: new Set(plan.commits.keys()) }));
  for (const id of decided) {
    const n = g.nodes.get(id)!;
    if (n.state === "open" && !n.item_state) out.push(`= ${id} stays open: close {${id}} if answered, state queued if work follows`);
  }
  const lang = replyLanguage() || "the Manager's language";
  for (const id of checkTitle) if (!g.nodes.get(id)?.title) out.push(`= ${id} no title: {"title": {"${id}": "<about 20 full-width characters, in ${lang}>"}}`);
  out.push(`open requests: ${g.ofType("request").filter((n) => n.state === "open").length} (${TOOL} show --filter request)`);
  out.push(...(await contradictions(g, state)).filter((a) => !/^\S+: /.test(a) || [...touched].some((id) => a.startsWith(`${id}:`))).map((a) => `! ${a}`));
  const owed = owedLines(g, state).length + planCandidates(g, state).length;
  if (owed) out.push(`owed: ${owed} (${TOOL} show --filter owed)`);
  return [...out, ...(await finishMigration(g))];
}
