#!/usr/bin/env node
import {
  NAME,
  NODE_MIN,
  antigravityHomes,
  codexHomes,
  docsPaths,
  findRoot,
  home,
  mainCheckout,
  stateRoot
} from "../../../chunks/chunk-7VRE7NCW.mjs";
import {
  configCommand,
  findExecutable,
  harnessStatus
} from "../../../chunks/chunk-AUZWHKOH.mjs";
import "../../../chunks/chunk-36FSY2OO.mjs";
import "../../../chunks/chunk-V3Y7YCP5.mjs";
import {
  inventory
} from "../../../chunks/chunk-2KB2SYCY.mjs";
import {
  generate
} from "../../../chunks/chunk-QTTYKJUO.mjs";
import {
  writeFileAtomic
} from "../../../chunks/chunk-FABKJUBV.mjs";
import {
  pluginRoot
} from "../../../chunks/chunk-A2FJXY6R.mjs";
import {
  runBounded,
  toolArgv
} from "../../../chunks/chunk-HV3TXR3Z.mjs";
import "../../../chunks/chunk-QXB623HK.mjs";
import {
  replyLanguageOf
} from "../../../chunks/chunk-IDXVFHG2.mjs";
import "../../../chunks/chunk-DNO7AEPH.mjs";
import {
  configDir
} from "../../../chunks/chunk-J7JXZZPH.mjs";

