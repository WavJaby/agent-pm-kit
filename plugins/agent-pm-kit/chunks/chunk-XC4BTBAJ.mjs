import {
  stateRoot
} from "./chunk-ALM65NRB.mjs";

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
function runToolBounded(script, args, { cwd, timeoutMs }) {
  const [cmd, ...rest] = toolArgv(script, args);
  return new Promise((resolve) => {
    const child = spawn(cmd, rest, { cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", timedOut = false;
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
      else try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
      }
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: String(e.message), timedOut });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    });
  });
}

export {
  toolArgv,
  runTool,
  runToolBounded
};
//# sourceMappingURL=chunk-XC4BTBAJ.mjs.map
