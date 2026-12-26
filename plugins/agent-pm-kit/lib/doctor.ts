// SPDX-License-Identifier: MIT
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { stateRoot } from "./paths.ts";
import { configDir as claudeConfigDir } from "./platform/claude.ts";
import { writeFileAtomic } from "./lockfile.ts";
import { parseIssueUrl, refresh, repositoryFromManifest, track } from "./issues.ts";
import { runBounded, type BoundedResult } from "./run-tool-core.ts";
import { findExecutable } from "./which.ts";
import { redactor } from "./redact.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { CHECKS, TAGS, checksForRoot, validateRegistry, type Check, type Ctx, type Fix, type Result, type Row, type Status } from "./doctor-checks.ts";
import { accountAnonymizer, collectDebugFacts, safeAccounts, type AccountRef } from "./doctor-facts.ts";

export const USAGE = `Usage:
  doctor [--check ID[,ID] | --symptom TAG[,TAG]] [--since ISO] [--full] [--probe-poll] [--md FILE] [--config-dir DIR]
  doctor --list-checks
  doctor file-report FILE [--repo OWNER/NAME]
  doctor track-issue https://github.com/OWNER/NAME/issues/N
  doctor refresh-issues [--maintainer]`;

const MAX_CHECKS = 4;
const MAX_SELFTESTS = 2;
const VERDICT_MAX = 200;
const ISSUE_URL_MAX = 7000;
const DETAIL_MAX = 2000;
const CUT_MARKER = "(cut)";
const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_DIGITS = 1;
const FULL_REPORT_LINES = new WeakMap<Row, readonly string[]>();
const REPORT_REASON = new WeakMap<Row, string>();

class UsageError extends Error {}

function errorLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(/\r?\n/, 1)[0]!.trim();
}

function limitedDetail(detail: unknown): unknown {
  if (detail === undefined) return null;
  let serialized: string;
  try {
    serialized = JSON.stringify(detail) ?? "null";
  } catch {
    serialized = String(detail);
  }
  if (serialized.length <= DETAIL_MAX) return detail;
  return serialized.slice(0, DETAIL_MAX - CUT_MARKER.length) + CUT_MARKER;
}

function seconds(ms: number): number {
  return Number((ms / MILLISECONDS_PER_SECOND).toFixed(SECONDS_DIGITS));
}

function secondsLabel(value: number): string {
  return `${value.toFixed(SECONDS_DIGITS)} s`;
}

function lastNonEmpty(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? ""
  );
}

function rowFor(check: Check, status: Status, reason: string | null, detail: unknown, elapsed: number, fix?: Fix, reportLines?: readonly string[], reportReason?: string): Row {
  const row: Row = {
    id: check.id,
    group: check.group,
    status,
    reason,
    detail: limitedDetail(detail),
    seconds: seconds(elapsed),
    cost: check.cost,
    symptoms: check.symptoms,
    fix: status === "warn" || status === "fail" ? (fix ?? check.fix) : null,
  };
  if (reportLines) FULL_REPORT_LINES.set(row, reportLines);
  if (reportReason !== undefined) REPORT_REASON.set(row, reportReason);
  return row;
}

async function runOne(check: Check, ctx: Ctx): Promise<Row> {
  const started = performance.now();
  const controller = new AbortController();
  const relayAbort = () => controller.abort();
  if (ctx.signal.aborted) controller.abort();
  else ctx.signal.addEventListener("abort", relayAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const task = Promise.resolve().then(() => check.run({ ...ctx, signal: controller.signal }));
    const timeout = new Promise<{ timedOut: true }>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ timedOut: true });
      }, check.timeoutMs);
    });
    const outcome = await Promise.race([task, timeout]);
    const elapsed = performance.now() - started;
    if ("timedOut" in outcome) return rowFor(check, "fail", `timeout ${secondsLabel(check.timeoutMs / MILLISECONDS_PER_SECOND)}`, null, elapsed);
    return rowFor(check, outcome.status, outcome.reason ?? null, outcome.detail, elapsed, outcome.fix, outcome.reportLines, outcome.reportReason);
  } catch (error) {
    const elapsed = performance.now() - started;
    return rowFor(check, "fail", `check error: ${errorLine(error)}`, null, elapsed);
  } finally {
    if (timer) clearTimeout(timer);
    ctx.signal.removeEventListener("abort", relayAbort);
  }
}

