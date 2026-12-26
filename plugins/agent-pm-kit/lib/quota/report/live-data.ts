// SPDX-License-Identifier: MIT
// Per-minute live.js writer for the quota report page: builds Live (data-files.ts) from the last 7 d of meters, 24 h of spend, and fits.json, then writes data/live.js atomically.
// No conversation titles, prompts or e-mail addresses enter this file.
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../../lockfile.ts";
import { replyLanguage } from "../../options.ts";
import { stateRoot, usageLog } from "../../paths.ts";
import type { QuotaKey } from "../../platform/codex-usage.ts";
import { PLATFORMS, STALE_MIN, buildAccounts, readFits, weights5, type Account, type Fits, type Meters, type Spend } from "../../routing/accounts.ts";
import { QUOTAS, WINDOW_S, loadMeters, loadUsage, logRows, planOf, policies, rowPlatform, sameSpan, type LogByPlatform, type Platform, type Policies, type Sample, type UsageRecord, type WindowRow } from "../lib.ts";
import { RATE_S, byAcct, forecast, kValue, liveRows, type LiveRow } from "../meter.ts";
import { platformName, planLabel } from "./data.ts";
import type { DataFile, Live, LiveAccount, LiveQuota, ModelSpend, Rate, Reading, Run, Schema, Today } from "./data-files.ts";
import { resolveLang } from "./text.ts";

export const LIVE_SCHEMA: Schema = 1;
const LOG_ORDER_MARGIN_S = 3600;
const LOG_OLD_RUN = 400;
const GEN_HEAD_BYTES = 4096;
const GEN_RE = /"gen"\s*:\s*(\d+)/;
const CONV_MONTH_RE = /^(\d{4}-\d{2})\.js$/;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const truncOrNull = (v: number | null | undefined): number | null => (v == null ? null : Math.trunc(v));

/** Default data directory: <state>/reports/quota/data. */
export const reportDataDir = (root: string = stateRoot()): string => path.join(root, "reports", "quota", "data");

/** Classic script payload: `window.__quotaData(kind, json);` with every `</` escaped as `<\/`. */
export const formatDataScript = (payload: DataFile): string => `window.__quotaData(${JSON.stringify(payload.kind)}, ${JSON.stringify(payload).replaceAll("</", "<\\/")});\n`;

/** Reads the top-level `gen` from an existing data/*.js file without parsing the whole payload; null when absent or unreadable. */
export function readDataGen(file: string): number | null {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(GEN_HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, GEN_HEAD_BYTES, 0);
    const m = GEN_RE.exec(buf.subarray(0, n).toString("utf8"));
    if (m) return Number(m[1]);
    if (n < GEN_HEAD_BYTES) return null;
  } finally {
    fs.closeSync(fd);
  }
  try {
    const m = GEN_RE.exec(fs.readFileSync(file, "utf8"));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** Months with a data/conv/YYYY-MM.js on disk, newest first; [] when absent. */
export function readConvMonths(dataDir: string): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(path.join(dataDir, "conv"));
  } catch {
    return [];
  }
  return entries
    .flatMap((name) => {
      const m = CONV_MONTH_RE.exec(name);
      return m ? [m[1]!] : [];
    })
    .sort((a, b) => byText(b, a));
}

/** Single backward pass over usage-log.jsonl down to `since` for all platforms at once. */
function recentLog(log: string, since: number): LogByPlatform {
  const out = new Map<string, (Sample | WindowRow)[]>();
  let old = 0;
  for (const r of logRows(log)) {
    old = r.t < since - LOG_ORDER_MARGIN_S ? old + 1 : 0;
    if (old === LOG_OLD_RUN) break;
    if (r.t < since) continue;
    const p = rowPlatform(r),
      mine = out.get(p);
    if (mine) mine.push(r);
    else out.set(p, [r]);
  }
  return out;
}

