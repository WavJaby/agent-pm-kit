// SPDX-License-Identifier: MIT
// Codex JSONL rollout reader (adapter implementation of Transcript; C1 subset, C5 adds message/tool methods).
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { lookupCall } from "../brief.ts";
import { linesBackward } from "../lines-backward.ts";
import { stripSenderHeader } from "../sticky.ts";
import { distinctCompletions, relayCompletions, textParts, textReason } from "./claude-transcript.ts";
import { WORKER_RUN_START, resolveIn, resolveWritePath, shellWrites, usableCwd } from "./shell-reads.ts";
import toolNames from "./tools.json" with { type: "json" };
import type { CompactState, Completion, HookEvent, ManagerMessage, Notice, OwnEditCall, OwnEdits, ToolKind, Transcript } from "./types.ts";

const CODEX_TOOL_KIND = new Map<string, ToolKind>((Object.entries(toolNames.codex) as [ToolKind, readonly string[]][]).flatMap(([kind, names]) => names.map((name): [string, ToolKind] => [name, kind])));

type RolloutRecord = Record<string, any>;

const CHUNK_BYTES = 1 << 16; // I/O chunk for forward firstPrompt scan; no effect on result
const TAIL_BYTES = 4 << 20; // tail window for compactState; same bound as claude-transcript.ts

/** Strip Windows verbatim path prefix `\\?\` when Codex delivers it on transcript_path (C0 UPS probe row 2). */
export function stripWinLongPrefix(ref: string): string {
  return ref.startsWith("\\\\?\\") ? ref.slice(4) : ref;
}

/** Last 8 hex of the rollout's UUIDv7 session id (first 8 are time bits and collide; MESSAGE_KEY keeps 8 chars). */
export function codexSessionKey(ref: string): string {
  return basename(stripWinLongPrefix(ref).replaceAll("\\", "/"), ".jsonl").slice(-8);
}

/** Extract text from a Codex rollout item `content` field (string or array of `{text}` blocks). */
function itemText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
    .filter(Boolean)
    .join("\n");
}

/** First `event_msg/item_completed` `UserMessage` in a Codex rollout, T3 sender line stripped; undefined when none or missing file. */
export function rolloutFirstPrompt(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  const clean = stripWinLongPrefix(path);
  let fd: number;
  try {
    fd = openSync(clean, "r");
  } catch {
    return undefined;
  } // startup: rollout may not exist yet
  try {
    const buf = Buffer.alloc(CHUNK_BYTES);
    const dec = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      rest += n ? dec.write(buf.subarray(0, n)) : "\n";
      const lines = rest.split("\n");
      rest = lines.pop() as string;
      for (const l of lines) {
        if (!l.includes('"UserMessage"')) continue;
        let o: RolloutRecord;
        try {
          o = JSON.parse(l);
        } catch {
          continue;
        }
        if (o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "UserMessage") {
          const text = stripSenderHeader(itemText(o.payload.item.content)).trim();
          if (text) return text;
        }
      }
      if (!n) return undefined;
    }
  } finally {
    closeSync(fd);
  }
}

/** Last assistant text in a Codex rollout (`event_msg/task_complete.last_agent_message` or `event_msg/item_completed` `AgentMessage`), or undefined. */
export function lastAssistantText(path: string): string | undefined {
  const clean = stripWinLongPrefix(path);
  let text: string;
  try {
    text = readFileSync(clean, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"task_complete"') && !line.includes('"AgentMessage"')) continue;
    let o: RolloutRecord;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o?.type === "event_msg" && o?.payload?.type === "task_complete" && typeof o.payload.last_agent_message === "string") {
      const t = o.payload.last_agent_message.trim();
      if (t) return t;
    }
    if (o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "AgentMessage") {
      const t = itemText(o.payload.item.content).trim();
      if (t) return t;
    }
  }
  return undefined;
}

function tailLines(path: string): string[] {
  let size: number;
  try {
    size = statSync(path).size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const len = Math.min(size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8").split("\n");
}

const parseLine = (line: string): RolloutRecord | null => {
  try {
    return JSON.parse(line) as RolloutRecord;
  } catch {
    return null;
  }
};

/** A compaction record: `compacted`, or an `item_completed` `ContextCompaction`. */
export const isCompaction = (o: RolloutRecord | null): boolean => o?.type === "compacted" || (o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "ContextCompaction");

/**
 * Scan rollout tail for the last compaction boundary (`compacted` record or `event_msg/item_completed` `ContextCompaction`).
 * Live compaction and queued `/compact` via MCP rollout records are unverified (C0 P1 did not reach compaction).
 */
export function compactState(path: string, _thread: string): CompactState {
  const lines = tailLines(stripWinLongPrefix(path));
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"compacted"') && !line.includes('"ContextCompaction"')) continue;
    const o = parseLine(line);
    if (o && isCompaction(o)) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1000 } };
  }
  return { queued: false, boundary: null };
}

