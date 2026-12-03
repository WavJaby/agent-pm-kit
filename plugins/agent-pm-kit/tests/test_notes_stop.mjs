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
    w("docs/.agent/.project-docs", ""); // opted in
    w("docs/.agent/plan/README.md", `---\nkind: plan\none_line: plans\n---\n# Plans\n\n${BEGIN}\n${END}\n`);
    w("docs/.agent/plan/alpha.md", "---\nkind: plan\none_line: the alpha plan\n---\n# Alpha\n");
    const unmarked = "---\nkind: reference\none_line: refs\n---\n# Refs\n\n[a](a.md)\n";
    w("docs/ref/README.md", unmarked);
    w("docs/ref/a.md", "---\nkind: reference\none_line: a\n---\n# A\n");
    w("docs/README.md", "---\nkind: index\none_line: top\n---\n# Docs\n\n[ref/](ref/)\n");
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: root, session_id: "s", hook_event_name: "Stop" }), encoding: "utf8", timeout: 240000 });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, undefined, r.stdout); // no block
    assert.match(out.systemMessage, /regenerated the index of docs\/\.agent\/plan\/README\.md/);
    const readme = fs.readFileSync(path.join(root, "docs/.agent/plan/README.md"), "utf8");
    assert.ok(readme.includes("| [`alpha.md`](alpha.md) | plan | the alpha plan |"), readme);
    assert.equal(fs.readFileSync(path.join(root, "docs/ref/README.md"), "utf8"), unmarked);
    // nothing changed since: the next Stop is silent and starts no tool
    const again = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ cwd: root, session_id: "s", hook_event_name: "Stop" }), encoding: "utf8", timeout: 240000 });
    assert.equal(again.stdout, "");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Opt-in: drift runs only under docs/.agent/.project-docs. `dangling` adds two unresolved links. docs_drift also reports the private index README as an orphan; the seeded baseline holds it too, so the tests below count the dangling entries, not the total.
const ALPHA = (dangling) => `---\nkind: plan\none_line: the alpha plan\n---\n# Alpha\n\n${dangling ? "[gone](missing.md) [also gone](also-missing.md)\n" : "Settled.\n"}`;
function corpus(write, dangling, optedIn = true) {
  write("proj/pyproject.toml", "[project]\nname = \"x\"\n"); // project root marker
  write("proj/docs/README.md", `# Docs\n\n${BEGIN}\n`); // an index marker: an opted-out run must not rewrite it either
  // docs/.agent/*.md: what the opt-in offer keys on. Names the plan files: public docs must not link into .agent/
  write("proj/docs/.agent/README.md", "# Private corpus\n\n[alpha](plan/alpha.md) [plans](plan/README.md)\n");
  write("proj/docs/.agent/plan/README.md", "# Plans\n\n- alpha.md\n");
  write("proj/docs/.agent/plan/alpha.md", ALPHA(dangling));
  if (optedIn) write("proj/docs/.agent/.project-docs", "");
}
const docsDir = (home) => path.join(home, "proj", "docs");
const privDir = (home) => path.join(docsDir(home), ".agent");
const driftState = (home) => JSON.parse(fs.readFileSync(path.join(privDir(home), ".drift-state"), "utf8"));
const danglingSeeded = (home) => driftState(home).baseline.filter((f) => f.includes("does not exist")).length;
const listing = (home) => [fs.readdirSync(docsDir(home)).sort(), fs.readdirSync(privDir(home)).sort()];
const stopRun = (run, home, extra = {}) => run(HOOK, [], { input: stopPayload(home, { cwd: path.join(home, "proj"), ...extra }) });
const asked = (home) => JSON.parse(fs.readFileSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json"), "utf8"));

test("notes-stop: old layout (corpus at docs/, migration 0.1.18_docs_private pending) -> silent for the PM, no file written", () => {
  withHome(({ home, run, write }) => {
    write("proj/pyproject.toml", "[project]\nname = \"x\"\n");
    write("proj/docs/HANDOFF.md", "# H\n\n## Now\n\n[gone](missing.md)\n");
    write("proj/docs/.project-docs", "");
    write("proj/docs/hidden-note/x.pyi", "def f(): ...\n");
    write("proj/docs/plan/a.md", ALPHA(true));
    const before = fs.readdirSync(docsDir(home)).sort();
    const r = stopRun(run, home);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, "");
    assert.deepEqual(fs.readdirSync(docsDir(home)).sort(), before);
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false);
  });
});

test("notes-stop: not opted in -> no tool, no file in the project, never a block; the PM is offered opt-in once, a worker never", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true, false);
    const before = listing(home), readme = fs.readFileSync(path.join(docsDir(home), "README.md"), "utf8");
    assert.equal(stopRun(run, home, { agent_id: "w1" }).out, ""); // worker: silent, offer not used up
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false);
    const first = stopRun(run, home);
    assert.equal(first.rc, 0, first.err);
    const out = JSON.parse(first.out);
    assert.equal(out.decision, undefined, first.out);
    assert.match(out.hookSpecificOutput.additionalContext, /has not opted into project-docs drift checks.*create docs\/\.agent\/\.project-docs.*once per project/s);
    assert.ok(asked(home)[path.join(home, "proj")], JSON.stringify(asked(home)));
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n"); // a change that would block an opted-in project
    assert.equal(stopRun(run, home).out, ""); // asked once
    assert.deepEqual(listing(home), before); // no .drift-state, no stamp
    assert.equal(fs.readFileSync(path.join(docsDir(home), "README.md"), "utf8"), readme); // no index rewrite
  });
});

