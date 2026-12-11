// SPDX-License-Identifier: MIT
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NODE_MIN } from "./node-guard.ts";
import { findExecutable } from "./which.ts";
import { runBounded, toolArgv } from "./run-tool.mjs";
import { configCommand, harnessStatus, type HarnessName } from "./worker-harness.ts";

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
const RO_CHECK_TIMEOUT_MS = 60_000;
const SELFTEST_TIMEOUT_MS = 600_000;
const UNPARSEABLE_SNIPPET_MAX = 120;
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
const migrationsStaticFix: Fix = { kind: "offer", action: 'Run migrate.py plan <ID> --project "<cwd>", then migrate.py apply <ID> --project "<cwd>" on the user\'s yes (apply restores on failure).', owner: "agent-pm-kit" };
const rulesClaudeStaticFix: Fix = { kind: "offer", action: 'Run setup.py backup --config-dir "<cfg>", then setup.py apply --choice import --config-dir "<cfg>" (or /agent-pm-kit:setup if not set up).', owner: "agent-pm-kit" };
const rulesCodexStaticFix: Fix = { kind: "offer", action: "Run setup.py backup --platform codex, then setup.py apply --platform codex --choice import.", owner: "agent-pm-kit" };
const rulesAgyStaticFix: Fix = { kind: "offer", action: "Run setup.py backup --platform antigravity, then setup.py apply --platform antigravity --choice import.", owner: "agent-pm-kit" };
const configLinksStaticFix: Fix = { kind: "offer", action: 'Run node "<state>/launch.mjs" config-links relink.', owner: "agent-pm-kit" };
const scheduledJobsStaticFix: Fix = { kind: "offer", action: "Run schedule.py install --job <job> on the user's yes.", owner: "agent-pm-kit" };
const personalStoreStaticFix: Fix = { kind: "report", action: "Edit or delete the named entry, then run personal.py sync.", owner: "user" };
const harnessesStaticFix: Fix = { kind: "offer", action: "Remove missing harnesses from worker.headless_harnesses with config.py set, or install the CLI and sign in.", owner: "agent-pm-kit" };
const routingOfferStaticFix: Fix = { kind: "offer", action: "Run route.py offer --refresh (network: agy models).", owner: "agent-pm-kit" };

export type RunOutput = { status: number | null; stdout: string; stderr: string; timedOut?: boolean; error?: string | null };
export type FixCtx = { root?: string; state?: string; cfg?: string; cwd?: string };
export type HarnessRow = { name: HarnessName; on: boolean; exe: string | null; missing: string | null };

const MIGRATION_REFUSAL_RE = /\bmigration\s+([0-9]+(?:\.[0-9]+)*_[a-z0-9_]+)\b/i;
const MANUAL_LINK_ACTIONS: Record<string, string> = {
  "real-dir": "move its contents into the primary or aside, then rerun",
  differs: "keep one copy and copy it over the other, then rerun",
  "foreign-link": "points elsewhere; inspect or remove the link, then rerun",
  "type-mismatch": "file/dir kind differs; inspect or move it aside, then rerun",
};

function q(value: string): string {
  return `"${value}"`;
}

function uvCmd(ctx: FixCtx | undefined, relScript: string, args: string[] = []): string {
  const script = ctx?.root ? path.join(ctx.root, relScript) : relScript;
  return ["uv", "run", "--no-project", "--quiet", q(script), ...args].join(" ");
}

function needsUv(run: (ctx: Ctx) => Promise<Outcome>): (ctx: Ctx) => Promise<Outcome> {
  return (ctx) => ctx.uv ? run(ctx) : Promise.resolve({ status: "not tested", reason: "uv not found" });
}

function migrationsFix(ids: string[], ctx?: FixCtx): Fix {
  const cwd = ctx?.cwd ?? ".";
  const steps = ids.map((id) => `${uvCmd(ctx, "tools/migrate.py", ["plan", id, "--project", q(cwd)])} (show plan), then ${uvCmd(ctx, "tools/migrate.py", ["apply", id, "--project", q(cwd)])} on the user's yes (apply restores on failure)`);
  return { kind: "offer", action: steps.join("; "), owner: "agent-pm-kit" };
}

function migrationRefusal(out: RunOutput, ctx?: FixCtx): Outcome | null {
  if (out.status === 0) return null;
  for (const line of lines(out.stderr)) {
    const match = MIGRATION_REFUSAL_RE.exec(line);
    if (match) return { status: "warn", reason: line, detail: { migration: match[1] }, fix: migrationsFix([match[1]!], ctx) };
  }
  return null;
}

