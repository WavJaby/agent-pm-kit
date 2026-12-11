// SPDX-License-Identifier: MIT
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NODE_MIN } from "./node-guard.ts";
import { findExecutable } from "./which.ts";
import { runBounded, toolArgv } from "./run-tool.mjs";

export const TAGS = ["rules-not-followed", "session-note-missing", "stop-loop-or-block", "slow-session", "quota-wrong", "routing-or-dispatch", "docs-state-wrong", "links-broken", "memory-wrong", "intake-or-search", "language"] as const;
export type Tag = (typeof TAGS)[number];
export type Status = "pass" | "warn" | "fail" | "not tested";
export type Group = "base" | "rules" | "links" | "jobs" | "quota" | "routing" | "store" | "conflicts" | "selftests";
export type Fix = { kind: "offer" | "report"; action: string; owner: string };
export type Outcome = { status: Status; reason?: string; detail?: unknown; fix?: Fix };
export type Ctx = { root: string; state: string; cfg: string; cwd: string; uv: string | null; probePoll: boolean; since: string | null; signal: AbortSignal };
export type Check = { id: string; group: Group; cost: "ro" | "poll" | "slow"; timeoutMs: number; symptoms: readonly Tag[]; fix: Fix; run(ctx: Ctx): Promise<Outcome> };

const VERSION_TIMEOUT_MS = 30_000;
const PREREQ_TIMEOUT_MS = VERSION_TIMEOUT_MS * 2;
const PLUGIN_VALIDATE_TIMEOUT_MS = 60_000;
const SELFTEST_TIMEOUT_MS = 600_000;
const SELFTEST_TAIL = 800; // chars; the row detail must stay an object (rc + label feed the report), so far under the runner's detail bound even when JSON-escaped
const HOOK_LOG_KEEP = 200;
const HOOK_LOG_TAIL_BYTES = HOOK_LOG_KEEP * 4096; // <= 200 bounded hook-error rows, each below 4 KiB after JSON escaping
const SELFTEST_FIX: Fix = { kind: "report", action: "File the report; failed selftests are reported, not fixed here.", owner: "agent-pm-kit" };

export type Row = { id: string; group: Group; status: Status; reason: string | null; detail: unknown; seconds: number; cost: Check["cost"]; symptoms: readonly Tag[]; fix: Fix | null; was?: Status };
export type Result = { version: string; started: string; seconds: number; host: { os: string; release: string; arch: string; node: string }; counts: Record<Status, number>; checks: Row[] };

const prereqFix: Fix = {
  kind: "report",
  action: "Install missing prerequisites: uv https://docs.astral.sh/uv/, Node 22+ https://nodejs.org, git https://git-scm.com, Claude Code https://code.claude.com/docs/en/setup",
  owner: "user",
};
const validateFix: Fix = { kind: "report", action: "/plugin -> agent-pm-kit -> update, then restart Claude Code", owner: "agent-pm-kit" };
const hookFix: Fix = { kind: "report", action: "File the rows with the doctor report.", owner: "agent-pm-kit" };

const VERSIONED_TOOLS = ["uv", "claude", "git", "node"] as const;
type VersionedTool = (typeof VERSIONED_TOOLS)[number];
type ToolVersion = { version: string; warning: string | null; found: boolean; shim: boolean };

function lastLine(text: string): string {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
}

