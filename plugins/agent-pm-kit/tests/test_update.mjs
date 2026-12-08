// SPDX-License-Identifier: MIT
// Update notice: bootstrap tells the PM once, on a plugin version change, the Action needed items of the versions it skipped; lib/changelog.mjs reads them.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { actionSince, cmpVersion } from "../lib/changelog.mjs";
import { deliverNotice, registryKey } from "../lib/migrations.mjs";
import { CHILD_WAIT_MS, PLUGIN, currentRecord, joinMigrate, startPayload, withHome } from "./harness.mjs";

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
  joinMigrate(state, home, rootOf(hookFile));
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
  joinMigrate(state, home, rootOf(hookFile));
  assert.equal(context(r.out).includes("Action needed"), false, r.out);
  assert.equal(recordOf(state), "0.1.5");
}));

test("update notice: an install from before the record (setup.json only) relays the items after setup.json's version", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/setup.json", JSON.stringify({ version: "0.1.4", rules: "declined" }));
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const r = run(hookFile, [], { input: startPayload(home) });
  assert.equal(r.rc, 0, r.err);
  joinMigrate(state, home, rootOf(hookFile));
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
  joinMigrate(state, home, rootOf(hookFile));
  assert.ok(context(pm.out).includes("- 0.1.5: Create an empty docs/.project-docs"), pm.out);
  assert.equal(recordOf(state), "0.1.5");
}));

test("update notice: upgrade without action items, downgrade and a copy without CHANGELOG.md are silent and record", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const noItems = fakePlugin(home, "no-items", "0.1.5", NO_ACTION_0_1_5);
  const r1 = run(noItems, [], { input: startPayload(home) });
  assert.equal(r1.rc, 0, r1.err);
  joinMigrate(state, home, rootOf(noItems));
  assert.equal(context(r1.out).includes("Action needed"), false, r1.out);
  assert.equal(recordOf(state), "0.1.5");

  const down = fakePlugin(home, "down", "0.1.4", FIXTURE);
  const r2 = run(down, [], { input: startPayload(home) });
  assert.equal(r2.rc, 0, r2.err);
  joinMigrate(state, home, rootOf(down));
  assert.equal(context(r2.out).includes("Action needed"), false, r2.out);
  assert.equal(recordOf(state), "0.1.4");

  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const noChangelog = fakePlugin(home, "no-changelog", "0.1.5", null);
  const r3 = run(noChangelog, [], { input: startPayload(home) });
  assert.equal(r3.rc, 0, r3.err);
  joinMigrate(state, home, rootOf(noChangelog));
  assert.equal(context(r3.out).includes("Action needed"), false, r3.out);
  assert.equal(recordOf(state), "0.1.5");
}));

