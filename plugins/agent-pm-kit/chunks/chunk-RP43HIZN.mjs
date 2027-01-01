import {
  backlog
} from "./chunk-ONLCOLP4.mjs";
import {
  DRAIN_DAYS,
  drainNext
} from "./chunk-ZNQB3NYS.mjs";
import {
  readStoredMessages
} from "./chunk-YHTSS3GM.mjs";
import {
  Layout
} from "./chunk-7VKFXJSH.mjs";
import {
  ITEM_MARK_TYPES,
  UNKNOWN_REQUEST,
  build,
  loadState,
  lookup,
  planCandidates,
  short,
  splitId,
  trunkOf
} from "./chunk-7Z2Y7XLG.mjs";
import {
  closest
} from "./chunk-E7XBG645.mjs";
import {
  commitsOf,
  handedBack,
  resolved,
  rowsOf,
  running
} from "./chunk-Z44TYTPB.mjs";
import {
  isoSeconds
} from "./chunk-ZR7IVQEX.mjs";
import {
  LIST_NESTED,
  LIST_TREES,
  nestedIn,
  treesIn
} from "./chunk-WLKDUEDZ.mjs";
import {
  leftoverNotes,
  openAttempts,
  projectOf,
  readRows
} from "./chunk-X4QKC55J.mjs";
import {
  dispatchNodes,
  drainMode,
  git,
  gitRunner,
  isArchived,
  moduleLabel,
  readLedger,
  stateProblem,
  toHost
} from "./chunk-CPVQB5ZM.mjs";
import {
  DOCS_TABLE,
  docsPaths,
  migrationMode,
  optInAt,
  realPath,
  sameRepo,
  stateOn
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/project-docs/state.ts
import fs2 from "node:fs";
import path2 from "node:path";

// plugins/agent-pm-kit/lib/project-docs/git-state.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function pool(limit) {
  const waiting = [];
  let free = limit;
  return async (job) => {
    if (free > 0) free--;
    else
      await new Promise((go) => {
        waiting.push(go);
      });
    try {
      return await job();
    } finally {
      const next2 = waiting.shift();
      if (next2) next2();
      else free++;
    }
  };
}
var slot = pool(os.availableParallelism());
var ask = (dir, ...args) => slot(() => git(dir, args));
var linesOf = (out) => (out ?? "").split("\n").filter(Boolean);
var MARKERS = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"];
async function inProgress(code) {
  const out = await ask(code, "rev-parse", ...MARKERS.flatMap((m) => ["--git-path", m]));
  if (out === null) return null;
  const at = linesOf(out);
  return MARKERS.filter((_, i) => at[i] !== void 0 && fs.existsSync(path.resolve(code, toHost(code, at[i]))));
}
async function unpushed(code) {
  return linesOf(await ask(code, "for-each-ref", "--format=%(refname:short)%09%(upstream:track,nobracket)", "refs/heads")).flatMap((l) => {
    const [, branch, ahead] = /^(.*)\tahead (\d+)/.exec(l) ?? [];
    return branch === void 0 ? [] : [{ branch, ahead: Number(ahead) }];
  });
}
var branchesOf = async (code, shas) => new Map(await Promise.all([...new Set(shas)].map(async (sha) => [sha, linesOf(await ask(code, "for-each-ref", "--format=%(refname:short)", "--contains", sha, "refs/heads"))])));
async function landedAt(code, shas, ref) {
  if (!shas.length) return /* @__PURE__ */ new Map();
  const commits = new Map(
    linesOf(await ask(code, "log", "--format=%H %ct %P", ref)).map((l) => {
      const [sha, time, ...parents] = l.trim().split(" ");
      return [sha, { time: Number(time), parents }];
    })
  );
  const main = [], landing = /* @__PURE__ */ new Map();
  for (let at = commits.keys().next().value; at !== void 0 && commits.has(at); at = commits.get(at).parents[0]) main.push(at);
  for (const merge of main.reverse()) {
    for (const todo = [merge]; todo.length; ) {
      const sha = todo.pop(), commit = commits.get(sha);
      if (!commit || landing.has(sha)) continue;
      landing.set(sha, commits.get(merge).time);
      todo.push(...commit.parents);
    }
  }
  return new Map(shas.flatMap((sha) => landing.has(sha) ? [[sha, landing.get(sha)]] : []));
}
var sameDirKey = (p) => {
  const real = realPath(p);
  return process.platform === "win32" ? real.toLowerCase() : real;
};
var stat = (p) => {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
};
var treesOf = async (repo) => treesIn(await ask(repo, ...LIST_TREES) ?? "").map((t) => ({ ...t, path: toHost(repo, t.path) }));
async function dirty(dir) {
  const status = await ask(dir, "status", "--porcelain", "--untracked-files=all");
  return status === null ? null : status.trim() !== "";
}
async function privateRepo(main, rel, outers) {
  const repo = path.join(main, rel);
  if (await ask(repo, "remote") !== "") return null;
  const base = (await ask(repo, "symbolic-ref", "--quiet", "HEAD"))?.trim();
  const [unmerged, trees] = await Promise.all([base ? ask(repo, "for-each-ref", "--format=%(refname:lstrip=2)", `--no-merged=${base}`, "refs/heads/") : null, treesOf(repo)]);
  const unlanded = linesOf(unmerged), expected = new Map(outers.map((t) => [sameDirKey(path.join(t.path, rel)), t.path]));
  const nested = trees.slice(1).flatMap((t) => {
    const outer = expected.get(sameDirKey(t.path));
    return outer !== void 0 && stat(path.join(t.path, ".git"))?.isFile() && sameRepo(t.path, repo) ? [{ t, outer }] : [];
  });
  return {
    unlanded,
    members: await Promise.all(
      nested.map(async ({ t, outer }) => {
        const [changed, merged] = await Promise.all([dirty(t.path), t.branch !== null ? unmerged !== null && !unlanded.includes(t.branch) : base && t.head ? ask(repo, "merge-base", "--is-ancestor", t.head, base).then((r) => r !== null) : false]);
        return { outer, member: { repo: rel, branch: t.branch, path: t.path, verdict: changed === null ? "unknown" : changed ? "dirty" : merged ? "landed" : "unmerged" } };
      })
    )
  };
}
async function worktreeSets(code) {
  const [[main, ...linked], trunk] = await Promise.all([treesOf(code), trunkOf(code)]);
  if (!main) return { trees: [], unlanded: [] };
  const [outer, repos] = await Promise.all([
    Promise.all(linked.map(async (t) => ({ ...t, dirty: await dirty(t.path), merged: t.head !== null && (trunk?.commits.has(t.head) ?? false), born: (stat(path.join(t.path, ".git"))?.mtimeMs ?? 0) / 1e3 || null }))),
    ask(main.path, ...LIST_NESTED).then(
      (listing) => Promise.all(
        nestedIn(listing ?? "").filter((rel) => stat(path.join(main.path, rel, ".git"))?.isDirectory()).map(async (rel) => ({ rel, found: await privateRepo(main.path, rel, linked) }))
      )
    )
  ]);
  const found = repos.flatMap(({ rel, found: f }) => f ? [{ rel, ...f }] : []), members = found.flatMap((f) => f.members);
  return { trees: outer.map((t) => ({ ...t, members: members.filter((m) => m.outer === t.path).map((m) => m.member) })), unlanded: found.flatMap((f) => f.unlanded.map((branch) => ({ repo: f.rel, branch }))) };
}

