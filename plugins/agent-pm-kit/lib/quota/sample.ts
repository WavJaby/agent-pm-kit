// SPDX-License-Identifier: MIT
// The scheduled sample job (entry: scripts/quota_sample.mjs): runs each platform's sampler at its own cadence, starts the %/$ fit, then writes the policy ends a reading or the date brings into accounts.json.
// Each sampler is a child process with its own timeout: one that hangs or crashes never stops the others.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { stopBudget } from "../config-tool.ts";
import { effective, localDate, readJson } from "../config.ts";
import { startDetached } from "../detach-core.ts";
import { filesUnder } from "../files-under.ts";
import { alive, locked, writeFileAtomic } from "../lockfile.ts";
import { accountsFile, stateRoot, usageLog } from "../paths.ts";
import { antigravityDbs, antigravityUsageRoots } from "../platform/antigravity-usage.ts";
import { configDir as codexHome } from "../platform/codex.ts";
import { rollouts } from "../platform/codex-usage.ts";
import { PLUGIN_ROOT } from "../plugin-root.ts";
import { runToFiles } from "../run-tool-core.ts";
import { findExecutable } from "../which.ts";
import { bankRows, endAtEvenRate, endAtWindowReset, latest7d, logRows, nameOf, rowPlatform, stopEven, usageRoots, windowBound, type Platform, type Policies, type Sample } from "./lib.ts";
import { isObj } from "./parse.ts";
import { PARSER_VERSION, SWEEP_EVERY_S, sweep } from "./store.ts";
import { run as antigravity } from "./sample-antigravity.ts";
import { run as claude } from "./sample-claude.ts";
import { run as codex } from "./sample-codex.ts";
import { grokPath, run as grok } from "./sample-grok.ts";
import { writeHistoryFiles } from "./report/history-data.ts";
import { installReportPage } from "./report/install.ts";
import { readDataGen, reportDataDir, writeLiveData } from "./report/live-data.ts";

const SCRIPTS = path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts");
const ENTRY = path.join(SCRIPTS, "quota_sample.mjs");

/** Platform -> its sampler: run(argv) -> exit code. */
const RUNNERS: Readonly<Record<Platform, (argv: string[]) => Promise<number>>> = { claude, codex, antigravity, grok };
/** Command of a platform's sampler: this entry again, as a child. */
const command = (p: Platform, args: string[], log: string | null): string[] => [process.execPath, ENTRY, "--sampler", p, ...args, ...(log ? ["--log", log] : [])];

