// SPDX-License-Identifier: MIT
// Claude quota sampler (entry: scripts/usage_refresh.mjs; the sample job, sample.ts): get_usage through the CLI, the hourly read of banked resets, <config dir>/usage-now.json, usage-log rows.
// The OAuth token is read for the bank call only: never printed, logged, stored or refreshed. The redeem endpoint is never called.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { candidates, current } from "../account-core.ts";
import { policyOf, readJson } from "../config.ts";
import { isoSeconds } from "../iso-time.ts";
import { locked, writeFileAtomic } from "../lockfile.ts";
import { stateRoot, usageLog } from "../paths.ts";
import { runToFiles, type BoundedResult } from "../run-tool-core.ts";
import { cmdArgv, findExecutable } from "../which.ts";
import { DEFAULT_PLATFORM, appendRows, logRows, policies, rowPlatform, type Sample } from "./lib.ts";
import { isObj, parseJson } from "./parse.ts";

const REQUEST = `${JSON.stringify({ type: "control_request", request_id: "usage-refresh", request: { subtype: "get_usage", skip_behaviors: true } })}\n`;
/** --setting-sources project + cwd = temp dir (no project settings there): user hooks do not fire, a per-minute poll adds no session row. Not --bare: it drops OAuth. */
export const CLI_ARGS = ["-p", "--setting-sources", "project", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence"];
export const BACKOFF_S = 900; // every probe spawns a CLI process: a failing dir is retried at 15 min, not each minute
const BANK_URL = "https://api.anthropic.com/api/oauth/usage?cedar_ember=1&skip_spend=1"; // the request T3's claudeResetCredits.ts sends: same URL, headers, 10 s bound
const BANK_TIMEOUT_S = 10;
export const BANK_EVERY_S = 3600; // the endpoint answers 429 to a second read within the hour
const BANK_KEYS = ["banked", "banked_at", "bank_tried_at"]; // carried across polls; statusline-core.ts KEPT lists them too
const BANK_KINDS = new Set(["weekly", "full"]); // refill the weekly window; session (5 h only) and fable (gives back Fable's share only) do not
const LOG_MARGIN_S = 3600; // appends of parallel samplers are out of order by seconds

const HELP = `usage: usage_refresh [--max-age S] [--timeout S] [--force] [--log-every S] [--all-accounts] [--log FILE]

Prints an account's current 5h / 7d quota use as JSON and logs it.

Fresh = <config dir>/usage-now.json with both windows read within --max-age s (the statusLine writes it too, each window with its own written_at). Else, or with --force: polls the CLI's get_usage control request
(\`claude -p\` stream-json: account-level, no model call, the CLI owns token refresh) and rewrites usage-now.json with source get_usage. A failed poll leaves usage-now.json as is and exits 1.
After a successful poll, at most once an hour per dir (success or failure): one bank read, GET /api/oauth/usage?cedar_ember=1 with the dir's OAuth bearer from .credentials.json (never refreshed, written or printed).
banked = sorted expiry times (epoch s) of the usable resets that refill the weekly window, one per reset; banked_at = its read time; bank_tried_at = last attempt. The last good ones carry over; absent = never read, [] = read, none. A failed bank read never fails the reading.
Every reading is appended to the usage log, at most one row per --log-every s and account, or when the 7 d reset moved. Row: t, used7, reset, used5, reset5, acct; with model-scoped limits also scoped {model: use of its own cap} and scoped_w; banked + banked_at when held.
A reading of a dir without an account key is printed but not logged: readers take a row without acct as another account's.
Exit 1 if an account's poll failed in this run; a dir with neither an OAuth record nor an earlier success is no known account: its error is listed, the exit code stays 0.

Options:
  --max-age S     seconds a cached reading stays fresh (default 300)
  --timeout S     seconds one poll may take (default 40)
  --force         poll even when the cache is fresh
  --log-every S   minimum seconds between an account's log rows (default 600)
  --all-accounts  every config dir lib/account.mjs finds, polled in parallel -> one object {acct: {cfg, policy, t3_provider, five_hour, ...}}; a failed dir carries "error" and is not polled again for ${BACKOFF_S} s
  --log FILE      usage log to append to (default <state>/usage-log.jsonl)
Reads: <config dir>/{usage-now,.credentials}.json, <state>/{accounts,tools}.json, the usage log, <state>/cache/usage-refresh/polls.json
Writes: <config dir>/usage-now.json, the usage log, polls.json
Network: the CLI's get_usage; api.anthropic.com/api/oauth/usage (read only, the bank read)
Default: mutating
`;

type Window = { used_percentage: number | null; resets_at: number | null; written_at?: number };
/** usage-now.json. */
export type Reading = {
  five_hour: Window | null;
  seven_day: Window | null;
  scoped?: Record<string, number | null>;
  scoped_weekly?: { index: number | null; used_pct_of_weekly: number | null; allowance_pct_of_weekly: number | null }[];
  written_at: number;
  session_id: string | null;
  source: string;
  banked?: number[];
  banked_at?: number;
  bank_tried_at?: number;
};
export type Dir = { dir: string; cfg: string; acct: string | null; isDefault: boolean };
export type Options = { force: boolean; maxAge: number; timeout: number; log: string; logEvery: number; bankUrl?: string };

const nowS = (): number => Math.floor(Date.now() / 1000);
const reason = (e: unknown): string => (e as Error)?.message ?? String(e);

function epochOf(iso: unknown): number {
  const t = typeof iso === "string" ? isoSeconds(iso) : NaN;
  if (Number.isNaN(t)) throw new Error("a time that is not ISO");
  return Math.trunc(t);
}

/** get_usage window -> statusLine shape. resets_at empty = no use since the last reset: null, never fresh. */
const window = (w: any): Window | null => (isObj(w) && Object.keys(w).length ? { used_percentage: w.utilization ?? null, resets_at: w.resets_at ? epochOf(w.resets_at) : null } : null);

/** control_response message -> reading; throws when it holds no rate limits (the request is undocumented: any other shape is a failed poll, never an empty reading). */
export function reading(reply: any, now: number): Reading {
  const res = reply?.response?.response;
  const rl = res?.rate_limits;
  if (!isObj(rl) || !("five_hour" in rl || "seven_day" in rl)) {
    if (res?.rate_limits_available === false) {
      if (res.subscription_type === null) throw new Error("Claude CLI is not signed in: run claude in this config dir, then /login");
      throw new Error("Claude CLI reports no rate limits for this account");
    }
    throw new Error("unexpected reply: no rate_limits windows");
  }
  const list = (v: unknown): any[] => (Array.isArray(v) ? v.filter(isObj) : []);
  try {
    // model_scoped and weekly_scoped_shares have no shared key: kept as two lists, paired by order
    return {
      five_hour: window(rl.five_hour),
      seven_day: window(rl.seven_day),
      scoped: Object.fromEntries(list(rl.model_scoped).map((m) => [m.display_name, m.utilization ?? null])),
      scoped_weekly: list(rl.weekly_scoped_shares).map((s) => ({ index: s.limit_index ?? null, used_pct_of_weekly: s.used_percent_of_weekly ?? null, allowance_pct_of_weekly: s.allowance_percent_of_weekly ?? null })),
      written_at: now,
      session_id: null,
      source: "get_usage",
    };
  } catch (e) {
    throw new Error(`unexpected reply: ${reason(e)}`);
  }
}

/** One bounded run of the claude CLI; throws when it is not installed or did not start. */
async function runCli(args: string[], opts: Parameters<typeof runToFiles>[1]): Promise<BoundedResult> {
  const { exe, shim } = findExecutable("claude", { toolsJson: true }),
    file = exe ?? shim,
    argv = file && cmdArgv(file, args);
  if (!argv) throw new Error("claude not found on PATH");
  const r = await runToFiles(argv, { ...opts, windowsVerbatimArguments: argv[0] !== file }); // cmdArgv put cmd.exe before a .cmd shim
  if (r.error) throw new Error(r.error);
  return r;
}

/** The only get_usage call -> reading; throws with the reason on any failure. */
async function poll(cand: Dir, timeout: number): Promise<Reading> {
  const { CLAUDE_CONFIG_DIR: _own, ...env }: NodeJS.ProcessEnv = process.env; // default dir: unset, a set value would move the state file into the dir
  if (!cand.isDefault) env.CLAUDE_CONFIG_DIR = cand.dir;
  const r = await runCli(CLI_ARGS, { timeoutMs: timeout * 1000, input: REQUEST, env, cwd: os.tmpdir() }).catch((e: unknown) => {
    throw new Error(`poll failed: ${reason(e)}`);
  });
  const line = r.stdout.split("\n").find((l) => l.includes('"control_response"')); // output before a hang or the kill still counts
  if (line === undefined) throw new Error("poll failed: get_usage gave no response");
  try {
    return reading(parseJson(line), nowS());
  } catch (e) {
    throw new Error(`poll failed: ${reason(e)}`);
  }
}

/** cedar_ember grant -> session | weekly | fable | full: Claude Code's grouping, gives_back_weekly first, then type, then what it clears. */
function grantKind(g: Record<string, any>): string {
  if (g.gives_back_weekly) return "fable";
  if (["session", "weekly", "full"].includes(g.type)) return g.type;
  const clears: string[] = g.clears ?? [],
    session = clears.includes("five_hour"),
    other = clears.some((c) => c !== "five_hour");
  return session && !other ? "session" : other && !session ? "weekly" : "full";
}

/** /api/oauth/usage body -> sorted expiries (epoch s) of usable weekly/full resets, one per resets_left; throws on another shape.
 *  cedar_ember null or not eligible -> []. A grant without ends_at has no expiry to pace to: left out.
 *  usable_now ignored: it is the moment's redeem gate (e.g. usage still too low), not whether the bank exists; pacing plans to redeem later. */
export function bankedClaude(body: any, now: number): number[] {
  const ce = body?.cedar_ember;
  if (ce === null) return [];
  if (!isObj(ce) || !("eligible" in ce)) throw new Error("unexpected bank reply");
  if (!ce.eligible) return [];
  const out: number[] = [];
  for (const g of Array.isArray(ce.grants) ? ce.grants : []) {
    if (!isObj(g) || g.paused || !BANK_KINDS.has(grantKind(g)) || !g.ends_at) continue;
    const end = epochOf(g.ends_at),
      left = Number(g.resets_left);
    if (!Number.isInteger(left)) throw new Error("unexpected bank reply");
    if (end > now) for (let i = 0; i < left; i++) out.push(end);
  }
  return out.sort((a, b) => a - b);
}

let version: Promise<string> | undefined;
/** `claude --version`'s number, once per process: the bank read's user agent, as the CLI sends it. */
const cliVersion = (): Promise<string> =>
  (version ??= (async () => {
    const r = await runCli(["--version"], { timeoutMs: BANK_TIMEOUT_S * 1000 }),
      v = r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : "";
    if (!v) throw new Error("claude --version gave no number");
    return v;
  })());

/** Config dir -> its banked resets; throws on any failure, with a reason that holds no token (no credentials file, HTTP error, network, shape). */
export async function bank(cand: Pick<Dir, "dir">, now: number, url = BANK_URL): Promise<number[]> {
  const stored = readJson(path.join(cand.dir, ".credentials.json")).claudeAiOauth?.accessToken,
    token = typeof stored === "string" ? stored.trim() : "";
  if (!token) throw new Error("no OAuth token in .credentials.json");
  let body: unknown;
  try {
    const agent = `claude-cli/${await cliVersion()} (external, cli)`;
    // redirect error: the bearer goes to this URL and nowhere else
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "User-Agent": agent }, redirect: "error", signal: AbortSignal.timeout(BANK_TIMEOUT_S * 1000) });
    if (!r.ok) {
      await r.body?.cancel();
      body = r.status;
    } else body = await r.json();
  } catch (e) {
    // message dropped: never risk echoing a header
    throw new Error(`bank read failed (${(e as Error)?.name ?? "error"})`);
  }
  if (typeof body === "number") throw new Error(`bank read: http ${body}`);
  return bankedClaude(body, now);
}

