// SPDX-License-Identifier: MIT
// Exclusive-create lock file + atomic file replace, the JS half of _paths.locked and _paths.replace (scripts/_paths.py): `open(lock, "wx")` mode LOCK_MODE, a lock older than LOCK_STALE_MS is removed and retaken, polled every LOCK_POLL_MS.
// tests/test_parity.py holds path, mode, stale age, poll and replace bound equal. Users: migrations.ts (<state file>.lock), dispatch-log.ts (docs/.agent/.ledger.lock), worker-run.ts + worktree-set.ts (run and worktree locks).
import fs from "node:fs";
import { LOCK_STALE_MS } from "./paths.ts";

export const LOCK_MODE = 0o600; // = _paths.LOCK_MODE
export const LOCK_POLL_MS = 50;
export const LOCK_WAIT_MS = 10_000; // = _paths.LOCK_WAIT_S * 1000: a holder does one read + one write (ms); 10 s rides out a stalled disk, then the caller fails loudly

const DELETE_PENDING = new Set(["EPERM", "EACCES"]); // libuv's codes for ERROR_ACCESS_DENIED

export const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

type RenameOptions = { dropTmp?: boolean; rename?: typeof fs.renameSync; sleep?: typeof pause };

/** Takes `lock`, waiting up to waitMs (0 = one try). With ownerAlive, writes the owner PID and keeps the lock while that process lives, including operations longer than LOCK_STALE_MS. -> true when held, false when still held by another after waitMs.
 * @param {string} lock
 * @param {number} [waitMs]
 * @param {(pid: number) => boolean} [ownerAlive]
 */
export function acquire(lock: string, waitMs = 0, ownerAlive?: (pid: number) => boolean): boolean {
  const end = Date.now() + waitMs;
  for (;;) {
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
      // Windows: a lock another process just removed is delete-pending until its last handle closes -> exclusive create fails EPERM, not EEXIST.
      // = held: poll; past waitMs a real denial throws as itself (= _paths.locked).
      if (DELETE_PENDING.has((e as NodeJS.ErrnoException).code ?? "") && process.platform === "win32") {
        if (Date.now() >= end) throw e;
        pause(LOCK_POLL_MS);
        continue;
      }
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    try {
      const stale = Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS;
      const owner = ownerAlive ? Number(fs.readFileSync(lock, "utf8")) : 0;
      if (owner > 0 ? !ownerAlive?.(owner) : stale) fs.rmSync(lock, { force: true });
      else if (Date.now() >= end) return false;
      else pause(LOCK_POLL_MS);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // released meanwhile: retry at once
      if (process.platform !== "win32" || !DELETE_PENDING.has((e as NodeJS.ErrnoException).code ?? "") || Date.now() >= end) throw e;
      pause(LOCK_POLL_MS);
    }
  }
}

export const release = (lock: string): void => fs.rmSync(lock, { force: true });

export function alive(pid: number | null): boolean {
  if (!pid) return false;
  try { return process.kill(pid, 0); }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw e;
  }
}

/** body under `lock` held in this process's name, waiting waitMs; throws when still busy. */
export function locked<T>(lock: string, body: () => T, waitMs = LOCK_WAIT_MS): T {
  if (!acquire(lock, waitMs, alive)) throw new Error(`lock busy: ${lock}`);
  try { return body(); } finally { release(lock); }
}

const REFUSED = new Set<string>(["EPERM", "EACCES", "EBUSY"]); // Windows refuses to rename over a file another process holds open

/** renameSync(tmp, dest), retried while the target is held open (REFUSED), every LOCK_POLL_MS up to LOCK_WAIT_MS; then throws and removes tmp (dropTmp: false keeps it: a rename of a live file). Other errors throw at once.
 * Measured 2026-12-08 (Python side, see _paths.replace): 26 of 2000 replaces refused against a reader polling every 20 ms. rename / sleep: test seams. */
export function renameRetry(tmp: string, dest: string, { dropTmp = true, rename = fs.renameSync, sleep = pause }: RenameOptions = {}): void {
  for (let waited = 0; ; waited += LOCK_POLL_MS) {
    try {
      return rename(tmp, dest);
    } catch (e) {
      if (!REFUSED.has((e as NodeJS.ErrnoException).code ?? "") || waited >= LOCK_WAIT_MS) {
        if (dropTmp) fs.rmSync(tmp, { force: true });
        throw e;
      }
    }
    sleep(LOCK_POLL_MS);
  }
}

/** Temp file beside `file` + renameRetry: a reader sees the old file or the new one, never half. The one JS writer of a state file; throws like renameRetry. */
export function writeFileAtomic(file: string, data: string | NodeJS.ArrayBufferView, opts?: RenameOptions): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  renameRetry(tmp, file, opts);
}
