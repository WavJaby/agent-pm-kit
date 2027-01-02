// SPDX-License-Identifier: MIT
// Claude Code JSONL transcript reader (adapter implementation of Transcript).
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { lookupCall } from "../brief.ts";
import { linesBackward } from "../lines-backward.ts";
import { ATTACH_BOILERPLATE, T3_HEADER, T3_INJECTED, T3_OTHER_HEADER, citationParts, stripSenderHeader } from "../sticky.ts";
import { WORKER_RUN_START, resolveWritePath, shellWrites, usableCwd } from "./shell-reads.ts";
import toolNames from "./tools.json" with { type: "json" };
import type { CompactState, Completion, HookEvent, ManagerMessage, MessageParts, Notice, OwnEditCall, OwnEdits, ToolKind, Transcript } from "./types.ts";

const CLAUDE_TOOL_KIND = new Map<string, ToolKind>((Object.entries(toolNames.claude) as [ToolKind, readonly string[]][]).flatMap(([kind, names]) => names.map((name): [string, ToolKind] => [name, kind])));

type TranscriptRecord = Record<string, any>;
type Answer = { question: string; header: any; answer: string; notes?: string };

/** Text of a message content: a string as is, a block array as its text blocks joined by a space (image blocks add an empty part), anything else "". */
const contentText = (c: any): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => x?.text ?? "").join(" ") : "");

/** Text of a user record that is a prompt; undefined for tool results, meta records and harness tags. */
export function promptText(o: TranscriptRecord): string | undefined {
  if (o?.type !== "user" || o.isMeta) return undefined;
  const t = contentText(o.message?.content).trim();
  return t && !t.startsWith("<") ? t : undefined;
}

// The harness tool that puts options to the manager; its answer comes back as a tool_result in a `user` record.
const ASK_TOOL = "AskUserQuestion";
const isInput = (o: TranscriptRecord): boolean => o?.type === "user" || (o?.type === "attachment" && o.attachment?.type === "queued_command");
const asksQuestion = (o: TranscriptRecord): boolean => o?.type === "assistant" && Array.isArray(o.message?.content) && o.message.content.some((x: any) => x?.type === "tool_use" && x.name === ASK_TOOL);

/** The one record reader: input records (inputRecords) + assistant records holding an AskUserQuestion tool_use, in transcript order; a torn last line is skipped, a missing file yields nothing. */
function* transcriptRecords(path: string | null | undefined): Generator<TranscriptRecord> {
  let text: string;
  try {
    text = readFileSync(path as string, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  for (const l of text.split("\n")) {
    const o = lineRecord(l);
    if (o) yield o;
  }
}

/** The record of a line when transcriptRecords yields it, else undefined. */
function lineRecord(l: string): TranscriptRecord | undefined {
  if (!l.includes('"user"') && !l.includes('"queued_command"') && !l.includes(`"${ASK_TOOL}"`)) return undefined; // cheap filter before the parse: transcripts hold mostly assistant and tool records
  try {
    const o: TranscriptRecord = JSON.parse(l);
    return isInput(o) || asksQuestion(o) ? o : undefined;
  } catch {
    return undefined;
  }
}

const STOP_READ_CHUNK = 1 << 16; // I/O step, no effect on the result

/** Byte offset Stop may resume from: integer in [0, size], and a line start (0, EOF, or the byte after a newline). Else 0 = whole file. */
function stopStart(path: string, from: number, size: number): number {
  if (!Number.isInteger(from) || from < 0 || from > size) return 0;
  if (from === 0 || from === size) return from;
  const fd = openSync(path, "r");
  try {
    const b = Buffer.alloc(1);
    return readSync(fd, b, 0, 1, from - 1) === 1 && b[0] === 10 ? from : 0;
  } finally {
    closeSync(fd);
  }
}

/** Complete lines from byte `start` to EOF: `{line, start}` per line, and `next` = byte after the last complete line (a torn last line stays unread). */
function linesFrom(path: string, start: number): { lines: { line: string; start: number }[]; next: number } {
  const fd = openSync(path, "r");
  try {
    const chunk = Buffer.alloc(STOP_READ_CHUNK);
    let buf = Buffer.alloc(0),
      abs = start,
      readPos = start;
    const lines: { line: string; start: number }[] = [];
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, readPos);
      if (!n) break;
      readPos += n;
      buf = buf.length ? Buffer.concat([buf, chunk.subarray(0, n)]) : Buffer.from(chunk.subarray(0, n));
      for (;;) {
        const nl = buf.indexOf(10);
        if (nl < 0) break;
        lines.push({ line: buf.subarray(0, nl).toString("utf8"), start: abs });
        abs += nl + 1;
        buf = buf.subarray(nl + 1);
      }
    }
    return { lines, next: abs };
  } finally {
    closeSync(fd);
  }
}

