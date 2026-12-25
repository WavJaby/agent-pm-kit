// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { home } from "../paths.ts";
import { codexTranscript, rolloutFirstPrompt, stripWinLongPrefix } from "./codex-transcript.ts";
import { resolveIn, shellFiles, usableCwd } from "./shell-reads.ts";
import toolNames from "./tools.json" with { type: "json" };
import { HOOK_EVENT_NAMES, PLATFORM_SESSION_ENV, type DispatchedPlatform, type HookEvent, type HookEventName, type HookOutput, type MappedHookEvent, type ToolKind, type Transcript } from "./types.ts";

export const sessionEnv = PLATFORM_SESSION_ENV.codex;
export const sandboxed = true;

// C0 measured T3 MCP prefix `mcp__t3_code_direct__` on delegate_task; cancel/pending/send names follow that prefix (not individually probed in C0).
// dispatch-native is empty (S2 K2 decision 3). read = Bash: its literal reads reach the notes hook as read paths (touchedPaths); without it hook-run drops the Claude Read group.
export const tools: Readonly<Record<ToolKind, readonly string[]>> = toolNames.codex;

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

// Event pairing: apply_patch emits edited paths on PreToolUse (notes-context) and PostToolUse (state-note mirror); Bash reads after its output (PostToolUse only).
const PATH_EVENTS = new Map<string, ReadonlySet<string>>([
  ["apply_patch", new Set(["PreToolUse", "PostToolUse"])],
  ["Bash", new Set(["PostToolUse"])],
]);

// apply_patch envelope -> host paths of add/update/delete files and move destinations. Sentinels required.
// Only envelope headers count: hunk lines start with ' ', '+' or '-'. Move to counts only directly after Update File.
function patchFiles(command: unknown, base: string): string[] {
  if (typeof command !== "string") return [];
  const lines = command.split("\n").map((l) => l.replace(/\r$/, ""));
  let first = 0;
  while (first < lines.length && lines[first]!.trim() === "") first++;
  let last = lines.length - 1;
  while (last >= 0 && lines[last]!.trim() === "") last--;
  if (first > last || lines[first]!.trim() !== "*** Begin Patch" || lines[last]!.trim() !== "*** End Patch") return [];
  const paths = new Set<string>();
  let movable = false;
  for (const line of lines.slice(first + 1, last)) {
    const header = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (header) {
      paths.add(header[1]!.trim());
      movable = line.startsWith("*** Update File:");
    } else {
      if (move && movable) paths.add(move[1]!.trim());
      movable = false;
    }
  }
  const files = new Set<string>();
  for (const p of paths) {
    const f = resolveIn(base, p);
    if (f !== undefined) files.add(f);
  }
  return [...files];
}

// Host paths this call edits (apply_patch on Pre/PostToolUse) or literally reads (Bash on PostToolUse); [] for any other tool/event pair.
function touchedPaths(p: CodexHookInput): string[] {
  const name = p.tool_name ?? "";
  const allowed = PATH_EVENTS.get(name);
  if (allowed === undefined || !p.hook_event_name || !allowed.has(p.hook_event_name)) return [];
  if (name === "apply_patch" && p.tool_target_is_remote === true) return []; // remote target: the local file of that path is not the edited one
  const cwd = usableCwd(p.cwd);
  if (cwd === undefined) return [];
  const input = (p.tool_input ?? {}) as { command?: unknown; workdir?: unknown };
  const base = input.workdir == null ? cwd : resolveIn(cwd, input.workdir);
  if (base === undefined) return [];
  return name === "apply_patch" ? patchFiles(input.command, base) : shellFiles(input.command, base);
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
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : (TOOL_KIND.get(p.tool_name) ?? null), input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null, paths: touchedPaths(p) } : null,
    subagent: null,
    stopActive: Boolean(p.stop_hook_active),
    lastAssistantText: p.last_assistant_message ?? null,
    transcript: p.transcript_path == null ? null : codexTranscript(p.transcript_path, p.prompt),
    model: typeof p.model === "string" ? p.model : null,
  };
}

// SessionStart, UserPromptSubmit, PostToolUse additionalContext and Stop decision:block verified in C0 P3; systemMessage (notice) not tested in C0. PreToolUse deny: codex-rs/hooks/src/engine/output_parser.rs reads permissionDecision deny + a non-empty reason; allow / ask without updatedInput are refused there.
export function render(output: HookOutput): string {
  switch (output.kind) {
    case "text": return output.text;
    case "context": return JSON.stringify({ hookSpecificOutput: { hookEventName: output.event, additionalContext: output.text } });
    case "block": return JSON.stringify({ decision: "block", reason: output.reason });
    case "deny": return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: output.reason } });
    case "notice": return JSON.stringify({ systemMessage: output.message });
  }
}

