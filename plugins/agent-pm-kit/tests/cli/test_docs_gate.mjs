// SPDX-License-Identifier: MIT
// git_hooks (the pre-commit block beside other hooks, info/exclude), the installed gate on real commits, tool_inventory, the source walkers, paper in a sparse corpus member. Black-box through tests/tool.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PLUGIN } from "../harness.mjs";
import { cases, NOTES, PRIVATE } from "../repo.mjs";

// Literals of the gate: what the hook must hold.
const BEGIN = "# >>> project-docs pre-commit >>>";
const END = "# <<< project-docs pre-commit <<<";
const LAUNCH = 'node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@" || exit $?';
const HOOK = "proj/.git/hooks/pre-commit";
const CHAINED = `${HOOK}.project-docs-chained`;
// The whole-file shim of 0.1.17 and older, byte for byte.
const OLD_SHIM = `#!/bin/sh
# project-docs:pre-commit-shim -- installed by \`git_hooks.py --init\`; do not edit. \`git commit --no-verify\` skips the gate for one commit.
c="$(dirname "$0")/pre-commit.project-docs-chained"; if [ -f "$c" ]; then "$c" "$@" || exit $?; fi
[ -f "$HOME/.agent-pm-kit/launch.mjs" ] || { echo 'project-docs gate: $HOME/.agent-pm-kit/launch.mjs missing; enable agent-pm-kit in a Claude session, or delete .git/hooks/pre-commit' >&2; exit 1; }
exec node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@"
`;
// The block up to 0.1.x and early 0.2, byte for byte: installed gates hold it until the next --init.
const OLD_BLOCK = `${BEGIN}
# do not edit: git_hooks.py --init rewrites this block; git commit --no-verify skips the gate for one commit
pd=$?; [ "$pd" -eq 0 ] || exit "$pd"  # a hook above that failed stops the commit with its own status
[ -f "$HOME/.agent-pm-kit/launch.mjs" ] || { echo 'project-docs gate: ~/.agent-pm-kit/launch.mjs missing; enable agent-pm-kit in a Claude session, or run git_hooks.py --uninstall' >&2; exit 1; }
node "$HOME/.agent-pm-kit/launch.mjs" pre-commit "$@" || exit $?
${END}
`;
// Another tool's hook: one ends in `exit`, one's status is its last command's.
const FOREIGN = "#!/bin/sh\necho ran > foreign.log\nexit ${FOREIGN_RC:-0}\n";
const IMPLICIT = '#!/bin/sh\necho ran > foreign.log\n[ "${FOREIGN_RC:-0}" -eq 0 ]\n';
const PYTHON = "#!/usr/bin/env python3\nprint('not ours')\n";
const EXCLUDED = `# Private project-docs corpus (agent-facing): never shipped.\n/${PRIVATE}/\n`;
const MARKED = 'def f():\n    """@@ unextracted note"""\n    return 1\n';

const putHook = (r, text, rel = HOOK) => { r.put(rel, text); fs.chmodSync(r.at(rel), 0o755); };
/** `git commit` with every change staged -> { rc, all }. */
const commit = async (r, { rc = 0, cwd = "proj" } = {}) => {
  await r.git(cwd, "add", "-A");
  return r.exec("git", ["commit", "-q", "-m", "c"], { cwd, extraEnv: { FOREIGN_RC: String(rc) } });
};
const lands = (c) => assert.equal(c.rc, 0, c.all);
const refused = (c, pattern) => { assert.notEqual(c.rc, 0, c.all); if (pattern) assert.match(c.all, pattern); };
const status = async (r, word) => assert.match(await r.ok("git_hooks", "proj"), new RegExp(`^pre-commit gate: ${word} --`));

const TOOL = '#!/usr/bin/env python\n"""A demo command-line tool.\n\nDefault: dry-run\n"""\nimport argparse\n\n\ndef main() -> int:\n    p = argparse.ArgumentParser()\n    p.add_argument("--execute", action="store_true")\n    p.parse_args()\n    return 0\n\n\nif __name__ == "__main__":\n    raise SystemExit(main())\n';