/** AskUserQuestion tool_use ids on an assistant record. */
function askIds(o: TranscriptRecord): string[] {
  if (!asksQuestion(o)) return [];
  return o.message.content.filter((x: any) => x?.type === "tool_use" && x.name === ASK_TOOL && typeof x.id === "string").map((x: any) => x.id);
}

/** tool_use ids a user record answers (any tool_result: a decline closes the question too). */
function answeredIds(o: TranscriptRecord): string[] {
  if (o?.type !== "user" || !Array.isArray(o.message?.content)) return [];
  return o.message.content.filter((x: any) => x?.type === "tool_result" && typeof x.tool_use_id === "string").map((x: any) => x.tool_use_id);
}

/** Manager messages from byte `from` (0 or a stored Stop offset) and the offset the next Stop should use. Bad `from` -> whole file. An unanswered AskUserQuestion keeps `next` at that line so a later answer still sees the ask (`answersOf`). */
export function managerMessagesFrom(path: string | null | undefined, sinceTs: string | undefined, from: number): { messages: ManagerMessage[]; next: number } {
  if (!path) return { messages: [], next: 0 };
  let size: number;
  try {
    size = statSync(path).size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { messages: [], next: 0 };
    throw e;
  }
  const start = stopStart(path, from, size);
  const { lines, next: end } = linesFrom(path, start);
  const records: TranscriptRecord[] = [];
  const open = new Map<string, number>(); // unanswered AskUserQuestion id -> line start
  for (const { line, start: lineStart } of lines) {
    const o = lineRecord(line);
    if (!o) continue;
    records.push(o);
    for (const id of askIds(o)) open.set(id, lineStart);
    for (const id of answeredIds(o)) open.delete(id);
  }
  let next = end;
  for (const at of open.values()) if (at < next) next = at;
  return { messages: managerMessages(path, sinceTs, records), next };
}

/** transcriptRecords of promptId's turn, read from the file's end: everything after the newest record of another prompt, in transcript order. A turn's records are contiguous (4,969 turns of 8 transcripts, none resumed after another prompt), so nothing of it lies further back; a prompt not written yet costs the last block only. */
function turnRecords(path: string, promptId: string): TranscriptRecord[] {
  const out: TranscriptRecord[] = [];
  try {
    for (const { line } of linesBackward(path)) {
      const o = lineRecord(line);
      if (!o) continue;
      if (typeof o.promptId === "string" && o.promptId !== promptId) break;
      out.push(o);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  return out.reverse();
}

/** Records that carry text into the session, in transcript order: every `user` record and every `queued_command` attachment (a message absorbed mid-turn has no `user` record). */
export function* inputRecords(path: string | null | undefined): Generator<TranscriptRecord> {
  for (const o of transcriptRecords(path)) if (isInput(o)) yield o;
}

/** Text of an inputRecords record, untrimmed (promptText drops the records a reader of notifications needs). */
export const recordText = (o: TranscriptRecord): string => contentText(o.type === "user" ? o.message?.content : o.attachment?.prompt);

// Native `<task-notification>`: origin.kind marks it (on the record, or on the attachment when absorbed mid-turn); id = the launching Agent's agentId.
const NOTIFICATION_ID = /<task-id>([^<]+)<\/task-id>/;
const NOTIFICATION_STATUS = /<status>([^<]+)<\/status>/;
// T3 completion relay: this line, then the report. Workers that end together arrive in one message, relay after relay, a blank line between: a line inside a report counts only after a blank one.
// Two shapes, by T3 version; the title may hold quotes, brackets, parentheses.
const RELAY_LINE = /(?<=^|\n[ \t]*\r?\n)Delegated task [^\n]*:[ \t]*\r?(?=\n|$)/g;
// `Delegated task "<title>" [<status>] in child thread <childThreadId> (…<last 4 of the task id>):` (since 2026-12-21): no whole task id, so the thread is what it names.
const RELAY = /^Delegated task ".*" \[([^\]]+)\] in child thread (\S+)(?: \([^)]*\))?:$/;
// `Delegated task <taskId> (<title>) in child thread <childThreadId> [<status>]:` (before)
const RELAY_BY_TASK = /^Delegated task (\S+) \(.*\) in child thread \S+ \[([^\]]+)\]:$/;
// A worker's CONSULT: turn end (rules Worker, Consult / raise): the report's first non-empty line; a question, not a finished report.
const CONSULT_BODY = /^\s*CONSULT:/;

