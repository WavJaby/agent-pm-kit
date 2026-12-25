import {
  LOCK_STALE_MS
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/lockfile.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
var LOCK_MODE = 384;
var LOCK_POLL_MS = 50;
var LOCK_WAIT_MS = 1e4;
var DELETE_PENDING = /* @__PURE__ */ new Set(["EPERM", "EACCES"]);
var pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function acquire(lock, waitMs = 0, ownerAlive, note = "") {
  const end = Date.now() + waitMs;
  for (; ; ) {
    try {
      const fd = fs.openSync(lock, "wx", LOCK_MODE);
      let ready = false;
      try {
        if (ownerAlive) fs.writeFileSync(fd, note ? `${process.pid}
${note}` : String(process.pid));
        ready = true;
      } finally {
        fs.closeSync(fd);
        if (!ready) fs.rmSync(lock, { force: true });
      }
      return true;
    } catch (e) {
      if (DELETE_PENDING.has(e.code ?? "") && process.platform === "win32") {
        if (Date.now() >= end) throw e;
        pause(LOCK_POLL_MS);
        continue;
      }
      if (e.code !== "EEXIST") throw e;
    }
    try {
      const stale = Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS;
      const owner = ownerAlive ? Number(fs.readFileSync(lock, "utf8").split("\n", 1)[0]) : 0;
      if (owner > 0 ? !ownerAlive?.(owner) : stale) fs.rmSync(lock, { force: true });
      else if (Date.now() >= end) return false;
      else pause(LOCK_POLL_MS);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      if (process.platform !== "win32" || !DELETE_PENDING.has(e.code ?? "") || Date.now() >= end) throw e;
      pause(LOCK_POLL_MS);
    }
  }
}
var release = (lock) => fs.rmSync(lock, { force: true });
function alive(pid) {
  if (!pid) return false;
  try {
    return process.kill(pid, 0);
  } catch (e) {
    const code = e.code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw e;
  }
}
var PROCESS_QUERY_MS = 2250 * 15;
function processStart(pid) {
  const opts = { encoding: "utf8", windowsHide: true, timeout: PROCESS_QUERY_MS };
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot;
    if (!systemRoot) return null;
    const shell = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const query = `[System.Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToFileTimeUtc()`;
    const result2 = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", query], opts);
    const started2 = result2.stdout?.trim();
    return result2.status === 0 && started2 && /^\d+$/.test(started2) ? started2 : null;
  }
  const result = spawnSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
    ...opts,
    env: { ...process.env, LC_ALL: "C", TZ: "UTC0" }
  });
  const started = result.stdout?.trim();
  return result.status === 0 && started && /\d{2}:\d{2}:\d{2}/.test(started) ? started : null;
}
function locked(lock, body, waitMs = LOCK_WAIT_MS) {
  if (!acquire(lock, waitMs, alive)) throw new Error(`lock busy: ${lock}`);
  try {
    return body();
  } finally {
    release(lock);
  }
}
var REFUSED = /* @__PURE__ */ new Set(["EPERM", "EACCES", "EBUSY"]);
function renameRetry(tmp, dest, { dropTmp = true, rename = fs.renameSync, sleep = pause } = {}) {
  for (let waited = 0; ; waited += LOCK_POLL_MS) {
    try {
      return rename(tmp, dest);
    } catch (e) {
      if (!REFUSED.has(e.code ?? "") || waited >= LOCK_WAIT_MS) {
        if (dropTmp) fs.rmSync(tmp, { force: true });
        throw e;
      }
    }
    sleep(LOCK_POLL_MS);
  }
}
function writeFileAtomic(file, data, opts) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  renameRetry(tmp, file, opts);
}

export {
  LOCK_WAIT_MS,
  acquire,
  release,
  alive,
  PROCESS_QUERY_MS,
  processStart,
  locked,
  renameRetry,
  writeFileAtomic
};
//# sourceMappingURL=chunk-ENPIDIIG.mjs.map
