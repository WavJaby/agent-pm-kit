// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { acquire, release } from "../lib/lockfile.mjs";
import { killProcessTree } from "../lib/run-tool.mjs";
import { PLUGIN, hook, loadedMs, rows, withHome } from "./harness.mjs";

const ENTRY = path.join(PLUGIN, "skills", "delegation-orchestrator", "scripts", "worker_run.mjs");
const CONFIG = path.join(PLUGIN, "tools", "config.py");
const MODEL = "gpt-6.2-sol";
const EFFORT = "high";
const DISPATCH_SESSION = "pm-session";
const CODEX_SESSION = "stub-thread";
const LIMIT = loadedMs(8); // Includes a cold routing subprocess and a Git worktree checkout.
const POLL = 25;
const real = fs.realpathSync.native;
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pidAlive = (pid) => {
  if (!pid) return false;
  try { return process.kill(pid, 0); }
  catch (e) { if (e.code !== "ESRCH") throw e; return false; }
};

const STUB = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const argv = process.argv.slice(2);
const report = argv[argv.indexOf("-o") + 1];
const dir = path.dirname(report);
const mode = process.env.WORKER_STUB_MODE;
const prompt = fs.readFileSync(0, "utf8");
fs.writeFileSync(path.join(dir, "call.json"), JSON.stringify({ argv, prompt }));
console.log(JSON.stringify({ type: "thread.started", thread_id: "stub-thread" }));
console.log("malformed event preserved");
if (["change", "fail", "hold"].includes(mode)) fs.writeFileSync("worker.txt", mode);
if (mode === "hold") {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, " + process.env.WORKER_STUB_LIMIT + ")"], { stdio: "ignore", windowsHide: true });
  child.once("spawn", () => fs.writeFileSync(path.join(dir, "grandchild.pid"), String(child.pid)));
  return;
}
fs.writeFileSync(report, "Status: previous\nReport text\nStatus: stub hand-back\n");
if (mode === "fail") {
  console.error("stderr fallback");
  console.log(JSON.stringify({ type: "turn.failed", error: { message: "the turn failed" } }));
  console.log(JSON.stringify({ type: "error", message: "a trailing top-level error" }));
  console.log(JSON.stringify({ type: "turn.completed" }));
} else if (mode === "usage") {
  console.error("error: bad argument\n\nUsage: codex exec\n\nFor more information, try '--help'.");
  process.exitCode = 2;
} else if (mode === "incomplete") {
  console.error("first stderr line");
  console.error("final stderr line");
  console.error("2026-12-11T11:12:09.748563Z TRACE codex_api::timing: request sent");
} else {
  console.log(JSON.stringify({ type: "turn.completed" }));
  if (mode === "nonzero") process.exitCode = 7;
}
`;

async function until(check, label) {
  const deadline = Date.now() + LIMIT;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() >= deadline) assert.fail(`timed out waiting for ${label}`);
    await delay(POLL);
  }
}

async function fixture(body) {
  const home = real(fs.mkdtempSync(path.join(os.tmpdir(), "worker run-")));
  const state = path.join(home, ".agent-pm-kit");
  const runs = path.join(state, "workers", "runs");
  const project = path.join(home, "test project");
  const external = path.join(home, "other project");
  const stub = path.join(home, "codex-stub.cjs");
  const brief = path.join(home, "brief.md");
  const ledger = path.join(project, "docs", ".agent", ".ledger.jsonl");
  const routing = path.join(state, "routing", "log.jsonl");
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, "no-gitconfig"),
    CLAUDE_CODE_SESSION_ID: DISPATCH_SESSION, WORKER_RUN_CODEX: JSON.stringify([process.execPath, stub]),
    WORKER_STUB_LIMIT: String(LIMIT * 2), PYTHONDONTWRITEBYTECODE: "1",
  };
  delete env.CLAUDE_CONFIG_DIR;
  const clients = new Map();
  const cli = (args, { cwd = project, mode = "clean", extra = {} } = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY, ...args], {
      cwd, env: { ...env, WORKER_STUB_MODE: mode, ...extra }, stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true, detached: process.platform !== "win32",
    });
    clients.set(child, new Promise((joined) => child.once("close", joined)));
    let out = "", err = "", timeout = false;
    child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
    const timer = setTimeout(() => {
      timeout = true;
      if (child.pid) killProcessTree(child.pid);
    }, LIMIT);
    child.once("error", reject);
    child.once("close", (code) => {
      clients.delete(child);
      clearTimeout(timer);
      if (timeout) reject(new Error(`CLI timeout: ${args.join(" ")}\n${err}`));
      else resolve({ out, err, code });
    });
  });
  const exec = (file, args, cwd = project) => {
    const result = spawnSync(file, args, { cwd, env, windowsHide: true, encoding: "utf8", timeout: LIMIT });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return result.stdout;
  };
  const git = (...args) => exec("git", args).trimEnd();
  const putBrief = (task, role = "implementer") => {
    const text = `Role: ${role}\r\nTask: ${task}\r\nKind: bounded\r\n\r\nStub payload.\r\n`;
    fs.writeFileSync(brief, text);
    return text;
  };
  const config = (...args) => exec("python", ["-I", CONFIG, ...args]);
  const enable = () => config("set", "worker.headless_harnesses", '["codex"]');
  const startArgs = (args = []) => ["start", "--harness", "codex", "--model", MODEL, "--effort", EFFORT, ...args, brief];
  const runDir = (id) => path.join(runs, id);
  const manifest = (id) => read(path.join(runDir(id), "run.json"));
  const result = (id) => read(path.join(runDir(id), "result.json"));
  const start = async (args = [], options) => {
    const response = await cli(startArgs(args), options);
    assert.equal(response.code, 0, response.err);
    const id = response.out.trimEnd().split(" ")[0];
    const run = manifest(id);
    assert.equal(response.out.trimEnd(), `${id} ${run.worktree ?? run.project} ${runDir(id)}`);
    return run;
  };
  const join = async (run) => {
    await until(() => !pidAlive(run.supervisor_pid) && !pidAlive(run.child_pid), `${run.id} processes to exit`);
  };
  const wait = (id, args = []) => cli(["wait", id, ...args]);
  const grandchild = (id) => until(() => {
    const file = path.join(runDir(id), "grandchild.pid");
    return fs.existsSync(file) && Number(fs.readFileSync(file, "utf8"));
  }, "stub grandchild pid");

  try {
    fs.mkdirSync(project);
    fs.mkdirSync(external);
    fs.writeFileSync(stub, STUB);
    git("init", "-b", "main");
    git("config", "user.name", "Worker test");
    git("config", "user.email", "worker@example.invalid");
    git("config", "commit.gpgSign", "false");
    fs.writeFileSync(path.join(project, "initial"), "fixture");
    git("add", "initial");
    git("commit", "-m", "Initial");
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.writeFileSync(path.join(project, ".git", "info", "exclude"), "/docs/\n");
    fs.writeFileSync(path.join(path.dirname(ledger), ".project-docs"), "");
    return await body({ home, external, project, runs, ledger, routing, cli, git, enable, config, putBrief,
      brief, startArgs, start, runDir, result, join, wait, grandchild, run: manifest, exec });
  } finally {
    // Let in-flight starts reach their PID hand-off before inspecting the manifests. Each client has its own bound.
    await Promise.all(clients.values());
    const pending = fs.existsSync(runs) ? fs.readdirSync(runs).flatMap((id) => {
      const file = path.join(runDir(id), "run.json");
      return fs.existsSync(file) ? [read(file)] : [];
    }) : [];
    try {
      const grandchildren = [];
      for (const run of pending) {
        if (pidAlive(run.supervisor_pid)) process.kill(run.supervisor_pid, "SIGKILL");
        if (pidAlive(run.child_pid)) killProcessTree(run.child_pid);
        const file = path.join(runDir(run.id), "grandchild.pid");
        if (fs.existsSync(file)) {
          const pid = Number(fs.readFileSync(file, "utf8"));
          if (pidAlive(pid)) process.kill(pid, "SIGKILL");
          grandchildren.push(pid);
        }
      }
      await Promise.all([...pending.map(join), ...grandchildren.map((pid) => until(() => !pidAlive(pid), "stub grandchild cleanup"))]);
    } finally { await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 10 }); }
  }
}

test("configuration hint, invalid brief and unknown run leave no worktrees or run directories", () => fixture(async (f) => {
  f.putBrief("guarded");
  const refused = await f.cli(f.startArgs());
  assert.equal(refused.code, 2, refused.err);
  assert.match(refused.err, /harness "codex" is not enabled/);
  const match = /^uv run --no-project --quiet (['"])(.+?)\1 set (worker\.headless_harnesses) '(.+)'$/m.exec(refused.err);
  assert.ok(match, refused.err);
  assert.equal(path.normalize(match[2]), CONFIG);
  assert.equal(match[4], '["codex"]');
  assert.match(f.config("set", match[3], match[4]), /\["codex"\]/);
  assert.match(f.config("show"), /worker\.headless_harnesses = \["codex"\]  user \(default \[\]\)/);
  fs.writeFileSync(f.brief, "Role: implementer\nTask: two tokens\n");
  const bad = await f.cli(f.startArgs());
  assert.equal(bad.code, 2, bad.err);
  assert.match(bad.err, /one-token Task:/);
  assert.equal((await f.wait("unknown-1")).code, 2);
  assert.equal(fs.existsSync(f.runs), false);
  assert.equal(fs.existsSync(f.ledger), false);
  assert.equal(fs.existsSync(path.join(f.home, ".agent-pm-kit", "worktrees")), false);
  assert.equal(f.git("worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
  assert.equal(f.git("branch", "--format=%(refname:short)"), "main");
}));

test("PATH lookup refuses a Windows cmd shim and never falls back to a shell", () => fixture(async (f) => {
  f.enable();
  f.putBrief("path-probe");
  fs.writeFileSync(path.join(f.home, "codex.cmd"), "@exit /b 99\n");
  const probe = await f.cli(f.startArgs(), { extra: { WORKER_RUN_CODEX: undefined, PATH: f.home } });
  assert.equal(probe.code, 2, probe.err);
  assert.match(probe.err, process.platform === "win32" ? /only a codex\.cmd shim/ : /codex was not found on PATH/);
  assert.equal(fs.existsSync(f.runs), false);
}));

test("success passes the exact brief and argv, commits the change and records dispatch and report", () => fixture(async (f) => {
  f.enable();
  f.git("config", "status.showUntrackedFiles", "no");
  const body = f.putBrief("changed");
  const note = f.exec(process.execPath, [hook("session-note.mjs"), "--worker-note", "--platform", "codex", f.project]).trimEnd();
  const base = f.git("rev-parse", "main");
  const run = await f.start([], { mode: "change" });
  const finish = await f.wait(run.id);
  await f.join(run);
  assert.equal(finish.code, 0, finish.err);
  const result = f.result(run.id);
  const dir = f.runDir(run.id);
  const sent = `${note}\n\nDo not run git commit: the launcher commits your working tree when you end.\n\n${body}`;
  assert.equal(fs.readFileSync(path.join(dir, "brief.md"), "utf8"), sent);
  assert.deepEqual(read(path.join(dir, "call.json")), {
    prompt: sent,
    argv: ["exec", "--json", "-o", path.join(dir, "report.md"), "-m", MODEL, "-c", `model_reasoning_effort=${EFFORT}`,
      "-c", "sandbox_workspace_write.network_access=false", "--approve-for-me", "-C", run.worktree, "-"],
  });
  assert.equal(run.role, "implementer");
  assert.equal(run.branch, run.id);
  assert.equal(run.base, base);
  assert.equal(real(run.worktree), real(path.join(f.home, ".agent-pm-kit", "worktrees", path.basename(f.project), run.id)));
  assert.equal(result.status, "completed");
  assert.equal(result.exit, 0);
  assert.equal(result.session, CODEX_SESSION);
  assert.equal(result.commit_error, null);
  assert.equal(result.error, null);
  assert.equal(result.report, path.join(dir, "report.md"));
  assert.equal(result.started, run.started);
  assert.ok(Date.parse(result.ended) >= Date.parse(result.started));
  assert.equal(result.commit, f.git("-C", run.worktree, "rev-parse", "HEAD"));
  assert.equal(f.git("-C", run.worktree, "show", "-s", "--format=%s", "HEAD"), "wip(changed): headless hand-back");
  assert.equal(f.git("-C", run.worktree, "show", "HEAD:worker.txt"), "change");
  assert.equal(f.git("-C", run.worktree, "status", "--porcelain"), "");
  assert.match(fs.readFileSync(path.join(dir, "events.jsonl"), "utf8"), /^malformed event preserved$/m);
  assert.equal(finish.out.trimEnd(), `${run.id} completed commit=${result.commit.slice(0, 7)}\nStatus: stub hand-back`);
  const [dispatch, report] = rows(f.ledger);
  assert.equal(dispatch.tool, "headless");
  assert.equal(dispatch.role, "implementer");
  assert.deepEqual(dispatch.worktrees.map((item) => real(item.path)), [real(run.worktree)]);
  assert.deepEqual([dispatch, report].map((r) => [r.t, r.id, r.session]), [["dispatch", run.id, DISPATCH_SESSION], ["report", run.id, DISPATCH_SESSION]]);
  assert.equal(report.status, "completed");
  assert.deepEqual(rows(f.routing).map((r) => [r.type, r.id, r.candidate.harness]), [["dispatch", run.id, "codex"], ["report", run.id, "codex"]]);
  const before = fs.readFileSync(path.join(dir, "result.json"), "utf8");
  assert.equal((await f.cli(["stop", run.id, "--reason", "late"])).code, 0);
  assert.equal(fs.existsSync(path.join(dir, "stop.json")), false);
  assert.equal(fs.readFileSync(path.join(dir, "result.json"), "utf8"), before);
}));

test("completion requires a completed event, a clean exit and no failed event", () => fixture(async (f) => {
  f.enable();
  const cases = [
    ["clean", "completed", 0, null], ["fail", "failed", 0, "the turn failed"], ["incomplete", "failed", 0, "final stderr line"],
    ["nonzero", "failed", 7, "codex exit 7"], ["usage", "failed", 2, "error: bad argument"],
  ];
  for (const [mode, status, exit, error] of cases) {
    f.putBrief(mode);
    const run = await f.start([], { mode });
    const finish = await f.wait(run.id);
    await f.join(run);
    const result = f.result(run.id);
    assert.equal(finish.code, status === "completed" ? 0 : 1, finish.err);
    assert.equal(result.status, status);
    assert.equal(result.exit, exit);
    assert.equal(result.error, error);
    if (mode === "fail") assert.equal(f.git("-C", run.worktree, "show", `${result.commit}:worker.txt`), "fail");
    else assert.equal(result.commit, null);
  }
}));

test("hook refusal preserves the staged change and reports the last hook line", () => fixture(async (f) => {
  f.enable();
  f.putBrief("hook");
  const file = path.join(f.project, ".git", "hooks", "pre-commit");
  fs.writeFileSync(file, "#!/bin/sh\necho first >&2\necho hook-refused\nexit 1\n", { mode: 0o755 });
  const run = await f.start([], { mode: "change" });
  const finish = await f.wait(run.id);
  await f.join(run);
  const result = f.result(run.id);
  assert.equal(finish.code, 0);
  assert.match(finish.out, /^commit_error: hook-refused$/m);
  assert.equal(result.commit_error, "hook-refused");
  assert.equal(result.commit, null);
  assert.equal(f.git("-C", run.worktree, "status", "--porcelain"), "A  worker.txt");
}));

test("concurrent starts skip occupied branches, keep distinct runs, and allow network explicitly", () => fixture(async (f) => {
  f.enable();
  f.putBrief("parallel");
  f.git("branch", "parallel-1");
  const launched = await Promise.all([f.start(["--network"]), f.start()]);
  assert.deepEqual(launched.map((run) => run.id).sort(), ["parallel-2", "parallel-3"]);
  for (const [i, run] of launched.entries()) {
    assert.equal((await f.wait(run.id)).code, 0);
    await f.join(run);
    assert.equal(run.network, i === 0);
    assert.ok(read(path.join(f.runDir(run.id), "call.json")).argv.includes(`sandbox_workspace_write.network_access=${i === 0}`));
  }
}));

test("origin/HEAD selects the local default branch and falls back to its remote ref", () => fixture(async (f) => {
  f.enable();
  const pushed = f.git("rev-parse", "main");
  f.git("update-ref", "refs/remotes/origin/main", pushed);
  f.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  f.git("commit", "--allow-empty", "-m", "Local landing");
  const landed = f.git("rev-parse", "main");
  assert.notEqual(landed, pushed);

  f.putBrief("local-default");
  const local = await f.start();
  assert.equal((await f.wait(local.id)).code, 0);
  await f.join(local);
  assert.equal(local.base, landed);

  f.git("update-ref", "refs/remotes/origin/team/default", pushed);
  f.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/team/default");
  f.putBrief("remote-default");
  const remote = await f.start();
  assert.equal((await f.wait(remote.id)).code, 0);
  await f.join(remote);
  assert.equal(remote.base, pushed);
}));

test("stop cancels a running process tree, commits its changes and records cancel routing", () => fixture(async (f) => {
  f.enable();
  f.putBrief("cancel-me");
  const run = await f.start([], { mode: "hold" });
  const grandchild = await f.grandchild(run.id);
  assert.ok(pidAlive(grandchild));
  assert.equal((await f.wait(run.id, ["--timeout", "0"])).code, 3);
  const listing = await f.cli(["list"]);
  assert.match(listing.out, /^cancel-me-1 running gpt-6\.2-sol \d+s/m);
  assert.equal((await f.cli(["list"], { cwd: f.external })).out, "");
  assert.equal((await f.cli(["list", "--all"], { cwd: f.external })).out.includes(run.id), true);
  const stopped = await f.cli(["stop", run.id, "--reason", "fixture cancellation"]);
  assert.equal(stopped.code, 0, stopped.err);
  await f.join(run);
  await until(() => !pidAlive(grandchild), "cancelled grandchild");
  assert.equal((await f.wait(run.id)).code, 1);
  const result = f.result(run.id);
  assert.equal(result.status, "cancelled");
  assert.equal(result.error, "fixture cancellation");
  assert.equal(f.git("-C", run.worktree, "show", `${result.commit}:worker.txt`), "hold");
  assert.equal(rows(f.ledger).at(-1).status, "cancelled");
  assert.deepEqual(rows(f.routing).map((r) => [r.type, r.outcome ?? null]), [["dispatch", null], ["report", null], ["outcome", "abandoned"]]);
}));

test("wait recovers a killed supervisor, ends the remaining tree and writes one failed result", () => fixture(async (f) => {
  f.enable();
  f.putBrief("lost");
  const run = await f.start([], { mode: "hold" });
  const grandchild = await f.grandchild(run.id);
  process.kill(run.supervisor_pid, "SIGKILL");
  await until(() => !pidAlive(run.supervisor_pid), "killed supervisor");
  assert.match((await f.cli(["list"])).out, /^lost-1 lost /m);
  const waits = await Promise.all([f.wait(run.id), f.wait(run.id)]);
  await f.join(run);
  await until(() => !pidAlive(grandchild), "lost worker grandchild");
  assert.deepEqual(waits.map((w) => w.code), [1, 1]);
  assert.deepEqual(waits.map((w) => w.out), [waits[0].out, waits[0].out]);
  const result = f.result(run.id);
  assert.equal(result.error, "supervisor lost");
  assert.equal(result.session, CODEX_SESSION);
  assert.equal(f.git("-C", run.worktree, "show", `${result.commit}:worker.txt`), "hold");
  assert.equal(rows(f.ledger).filter((r) => r.t === "report").length, 1);
}));

test("stop finalizes when the supervisor cannot acknowledge cancellation", () => fixture(async (f) => {
  f.enable();
  f.putBrief("stop-lost");
  const run = await f.start([], { mode: "hold" });
  const grandchild = await f.grandchild(run.id);
  process.kill(run.supervisor_pid, "SIGKILL");
  await until(() => !pidAlive(run.supervisor_pid), "killed supervisor");
  const response = await f.cli(["stop", run.id]);
  assert.equal(response.code, 0, response.err);
  await f.join(run);
  await until(() => !pidAlive(grandchild), "stop fallback grandchild");
  assert.equal(f.result(run.id).status, "cancelled");
  assert.equal(rows(f.ledger).filter((r) => r.t === "report").length, 1);
}));

test("wait and stop preserve unrelated processes found at a recorded PID", () => fixture(async (f) => {
  f.enable();
  const unrelated = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${LIMIT * 2})`], {
    stdio: "ignore", windowsHide: true, detached: process.platform !== "win32",
  });
  const closed = new Promise((resolve) => unrelated.once("close", resolve));
  try {
    await once(unrelated, "spawn");
    if (process.platform !== "win32") await delay(1000); // POSIX lstart has one-second resolution.
    const cases = [
      ["wait", true, 1, "failed", /did not match this run/],
      ["stop", true, 0, "cancelled", /did not match this run/],
      ["wait", false, 1, "failed", /could not be verified/],
    ];
    for (const [command, hasIdentity, code, status, reason] of cases) {
      f.putBrief(`stale-${command}`);
      const run = await f.start([], { mode: "hold" });
      assert.ok(run.child_started);
      const grandchild = await f.grandchild(run.id);
      process.kill(run.supervisor_pid, "SIGKILL");
      await until(() => !pidAlive(run.supervisor_pid), "killed supervisor");
      killProcessTree(run.child_pid);
      await f.join(run);
      await until(() => !pidAlive(grandchild), "original worker grandchild");

      const file = path.join(f.runDir(run.id), "run.json");
      const stale = { ...run, child_pid: unrelated.pid };
      if (!hasIdentity) delete stale.child_started;
      fs.writeFileSync(file, JSON.stringify(stale));
      try {
        assert.ok(pidAlive(unrelated.pid));
        const response = await f.cli([command, run.id]);
        assert.equal(response.code, code, response.err);
        assert.ok(pidAlive(unrelated.pid));
        const result = f.result(run.id);
        assert.equal(result.status, status);
        assert.match(result.error, new RegExp(`child PID ${unrelated.pid} is still alive`));
        assert.match(result.error, reason);
      } finally { fs.writeFileSync(file, JSON.stringify(run)); }
    }
  } finally {
    if (pidAlive(unrelated.pid)) unrelated.kill("SIGKILL");
    await closed;
  }
}));

