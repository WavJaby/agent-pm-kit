// SPDX-License-Identifier: MIT
// lib/modules.mjs moduleOn: the chosen rule modules as setup.json records them; declined rules switch every module off; no recorded choice -> the default, on.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { moduleOn } from "../lib/modules.mjs";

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
