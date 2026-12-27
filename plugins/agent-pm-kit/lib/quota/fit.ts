// SPDX-License-Identifier: MIT
// quota_fit: %/$ per model family of each account and plan, cost per task, and fits.json, the weights every reader of a quota % uses.
// Reads: as lib.ts, + <state>/routing/{log.jsonl,benchmarks.local.json}. Writes: the store; --write-fits: <state>/routing/fits.json.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { effective } from "../config.ts";
import { writeFileAtomic } from "../lockfile.ts";
import { stateRoot } from "../paths.ts";
import { QUOTA_GROUPS } from "../platform/antigravity.ts";
import type { QuotaKey } from "../platform/codex-usage.ts";
import { doneTasks, levelLine, type LevelNow } from "../routing/accounts.ts";
import { cellKey, taskCosts } from "../routing/bench.ts";
import { readRows } from "../routing/log.ts";
import { OWN_MIN_N } from "../routing/pick.ts";
import { DEFAULT_PLATFORM, LOCAL, WINDOW_QUOTAS, byPlan, codexUsage, fit, intervals, intervalsByAcct, isWorkerSession, latestWindowRows, loadMeters, loadUsage, parseSince, planOf, policies, spendBuckets, stamp, type Buckets, type Platform, type Sample, type Session, type Usage, type UsageRecord } from "./lib.ts";
import { LEVEL_BOOTS, atNow, levelsOf, type Level } from "./level.ts";
import { windowRatios, type Ratio } from "./meter.ts";
import { FLAG_REASON, type Fit, type FlagKind, type Interval, type Weight } from "./numeric.ts";
import { addQuota, pctOf, type QuotaUsd } from "./parse.ts";
import { fitRatio, refModel } from "./pool.ts";
import { PARSER_VERSION } from "./store.ts";

const PLATFORMS: readonly Platform[] = ["claude", "codex", "antigravity"];
const WINDOWS: readonly QuotaKey[] = ["5h", "7d"];
const DROPS: Readonly<Record<string, readonly FlagKind[]>> = { none: [], other: ["other"], both: ["other", "outlier"] }; // --exclude -> flag kinds dropped before the refit
const MIXES = ["opus-only", "haiku-only", "plan+haiku", "haiku->opus escalation", "mixed"]; // summary rows; other <family>-only rows follow when present
const BORROW: Readonly<Record<string, string>> = { "gemini-4-hydrogen": "gemini-4-neon" }; // model without a fit of its own -> whose weight it takes, marked "borrowed"

const sum = (v: Iterable<number>): number => {
  let s = 0;
  for (const x of v) s += x;
  return s;
};
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function median(v: readonly number[]): number {
  const s = [...v].sort((a, b) => a - b),
    h = s.length >> 1;
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
}

export type FitArgs = { since: number; until: number; window: number; exclude: string };
type Priced = UsageRecord & { usd: number; quotaUsd: QuotaUsd };

/** Priced responses up to the minute of `until`: the ones every weight and every task cost counts. */
const pricedOf = (recs: readonly UsageRecord[], a: FitArgs): Priced[] => recs.filter((r): r is Priced => r.usd !== null && Math.floor(r.t / 60) * 60 < a.until);
/** This machine's transcripts only: another machine's rise is what the "other" flag finds. */
const localOf = <T extends UsageRecord>(recs: readonly T[], sessions: Map<string, Session>): T[] => recs.filter((r) => sessions.get(r.path)!.machine === LOCAL);
const rowsOf = (platform: Platform, a: FitArgs): Sample[] => loadMeters(a.since, platform).filter((r) => r.t <= a.until);
const plainFit = (ivs: readonly Interval[], a: FitArgs, boots?: number): Fit => fit(ivs, { exclude: DROPS[a.exclude]!, ...(boots && { boots }) });
/** Levels of one pool, from its 5 h intervals. */
const levelsIn = (five: readonly Interval[], a: FitArgs): Level[] => levelsOf(five, (ivs) => plainFit(ivs, a, LEVEL_BOOTS));
/** Fit of one pool in either window, over its whole history: weights as of now. */
const fitOf = (ivs: readonly Interval[], levels: readonly Level[], a: FitArgs): Fit => plainFit(atNow(ivs, levels), a);
/** The level in force when it is not the usual one. */
function levelNow(levels: readonly Level[]): LevelNow | null {
  const { factor, from, n } = levels.at(-1)!;
  return factor === 1 ? null : { factor, since: Number.isFinite(from) ? from : null, n };
}

