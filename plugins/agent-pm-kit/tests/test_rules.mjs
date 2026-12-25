// SPDX-License-Identifier: MIT
// lib/rules.ts: the digests and the "only texts changed" test on which a session start syncs or nudges, and setup records.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { codexInputsSha, rulesSha, setUnchanged } from "../lib/rules.ts";

function withDir(fn) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "apk-rules-"));
  try {
    return fn(d, (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
      fs.writeFileSync(path.join(d, rel), text);
    });
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}
/** The documented form: name NUL bytes NUL per file. */
const digest = (files) =>
  createHash("sha256")
    .update(files.map(([name, text]) => `${name}\0${text}\0`).join(""))
    .digest("hex");
const ENTRY = { question: "q?", example: "e", binds: "pm", settings_keys: [] };

test("rulesSha: core files by name, modules.json, the chosen modules; a name the manifest lacks does not count", () =>
  withDir((d, write) => {
    const manifest = JSON.stringify({ tidy: ENTRY, other: ENTRY });
    const core = [
      ["pm/git.md", "# g\r\n"],
      ["shared/roles.md", "# r\n"],
      ["worker/worker.md", "# w\n"],
    ];
    for (const [n, text] of [...core, ["modules.json", manifest], ["modules/tidy.md", "# t\n"], ["modules/other.md", "# o\n"]]) write(`rules/${n}`, text);
    const none = digest([...core, ["modules.json", manifest]]);
    assert.equal(rulesSha(d, []), none);
    assert.equal(rulesSha(d, ["tidy", "gone"]), digest([...core, ["modules.json", manifest], ["modules/tidy.md", "# t\n"]]));
  }));

test("codexInputsSha: AGENTS.md, the shared rules by name, the personal index; absent and dot files do not count", () =>
  withDir((d, write) => {
    const seen = [],
      now = () => codexInputsSha(path.join(d, "state"), path.join(d, "codex"));
    assert.equal(now(), digest([]));
    for (const [file, name] of [
      ["codex/AGENTS.md", "AGENTS.md"],
      ["state/rules/shared/b.md", "shared/b.md"],
      ["state/rules/shared/a.md", "shared/a.md"],
      ["state/rules/shared/.hidden.md", null],
      ["state/personal/index/INDEX.md", "personal/INDEX.md"],
    ]) {
      const text = `\uFEFF${file}\r\n`;
      write(file, text);
      if (name) seen.push([name, text]);
      assert.equal(now(), digest(["AGENTS.md", "shared/a.md", "shared/b.md", "personal/INDEX.md"].flatMap((n) => seen.filter(([x]) => x === n))), file);
    }
  }));

test("setUnchanged: same core names, chosen modules in manifest order, every module offered", () =>
  withDir((d, write) => {
    for (const n of ["shared/roles", "pm/git", "modules/tidy", "modules/loud"]) write(`rules/${n}.md`, `# ${n}\n`);
    write("rules/modules.json", JSON.stringify({ tidy: ENTRY, loud: { ...ENTRY, binds: "workers" } })); // manifest order is not name order
    const both = ["tidy", "loud"],
      core = ["pm/git", "shared/roles"];
    const rows = {
      same: [{ installed: [...core, "pm/tidy", "worker/loud"], modules: ["loud", "tidy"], offered: both }, true],
      "none chosen": [{ installed: core, modules: [], offered: both }, true],
      "new module offered": [{ installed: [...core, "pm/tidy"], modules: ["tidy"], offered: ["tidy"] }, false],
      "new core file": [{ installed: ["shared/roles", "pm/tidy"], modules: ["tidy"], offered: both }, false],
      "module order": [{ installed: [...core, "worker/loud", "pm/tidy"], modules: ["loud", "tidy"], offered: both }, false],
      "no offered (older record)": [{ installed: core, modules: [] }, false],
      "pre-split (flat names)": [{ installed: ["git", "roles"], modules: [], offered: both }, false],
      "no installed": [{ modules: [], offered: both }, false],
    };
    for (const [what, [rec, want]] of Object.entries(rows)) assert.equal(setUnchanged(d, rec), want, what);
  }));
