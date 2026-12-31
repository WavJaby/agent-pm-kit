// SPDX-License-Identifier: MIT
// project-docs notes-stop: drift on docs change (baseline, opt-in, areas), generated blocks reported never written, `@@` notes. Both tools run in a worker thread of the hook.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { PLUGIN, SID, SOURCE_PLUGIN, hook, loadedMs, stopPayload, withHome } from "./harness.mjs";

const HOOK = path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-stop.mjs");
const CORE = path.join(SOURCE_PLUGIN, "skills", "project-docs", "hooks", "notes-stop-core.ts"); // library tests import the core, hook tests run the entry
const BEGIN = "<!-- index:begin -->",
  END = "<!-- index:end -->";

test("notes-stop: a stale index block is never rewritten; once seeded, a new one blocks as drift `generated-stale`", () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "notes-stop-")));
  try {
    const w = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    const stop = () => spawnSync(process.execPath, [HOOK, "--platform", "claude"], { input: JSON.stringify({ cwd: root, session_id: "s", hook_event_name: "Stop", agent_id: "w1" }), encoding: "utf8", timeout: loadedMs(5) }); // quiet: the whole test, two stops, 4.6 s
    w("pyproject.toml", '[project]\nname = "x"\n'); // project root marker
    w("docs/.agent/.project-docs", ""); // opted in
    const marked = `---\nkind: plan\none_line: plans\n---\n# Plans\n\n${BEGIN}\n${END}\n`;
    w("docs/.agent/plan/README.md", marked);
    w("docs/.agent/plan/alpha.md", "---\nkind: plan\none_line: the alpha plan\n---\n# Alpha\n");
    const seed = stop();
    assert.equal(seed.status, 0, seed.stderr);
    assert.doesNotMatch(seed.stdout, /block/); // seeding: the stale block joins the baseline
    w("docs/.agent/plan/beta.md", "---\nkind: plan\none_line: the beta plan\n---\n# Beta\n");
    w("docs/.agent/plan/README.md", marked.replace("# Plans", "# Plans v2")); // the README's finding line is unchanged; a new stale README blocks below
    w("docs/.agent/sub/README.md", `---\nkind: plan\none_line: sub\n---\n# Sub\n\n${BEGIN}\n${END}\n`);
    w("docs/.agent/sub/gamma.md", "---\nkind: plan\none_line: gamma\n---\n# Gamma\n");
    logWrite(root, "docs/.agent/sub/README.md", "s", root); // the worker wrote it
    const r = stop();
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, "block", r.stdout);
    assert.match(out.reason, /sub\/README\.md: index block stale/);
    assert.equal(fs.readFileSync(path.join(root, "docs/.agent/plan/README.md"), "utf8"), marked.replace("# Plans", "# Plans v2")); // never written by the hook
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Opt-in: drift runs only under docs/.agent/.project-docs. `dangling` adds two unresolved links. docs_drift also reports the private index README as an orphan; the seeded baseline holds it too, so the tests below count the dangling entries, not the total.
const ALPHA = (dangling) => `---\nkind: plan\none_line: the alpha plan\n---\n# Alpha\n\n${dangling ? "[gone](missing.md) [also gone](also-missing.md)\n" : "Settled.\n"}`;
function corpus(write, dangling, optedIn = true) {
  write("proj/pyproject.toml", '[project]\nname = "x"\n'); // project root marker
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
// PM: drift + one_line arrive as UserPromptSubmit context on the next prompt (`notes-stop.mjs prompt`); W: a worker's Stop, which keeps them.
const promptRun = (run, home, extra = {}) => run(HOOK, ["prompt"], { input: stopPayload(home, { cwd: path.join(home, "proj"), hook_event_name: "UserPromptSubmit", ...extra }) });
const W = { agent_id: "w1" };
// A worker's Stop blocks only on files it wrote this session: the notes-context outcome row an Edit/Write leaves (docs/.agent/.hook-log).
const logWrite = (home, rel, session = SID, proj = path.join(home, "proj")) => fs.appendFileSync(path.join(proj, "docs", ".agent", ".hook-log"), `${JSON.stringify({ session, event: "PreToolUse", tool: "Write", file: path.join(proj, rel) })}\n`);

test("notes-stop: old layout (corpus at docs/) -> silent for the PM, no file written", () => {
  withHome(({ home, run, write }) => {
    write("proj/pyproject.toml", '[project]\nname = "x"\n');
    write("proj/docs/NOTES.md", "# H\n\n[gone](missing.md)\n");
    write("proj/docs/.project-docs", "");
    write("proj/docs/hidden-note/x.pyi", "def f(): ...\n");
    write("proj/docs/plan/a.md", ALPHA(true));
    const before = fs.readdirSync(docsDir(home)).sort();
    const r = promptRun(run, home);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, "");
    assert.deepEqual(fs.readdirSync(docsDir(home)).sort(), before);
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false);
  });
});

// The opt-in question moved to project-state.mjs prompt (dispatch-only I6): notes-stop without a marker starts no tool, writes nothing, asks nothing.
test("notes-stop: not opted in -> no tool, no file in the project, never a block, no question", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true, false);
    write("proj/.git/HEAD", "ref: refs/heads/main\n");
    const before = listing(home),
      readme = fs.readFileSync(path.join(docsDir(home), "README.md"), "utf8");
    for (const r of [stopRun(run, home, W), promptRun(run, home), stopRun(run, home)]) {
      assert.equal(r.rc, 0, r.err);
      assert.equal(r.out, "");
    }
    assert.deepEqual(listing(home), before); // no .drift-state, no stamp
    assert.equal(fs.readFileSync(path.join(docsDir(home), "README.md"), "utf8"), readme); // no index rewrite
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false);
  });
});

test("notes-stop: opted in, PM -> seeding silent; a new finding never blocks the PM's Stop; the next prompt carries the drift line once", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    const first = promptRun(run, home);
    assert.equal(first.rc, 0, first.err);
    assert.equal(first.out, ""); // seeding is silent
    assert.equal(danglingSeeded(home), 2); // the two dangling links are seeded
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const stop = stopRun(run, home);
    assert.equal(stop.rc, 0, stop.err);
    assert.equal(stop.out, ""); // PM Stop: no block, no extra turn
    const p = promptRun(run, home);
    const out = JSON.parse(p.out);
    assert.equal(out.decision, undefined, p.out);
    assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.match(out.hookSpecificOutput.additionalContext, /^\[hook:notes-stop -> PM; not from the Manager\]\nproject-docs: docs_drift reports 1 new finding\(s\) since the last document change\.\n\n.*new-missing\.md/s);
    assert.equal(promptRun(run, home).out, ""); // reported once
    assert.equal(stopRun(run, home).out, "");
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false); // opted in: never offered
  });
});

test("notes-stop: opted in, worker -> a new finding blocks its Stop as before; its prompt run is silent", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    assert.equal(stopRun(run, home, W).out, ""); // seed
    logWrite(home, "docs/.agent/plan/alpha.md");
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    assert.equal(promptRun(run, home, W).out, ""); // prompt mode is the PM's
    const blocked = JSON.parse(stopRun(run, home, W).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /^\[hook:notes-stop -> Worker; not from the Manager\]\nproject-docs: docs_drift reports 1 new finding\(s\) since the last document change\.\n\n.*new-missing\.md/s);
  });
});