// ---- tasks

export type TaskSession = { label: string; phase: string | null; usd: number; fams: Set<string>; first: number; last: number };
/** One task name. total and the sessions' usd = money; quota = quota $ per family in order of first use; plan = share of $ in Phase: plan sessions; kind: "mixed" when its sessions disagree. */
export type TaskCost = { task: string; kind: string | null; total: number; quota: Record<string, QuotaUsd>; plan: number | null; first: number; last: number; mix: string; sessions: TaskSession[] };
/** $ of sessions without a task: manager sessions, worker sessions whose brief has no Task: line, remote imports (usage only, no prompts). */
export type Untagged = { sessions: number; usd: number; worker: number; workerUsd: number; remoteUsd: number };

/** The model mix of one task's responses. */
function mixOf(recs: readonly { t: number; fam: string; plan: boolean }[]): string {
  const fams = [...new Set(recs.map((r) => r.fam))],
    plan = new Set(recs.filter((r) => r.plan).map((r) => r.fam)),
    rest = new Set(recs.filter((r) => !r.plan).map((r) => r.fam));
  if (fams.length === 1) return `${fams[0]}-only`;
  if (plan.size && !(plan.size === 1 && plan.has("haiku")) && rest.size === 1 && rest.has("haiku")) return "plan+haiku";
  const first = recs.reduce((x, r) => (r.t < x.t || (r.t === x.t && r.fam < x.fam) ? r : x));
  return fams.length === 2 && fams.includes("haiku") && fams.includes("opus") && first.fam === "haiku" ? "haiku->opus escalation" : "mixed";
}

