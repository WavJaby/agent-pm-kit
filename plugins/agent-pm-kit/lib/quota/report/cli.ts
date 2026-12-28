// SPDX-License-Identifier: MIT
// CLI of the quota report: installs the built page, ensures live and history data files are fresh, prints the page path; --svg prints one chart from data/live.js alone.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { stateRoot } from "../../paths.ts";
import { replyLanguage } from "../../options.ts";
import { cmdArgv } from "../../which.ts";
import { HISTORY_TIMEOUT_S, LOCK_STALE_S, lockHeld, takeLock } from "../sample.ts";
import { BOARD_DEFAULT, DARK, LIGHT, boardSvg, fullSvg, type Ctx } from "./chart.ts";
import { writeHistoryFiles } from "./history-data.ts";
import { installReportPage, reportDir } from "./install.ts";
import { readDataGen, readLiveFile, reportDataDir, writeLiveData } from "./live-data.ts";
import { modelOf } from "./page/app/model.ts";
import { resolveLang, textsOf } from "./text.ts";

export const LIVE_FRESH_S = 3 * 60;
export const HISTORY_FRESH_S = 2 * 3600;
const LOCK_WAIT_POLL_MS = 200;

const HELP = `usage: quota_report [--refresh] [--open]
       quota_report --svg board|full [--size WxH] [--theme light|dark] [--lang TAG] [--account NAME]

Installs the quota report page into <state>/reports/quota/index.html (when its content differs), makes sure its data files are fresh, and prints the page path.
The page updates itself while it is open (the sample job refreshes live data every minute and history every hour).
When live data is older than 3 min, history is older than 2 h, or a file is missing, builds them now before printing the path.
Options:
  --refresh  rebuild history and live data now even when fresh
  --open     open the page in the default browser ($BROWSER when set)
  --svg L    print one chart as SVG on stdout and nothing else: board (one row per account, the course of one long window) or full (every account's 5 h and long window); reads data/live.js only, installs and refreshes nothing
  --size WxH board default 384x256 (at least 320x200); full default 960 wide, height from its content (at least 640 wide)
  --theme    light (default) or dark
  --lang     BCP-47 tag, en or zh-*; default the reply language
  --account  board: the account whose long window is the course; default the one that runs out first, else the lowest pace
Exit: 0 chart printed; 2 bad option; 1 no or unreadable data/live.js, unknown account, size too small. Stdout is empty unless 0.
Reads (--svg): <state>/reports/quota/data/live.js, <state>/options.json
Reads: <state>/{usage-log.jsonl,accounts.json,options.json,session-acct.jsonl,routing/log.jsonl,routing/fits.json}, <state>/quota-remote/<host>/, Claude transcripts, Codex rollouts, Antigravity conversations, project ledgers
Writes: <state>/reports/quota/{index.html,data/live.js,data/history.js,data/conv-recent.js,data/conv/YYYY-MM.js}
Default: mutating
`;

const OPTIONS = {
  open: { type: "boolean" },
  refresh: { type: "boolean" },
  svg: { type: "string" },
  size: { type: "string" },
  theme: { type: "string" },
  lang: { type: "string" },
  account: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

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

const fail = (message: string, rc: number): number => {
  process.stderr.write(`quota_report: ${message}\n`);
  return rc;
};

type SvgArgs = { layout: string; size?: string; theme?: string; lang?: string; account?: string };
const LANG_RE = /^(en|zh)(-|$)/i;

/** --svg: the chart on stdout from data/live.js alone. Arguments are checked before the file is read; any error leaves stdout empty. */
function svgCommand(a: SvgArgs): number {
  if (a.layout !== "board" && a.layout !== "full") return fail(`unknown layout "${a.layout}": board or full`, 2);
  const theme = a.theme ?? "light";
  if (theme !== "light" && theme !== "dark") return fail(`unknown theme "${theme}": light or dark`, 2);
  if (a.lang !== undefined && !LANG_RE.test(a.lang)) return fail(`unknown language "${a.lang}": en or zh-TW`, 2);
  if (a.account !== undefined && a.layout === "full") return fail("--account is for board", 2);
  let size: { w: number; h: number } | undefined;
  if (a.size !== undefined) {
    const m = /^(\d+)x(\d+)$/.exec(a.size);
    if (!m) return fail(`size "${a.size}": WxH, for example 384x256`, 2);
    size = { w: Number(m[1]), h: Number(m[2]) };
  }
  const now = Date.now() / 1000,
    lang = a.lang ?? replyLanguage(),
    ctx: Ctx = { loc: { lang: resolveLang(lang), now, list: textsOf(lang).list }, pal: theme === "dark" ? DARK : LIGHT };
  try {
    const model = modelOf(readLiveFile(path.join(reportDataDir(), "live.js")), now);
    const svg = a.layout === "board" ? boardSvg(ctx, model, size?.w ?? BOARD_DEFAULT.w, size?.h ?? BOARD_DEFAULT.h, a.account) : fullSvg(ctx, model, size?.w, size?.h);
    process.stdout.write(`${svg}\n`);
    return 0;
  } catch (e) {
    return fail((e as Error).message, 1);
  }
}

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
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
  if (v.svg !== undefined) {
    if (v.refresh || v.open) return fail("--svg only reads: --refresh and --open do not apply", 2);
    return svgCommand({ layout: v.svg, size: v.size, theme: v.theme, lang: v.lang, account: v.account });
  }
  if (v.size !== undefined || v.theme !== undefined || v.lang !== undefined || v.account !== undefined) return fail("--size, --theme, --lang and --account need --svg", 2);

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
