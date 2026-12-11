import {
  LOCK_STALE_MS
} from "./chunk-ALM65NRB.mjs";

// plugins/agent-pm-kit/lib/lockfile.mjs
import fs from "node:fs";
var LOCK_MODE = 384;
var LOCK_POLL_MS = 50;
var LOCK_WAIT_MS = 1e4;
var DELETE_PENDING = /* @__PURE__ */ new Set(["EPERM", "EACCES"]);
var pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function acquire(lock, waitMs = 0) {
  const end = Date.now() + waitMs;
  for (; ; ) {
    try {
      fs.closeSync(fs.openSync(lock, "wx", LOCK_MODE));
      return true;
    } catch (e) {
      if (DELETE_PENDING.has(e.code) && process.platform === "win32") {
        if (Date.now() >= end) throw e;
        pause(LOCK_POLL_MS);
        continue;
      }
      if (e.code !== "EEXIST") throw e;
    }
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
      else if (Date.now() >= end) return false;
      else pause(LOCK_POLL_MS);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
}
var release = (lock) => fs.rmSync(lock, { force: true });
var REFUSED = /* @__PURE__ */ new Set(["EPERM", "EACCES", "EBUSY"]);
function renameRetry(tmp, dest, { dropTmp = true, rename = fs.renameSync, sleep = pause } = {}) {
  for (let waited = 0; ; waited += LOCK_POLL_MS) {
    try {
      return rename(tmp, dest);
    } catch (e) {
      if (!REFUSED.has(e.code) || waited >= LOCK_WAIT_MS) {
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
  acquire,
  release,
  renameRetry,
  writeFileAtomic
};
//# sourceMappingURL=chunk-D7VL3JIA.mjs.map
