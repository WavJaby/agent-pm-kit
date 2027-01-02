// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { acquire, release } from "../lib/lockfile.ts";
import { canonPath } from "../lib/paths.ts";
import { HARNESS_TABLE } from "../lib/worker-harness.ts";
import { killProcessTree } from "../lib/run-tool-core.ts";
import { PLUGIN, loadedMs, rows, withHome } from "./harness.mjs";

const ENTRY = path.join(PLUGIN, "skills", "delegation-orchestrator", "scripts", "worker_run.mjs");
const CONFIG = path.join(PLUGIN, "tools", "config.mjs");
const MODEL = "gpt-6.2-sol";
const AGY_MODEL = "gemini-4-neon";
const CLAUDE_MODEL = "claude-sonnet-5-5";
const GROK_MODEL = "grok-4.7";
const EFFORT = "high";
const DISPATCH_SESSION = "pm-session";
const CODEX_SESSION = "stub-thread";
const AGY_SESSION = "agy-conv-1";
const CLAUDE_SESSION = "claude-sess-1";
const LIMIT = loadedMs(8); // Includes a cold routing subprocess and a Git worktree checkout.
const POLL = 25;
const real = fs.realpathSync.native;
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pidAlive = (pid) => {
  if (!pid) return false;
  try {
    return process.kill(pid, 0);
  } catch (e) {
    // EPERM: ours are always signalable -> the PID now names another user's process, ours ended.
    if (e.code !== "ESRCH" && e.code !== "EPERM") throw e;
    return false;
  }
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
if (mode !== "nosession") console.log(JSON.stringify({ type: "thread.started", thread_id: "stub-thread" }));
console.log("malformed event preserved");
if (["change", "fail", "hold", "consult"].includes(mode)) fs.writeFileSync("worker.txt", mode);
if (mode === "change2") fs.writeFileSync("worker2.txt", "second");
if (mode === "private") {
  for (const [file, text] of [["docs/.agent/plan/note.md", "plan note\n"], [".agents/skills/x/SKILL.md", "skill x\n"]]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}
if (mode === "hold") {
  const child = spawn(process.execPath, ["-e", process.env.WORKER_STUB_HOLD], { stdio: "ignore", windowsHide: true });
  child.once("spawn", () => fs.writeFileSync(path.join(dir, "grandchild.pid"), String(child.pid)));
  return;
}
fs.writeFileSync(report, mode === "consult" ? "Report text\nCONSULT: A or B?\nevidence\n" : "Status: previous\nReport text\nStatus: stub hand-back\n");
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

const AGY_STUB = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const argv = process.argv.slice(2);
const mode = process.env.WORKER_STUB_MODE;
const outDir = process.env.WORKER_STUB_OUT;
const prompt = fs.readFileSync(0, "utf8");
fs.mkdirSync(outDir, { recursive: true });
fs.appendFileSync(path.join(outDir, "agy-calls.jsonl"), JSON.stringify({
  argv, prompt, cwd: process.cwd(), disableAutoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
}) + "\n");
if (mode !== "nosession") console.log(JSON.stringify({ event: "init", conversation_id: "agy-conv-1" }));
if (["change", "hold"].includes(mode)) fs.writeFileSync("worker.txt", mode);
if (mode === "change2") fs.writeFileSync("worker2.txt", "second-agy");
if (mode === "hold") {
  spawn(process.execPath, ["-e", process.env.WORKER_STUB_HOLD], { stdio: "ignore", windowsHide: true });
  return;
}
// The real stream drops BypassSandbox; only agy's transcript has it, its arguments JSON-encoded and its times without milliseconds.
if (!["nosession", "notranscript"].includes(mode)) {
  const logs = path.join(process.env.HOME, ".gemini", "antigravity-cli", "brain", "agy-conv-1", ".system_generated", "logs");
  fs.mkdirSync(logs, { recursive: true });
  const command = (CommandLine, extra) => ({ name: "run_command", args: { ...extra, CommandLine: JSON.stringify(CommandLine) } });
  const row = { step_index: 1, type: "PLANNER_RESPONSE", created_at: new Date().toISOString().replace(/\.\d+Z$/, "Z") };
  if (mode === "escalate") row.tool_calls = [command("echo safe", {}), command("curl http://example.com", { BypassSandbox: "true" })];
  fs.appendFileSync(path.join(logs, "transcript_full.jsonl"), JSON.stringify(row) + "\n");
}
if (mode === "error") {
  console.error("error: print timeout after 5s with the turn still in progress");
  console.log(JSON.stringify({ event: "result", result: { conversation_id: "agy-conv-1", status: "ERROR", response: "" } }));
  process.exitCode = 3;
} else if (mode === "denied-empty") {
  console.error('jetski: no output produced — a tool required the "write_file" permission that headless mode cannot prompt for, so it was auto-denied.');
  console.log(JSON.stringify({ event: "result", result: { conversation_id: "agy-conv-1", status: "SUCCESS", response: "" } }));
} else if (mode === "denied-partial") {
  console.error('jetski: a tool required permission so it was auto-denied.');
  console.log(JSON.stringify({ event: "result", result: { conversation_id: "agy-conv-1", status: "SUCCESS", response: "Partial work\nStatus: agy partial\n" } }));
} else {
  const conv = mode === "nosession" ? undefined : "agy-conv-1";
  console.log(JSON.stringify({ event: "result", result: { ...(conv ? { conversation_id: conv } : {}), status: "SUCCESS", response: "Agy report\nStatus: agy hand-back\n" } }));
}
`;

const CLAUDE_STUB = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const argv = process.argv.slice(2);
const mode = process.env.WORKER_STUB_MODE;
const outDir = process.env.WORKER_STUB_OUT;
const prompt = fs.readFileSync(0, "utf8");
fs.mkdirSync(outDir, { recursive: true });
const pick = (keys) => Object.fromEntries(keys.map((k) => [k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : null]));
fs.appendFileSync(path.join(outDir, "claude-calls.jsonl"), JSON.stringify({
  argv, prompt, cwd: process.cwd(),
  env: pick([
    "CLAUDECODE", "CLAUDE_EFFORT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT",
    "T3CODE_THREAD_ID", "T3CODE_EXTRA", "CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CONFIG_DIR", "AGENT_PM_KIT_WORKER",
  ]),
}) + "\n");
if (mode !== "result-session-only") {
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "claude-sess-1", model: "claude-sonnet-5-5", permissionMode: "auto" }));
}
if (mode === "self-commit") {
  fs.writeFileSync("self.txt", "committed by worker\n");
  const add = spawnSync("git", ["add", "self.txt"], { encoding: "utf8", windowsHide: true });
  if (add.status !== 0) throw new Error(add.stderr);
  const ci = spawnSync("git", ["commit", "-m", "worker own commit"], { encoding: "utf8", windowsHide: true });
  if (ci.status !== 0) throw new Error(ci.stderr);
  const head = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).stdout.trim();
  fs.writeFileSync(path.join(outDir, "self-commit.txt"), head);
}
if (mode === "no-result") {
  return;
}
if (mode === "is-error") {
  console.log(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "rate limit reached", permission_denials: [], session_id: "claude-sess-1" }));
  return;
}
if (mode === "plan-ended") {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: 403, result: "Claude Code isn't included in your plan · Upgrade to Pro to keep going: https://claude.ai/upgrade (if you just paid, try again shortly)", permission_denials: [], session_id: "claude-sess-1" }));
  return;
}
if (mode === "is-error-subtype") {
  console.log(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, result: "", permission_denials: [], session_id: "claude-sess-1" }));
  return;
}
if (mode === "empty-result") {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", permission_denials: [], session_id: "claude-sess-1" }));
  return;
}
if (mode === "denied") {
  console.log(JSON.stringify({
    type: "result", subtype: "success", is_error: false, result: "Partial\nStatus: denied\n", session_id: "claude-sess-1",
    permission_denials: [
      { tool_name: "Bash", tool_input: { command: "rm -rf /tmp/x" } },
      { tool_name: "Write", tool_input: { file_path: "/etc/hosts" } },
      { tool_name: "Custom", tool_input: { payload: "x".repeat(250) } },
    ],
  }));
  return;
}
const sid = mode === "result-session-only" ? "claude-res-only" : "claude-sess-1";
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Claude report\nStatus: claude hand-back\n", permission_denials: [], session_id: sid }));
`;

const GROK_STUB = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const argv = process.argv.slice(2);
const mode = process.env.WORKER_STUB_MODE;
const outDir = process.env.WORKER_STUB_OUT;
const prompt = fs.readFileSync(0, "utf8");
fs.mkdirSync(outDir, { recursive: true });
const pick = (keys) => Object.fromEntries(keys.map((k) => [k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : null]));
const sIdx = argv.indexOf("-s");
const rIdx = argv.indexOf("-r");
const sid = sIdx >= 0 ? argv[sIdx + 1] : rIdx >= 0 ? argv[rIdx + 1] : "grok-fallback";
fs.appendFileSync(path.join(outDir, "grok-calls.jsonl"), JSON.stringify({
  argv, prompt, cwd: process.cwd(),
  env: pick([
    "GROK_ASK_USER_QUESTION", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID",
    "ANTIGRAVITY_CONVERSATION_ID", "CURSOR_CONVERSATION_ID", "GROK_SESSION_ID",
    "T3CODE_THREAD_ID", "AGENT_PM_KIT_WORKER",
  ]),
}) + "\n");
if (mode === "hold") {
  spawn(process.execPath, ["-e", process.env.WORKER_STUB_HOLD], { stdio: "ignore", windowsHide: true });
  return;
}
if (mode === "change") fs.writeFileSync("grok.txt", "changed");
if (mode === "effort-note" || mode === "effort-note-fail") {
  console.error("warning: Grok 4.7 has no effort levels; ignoring --effort/--reasoning-effort medium");
}
if (mode === "effort-note-fail") {
  process.exitCode = 1;
  return;
}
if (mode === "refusal") {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, stopReason: "refusal", result: "cannot comply", session_id: sid }, null, 2));
  return;
}
if (mode === "max-tokens") {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, stopReason: "max_tokens", result: "", session_id: sid }));
  return;
}
if (mode === "empty-result") {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, stopReason: "end_turn", result: "   ", session_id: sid }));
  return;
}
if (mode === "denied") {
  console.error("permission required: Bash(git push origin main) was not run");
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, stopReason: "end_turn", result: "Blocked push\nStatus: grok denied\n", session_id: sid }, null, 2));
  return;
}
console.log(JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  stopReason: "end_turn",
  result: "Grok report\nStatus: grok hand-back\n",
  text: "Grok report\nStatus: grok hand-back\n",
  sessionId: sid,
  session_id: sid,
}, null, 2));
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
  const agyStub = path.join(home, "agy-stub.cjs");
  const claudeStub = path.join(home, "claude-stub.cjs");
  const grokStub = path.join(home, "grok-stub.cjs");
  const stubOut = path.join(home, "stub-out");
  const codexHome = path.join(home, ".codex");
  const brief = path.join(home, "brief.md");
  const keep = path.join(home, "keep-stubs"); // held stub processes live while it exists
  const ledger = path.join(project, "docs", ".agent", ".ledger.jsonl");
  const routing = path.join(state, "routing", "log.jsonl");
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: codexHome,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(home, "no-gitconfig"),
    CLAUDE_CODE_SESSION_ID: DISPATCH_SESSION,
    WORKER_RUN_CODEX: JSON.stringify([process.execPath, stub]),
    WORKER_RUN_AGY: JSON.stringify([process.execPath, agyStub]),
    WORKER_RUN_CLAUDE: JSON.stringify([process.execPath, claudeStub]),
    WORKER_RUN_GROK: JSON.stringify([process.execPath, grokStub]),
    WORKER_STUB_OUT: stubOut,
    WORKER_STUB_HOLD: `setInterval(() => require("node:fs").existsSync(${JSON.stringify(keep)}) || process.exit(), ${POLL}); setTimeout(() => process.exit(), ${LIMIT * 2});`,
  };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.AGENT_PM_KIT_WORKER;
  delete env.T3CODE_THREAD_ID;
  delete env.CODEX_THREAD_ID;
  delete env.ANTIGRAVITY_CONVERSATION_ID;
  delete env.CURSOR_CONVERSATION_ID;
  delete env.GROK_SESSION_ID;
  const clients = new Map();
  const cli = (args, { cwd = project, mode = "clean", extra = {}, input, entry = ENTRY } = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [entry, ...args], {
        cwd,
        env: { ...env, WORKER_STUB_MODE: mode, ...extra },
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      if (input !== undefined) child.stdin.end(input);
      clients.set(child, new Promise((joined) => child.once("close", joined)));
      let out = "",
        err = "",
        timeout = false;
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        out += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk) => {
        err += chunk;
      });
      const timer = setTimeout(() => {
        timeout = true;
        if (child.pid) killProcessTree(child.pid);
      }, LIMIT);
      child.once("error", reject);
      child.once("close", (code, signal) => {
        clients.delete(child);
        clearTimeout(timer);
        if (timeout) reject(new Error(`CLI timeout: ${args.join(" ")}\n${err}`));
        else resolve({ out, err: signal ? `${err}\nended by ${signal}` : err, code });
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
  const config = (...args) => exec(process.execPath, [CONFIG, ...args]);
  const enable = (harnesses = ["codex"]) => config("set", "worker.headless_harnesses", JSON.stringify(harnesses));
  const startArgs = (args = [], harness = "codex", model = harness === "antigravity" ? AGY_MODEL : harness === "claude-code" ? CLAUDE_MODEL : harness === "grok" ? GROK_MODEL : MODEL) => ["start", "--harness", harness, "--model", model, "--effort", EFFORT, ...args, brief];
  const runDir = (id) => path.join(runs, id);
  const manifest = (id) => read(path.join(runDir(id), "run.json"));
  const result = (id) => read(path.join(runDir(id), "result.json"));
  const start = async (args = [], options, harness = "codex") => {
    const response = await cli(startArgs(args, harness), options);
    assert.equal(response.code, 0, response.err);
    const id = response.out.trimEnd().split(" ")[0];
    const run = manifest(id);
    assert.equal(response.out.trimEnd(), `${id} ${run.worktree ?? run.project} ${runDir(id)}`);
    return run;
  };
  // finalize holds run.lock from before result.json to its last write. Not a PID check: Windows reuses a finished process's PID.
  const finalized = (id) => fs.existsSync(path.join(runDir(id), "result.json")) && !fs.existsSync(path.join(runDir(id), "run.lock"));
  const join = (run) => until(() => finalized(run.id), `${run.id} to finalize`);
  const wait = (id, args = []) => cli(["wait", id, ...args]);
  const grandchild = (id) =>
    until(() => {
      const file = path.join(runDir(id), "grandchild.pid");
      return fs.existsSync(file) && Number(fs.readFileSync(file, "utf8"));
    }, "stub grandchild pid");
  const agyCalls = () => {
    const file = path.join(stubOut, "agy-calls.jsonl");
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };
  const claudeCalls = () => {
    const file = path.join(stubOut, "claude-calls.jsonl");
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };
  const grokCalls = () => {
    const file = path.join(stubOut, "grok-calls.jsonl");
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, "utf8")
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  };

  try {
    fs.mkdirSync(project);
    fs.mkdirSync(external);
    fs.writeFileSync(stub, STUB);
    fs.writeFileSync(agyStub, AGY_STUB);
    fs.writeFileSync(claudeStub, CLAUDE_STUB);
    fs.writeFileSync(grokStub, GROK_STUB);
    fs.writeFileSync(keep, "");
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
    return await body({ home, state, codexHome, stubOut, external, project, runs, ledger, routing, cli, git, enable, config, putBrief, brief, startArgs, start, runDir, result, join, wait, grandchild, agyCalls, claudeCalls, grokCalls, run: manifest, exec });
  } finally {
    // Let in-flight starts reach their PID hand-off before inspecting the manifests. Each client has its own bound.
    await Promise.all(clients.values());
    // Never signal a recorded PID here: a finished run's PID soon names another process (a parallel test's supervisor, a console host).
    try {
      fs.rmSync(keep, { force: true });
      const ids = fs.existsSync(runs) ? fs.readdirSync(runs).filter((id) => fs.existsSync(path.join(runDir(id), "run.json"))) : [];
      // A supervisor the test killed leaves no result.json.
      await Promise.all(ids.map((id) => until(() => finalized(id) || !pidAlive(manifest(id).supervisor_pid), `${id} supervisor to exit`)));
    } finally {
      await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 10 });
    }
  }
}

