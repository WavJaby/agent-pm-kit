// SPDX-License-Identifier: MIT
import type { HookEvent, HookEventName, HookOutput, ToolKind } from "./types.ts";

export const tools: Readonly<Record<ToolKind, readonly string[]>> = {
  "dispatch-native": ["Agent"],
  "dispatch-t3": ["mcp__t3-code__delegate_task"],
  "cancel-t3": ["mcp__t3-code__task_cancel"],
  "pending-t3": ["mcp__t3-code__t3_pending_request"],
  "send-t3": ["mcp__t3-code__t3_thread_send"],
  read: ["Read"],
  edit: ["Edit", "Write", "MultiEdit"],
};

const TOOL_KIND = new Map<string, ToolKind>(
  (Object.entries(tools) as [ToolKind, readonly string[]][]).flatMap(([kind, names]) => names.map((name): [string, ToolKind] => [name, kind])),
);

export interface ClaudeHookInput {
  readonly hook_event_name?: string;
  readonly session_id?: string;
  readonly cwd?: string;
  readonly source?: string;
  readonly prompt?: string;
  readonly prompt_id?: string;
  readonly agent_id?: string;
  readonly agent_type?: string;
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly tool_response?: unknown;
  readonly tool_use_id?: string;
  readonly stop_hook_active?: boolean;
  readonly last_assistant_message?: string;
  readonly transcript_path?: string;
  readonly model?: string;
}

export function readEvent(stdin: string): HookEvent {
  const parsed: unknown = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for Claude hook input");
  }
  const p = parsed as ClaudeHookInput;
  const hasTool = p.tool_name != null || p.tool_input != null || p.tool_response != null || p.tool_use_id != null;
  return {
    platform: "claude",
    event: p.hook_event_name as HookEventName | undefined,
    sessionId: p.session_id ?? null,
    cwd: p.cwd ?? null,
    source: p.source ?? null,
    prompt: p.prompt == null && p.prompt_id == null ? null : { text: p.prompt ?? "", id: p.prompt_id ?? null },
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : (TOOL_KIND.get(p.tool_name) ?? null), input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null } : null,
    subagent: p.agent_id == null && p.agent_type == null ? null : { id: p.agent_id ?? null, type: typeof p.agent_type === "string" ? p.agent_type : null },
    stopActive: Boolean(p.stop_hook_active),
    lastAssistantText: p.last_assistant_message ?? null,
    transcript: p.transcript_path == null ? null : { ref: p.transcript_path },
    model: typeof p.model === "string" ? p.model : null,
  };
}

export function render(output: HookOutput): string {
  switch (output.kind) {
    case "text": return output.text;
    case "context": return JSON.stringify({ hookSpecificOutput: { hookEventName: output.event, additionalContext: output.text } });
    case "block": return JSON.stringify({ decision: "block", reason: output.reason });
    case "notice": return JSON.stringify({ systemMessage: output.message });
  }
}
