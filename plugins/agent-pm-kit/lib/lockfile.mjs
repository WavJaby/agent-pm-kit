// SPDX-License-Identifier: MIT
// Exclusive-create lock file + atomic file replace, the JS half of _paths.locked and _paths.replace (scripts/_paths.py): `open(lock, "wx")` mode LOCK_MODE, a lock older than LOCK_STALE_MS is removed and retaken, polled every LOCK_POLL_MS.
// tests/test_parity.py holds path, mode, stale age, poll and replace bound equal. Users: migrations.mjs (<state file>.lock), dispatch-log.mjs (docs/.agent/.ledger.lock).
import fs from "node:fs";
import { LOCK_STALE_MS } from "./paths.mjs";

export const LOCK_MODE = 0o600; // = _paths.LOCK_MODE
export const LOCK_POLL_MS = 50;
export const LOCK_WAIT_MS = 10_000; // = _paths.LOCK_WAIT_S * 1000: a holder does one read + one write (ms); 10 s rides out a stalled disk, then the caller fails loudly

const DELETE_PENDING = new Set(["EPERM", "EACCES"]); // libuv's codes for ERROR_ACCESS_DENIED

export const pause =(ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Takes `lock`, waiting up to waitMs (0 = one try); a stale lock is reclaimed. -> true when held (release with `release`), false when still held by another after waitMs. */
export function acquire(lock, waitMs = 0) {
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, "wx", LOCK_MODE));
      return true;
    } catch (e) {
      // Windows: a lock another process just removed is delete-pending until its last handle closes -> exclusive create fails EPERM, not EEXIST.
      // = held: poll; past waitMs a real denial throws as itself (= _paths.locked).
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
      if (e.code !== "ENOENT") throw e; // released meanwhile: retry at once
    }
  }
}

export const release = (lock) => fs.rmSync(lock, { force: true });

const REFUSED = new Set(["EPERM", "EACCES", "EBUSY"]); // Windows refuses to rename over a file another process holds open

/** renameSync(tmp, dest), retried while the target is held open (REFUSED), every LOCK_POLL_MS up to LOCK_WAIT_MS; then throws and removes tmp (dropTmp: false keeps it: a rename of a live file). Other errors throw at once.
 * Measured 2026-12-08 (Python side, see _paths.replace): 26 of 2000 replaces refused against a reader polling every 20 ms. rename / sleep: test seams. */
export function renameRetry(tmp, dest, { dropTmp = true, rename = fs.renameSync, sleep = pause } = {}) {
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

/** Temp file beside `file` + renameRetry: a reader sees the old file or the new one, never half. The one JS writer of a state file; throws like renameRetry. */
export function writeFileAtomic(file, data, opts) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  renameRetry(tmp, file, opts);
}