test("configuration hint, invalid brief and unknown run leave no worktrees or run directories", () =>
  fixture(async (f) => {
    f.putBrief("guarded");
    const refused = await f.cli(f.startArgs());
    assert.equal(refused.code, 2, refused.err);
    assert.match(refused.err, /harness "codex" is not enabled/);
    const match = /^node (['"])(.+?)\1 set (worker\.headless_harnesses) '(.+)'$/m.exec(refused.err);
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
    assert.equal(fs.existsSync(path.join(f.project, ".worktrees")), false);
    assert.equal(f.git("worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
    assert.equal(f.git("branch", "--format=%(refname:short)"), "main");
  }));

test("harnesses prints each harness's setting and executable, or why it cannot start", () =>
  fixture(async (f) => {
    const lines = async (options) => {
      const response = await f.cli(["harnesses"], options);
      assert.equal(response.code, 0, response.err);
      return response.out.trimEnd().split(/\r?\n/);
    };
    f.enable([]);
    const off = await lines();
    assert.match(off[0], /^codex off \S/);
    assert.match(off[1], /^antigravity off \S/);
    assert.match(off[2], /^claude-code off \S/);
    assert.match(off[3], /^grok off \S/);
    assert.match(off[4], /^change: .*worker\.headless_harnesses '\["codex","antigravity","claude-code","grok"\]'$/);
    f.enable(["antigravity", "claude-code", "grok"]);
    const bin = path.join(f.home, "no-harness");
    fs.mkdirSync(bin);
    const bare = await lines({ extra: { PATH: bin, WORKER_RUN_CODEX: undefined, WORKER_RUN_CLAUDE: undefined, WORKER_RUN_GROK: undefined } });
    assert.equal(bare[0], "codex off missing: codex was not found on PATH");
    assert.match(bare[1], /^antigravity on (?!missing)/);
    assert.equal(bare[2], "claude-code on missing: claude was not found on PATH");
    assert.equal(bare[3], "grok on missing: grok was not found (tools.json, PATH, ~/.grok/bin)");
    const fakeClaude = path.join(bin, "claude-recorded");
    const fakeGrok = path.join(bin, "grok-recorded");
    fs.writeFileSync(fakeClaude, "");
    fs.writeFileSync(fakeGrok, "");
    fs.mkdirSync(f.state, { recursive: true });
    fs.writeFileSync(path.join(f.state, "tools.json"), JSON.stringify({ claude: fakeClaude, grok: fakeGrok }));
    const fromTools = await lines({ extra: { PATH: bin, WORKER_RUN_CLAUDE: undefined, WORKER_RUN_GROK: undefined } });
    assert.equal(fromTools[2], `claude-code on ${fakeClaude}`);
    assert.equal(fromTools[3], `grok on ${fakeGrok}`);
  }));

test("--from starts the worktree at another run's branch and refuses an unknown one", () =>
  fixture(async (f) => {
    f.enable();
    f.putBrief("first");
    const first = await f.start([], { mode: "change" });
    assert.equal((await f.wait(first.id)).code, 0);
    const head = f.git("rev-parse", first.branch);
    assert.notEqual(head, f.git("rev-parse", "main"));
    f.putBrief("second");
    const second = await f.start(["--from", first.branch]);
    assert.equal(second.base, head);
    assert.equal((await f.wait(second.id)).code, 0);
    for (const [args, error] of [
      [["--from", "absent"], /no local branch "absent"/],
      [["--from", first.branch, "--isolation", "none"], /--from needs --isolation worktree/],
    ]) {
      const refused = await f.cli(f.startArgs(args));
      assert.equal(refused.code, 2, refused.err);
      assert.match(refused.err, error);
    }
    await f.join(first);
    await f.join(second);
  }));

test("a continued worker's edits complete a merge left open in its worktree", () =>
  fixture(async (f) => {
    f.enable();
    f.putBrief("merge");
    const run = await f.start([], { mode: "change" });
    assert.equal((await f.wait(run.id)).code, 0);
    fs.writeFileSync(path.join(f.project, "worker.txt"), "main side");
    f.git("add", "worker.txt");
    f.git("commit", "-m", "Main side");
    assert.throws(() => f.git("-C", run.worktree, "merge", "main"));
    const resumed = await f.cli(["continue", run.id, "Resolve worker.txt"], { mode: "change" });
    assert.equal(resumed.code, 0, resumed.err);
    const finish = await f.wait(run.id);
    assert.equal(finish.code, 0, finish.err);
    assert.equal(f.git("-C", run.worktree, "rev-list", "--parents", "-1", "HEAD").split(" ").length, 3);
    assert.equal(f.git("-C", run.worktree, "show", "HEAD:worker.txt"), "change");
    await f.join(JSON.parse(fs.readFileSync(path.join(f.runs, `${run.id}.2`, "run.json"), "utf8")));
  }));

test("PATH lookup refuses a Windows cmd shim and never falls back to a shell", () =>
  fixture(async (f) => {
    f.enable();
    f.putBrief("path-probe");
    fs.writeFileSync(path.join(f.home, "codex.cmd"), "@exit /b 99\n");
    const probe = await f.cli(f.startArgs(), { extra: { WORKER_RUN_CODEX: undefined, PATH: f.home } });
    assert.equal(probe.code, 2, probe.err);
    assert.match(probe.err, process.platform === "win32" ? /only a codex\.cmd shim/ : /codex was not found on PATH/);
    assert.equal(fs.existsSync(f.runs), false);
  }));

test("success passes the exact brief and argv, commits the change and records dispatch and report", () =>
  fixture(async (f) => {
    f.enable();
    f.git("config", "status.showUntrackedFiles", "no");
    const body = f.putBrief("changed");
    const base = f.git("rev-parse", "main");
    const run = await f.start([], { mode: "change" });
    const finish = await f.wait(run.id);
    await f.join(run);
    assert.equal(finish.code, 0, finish.err);
    const result = f.result(run.id);
    const dir = f.runDir(run.id);
    // the worker note leads the brief, then the launcher's worktree note, then the brief
    const sent = fs.readFileSync(path.join(dir, "brief.md"), "utf8");
    assert.match(sent, /^Skills by path:/m);
    assert.doesNotMatch(sent, /^Intake command:/m);
    assert.ok(sent.endsWith(`\n\nDo not run git commit: the launcher commits your working tree when you end.\n\n${body}`), sent);
    assert.deepEqual(read(path.join(dir, "call.json")), {
      prompt: sent,
      argv: ["exec", "--json", "-o", path.join(dir, "report.md"), "-m", MODEL, "-c", `model_reasoning_effort=${EFFORT}`, "-c", "sandbox_workspace_write.network_access=false", "--approve-for-me", "-C", run.worktree, "-"],
    });
    assert.equal(run.role, "implementer");
    assert.equal(run.branch, run.id);
    assert.equal(run.base, base);
    assert.equal(real(run.worktree), real(path.join(f.project, ".worktrees", run.id)));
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
    assert.equal(finish.out.trimEnd(), `${run.id} completed commit=${result.commit.slice(0, 7)} escalations=unknown\nnotice: cost changed (implementer, gpt-6.2-sol): stages: not derivable (codex)\nStatus: stub hand-back`);
    const [dispatch, report] = rows(f.ledger);
    assert.equal(dispatch.tool, "headless");
    assert.equal(dispatch.role, "implementer");
    assert.deepEqual(
      dispatch.worktrees.map((item) => real(item.path)),
      [real(run.worktree)],
    );
    assert.deepEqual(
      [dispatch, report].map((r) => [r.t, r.id, r.session]),
      [
        ["dispatch", run.id, DISPATCH_SESSION],
        ["report", run.id, DISPATCH_SESSION],
      ],
    );
    assert.equal(report.status, "completed");
    assert.deepEqual(
      rows(f.routing).map((r) => [r.type, r.id, r.candidate.harness]),
      [
        ["dispatch", run.id, "codex"],
        ["report", run.id, "codex"],
      ],
    );
    const before = fs.readFileSync(path.join(dir, "result.json"), "utf8");
    assert.equal((await f.cli(["stop", run.id, "--reason", "late"])).code, 0);
    assert.equal(fs.existsSync(path.join(dir, "stop.json")), false);
    assert.equal(fs.readFileSync(path.join(dir, "result.json"), "utf8"), before);
  }));

test("completion requires a completed event, a clean exit and no failed event", () =>
  fixture(async (f) => {
    f.enable();
    const cases = [
      ["clean", "completed", 0, null],
      ["fail", "failed", 0, "the turn failed"],
      ["incomplete", "failed", 0, "final stderr line"],
      ["nonzero", "failed", 7, "codex exit 7"],
      ["usage", "failed", 2, "error: bad argument"],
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

test("hook refusal preserves the staged change and reports the last hook line", () =>
  fixture(async (f) => {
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

test("concurrent starts of one Task: one runs, one is refused; starts skip occupied branches, keep distinct runs, and allow network explicitly", () =>
  fixture(async (f) => {
    f.enable();
    f.putBrief("parallel");
    f.git("branch", "parallel-1");
    const both = await Promise.all([f.cli(f.startArgs(["--network"]), { mode: "hold" }), f.cli(f.startArgs(["--network"]), { mode: "hold" })]); // hold: a worker already done when the second start asks would let it in
    const refused = both.filter((r) => r.code !== 0);
    assert.equal(refused.length, 1);
    assert.match(refused[0].err, /Task: parallel already has a running dispatch/);
    const first = f.run(both.find((r) => r.code === 0).out.split(" ")[0]);
    assert.equal((await f.cli(["stop", first.id])).code, 0);
    await f.join(first);
    const launched = [first, await f.start()];
    assert.equal((await f.wait(launched[1].id)).code, 0);
    await f.join(launched[1]);
    assert.equal(new Set(["parallel-1", ...launched.map((run) => run.id)]).size, 3);
    for (const [i, run] of launched.entries()) {
      assert.equal(run.network, i === 0);
      assert.ok(read(path.join(f.runDir(run.id), "call.json")).argv.includes(`sandbox_workspace_write.network_access=${i === 0}`));
    }
  }));

test("start refused by worker.limit (2 PMs + 1 worker of the project) leaves no run directory or branch", () =>
  fixture(async (f) => {
    f.enable();
    f.putBrief("capped");
    f.config("set", `worker.limit.${canonPath(f.project)}`, "2");
    fs.writeFileSync(f.ledger, `${JSON.stringify({ t: "dispatch", ts: "2026-12-14T00:00:00.000Z", session: "other-pm", id: "w-1", task: "other", role: "implementer", nodes: [] })}\n`);
    const refused = await f.cli(f.startArgs());
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, /Project limit reached: worker\.limit 2, 3 in use \(2 PMs \+ 1 workers\)\. Running workers:\n- other w-1, started 2026-12-14T00:00:00\.000Z\n/);
    assert.equal(fs.existsSync(f.runDir("capped-1")), false);
    assert.equal(f.git("branch", "--list", "capped-1"), "");
  }));

test("start refuses a Task that already has a running dispatch, leaving no run directory or branch", () =>
  fixture(async (f) => {
    f.enable();
    f.putBrief("busy");
    fs.writeFileSync(f.ledger, `${JSON.stringify({ t: "dispatch", ts: "2026-12-14T00:00:00.000Z", id: "w-1", task: "busy", role: "implementer" })}\n`);
    const refused = await f.cli(f.startArgs());
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, /already has a running dispatch w-1/);
    assert.equal(fs.existsSync(f.runDir("busy-1")), false);
    assert.equal(f.git("branch", "--list", "busy-1"), "");
  }));

test("origin/HEAD selects the local default branch and falls back to its remote ref", () =>
  fixture(async (f) => {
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

test("stop cancels a running process tree, commits its changes and records cancel routing", () =>
  fixture(async (f) => {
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
    assert.deepEqual(
      rows(f.routing).map((r) => [r.type, r.outcome ?? null]),
      [
        ["dispatch", null],
        ["report", null],
        ["outcome", "abandoned"],
      ],
    );
  }));

test("wait recovers a killed supervisor, ends the remaining tree and writes one failed result", () =>
  fixture(async (f) => {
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
    assert.deepEqual(
      waits.map((w) => w.code),
      [1, 1],
    );
    assert.deepEqual(
      waits.map((w) => w.out),
      [waits[0].out, waits[0].out],
    );
    const result = f.result(run.id);
    assert.equal(result.error, "supervisor lost");
    assert.equal(result.session, CODEX_SESSION);
    assert.equal(f.git("-C", run.worktree, "show", `${result.commit}:worker.txt`), "hold");
    assert.equal(rows(f.ledger).filter((r) => r.t === "report").length, 1);
  }));

test("a recorded supervisor PID reused by an unrelated live process reads as lost", () =>
  fixture(async (f) => {
    f.enable();
    f.putBrief("pid-reuse");
    const run = await f.start([], { mode: "hold" });
    const grandchild = await f.grandchild(run.id);
    process.kill(run.supervisor_pid, "SIGKILL");
    await until(() => !pidAlive(run.supervisor_pid), "killed supervisor");
    killProcessTree(run.child_pid);
    await until(() => !pidAlive(run.child_pid), "original worker child");
    await until(() => !pidAlive(grandchild), "original worker grandchild");
    // The test process is alive and unrelated to the run; no start time it can have is "0", so the record names no process.
    const file = path.join(f.runDir(run.id), "run.json");
    fs.writeFileSync(file, JSON.stringify({ ...run, supervisor_pid: process.pid, supervisor_started: "0" }));
    assert.match((await f.cli(["list"])).out, /^pid-reuse-1 lost /m);
    const response = await f.cli(["wait", run.id]);
    assert.equal(response.code, 1, response.err);
    assert.equal(f.result(run.id).error, "supervisor lost");
    assert.ok(pidAlive(process.pid));
    await f.join(run);
  }));

test("stop finalizes when the supervisor cannot acknowledge cancellation", () =>
  fixture(async (f) => {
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

test("wait and stop preserve unrelated processes found at a recorded PID", () =>
  fixture(async (f) => {
    f.enable();
    const unrelated = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${LIMIT * 2})`], {
      stdio: "ignore",
      windowsHide: true,
      detached: process.platform !== "win32",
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
        await until(() => !pidAlive(run.child_pid), "original worker child");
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
        } finally {
          fs.writeFileSync(file, JSON.stringify(run));
        }
      }
    } finally {
      if (pidAlive(unrelated.pid)) unrelated.kill("SIGKILL");
      await closed;
    }
  }));

test("launcher locks keep a live owner and recover an ended owner", () =>
  withHome(({ home }) => {
    const file = path.join(home, "run.lock");
    assert.equal(acquire(file, 0, pidAlive), true);
    fs.utimesSync(file, 0, 0); // Older than the shared age threshold.
    assert.equal(acquire(file, 0, pidAlive), false);
    assert.equal(
      acquire(file, 0, () => false),
      true,
    );
    release(file);
  }));

test("non-implementer defaults to no worktree and a spawn error still records failure", () =>
  fixture(async (f) => {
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

test("a worker that edits only private repos hands back one commit per member; .worktreeinclude files are copied", () =>
  fixture(async (f) => {
    f.enable();
    fs.writeFileSync(path.join(f.project, ".git", "info", "exclude"), "");
    for (const [rel, text] of [
      [".gitignore", "/docs/.agent/\n/.agents/\n/secret.env\n/other.env\n"],
      [".worktreeinclude", "secret.env\nnot-ignored.txt\n"],
      ["not-ignored.txt", "x\n"],
      ["secret.env", "token\n"],
      ["other.env", "unlisted\n"],
      [".agents/AGENTS.md", "rules\n"],
      ["docs/.agent/plan/a.md", "plan\n"],
    ]) {
      fs.mkdirSync(path.dirname(path.join(f.project, rel)), { recursive: true });
      fs.writeFileSync(path.join(f.project, rel), text);
    }
    f.git("add", ".gitignore", ".worktreeinclude", "not-ignored.txt");
    f.git("commit", "-m", "ignore rules");
    const members = [".agents", "docs/.agent"];
    const base = {};
    for (const p of members) {
      const dir = path.join(f.project, p);
      for (const args of [
        ["init", "-q", "-b", "main"],
        ["config", "user.name", "Worker test"],
        ["config", "user.email", "worker@example.invalid"],
        ["config", "commit.gpgSign", "false"],
        ["add", "-A"],
        ["commit", "-q", "-m", "baseline"],
      ])
        f.exec("git", args, dir);
      base[p] = f.exec("git", ["rev-parse", "HEAD"], dir).trim();
    }
    f.putBrief("private");
    const run = await f.start([], { mode: "private" });
    const finish = await f.wait(run.id);
    await f.join(run);
    assert.equal(finish.code, 0, finish.err);
    const result = f.result(run.id);
    assert.equal(result.commit_error, null);
    assert.equal(result.commit, null); // the code worktree is unchanged
    assert.deepEqual(Object.keys(result.commits).sort(), members);
    for (const p of members) {
      const dir = path.join(run.worktree, p);
      assert.equal(result.commits[p], f.exec("git", ["rev-parse", "HEAD"], dir).trim(), p);
      assert.notEqual(result.commits[p], base[p], p);
      assert.equal(f.exec("git", ["rev-parse", "HEAD^"], dir).trim(), base[p], p);
      assert.equal(f.exec("git", ["show", "-s", "--format=%s", "HEAD"], dir).trim(), "wip(private): headless hand-back", p);
      assert.equal(f.exec("git", ["status", "--porcelain"], dir).trim(), "", p);
    }
    assert.equal(f.exec("git", ["show", `${result.commits[".agents"]}:skills/x/SKILL.md`], f.project + "/.agents"), "skill x\n");
    assert.equal(f.exec("git", ["show", `${result.commits["docs/.agent"]}:plan/note.md`], f.project + "/docs/.agent"), "plan note\n");
    assert.equal(fs.readFileSync(path.join(run.worktree, "secret.env"), "utf8"), "token\n");
    for (const rel of ["other.env"]) assert.equal(fs.existsSync(path.join(run.worktree, rel)), false, rel);
    assert.equal(f.git("-C", run.worktree, "status", "--porcelain"), "");
    assert.match(finish.out, /^private-1 completed commit=none/m);
  }));

test("a failed worktree checkout is rolled back before dispatch", () =>
  fixture(async (f) => {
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

test("antigravity start checks config hint, refuses --network, passes argv/stdin/env, writes report.md and handles errors and denials", () =>
  fixture(async (f) => {
    f.enable(["codex"]);
    f.putBrief("agy-guard");
    const refused = await f.cli(f.startArgs([], "antigravity"));
    assert.equal(refused.code, 2, refused.err);
    assert.match(refused.err, /harness "antigravity" is not enabled/);
    assert.match(refused.err, /set worker\.headless_harnesses '\["codex","antigravity"\]'/);

    f.enable(["codex", "antigravity"]);
    const netRefused = await f.cli(f.startArgs(["--network"], "antigravity"));
    assert.equal(netRefused.code, 2, netRefused.err);
    assert.match(netRefused.err, /does not support --network/);
    assert.equal(fs.existsSync(f.runs), false);
    assert.equal(fs.existsSync(f.ledger), false);
    assert.equal(f.git("worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);

    const body = f.putBrief("agy-ok");
    const run = await f.start([], { mode: "change" }, "antigravity");
    const finish = await f.wait(run.id);
    await f.join(run);
    assert.equal(finish.code, 0, finish.err);
    const result = f.result(run.id);
    const dir = f.runDir(run.id);
    const sent = `Do not run git commit: the launcher commits your working tree when you end.\n\n${body}`;
    const call = f.agyCalls()[0];
    assert.deepEqual(call.argv, ["--input-format", "text", "--output-format", "stream-json", "--model", AGY_MODEL, "--effort", EFFORT, "--sandbox", "--mode", "auto", "--settings", '{"toolPermission":"proceed-in-sandbox"}']);
    assert.equal(call.prompt, sent);
    assert.equal(real(call.cwd), real(run.worktree));
    assert.equal(call.disableAutoUpdate, "true");
    assert.equal(fs.readFileSync(path.join(dir, "report.md"), "utf8"), "Agy report\nStatus: agy hand-back\n");
    assert.equal(result.status, "completed");
    assert.equal(result.session, AGY_SESSION);
    assert.deepEqual(result.escalations, []);
    assert.deepEqual(result.denials, []);
    assert.equal(finish.out.trimEnd(), `${run.id} completed commit=${result.commit.slice(0, 7)} escalations=none\nnotice: cost agy-ok (implementer, gemini-4-neon): stages: not derivable (antigravity)\nStatus: agy hand-back`);
    assert.deepEqual(
      rows(f.routing).map((r) => [r.type, r.id, r.candidate.harness]),
      [
        ["dispatch", run.id, "antigravity"],
        ["report", run.id, "antigravity"],
      ],
    );

    f.putBrief("agy-err");
    const errRun = await f.start([], { mode: "error" }, "antigravity");
    const errWait = await f.wait(errRun.id);
    await f.join(errRun);
    assert.equal(errWait.code, 1);
    assert.equal(f.result(errRun.id).status, "failed");
    assert.match(f.result(errRun.id).error, /print timeout/);

    f.putBrief("agy-denied-empty");
    const deniedRun = await f.start([], { mode: "denied-empty" }, "antigravity");
    const deniedWait = await f.wait(deniedRun.id);
    await f.join(deniedRun);
    const deniedResult = f.result(deniedRun.id);
    assert.equal(deniedWait.code, 1);
    assert.equal(deniedResult.status, "failed");
    assert.match(deniedResult.error, /auto-denied/);
    assert.equal(deniedResult.denials.length, 1);
    assert.match(deniedWait.out, /denials=1/);
    assert.match(deniedWait.out, /^denial: .*auto-denied/m);

    f.putBrief("agy-denied-partial");
    const partialRun = await f.start([], { mode: "denied-partial" }, "antigravity");
    const partialWait = await f.wait(partialRun.id);
    await f.join(partialRun);
    const partialResult = f.result(partialRun.id);
    assert.equal(partialWait.code, 0);
    assert.equal(partialResult.status, "completed");
    assert.equal(partialResult.denials.length, 1);
    assert.match(partialWait.out, /denials=1/);
    assert.match(partialWait.out, /^denial: .*auto-denied/m);
  }));

test("answer and continue resume Codex and Antigravity chains with preserved flags, worktree, commits and ledger", () =>
  fixture(async (f) => {
    f.enable(["codex", "antigravity"]);

    // Codex chain: start -> answer (literal) -> continue (stdin via -)
    f.putBrief("chain-codex");
    const c1 = await f.start(["--network"], { mode: "consult" }, "codex");
    const asked = await f.wait(c1.id);
    assert.equal(asked.code, 0);
    assert.match(asked.out, /^CONSULT: A or B\?\r?\nevidence$/m);
    await f.join(c1);
    const commit1 = f.result(c1.id).commit;
    assert.ok(commit1);

    const ans = await f.cli(["answer", c1.id, "use option B"], { mode: "change2" });
    assert.equal(ans.code, 0, ans.err);
    const c2Id = `${c1.id}.2`;
    assert.equal(ans.out.trimEnd(), `${c2Id} ${c1.worktree} ${f.runDir(c2Id)}`);
    assert.equal((await f.wait(c1.id)).code, 0);
    const c2 = f.run(c2Id);
    await f.join(c2);
    assert.equal(c2.attempt_of, c1.id);
    assert.equal(c2.worktree, c1.worktree);
    assert.equal(c2.base, commit1);
    assert.equal(c2.network, true);
    const c2Call = read(path.join(f.runDir(c2Id), "call.json"));
    assert.equal(c2Call.prompt, "CONSULT-ANSWER: use option B");
    assert.deepEqual(c2Call.argv, ["exec", "--json", "-o", path.join(f.runDir(c2Id), "report.md"), "-m", MODEL, "-c", `model_reasoning_effort=${EFFORT}`, "-c", "sandbox_workspace_write.network_access=true", "--approve-for-me", "resume", CODEX_SESSION, "-"]);
    const commit2 = f.result(c2Id).commit;
    assert.ok(commit2 && commit2 !== commit1);
    assert.equal(f.git("-C", c1.worktree, "show", `${commit2}:worker2.txt`), "second");

    // Resume via <id>.<k> with stdin "-" and no file changes -> commit null
    const cont = await f.cli(["continue", c2Id, "-"], { mode: "clean", input: "finish up\n" });
    assert.equal(cont.code, 0, cont.err);
    const c3Id = `${c1.id}.3`;
    assert.equal(cont.out.trimEnd(), `${c3Id} ${c1.worktree} ${f.runDir(c3Id)}`);
    assert.equal((await f.wait(c3Id)).code, 0);
    const c3 = f.run(c3Id);
    await f.join(c3);
    assert.equal(c3.attempt_of, c1.id);
    assert.equal(c3.base, commit2);
    assert.equal(f.result(c3Id).commit, null);
    assert.equal(read(path.join(f.runDir(c3Id), "call.json")).prompt, "finish up\n");

    const ledgerRows = rows(f.ledger).filter((r) => r.id === c1.id);
    assert.deepEqual(
      ledgerRows.map((r) => r.t),
      ["dispatch", "consult", "report"],
    ); // a question is no report
    assert.equal(
      rows(f.ledger).some((r) => r.id === c2Id || r.id === c3Id),
      false,
    );

    // Antigravity chain: start -> continue
    f.putBrief("chain-agy");
    const a1 = await f.start([], { mode: "change" }, "antigravity");
    assert.equal((await f.wait(a1.id)).code, 0);
    await f.join(a1);
    const aCommit1 = f.result(a1.id).commit;

    const aCont = await f.cli(["continue", a1.id, "step two"], { mode: "change2" });
    assert.equal(aCont.code, 0, aCont.err);
    const a2Id = `${a1.id}.2`;
    assert.equal((await f.wait(a1.id)).code, 0);
    const a2 = f.run(a2Id);
    await f.join(a2);
    assert.equal(a2.attempt_of, a1.id);
    assert.equal(a2.base, aCommit1);
    const a2Commit = f.result(a2Id).commit;
    assert.ok(a2Commit && a2Commit !== aCommit1);
    assert.equal(f.git("-C", a1.worktree, "show", `${a2Commit}:worker2.txt`), "second-agy");
    const a2Call = f.agyCalls().at(-1);
    assert.equal(a2Call.prompt, "step two");
    assert.deepEqual(a2Call.argv, ["--input-format", "text", "--output-format", "stream-json", "--model", AGY_MODEL, "--effort", EFFORT, "--sandbox", "--mode", "auto", "--settings", '{"toolPermission":"proceed-in-sandbox"}', "--conversation", AGY_SESSION]);
  }));

test("resume refuses unknown id, running attempt, missing session, removed worktree and concurrent second resume", () =>
  fixture(async (f) => {
    f.enable(["codex"]);

    assert.equal((await f.cli(["continue", "missing-1", "hi"])).code, 2);

    // Running attempt refused
    f.putBrief("still-running");
    const running = await f.start([], { mode: "hold" });
    await f.grandchild(running.id);
    const whileRunning = await f.cli(["continue", running.id, "too soon"]);
    assert.equal(whileRunning.code, 2, whileRunning.err);
    assert.match(whileRunning.err, /still running/);
    assert.equal((await f.cli(["stop", running.id])).code, 0);
    await f.join(running);

    // Missing session refused
    f.putBrief("no-session");
    const noSess = await f.start([], { mode: "nosession" });
    assert.equal((await f.wait(noSess.id)).code, 0);
    await f.join(noSess);
    const noSessRes = await f.cli(["continue", noSess.id, "retry"]);
    assert.equal(noSessRes.code, 2, noSessRes.err);
    assert.match(noSessRes.err, /no session id/);

    // Removed worktree refused
    f.putBrief("gone-wt");
    const gone = await f.start([], { mode: "clean" });
    assert.equal((await f.wait(gone.id)).code, 0);
    await f.join(gone);
    f.git("worktree", "remove", "--force", "--force", gone.worktree); // a set is locked: two forces
    const goneRes = await f.cli(["continue", gone.id, "after remove"]);
    assert.equal(goneRes.code, 2, goneRes.err);
    assert.match(goneRes.err, /worktree is gone/);

    // Harness removed from worker.headless_harnesses after start -> continue refused with nothing created
    f.putBrief("revoked");
    const revoked = await f.start([], { mode: "clean" });
    assert.equal((await f.wait(revoked.id)).code, 0);
    await f.join(revoked);
    f.config("set", "worker.headless_harnesses", "[]");
    const revRes = await f.cli(["continue", revoked.id, "after revoke"]);
    assert.equal(revRes.code, 2, revRes.err);
    assert.match(revRes.err, /harness "codex" is not enabled/);
    assert.match(revRes.err, /set worker\.headless_harnesses '\["codex"\]'/);
    assert.equal(fs.existsSync(f.runDir(`${revoked.id}.2`)), false);
    f.enable(["codex"]);

    // Supervisor dies at once during resume -> attempt 2 kept as failed (session null), later continue uses attempt 1's session
    f.putBrief("sup-die");
    const dieBase = await f.start([], { mode: "clean" });
    assert.equal((await f.wait(dieBase.id)).code, 0);
    await f.join(dieBase);
    const badEntry = path.join(f.home, "fail-supervise.mjs");
    const entryUrl = pathToFileURL(ENTRY).href;
    fs.writeFileSync(badEntry, `if (process.argv[2] === "supervise") process.exit(1);\n` + "await imp" + `ort(${JSON.stringify(entryUrl)});\n`);
    const failedResume = await f.cli(["continue", dieBase.id, "die now"], { entry: badEntry });
    assert.equal(failedResume.code, 1, failedResume.err);
    const failedDir = f.runDir(`${dieBase.id}.2`);
    assert.equal(fs.existsSync(failedDir), true);
    assert.equal(f.result(`${dieBase.id}.2`).status, "failed");
    assert.equal(f.result(`${dieBase.id}.2`).session, null);
    const recovered = await f.cli(["continue", dieBase.id, "recover now"], { mode: "change2" });
    assert.equal(recovered.code, 0, recovered.err);
    const recId = `${dieBase.id}.3`;
    assert.equal((await f.wait(dieBase.id)).code, 0);
    await f.join(f.run(recId));
    assert.equal(f.result(recId).status, "completed");
    assert.equal(read(path.join(f.runDir(recId), "call.json")).argv.at(-2), CODEX_SESSION);

    // Concurrent resumes: one wins, the other is refused
    f.putBrief("race");
    const raced = await f.start([], { mode: "clean" });
    assert.equal((await f.wait(raced.id)).code, 0);
    await f.join(raced);
    const [r1, r2] = await Promise.all([f.cli(["continue", raced.id, "one"], { mode: "hold" }), f.cli(["continue", raced.id, "two"], { mode: "hold" })]);
    assert.deepEqual([r1.code, r2.code].sort(), [0, 2]);
    assert.equal((await f.cli(["stop", raced.id])).code, 0);
    await f.join(f.run(`${raced.id}.2`));
  }));

test("wait, stop and list act on chains and individual attempts", () =>
  fixture(async (f) => {
    f.enable(["codex"]);
    f.putBrief("chain-ops");
    const r1 = await f.start([], { mode: "clean" });
    assert.equal((await f.wait(r1.id)).code, 0);
    await f.join(r1);

    const cont = await f.cli(["continue", r1.id, "hold now"], { mode: "hold" });
    assert.equal(cont.code, 0, cont.err);
    const r2Id = `${r1.id}.2`;
    const grand = await f.grandchild(r2Id);
    assert.ok(pidAlive(grand));

    // wait on chain id sees running attempt 2 -> timeout 0 returns 3; wait on r1.id itself? r1.id is chain id, so latest is r2
    assert.equal((await f.wait(r1.id, ["--timeout", "0"])).code, 3);
    const listing = await f.cli(["list"]);
    assert.match(listing.out, new RegExp(`^${r1.id} completed `, "m"));
    assert.match(listing.out, new RegExp(`^${r2Id.replace(".", "\\.")} running `, "m"));

    // stop on chain id stops latest attempt (r2)
    assert.equal((await f.cli(["stop", r1.id, "--reason", "stop latest"])).code, 0);
    await f.join(f.run(r2Id));
    await until(() => !pidAlive(grand), "chain attempt grandchild");
    assert.equal(f.result(r2Id).status, "cancelled");
    assert.equal(f.result(r1.id).status, "completed");
  }));

test("escalations read Codex rollouts (listed, none, unknown, timestamp cutoff) and Antigravity transcripts", () =>
  fixture(async (f) => {
    f.enable(["codex", "antigravity"]);

    // Codex: unknown when no rollout exists
    f.putBrief("esc-unknown");
    const unk = await f.start([], { mode: "clean" });
    const unkWait = await f.wait(unk.id);
    await f.join(unk);
    assert.equal(f.result(unk.id).escalations, null);
    assert.match(unkWait.out, /escalations=unknown/);

    // Codex: empty rollout -> none
    const sessDir = path.join(f.codexHome, "sessions", "2026", "12", "11");
    fs.mkdirSync(sessDir, { recursive: true });
    const rollout = path.join(sessDir, `rollout-2026-12-11T00-00-00-${CODEX_SESSION}.jsonl`);
    fs.writeFileSync(rollout, JSON.stringify({ timestamp: "2026-12-11T00:00:01Z", type: "session_meta" }) + "\n");
    f.putBrief("esc-none");
    const noneRun = await f.start([], { mode: "clean" });
    const noneWait = await f.wait(noneRun.id);
    await f.join(noneRun);
    assert.deepEqual(f.result(noneRun.id).escalations, []);
    assert.match(noneWait.out, /escalations=none/);

    // Codex: rollout with multi-call JS input (plain first, two escalated after), backtick template, shorthand fallback
    const future1 = new Date(Date.now() + 60_000).toISOString();
    const past = "2020-01-01T00:00:00.000Z";
    const multiCall = ["tools.exec_command({ cmd: 'echo plain' });", "tools.exec_command({ cmd: 'curl http://example.com', sandbox_permissions: 'require_escalated' });", "tools.exec_command({ cmd: `git status`, sandbox_permissions: `require_escalated` });"].join("\n");
    const shorthandCall = "tools.exec_command({ cmd, sandbox_permissions: 'require_escalated' });";
    const interpCall = "tools.exec_command({ cmd: `echo ${target}`, sandbox_permissions: 'require_escalated' });";
    fs.writeFileSync(
      rollout,
      [
        JSON.stringify({ timestamp: past, type: "response_item", payload: { type: "custom_tool_call", input: JSON.stringify({ cmd: "old-cmd", sandbox_permissions: "require_escalated" }) } }),
        JSON.stringify({ timestamp: future1, type: "response_item", payload: { type: "custom_tool_call", input: multiCall } }),
        JSON.stringify({ timestamp: future1, type: "response_item", payload: { type: "custom_tool_call", input: shorthandCall } }),
        JSON.stringify({ timestamp: future1, type: "response_item", payload: { type: "custom_tool_call", input: interpCall } }),
        JSON.stringify({ timestamp: future1, type: "response_item", payload: { type: "custom_tool_call", input: JSON.stringify({ cmd: "safe-cmd" }) } }),
      ].join("\n") + "\n",
    );
    f.putBrief("esc-codex");
    const esc1 = await f.start([], { mode: "clean" });
    const esc1Wait = await f.wait(esc1.id);
    await f.join(esc1);
    assert.deepEqual(f.result(esc1.id).escalations, ["curl http://example.com", "git status", "exec_command({ cmd, sandbox_permissions: 'require_escalated' });", "exec_command({ cmd: `echo ${target}`, sandbox_permissions: 'require_escalated' });"]);
    assert.match(esc1Wait.out, /escalations=4/);
    assert.match(esc1Wait.out, /^escalation: curl http:\/\/example\.com$/m);
    assert.match(esc1Wait.out, /^escalation: git status$/m);

    // Rewrite rollout timestamps to before attempt 2 starts -> attempt 2 sees 0 escalations
    const before2 = new Date(Date.now() - 5000).toISOString();
    fs.writeFileSync(
      rollout,
      JSON.stringify({
        timestamp: before2,
        type: "response_item",
        payload: { type: "custom_tool_call", input: JSON.stringify({ cmd: "attempt-1-only", sandbox_permissions: "require_escalated" }) },
      }) + "\n",
    );
    assert.equal((await f.cli(["continue", esc1.id, "second turn"], { mode: "clean" })).code, 0);
    const esc2Wait = await f.wait(esc1.id);
    await f.join(f.run(`${esc1.id}.2`));
    assert.deepEqual(f.result(`${esc1.id}.2`).escalations, []);
    assert.match(esc2Wait.out, /escalations=none/);

    // Antigravity: unknown without its transcript; an earlier attempt's escalation is not counted again
    f.putBrief("esc-agy-unknown");
    const a0 = await f.start([], { mode: "notranscript" }, "antigravity");
    assert.match((await f.wait(a0.id)).out, /escalations=unknown/);
    await f.join(a0);
    f.putBrief("esc-agy");
    const a1 = await f.start([], { mode: "escalate" }, "antigravity");
    const a1Wait = await f.wait(a1.id);
    await f.join(a1);
    assert.deepEqual(f.result(a1.id).escalations, ["curl http://example.com"]);
    assert.match(a1Wait.out, /escalations=1/);
    assert.match(a1Wait.out, /^escalation: curl http:\/\/example\.com$/m);

    await delay(1000); // transcript times are whole seconds
    assert.equal((await f.cli(["continue", a1.id, "clean second"], { mode: "clean" })).code, 0);
    const a2Wait = await f.wait(a1.id);
    await f.join(f.run(`${a1.id}.2`));
    assert.deepEqual(f.result(`${a1.id}.2`).escalations, []);
    assert.match(a2Wait.out, /escalations=none/);
  }));

test("every harness env drops all PM session vars, T3CODE_* and inherited AGENT_PM_KIT_WORKER and sets the run's own", () => {
  const pm = {
    T3CODE_THREAD_ID: "mcp:pm-thread",
    T3CODE_EXTRA: "drop-me",
    AGENT_PM_KIT_WORKER: "pm-run",
    CLAUDE_CODE_SESSION_ID: "claude-pm",
    CODEX_THREAD_ID: "codex-pm",
    ANTIGRAVITY_CONVERSATION_ID: "agy-pm",
    CURSOR_CONVERSATION_ID: "cursor-pm",
    GROK_SESSION_ID: "grok-pm",
    KEEP_ME: "kept",
  };
  const saved = Object.fromEntries(Object.keys(pm).map((k) => [k, process.env[k]]));
  Object.assign(process.env, pm);
  try {
    for (const [name, spec] of Object.entries(HARNESS_TABLE)) {
      const env = spec.env({ id: "run-42", account: null });
      assert.deepEqual(
        Object.keys(env).filter((k) => k.toUpperCase().startsWith("T3CODE_")),
        [],
        name,
      );
      for (const key of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID", "CURSOR_CONVERSATION_ID", "GROK_SESSION_ID"]) {
        assert.equal(env[key], undefined, `${name} kept ${key}`);
      }
      assert.equal(env.AGENT_PM_KIT_WORKER, "run-42", name);
      assert.equal(env.KEEP_ME, "kept", name);
    }
    assert.equal(HARNESS_TABLE.antigravity.env({ id: "run-42", account: null }).AGY_CLI_DISABLE_AUTO_UPDATE, "true");
    assert.equal(HARNESS_TABLE.grok.env({ id: "run-42", account: null }).GROK_ASK_USER_QUESTION, "0");
  } finally {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
});

test("claude-code: argv, child env, unchanged brief, account lookup, resume, routing, self-commit and outcomes", () =>
  fixture(async (f) => {
    f.enable(["codex", "antigravity", "claude-code"]);
    const acctKey = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 12);
    const defaultDir = path.join(f.home, ".claude");
    const workDir = path.join(f.home, ".claude-work");
    fs.mkdirSync(defaultDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(f.home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "uuid-default" } }));
    fs.writeFileSync(path.join(workDir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "uuid-work" } }));
    const workAcct = acctKey("uuid-work");
    const defaultAcct = acctKey("uuid-default");

    const rawBrief = f.putBrief("cc-work");
    // Validation: missing, unknown, misplaced --account and --network
    for (const [args, harness, pattern] of [
      [[], "claude-code", /--account is required.*default.*work/],
      [["--account", "nope"], "claude-code", /unknown account "nope".*default.*work/],
      [["--account", "work"], "codex", /--account is not valid/],
      [["--account", "work"], "antigravity", /--account is not valid/],
      [["--account", "work", "--network"], "claude-code", /does not support --network/],
    ]) {
      const refused = await f.cli(f.startArgs(args, harness));
      assert.equal(refused.code, 2, `${harness} ${args.join(" ")}: ${refused.err}`);
      assert.match(refused.err, pattern);
    }

    // Named account: start, exact argv, stripped PM env + kept user env + CLAUDE_CONFIG_DIR + AGENT_PM_KIT_WORKER, unchanged brief, routing row
    const extraEnv = {
      CLAUDECODE: "1",
      CLAUDE_EFFORT: "low",
      CLAUDE_CODE_ENTRYPOINT: "sdk-ts",
      T3CODE_THREAD_ID: "thread:pm",
      T3CODE_EXTRA: "drop-me",
      CLAUDE_CODE_GIT_BASH_PATH: "C:\\git\\bash.exe",
      CLAUDE_CONFIG_DIR: path.join(f.home, ".claude-parent"),
    };
    const r1 = await f.start(["--account", "work"], { mode: "clean", extra: extraEnv }, "claude-code");
    assert.deepEqual(r1.account, { name: "work", cfg: workDir, acct: workAcct });
    const w1 = await f.wait(r1.id);
    assert.equal(w1.code, 0, w1.out + w1.err);
    await f.join(r1);
    assert.equal(f.result(r1.id).status, "completed");
    assert.equal(f.result(r1.id).session, CLAUDE_SESSION);
    assert.deepEqual(f.result(r1.id).escalations, []);
    assert.match(w1.out, /escalations=none/);
    assert.match(w1.out, /^Status: claude hand-back$/m);

    const call1 = f.claudeCalls()[0];
    assert.deepEqual(call1.argv, ["-p", "--model", CLAUDE_MODEL, "--effort", EFFORT, "--permission-mode", "auto", "--permission-prompts", "none", "--output-format", "stream-json", "--verbose"]);
    assert.equal(call1.prompt, rawBrief);
    assert.equal(call1.env.CLAUDECODE, null);
    assert.equal(call1.env.CLAUDE_EFFORT, null);
    assert.equal(call1.env.CLAUDE_CODE_SESSION_ID, null);
    assert.equal(call1.env.CLAUDE_CODE_ENTRYPOINT, null);
    assert.equal(call1.env.T3CODE_THREAD_ID, null);
    assert.equal(call1.env.T3CODE_EXTRA, null);
    assert.equal(call1.env.CLAUDE_CODE_GIT_BASH_PATH, "C:\\git\\bash.exe");
    assert.equal(call1.env.CLAUDE_CONFIG_DIR, workDir);
    assert.equal(call1.env.AGENT_PM_KIT_WORKER, r1.id);

    // Routing row: harness claude-code, effort from --effort, budget = account's acct without accounts.json t3_provider
    const routed1 = rows(f.routing).find((r) => r.type === "dispatch" && r.id === r1.id);
    assert.deepEqual(routed1.candidate, { model: "sonnet", effort: EFFORT, harness: "claude-code", budget: workAcct });

    // Resume keeps the account, passes --resume <session>, updates AGENT_PM_KIT_WORKER to attempt id
    const cont = await f.cli(["continue", r1.id, "follow up"], { mode: "clean", extra: extraEnv });
    assert.equal(cont.code, 0, cont.err);
    const r1bId = `${r1.id}.2`;
    assert.equal((await f.wait(r1.id)).code, 0);
    await f.join(f.run(r1bId));
    assert.deepEqual(f.run(r1bId).account, { name: "work", cfg: workDir, acct: workAcct });
    const call2 = f.claudeCalls()[1];
    assert.deepEqual(call2.argv, ["-p", "--model", CLAUDE_MODEL, "--effort", EFFORT, "--permission-mode", "auto", "--permission-prompts", "none", "--output-format", "stream-json", "--verbose", "--resume", CLAUDE_SESSION]);
    assert.equal(call2.prompt, "follow up");
    assert.equal(call2.env.CLAUDE_CONFIG_DIR, workDir);
    assert.equal(call2.env.AGENT_PM_KIT_WORKER, r1bId);

    // Default account: CLAUDE_CONFIG_DIR removed even when launcher had it set; worker self-commit returns worker's own HEAD
    f.putBrief("cc-default");
    const r2 = await f.start(["--account", "default"], { mode: "self-commit", extra: extraEnv }, "claude-code");
    assert.deepEqual(r2.account, { name: "default", cfg: null, acct: defaultAcct });
    const w2 = await f.wait(r2.id);
    assert.equal(w2.code, 0, w2.out + w2.err);
    await f.join(r2);
    const selfCommit = fs.readFileSync(path.join(f.stubOut, "self-commit.txt"), "utf8").trim();
    assert.equal(f.result(r2.id).commit, selfCommit);
    assert.equal(f.git("-C", r2.worktree, "log", "-1", "--format=%s"), "worker own commit");
    const call3 = f.claudeCalls()[2];
    assert.equal(call3.env.CLAUDE_CONFIG_DIR, null);
    assert.equal(call3.env.AGENT_PM_KIT_WORKER, r2.id);

    // Outcomes: is_error (with text and with subtype fallback), no result event, empty result, permission_denials, session from result
    f.putBrief("cc-err");
    const rErr = await f.start(["--account", "work"], { mode: "is-error" }, "claude-code");
    assert.equal((await f.wait(rErr.id)).code, 1);
    await f.join(rErr);
    assert.equal(f.result(rErr.id).status, "failed");
    assert.equal(f.result(rErr.id).error, "rate limit reached");
    assert.equal(f.result(rErr.id).notice, "cost cc-err (implementer, claude-sonnet-5-5): stages: not derivable (claude, no transcript here)"); // no billing notice
    const workPolicy = () => JSON.parse(fs.existsSync(path.join(f.state, "accounts.json")) ? fs.readFileSync(path.join(f.state, "accounts.json"), "utf8") : "{}").accounts?.[workAcct]?.policy;
    assert.equal(workPolicy(), undefined);

    // A billing error stops the account the worker ran on; the PM reads it where it reads the result
    f.putBrief("cc-plan");
    const rPlan = await f.start(["--account", "work"], { mode: "plan-ended" }, "claude-code");
    const wPlan = await f.wait(rPlan.id);
    assert.equal(wPlan.code, 1);
    assert.match(wPlan.out, new RegExp(`^notice: Worker cc-plan failed on a billing error: .* Account work \\(${workAcct}\\) is now on policy stop`, "m"));
    await f.join(rPlan);
    assert.equal(workPolicy(), "stop");
    assert.match(rows(f.ledger).find((r) => r.t === "report" && r.id === rPlan.id).reason, /isn't included in your plan/);

    f.putBrief("cc-err-sub");
    const rErrSub = await f.start(["--account", "work"], { mode: "is-error-subtype" }, "claude-code");
    assert.equal((await f.wait(rErrSub.id)).code, 1);
    await f.join(rErrSub);
    assert.equal(f.result(rErrSub.id).status, "failed");
    assert.equal(f.result(rErrSub.id).error, "error_max_turns");

    f.putBrief("cc-nores");
    const rNoRes = await f.start(["--account", "work"], { mode: "no-result" }, "claude-code");
    assert.equal((await f.wait(rNoRes.id)).code, 1);
    await f.join(rNoRes);
    assert.equal(f.result(rNoRes.id).status, "failed");
    assert.equal(f.result(rNoRes.id).error, "missing result event");

    f.putBrief("cc-empty");
    const rEmpty = await f.start(["--account", "work"], { mode: "empty-result" }, "claude-code");
    assert.equal((await f.wait(rEmpty.id)).code, 1);
    await f.join(rEmpty);
    assert.equal(f.result(rEmpty.id).status, "failed");
    assert.equal(f.result(rEmpty.id).error, "empty result");

    f.putBrief("cc-denied");
    const rDen = await f.start(["--account", "work"], { mode: "denied" }, "claude-code");
    const wDen = await f.wait(rDen.id);
    assert.equal(wDen.code, 0, wDen.out + wDen.err);
    await f.join(rDen);
    assert.match(wDen.out, /denials=3/);
    assert.match(wDen.out, /^denial: Bash: rm -rf \/tmp\/x$/m);
    assert.match(wDen.out, /^denial: Write: \/etc\/hosts$/m);
    const customDenial = f.result(rDen.id).denials[2];
    assert.ok(customDenial.startsWith("Custom: ") && customDenial.length === "Custom: ".length + 200, customDenial);

    f.putBrief("cc-res-sess");
    const rResSess = await f.start(["--account", "work"], { mode: "result-session-only" }, "claude-code");
    assert.equal((await f.wait(rResSess.id)).code, 0);
    await f.join(rResSess);
    assert.equal(f.result(rResSess.id).session, "claude-res-only");
  }));

test("dispatch_session falls back to ANTIGRAVITY_CONVERSATION_ID when CLAUDE_CODE_SESSION_ID is unset", () =>
  fixture(async (f) => {
    await f.enable();
    const agyPmSession = "11111111-1111-4111-8111-111111111111";
    const agyEnv = { CLAUDE_CODE_SESSION_ID: "", ANTIGRAVITY_CONVERSATION_ID: agyPmSession };
    f.putBrief("agy-pm-dispatch");
    const r1 = await f.start([], { mode: "clean", extra: agyEnv });
    assert.equal(r1.dispatch_session, agyPmSession);
    assert.equal((await f.wait(r1.id)).code, 0);
    await f.join(r1);
    const dispatchRow = rows(f.ledger).find((r) => r.t === "dispatch" && r.id === r1.id);
    assert.equal(dispatchRow.session, agyPmSession);

    const cont = await f.cli(["continue", r1.id, "follow up"], { mode: "clean", extra: agyEnv });
    assert.equal(cont.code, 0, cont.err);
    assert.equal((await f.wait(r1.id)).code, 0);
    const r2 = f.run(`${r1.id}.2`);
    await f.join(r2);
    assert.equal(r2.dispatch_session, agyPmSession);
  }));

test("grok: start/resume argv, pre-generated session id (also killed), note + rules prefix, env, and outcomes", () =>
  fixture(async (f) => {
    f.enable(["grok"]);
    // Simulate T3 grok setup recorded as imported (writes no rule file): headless grok must still inject shared + worker rules.
    fs.mkdirSync(f.state, { recursive: true });
    fs.writeFileSync(path.join(f.state, "setup.json"), JSON.stringify({ platforms: { grok: { choice: "import" } } }));
    // Private project rules in .agents/ must also be injected for headless grok.
    fs.mkdirSync(path.join(f.project, ".agents"), { recursive: true });
    fs.writeFileSync(path.join(f.project, ".agents", "AGENTS.md"), "Private grok project rule.\n");
    fs.writeFileSync(path.join(f.project, ".git", "info", "exclude"), "/docs/\n/.agents/\n");

    const rawBrief = f.putBrief("grok-work");
    for (const [args, pattern] of [
      [["--network"], /does not support --network/],
      [["--account", "work"], /--account is not valid/],
    ]) {
      const refused = await f.cli(f.startArgs(args, "grok"));
      assert.equal(refused.code, 2, refused.err);
      assert.match(refused.err, pattern);
    }

    const extraEnv = {
      CLAUDE_CODE_SESSION_ID: "claude-pm",
      CODEX_THREAD_ID: "codex-pm",
      ANTIGRAVITY_CONVERSATION_ID: "agy-pm",
      CURSOR_CONVERSATION_ID: "cursor-pm",
      GROK_SESSION_ID: "grok-pm",
      T3CODE_THREAD_ID: "thread:pm",
    };
    const r1 = await f.start(["--isolation", "none"], { mode: "effort-note", extra: extraEnv }, "grok");
    assert.match(r1.session, /^[0-9a-f-]{36}$/i);
    const w1 = await f.wait(r1.id);
    assert.equal(w1.code, 0, w1.out + w1.err);
    await f.join(r1);
    assert.equal(f.result(r1.id).status, "completed");
    assert.equal(f.result(r1.id).session, r1.session);
    assert.deepEqual(f.result(r1.id).escalations, []);
    assert.match(w1.out, /^Status: grok hand-back$/m);

    const call1 = f.grokCalls()[0];
    assert.deepEqual(call1.argv, ["-p", "-", "--cwd", f.project, "--trust", "-m", GROK_MODEL, "--effort", EFFORT, "-s", r1.session, "--always-approve", "--deny", "Bash(git push*)", "--no-subagents", "--no-memory", "--no-auto-update", "--output-format", "json"]);
    assert.match(call1.prompt, /^Skills by path:/m);
    assert.match(call1.prompt, /^Worker rules:/m);
    assert.match(call1.prompt, /^# Worker$/m);
    assert.match(call1.prompt, /^# Roles$/m); // shared rule included despite platforms.grok.choice = import
    assert.match(call1.prompt, /Private grok project rule\./);
    assert.ok(call1.prompt.endsWith(`\n\n${rawBrief}`), call1.prompt);
    assert.equal(call1.env.GROK_ASK_USER_QUESTION, "0");
    assert.equal(call1.env.AGENT_PM_KIT_WORKER, r1.id);
    for (const k of ["CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID", "CURSOR_CONVERSATION_ID", "GROK_SESSION_ID", "T3CODE_THREAD_ID"]) {
      assert.equal(call1.env[k], null, `grok kept ${k}`);
    }

    // Resume passes -r <session> instead of -s
    const cont = await f.cli(["continue", r1.id, "second turn"], { mode: "clean" });
    assert.equal(cont.code, 0, cont.err);
    assert.equal((await f.wait(r1.id)).code, 0);
    await f.join(f.run(`${r1.id}.2`));
    const call2 = f.grokCalls()[1];
    assert.deepEqual(call2.argv, ["-p", "-", "--cwd", f.project, "--trust", "-m", GROK_MODEL, "--effort", EFFORT, "-r", r1.session, "--always-approve", "--deny", "Bash(git push*)", "--no-subagents", "--no-memory", "--no-auto-update", "--output-format", "json"]);
    assert.equal(call2.prompt, "second turn");

    // Killed run keeps our pre-generated session id so continue can resume it
    f.putBrief("grok-kill");
    const rKill = await f.start(["--isolation", "none"], { mode: "hold" }, "grok");
    assert.match(rKill.session, /^[0-9a-f-]{36}$/i);
    assert.equal((await f.cli(["stop", rKill.id, "--reason", "killed early"])).code, 0);
    await f.join(rKill);
    assert.equal(f.result(rKill.id).status, "cancelled");
    assert.equal(f.result(rKill.id).session, rKill.session);
    assert.equal((await f.cli(["continue", rKill.id, "resume killed"], { mode: "clean" })).code, 0);
    assert.equal((await f.wait(rKill.id)).code, 0);
    await f.join(f.run(`${rKill.id}.2`));
    const callKillResume = f.grokCalls().at(-1);
    assert.equal(callKillResume.argv[callKillResume.argv.indexOf("-r") + 1], rKill.session);

    // Outcomes: refusal + max_tokens (exit 0 -> failed naming stopReason), empty result, denial line, effort note not taken as failure cause
    f.putBrief("grok-refusal");
    const rRef = await f.start(["--isolation", "none"], { mode: "refusal" }, "grok");
    assert.equal((await f.wait(rRef.id)).code, 1);
    await f.join(rRef);
    assert.equal(f.result(rRef.id).status, "failed");
    assert.match(f.result(rRef.id).error, /stopReason refusal/);

    f.putBrief("grok-tokens");
    const rTok = await f.start(["--isolation", "none"], { mode: "max-tokens" }, "grok");
    assert.equal((await f.wait(rTok.id)).code, 1);
    await f.join(rTok);
    assert.equal(f.result(rTok.id).status, "failed");
    assert.match(f.result(rTok.id).error, /stopReason max_tokens/);

    f.putBrief("grok-empty");
    const rEmp = await f.start(["--isolation", "none"], { mode: "empty-result" }, "grok");
    assert.equal((await f.wait(rEmp.id)).code, 1);
    await f.join(rEmp);
    assert.equal(f.result(rEmp.id).status, "failed");
    assert.equal(f.result(rEmp.id).error, "empty result");

    f.putBrief("grok-denied");
    const rDen = await f.start(["--isolation", "none"], { mode: "denied" }, "grok");
    const wDen = await f.wait(rDen.id);
    assert.equal(wDen.code, 0, wDen.out + wDen.err);
    await f.join(rDen);
    assert.deepEqual(f.result(rDen.id).denials, ["permission required: Bash(git push origin main) was not run"]);
    assert.match(wDen.out, /denials=1/);
    assert.match(wDen.out, /^denial: permission required: Bash\(git push origin main\) was not run$/m);

    f.putBrief("grok-note-fail");
    const rNote = await f.start(["--isolation", "none"], { mode: "effort-note-fail" }, "grok");
    assert.equal((await f.wait(rNote.id)).code, 1);
    await f.join(rNote);
    assert.equal(f.result(rNote.id).status, "failed");
    assert.equal(f.result(rNote.id).error, "grok exit 1"); // effort note on stderr is not taken as the failure cause
  }));