// Native failure: `<summary>Agent "<description>" failed: Agent terminated early due to an API error: <message></summary>`.
const NOTIFICATION_ERROR = /<summary>Agent ".*?" failed: (?:Agent terminated early due to an API error: )?([\s\S]*?)<\/summary>/;
// T3 composes a failed run's result as `[<model note>\n\n]<failure message>[\n\nLast assistant message before the run failed:\n\n<text>]` (T3 server, resultOfRun + withExecutedModelNote).
const T3_MODEL_NOTE = /^Requested model \S+; the provider reported running \S+\.\n\n/;
const T3_LAST_MESSAGE = "\n\nLast assistant message before the run failed:\n\n";

/** The failure message of a failed T3 run's result text, without the worker's last message. A run that failed with no error item holds the worker's own text here: judge it whole (Platform.billingError), never by words in it. */
export const t3Failure = (result: string): string => (result.trim().replace(T3_MODEL_NOTE, "").split(T3_LAST_MESSAGE, 1)[0] as string).trim();

type ParsedCompletion = { id?: string; status?: string; consult?: boolean; error?: string };

/** Completion of parsed fields, optional ones only when set; [] without id or status. */
const completionOf = ({ id, status, consult, error }: ParsedCompletion): Completion[] => (id && status ? [{ id, status, ...(consult ? { consult } : {}), ...(error && !consult ? { error } : {}) }] : []);

/** Every T3 completion a message relays, in order; [] when it does not open with a relay. id = the child thread, or the task id where the line holds it; consult = the report is a CONSULT:; error = t3Failure of a failed one, its report up to the next relay. Shared with the Codex and Antigravity readers. */
export function relayCompletions(text: string): Completion[] {
  if (!text.startsWith("Delegated task ")) return [];
  const relays = [...text.matchAll(RELAY_LINE)];
  return relays.flatMap((m, i) => {
    const head = m[0].trimEnd(),
      named = RELAY.exec(head),
      byTask = named ? null : RELAY_BY_TASK.exec(head);
    const status = named?.[1] ?? byTask?.[2],
      body = text.slice(m.index + m[0].length, relays[i + 1]?.index);
    return completionOf({ id: named?.[2] ?? byTask?.[1], status, consult: CONSULT_BODY.test(body), error: status === "failed" ? t3Failure(body) : undefined });
  });
}

/** One per (id, status, consult), first kept: a thread asks and then finishes under one id. */
export function distinctCompletions(all: readonly Completion[]): Completion[] {
  const seen = new Set<string>();
  return all.filter((c) => {
    const key = `${c.id} ${c.status} ${c.consult}`;
    return !seen.has(key) && seen.add(key);
  });
}

/** Completion of a native `<task-notification>` text. */
function notificationCompletion(text: string): Completion[] {
  const status = NOTIFICATION_STATUS.exec(text)?.[1];
  return completionOf({ id: NOTIFICATION_ID.exec(text)?.[1], status, error: status === "failed" ? NOTIFICATION_ERROR.exec(text)?.[1]?.trim() : undefined });
}

