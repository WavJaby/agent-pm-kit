// SPDX-License-Identifier: MIT
// lease: take / renew / busy / expiry / release / --force / show, exit codes 0 1 2, two processes on one lease. Black-box through tests/tool.mjs on a temp home.
// Expected values are literals from the documented behaviour (--help, the module docstring, SKILL.md "Several PM sessions"), never a run of the tool.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const MIN = 60_000;
const HOUR = 60 * MIN;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const ms = (s) => Date.parse(s);
// stdout with LF line ends: Python's print writes CRLF on Windows
const lease = (h, args, extraEnv = {}) => {
  const [cmd, ...pre] = tool("lease");
  const r = h.exec(cmd, [...pre, ...args], { extraEnv });
  return { ...r, out: r.out.replace(/\r\n/g, "\n") };
};
const file = (dir, resource) => path.join(dir, `${resource}.json`);
const read = (dir, resource) => JSON.parse(fs.readFileSync(file(dir, resource), "utf8"));
const put = (dir, resource, body) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file(dir, resource), typeof body === "string" ? body : JSON.stringify({ resource, ...body }));
};

test("take: taken line, lease file with the given length and note", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    const r = lease(h, ["--dir", dir, "take", "phone", "--holder", "api-pm", "--for", "30m", "--note", "flash"]);
    assert.equal(r.rc, 0, r.err);
    const f = read(dir, "phone");
    assert.deepEqual([f.resource, f.holder, f.note], ["phone", "api-pm", "flash"]);
    assert.match(f.since, ISO);
    assert.equal(ms(f.until) - ms(f.since), 30 * MIN);
    assert.equal(r.out, `taken: phone held by api-pm since ${f.since} until ${f.until} (flash)\n`);
  }));

test("take: default length 2h; default dir is <home>/.agent-pm-kit/leases", () =>
  withHome((h) => {
    const r = lease(h, ["take", "dev", "--holder", "a"]);
    assert.equal(r.rc, 0, r.err);
    const f = JSON.parse(fs.readFileSync(path.join(h.home, ".agent-pm-kit", "leases", "dev.json"), "utf8"));
    assert.equal(ms(f.until) - ms(f.since), 2 * HOUR);
  }));

test("busy: another holder's live lease -> exit 1 and the holder; same holder renews and keeps since", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    assert.equal(lease(h, ["--dir", dir, "take", "phone", "--holder", "api-pm", "--for", "30m", "--note", "flash"]).rc, 0);
    const first = read(dir, "phone");
    const busy = lease(h, ["--dir", dir, "take", "phone", "--holder", "ui-pm"]);
    assert.equal(busy.rc, 1, busy.err);
    assert.equal(busy.out, `busy: phone held by api-pm since ${first.since} until ${first.until} (flash)\n`);
    assert.equal(read(dir, "phone").holder, "api-pm"); // a busy take writes nothing
    const before = Date.now();
    const renew = lease(h, ["--dir", dir, "take", "phone", "--holder", "api-pm", "--for", "2h"]);
    const after = Date.now();
    assert.equal(renew.rc, 0, renew.err);
    const f = read(dir, "phone");
    assert.equal(f.since, first.since); // renew keeps since
    assert.ok(ms(f.until) >= Math.floor(before / 1000) * 1000 + 2 * HOUR && ms(f.until) <= Math.floor(after / 1000) * 1000 + 2 * HOUR, f.until);
  }));

test("expiry: a lease past until is free; another holder takes it with a new since", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    put(dir, "phone", { holder: "api-pm", since: "2020-01-01T00:00:00Z", until: "2020-01-01T01:00:00Z", note: "old" });
    const r = lease(h, ["--dir", dir, "take", "phone", "--holder", "ui-pm"]);
    assert.equal(r.rc, 0, r.err);
    const f = read(dir, "phone");
    assert.equal(f.holder, "ui-pm");
    assert.notEqual(f.since, "2020-01-01T00:00:00Z");
  }));