function parseJson(stdout: string): { ok: true; value: unknown } | { ok: false; outcome: Outcome } {
  try {
    return { ok: true, value: JSON.parse(stdout) };
  } catch {
    const snippet = stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX);
    return { ok: false, outcome: { status: "fail", reason: `check error: unparseable output: ${snippet}` } };
  }
}

function failOutput(out: RunOutput): Outcome {
  if (out.timedOut) return { status: "fail", reason: `timeout ${RO_CHECK_TIMEOUT_MS / 1000} s` };
  const reason = lastLine(out.stderr) || lastLine(out.stdout) || out.error || `exit ${out.status ?? "error"}`;
  return { status: "fail", reason };
}

function readJsonFile(file: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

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

export function classifyMigrations(out: RunOutput, ctx?: FixCtx): Outcome {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!Array.isArray(parsed.value)) return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  const ids = parsed.value.map((row) => (row && typeof row === "object" && typeof (row as Record<string, unknown>).id === "string") ? (row as Record<string, unknown>).id as string : "").filter(Boolean);
  if (!parsed.value.length) return { status: "pass", reason: "no pending migrations", detail: { pending: [] } };
  const listed = ids.length ? ids : parsed.value.map((_, index) => `#${index + 1}`);
  return { status: "warn", reason: `pending: ${listed.join(", ")}`, detail: { pending: listed }, fix: migrationsFix(listed, ctx) };
}

const runMigrations = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "migrate.py"), ["list", "--project", ctx.cwd]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyMigrations(result, ctx);
});

export function classifyRulesClaude(out: RunOutput, setupRecord: Record<string, unknown> | null, ctx?: FixCtx): Outcome {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!Array.isArray(parsed.value)) return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  if (!setupRecord || typeof setupRecord.choice !== "string") {
    return { status: "warn", reason: "setup not run", fix: { kind: "offer", action: "/agent-pm-kit:setup", owner: "agent-pm-kit" } };
  }
  if (setupRecord.choice === "skip") return { status: "pass", reason: "declined in setup", detail: "declined in setup" };
  const rows = parsed.value as Array<Record<string, unknown>>;
  const foreign = rows.filter((row) => row?.status === "foreign");
  const missingCore = rows.filter((row) => !row?.module && row?.status !== "foreign" && row?.status !== "imported");
  const cfg = ctx?.cfg ?? "";
  if (missingCore.length) {
    const rules = [...new Set(missingCore.map((row) => String(row.rule ?? "unknown")))];
    const action = `${uvCmd(ctx, "tools/setup.py", ["backup", "--config-dir", q(cfg)])}, then ${uvCmd(ctx, "tools/setup.py", ["apply", "--choice", "import", "--config-dir", q(cfg)])}`;
    return { status: "warn", reason: "rules link lost", detail: { missing: rules.slice(0, 10) }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  if (foreign.length) {
    const paths = foreign.map((row) => String(row.path ?? row.rule ?? "unknown"));
    const rulesDir = ctx?.state ? path.join(ctx.state, "rules") : "<state>/rules";
    return {
      status: "warn",
      reason: `foreign file ${paths[0]} in the installed rules`,
      detail: { foreign: paths.slice(0, 10) },
      fix: { kind: "report", action: `Move or remove foreign file(s) from ${rulesDir}: ${paths.slice(0, 5).join(", ")}`, owner: "user" },
    };
  }
  return { status: "pass", reason: "all core rules imported", detail: { coreRows: rows.filter((row) => !row?.module).length } };
}

const runRulesClaude = needsUv(async (ctx) => {
  const setupRecord = readJsonFile(path.join(ctx.state, "setup.json"));
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), ["compare", "--config-dir", ctx.cfg]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesClaude(result, setupRecord, ctx);
});