/** Priced responses -> cost per task, largest first, and what carries no task. */
export function taskRows(recs: readonly Priced[], sessions: Map<string, Session>): { tasks: TaskCost[]; untagged: Untagged } {
  const by = new Map<string, Priced[]>(),
    loose = new Set<string>(),
    nameless = new Set<string>(),
    un: Untagged = { sessions: 0, usd: 0, worker: 0, workerUsd: 0, remoteUsd: 0 };
  for (const r of recs) {
    const s = sessions.get(r.path)!;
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
  const tasks = [...by].map(([task, rs]): TaskCost => {
    const quota: Record<string, QuotaUsd> = {},
      own = new Map<string, TaskSession>(),
      kinds = new Set<string>();
    for (const r of rs) {
      const m = sessions.get(r.path)!,
        s = own.get(r.path) ?? { label: m.parent ? `${m.parent}/${m.id}` : m.id, phase: m.phase, usd: 0, fams: new Set<string>(), first: r.t, last: r.t };
      if (m.task_kind) kinds.add(m.task_kind);
      quota[r.fam] = addQuota(quota[r.fam], r.quotaUsd);
      s.usd += r.usd;
      s.fams.add(r.fam);
      s.first = Math.min(s.first, r.t);
      s.last = Math.max(s.last, r.t);
      own.set(r.path, s);
    }
    const total = sum(rs.map((r) => r.usd)),
      list = [...own.values()].sort((a, b) => a.first - b.first),
      planned = (r: Priced): boolean => sessions.get(r.path)!.phase === "plan";
    return {
      task,
      kind: kinds.size > 1 ? "mixed" : ([...kinds][0] ?? null),
      total,
      quota,
      plan: total ? sum(rs.filter(planned).map((r) => r.usd)) / total : null,
      first: Math.min(...list.map((s) => s.first)),
      last: Math.max(...list.map((s) => s.last)),
      mix: mixOf(rs.map((r) => ({ t: r.t, fam: r.fam, plan: planned(r) }))),
      sessions: list,
    };
  });
  tasks.sort((a, b) => b.total - a.total || byText(a.task, b.task));
  return { tasks, untagged: { ...un, sessions: loose.size, worker: nameless.size } };
}

/** % of a window the quota $ cost, over the families that have a weight; null when none has. */
function estimate(quota: Record<string, QuotaUsd>, w: Record<string, number>): number | null {
  const parts = Object.entries(quota)
    .filter(([fam]) => w[fam] !== undefined)
    .map(([fam, v]) => pctOf(v, w[fam]!));
  return parts.length ? sum(parts) : null;
}

// ---- fits.json

/** Weights of one family, %/$ with their 10-90 % bands; null = no fit in that window; n = intervals of the 5 h fit. */
export type FamilyFit = { n: number; w5: number | null; lo5: number | null; hi5: number | null; w7: number | null; lo7: number | null; hi7: number | null; borrowed?: string };
export type PlanFits = Record<string, FamilyFit>;
type Stat = { value: number | null; n: number };
/** parser = the PARSER_VERSION of the $ behind the weights: under another one the sample job fits again at once; level = plans whose limits are not at their usual level now (weights include the factor; absent = 1); est5 = the task at today's weights, whenever it ran, its usd = quota $ per family, for the routing cost; k75 = the 7d/5h ratio; ratio = own median cost / listed benchmark cost; spread = p80 / median task size. */
export type FitsDoc = { written: number; parser: number; window: number; plans: Record<string, PlanFits>; level: Record<string, LevelNow>; k75: Record<string, Ratio>; tasks: { task: string; kind: string | null; plan: string; usd: Record<string, QuotaUsd>; est5: number | null }[]; ratio: Stat; spread: Stat };

export const fitsFile = (): string => path.join(stateRoot(), "routing", "fits.json");

/** Both windows of one pool: its intervals per window -> weights per family. */
function planFits(ivsOf: (quota: QuotaKey) => readonly Interval[], a: FitArgs): { weights: PlanFits; level: LevelNow | null } {
  const ivs5 = ivsOf("5h"),
    levels = levelsIn(ivs5, a),
    five = fitOf(ivs5, levels, a),
    week = fitOf(ivsOf("7d"), levels, a),
    none = [null, null, null] as const;
  const weights = Object.fromEntries(
    [...new Set([...Object.keys(five.res), ...Object.keys(week.res)])].sort().map((fam): [string, FamilyFit] => {
      const [w5, lo5, hi5] = five.res[fam] ?? none,
        [w7, lo7, hi7] = week.res[fam] ?? none;
      return [fam, { n: five.n, w5, lo5, hi5, w7, lo7, hi7 }];
    }),
  );
  return { weights, level: levelNow(levels) };
}

/** Own done tasks against the benchmark's cost per task. A cell = (model, effort, kind) with at least OWN_MIN_N of them. */
function costStats(tasks: FitsDoc["tasks"]): Pick<FitsDoc, "ratio" | "spread"> {
  const listed = taskCosts(),
    cells = new Map<string, { bench: number; names: Set<string>; usd: number[] }>(),
    ratios: number[] = [],
    spreads: number[] = [];
  for (const d of doneTasks(readRows())) {
    const key = JSON.stringify([d.model, d.effort, d.kind]),
      cell = cells.get(key) ?? { bench: listed.get(cellKey(d.model, d.effort))?.usd ?? 0, names: new Set<string>(), usd: [] };
    cells.set(key, cell);
    if (cell.names.has(d.task)) continue;
    cell.names.add(d.task);
    const usd = tasks.find((t) => t.task === d.task && t.kind === d.kind && t.usd[d.model])?.usd[d.model];
    if (usd) cell.usd.push(usd);
  }
  for (const { bench, usd } of cells.values()) {
    if (usd.length < OWN_MIN_N) continue;
    const mid = median(usd),
      p80 = usd.sort((x, y) => x - y)[Math.min(usd.length - 1, Math.floor(0.8 * usd.length))]!;
    spreads.push(p80 / mid);
    if (bench > 0) ratios.push(mid / bench);
  }
  const stat = (v: readonly number[]): Stat => ({ value: v.length ? median(v) : null, n: v.length });
  return { ratio: stat(ratios), spread: stat(spreads) };
}

/** Every platform's weights, ratios and task costs. used: {plan: the priced responses behind it}. */
export async function fitAll(a: FitArgs): Promise<{ doc: FitsDoc; used: Map<string, Priced[]> }> {
  const pol = policies(),
    plans: Record<string, PlanFits> = {},
    level: FitsDoc["level"] = {},
    k75: Record<string, Ratio> = {},
    tasks: FitsDoc["tasks"] = [],
    used = new Map<string, Priced[]>();
  const addTasks = (key: string, recs: Priced[], sessions: Map<string, Session>): void => {
    const w5 = Object.fromEntries(Object.entries(plans[key] ?? {}).flatMap(([fam, w]) => (w.w5 === null ? [] : [[fam, w.w5]])));
    for (const t of taskRows(recs, sessions).tasks) tasks.push({ task: t.task, kind: t.kind, plan: key, usd: t.quota, est5: estimate(t.quota, w5) });
  };
  for (const platform of ["claude", "codex"] as const) {
    const { recs, sessions } = await (platform === "codex" ? codexUsage(a.since, { auth: null }) : loadUsage(a.since)); // auth null: whether a model is free depends on the sign-in, so stored costs leave such models out
    const paid = pricedOf(recs, a),
      spend = spendBuckets(localOf(paid, sessions));
    for (const [key, rawRows] of byPlan(rowsOf(platform, a), pol)) {
      const rows = latestWindowRows(rawRows),
        got = planFits((quota) => intervals(rows, spend, { quota, window: a.window }), a);
      plans[key] = { ...plans[key], ...got.weights };
      if (got.level) level[key] = got.level;
      const { pooled } = windowRatios(rows);
      if (pooled) k75[key] = pooled;
    }
    for (const [key, mine] of byPlan(paid, pol)) {
      used.set(key, [...(used.get(key) ?? []), ...mine]);
      addTasks(key, mine, sessions);
    }
  }
  const { rows, groups, paid, spend } = await groupInput(a);
  const cut = Object.fromEntries(WINDOWS.map((quota) => [quota, intervalsByAcct(rows, spend, { quota, window: a.window }).by])) as Record<QuotaKey, Map<string | null, Interval[]>>;
  for (const g of groups) {
    const { weights: got, level: now } = planFits((quota) => cut[quota].get(g) ?? [], a);
    for (const [fam, from] of Object.entries(BORROW)) if (got[from] && !got[fam]) got[fam] = { ...got[from], borrowed: from };
    if (Object.keys(got).length) plans[g] = got;
    if (now) level[g] = now;
    used.set(
      g,
      paid.filter((r) => r.acct === g),
    );
  }
  for (const [g, k] of windowRatios(rows).by) k75[g!] = k;
  return { doc: { written: Math.floor(Date.now() / 1000), parser: PARSER_VERSION, window: a.window, plans, level, k75, tasks, ...costStats(tasks) }, used };
}

type GroupInput = { rows: Sample[]; groups: string[]; paid: Priced[]; spend: Buckets; usage: Usage };
async function groupInput(a: FitArgs): Promise<GroupInput> {
  const rows = rowsOf("antigravity", a),
    usage = await loadUsage(a.since, "antigravity"),
    paid = pricedOf(usage.recs, a);
  return { rows, usage, paid, groups: [...new Set([...QUOTA_GROUPS.map(([g]) => g), ...rows.map((r) => r.acct!)])], spend: spendBuckets(paid) };
}

/** The measured 7d/5h ratio beside the one the two fits of the plan's reference model give. */
function* ratioLines({ plans, k75 }: FitsDoc, used: Map<string, Priced[]>): Generator<string, void> {
  for (const [key, k] of Object.entries(k75).sort(([x], [y]) => byText(x, y))) {
    const w = plans[key]?.[refModel(used.get(key) ?? []) ?? ""],
      got = w && w.w5 !== null && w.w7 !== null ? fitRatio([w.w5, w.lo5!, w.hi5!], [w.w7, w.lo7!, w.hi7!]) : null,
      inv = 1 / k.value;
    yield got && k.value > 0 ? `${key}: k75 ${k.value.toFixed(3)} ratio_of 1/R ${got[0].toFixed(2)} [${got[1].toFixed(2)}..${got[2].toFixed(2)}]${inv < got[1] || inv > got[2] ? ` OUTSIDE (1/k=${inv.toFixed(2)})` : ""}` : `${key}: k75 ${k.value.toFixed(3)} ratio_of 1/R – [–..–]`;
  }
}

async function writeFits(a: FitArgs): Promise<string[]> {
  const { doc, used } = await fitAll(a),
    file = fitsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(doc, null, 1)}\n`);
  return [...ratioLines(doc, used), ...Object.entries(doc.level).map(([key, l]) => levelLine(key, l)), file];
}

// ---- reports

/** %/$ -> its inverse and the $ of a whole window; a bound <= 0 inverts to unbounded. */
function perPercent([w, lo, hi]: Weight): string {
  const f = (v: number): string => (v > 0 ? (1 / v).toFixed(2) : "inf");
  return w > 0 ? `${f(w)} $/% (${f(hi)}..${f(lo)}), 100 % = $${(100 / w).toFixed(0)}` : "n/a $/%";
}

function* fitLines(label: string, ivs: readonly Interval[], five: readonly Interval[], a: FitArgs): Generator<string, void> {
  const levels = levelsIn(five, a),
    now = levelNow(levels),
    { res, rms, n, flags, sigma } = fitOf(ivs, levels, a),
    found = Object.entries(res);
  yield `== ${label}: ${ivs.length} intervals`;
  if (now) yield levelLine(label, now);
  yield found.length ? `robust, exclude=${a.exclude}: ${n} intervals used, rms ${rms!.toFixed(2)}%, sigma ${sigma!.toFixed(2)}%` : `no fit: ${n} usable intervals`;
  for (const [i, f] of Object.entries(flags)) {
    const [t0, t1, x, du] = ivs[Number(i)]!;
    yield `  ${DROPS[a.exclude]!.includes(f.kind) ? "excluded" : "kept"} ${stamp(t0)}-${stamp(t1).slice(6)} $${sum(Object.values(x)).toFixed(2)} +${du}%: ${FLAG_REASON[f.kind]}: ${f.detail}`;
  }
  for (const [fam, w] of found) yield `  ${fam}: ${w[0].toFixed(3)} %/$  (10-90 %: ${w[1].toFixed(3)}..${w[2].toFixed(3)})  = ${perPercent(w)}`;
}

const familiesOf = (spend: Buckets): string[] => [...new Set([...spend.values()].flatMap((m) => [...m.values()].flatMap((x) => Object.keys(x))))].sort();
const spentLine = (minutes: Map<number, Record<string, number>> | undefined): string => {
  const mine = new Map([[null, minutes ?? new Map<number, Record<string, number>>()]]);
  return (
    familiesOf(mine)
      .map((f) => `${f} $${sum([...mine.get(null)!.values()].map((x) => x[f] ?? 0)).toFixed(2)}`)
      .join(", ") || "none"
  );
};
function* unpricedLine(recs: readonly UsageRecord[]): Generator<string, void> {
  const n = new Map<string, number>();
  for (const r of recs) if (r.usd === null) n.set(r.fam, (n.get(r.fam) ?? 0) + 1);
  if (n.size) yield `  unpriced, left out of $: ${[...n].map(([m, k]) => `${m} ${k} responses`).join(", ")}`;
}

/** Each account's own fit (it tests that one weight set holds for its plan), then one per plan. */
async function* accountReport(platform: Platform, quota: QuotaKey, min: number, a: FitArgs): AsyncGenerator<string, void> {
  const pol = policies(),
    rows = rowsOf(platform, a),
    { recs, sessions } = await loadUsage(a.since, platform),
    spend = spendBuckets(localOf(pricedOf(recs, a), sessions)),
    cut = (q: QuotaKey) => intervalsByAcct(rows, spend, { quota: q, window: a.window }).by,
    by = cut(quota),
    five = quota === "5h" ? by : cut("5h");
  yield `rows ${rows.length}, families ${familiesOf(spend).join(", ")}, intervals ${[...by].map(([ac, v]) => `${ac} ${v.length}`).join(", ")}`;
  for (const [ac, minutes] of spend) yield `  acct ${ac}: ${spentLine(minutes)}`;
  yield* unpricedLine(recs);
  const pools = [...by].filter(([, v]) => v.length >= min).map(([ac, ivs]) => ({ label: `acct ${ac}`, ivs, five: five.get(ac) ?? [] }));
  for (const [key, rawRs] of byPlan(rows, pol)) {
    const rs = latestWindowRows(rawRs),
      accts = [...new Set(rs.map((r) => r.acct ?? null))];
    pools.push({ label: planOf(pol, accts[0]!, rs.at(-1)?.plan) ? `pooled plan ${key} (${accts.join(", ")})` : `unknown plan, not pooled: acct ${accts[0]}`, ivs: intervals(rs, spend, { quota, window: a.window }), five: intervals(rs, spend, { quota: "5h", window: a.window }) });
  }
  for (const p of pools) yield* fitLines(p.label, p.ivs, p.five, a);
}

async function* groupReport(a: FitArgs): AsyncGenerator<string, void> {
  const { rows, groups, spend, usage } = await groupInput(a);
  yield `meter rows ${rows.length}, groups ${groups.join(", ")}, families ${familiesOf(spend).join(", ")}`;
  for (const g of groups) yield `  group ${g}: ${spentLine(spend.get(g))}`;
  yield* unpricedLine(usage.recs);
  const cut = (quota: QuotaKey) => intervalsByAcct(rows, spend, { quota, window: a.window }).by,
    five = cut("5h");
  for (const [window, quota] of Object.entries(WINDOW_QUOTAS)) {
    const by = cut(quota);
    for (const g of groups) yield* fitLines(`${g} (${window} quota)`, by.get(g) ?? [], five.get(g) ?? [], a);
  }
}

/** Per plan, over its accounts only: a % of one plan's quota is never added to another's. A plan with spend and no reading lists its $ without estimates. */
async function* taskReport(verbose: boolean, a: FitArgs): AsyncGenerator<string, void> {
  const pol = policies(),
    rows = byPlan(rowsOf(DEFAULT_PLATFORM, a), pol),
    { recs, sessions } = await loadUsage(a.since),
    paid = byPlan(pricedOf(recs, a), pol);
  for (const key of new Set([...rows.keys(), ...paid.keys()])) {
    const mine = paid.get(key) ?? [],
      spend = spendBuckets(localOf(mine, sessions));
    const { weights, level } = planFits((quota) => intervals(rows.get(key) ?? [], spend, { quota, window: a.window }), a),
      pick = (k: "w5" | "w7") => Object.fromEntries(Object.entries(weights).flatMap(([fam, w]) => (w[k] === null ? [] : [[fam, w[k]]]))) as Record<string, number>;
    yield `== plan ${key}`;
    if (level) yield levelLine(key, level);
    yield* taskLines(taskRows(mine, sessions), pick("w5"), pick("w7"), sum(mine.map((r) => r.usd)), verbose, a);
  }
}

function* taskLines({ tasks, untagged: un }: ReturnType<typeof taskRows>, w5: Record<string, number>, w7: Record<string, number>, total: number, verbose: boolean, a: FitArgs): Generator<string, void> {
  const weights = (w: Record<string, number>): string =>
      Object.entries(w)
        .map(([f, v]) => `${f} ${v.toFixed(3)}`)
        .join(", ") || "none",
    pct = (v: number | null): string => (v === null ? "n/a" : v.toFixed(2));
  const rows = tasks.map((t) => ({ ...t, est5: estimate(t.quota, w5), est7: estimate(t.quota, w7), part: Object.keys(t.quota).some((f) => w5[f] === undefined || w7[f] === undefined) }));
  yield `weights %/$ (pooled, exclude=${a.exclude}, window ${a.window} s): 5h ${weights(w5)}; 7d ${weights(w7)}`;
  yield "est = quota $ (standard rate, no long-prompt tier) x weight, in % of the quota window; $ per model = quota $, every other $ = list price; plan = share of $ in Phase: plan sessions; kind = the brief's Kind: line (mixed = sessions disagree)";
  yield "mix summary, est per task (median / mean):";
  for (const mix of new Set([...MIXES, ...rows.map((t) => t.mix).sort()])) {
    const mine = rows.filter((t) => t.mix === mix),
      stat = (v: (number | null)[]): string => {
        const x = v.filter((e) => e !== null);
        return x.length ? `${median(x).toFixed(2)} / ${(sum(x) / x.length).toFixed(2)}` : "-";
      };
    yield `  ${mix.padEnd(24)} ${String(mine.length).padStart(3)} tasks   5h ${stat(mine.map((t) => t.est5))}   7d ${stat(mine.map((t) => t.est7))}`;
  }
  const tagged = sum(tasks.map((t) => t.total));
  if (total)
    yield `coverage: tagged $${tagged.toFixed(2)} of $${total.toFixed(2)} (${((100 * tagged) / total).toFixed(0)}% of $); untagged $${un.usd.toFixed(2)} in ${un.sessions} sessions: ${un.worker} worker sessions with no task name ($${un.workerUsd.toFixed(2)}), the rest manager sessions; remote imports (no prompts) $${un.remoteUsd.toFixed(2)}`;
  yield "not counted: PM review cost (the PM session carries no task; not attributable yet, not estimated)";
  if (!rows.length) yield "no task-tagged worker sessions in this window";
  yield `${"task".padEnd(26)} ${"kind".padEnd(10)} sess    total $   est 5h   est 7d  plan  first..last  ${"mix".padEnd(22)} models [est 5h, est 7d]`;
  const span = (x: { first: number; last: number }): string => `${stamp(x.first)}..${stamp(x.last).slice(6)}`;
  for (const t of rows) {
    const models = Object.entries(t.quota)
      .sort(([x], [y]) => byText(x, y))
      .map(([f, u]) => `${f} $${u.toFixed(2)} [5h ${pct(w5[f] === undefined ? null : pctOf(u, w5[f]))} 7d ${pct(w7[f] === undefined ? null : pctOf(u, w7[f]))}]`)
      .join("; ");
    yield `${t.task.padEnd(26)} ${(t.kind ?? "-").padEnd(10)} ${String(t.sessions.length).padStart(3)} sess $${t.total.toFixed(2).padStart(8)}  est 5h ${pct(t.est5)}${t.part ? "*" : ""}  7d ${pct(t.est7)}  plan ${(t.plan === null ? "-" : `${(100 * t.plan).toFixed(0)}%`).padStart(4)}  ${span(t)}  ${t.mix.padEnd(22)} ${models}`;
    if (verbose) for (const s of t.sessions) yield `    ${s.label}  phase ${s.phase ?? "-"}  $${s.usd.toFixed(2)}  ${[...s.fams].sort().join("/")}  ${span(s)}`;
  }
  if (rows.some((t) => t.part)) yield "* a family with $ but no weight in this window: its $ is left out of that est";
}

// ---- CLI

const HELP = `usage: quota_fit [--since T] [--until T] [--window S] [--exclude none|other|both] [--platform claude|codex|antigravity] [--week] [--min-acct N]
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

const OPTIONS = {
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
  help: { type: "boolean", short: "h" },
} as const;

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const count = (name: string, v: string | undefined, preset: number): number => {
    const n = v === undefined ? preset : Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`--${name} ${v}: want a whole number above 0`);
    return n;
  };
  let lines: () => AsyncIterable<string> | Promise<Iterable<string>>;
  try {
    const v = parseArgs({ args: [...argv], options: OPTIONS }).values,
      platform = (v.platform ?? DEFAULT_PLATFORM) as Platform;
    if (v.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const a: FitArgs = { since: parseSince(v.since), until: v.until ? parseSince(v.until) : Infinity, window: count("window", v.window, 1800), exclude: v.exclude ?? "other" },
      min = count("min-acct", v["min-acct"], effective("delegation-orchestrator")["fit.min_intervals"]);
    if (!Object.hasOwn(DROPS, a.exclude)) throw new Error(`--exclude ${a.exclude}: want one of ${Object.keys(DROPS).join(", ")}`);
    if (!PLATFORMS.includes(platform)) throw new Error(`--platform ${platform}: want one of ${PLATFORMS.join(", ")}`);
    if (v["by-task"] && platform !== DEFAULT_PLATFORM) throw new Error("--by-task reads Claude transcripts only");
    lines = () => (v["write-fits"] ? writeFits(a) : v["by-task"] ? taskReport(v.verbose ?? false, a) : platform === "antigravity" ? groupReport(a) : accountReport(platform, v.week ? "7d" : "5h", min, a));
  } catch (e) {
    process.stderr.write(`quota_fit: ${(e as Error).message}\n`);
    return 2;
  }
  for await (const l of await lines()) process.stdout.write(`${l}\n`);
  return 0;
}
