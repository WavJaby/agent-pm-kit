// SPDX-License-Identifier: MIT
// Exclusive-create lock file, the JS half of _paths.locked (scripts/_paths.py): `open(lock, "wx")` mode LOCK_MODE, a lock older than LOCK_STALE_MS is removed and retaken, polled every LOCK_POLL_MS.
// tests/test_parity.py holds path, mode and stale age equal. Users: migrations.mjs (<state file>.lock), dispatch-log.mjs (docs/.agent/.ledger.lock).
import fs from "node:fs";
import { LOCK_STALE_MS } from "./paths.mjs";

export const LOCK_MODE = 0o600; // = _paths.LOCK_MODE
export const LOCK_POLL_MS = 50;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Takes `lock`, waiting up to waitMs (0 = one try); a stale lock is reclaimed. -> true when held (release with `release`), false when still held by another after waitMs. */
export function acquire(lock, waitMs = 0) {
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, "wx", LOCK_MODE));
      return true;
    } catch (e) {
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
