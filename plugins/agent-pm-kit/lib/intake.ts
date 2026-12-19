// SPDX-License-Identifier: MIT
// Worker intake hook: runs `docs_graph.py around --best-effort <ids...>` once for a worker brief's `Nodes:` line, packs the output within NOTE_MAX (overflow -> <cwd>/.tmp/<task>/intake.txt), ensures `/.tmp/` in git info/exclude, and seeds <cwd>/.tmp/<task>/state.md from the central state note when present.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseBrief } from "./brief.ts";
import { hookError } from "./hook-errors.ts";
import { NAME, pluginTools, projectRoot, projectStateRoot, stateNotePath, stateRoot, uvRun } from "./paths.ts";
import { claudeTranscript, pendingAgentDispatches, subagentTranscriptPath } from "./platform/claude-transcript.ts";
import { readHookEvent } from "./platform/index.ts";
import type { HookEvent, PlatformName } from "./platform/types.ts";
import { pluginRoot } from "./plugin-root.ts";
import { NOTE_MAX } from "./rules.ts";
import { runToolBounded } from "./run-tool.mjs";
import { WORKER, addContext, isBrief, role, sticky, stripSenderHeader } from "./sticky.ts";

// Internal bound inside hooks.json's 45 s entry timeout so a hung uv/docs_graph run logs and emits a warning before the harness kills the hook.
export const INTERNAL_TIMEOUT_MS = 40_000;
export const INTAKE_BODY_MAX = NOTE_MAX - sticky("intake", WORKER, "").length;
const AGENT_PREFIX = `${NAME}:`;
const SAFE_TOKEN = /^[A-Za-z0-9._-]+$/;
const GIT_TIMEOUT_MS = 5_000;

export type RunResult = { status: number | null; stdout: string; stderr: string; timedOut: boolean; error: string | null };
export type ToolRunner = (script: string, args: string[], opts: { cwd?: string; timeoutMs: number }) => Promise<RunResult>;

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
  run?: ToolRunner;
}

const cacheDir = (): string => path.join(stateRoot(), "cache", "intake");
const safeToken = (s: string | null | undefined): s is string => typeof s === "string" && s !== "" && s !== "." && s !== ".." && SAFE_TOKEN.test(s);
const errorCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;

/** Idempotently ensure `/.tmp/` is listed in `$(git rev-parse --git-common-dir)/info/exclude` for a git checkout. Non-git cwd -> no-op; errors logged via hookError. */
export function ensureTmpExclude(cwd: string | null | undefined): boolean {
  if (!cwd) return false;
  try {
    const r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd, encoding: "utf8", windowsHide: true, timeout: GIT_TIMEOUT_MS,
    });
    if (r.status !== 0) return false;
    const common = r.stdout.trim();
    if (!common) return false;
    const excludeFile = path.join(common, "info", "exclude");
    let existing = "";
    try { existing = fs.readFileSync(excludeFile, "utf8"); } catch (e) { if (errorCode(e) !== "ENOENT") throw e; }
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
 * Pack `docs_graph.py around --best-effort` output to fit within `maxChars`.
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

