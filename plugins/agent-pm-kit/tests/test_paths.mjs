// SPDX-License-Identifier: MIT
// One project key (lib/paths.ts): projectRoot = nearest docs/.agent inside the nearest git repo, else that repo; with no repo, nearest docs/.agent, else nearest pyproject.toml.
// The private corpus (docs/.agent, its own .git) never counts as a root, nor does anything at or below it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import * as paths from "../lib/paths.ts";

// Fixture tree in a fresh temp dir, removed after fn. p(...rel): absolute path; mk(rel): dir; touch(rel): empty file, parents made.
function tree(fn) {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "roots-")));
  const p = (...rel) => path.join(d, ...rel);
  const mk = (rel) => fs.mkdirSync(p(rel), { recursive: true });
  const touch = (rel) => { mk(path.dirname(rel)); fs.writeFileSync(p(rel), ""); };
  try { return fn({ p, mk, touch }); } finally { fs.rmSync(d, { recursive: true, force: true }); }
}

// Fails before the fix: the package's pyproject.toml was nearer than .git, so docs-snap looked for docs/.agent under packages/app and committed nothing.
test("monorepo: docs/.agent at the repo root beats a pyproject.toml below it, from the package's src and from the package dir", () => tree(({ p, mk, touch }) => {
  mk(".git");
  mk("docs/.agent/.git");
  touch("packages/app/pyproject.toml");
  mk("packages/app/src");
  for (const cwd of [p("packages/app/src"), p("packages/app")]) {
    assert.equal(paths.projectRoot(cwd), p(), cwd);
  }
}));

// The corpus search stops at the nearest .git: a docs/.agent above it belongs to another project. Without the bound, the outer corpus keyed the nested repo,
// so docs-snap, git hooks and the gate acted on the outer root.
test("nested repo: a docs/.agent above it is not this repo's corpus; the nested repo is the root", () => tree(({ p, mk }) => {
  mk("repo/docs/.agent/plan");
  mk("repo/sub/.git");
  mk("repo/sub/src");
  assert.equal(paths.projectRoot(p("repo/sub/src")), p("repo/sub"));
  assert.equal(paths.projectRoot(p("repo/docs/.agent/plan")), p("repo")); // no .git above the corpus owner: its corpus, unbounded
}));

// No repo above cwd: the corpus is searched over the whole chain before pyproject.toml, even when pyproject.toml is nearer.
test("no .git anywhere: docs/.agent beats a nearer pyproject.toml", () => tree(({ p, mk, touch }) => {
  mk("docs/.agent/plan");
  touch("pkg/pyproject.toml");
  mk("pkg/src");
  assert.equal(paths.projectRoot(p("pkg/src")), p());
}));

// Tier order: .git beats a nearer pyproject.toml, so a monorepo without a corpus has one key: the repo root.
test("tier order: .git beats a nearer pyproject.toml", () => tree(({ p, mk, touch }) => {
  mk(".git");
  touch("packages/app/pyproject.toml");
  mk("packages/app/src");
  assert.equal(paths.projectRoot(p("packages/app/src")), p());
}));

// Non-git project: its own dir from any subdir.
test("non-git pyproject: projectRoot is its dir, from a subdir", () => tree(({ p, mk, touch }) => {
  touch("app/pyproject.toml");
  mk("app/sub");
  assert.equal(paths.projectRoot(p("app/sub")), p("app"));
}));

// A linked worktree's .git is a file; it marks that worktree's root.
test("git worktree: a .git file marks its root", () => tree(({ p, mk, touch }) => {
  touch("wt/.git");
  mk("wt/src");
  assert.equal(paths.projectRoot(p("wt/src")), p("wt"));
}));

// No marker above cwd: projectRoot null. Assumes no marker above the temp dir (the other fixtures assume the same).
test("no marker above cwd: projectRoot null", () => tree(({ p, mk }) => {
  mk("a/b/c");
  assert.equal(paths.projectRoot(p("a/b/c")), null);
}));

// cwd inside docs/.agent (its own .git; a papers repo with its own .git and pyproject.toml): the repo root from every corpus dir.
test("cwd inside docs/.agent: the repo root; markers inside the corpus never root", () => tree(({ p, mk, touch }) => {
  mk(".git");
  mk("docs/.agent/.git");
  mk("docs/.agent/plan");
  touch("docs/.agent/papers/x/pyproject.toml");
  mk("docs/.agent/papers/x/.git");
  for (const cwd of [p("docs/.agent"), p("docs/.agent/plan"), p("docs/.agent/papers/x")]) {
    assert.equal(paths.projectRoot(cwd), p(), cwd);
  }
}));

