// SPDX-License-Identifier: MIT
// Shared by every text-emitting hook: the sticky-note header, the role detector, the hook I/O. Header text and role rule live here only.
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { parsePayload, type ClaudeHookInput } from "./platform/claude.ts";
import { renderHookOutput } from "./platform/index.ts";
import type { HookEvent } from "./platform/types.ts";

export type { ClaudeHookInput } from "./platform/claude.ts";

type TranscriptRecord = Record<string, any>;
type Completion = { id: string; status: string; consult?: true };
type Answer = { question: string; header: any; answer: string; notes?: string };
type Quote = { text: string; comment: string };
type MessageParts = { text: string; quotes: Quote[]; answers?: Array<{ question: string; answer: string; notes?: string }> };
type ManagerMessage = { key: string; ts?: any; text: string; raw: string; parts?: MessageParts; promptId?: string; uuid?: string; steer: boolean };
type Notice = { key: string; ts?: any };

export const PM = "PM";
export const WORKER = "Worker";

// Opening of every header; T3_INJECTED keys on it (a header that arrives as a user message, e.g. the keepalive wake).
const STICKY_HEAD = "[hook:";

/** Header + note. oneline: for transports that cut at a newline (a command-line argument). */
export function sticky(hook: string, role: string, note: string, { oneline = false }: { oneline?: boolean } = {}): string {
  const header = `${STICKY_HEAD}${hook} -> ${role}; not from the Manager]`;
  return oneline ? `${header} ${note.replace(/\s*\n\s*/g, " ")}` : `${header}\n${note}`;
}

// T3 thread id of a delegated task: the only role signal at SessionStart(startup), before the transcript holds any prompt.
const DELEGATED_THREAD = /^thread:delegated-task:/;
// Brief signals = exactly what the kit's own dispatch paths write, never a bare prefix a person may type ("Act as the reviewer and ...", "Role: ..." in prose):
// T3's delegate wrapper opens with the sentence below on its own paragraph (same pattern as quota_lib.T3_ROLE_PREAMBLE_RE); a brief sent without the wrapper opens with a `Role: <role>` line naming one of the five worker roles.
const WRAPPER_HEAD = /^Act as the \S+ sub-agent for this task\.(\r?\n|$)/;
const ROLE_LINE = /^Role: (implementer|researcher|designer|reviewer|tester)[ \t]*(\r?\n|$)/;

export function isBrief(prompt: string): boolean {
  const t = prompt.trimStart();
  return WRAPPER_HEAD.test(t) || ROLE_LINE.test(t);
}

// T3 sender line that Codex keeps in a delegated first prompt: `[T3 Code: the agent in T3 thread "<id>" sent this message, not the user.]`.
// Only that one leading line goes; callers apply isBrief to the result. Claude's role() does not strip it (unchanged).
// Same text as quota_parse_codex.T3_SENDER_RE (the one Python copy); tests/test_parity.py holds them equal.
const SENDER_LINE = /^\s*\[T3 Code: the agent in T3 thread "[^"\n]*" sent this message, not the user\.\]\r?\n/;
export function stripSenderHeader(text: string): string {
  return text.replace(SENDER_LINE, "");
}

/** Positive identification of a T3 delegated-task thread only: absent or any other id -> false. */
export function isDelegatedThread(env: NodeJS.ProcessEnv = process.env): boolean {
  return DELEGATED_THREAD.test(env.T3CODE_THREAD_ID ?? "");
}

/** PM | Worker. p = hook payload. No evidence of Worker -> PM, sdk-* entrypoints included: T3 runs the PM through the Agent SDK. */
export function role(p: HookEvent | ClaudeHookInput, env: NodeJS.ProcessEnv = process.env): string {
  const normalized = "platform" in p;
  if (normalized ? p.subagent?.id : p.agent_id) return WORKER; // native subagent or teammate
  if (env.AGENT_PM_KIT_WORKER || isDelegatedThread(env)) return WORKER; // startup + briefs with neither head
  const first = firstPrompt(normalized ? p.transcript?.ref : p.transcript_path) ?? (normalized ? p.prompt?.text : p.prompt); // at the first UserPromptSubmit the transcript has no prompt yet
  if (first !== undefined && isBrief(first)) return WORKER;
  return PM;
}

