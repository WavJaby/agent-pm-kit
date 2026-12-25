// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { hookError } from "../hook-errors.ts";
import { home } from "../paths.ts";
import { antigravityTranscript, stripT3Wrapper } from "./antigravity-transcript.ts";
import { hostPath, resolveIn, shellFiles, usableCwd } from "./shell-reads.ts";
import toolNames from "./tools.json" with { type: "json" };
import { PLATFORM_SESSION_ENV, type DispatchedPlatform, type HookEvent, type HookEventName, type HookOutput, type MappedHookEvent, type ToolKind, type Transcript } from "./types.ts";

export const sessionEnv = PLATFORM_SESSION_ENV.antigravity;
export const sandboxed = true;
// Antigravity's file-read tool prompts the manager on \\wsl.localhost\ paths; run_command with the sandbox-exit request does not.
export const workerNoteLines: readonly string[] = [
  "WSL: run WSL commands as `wsl.exe -d <distro> -e ...` with the sandbox-exit request; read WSL files the same way (`wsl.exe -d <distro> -e cat <linux path>`), never with the file-read tool on a `\\\\wsl.localhost\\` path (it prompts the manager).",
];

// dispatch-native is empty (S2 K2 decision 3). T3 MCP tools arrive direct (`mcp_t3-code_<tool>`), via `mcp_t3-code_tool_call`, or wrapped (`call_mcp_tool` -> `ServerName: "t3-code"`).
// `call_mcp_tool` and `mcp_t3-code_tool_call` sit in every T3 kind so hook-run's matcher translation forwards them; resolveTool inspects their args and unwraps the inner input.
export const tools: Readonly<Record<ToolKind, readonly string[]>> = toolNames.antigravity;

const T3_TOOL_KIND: Readonly<Record<string, ToolKind>> = {
  delegate_task: "dispatch-t3",
  task_cancel: "cancel-t3",
  t3_pending_request: "pending-t3",
  t3_thread_send: "send-t3",
};

const TOOL_KIND = new Map<string, ToolKind>(
  (Object.entries(tools) as [ToolKind, readonly string[]][])
    .flatMap(([kind, names]) => names.filter((n) => n !== "call_mcp_tool" && n !== "mcp_t3-code_tool_call").map((name): [string, ToolKind] => [name, kind])),
);

export interface AntigravityToolCall {
  readonly id?: string;
  readonly name?: string;
  readonly args?: unknown;
}

// Keys observed across A0 probe rows (SessionStart, PreInvocation, PostInvocation, PreToolUse, PostToolUse, Stop).
export interface AntigravityHookInput {
  readonly hookEventName?: string;
  readonly conversationId?: string;
  readonly rootConversationId?: string;
  readonly cwd?: string;
  readonly workspacePaths?: readonly string[];
  readonly transcriptPath?: string;
  readonly artifactDirectoryPath?: string;
  readonly modelName?: string;
  readonly lastUserInput?: string;
  readonly invocationNum?: number;
  readonly initialNumSteps?: number;
  readonly stepIdx?: number;
  readonly toolCall?: AntigravityToolCall;
  readonly result?: unknown;
  readonly error?: unknown;
  readonly executionNum?: number;
  readonly terminationReason?: string;
  readonly fullyIdle?: boolean;
  readonly continuationActive?: boolean;
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return undefined; }
}