/** timeoutS = the sampler's own bound + start-up. on: absent = always; false = the platform is skipped. */
export type Sampler = { cadenceS: number; timeoutS: number; on?: () => boolean; argv: (log: string | null) => string[] };
export const SAMPLERS: Readonly<Record<Platform, Sampler>> = {
  // per-minute readings, to fit quota use against token counts; 40 s poll bound, accounts in parallel
  claude: { cadenceS: 60, timeoutS: 50, argv: (log) => command("claude", ["--force", "--log-every", "50", "--all-accounts"], log) },
  // account/rateLimits/read of the codex app-server (no model call), 20 s exchange bound; its request limit is unknown, 300 s is what other clients poll at. Only with the codex CLI: a Claude-only host gets no failure every 5 min
  codex: {
    cadenceS: 300,
    timeoutS: 30,
    on: () => {
      const { exe, shim } = findExecutable("codex", { toolsJson: true });
      return (exe ?? shim) !== null;
    },
    argv: (log) => command("codex", ["--write"], log),
  },
  // agy's /usage (slash command, 0 tokens, ~2 s), 40 s bound, opt-in. 60 readings per 5 h window suffice for the fit at a fifth of the starts of 60 s; cost: a reset shows up to 5 min late
  antigravity: { cadenceS: 300, timeoutS: 50, on: () => readJson(path.join(stateRoot(), "setup.json")).antigravity === true, argv: (log) => command("antigravity", ["--write"], log) },
  // grok usage --json (the CLI's own weekly pool reading, no model turn). Only with the grok CLI. Each run starts its background service (~5 s) and leaves an empty daemon-<pid>.sock.lock behind; one weekly window needs no denser readings
  grok: { cadenceS: 1800, timeoutS: 50, on: () => grokPath() !== null, argv: (log) => command("grok", ["--write"], log) },
};
export const DUE_SLACK_S = 15; // minute-trigger jitter: a row written 50-59 s ago at a 60 s cadence is due (the Claude sampler writes at --log-every 50)
export const LOCK_STALE_S = 600; // > the 3 min schedule limit: a lock this old belongs to a killed run even if its pid was reused
export const OVERRUN_KEEP = 100; // ~100 B a row; a run killed every minute fills it in 100 min, the newest rows hold the current streak
const FIT_REASON_CHARS = 200; // it lands in a one-line note in the PM's context
export const FIT_TIMEOUT_S = 340; // 2 x a cold fit (167 s, 7 GB of transcripts beside two other full parses): a timeout a cold run hits never writes fits.json. ! below LOCK_STALE_S, else a live fit loses its lock
const OUTDATED_FIT_RETRY_S = 3600; // a killed cold run resumes from the parses it stored
export const HISTORY_EVERY_S = 3600; // hourly detached history.js + conv*.js refresh
export const HISTORY_TIMEOUT_S = 340; // same cold full-parse budget as FIT_TIMEOUT_S; lock stale window outlives timeoutS
export const LIVE_SKIP_S = 45; // skip live.js when samplers already consumed most of the 60 s slot; next minute catches up

const HELP = `usage: quota_sample [--write] [--platform P]... [--log FILE] [--state-dir DIR]

Runs every platform's quota sampler that is due: one scheduled task for all platforms. Samples only; the verdict is quota_status.mjs.

Claude: every account, each ${SAMPLERS.claude.cadenceS} s (usage_refresh.mjs --all-accounts). Codex: each ${SAMPLERS.codex.cadenceS} s, only with \`codex\` installed; one login, its home $CODEX_HOME else ~/.codex. Antigravity: each ${SAMPLERS.antigravity.cadenceS} s, only when setup recorded your yes. Grok: each ${SAMPLERS.grok.cadenceS} s, only with \`grok\` installed (tools.json, PATH, ~/.grok/bin).
Rows -> <state>/usage-log.jsonl: t, used7, reset, used5, reset5, acct (12 hex of SHA-256 of the account uuid); codex, antigravity and grok rows add platform.
Due: now - max(newest row of the platform in the log, its last attempt) >= cadence - ${DUE_SLACK_S} s. The log survives a lost state file; the attempt keeps a failing sampler at its own cadence.
Due samplers run in parallel, each with its own timeout (its process tree is killed); one failure never stops the others. Only platform, exit code and last stderr line print: a sampler's stdout carries account keys. Exit 1 if any due sampler failed.
Overlap: a lock file holding the pid; a run that finds a live holder exits 0; a lock whose pid is gone, or older than ${LOCK_STALE_S} s, is taken over = that run was killed at the task limit or crashed -> one row in overruns.jsonl + a printed line.
Fit: \`quota_fit.mjs --write-fits\` is due every fit.refresh_h, and at once (retried hourly) when fits.json was made by another parser version; starts detached, one at a time and not beside the hourly history build, ${FIT_TIMEOUT_S} s limit, never in the exit code. Its result is fit.log; a failed one is shown by route.mjs rank, quota_status and the pace hook.
After any sampling, accounts.json is rewritten when an override ended at a budget's 7 d reset or at stop's even rate, and when a subscription's last day (\`config.mjs accounts NAME ends DATE\`) has passed: that budget goes to policy stop, once per date, with one printed line.
Once a day, after the samplers, it removes from <state>/cache/quota-report/ the parses of deleted transcripts, fits unused for 30 days, and the old cache.bin.
Scheduled each minute by tools/schedule.mjs: \`node <state>/launch.mjs sample --write\`, 3 min limit, only while the user is logged on (Linux: linger).

Options:
  --write          run the due samplers (default: print what is due, run nothing)
  --platform P     only this platform (repeatable): ${Object.keys(SAMPLERS).join(", ")}
  --log FILE       usage log the samplers append to and due is read from (default <state>/usage-log.jsonl)
  --state-dir DIR  lock, attempts, overruns.jsonl, fit.lock, fit.log, history.lock, history.log (default <state>/cache/quota-sample)
Internal: --sampler P ARGS = one platform's sampler, as its child process; --fit-job = the detached fit; --history-job = the detached history build; --write-history = run writeHistoryFiles once
Reads: the usage log, the state directory, <state>/{accounts,setup,tools}.json, <state>/routing/fits.json
Writes: with --write the above; default nothing
Default: dry-run
`;

