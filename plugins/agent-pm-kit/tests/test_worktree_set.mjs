// SPDX-License-Identifier: MIT
// worktree_set: the git facts the set rests on (nested repo = private, member removal refusal, outer-first loss, integrate + ff-only, common dirs), the outer lock,
// commit / land / remove / prune over temp repos, the PM state guard, and the ledger writes refused from a member.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hook, loadedMs, PLUGIN, startPayload, withHome } from "./harness.mjs";

const CLI = path.join(PLUGIN, "tools", "worktree_set.mjs");
const PRIVATE = ["docs/.agent", ".agents"];
const LIMIT = loadedMs(20); // one test = up to ~100 git processes
const real = (p) => fs.realpathSync.native(p);

// Temp HOME: no global git config. Main checkout: two private repos (branches differ: the default is read, not
// assumed), one ignored repo with a remote, one repo a level below an ignored dir.
const fixture =
  (fn, { docs = true } = {}) =>
  () =>
    withHome(({ home, write, run, exec }) => {
      const env = {
        XDG_CONFIG_HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      };
      const tryGit = (dir, ...args) => exec("git", ["-C", dir, ...args], { extraEnv: env });
      const git = (dir, ...args) => {
        const r = tryGit(dir, ...args);
        assert.equal(r.rc, 0, `git ${args.join(" ")} (${dir}): ${r.err}`);
        return r.out.trim();
      };
      const project = path.join(home, "proj");
      const main = (rel) => path.join(project, rel);
      const put = (rel, text) => write(path.relative(home, path.resolve(project, rel)), text);
      const init = (dir, branch) => {
        git(dir, "init", "-q", "-b", branch);
        git(dir, "add", "-A");
        git(dir, "commit", "-q", "-m", "baseline");
      };

      put(".gitignore", "/docs/.agent/\n/.agents/\n/vendored/\n/node_modules/\n");
      put("code.txt", "v1\n");
      if (docs) put("docs/public.md", "public\n");
      fs.mkdirSync(project, { recursive: true });
      init(project, "main");
      put("docs/.agent/.gitignore", ".ledger.lock\n");
      put("docs/.agent/.ledger.jsonl", "");
      put("docs/.agent/plan/a.md", "plan v1\n");
      init(main("docs/.agent"), "master");
      put(".agents/AGENTS.md", "rules v1\n");
      init(main(".agents"), "rules");
      put("vendored/f", "x\n");
      init(main("vendored"), "main");
      git(main("vendored"), "remote", "add", "origin", "https://example.invalid/v.git");
      put("node_modules/pkg/f", "x\n");
      init(main("node_modules/pkg"), "main");

      const cli = (args, opts = {}) => run(CLI, args, { extraEnv: env, cwd: project, ...opts });
      const ok = (args, opts) => {
        const r = cli(args, opts);
        assert.equal(r.rc, 0, `worktree_set ${args.join(" ")}: ${r.err}${r.out}`);
        return r.out.trim();
      };
      const fails = (args, pattern, opts) => {
        const r = cli(args, opts);
        assert.equal(r.rc, 1, `worktree_set ${args.join(" ")}: rc ${r.rc} ${r.out}${r.err}`);
        assert.match(r.err, pattern);
      };
      const create = (id) => ok(["create", id]);
      const head = (dir, ref = "HEAD") => git(dir, "rev-parse", ref);
      const trees = (dir) => git(dir, "worktree", "list", "--porcelain");
      return fn({ home, project, main, put, git, tryGit, cli, ok, fails, create, head, trees, env, run, exec });
    });

const edit = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};

test("private repos = ignored dirs with their own .git and no remote, also under a docs/ with nothing tracked", { timeout: LIMIT }, () => {
  for (const docs of [true, false]) {
    fixture(
      ({ ok, main }) => {
        assert.deepEqual(JSON.parse(ok(["repos"])).sort(), [".agents", "docs/.agent"]);
        assert.deepEqual(JSON.parse(ok(["repos"], { cwd: main("docs/.agent/plan") })).sort(), [".agents", "docs/.agent"]); // from a member's inside too
      },
      { docs },
    )();
  }
});

test(
  "create: locked outer at <main>/.worktrees/<id>, a member per private repo on the set's branch; rerun adds only what is missing",
  { timeout: LIMIT },
  fixture(({ project, main, git, tryGit, ok, create, head, trees }) => {
    const wt = create("task-1");
    assert.equal(real(wt), real(path.join(project, ".worktrees", "task-1")));
    for (const p of [".", ...PRIVATE]) assert.equal(git(path.join(wt, p), "symbolic-ref", "--short", "HEAD"), "task-1", p);
    for (const p of PRIVATE) {
      assert.equal(head(path.join(wt, p)), head(main(p)), p);
      // nested member: commits write the main private repo's common dir
      assert.equal(real(git(path.join(wt, p), "rev-parse", "--path-format=absolute", "--git-common-dir")), real(main(`${p}/.git`)), p);
    }
    for (const p of ["vendored", "node_modules/pkg"]) assert.equal(fs.existsSync(path.join(wt, p)), false, p);
    assert.equal(git(wt, "status", "--porcelain"), "");
    assert.match(trees(project), /^locked agent-pm-kit-set$/m);
    const refused = tryGit(project, "worktree", "remove", wt);
    assert.notEqual(refused.rc, 0);
    assert.match(refused.err, /locked/);
    tryGit(project, "worktree", "prune");
    assert.ok(fs.existsSync(wt));

    edit(wt, "docs/.agent/plan/a.md", "kept\n");
    git(main(".agents"), "worktree", "remove", path.join(wt, ".agents"));
    assert.equal(ok(["create", "task-1"]), wt);
    assert.equal(git(path.join(wt, ".agents"), "symbolic-ref", "--short", "HEAD"), "task-1");
    assert.equal(fs.readFileSync(path.join(wt, "docs/.agent/plan/a.md"), "utf8"), "kept\n");
  }),
);