export async function runChecks(checks: readonly Check[], ctx: Ctx): Promise<Row[]> {
  const rows: Array<Row | undefined> = new Array(checks.length);
  const pending = new Set(checks.map((_check, index) => index));
  let running = 0;
  let selftestsRunning = 0;
  let completed = 0;
  return new Promise((resolve) => {
    const schedule = () => {
      while (running < MAX_CHECKS) {
        const index = [...pending].find((candidate) => checks[candidate]!.group !== "selftests" || selftestsRunning < MAX_SELFTESTS);
        if (index === undefined) return;
        pending.delete(index);
        const check = checks[index]!;
        running++;
        if (check.group === "selftests") selftestsRunning++;
        void runOne(check, ctx).then((row) => {
          rows[index] = row;
          running--;
          if (check.group === "selftests") selftestsRunning--;
          completed++;
          process.stderr.write(`doctor: ${row.id} ${row.status} ${secondsLabel(row.seconds)}\n`);
          if (completed === checks.length) resolve(rows as Row[]);
          else schedule();
        });
      }
    };
    if (!checks.length) resolve([]);
    else schedule();
  });
}

function countsFor(rows: Row[]): Record<Status, number> {
  const counts: Record<Status, number> = { pass: 0, warn: 0, fail: 0, "not tested": 0 };
  for (const row of rows) counts[row.status]++;
  return counts;
}

function stamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.(\d+)Z$/, "$1Z");
}