export function classifyRulesCodex(out: RunOutput, ctx?: FixCtx): Outcome {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || typeof (parsed.value as Record<string, unknown>).present !== "boolean") {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value as Record<string, unknown>;
  if (!data.present) return { status: "not tested", reason: "no Codex home" };
  const recorded = data.recorded as Record<string, unknown> | null | undefined;
  if (!recorded) return { status: "pass", reason: "not chosen in setup" };
  if (recorded.choice === "skip") return { status: "pass", reason: "declined in setup" };
  const homes = Array.isArray(data.homes) ? data.homes as Array<Record<string, unknown>> : [];
  const conflicts = homes.filter((home) => home?.override === "conflict");
  if (conflicts.length) {
    const dirs = conflicts.map((home) => String(home.dir ?? "unknown"));
    return {
      status: "fail",
      reason: `conflict in ${dirs.join(", ")} (AGENTS.override.md is not ours)`,
      detail: { conflicts: dirs },
      fix: { kind: "report", action: "Merge your AGENTS.override.md into AGENTS.md or move it aside, then rerun setup.", owner: "user" },
    };
  }
  const changed = homes.filter((home) => home?.agents_md_changed === true).map((home) => String(home.dir ?? "unknown"));
  const absent = homes.filter((home) => home?.override === "absent").map((home) => String(home.dir ?? "unknown"));
  const olderSame = homes.flatMap((home) => {
    const list = Array.isArray(home?.older_pm_kit) ? home.older_pm_kit as Array<Record<string, unknown>> : [];
    return list.filter((row) => row?.match === "same").map((row) => ({ dir: String(home.dir ?? "unknown"), section: String(row.section ?? "") }));
  });
  if (changed.length || absent.length || olderSame.length) {
    const parts: string[] = [];
    if (changed.length) parts.push("AGENTS.md changed since setup");
    if (absent.length) parts.push("AGENTS.override.md absent");
    if (olderSame.length) parts.push(`older pm-kit section(s) in AGENTS.md: ${olderSame.slice(0, 3).map((row) => row.section).join(", ")}`);
    const action = `${uvCmd(ctx, "tools/setup.py", ["backup", "--platform", "codex"])}, then ${uvCmd(ctx, "tools/setup.py", ["apply", "--platform", "codex", "--choice", "import"])}`;
    return { status: "warn", reason: parts.join("; "), detail: { changed, absent, olderSame: olderSame.slice(0, 10) }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  return { status: "pass", reason: "Codex rules up to date", detail: { homes: homes.length } };
}

const runRulesCodex = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), ["compare", "--platform", "codex"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesCodex(result, ctx);
});

export function classifyRulesAntigravity(out: RunOutput, ctx?: FixCtx): Outcome {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || typeof (parsed.value as Record<string, unknown>).present !== "boolean") {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value as Record<string, unknown>;
  if (!data.present) return { status: "not tested", reason: "no ~/.gemini" };
  const recorded = data.recorded as Record<string, unknown> | null | undefined;
  if (!recorded) return { status: "pass", reason: "not chosen in setup" };
  if (recorded.choice === "skip") return { status: "pass", reason: "declined in setup" };
  const files = Array.isArray(data.files) ? data.files as Array<Record<string, unknown>> : [];
  const t3 = Array.isArray(data.t3) ? data.t3 as Array<Record<string, unknown>> : [];
  // agy_paths() lists every shared rule and every module (including unselected or pm/ ones, which stay absent); check absent only for recorded shared/ stems + personal.
  const expected = Array.isArray(recorded.rules) && recorded.rules.length
    ? new Set([...recorded.rules.filter((name): name is string => typeof name === "string" && name.startsWith("shared/")).map((name) => name.slice("shared/".length)), "personal"])
    : null;
  const fileConflicts = files.filter((row) => row?.status === "conflict");
  const t3Conflicts = t3.filter((row) => row?.status === "conflict");
  if (fileConflicts.length || t3Conflicts.length) {
    const names = [...fileConflicts.map((row) => String(row.rule ?? row.path ?? "unknown")), ...t3Conflicts.map((row) => String(row.path ?? row.dir ?? "t3"))];
    return {
      status: "fail",
      reason: `conflict: ${names.slice(0, 3).join(", ")}`,
      detail: { fileConflicts: fileConflicts.map((row) => row.path), t3Conflicts: t3Conflicts.map((row) => row.path) },
      fix: { kind: "report", action: "Move conflicting rule file(s) aside or fix unparseable T3 rules.json, then rerun setup.", owner: "user" },
    };
  }
  const absentFiles = files.filter((row) => row?.status === "absent" && (expected === null || expected.has(String(row.rule ?? ""))));
  const missingT3 = t3.filter((row) => row?.status === "missing");
  if (absentFiles.length || missingT3.length) {
    const parts: string[] = [];
    if (absentFiles.length) parts.push(`absent rule(s): ${absentFiles.slice(0, 5).map((row) => String(row.rule ?? "unknown")).join(", ")}`);
    if (missingT3.length) parts.push(`T3 rules.json missing entry (${missingT3.length})`);
    const action = `${uvCmd(ctx, "tools/setup.py", ["backup", "--platform", "antigravity"])}, then ${uvCmd(ctx, "tools/setup.py", ["apply", "--platform", "antigravity", "--choice", "import"])}`;
    return {
      status: "warn",
      reason: parts.join("; "),
      detail: { absent: absentFiles.map((row) => row.rule), t3Missing: missingT3.map((row) => row.dir) },
      fix: { kind: "offer", action, owner: "agent-pm-kit" },
    };
  }
  return { status: "pass", reason: "Antigravity rules up to date", detail: { files: files.filter((row) => row?.status === "ours").length, t3: t3.length } };
}

