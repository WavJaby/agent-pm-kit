// SPDX-License-Identifier: MIT
// Antigravity JSONL transcript reader (adapter implementation of Transcript).
import { closeSync, createReadStream, existsSync, openSync, readFileSync, readSync } from "node:fs";
import path, { basename } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { home } from "../paths.ts";
import { stripSenderHeader } from "../sticky.ts";
import { relayCompletion, textParts, textReason } from "./claude-transcript.ts";
import { stripWinLongPrefix } from "./codex-transcript.ts";
import type { CompactState, Completion, HookEvent, ManagerMessage, Notice, Transcript } from "./types.ts";

type TranscriptRecord = Record<string, unknown>;

const CHUNK_BYTES = 1 << 16; // I/O chunk for forward firstPrompt scan; no effect on result
const T3_CLOSE = "</t3_code_instructions>";
const USER_OPEN = "<user_request>";
const USER_CLOSE = "</user_request>";

/** Strip Antigravity's outer `<USER_REQUEST>` (with optional trailing `<ADDITIONAL_METADATA>`) and T3's `<t3_code_instructions>` / `<user_request>` envelope, keeping any leading T3 sender line. */
function unwrapT3(text: string): string {
  let s = text.trim();
  const outer = /^<USER_REQUEST>\r?\n?([\s\S]*)\r?\n?<\/USER_REQUEST>(?:\s*<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>)?$/.exec(s);
  if (outer) s = outer[1]!.trim();
  const t3End = s.indexOf(T3_CLOSE);
  const from = t3End >= 0 ? t3End + T3_CLOSE.length : 0;
  const open = s.indexOf(USER_OPEN, from);
  const close = open >= 0 ? s.lastIndexOf(USER_CLOSE) : -1;
  if (open >= 0 && close > open && (t3End >= 0 || s.slice(0, open).trim() === "")) {
    s = s.slice(open + USER_OPEN.length, close);
  }
  return s.trim();
}

/** Strip Antigravity's outer `<USER_REQUEST>`, T3's instruction/request wrapper, and the leading T3 sender line. Bare prompts pass through trimmed. */
export function stripT3Wrapper(text: string): string {
  return stripSenderHeader(unwrapT3(text)).trim();
}

/** First 8 chars of conversationId (UUIDv4; transcript basename is always transcript_full.jsonl). */
export function antigravitySessionKey(ref: string, conversationId?: string): string {
  if (conversationId) return conversationId.slice(0, 8);
  const norm = stripWinLongPrefix(ref).replaceAll("\\", "/");
  const m = /\/brain\/([^/]+)\/\.system_generated\/logs\/[^/]+$/.exec(norm);
  return (m ? m[1]! : basename(norm, ".jsonl")).slice(0, 8);
}

/** Headless CLI transcript path for an Antigravity conversation under `<homeDir>/.gemini/antigravity-cli/brain/`. */
export function cliTranscriptPath(session: string, homeDir: string = home()): string {
  return path.join(homeDir, ".gemini", "antigravity-cli", "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
}

function decodeArg(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** Commands `agy` ran with `BypassSandbox: true` at or after `started` (ISO string; `created_at` has whole seconds). null = no transcript. */
export async function escalationsSince(file: string, started: string): Promise<string[] | null> {
  const clean = stripWinLongPrefix(file);
  if (!existsSync(clean)) return null;
  const startedS = Math.floor(Date.parse(started) / 1000);
  const escalations: string[] = [];
  const lines = createInterface({ input: createReadStream(clean), crlfDelay: Infinity });
  for await (const line of lines) {
    let row: TranscriptRecord;
    try { row = JSON.parse(line) as TranscriptRecord; } catch { continue; }
    if (Date.parse(String(row?.created_at)) / 1000 < startedS || !Array.isArray(row?.tool_calls)) continue;
    for (const call of row.tool_calls as Array<{ name?: string; args?: Record<string, unknown> }>) {
      if (call?.name !== "run_command" || decodeArg(call.args?.BypassSandbox) !== true) continue;
      escalations.push(String(decodeArg(call.args?.CommandLine) ?? JSON.stringify(call.args)));
    }
  }
  return escalations;
}

/** First `USER_INPUT` record in an Antigravity transcript, T3 wrapper and sender line stripped; undefined when none or missing. */
export function firstPrompt(file: string | null | undefined): string | undefined {
  if (!file) return undefined;
  const clean = stripWinLongPrefix(file);
  let fd: number;
  try { fd = openSync(clean, "r"); } catch { return undefined; } // startup: transcript may not exist yet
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
        if (!l.includes('"USER_INPUT"')) continue;
        let o: TranscriptRecord;
        try { o = JSON.parse(l) as TranscriptRecord; } catch { continue; }
        if (o?.type === "USER_INPUT" && typeof o.content === "string") {
          const text = stripT3Wrapper(o.content);
          if (text) return text;
        }
      }
      if (!n) return undefined;
    }
  } finally { closeSync(fd); }
}