test("notes-stop: opted in -> the first run seeds the baseline silently; a new finding blocks; unchanged corpus stays silent", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    const first = stopRun(run, home);
    assert.equal(first.rc, 0, first.err);
    assert.doesNotMatch(first.out, /block|additionalContext/); // seeding: at most the index notice
    assert.equal(danglingSeeded(home), 2); // the two dangling links are seeded
    assert.equal(stopRun(run, home).out, "");
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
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
    stopRun(run, home); // seed
    const seeded = driftState(home).baseline;
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const optIn = path.join(privDir(home), ".project-docs");
    fs.rmSync(optIn);
    fs.mkdirSync(optIn);
    stopRun(run, home); // the areas read throws
    assert.deepEqual(driftState(home).baseline, seeded); // baseline unchanged
    fs.rmSync(optIn, { recursive: true });
    write("proj/docs/.agent/.project-docs", "");
    const blocked = JSON.parse(stopRun(run, home).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /new-missing\.md/);
  });
});

// Area ownership: docs/.agent/.project-docs lists `<area> <owner>` (areas are docs-relative); this session's owner is the `Owner:` line in its HANDOFF ## Now.
test("notes-stop: a new finding in an area another session owns warns, never blocks; in my own area it blocks", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    write("proj/docs/.agent/.project-docs", "# area owner\n.agent/plan/ api-pm\n");
    write("proj/docs/.agent/HANDOFF.md", "# Handoff\n\n## Now\n\n- Owner: ui-pm\n");
    stopRun(run, home); // seed
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const warned = JSON.parse(stopRun(run, home).out);
    assert.equal(warned.decision, undefined, JSON.stringify(warned));
    assert.match(warned.systemMessage, /another session owns.*new-missing\.md/s);
    write("proj/docs/.agent/HANDOFF.md", "# Handoff\n\n## Now\n\n- Owner: api-pm\n");
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md) [newer](newer-missing.md)\n");
    const blocked = JSON.parse(stopRun(run, home).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /newer-missing\.md/);
  });
});

test("notes-stop: linked worktree (.git is a file): gate status reads the common git dir -- missing and foreign hooks reported, an installed gate silent", () => withHome(({ home, run }) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
  const git = (cwd, ...args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  };
  const main = path.join(home, "main");
  const wt = path.join(home, "wt");
  fs.mkdirSync(main);
  git(main, "init", "-q");
  git(main, "commit", "-q", "--allow-empty", "-m", "init");
  git(main, "worktree", "add", "-q", wt, "-b", "wt");
  fs.mkdirSync(path.join(wt, "docs", ".agent", "hidden-note"), { recursive: true }); // the notes tree: the gate check runs only where it exists
  const gateOf = () => {
    const r = run(HOOK, [], { input: stopPayload(home, { cwd: wt }) });
    assert.equal(r.rc, 0, r.err);
    return r.out;
  };
  const hookFile = path.join(main, ".git", "hooks", "pre-commit"); // git reads hooks from the common dir, not the worktree's .git file
  assert.match(gateOf(), /no pre-commit hook is installed/);
  fs.writeFileSync(hookFile, "#!/bin/sh\necho other-tool\n");
  assert.match(gateOf(), /the pre-commit hook has no project-docs gate/);
  const installer = path.join(PLUGIN, "skills", "project-docs", "tools", "git_hooks.py");
  const inst = spawnSync("uv", ["run", "--no-project", "--quiet", installer, "--init"], { cwd: wt, encoding: "utf8", env });
  assert.equal(inst.status, 0, inst.stderr);
  assert.match(fs.readFileSync(hookFile, "utf8"), /project-docs pre-commit/); // the installer wrote the same dir the status reads
  assert.doesNotMatch(gateOf(), /pre-commit/);
}));

test("notes-stop: parseAreas / areaOwner -- longest prefix, comments, docs/ prefix, empty file owns nothing", async () => {
  const { parseAreas, areaOwner } = await import(pathToFileURL(HOOK).href);
  const a = parseAreas("# c\nplan/ x\r\ndocs/plan/b.md y\n\nreport z # tail\n");
  assert.equal(areaOwner(a, "plan/a.md"), "x");
  assert.equal(areaOwner(a, "plan/b.md"), "y");
  assert.equal(areaOwner(a, "report/R1.md"), "z");
  assert.equal(areaOwner(a, "reports/R1.md"), undefined);
  assert.equal(areaOwner(parseAreas(""), "plan/a.md"), undefined);
});
