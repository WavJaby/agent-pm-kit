import {
  __export,
  home,
  hookError
} from "./chunk-7VRE7NCW.mjs";

// plugins/agent-pm-kit/lib/platform/types.ts
var PLATFORM_NAMES = ["claude", "codex", "antigravity"];
var PLATFORM_SESSION_ENV = {
  claude: "CLAUDE_CODE_SESSION_ID",
  // set by Claude Code in the Bash tool environment
  codex: "CODEX_THREAD_ID",
  // injected by Codex into shell tool env (openai/codex codex-rs/core/src/exec_env.rs `CODEX_THREAD_ID_ENV_VAR`; matches hook `session_id: ThreadId`)
  antigravity: "ANTIGRAVITY_CONVERSATION_ID"
  // set by Antigravity in `run_command` env to the full UUIDv4 `conversationId`
};
var SESSION_ENVS = PLATFORM_NAMES.map((p) => PLATFORM_SESSION_ENV[p]);
var HOOK_EVENT_NAMES = ["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PreCompact", "Stop"];

// plugins/agent-pm-kit/lib/platform/index.ts
import { closeSync as closeSync4, openSync as openSync4, readFileSync as readFileSync4, readSync as readSync4 } from "node:fs";
import path6 from "node:path";
import { StringDecoder as StringDecoder4 } from "node:string_decoder";

// plugins/agent-pm-kit/lib/platform/antigravity.ts
var antigravity_exports = {};
__export(antigravity_exports, {
  adapter: () => adapter,
  configDir: () => configDir,
  editHooksAtPostToolUse: () => editHooksAtPostToolUse,
  eventOf: () => eventOf,
  merge: () => merge,
  projectRulesByHook: () => projectRulesByHook,
  quotaGroup: () => quotaGroup,
  readEvent: () => readEvent,
  render: () => render,
  replyIsRead: () => replyIsRead2,
  ruleFiles: () => ruleFiles,
  sandboxed: () => sandboxed,
  sessionAccount: () => sessionAccount,
  sessionEnv: () => sessionEnv,
  tools: () => tools,
  transcriptAt: () => transcriptAt,
  workerNoteLines: () => workerNoteLines
});
import fs2 from "node:fs";
import path3 from "node:path";

// plugins/agent-pm-kit/lib/platform/antigravity-transcript.ts
import { closeSync as closeSync3, createReadStream, existsSync, openSync as openSync3, readFileSync as readFileSync3, readSync as readSync3 } from "node:fs";
import path, { basename as basename3 } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder as StringDecoder3 } from "node:string_decoder";

// plugins/agent-pm-kit/lib/brief.ts
var ROLES = ["implementer", "researcher", "designer", "reviewer", "tester"];
var ROLE_LINE = new RegExp(`^Role: (${ROLES.join("|")})[ \\t\\r]*$`, "m");
var TASK_LINE = /^Task: (?!<)(\S+)[ \t\r]*$/m;
var KIND_LINE = /^Kind: (?!<)(\S+)[ \t\r]*$/m;
var EFFORT_LINE = /^Effort: (\S+)[ \t\r]*$/m;
var NODES_LINE = /^Nodes:[ \t]*(.*)$/m;
var NODES_SEP = /[\s,]+/;
function parseBrief(text) {
  return {
    role: ROLE_LINE.exec(text)?.[1] ?? "implementer",
    task: TASK_LINE.exec(text)?.[1] ?? null,
    kind: KIND_LINE.exec(text)?.[1] ?? null,
    nodes: NODES_LINE.exec(text)?.[1].split(NODES_SEP).filter(Boolean) ?? [],
    effort: EFFORT_LINE.exec(text)?.[1] ?? null
  };
}

// plugins/agent-pm-kit/lib/sticky.ts
var PM = "PM";
var WORKER = "Worker";
var STICKY_HEAD = "[hook:";
function sticky(hook, role2, note, { oneline = false } = {}) {
  const header = `${STICKY_HEAD}${hook} -> ${role2}; not from the Manager]`;
  return oneline ? `${header} ${note.replace(/\s*\n\s*/g, " ")}` : `${header}
${note}`;
}
var DELEGATED_THREAD = /^thread:delegated-task:/;
var WRAPPER_HEAD = /^Act as the \S+ sub-agent for this task\.(\r?\n|$)/;
function isBrief(prompt) {
  const t = prompt.trimStart();
  return WRAPPER_HEAD.test(t) || ROLE_LINE.test(t.split("\n", 1)[0]);
}
var SENDER_LINE = /^\s*\[T3 Code: the agent in T3 thread "[^"\n]*" sent this message, not the user\.\]\r?\n/;
function stripSenderHeader(text) {
  return text.replace(SENDER_LINE, "");
}
function isDelegatedThread(env = process.env) {
  return DELEGATED_THREAD.test(env.T3CODE_THREAD_ID ?? "");
}
function role(p, env = process.env) {
  if (p.subagent?.id) return WORKER;
  if (env.AGENT_PM_KIT_WORKER || isDelegatedThread(env)) return WORKER;
  const first = p.transcript?.firstPrompt() ?? p.prompt?.text;
  if (first !== void 0 && isBrief(stripSenderHeader(first))) return WORKER;
  return PM;
}
function replyIsRead(platform, env = process.env) {
  return platformAdapter(platform).replyIsRead(env);
}
var SCHEDULED_LINE = /^\s*\[T3 Code: scheduled task "[^"\n]*" sent this prompt, not the user typing in this chat\.\]\r?\n/;
var T3_HEADER = new RegExp(`${SENDER_LINE.source}|${SCHEDULED_LINE.source}`);
var T3_OTHER_HEADER = /^\s*\[T3 Code: [^\n]*\]\r?\n/;
var T3_INJECTED = ["Delegated task ", "Note: Stop on this thread", "Context handoff (", "<task-notification>", STICKY_HEAD];
var ATTACH_BOILERPLATE = /^\[User attached one or more files without additional text\.[^\]\n]*\]\r?\n+/;
var CITATION_BLOCK = /<assistant_citations\b[^>]*>[\s\S]*?<\/assistant_citations>/g;
function citationParts(text) {
  const quotes = [];
  const rest = text.replace(CITATION_BLOCK, (block2) => {
    const inner = block2.slice(block2.indexOf(">") + 1, block2.lastIndexOf("</assistant_citations>"));
    try {
      for (const c of JSON.parse(inner.slice(inner.indexOf("["), inner.lastIndexOf("]") + 1))) {
        const quote = typeof c?.citation?.text === "string" ? c.citation.text : "";
        const comment = typeof c?.citation?.comment === "string" ? c.citation.comment : "";
        if (quote || comment) quotes.push({ text: quote, comment });
      }
    } catch {
    }
    return "";
  });
  return { text: rest, quotes };
}
function addContext({ platform, event }, text) {
  process.stdout.write(renderHookOutput(platform, { kind: "context", event, text }));
}
function deny(ev, reason) {
  process.stdout.write(renderHookOutput(ev.platform, { kind: "deny", reason }));
}
function block(ev, reason) {
  process.stdout.write(renderHookOutput(ev.platform, { kind: "block", reason }));
}