const nowS = (): number => Date.now() / 1000;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const reason = (e: unknown): string => (e as Error)?.message ?? String(e);
const lastLine = (s: string): string => s.trim().split(/\r?\n/).at(-1)!;
type Say = (line: string) => void;

// ---- state: epoch s of each platform's last attempt and of the last fit start; ended = {budget: the end date it was stopped for}

export type FailedRun = { t: number; rc: number; msg: string };
type State = { fit?: number; history?: number; ended?: Record<string, string>; failed?: Record<string, FailedRun> } & Partial<Record<string, unknown>>;
const stateFile = (dir: string): string => path.join(dir, "state.json");
const writeJson = (file: string, v: object): void => writeFileAtomic(file, `${JSON.stringify(v, null, 2)}\n`);
const updateState = (dir: string, change: State): void => writeJson(stateFile(dir), { ...readJson(stateFile(dir)), ...change });
const time = (v: unknown): number => (isNum(v) ? v : 0);

/** Platform -> newest row time; the log is read back only until every platform is found. */
function newestRows(log: string, platforms: readonly string[]): Record<string, number> {
  const want = new Set(platforms),
    out: Record<string, number> = {};
  if (want.size)
    for (const r of logRows(log)) {
      const p = rowPlatform(r);
      if (want.delete(p)) out[p] = r.t;
      if (!want.size) break;
    }
  return out;
}

export type Due = { age: number | null; due: boolean };
/** last = newest row or attempt, 0 = never -> due. */
export const dueAt = (now: number, last: number, everyS: number): Due => (last ? { age: now - last, due: now - last >= everyS - DUE_SLACK_S } : { age: null, due: true });
const ageText = (age: number | null): string => (age === null ? "never" : `${age.toFixed(0)} s`);

// ---- lock

type Held = { pid?: unknown; t?: unknown; due?: unknown };
/** True when `file` holds a live pid younger than `staleS`. */
export function lockHeld(file: string, now: number, staleS = LOCK_STALE_S): boolean {
  if (!fs.existsSync(file)) return false;
  const rec: Held = readJson(file),
    pid = time(rec.pid);
  return pid > 0 && alive(pid) && now - time(rec.t) < staleS;
}
/** held = this process has the lock now. prev = the record of a stale lock it replaced (dead pid, or older than staleS): a run that never reached its end. due = what this run does, kept in the record. */
export function takeLock(file: string, now: number, due: readonly string[], staleS = LOCK_STALE_S): { held: boolean; prev: Held | null } {
  let prev: Held | null = null;
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, t: Math.trunc(now), due }), { flag: "wx" });
      return { held: true, prev };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const rec: Held = readJson(file),
      pid = time(rec.pid); // {} = half-written by a killed run
    if (pid > 0 && alive(pid) && now - time(rec.t) < staleS) return { held: false, prev: null };
    prev = rec;
    fs.rmSync(file, { force: true });
  }
  return { held: false, prev };
}

