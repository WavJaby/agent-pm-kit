// SPDX-License-Identifier: MIT
// Data model of the quota tools: usage-log samples, per-request usage records with their two $ (money, quota $), account and policy facts, usage-log intervals, memoised fits.
// Reads: <state>/usage-log.jsonl (one series per account, interleaved; no platform field = claude), <state>/session-acct.jsonl, <state>/accounts.json, <config dir>/{projects/**/*.jsonl,history.jsonl} of every account, <state>/quota-remote/<host>/ (export_usage output: transcripts with usage only),
//   $CODEX_HOME rollouts and auth_mode, Antigravity conversations/*.db and conversation_summaries.db. Writes: the store (store.ts); appendRows its file.
// Accounts: every record carries the acct of its session; samples, intervals and fits are per account; a pooled fit joins accounts of one plan (byPlan), never across plans.
import fs from "node:fs";
import path from "node:path";
import { candidates } from "../account-core.ts";
import { KIND_LINE, TASK_LINE } from "../brief.ts";
import { live } from "../config.ts";
import { filesUnder } from "../files-under.ts";
import { linesBackward } from "../lines-backward.ts";
import { LOCK_WAIT_MS, locked } from "../lockfile.ts";
import { accountsFile, stateRoot, usageLog } from "../paths.ts";
import { QUOTA_GROUPS, quotaGroup } from "../platform/antigravity.ts";
import { antigravityCost, antigravityDbs, antigravityUsageRoots, readAntigravityConv, readAntigravitySummaries, unreadReason, type AntigravityConv, type AntigravitySummary } from "../platform/antigravity-usage.ts";
import { transcriptParser, type Transcript } from "../platform/claude-usage.ts";
import { CODEX_ACCT, configDir as codexHome } from "../platform/codex.ts";
import { CODEX_FREE, GUARDIAN, isFree, rolloutParser, rolloutSpend, rollouts, type QuotaKey, type Rollout } from "../platform/codex-usage.ts";
import { T3_DELEGATED_PREFIX, isBrief, stripSenderHeader } from "../sticky.ts";
import * as numeric from "./numeric.ts";
import type { Interval } from "./numeric.ts";
import { TOKEN_TYPES, cost, dollars, family, isObj, parseJson, type QuotaUsd, type Tokens } from "./parse.ts";
import { NUMERIC_VERSION, keptParses, memo, parses } from "./store.ts";

export type Platform = "claude" | "codex" | "antigravity" | "grok";
export const GROK_ACCT = "grok"; // budget key: one account, one weekly pool, whichever route spends it
export const DEFAULT_PLATFORM: Platform = "claude"; // usage-log rows without a platform field are Claude's (every row written before 2026-11-24)
/** Usage-log fields per quota; codex rows use the same fields, filled by window length. */
export const QUOTAS = { "5h": { used: "used5", reset: "reset5", meter: "meter5" }, "7d": { used: "used7", reset: "reset", meter: "meter7" } } as const;
export const WINDOW_S: Readonly<Record<QuotaKey, number>> = { "5h": 5 * 3600, "7d": 168 * 3600 }; // weekly and scoped weekly = 168 h
export const WINDOW_QUOTAS: Readonly<Record<string, QuotaKey>> = { "5h": "5h", weekly: "7d" }; // antigravity window name -> quota key
/** Fable's own weekly cap as % of seven_day: get_usage weekly_scoped_shares[].allowance_percent_of_weekly = 50 (read 2026-11-17). The sampler does not log the allowance: a constant here. */
export const FABLE_ALLOWANCE_PCT = 50;
export const SCOPED_FABLE = "Fable"; // display_name key of model_scoped; row.scoped is {Fable: % of its own cap}
export const RESET_JITTER_S = 120; // the usage endpoint's reset timestamp flips by +-60 s between samples; a real reset moves it by >= 1 h
export const LOCAL = "local"; // machine of this host's transcripts; an import carries its <host> directory name

