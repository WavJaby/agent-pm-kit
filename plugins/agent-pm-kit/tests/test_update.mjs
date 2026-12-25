// SPDX-License-Identifier: MIT
// Update notice: bootstrap tells the PM once, on a plugin version change, the Action needed items of the versions it skipped; lib/changelog.ts reads them.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { actionSince, cmpVersion } from "../lib/changelog.ts";
import { CHILD_WAIT_MS, PLUGIN, startPayload, withHome } from "./harness.mjs";

const FIXTURE = `# Changelog

## [Unreleased]

### Action needed
- Not a release: must not appear.

## [0.1.5] - 2026-12-01

### Added
- something

### Fixed
None.

### Action needed
- Create an empty docs/.project-docs to keep the drift checks.

## [0.1.4] - 2026-12-01

### Action needed
- worker.cap_* keys are replaced by worker.caps_k; re-set them.

## [0.1.3] - 2026-12-01

### Action needed
- context.band_* keys are replaced by context.bands_k.

## [0.1.2] - not released

### Action needed
None.
`;
const NO_ACTION_0_1_5 = FIXTURE.replace("- Create an empty docs/.project-docs to keep the drift checks.", "None.");

/** Copy of the plugin tree at `version` with `changelog` as its CHANGELOG.md (null: none). The hook reads the root it runs from. */
function fakePlugin(home, name, version, changelog, source = PLUGIN) {
  const root = path.join(home, name);
  // no __pycache__: Python tests running in parallel rewrite it mid-copy (ENOENT)
  fs.cpSync(source, root, { recursive: true, filter: (s) => path.basename(s) !== "__pycache__" });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8"));
  fs.writeFileSync(path.join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ ...manifest, version }) + "\n");
  fs.rmSync(path.join(root, "CHANGELOG.md"), { force: true });
  if (changelog !== null) fs.writeFileSync(path.join(root, "CHANGELOG.md"), changelog);
  return path.join(root, "hooks", "bootstrap.mjs");
}

const rootOf = (hookFile) => path.dirname(path.dirname(hookFile));
/** additionalContext of one hook run's stdout; "" when silent. */
const context = (out) => (out ? JSON.parse(out).hookSpecificOutput.additionalContext : "");
const recordOf = (state) => fs.readFileSync(path.join(state, "plugin-version"), "utf8").trim();
const HEADER = "[hook:bootstrap -> PM; not from the Manager]";

test("changelog: cmpVersion orders dotted numbers part by part", () => {
  assert.ok(cmpVersion("0.1.10", "0.1.9") > 0);
  assert.equal(cmpVersion("0.1.5", "0.1.5"), 0);
  assert.ok(cmpVersion("0.1", "0.1.1") < 0);
});

test("changelog: actionSince takes the versions after recorded up to installed, newest first", () => {
  assert.deepEqual(actionSince(FIXTURE, "0.1.2", "0.1.5"), [
    "0.1.5: Create an empty docs/.project-docs to keep the drift checks.",
    "0.1.4: worker.cap_* keys are replaced by worker.caps_k; re-set them.",
    "0.1.3: context.band_* keys are replaced by context.bands_k.",
  ]);
  assert.deepEqual(actionSince(FIXTURE, "0.1.3", "0.1.4"), ["0.1.4: worker.cap_* keys are replaced by worker.caps_k; re-set them."]);
  assert.deepEqual(actionSince(FIXTURE, "0.1.5", "0.1.4"), []); // downgrade
  assert.deepEqual(actionSince(FIXTURE, "0.1.2", "0.1.2"), []); // a `None.` section has no bullets
});

test("changelog: the shipped CHANGELOG carries the items of 0.1.3 to 0.1.5", () => {
  const text = fs.readFileSync(path.join(PLUGIN, "CHANGELOG.md"), "utf8");
  const items = actionSince(text, "0.1.2", "0.1.5");
  assert.equal(items.length, 3, items.join("\n"));
  assert.ok(items[0].startsWith("0.1.5: ") && items[0].includes("docs/.project-docs"), items[0]);
  assert.ok(items[1].startsWith("0.1.4: ") && items[1].includes("worker.caps_k"), items[1]);
  assert.ok(items[2].startsWith("0.1.3: ") && items[2].includes("context.bands_k"), items[2]);
  assert.deepEqual(actionSince(text, "0.1.5", "0.1.5"), []);
});