cases("docs gate", {
  "a new repo: --init writes a shell hook with the block; a commit with an unextracted marker is refused, a clean one lands without the notes tree": async (r) => {
    const { repo, put, read, git, tryGit, ok, bootstrap } = r;
    await repo("proj", { "a.txt": "x\n", "src/m.py": MARKED });
    await bootstrap();
    await status(r, "missing");
    await ok("git_hooks", "proj", "--init");
    const text = read(HOOK);
    assert.ok(text.startsWith(`#!/bin/sh\n${BEGIN}\n`) && text.endsWith(`${END}\n`), text);
    assert.ok(text.includes(LAUNCH) && !text.includes("exec"), text); // exec would end the hook: whatever another tool appends after it never runs
    await status(r, "ok");
    refused(await commit(r), /unextracted note/);
    refused(await tryGit("proj", "rev-parse", "--verify", "-q", "HEAD")); // nothing landed
    refused(await tryGit("proj", "commit", "-q", "-a", "-m", "via -a"), /unextracted note/);
    await ok("notes", "proj", "extract", "--write");
    lands(await commit(r));
    assert.deepEqual((await git("proj", "ls-files")).trim().split("\n"), ["a.txt", "src/m.py"]);
    put("proj/src/m.py", MARKED);
    lands(await tryGit("proj", "commit", "-q", "-a", "-m", "bypass", "--no-verify")); // documented
  },

  "the gate refuses a staged citation of the private corpus, judged on the staged blob": async (r) => {
    const { repo, put, ok, tryGit, bootstrap } = r;
    await repo("proj", { "docs/guide.md": "See [the plan](.agent/plan/x.md).\n" });
    await bootstrap();
    await ok("git_hooks", "proj", "--init");
    refused(await commit(r), /guide\.md:1: cites private `\.agent\/plan\/x\.md`/);
    put("proj/docs/guide.md", "See the plan.\n"); // fixed in the tree, not re-staged
    refused(await tryGit("proj", "commit", "-q", "-m", "c"), /guide\.md:1: cites private/);
    lands(await commit(r));
  },

  "linked worktree: the gate judges the worktree's commit, extract files its note in the main corpus": async (r) => {
    const { repo, put, read, git, tryGit, ok, at, bootstrap } = r;
    const other = 'def g():\n    """@@ main checkout note"""\n    return 2\n';
    await repo("proj", { "src/m.py": "def f():\n    return 1\n", "src/other.py": "def g():\n    return 2\n" }, { commit: true });
    await bootstrap();
    await ok("git_hooks", "proj", "--init");
    await git("proj", "worktree", "add", "-q", at("wt"), "-b", "feature");
    put("proj/src/other.py", other);
    await git("proj", "add", "src/other.py");
    put("wt/src/m.py", 'def f():\n    """@@ worktree note"""\n    return 3\n');
    refused(await commit(r, { cwd: "wt" }), /worktree note/);
    await ok("notes", "wt/src", "extract", "--write");
    assert.equal(read(`proj/${NOTES}/src/m.py.note`), "## f\nworktree note\n");
    assert.equal(read("wt/src/m.py"), "def f():\n    return 3\n");
    assert.equal(read("proj/src/other.py"), other);
    lands(await commit(r, { cwd: "wt" })); // although the main checkout has a staged marker
    assert.equal((await tryGit("proj", "diff", "--cached", "--name-only")).out, "src/other.py\n");
  },

  "a shell hook ending in exit: the block goes above the exit, either failure stops the commit, --uninstall restores the bytes": async (r) => {
    const { repo, put, read, exists, at, run, ok, bootstrap } = r;
    await repo("proj", { ".gitignore": "foreign.log\n" });
    await bootstrap();
    putHook(r, FOREIGN);
    await status(r, "foreign");
    await ok("git_hooks", "proj", "--init");
    await status(r, "ok");
    const grown = read(HOOK);
    assert.ok(grown.startsWith(`#!/bin/sh\necho ran > foreign.log\n\n${BEGIN}\n`) && grown.endsWith(`\n${END}\nexit \${FOREIGN_RC:-0}\n`), grown);
    refused(await commit(r, { rc: 3 }));
    assert.ok(exists("proj/foreign.log"));
    fs.rmSync(at("proj/foreign.log"));
    lands(await commit(r));
    assert.ok(exists("proj/foreign.log"));
    put("proj/m.py", MARKED);
    refused(await commit(r), /unextracted note/); // the foreign hook passes, the block does not
    await ok("git_hooks", "proj", "--init");
    assert.equal(read(HOOK), grown);
    putHook(r, grown.replace(LAUNCH, `${LAUNCH} # edited`));
    await status(r, "stale");
    await ok("git_hooks", "proj", "--init");
    assert.equal(read(HOOK), grown);
    await ok("git_hooks", "proj", "--uninstall");
    assert.equal(read(HOOK), FOREIGN);
    refused(await run("git_hooks", "proj", "--uninstall")); // no block in it: not ours
    assert.equal(read(HOOK), FOREIGN);
  },

  "a shell hook with no exit: its last status still counts after the block; a non-shell hook is refused and left alone; an unignored corpus is leaky": async (r) => {
    const { repo, put, read, run, ok, bootstrap } = r;
    await repo("proj", { ".gitignore": "foreign.log\n" });
    await bootstrap();
    putHook(r, IMPLICIT);
    await ok("git_hooks", "proj", "--init");
    refused(await commit(r, { rc: 3 }));
    lands(await commit(r));
    await ok("git_hooks", "proj", "--uninstall");
    assert.equal(read(HOOK), IMPLICIT);
    await ok("git_hooks", "proj", "--init");
    put("proj/.git/info/exclude", ""); // --init's ignore line lives there
    await status(r, "leaky");
    putHook(r, PYTHON);
    refused(await run("git_hooks", "proj", "--init"), /refusing/);
    assert.equal(read(HOOK), PYTHON);
  },

  "the 0.1.17 shim: --check reports it stale and writes nothing, --init converts it": async (r) => {
    const { repo, read, run, ok, bootstrap } = r;
    await repo("proj", { "a.txt": "x\n" });
    await bootstrap();
    putHook(r, OLD_SHIM);
    const check = await run("git_hooks", "proj", "--check");
    assert.equal(check.rc, 1, check.all);
    assert.match(check.out, /gate: stale/);
    assert.equal(read(HOOK), OLD_SHIM);
    await ok("git_hooks", "proj", "--init");
    const text = read(HOOK);
    assert.ok(text.startsWith(`#!/bin/sh\n${BEGIN}\n`) && !text.includes("pre-commit-shim") && !text.includes("exec"), text);
    await ok("git_hooks", "proj", "--check");
    lands(await commit(r));
  },

  "the 0.1.17 chained layout: the renamed hook is folded in above the block; a non-shell one is refused, both files stay": async (r) => {
    const { repo, read, exists, run, ok, bootstrap } = r;
    await repo("proj", { ".gitignore": "foreign.log\n" });
    await bootstrap();
    putHook(r, OLD_SHIM);
    putHook(r, PYTHON, CHAINED);
    const bad = await run("git_hooks", "proj", "--init");
    assert.equal(bad.rc, 1, bad.all);
    assert.match(bad.out, /not a shell script/);
    assert.deepEqual([read(HOOK), read(CHAINED)], [OLD_SHIM, PYTHON]);
    putHook(r, FOREIGN, CHAINED);
    await ok("git_hooks", "proj", "--init");
    const text = read(HOOK);
    assert.ok(!exists(CHAINED) && text.includes("echo ran") && text.indexOf("echo ran") < text.indexOf(BEGIN), text);
    refused(await commit(r, { rc: 3 }));
    lands(await commit(r));
    await ok("git_hooks", "proj", "--uninstall");
    assert.equal(read(HOOK), FOREIGN);
  },

  "the block of an earlier version: it still refuses and passes commits, reads stale, and --init swaps it with the text around it untouched": async (r) => {
    const { repo, put, at, read, run, ok, bootstrap } = r;
    const [above, below] = ["#!/bin/sh\necho ran > foreign.log\n\n", "echo after >> foreign.log\n"];
    await repo("proj", { ".gitignore": `foreign.log\n/${PRIVATE}/\n`, "m.py": MARKED });
    await bootstrap();
    putHook(r, above + OLD_BLOCK + below);
    await status(r, "stale");
    refused(await commit(r), /unextracted note/);
    await ok("notes", "proj", "extract", "--write");
    lands(await commit(r));
    assert.equal(read("proj/foreign.log"), "ran\nafter\n");
    assert.equal(read(HOOK), above + OLD_BLOCK + below); // neither the state nor a commit writes
    await ok("git_hooks", "proj", "--init");
    const text = read(HOOK);
    assert.ok(text.startsWith(above + BEGIN) && text.endsWith(`\n${END}\n${below}`) && !text.includes("git_hooks.py"), text);
    await status(r, "ok");
    put("proj/m.py", MARKED);
    refused(await commit(r), /unextracted note/);
    fs.rmSync(at(".agent-pm-kit/launch.mjs")); // a gate that cannot start refuses too, clean commit or not
    put("proj/m.py", "x = 1\n");
    refused(await commit(r), /launch\.mjs missing/);
    assert.equal((await run("git_hooks", "proj", "--uninstall")).rc, 0);
    assert.equal(read(HOOK), above.slice(0, -1) + below);
  },

  "another tool's bytes survive --init and --uninstall: no valid UTF-8, CRLF, text appended after the block, core.hooksPath": async (r) => {
    const { repo, put, at, ok, read, git, exists } = r;
    await repo("proj");
    const bytes = (rel) => fs.readFileSync(at(rel)).toString("latin1");
    const foreign = Buffer.from("#!/bin/sh\n# caf\xe9 \xff\xfe\x80\r\necho '\xc3\x28'\n\xa0\n\n# end \x85", "latin1"); // the last line has no newline
    putHook(r, foreign);
    await ok("git_hooks", "proj", "--init");
    const grown = bytes(HOOK), old = foreign.toString("latin1");
    assert.ok(grown.startsWith(`${old}\n${BEGIN}\n`) && grown.endsWith(`\n${END}\n`), grown);
    await ok("git_hooks", "proj", "--uninstall");
    assert.equal(bytes(HOOK), old);
    // Appended by another tool while the gate was in: its first line must not join the one above the block.
    for (const [before, after] of [[null, "#!/bin/sh\necho late\n"], ["#!/bin/sh\necho a", "#!/bin/sh\necho a\necho late\n"], ["#!/bin/sh\necho a\n", "#!/bin/sh\necho a\necho late\n"]]) {
      if (before === null) fs.rmSync(at(HOOK)); else putHook(r, before);
      await ok("git_hooks", "proj", "--init");
      fs.appendFileSync(at(HOOK), "echo late\n");
      await status(r, "ok");
      await ok("git_hooks", "proj", "--uninstall");
      assert.equal(read(HOOK), after);
    }
    fs.rmSync(at(HOOK));
    await git("proj", "config", "core.hooksPath", ".husky");
    put("proj/.husky/pre-commit", IMPLICIT);
    await ok("git_hooks", "proj", "--init");
    assert.ok(read("proj/.husky/pre-commit").includes(LAUNCH) && !exists(HOOK));
  },

  "--init ignores the corpus through info/exclude, once, unless git already does; .gitignore is never written; a worktree writes the common file": async ({ repo, git, ok, read, exists, at, put }) => {
    const seeds = { fresh: null, "docs-ignored": "docs/\n", "old-line": `${NOTES}/\n` };
    await Promise.all(Object.entries(seeds).map(async ([name, seed]) => {
      await repo(name, seed === null ? {} : { ".gitignore": seed });
      const exclude = `${name}/.git/info/exclude`;
      put(exclude, "*.swp"); // no newline at the end
      for (const _ of [1, 2]) {
        await ok("git_hooks", name, "--init");
        assert.equal(read(exclude), name === "docs-ignored" ? "*.swp" : `*.swp\n${EXCLUDED}`, name);
      }
      assert.equal(exists(`${name}/.gitignore`) ? read(`${name}/.gitignore`) : null, seed);
      await git(name, "check-ignore", "-q", `${PRIVATE}/x`);
    }));
    await repo("proj", { f: "x\n" }, { commit: true });
    await git("proj", "worktree", "add", "-q", at("wt"), "-b", "feature");
    await ok("git_hooks", "wt", "--init");
    assert.ok(read("proj/.git/info/exclude").endsWith(EXCLUDED));
    for (const dir of ["proj", "wt"]) await git(dir, "check-ignore", "-q", `${PRIVATE}/x`);
  },

  "tool_inventory --check: a flag the inventory section claims and no tool has is reported, nothing else": async ({ repo, put, run, ok }) => {
    await repo("proj", { "src/cli.py": TOOL });
    await ok("tool_inventory", "proj", "--check");
    put("proj/CLAUDE.md", "# Demo\n\n## Script inventory\n\nSearch it first (`rg --hidden --files scripts`) before writing a command.\n\n"
      + "- `cli.py` - demo tool. `--execute` runs it; `--imaginary` narrows it.\n\n`--gone` was deleted in stage 2 and must not come back.\n\n"
      + "## Something else\n\n`--elsewhere` belongs to pytest, not to a tool.\n");
    const drift = await run("tool_inventory", "proj", "--check");
    assert.equal(drift.rc, 1, drift.all);
    assert.deepEqual(["--imaginary", "--execute", "--files", "--gone", "--elsewhere"].filter((f) => drift.out.includes(f)), ["--imaginary"], drift.out);
    assert.ok(!(await run("tool_inventory", "proj", "--check", "--staged")).out.includes("--imaginary"));
    const docs = await run("docs_drift", "proj"); // the root CLAUDE.md is a path outside docs/: drift reads it too
    assert.ok(!docs.err.includes("Traceback"), docs.err);
  },

  "what counts as source: notes, tool_inventory and the Stop hook walk one set; gitignored data only outside git; a broken checkout is an error": async ({ repo, put, exec, run, ok, at }) => {
    const files = { "src/a.py": TOOL, "src/b.rs": "/// @@ note\nfn b() {}\n", ".agents/skills/q/probe.py": TOOL, "private/run-01/copy.py": TOOL };
    const marked = (text) => text.replace("Default:", "@@ note\n\nDefault:");
    const seed = { ".gitignore": "private/\n.agents/\n", ...Object.fromEntries(Object.entries(files).map(([f, t]) => [f, marked(t)])) };
    await repo("git", seed);
    for (const [f, t] of Object.entries(seed)) put(`bare/${f}`, t);
    for (const [f, t] of Object.entries(seed)) put(`broken/${f}`, t);
    put("broken/.git", "gitdir: /nonexistent\n");
    const walker = (dir) => exec(process.execPath, [path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-stop.mjs"), "--code-files", at(dir)]);
    const inGit = [".agents/skills/q/probe.py", "src/a.py", "src/b.rs"];
    for (const [dir, expected] of [["git", inGit], ["bare", [".agents/skills/q/probe.py", "private/run-01/copy.py", "src/a.py", "src/b.rs"]]]) {
      if (dir === "bare") put(`bare/${PRIVATE}/.keep`, ""); // a project without git
      const pending = await run("notes", dir, "pending");
      assert.deepEqual(pending.out.split("\n").filter((l) => l.startsWith("append")).map((l) => l.split(/\s+/)[1].split("#")[0]).sort(), expected, dir);
      assert.deepEqual(JSON.parse((await walker(dir)).out).sort(), expected, dir);
    }
    assert.deepEqual(JSON.parse(await ok("tool_inventory", "git", "--json")).map((t) => t.path).sort(), inGit.filter((f) => f.endsWith(".py")));
    // A .git that git refuses: no walk stands in for it.
    for (const r of [await run("notes", "broken", "pending"), await run("notes", "broken", "pending", "--staged"), await run("tool_inventory", "broken", "--json"), await walker("broken")]) refused(r, /git cannot read/);
  },

  "paper in a sparse corpus member: outline checks out the one paper it names, by partial name, absolute or relative path": async ({ repo, put, exec, run, ok, exists, at }) => {
    const [one, two, gone, studied] = ["trap_2508.21433", "trap_2508.30000", "gone_2603.3", "studied_2601.1"]; // source/ only, but studied: in the member their dir does not exist
    await repo("proj", { ".gitignore": `/${PRIVATE}/\n` }, { commit: true });
    await repo(`proj/${PRIVATE}`, { [`papers/${one}/source/main.tex`]: "\\section{Sparse intro}\n", [`papers/${two}/source/main.tex`]: "\\section{Two}\n", [`papers/${gone}/source/a.tex`]: "\\section{Moved}\n",
      [`papers/${studied}/README.md`]: "study\n", [`papers/${studied}/source/main.tex`]: "\\section{Studied}\n" }, { commit: true });
    const made = await exec(process.execPath, [path.join(PLUGIN, "tools", "worktree_set.mjs"), "create", "s1", "--project", at("proj")]);
    assert.equal(made.rc, 0, made.all);
    const wt = path.relative(at("."), made.out.trim().split("\n").at(-1));
    const member = `${wt}/${PRIVATE}`;
    const out = (...names) => names.filter((n) => exists(`${member}/papers/${n}/source`));
    assert.ok(exists(`${member}/papers/${studied}/README.md`));
    assert.deepEqual(out(one, two, gone, studied), []);
    const ambiguous = await run("paper", wt, "outline", "trap");
    refused(ambiguous);
    assert.ok(ambiguous.err.includes(one) && ambiguous.err.includes(two), ambiguous.err);
    const unknown = await run("paper", wt, "outline", "nope");
    refused(unknown);
    for (const name of [one, two, gone, studied]) assert.ok(unknown.err.includes(name), unknown.err);
    assert.deepEqual(out(one, two, gone, studied), []);
    assert.match(await ok("paper", wt, "outline", "2508.21433"), /Sparse intro/);
    assert.deepEqual(out(one, two, gone, studied), [one]);
    await ok("paper", wt, "outline", at(`${member}/papers/${two}`));
    await ok("paper", `${wt}/docs`, "outline", `.agent/papers/${studied}`);
    assert.deepEqual(out(one, two, gone, studied), [one, two, studied]);
  },
}, { forced: ["git_hooks"] }); // --impl means the gate here: the other tools have one implementation each
