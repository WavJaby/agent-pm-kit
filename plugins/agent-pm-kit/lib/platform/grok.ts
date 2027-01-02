// SPDX-License-Identifier: MIT
// Grok Build adapter (T3 provider `cursor`, Cursor SDK hook dialect).
// Every payload carries `user_email`: never log or store a raw payload.
import fs from "node:fs";
import path from "node:path";
import { home } from "../paths.ts";
import { hostPath, resolveIn, shellFiles, usableCwd } from "./shell-reads.ts";
import toolNames from "./tools.json" with { type: "json" };
import { PLATFORM_SESSION_ENV, type HookEvent, type HookEventName, type HookOutput, type MappedHookEvent, type Platform, type ToolKind, type Transcript } from "./types.ts";

export const sessionEnv = PLATFORM_SESSION_ENV.grok;
export const sandboxed = false;
export const GROK_ACCT = "grok"; // budget key: one account, one weekly pool, whichever route spends it

export const tools: Readonly<Record<ToolKind, readonly string[]>> = toolNames.grok;
const TOOL_KIND = new Map<string, ToolKind>((Object.entries(tools) as [ToolKind, readonly string[]][]).flatMap(([kind, names]) => names.map((name): [string, ToolKind] => [name, kind])));

export interface GrokHookInput {
  readonly hook_event_name?: string;
  readonly session_id?: string;
  readonly conversation_id?: string;
  readonly cwd?: string;
  readonly workspace_roots?: readonly unknown[];
  readonly transcript_path?: string | null;
  readonly model?: string;
  readonly cursor_version?: string;
  readonly prompt?: string;
  readonly attachments?: readonly unknown[];
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly tool_output?: unknown;
  readonly tool_use_id?: string;
  readonly duration?: number;
  readonly status?: string;
  readonly loop_count?: number;
}

const FILE_PATH_TOOLS = new Set(["Read", "Write", "StrReplace"]);
const T3_ORCH_RE = /^\s*<t3_code_orchestration_instructions\b[^>]*>[\s\S]*?<\/t3_code_orchestration_instructions>\s*/;

/** Strip T3's leading `<t3_code_orchestration_instructions>` block from a prompt. */
export function stripT3Orchestration(text: string): string {
  return text.replace(T3_ORCH_RE, "");
}

function payloadCwd(p: Pick<GrokHookInput, "cwd" | "workspace_roots">): string | null {
  if (typeof p.cwd === "string" && p.cwd) return p.cwd;
  const first = Array.isArray(p.workspace_roots) ? p.workspace_roots[0] : undefined;
  return typeof first === "string" && first ? first : null;
}

function touchedPaths(p: GrokHookInput, cwd: string | null): string[] {
  const name = p.tool_name;
  if (!name) return [];
  const input = (p.tool_input ?? {}) as { file_path?: unknown; command?: unknown; cwd?: unknown };
  if (FILE_PATH_TOOLS.has(name)) {
    const direct = hostPath(input.file_path);
    if (direct !== undefined && path.isAbsolute(direct)) return [path.resolve(direct)];
    const base = usableCwd(cwd);
    const resolved = base === undefined ? undefined : resolveIn(base, input.file_path);
    return resolved === undefined ? [] : [resolved];
  }
  if (name === "Shell") {
    const base = usableCwd(input.cwd) ?? usableCwd(cwd);
    return base === undefined ? [] : shellFiles(input.command, base);
  }
  return [];
}

function mapEventName(platformEvent: string | undefined): HookEventName | undefined {
  switch (platformEvent) {
    case "sessionStart":
      return "SessionStart";
    case "beforeSubmitPrompt":
      return "UserPromptSubmit";
    case "postToolUse":
      return "PostToolUse";
    case "stop":
      return "Stop";
    default:
      return undefined;
  }
}

/** Map a Grok hook event + payload to core HookEventName(s). Sets `cwd` from `workspace_roots[0]` when absent so every handler sees the checkout. */
export function eventOf(platformEvent: string, payload: Record<string, unknown>): readonly MappedHookEvent[] | null {
  const mapped = mapEventName(platformEvent);
  if (!mapped) return null;
  const cwd = payloadCwd(payload as GrokHookInput);
  const needsEvent = payload.hook_event_name == null;
  const needsCwd = !(typeof payload.cwd === "string" && payload.cwd) && cwd !== null;
  const normalized = needsEvent || needsCwd ? { ...payload, ...(needsEvent ? { hook_event_name: platformEvent } : {}), ...(needsCwd ? { cwd } : {}) } : payload;
  return [{ event: mapped, payload: normalized }];
}