test("update notice: upgrade relays the skipped versions' items to the PM once, then stays silent", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/plugin-version", "0.1.3\n");
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const r = run(hookFile, [], { input: startPayload(home) });
  assert.equal(r.rc, 0, r.err);
  const text = context(r.out);
  assert.ok(text.startsWith(HEADER), text);
  assert.ok(text.includes("agent-pm-kit is now 0.1.5 (was 0.1.3). Action needed for the Manager:"), text);
  assert.ok(text.includes("- 0.1.5: Create an empty docs/.project-docs to keep the drift checks."), text);
  assert.ok(text.includes("- 0.1.4: worker.cap_* keys"), text);
  assert.ok(!text.includes("context.band_*"), text); // 0.1.3 was the recorded version: not relayed again
  assert.equal(recordOf(state), "0.1.5");
  const again = run(hookFile, [], { input: startPayload(home, "resume") });
  assert.equal(context(again.out).includes("Action needed"), false, again.out);
}));

test("update notice: first install records the version and says nothing about actions", () => withHome(({ home, state, run }) => {
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const r = run(hookFile, [], { input: startPayload(home) });
  assert.equal(r.rc, 0, r.err);
  assert.equal(context(r.out).includes("Action needed"), false, r.out);
  assert.equal(recordOf(state), "0.1.5");
}));

test("update notice: an install from before the record (setup.json only) relays the items after setup.json's version", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/setup.json", JSON.stringify({ version: "0.1.4", rules: "declined" }));
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const r = run(hookFile, [], { input: startPayload(home) });
  assert.equal(r.rc, 0, r.err);
  const text = context(r.out);
  assert.ok(text.includes("agent-pm-kit is now 0.1.5 (was 0.1.4)."), text);
  assert.ok(text.includes("- 0.1.5: Create an empty docs/.project-docs"), text);
  assert.ok(!text.includes("worker.cap_*"), text); // 0.1.4 = setup.json's version: not relayed
  assert.equal(recordOf(state), "0.1.5");
}));

test("update notice: worker starts and script runs neither record the version nor spend the notice", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/plugin-version", "0.1.3\n");
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  run(hookFile, [], { input: startPayload(home, "startup", { agent_id: "worker-1" }) });
  run(hookFile, [], { input: "{}" });
  assert.equal(recordOf(state), "0.1.3");
  const pm = run(hookFile, [], { input: startPayload(home) });
  assert.equal(pm.rc, 0, pm.err);
  assert.ok(context(pm.out).includes("- 0.1.5: Create an empty docs/.project-docs"), pm.out);
  assert.equal(recordOf(state), "0.1.5");
}));

test("update notice: upgrade without action items, downgrade and a copy without CHANGELOG.md are silent and record", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const noItems = fakePlugin(home, "no-items", "0.1.5", NO_ACTION_0_1_5);
  const r1 = run(noItems, [], { input: startPayload(home) });
  assert.equal(r1.rc, 0, r1.err);
  assert.equal(context(r1.out).includes("Action needed"), false, r1.out);
  assert.equal(recordOf(state), "0.1.5");

  const down = fakePlugin(home, "down", "0.1.4", FIXTURE);
  const r2 = run(down, [], { input: startPayload(home) });
  assert.equal(r2.rc, 0, r2.err);
  assert.equal(context(r2.out).includes("Action needed"), false, r2.out);
  assert.equal(recordOf(state), "0.1.4");

  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const noChangelog = fakePlugin(home, "no-changelog", "0.1.5", null);
  const r3 = run(noChangelog, [], { input: startPayload(home) });
  assert.equal(r3.rc, 0, r3.err);
  assert.equal(context(r3.out).includes("Action needed"), false, r3.out);
  assert.equal(recordOf(state), "0.1.5");
}));

const OPTIN = '{"t":"optin","ts":"2026-01-01T00:00:00.000Z","session":null}\n';
/** A project opted in on the current layout. */
function project({ home, write }, name) {
  fs.mkdirSync(path.join(home, name, ".git"), { recursive: true });
  write(`${name}/docs/.agent/.project-docs`, "");
  write(`${name}/docs/.agent/.ledger.jsonl`, OPTIN);
  return path.join(home, name);
}

test("old layout: a project's refusal shows at every PM start until the layout is gone; workers and other projects never see it, nothing is written", () => withHome((h) => {
  const { home, run, write } = h;
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const a = project(h, "a"), b = project(h, "b");
  const tool = write("a/scripts/.agent/t.py", "x\n");
  const say = (cwd, extra = {}) => { const r = run(hookFile, [], { input: startPayload(home, "resume", { cwd, ...extra }) }); assert.equal(r.rc, 0, r.err); return context(r.out); };
  const first = say(a);
  assert.ok(first.includes(`agent-pm-kit 0.1.5 has no code for the old layout found in ${a.replace(/^[a-z]:/, (d) => d.toUpperCase())}:\n- 0.1.30_private_repos (project)`), first);
  assert.ok(first.includes("--branch 0.1.x") && /Ask the Manager.*run it only after a yes/.test(first), first);
  assert.ok(first.includes("setup has not run"), first); // a project's layout does not stop the host's setup nudge
  assert.ok(say(a).includes("0.1.30_private_repos"), "still owed at the next start");
  if (process.platform === "win32") assert.ok(say(a[0].toLowerCase() + a.slice(1)).includes("0.1.30_private_repos"));
  assert.ok(!say(a, { agent_id: "worker-1" }).includes("0.1.30_private_repos"));
  assert.ok(!say(b).includes("old layout"));
  assert.equal(fs.readFileSync(tool, "utf8"), "x\n");
  fs.rmSync(path.join(a, "scripts"), { recursive: true });
  assert.ok(!say(a).includes("old layout"));
}));

