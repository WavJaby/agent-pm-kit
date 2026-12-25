#!/usr/bin/env node
import "../../../chunks/chunk-JLRO7XXL.mjs";
import {
  run as run3
} from "../../../chunks/chunk-NNLIULLH.mjs";
import {
  stopBudget
} from "../../../chunks/chunk-4WNXIOV4.mjs";
import "../../../chunks/chunk-ZR7IVQEX.mjs";
import {
  run
} from "../../../chunks/chunk-EUX2OTDA.mjs";
import "../../../chunks/chunk-6YIDJLMR.mjs";
import "../../../chunks/chunk-BTXEOZ35.mjs";
import "../../../chunks/chunk-HK35D4SH.mjs";
import "../../../chunks/chunk-EMJHFLCR.mjs";
import {
  run as run2
} from "../../../chunks/chunk-A3I4RMYU.mjs";
import {
  findExecutable
} from "../../../chunks/chunk-E4ME4FE5.mjs";
import "../../../chunks/chunk-LO4AW6KX.mjs";
import "../../../chunks/chunk-TVPWLB7Q.mjs";
import {
  startDetached
} from "../../../chunks/chunk-XAOGPZ3O.mjs";
import {
  SWEEP_EVERY_S,
  bankRows,
  endAtEvenRate,
  endAtWindowReset,
  isObj,
  latest7d,
  logRows,
  nameOf,
  rowPlatform,
  stopEven,
  sweep,
  windowBound
} from "../../../chunks/chunk-SYH6ITXW.mjs";
import {
  effective,
  localDate,
  readJson
} from "../../../chunks/chunk-7AJ4MZHJ.mjs";
import "../../../chunks/chunk-BAMRVMWH.mjs";
import {
  alive,
  locked,
  writeFileAtomic
} from "../../../chunks/chunk-ENPIDIIG.mjs";
import {
  runToFiles
} from "../../../chunks/chunk-GZP7XJ4N.mjs";
import "../../../chunks/chunk-2QVKKKRZ.mjs";
import "../../../chunks/chunk-6RCMHGIC.mjs";
import "../../../chunks/chunk-MSMOFQSU.mjs";
import {
  PLUGIN_ROOT
} from "../../../chunks/chunk-5IZVCS4I.mjs";
import {
  accountsFile,
  stateRoot,
  usageLog
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/quota/sample.ts
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var SCRIPTS = path.join(PLUGIN_ROOT, "skills", "delegation-orchestrator", "scripts");
var ENTRY = path.join(SCRIPTS, "quota_sample.mjs");
var RUNNERS = { claude: run3, codex: run2, antigravity: run };
var command = (p, args, log) => [process.execPath, ENTRY, "--sampler", p, ...args, ...log ? ["--log", log] : []];
var SAMPLERS = {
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
    argv: (log) => command("codex", ["--write"], log)
  },
  // agy's /usage (slash command, 0 tokens, ~2 s), 40 s bound, opt-in. 60 readings per 5 h window suffice for the fit at a fifth of the starts of 60 s; cost: a reset shows up to 5 min late
  antigravity: { cadenceS: 300, timeoutS: 50, on: () => readJson(path.join(stateRoot(), "setup.json")).antigravity === true, argv: (log) => command("antigravity", ["--write"], log) }
};
var DUE_SLACK_S = 15;
var LOCK_STALE_S = 600;
var OVERRUN_KEEP = 100;
var FIT_REASON_CHARS = 200;
var FIT_TIMEOUT_S = 340;
var HELP = `usage: quota_sample [--write] [--platform P]... [--log FILE] [--state-dir DIR]

Runs every platform's quota sampler that is due: one scheduled task for all platforms. Samples only; the verdict is quota_status.mjs.

Claude: every account, each ${SAMPLERS.claude.cadenceS} s (usage_refresh.mjs --all-accounts). Codex: each ${SAMPLERS.codex.cadenceS} s, only with \`codex\` installed; one login, its home $CODEX_HOME else ~/.codex. Antigravity: each ${SAMPLERS.antigravity.cadenceS} s, only when setup recorded your yes.
Rows -> <state>/usage-log.jsonl: t, used7, reset, used5, reset5, acct (12 hex of SHA-256 of the account uuid); codex and antigravity rows add platform.
Due: now - max(newest row of the platform in the log, its last attempt) >= cadence - ${DUE_SLACK_S} s. The log survives a lost state file; the attempt keeps a failing sampler at its own cadence.
Due samplers run in parallel, each with its own timeout (its process tree is killed); one failure never stops the others. Only platform, exit code and last stderr line print: a sampler's stdout carries account keys. Exit 1 if any due sampler failed.
Overlap: a lock file holding the pid; a run that finds a live holder exits 0; a lock whose pid is gone, or older than ${LOCK_STALE_S} s, is taken over = that run was killed at the task limit or crashed -> one row in overruns.jsonl + a printed line.
Fit: \`quota_fit.mjs --write-fits\` is due every fit.refresh_h, starts detached, one at a time, ${FIT_TIMEOUT_S} s limit, never in the exit code. Its result is fit.log; a failed one is shown by route.mjs rank, quota_status and the pace hook.
After any sampling, accounts.json is rewritten when an override ended at a budget's 7 d reset or at stop's even rate, and when a subscription's last day (\`config.mjs accounts NAME ends DATE\`) has passed: that budget goes to policy stop, once per date, with one printed line.
Once a day, after the samplers, it removes from <state>/cache/quota-report/ the parses of deleted transcripts, fits unused for 30 days, and the old cache.bin.
Scheduled each minute by tools/schedule.mjs: \`node <state>/launch.mjs sample --write\`, 3 min limit, only while the user is logged on (Linux: linger).

Options:
  --write          run the due samplers (default: print what is due, run nothing)
  --platform P     only this platform (repeatable): ${Object.keys(SAMPLERS).join(", ")}
  --log FILE       usage log the samplers append to and due is read from (default <state>/usage-log.jsonl)
  --state-dir DIR  lock, attempts, overruns.jsonl, fit.lock, fit.log (default <state>/cache/quota-sample)
Internal: --sampler P ARGS = one platform's sampler, as its child process; --fit-job = the detached fit
Reads: the usage log, the state directory, <state>/{accounts,setup,tools}.json, <state>/routing/fits.json
Writes: with --write the above; default nothing
Default: dry-run
`;
var nowS = () => Date.now() / 1e3;
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
var reason = (e) => e?.message ?? String(e);
var lastLine = (s) => s.trim().split(/\r?\n/).at(-1);
var stateFile = (dir) => path.join(dir, "state.json");
var writeJson = (file, v) => writeFileAtomic(file, `${JSON.stringify(v, null, 2)}
`);
var updateState = (dir, change) => writeJson(stateFile(dir), { ...readJson(stateFile(dir)), ...change });
var time = (v) => isNum(v) ? v : 0;
function newestRows(log, platforms) {
  const want = new Set(platforms), out = {};
  if (want.size)
    for (const r of logRows(log)) {
      const p = rowPlatform(r);
      if (want.delete(p)) out[p] = r.t;
      if (!want.size) break;
    }
  return out;
}
var dueAt = (now, last, everyS) => last ? { age: now - last, due: now - last >= everyS - DUE_SLACK_S } : { age: null, due: true };
var ageText = (age) => age === null ? "never" : `${age.toFixed(0)} s`;
function takeLock(file, now, due) {
  let prev = null;
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, t: Math.trunc(now), due }), { flag: "wx" });
      return { held: true, prev };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const rec = readJson(file), pid = time(rec.pid);
    if (pid > 0 && alive(pid) && now - time(rec.t) < LOCK_STALE_S) return { held: false, prev: null };
    prev = rec;
    fs.rmSync(file, { force: true });
  }
  return { held: false, prev };
}
function recordOverrun(dir, prev, now) {
  const file = path.join(dir, "overruns.jsonl"), started = isNum(prev.t) ? prev.t : null, row = { t: Math.trunc(now), pid: prev.pid ?? null, started, due: prev.due ?? null };
  const msg = `previous run did not finish (pid ${row.pid}, started ${started ? `${(now - started).toFixed(0)} s ago` : "unknown"}, due ${JSON.stringify(row.due)}): killed at the task time limit or crashed`;
  try {
    const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-(OVERRUN_KEEP - 1)) : [];
    fs.writeFileSync(file, [...old, JSON.stringify(row)].map((l) => `${l}
`).join(""));
    return msg;
  } catch (e) {
    return `${msg}; overruns.jsonl not written: ${reason(e)}`;
  }
}
function endWindowOverrides(log, now) {
  const file = accountsFile(), entries = readJson(file).accounts, pending = isObj(entries) ? Object.keys(entries).filter((a) => windowBound(entries[a])) : [];
  const latest = latest7d(pending, null, log);
  if (!Object.keys(latest).length) return false;
  const bank = Object.fromEntries(
    Object.keys(latest).filter((a) => stopEven(entries, a)).map((a) => [a, bankRows(latest[a].row, log)])
  );
  return locked(`${file}.lock`, () => {
    const obj = readJson(file);
    if (!isObj(obj.accounts)) return false;
    const pol = obj.accounts, reset = endAtWindowReset(pol, latest), even = endAtEvenRate(pol, latest, now, bank);
    if (reset || even) writeJson(file, obj);
    return reset || even;
  });
}
function stopEnded(dir, now, out) {
  const entries = readJson(accountsFile()).accounts, today = localDate(now), done = readJson(stateFile(dir)).ended ?? {};
  for (const [budget, e] of Object.entries(isObj(entries) ? entries : {})) {
    const ends = isObj(e) ? e.ends : null;
    if (typeof ends !== "string" || ends >= today || done[budget] === ends || !stopBudget(budget, void 0, now)) continue;
    done[budget] = ends;
    updateState(dir, { ended: done });
    out(`accounts: ${nameOf(budget) ?? budget}: subscription ended ${ends} -> policy stop`);
  }
}
var fitsFile = () => path.join(stateRoot(), "routing", "fits.json");
var fitDetached = (dir) => {
  startDetached(process.execPath, [ENTRY, "--fit-job", "--state-dir", path.resolve(dir)]);
};
async function fitJob(dir, { now = nowS(), argv = [process.execPath, path.join(SCRIPTS, "quota_fit.mjs"), "--write-fits"], timeoutS = FIT_TIMEOUT_S } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, "fit.lock"), { held, prev } = takeLock(lock, now, ["fit"]);
  if (!held) return 0;
  const msgs = prev ? [recordOverrun(dir, prev, now)] : [];
  try {
    const r = await runToFiles(argv, { timeoutMs: timeoutS * 1e3 }), rc = r.status ?? 1, tail = lastLine(r.stderr);
    msgs.push(r.timedOut ? `timeout after ${timeoutS} s` : r.error ? `start failed: ${r.error}` : `rc ${rc}`);
    if (rc && tail) msgs.push(tail);
    writeJson(path.join(dir, "fit.log"), { t: Math.trunc(now), rc, msg: msgs.join("; ").slice(0, FIT_REASON_CHARS) });
    return rc;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}