test("unreadable lease file counts as free", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    put(dir, "host", "{broken");
    assert.equal(lease(h, ["--dir", dir, "take", "host", "--holder", "ui-pm"]).rc, 0);
    assert.equal(read(dir, "host").holder, "ui-pm");
  }));

test("release: only the holder; another holder's live lease stays (exit 1); --force by the manager; absent is ok", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    assert.equal(lease(h, ["--dir", dir, "take", "port-8080", "--holder", "api-pm", "--for", "1d"]).rc, 0);
    const busy = lease(h, ["--dir", dir, "release", "port-8080", "--holder", "ui-pm"]);
    assert.equal(busy.rc, 1, busy.err);
    assert.match(busy.out, /^busy: port-8080 held by api-pm since \S+ until \S+\n$/);
    assert.ok(fs.existsSync(file(dir, "port-8080")));
    const forced = lease(h, ["--dir", dir, "release", "port-8080", "--holder", "ui-pm", "--force"]);
    assert.equal(forced.rc, 0, forced.err);
    assert.equal(forced.out, "released: port-8080\n");
    assert.ok(!fs.existsSync(file(dir, "port-8080")));
    const absent = lease(h, ["--dir", dir, "release", "port-8080", "--holder", "api-pm"]);
    assert.deepEqual([absent.rc, absent.out], [0, "released: port-8080\n"]);
  }));

test("release by the holder frees it; an expired lease of another holder releases", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    assert.equal(lease(h, ["--dir", dir, "take", "dev", "--holder", "api-pm"]).rc, 0);
    assert.equal(lease(h, ["--dir", dir, "release", "dev", "--holder", "api-pm"]).rc, 0);
    assert.ok(!fs.existsSync(file(dir, "dev")));
    put(dir, "dev", { holder: "api-pm", since: "2020-01-01T00:00:00Z", until: "2020-01-01T01:00:00Z" });
    assert.equal(lease(h, ["--dir", dir, "release", "dev", "--holder", "ui-pm"]).rc, 0);
  }));

test("show: no leases; live and expired lines, expired marked EXPIRED", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    const none = lease(h, ["--dir", dir, "show"]);
    assert.deepEqual([none.rc, none.out], [0, "no leases\n"]);
    put(dir, "dev", { holder: "api-pm", since: "2026-12-01T00:00:00Z", until: "2099-01-01T00:00:00Z", note: "n" });
    put(dir, "old", { holder: "ui-pm", since: "2019-01-01T00:00:00Z", until: "2020-01-01T00:00:00Z", note: "" });
    const r = lease(h, ["--dir", dir, "show"]);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, ["dev  api-pm  since 2026-12-01T00:00:00Z  until 2099-01-01T00:00:00Z  n", "old  ui-pm  since 2019-01-01T00:00:00Z  until 2020-01-01T00:00:00Z  EXPIRED", ""].join("\n"));
  }));

test("names: letters, digits, . _ - up to 64 characters; others exit 2", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    const bad = lease(h, ["--dir", dir, "take", "../x", "--holder", "a"]);
    assert.equal(bad.rc, 2);
    assert.match(bad.err, /use letters, digits, \. _ - \(max 64\)/);
    assert.equal(lease(h, ["--dir", dir, "take", "a".repeat(64), "--holder", "a"]).rc, 0);
    assert.equal(lease(h, ["--dir", dir, "take", "a".repeat(65), "--holder", "a"]).rc, 2);
    assert.equal(lease(h, ["--dir", dir, "take", "dev", "--holder", "bad holder"]).rc, 2);
    assert.ok(!fs.existsSync(path.join(h.home, "x.json")));
  }));