const runRulesAntigravity = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), ["compare", "--platform", "antigravity"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesAntigravity(result, ctx);
});

export function classifyConfigLinks(out: RunOutput, hasManifest: boolean, ctx?: FixCtx): Outcome {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) {
    if (!out.timedOut && (out.status === 2 || /is not a config dir/i.test(out.stderr))) {
      return {
        status: "warn",
        reason: lastLine(out.stderr) || "primary no longer a discovered config dir",
        detail: { rc: out.status },
        fix: { kind: "report", action: "Rerun /agent-pm-kit:setup step 6 to pick an existing primary config dir.", owner: "user" },
      };
    }
    return failOutput(out);
  }
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || typeof (parsed.value as Record<string, unknown>).needed !== "boolean") {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value as Record<string, unknown>;
  const dirs = Array.isArray(data.dirs) ? data.dirs : [];
  if (!data.needed) return { status: "pass", reason: "one config dir", detail: { dirs: dirs.length } };
  if (!hasManifest) return { status: "pass", reason: `${dirs.length} config dirs, not linked (setup step 6)`, detail: { dirs: dirs.length, linked: false } };
  const mirrors = Array.isArray(data.mirrors) ? data.mirrors as Array<Record<string, unknown>> : [];
  const excluded = mirrors.filter((mirror) => Boolean(mirror?.excluded)).map((mirror) => ({ dir: String(mirror.dir ?? "unknown"), reason: String(mirror.excluded) }));
  const unlinked = mirrors.filter((mirror) => !mirror?.excluded).flatMap((mirror) => {
    const items = Array.isArray(mirror?.items) ? mirror.items as Array<Record<string, unknown>> : [];
    return items.filter((item) => item?.status !== "linked").map((item) => ({ dir: String(mirror.dir ?? "unknown"), item: String(item.item ?? "unknown"), status: String(item.status ?? "unknown") }));
  });
  if (!excluded.length && !unlinked.length) return { status: "pass", reason: "all config links intact", detail: { mirrors: mirrors.length } };
  const parts: string[] = [];
  if (unlinked.length) {
    const first = unlinked[0]!;
    parts.push(`${first.dir} ${first.item}: ${first.status}${unlinked.length > 1 ? ` (+${unlinked.length - 1} more)` : ""}`);
  }
  if (excluded.length) parts.push(`${excluded[0]!.dir}: ${excluded[0]!.reason}`);
  const manualStatuses = [...new Set(unlinked.map((row) => row.status).filter((status) => status in MANUAL_LINK_ACTIONS))];
  const launch = ctx?.state ? path.join(ctx.state, "launch.mjs") : "launch.mjs";
  let fix: Fix;
  if (manualStatuses.length) {
    const notes = manualStatuses.map((status) => `${status}: ${MANUAL_LINK_ACTIONS[status]}`).join("; ");
    fix = { kind: "report", action: `${notes}.`, owner: "user" };
  } else if (!unlinked.length && excluded.length) {
    fix = { kind: "report", action: `${excluded[0]!.dir}: ${excluded[0]!.reason}`, owner: "user" };
  } else {
    fix = { kind: "offer", action: `node ${q(launch)} config-links relink`, owner: "agent-pm-kit" };
  }
  return { status: "warn", reason: parts.join("; "), detail: { unlinked: unlinked.slice(0, 10), excluded: excluded.slice(0, 5) }, fix };
}

