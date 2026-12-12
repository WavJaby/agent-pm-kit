// SPDX-License-Identifier: MIT
import type { HookEvent, HookEventName, HookOutput } from "./types.ts";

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

export function parsePayload(stdin: string): ClaudeHookInput {
  return JSON.parse(stdin || "{}");
}

export function readEvent(stdin: string): HookEvent {
  const p = parsePayload(stdin);
  return {
    platform: "claude",
    event: p.hook_event_name as HookEventName | undefined,
    sessionId: p.session_id ?? null,
    cwd: p.cwd ?? null,
    source: p.source ?? null,
    prompt: p.prompt == null ? null : { text: p.prompt, id: p.prompt_id ?? null },
    tool: p.tool_name == null ? null : { name: p.tool_name, input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null },
    subagent: p.agent_id == null && p.agent_type == null ? null : { id: p.agent_id ?? null, type: typeof p.agent_type === "string" ? p.agent_type : null },
    stopActive: Boolean(p.stop_hook_active),
    lastAssistantText: p.last_assistant_message ?? null,
    transcript: p.transcript_path == null ? null : { ref: p.transcript_path },
    model: typeof p.model === "string" ? p.model : null,
  };
}

export function render(output: HookOutput): string {
  switch (output.kind) {
    case "context": return JSON.stringify({ hookSpecificOutput: { hookEventName: output.event, additionalContext: output.text } });
    case "block": return JSON.stringify({ decision: "block", reason: output.reason });
    case "notice": return JSON.stringify({ systemMessage: output.message });
  }
}