/**
 * Merge child hook outputs (in hooks.json order) into one Codex output for `event`: contexts joined, any block blocks and any deny denies (reasons joined), notices joined.
 * Merged hookSpecificOutput always carries `event` (deferred SessionStart entries at first UserPromptSubmit emit hookEventName: UserPromptSubmit).
 */
export function merge(outputs: string[], event: HookEventName, _payload?: Record<string, unknown>): string {
  let blocked = false;
  const reasons: string[] = [];
  const denials: string[] = [];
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
      const { additionalContext: ctx, permissionDecision, permissionDecisionReason: why } = hso as Record<string, unknown>;
      if (permissionDecision === "deny" && typeof why === "string" && why) {
        denials.push(why);
        used = true;
      }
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
  if (contexts.length > 0 || denials.length > 0) {
    out.hookSpecificOutput = {
      hookEventName: event,
      ...(denials.length > 0 ? { permissionDecision: "deny", permissionDecisionReason: denials.join("\n\n") } : {}),
      ...(contexts.length > 0 ? { additionalContext: contexts.join("\n\n") } : {}),
    };
  }
  return JSON.stringify(out);
}

/**
 * Map a Codex hook event + payload to the core HookEventName(s) to run in order.
 * SessionStart(startup) is deferred because role is first known at the first UserPromptSubmit (rollout has no UserMessage yet): startup returns [], and that first UserPromptSubmit prepends a rewritten SessionStart(startup).
 * Unknown event names return null.
 */
export function eventOf(platformEvent: string, payload: Record<string, unknown>): readonly MappedHookEvent[] | null {
  if (!HOOK_EVENT_NAMES.includes(platformEvent as HookEventName)) return null;
  const event = platformEvent as HookEventName;
  const normalized = payload.hook_event_name == null ? { ...payload, hook_event_name: event } : payload;
  if (event === "SessionStart" && normalized.source === "startup") return [];
  if (event === "UserPromptSubmit") {
    const tp = normalized.transcript_path;
    if (typeof tp === "string" && tp && rolloutFirstPrompt(stripWinLongPrefix(tp)) === undefined) {
      return [
        { event: "SessionStart", payload: { ...normalized, hook_event_name: "SessionStart", source: "startup" } },
        { event: "UserPromptSubmit", payload: normalized },
      ];
    }
  }
  return [{ event, payload: normalized }];
}

/** True on Codex; non-interactive CLI env detection is unverified (C0 P5: no Codex CLI on host). */
export function replyIsRead(_env: NodeJS.ProcessEnv = process.env): boolean {
  return true;
}

/** Codex config dir: CODEX_HOME resolved, else ~/.codex. */
// quota_lib.CODEX_ACCT (tests/test_parity.py): one Codex account per CODEX_HOME, no account id -> the budget key quota_status and route use.
export const CODEX_ACCT = "codex";

export function sessionAccount(): { acct: string; cfg: string } {
  return { acct: CODEX_ACCT, cfg: path.basename(configDir()) };
}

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

// Whole messages of openai/codex codex-rs/protocol/src/error.rs: `UsageNotIncluded` (backend error `usage_not_included`), and `UnexpectedStatusError` with HTTP 402.
// Not here, each also covers a limit that resets: "Quota exceeded. ..." (`organization_usage_limit_exceeded` too), "Your workspace is out of credits. ..." (a full window with no credits left), "You’ve hit your usage limit. Upgrade to Plus ..." (the free plan's window).
const BILLING_ERRORS = [
  /^To use Codex with your ChatGPT plan, upgrade to Plus: https:\/\/chatgpt\.com\/explore\/plus\.?$/,
  /^unexpected status 402 Payment Required: /,
];

export const billingError = (error: string): boolean => BILLING_ERRORS.some((re) => re.test(error));

/** Codex reads no .agents rule file and its AGENTS.md path holds only the public ones: project rules arrive by SessionStart hook. */
export const projectRulesByHook = true;

// Compile-time check that this module satisfies DispatchedPlatform.
export const adapter: DispatchedPlatform = { projectRulesByHook, sandboxed, readEvent, eventOf, render, tools, sessionEnv, merge, replyIsRead, configDir, ruleFiles, transcriptAt, billingError, sessionAccount };