const runConfigLinks = needsUv(async (ctx) => {
  const manifest = readJsonFile(path.join(ctx.state, "config-links.json"));
  const hasManifest = typeof manifest?.primary === "string" && manifest.primary.length > 0;
  const args = ["links", "plan"];
  if (hasManifest) {
    args.push("--primary", manifest!.primary as string);
    const hardlinks = Array.isArray(manifest!.hardlinks) ? manifest!.hardlinks.filter((item): item is string => typeof item === "string") : [];
    const junctions = Array.isArray(manifest!.junctions) ? manifest!.junctions.filter((item): item is string => typeof item === "string") : [];
    const share = [...hardlinks, ...junctions];
    if (share.length) args.push("--share", share.join(","));
  }
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), args), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyConfigLinks(result, hasManifest, ctx);
});

/** keepalive is offered only with T3 Code: without setup.json `t3: true` its absence is the user's choice, not a fault. */
export function classifyScheduledJobs(out: RunOutput, setupRecord: Record<string, unknown> | null, ctx?: FixCtx): Outcome {
  if (out.timedOut) return failOutput(out);
  const outLines = lines(out.stdout);
  const absent = outLines.flatMap((line) => {
    const match = /^(.+?):\s*not installed$/i.exec(line);
    return match ? [match[1]!.trim()] : [];
  });
  const notInstalled = absent.filter((name) => setupRecord?.t3 === true || !name.endsWith("-keepalive"));
  const lingerNo = outLines.some((line) => /^linger:\s*no\b|\bLinger=no\b/i.test(line));
  if (out.status === 0 || (out.status === 1 && absent.length && !notInstalled.length)) {
    if (lingerNo) {
      return {
        status: "warn",
        reason: "timers stop at logout",
        detail: { lines: outLines.slice(0, 10) },
        fix: { kind: "report", action: 'Run loginctl enable-linger "$USER" if you want timers to keep running after logout.', owner: "user" },
      };
    }
    return { status: "pass", reason: "scheduled jobs installed", detail: { lines: outLines.slice(0, 10) } };
  }
  if (out.status === 1) {
    const parts: string[] = [];
    if (notInstalled.length) parts.push(`not installed: ${notInstalled.join(", ")}`);
    if (lingerNo) parts.push("timers stop at logout");
    const reason = parts.length ? parts.join("; ") : lastLine(out.stderr) || lastLine(out.stdout) || "scheduled jobs not installed";
    const jobArgs = notInstalled.length ? notInstalled.map((name) => name.replace(/^agent-pm-kit-/, "")) : ["sample"];
    const action = jobArgs.map((job) => uvCmd(ctx, "tools/schedule.py", ["install", "--job", job])).join("; ");
    return { status: "warn", reason, detail: { notInstalled, lingerNo, lines: outLines.slice(0, 10) }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  return failOutput(out);
}

const runScheduledJobs = needsUv(async (ctx) => {
  const script = path.join(ctx.root, "tools", "schedule.py");
  if (!fs.existsSync(script)) return { status: "not tested", reason: "schedule.py absent" };
  const result = await runBounded(toolArgv(script, ["status"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyScheduledJobs(result, readJsonFile(path.join(ctx.state, "setup.json")), ctx);
});

export function classifyPersonalStore(out: RunOutput, ctx?: FixCtx): Outcome {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if ((out.status !== 0 && out.status !== 1) || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || !Array.isArray((parsed.value as Record<string, unknown>).problems)) {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value as { entries?: unknown; problems: Array<Record<string, unknown>> };
  const entries = typeof data.entries === "number" ? data.entries : 0;
  if (out.status === 0 && !data.problems.length) return { status: "pass", reason: `${entries} entries valid`, detail: { entries } };
  const first = data.problems.slice(0, 3).map((row) => `${String(row?.file ?? "unknown")}: ${String(row?.problem ?? "invalid")}`).join("; ");
  const reason = data.problems.length ? `${data.problems.length} problems: ${first}` : "personal store check failed";
  return {
    status: "warn",
    reason,
    detail: { entries, problems: data.problems.slice(0, 10) },
    fix: { kind: "report", action: `Edit or delete the named entry, then run ${uvCmd(ctx, "tools/personal.py", ["sync"])}`, owner: "user" },
  };
}

const runPersonalStore = needsUv(async (ctx) => {
  const storeDir = path.join(ctx.state, "personal");
  if (!fs.existsSync(storeDir)) return { status: "not tested", reason: "no personal store" };
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "personal.py"), ["check"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyPersonalStore(result, ctx);
});

export function classifyHarnesses(rows: readonly HarnessRow[], ctx?: FixCtx): Outcome {
  const broken = rows.filter((row) => row.on && row.missing);
  if (broken.length) {
    const kept = rows.filter((row) => row.on && !row.missing).map((row) => row.name);
    const reason = broken.map((row) => `${row.name}: ${row.missing}`).join("; ");
    const action = `${configCommand(ctx?.root ?? "", kept)} (or install the missing CLI and sign in)`;
    return { status: "fail", reason, detail: { harnesses: rows }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  const onCount = rows.filter((row) => row.on).length;
  return { status: "pass", reason: onCount ? `${onCount} enabled harness(es) ready` : "no headless harnesses enabled", detail: { harnesses: rows } };
}

async function runHarnesses(ctx: Ctx): Promise<Outcome> {
  return classifyHarnesses(harnessStatus(), ctx);
}

export function classifyRoutingOffer(out: RunOutput, ctx?: FixCtx): Outcome {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) {
    return { ...failOutput(out), fix: { kind: "report", action: "File the report with this check's output.", owner: "agent-pm-kit" } };
  }
  const outLines = lines(out.stdout);
  const modelLines = outLines.filter((line) => !/^antigravity list fetched\b/i.test(line) && !/^no list from\b/i.test(line) && !/^discovered:\s*nothing\b/i.test(line) && line.includes(":"));
  if (modelLines.length) return { status: "pass", reason: `${modelLines.length} model families cached`, detail: { families: modelLines.length } };
  return {
    status: "warn",
    reason: "no offered models cached",
    detail: { lines: outLines.slice(0, 10) },
    fix: { kind: "offer", action: uvCmd(ctx, "skills/delegation-orchestrator/scripts/route.py", ["offer", "--refresh"]), owner: "agent-pm-kit" },
  };
}

const runRoutingOffer = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "skills", "delegation-orchestrator", "scripts", "route.py"), ["offer"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRoutingOffer(result, ctx);
});

const CORE_CHECKS: Check[] = [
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
  {
    id: "migrations", group: "base", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "docs-state-wrong", "memory-wrong"], fix: migrationsStaticFix, run: runMigrations,
  },
  {
    id: "rules-claude", group: "rules", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"], fix: rulesClaudeStaticFix, run: runRulesClaude,
  },
  {
    id: "rules-codex", group: "rules", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"], fix: rulesCodexStaticFix, run: runRulesCodex,
  },
  {
    id: "rules-antigravity", group: "rules", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"], fix: rulesAgyStaticFix, run: runRulesAntigravity,
  },
  {
    id: "config-links", group: "links", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["links-broken"], fix: configLinksStaticFix, run: runConfigLinks,
  },
  {
    id: "scheduled-jobs", group: "jobs", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["quota-wrong"], fix: scheduledJobsStaticFix, run: runScheduledJobs,
  },
  {
    id: "personal-store", group: "store", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["memory-wrong"], fix: personalStoreStaticFix, run: runPersonalStore,
  },
  {
    id: "harnesses", group: "routing", cost: "ro", timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["routing-or-dispatch"], fix: harnessesStaticFix, run: runHarnesses,
  },
  {
    id: "routing-offer", group: "routing", cost: "ro", timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["routing-or-dispatch"], fix: routingOfferStaticFix, run: runRoutingOffer,
  },
];

export const CHECKS: Check[] = [...CORE_CHECKS, ...SHIPPED_SELFTESTS.map(selftestCheck)];

export function checksForRoot(root: string, fakeSelftests: string[] = []): Check[] {
  if (fakeSelftests.length) {
    const fakes = fakeSelftests.map((file) => {
      const label = path.basename(file, path.extname(file));
      const id = label.toLowerCase().replace(/[^a-z0-9:-]+/g, "-").replace(/^-+|-+$/g, "");
      return selftestCheck({ label, id, fakePath: path.resolve(file) });
    });
    return [...CORE_CHECKS, ...fakes];
  }
  const testsDir = path.join(root, "tests");
  const nodeTestFiles = (() => {
    try { return fs.readdirSync(testsDir).filter((file) => file.endsWith(".mjs") && file !== "harness.mjs"); } catch { return []; }
  })();
  return [
    ...CORE_CHECKS,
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
