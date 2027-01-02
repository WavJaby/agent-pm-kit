// SPDX-License-Identifier: MIT
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NODE_MIN } from "./node-guard.ts";
import { NAME, antigravityHomes, codexHomes, docsPaths, findRoot, home, mainCheckout } from "./paths.ts";
import { grokHomes } from "./platform/grok-setup.ts";
import { generate } from "./project-rules.ts";
import { replyLanguageOf } from "./options.ts";
import { isDeepStrictEqual } from "node:util";
import { cmdArgv, findExecutable } from "./which.ts";
import { runBounded } from "./run-tool-core.ts";
import { configCommand, harnessStatus, type HarnessName } from "./worker-harness.ts";
import { inventory } from "./worktree-set.ts";

export const TAGS = ["rules-not-followed", "session-note-missing", "stop-loop-or-block", "slow-session", "quota-wrong", "routing-or-dispatch", "docs-state-wrong", "links-broken", "memory-wrong", "intake-or-search", "language"] as const;
export type Tag = (typeof TAGS)[number];
export type Status = "pass" | "warn" | "fail" | "not tested";
export type Group = "base" | "rules" | "links" | "jobs" | "quota" | "routing" | "store" | "conflicts" | "selftests";
export type Fix = { kind: "offer" | "report"; action: string; owner: string };
export type Outcome = { status: Status; reason?: string; detail?: unknown; fix?: Fix; reportLines?: readonly string[]; reportReason?: string };
export type Ctx = { root: string; state: string; cfg: string; cwd: string; probePoll: boolean; since: string | null; signal: AbortSignal };
export type Check = { id: string; group: Group; cost: "ro" | "poll" | "slow"; timeoutMs: number; symptoms: readonly Tag[]; fix: Fix; run(ctx: Ctx): Promise<Outcome> };

const VERSION_TIMEOUT_MS = 30_000;
const PREREQ_TIMEOUT_MS = VERSION_TIMEOUT_MS * 2;
const PLUGIN_VALIDATE_TIMEOUT_MS = 60_000;
const RO_CHECK_TIMEOUT_MS = 60_000;
const POLL_TIMEOUT_MS = 120_000;
const SAMPLER_WINDOW_SECONDS = 900;
const SAMPLER_LOG_TAIL_BYTES = 1 << 20;
const SELFTEST_TIMEOUT_MS = 600_000;
const UNPARSEABLE_SNIPPET_MAX = 120;
const SELFTEST_TAIL = 800; // chars; the row detail must stay an object (rc + label feed the report), so far under the runner's detail bound even when JSON-escaped
const HOOK_LOG_KEEP = 200;
const HOOK_LOG_TAIL_BYTES = HOOK_LOG_KEEP * 4096; // <= 200 bounded hook-error rows, each below 4 KiB after JSON escaping
const DETAIL_LINES_MAX = 30; // keeps other-plugins row.detail a small object well under 2000 chars; full list goes via reportLines to ## Conflicts
const SELFTEST_FIX: Fix = { kind: "report", action: "File the report; failed selftests are reported, not fixed here.", owner: "agent-pm-kit" };
export const CM_NOTE = "hidden notes miss Reads that claude-mem's file-read gate denies; `CLAUDE_MEM_FILE_READ_GATE_ENABLED=false` in `~/.claude-mem/settings.json` turns the gate off if notes matter more";
export const KG_NOTE = "one design corpus per project: pick kg or project-docs per repo";

export type Row = { id: string; group: Group; status: Status; reason: string | null; detail: unknown; seconds: number; cost: Check["cost"]; symptoms: readonly Tag[]; fix: Fix | null; was?: Status };
export type Result = { version: string; started: string; seconds: number; host: { os: string; release: string; arch: string; node: string }; counts: Record<Status, number>; checks: Row[] };

const prereqFix: Fix = {
  kind: "report",
  action: "Install missing prerequisites: Node 22+ https://nodejs.org, git https://git-scm.com, Claude Code https://code.claude.com/docs/en/setup",
  owner: "user",
};
const validateFix: Fix = { kind: "report", action: "/plugin -> agent-pm-kit -> update, then restart Claude Code", owner: "agent-pm-kit" };
const hookFix: Fix = { kind: "report", action: "File the rows with the doctor report.", owner: "agent-pm-kit" };
const rulesClaudeStaticFix: Fix = { kind: "offer", action: 'Run setup.mjs backup --config-dir "<cfg>", then setup.mjs apply --choice import --config-dir "<cfg>" (or /agent-pm-kit:setup if not set up).', owner: "agent-pm-kit" };
const rulesCodexStaticFix: Fix = { kind: "offer", action: "Run setup.mjs backup --platform codex, then setup.mjs apply --platform codex --choice import.", owner: "agent-pm-kit" };
const CODEX_TRUST_STEP = "trust them once per home: Codex CLI `/hooks`, or the Codex app's Settings > Hooks";
const trustFix: Fix = { kind: "report", action: `In Codex, ${CODEX_TRUST_STEP}.`, owner: "user" };
const hooksCodexStaticFix: Fix = { kind: "offer", action: `Run setup.mjs backup --platform codex, then setup.mjs hooks --platform codex; then ${CODEX_TRUST_STEP}.`, owner: "agent-pm-kit" };
const rulesAgyStaticFix: Fix = { kind: "offer", action: "Run setup.mjs backup --platform antigravity, then setup.mjs apply --platform antigravity --choice import.", owner: "agent-pm-kit" };
const hooksAgyStaticFix: Fix = { kind: "offer", action: "Run setup.mjs hooks --platform antigravity.", owner: "agent-pm-kit" };
const rulesGrokStaticFix: Fix = { kind: "offer", action: "Run setup.mjs apply --platform grok --choice import.", owner: "agent-pm-kit" };
const hooksGrokStaticFix: Fix = { kind: "offer", action: "Run setup.mjs hooks --platform grok.", owner: "agent-pm-kit" };
const configLinksStaticFix: Fix = { kind: "offer", action: 'Run node "<state>/launch.mjs" config-links relink.', owner: "agent-pm-kit" };
const scheduledJobsStaticFix: Fix = { kind: "offer", action: "Run schedule.mjs install --job <job> on the user's yes.", owner: "agent-pm-kit" };
const personalStoreStaticFix: Fix = { kind: "report", action: "Edit or delete the named entry, then run personal.mjs sync.", owner: "user" };
const harnessesStaticFix: Fix = { kind: "offer", action: "Remove missing harnesses from worker.headless_harnesses with config.mjs set, or install the CLI and sign in.", owner: "agent-pm-kit" };
const routingOfferStaticFix: Fix = { kind: "offer", action: "Run route.mjs offer --refresh (network: agy models).", owner: "agent-pm-kit" };
const replyLanguageStaticFix: Fix = { kind: "report", action: "File the report with this check's detail.", owner: "agent-pm-kit" };
const pollHooksStaticFix: Fix = { kind: "report", action: "File the report; the sampler's poll should not fire plugin hooks.", owner: "agent-pm-kit" };
const samplerRowsStaticFix: Fix = { kind: "report", action: "Sign in the missing account (CLAUDE_CONFIG_DIR=<dir> claude, then /login), or install the sample scheduled job.", owner: "user" };
const otherPluginsStaticFix: Fix = { kind: "report", action: "Adjust the conflicting plugin's setting or pick one design corpus per repo.", owner: "user" };

export type RunOutput = { status: number | null; stdout: string; stderr: string; timedOut?: boolean; error?: string | null };
export type FixCtx = { root?: string; state?: string; cfg?: string; cwd?: string };
export type HarnessRow = { name: HarnessName; on: boolean; exe: string | null; missing: string | null };