/** Each UserMessage item of a rollout with its record and text: the input records of a Codex session. Whole-file read, as claude-transcript's inputRecords. */
function* userMessages(path: string): Generator<{ o: RolloutRecord; item: RolloutRecord; text: string }> {
  let lines: string[];
  try {
    lines = readFileSync(path, "utf8").split("\n");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  for (const l of lines) {
    if (!l.includes('"UserMessage"')) continue;
    const o = parseLine(l);
    if (o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "UserMessage") yield { o, item: o.payload.item, text: itemText(o.payload.item.content) };
  }
}

/**
 * Manager messages of a rollout in order, timestamp >= sinceTs: [{key, ts, text, raw, parts, promptId, steer: false}] as claude-transcript managerMessages.
 * A message = a UserMessage item the shared textReason does not reject (T3 sender header, T3-injected text). key = rollout last 8 hex + item id last 8 hex (UUIDv7 tail; an id without 8 hex tail is skipped); promptId = the payload turn_id.
 * No answers (no AskUserQuestion in Codex) and no steer (no queued_command seen in C0).
 */
export function managerMessages(path: string, sinceTs?: string): ManagerMessage[] {
  const session = codexSessionKey(path);
  const out: ManagerMessage[] = [];
  for (const { o, item, text } of userMessages(path)) {
    const id = item.id;
    const tail = typeof id === "string" ? id.slice(-8) : "";
    if (!/^[0-9a-f]{8}$/.test(tail) || (sinceTs && o.timestamp && o.timestamp < sinceTs) || textReason(text)) continue;
    const parts = textParts(text);
    const turnId = o.payload?.turn_id;
    out.push({ key: `${session}.${tail}`, ts: o.timestamp, text: parts.text, raw: text.trim(), parts, ...(typeof turnId === "string" ? { promptId: turnId } : {}), steer: false });
  }
  return out;
}

/**
 * The manager message a UserPromptSubmit announces: the UserMessage of its turn (promptId = turn_id) with the prompt's text, else undefined.
 * C0 P1: UserPromptSubmit runs before the item is written, so the first prompt of a turn has no hint; the Stop gate names its key (blocks once).
 */
export function promptMessage(path: string, sinceTs: string | undefined, prompt: HookEvent["prompt"]): ManagerMessage | undefined {
  if (typeof prompt?.id !== "string") return undefined;
  const text = (prompt.text ?? "").trim();
  return managerMessages(path, sinceTs).findLast((m) => m.promptId === prompt.id && m.raw === text);
}

/** Worker completions the rollout received: the T3 relays of its UserMessages, as claude-transcript completions. */
export const completions = (path: string): Completion[] => distinctCompletions([...userMessages(path)].flatMap(({ text }) => relayCompletions(text)));

/**
 * Time (ms) of the rollout's tool-call record (function_call or custom_tool_call) whose call_id = useId: when the call started. null: not found.
 * The hook's tool_use_id is taken as this call_id (C0 P2 names the key; equality with call_id not yet seen: verify in C8).
 */
export function toolUseTime(path: string, useId: string | null | undefined): number | null {
  if (!useId) return null;
  let lines: string[];
  try {
    lines = readFileSync(path, "utf8").split("\n");
  } catch {
    return null;
  }
  for (const l of lines) {
    if (!l.includes(useId)) continue;
    const o = parseLine(l);
    const p = o?.payload;
    if (o?.type === "response_item" && (p?.type === "function_call" || p?.type === "custom_tool_call") && p.call_id === useId) return Date.parse(o.timestamp) || null;
  }
  return null;
}

// apply_patch envelope -> host paths of add/update/delete files and move destinations. Sentinels required.
// Only envelope headers count: hunk lines start with ' ', '+' or '-'. Move to counts only directly after Update File.
export function patchFiles(command: unknown, base: string): string[] {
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

function parseJsonObject(raw: unknown): Record<string, any> | undefined {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, any>;
  if (typeof raw !== "string") return undefined;
  try {
    const o = JSON.parse(raw);
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

/** First `session_meta` or `turn_context` `cwd` at the head of a rollout, or undefined. */
function rolloutSessionCwd(path: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return undefined;
  }
  try {
    const buf = Buffer.alloc(CHUNK_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    for (const l of buf.subarray(0, n).toString("utf8").split("\n")) {
      if (!l.includes('"cwd"')) continue;
      const o = parseLine(l);
      if ((o?.type === "session_meta" || o?.type === "turn_context") && typeof o.payload?.cwd === "string") return o.payload.cwd;
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

type PendingCodexEdit = { type: "patch" | "shell"; cmd: unknown; workdir?: unknown; cwd?: string };

function resolveCodexEdits(entries: PendingCodexEdit[], path: string, fallbackCwd?: string): OwnEditCall[] {
  if (!entries.length) return [];
  const defaultCwd = entries.some((e) => e.cwd === undefined) ? (fallbackCwd ?? rolloutSessionCwd(path)) : undefined;
  const calls: OwnEditCall[] = [];
  for (const e of entries) {
    const baseCwd = usableCwd(e.cwd ?? defaultCwd);
    const base = e.workdir == null ? baseCwd : resolveWritePath(baseCwd, e.workdir);
    const paths = e.type === "patch" ? (base !== undefined ? patchFiles(e.cmd, base) : []) : shellWrites(e.cmd, base);
    if (paths.length) calls.push({ paths });
  }
  return calls;
}

/** Own edit calls (apply_patch and shell writes) since the last Manager message or worker dispatch, newest first. */
export function ownEdits(path: string, fallbackCwd?: string): OwnEdits {
  const clean = stripWinLongPrefix(path);
  const session = codexSessionKey(clean);
  const entries: PendingCodexEdit[] = [];
  const seen = new Set<string>();
  try {
    for (const { line } of linesBackward(clean)) {
      if (!line.includes('"response_item"') && !line.includes('"UserMessage"') && !line.includes('"turn_context"')) continue;
      const o = parseLine(line);
      if (!o) continue;
      if (o.type === "turn_context" && typeof o.payload?.cwd === "string") {
        for (const e of entries) if (e.cwd === undefined) e.cwd = o.payload.cwd;
        continue;
      }
      if (o.type === "event_msg" && o.payload?.type === "item_completed" && o.payload?.item?.type === "UserMessage") {
        const text = itemText(o.payload.item.content);
        if (text.trim() && !textReason(text)) {
          const id = o.payload.item.id;
          const tail = typeof id === "string" ? id.slice(-8) : "";
          const key = /^[0-9a-f]{8}$/.test(tail) ? `${session}.${tail}` : String(id ?? o.payload.turn_id ?? o.timestamp ?? "msg");
          return { since: `msg:${key}`, calls: resolveCodexEdits(entries, clean, fallbackCwd) };
        }
        continue;
      }
      if (o.type !== "response_item") continue;
      const p = o.payload;
      if (p?.type !== "custom_tool_call" && p?.type !== "function_call") continue;
      if (typeof p.call_id === "string") {
        if (seen.has(p.call_id)) continue;
        seen.add(p.call_id);
      }
      const name = typeof p.name === "string" ? p.name : "";
      const kind = CODEX_TOOL_KIND.get(name) ?? null;
      const args = p.type === "function_call" ? parseJsonObject(p.arguments) : parseJsonObject(p.input);
      const dispatchKey = typeof p.call_id === "string" ? p.call_id : String(o.timestamp ?? "call");
      if (kind === "dispatch-t3" || kind === "dispatch-native") {
        if (!lookupCall({ tool: { name, kind, input: args, response: null, useId: typeof p.call_id === "string" ? p.call_id : null } })) {
          return { since: `dispatch:${dispatchKey}`, calls: resolveCodexEdits(entries, clean, fallbackCwd) };
        }
        continue;
      }
      if (kind === "edit") {
        const cmd = p.type === "custom_tool_call" ? (typeof p.input === "string" ? p.input : args?.command) : args?.command;
        entries.push({ type: "patch", cmd, workdir: args?.workdir });
        continue;
      }
      if (name === "Bash" || name === "shell_command" || name === "exec_command") {
        const cmd = String(args?.command ?? args?.cmd ?? "");
        if (WORKER_RUN_START.test(cmd)) return { since: `dispatch:${dispatchKey}`, calls: resolveCodexEdits(entries, clean, fallbackCwd) };
        entries.push({ type: "shell", cmd, workdir: args?.workdir });
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { since: null, calls: [] };
    throw e;
  }
  return { since: null, calls: resolveCodexEdits(entries, clean, fallbackCwd) };
}

/** Codex Transcript handle for one rollout path. fallbackPrompt = current UserPromptSubmit prompt when rollout holds no UserMessage yet (C0 P1). */
export function codexTranscript(ref: string, fallbackPrompt?: string): Transcript {
  const cleanRef = stripWinLongPrefix(ref);
  return {
    ref: cleanRef,
    sessionKey: codexSessionKey(cleanRef),
    firstPrompt: () => {
      const fromFile = rolloutFirstPrompt(cleanRef);
      if (fromFile !== undefined) return fromFile;
      if (fallbackPrompt === undefined) return undefined;
      const stripped = stripSenderHeader(fallbackPrompt).trim();
      return stripped || undefined;
    },
    managerMessages: (sinceTs?: string) => managerMessages(cleanRef, sinceTs),
    automatedNotices: (): Notice[] => [], // no task-notification origin in a rollout (none seen in C0)
    promptMessage: (sinceTs: string | undefined, prompt: HookEvent["prompt"]) => promptMessage(cleanRef, sinceTs, prompt),
    completions: () => completions(cleanRef),
    toolUseTime: (useId: string | null | undefined) => toolUseTime(cleanRef, useId),
    lastAssistantText: () => lastAssistantText(cleanRef),
    compactState: (thread: string) => compactState(cleanRef, thread),
    ownEdits: (cwd?: string) => ownEdits(cleanRef, cwd),
  };
}
