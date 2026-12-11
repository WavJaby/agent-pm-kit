// SPDX-License-Identifier: MIT
// Update notice: bootstrap tells the PM once, on a plugin version change, the Action needed items of the versions it skipped; lib/changelog.mjs reads them.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { actionSince, cmpVersion } from "../lib/changelog.mjs";
import { CHECK_TIMEOUT_MS, deliverNotice, registryKey } from "../lib/migrations.mjs";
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

// Migrations: bootstrap runs tools/migrate.py synchronously. Each plugin copy keeps the real runner as tools/migrate_real.py and gets a fixture tools/migrate.py:
// it sleeps sleepS, runs the real runner, then appends its argv to <home>/spawns.log (the completion marker a test waits for before the temp home goes).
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
const RUNNER = (home, sleepS) => `import os, runpy, sys, time
time.sleep(${sleepS})
try:
    runpy.run_path(os.path.join(os.path.dirname(os.path.abspath(__file__)), "migrate_real.py"), run_name="__main__")
finally:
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
const spawns = (home) => { try { return fs.readFileSync(path.join(home, "spawns.log"), "utf8").trim().split(/\r?\n/).filter(Boolean); } catch { return []; } };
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

test("migrations: a stale record is checked in the same PM start, and its notice comes with it", () => withHome(({ home, state, run }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a");
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) });
  assert.equal(r.rc, 0, r.err);
  assert.deepEqual(spawns(home), [spawned(home, "plugin", a)]); // the check ran inside this start
  assert.ok(context(r.out).includes(`agent-pm-kit 0.1.5 has migrations pending for ${a}:`), r.out);
  assert.match(recordFile(state).projects[a].checked, /^0\.1\.5\+[0-9a-f]{12}$/);
  run(hookFile, [], { input: startPayload(home, "resume", { cwd: a, agent_id: "worker-1" }) }); // a worker start: no check, no notice
  run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) });
  assert.equal(spawns(home).length, 1); // record current: no check
}));

test("migrations: an owed notice shows at every PM start until declined; prompts and tool calls never show it", () => withHome(({ home, state, run, exec }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a"), b = project(home, "b");
  const start = (cwd, source = "resume") => run(hookFile, [], { input: startPayload(home, source, { cwd }) });
  assert.equal(run(paceOf(home, "plugin"), ["prompt"], { input: prompt(home, a) }).out, ""); // pace does not deliver it
  assert.equal(run(paceOf(home, "plugin"), ["tool"], { input: prompt(home, a) }).out, "");
  const first = start(a, "startup");
  assert.ok(context(first.out).includes(`agent-pm-kit 0.1.5 has migrations pending for ${a}:`), first.out);
  assert.ok(context(first.out).includes(` plan 0.1.5_flag --scope project --project "${a}"`), first.out);
  assert.ok(!context(first.out).includes("--all"), first.out); // one pending: no set form
  assert.ok(context(start(a).out).includes("0.1.5_flag"), "still owed at the next start");
  assert.ok(context(start(b, "startup").out).includes(`pending for ${b}:`)); // projects are independent
  assert.deepEqual(spawns(home), [spawned(home, "plugin", a), spawned(home, "plugin", b)]); // one check per project, none for the repeat start
  assert.equal(exec("uv", ["run", "--no-project", "--quiet", path.join(home, "plugin", "tools", "migrate_real.py"), "decline", "0.1.5_flag", "--project", a]).rc, 0);
  assert.ok(!context(start(a).out).includes("0.1.5_flag"), "declined: not offered again");
  assert.deepEqual(recordFile(state).projects[a].declined, ["0.1.5_flag"]);
  const bumped = migratingPlugin(home, "plugin2", "0.1.6");
  assert.ok(!context(run(bumped, [], { input: startPayload(home, "startup", { cwd: a }) }).out).includes("0.1.5_flag")); // declined stays declined at the next version
  assert.equal(spawns(home).at(-1), spawned(home, "plugin2", a)); // the new key was checked in that start
  fs.writeFileSync(path.join(home, "plugin2", "migrations", "0.1.6_second.py"), MIGRATION.replace('"0.1.5"', '"0.1.6"').replace(/done\.flag/g, "two.flag"));
  const next = context(run(bumped, [], { input: startPayload(home, "resume", { cwd: a }) }).out);
  assert.ok(next.includes("0.1.6_second") && !next.includes("0.1.5_flag"), next); // a new migration is offered, the declined one stays quiet
}));

test("migrations: several pending -> the --all form; a failing check shows nothing and logs one row, in the same start", () => withHome(({ home, state, run }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.6");
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.6_second.py"), MIGRATION.replace('"0.1.5"', '"0.1.6"').replace(/done\.flag/g, "two.flag"));
  const a = project(home, "a");
  const text = context(run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) }).out);
  assert.ok(text.includes(" plan --all ") && text.includes(" apply --all "), text);
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.7_bad.py"), "VERSION = 1\n");
  const b = project(home, "b");
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: b }) });
  assert.equal(r.rc, 0, r.err);
  assert.ok(!context(r.out).includes("migrations pending"), r.out); // the failed check records nothing: nothing owed
  assert.equal(recordFile(state).projects[b], undefined);
  const rows = fs.readFileSync(path.join(state, "hook-errors.log"), "utf8").trim().split("\n").filter((l) => l.includes('"hook":"bootstrap"'));
  assert.equal(rows.length, 1, rows.join("\n"));
  assert.ok(rows[0].includes("migrate.py list --record: exit 2"), rows[0]);
}));

test("migrations: a pending one with options -> the notice lists them for the Manager to pick; one without names none", () => withHome(({ home, state, run }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a");
  const entry = (id, extra = {}) => ({ id, scope: "project", summary: "S.", while_pending: "W.", ...extra });
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify({ global: { checked: registryKey(path.join(home, "plugin")), pending: [] }, projects: { [a]: { checked: registryKey(path.join(home, "plugin")), pending: [entry("0.1.4_plain"), entry("0.1.5_guided", { options: ["a) full now", "b) incremental", "c) later"] })] } } }));
  const text = context(run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) }).out);
  assert.ok(text.includes("- 0.1.5_guided (project): S. Until it runs: W. Preview: "), text);
  assert.ok(text.includes(" Options, the Manager picks one (never pick for them): a) full now; b) incremental; c) later."), text);
  assert.equal(text.split("Options,").length, 2, text); // only the entry that declares them
  assert.ok(text.includes("(one with options: which option)"), text);
}));

test("migrations: a check past its bound shows nothing, logs one row, and bootstrap returns inside its hook timeout", () => withHome(({ home, state, run }) => {
  const sleepS = Math.ceil(CHECK_TIMEOUT_MS / 1000) + 1; // the runner outlives the bound
  const hookFile = migratingPlugin(home, "plugin", "0.1.5", sleepS);
  const a = project(home, "a");
  const t = performance.now();
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) });
  const took = performance.now() - t;
  assert.equal(r.rc, 0, r.err);
  assert.ok(took < 10_000, `bootstrap took ${Math.round(took)} ms: past the 10 s hook timeout`);
  assert.ok(!context(r.out).includes("migrations pending"), r.out);
  const rows = fs.readFileSync(path.join(state, "hook-errors.log"), "utf8").trim().split("\n").filter((l) => l.includes('"hook":"bootstrap"'));
  assert.equal(rows.length, 1, rows.join("\n"));
  assert.ok(rows[0].includes("ETIMEDOUT"), rows[0]);
  // wait out a runner that outlived the kill before the temp home goes: on Windows uv's python child survives the killed uv and logs its spawn; on Linux the kill ends it (CI 2026-12-09: 0 rows)
  const left = awaitSpawns(home, 1, sleepS).length;
  if (process.platform === "win32") assert.equal(left, 1);
  else assert.ok(left <= 1, `${left} runner rows`);
}));

test("migrations: a migration added without a version bump is re-checked in the same start and offered with the owed one (F1)", () => withHome(({ home, run, exec }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a");
  assert.equal(record(exec, home, "plugin", a).rc, 0);
  assert.ok(context(run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) }).out).includes("0.1.5_flag"));
  assert.equal(spawns(home).length, 0);
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.6_second.py"), MIGRATION.replace('"0.1.5"', '"0.1.6"').replace(/done\.flag/g, "two.flag"));
  const text = context(run(hookFile, [], { input: startPayload(home, "resume", { cwd: a }) }).out);
  assert.deepEqual(spawns(home), [spawned(home, "plugin", a)]); // the new key was checked in this start
  assert.ok(text.includes("- 0.1.6_second (project)") && text.includes("- 0.1.5_flag (project)"), text); // both owed: 0.1.5_flag is pending and not declined
}));

test("setup nudge: rules that change without a version bump nudge again (F1)", () => withHome(({ home, state, run, write }) => {
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  write(".agent-pm-kit/migrations.json", currentRecord(home, rootOf(hookFile)));
  const ctx = () => context(run(hookFile, [], { input: startPayload(home) }).out);
  assert.ok(ctx().includes("setup has not run"));
  assert.equal(ctx(), "");
  fs.appendFileSync(path.join(rootOf(hookFile), "rules", "worker", "worker.md"), "one more rule\n");
  assert.ok(ctx().includes("setup has not run"));
  assert.equal(fs.readFileSync(path.join(state, "plugin-version"), "utf8").trim(), "0.1.5");
}));

test("setup nudges: a pending rules split leaves only the migration notice", () => withHome(({ home, run, write }) => {
  const hookFile = fakePlugin(home, "plugin", "0.1.5", FIXTURE);
  const root = rootOf(hookFile), a = project(home, "a"), key = registryKey(root);
  write(".agent-pm-kit/setup.json", JSON.stringify({
    version: "0.1.5", choice: "import", rules_sha: "old", installed: ["worker"], modules: [], offered: [],
    platforms: { codex: { choice: "import", rules_sha: "old" }, antigravity: { choice: "import", rules_sha: "old" } },
  }));
  write(".agent-pm-kit/migrations.json", JSON.stringify({
    global: { checked: key, pending: [{ id: "0.1.25_rules_split", scope: "global", summary: "Split rules.", while_pending: "The flat rules remain active." }] },
    projects: { [a]: { checked: key, pending: [] } },
  }));
  const text = context(run(hookFile, [], { input: startPayload(home, "startup", { cwd: a }) }).out);
  assert.ok(text.includes("has migrations pending") && text.includes("0.1.25_rules_split"), text);
  assert.ok(!text.includes("setup has not run") && !text.includes("rules shipped by agent-pm-kit"), text);
  assert.ok(!text.includes("installed for Codex or Antigravity are stale"), text);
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

test("migrations: an old delivered mark is ignored: the owed migration is shown again (S1)", () => withHome(({ home, state }) => {
  migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a"), root = path.join(home, "plugin");
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify({ projects: { [a]: { checked: registryKey(root), pending: [{ id: "0.1.5_flag", scope: "project", summary: "Create done.flag.", while_pending: "fixture feature off." }], delivered: ["0.1.5_flag"] } } }));
  assert.ok(deliverNotice(state, root, a)?.text.includes("0.1.5_flag"), "delivered is not read");
}));

if (process.platform === "win32") test("migrations: a lower-case drive letter is the same project and entry (S1, win32)", () => withHome(({ home, state }) => {
  migratingPlugin(home, "plugin", "0.1.5");
  const a = project(home, "a"), root = path.join(home, "plugin");
  const upper = a[0].toUpperCase() + a.slice(1), lower = a[0].toLowerCase() + a.slice(1);
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify({ projects: { [upper]: { checked: registryKey(root), pending: [{ id: "0.1.5_flag", scope: "project", summary: "S.", while_pending: "W." }] } } }));
  assert.ok(deliverNotice(state, root, lower)?.text.includes(`pending for ${upper}:`), "a lower-case cwd did not find the upper-case entry");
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

test("migrations: a global one is owed in every project until declined, and a cwd without a project root gets no project entry (F4)", () => withHome(({ home, state, run, exec }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  fs.writeFileSync(path.join(home, "plugin", "migrations", "0.1.5_host.py"), MIGRATION.replace('SCOPE = "project"', 'SCOPE = "global"').replace(/done\.flag/g, "host.flag"));
  const scratch = path.join(home, "scratch");
  fs.mkdirSync(scratch);
  const a = project(home, "a"), b = project(home, "b");
  const say = (cwd) => context(run(hookFile, [], { input: startPayload(home, "resume", { cwd }) }).out);
  assert.equal(record(exec, home, "plugin", null).rc, 0);
  assert.deepEqual(Object.keys(recordFile(state)), ["global"]);
  const text = say(scratch);
  assert.ok(text.includes("has migrations pending for this host (global):"), text);
  assert.ok(text.includes("- 0.1.5_host (global)") && !text.includes("0.1.5_flag"), text);
  assert.ok(text.includes(" plan 0.1.5_host --scope global`"), text);
  assert.equal(record(exec, home, "plugin", a).rc, 0); // re-records global: its declined ids stay
  const inA = say(a);
  assert.ok(inA.includes(`pending for ${a}:`) && inA.includes("0.1.5_flag") && inA.includes("- 0.1.5_host (global)"), inA); // owed in every project until declined
  assert.equal(record(exec, home, "plugin", b).rc, 0);
  assert.ok(say(b).includes("- 0.1.5_host (global)"));
  assert.deepEqual(Object.keys(recordFile(state).projects).sort(), [a, b]);
}));

test("a non-zero exit: no notice, one hook-errors row naming the tool, exit code and last output line (F3)", () => withHome(({ home, state, run }) => {
  const hookFile = migratingPlugin(home, "plugin", "0.1.5");
  fs.writeFileSync(path.join(home, "plugin", "tools", "migrate.py"), 'import sys\nprint("noise")\nsys.stderr.write("registry broken\\n")\nsys.exit(3)\n');
  const r = run(hookFile, [], { input: startPayload(home, "startup", { cwd: project(home, "a") }) });
  assert.equal(r.rc, 0, r.err);
  assert.ok(!context(r.out).includes("migrations pending"), r.out);
  // The check is synchronous: its row is written before the hook returns. The last stderr line is named (checkNow logs it from a file).
  const found = fs.readFileSync(path.join(state, "hook-errors.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(found.map((x) => [x.hook, x.msg]), [["bootstrap", "migrate.py list --record: exit 3: registry broken"]]);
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
