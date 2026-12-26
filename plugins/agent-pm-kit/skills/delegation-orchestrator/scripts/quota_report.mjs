#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  HISTORY_TIMEOUT_S,
  LOCK_STALE_S,
  installReportPage,
  lockHeld,
  readDataGen,
  reportDataDir,
  reportDir,
  takeLock,
  writeHistoryFiles,
  writeLiveData
} from "../../../chunks/chunk-ZC3FY6BU.mjs";
import "../../../chunks/chunk-NH7TIE7J.mjs";
import "../../../chunks/chunk-JNAEC575.mjs";
import "../../../chunks/chunk-ZR7IVQEX.mjs";
import "../../../chunks/chunk-Y7BH2DLB.mjs";
import "../../../chunks/chunk-53HXQL6J.mjs";
import "../../../chunks/chunk-HTOEZQS4.mjs";
import "../../../chunks/chunk-56KC2CQC.mjs";
import "../../../chunks/chunk-22LCBJQ3.mjs";
import "../../../chunks/chunk-MG4MZYHI.mjs";
import "../../../chunks/chunk-3ZXMRORV.mjs";
import "../../../chunks/chunk-AE5DO5CI.mjs";
import {
  cmdArgv
} from "../../../chunks/chunk-E4ME4FE5.mjs";
import "../../../chunks/chunk-63NYQ3NN.mjs";
import "../../../chunks/chunk-IOKLVRTY.mjs";
import "../../../chunks/chunk-ZI2NHLBN.mjs";
import "../../../chunks/chunk-XAOGPZ3O.mjs";
import "../../../chunks/chunk-AHT3H2ZH.mjs";
import "../../../chunks/chunk-M77CHI25.mjs";
import "../../../chunks/chunk-RA4IEVDM.mjs";
import "../../../chunks/chunk-7J5FELLG.mjs";
import "../../../chunks/chunk-6A3Y65LM.mjs";
import "../../../chunks/chunk-GU7OSSWG.mjs";
import "../../../chunks/chunk-RQO7BFYG.mjs";
import "../../../chunks/chunk-QVB5OIDE.mjs";
import "../../../chunks/chunk-4QDT3O73.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import "../../../chunks/chunk-GZP7XJ4N.mjs";
import "../../../chunks/chunk-EYDZAYJN.mjs";
import "../../../chunks/chunk-NZAMWIVQ.mjs";
import "../../../chunks/chunk-MSMOFQSU.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/quota/report/cli.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
var LIVE_FRESH_S = 3 * 60;
var HISTORY_FRESH_S = 2 * 3600;
var LOCK_WAIT_POLL_MS = 200;
var HELP = `usage: quota_report [--refresh] [--open]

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
var OPTIONS = { open: { type: "boolean" }, refresh: { type: "boolean" }, help: { type: "boolean", short: "h" } };
async function openFile(file) {
  const [exe, ...args] = process.env.BROWSER ? [process.env.BROWSER] : process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"] : [process.platform === "darwin" ? "open" : "xdg-open"];
  const argv = cmdArgv(exe, [...args, file]);
  if (!argv) throw new Error(`${exe}: cannot pass it ${file}`);
  const child = spawn(argv[0], argv.slice(1), { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: exe.toLowerCase().endsWith(".cmd") });
  await new Promise((done, failed) => {
    child.once("spawn", done);
    child.once("error", failed);
  });
  child.unref();
}
function historyIsFresh(dataDir, now) {
  const gen = readDataGen(path.join(dataDir, "history.js"));
  return gen !== null && fs.existsSync(path.join(dataDir, "conv-recent.js")) && now - gen <= HISTORY_FRESH_S;
}
function liveIsFresh(dataDir, now) {
  const gen = readDataGen(path.join(dataDir, "live.js"));
  return gen !== null && now - gen <= LIVE_FRESH_S;
}
async function ensureHistory(dataDir, sampleDir, refresh, now) {
  if (!refresh && historyIsFresh(dataDir, now)) return false;
  fs.mkdirSync(sampleDir, { recursive: true });
  const lock = path.join(sampleDir, "history.lock"), staleS = Math.max(LOCK_STALE_S, HISTORY_TIMEOUT_S + 60), deadline = Date.now() + HISTORY_TIMEOUT_S * 1e3;
  for (; ; ) {
    const { held } = takeLock(lock, Date.now() / 1e3, ["history"], staleS);
    if (held) {
      try {
        if (!refresh && historyIsFresh(dataDir, Date.now() / 1e3)) return false;
        await writeHistoryFiles(Date.now() / 1e3, { dataDir });
        return true;
      } finally {
        fs.rmSync(lock, { force: true });
      }
    }
    while (lockHeld(lock, Date.now() / 1e3, staleS)) {
      if (Date.now() >= deadline) throw new Error("timed out waiting for history.lock");
      await delay(LOCK_WAIT_POLL_MS);
    }
    if (!refresh && historyIsFresh(dataDir, Date.now() / 1e3)) return false;
  }
}
async function main(argv) {
  const fail = (message, rc) => {
    process.stderr.write(`quota_report: ${message}
`);
    return rc;
  };
  let v;
  try {
    v = parseArgs({ args: [...argv], options: OPTIONS }).values;
  } catch (e) {
    return fail(e.message, 2);
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  let pageFile;
  try {
    pageFile = (await installReportPage({ reportDir: reportDir() })).file;
  } catch (e) {
    return fail(e.message, 1);
  }
  const now = Date.now() / 1e3, refresh = v.refresh ?? false, dataDir = reportDataDir(), sampleDir = path.join(stateRoot(), "cache", "quota-sample");
  try {
    const wroteHistory = await ensureHistory(dataDir, sampleDir, refresh, now);
    if (refresh || wroteHistory || !liveIsFresh(dataDir, Date.now() / 1e3)) {
      await writeLiveData(Date.now() / 1e3, { dataDir });
    }
  } catch (e) {
    return fail(e.message, 1);
  }
  process.stdout.write(`${pageFile}
`);
  if (v.open)
    try {
      await openFile(path.resolve(pageFile));
    } catch (e) {
      return fail(`--open: ${e.message}`, 1);
    }
  return 0;
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/quota_report.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=quota_report.mjs.map