// Migrations: the session hooks never wait on Python. Each plugin copy keeps the real runner as tools/migrate_real.py (the test runs it synchronously) and gets a fixture tools/migrate.py,
// the one bootstrap starts detached: it appends its argv to <home>/spawns.log after RUNNER_SLEEP_S, so a test sees what was started and waits for it before the temp home goes.
const MIGRATION = `import os
VERSION = "0.1.5"
SCOPE = "project"
SUMMARY = "Create done.flag."
WHILE_PENDING = "fixture feature off."
def pending(root):
    return not os.path.exists(os.path.join(root, "done.flag"))
def plan(root):
    return []
def apply(root):
    open(os.path.join(root, "done.flag"), "w").close()
`;
const RUNNER = (home, sleepS) => `import os, sys, time
time.sleep(${sleepS})
with open(${JSON.stringify(path.join(home, "spawns.log"))}, "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
`;
function migratingPlugin(home, name, version, sleepS = 0) {
  const hookFile = fakePlugin(home, name, version, FIXTURE);
  const tools = path.join(home, name, "tools");
  fs.renameSync(path.join(tools, "migrate.py"), path.join(tools, "migrate_real.py"));
  fs.writeFileSync(path.join(tools, "migrate.py"), RUNNER(home, sleepS));
  fs.writeFileSync(path.join(home, name, "migrations", "0.1.5_flag.py"), MIGRATION);
  onlyFixtures(home, name);
  return hookFile;
}
const project = (home, name) => { const d = path.join(home, name); fs.mkdirSync(path.join(d, ".git"), { recursive: true }); return d; };
const spawns = (home) => { try { return fs.readFileSync(path.join(home, "spawns.log"), "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
/** Blocks until n fixture runners have finished (completion marker, not a guessed delay); the deadline (child bound + the fixture's own sleep) only stops a hung test. */
function awaitSpawns(home, n, sleepS = 0) {
  const end = Date.now() + CHILD_WAIT_MS + sleepS * 1000;
  while (spawns(home).length < n && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  return spawns(home);
}
/** The real runner, synchronous: what the detached one does in a session. dir null: a cwd without a project root. */
const record = (exec, home, name, dir) => exec("uv", ["run", "--no-project", "--quiet", path.join(home, name, "tools", "migrate_real.py"), "list", "--record", registryKey(path.join(home, name)), ...(dir === null ? [] : ["--project", dir])]);
const spawned = (home, name, dir) => `list --record ${registryKey(path.join(home, name))} --project ${dir}`;
/** Drops the shipped migrations: a fixture then holds exactly what is pending. */
const onlyFixtures = (home, name) => { for (const f of fs.readdirSync(path.join(home, name, "migrations"))) if (f.endsWith(".py") && !f.startsWith("0.1.5_flag")) fs.rmSync(path.join(home, name, "migrations", f)); };
const prompt = (home, cwd, extra = {}) => ({ session_id: "0e69b4ff-1111-4222-8333-444455556666", transcript_path: path.join(home, "t.jsonl"), cwd, hook_event_name: "UserPromptSubmit", prompt: "hi", ...extra });
const paceOf = (home, name) => path.join(home, name, "hooks", "pace.mjs");
const recordFile = (state) => JSON.parse(fs.readFileSync(path.join(state, "migrations.json"), "utf8"));

test("migrations: bootstrap starts the runner detached when the record is stale, and only then", () => withHome(({ home, state, run, exec }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a");
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) });
  assert.equal(r.rc, 0, r.err);
  assert.ok(!context(r.out).includes("migrations pending"), r.out); // nothing recorded yet: nothing to say
  assert.deepEqual(awaitSpawns(home, 1), [spawned(home, "plugin", a)]);
  assert.equal(record(exec, home, "plugin", a).rc, 0);
  run(hookFile, [], { input: startPayload(home, "resume", { cwd: a, agent_id: "worker-1" }) });
  run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) });
  assert.equal(spawns(home).length, 1); // record current: no spawn (worker start: none either)
  assert.match(recordFile(state).projects[a].checked, /^0\.1\.5\+[0-9a-f]{12}$/);
}));