/** Newest Claude row of the account written since `since`; null = none, so one is due. */
function lastRow(log: string, acct: string, since: number): Sample | null {
  for (const r of logRows(log)) {
    if (r.t < since - LOG_MARGIN_S) break;
    if (rowPlatform(r) === DEFAULT_PLATFORM && (r as Sample).acct === acct) return r as Sample;
  }
  return null;
}

function logRow(rd: Reading, acct: string | null, log: string, every: number, now: number): void {
  const w = rd.seven_day,
    f = rd.five_hour;
  if (!acct || !w?.resets_at) return;
  fs.mkdirSync(path.dirname(path.resolve(log)), { recursive: true });
  locked(`${log}.lock`, () => {
    // read, decide, append: two runs at once would both log the reading
    const last = lastRow(log, acct, now - every);
    if (last && now - last.t < every && last.reset === w.resets_at) return;
    const row: Sample = { t: now, used7: w.used_percentage ?? null, reset: w.resets_at, used5: f?.used_percentage ?? null, reset5: f?.resets_at ?? null, acct };
    if (rd.scoped && Object.keys(rd.scoped).length) {
      row.scoped = rd.scoped;
      row.scoped_w = (rd.scoped_weekly ?? []).map((s) => s.used_pct_of_weekly);
    }
    if (rd.banked) {
      row.banked = rd.banked;
      row.banked_at = rd.banked_at!;
    }
    appendRows(log, [row]);
  });
}

