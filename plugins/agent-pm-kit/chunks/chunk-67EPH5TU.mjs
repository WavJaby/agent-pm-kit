import {
  cmdArgv,
  findExecutable
} from "./chunk-E4ME4FE5.mjs";
import {
  CODEX_LIMIT_ID,
  appendLocked,
  isObj,
  parseJson,
  readingOf,
  readingWindows,
  rollouts
} from "./chunk-USEWJK33.mjs";
import {
  killProcessTree
} from "./chunk-GZP7XJ4N.mjs";
import {
  CODEX_ACCT,
  configDir3 as configDir,
  linesBackward
} from "./chunk-ODCB5EOM.mjs";
import {
  usageLog
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/sample-codex.ts
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
var EXCHANGE_S = 20;
var ID_INIT = 1;
var ID_READ = 2;
var NO_PLAN = "unknown";
var ReadError = class extends Error {
};
function codexRow(t, windows, now, plan) {
  const row = { t: Math.trunc(t), platform: "codex", acct: CODEX_ACCT, read_t: Math.trunc(t) };
  if ("5h" in windows) {
    const [used, reset] = windows["5h"], open = reset !== null && reset > now;
    row.used5 = open ? used : null;
    row.reset5 = open ? reset : null;
  } else row.no5h = true;
  const [used7, reset7] = windows["7d"] ?? [null, null], open7 = reset7 !== null && reset7 > now;
  row.used7 = open7 ? used7 : null;
  row.reset = open7 ? reset7 : null;
  if (windows.win7 != null) row.win7 = windows.win7;
  if (typeof plan === "string" && plan && plan !== NO_PLAN) row.plan = plan;
  return row;
}
function bankedOf(result, now) {
  const held = result?.rateLimitResetCredits;
  if (!isObj(held)) return null;
  if (held.credits == null) return held.availableCount === 0 ? [] : null;
  if (!Array.isArray(held.credits)) return null;
  return held.credits.filter((c) => isObj(c) && c.status === "available" && c.resetType === "codexRateLimits" && typeof c.expiresAt === "number" && c.expiresAt > now).map((c) => Math.trunc(c.expiresAt)).sort((a, b) => a - b);
}
function snapshotOf(result) {
  const own = result?.rateLimitsByLimitId?.[CODEX_LIMIT_ID], single = result?.rateLimits;
  const snap = own ?? (single?.limitId === CODEX_LIMIT_ID ? single : null);
  return isObj(snap) ? snap : null;
}
function windowsOf(snap) {
  const slot = (w) => isObj(w) ? { window_minutes: w.windowDurationMins, used_percent: w.usedPercent, resets_at: w.resetsAt } : null;
  return readingWindows({ primary: slot(snap.primary), secondary: slot(snap.secondary) });
}
function exchange(root, boundS) {
  const { exe, shim } = findExecutable("codex", { toolsJson: true }), file = exe ?? shim;
  if (!file) throw new ReadError("codex not found on PATH");
  const argv = cmdArgv(file, ["app-server"]);
  if (!argv) throw new ReadError(`cannot start ${file}: a quote or % in its path`);
  return new Promise((resolve, reject) => {
    const notStarted = (e) => new ReadError(`cannot start ${file}: ${e.message}`);
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { env: { ...process.env, CODEX_HOME: root }, windowsHide: true, detached: process.platform !== "win32", windowsVerbatimArguments: argv[0] !== file });
    } catch (e) {
      return reject(notStarted(e));
    }
    let wanted = ID_INIT, rest = "", errors = "", settled = false;
    const settle = (end) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid !== void 0 && child.exitCode === null && child.signalCode === null) killProcessTree(child.pid);
      end();
    };
    const fail = (why) => settle(() => reject(typeof why === "string" ? new ReadError(why) : why));
    const send = (message) => {
      child.stdin.write(`${JSON.stringify(message)}
`);
    };
    const timer = setTimeout(() => fail(`timeout: no reply to request ${wanted} within ${boundS} s`), boundS * 1e3);
    child.on("error", (e) => fail(notStarted(e)));
    child.stdin.on("error", () => {
    });
    child.on("close", () => {
      const last = errors.trim().split(/\r?\n/).at(-1);
      fail(`app-server exited before replying${last ? `: ${last}` : ""}`);
    });
    child.stderr.setEncoding("utf8").on("data", (d) => {
      errors = (errors + d).slice(-4096);
    });
    child.stdout.setEncoding("utf8").on("data", (d) => {
      const lines = (rest + d).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        const msg = parseJson(line);
        if (!isObj(msg) || "method" in msg || msg.id !== wanted) continue;
        if ("error" in msg) return fail(`error reply to request ${wanted}: ${msg.error?.message ?? JSON.stringify(msg.error)}`);
        if (wanted === ID_READ) return settle(() => resolve(msg.result));
        wanted = ID_READ;
        send({ method: "initialized" });
        send({ id: ID_READ, method: "account/rateLimits/read", params: {} });
      }
    });
    send({ id: ID_INIT, method: "initialize", params: { clientInfo: { name: "quota-sample", version: "1" } } });
  });
}
async function liveRow(root, boundS) {
  const result = await exchange(root, boundS), now = Date.now() / 1e3, snap = snapshotOf(result);
  if (!snap) throw new ReadError("reply has no codex limit (rateLimitsByLimitId.codex, or rateLimits with limitId codex)");
  const windows = windowsOf(snap), banked = bankedOf(result, now);
  if (!windows["5h"] && !windows["7d"]) throw new ReadError("codex limit has no 5h or long window");
  const row = codexRow(now, windows, now, snap.planType);
  return banked ? { ...row, banked, banked_at: row.read_t } : row;
}
async function backfillRows(root) {
  const all = [];
  for (const { file } of await rollouts(root)) {
    const own = [];
    for (const { line } of linesBackward(file)) {
      const r = line.includes('"rate_limits"') ? readingOf(parseJson(line)) : null;
      if (r) own.push(r);
    }
    for (const r of own.reverse()) all.push(r);
  }
  const key = ({ windows, plan }) => JSON.stringify([windows["5h"], windows["7d"], windows.win7 ?? null, plan ?? null]);
  return all.sort((a, b) => a.t - b.t).filter((r, i) => i === 0 || key(r) !== key(all[i - 1])).map((r) => codexRow(r.t, r.windows, r.t, r.plan));
}
var HELP = `usage: quota_codex_sample [--write] [--log PATH] [--root DIR]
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
var OPTIONS = { backfill: { type: "boolean" }, write: { type: "boolean" }, log: { type: "string" }, root: { type: "string" }, help: { type: "boolean", short: "h" } };
async function run(argv, { boundS = EXCHANGE_S } = {}) {
  const say = (line) => {
    process.stdout.write(`${line}
`);
  }, complain = (line) => {
    process.stderr.write(`${line}
`);
  };
  let v;
  try {
    v = parseArgs({ args: argv, options: OPTIONS }).values;
    if (v.backfill && !v.log) throw new Error("--backfill needs --log PATH (a backfill never writes the default log)");
  } catch (e) {
    complain(`quota_codex_sample: ${e.message}`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const root = v.root ?? configDir(), log = v.log ?? usageLog();
  let rows;
  if (v.backfill) {
    rows = await backfillRows(root);
    if (!rows.length) {
      complain(`no codex readings under ${root}`);
      return 1;
    }
    const utc = (row) => new Date(Number(row.t) * 1e3).toISOString().replace(".000Z", "+00:00");
    say(`${rows.length} rows, ${utc(rows[0])} .. ${utc(rows.at(-1))}; first: ${JSON.stringify(rows[0])}`);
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
    complain(`codex rows not written: ${e.message}`);
    return 1;
  }
  say(`appended ${rows.length} row(s) to ${log}`);
  return 0;
}

export {
  run
};
//# sourceMappingURL=chunk-67EPH5TU.mjs.map
