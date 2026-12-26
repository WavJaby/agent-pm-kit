#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  SIMPLE_ICONS_VERSION,
  fetchIcons,
  reportHtml,
  textsOf,
  when
} from "../../../chunks/chunk-KLCW4ZKU.mjs";
import {
  replyLanguage
} from "../../../chunks/chunk-Y7BH2DLB.mjs";
import "../../../chunks/chunk-LGT6IOU6.mjs";
import {
  POOL_DEFAULTS,
  loadRun
} from "../../../chunks/chunk-DOMKS5HW.mjs";
import {
  cmdArgv
} from "../../../chunks/chunk-E4ME4FE5.mjs";
import "../../../chunks/chunk-GJKXQI6D.mjs";
import {
  RATE_S
} from "../../../chunks/chunk-HGRCO6YZ.mjs";
import "../../../chunks/chunk-6X2TY3PW.mjs";
import "../../../chunks/chunk-GU7OSSWG.mjs";
import {
  parseSince
} from "../../../chunks/chunk-BNF2776E.mjs";
import "../../../chunks/chunk-I3RYAIOW.mjs";
import "../../../chunks/chunk-XSZ73KCW.mjs";
import "../../../chunks/chunk-ENPIDIIG.mjs";
import "../../../chunks/chunk-G4PVGOS6.mjs";
import "../../../chunks/chunk-NZAMWIVQ.mjs";
import "../../../chunks/chunk-MSMOFQSU.mjs";
import "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  docsPaths,
  projectRoot,
  stateRoot,
  usageLog
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/quota/report/cli.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var TOP = 15;
var WINDOWS = POOL_DEFAULTS.windows;
var HELP = `usage: quota_report [--since T] [--out PATH] [--lang TAG] [--open] [--window5 S] [--window7 S] [--rate5 S] [--rate7 S] [--top N] [--ledger PATH]
       quota_report --fetch-icons

Writes one self-contained HTML page (no network at view time) and prints its path: a tab for All, one per Claude plan (accounts.json "plan", else the tier the CLI recorded), one for Codex, one for Antigravity, each with the same sections; what a tab cannot compute, or has too little data for, says so in place.
Each account is its own series; spend goes to the account of its session. A flagged "other client" interval compares an account's rise with that account's own spend.
A change of a plan's limits is found in the log: older history is scaled to it, the weights are those of today.
Options:
  --since T      epoch seconds, or an ISO date or datetime in local time (default: each plan's first 5 h reading)
  --out PATH     the page file, overwritten (default <state>/reports/quota-<date>.html)
  --lang TAG     page language, BCP-47: zh* -> Traditional Chinese, else English; a code without its own table is named on the page (default: reply_language in <state>/options.json, else English)
  --open         open the page in the default browser ($BROWSER when set)
  --fetch-icons  download the platform marks from Simple Icons ${SIMPLE_ICONS_VERSION} (cdn.jsdelivr.net) into <state>/icons/, print each saved or missing mark, write no page; the only network access of this tool
  --window5 S    interval seconds of the 5 h fits (default ${WINDOWS["5h"]})
  --window7 S    interval seconds of the 7 d fits (default ${WINDOWS["7d"]}; 1 % of 7 d is about 8 x 1 % of 5 h, so longer)
  --rate5 S      seconds a 5 h forecast looks back for its burn rate (default ${RATE_S["5h"]})
  --rate7 S      the same for 7 d (default ${RATE_S["7d"]})
  --top N        conversations shown before the rest folds into one bar (default ${TOP})
  --ledger PATH  dispatch ledger of the dispatch section (default: docs/.agent/.ledger.jsonl of the working directory's project; none: the section says so)
Reads: <state>/{usage-log.jsonl,accounts.json,options.json,session-acct.jsonl}, <state>/icons/*.svg, <state>/quota-remote/<host>/, <config dir>/{projects/**/*.jsonl,history.jsonl}, Codex rollouts, T3 turns, the ledger
Writes: the page; the parses and fits in the store <state>/cache/quota-report/v3; --fetch-icons: <state>/icons/<mark>.svg
Default: mutating
`;
var text = { type: "string" };
var flag = { type: "boolean" };
var OPTIONS = { since: text, out: text, lang: text, open: flag, "fetch-icons": flag, window5: text, window7: text, rate5: text, rate7: text, top: text, ledger: text, help: { ...flag, short: "h" } };
function ledgerHere() {
  const root = projectRoot(process.cwd()), ledger = root === null ? null : docsPaths(root).ledger;
  return ledger !== null && fs.existsSync(ledger) ? ledger : null;
}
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
async function main(argv) {
  const fail = (message, rc) => {
    process.stderr.write(`quota_report: ${message}
`);
    return rc;
  };
  let v, since, windows, rates, top;
  try {
    v = parseArgs({ args: [...argv], options: OPTIONS }).values;
    const given = v, count = (name, preset) => {
      const n = Number(given[name] ?? preset);
      if (!Number.isInteger(n) || n <= 0) throw new Error(`--${name} ${given[name]}: want a whole number above 0`);
      return n;
    };
    since = v.since ? parseSince(v.since) : null;
    windows = { "5h": count("window5", WINDOWS["5h"]), "7d": count("window7", WINDOWS["7d"]) };
    rates = { "5h": count("rate5", RATE_S["5h"]), "7d": count("rate7", RATE_S["7d"]) };
    top = count("top", TOP);
  } catch (e) {
    return fail(e.message, 2);
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (v["fetch-icons"]) {
    for (const l of (await fetchIcons()).lines) process.stdout.write(`${l}
`);
    return 0;
  }
  if (!fs.existsSync(usageLog())) return fail(`no usage log at ${usageLog()}: the sampler has not run yet (tools/schedule.mjs install --job sample starts it)`, 1);
  const now = Date.now() / 1e3, pools = await loadRun({ ...POOL_DEFAULTS, since, windows, rates }, now);
  const page = reportHtml(textsOf(v.lang ?? replyLanguage()), pools, { now, ledger: v.ledger ?? ledgerHere(), top, rates });
  if (page === null) return fail("no reading or record since --since: nothing written", 1);
  const out = v.out || path.join(stateRoot(), "reports", `quota-${when(now, "d")}.html`);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, page);
  process.stdout.write(`${out}
`);
  if (v.open)
    try {
      await openFile(path.resolve(out));
    } catch (e) {
      return fail(`--open: ${e.message}`, 1);
    }
  return 0;
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/quota_report.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=quota_report.mjs.map