const nowS = (): number => Date.now() / 1000;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number): number => Math.max(0, Math.min(100, v));
/** First index of ascending v whose value is >= x. */
export function lowerBound(v: readonly number[], x: number): number {
  let lo = 0,
    hi = v.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (v[m]! < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

// ---- usage log

/** One token/$ sample (claude, codex), or the windows of one antigravity group at one time (loadMeters). meter5/meter7: live estimates a caller adds. */
export type Sample = {
  t: number;
  platform?: string;
  acct?: string | null;
  used5?: number | null;
  reset5?: number | null;
  no5h?: boolean;
  used7: number | null;
  reset?: number | null;
  win7?: number | null;
  plan?: string | null;
  scoped?: Record<string, number | null> | null;
  fable7?: number | null;
  meter5?: number | null;
  meter7?: number | null;
  banked?: number[];
  banked_at?: number;
  [field: string]: unknown;
};
/** One antigravity (group, window) reading. */
export type WindowRow = { t: number; platform: string; group: string; window: string; used_pct: number | null; reset_t: number | null };

const numOrNone = (v: unknown): boolean => v == null || isNum(v);
/** A row valid for its kind: what every consumer relies on. */
function rowOk(r: any): r is Sample | WindowRow {
  if (!isObj(r) || !isNum(r.t)) return false;
  if (r.platform === "antigravity") return typeof r.group === "string" && typeof r.window === "string" && numOrNone(r.used_pct) && numOrNone(r.reset_t);
  return "used7" in r && numOrNone(r.used7) && numOrNone(r.used5) && (r.scoped == null || isObj(r.scoped)) && (r.win7 == null || (isNum(r.win7) && r.win7 > 0)) && (r.no5h == null || typeof r.no5h === "boolean");
}

const isWindow = (r: Sample | WindowRow): r is WindowRow => r.platform === "antigravity";
export const rowPlatform = (r: { platform?: string }): string => r.platform ?? DEFAULT_PLATFORM;

const LOG_ORDER_MARGIN_S = 3600; // a since-bounded read goes on this far below since: absorbs concurrent sampler fetch delays (measured host max recent inversion: 0 s)
const LOG_OLD_RUN = 400; // and ends only after this many rows in a row below that: a few old rows appended late (a backfill) do not hide the newer ones before them
const damaged = new Set<string>();

/** The one reader of the usage log: valid rows, newest first, no further back than the caller iterates; none without a log. Skipped rows are counted and named once per log and process; an unterminated last line is a write in progress, not damage. */
export function* logRows(log: string = usageLog()): Generator<Sample | WindowRow, void> {
  let bad = 0;
  try {
    for (const { line, ended } of linesBackward(log)) {
      const r = parseJson(line);
      if (rowOk(r)) yield r;
      else if ((ended || r !== undefined) && line.trim()) bad++;
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  } finally {
    if (bad && !damaged.has(log)) {
      damaged.add(log);
      process.stderr.write(`quota: ${log}: skipped ${bad} malformed row(s) (not JSON, or fields invalid for the row's kind)\n`);
    }
  }
}

/** The whole log in one read, newest first per platform: for a caller that wants every platform. The rows are shared: loadSamples completes them in place. */
export type LogByPlatform = ReadonlyMap<string, (Sample | WindowRow)[]>;
export function logByPlatform(log: string = usageLog()): LogByPlatform {
  const out = new Map<string, (Sample | WindowRow)[]>();
  for (const r of logRows(log)) {
    const p = rowPlatform(r),
      mine = out.get(p);
    if (mine) mine.push(r);
    else out.set(p, [r]);
  }
  return out;
}

/** Rows of one platform with t >= since, sorted by t (rows of one time in file order). */
function rowsSince(platform: Platform, since: number, log: string | LogByPlatform): (Sample | WindowRow)[] {
  if (typeof log !== "string")
    return (log.get(platform) ?? [])
      .filter((r) => r.t >= since)
      .reverse()
      .sort((a, b) => a.t - b.t);
  const out: (Sample | WindowRow)[] = [];
  let old = 0;
  for (const r of logRows(log)) {
    old = r.t < since - LOG_ORDER_MARGIN_S ? old + 1 : 0;
    if (old === LOG_OLD_RUN) break;
    if (r.t >= since && rowPlatform(r) === platform) out.push(r);
  }
  return out.reverse().sort((a, b) => a.t - b.t);
}

/** Fable's used % of seven_day = scoped.Fable x FABLE_ALLOWANCE_PCT / 100 (1 step = 0.5 %); null when the row lacks the field. */
const fable7 = (r: Sample): number | null => {
  const u = r.scoped?.[SCOPED_FABLE];
  return u == null ? null : (u * FABLE_ALLOWANCE_PCT) / 100;
};

/** Samples of claude or codex; every row gets acct (rows logged before the sampler recorded it take the first logged one: they belong to the original account) and fable7. */
export function loadSamples(since = 0, platform: Platform = DEFAULT_PLATFORM, log: string | LogByPlatform = usageLog()): Sample[] {
  const rows = rowsSince(platform, since, log) as Sample[],
    first = rows.find((r) => r.acct)?.acct ?? null;
  for (const r of rows) {
    r.acct = r.acct || first;
    r.fable7 = fable7(r);
  }
  return rows;
}

export const loadWindows = (since = 0, log: string | LogByPlatform = usageLog()): WindowRow[] => rowsSince("antigravity", since, log) as WindowRow[];

/** Rows of any platform in loadSamples' shape, so intervals, forecast and charts have one input. Antigravity: acct = the group; the windows of one (t, group) merge into one row, a window without a reading is null. An unknown window name throws: it would otherwise vanish.
 *  Antigravity used % = the highest reading of its (group, window) since the window's last reset or refill: the readings step back inside a window while usage cannot fall, so the highest is the closest. A null reading keeps the run. */
export function loadMeters(since = 0, platform: Platform = DEFAULT_PLATFORM, log: string | LogByPlatform = usageLog()): Sample[] {
  if (platform !== "antigravity") return loadSamples(since, platform, log);
  const out = new Map<string, Sample>(),
    runs = new Map<string, { high: number; reset: number | null }>();
  for (const r of [...loadWindows(since, log)].sort((a, b) => a.t - b.t)) {
    const quota = Object.hasOwn(WINDOW_QUOTAS, r.window) ? WINDOW_QUOTAS[r.window] : undefined;
    if (!quota) throw new Error(`antigravity: window ${JSON.stringify(r.window)} has no quota key`);
    const key = `${r.t} ${r.group}`,
      row: Sample = out.get(key) ?? { t: r.t, platform, acct: r.group, used5: null, reset5: null, used7: null, reset: null },
      runKey = `${r.group} ${quota}`,
      run = runs.get(runKey),
      reset = r.reset_t ?? null;
    let used: number | null = null;
    if (r.used_pct != null) {
      const same = run !== undefined && sameWindow(run.reset, reset) && r.used_pct >= run.high - REFILL_NOISE_PCT;
      const next = same ? { high: Math.max(run.high, r.used_pct), reset } : { high: r.used_pct, reset };
      runs.set(runKey, next);
      used = next.high;
    }
    row[QUOTAS[quota].used] = used;
    row[QUOTAS[quota].reset] = reset;
    out.set(key, row);
  }
  return [...out.values()];
}

/** Newest 7 d reading of one account. */
export type Latest = { used: number | null; reset: number; row: Sample | WindowRow };
/** Newest 7 d reading with a reset per budget key; platform null = any. Stops at the last key found: the whole log is read only for a key it does not hold. */
export function latest7d(accts: Iterable<string>, platform: Platform | null = DEFAULT_PLATFORM, log: string = usageLog()): Record<string, Latest> {
  const want = new Set(accts),
    out: Record<string, Latest> = {};
  if (!want.size) return out;
  for (const r of logRows(log)) {
    if (platform !== null && rowPlatform(r) !== platform) continue;
    const [acct, used, reset] = isWindow(r) ? [WINDOW_QUOTAS[r.window] === "7d" ? r.group : null, r.used_pct, r.reset_t] : [r.acct, r.used7, r.reset];
    if (typeof acct !== "string" || !want.has(acct) || !isNum(reset)) continue;
    out[acct] = { used: isNum(used) ? used : null, reset, row: r };
    want.delete(acct);
    if (!want.size) break;
  }
  return out;
}

/** Rows -> one JSON line each in one write. Node opens for append with FILE_APPEND_DATA (Windows) / O_APPEND: each write lands whole at the end, so concurrent writers need no lock.
 *  Beside a writer that rewrites the whole file, use appendLocked.
 *  A log whose last byte is not a newline (a writer died) gets one first, so no row joins another line. */
export function appendRows(file: string, rows: readonly object[]): void {
  const fd = fs.openSync(file, "a+");
  try {
    const { size } = fs.fstatSync(fd),
      last = Buffer.alloc(1);
    const torn = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
    fs.writeSync(fd, Buffer.from((torn ? "\n" : "") + rows.map((r) => `${JSON.stringify(r)}\n`).join("")));
  } finally {
    fs.closeSync(fd);
  }
}

/** appendRows under the log's lock; makes the directory. waitMs: how long to wait for another writer, then throws. */
export function appendLocked(file: string, rows: readonly object[], waitMs = LOCK_WAIT_MS): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  locked(`${file}.lock`, () => appendRows(file, rows), waitMs);
}

// ---- windows and spans

/** Length (s) of a row's quota window: row.win7 when set for the long ("7d") slot, else WINDOW_S[quota]. */
export const windowS = (r: Pick<Sample, "win7"> | null | undefined, quota: QuotaKey): number => (quota === "7d" && isNum(r?.win7) && r.win7 > 0 ? r.win7 : WINDOW_S[quota]);

/** Short label of a long window from its length in seconds: "7d", "30d", ... (hours when not whole days). */
export function windowLabel(lenS: number = WINDOW_S["7d"]): string {
  const h = Math.round(lenS / 3600);
  return h % 24 === 0 ? `${h / 24}d` : `${h}h`;
}

/** Two readings belong to the same plan/window series: same long-window length, same 5 h presence, and no conflicting plan names. */
export const sameSeries = (a: Sample, b: Sample): boolean => {
  if (windowS(a, "7d") !== windowS(b, "7d") || Boolean(a.no5h) !== Boolean(b.no5h)) return false;
  const pa = canonPlan(a.plan),
    pb = canonPlan(b.plan);
  return !(pa && pb) || pa === pb;
};

/** Trailing rows of the current long-window length (stops at the last window-length change, so fits and limit-change detection never cross one). */
export function latestWindowRows(rows: readonly Sample[]): Sample[] {
  if (!rows.length) return [];
  const len = windowS(rows.at(-1), "7d");
  let i = rows.length - 1;
  while (i > 0 && windowS(rows[i - 1], "7d") === len) i--;
  return rows.slice(i);
}

/** Reset timestamps a, b name the same quota window (null = no active window). */
export const sameWindow = (a: number | null | undefined, b: number | null | undefined): boolean => (a ?? null) === (b ?? null) || (a != null && b != null && Math.abs(a - b) <= RESET_JITTER_S);

/** Even-pace share (%) of a quota window elapsed at now; null without an active reset ahead of now. */
export function linearPct(quota: QuotaKey, reset: number | null | undefined, now: number, lenS: number = WINDOW_S[quota]): number | null {
  return reset == null || reset <= now ? null : clamp((100 * (now - (reset - lenS))) / lenS);
}

/** Even-pace share (%) of the long window elapsed at now, measured to resetAt (an early reset in force) when given, else to the provider's reset. */
export function evenShare(reset: number | null | undefined, now: number, resetAt: number | null = null, lenS: number = WINDOW_S["7d"]): number | null {
  if (resetAt === null || reset == null) return linearPct("7d", reset, now, lenS);
  const start = reset - lenS;
  return clamp((100 * (now - start)) / Math.max(resetAt - start, 1));
}

/** In-window used % drop above this is a refill; at or below it, noise. One value for every platform and for the report's run split. Measured on the host log: noise drops <= 7 pts (Codex 5h 1..6, 7d 1..7; Claude 5h 1..5, 7d 1; Antigravity <= 5.4 below its running high), real mid-window refills >= 33 (33, 34.25, 97, 100). Accepted cost: a redeem at <= 7 % used is not seen. */
export const REFILL_NOISE_PCT = 7;

/** Quota refilled between consecutive readings a -> b of one account with the reset time unmoved (a redeemed Claude bank). Live rows compare meter5 / meter7: estimates step back at a crossing. */
export function refilled(a: Sample, b: Sample, quota: QuotaKey): boolean {
  const { used, reset, meter } = QUOTAS[quota],
    u0 = a[meter] ?? a[used],
    u1 = b[meter] ?? b[used];
  return u0 != null && u1 != null && sameWindow(a[reset], b[reset]) && u1 < u0 - REFILL_NOISE_PCT;
}

/** Reading r continues the span of prev, the reading just before it: one account, one series, one window, no refill between. Inside a span used % may dip by noise (<= REFILL_NOISE_PCT): intervals take the rise of the span's peak, forecast rates clamp at 0. */
export const sameSpan = (r: Sample, prev: Sample, quota: QuotaKey): boolean => (r.acct ?? null) === (prev.acct ?? null) && sameSeries(r, prev) && sameWindow(r[QUOTAS[quota].reset], prev[QUOTAS[quota].reset]) && !refilled(prev, r, quota);

/** One account's readings, oldest first -> the trailing ones in the newest reading's window, from its last refill on. */
export function lastSpan(rows: readonly Sample[], quota: QuotaKey): Sample[] {
  const { reset } = QUOTAS[quota];
  let i = Math.max(rows.length - 1, 0);
  while (i > 0 && sameWindow(rows[i - 1]![reset], rows.at(-1)![reset]) && sameSpan(rows[i]!, rows[i - 1]!, quota)) i--;
  return rows.slice(i);
}

// ---- accounts and policies

/** accounts.json "accounts" entry of one budget key, owned by the orchestrator (SKILL.md §2.1). Policy in force: config.ts policyOf. */
export type Policy = { plan?: string; policy?: string; policy_until?: number; policy_end?: string; reset_at?: number; reset_ref?: number | null; [field: string]: unknown };
export type Policies = Record<string, Policy>;
export const POLICIES = ["pace", "burn", "unlimited", "stop"] as const; // unlisted budget = pace

/** {} when missing or unreadable: every account is then of unknown plan. */
export function policies(): Policies {
  let v: any;
  try {
    v = parseJson(fs.readFileSync(accountsFile(), "utf8").replace(/^\uFEFF/, ""))?.accounts;
  } catch {}
  return isObj(v) ? v : {};
}

/** The 7 d window reset after a reference reading: the latest resets_at lies past ref's. */
export const windowResetSince = (ref: number | null | undefined, latest: number | null | undefined): boolean => ref != null && latest != null && !sameWindow(ref, latest) && latest > ref;

/** When to redeem the next banked reset. expires = the earliest expiry; now = nothing is left: redeem now; spent = redeems seen since the bank read. */
export type BankPlan = { reset_at: number; n: number; expires: number; now: boolean; spent: number };

/** Redeems seen in one account's rows, oldest first: Claude: a 7 d refill; Codex: the 7 d reset moves before the old one passed (a redeem restarts the window). */
function banksSpent(rows: readonly Sample[], platform: string): number {
  const seen = rows.filter((r) => r.used7 != null && r.reset != null);
  return seen.slice(1).filter((b, i) => {
    const a = seen[i]!;
    return sameSeries(a, b) && (platform === "codex" ? !sameWindow(a.reset, b.reset) && b.t < a.reset! - RESET_JITTER_S : refilled(a, b, "7d"));
  }).length;
}

/** From the newest reading of rows (one account's, oldest first; banked = bank expiries, banked_at = their read time). null when no bank counts.
 *  L = 100 - used7, R = the provider's 7 d reset, E_i = unexpired expiries, less one per redeem since banked_at (the earliest went; the next bank read lists the rest).
 *  Codex (a redeem restarts the window): reset_at = E_1 when E_1 < R.
 *  Claude (a redeem refills, R stays): m = 100 k / 5 (%/h: every 5 h window full; k null -> no cap). Bank i counts when E_i <= R, or with k when using it now gains more than keeping it: min(100, max(0, m (R-now) - L - 100 c)) > min(100, m (E_i - R)), c = banks counted before it.
 *    n counted; D_j = min(E_(j+1), R) for j < n, D_n = R; rate = min(m, max_j (L + 100 j) / (D_j - now)); reset_at = min(now + L / rate, D_0): the pace that uses every counted bank and ends at 0 at R. */
export function bankPlan(rows: readonly Sample[], now: number, k: number | null = null): BankPlan | null {
  const r = rows.findLast((x) => x.used7 != null);
  if (!r?.banked?.length || r.reset == null || r.reset <= now) return null;
  const R = r.reset,
    L = Math.max(0, 100 - r.used7!),
    platform = rowPlatform(r);
  const spent = banksSpent(
    rows.filter((x) => (x.acct ?? null) === (r.acct ?? null) && x.t >= (r.banked_at || r.t)),
    platform,
  );
  const E = r.banked
    .filter((e) => e > now)
    .sort((a, b) => a - b)
    .slice(spent);
  if (!E.length) return null;
  const plan = (reset_at: number, n: number): BankPlan => ({ reset_at, n, expires: E[0]!, now: L === 0, spent });
  if (platform === "codex") return E[0]! < R ? plan(E[0]!, 1) : null;
  const h = (t: number): number => (t - now) / 3600,
    m = k ? (100 * k) / 5 : null;
  const keep = E.findIndex((e, c) => !(e <= R || (m !== null && Math.min(100, Math.max(0, m * h(R) - L - 100 * c)) > Math.min(100, m * (h(e) - h(R)))))); // the first one not worth using now: later expiries gain more by keeping
  const n = keep < 0 ? E.length : keep;
  if (!n) return null;
  const D = [...E.slice(0, n).map((e) => Math.min(e, R)), R];
  const rate = Math.min(m ?? Infinity, Math.max(...D.map((d, j) => (L + 100 * j) / Math.max(h(d), 1e-9))));
  return plan(Math.min(now + (3600 * L) / rate, D[0]!), n);
}

/** Early 7 d reset in force. The manager's reset_at while live wins, bank null; else the bank plan of rows (the account's usage-log rows, oldest first; empty -> manual only). k = the 7d/5h ratio, null = unknown. Derived when read, never written. */
export function resetPlan(pol: Policies, acct: string, now = nowS(), rows: readonly Sample[] = [], k: number | null = null): { resetAt: number | null; bank: BankPlan | null } {
  const at = pol[acct]?.reset_at;
  if (live(at, now)) return { resetAt: at as number, bank: null };
  const bank = rows.length ? bankPlan(rows, now, k) : null;
  return { resetAt: bank?.reset_at ?? null, bank };
}

/** Newest reading -> the rows bankPlan needs: the account's since its banked_at (from the log), [row] without banks. For callers holding only the newest reading. */
export function bankRows(row: Sample | null, log: string = usageLog()): Sample[] {
  if (!row?.banked?.length) return row ? [row] : [];
  const rows = loadSamples(row.banked_at || row.t, rowPlatform(row) as Platform, log).filter((r) => (r.acct ?? null) === (row.acct ?? null));
  return rows.length ? rows : [row];
}

/** Entry holds a field the sampler ends: a policy_end 7d_reset / even override, or a reset_at. */
export const windowBound = (e: unknown): boolean => isObj(e) && (e.policy_end === "7d_reset" || e.policy_end === "even" || "reset_at" in e);

function dropOverride(entries: Policies, acct: string): void {
  const e = entries[acct]!;
  delete e.policy;
  delete e.policy_until;
  delete e.policy_end;
}

/** The one writer of the 7 d window-reset end. entries = accounts.json "accounts", changed in place -> true when changed. Per budget with a reading:
 *  a 7d_reset or even override whose window reset before policy_until -> dropped whole; a reset_at whose window reset after reset_ref -> dropped with it; a reset_at without reset_ref (set before any reading) -> reset_ref = this reading's reset. */
export function endAtWindowReset(entries: Policies, latest: Record<string, Pick<Latest, "used" | "reset">>): boolean {
  let changed = false;
  for (const [acct, e] of Object.entries(entries)) {
    const r = latest[acct]?.reset;
    if (r == null || !windowBound(e)) continue;
    if ((e.policy_end === "7d_reset" || e.policy_end === "even") && windowResetSince(e.policy_until, r)) {
      dropOverride(entries, acct);
      changed = true;
    }
    if ("reset_at" in e) {
      if (e.reset_ref == null) {
        e.reset_ref = r;
        changed = true;
      } else if (windowResetSince(e.reset_ref, r)) {
        delete e.reset_at;
        delete e.reset_ref;
        changed = true;
      }
    }
    if (!Object.keys(e).length) delete entries[acct];
  }
  return changed;
}

/** Stop that ends at the even rate (tools/config.mjs --policy stop alone): stop until policy_until or until the sampler drops it from the file. */
export const stopEven = (pol: Policies, acct: string): boolean => pol[acct]?.policy === "stop" && pol[acct]?.policy_end === "even";

/** The one writer of stop's even-rate end: the override is dropped once used7 <= the even share of its newest reading (toward the early reset in force). rows = {budget: bankRows of its newest reading}; no reading or no reset ahead -> kept. -> true when entries changed. */
export function endAtEvenRate(entries: Policies, latest: Record<string, Pick<Latest, "used" | "reset"> & { row?: Sample | WindowRow }>, now: number, rows: Record<string, Sample[]> = {}): boolean {
  let changed = false;
  for (const acct of Object.keys(entries)) {
    const rd = latest[acct];
    if (!stopEven(entries, acct) || rd?.used == null || rd.reset == null) continue;
    const lenS = rd.row && !isWindow(rd.row) ? windowS(rd.row, "7d") : WINDOW_S["7d"],
      share = evenShare(rd.reset, now, resetPlan(entries, acct, now, rows[acct]).resetAt, lenS);
    if (share === null || rd.used > share) continue;
    dropOverride(entries, acct);
    changed = true;
    if (!Object.keys(entries[acct]!).length) delete entries[acct];
  }
  return changed;
}

/** Plan label -> pooling key: case, spaces, _ and - dropped ("Max 5x" = "max-5x" = "max5x"); null for a non-string or blank value. */
const canonPlan = (v: unknown): string | null => (typeof v === "string" ? v.replace(/[\s_-]+/g, "").toLowerCase() || null : null);

/** The plan an account's own CLI reports: Codex in its newest reading (the sampler records it), Claude in the tier of its config dir; null = none. */
export const detectedPlan = (acct: string): string | null => canonPlan(acct === CODEX_ACCT || acct === GROK_ACCT ? (latest7d([acct], acct === GROK_ACCT ? "grok" : "codex")[acct]?.row as Sample | undefined)?.plan : candidates().find((c) => c.acct === acct && c.tier)?.tier);

/** The one plan resolver: accounts.json "plan" when set, else planHint (a row's own plan), else the detected one; null = none, so the account is never pooled. */
export const planOf = (pol: Policies, acct: string | null, planHint?: unknown): string | null => (acct === null ? null : (canonPlan(pol[acct]?.plan) ?? canonPlan(planHint) ?? detectedPlan(acct)));

/** Pooling key of one account; an unknown plan keys on the account itself. Codex's and Grok's plans carry their name: Claude sells a "pro" too, and one key would merge two different quotas. */
export function planKey(pol: Policies, acct: string | null, planHint?: unknown): string {
  const plan = planOf(pol, acct, planHint);
  return plan === null ? `unknown-${acct}` : acct === CODEX_ACCT || acct === GROK_ACCT ? `${acct}-${plan}` : plan;
}

/** Rows (oldest first) or records by planKey, keys in order of first appearance. A row keys on its own `plan`, so plan changes never merge into one series.
 * One without a plan keys on the account's last plan named before it, else the first named after it: never on today's plan, which would move old rows to another plan at each change. */
export function byPlan<T extends { acct?: string | null; plan?: unknown }>(items: Iterable<T>, pol: Policies): Map<string, T[]> {
  const list = [...items],
    keys = new Map<string | null, string>(),
    out = new Map<string, T[]>();
  for (const x of list) {
    const acct = x.acct ?? null,
      plan = canonPlan(x.plan);
    if (plan && !keys.has(acct)) keys.set(acct, planKey(pol, acct, plan));
  }
  for (const x of list) {
    const acct = x.acct ?? null,
      plan = canonPlan(x.plan),
      key = plan ? planKey(pol, acct, plan) : (keys.get(acct) ?? planKey(pol, acct));
    keys.set(acct, key);
    const group = out.get(key);
    if (group) group.push(x);
    else out.set(key, [x]);
  }
  return out;
}

/** User-facing names -> budget keys: Claude accounts, Codex, Grok, Antigravity groups. account: the name is one of tools/accounts.mjs list. */
export function budgetTargets(): { name: string; acct: string | null; platform: Platform; dir: string | null; account: boolean }[] {
  return [
    ...candidates().map((c) => ({ name: c.name, acct: c.acct, platform: "claude" as const, dir: c.dir, account: true })),
    { name: CODEX_ACCT, acct: CODEX_ACCT, platform: "codex" as const, dir: null, account: false },
    { name: GROK_ACCT, acct: GROK_ACCT, platform: "grok" as const, dir: null, account: false },
    ...QUOTA_GROUPS.map(([group]) => ({ name: group, acct: group, platform: "antigravity" as const, dir: null, account: false })),
  ];
}

/** acct -> account name; null for a key no config dir holds (Codex, Antigravity group, logged out): never guessed. */
export const nameOf = (acct: string | null): string | null => (acct ? (candidates().find((c) => c.acct === acct)?.name ?? null) : null);

// ---- sessions

export type Scope = "main" | "subagent" | "delegated" | "guardian" | "probe";
export type Tags = { task: string | null; phase: string | null; task_kind: string | null };
/** project = remote:<host>/<dir> for an import; child = a sub-agent's file; delegated = a T3 delegated child; prompt = head of the first prompt; acct = acct of the last record; tags of worker sessions only. */
export type Session = { project: string; machine: string; child: boolean; parent: string | null; title: string | null; prompt: string | null; first: string | null; delegated: boolean; scope: Scope; id: string; acct: string | null } & Tags;
/** usd = money, what a person reads as cost; quotaUsd = what a weight takes (parse.ts). Both null = unpriced, both 0 = free. fam: weights are per Claude family, else per model id. */
export type UsageRecord = { t: number; fam: string; path: string; tokens: Tokens; usd: number | null; quotaUsd: QuotaUsd | null; acct: string | null };
/** unread: why this host's usage could not be read (in whole or in part), for the caller to show; null = all read. */
export type Usage = { recs: UsageRecord[]; sessions: Map<string, Session>; unread: string | null };

const T3_ROLE_PREAMBLE = /^Act as the \S+ sub-agent for this task\.\n\n/; // T3 composes a child's first prompt as this preamble (when delegate_task sets a role) + the task text
const DELEGATED_SHAPE = /^(Act as|You are) (the |an? )?\S*\s*(sub-?agent|child)/i; // Codex only: a rollout has no delegate_task record. Not exact: children that open otherwise are missed, owner prompts that match are misread
const PROBE_DIR_PREFIX = "agent-pm-kit-tmp-"; // temporary probe directory: its sessions are no workers
const PROBE_PROJECT = new RegExp(`(?:^|-)${PROBE_DIR_PREFIX}`); // a Claude project dir name encodes path separators as "-"
const PHASE_LINE = /^Phase: (\S+)/m;
const NO_TASK: Tags = { task: null, phase: null, task_kind: null };

export const isWorkerSession = (s: Pick<Session, "scope">): boolean => s.scope === "subagent" || s.scope === "delegated";

/** A worker's first prompt -> its Task:, Phase: and Kind: lines behind the T3 sender line; no Task: line = untaskable, all null. Kind is raw, not checked against the kind list. No older-pattern fallback: do not add one back. */
export function workerTags(first: string | null): Tags {
  const text = stripSenderHeader(first ?? "").trimStart(),
    task = TASK_LINE.exec(text)?.[1];
  return task ? { task, phase: PHASE_LINE.exec(text)?.[1] ?? null, task_kind: KIND_LINE.exec(text)?.[1] ?? null } : { ...NO_TASK };
}

/** A first prompt minus the T3 sender line and role preamble -> the task text delegate_task was given. */
export const briefCore = (first: string | null): string =>
  stripSenderHeader(first ?? "")
    .trimStart()
    .replace(T3_ROLE_PREAMBLE, "")
    .trim();

/** T3 worker session. thread = its session-acct thread: a recorded fact, decides alone; undefined = no row carries one -> the first prompt is a brief behind its sender line. */
export const isWorker = (thread: string | undefined, first: string | null): boolean => (thread !== undefined ? thread.startsWith(T3_DELEGATED_PREFIX) : isBrief(stripSenderHeader(first ?? "")));

function* jsonl(file: string): Generator<Record<string, any>, void> {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const l of text.replace(/^\uFEFF/, "").split("\n")) {
    const r = parseJson(l);
    if (isObj(r)) yield r;
  }
}

const sessionAcct = (): string => path.join(stateRoot(), "session-acct.jsonl");

/** {session id: T3 thread, "" outside T3} from the session's first row that carries one. */
export function sessionThreads(log: string = sessionAcct()): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of [...jsonl(log)].sort((a, b) => (a.t ?? 0) - (b.t ?? 0))) if (r.session_id && "thread" in r && !out.has(r.session_id)) out.set(r.session_id, r.thread || "");
  return out;
}

