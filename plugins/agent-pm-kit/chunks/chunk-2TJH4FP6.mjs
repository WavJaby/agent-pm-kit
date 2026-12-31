import {
  HOOK_EVENT_NAMES,
  PLATFORM_NAMES,
  PLATFORM_SESSION_ENV,
  ROLE_LINE,
  SENDER_LINE,
  SESSION_ENVS,
  lookupCall
} from "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-4NKKRRMP.mjs";
import {
  home
} from "./chunk-2PWBDHSI.mjs";
import {
  __export
} from "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/platform/codex.ts
var codex_exports = {};
__export(codex_exports, {
  CODEX_ACCT: () => CODEX_ACCT,
  adapter: () => adapter2,
  billingError: () => billingError2,
  configDir: () => configDir3,
  eventOf: () => eventOf3,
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
import fs5 from "node:fs";
import path6 from "node:path";

// plugins/agent-pm-kit/lib/platform/codex-transcript.ts
import { closeSync as closeSync4, openSync as openSync4, readFileSync as readFileSync4, readSync as readSync4, statSync as statSync2 } from "node:fs";
import { basename as basename2 } from "node:path";
import { StringDecoder as StringDecoder4 } from "node:string_decoder";

// plugins/agent-pm-kit/lib/lines-backward.ts
import fs from "node:fs";
var BLOCK_BYTES = 1 << 16;
var TAIL_BYTES = 4 << 20;
function* linesBackward(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    let rest = [], ended = false;
    for (let pos = size; pos > 0; ) {
      const n = Math.min(pos, BLOCK_BYTES), buf = Buffer.alloc(n);
      pos -= n;
      fs.readSync(fd, buf, 0, n, pos);
      let end = n;
      for (let nl = buf.lastIndexOf(10); nl >= 0; nl = end > 0 ? buf.lastIndexOf(10, end - 1) : -1) {
        const line2 = Buffer.concat([buf.subarray(nl + 1, end), ...rest]).toString("utf8");
        if (line2) yield { line: line2, ended, fromEnd: size - pos };
        [rest, ended, end] = [[], true, nl];
      }
      rest.unshift(buf.subarray(0, end));
    }
    const line = Buffer.concat(rest).toString("utf8").replace(/^\uFEFF/, "");
    if (line) yield { line, ended, fromEnd: size };
  } finally {
    fs.closeSync(fd);
  }
}
function* tail(file) {
  for (const { line, fromEnd } of linesBackward(file)) {
    yield line;
    if (fromEnd > TAIL_BYTES) return;
  }
}

// plugins/agent-pm-kit/lib/platform/index.ts
import { closeSync as closeSync3, openSync as openSync3, readFileSync as readFileSync3, readSync as readSync3 } from "node:fs";
import path5 from "node:path";
import { StringDecoder as StringDecoder3 } from "node:string_decoder";

// plugins/agent-pm-kit/lib/platform/antigravity.ts
var antigravity_exports = {};
__export(antigravity_exports, {
  QUOTA_GROUPS: () => QUOTA_GROUPS,
  adapter: () => adapter,
  configDir: () => configDir,
  editHooksAtPostToolUse: () => editHooksAtPostToolUse,
  eventOf: () => eventOf,
  merge: () => merge,
  projectRulesByHook: () => projectRulesByHook,
  quotaGroup: () => quotaGroup,
  readEvent: () => readEvent,
  render: () => render,
  replyIsRead: () => replyIsRead,
  ruleFiles: () => ruleFiles,
  sandboxed: () => sandboxed,
  sessionAccount: () => sessionAccount,
  sessionEnv: () => sessionEnv,
  tools: () => tools,
  transcriptAt: () => transcriptAt,
  userFiles: () => userFiles,
  workerNoteLines: () => workerNoteLines
});
import fs3 from "node:fs";
import path3 from "node:path";

// plugins/agent-pm-kit/lib/platform/antigravity-transcript.ts
import { closeSync as closeSync2, createReadStream, existsSync, openSync as openSync2, readFileSync as readFileSync2, readSync as readSync2 } from "node:fs";
import path2 from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder as StringDecoder2 } from "node:string_decoder";

// plugins/agent-pm-kit/lib/platform/claude-transcript.ts
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";

