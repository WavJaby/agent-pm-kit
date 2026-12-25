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
// Worktree hooks reject the generic payload (create: cwd is no git repository; remove: no worktree_path) by design: creation fails (1), removal never lets the directory go (2). Behaviour with real payloads: tests/test_worktree_set.mjs.
const REJECTS_GENERIC_PAYLOAD = { WorktreeCreate: 1, WorktreeRemove: 2 };
const worker = { agent_id: "distribution-test" }; // fixture home has no project for the PM migration check

for (const [event, groups] of Object.entries(hooks)) {
  for (const group of groups) {
    for (const command of group.hooks) {
      const [entry, ...args] = command.args.map((arg) => arg.replaceAll("${CLAUDE_PLUGIN_ROOT}", PLUGIN));
      test(`distribution: ${event} ${path.basename(entry)} ${args.join(" ")}`.trimEnd(), () => withHome(({ home, state, run }) => {
        assert.equal(command.command, "node");
        const input = event === "Stop" ? stopPayload(home, worker) : startPayload(home, "startup", { ...worker, hook_event_name: event });
        const result = run(entry, args, { cwd: home, input, extraEnv });
        assert.equal(result.rc, REJECTS_GENERIC_PAYLOAD[event] ?? 0, result.err);
        if (event in REJECTS_GENERIC_PAYLOAD) assert.match(result.err, /^worktree_set: /);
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

test("distribution: own-rules scan knows the platforms' tool names", () => withHome(({ exec, write }) => {
  write(".claude/CLAUDE.md", "# Tools\n\n- patch with apply_patch, read with read_file\n");
  const scan = exec(process.execPath, [path.join(PLUGIN, "tools", "setup.mjs"), "own-rules", "scan"]);
  assert.equal(scan.rc, 0, scan.err);
  const signals = JSON.parse(scan.out).flatMap((row) => row.signals.map((s) => [s.platform, s.name]));
  assert.deepEqual(signals, [["antigravity", "read_file"], ["codex", "apply_patch"]]);
}));

test("distribution: detach entry runs the child and reports its exit", () => withHome(({ home, state, run }) => {
  const childExit = 7;
  const result = run(path.join(PLUGIN, "lib", "detach.mjs"), [process.execPath, "-e", `process.exit(${childExit})`], { cwd: home });
  assert.equal(result.rc, childExit, result.err);
  assert.match(rows(path.join(state, "hook-errors.log"))[0].msg, new RegExp(`exit ${childExit}`));
}));

test("distribution: transcript CLI and scan use the bundled classifier", () => withHome(({ home, run, exec, write }) => {
  const transcript = write("de5340d9.jsonl", `${JSON.stringify({
    type: "user",
    uuid: "b1000002",
    promptId: "b1000001",
    promptSource: "sdk",
    timestamp: "2026-12-12T00:00:00.000Z",
    message: { role: "user", content: "built-tree message" },
  })}\n`);
  const result = run(path.join(PLUGIN, "lib", "transcripts.mjs"), ["messages", transcript], { cwd: home });
  assert.equal(result.rc, 0, result.err);
  const output = JSON.parse(result.out);
  assert.deepEqual(output.messages.map(({ key, text }) => [key, text]), [["de5340d9.b1000001", "built-tree message"]]);
  assert.deepEqual(output.notices, []);
  const scanCode = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(path.join(PLUGIN, "skills", "project-docs", "tools"))})`,
    "from pathlib import Path",
    "from _transcripts import scan",
    `messages, _ = scan(["de5340d9.b1000001"], None, paths={"de5340d9": Path(${JSON.stringify(transcript)})})`,
    "print(json.dumps(messages))",
  ].join("\n");
  const scanned = exec("python", ["-c", scanCode]);
  assert.equal(scanned.rc, 0, scanned.err);
  const records = JSON.parse(scanned.out)["de5340d9.b1000001"];
  assert.deepEqual(records.map(({ key, ts, uuid }) => [key, ts, uuid]), [["de5340d9.b1000001", "2026-12-12T00:00:00.000Z", "b1000002"]]);
  assert.deepEqual(Object.keys(records[0]).sort(), ["key", "parts", "ts", "uuid"]);
}));

test("distribution: transcript CLI rejects unsupported usage", () => withHome(({ home, run }) => {
  const result = run(path.join(PLUGIN, "lib", "transcripts.mjs"), [], { cwd: home });
  assert.equal(result.rc, 2, result.err);
  assert.match(result.err, /^usage:/);
}));
