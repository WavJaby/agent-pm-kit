// SPDX-License-Identifier: MIT
// Idle-aware prompt-cache keep-alive for Claude sessions run in T3 Code: wakes a registered session with `t3 thread send` once it has gone IDLE_S without a turn end.
// Turn ends: hooks/last-stop.mjs writes <state>/last-stop/<session_id> (epoch s), so every turn end postpones the wake by itself.
// tools/schedule.mjs runs `tick` every POLL_S through the launcher; only sessions registered with `arm` are woken, once per idle stretch (sent_for = the turn end it woke for).
// usage: node keepalive.mjs arm <session_id> [thread_id] | disarm <session_id> | status | tick
//   arm: register while workers or builds run; thread defaults to T3CODE_THREAD_ID; refuses without a t3 CLI (T3CODE_CLI_PATH, else PATH)
// Writes <state>/keepalive/<session_id>.json and tick.log there; status is read-only.
// Bounds: config keys keepalive.max_idle_wakes (consecutive wakes with no turn but the wake's own -> auto-disarm) and keepalive.max_failed_sends (consecutive failed sends -> registration dropped),
// derivations in their docs (skills/delegation-orchestrator/config.defaults.json). A re-arm resets both counts. tick.log rotates to tick.log.1 past LOG_MAX.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.ts";
import { PM, sticky } from "./sticky.ts";
import { effective } from "./config.ts";

const TTL_S = 3600; // prompt-cache TTL
export const POLL_S = 240; // tick interval; schedule.ts JOBS.keepalive uses it
const MARGIN_S = 300; // t3 send + turn start + API latency
// The wake lands <= IDLE_S + POLL_S + latency, under the TTL.
export const IDLE_S = TTL_S - POLL_S - MARGIN_S;
// Ids become file names and command-line arguments: nothing else passes. `%` stays: T3 thread ids are URL-encoded (tick passes them through the environment, not cmd text).
const ID = /^[0-9A-Za-z:%_.-]{8,}$/;
// A turn end within WAKE_TURN_S of a send = the wake's own turn: wakes take 1-6 calls (measured), minutes at most. A later turn end = another turn ran -> the idle-wake count restarts.
// last-stop records only the newest turn end, so time is the only signal; a misread shifts the auto-disarm by one wake.
const WAKE_TURN_S = 600;
const LOG_MAX = 64 * 1024; // ~70 B per line -> ~900 lines, plus as many in tick.log.1

const dir = () => path.join(stateRoot(), "keepalive");
const regFile = (id: string) => path.join(dir(), `${id}.json`);
const now = () => Math.floor(Date.now() / 1000);

/** Absolute path of an executable on PATH (PATHEXT on Windows); undefined when absent. */
export function which(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const d of (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean)) {
    for (const e of exts) {
      const f = path.join(d, name + e);
      try {
        if (fs.statSync(f).isFile()) return f;
      } catch {}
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

function need(v: string | undefined, what: string): asserts v is string {
  if (!ID.test(v ?? "")) throw new Error(`${what} missing or malformed: '${v ?? ""}'`);
}

function readRegs(): [string, any][] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir()).filter((n) => n.endsWith(".json"));
  } catch {}
  return names.flatMap((n): [string, any][] => {
    try {
      return [[path.join(dir(), n), JSON.parse(fs.readFileSync(path.join(dir(), n), "utf8"))]];
    } catch {
      return [];
    }
  });
}

/** Last activity: newest of the last turn end and the arm time (a fresh arm counts as activity: no instant wake after a long gap). */
function base(r: any): number {
  let last = 0;
  try {
    last = Number(fs.readFileSync(path.join(stateRoot(), "last-stop", r.session), "utf8").trim()) || 0;
  } catch {}
  return Math.max(last, Number(r.armed_at) || 0);
}