/** Completions a submitted prompt carries, before its record is written: a native notification or T3 relays; [] for any other text. A prompt has no origin field, so its opening decides. Shared by every platform. */
export function promptCompletions(prompt: string): Completion[] {
  const text = stripSenderHeader(prompt).trim();
  return text.startsWith("<task-notification>") ? notificationCompletion(text) : distinctCompletions(relayCompletions(text));
}

/** Worker completions the session received: [{id, status[, consult: true][, error]}] in transcript order, distinct; consult = a T3 relay whose report is a CONSULT: question. Native task-notification and T3 relay read through inputRecords; a record that claims either kind but does not parse is skipped. */
export function completions(path: string | null | undefined): Completion[] {
  return distinctCompletions(
    [...inputRecords(path)].flatMap((o) => {
      const text = recordText(o);
      return (o.origin ?? o.attachment?.origin)?.kind === "task-notification" ? notificationCompletion(text) : relayCompletions(text);
    }),
  );
}

// Commands the harness runs itself, no model turn: their record is not a request, whatever the args. Only `compact` is measured (P0b Item 3b); the rest is the harness's local-command set, to re-check against a fixture when one shows up.
export const BUILTIN_COMMANDS = ["agents", "clear", "compact", "config", "context", "cost", "doctor", "exit", "help", "hooks", "mcp", "memory", "model", "permissions", "plugin", "resume", "rewind", "status", "theme", "usage", "vim"];
const LOCAL_STDOUT = "<local-command-stdout>";
const COMMAND_NAME = /<command-name>\/([^<\s]+)<\/command-name>/;

const hasToolResult = (o: TranscriptRecord): boolean => Array.isArray(o.message?.content) && o.message.content.some((x: any) => x?.type === "tool_result");

/**
 * Option answers of a `user` record that answers an AskUserQuestion tool_use: [{question, header, answer[, notes]}], or undefined. asked = Map tool_use id -> its `questions` input, from the assistant records before it: the match is the tool_use id, never the text.
 * question = the question text (the `answers` key of toolUseResult); header = the question's chip label (else the question text); answer = its value (chosen label, or the typed "Other" text; a multi-select is one comma-joined string under T3 / sdk-ts, a label array under the desktop app: joined by ", "); notes = the manager's note when one was added.
 * No answer (declined, cancelled, an error result, empty answers) -> undefined: the record stays a tool result.
 */
function answersOf(o: TranscriptRecord, asked: Map<string, any>): Answer[] | undefined {
  if (o.type !== "user" || !Array.isArray(o.message?.content)) return undefined;
  const res = o.message.content.find((x: any) => x?.type === "tool_result" && asked.has(x.tool_use_id));
  const answers = o.toolUseResult?.answers;
  if (!res || res.is_error || !answers || typeof answers !== "object") return undefined;
  const headers = new Map((asked.get(res.tool_use_id) ?? []).map((q: any) => [q?.question, q?.header]));
  const notes = o.toolUseResult.annotations ?? {};
  const out = Object.entries(answers)
    .map(([question, a]) => {
      const answer = (Array.isArray(a) ? a.join(", ") : typeof a === "string" ? a : "").trim();
      const note = typeof notes[question]?.notes === "string" ? notes[question].notes.trim() : "";
      return { question, header: headers.get(question) || question, answer, ...(note ? { notes: note } : {}) };
    })
    .filter((x) => x.answer);
  return out.length ? out : undefined;
}

/** One `<header>: <answer>[ (notes: ...)]` per answer, joined by "; ": the raw text of an option answer (`text`, `raw`). */
const answerLine = (answers: Answer[]): string => answers.map((a) => `${a.header}: ${a.answer}${a.notes ? ` (notes: ${a.notes})` : ""}`).join("; ");

/**
 * The words of a manager message: {text, quotes, answers}. text = the typed text (T3 header, attach boilerplate and citation blocks dropped); quotes = citationParts; answers = [{question, answer[, notes]}] of an option answer (text is then "": the answers hold the words).
 * asked as answersOf. Read by docs_graph around at query time (lib/transcripts-scan.ts).
 */
