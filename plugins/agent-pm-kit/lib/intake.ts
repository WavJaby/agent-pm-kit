// SPDX-License-Identifier: MIT
// Worker intake hook: reads the docs graph around the ids of a worker brief's `Nodes:` line in a worker thread, packs the output within NOTE_MAX (overflow -> <cwd>/.tmp/<task>/intake.txt), ensures `/.tmp/` in git info/exclude, and seeds <cwd>/.tmp/<task>/state.md from the central state note when present.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseBrief } from "./brief.ts";
import { hookError } from "./hook-errors.ts";
import { NAME, nodeRun, pluginTools, projectRoot, projectStateRoot, stateNotePath, stateRoot } from "./paths.ts";
import { latestAgentDispatches } from "./platform/claude-transcript.ts";
import { callEvent, platformAdapter } from "./platform/index.ts";
import type { HookCall, HookEvent } from "./platform/types.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { NOTE_MAX } from "./rules.ts";
import type { intake } from "./project-docs/around.ts"; // type only: the worker thread loads it
import { runInWorker, type WorkerResult } from "./run-tool-core.ts";
import { WORKER, contextOutput, isBrief, role, sticky, stripSenderHeader } from "./sticky.ts";

// Internal bound inside the 45 s entry timeout of lib/hook-handlers.ts so a hung graph read logs and emits a warning before the dispatcher ends the handler.
export const INTERNAL_TIMEOUT_MS = 40_000;
export const INTAKE_BODY_MAX = NOTE_MAX - sticky("intake", WORKER, "").length;
const AGENT_PREFIX = `${NAME}:`;
const SAFE_TOKEN = /^[A-Za-z0-9._-]+$/;
const GIT_TIMEOUT_MS = 5_000;

/** The graph's answer for nodes, read from the project above cwd. */
export type GraphReader = (cwd: string, nodes: readonly string[], timeoutMs: number) => Promise<WorkerResult<Awaited<ReturnType<typeof intake>>>>;

export interface PackOptions {
  maxChars: number;
  cwd?: string | null;
  task?: string | null;
}

export interface IntakeOptions {
  root: string;
  cwd?: string | null;
  nodes: readonly string[];
  task?: string | null;
  maxChars?: number;
  timeoutMs?: number;
  run?: GraphReader;
}

const cacheDir = (): string => path.join(stateRoot(), "cache", "intake");
const safeToken = (s: string | null | undefined): s is string => typeof s === "string" && s !== "" && s !== "." && s !== ".." && SAFE_TOKEN.test(s);
const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;

/** Idempotently ensure `/.tmp/` is listed in `$(git rev-parse --git-common-dir)/info/exclude` for a git checkout. Non-git cwd -> no-op; errors logged via hookError. */
export function ensureTmpExclude(cwd: string | null | undefined): boolean {
  if (!cwd) return false;
  try {
    const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: GIT_TIMEOUT_MS,
    });
    if (r.status !== 0) return false;
    const common = r.stdout.trim();
    if (!common) return false;
    const excludeFile = path.join(common, "info", "exclude");
    let existing = "";
    try {
      existing = fs.readFileSync(excludeFile, "utf8");
    } catch (e) {
      if (errorCode(e) !== "ENOENT") throw e;
    }
    if (existing.split(/\r?\n/).some((line) => line.trim() === "/.tmp/")) return false;
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true });
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(excludeFile, `${prefix}/.tmp/\n`, "utf8");
    return true;
  } catch (e) {
    hookError("intake:exclude", e);
    return false;
  }
}

/** Seed `<cwd>/.tmp/<task>/state.md` from the central state note (`stateNotePath`) when central exists and local does not. Never overwrites an existing local note. */
export function seedStateNote(cwd: string | null | undefined, task: string | null | undefined): boolean {
  if (!cwd || !safeToken(task)) return false;
  try {
    const root = projectStateRoot(projectRoot(cwd) ?? cwd);
    const central = stateNotePath(root, task);
    if (!fs.existsSync(central) || !fs.statSync(central).isFile()) return false;
    const local = path.join(cwd, ".tmp", task, "state.md");
    if (fs.existsSync(local)) return false;
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.copyFileSync(central, local);
    return true;
  } catch (e) {
    hookError("intake:seed-state-note", e);
    return false;
  }
}

function blockLabel(block: string): string {
  const first = block.split("\n", 1)[0] ?? "";
  const m = /^(?:node|error)\s+(\S+?)(?::|\s|$)/.exec(first);
  return m?.[1] ?? "unknown";
}

/**
 * Pack the graph's `around` output to fit within `maxChars`.
 * Keeps whole per-id blocks in `Nodes:` order; if even the first block overflows, keeps its leading lines within budget.
 * On any overflow, writes the complete untruncated output to `<cwd>/.tmp/<task>/intake.txt` (when cwd + valid task are known) and appends one footer line.
 */
