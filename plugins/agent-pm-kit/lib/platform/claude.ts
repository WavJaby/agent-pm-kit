// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { home } from "../paths.ts";
import { claudeTranscript } from "./claude-transcript.ts";
import { shellFiles, usableCwd } from "./shell-reads.ts";
import toolNames from "./tools.json" with { type: "json" };
import { HOOK_EVENT_NAMES, PLATFORM_SESSION_ENV, type HookEvent, type HookEventName, type HookOutput, type MappedHookEvent, type ToolKind, type Transcript } from "./types.ts";

export { merge } from "./merge-json.ts";

export const sessionEnv = PLATFORM_SESSION_ENV.claude;
export const sandboxed = false;

// read holds Bash/PowerShell: literal reads (shellFiles); PowerShell parses Get-Content only
export const tools: Readonly<Record<ToolKind, readonly string[]>> = toolNames.claude;

const TOOL_KIND = new Map<string, ToolKind>((Object.entries(tools) as [ToolKind, readonly string[]][]).flatMap(([kind, names]) => names.map((name): [string, ToolKind] => [name, kind])));

export interface ClaudeHookInput {
  readonly hook_event_name?: string;
  readonly session_id?: string;
  readonly cwd?: string;
  readonly source?: string;
  readonly prompt?: string;
  readonly prompt_id?: string;
  readonly agent_id?: string;
  readonly agent_type?: string;
  readonly agent_transcript_path?: string;
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly tool_response?: unknown;
  readonly tool_use_id?: string;
  readonly stop_hook_active?: boolean;
  readonly last_assistant_message?: string;
  readonly transcript_path?: string;
  readonly model?: string;
}

// Read/Edit/Write/MultiEdit input carries one file_path; other tools name none.
function filePaths(input: unknown): string[] {
  const fp = (input as { file_path?: unknown } | null | undefined)?.file_path;
  return typeof fp === "string" && fp !== "" ? [fp] : [];
}

// Bash and PowerShell name a command, not a file: its literal reads (cwd = the hook's cwd; Bash has no workdir) are the paths.
function toolPaths(name: string | undefined, input: unknown, cwd: string | null): string[] {
  if (name !== "Bash" && name !== "PowerShell") return filePaths(input);
  const base = usableCwd(cwd);
  const command = (input as { command?: unknown } | null | undefined)?.command;
  return base === undefined ? [] : shellFiles(command, base);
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
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : (TOOL_KIND.get(p.tool_name) ?? null), input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null, paths: toolPaths(p.tool_name, p.tool_input, p.cwd ?? null) } : null,
    subagent:
      p.agent_id == null && p.agent_type == null && p.agent_transcript_path == null
        ? null
        : {
            id: p.agent_id ?? null,
            type: typeof p.agent_type === "string" ? p.agent_type : null,
            ...(typeof p.agent_transcript_path === "string" && p.agent_transcript_path ? { transcriptRef: p.agent_transcript_path } : {}),
          },
    stopActive: Boolean(p.stop_hook_active),
    lastAssistantText: p.last_assistant_message ?? null,
    transcript: p.transcript_path == null ? null : claudeTranscript(p.transcript_path),
    model: typeof p.model === "string" ? p.model : null,
  };
}

export function render(output: HookOutput): string {
  switch (output.kind) {
    case "text":
      return output.text;
    case "context":
      return JSON.stringify({ hookSpecificOutput: { hookEventName: output.event, additionalContext: output.text } });
    case "block":
      return JSON.stringify({ decision: "block", reason: output.reason });
    case "deny":
      return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: output.reason } });
    case "notice":
      return JSON.stringify({ systemMessage: output.message });
  }
}

/** Claude Code's event names are the core ones; an unknown name returns null. */
export function eventOf(platformEvent: string, payload: Record<string, unknown>): readonly MappedHookEvent[] | null {
  return HOOK_EVENT_NAMES.includes(platformEvent as HookEventName) ? [{ event: platformEvent as HookEventName, payload }] : null;
}

/** Claude Code moves a context text past 10,000 characters to a file and shows its first 2,000 (code.claude.com/docs/en/hooks); it measures each process's text on its own. */
export const capsJoinedText = true;

// Entrypoint Claude Code gives a print-mode run; it keeps an inherited value, so a `claude -p` started inside a T3 session reports t3-code and counts as that session.
// Not sdk-ts: T3 runs sessions through the Agent SDK.
const PRINT_ENTRYPOINT = "sdk-cli";

/** False for a script: print mode with no T3 thread, where nobody reads the reply and the output may be parsed. */
export function replyIsRead(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.T3CODE_THREAD_ID) || env.CLAUDE_CODE_ENTRYPOINT !== PRINT_ENTRYPOINT;
}

// Config dir the CLI resolves for env: CLAUDE_CONFIG_DIR made absolute (the CLI does no '~' expansion), else ~/.claude. One rule for account.mjs and statusline.mjs.
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(home(), ".claude");
}

// Project instruction files Claude Code loads from cwd and each ancestor; a non-Claude worker loads none of them.
const PROJECT_MDS = ["CLAUDE.md", path.join(".claude", "CLAUDE.md"), "CLAUDE.local.md"];

/** Claude Code's user and project instruction files for cwd (project: outermost first, user excluded). */
export function ruleFiles(cwd: string, env: NodeJS.ProcessEnv = process.env): { user: string; project: readonly string[] } {
  const user = path.resolve(configDir(env), "CLAUDE.md");
  const project: string[] = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    project.unshift(...PROJECT_MDS.map((f) => path.join(d, f)).filter((f) => path.resolve(f) !== user && fs.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path.dirname(d) === d) return { user, project };
  }
}

export function transcriptAt(ref: string): Transcript {
  return claudeTranscript(ref);
}

// Whole messages of Claude Code, one line each. The error code cannot decide: `oauth_org_not_allowed` also covers an organization whose admin turned subscription access off.
// First: seen 2026-12-17 on an account whose subscription had ended ("usually because a payment is past due"); 2.1.35x names the ended plan too, and has a second wording for organizations. Second: 2.1.35x. Third: code.claude.com/docs/en/errors, "Credit balance is too low".
// Not here: "You've hit your ... limit · ... · out of usage credits": the window resets.
const BILLING_ERRORS = [
  /^Claude Code can't use your Claude subscription, usually because (?:your plan has ended or a payment is past due|a payment is past due|your organization's payment is past due, its plan has ended, or you don't have a seat that includes Claude Code) · .*$/,
  /^Claude Code isn't included in your plan · Upgrade to \S+ to keep going\b.*$/,
  /^Credit balance (?:is too low|too low · Add funds: \S+)$/,
];

export const billingError = (error: string): boolean => BILLING_ERRORS.some((re) => re.test(error));
