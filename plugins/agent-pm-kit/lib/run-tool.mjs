// plugins/agent-pm-kit/lib/node-guard.ts
var NODE_MIN = 22;
var major = Number(process.versions.node.split(".")[0]);
if (major < NODE_MIN) {
  process.stderr.write(`agent-pm-kit: Node ${NODE_MIN} or newer is required (found v${process.versions.node}); hooks are off until Node is updated: https://nodejs.org
`);
  process.exit(1);
}

// plugins/agent-pm-kit/lib/run-tool.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path2 from "node:path";

// plugins/agent-pm-kit/lib/paths.mjs
import os from "node:os";
import path from "node:path";
var NAME = "agent-pm-kit";
var home = () => os.homedir();
var stateRoot = () => path.join(home(), "." + NAME);
var PRIVATE = ".agent";
var NOTES = `${PRIVATE}/hidden-note`;
var DOCS_TABLE = Object.freeze({
  PRIVATE,
  PUBLIC_KINDS: ["index", "reference"],
  PLAN: `${PRIVATE}/plan`,
  NOTES,
  NOTES_INDEX: `${NOTES}/.notes-index.json`,
  NOTES_HASHES: `${NOTES}/.notes-hashes.json`,
  PAPERS: `${PRIVATE}/papers`,
  OPT_IN: `${PRIVATE}/.project-docs`,
  DRIFT_STATE: `${PRIVATE}/.drift-state`,
  INDEX: `${PRIVATE}/.index.json`,
  EXTERNAL_ROOTS: `${PRIVATE}/.external-roots`,
  DENYLIST: `${PRIVATE}/.public-denylist`,
  LEDGER: `${PRIVATE}/.ledger.jsonl`,
  // append-only JSONL of machine-written state rows (dispatch, report, ...); tracked by the docs/.agent repo, the only home of manager requests
  LEDGER_LOCK: `${PRIVATE}/.ledger.lock`,
  // lib/lockfile.mjs lock of every ledger writer, = _paths.locked's protocol; ignored by the docs/.agent repo
  CODE_ROOT: `${PRIVATE}/.code-root`,
  // the code checkout this corpus cites when it is not the project root; read by codeKey
  UNMANAGED: ["reports", NOTES],
  ROOT_MARKERS: [`docs/${PRIVATE}`, ".git", "pyproject.toml"]
  // [corpus, repo, project]: the repo bounds the corpus search; project applies only with no repo above cwd
});
var SOURCE_SUFFIXES = Object.freeze([".py", ".java", ".rs", ".c", ".h", ".js", ".mjs", ".cjs"]);

// plugins/agent-pm-kit/lib/run-tool.mjs
function uv() {
  try {
    const u = JSON.parse(fs.readFileSync(path2.join(stateRoot(), "tools.json"), "utf8")).uv;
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
  runTool,
  runToolBounded,
  toolArgv,
  uv
};
//# sourceMappingURL=run-tool.mjs.map