test("duration: N m, h or d; anything else exit 2 and no file", () =>
  withHome((h) => {
    const dir = path.join(h.home, "leases");
    for (const d of ["90m", "2h", "1d"]) assert.equal(lease(h, ["--dir", dir, "take", "dev", "--holder", "a", "--for", d]).rc, 0, d);
    const bad = lease(h, ["--dir", dir, "take", "other", "--holder", "a", "--for", "2w"]);
    assert.equal(bad.rc, 2);
    assert.match(bad.err, /use N m\|h\|d/);
    assert.ok(!fs.existsSync(file(dir, "other")));
  }));

test("usage: no command prints help and exits 0; --help too; missing --holder and unknown command exit 2", () =>
  withHome((h) => {
    const none = lease(h, []);
    assert.equal(none.rc, 0, none.err);
    assert.match(none.out, /^usage: /m);
    assert.equal(lease(h, ["--help"]).rc, 0);
    assert.equal(lease(h, ["--dir", path.join(h.home, "leases"), "take", "phone"]).rc, 2);
    assert.equal(lease(h, ["bogus"]).rc, 2);
  }));

// Another session is between its read and its write (holds the lock); the command under test starts, then that session writes its lease and lets go.
for (const [name, args, want] of [
  ["take of a free name", ["take", "phone", "--holder", "ui-pm"], [1, "api-pm"]],
  ["take of an expired lease", ["take", "phone", "--holder", "ui-pm"], [1, "api-pm"]],
  ["release of an expired lease", ["release", "phone", "--holder", "ui-pm"], [1, "api-pm"]],
]) {
  const before = name.includes("expired");
  test(`${name} beside another session's take: waits for it and sees its lease`, async () => {
    const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lease-lock-")));
    try {
      const dir = path.join(home, "leases"),
        lock = `${file(dir, "phone")}.lock`;
      fs.mkdirSync(dir, { recursive: true });
      if (before) put(dir, "phone", { holder: "old-pm", since: "2020-01-01T00:00:00Z", until: "2020-01-01T01:00:00Z" });
      fs.writeFileSync(lock, "");
      const [cmd, ...pre] = tool("lease");
      const child = spawn(cmd, [...pre, "--dir", dir, ...args], { env: { ...process.env, HOME: home, USERPROFILE: home } });
      const done = new Promise((resolve, reject) => {
        child.on("error", reject);
        child.on("close", resolve);
      });
      await Promise.race([done, new Promise((r) => setTimeout(r, 1500))]);
      put(dir, "phone", { holder: "api-pm", since: "2020-01-01T00:00:00Z", until: "2999-01-01T00:00:00Z" });
      fs.rmSync(lock);
      assert.deepEqual([await done, read(dir, "phone").holder], want);
      assert.deepEqual(fs.readdirSync(dir), ["phone.json"]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}

test("two processes take one lease at the same time: exactly one wins, the others are busy, one file left", async () => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "lease-race-")));
  try {
    const dir = path.join(home, "leases");
    const [cmd, ...pre] = tool("lease");
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CLAUDE_CONFIG_DIR;
    const run = (holder) =>
      new Promise((resolve, reject) => {
        const child = spawn(cmd, [...pre, "--dir", dir, "take", "phone", "--holder", holder], { env });
        let out = "";
        child.stdout.on("data", (b) => {
          out += b;
        });
        child.on("error", reject);
        child.on("close", (rc) => resolve({ holder, rc, out }));
      });
    const results = await Promise.all(["pm-1", "pm-2", "pm-3", "pm-4"].map(run));
    const winners = results.filter((r) => r.rc === 0);
    assert.equal(winners.length, 1, JSON.stringify(results));
    assert.ok(
      results.filter((r) => r !== winners[0]).every((r) => r.rc === 1 && r.out.startsWith("busy: phone held by ")),
      JSON.stringify(results),
    );
    assert.equal(read(dir, "phone").holder, winners[0].holder);
    assert.deepEqual(fs.readdirSync(dir), ["phone.json"]); // no temp file left by any taker
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
