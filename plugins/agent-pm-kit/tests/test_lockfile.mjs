// SPDX-License-Identifier: MIT
// lib/lockfile.ts renameRetry / writeFileAtomic: a refused rename is retried up to the bound, then the temp is removed and the error thrown (the JS half of _paths.replace; test_config.py has the Python side).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acquire, LOCK_POLL_MS, LOCK_WAIT_MS, release, renameRetry, writeFileAtomic } from "../lib/lockfile.ts";

const refused = (code) => Object.assign(new Error(code), { code });
/** rename seam failing `times` times with `code`, then real; counts attempts and the sleeps between them. */
function seam(times, code = "EPERM") {
  const s = { attempts: 0, sleeps: 0 };
  s.rename = (a, b) => { if (++s.attempts <= times) throw refused(code); fs.renameSync(a, b); };
  s.sleep = (ms) => { assert.equal(ms, LOCK_POLL_MS); s.sleeps++; };
  return s;
}
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lockfile-"));

test("writeFileAtomic: a refused rename is retried, then the file is the new content and no temp is left", () => {
  const d = tmpDir(), f = path.join(d, "s.json"), s = seam(3);
  try {
    writeFileAtomic(f, "new", s);
    assert.deepEqual([fs.readFileSync(f, "utf8"), s.attempts, s.sleeps, fs.readdirSync(d)], ["new", 4, 3, ["s.json"]]);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("renameRetry: refused for good -> throws after 1 + LOCK_WAIT_MS / LOCK_POLL_MS attempts, temp removed, target untouched", () => {
  const d = tmpDir(), f = path.join(d, "s.json"), s = seam(Infinity, "EBUSY");
  try {
    fs.writeFileSync(f, "old");
    assert.throws(() => writeFileAtomic(f, "new", s), { code: "EBUSY" });
    assert.deepEqual([s.attempts, fs.readFileSync(f, "utf8"), fs.readdirSync(d)], [1 + LOCK_WAIT_MS / LOCK_POLL_MS, "old", ["s.json"]]);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("acquire: a delete-pending lock (EPERM on Windows) counts as held; past waitMs the denial throws", { skip: process.platform !== "win32" }, () => {
  const d = tmpDir(), lock = path.join(d, "x.lock"), real = fs.openSync;
  let calls = 0, times = 3;
  fs.openSync = (...a) => { if (++calls <= times) throw refused("EPERM"); return real(...a); };
  try {
    assert.deepEqual([acquire(lock, LOCK_WAIT_MS), calls], [true, 4]);
    release(lock);
    [calls, times] = [0, Infinity];
    assert.throws(() => acquire(lock, 2 * LOCK_POLL_MS), { code: "EPERM" });
    assert.ok(!fs.existsSync(lock));
  } finally {
    fs.openSync = real;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test("acquire: note lines follow the owner PID, which still decides", () => {
  const d = tmpDir(), lock = path.join(d, "x.lock");
  try {
    assert.ok(acquire(lock, 0, () => true, "a\nb"));
    assert.equal(fs.readFileSync(lock, "utf8"), `${process.pid}\na\nb`);
    assert.equal(acquire(lock, 0, (pid) => pid === process.pid), false);
    assert.equal(acquire(lock, LOCK_POLL_MS, () => false), true, "a dead owner's lock is retaken");
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("renameRetry: another error throws at once; dropTmp false keeps the source", () => {
  const d = tmpDir(), a = path.join(d, "a"), b = path.join(d, "b");
  try {
    fs.writeFileSync(a, "x");
    const s = seam(Infinity, "ENOENT");
    assert.throws(() => renameRetry(a, b, s), { code: "ENOENT" });
    assert.deepEqual([s.attempts, fs.existsSync(a)], [1, false]);
    fs.writeFileSync(a, "x");
    assert.throws(() => renameRetry(a, b, { ...seam(Infinity), dropTmp: false }), { code: "EPERM" });
    assert.ok(fs.existsSync(a));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