/** Runs t3 thread send; -> exit code. A .cmd shim needs cmd.exe: args go through the environment so cmd parses no quote, `%` or `&` in them. */
function send(t3: string, thread: string, msg: string): number {
  let r;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(t3)) {
    const env = { ...process.env, KA_T3: t3, KA_THREAD: thread, KA_MSG: msg };
    r = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", '""%KA_T3%" thread send "%KA_THREAD%" "%KA_MSG%""'], { env, windowsVerbatimArguments: true, stdio: "ignore", windowsHide: true, timeout: 60_000 });
  } else {
    r = spawnSync(t3, ["thread", "send", thread, msg], { stdio: "ignore", windowsHide: true, timeout: 60_000 });
  }
  return r.status ?? 1;
}

/** Applies patch (null = remove the file) only while the registration is still the one woken: an arm or disarm during the send wins (no stale write, no resurrected file). Read-then-write: the window is one read and one write. */
function update(file: string, woke: any, patch: any): boolean {
  let cur;
  try {
    cur = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  } // disarmed during the send
  if (JSON.stringify(cur) !== JSON.stringify(woke)) return false; // re-armed during the send
  if (patch === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
  return true;
}

function appendLog(text: string): void {
  const f = path.join(dir(), "tick.log");
  try {
    if (fs.statSync(f).size > LOG_MAX) fs.renameSync(f, f + ".1");
  } catch {}
  fs.appendFileSync(f, text);
}

function command([mode, session, thread]: string[]): string {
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
      return readRegs()
        .map(([, r]) => `${r.session} thread ${r.thread} idle ${now() - base(r)}s / ${IDLE_S}s, last wake for ${r.sent_for ?? "-"}`)
        .join("\n");
    case "tick": {
      const log = [],
        cfg = effective("delegation-orchestrator");
      const stamp = () => new Date().toISOString();
      for (const [file, r] of readRegs()) {
        const b = base(r),
          idle = now() - b;
        if (idle < IDLE_S || r.sent_for === b) continue;
        // b ended the previous wake's own turn -> the run of idle wakes goes on; any other turn end -> it restarts
        const run = r.sent_at != null && b >= r.sent_at && b - r.sent_at <= WAKE_TURN_S ? Number(r.wakes) || 0 : 0;
        if (run >= cfg["keepalive.max_idle_wakes"]) {
          if (update(file, r, null)) log.push(`${stamp()} ${r.session} disarmed: ${run} idle wakes with no other turn (keepalive.max_idle_wakes)\n`);
          continue;
        }
        const t3 = r.t3 && fs.existsSync(r.t3) ? r.t3 : t3Path(); // stored path gone (T3 moved) -> look again
        const note = `[keepalive] automated idle wake (${idle} s since the last turn end). Check running workers/jobs; re-arm or disarm.`;
        // one line: an argument to a .cmd ends at a newline; `"` would end the cmd quoting
        const msg = sticky("keepalive", PM, note, { oneline: true }).replaceAll('"', "'");
        const rc = t3 ? send(t3, r.thread, msg) : 127;
        log.push(`${stamp()} ${r.session} idle ${idle}s send ${rc === 0 ? "ok" : `FAILED rc=${rc}`}\n`);
        if (rc === 0) update(file, r, { sent_for: b, sent_at: now(), wakes: run + 1, fails: 0 });
        else {
          const fails = (Number(r.fails) || 0) + 1;
          if (fails < cfg["keepalive.max_failed_sends"]) update(file, r, { fails });
          else if (update(file, r, null)) log.push(`${stamp()} ${r.session} dropped: ${fails} failed sends in a row (keepalive.max_failed_sends); re-arm once t3 and the thread work\n`);
        }
      }
      if (log.length) appendLog(log.join(""));
      return "";
    }
    default:
      throw new Error("usage: keepalive.mjs arm <session_id> [thread_id] | disarm <session_id> | status | tick");
  }
}

/** Entry body (lib/keepalive.mjs): argv[2..] = arm | disarm | status | tick; output on stdout, a failure exits 1. */
export function main() {
  try {
    const out = command(process.argv.slice(2));
    if (out) process.stdout.write(out + "\n");
  } catch (e: any) {
    process.stderr.write(`keepalive: ${e.message}\n`);
    process.exit(1);
  }
}
