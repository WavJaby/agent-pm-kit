// SPDX-License-Identifier: MIT
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { effective } from "./config.ts";
import { cliTranscriptPath, escalationsSince } from "./platform/antigravity-transcript.ts";
import { grokPath } from "./platform/grok-setup.ts";
import { SESSION_ENVS } from "./platform/index.ts";
import { findExecutable } from "./which.ts";

export const SKILL = "delegation-orchestrator";
export const HARNESSES = "worker.headless_harnesses";

export type HarnessName = "codex" | "antigravity" | "claude-code" | "grok";

export type HarnessAccount = {
  name: string;
  cfg: string | null;
  acct: string | null;
};

export type HarnessRun = {
  id: string;
  harness: HarnessName;
  model: string;
  effort: string;
  network: boolean;
  cwd: string;
  started: string;
  executable: [string, ...string[]];
  session?: string | null;
  resume_session?: string | null;
  account?: HarnessAccount | null;
};

export type HarnessOutcome = {
  session: string | null;
  completed: boolean;
  error: string | null;
  reportText: string | null;
  escalations: string[] | null;
  denials: string[];
  missingCompletionError: string;
};

export type HarnessSpec = {
  supportsNetwork: boolean;
  requiresAccount: boolean;
  injectsWorkerNote: boolean;
  injectsWorktreeNote: boolean;
  newSession?: () => string;
  resolveExecutable: () => [string, ...string[]];
  env: (run: HarnessRun) => NodeJS.ProcessEnv;
  startArgs: (dir: string, run: HarnessRun) => string[];
  resumeArgs: (dir: string, run: HarnessRun, session: string) => string[];
  readOutcome: (dir: string, run: HarnessRun) => Promise<HarnessOutcome>;
};

export class UsageError extends Error {}

const errorCode = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const lastLine = (s: string) => s.trimEnd().split(/\r?\n/).at(-1)?.trim() || null;
// An argument error ends in help text: its "error:" line carries the cause. RUST_LOG (environment or codex's own .env) adds log lines: those below ERROR are no cause.
const LOG_NOISE = /^\d{4}-\d\d-\d\dT\S+\s+(?:TRACE|DEBUG|INFO|WARN)\s.*$/gm;

export function stderrCause(s: string): string | null {
  const text = s.replace(LOG_NOISE, "");
  return text.match(/^error: .+$/m)?.[0].trim() ?? lastLine(text);
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (errorCode(e) === "ENOENT") return null;
    throw e;
  }
}

function parseEnvArgv(envVar: string): [string, ...string[]] | null {
  // Tests inject argv because Windows cannot execute a .cmd shim without a shell.
  if (process.env[envVar] === undefined) return null;
  let argv: unknown;
  try {
    argv = JSON.parse(process.env[envVar]!);
  } catch {
    throw new UsageError(`${envVar} must be a JSON argv array`);
  }
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((s) => typeof s === "string") || !argv[0]) {
    throw new UsageError(`${envVar} must be a JSON argv array`);
  }
  return argv as [string, ...string[]];
}

function resolveBin(envVar: string, name: string, { toolsJson = false } = {}): [string, ...string[]] {
  const override = parseEnvArgv(envVar);
  if (override) return override;
  const { exe, shim } = findExecutable(name, { toolsJson });
  if (exe) return [exe];
  if (shim) throw new UsageError(`found only a ${name}.cmd shim on PATH; worker_run requires ${name}.exe`);
  throw new UsageError(`${name} was not found on PATH`);
}

function resolveGrok(): [string, ...string[]] {
  const override = parseEnvArgv("WORKER_RUN_GROK");
  if (override) return override;
  const bin = grokPath();
  if (!bin) throw new UsageError("grok was not found (tools.json, PATH, ~/.grok/bin)");
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(bin)) {
    throw new UsageError("found only a grok.cmd shim on PATH; worker_run requires grok.exe");
  }
  return [bin];
}

