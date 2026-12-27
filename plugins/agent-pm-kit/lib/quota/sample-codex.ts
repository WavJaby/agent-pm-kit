// SPDX-License-Identifier: MIT
// quota_codex_sample: one Codex quota reading -> one usage-log row, through `codex app-server` (stdio JSON-RPC under the Codex sign-in, no model call). A failed read writes nothing; no passive fallback.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { parseArgs } from "node:util";
import { linesBackward } from "../lines-backward.ts";
import { usageLog } from "../paths.ts";
import { CODEX_ACCT, configDir } from "../platform/codex.ts";
import { CODEX_LIMIT_ID, readingOf, readingWindows, rollouts, type Reading, type Windows } from "../platform/codex-usage.ts";
import { killProcessTree } from "../run-tool-core.ts";
import { cmdArgv, findExecutable } from "../which.ts";
import { appendLocked } from "./lib.ts";
import { isObj, parseJson } from "./parse.ts";

const EXCHANGE_S = 20; // whole app-server exchange, spawn to reply (~0.7 s measured); the sample job's own bound for this sampler (30 s) sits above it
const ID_INIT = 1,
  ID_READ = 2; // JSON-RPC request ids
const NO_PLAN = "unknown"; // planType of a plan Codex cannot name

/** A failed live read; the message is the one stderr line of the run. */
class ReadError extends Error {}

/** Usage-log row of one reading. A window the reading lacks is marked (no5h: true when no 5 h slot exists); an expired window is null. win7 is stored only when the long window is not 7 d. */
function codexRow(t: number, windows: Windows, now: number, plan?: unknown): Record<string, unknown> {
  const row: Record<string, unknown> = { t: Math.trunc(t), platform: "codex", acct: CODEX_ACCT, read_t: Math.trunc(t) };
  if ("5h" in windows) {
    const [used, reset] = windows["5h"]!,
      open = reset !== null && reset > now;
    row.used5 = open ? used : null;
    row.reset5 = open ? reset : null;
  } else row.no5h = true;
  const [used7, reset7] = windows["7d"] ?? [null, null],
    open7 = reset7 !== null && reset7 > now;
  row.used7 = open7 ? used7 : null;
  row.reset = open7 ? reset7 : null;
  if (windows.win7 != null) row.win7 = windows.win7;
  if (typeof plan === "string" && plan && plan !== NO_PLAN) row.plan = plan;
  return row;
}

/** Sorted expiries (epoch s) of the available, unexpired full resets (weekly + 5 h); null when the reply has no readable list. credits null with availableCount 0 = none held. */
function bankedOf(result: any, now: number): number[] | null {
  const held = result?.rateLimitResetCredits;
  if (!isObj(held)) return null;
  if (held.credits == null) return held.availableCount === 0 ? [] : null;
  if (!Array.isArray(held.credits)) return null;
  return held.credits
    .filter((c) => isObj(c) && c.status === "available" && c.resetType === "codexRateLimits" && typeof c.expiresAt === "number" && c.expiresAt > now)
    .map((c) => Math.trunc(c.expiresAt))
    .sort((a, b) => a - b);
}

/** The codex limit of an account/rateLimits/read result: its own bucket, else the single-bucket view when that is codex. Another limit id is another meter. */
function snapshotOf(result: any): Record<string, any> | null {
  const own = result?.rateLimitsByLimitId?.[CODEX_LIMIT_ID],
    single = result?.rateLimits;
  const snap = own ?? (single?.limitId === CODEX_LIMIT_ID ? single : null);
  return isObj(snap) ? snap : null;
}

/** Same windows as a rollout's, under other field names: renamed, so one map from duration to quota serves both. */
function windowsOf(snap: Record<string, any>): Windows {
  const slot = (w: any) => (isObj(w) ? { window_minutes: w.windowDurationMins, used_percent: w.usedPercent, resets_at: w.resetsAt } : null);
  return readingWindows({ primary: slot(snap.primary), secondary: slot(snap.secondary) });
}

/** Result of account/rateLimits/read: initialize, initialized, read. The child gets CODEX_HOME = root and is always ended, at the latest after boundS. */
function exchange(root: string, boundS: number): Promise<unknown> {
  const { exe, shim } = findExecutable("codex", { toolsJson: true }),
    file = exe ?? shim;
  if (!file) throw new ReadError("codex not found on PATH");
  const argv = cmdArgv(file, ["app-server"]);
  if (!argv) throw new ReadError(`cannot start ${file}: a quote or % in its path`);
  return new Promise((resolve, reject) => {
    const notStarted = (e: unknown): ReadError => new ReadError(`cannot start ${file}: ${(e as Error).message}`);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(argv[0]!, argv.slice(1), { env: { ...process.env, CODEX_HOME: root }, windowsHide: true, detached: process.platform !== "win32", windowsVerbatimArguments: argv[0] !== file });
    } catch (e) {
      return reject(notStarted(e));
    } // Windows: a file that is no program throws here, a missing one emits error
    let wanted = ID_INIT,
      rest = "",
      errors = "",
      settled = false;
    const settle = (end: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) killProcessTree(child.pid);
      end();
    };
    const fail = (why: string | ReadError): void => settle(() => reject(typeof why === "string" ? new ReadError(why) : why));
    const send = (message: object): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const timer = setTimeout(() => fail(`timeout: no reply to request ${wanted} within ${boundS} s`), boundS * 1000);
    child.on("error", (e) => fail(notStarted(e)));
    child.stdin.on("error", () => {}); // the app-server is gone: its close below says so, with its last stderr line
    child.on("close", () => {
      const last = errors.trim().split(/\r?\n/).at(-1);
      fail(`app-server exited before replying${last ? `: ${last}` : ""}`);
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      errors = (errors + d).slice(-4096);
    }); // only the last line is shown
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      const lines = (rest + d).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const msg = parseJson(line);
        if (!isObj(msg) || "method" in msg || msg.id !== wanted) continue; // a notification, or no reply to this request
        if ("error" in msg) return fail(`error reply to request ${wanted}: ${msg.error?.message ?? JSON.stringify(msg.error)}`);
        if (wanted === ID_READ) return settle(() => resolve(msg.result));
        wanted = ID_READ;
        send({ method: "initialized" });
        send({ id: ID_READ, method: "account/rateLimits/read", params: {} }); // no exclusion of the credit details: bankedOf reads their expiries
      }
    });
    send({ id: ID_INIT, method: "initialize", params: { clientInfo: { name: "quota-sample", version: "1" } } });
  });
}