// A baseline written under another check list (an older hook): the next run re-seeds silently, so a newly added check's standing residue never blocks.
test("notes-stop: a baseline from a different check list re-seeds silently", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    stopRun(run, home, W); // seed
    const statePath = path.join(privDir(home), ".drift-state");
    fs.writeFileSync(statePath, JSON.stringify({ ...driftState(home), checks: "dangling" }));
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    assert.doesNotMatch(stopRun(run, home, W).out, /block/);
    assert.equal(danglingSeeded(home), 3); // the new finding joined the re-seeded baseline
    assert.notEqual(driftState(home).checks, "dangling");
  });
});

// The check list of the previous release: what orphan and kind report over an unchanged corpus is seeded, not dumped on the next turn.
test("notes-stop: a baseline from before evidence data and undated evidence docs were reported stays silent about them", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    write("proj/docs/.agent/plan/evidence/raw.log", "1\n");
    write("proj/docs/.agent/plan/evidence/old.md", "---\nkind: evidence\none_line: undated\n---\n# Old\n");
    promptRun(run, home); // seed
    const statePath = path.join(privDir(home), ".drift-state"),
      { checks, baseline } = driftState(home);
    assert.ok(baseline.some((f) => f.includes("raw.log")) && baseline.some((f) => f.includes("no ISO date")), baseline.join("\n"));
    fs.writeFileSync(statePath, JSON.stringify({ ...driftState(home), fingerprint: "old", checks: checks.replace(",kind", ""), baseline: baseline.filter((f) => !f.includes("evidence/")) }));
    assert.equal(promptRun(run, home).out, "");
    write("proj/docs/.agent/plan/evidence/new/raw.log", "1\n"); // no document changed: no run
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "more\n");
    assert.match(JSON.parse(promptRun(run, home).out).hookSpecificOutput.additionalContext, /1 new finding[\s\S]*plan\/evidence\/new\/: nothing/);
  });
});

// .project-docs unreadable when the areas are read (a directory: readFileSync throws EISDIR on every OS): the new finding must not be baselined, so it blocks once the file reads again.
test("notes-stop: an areas read that throws leaves the baseline unwritten; the finding is reported on the next run", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    stopRun(run, home, W); // seed
    const seeded = driftState(home).baseline;
    logWrite(home, "docs/.agent/plan/alpha.md");
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const optIn = path.join(privDir(home), ".project-docs");
    fs.rmSync(optIn);
    fs.mkdirSync(optIn);
    stopRun(run, home, W); // the areas read throws
    assert.deepEqual(driftState(home).baseline, seeded); // baseline unchanged
    fs.rmSync(optIn, { recursive: true });
    write("proj/docs/.agent/.project-docs", "");
    const blocked = JSON.parse(stopRun(run, home, W).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /new-missing\.md/);
  });
});

// Area ownership: docs/.agent/.project-docs lists `<area> <owner>` (areas are docs-relative); this session's owner is the `owner:` line of the same file.
test("notes-stop: a new finding in an area another session owns warns, never blocks; in my own area it blocks", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true);
    write("proj/docs/.agent/.project-docs", "# area owner\n.agent/plan/ api-pm\nowner: ui-pm\n");
    stopRun(run, home, W); // seed
    logWrite(home, "docs/.agent/plan/alpha.md");
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md)\n");
    const warned = JSON.parse(stopRun(run, home, W).out);
    assert.equal(warned.decision, undefined, JSON.stringify(warned));
    assert.match(warned.systemMessage, /another session owns.*new-missing\.md/s);
    write("proj/docs/.agent/.project-docs", "# area owner\n.agent/plan/ api-pm\nowner: api-pm\n");
    write("proj/docs/.agent/plan/alpha.md", ALPHA(true) + "[new](new-missing.md) [newer](newer-missing.md)\n");
    const blocked = JSON.parse(stopRun(run, home, W).out);
    assert.equal(blocked.decision, "block");
    assert.match(blocked.reason, /newer-missing\.md/);
  });
});

test("notes-stop: linked worktree (.git is a file): gate status reads the common git dir -- missing and foreign hooks reported, an installed gate silent", () =>
  withHome(({ home, run }) => {
    const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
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
    fs.mkdirSync(path.join(main, "docs", ".agent", "hidden-note"), { recursive: true }); // the notes tree, in the main checkout: the worktree reads its corpus (P2b); the gate check runs only where it exists
    fs.writeFileSync(path.join(main, "docs", ".agent", ".project-docs"), ""); // layout on, in the main checkout: the worktree reads its corpus (P2b); the gate check runs only where it exists
    const gateOf = () => {
      const r = promptRun(run, home, { cwd: wt });
      assert.equal(r.rc, 0, r.err);
      return contextOf(r);
    };
    const hookFile = path.join(main, ".git", "hooks", "pre-commit"); // git reads hooks from the common dir, not the worktree's .git file
    assert.equal(stopRun(run, home, { cwd: wt }).out, ""); // PM Stop: no missing-gate notice
    assert.equal(stopRun(run, home, { cwd: wt, ...W }).out, ""); // Worker Stop: no missing-gate message
    assert.match(gateOf(), /no pre-commit hook is installed/);
    assert.equal(gateOf(), ""); // delivered once per session
    fs.writeFileSync(hookFile, "#!/bin/sh\necho other-tool\n");
    assert.equal(stopRun(run, home, { cwd: wt }).out, ""); // Stop updates the stored notice
    assert.match(gateOf(), /the pre-commit hook has no project-docs gate/); // changed text delivered again
    const installer = path.join(PLUGIN, "skills", "project-docs", "tools", "git_hooks.mjs");
    const inst = spawnSync(process.execPath, [installer, "--init"], { cwd: wt, encoding: "utf8", env });
    assert.equal(inst.status, 0, inst.stderr);
    assert.match(fs.readFileSync(hookFile, "utf8"), /project-docs pre-commit/); // the installer wrote the same dir the status reads
    assert.equal(stopRun(run, home, { cwd: wt }).out, ""); // Stop clears the stored notice
    assert.doesNotMatch(gateOf(), /pre-commit/);
    assert.doesNotMatch(contextOf(promptRun(run, home, { cwd: wt, session_id: "clean-session" })), /pre-commit/);
  }));

// P2b: one shared .project-docs for every checkout of the repo; `owner: <name> [<checkout>]` names whose PM each line is (no checkout = the project root's).
test("notes-stop: ownerOf per checkout from the shared .project-docs -- bare line = main checkout, relative and absolute checkout keys, an unnamed worktree has no identity", async () => {
  const { ownerOf } = await import(pathToFileURL(CORE).href);
  withHome(({ home }) => {
    const git = (cwd, ...args) => {
      const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    const main = path.join(home, "main");
    fs.mkdirSync(path.join(main, "docs", ".agent"), { recursive: true });
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "init");
    for (const w of ["wt-ui", "wt-api", "wt-none"]) git(main, "worktree", "add", "-q", path.join(home, w), "-b", w);
    fs.mkdirSync(path.join(home, "wt-ui", "src"));
    fs.writeFileSync(path.join(main, "docs", ".agent", ".project-docs"), `plan/ ui-pm\nowner: main-pm\nowner: ui-pm ../wt-ui # relative to the project root\nowner: api-pm ${path.join(home, "wt-api")}\n`);
    assert.equal(ownerOf(main), "main-pm");
    assert.equal(ownerOf(path.join(main, "docs", ".agent")), "main-pm"); // the corpus's own dir belongs to the main checkout
    assert.equal(ownerOf(path.join(home, "wt-ui", "src")), "ui-pm");
    assert.equal(ownerOf(path.join(home, "wt-api")), "api-pm");
    assert.equal(ownerOf(path.join(home, "wt-none")), undefined);
  });
});