export type Resolve = (session: string, t: number) => string | null;
/** Account of a session at a time: its session-acct row (latest with row t <= t, else its first row); no row -> the config dir whose history.jsonl names the session, else the default (acct of ~/.claude, else the oldest Claude acct in the usage log). */
export function accountMap(): { resolve: Resolve; fallback: string | null } {
  const rows = new Map<string, [t: number, acct: string][]>(),
    byDir = new Map<string, string>();
  for (const r of jsonl(sessionAcct())) {
    if (!r.session_id || !r.acct) continue;
    const mine = rows.get(r.session_id) ?? [];
    mine.push([r.t ?? 0, r.acct]);
    rows.set(r.session_id, mine);
    if (!byDir.has(r.cfg)) byDir.set(r.cfg, r.acct);
  }
  for (const v of rows.values()) v.sort((a, b) => a[0] - b[0]);
  const oldest = (): string | null => {
    let acct: string | null = null;
    for (const r of logRows()) if (!isWindow(r) && rowPlatform(r) === DEFAULT_PLATFORM && r.acct) acct = r.acct;
    return acct;
  };
  const fallback = byDir.get(".claude") ?? oldest();
  let history: Map<string, string> | null = null; // read at the first session without a row
  const named = (session: string): string | null => {
    if (!history) {
      history = new Map();
      for (const { dir } of candidates()) {
        const acct = byDir.get(path.basename(dir));
        if (acct) for (const r of jsonl(path.join(dir, "history.jsonl"))) if (r.sessionId && !history.has(r.sessionId)) history.set(r.sessionId, acct);
      }
    }
    return history.get(session) ?? fallback;
  };
  return {
    fallback,
    resolve: (session, t) => {
      const v = rows.get(session);
      return v ? (v.findLast(([at]) => at <= t) ?? v[0]!)[1] : named(session);
    },
  };
}

