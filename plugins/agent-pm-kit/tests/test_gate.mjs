// SPDX-License-Identifier: MIT
// The pre-commit gate end to end: git -> shim -> launcher -> root pointer -> skills/project-docs/hooks/pre-commit. Throwaway home and repo; the real home is never touched.
// Without uv (tools.json "uv", then PATH) the gate refuses (exit 1, names uv); the first test needs uv and skips without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HAS_UV = spawnSync("uv", ["--version"]).status === 0;

function copyPlugin(dest) {
  fs.cpSync(PLUGIN, dest, {
    recursive: true,
    filter: (src) => !/(^|[\\/])(__pycache__|\.ruff_cache)([\\/]|$)/.test(src),
  });
}

function run(cmd, args, cwd, env) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

test("pre-commit gate runs the plugin root the pointer names", { skip: HAS_UV ? false : "uv not on PATH" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-pm-kit-gate-"));
  try {
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    const rootA = path.join(tmp, "plugin-a");
    const rootB = path.join(tmp, "plugin-b");
    fs.mkdirSync(home);
    fs.mkdirSync(repo);
    copyPlugin(rootA);
    copyPlugin(rootB);
    // Root A has no tools: the gate must refuse with the path it tried, not pass silently.
    fs.rmSync(path.join(rootA, "skills", "project-docs", "tools"), { recursive: true });
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.AGENT_PM_KIT_WORKER;
    const git = (...args) => run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], repo, env);
    const boot = (root) => run(process.execPath, [path.join(root, "hooks", "bootstrap.mjs"), "--platform", "claude"], tmp, env);
    const gitInit = path.join(rootB, "skills", "project-docs", "tools", "git_hooks.mjs");

    assert.equal(run("git", ["init", "-q"], repo, env).status, 0);
    fs.writeFileSync(path.join(repo, "a.txt"), "x\n");
    assert.equal(run("git", ["add", "a.txt"], repo, env).status, 0);

    // Session start in A points the launcher at A; the shim is root-independent, so install it from B.
    assert.equal(boot(rootA).status, 0);
    assert.equal(run(process.execPath, [gitInit, "--init"], repo, env).status, 0);

    const a = git("commit", "-m", "a");
    assert.notEqual(a.status, 0, a.out);
    assert.match(a.out, /tools missing at .*plugin-a/);
    assert.doesNotMatch(a.out, /no-verify/); // rules/git.md: never suggest skipping the gate

    // Session start in B moves the pointer; the same shim now runs B's gate and it passes.
    assert.equal(boot(rootB).status, 0);
    const b = git("commit", "-m", "b");
    assert.equal(b.status, 0, b.out);
    assert.match(b.out, /no unextracted markers/);

    // Launcher gone (plugin disabled or removed): one line naming the fix, not an opaque node error.
    fs.rmSync(path.join(home, ".agent-pm-kit", "launch.mjs"));
    fs.writeFileSync(path.join(repo, "c.txt"), "y\n");
    assert.equal(git("add", "c.txt").status, 0);
    const c = git("commit", "-m", "c");
    assert.notEqual(c.status, 0);
    assert.match(c.out, /launch\.mjs missing/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("git_hooks refuses a project that is no git checkout and one git cannot read, and makes no hook directory", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-pm-kit-gate-"));
  try {
    const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, GIT_CEILING_DIRECTORIES: tmp };
    for (const [name, broken] of [["bare", false], ["broken", true]]) {
      const proj = path.join(tmp, name);
      fs.mkdirSync(path.join(proj, "docs", ".agent"), { recursive: true });
      if (broken) fs.mkdirSync(path.join(proj, ".git")); // an empty .git
      const before = fs.readdirSync(proj, { recursive: true }).sort();
      for (const flags of [["--init"], ["--check"], ["--uninstall"], ["--nope"]]) {
        const r = run(process.execPath, [path.join(PLUGIN, "skills", "project-docs", "tools", "git_hooks.mjs"), ...flags], proj, env);
        assert.equal(r.status, flags[0] === "--nope" ? 2 : 1, r.out);
        assert.match(r.out, flags[0] === "--nope" ? /--nope/ : broken ? /git cannot read the checkout/ : /is no git checkout/);
      }
      assert.deepEqual(fs.readdirSync(proj, { recursive: true }).sort(), before);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Node's dir first (the shim runs `node`), then PATH minus every directory that holds uv: the gate must refuse, not pass unrun.
const NO_UV_PATH = [path.dirname(process.execPath), ...(process.env.PATH ?? "").split(path.delimiter)
  .filter((d) => d && !["uv", "uv.exe"].some((f) => fs.existsSync(path.join(d, f))))].join(path.delimiter);
const UV_PATH = (process.env.PATH ?? "").split(path.delimiter).flatMap((d) => ["uv.exe", "uv"].map((f) => path.join(d, f))).find((f) => isFile(f));
function isFile(f) { try { return fs.statSync(f).isFile(); } catch { return false; } }
const UV_GONE = spawnSync("uv", ["--version"], { env: { ...process.env, PATH: NO_UV_PATH } }).status !== 0;

test("pre-commit gate refuses, naming uv, when uv is neither in tools.json nor on PATH; with tools.json naming uv it runs (#8)", { skip: UV_GONE ? false : "uv still reachable without its directory" }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-pm-kit-gate-"));
  try {
    const home = path.join(tmp, "home");
    const repo = path.join(tmp, "repo");
    const root = path.join(tmp, "plugin");
    fs.mkdirSync(home);
    fs.mkdirSync(repo);
    copyPlugin(root);
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.AGENT_PM_KIT_WORKER;
    assert.equal(run(process.execPath, [path.join(root, "hooks", "bootstrap.mjs"), "--platform", "claude"], tmp, env).status, 0);
    assert.equal(run("git", ["init", "-q"], repo, env).status, 0);
    assert.equal(run(process.execPath, [path.join(root, "skills", "project-docs", "tools", "git_hooks.mjs"), "--init"], repo, env).status, 0);
    fs.writeFileSync(path.join(repo, "a.txt"), "x\n");
    assert.equal(run("git", ["add", "a.txt"], repo, env).status, 0);

    const c = run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "a"], repo, { ...env, PATH: NO_UV_PATH });
    assert.notEqual(c.status, 0, c.out);
    assert.match(c.out, /pre-commit: uv not found .*tools\.json/);
    assert.doesNotMatch(c.out, /no-verify/); // rules/git.md: never suggest skipping the gate

    // tools.json records uv (schedule.mjs install does): same reduced PATH, the gate finds uv there, as lib/run-tool.mjs does
    if (UV_PATH) {
      fs.writeFileSync(path.join(home, ".agent-pm-kit", "tools.json"), JSON.stringify({ uv: UV_PATH }));
      const d = run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "a"], repo, { ...env, PATH: NO_UV_PATH });
      assert.equal(d.status, 0, d.out);
      assert.match(d.out, /no unextracted markers/);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