export function messageParts(o: TranscriptRecord, asked: Map<string, any> = new Map<string, any>()): MessageParts {
  const answers = answersOf(o, asked);
  if (answers) return { text: "", quotes: [], answers: answers.map(({ header, ...kept }) => kept) };
  return textParts(recordText(o));
}

/** Typed text of a manager message with its citation quotes: T3 image boilerplate and an unknown T3 header dropped. Shared with the Codex reader. */
export function textParts(raw: string): MessageParts {
  const { text, quotes } = citationParts(raw.trim());
  return { text: text.trim().replace(T3_OTHER_HEADER, "").replace(ATTACH_BOILERPLATE, "").trim(), quotes };
}

/** Why an inputRecords record is not a manager message, or null: structural fields first (they separate every non-T3 kind), then text (nothing else separates T3-injected text from the manager's). text = recordText(o); answers = answersOf(o) (an option answer is the manager's words in a tool_result: no text rule applies to it). */
function notManager(o: TranscriptRecord, text: string, answers: Answer[] | undefined): string | null {
  const a = o.attachment;
  // origin = a producer other than the person (task-notification, peer), except kind `human`: the CLI stamps a typed prompt with it (M2 live run).
  const produced = (x: any) => x && x.kind !== "human";
  if (o.isMeta || o.isCompactSummary || o.promptSource === "system" || produced(o.origin) || produced(a?.origin)) return "structural";
  if (o.rowSource === "harness" || o.rowSource === "hook") return "structural";
  if (answers !== undefined) return null;
  if (hasToolResult(o)) return "structural";
  if (a && a.commandMode !== undefined && a.commandMode !== "prompt") return "structural";
  return textReason(text);
}

/** Why a manager-typed text is not one, judged on its words alone (T3 sender header, T3-injected text, harness local command), or null. Shared with the Codex reader. */
export function textReason(text: string): string | null {
  if (T3_HEADER.test(text)) return "t3-header";
  const body = text.replace(T3_OTHER_HEADER, "").trimStart();
  if (T3_INJECTED.some((p) => body.startsWith(p))) return "t3-injected";
  if (body.startsWith(LOCAL_STDOUT) || (body.startsWith("<command-") && BUILTIN_COMMANDS.includes(COMMAND_NAME.exec(body)?.[1] as string))) return "local-command";
  return null;
}

/**
 * Manager messages of a transcript in order, with timestamp >= sinceTs (ISO string; undefined = all): [{key, ts, text, raw, parts, promptId?, steer}]. A message = a typed prompt, a steer, or an answer to the PM's AskUserQuestion options (answersOf).
 * key = session (transcript file name, = the hook's session_id) first 8 + the message id first 8: a typed prompt's `promptId` (= the UserPromptSubmit payload `prompt_id`, so the hint keys it before its record is written), an option answer's own record `uuid` (it shares the turn's promptId, one per answer), a steer attachment's `source_uuid` (it shares the running turn's promptId and no `user` record follows it).
 * Records with `forkedFrom` (history copied into a forked / side-chat session) are not this session's messages. A compaction or resume continues the same session id and file, no `forkedFrom`: its keys are unchanged.
 * text = what the manager wrote (T3 image boilerplate and an unknown T3 header dropped, citation blocks removed; an option answer as answerLine); raw = the record text as written, trimmed (what the UserPromptSubmit `prompt` holds; an option answer has no prompt: = text); parts = messageParts. A record without an id cannot be keyed or recorded: skipped.
 * records: a part of the transcript already read (turnRecords); default the whole file.
 */