function resolveTool(name: string | undefined, args: unknown): { kind: ToolKind | null; input: unknown } {
  if (!name) return { kind: null, input: args };
  if (name === "call_mcp_tool") {
    const a = args as { ServerName?: unknown; ToolName?: unknown; Arguments?: unknown } | null | undefined;
    if (a?.ServerName !== "t3-code") return { kind: null, input: args };
    if (typeof a.ToolName === "string" && a.ToolName in T3_TOOL_KIND) {
      return { kind: T3_TOOL_KIND[a.ToolName]!, input: parseJsonValue(a.Arguments) };
    }
    if (a.ToolName === "tool_call") {
      const inner = parseJsonValue(a.Arguments) as { name?: unknown; arguments?: unknown } | null | undefined;
      const target = inner?.name;
      if (typeof target === "string" && target in T3_TOOL_KIND) {
        return { kind: T3_TOOL_KIND[target]!, input: parseJsonValue(inner?.arguments) };
      }
    }
    return { kind: null, input: args };
  }
  if (name === "mcp_t3-code_tool_call") {
    const a = args as { name?: unknown; arguments?: unknown } | null | undefined;
    const target = a?.name;
    if (typeof target === "string" && target in T3_TOOL_KIND) {
      return { kind: T3_TOOL_KIND[target]!, input: parseJsonValue(a?.arguments) };
    }
    return { kind: null, input: args };
  }
  return { kind: TOOL_KIND.get(name) ?? null, input: args };
}

const FILE_PATH_TOOLS = new Set(["read_file", "edit_file", "write_file"]);

// PreToolUse has no context field on Antigravity, so notes-context paths emit on PostToolUse only (delivered via overwriteResult).
function touchedPaths(p: AntigravityHookInput): string[] {
  if (p.hookEventName !== "PostToolUse" || !p.toolCall?.name) return [];
  const name = p.toolCall.name;
  const args = (p.toolCall.args ?? {}) as { Path?: unknown; CommandLine?: unknown };
  if (FILE_PATH_TOOLS.has(name)) {
    const direct = hostPath(args.Path);
    if (direct !== undefined && path.isAbsolute(direct)) return [path.resolve(direct)];
    const cwd = usableCwd(p.cwd);
    const resolved = cwd === undefined ? undefined : resolveIn(cwd, args.Path);
    return resolved === undefined ? [] : [resolved];
  }
  if (name === "run_command") {
    const cwd = usableCwd(p.cwd);
    return cwd === undefined ? [] : shellFiles(args.CommandLine, cwd);
  }
  return [];
}

function mapEventName(platformEvent: string | undefined, invocationNum: unknown): HookEventName | undefined {
  switch (platformEvent) {
    case "SessionStart": return "SessionStart";
    case "PreInvocation": return invocationNum === 0 ? "UserPromptSubmit" : undefined;
    case "PreToolUse": return "PreToolUse";
    case "PostToolUse": return "PostToolUse";
    case "Stop": return "Stop";
    default: return undefined;
  }
}

const KNOWN_EVENTS = new Set(["SessionStart", "PreInvocation", "PostInvocation", "PreToolUse", "PostToolUse", "Stop"]);

/**
 * Map an Antigravity hook event name + payload to the core HookEventName(s) to run.
 * PreInvocation with invocationNum !== 0 and PostInvocation are known no-op events ([]).
 * Unknown event names return null.
 */
export function eventOf(platformEvent: string, payload: Record<string, unknown>): readonly MappedHookEvent[] | null {
  if (!KNOWN_EVENTS.has(platformEvent)) return null;
  const mapped = mapEventName(platformEvent, payload.invocationNum);
  if (!mapped) return [];
  const normalized = payload.hookEventName == null ? { ...payload, hookEventName: platformEvent } : payload;
  return [{ event: mapped, payload: normalized }];
}