test("findRoot: nearest dir holding any marker; null when none; a candidate at or below docs/.agent never matches, whatever it holds", () => tree(({ p, mk, touch }) => {
  touch("a/x.marker");
  mk("a/b/c");
  assert.equal(paths.findRoot(p("a/b/c"), ["x.marker", ".git"]), p("a"));
  assert.equal(paths.findRoot(p("a/b/c"), ["no-such-marker-apk"]), null);
  touch("docs/.agent/x.marker");
  assert.equal(paths.findRoot(p("docs/.agent"), ["x.marker"]), null);
  touch("docs/.agent/papers/x/x.marker");
  assert.equal(paths.findRoot(p("docs/.agent/papers/x"), ["x.marker"]), null);
}));

// notesProject: the corpus is the project with the state marker (stateOn); a bare docs/.agent owns no notes.
test("notesProject: a bare docs/.agent is no corpus; the state marker makes it one", () => tree(({ p, mk, touch }) => {
  mk("repo/.git");
  mk("repo/docs/.agent");
  touch("repo/src/a.py");
  assert.equal(paths.notesProject(p("repo/src/a.py"), p("repo/src")).project, null);
  touch("repo/docs/.agent/.project-docs");
  assert.equal(paths.notesProject(p("repo/src/a.py"), p("repo/src")).project, p("repo").replace(/\\/g, "/")); // canonPath: forward slashes
}));

// P2b: the corpus belongs to the repo, not the checkout. A real `git worktree add`: from the worktree (any subdir) projectRoot is the main checkout's;
// the worktree's own docs/.agent is never read. Fails before P2b: projectRoot(wt/src) was wt (its .git file marked the root).
test("linked worktree (real git): projectRoot = the main checkout, from any subdir; a worktree's own docs/.agent is skipped", () => tree(({ p, mk }) => {
  const git = (cwd, ...args) => { const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
  mk("main");
  git(p("main"), "init", "-q");
  git(p("main"), "commit", "-q", "--allow-empty", "-m", "init");
  git(p("main"), "worktree", "add", "-q", p("wt"), "-b", "wt");
  mk("main/docs/.agent/plan");
  mk("wt/src/deep");
  const same = (a, b) => assert.equal(paths.canonPath(a).toLowerCase(), paths.canonPath(b).toLowerCase()); // git may respell the drive or case of the temp path
  same(paths.mainCheckout(p("wt")), p("main"));
  assert.equal(paths.mainCheckout(p("main")), p("main"));
  for (const cwd of [p("wt"), p("wt/src/deep")]) same(paths.projectRoot(cwd), p("main"));
  mk("wt/docs/.agent");
  same(paths.projectRoot(p("wt/src")), p("main"));
}));

test("pluginTools + uvRun + nodeRun: forward-slashed tool paths under a plugin root and runnable commands", () => {
  const root = path.join("E:", "plugin-root");
  const t = paths.pluginTools(root);
  assert.equal(t.docsStatePy, "E:/plugin-root/skills/project-docs/tools/docs_state.py");
  assert.equal(t.docsGraphPy, "E:/plugin-root/skills/project-docs/tools/docs_graph.py");
  assert.equal(t.docsDriftPy, "E:/plugin-root/skills/project-docs/tools/docs_drift.py");
  assert.equal(t.docsMovePy, "E:/plugin-root/skills/project-docs/tools/docs_move.py");
  assert.equal(t.contextUsagePy, "E:/plugin-root/skills/delegation-orchestrator/scripts/context_usage.py");
  assert.equal(t.routePy, "E:/plugin-root/skills/delegation-orchestrator/scripts/route.py");
  assert.equal(t.quotaStatusMjs, "E:/plugin-root/skills/delegation-orchestrator/scripts/quota_status.mjs");
  assert.equal(t.configMjs, "E:/plugin-root/tools/config.mjs");
  assert.equal(t.personalPy, "E:/plugin-root/tools/personal.py");
  assert.equal(t.worktreeSetMjs, "E:/plugin-root/tools/worktree_set.mjs");
  assert.equal(t.projectRulesMjs, "E:/plugin-root/tools/project_rules.mjs");
  assert.equal(t.projectStateMjs, "E:/plugin-root/hooks/project-state.mjs");
  assert.equal(paths.uvRun(t.docsStatePy, "rec"), 'uv run --no-project --quiet "E:/plugin-root/skills/project-docs/tools/docs_state.py" rec');
  assert.equal(paths.uvRun(t.docsStatePy), 'uv run --no-project --quiet "E:/plugin-root/skills/project-docs/tools/docs_state.py"');
  assert.equal(paths.nodeRun(t.worktreeSetMjs, "land wt"), 'node "E:/plugin-root/tools/worktree_set.mjs" land wt');
  assert.equal(paths.nodeRun(t.worktreeSetMjs), 'node "E:/plugin-root/tools/worktree_set.mjs"');
});
