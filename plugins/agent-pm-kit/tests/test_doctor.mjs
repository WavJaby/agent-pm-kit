// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CHECKS, validateRegistry } from "../lib/doctor-checks.ts";
import { runChecks } from "../lib/doctor.ts";
import { PLUGIN, PLUGIN_VERSION, withHome } from "./harness.mjs";
import { nameRe } from "../lib/redact.ts";

const ENTRY = path.join(PLUGIN, "skills", "doctor", "scripts", "doctor.mjs");
const fix = { kind: "offer", action: "run the documented repair", owner: "agent-pm-kit" };
const check = (id, run, { group = "base", timeoutMs = 1000, status = "pass" } = {}) => ({
  id, group, cost: "ro", timeoutMs, symptoms: [], fix,
  run: async (ctx) => run(ctx, status),
});

test("runChecks: races, limits concurrency, keeps registry order, and bounds detail", { timeout: 5000 }, async () => {
  let active = 0;
  let maxActive = 0;
  let activeSelftests = 0;
  let maxSelftests = 0;
  const finished = [];
  const counted = (id, fn = () => ({ status: "pass" }), group = "base") => check(id, async (ctx) => {
    active++;
    if (group === "selftests") {
      activeSelftests++;
      maxSelftests = Math.max(maxSelftests, activeSelftests);
    }
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise((resolve) => setTimeout(resolve, id === "slow-first" ? 100 : 20));
      finished.push(id);
      return fn(ctx);
    } finally {
      active--;
      if (group === "selftests") activeSelftests--;
    }
  }, { group });
  const checks = [
    counted("slow-first"),
    counted("warn", () => ({ status: "warn", reason: "needs review", fix: { kind: "report", action: "send the report", owner: "user" } })),
    counted("fail", () => ({ status: "fail", reason: "broken" })),
    counted("throw", () => { throw new Error("boom\nstack line"); }),
    check("timeout", () => new Promise(() => {}), { timeoutMs: 200 }),
    counted("large", () => ({ status: "pass", detail: "x".repeat(3000) })),
    counted("self-a", undefined, "selftests"),
    counted("self-b", undefined, "selftests"),
    counted("self-c", undefined, "selftests"),
  ];
  const ctx = { root: ".", state: ".", cfg: ".", cwd: ".", uv: null, probePoll: false, since: null, signal: new AbortController().signal };
  const started = Date.now();
  const rows = await runChecks(checks, ctx);
  assert.ok(Date.now() - started < 2000);
  assert.ok(maxActive <= 4, `max active checks was ${maxActive}`);
  assert.ok(maxSelftests <= 2, `max active selftests was ${maxSelftests}`);
  assert.notEqual(finished[0], "slow-first", "the slow first row should finish after a later row");
  assert.deepEqual(rows.map((row) => row.id), checks.map((item) => item.id));
  assert.deepEqual(rows.map((row) => row.status), ["pass", "warn", "fail", "fail", "fail", "pass", "pass", "pass", "pass"]);
  assert.equal(rows[1].fix.action, "send the report");
  assert.equal(rows[0].fix, null);
  assert.equal(rows[3].reason, "check error: boom");
  assert.equal(rows[4].reason, "timeout 0.2 s");
  assert.equal(rows[5].detail.length, 2000);
  assert.ok(rows[5].detail.endsWith("(cut)"));
});

test("validateRegistry: ids, symptoms, fix kinds, and bounds; real registry is valid", () => {
  assert.doesNotThrow(() => validateRegistry(CHECKS));
  assert.throws(() => validateRegistry([CHECKS[0], CHECKS[0]]), /duplicate id/);
  assert.throws(() => validateRegistry([{ ...CHECKS[0], symptoms: ["unknown-tag"] }]), /unknown symptom/);
  assert.throws(() => validateRegistry([{ ...CHECKS[0], timeoutMs: 0 }]), /timeout must be > 0/);
  assert.throws(() => validateRegistry([{ ...CHECKS[0], fix: { kind: "other", action: "x", owner: "x" } }]), /invalid fix kind/);
});