// 2026-12-07 bug: a worker in a linked worktree (no docs/.agent there; the corpus is the main checkout's) was blocked at Stop by old findings in files it never
// touched, which read as new because a docs_drift release reworded them. Now: identity survives a rewording, and a worker blocks only on files it wrote.
test("notes-stop: worker in a linked worktree -- an untouched old finding reworded does not block; a new finding in a file it wrote does", () =>
  withHome((h) => {
    const git = (cwd, ...args) => {
      const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    corpus(h.write, true);
    const proj = path.join(h.home, "proj"),
      wt = path.join(h.home, "wt");
    git(proj, "init", "-q");
    git(proj, "add", "pyproject.toml"); // docs/ stays uncommitted: the worktree has no corpus of its own
    git(proj, "commit", "-q", "-m", "init");
    git(proj, "worktree", "add", "-q", wt, "-b", "wt");
    assert.equal(promptRun(h.run, h.home).out, ""); // PM seeds
    const statePath = path.join(privDir(h.home), ".drift-state");
    const st = driftState(h.home);
    fs.writeFileSync(statePath, JSON.stringify({ ...st, baseline: st.baseline.map((f) => f.replace("which does not exist", "which is nowhere")) })); // older tool wording
    h.write("proj/docs/.agent/README.md", "# Private corpus v2\n\n[alpha](plan/alpha.md) [plans](plan/README.md)\n"); // a docs change: drift runs again
    const transcript = h.write("worker.jsonl", "{}\n");
    const workerStop = () => stopRun(h.run, h.home, { cwd: wt, session_id: WORKER, agent_id: "w1", transcript_path: transcript });
    const quiet = workerStop();
    assert.equal(quiet.rc, 0, quiet.err);
    assert.equal(blockReason(quiet), "", quiet.out);
    assert.equal(contextOf(promptRun(h.run, h.home)), ""); // the PM: nothing new either

    logWrite(h.home, "docs/.agent/plan/alpha.md", WORKER);
    h.write("proj/docs/.agent/plan/alpha.md", NEW_DRIFT);
    const blocked = blockReason(workerStop());
    assert.match(blocked, /^\[hook:notes-stop -> Worker; not from the Manager\]\nproject-docs: docs_drift reports 1 new finding\(s\) since the last document change\.\n\n.*new-missing\.md/s);
    assert.doesNotMatch(blocked, /also-missing/);
  }));

test("notes-stop: parseAreas / areaOwner -- longest prefix, comments, docs/ prefix, empty file owns nothing", async () => {
  const { parseAreas, areaOwner } = await import(pathToFileURL(CORE).href);
  const a = parseAreas("# c\nplan/ x\r\ndocs/plan/b.md y\n\nreport z # tail\n");
  assert.equal(areaOwner(a, "plan/a.md"), "x");
  assert.equal(areaOwner(a, "plan/b.md"), "y");
  assert.equal(areaOwner(a, "report/R1.md"), "z");
  assert.equal(areaOwner(a, "reports/R1.md"), undefined);
  assert.equal(areaOwner(parseAreas(""), "plan/a.md"), undefined);
  assert.equal(areaOwner(parseAreas("owner: ui-pm\nplan/ x\n"), "plan/a.md"), "x"); // the owner line is not an area
  assert.equal(areaOwner(parseAreas("owner: ui-pm\n"), "owner:/a.md"), undefined);
  assert.deepEqual(
    parseAreas("migration: incremental\nplan/ x\n").map((r) => r.area),
    ["plan/"],
  ); // a keyed setting is not an area `migration:` owned by `incremental`
});

test("notes-stop: drift baseline keys = file + kind + targets (no line numbers, no wording); compared by count per key", async () => {
  const { driftKey, freshFindings } = await import(pathToFileURL(CORE).href);
  assert.equal(driftKey(".agent/plan/a.md:99: table 80% numeric, no `data:` marker"), ".agent/plan/a.md | table | data:");
  assert.equal(driftKey(".agent/plan/a.md:7: table 55% numeric, no `data:` marker -- reworded"), ".agent/plan/a.md | table | data:");
  assert.equal(driftKey("r/x.md: names `y.py`, and no file of that name exists anywhere"), "r/x.md | names | y.py");
  assert.equal(driftKey("r/x.md: names `y.py`, and no file of that name in the corpus or a declared root"), "r/x.md | names | y.py"); // R16 rewording
  assert.notEqual(driftKey("r/x.md: links to `y.md`, which does not exist"), driftKey("r/x.md: names `y.md`, which does not exist"));
  assert.equal(driftKey("  `f` cited in 2 place(s)"), "`f` cited in 2 place(s)"); // no `<path>:` head: the whole text
  const base = ["plan/a.md:99: table", "plan/a.md: [x](m.md) does not exist"];
  assert.deepEqual(freshFindings(["plan/a.md:98: table", "plan/a.md: [x](m.md) does not exist"], base), []); // lines shifted: nothing new
  const two = ["plan/a.md:98: table", "plan/a.md:120: table", "plan/a.md: [x](m.md) does not exist"];
  assert.deepEqual(freshFindings(two, base), ["plan/a.md:98: table", "plan/a.md:120: table"]); // count rose: every line of that key
  assert.deepEqual(freshFindings([], base), []);
});

// S8 (P-c): the Stop check reads a code-root file only where this session's own Edit/Write calls named it, in the outcome log.
// Fixtures laid out as git lays them out (checkout: .git dir; worktree: .git file, gitdir:), no git binary; T4b runs git init, for Python's view of the code root.
const CONTEXT = path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-context.mjs");
const sha16 = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);
// Test spy, preloaded with NODE_OPTIONS=--import: logs every fs read, spawn and worker thread start of the hook, and of the tools it starts, to $SPY_LOG.
const SPY = `import fs from "node:fs";
import cp from "node:child_process";
import wt from "node:worker_threads";
import { syncBuiltinESMExports } from "node:module";
const log = (line) => fs.appendFileSync(process.env.SPY_LOG, line + "\\n");
const read = fs.readFileSync, spawnSync = cp.spawnSync, spawn = cp.spawn;
fs.readFileSync = (p, ...a) => { log("read " + String(p)); return read(p, ...a); };
cp.spawnSync = (cmd, args, ...a) => { log("spawn " + [cmd, ...(Array.isArray(args) ? args : [])].join(" ")); return spawnSync(cmd, args, ...a); };
cp.spawn = (cmd, args, ...a) => { log("spawn " + [cmd, ...(Array.isArray(args) ? args : [])].join(" ")); return spawn(cmd, args, ...a); };
const Worker = wt.Worker;
wt.Worker = class extends Worker { constructor(body, o) { log("worker " + o.workerData.url + " " + o.workerData.fn); super(body, o); } };
syncBuiltinESMExports();
`;
function projFixture(h, repo) {
  h.write("proj/pyproject.toml", '[project]\nname = "x"\n'); // project root marker
  h.write("proj/docs/.agent/.code-root", repo);
  h.write("proj/docs/.agent/hidden-note/.keep", "");
  h.write("proj/docs/.agent/.project-docs", ""); // layout on // the notes tree: notes-stop checks only where it exists
  return path.join(h.home, "proj");
}
function worktreeFixture(h) {
  const repo = path.join(h.home, "code", "repo");
  fs.mkdirSync(path.join(repo, ".git", "worktrees", "land"), { recursive: true });
  h.write("code/wt/land/.git", `gitdir: ${path.join(repo, ".git", "worktrees", "land").split(path.sep).join("/")}\n`);
  return repo;
}
// One hook run under the spy: exit, output, and the paths it read and the commands it spawned.
function spied(h, file, input, args = []) {
  const spy = h.write("spy.mjs", SPY),
    log = path.join(h.home, "spy.log");
  const r = h.run(file, args, { input, extraEnv: { NODE_OPTIONS: `--import ${pathToFileURL(spy).href}`, SPY_LOG: log } });
  const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  return {
    ...r,
    reads: lines.filter((l) => l.startsWith("read ")).map((l) => l.slice(5)),
    spawns: lines.filter((l) => l.startsWith("spawn ")).map((l) => l.slice(6)),
    staleRuns: lines.filter((l) => /^worker \S+\/notes\.(ts|mjs) staleReport$/.test(l)).length,
    driftRuns: lines.filter((l) => /^worker \S+\/drift\.(ts|mjs) driftFindings$/.test(l)).length,
  };
}
// The PreToolUse / PostToolUse notes-context run that logs one row, as Claude delivers it.
const logRow = (h, file, cwd, tool = "Edit", event = "PreToolUse", session = SID) => h.run(CONTEXT, [], { input: { session_id: session, cwd, hook_event_name: event, tool_name: tool, tool_input: { file_path: file } } });
const stopSpied = (h, proj, extra = {}) => spied(h, HOOK, stopPayload(h.home, { cwd: proj, ...extra }));
const promptSpied = (h, proj, extra = {}) => spied(h, HOOK, stopPayload(h.home, { cwd: proj, hook_event_name: "UserPromptSubmit", ...extra }), ["prompt"]);