export function readEvent(stdin: string): HookEvent {
  const parsed: unknown = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for Grok hook input");
  }
  const p = parsed as GrokHookInput;
  const event = mapEventName(p.hook_event_name);
  const cwd = payloadCwd(p);
  const hasTool = p.tool_name != null || p.tool_input != null || p.tool_output !== undefined || p.tool_use_id != null;
  return {
    platform: "grok",
    event,
    sessionId: p.session_id ?? p.conversation_id ?? null,
    cwd,
    source: event === "SessionStart" ? "startup" : null,
    prompt: p.prompt == null ? null : { text: stripT3Orchestration(p.prompt), id: null },
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : (TOOL_KIND.get(p.tool_name) ?? null), input: p.tool_input, response: p.tool_output, useId: p.tool_use_id ?? null, paths: touchedPaths(p, cwd) } : null,
    subagent: null,
    stopActive: typeof p.loop_count === "number" && p.loop_count > 0,
    lastAssistantText: null,
    transcript: null,
    model: typeof p.model === "string" && p.model && p.model !== "unknown" ? p.model : null,
  };
}

export function render(output: HookOutput): string {
  switch (output.kind) {
    case "text":
      return output.text;
    case "context":
      return JSON.stringify({ additional_context: output.text });
    case "block":
      return JSON.stringify({ followup_message: output.reason });
    case "deny":
      return JSON.stringify({ permission: "deny", agent_message: output.reason });
    case "notice":
      return JSON.stringify({ additional_context: output.message });
  }
}

/** Join handler outputs into one Cursor SDK hook output for `event`. Empty string = nothing to say. */
export function merge(outputs: string[], event: HookEventName): string {
  const followups: string[] = [];
  const denials: string[] = [];
  const contexts: string[] = [];

  for (const raw of outputs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      contexts.push(trimmed);
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      contexts.push(trimmed);
      continue;
    }
    const o = parsed as Record<string, unknown>;
    if (typeof o.followup_message === "string" && o.followup_message) followups.push(o.followup_message);
    if (o.permission === "deny" && typeof o.agent_message === "string" && o.agent_message) denials.push(o.agent_message);
    if (typeof o.additional_context === "string" && o.additional_context) contexts.push(o.additional_context);
  }

  if (event === "Stop") return followups.length ? JSON.stringify({ followup_message: followups.join("\n\n") }) : "";
  if (denials.length) return JSON.stringify({ permission: "deny", agent_message: denials.join("\n\n") });
  if (contexts.length) return JSON.stringify({ additional_context: contexts.join("\n\n") });
  return "";
}

export function replyIsRead(_env: NodeJS.ProcessEnv = process.env): boolean {
  return true;
}

export function configDir(_env: NodeJS.ProcessEnv = process.env): string {
  return path.join(home(), ".cursor");
}

export function sessionAccount(): { acct: string; cfg: string } {
  return { acct: GROK_ACCT, cfg: path.basename(configDir()) };
}

const PROJECT_MDS = ["AGENTS.md"];

export function ruleFiles(cwd: string, env: NodeJS.ProcessEnv = process.env): { user: string; project: readonly string[] } {
  const user = path.resolve(configDir(env), "AGENTS.md");
  const project: string[] = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    project.unshift(...PROJECT_MDS.map((f) => path.join(d, f)).filter((f) => path.resolve(f) !== user && fs.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path.dirname(d) === d) return { user, project };
  }
}

/** No Grok transcript reader: every method answers "no data". */
export function transcriptAt(ref: string): Transcript {
  return {
    ref,
    sessionKey: "",
    firstPrompt: () => undefined,
    managerMessages: () => [],
    automatedNotices: () => [],
    promptMessage: () => undefined,
    completions: () => [],
    toolUseTime: () => null,
    lastAssistantText: () => undefined,
    compactState: () => ({ queued: false, boundary: null }),
    ownEdits: () => ({ since: null, calls: [] }),
  };
}

/** Every Grok session is a worker for hooks (no Grok PM; sessionStart carries no prompt). */
export const alwaysWorker = true;
/** Setup writes no rule file for Grok: shared rules arrive via role-rules at SessionStart. */
export const sharedRulesByHook = true;
/** Private project rules arrive via SessionStart hook. */
export const projectRulesByHook = true;
/** PreToolUse is not registered: edit-only PreToolUse groups run at PostToolUse. */
export const editHooksAtPostToolUse = true;
/** SessionStart context was measured whole at 32.8 KB; replaces Claude's 9,000-char NOTE_MAX. */
export const sessionNoteMax = 32_000;
/** beforeSubmitPrompt context never reaches the model; postToolUse drops text past 10,000 chars whole. */
export const holdPromptMaxChars = 10_000;

export const adapter: Platform = {
  alwaysWorker,
  sharedRulesByHook,
  projectRulesByHook,
  editHooksAtPostToolUse,
  sessionNoteMax,
  holdPromptMaxChars,
  sandboxed,
  readEvent,
  eventOf,
  render,
  tools,
  sessionEnv,
  merge,
  replyIsRead,
  configDir,
  ruleFiles,
  transcriptAt,
  sessionAccount,
};
