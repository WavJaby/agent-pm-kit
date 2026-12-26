// SPDX-License-Identifier: MIT
// CLI of the quota report: installs the built page, ensures live and history data files are fresh, prints the page path.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { stateRoot } from "../../paths.ts";
import { cmdArgv } from "../../which.ts";
import { HISTORY_TIMEOUT_S, LOCK_STALE_S, lockHeld, takeLock } from "../sample.ts";
import { writeHistoryFiles } from "./history-data.ts";
import { installReportPage, reportDir } from "./install.ts";
import { readDataGen, reportDataDir, writeLiveData } from "./live-data.ts";

export const LIVE_FRESH_S = 3 * 60;
export const HISTORY_FRESH_S = 2 * 3600;
const LOCK_WAIT_POLL_MS = 200;

const HELP = `usage: quota_report [--refresh] [--open]

Installs the quota report page into <state>/reports/quota/index.html (when its content differs), makes sure its data files are fresh, and prints the page path.
The page updates itself while it is open (the sample job refreshes live data every minute and history every hour).
When live data is older than 3 min, history is older than 2 h, or a file is missing, builds them now before printing the path.
Options:
  --refresh  rebuild history and live data now even when fresh
  --open     open the page in the default browser ($BROWSER when set)
Reads: <state>/{usage-log.jsonl,accounts.json,options.json,session-acct.jsonl,routing/log.jsonl,routing/fits.json}, <state>/quota-remote/<host>/, Claude transcripts, Codex rollouts, Antigravity conversations, project ledgers
Writes: <state>/reports/quota/{index.html,data/live.js,data/history.js,data/conv-recent.js,data/conv/YYYY-MM.js}
Default: mutating
`;

const OPTIONS = { open: { type: "boolean" }, refresh: { type: "boolean" }, help: { type: "boolean", short: "h" } } as const;

/** Starts $BROWSER, else the system's opener, on file; does not wait for it (a browser may stay in the foreground). Resolves once it runs, rejects when it cannot start. */
async function openFile(file: string): Promise<void> {
  const [exe, ...args]: string[] = process.env.BROWSER ? [process.env.BROWSER] : process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"] : [process.platform === "darwin" ? "open" : "xdg-open"];
  const argv = cmdArgv(exe!, [...args, file]);
  if (!argv) throw new Error(`${exe}: cannot pass it ${file}`);
  const child = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: exe!.toLowerCase().endsWith(".cmd") });
  await new Promise<void>((done, failed) => {
    child.once("spawn", done);
    child.once("error", failed);
  });
  child.unref();
}

function historyIsFresh(dataDir: string, now: number): boolean {
  const gen = readDataGen(path.join(dataDir, "history.js"));
  return gen !== null && fs.existsSync(path.join(dataDir, "conv-recent.js")) && now - gen <= HISTORY_FRESH_S;
}

function liveIsFresh(dataDir: string, now: number): boolean {
  const gen = readDataGen(path.join(dataDir, "live.js"));
  return gen !== null && now - gen <= LIVE_FRESH_S;
}

/** Builds history under the hourly job's history.lock, waiting if another build holds it. Returns true when this call wrote history. */
async function ensureHistory(dataDir: string, sampleDir: string, refresh: boolean, now: number): Promise<boolean> {
  if (!refresh && historyIsFresh(dataDir, now)) return false;
  fs.mkdirSync(sampleDir, { recursive: true });
  const lock = path.join(sampleDir, "history.lock"),
    staleS = Math.max(LOCK_STALE_S, HISTORY_TIMEOUT_S + 60),
    deadline = Date.now() + HISTORY_TIMEOUT_S * 1000;
  for (;;) {
    const { held } = takeLock(lock, Date.now() / 1000, ["history"], staleS);
    if (held) {
      try {
        if (!refresh && historyIsFresh(dataDir, Date.now() / 1000)) return false;
        await writeHistoryFiles(Date.now() / 1000, { dataDir });
        return true;
      } finally {
        fs.rmSync(lock, { force: true });
      }
    }
    while (lockHeld(lock, Date.now() / 1000, staleS)) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for history.lock");
      await delay(LOCK_WAIT_POLL_MS);
    }
    if (!refresh && historyIsFresh(dataDir, Date.now() / 1000)) return false;
  }
}

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const fail = (message: string, rc: number): number => {
    process.stderr.write(`quota_report: ${message}\n`);
    return rc;
  };
  let v;
  try {
    v = parseArgs({ args: [...argv], options: OPTIONS }).values;
  } catch (e) {
    return fail((e as Error).message, 2);
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }

  let pageFile: string;
  try {
    pageFile = (await installReportPage({ reportDir: reportDir() })).file;
  } catch (e) {
    return fail((e as Error).message, 1);
  }

  const now = Date.now() / 1000,
    refresh = v.refresh ?? false,
    dataDir = reportDataDir(),
    sampleDir = path.join(stateRoot(), "cache", "quota-sample");
  try {
    const wroteHistory = await ensureHistory(dataDir, sampleDir, refresh, now);
    if (refresh || wroteHistory || !liveIsFresh(dataDir, Date.now() / 1000)) {
      await writeLiveData(Date.now() / 1000, { dataDir });
    }
  } catch (e) {
    return fail((e as Error).message, 1);
  }

  process.stdout.write(`${pageFile}\n`);
  if (v.open)
    try {
      await openFile(path.resolve(pageFile));
    } catch (e) {
      return fail(`--open: ${(e as Error).message}`, 1);
    }
  return 0;
}
