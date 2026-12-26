// SPDX-License-Identifier: MIT
// Debug facts section for the markdown install report: reads local job logs, config overrides, CLI versions, hook errors and recent routing picks.
// Every source is isolated: a missing or broken file yields one short line and never fails the report.
import fs from "node:fs";
import path from "node:path";
import { candidates } from "./account-core.ts";
import { changed, policyOf, skills } from "./config.ts";
import { accountsFile, stateRoot, usageLog } from "./paths.ts";
import { logRows, rowPlatform } from "./quota/lib.ts";
import { nameRe } from "./redact.ts";
import { runBounded } from "./run-tool-core.ts";
import { cmdArgv, findExecutable } from "./which.ts";

const VERSION_TOOLS = ["codex", "agy", "gh", "bun"] as const;
const VERSION_TIMEOUT_MS = 10_000; // bounded per-tool --version probe (4 tools run in parallel)
const HOOK_ERRORS_LIMIT = 10; // newest hook-errors.log rows shown in the report
const ROUTING_PICKS_LIMIT = 5; // last routing picks shown in the report
const T3_PKG_DEPTH = 3; // max parent dirs above T3CODE_CLI_PATH to check for a T3 package.json
const LOG_TAIL_BYTES = 1 << 20; // 1 MiB tail cap for JSONL logs

export type AccountRef = { name: string; dir: string; acct?: string | null };

export type DebugFactsOptions = {
  state?: string;
  now?: number;
  accounts?: readonly AccountRef[];
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  probeVersions?: boolean;
};

type JobLog = { t: number; rc: number; msg: string };
type PollEntry = { ok?: number; fail?: number; error?: string; error_at?: number };

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const oneLine = (s: unknown): string =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, (c) => (c === "-" ? "\\x2d" : `\\${c}`));
const foldPath = (p: string): string => {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

/** Compact age text from seconds (e.g. "45s", "12m", "2.5h", "3d"). */
export function ageText(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0s";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86_400 * 2) return `${(seconds / 3600).toFixed(1).replace(/\.0$/, "")}h`;
  return `${(seconds / 86_400).toFixed(1).replace(/\.0$/, "")}d`;
}

/** Replaces user-chosen account nicknames (and `.claude-<name>` dir segments) with `account N` in `accounts.mjs list` order. */
export function accountAnonymizer(accounts: readonly { name: string }[]): (text: string) => string {
  const entries = accounts
    .map((account, index) => ({ name: account.name, label: `account ${index + 1}`, dirLabel: `.claude-account-${index + 1}` }))
    .filter((entry) => entry.name.length >= 2)
    .sort((a, b) => b.name.length - a.name.length);
  const rules: [RegExp, string][] = [];
  for (const entry of entries) {
    if (entry.name !== "default") {
      rules.push([new RegExp(`\\.claude-${esc(entry.name)}(?![\\p{L}\\p{N}_-])`, "giu"), entry.dirLabel]);
      rules.push([nameRe(entry.name), entry.label]);
    }
  }
  return (input: string) => {
    let text = input;
    for (const [re, replacement] of rules) text = text.replace(re, () => replacement);
    return text;
  };
}

/** Safe wrapper around candidates() for report generation: never throws on a missing home dir. */
export function safeAccounts(): AccountRef[] {
  try {
    return candidates().map((c) => ({ name: c.name, dir: c.dir, acct: c.acct }));
  } catch {
    return [];
  }
}

type JsonRead = { status: "ok"; value: Record<string, unknown> } | { status: "absent" } | { status: "unreadable" };

function readJsonObject(file: string): JsonRead {
  try {
    const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw) as unknown;
    return isObj(parsed) ? { status: "ok", value: parsed } : { status: "unreadable" };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent" };
    return { status: "unreadable" };
  }
}

