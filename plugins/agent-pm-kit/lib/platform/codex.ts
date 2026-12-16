// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { home } from "../paths.ts";
import { codexTranscript, rolloutFirstPrompt, stripWinLongPrefix } from "./codex-transcript.ts";
import type { DispatchedPlatform, HookEvent, HookEventName, HookOutput, ToolKind, Transcript } from "./types.ts";

// C0 measured T3 MCP prefix `mcp__t3_code_direct__` on delegate_task; cancel/pending/send names follow that prefix (not individually probed in C0).
// dispatch-native is empty (S2 K2 decision 3). read = Bash: its literal reads reach the notes hook as read paths (touchedPaths); without it hook-run drops the Claude Read group.
export const tools: Readonly<Record<ToolKind, readonly string[]>> = {
  "dispatch-native": [],
  "dispatch-t3": ["mcp__t3_code_direct__delegate_task"],
  "cancel-t3": ["mcp__t3_code_direct__task_cancel"],
  "pending-t3": ["mcp__t3_code_direct__t3_pending_request"],
  "send-t3": ["mcp__t3_code_direct__t3_thread_send"],
  read: ["Bash"],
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

// Notes-context paths (ported from rule-sync's Codex notes adapter; the cases are kept in tests/test_platform_codex.mjs).
// Event pairing: apply_patch edits before the change (PreToolUse); Bash reads after its output (PostToolUse).
const PATH_EVENT = new Map<string, string>([["apply_patch", "PreToolUse"], ["Bash", "PostToolUse"]]);
const UNSAFE = /[$`|&;<>(){}*?[\]~#]/; // expansion, redirect, pipe, compound, glob, brace, comment
const WIN = process.platform === "win32";

// Payload path -> path this host opens; undefined for non-strings, WSL-only and drive-relative paths.
// On Windows /mnt/<drive>/ maps to the drive; other rooted paths (no drive) are WSL-only.
function hostPath(p: unknown): string | undefined {
  if (typeof p !== "string" || p === "" || p.includes("\0")) return undefined;
  if (!WIN) return p;
  const m = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(p);
  if (m) return `${m[1]!.toUpperCase()}:\\${(m[2] ?? "").replace(/\//g, "\\")}`;
  if (/^[\\/]/.test(p) && !/^[\\/]{2}[^\\/]/.test(p)) return undefined; // rooted without drive; UNC passes
  if (/^[A-Za-z]:(?![\\/])/.test(p)) return undefined; // drive-relative
  return p;
}

function resolveIn(base: string, p: unknown): string | undefined {
  const h = hostPath(p);
  return h === undefined ? undefined : path.resolve(base, h); // an absolute p ignores base
}

// cwd must be an absolute host path; anything else disables the paths.
function usableCwd(p: unknown): string | undefined {
  const h = hostPath(p);
  return h !== undefined && path.isAbsolute(h) ? h : undefined;
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

// One literal command -> words, or undefined. Quotes group spaces; a quoted word stands alone (no concatenation);
// double quotes do not expand; backslash is a path separator, so an escaped space is refused.
function words(s: string): string[] | undefined {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === " " || s[i] === "\t") {
      i++;
      continue;
    }
    let w = "";
    if (s[i] === "'" || s[i] === '"') {
      const end = s.indexOf(s[i]!, i + 1);
      if (end < 0) return undefined;
      const body = s.slice(i + 1, end);
      if (s[i] === '"' && /[$`]/.test(body)) return undefined;
      w = body;
      i = end + 1;
      if (i < s.length && s[i] !== " " && s[i] !== "\t") return undefined; // concatenation
    } else {
      while (i < s.length && s[i] !== " " && s[i] !== "\t") {
        const c = s[i]!;
        if (c === "'" || c === '"' || UNSAFE.test(c)) return undefined;
        if (c === "@" && w === "") return undefined; // splat / array
        if (c === "\\" && /[ \t]/.test(s[i + 1] ?? "")) return undefined;
        w += c;
        i++;
      }
    }
    out.push(w);
  }
  return out;
}

// Get-Content [-LiteralPath] FILE... ; the flag is case-insensitive and given once.
function getContent(args: string[]): string[] | undefined {
  let flag = false;
  const ops: string[] = [];
  for (const a of args) {
    if (/^-literalpath$/i.test(a)) {
      if (flag) return undefined;
      flag = true;
    } else if (a.startsWith("-")) {
      return undefined;
    } else {
      ops.push(a);
    }
  }
  return ops;
}

// cat [--] FILE...
function cat(args: string[]): string[] | undefined {
  if (args[0] === "--") return args.slice(1);
  return args.some((a) => a.startsWith("-")) ? undefined : args;
}

// sed -n N[,M]p FILE... ; numeric print ranges only.
function sed(args: string[]): string[] | undefined {
  if (args[0] !== "-n" || !/^\d+(,\d+)?p$/.test(args[1] ?? "")) return undefined;
  const rest = args.slice(2);
  return rest.some((a) => a.startsWith("-")) ? undefined : rest;
}

// rg [-n] [--] PATTERN FILE... ; the first positional is the pattern, never a file.
function rg(args: string[]): string[] | undefined {
  let i = args[0] === "-n" ? 1 : 0;
  if (args[i] === "--") i++;
  else if (args[i]?.startsWith("-")) return undefined;
  const rest = args.slice(i + 1);
  return rest.some((a) => a.startsWith("-")) ? undefined : rest;
}

const SHELL = new Map<string, (args: string[]) => string[] | undefined>([
  ["get-content", getContent],
  ["cat", cat],
  ["sed", sed],
  ["rg", rg],
]);

// Literal shell read -> host file paths. Explicit operands only; directories and missing files drop out.
function shellFiles(command: unknown, base: string): string[] {
  if (typeof command !== "string" || /[\r\n]/.test(command)) return [];
  const w = words(command);
  if (!w?.length) return [];
  const ops = SHELL.get(w[0]!.toLowerCase())?.(w.slice(1));
  if (!ops) return [];
  const files = new Set<string>();
  for (const op of ops) {
    const f = resolveIn(base, op);
    if (f !== undefined && isFile(f)) files.add(f);
  }
  return [...files];
}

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

// Host paths this call edits (apply_patch) or literally reads (Bash) on its PATH_EVENT; [] for any other tool/event pair.
function touchedPaths(p: CodexHookInput): string[] {
  const name = p.tool_name ?? "";
  const want = PATH_EVENT.get(name);
  if (want === undefined || want !== p.hook_event_name) return [];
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
export function merge(outputs: string[], event: HookEventName): string {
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

/** Codex reads no .agents rule file and its AGENTS.md path holds only the public ones: project rules arrive by SessionStart hook. */
export const projectRulesByHook = true;

// Compile-time check that this module satisfies DispatchedPlatform.
export const adapter: DispatchedPlatform = { deferStartup, projectRulesByHook, readEvent, render, tools, merge, startPayload, replyIsRead, configDir, ruleFiles, transcriptAt };
