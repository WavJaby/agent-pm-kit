import {
  stateRoot
} from "./chunk-QRL2HICK.mjs";

// plugins/agent-pm-kit/lib/run-tool.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
function uv() {
  try {
    const u = JSON.parse(fs.readFileSync(path.join(stateRoot(), "tools.json"), "utf8")).uv;
    if (typeof u === "string" && u && fs.statSync(u).isFile()) return u;
  } catch {
  }
  return "uv";
}
var toolArgv = (script, args = []) => [uv(), "run", "--no-project", "--quiet", script, ...args];
function runTool(script, args = [], opts = {}) {
  const [cmd, ...rest] = toolArgv(script, args);
  return spawnSync(cmd, rest, opts);
}
function killProcessTree(pid) {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true });
  else try {
    process.kill(-pid, "SIGKILL");
  } catch {
  }
}
function runBounded(argv, { cwd, timeoutMs, env, signal, windowsVerbatimArguments } = {}) {
  const [cmd, ...rest] = argv;
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let child;
    let timedOut = false;
    const abort = () => {
      timedOut = true;
      if (child?.pid) killProcessTree(child.pid);
    };
    const done = (res) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(res);
    };
    if (signal?.aborted) {
      done({ status: null, stdout: "", stderr: "", timedOut: true, error: null });
      return;
    }
    try {
      child = spawn(cmd, rest, { cwd, env, windowsHide: true, detached: process.platform !== "win32", windowsVerbatimArguments, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      const msg = String(e.message);
      done({ status: null, stdout: "", stderr: msg, timedOut: false, error: msg });
      return;
    }
    let stdout = "", stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    if (timeoutMs != null) {
      timer = setTimeout(() => {
        abort();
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
function runToolBounded(script, args, opts) {
  return runBounded(toolArgv(script, args), opts);
}

export {
  toolArgv,
  runTool,
  killProcessTree,
  runBounded,
  runToolBounded
};
//# sourceMappingURL=chunk-RSO24DU5.mjs.map