function readTailSync(file: string, maxBytes: number = LOG_TAIL_BYTES): { status: "ok"; text: string } | { status: "absent" } | { status: "unreadable" } {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, maxBytes);
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, size - length);
    return { status: "ok", text: buf.toString("utf8") };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent" };
    return { status: "unreadable" };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function newestPlatformRows(logFile: string, platforms: readonly string[]): Record<string, number> {
  const want = new Set(platforms);
  const out: Record<string, number> = {};
  if (!want.size) return out;
  try {
    for (const row of logRows(logFile)) {
      const platform = rowPlatform(row);
      if (want.delete(platform)) out[platform] = row.t;
      if (!want.size) break;
    }
  } catch {}
  return out;
}

function formatJobLog(label: string, file: string, now: number): string {
  const res = readJsonObject(file);
  if (res.status !== "ok") return `- ${label}: ${res.status}`;
  const { t, rc, msg } = res.value as Partial<JobLog>;
  if (!isNum(t) || !isNum(rc) || typeof msg !== "string") return `- ${label}: unreadable`;
  return `- ${label}: rc ${rc}, ${ageText(now - t)} ago: ${oneLine(msg)}`;
}

function backgroundJobLines(state: string, now: number, accounts: readonly AccountRef[]): string[] {
  const lines: string[] = [];
  const sampleDir = path.join(state, "cache", "quota-sample");
  const pollsFile = path.join(state, "cache", "usage-refresh", "polls.json");
  const pollsRes = readJsonObject(pollsFile);

  let maxClaudePollOk = 0;
  if (pollsRes.status === "ok") {
    for (const v of Object.values(pollsRes.value)) {
      if (isObj(v) && isNum(v.ok) && v.ok > maxClaudePollOk) maxClaudePollOk = v.ok;
    }
  }

  const stateRes = readJsonObject(path.join(sampleDir, "state.json"));
  if (stateRes.status !== "ok") {
    lines.push(`- quota-sample state: ${stateRes.status}`);
  } else {
    const failed = isObj(stateRes.value.failed) ? stateRes.value.failed : null;
    const platforms = failed ? Object.keys(failed).sort() : [];
    if (!platforms.length) {
      lines.push("- quota-sample state: no recorded platform failures");
    } else {
      const logFile = state === stateRoot() ? usageLog() : path.join(state, "usage-log.jsonl");
      const newest = newestPlatformRows(logFile, platforms);
      for (const platform of platforms) {
        const entry = failed![platform];
        if (!isObj(entry) || !isNum(entry.t) || !isNum(entry.rc) || typeof entry.msg !== "string") {
          lines.push(`- sampler ${platform}: unreadable`);
          continue;
        }
        const latestSuccess = Math.max(newest[platform] ?? 0, platform === "claude" ? maxClaudePollOk : 0);
        const after = latestSuccess > entry.t ? `succeeded after (${ageText(now - latestSuccess)} ago)` : "no success after";
        lines.push(`- sampler ${platform}: last failure ${ageText(now - entry.t)} ago (rc ${entry.rc}, ${after}): ${oneLine(entry.msg)}`);
      }
    }
  }

  if (pollsRes.status !== "ok") {
    lines.push(`- claude polls: ${pollsRes.status}`);
  } else {
    const dirToLabel = new Map<string, string>();
    accounts.forEach((account, index) => dirToLabel.set(foldPath(account.dir), `account ${index + 1}`));
    const pollLines: string[] = [];
    const seen = new Set<string>();
    const pushPoll = (dir: string, label: string, raw: unknown) => {
      seen.add(foldPath(dir));
      if (!isObj(raw)) return;
      const entry = raw as PollEntry;
      const errText = typeof entry.error === "string" && entry.error.trim() ? oneLine(entry.error) : null;
      const errAt = isNum(entry.error_at) ? entry.error_at : isNum(entry.fail) && entry.fail > 0 ? entry.fail : null;
      if (!errText && errAt === null) return;
      const age = errAt !== null ? `${ageText(now - errAt)} ago` : "time unknown";
      const after = isNum(entry.ok) && errAt !== null && entry.ok > errAt ? `succeeded after (${ageText(now - entry.ok)} ago)` : "no success after";
      pollLines.push(`- poll ${label}: last failure ${age} (${after}): ${errText ?? "poll failed"}`);
    };
    const byFolded = new Map<string, [string, unknown]>(Object.entries(pollsRes.value).map(([d, v]) => [foldPath(d), [d, v]]));
    accounts.forEach((account, index) => {
      const hit = byFolded.get(foldPath(account.dir));
      if (hit) pushPoll(hit[0], `account ${index + 1}`, hit[1]);
    });
    for (const [dir, val] of Object.entries(pollsRes.value)) {
      if (!seen.has(foldPath(dir))) pushPoll(dir, dirToLabel.get(foldPath(dir)) ?? "account (unlisted)", val);
    }
    if (pollLines.length) lines.push(...pollLines);
    else lines.push("- claude polls: no recorded failures");
  }

  lines.push(formatJobLog("fit.log", path.join(sampleDir, "fit.log"), now));
  lines.push(formatJobLog("history.log", path.join(sampleDir, "history.log"), now));
  lines.push(formatJobLog("weekly refresh.log", path.join(state, "routing", "refresh.log"), now));
  return lines;
}