export function managerMessages(path: string | null | undefined, sinceTs?: string, records: Iterable<TranscriptRecord> = transcriptRecords(path)): ManagerMessage[] {
  const session = basename(path ?? "", ".jsonl").slice(0, 8);
  const out = [];
  const asked = new Map<string, any>();
  for (const o of records) {
    if (o.type === "assistant") {
      for (const x of o.message.content) if (x?.type === "tool_use" && x.name === ASK_TOOL) asked.set(x.id, x.input?.questions);
      continue;
    }
    if (o.forkedFrom) continue; // history a side chat / fork copied from its parent (every copied record carries `forkedFrom`, live ones never): the parent's keys already exist under its own session
    const answers = answersOf(o, asked);
    const written = answers ? answerLine(answers) : recordText(o);
    if (notManager(o, written, answers)) continue;
    const raw = written.trim();
    const id = o.type !== "user" ? o.attachment.source_uuid : answers ? o.uuid : o.promptId;
    const ts = o.timestamp ?? o.attachment?.timestamp; // the attachment's own record has no timestamp in the early shape (P0 mid-turn-steer): the one nested in it is its enqueue time
    if (typeof id !== "string" || (sinceTs && ts && ts < sinceTs)) continue;
    const parts = messageParts(o, asked);
    out.push({ key: `${session}.${id.slice(0, 8)}`, ts, text: answers ? written : parts.text, raw, parts, ...(o.type === "user" ? { promptId: o.promptId, uuid: o.uuid } : {}), steer: o.type === "attachment" });
  }
  return out;
}

/**
 * Automated task notices of a transcript: [{key, ts}] for each `user` record that a task-notification origin produced (notManager drops them from managerMessages).
 * key = as managerMessages (session 8 + promptId 8), so a msg row recorded before the filter names the same key.
 */
export function automatedNotices(path: string | null | undefined): Notice[] {
  const session = basename(path ?? "", ".jsonl").slice(0, 8);
  const out = [];
  for (const o of transcriptRecords(path)) {
    if (o.type === "user" && o.origin?.kind === "task-notification" && typeof o.promptId === "string") out.push({ key: `${session}.${o.promptId.slice(0, 8)}`, ts: o.timestamp });
  }
  return out;
}

/** The message a UserPromptSubmit payload {prompt_id, prompt} announces, or undefined: a `user` record of that prompt_id whose text is the prompt, else (a steer shares the running turn's prompt_id) a queued_command attachment with that text; the later of the two in the transcript wins (an equal text sent in an earlier turn is older). No record of prompt_id at all -> a new typed prompt whose record is not written yet (UserPromptSubmit runs before the write, P0 live run 2026-12-07): its key from the payload, classified on its text alone. Else nothing found -> undefined (a steer whose attachment is not written: the Stop gate is the authority). Reads promptId's turn only: it runs at every prompt, and a long session's transcript reaches hundreds of MB. */
export function promptMessage(path: string | null | undefined, sinceTs: string | undefined, prompt: HookEvent["prompt"]): ManagerMessage | undefined {
  const promptId = prompt?.id;
  if (!path || typeof promptId !== "string") return undefined;
  const text = (prompt?.text ?? "").trim();
  const turn = turnRecords(path, promptId);
  const all = managerMessages(path, sinceTs, turn);
  const own = all.findLast((m) => !m.steer && m.promptId === promptId && m.raw === text);
  // A steer counts only inside promptId's running turn: transcript order after its first record. Unscoped, an equal-text steer of an older turn won for a new typed prompt whose record was not written yet -> a long-recorded key.
  let running = false;
  const turnSteers = new Set();
  for (const o of turn) {
    if (o.promptId === promptId) running = true;
    else if (running && o.type === "attachment" && typeof o.attachment?.source_uuid === "string") turnSteers.add(o.attachment.source_uuid.slice(0, 8));
  }
  const steer = all.findLast((m) => m.steer && m.raw === text && turnSteers.has(m.key.split(".")[1]));
  if (own && steer) return all.indexOf(steer) > all.indexOf(own) ? steer : own;
  if (own || steer || running) return own ?? steer; // running: a steer not written yet, or not a manager message
  if (notManager({ type: "user", message: { role: "user", content: text } }, text, undefined)) return undefined;
  return { key: `${basename(path, ".jsonl").slice(0, 8)}.${promptId.slice(0, 8)}`, text: text.replace(T3_OTHER_HEADER, "").replace(ATTACH_BOILERPLATE, "").trim(), raw: text, promptId, steer: false };
}