const MANUAL_LINK_ACTIONS: Record<string, string> = {
  "real-dir": "move its contents into the primary or aside, then rerun",
  differs: "keep one copy and copy it over the other, then rerun",
  "foreign-link": "points elsewhere; inspect or remove the link, then rerun",
  "type-mismatch": "file/dir kind differs; inspect or move it aside, then rerun",
};

function q(value: string): string {
  return `"${value}"`;
}

const setupArgv = (root: string, args: readonly string[]): string[] => [process.execPath, path.join(root, "tools", "setup.mjs"), ...args];

function nodeCmd(ctx: FixCtx | undefined, relScript: string, args: string[] = []): string {
  const script = ctx?.root ? path.join(ctx.root, relScript) : relScript;
  return ["node", q(script), ...args].join(" ");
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
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const VERSIONED_TOOLS = ["claude", "git", "node"] as const;
type VersionedTool = (typeof VERSIONED_TOOLS)[number];
type ToolVersion = { version: string; warning: string | null; found: boolean; shim: boolean };

function lastLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  );
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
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
    claude: findExecutable("claude"),
    git: findExecutable("git"),
    node: findExecutable("node"),
  };
  const [claude, git, node] = await Promise.all([commandVersion(tools.claude.exe, tools.claude.shim, ["--version"], ctx), commandVersion(tools.git.exe, tools.git.shim, ["--version"], ctx), commandVersion(tools.node.exe, tools.node.shim, ["--version"], ctx)]);
  const versions: Record<VersionedTool, ToolVersion> = { claude, git, node };
  const missing = VERSIONED_TOOLS.filter((name) => !versions[name].found);
  const warnings = VERSIONED_TOOLS.filter((name) => versions[name].warning).map((name) => `${name}: ${versions[name].warning}`);
  if (claude.shim) warnings.push("claude.cmd shim");

  let nodeMajor: number | null = null;
  const parsedNode = /(?:^|\s)v?(\d+)\./.exec(node.version);
  if (parsedNode) nodeMajor = Number(parsedNode[1]);
  if (node.found && nodeMajor === null) warnings.push("node: version unavailable");
  if (nodeMajor !== null && nodeMajor < NODE_MIN) missing.push("node");

  const osName = `${os.type()} ${os.release()} (${os.machine()})`;
  const versionText = (value: ToolVersion) => (value.version === "missing" ? "missing" : value.version);
  const detail = {
    os: osName,
    node: `v${process.versions.node}`,
    nodeProcess: { executable: process.execPath, version: process.versions.node },
    pathNode: versionText(node),
    claude: `${versionText(claude)}${claude.shim ? " (claude.cmd)" : ""}`,
    git: versionText(git),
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

async function readTail(file: string, maxBytes: number = HOOK_LOG_TAIL_BYTES): Promise<string> {
  const handle = await fs.promises.open(file, "r");
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

const worktreeFix: Fix = { kind: "report", action: "Inspect the worktree sets, their project rules and hook logs. Use worktree_set land, remove or prune as appropriate.", owner: "agent-pm-kit" };

async function notesHookErrors(file: string, since: string | null): Promise<string[]> {
  let text: string;
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return [`${file}: ${error instanceof Error ? error.message : String(error)}`];
  }
  const cutoff = since === null ? null : Date.parse(since);
  let count = 0;
  let latest = "";
  for (const line of text.split("\n")) {
    if (!line) continue;
    let row: { outcome?: unknown; time?: unknown } | null;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    } // last row can be in flight
    if (typeof row?.outcome !== "string" || !row.outcome.startsWith("error:")) continue;
    if (cutoff !== null && !(typeof row.time === "string" && Date.parse(row.time) >= cutoff)) continue;
    count++;
    latest = row.outcome;
  }
  return count ? [`${file}: ${count} hook error(s), latest ${latest}`] : [];
}

async function runWorktreeSets(ctx: Ctx): Promise<Outcome> {
  const checkout = findRoot(ctx.cwd, [".git"]);
  if (!checkout) return { status: "not tested", reason: "no project checkout" };
  const main = mainCheckout(checkout);
  const { repos, live, unlocked, unmerged } = inventory(main);
  const roots = [main, ...live];
  const staleRules = repos.includes(".claude")
    ? roots.flatMap((root) => {
        try {
          const { written, removed, problems } = generate(root, { check: true });
          return [...written, ...removed, ...problems].map((item) => `${root}: ${item}`);
        } catch (error) {
          return [`${root}: ${error instanceof Error ? error.message : String(error)}`];
        }
      })
    : [];
  const hookLogs = (
    await Promise.all(
      roots.flatMap((root) => {
        const file = docsPaths(root).hookLog;
        return [`${file}.1`, file].map((log) => notesHookErrors(log, ctx.since));
      }),
    )
  ).flat();
  const warnings = [unlocked.length && "unlocked outer worktrees", Object.keys(unmerged).length && "unlanded member branches", staleRules.length && "stale project rules outputs", hookLogs.length && "project hook logs with errors"].filter(Boolean);
  return warnings.length ? { status: "warn", reason: warnings.join(", "), detail: { unlocked, unmerged, staleRules, hookLogs } } : { status: "pass", reason: "no worktree set warnings" };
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
    } catch {
      return [];
    }
  });
  const sinceMs = ctx.since ? Date.parse(ctx.since) : null;
  const matched =
    sinceMs !== null
      ? rows.filter((row) => {
          const t = Date.parse(row.t);
          return Number.isFinite(t) && t >= sinceMs;
        })
      : rows.filter((row) => row.version === plugin.version);
  const current = matched.slice(-HOOK_LOG_KEEP).sort((a, b) => Date.parse(a.t) - Date.parse(b.t) || a.t.localeCompare(b.t));
  if (!current.length) return { status: "pass", reason: ctx.since ? `no hook errors since ${ctx.since}` : "no hook errors for this version" };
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

const SHIPPED_SELFTESTS: SelftestSpec[] = [{ label: "node tests", id: "node-tests", nodeTests: true }];