// Entrypoint Claude Code gives a print-mode run; it keeps an inherited value, so a `claude -p` started inside a T3 session reports t3-code and counts as that session.
// Not sdk-ts: T3 runs sessions through the Agent SDK.
const PRINT_ENTRYPOINT = "sdk-cli";

/** False for a script: print mode with no T3 thread, where nobody reads the reply and the output may be parsed. */
export function replyIsRead(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.T3CODE_THREAD_ID) || env.CLAUDE_CODE_ENTRYPOINT !== PRINT_ENTRYPOINT;
}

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
  try { text = readFileSync(path as string, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
  for (const l of text.split("\n")) {
    if (!l.includes('"user"') && !l.includes('"queued_command"') && !l.includes(`"${ASK_TOOL}"`)) continue; // cheap filter before the parse: transcripts hold mostly assistant and tool records
    let o: TranscriptRecord;
    try { o = JSON.parse(l); } catch { continue; }
    if (isInput(o) || asksQuestion(o)) yield o;
  }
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
// T3 completion relay, first line: `Delegated task <taskId> (<title>) in child thread <childThreadId> [<status>]:`; the report follows. Shape from the recorded relay (P0 Items 3c); title may hold parentheses.
const RELAY = /^Delegated task (\S+) \(.*\) in child thread \S+ \[([^\]]+)\]:$/;
// A worker's CONSULT: turn end (rules Worker, Consult / raise): the report's first non-empty line; a question, not a finished report.
const CONSULT_BODY = /^\s*CONSULT:/;

/** Worker completions the session received: [{id, status[, consult: true]}] in transcript order, one per (id, status); consult = a T3 relay whose report is a CONSULT: question. Native task-notification and T3 relay read through inputRecords; a record that claims either kind but does not parse is skipped. */
export function completions(path: string | null | undefined): Completion[] {
  const out = [];
  const seen = new Set();
  for (const o of inputRecords(path)) {
    const text = recordText(o);
    let id: string | undefined;
    let status: string | undefined;
    let consult = false;
    if ((o.origin ?? o.attachment?.origin)?.kind === "task-notification") {
      id = NOTIFICATION_ID.exec(text)?.[1];
      status = NOTIFICATION_STATUS.exec(text)?.[1];
    } else if (text.startsWith("Delegated task ")) {
      [, id, status] = (RELAY.exec((text.split("\n", 1)[0] as string).trimEnd()) ?? []) as Array<string | undefined>;
      consult = CONSULT_BODY.test(text.slice(text.indexOf("\n") + 1));
    }
    if (!id || !status || seen.has(`${id} ${status}`)) continue;
    seen.add(`${id} ${status}`);
    out.push(consult ? { id, status, consult } : { id, status });
  }
  return out;
}

// --- Manager messages (README graph-state Q8): which input records are the manager's words, and the key that names each. The one classifier; JS only, `docs_state.py` takes keys as input.
// Header lines T3 puts in front of a message it did not receive from the manager: a relayed agent message (SENDER_LINE) and a scheduled-task wake (a standing prompt written earlier). Built from both `.source`s: no wording typed twice.
export const SCHEDULED_LINE = /^\s*\[T3 Code: scheduled task "[^"\n]*" sent this prompt, not the user typing in this chat\.\]\r?\n/;
export const T3_HEADER = new RegExp(`${SENDER_LINE.source}|${SCHEDULED_LINE.source}`);
// Any other leading `[T3 Code: ...]` line (a wording not seen yet): stripped, so the prefix tests below still see what follows it.
const T3_OTHER_HEADER = /^\s*\[T3 Code: [^\n]*\]\r?\n/;
// T3-written text that arrives as a user message (P0 / P0b fixtures: completion relay, stop note, context handoff; keepalive = tests/test_keepalive.mjs shape, envelope unrecorded): a wording change makes one read as a manager message = a visible false block.
export const T3_INJECTED = ["Delegated task ", "Note: Stop on this thread", "Context handoff (", "<task-notification>", STICKY_HEAD];
// Commands the harness runs itself, no model turn: their record is not a request, whatever the args. Only `compact` is measured (P0b Item 3b); the rest is the harness's local-command set, to re-check against a fixture when one shows up.
export const BUILTIN_COMMANDS = ["agents", "clear", "compact", "config", "context", "cost", "doctor", "exit", "help", "hooks", "mcp", "memory", "model", "permissions", "plugin", "resume", "rewind", "status", "theme", "usage", "vim"];
const LOCAL_STDOUT = "<local-command-stdout>";
const COMMAND_NAME = /<command-name>\/([^<\s]+)<\/command-name>/;
// Under T3 an image-only message carries this boilerplate line before the attachment line (P0b Item 3a); the request text keeps the path.
const ATTACH_BOILERPLATE = /^\[User attached one or more files without additional text\.[^\]\n]*\]\r?\n+/;
/** `<session id first 8>.<record id first 8 hex>`; = _project.MSG_KEY (tests/test_parity.py). */
export const MESSAGE_KEY = /^[0-9A-Za-z-]{8}\.[0-9a-f]{8}$/;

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
  const out = Object.entries(answers).map(([question, a]) => {
    const answer = (Array.isArray(a) ? a.join(", ") : typeof a === "string" ? a : "").trim();
    const note = typeof notes[question]?.notes === "string" ? notes[question].notes.trim() : "";
    return { question, header: headers.get(question) || question, answer, ...(note ? { notes: note } : {}) };
  }).filter((x) => x.answer);
  return out.length ? out : undefined;
}

