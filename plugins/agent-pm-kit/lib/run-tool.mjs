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

/** Async run bounded by timeoutMs -> {status, stdout, stderr, timedOut}. Past the bound the whole tree dies: `uv run` starts python as a child, and a plain kill of uv
 *  (spawnSync's timeout) leaves that python running on Windows -- an orphan holding its cwd and spending the CPU the bound was meant to save. */
export function runToolBounded(script, args, { cwd, timeoutMs }) {
  const [cmd, ...rest] = toolArgv(script, args);
  return new Promise((resolve) => {
    const child = spawn(cmd, rest, { cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); resolve({ status: null, stdout, stderr: String(e.message), timedOut }); });
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr, timedOut }); });
  });
}
