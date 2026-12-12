import {
  stateRoot
} from "./chunk-QRL2HICK.mjs";
import {
  effective
} from "./chunk-K24S24OE.mjs";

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
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";
import { createInterface } from "node:readline";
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
function codexCommonArgs(dir, run) {
  return [
    ...run.executable.slice(1),
    "exec",
    "--json",
    "-o",
    path2.join(dir, "report.md"),
    "-m",
    run.model,
    "-c",
    `model_reasoning_effort=${run.effort}`,
    "-c",
    `sandbox_workspace_write.network_access=${run.network}`,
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
async function readCodexOutcome(dir, run) {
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
  const escalations = await readCodexEscalations(session ?? run.resume_session ?? null, run.started);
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
function agyBaseArgs(run) {
  return [
    ...run.executable.slice(1),
    "--input-format",
    "text",
    "--output-format",
    "stream-json",
    "--model",
    run.model,
    "--effort",
    run.effort,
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
async function readAgyOutcome(dir, run) {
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
    escalations: await readAgyEscalations(session ?? run.resume_session ?? null, run.started),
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
function claudeEnv(run) {
  const env = { ...process.env };
  const win = process.platform === "win32";
  for (const key of Object.keys(env)) {
    const norm = win ? key.toUpperCase() : key;
    if (CLAUDE_STRIP_ENV.has(norm) || norm.startsWith("T3CODE_")) delete env[key];
  }
  if (run.account?.cfg) env.CLAUDE_CONFIG_DIR = run.account.cfg;
  env.AGENT_PM_KIT_WORKER = run.id;
  return env;
}
function claudeBaseArgs(run) {
  return [
    ...run.executable.slice(1),
    "-p",
    "--model",
    run.model,
    "--effort",
    run.effort,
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
    startArgs: (dir, run) => [...codexCommonArgs(dir, run), "-C", run.cwd, "-"],
    resumeArgs: (dir, run, session) => [...codexCommonArgs(dir, run), "resume", session, "-"],
    readOutcome: readCodexOutcome
  },
  antigravity: {
    supportsNetwork: false,
    requiresAccount: false,
    injectsBriefNotes: true,
    resolveExecutable: () => resolveBin("WORKER_RUN_AGY", "agy"),
    env: () => ({ ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" }),
    startArgs: (_dir, run) => agyBaseArgs(run),
    resumeArgs: (_dir, run, session) => [...agyBaseArgs(run), "--conversation", session],
    readOutcome: readAgyOutcome
  },
  "claude-code": {
    supportsNetwork: false,
    requiresAccount: true,
    injectsBriefNotes: false,
    resolveExecutable: () => resolveBin("WORKER_RUN_CLAUDE", "claude", { toolsJson: true }),
    env: claudeEnv,
    startArgs: (_dir, run) => claudeBaseArgs(run),
    resumeArgs: (_dir, run, session) => [...claudeBaseArgs(run), "--resume", session],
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

export {
  findExecutable,
  SKILL,
  HARNESSES,
  UsageError,
  HARNESS_TABLE,
  isHarnessName,
  configCommand,
  harnessStatus
};
//# sourceMappingURL=chunk-3CWHTBWQ.mjs.map