/** One `<header>: <answer>[ (notes: ...)]` per answer, joined by "; ": the raw text of an option answer (`text`, `raw`). */
const answerLine = (answers: Answer[]): string => answers.map((a) => `${a.header}: ${a.answer}${a.notes ? ` (notes: ${a.notes})` : ""}`).join("; ");

// T3 appends a citation block when the manager quotes the assistant: a JSON list of {citation: {text, comment, ...}} between these tags.
const CITATION_BLOCK = /<assistant_citations\b[^>]*>[\s\S]*?<\/assistant_citations>/g;

/** Quotes [{text, comment}] of a text's citation blocks (an entry with neither text nor comment is dropped) and the text with the blocks removed. A block whose JSON does not parse gives no quotes and is removed anyway. */
function citationParts(text: string): { text: string; quotes: Quote[] } {
  const quotes: Quote[] = [];
  const rest = text.replace(CITATION_BLOCK, (block) => {
    const inner = block.slice(block.indexOf(">") + 1, block.lastIndexOf("</assistant_citations>"));
    try {
      for (const c of JSON.parse(inner.slice(inner.indexOf("["), inner.lastIndexOf("]") + 1))) {
        const quote = typeof c?.citation?.text === "string" ? c.citation.text : "";
        const comment = typeof c?.citation?.comment === "string" ? c.citation.comment : "";
        if (quote || comment) quotes.push({ text: quote, comment });
      }
    } catch { }
    return "";
  });
  return { text: rest, quotes };
}

/**
 * The words of a manager message: {text, quotes, answers}. text = the typed text (T3 header, attach boilerplate and citation blocks dropped); quotes = citationParts; answers = [{question, answer[, notes]}] of an option answer (text is then "": the answers hold the words).
 * asked as answersOf. Read by docs_graph.py around at query time (tools/_transcripts.py).
 */
