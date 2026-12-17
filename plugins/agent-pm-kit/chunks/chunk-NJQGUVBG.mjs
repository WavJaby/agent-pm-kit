import {
  LOCK_STALE_MS
} from "./chunk-KF2DSYSD.mjs";

// plugins/agent-pm-kit/lib/lockfile.ts
import fs from "node:fs";
var LOCK_MODE = 384;
var LOCK_POLL_MS = 50;
var LOCK_WAIT_MS = 1e4;
var DELETE_PENDING = /* @__PURE__ */ new Set(["EPERM", "EACCES"]);
var pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function acquire(lock, waitMs = 0, ownerAlive) {
  const end = Date.now() + waitMs;
  for (; ; ) {
    try {
      const fd = fs.openSync(lock, "wx", LOCK_MODE);
      let ready = false;
      try {
        if (ownerAlive) fs.writeFileSync(fd, String(process.pid));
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
      const owner = ownerAlive ? Number(fs.readFileSync(lock, "utf8")) : 0;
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
  locked,
  renameRetry,
  writeFileAtomic
};
//# sourceMappingURL=chunk-NJQGUVBG.mjs.map