async function recordHistory(result: Result, state: string): Promise<void> {
  const dir = path.join(state, "doctor");
  await fs.promises.mkdir(dir, { recursive: true });
  const jsonFiles = async () =>
    (await fs.promises.readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort();
  const before = await jsonFiles();
  if (before.length) {
    const latest = JSON.parse(await fs.promises.readFile(path.join(dir, before.at(-1)!), "utf8")) as Result;
    const old = new Map(latest.checks.map((row) => [row.id, row.status]));
    for (const row of result.checks) {
      const was = old.get(row.id);
      if (was !== undefined && was !== row.status) row.was = was;
    }
  }
  const file = path.join(dir, `${stamp(new Date())}-${process.pid}.json`);
  writeFileAtomic(file, `${JSON.stringify(result, null, 1)}\n`);
  const after = await jsonFiles();
  for (const old of after.slice(0, Math.max(0, after.length - 10))) {
    try {
      await fs.promises.rm(path.join(dir, old));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function objectValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function cell(value: unknown, redact: (text: string) => string): string {
  return redact(String(value ?? ""))
    .slice(0, VERDICT_MAX)
    .replace(/\|/g, "/")
    .replace(/[\r\n]+/g, " ");
}

export function markdownReport(result: Result, options: { facts?: readonly string[]; accounts?: readonly AccountRef[] } = {}): string {
  const redact = redactor();
  const accounts = options.accounts ?? safeAccounts();
  const anonymize = accountAnonymizer(accounts);
  const clean = (text: string): string => redact(anonymize(text));
  const prereq = objectValue(result.checks.find((row) => row.id === "prereq")?.detail);
  const otherRow = result.checks.find((row) => row.id === "other-plugins");
  const fullConflictLines = otherRow ? FULL_REPORT_LINES.get(otherRow) : undefined;
  const conflicts = objectValue(otherRow?.detail);
  const conflictLines = fullConflictLines ? [...fullConflictLines] : Array.isArray(conflicts.lines) ? conflicts.lines.map(String) : ["- not checked"];
  const factLines = options.facts?.length ? [...options.facts] : ["- not collected"];
  const checks = result.checks.filter((row) => row.group !== "selftests");
  const selftests = result.checks.filter((row) => row.group === "selftests");
  const out = [
    "# agent-pm-kit install report",
    "",
    `- plugin: ${result.version}`,
    `- os: ${String(prereq.os ?? "missing")}`,
    `- node: ${String(prereq.node ?? `v${result.host.node}`)}`,
    `- claude: ${String(prereq.claude ?? "missing")}`,
    `- git: ${String(prereq.git ?? "missing")}`,
    "",
    "## Debug facts",
    "",
    ...factLines,
    "",
    "## Conflicts",
    "",
    ...conflictLines,
    "",
    "## Checks",
    "",
    "| id | group | status | s | reason |",
    "|---|---|---|---|---|",
    ...checks.map((row) => `| ${cell(row.id, clean)} | ${cell(row.group, clean)} | ${cell(row.status, clean)} | ${cell(row.seconds, clean)} | ${cell(REPORT_REASON.get(row) ?? row.reason, clean)} |`),
  ];
  if (selftests.length) {
    out.push("", "## Selftests", "", "| check | rc | s | verdict |", "|---|---|---|---|");
    for (const row of selftests) {
      const detail = objectValue(row.detail);
      const label = detail.label ?? row.id.replace(/^selftest:/, "");
      const rc = detail.rc ?? (row.reason?.startsWith("timeout") ? "timeout" : row.status === "fail" ? "error" : row.status);
      out.push(`| ${cell(label, clean)} | ${cell(rc, clean)} | ${cell(row.seconds, clean)} | ${cell(row.reason, clean)} |`);
    }
  }
  return `${clean(`${out.join("\n")}\n`)}`;
}

function issueUrl(repo: string, title: string, body: string): string {
  const query = new URLSearchParams({ labels: "install-report", title, body });
  return `https://github.com/${repo}/issues/new?${query.toString()}`;
}

type FiledReport = { filed: string; followed: boolean } | { filed: null; reason: string; url: string; followed: false; next: string };
type FileReportOptions = { repo?: string | undefined; state?: string; gh?: ((args: string[]) => Promise<BoundedResult>) | null };

/** Follow-up of an issue gh created. Never throws: the issue exists, a failed run would get it filed twice. */
function follow(url: string, state: string): boolean {
  const issue = parseIssueUrl(url);
  try {
    if (issue) track(issue, state);
    else process.stderr.write("doctor: issue not followed: gh printed no issue URL\n");
    return issue !== null;
  } catch (error) {
    process.stderr.write(`doctor: issue not followed: ${errorLine(error)}\n`);
    return false;
  }
}

function ghCreate(): NonNullable<FileReportOptions["gh"]> | null {
  const { exe } = findExecutable("gh");
  return exe ? (args) => runBounded([exe, ...args], { timeoutMs: 120_000 }) : null;
}

/** Files the report as an issue through gh and records it for follow-up; without gh, or when it fails, the prefilled URL (its issue number is unknown until submitted). */
export async function fileReport(root: string, file: string, { repo: requestedRepo, state = stateRoot(), gh = ghCreate() }: FileReportOptions = {}): Promise<FiledReport> {
  const repo = requestedRepo ?? repositoryFromManifest(root);
  if (!repo) throw new UsageError("file-report needs --repo OWNER/NAME (plugin.json has no GitHub repository)");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new UsageError("--repo must be OWNER/NAME");
  const body = redactor()(await fs.promises.readFile(path.resolve(file), "utf8"));
  const version = (JSON.parse(await fs.promises.readFile(path.join(root, ".claude-plugin", "plugin.json"), "utf8")) as { version: string }).version;
  const title = `install report: ${os.type()} ${version}`;
  let reason = "gh not found";
  if (gh) {
    const result = await gh(["issue", "create", "--repo", repo, "--label", "install-report", "--title", title, "--body", body]);
    if (result.status === 0 && !result.timedOut) return { filed: result.stdout.trim(), followed: follow(lastNonEmpty(result.stdout), state) };
    reason = lastNonEmpty(result.stderr) || (result.timedOut ? "gh timed out" : result.error || "gh issue create failed");
  }
  let url = issueUrl(repo, title, body);
  if (url.length > ISSUE_URL_MAX) url = issueUrl(repo, title, `${body.slice(0, Math.floor(ISSUE_URL_MAX / 3))}\n\n(cut: paste the rest of the report file here)`);
  return { filed: null, reason, url, followed: false, next: "issue number unknown until it is submitted: then run doctor track-issue <URL of the submitted issue>" };
}

async function writeMarkdown(file: string, result: Result, ctx: { state: string; signal?: AbortSignal }): Promise<void> {
  const target = path.resolve(file);
  const accounts = safeAccounts();
  const facts = await collectDebugFacts({ state: ctx.state, accounts, signal: ctx.signal });
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, markdownReport(result, { facts, accounts }), "utf8");
}

function listChecks(checks: Check[]): void {
  const list = checks.map((check) => ({ id: check.id, group: check.group, cost: check.cost, symptoms: check.symptoms, fix: check.fix }));
  process.stdout.write(`${JSON.stringify(list, null, 1)}\n`);
  process.exitCode = 0;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function parseSince(raw: string): string {
  const trimmed = raw.trim();
  if (!ISO_DATE_RE.test(trimmed) || !Number.isFinite(Date.parse(trimmed))) {
    throw new UsageError(`invalid --since date: ${raw}`);
  }
  return trimmed;
}

function parseMainArgs(args: string[]) {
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
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (parsed.positionals.length) throw new UsageError(USAGE);
  return parsed.values;
}

async function runDoctor(args: string[]): Promise<void> {
  const values = parseMainArgs(args);
  if (values.help) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = 0;
    return;
  }
  const root = PLUGIN_ROOT;
  const fakes = [...new Set((values["fake-selftest"] as string[] | undefined) ?? [])];
  const checks = checksForRoot(root, fakes);
  try {
    validateRegistry(checks);
  } catch (error) {
    process.stderr.write(`doctor: registry: ${errorLine(error)}\n`);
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
    const validTags = new Set<string>(TAGS);
    const wanted = new Set(requestedSymptoms);
    const unknown = [...wanted].filter((tag) => !validTags.has(tag));
    if (unknown.length) throw new UsageError(`unknown symptom ${unknown.join(", ")}; valid tags: ${TAGS.join(", ")}`);
    selected = checks.filter((check) => check.group === "base" || check.symptoms.some((tag) => wanted.has(tag)));
  } else if (!values.full && !fakes.length) selected = checks.filter((check) => check.group !== "selftests");

  const controller = new AbortController();
  const started = new Date();
  const rootManifest = JSON.parse(await fs.promises.readFile(path.join(root, ".claude-plugin", "plugin.json"), "utf8")) as { version: string };
  const ctx: Ctx = {
    root,
    state: stateRoot(),
    cfg: typeof values["config-dir"] === "string" ? path.resolve(values["config-dir"]) : claudeConfigDir(),
    cwd: process.cwd(),
    probePoll: Boolean(values["probe-poll"]),
    since,
    signal: controller.signal,
  };
  const elapsedAt = performance.now();
  const checksRun = await runChecks(selected, ctx);
  const result: Result = {
    version: rootManifest.version,
    started: started.toISOString(),
    seconds: seconds(performance.now() - elapsedAt),
    host: { os: os.type(), release: os.release(), arch: os.arch(), node: process.versions.node },
    counts: countsFor(checksRun),
    checks: checksRun,
  };
  try {
    await recordHistory(result, ctx.state);
  } catch (error) {
    process.stderr.write(`doctor: history not written: ${errorLine(error)}\n`);
  }
  if (typeof values.md === "string") await writeMarkdown(values.md, result, ctx);
  process.stdout.write(`${JSON.stringify(result, null, 1)}\n`);
  process.exitCode = result.counts.fail ? 1 : 0;
}

async function runFileReport(args: string[]): Promise<void> {
  const [file, ...rest] = args;
  if (!file) throw new UsageError(USAGE);
  const parsed = parseArgs({ args: rest, options: { repo: { type: "string" } }, allowPositionals: true });
  if (parsed.positionals.length) throw new UsageError(USAGE);
  printResult(await fileReport(PLUGIN_ROOT, file, { repo: parsed.values.repo }));
}

function runTrackIssue(args: string[]): void {
  const issue = args.length === 1 ? parseIssueUrl(args[0]!.trim()) : null;
  if (!issue) throw new UsageError("track-issue takes one URL of the form https://github.com/OWNER/NAME/issues/N");
  const added = track(issue);
  printResult({ followed: true, already: !added });
}

async function runRefreshIssues(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { maintainer: { type: "boolean" } } });
  printResult(await refresh({ maintainer: values.maintainer ?? false }));
}

function printResult(result: object): void {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = 0;
}

export async function main(argv: string[]): Promise<void> {
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exitCode = 1;
    else {
      try {
        process.stderr.write(`doctor: stdout: ${errorLine(error)}\n`);
      } catch {}
      process.exitCode = 1;
    }
  });
  try {
    validateRegistry(CHECKS);
  } catch (error) {
    process.stderr.write(`doctor: registry: ${errorLine(error)}\n`);
    process.exitCode = 1;
    return;
  }
  try {
    const [command, ...args] = argv;
    if (command === "file-report") await runFileReport(args);
    else if (command === "track-issue") runTrackIssue(args);
    else if (command === "refresh-issues") await runRefreshIssues(args);
    else await runDoctor(argv);
  } catch (error) {
    if (error instanceof UsageError || (error as NodeJS.ErrnoException)?.code?.startsWith("ERR_PARSE_ARGS")) {
      process.stderr.write(`doctor: ${errorLine(error)}\n${USAGE}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`doctor: ${errorLine(error)}\n`);
      process.exitCode = 1;
    }
  }
}