function configLines(state: string, now: number, accounts: readonly AccountRef[]): string[] {
  const lines: string[] = [];
  try {
    const diffs: string[] = [];
    for (const skill of skills()) {
      for (const [key, value, def] of changed(skill, now, state)) {
        diffs.push(`- config ${skill}.${key}=${JSON.stringify(value)} (default ${JSON.stringify(def)})`);
      }
    }
    if (diffs.length) lines.push(...diffs);
    else lines.push("- config: all defaults");
  } catch {
    lines.push("- config: unreadable");
  }

  const acctFile = state === stateRoot() ? accountsFile() : path.join(state, "accounts.json");
  const acctRes = readJsonObject(acctFile);
  if (acctRes.status === "unreadable") {
    lines.push("- account policies: unreadable");
  } else {
    const stored = acctRes.status === "ok" && isObj(acctRes.value.accounts) ? (acctRes.value.accounts as Record<string, unknown>) : {};
    const keys = new Set<string>(Object.keys(stored));
    for (const account of accounts) if (account.acct) keys.add(account.acct);
    if (!keys.size) {
      lines.push("- account policies: none");
    } else {
      const counts = new Map<string, number>();
      for (const key of keys) {
        const entry = isObj(stored[key]) ? stored[key] : {};
        const policy = String(policyOf(entry, now).policy ?? "pace");
        counts.set(policy, (counts.get(policy) ?? 0) + 1);
      }
      const summary = [...counts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([policy, count]) => `${count} ${policy}`)
        .join(", ");
      lines.push(`- account policies: ${summary}`);
    }
  }
  return lines;
}

function firstNonEmpty(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ""
  );
}

async function probeToolVersion(name: string, signal?: AbortSignal): Promise<string | null> {
  const { exe, shim } = findExecutable(name, { toolsJson: true });
  const file = exe ?? shim;
  if (!file) return null;
  const argv = cmdArgv(file, ["--version"]);
  if (!argv) return `- ${name}: found (path not safe for cmd.exe)`;
  const result = await runBounded(argv, { timeoutMs: VERSION_TIMEOUT_MS, signal, windowsVerbatimArguments: shim !== null && process.platform === "win32" });
  if (result.timedOut) return `- ${name}: version timed out`;
  const line = firstNonEmpty(result.stdout) || firstNonEmpty(result.stderr);
  return `- ${name}: ${result.status === 0 && line ? line : "version unavailable"}`;
}