/** Run `docs_graph.py around --best-effort <nodes...>` once, pack to `maxChars`, or log via `hookError` and return a one-line warning naming the manual command. */
export async function intakeBlock({ root, cwd, nodes, task, maxChars = INTAKE_BODY_MAX, timeoutMs = INTERNAL_TIMEOUT_MS, run = runToolBounded }: IntakeOptions): Promise<string> {
  if (!nodes.length) return "";
  const script = pluginTools(root).docsGraphPy;
  const manual = uvRun(script, `around --best-effort ${nodes.join(" ")}`);
  let res: RunResult;
  try {
    res = await run(script, ["around", "--best-effort", ...nodes], { cwd: cwd || undefined, timeoutMs });
  } catch (e) {
    hookError("intake", e);
    const msg = e instanceof Error ? e.message : String(e);
    return `Intake failed (${msg}). Run manually: ${manual}`;
  }
  if (res.timedOut) {
    hookError("intake", new Error(`docs_graph.py timed out after ${timeoutMs} ms`));
    return `Intake failed (timed out after ${Math.round(timeoutMs / 1000)} s). Run manually: ${manual}`;
  }
  if (res.error || res.status !== 0) {
    const detail = res.error ?? (res.stderr.trim().split(/\r?\n/).at(-1) || `exit ${res.status}`);
    hookError("intake", new Error(`docs_graph.py failed: ${detail}`));
    return `Intake failed (${detail}). Run manually: ${manual}`;
  }
  if (!res.stdout.trim()) return "";
  return packIntake(res.stdout, nodes, { maxChars, cwd, task });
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

async function deliver(root: string, ev: HookEvent, cwd: string | null | undefined, briefText: string): Promise<void> {
  const brief = parseBrief(briefText);
  ensureTmpExclude(cwd);
  if (brief.task) seedStateNote(cwd, brief.task);
  if (!brief.nodes.length) return;
  const body = await intakeBlock({ root, cwd, nodes: brief.nodes, task: brief.task, maxChars: INTAKE_BODY_MAX });
  if (body) addContext(ev, sticky("intake", WORKER, body));
}

function deferToPreToolUse(ev: HookEvent, root: string): void {
  ensureTmpExclude(ev.cwd);
  const agentId = ev.subagent?.id;
  if (!safeToken(agentId)) {
    const manual = uvRun(pluginTools(root).docsGraphPy, "around --best-effort <ids...>");
    addContext(ev, sticky("intake", WORKER, `Intake skipped (ambiguous subagent dispatch without agent_id). Run manually: ${manual}`));
    return;
  }
  const file = path.join(cacheDir(), `defer-${agentId}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    parentTranscript: ev.transcript?.ref ?? null,
    sessionId: ev.sessionId ?? null,
    cwd: ev.cwd ?? null,
  }), "utf8");
}

async function handleSubagentStart(root: string, ev: HookEvent): Promise<void> {
  if (ev.platform !== "claude") return;
  const agentType = ev.subagent?.type;
  if (!agentType || !agentType.startsWith(AGENT_PREFIX)) return;
  const pending = pendingAgentDispatches(ev.transcript?.ref, agentType);
  const unclaimed = pending.filter((c) => safeToken(c.id) && !fs.existsSync(path.join(cacheDir(), `tool-${c.id}`)));
  if (unclaimed.length === 1) {
    const pick = unclaimed[0]!;
    if (claimMarker(`tool-${pick.id}`, ev.subagent?.id ?? "")) {
      await deliver(root, ev, ev.cwd, stripSenderHeader(pick.prompt));
      return;
    }
  }
  deferToPreToolUse(ev, root);
}

async function handlePreToolUse(root: string, ev: HookEvent): Promise<void> {
  if (ev.platform !== "claude") return;
  const agentId = ev.subagent?.id;
  if (!safeToken(agentId)) return;
  const deferFile = path.join(cacheDir(), `defer-${agentId}`);
  let raw: string;
  try { raw = fs.readFileSync(deferFile, "utf8"); } catch (e) { if (errorCode(e) === "ENOENT") return; throw e; }
  try { fs.unlinkSync(deferFile); } catch (e) { if (errorCode(e) === "ENOENT") return; throw e; }
  let saved: { parentTranscript?: string | null; sessionId?: string | null; cwd?: string | null } = {};
  try { saved = JSON.parse(raw); } catch { }
  const subPath = subagentTranscriptPath(saved.parentTranscript ?? ev.transcript?.ref, saved.sessionId ?? ev.sessionId, agentId);
  const prompt = subPath ? claudeTranscript(subPath).firstPrompt() : undefined;
  if (!prompt) {
    const manual = uvRun(pluginTools(root).docsGraphPy, "around --best-effort <ids...>");
    addContext(ev, sticky("intake", WORKER, `Intake skipped (subagent prompt unavailable). Run manually: ${manual}`));
    return;
  }
  await deliver(root, ev, ev.cwd ?? saved.cwd, stripSenderHeader(prompt));
}

export async function main(entryUrl: string, platform: PlatformName): Promise<void> {
  const root = pluginRoot(entryUrl);
  try {
    const ev = readHookEvent(platform);
    if (ev.event === "SubagentStart") {
      await handleSubagentStart(root, ev);
      return;
    }
    if (ev.event === "PreToolUse") {
      await handlePreToolUse(root, ev);
      return;
    }
    if (ev.event === "SessionStart") {
      if (ev.platform === "claude") return;
      if (role(ev) !== WORKER) return;
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return;
      await deliver(root, ev, ev.cwd, text);
      return;
    }
    if (ev.event === "UserPromptSubmit") {
      if (ev.platform !== "claude") return;
      if (role(ev) !== WORKER) return;
      if (ev.transcript?.firstPrompt() !== undefined) return;
      const text = stripSenderHeader(ev.prompt?.text ?? "");
      const brief = parseBrief(text);
      if (!isBrief(text) && !brief.task && !brief.nodes.length) return;
      if (safeToken(ev.sessionId) && !claimMarker(`session-${ev.sessionId}`)) return;
      await deliver(root, ev, ev.cwd, text);
    }
  } catch (e) {
    hookError("intake", e);
  }
}