/** Appends the stale lock's run to overruns.jsonl (newest OVERRUN_KEEP rows) -> the one-line message. Never fails a sampling. */
export function recordOverrun(dir: string, prev: Held, now: number): string {
  const file = path.join(dir, "overruns.jsonl"),
    started = isNum(prev.t) ? prev.t : null,
    row = { t: Math.trunc(now), pid: prev.pid ?? null, started, due: prev.due ?? null };
  const msg = `previous run did not finish (pid ${row.pid}, started ${started ? `${(now - started).toFixed(0)} s ago` : "unknown"}, due ${JSON.stringify(row.due)}): killed at the task time limit or crashed`;
  try {
    const old = fs.existsSync(file)
      ? fs
          .readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .slice(-(OVERRUN_KEEP - 1))
      : [];
    fs.writeFileSync(file, [...old, JSON.stringify(row)].map((l) => `${l}\n`).join(""));
    return msg;
  } catch (e) {
    return `${msg}; overruns.jsonl not written: ${reason(e)}`;
  }
}

// ---- policy ends

/** Ends window-bound overrides with each budget's newest reading (lib.ts endAtWindowReset, endAtEvenRate) -> whether accounts.json changed. The log is read before the lock: the readings do not depend on the file. */
export function endWindowOverrides(log: string, now: number): boolean {
  const file = accountsFile(),
    entries: unknown = readJson(file).accounts,
    pending = isObj(entries) ? Object.keys(entries).filter((a) => windowBound(entries[a])) : [];
  const latest = latest7d(pending, null, log);
  if (!Object.keys(latest).length) return false;
  const bank = Object.fromEntries(
    Object.keys(latest)
      .filter((a) => stopEven(entries as Policies, a))
      .map((a) => [a, bankRows(latest[a]!.row as Sample, log)]),
  ); // a bank-derived reset moves the even share
  return locked(`${file}.lock`, () => {
    const obj = readJson(file);
    if (!isObj(obj.accounts)) return false;
    const pol = obj.accounts as Policies,
      reset = endAtWindowReset(pol, latest),
      even = endAtEvenRate(pol, latest, now, bank); // both run: each rule ends its own overrides
    if (reset || even) writeJson(file, obj);
    return reset || even;
  });
}

/** Budgets past their subscription's last day -> policy stop, one line each. Once per date: a policy the manager sets after that stays. A stop with an end is left alone until it ends. */
export function stopEnded(dir: string, now: number, out: Say): void {
  const entries: unknown = readJson(accountsFile()).accounts,
    today = localDate(now),
    done = readJson(stateFile(dir)).ended ?? {};
  for (const [budget, e] of Object.entries(isObj(entries) ? entries : {})) {
    const ends: unknown = isObj(e) ? e.ends : null;
    if (typeof ends !== "string" || ends >= today || done[budget] === ends || !stopBudget(budget, undefined, now)) continue;
    done[budget] = ends;
    updateState(dir, { ended: done });
    out(`accounts: ${nameOf(budget) ?? budget}: subscription ended ${ends} -> policy stop`);
  }
}

// ---- detached jobs (fit and hourly history)

const fitsFile = (): string => path.join(stateRoot(), "routing", "fits.json");
const startJob = (flag: "--fit-job" | "--history-job", dir: string): void => {
  startDetached(process.execPath, [ENTRY, flag, "--state-dir", path.resolve(dir)]);
};
const fitDetached = (dir: string): void => startJob("--fit-job", dir);
const historyDetached = (dir: string): void => startJob("--history-job", dir);

export type DetachedJobOptions = {
  name: string;
  argv: string[];
  now?: number;
  timeoutS: number;
  /** Another lock filename in `dir` whose live holder defers this job (e.g. fit.lock). */
  yieldTo?: string;
};

