// SPDX-License-Identifier: MIT
// lib/run-tool.mjs runBounded + lib/which.ts findExecutable.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runBounded } from "../lib/run-tool.mjs";
import { findExecutable } from "../lib/which.ts";

const pidAlive = (pid) => {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e?.code === "EPERM"; }
};

// Child and grandchild both sleep this long. Without a kill, runBounded resolves only when the child exits: >= CHILD_LIFE_MS after start.
// So elapsed < CHILD_LIFE_MS proves the tree kill ended the run; no slack needed. timedOut alone does not: the timer sets it even if the kill fails.
const CHILD_LIFE_MS = 60000;

test("runBounded: timeout kills the process tree including a sleeping grandchild", async () => {
  const childScript = [
    'const { spawn } = require("node:child_process");',
    // Windows: detached opts gc out of libuv's kill-on-close job object (as uv -> python does); POSIX: non-detached keeps gc in child's process group.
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
      try { process.kill(pid, "SIGKILL"); } catch { }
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