// plugins/agent-pm-kit/lib/platform/shell-reads.ts
import fs2 from "node:fs";
import path from "node:path";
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
  return h === void 0 ? void 0 : path.resolve(base, h);
}
function usableCwd(p) {
  const h = hostPath(p);
  return h !== void 0 && path.isAbsolute(h) ? h : void 0;
}
function isFile(p) {
  try {
    return fs2.statSync(p, { throwIfNoEntry: false })?.isFile() === true;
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
var WORKER_RUN_START = /\bworker_run(?:\.mjs)?["']?\s+start\b/;
var WRITE_EXT = "py|pyi|ts|tsx|js|jsx|mjs|cjs|java|kt|kts|rs|c|cc|cpp|cxx|h|hpp|cs|go|swift|sh|ps1|vue|svelte|css|scss|html|xaml|sql|gradle|cmake|toml|ino|S|ld|glsl|cu|lua|rb|php|dart|smali";
var WRITE_TARGET = `(?:"([^"\\r\\n&|;<>()=,]+\\.(?:${WRITE_EXT}))"|'([^'\\r\\n&|;<>()=,]+\\.(?:${WRITE_EXT}))'|([^\\s'"\`&|;<>()=,]+\\.(?:${WRITE_EXT}))(?=["']?(?:\\s|$|[;&|])))`;
var REDIR = new RegExp(`(?<![0-9&<>=-])>>?\\s*${WRITE_TARGET}`, "g");
var TEE_CMD = /\btee\b([^|;&\n]+)/g;
var LIT_TARGET = new RegExp(WRITE_TARGET, "g");
var SED_INPLACE = /\b(?:sed\s+(?:-[a-zA-Z]*\s+)*-i|sed\s+-[a-zA-Z]*i|perl\s+-[a-z0-9]*i)/;
var SCRIPT_WRITE = /write_text\(|write_bytes\(|open\([^)\n]*,\s*['"][wa]b?['"]|(?:write|append)File(?:Sync)?\(|\b(?:Set|Add)-Content\b|\bOut-File\b|WriteAllText\(/;
var WHOLE_PATH = new RegExp(`(['"\`])([^\\s'"\`&|;<>()=,*{}\\[\\]]+\\.(?:${WRITE_EXT}))\\1`, "g");
var HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=[ \t]*(?:\n|$))/g;
var LITERAL_ASSIGN = /(?:^|[;&\n][ \t]*)(?:export[ \t]+)?([A-Za-z_]\w*)=["']?([^\s"';&$()]+)["']?(?=[\s;&])/g;
var CD_TARGET = /(?:^|[;&\n][ \t]*)(?:cd|Set-Location|sl)[ \t]+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"';&|]+))/gi;
var SSH_SEGMENT = /^[ \t]*(?:[A-Za-z_]\w*=\S+[ \t]+)*ssh\b/;
function writeHostPath(p) {
  if (typeof p !== "string" || p === "" || p.includes("\0")) return void 0;
  if (WIN) {
    const gitBash = /^\/([A-Za-z])(?:\/(.*))?$/.exec(p);
    if (gitBash) return `${gitBash[1].toUpperCase()}:\\${(gitBash[2] ?? "").replace(/\//g, "\\")}`;
  }
  return hostPath(p);
}
function resolveWritePath(base, p) {
  const h = writeHostPath(p);
  if (h === void 0) return void 0;
  if (path.isAbsolute(h)) return path.resolve(h);
  return base !== void 0 ? path.resolve(base, h) : path.normalize(h);
}
function stripSshSegments(s) {
  const kept = [];
  let quote = "";
  let start = 0;
  const push = (end, sep) => {
    const seg = s.slice(start, end);
    if (!SSH_SEGMENT.test(seg)) kept.push(seg + sep);
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
    } else if (c === "\n" || c === ";") {
      push(i, c);
      start = i + 1;
    } else if (c === "&" && s[i + 1] === "&" || c === "|" && s[i + 1] === "|") {
      push(i, s.slice(i, i + 2));
      start = i + 2;
      i++;
    } else if (c === "|") {
      push(i, "|");
      start = i + 1;
    }
  }
  push(s.length, "");
  return kept.join("");
}
function shellWrites(command, cwd) {
  if (typeof command !== "string" || !command.trim()) return [];
  let cmd = command.replace(/\r\n/g, "\n");
  for (const [, v, x] of cmd.matchAll(LITERAL_ASSIGN)) {
    cmd = cmd.replaceAll(new RegExp(`\\$(?:${v}\\b|\\{${v}\\})`, "g"), () => x);
  }
  const localScript = stripSshSegments(
    cmd.replace(HEREDOC, (full, _q, _tag, _rest, offset) => {
      const lineStart = Math.max(cmd.lastIndexOf("\n", offset), cmd.lastIndexOf(";", offset), cmd.lastIndexOf("&", offset), cmd.lastIndexOf("|", offset)) + 1;
      return SSH_SEGMENT.test(cmd.slice(lineStart, offset)) ? "" : full;
    })
  );
  const bodies = stripSshSegments(
    cmd.replace(HEREDOC, (_full, _q, _tag, rest, offset) => {
      const lineStart = Math.max(cmd.lastIndexOf("\n", offset), cmd.lastIndexOf(";", offset), cmd.lastIndexOf("&", offset), cmd.lastIndexOf("|", offset)) + 1;
      return SSH_SEGMENT.test(cmd.slice(lineStart, offset)) ? "" : `<<H${rest}
`;
    })
  );
  let base = cwd !== void 0 ? writeHostPath(cwd) ?? usableCwd(cwd) : void 0;
  if (base !== void 0 && path.isAbsolute(base)) base = path.resolve(base);
  for (const m of bodies.matchAll(CD_TARGET)) {
    const dir = m[1] ?? m[2] ?? m[3];
    if (dir) base = resolveWritePath(base, dir) ?? base;
  }
  const out = /* @__PURE__ */ new Set();
  const put = (t) => {
    if (!t || /[*?[\]{}]/.test(t)) return;
    const f = resolveWritePath(base, t);
    if (f !== void 0) out.add(f);
  };
  const addTargets = (re, s) => {
    for (const m of s.matchAll(re)) put(m[1] ?? m[2] ?? m[3]);
  };
  addTargets(REDIR, bodies);
  for (const m of bodies.matchAll(TEE_CMD)) addTargets(LIT_TARGET, m[1]);
  for (const l of bodies.split("\n")) if (SED_INPLACE.test(l)) addTargets(LIT_TARGET, l);
  if (SCRIPT_WRITE.test(localScript)) {
    for (const m of localScript.matchAll(WHOLE_PATH)) put(m[2]);
  }
  return [...out];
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

// plugins/agent-pm-kit/lib/platform/claude-transcript.ts
var CLAUDE_TOOL_KIND = new Map(Object.entries(tools_default.claude).flatMap(([kind, names]) => names.map((name) => [name, kind])));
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
    const o = lineRecord(l);
    if (o) yield o;
  }
}
function lineRecord(l) {
  if (!l.includes('"user"') && !l.includes('"queued_command"') && !l.includes(`"${ASK_TOOL}"`)) return void 0;
  try {
    const o = JSON.parse(l);
    return isInput(o) || asksQuestion(o) ? o : void 0;
  } catch {
    return void 0;
  }
}
function turnRecords(path7, promptId) {
  const out = [];
  try {
    for (const { line } of linesBackward(path7)) {
      const o = lineRecord(line);
      if (!o) continue;
      if (typeof o.promptId === "string" && o.promptId !== promptId) break;
      out.push(o);
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return out.reverse();
}
function* inputRecords(path7) {
  for (const o of transcriptRecords(path7)) if (isInput(o)) yield o;
}
var recordText = (o) => contentText(o.type === "user" ? o.message?.content : o.attachment?.prompt);
var NOTIFICATION_ID = /<task-id>([^<]+)<\/task-id>/;
var NOTIFICATION_STATUS = /<status>([^<]+)<\/status>/;
var RELAY_LINE = /(?<=^|\n[ \t]*\r?\n)Delegated task [^\n]*:[ \t]*\r?(?=\n|$)/g;
var RELAY = /^Delegated task ".*" \[([^\]]+)\] in child thread (\S+)(?: \([^)]*\))?:$/;
var RELAY_BY_TASK = /^Delegated task (\S+) \(.*\) in child thread \S+ \[([^\]]+)\]:$/;
var CONSULT_BODY = /^\s*CONSULT:/;
var NOTIFICATION_ERROR = /<summary>Agent ".*?" failed: (?:Agent terminated early due to an API error: )?([\s\S]*?)<\/summary>/;
var T3_MODEL_NOTE = /^Requested model \S+; the provider reported running \S+\.\n\n/;
var T3_LAST_MESSAGE = "\n\nLast assistant message before the run failed:\n\n";
var t3Failure = (result) => result.trim().replace(T3_MODEL_NOTE, "").split(T3_LAST_MESSAGE, 1)[0].trim();
var completionOf = ({ id, status, consult, error }) => id && status ? [{ id, status, ...consult ? { consult } : {}, ...error && !consult ? { error } : {} }] : [];
function relayCompletions(text) {
  if (!text.startsWith("Delegated task ")) return [];
  const relays2 = [...text.matchAll(RELAY_LINE)];
  return relays2.flatMap((m, i) => {
    const head = m[0].trimEnd(), named = RELAY.exec(head), byTask = named ? null : RELAY_BY_TASK.exec(head);
    const status = named?.[1] ?? byTask?.[2], body = text.slice(m.index + m[0].length, relays2[i + 1]?.index);
    return completionOf({ id: named?.[2] ?? byTask?.[1], status, consult: CONSULT_BODY.test(body), error: status === "failed" ? t3Failure(body) : void 0 });
  });
}
function distinctCompletions(all) {
  const seen = /* @__PURE__ */ new Set();
  return all.filter((c) => {
    const key = `${c.id} ${c.status} ${c.consult}`;
    return !seen.has(key) && seen.add(key);
  });
}
function notificationCompletion(text) {
  const status = NOTIFICATION_STATUS.exec(text)?.[1];
  return completionOf({ id: NOTIFICATION_ID.exec(text)?.[1], status, error: status === "failed" ? NOTIFICATION_ERROR.exec(text)?.[1]?.trim() : void 0 });
}
function promptCompletions(prompt) {
  const text = stripSenderHeader(prompt).trim();
  return text.startsWith("<task-notification>") ? notificationCompletion(text) : distinctCompletions(relayCompletions(text));
}
function completions(path7) {
  return distinctCompletions(
    [...inputRecords(path7)].flatMap((o) => {
      const text = recordText(o);
      return (o.origin ?? o.attachment?.origin)?.kind === "task-notification" ? notificationCompletion(text) : relayCompletions(text);
    })
  );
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
function managerMessages(path7, sinceTs, records = transcriptRecords(path7)) {
  const session = basename(path7 ?? "", ".jsonl").slice(0, 8);
  const out = [];
  const asked = /* @__PURE__ */ new Map();
  for (const o of records) {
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
  if (!path7 || typeof promptId !== "string") return void 0;
  const text = (prompt?.text ?? "").trim();
  const turn = turnRecords(path7, promptId);
  const all = managerMessages(path7, sinceTs, turn);
  const own = all.findLast((m) => !m.steer && m.promptId === promptId && m.raw === text);
  let running = false;
  const turnSteers = /* @__PURE__ */ new Set();
  for (const o of turn) {
    if (o.promptId === promptId) running = true;
    else if (running && o.type === "attachment" && typeof o.attachment?.source_uuid === "string") turnSteers.add(o.attachment.source_uuid.slice(0, 8));
  }
  const steer = all.findLast((m) => m.steer && m.raw === text && turnSteers.has(m.key.split(".")[1]));
  if (own && steer) return all.indexOf(steer) > all.indexOf(own) ? steer : own;
  if (own || steer || running) return own ?? steer;
  if (notManager({ type: "user", message: { role: "user", content: text } }, text, void 0)) return void 0;
  return { key: `${basename(path7, ".jsonl").slice(0, 8)}.${promptId.slice(0, 8)}`, text: text.replace(T3_OTHER_HEADER, "").replace(ATTACH_BOILERPLATE, "").trim(), raw: text, promptId, steer: false };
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
var TAIL_BYTES2 = 4 << 20;
function tailLines(path7) {
  const size = statSync(path7).size;
  const len = Math.min(size, TAIL_BYTES2);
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
var isCompaction = (o, agent = false) => o?.subtype === "compact_boundary" && Boolean(o.isSidechain) === agent;
function compactState(path7, thread) {
  const lines = tailLines(path7);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.includes('"compact_boundary"')) {
      const o = parseLine(line);
      if (isCompaction(o)) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1e3 } };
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
function ownEdits(path7, fallbackCwd) {
  const session = basename(path7, ".jsonl").slice(0, 8);
  const calls = [];
  const seen = /* @__PURE__ */ new Set();
  let lines;
  try {
    lines = linesBackward(path7);
  } catch (e) {
    if (e.code === "ENOENT") return { since: null, calls: [] };
    throw e;
  }
  try {
    for (const { line } of lines) {
      if (!line.includes('"assistant"') && !line.includes('"user"') && !line.includes('"queued_command"')) continue;
      const o = parseLine(line);
      if (!o || o.isSidechain || o.forkedFrom) continue;
      if (isInput(o)) {
        let answers;
        if (o.type === "user" && o.toolUseResult?.answers && typeof o.toolUseResult.answers === "object" && Array.isArray(o.message?.content)) {
          const res = o.message.content.find((x) => x?.type === "tool_result" && !x.is_error);
          if (res?.tool_use_id) answers = answersOf(o, /* @__PURE__ */ new Map([[res.tool_use_id, []]]));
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
      const content = o.message.content;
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
          if (resolved !== void 0) calls.push({ paths: [resolved] });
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
    if (e.code === "ENOENT") return { since: null, calls: [] };
    throw e;
  }
  return { since: null, calls };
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
    compactState: (thread) => compactState(ref, thread),
    ownEdits: (cwd) => ownEdits(ref, cwd)
  };
}

// plugins/agent-pm-kit/lib/platform/antigravity-transcript.ts
var T3_TOOL_KIND = {
  delegate_task: "dispatch-t3",
  task_cancel: "cancel-t3",
  t3_pending_request: "pending-t3",
  t3_thread_send: "send-t3"
};
var AGY_TOOL_KIND = new Map(Object.entries(tools_default.antigravity).flatMap(([kind, names]) => names.filter((n) => n !== "call_mcp_tool" && n !== "mcp_t3-code_tool_call").map((name) => [name, kind])));
function parseJsonValue(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return void 0;
  }
}
function resolveAntigravityTool(name, args) {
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
  return { kind: AGY_TOOL_KIND.get(name) ?? null, input: args };
}
var CHUNK_BYTES = 1 << 16;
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
function antigravitySession(ref) {
  const norm = stripWinLongPrefix(ref).replaceAll("\\", "/");
  return /\/brain\/([^/]+)\/\.system_generated\/logs\/[^/]+$/.exec(norm)?.[1] ?? path2.parse(norm).name;
}
var antigravitySessionKey = (ref, conversationId) => (conversationId || antigravitySession(ref)).slice(0, 8);
var brainTranscript = (brain, session) => path2.join(brain, session, ".system_generated", "logs", "transcript_full.jsonl");
var cliBrain = (homeDir) => path2.join(homeDir, ".gemini", "antigravity-cli", "brain");
function cliTranscriptPath(session, homeDir = home()) {
  return brainTranscript(cliBrain(homeDir), session);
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
    closeSync2(fd);
  }
}
function readLinesOrNull(file) {
  const clean = stripWinLongPrefix(file);
  try {
    return readFileSync2(clean, "utf8").split("\n");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
function lastAssistantText2(file) {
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
function managerMessages2(file, sinceTs, conversationId) {
  const session = antigravitySessionKey(file, conversationId);
  const out = [];
  for (const { o, inner } of userInputs(file)) {
    const tail2 = stepHex(o.step_index);
    const ts = typeof o.created_at === "string" ? o.created_at : void 0;
    if (!tail2 || !inner || sinceTs && ts && ts < sinceTs || textReason(inner)) continue;
    const parts = textParts(inner);
    out.push({ key: `${session}.${tail2}`, ts, text: parts.text, raw: inner, parts, steer: false });
  }
  return out;
}
var relays = (inner) => relayCompletions(stripSenderHeader(inner).trim());
function automatedNotices2(file, conversationId) {
  const session = antigravitySessionKey(file, conversationId);
  const out = [];
  for (const { o, inner } of userInputs(file)) {
    const tail2 = stepHex(o.step_index);
    if (!tail2 || stripSenderHeader(inner) === inner && !relays(inner).length) continue;
    out.push({ key: `${session}.${tail2}`, ts: typeof o.created_at === "string" ? o.created_at : void 0 });
  }
  return out;
}
function promptMessage2(file, sinceTs, prompt, conversationId) {
  const rawPrompt = prompt?.text;
  if (typeof rawPrompt !== "string") return void 0;
  const innerPrompt = unwrapT3(rawPrompt);
  if (!innerPrompt || textReason(innerPrompt)) return void 0;
  const text = stripSenderHeader(innerPrompt).trim();
  let lastInner;
  for (const { inner } of userInputs(file)) lastInner = inner;
  if (lastInner !== void 0 && textReason(lastInner) && stripSenderHeader(lastInner).trim() === text) return void 0;
  return managerMessages2(file, sinceTs, conversationId).findLast((m) => m.raw === text);
}
var completions2 = (file) => distinctCompletions([...userInputs(file)].flatMap(({ inner }) => relays(inner)));
function toolUseTime2(file, useId) {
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
function compactState2(_file, _thread) {
  return { queued: false, boundary: null };
}
function decodeArgs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) out[k] = decodeArg(v);
  return out;
}
function ownEdits2(file, fallbackCwd, conversationId) {
  const clean = stripWinLongPrefix(file);
  const session = antigravitySessionKey(clean, conversationId);
  const calls = [];
  try {
    for (const { line } of linesBackward(clean)) {
      if (!line.includes('"USER_INPUT"') && !line.includes('"PLANNER_RESPONSE"')) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (o?.type === "USER_INPUT" && typeof o.content === "string") {
        const inner = unwrapT3(o.content);
        if (inner && !textReason(inner)) {
          const tail2 = stepHex(o.step_index);
          const key = tail2 ? `${session}.${tail2}` : String(o.step_index ?? o.created_at ?? "msg");
          return { since: `msg:${key}`, calls };
        }
        continue;
      }
      if (o?.type !== "PLANNER_RESPONSE" || !Array.isArray(o.tool_calls)) continue;
      const toolCalls = o.tool_calls;
      const stepKey = stepHex(o.step_index) ?? String(o.step_index ?? "step");
      for (let i = toolCalls.length - 1; i >= 0; i--) {
        const call = toolCalls[i];
        const name = typeof call?.name === "string" ? call.name : void 0;
        const decoded = decodeArgs(call?.args);
        const resolved = resolveAntigravityTool(name, decoded);
        const dispatchKey = typeof call?.id === "string" && call.id ? call.id : `${session}.${stepKey}:${i}`;
        if (resolved.kind === "dispatch-t3" || resolved.kind === "dispatch-native") {
          if (!lookupCall({ tool: { name: name ?? null, kind: resolved.kind, input: resolved.input, response: null, useId: typeof call?.id === "string" ? call.id : null } })) {
            return { since: `dispatch:${dispatchKey}`, calls };
          }
          continue;
        }
        if (resolved.kind === "edit") {
          const p = resolveWritePath(usableCwd(fallbackCwd), decoded.Path);
          if (p !== void 0) calls.push({ paths: [p] });
          continue;
        }
        if (name === "run_command") {
          const cmd = String(decoded.CommandLine ?? "");
          if (WORKER_RUN_START.test(cmd)) return { since: `dispatch:${dispatchKey}`, calls };
          const cwd = typeof decoded.Cwd === "string" ? decoded.Cwd : fallbackCwd;
          const paths = shellWrites(cmd, cwd);
          if (paths.length) calls.push({ paths });
        }
      }
    }
  } catch (e) {
    if (e.code === "ENOENT") return { since: null, calls: [] };
    throw e;
  }
  return { since: null, calls };
}
function antigravityTranscript(ref, fallbackPrompt, conversationId, defaultCwd) {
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
    managerMessages: (sinceTs) => managerMessages2(cleanRef, sinceTs, conversationId),
    automatedNotices: () => automatedNotices2(cleanRef, conversationId),
    promptMessage: (sinceTs, prompt) => promptMessage2(cleanRef, sinceTs, prompt, conversationId),
    completions: () => completions2(cleanRef),
    toolUseTime: (useId) => toolUseTime2(cleanRef, useId),
    lastAssistantText: () => lastAssistantText2(cleanRef),
    compactState: (thread) => compactState2(cleanRef, thread),
    ownEdits: (cwd) => ownEdits2(cleanRef, cwd ?? defaultCwd, conversationId)
  };
}

// plugins/agent-pm-kit/lib/platform/antigravity.ts
var sessionEnv = PLATFORM_SESSION_ENV.antigravity;
var sandboxed = true;
var workerNoteLines = [
  "WSL: run WSL commands as `wsl.exe -d <distro> -e ...` with the sandbox-exit request; read WSL files the same way (`wsl.exe -d <distro> -e cat <linux path>`), never with the file-read tool on a `\\\\wsl.localhost\\` path (it prompts the manager for every file). A project rule, hook or brief that names another command form for WSL wins over this form, not over the ban on the file-read tool."
];
var tools = tools_default.antigravity;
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
  const resolved = hasTool ? resolveAntigravityTool(tc?.name, tc?.args) : null;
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
    transcript: p.transcriptPath == null ? null : antigravityTranscript(p.transcriptPath, p.lastUserInput, p.conversationId, p.cwd),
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
function replyIsRead(_env = process.env) {
  return true;
}
function configDir(_env = process.env) {
  return path3.join(home(), ".gemini", "config");
}
var QUOTA_GROUPS = [
  ["Gemini Models", ["gemini"]],
  ["Claude and GPT models", ["claude", "gpt"]]
];
function quotaGroup(model) {
  const m = (model ?? "").toLowerCase();
  return QUOTA_GROUPS.find(([, words2]) => words2.some((w) => m.includes(w)))?.[0] ?? "(no group)";
}
function sessionAccount(ev) {
  return { acct: quotaGroup(ev.model), cfg: path3.basename(configDir()) };
}
var userFiles = () => ["AGENTS.md", "GEMINI.md", "config/AGENTS.md", "config/GEMINI.md"].map((f) => path3.join(home(), ".gemini", f));
var PROJECT_MDS = ["AGENTS.md", path3.join(".agents", "AGENTS.md"), "GEMINI.md"];
function ruleFiles(cwd, env = process.env) {
  const user = path3.resolve(configDir(env), "AGENTS.md");
  const project = [];
  for (let d = path3.resolve(cwd); ; d = path3.dirname(d)) {
    project.unshift(...PROJECT_MDS.map((f) => path3.join(d, f)).filter((f) => path3.resolve(f) !== user && fs3.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path3.dirname(d) === d) return { user, project };
  }
}
function transcriptAt(ref) {
  return antigravityTranscript(ref);
}
var editHooksAtPostToolUse = true;
var projectRulesByHook = false;
var adapter = { projectRulesByHook, editHooksAtPostToolUse, sandboxed, workerNoteLines, readEvent, eventOf, render, tools, sessionEnv, merge, replyIsRead, configDir, ruleFiles, transcriptAt, sessionAccount };

// plugins/agent-pm-kit/lib/platform/claude.ts
var claude_exports = {};
__export(claude_exports, {
  billingError: () => billingError,
  capsJoinedText: () => capsJoinedText,
  configDir: () => configDir2,
  eventOf: () => eventOf2,
  merge: () => merge2,
  readEvent: () => readEvent2,
  render: () => render2,
  replyIsRead: () => replyIsRead2,
  ruleFiles: () => ruleFiles2,
  sandboxed: () => sandboxed2,
  sessionEnv: () => sessionEnv2,
  tools: () => tools2,
  transcriptAt: () => transcriptAt2
});
import fs4 from "node:fs";
import path4 from "node:path";

// plugins/agent-pm-kit/lib/platform/merge-json.ts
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

// plugins/agent-pm-kit/lib/platform/claude.ts
var sessionEnv2 = PLATFORM_SESSION_ENV.claude;
var sandboxed2 = false;
var tools2 = tools_default.claude;
var TOOL_KIND = new Map(Object.entries(tools2).flatMap(([kind, names]) => names.map((name) => [name, kind])));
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
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : TOOL_KIND.get(p.tool_name) ?? null, input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null, paths: toolPaths(p.tool_name, p.tool_input, p.cwd ?? null) } : null,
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
function eventOf2(platformEvent, payload) {
  return HOOK_EVENT_NAMES.includes(platformEvent) ? [{ event: platformEvent, payload }] : null;
}
var capsJoinedText = true;
var PRINT_ENTRYPOINT = "sdk-cli";
function replyIsRead2(env = process.env) {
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
    project.unshift(...PROJECT_MDS2.map((f) => path4.join(d, f)).filter((f) => path4.resolve(f) !== user && fs4.statSync(f, { throwIfNoEntry: false })?.isFile()));
    if (path4.dirname(d) === d) return { user, project };
  }
}
function transcriptAt2(ref) {
  return claudeTranscript(ref);
}
var BILLING_ERRORS = [
  /^Claude Code can't use your Claude subscription, usually because (?:your plan has ended or a payment is past due|a payment is past due|your organization's payment is past due, its plan has ended, or you don't have a seat that includes Claude Code) · .*$/,
  /^Claude Code isn't included in your plan · Upgrade to \S+ to keep going\b.*$/,
  /^Credit balance (?:is too low|too low · Add funds: \S+)$/
];
var billingError = (error) => BILLING_ERRORS.some((re) => re.test(error));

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
var isBillingError = (error) => Boolean(error) && PLATFORM_NAMES.some((p) => adapters[p].billingError?.(error) === true);
function readHookStdin(strict = false) {
  return new TextDecoder("utf-8", { fatal: strict, ignoreBOM: !strict }).decode(readFileSync3(0));
}
function callEvent({ platform, stdin }) {
  return adapters[platform].readEvent(stdin);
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
  const base = path5.posix.basename(norm);
  if (base.startsWith("rollout-")) return "codex";
  if (base === "transcript_full.jsonl" || base === "transcript.jsonl" || /\/brain\/[^/]+\/\.system_generated\/logs\/[^/]+$/.test(norm)) return "antigravity";
  return "claude";
}
function transcriptPlatform(ref) {
  const clean = stripWinLongPrefix(ref);
  let fd;
  try {
    fd = openSync3(clean, "r");
  } catch {
    return platformFromPath(clean);
  }
  try {
    const buf = Buffer.alloc(DETECT_CHUNK_BYTES);
    const dec = new StringDecoder3("utf8");
    let rest = "";
    for (; ; ) {
      const n = readSync3(fd, buf, 0, buf.length, null);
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
    closeSync3(fd);
  }
}
function platformTools(platform) {
  return adapters[platform].tools;
}
function platformOf(argv) {
  const entry = path5.basename(argv[1] ?? "");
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

// plugins/agent-pm-kit/lib/sticky.ts
var PM = "PM";
var WORKER = "Worker";
var STICKY_HEAD = "[hook:";
function sticky(hook, role2, note, { oneline = false } = {}) {
  const header = `${STICKY_HEAD}${hook} -> ${role2}; not from the Manager]`;
  return oneline ? `${header} ${note.replace(/\s*\n\s*/g, " ")}` : `${header}
${note}`;
}
var T3_DELEGATED_PREFIX = "thread:delegated-task:";
var WRAPPER_HEAD = /^Act as the \S+ sub-agent for this task\.(\r?\n|$)/;
function isBrief(prompt) {
  const t = prompt.trimStart();
  return WRAPPER_HEAD.test(t) || ROLE_LINE.test(t.split("\n", 1)[0]);
}
function stripSenderHeader(text) {
  return text.replace(SENDER_LINE, "");
}
var ACTIVE_SECS = 600;
function isDelegatedThread(env = process.env) {
  return (env.T3CODE_THREAD_ID ?? "").startsWith(T3_DELEGATED_PREFIX);
}
function role(p, env = process.env) {
  if (p.subagent?.id) return WORKER;
  if (env.AGENT_PM_KIT_WORKER || isDelegatedThread(env)) return WORKER;
  const first = p.transcript?.firstPrompt() ?? p.prompt?.text;
  if (first !== void 0 && isBrief(stripSenderHeader(first))) return WORKER;
  return PM;
}
function replyIsRead3(platform, env = process.env) {
  return platformAdapter(platform).replyIsRead(env);
}
var SCHEDULED_LINE = /^\s*\[T3 Code: scheduled task "[^"\n]*" sent this prompt, not the user typing in this chat\.\]\r?\n/;
var T3_HEADER = new RegExp(`${SENDER_LINE.source}|${SCHEDULED_LINE.source}`);
var T3_OTHER_HEADER = /^\s*\[T3 Code: [^\n]*\]\r?\n/;
var T3_INJECTED = ["Delegated task ", "Note: Stop on this thread", "Context handoff (", "<task-notification>", STICKY_HEAD];
var ATTACH_BOILERPLATE = /^\[User attached one or more files without additional text\.[^\]\n]*\]\r?\n+/;
var MESSAGE_KEY = /^[0-9A-Za-z-]{8}\.[0-9a-f]{8}$/;
var CITATION_BLOCK = /<assistant_citations\b[^>]*>[\s\S]*?<\/assistant_citations>/g;
function citationParts(text) {
  const quotes = [];
  const rest = text.replace(CITATION_BLOCK, (block) => {
    const inner = block.slice(block.indexOf(">") + 1, block.lastIndexOf("</assistant_citations>"));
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
function contextOutput({ platform, event }, text) {
  return renderHookOutput(platform, { kind: "context", event, text });
}
function denyOutput(ev, reason) {
  return renderHookOutput(ev.platform, { kind: "deny", reason });
}
function blockOutput(ev, reason) {
  return renderHookOutput(ev.platform, { kind: "block", reason });
}

// plugins/agent-pm-kit/lib/platform/codex-transcript.ts
var CODEX_TOOL_KIND = new Map(Object.entries(tools_default.codex).flatMap(([kind, names]) => names.map((name) => [name, kind])));
var CHUNK_BYTES2 = 1 << 16;
var TAIL_BYTES3 = 4 << 20;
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
    fd = openSync4(clean, "r");
  } catch {
    return void 0;
  }
  try {
    const buf = Buffer.alloc(CHUNK_BYTES2);
    const dec = new StringDecoder4("utf8");
    let rest = "";
    for (; ; ) {
      const n = readSync4(fd, buf, 0, buf.length, null);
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
    closeSync4(fd);
  }
}
function lastAssistantText3(path7) {
  const clean = stripWinLongPrefix(path7);
  let text;
  try {
    text = readFileSync4(clean, "utf8");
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
  const len = Math.min(size, TAIL_BYTES3);
  const buf = Buffer.alloc(len);
  const fd = openSync4(path7, "r");
  try {
    readSync4(fd, buf, 0, len, size - len);
  } finally {
    closeSync4(fd);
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
var isCompaction2 = (o) => o?.type === "compacted" || o?.type === "event_msg" && o?.payload?.type === "item_completed" && o?.payload?.item?.type === "ContextCompaction";
function compactState3(path7, _thread) {
  const lines = tailLines2(stripWinLongPrefix(path7));
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"compacted"') && !line.includes('"ContextCompaction"')) continue;
    const o = parseLine2(line);
    if (o && isCompaction2(o)) return { queued: false, boundary: { stamp: o.timestamp ?? "?", epoch: Date.parse(o.timestamp) / 1e3 } };
  }
  return { queued: false, boundary: null };
}
function* userMessages(path7) {
  let lines;
  try {
    lines = readFileSync4(path7, "utf8").split("\n");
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
function managerMessages3(path7, sinceTs) {
  const session = codexSessionKey(path7);
  const out = [];
  for (const { o, item, text } of userMessages(path7)) {
    const id = item.id;
    const tail2 = typeof id === "string" ? id.slice(-8) : "";
    if (!/^[0-9a-f]{8}$/.test(tail2) || sinceTs && o.timestamp && o.timestamp < sinceTs || textReason(text)) continue;
    const parts = textParts(text);
    const turnId = o.payload?.turn_id;
    out.push({ key: `${session}.${tail2}`, ts: o.timestamp, text: parts.text, raw: text.trim(), parts, ...typeof turnId === "string" ? { promptId: turnId } : {}, steer: false });
  }
  return out;
}
function promptMessage3(path7, sinceTs, prompt) {
  if (typeof prompt?.id !== "string") return void 0;
  const text = (prompt.text ?? "").trim();
  return managerMessages3(path7, sinceTs).findLast((m) => m.promptId === prompt.id && m.raw === text);
}
var completions3 = (path7) => distinctCompletions([...userMessages(path7)].flatMap(({ text }) => relayCompletions(text)));
function toolUseTime3(path7, useId) {
  if (!useId) return null;
  let lines;
  try {
    lines = readFileSync4(path7, "utf8").split("\n");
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
function parseJsonObject(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return void 0;
  try {
    const o = JSON.parse(raw);
    return o && typeof o === "object" && !Array.isArray(o) ? o : void 0;
  } catch {
    return void 0;
  }
}
function rolloutSessionCwd(path7) {
  let fd;
  try {
    fd = openSync4(path7, "r");
  } catch {
    return void 0;
  }
  try {
    const buf = Buffer.alloc(CHUNK_BYTES2);
    const n = readSync4(fd, buf, 0, buf.length, 0);
    for (const l of buf.subarray(0, n).toString("utf8").split("\n")) {
      if (!l.includes('"cwd"')) continue;
      const o = parseLine2(l);
      if ((o?.type === "session_meta" || o?.type === "turn_context") && typeof o.payload?.cwd === "string") return o.payload.cwd;
    }
    return void 0;
  } finally {
    closeSync4(fd);
  }
}
function resolveCodexEdits(entries, path7, fallbackCwd) {
  if (!entries.length) return [];
  const defaultCwd = entries.some((e) => e.cwd === void 0) ? fallbackCwd ?? rolloutSessionCwd(path7) : void 0;
  const calls = [];
  for (const e of entries) {
    const baseCwd = usableCwd(e.cwd ?? defaultCwd);
    const base = e.workdir == null ? baseCwd : resolveWritePath(baseCwd, e.workdir);
    const paths = e.type === "patch" ? base !== void 0 ? patchFiles(e.cmd, base) : [] : shellWrites(e.cmd, base);
    if (paths.length) calls.push({ paths });
  }
  return calls;
}
function ownEdits3(path7, fallbackCwd) {
  const clean = stripWinLongPrefix(path7);
  const session = codexSessionKey(clean);
  const entries = [];
  const seen = /* @__PURE__ */ new Set();
  try {
    for (const { line } of linesBackward(clean)) {
      if (!line.includes('"response_item"') && !line.includes('"UserMessage"') && !line.includes('"turn_context"')) continue;
      const o = parseLine2(line);
      if (!o) continue;
      if (o.type === "turn_context" && typeof o.payload?.cwd === "string") {
        for (const e of entries) if (e.cwd === void 0) e.cwd = o.payload.cwd;
        continue;
      }
      if (o.type === "event_msg" && o.payload?.type === "item_completed" && o.payload?.item?.type === "UserMessage") {
        const text = itemText(o.payload.item.content);
        if (text.trim() && !textReason(text)) {
          const id = o.payload.item.id;
          const tail2 = typeof id === "string" ? id.slice(-8) : "";
          const key = /^[0-9a-f]{8}$/.test(tail2) ? `${session}.${tail2}` : String(id ?? o.payload.turn_id ?? o.timestamp ?? "msg");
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
        const cmd = p.type === "custom_tool_call" ? typeof p.input === "string" ? p.input : args?.command : args?.command;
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
    if (e.code === "ENOENT") return { since: null, calls: [] };
    throw e;
  }
  return { since: null, calls: resolveCodexEdits(entries, clean, fallbackCwd) };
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
    managerMessages: (sinceTs) => managerMessages3(cleanRef, sinceTs),
    automatedNotices: () => [],
    // no task-notification origin in a rollout (none seen in C0)
    promptMessage: (sinceTs, prompt) => promptMessage3(cleanRef, sinceTs, prompt),
    completions: () => completions3(cleanRef),
    toolUseTime: (useId) => toolUseTime3(cleanRef, useId),
    lastAssistantText: () => lastAssistantText3(cleanRef),
    compactState: (thread) => compactState3(cleanRef, thread),
    ownEdits: (cwd) => ownEdits3(cleanRef, cwd)
  };
}

// plugins/agent-pm-kit/lib/platform/codex.ts
var sessionEnv3 = PLATFORM_SESSION_ENV.codex;
var sandboxed3 = true;
var tools3 = tools_default.codex;
var TOOL_KIND2 = new Map(Object.entries(tools3).flatMap(([kind, names]) => names.map((name) => [name, kind])));
var PATH_EVENTS = /* @__PURE__ */ new Map([
  ["apply_patch", /* @__PURE__ */ new Set(["PreToolUse", "PostToolUse"])],
  ["Bash", /* @__PURE__ */ new Set(["PostToolUse"])]
]);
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
    tool: hasTool ? { name: p.tool_name ?? null, kind: p.tool_name == null ? null : TOOL_KIND2.get(p.tool_name) ?? null, input: p.tool_input, response: p.tool_response, useId: p.tool_use_id ?? null, paths: touchedPaths2(p) } : null,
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
function eventOf3(platformEvent, payload) {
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
  return { acct: CODEX_ACCT, cfg: path6.basename(configDir3()) };
}
function configDir3(env = process.env) {
  return env.CODEX_HOME ? path6.resolve(env.CODEX_HOME) : path6.join(home(), ".codex");
}
var PROJECT_MDS3 = ["AGENTS.md", "AGENTS.override.md"];
function ruleFiles3(cwd, env = process.env) {
  const cfg = configDir3(env);
  const user = path6.resolve(cfg, "AGENTS.md");
  const userOverride = path6.resolve(cfg, "AGENTS.override.md");
  const project = [];
  for (let d = path6.resolve(cwd); ; d = path6.dirname(d)) {
    project.unshift(
      ...PROJECT_MDS3.map((f) => path6.join(d, f)).filter((f) => {
        const resolved = path6.resolve(f);
        return resolved !== user && resolved !== userOverride && fs5.statSync(f, { throwIfNoEntry: false })?.isFile();
      })
    );
    if (path6.dirname(d) === d) return { user, project };
  }
}
function transcriptAt3(ref) {
  return codexTranscript(ref);
}
var BILLING_ERRORS2 = [/^To use Codex with your ChatGPT plan, upgrade to Plus: https:\/\/chatgpt\.com\/explore\/plus\.?$/, /^unexpected status 402 Payment Required: /];
var billingError2 = (error) => BILLING_ERRORS2.some((re) => re.test(error));
var projectRulesByHook2 = true;
var adapter2 = { projectRulesByHook: projectRulesByHook2, sandboxed: sandboxed3, readEvent: readEvent3, eventOf: eventOf3, render: render3, tools: tools3, sessionEnv: sessionEnv3, merge: merge2, replyIsRead: replyIsRead4, configDir: configDir3, ruleFiles: ruleFiles3, transcriptAt: transcriptAt3, billingError: billingError2, sessionAccount: sessionAccount2 };

export {
  linesBackward,
  tail,
  stripWinLongPrefix,
  isCompaction2 as isCompaction,
  unwrapT3,
  antigravitySession,
  brainTranscript,
  cliBrain,
  cliTranscriptPath,
  escalationsSince,
  tools,
  configDir,
  QUOTA_GROUPS,
  quotaGroup,
  userFiles,
  tools2,
  configDir2,
  tools3,
  CODEX_ACCT,
  configDir3,
  ownSession,
  platformAdapter,
  isBillingError,
  readHookStdin,
  callEvent,
  renderHookOutput,
  transcriptPlatform,
  platformTools,
  platformOf,
  PM,
  WORKER,
  sticky,
  T3_DELEGATED_PREFIX,
  isBrief,
  stripSenderHeader,
  ACTIVE_SECS,
  isDelegatedThread,
  role,
  replyIsRead3 as replyIsRead,
  MESSAGE_KEY,
  contextOutput,
  denyOutput,
  blockOutput,
  t3Failure,
  promptCompletions,
  firstPrompt,
  isCompaction as isCompaction2,
  latestAgentDispatches
};
//# sourceMappingURL=chunk-2TJH4FP6.mjs.map