test("migrations: a recorded notice reaches the PM once per project per registry key, at the next prompt or start", () => withHome(({ home, run, exec }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a"), b = project(home, "b");
  assert.equal(record(exec, home, "plugin", a).rc, 0);
  assert.equal(run(paceOf(home, "plugin"), ["prompt"], { input: prompt(home, a, { agent_id: "worker-1" }) }).out, ""); // workers never consume it
  assert.equal(run(paceOf(home, "plugin"), ["tool"], { input: prompt(home, a) }).out, ""); // PostToolUse does not deliver
  const r = run(paceOf(home, "plugin"), ["prompt"], { input: prompt(home, a) });
  assert.equal(r.rc, 0, r.err);
  const text = context(r.out);
  assert.ok(text.startsWith(HEADER.replace("hook:bootstrap", "hook:pace")), text); // labelled by the hook that delivers
  assert.ok(text.includes(`agent-pm-kit 0.1.5 has migrations pending for ${a}:`), text);
  assert.ok(text.includes(` plan 0.1.5_flag --scope project --project "${a}"`), text);
  assert.ok(text.includes("- 0.1.5_flag (project): Create done.flag. Until it runs: fixture feature off. Preview: "), text);
  assert.ok(!text.includes("--all"), text); // one pending: no set form
  assert.equal(run(paceOf(home, "plugin"), ["prompt"], { input: prompt(home, a) }).out, ""); // second prompt: nothing
  assert.ok(!context(run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) }).out).includes("migrations pending")); // nor the next start
  assert.equal(record(exec, home, "plugin", b).rc, 0);
  assert.ok(context(run(hookFile, [], { input: startPayload(home, "startup", { cwd: b }) }).out).includes(`pending for ${b}:`)); // projects independent; a start delivers too
  assert.equal(spawns(home).length, 0); // every start found a current record
  const bumped = migratingPlugin(home, "plugin2", "0.1.6");
  assert.ok(!context(run(bumped, [], { input: startPayload(home, "startup", { cwd: a }) }).out).includes("migrations pending")); // 0.1.5's record is not 0.1.6's
  assert.deepEqual(awaitSpawns(home, 1), [spawned(home, "plugin2", a)]); // re-checked at the new version
  assert.equal(record(exec, home, "plugin2", a).rc, 0);
  assert.ok(!context(run(paceOf(home, "plugin2"), ["prompt"], { input: prompt(home, a) }).out).includes("0.1.5_flag")); // a declined migration is not offered at the next version (F4)
  fs.writeFileSync(path.join(home, "plugin2", "migrations", "0.1.6_second.py"), MIGRATION.replace('"0.1.5"', '"0.1.6"').replace(/done\.flag/g, "two.flag"));
  run(bumped, [], { input: startPayload(home, "resume", { cwd: a }) });
  assert.equal(record(exec, home, "plugin2", a).rc, 0);
  const next = context(run(paceOf(home, "plugin2"), ["prompt"], { input: prompt(home, a) }).out);
  assert.ok(next.includes("0.1.6_second") && !next.includes("0.1.5_flag"), next); // a new migration is offered, the declined one stays quiet
}));

test("migrations: several pending -> the --all form; a failing runner records nothing", () => withHome(({ home, state, run, exec }) => {
  migratingPlugin(home, "plugin", "0.1.6");
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.6_second.py"), MIGRATION.replace('"0.1.5"', '"0.1.6"').replace(/done\.flag/g, "two.flag"));
  const a = project(home, "a");
  assert.equal(record(exec, home, "plugin", a).rc, 0);
  const text = context(run(paceOf(home, "plugin"), ["prompt"], { input: prompt(home, a) }).out);
  assert.ok(text.includes(" plan --all ") && text.includes(" apply --all "), text);
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.7_bad.py"), "VERSION = 1\n");
  const b = project(home, "b");
  assert.equal(record(exec, home, "plugin", b).rc, 2);
  assert.equal(recordFile(state).projects[b], undefined); // retried next start
}));

test("migrations: a pending one with options -> the notice lists them for the Manager to pick; one without names none", () => withHome(({ home, state, run }) => {
  migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a");
  const entry = (id, extra = {}) => ({ id, scope: "project", summary: "S.", while_pending: "W.", ...extra });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify({ projects: { [a]: { checked: registryKey(path.join(home, "plugin")), pending: [entry("0.1.4_plain"), entry("0.1.5_guided", { options: ["a) full now", "b) incremental", "c) later"] })] } } }));
  const text = context(run(paceOf(home, "plugin"), ["prompt"], { input: prompt(home, a) }).out);
  assert.ok(text.includes("- 0.1.5_guided (project): S. Until it runs: W. Preview: "), text);
  assert.ok(text.includes(" Options, the Manager picks one (never pick for them): a) full now; b) incremental; c) later."), text);
  assert.equal(text.split("Options,").length, 2, text); // only the entry that declares them
  assert.ok(text.includes("(one with options: which option)"), text);
}));