/** First prompt of a transcript, read in chunks up to the first hit (pasted or meta records can push it past any fixed head). */
export function firstPrompt(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return undefined;
  } // startup: file not created yet
  try {
    const buf = Buffer.alloc(1 << 16); // I/O chunk only, no effect on the result
    const dec = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      rest += n ? dec.write(buf.subarray(0, n)) : "\n";
      const lines = rest.split("\n");
      rest = lines.pop() as string;
      for (const l of lines) {
        if (!l.includes('"user"')) continue;
        try {
          const t = promptText(JSON.parse(l));
          if (t !== undefined) return t;
        } catch {}
      }
      if (!n) return undefined;
    }
  } finally {
    closeSync(fd);
  }
}

/** Time (ms) of the transcript's assistant record holding tool_use `id`: when the call started. null: not found. */
export function toolUseTime(transcript: string | undefined, id: string | null | undefined): number | null {
  if (!transcript || !id) return null;
  let text;
  try {
    text = readFileSync(transcript, "utf8");
  } catch {
    return null;
  }
  for (const l of text.split("\n")) {
    if (!l.includes(id) || !l.includes('"tool_use"')) continue;
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (o?.type === "assistant" && Array.isArray(o.message?.content) && o.message.content.some((b: any) => b?.type === "tool_use" && b.id === id)) return Date.parse(o.timestamp) || null;
  }
  return null;
}

/** Last assistant text in the transcript, or undefined. Fallback only: the file may lag behind the Stop event; the payload's last_assistant_message does not. */
export function lastAssistantText(path: string): string | undefined {
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes('"assistant"')) continue;
    let o;
    try {
      o = JSON.parse(lines[i]!);
    } catch {
      continue;
    }
    if (o.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
    const t = o.message.content
      .filter((x: any) => x.type === "text")
      .map((x: any) => x.text)
      .join("\n")
      .trim();
    if (t) return t;
  }
  return undefined;
}

const TAIL_BYTES = 4 << 20; // a hook never reads a whole transcript; a queued /compact and the last compaction sit in its tail

/** The transcript's last TAIL_BYTES as lines; the first may be cut (JSON.parse skips it). */
function tailLines(path: string): string[] {
  const size = statSync(path).size;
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

const parseLine = (line: string): any => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

/** A compaction record of the main thread, or of the native subagent the file belongs to (agent). */
export const isCompaction = (o: any, agent = false): boolean => o?.subtype === "compact_boundary" && Boolean(o.isSidechain) === agent;

/** Scan back from the end; the first of: this thread's own t3_thread_send tool_use with message /compact (queued), or the last main-thread compact_boundary ({stamp, epoch}). Neither -> nothing queued, no boundary. */
export function compactState(path: string, thread: string): CompactState {
  const lines = tailLines(path);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.includes('"compact_boundary"')) {
      const o = parseLine(line);
      if (isCompaction(o)) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1000 } };
    } else if (line.includes('"/compact"') && line.includes("t3_thread_send")) {
      const content = parseLine(line)?.message?.content;
      if (Array.isArray(content) && content.some((c) => c?.type === "tool_use" && /t3_thread_send$/.test(c.name ?? "") && c.input?.threadId === thread && String(c.input?.message ?? "").trim() === "/compact")) return { queued: true, boundary: null };
    }
  }
  return { queued: false, boundary: null };
}

