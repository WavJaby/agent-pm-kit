export const PLATFORM_NAMES = ["claude", "codex", "antigravity"] as const;

export type PlatformName = (typeof PLATFORM_NAMES)[number];

export type HookEventName = "SessionStart" | "SubagentStart" | "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "PreCompact" | "Stop";

export type ToolKind = "dispatch-native" | "dispatch-t3" | "cancel-t3" | "pending-t3" | "send-t3" | "read" | "edit";

export interface HookEvent {
  readonly platform: PlatformName;
  readonly event: HookEventName | undefined;
  readonly sessionId: string | null;
  readonly cwd: string | null;
  readonly source: string | null;
  readonly prompt: { readonly text: string; readonly id: string | null } | null;
  readonly tool: { readonly name: string | null; readonly kind: ToolKind | null; readonly input: unknown; readonly response: unknown; readonly useId: string | null } | null;
  readonly subagent: { readonly id: string | null; readonly type: string | null } | null;
  readonly stopActive: boolean;
  readonly lastAssistantText: string | null;
  readonly transcript: { readonly ref: string } | null;
  readonly model: string | null;
}

export type HookOutput =
  | { kind: "text"; text: string }
  | { kind: "context"; event: string | null | undefined; text: string }
  | { kind: "block"; reason: string }
  | { kind: "notice"; message: string };

export interface Platform {
  readEvent(stdin: string): HookEvent;
  render(output: HookOutput): string;
  readonly tools: Readonly<Record<ToolKind, readonly string[]>>;
  replyIsRead(env?: NodeJS.ProcessEnv): boolean;
  replyLanguageOption(env?: NodeJS.ProcessEnv): string | undefined;
  configDir(env?: NodeJS.ProcessEnv): string;
  ruleFiles(cwd: string, env?: NodeJS.ProcessEnv): { user: string; project: readonly string[] };
}