export function readEvent(stdin: string): HookEvent {
  const parsed: unknown = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for Antigravity hook input");
  }
  const p = parsed as AntigravityHookInput;
  const event = mapEventName(p.hookEventName, p.invocationNum);
  // Stop also carries `error: ""`, so check toolCall or result (not error).
  const hasTool = p.toolCall != null || p.result !== undefined;
  const tc = p.toolCall;
  const resolved = hasTool ? resolveTool(tc?.name, tc?.args) : null;
  return {
    platform: "antigravity",
    event,
    sessionId: p.conversationId ?? null,
    cwd: p.cwd ?? null,
    source: event === "SessionStart" ? "startup" : null,
    prompt: p.lastUserInput == null ? null : { text: stripT3Wrapper(p.lastUserInput), id: null },
    tool: hasTool ? { name: tc?.name ?? null, kind: resolved!.kind, input: resolved!.input, response: p.result, useId: tc?.id ?? null, paths: touchedPaths(p) } : null,
    // Subagents (rootConversationId != conversationId) are workers only when their prompt holds a brief; setting subagent.id would force Worker unconditionally in sticky.role.
    subagent: null,
    stopActive: Boolean(p.continuationActive),
    lastAssistantText: null,
    transcript: p.transcriptPath == null ? null : antigravityTranscript(p.transcriptPath, p.lastUserInput, p.conversationId),
    model: typeof p.modelName === "string" ? p.modelName : null,
  };
}

export function render(output: HookOutput): string {
  switch (output.kind) {
    case "text": return output.text;
    case "context":
      return output.event === "PostToolUse"
        ? JSON.stringify({ overwriteResult: output.text })
        : JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: output.text } }] });
    case "block": return JSON.stringify({ decision: "continue", reason: output.reason });
    case "deny": return JSON.stringify({ decision: "deny", reason: output.reason });
    case "notice": return JSON.stringify({ injectSteps: [{ errorMessage: { userMessage: output.message } }] });
  }
}

/**
 * Merge child hook outputs (in hooks.json order) into one Antigravity output for `event`.
 * SessionStart and UserPromptSubmit (PreInvocation invocationNum 0) emit `injectSteps`; PostToolUse emits `overwriteResult` = original `payload.result` + blank line + note (overwriteResult replaces the tool result rather than appending).
 * Evidence for notices: live probe confirmed `injectSteps` `errorMessage.userMessage` lands as an ERROR_MESSAGE transcript step and renders in T3 at PreInvocation, and Antigravity's hook schema accepts `injectSteps` on SessionStart and PreInvocation only (not PreToolUse, PostToolUse, or Stop), so notices emit on SessionStart and UserPromptSubmit and are dropped + logged via hookError on other events.
 */
export function merge(outputs: string[], event: HookEventName, payload?: Record<string, unknown>): string {
  let blocked = false;
  const reasons: string[] = [];
  const denials: string[] = [];
  const notices: string[] = [];
  const contexts: string[] = [];
  const texts: string[] = [];

  for (const raw of outputs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch {
      texts.push(trimmed);
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      texts.push(trimmed);
      continue;
    }
    const o = parsed as Record<string, unknown>;
    if (o.decision === "continue") {
      blocked = true;
      if (typeof o.reason === "string" && o.reason) reasons.push(o.reason);
    } else if (o.decision === "deny") {
      if (typeof o.reason === "string" && o.reason) denials.push(o.reason);
    }
    if (typeof o.overwriteResult === "string" && o.overwriteResult) {
      contexts.push(o.overwriteResult);
    }
    if (Array.isArray(o.injectSteps)) {
      for (const step of o.injectSteps) {
        if (step === null || typeof step !== "object") continue;
        const s = step as Record<string, unknown>;
        const sys = (s.systemMessage as { systemMessage?: unknown } | undefined)?.systemMessage;
        if (typeof sys === "string" && sys) contexts.push(sys);
        const err = (s.errorMessage as { userMessage?: unknown } | undefined)?.userMessage;
        if (typeof err === "string" && err) notices.push(err);
      }
    }
  }

  const allContexts = [...contexts, ...texts];
  const injectable = event === "SessionStart" || event === "UserPromptSubmit";
  if (notices.length > 0 && !injectable) {
    hookError("antigravity:merge", new Error(`dropped notice on non-injectable event ${event}: ${notices.join("; ")}`));
  }

  const out: Record<string, unknown> = {};
  if (blocked) {
    out.decision = "continue";
    out.reason = reasons.join("\n\n");
  } else if (denials.length > 0) {
    out.decision = "deny";
    out.reason = denials.join("\n\n");
  }

  if (event === "PostToolUse" && allContexts.length > 0) {
    const orig = typeof payload?.result === "string" ? payload.result : "";
    const note = allContexts.join("\n\n");
    out.overwriteResult = orig ? `${orig}\n\n${note}` : note;
  } else if (injectable) {
    const steps: Record<string, unknown>[] = [];
    if (allContexts.length > 0) steps.push({ systemMessage: { systemMessage: allContexts.join("\n\n") } });
    if (notices.length > 0) steps.push({ errorMessage: { userMessage: notices.join("\n") } });
    if (steps.length > 0) out.injectSteps = steps;
  }

  return Object.keys(out).length === 0 ? "" : JSON.stringify(out);
}

