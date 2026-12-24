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

// plugins/agent-pm-kit/lib/paths.ts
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
  PAPER_SOURCE: `${PRIVATE}/papers/*/source/**`,
  // fetched e-prints verbatim: not corpus (_project.is_paper_source); a worktree set's corpus member leaves them out (worktree-set.ts create)
  OPT_IN: `${PRIVATE}/.project-docs`,
  DRIFT_STATE: `${PRIVATE}/.drift-state`,
  INDEX: `${PRIVATE}/.index.json`,
  EXTERNAL_ROOTS: `${PRIVATE}/.external-roots`,
  DENYLIST: `${PRIVATE}/.public-denylist`,
  LEDGER: `${PRIVATE}/.ledger.jsonl`,
  // append-only JSONL of machine-written state rows (dispatch, report, ...); tracked by the docs/.agent repo, the only home of manager requests
  LEDGER_LOCK: `${PRIVATE}/.ledger.lock`,
  // lib/lockfile.ts lock of every ledger writer, = _paths.locked's protocol; ignored by the docs/.agent repo
  CODE_ROOT: `${PRIVATE}/.code-root`,
  // the code checkout this corpus cites when it is not the project root; read by codeKey
  UNMANAGED: ["reports", NOTES],
  ROOT_MARKERS: [`docs/${PRIVATE}`, ".git", "pyproject.toml"]
  // [corpus, repo, project]: the repo bounds the corpus search; project applies only with no repo above cwd
});
var SOURCE_SUFFIXES = Object.freeze([".py", ".java", ".rs", ".c", ".h", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx"]);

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
  killProcessTree,
  runBounded,
  runTool,
  runToolBounded,
  toolArgv,
  uv
};
//# sourceMappingURL=run-tool.mjs.map
