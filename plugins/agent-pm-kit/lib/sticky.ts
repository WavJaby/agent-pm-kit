// SPDX-License-Identifier: MIT
// Shared by every text-emitting hook: the sticky-note header, the role detector, the T3 text helpers, the hook I/O. Header text and role rule live here only.
import { ROLE_LINE } from "./brief.ts";
import { platformAdapter, renderHookOutput } from "./platform/index.ts";
import type { HookEvent, PlatformName, Quote } from "./platform/types.ts";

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

export function isBrief(prompt: string): boolean {
  const t = prompt.trimStart();
  return WRAPPER_HEAD.test(t) || ROLE_LINE.test(t.split("\n", 1)[0]!); // Role line on the FIRST line only
}

// T3 sender line that Codex keeps in a delegated first prompt: `[T3 Code: the agent in T3 thread "<id>" sent this message, not the user.]`.
// Only that one leading line goes; callers apply isBrief to the result. role() does so for Claude and Codex: a brief from t3_thread_launch / t3_thread_send arrives with this line in front.
// Same text as quota_parse_codex.T3_SENDER_RE (the one Python copy); tests/test_parity.py holds them equal.
const SENDER_LINE = /^\s*\[T3 Code: the agent in T3 thread "[^"\n]*" sent this message, not the user\.\]\r?\n/;
export function stripSenderHeader(text: string): string {
  return text.replace(SENDER_LINE, "");
}

/** Positive identification of a T3 delegated-task thread only: absent or any other id -> false. */
export function isDelegatedThread(env: NodeJS.ProcessEnv = process.env): boolean {
  return DELEGATED_THREAD.test(env.T3CODE_THREAD_ID ?? "");
}

/** PM | Worker. p = hook event. No evidence of Worker -> PM, sdk-* entrypoints included: T3 runs the PM through the Agent SDK. */
export function role(p: HookEvent, env: NodeJS.ProcessEnv = process.env): string {
  if (p.subagent?.id) return WORKER; // native subagent or teammate
  if (env.AGENT_PM_KIT_WORKER || isDelegatedThread(env)) return WORKER; // startup + briefs with neither head
  const first = p.transcript?.firstPrompt() ?? p.prompt?.text; // at the first UserPromptSubmit the transcript has no prompt yet
  if (first !== undefined && isBrief(stripSenderHeader(first))) return WORKER; // sender line in front of a brief: strip, then match // sender line in front of a brief: strip, then match
  return PM;
}

/** False for a script: print mode with no T3 thread, where nobody reads the reply and the output may be parsed. */
export function replyIsRead(platform: PlatformName, env: NodeJS.ProcessEnv = process.env): boolean {
  return platformAdapter(platform).replyIsRead(env);
}

// --- T3 text helpers (shared by platform transcript readers; README graph-state Q8) ---
// Header lines T3 puts in front of a message it did not receive from the manager: a relayed agent message (SENDER_LINE) and a scheduled-task wake (a standing prompt written earlier). Built from both `.source`s: no wording typed twice.
export const SCHEDULED_LINE = /^\s*\[T3 Code: scheduled task "[^"\n]*" sent this prompt, not the user typing in this chat\.\]\r?\n/;
export const T3_HEADER = new RegExp(`${SENDER_LINE.source}|${SCHEDULED_LINE.source}`);
// Any other leading `[T3 Code: ...]` line (a wording not seen yet): stripped, so the prefix tests below still see what follows it.
export const T3_OTHER_HEADER = /^\s*\[T3 Code: [^\n]*\]\r?\n/;
// T3-written text that arrives as a user message (P0 / P0b fixtures: completion relay, stop note, context handoff; keepalive = tests/test_keepalive.mjs shape, envelope unrecorded): a wording change makes one read as a manager message = a visible false block.
export const T3_INJECTED = ["Delegated task ", "Note: Stop on this thread", "Context handoff (", "<task-notification>", STICKY_HEAD];
// Under T3 an image-only message carries this boilerplate line before the attachment line (P0b Item 3a); the request text keeps the path.
export const ATTACH_BOILERPLATE = /^\[User attached one or more files without additional text\.[^\]\n]*\]\r?\n+/;
/** `<session id first 8>.<record id first 8 hex>`; = _project.MSG_KEY (tests/test_parity.py). */
export const MESSAGE_KEY = /^[0-9A-Za-z-]{8}\.[0-9a-f]{8}$/;

// T3 appends a citation block when the manager quotes the assistant: a JSON list of {citation: {text, comment, ...}} between these tags.
const CITATION_BLOCK = /<assistant_citations\b[^>]*>[\s\S]*?<\/assistant_citations>/g;

/** Quotes [{text, comment}] of a text's citation blocks (an entry with neither text nor comment is dropped) and the text with the blocks removed. A block whose JSON does not parse gives no quotes and is removed anyway. */
export function citationParts(text: string): { text: string; quotes: Quote[] } {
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

export function addContext({ platform, event }: Pick<HookEvent, "platform" | "event">, text: string): void {
  process.stdout.write(renderHookOutput(platform, { kind: "context", event, text }));
}

export function deny(ev: HookEvent, reason: string): void {
  process.stdout.write(renderHookOutput(ev.platform, { kind: "deny", reason }));
}

export function block(ev: HookEvent, reason: string): void {
  process.stdout.write(renderHookOutput(ev.platform, { kind: "block", reason }));
}
