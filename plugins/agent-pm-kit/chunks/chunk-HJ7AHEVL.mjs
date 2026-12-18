import {
  DOCS_TABLE,
  NAME,
  home,
  isPrivateRepo,
  mainCheckout,
  projectRoot,
  projectStateRoot,
  stateRoot
} from "./chunk-KF2DSYSD.mjs";
import {
  generate
} from "./chunk-HZ6N24BB.mjs";
import {
  locked
} from "./chunk-NJQGUVBG.mjs";
import {
  effective
} from "./chunk-RI5HILBO.mjs";

// plugins/agent-pm-kit/lib/worktree-set.ts
import { spawnSync } from "node:child_process";
import fs3 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/worker-harness.ts
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";
import { createInterface } from "node:readline";

// plugins/agent-pm-kit/lib/which.ts
import fs from "node:fs";
import path from "node:path";
function findExecutable(name, { toolsJson = false } = {}) {
  if (toolsJson) {
    try {
      const stored = JSON.parse(fs.readFileSync(path.join(stateRoot(), "tools.json"), "utf8"))?.[name];
      if (typeof stored === "string" && stored && fs.statSync(stored).isFile()) return { exe: stored, shim: null };
    } catch {
    }
  }
  const win = process.platform === "win32";
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  const find = (fileName) => {
    for (const entry of dirs) {
      const dir = entry.replace(/^"(.*)"$/, "$1");
      if (!dir) continue;
      const file = path.resolve(dir, fileName);
      try {
        fs.accessSync(file, win ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch {
      }
    }
    return null;
  };
  const exe = find(win ? `${name}.exe` : name);
  if (exe) return { exe, shim: null };
  const shim = win ? find(`${name}.cmd`) : null;
  return { exe: null, shim };
}

// plugins/agent-pm-kit/lib/worker-harness.ts
var SKILL = "delegation-orchestrator";
var HARNESSES = "worker.headless_harnesses";
var UsageError = class extends Error {
};
var errorCode = (e) => e?.code;
var lastLine = (s) => s.trimEnd().split(/\r?\n/).at(-1)?.trim() || null;
var LOG_NOISE = /^\d{4}-\d\d-\d\dT\S+\s+(?:TRACE|DEBUG|INFO|WARN)\s.*$/gm;
function stderrCause(s) {
  const text = s.replace(LOG_NOISE, "");
  return text.match(/^error: .+$/m)?.[0].trim() ?? lastLine(text);
}
function readText(file) {
  try {
    return fs2.readFileSync(file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return null;
    throw e;
  }
}
function resolveBin(envVar, name, { toolsJson = false } = {}) {
  if (process.env[envVar] !== void 0) {
    let argv;
    try {
      argv = JSON.parse(process.env[envVar]);
    } catch {
      throw new UsageError(`${envVar} must be a JSON argv array`);
    }
    if (!Array.isArray(argv) || argv.length === 0 || !argv.every((s) => typeof s === "string") || !argv[0]) {
      throw new UsageError(`${envVar} must be a JSON argv array`);
    }
    return argv;
  }
  const { exe, shim } = findExecutable(name, { toolsJson });
  if (exe) return [exe];
  if (shim) throw new UsageError(`found only a ${name}.cmd shim on PATH; worker_run requires ${name}.exe`);
  throw new UsageError(`${name} was not found on PATH`);
}
function codexCommonArgs(dir, run2) {
  return [
    ...run2.executable.slice(1),
    "exec",
    "--json",
    "-o",
    path2.join(dir, "report.md"),
    "-m",
    run2.model,
    "-c",
    `model_reasoning_effort=${run2.effort}`,
    "-c",
    `sandbox_workspace_write.network_access=${run2.network}`,
    "--approve-for-me"
    // implies the workspace-write sandbox; codex refuses it beside -s
  ];
}
function findRollout(dir, session) {
  let entries;
  try {
    entries = fs2.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const suffix = `-${session}.jsonl`;
  for (const entry of entries) {
    const full = path2.join(dir, entry.name);
    if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(suffix)) return full;
    if (entry.isDirectory()) {
      const found = findRollout(full, session);
      if (found) return found;
    }
  }
  return null;
}
var ESCALATED_RE = /\bsandbox_permissions\b["'`]?\s*:\s*["'`]require_escalated["'`]/;
var EXEC_SPLIT_RE = /(?=\bexec_command\s*\()/;
var CMD_RE = /\bcmd\b["']?\s*:\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`)/;
function extractPartCmd(part) {
  try {
    const parsed = JSON.parse(part);
    if (parsed && typeof parsed.cmd === "string") return parsed.cmd;
  } catch {
  }
  const m = CMD_RE.exec(part);
  if (m) {
    if (m[1] !== void 0) return m[1].replace(/\\(["\\])/g, "$1");
    if (m[2] !== void 0) return m[2].replace(/\\(['\\])/g, "$1");
    if (m[3] !== void 0 && !m[3].includes("${")) return m[3].replace(/\\([`\\])/g, "$1");
  }
  return part.trim().slice(0, 200);
}
async function readCodexEscalations(session, started) {
  if (!session) return null;
  const codexHome = process.env.CODEX_HOME ? path2.resolve(process.env.CODEX_HOME) : path2.join(os.homedir(), ".codex");
  const rollout = findRollout(path2.join(codexHome, "sessions"), session);
  if (!rollout) return null;
  const startedMs = Date.parse(started);
  const escalations = [];
  const lines = createInterface({ input: fs2.createReadStream(rollout), crlfDelay: Infinity });
  for await (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof row?.timestamp === "string") {
      const rowMs = Date.parse(row.timestamp);
      if (Number.isFinite(rowMs) && Number.isFinite(startedMs) && rowMs < startedMs) continue;
    }
    const item = row?.type === "response_item" ? row.payload : row;
    if (item?.type !== "custom_tool_call") continue;
    if (typeof item.input === "object" && item.input !== null) {
      const serialized = JSON.stringify(item.input);
      if (!ESCALATED_RE.test(serialized)) continue;
      const obj = item.input;
      escalations.push(typeof obj.cmd === "string" ? obj.cmd : serialized.slice(0, 200));
      continue;
    }
    const rawInput = typeof item.input === "string" ? item.input : "";
    if (!ESCALATED_RE.test(rawInput)) continue;
    for (const part of rawInput.split(EXEC_SPLIT_RE)) {
      if (!ESCALATED_RE.test(part)) continue;
      escalations.push(extractPartCmd(part));
    }
  }
  return escalations;
}
async function readCodexOutcome(dir, run2) {
  let session = null, turnCompleted = false, turnFailed = false;
  let turnError = null, lastError = null;
  const file = path2.join(dir, "events.jsonl");
  if (fs2.existsSync(file)) {
    const lines = createInterface({ input: fs2.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event?.type === "thread.started" && typeof event.thread_id === "string") session = event.thread_id;
      if (event?.type === "turn.completed") turnCompleted = true;
      if (event?.type === "turn.failed") {
        turnFailed = true;
        const err = event.error;
        if (typeof err?.message === "string") turnError = err.message;
      }
      if (event?.type === "error" && typeof event.message === "string") lastError = event.message;
    }
  }
  const completed = turnCompleted && !turnFailed;
  const stderr = readText(path2.join(dir, "stderr.log")) ?? "";
  const error = turnError ?? lastError ?? stderrCause(stderr);
  const escalations = await readCodexEscalations(session ?? run2.resume_session ?? null, run2.started);
  return {
    session,
    completed,
    error,
    reportText: null,
    escalations,
    denials: [],
    missingCompletionError: "missing turn.completed"
  };
}
function agyBaseArgs(run2) {
  return [
    ...run2.executable.slice(1),
    "--input-format",
    "text",
    "--output-format",
    "stream-json",
    "--model",
    run2.model,
    "--effort",
    run2.effort,
    "--sandbox",
    "--mode",
    "auto",
    "--settings",
    '{"toolPermission":"proceed-in-sandbox"}'
  ];
}
async function readAgyEscalations(session, started) {
  if (!session) return null;
  const file = path2.join(os.homedir(), ".gemini", "antigravity-cli", "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
  if (!fs2.existsSync(file)) return null;
  const decode = (value) => {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };
  const startedS = Math.floor(Date.parse(started) / 1e3);
  const escalations = [];
  const lines = createInterface({ input: fs2.createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (Date.parse(String(row?.created_at)) / 1e3 < startedS || !Array.isArray(row?.tool_calls)) continue;
    for (const call of row.tool_calls) {
      if (call?.name !== "run_command" || decode(call.args?.BypassSandbox) !== true) continue;
      escalations.push(String(decode(call.args?.CommandLine) ?? JSON.stringify(call.args)));
    }
  }
  return escalations;
}
async function readAgyOutcome(dir, run2) {
  let session = null;
  let resultStatus = null;
  let response = null;
  let resultError = null;
  const file = path2.join(dir, "events.jsonl");
  if (fs2.existsSync(file)) {
    const lines = createInterface({ input: fs2.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event?.event === "init" && typeof event.conversation_id === "string") session = event.conversation_id;
      if (event?.event === "result" && event.result && typeof event.result === "object") {
        const res = event.result;
        if (typeof res.conversation_id === "string") session = res.conversation_id;
        if (typeof res.status === "string") resultStatus = res.status;
        if (typeof res.response === "string") response = res.response;
        if (typeof res.error === "string") resultError = res.error;
        else if (res.error && typeof res.error.message === "string") {
          resultError = res.error.message;
        }
      }
    }
  }
  const stderr = readText(path2.join(dir, "stderr.log")) ?? "";
  const denials = stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.includes("auto-denied"));
  const hasResponse = response !== null && response.trim().length > 0;
  const completed = resultStatus === "SUCCESS" && hasResponse;
  let error = null;
  if (resultStatus === "SUCCESS" && !hasResponse) {
    error = denials[0] ?? stderrCause(stderr) ?? "empty response";
  } else if (resultStatus === "ERROR") {
    error = resultError ?? stderrCause(stderr) ?? "result status ERROR";
  } else if (!completed) {
    error = denials[0] ?? stderrCause(stderr);
  }
  return {
    session,
    completed,
    error,
    reportText: response,
    denials,
    escalations: await readAgyEscalations(session ?? run2.resume_session ?? null, run2.started),
    missingCompletionError: "missing result event"
  };
}
var CLAUDE_STRIP_ENV = /* @__PURE__ */ new Set([
  "CLAUDECODE",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_TASK_LIST_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CONFIG_DIR",
  "AGENT_PM_KIT_WORKER"
]);
function claudeEnv(run2) {
  const env = { ...process.env };
  const win = process.platform === "win32";
  for (const key of Object.keys(env)) {
    const norm = win ? key.toUpperCase() : key;
    if (CLAUDE_STRIP_ENV.has(norm) || norm.startsWith("T3CODE_")) delete env[key];
  }
  if (run2.account?.cfg) env.CLAUDE_CONFIG_DIR = run2.account.cfg;
  env.AGENT_PM_KIT_WORKER = run2.id;
  return env;
}
function claudeBaseArgs(run2) {
  return [
    ...run2.executable.slice(1),
    "-p",
    "--model",
    run2.model,
    "--effort",
    run2.effort,
    "--permission-mode",
    "auto",
    "--permission-prompts",
    "none",
    "--output-format",
    "stream-json",
    "--verbose"
  ];
}
function formatClaudeDenial(entry) {
  if (!entry || typeof entry !== "object") return null;
  const obj = entry;
  const tool = typeof obj.tool_name === "string" && obj.tool_name ? obj.tool_name : "unknown";
  const input = obj.tool_input;
  let detail = "";
  if (input && typeof input === "object") {
    const rec = input;
    if (typeof rec.command === "string" && rec.command) detail = rec.command;
    else if (typeof rec.file_path === "string" && rec.file_path) detail = rec.file_path;
    else detail = JSON.stringify(rec);
  } else if (input !== void 0) {
    detail = typeof input === "string" ? input : JSON.stringify(input);
  }
  detail = detail.replace(/\r?\n/g, " ").slice(0, 200);
  return detail ? `${tool}: ${detail}` : tool;
}
async function readClaudeOutcome(dir, _run) {
  let initSession = null;
  let resultSession = null;
  let sawResult = false;
  let subtype = null;
  let isError = false;
  let resultText = null;
  let denials = [];
  const file = path2.join(dir, "events.jsonl");
  if (fs2.existsSync(file)) {
    const lines = createInterface({ input: fs2.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event?.type === "system" && event?.subtype === "init" && typeof event.session_id === "string") {
        initSession = event.session_id;
      }
      if (event?.type === "result") {
        sawResult = true;
        if (typeof event.session_id === "string") resultSession = event.session_id;
        subtype = typeof event.subtype === "string" ? event.subtype : null;
        isError = event.is_error === true;
        resultText = typeof event.result === "string" ? event.result : null;
        denials = Array.isArray(event.permission_denials) ? event.permission_denials.map(formatClaudeDenial).filter((s) => s !== null) : [];
      }
    }
  }
  const stderr = readText(path2.join(dir, "stderr.log")) ?? "";
  const hasResult = resultText !== null && resultText.trim().length > 0;
  const completed = sawResult && subtype === "success" && !isError && hasResult;
  let error = null;
  if (!completed) {
    if (!sawResult) error = stderrCause(stderr);
    else if (isError || subtype !== "success") error = (hasResult ? resultText.trim() : null) ?? subtype ?? stderrCause(stderr);
    else error = denials[0] ?? stderrCause(stderr) ?? "empty result";
  }
  return {
    session: initSession ?? resultSession,
    completed,
    error,
    reportText: resultText,
    denials,
    escalations: [],
    missingCompletionError: "missing result event"
  };
}
var HARNESS_TABLE = {
  codex: {
    supportsNetwork: true,
    requiresAccount: false,
    injectsBriefNotes: true,
    resolveExecutable: () => resolveBin("WORKER_RUN_CODEX", "codex"),
    env: () => ({ ...process.env }),
    startArgs: (dir, run2) => [...codexCommonArgs(dir, run2), "-C", run2.cwd, "-"],
    resumeArgs: (dir, run2, session) => [...codexCommonArgs(dir, run2), "resume", session, "-"],
    readOutcome: readCodexOutcome
  },
  antigravity: {
    supportsNetwork: false,
    requiresAccount: false,
    injectsBriefNotes: true,
    resolveExecutable: () => resolveBin("WORKER_RUN_AGY", "agy"),
    env: () => ({ ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }),
    startArgs: (_dir, run2) => agyBaseArgs(run2),
    resumeArgs: (_dir, run2, session) => [...agyBaseArgs(run2), "--conversation", session],
    readOutcome: readAgyOutcome
  },
  "claude-code": {
    supportsNetwork: false,
    requiresAccount: true,
    injectsBriefNotes: false,
    resolveExecutable: () => resolveBin("WORKER_RUN_CLAUDE", "claude", { toolsJson: true }),
    env: claudeEnv,
    startArgs: (_dir, run2) => claudeBaseArgs(run2),
    resumeArgs: (_dir, run2, session) => [...claudeBaseArgs(run2), "--resume", session],
    readOutcome: readClaudeOutcome
  }
};
function isHarnessName(name) {
  return Object.prototype.hasOwnProperty.call(HARNESS_TABLE, name);
}
function configCommand(root, harnesses) {
  const file = path2.join(root, "tools", "config.py").split(path2.sep).join("/");
  const quoted = file.includes("'") ? `"${file}"` : `'${file}'`;
  return `uv run --no-project --quiet ${quoted} set ${HARNESSES} '${JSON.stringify(harnesses)}'`;
}
function harnessStatus() {
  const value = effective(SKILL)[HARNESSES];
  const allowed = Array.isArray(value) ? value : [];
  return Object.entries(HARNESS_TABLE).map(([name, spec]) => {
    try {
      return { name, on: allowed.includes(name), exe: spec.resolveExecutable().join(" "), missing: null };
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      return { name, on: allowed.includes(name), exe: null, missing: e.message };
    }
  });
}

// plugins/agent-pm-kit/lib/worktree-set.ts
var LOCK_REASON = `${NAME}-set`;
var ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
var INCLUDE_FILE = ".worktreeinclude";
var USAGE = `Usage:
  worktree_set create ID [--from BRANCH] [--project DIR]   make the set, print its path (rerun: adds what is missing); copies the ignored files .worktreeinclude lists
  worktree_set commit SET MESSAGE                          commit every dirty checkout of the set
  worktree_set land SET                                    fast-forward main's private repos to the set's branches (not the code repo)
  worktree_set remove SET                                  remove a clean set (a T3 set after its thread settled); branches stay
  worktree_set prune [--project DIR]                       prune stale entries and landed member branches; list unlocked worktrees and unmerged private branches
  worktree_set repos [--project DIR]                       the private repos`;
var UsageError2 = class extends Error {
};
var message = (e) => e instanceof Error ? e.message : String(e);
var run = (dir, args) => spawnSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
function git(dir, ...args) {
  const r = run(dir, args);
  if (r.status === 0) return r.stdout.trimEnd();
  throw r.error ?? new Error(`git ${args.join(" ")} (in ${dir}): ${(r.stderr || r.stdout).trim() || `exit ${r.status}`}`);
}
var succeeds = (dir, ...args) => run(dir, args).status === 0;
var branchExists = (repo, branch) => succeeds(repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
var dirty = (dir) => git(dir, "status", "--porcelain", "--untracked-files=all") !== "";
var real = (p) => {
  try {
    return fs3.realpathSync.native(p);
  } catch {
    return path3.resolve(p);
  }
};
var fold = (p) => process.platform === "win32" ? real(p).toLowerCase() : real(p);
var samePath = (a, b) => fold(a) === fold(b);
var under = (p, dir) => fold(p).startsWith(fold(dir) + path3.sep);
var commonDir = (dir) => git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
var worktreeLock = (common) => path3.join(common, "agent-pm-kit-worktree.lock");
function setPath(project, id) {
  const configured = String(effective(SKILL)["worker.headless_root"]);
  const parent = configured.startsWith("~/") || configured.startsWith("~\\") ? path3.join(os2.homedir(), configured.slice(2)) : path3.resolve(project, configured);
  return path3.join(parent, path3.basename(project), id);
}
function defaultRef(project) {
  const head = run(project, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  const remote = head.status === 0 ? head.stdout.trimEnd() : "";
  const origin = "refs/remotes/origin/";
  const local = remote.startsWith(origin) ? remote.slice(origin.length) : "";
  if (local && branchExists(project, local)) return `refs/heads/${local}`;
  if (remote) return remote;
  const found = ["main", "master"].find((b) => branchExists(project, b));
  return found && `refs/heads/${found}`;
}
function privateDefault(repo) {
  const r = run(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (r.status !== 0) throw new Error(`${repo}: HEAD is detached, so the repo has no default branch`);
  return r.stdout.trimEnd();
}
function nestedRepos(main2) {
  return git(main2, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory").split("\0").filter((e) => e.endsWith("/")).map((e) => e.slice(0, -1)).filter((p) => {
    try {
      return fs3.statSync(path3.join(main2, p, ".git")).isDirectory();
    } catch {
      return false;
    }
  });
}
var isPrivate = (repo) => git(repo, "remote") === "";
function privateRepos(main2) {
  return nestedRepos(main2).filter((p) => isPrivate(path3.join(main2, p)));
}
function isMember(dir, repo) {
  try {
    return fs3.statSync(path3.join(dir, ".git")).isFile() && samePath(commonDir(dir), commonDir(repo));
  } catch {
    return false;
  }
}
function members(main2, wt) {
  return nestedRepos(main2).filter((p) => {
    const dir = path3.join(wt, p), repo = path3.join(main2, p);
    if (isMember(dir, repo)) return true;
    if (fs3.existsSync(dir) && fs3.readdirSync(dir).length && isPrivate(repo)) {
      throw new Error(`${dir} is no worktree of ${repo}: move what it holds there, then delete it`);
    }
    return false;
  });
}
function worktrees(repo) {
  return git(repo, "worktree", "list", "--porcelain", "-z").split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    const value = (key) => {
      const hit = fields.find((f) => f === key || f.startsWith(`${key} `));
      return hit === void 0 ? null : hit.slice(key.length + 1);
    };
    return { path: value("worktree"), branch: value("branch")?.slice("refs/heads/".length) ?? null, locked: value("locked") };
  });
}
function openSet(arg) {
  const wt = real(arg);
  const main2 = mainCheckout(wt);
  if (main2 === wt) throw new Error(`not a linked worktree: ${wt}`);
  return { wt, main: main2 };
}
var RULE_REPOS = [".agents", ".claude"];
function projectRules(root, repos) {
  if (!repos.includes(".claude")) return;
  const claude = path3.join(root, ".claude");
  const clean = !dirty(claude);
  const { written, removed, problems } = generate(root);
  for (const p of problems) console.error(`worktree_set: project rules of ${root}: ${p}`);
  if (clean && (written.length || removed.length)) commitDirty(claude, "chore(rules): regenerate from .agents");
}
function copyIncluded(main2, wt) {
  const list = path3.join(main2, INCLUDE_FILE);
  if (!fs3.existsSync(list)) return;
  const matched = git(main2, "ls-files", "-z", "--others", "--ignored", `--exclude-from=${list}`).split("\0").filter((e) => e && !e.endsWith("/"));
  if (!matched.length) return;
  const r = spawnSync("git", ["check-ignore", "-z", "--stdin"], { cwd: main2, input: matched.join("\0") + "\0", encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore: ${(r.stderr || "").trim() || `exit ${r.status}`}`);
  for (const rel of r.stdout.split("\0").filter(Boolean)) {
    const to = path3.join(wt, rel);
    if (fs3.existsSync(to)) continue;
    fs3.mkdirSync(path3.dirname(to), { recursive: true });
    fs3.copyFileSync(path3.join(main2, rel), to);
  }
}
function create(main2, id, from) {
  if (!ID_RE.test(id)) throw new UsageError2(`not a set id (letters, digits, . _ -): ${id}`);
  git(main2, "check-ref-format", `refs/heads/${id}`);
  if (from !== void 0 && !branchExists(main2, from)) throw new UsageError2(`--from: no local branch "${from}"`);
  const wt = setPath(main2, id);
  const repos = privateRepos(main2);
  return locked(worktreeLock(commonDir(main2)), () => {
    let tree = worktrees(main2).find((t) => samePath(t.path, wt));
    const fresh = !tree;
    const made = [];
    let rulesAdded = false;
    try {
      if (!tree) {
        if (fs3.existsSync(wt) || branchExists(main2, id)) throw new Error(`worktree or branch already exists: ${id}`);
        const start = from !== void 0 ? `refs/heads/${from}` : defaultRef(main2);
        if (!start) throw new Error("cannot resolve the default branch (origin/HEAD, main or master)");
        made.push(main2);
        git(main2, "worktree", "add", "-b", id, wt, start);
        tree = { path: wt, branch: id, locked: null };
      } else if (tree.branch !== id) throw new Error(`${wt} is on ${tree.branch ?? "no branch"}, not ${id}`);
      if (tree.locked === null) git(main2, "worktree", "lock", "--reason", LOCK_REASON, wt);
      if (fresh) copyIncluded(main2, wt);
      for (const p of repos) {
        const dir = path3.join(wt, p), repo = path3.join(main2, p);
        if (isMember(dir, repo)) continue;
        if (!succeeds(wt, "check-ignore", "-q", `${p}/`)) throw new Error(`${p}/ is not ignored in the set: commit the ignore rule first`);
        if (!fresh && branchExists(repo, id)) git(repo, "worktree", "add", dir, id);
        else {
          git(repo, "worktree", "add", "-b", id, dir, privateDefault(repo));
          made.push(repo);
        }
        rulesAdded ||= RULE_REPOS.includes(p);
      }
      if (rulesAdded) projectRules(wt, repos);
      return wt;
    } catch (e) {
      if (fresh) {
        try {
          if (worktrees(main2).some((t) => samePath(t.path, wt))) removeSet(main2, wt);
          for (const repo of made) if (branchExists(repo, id)) git(repo, "branch", "-D", "--", id);
        } catch (cleanup) {
          throw new Error(`${message(e)}; cleanup failed: ${message(cleanup)}`);
        }
      }
      throw e;
    }
  });
}
function commitDirty(dir, subject) {
  if (!dirty(dir)) return;
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
}
function heads(set) {
  const { wt, main: main2 } = openSet(set);
  return Object.fromEntries([".", ...members(main2, wt)].map((p) => [p, git(path3.join(wt, p), "rev-parse", "HEAD")]));
}
function commit(set, subject) {
  const { wt, main: main2 } = openSet(set);
  const out = { commits: {}, errors: {} };
  for (const p of [".", ...members(main2, wt)]) {
    const dir = path3.join(wt, p);
    try {
      commitDirty(dir, subject);
    } catch (e) {
      out.errors[p] = message(e);
    }
    out.commits[p] = git(dir, "rev-parse", "HEAD");
  }
  return out;
}
var stateFiles = (p) => isPrivateRepo(p) ? [DOCS_TABLE.LEDGER, DOCS_TABLE.LEDGER_LOCK].map((f) => path3.posix.relative(DOCS_TABLE.PRIVATE, f)) : [];
function land(set) {
  const { wt, main: main2 } = openSet(set);
  const out = { landed: {}, unchanged: [] };
  const todo = members(main2, wt).flatMap((p) => {
    const dir = path3.join(wt, p), repo = path3.join(main2, p);
    const branch = git(dir, "symbolic-ref", "--short", "HEAD");
    const base = privateDefault(repo);
    if (dirty(dir)) throw new Error(`${p}: uncommitted changes in the set; commit first`);
    if (git(dir, "rev-list", "--count", `${base}..${branch}`) === "0") {
      out.unchanged.push(p);
      return [];
    }
    const state = stateFiles(p);
    const touched = state.length ? git(dir, "diff", "--name-only", `${base}...${branch}`, "--", ...state) : "";
    if (touched) throw new Error(`${p}: ${branch} changes PM state (${touched.split("\n").join(", ")}), which only main writes; restore it from the merge base`);
    return [{ p, dir, repo, branch, base }];
  });
  for (const { p, dir, repo, branch, base } of todo) {
    commitDirty(repo, `docs(snap): land ${branch}`);
    const merge = run(dir, ["merge", "--no-edit", base]);
    if (merge.status === 0) continue;
    const files = git(dir, "diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean).join(", ");
    if (succeeds(dir, "rev-parse", "--verify", "--quiet", "MERGE_HEAD")) git(dir, "merge", "--abort");
    throw new Error(`${p}: merging ${base} into ${branch} failed${files ? ` (conflicts: ${files})` : `: ${(merge.stderr || merge.stdout).trim()}`}; merge it in ${dir}, commit, then land again`);
  }
  for (const { p, repo, branch } of todo) {
    git(repo, "merge", "--ff-only", branch);
    out.landed[p] = git(repo, "rev-parse", "HEAD");
  }
  if (todo.some(({ p }) => RULE_REPOS.includes(p))) {
    const repos = privateRepos(main2);
    if (repos.includes(".claude")) commitDirty(path3.join(main2, ".claude"), "docs(snap): land");
    projectRules(main2, repos);
  }
  return out;
}
function removeSet(main2, wt) {
  const tree = worktrees(main2).find((t) => samePath(t.path, wt));
  if (!tree) throw new Error(`not a worktree of ${main2}: ${wt}`);
  if (tree.locked !== null && tree.locked !== LOCK_REASON) throw new Error(`${wt} is locked by someone else: ${tree.locked || "no reason given"}`);
  const nested = members(main2, wt).sort((a, b) => b.length - a.length);
  const unclean = [".", ...nested].filter((p) => dirty(path3.join(wt, p)));
  if (unclean.length) throw new Error(`uncommitted changes in ${unclean.join(", ")}: commit first; nothing removed`);
  for (const p of nested) git(path3.join(main2, p), "worktree", "remove", path3.join(wt, p));
  if (tree.locked !== null) git(main2, "worktree", "unlock", wt);
  try {
    git(main2, "worktree", "remove", wt);
  } catch (e) {
    run(main2, ["worktree", "lock", "--reason", LOCK_REASON, wt]);
    throw e;
  }
}
function discard(set) {
  const { wt, main: main2 } = openSet(set);
  const id = git(wt, "symbolic-ref", "--short", "HEAD");
  locked(worktreeLock(commonDir(main2)), () => {
    const repos = members(main2, wt).map((p) => path3.join(main2, p));
    removeSet(main2, wt);
    for (const repo of [main2, ...repos]) if (branchExists(repo, id)) git(repo, "branch", "-D", "--", id);
  });
}
var t3Worktrees = () => path3.join(home(), ".t3", "worktrees");
var linkedTrees = (main2) => worktrees(main2).filter((tree) => !samePath(tree.path, main2));
var unlockedTrees = (trees) => trees.filter((tree) => tree.locked === null && !under(tree.path, t3Worktrees())).map((tree) => tree.path);
function branchList(repo, ...options) {
  return git(repo, "for-each-ref", "--format=%(refname:lstrip=2)", ...options, "refs/heads/").split("\n").filter(Boolean);
}
function unmergedBranches(main2, repos) {
  const unmerged = {};
  for (const p of repos) {
    const repo = path3.join(main2, p);
    const branches = branchList(repo, `--no-merged=${privateDefault(repo)}`);
    if (branches.length) unmerged[p] = branches;
  }
  return unmerged;
}
function inventory(main2) {
  const repos = privateRepos(main2);
  const live = linkedTrees(main2).filter((tree) => fs3.existsSync(path3.join(tree.path, ".git")));
  return { repos, live: live.map((tree) => tree.path), unlocked: unlockedTrees(live), unmerged: unmergedBranches(main2, repos) };
}
function remove(set) {
  const { wt, main: main2 } = openSet(set);
  const lock = worktreeLock(commonDir(main2));
  locked(lock, () => removeSet(main2, wt));
  return wt;
}
function prune(main2) {
  return locked(worktreeLock(commonDir(main2)), () => {
    const repos = privateRepos(main2);
    for (const repo of [main2, ...repos.map((p) => path3.join(main2, p))]) git(repo, "worktree", "prune");
    const trees = linkedTrees(main2);
    const unmerged = unmergedBranches(main2, repos);
    const blocked = /* @__PURE__ */ new Set([...trees.map((tree) => tree.branch), ...Object.values(unmerged).flat()]);
    const baseRef = defaultRef(main2);
    const outerBranches = new Set(baseRef ? branchList(main2, `--merged=${baseRef}`) : []);
    for (const p of repos) {
      const repo = path3.join(main2, p);
      const base = privateDefault(repo);
      const checkedOut = new Set(worktrees(repo).map((tree) => tree.branch));
      const landed = branchList(repo, `--merged=${base}`).filter((b) => outerBranches.has(b) && !blocked.has(b) && !checkedOut.has(b));
      if (landed.length) git(repo, "branch", "-d", "--", ...landed);
    }
    return { unlocked: unlockedTrees(trees), unmerged };
  });
}
function projectMain(dir) {
  const start = real(dir);
  const root = projectStateRoot(projectRoot(start) ?? start);
  return mainCheckout(real(git(root, "rev-parse", "--show-toplevel")));
}
function main() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { project: { type: "string" }, from: { type: "string" }, help: { type: "boolean", short: "h" } }
    });
    const [command, ...args] = positionals;
    if (values.help) {
      console.log(USAGE);
      return;
    }
    const project = () => projectMain(values.project ?? process.cwd());
    const arity = { create: 1, commit: 2, land: 1, remove: 1, prune: 0, repos: 0 };
    if (command === void 0 || arity[command] !== args.length) throw new UsageError2(USAGE);
    const print = (value) => console.log(JSON.stringify(value));
    switch (command) {
      case "create":
        console.log(create(project(), args[0], values.from));
        break;
      case "commit": {
        const out = commit(args[0], args[1]);
        print(out);
        if (Object.keys(out.errors).length) process.exitCode = 1;
        break;
      }
      case "land":
        print(land(args[0]));
        break;
      case "remove":
        console.log(`removed ${remove(args[0])}`);
        break;
      case "prune":
        print(prune(project()));
        break;
      case "repos":
        print(privateRepos(project()));
        break;
    }
  } catch (e) {
    console.error(`worktree_set: ${message(e)}`);
    process.exitCode = e instanceof UsageError2 || e?.code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}
function hookMain(kind, payload) {
  try {
    const str = (v, what) => {
      if (typeof v !== "string" || !v) throw new Error(`payload has no ${what}`);
      return v;
    };
    if (kind === "create") {
      console.log(create(projectMain(str(payload.cwd, "cwd")), str(payload.name, "name")));
    } else if (kind === "remove") {
      const wt = str(payload.worktree_path, "worktree_path");
      const out = commit(wt, "chore(worktree): commit before the session leaves the worktree");
      for (const [p, e] of Object.entries(out.errors)) console.error(`worktree_set: commit ${p}: ${e}`);
      console.error(`worktree_set: ${wt} kept (committed); remove it with worktree_set remove after worktree_set land`);
      process.exitCode = 2;
    } else throw new UsageError2("hook kind: create | remove");
  } catch (e) {
    console.error(`worktree_set: ${message(e)}`);
    process.exitCode = kind === "remove" ? 2 : 1;
  }
}

export {
  findExecutable,
  SKILL,
  HARNESSES,
  UsageError,
  HARNESS_TABLE,
  isHarnessName,
  configCommand,
  harnessStatus,
  defaultRef,
  privateRepos,
  RULE_REPOS,
  create,
  heads,
  commit,
  discard,
  inventory,
  main,
  hookMain
};
//# sourceMappingURL=chunk-HJ7AHEVL.mjs.map
