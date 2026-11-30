// SPDX-License-Identifier: MIT
// project-docs notes-stop: a docs change regenerates READMEs that carry index markers (no block), and leaves unmarked ones alone. Runs uv (docs_readme.py, docs_drift.py).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN } from "./harness.mjs";

const HOOK = path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-stop.mjs");
const BEGIN = "<!-- index:begin -->", END = "<!-- index:end -->";

test("notes-stop: marked README regenerated with a notice, unmarked README untouched, the turn is not blocked", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notes-stop-")));
  try {
    const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
    w("pyproject.toml", "[project]\nname = \"x\"\n"); // project root marker
    w("docs/plan/README.md", `---\nkind: plan\none_line: plans\n---\n# Plans\n\n${BEGIN}\n${END}\n`);
    w("docs/plan/alpha.md", "---\nkind: plan\none_line: the alpha plan\n---\n# Alpha\n");
    const unmarked = "---\nkind: reference\none_line: refs\n---\n# Refs\n\n[a](a.md)\n";
    w("docs/ref/README.md", unmarked);
    w("docs/ref/a.md", "---\nkind: reference\none_line: a\n---\n# A\n");
    w("docs/README.md", "---\nkind: index\none_line: top\n---\n# Docs\n\n[plan/](plan/) [ref/](ref/)\n");
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: root, session_id: "s", hook_event_name: "Stop" }), encoding: "utf8", timeout: 240000 });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, undefined, r.stdout); // no block
    assert.match(out.hookSpecificOutput.systemMessage, /regenerated the index of docs\/plan\/README\.md/);
    const readme = fs.readFileSync(path.join(root, "docs/plan/README.md"), "utf8");
    assert.ok(readme.includes("| [`alpha.md`](alpha.md) | plan | the alpha plan |"), readme);
    assert.equal(fs.readFileSync(path.join(root, "docs/ref/README.md"), "utf8"), unmarked);
    // nothing changed since: the next Stop is silent and starts no tool
    const again = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: root, session_id: "s", hook_event_name: "Stop" }), encoding: "utf8", timeout: 240000 });
    assert.equal(again.stdout, "");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
