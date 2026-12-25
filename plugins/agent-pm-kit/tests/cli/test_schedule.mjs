// SPDX-License-Identifier: MIT
// schedule: usage errors and render, black-box through tests/tool.mjs on a temp home. Never install, uninstall or status: they reach the host's scheduler.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const schedule = (h, ...args) => {
  const [cmd, ...pre] = tool("schedule");
  return h.exec(cmd, [...pre, ...args]);
};

test("a bare install exits 2, names the jobs and writes nothing", () =>
  withHome((h) => {
    const r = schedule(h, "install");
    assert.equal(r.rc, 2);
    assert.match(r.err, /install needs --job sample or --job keepalive or --job weekly: one per command/);
    assert.ok(!fs.existsSync(h.state));
  }));

test("no mode, an unknown mode, job or OS exit 2; --help exits 0", () =>
  withHome((h) => {
    for (const args of [[], ["remove"], ["render", "--job", "nope"], ["render", "--os", "beos"]]) assert.equal(schedule(h, ...args).rc, 2, args.join(" "));
    assert.equal(schedule(h, "--help").rc, 0);
  }));

test("render prints every file of the asked OS and job, writes nothing", () =>
  withHome((h) => {
    const files = (...args) => {
      const r = schedule(h, "render", ...args);
      assert.equal(r.rc, 0, r.err);
      return [...r.out.matchAll(/^--- (.+?)\r?$/gm)].map((m) => m[1]);
    };
    assert.deepEqual(files("--os", "windows"), ["agent-pm-kit-sample.xml", "agent-pm-kit-keepalive.xml", "agent-pm-kit-weekly.xml"]);
    assert.deepEqual(files("--os", "darwin", "--job", "weekly"), ["agent-pm-kit.weekly.plist"]);
    assert.deepEqual(files("--os", "linux", "--job", "sample", "--prefix", "t-x"), ["t-x-sample.service", "t-x-sample.timer"]);
    assert.match(schedule(h, "render", "--os", "cron", "--job", "keepalive").out, /^\*\/4 \* \* \* \* PATH=/);
    assert.ok(!fs.existsSync(h.state));
  }));