async function sample({
  platforms,
  log = null,
  dir,
  write,
  now = nowS(),
  out = (l) => {
    process.stdout.write(`${l}
`);
  },
  samplers = SAMPLERS,
  startFit = fitDetached
}) {
  const wanted = platforms ?? Object.keys(samplers), on = wanted.filter((p) => samplers[p].on?.() ?? true), logFile = log ?? usageLog();
  for (const p of wanted) if (!on.includes(p)) out(`${p}: off (not installed, or no yes recorded by setup)`);
  const state = readJson(stateFile(dir)), newest = newestRows(logFile, on);
  const names = on.filter((p) => {
    const every = samplers[p].cadenceS, { age, due } = dueAt(now, Math.max(newest[p] ?? 0, time(state[p])), every);
    out(`${p}: ${due ? "due" : "not due"} (age ${ageText(age)}, cadence ${every} s)`);
    return due;
  });
  const refreshH = effective("delegation-orchestrator")["fit.refresh_h"], fit = dueAt(now, Math.max(time(state.fit), time(readJson(fitsFile()).written)), refreshH * 3600);
  out(`fit: ${fit.due ? "due" : "not due"} (age ${ageText(fit.age)}, refresh ${refreshH} h)`);
  if (!write) {
    out("dry-run: nothing run (add --write)");
    return 0;
  }
  fs.mkdirSync(dir, { recursive: true });
  if (fit.due && fs.existsSync(logFile)) {
    try {
      updateState(dir, { fit: Math.trunc(now) });
      startFit(dir);
      out("fit: started (detached)");
    } catch (e) {
      out(`fit: start failed: ${reason(e)}`);
    }
  }
  if (!names.length) return 0;
  const lock = path.join(dir, "lock"), { held, prev } = takeLock(lock, now, names);
  if (prev) out(recordOverrun(dir, prev, now));
  if (!held) {
    out("another run holds the lock: exit 0");
    return 0;
  }
  try {
    updateState(dir, Object.fromEntries(names.map((p) => [p, Math.trunc(now)])));
    let rc = 0;
    const results = await Promise.all(names.map((p) => runToFiles(samplers[p].argv(log), { timeoutMs: samplers[p].timeoutS * 1e3 })));
    for (const [i, r] of results.entries()) {
      const p = names[i], tail = lastLine(r.stderr), code = r.status ?? 1;
      const why = r.timedOut ? `timeout after ${samplers[p].timeoutS} s${tail ? `: ${tail}` : ""}` : r.error ? `start failed: ${r.error}` : tail;
      out(`${p}: rc ${code}${code && why ? ` (${why})` : ""}`);
      if (code) rc = 1;
    }
    for (const [what, step] of [
      [
        "window-reset end",
        () => {
          if (endWindowOverrides(logFile, now)) out("accounts: 7d window reset -> ended overrides / reset-at written");
        }
      ],
      ["subscription end", () => stopEnded(dir, now, out)]
    ]) {
      try {
        step();
      } catch (e) {
        out(`accounts: ${what} not written: ${reason(e)}`);
        rc = 1;
      }
    }
    if (now - time(state.sweep) >= SWEEP_EVERY_S) {
      updateState(dir, { sweep: Math.trunc(now) });
      const n = sweep(now);
      if (n) out(`cache: ${n} unused file(s) removed`);
    }
    return rc;
  } finally {
    fs.rmSync(lock, { force: true });
  }
}
async function main(argv) {
  if (argv[0] === "--sampler") {
    const runner = RUNNERS[argv[1]];
    return runner ? runner(argv.slice(2)) : 2;
  }
  let v;
  try {
    v = parseArgs({ args: [...argv], options: { write: { type: "boolean" }, platform: { type: "string", multiple: true }, log: { type: "string" }, "state-dir": { type: "string" }, "fit-job": { type: "boolean" }, help: { type: "boolean", short: "h" } } }).values;
    const unknown = (v.platform ?? []).filter((p) => !Object.hasOwn(SAMPLERS, p));
    if (unknown.length) throw new Error(`unknown platform ${unknown.join(", ")}; known: ${Object.keys(SAMPLERS).join(", ")}`);
  } catch (e) {
    process.stderr.write(`quota_sample: ${reason(e)}
`);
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
  }
  return sample({ ...v.platform ? { platforms: v.platform } : {}, log: v.log ?? null, dir, write: v.write ?? false });
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/quota_sample.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=quota_sample.mjs.map