// ---- usage records

export type Root = { machine: string; dir: string };
/** The projects dir of every config dir (one per real path: a dir shared by junction is read once), then every imported host. first: config dir searched before the discovered ones; on a tie it is the one listed. */
export function usageRoots(first?: string): Root[] {
  const seen = new Set<string>(),
    out: Root[] = [],
    remote = path.join(stateRoot(), "quota-remote");
  for (const cfg of [...(first ? [first] : []), ...candidates().map((c) => c.dir)]) {
    const dir = path.join(cfg, "projects");
    let real = path.resolve(dir);
    try {
      real = fs.realpathSync.native(dir);
    } catch {} // missing: listed, holds nothing
    if (!seen.has(real)) out.push({ machine: LOCAL, dir });
    seen.add(real);
  }
  let hosts: string[] = [];
  try {
    hosts = fs
      .readdirSync(remote)
      .sort()
      .filter((h) => fs.statSync(path.join(remote, h)).isDirectory());
  } catch {}
  return [...out, ...hosts.map((h) => ({ machine: h, dir: path.join(remote, h) }))];
}

/** file lies under dir. */
const within = (dir: string, file: string): boolean => {
  const rel = path.relative(dir, file);
  return rel !== "" && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..";
};
const str = (v: unknown): boolean => typeof v === "string";
const strOrNull = (v: unknown): boolean => v === null || typeof v === "string";
const tokensOk = (v: unknown): boolean => Array.isArray(v) && v.length === 5 && v.every((n) => typeof n === "number");
// Kept parses: the fields each reader reads, whatever the parser version that wrote them. Anything else is foreign and left out.
const isTranscript = (d: unknown): d is Transcript =>
  isObj(d) &&
  [d.custom_title, d.summary, d.prompt, d.first].every(strOrNull) &&
  isObj(d.uses) &&
  Object.values(d.uses).every(str) &&
  isObj(d.results) &&
  Object.values(d.results).every(str) &&
  Array.isArray(d.recs) &&
  d.recs.every((r: unknown) => Array.isArray(r) && r.length === 5 && typeof r[2] === "number" && str(r[3]) && tokensOk(r[4]));