/** Runs one detached job under `<name>.lock` (stale window outlives `timeoutS`), records `<name>.log` `{t, rc, msg}`. Live holder or live `yieldTo` -> 0, nothing run. */
export async function detachedJob(dir: string, { name, argv, now = nowS(), timeoutS, yieldTo }: DetachedJobOptions): Promise<number> {
  fs.mkdirSync(dir, { recursive: true });
  const staleS = Math.max(LOCK_STALE_S, timeoutS + 60);
  if (yieldTo && lockHeld(path.join(dir, yieldTo), now, staleS)) return 0;
  const lock = path.join(dir, `${name}.lock`),
    { held, prev } = takeLock(lock, now, [name], staleS);
  if (!held) return 0;
  const msgs = prev ? [recordOverrun(dir, prev, now)] : [];
  try {
    const r = await runToFiles(argv, { timeoutMs: timeoutS * 1000 }),
      rc = r.status ?? 1,
      tail = lastLine(r.stderr);
    msgs.push(r.timedOut ? `timeout after ${timeoutS} s` : r.error ? `start failed: ${r.error}` : `rc ${rc}`);
    if (rc && tail) msgs.push(tail);
    writeJson(path.join(dir, `${name}.log`), { t: Math.trunc(now), rc, msg: msgs.join("; ").slice(0, FIT_REASON_CHARS) });
    return rc;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** One quota_fit --write-fits under fit.lock (a live holder -> 0, nothing run) and FIT_TIMEOUT_S; its result -> fit.log {t, rc, msg}, overwritten per run (reader: routing/accounts.ts fitNote). */
export async function fitJob(dir: string, { now = nowS(), argv = [process.execPath, path.join(SCRIPTS, "quota_fit.mjs"), "--write-fits"], timeoutS = FIT_TIMEOUT_S }: { now?: number; argv?: string[]; timeoutS?: number } = {}): Promise<number> {
  return detachedJob(dir, { name: "fit", argv, now, timeoutS });
}

/** One history/conv build under history.lock and HISTORY_TIMEOUT_S; skips while fit.lock is live; its result -> history.log {t, rc, msg}. */
export async function historyJob(dir: string, { now = nowS(), argv = [process.execPath, ENTRY, "--write-history"], timeoutS = HISTORY_TIMEOUT_S }: { now?: number; argv?: string[]; timeoutS?: number } = {}): Promise<number> {
  return detachedJob(dir, { name: "history", argv, now, timeoutS, yieldTo: "fit.lock" });
}

/** True when usage-log.jsonl or any platform transcript/rollout/DB moved after `since` (or never built). */
export async function sourcesMoved(since: number, logFile: string): Promise<boolean> {
  if (!since) return fs.existsSync(logFile);
  const logStat = fs.statSync(logFile, { throwIfNoEntry: false });
  if (logStat && logStat.mtimeMs / 1000 > since) return true;
  for (const { dir } of usageRoots()) {
    for (const s of await filesUnder(dir, (n) => n.endsWith(".jsonl"))) if (s.mtime > since) return true;
  }
  for (const s of await rollouts(codexHome())) if (s.mtime > since) return true;
  for (const d of antigravityDbs(antigravityUsageRoots())) if (d.mtime > since) return true;
  return false;
}

// ---- one pass

export type Pass = {
  platforms?: readonly string[];
  log?: string | null;
  dir: string;
  write: boolean;
  now?: number;
  out?: Say;
  samplers?: Readonly<Record<string, Sampler>>;
  startFit?: (dir: string) => void;
  startHistory?: (dir: string) => void;
  historyMoved?: (since: number, log: string) => Promise<boolean> | boolean;
  writeLive?: (now: number, log: string) => Promise<void>;
  elapsedS?: () => number;
};
/** One pass -> exit code. log null = the default one, passed to the samplers only when given. samplers, startFit, startHistory, historyMoved, writeLive, elapsedS: injected by tests. The fit, history and live.js are not in the exit code. */
export async function sample({
  platforms,
  log = null,
  dir,
  write,
  now = nowS(),
  out = (l) => {
    process.stdout.write(`${l}\n`);
  },
  samplers = SAMPLERS,
  startFit = fitDetached,
  startHistory = historyDetached,
  historyMoved = sourcesMoved,
  writeLive = async (t, logFile) => {
    await writeLiveData(t, { log: logFile });
  },
  elapsedS,
}: Pass): Promise<number> {
  const started = Date.now(),
    elapsed = elapsedS ?? (() => (Date.now() - started) / 1000);
  const wanted = platforms ?? Object.keys(samplers),
    on = wanted.filter((p) => samplers[p]!.on?.() ?? true),
    logFile = log ?? usageLog();
  for (const p of wanted) if (!on.includes(p)) out(`${p}: off (not installed, or no yes recorded by setup)`);
  const state: State = readJson(stateFile(dir)),
    newest = newestRows(logFile, on);
  const names = on.filter((p) => {
    const every = samplers[p]!.cadenceS,
      { age, due } = dueAt(now, Math.max(newest[p] ?? 0, time(state[p])), every);
    out(`${p}: ${due ? "due" : "not due"} (age ${ageText(age)}, cadence ${every} s)`);
    return due;
  });
  const refreshH: number = effective("delegation-orchestrator")["fit.refresh_h"],
    fits = readJson(fitsFile()),
    outdated = time(fits.written) > 0 && fits.parser !== PARSER_VERSION, // weights on the $ of another version: replaced now, a failed try repeated hourly, not after refreshH
    fit = outdated ? dueAt(now, time(state.fit), OUTDATED_FIT_RETRY_S) : dueAt(now, Math.max(time(state.fit), time(fits.written)), refreshH * 3600);
  out(`fit: ${fit.due ? "due" : "not due"} (age ${ageText(fit.age)}, ${outdated ? "fits.json of another version, retry 1 h" : `refresh ${refreshH} h`})`);
  const lastHistory = Math.max(time(state.history), readDataGen(path.join(reportDataDir(), "history.js")) ?? 0),
    hist = dueAt(now, lastHistory, HISTORY_EVERY_S);
  out(`history: ${hist.due ? "due" : "not due"} (age ${ageText(hist.age)}, refresh 1 h)`);
  if (!write) {
    out("dry-run: nothing run (add --write)");
    return 0;
  }
  fs.mkdirSync(dir, { recursive: true });
  let fitStarted = false;
  if (fit.due && lockHeld(path.join(dir, "history.lock"), now)) {
    out("fit: waits (history running)"); // both read every source: after a parser change they would do the same full parse side by side. Stays due: a later pass starts it
  } else if (fit.due && fs.existsSync(logFile)) {
    // a new host's first pass has no log: the fit would fail; the next pass starts it
    try {
      updateState(dir, { fit: Math.trunc(now) });
      startFit(dir);
      fitStarted = true;
      out("fit: started (detached)");
    } catch (e) {
      out(`fit: start failed: ${reason(e)}`);
    }
  }
  if (hist.due && fs.existsSync(logFile)) {
    if (fitStarted || lockHeld(path.join(dir, "fit.lock"), now)) {
      out("history: skipped (fit running)");
    } else if (await historyMoved(lastHistory, logFile)) {
      try {
        updateState(dir, { history: Math.trunc(now) });
        startHistory(dir);
        out("history: started (detached)");
      } catch (e) {
        out(`history: start failed: ${reason(e)}`);
      }
    } else {
      out("history: skipped (no source moved)");
    }
  }
  if (!names.length) return 0;
  const lock = path.join(dir, "lock"),
    { held, prev } = takeLock(lock, now, names);
  if (prev) out(recordOverrun(dir, prev, now));
  if (!held) {
    out("another run holds the lock: exit 0");
    return 0;
  }
  try {
    updateState(dir, Object.fromEntries(names.map((p) => [p, Math.trunc(now)]))); // before the run: one the task limit kills still counts as an attempt
    let rc = 0;
    const failed: Record<string, FailedRun> = {};
    const results = await Promise.all(names.map((p) => runToFiles(samplers[p]!.argv(log), { timeoutMs: samplers[p]!.timeoutS * 1000 })));
    for (const [i, r] of results.entries()) {
      const p = names[i]!,
        tail = lastLine(r.stderr),
        code = r.status ?? 1;
      const why = r.timedOut ? `timeout after ${samplers[p]!.timeoutS} s${tail ? `: ${tail}` : ""}` : r.error ? `start failed: ${r.error}` : tail;
      out(`${p}: rc ${code}${code && why ? ` (${why})` : ""}`);
      if (code) {
        rc = 1;
        failed[p] = { t: Math.trunc(now), rc: code, msg: (why || `rc ${code}`).slice(0, FIT_REASON_CHARS) };
      }
    }
    if (Object.keys(failed).length) {
      const cur = readJson(stateFile(dir));
      const prevFailed = isObj(cur.failed) ? (cur.failed as Record<string, FailedRun>) : {};
      updateState(dir, { failed: { ...prevFailed, ...failed } });
    }
    for (const [what, step] of [
      [
        "window-reset end",
        () => {
          if (endWindowOverrides(logFile, now)) out("accounts: 7d window reset -> ended overrides / reset-at written");
        },
      ],
      ["subscription end", () => stopEnded(dir, now, out)],
    ] as const) {
      try {
        step();
      } catch (e) {
        out(`accounts: ${what} not written: ${reason(e)}`);
        rc = 1;
      }
    }
    const spent = elapsed();
    if (spent > LIVE_SKIP_S) {
      out(`live: skipped (run took ${spent.toFixed(0)} s > ${LIVE_SKIP_S} s)`);
    } else {
      try {
        await writeLive(now + spent, logFile);
      } catch (e) {
        out(`live: not written: ${reason(e)}`);
      }
    }
    if (now - time(state.sweep) >= SWEEP_EVERY_S) {
      // recorded first: a sweep the task limit kills waits a day too
      updateState(dir, { sweep: Math.trunc(now) });
      const n = sweep(now);
      if (n) out(`cache: ${n} unused file(s) removed`);
    }
    return rc;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  if (argv[0] === "--sampler") {
    const runner = RUNNERS[argv[1] as Platform];
    return runner ? runner(argv.slice(2)) : 2;
  }
  let v;
  try {
    v = parseArgs({
      args: [...argv],
      options: { write: { type: "boolean" }, platform: { type: "string", multiple: true }, log: { type: "string" }, "state-dir": { type: "string" }, "fit-job": { type: "boolean" }, "history-job": { type: "boolean" }, "write-history": { type: "boolean" }, help: { type: "boolean", short: "h" } },
    }).values;
    const unknown = (v.platform ?? []).filter((p) => !Object.hasOwn(SAMPLERS, p));
    if (unknown.length) throw new Error(`unknown platform ${unknown.join(", ")}; known: ${Object.keys(SAMPLERS).join(", ")}`);
  } catch (e) {
    process.stderr.write(`quota_sample: ${reason(e)}\n`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const dir = v["state-dir"] ?? path.join(stateRoot(), "cache", "quota-sample");
  if (v["fit-job"]) {
    await fitJob(dir);
    return 0;
  } // fit.log tells a failure; a non-zero exit would add a hook-errors row for the same one
  if (v["history-job"]) {
    await historyJob(dir);
    return 0;
  }
  if (v["write-history"]) {
    try {
      await installReportPage();
    } catch (e) {
      process.stdout.write(`page: not installed: ${reason(e)}\n`);
    }
    await writeHistoryFiles(nowS(), {
      out: (l) => {
        process.stdout.write(`${l}\n`);
      },
    });
    return 0;
  }
  return sample({ ...(v.platform ? { platforms: v.platform } : {}), log: v.log ?? null, dir, write: v.write ?? false });
}