test("notes-stop: a marker in a code-root worktree file this session edited is reported by its @code/ key; that file is read, and nothing spawns wsl", () =>
  withHome((h) => {
    const repo = worktreeFixture(h);
    const proj = projFixture(h, repo);
    const edited = h.write("code/wt/land/src/x.py", "def run():\n    return 1  # @@ marker\n");
    assert.equal(logRow(h, edited, proj).rc, 0);
    const stop = stopSpied(h, proj);
    assert.equal(stop.rc, 0, stop.err);
    assert.equal(stop.out, ""); // PM Stop: no pending-markers notice
    assert.ok(stop.reads.includes(edited), "the edited file is read at Stop");
    const r = promptSpied(h, proj);
    assert.equal(r.rc, 0, r.err);
    assert.match(contextOf(r), /1 file\(s\) carry unextracted `@@` notes \(@code\/src\/x\.py\)/);
    assert.match(contextOf(r), /--checkout <worktree>/); // extract reads the primary by default: a worktree's marker needs its checkout
    assert.equal(r.reads.slice(stop.reads.length).includes(edited), false, "prompt does not read code files");
    assert.deepEqual(
      r.spawns.filter((s) => /wsl/i.test(s)),
      [],
    );
    assert.equal(promptSpied(h, proj).out, ""); // once per session
    const workerStop = stopSpied(h, proj, W);
    assert.match(JSON.parse(workerStop.out).systemMessage, /1 file\(s\) carry unextracted `@@` notes \(@code\/src\/x\.py\)/); // Worker Stop keeps pending markers
  }));

test("notes-stop: a code-root file this session did not edit (never named, only read, or edited in another session) is not read and not reported", () =>
  withHome((h) => {
    const proj = projFixture(h, worktreeFixture(h));
    const edited = h.write("code/wt/land/src/x.py", "# @@ edited here\n");
    const untouched = h.write("code/repo/src/untouched.py", "# @@ never named, in the primary checkout\n"); // a scan of the code root reads this
    const readOnly = h.write("code/wt/land/src/read.py", "# @@ only read\n");
    const elsewhere = h.write("code/wt/land/src/elsewhere.py", "# @@ another session's edit\n");
    logRow(h, edited, proj);
    logRow(h, readOnly, proj, "Read", "PostToolUse");
    logRow(h, elsewhere, proj, "Edit", "PreToolUse", "another-session");
    const stop = stopSpied(h, proj);
    assert.equal(stop.rc, 0, stop.err);
    assert.equal(stop.out, "");
    assert.ok(stop.reads.includes(edited));
    for (const f of [untouched, readOnly, elsewhere]) assert.equal(stop.reads.includes(f), false, `read: ${f}`);
    const r = promptSpied(h, proj);
    assert.equal(r.rc, 0, r.err);
    assert.match(contextOf(r), /1 file\(s\) carry unextracted `@@` notes \(@code\/src\/x\.py\)/);
    const promptReads = r.reads.slice(stop.reads.length);
    for (const f of [edited, untouched, readOnly, elsewhere]) assert.equal(promptReads.includes(f), false, `prompt read: ${f}`);
    assert.doesNotMatch(r.out, /untouched|read\.py|elsewhere/);
  }));

test("notes-stop: an annotated code-root file whose bytes are unchanged starts no stale run", () =>
  withHome((h) => {
    const repo = worktreeFixture(h);
    const proj = projFixture(h, repo);
    const text = "def run():\n    return 1\n";
    h.write("code/repo/src/x.py", text);
    h.write("proj/docs/.agent/hidden-note/.notes-hashes.json", { files: { "@code/src/x.py": sha16(text) }, symbols: {}, bodies: {} });
    const r = stopSpied(h, proj);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, "");
    assert.equal(r.staleRuns, 0);
  }));

test("notes-stop: an annotated code-root file that moved is STRANDED: `stale` reports its .note file and the stop is blocked", () =>
  withHome((h) => {
    const repo = path.join(h.home, "code", "repo");
    h.write("code/repo/src/y.py", "def run():\n    return 1\n"); // the file moved here; src/x.py is gone
    assert.equal(spawnSync("git", ["init", "-q", repo], { encoding: "utf8" }).status, 0);
    const proj = projFixture(h, repo);
    h.write("proj/docs/.agent/hidden-note/@code/src/x.py.note", "## run\nthe note for run\n");
    h.write("proj/docs/.agent/hidden-note/.notes-index.json", { "@code/src/x.py": { run: "the note for run" } });
    h.write("proj/docs/.agent/hidden-note/.notes-hashes.json", { files: { "@code/src/x.py": sha16("gone") }, symbols: {}, bodies: {} });
    const r = stopSpied(h, proj);
    assert.ok(r.out, r.err);
    const out = JSON.parse(r.out);
    assert.equal(out.decision, "block", r.out);
    assert.match(out.reason, /STRANDED .*x\.py\.note/);
    // Same finding: blocked once, ever -- a PM's later Stop emits nothing (no dropped notice on Antigravity) and delivers still-open at the next prompt (once per session, no stale check at prompt); a worker's later Stop still emits systemMessage.
    const againStop = stopSpied(h, proj, { prompt_id: "p2" });
    assert.equal(againStop.out, "");
    const p1 = promptSpied(h, proj, { prompt_id: "p2" });
    assert.match(contextOf(p1), /STRANDED .*x\.py\.note.*still open/, p1.out);
    assert.equal(p1.staleRuns, againStop.staleRuns, "no stale run at prompt");
    assert.equal(promptSpied(h, proj, { prompt_id: "p3" }).out, ""); // once per session
    const s2Stop = stopSpied(h, proj, { session_id: "other-session", prompt_id: "p4" });
    assert.equal(s2Stop.out, "");
    const p2 = promptSpied(h, proj, { session_id: "other-session", prompt_id: "p4" });
    assert.match(contextOf(p2), /STRANDED .*x\.py\.note.*still open/, p2.out);
    assert.equal(p2.staleRuns, s2Stop.staleRuns, "no stale run at prompt");
    const workerAgain = stopSpied(h, proj, W);
    assert.match(JSON.parse(workerAgain.out).systemMessage, /STRANDED .*x\.py\.note.*still open/, workerAgain.out);
  }));

