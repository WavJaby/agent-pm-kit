// SPDX-License-Identifier: MIT
// Codex JSONL rollout reader (adapter implementation of Transcript; C1 subset, C5 adds message/tool methods).
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { stripSenderHeader } from "../sticky.ts";
import { relayCompletion, textParts, textReason } from "./claude-transcript.ts";
import type { CompactState, Completion, HookEvent, ManagerMessage, Notice, Transcript } from "./types.ts";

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
  try { fd = openSync(clean, "r"); } catch { return undefined; } // startup: rollout may not exist yet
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
        try { o = JSON.parse(l); } catch { continue; }
        if (o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "UserMessage") {
          const text = stripSenderHeader(itemText(o.payload.item.content)).trim();
          if (text) return text;
        }
      }
      if (!n) return undefined;
    }
  } finally { closeSync(fd); }
}

/** Last assistant text in a Codex rollout (`event_msg/task_complete.last_agent_message` or `event_msg/item_completed` `AgentMessage`), or undefined. */
export function lastAssistantText(path: string): string | undefined {
  const clean = stripWinLongPrefix(path);
  let text: string;
  try { text = readFileSync(clean, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"task_complete"') && !line.includes('"AgentMessage"')) continue;
    let o: RolloutRecord;
    try { o = JSON.parse(line); } catch { continue; }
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
  try { size = statSync(path).size; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  const len = Math.min(size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  return buf.toString("utf8").split("\n");
}

const parseLine = (line: string): RolloutRecord | null => { try { return JSON.parse(line) as RolloutRecord; } catch { return null; } };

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
    const isBoundary = o?.type === "compacted" || (o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "ContextCompaction");
    if (isBoundary) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1000 } };
  }
  return { queued: false, boundary: null };
}

/** Each UserMessage item of a rollout with its record and text: the input records of a Codex session. Whole-file read, as claude-transcript's inputRecords. */
function* userMessages(path: string): Generator<{ o: RolloutRecord; item: RolloutRecord; text: string }> {
  let lines: string[];
  try { lines = readFileSync(path, "utf8").split("\n"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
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

/** Worker completions the rollout received: T3 relays (`Delegated task ...` UserMessage) as claude-transcript completions, one per (id, status, consult); a relay that does not parse is skipped. */
export function completions(path: string): Completion[] {
  const out: Completion[] = [];
  const seen = new Set<string>();
  for (const { text } of userMessages(path)) {
    if (!text.startsWith("Delegated task ")) continue;
    const { id, status, consult } = relayCompletion(text);
    if (!id || !status || seen.has(`${id} ${status} ${consult}`)) continue;
    seen.add(`${id} ${status} ${consult}`);
    out.push(consult ? { id, status, consult } : { id, status });
  }
  return out;
}

/**
 * Time (ms) of the rollout's tool-call record (function_call or custom_tool_call) whose call_id = useId: when the call started. null: not found.
 * The hook's tool_use_id is taken as this call_id (C0 P2 names the key; equality with call_id not yet seen: verify in C8).
 */
export function toolUseTime(path: string, useId: string | null | undefined): number | null {
  if (!useId) return null;
  let lines: string[];
  try { lines = readFileSync(path, "utf8").split("\n"); } catch { return null; }
  for (const l of lines) {
    if (!l.includes(useId)) continue;
    const o = parseLine(l);
    const p = o?.payload;
    if (o?.type === "response_item" && (p?.type === "function_call" || p?.type === "custom_tool_call") && p.call_id === useId) return Date.parse(o.timestamp) || null;
  }
  return null;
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
  };
}