// plugins/agent-pm-kit/lib/platform/claude-transcript.ts
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";
var contentText = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => x?.text ?? "").join(" ") : "";
function promptText(o) {
  if (o?.type !== "user" || o.isMeta) return void 0;
  const t = contentText(o.message?.content).trim();
  return t && !t.startsWith("<") ? t : void 0;
}
var ASK_TOOL = "AskUserQuestion";
var isInput = (o) => o?.type === "user" || o?.type === "attachment" && o.attachment?.type === "queued_command";
var asksQuestion = (o) => o?.type === "assistant" && Array.isArray(o.message?.content) && o.message.content.some((x) => x?.type === "tool_use" && x.name === ASK_TOOL);
function* transcriptRecords(path7) {
  let text;
  try {
    text = readFileSync(path7, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  for (const l of text.split("\n")) {
    if (!l.includes('"user"') && !l.includes('"queued_command"') && !l.includes(`"${ASK_TOOL}"`)) continue;
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (isInput(o) || asksQuestion(o)) yield o;
  }
}
function* inputRecords(path7) {
  for (const o of transcriptRecords(path7)) if (isInput(o)) yield o;
}
var recordText = (o) => contentText(o.type === "user" ? o.message?.content : o.attachment?.prompt);
var NOTIFICATION_ID = /<task-id>([^<]+)<\/task-id>/;
var NOTIFICATION_STATUS = /<status>([^<]+)<\/status>/;
var RELAY = /^Delegated task (\S+) \(.*\) in child thread \S+ \[([^\]]+)\]:$/;
var CONSULT_BODY = /^\s*CONSULT:/;
function relayCompletion(text) {
  const [, id, status] = RELAY.exec(text.split("\n", 1)[0].trimEnd()) ?? [];
  return { id, status, consult: CONSULT_BODY.test(text.slice(text.indexOf("\n") + 1)) };
}
function completions(path7) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const o of inputRecords(path7)) {
    const text = recordText(o);
    let id;
    let status;
    let consult = false;
    if ((o.origin ?? o.attachment?.origin)?.kind === "task-notification") {
      id = NOTIFICATION_ID.exec(text)?.[1];
      status = NOTIFICATION_STATUS.exec(text)?.[1];
    } else if (text.startsWith("Delegated task ")) {
      ({ id, status, consult } = relayCompletion(text));
    }
    if (!id || !status || seen.has(`${id} ${status}`)) continue;
    seen.add(`${id} ${status}`);
    out.push(consult ? { id, status, consult } : { id, status });
  }
  return out;
}
var BUILTIN_COMMANDS = ["agents", "clear", "compact", "config", "context", "cost", "doctor", "exit", "help", "hooks", "mcp", "memory", "model", "permissions", "plugin", "resume", "rewind", "status", "theme", "usage", "vim"];
var LOCAL_STDOUT = "<local-command-stdout>";
var COMMAND_NAME = /<command-name>\/([^<\s]+)<\/command-name>/;
var hasToolResult = (o) => Array.isArray(o.message?.content) && o.message.content.some((x) => x?.type === "tool_result");
function answersOf(o, asked) {
  if (o.type !== "user" || !Array.isArray(o.message?.content)) return void 0;
  const res = o.message.content.find((x) => x?.type === "tool_result" && asked.has(x.tool_use_id));
  const answers = o.toolUseResult?.answers;
  if (!res || res.is_error || !answers || typeof answers !== "object") return void 0;
  const headers = new Map((asked.get(res.tool_use_id) ?? []).map((q) => [q?.question, q?.header]));
  const notes = o.toolUseResult.annotations ?? {};
  const out = Object.entries(answers).map(([question, a]) => {
    const answer = (Array.isArray(a) ? a.join(", ") : typeof a === "string" ? a : "").trim();
    const note = typeof notes[question]?.notes === "string" ? notes[question].notes.trim() : "";
    return { question, header: headers.get(question) || question, answer, ...note ? { notes: note } : {} };
  }).filter((x) => x.answer);
  return out.length ? out : void 0;
}
var answerLine = (answers) => answers.map((a) => `${a.header}: ${a.answer}${a.notes ? ` (notes: ${a.notes})` : ""}`).join("; ");
function messageParts(o, asked = /* @__PURE__ */ new Map()) {
  const answers = answersOf(o, asked);
  if (answers) return { text: "", quotes: [], answers: answers.map(({ header, ...kept }) => kept) };
  return textParts(recordText(o));
}
function textParts(raw) {
  const { text, quotes } = citationParts(raw.trim());
  return { text: text.trim().replace(T3_OTHER_HEADER, "").replace(ATTACH_BOILERPLATE, "").trim(), quotes };
}
function notManager(o, text, answers) {
  const a = o.attachment;
  const produced = (x) => x && x.kind !== "human";
  if (o.isMeta || o.isCompactSummary || o.promptSource === "system" || produced(o.origin) || produced(a?.origin)) return "structural";
  if (o.rowSource === "harness" || o.rowSource === "hook") return "structural";
  if (answers !== void 0) return null;
  if (hasToolResult(o)) return "structural";
  if (a && a.commandMode !== void 0 && a.commandMode !== "prompt") return "structural";
  return textReason(text);
}
function textReason(text) {
  if (T3_HEADER.test(text)) return "t3-header";
  const body = text.replace(T3_OTHER_HEADER, "").trimStart();
  if (T3_INJECTED.some((p) => body.startsWith(p))) return "t3-injected";
  if (body.startsWith(LOCAL_STDOUT) || body.startsWith("<command-") && BUILTIN_COMMANDS.includes(COMMAND_NAME.exec(body)?.[1])) return "local-command";
  return null;
}
function managerMessages(path7, sinceTs) {
  const session = basename(path7 ?? "", ".jsonl").slice(0, 8);
  const out = [];
  const asked = /* @__PURE__ */ new Map();
  for (const o of transcriptRecords(path7)) {
    if (o.type === "assistant") {
      for (const x of o.message.content) if (x?.type === "tool_use" && x.name === ASK_TOOL) asked.set(x.id, x.input?.questions);
      continue;
    }
    if (o.forkedFrom) continue;
    const answers = answersOf(o, asked);
    const written = answers ? answerLine(answers) : recordText(o);
    if (notManager(o, written, answers)) continue;
    const raw = written.trim();
    const id = o.type !== "user" ? o.attachment.source_uuid : answers ? o.uuid : o.promptId;
    const ts = o.timestamp ?? o.attachment?.timestamp;
    if (typeof id !== "string" || sinceTs && ts && ts < sinceTs) continue;
    const parts = messageParts(o, asked);
    out.push({ key: `${session}.${id.slice(0, 8)}`, ts, text: answers ? written : parts.text, raw, parts, ...o.type === "user" ? { promptId: o.promptId, uuid: o.uuid } : {}, steer: o.type === "attachment" });
  }
  return out;
}
function automatedNotices(path7) {
  const session = basename(path7 ?? "", ".jsonl").slice(0, 8);
  const out = [];
  for (const o of transcriptRecords(path7)) {
    if (o.type === "user" && o.origin?.kind === "task-notification" && typeof o.promptId === "string") out.push({ key: `${session}.${o.promptId.slice(0, 8)}`, ts: o.timestamp });
  }
  return out;
}
function promptMessage(path7, sinceTs, prompt) {
  const promptId = prompt?.id;
  const text = (prompt?.text ?? "").trim();
  const all = managerMessages(path7, sinceTs);
  const own = all.findLast((m) => !m.steer && m.promptId === promptId && m.raw === text);
  let running = false;
  const turnSteers = /* @__PURE__ */ new Set();
  if (typeof promptId === "string") for (const o of transcriptRecords(path7)) {
    if (o.promptId === promptId) running = true;
    else if (running && o.type === "attachment" && typeof o.attachment?.source_uuid === "string") turnSteers.add(o.attachment.source_uuid.slice(0, 8));
  }
  const steer = all.findLast((m) => m.steer && m.raw === text && turnSteers.has(m.key.split(".")[1]));
  if (own && steer) return all.indexOf(steer) > all.indexOf(own) ? steer : own;
  if (own || steer || typeof promptId !== "string" || running) return own ?? steer;
  if (notManager({ type: "user", message: { role: "user", content: text } }, text, void 0)) return void 0;
  return { key: `${basename(path7 ?? "", ".jsonl").slice(0, 8)}.${promptId.slice(0, 8)}`, text: text.replace(T3_OTHER_HEADER, "").replace(ATTACH_BOILERPLATE, "").trim(), raw: text, promptId, steer: false };
}
function firstPrompt(path7) {
  if (!path7) return void 0;
  let fd;
  try {
    fd = openSync(path7, "r");
  } catch {
    return void 0;
  }
  try {
    const buf = Buffer.alloc(1 << 16);
    const dec = new StringDecoder("utf8");
    let rest = "";
    for (; ; ) {
      const n = readSync(fd, buf, 0, buf.length, null);
      rest += n ? dec.write(buf.subarray(0, n)) : "\n";
      const lines = rest.split("\n");
      rest = lines.pop();
      for (const l of lines) {
        if (!l.includes('"user"')) continue;
        try {
          const t = promptText(JSON.parse(l));
          if (t !== void 0) return t;
        } catch {
        }
      }
      if (!n) return void 0;
    }
  } finally {
    closeSync(fd);
  }
}
function toolUseTime(transcript, id) {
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
    if (o?.type === "assistant" && Array.isArray(o.message?.content) && o.message.content.some((b) => b?.type === "tool_use" && b.id === id)) return Date.parse(o.timestamp) || null;
  }
  return null;
}
function lastAssistantText(path7) {
  const lines = readFileSync(path7, "utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue;
    let o;
    try {
      o = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (o.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
    const t = o.message.content.filter((x) => x.type === "text").map((x) => x.text).join("\n").trim();
    if (t) return t;
  }
  return void 0;
}
var TAIL_BYTES = 4 << 20;
function tailLines(path7) {
  const size = statSync(path7).size;
  const len = Math.min(size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  const fd = openSync(path7, "r");
  try {
    readSync(fd, buf, 0, len, size - len);
  } finally {
    closeSync(fd);
  }
  return buf.toString("utf8").split("\n");
}
var parseLine = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
function compactState(path7, thread) {
  const lines = tailLines(path7);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.includes('"compact_boundary"')) {
      const o = parseLine(line);
      if (o?.subtype === "compact_boundary" && !o.isSidechain) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1e3 } };
    } else if (line.includes('"/compact"') && line.includes("t3_thread_send")) {
      const content = parseLine(line)?.message?.content;
      if (Array.isArray(content) && content.some((c) => c?.type === "tool_use" && /t3_thread_send$/.test(c.name ?? "") && c.input?.threadId === thread && String(c.input?.message ?? "").trim() === "/compact")) return { queued: true, boundary: null };
    }
  }
  return { queued: false, boundary: null };
}
function latestAgentDispatches(transcriptPath, agentType) {
  if (!transcriptPath || !agentType) return [];
  let text;
  try {
    text = readFileSync(transcriptPath, "utf8");
  } catch {
    return [];
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"tool_use"') || !l.includes('"Agent"')) continue;
    let o;
    try {
      o = JSON.parse(l);
    } catch {
      continue;
    }
    if (o?.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
    const batch = [];
    for (const b of o.message.content) {
      if (b?.type === "tool_use" && b.name === "Agent" && typeof b.id === "string" && b.input?.subagent_type === agentType && typeof b.input?.prompt === "string") {
        batch.push({ id: b.id, prompt: b.input.prompt });
      }
    }
    if (batch.length) return batch;
  }
  return [];
}
function claudeTranscript(ref) {
  return {
    ref,
    sessionKey: basename(ref, ".jsonl").slice(0, 8),
    firstPrompt: () => firstPrompt(ref),
    managerMessages: (sinceTs) => managerMessages(ref, sinceTs),
    automatedNotices: () => automatedNotices(ref),
    promptMessage: (sinceTs, prompt) => promptMessage(ref, sinceTs, prompt),
    completions: () => completions(ref),
    toolUseTime: (useId) => toolUseTime(ref, useId),
    lastAssistantText: () => lastAssistantText(ref),
    compactState: (thread) => compactState(ref, thread)
  };
}

// plugins/agent-pm-kit/lib/platform/codex-transcript.ts
import { closeSync as closeSync2, openSync as openSync2, readFileSync as readFileSync2, readSync as readSync2, statSync as statSync2 } from "node:fs";
import { basename as basename2 } from "node:path";
import { StringDecoder as StringDecoder2 } from "node:string_decoder";
var CHUNK_BYTES = 1 << 16;
var TAIL_BYTES2 = 4 << 20;
function stripWinLongPrefix(ref) {
  return ref.startsWith("\\\\?\\") ? ref.slice(4) : ref;
}
function codexSessionKey(ref) {
  return basename2(stripWinLongPrefix(ref).replaceAll("\\", "/"), ".jsonl").slice(-8);
}
function itemText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => part && typeof part === "object" && typeof part.text === "string" ? part.text : "").filter(Boolean).join("\n");
}
function rolloutFirstPrompt(path7) {
  if (!path7) return void 0;
  const clean = stripWinLongPrefix(path7);
  let fd;
  try {
    fd = openSync2(clean, "r");
  } catch {
    return void 0;
  }
  try {
    const buf = Buffer.alloc(CHUNK_BYTES);
    const dec = new StringDecoder2("utf8");
    let rest = "";
    for (; ; ) {
      const n = readSync2(fd, buf, 0, buf.length, null);
      rest += n ? dec.write(buf.subarray(0, n)) : "\n";
      const lines = rest.split("\n");
      rest = lines.pop();
      for (const l of lines) {
        if (!l.includes('"UserMessage"')) continue;
        let o;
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
      if (!n) return void 0;
    }
  } finally {
    closeSync2(fd);
  }
}
function lastAssistantText2(path7) {
  const clean = stripWinLongPrefix(path7);
  let text;
  try {
    text = readFileSync2(clean, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return void 0;
    throw e;
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"task_complete"') && !line.includes('"AgentMessage"')) continue;
    let o;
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
  return void 0;
}
function tailLines2(path7) {
  let size;
  try {
    size = statSync2(path7).size;
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const len = Math.min(size, TAIL_BYTES2);
  const buf = Buffer.alloc(len);
  const fd = openSync2(path7, "r");
  try {
    readSync2(fd, buf, 0, len, size - len);
  } finally {
    closeSync2(fd);
  }
  return buf.toString("utf8").split("\n");
}
var parseLine2 = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};
function compactState2(path7, _thread) {
  const lines = tailLines2(stripWinLongPrefix(path7));
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"compacted"') && !line.includes('"ContextCompaction"')) continue;
    const o = parseLine2(line);
    const isBoundary = o?.type === "compacted" || o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "ContextCompaction";
    if (isBoundary) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1e3 } };
  }
  return { queued: false, boundary: null };
}
function* userMessages(path7) {
  let lines;
  try {
    lines = readFileSync2(path7, "utf8").split("\n");
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  for (const l of lines) {
    if (!l.includes('"UserMessage"')) continue;
    const o = parseLine2(l);
    if (o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "UserMessage") yield { o, item: o.payload.item, text: itemText(o.payload.item.content) };
  }
}
function managerMessages2(path7, sinceTs) {
  const session = codexSessionKey(path7);
  const out = [];
  for (const { o, item, text } of userMessages(path7)) {
    const id = item.id;
    const tail = typeof id === "string" ? id.slice(-8) : "";
    if (!/^[0-9a-f]{8}$/.test(tail) || sinceTs && o.timestamp && o.timestamp < sinceTs || textReason(text)) continue;
    const parts = textParts(text);
    const turnId = o.payload?.turn_id;
    out.push({ key: `${session}.${tail}`, ts: o.timestamp, text: parts.text, raw: text.trim(), parts, ...typeof turnId === "string" ? { promptId: turnId } : {}, steer: false });
  }
  return out;
}
function promptMessage2(path7, sinceTs, prompt) {
  if (typeof prompt?.id !== "string") return void 0;
  const text = (prompt.text ?? "").trim();
  return managerMessages2(path7, sinceTs).findLast((m) => m.promptId === prompt.id && m.raw === text);
}
function completions2(path7) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const { text } of userMessages(path7)) {
    if (!text.startsWith("Delegated task ")) continue;
    const { id, status, consult } = relayCompletion(text);
    if (!id || !status || seen.has(`${id} ${status}`)) continue;
    seen.add(`${id} ${status}`);
    out.push(consult ? { id, status, consult } : { id, status });
  }
  return out;
}
function toolUseTime2(path7, useId) {
  if (!useId) return null;
  let lines;
  try {
    lines = readFileSync2(path7, "utf8").split("\n");
  } catch {
    return null;
  }
  for (const l of lines) {
    if (!l.includes(useId)) continue;
    const o = parseLine2(l);
    const p = o?.payload;
    if (o?.type === "response_item" && (p?.type === "function_call" || p?.type === "custom_tool_call") && p.call_id === useId) return Date.parse(o.timestamp) || null;
  }
  return null;
}
function codexTranscript(ref, fallbackPrompt) {
  const cleanRef = stripWinLongPrefix(ref);
  return {
    ref: cleanRef,
    sessionKey: codexSessionKey(cleanRef),
    firstPrompt: () => {
      const fromFile = rolloutFirstPrompt(cleanRef);
      if (fromFile !== void 0) return fromFile;
      if (fallbackPrompt === void 0) return void 0;
      const stripped = stripSenderHeader(fallbackPrompt).trim();
      return stripped || void 0;
    },
    managerMessages: (sinceTs) => managerMessages2(cleanRef, sinceTs),
    automatedNotices: () => [],
    // no task-notification origin in a rollout (none seen in C0)
    promptMessage: (sinceTs, prompt) => promptMessage2(cleanRef, sinceTs, prompt),
    completions: () => completions2(cleanRef),
    toolUseTime: (useId) => toolUseTime2(cleanRef, useId),
    lastAssistantText: () => lastAssistantText2(cleanRef),
    compactState: (thread) => compactState2(cleanRef, thread)
  };
}