function readLinesOrNull(file: string): string[] | null {
  const clean = stripWinLongPrefix(file);
  try { return readFileSync(clean, "utf8").split("\n"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
}

/** Last non-empty `PLANNER_RESPONSE.content` in an Antigravity transcript, or undefined. */
export function lastAssistantText(file: string): string | undefined {
  const lines = readLinesOrNull(file);
  if (!lines) return undefined;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"PLANNER_RESPONSE"')) continue;
    let o: TranscriptRecord;
    try { o = JSON.parse(line) as TranscriptRecord; } catch { continue; }
    if (o?.type === "PLANNER_RESPONSE" && typeof o.content === "string") {
      const t = o.content.trim();
      if (t) return t;
    }
  }
  return undefined;
}

/** Prompt token count (`input_tokens + cache_read_tokens`) of the last `PLANNER_RESPONSE` carrying token counts, or null. Python twin: `skills/delegation-orchestrator/scripts/context_usage.py#antigravity_measure` reads the same keys. */
export function contextTokens(file: string): number | null {
  const lines = readLinesOrNull(file);
  if (!lines) return null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"PLANNER_RESPONSE"')) continue;
    let o: TranscriptRecord;
    try { o = JSON.parse(line) as TranscriptRecord; } catch { continue; }
    if (o?.type !== "PLANNER_RESPONSE") continue;
    const hasIn = typeof o.input_tokens === "number";
    const hasCache = typeof o.cache_read_tokens === "number";
    if (hasIn || hasCache) return (hasIn ? (o.input_tokens as number) : 0) + (hasCache ? (o.cache_read_tokens as number) : 0);
  }
  return null;
}

function stepHex(stepIndex: unknown): string | null {
  if (typeof stepIndex !== "number" || !Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex > 0xffffffff) return null;
  return stepIndex.toString(16).padStart(8, "0");
}

/** Each `USER_INPUT` record in an Antigravity transcript with its T3-unwrapped body (leading sender line kept for classification). */
function* userInputs(file: string): Generator<{ o: TranscriptRecord; inner: string }> {
  const lines = readLinesOrNull(file);
  if (!lines) return;
  for (const line of lines) {
    if (!line.includes('"USER_INPUT"')) continue;
    let o: TranscriptRecord;
    try { o = JSON.parse(line) as TranscriptRecord; } catch { continue; }
    if (o?.type === "USER_INPUT" && typeof o.content === "string") yield { o, inner: unwrapT3(o.content) };
  }
}

/**
 * Manager messages of an Antigravity transcript in order, timestamp >= sinceTs: [{key, ts, text, raw, parts, steer: false}].
 * key = session first 8 + 8-hex zero-padded `step_index` (`USER_INPUT` has no per-message UUID; `step_index` is unique per step).
 * Messages carrying a T3 agent sender line, T3-injected text, or local commands are excluded by shared `textReason`.
 */
export function managerMessages(file: string, sinceTs?: string, conversationId?: string): ManagerMessage[] {
  const session = antigravitySessionKey(file, conversationId);
  const out: ManagerMessage[] = [];
  for (const { o, inner } of userInputs(file)) {
    const tail = stepHex(o.step_index);
    const ts = typeof o.created_at === "string" ? o.created_at : undefined;
    if (!tail || !inner || (sinceTs && ts && ts < sinceTs) || textReason(inner)) continue;
    const parts = textParts(inner);
    out.push({ key: `${session}.${tail}`, ts, text: parts.text, raw: inner, parts, steer: false });
  }
  return out;
}

function parseRelay(inner: string): Completion | null {
  const body = stripSenderHeader(inner).trim();
  if (!body.startsWith("Delegated task ")) return null;
  const { id, status, consult } = relayCompletion(body);
  return id && status ? (consult ? { id, status, consult } : { id, status }) : null;
}

/**
 * Automated notices of an Antigravity transcript: [{key, ts}] for each `USER_INPUT` whose T3 sender line names an agent or whose unwrapped body is a T3 completion relay (`relayCompletion`; excluded from `managerMessages`).
 * key = as `managerMessages` (session 8 + 8-hex `step_index`).
 */