/** Row of one live read, timed after the reply. */
async function liveRow(root: string, boundS: number): Promise<Record<string, unknown>> {
  const result = await exchange(root, boundS),
    now = Date.now() / 1000,
    snap = snapshotOf(result);
  if (!snap) throw new ReadError("reply has no codex limit (rateLimitsByLimitId.codex, or rateLimits with limitId codex)");
  const windows = windowsOf(snap),
    banked = bankedOf(result, now);
  if (!windows["5h"] && !windows["7d"]) throw new ReadError("codex limit has no 5h or long window");
  const row = codexRow(now, windows, now, snap.planType);
  return banked ? { ...row, banked, banked_at: row.read_t } : row;
}

/** One row per change of reading over all plain rollouts, in time order. File order is not time order: concurrent sessions interleave, so the readings are merged and sorted first. */
async function backfillRows(root: string): Promise<Record<string, unknown>[]> {
  const all: Reading[] = [];
  for (const { file } of await rollouts(root)) {
    const own: Reading[] = [];
    for (const { line } of linesBackward(file)) {
      const r = line.includes('"rate_limits"') ? readingOf(parseJson(line)) : null;
      if (r) own.push(r);
    }
    for (const r of own.reverse()) all.push(r);
  }
  const key = ({ windows, plan }: Reading): string => JSON.stringify([windows["5h"], windows["7d"], windows.win7 ?? null, plan ?? null]);
  return all
    .sort((a, b) => a.t - b.t)
    .filter((r, i) => i === 0 || key(r) !== key(all[i - 1]!))
    .map((r) => codexRow(r.t, r.windows, r.t, r.plan));
}

const HELP = `usage: quota_codex_sample [--write] [--log PATH] [--root DIR]
       quota_codex_sample --backfill --log PATH [--write] [--root DIR]

Appends one Codex quota reading to the usage log as a codex row.
One live read of account/rateLimits/read through \`codex app-server\`; it makes no model call and never uses a banked reset. A failed read writes no row, prints one stderr line and exits 1.
Row: t = read_t = time of the reply, used5, reset5 (or no5h: true when the plan has no 5 h window), used7, reset (null = window not read or over), win7 (long window s, omitted for 7 d), plan = the plan Codex reports, banked = expiry times of the full resets held, banked_at.
Options:
  --write      append the row(s); without it they are printed only
  --log PATH   usage log to append to (default: <state>/usage-log.jsonl)
  --root DIR   Codex home: its sign-in for the live read, its rollouts for --backfill (default: $CODEX_HOME, else ~/.codex)
  --backfill   instead of a live read: one row per change of reading in every plain rollout, at that reading's time. Needs --log: a backfill never targets the default log
Reads: codex app-server (network, through the Codex sign-in); --backfill: <root>/{sessions,archived_sessions}/**/rollout-*.jsonl
Writes: with --write, the usage log
Default: dry-run
`;
const OPTIONS = { backfill: { type: "boolean" }, write: { type: "boolean" }, log: { type: "string" }, root: { type: "string" }, help: { type: "boolean", short: "h" } } as const;

/** Command line -> exit code: 0, 1 = no reading or row not written, 2 = usage. boundS: test seam. */
export async function run(argv: string[], { boundS = EXCHANGE_S }: { boundS?: number } = {}): Promise<number> {
  const say = (line: string): void => {
      process.stdout.write(`${line}\n`);
    },
    complain = (line: string): void => {
      process.stderr.write(`${line}\n`);
    };
  let v;
  try {
    v = parseArgs({ args: argv, options: OPTIONS }).values;
    if (v.backfill && !v.log) throw new Error("--backfill needs --log PATH (a backfill never writes the default log)");
  } catch (e) {
    complain(`quota_codex_sample: ${(e as Error).message}`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const root = v.root ?? configDir(),
    log = v.log ?? usageLog();
  let rows: Record<string, unknown>[];
  if (v.backfill) {
    rows = await backfillRows(root);
    if (!rows.length) {
      complain(`no codex readings under ${root}`);
      return 1;
    }
    const utc = (row: Record<string, unknown>): string => new Date(Number(row.t) * 1000).toISOString().replace(".000Z", "+00:00");
    say(`${rows.length} rows, ${utc(rows[0]!)} .. ${utc(rows.at(-1)!)}; first: ${JSON.stringify(rows[0])}`);
  } else {
    try {
      rows = [await liveRow(root, boundS)];
    } catch (e) {
      if (!(e instanceof ReadError)) throw e;
      complain(`codex read failed: ${e.message}`);
      return 1;
    }
    say(JSON.stringify(rows[0]));
  }
  if (!v.write) {
    say("dry-run: nothing written (add --write)");
    return 0;
  }
  try {
    appendLocked(log, rows);
  } catch (e) {
    complain(`codex rows not written: ${(e as Error).message}`);
    return 1;
  }
  say(`appended ${rows.length} row(s) to ${log}`);
  return 0;
}
