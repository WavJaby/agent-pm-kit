// SPDX-License-Identifier: MIT
// lib/modules.mjs moduleOn: the chosen rule modules as setup.json records them; declined rules switch every module off; no recorded choice -> the default, on.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { claudeImported, moduleOn } from "../lib/modules.mjs";

function withState(rec, fn) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "apk-modules-"));
  try {
    if (rec !== undefined) fs.writeFileSync(path.join(d, "setup.json"), typeof rec === "string" ? rec : JSON.stringify(rec));
    fn(d);
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

test("moduleOn: import with the module chosen -> on; another module -> off", () => withState({ choice: "import", rules: ["roles", "tidy"], modules: ["tidy"] }, (d) => {
  assert.equal(moduleOn("tidy", d), true);
  assert.equal(moduleOn("language", d), false);
}));

test("moduleOn: rules declined (skip) -> every module off, even one the recorded set holds for the other platforms", () => withState({ choice: "skip", rules: "declined", modules: ["tidy"] }, (d) => {
  assert.equal(moduleOn("tidy", d), false);
}));

test("moduleOn: an empty recorded set or a malformed one -> off", () => {
  withState({ choice: "import", rules: ["roles"], modules: [] }, (d) => assert.equal(moduleOn("tidy", d), false));
  withState({ choice: "import", modules: "tidy" }, (d) => assert.equal(moduleOn("tidy", d), false)); // a string is not a set: no substring match
});

test("moduleOn: no choice recorded (no setup yet, a pre-module record, an unreadable record) -> on, the fresh-install default", () => {
  withState(undefined, (d) => assert.equal(moduleOn("tidy", d), true));
  withState({ choice: "import", rules: ["roles"] }, (d) => assert.equal(moduleOn("tidy", d), true));
  withState({ choice: "skip", rules: "declined" }, (d) => assert.equal(moduleOn("tidy", d), true));
  withState("{not json", (d) => assert.equal(moduleOn("tidy", d), true));
  withState("null", (d) => assert.equal(moduleOn("tidy", d), true));
});

// Rule groups on a fixture manifest (root/rules/modules.json): one question, one member chosen, exactly one default.
function withRoot(entries, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "apk-modroot-"));
  try {
    fs.mkdirSync(path.join(root, "rules"));
    fs.writeFileSync(path.join(root, "rules", "modules.json"), JSON.stringify(entries));
    fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const member = (label, extra = {}) => ({ group: "code-search", question: "Which?", label, example: "e", binds: "all", settings_keys: [], ...extra });
const GROUPED = { tidy: { question: "Tidy?", example: "t", binds: "pm", settings_keys: [] }, "code-search-auto": member("Auto", { default: true }), "code-search-builtin": member("Built-in") };
const ALL_OFFERED = ["tidy", "code-search-auto", "code-search-builtin"];

test("moduleOn groups: no record -> the default member on, the other member off, non-group on", () => withRoot(GROUPED, (root) => withState(undefined, (d) => {
  assert.equal(moduleOn("code-search-auto", d, root), true);
  assert.equal(moduleOn("code-search-builtin", d, root), false);
  assert.equal(moduleOn("tidy", d, root), true);
})));

test("moduleOn groups: a record that offered no member of the group -> the default on (the setup never asked the group)",() => withRoot(GROUPED, (root) => withState({ choice: "import", modules: ["tidy"], offered: ["tidy"] }, (d) => {
  assert.equal(moduleOn("code-search-auto", d, root), true);
  assert.equal(moduleOn("code-search-builtin", d, root), false);
})));

test("moduleOn groups: offered the group and chose none -> no member on", () => withRoot(GROUPED, (root) => withState({ choice: "import", modules: ["tidy"], offered: ALL_OFFERED }, (d) => {
  assert.equal(moduleOn("code-search-auto", d, root), false);
  assert.equal(moduleOn("code-search-builtin", d, root), false);
})));

test("moduleOn groups: the chosen member on, the other off; declined rules -> every member off", () => withRoot(GROUPED, (root) => {
  withState({ choice: "import", modules: ["code-search-builtin"], offered: ALL_OFFERED }, (d) => {
    assert.equal(moduleOn("code-search-builtin", d, root), true);
    assert.equal(moduleOn("code-search-auto", d, root), false);
  });
  withState({ choice: "skip", rules: "declined", modules: [], offered: ALL_OFFERED }, (d) => assert.equal(moduleOn("code-search-auto", d, root), false));
}));

test("claudeImported: choice import recorded and the rules link in this session's config dir; either one alone -> false", () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "apk-cfg-"));
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try {
    withState({ choice: "import" }, (d) => assert.equal(claudeImported(d), false));
    fs.mkdirSync(path.join(cfg, "rules", "agent-pm-kit"), { recursive: true });
    withState({ choice: "import" }, (d) => assert.equal(claudeImported(d), true));
    withState({ choice: "skip" }, (d) => assert.equal(claudeImported(d), false));
    withState(undefined, (d) => assert.equal(claudeImported(d), false));
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    fs.rmSync(cfg, { recursive: true, force: true });
  }
});