function t3VersionFromEnv(env: NodeJS.ProcessEnv): string | null {
  const direct = env.T3CODE_VERSION?.trim();
  if (direct) return direct;
  const cli = env.T3CODE_CLI_PATH?.trim();
  if (!cli) return null;
  let dir = path.dirname(path.resolve(cli));
  for (let i = 0; i < T3_PKG_DEPTH; i++) {
    const pkg = readJsonObject(path.join(dir, "package.json"));
    if (pkg.status === "ok" && typeof pkg.value.version === "string" && pkg.value.version.trim() && typeof pkg.value.name === "string" && /t3/i.test(pkg.value.name)) {
      return pkg.value.version.trim();
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

async function versionLines(state: string, env: NodeJS.ProcessEnv, signal?: AbortSignal, probeVersions = true): Promise<string[]> {
  const lines: string[] = [];
  if (probeVersions) {
    const probed = await Promise.all(VERSION_TOOLS.map((name) => probeToolVersion(name, signal).catch(() => `- ${name}: version unavailable`)));
    for (const line of probed) if (line) lines.push(line);
  }
  const t3 = t3VersionFromEnv(env);
  if (t3) lines.push(`- t3: ${t3}`);
  const prevRes = readJsonObject(path.join(state, "plugin-version.prev"));
  if (prevRes.status === "absent") {
    lines.push("- previous plugin version: none recorded");
  } else if (prevRes.status === "unreadable") {
    lines.push("- previous plugin version: unreadable");
  } else {
    const version = typeof prevRes.value.version === "string" && prevRes.value.version.trim() ? prevRes.value.version.trim() : null;
    const updatedAt = typeof prevRes.value.updated_at === "string" && prevRes.value.updated_at.trim() ? prevRes.value.updated_at.trim() : null;
    lines.push(version ? `- previous plugin version: ${version}${updatedAt ? ` (replaced ${updatedAt})` : ""}` : "- previous plugin version: unreadable");
  }
  return lines;
}

function hookErrorLines(state: string): string[] {
  const res = readTailSync(path.join(state, "hook-errors.log"));
  if (res.status !== "ok") return [`- hook-errors.log: ${res.status}`];
  const rows: { t: string; hook: string; version: string; msg: string }[] = [];
  for (const line of res.text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (isObj(parsed) && typeof parsed.t === "string") {
        rows.push({
          t: parsed.t,
          hook: typeof parsed.hook === "string" && parsed.hook ? parsed.hook : "?",
          version: typeof parsed.version === "string" && parsed.version ? parsed.version : "?",
          msg: oneLine(parsed.msg),
        });
      }
    } catch {}
  }
  if (!rows.length) return ["- hook-errors.log: empty"];
  const recent = rows.slice(-HOOK_ERRORS_LIMIT);
  return [`- hook-errors.log (newest ${recent.length}):`, ...recent.map((r) => `  - ${r.t} ${r.hook} (${r.version}): ${r.msg}`)];
}

function routingPickLines(state: string): string[] {
  const res = readTailSync(path.join(state, "routing", "log.jsonl"));
  if (res.status !== "ok") return [`- routing picks: ${res.status}`];
  const picks: { t: number; kind: string; model: string; effort: string; fallback: string }[] = [];
  for (const line of res.text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (!isObj(parsed) || parsed.type !== "pick" || !isNum(parsed.t) || typeof parsed.kind !== "string") continue;
      const pick = isObj(parsed.pick) ? parsed.pick : null;
      const model = pick && typeof pick.model === "string" ? pick.model : "none";
      const effort = pick && typeof pick.effort === "string" ? pick.effort : "-";
      const fallback = parsed.fallback === true ? "fallback" : "normal";
      picks.push({ t: parsed.t, kind: parsed.kind, model, effort, fallback });
    } catch {}
  }
  if (!picks.length) return ["- routing picks: none"];
  const recent = picks.slice(-ROUTING_PICKS_LIMIT);
  return [
    `- routing picks (last ${recent.length}):`,
    ...recent.map((p) => {
      const iso = new Date(p.t * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
      return `  - ${iso} ${p.kind} ${p.model} ${p.effort} (${p.fallback})`;
    }),
  ];
}

/** Collects markdown bullet lines for the `## Debug facts` report section. Never throws. */
export async function collectDebugFacts(options: DebugFactsOptions = {}): Promise<string[]> {
  const state = options.state ?? stateRoot();
  const now = options.now ?? Date.now() / 1000;
  const accounts = options.accounts ?? safeAccounts();
  const env = options.env ?? process.env;
  const lines: string[] = [];
  lines.push(...backgroundJobLines(state, now, accounts));
  lines.push(...configLines(state, now, accounts));
  lines.push(...(await versionLines(state, env, options.signal, options.probeVersions ?? true)));
  lines.push(...hookErrorLines(state));
  lines.push(...routingPickLines(state));
  return lines;
}
