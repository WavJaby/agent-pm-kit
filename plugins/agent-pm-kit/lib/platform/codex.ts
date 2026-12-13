// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { home } from "../paths.ts";
import { codexTranscript, rolloutFirstPrompt, stripWinLongPrefix } from "./codex-transcript.ts";
import type { DispatchedPlatform, HookEvent, HookEventName, HookOutput, ToolKind, Transcript } from "./types.ts";

// C0 measured T3 MCP prefix `mcp__t3_code_direct__` on delegate_task; cancel/pending/send names follow that prefix (not individually probed in C0).
// dispatch-native is empty (S2 K2 decision 3); read is empty (shell reads translated to read events in C6b).
export const tools: Readonly<Record<ToolKind, readonly string[]>> = {
  "dispatch-native": [],
  "dispatch-t3": ["mcp__t3_code_direct__delegate_task"],
  "cancel-t3": ["mcp__t3_code_direct__task_cancel"],
  "pending-t3": ["mcp__t3_code_direct__t3_pending_request"],
  "send-t3": ["mcp__t3_code_direct__t3_thread_send"],
  read: [],
  edit: ["apply_patch"],
};

const TOOL_KIND = new Map<string, ToolKind>(
  (Object.entries(tools) as [ToolKind, readonly string[]][]).flatMap(([kind, names]) => names.map((name): [string, ToolKind] => [name, kind])),
);

// Keys observed across C0 probe rows (SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, Stop).
// PreCompact was not reached in C0 (payload fields unverified). permission_mode, tool_target_is_remote stay unexposed on HookEvent (S2 T2); turn_id reaches it as prompt.id.
export interface CodexHookInput {
  readonly hook_event_name?: string;
  readonly session_id?: string;
  readonly turn_id?: string;
  readonly cwd?: string;
  readonly source?: string;
  readonly prompt?: string;
  readonly tool_name?: string;
  readonly tool_input?: unknown; // Bash & apply_patch: {command}; MCP: tool arguments
  readonly tool_response?: unknown; // Bash & apply_patch: string; MCP: {content, structuredContent, isError}
  readonly tool_use_id?: string;
  readonly tool_target_is_remote?: boolean;
  readonly stop_hook_active?: boolean;
  readonly last_assistant_message?: string;
  readonly transcript_path?: string;
  readonly model?: string;
  readonly permission_mode?: string;
}

export function readEvent(stdin: string): HookEvent {
  const parsed: unknown = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for Codex hook input");
  }
  const p = parsed as CodexHookInput;
  const hasTool = p.tool_name != null || p.tool_input != null || p.tool_response != null || p.tool_use_id != null;
  return {
    platform: "codex",
    event: p.hook_event_name as HookEventName | undefined,
    sessionId: p.session_id ?? null,
    cwd: p.cwd ?? null,
    source: p.source ?? null,
    prompt: p.prompt == null ? null : { text: p.prompt, id: p.turn_id ?? null }, // turn_id = the rollout UserMessage's payload turn_id (promptMessage)
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : (TOOL_KIND.get(p.tool_name) ?? null), input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null } : null,
    subagent: null,
    stopActive: Boolean(p.stop_hook_active),
    lastAssistantText: p.last_assistant_message ?? null,
    transcript: p.transcript_path == null ? null : codexTranscript(p.transcript_path, p.prompt),
    model: typeof p.model === "string" ? p.model : null,
  };
}

// SessionStart, UserPromptSubmit, PostToolUse additionalContext and Stop decision:block verified in C0 P3; systemMessage (notice) not tested in C0.
export function render(output: HookOutput): string {
  switch (output.kind) {
    case "text": return output.text;
    case "context": return JSON.stringify({ hookSpecificOutput: { hookEventName: output.event, additionalContext: output.text } });
    case "block": return JSON.stringify({ decision: "block", reason: output.reason });
    case "notice": return JSON.stringify({ systemMessage: output.message });
  }
}

