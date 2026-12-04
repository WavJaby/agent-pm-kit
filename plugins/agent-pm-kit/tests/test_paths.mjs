// SPDX-License-Identifier: MIT
// One project key (lib/paths.mjs): projectRoot = nearest docs/.agent, else nearest .git, else nearest pyproject.toml; migrationProject = projectRoot, cwd when none.
// The private corpus (docs/.agent, its own .git) never counts as a root, nor does anything at or below it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { migrationProject } from "../lib/migrations.mjs";
import * as paths from "../lib/paths.mjs";

// Fixture tree in a fresh temp dir, removed after fn. p(...rel): absolute path; mk(rel): dir; touch(rel): empty file, parents made.
function tree(fn) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roots-")));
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
    assert.equal(migrationProject(cwd), p(), cwd);
  }
}));

// Tier order: docs/.agent beats a nearer .git, even one nested under it (the corpus walk has no git bound).
test("tier order: a docs/.agent above a nearer .git is the project root", () => tree(({ p, mk }) => {
  mk("repo/docs/.agent");
  mk("repo/sub/.git");
  mk("repo/sub/src");
  assert.equal(paths.projectRoot(p("repo/sub/src")), p("repo"));
}));

// Tier order: .git beats a nearer pyproject.toml, so a monorepo without a corpus has one key: the repo root.
test("tier order: .git beats a nearer pyproject.toml; migrationProject is the same root", () => tree(({ p, mk, touch }) => {
  mk(".git");
  touch("packages/app/pyproject.toml");
  mk("packages/app/src");
  assert.equal(paths.projectRoot(p("packages/app/src")), p());
  assert.equal(migrationProject(p("packages/app/src")), p());
}));

// Non-git project: its own dir from any subdir; the migration key is that dir too (it was the session's cwd).
test("non-git pyproject: projectRoot and migrationProject are its dir, from a subdir", () => tree(({ p, mk, touch }) => {
  touch("app/pyproject.toml");
  mk("app/sub");
  assert.equal(paths.projectRoot(p("app/sub")), p("app"));
  assert.equal(migrationProject(p("app/sub")), p("app"));
}));

// A linked worktree's .git is a file; it marks that worktree's root.
test("git worktree: a .git file marks its root", () => tree(({ p, mk, touch }) => {
  touch("wt/.git");
  mk("wt/src");
  assert.equal(paths.projectRoot(p("wt/src")), p("wt"));
  assert.equal(migrationProject(p("wt/src")), p("wt"));
}));

// No marker above cwd: projectRoot null, migration key = cwd. Assumes no marker above the temp dir (the other fixtures assume the same).
test("no marker above cwd: projectRoot null, migrationProject = cwd", () => tree(({ p, mk }) => {
  mk("a/b/c");
  assert.equal(paths.projectRoot(p("a/b/c")), null);
  assert.equal(migrationProject(p("a/b/c")), p("a/b/c"));
}));

// cwd inside docs/.agent (its own .git; a papers repo with its own .git and pyproject.toml): the repo root from every corpus dir.
test("cwd inside docs/.agent: the repo root for both keys; markers inside the corpus never root", () => tree(({ p, mk, touch }) => {
  mk(".git");
  mk("docs/.agent/.git");
  mk("docs/.agent/plan");
  touch("docs/.agent/papers/x/pyproject.toml");
  mk("docs/.agent/papers/x/.git");
  for (const cwd of [p("docs/.agent"), p("docs/.agent/plan"), p("docs/.agent/papers/x")]) {
    assert.equal(paths.projectRoot(cwd), p(), cwd);
    assert.equal(migrationProject(cwd), p(), cwd);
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