test("migrations: bootstrap returns without waiting for the runner", () => withHome(({ home, run }) => {
  const a = project(home, "a");
  const idleHook = migratingPlugin(home, "idle", "0.1.5");
  fs.mkdirSync(path.join(home, ".agent-pm-kit"), { recursive: true });
  fs.writeFileSync(path.join(home, ".agent-pm-kit", "migrations.json"), JSON.stringify(currentRecord(a, path.join(home, "idle"))));
  const idle = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    run(idleHook, [], { input: startPayload(home, "resume", { cwd: a }) });
    idle.push(performance.now() - t);
  }
  const idleMax = Math.max(...idle);
  // fixture runner sleeps 10x the slowest idle run: a hook that waited for it could not return before the marker
  const sleepS = Math.ceil(idleMax * 10) / 1000;
  const hookFile = migratingPlugin(home, "plugin", "0.1.6", sleepS);
  const t = performance.now();
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) });
  const took = performance.now() - t;
  console.log(`bootstrap idle ${idle.map((x) => x.toFixed(0)).join("/")} ms, with runner start ${took.toFixed(0)} ms, runner sleeps ${sleepS} s`);
  assert.equal(r.rc, 0, r.err);
  assert.equal(spawns(home).length, 0, "bootstrap returned after the runner finished");
  assert.ok(took < sleepS * 1000, `${took} ms >= runner sleep ${sleepS} s`);
  assert.equal(awaitSpawns(home, 1, sleepS).length, 1);
}));

test("migrations: a migration added without a version bump is re-checked and offered (F1)", () => withHome(({ home, run, exec }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a");
  assert.equal(record(exec, home, "plugin", a).rc, 0);
  assert.ok(context(run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) }).out).includes("0.1.5_flag"));
  assert.equal(spawns(home).length, 0);
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.6_second.py"), MIGRATION.replace('"0.1.5"', '"0.1.6"').replace(/done\.flag/g, "two.flag"));
  run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) });
  assert.deepEqual(awaitSpawns(home, 1), [spawned(home, "plugin", a)]);
  assert.equal(record(exec, home, "plugin", a).rc, 0);
  const text = context(run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) }).out);
  assert.ok(text.includes("- 0.1.6_second (project)") && !text.includes("0.1.5_flag"), text); // the new one only: 0.1.5_flag was shown already
}));

test("setup nudge: rules that change without a version bump nudge again (F1)", () => withHome(({ home, state, run, write }) => {
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  write(".agent-pm-kit/migrations.json", currentRecord(home, rootOf(hookFile)));
  const ctx = () => context(run(hookFile, [], { input: startPayload(home) }).out);
  assert.ok(ctx().includes("setup has not run"));
  assert.equal(ctx(), "");
  fs.appendFileSync(path.join(rootOf(hookFile), "rules", "worker.md"), "one more rule\n");
  assert.ok(ctx().includes("setup has not run"));
  assert.equal(fs.readFileSync(path.join(state, "plugin-version"), "utf8").trim(), "0.1.5");
}));

test("bootstrap: a notice that throws costs only itself; the others are emitted and marked (F2)", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/plugin-version", "0.1.4\n");
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  write(".agent-pm-kit/migrations.json", currentRecord(home, rootOf(hookFile)));
  fs.rmSync(path.join(rootOf(hookFile), "rules", "modules.json")); // the setup nudge throws
  const r = run(hookFile, [], { input: startPayload(home) });
  assert.ok(context(r.out).includes("- 0.1.5: Create an empty docs/.project-docs"), r.out + r.err);
  assert.equal(recordOf(state), "0.1.5");
  const errors = fs.readFileSync(path.join(state, "hook-errors.log"), "utf8");
  assert.ok(errors.includes('"hook":"bootstrap"') && errors.includes("modules.json"), errors);
}));