function lines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function cmdArgv(exe: string, args: string[]): string[] | null {
  if (process.platform !== "win32" || !exe.toLowerCase().endsWith(".cmd")) return [exe, ...args];
  if ([exe, ...args].some((part) => /["%]/.test(part))) return null;
  const command = `""${exe}" ${args.map((arg) => `"${arg}"`).join(" ")}"`;
  return [process.env.ComSpec || "cmd.exe", "/d", "/s", "/c", command];
}

async function commandVersion(exe: string | null, shim: string | null, args: string[], ctx: Ctx): Promise<ToolVersion> {
  const file = exe ?? shim;
  if (!file) return { version: "missing", warning: null, found: false, shim: false };
  const argv = cmdArgv(file, args);
  if (!argv) return { version: "missing", warning: "path not safe for cmd.exe", found: true, shim: true };
  const result = await runBounded(argv, { timeoutMs: VERSION_TIMEOUT_MS, signal: ctx.signal, windowsVerbatimArguments: shim !== null && process.platform === "win32" });
  const version = lastLine(`${result.stdout}\n${result.stderr}`);
  const warning = result.timedOut ? "version timed out" : result.status !== 0 || !version ? "version unavailable" : null;
  return { version: version || "missing", warning, found: true, shim: shim !== null };
}

async function runPrereq(ctx: Ctx): Promise<Outcome> {
  const tools: Record<VersionedTool, { exe: string | null; shim: string | null }> = {
    uv: { exe: ctx.uv, shim: null },
    claude: findExecutable("claude"),
    git: findExecutable("git"),
    node: findExecutable("node"),
  };
  const [uv, claude, git, node] = await Promise.all([
    commandVersion(tools.uv.exe, tools.uv.shim, ["--version"], ctx),
    commandVersion(tools.claude.exe, tools.claude.shim, ["--version"], ctx),
    commandVersion(tools.git.exe, tools.git.shim, ["--version"], ctx),
    commandVersion(tools.node.exe, tools.node.shim, ["--version"], ctx),
  ]);
  const versions: Record<VersionedTool, ToolVersion> = { uv, claude, git, node };
  const missing = VERSIONED_TOOLS.filter((name) => !versions[name].found);
  const warnings = VERSIONED_TOOLS.filter((name) => versions[name].warning).map((name) => `${name}: ${versions[name].warning}`);
  if (claude.shim) warnings.push("claude.cmd shim");

  let nodeMajor: number | null = null;
  const parsedNode = /(?:^|\s)v?(\d+)\./.exec(node.version);
  if (parsedNode) nodeMajor = Number(parsedNode[1]);
  if (node.found && nodeMajor === null) warnings.push("node: version unavailable");
  if (nodeMajor !== null && nodeMajor < NODE_MIN) missing.push("node");

  let python = "missing";
  if (ctx.uv) {
    const found = await runBounded([ctx.uv, "python", "find"], { timeoutMs: VERSION_TIMEOUT_MS, signal: ctx.signal });
    const executable = found.status === 0 && !found.timedOut ? lines(found.stdout)[0] ?? "" : "";
    if (executable) {
      const py = await runBounded([executable, "--version"], { timeoutMs: VERSION_TIMEOUT_MS, signal: ctx.signal });
      python = lastLine(`${py.stdout}\n${py.stderr}`) || "missing";
      if (py.timedOut || py.status !== 0 || python === "missing") warnings.push("python: version unavailable");
    }
  }
  if (python === "missing") warnings.push("python not found");

  const osName = `${os.type()} ${os.release()} (${os.machine()})`;
  const versionText = (value: ToolVersion) => value.version === "missing" ? "missing" : value.version;
  const detail = {
    os: osName,
    node: `v${process.versions.node}`,
    nodeProcess: { executable: process.execPath, version: process.versions.node },
    pathNode: versionText(node),
    uv: versionText(uv),
    claude: `${versionText(claude)}${claude.shim ? " (claude.cmd)" : ""}`,
    git: versionText(git),
    python: python === "missing" ? "missing" : python.replace(/^Python\s+/i, ""),
    warnings,
  };
  if (missing.length) return { status: "fail", reason: `missing: ${[...new Set(missing)].join(", ")}${warnings.length ? `; ${warnings.join("; ")}` : ""}`, detail };
  if (warnings.length) return { status: "warn", reason: warnings.join("; "), detail };
  return { status: "pass", reason: "all prerequisites found", detail };
}

async function runPluginValidate(ctx: Ctx): Promise<Outcome> {
  const claude = findExecutable("claude");
  const exe = claude.exe ?? claude.shim;
  if (!exe) return { status: "not tested", reason: "claude not found" };
  const argv = cmdArgv(exe, ["plugin", "validate", ctx.root]);
  if (!argv) return { status: "not tested", reason: "path not safe for cmd.exe" };
  const result = await runBounded(argv, { timeoutMs: PLUGIN_VALIDATE_TIMEOUT_MS, signal: ctx.signal, windowsVerbatimArguments: claude.shim !== null && process.platform === "win32" });
  const output = `${result.stdout}${result.stderr ? `${result.stdout.endsWith("\n") ? "" : "\n"}${result.stderr}` : ""}`;
  if (result.status === 0 && !result.timedOut) return { status: "pass", reason: lastLine(output) || "plugin validate passed", detail: { stdout: result.stdout, stderr: result.stderr } };
  if (!result.timedOut && /unknown (?:command|option)|unrecognized (?:command|option)|not a valid command/i.test(output)) {
    const version = await commandVersion(claude.exe, claude.shim, ["--version"], ctx);
    return { status: "not tested", reason: `claude ${version.version} has no plugin validate`, detail: { stdout: result.stdout, stderr: result.stderr } };
  }
  const reason = result.timedOut ? `timeout ${PLUGIN_VALIDATE_TIMEOUT_MS / 1000} s` : lastLine(output) || `claude plugin validate failed (${result.status ?? "error"})`;
  return { status: "fail", reason, detail: { stdout: result.stdout, stderr: result.stderr } };
}

type HookErrorRow = { t: string; hook?: string; msg?: string; version?: string };

async function readTail(file: string): Promise<string> {
  const handle = await fs.promises.open(file, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, HOOK_LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

async function runHookErrors(ctx: Ctx): Promise<Outcome> {
  const plugin = JSON.parse(await fs.promises.readFile(path.join(ctx.root, ".claude-plugin", "plugin.json"), "utf8")) as { version?: string };
  let text: string;
  try {
    text = await readTail(path.join(ctx.state, "hook-errors.log"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "pass", reason: "no hook error log" };
    throw error;
  }
  const rows = text.split(/\r?\n/).flatMap((line) => {
    if (!line) return [];
    try {
      const row = JSON.parse(line) as HookErrorRow;
      return typeof row.t === "string" ? [row] : [];
    } catch { return []; }
  });
  const current = rows.filter((row) => row.version === plugin.version).slice(-HOOK_LOG_KEEP).sort((a, b) => a.t.localeCompare(b.t));
  if (!current.length) return { status: "pass", reason: "no hook errors for this version" };
  const oldest = current[0]!;
  const newest = current.at(-1)!;
  const recent = current.slice(-20);
  return {
    status: "warn",
    reason: `${current.length} since ${oldest.t}; newest ${newest.hook ?? "unknown"}: ${newest.msg ?? ""}`,
    detail: { rows: recent },
  };
}

type SelftestSpec = { label: string; id: string; script?: string; args?: string[]; nodeTests?: boolean; fakePath?: string };

const SHIPPED_SELFTESTS: SelftestSpec[] = [
  { label: "quota_sample", id: "quota-sample", script: "skills/delegation-orchestrator/scripts/quota_sample.py", args: ["--selftest"] },
  { label: "usage_refresh", id: "usage-refresh", script: "skills/delegation-orchestrator/scripts/usage_refresh.py", args: ["--selftest"] },
  { label: "accounts", id: "accounts", script: "tools/accounts.py", args: ["--selftest"] },
  { label: "export_usage", id: "export-usage", script: "skills/delegation-orchestrator/scripts/export_usage.py", args: ["--selftest"] },
  { label: "setup", id: "setup", script: "tools/setup.py", args: ["--selftest"] },
  { label: "project-docs", id: "project-docs", script: "skills/project-docs/tools/selftest.py" },
  { label: "quota_report_check", id: "quota-report-check", script: "skills/delegation-orchestrator/scripts/quota_report_check.py", args: ["--selftest"] },
  { label: "test_parity", id: "test-parity", script: "tests/test_parity.py" },
  { label: "test_schedule", id: "test-schedule", script: "tests/test_schedule.py" },
  { label: "node tests", id: "node-tests", nodeTests: true },
];

function selftestCheck(spec: SelftestSpec): Check {
  return {
    id: `selftest:${spec.id}`,
    group: "selftests",
    cost: "slow",
    timeoutMs: SELFTEST_TIMEOUT_MS,
    symptoms: [],
    fix: SELFTEST_FIX,
    run: async (ctx) => {
      if (!ctx.uv) return { status: "not tested", reason: "uv not found" };
      let argv: string[];
      if (spec.fakePath) argv = [process.execPath, spec.fakePath];
      else if (spec.nodeTests) {
        const testDir = path.join(ctx.root, "tests");
        let tests: string[] = [];
        try { tests = fs.readdirSync(testDir).filter((file) => file.endsWith(".mjs") && file !== "harness.mjs").sort().map((file) => path.join(testDir, file)); } catch { }
        if (!tests.length) return { status: "not tested", reason: "no shipped tests" };
        argv = [process.execPath, "--test", ...tests];
      } else {
        const script = path.join(ctx.root, spec.script!);
        argv = toolArgv(script, spec.args ?? []);
      }
      const result = await runBounded(argv, { cwd: os.tmpdir(), timeoutMs: SELFTEST_TIMEOUT_MS, signal: ctx.signal });
      const rc: number | "timeout" | "error" = result.timedOut ? "timeout" : result.status ?? "error";
      const outLines = lines(result.stdout);
      const errLines = lines(result.stderr);
      const allLines = [...outLines, ...errLines];
      let verdict = "";
      if (rc === 0) verdict = [...allLines].reverse().find((line) => /\b(PASS|FAIL|OK|FAILED|pass|fail)\b/.test(line)) ?? allLines.at(-1) ?? "";
      else if (rc === "timeout") verdict = "timeout";
      else {
        verdict = errLines.at(-1) ?? outLines.at(-1) ?? result.error ?? "";
        if (/^Node\.js v/.test(verdict)) verdict = [...errLines].reverse().find((line) => /^(?:[\w.]+)?(?:Error|Exception|Failure):/.test(line)) ?? verdict;
      }
      return {
        status: rc === 0 ? "pass" : "fail",
        reason: verdict || (rc === 0 ? "passed" : String(rc)),
        detail: { label: spec.label, rc, tail: `${result.stdout}\n${result.stderr}`.trim().slice(-SELFTEST_TAIL) },
      };
    },
  };
}

const BASE_CHECKS: Check[] = [
  {
    id: "prereq", group: "base", cost: "ro", timeoutMs: PREREQ_TIMEOUT_MS, symptoms: [], fix: prereqFix, run: runPrereq,
  },
  {
    id: "plugin-validate", group: "base", cost: "ro", timeoutMs: PLUGIN_VALIDATE_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"], fix: validateFix, run: runPluginValidate,
  },
  {
    id: "hook-errors", group: "base", cost: "ro", timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["session-note-missing", "stop-loop-or-block", "slow-session", "language", "docs-state-wrong"], fix: hookFix, run: runHookErrors,
  },
];

export const CHECKS: Check[] = [...BASE_CHECKS, ...SHIPPED_SELFTESTS.map(selftestCheck)];

export function checksForRoot(root: string, fakeSelftests: string[] = []): Check[] {
  if (fakeSelftests.length) {
    const fakes = fakeSelftests.map((file) => {
      const label = path.basename(file, path.extname(file));
      const id = label.toLowerCase().replace(/[^a-z0-9:-]+/g, "-").replace(/^-+|-+$/g, "");
      return selftestCheck({ label, id, fakePath: path.resolve(file) });
    });
    return [...BASE_CHECKS, ...fakes];
  }
  const testsDir = path.join(root, "tests");
  const nodeTestFiles = (() => {
    try { return fs.readdirSync(testsDir).filter((file) => file.endsWith(".mjs") && file !== "harness.mjs"); } catch { return []; }
  })();
  return [
    ...BASE_CHECKS,
    ...SHIPPED_SELFTESTS.filter((spec) => spec.nodeTests ? nodeTestFiles.length > 0 : fs.existsSync(path.join(root, spec.script!))).map(selftestCheck),
  ];
}

export function validateRegistry(checks: readonly Check[]): void {
  const ids = new Set<string>();
  for (const check of checks) {
    if (!/^[a-z0-9:-]+$/.test(check.id)) throw new Error(`invalid id ${check.id}`);
    if (ids.has(check.id)) throw new Error(`duplicate id ${check.id}`);
    ids.add(check.id);
    for (const symptom of check.symptoms) if (!(TAGS as readonly string[]).includes(symptom)) throw new Error(`${check.id}: unknown symptom ${symptom}`);
    if (check.fix.kind !== "offer" && check.fix.kind !== "report") throw new Error(`${check.id}: invalid fix kind ${check.fix.kind}`);
    if (!Number.isFinite(check.timeoutMs) || check.timeoutMs <= 0) throw new Error(`${check.id}: timeout must be > 0`);
  }
}