/** Window read less than maxAge s ago and not over. A window kept by the statusLine merge carries its own, older written_at. */
export function fresh(cached: any, key: "five_hour" | "seven_day", maxAge: number, now: number): boolean {
  const w = cached?.[key];
  return isObj(w) && (w.resets_at || 0) > now && now - (w.written_at || cached.written_at || 0) < maxAge;
}

/** One account: cached or polled reading, logged. Throws when the poll failed. */
export async function refresh(cand: Dir, o: Options): Promise<{ rd: Reading; polled: boolean }> {
  const file = path.join(cand.dir, "usage-now.json"),
    now = nowS();
  let rd: Reading = readJson(file);
  const polled = o.force || !(fresh(rd, "five_hour", o.maxAge, now) && fresh(rd, "seven_day", o.maxAge, now));
  if (polled) {
    const prev: Record<string, any> = rd;
    rd = Object.assign(await poll(cand, o.timeout), Object.fromEntries(BANK_KEYS.filter((k) => k in prev).map((k) => [k, prev[k]])));
    if (now - (rd.bank_tried_at ?? 0) >= BANK_EVERY_S) {
      rd.bank_tried_at = now;
      try {
        rd.banked = await bank(cand, now, o.bankUrl);
        rd.banked_at = now;
      } catch {} // last good banks kept; the reading stands
    }
    // the statusLine reads, merges and replaces this file under the same lock: without it here its write could put the old bank keys back
    locked(`${file}.lock`, () => writeFileAtomic(file, `${JSON.stringify(rd, null, 2)}\n`));
  }
  logRow(rd, cand.acct, o.log, o.logEvery, now);
  return { rd, polled };
}

