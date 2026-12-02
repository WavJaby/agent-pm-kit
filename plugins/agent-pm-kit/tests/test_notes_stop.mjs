// SPDX-License-Identifier: MIT
// project-docs notes-stop: a docs change regenerates READMEs that carry index markers (no block), and leaves unmarked ones alone. Runs uv (docs_readme.py, docs_drift.py).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { PLUGIN, stopPayload, withHome } from "./harness.mjs";

const HOOK = path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-stop.mjs");
const BEGIN = "<!-- index:begin -->", END = "<!-- index:end -->";

test("notes-stop: marked README regenerated with a notice, unmarked README untouched, the turn is not blocked", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notes-stop-")));
  try {
    const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
    w("pyproject.toml", "[project]\nname = \"x\"\n"); // project root marker
    w("docs/.project-docs", ""); // opted in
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
    assert.match(out.systemMessage, /regenerated the index of docs\/plan\/README\.md/);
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

// Opt-in: drift runs only under docs/.project-docs. The index names every file, so orphan and uncovered stay silent; `dangling` adds two unresolved links, the only findings.
const ALPHA = (dangling) => `---\nkind: plan\none_line: the alpha plan\n---\n# Alpha\n\n${dangling ? "[gone](missing.md) [also gone](also-missing.md)\n" : "Settled.\n"}`;
function corpus(write, dangling, optedIn = true) {
  write("proj/pyproject.toml", "[project]\nname = \"x\"\n"); // project root marker
  write("proj/docs/README.md", `# Docs\n\n[alpha](plan/alpha.md)\n${BEGIN}\n`); // an index marker: an opted-out run must not rewrite it either
  write("proj/docs/plan/README.md", "# Plans\n\n- alpha.md\n");
  write("proj/docs/plan/alpha.md", ALPHA(dangling));
  if (optedIn) write("proj/docs/.project-docs", "");
}
const docsDir = (home) => path.join(home, "proj", "docs");
const driftState = (home) => JSON.parse(fs.readFileSync(path.join(docsDir(home), ".drift-state"), "utf8"));
const stopRun = (run, home, extra = {}) => run(HOOK, [], { input: stopPayload(home, { cwd: path.join(home, "proj"), ...extra }) });
const asked = (home) => JSON.parse(fs.readFileSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json"), "utf8"));

test("notes-stop: not opted in -> no tool, no file in the project, never a block; the PM is offered opt-in once, a worker never", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true, false);
    const before = fs.readdirSync(docsDir(home)).sort(), readme = fs.readFileSync(path.join(docsDir(home), "README.md"), "utf8");
    assert.equal(stopRun(run, home, { agent_id: "w1" }).out, ""); // worker: silent, offer not used up
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false);
    const first = stopRun(run, home);
    assert.equal(first.rc, 0, first.err);
    const out = JSON.parse(first.out);
    assert.equal(out.decision, undefined, first.out);
    assert.match(out.hookSpecificOutput.additionalContext, /has not opted into project-docs drift checks.*create docs\/\.project-docs.*once per project/s);
    assert.ok(asked(home)[path.join(home, "proj")], JSON.stringify(asked(home)));
    write("proj/docs/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n"); // a change that would block an opted-in project
    assert.equal(stopRun(run, home).out, ""); // asked once
    assert.deepEqual(fs.readdirSync(docsDir(home)).sort(), before); // no .drift-state, no stamp
    assert.equal(fs.readFileSync(path.join(docsDir(home), "README.md"), "utf8"), readme); // no index rewrite
  });
});

test("notes-stop: opted in -> the first run seeds the baseline silently; a new finding blocks; unchanged corpus stays silent", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    const first = stopRun(run, home);
    assert.equal(first.rc, 0, first.err);
    assert.doesNotMatch(first.out, /block|additionalContext/); // seeding: at most the index notice
    assert.equal(driftState(home).baseline.length, 2);
    assert.equal(stopRun(run, home).out, "");
    write("proj/docs/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const blocked = JSON.parse(stopRun(run, home).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /new-missing\.md/);
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false); // opted in: never offered
  });
});

// .project-docs unreadable when the areas are read (a directory: readFileSync throws EISDIR on every OS): the new finding must not be baselined, so it blocks once the file reads again.
test("notes-stop: an areas read that throws leaves the baseline unwritten; the finding is reported on the next run", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    stopRun(run, home); // seed: the 2 dangling links
    write("proj/docs/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const optIn = path.join(docsDir(home), ".project-docs");
    fs.rmSync(optIn);
    fs.mkdirSync(optIn);
    stopRun(run, home); // the areas read throws
    assert.equal(driftState(home).baseline.length, 2); // baseline unchanged
    fs.rmSync(optIn, { recursive: true });
    write("proj/docs/.project-docs", "");
    const blocked = JSON.parse(stopRun(run, home).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /new-missing\.md/);
  });
});

// Area ownership: docs/.project-docs lists `<area> <owner>`; this session's owner is the `Owner:` line in its HANDOFF ## Now.
test("notes-stop: a new finding in an area another session owns warns, never blocks; in my own area it blocks", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    write("proj/docs/.project-docs", "# area owner\nplan/ api-pm\n");
    write("proj/docs/HANDOFF.md", "# Handoff\n\n## Now\n\n- Owner: ui-pm\n");
    stopRun(run, home); // seed
    write("proj/docs/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const warned = JSON.parse(stopRun(run, home).out);
    assert.equal(warned.decision, undefined, JSON.stringify(warned));
    assert.match(warned.systemMessage, /another session owns.*new-missing\.md/s);
    write("proj/docs/HANDOFF.md", "# Handoff\n\n## Now\n\n- Owner: api-pm\n");
    write("proj/docs/plan/alpha.md", ALPHA(true) + "[new](new-missing.md) [newer](newer-missing.md)\n");
    const blocked = JSON.parse(stopRun(run, home).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /newer-missing\.md/);
  });
});

test("notes-stop: parseAreas / areaOwner -- longest prefix, comments, docs/ prefix, empty file owns nothing", async () => {
  const { parseAreas, areaOwner } = await import(pathToFileURL(HOOK).href);
  const a = parseAreas("# c\nplan/ x\r\ndocs/plan/b.md y\n\nreport z # tail\n");
  assert.equal(areaOwner(a, "plan/a.md"), "x");
  assert.equal(areaOwner(a, "plan/b.md"), "y");
  assert.equal(areaOwner(a, "report/R1.md"), "z");
  assert.equal(areaOwner(a, "reports/R1.md"), undefined);
  assert.equal(areaOwner(parseAreas(""), "plan/a.md"), undefined);
});