const isRollout = (d: unknown): d is Rollout =>
  isObj(d) &&
  isObj(d.meta) &&
  ["id", "thread_source", "project", "cwd", "first", "sender"].every((k) => str(d.meta[k])) &&
  typeof d.meta.child === "boolean" &&
  strOrNull(d.meta.parent) &&
  typeof d.started === "boolean" &&
  isObj(d.models) &&
  Object.values(d.models).every(strOrNull) &&
  Array.isArray(d.usage) &&
  d.usage.every((u: unknown) => Array.isArray(u) && typeof u[1] === "number" && str(u[2]) && tokensOk(u[3]));

/** Claude usage since a time. A sub-agent file takes its parent session's account. Opens only sources written since then; repeats (resumed transcripts repeat messages) are dropped by (message id, requestId) in path order over all roots, so the result does not depend on the store.
 *  delegated: the session-acct thread, a recorded fact; without a row an exact delegate_task brief seen in another transcript. No prompt-shape rule: an owner prompt that looks like a brief is misread (do not add it back). */
export async function claudeUsage(since = 0, { roots = usageRoots(), resolve = accountMap().resolve, threads = sessionThreads() }: { roots?: Root[]; resolve?: Resolve; threads?: Map<string, string> } = {}): Promise<Usage> {
  const recs: UsageRecord[] = [],
    sessions = new Map<string, Session>(),
    seen = new Set<string>(),
    uses = new Map<string, string>(),
    results = new Map<string, string>();
  const absorb = (file: string, { machine, dir }: Root, e: Transcript): void => {
    const rel = path.relative(dir, file).split(path.sep),
      child = rel.includes("subagents"),
      id = path.basename(file, ".jsonl"),
      parent = child ? (rel[1] ?? null) : null;
    const s: Session = { project: machine === LOCAL ? rel[0]! : `remote:${machine}/${rel[0]}`, machine, child, parent, title: e.custom_title ?? e.summary, prompt: e.prompt, first: e.first, delegated: false, scope: "main", id, acct: null, ...NO_TASK };
    for (const [k, v] of Object.entries(e.uses)) uses.set(k, v);
    for (const [k, v] of Object.entries(e.results)) results.set(k, v);
    for (const [msg, request, t, model, tokens] of e.recs) {
      const key = `${msg} ${request}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fam = family(model),
        $ = cost(model, tokens);
      if (t < since || fam === null || $ === null) continue;
      s.acct = resolve(parent ?? id, t);
      recs.push({ t, fam, path: file, tokens, ...$, acct: s.acct });
    }
    sessions.set(file, s);
  };
  const listed = await Promise.all(roots.map(({ dir }) => filesUnder(dir, (name) => name.endsWith(".jsonl"))));
  const picked = listed.map((l) => l.filter((s) => s.mtime >= since)),
    live = new Set(picked.flat().map((s) => s.file));
  for (const [i, root] of roots.entries()) for await (const [file, e] of parses(picked[i]!, transcriptParser)) absorb(file, root, e);
  // Gone sources after the live ones: a source listed live is read live only; a source under no listed root (its account or host was removed) is left out, as its live files are.
  for (const [file, e] of keptParses(since, isTranscript)) {
    const root = roots.find((r) => within(r.dir, file));
    if (root && !live.has(file)) absorb(file, root, e);
  }
  const briefs = new Set([...uses].filter(([k]) => results.get(k)?.startsWith(T3_DELEGATED_PREFIX)).map(([, task]) => task));
  for (const s of sessions.values()) {
    if (s.machine === LOCAL && PROBE_PROJECT.test(s.project)) {
      s.child = false;
      s.scope = "probe";
      continue;
    }
    if (s.child) s.scope = "subagent";
    else {
      const thread = s.machine === LOCAL ? threads.get(s.id) : undefined;
      s.delegated = thread !== undefined ? thread.startsWith(T3_DELEGATED_PREFIX) : briefs.has(briefCore(s.first));
      if (s.delegated) s.scope = "delegated";
    }
    if (isWorkerSession(s)) Object.assign(s, workerTags(s.first));
  }
  return { recs, sessions, unread: null };
}

const PROMPT_CHARS = 160;
const session = (id: string, first: string, title: string, project: string, scope: Scope, parent: string | null): Session => {
  const s: Session = { project, machine: LOCAL, child: scope === "subagent", parent, title, prompt: first.slice(0, PROMPT_CHARS), first, delegated: scope === "delegated", scope, id, acct: null, ...NO_TASK };
  return isWorkerSession(s) ? { ...s, ...workerTags(first) } : s;
};

/** auth_mode of the Codex sign-in, lower-case (chatgpt, apikey, ...); null when unreadable. Only this field is read: the file holds tokens. */
export function codexAuthMode(root: string = codexHome()): string | null {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(root, "auth.json"), "utf8")).auth_mode;
    return typeof v === "string" ? v.toLowerCase() : null;
  } catch {
    return null;
  }
}

export const NO_TURN = "(no turn_context)"; // key of a response whose turn has no model

function rolloutScope({ meta }: Rollout): Scope {
  if (meta.thread_source === GUARDIAN) return "guardian";
  if (meta.cwd.split(/[\\/]/).some((part) => part.startsWith(PROBE_DIR_PREFIX))) return "probe";
  if (meta.child) return "subagent";
  return meta.sender || DELEGATED_SHAPE.test(meta.first) ? "delegated" : "main"; // the sender line or the prompt shape is a rollout's one delegation signal
}

/** Codex usage since a time: every response, usd null = unpriced model, 0 = free under the sign-in. Repeats are dropped by response id in path order. Guardian and probe sessions keep their records (totals stay whole) and are no workers. */
export async function codexUsage(since = 0, { root = codexHome(), auth = codexAuthMode(root) }: { root?: string; auth?: string | null } = {}): Promise<Usage> {
  const recs: UsageRecord[] = [],
    sessions = new Map<string, Session>(),
    seen = new Set<string>();
  const take = (file: string, e: Rollout): void => {
    for (const { id, t, model, tokens, usd, quotaUsd } of rolloutSpend(e)) {
      if (id !== null && seen.has(id)) continue;
      if (id !== null) seen.add(id);
      if (t < since) continue;
      const $ = isFree(model, t, auth) ? dollars(0) : { usd, quotaUsd };
      recs.push({ t, fam: model ?? NO_TURN, path: file, tokens, ...$, acct: CODEX_ACCT });
      if (sessions.has(file)) continue;
      const m = e.meta,
        scope = rolloutScope(e),
        review = scope === "guardian";
      sessions.set(file, session(m.id || path.basename(file), review ? "" : m.first, review ? m.thread_source : "", m.project, scope, m.parent));
    }
  };
  // Live rollouts first; a response is keyed by its id, so a rollout moved from sessions/ to archived_sessions/ (or copied) counts once.
  const listed = (await rollouts(root)).filter((s) => s.mtime >= since);
  for await (const [file, e] of parses(listed, rolloutParser)) take(file, e);
  const live = new Set(listed.map((s) => s.file));
  for (const [file, e] of keptParses(since, isRollout)) if (!live.has(file) && (within(path.join(root, "sessions"), file) || within(path.join(root, "archived_sessions"), file))) take(file, e);
  return { recs, sessions, unread: null };
}

function antigravityScope(conv: AntigravityConv, sum: AntigravitySummary | undefined): Scope {
  const cwd = sum?.cwd || conv.cwd;
  if (cwd.split(/[\\/]/).some((part) => part.startsWith(PROBE_DIR_PREFIX))) return "probe";
  if (sum?.subagent) return "subagent";
  return conv.sender || isBrief(conv.first) ? "delegated" : "main";
}

/** Antigravity usage since a time: every model call from local conversations/*.db across both homes, acct = quota group, priced at the call's own time. */
export function antigravityUsage(since = 0, { roots = antigravityUsageRoots() }: { roots?: readonly string[] } = {}): Usage {
  const dbs = antigravityDbs(roots),
    out: Usage = { recs: [], sessions: new Map(), unread: null };
  if (!dbs.length) return out;
  const noSql = unreadReason(roots);
  if (noSql) return { ...out, unread: noSql };
  const summariesByRoot = new Map<string, Record<string, AntigravitySummary>>();
  for (const root of new Set(dbs.map((d) => d.root))) {
    const sdb = path.join(root, "conversation_summaries.db");
    summariesByRoot.set(root, fs.existsSync(sdb) ? (readAntigravitySummaries(sdb) ?? {}) : {});
  }
  let bad = 0;
  for (const { id, file, root, mtime } of dbs) {
    if (mtime < since) continue;
    const conv = readAntigravityConv(file);
    if (!conv) {
      bad++;
      continue;
    }
    const sum = summariesByRoot.get(root)?.[id],
      scope = antigravityScope(conv, sum),
      project = sum?.project || conv.project,
      title = sum?.title || "",
      parent = sum?.parent ?? null;
    for (const c of conv.calls) {
      if (c.t < since) continue;
      const fam = c.model ?? NO_TURN,
        $ = antigravityCost(c.model, c.tokens, c.t) ?? { usd: null, quotaUsd: null };
      out.recs.push({ t: c.t, fam, path: file, tokens: c.tokens, ...$, acct: quotaGroup(fam) });
      if (!out.sessions.has(file)) out.sessions.set(file, session(id, conv.first, title, project, scope, parent));
    }
  }
  if (bad) out.unread = `${bad} Antigravity database${bad === 1 ? "" : "s"} unreadable (skipped)`;
  return out;
}

/** The first read of a host parses every source written since then (24 h: seconds; all: minutes): a hook never waits for it. */
export const loadUsage = async (since = 0, platform: Platform = DEFAULT_PLATFORM): Promise<Usage> => (platform === "codex" ? codexUsage(since) : platform === "antigravity" ? antigravityUsage(since) : platform === "grok" ? { recs: [], sessions: new Map(), unread: null } : claudeUsage(since)); // grok: no usage records read yet

// ---- buckets and intervals

/** acct -> epoch minute -> {key: value}. */
export type Buckets = Map<string | null, Map<number, Record<string, number>>>;

/** Sums per account and minute of what add gives for each record. */
export function bucket(recs: Iterable<UsageRecord>, add: (r: UsageRecord) => Iterable<readonly [key: string, value: number]>): Buckets {
  const out: Buckets = new Map();
  for (const r of recs)
    for (const [key, value] of add(r)) {
      const mine = out.get(r.acct) ?? new Map<number, Record<string, number>>(),
        minute = Math.floor(r.t / 60),
        at = mine.get(minute) ?? {};
      at[key] = (at[key] ?? 0) + value;
      mine.set(minute, at);
      out.set(r.acct, mine);
    }
  return out;
}

/** Quota $ per family, the $ every interval holds; unpriced records add nothing. */
export const spendBuckets = (recs: Iterable<UsageRecord>): Buckets => bucket(recs, (r) => (r.quotaUsd === null ? [] : [[r.fam, r.quotaUsd]]));
/** MTok per token type of one family. */
export const tokenBuckets = (recs: Iterable<UsageRecord>, fam = "opus"): Buckets => bucket(recs, (r) => (r.fam === fam ? TOKEN_TYPES.map((k, i) => [k, r.tokens[i]! / 1e6] as const) : []));

/** unpriced: {model or NO_TURN: responses left out}. localOnly: this machine's transcripts only. unread: as in Usage. */
export async function loadSpend(since = 0, platform: Platform = DEFAULT_PLATFORM, { localOnly = false }: { localOnly?: boolean } = {}): Promise<{ spend: Buckets; unpriced: Record<string, number>; unread: string | null }> {
  const { recs, sessions, unread } = await loadUsage(since, platform),
    unpriced: Record<string, number> = {};
  for (const r of recs) if (r.usd === null) unpriced[r.fam] = (unpriced[r.fam] ?? 0) + 1;
  return { spend: spendBuckets(localOnly ? recs.filter((r) => sessions.get(r.path)!.machine === LOCAL) : recs), unpriced, unread };
}

/** Responses of a free model: keep = they cost no quota; exclude = left out like unpriced ones. */
export type FreeRule = "exclude" | "keep";
/** A response that leaves its interval out of the $/% fits: unpriced; or free while rule is exclude (the measured free band excludes 0). */
export const fitLeftOut = (r: UsageRecord, rule: FreeRule = "exclude"): boolean => r.usd === null || (rule === "exclude" && r.fam in CODEX_FREE);

/** Intervals -> kept and left out (holds a response fitLeftOut names: its quota rise has no usable $). Same minute arithmetic as intervals: minutes floor(t0 / 60) .. floor(t1 / 60) - 1. */
export function splitPriced(ivs: readonly Interval[], recs: Iterable<UsageRecord>, rule: FreeRule = "exclude"): { kept: Interval[]; left: Interval[] } {
  const minutes = [...new Set([...recs].filter((r) => fitLeftOut(r, rule)).map((r) => Math.floor(r.t / 60)))].sort((a, b) => a - b),
    kept: Interval[] = [],
    left: Interval[] = [];
  for (const iv of ivs) (minutes[lowerBound(minutes, Math.floor(iv[0] / 60))]! < Math.floor(iv[1] / 60) ? left : kept).push(iv); // past the end: undefined < n is false
  return { kept, left };
}

export type Skipped = { t0: number; t1: number; why: string; acct: string | null };
export type IntervalOptions = { quota?: QuotaKey; window?: number; clock?: boolean };
type Series = { ivs: Interval[]; skipped: Omit<Skipped, "acct">[] };

const ALIGN_TOL_S = 90; // clock-aligned intervals: a boundary sample counts within this of HH:00; sampler cadence 60 s -> 1.5 periods tolerates one late sample, never a missed one

const spendIn = (spend: Map<number, Record<string, number>>, m0: number, m1: number): Record<string, number> => {
  const x: Record<string, number> = {};
  for (let m = m0; m < m1; m++) for (const [k, v] of Object.entries(spend.get(m) ?? {})) x[k] = (x[k] ?? 0) + v;
  return x;
};

/** Hours [HH:00, HH+1:00) fully inside one span (UTC offsets of whole hours assumed: true for the zones in use). */
function clockHours(rows: readonly Sample[], spend: Map<number, Record<string, number>>, quota: QuotaKey): Series {
  const { used } = QUOTAS[quota],
    spans: Sample[][] = [],
    out: Series = { ivs: [], skipped: [] };
  for (const r of rows) {
    if (r[used] == null) continue;
    const span = spans.at(-1);
    if (span && sameSpan(r, span.at(-1)!, quota)) span.push(r);
    else spans.push([r]);
  }
  spans.forEach((span, k) => {
    const ts = span.map((r) => r.t),
      pk = peaks(span, used),
      first = ts[0]!,
      last = ts.at(-1)!;
    const near = (b: number): number => {
      // index of the nearest sample; a tie goes to the earlier one
      const i = lowerBound(ts, b);
      return lowerBound(ts, i === ts.length || (i > 0 && b - ts[i - 1]! <= ts[i]! - b) ? ts[i - 1]! : ts[i]!);
    };
    for (let h = Math.floor(first / 3600) * 3600; h < last; h += 3600) {
      const ia = near(h),
        ib = near(h + 3600),
        a = span[ia]!,
        b = span[ib]!;
      if (Math.abs(a.t - h) <= ALIGN_TOL_S && Math.abs(b.t - h - 3600) <= ALIGN_TOL_S) {
        out.ivs.push([h, h + 3600, spendIn(spend, h / 60, h / 60 + 60), pk[ib]! - pk[ia]!]);
        continue;
      }
      const why = h < first - ALIGN_TOL_S ? "partial clock hour: window starts mid-hour (reset)" : h + 3600 > last + ALIGN_TOL_S ? (k === spans.length - 1 ? "open: current clock hour" : "partial clock hour: cut by quota reset") : `sample gap > ${ALIGN_TOL_S} s at an hour boundary`;
      out.skipped.push({ t0: Math.max(h, first), t1: Math.min(h + 3600, last), why });
    }
  });
  return out;
}

/** Running peak of used % from the span's first reading: a noise dip inside a span (<= REFILL_NOISE_PCT) does not lower it, so differences of peaks are never negative. Equals the raw used % on a span that only rises. */
const peaks = (span: readonly Sample[], used: "used5" | "used7"): number[] => {
  let hi = -Infinity;
  return span.map((r) => (hi = Math.max(hi, r[used]!)));
};

/** Stretches of at least `window` s inside one span, each from the sample that ended the last. Interval used % = rise of the span's peak. */
function stretches(rows: readonly Sample[], spend: Map<number, Record<string, number>>, quota: QuotaKey, window: number): Series {
  const { used } = QUOTAS[quota],
    out: Series = { ivs: [], skipped: [] };
  let start: Sample | null = null,
    prev: Sample | null = null,
    startPk = 0,
    pk = 0;
  const cutShort = (why: string): void => {
    if (start && prev !== start) out.skipped.push({ t0: start.t, t1: prev!.t, why });
  };
  for (const r of rows) {
    if (r[used] == null) continue;
    if (!start || !sameWindow(r[QUOTAS[quota].reset], start[QUOTAS[quota].reset]) || !sameSpan(r, prev!, quota)) {
      cutShort("cut by quota reset (< window)");
      start = prev = r;
      startPk = pk = r[used]!;
      continue;
    }
    prev = r;
    pk = Math.max(pk, r[used]!);
    if (r.t - start.t < window) continue;
    out.ivs.push([start.t, r.t, spendIn(spend, Math.floor(start.t / 60), Math.floor(r.t / 60)), pk - startPk]);
    start = r;
    startPk = pk;
  }
  cutShort("open: last sample < window after start");
  return out;
}

/** Each account's samples as one series (the log interleaves accounts), paired with its own spend. clock: clock hours instead of sample-anchored stretches of `window` s (fits keep the default, so their numbers do not move).
 *  skipped: stretches that gave no interval, and why. */
export function intervalsByAcct(rows: Iterable<Sample>, spend: Buckets, { quota = "5h", window = 1800, clock = false }: IntervalOptions = {}): { by: Map<string | null, Interval[]>; skipped: Skipped[] } {
  const series = new Map<string | null, Sample[]>(),
    by = new Map<string | null, Interval[]>(),
    skipped: Skipped[] = [];
  for (const r of rows) {
    const acct = r.acct ?? null,
      mine = series.get(acct);
    if (mine) mine.push(r);
    else series.set(acct, [r]);
  }
  for (const [acct, rs] of series) {
    const mine = spend.get(acct) ?? new Map<number, Record<string, number>>(),
      s = clock ? clockHours(rs, mine, quota) : stretches(rs, mine, quota, window);
    by.set(acct, s.ivs);
    skipped.push(...s.skipped.map((x) => ({ ...x, acct })));
  }
  return { by, skipped };
}

/** intervalsByAcct of all accounts in rows in time order: the input of a pooled fit, so rows must hold one plan only (byPlan). */
export const intervals = (rows: Iterable<Sample>, spend: Buckets, opts?: IntervalOptions): Interval[] => [...intervalsByAcct(rows, spend, opts).by.values()].flat().sort((a, b) => a[0] - b[0]);

// ---- fits, kept in the store

export const fit = memo("fit", NUMERIC_VERSION, numeric.fit);
export const bootBand = memo("bootBand", NUMERIC_VERSION, numeric.bootBand);
export const ratioBand = memo("ratioBand", NUMERIC_VERSION, numeric.ratioBand);

const pad2 = (n: number): string => String(n).padStart(2, "0");
/** Epoch s -> "MM-DD HH:MM", local time. */
export function stamp(t: number): string {
  const d = new Date(t * 1000);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** CLI time argument: epoch seconds, or an ISO date or datetime in local time; none -> 0. */
export function parseSince(s: string | null | undefined): number {
  if (!s) return 0;
  const n = Number(s),
    iso = s.trim().replace(" ", "T"),
    t = Number.isNaN(n) ? Date.parse(/^\d{4}-\d\d-\d\d$/.test(iso) ? `${iso}T00:00` : iso) / 1000 : n; // Date.parse alone reads a bare date as UTC
  if (Number.isNaN(t)) throw new Error(`not a time: ${s} (epoch seconds, or an ISO date or datetime)`);
  return t;
}
