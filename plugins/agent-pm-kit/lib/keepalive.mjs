// SPDX-License-Identifier: MIT
// Idle-aware prompt-cache keep-alive for Claude sessions run in T3 Code: wakes a registered session with `t3 thread send` once it has gone IDLE_S without a turn end.
// Turn ends: hooks/last-stop.mjs writes <state>/last-stop/<session_id> (epoch s), so every turn end postpones the wake by itself.
// tools/schedule.py runs `tick` every POLL_S through the launcher; only sessions registered with `arm` are woken, once per idle stretch (sent_for = the turn end it woke for).
// usage: node keepalive.mjs arm <session_id> [thread_id] | disarm <session_id> | status | tick
//   arm: register while workers or builds run; thread defaults to T3CODE_THREAD_ID; refuses without a t3 CLI (T3CODE_CLI_PATH, else PATH)
// Writes <state>/keepalive/<session_id>.json and tick.log there; status is read-only.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stateRoot } from "./paths.mjs";
import { PM, sticky } from "../hooks/sticky.mjs";

const TTL_S = 3600; // prompt-cache TTL
export const POLL_S = 240; // tick interval; tools/schedule.py JOBS["keepalive"] holds the same value (tests/test_parity.py)
const MARGIN_S = 300; // t3 send + turn start + API latency
// The wake lands <= IDLE_S + POLL_S + latency, under the TTL.
export const IDLE_S = TTL_S - POLL_S - MARGIN_S;
// Ids become file names and command-line arguments: nothing else passes. `%` stays: T3 thread ids are URL-encoded (tick passes them through the environment, not cmd text).
const ID = /^[0-9A-Za-z:%_.-]{8,}$/;

const dir = () => path.join(stateRoot(), "keepalive");
const regFile = (id) => path.join(dir(), `${id}.json`);
const now = () => Math.floor(Date.now() / 1000);

/** Absolute path of an executable on PATH (PATHEXT on Windows); undefined when absent. */
export function which(name, env = process.env) {
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const d of (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean)) {
    for (const e of exts) {
      const f = path.join(d, name + e);
      try { if (fs.statSync(f).isFile()) return f; } catch { }
    }
  }
  return undefined;
}

/** t3 CLI: T3CODE_CLI_PATH (set inside every T3 session), else PATH. */
export function t3Path(env = process.env) {
  const p = env.T3CODE_CLI_PATH;
  if (p && fs.existsSync(p)) return p;
  return which("t3", env);
}

function need(v, what) {
  if (!ID.test(v ?? "")) throw new Error(`${what} missing or malformed: '${v ?? ""}'`);
}

function readRegs() {
  let names = [];
  try { names = fs.readdirSync(dir()).filter((n) => n.endsWith(".json")); } catch { }
  return names.flatMap((n) => {
    try { return [[path.join(dir(), n), JSON.parse(fs.readFileSync(path.join(dir(), n), "utf8"))]]; } catch { return []; }
  });
}

/** Last activity: newest of the last turn end and the arm time (a fresh arm counts as activity: no instant wake after a long gap). */
function base(r) {
  let last = 0;
  try { last = Number(fs.readFileSync(path.join(stateRoot(), "last-stop", r.session), "utf8").trim()) || 0; } catch { }
  return Math.max(last, Number(r.armed_at) || 0);
}

/** Runs t3 thread send; -> exit code. A .cmd shim needs cmd.exe: args go through the environment so cmd parses no quote, `%` or `&` in them. */
function send(t3, thread, msg) {
  let r;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(t3)) {
    const env = { ...process.env, KA_T3: t3, KA_THREAD: thread, KA_MSG: msg };
    r = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", '""%KA_T3%" thread send "%KA_THREAD%" "%KA_MSG%""'], { env, windowsVerbatimArguments: true, stdio: "ignore", timeout: 60_000 });
  } else {
    r = spawnSync(t3, ["thread", "send", thread, msg], { stdio: "ignore", timeout: 60_000 });
  }
  return r.status ?? 1;
}

/** Records sent_for only while the registration is still the one woken: an arm or disarm during the send wins (no stale write, no resurrected file). Read-then-write: the window is one read and one write. */
function markSent(file, woke, b) {
  let cur;
  try { cur = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return; } // disarmed during the send
  if (JSON.stringify(cur) !== JSON.stringify(woke)) return; // re-armed during the send
  fs.writeFileSync(file, JSON.stringify({ ...cur, sent_for: b }));
}

function main([mode, session, thread]) {
  switch (mode) {
    case "arm": {
      need(session, "session id");
      thread ??= process.env.T3CODE_THREAD_ID;
      need(thread, "thread id");
      const t3 = t3Path();
      if (!t3) throw new Error("no t3 CLI (T3CODE_CLI_PATH unset and t3 not on PATH): keep-alive works only for sessions run in T3 Code");
      // t3 stored: scheduled jobs may lack T3CODE_CLI_PATH and the user's PATH
      fs.mkdirSync(dir(), { recursive: true });
      fs.writeFileSync(regFile(session), JSON.stringify({ session, thread, t3, armed_at: now(), sent_for: null }));
      return `armed ${session} -> ${thread} (wake after ${IDLE_S} s idle)`;
    }
    case "disarm":
      need(session, "session id");
      fs.rmSync(regFile(session), { force: true });
      return `disarmed ${session}`;
    case "status":
      return readRegs().map(([, r]) => `${r.session} thread ${r.thread} idle ${now() - base(r)}s / ${IDLE_S}s, last wake for ${r.sent_for ?? "-"}`).join("\n");
    case "tick": {
      const log = [];
      for (const [file, r] of readRegs()) {
        const b = base(r), idle = now() - b;
        if (idle < IDLE_S || r.sent_for === b) continue;
        const t3 = r.t3 && fs.existsSync(r.t3) ? r.t3 : t3Path(); // stored path gone (T3 moved) -> look again
        const note = `[keepalive] automated idle wake (${idle} s since the last turn end). Check running workers/jobs; re-arm or disarm.`;
        // one line: an argument to a .cmd ends at a newline; `"` would end the cmd quoting
        const msg = sticky("keepalive", PM, note, { oneline: true }).replaceAll('"', "'");
        const rc = t3 ? send(t3, r.thread, msg) : 127;
        if (rc === 0) markSent(file, r, b);
        log.push(`${new Date().toISOString()} ${r.session} idle ${idle}s send ${rc === 0 ? "ok" : `FAILED rc=${rc}`}\n`);
      }
      if (log.length) fs.appendFileSync(path.join(dir(), "tick.log"), log.join(""));
      return "";
    }
    default:
      throw new Error("usage: keepalive.mjs arm <session_id> [thread_id] | disarm <session_id> | status | tick");
  }
}

const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) { // run, not imported (tests read the constants); realpath: the launcher may reach this file through a junction
  try {
    const out = main(process.argv.slice(2));
    if (out) process.stdout.write(out + "\n");
  } catch (e) {
    process.stderr.write(`keepalive: ${e.message}\n`);
    process.exit(1);
  }
}
