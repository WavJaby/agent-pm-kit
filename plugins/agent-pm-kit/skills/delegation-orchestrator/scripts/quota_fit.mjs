#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  OWN_MIN_N
} from "../../../chunks/chunk-TSNN6EQ5.mjs";
import {
  LEVEL_BOOTS,
  atNow,
  fitRatio,
  levelsOf,
  refModel
} from "../../../chunks/chunk-HREEI4CC.mjs";
import {
  doneTasks,
  levelLine
} from "../../../chunks/chunk-UQGASYDG.mjs";
import {
  windowRatios
} from "../../../chunks/chunk-ONS622AP.mjs";
import {
  cellKey,
  taskCosts
} from "../../../chunks/chunk-LH2LVB2B.mjs";
import {
  readRows
} from "../../../chunks/chunk-5SQO2MOD.mjs";
import "../../../chunks/chunk-GU7OSSWG.mjs";
import {
  DEFAULT_PLATFORM,
  FLAG_REASON,
  LOCAL,
  PARSER_VERSION,
  WINDOW_QUOTAS,
  addQuota,
  byPlan,
  codexUsage,
  fit,
  intervals,
  intervalsByAcct,
  isWorkerSession,
  latestWindowRows,
  loadMeters,
  loadUsage,
  parseSince,
  pctOf,
  planOf,
  policies,
  spendBuckets,
  stamp
} from "../../../chunks/chunk-SJGHPX3U.mjs";
import {
  effective
} from "../../../chunks/chunk-NNQ42KBT.mjs";
import "../../../chunks/chunk-E43IWXP2.mjs";
import {
  writeFileAtomic
} from "../../../chunks/chunk-ENPIDIIG.mjs";
import {
  QUOTA_GROUPS
} from "../../../chunks/chunk-2IGRJFAA.mjs";
import "../../../chunks/chunk-NZAMWIVQ.mjs";
import "../../../chunks/chunk-MSMOFQSU.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/quota/fit.ts
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var PLATFORMS = ["claude", "codex", "antigravity"];
var WINDOWS = ["5h", "7d"];
var DROPS = { none: [], other: ["other"], both: ["other", "outlier"] };
var MIXES = ["opus-only", "haiku-only", "plan+haiku", "haiku->opus escalation", "mixed"];
var BORROW = { "gemini-4-hydrogen": "gemini-4-neon" };
var sum = (v) => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
var byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function median(v) {
  const s = [...v].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
var pricedOf = (recs, a) => recs.filter((r) => r.usd !== null && Math.floor(r.t / 60) * 60 < a.until);
var localOf = (recs, sessions) => recs.filter((r) => sessions.get(r.path).machine === LOCAL);
var rowsOf = (platform, a) => loadMeters(a.since, platform).filter((r) => r.t <= a.until);
var plainFit = (ivs, a, boots) => fit(ivs, { exclude: DROPS[a.exclude], ...boots && { boots } });
var levelsIn = (five, a) => levelsOf(five, (ivs) => plainFit(ivs, a, LEVEL_BOOTS));
var fitOf = (ivs, levels, a) => plainFit(atNow(ivs, levels), a);
function levelNow(levels) {
  const { factor, from, n } = levels.at(-1);
  return factor === 1 ? null : { factor, since: Number.isFinite(from) ? from : null, n };
}
function mixOf(recs) {
  const fams = [...new Set(recs.map((r) => r.fam))], plan = new Set(recs.filter((r) => r.plan).map((r) => r.fam)), rest = new Set(recs.filter((r) => !r.plan).map((r) => r.fam));
  if (fams.length === 1) return `${fams[0]}-only`;
  if (plan.size && !(plan.size === 1 && plan.has("haiku")) && rest.size === 1 && rest.has("haiku")) return "plan+haiku";
  const first = recs.reduce((x, r) => r.t < x.t || r.t === x.t && r.fam < x.fam ? r : x);
  return fams.length === 2 && fams.includes("haiku") && fams.includes("opus") && first.fam === "haiku" ? "haiku->opus escalation" : "mixed";
}
function taskRows(recs, sessions) {
  const by = /* @__PURE__ */ new Map(), loose = /* @__PURE__ */ new Set(), nameless = /* @__PURE__ */ new Set(), un = { sessions: 0, usd: 0, worker: 0, workerUsd: 0, remoteUsd: 0 };
  for (const r of recs) {
    const s = sessions.get(r.path);
    if (s.task !== null) {
      const mine = by.get(s.task);
      if (mine) mine.push(r);
      else by.set(s.task, [r]);
      continue;
    }
    loose.add(r.path);
    un.usd += r.usd;
    if (s.machine !== LOCAL) un.remoteUsd += r.usd;
    if (isWorkerSession(s)) {
      nameless.add(r.path);
      un.workerUsd += r.usd;
    }
  }
  const tasks = [...by].map(([task, rs]) => {
    const quota = {}, own = /* @__PURE__ */ new Map(), kinds = /* @__PURE__ */ new Set();
    for (const r of rs) {
      const m = sessions.get(r.path), s = own.get(r.path) ?? { label: m.parent ? `${m.parent}/${m.id}` : m.id, phase: m.phase, usd: 0, fams: /* @__PURE__ */ new Set(), first: r.t, last: r.t };
      if (m.task_kind) kinds.add(m.task_kind);
      quota[r.fam] = addQuota(quota[r.fam], r.quotaUsd);
      s.usd += r.usd;
      s.fams.add(r.fam);
      s.first = Math.min(s.first, r.t);
      s.last = Math.max(s.last, r.t);
      own.set(r.path, s);
    }
    const total = sum(rs.map((r) => r.usd)), list = [...own.values()].sort((a, b) => a.first - b.first), planned = (r) => sessions.get(r.path).phase === "plan";
    return {
      task,
      kind: kinds.size > 1 ? "mixed" : [...kinds][0] ?? null,
      total,
      quota,
      plan: total ? sum(rs.filter(planned).map((r) => r.usd)) / total : null,
      first: Math.min(...list.map((s) => s.first)),
      last: Math.max(...list.map((s) => s.last)),
      mix: mixOf(rs.map((r) => ({ t: r.t, fam: r.fam, plan: planned(r) }))),
      sessions: list
    };
  });
  tasks.sort((a, b) => b.total - a.total || byText(a.task, b.task));
  return { tasks, untagged: { ...un, sessions: loose.size, worker: nameless.size } };
}
function estimate(quota, w) {
  const parts = Object.entries(quota).filter(([fam]) => w[fam] !== void 0).map(([fam, v]) => pctOf(v, w[fam]));
  return parts.length ? sum(parts) : null;
}
var fitsFile = () => path.join(stateRoot(), "routing", "fits.json");
function planFits(ivsOf, a) {
  const ivs5 = ivsOf("5h"), levels = levelsIn(ivs5, a), five = fitOf(ivs5, levels, a), week = fitOf(ivsOf("7d"), levels, a), none = [null, null, null];
  const weights = Object.fromEntries(
    [.../* @__PURE__ */ new Set([...Object.keys(five.res), ...Object.keys(week.res)])].sort().map((fam) => {
      const [w5, lo5, hi5] = five.res[fam] ?? none, [w7, lo7, hi7] = week.res[fam] ?? none;
      return [fam, { n: five.n, w5, lo5, hi5, w7, lo7, hi7 }];
    })
  );
  return { weights, level: levelNow(levels) };
}
function costStats(tasks) {
  const listed = taskCosts(), cells = /* @__PURE__ */ new Map(), ratios = [], spreads = [];
  for (const d of doneTasks(readRows())) {
    const key = JSON.stringify([d.model, d.effort, d.kind]), cell = cells.get(key) ?? { bench: listed.get(cellKey(d.model, d.effort))?.usd ?? 0, names: /* @__PURE__ */ new Set(), usd: [] };
    cells.set(key, cell);
    if (cell.names.has(d.task)) continue;
    cell.names.add(d.task);
    const usd = tasks.find((t) => t.task === d.task && t.kind === d.kind && t.usd[d.model])?.usd[d.model];
    if (usd) cell.usd.push(usd);
  }
  for (const { bench, usd } of cells.values()) {
    if (usd.length < OWN_MIN_N) continue;
    const mid = median(usd), p80 = usd.sort((x, y) => x - y)[Math.min(usd.length - 1, Math.floor(0.8 * usd.length))];
    spreads.push(p80 / mid);
    if (bench > 0) ratios.push(mid / bench);
  }
  const stat = (v) => ({ value: v.length ? median(v) : null, n: v.length });
  return { ratio: stat(ratios), spread: stat(spreads) };
}
async function fitAll(a) {
  const pol = policies(), plans = {}, level = {}, k75 = {}, tasks = [], used = /* @__PURE__ */ new Map();
  const addTasks = (key, recs, sessions) => {
    const w5 = Object.fromEntries(Object.entries(plans[key] ?? {}).flatMap(([fam, w]) => w.w5 === null ? [] : [[fam, w.w5]]));
    for (const t of taskRows(recs, sessions).tasks) tasks.push({ task: t.task, kind: t.kind, plan: key, usd: t.quota, est5: estimate(t.quota, w5) });
  };
  for (const platform of ["claude", "codex"]) {
    const { recs, sessions } = await (platform === "codex" ? codexUsage(a.since, { auth: null }) : loadUsage(a.since));
    const paid2 = pricedOf(recs, a), spend2 = spendBuckets(localOf(paid2, sessions));
    for (const [key, rawRows] of byPlan(rowsOf(platform, a), pol)) {
      const rows2 = latestWindowRows(rawRows), got = planFits((quota) => intervals(rows2, spend2, { quota, window: a.window }), a);
      plans[key] = { ...plans[key], ...got.weights };
      if (got.level) level[key] = got.level;
      const { pooled } = windowRatios(rows2);
      if (pooled) k75[key] = pooled;
    }
    for (const [key, mine] of byPlan(paid2, pol)) {
      used.set(key, [...used.get(key) ?? [], ...mine]);
      addTasks(key, mine, sessions);
    }
  }
  const { rows, groups, paid, spend } = await groupInput(a);
  const cut = Object.fromEntries(WINDOWS.map((quota) => [quota, intervalsByAcct(rows, spend, { quota, window: a.window }).by]));
  for (const g of groups) {
    const { weights: got, level: now } = planFits((quota) => cut[quota].get(g) ?? [], a);
    for (const [fam, from] of Object.entries(BORROW)) if (got[from] && !got[fam]) got[fam] = { ...got[from], borrowed: from };
    if (Object.keys(got).length) plans[g] = got;
    if (now) level[g] = now;
    used.set(
      g,
      paid.filter((r) => r.acct === g)
    );
  }
  for (const [g, k] of windowRatios(rows).by) k75[g] = k;
  return { doc: { written: Math.floor(Date.now() / 1e3), parser: PARSER_VERSION, window: a.window, plans, level, k75, tasks, ...costStats(tasks) }, used };
}
async function groupInput(a) {
  const rows = rowsOf("antigravity", a), usage = await loadUsage(a.since, "antigravity"), paid = pricedOf(usage.recs, a);
  return { rows, usage, paid, groups: [.../* @__PURE__ */ new Set([...QUOTA_GROUPS.map(([g]) => g), ...rows.map((r) => r.acct)])], spend: spendBuckets(paid) };
}
function* ratioLines({ plans, k75 }, used) {
  for (const [key, k] of Object.entries(k75).sort(([x], [y]) => byText(x, y))) {
    const w = plans[key]?.[refModel(used.get(key) ?? []) ?? ""], got = w && w.w5 !== null && w.w7 !== null ? fitRatio([w.w5, w.lo5, w.hi5], [w.w7, w.lo7, w.hi7]) : null, inv = 1 / k.value;
    yield got && k.value > 0 ? `${key}: k75 ${k.value.toFixed(3)} ratio_of 1/R ${got[0].toFixed(2)} [${got[1].toFixed(2)}..${got[2].toFixed(2)}]${inv < got[1] || inv > got[2] ? ` OUTSIDE (1/k=${inv.toFixed(2)})` : ""}` : `${key}: k75 ${k.value.toFixed(3)} ratio_of 1/R \u2013 [\u2013..\u2013]`;
  }
}
async function writeFits(a) {
  const { doc, used } = await fitAll(a), file = fitsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(doc, null, 1)}
`);
  return [...ratioLines(doc, used), ...Object.entries(doc.level).map(([key, l]) => levelLine(key, l)), file];
}
function perPercent([w, lo, hi]) {
  const f = (v) => v > 0 ? (1 / v).toFixed(2) : "inf";
  return w > 0 ? `${f(w)} $/% (${f(hi)}..${f(lo)}), 100 % = $${(100 / w).toFixed(0)}` : "n/a $/%";
}
function* fitLines(label, ivs, five, a) {
  const levels = levelsIn(five, a), now = levelNow(levels), { res, rms, n, flags, sigma } = fitOf(ivs, levels, a), found = Object.entries(res);
  yield `== ${label}: ${ivs.length} intervals`;
  if (now) yield levelLine(label, now);
  yield found.length ? `robust, exclude=${a.exclude}: ${n} intervals used, rms ${rms.toFixed(2)}%, sigma ${sigma.toFixed(2)}%` : `no fit: ${n} usable intervals`;
  for (const [i, f] of Object.entries(flags)) {
    const [t0, t1, x, du] = ivs[Number(i)];
    yield `  ${DROPS[a.exclude].includes(f.kind) ? "excluded" : "kept"} ${stamp(t0)}-${stamp(t1).slice(6)} $${sum(Object.values(x)).toFixed(2)} +${du}%: ${FLAG_REASON[f.kind]}: ${f.detail}`;
  }
  for (const [fam, w] of found) yield `  ${fam}: ${w[0].toFixed(3)} %/$  (10-90 %: ${w[1].toFixed(3)}..${w[2].toFixed(3)})  = ${perPercent(w)}`;
}
var familiesOf = (spend) => [...new Set([...spend.values()].flatMap((m) => [...m.values()].flatMap((x) => Object.keys(x))))].sort();
var spentLine = (minutes) => {
  const mine = /* @__PURE__ */ new Map([[null, minutes ?? /* @__PURE__ */ new Map()]]);
  return familiesOf(mine).map((f) => `${f} $${sum([...mine.get(null).values()].map((x) => x[f] ?? 0)).toFixed(2)}`).join(", ") || "none";
};
function* unpricedLine(recs) {
  const n = /* @__PURE__ */ new Map();
  for (const r of recs) if (r.usd === null) n.set(r.fam, (n.get(r.fam) ?? 0) + 1);
  if (n.size) yield `  unpriced, left out of $: ${[...n].map(([m, k]) => `${m} ${k} responses`).join(", ")}`;
}
async function* accountReport(platform, quota, min, a) {
  const pol = policies(), rows = rowsOf(platform, a), { recs, sessions } = await loadUsage(a.since, platform), spend = spendBuckets(localOf(pricedOf(recs, a), sessions)), cut = (q) => intervalsByAcct(rows, spend, { quota: q, window: a.window }).by, by = cut(quota), five = quota === "5h" ? by : cut("5h");
  yield `rows ${rows.length}, families ${familiesOf(spend).join(", ")}, intervals ${[...by].map(([ac, v]) => `${ac} ${v.length}`).join(", ")}`;
  for (const [ac, minutes] of spend) yield `  acct ${ac}: ${spentLine(minutes)}`;
  yield* unpricedLine(recs);
  const pools = [...by].filter(([, v]) => v.length >= min).map(([ac, ivs]) => ({ label: `acct ${ac}`, ivs, five: five.get(ac) ?? [] }));
  for (const [key, rawRs] of byPlan(rows, pol)) {
    const rs = latestWindowRows(rawRs), accts = [...new Set(rs.map((r) => r.acct ?? null))];
    pools.push({ label: planOf(pol, accts[0], rs.at(-1)?.plan) ? `pooled plan ${key} (${accts.join(", ")})` : `unknown plan, not pooled: acct ${accts[0]}`, ivs: intervals(rs, spend, { quota, window: a.window }), five: intervals(rs, spend, { quota: "5h", window: a.window }) });
  }
  for (const p of pools) yield* fitLines(p.label, p.ivs, p.five, a);
}
async function* groupReport(a) {
  const { rows, groups, spend, usage } = await groupInput(a);
  yield `meter rows ${rows.length}, groups ${groups.join(", ")}, families ${familiesOf(spend).join(", ")}`;
  for (const g of groups) yield `  group ${g}: ${spentLine(spend.get(g))}`;
  yield* unpricedLine(usage.recs);
  const cut = (quota) => intervalsByAcct(rows, spend, { quota, window: a.window }).by, five = cut("5h");
  for (const [window, quota] of Object.entries(WINDOW_QUOTAS)) {
    const by = cut(quota);
    for (const g of groups) yield* fitLines(`${g} (${window} quota)`, by.get(g) ?? [], five.get(g) ?? [], a);
  }
}
async function* taskReport(verbose, a) {
  const pol = policies(), rows = byPlan(rowsOf(DEFAULT_PLATFORM, a), pol), { recs, sessions } = await loadUsage(a.since), paid = byPlan(pricedOf(recs, a), pol);
  for (const key of /* @__PURE__ */ new Set([...rows.keys(), ...paid.keys()])) {
    const mine = paid.get(key) ?? [], spend = spendBuckets(localOf(mine, sessions));
    const { weights, level } = planFits((quota) => intervals(rows.get(key) ?? [], spend, { quota, window: a.window }), a), pick = (k) => Object.fromEntries(Object.entries(weights).flatMap(([fam, w]) => w[k] === null ? [] : [[fam, w[k]]]));
    yield `== plan ${key}`;
    if (level) yield levelLine(key, level);
    yield* taskLines(taskRows(mine, sessions), pick("w5"), pick("w7"), sum(mine.map((r) => r.usd)), verbose, a);
  }
}
function* taskLines({ tasks, untagged: un }, w5, w7, total, verbose, a) {
  const weights = (w) => Object.entries(w).map(([f, v]) => `${f} ${v.toFixed(3)}`).join(", ") || "none", pct = (v) => v === null ? "n/a" : v.toFixed(2);
  const rows = tasks.map((t) => ({ ...t, est5: estimate(t.quota, w5), est7: estimate(t.quota, w7), part: Object.keys(t.quota).some((f) => w5[f] === void 0 || w7[f] === void 0) }));
  yield `weights %/$ (pooled, exclude=${a.exclude}, window ${a.window} s): 5h ${weights(w5)}; 7d ${weights(w7)}`;
  yield "est = quota $ (standard rate, no long-prompt tier) x weight, in % of the quota window; $ per model = quota $, every other $ = list price; plan = share of $ in Phase: plan sessions; kind = the brief's Kind: line (mixed = sessions disagree)";
  yield "mix summary, est per task (median / mean):";
  for (const mix of /* @__PURE__ */ new Set([...MIXES, ...rows.map((t) => t.mix).sort()])) {
    const mine = rows.filter((t) => t.mix === mix), stat = (v) => {
      const x = v.filter((e) => e !== null);
      return x.length ? `${median(x).toFixed(2)} / ${(sum(x) / x.length).toFixed(2)}` : "-";
    };
    yield `  ${mix.padEnd(24)} ${String(mine.length).padStart(3)} tasks   5h ${stat(mine.map((t) => t.est5))}   7d ${stat(mine.map((t) => t.est7))}`;
  }
  const tagged = sum(tasks.map((t) => t.total));
  if (total)
    yield `coverage: tagged $${tagged.toFixed(2)} of $${total.toFixed(2)} (${(100 * tagged / total).toFixed(0)}% of $); untagged $${un.usd.toFixed(2)} in ${un.sessions} sessions: ${un.worker} worker sessions with no task name ($${un.workerUsd.toFixed(2)}), the rest manager sessions; remote imports (no prompts) $${un.remoteUsd.toFixed(2)}`;
  yield "not counted: PM review cost (the PM session carries no task; not attributable yet, not estimated)";
  if (!rows.length) yield "no task-tagged worker sessions in this window";
  yield `${"task".padEnd(26)} ${"kind".padEnd(10)} sess    total $   est 5h   est 7d  plan  first..last  ${"mix".padEnd(22)} models [est 5h, est 7d]`;
  const span = (x) => `${stamp(x.first)}..${stamp(x.last).slice(6)}`;
  for (const t of rows) {
    const models = Object.entries(t.quota).sort(([x], [y]) => byText(x, y)).map(([f, u]) => `${f} $${u.toFixed(2)} [5h ${pct(w5[f] === void 0 ? null : pctOf(u, w5[f]))} 7d ${pct(w7[f] === void 0 ? null : pctOf(u, w7[f]))}]`).join("; ");
    yield `${t.task.padEnd(26)} ${(t.kind ?? "-").padEnd(10)} ${String(t.sessions.length).padStart(3)} sess $${t.total.toFixed(2).padStart(8)}  est 5h ${pct(t.est5)}${t.part ? "*" : ""}  7d ${pct(t.est7)}  plan ${(t.plan === null ? "-" : `${(100 * t.plan).toFixed(0)}%`).padStart(4)}  ${span(t)}  ${t.mix.padEnd(22)} ${models}`;
    if (verbose) for (const s of t.sessions) yield `    ${s.label}  phase ${s.phase ?? "-"}  $${s.usd.toFixed(2)}  ${[...s.fams].sort().join("/")}  ${span(s)}`;
  }
  if (rows.some((t) => t.part)) yield "* a family with $ but no weight in this window: its $ is left out of that est";
}
var HELP = `usage: quota_fit [--since T] [--until T] [--window S] [--exclude none|other|both] [--platform claude|codex|antigravity] [--week] [--min-acct N]
       quota_fit --by-task [--verbose] [--since T] [--until T] [--window S] [--exclude K]
       quota_fit --write-fits [--since T] [--until T] [--window S] [--exclude K]

Quota percent per quota dollar (%/$) per model family, and its inverse. Quota dollar: the tokens at the model's standard API rate, without the long-prompt tier, which the quota does not follow.
A robust (Huber) fit over intervals of the usage log, bootstrap 10-90 % band.
A change of the limits (every %/$ of a plan moves by one factor and stays) is found in the 5 h intervals: older history is scaled to it, the weights are those of today, and a line names the factor and its start.
  plain        = each account with enough intervals, then one fit per plan (accounts.json "plan", else the tier the CLI recorded); accounts of different or unknown plans are never pooled. antigravity: each quota group, both windows
  --by-task    = per plan: cost of each task (the Task: line of worker briefs): sessions, $, est 5h / 7d by the plan's weights, plan share, kind, model mix; then per mix the median and mean. Claude only. Not counted: PM review cost
  --write-fits = <state>/routing/fits.json, one atomic write: weights of every plan and Antigravity group in both windows, the factor of a plan whose limits changed, 7d/5h ratios (k75), task costs, own / benchmark cost ratio, task size spread; every platform
Options:
  --since, --until  epoch seconds, or an ISO date or datetime in local time; readings and spend outside are ignored
  --window S        interval length in seconds (default 1800)
  --exclude K       flagged intervals dropped before the refit: other (default) = rises local spend does not explain; none; both = also residual outliers
  --week            plain, Claude and Codex: fit the 7 d window instead of the 5 h one
  --min-acct N      plain: intervals an account needs for its own fit (default: config key fit.min_intervals)
  --verbose         --by-task: each task's sessions
Reads: <state>/usage-log.jsonl, <state>/accounts.json, <config dir>/projects/**/*.jsonl, Codex rollouts, T3 turns; --write-fits also <state>/routing/{log.jsonl,benchmarks.local.json}
Writes: the parses and fits in the store <state>/cache/quota-report/v3; --write-fits: <state>/routing/fits.json
Default: mutating
`;
var OPTIONS = {
  since: { type: "string" },
  until: { type: "string" },
  window: { type: "string" },
  exclude: { type: "string" },
  platform: { type: "string" },
  week: { type: "boolean" },
  "min-acct": { type: "string" },
  "by-task": { type: "boolean" },
  verbose: { type: "boolean" },
  "write-fits": { type: "boolean" },
  help: { type: "boolean", short: "h" }
};
async function main(argv) {
  const count = (name, v, preset) => {
    const n = v === void 0 ? preset : Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`--${name} ${v}: want a whole number above 0`);
    return n;
  };
  let lines;
  try {
    const v = parseArgs({ args: [...argv], options: OPTIONS }).values, platform = v.platform ?? DEFAULT_PLATFORM;
    if (v.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const a = { since: parseSince(v.since), until: v.until ? parseSince(v.until) : Infinity, window: count("window", v.window, 1800), exclude: v.exclude ?? "other" }, min = count("min-acct", v["min-acct"], effective("delegation-orchestrator")["fit.min_intervals"]);
    if (!Object.hasOwn(DROPS, a.exclude)) throw new Error(`--exclude ${a.exclude}: want one of ${Object.keys(DROPS).join(", ")}`);
    if (!PLATFORMS.includes(platform)) throw new Error(`--platform ${platform}: want one of ${PLATFORMS.join(", ")}`);
    if (v["by-task"] && platform !== DEFAULT_PLATFORM) throw new Error("--by-task reads Claude transcripts only");
    lines = () => v["write-fits"] ? writeFits(a) : v["by-task"] ? taskReport(v.verbose ?? false, a) : platform === "antigravity" ? groupReport(a) : accountReport(platform, v.week ? "7d" : "5h", min, a);
  } catch (e) {
    process.stderr.write(`quota_fit: ${e.message}
`);
    return 2;
  }
  for await (const l of await lines()) process.stdout.write(`${l}
`);
  return 0;
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/quota_fit.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=quota_fit.mjs.map