function selftestCheck(spec: SelftestSpec): Check {
  return {
    id: `selftest:${spec.id}`,
    group: "selftests",
    cost: "slow",
    timeoutMs: SELFTEST_TIMEOUT_MS,
    symptoms: [],
    fix: SELFTEST_FIX,
    run: async (ctx) => {
      let argv: string[];
      if (spec.fakePath) argv = [process.execPath, spec.fakePath];
      else if (spec.nodeTests) {
        const testDir = path.join(ctx.root, "tests");
        let tests: string[] = [];
        try {
          tests = fs
            .readdirSync(testDir)
            .filter((file) => file.endsWith(".mjs") && file !== "harness.mjs")
            .sort()
            .map((file) => path.join(testDir, file));
        } catch {}
        if (!tests.length) return { status: "not tested", reason: "no shipped tests" };
        argv = [process.execPath, "--test", ...tests];
      } else argv = [process.execPath, path.join(ctx.root, spec.script!), ...(spec.args ?? [])];
      const result = await runBounded(argv, { cwd: os.tmpdir(), timeoutMs: SELFTEST_TIMEOUT_MS, signal: ctx.signal });
      const rc: number | "timeout" | "error" = result.timedOut ? "timeout" : (result.status ?? "error");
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

export function classifyRulesClaude(out: RunOutput, setupRecord: Record<string, unknown> | null, ctx?: FixCtx): Outcome {
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!Array.isArray(parsed.value)) return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  if (!setupRecord || typeof setupRecord.choice !== "string") {
    return { status: "warn", reason: "setup not run", fix: { kind: "offer", action: "/agent-pm-kit:setup", owner: "agent-pm-kit" } };
  }
  const rows = parsed.value as Array<Record<string, unknown>>;
  const shadowed = rows.filter((row) => row?.status === "shadowed").map((row) => String(row.path ?? row.rule ?? "unknown"));
  // before the declined exit: the other platforms install the same set. Before the link check: its apply would refuse these files.
  if (shadowed.length) {
    return {
      status: "warn",
      reason: `your own file ${shadowed[0]} holds a plugin rule name: that plugin rule is not installed`,
      detail: { shadowed: shadowed.slice(0, 10) },
      fix: { kind: "report", action: `Rename your file(s), or keep them (setup.mjs apply --keep), then run /agent-pm-kit:setup: ${shadowed.slice(0, 5).join(", ")}`, owner: "user" },
    };
  }
  if (setupRecord.choice === "skip") return { status: "pass", reason: "declined in setup", detail: "declined in setup" };
  const foreign = rows.filter((row) => row?.status === "foreign");
  const missingCore = rows.filter((row) => !row?.module && row?.status !== "foreign" && row?.status !== "imported");
  const cfg = ctx?.cfg ?? "";
  if (missingCore.length) {
    const rules = [...new Set(missingCore.map((row) => String(row.rule ?? "unknown")))];
    const action = `${nodeCmd(ctx, "tools/setup.mjs", ["backup", "--config-dir", q(cfg)])}, then ${nodeCmd(ctx, "tools/setup.mjs", ["apply", "--choice", "import", "--config-dir", q(cfg)])}`;
    const known = Array.isArray(setupRecord.rules) ? setupRecord.rules : rules,
      added = rules.filter((r) => !known.includes(r)); // shipped after the last setup
    const reason = added.length === rules.length ? `core rule(s) new since the last setup, not installed: ${added.join(", ")}` : "rules link lost";
    return { status: "warn", reason, detail: { missing: rules.slice(0, 10) }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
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

async function runRulesClaude(ctx: Ctx): Promise<Outcome> {
  const setupRecord = readJsonFile(path.join(ctx.state, "setup.json"));
  const result = await runBounded(setupArgv(ctx.root, ["compare", "--config-dir", ctx.cfg]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesClaude(result, setupRecord, ctx);
}

export function classifyRulesCodex(out: RunOutput, ctx?: FixCtx): Outcome {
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
  const homes = Array.isArray(data.homes) ? (data.homes as Array<Record<string, unknown>>) : [];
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
  const changed = homes.filter((home) => home?.inputs_changed === true).map((home) => String(home.dir ?? "unknown"));
  const absent = homes.filter((home) => home?.override === "absent").map((home) => String(home.dir ?? "unknown"));
  const olderSame = homes.flatMap((home) => {
    const list = Array.isArray(home?.older_pm_kit) ? (home.older_pm_kit as Array<Record<string, unknown>>) : [];
    return list.filter((row) => row?.match === "same").map((row) => ({ dir: String(home.dir ?? "unknown"), section: String(row.section ?? "") }));
  });
  const links = (Array.isArray(data.skills) ? (data.skills as Array<Record<string, unknown>>) : []).filter((row) => row?.recorded === true && ["absent", "foreign", "moved"].includes(String(row.status))),
    linksAt = (...statuses: string[]): string[] => links.filter((row) => statuses.includes(String(row.status))).map((row) => String(row.path ?? "unknown")),
    aside = linksAt("foreign");
  if (changed.length || absent.length || olderSame.length || links.length) {
    const parts: string[] = [];
    if (linksAt("absent").length) parts.push(`skill link(s) missing: ${linksAt("absent").join(", ")}`);
    if (linksAt("foreign", "moved").length) parts.push(`skill link(s) not pointing at this plugin's skill: ${linksAt("foreign", "moved").join(", ")}`);
    if (changed.length) parts.push("AGENTS.override.md inputs changed since it was generated");
    if (absent.length) parts.push("AGENTS.override.md absent");
    if (olderSame.length)
      parts.push(
        `older pm-kit section(s) in AGENTS.md: ${olderSame
          .slice(0, 3)
          .map((row) => row.section)
          .join(", ")}`,
      );
    const action = `${aside.length ? `Move ${aside.join(", ")} aside (not setup's, never replaced), then ` : ""}${nodeCmd(ctx, "tools/setup.mjs", ["backup", "--platform", "codex"])}, then ${nodeCmd(ctx, "tools/setup.mjs", ["apply", "--platform", "codex", "--choice", "import"])}`;
    return { status: "warn", reason: parts.join("; "), detail: { changed, absent, olderSame: olderSame.slice(0, 10), links: links.map((row) => row.path) }, fix: aside.length ? { kind: "report", action, owner: "user" } : { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  return { status: "pass", reason: "Codex rules up to date", detail: { homes: homes.length } };
}

async function runRulesCodex(ctx: Ctx): Promise<Outcome> {
  const result = await runBounded(setupArgv(ctx.root, ["compare", "--platform", "codex"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesCodex(result, ctx);
}

// Codex hook key labels (codex-rs hooks/src/lib.rs hook_event_key_label) for the events setup installs.
const CODEX_EVENT_SNAKE: Record<string, string> = { SessionStart: "session_start", UserPromptSubmit: "user_prompt_submit", PreToolUse: "pre_tool_use", PostToolUse: "post_tool_use", PreCompact: "pre_compact", Stop: "stop" };

/** config.toml text -> [hooks.state] key -> trusted_hash (non-empty). Both TOML shapes: `[hooks.state."<key>"]` tables and `"<key>" = { trusted_hash = "..." }` under [hooks.state]. */
export function codexTrustedKeys(toml: string): Map<string, string> {
  const unq = (k: string): string => (k.startsWith('"') ? (JSON.parse(k) as string) : k.slice(1, -1));
  const out = new Map<string, string>();
  let table: string | null = null;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    const sub = line.match(/^\[\s*hooks\.state\.("(?:[^"\\]|\\.)*"|'[^']*')\s*\]$/);
    if (sub) {
      table = unq(sub[1]!);
      continue;
    }
    if (/^\[/.test(line)) {
      table = /^\[\s*hooks\.state\s*\]$/.test(line) ? "" : null;
      continue;
    }
    if (table === null) continue;
    const hash = table ? line.match(/^trusted_hash\s*=\s*["']([^"']+)["']/) : null;
    if (table && hash) out.set(table, hash[1]!);
    const inl = !table && line.match(/^("(?:[^"\\]|\\.)*"|'[^']*')\s*=\s*\{(.*)\}\s*$/);
    const inlHash = inl ? inl[2]!.match(/(^|[,{\s])trusted_hash\s*=\s*["']([^"']+)["']/) : null;
    if (inl && inlHash) out.set(unq(inl[1]!), inlHash[2]!);
  }
  return out;
}

export type CodexHome = { home: string; hooks: unknown; toml: string };

// Codex trust hash: openai/codex @4f723cf (main, 2026-12-14), codex-rs/hooks/src/engine/discovery.rs hook_hash + append_matcher_groups; codex-rs/config/src/fingerprint.rs version_for_toml.
// sha256 of compact JSON with keys sorted recursively, of {event_name, hooks: [one handler], matcher?}. Matcher kept only for these events.
// Checked 9/9 against Codex-stored [hooks.state] trusted_hash on codex-cli 0.177.4 (2026-12-15), incl. matcher, additionalContextLimit 12000, timeout 140.
const CODEX_MATCHER_EVENTS = new Set(["PreToolUse", "PostToolUse", "SessionStart", "PreCompact"]);
const CODEX_HOOK_HASH = /^sha256:[0-9a-f]{64}$/;
const sortKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
        )
      : v;

/** Codex trust hash of handler `handlerIndex` of a hooks.json `group` under `event`. Command handlers only: any other type or event -> null (a setup bug, reported by classifyCodexHooks). */
export function codexHookHash(event: string, group: Record<string, unknown>, handlerIndex: number): string | null {
  const snake = CODEX_EVENT_SNAKE[event];
  const h = (Array.isArray(group.hooks) ? group.hooks[handlerIndex] : undefined) as Record<string, unknown> | undefined;
  if (!snake || !h || h.type !== "command" || typeof h.command !== "string") return null;
  // Codex: commandWindows replaces command on Windows; timeout default 600, floor 1; async always present; statusMessage and additionalContextLimit omitted at default (2500).
  const handler: Record<string, unknown> = {
    type: "command",
    command: process.platform === "win32" && typeof h.commandWindows === "string" ? h.commandWindows : h.command,
    timeout: Math.max(1, typeof h.timeout === "number" ? h.timeout : 600),
    async: h.async === true,
  };
  if (typeof h.statusMessage === "string") handler.statusMessage = h.statusMessage;
  if (h.additionalContextLimit !== undefined && h.additionalContextLimit !== 2500) handler.additionalContextLimit = h.additionalContextLimit;
  const identity: Record<string, unknown> = { event_name: snake, hooks: [handler] };
  if (CODEX_MATCHER_EVENTS.has(event) && typeof group.matcher === "string") identity.matcher = group.matcher;
  return (
    "sha256:" +
    crypto
      .createHash("sha256")
      .update(JSON.stringify(sortKeys(identity)))
      .digest("hex")
  );
}

/** Own groups (setup.json platforms."codex-hooks" {home: {event: group}}) present in each home's hooks.json; each handler trusted under `<hooks file>:<event_snake>:<i>:<j>` with a stored hash equal to codexHookHash.
 * A stored hash not in sha256:<hex> form is unverifiable (Codex may have changed its hashing), never a pass. */
export function classifyCodexHooks(recorded: Record<string, unknown> | null, homes: readonly CodexHome[]): Outcome {
  if (!homes.length) return { status: "not tested", reason: "no Codex home" };
  const fold = (p: string): string => {
    const n = path.resolve(p).replace(/\\/g, "/");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  const rec = new Map(Object.entries(recorded ?? {}).map(([h, g]) => [fold(h), g as Record<string, unknown>]));
  const missing: string[] = [],
    untrusted: string[] = [],
    stale: string[] = [],
    unverifiable: string[] = [],
    setupBug: string[] = [],
    unset: string[] = [];
  for (const h of homes) {
    const own = rec.get(fold(h.home));
    if (!own) {
      unset.push(h.home);
      continue;
    }
    const file = path.join(h.home, "hooks.json");
    const trusted = new Map(
      [...codexTrustedKeys(h.toml)].map(([k, hash]) => {
        const m = k.match(/^(.*):([a-z_]+:\d+:\d+)$/);
        return [m ? `${fold(m[1]!)}:${m[2]}` : k, hash] as const;
      }),
    );
    const events = (h.hooks as { hooks?: Record<string, unknown> } | null)?.hooks ?? {};
    for (const [ev, group] of Object.entries(own)) {
      const arr = Array.isArray(events[ev]) ? (events[ev] as unknown[]) : [];
      const i = arr.findIndex((g) => isDeepStrictEqual(g, group));
      if (i < 0) {
        missing.push(`${file} ${ev}`);
        continue;
      }
      const handlers = (group as { hooks?: unknown[] }).hooks ?? [];
      for (let j = 0; j < handlers.length; j++) {
        const hash = codexHookHash(ev, group as Record<string, unknown>, j);
        if (hash === null) {
          setupBug.push(`${file} ${ev}`);
          continue;
        }
        const stored = trusted.get(`${fold(file)}:${CODEX_EVENT_SNAKE[ev]}:${i}:${j}`);
        if (stored === undefined) untrusted.push(`${file} ${ev}`);
        else if (!CODEX_HOOK_HASH.test(stored)) unverifiable.push(`${file} ${ev}`);
        else if (stored !== hash) stale.push(`${file} ${ev}`);
      }
    }
  }
  const detail = { missing, untrusted, stale, unverifiable, setup_bug: setupBug, not_installed: unset };
  if (missing.length) return { status: "fail", reason: `${missing.length} agent-pm-kit hook group(s) missing from hooks.json`, detail, fix: hooksCodexStaticFix };
  if (setupBug.length) return { status: "fail", reason: `${setupBug.length} agent-pm-kit hook(s) recorded with a non-command handler: setup bug`, detail, fix: hookFix };
  if (unset.length === homes.length) return { status: "warn", reason: "Codex hooks not installed", detail, fix: hooksCodexStaticFix };
  if (untrusted.length) return { status: "warn", reason: `${untrusted.length} agent-pm-kit hook(s) not trusted: ${CODEX_TRUST_STEP}`, detail, fix: trustFix };
  if (stale.length) return { status: "warn", reason: `${stale.length} agent-pm-kit hook(s) modified since trusted: ${CODEX_TRUST_STEP}`, detail, fix: trustFix };
  if (unverifiable.length) return { status: "warn", reason: `${unverifiable.length} agent-pm-kit hook(s) unverifiable: stored trust hash format unknown (Codex changed its hashing?); ${CODEX_TRUST_STEP}`, detail, fix: trustFix };
  if (unset.length) return { status: "warn", reason: `Codex hooks not installed in ${unset.join(", ")}`, detail, fix: hooksCodexStaticFix };
  return { status: "pass", reason: "hooks present and trusted" };
}

async function runHooksCodex(ctx: Ctx): Promise<Outcome> {
  const read = (f: string): string => {
    try {
      return fs.readFileSync(f, "utf8");
    } catch {
      return "";
    }
  };
  const homes = codexHomes().map((h) => ({ home: h, hooks: readJsonFile(path.join(h, "hooks.json")), toml: read(path.join(h, "config.toml")) }));
  const platforms = readJsonFile(path.join(ctx.state, "setup.json"))?.platforms as Record<string, unknown> | undefined;
  return classifyCodexHooks((platforms?.["codex-hooks"] as Record<string, unknown> | undefined) ?? null, homes);
}

export function classifyRulesAntigravity(out: RunOutput, ctx?: FixCtx): Outcome {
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
  const files = Array.isArray(data.files) ? (data.files as Array<Record<string, unknown>>) : [];
  // agy_paths() lists every shared rule and every module (including unselected or pm/ ones, which stay absent); check absent only for recorded shared/ stems + personal.
  // An own shared/ file (compare: own) is delivered without a record: absent -> warn whatever the record says.
  const expected = Array.isArray(recorded.rules) && recorded.rules.length ? new Set([...recorded.rules.filter((name): name is string => typeof name === "string" && name.startsWith("shared/")).map((name) => name.slice("shared/".length)), "personal"]) : null;
  const fileConflicts = files.filter((row) => row?.status === "conflict");
  if (fileConflicts.length) {
    const names = fileConflicts.map((row) => String(row.rule ?? row.path ?? "unknown"));
    return {
      status: "fail",
      reason: `conflict: ${names.slice(0, 3).join(", ")}`,
      detail: { fileConflicts: fileConflicts.map((row) => row.path) },
      fix: { kind: "report", action: "Move conflicting rule file(s) aside, then rerun setup.", owner: "user" },
    };
  }
  const ownAbsent = files.filter((row) => row?.status === "absent" && row?.own === true);
  const absentFiles = files.filter((row) => row?.status === "absent" && row?.own !== true && (expected === null || expected.has(String(row.rule ?? ""))));
  if (absentFiles.length || ownAbsent.length) {
    const parts: string[] = [];
    if (absentFiles.length)
      parts.push(
        `absent rule(s): ${absentFiles
          .slice(0, 5)
          .map((row) => String(row.rule ?? "unknown"))
          .join(", ")}`,
      );
    if (ownAbsent.length)
      parts.push(
        `own rule(s) without import file: ${ownAbsent
          .slice(0, 5)
          .map((row) => String(row.rule ?? "unknown"))
          .join(", ")}`,
      );
    const action = `${nodeCmd(ctx, "tools/setup.mjs", ["backup", "--platform", "antigravity"])}, then ${nodeCmd(ctx, "tools/setup.mjs", ["apply", "--platform", "antigravity", "--choice", "import"])}`;
    return {
      status: "warn",
      reason: parts.join("; "),
      detail: { absent: absentFiles.map((row) => row.rule), own: ownAbsent.map((row) => row.rule) },
      fix: { kind: "offer", action, owner: "agent-pm-kit" },
    };
  }
  return { status: "pass", reason: "Antigravity rules up to date", detail: { files: files.filter((row) => row?.status === "ours").length } };
}

async function runRulesAntigravity(ctx: Ctx): Promise<Outcome> {
  const result = await runBounded(setupArgv(ctx.root, ["compare", "--platform", "antigravity"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesAntigravity(result, ctx);
}

export type AntigravityHome = { home: string; hooks: Record<string, unknown> | null };

/** Own `agent-pm-kit` key (setup.json platforms."antigravity-hooks" {home: def}) present and enabled in each Antigravity home's config/hooks.json (~/.gemini and every T3 Code instance). */
export function classifyAntigravityHooks(recorded: Record<string, unknown> | null, homes: readonly AntigravityHome[]): Outcome {
  if (!homes.length) return { status: "not tested", reason: "no Antigravity home" };
  const fold = (p: string): string => {
    const n = path.resolve(p).replace(/\\/g, "/");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  const rec = new Map(Object.entries(recorded ?? {}).map(([h, def]) => [fold(h), def]));
  const missing: string[] = [],
    drifted: string[] = [],
    disabled: string[] = [],
    unset: string[] = [];
  for (const h of homes) {
    const own = rec.get(fold(h.home));
    if (!own) {
      unset.push(h.home);
      continue;
    }
    const file = path.join(h.home, "config", "hooks.json");
    const cur = h.hooks && typeof h.hooks === "object" && !Array.isArray(h.hooks) ? (h.hooks as Record<string, unknown>)[NAME] : undefined;
    if (cur === undefined) {
      missing.push(file);
      continue;
    }
    if (cur && typeof cur === "object" && !Array.isArray(cur) && (cur as Record<string, unknown>).enabled === false) {
      disabled.push(file);
      continue;
    }
    if (!isDeepStrictEqual(cur, own)) drifted.push(file);
  }
  const detail = { missing, drifted, disabled, not_installed: unset };
  if (missing.length) return { status: "fail", reason: `${missing.length} Antigravity hooks.json missing the ${NAME} key`, detail, fix: hooksAgyStaticFix };
  if (drifted.length) return { status: "warn", reason: `${drifted.length} Antigravity hooks.json ${NAME} key differs from setup's record`, detail, fix: hooksAgyStaticFix };
  if (disabled.length) return { status: "warn", reason: `${disabled.length} Antigravity hooks.json has ${NAME} disabled`, detail, fix: hooksAgyStaticFix };
  if (unset.length === homes.length) return { status: "warn", reason: "Antigravity hooks not installed", detail, fix: hooksAgyStaticFix };
  if (unset.length) return { status: "warn", reason: `Antigravity hooks not installed in ${unset.join(", ")}`, detail, fix: hooksAgyStaticFix };
  return { status: "pass", reason: "hooks present" };
}

async function runHooksAntigravity(ctx: Ctx): Promise<Outcome> {
  const homes = antigravityHomes().map((h) => ({ home: h, hooks: readJsonFile(path.join(h, "config", "hooks.json")) }));
  const platforms = readJsonFile(path.join(ctx.state, "setup.json"))?.platforms as Record<string, unknown> | undefined;
  return classifyAntigravityHooks((platforms?.["antigravity-hooks"] as Record<string, unknown> | undefined) ?? null, homes);
}

export function classifyRulesGrok(out: RunOutput): Outcome {
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || typeof (parsed.value as Record<string, unknown>).present !== "boolean") {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value as Record<string, unknown>;
  if (!data.present) return { status: "not tested", reason: "no Grok provider" };
  const recorded = data.recorded as Record<string, unknown> | null | undefined;
  if (!recorded) return { status: "pass", reason: "not chosen in setup" };
  if (recorded.choice === "skip") return { status: "pass", reason: "declined in setup" };
  return { status: "pass", reason: "Grok rules enabled" };
}

async function runRulesGrok(ctx: Ctx): Promise<Outcome> {
  const result = await runBounded(setupArgv(ctx.root, ["compare", "--platform", "grok"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesGrok(result);
}

export type GrokHome = { home: string; hooks: Record<string, unknown> | null };

/** Own entries (setup.json platforms."grok-hooks" {home: {event: handler}}) present in ~/.cursor/hooks.json. */
export function classifyGrokHooks(recorded: Record<string, unknown> | null, homes: readonly GrokHome[]): Outcome {
  if (!homes.length) return { status: "not tested", reason: "no Grok provider" };
  const fold = (p: string): string => {
    const n = path.resolve(p).replace(/\\/g, "/");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  const rec = new Map(Object.entries(recorded ?? {}).map(([h, events]) => [fold(h), events]));
  const missing: string[] = [];
  const unset: string[] = [];
  for (const h of homes) {
    const own = rec.get(fold(h.home));
    if (!own || typeof own !== "object" || Array.isArray(own)) {
      unset.push(h.home);
      continue;
    }
    const file = path.join(h.home, "hooks.json");
    const hookMap = h.hooks && typeof h.hooks === "object" && !Array.isArray(h.hooks) ? (h.hooks as Record<string, unknown>).hooks : undefined;
    const events = hookMap && typeof hookMap === "object" && !Array.isArray(hookMap) ? (hookMap as Record<string, unknown>) : {};
    for (const [ev, entry] of Object.entries(own as Record<string, unknown>)) {
      const list = Array.isArray(events[ev]) ? (events[ev] as unknown[]) : [];
      if (!list.some((g) => isDeepStrictEqual(g, entry))) missing.push(`${file} ${ev}`);
    }
  }
  const detail = { missing, not_installed: unset };
  if (missing.length) return { status: "fail", reason: `${missing.length} agent-pm-kit hook(s) missing from hooks.json`, detail, fix: hooksGrokStaticFix };
  if (unset.length === homes.length) return { status: "warn", reason: "Grok hooks not installed", detail, fix: hooksGrokStaticFix };
  if (unset.length) return { status: "warn", reason: `Grok hooks not installed in ${unset.join(", ")}`, detail, fix: hooksGrokStaticFix };
  return { status: "pass", reason: "hooks present" };
}

async function runHooksGrok(ctx: Ctx): Promise<Outcome> {
  const homes = grokHomes().map((h) => ({ home: h, hooks: readJsonFile(path.join(h, "hooks.json")) }));
  const platforms = readJsonFile(path.join(ctx.state, "setup.json"))?.platforms as Record<string, unknown> | undefined;
  return classifyGrokHooks((platforms?.["grok-hooks"] as Record<string, unknown> | undefined) ?? null, homes);
}

export function classifyConfigLinks(out: RunOutput, hasManifest: boolean, ctx?: FixCtx): Outcome {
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
  const mirrors = Array.isArray(data.mirrors) ? (data.mirrors as Array<Record<string, unknown>>) : [];
  const excluded = mirrors.filter((mirror) => Boolean(mirror?.excluded)).map((mirror) => ({ dir: String(mirror.dir ?? "unknown"), reason: String(mirror.excluded) }));
  const unlinked = mirrors
    .filter((mirror) => !mirror?.excluded)
    .flatMap((mirror) => {
      const items = Array.isArray(mirror?.items) ? (mirror.items as Array<Record<string, unknown>>) : [];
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

async function runConfigLinks(ctx: Ctx): Promise<Outcome> {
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
  const result = await runBounded(setupArgv(ctx.root, args), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyConfigLinks(result, hasManifest, ctx);
}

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
    const action = jobArgs.map((job) => nodeCmd(ctx, "tools/schedule.mjs", ["install", "--job", job])).join("; ");
    return { status: "warn", reason, detail: { notInstalled, lingerNo, lines: outLines.slice(0, 10) }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  return failOutput(out);
}

async function runScheduledJobs(ctx: Ctx): Promise<Outcome> {
  const script = path.join(ctx.root, "tools", "schedule.mjs");
  if (!fs.existsSync(script)) return { status: "not tested", reason: "schedule.mjs absent" };
  const result = await runBounded([process.execPath, script, "status"], { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyScheduledJobs(result, readJsonFile(path.join(ctx.state, "setup.json")), ctx);
}

export function classifyPersonalStore(out: RunOutput, ctx?: FixCtx): Outcome {
  if ((out.status !== 0 && out.status !== 1) || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || !Array.isArray((parsed.value as Record<string, unknown>).problems)) {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value as { entries?: unknown; problems: Array<Record<string, unknown>> };
  const entries = typeof data.entries === "number" ? data.entries : 0;
  if (out.status === 0 && !data.problems.length) return { status: "pass", reason: `${entries} entries valid`, detail: { entries } };
  const first = data.problems
    .slice(0, 3)
    .map((row) => `${String(row?.file ?? "unknown")}: ${String(row?.problem ?? "invalid")}`)
    .join("; ");
  const reason = data.problems.length ? `${data.problems.length} problems: ${first}` : "personal store check failed";
  return {
    status: "warn",
    reason,
    detail: { entries, problems: data.problems.slice(0, 10) },
    fix: { kind: "report", action: `Edit or delete the named entry, then run ${nodeCmd(ctx, "tools/personal.mjs", ["sync"])}`, owner: "user" },
  };
}

async function runPersonalStore(ctx: Ctx): Promise<Outcome> {
  const storeDir = path.join(ctx.state, "personal");
  if (!fs.existsSync(storeDir)) return { status: "not tested", reason: "no personal store" };
  const result = await runBounded([process.execPath, path.join(ctx.root, "tools", "personal.mjs"), "check"], { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyPersonalStore(result, ctx);
}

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
  if (out.status !== 0 || out.timedOut) {
    return { ...failOutput(out), fix: { kind: "report", action: "File the report with this check's output.", owner: "agent-pm-kit" } };
  }
  const outLines = lines(out.stdout);
  const modelLines = outLines.filter((line) => !/^(?:antigravity|grok) list fetched\b/i.test(line) && !/^no list from\b/i.test(line) && !/^discovered:\s*nothing\b/i.test(line) && line.includes(":"));
  if (modelLines.length) return { status: "pass", reason: `${modelLines.length} model families cached`, detail: { families: modelLines.length } };
  return {
    status: "warn",
    reason: "no offered models cached",
    detail: { lines: outLines.slice(0, 10) },
    fix: { kind: "offer", action: nodeCmd(ctx, "skills/delegation-orchestrator/scripts/route.mjs", ["offer", "--refresh"]), owner: "agent-pm-kit" },
  };
}

async function runRoutingOffer(ctx: Ctx): Promise<Outcome> {
  const result = await runBounded([process.execPath, path.join(ctx.root, "skills", "delegation-orchestrator", "scripts", "route.mjs"), "offer", "--cached"], { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRoutingOffer(result, ctx);
}

export type ReplyLanguageSaved = "tag" | "empty" | "absent" | "malformed";

/** Row for <state>/options.json reply_language, the kit's one source (setup writes it). */
export function classifyReplyLanguage(saved: ReplyLanguageSaved, tag = ""): Outcome {
  if (saved === "absent") {
    return { status: "warn", reason: "reply language not set: language note and lang-check are off", detail: {}, fix: { kind: "report", action: 'Run the setup skill\'s reply language step (setup.mjs language <tag>, or "" for none).', owner: "user" } };
  }
  if (saved === "malformed") {
    return { status: "warn", reason: "reply_language in options.json is not a BCP-47 tag: ignored", detail: {}, fix: { kind: "report", action: "Rerun setup.mjs language <tag> with a BCP-47 tag (en, zh-TW).", owner: "user" } };
  }
  if (saved === "empty") return { status: "pass", reason: "reply language empty: no language hook", detail: {} };
  return { status: "pass", reason: `reply language ${tag}`, detail: {} };
}

async function runReplyLanguage(ctx: Ctx): Promise<Outcome> {
  const opts = readJsonFile(path.join(ctx.state, "options.json"));
  const raw = opts?.reply_language;
  if (raw === undefined || raw === null) return classifyReplyLanguage("absent");
  if (typeof raw !== "string") return classifyReplyLanguage("malformed");
  if (raw.trim() === "") return classifyReplyLanguage("empty");
  const tag = replyLanguageOf(opts ?? {});
  return tag ? classifyReplyLanguage("tag", tag) : classifyReplyLanguage("malformed");
}

function countFileLines(file: string): number {
  try {
    const text = fs.readFileSync(file, "utf8");
    if (!text) return 0;
    return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
  } catch {
    return 0;
  }
}

async function runPollHooks(ctx: Ctx): Promise<Outcome> {
  if (!ctx.probePoll) return { status: "not tested", reason: "needs --probe-poll: one quota poll of this account, no model call" };
  const acctLog = path.join(ctx.state, "session-acct.jsonl");
  const before = countFileLines(acctLog);
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "agent-pm-kit-poll-"));
  let result: RunOutput;
  try {
    const script = path.join(ctx.root, "skills", "delegation-orchestrator", "scripts", "usage_refresh.mjs");
    result = await runBounded([process.execPath, script, "--force", "--log", path.join(tmpDir, "log.jsonl")], { timeoutMs: POLL_TIMEOUT_MS, signal: ctx.signal });
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
  const added = countFileLines(acctLog) - before;
  if (result.timedOut || result.status !== 0) {
    return { status: "not tested", reason: "poll failed: no login?", detail: { rc: result.timedOut ? "timeout" : result.status, added } };
  }
  if (added === 0) return { status: "pass", reason: "poll fired no plugin hooks", detail: { rc: 0, added: 0 } };
  return { status: "fail", reason: "the sampler's poll fired plugin hooks", detail: { rc: 0, added } };
}

export type AccountEntry = { name: string; acct: string; dir: string };

export function parseAccountsList(stdout: string): AccountEntry[] {
  const out: AccountEntry[] = [];
  for (const line of lines(stdout)) {
    const match = /^(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (match) out.push({ name: match[1]!, acct: match[2]!, dir: match[3]!.trim() });
  }
  return out;
}

export function recentSamplerAccts(jsonlText: string, nowSec: number = Date.now() / 1000): Set<string> {
  const accts = new Set<string>();
  for (const line of jsonlText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj && typeof obj === "object" && typeof obj.acct === "string" && obj.acct && nowSec - Number(obj.t ?? 0) < SAMPLER_WINDOW_SECONDS) {
        accts.add(obj.acct);
      }
    } catch {}
  }
  return accts;
}

export type PollStatus = { ok?: number; fail?: number; error?: string; error_at?: number };

const SIGN_IN_ERROR_RE = /not signed in|sign[- ]?in|logged out|\/login|unauthenticated|unauthorized|auth/i;

function pollErrorFor(polls: Readonly<Record<string, PollStatus>> | undefined, dir: string): string | null {
  if (!polls) return null;
  let entry = Object.hasOwn(polls, dir) ? polls[dir] : undefined;
  if (!entry) {
    const target = process.platform === "win32" ? path.resolve(dir).toLowerCase() : path.resolve(dir);
    for (const [key, val] of Object.entries(polls)) {
      const candidate = process.platform === "win32" ? path.resolve(key).toLowerCase() : path.resolve(key);
      if (candidate === target) {
        entry = val;
        break;
      }
    }
  }
  if (!entry || typeof entry.error !== "string" || !entry.error.trim()) return null;
  if (typeof entry.ok === "number" && typeof entry.error_at === "number" && entry.ok > entry.error_at) return null;
  return entry.error.trim().replace(/\s+/g, " ");
}

export function classifySamplerRows(jsonlText: string, accounts: readonly AccountEntry[], options: { nowSec?: number; platform?: string; scheduleWarn?: boolean; ctx?: FixCtx; polls?: Readonly<Record<string, PollStatus>> } = {}): Outcome {
  const loggedIn = accounts.filter((entry) => entry.acct && entry.acct !== "-");
  const recent = recentSamplerAccts(jsonlText, options.nowSec);
  const missing = loggedIn.filter((entry) => !recent.has(entry.acct));
  if (!missing.length) {
    return { status: "pass", reason: `${loggedIn.length} logged-in account(s) sampled in last 15 min`, detail: { loggedIn: loggedIn.length } };
  }
  const names = missing.map((entry) => entry.name);
  const anonNames = missing.map((entry) => `account ${accounts.indexOf(entry) + 1}`);
  const errors = new Map(missing.map((entry) => [entry, pollErrorFor(options.polls, entry.dir)]));
  const hasStoredError = missing.some((entry) => errors.get(entry) !== null);
  const prefix = (options.platform ?? process.platform) === "darwin" ? "macOS Keychain: " : "";
  const signInNeeded = missing.filter((entry) => {
    const err = errors.get(entry) ?? null;
    return err === null || SIGN_IN_ERROR_RE.test(err);
  });
  const fix: Fix = options.scheduleWarn
    ? { kind: "offer", action: nodeCmd(options.ctx, "tools/schedule.mjs", ["install", "--job", "sample"]), owner: "agent-pm-kit" }
    : signInNeeded.length
      ? { kind: "report", action: signInNeeded.map((entry) => `Sign in ${entry.name}: CLAUDE_CONFIG_DIR=${q(entry.dir)} claude, then /login`).join("; "), owner: "user" }
      : { kind: "report", action: "Check the sampler error above or file the doctor report.", owner: "agent-pm-kit" };
  const formatMissing = (labelOf: (entry: AccountEntry, index: number) => string): string => {
    if (options.scheduleWarn) {
      return hasStoredError ? `${prefix}no sample in 15 min: ${missing.map((entry, i) => (errors.get(entry) ? `${labelOf(entry, i)} (${errors.get(entry)})` : labelOf(entry, i))).join("; ")}` : `${prefix}no sample in 15 min: ${missing.map(labelOf).join(", ")}`;
    }
    if (!hasStoredError) return `${prefix}no sample in 15 min (signed out or sampler failing): ${missing.map(labelOf).join(", ")}`;
    return `${prefix}no sample in 15 min: ${missing.map((entry, i) => `${labelOf(entry, i)} (${errors.get(entry) ?? "signed out or sampler failing"})`).join("; ")}`;
  };
  return {
    status: "warn",
    reason: formatMissing((entry) => entry.name),
    reportReason: formatMissing((_entry, i) => anonNames[i]!),
    detail: { missing: names },
    fix,
  };
}

async function runSamplerRows(ctx: Ctx): Promise<Outcome> {
  const logFile = path.join(ctx.state, "usage-log.jsonl");
  let text: string;
  try {
    text = await readTail(logFile, SAMPLER_LOG_TAIL_BYTES);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "not tested", reason: "no samples yet" };
    throw error;
  }
  const acctsOut = await runBounded([process.execPath, path.join(ctx.root, "tools", "accounts.mjs"), "list"], { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  if (acctsOut.timedOut || (acctsOut.status !== 0 && acctsOut.status !== 1)) return failOutput(acctsOut);
  const accounts = acctsOut.status === 0 ? parseAccountsList(acctsOut.stdout) : [];
  const loggedIn = accounts.filter((entry) => entry.acct && entry.acct !== "-");
  const recent = recentSamplerAccts(text);
  const hasMissing = loggedIn.some((entry) => !recent.has(entry.acct));
  let scheduleWarn = false;
  if (hasMissing) {
    const schedScript = path.join(ctx.root, "tools", "schedule.mjs");
    if (fs.existsSync(schedScript)) {
      const schedOut = await runBounded([process.execPath, schedScript, "status"], { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
      if (schedOut.status === 1) {
        scheduleWarn = classifyScheduledJobs(schedOut, readJsonFile(path.join(ctx.state, "setup.json")), ctx).status === "warn";
      }
    }
  }
  const polls = (readJsonFile(path.join(ctx.state, "cache", "usage-refresh", "polls.json")) ?? undefined) as Readonly<Record<string, PollStatus>> | undefined;
  return classifySamplerRows(text, accounts, { scheduleWarn, ctx, polls });
}

function isDirectoryPath(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

async function runOtherPlugins(ctx: Ctx): Promise<Outcome> {
  const settingsFile = path.join(ctx.cfg, "settings.json");
  let settingsUnparseable = false;
  let enabled: string[] = [];
  if (fs.existsSync(settingsFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsFile, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
      const plugins = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.enabledPlugins : null;
      if (plugins && typeof plugins === "object" && !Array.isArray(plugins)) {
        enabled = Object.entries(plugins as Record<string, unknown>)
          .filter(([, v]) => v === true)
          .map(([k]) => k)
          .sort();
      }
    } catch {
      settingsUnparseable = true;
    }
  }
  const cmKey = enabled.find((key) => key.startsWith("claude-mem@")) ?? null;
  const kgKey = enabled.find((key) => key.startsWith("knowledge-graph@")) ?? null;
  const hasCm = cmKey !== null || isDirectoryPath(path.join(home(), ".claude-mem"));
  const hasKg = kgKey !== null;

  const conflictLines: string[] = [];
  if (hasCm) conflictLines.push(`- claude-mem: ${CM_NOTE}`);
  if (hasKg) conflictLines.push(`- knowledge-graph: ${KG_NOTE}`);
  for (const key of enabled) {
    if (key.split("@")[0] !== "agent-pm-kit") conflictLines.push(`- enabled plugin: \`${key}\``);
  }
  const skillsDir = path.join(ctx.cfg, "skills");
  try {
    const names = fs
      .readdirSync(skillsDir)
      .filter((name) => !name.startsWith(".") && isDirectoryPath(path.join(skillsDir, name)))
      .sort();
    for (const name of names) conflictLines.push(`- skill dir: \`${name}\``);
  } catch {}
  if (!conflictLines.length) conflictLines.push("- none detected");

  const detail = conflictLines.length > DETAIL_LINES_MAX ? { lines: conflictLines.slice(0, DETAIL_LINES_MAX), total: conflictLines.length } : { lines: conflictLines };

  if (hasCm || hasKg || settingsUnparseable) {
    const reasons: string[] = [];
    const actions: string[] = [];
    const owners: string[] = [];
    if (hasCm) {
      reasons.push(CM_NOTE);
      actions.push("Set CLAUDE_MEM_FILE_READ_GATE_ENABLED=false in ~/.claude-mem/settings.json if hidden notes matter more.");
      owners.push(cmKey ?? "claude-mem");
    }
    if (hasKg) {
      reasons.push(KG_NOTE);
      actions.push("Pick one design corpus per repo (knowledge-graph or project-docs).");
      owners.push(kgKey!);
    }
    if (settingsUnparseable) {
      reasons.push("settings.json unparseable");
      actions.push(`Fix JSON syntax in ${settingsFile}.`);
      if (!owners.length) owners.push("user");
    }
    return {
      status: "warn",
      reason: reasons.join("; "),
      detail,
      reportLines: conflictLines,
      fix: { kind: "report", action: actions.join(" "), owner: owners.join(", ") },
    };
  }
  return { status: "pass", reason: "no known plugin conflicts", detail, reportLines: conflictLines };
}

const CORE_CHECKS: Check[] = [
  {
    id: "prereq",
    group: "base",
    cost: "ro",
    timeoutMs: PREREQ_TIMEOUT_MS,
    symptoms: [],
    fix: prereqFix,
    run: runPrereq,
  },
  {
    id: "plugin-validate",
    group: "base",
    cost: "ro",
    timeoutMs: PLUGIN_VALIDATE_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"],
    fix: validateFix,
    run: runPluginValidate,
  },
  {
    id: "hook-errors",
    group: "base",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["session-note-missing", "stop-loop-or-block", "slow-session", "language", "docs-state-wrong"],
    fix: hookFix,
    run: runHookErrors,
  },
  {
    id: "worktree-sets",
    group: "routing",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "routing-or-dispatch", "docs-state-wrong"],
    fix: worktreeFix,
    run: runWorktreeSets,
  },
  {
    id: "rules-claude",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"],
    fix: rulesClaudeStaticFix,
    run: runRulesClaude,
  },
  {
    id: "rules-codex",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"],
    fix: rulesCodexStaticFix,
    run: runRulesCodex,
  },
  {
    id: "hooks-codex",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"],
    fix: hooksCodexStaticFix,
    run: runHooksCodex,
  },
  {
    id: "rules-antigravity",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"],
    fix: rulesAgyStaticFix,
    run: runRulesAntigravity,
  },
  {
    id: "hooks-antigravity",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"],
    fix: hooksAgyStaticFix,
    run: runHooksAntigravity,
  },
  {
    id: "rules-grok",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"],
    fix: rulesGrokStaticFix,
    run: runRulesGrok,
  },
  {
    id: "hooks-grok",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"],
    fix: hooksGrokStaticFix,
    run: runHooksGrok,
  },
  {
    id: "config-links",
    group: "links",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["links-broken"],
    fix: configLinksStaticFix,
    run: runConfigLinks,
  },
  {
    id: "scheduled-jobs",
    group: "jobs",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["quota-wrong"],
    fix: scheduledJobsStaticFix,
    run: runScheduledJobs,
  },
  {
    id: "personal-store",
    group: "store",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["memory-wrong"],
    fix: personalStoreStaticFix,
    run: runPersonalStore,
  },
  {
    id: "harnesses",
    group: "routing",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["routing-or-dispatch"],
    fix: harnessesStaticFix,
    run: runHarnesses,
  },
  {
    id: "routing-offer",
    group: "routing",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["routing-or-dispatch"],
    fix: routingOfferStaticFix,
    run: runRoutingOffer,
  },
  {
    id: "reply-language",
    group: "quota",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["language"],
    fix: replyLanguageStaticFix,
    run: runReplyLanguage,
  },
  {
    id: "poll-hooks",
    group: "quota",
    cost: "poll",
    timeoutMs: POLL_TIMEOUT_MS,
    symptoms: ["quota-wrong"],
    fix: pollHooksStaticFix,
    run: runPollHooks,
  },
  {
    id: "sampler-rows",
    group: "quota",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS * 2,
    symptoms: ["quota-wrong"],
    fix: samplerRowsStaticFix,
    run: runSamplerRows,
  },
  {
    id: "other-plugins",
    group: "conflicts",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["memory-wrong", "intake-or-search", "stop-loop-or-block", "session-note-missing"],
    fix: otherPluginsStaticFix,
    run: runOtherPlugins,
  },
];

export const CHECKS: Check[] = [...CORE_CHECKS, ...SHIPPED_SELFTESTS.map(selftestCheck)];

export function checksForRoot(root: string, fakeSelftests: string[] = []): Check[] {
  if (fakeSelftests.length) {
    const fakes = fakeSelftests.map((file) => {
      const label = path.basename(file, path.extname(file));
      const id = label
        .toLowerCase()
        .replace(/[^a-z0-9:-]+/g, "-")
        .replace(/^-+|-+$/g, "");
      return selftestCheck({ label, id, fakePath: path.resolve(file) });
    });
    return [...CORE_CHECKS, ...fakes];
  }
  const testsDir = path.join(root, "tests");
  const nodeTestFiles = (() => {
    try {
      return fs.readdirSync(testsDir).filter((file) => file.endsWith(".mjs") && file !== "harness.mjs");
    } catch {
      return [];
    }
  })();
  return [...CORE_CHECKS, ...SHIPPED_SELFTESTS.filter((spec) => (spec.nodeTests ? nodeTestFiles.length > 0 : fs.existsSync(path.join(root, spec.script!)))).map(selftestCheck)];
}

export function validateRegistry(checks: readonly Check[]): void {
  const ids = new Set<string>();
  const covered = new Set<string>();
  for (const check of checks) {
    if (!/^[a-z0-9:-]+$/.test(check.id)) throw new Error(`invalid id ${check.id}`);
    if (ids.has(check.id)) throw new Error(`duplicate id ${check.id}`);
    ids.add(check.id);
    for (const symptom of check.symptoms) {
      if (!(TAGS as readonly string[]).includes(symptom)) throw new Error(`${check.id}: unknown symptom ${symptom}`);
      covered.add(symptom);
    }
    if (check.fix.kind !== "offer" && check.fix.kind !== "report") throw new Error(`${check.id}: invalid fix kind ${check.fix.kind}`);
    if (!Number.isFinite(check.timeoutMs) || check.timeoutMs <= 0) throw new Error(`${check.id}: timeout must be > 0`);
  }
  const uncovered = TAGS.filter((tag) => !covered.has(tag));
  if (uncovered.length) throw new Error(`uncovered symptom tag(s): ${uncovered.join(", ")}`);
}
