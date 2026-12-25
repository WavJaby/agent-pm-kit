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
import { parseBrief } from "../lib/brief.ts";
import { ownSession } from "../lib/platform/index.ts";
import { sourceSuffixes } from "../lib/project-docs/lang/index.ts";
import { seat } from "../lib/seat.ts";
import { MESSAGE_KEY } from "../lib/sticky.ts";

// Fixture tree in a fresh temp dir, removed after fn. p(...rel): absolute path; mk(rel): dir; touch(rel): empty file, parents made.
function tree(fn) {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "roots-")));
  const p = (...rel) => path.join(d, ...rel);
  const mk = (rel) => fs.mkdirSync(p(rel), { recursive: true });
  const touch = (rel) => {
    mk(path.dirname(rel));
    fs.writeFileSync(p(rel), "");
  };
  try {
    return fn({ p, mk, touch });
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

// Fails before the fix: the package's pyproject.toml was nearer than .git, so docs-snap looked for docs/.agent under packages/app and committed nothing.
test("monorepo: docs/.agent at the repo root beats a pyproject.toml below it, from the package's src and from the package dir", () =>
  tree(({ p, mk, touch }) => {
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
test("nested repo: a docs/.agent above it is not this repo's corpus; the nested repo is the root", () =>
  tree(({ p, mk }) => {
    mk("repo/docs/.agent/plan");
    mk("repo/sub/.git");
    mk("repo/sub/src");
    assert.equal(paths.projectRoot(p("repo/sub/src")), p("repo/sub"));
    assert.equal(paths.projectRoot(p("repo/docs/.agent/plan")), p("repo")); // no .git above the corpus owner: its corpus, unbounded
  }));

// No repo above cwd: the corpus is searched over the whole chain before pyproject.toml, even when pyproject.toml is nearer.
test("no .git anywhere: docs/.agent beats a nearer pyproject.toml", () =>
  tree(({ p, mk, touch }) => {
    mk("docs/.agent/plan");
    touch("pkg/pyproject.toml");
    mk("pkg/src");
    assert.equal(paths.projectRoot(p("pkg/src")), p());
  }));

// Tier order: .git beats a nearer pyproject.toml, so a monorepo without a corpus has one key: the repo root.
test("tier order: .git beats a nearer pyproject.toml", () =>
  tree(({ p, mk, touch }) => {
    mk(".git");
    touch("packages/app/pyproject.toml");
    mk("packages/app/src");
    assert.equal(paths.projectRoot(p("packages/app/src")), p());
  }));

// Non-git project: its own dir from any subdir.
test("non-git pyproject: projectRoot is its dir, from a subdir", () =>
  tree(({ p, mk, touch }) => {
    touch("app/pyproject.toml");
    mk("app/sub");
    assert.equal(paths.projectRoot(p("app/sub")), p("app"));
  }));

// A linked worktree's .git is a file; it marks that worktree's root.
test("git worktree: a .git file marks its root", () =>
  tree(({ p, mk, touch }) => {
    touch("wt/.git");
    mk("wt/src");
    assert.equal(paths.projectRoot(p("wt/src")), p("wt"));
  }));

// No marker above cwd: projectRoot null. Assumes no marker above the temp dir (the other fixtures assume the same).
test("no marker above cwd: projectRoot null", () =>
  tree(({ p, mk }) => {
    mk("a/b/c");
    assert.equal(paths.projectRoot(p("a/b/c")), null);
  }));

// cwd inside docs/.agent (its own .git; a papers repo with its own .git and pyproject.toml): the repo root from every corpus dir.
test("cwd inside docs/.agent: the repo root; markers inside the corpus never root", () =>
  tree(({ p, mk, touch }) => {
    mk(".git");
    mk("docs/.agent/.git");
    mk("docs/.agent/plan");
    touch("docs/.agent/papers/x/pyproject.toml");
    mk("docs/.agent/papers/x/.git");
    for (const cwd of [p("docs/.agent"), p("docs/.agent/plan"), p("docs/.agent/papers/x")]) {
      assert.equal(paths.projectRoot(cwd), p(), cwd);
    }
  }));

test("findRoot: nearest dir holding any marker; null when none; a candidate at or below docs/.agent never matches, whatever it holds", () =>
  tree(({ p, mk, touch }) => {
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
test("notesProject: a bare docs/.agent is no corpus; the state marker makes it one", () =>
  tree(({ p, mk, touch }) => {
    mk("repo/.git");
    mk("repo/docs/.agent");
    touch("repo/src/a.py");
    assert.equal(paths.notesProject(p("repo/src/a.py"), p("repo/src")).project, null);
    touch("repo/docs/.agent/.project-docs");
    assert.equal(paths.notesProject(p("repo/src/a.py"), p("repo/src")).project, p("repo").replace(/\\/g, "/")); // canonPath: forward slashes
  }));

// P2b: the corpus belongs to the repo, not the checkout. A real `git worktree add`: from the worktree (any subdir) projectRoot is the main checkout's;
// the worktree's own docs/.agent is never read. Fails before P2b: projectRoot(wt/src) was wt (its .git file marked the root).
test("linked worktree (real git): projectRoot = the main checkout, from any subdir; a worktree's own docs/.agent is skipped", () =>
  tree(({ p, mk }) => {
    const git = (cwd, ...args) => {
      const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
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

test("pluginTools + nodeRun: forward-slashed tool paths under a plugin root and runnable commands", () => {
  const root = path.join("E:", "plugin-root");
  const t = paths.pluginTools(root);
  assert.equal(t.docsStateMjs, "E:/plugin-root/skills/project-docs/tools/docs_state.mjs");
  assert.equal(t.docsGraphMjs, "E:/plugin-root/skills/project-docs/tools/docs_graph.mjs");
  assert.equal(t.docsDriftMjs, "E:/plugin-root/skills/project-docs/tools/docs_drift.mjs");
  assert.equal(t.docsMoveMjs, "E:/plugin-root/skills/project-docs/tools/docs_move.mjs");
  assert.equal(t.contextUsageMjs, "E:/plugin-root/skills/delegation-orchestrator/scripts/context_usage.mjs");
  assert.equal(t.routeMjs, "E:/plugin-root/skills/delegation-orchestrator/scripts/route.mjs");
  assert.equal(t.quotaStatusMjs, "E:/plugin-root/skills/delegation-orchestrator/scripts/quota_status.mjs");
  assert.equal(t.configMjs, "E:/plugin-root/tools/config.mjs");
  assert.equal(t.personalMjs, "E:/plugin-root/tools/personal.mjs");
  assert.equal(t.worktreeSetMjs, "E:/plugin-root/tools/worktree_set.mjs");
  assert.equal(t.projectRulesMjs, "E:/plugin-root/tools/project_rules.mjs");
  assert.equal(paths.nodeRun(t.worktreeSetMjs, "land wt"), 'node "E:/plugin-root/tools/worktree_set.mjs" land wt');
  assert.equal(paths.nodeRun(t.worktreeSetMjs), 'node "E:/plugin-root/tools/worktree_set.mjs"');
});

// ---- which checkout a source file belongs to (codeKey) and the key its notes sit under (indexKey). Expected values are literals; UNC spellings are pure rows, a WSL share cannot be read here.
/** Fake checkouts under dir. code = repo; wt (gitdir with slashes), wtb (with backslashes) = its worktrees; other = foreign repo; broken = gitdir missing; broken2 = no gitdir line; proj* = projects. -> dir as canonPath spells it. */
function checkouts(dir) {
  const T = paths.canonPath(dir);
  const put = (rel, text) => {
    const f = path.join(dir, rel);
    fs.mkdirSync(text === undefined ? f : path.dirname(f), { recursive: true });
    if (text !== undefined) fs.writeFileSync(f, text);
  };
  for (const rel of [
    "code/.git/worktrees/wt",
    "code/.git/worktrees/wtb",
    "other/.git",
    "proj3/docs/.agent",
    "proj4/.git",
    "proj4/docs/.agent",
    "proj4/.git/worktrees/w4",
    "proj4/.git/worktrees/w5",
    "proj6/.git/worktrees/w6",
    "proj6/docs/.agent",
    "proj7/.git/worktrees/w7",
    "proj7/docs/.agent",
    "proj8/.git/worktrees/w8",
    "proj8/docs/.agent",
  ])
    put(rel);
  for (const rel of [
    "code/src/a.py",
    "code/README.md",
    "wt/src/a.py",
    "wtb/src/a.py",
    "other/src/x.py",
    "proj/src/host.py",
    "proj3/src/x.py",
    "proj4/src/own.py",
    "broken/src/a.py",
    "broken2/src/a.py",
    "nochk/src/a.py",
    "proj5/src/own.py",
    "proj/nested/src/a.py",
    "proj4wt/src/own.py",
    "proj4/wt5/src/own.py",
    "proj6/src/own.py",
    "proj6wt/src/own.py",
    "proj7/src/own.py",
    "proj7wt/src/own.py",
    "proj8/src/own.py",
    "proj8wt/src/a.py",
  ])
    put(rel, "");
  put("wt/.git", `gitdir: ${T}/code/.git/worktrees/wt\n`);
  put("wtb/.git", `gitdir: ${T}\\code\\.git\\worktrees\\wtb\n`);
  put("broken/.git", `gitdir: ${T}/nowhere/.git/worktrees/x\n`);
  put("broken2/.git", "not a gitdir line\n");
  put("proj/docs/.agent/.code-root", `# code checkout\n${T}/code\n`);
  put("proj2/docs/.agent/.code-root", "../code\n");
  put("proj5/docs/.agent/.code-root", `${T}/broken\n`);
  put("proj/nested/.git", `gitdir: ${T}/code/.git/worktrees/wt\n`); // a worktree of the code root, nested in the project tree
  put("proj4wt/.git", `gitdir: ${T}/proj4/.git/worktrees/w4\n`); // a worktree of a project without .code-root (its own repo)
  put("proj4/wt5/.git", `gitdir: ${T}/proj4/.git/worktrees/w5\n`); // the same, nested in the project tree
  put("proj6/docs/.agent/.code-root", `${T}/code\n`); // a project with its own repo and a code root
  put("proj6wt/.git", `gitdir: ${T}/proj6/.git/worktrees/w6\n`); // a worktree of that project's own repo, not of the code root
  put("proj7/docs/.agent/.code-root", `${T}/gone\n`); // git checkout whose code root is missing: nothing exists at {T}/gone
  put("proj7wt/.git", `gitdir: ${T}/proj7/.git/worktrees/w7\n`); // a worktree of proj7's own repo
  put("proj8/docs/.agent/.code-root", `${T}/proj8wt\n`); // the code root is a worktree of the project's own repo
  put("proj8wt/.git", `gitdir: ${T}/proj8/.git/worktrees/w8\n`);
  return T;
}
const codeRows = (T) => {
  const [code, proj, proj2, proj3, proj4, proj5, proj6, proj7, proj8] = ["code", "proj", "proj2", "proj3", "proj4", "proj5", "proj6", "proj7", "proj8"].map((n) => `${T}/${n}`);
  const at_code = { checkout: code, rel: "src/a.py" },
    at_wt = { checkout: `${T}/wt`, rel: "src/a.py" };
  return [
    // canonical spellings: wsl$ = wsl.localhost, / or \, host and distro case, dot segments, drive letter, POSIX, a non-WSL UNC share
    ["canonPath", ["\\\\wsl$\\Distro\\u\\code\\repo"], "//wsl.localhost/distro/u/code/repo"],
    ["canonPath", ["//wsl.localhost/Distro/u/code/repo/"], "//wsl.localhost/distro/u/code/repo"],
    ["canonPath", ["//WSL.LOCALHOST/Distro/u/Dev"], "//wsl.localhost/distro/u/Dev"],
    ["canonPath", ["\\\\wsl.localhost\\Distro\\u\\.\\x\\..\\y"], "//wsl.localhost/distro/u/y"],
    ["canonPath", ["\\\\wsl$\\Distro\\..\\..\\etc"], "//wsl.localhost/distro/etc"],
    ["canonPath", ["e:\\proj\\agent-pm-kit\\"], "E:/proj/agent-pm-kit"],
    ["canonPath", ["E:/x//y"], "E:/x/y"],
    ["canonPath", ["/srv/u/repo/.git/worktrees/x"], "/srv/u/repo/.git/worktrees/x"],
    ["canonPath", ["\\\\SERVER\\Share\\Dir"], "//server/Share/Dir"],
    ["canonPath", ["../code/./src"], "../code/src"],
    // gitdir of a worktree: POSIX under a WSL checkout maps to its distro; native POSIX as is; drive gitdir as is; relative to the .git file; POSIX under a drive: unmappable
    ["gitdirTarget", ["/srv/u/code/.git/worktrees/land", "//wsl.localhost/distro/u/code/wt/land"], "//wsl.localhost/distro/srv/u/code/.git/worktrees/land"],
    ["gitdirTarget", ["/srv/u/repo/.git/worktrees/x", "/srv/u/wt"], "/srv/u/repo/.git/worktrees/x"],
    ["gitdirTarget", ["E:\\proj\\repo\\.git\\worktrees\\x", "//wsl.localhost/distro/x"], "E:/proj/repo/.git/worktrees/x"],
    ["gitdirTarget", ["../.git/modules/sub", "E:/super/sub"], "E:/super/.git/modules/sub"],
    ["gitdirTarget", ["/srv/u/repo/.git/worktrees/x", "E:/proj/wt"], null],
    // disk, temp fixtures: repo file, worktree file, both slash styles, relative .code-root, host project file, foreign repo, no checkout above
    // not a source, no .code-root, missing gitdir, no gitdir line, unreadable code root
    ["codeKey", [proj, `${T}/code/src/a.py`], at_code],
    ["codeKey", [proj, `${T}\\code\\src\\a.py`], at_code],
    ["codeKey", [proj, `${T}/code/src/../src/a.py`], at_code],
    ["codeKey", [proj, `${T}/wt/src/a.py`], at_wt],
    ["codeKey", [proj, `${T}\\wt\\src\\a.py`], at_wt],
    ["codeKey", [proj, `${T}/wtb/src/a.py`], { "checkout": `${T}/wtb`, "rel": "src/a.py" }],
    ["codeKey", [proj2, `${T}/wt/src/a.py`], at_wt],
    ["codeKey", [proj, `${T}/proj/src/host.py`], "foreign"],
    ["codeKey", [proj, `${T}/other/src/x.py`], "foreign"],
    ["codeKey", [proj, `${T}/nochk/src/a.py`], "foreign"],
    ["codeKey", [proj, `${T}/code/README.md`], "not-a-source"],
    ["codeKey", [proj3, `${T}/proj3/src/x.py`], "no-code-root"],
    ["codeKey", [proj4, `${T}/proj4/src/own.py`], { "checkout": `${T}/proj4`, "rel": "src/own.py" }],
    ["codeKey", [proj4, `${T}/proj4wt/src/own.py`], { "checkout": `${T}/proj4wt`, "rel": "src/own.py" }],
    ["codeKey", [proj6, `${T}/proj6wt/src/own.py`], "foreign"],
    ["codeKey", [proj, `${T}/broken/src/a.py`], "unreadable-gitdir"],
    ["codeKey", [proj, `${T}/broken2/src/a.py`], "unreadable-gitdir"],
    // in-tree: judged by the checkouts inside the project only. proj5 has none: "foreign", no code-root gitdir read (its code root is unreadable).
    // proj's code root has a worktree nested in proj: that worktree is the code root's (S5b; was "foreign")
    ["codeKey", [proj5, `${T}/proj5/src/own.py`], "foreign"],
    ["codeKey", [proj, `${T}/proj/nested/src/a.py`], { "checkout": `${T}/proj/nested`, "rel": "src/a.py" }],
    ["codeKey", [proj5, `${T}/code/src/a.py`], "unreadable-gitdir"],
    // notes key (S5b): @code/ only for the declared code root's checkouts (primary, worktree, nested); the project's own checkouts and worktrees, and its tree, keep project-relative keys
    ["indexKey", [proj, `${T}/code/src/a.py`], { "key": "@code/src/a.py", "checkout": code }],
    ["indexKey", [proj, `${T}/wt/src/a.py`], { "key": "@code/src/a.py", "checkout": `${T}/wt` }],
    ["indexKey", [proj, `${T}/wtb/src/a.py`], { "key": "@code/src/a.py", "checkout": `${T}/wtb` }],
    ["indexKey", [proj2, `${T}/wt/src/a.py`], { "key": "@code/src/a.py", "checkout": `${T}/wt` }],
    ["indexKey", [proj, `${T}/proj/nested/src/a.py`], { "key": "@code/src/a.py", "checkout": `${T}/proj/nested` }],
    ["indexKey", [proj, `${T}/proj/src/host.py`], { "key": "src/host.py", "checkout": proj }],
    ["indexKey", [proj3, `${T}/proj3/src/x.py`], { "key": "src/x.py", "checkout": `${T}/proj3` }],
    ["indexKey", [proj4, `${T}/proj4/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj4` }],
    ["indexKey", [proj4, `${T}/proj4wt/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj4wt` }],
    ["indexKey", [proj4, `${T}/proj4/wt5/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj4/wt5` }],
    ["indexKey", [proj6, `${T}/proj6/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj6` }],
    ["indexKey", [proj6, `${T}/proj6wt/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj6wt` }],
    ["indexKey", [proj5, `${T}/proj5/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj5` }],
    ["indexKey", [proj, `${T}/other/src/x.py`], "unmapped"],
    ["indexKey", [proj, `${T}/nochk/src/a.py`], "unmapped"],
    ["indexKey", [proj, `${T}/broken/src/a.py`], "unreadable-gitdir"],
    ["indexKey", [proj5, `${T}/code/src/a.py`], "unreadable-gitdir"],
    ["indexKey", [proj, `${T}/code/README.md`], "not-a-source"],
    // S5c: git-checkout project, .code-root missing (gone). Its own checkout and its worktrees keep project-relative keys without reading the code root;
    // a file under the missing root has no checkout in reach and is unreadable-gitdir (was foreign / unmapped)
    ["codeKey", [proj7, `${T}/proj7/src/own.py`], "foreign"],
    ["indexKey", [proj7, `${T}/proj7/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj7` }],
    ["codeKey", [proj7, `${T}/proj7wt/src/own.py`], "foreign"],
    ["indexKey", [proj7, `${T}/proj7wt/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj7wt` }],
    ["codeKey", [proj7, `${T}/gone/src/a.py`], "unreadable-gitdir"],
    ["indexKey", [proj7, `${T}/gone/src/a.py`], "unreadable-gitdir"],
    // S5c: the code root is a worktree of the project's own repo (proj8wt of proj8). The project's checkout keeps its key; the code root's worktree stays @code/ (S5b)
    ["codeKey", [proj8, `${T}/proj8/src/own.py`], "foreign"],
    ["indexKey", [proj8, `${T}/proj8/src/own.py`], { "key": "src/own.py", "checkout": `${T}/proj8` }],
    ["codeKey", [proj8, `${T}/proj8wt/src/a.py`], { "checkout": `${T}/proj8wt`, "rel": "src/a.py" }],
    ["indexKey", [proj8, `${T}/proj8wt/src/a.py`], { "key": "@code/src/a.py", "checkout": `${T}/proj8wt` }],
  ];
};
const answers = (rows) => {
  for (const [fn, args, want] of rows) assert.deepEqual(paths[fn](...args), want, `${fn}(${args.join(", ")})`);
};

test("canonPath, gitdirTarget, codeKey, indexKey: every row", () => tree(({ p }) => answers(codeRows(checkouts(p("."))))));

test("codeKey, indexKey through a directory alias: the repo is its realpath'd common dir, so a worktree stays the code root's", () =>
  tree(({ p, mk }) => {
    mk("real");
    checkouts(p("real"));
    fs.symlinkSync(p("real"), p("alias"), "junction"); // CI: /var -> /private/var, RUNNER~1
    const A = paths.canonPath(p("alias"));
    answers([
      ["codeKey", [`${A}/proj2`, `${A}/wt/src/a.py`], { checkout: `${A}/wt`, rel: "src/a.py" }],
      ["indexKey", [`${A}/proj2`, `${A}/wt/src/a.py`], { key: "@code/src/a.py", checkout: `${A}/wt` }],
      ["codeKey", [`${A}/proj4`, `${A}/proj4wt/src/own.py`], { checkout: `${A}/proj4wt`, rel: "src/own.py" }],
      ["codeKey", [`${A}/proj6`, `${A}/proj6wt/src/own.py`], "foreign"],
    ]);
  }));

test("SOURCE_SUFFIXES is every language's", () => assert.deepEqual([...paths.SOURCE_SUFFIXES].sort(), [...sourceSuffixes].sort()));

test("stateOn, layoutOn: the marker and its `layout:` line; a bare docs/.agent is off", () =>
  tree(({ p, mk }) => {
    const rows = [
      [null, [false, false]],
      ["", [true, true]],
      ["layout: off\n", [true, false]],
      ["Layout: OFF # dispatch-only\r\n", [true, false]],
      ["# layout: off\n", [true, true]],
      ["layout: on\n", [true, true]],
      ["layout:off\nowner: pm-a\n", [true, false]],
      ["layouts: off\n", [true, true]],
    ];
    rows.forEach(([marker, want], i) => {
      mk(`p${i}/docs/.agent`);
      if (marker !== null) fs.writeFileSync(p(`p${i}/docs/.agent/.project-docs`), marker);
      assert.deepEqual([paths.stateOn(p(`p${i}`)), paths.layoutOn(p(`p${i}`))], want, JSON.stringify(marker));
    });
  }));

test("MIGRATION_LINE, LAYOUT_LINE: one value, no leading space", () => {
  const value = (re, samples) => samples.map((s) => re.exec(s)?.[1] ?? null);
  assert.deepEqual(value(paths.MIGRATION_LINE, ["migration: incremental", "migration:incremental", "Migration: Incremental", "migration:", "migration: a b", " migration: x", "migrations: x", "owner: x", ""]), ["incremental", "incremental", "Incremental", null, null, null, null, null, null]);
  assert.deepEqual(value(paths.LAYOUT_LINE, ["layout: off", "layout:off", "Layout: Off", "layout:", "layout: a b", " layout: off", "layouts: off", ""]), ["off", "off", "Off", null, null, null, null, null]);
});

// ---- small shared rules: brief ids, message keys, the seat
test("parseBrief nodes: the first unindented `Nodes:` line, split at spaces and commas", () => {
  const rows = [
    ["Role: implementer\nTask: x\nNodes: G3c D5 Q8\n\nbody", ["G3c", "D5", "Q8"]],
    ["Nodes:G3c", ["G3c"]],
    ["Nodes:\tG3c \t D5  ", ["G3c", "D5"]],
    ["Nodes: G3c\r\nbody", ["G3c"]],
    ["Nodes:", []],
    ["Nodes: A\nNodes: B", ["A"]],
    ["  Nodes: A", []],
    ["nodes: A", []],
    ["no line", []],
    ["", []],
    ["Nodes: a.md#V8b, b.md#L11", ["a.md#V8b", "b.md#L11"]],
    ["Nodes: A,B ,, C", ["A", "B", "C"]],
  ];
  for (const [text, want] of rows) assert.deepEqual(parseBrief(text).nodes, want, text);
});

test("MESSAGE_KEY: `<8>.<8 hex>`, nothing around it", () => {
  const good = ["a1b2c3d4.9f3e21aa", "de5340d9.6f77006c", "a1b2-3d4.9f3e21aa"];
  const bad = ["a1b2c3d4.m7", "a1b2c3d4.9F3E21AA", "a1b2c3d4.9f3e21a", "a1b2c3d4.9f3e21aab", "a1b2c3d.9f3e21aa", "a1b2c3d45.9f3e21aa", "a1b2c3d4", "a1b2c3d4.9f3e21aa\n", ""];
  assert.deepEqual(
    [...good, ...bad].filter((s) => MESSAGE_KEY.test(s)),
    good,
  );
});

test("ownSession: the first set session variable, in platform order", () => {
  const [A, C, G] = ["0e69b4ff-1111-4222-8333-444455556666", "22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111"];
  const rows = [
    [{}, null],
    [{ CLAUDE_CODE_SESSION_ID: A }, A],
    [{ CODEX_THREAD_ID: C }, C],
    [{ ANTIGRAVITY_CONVERSATION_ID: G }, G],
    [{ CLAUDE_CODE_SESSION_ID: "", ANTIGRAVITY_CONVERSATION_ID: G }, G],
    [{ CODEX_THREAD_ID: C, ANTIGRAVITY_CONVERSATION_ID: G }, C],
    [{ CLAUDE_CODE_SESSION_ID: A, CODEX_THREAD_ID: C }, A],
  ];
  for (const [env, want] of rows) assert.equal(ownSession(env), want, JSON.stringify(env));
});

test("seat: a resumed session = its thread; outside T3, in a delegated child or with no row = its own id; a short or absent id = none", () =>
  tree(({ p }) => {
    const id = (n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`,
      thread = "t3-thread-pm",
      child = "thread:delegated-task:command%3Amcp%3Aaaaaaaa%3Adelegate-task%3Abbbbbbbb";
    const rows = [
      ["1", "startup", ""],
      ["2", "startup", thread],
      ["3", "resume", thread],
      ["4", "startup", child],
      ["5", "startup", ""],
      ["5", "compact", thread],
    ];
    const log = p("session-acct.jsonl");
    fs.writeFileSync(log, `${rows.map(([n, source, t], i) => JSON.stringify({ t: i + 1, session_id: id(n), acct: "a", cfg: "c", source, thread: t })).join("\n")}\nnot json\n`);
    assert.deepEqual(
      [...["1", "2", "3", "4", "5", "6"].map(id), "a1b2c3d4", null].map((s) => seat(s, log)),
      [id("1"), thread, thread, id("4"), thread, id("6"), null, null],
    );
    assert.equal(seat(id("1"), p("absent.jsonl")), id("1"));
  }));

test("stateNotePath: one directory per project key; a task is one file-name token", () => {
  const root = path.resolve("/x/my proj.v1"),
    state = path.resolve("/state"),
    key = root.replace(/[^A-Za-z0-9]/g, "-");
  assert.match(key, /x-my-proj-v1$/);
  assert.deepEqual([paths.projectKey(root), paths.projectKey(root + path.sep)], [key, key]);
  assert.equal(paths.stateNotePath(root, "task_2.a", state), path.join(state, "state-notes", key, "task_2.a.md"));
  for (const none of [undefined, ""]) assert.equal(paths.stateNotePath(root, "t", none), path.join(paths.stateRoot(), "state-notes", key, "t.md"));
  for (const bad of ["", ".", "..", "a b", "a/b", "a\\b", "a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b", "a\tb", "a\nb"]) assert.throws(() => paths.stateNotePath(root, bad), /want one token/, JSON.stringify(bad));
});

test("codexHomes: CODEX_HOME, ~/.codex, then ~/.codex-* directories with a config or a login; each directory once, as first spelled", () =>
  tree(({ p, mk, touch }) => {
    for (const d of [".codex", ".codex-none", ".codex-dir/config.toml", "elsewhere"]) mk(d);
    for (const f of [".codex-cfg/config.toml", ".codex-auth/auth.json", ".codexx/config.toml", "codex-plain/auth.json", ".codex-file"]) touch(f);
    const base = [p(".codex"), p(".codex-auth"), p(".codex-cfg")],
      again = p(".codex-cfg") + path.sep;
    const rows = [
      [undefined, base],
      ["", base],
      [p("elsewhere"), [p("elsewhere"), ...base]],
      [p("missing"), base],
      [p(".codex-file"), base],
      [p(".codex-none"), [p(".codex-none"), ...base]],
      [again, [again, p(".codex"), p(".codex-auth")]],
    ];
    const saved = Object.fromEntries(["HOME", "USERPROFILE"].map((k) => [k, process.env[k]]));
    Object.assign(process.env, { HOME: p(), USERPROFILE: p() });
    try {
      for (const [set, want] of rows) assert.deepEqual(paths.codexHomes({ CODEX_HOME: set }), want, String(set));
    } finally {
      for (const [k, v] of Object.entries(saved))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  }));

test("projectRoot by .git file: a worktree maps into its main checkout, nested corpus included; a submodule and a bare repo's worktree are their own roots", () =>
  tree(({ p, mk }) => {
    for (const d of ["main/.git/worktrees/w", "main/.git/worktrees/s", "main/.git/modules/m", "main/docs/.agent/plan", "main/sub/docs/.agent", "wt/sub/src", "wt/src", "main/m/src", "bare.git/worktrees/b", "bw/src", "main/.worktrees/s/src", "main/.worktrees/s/sub/src"]) mk(d);
    for (const [at, dir] of [
      ["wt", "main/.git/worktrees/w"],
      ["main/m", "main/.git/modules/m"],
      ["bw", "bare.git/worktrees/b"],
      ["main/.worktrees/s", "main/.git/worktrees/s"],
    ])
      fs.writeFileSync(p(at, ".git"), `gitdir: ${p(dir).replaceAll("\\", "/")}\n`);
    const rows = [
      ["wt/src", "main"],
      ["wt", "main"],
      ["wt/sub/src", "main/sub"],
      ["main/m/src", "main/m"],
      ["bw/src", "bw"],
      ["main/.worktrees/s/src", "main"],
      ["main/.worktrees/s/sub/src", "main/sub"],
    ];
    for (const [cwd, want] of rows) assert.equal(paths.canonPath(paths.projectRoot(p(cwd))).toLowerCase(), paths.canonPath(p(want)).toLowerCase(), cwd);
  }));

test("a worktree whose docs/.agent is a worktree of the main corpus is its own root, its ledger and lock stay in main; a plain or foreign docs/.agent there is skipped", () =>
  tree(({ p, mk }) => {
    const git = (cwd, ...args) => {
      const r = spawnSync("git", ["-C", p(cwd), "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    const corpus = "main/docs/.agent",
      inner = "main/.worktrees/s",
      docs = "main/.worktrees/x-docs"; // inner: a set below main; docs: a corpus worktree outside any docs/.agent path
    mk(corpus);
    for (const [repo, file, text] of [
      ["main", ".gitignore", "/docs/.agent/\n"],
      [corpus, ".project-docs", ""],
    ]) {
      git(repo, "init", "-q");
      fs.writeFileSync(p(repo, file), text);
      git(repo, "add", file);
      git(repo, "commit", "-q", "-m", "init");
    }
    ["wt", "plain", "foreign", inner].forEach((d, i) => git("main", "worktree", "add", "-q", "-b", `t${i}`, p(d)));
    [`wt/docs/.agent`, `${inner}/docs/.agent`, docs].forEach((d, i) => git(corpus, "worktree", "add", "-q", "-b", `d${i}`, p(d)));
    for (const d of ["wt/src", "plain/docs/.agent", "foreign/docs/.agent", `${docs}/plan/deep`]) mk(d);
    git("foreign/docs/.agent", "init", "-q");
    const same = (got, want, what) => assert.equal(paths.canonPath(got).toLowerCase(), paths.canonPath(p(want)).toLowerCase(), what);
    for (const [cwd, want] of [
      ["wt", "wt"],
      ["wt/src", "wt"],
      ["wt/docs/.agent", "wt"],
      [inner, inner],
      [`${inner}/docs/.agent`, inner],
      ["plain", "main"],
      ["foreign", "main"],
      [docs, "main"],
      [`${docs}/plan/deep`, "main"],
    ])
      same(paths.projectRoot(p(cwd)), want, cwd);
    for (const d of ["wt", "main"]) same(paths.projectStateRoot(p(d)), "main", d);
    const at = paths.docsPaths(p("wt"));
    same(at.ledger, `${corpus}/.ledger.jsonl`);
    same(at.ledgerLock, `${corpus}/.ledger.lock`);
    same(at.optIn, "wt/docs/.agent/.project-docs");
  }));
