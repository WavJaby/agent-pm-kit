// SPDX-License-Identifier: MIT
// Update notice: bootstrap tells the PM once, on a plugin version change, the Action needed items of the versions it skipped; lib/changelog.mjs reads them.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { actionSince, cmpVersion } from "../lib/changelog.mjs";
import { PLUGIN, startPayload, withHome } from "./harness.mjs";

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
function fakePlugin(home, name, version, changelog) {
  const root = path.join(home, name);
  fs.cpSync(PLUGIN, root, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8"));
  fs.writeFileSync(path.join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ ...manifest, version }) + "\n");
  fs.rmSync(path.join(root, "CHANGELOG.md"), { force: true });
  if (changelog !== null) fs.writeFileSync(path.join(root, "CHANGELOG.md"), changelog);
  return path.join(root, "hooks", "bootstrap.mjs");
}

/** additionalContext of one hook run's stdout; "" when silent. */
const context = (out) => (out ? JSON.parse(out).hookSpecificOutput.additionalContext : "");
const recordOf = (state) => fs.readFileSync(path.join(state, "plugin-version"), "utf8").trim();
const HEADER = "[automatic sticky note · hook:bootstrap · for the PM · not a message from the Manager]";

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
  const text = context(run(hookFile, [], { input: startPayload(home) }).out);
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
  assert.ok(context(pm.out).includes("- 0.1.5: Create an empty docs/.project-docs"), pm.out);
  assert.equal(recordOf(state), "0.1.5");
}));

test("update notice: upgrade without action items, downgrade and a copy without CHANGELOG.md are silent and record", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const noItems = fakePlugin(home, "no-items", "0.1.5", NO_ACTION_0_1_5);
  const r1 = run(noItems, [], { input: startPayload(home) });
  assert.equal(context(r1.out).includes("Action needed"), false, r1.out);
  assert.equal(recordOf(state), "0.1.5");

  const down = fakePlugin(home, "down", "0.1.4", FIXTURE);
  const r2 = run(down, [], { input: startPayload(home) });
  assert.equal(context(r2.out).includes("Action needed"), false, r2.out);
  assert.equal(recordOf(state), "0.1.4");

  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const noChangelog = fakePlugin(home, "no-changelog", "0.1.5", null);
  const r3 = run(noChangelog, [], { input: startPayload(home) });
  assert.equal(r3.rc, 0, r3.err);
  assert.equal(context(r3.out).includes("Action needed"), false, r3.out);
  assert.equal(recordOf(state), "0.1.5");
}));

// Migrations: fixture registry entry in a plugin copy; its probe appends to <project>/probes.log, so the log length = runner spawns for that project.
const MIGRATION = `import os
VERSION = "0.1.5"
SCOPE = "project"
SUMMARY = "Create done.flag."
WHILE_PENDING = "fixture feature off."
def pending(root):
    open(os.path.join(root, "probes.log"), "a").write("x\\n")
    return not os.path.exists(os.path.join(root, "done.flag"))
def plan(root):
    return []
def apply(root):
    open(os.path.join(root, "done.flag"), "w").close()
`;
function migratingPlugin(home, name, version) {
  const hookFile = fakePlugin(home, name, version, FIXTURE);
  fs.writeFileSync(path.join(home, name, "migrations", "0.1.5_flag.py"), MIGRATION);
  return hookFile;
}
const project = (home, name) => { const d = path.join(home, name); fs.mkdirSync(path.join(d, ".git"), { recursive: true }); return d; };
const probes = (dir) => { try { return fs.readFileSync(path.join(dir, "probes.log"), "utf8").trim().split("\n").length; } catch { return 0; } };

test("migrations: a pending one reaches the PM once per project per version, with its degraded mode", () => withHome(({ home, run }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a"), b = project(home, "b");
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: path.join(a) }) });
  assert.equal(r.rc, 0, r.err);
  const text = context(r.out);
  assert.ok(text.includes(`agent-pm-kit 0.1.5 has migrations pending for ${a}:`), text);
  assert.ok(text.includes("- 0.1.5_flag (project): Create done.flag. Until it runs: fixture feature off. Preview: "), text);
  assert.ok(!text.includes("--all"), text); // one pending: no set form
  assert.equal(probes(a), 1);
  const again = run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) });
  assert.ok(!context(again.out).includes("migrations pending"), again.out); // declined or ignored: not re-asked this version
  assert.equal(probes(a), 1); // no spawn
  const other = run(hookFile, [], { input: startPayload(home, "startup", { cwd: b }) });
  assert.ok(context(other.out).includes(`pending for ${b}:`), other.out); // projects independent
  const bumped = migratingPlugin(home, "plugin2", "0.1.6");
  const next = run(bumped, [], { input: startPayload(home, "startup", { cwd: a }) });
  assert.ok(context(next.out).includes("0.1.5_flag"), next.out); // asked again at the next version
}));

test("migrations: several pending -> the --all form; workers and a failing runner record nothing", () => withHome(({ home, state, run }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.6");
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.6_second.py"), MIGRATION.replace('"0.1.5"', '"0.1.6"').replace(/done\.flag/g, "two.flag"));
  const a = project(home, "a");
  run(hookFile, [], { input: startPayload(home, "startup", { cwd: a, agent_id: "worker-1" }) });
  assert.equal(probes(a), 0);
  const text = context(run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) }).out);
  assert.ok(text.includes(" plan --all ") && text.includes(" apply --all "), text);
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.7_bad.py"), "VERSION = 1\n");
  const b = project(home, "b");
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: b }) });
  assert.equal(r.rc, 0, r.err);
  assert.ok(!context(r.out).includes("migrations pending"), r.out);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "migrations.json"), "utf8")).projects[b], undefined); // retried next start
}));