// plugins/agent-pm-kit/lib/platform/antigravity-transcript.ts
var CHUNK_BYTES2 = 1 << 16;
var T3_CLOSE = "</t3_code_instructions>";
var USER_OPEN = "<user_request>";
var USER_CLOSE = "</user_request>";
function unwrapT3(text) {
  let s = text.trim();
  const outer = /^<USER_REQUEST>\r?\n?([\s\S]*)\r?\n?<\/USER_REQUEST>(?:\s*<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>)?$/.exec(s);
  if (outer) s = outer[1].trim();
  const t3End = s.indexOf(T3_CLOSE);
  const from = t3End >= 0 ? t3End + T3_CLOSE.length : 0;
  const open = s.indexOf(USER_OPEN, from);
  const close = open >= 0 ? s.lastIndexOf(USER_CLOSE) : -1;
  if (open >= 0 && close > open && (t3End >= 0 || s.slice(0, open).trim() === "")) {
    s = s.slice(open + USER_OPEN.length, close);
  }
  return s.trim();
}
function stripT3Wrapper(text) {
  return stripSenderHeader(unwrapT3(text)).trim();
}
function antigravitySessionKey(ref, conversationId) {
  if (conversationId) return conversationId.slice(0, 8);
  const norm = stripWinLongPrefix(ref).replaceAll("\\", "/");
  const m = /\/brain\/([^/]+)\/\.system_generated\/logs\/[^/]+$/.exec(norm);
  return (m ? m[1] : basename3(norm, ".jsonl")).slice(0, 8);
}
function cliTranscriptPath(session, homeDir = home()) {
  return path.join(homeDir, ".gemini", "antigravity-cli", "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
}
function decodeArg(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
async function escalationsSince(file, started) {
  const clean = stripWinLongPrefix(file);
  if (!existsSync(clean)) return null;
  const startedS = Math.floor(Date.parse(started) / 1e3);
  const escalations = [];
  const lines = createInterface({ input: createReadStream(clean), crlfDelay: Infinity });
  for await (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (Date.parse(String(row?.created_at)) / 1e3 < startedS || !Array.isArray(row?.tool_calls)) continue;
    for (const call of row.tool_calls) {
      if (call?.name !== "run_command" || decodeArg(call.args?.BypassSandbox) !== true) continue;
      escalations.push(String(decodeArg(call.args?.CommandLine) ?? JSON.stringify(call.args)));
    }
  }
  return escalations;
}
function firstPrompt2(file) {
  if (!file) return void 0;
  const clean = stripWinLongPrefix(file);
  let fd;
  try {
    fd = openSync3(clean, "r");
  } catch {
    return void 0;
  }
  try {
    const buf = Buffer.alloc(CHUNK_BYTES2);
    const dec = new StringDecoder3("utf8");
    let rest = "";
    for (; ; ) {
      const n = readSync3(fd, buf, 0, buf.length, null);
      rest += n ? dec.write(buf.subarray(0, n)) : "\n";
      const lines = rest.split("\n");
      rest = lines.pop();
      for (const l of lines) {
        if (!l.includes('"USER_INPUT"')) continue;
        let o;
        try {
          o = JSON.parse(l);
        } catch {
          continue;
        }
        if (o?.type === "USER_INPUT" && typeof o.content === "string") {
          const text = stripT3Wrapper(o.content);
          if (text) return text;
        }
      }
      if (!n) return void 0;
    }
  } finally {
    closeSync3(fd);
  }
}
function readLinesOrNull(file) {
  const clean = stripWinLongPrefix(file);
  try {
    return readFileSync3(clean, "utf8").split("\n");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
function lastAssistantText3(file) {
  const lines = readLinesOrNull(file);
  if (!lines) return void 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"PLANNER_RESPONSE"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o?.type === "PLANNER_RESPONSE" && typeof o.content === "string") {
      const t = o.content.trim();
      if (t) return t;
    }
  }
  return void 0;
}
function stepHex(stepIndex) {
  if (typeof stepIndex !== "number" || !Number.isInteger(stepIndex) || stepIndex < 0 || stepIndex > 4294967295) return null;
  return stepIndex.toString(16).padStart(8, "0");
}
function* userInputs(file) {
  const lines = readLinesOrNull(file);
  if (!lines) return;
  for (const line of lines) {
    if (!line.includes('"USER_INPUT"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o?.type === "USER_INPUT" && typeof o.content === "string") yield { o, inner: unwrapT3(o.content) };
  }
}
function managerMessages3(file, sinceTs, conversationId) {
  const session = antigravitySessionKey(file, conversationId);
  const out = [];
  for (const { o, inner } of userInputs(file)) {
    const tail = stepHex(o.step_index);
    const ts = typeof o.created_at === "string" ? o.created_at : void 0;
    if (!tail || !inner || sinceTs && ts && ts < sinceTs || textReason(inner)) continue;
    const parts = textParts(inner);
    out.push({ key: `${session}.${tail}`, ts, text: parts.text, raw: inner, parts, steer: false });
  }
  return out;
}
function parseRelay(inner) {
  const body = stripSenderHeader(inner).trim();
  if (!body.startsWith("Delegated task ")) return null;
  const { id, status, consult } = relayCompletion(body);
  return id && status ? consult ? { id, status, consult } : { id, status } : null;
}
function automatedNotices2(file, conversationId) {
  const session = antigravitySessionKey(file, conversationId);
  const out = [];
  for (const { o, inner } of userInputs(file)) {
    const tail = stepHex(o.step_index);
    if (!tail || stripSenderHeader(inner) === inner && !parseRelay(inner)) continue;
    out.push({ key: `${session}.${tail}`, ts: typeof o.created_at === "string" ? o.created_at : void 0 });
  }
  return out;
}
function promptMessage3(file, sinceTs, prompt, conversationId) {
  const rawPrompt = prompt?.text;
  if (typeof rawPrompt !== "string") return void 0;
  const innerPrompt = unwrapT3(rawPrompt);
  if (!innerPrompt || textReason(innerPrompt)) return void 0;
  const text = stripSenderHeader(innerPrompt).trim();
  let lastInner;
  for (const { inner } of userInputs(file)) lastInner = inner;
  if (lastInner !== void 0 && textReason(lastInner) && stripSenderHeader(lastInner).trim() === text) return void 0;
  return managerMessages3(file, sinceTs, conversationId).findLast((m) => m.raw === text);
}
function completions3(file) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const { inner } of userInputs(file)) {
    const c = parseRelay(inner);
    if (!c || seen.has(`${c.id} ${c.status}`)) continue;
    seen.add(`${c.id} ${c.status}`);
    out.push(c);
  }
  return out;
}
function toolUseTime3(file, useId) {
  if (!useId) return null;
  const lines = readLinesOrNull(file);
  if (!lines) return null;
  for (const line of lines) {
    if (!line.includes(useId) || !line.includes('"PLANNER_RESPONSE"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o?.type !== "PLANNER_RESPONSE" || !Array.isArray(o.tool_calls)) continue;
    if (o.tool_calls.some((c) => c?.id === useId || c?.call_id === useId)) {
      return Date.parse(String(o.created_at)) || null;
    }
  }
  return null;
}
function compactState3(_file, _thread) {
  return { queued: false, boundary: null };
}
function antigravityTranscript(ref, fallbackPrompt, conversationId) {
  const cleanRef = stripWinLongPrefix(ref);
  return {
    ref: cleanRef,
    sessionKey: antigravitySessionKey(cleanRef, conversationId),
    firstPrompt: () => {
      const fromFile = firstPrompt2(cleanRef);
      if (fromFile !== void 0) return fromFile;
      if (fallbackPrompt === void 0) return void 0;
      return stripT3Wrapper(fallbackPrompt) || void 0;
    },
    managerMessages: (sinceTs) => managerMessages3(cleanRef, sinceTs, conversationId),
    automatedNotices: () => automatedNotices2(cleanRef, conversationId),
    promptMessage: (sinceTs, prompt) => promptMessage3(cleanRef, sinceTs, prompt, conversationId),
    completions: () => completions3(cleanRef),
    toolUseTime: (useId) => toolUseTime3(cleanRef, useId),
    lastAssistantText: () => lastAssistantText3(cleanRef),
    compactState: (thread) => compactState3(cleanRef, thread)
  };
}

// plugins/agent-pm-kit/lib/platform/shell-reads.ts
import fs from "node:fs";
import path2 from "node:path";
var UNSAFE = /[$`|&;<>(){}*?[\]~#]/;
var WIN = process.platform === "win32";
function hostPath(p) {
  if (typeof p !== "string" || p === "" || p.includes("\0")) return void 0;
  if (!WIN) return p;
  const m = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/.exec(p);
  if (m) return `${m[1].toUpperCase()}:\\${(m[2] ?? "").replace(/\//g, "\\")}`;
  if (/^[\\/]/.test(p) && !/^[\\/]{2}[^\\/]/.test(p)) return void 0;
  if (/^[A-Za-z]:(?![\\/])/.test(p)) return void 0;
  return p;
}
function resolveIn(base, p) {
  const h = hostPath(p);
  return h === void 0 ? void 0 : path2.resolve(base, h);
}
function usableCwd(p) {
  const h = hostPath(p);
  return h !== void 0 && path2.isAbsolute(h) ? h : void 0;
}
function isFile(p) {
  try {
    return fs.statSync(p, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}
function words(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === " " || s[i] === "	") {
      i++;
      continue;
    }
    let w = "";
    if (s[i] === "'" || s[i] === '"') {
      const end = s.indexOf(s[i], i + 1);
      if (end < 0) return void 0;
      const body = s.slice(i + 1, end);
      if (s[i] === '"' && /[$`]/.test(body)) return void 0;
      w = body;
      i = end + 1;
      if (i < s.length && s[i] !== " " && s[i] !== "	") return void 0;
    } else {
      while (i < s.length && s[i] !== " " && s[i] !== "	") {
        const c = s[i];
        if (c === "'" || c === '"' || UNSAFE.test(c)) return void 0;
        if (c === "@" && w === "") return void 0;
        if (c === "\\" && /[ \t]/.test(s[i + 1] ?? "")) return void 0;
        w += c;
        i++;
      }
    }
    out.push(w);
  }
  return out;
}
function getContent(args) {
  let flag = false;
  const ops = [];
  for (const a of args) {
    if (/^-literalpath$/i.test(a)) {
      if (flag) return void 0;
      flag = true;
    } else if (a.startsWith("-")) {
      return void 0;
    } else {
      ops.push(a);
    }
  }
  return ops;
}
function cat(args) {
  if (args[0] === "--") return args.slice(1);
  return args.some((a) => a.startsWith("-")) ? void 0 : args;
}
function sed(args) {
  if (args[0] !== "-n" || !/^\d+(,\d+)?p$/.test(args[1] ?? "")) return void 0;
  const rest = args.slice(2);
  return rest.some((a) => a.startsWith("-")) ? void 0 : rest;
}
function rg(args) {
  let i = args[0] === "-n" ? 1 : 0;
  if (args[i] === "--") i++;
  else if (args[i]?.startsWith("-")) return void 0;
  const rest = args.slice(i + 1);
  return rest.some((a) => a.startsWith("-")) ? void 0 : rest;
}
var SHELL = /* @__PURE__ */ new Map([
  ["get-content", getContent],
  ["cat", cat],
  ["sed", sed],
  ["rg", rg]
]);
var CWD_VERBS = /* @__PURE__ */ new Set(["cd", "chdir", "pushd", "popd", "set-location", "sl", "push-location", "pop-location"]);
function andSegments(s) {
  const out = [];
  let quote = "";
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === "&" && s[i + 1] === "&") {
      out.push(s.slice(start, i));
      start = i + 2;
      i++;
    }
  }
  out.push(s.slice(start));
  return out;
}
function shellFiles(command, base) {
  if (typeof command !== "string" || /[\r\n]/.test(command)) return [];
  const pieces = [];
  for (const seg of andSegments(command)) {
    const w = words(seg);
    if (!w?.length || CWD_VERBS.has(w[0].toLowerCase())) return [];
    pieces.push(w);
  }
  const files = /* @__PURE__ */ new Set();
  for (const w of pieces) {
    const ops = SHELL.get(w[0].toLowerCase())?.(w.slice(1));
    if (!ops) continue;
    for (const op of ops) {
      const f = resolveIn(base, op);
      if (f !== void 0 && isFile(f)) files.add(f);
    }
  }
  return [...files];
}

// plugins/agent-pm-kit/lib/platform/tools.json
var tools_default = {
  claude: {
    "dispatch-native": ["Agent"],
    "dispatch-t3": ["mcp__t3-code__delegate_task"],
    "cancel-t3": ["mcp__t3-code__task_cancel"],
    "pending-t3": ["mcp__t3-code__t3_pending_request"],
    "send-t3": ["mcp__t3-code__t3_thread_send"],
    read: ["Read", "Bash", "PowerShell"],
    edit: ["Edit", "Write", "MultiEdit"]
  },
  codex: {
    "dispatch-native": [],
    "dispatch-t3": ["mcp__t3_code_direct__delegate_task"],
    "cancel-t3": ["mcp__t3_code_direct__task_cancel"],
    "pending-t3": ["mcp__t3_code_direct__t3_pending_request"],
    "send-t3": ["mcp__t3_code_direct__t3_thread_send"],
    read: ["Bash"],
    edit: ["apply_patch"]
  },
  antigravity: {
    "dispatch-native": [],
    "dispatch-t3": ["mcp_t3-code_delegate_task", "mcp_t3-code_tool_call", "call_mcp_tool"],
    "cancel-t3": ["mcp_t3-code_task_cancel", "mcp_t3-code_tool_call", "call_mcp_tool"],
    "pending-t3": ["mcp_t3-code_t3_pending_request", "mcp_t3-code_tool_call", "call_mcp_tool"],
    "send-t3": ["mcp_t3-code_t3_thread_send", "mcp_t3-code_tool_call", "call_mcp_tool"],
    read: ["read_file", "run_command"],
    edit: ["edit_file", "write_file"]
  }
};

// plugins/agent-pm-kit/lib/platform/antigravity.ts
var sessionEnv = PLATFORM_SESSION_ENV.antigravity;
var sandboxed = true;
var workerNoteLines = [
  "WSL: run WSL commands as `wsl.exe -d <distro> -e ...` with the sandbox-exit request; read WSL files the same way (`wsl.exe -d <distro> -e cat <linux path>`), never with the file-read tool on a `\\\\wsl.localhost\\` path (it prompts the manager)."
];
var tools = tools_default.antigravity;
var T3_TOOL_KIND = {
  delegate_task: "dispatch-t3",
  task_cancel: "cancel-t3",
  t3_pending_request: "pending-t3",
  t3_thread_send: "send-t3"
};
var TOOL_KIND = new Map(
  Object.entries(tools).flatMap(([kind, names]) => names.filter((n) => n !== "call_mcp_tool" && n !== "mcp_t3-code_tool_call").map((name) => [name, kind]))
);
function parseJsonValue(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return void 0;
  }
}
function resolveTool(name, args) {
  if (!name) return { kind: null, input: args };
  if (name === "call_mcp_tool") {
    const a = args;
    if (a?.ServerName !== "t3-code") return { kind: null, input: args };
    if (typeof a.ToolName === "string" && a.ToolName in T3_TOOL_KIND) {
      return { kind: T3_TOOL_KIND[a.ToolName], input: parseJsonValue(a.Arguments) };
    }
    if (a.ToolName === "tool_call") {
      const inner = parseJsonValue(a.Arguments);
      const target = inner?.name;
      if (typeof target === "string" && target in T3_TOOL_KIND) {
        return { kind: T3_TOOL_KIND[target], input: parseJsonValue(inner?.arguments) };
      }
    }
    return { kind: null, input: args };
  }
  if (name === "mcp_t3-code_tool_call") {
    const a = args;
    const target = a?.name;
    if (typeof target === "string" && target in T3_TOOL_KIND) {
      return { kind: T3_TOOL_KIND[target], input: parseJsonValue(a?.arguments) };
    }
    return { kind: null, input: args };
  }
  return { kind: TOOL_KIND.get(name) ?? null, input: args };
}
var FILE_PATH_TOOLS = /* @__PURE__ */ new Set(["read_file", "edit_file", "write_file"]);
function touchedPaths(p) {
  if (p.hookEventName !== "PostToolUse" || !p.toolCall?.name) return [];
  const name = p.toolCall.name;
  const args = p.toolCall.args ?? {};
  if (FILE_PATH_TOOLS.has(name)) {
    const direct = hostPath(args.Path);
    if (direct !== void 0 && path3.isAbsolute(direct)) return [path3.resolve(direct)];
    const cwd = usableCwd(p.cwd);
    const resolved = cwd === void 0 ? void 0 : resolveIn(cwd, args.Path);
    return resolved === void 0 ? [] : [resolved];
  }
  if (name === "run_command") {
    const cwd = usableCwd(p.cwd);
    return cwd === void 0 ? [] : shellFiles(args.CommandLine, cwd);
  }
  return [];
}
function mapEventName(platformEvent, invocationNum) {
  switch (platformEvent) {
    case "SessionStart":
      return "SessionStart";
    case "PreInvocation":
      return invocationNum === 0 ? "UserPromptSubmit" : void 0;
    case "PreToolUse":
      return "PreToolUse";
    case "PostToolUse":
      return "PostToolUse";
    case "Stop":
      return "Stop";
    default:
      return void 0;
  }
}
var KNOWN_EVENTS = /* @__PURE__ */ new Set(["SessionStart", "PreInvocation", "PostInvocation", "PreToolUse", "PostToolUse", "Stop"]);
function eventOf(platformEvent, payload) {
  if (!KNOWN_EVENTS.has(platformEvent)) return null;
  const mapped = mapEventName(platformEvent, payload.invocationNum);
  if (!mapped) return [];
  const normalized = payload.hookEventName == null ? { ...payload, hookEventName: platformEvent } : payload;
  return [{ event: mapped, payload: normalized }];
}
function readEvent(stdin) {
  const parsed = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for Antigravity hook input");
  }
  const p = parsed;
  const event = mapEventName(p.hookEventName, p.invocationNum);
  const hasTool = p.toolCall != null || p.result !== void 0;
  const tc = p.toolCall;
  const resolved = hasTool ? resolveTool(tc?.name, tc?.args) : null;
  return {
    platform: "antigravity",
    event,
    sessionId: p.conversationId ?? null,
    cwd: p.cwd ?? null,
    source: event === "SessionStart" ? "startup" : null,
    prompt: p.lastUserInput == null ? null : { text: stripT3Wrapper(p.lastUserInput), id: null },
    tool: hasTool ? { name: tc?.name ?? null, kind: resolved.kind, input: resolved.input, response: p.result, useId: tc?.id ?? null, paths: touchedPaths(p) } : null,
    // Subagents (rootConversationId != conversationId) are workers only when their prompt holds a brief; setting subagent.id would force Worker unconditionally in sticky.role.
    subagent: null,
    stopActive: Boolean(p.continuationActive),
    lastAssistantText: null,
    transcript: p.transcriptPath == null ? null : antigravityTranscript(p.transcriptPath, p.lastUserInput, p.conversationId),
    model: typeof p.modelName === "string" ? p.modelName : null
  };
}
function render(output) {
  switch (output.kind) {
    case "text":
      return output.text;
    case "context":
      return output.event === "PostToolUse" ? JSON.stringify({ overwriteResult: output.text }) : JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: output.text } }] });
    case "block":
      return JSON.stringify({ decision: "continue", reason: output.reason });
    case "deny":
      return JSON.stringify({ decision: "deny", reason: output.reason });
    case "notice":
      return JSON.stringify({ injectSteps: [{ errorMessage: { userMessage: output.message } }] });
  }
}
function merge(outputs, event, payload) {
  let blocked = false;
  const reasons = [];
  const denials = [];
  const notices = [];
  const contexts = [];
  const texts = [];
  for (const raw of outputs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      texts.push(trimmed);
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      texts.push(trimmed);
      continue;
    }
    const o = parsed;
    if (o.decision === "continue") {
      blocked = true;
      if (typeof o.reason === "string" && o.reason) reasons.push(o.reason);
    } else if (o.decision === "deny") {
      if (typeof o.reason === "string" && o.reason) denials.push(o.reason);
    }
    if (typeof o.overwriteResult === "string" && o.overwriteResult) {
      contexts.push(o.overwriteResult);
    }
    if (Array.isArray(o.injectSteps)) {
      for (const step of o.injectSteps) {
        if (step === null || typeof step !== "object") continue;
        const s = step;
        const sys = s.systemMessage?.systemMessage;
        if (typeof sys === "string" && sys) contexts.push(sys);
        const err = s.errorMessage?.userMessage;
        if (typeof err === "string" && err) notices.push(err);
      }
    }
  }
  const allContexts = [...contexts, ...texts];
  const injectable = event === "SessionStart" || event === "UserPromptSubmit";
  if (notices.length > 0 && !injectable) {
    hookError("antigravity:merge", new Error(`dropped notice on non-injectable event ${event}: ${notices.join("; ")}`));
  }
  const out = {};
  if (blocked) {
    out.decision = "continue";
    out.reason = reasons.join("\n\n");
  } else if (denials.length > 0) {
    out.decision = "deny";
    out.reason = denials.join("\n\n");
  }
  if (event === "PostToolUse" && allContexts.length > 0) {
    const orig = typeof payload?.result === "string" ? payload.result : "";
    const note = allContexts.join("\n\n");
    out.overwriteResult = orig ? `${orig}

${note}` : note;
  } else if (injectable) {
    const steps = [];
    if (allContexts.length > 0) steps.push({ systemMessage: { systemMessage: allContexts.join("\n\n") } });
    if (notices.length > 0) steps.push({ errorMessage: { userMessage: notices.join("\n") } });
    if (steps.length > 0) out.injectSteps = steps;
  }
  return Object.keys(out).length === 0 ? "" : JSON.stringify(out);
}
function replyIsRead2(_env = process.env) {
  return true;
}
function configDir(_env = process.env) {
  return path3.join(home(), ".gemini", "config");
}
function quotaGroup(model) {
  const m = (model ?? "").toLowerCase();
  if (m.includes("gemini")) return "Gemini Models";
  if (m.includes("claude") || m.includes("gpt")) return "Claude and GPT models";
  return "(no group)";
}
function sessionAccount(ev) {
  return { acct: quotaGroup(ev.model), cfg: path3.basename(configDir()) };
}
var PROJECT_MDS = ["AGENTS.md", path3.join(".agents", "AGENTS.md"), "GEMINI.md"];
function ruleFiles(cwd, env = process.env) {
  const user = path3.resolve(configDir(env), "AGENTS.md");
  const project = [];
  for (let d = path3.resolve(cwd); ; d = path3.dirname(d)) {
    project.unshift(...PROJECT_MDS.map((f) => path3.join(d, f)).filter((f) => path3.resolve(f) !== user && fs2.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path3.dirname(d) === d) return { user, project };
  }
}
function transcriptAt(ref) {
  return antigravityTranscript(ref);
}
var editHooksAtPostToolUse = true;
var projectRulesByHook = false;
var adapter = { projectRulesByHook, editHooksAtPostToolUse, sandboxed, workerNoteLines, readEvent, eventOf, render, tools, sessionEnv, merge, replyIsRead: replyIsRead2, configDir, ruleFiles, transcriptAt, sessionAccount };

// plugins/agent-pm-kit/lib/platform/claude.ts
var claude_exports = {};
__export(claude_exports, {
  configDir: () => configDir2,
  readEvent: () => readEvent2,
  render: () => render2,
  replyIsRead: () => replyIsRead3,
  ruleFiles: () => ruleFiles2,
  sandboxed: () => sandboxed2,
  sessionEnv: () => sessionEnv2,
  tools: () => tools2,
  transcriptAt: () => transcriptAt2
});
import fs3 from "node:fs";
import path4 from "node:path";
var sessionEnv2 = PLATFORM_SESSION_ENV.claude;
var sandboxed2 = false;
var tools2 = tools_default.claude;
var TOOL_KIND2 = new Map(
  Object.entries(tools2).flatMap(([kind, names]) => names.map((name) => [name, kind]))
);
function filePaths(input) {
  const fp = input?.file_path;
  return typeof fp === "string" && fp !== "" ? [fp] : [];
}
function toolPaths(name, input, cwd) {
  if (name !== "Bash" && name !== "PowerShell") return filePaths(input);
  const base = usableCwd(cwd);
  const command = input?.command;
  return base === void 0 ? [] : shellFiles(command, base);
}
function readEvent2(stdin) {
  const parsed = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for Claude hook input");
  }
  const p = parsed;
  const hasTool = p.tool_name != null || p.tool_input != null || p.tool_response != null || p.tool_use_id != null;
  return {
    platform: "claude",
    event: p.hook_event_name,
    sessionId: p.session_id ?? null,
    cwd: p.cwd ?? null,
    source: p.source ?? null,
    prompt: p.prompt == null && p.prompt_id == null ? null : { text: p.prompt ?? "", id: p.prompt_id ?? null },
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : TOOL_KIND2.get(p.tool_name) ?? null, input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null, paths: toolPaths(p.tool_name, p.tool_input, p.cwd ?? null) } : null,
    subagent: p.agent_id == null && p.agent_type == null && p.agent_transcript_path == null ? null : {
      id: p.agent_id ?? null,
      type: typeof p.agent_type === "string" ? p.agent_type : null,
      ...typeof p.agent_transcript_path === "string" && p.agent_transcript_path ? { transcriptRef: p.agent_transcript_path } : {}
    },
    stopActive: Boolean(p.stop_hook_active),
    lastAssistantText: p.last_assistant_message ?? null,
    transcript: p.transcript_path == null ? null : claudeTranscript(p.transcript_path),
    model: typeof p.model === "string" ? p.model : null
  };
}
function render2(output) {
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
var PRINT_ENTRYPOINT = "sdk-cli";
function replyIsRead3(env = process.env) {
  return Boolean(env.T3CODE_THREAD_ID) || env.CLAUDE_CODE_ENTRYPOINT !== PRINT_ENTRYPOINT;
}
function configDir2(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? path4.resolve(env.CLAUDE_CONFIG_DIR) : path4.join(home(), ".claude");
}
var PROJECT_MDS2 = ["CLAUDE.md", path4.join(".claude", "CLAUDE.md"), "CLAUDE.local.md"];
function ruleFiles2(cwd, env = process.env) {
  const user = path4.resolve(configDir2(env), "CLAUDE.md");
  const project = [];
  for (let d = path4.resolve(cwd); ; d = path4.dirname(d)) {
    project.unshift(...PROJECT_MDS2.map((f) => path4.join(d, f)).filter((f) => path4.resolve(f) !== user && fs3.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path4.dirname(d) === d) return { user, project };
  }
}
function transcriptAt2(ref) {
  return claudeTranscript(ref);
}

// plugins/agent-pm-kit/lib/platform/codex.ts
var codex_exports = {};
__export(codex_exports, {
  CODEX_ACCT: () => CODEX_ACCT,
  adapter: () => adapter2,
  configDir: () => configDir3,
  eventOf: () => eventOf2,
  merge: () => merge2,
  projectRulesByHook: () => projectRulesByHook2,
  readEvent: () => readEvent3,
  render: () => render3,
  replyIsRead: () => replyIsRead4,
  ruleFiles: () => ruleFiles3,
  sandboxed: () => sandboxed3,
  sessionAccount: () => sessionAccount2,
  sessionEnv: () => sessionEnv3,
  tools: () => tools3,
  transcriptAt: () => transcriptAt3
});
import fs4 from "node:fs";
import path5 from "node:path";
var sessionEnv3 = PLATFORM_SESSION_ENV.codex;
var sandboxed3 = true;
var tools3 = tools_default.codex;
var TOOL_KIND3 = new Map(
  Object.entries(tools3).flatMap(([kind, names]) => names.map((name) => [name, kind]))
);
var PATH_EVENTS = /* @__PURE__ */ new Map([
  ["apply_patch", /* @__PURE__ */ new Set(["PreToolUse", "PostToolUse"])],
  ["Bash", /* @__PURE__ */ new Set(["PostToolUse"])]
]);
function patchFiles(command, base) {
  if (typeof command !== "string") return [];
  const lines = command.split("\n").map((l) => l.replace(/\r$/, ""));
  let first = 0;
  while (first < lines.length && lines[first].trim() === "") first++;
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === "") last--;
  if (first > last || lines[first].trim() !== "*** Begin Patch" || lines[last].trim() !== "*** End Patch") return [];
  const paths = /* @__PURE__ */ new Set();
  let movable = false;
  for (const line of lines.slice(first + 1, last)) {
    const header = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line);
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (header) {
      paths.add(header[1].trim());
      movable = line.startsWith("*** Update File:");
    } else {
      if (move && movable) paths.add(move[1].trim());
      movable = false;
    }
  }
  const files = /* @__PURE__ */ new Set();
  for (const p of paths) {
    const f = resolveIn(base, p);
    if (f !== void 0) files.add(f);
  }
  return [...files];
}
function touchedPaths2(p) {
  const name = p.tool_name ?? "";
  const allowed = PATH_EVENTS.get(name);
  if (allowed === void 0 || !p.hook_event_name || !allowed.has(p.hook_event_name)) return [];
  if (name === "apply_patch" && p.tool_target_is_remote === true) return [];
  const cwd = usableCwd(p.cwd);
  if (cwd === void 0) return [];
  const input = p.tool_input ?? {};
  const base = input.workdir == null ? cwd : resolveIn(cwd, input.workdir);
  if (base === void 0) return [];
  return name === "apply_patch" ? patchFiles(input.command, base) : shellFiles(input.command, base);
}
function readEvent3(stdin) {
  const parsed = JSON.parse(stdin || "{}");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SyntaxError("Expected a JSON object for Codex hook input");
  }
  const p = parsed;
  const hasTool = p.tool_name != null || p.tool_input != null || p.tool_response != null || p.tool_use_id != null;
  return {
    platform: "codex",
    event: p.hook_event_name,
    sessionId: p.session_id ?? null,
    cwd: p.cwd ?? null,
    source: p.source ?? null,
    prompt: p.prompt == null ? null : { text: p.prompt, id: p.turn_id ?? null },
    // turn_id = the rollout UserMessage's payload turn_id (promptMessage)
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : TOOL_KIND3.get(p.tool_name) ?? null, input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null, paths: touchedPaths2(p) } : null,
    subagent: null,
    stopActive: Boolean(p.stop_hook_active),
    lastAssistantText: p.last_assistant_message ?? null,
    transcript: p.transcript_path == null ? null : codexTranscript(p.transcript_path, p.prompt),
    model: typeof p.model === "string" ? p.model : null
  };
}
function render3(output) {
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
function merge2(outputs, event, _payload) {
  let blocked = false;
  const reasons = [];
  const denials = [];
  const notices = [];
  const contexts = [];
  const texts = [];
  let hasJson = false;
  for (const raw of outputs) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      texts.push(trimmed);
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      texts.push(trimmed);
      continue;
    }
    const o = parsed;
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
      const { additionalContext: ctx, permissionDecision, permissionDecisionReason: why } = hso;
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
  const out = {};
  if (blocked) {
    out.decision = "block";
    out.reason = reasons.join("\n\n");
  }
  if (notices.length > 0) out.systemMessage = notices.join("\n");
  if (contexts.length > 0 || denials.length > 0) {
    out.hookSpecificOutput = {
      hookEventName: event,
      ...denials.length > 0 ? { permissionDecision: "deny", permissionDecisionReason: denials.join("\n\n") } : {},
      ...contexts.length > 0 ? { additionalContext: contexts.join("\n\n") } : {}
    };
  }
  return JSON.stringify(out);
}
function eventOf2(platformEvent, payload) {
  if (!HOOK_EVENT_NAMES.includes(platformEvent)) return null;
  const event = platformEvent;
  const normalized = payload.hook_event_name == null ? { ...payload, hook_event_name: event } : payload;
  if (event === "SessionStart" && normalized.source === "startup") return [];
  if (event === "UserPromptSubmit") {
    const tp = normalized.transcript_path;
    if (typeof tp === "string" && tp && rolloutFirstPrompt(stripWinLongPrefix(tp)) === void 0) {
      return [
        { event: "SessionStart", payload: { ...normalized, hook_event_name: "SessionStart", source: "startup" } },
        { event: "UserPromptSubmit", payload: normalized }
      ];
    }
  }
  return [{ event, payload: normalized }];
}
function replyIsRead4(_env = process.env) {
  return true;
}
var CODEX_ACCT = "codex";
function sessionAccount2() {
  return { acct: CODEX_ACCT, cfg: path5.basename(configDir3()) };
}
function configDir3(env = process.env) {
  return env.CODEX_HOME ? path5.resolve(env.CODEX_HOME) : path5.join(home(), ".codex");
}
var PROJECT_MDS3 = ["AGENTS.md", "AGENTS.override.md"];
function ruleFiles3(cwd, env = process.env) {
  const cfg = configDir3(env);
  const user = path5.resolve(cfg, "AGENTS.md");
  const userOverride = path5.resolve(cfg, "AGENTS.override.md");
  const project = [];
  for (let d = path5.resolve(cwd); ; d = path5.dirname(d)) {
    project.unshift(...PROJECT_MDS3.map((f) => path5.join(d, f)).filter((f) => {
      const resolved = path5.resolve(f);
      return resolved !== user && resolved !== userOverride && fs4.statSync(f, { throwIfNoEntry: false })?.isFile();
    }));
    if (path5.dirname(d) === d) return { user, project };
  }
}
function transcriptAt3(ref) {
  return codexTranscript(ref);
}
var projectRulesByHook2 = true;
var adapter2 = { projectRulesByHook: projectRulesByHook2, sandboxed: sandboxed3, readEvent: readEvent3, eventOf: eventOf2, render: render3, tools: tools3, sessionEnv: sessionEnv3, merge: merge2, replyIsRead: replyIsRead4, configDir: configDir3, ruleFiles: ruleFiles3, transcriptAt: transcriptAt3, sessionAccount: sessionAccount2 };

// plugins/agent-pm-kit/lib/platform/index.ts
var adapters = { claude: claude_exports, codex: codex_exports, antigravity: antigravity_exports };
function ownSession(env = process.env) {
  for (const key of SESSION_ENVS) {
    const value = env[key];
    if (value) return value;
  }
  return null;
}
function platformAdapter(platform) {
  return adapters[platform];
}
function dispatchedPlatform(platform) {
  const a = adapters[platform];
  if (!a || !("merge" in a) || !("eventOf" in a)) return null;
  return a;
}
function readHookStdin() {
  return readFileSync4(0, "utf8");
}
function readHookEvent(platform) {
  return adapters[platform].readEvent(readHookStdin());
}
function renderHookOutput(platform, output) {
  return adapters[platform].render(output);
}
var AGY_RECORD_TYPES = /* @__PURE__ */ new Set(["USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "SYSTEM_MESSAGE", "ERROR_MESSAGE"]);
var CODEX_RECORD_TYPES = /* @__PURE__ */ new Set(["session_meta", "turn_context", "event_msg", "response_item", "compacted"]);
var CLAUDE_RECORD_TYPES = /* @__PURE__ */ new Set(["user", "assistant", "system", "attachment", "progress", "summary", "file-history-snapshot"]);
var DETECT_CHUNK_BYTES = 1 << 16;
function platformFromRecord(o) {
  const t = typeof o.type === "string" ? o.type : "";
  if (typeof o.step_index === "number" || AGY_RECORD_TYPES.has(t)) return "antigravity";
  if (CODEX_RECORD_TYPES.has(t)) return "codex";
  if (CLAUDE_RECORD_TYPES.has(t) || "message" in o || "promptId" in o || "uuid" in o) return "claude";
  return null;
}
function platformFromPath(ref) {
  const norm = stripWinLongPrefix(ref).replaceAll("\\", "/");
  const base = path6.posix.basename(norm);
  if (base.startsWith("rollout-")) return "codex";
  if (base === "transcript_full.jsonl" || base === "transcript.jsonl" || /\/brain\/[^/]+\/\.system_generated\/logs\/[^/]+$/.test(norm)) return "antigravity";
  return "claude";
}
function transcriptPlatform(ref) {
  const clean = stripWinLongPrefix(ref);
  let fd;
  try {
    fd = openSync4(clean, "r");
  } catch {
    return platformFromPath(clean);
  }
  try {
    const buf = Buffer.alloc(DETECT_CHUNK_BYTES);
    const dec = new StringDecoder4("utf8");
    let rest = "";
    for (; ; ) {
      const n = readSync4(fd, buf, 0, buf.length, null);
      rest += n ? dec.write(buf.subarray(0, n)) : "\n";
      const lines = rest.split("\n");
      rest = lines.pop();
      for (const l of lines) {
        const trimmed = l.trim();
        if (!trimmed) continue;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const hit = platformFromRecord(parsed);
          if (hit) return hit;
        }
      }
      if (!n) return platformFromPath(clean);
    }
  } finally {
    closeSync4(fd);
  }
}
function platformTools(platform) {
  return adapters[platform].tools;
}
var CLI_MODES = {
  "config-links.mjs": "relink",
  "project-state.mjs": "pending",
  "notes-stop.mjs": "--code-files"
};
function platformOf(argv) {
  const entry = path6.basename(argv[1] ?? "");
  const cliMode = CLI_MODES[entry];
  if (cliMode !== void 0 && argv[2] === cliMode) return "claude";
  const flag = argv.indexOf("--platform", 2);
  const value = flag < 0 ? void 0 : argv[flag + 1];
  const hook = entry.replace(/\.mjs$/, "") || "hook";
  if (!PLATFORM_NAMES.includes(value)) {
    hookError(`${hook}:platform`, new Error(value === void 0 ? "missing --platform <name>" : `unknown platform ${value}`));
    process.exit(0);
  }
  const platform = value;
  argv.splice(flag, 2);
  return platform;
}

export {
  ROLE_LINE,
  KIND_LINE,
  NODES_LINE,
  NODES_SEP,
  parseBrief,
  cliTranscriptPath,
  escalationsSince,
  PLATFORM_NAMES,
  ownSession,
  platformAdapter,
  dispatchedPlatform,
  readHookStdin,
  readHookEvent,
  renderHookOutput,
  transcriptPlatform,
  platformTools,
  platformOf,
  PM,
  WORKER,
  sticky,
  isBrief,
  stripSenderHeader,
  isDelegatedThread,
  role,
  replyIsRead,
  addContext,
  deny,
  block,
  latestAgentDispatches,
  configDir2 as configDir
};
//# sourceMappingURL=chunk-I6JFOMWZ.mjs.map