function codexCommonArgs(dir: string, run: HarnessRun): string[] {
  return [
    ...run.executable.slice(1),
    "exec",
    "--json",
    "-o",
    path.join(dir, "report.md"),
    "-m",
    run.model,
    "-c",
    `model_reasoning_effort=${run.effort}`,
    "-c",
    `sandbox_workspace_write.network_access=${run.network}`,
    "--approve-for-me", // implies the workspace-write sandbox; codex refuses it beside -s
  ];
}

function findRollout(dir: string, session: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const suffix = `-${session}.jsonl`;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.startsWith("rollout-") && entry.name.endsWith(suffix)) return full;
    if (entry.isDirectory()) {
      const found = findRollout(full, session);
      if (found) return found;
    }
  }
  return null;
}

const ESCALATED_RE = /\bsandbox_permissions\b["'`]?\s*:\s*["'`]require_escalated["'`]/;
const EXEC_SPLIT_RE = /(?=\bexec_command\s*\()/;
const CMD_RE = /\bcmd\b["']?\s*:\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|`((?:\\.|[^`\\])*)`)/;

function extractPartCmd(part: string): string {
  try {
    const parsed = JSON.parse(part) as Record<string, unknown>;
    if (parsed && typeof parsed.cmd === "string") return parsed.cmd;
  } catch {
    /* JS call or non-JSON input */
  }
  const m = CMD_RE.exec(part);
  if (m) {
    if (m[1] !== undefined) return m[1].replace(/\\(["\\])/g, "$1");
    if (m[2] !== undefined) return m[2].replace(/\\(['\\])/g, "$1");
    if (m[3] !== undefined && !m[3].includes("${")) return m[3].replace(/\\([`\\])/g, "$1");
  }
  return part.trim().slice(0, 200);
}

async function readCodexEscalations(session: string | null, started: string): Promise<string[] | null> {
  if (!session) return null;
  const codexHome = process.env.CODEX_HOME ? path.resolve(process.env.CODEX_HOME) : path.join(os.homedir(), ".codex");
  const rollout = findRollout(path.join(codexHome, "sessions"), session);
  if (!rollout) return null;
  const startedMs = Date.parse(started);
  const escalations: string[] = [];
  const lines = createInterface({ input: fs.createReadStream(rollout), crlfDelay: Infinity });
  for await (const line of lines) {
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof row?.timestamp === "string") {
      const rowMs = Date.parse(row.timestamp);
      if (Number.isFinite(rowMs) && Number.isFinite(startedMs) && rowMs < startedMs) continue;
    }
    const item = (row?.type === "response_item" ? row.payload : row) as Record<string, unknown> | undefined;
    if (item?.type !== "custom_tool_call") continue;
    if (typeof item.input === "object" && item.input !== null) {
      const serialized = JSON.stringify(item.input);
      if (!ESCALATED_RE.test(serialized)) continue;
      const obj = item.input as Record<string, unknown>;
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

async function readCodexOutcome(dir: string, run: HarnessRun): Promise<HarnessOutcome> {
  let session: string | null = null,
    turnCompleted = false,
    turnFailed = false;
  let turnError: string | null = null,
    lastError: string | null = null;
  const file = path.join(dir, "events.jsonl");
  if (fs.existsSync(file)) {
    const lines = createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (event?.type === "thread.started" && typeof event.thread_id === "string") session = event.thread_id;
      if (event?.type === "turn.completed") turnCompleted = true;
      if (event?.type === "turn.failed") {
        turnFailed = true;
        const err = event.error as Record<string, unknown> | undefined;
        if (typeof err?.message === "string") turnError = err.message;
      }
      if (event?.type === "error" && typeof event.message === "string") lastError = event.message;
    }
  }
  const completed = turnCompleted && !turnFailed;
  const stderr = readText(path.join(dir, "stderr.log")) ?? "";
  const error = turnError ?? lastError ?? stderrCause(stderr);
  const escalations = await readCodexEscalations(session ?? run.resume_session ?? null, run.started);
  return {
    session,
    completed,
    error,
    reportText: null,
    escalations,
    denials: [],
    missingCompletionError: "missing turn.completed",
  };
}

function agyBaseArgs(run: HarnessRun): string[] {
  return [...run.executable.slice(1), "--input-format", "text", "--output-format", "stream-json", "--model", run.model, "--effort", run.effort, "--sandbox", "--mode", "auto", "--settings", '{"toolPermission":"proceed-in-sandbox"}'];
}

/** Commands agy ran outside its sandbox (delegates to the Antigravity transcript reader). null = no transcript. */
async function readAgyEscalations(session: string | null, started: string): Promise<string[] | null> {
  return session ? escalationsSince(cliTranscriptPath(session), started) : null;
}

async function readAgyOutcome(dir: string, run: HarnessRun): Promise<HarnessOutcome> {
  let session: string | null = null;
  let resultStatus: string | null = null;
  let response: string | null = null;
  let resultError: string | null = null;
  const file = path.join(dir, "events.jsonl");
  if (fs.existsSync(file)) {
    const lines = createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (event?.event === "init" && typeof event.conversation_id === "string") session = event.conversation_id;
      if (event?.event === "result" && event.result && typeof event.result === "object") {
        const res = event.result as Record<string, unknown>;
        if (typeof res.conversation_id === "string") session = res.conversation_id;
        if (typeof res.status === "string") resultStatus = res.status;
        if (typeof res.response === "string") response = res.response;
        if (typeof res.error === "string") resultError = res.error;
        else if (res.error && typeof (res.error as Record<string, unknown>).message === "string") {
          resultError = (res.error as Record<string, unknown>).message as string;
        }
      }
    }
  }
  const stderr = readText(path.join(dir, "stderr.log")) ?? "";
  const denials = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.includes("auto-denied"));
  const hasResponse = response !== null && response.trim().length > 0;
  const completed = resultStatus === "SUCCESS" && hasResponse;
  let error: string | null = null;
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
    missingCompletionError: "missing result event",
  };
}

// PM-session variables every worker drops: every platform's session env + GROK_SESSION_ID (else the kit takes the PM for the worker), T3CODE_* (else session-acct records the PM's T3 thread as the worker's), and any inherited AGENT_PM_KIT_WORKER (set fresh below).
// Shared by all harnesses so a new harness cannot inherit the PM's identity.
const PM_SESSION_ENV = new Set([...SESSION_ENVS, "GROK_SESSION_ID"]);

function workerEnv(run: HarnessRun, strip: ReadonlySet<string> = new Set()): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const win = process.platform === "win32";
  for (const key of Object.keys(env)) {
    const norm = win ? key.toUpperCase() : key; // Windows env keys are case-insensitive
    if (norm === "AGENT_PM_KIT_WORKER" || norm.startsWith("T3CODE_") || PM_SESSION_ENV.has(norm) || strip.has(norm)) delete env[key];
  }
  env.AGENT_PM_KIT_WORKER = run.id; // session-acct.ts tags the worker's session rows with it
  return env;
}

// Claude PM-session variables also stripped from headless claude-code workers; user settings like CLAUDE_CODE_GIT_BASH_PATH stay.
const CLAUDE_STRIP_ENV = new Set([
  "CLAUDECODE",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_TASK_LIST_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CONFIG_DIR",
]);

function claudeEnv(run: HarnessRun): NodeJS.ProcessEnv {
  const env = workerEnv(run, CLAUDE_STRIP_ENV);
  if (run.account?.cfg) env.CLAUDE_CONFIG_DIR = run.account.cfg;
  return env;
}

function claudeBaseArgs(run: HarnessRun): string[] {
  return [...run.executable.slice(1), "-p", "--model", run.model, "--effort", run.effort, "--permission-mode", "auto", "--permission-prompts", "none", "--output-format", "stream-json", "--verbose"];
}

function formatClaudeDenial(entry: unknown): string | null {
  if (!entry || typeof entry !== "object") return null;
  const obj = entry as Record<string, unknown>;
  const tool = typeof obj.tool_name === "string" && obj.tool_name ? obj.tool_name : "unknown";
  const input = obj.tool_input;
  let detail = "";
  if (input && typeof input === "object") {
    const rec = input as Record<string, unknown>;
    if (typeof rec.command === "string" && rec.command) detail = rec.command;
    else if (typeof rec.file_path === "string" && rec.file_path) detail = rec.file_path;
    else detail = JSON.stringify(rec);
  } else if (input !== undefined) {
    detail = typeof input === "string" ? input : JSON.stringify(input);
  }
  detail = detail.replace(/\r?\n/g, " ").slice(0, 200);
  return detail ? `${tool}: ${detail}` : tool;
}

async function readClaudeOutcome(dir: string, _run: HarnessRun): Promise<HarnessOutcome> {
  let initSession: string | null = null;
  let resultSession: string | null = null;
  let sawResult = false;
  let subtype: string | null = null;
  let isError = false;
  let resultText: string | null = null;
  let denials: string[] = [];
  const file = path.join(dir, "events.jsonl");
  if (fs.existsSync(file)) {
    const lines = createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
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
        denials = Array.isArray(event.permission_denials) ? event.permission_denials.map(formatClaudeDenial).filter((s): s is string => s !== null) : [];
      }
    }
  }
  const stderr = readText(path.join(dir, "stderr.log")) ?? "";
  const hasResult = resultText !== null && resultText.trim().length > 0;
  const completed = sawResult && subtype === "success" && !isError && hasResult;
  let error: string | null = null;
  if (!completed) {
    if (!sawResult) error = stderrCause(stderr);
    else if (isError || subtype !== "success") error = (hasResult ? resultText!.trim() : null) ?? subtype ?? stderrCause(stderr);
    else error = denials[0] ?? stderrCause(stderr) ?? "empty result";
  }
  return {
    session: initSession ?? resultSession,
    completed,
    error,
    reportText: resultText,
    denials,
    escalations: [],
    missingCompletionError: "missing result event",
  };
}

// grok prints a note when a model has no effort levels; never a failure cause.
const GROK_EFFORT_NOTE = /^.*has no effort levels; ignoring\s*$/gm;
const GROK_DENIAL_RE = /permission required:.*was not run/;

function grokArgs(run: HarnessRun, flag: "-s" | "-r", session: string): string[] {
  return [...run.executable.slice(1), "-p", "-", "--cwd", run.cwd, "--trust", "-m", run.model, "--effort", run.effort, flag, session, "--always-approve", "--deny", "Bash(git push*)", "--no-subagents", "--no-memory", "--no-auto-update", "--output-format", "json"];
}

async function readGrokOutcome(dir: string, run: HarnessRun): Promise<HarnessOutcome> {
  const raw = readText(path.join(dir, "events.jsonl")) ?? "";
  let obj: Record<string, unknown> | null = null;
  if (raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      /* truncated or non-JSON stdout */
    }
  }
  const parsedSession = typeof obj?.session_id === "string" && obj.session_id ? obj.session_id : typeof obj?.sessionId === "string" && obj.sessionId ? obj.sessionId : null;
  const stopReason = typeof obj?.stopReason === "string" ? obj.stopReason : null;
  const subtype = typeof obj?.subtype === "string" ? obj.subtype : null;
  const isError = obj?.is_error === true;
  const resultText = typeof obj?.result === "string" ? obj.result : null;
  const stderr = readText(path.join(dir, "stderr.log")) ?? "";
  const cleanStderr = stderr.replace(GROK_EFFORT_NOTE, "");
  const denials = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => GROK_DENIAL_RE.test(line));
  const hasResult = resultText !== null && resultText.trim().length > 0;
  // exit 0 also covers refused approvals, model refusals and token cuts
  const completed = obj !== null && stopReason === "end_turn" && subtype === "success" && !isError && hasResult;
  let error: string | null = null;
  if (!completed) {
    if (!obj) {
      error = denials[0] ?? stderrCause(cleanStderr);
    } else if (stopReason !== "end_turn") {
      const tag = stopReason ? `stopReason ${stopReason}` : "unknown stopReason";
      const detail = denials[0] ?? (hasResult ? lastLine(resultText!) : null) ?? stderrCause(cleanStderr);
      error = detail ? `${tag}: ${detail}` : tag;
    } else if (isError || subtype !== "success") {
      error = (hasResult ? resultText!.trim() : null) ?? subtype ?? stderrCause(cleanStderr) ?? "grok error";
    } else {
      error = denials[0] ?? stderrCause(cleanStderr) ?? "empty result";
    }
  }
  return {
    session: parsedSession ?? run.session ?? run.resume_session ?? null,
    completed,
    error,
    reportText: resultText,
    denials,
    escalations: [],
    missingCompletionError: "missing result json",
  };
}

export const HARNESS_TABLE: Record<HarnessName, HarnessSpec> = {
  codex: {
    supportsNetwork: true,
    requiresAccount: false,
    injectsWorkerNote: true,
    injectsWorktreeNote: true,
    resolveExecutable: () => resolveBin("WORKER_RUN_CODEX", "codex"),
    env: (run) => workerEnv(run),
    startArgs: (dir, run) => [...codexCommonArgs(dir, run), "-C", run.cwd, "-"],
    resumeArgs: (dir, run, session) => [...codexCommonArgs(dir, run), "resume", session, "-"],
    readOutcome: readCodexOutcome,
  },
  antigravity: {
    supportsNetwork: false,
    requiresAccount: false,
    injectsWorkerNote: false,
    injectsWorktreeNote: true,
    resolveExecutable: () => resolveBin("WORKER_RUN_AGY", "agy"),
    env: (run) => ({ ...workerEnv(run), AGY_CLI_DISABLE_AUTO_UPDATE: "true" }),
    startArgs: (_dir, run) => agyBaseArgs(run),
    resumeArgs: (_dir, run, session) => [...agyBaseArgs(run), "--conversation", session],
    readOutcome: readAgyOutcome,
  },
  "claude-code": {
    supportsNetwork: false,
    requiresAccount: true,
    injectsWorkerNote: false,
    injectsWorktreeNote: false,
    resolveExecutable: () => resolveBin("WORKER_RUN_CLAUDE", "claude", { toolsJson: true }),
    env: claudeEnv,
    startArgs: (_dir, run) => claudeBaseArgs(run),
    resumeArgs: (_dir, run, session) => [...claudeBaseArgs(run), "--resume", session],
    readOutcome: readClaudeOutcome,
  },
  grok: {
    supportsNetwork: false,
    requiresAccount: false,
    injectsWorkerNote: true,
    injectsWorktreeNote: true,
    newSession: () => crypto.randomUUID(),
    resolveExecutable: resolveGrok,
    env: (run) => ({ ...workerEnv(run), GROK_ASK_USER_QUESTION: "0" }),
    startArgs: (_dir, run) => grokArgs(run, "-s", run.session!),
    resumeArgs: (_dir, run, session) => grokArgs(run, "-r", session),
    readOutcome: readGrokOutcome,
  },
};

export function isHarnessName(name: string): name is HarnessName {
  return Object.hasOwn(HARNESS_TABLE, name);
}

/** The line that sets worker.headless_harnesses to this list. */
export function configCommand(root: string, harnesses: string[]): string {
  const file = path.join(root, "tools", "config.mjs").split(path.sep).join("/");
  const quoted = file.includes("'") ? `"${file}"` : `'${file}'`;
  return `node ${quoted} set ${HARNESSES} '${JSON.stringify(harnesses)}'`;
}

/** Per-harness status: enabled in worker.headless_harnesses, resolved executable or UsageError reason. */
export function harnessStatus(): Array<{ name: HarnessName; on: boolean; exe: string | null; missing: string | null }> {
  const value = effective(SKILL)[HARNESSES];
  const allowed: string[] = Array.isArray(value) ? value : [];
  return (Object.entries(HARNESS_TABLE) as Array<[HarnessName, HarnessSpec]>).map(([name, spec]) => {
    try {
      return { name, on: allowed.includes(name), exe: spec.resolveExecutable().join(" "), missing: null };
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      return { name, on: allowed.includes(name), exe: null, missing: e.message };
    }
  });
}
