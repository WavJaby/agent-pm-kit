// plugins/agent-pm-kit/hooks/sticky.mjs
import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";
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
var ROLE_LINE = /^Role: (implementer|researcher|designer|reviewer|tester)[ \t]*(\r?\n|$)/;
function isBrief(prompt) {
  const t = prompt.trimStart();
  return WRAPPER_HEAD.test(t) || ROLE_LINE.test(t);
}
var SENDER_LINE = /^\s*\[T3 Code: the agent in T3 thread "[^"\n]*" sent this message, not the user\.\]\r?\n/;
function isDelegatedThread(env = process.env) {
  return DELEGATED_THREAD.test(env.T3CODE_THREAD_ID ?? "");
}
function role(p, env = process.env) {
  if (p.agent_id) return WORKER;
  if (env.AGENT_PM_KIT_WORKER || isDelegatedThread(env)) return WORKER;
  const first = firstPrompt(p.transcript_path) ?? p.prompt;
  if (first !== void 0 && isBrief(first)) return WORKER;
  return PM;
}
var PRINT_ENTRYPOINT = "sdk-cli";
function replyIsRead(env = process.env) {
  return Boolean(env.T3CODE_THREAD_ID) || env.CLAUDE_CODE_ENTRYPOINT !== PRINT_ENTRYPOINT;
}
var contentText = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => x?.text ?? "").join(" ") : "";
function promptText(o) {
  if (o?.type !== "user" || o.isMeta) return void 0;
  const t = contentText(o.message?.content).trim();
  return t && !t.startsWith("<") ? t : void 0;
}
var ASK_TOOL = "AskUserQuestion";
var isInput = (o) => o?.type === "user" || o?.type === "attachment" && o.attachment?.type === "queued_command";
var asksQuestion = (o) => o?.type === "assistant" && Array.isArray(o.message?.content) && o.message.content.some((x) => x?.type === "tool_use" && x.name === ASK_TOOL);
function* transcriptRecords(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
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
function* inputRecords(path) {
  for (const o of transcriptRecords(path)) if (isInput(o)) yield o;
}
var recordText = (o) => contentText(o.type === "user" ? o.message?.content : o.attachment?.prompt);
var NOTIFICATION_ID = /<task-id>([^<]+)<\/task-id>/;
var NOTIFICATION_STATUS = /<status>([^<]+)<\/status>/;
var RELAY = /^Delegated task (\S+) \(.*\) in child thread \S+ \[([^\]]+)\]:$/;
var CONSULT_BODY = /^\s*CONSULT:/;
function completions(path) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const o of inputRecords(path)) {
    const text = recordText(o);
    let id;
    let status;
    let consult = false;
    if ((o.origin ?? o.attachment?.origin)?.kind === "task-notification") {
      id = NOTIFICATION_ID.exec(text)?.[1];
      status = NOTIFICATION_STATUS.exec(text)?.[1];
    } else if (text.startsWith("Delegated task ")) {
      [, id, status] = RELAY.exec(text.split("\n", 1)[0].trimEnd()) ?? [];
      consult = CONSULT_BODY.test(text.slice(text.indexOf("\n") + 1));
    }
    if (!id || !status || seen.has(`${id} ${status}`)) continue;
    seen.add(`${id} ${status}`);
    out.push(consult ? { id, status, consult } : { id, status });
  }
  return out;
}
var SCHEDULED_LINE = /^\s*\[T3 Code: scheduled task "[^"\n]*" sent this prompt, not the user typing in this chat\.\]\r?\n/;
var T3_HEADER = new RegExp(`${SENDER_LINE.source}|${SCHEDULED_LINE.source}`);
var T3_OTHER_HEADER = /^\s*\[T3 Code: [^\n]*\]\r?\n/;
var T3_INJECTED = ["Delegated task ", "Note: Stop on this thread", "Context handoff (", "<task-notification>", STICKY_HEAD];
var BUILTIN_COMMANDS = ["agents", "clear", "compact", "config", "context", "cost", "doctor", "exit", "help", "hooks", "mcp", "memory", "model", "permissions", "plugin", "resume", "rewind", "status", "theme", "usage", "vim"];
var LOCAL_STDOUT = "<local-command-stdout>";
var COMMAND_NAME = /<command-name>\/([^<\s]+)<\/command-name>/;
var ATTACH_BOILERPLATE = /^\[User attached one or more files without additional text\.[^\]\n]*\]\r?\n+/;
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
function messageParts(o, asked = /* @__PURE__ */ new Map()) {
  const answers = answersOf(o, asked);
  if (answers) return { text: "", quotes: [], answers: answers.map(({ header, ...kept }) => kept) };
  const { text, quotes } = citationParts(recordText(o).trim());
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
  if (T3_HEADER.test(text)) return "t3-header";
  const body = text.replace(T3_OTHER_HEADER, "").trimStart();
  if (T3_INJECTED.some((p) => body.startsWith(p))) return "t3-injected";
  if (body.startsWith(LOCAL_STDOUT) || body.startsWith("<command-") && BUILTIN_COMMANDS.includes(COMMAND_NAME.exec(body)?.[1])) return "local-command";
  return null;
}
function managerMessages(path, sinceTs) {
  const session = basename(path ?? "", ".jsonl").slice(0, 8);
  const out = [];
  const asked = /* @__PURE__ */ new Map();
  for (const o of transcriptRecords(path)) {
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
function automatedNotices(path) {
  const session = basename(path ?? "", ".jsonl").slice(0, 8);
  const out = [];
  for (const o of transcriptRecords(path)) {
    if (o.type === "user" && o.origin?.kind === "task-notification" && typeof o.promptId === "string") out.push({ key: `${session}.${o.promptId.slice(0, 8)}`, ts: o.timestamp });
  }
  return out;
}
function promptMessage(path, sinceTs, { prompt_id, prompt }) {
  const text = (prompt ?? "").trim();
  const all = managerMessages(path, sinceTs);
  const own = all.findLast((m) => !m.steer && m.promptId === prompt_id && m.raw === text);
  let running = false;
  const turnSteers = /* @__PURE__ */ new Set();
  if (typeof prompt_id === "string") for (const o of transcriptRecords(path)) {
    if (o.promptId === prompt_id) running = true;
    else if (running && o.type === "attachment" && typeof o.attachment?.source_uuid === "string") turnSteers.add(o.attachment.source_uuid.slice(0, 8));
  }
  const steer = all.findLast((m) => m.steer && m.raw === text && turnSteers.has(m.key.split(".")[1]));
  if (own && steer) return all.indexOf(steer) > all.indexOf(own) ? steer : own;
  if (own || steer || typeof prompt_id !== "string" || running) return own ?? steer;
  if (notManager({ type: "user", message: { role: "user", content: text } }, text, void 0)) return void 0;
  return { key: `${basename(path ?? "", ".jsonl").slice(0, 8)}.${prompt_id.slice(0, 8)}`, text: text.replace(T3_OTHER_HEADER, "").replace(ATTACH_BOILERPLATE, "").trim(), raw: text, promptId: prompt_id, steer: false };
}
function firstPrompt(path) {
  if (!path) return void 0;
  let fd;
  try {
    fd = openSync(path, "r");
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
var readPayload = () => JSON.parse(readFileSync(0, "utf8") || "{}");
function addContext(event, text) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
}
function block(reason) {
  process.stdout.write(JSON.stringify({ decision: "block", reason }));
}

export {
  PM,
  WORKER,
  sticky,
  isDelegatedThread,
  role,
  replyIsRead,
  completions,
  managerMessages,
  automatedNotices,
  promptMessage,
  firstPrompt,
  readPayload,
  addContext,
  block
};
//# sourceMappingURL=chunk-77LYFTOV.mjs.map
