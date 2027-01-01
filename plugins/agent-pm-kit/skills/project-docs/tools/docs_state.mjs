#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  CAPS,
  INCREMENTAL,
  MAX_CHARS,
  NAMES,
  NEXT_PER_PLAN,
  OPT_IN,
  TOOL,
  branchesOf,
  briefProblems,
  cleanReasons,
  clip,
  contradictions,
  itemOf,
  owedLines,
  show,
  showData,
  showText
} from "../../../chunks/chunk-RP43HIZN.mjs";
import {
  corpusIgnored,
  excludeFile,
  hooksOf,
  ignoreCorpus,
  install,
  planned
} from "../../../chunks/chunk-Z3O3D23W.mjs";
import "../../../chunks/chunk-ONLCOLP4.mjs";
import {
  drainNext
} from "../../../chunks/chunk-ZNQB3NYS.mjs";
import "../../../chunks/chunk-YHTSS3GM.mjs";
import "../../../chunks/chunk-U2QIVPLY.mjs";
import "../../../chunks/chunk-5HKQR2ZX.mjs";
import {
  Layout
} from "../../../chunks/chunk-7VKFXJSH.mjs";
import {
  ITEM_MARK_TYPES,
  build,
  headings,
  loadState,
  lookup,
  newestFirst,
  planCandidates,
  short,
  splitId,
  trunkOf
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
import {
  commitsOf,
  handedBack,
  resolved,
  rowsOf,
  running
} from "../../../chunks/chunk-Z44TYTPB.mjs";
import "../../../chunks/chunk-DXTSBKDS.mjs";
import {
  isoSeconds
} from "../../../chunks/chunk-ZR7IVQEX.mjs";
import {
  replyLanguage
} from "../../../chunks/chunk-Y7BH2DLB.mjs";
import "../../../chunks/chunk-WLKDUEDZ.mjs";
import "../../../chunks/chunk-YQRWFHOC.mjs";
import "../../../chunks/chunk-U7LJWD5X.mjs";
import "../../../chunks/chunk-O2P4C7YV.mjs";
import {
  candStr,
  openAttempts,
  projectOf,
  readRows,
  recordOutcome
} from "../../../chunks/chunk-X4QKC55J.mjs";
import {
  REQ_ID,
  Refusal,
  SEAT_UNKNOWN,
  git,
  gitRunner,
  initPrivateRepo,
  isArchived,
  misplacedPrivate,
  readDoc,
  readLedger,
  relPosix,
  requireRoot,
  stateProblem,
  walkTree,
  withLedgerLock,
  writeDoc
} from "../../../chunks/chunk-CPVQB5ZM.mjs";
import "../../../chunks/chunk-6V7HAGVA.mjs";
import "../../../chunks/chunk-5U2VHOV4.mjs";
import "../../../chunks/chunk-JTHPENGS.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import {
  MESSAGE_KEY,
  ownSession,
  readHookStdin
} from "../../../chunks/chunk-2TJH4FP6.mjs";
import "../../../chunks/chunk-NZAMWIVQ.mjs";
import "../../../chunks/chunk-4NKKRRMP.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  DOCS_TABLE,
  LAYOUT_LINE,
  MIGRATION_LINE,
  docsPaths,
  layoutOn,
  migrationMode,
  optInAt,
  stateOn
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/project-docs/init.ts
import fs2 from "node:fs";
import path2 from "node:path";

// plugins/agent-pm-kit/lib/project-docs/record.ts
import fs from "node:fs";
import path from "node:path";
var refusal = (why) => new UsageError(`refused: ${why}`);
var PARTS = ["msgs", "title", "state", "away", "commits", "close", "resolve", "fold"];
var REQUEST_KEYS = ["text", "title", "at", "record", "new"];
var SPLIT_KEYS = ["text", "title", "from", "at", "record"];
var REF_KEYS = ["ref", "text", "at", "record"];
var SIMILAR_SHOW = 0.3;
var SIMILAR_REFUSE = 0.35;
var RECENT = 5;
var SHOW_MAX = 3;
var NEAR_CHARS = 60;
var STOPWORDS = new Set("a an and are as at be by for from has have in is it of on or that the this to was were with".split(" "));
function tokens(text2) {
  const s = text2.toLowerCase();
  return [...(s.match(/[a-z0-9_.\-/]+/g) ?? []).filter((t) => t.length >= 3 && !STOPWORDS.has(t)).map((t) => t.slice(0, 6)), ...(s.match(/[㐀-鿿]+/g) ?? []).flatMap((run) => run.length === 1 ? [run] : Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)))];
}
function counts(words) {
  const out = /* @__PURE__ */ new Map();
  for (const w of words) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}