// Write-time one_line check: a doc created, a `##`/`###` heading added, a top-level symbol added to a .py with a module docstring -> one
// reminder (context, never a block) naming each file, once per change. Drift may block first on the new doc; the reminder then waits for a later Stop.
const REMINDER = /changed what these files hold/;
const contextOf = (r) => {
  try {
    return JSON.parse(r.out).hookSpecificOutput?.additionalContext ?? "";
  } catch {
    return "";
  }
};
test("notes-stop: one_line reminder -- created doc, new section, new symbol in a docstring module; once per change; moves, archive, code without docstring silent", () => {
  withHome(({ home, run, write }) => {
    corpus(write, false);
    const proj = path.join(home, "proj");
    const git = (...a) => assert.equal(spawnSync("git", ["-C", proj, "-c", "user.email=t@example.com", "-c", "user.name=t", ...a], { encoding: "utf8" }).status, 0, a.join(" "));
    write("proj/src/mod.py", '#!/usr/bin/env python\n"""Read the config once."""\n\ndef load():\n    return 1\n');
    write("proj/src/plain.py", "def a():\n    return 1\n");
    git("init", "-q", ".");
    git("add", "-A");
    git("commit", "-qm", "base");
    const seed = promptRun(run, home);
    assert.equal(seed.rc, 0, seed.err);
    assert.doesNotMatch(seed.out, REMINDER); // first run seeds silently

    write("proj/docs/.agent/plan/alpha.md", ALPHA(false) + "\n## Rollout\n\n```\n## not a heading\n```\n");
    write("proj/docs/.agent/plan/beta.md", "---\nkind: plan\none_line: the beta plan\n---\n# Beta\n");
    write("proj/docs/.agent/archive/plan/old.md", "---\nkind: plan\none_line: old\n---\n# Old\n");
    write("proj/src/mod.py", '#!/usr/bin/env python\n"""Read the config once."""\n\ndef load():\n    return 1\n\n\nclass Cache:\n    pass\n');
    write("proj/src/plain.py", "def a():\n    return 1\n\n\ndef b():\n    return 2\n");
    let ctx = "";
    for (let i = 0; i < 3 && !ctx; i++) ctx = contextOf(promptRun(run, home)); // a drift block on beta.md comes first
    assert.match(ctx, REMINDER);
    assert.match(ctx, /plan\/alpha\.md: new section\(s\) ## Rollout\n/);
    assert.match(ctx, /plan\/beta\.md: created/);
    assert.match(ctx, /src\/mod\.py: new symbol\(s\) Cache\n?/);
    assert.doesNotMatch(ctx, /not a heading|archive|plain\.py|load/);

    assert.doesNotMatch(promptRun(run, home).out, REMINDER); // once per change
    fs.renameSync(path.join(proj, "docs/.agent/plan/beta.md"), path.join(proj, "docs/.agent/plan/gamma.md"));
    for (let i = 0; i < 2; i++) assert.doesNotMatch(promptRun(run, home).out, REMINDER); // a move is no creation (twice: a drift block would defer it)
    git("add", "-A");
    git("commit", "-qm", "land");
    assert.doesNotMatch(promptRun(run, home).out, REMINDER); // committing adds nothing
  });
});

// Stop reminders go to the writer: two sessions share one corpus. The worker's Write rows are logged by notes-context (PreToolUse) with its transcript;
// a writer is live while that transcript was written in the last ACTIVE_SECS.
const WORKER = "worker-session";
const writerRow = (h, rel, session, transcript) => h.run(CONTEXT, [], { input: { session_id: session, transcript_path: transcript, cwd: path.join(h.home, "proj"), hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: path.join(h.home, "proj", rel) } } });
const ALPHA_REL = "docs/.agent/plan/alpha.md";
const NEW_DRIFT = ALPHA(true) + "[new](new-missing.md)\n";
function twoSessions(h) {
  corpus(h.write, true);
  assert.equal(promptRun(h.run, h.home).out, ""); // PM seeds
  const transcript = h.write("worker.jsonl", "{}\n"); // written just now: live
  return { transcript, workerStop: () => stopRun(h.run, h.home, { session_id: WORKER, agent_id: "w1", transcript_path: transcript }) };
}
const blockReason = (r) => {
  try {
    return JSON.parse(r.out).decision === "block" ? JSON.parse(r.out).reason : "";
  } catch {
    return "";
  }
};