test("old layout on the host: the refusal alone, no setup nudge, and no start of any role runs the setup or personal sync", () => withHome((h) => {
  const { home, state, run, write } = h;
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const log = path.join(home, "spawns.log");
  const stub = (tool, code) => fs.writeFileSync(path.join(rootOf(hookFile), "tools", tool), code);
  stub("setup.mjs", `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(log)}, "setup.mjs " + process.argv.slice(2).join(" ") + "\\n");\n`);
  stub("personal.mjs", `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(log)}, "personal.mjs " + process.argv.slice(2).join(" ") + "\\n");\n`);
  const say = (extra = {}) => context(run(hookFile, [], { input: startPayload(home, "resume", extra) }).out);
  // stale on purpose: the installed copies are missing and the personal index is older than its entry -> both syncs are due
  const index = write(".agent-pm-kit/personal/index/INDEX.md", "# Personal memory index\n");
  write(".agent-pm-kit/personal/entries/who.md", "---\ntype: user\none_line: x\n---\nx\n");
  fs.utimesSync(index, new Date(2000, 0, 1), new Date(2000, 0, 1));
  const record = (installed) => write(".agent-pm-kit/setup.json", JSON.stringify({ version: "0.1.5", choice: "import", rules_sha: "old", rules: installed, installed, modules: [], offered: [],
    platforms: { codex: { choice: "import", rules_sha: "old", rules: installed }, antigravity: { choice: "import", rules_sha: "old", rules: installed } } }));
  record(["worker"]);
  const text = say();
  assert.ok(text.includes("old layout found on this host:\n- 0.1.25_rules_split (global)") && text.endsWith("refuse."), text);
  assert.ok(!text.includes("rules shipped by agent-pm-kit") && !text.includes("installed for Codex or Antigravity are stale"), text);
  assert.ok(!say({ agent_id: "worker-1" }).includes("old layout"));
  // the same starts on the current layout run each due sync, so the rows below are all there would be
  record(["worker/worker"]);
  assert.ok(!say().includes("old layout"));
  const spawned = () => { try { return fs.readFileSync(log, "utf8").trim().split(/\r?\n/).sort(); } catch { return []; } };
  const end = Date.now() + CHILD_WAIT_MS;
  while (spawned().length < 2 && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  assert.deepEqual(spawned(), ["personal.mjs sync", "setup.mjs sync"]);
  assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);
}));

test("setup nudge: rules that change without a version bump nudge again (F1)", () => withHome(({ home, state, run, write }) => {
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const ctx = () => context(run(hookFile, [], { input: startPayload(home) }).out);
  assert.ok(ctx().includes("setup has not run"));
  assert.equal(ctx(), "");
  fs.appendFileSync(path.join(rootOf(hookFile), "rules", "worker", "worker.md"), "one more rule\n");
  assert.ok(ctx().includes("setup has not run"));
  assert.equal(fs.readFileSync(path.join(state, "plugin-version"), "utf8").trim(), "0.1.5");
}));

test("bootstrap: a notice that throws costs only itself; the others are emitted and marked (F2)", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  fs.rmSync(path.join(rootOf(hookFile), "rules", "modules.json")); // the setup nudge throws
  const r = run(hookFile, [], { input: startPayload(home) });
  assert.ok(context(r.out).includes("- 0.1.5: Create an empty docs/.project-docs"), r.out + r.err);
  assert.equal(recordOf(state), "0.1.5");
  const errors = fs.readFileSync(path.join(state, "hook-errors.log"), "utf8");
  assert.ok(errors.includes('"hook":"bootstrap"') && errors.includes("modules.json"), errors);
}));

test("fakePlugin copies no __pycache__ (F7)", () => withHome(({ home }) => {
  const source = path.join(home, "source");
  for (const [rel, text] of [[".claude-plugin/plugin.json", "{}"], ["tools/__pycache__/x.pyc", "x"], ["tools/x.py", ""], ["hooks/bootstrap.mjs", ""]]) {
    fs.mkdirSync(path.dirname(path.join(source, rel)), { recursive: true });
    fs.writeFileSync(path.join(source, rel), text);
  }
  fakePlugin(home, "copy", "0.1.5", null, source);
  assert.deepEqual(fs.readdirSync(path.join(home, "copy", "tools")), ["x.py"]);
}));