/** True on Antigravity; headless CLI env detection is not probed. */
export function replyIsRead(_env: NodeJS.ProcessEnv = process.env): boolean {
  return true;
}

/** Antigravity global config dir: `~/.gemini/config`. */
export function configDir(_env: NodeJS.ProcessEnv = process.env): string {
  return path.join(home(), ".gemini", "config");
}

// Antigravity's /usage groups and the model-name words they hold (its own group descriptions, 2026-11-24). A group is the budget key (usage-log acct). Python twin: quota_lib.T3_GROUPS, NO_GROUP.
export const QUOTA_GROUPS: readonly (readonly [group: string, words: readonly string[]])[] = [["Gemini Models", ["gemini"]], ["Claude and GPT models", ["claude", "gpt"]]];

/** The group whose windows a model draws on; a model no group names -> "(no group)": its tokens count, its window is unknown. */
export function quotaGroup(model: string | null): string {
  const m = (model ?? "").toLowerCase();
  return QUOTA_GROUPS.find(([, words]) => words.some((w) => m.includes(w)))?.[0] ?? "(no group)";
}

// The session's model is fixed at SessionStart (probe rows carry modelName there); a later model switch is not recorded.
export function sessionAccount(ev: HookEvent): { acct: string; cfg: string } {
  return { acct: quotaGroup(ev.model), cfg: path.basename(configDir()) };
}

/** Global instruction files Antigravity loads beside config/rules/, present or not: the person's own. */
export const userFiles = (): string[] => ["AGENTS.md", "GEMINI.md", "config/AGENTS.md", "config/GEMINI.md"].map((f) => path.join(home(), ".gemini", f));

const PROJECT_MDS = ["AGENTS.md", path.join(".agents", "AGENTS.md"), "GEMINI.md"];

/** Antigravity user and project instruction files for cwd (project: outermost first, user excluded). */
export function ruleFiles(cwd: string, env: NodeJS.ProcessEnv = process.env): { user: string; project: readonly string[] } {
  const user = path.resolve(configDir(env), "AGENTS.md");
  const project: string[] = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    project.unshift(...PROJECT_MDS.map((f) => path.join(d, f)).filter((f) => path.resolve(f) !== user && fs.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path.dirname(d) === d) return { user, project };
  }
}

export function transcriptAt(ref: string): Transcript {
  return antigravityTranscript(ref);
}

// No billingError: the only plan-related failure on record is "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in ...", a full window.

/** Antigravity PreToolUse has no context field, so edit-only PreToolUse hook groups run at PostToolUse (delivered via overwriteResult). */
export const editHooksAtPostToolUse = true;

/** Antigravity loads workspace `.agents/rules/` and `AGENTS.md` natively. */
export const projectRulesByHook = false;

// Compile-time check that this module satisfies DispatchedPlatform.
export const adapter: DispatchedPlatform = { projectRulesByHook, editHooksAtPostToolUse, sandboxed, workerNoteLines, readEvent, eventOf, render, tools, sessionEnv, merge, replyIsRead, configDir, ruleFiles, transcriptAt, sessionAccount };