/** Agent tool_use calls matching `agentType` in the last assistant record that holds any such call (ignoring tool_result ordering), in block order. */
export function latestAgentDispatches(transcriptPath: string | null | undefined, agentType: string): Array<{ id: string; prompt: string }> {
  if (!transcriptPath || !agentType) return [];
  let text: string;
  try {
    text = readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (!l.includes('"tool_use"') || !l.includes('"Agent"')) continue;
    let o: TranscriptRecord;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (o?.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
    const batch: Array<{ id: string; prompt: string }> = [];
    for (const b of o.message.content) {
      if (b?.type === "tool_use" && b.name === "Agent" && typeof b.id === "string" && b.input?.subagent_type === agentType && typeof b.input?.prompt === "string") {
        batch.push({ id: b.id, prompt: b.input.prompt });
      }
    }
    if (batch.length) return batch;
  }
  return [];
}

/** Own edit calls (Edit/Write/MultiEdit and shell writes) since the last Manager message or worker dispatch, newest first. */
export function ownEdits(path: string, fallbackCwd?: string): OwnEdits {
  const session = basename(path, ".jsonl").slice(0, 8);
  const calls: OwnEditCall[] = [];
  const seen = new Set<string>();
  let lines: Generator<{ line: string }>;
  try {
    lines = linesBackward(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { since: null, calls: [] };
    throw e;
  }
  try {
    for (const { line } of lines) {
      if (!line.includes('"assistant"') && !line.includes('"user"') && !line.includes('"queued_command"')) continue;
      const o = parseLine(line) as TranscriptRecord | null;
      if (!o || o.isSidechain || o.forkedFrom) continue;
      if (isInput(o)) {
        let answers: Answer[] | undefined;
        if (o.type === "user" && o.toolUseResult?.answers && typeof o.toolUseResult.answers === "object" && Array.isArray(o.message?.content)) {
          const res = o.message.content.find((x: any) => x?.type === "tool_result" && !x.is_error);
          if (res?.tool_use_id) answers = answersOf(o, new Map([[res.tool_use_id, []]]));
        }
        const written = answers ? answerLine(answers) : recordText(o);
        if (notManager(o, written, answers) === null) {
          const id = o.type !== "user" ? o.attachment?.source_uuid : answers ? o.uuid : o.promptId;
          const key = typeof id === "string" ? `${session}.${id.slice(0, 8)}` : typeof o.uuid === "string" ? `${session}.${o.uuid.slice(0, 8)}` : String(o.timestamp ?? "msg");
          return { since: `msg:${key}`, calls };
        }
        continue;
      }
      if (o.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
      const content = o.message.content as any[];
      const cwd = typeof o.cwd === "string" ? o.cwd : fallbackCwd;
      for (let i = content.length - 1; i >= 0; i--) {
        const b = content[i];
        if (b?.type !== "tool_use") continue;
        if (typeof b.id === "string") {
          if (seen.has(b.id)) continue;
          seen.add(b.id);
        }
        const name = typeof b.name === "string" ? b.name : "";
        const kind = CLAUDE_TOOL_KIND.get(name) ?? null;
        const dispatchKey = typeof b.id === "string" ? b.id : `${o.message?.id ?? o.uuid ?? o.timestamp ?? "call"}:${i}`;
        if (kind === "dispatch-native" || kind === "dispatch-t3") {
          if (!lookupCall({ tool: { name, kind, input: b.input, response: null, useId: typeof b.id === "string" ? b.id : null } })) {
            return { since: `dispatch:${dispatchKey}`, calls };
          }
          continue;
        }
        if (kind === "edit") {
          const resolved = resolveWritePath(usableCwd(cwd), b.input?.file_path);
          if (resolved !== undefined) calls.push({ paths: [resolved] });
          continue;
        }
        if (name === "Bash" || name === "PowerShell") {
          const cmd = String(b.input?.command ?? "");
          if (WORKER_RUN_START.test(cmd)) return { since: `dispatch:${dispatchKey}`, calls };
          const paths = shellWrites(cmd, cwd);
          if (paths.length) calls.push({ paths });
        }
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { since: null, calls: [] };
    throw e;
  }
  return { since: null, calls };
}

/** Claude Code Transcript handle for one JSONL path. */
export function claudeTranscript(ref: string): Transcript {
  return {
    ref,
    sessionKey: basename(ref, ".jsonl").slice(0, 8),
    firstPrompt: () => firstPrompt(ref),
    managerMessages: (sinceTs?: string) => managerMessages(ref, sinceTs),
    managerMessagesFrom: (sinceTs: string | undefined, from: number) => managerMessagesFrom(ref, sinceTs, from),
    automatedNotices: () => automatedNotices(ref),
    promptMessage: (sinceTs: string | undefined, prompt: HookEvent["prompt"]) => promptMessage(ref, sinceTs, prompt),
    completions: () => completions(ref),
    toolUseTime: (useId: string | null | undefined) => toolUseTime(ref, useId),
    lastAssistantText: () => lastAssistantText(ref),
    compactState: (thread: string) => compactState(ref, thread),
    ownEdits: (cwd?: string) => ownEdits(ref, cwd),
  };
}
