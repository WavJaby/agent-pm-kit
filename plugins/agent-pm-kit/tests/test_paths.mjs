// SPDX-License-Identifier: MIT
// One root walk (lib/paths.mjs findRoot): projectRoot = ROOT_MARKERS, migrationProject = [".git"] with a cwd fallback. docs/.agent, the private corpus's own .git, never counts as a root.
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

// Today's answers, kept: the subdir's pyproject.toml is nearer than the repo's .git. projectRoot = subdir; the migration key = repo root.
test("monorepo: projectRoot = the pyproject.toml dir, migrationProject = the repo root", () => tree(({ p, mk, touch }) => {
  mk(".git");
  touch("packages/app/pyproject.toml");
  mk("packages/app/src");
  assert.equal(paths.projectRoot(p("packages/app/src")), p("packages/app"));
  assert.equal(migrationProject(p("packages/app/src")), p());
}));

// Today's answers, kept: no .git above -> migrationProject falls back to cwd.
test("non-git pyproject: projectRoot = its dir, migrationProject = cwd (no .git above)", () => tree(({ p, mk, touch }) => {
  touch("app/pyproject.toml");
  mk("app/sub");
  assert.equal(paths.projectRoot(p("app/sub")), p("app"));
  assert.equal(migrationProject(p("app/sub")), p("app/sub"));
}));

// Fails before the fix: migrationProject returned docs/.agent (its own .git), so the migration record was keyed by the corpus, not the project.
test("cwd inside docs/.agent: projectRoot and migrationProject are the repo root, never docs/.agent", () => tree(({ p, mk }) => {
  mk(".git");
  mk("docs/.agent/.git");
  mk("docs/.agent/plan");
  for (const cwd of [p("docs/.agent"), p("docs/.agent/plan")]) {
    assert.equal(paths.projectRoot(cwd), p(), cwd);
    assert.equal(migrationProject(cwd), p(), cwd);
  }
}));

test("findRoot: nearest dir holding any marker; null when none; a docs/.agent candidate never matches, whatever it holds", () => tree(({ p, mk, touch }) => {
  touch("a/x.marker");
  mk("a/b/c");
  assert.equal(paths.findRoot(p("a/b/c"), ["x.marker", ".git"]), p("a"));
  assert.equal(paths.findRoot(p("a/b/c"), ["no-such-marker-apk"]), null);
  touch("docs/.agent/x.marker");
  assert.equal(paths.findRoot(p("docs/.agent"), ["x.marker"]), null);
}));