test(
  "create: a failure removes what it made and nothing it did not",
  { timeout: LIMIT },
  fixture(({ project, main, put, git, fails, head }) => {
    const stale = head(main(".agents"));
    git(main(".agents"), "branch", "task-1");
    fails(["create", "task-1"], /already exists/);
    assert.equal(fs.existsSync(path.join(project, ".worktrees", "task-1")), false);
    assert.equal(git(project, "branch", "--list", "task-1"), "");
    assert.equal(git(main("docs/.agent"), "branch", "--list", "task-1"), "");
    assert.equal(head(main(".agents"), "task-1"), stale);
    for (const dir of [project, main("docs/.agent"), main(".agents")]) assert.equal(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm).length, 1, dir);

    // an ignore rule not committed yet never reaches the worktree
    put(".gitignore", "/docs/.agent/\n/.agents/\n/vendored/\n/node_modules/\n/late/\n");
    put("late/f", "x\n");
    git(main("late"), "init", "-q", "-b", "main");
    git(main("late"), "add", "-A");
    git(main("late"), "commit", "-q", "-m", "baseline");
    fails(["create", "task-2"], /late\/ is not ignored in the set/);
    assert.equal(git(project, "branch", "--list", "task-2"), "");
  }),
);

// main's corpus with two fetched papers, committed: the sources a new set's corpus member leaves out
const withPapers = (put, git, main) => {
  put("docs/.agent/papers/p1/README.md", "study p1\n");
  put("docs/.agent/papers/p1/source/main.tex", "\\section{p1}\n");
  put("docs/.agent/papers/p2/README.md", "study p2\n");
  put("docs/.agent/papers/p2/source/a.tex", "p2 v1\n");
  git(main("docs/.agent"), "add", "-A");
  git(main("docs/.agent"), "commit", "-q", "-m", "papers");
};
const sparseOn = (tryGit, dir) => tryGit(dir, "config", "--bool", "core.sparseCheckout").out.trim() === "true";
const changed = (git, dir) => git(dir, "show", "--name-status", "--format=", "HEAD").split("\n").sort();