// plugins/agent-pm-kit/lib/doctor.ts
import fs3 from "node:fs";
import os3 from "node:os";
import path2 from "node:path";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/redact.ts
import fs from "node:fs";
import os from "node:os";
var esc = (s) => s.replace(/[.*+?^${}()|[\]\\\/-]/g, (c) => c === "-" ? "\\x2d" : "\\" + c);
var word = "[\\p{L}\\p{N}_]";
function nameRe(n) {
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${esc(n)}(?![\\p{L}\\p{N}_-])`, "giu");
}
function redactor(opts = {}) {
  const home2 = opts.home ?? os.homedir();
  const env = opts.env ?? process.env;
  const host = opts.host ?? os.hostname();
  const homes = /* @__PURE__ */ new Set([home2]);
  try {
    homes.add(fs.realpathSync.native(home2));
  } catch {
  }
  const subs = /* @__PURE__ */ new Set();
  for (const h of homes) for (const v of [h, h.replace(/\\/g, "/"), h.replace(/\\/g, "\\\\"), h.replace(/\\/g, "/").toLowerCase(), h.toLowerCase()]) if (v.length > 3) subs.add(v);
  const accounts = new Set([home2.replace(/[\\/]+$/, "").split(/[\\/]/).pop(), env.USERNAME, env.USER].filter((v) => v !== void 0 && v.length >= 3));
  const hosts = new Set([host, host.split(".")[0] ?? ""].filter((v) => v.length >= 3));
  const alt = [...accounts].sort((a, b) => b.length - a.length).map(esc).join("|");
  const boundary = `(?<!${word})`;
  const end = `(?!${word})`;
  const patterns = [
    [new RegExp(`${boundary}[\\p{L}\\p{N}_.+-]+@[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.[a-z]{2,}${end}`, "giu"), "<email>"],
    [new RegExp(`${boundary}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${end}`, "giu"), "<uuid>"],
    [/(?<![\p{L}\p{N}_-])[0-9a-f]{12,64}(?![\p{L}\p{N}_-])/gu, "<hex>"],
    [new RegExp(`${boundary}(?:sk-ant-|ghp_|github_pat_|xox[bp]-)[\\p{L}\\p{N}_-]{10,}`, "gu"), "<token>"],
    [new RegExp(`(?:${boundary}[a-z]:[\\\\/]{1,4}users|(?<![\\p{L}\\p{N}_.])/(?:home|Users))[\\\\/]{1,4}(?!public${end})[\\p{L}\\p{N}_.-]+`, "giu"), "~"]
  ];
  const segment = alt ? new RegExp(`(?:(?<=[\\\\/])(?:${alt})(?![\\p{L}\\p{N}_.-])|(?<![\\p{L}\\p{N}_.-])(?:${alt})(?=[\\\\/]))`, "giu") : null;
  const identity = alt ? new RegExp(`(${boundary}(?:user|username|logname|login|account)${end}["']?\\s*[=:]\\s*["\`]?)(?:${alt})(?![\\p{L}\\p{N}_.-])`, "giu") : null;
  return (input) => {
    let text = input;
    for (const s of [...subs].sort((a, b) => b.length - a.length)) text = text.replace(new RegExp(esc(s), "giu"), () => "~");
    for (const [pattern, replacement] of patterns) text = text.replace(pattern, () => replacement);
    if (segment) text = text.replace(segment, () => "<name>");
    if (identity) text = text.replace(identity, (_m, g1) => g1 + "<name>");
    for (const name of hosts) text = text.replace(nameRe(name), () => "<name>");
    return text;
  };
}

// plugins/agent-pm-kit/lib/doctor-checks.ts
import crypto from "node:crypto";
import fs2 from "node:fs";
import os2 from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
var TAGS = ["rules-not-followed", "session-note-missing", "stop-loop-or-block", "slow-session", "quota-wrong", "routing-or-dispatch", "docs-state-wrong", "links-broken", "memory-wrong", "intake-or-search", "language"];
var VERSION_TIMEOUT_MS = 3e4;
var PREREQ_TIMEOUT_MS = VERSION_TIMEOUT_MS * 2;
var PLUGIN_VALIDATE_TIMEOUT_MS = 6e4;
var RO_CHECK_TIMEOUT_MS = 6e4;
var POLL_TIMEOUT_MS = 12e4;
var SAMPLER_WINDOW_SECONDS = 900;
var SAMPLER_LOG_TAIL_BYTES = 1 << 20;
var SELFTEST_TIMEOUT_MS = 6e5;
var UNPARSEABLE_SNIPPET_MAX = 120;
var SELFTEST_TAIL = 800;
var HOOK_LOG_KEEP = 200;
var HOOK_LOG_TAIL_BYTES = HOOK_LOG_KEEP * 4096;
var DETAIL_LINES_MAX = 30;
var SELFTEST_FIX = { kind: "report", action: "File the report; failed selftests are reported, not fixed here.", owner: "agent-pm-kit" };
var CM_NOTE = "hidden notes miss Reads that claude-mem's file-read gate denies; `CLAUDE_MEM_FILE_READ_GATE_ENABLED=false` in `~/.claude-mem/settings.json` turns the gate off if notes matter more";
var KG_NOTE = "one design corpus per project: pick kg or project-docs per repo";
var prereqFix = {
  kind: "report",
  action: "Install missing prerequisites: uv https://docs.astral.sh/uv/, Node 22+ https://nodejs.org, git https://git-scm.com, Claude Code https://code.claude.com/docs/en/setup",
  owner: "user"
};
var validateFix = { kind: "report", action: "/plugin -> agent-pm-kit -> update, then restart Claude Code", owner: "agent-pm-kit" };
var hookFix = { kind: "report", action: "File the rows with the doctor report.", owner: "agent-pm-kit" };
var migrationsStaticFix = { kind: "offer", action: `Run migrate.py plan <ID> --project "<cwd>", then migrate.py apply <ID> --project "<cwd>" on the user's yes (apply restores on failure).`, owner: "agent-pm-kit" };
var rulesClaudeStaticFix = { kind: "offer", action: 'Run setup.py backup --config-dir "<cfg>", then setup.py apply --choice import --config-dir "<cfg>" (or /agent-pm-kit:setup if not set up).', owner: "agent-pm-kit" };
var rulesCodexStaticFix = { kind: "offer", action: "Run setup.py backup --platform codex, then setup.py apply --platform codex --choice import.", owner: "agent-pm-kit" };
var CODEX_TRUST_STEP = "trust them once per home: Codex CLI `/hooks`, or the Codex app's Settings > Hooks";
var trustFix = { kind: "report", action: `In Codex, ${CODEX_TRUST_STEP}.`, owner: "user" };
var hooksCodexStaticFix = { kind: "offer", action: `Run setup.py backup --platform codex, then setup.py hooks --platform codex; then ${CODEX_TRUST_STEP}.`, owner: "agent-pm-kit" };
var rulesAgyStaticFix = { kind: "offer", action: "Run setup.py backup --platform antigravity, then setup.py apply --platform antigravity --choice import.", owner: "agent-pm-kit" };
var hooksAgyStaticFix = { kind: "offer", action: "Run setup.py hooks --platform antigravity.", owner: "agent-pm-kit" };
var configLinksStaticFix = { kind: "offer", action: 'Run node "<state>/launch.mjs" config-links relink.', owner: "agent-pm-kit" };
var scheduledJobsStaticFix = { kind: "offer", action: "Run schedule.py install --job <job> on the user's yes.", owner: "agent-pm-kit" };
var personalStoreStaticFix = { kind: "report", action: "Edit or delete the named entry, then run personal.py sync.", owner: "user" };
var harnessesStaticFix = { kind: "offer", action: "Remove missing harnesses from worker.headless_harnesses with config.py set, or install the CLI and sign in.", owner: "agent-pm-kit" };
var routingOfferStaticFix = { kind: "offer", action: "Run route.py offer --refresh (network: agy models).", owner: "agent-pm-kit" };
var replyLanguageStaticFix = { kind: "report", action: "File the report with this check's detail.", owner: "agent-pm-kit" };
var pollHooksStaticFix = { kind: "report", action: "File the report; the sampler's poll should not fire plugin hooks.", owner: "agent-pm-kit" };
var samplerRowsStaticFix = { kind: "report", action: "Sign in the missing account (CLAUDE_CONFIG_DIR=<dir> claude, then /login), or install the sample scheduled job.", owner: "user" };
var otherPluginsStaticFix = { kind: "report", action: "Adjust the conflicting plugin's setting or pick one design corpus per repo.", owner: "user" };
var MIGRATION_REFUSAL_RE = /\bmigration\s+([0-9]+(?:\.[0-9]+)*_[a-z0-9_]+)\b/i;
var MANUAL_LINK_ACTIONS = {
  "real-dir": "move its contents into the primary or aside, then rerun",
  differs: "keep one copy and copy it over the other, then rerun",
  "foreign-link": "points elsewhere; inspect or remove the link, then rerun",
  "type-mismatch": "file/dir kind differs; inspect or move it aside, then rerun"
};
function q(value) {
  return `"${value}"`;
}
function uvCmd(ctx, relScript, args = []) {
  const script = ctx?.root ? path.join(ctx.root, relScript) : relScript;
  return ["uv", "run", "--no-project", "--quiet", q(script), ...args].join(" ");
}
function needsUv(run) {
  return (ctx) => ctx.uv ? run(ctx) : Promise.resolve({ status: "not tested", reason: "uv not found" });
}
function migrationsFix(ids, ctx) {
  const cwd = ctx?.cwd ?? ".";
  const steps = ids.map((id) => `${uvCmd(ctx, "tools/migrate.py", ["plan", id, "--project", q(cwd)])} (show plan), then ${uvCmd(ctx, "tools/migrate.py", ["apply", id, "--project", q(cwd)])} on the user's yes (apply restores on failure)`);
  return { kind: "offer", action: steps.join("; "), owner: "agent-pm-kit" };
}
function migrationRefusal(out, ctx) {
  if (out.status === 0) return null;
  for (const line of lines(out.stderr)) {
    const match = MIGRATION_REFUSAL_RE.exec(line);
    if (match) return { status: "warn", reason: line, detail: { migration: match[1] }, fix: migrationsFix([match[1]], ctx) };
  }
  return null;
}
function parseJson(stdout) {
  try {
    return { ok: true, value: JSON.parse(stdout) };
  } catch {
    const snippet = stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX);
    return { ok: false, outcome: { status: "fail", reason: `check error: unparseable output: ${snippet}` } };
  }
}
function failOutput(out) {
  if (out.timedOut) return { status: "fail", reason: `timeout ${RO_CHECK_TIMEOUT_MS / 1e3} s` };
  const reason = lastLine(out.stderr) || lastLine(out.stdout) || out.error || `exit ${out.status ?? "error"}`;
  return { status: "fail", reason };
}
function readJsonFile(file) {
  try {
    const parsed = JSON.parse(fs2.readFileSync(file, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
var VERSIONED_TOOLS = ["uv", "claude", "git", "node"];
function lastLine(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
}
function lines(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}
function cmdArgv(exe, args) {
  if (process.platform !== "win32" || !exe.toLowerCase().endsWith(".cmd")) return [exe, ...args];
  if ([exe, ...args].some((part) => /["%]/.test(part))) return null;
  const command = `""${exe}" ${args.map((arg) => `"${arg}"`).join(" ")}"`;
  return [process.env.ComSpec || "cmd.exe", "/d", "/s", "/c", command];
}
async function commandVersion(exe, shim, args, ctx) {
  const file = exe ?? shim;
  if (!file) return { version: "missing", warning: null, found: false, shim: false };
  const argv = cmdArgv(file, args);
  if (!argv) return { version: "missing", warning: "path not safe for cmd.exe", found: true, shim: true };
  const result = await runBounded(argv, { timeoutMs: VERSION_TIMEOUT_MS, signal: ctx.signal, windowsVerbatimArguments: shim !== null && process.platform === "win32" });
  const version = lastLine(`${result.stdout}
${result.stderr}`);
  const warning = result.timedOut ? "version timed out" : result.status !== 0 || !version ? "version unavailable" : null;
  return { version: version || "missing", warning, found: true, shim: shim !== null };
}
async function runPrereq(ctx) {
  const tools = {
    uv: { exe: ctx.uv, shim: null },
    claude: findExecutable("claude"),
    git: findExecutable("git"),
    node: findExecutable("node")
  };
  const [uv, claude, git, node] = await Promise.all([
    commandVersion(tools.uv.exe, tools.uv.shim, ["--version"], ctx),
    commandVersion(tools.claude.exe, tools.claude.shim, ["--version"], ctx),
    commandVersion(tools.git.exe, tools.git.shim, ["--version"], ctx),
    commandVersion(tools.node.exe, tools.node.shim, ["--version"], ctx)
  ]);
  const versions = { uv, claude, git, node };
  const missing = VERSIONED_TOOLS.filter((name) => !versions[name].found);
  const warnings = VERSIONED_TOOLS.filter((name) => versions[name].warning).map((name) => `${name}: ${versions[name].warning}`);
  if (claude.shim) warnings.push("claude.cmd shim");
  let nodeMajor = null;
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
      python = lastLine(`${py.stdout}
${py.stderr}`) || "missing";
      if (py.timedOut || py.status !== 0 || python === "missing") warnings.push("python: version unavailable");
    }
  }
  if (python === "missing") warnings.push("python not found");
  const osName = `${os2.type()} ${os2.release()} (${os2.machine()})`;
  const versionText = (value) => value.version === "missing" ? "missing" : value.version;
  const detail = {
    os: osName,
    node: `v${process.versions.node}`,
    nodeProcess: { executable: process.execPath, version: process.versions.node },
    pathNode: versionText(node),
    uv: versionText(uv),
    claude: `${versionText(claude)}${claude.shim ? " (claude.cmd)" : ""}`,
    git: versionText(git),
    python: python === "missing" ? "missing" : python.replace(/^Python\s+/i, ""),
    warnings
  };
  if (missing.length) return { status: "fail", reason: `missing: ${[...new Set(missing)].join(", ")}${warnings.length ? `; ${warnings.join("; ")}` : ""}`, detail };
  if (warnings.length) return { status: "warn", reason: warnings.join("; "), detail };
  return { status: "pass", reason: "all prerequisites found", detail };
}
async function runPluginValidate(ctx) {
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
  const reason = result.timedOut ? `timeout ${PLUGIN_VALIDATE_TIMEOUT_MS / 1e3} s` : lastLine(output) || `claude plugin validate failed (${result.status ?? "error"})`;
  return { status: "fail", reason, detail: { stdout: result.stdout, stderr: result.stderr } };
}
async function readTail(file, maxBytes = HOOK_LOG_TAIL_BYTES) {
  const handle = await fs2.promises.open(file, "r");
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
var worktreeFix = { kind: "report", action: "Inspect the worktree sets, their project rules and hook logs. Use worktree_set land, remove or prune as appropriate.", owner: "agent-pm-kit" };
async function notesHookErrors(file, since) {
  let text;
  try {
    text = await fs2.promises.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    return [`${file}: ${error instanceof Error ? error.message : String(error)}`];
  }
  const cutoff = since === null ? null : Date.parse(since);
  let count = 0;
  let latest = "";
  for (const line of text.split("\n")) {
    if (!line) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof row?.outcome !== "string" || !row.outcome.startsWith("error:")) continue;
    if (cutoff !== null && !(typeof row.time === "string" && Date.parse(row.time) >= cutoff)) continue;
    count++;
    latest = row.outcome;
  }
  return count ? [`${file}: ${count} hook error(s), latest ${latest}`] : [];
}
async function runWorktreeSets(ctx) {
  const checkout = findRoot(ctx.cwd, [".git"]);
  if (!checkout) return { status: "not tested", reason: "no project checkout" };
  const main2 = mainCheckout(checkout);
  const { repos, live, unlocked, unmerged } = inventory(main2);
  const roots = [main2, ...live];
  const staleRules = repos.includes(".claude") ? roots.flatMap((root) => {
    try {
      const { written, removed, problems } = generate(root, { check: true });
      return [...written, ...removed, ...problems].map((item) => `${root}: ${item}`);
    } catch (error) {
      return [`${root}: ${error instanceof Error ? error.message : String(error)}`];
    }
  }) : [];
  const hookLogs = (await Promise.all(roots.flatMap((root) => {
    const file = docsPaths(root).hookLog;
    return [`${file}.1`, file].map((log) => notesHookErrors(log, ctx.since));
  }))).flat();
  const warnings = [
    unlocked.length && "unlocked outer worktrees",
    Object.keys(unmerged).length && "unlanded member branches",
    staleRules.length && "stale project rules outputs",
    hookLogs.length && "project hook logs with errors"
  ].filter(Boolean);
  return warnings.length ? { status: "warn", reason: warnings.join(", "), detail: { unlocked, unmerged, staleRules, hookLogs } } : { status: "pass", reason: "no worktree set warnings" };
}
async function runHookErrors(ctx) {
  const plugin = JSON.parse(await fs2.promises.readFile(path.join(ctx.root, ".claude-plugin", "plugin.json"), "utf8"));
  let text;
  try {
    text = await readTail(path.join(ctx.state, "hook-errors.log"));
  } catch (error) {
    if (error.code === "ENOENT") return { status: "pass", reason: "no hook error log" };
    throw error;
  }
  const rows = text.split(/\r?\n/).flatMap((line) => {
    if (!line) return [];
    try {
      const row = JSON.parse(line);
      return typeof row.t === "string" ? [row] : [];
    } catch {
      return [];
    }
  });
  const sinceMs = ctx.since ? Date.parse(ctx.since) : null;
  const matched = sinceMs !== null ? rows.filter((row) => {
    const t = Date.parse(row.t);
    return Number.isFinite(t) && t >= sinceMs;
  }) : rows.filter((row) => row.version === plugin.version);
  const current = matched.slice(-HOOK_LOG_KEEP).sort((a, b) => Date.parse(a.t) - Date.parse(b.t) || a.t.localeCompare(b.t));
  if (!current.length) return { status: "pass", reason: ctx.since ? `no hook errors since ${ctx.since}` : "no hook errors for this version" };
  const oldest = current[0];
  const newest = current.at(-1);
  const recent = current.slice(-20);
  return {
    status: "warn",
    reason: `${current.length} since ${oldest.t}; newest ${newest.hook ?? "unknown"}: ${newest.msg ?? ""}`,
    detail: { rows: recent }
  };
}
var SHIPPED_SELFTESTS = [
  { label: "quota_sample", id: "quota-sample", script: "skills/delegation-orchestrator/scripts/quota_sample.py", args: ["--selftest"] },
  { label: "usage_refresh", id: "usage-refresh", script: "skills/delegation-orchestrator/scripts/usage_refresh.py", args: ["--selftest"] },
  { label: "accounts", id: "accounts", script: "tools/accounts.py", args: ["--selftest"] },
  { label: "export_usage", id: "export-usage", script: "skills/delegation-orchestrator/scripts/export_usage.py", args: ["--selftest"] },
  { label: "setup", id: "setup", script: "tools/setup.py", args: ["--selftest"] },
  { label: "project-docs", id: "project-docs", script: "skills/project-docs/tools/selftest.py" },
  { label: "quota_report_check", id: "quota-report-check", script: "skills/delegation-orchestrator/scripts/quota_report_check.py", args: ["--selftest"] },
  { label: "test_parity", id: "test-parity", script: "tests/test_parity.py" },
  { label: "test_schedule", id: "test-schedule", script: "tests/test_schedule.py" },
  { label: "node tests", id: "node-tests", nodeTests: true }
];
function selftestCheck(spec) {
  return {
    id: `selftest:${spec.id}`,
    group: "selftests",
    cost: "slow",
    timeoutMs: SELFTEST_TIMEOUT_MS,
    symptoms: [],
    fix: SELFTEST_FIX,
    run: async (ctx) => {
      if (!ctx.uv) return { status: "not tested", reason: "uv not found" };
      let argv;
      if (spec.fakePath) argv = [process.execPath, spec.fakePath];
      else if (spec.nodeTests) {
        const testDir = path.join(ctx.root, "tests");
        let tests = [];
        try {
          tests = fs2.readdirSync(testDir).filter((file) => file.endsWith(".mjs") && file !== "harness.mjs").sort().map((file) => path.join(testDir, file));
        } catch {
        }
        if (!tests.length) return { status: "not tested", reason: "no shipped tests" };
        argv = [process.execPath, "--test", ...tests];
      } else {
        const script = path.join(ctx.root, spec.script);
        argv = toolArgv(script, spec.args ?? []);
      }
      const result = await runBounded(argv, { cwd: os2.tmpdir(), timeoutMs: SELFTEST_TIMEOUT_MS, signal: ctx.signal });
      const rc = result.timedOut ? "timeout" : result.status ?? "error";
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
        detail: { label: spec.label, rc, tail: `${result.stdout}
${result.stderr}`.trim().slice(-SELFTEST_TAIL) }
      };
    }
  };
}
function classifyMigrations(out, ctx) {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!Array.isArray(parsed.value)) return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  const ids = parsed.value.map((row) => row && typeof row === "object" && typeof row.id === "string" ? row.id : "").filter(Boolean);
  if (!parsed.value.length) return { status: "pass", reason: "no pending migrations", detail: { pending: [] } };
  const listed = ids.length ? ids : parsed.value.map((_, index) => `#${index + 1}`);
  return { status: "warn", reason: `pending: ${listed.join(", ")}`, detail: { pending: listed }, fix: migrationsFix(listed, ctx) };
}
var runMigrations = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "migrate.py"), ["list", "--project", ctx.cwd]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyMigrations(result, ctx);
});
function classifyRulesClaude(out, setupRecord, ctx) {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!Array.isArray(parsed.value)) return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  if (!setupRecord || typeof setupRecord.choice !== "string") {
    return { status: "warn", reason: "setup not run", fix: { kind: "offer", action: "/agent-pm-kit:setup", owner: "agent-pm-kit" } };
  }
  const rows = parsed.value;
  const shadowed = rows.filter((row) => row?.status === "shadowed").map((row) => String(row.path ?? row.rule ?? "unknown"));
  if (shadowed.length) {
    return {
      status: "warn",
      reason: `your own file ${shadowed[0]} holds a plugin rule name: that plugin rule is not installed`,
      detail: { shadowed: shadowed.slice(0, 10) },
      fix: { kind: "report", action: `Rename your file(s), or keep them (setup.py apply --keep), then run /agent-pm-kit:setup: ${shadowed.slice(0, 5).join(", ")}`, owner: "user" }
    };
  }
  if (setupRecord.choice === "skip") return { status: "pass", reason: "declined in setup", detail: "declined in setup" };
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
      fix: { kind: "report", action: `Move or remove foreign file(s) from ${rulesDir}: ${paths.slice(0, 5).join(", ")}`, owner: "user" }
    };
  }
  return { status: "pass", reason: "all core rules imported", detail: { coreRows: rows.filter((row) => !row?.module).length } };
}
var runRulesClaude = needsUv(async (ctx) => {
  const setupRecord = readJsonFile(path.join(ctx.state, "setup.json"));
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), ["compare", "--config-dir", ctx.cfg]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesClaude(result, setupRecord, ctx);
});
function classifyRulesCodex(out, ctx) {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || typeof parsed.value.present !== "boolean") {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value;
  if (!data.present) return { status: "not tested", reason: "no Codex home" };
  const recorded = data.recorded;
  if (!recorded) return { status: "pass", reason: "not chosen in setup" };
  if (recorded.choice === "skip") return { status: "pass", reason: "declined in setup" };
  const homes = Array.isArray(data.homes) ? data.homes : [];
  const conflicts = homes.filter((home2) => home2?.override === "conflict");
  if (conflicts.length) {
    const dirs = conflicts.map((home2) => String(home2.dir ?? "unknown"));
    return {
      status: "fail",
      reason: `conflict in ${dirs.join(", ")} (AGENTS.override.md is not ours)`,
      detail: { conflicts: dirs },
      fix: { kind: "report", action: "Merge your AGENTS.override.md into AGENTS.md or move it aside, then rerun setup.", owner: "user" }
    };
  }
  const changed = homes.filter((home2) => home2?.inputs_changed === true).map((home2) => String(home2.dir ?? "unknown"));
  const absent = homes.filter((home2) => home2?.override === "absent").map((home2) => String(home2.dir ?? "unknown"));
  const olderSame = homes.flatMap((home2) => {
    const list = Array.isArray(home2?.older_pm_kit) ? home2.older_pm_kit : [];
    return list.filter((row) => row?.match === "same").map((row) => ({ dir: String(home2.dir ?? "unknown"), section: String(row.section ?? "") }));
  });
  if (changed.length || absent.length || olderSame.length) {
    const parts = [];
    if (changed.length) parts.push("AGENTS.override.md inputs changed since it was generated");
    if (absent.length) parts.push("AGENTS.override.md absent");
    if (olderSame.length) parts.push(`older pm-kit section(s) in AGENTS.md: ${olderSame.slice(0, 3).map((row) => row.section).join(", ")}`);
    const action = `${uvCmd(ctx, "tools/setup.py", ["backup", "--platform", "codex"])}, then ${uvCmd(ctx, "tools/setup.py", ["apply", "--platform", "codex", "--choice", "import"])}`;
    return { status: "warn", reason: parts.join("; "), detail: { changed, absent, olderSame: olderSame.slice(0, 10) }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  return { status: "pass", reason: "Codex rules up to date", detail: { homes: homes.length } };
}
var runRulesCodex = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), ["compare", "--platform", "codex"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesCodex(result, ctx);
});
var CODEX_EVENT_SNAKE = { SessionStart: "session_start", UserPromptSubmit: "user_prompt_submit", PreToolUse: "pre_tool_use", PostToolUse: "post_tool_use", PreCompact: "pre_compact", Stop: "stop" };
function codexTrustedKeys(toml) {
  const unq = (k) => k.startsWith('"') ? JSON.parse(k) : k.slice(1, -1);
  const out = /* @__PURE__ */ new Map();
  let table = null;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    const sub = line.match(/^\[\s*hooks\.state\.("(?:[^"\\]|\\.)*"|'[^']*')\s*\]$/);
    if (sub) {
      table = unq(sub[1]);
      continue;
    }
    if (/^\[/.test(line)) {
      table = /^\[\s*hooks\.state\s*\]$/.test(line) ? "" : null;
      continue;
    }
    if (table === null) continue;
    const hash = table ? line.match(/^trusted_hash\s*=\s*["']([^"']+)["']/) : null;
    if (table && hash) out.set(table, hash[1]);
    const inl = !table && line.match(/^("(?:[^"\\]|\\.)*"|'[^']*')\s*=\s*\{(.*)\}\s*$/);
    const inlHash = inl ? inl[2].match(/(^|[,{\s])trusted_hash\s*=\s*["']([^"']+)["']/) : null;
    if (inl && inlHash) out.set(unq(inl[1]), inlHash[2]);
  }
  return out;
}
var CODEX_MATCHER_EVENTS = /* @__PURE__ */ new Set(["PreToolUse", "PostToolUse", "SessionStart", "PreCompact"]);
var CODEX_HOOK_HASH = /^sha256:[0-9a-f]{64}$/;
var sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
function codexHookHash(event, group, handlerIndex) {
  const snake = CODEX_EVENT_SNAKE[event];
  const h = Array.isArray(group.hooks) ? group.hooks[handlerIndex] : void 0;
  if (!snake || !h || h.type !== "command" || typeof h.command !== "string") return null;
  const handler = {
    type: "command",
    command: process.platform === "win32" && typeof h.commandWindows === "string" ? h.commandWindows : h.command,
    timeout: Math.max(1, typeof h.timeout === "number" ? h.timeout : 600),
    async: h.async === true
  };
  if (typeof h.statusMessage === "string") handler.statusMessage = h.statusMessage;
  if (h.additionalContextLimit !== void 0 && h.additionalContextLimit !== 2500) handler.additionalContextLimit = h.additionalContextLimit;
  const identity = { event_name: snake, hooks: [handler] };
  if (CODEX_MATCHER_EVENTS.has(event) && typeof group.matcher === "string") identity.matcher = group.matcher;
  return "sha256:" + crypto.createHash("sha256").update(JSON.stringify(sortKeys(identity))).digest("hex");
}
function classifyCodexHooks(recorded, homes) {
  if (!homes.length) return { status: "not tested", reason: "no Codex home" };
  const fold = (p) => {
    const n = path.resolve(p).replace(/\\/g, "/");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  const rec = new Map(Object.entries(recorded ?? {}).map(([h, g]) => [fold(h), g]));
  const missing = [], untrusted = [], stale = [], unverifiable = [], setupBug = [], unset = [];
  for (const h of homes) {
    const own = rec.get(fold(h.home));
    if (!own) {
      unset.push(h.home);
      continue;
    }
    const file = path.join(h.home, "hooks.json");
    const trusted = new Map([...codexTrustedKeys(h.toml)].map(([k, hash]) => {
      const m = k.match(/^(.*):([a-z_]+:\d+:\d+)$/);
      return [m ? `${fold(m[1])}:${m[2]}` : k, hash];
    }));
    const events = h.hooks?.hooks ?? {};
    for (const [ev, group] of Object.entries(own)) {
      const arr = Array.isArray(events[ev]) ? events[ev] : [];
      const i = arr.findIndex((g) => isDeepStrictEqual(g, group));
      if (i < 0) {
        missing.push(`${file} ${ev}`);
        continue;
      }
      const handlers = group.hooks ?? [];
      for (let j = 0; j < handlers.length; j++) {
        const hash = codexHookHash(ev, group, j);
        if (hash === null) {
          setupBug.push(`${file} ${ev}`);
          continue;
        }
        const stored = trusted.get(`${fold(file)}:${CODEX_EVENT_SNAKE[ev]}:${i}:${j}`);
        if (stored === void 0) untrusted.push(`${file} ${ev}`);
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
async function runHooksCodex(ctx) {
  const read = (f) => {
    try {
      return fs2.readFileSync(f, "utf8");
    } catch {
      return "";
    }
  };
  const homes = codexHomes().map((h) => ({ home: h, hooks: readJsonFile(path.join(h, "hooks.json")), toml: read(path.join(h, "config.toml")) }));
  const platforms = readJsonFile(path.join(ctx.state, "setup.json"))?.platforms;
  return classifyCodexHooks(platforms?.["codex-hooks"] ?? null, homes);
}
function classifyRulesAntigravity(out, ctx) {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || typeof parsed.value.present !== "boolean") {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value;
  if (!data.present) return { status: "not tested", reason: "no ~/.gemini" };
  const recorded = data.recorded;
  if (!recorded) return { status: "pass", reason: "not chosen in setup" };
  if (recorded.choice === "skip") return { status: "pass", reason: "declined in setup" };
  const files = Array.isArray(data.files) ? data.files : [];
  const t3 = Array.isArray(data.t3) ? data.t3 : [];
  const expected = Array.isArray(recorded.rules) && recorded.rules.length ? /* @__PURE__ */ new Set([...recorded.rules.filter((name) => typeof name === "string" && name.startsWith("shared/")).map((name) => name.slice("shared/".length)), "personal"]) : null;
  const fileConflicts = files.filter((row) => row?.status === "conflict");
  const t3Conflicts = t3.filter((row) => row?.status === "conflict");
  if (fileConflicts.length || t3Conflicts.length) {
    const names = [...fileConflicts.map((row) => String(row.rule ?? row.path ?? "unknown")), ...t3Conflicts.map((row) => String(row.path ?? row.dir ?? "t3"))];
    return {
      status: "fail",
      reason: `conflict: ${names.slice(0, 3).join(", ")}`,
      detail: { fileConflicts: fileConflicts.map((row) => row.path), t3Conflicts: t3Conflicts.map((row) => row.path) },
      fix: { kind: "report", action: "Move conflicting rule file(s) aside or fix unparseable T3 rules.json, then rerun setup.", owner: "user" }
    };
  }
  const ownAbsent = files.filter((row) => row?.status === "absent" && row?.own === true);
  const absentFiles = files.filter((row) => row?.status === "absent" && row?.own !== true && (expected === null || expected.has(String(row.rule ?? ""))));
  const missingT3 = t3.filter((row) => row?.status === "missing");
  if (absentFiles.length || ownAbsent.length || missingT3.length) {
    const parts = [];
    if (absentFiles.length) parts.push(`absent rule(s): ${absentFiles.slice(0, 5).map((row) => String(row.rule ?? "unknown")).join(", ")}`);
    if (ownAbsent.length) parts.push(`own rule(s) without import file: ${ownAbsent.slice(0, 5).map((row) => String(row.rule ?? "unknown")).join(", ")}`);
    if (missingT3.length) parts.push(`T3 rules.json missing entry (${missingT3.length})`);
    const action = `${uvCmd(ctx, "tools/setup.py", ["backup", "--platform", "antigravity"])}, then ${uvCmd(ctx, "tools/setup.py", ["apply", "--platform", "antigravity", "--choice", "import"])}`;
    return {
      status: "warn",
      reason: parts.join("; "),
      detail: { absent: absentFiles.map((row) => row.rule), own: ownAbsent.map((row) => row.rule), t3Missing: missingT3.map((row) => row.dir) },
      fix: { kind: "offer", action, owner: "agent-pm-kit" }
    };
  }
  return { status: "pass", reason: "Antigravity rules up to date", detail: { files: files.filter((row) => row?.status === "ours").length, t3: t3.length } };
}
var runRulesAntigravity = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), ["compare", "--platform", "antigravity"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRulesAntigravity(result, ctx);
});
function classifyAntigravityHooks(recorded, homes) {
  if (!homes.length) return { status: "not tested", reason: "no Antigravity home" };
  const fold = (p) => {
    const n = path.resolve(p).replace(/\\/g, "/");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  const rec = new Map(Object.entries(recorded ?? {}).map(([h, def]) => [fold(h), def]));
  const missing = [], drifted = [], disabled = [], unset = [];
  for (const h of homes) {
    const own = rec.get(fold(h.home));
    if (!own) {
      unset.push(h.home);
      continue;
    }
    const file = path.join(h.home, "config", "hooks.json");
    const cur = h.hooks && typeof h.hooks === "object" && !Array.isArray(h.hooks) ? h.hooks[NAME] : void 0;
    if (cur === void 0) {
      missing.push(file);
      continue;
    }
    if (cur && typeof cur === "object" && !Array.isArray(cur) && cur.enabled === false) {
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
async function runHooksAntigravity(ctx) {
  const homes = antigravityHomes().map((h) => ({ home: h, hooks: readJsonFile(path.join(h, "config", "hooks.json")) }));
  const platforms = readJsonFile(path.join(ctx.state, "setup.json"))?.platforms;
  return classifyAntigravityHooks(platforms?.["antigravity-hooks"] ?? null, homes);
}
function classifyConfigLinks(out, hasManifest, ctx) {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 || out.timedOut) {
    if (!out.timedOut && (out.status === 2 || /is not a config dir/i.test(out.stderr))) {
      return {
        status: "warn",
        reason: lastLine(out.stderr) || "primary no longer a discovered config dir",
        detail: { rc: out.status },
        fix: { kind: "report", action: "Rerun /agent-pm-kit:setup step 6 to pick an existing primary config dir.", owner: "user" }
      };
    }
    return failOutput(out);
  }
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || typeof parsed.value.needed !== "boolean") {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value;
  const dirs = Array.isArray(data.dirs) ? data.dirs : [];
  if (!data.needed) return { status: "pass", reason: "one config dir", detail: { dirs: dirs.length } };
  if (!hasManifest) return { status: "pass", reason: `${dirs.length} config dirs, not linked (setup step 6)`, detail: { dirs: dirs.length, linked: false } };
  const mirrors = Array.isArray(data.mirrors) ? data.mirrors : [];
  const excluded = mirrors.filter((mirror) => Boolean(mirror?.excluded)).map((mirror) => ({ dir: String(mirror.dir ?? "unknown"), reason: String(mirror.excluded) }));
  const unlinked = mirrors.filter((mirror) => !mirror?.excluded).flatMap((mirror) => {
    const items = Array.isArray(mirror?.items) ? mirror.items : [];
    return items.filter((item) => item?.status !== "linked").map((item) => ({ dir: String(mirror.dir ?? "unknown"), item: String(item.item ?? "unknown"), status: String(item.status ?? "unknown") }));
  });
  if (!excluded.length && !unlinked.length) return { status: "pass", reason: "all config links intact", detail: { mirrors: mirrors.length } };
  const parts = [];
  if (unlinked.length) {
    const first = unlinked[0];
    parts.push(`${first.dir} ${first.item}: ${first.status}${unlinked.length > 1 ? ` (+${unlinked.length - 1} more)` : ""}`);
  }
  if (excluded.length) parts.push(`${excluded[0].dir}: ${excluded[0].reason}`);
  const manualStatuses = [...new Set(unlinked.map((row) => row.status).filter((status) => status in MANUAL_LINK_ACTIONS))];
  const launch = ctx?.state ? path.join(ctx.state, "launch.mjs") : "launch.mjs";
  let fix;
  if (manualStatuses.length) {
    const notes = manualStatuses.map((status) => `${status}: ${MANUAL_LINK_ACTIONS[status]}`).join("; ");
    fix = { kind: "report", action: `${notes}.`, owner: "user" };
  } else if (!unlinked.length && excluded.length) {
    fix = { kind: "report", action: `${excluded[0].dir}: ${excluded[0].reason}`, owner: "user" };
  } else {
    fix = { kind: "offer", action: `node ${q(launch)} config-links relink`, owner: "agent-pm-kit" };
  }
  return { status: "warn", reason: parts.join("; "), detail: { unlinked: unlinked.slice(0, 10), excluded: excluded.slice(0, 5) }, fix };
}
var runConfigLinks = needsUv(async (ctx) => {
  const manifest = readJsonFile(path.join(ctx.state, "config-links.json"));
  const hasManifest = typeof manifest?.primary === "string" && manifest.primary.length > 0;
  const args = ["links", "plan"];
  if (hasManifest) {
    args.push("--primary", manifest.primary);
    const hardlinks = Array.isArray(manifest.hardlinks) ? manifest.hardlinks.filter((item) => typeof item === "string") : [];
    const junctions = Array.isArray(manifest.junctions) ? manifest.junctions.filter((item) => typeof item === "string") : [];
    const share = [...hardlinks, ...junctions];
    if (share.length) args.push("--share", share.join(","));
  }
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "setup.py"), args), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyConfigLinks(result, hasManifest, ctx);
});
function classifyScheduledJobs(out, setupRecord, ctx) {
  if (out.timedOut) return failOutput(out);
  const outLines = lines(out.stdout);
  const absent = outLines.flatMap((line) => {
    const match = /^(.+?):\s*not installed$/i.exec(line);
    return match ? [match[1].trim()] : [];
  });
  const notInstalled = absent.filter((name) => setupRecord?.t3 === true || !name.endsWith("-keepalive"));
  const lingerNo = outLines.some((line) => /^linger:\s*no\b|\bLinger=no\b/i.test(line));
  if (out.status === 0 || out.status === 1 && absent.length && !notInstalled.length) {
    if (lingerNo) {
      return {
        status: "warn",
        reason: "timers stop at logout",
        detail: { lines: outLines.slice(0, 10) },
        fix: { kind: "report", action: 'Run loginctl enable-linger "$USER" if you want timers to keep running after logout.', owner: "user" }
      };
    }
    return { status: "pass", reason: "scheduled jobs installed", detail: { lines: outLines.slice(0, 10) } };
  }
  if (out.status === 1) {
    const parts = [];
    if (notInstalled.length) parts.push(`not installed: ${notInstalled.join(", ")}`);
    if (lingerNo) parts.push("timers stop at logout");
    const reason = parts.length ? parts.join("; ") : lastLine(out.stderr) || lastLine(out.stdout) || "scheduled jobs not installed";
    const jobArgs = notInstalled.length ? notInstalled.map((name) => name.replace(/^agent-pm-kit-/, "")) : ["sample"];
    const action = jobArgs.map((job) => uvCmd(ctx, "tools/schedule.py", ["install", "--job", job])).join("; ");
    return { status: "warn", reason, detail: { notInstalled, lingerNo, lines: outLines.slice(0, 10) }, fix: { kind: "offer", action, owner: "agent-pm-kit" } };
  }
  return failOutput(out);
}
var runScheduledJobs = needsUv(async (ctx) => {
  const script = path.join(ctx.root, "tools", "schedule.py");
  if (!fs2.existsSync(script)) return { status: "not tested", reason: "schedule.py absent" };
  const result = await runBounded(toolArgv(script, ["status"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyScheduledJobs(result, readJsonFile(path.join(ctx.state, "setup.json")), ctx);
});
function classifyPersonalStore(out, ctx) {
  const refusal = migrationRefusal(out, ctx);
  if (refusal) return refusal;
  if (out.status !== 0 && out.status !== 1 || out.timedOut) return failOutput(out);
  const parsed = parseJson(out.stdout);
  if (!parsed.ok) return parsed.outcome;
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value) || !Array.isArray(parsed.value.problems)) {
    return { status: "fail", reason: `check error: unparseable output: ${out.stdout.replace(/\s+/g, " ").trim().slice(0, UNPARSEABLE_SNIPPET_MAX)}` };
  }
  const data = parsed.value;
  const entries = typeof data.entries === "number" ? data.entries : 0;
  if (out.status === 0 && !data.problems.length) return { status: "pass", reason: `${entries} entries valid`, detail: { entries } };
  const first = data.problems.slice(0, 3).map((row) => `${String(row?.file ?? "unknown")}: ${String(row?.problem ?? "invalid")}`).join("; ");
  const reason = data.problems.length ? `${data.problems.length} problems: ${first}` : "personal store check failed";
  return {
    status: "warn",
    reason,
    detail: { entries, problems: data.problems.slice(0, 10) },
    fix: { kind: "report", action: `Edit or delete the named entry, then run ${uvCmd(ctx, "tools/personal.py", ["sync"])}`, owner: "user" }
  };
}
var runPersonalStore = needsUv(async (ctx) => {
  const storeDir = path.join(ctx.state, "personal");
  if (!fs2.existsSync(storeDir)) return { status: "not tested", reason: "no personal store" };
  const result = await runBounded(toolArgv(path.join(ctx.root, "tools", "personal.py"), ["check"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyPersonalStore(result, ctx);
});
function classifyHarnesses(rows, ctx) {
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
async function runHarnesses(ctx) {
  return classifyHarnesses(harnessStatus(), ctx);
}
function classifyRoutingOffer(out, ctx) {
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
    fix: { kind: "offer", action: uvCmd(ctx, "skills/delegation-orchestrator/scripts/route.py", ["offer", "--refresh"]), owner: "agent-pm-kit" }
  };
}
var runRoutingOffer = needsUv(async (ctx) => {
  const result = await runBounded(toolArgv(path.join(ctx.root, "skills", "delegation-orchestrator", "scripts", "route.py"), ["offer", "--cached"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  return classifyRoutingOffer(result, ctx);
});
function classifyReplyLanguage(saved, tag = "") {
  if (saved === "absent") {
    return { status: "warn", reason: "reply language not set: language note and lang-check are off", detail: {}, fix: { kind: "report", action: `Run the setup skill's reply language step (setup.py language <tag>, or "" for none).`, owner: "user" } };
  }
  if (saved === "malformed") {
    return { status: "warn", reason: "reply_language in options.json is not a BCP-47 tag: ignored", detail: {}, fix: { kind: "report", action: "Rerun setup.py language <tag> with a BCP-47 tag (en, zh-TW).", owner: "user" } };
  }
  if (saved === "empty") return { status: "pass", reason: "reply language empty: no language hook", detail: {} };
  return { status: "pass", reason: `reply language ${tag}`, detail: {} };
}
async function runReplyLanguage(ctx) {
  const opts = readJsonFile(path.join(ctx.state, "options.json"));
  const raw = opts?.reply_language;
  if (raw === void 0 || raw === null) return classifyReplyLanguage("absent");
  if (typeof raw !== "string") return classifyReplyLanguage("malformed");
  if (raw.trim() === "") return classifyReplyLanguage("empty");
  const tag = replyLanguageOf(opts ?? {});
  return tag ? classifyReplyLanguage("tag", tag) : classifyReplyLanguage("malformed");
}
function countFileLines(file) {
  try {
    const text = fs2.readFileSync(file, "utf8");
    if (!text) return 0;
    return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
  } catch {
    return 0;
  }
}
async function runPollHooks(ctx) {
  if (!ctx.probePoll) return { status: "not tested", reason: "needs --probe-poll: one quota poll of this account, no model call" };
  if (!ctx.uv) return { status: "not tested", reason: "uv not found" };
  const acctLog = path.join(ctx.state, "session-acct.jsonl");
  const before = countFileLines(acctLog);
  const tmpDir = await fs2.promises.mkdtemp(path.join(os2.tmpdir(), "agent-pm-kit-poll-"));
  let result;
  try {
    const script = path.join(ctx.root, "skills", "delegation-orchestrator", "scripts", "usage_refresh.py");
    result = await runBounded(toolArgv(script, ["--force", "--log", path.join(tmpDir, "log.jsonl")]), { timeoutMs: POLL_TIMEOUT_MS, signal: ctx.signal });
  } finally {
    await fs2.promises.rm(tmpDir, { recursive: true, force: true });
  }
  const added = countFileLines(acctLog) - before;
  if (result.timedOut || result.status !== 0) {
    return { status: "not tested", reason: "poll failed: no login?", detail: { rc: result.timedOut ? "timeout" : result.status, added } };
  }
  if (added === 0) return { status: "pass", reason: "poll fired no plugin hooks", detail: { rc: 0, added: 0 } };
  return { status: "fail", reason: "the sampler's poll fired plugin hooks", detail: { rc: 0, added } };
}
function parseAccountsList(stdout) {
  const out = [];
  for (const line of lines(stdout)) {
    const match = /^(\S+)\s+(\S+)\s+(.+)$/.exec(line);
    if (match) out.push({ name: match[1], acct: match[2], dir: match[3].trim() });
  }
  return out;
}
function recentSamplerAccts(jsonlText, nowSec = Date.now() / 1e3) {
  const accts = /* @__PURE__ */ new Set();
  for (const line of jsonlText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === "object" && typeof obj.acct === "string" && obj.acct && nowSec - Number(obj.t ?? 0) < SAMPLER_WINDOW_SECONDS) {
        accts.add(obj.acct);
      }
    } catch {
    }
  }
  return accts;
}
function classifySamplerRows(jsonlText, accounts, options = {}) {
  const loggedIn = accounts.filter((entry) => entry.acct && entry.acct !== "-");
  const recent = recentSamplerAccts(jsonlText, options.nowSec);
  const missing = loggedIn.filter((entry) => !recent.has(entry.acct));
  if (!missing.length) {
    return { status: "pass", reason: `${loggedIn.length} logged-in account(s) sampled in last 15 min`, detail: { loggedIn: loggedIn.length } };
  }
  const names = missing.map((entry) => entry.name);
  const prefix = (options.platform ?? process.platform) === "darwin" ? "macOS Keychain: " : "";
  const fix = options.scheduleWarn ? { kind: "offer", action: uvCmd(options.ctx, "tools/schedule.py", ["install", "--job", "sample"]), owner: "agent-pm-kit" } : { kind: "report", action: missing.map((entry) => `Sign in ${entry.name}: CLAUDE_CONFIG_DIR=${q(entry.dir)} claude, then /login`).join("; "), owner: "user" };
  return {
    status: "warn",
    reason: `${prefix}no sample in 15 min: ${names.join(", ")}`,
    detail: { missing: names },
    fix
  };
}
var runSamplerRows = needsUv(async (ctx) => {
  const logFile = path.join(ctx.state, "usage-log.jsonl");
  let text;
  try {
    text = await readTail(logFile, SAMPLER_LOG_TAIL_BYTES);
  } catch (error) {
    if (error.code === "ENOENT") return { status: "not tested", reason: "no samples yet" };
    throw error;
  }
  const acctsOut = await runBounded(toolArgv(path.join(ctx.root, "tools", "accounts.py"), ["list"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
  if (acctsOut.timedOut || acctsOut.status !== 0 && acctsOut.status !== 1) return failOutput(acctsOut);
  const accounts = acctsOut.status === 0 ? parseAccountsList(acctsOut.stdout) : [];
  const loggedIn = accounts.filter((entry) => entry.acct && entry.acct !== "-");
  const recent = recentSamplerAccts(text);
  const hasMissing = loggedIn.some((entry) => !recent.has(entry.acct));
  let scheduleWarn = false;
  if (hasMissing) {
    const schedScript = path.join(ctx.root, "tools", "schedule.py");
    if (fs2.existsSync(schedScript)) {
      const schedOut = await runBounded(toolArgv(schedScript, ["status"]), { timeoutMs: RO_CHECK_TIMEOUT_MS, signal: ctx.signal });
      if (schedOut.status === 1) {
        scheduleWarn = classifyScheduledJobs(schedOut, readJsonFile(path.join(ctx.state, "setup.json")), ctx).status === "warn";
      }
    }
  }
  return classifySamplerRows(text, accounts, { scheduleWarn, ctx });
});
function isDirectoryPath(target) {
  try {
    return fs2.statSync(target).isDirectory();
  } catch {
    return false;
  }
}
async function runOtherPlugins(ctx) {
  const settingsFile = path.join(ctx.cfg, "settings.json");
  let settingsUnparseable = false;
  let enabled = [];
  if (fs2.existsSync(settingsFile)) {
    try {
      const parsed = JSON.parse(fs2.readFileSync(settingsFile, "utf8").replace(/^\uFEFF/, ""));
      const plugins = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.enabledPlugins : null;
      if (plugins && typeof plugins === "object" && !Array.isArray(plugins)) {
        enabled = Object.entries(plugins).filter(([, v]) => v === true).map(([k]) => k).sort();
      }
    } catch {
      settingsUnparseable = true;
    }
  }
  const cmKey = enabled.find((key) => key.startsWith("claude-mem@")) ?? null;
  const kgKey = enabled.find((key) => key.startsWith("knowledge-graph@")) ?? null;
  const hasCm = cmKey !== null || isDirectoryPath(path.join(home(), ".claude-mem"));
  const hasKg = kgKey !== null;
  const conflictLines = [];
  if (hasCm) conflictLines.push(`- claude-mem: ${CM_NOTE}`);
  if (hasKg) conflictLines.push(`- knowledge-graph: ${KG_NOTE}`);
  for (const key of enabled) {
    if (key.split("@")[0] !== "agent-pm-kit") conflictLines.push(`- enabled plugin: \`${key}\``);
  }
  const skillsDir = path.join(ctx.cfg, "skills");
  try {
    const names = fs2.readdirSync(skillsDir).filter((name) => !name.startsWith(".") && isDirectoryPath(path.join(skillsDir, name))).sort();
    for (const name of names) conflictLines.push(`- skill dir: \`${name}\``);
  } catch {
  }
  if (!conflictLines.length) conflictLines.push("- none detected");
  const detail = conflictLines.length > DETAIL_LINES_MAX ? { lines: conflictLines.slice(0, DETAIL_LINES_MAX), total: conflictLines.length } : { lines: conflictLines };
  if (hasCm || hasKg || settingsUnparseable) {
    const reasons = [];
    const actions = [];
    const owners = [];
    if (hasCm) {
      reasons.push(CM_NOTE);
      actions.push("Set CLAUDE_MEM_FILE_READ_GATE_ENABLED=false in ~/.claude-mem/settings.json if hidden notes matter more.");
      owners.push(cmKey ?? "claude-mem");
    }
    if (hasKg) {
      reasons.push(KG_NOTE);
      actions.push("Pick one design corpus per repo (knowledge-graph or project-docs).");
      owners.push(kgKey);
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
      fix: { kind: "report", action: actions.join(" "), owner: owners.join(", ") }
    };
  }
  return { status: "pass", reason: "no known plugin conflicts", detail, reportLines: conflictLines };
}
var CORE_CHECKS = [
  {
    id: "prereq",
    group: "base",
    cost: "ro",
    timeoutMs: PREREQ_TIMEOUT_MS,
    symptoms: [],
    fix: prereqFix,
    run: runPrereq
  },
  {
    id: "plugin-validate",
    group: "base",
    cost: "ro",
    timeoutMs: PLUGIN_VALIDATE_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"],
    fix: validateFix,
    run: runPluginValidate
  },
  {
    id: "hook-errors",
    group: "base",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["session-note-missing", "stop-loop-or-block", "slow-session", "language", "docs-state-wrong"],
    fix: hookFix,
    run: runHookErrors
  },
  {
    id: "migrations",
    group: "base",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "docs-state-wrong", "memory-wrong"],
    fix: migrationsStaticFix,
    run: runMigrations
  },
  {
    id: "worktree-sets",
    group: "routing",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "routing-or-dispatch", "docs-state-wrong"],
    fix: worktreeFix,
    run: runWorktreeSets
  },
  {
    id: "rules-claude",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"],
    fix: rulesClaudeStaticFix,
    run: runRulesClaude
  },
  {
    id: "rules-codex",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"],
    fix: rulesCodexStaticFix,
    run: runRulesCodex
  },
  {
    id: "hooks-codex",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"],
    fix: hooksCodexStaticFix,
    run: runHooksCodex
  },
  {
    id: "rules-antigravity",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed"],
    fix: rulesAgyStaticFix,
    run: runRulesAntigravity
  },
  {
    id: "hooks-antigravity",
    group: "rules",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["rules-not-followed", "session-note-missing"],
    fix: hooksAgyStaticFix,
    run: runHooksAntigravity
  },
  {
    id: "config-links",
    group: "links",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["links-broken"],
    fix: configLinksStaticFix,
    run: runConfigLinks
  },
  {
    id: "scheduled-jobs",
    group: "jobs",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["quota-wrong"],
    fix: scheduledJobsStaticFix,
    run: runScheduledJobs
  },
  {
    id: "personal-store",
    group: "store",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["memory-wrong"],
    fix: personalStoreStaticFix,
    run: runPersonalStore
  },
  {
    id: "harnesses",
    group: "routing",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["routing-or-dispatch"],
    fix: harnessesStaticFix,
    run: runHarnesses
  },
  {
    id: "routing-offer",
    group: "routing",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS,
    symptoms: ["routing-or-dispatch"],
    fix: routingOfferStaticFix,
    run: runRoutingOffer
  },
  {
    id: "reply-language",
    group: "quota",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["language"],
    fix: replyLanguageStaticFix,
    run: runReplyLanguage
  },
  {
    id: "poll-hooks",
    group: "quota",
    cost: "poll",
    timeoutMs: POLL_TIMEOUT_MS,
    symptoms: ["quota-wrong"],
    fix: pollHooksStaticFix,
    run: runPollHooks
  },
  {
    id: "sampler-rows",
    group: "quota",
    cost: "ro",
    timeoutMs: RO_CHECK_TIMEOUT_MS * 2,
    symptoms: ["quota-wrong"],
    fix: samplerRowsStaticFix,
    run: runSamplerRows
  },
  {
    id: "other-plugins",
    group: "conflicts",
    cost: "ro",
    timeoutMs: VERSION_TIMEOUT_MS,
    symptoms: ["memory-wrong", "intake-or-search", "stop-loop-or-block", "session-note-missing"],
    fix: otherPluginsStaticFix,
    run: runOtherPlugins
  }
];
var CHECKS = [...CORE_CHECKS, ...SHIPPED_SELFTESTS.map(selftestCheck)];
function checksForRoot(root, fakeSelftests = []) {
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
    try {
      return fs2.readdirSync(testsDir).filter((file) => file.endsWith(".mjs") && file !== "harness.mjs");
    } catch {
      return [];
    }
  })();
  return [
    ...CORE_CHECKS,
    ...SHIPPED_SELFTESTS.filter((spec) => spec.nodeTests ? nodeTestFiles.length > 0 : fs2.existsSync(path.join(root, spec.script))).map(selftestCheck)
  ];
}
function validateRegistry(checks) {
  const ids = /* @__PURE__ */ new Set();
  const covered = /* @__PURE__ */ new Set();
  for (const check of checks) {
    if (!/^[a-z0-9:-]+$/.test(check.id)) throw new Error(`invalid id ${check.id}`);
    if (ids.has(check.id)) throw new Error(`duplicate id ${check.id}`);
    ids.add(check.id);
    for (const symptom of check.symptoms) {
      if (!TAGS.includes(symptom)) throw new Error(`${check.id}: unknown symptom ${symptom}`);
      covered.add(symptom);
    }
    if (check.fix.kind !== "offer" && check.fix.kind !== "report") throw new Error(`${check.id}: invalid fix kind ${check.fix.kind}`);
    if (!Number.isFinite(check.timeoutMs) || check.timeoutMs <= 0) throw new Error(`${check.id}: timeout must be > 0`);
  }
  const uncovered = TAGS.filter((tag) => !covered.has(tag));
  if (uncovered.length) throw new Error(`uncovered symptom tag(s): ${uncovered.join(", ")}`);
}

// plugins/agent-pm-kit/lib/doctor.ts
var USAGE = `Usage:
  doctor [--check ID[,ID] | --symptom TAG[,TAG]] [--since ISO] [--full] [--probe-poll] [--md FILE] [--config-dir DIR]
  doctor --list-checks
  doctor file-report FILE [--repo OWNER/NAME]`;
var MAX_CHECKS = 4;
var MAX_SELFTESTS = 2;
var VERDICT_MAX = 200;
var ISSUE_URL_MAX = 7e3;
var DETAIL_MAX = 2e3;
var CUT_MARKER = "(cut)";
var MILLISECONDS_PER_SECOND = 1e3;
var SECONDS_DIGITS = 1;
var FULL_REPORT_LINES = /* @__PURE__ */ new WeakMap();
var UsageError = class extends Error {
};
function errorLine(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(/\r?\n/, 1)[0].trim();
}
function limitedDetail(detail) {
  if (detail === void 0) return null;
  let serialized;
  try {
    serialized = JSON.stringify(detail) ?? "null";
  } catch {
    serialized = String(detail);
  }
  if (serialized.length <= DETAIL_MAX) return detail;
  return serialized.slice(0, DETAIL_MAX - CUT_MARKER.length) + CUT_MARKER;
}
function seconds(ms) {
  return Number((ms / MILLISECONDS_PER_SECOND).toFixed(SECONDS_DIGITS));
}
function secondsLabel(value) {
  return `${value.toFixed(SECONDS_DIGITS)} s`;
}
function lastNonEmpty(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? "";
}
function rowFor(check, status, reason, detail, elapsed, fix, reportLines) {
  const row = {
    id: check.id,
    group: check.group,
    status,
    reason,
    detail: limitedDetail(detail),
    seconds: seconds(elapsed),
    cost: check.cost,
    symptoms: check.symptoms,
    fix: status === "warn" || status === "fail" ? fix ?? check.fix : null
  };
  if (reportLines) FULL_REPORT_LINES.set(row, reportLines);
  return row;
}
async function runOne(check, ctx) {
  const started = performance.now();
  const controller = new AbortController();
  const relayAbort = () => controller.abort();
  if (ctx.signal.aborted) controller.abort();
  else ctx.signal.addEventListener("abort", relayAbort, { once: true });
  let timer;
  try {
    const task = Promise.resolve().then(() => check.run({ ...ctx, signal: controller.signal }));
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ timedOut: true });
      }, check.timeoutMs);
    });
    const outcome = await Promise.race([task, timeout]);
    const elapsed = performance.now() - started;
    if ("timedOut" in outcome) return rowFor(check, "fail", `timeout ${secondsLabel(check.timeoutMs / MILLISECONDS_PER_SECOND)}`, null, elapsed);
    return rowFor(check, outcome.status, outcome.reason ?? null, outcome.detail, elapsed, outcome.fix, outcome.reportLines);
  } catch (error) {
    const elapsed = performance.now() - started;
    return rowFor(check, "fail", `check error: ${errorLine(error)}`, null, elapsed);
  } finally {
    if (timer) clearTimeout(timer);
    ctx.signal.removeEventListener("abort", relayAbort);
  }
}
async function runChecks(checks, ctx) {
  const rows = new Array(checks.length);
  const pending = new Set(checks.map((_check, index) => index));
  let running = 0;
  let selftestsRunning = 0;
  let completed = 0;
  return new Promise((resolve) => {
    const schedule = () => {
      while (running < MAX_CHECKS) {
        const index = [...pending].find((candidate) => checks[candidate].group !== "selftests" || selftestsRunning < MAX_SELFTESTS);
        if (index === void 0) return;
        pending.delete(index);
        const check = checks[index];
        running++;
        if (check.group === "selftests") selftestsRunning++;
        void runOne(check, ctx).then((row) => {
          rows[index] = row;
          running--;
          if (check.group === "selftests") selftestsRunning--;
          completed++;
          process.stderr.write(`doctor: ${row.id} ${row.status} ${secondsLabel(row.seconds)}
`);
          if (completed === checks.length) resolve(rows);
          else schedule();
        });
      }
    };
    if (!checks.length) resolve([]);
    else schedule();
  });
}
function countsFor(rows) {
  const counts = { pass: 0, warn: 0, fail: 0, "not tested": 0 };
  for (const row of rows) counts[row.status]++;
  return counts;
}
function stamp(date) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.(\d+)Z$/, "$1Z");
}
async function recordHistory(result, state) {
  const dir = path2.join(state, "doctor");
  await fs3.promises.mkdir(dir, { recursive: true });
  const jsonFiles = async () => (await fs3.promises.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => entry.name).sort();
  const before = await jsonFiles();
  if (before.length) {
    const latest = JSON.parse(await fs3.promises.readFile(path2.join(dir, before.at(-1)), "utf8"));
    const old = new Map(latest.checks.map((row) => [row.id, row.status]));
    for (const row of result.checks) {
      const was = old.get(row.id);
      if (was !== void 0 && was !== row.status) row.was = was;
    }
  }
  const file = path2.join(dir, `${stamp(/* @__PURE__ */ new Date())}-${process.pid}.json`);
  writeFileAtomic(file, `${JSON.stringify(result, null, 1)}
`);
  const after = await jsonFiles();
  for (const old of after.slice(0, Math.max(0, after.length - 10))) {
    try {
      await fs3.promises.rm(path2.join(dir, old));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}
function objectValue(value) {
  return value !== null && typeof value === "object" ? value : {};
}
function cell(value, redact) {
  return redact(String(value ?? "")).slice(0, VERDICT_MAX).replace(/\|/g, "/").replace(/[\r\n]+/g, " ");
}
function markdownReport(result) {
  const redact = redactor();
  const prereq = objectValue(result.checks.find((row) => row.id === "prereq")?.detail);
  const otherRow = result.checks.find((row) => row.id === "other-plugins");
  const fullConflictLines = otherRow ? FULL_REPORT_LINES.get(otherRow) : void 0;
  const conflicts = objectValue(otherRow?.detail);
  const conflictLines = fullConflictLines ? [...fullConflictLines] : Array.isArray(conflicts.lines) ? conflicts.lines.map(String) : ["- not checked"];
  const checks = result.checks.filter((row) => row.group !== "selftests");
  const selftests = result.checks.filter((row) => row.group === "selftests");
  const out = [
    "# agent-pm-kit install report",
    "",
    `- plugin: ${result.version}`,
    `- os: ${String(prereq.os ?? "missing")}`,
    `- python: ${String(prereq.python ?? "missing")}`,
    `- node: ${String(prereq.node ?? `v${result.host.node}`)}`,
    `- uv: ${String(prereq.uv ?? "missing")}`,
    `- claude: ${String(prereq.claude ?? "missing")}`,
    `- git: ${String(prereq.git ?? "missing")}`,
    "",
    "## Conflicts",
    "",
    ...conflictLines,
    "",
    "## Checks",
    "",
    "| id | group | status | s | reason |",
    "|---|---|---|---|---|",
    ...checks.map((row) => `| ${cell(row.id, redact)} | ${cell(row.group, redact)} | ${cell(row.status, redact)} | ${cell(row.seconds, redact)} | ${cell(row.reason, redact)} |`)
  ];
  if (selftests.length) {
    out.push("", "## Selftests", "", "| check | rc | s | verdict |", "|---|---|---|---|");
    for (const row of selftests) {
      const detail = objectValue(row.detail);
      const label = detail.label ?? row.id.replace(/^selftest:/, "");
      const rc = detail.rc ?? (row.reason?.startsWith("timeout") ? "timeout" : row.status === "fail" ? "error" : row.status);
      out.push(`| ${cell(label, redact)} | ${cell(rc, redact)} | ${cell(row.seconds, redact)} | ${cell(row.reason, redact)} |`);
    }
  }
  return `${redact(`${out.join("\n")}
`)}`;
}
function repositoryFromManifest(root) {
  const manifest = JSON.parse(fs3.readFileSync(path2.join(root, ".claude-plugin", "plugin.json"), "utf8"));
  const repository = typeof manifest.repository === "string" ? manifest.repository : manifest.repository?.url;
  return /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(repository ?? "")?.[1] ?? null;
}
function issueUrl(repo, title, body) {
  const query = new URLSearchParams({ labels: "install-report", title, body });
  return `https://github.com/${repo}/issues/new?${query.toString()}`;
}
async function fileReport(root, file, requestedRepo) {
  const repo = requestedRepo ?? repositoryFromManifest(root);
  if (!repo) throw new UsageError("file-report needs --repo OWNER/NAME (plugin.json has no GitHub repository)");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new UsageError("--repo must be OWNER/NAME");
  const body = redactor()(await fs3.promises.readFile(path2.resolve(file), "utf8"));
  const version = JSON.parse(await fs3.promises.readFile(path2.join(root, ".claude-plugin", "plugin.json"), "utf8")).version;
  const title = `install report: ${os3.type()} ${version}`;
  const gh = findExecutable("gh").exe;
  let issue = null;
  let reason = "gh not found";
  if (gh) {
    const result = await runBounded([gh, "issue", "create", "--repo", repo, "--label", "install-report", "--title", title, "--body", body], { timeoutMs: 12e4 });
    if (result.status === 0 && !result.timedOut) issue = { filed: result.stdout.trim() };
    else reason = lastNonEmpty(result.stderr) || (result.timedOut ? "gh timed out" : result.error || "gh issue create failed");
  }
  if (issue) {
    process.stdout.write(`${JSON.stringify(issue)}
`);
    process.exitCode = 0;
    return;
  }
  let url = issueUrl(repo, title, body);
  if (url.length > ISSUE_URL_MAX) url = issueUrl(repo, title, `${body.slice(0, Math.floor(ISSUE_URL_MAX / 3))}

(cut: paste the rest of the report file here)`);
  process.stdout.write(`${JSON.stringify({ filed: null, reason, url })}
`);
  process.exitCode = 0;
}
async function writeMarkdown(file, result) {
  const target = path2.resolve(file);
  await fs3.promises.mkdir(path2.dirname(target), { recursive: true });
  await fs3.promises.writeFile(target, markdownReport(result), "utf8");
}
function listChecks(checks) {
  const list = checks.map((check) => ({ id: check.id, group: check.group, cost: check.cost, symptoms: check.symptoms, fix: check.fix }));
  process.stdout.write(`${JSON.stringify(list, null, 1)}
`);
  process.exitCode = 0;
}
var ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
function parseSince(raw) {
  const trimmed = raw.trim();
  if (!ISO_DATE_RE.test(trimmed) || !Number.isFinite(Date.parse(trimmed))) {
    throw new UsageError(`invalid --since date: ${raw}`);
  }
  return trimmed;
}
function parseMainArgs(args) {
  const parsed = parseArgs({
    args,
    options: {
      check: { type: "string" },
      symptom: { type: "string" },
      since: { type: "string" },
      full: { type: "boolean" },
      "probe-poll": { type: "boolean" },
      md: { type: "string" },
      "config-dir": { type: "string" },
      "list-checks": { type: "boolean" },
      "fake-selftest": { type: "string", multiple: true },
      help: { type: "boolean", short: "h" }
    },
    allowPositionals: true
  });
  if (parsed.positionals.length) throw new UsageError(USAGE);
  return parsed.values;
}
async function runDoctor(entryUrl, args) {
  const values = parseMainArgs(args);
  if (values.help) {
    process.stdout.write(`${USAGE}
`);
    process.exitCode = 0;
    return;
  }
  const root = pluginRoot(entryUrl);
  const fakes = [...new Set(values["fake-selftest"] ?? [])];
  const checks = checksForRoot(root, fakes);
  try {
    validateRegistry(checks);
  } catch (error) {
    process.stderr.write(`doctor: registry: ${errorLine(error)}
`);
    process.exitCode = 1;
    return;
  }
  if (values["list-checks"]) {
    listChecks(checks);
    return;
  }
  const requested = typeof values.check === "string" ? values.check.split(",").map((id) => id.trim()) : null;
  const requestedSymptoms = typeof values.symptom === "string" ? values.symptom.split(",").map((tag) => tag.trim()) : null;
  if (requested && requestedSymptoms) throw new UsageError("--symptom cannot be combined with --check");
  const since = typeof values.since === "string" ? parseSince(values.since) : null;
  let selected = checks;
  if (requested) {
    if (requested.some((id) => !id)) throw new UsageError(`--check requires one or more ids; valid ids: ${checks.map((check) => check.id).join(", ")}`);
    const wanted = new Set(requested);
    const unknown = [...wanted].filter((id) => !checks.some((check) => check.id === id));
    if (unknown.length) throw new UsageError(`unknown check ${unknown.join(", ")}; valid ids: ${checks.map((check) => check.id).join(", ")}`);
    selected = checks.filter((check) => wanted.has(check.id));
  } else if (requestedSymptoms) {
    if (requestedSymptoms.some((tag) => !tag)) throw new UsageError(`--symptom requires one or more tags; valid tags: ${TAGS.join(", ")}`);
    const validTags = new Set(TAGS);
    const wanted = new Set(requestedSymptoms);
    const unknown = [...wanted].filter((tag) => !validTags.has(tag));
    if (unknown.length) throw new UsageError(`unknown symptom ${unknown.join(", ")}; valid tags: ${TAGS.join(", ")}`);
    selected = checks.filter((check) => check.group === "base" || check.symptoms.some((tag) => wanted.has(tag)));
  } else if (!values.full && !fakes.length) selected = checks.filter((check) => check.group !== "selftests");
  const controller = new AbortController();
  const started = /* @__PURE__ */ new Date();
  const rootManifest = JSON.parse(await fs3.promises.readFile(path2.join(root, ".claude-plugin", "plugin.json"), "utf8"));
  const ctx = {
    root,
    state: stateRoot(),
    cfg: typeof values["config-dir"] === "string" ? path2.resolve(values["config-dir"]) : configDir(),
    cwd: process.cwd(),
    uv: findExecutable("uv", { toolsJson: true }).exe,
    probePoll: Boolean(values["probe-poll"]),
    since,
    signal: controller.signal
  };
  const elapsedAt = performance.now();
  const checksRun = await runChecks(selected, ctx);
  const result = {
    version: rootManifest.version,
    started: started.toISOString(),
    seconds: seconds(performance.now() - elapsedAt),
    host: { os: os3.type(), release: os3.release(), arch: os3.arch(), node: process.versions.node },
    counts: countsFor(checksRun),
    checks: checksRun
  };
  try {
    await recordHistory(result, ctx.state);
  } catch (error) {
    process.stderr.write(`doctor: history not written: ${errorLine(error)}
`);
  }
  if (typeof values.md === "string") await writeMarkdown(values.md, result);
  process.stdout.write(`${JSON.stringify(result, null, 1)}
`);
  process.exitCode = result.counts.fail ? 1 : 0;
}
async function runFileReport(entryUrl, args) {
  const [file, ...rest] = args;
  if (!file) throw new UsageError(USAGE);
  const parsed = parseArgs({ args: rest, options: { repo: { type: "string" } }, allowPositionals: true });
  if (parsed.positionals.length) throw new UsageError(USAGE);
  await fileReport(pluginRoot(entryUrl), file, parsed.values.repo);
}
async function main(entryUrl) {
  process.stdout.on("error", (error) => {
    if (error.code === "EPIPE") process.exitCode = 1;
    else {
      try {
        process.stderr.write(`doctor: stdout: ${errorLine(error)}
`);
      } catch {
      }
      process.exitCode = 1;
    }
  });
  try {
    validateRegistry(CHECKS);
  } catch (error) {
    process.stderr.write(`doctor: registry: ${errorLine(error)}
`);
    process.exitCode = 1;
    return;
  }
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === "file-report") await runFileReport(entryUrl, args);
    else await runDoctor(entryUrl, process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError || error?.code?.startsWith("ERR_PARSE_ARGS")) {
      process.stderr.write(`doctor: ${errorLine(error)}
${USAGE}
`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`doctor: ${errorLine(error)}
`);
      process.exitCode = 1;
    }
  }
}

// plugins/agent-pm-kit/skills/doctor/scripts/doctor.mjs
await main(import.meta.url);
//# sourceMappingURL=doctor.mjs.map
