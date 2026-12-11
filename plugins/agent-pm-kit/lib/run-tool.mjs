// SPDX-License-Identifier: MIT
// The one way node starts a Python tool: `uv run`, so PEP 723 headers carry each tool's dependencies. No fallback runner: setup checks uv.
// uv = <state>/tools.json "uv" while that file exists (scheduled jobs start with a minimal PATH), else PATH lookup: same rule as scripts/_paths.tool().
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.mjs";

/** Stored path while it is a file (a reinstall or a moved uv leaves a stale record), else "uv" for PATH. */
export function uv() {
  try {
    const u = JSON.parse(fs.readFileSync(path.join(stateRoot(), "tools.json"), "utf8")).uv;
    if (typeof u === "string" && u && fs.statSync(u).isFile()) return u;
  } catch { }
  return "uv";
}

/** argv for one tool run; callers that need several tools at once spawn these themselves (async). */
export const toolArgv = (script, args = []) => [uv(), "run", "--no-project", "--quiet", script, ...args];

/** Synchronous run; opts go to spawnSync. */
export function runTool(script, args = [], opts = {}) {
  const [cmd, ...rest] = toolArgv(script, args);
  return spawnSync(cmd, rest, opts);
}

/** Ends the process tree rooted at pid. POSIX callers spawn a detached process group with that id. */
export function killProcessTree(pid) {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true });
  else try { process.kill(-pid, "SIGKILL"); } catch { }
}

/** Async run bounded by timeoutMs -> {status, stdout, stderr, timedOut, error}. Past the bound the whole tree dies: a child such as `uv run` spawns grandchildren, and a plain kill
 *  (spawnSync's timeout) leaves them running on Windows -- orphans holding cwd and spending the CPU the bound was meant to save. */
export function runBounded(argv, { cwd, timeoutMs, env } = {}) {
  const [cmd, ...rest] = argv;
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const done = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(res);
    };
    let child;
    try {
      child = spawn(cmd, rest, { cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      const msg = String(e.message);
      done({ status: null, stdout: "", stderr: msg, timedOut: false, error: msg });
      return;
    }
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    if (timeoutMs != null) {
      timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) killProcessTree(child.pid);
      }, timeoutMs);
    }
    child.on("error", (e) => {
      const msg = String(e.message);
      done({ status: null, stdout, stderr: stderr || msg, timedOut, error: msg });
    });
    child.on("close", (status) => {
      done({ status, stdout, stderr, timedOut, error: null });
    });
  });
}

/** Bounded Python tool run through uv. */
export function runToolBounded(script, args, opts) {
  return runBounded(toolArgv(script, args), opts);
}