/** Start of the local clock hour containing epoch second `t`. */
function localHourStart(t: number): number {
  const d = new Date(t * 1000);
  d.setMinutes(0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

/** Readings of one account -> runs per quota window, never spanning a reset or an early refill, cut to the step line. */
export function buildRuns(rows: readonly Sample[], quota: QuotaKey): Run[] {
  const { used, reset } = QUOTAS[quota],
    groups: Sample[][] = [];
  for (const r of rows) {
    if (r[used] == null) continue;
    if (r[reset] == null && r[used] === 0) continue; // window not started
    const run = groups.at(-1);
    if (run && sameSpan(r, run.at(-1)!, quota)) run.push(r);
    else groups.push([r]);
  }
  return groups.map((run) => ({
    reset: truncOrNull(run.at(-1)![reset]),
    readings: run.filter((r, i) => i === 0 || i === run.length - 1 || r[used] !== run[i - 1]![used]).map((r): Reading => [Math.trunc(r.t), r[used]!]),
  }));
}

/** Forecast rate from meter.ts forecast(); null when unstarted or too few readings. */
function rateOf(est: readonly LiveRow[], acct: string, quota: QuotaKey, reset: number | null): Rate | null {
  if (reset === null) return null;
  const f = forecast(est, acct, quota);
  if (!f || f.rate === null) return null;
  return { per_h: Math.max(0, f.rate), hours: (f.t - f.t0) / 3600 };
}

/** Display plan label: e.g. "Claude Max 5x", "Codex Plus", "Antigravity"; null = unknown plan. */
export function planDisplay(platform: Platform, pol: Policies, acct: string): string | null {
  if (platform === "antigravity") return platformName(platform);
  const p = planOf(pol, acct);
  return p ? `${platformName(platform)} ${planLabel(p)}` : null;
}

/** Neutral display name: local alias if known, else "Codex" / group name / 12-hex hash; never an e-mail. */
export const accountName = (platform: Platform, acct: string, alias: string | null): string => (alias && !alias.includes("@") ? alias : platform === "codex" ? platformName("codex") : acct);

/** Spend since dayStart for one account: per-model totals, hourly priced $, and 7 d quota share %. */
function buildToday(recs: readonly UsageRecord[], plan: string, fits: Fits): Today {
  const byModel = new Map<string, { usd: number; paid: boolean; tokens: number }>(),
    byHour = new Map<number, number>();
  for (const r of recs) {
    const tok = r.tokens.reduce((s, n) => s + n, 0),
      m = byModel.get(r.fam) ?? { usd: 0, paid: false, tokens: 0 };
    m.tokens += tok;
    if (r.usd !== null) {
      m.paid = true;
      m.usd += r.usd;
      if (r.usd > 0) {
        const h = localHourStart(r.t);
        byHour.set(h, (byHour.get(h) ?? 0) + r.usd);
      }
    }
    byModel.set(r.fam, m);
  }
  const models: ModelSpend[] = [...byModel].map(([model, m]): ModelSpend => ({ model, usd: m.paid ? m.usd : null, mtok: m.tokens / 1e6 })).sort((a, b) => Number(a.usd === null) - Number(b.usd === null) || (b.usd ?? 0) - (a.usd ?? 0) || b.mtok - a.mtok);
  const hours: [t: number, usd: number][] = [...byHour].filter(([, usd]) => usd > 0).sort((a, b) => a[0] - b[0]);
  let share: number | null = models.length ? 0 : null;
  if (share !== null) {
    const planFit = fits.plans[plan];
    for (const m of models) {
      if (m.usd === null) {
        share = null;
        break;
      }
      if (m.usd === 0) continue;
      const w7 = planFit?.[m.model]?.w7;
      if (w7 == null) {
        share = null;
        break;
      }
      share += m.usd * w7;
    }
  }
  return { share_week: share, models, hours };
}

function buildQuota(raw: readonly Sample[], est: readonly LiveRow[], actualEst: readonly LiveRow[], acct: string, quota: QuotaKey, reset: number | null, since: number, now: number): LiveQuota {
  const { used: usedKey } = QUOTAS[quota],
    r = est.findLast((x) => x[usedKey] != null),
    rActual = actualEst.findLast((x) => x[usedKey] != null),
    expired = reset !== null && reset <= now;
  const used = !r ? null : expired ? (rActual?.[usedKey] ?? r[usedKey]!) : r[usedKey]!;
  return {
    used,
    reset,
    length: WINDOW_S[quota],
    rate: rateOf(expired ? actualEst : est, acct, quota, reset),
    runs: buildRuns(
      raw.filter((x) => x.t >= since),
      quota,
    ),
  };
}

export type LiveOptions = {
  /** Usage log path; defaults to usageLog(). */
  log?: string;
  /** Directory holding live.js, history.js, conv/; defaults to <state>/reports/quota/data. */
  dataDir?: string;
  /** Language override (BCP-47); defaults to replyLanguage(). */
  lang?: string | null;
};

/** Builds the Live payload for `now` (epoch seconds). */
export async function buildLiveData(now: number = Date.now() / 1000, opts: LiveOptions = {}): Promise<Live> {
  const logFile = opts.log ?? usageLog(),
    dataDir = opts.dataDir ?? reportDataDir(),
    dayStart = Math.floor(new Date(now * 1000).setHours(0, 0, 0, 0) / 1000),
    since7d = now - WINDOW_S["7d"],
    since5h = now - WINDOW_S["5h"],
    usageSince = Math.min(dayStart, now - RATE_S["7d"]);

  const byPlatform = recentLog(logFile, since7d);
  const meters: Meters = Object.fromEntries(PLATFORMS.map((p) => [p, loadMeters(since7d, p, byPlatform).filter((r) => r.t <= now)]));
  const fits = readFits(),
    pol = policies();

  const spend: Spend = {};
  await Promise.all(
    PLATFORMS.filter((p) => meters[p]!.length > 0).map(async (p) => {
      spend[p] = (await loadUsage(usageSince, p)).recs.filter((r) => r.t <= now);
    }),
  );

  const built = buildAccounts(meters, now, fits, spend);
  const byBuilt = new Map<Platform, Account[]>();
  for (const a of built) {
    const mine = byBuilt.get(a.platform);
    if (mine) mine.push(a);
    else byBuilt.set(a.platform, [a]);
  }

  const accounts: LiveAccount[] = [];
  for (const platform of PLATFORMS) {
    const list = byBuilt.get(platform);
    if (!list?.length) continue;
    const rows = meters[platform]!.filter((r) => r.acct),
      rawBy = byAcct(rows),
      planBy = new Map(list.map((a) => [a.acct, a.plan])),
      estBy = byAcct(
        liveRows(
          rows,
          spend[platform] ?? null,
          (ac) => (ac && planBy.has(ac) ? weights5(fits, planBy.get(ac)!) : null),
          (ac) => (ac && planBy.has(ac) ? kValue(fits.k75[planBy.get(ac)!]) : null),
          platform,
          now,
          usageSince,
        ),
      ),
      spendBy = byAcct((spend[platform] ?? []).filter((r) => r.t >= dayStart));

    for (const a of list) {
      const raw = rawBy.get(a.acct)!,
        est = estBy.get(a.acct)!,
        actualEst = est.filter((r) => r.read_t === undefined),
        newest = raw.findLast((r) => r.used7 != null || r.used5 != null),
        r5 = est.findLast((r) => r.used5 != null);
      accounts.push({
        id: a.acct,
        name: accountName(platform, a.acct, a.name),
        plan: planDisplay(platform, pol, a.acct),
        platform,
        stopped: a.policy === "stop",
        read: newest ? Math.trunc(newest.t) : null,
        stale_after: STALE_MIN[platform] * 60,
        five: buildQuota(raw, est, actualEst, a.acct, "5h", truncOrNull(r5?.reset5), since5h, now),
        week: buildQuota(raw, est, actualEst, a.acct, "7d", truncOrNull(a.week.reset), since7d, now),
        today: buildToday(spendBy.get(a.acct) ?? [], a.plan, fits),
      });
    }
  }

  accounts.sort((a, b) => Number(a.stopped) - Number(b.stopped) || PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform) || byText(a.name, b.name) || byText(a.id, b.id));

  const prevGen = readDataGen(path.join(dataDir, "live.js")),
    baseGen = Math.floor(now),
    gen = prevGen !== null && baseGen <= prevGen ? prevGen + 1 : baseGen;

  return {
    schema: LIVE_SCHEMA,
    kind: "live",
    gen,
    lang: resolveLang(opts.lang ?? replyLanguage()),
    history_gen: readDataGen(path.join(dataDir, "history.js")),
    conv_months: readConvMonths(dataDir),
    day_start: dayStart,
    accounts,
  };
}

/** Builds and atomically writes `<dataDir>/live.js` (`<state>/reports/quota/data/live.js`). */
export async function writeLiveData(now: number = Date.now() / 1000, opts: LiveOptions = {}): Promise<{ file: string; data: Live }> {
  const dataDir = opts.dataDir ?? reportDataDir(),
    data = await buildLiveData(now, { ...opts, dataDir }),
    file = path.join(dataDir, "live.js");
  fs.mkdirSync(dataDir, { recursive: true });
  writeFileAtomic(file, formatDataScript(data));
  return { file, data };
}