// plugins/agent-pm-kit/lib/project-docs/state.ts
var TOOL = "docs_state.mjs";
var OPT_IN = `docs/${DOCS_TABLE.OPT_IN}`;
var INCREMENTAL = "incremental";
var MAX_CHARS = 6e3;
var TEXT_MAX = 100;
var NEXT_PER_PLAN = 3;
var CAPS = { next: 8, report: 5, git: 8 };
var ROUTING_OLDEST = 3;
var chars = (s) => [...s].length;
function clip(text, max = TEXT_MAX) {
  const all = [
    ...String(text ?? "").split(/\s+/).filter(Boolean).join(" ")
  ];
  return all.length <= max ? all.join("") : `${all.slice(0, max - 3).join("")}...`;
}
var cutWord = (s) => {
  const i = s.indexOf(" ");
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1).trim()];
};
var keyword = (n) => cutWord(n?.item_state ?? "")[0];
var epoch = (iso) => typeof iso === "string" ? isoSeconds(iso) : NaN;
var nodeOf = (g, name2) => lookup(g, name2) ?? name2;
var itemOf = (g, d) => {
  const [first] = dispatchNodes(d);
  return first === void 0 ? null : nodeOf(g, first);
};
var isItem = (g, name2) => {
  const id = lookup(g, name2);
  return g.is(id, "section") || g.is(id, "request");
};
var about = (v, id) => {
  const at = v.g.nodes.get(id)?.type === "request" ? v.g.nodes.get(id).at : void 0;
  return v.plan === null || [id, at].some((x) => x === v.plan || x?.startsWith(`${v.plan}#`));
};
var name = (v, id) => `${short(v.g, id)}${v.legacy.has(splitId(id)[0]) ? " legacy" : ""}`;
var inState = (v, word) => [...v.sections, ...v.requests].filter((n) => keyword(n) === word).map((n) => [n.id, cutWord(n.item_state)[1]]);
var isLive = (g, doc) => !isArchived(doc) && g.nodes.get(doc)?.status !== "superseded";
var byId = (m) => [...m].sort(([a], [b]) => a < b ? -1 : 1);
var livePlans = (g) => new Set(
  g.ofType("doc").filter((n) => n.kind === "plan" && (n.status ?? "live") === "live").map((n) => n.id)
);
var reportNo = (doc) => Number(/R(\d+)\.md$/.exec(doc)?.[1] ?? 0);
var liveReports = (g) => g.ofType("doc").filter((n) => n.kind === "unscheduled-finding" && isLive(g, n.id)).map((n) => n.id).sort((a, b) => reportNo(a) - reportNo(b));
var queued = (n) => n.item_state === "queued";
var OPEN_STATES = ["queued", "held", "ask", "manager"];
async function landedButOpen({ g, state }) {
  const flagged = byId(state.landings).filter(([id, l]) => l === "landed" && OPEN_STATES.includes(keyword(g.nodes.get(id)))).map(([id]) => ({ id, sha: state.commits.get(id) }));
  if (!flagged.length) return [];
  const { ref } = await trunkOf(g.code), times = await landedAt(
    g.code,
    flagged.map((f) => f.sha),
    ref
  );
  return flagged.filter(({ id, sha }) => !(epoch(g.nodes.get(id).item_state_at) > times.get(sha))).map(({ id, sha }) => `${id}: state \`${keyword(g.nodes.get(id))}\` but commit ${sha} is on ${ref}`);
}
function sectionNear(g, id) {
  const [head, anchor] = splitId(id), doc = lookup(g, head);
  const near = doc === null ? [] : closest(
    anchor,
    g.ofType("section").filter((n) => n.id.startsWith(`${doc}#`)).map((n) => splitId(n.id)[1])
  );
  return near.length ? `; did you mean ${near.map((s) => `${head}#${s}`).join(", ")}` : "";
}
async function contextProblem(g, id) {
  const [head, symbol] = splitId(id);
  if (/^req:\d+$/.test(id) || symbol && head.endsWith(".md")) return isItem(g, id) ? null : `names no id'd section or request${symbol ? sectionNear(g, id) : ""}`;
  if (!/[/.]/.test(head) || !symbol && lookup(g, head) !== null) return null;
  const file = path2.resolve(g.code, head);
  if (!fs2.existsSync(file) && !fs2.existsSync(path2.resolve(g.root, head))) return "names no file of the code root";
  return symbol && fs2.statSync(file, { throwIfNoEntry: false })?.isFile() ? g.symbols.lookup(head, symbol) : null;
}
async function briefProblems(root, work, ids) {
  const g = build(root), out = [];
  if (work && !isItem(g, work)) out.push(`work ${work}: names no id'd section or request${work.includes("#") ? sectionNear(g, work) : ""}`);
  for (const id of ids) {
    const why = await contextProblem(g, id);
    if (why) out.push(`${id}: ${why}`);
  }
  return out;
}
async function dispatchProblems({ g, state: { ledger, commits } }) {
  const since = optInAt(ledger), out = [];
  if (since === null) return out;
  const committed = new Set([...commits.keys()].map((n) => nodeOf(g, n))), back = handedBack(ledger), done = resolved(ledger), ended = new Set(rowsOf(ledger, "report").map((r) => r.id));
  for (const d of rowsOf(ledger, "dispatch")) {
    if (done.has(d.id) || d.ts && d.ts < since) continue;
    const [first, ...context] = dispatchNodes(d), item = itemOf(g, d) ?? "-", problems = [];
    if (first === void 0) problems.push("brief has no `Nodes:` line");
    else if (!isItem(g, first)) problems.push("names no id'd section or request");
    for (const id2 of ended.has(d.id) ? [] : context) {
      const why = await contextProblem(g, id2);
      if (why) problems.push(`${id2}: ${why}`);
    }
    if (first !== void 0 && d.role === "implementer" && back.has(d.id) && !committed.has(item)) problems.push("implementer report has no recorded commit");
    const id = String(d.id).slice(-12);
    if (problems.length) out.push(`${item}: dispatch ${id} ${problems.join("; ")} (clear: rec {"resolve": {"${id}": "<reason>"}})`);
  }
  return out;
}
function markProblems({ g, state: { ledger } }) {
  const current = /* @__PURE__ */ new Map();
  for (const r of ledger) {
    if (r.t !== "state" && r.t !== "away" || typeof r.node !== "string") continue;
    const key = `${r.t} ${r.node}`, value = (r.t === "state" ? r.value : r.text) ?? null;
    if (r.t === "state" || value === null || (current.get(key)?.value ?? null) === null) {
      if (current.has(key)) current.get(key).value = value;
      else current.set(key, { kind: r.t, node: r.node, value });
    }
  }
  return [...current.values()].flatMap(({ kind, node, value }) => {
    if (value === null) return [];
    const id = lookup(g, node), types = ITEM_MARK_TYPES[kind], why = kind === "state" ? stateProblem(value) : null;
    if (id === null || !types.includes(g.nodes.get(id).type)) return [`${node}: ${kind} row names no ${types.join(" or ")} of the graph`];
    return why ? [`${node}: state \`${value}\`: ${why}`] : [];
  });
}
function strayQueued({ g, sections }) {
  const read = /* @__PURE__ */ new Set([...livePlans(g), ...liveReports(g)]);
  return sections.filter((n) => queued(n) && !read.has(n.doc)).map((n) => {
    const { kind, status } = g.nodes.get(n.doc);
    return `${n.id}: state \`queued\` in a doc that is not a live plan (${kind === "plan" ? `status ${status}` : kind ? `kind ${kind}` : "no kind"}): \`next\` never lists it; move the item into a plan`;
  });
}
async function contradictions(g, state) {
  return [
    ...await trunkOf(g.code) ? [] : ["no default branch (origin/HEAD, main, master all absent): landing not judged"],
    ...byId(state.landings).filter(([, l]) => l === "gone").map(([id]) => `${id}: recorded commit ${state.commits.get(id)} is not in the repository`),
    ...await landedButOpen({ g, state }),
    ...await dispatchProblems({ g, state }),
    ...markProblems({ g, state })
  ];
}
async function anomaly(v) {
  const { g, state, plan } = v, all = [...await contradictions(g, state), ...g.findings.filter((f) => f.endsWith(UNKNOWN_REQUEST)), ...strayQueued(v)];
  return [...new Set(all)].filter((a) => plan === null || a.startsWith(`${plan}#`) || a.startsWith(`${plan}:`)).map((a) => `! ${a}`);
}
async function migration({ g, legacy, capped, plan }) {
  if (plan !== null) return [];
  const mode = migrationMode(g.root), drain = drainMode(g.root), out = [], label = `migration ${INCREMENTAL}`;
  let next2 = null;
  const pick = () => next2 ??= drainNext(g, legacy);
  if (mode !== null && mode !== INCREMENTAL) out.push(`migration \`${mode}\`: not a mode (only \`${INCREMENTAL}\`) -- fix the \`migration:\` line of ${OPT_IN}`);
  else if (mode !== null && legacy.size) {
    out.push(`${label}: ${legacy.size} legacy doc(s) left; each task migrates the legacy docs it touches (project-docs references/incremental-migration.md)${capped ? ` -- ${TOOL} show --filter migration lists them` : ""}`);
    if (!capped) out.push(...[...legacy].map(([doc, why]) => `migration ${doc} ${why}`));
  } else if (mode !== null) {
    out.push(await pick() ? `${label}: no legacy doc left, modules still to migrate: the flag stays until \`drain next\` is none (drain line, or a task on each module)` : `${label} done: no legacy doc left and no module open; the next \`rec\` removes the \`migration:\` line from ${OPT_IN}`);
  }
  if (drain !== null && drain !== "on" && drain !== "off") out.push(`migration-drain \`${drain}\`: not a mode (only \`on\`, \`off\`) -- fix the \`migration-drain:\` line of ${OPT_IN}`);
  else if (drain === "on" && mode === INCREMENTAL) {
    const to = await pick();
    out.push(to ? `drain next: ${moduleLabel(to.module)} (${to.legacy} legacy doc(s), ${to.commits} commits ${DRAIN_DAYS} d)` : "drain next: none -- every module migrated");
  }
  return out;
}
var openHere = (project) => project === null ? [] : openAttempts(readRows(), project);
function routing({ plan }) {
  const project = plan === null ? projectOf(process.cwd()) : null, open = openHere(project), notes = project === null ? [] : leftoverNotes(project);
  const oldest = [...new Set(open.toSorted((a, b) => a.t_open - b.t_open).map((a) => a.task))].slice(0, ROUTING_OLDEST);
  return [
    ...open.length ? [`routing ${open.length} open attempt(s), this project; oldest: ${oldest.join(", ")} (route.mjs audit)`] : [],
    ...notes.length ? [`routing ${notes.length} leftover state note(s): ${notes.map((n) => `${n.task} (${n.outcome ?? "no outcome"})`).join(", ")}; remove those no continuation will read: route.mjs note --remove ${notes.map((n) => n.task).join(" ")}`] : []
  ];
}
var runningLines = (v) => v.running.flatMap((d) => {
  const item = itemOf(v.g, d);
  return (item === null ? v.plan === null : about(v, item)) ? [`running ${item === null ? "-" : name(v, item)} ${d.role || "implementer"} ${d.id} ${clip(d.task)}${d.model ? ` ${d.model}` : ""}`] : [];
});
async function review(v) {
  const listed = new Set(inState(v, "held").map(([id]) => id));
  return [...await v.review()].filter(([id]) => about(v, id) && !listed.has(id)).map(([id, r]) => `review ${name(v, id)} ${r.sha} ${r.branches}`);
}
var held = async (v) => {
  const commits = await v.review();
  return inState(v, "held").map(([id, why]) => {
    const r = commits.get(id);
    return `held ${name(v, id)} ${clip(why)}${r ? ` (${r.sha} on ${r.branches})` : ""}`;
  });
};
function owedLines(g, { ledger, commits, landings }, { sections, doc } = {}) {
  const cites = g.edges.filter((e) => {
    const from = g.nodes.get(e.from), to = g.nodes.get(e.to);
    return e.type === "cites" && from?.type === "section" && landings.get(e.from) === "landed" && to?.type === "request" && to.state === "open" && !to.item_state?.startsWith("dropped") && (!sections || sections.has(e.from)) && (doc == null || from.doc === doc);
  });
  if (!cites.length) return [];
  const ids = /* @__PURE__ */ new Map(), idOf = (n) => {
    let id = ids.get(n);
    if (id === void 0) ids.set(n, id = nodeOf(g, n));
    return id;
  };
  const landed = new Map(
    rowsOf(ledger, "commit").filter((r) => typeof r.node === "string").map((r) => [idOf(r.node), epoch(r.ts)])
  ), acted = /* @__PURE__ */ new Map();
  for (const r of ledger) {
    const at = epoch(r.ts);
    if (!Number.isNaN(at)) {
      for (const id of [r.node, ...r.t === "dispatch" ? dispatchNodes(r).map(idOf) : []]) if (typeof id === "string") acted.set(id, Math.max(at, acted.get(id) ?? at));
    }
  }
  return [...new Set(cites.filter((e) => !(acted.get(e.to) >= landed.get(e.from))).map((e) => `owed ${e.to}: ${short(g, e.from)} landed ${commits.get(e.from).slice(0, 7)}`))];
}
var owed = ({ g, state, plan }) => [
  ...owedLines(g, state, { doc: plan }),
  ...planCandidates(g, state).filter((d) => plan === null || d === plan).map((d) => `archive? ${d}: docs_move.mjs --archive ${d}`)
];
var request = (v) => v.requests.filter((n) => v.state.landings.get(n.id) !== "review" && !n.item_state).map((n) => {
  const [head, text] = n.decided ? [`decided ${(n.decided.ts ?? "").slice(0, 10)}`, n.decided.record] : ["open", n.text];
  return `request ${n.id} ${head}${n.at ? ` @${name(v, n.at)}` : ""} ${JSON.stringify(clip(text))}`;
});
var away = (v) => [...v.g.nodes.values()].filter((n) => ITEM_MARK_TYPES.away.includes(n.type) && (n.type === "request" || isLive(v.g, n.doc ?? n.id)) && about(v, n.id)).flatMap((n) => (n.away ?? []).map((a) => `away ${name(v, n.id)} ${a.date} ${clip(a.text)}`));
function inPlanOrder(g, plans) {
  const out = /* @__PURE__ */ new Set(), seen = /* @__PURE__ */ new Set();
  const visit = (doc) => {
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
function headingRest(n) {
  const id = splitId(n.id)[1], title = n.title ?? "", bare = title.replace(/^[*_`~ ]+/, "");
  return bare.startsWith(id) ? bare.slice(id.length).replace(/^[*_`~]*[ :.-]*/, "") : title;
}
function next(v) {
  const { g, state } = v, busy = new Set(v.running.map((d) => itemOf(g, d))), waits = (n) => queued(n) && !busy.has(n.id) && !state.landings.has(n.id);
  const sections = v.sections.filter(waits), lines = [];
  let hidden = 0;
  for (const doc of /* @__PURE__ */ new Set([...inPlanOrder(g, livePlans(g)), ...liveReports(g)])) {
    const all = sections.filter((n) => n.doc === doc), shown = v.capped ? all.slice(0, NEXT_PER_PLAN) : all;
    hidden += all.length - shown.length;
    lines.push(...shown.map((n) => `next ${name(v, n.id)} ${clip(headingRest(n))}`.trimEnd()));
  }
  return { hidden, lines: [...lines, ...v.requests.filter(waits).map((n) => `next ${n.id} ${JSON.stringify(clip(n.text))}`)] };
}
var LISTED_ELSEWHERE = ["dropped", "held", "ask", "manager"];
var report = (v) => v.plan !== null ? [] : liveReports(v.g).sort((a, b) => reportNo(b) - reportNo(a)).flatMap((doc) => {
  const item = v.g.nodes.get(`${doc}#${path2.posix.basename(doc, ".md")}`), n = v.g.nodes.get(doc);
  return item && (queued(item) || LISTED_ELSEWHERE.includes(keyword(item))) ? [] : [`report ${name(v, doc)}${item?.item_state ? ` [${item.item_state}]` : ""} ${clip(n.one_line || n.title)}`];
});
var unfiled = ({ g, state, plan }) => {
  if (plan !== null) return [];
  const { unnamed, candidates } = backlog(g, state);
  const counts = [...unnamed ? [`${unnamed} docs/evidence nothing names`] : [], ...candidates ? [`${candidates} live plan(s) to archive?`] : []];
  return counts.length ? [`backlog ${counts.join(", ")}: docs_drift.mjs --only orphan --only plan-closed`] : [];
};
function worktreeLines(trees, live, rows) {
  const recorded = (ds) => new Set(
    ds.flatMap((d) => Array.isArray(d.worktrees) ? d.worktrees : []).filter((w) => typeof w?.path === "string").map((w) => sameDirKey(w.path))
  );
  const used = recorded(live), claimed = recorded(rowsOf(rows, "dispatch"));
  const pending = Math.min(
    ...live.filter((d) => d.isolation === "worktree" && !d.worktrees?.length).map((d) => epoch(d.since ?? d.ts)).filter((t) => !Number.isNaN(t))
  );
  return trees.flatMap((t) => {
    const key = sameDirKey(t.path), has = (verdict2) => t.members.some((m) => m.verdict === verdict2);
    const verdict = used.has(key) || t.born !== null && t.born >= pending && !claimed.has(key) ? "in use" : t.dirty || has("dirty") ? "dirty" : t.dirty === null || has("unknown") ? "unknown" : t.merged && !has("unmerged") ? "removable" : "unmerged";
    return [`git worktree ${t.branch ?? "(detached)"} ${t.path} ${verdict}`, ...t.members.map((m) => `git member ${m.repo} ${m.branch ?? "(detached)"} ${m.path} ${m.verdict}`)];
  });
}
async function gitLines({ g: { code }, plan, running: live, state }) {
  if (plan !== null) return [];
  const [{ fallback }, busy, { trees, unlanded }, ahead] = await Promise.all([gitRunner(code), inProgress(code), worktreeSets(code), unpushed(code)]);
  return [
    ...fallback ? [`git runner host: wsl.exe probe failed (${fallback}); worktree dirty may be false (symlinks, autocrlf)`] : [],
    // first: it qualifies the verdicts below
    ...(busy ?? []).map((m) => `git in-progress ${m}`),
    ...worktreeLines(trees, live, state.ledger),
    ...unlanded.map((u) => `git unlanded member ${u.repo} ${u.branch}`),
    ...ahead.map((u) => `git unpushed ${u.branch} ahead ${u.ahead}`)
  ];
}
var GROUPS = {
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
  git: gitLines
};
var NAMES = Object.keys(GROUPS);
var more = ({ group, hidden }) => hidden ? [`(+${hidden}: ${TOOL} show --filter ${group})`] : [];
async function buildView(g, asked, plan) {
  const state = await loadState(g);
  const reviewed = async () => {
    const pending = byId(state.landings).filter(([, l]) => l === "review").map(([id]) => ({ id, sha: state.commits.get(id) })), on = await branchesOf(
      g.code,
      pending.map((p) => p.sha)
    );
    return new Map(pending.map(({ id, sha }) => [id, { sha: sha.slice(0, 7), branches: on.get(sha).join(",") || "(no local branch)" }]));
  };
  let inReview = null;
  const v = {
    g,
    state,
    plan,
    capped: !asked.length,
    running: running(state.ledger),
    sections: [],
    requests: [],
    legacy: plan === null && migrationMode(g.root) === INCREMENTAL ? await new Layout(g).legacy(g.texts.keys()) : /* @__PURE__ */ new Map(),
    review: () => inReview ??= reviewed()
  };
  v.sections = g.ofType("section").filter((n) => isLive(g, n.doc) && about(v, n.id));
  v.requests = g.ofType("request").filter((n) => n.state === "open" && about(v, n.id));
  return v;
}
async function renderShown(v, asked, maxChars, left = []) {
  const shown = await Promise.all(
    NAMES.filter((n) => v.capped ? !left.includes(n) : asked.includes(n)).map(async (group) => {
      const got = await GROUPS[group](v), { lines, hidden } = Array.isArray(got) ? { lines: got, hidden: 0 } : got, cap = v.capped ? CAPS[group] ?? Infinity : Infinity;
      return { group, lines: lines.slice(0, cap), hidden: hidden + Math.max(lines.length - cap, 0) };
    })
  );
  if (!maxChars) return shown;
  const size = (lines) => lines.reduce((sum, l) => sum + chars(l) + 1, 0);
  let total = shown.reduce((sum, s) => sum + size(s.lines) + size(more(s)), 0);
  for (const s of shown.toReversed()) {
    while (total > maxChars && s.lines.length) {
      const before = size(more(s)), line = s.lines.pop();
      s.hidden++;
      total += size(more(s)) - before - chars(line) - 1;
    }
  }
  return shown;
}
async function renderItems(v, asked, withMessages) {
  const want = (group) => !asked.length || asked.includes(group);
  const byState = (word) => [...v.sections, ...v.requests].filter((n) => keyword(n) === word);
  const queuedNodes = () => {
    const sections = v.sections.filter(queued), ordered = [], seen = /* @__PURE__ */ new Set();
    for (const doc of /* @__PURE__ */ new Set([...inPlanOrder(v.g, livePlans(v.g)), ...liveReports(v.g)])) {
      for (const n of sections)
        if (n.doc === doc && !seen.has(n.id)) {
          seen.add(n.id);
          ordered.push(n);
        }
    }
    for (const n of sections) if (!seen.has(n.id)) ordered.push(n);
    return [...ordered, ...v.requests.filter(queued)];
  };
  const nodes = [
    ...want("ask") ? byState("ask").map((n) => [n, "ask"]) : [],
    ...want("manager") ? byState("manager").map((n) => [n, "manager"]) : [],
    ...want("request") ? v.requests.filter((n) => !n.item_state).map((n) => [n, n.decided ? "decided" : "open"]) : [],
    ...want("held") ? byState("held").map((n) => [n, "held"]) : [],
    ...want("next") ? queuedNodes().map((n) => [n, "queued"]) : []
  ];
  const keys = withMessages ? [...new Set(nodes.flatMap(([n]) => n.msgs ?? []))] : [];
  const stored = keys.length ? await readStoredMessages(keys) : null;
  const formatMessage = (key) => {
    if (!withMessages) return { key };
    const m = stored?.get(key);
    if (!m) return { key, ts: null, text: null, why: "not found" };
    if ("why" in m) return { key, ts: null, text: null, why: m.why };
    return { key, ts: m.ts, text: [...m.typed, ...m.quotes.map((l) => `> ${l}`.trimEnd()), ...m.answers.map((l) => `? ${l}`.trimEnd())].join("\n") };
  };
  return nodes.map(([n, state]) => {
    const isReq = n.type === "request", opened = isReq ? n.ts ?? null : null;
    const stateText = state === "ask" || state === "manager" || state === "held" ? cutWord(n.item_state)[1] || null : null;
    const since = state === "open" ? opened : state === "decided" ? n.decided?.ts ?? null : n.item_state_at ?? null;
    return {
      id: n.id,
      type: isReq ? "request" : "section",
      title: isReq ? n.title ?? null : headingRest(n) || null,
      text: isReq ? n.text ?? null : null,
      state,
      state_text: stateText,
      since,
      opened,
      decision: n.decided ? { ts: n.decided.ts ?? null, key: n.decided.key, text: n.decided.record } : null,
      at: isReq ? n.at ?? null : null,
      messages: (n.msgs ?? []).map(formatMessage)
    };
  });
}
async function show(g, asked, maxChars, plan) {
  return renderShown(await buildView(g, asked, plan), asked, maxChars);
}
async function showData(g, asked, maxChars, plan, { messages = false } = {}) {
  const v = await buildView(g, asked, plan), [shown, items] = await Promise.all([renderShown(v, asked, maxChars, ["backlog"]), renderItems(v, asked, messages)]);
  return { shown, items };
}
var showText = (shown) => shown.flatMap((s) => [...s.lines, ...more(s)]).join("\n") || "no open state";
var showAll = async (root) => showText(await show(build(root), [], MAX_CHARS, null));
async function messageReasons(root, rows, session) {
  if (!stateOn(root)) return [];
  const since = optInAt(rows);
  if (since === null) return ["manager messages and hand-backs not checked: the ledger has no `optin` row"];
  const { sessionKeys, TranscriptError } = await import("./transcripts-scan-F32GQFCW.mjs");
  try {
    const known = new Set(rowsOf(rows, "msg").map((r) => r.key)), missing = [...new Set(await sessionKeys(session, since))].filter((k) => !known.has(k));
    return missing.length ? [`unrecorded manager messages: ${missing.join(", ")} (record with ${TOOL} rec)`] : [];
  } catch (e) {
    if (e instanceof TranscriptError) return [`manager messages not checked: ${e.message}`];
    throw e;
  }
}
async function gitReasons(code) {
  const found = await inProgress(code);
  if (found?.length) return [`git operation in progress in the code root: ${found.join(", ")}`];
  return found === null && fs2.existsSync(path2.join(code, ".git")) ? ["git operation in progress not checked: git failed in the code root"] : [];
}
function dispatchReasons(g, rows, session) {
  const live = running(rows), latest = /* @__PURE__ */ new Map(), dispatches = rowsOf(rows, "dispatch");
  for (const { task, ts } of live) if (typeof task === "string" && task.trim()) latest.set(task, Math.max(epoch(ts) || -Infinity, latest.get(task) ?? -Infinity));
  const continued = (task, started) => typeof task === "string" && latest.get(task) > started;
  const liveIds = new Set(live.map((d) => d.id)), ended = new Map(dispatches.filter((d) => !liveIds.has(d.id)).map((d) => [d.id, d]));
  const open = openHere(projectOf(process.cwd())).filter(({ dispatch, task }) => {
    const row = dispatch?.session === session ? ended.get(dispatch.id ?? "") : void 0;
    return row && !continued(task, epoch(row.ts));
  });
  const committed = new Set([...commitsOf(rows).keys()].map((n) => nodeOf(g, n))), back = handedBack(rows), done = resolved(rows), since = epoch(optInAt(rows));
  const owing = dispatches.filter((d) => d.session === session && back.has(d.id) && !done.has(d.id) && (d.role || "implementer") === "implementer" && epoch(d.ts) >= since && !continued(d.task, epoch(d.ts)));
  return [
    ...open.length ? [`open routing attempts: ${open.length} (route.mjs audit)`] : [],
    ...owing.flatMap((d) => {
      const item = itemOf(g, d);
      return item === null ? [`implementer hand-back ${d.id} has no Nodes item or commit row`] : committed.has(item) ? [] : [`implementer hand-back ${d.id} has no commit row for ${item}`];
    })
  ];
}
async function cleanReasons(g, session) {
  const rows = readLedger(docsPaths(g.root).ledger), [git2, messages] = await Promise.all([gitReasons(g.code), messageReasons(g.root, rows, session)]);
  return [...git2, ...dispatchReasons(g, rows, session), ...messages];
}

export {
  branchesOf,
  TOOL,
  OPT_IN,
  INCREMENTAL,
  MAX_CHARS,
  NEXT_PER_PLAN,
  CAPS,
  clip,
  nodeOf,
  itemOf,
  isItem,
  sectionNear,
  contextProblem,
  briefProblems,
  contradictions,
  owedLines,
  NAMES,
  more,
  show,
  showData,
  showText,
  showAll,
  cleanReasons
};
//# sourceMappingURL=chunk-RP43HIZN.mjs.map
