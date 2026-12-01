// SPDX-License-Identifier: MIT
// project-docs notes-stop: a docs change regenerates READMEs that carry index markers (no block), and leaves unmarked ones alone. Runs uv (docs_readme.py, docs_drift.py).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN, stopPayload, withHome } from "./harness.mjs";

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

// Seeding nudge: one PM notice per project, never a block, never repeated. The index names every file, so orphan and uncovered stay silent; `dangling` adds two unresolved links, the only findings.
const ALPHA = (dangling) => `---\nkind: plan\none_line: the alpha plan\n---\n# Alpha\n\n${dangling ? "[gone](missing.md) [also gone](also-missing.md)\n" : "Settled.\n"}`;
function corpus(write, dangling) {
  write("proj/pyproject.toml", "[project]\nname = \"x\"\n"); // project root marker
  write("proj/docs/README.md", "# Docs\n\n[alpha](plan/alpha.md)\n");
  write("proj/docs/plan/README.md", "# Plans\n\n- alpha.md\n");
  write("proj/docs/plan/alpha.md", ALPHA(dangling));
}
const driftState = (home) => JSON.parse(fs.readFileSync(path.join(home, "proj", "docs", ".drift-state"), "utf8"));
const stopRun = (run, home, extra = {}) => run(HOOK, [], { input: stopPayload(home, { cwd: path.join(home, "proj"), ...extra }) });

test("notes-stop: seeding with findings owes the PM one non-blocking nudge; later Stops and a docs edit adding no finding stay silent", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    const first = stopRun(run, home);
    assert.equal(first.rc, 0, first.err);
    const out = JSON.parse(first.out);
    assert.equal(out.decision, undefined, first.out); // a notice, not a block
    assert.match(out.hookSpecificOutput.systemMessage, /has 2 existing finding\(s\) \(now the baseline; only new ones will block\)\. To tidy them, follow skill project-docs "Adopting an existing project"; ask the manager first\./);
    assert.equal(driftState(home).nudged, true);
    assert.equal(stopRun(run, home).out, "");
    write("proj/docs/plan/alpha.md", ALPHA(true) + "More prose.\n"); // changed corpus, same two findings
    assert.equal(stopRun(run, home).out, "");
  });
});

test("notes-stop: seeding with no findings says nothing and records no nudge", () => {
  withHome(({ home, run, write }) => {
    corpus(write, false);
    assert.equal(stopRun(run, home).out, "");
    assert.equal("nudged" in driftState(home), false);
  });
});

test("notes-stop: a worker's seeding run stays silent; the PM's next Stop delivers the owed nudge once", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    assert.equal(stopRun(run, home, { agent_id: "w1" }).out, ""); // worker session
    assert.equal(driftState(home).nudged, false);
    const pm = JSON.parse(stopRun(run, home).out);
    assert.match(pm.hookSpecificOutput.systemMessage, /has 2 existing finding\(s\)/);
    assert.equal(driftState(home).nudged, true);
    assert.equal(stopRun(run, home).out, "");
  });
});

test("notes-stop: a block in the same Stop keeps the nudge owed; the next PM Stop delivers it without a second block", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    stopRun(run, home, { agent_id: "w1" }); // worker seeds: owed
    write("proj/docs/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n"); // one fresh finding
    const blocked = JSON.parse(stopRun(run, home).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /new-missing\.md/);
    assert.equal(driftState(home).nudged, false);
    const notice = JSON.parse(stopRun(run, home).out).hookSpecificOutput.systemMessage;
    assert.match(notice, /has 3 existing finding\(s\)/); // 2 seeded + the one that blocked, now the baseline
    assert.equal(stopRun(run, home).out, "");
  });
});
