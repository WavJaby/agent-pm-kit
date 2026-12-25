// SPDX-License-Identifier: MIT
// Temp home + git repositories for black-box tests of the docs tools. Async where harness.mjs withHome is sync: the cases of one file run at the same time.
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { AMBIENT, hook, loadedMs } from "./harness.mjs";
import { tool } from "./tool.mjs";

export const PRIVATE = "docs/.agent";
export const NOTES = `${PRIVATE}/hidden-note`;
// Slowest test alone 17 s (a shell hook ending in exit, 2026-12-25, Windows 11, 20 cpus); ends a hang, no performance gate.
const LIMIT = loadedMs(17);
// A session variable or a hook's git variables would redirect the tools under test.
const DROPPED = [...AMBIENT, "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"];
// uv keeps its cache and Pythons under the home on POSIX: a temp home would fetch the grammars again in every test.
const uvDir = (...args) => spawnSync("uv", args, { encoding: "utf8" }).stdout?.trim();
const UV = Object.fromEntries([["UV_CACHE_DIR", uvDir("cache", "dir")], ["UV_PYTHON_INSTALL_DIR", uvDir("python", "dir")]].filter(([, dir]) => dir));

const lf = (s) => s.replaceAll("\r\n", "\n");

/** Runs fn in a temp home; every path helper is relative to it. forced: the tools --impl applies to (default all); the others run as shipped. */
export async function withRepos(fn, { forced } = {}) {
  const words = (name, command) => tool(name, { command, ...(forced && !forced.includes(name) ? { impl: null } : {}) });
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "repos-")));
  const env = {
    ...process.env, ...UV, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  for (const k of DROPPED) delete env[k];
  const at = (rel) => path.join(home, rel);
  /** Any program -> { rc, out, err, all }, line ends LF; stdin holds input, closed without one. */
  const exec = (cmd, args, { cwd = ".", extraEnv = {}, input } = {}) => new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: at(cwd), env: { ...env, ...extraEnv }, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], windowsHide: true });
    child.stdin?.on("error", () => {}).end(input); // a tool that exits unread closes the pipe: its rc is the verdict
    const text = ["", ""];
    [child.stdout, child.stderr].forEach((s, i) => s.setEncoding("utf8").on("data", (b) => { text[i] += b; }));
    child.on("error", reject);
    child.on("close", (rc) => { const [out, err] = text.map(lf); resolve({ rc, out, err, all: out + err }); });
  });
  const put = (rel, data) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), data);
  };
  const read = (rel) => fs.readFileSync(at(rel), "utf8");
  const exists = (rel) => fs.existsSync(at(rel));
  const tryGit = (cwd, ...args) => exec("git", args, { cwd });
  const git = async (cwd, ...args) => {
    const r = await tryGit(cwd, ...args);
    assert.equal(r.rc, 0, `git ${args.join(" ")} (${cwd}): ${r.all}`);
    return r.out;
  };
  /** tool("notes", "proj", "extract", "--write") */
  const run = (name, cwd, ...args) => { const [cmd, ...pre] = words(name, args[0]); return exec(cmd, [...pre, ...args], { cwd }); };
  /** As run, value as JSON on stdin. */
  const feed = (name, cwd, value, ...args) => { const [cmd, ...pre] = words(name, args[0]); return exec(cmd, [...pre, ...args], { cwd, input: JSON.stringify(value) }); };
  /** As run -> r + gits: argv of every git process the tool started itself, as git recorded it (GIT_TRACE2_EVENT, one file per process; a git started by git has a `/` in its sid). */
  const traced = async (name, cwd, ...args) => {
    const dir = fs.mkdtempSync(at("trace-"));
    const [cmd, ...pre] = words(name, args[0]);
    const r = await exec(cmd, [...pre, ...args], { cwd, extraEnv: { GIT_TRACE2_EVENT: dir } });
    const starts = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n").find((l) => l.includes('"event":"start"'))).filter(Boolean).map((l) => JSON.parse(l));
    return { ...r, gits: starts.filter((e) => !e.sid.includes("/")).map((e) => e.argv) };
  };
  /** As run, exit 0 required -> stdout. */
  const ok = async (name, cwd, ...args) => {
    const r = await run(name, cwd, ...args);
    assert.equal(r.rc, 0, `${name} ${args.join(" ")}: ${r.all}`);
    return r.out;
  };
  /** A fresh repository holding files; commit: their first commit. */
  const repo = async (dir, files = {}, { commit = false } = {}) => {
    fs.mkdirSync(at(dir), { recursive: true });
    await git(dir, "init", "-q", "-b", "main", ".");
    for (const [rel, data] of Object.entries(files)) put(`${dir}/${rel}`, data);
    if (commit) await save(dir, "base");
    return dir;
  };
  const save = async (dir, message) => { await git(dir, "add", "-A"); await git(dir, "commit", "-q", "-m", message); };
  /** git with both dates fixed. */
  const gitAt = async (when, cwd, ...args) => {
    const r = await exec("git", args, { cwd, extraEnv: { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
    assert.equal(r.rc, 0, `git ${args.join(" ")} (${cwd}): ${r.all}`);
    return r.out.trim();
  };
  const graph = async (cwd) => JSON.parse(await ok("docs_graph", cwd, "json"));
  /** Rows appended to dir's ledger; ledger() reads them all. */
  const append = (dir, ...rows) => {
    fs.mkdirSync(at(`${dir}/${PRIVATE}`), { recursive: true });
    fs.appendFileSync(at(`${dir}/${PRIVATE}/.ledger.jsonl`), rows.map((x) => `${JSON.stringify(x)}\n`).join(""));
  };
  const ledger = (dir) => read(`${dir}/${PRIVATE}/.ledger.jsonl`).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  /** A local Claude transcript of session s with one typed manager message, key `<s>.00000001`. */
  const say = (s) => put(`.claude/projects/t/${s}.jsonl`, `${JSON.stringify({ type: "user", uuid: "u", promptId: "00000001-0000", promptSource: "sdk", timestamp: "2026-12-02T00:00:00.000Z", message: { role: "user", content: "x" } })}\n`);
  /** What a session start leaves in the home: the launcher the commit gate calls. */
  const bootstrap = async () => {
    const r = await exec(process.execPath, [hook("bootstrap.mjs"), "--platform", "claude"]);
    assert.equal(r.rc, 0, r.all);
  };
  try {
    return await fn({ home, at, exec, put, read, exists, tryGit, git, gitAt, run, traced, feed, ok, repo, save, graph, append, ledger, say, bootstrap });
  } finally {
    await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); // a detached child of bootstrap may still write
  }
}

/** Every needle is (has) or is not (lacks) in text; the failure prints both. */
export const has = (text, ...needles) => { for (const n of needles) assert.ok(text.includes(n), `missing: ${n}\n--- in\n${text}`); };
export const lacks = (text, ...needles) => { for (const n of needles) assert.ok(!text.includes(n), `unexpected: ${n}\n--- in\n${text}`); };

/** Independent cases, half the cpus at a time: name -> fn(repos). options: see withRepos. */
export function cases(suite, table, options) {
  describe(suite, { concurrency: Math.max(1, os.availableParallelism() >> 1) }, () => {
    for (const [name, fn] of Object.entries(table)) test(name, { timeout: LIMIT }, () => withRepos(fn, options));
  });
}