test("doctor CLI: prereq fail in empty PATH, unknown check, and list checks", () => withHome(({ home, run }) => {
  const emptyPath = path.join(home, "empty-path");
  fs.mkdirSync(emptyPath);
  const missing = run(ENTRY, ["--check", "prereq"], { extraEnv: { PATH: emptyPath } });
  assert.equal(missing.rc, 1, missing.err);
  const result = JSON.parse(missing.out);
  assert.equal(result.checks[0].status, "fail");
  for (const name of ["uv", "claude", "git", "node"]) assert.match(result.checks[0].reason, new RegExp(name));

  const unknown = run(ENTRY, ["--check", "no-such"]);
  assert.equal(unknown.rc, 2);
  assert.match(unknown.err, /prereq/);

  const listed = run(ENTRY, ["--list-checks"]);
  assert.equal(listed.rc, 0, listed.err);
  const checks = JSON.parse(listed.out);
  assert.ok(checks.length >= 3);
  assert.equal(new Set(checks.map((item) => item.id)).size, checks.length);
}));

test("doctor CLI: Windows claude.cmd runs quoted and unsafe shim paths are not tested", { skip: process.platform !== "win32" }, () => withHome(({ home, run }) => {
  const shimDir = path.join(home, "command shim");
  fs.mkdirSync(shimDir);
  fs.writeFileSync(path.join(shimDir, "claude.cmd"), "@echo off\r\necho claude cmd shim\r\nexit /b 0\r\n", "utf8");
  const checked = run(ENTRY, ["--check", "plugin-validate"], { extraEnv: { PATH: shimDir } });
  const checkedRow = JSON.parse(checked.out).checks[0];
  assert.equal(checked.rc, 0, JSON.stringify({ checkedRow, err: checked.err }));
  assert.equal(checkedRow.status, "pass", JSON.stringify(checkedRow));

  const unsafeDir = path.join(home, "unsafe%dir");
  fs.mkdirSync(unsafeDir);
  fs.writeFileSync(path.join(unsafeDir, "claude.cmd"), "@echo off\r\nexit /b 0\r\n", "utf8");
  const unsafe = run(ENTRY, ["--check", "plugin-validate"], { extraEnv: { PATH: unsafeDir } });
  const row = JSON.parse(unsafe.out).checks[0];
  assert.equal(row.status, "not tested");
  assert.equal(row.reason, "path not safe for cmd.exe");
}));

test("doctor CLI: hook errors are scoped to the installed version", () => withHome(({ state, write, run }) => {
  const current = { t: "2026-12-10T01:02:03.000Z", hook: "SessionStart", msg: "current error", frame: "at current", version: PLUGIN_VERSION };
  const old = { ...current, t: "2026-12-09T01:02:03.000Z", version: "0.0.1" };
  write(".agent-pm-kit/hook-errors.log", `${JSON.stringify(current)}\n${JSON.stringify(old)}\n`);
  const warn = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(warn.rc, 0, warn.err);
  const warned = JSON.parse(warn.out).checks[0];
  assert.equal(warned.status, "warn");
  assert.match(warned.reason, /^1 since /);
  assert.equal(warned.detail.rows.length, 1);

  write(".agent-pm-kit/hook-errors.log", `${JSON.stringify(old)}\n`);
  const pass = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(pass.rc, 0, pass.err);
  assert.equal(JSON.parse(pass.out).checks[0].status, "pass");
  assert.ok(fs.statSync(state).isDirectory());
}));

test("doctor CLI: markdown redacts fake selftest output, including a cut-safe table cell", () => withHome(({ home, state, write, run }) => {
  const email = "someone@" + "y.io";
  const hex = "7bc0261905eb";
  const uuid = "0e69b4ff-1111-4222-8333-444455556666";
  const token = "sk-" + "ant-" + "abcdefghijklmnop";
  const input = ["PASS fake", `${home}/mark`, home.replace(/\\/g, "/"), email, hex, uuid, token].join(" ");
  const fake = write("fake.mjs", `console.log(${JSON.stringify(input)});\n`);
  const report = path.join(home, "install.md");
  const r = run(ENTRY, ["--fake-selftest", fake, "--md", report]);
  const result = JSON.parse(r.out);
  assert.ok(result.checks.some((row) => row.id === "selftest:fake"), r.err);
  assert.ok(fs.readFileSync(report, "utf8").includes("PASS fake"));

  const md = fs.readFileSync(report, "utf8");
  for (const expected of ["~/mark", "<email>", "<hex>", "<uuid>", "<token>"]) assert.ok(md.includes(expected), expected);
  for (const raw of [home, home.replace(/\\/g, "/"), email, hex, uuid, token]) assert.ok(!md.includes(raw), raw);
  const host = os.hostname();
  assert.equal(nameRe(host).test(md), false, `host name remained in report: ${host}`);
  const basename = path.basename(home);
  assert.equal(nameRe(basename).test(md), false, `home name remained in report: ${basename}`);
  assert.ok(fs.existsSync(path.join(state, "doctor")));
}));