/**
 * Merge child hook outputs (in hooks.json order) into one Codex output for `event`: contexts joined, any block blocks (reasons joined), notices joined.
 * Merged hookSpecificOutput always carries `event` (deferred SessionStart entries at first UserPromptSubmit emit hookEventName: UserPromptSubmit).
 */
export function merge(outputs: string[], event: HookEventName): string {
  let blocked = false;
  const reasons: string[] = [];
  const notices: string[] = [];
  const contexts: string[] = [];
  const texts: string[] = [];
  let hasJson = false;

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
    let used = false;
    if (o.decision === "block") {
      blocked = true;
      used = true;
      if (typeof o.reason === "string" && o.reason) reasons.push(o.reason);
    }
    if (typeof o.systemMessage === "string" && o.systemMessage) {
      notices.push(o.systemMessage);
      used = true;
    }
    const hso = o.hookSpecificOutput;
    if (hso !== null && typeof hso === "object" && !Array.isArray(hso)) {
      const ctx = (hso as Record<string, unknown>).additionalContext;
      if (typeof ctx === "string" && ctx) {
        contexts.push(ctx);
        used = true;
      }
    }
    if (used) hasJson = true;
  }

  if (!hasJson) return texts.join("\n\n");
  if (texts.length > 0) contexts.push(...texts);
  const out: Record<string, unknown> = {};
  if (blocked) {
    out.decision = "block";
    out.reason = reasons.join("\n\n");
  }
  if (notices.length > 0) out.systemMessage = notices.join("\n");
  if (contexts.length > 0) out.hookSpecificOutput = { hookEventName: event, additionalContext: contexts.join("\n\n") };
  return JSON.stringify(out);
}

/**
 * Codex startup deferral (S2 H1, C0 P1): role is first known at the first UserPromptSubmit (rollout has no UserMessage yet).
 * Returns a rewritten SessionStart(startup) payload for that first prompt, else null.
 */
export function startPayload(payload: Record<string, unknown>): Record<string, unknown> | null {
  if (payload.hook_event_name !== "UserPromptSubmit") return null;
  if (typeof payload.transcript_path !== "string" || !payload.transcript_path) return null;
  if (rolloutFirstPrompt(stripWinLongPrefix(payload.transcript_path)) !== undefined) return null;
  return { ...payload, hook_event_name: "SessionStart", source: "startup" };
}

/** True on Codex; non-interactive CLI env detection is unverified (C0 P5: no Codex CLI on host). */
export function replyIsRead(_env: NodeJS.ProcessEnv = process.env): boolean {
  return true;
}

/** No plugin userConfig env transport on Codex; always undefined. */
export function replyLanguageOption(_env: NodeJS.ProcessEnv = process.env): string | undefined {
  return undefined;
}

/** Codex config dir: CODEX_HOME resolved, else ~/.codex. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(home(), ".codex");
}

const PROJECT_MDS = ["AGENTS.md", "AGENTS.override.md"];

/** Codex user and project instruction files for cwd (project: outermost first, user files excluded). */
export function ruleFiles(cwd: string, env: NodeJS.ProcessEnv = process.env): { user: string; project: readonly string[] } {
  const cfg = configDir(env);
  const user = path.resolve(cfg, "AGENTS.md");
  const userOverride = path.resolve(cfg, "AGENTS.override.md");
  const project: string[] = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    project.unshift(...PROJECT_MDS.map((f) => path.join(d, f)).filter((f) => {
      const resolved = path.resolve(f);
      return resolved !== user && resolved !== userOverride && fs.statSync(f, { throwIfNoEntry: false })?.isFile();
    }));
    if (path.dirname(d) === d) return { user, project };
  }
}

export function transcriptAt(ref: string): Transcript {
  return codexTranscript(ref);
}

/** Codex defers SessionStart(startup) to the session's first UserPromptSubmit because the role is first known there (S2 H1). */
export const deferStartup = true;

// Compile-time check that this module satisfies DispatchedPlatform.
export const adapter: DispatchedPlatform = { deferStartup, readEvent, render, tools, merge, startPayload, replyIsRead, replyLanguageOption, configDir, ruleFiles, transcriptAt };
