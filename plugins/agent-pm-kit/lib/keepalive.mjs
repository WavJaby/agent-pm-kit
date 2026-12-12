import "../chunks/chunk-JLRO7XXL.mjs";
import {
  effective
} from "../chunks/chunk-NM3XUC2K.mjs";
import "../chunks/chunk-OS2FXXSY.mjs";
import {
  PM,
  sticky
} from "../chunks/chunk-77LYFTOV.mjs";
import {
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/lib/keepalive-core.mjs
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
var TTL_S = 3600;
var POLL_S = 240;
var MARGIN_S = 300;
var IDLE_S = TTL_S - POLL_S - MARGIN_S;
var ID = /^[0-9A-Za-z:%_.-]{8,}$/;
var WAKE_TURN_S = 600;
var LOG_MAX = 64 * 1024;
var dir = () => path.join(stateRoot(), "keepalive");
var regFile = (id) => path.join(dir(), `${id}.json`);
var now = () => Math.floor(Date.now() / 1e3);
function which(name, env = process.env) {
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const d of (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean)) {
    for (const e of exts) {
      const f = path.join(d, name + e);
      try {
        if (fs.statSync(f).isFile()) return f;
      } catch {
      }
    }
  }
  return void 0;
}
function t3Path(env = process.env) {
  const p = env.T3CODE_CLI_PATH;
  if (p && fs.existsSync(p)) return p;
  return which("t3", env);
}
function need(v, what) {
  if (!ID.test(v ?? "")) throw new Error(`${what} missing or malformed: '${v ?? ""}'`);
}
function readRegs() {
  let names = [];
  try {
    names = fs.readdirSync(dir()).filter((n) => n.endsWith(".json"));
  } catch {
  }
  return names.flatMap((n) => {
    try {
      return [[path.join(dir(), n), JSON.parse(fs.readFileSync(path.join(dir(), n), "utf8"))]];
    } catch {
      return [];
    }
  });
}
function base(r) {
  let last = 0;
  try {
    last = Number(fs.readFileSync(path.join(stateRoot(), "last-stop", r.session), "utf8").trim()) || 0;
  } catch {
  }
  return Math.max(last, Number(r.armed_at) || 0);
}
function send(t3, thread, msg) {
  let r;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(t3)) {
    const env = { ...process.env, KA_T3: t3, KA_THREAD: thread, KA_MSG: msg };
    r = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", '""%KA_T3%" thread send "%KA_THREAD%" "%KA_MSG%""'], { env, windowsVerbatimArguments: true, stdio: "ignore", windowsHide: true, timeout: 6e4 });
  } else {
    r = spawnSync(t3, ["thread", "send", thread, msg], { stdio: "ignore", windowsHide: true, timeout: 6e4 });
  }
  return r.status ?? 1;
}
function update(file, woke, patch) {
  let cur;
  try {
    cur = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (JSON.stringify(cur) !== JSON.stringify(woke)) return false;
  if (patch === null) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
  return true;
}
function appendLog(text) {
  const f = path.join(dir(), "tick.log");
  try {
    if (fs.statSync(f).size > LOG_MAX) fs.renameSync(f, f + ".1");
  } catch {
  }
  fs.appendFileSync(f, text);
}
function command([mode, session, thread]) {
  switch (mode) {
    case "arm": {
      need(session, "session id");
      thread ??= process.env.T3CODE_THREAD_ID;
      need(thread, "thread id");
      const t3 = t3Path();
      if (!t3) throw new Error("no t3 CLI (T3CODE_CLI_PATH unset and t3 not on PATH): keep-alive works only for sessions run in T3 Code");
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
      const log = [], cfg = effective("delegation-orchestrator");
      const stamp = () => (/* @__PURE__ */ new Date()).toISOString();
      for (const [file, r] of readRegs()) {
        const b = base(r), idle = now() - b;
        if (idle < IDLE_S || r.sent_for === b) continue;
        const run = r.sent_at != null && b >= r.sent_at && b - r.sent_at <= WAKE_TURN_S ? Number(r.wakes) || 0 : 0;
        if (run >= cfg["keepalive.max_idle_wakes"]) {
          if (update(file, r, null)) log.push(`${stamp()} ${r.session} disarmed: ${run} idle wakes with no other turn (keepalive.max_idle_wakes)
`);
          continue;
        }
        const t3 = r.t3 && fs.existsSync(r.t3) ? r.t3 : t3Path();
        const note = `[keepalive] automated idle wake (${idle} s since the last turn end). Check running workers/jobs; re-arm or disarm.`;
        const msg = sticky("keepalive", PM, note, { oneline: true }).replaceAll('"', "'");
        const rc = t3 ? send(t3, r.thread, msg) : 127;
        log.push(`${stamp()} ${r.session} idle ${idle}s send ${rc === 0 ? "ok" : `FAILED rc=${rc}`}
`);
        if (rc === 0) update(file, r, { sent_for: b, sent_at: now(), wakes: run + 1, fails: 0 });
        else {
          const fails = (Number(r.fails) || 0) + 1;
          if (fails < cfg["keepalive.max_failed_sends"]) update(file, r, { fails });
          else if (update(file, r, null)) log.push(`${stamp()} ${r.session} dropped: ${fails} failed sends in a row (keepalive.max_failed_sends); re-arm once t3 and the thread work
`);
        }
      }
      if (log.length) appendLog(log.join(""));
      return "";
    }
    default:
      throw new Error("usage: keepalive.mjs arm <session_id> [thread_id] | disarm <session_id> | status | tick");
  }
}
function main() {
  try {
    const out = command(process.argv.slice(2));
    if (out) process.stdout.write(out + "\n");
  } catch (e) {
    process.stderr.write(`keepalive: ${e.message}
`);
    process.exit(1);
  }
}

// plugins/agent-pm-kit/lib/keepalive.mjs
main();
//# sourceMappingURL=keepalive.mjs.map