test("doctor CLI: crashed fake selftest reports the exception instead of earlier PASS output", () => withHome(({ home, write, run }) => {
  const fake = write("crash.mjs", "console.log('PASS part one ' + 'long output '.repeat(1000));\nthrow new TypeError('synthetic crash');\n");
  const report = path.join(home, "crash.md");
  const r = run(ENTRY, ["--fake-selftest", fake, "--check", "selftest:crash", "--md", report]);
  assert.equal(r.rc, 1);
  const row = JSON.parse(r.out).checks[0];
  assert.equal(row.status, "fail");
  assert.equal(row.detail.rc, 1);
  const md = fs.readFileSync(report, "utf8");
  assert.match(md, /\| crash \| 1 \|/);
  assert.match(md, /TypeError: synthetic crash/);
  assert.doesNotMatch(md, /PASS part one/);
}));

test("doctor CLI: history compares same ids and keeps only ten newest files", () => withHome(({ state, write, run }) => {
  const old = { t: "2026-12-09T01:02:03.000Z", hook: "SessionStart", msg: "old error", frame: "", version: "0.0.1" };
  write(".agent-pm-kit/hook-errors.log", `${JSON.stringify(old)}\n`);
  const first = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(first.rc, 0, first.err);
  const second = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(second.rc, 0, second.err);
  const history = path.join(state, "doctor");
  assert.equal(fs.readdirSync(history).filter((file) => file.endsWith(".json")).length, 2);

  fs.rmSync(history, { recursive: true, force: true });
  fs.mkdirSync(history, { recursive: true });
  const seeded = { version: PLUGIN_VERSION, started: "2026-01-01T00:00:00.000Z", seconds: 0, host: { os: "test", release: "test", arch: "test", node: "22.0.0" }, counts: { pass: 0, warn: 0, fail: 0, "not tested": 0 }, checks: [] };
  for (let index = 0; index < 11; index++) {
    const stamp = `20260101T0000${String(index).padStart(2, "0")}000Z-${1000 + index}.json`;
    fs.writeFileSync(path.join(history, stamp), JSON.stringify(seeded));
  }
  const pruned = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(pruned.rc, 0, pruned.err);
  assert.equal(fs.readdirSync(history).filter((file) => file.endsWith(".json")).length, 10);
}));

test("doctor CLI: history records a prior status change", () => withHome(({ state, write, run }) => {
  const old = { t: "2026-12-09T01:02:03.000Z", hook: "SessionStart", msg: "old error", frame: "", version: "0.0.1" };
  write(".agent-pm-kit/hook-errors.log", `${JSON.stringify(old)}\n`);
  const pass = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(pass.rc, 0, pass.err);
  const current = { ...old, t: "2026-12-10T01:02:03.000Z", version: PLUGIN_VERSION };
  write(".agent-pm-kit/hook-errors.log", `${JSON.stringify(current)}\n`);
  const warn = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(warn.rc, 0, warn.err);
  const row = JSON.parse(warn.out).checks[0];
  assert.equal(row.status, "warn");
  assert.equal(row.was, "pass");
  assert.equal(fs.readdirSync(path.join(state, "doctor")).length, 2);
}));

test("doctor CLI: history write failures warn once without changing the check exit", () => withHome(({ state, run }) => {
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "doctor"), "not a directory", "utf8");
  const result = run(ENTRY, ["--check", "hook-errors"]);
  assert.equal(result.rc, 0, result.err);
  assert.equal((result.err.match(/^doctor: history not written:/gm) ?? []).length, 1);
  assert.equal(JSON.parse(result.out).checks[0].status, "pass");
}));

test("doctor file-report: empty PATH emits a redacted GitHub URL", () => withHome(({ home, run }) => {
  const report = path.join(home, "report.md");
  fs.writeFileSync(report, `${home}/mark\nsomeone@${"y.io"}\n`, "utf8");
  const emptyPath = path.join(home, "empty-path");
  fs.mkdirSync(emptyPath);
  const result = run(ENTRY, ["file-report", report, "--repo", "someone/agent-pm-kit"], { extraEnv: { PATH: emptyPath } });
  assert.equal(result.rc, 0, result.err);
  const output = JSON.parse(result.out);
  assert.equal(output.filed, null);
  assert.ok(output.url.startsWith("https://github.com/someone/agent-pm-kit/issues/new?labels=install-report"));
  assert.ok(!output.url.toLowerCase().includes(path.basename(home).toLowerCase()));
  assert.ok(!output.url.includes("y.io"));
}));
