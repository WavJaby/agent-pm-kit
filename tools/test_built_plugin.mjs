// SPDX-License-Identifier: MIT
// Exercise the shipped hook registrations and CLI paths with isolated homes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN, SOURCE_PLUGIN, hook, rows, startPayload, stopPayload, withHome } from "../plugins/agent-pm-kit/tests/harness.mjs";

assert.notEqual(PLUGIN, SOURCE_PLUGIN, "run the manifest tests against the built plugin");
const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
const extraEnv = { CLAUDE_PLUGIN_ROOT: PLUGIN };
const worker = { agent_id: "distribution-test" }; // fixture home has no project for the PM migration check

for (const [event, groups] of Object.entries(hooks)) {
  for (const group of groups) {
    for (const command of group.hooks) {
      const [entry, ...args] = command.args.map((arg) => arg.replaceAll("${CLAUDE_PLUGIN_ROOT}", PLUGIN));
      test(`distribution: ${event} ${path.basename(entry)} ${args.join(" ")}`.trimEnd(), () => withHome(({ home, state, run }) => {
        assert.equal(command.command, "node");
        const input = event === "Stop" ? stopPayload(home, worker) : startPayload(home, "startup", { ...worker, hook_event_name: event });
        const result = run(entry, args, { cwd: home, input, extraEnv });
        assert.equal(result.rc, 0, result.err);
        assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false, result.err);
      }));
    }
  }
}

test("distribution: installed launcher finds the bundled Python runner", () => withHome(({ home, state, run }) => {
  const bootstrap = run(hook("bootstrap.mjs"), [], { cwd: home, input: startPayload(home, "startup", worker), extraEnv });
  assert.equal(bootstrap.rc, 0, bootstrap.err);
  const sample = run(path.join(state, "launch.mjs"), ["sample", "--help"], { cwd: home });
  assert.equal(sample.rc, 0, sample.err);
  assert.match(sample.out, /usage: quota_sample\.py/);
}));

test("distribution: detach entry runs the child and reports its exit", () => withHome(({ home, state, run }) => {
  const childExit = 7;
  const result = run(path.join(PLUGIN, "lib", "detach.mjs"), [process.execPath, "-e", `process.exit(${childExit})`], { cwd: home });
  assert.equal(result.rc, childExit, result.err);
  assert.match(rows(path.join(state, "hook-errors.log"))[0].msg, new RegExp(`exit ${childExit}`));
}));