export function messageParts(o: TranscriptRecord, asked: Map<string, any> = new Map<string, any>()): MessageParts {
  const answers = answersOf(o, asked);
  if (answers) return { text: "", quotes: [], answers: answers.map(({ header, ...kept }) => kept) };
  const { text, quotes } = citationParts(recordText(o).trim());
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
 */
export function managerMessages(path: string | null | undefined, sinceTs?: string): ManagerMessage[] {
  const session = basename(path ?? "", ".jsonl").slice(0, 8);
  const out = [];
  const asked = new Map<string, any>();
  for (const o of transcriptRecords(path)) {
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

/** The message a UserPromptSubmit payload {prompt_id, prompt} announces, or undefined: a `user` record of that prompt_id whose text is the prompt, else (a steer shares the running turn's prompt_id) a queued_command attachment with that text; the later of the two in the transcript wins (an equal text sent in an earlier turn is older). No record of prompt_id at all -> a new typed prompt whose record is not written yet (UserPromptSubmit runs before the write, P0 live run 2026-12-07): its key from the payload, classified on its text alone. Else nothing found -> undefined (a steer whose attachment is not written: the Stop gate is the authority). */
export function promptMessage(path: string | null | undefined, sinceTs: string | undefined, { prompt_id, prompt }: Pick<ClaudeHookInput, "prompt_id" | "prompt">): ManagerMessage | undefined {
  const text = (prompt ?? "").trim();
  const all = managerMessages(path, sinceTs);
  const own = all.findLast((m) => !m.steer && m.promptId === prompt_id && m.raw === text);
  // A steer counts only inside prompt_id's running turn: transcript order after its first record. Unscoped, an equal-text steer of an older turn won for a new typed prompt whose record was not written yet -> a long-recorded key.
  let running = false;
  const turnSteers = new Set();
  if (typeof prompt_id === "string") for (const o of transcriptRecords(path)) {
    if (o.promptId === prompt_id) running = true;
    else if (running && o.type === "attachment" && typeof o.attachment?.source_uuid === "string") turnSteers.add(o.attachment.source_uuid.slice(0, 8));
  }
  const steer = all.findLast((m) => m.steer && m.raw === text && turnSteers.has(m.key.split(".")[1]));
  if (own && steer) return all.indexOf(steer) > all.indexOf(own) ? steer : own;
  if (own || steer || typeof prompt_id !== "string" || running) return own ?? steer; // running: a steer not written yet, or not a manager message
  if (notManager({ type: "user", message: { role: "user", content: text } }, text, undefined)) return undefined;
  return { key: `${basename(path ?? "", ".jsonl").slice(0, 8)}.${prompt_id.slice(0, 8)}`, text: text.replace(T3_OTHER_HEADER, "").replace(ATTACH_BOILERPLATE, "").trim(), raw: text, promptId: prompt_id, steer: false };
}

/** First prompt of a transcript, read in chunks up to the first hit (pasted or meta records can push it past any fixed head). */
export function firstPrompt(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return undefined; } // startup: file not created yet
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
        try { const t = promptText(JSON.parse(l)); if (t !== undefined) return t; } catch { }
      }
      if (!n) return undefined;
    }
  } finally { closeSync(fd); }
}

export const readPayload = (): ClaudeHookInput => parsePayload(readFileSync(0, "utf8"));

export function addContext(ev: Pick<HookEvent, "platform" | "event"> | string | null | undefined, text: string): void {
  const { platform, event } = ev && typeof ev === "object" ? ev : { platform: "claude" as const, event: ev };
  process.stdout.write(renderHookOutput(platform, { kind: "context", event, text }));
}

export function block(reason: string): void;
export function block(ev: HookEvent, reason: string): void;
export function block(ev: HookEvent | string, reason?: string): void {
  const output = typeof ev === "string" ? { platform: "claude" as const, reason: ev } : { platform: ev.platform, reason: reason! };
  process.stdout.write(renderHookOutput(output.platform, { kind: "block", reason: output.reason }));
}
