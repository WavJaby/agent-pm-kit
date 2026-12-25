// SPDX-License-Identifier: MIT
// lib/run-tool-core.ts of the tree under test (source, or the release's own file under --built): runBounded, runInWorker; lib/which.ts findExecutable.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { findExecutable } from "../lib/which.ts";
import { PLUGIN, SOURCE_PLUGIN } from "./harness.mjs";

const { runBounded, runInWorker } = await import(pathToFileURL(path.join(PLUGIN, "lib", PLUGIN === SOURCE_PLUGIN ? "run-tool-core.ts" : "run-tool-core.mjs")).href);

const pidAlive = (pid) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
};

// Child and grandchild both sleep this long. Without a kill, runBounded resolves only when the child exits: >= CHILD_LIFE_MS after start.
// So elapsed < CHILD_LIFE_MS proves the tree kill ended the run; no slack needed. timedOut alone does not: the timer sets it even if the kill fails.
const CHILD_LIFE_MS = 60000;

test("runBounded: timeout kills the process tree including a sleeping grandchild", async () => {
  const childScript = [
    'const { spawn } = require("node:child_process");',
    // Windows: detached opts gc out of libuv's kill-on-close job object (as a launcher that starts its program does); POSIX: non-detached keeps gc in child's process group.
    `const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, ${CHILD_LIFE_MS})"], { stdio: "ignore", detached: process.platform === "win32", windowsHide: true });`,
    'gc.once("spawn", () => { process.stdout.write(gc.pid + "\\n"); });',
    `setTimeout(() => {}, ${CHILD_LIFE_MS});`,
  ].join(" ");
  const t0 = performance.now();
  const r = await runBounded([process.execPath, "-e", childScript], { timeoutMs: 2000 });
  const elapsed = performance.now() - t0;
  assert.equal(r.timedOut, true);
  assert.ok(elapsed < CHILD_LIFE_MS, `expected the kill before the child's own ${CHILD_LIFE_MS} ms sleep ended, took ${Math.round(elapsed)} ms`);
  const pid = Number(r.stdout.trim());
  assert.ok(Number.isInteger(pid) && pid > 0, `expected grandchild pid on stdout, got ${JSON.stringify(r.stdout)}`);
  try {
    const deadline = Date.now() + 5000;
    while (pidAlive(pid) && Date.now() < deadline) await delay(50);
    assert.equal(pidAlive(pid), false, `grandchild pid ${pid} survived timeout`);
  } finally {
    if (pidAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  }
});

test("runBounded: missing executable resolves with status null and ENOENT error without throwing", async () => {
  const r = await runBounded(["no-such-exe-xyz"], { timeoutMs: 5000 });
  assert.equal(r.status, null);
  assert.equal(r.timedOut, false);
  assert.match(r.error ?? "", /ENOENT/);
});

test("runBounded: abort kills a running child and an already-aborted signal starts none", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-abort-"));
  const marker = path.join(dir, "started");
  try {
    const preAborted = new AbortController();
    preAborted.abort();
    const skipped = await runBounded([process.execPath, "-e", `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "started")`], { signal: preAborted.signal });
    assert.equal(skipped.timedOut, true);
    assert.equal(skipped.status, null);
    assert.equal(fs.existsSync(marker), false);

    const controller = new AbortController();
    const pending = runBounded([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { signal: controller.signal });
    await delay(100);
    controller.abort();
    const stopped = await pending;
    assert.equal(stopped.timedOut, true);
    assert.equal(stopped.error, null);
    const timeout = await runBounded([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 100 });
    assert.equal(timeout.timedOut, true);
    assert.equal(stopped.status, timeout.status);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runBounded: multibyte UTF-8 split across stdout pipe chunks decodes without U+FFFD", async () => {
  const expected = "é".repeat(40000);
  const r = await runBounded([process.execPath, "-e", 'process.stdout.write("\\u00e9".repeat(40000))'], { timeoutMs: 10000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.timedOut, false);
  assert.equal(r.error, null);
  assert.equal(r.stdout.includes("\uFFFD"), false);
  assert.equal(r.stdout, expected);
});

test("findExecutable: Windows returns {exe: null, shim} when PATH holds only x.cmd", { skip: process.platform !== "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "which-win-"));
  const prevPath = process.env.PATH;
  try {
    const cmd = path.join(dir, "x.cmd");
    fs.writeFileSync(cmd, "@echo off\r\n");
    process.env.PATH = dir;
    assert.deepEqual(findExecutable("x"), { exe: null, shim: cmd });
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("findExecutable: POSIX ignores a non-executable file on PATH", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "which-posix-"));
  const prevPath = process.env.PATH;
  try {
    const file = path.join(dir, "x");
    fs.writeFileSync(file, "#!/bin/sh\n");
    fs.chmodSync(file, 0o644);
    process.env.PATH = dir;
    assert.deepEqual(findExecutable("x"), { exe: null, shim: null });
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// runInWorker. The source tree holds x.ts, a release only the built x.mjs: both shapes are asked for as "x.ts".
const WORKER_FIXTURE = {
  ts: "export const add = (a: number, b: number): number => a + b;\n",
  mjs: "export const add = (a, b) => a + b;\n",
};
const WORKER_FAILS = `
export const nothing = () => {};
export const spin = (shared) => { const n = new Int32Array(shared); for (;;) Atomics.add(n, 0, 1); };
export const boom = () => { throw new RangeError("boom text"); };
export const reject = async () => { throw new Error("late text"); };
export const uncloneable = () => () => {};
export const quit = () => process.exit(3);
export const stray = () => new Promise(() => { setTimeout(() => { throw new Error("stray text"); }, 0); });
export const notAFunction = 1;
`;
const WORKER_MS = 30_000; // ends a hang only; a thread starts and answers in well under 1 s
const withModule = async (files, fn) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-worker-"));
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    return await fn(path.join(dir, "x.ts"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

for (const shape of ["ts", "mjs"])
  test(`runInWorker: returns the value of a module that exists as .${shape}`, () =>
    withModule({ [`x.${shape}`]: WORKER_FIXTURE[shape] }, async (module) => {
      assert.deepEqual(await runInWorker(module, "add", [2, 3], WORKER_MS), { ok: true, value: 5 });
    }));

test("runInWorker: a spinning thread is reported at the bound and stops running", () =>
  withModule({ "x.mjs": WORKER_FAILS }, async (module) => {
    const shared = new SharedArrayBuffer(4);
    const count = new Int32Array(shared);
    const r = await runInWorker(module, "spin", [shared], 2000);
    assert.equal(r.ok, false);
    assert.equal(r.failure, "timeout");
    assert.match(r.error, /#spin passed its 2000 ms bound/);
    assert.notEqual(Atomics.load(count, 0), 0, "the thread never reached the loop: the bound was spent on its start");
    const deadline = Date.now() + 5000;
    let last;
    do {
      last = Atomics.load(count, 0);
      await delay(100);
    } while (Atomics.load(count, 0) !== last && Date.now() < deadline);
    assert.equal(Atomics.load(count, 0), last, "the thread still counts after the bound");
  }));

test("runInWorker: every failure is named, and an undefined value is still ok", () =>
  withModule({ "x.mjs": WORKER_FAILS }, async (module) => {
    assert.deepEqual(await runInWorker(module, "nothing", [], WORKER_MS), { ok: true, value: undefined });
    const cases = [
      ["boom", [], "throw", /RangeError: boom text/],
      ["reject", [], "throw", /late text/],
      ["uncloneable", [], "throw", /could not be cloned/],
      ["notAFunction", [], "throw", /notAFunction is not a function exported by/],
      ["quit", [], "crash", /thread exited \(3\) without an answer/],
      ["stray", [], "crash", /stray text/],
      ["nothing", [() => {}], "crash", /did not start: .*could not be cloned/],
    ];
    for (const [fn, args, failure, error] of cases) {
      const r = await runInWorker(module, fn, args, WORKER_MS);
      assert.deepEqual([r.ok, r.failure], [false, failure], fn);
      assert.match(r.error, error, fn);
    }
    const absent = await runInWorker(path.join(path.dirname(module), "absent.ts"), "f", [], WORKER_MS);
    assert.deepEqual([absent.ok, absent.failure], [false, "throw"]);
    assert.match(absent.error, /absent\.mjs/);
  }));