test("launcher locks keep a live owner and recover an ended owner", () => withHome(({ home }) => {
  const file = path.join(home, "run.lock");
  assert.equal(acquire(file, 0, pidAlive), true);
  fs.utimesSync(file, 0, 0); // Older than the shared age threshold.
  assert.equal(acquire(file, 0, pidAlive), false);
  assert.equal(acquire(file, 0, () => false), true);
  release(file);
}));

test("non-implementer defaults to no worktree and a spawn error still records failure", () => fixture(async (f) => {
  f.enable();
  const body = f.putBrief("research", "researcher");
  const run = await f.start(["--project", f.project], { cwd: f.external });
  assert.equal((await f.wait(run.id)).code, 0);
  await f.join(run);
  assert.equal(run.worktree, null);
  assert.equal(run.branch, null);
  assert.equal(run.base, null);
  const call = read(path.join(f.runDir(run.id), "call.json"));
  assert.ok(call.prompt.endsWith(body));
  assert.doesNotMatch(call.prompt, /the launcher commits/);
  assert.equal(real(call.argv.at(-2)), real(f.project));

  f.putBrief("spawn-error");
  const failed = await f.start(["--isolation", "none"], { extra: { WORKER_RUN_CODEX: JSON.stringify([path.join(f.home, "missing-codex")]) } });
  assert.equal((await f.wait(failed.id)).code, 1);
  await f.join(failed);
  assert.equal(f.result(failed.id).status, "failed");
  assert.match(f.result(failed.id).error, /ENOENT/);
  assert.equal(rows(f.ledger).at(-1).status, "failed");
}));

test("a failed worktree checkout is rolled back before dispatch", () => fixture(async (f) => {
  f.enable();
  f.putBrief("checkout-error");
  const hookPath = path.join(f.project, ".git", "hooks", "post-checkout");
  fs.writeFileSync(hookPath, "#!/bin/sh\necho checkout-refused >&2\nexit 1\n", { mode: 0o755 });
  const response = await f.cli(f.startArgs());
  assert.equal(response.code, 1, response.err);
  assert.match(response.err, /checkout-refused/);
  assert.equal(fs.existsSync(f.ledger), false);
  assert.deepEqual(fs.readdirSync(f.runs), []);
  assert.equal(f.git("branch", "--format=%(refname:short)"), "main");
  assert.equal(f.git("worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
}));