function lexicalScores(texts, probe) {
  const words = new Map([...texts].map(([id, t]) => [id, tokens(t)])), seen = counts([...words.values()].flatMap((w) => [...new Set(w)]));
  const vector = (of) => {
    const w = [...counts(of)].map(([t, n]) => [t, (1 + Math.log(n)) * Math.log((texts.size + 1) / ((seen.get(t) ?? 0) + 1))]);
    const norm = Math.sqrt(w.reduce((sum, [, v]) => sum + v * v, 0));
    return new Map(norm ? w.map(([t, v]) => [t, v / norm]) : []);
  };
  const p = [...vector(tokens(probe))];
  return new Map(
    [...words].map(([id, w]) => {
      const q = vector(w);
      return [id, p.reduce((sum, [t, v]) => sum + v * (q.get(t) ?? 0), 0)];
    })
  );
}
function recent(rows, session) {
  const out = /* @__PURE__ */ new Set();
  if (session === null) return [];
  for (const r of rows.toReversed()) {
    if (r.session !== session) continue;
    for (const [id] of JSON.stringify([r.id, r.node, r.reqs, r.nodes, r.into, r.records]).matchAll(REQ_ID)) out.add(id);
    if (out.size >= RECENT) break;
  }
  return [...out].slice(0, RECENT);
}
function near(text2, at, g, rows, session) {
  const requests = new Map(
    g.ofType("request").filter((n) => n.closed_by !== "fold").map((n) => [n.id, n])
  );
  const scores = lexicalScores(new Map([...requests].map(([id, n]) => [id, n.text ?? ""])), text2), score = (id) => scores.get(id);
  const doc = at === null ? null : g.nodes.get(at)?.doc ?? null;
  const cited = new Set(doc === null ? [] : g.edges.filter((e) => e.type === "cites" && (g.nodes.get(e.from)?.doc ?? e.from) === doc).map((e) => e.to));
  const inDoc = doc === null ? [] : [...requests.values()].filter((n) => cited.has(n.id) || n.at !== void 0 && g.nodes.get(n.at)?.doc === doc).map((n) => n.id);
  const kinds = [
    [
      "lexical",
      [...requests.keys()].filter((id) => score(id) >= SIMILAR_SHOW).sort((a, b) => score(b) - score(a)).slice(0, 3)
    ],
    ["doc", inDoc.reverse().slice(0, 3)],
    ["recent", recent(rows, session).filter((id) => requests.has(id))]
  ];
  const out = /* @__PURE__ */ new Map();
  for (const [kind, ids] of kinds) for (const id of ids) if (!out.has(id)) out.set(id, { id, kind, score: score(id), state: requests.get(id).state, text: requests.get(id).text ?? "" });
  return [...out.values()].slice(0, SHOW_MAX);
}
function nearRefusal(where, top, decision) {
  const why = decision ? "`record` makes it a decision" : `lexical score >= ${SIMILAR_REFUSE}`;
  const named = top ? `near ${top.id} (${top.state}, lexical ${top.score.toFixed(2)}) ${JSON.stringify(clip(top.text, NEAR_CHARS))}` : "no earlier request near it";
  const ref = top ? `{"ref": "${top.id}"} if it is that request (with \`record\`: its decision)` : '{"ref": "req:<n>"} on the request it decides (with `record`)';
  return `${where}: ${why}; ${named}: ${ref}, or "new": "<why no request covers it>" on the item`;
}
var isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var oneLine = (v) => typeof v === "string" && v.trim() !== "" && !v.includes("\n");
var isRequestId = (v) => typeof v === "string" && /^req:\d+$/.test(v);
var quote = (v) => typeof v !== "string" ? JSON.stringify(v) ?? "none" : v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replaceAll("'", "\\'")}'`;
var dispatchHits = (key, ids) => ids.includes(key) ? [key] : key ? ids.filter((id) => id.endsWith(key)) : [];
async function managerMessages(keys, since) {
  if (!keys.length) return /* @__PURE__ */ new Map();
  const { scan, TranscriptError } = await import("../../../chunks/transcripts-scan-F32GQFCW.mjs");
  try {
    return await scan(keys, since ?? void 0);
  } catch (e) {
    throw e instanceof TranscriptError ? refusal(e.message) : e;
  }
}
async function validate(input, g, rows) {
  if (!isObject(input) || Object.keys(input).some((k) => !PARTS.includes(k))) throw refusal(`input must be a JSON object with keys from ${PARTS.join(", ")}`);
  const errors = [], plan = { msgs: /* @__PURE__ */ new Map(), title: /* @__PURE__ */ new Map(), state: /* @__PURE__ */ new Map(), away: /* @__PURE__ */ new Map(), commits: /* @__PURE__ */ new Map(), close: /* @__PURE__ */ new Map(), resolve: /* @__PURE__ */ new Map(), requests: /* @__PURE__ */ new Map(), fold: /* @__PURE__ */ new Map() };
  const part = (name) => {
    const value = input[name];
    if (value === void 0) return [];
    if (isObject(value)) return Object.entries(value);
    errors.push(`${name}: must be an object`);
    return [];
  };
  const isRequest = (id) => isRequestId(id) && g.is(id, "request");
  const given = Object.fromEntries(PARTS.map((name) => [name, part(name)]));
  const since = optInAt(rows), session = ownSession();
  const recorded = new Set(rowsOf(rows, "msg").map((r) => r.key)), known = /* @__PURE__ */ new Set([...recorded, ...given.msgs.map(([key]) => key)]);
  const fresh = given.msgs.map(([key]) => key).filter((key) => MESSAGE_KEY.test(key) && !recorded.has(key)), messages = await managerMessages(fresh, since);
  for (const key of fresh) if (messages.get(key)?.length !== 1) errors.push(`msgs ${key}: no unique manager message at or after opt-in in the local transcript`);
  const readItem = (where, req) => {
    if (isObject(req) && "ref" in req && "from" in req) {
      errors.push(`${where}: \`ref\` and \`from\` in one item: \`from\` names the request a split part comes from; \`ref\` + \`text\` rewords`);
      return null;
    }
    const allowed = isObject(req) && "ref" in req ? REF_KEYS : isObject(req) && "from" in req ? SPLIT_KEYS : REQUEST_KEYS;
    if (!isObject(req) || Object.keys(req).some((k) => k !== "also" && !allowed.includes(k))) {
      errors.push(`${where}: an object with keys from ${allowed.join(", ")}, also`);
      return null;
    }
    const { text: text2, title, record: record2 = null, at = null, new: reason = null, also = [] } = req, isRef = "ref" in req, isNew = !isRef && !("from" in req), hasTitle = "title" in req;
    const item = { ref: null, text: text2, title: hasTitle && oneLine(title) ? title : null, reword: isRef && "text" in req, from: null, at: null, record: record2, also: [], reason, near: [] };
    if (Array.isArray(also) && also.every((k) => known.has(k))) item.also = also;
    else errors.push(`${where}: \`also\` must list message keys recorded already or in this call's \`msgs\`, got ${quote(also)}`);
    if (hasTitle && !oneLine(title)) errors.push(`${where}: \`title\` must be one non-empty line`);
    if (isRef) {
      if (!isRequest(req.ref)) errors.push(`${where}: \`ref\` ${quote(req.ref)}: no such request in the ledger`);
      else {
        item.ref = req.ref;
        if (item.reword && !oneLine(text2)) errors.push(`${where}: \`text\` (a reword) must be one non-empty line`);
        else if (item.reword && item.text.trim() === (g.nodes.get(req.ref).text ?? "").trim()) errors.push(`${where}: \`text\` is the current text of ${req.ref}: nothing to reword`);
      }
    } else {
      if (!oneLine(text2)) errors.push(`${where}: \`text\` must be one non-empty line`);
      if ("from" in req) {
        const source = isRequest(req.from) ? g.nodes.get(req.from) : null;
        if (!source) errors.push(`${where}: \`from\` ${quote(req.from)}: no such request in the ledger`);
        else if (source.state !== "open") errors.push(`${where}: \`from\` ${source.id}: already closed (by ${source.closed_by}): a split takes an open request`);
        else item.from = source.id;
      }
    }
    if (record2 !== null && !oneLine(record2)) errors.push(`${where}: \`record\` must be one non-empty line`);
    if (reason !== null && !oneLine(reason)) errors.push(`${where}: \`new\` must be one non-empty line: why no listed request covers it`);
    if (at !== null) {
      if (record2 === null) errors.push(`${where}: \`at\` without \`record\`: add \`record\` (the decision line) or drop \`at\` (an open request)`);
      item.at = typeof at === "string" ? lookup(g, at) : null;
      const node = item.at === null ? void 0 : g.nodes.get(item.at);
      if (!node) errors.push(`${where}: \`at\` ${quote(at)} is not a node of the graph`);
      else if (node.type === "request") errors.push(`${where}: \`at\` ${quote(at)} is a request: use {"ref": "req:<m>", "record": ...}`);
      else if (node.type !== "section") errors.push(`${where}: \`at\` ${quote(at)} is not an id'd section`);
      else if (isArchived(node.doc)) errors.push(`${where}: \`at\` ${quote(at)} is in an archived doc`);
    }
    if (isNew && oneLine(text2)) {
      item.near = near(text2.trim(), item.at, g, rows, session);
      const top = item.near.find((c) => c.kind === "lexical"), alike = top !== void 0 && top.score >= SIMILAR_REFUSE;
      if (reason === null && (record2 !== null || alike)) errors.push(nearRefusal(where, top, !alike));
    }
    return item;
  };
  for (const [key, reqs] of given.msgs) {
    if (!MESSAGE_KEY.test(key)) errors.push(`msgs ${quote(key)}: key must be <session id first 8>.<message id first 8 hex>`);
    if (reqs !== null && (!Array.isArray(reqs) || !reqs.length)) errors.push(`msgs ${key}: null (opens and decides nothing) or a non-empty list of items`);
    else
      plan.msgs.set(
        key,
        (reqs ?? []).flatMap((req, i) => readItem(`msgs ${key}[${i}]`, req) ?? [])
      );
  }
  for (const [key, value] of given.title) {
    if (!isRequest(key)) errors.push(`title ${quote(key)}: not a request of the ledger`);
    else if (!oneLine(value)) errors.push(`title ${quote(key)}: must be one non-empty line`);
    else if (value.trim() === (g.nodes.get(key).title ?? "").trim()) errors.push(`title ${quote(key)}: already the current title: nothing to change`);
    else plan.title.set(key, value.trim());
  }
  const target = (kind, name, types, what) => {
    const id = lookup(g, name);
    if (id === null || !types.includes(g.nodes.get(id).type)) errors.push(`${kind} ${quote(name)}: not ${what} of the graph`);
    else if (plan[kind].has(id)) errors.push(`${kind} ${quote(name)}: node given twice`);
    else return id;
    return null;
  };
  for (const [name, value] of given.state) {
    const id = target("state", name, ITEM_MARK_TYPES.state, "an id'd section or request");
    if (id === null) continue;
    const why = value === null ? null : typeof value === "string" ? stateProblem(value) : "value must be a string or null";
    if (why) errors.push(`state ${quote(name)}: ${why}`);
    else plan.state.set(id, value);
  }
  for (const [name, text2] of given.away) {
    const id = target("away", name, ITEM_MARK_TYPES.away, "a doc, id'd section or request");
    if (id === null) continue;
    if (text2 !== null && !oneLine(text2)) errors.push(`away ${quote(name)}: one non-empty line (what -- why -- evidence) or null`);
    else plan.away.set(id, text2 === null ? null : text2.trim());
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
    rowsOf(rows, "close").filter((r) => r.into).map((r) => r.node)
  );
  for (const [from, into] of given.fold) {
    if (!isRequest(from) || !isRequest(into)) errors.push(`fold ${quote(from)} -> ${quote(into)}: both must be requests of the ledger (req:<n>)`);
    else if (from === into) errors.push(`fold ${quote(from)}: a request folds into another one`);
    else if (folded.has(from) || folded.has(into)) errors.push(`fold ${quote(from)} -> ${quote(into)}: a folded or split request cannot be a duplicate or a target`);
    else plan.fold.set(from, into);
  }
  for (const [from, into] of plan.fold) if (plan.fold.has(into)) errors.push(`fold ${quote(from)} -> ${quote(into)}: the target is folded in this call too`);
  const live = running(rows), liveIds = new Set(live.map((d) => d.id)), dispatches = rowsOf(rows, "dispatch"), dispatchIds = [...new Set(dispatches.map((d) => d.id).filter((id) => typeof id === "string"))];
  const hasLanded = async (id) => {
    const sha = plan.commits.get(id) ?? commitsOf(rows).get(id);
    if (sha !== void 0 && (await trunkOf(g.code))?.commits.has(sha)) return true;
    return g.edges.some((e) => {
      const doc = g.nodes.get(e.from)?.doc ?? e.from;
      return e.to === id && e.type === "cites" && !isArchived(doc) && g.is(doc, "doc") && g.nodes.get(doc).status !== "superseded";
    });
  };
  for (const [key, reason] of given.close) {
    if (!oneLine(reason)) {
      errors.push(`close ${quote(key)}: the reason must be one non-empty line`);
      continue;
    }
    const id = liveIds.has(key) ? null : lookup(g, key), why = reason.trim();
    if (isRequestId(key)) {
      const n = g.is(id, "request") ? g.nodes.get(id) : null;
      if (!n) {
        errors.push(`close ${quote(key)}: no such request in the ledger`);
        continue;
      }
      if (n.state !== "open") {
        errors.push(`close ${quote(key)}: already closed (by ${n.closed_by})`);
        continue;
      }
      if (/\b(landed|merged|released|done)\b/i.test(reason) && !await hasLanded(n.id)) {
        errors.push(`close ${quote(key)}: a landed/done outcome needs a landed request commit or a live doc reference`);
        continue;
      }
      plan.requests.set(n.id, why);
    }
    let ids;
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
  const all = [...plan.msgs.values()].flat(), rewords = counts(all.flatMap((it) => it.ref !== null && it.reword ? [it.ref] : [])), splits = counts(all.flatMap((it) => it.from ?? []));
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
    const hits = dispatchHits(key, dispatchIds), [id] = hits;
    if (id === void 0 || hits.length > 1) {
      errors.push(`resolve ${quote(key)}: ${id === void 0 ? "no dispatch of the ledger has this id or suffix" : `several dispatches end with it, give the full id: ${hits.join(", ")}`}`);
      continue;
    }
    if (plan.resolve.has(id)) {
      errors.push(`resolve ${quote(key)}: dispatch ${id} is given twice`);
      continue;
    }
    if (isoSeconds(dispatches.findLast((d) => d.id === id).ts ?? "") >= isoSeconds(since ?? "") && !isRequest(/\bmanager,\s*(req:\d+)\b/i.exec(reason)?.[1])) {
      errors.push(`resolve ${quote(key)}: post-opt-in reasons must name a manager request as \`manager, req:<n>\``);
      continue;
    }
    plan.resolve.set(id, reason.trim());
  }
  if (errors.length) throw refusal(errors.join("\n"));
  return plan;
}
function appendTo(text2, doc, id, line) {
  const lines = text2.split("\n"), at = headings(lines).find((h) => h.id === id);
  if (!at) throw refusal(`${doc}#${id}: section no longer in the doc`);
  let last = Math.min(at.end, lines.length);
  while (!lines[last - 1].trim()) last--;
  return lines.toSpliced(last, 0, line).join("\n");
}
var ledgerLine = (row) => `${JSON.stringify(row, null, 1).replace(/,\n */g, ", ").replace(/\n */g, "")}
`;
function appendRows(ledger, rows) {
  fs.appendFileSync(ledger, rows.map(ledgerLine).join(""), { flush: true });
}
var localDate = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
function closeRoutes(g, { ledger, landings }, items) {
  const project = projectOf(process.cwd()), landed = [...items].filter((id) => landings.get(id) === "landed"), out = [];
  if (project === null || !landed.length) return out;
  const back = handedBack(ledger), busy = new Set(running(ledger).map((d) => d.task));
  for (const id of landed) {
    const tasks = new Set(
      rowsOf(ledger, "dispatch").filter((d) => typeof d.task === "string" && (d.role || "implementer") === "implementer" && back.has(d.id) && !busy.has(d.task) && itemOf(g, d) === id).map((d) => d.task)
    );
    const open = /* @__PURE__ */ new Map();
    for (const a of openAttempts(readRows(), project)) if (tasks.has(a.task)) open.set(a.task, [...open.get(a.task) ?? [], a]);
    for (const [task, attempts] of [...open].sort(([a], [b]) => a < b ? -1 : 1)) {
      const { n, candidate } = attempts[0];
      const owes = open.size > 1 ? "several open tasks: record done or fail --cause" : attempts.length > 1 ? "several open attempts: record --candidate" : n !== 1 ? `${n} rounds: record done or fail --cause` : null;
      if (owes === null) recordOutcome(task, "done", project, { candidate: candStr(candidate) });
      out.push(owes === null ? `x ${task} routing closed: done ${candStr(candidate)}` : `! ${task} routing: ${owes}`);
    }
  }
  return out;
}
async function finishMigration(g) {
  if (migrationMode(g.root) !== INCREMENTAL) return [];
  const legacy = await new Layout(g).legacy(g.texts.keys());
  if (legacy.size || await drainNext(g, legacy)) return [];
  const { optIn } = docsPaths(g.root), { text: text2, newline } = readDoc(optIn);
  writeDoc(
    optIn,
    text2.split("\n").filter((l) => !MIGRATION_LINE.test(l.replace(/#.*/, "").trim())).join("\n"),
    newline
  );
  return [`migration ${INCREMENTAL} done: no legacy doc left and no module open; removed the \`migration:\` line from ${OPT_IN}`];
}
var EARLIER_SHOWN = 8;
function earlierLines(id, earlier) {
  if (!earlier.length) return [];
  const rest = earlier.length - EARLIER_SHOWN;
  return [
    ...newestFirst(earlier).slice(0, EARLIER_SHOWN).map((d) => `  earlier ${(d.ts ?? "").slice(0, 10)} ${d.record}`),
    ...rest > 0 ? [`  (+${rest} earlier: docs_graph.mjs around ${id})`] : [],
    `= ${id}: if the new decision changes or drops one of these, name that one to the Manager in this turn's reply`
  ];
}
function write(plan, g, now) {
  const { ledger } = docsPaths(g.root), ts = now.toISOString(), today = localDate(now), own = ownSession();
  const prefixes = new Set([...plan.msgs.keys()].map((k) => k.split(".")[0])), session = own ?? (prefixes.size === 1 ? [...prefixes][0] : null);
  const seat = (key) => own ?? key.split(".")[0];
  return withLedgerLock(g.root, () => {
    const rows = readLedger(ledger), messages = rowsOf(rows, "msg"), taken = [...plan.msgs.keys()].filter((key) => messages.some((r) => r.key === key)).sort();
    if (taken.length) throw refusal(`msgs ${taken.map(quote).join(", ")}: already recorded (to link it: \`also\` on an item of a new message)`);
    let id = Math.max(0, ...rowsOf(rows, "req").map((r) => isRequestId(r.id) ? Number(r.id.slice(4)) : 0));
    const out = [], add = [], touched = /* @__PURE__ */ new Set(), decided = /* @__PURE__ */ new Set(), checkTitle = /* @__PURE__ */ new Set();
    const links = new Map([...plan.msgs.keys()].map((key) => [key, /* @__PURE__ */ new Set()])), created = /* @__PURE__ */ new Set();
    const records = /* @__PURE__ */ new Map(), sectionLines = [], parts = /* @__PURE__ */ new Map();
    for (const [key, items] of plan.msgs)
      for (const it of items) {
        const req = it.ref ?? `req:${++id}`, text2 = JSON.stringify(it.text);
        for (const k of [key, ...it.also]) links.set(k, (links.get(k) ?? /* @__PURE__ */ new Set()).add(req));
        touched.add(req);
        if (it.ref === null) {
          created.add(`${key} ${req}`);
          checkTitle.add(req);
          add.push({ t: "req", id: req, ts, session: seat(key), msg: key, text: it.text, ...it.title !== null && { title: it.title }, ...it.at !== null && { at: it.at }, ...it.from !== null && { from: it.from }, ...it.reason !== null && { new: it.reason } });
          if (it.from !== null) parts.set(it.from, [...parts.get(it.from) ?? [], req]);
          out.push(
            [`+ ${req} ${key} ${text2} open`, ...it.at !== null ? [`@${short(g, it.at)}`] : [], ...it.from !== null ? [`from ${it.from}`] : []].join(" "),
            ...it.near.map((c) => `? ${req} near ${c.id} ${c.kind === "lexical" ? c.score.toFixed(2) : c.kind} ${c.state} ${JSON.stringify(clip(c.text, NEAR_CHARS))}`)
          );
        } else if (it.reword) {
          add.push({ t: "req", id: req, ts, session: seat(key), text: it.text });
          checkTitle.add(req);
          out.push(`~ ${req} text: ${JSON.stringify(clip(g.nodes.get(req).text))} -> ${text2}`);
        }
        if (it.record === null) continue;
        if (it.at !== null) {
          sectionLines.push({ at: it.at, line: `- ${today} [user] ${it.record} (on ${req})` });
          touched.add(it.at);
        } else records.set(key, { ...records.get(key), [req]: it.record });
        out.push(`+ ${req} decided: ${clip(it.record)}`, ...decided.has(req) ? [] : earlierLines(req, g.nodes.get(req)?.decisions ?? []));
        decided.add(req);
      }
    for (const [key, reqs] of links) {
      const had = new Set(messages.filter((r) => r.key === key).flatMap((r) => r.reqs ?? [])), fresh = [...reqs].filter((r) => !had.has(r)), linked = fresh.filter((r) => !created.has(`${key} ${r}`));
      if (plan.msgs.has(key) || fresh.length) add.push({ t: "msg", key, session: seat(key), ts, reqs: fresh.length ? fresh : null, ...records.has(key) && { records: records.get(key) } });
      if (!reqs.size) out.push(`= ${key} null`);
      else if (!fresh.length) out.push(`= ${key} -> ${[...reqs].join(",")}`);
      else if (linked.length) out.push(`+ ${key} -> ${linked.join(",")}`);
    }
    for (const [id2, title] of plan.title) {
      touched.add(id2);
      add.push({ t: "req", id: id2, title, ts, session });
      out.push(`~ ${id2} title: ${g.nodes.get(id2).title ?? "(none)"} -> ${title}`);
    }
    for (const [node, value] of plan.state) {
      const old = g.nodes.get(node)?.item_state ?? null, name = short(g, node);
      touched.add(node);
      if (old !== value) add.push({ t: "state", node, value, ts, session });
      out.push(old === value ? `= ${name} state: ${value ?? "(none)"}` : value === null ? `- ${name} state: ${old}` : `~ ${name} state: ${old ?? "(none)"} -> ${value}`);
    }
    for (const [node, text2] of plan.away) {
      const marks = g.nodes.get(node)?.away?.length ?? 0;
      touched.add(node);
      if (text2 !== null || marks) add.push({ t: "away", node, date: today, text: text2, ts, session });
      out.push(text2 === null ? `- ${short(g, node)} away: ${marks} cleared` : `+ ${short(g, node)} away ${today} ${clip(text2)}`);
    }
    for (const [node, sha] of plan.commits) {
      add.push({ t: "commit", node, sha, ts, session });
      touched.add(node);
    }
    const closes = rowsOf(rows, "close"), closed = new Set(closes.map((r) => r.node)), folded = new Set(closes.filter((r) => r.into).map((r) => r.node));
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
    const ended = new Set(rowsOf(rows, "report").map((r) => r.id)), done = resolved(rows);
    for (const [d, reason] of plan.close) {
      if (ended.has(d)) continue;
      add.push({ t: "report", id: d, status: "closed", reason, ts, session });
      out.push(`x ${d} closed: ${reason}`);
    }
    for (const [d, reason] of plan.resolve) {
      if (!done.has(d)) add.push({ t: "resolve", id: d, reason, ts, session });
      out.push(done.has(d) ? `= ${d} resolved` : `+ ${d} resolved: ${reason}`);
    }
    const docs = /* @__PURE__ */ new Map();
    for (const { at, line } of sectionLines) {
      const [doc, anchor] = splitId(at), was = docs.get(doc) ?? readDoc(path.join(g.docs, doc));
      docs.set(doc, { ...was, text: appendTo(was.text, doc, anchor, line) });
    }
    if (add.length) appendRows(ledger, add);
    for (const [doc, { text: text2, newline }] of docs) writeDoc(path.join(g.docs, doc), text2, newline);
    return { out, touched, decided, checkTitle };
  });
}
async function record(root, input, now = /* @__PURE__ */ new Date()) {
  if (!stateOn(root)) throw refusal(`project not opted in: no docs/${DOCS_TABLE.OPT_IN}; run \`${TOOL} init\` (after the manager's yes)`);
  const before = build(root), plan = await validate(input, before, readLedger(docsPaths(root).ledger)), { out, touched, decided, checkTitle } = write(plan, before, now);
  const g = build(root), state = await loadState(g), trunk = await trunkOf(g.code);
  const branches = await branchesOf(
    g.code,
    [...plan.commits].filter(([id]) => state.landings.get(id) === "review").map(([, sha]) => sha)
  );
  for (const [id, sha] of plan.commits) {
    const landing = state.landings.get(id), on = landing === "review" ? branches.get(sha)?.join(",") : "";
    out.push(`> ${short(g, id)} ${sha.slice(0, 7)} ${trunk || landing === "gone" ? `${landing}${on ? ` ${on}` : ""}` : "(no default branch: landing not judged)"}`);
  }
  out.push(...closeRoutes(g, state, plan.commits.keys()), ...owedLines(g, state, { sections: new Set(plan.commits.keys()) }));
  for (const id of decided) {
    const n = g.nodes.get(id);
    if (n.state === "open" && !n.item_state) out.push(`= ${id} stays open: close {${id}} if answered, state queued if work follows`);
  }
  const lang = replyLanguage() || "the Manager's language";
  for (const id of checkTitle) if (!g.nodes.get(id)?.title) out.push(`= ${id} no title: {"title": {"${id}": "<about 20 full-width characters, in ${lang}>"}}`);
  out.push(`open requests: ${g.ofType("request").filter((n) => n.state === "open").length} (${TOOL} show --filter request)`);
  out.push(...(await contradictions(g, state)).filter((a) => !/^\S+: /.test(a) || [...touched].some((id) => a.startsWith(`${id}:`))).map((a) => `! ${a}`));
  const owed = owedLines(g, state).length + planCandidates(g, state).length;
  if (owed) out.push(`owed: ${owed} (${TOOL} show --filter owed)`);
  return [...out, ...await finishMigration(g)];
}

// plugins/agent-pm-kit/lib/project-docs/init.ts
var PRIVATE_DIR = `docs/${DOCS_TABLE.PRIVATE}`;
var ROOTS = `docs/${DOCS_TABLE.EXTERNAL_ROOTS}`;
var OFF = "layout: off";
var LISTED = 5;
var isFile = (p) => fs2.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
function rmForce(target) {
  try {
    fs2.rmSync(target, { recursive: true, force: true });
  } catch (e) {
    if (e.code !== "EPERM") throw e;
    const chmodAll = (p) => {
      const st = fs2.lstatSync(p, { throwIfNoEntry: false });
      if (!st) return;
      if (st.isDirectory()) for (const n of fs2.readdirSync(p)) chmodAll(path2.join(p, n));
      if (!st.isSymbolicLink()) fs2.chmodSync(p, 511);
    };
    chmodAll(target);
    fs2.rmSync(target, { recursive: true, force: true });
  }
}
var withLine = (text2, line) => `${text2}${text2 && !text2.endsWith("\n") ? "\n" : ""}${line}
`;
var liveCorpus = (root) => {
  const { docs, privateDir } = docsPaths(root);
  return walkTree(privateDir, [".md"]).files.filter((f) => !isArchived(relPosix(f, docs))).map((f) => relPosix(f, privateDir)).filter((rel) => !rel.split("/").some((part) => part.startsWith(".")));
};
async function init(root, { gate, off }) {
  const { docs, privateDir, optIn, ledger } = docsPaths(root), roots = path2.join(root, ROOTS), adopted = stateOn(root), full = layoutOn(root);
  if (off && gate) throw refusal("--layout off refuses --gate: the gate guards the docs corpus and hidden notes, which dispatch-only does not run");
  const [misplaced] = off ? [] : misplacedPrivate(root);
  if (misplaced !== void 0) throw refusal(`docs/${misplaced}: a private-only name in public docs/: move it under ${PRIVATE_DIR}/, or declare it the project's own documentation in ${ROOTS}`);
  if (fs2.existsSync(privateDir) && !fs2.statSync(privateDir).isDirectory()) throw refusal(`${PRIVATE_DIR} exists and is not a directory`);
  const live = off && full ? liveCorpus(root) : [];
  if (live.length) throw refusal(`--layout off: ${PRIVATE_DIR} holds a live corpus (${live.slice(0, LISTED).join(", ")}${live.length > LISTED ? " ..." : ""}) the switch would orphan; archive it (docs_move.mjs --archive) or keep full mode`);
  const repo = (await git(root, ["rev-parse", "--is-inside-work-tree"]))?.trim() === "true";
  if (gate) {
    if (!repo) throw refusal(`--gate: ${root} is not a git work tree, no pre-commit to install into; run without --gate`);
    try {
      planned(await hooksOf(root));
    } catch (e) {
      throw e instanceof Refusal ? refusal(`--gate refused: ${e.message}; run without --gate, or fix the hook first`) : e;
    }
  }
  const created = [docs, privateDir, path2.join(privateDir, ".git")].filter((p) => !fs2.existsSync(p));
  const touched = [path2.join(privateDir, ".gitignore"), optIn, roots, ledger, ...repo ? [await excludeFile(root)] : []], had = new Map(touched.filter(isFile).map((f) => [f, fs2.readFileSync(f)]));
  const out = [];
  try {
    fs2.mkdirSync(privateDir, { recursive: true });
    if (!adopted) {
      const ts = (/* @__PURE__ */ new Date()).toISOString();
      fs2.writeFileSync(optIn, off ? `${OFF}
` : "");
      withLedgerLock(root, () => appendRows(ledger, [{ t: "optin", ts, session: null }]));
      out.push(`${OPT_IN}: created (${off ? "dispatch-only" : "opted in"})`, `docs/${DOCS_TABLE.LEDGER}: \`optin\` row ${ts} (the opt-in instant)`);
    } else if (off && full) {
      fs2.writeFileSync(optIn, withLine(fs2.readFileSync(optIn, "utf8"), OFF));
      out.push(`${OPT_IN}: \`${OFF}\` added (full -> dispatch-only)`);
    } else if (!off && !full) {
      const isOff = (line) => LAYOUT_LINE.exec(line.replace(/#.*/, "").trim())?.[1].toLowerCase() === "off";
      fs2.writeFileSync(
        optIn,
        fs2.readFileSync(optIn, "utf8").split(/(?<=\n)/).filter((l) => !isOff(l)).join("")
      );
      out.push(`${OPT_IN}: \`${OFF}\` removed (dispatch-only -> full)`);
      const own = isFile(roots) ? fs2.readFileSync(roots, "utf8") : "";
      if (!own.split("\n").some((l) => l.trim() === "docs")) {
        fs2.writeFileSync(roots, withLine(own, "docs"));
        out.push(`${ROOTS}: \`docs\` added: your docs stay own docs (read-only to every tool); drop the line to let layout migrations act on them`);
      }
    } else out.push(`${OPT_IN}: present, kept`);
    if (repo) {
      out.push(await ignoreCorpus(root) ?? `${PRIVATE_DIR}/ already git-ignored`);
      if (!await corpusIgnored(root)) throw new Refusal(`verify failed: git does not ignore ${PRIVATE_DIR}/ after the info/exclude step`);
    } else out.push(`${root} is not a git work tree: no ignore step`);
    out.push(await initPrivateRepo(root, `docs: start the private store (${TOOL} init)`));
    if (gate) out.push(...install(await hooksOf(root)));
    else if (!off) out.push("pre-commit gate: not installed (`git_hooks.mjs --init` installs it)");
    return out;
  } catch (e) {
    for (const p of created.reverse()) rmForce(p);
    for (const [f, bytes] of had) if (fs2.existsSync(path2.dirname(f))) fs2.writeFileSync(f, bytes);
    for (const f of touched) if (!had.has(f)) fs2.rmSync(f, { force: true });
    throw refusal(`${e.message}; restored, nothing changed`);
  }
}

// plugins/agent-pm-kit/lib/project-docs/state-tool.ts
var HELP = `usage: docs_state.mjs COMMAND ...

The state of the project: manager requests, item states, commits and away decisions, in the ledger (docs/${DOCS_TABLE.PRIVATE}/.ledger.jsonl, append-only). What is shown is derived from it, the docs graph and git on every call.

  show [--filter GROUP]... [--plan DOC] [--max-chars N] [--json [--messages]]  one line per item, \`<group> <node> <detail>\`
  show --clean --session ID                                       is this a clean point to compact: \`clean\`, exit 0; or the reasons, exit 1
  context [--work ID] [ID...]                                     the ids of a brief's \`Nodes:\` line that name nothing, one \`<id>: <why>\` line each, \`work <id>: <why>\` for the first; no line when all resolve
  rec                                                             records what a turn decided: one call per turn, before the reply, JSON on stdin
  init [--gate] [--layout off]                                    starts project state here, or switches the layout; only after the manager's yes

Groups, in print order:
  anomaly    \`! <text>\`: an open state on a landed commit and not rewritten since; a \`state\` or \`away\` row that names no item, or a state outside the grammar; a recorded commit git does not have;
             a dispatch without a \`Nodes:\` line, one that names nothing, or an implementer's hand-back without a commit (cleared by a \`resolve\`); an unknown \`req:<n>\`; a queued section no live plan holds
  migration  while \`migration: incremental\` is on: the count of legacy docs, each with its reason under --filter; with \`migration-drain: on\` the module to migrate next. An item of a legacy doc is marked \` legacy\` in every group
  backlog    plain show or --filter backlog only: how many docs and evidence/ data nothing names (drift \`orphan\`), how many live plans are archive candidates (\`plan-closed\`), and the command that lists them; none: no line
  running    dispatches without a report: \`<item> <role> <id> <task> [model]\`
  routing    this project's open routing attempts, and state notes no live task needs
  review     items whose recorded commit is on an unmerged branch: \`<node> <sha7> <branches>\`
  owed       an open request a landed section cites, until a row names the request; live plans with nothing open, anchored or running on them or below (a reader decides)
  request    open requests without an item state; \`decided\` when a message of it recorded a decision
  held, ask, manager   items in that state, with its text
  away       decisions taken while the manager was away, to be reviewed
  next       queued items not running, in review or landed: live plans (\`relations: {type: after}\` first), then reports, then requests
  report     live reports without an item state, newest first
  git        operations in progress, worktree sets (in use, dirty, unknown, removable, unmerged) with their private members, unlanded private branches, unpushed branches
Landed = the commit an item's \`commit\` row records is on the default branch; without a row nothing is judged.
Capped: next ${NEXT_PER_PLAN} per plan and ${CAPS.next} in all, report ${CAPS.report}, git ${CAPS.git}. What a cap or --max-chars leaves out is counted: \`(+N: ... --filter <group>)\`.

--clean, the reasons: a git operation in progress in the code root; of this session's own dispatches, an ended one with an open routing attempt or an implementer's hand-back without a commit row, unless a later one of the same task runs;
its manager messages since the opt-in without a \`msg\` row. A check that could not be made is a reason.

rec, the input, every key optional; a node is an id'd section \`<doc>#<id>\` or \`req:<n>\`:
  {"msgs":    {"<session8>.<record8>": null | [<item>, ...]},
   "title":   {"req:<n>": "<short title>"},
   "state":   {"<node>": "queued" | "held <blocker>" | "ask <question>" | "manager <action>" | "dropped <date> <why>" | null},
   "away":    {"<doc or node>": "<what -- why -- evidence>" | null},
   "commits": {"<node>": "<sha or unique prefix>"},
   "close":   {"<dispatch id or unique suffix>" | "<node>": "<reason or outcome>"},
   "resolve": {"<dispatch id or unique suffix>": "<reason>"},
   "fold":    {"req:<duplicate>": "req:<n>"}}
  msgs     every manager message once, by key; null = it opens and decides nothing. The key must be a message of a local transcript since the opt-in. An item is one of:
           {"text": "<request>", "title"?: "<short title>", "new"?: "<why no earlier request covers it>"}   a new request. Refused without \`new\` when an earlier one, closed ones too, reads like it, or when it has a \`record\`
           {"ref": "req:<n>", "text"?: "<new wording>", "record"?: "<decision>"}   an existing request; without \`record\` a question about it, which decides nothing
           {"text": "<part>", "title"?: "<short title>", "from": "req:<n>"}   a part of an open request, at least two per call: they take its messages and it closes
           each also takes "record" with "at": "<section>" (the decision becomes the last line of that section and closes nothing) and "also": ["<key>"] (earlier messages that belong to the request)
  title    sets or replaces an existing request's title; needs no message
  state    null = none: landed, or no longer tracked
  away     a decision taken while the manager is away, dated today; null = reviewed
  commits  the latest row of a node wins. A landed one closes the item's routing attempt when it has one handed-back implementer task of one dispatch
  close    ends a running dispatch nothing else will end, every running one of a node, or a request; an outcome that says landed, merged, released or done needs a landed commit or a live doc that cites the request
  resolve  clears a dispatch's anomaly; for one since the opt-in the reason names a request: \`manager, req:<n>\`
  fold     a duplicate closes, its messages and decisions move to the other request
Texts are one line. Any error: exit 2, all of them listed, nothing written. Printed: a line per change, under a new decision the request's earlier ones, \`?\` for requests near a new one, what a landing leaves owed, anomalies of the touched nodes.
A finished \`migration: incremental\` loses its line in docs/${DOCS_TABLE.OPT_IN}.

init makes docs/${DOCS_TABLE.PRIVATE} with its own repository, the marker docs/${DOCS_TABLE.OPT_IN} and the ledger's \`optin\` row, and keeps the directory out of the project's git through info/exclude. A second run changes nothing it finds done.
On a dispatch-only project it turns the full layout on; \`docs\` is added to .external-roots, so your own docs stay read-only to the tools. Ledger, requests and states carry over.
Refused, nothing written: an old layout, a private-only name in public docs/, --gate without a git work tree or on a hook that is no shell script, --layout off with --gate or over live docs. A step that fails restores what the run changed.

Reads: docs/, the ledger, git of the code root, the routing log and state notes under ~/.agent-pm-kit; rec and --clean also local session transcripts
Writes: rec: the ledger, a decision line in a section, the finished \`migration:\` line, a closed routing attempt and its state note; init: docs/${DOCS_TABLE.PRIVATE}, info/exclude, with --gate the pre-commit hook
Default: mutating

  --filter GROUP  only this group, uncapped; repeatable
  --plan DOC      only the items of one doc
  --max-chars N   output bound, default ${MAX_CHARS}; 0 = none
  --json          {groups: {group: [line]}, hidden: {group: N}, git_runner, items: [{id, type, title, text, state, state_text, since, opened, decision, at, messages}]}
  --messages      with --json: add ts and text (or why) from local transcripts to each item's messages
  --session ID    the full id of the calling PM session
  --gate          also install the pre-commit gate (git_hooks.mjs --init)
  --layout off    dispatch-only: requests, item states and the Stop gate; no docs corpus, drift or hidden notes
  --work ID       the item a brief works on: must be an id'd section or a request
`;
var flag = { type: "boolean" };
var text = { type: "string" };
var COMMANDS = {
  show: { usage: "docs_state.mjs show [--filter GROUP]... [--plan DOC] [--max-chars N] [--json [--messages]] | --clean --session ID", options: { filter: { type: "string", multiple: true }, plan: text, "max-chars": text, json: flag, messages: flag, clean: flag, session: text } },
  context: { usage: "docs_state.mjs context [--work ID] [ID...]", args: [0, Infinity], options: { work: text } },
  init: { usage: "docs_state.mjs init [--gate] [--layout off]", options: { gate: flag, layout: text } },
  rec: { usage: "docs_state.mjs rec < input.json" }
};
function readInput() {
  try {
    return JSON.parse(readHookStdin(true));
  } catch (e) {
    throw refusal(`stdin is not JSON: ${e.message}`);
  }
}
var main = (argv) => exitCode(async () => {
  const parsed = parseCommand(argv, COMMANDS);
  if (!parsed) {
    process.stdout.write(HELP);
    return 0;
  }
  const { command, args, values: v } = parsed;
  if (command === "rec") {
    say((await record(requireRoot(), readInput())).join("\n"));
    if (ownSession() === null) process.stderr.write(`${SEAT_UNKNOWN}
`);
    return 0;
  }
  if (command === "init") {
    if (v.layout !== void 0 && v.layout !== "off") throw new UsageError(`--layout ${v.layout}: only \`off\`; without it the full layout`);
    say((await init(requireRoot(), { gate: v.gate === true, off: v.layout === "off" })).join("\n"));
    return 0;
  }
  if (command === "context") {
    for (const line of await briefProblems(requireRoot(), v.work, args)) say(line);
    return 0;
  }
  const session = v.session, asked = v.filter ?? [], bound = String(v["max-chars"] ?? MAX_CHARS), unknown = asked.filter((n) => !NAMES.includes(n));
  if (v.clean && !session) throw new UsageError("--clean needs --session <this PM session's full id> (the SessionStart injection names it)");
  if (v.messages && !v.json) throw new UsageError("--messages needs --json");
  if (unknown.length) throw new UsageError(`--filter ${unknown.join(", ")}: one of ${NAMES.join(", ")}`);
  if (!/^\d+$/.test(bound)) throw new UsageError(`--max-chars ${bound}: a number of characters, 0 = no bound`);
  const g = build(requireRoot());
  if (v.clean) {
    const reasons = await cleanReasons(g, session);
    say(reasons.join("\n") || "clean");
    return reasons.length ? 1 : 0;
  }
  const plan = v.plan ? lookup(g, v.plan) : null;
  if (v.plan && !g.is(plan, "doc")) throw new UsageError(`--plan ${v.plan}: not a doc of the graph`);
  if (v.json) {
    const { shown, items } = await showData(g, asked, Number(bound), plan, { messages: v.messages === true });
    say(JSON.stringify({ groups: Object.fromEntries(shown.map((s) => [s.group, s.lines])), hidden: Object.fromEntries(shown.map((s) => [s.group, s.hidden])), git_runner: (await gitRunner(g.code)).name, items }, null, 1));
  } else say(showText(await show(g, asked, Number(bound), plan)));
  return 0;
});

// plugins/agent-pm-kit/skills/project-docs/tools/docs_state.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=docs_state.mjs.map