export function packIntake(rawOutput: string, nodes: readonly string[], { maxChars, cwd, task }: PackOptions): string {
  const raw = rawOutput.replace(/\r\n/g, "\n").trimEnd();
  if (raw.length <= maxChars) return raw;

  let intakePath: string | null = null;
  if (cwd && safeToken(task)) {
    try {
      const file = path.join(cwd, ".tmp", task, "intake.txt");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, raw + "\n", "utf8");
      intakePath = file.split(path.sep).join("/");
    } catch (e) {
      hookError("intake:overflow-write", e);
    }
  }

  const blocks = raw.split(/\n\n+/);
  const labelAt = (i: number): string => nodes[i] ?? blockLabel(blocks[i] ?? "");
  const footer = (omitted: string[], truncatedFirst: boolean): string => {
    const list = omitted.join(", ");
    const filePart = intakePath ? ` Full intake: ${intakePath} (read with Read/read_file).` : "";
    if (truncatedFirst) {
      const extra = list ? `; omitted: ${list}` : "";
      return `Intake truncated (first node over limit${extra}).${filePart}`;
    }
    return `Intake omitted (${list}).${filePart}`;
  };

  for (let k = blocks.length - 1; k >= 1; k--) {
    const omitted = blocks.slice(k).map((_, j) => labelAt(k + j));
    const ft = footer(omitted, false);
    const candidate = `${blocks.slice(0, k).join("\n\n")}\n\n${ft}`;
    if (candidate.length <= maxChars) return candidate;
  }

  const omitted = blocks.slice(1).map((_, j) => labelAt(j + 1));
  const ft = footer(omitted, true);
  const room = maxChars - ft.length - 2;
  if (room <= 0) return ft.slice(0, Math.max(0, maxChars));

  const lines = (blocks[0] ?? "").split("\n");
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const add = (kept.length ? 1 : 0) + line.length;
    if (used + add > room) break;
    kept.push(line);
    used += add;
  }
  const head = kept.length ? kept.join("\n") : (blocks[0] ?? "").slice(0, room);
  return `${head}\n\n${ft}`;
}

const graphAroundCmd = (root: string, args: string): string => nodeRun(pluginTools(root).docsGraphMjs, `around --best-effort ${args}`);

const aroundInWorker: GraphReader = (cwd, nodes, timeoutMs) => runInWorker("lib/project-docs/around.ts", "intake", [cwd, nodes], timeoutMs);

/** The graph's `around` blocks of nodes, packed to maxChars with the trailing `More nodes:` line; a failure is logged and gives one line naming the manual command. */
export async function intakeBlock({ root, cwd, nodes, task, maxChars = INTAKE_BODY_MAX, timeoutMs = INTERNAL_TIMEOUT_MS, run = aroundInWorker }: IntakeOptions): Promise<string> {
  if (!nodes.length) return "";
  const failed = (why: string): string => {
    hookError("intake", new Error(`docs_graph around: ${why}`));
    return `Intake failed (${why}). Run manually: ${graphAroundCmd(root, nodes.join(" "))}`;
  };
  const r = await run(cwd || process.cwd(), nodes, timeoutMs);
  if (!r.ok) return failed(r.failure === "timeout" ? `timed out after ${Math.round(timeoutMs / 1000)} s` : r.error.split("\n", 1)[0]!);
  if ("refused" in r.value && projectRoot(cwd || process.cwd()) === null) return ""; // a folder without a project has no graph: normal there, no error; the brief names the files
  if ("refused" in r.value) return failed(r.value.refused.split("\n", 1)[0]!);
  if (!r.value.text.trim()) return "";
  const more = `More nodes: ${graphAroundCmd(root, "<id...>")}`;
  const budget = maxChars - more.length - 2;
  if (budget <= 0) return more.slice(0, Math.max(0, maxChars));
  return `${packIntake(r.value.text, nodes, { maxChars: budget, cwd, task })}\n\n${more}`;
}

function claimMarker(name: string, content = ""): boolean {
  const file = path.join(cacheDir(), name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, content, { flag: "wx", encoding: "utf8" });
    return true;
  } catch (e) {
    if (errorCode(e) === "EEXIST") return false;
    throw e;
  }
}

async function deliver(root: string, ev: HookEvent, cwd: string | null | undefined, briefText: string): Promise<string> {
  const brief = parseBrief(briefText);
  ensureTmpExclude(cwd);
  if (brief.task) seedStateNote(cwd, brief.task);
  if (!brief.nodes.length) return "";
  const body = await intakeBlock({ root, cwd, nodes: brief.nodes, task: brief.task, maxChars: INTAKE_BODY_MAX });
  return body ? contextOutput(ev, sticky("intake", WORKER, body)) : "";
}

async function handleSubagentStart(root: string, ev: HookEvent): Promise<string> {
  if (ev.platform !== "claude") return "";
  const agentType = ev.subagent?.type;
  if (!agentType?.startsWith(AGENT_PREFIX)) return "";
  const batch = latestAgentDispatches(ev.transcript?.ref, agentType);
  const unclaimed = batch.filter((c) => safeToken(c.id) && !fs.existsSync(path.join(cacheDir(), `tool-${c.id}`)));
  if (unclaimed.length === 1) {
    const pick = unclaimed[0]!;
    if (claimMarker(`tool-${pick.id}`, ev.subagent?.id ?? "")) {
      return await deliver(root, ev, ev.cwd, stripSenderHeader(pick.prompt));
    }
  }
  ensureTmpExclude(ev.cwd);
  const manual = graphAroundCmd(root, "<ids...>");
  return contextOutput(ev, sticky("intake", WORKER, `Intake not injected, run it yourself: ${manual}`));
}

export async function main(call: HookCall): Promise<string> {
  const root = PLUGIN_ROOT;
  try {
    const ev = callEvent(call);
    if (ev.event === "SubagentStart") {
      return await handleSubagentStart(root, ev);
    }
    if (ev.event === "SessionStart") {
      if (ev.platform === "claude") return "";
      if (role(ev) !== WORKER) return "";
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return "";
      return await deliver(root, ev, ev.cwd, text);
    }
    if (ev.event === "UserPromptSubmit") {
      if (ev.platform !== "claude" && !platformAdapter(ev.platform).holdPromptMaxChars) return "";
      if (role(ev) !== WORKER) return "";
      if (ev.transcript?.firstPrompt() !== undefined) return "";
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return "";
      if (safeToken(ev.sessionId) && !claimMarker(`session-${ev.sessionId}`)) return "";
      return await deliver(root, ev, ev.cwd, text);
    }
  } catch (e) {
    hookError("intake", e);
  }
  return "";
}