test(
  "create: the corpus member leaves paper sources out; commit stages no deletion, a new or changed source; land and remove work; main stays full",
  { timeout: LIMIT },
  fixture(({ main, put, git, tryGit, ok, create, head }) => {
    withPapers(put, git, main);
    const wt = create("task-1");
    const member = path.join(wt, "docs/.agent");
    assert.equal(fs.existsSync(path.join(member, "papers/p1/source")), false);
    assert.ok(fs.existsSync(path.join(member, "papers/p1/README.md")));
    assert.match(git(member, "ls-files", "-t", "papers/p1/source/main.tex"), /^S /);
    assert.equal(git(member, "status", "--porcelain", "--untracked-files=all"), "");
    assert.equal(sparseOn(tryGit, member), true);
    for (const dir of [main("docs/.agent"), path.join(wt, ".agents")]) assert.equal(sparseOn(tryGit, dir), false, dir);
    assert.ok(fs.existsSync(main("docs/.agent/papers/p1/source/main.tex")));

    edit(member, "plan/a.md", "plan v2\n");
    ok(["commit", wt, "edit"]);
    assert.deepEqual(changed(git, member), ["M\tplan/a.md"]); // absent sources stay in the tree

    edit(member, "papers/p3/source/new.tex", "fetched in the set\n"); // P3: plain `add -A` leaves it untracked and fails
    assert.deepEqual(JSON.parse(ok(["commit", wt, "fetch"])).errors, {});
    assert.deepEqual(changed(git, member), ["A\tpapers/p3/source/new.tex"]);

    git(member, "sparse-checkout", "add", "/papers/p1/source/**"); // what project.ts materialize runs
    edit(member, "papers/p1/source/main.tex", "\\section{p1 edited}\n"); // P5: plain `add -A` drops it silently
    ok(["commit", wt, "edit source"]);
    assert.deepEqual(changed(git, member), ["M\tpapers/p1/source/main.tex"]);
    assert.equal(git(member, "status", "--porcelain", "--untracked-files=all"), "");

    put("docs/.agent/papers/p2/source/a.tex", "p2 v2 by main\n"); // main edits a source the set left out
    git(main("docs/.agent"), "commit", "-q", "-am", "main edits p2");
    const out = JSON.parse(ok(["land", wt]));
    assert.equal(head(main("docs/.agent")), out.landed["docs/.agent"]);
    assert.equal(head(member), out.landed["docs/.agent"]);
    assert.equal(fs.existsSync(path.join(member, "papers/p2/source/a.tex")), false);
    assert.equal(fs.readFileSync(main("docs/.agent/papers/p2/source/a.tex"), "utf8"), "p2 v2 by main\n");
    assert.equal(fs.readFileSync(main("docs/.agent/papers/p3/source/new.tex"), "utf8"), "fetched in the set\n");
    assert.equal(git(main("docs/.agent"), "status", "--porcelain"), "");

    ok(["remove", wt]);
    assert.equal(fs.existsSync(wt), false);
    assert.equal(sparseOn(tryGit, main("docs/.agent")), false);
    assert.equal(git(main("docs/.agent"), "worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
  }),
);

test(
  "commit on a full set (T3, older sets): `add -A --sparse` stages exactly what `add -A` would",
  { timeout: LIMIT },
  fixture(({ home, project, main, put, git, ok }) => {
    withPapers(put, git, main);
    const wt = path.join(home, ".t3", "worktrees", "proj", "t3-1");
    git(project, "worktree", "add", "-q", "-b", "t3-1", wt);
    for (const p of PRIVATE) git(main(p), "worktree", "add", "-q", "-b", "t3-1", path.join(wt, p));
    const member = path.join(wt, "docs/.agent");
    edit(member, "plan/a.md", "plan v2\n");
    edit(member, "papers/p1/source/main.tex", "\\section{edited}\n");
    edit(member, "papers/p3/source/new.tex", "new\n");
    fs.rmSync(path.join(member, "papers/p2/source/a.tex"));
    assert.deepEqual(JSON.parse(ok(["commit", wt, "wip"])).errors, {});
    assert.deepEqual(changed(git, member), ["A\tpapers/p3/source/new.tex", "D\tpapers/p2/source/a.tex", "M\tpapers/p1/source/main.tex", "M\tplan/a.md"]);
  }),
);

test(
  "create: a sparse checkout that fails removes the member and the set; a rerun works",
  { timeout: LIMIT },
  fixture(({ project, main, put, git, tryGit, fails, create }) => {
    withPapers(put, git, main);
    // a held config lock fails `sparse-checkout set` (it writes extensions.worktreeConfig) after `worktree add --no-checkout`: the member has no index yet.
    // A failing post-checkout hook would not do: it fails after the checkout filled the index.
    const lock = main("docs/.agent/.git/config.lock");
    fs.writeFileSync(lock, "");
    fails(["create", "task-1"], /sparse-checkout set/);
    assert.equal(fs.existsSync(path.join(project, ".worktrees", "task-1")), false);
    for (const dir of [project, main("docs/.agent"), main(".agents")]) {
      assert.equal(git(dir, "branch", "--list", "task-1"), "", dir);
      assert.equal(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm).length, 1, dir);
    }
    fs.rmSync(lock);
    const wt = create("task-1");
    const member = path.join(wt, "docs/.agent");
    assert.equal(sparseOn(tryGit, member), true);
    assert.equal(fs.existsSync(path.join(member, "papers/p1/source")), false);
    assert.equal(git(member, "status", "--porcelain"), "");
  }),
);

test(
  "commit refuses a member whose checkout stopped half-way (empty index): it never records every file as deleted",
  { timeout: LIMIT },
  fixture(({ main, git, cli, ok, create, head }) => {
    const wt = create("task-1");
    const member = path.join(wt, "docs/.agent");
    git(main("docs/.agent"), "worktree", "remove", member);
    git(main("docs/.agent"), "worktree", "add", "-q", "--no-checkout", member, "task-1"); // the state a create killed between its steps leaves
    const tip = head(member);
    edit(wt, "code.txt", "v2\n");
    const r = cli(["commit", wt, "wip"]);
    assert.equal(r.rc, 1, r.err);
    assert.match(JSON.parse(r.out).errors["docs/.agent"], /index is empty but HEAD is not/);
    assert.equal(head(member), tip);
    assert.equal(git(wt, "log", "-1", "--format=%s"), "wip"); // the others still commit
    git(member, "checkout", "-q", "HEAD"); // the fix the error names
    ok(["commit", wt, "wip2"]);
    assert.equal(head(member), tip);
    assert.equal(git(member, "status", "--porcelain"), "");
  }),
);

test(
  "commit: every dirty checkout in one command; a clean one reports its HEAD",
  { timeout: LIMIT },
  fixture(({ git, ok, create, head }) => {
    const wt = create("task-1");
    const untouched = head(path.join(wt, ".agents"));
    edit(wt, "code.txt", "v2\n");
    edit(wt, "docs/.agent/plan/b.md", "new\n");
    const out = JSON.parse(ok(["commit", wt, "wip(task): hand-back"]));
    assert.deepEqual(out.errors, {});
    assert.deepEqual(Object.keys(out.commits).sort(), [".", ".agents", "docs/.agent"]);
    assert.equal(out.commits[".agents"], untouched);
    for (const p of [".", "docs/.agent"]) {
      assert.equal(out.commits[p], head(path.join(wt, p)), p);
      assert.equal(git(path.join(wt, p), "log", "-1", "--format=%s"), "wip(task): hand-back", p);
      assert.equal(git(path.join(wt, p), "status", "--porcelain"), "", p);
    }
    assert.equal(git(wt, "show", "--name-only", "--format=", "HEAD"), "code.txt"); // no gitlink of a member
  }),
);

test(
  "remove: a dirty member or outer keeps the whole set; a clean set goes, branches stay",
  { timeout: LIMIT },
  fixture(({ project, main, git, tryGit, ok, fails, create, head, trees }) => {
    const wt = create("task-1");
    edit(wt, "docs/.agent/plan/a.md", "dirty\n");
    const refused = tryGit(main("docs/.agent"), "worktree", "remove", path.join(wt, "docs/.agent")); // git's own loss guard
    assert.notEqual(refused.rc, 0);
    fails(["remove", wt], /uncommitted changes in docs\/\.agent/);
    for (const p of [".", ...PRIVATE]) assert.ok(fs.existsSync(path.join(wt, p, ".git")), p);
    assert.match(trees(project), /^locked agent-pm-kit-set$/m);

    ok(["commit", wt, "wip"]);
    const tip = head(path.join(wt, "docs/.agent"));
    ok(["remove", wt]);
    assert.equal(fs.existsSync(wt), false);
    assert.equal(head(main("docs/.agent"), "task-1"), tip);
    for (const dir of [project, main("docs/.agent"), main(".agents")]) assert.equal(git(dir, "worktree", "list", "--porcelain").match(/^worktree /gm).length, 1, dir);
  }),
);

test(
  "a private repo's path holding something else than its worktree stops commit and remove",
  { timeout: LIMIT },
  fixture(({ main, git, fails, create }) => {
    const wt = create("task-1");
    git(main(".agents"), "worktree", "remove", path.join(wt, ".agents"));
    edit(wt, ".agents/loose.md", "only copy\n");
    fails(["commit", wt, "wip"], /is no worktree of/);
    fails(["remove", wt], /is no worktree of/);
    assert.ok(fs.existsSync(path.join(wt, ".agents/loose.md")));
  }),
);

test(
  "why the outer is locked: removed first, a member turns prunable, its commits survive, uncommitted edits are gone",
  { timeout: LIMIT },
  fixture(({ project, main, git, create, head }) => {
    const wt = create("task-1");
    const member = path.join(wt, "docs/.agent");
    edit(member, "plan/c.md", "committed\n");
    git(member, "add", "-A");
    git(member, "commit", "-q", "-m", "member");
    const tip = head(member);
    edit(member, "plan/d.md", "uncommitted\n");
    git(project, "worktree", "remove", "--force", "--force", wt);
    assert.equal(fs.existsSync(member), false);
    assert.match(git(main("docs/.agent"), "worktree", "list", "--porcelain"), /^prunable/m);
    assert.equal(head(main("docs/.agent"), "task-1"), tip);
  }),
);

test(
  "land: snapshot main, merge it into the member, fast-forward main; a dirty ledger of main does not stop it; the code repo is not landed",
  { timeout: LIMIT },
  fixture(({ project, main, put, git, ok, create, head }) => {
    const wt = create("task-1");
    edit(wt, "code.txt", "v2\n");
    edit(wt, "docs/.agent/plan/a.md", "plan v2\n");
    edit(wt, ".agents/AGENTS.md", "rules v2\n");
    ok(["commit", wt, "wip"]);
    put("docs/.agent/plan/pm.md", "written by the PM meanwhile\n"); // uncommitted in main: land snapshots it
    const code = head(project);
    const out = JSON.parse(ok(["land", wt]));
    assert.deepEqual(Object.keys(out.landed).sort(), [".agents", "docs/.agent"]);
    assert.deepEqual(out.unchanged, []);
    for (const p of PRIVATE) {
      assert.equal(head(main(p)), out.landed[p], p);
      assert.equal(head(path.join(wt, p)), out.landed[p], p);
      assert.equal(git(main(p), "status", "--porcelain"), "", p);
    }
    assert.equal(fs.readFileSync(main("docs/.agent/plan/a.md"), "utf8"), "plan v2\n");
    assert.ok(fs.existsSync(main("docs/.agent/plan/pm.md")));
    assert.match(git(main("docs/.agent"), "log", "--format=%s"), /^docs\(snap\): land task-1$/m);
    assert.equal(head(project), code);

    assert.deepEqual(JSON.parse(ok(["land", wt])), { landed: {}, unchanged: [".agents", "docs/.agent"] });
  }),
);

test(
  "git facts of landing: ff-only passes with main's ledger dirty, aborts when the branch touches the same dirty file",
  { timeout: LIMIT },
  fixture(({ main, put, git, tryGit, create }) => {
    const wt = create("task-1");
    const member = path.join(wt, "docs/.agent");
    edit(member, "plan/a.md", "plan v2\n");
    git(member, "commit", "-q", "-am", "plan");
    put("docs/.agent/.ledger.jsonl", '{"t":"x"}\n');
    put("docs/.agent/plan/a.md", "PM edit\n");
    const refused = tryGit(main("docs/.agent"), "merge", "--ff-only", "task-1");
    assert.notEqual(refused.rc, 0);
    git(main("docs/.agent"), "checkout", "--", "plan/a.md");
    git(main("docs/.agent"), "merge", "-q", "--ff-only", "task-1");
    assert.match(git(main("docs/.agent"), "status", "--porcelain"), /\.ledger\.jsonl/);
  }),
);

test(
  "land refuses a branch that changes PM state, and fast-forwards nothing",
  { timeout: LIMIT },
  fixture(({ main, ok, fails, create, head }) => {
    const wt = create("task-1");
    edit(wt, ".agents/AGENTS.md", "rules v2\n");
    edit(wt, "docs/.agent/.ledger.jsonl", '{"t":"worker"}\n');
    ok(["commit", wt, "wip"]);
    const before = PRIVATE.map((p) => head(main(p)));
    fails(["land", wt], /changes PM state \(\.ledger\.jsonl\)/);
    assert.deepEqual(
      PRIVATE.map((p) => head(main(p))),
      before,
    );
  }),
);

test(
  "land stops on a merge conflict with the member as it was; uncommitted member edits stop it too",
  { timeout: LIMIT },
  fixture(({ main, put, git, ok, fails, create, head }) => {
    const wt = create("task-1");
    const member = path.join(wt, "docs/.agent");
    edit(wt, ".agents/AGENTS.md", "rules v2\n");
    edit(member, "plan/a.md", "worker\n");
    fails(["land", wt], /uncommitted changes/);
    ok(["commit", wt, "wip"]);
    put("docs/.agent/plan/a.md", "PM\n");
    const [tip, rules] = [head(member), head(main(".agents"))];
    fails(["land", wt], /docs\/\.agent: merging master into task-1 failed \(conflicts: plan\/a\.md\)/);
    assert.equal(head(member), tip);
    assert.equal(git(member, "status", "--porcelain"), "");
    assert.equal(head(main(".agents")), rules);
  }),
);

test(
  "a set made by another tool: commit, land and remove take it as is (an unlocked outer needs no unlock)",
  { timeout: LIMIT },
  fixture(({ home, project, main, git, ok, fails, head }) => {
    const wt = path.join(home, ".t3", "worktrees", "proj", "t3-1");
    git(project, "worktree", "add", "-q", "-b", "t3-1", wt);
    for (const p of PRIVATE) git(main(p), "worktree", "add", "-q", "-b", "t3-1", path.join(wt, p));
    edit(wt, "docs/.agent/plan/b.md", "t3\n");
    ok(["commit", wt, "wip"]);
    assert.deepEqual(Object.keys(JSON.parse(ok(["land", wt])).landed), ["docs/.agent"]);
    assert.equal(head(main("docs/.agent")), head(path.join(wt, "docs/.agent")));
    edit(wt, "docs/.agent/plan/c.md", "dirty\n");
    fails(["remove", wt], /uncommitted changes in docs\/\.agent/);
    ok(["commit", wt, "wip2"]);
    ok(["remove", wt]);
    assert.equal(fs.existsSync(wt), false);
    assert.deepEqual(JSON.parse(ok(["prune"])).unlocked, []);
  }),
);

test(
  "create: /.worktrees/ goes into the clone's info/exclude once; main stays clean and its private repos unchanged",
  { timeout: LIMIT },
  fixture(({ project, git, ok, create }) => {
    const exclude = path.join(project, ".git", "info", "exclude");
    fs.writeFileSync(exclude, "# own\n*.own"); // no trailing newline: the line still goes on its own
    create("task-1");
    create("task-2");
    assert.equal(fs.readFileSync(exclude, "utf8"), "# own\n*.own\n/.worktrees/\n");
    assert.equal(git(project, "status", "--porcelain", "--untracked-files=all"), "");
    assert.equal(fs.readFileSync(path.join(project, ".gitignore"), "utf8"), "/docs/.agent/\n/.agents/\n/vendored/\n/node_modules/\n");
    assert.deepEqual(JSON.parse(ok(["repos"])).sort(), [".agents", "docs/.agent"]);
  }),
);

test(
  "create from inside a set or its member: the new set goes under the main checkout, never nested",
  { timeout: LIMIT },
  fixture(({ project, git, ok, create }) => {
    const wt = create("task-1");
    for (const [cwd, id] of [
      [wt, "task-2"],
      [path.join(wt, "docs/.agent/plan"), "task-3"],
    ]) {
      const made = ok(["create", id], { cwd });
      assert.equal(real(made), real(path.join(project, ".worktrees", id)), cwd);
      assert.equal(git(path.join(made, "docs/.agent"), "symbolic-ref", "--short", "HEAD"), id);
    }
    assert.equal(fs.existsSync(path.join(wt, ".worktrees")), false);
  }),
);

test(
  "a set at the former home location: commit, land and remove still take it",
  { timeout: LIMIT },
  fixture(({ home, project, main, git, ok, head, trees }) => {
    const wt = path.join(home, ".agent-pm-kit", "worktrees", "proj", "old-1");
    git(project, "worktree", "add", "-q", "-b", "old-1", wt);
    git(project, "worktree", "lock", "--reason", "agent-pm-kit-set", wt);
    for (const p of PRIVATE) git(main(p), "worktree", "add", "-q", "-b", "old-1", path.join(wt, p));
    edit(wt, "docs/.agent/plan/b.md", "old\n");
    ok(["commit", wt, "wip"]);
    assert.deepEqual(Object.keys(JSON.parse(ok(["land", wt])).landed), ["docs/.agent"]);
    assert.equal(head(main("docs/.agent")), head(path.join(wt, "docs/.agent")));
    ok(["remove", wt]);
    assert.equal(fs.existsSync(wt), false);
    assert.doesNotMatch(trees(project), /old-1/);
  }),
);

test(
  "remove unlinks ignored links in and out of the set, never their targets",
  { timeout: LIMIT },
  fixture(({ home, project, ok, create }) => {
    const wt = create("task-1");
    const outside = path.join(home, "outside");
    edit(outside, "keep.txt", "original\n");
    const type = process.platform === "win32" ? "junction" : "dir"; // a junction: the link kind git's delete follows
    fs.appendFileSync(path.join(project, ".git/info/exclude"), "/node_modules\n/vendored\n"); // POSIX: `/x/` never matches a symlink x, the set would be dirty
    fs.symlinkSync(path.join(wt, "docs"), path.join(wt, "node_modules"), type); // into the set, ignored: status stays clean
    fs.symlinkSync(outside, path.join(wt, "vendored"), type); // out of the set, ignored
    fs.symlinkSync(outside, path.join(wt, "docs/.agent/.ledger.lock"), type); // in a member
    ok(["remove", wt]);
    assert.equal(fs.existsSync(wt), false);
    assert.equal(fs.readFileSync(path.join(outside, "keep.txt"), "utf8"), "original\n");
    assert.ok(fs.existsSync(path.join(project, "docs", "public.md")));
  }),
);

test(
  "prune: cleans up landed member branches of removed sets and reports unlanded branches",
  { timeout: LIMIT },
  fixture(({ home, project, main, git, tryGit, ok, create }) => {
    const wt = create("task-1");
    edit(wt, "docs/.agent/plan/b.md", "unlanded\n");
    ok(["commit", wt, "wip"]);
    const loose = path.join(home, "loose");
    git(project, "worktree", "add", "-q", "-b", "loose", loose);
    const gone = path.join(home, "gone");
    git(project, "branch", "gone");
    git(main(".agents"), "worktree", "add", "-q", "-b", "gone", gone);
    fs.rmSync(gone, { recursive: true, force: true });
    const landed = create("landed");
    edit(landed, ".agents/AGENTS.md", "landed\n");
    ok(["commit", landed, "test(worktree): edit project rules"]);
    ok(["land", landed]);
    ok(["remove", landed]);
    git(main(".agents"), "branch", "private-bookmark");
    const out = JSON.parse(ok(["prune"]));
    assert.deepEqual(out.unlocked.map(real), [real(loose)]);
    assert.deepEqual(out.unmerged, { "docs/.agent": ["task-1"] });
    assert.doesNotMatch(git(main(".agents"), "worktree", "list", "--porcelain"), /gone$/m);
    assert.notEqual(tryGit(main(".agents"), "show-ref", "--verify", "refs/heads/gone").rc, 0);
    for (const p of PRIVATE) {
      assert.notEqual(tryGit(main(p), "show-ref", "--verify", "refs/heads/landed").rc, 0);
      git(main(p), "show-ref", "--verify", "refs/heads/task-1"); // one is unmerged; the other is checked out
    }
    git(project, "show-ref", "--verify", "refs/heads/landed");
    git(main(".agents"), "show-ref", "--verify", "refs/heads/private-bookmark");
    ok(["remove", wt]);
    assert.deepEqual(JSON.parse(ok(["prune"])), out);
    git(main(".agents"), "show-ref", "--verify", "refs/heads/task-1"); // sibling still unlanded even after removal
  }),
);

test(
  "prune: T3's worktrees at its default, configured and former locations are not unlocked; the drive root is no T3 location",
  { timeout: LIMIT },
  fixture(({ home, project, git, ok }) => {
    const custom = path.join(home, "custom-wt");
    const former = path.join(home, "former-wt");
    edit(path.join(home, ".t3", "userdata"), "settings.json", JSON.stringify({ worktreesDirectory: custom, previousWorktreesDirectories: ["~/former-wt", path.parse(home).root] }));
    const t3 = [path.join(custom, "proj", "t3-1"), path.join(former, "proj", "t3-2"), path.join(home, ".t3", "worktrees", "proj", "t3-3")];
    for (const [i, wt] of t3.entries()) git(project, "worktree", "add", "-q", "-b", `t3-${i + 1}`, wt);
    const loose = path.join(home, "loose");
    git(project, "worktree", "add", "-q", "-b", "loose", loose);
    assert.deepEqual(JSON.parse(ok(["prune"])).unlocked.map(real), [real(loose)]);
  }),
);

test(
  "bootstrap gives a T3 PM the main private paths to compare with trackedFolders",
  { timeout: LIMIT },
  fixture(({ project, main, env, run, create }) => {
    const cwd = create("pm-checkout");
    const input = startPayload(project, "startup", { cwd });
    const start = (extraEnv) => {
      const result = run(hook("bootstrap.mjs"), [], { input, cwd, extraEnv: { ...env, ...extraEnv } });
      assert.equal(result.rc, 0, result.err);
      return result.out;
    };
    const output = JSON.parse(start({ T3CODE_THREAD_ID: "thread:pm" })).hookSpecificOutput.additionalContext;
    const [, listed] = /^T3 worktree registration.*: (\[.*\])$/m.exec(output);
    const paths = JSON.parse(listed);
    assert.deepEqual(paths.sort(), PRIVATE.map(main).sort());
    const read = {
      trackedFolders: [
        { name: ".agents", path: main(".agents") },
        { name: "other", path: main("vendored") },
      ],
    };
    assert.deepEqual(
      paths.filter((p) => !read.trackedFolders.some((f) => f.path === p)),
      [main("docs/.agent")],
    );
    assert.match(output, /t3_project_read.*trackedFolders/);
    assert.match(output, /t3_project_update.*existing `trackedFolders` plus the missing repos/);
    assert.doesNotMatch(start({}), /T3 worktree registration/);
    assert.doesNotMatch(start({ T3CODE_THREAD_ID: "thread:delegated-task:worker" }), /T3 worktree registration/);
  }),
);

// The notice line for a corpus with paper sources and no t3.json: T3 copies the e-prints into every worktree unless its sparse file says otherwise.
const SPARSE_NOTICE =
  'docs/.agent has paper sources and no t3.json: commit both files in docs/.agent before registering it: t3.json = {"worktreeSparsePatternsPath":".worktree-sparse"}, and .worktree-sparse with the lines /* and !/papers/*/source/** (add other large data folders workers do not need). Otherwise T3 copies the paper sources into every worktree.';
const sparseNoticeIn = (output) => output.split("\n").filter((line) => line.startsWith("docs/.agent has paper sources"));

test(
  "bootstrap: paper sources and no t3.json -> the T3 notice names the sparse file and its lines",
  { timeout: LIMIT },
  fixture(({ project, main, git, put, env, run, create }) => {
    withPapers(put, git, main);
    const cwd = create("pm-checkout");
    const input = startPayload(project, "startup", { cwd });
    const result = run(hook("bootstrap.mjs"), [], { input, cwd, extraEnv: { ...env, T3CODE_THREAD_ID: "thread:pm" } });
    assert.equal(result.rc, 0, result.err);
    const output = JSON.parse(result.out).hookSpecificOutput.additionalContext;
    assert.deepEqual(sparseNoticeIn(output), [SPARSE_NOTICE]);
    assert.match(output, /^T3 worktree registration/m);
  }),
);

test(
  "bootstrap: a t3.json in docs/.agent or no paper sources -> no sparse line",
  { timeout: LIMIT },
  fixture(({ project, main, git, put, env, run, create }) => {
    const cwd = create("pm-checkout");
    const input = startPayload(project, "startup", { cwd });
    const start = () => {
      const result = run(hook("bootstrap.mjs"), [], { input, cwd, extraEnv: { ...env, T3CODE_THREAD_ID: "thread:pm" } });
      assert.equal(result.rc, 0, result.err);
      return JSON.parse(result.out).hookSpecificOutput.additionalContext;
    };
    assert.deepEqual(sparseNoticeIn(start()), []); // no papers
    withPapers(put, git, main);
    put("docs/.agent/t3.json", '{"worktreeSparsePatternsPath":".worktree-sparse"}\n');
    assert.deepEqual(sparseNoticeIn(start()), []); // t3.json present
  }),
);

test(
  "a member never writes main's ledger: a doc move that would rewrite it is refused",
  { timeout: loadedMs(40) },
  fixture(({ main, put, git, create, exec, env }) => {
    const row = `${JSON.stringify({ t: "dispatch", ts: "2026-01-01T00:00:00Z", node: "docs/.agent/plan/a.md" })}\n`;
    put("docs/.agent/.ledger.jsonl", row);
    put("docs/.agent/.project-docs", "");
    put("docs/.agent/plan/uncited.md", "no row cites this\n");
    git(main("docs/.agent"), "add", "-A");
    git(main("docs/.agent"), "commit", "-q", "-m", "opted in");
    const wt = create("task-1");
    const move = (...args) => exec(process.execPath, [path.join(PLUGIN, "skills", "project-docs", "tools", "docs_move.mjs"), ...args], { extraEnv: env, cwd: wt });
    for (const args of [[".agent/plan/a.md:.agent/plan/z.md"], [".agent/plan/a.md:.agent/plan/z.md", "--write"]]) {
      const r = move(...args);
      assert.notEqual(r.rc, 0, r.out);
      assert.match(r.err, /ledger node field\(s\).*not from a worktree/);
    }
    assert.ok(fs.existsSync(path.join(wt, "docs/.agent/plan/a.md")));
    const free = move(".agent/plan/uncited.md:.agent/plan/other.md", "--write");
    assert.equal(free.rc, 0, free.err);
    for (const dir of [main("docs/.agent"), path.join(wt, "docs/.agent")]) assert.equal(fs.readFileSync(path.join(dir, ".ledger.jsonl"), "utf8").replaceAll("\r", ""), row, dir);
  }),
);

const RULE = "---\ntrigger: always_on\n---\nr\n";

test(
  "project rules: a new set and a landed .agents regenerate .claude and commit it; a rerun refreshes nothing",
  { timeout: LIMIT },
  fixture(({ main, put, git, ok, create }) => {
    put(".claude/.gitignore", "settings.local.json\n");
    git(main(".claude"), "init", "-q", "-b", "main");
    git(main(".claude"), "add", "-A");
    git(main(".claude"), "commit", "-q", "-m", "baseline");
    put(".gitignore", "/docs/.agent/\n/.agents/\n/.claude/\n/vendored/\n/node_modules/\n");
    git(main("."), "commit", "-q", "-am", "ignore .claude");

    const wt = create("task-1");
    const member = (p) => path.join(wt, p);
    const md = (dir) => fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8");
    assert.match(md(member(".claude")), /^<!-- agent-pm-kit:generated [^\n]*\n\n@\.\.\/\.agents\/AGENTS\.md\n$/);
    for (const p of [".", ".claude", ".agents"]) assert.equal(git(member(p), "status", "--porcelain"), "", p);
    assert.equal(git(member(".claude"), "log", "-1", "--format=%s"), "chore(rules): regenerate from .agents");
    assert.equal(fs.existsSync(main(".claude/CLAUDE.md")), false); // main's is written at land

    edit(wt, ".agents/rules/a.md", RULE);
    ok(["create", "task-1"]);
    assert.doesNotMatch(md(member(".claude")), /a\.md/);
    ok(["commit", wt, "wip"]);
    const out = JSON.parse(ok(["land", wt]));
    assert.deepEqual(Object.keys(out.landed).sort(), [".agents", ".claude"]);
    assert.match(md(main(".claude")), /@\.\.\/\.agents\/rules\/a\.md\n/);
    assert.equal(git(main(".claude"), "status", "--porcelain"), "");
    assert.equal(git(main(".claude"), "log", "-1", "--format=%s"), "chore(rules): regenerate from .agents");
  }),
);

test(
  "land: a landed .agents branch changing skills/ refreshes marked SKILL.md, commits .agents clean, and copies to .claude; create does not refresh",
  { timeout: LIMIT },
  fixture(({ main, put, git, ok, create }) => {
    put(".claude/.gitignore", "settings.local.json\n");
    git(main(".claude"), "init", "-q", "-b", "main");
    git(main(".claude"), "add", "-A");
    git(main(".claude"), "commit", "-q", "-m", "baseline");
    put(".gitignore", "/docs/.agent/\n/.agents/\n/.claude/\n/vendored/\n/node_modules/\n");
    git(main("."), "commit", "-q", "-am", "ignore .claude");

    const stale = "---\nname: demo\ndescription: stale\n---\n\n# demo\n\n<!-- agent-pm-kit:tools:begin -->\n<!-- agent-pm-kit:tools:end -->\n";
    const hand = "---\nname: hand\ndescription: Hand-written.\n---\nNo markers.\n";
    const tool = '#!/usr/bin/env python\n"""Summarizes benchmark logs.\n\nDefault: read-only\n"""\nimport argparse\nif __name__ == "__main__":\n    p = argparse.ArgumentParser()\n    p.add_argument("--in")\n    p.parse_args()\n';
    put(".agents/skills/demo/SKILL.md", stale);
    put(".agents/skills/hand/SKILL.md", hand);
    git(main(".agents"), "add", "-A");
    git(main(".agents"), "commit", "-q", "-m", "skills baseline");

    const wt = create("task-1");
    assert.equal(fs.readFileSync(path.join(wt, ".agents/skills/demo/SKILL.md"), "utf8"), stale, "create must not refresh skills");

    edit(wt, ".agents/skills/demo/sum_bench.py", tool);
    edit(wt, ".agents/skills/hand/other.py", tool);
    ok(["commit", wt, "feat(skills): add sum_bench"]);
    ok(["land", wt]);

    const refreshed = fs.readFileSync(main(".agents/skills/demo/SKILL.md"), "utf8");
    assert.match(refreshed, /^description: "sum_bench: Summarizes benchmark logs\."$/m);
    assert.match(refreshed, /- `\.agents\/skills\/demo\/sum_bench\.py` -- Summarizes benchmark logs\./);
    assert.equal(fs.readFileSync(main(".agents/skills/hand/SKILL.md"), "utf8"), hand);
    assert.equal(fs.readFileSync(main(".claude/skills/demo/SKILL.md"), "utf8"), refreshed);
    assert.equal(git(main(".agents"), "status", "--porcelain"), "");
    assert.equal(git(main(".claude"), "status", "--porcelain"), "");
    assert.equal(git(main(".agents"), "log", "-1", "--format=%s"), "chore(skills): refresh tool listings");
  }),
);

test(
  "project rules: without a private .claude the set and main stay untouched",
  { timeout: LIMIT },
  fixture(({ main, git, ok, create }) => {
    const wt = create("task-1");
    edit(wt, ".agents/rules/a.md", RULE);
    ok(["commit", wt, "wip"]);
    ok(["land", wt]);
    for (const dir of [wt, main(".")]) {
      assert.equal(fs.existsSync(path.join(dir, ".claude")), false, dir);
      assert.equal(git(dir, "status", "--porcelain"), "", dir);
    }
  }),
);

test(
  "create: copies the ignored files .worktreeinclude lists, no unignored or unlisted one, no private repo",
  { timeout: LIMIT },
  fixture(({ project, main, put, git, create }) => {
    put(".gitignore", "/docs/.agent/\n/.agents/\n/vendored/\n/node_modules/\n/local.env\n/cfg/\n/other.env\n");
    put(".worktreeinclude", "local.env\ncfg/*.json\nkept.txt\n.agents/\n");
    put("local.env", "secret\n");
    put("other.env", "unlisted\n");
    put("cfg/a.json", "{}\n");
    put("cfg/b.txt", "no\n");
    put("kept.txt", "tracked, not ignored\n");
    git(project, "add", ".gitignore", ".worktreeinclude", "kept.txt");
    git(project, "commit", "-q", "-m", "include list");
    const wt = create("task-1");
    const has = (rel) => fs.existsSync(path.join(wt, rel));
    assert.equal(fs.readFileSync(path.join(wt, "local.env"), "utf8"), "secret\n");
    assert.equal(has("cfg/a.json"), true);
    for (const rel of ["other.env", "cfg/b.txt"]) assert.equal(has(rel), false, rel);
    assert.equal(git(path.join(wt, ".agents"), "rev-parse", "--is-inside-work-tree"), "true"); // a member, not a copy
    assert.equal(git(path.join(wt, ".agents"), "rev-parse", "--path-format=absolute", "--git-common-dir").endsWith(".agents/.git"), true);
    assert.equal(git(wt, "status", "--porcelain"), "");
    assert.equal(fs.existsSync(main("local.env")), true);
  }),
);

// Claude hooks WorktreeCreate / WorktreeRemove (hooks/worktree.mjs): fake payloads as Claude sends them (fields: code.claude.com/docs/en/hooks).
const WORKTREE_HOOK = path.join(PLUGIN, "hooks", "worktree.mjs");

test(
  "hook WorktreeCreate: prints the set's path as the last line; members and .worktreeinclude files are in; a bad name or payload fails creation",
  { timeout: LIMIT },
  fixture(({ project, put, git, run, env, home }) => {
    put(".gitignore", "/docs/.agent/\n/.agents/\n/vendored/\n/node_modules/\n/local.env\n");
    put(".worktreeinclude", "local.env\n");
    put("local.env", "secret\n");
    git(project, "add", ".gitignore", ".worktreeinclude");
    git(project, "commit", "-q", "-m", "include list");
    const hook = (kind, payload) => run(WORKTREE_HOOK, [kind], { input: payload, extraEnv: env, cwd: home });
    const made = hook("create", { session_id: "s", cwd: project, hook_event_name: "WorktreeCreate", name: "bold-oak-a3f2" });
    assert.equal(made.rc, 0, made.err);
    const wt = made.out.trim().split("\n").at(-1);
    assert.equal(wt, real(wt));
    assert.equal(git(wt, "symbolic-ref", "--short", "HEAD"), "bold-oak-a3f2");
    assert.equal(git(path.join(wt, ".agents"), "symbolic-ref", "--short", "HEAD"), "bold-oak-a3f2");
    assert.equal(fs.readFileSync(path.join(wt, "local.env"), "utf8"), "secret\n");
    assert.match(git(project, "worktree", "list", "--porcelain"), /locked/);
    for (const payload of [{ cwd: project, name: "a/b" }, { cwd: project }, { name: "x" }]) {
      const r = hook("create", payload);
      assert.equal(r.rc, 1, JSON.stringify(payload));
      assert.equal(r.out, "");
      assert.match(r.err, /worktree_set:/);
    }
  }),
);

test(
  "hook WorktreeRemove: commits every checkout of the set and keeps it (exit 2); only worktree_set remove removes",
  { timeout: LIMIT },
  fixture(({ git, ok, run, env, create, head, home }) => {
    const wt = create("sess-1");
    edit(wt, "code.txt", "v2\n");
    edit(wt, ".agents/AGENTS.md", "rules v2\n");
    const r = run(WORKTREE_HOOK, ["remove"], { input: { session_id: "s", cwd: wt, hook_event_name: "WorktreeRemove", worktree_path: wt }, extraEnv: env, cwd: home });
    assert.equal(r.rc, 2, r.err);
    assert.equal(fs.existsSync(wt), true);
    for (const p of [".", ".agents"]) assert.equal(git(path.join(wt, p), "status", "--porcelain"), "", p);
    assert.equal(git(wt, "log", "-1", "--format=%s"), "chore(worktree): commit before the session leaves the worktree");
    assert.equal(head(wt), git(wt, "rev-parse", "sess-1"));
    ok(["remove", wt]);
    assert.equal(fs.existsSync(wt), false);
    const gone = run(WORKTREE_HOOK, ["remove"], { input: { worktree_path: wt }, extraEnv: env, cwd: home });
    assert.equal(gone.rc, 2); // an unknown path never lets the directory go either
  }),
);