export function automatedNotices(file: string, conversationId?: string): Notice[] {
  const session = antigravitySessionKey(file, conversationId);
  const out: Notice[] = [];
  for (const { o, inner } of userInputs(file)) {
    const tail = stepHex(o.step_index);
    if (!tail || (stripSenderHeader(inner) === inner && !parseRelay(inner))) continue;
    out.push({ key: `${session}.${tail}`, ts: typeof o.created_at === "string" ? o.created_at : undefined });
  }
  return out;
}

/**
 * The manager message a PreInvocation (`invocationNum: 0`) announces: matched by stripped text against `managerMessages` (the new `USER_INPUT` is already written at PreInvocation 0).
 * If the transcript's latest `USER_INPUT` is a non-manager record (e.g. an agent relay) whose stripped body equals `prompt.text`, return undefined rather than matching an older manager message with the same text.
 */
export function promptMessage(file: string, sinceTs: string | undefined, prompt: HookEvent["prompt"], conversationId?: string): ManagerMessage | undefined {
  const rawPrompt = prompt?.text;
  if (typeof rawPrompt !== "string") return undefined;
  const innerPrompt = unwrapT3(rawPrompt);
  if (!innerPrompt || textReason(innerPrompt)) return undefined;
  const text = stripSenderHeader(innerPrompt).trim();
  let lastInner: string | undefined;
  for (const { inner } of userInputs(file)) lastInner = inner;
  if (lastInner !== undefined && textReason(lastInner) && stripSenderHeader(lastInner).trim() === text) return undefined;
  return managerMessages(file, sinceTs, conversationId).findLast((m) => m.raw === text);
}

/** Worker completions the transcript received: T3 relays (`Delegated task ...` `USER_INPUT`) as claude-transcript completions, one per (id, status, consult); unparsed relays skipped. */
export function completions(file: string): Completion[] {
  const out: Completion[] = [];
  const seen = new Set<string>();
  for (const { inner } of userInputs(file)) {
    const c = parseRelay(inner);
    if (!c || seen.has(`${c.id} ${c.status} ${c.consult}`)) continue;
    seen.add(`${c.id} ${c.status} ${c.consult}`);
    out.push(c);
  }
  return out;
}

/** Time (ms) of the `PLANNER_RESPONSE` whose `tool_calls` entry carries `id === useId` (or `call_id === useId`), else null (`PLANNER_RESPONSE.tool_calls` currently records `{name, args}` without an id). */
export function toolUseTime(file: string, useId: string | null | undefined): number | null {
  if (!useId) return null;
  const lines = readLinesOrNull(file);
  if (!lines) return null;
  for (const line of lines) {
    if (!line.includes(useId) || !line.includes('"PLANNER_RESPONSE"')) continue;
    let o: TranscriptRecord;
    try { o = JSON.parse(line) as TranscriptRecord; } catch { continue; }
    if (o?.type !== "PLANNER_RESPONSE" || !Array.isArray(o.tool_calls)) continue;
    if ((o.tool_calls as Array<{ id?: unknown; call_id?: unknown }>).some((c) => c?.id === useId || c?.call_id === useId)) {
      return Date.parse(String(o.created_at)) || null;
    }
  }
  return null;
}

/** No compaction or truncation boundary has been observed in Antigravity transcripts, so report none and do not re-inject. */
export function compactState(_file: string, _thread: string): CompactState {
  return { queued: false, boundary: null };
}

/** Antigravity Transcript handle for one transcript path. fallbackPrompt = current `lastUserInput` before the transcript holds a `USER_INPUT`. */
export function antigravityTranscript(ref: string, fallbackPrompt?: string, conversationId?: string): Transcript {
  const cleanRef = stripWinLongPrefix(ref);
  return {
    ref: cleanRef,
    sessionKey: antigravitySessionKey(cleanRef, conversationId),
    firstPrompt: () => {
      const fromFile = firstPrompt(cleanRef);
      if (fromFile !== undefined) return fromFile;
      if (fallbackPrompt === undefined) return undefined;
      return stripT3Wrapper(fallbackPrompt) || undefined;
    },
    managerMessages: (sinceTs?: string) => managerMessages(cleanRef, sinceTs, conversationId),
    automatedNotices: () => automatedNotices(cleanRef, conversationId),
    promptMessage: (sinceTs: string | undefined, prompt: HookEvent["prompt"]) => promptMessage(cleanRef, sinceTs, prompt, conversationId),
    completions: () => completions(cleanRef),
    toolUseTime: (useId: string | null | undefined) => toolUseTime(cleanRef, useId),
    lastAssistantText: () => lastAssistantText(cleanRef),
    compactState: (thread: string) => compactState(cleanRef, thread),
  };
}