const POLL_ERROR_CHARS = 200; // bounded error text in polls.json (matches sample.ts FIT_REASON_CHARS)
export type PollEntry = { ok?: number; fail?: number; error?: string; error_at?: number }; // {last success, last failure (0 after a success, drives backoff), last error text + time (kept across later success)}
type Polls = Record<string, PollEntry>;

/** Every account, polled in parallel: the caller's time limit covers one timeout, not one per dir. */
export async function refreshAll(o: Options): Promise<{ out: Record<string, object>; rc: number }> {
  const file = path.join(stateRoot(), "cache", "usage-refresh", "polls.json"),
    polls: Polls = readJson(file),
    now = nowS(),
    cands = candidates(),
    out: Record<string, object> = {};
  const failedAt = (dir: string): number => polls[dir]?.fail ?? 0;
  const results = await Promise.all(cands.map(async (c) => (now - failedAt(c.dir) < BACKOFF_S ? null : refresh(c, o).catch((e: unknown) => ({ error: reason(e) })))));
  const pol = policies();
  let rc = 0;
  for (const [i, c] of cands.entries()) {
    const st = (polls[c.dir] ??= {}),
      r = results[i]!,
      key = c.acct && !(c.acct in out) ? c.acct : c.cfg; // two dirs on one login: both listed
    if (r === null) out[key] = { cfg: c.cfg, error: "poll failed", retry_at: Math.trunc(st.fail! + BACKOFF_S) };
    else if ("error" in r) {
      if (c.acct || st.ok) rc = 1;
      st.fail = now;
      st.error = r.error.slice(0, POLL_ERROR_CHARS);
      st.error_at = now;
      out[key] = { cfg: c.cfg, error: r.error };
    } else {
      if (r.polled) Object.assign(st, { ok: now, fail: 0 });
      const e = c.acct ? pol[c.acct] : undefined;
      out[key] = { cfg: c.cfg, policy: policyOf(e, now).policy, t3_provider: e?.t3_provider ?? null, ...r.rd };
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(Object.fromEntries(cands.map((c) => [c.dir, polls[c.dir]])), null, 2)}\n`);
  return { out, rc };
}

const text = { type: "string" } as const,
  flag = { type: "boolean" } as const;

/** CLI body: argv after the script -> exit code. */
export async function run(argv: readonly string[]): Promise<number> {
  let o: Options, all: boolean;
  try {
    const v = parseArgs({ args: [...argv], options: { "max-age": text, timeout: text, force: flag, "log-every": text, "all-accounts": flag, log: text, help: { ...flag, short: "h" } } }).values;
    if (v.help) {
      process.stdout.write(HELP);
      return 0;
    }
    const seconds = (name: "max-age" | "timeout" | "log-every", preset: number): number => {
      const n = v[name] === undefined ? preset : Number(v[name]);
      if (!(n >= 0)) throw new Error(`--${name} ${v[name]}: want seconds`);
      return n;
    };
    o = { force: v.force ?? false, maxAge: seconds("max-age", 300), timeout: seconds("timeout", 40), logEvery: seconds("log-every", 600), log: v.log ?? usageLog() };
    all = v["all-accounts"] ?? false;
  } catch (e) {
    process.stderr.write(`usage-refresh: ${reason(e)}\n`);
    return 2;
  }
  try {
    const { out, rc } = all ? await refreshAll(o) : { out: (await refresh(current(), o)).rd, rc: 0 };
    process.stdout.write(`${JSON.stringify(out)}\n`);
    return rc;
  } catch (e) {
    process.stderr.write(`usage-refresh: ${reason(e)}\n`);
    return 1;
  }
}