test("migrations: a notice counts as delivered only once marked, after the emit (F2)", () => withHome(({ home, state, exec }) => {
  migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a"), root = path.join(home, "plugin");
  assert.equal(record(exec, home, "plugin", a).rc, 0);
  const first = deliverNotice(state, root, a);
  assert.ok(first.text.includes("0.1.5_flag"), first.text);
  assert.equal(recordFile(state).projects[a].delivered, undefined);
  assert.ok(deliverNotice(state, root, a) !== null); // not emitted yet: still owed
  first.mark();
  assert.deepEqual(recordFile(state).projects[a].delivered, ["0.1.5_flag"]);
  assert.equal(deliverNotice(state, root, a), null);
}));

test("migrations: a corpus entry is owed only where the docs layout is on, read when offered; project entries are not gated", () => withHome(({ home, state }) => {
  migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a"), root = path.join(home, "plugin");
  const entry = (id, extra = {}) => ({ id, scope: "project", summary: "S.", while_pending: "W.", ...extra });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify({ projects: { [a]: { checked: registryKey(root), pending: [entry("0.1.4_corpus", { scope: "corpus" }), entry("0.1.3_plain")] } } }));
  const text = () => deliverNotice(state, root, a)?.text ?? "";
  assert.ok(text().includes("- 0.1.3_plain (project)") && !text().includes("0.1.4_corpus"), text()); // no docs/.agent marker: layout off
  const marker = path.join(a, "docs", ".agent", ".project-docs");
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, "layout: off\n");
  assert.ok(!text().includes("0.1.4_corpus"), text()); // layout: off
  fs.writeFileSync(marker, "");
  assert.ok(text().includes("- 0.1.4_corpus (corpus)"), text()); // marker, no layout: off
}));

test("migrations: global ones are offered once per host, and a cwd without a project root gets no project entry (F4)", () => withHome(({ home, state, run, exec }) => {
  migratingPlugin(home, "plugin", "0.1.5");
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.5_host.py"), MIGRATION.replace('SCOPE = "project"', 'SCOPE = "global"').replace(/done\.flag/g, "host.flag"));
  const scratch = path.join(home, "scratch");
  fs.mkdirSync(scratch);
  const a = project(home, "a"), b = project(home, "b");
  const say = (cwd) => context(run(paceOf(home, "plugin"), ["prompt"], { input: prompt(home, cwd) }).out);
  assert.equal(record(exec, home, "plugin", null).rc, 0);
  assert.deepEqual(Object.keys(recordFile(state)), ["global"]);
  const text = say(scratch);
  assert.ok(text.includes("has migrations pending for this host (global):"), text);
  assert.ok(text.includes("- 0.1.5_host (global)") && !text.includes("0.1.5_flag"), text);
  assert.ok(text.includes(" plan 0.1.5_host --scope global`"), text);
  assert.equal(record(exec, home, "plugin", a).rc, 0); // re-records global: its delivered mark stays
  const inA = say(a);
  assert.ok(inA.includes(`pending for ${a}:`) && inA.includes("0.1.5_flag") && !inA.includes("0.1.5_host"), inA);
  assert.equal(record(exec, home, "plugin", b).rc, 0);
  assert.ok(!say(b).includes("0.1.5_host"));
  assert.deepEqual(Object.keys(recordFile(state).projects).sort(), [a, b]);
}));

test("detached runner: a non-zero exit is one hook-errors row naming the tool, exit code and last output line (F3)", () => withHome(({ home, state, run }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  fs.writeFileSync(path.join(home, "plugin", "tools", "migrate.py"), 'import sys\nprint("noise")\nsys.stderr.write("registry broken\\n")\nsys.exit(3)\n');
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: project(home, "a") }) });
  assert.equal(r.rc, 0, r.err);
  const log = path.join(state, "hook-errors.log");
  const end = Date.now() + CHILD_WAIT_MS; // the row is the completion marker
  while (!fs.existsSync(log) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  const found = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(found.map((x) => [x.hook, x.msg]), [["detach", "migrate.py exit 3: registry broken"]]);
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