test("notes-stop: a live worker's drift finding and one_line reminder skip the PM's prompt runs (fingerprint held) and reach the worker's Stop", () =>
  withHome((h) => {
    const { transcript, workerStop } = twoSessions(h);
    assert.equal(writerRow(h, ALPHA_REL, WORKER, transcript).rc, 0);
    h.write(ALPHA_REL.replace("docs", "proj/docs"), NEW_DRIFT + "\n## Rollout\n");
    for (let i = 0; i < 2; i++) {
      // twice: the second PM Stop must not see an advanced fingerprint either
      const pm = promptRun(h.run, h.home);
      assert.equal(pm.rc, 0, pm.err);
      assert.doesNotMatch(pm.out, /new-missing|Rollout/, pm.out);
    }
    const w = workerStop();
    assert.match(blockReason(w), /new-missing\.md/, w.out);
    let ctx = "";
    for (let i = 0; i < 3 && !ctx; i++) ctx = contextOf(workerStop()); // the drift block comes first; the reminder follows
    assert.match(ctx, /plan\/alpha\.md: new section\(s\) ## Rollout/);
  }));

test("notes-stop: a worker whose transcript went quiet past ACTIVE_SECS no longer holds its file: the PM's next prompt reports it", () =>
  withHome((h) => {
    const { transcript } = twoSessions(h);
    writerRow(h, ALPHA_REL, WORKER, transcript);
    h.write(ALPHA_REL.replace("docs", "proj/docs"), NEW_DRIFT);
    const quiet = new Date(Date.now() - 11 * 60_000); // 11 min > 600 s
    fs.utimesSync(transcript, quiet, quiet);
    assert.match(contextOf(promptRun(h.run, h.home)), /new-missing\.md/);
  }));

test("notes-stop: a doc the PM wrote last (after a live worker) and a doc no session logged (a Bash write) are reported to the PM's next prompt", () =>
  withHome((h) => {
    const { transcript } = twoSessions(h);
    writerRow(h, ALPHA_REL, WORKER, transcript);
    writerRow(h, ALPHA_REL, SID, path.join(h.home, "t.jsonl")); // the PM's own Write, after the worker's
    h.write(ALPHA_REL.replace("docs", "proj/docs"), NEW_DRIFT);
    assert.match(contextOf(promptRun(h.run, h.home)), /new-missing\.md/);

    writerRow(h, "docs/.agent/README.md", WORKER, transcript); // the worker is live and wrote something else
    h.write("proj/docs/.agent/plan/README.md", "# Plans\n\n- alpha.md\n[gone](bash-missing.md)\n"); // no row: written by a shell command
    assert.match(contextOf(promptRun(h.run, h.home, { prompt_id: "p2" })), /bash-missing\.md/);
  }));

test("notes-stop: Antigravity PostToolUse edit holds the file while PostToolUse read does not; Codex PreToolUse apply_patch still holds", async () => {
  const { heldFiles } = await import(pathToFileURL(CORE).href);
  withHome((h) => {
    corpus(h.write, true);
    const proj = path.join(h.home, "proj");
    h.write("proj/src/mod.py", "def f():\n    return 1\n");
    assert.equal(promptRun(h.run, h.home).out, ""); // PM seeds
    const agySid = "44444444-4444-4444-8444-444444444444";
    const codexSid = "55555555-5555-4555-8555-555555555555";
    const agyTranscript = h.write("agy-worker.jsonl", `${JSON.stringify({ type: "USER_INPUT", content: "Role: implementer\nTask: test\n" })}\n`);
    const codexTranscript = h.write("codex-worker.jsonl", "{}\n");
    const agyLog = (name, rel) =>
      h.run(CONTEXT, [], {
        platform: "antigravity",
        input: { hookEventName: "PostToolUse", conversationId: agySid, transcriptPath: agyTranscript, cwd: proj, toolCall: { name, args: { Path: path.join(proj, rel) } } },
      });
    assert.equal(agyLog("edit_file", ALPHA_REL).rc, 0);
    assert.equal(agyLog("read_file", "src/mod.py").rc, 0);
    fs.appendFileSync(path.join(proj, "docs", ".agent", ".hook-log"), `${JSON.stringify({ session: agySid, transcript: agyTranscript, event: "PostToolUse", tool: "read_file", file: path.join(proj, "docs/.agent/plan/README.md") })}\n`);
    assert.equal(
      h.run(CONTEXT, [], {
        platform: "codex",
        input: { hook_event_name: "PreToolUse", session_id: codexSid, transcript_path: codexTranscript, cwd: proj, tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Update File: docs/.agent/README.md\n*** End Patch" } },
      }).rc,
      0,
    );

    const held = heldFiles(proj, SID);
    assert.equal(held.has(ALPHA_REL), true, "Antigravity PostToolUse edit_file is held");
    assert.equal(held.has("docs/.agent/README.md"), true, "Codex PreToolUse apply_patch is held");
    assert.equal(held.has("src/mod.py"), false, "Antigravity PostToolUse read_file on code is not held");
    assert.equal(held.has("docs/.agent/plan/README.md"), false, "Antigravity PostToolUse read_file on doc is not held");

    h.write("proj/docs/.agent/plan/alpha.md", NEW_DRIFT);
    h.write("proj/docs/.agent/plan/README.md", "# Plans\n\n- alpha.md\n[gone](read-not-held.md)\n");
    const pm = promptRun(h.run, h.home);
    assert.equal(pm.rc, 0, pm.err);
    assert.match(contextOf(pm), /read-not-held\.md/); // read-only file is not held
    assert.doesNotMatch(pm.out, /new-missing\.md/); // edited file stays held for the Antigravity worker

    const agyStop = h.run(HOOK, [], {
      platform: "antigravity",
      input: { hookEventName: "Stop", conversationId: agySid, transcriptPath: agyTranscript, cwd: proj, continuationActive: false },
    });
    assert.equal(agyStop.rc, 0, agyStop.err);
    const out = JSON.parse(agyStop.out);
    assert.equal(out.decision, "continue", agyStop.out);
    assert.match(out.reason, /new-missing\.md/);
  });
});

// L3b F1: a worker's markers sit in its own worktree, not in the main checkout the corpus belongs to.
function plainWorktree(h) {
  const git = (cwd, ...args) => {
    const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const proj = path.join(h.home, "proj"),
    wt = path.join(h.home, "wt");
  h.write("proj/src/m.py", "def f():\n    return 1\n");
  git(proj, "init", "-q");
  git(proj, "add", "src");
  git(proj, "commit", "-q", "-m", "init");
  git(proj, "worktree", "add", "-q", wt, "-b", "wt");
  fs.mkdirSync(path.join(proj, "docs", ".agent", "hidden-note"), { recursive: true });
  h.write("proj/docs/.agent/.project-docs", ""); // layout on
  return { proj, wt };
}

test("notes-stop: a worker in a linked worktree is told of the markers in its own checkout", () =>
  withHome((h) => {
    const { wt } = plainWorktree(h);
    h.write("wt/src/n.py", "# @@ written by the worker\n");
    const r = stopRun(h.run, h.home, { cwd: wt, session_id: WORKER, agent_id: "w1" });
    assert.equal(r.rc, 0, r.err);
    assert.match(r.out, /1 file\(s\) carry unextracted `@@` notes \(src\/n\.py\).*In this worktree .*: run it from there\./);
  }));

test("notes-stop: a failing `notes.mjs stale` blocks once with its error, logs one hook error, and is not rerun until an input changes", () =>
  withHome((h) => {
    const { proj } = plainWorktree(h);
    h.write("proj/src/n.py", "x = 1\n");
    h.write("proj/docs/.agent/hidden-note/src/n.py.note", "stray text\n"); // no heading: the index rebuild refuses to read it
    h.write("proj/docs/.agent/hidden-note/src/m.py.note", "## f\nthe note\n"); // no index: the Stop runs stale
    const errors = () =>
      fs
        .readFileSync(path.join(h.home, ".agent-pm-kit", "hook-errors.log"), "utf8")
        .trim()
        .split("\n");
    const first = stopSpied(h, proj);
    const out = JSON.parse(first.out);
    assert.equal(out.decision, "block", first.out);
    assert.match(out.reason, /`notes\.mjs stale` failed, so no note is being checked[\s\S]*text before the first/);
    assert.equal(first.staleRuns, 1);
    assert.ok(!first.spawns.some((s) => /notes\.(py|mjs)/.test(s)), "no process of its own");
    const again = stopSpied(h, proj);
    assert.equal(again.out, "");
    assert.equal(again.staleRuns - first.staleRuns, 0, "the spy log accumulates: no further stale run");
    const p = promptSpied(h, proj);
    assert.match(contextOf(p), /notes\.mjs stale failed .*still open/, p.out);
    assert.match(contextOf(p), /no pre-commit hook is installed/, p.out);
    assert.equal(p.staleRuns - first.staleRuns, 0, "no stale run at prompt");
    assert.equal(errors().length, 1);
    fs.rmSync(path.join(proj, "docs", ".agent", "hidden-note", "src", "n.py.note"));
    const fixed = stopSpied(h, proj);
    assert.equal(fixed.staleRuns - first.staleRuns, 1);
    assert.doesNotMatch(fixed.out, /failed/);
    assert.doesNotMatch(promptSpied(h, proj, { session_id: "clean-session" }).out, /still open/); // clean Stop cleared the still-open notice
    assert.ok(fs.existsSync(path.join(proj, "docs", ".agent", "hidden-note", ".notes-index.json")), "the missing index was rebuilt");
  }));

test("notes-stop: a worker's notes notice does not skip its drift check: the block wins and carries the notice", () =>
  withHome((h) => {
    corpus(h.write, true);
    const proj = path.join(h.home, "proj");
    fs.mkdirSync(path.join(privDir(h.home), "hidden-note"), { recursive: true });
    assert.equal(promptRun(h.run, h.home).out, ""); // PM seeds the drift baseline
    h.write("proj/src/n.py", "# @@ pending\n");
    logWrite(h.home, "docs/.agent/plan/alpha.md", WORKER);
    h.write("proj/docs/.agent/plan/alpha.md", NEW_DRIFT);
    const reason = blockReason(stopRun(h.run, h.home, { cwd: proj, session_id: WORKER, agent_id: "w1", transcript_path: h.write("worker.jsonl", "{}\n") }));
    assert.match(reason, /docs_drift reports[\s\S]*new-missing\.md[\s\S]*1 file\(s\) carry unextracted `@@` notes/);
  }));

// S1 (dispatch-only I1): drift, one_line and notes halves follow layoutOn. `layout: off` with a dangling corpus and a `@@` marker -> silent, no .drift-state, no offer.
test("notes-stop: `layout: off` -> no drift run, no notes reminder, no opt-in offer, no file written", () => {
  withHome(({ home, run, write }) => {
    corpus(write, true, false);
    write("proj/.git/HEAD", "ref: refs/heads/main\n");
    write("proj/docs/.agent/.project-docs", "layout: off\n");
    write("proj/docs/.agent/hidden-note/.keep", "");
    write("proj/src/n.py", "# @@ a marker\n");
    logWrite(home, "src/n.py");
    const before = listing(home);
    for (const r of [promptRun(run, home), stopRun(run, home)]) {
      assert.equal(r.rc, 0, r.err);
      assert.equal(r.out, "");
    }
    assert.deepEqual(listing(home), before);
    assert.equal(fs.existsSync(path.join(home, ".agent-pm-kit", "project-docs-asked.json")), false);
  });
});

test("notes-stop: a broken link under reference/src/ is reported", () =>
  withHome((h) => {
    corpus(h.write, false);
    h.write("proj/docs/.agent/reference/src/mod.md", "---\none_line: mod\n---\n# Mod\n");
    assert.equal(promptRun(h.run, h.home).out, ""); // seeds
    h.write("proj/docs/.agent/reference/src/mod.md", "---\none_line: mod\n---\n# Mod\n\n[gone](src-missing.md)\n");
    assert.match(contextOf(promptRun(h.run, h.home)), /src\/mod\.md: links to `src-missing\.md`/);
  }));

const driftRuns = (r) => r.driftRuns; // the spy log accumulates over a home
const workerSpied = (h) => spied(h, HOOK, stopPayload(h.home, { cwd: path.join(h.home, "proj"), agent_id: "w1" })); // a worker's Stop runs drift and one_line

test("notes-stop: an edit under papers/x/source/ starts no drift run and no reminder; one beside it does", () =>
  withHome((h) => {
    corpus(h.write, false);
    h.write("proj/docs/.agent/papers/x/source/README.md", "# Template\n");
    h.write("proj/docs/.agent/papers/x/notes.md", "# Notes\n");
    const seed = workerSpied(h);
    assert.equal(driftRuns(seed), 1, seed.err);
    h.write("proj/docs/.agent/papers/x/source/README.md", "# Template\n\n## Added\n\n[gone](missing-in-source.md)\n");
    h.write("proj/docs/.agent/papers/x/source/deep/new.md", "# New\n");
    const source = workerSpied(h);
    assert.equal(driftRuns(source), 1);
    assert.equal(source.out, "");
    h.write("proj/docs/.agent/papers/x/notes.md", "# Notes\n\nMore.\n");
    assert.equal(driftRuns(workerSpied(h)), 2);
  }));

test("notes-stop: an edit of a rule file or .agents/AGENTS.md runs the check; the finding reaches the PM, and the worker that wrote it", () =>
  withHome((h) => {
    corpus(h.write, false);
    h.write("proj/.agents/AGENTS.md", "# Project\n");
    h.write("proj/.agents/rules/style.md", "# Style\n");
    assert.equal(promptRun(h.run, h.home).out, ""); // seeds
    h.write("proj/.agents/rules/style.md", "# Style\n\n[gone](rule-missing.md)\n");
    assert.match(contextOf(promptRun(h.run, h.home)), /\.agents\/rules\/style\.md: links to `rule-missing\.md`/);
    h.write("proj/.agents/AGENTS.md", "# Project\n\n[gone](agents-missing.md)\n");
    logWrite(h.home, ".agents/AGENTS.md", WORKER);
    assert.match(blockReason(stopRun(h.run, h.home, { session_id: WORKER, ...W })), /\.agents\/AGENTS\.md: links to `agents-missing\.md`/);
  }));

test("notes-stop: a failing drift tool gives one notice and one hook error, is not rerun until a document changes, and never blocks", () =>
  withHome((h) => {
    corpus(h.write, false);
    const errors = () =>
      fs
        .readFileSync(path.join(h.home, ".agent-pm-kit", "hook-errors.log"), "utf8")
        .trim()
        .split("\n");
    const bad = h.write("proj/docs/.agent/plan/bad/README.md", "");
    fs.writeFileSync(bad, Buffer.from("<!-- index:begin -->\n\xff\n<!-- index:end -->\n", "latin1")); // no UTF-8: the listing cannot be rendered
    const first = promptRun(h.run, h.home);
    assert.equal(first.rc, 0, first.err);
    assert.match(contextOf(first), /the docs check failed[\s\S]*docs_drift failed \(throw\): .*not UTF-8/);
    for (let i = 0; i < 2; i++) assert.equal(promptRun(h.run, h.home).out, "");
    assert.equal(errors().length, 1);
    h.write("proj/docs/.agent/plan/alpha.md", ALPHA(false) + "More.\n");
    const worker = stopRun(h.run, h.home, W);
    assert.match(JSON.parse(worker.out).systemMessage, /docs_drift failed/); // a notice, no `decision`
    assert.equal(JSON.parse(worker.out).decision, undefined);
    assert.equal(errors().length, 2);
    fs.rmSync(bad);
    h.write("proj/docs/.agent/plan/alpha.md", ALPHA(false) + "Even more.\n");
    assert.equal(promptRun(h.run, h.home).out, ""); // the tool works again: seeds
    assert.equal(danglingSeeded(h.home), 0);
  }));

test("notes-stop: a one_line snapshot taken with another skip set is re-seeded: docs new to the walk are not reported as created", () =>
  withHome((h) => {
    corpus(h.write, false);
    promptRun(h.run, h.home);
    const file = path.join(privDir(h.home), ".drift-state");
    const { oneLineSkip, ...before } = driftState(h.home);
    fs.writeFileSync(file, JSON.stringify(before));
    h.write("proj/docs/.agent/reference/src/mod.md", "---\none_line: mod\n---\n# Mod\n");
    assert.doesNotMatch(promptRun(h.run, h.home).out, REMINDER);
    assert.ok("docs/.agent/reference/src/mod.md" in driftState(h.home).oneLine);
  }));

test("notes-stop: PM Stop with missing gate or pending markers emits nothing and logs no hook error on Antigravity and Claude; next prompt carries each once; changed text delivers again", () =>
  withHome((h) => {
    const { proj } = plainWorktree(h);
    const errLog = path.join(h.state, "hook-errors.log");
    const agyTp = h.write("brain/44444444-4444-4444-8444-444444444444/.system_generated/logs/transcript_full.jsonl", `${JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>\nPlease check.\n</USER_REQUEST>" })}\n`);
    const agyBase = { conversationId: "44444444-4444-4444-8444-444444444444", rootConversationId: "44444444-4444-4444-8444-444444444444", cwd: proj, lastUserInput: "Please check.", transcriptPath: agyTp, workspacePaths: [proj] };
    const claudeStop = () => h.run(hook("run.mjs"), ["Stop"], { input: stopPayload(h.home, { cwd: proj }), cwd: proj, platform: "claude" });
    const agyStop = () => h.run(hook("run.mjs"), ["Stop"], { input: { ...agyBase, hookEventName: "Stop", continuationActive: false }, cwd: proj, platform: "antigravity" });
    const agyPrompt = (input = "next") => h.run(hook("run.mjs"), ["PreInvocation"], { input: { ...agyBase, hookEventName: "PreInvocation", invocationNum: 0, lastUserInput: input }, cwd: proj, platform: "antigravity" });
    const agyText = (r) =>
      r.out
        ? (JSON.parse(r.out)
            .injectSteps?.map((s) => s.systemMessage?.systemMessage ?? "")
            .join("\n") ?? "")
        : "";

    // Missing gate: Stop is silent with zero hook errors on both platforms; Antigravity prompt gets it once.
    assert.equal(claudeStop().out, "");
    assert.equal(agyStop().out, "");
    assert.equal(fs.existsSync(errLog), false);
    const p1 = agyPrompt();
    assert.match(agyText(p1), /no pre-commit hook is installed/);
    assert.doesNotMatch(agyText(agyPrompt()), /pre-commit/);

    // Pending markers: Stop stores the notice with zero hook errors; Claude prompt gets it once; a marker added after Stop is not found at the prompt (no sweep); after the next Stop the changed text delivers again; removing markers before Stop clears the notice.
    h.write("proj/src/a.py", "# @@ note a\n");
    assert.equal(claudeStop().out, "");
    assert.equal(agyStop().out, "");
    assert.equal(fs.existsSync(errLog), false);
    const cp1 = contextOf(h.run(hook("run.mjs"), ["UserPromptSubmit"], { input: stopPayload(h.home, { cwd: proj, hook_event_name: "UserPromptSubmit", prompt: "hi" }), cwd: proj, platform: "claude" }));
    assert.match(cp1, /1 file\(s\) carry unextracted `@@` notes \(src\/a\.py\)/);
    assert.doesNotMatch(contextOf(h.run(hook("run.mjs"), ["UserPromptSubmit"], { input: stopPayload(h.home, { cwd: proj, hook_event_name: "UserPromptSubmit", prompt: "hi2" }), cwd: proj, platform: "claude" })), /unextracted/);
    h.write("proj/src/b.py", "# @@ note b\n");
    assert.equal(h.run(hook("run.mjs"), ["UserPromptSubmit"], { input: stopPayload(h.home, { cwd: proj, hook_event_name: "UserPromptSubmit", prompt: "hi-nosweep" }), cwd: proj, platform: "claude" }).out, ""); // no sweep at prompt: src/b.py added after Stop is not found
    assert.equal(claudeStop().out, "");
    const cp2 = contextOf(h.run(hook("run.mjs"), ["UserPromptSubmit"], { input: stopPayload(h.home, { cwd: proj, hook_event_name: "UserPromptSubmit", prompt: "hi3" }), cwd: proj, platform: "claude" }));
    assert.match(cp2, /2 file\(s\) carry unextracted `@@` notes/);

    // Removing the markers before the next Stop clears the pending-markers notice; installing the gate clears notices altogether.
    h.write("proj/src/a.py", "a = 1\n");
    h.write("proj/src/b.py", "b = 2\n");
    assert.equal(claudeStop().out, "");
    const cpClearedMarkers = contextOf(h.run(hook("run.mjs"), ["UserPromptSubmit"], { input: stopPayload(h.home, { cwd: proj, session_id: "after-clear", hook_event_name: "UserPromptSubmit", prompt: "hi4" }), cwd: proj, platform: "claude" }));
    assert.doesNotMatch(cpClearedMarkers, /carry unextracted/);
    assert.match(cpClearedMarkers, /no pre-commit hook is installed/);

    // Still-open blocked note + pending marker both arrive at the prompt; a blocking Stop clears any earlier stored notice.
    h.write("proj/src/c.py", "# @@ note c\n");
    assert.equal(claudeStop().out, "");
    h.write("proj/docs/.agent/hidden-note/.notes-hashes.json", { files: { "src/gone.py": sha16("gone") }, symbols: {}, bodies: {} });
    h.write("proj/docs/.agent/hidden-note/src/gone.py.note", "## f\nthe note\n");
    const blk = JSON.parse(claudeStop().out);
    assert.equal(blk.decision, "block");
    assert.match(blk.reason, /STRANDED/);
    assert.equal(promptSpied(h, proj, { session_id: "after-block" }).out, ""); // blocking Stop cleared the earlier pending-marker notice
    assert.equal(claudeStop().out, ""); // already blocked: still open
    const stillOpenPrompt = contextOf(h.run(hook("run.mjs"), ["UserPromptSubmit"], { input: stopPayload(h.home, { cwd: proj, session_id: "still-open-session", hook_event_name: "UserPromptSubmit", prompt: "hi5" }), cwd: proj, platform: "claude" }));
    assert.match(stillOpenPrompt, /STRANDED.*still open/);
    assert.match(stillOpenPrompt, /1 file\(s\) carry unextracted `@@` notes \(src\/c\.py\)/);

    // Clearing every source of notices removes `notices` from state and makes the next session's prompt silent.
    h.write("proj/src/c.py", "c = 3\n");
    fs.rmSync(path.join(proj, "docs", ".agent", "hidden-note", "src", "gone.py.note"));
    fs.rmSync(path.join(proj, "docs", ".agent", "hidden-note", ".notes-hashes.json"));
    const inst = h.exec(process.execPath, [path.join(PLUGIN, "skills", "project-docs", "tools", "git_hooks.mjs"), "--init"], { cwd: proj });
    assert.equal(inst.rc, 0, inst.err);
    assert.equal(claudeStop().out, "");
    const stopState = JSON.parse(fs.readFileSync(path.join(proj, "docs", ".agent", "hidden-note", ".notes-stop-state"), "utf8"));
    assert.equal("notices" in stopState, false);
    assert.equal(h.run(hook("run.mjs"), ["UserPromptSubmit"], { input: stopPayload(h.home, { cwd: proj, session_id: "fully-clean", hook_event_name: "UserPromptSubmit", prompt: "hi6" }), cwd: proj, platform: "claude" }).out, "");
    assert.equal(fs.existsSync(errLog), false);
  }));
