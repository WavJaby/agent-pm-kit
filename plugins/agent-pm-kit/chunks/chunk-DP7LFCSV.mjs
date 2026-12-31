import {
  contextReaders
} from "./chunk-WMZM3QGK.mjs";
import {
  attempts,
  dispatchCandidate,
  projectOf,
  readRows
} from "./chunk-FG2DZQ4S.mjs";
import {
  readLedger
} from "./chunk-GU7OSSWG.mjs";
import {
  TRANSCRIPT_VERSION,
  antigravityCost,
  briefCore,
  cost,
  epoch,
  findAntigravityDb,
  isObj,
  loadUsage,
  memoOfFile,
  parseJson,
  parses,
  readAntigravityConv,
  rolloutParser,
  rolloutSpend,
  sessionThreads,
  stamp
} from "./chunk-6V7HAGVA.mjs";
import {
  effective
} from "./chunk-5U2VHOV4.mjs";
import {
  antigravitySession,
  brainTranscript,
  firstPrompt
} from "./chunk-2TJH4FP6.mjs";
import {
  NODES_LINE,
  NODES_SEP,
  PLATFORM_NAMES,
  parseBrief
} from "./chunk-NZAMWIVQ.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  canonPath,
  docsPaths,
  nodeRun,
  pluginTools,
  projectRoot,
  projectStateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/quota/dispatch-cost.ts
import fs4 from "node:fs";
import path2 from "node:path";
import { parseArgs } from "node:util";

// plugins/agent-pm-kit/lib/platform/antigravity-responses.ts
import fs2 from "node:fs";
import path from "node:path";

// plugins/agent-pm-kit/lib/platform/claude-responses.ts
import fs from "node:fs";
function applyTimeline(responses, events) {
  if (!events.length) return { first: null, pre_wait_s: 0 };
  events.sort((a, b) => a.t - b.t || a.seq - b.seq);
  const firstModel = /* @__PURE__ */ new Map();
  for (const e of events) if (e.kind === "model" && !firstModel.has(e.resp)) firstModel.set(e.resp, e.t);
  responses.sort((a, b) => (firstModel.get(a) ?? a.t) - (firstModel.get(b) ?? b.t));
  let pre_wait_s = 0, lastResp = events[0].kind === "model" ? events[0].resp : null;
  for (let i = 1; i < events.length; i++) {
    const e = events[i], dt = e.t - events[i - 1].t;
    if (e.kind === "model") {
      e.resp.model_s += dt;
      lastResp = e.resp;
    } else {
      const target = e.owner ?? lastResp;
      if (target) target.wait_s += dt;
      else pre_wait_s += dt;
    }
  }
  return { first: events[0].t, pre_wait_s };
}
function* records(file, keep) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  for (const line of text.split("\n"))
    if (keep(line)) {
      const o = parseJson(line);
      if (isObj(o)) yield [o, line];
    }
}
var blocks = (o) => Array.isArray(o.message?.content) ? o.message.content.filter(isObj) : [];
var size = (s) => {
  let n = s.length;
  for (const _ of s.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) n--;
  return n;
};
var charsOf = (c) => typeof c === "string" ? size(c) : Array.isArray(c) ? c.reduce((n, x) => n + (typeof x?.text === "string" ? size(x.text) : 0), 0) : 0;
function tokensOf(u) {
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, (u.cache_creation_input_tokens ?? 0) - w1h, w1h];
}
var SHELL_TOOLS = /* @__PURE__ */ new Set(["Bash", "PowerShell"]);
var EVENT_TYPES = /* @__PURE__ */ new Set(["user", "assistant", "attachment", "system", "progress"]);
var TASK_ID_RE = /<task-id>([^<]+)<\/task-id>/;
var BG_TASK_RE = /\b(?:backgroundTaskId|background(?: task)? with (?:task )?id|running in background with ID)[:\s]+([^\s.,;)'"`]+)/i;
var resultText = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => typeof x?.text === "string" ? x.text : "").join(" ") : "";
function readResponses(file) {
  const responses = [], chars = /* @__PURE__ */ new Map(), cmds = [], gaps = [], events = [], byKey = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set(), pendingShell = /* @__PURE__ */ new Map(), bgShell = /* @__PURE__ */ new Map();
  let seq = 0, hasUntimed = false;
  for (const [o] of records(file, (l) => l !== "")) {
    if (!EVENT_TYPES.has(o.type)) continue;
    const t = epoch(o.timestamp ?? o.attachment?.timestamp), msg = isObj(o.message) ? o.message : {};
    for (const b of blocks(o)) if (b.type === "tool_result" && typeof b.tool_use_id === "string") chars.set(b.tool_use_id, charsOf(b.content));
    if (t === null) {
      hasUntimed = true;
      continue;
    }
    if (o.type === "assistant") {
      const key = `${msg.id} ${o.requestId}`;
      let r = byKey.get(key);
      if (!r) {
        if (!isObj(msg.usage) || !Object.keys(msg.usage).length) continue;
        const tokens = tokensOf(msg.usage), $ = cost(msg.model, tokens);
        if (!$) continue;
        r = { t, cwd: o.cwd ?? null, model: msg.model, tokens, usd: $.usd, tools: [], text: [], model_s: 0, wait_s: 0 };
        byKey.set(key, r);
        responses.push(r);
      }
      events.push({ t, seq: seq++, kind: "model", resp: r });
      for (const b of blocks(o)) {
        if (b.type === "text") r.text.push(b.text ?? "");
        if (b.type !== "tool_use" || seen.has(b.id)) continue;
        if (typeof b.id === "string") seen.add(b.id);
        const tool = { id: b.id ?? null, name: b.name ?? "", input: isObj(b.input) ? b.input : {} };
        r.tools.push(tool);
        if (tool.id && SHELL_TOOLS.has(tool.name)) pendingShell.set(tool.id, { command: String(tool.input.command ?? ""), t_call: t, resp: r });
      }
      continue;
    }
    const waitEv = { t, seq: seq++, kind: "wait" };
    events.push(waitEv);
    const notice = o.type === "user" ? resultText(o.message?.content) : o.type === "attachment" && typeof o.attachment?.prompt === "string" ? o.attachment.prompt : "";
    if (notice.includes("<task-notification>")) {
      const tid = TASK_ID_RE.exec(notice)?.[1];
      if (tid && bgShell.has(tid)) {
        const bg = bgShell.get(tid);
        waitEv.owner = bg.resp;
        cmds.push({ command: bg.command, s: Math.max(0, t - bg.t_call) });
        bgShell.delete(tid);
      }
    }
    if (o.type === "user") {
      const gapSeen = /* @__PURE__ */ new Set();
      for (const b of blocks(o)) {
        if (b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const call = pendingShell.get(b.tool_use_id);
        if (!call) continue;
        pendingShell.delete(b.tool_use_id);
        const bgId = typeof o.toolUseResult?.backgroundTaskId === "string" && o.toolUseResult.backgroundTaskId || BG_TASK_RE.exec(resultText(b.content))?.[1] || null;
        if (bgId) bgShell.set(bgId, { ...call, t_res: t });
        else if (!gapSeen.has(call.t_call)) {
          gapSeen.add(call.t_call);
          cmds.push({ command: call.command, s: Math.max(0, t - call.t_call) });
        }
      }
    }
  }
  for (const bg of bgShell.values()) cmds.push({ command: bg.command, s: Math.max(0, bg.t_res - bg.t_call) });
  if (hasUntimed) gaps.push("record without timestamp: stage times exclude untimed gaps");
  const { first, pre_wait_s } = applyTimeline(responses, events);
  return { first, responses, chars, pre_wait_s, cmds, gaps };
}
var BRIEF_KEY = { Agent: "prompt", "mcp__t3-code__delegate_task": "task" };
var RECORD_IDS = /"(?:uuid|promptId)":"([0-9a-f]{8})/g;
var RESULT_OF = /"tool_use_id":"([^"]+)"/g;
function dispatchCalls(file, ids, keys) {
  const uses = /* @__PURE__ */ new Map(), calls = /* @__PURE__ */ new Map(), stamps = /* @__PURE__ */ new Map(), names = Object.keys(BRIEF_KEY).map((n) => `"name":"${n}"`);
  const keep = (l) => l.includes('"source_uuid"') || names.some((n) => l.includes(n)) || [...l.matchAll(RESULT_OF)].some((m) => uses.has(m[1])) || [...l.matchAll(RECORD_IDS)].some((m) => keys.has(m[1]));
  for (const [o, line] of records(file, keep)) {
    const t = epoch(o.timestamp);
    if (o.isSidechain || t === null) continue;
    for (const u of [o.uuid, o.promptId, o.attachment?.source_uuid]) if (typeof u === "string" && keys.has(u.slice(0, 8)) && !stamps.has(u.slice(0, 8))) stamps.set(u.slice(0, 8), t);
    for (const b of blocks(o)) {
      const key = b.type === "tool_use" ? BRIEF_KEY[b.name] : void 0;
      if (key) uses.set(b.id, { t, brief: String(b.input?.[key] ?? "") });
      const use = b.type === "tool_result" ? uses.get(b.tool_use_id) : void 0;
      if (use) {
        for (const i of ids) if (line.includes(i) && !calls.has(i)) calls.set(i, use);
      }
    }
  }
  return { calls, stamps };
}

// plugins/agent-pm-kit/lib/platform/antigravity-responses.ts
var argsOf = (v) => {
  const o = typeof v === "string" ? parseJson(v) : v;
  return isObj(o) ? o : {};
};
function toolOf(name, a) {
  switch (name) {
    case "run_command":
      return { id: null, name: "Bash", input: { command: String(a.CommandLine ?? "") } };
    case "read_file": {
      const input = { file_path: a.Path }, start = Number(a.StartLine), end = Number(a.EndLine);
      if (a.StartLine !== void 0 && Number.isFinite(start)) input.offset = start;
      if (Number.isFinite(start) && Number.isFinite(end)) input.limit = end - start + 1;
      return { id: null, name: "Read", input };
    }
    case "edit_file":
      return { id: null, name: "Edit", input: { file_path: a.Path } };
    case "write_file":
      return { id: null, name: "Write", input: { file_path: a.Path } };
    case "call_mcp_tool":
      return { id: null, name: a.ServerName === "t3-code" ? String(a.ToolName) : `mcp__${a.ServerName}__${a.ToolName}`, input: argsOf(a.Arguments) };
    default:
      return { id: null, name, input: a };
  }
}
var BG_NOTICE = /Tool is running as a background task with task id:\s*([^\s.,;'"`]+)/i;
function readTranscript(file) {
  let text;
  try {
    text = fs2.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  const steps = [], others = [];
  let seq = 0, hasUntimed = false;
  for (const line of text.split("\n")) {
    if (!line) continue;
    const o = parseJson(line);
    if (!isObj(o)) continue;
    const mySeq = seq++;
    if (o.type === "PLANNER_RESPONSE") {
      const calls = Array.isArray(o.tool_calls) ? o.tool_calls : [];
      steps.push({ tools: calls.map((c) => toolOf(String(c?.name ?? ""), argsOf(c?.args))), text: typeof o.content === "string" && o.content ? [o.content] : [], seq: mySeq });
      continue;
    }
    const t = epoch(o.created_at);
    if (t === null) {
      hasUntimed = true;
      continue;
    }
    others.push({ type: String(o.type ?? ""), t, seq: mySeq, content: o.content, sender: o.sender });
  }
  return { steps, others, hasUntimed };
}
var transcriptOfDb = (db) => brainTranscript(path.join(path.dirname(path.dirname(db)), "brain"), path.basename(db, ".db"));
function antigravityResponses(db) {
  const conv = readAntigravityConv(db);
  if (!conv) return { first: null, responses: [], chars: /* @__PURE__ */ new Map(), pre_wait_s: 0, cmds: [], gaps: [], aligned: false, brief: "" };
  const tr = readTranscript(transcriptOfDb(db)), aligned = tr !== null && tr.steps.length === conv.calls.length;
  const responses = conv.calls.map((c, k) => ({
    t: c.t,
    cwd: conv.cwd || null,
    model: c.model,
    tokens: c.tokens,
    usd: antigravityCost(c.model, c.tokens, c.t)?.usd ?? null,
    tools: aligned ? tr.steps[k].tools : [],
    text: aligned ? tr.steps[k].text : [],
    model_s: 0,
    wait_s: 0
  }));
  if (!aligned) return { first: conv.start, responses, chars: /* @__PURE__ */ new Map(), pre_wait_s: 0, cmds: [], gaps: [], aligned: false, brief: conv.first };
  const gaps = [];
  if (conv.calls.some((c) => c.untimed)) gaps.push("some model calls have no step timestamp: stage times exclude untimed gaps");
  if (tr.hasUntimed) gaps.push("record without timestamp: stage times exclude untimed gaps");
  const events = [...responses.map((resp, k) => ({ t: resp.t, seq: tr.steps[k].seq, kind: "model", resp })), ...tr.others.map((o) => ({ t: o.t, seq: o.seq, kind: "wait", type: o.type, content: o.content, sender: o.sender }))];
  if (conv.start !== null && !tr.others.some((o) => o.type === "USER_INPUT")) events.push({ t: conv.start, seq: -1, kind: "wait", type: "START" });
  events.sort((a, b) => a.t - b.t || a.seq - b.seq);
  const cmds = [];
  let pending = [];
  const bgMap = /* @__PURE__ */ new Map();
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.kind === "model") {
      pending = e.resp.tools.map((x) => ({ shell: x.name === "Bash" || x.name === "PowerShell", command: String(x.input.command ?? ""), t_call: e.t, resp: e.resp }));
      continue;
    }
    if (e.type === "GENERIC" && pending.length > 0) {
      const text = typeof e.content === "string" ? e.content : "", m = BG_NOTICE.exec(text), c = pending.shift();
      if (!c.shell) continue;
      if (m) bgMap.set(m[1], { command: c.command, t_call: c.t_call, t_gen: e.t, resp: c.resp });
      else if (i > 0) cmds.push({ command: c.command, s: Math.max(0, e.t - events[i - 1].t) });
    } else if (e.type === "SYSTEM_MESSAGE" && bgMap.size > 0) {
      const text = typeof e.content === "string" ? e.content : "";
      for (const [id, bg] of bgMap) {
        if (e.sender === id || text.includes(`sender=${id}`) || text.includes(`Task id "${id}"`)) {
          e.owner = bg.resp;
          cmds.push({ command: bg.command, s: Math.max(0, e.t - bg.t_call) });
          bgMap.delete(id);
        }
      }
    }
  }
  for (const bg of bgMap.values()) cmds.push({ command: bg.command, s: Math.max(0, bg.t_gen - bg.t_call) });
  const { first, pre_wait_s } = applyTimeline(responses, events);
  return { first, responses, chars: /* @__PURE__ */ new Map(), pre_wait_s, cmds, gaps, aligned: true, brief: conv.first };
}

// plugins/agent-pm-kit/lib/platform/codex-responses.ts
import fs3 from "node:fs";
var CALL_NAME = { wait: "TaskOutput", wait_agent: "TaskOutput" };
var size2 = (s) => [...s].length;
var textOf = (v) => typeof v === "string" ? v : Array.isArray(v) ? v.map((x) => typeof x?.text === "string" ? x.text : "").join("") : "";
var argsOf2 = (v) => {
  const o = typeof v === "string" ? parseJson(v) : v;
  return isObj(o) ? o : {};
};
function codexResponses(file) {
  let text;
  try {
    text = fs3.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return { first: null, responses: [], chars: /* @__PURE__ */ new Map(), pre_wait_s: 0, cmds: [], gaps: [], brief: "" };
    throw e;
  }
  const into = rolloutParser.empty(), chars = /* @__PURE__ */ new Map(), done = [], rawEvents = [], cmds = [], pendingFnShell = /* @__PURE__ */ new Map(), fnOwner = /* @__PURE__ */ new Map(), gaps = [];
  let groups = [], current, said = [], seq = 0, hasUntimed = false;
  const open = () => {
    current = { tools: [] };
    groups.push(current);
    return current;
  };
  for (const line of text.split("\n")) {
    if (!line) continue;
    const d = parseJson(line);
    if (!isObj(d)) continue;
    const t = epoch(d.timestamp);
    if (t === null) {
      hasUntimed = true;
      continue;
    }
    const before = into.usage.length;
    rolloutParser.line(line, into);
    if (into.usage.length > before) {
      rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      done.push({ t: into.usage.at(-1)[1], groups, text: said });
      groups = [];
      said = [];
      continue;
    }
    const p = isObj(d.payload) ? d.payload : null;
    if (d.type === "response_item" && p) {
      if (p.type === "function_call") {
        const name = CALL_NAME[p.name] ?? String(p.name ?? ""), input = argsOf2(p.arguments);
        open().tools.push({ id: p.call_id ?? null, name, input });
        if (typeof p.call_id === "string") fnOwner.set(p.call_id, done.length);
        if ((name === "Bash" || name === "PowerShell") && typeof p.call_id === "string") pendingFnShell.set(p.call_id, { command: String(input.command ?? ""), t_call: t });
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (p.type === "custom_tool_call") {
        open();
        if (typeof p.call_id === "string") fnOwner.set(p.call_id, done.length);
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (p.type === "reasoning" || p.type === "message" && p.role === "assistant") {
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        let ownerIdx;
        if (typeof p.call_id === "string") {
          ownerIdx = fnOwner.get(p.call_id);
          fnOwner.delete(p.call_id);
          if (p.type === "function_call_output") {
            chars.set(p.call_id, size2(textOf(p.output)));
            const fn = pendingFnShell.get(p.call_id);
            if (fn) {
              pendingFnShell.delete(p.call_id);
              cmds.push({ command: fn.command, s: Math.max(0, t - fn.t_call) });
            }
          }
        }
        rawEvents.push({ t, seq: seq++, kind: "wait", ...ownerIdx !== void 0 ? { ownerIdx } : {} });
      } else rawEvents.push({ t, seq: seq++, kind: "wait" });
    } else if (d.type === "event_msg" && p?.type === "item_completed" && isObj(p.item)) {
      const it = p.item;
      if (it.type === "AgentMessage") {
        said.push(textOf(it.content));
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (it.type === "Reasoning") {
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (it.type === "CommandExecution") {
        const cmd = Array.isArray(it.command) ? String(it.command.at(-1) ?? "") : String(it.command ?? "");
        (current ?? open()).tools.push({ id: it.id ?? null, name: "Bash", input: { command: cmd } });
        if (typeof it.id === "string") chars.set(it.id, size2(String(it.aggregated_output ?? "")));
        rawEvents.push({ t, seq: seq++, kind: "wait", cmd });
      } else if (it.type === "FileChange") {
        for (const f of Object.keys(isObj(it.changes) ? it.changes : {})) (current ?? open()).tools.push({ id: it.id ?? null, name: "Edit", input: { file_path: f } });
        rawEvents.push({ t, seq: seq++, kind: "wait" });
      } else if (it.type === "McpToolCall") {
        const name = it.server === "t3-code" ? String(it.tool) : `mcp__${it.server}__${it.tool}`;
        (current ?? open()).tools.push({ id: it.id ?? null, name, input: argsOf2(it.arguments) });
        rawEvents.push({ t, seq: seq++, kind: "wait" });
      } else rawEvents.push({ t, seq: seq++, kind: "wait" });
    } else rawEvents.push({ t, seq: seq++, kind: "wait" });
  }
  const spend = rolloutSpend(into);
  const responses = done.map((r, k) => ({
    t: r.t,
    cwd: into.meta.cwd || null,
    model: spend[k].model,
    tokens: spend[k].tokens,
    usd: spend[k].usd,
    tools: r.groups.flatMap((g) => g.tools),
    text: r.text,
    model_s: 0,
    wait_s: 0
  }));
  const timeline = rawEvents.map(
    (e) => e.kind === "model" && e.respIdx !== void 0 && e.respIdx < responses.length ? { t: e.t, seq: e.seq, kind: "model", resp: responses[e.respIdx] } : { t: e.t, seq: e.seq, kind: "wait", ...e.ownerIdx !== void 0 && e.ownerIdx < responses.length ? { owner: responses[e.ownerIdx] } : {} }
  );
  const { first, pre_wait_s } = applyTimeline(responses, timeline);
  rawEvents.sort((a, b) => a.t - b.t || a.seq - b.seq);
  for (let i = 1; i < rawEvents.length; i++) {
    const e = rawEvents[i];
    if (e.cmd !== void 0) {
      const dt = e.t - rawEvents[i - 1].t;
      if (dt > 0) cmds.push({ command: e.cmd, s: dt });
    }
  }
  if (hasUntimed) gaps.push("record without timestamp: stage times exclude untimed gaps");
  return { first, responses, chars, pre_wait_s, cmds, gaps, brief: into.meta.first };
}

// plugins/agent-pm-kit/lib/quota/dispatch-cost.ts
var STAGES = ["I", "E", "T", "G", "W"];
var CONFIG_MJS = pluginTools(PLUGIN_ROOT).configMjs;
var COST_PREFIX = "cost.";
var costConfig = () => Object.fromEntries(
  Object.entries(effective("delegation-orchestrator")).filter(([k]) => k.startsWith(COST_PREFIX)).map(([k, v]) => [k.slice(COST_PREFIX.length), v])
);
var WRITE_TOOLS = /* @__PURE__ */ new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
var SHELL_TOOLS2 = /* @__PURE__ */ new Set(["Bash", "PowerShell"]);
var WAIT_TOOLS = /* @__PURE__ */ new Set(["t3_background_wait", "Monitor", "TaskOutput", "TaskStop", "ToolSearch"]);
var READ_ONLY = ["cat", "ls", "grep", "sed", "tail", "head", "wc", "date", "rg", "find", "for", "while", "foreach", "Get-Content", "Get-ChildItem", "Select-String", "git status"].map((e) => e.split(" "));
var COMMIT = /\bgit\b[^\n]*\bcommit\b/;
var SCRATCH = /\.tmp[\\/]/;
var STATE_NOTE = /state note[\s:*=]*(?:`([^`\n]*[\\/.][^`\n]+)`|([^\s`(),;]*[\\/.][^\s`(),;]+))/gi;
var GATE_LINE = /^Gate: (?!<)(.+?)[ \t\r]*$/m;
var NOW_LINE = /^Now: (.+?)\s*$/gm;
var CHARS_PER_TOKEN = 2.8;
var short = (name) => name.split("__").at(-1);
var words = (s) => s.split(/\s+/).filter(Boolean);
var segments = (cmd) => cmd.split(/&&|;|\|/);
var sum = (v) => v.reduce((a, b) => a + b, 0);
function normPath(p) {
  const n = path2.normalize(p).replace(/(?<=[^\\/:])[\\/]+$/, "");
  return process.platform === "win32" ? n.toLowerCase() : n;
}
var pathIn = (target, paths) => {
  const p = normPath(target);
  return [...paths].some((n) => p === n || p.endsWith(path2.sep + n));
};
var stateNotes = (brief) => new Set([...brief.matchAll(STATE_NOTE)].map((m) => normPath((m[1] ?? m[2]).replace(/\.+$/, ""))));
var relative = (p, cwd) => cwd && path2.isAbsolute(p) ? path2.relative(cwd, p) : path2.normalize(p);
var shells = (r) => r.tools.filter((x) => SHELL_TOOLS2.has(x.name)).map((x) => String(x.input.command ?? ""));
var targetOf = ({ input }) => {
  const p = input.file_path || input.notebook_path;
  return typeof p === "string" ? p : null;
};
function workWrite(r, notes) {
  return shells(r).some((c) => COMMIT.test(c)) || r.tools.some((x) => {
    const target = targetOf(x);
    return WRITE_TOOLS.has(short(x.name)) && !(target !== null && (relative(target, r.cwd).split(path2.sep)[0] === ".tmp" || pathIn(target, notes)));
  });
}
var readOnly = (w) => READ_ONLY.some((e) => e.every((x, i) => w[i] === x));
function readsScratch({ name, input }) {
  if (["Read", "Grep", "Glob"].includes(short(name))) return Object.values(input).some((v) => typeof v === "string" && SCRATCH.test(v));
  const cmd = String(input.command ?? "");
  return SHELL_TOOLS2.has(name) && SCRATCH.test(cmd) && segments(cmd).map(words).every((w) => !w.length || readOnly(w) || w[0] === "cd");
}
var gateFollow = (r) => r.tools.length > 0 && r.tools.every((x) => WAIT_TOOLS.has(short(x.name)) || readsScratch(x));
function stagesOf(rs, notes, gate, test) {
  const writes = rs.map((r) => workWrite(r, notes)), firstWrite = writes.indexOf(true);
  let inGate = false;
  const known = rs.map((r, i) => {
    if (firstWrite < 0 || i < firstWrite) return "I";
    if (writes[i]) {
      inGate = false;
      return "E";
    }
    inGate = gate !== null && shells(r).some((c) => c.includes(gate)) || inGate && gateFollow(r);
    return inGate ? "G" : null;
  });
  const lastGate = known.lastIndexOf("G"), end = lastGate < 0 ? writes.lastIndexOf(true) : lastGate;
  return known.map((s, i) => s ?? (i > end ? "W" : test && shells(rs[i]).some((c) => test.test(c)) ? "T" : "E"));
}
var prompt = ([input, , read, w5m, w1h]) => input + read + w5m + w1h;
function sumOf(rs, extraWait = 0) {
  const a = rs[0], z = rs.at(-1);
  if (!a || !z) return extraWait > 0 ? { n: 0, tok: 0, usd: 0, calls: 0, ctx: [0, 0], model_s: 0, wait_s: extraWait } : null;
  return {
    n: rs.length,
    tok: sum(rs.flatMap((r) => r.tokens)),
    usd: rs.some((r) => r.usd === null) ? null : sum(rs.map((r) => r.usd)),
    calls: sum(rs.map((r) => r.tools.length)),
    ctx: [prompt(a.tokens), prompt(z.tokens)],
    model_s: sum(rs.map((r) => r.model_s)),
    wait_s: sum(rs.map((r) => r.wait_s)) + extraWait
  };
}
function commandKey(cmd) {
  const [program, ...rest] = words(segments(cmd).find((s) => s.trim() && !/^(cd\s|export\s|\w+=)/.test(s.trim())) ?? "");
  return program === void 0 ? null : [program, ...rest.filter((w) => !w.startsWith("-")).slice(0, 2)].join(" ");
}
var ktok = (v) => v == null ? "-" : v < 1e6 ? `${(v / 1e3).toFixed(0)}K` : `${(v / 1e6).toFixed(2)}M`;
var label = ({ input }) => input.file_path ? path2.basename(String(input.file_path)) : words(String(input.pattern || input.command || "")).join(" ").slice(0, 40);
function shown(p, cwd) {
  const rel = relative(p, cwd);
  return cwd && path2.isAbsolute(p) && !path2.isAbsolute(rel) && !rel.startsWith("..") ? rel.split(path2.sep).join("/") : p;
}
var tally = (names) => {
  const n = /* @__PURE__ */ new Map();
  for (const x of names) n.set(x, (n.get(x) ?? 0) + 1);
  return n;
};
function rereads(rs) {
  const first = /* @__PURE__ */ new Map(), out = [];
  for (const [k, r] of rs.entries())
    for (const x of r.tools) {
      const target = targetOf(x);
      if (target === null) continue;
      if (WRITE_TOOLS.has(short(x.name))) first.delete(normPath(target));
      else if (short(x.name) === "Read") {
        const seen = first.get(normPath(target)) ?? /* @__PURE__ */ new Map(), range = `${x.input.offset} ${x.input.limit}`;
        first.set(normPath(target), seen);
        if (!seen.has(range)) seen.set(range, k);
        else if (seen.get(range) < k) out.push(shown(target, r.cwd));
      }
    }
  return out;
}
var shortToken = (w) => {
  if (/^https?:\/\//.test(w) || !/[\\/]/.test(w)) return w;
  const q = w.startsWith('"') && w.endsWith('"') || w.startsWith("'") && w.endsWith("'") ? w[0] : "";
  const inner = q ? w.slice(1, -1) : w;
  const eq = inner.startsWith("-") ? inner.indexOf("=") : -1;
  const head = eq > 0 ? inner.slice(0, eq + 1) : "", val = eq > 0 ? inner.slice(eq + 1) : inner;
  const trimmed = val.replace(/[\\/]+$/, "");
  if (!trimmed) return w;
  return `${q}${head}${trimmed.split(/[\\/]/).pop()}${q}`;
};
var cmdLabel = (cmd) => {
  const rest = segments(cmd).filter((s2) => {
    const t = s2.trim();
    return t && !/^(cd\s|export\s|\w+=\S*$)/.test(t);
  });
  const s = words(rest.length ? rest.join(" && ") : cmd).map(shortToken).join(" ");
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
};
var fmtMin = (s) => (s / 60).toFixed(1);
var fmtDur = (s) => s >= 60 ? `${fmtMin(s)} min` : `${Math.round(s)}s`;
var fmtOver = (s, thresholdMin) => {
  const m = s / 60, one = m.toFixed(1);
  if (Number(one) <= thresholdMin) return m.toFixed(2);
  return one.endsWith(".0") ? String(Math.round(m)) : one;
};
function analyze(file, brief, cfg = costConfig(), project = null) {
  return analyzeWorker("claude", readResponses(file), brief, cfg, [], project);
}
function analyzeWorker(platform, { first, responses: rs, chars, pre_wait_s, cmds, gaps: readGaps }, brief, cfg, gaps, project = null) {
  const gate = GATE_LINE.exec(brief)?.[1] ?? null, { role } = parseBrief(brief);
  const lab = stagesOf(rs, stateNotes(brief), gate, cfg.test_re ? new RegExp(cfg.test_re) : null);
  const stages = Object.fromEntries(
    STAGES.map((s) => [
      s,
      sumOf(
        rs.filter((_, i) => lab[i] === s),
        s === "I" ? pre_wait_s : 0
      )
    ])
  );
  const write = rs[lab.indexOf("E")], gated = role === "implementer" || role === "tester", nGate = stages.G?.n ?? 0, anoms = [];
  const uses = rs.flatMap((r, k) => r.tools.map((x) => ({ x, k, cwd: r.cwd, n: x.id !== null && chars.get(x.id) || 0 })));
  if (gated && gate === null) anoms.push("no Gate: line");
  else if (gated && write && !stages.G) anoms.push("no gate call");
  if (nGate > cfg.gate_responses_n) anoms.push(`gate ${nGate} responses (> ${cfg.gate_responses_n})`);
  const wholeReads = uses.filter(({ x }) => short(x.name) === "Read" && !("offset" in x.input) && !("limit" in x.input)), big = wholeReads.filter((u) => u.n > cfg.read_chars_n).length;
  if (big) anoms.push(`whole read > ${cfg.read_chars_n} ch x${big}`);
  for (const [p, n] of tally(rereads(rs))) if (n >= cfg.reread_n) anoms.push(`re-read ${p} x${n}`);
  const spans = new Set(
    (NODES_LINE.exec(brief)?.[1] ?? "").split(NODES_SEP).filter((n) => n.includes("#")).map((n) => normPath(n.split("#", 1)[0]))
  );
  for (const [p, n] of tally(wholeReads.filter(({ x }) => typeof x.input.file_path === "string" && pathIn(x.input.file_path, spans)).map((u) => shown(u.x.input.file_path, u.cwd)))) anoms.push(`whole read where span given ${p} x${n}`);
  const bySize = uses.filter((u) => u.n).sort((a, b) => b.n - a.n), over = bySize.filter((u) => u.n > cfg.output_max_k * 1e3 * CHARS_PER_TOKEN);
  if (over[0]) anoms.push(`output > ${cfg.output_max_k}K tok x${over.length} (largest ${ktok(over[0].n / CHARS_PER_TOKEN)} at response ${over[0].k + 1})`);
  const runs = /* @__PURE__ */ new Map();
  for (const c of rs.flatMap(shells)) {
    const k = commandKey(c);
    if (k && !readOnly(k.split(" "))) runs.set(k, [...runs.get(k) ?? [], c.length]);
  }
  for (const [k, v] of runs) if (v.length >= cfg.repeat_n && sum(v) / v.length >= cfg.repeat_min_n) anoms.push(`repeat ${k} x${v.length}`);
  const cmdGroups = /* @__PURE__ */ new Map();
  for (const { command, s } of cmds) {
    const key = commandKey(command) ?? words(command).join(" ");
    if (!key) continue;
    const cur = cmdGroups.get(key), lbl = cmdLabel(command);
    if (!cur) cmdGroups.set(key, { label: lbl, maxS: s, count: 1, totalS: s });
    else {
      if (s > cur.maxS) {
        cur.maxS = s;
        cur.label = lbl;
      }
      cur.count++;
      cur.totalS += s;
    }
  }
  const rankedCmds = [...cmdGroups.values()].filter((g) => g.maxS > 0).sort((a, b) => b.maxS - a.maxS || b.totalS - a.totalS || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const slow = rankedCmds.slice(0, cfg.top_n).map((g) => `${g.label} ${fmtDur(g.maxS)}${g.count > 1 ? ` (x${g.count}, ${fmtDur(g.totalS)})` : ""}`);
  const rawCwd = rs.find((r) => r.cwd)?.cwd ?? null, resolvedRoot = project ?? (rawCwd ? projectRoot(rawCwd) ?? rawCwd : null), rootKey = resolvedRoot ? canonPath(resolvedRoot) : null;
  const slowMin = (rootKey ? Object.entries(cfg.slow_cmd_min_project ?? {}).find(([p]) => canonPath(p) === rootKey)?.[1] : void 0) ?? cfg.slow_cmd_min;
  const slowest = rankedCmds[0];
  if (slowest && slowest.maxS > slowMin * 60) {
    anoms.push(`slow command: ${slowest.label} ${fmtOver(slowest.maxS, slowMin)} min (> ${slowMin}): see references/slow-checks.md of skill delegation-orchestrator; really needs that long -> ${nodeRun(CONFIG_MJS, `set "cost.slow_cmd_min_project.${rootKey ?? "<root>"}" <min>`)}`);
  }
  const top = bySize.slice(0, cfg.top_n).map(({ x, k, n }) => `${short(x.name)} ${label(x)} ${(n / 1e3).toFixed(0)}K ch (${lab[k]}, ~${ktok(n / CHARS_PER_TOKEN * (rs.length - 1 - k))} re-read)`);
  const notes = rs.flatMap((r, k) => r.text.flatMap((t) => [...t.matchAll(NOW_LINE)].map((m) => `${lab[k]}@${k + 1} "${m[1]}"`)));
  const allGaps = [.../* @__PURE__ */ new Set([...gaps, ...readGaps])];
  return { role, model: rs[0]?.model ?? null, platform, total: sumOf(rs, pre_wait_s), stages, wall_I: write && first !== null ? write.t - first : null, anoms, top, ...slow.length ? { slow } : {}, notes, ...allGaps.length ? { gaps: allGaps } : {} };
}
var GAPS = {
  claude: [],
  codex: ["no Read tool (reads are shell): whole-read and re-read anomalies not derivable"],
  antigravity: ["tool output sizes not in the transcript: output and top not derivable"]
};
function workerAnalysis(platform, file, cfg = costConfig(), project = null) {
  if (platform === "codex") {
    const r2 = codexResponses(file);
    return analyzeWorker("codex", r2, briefCore(r2.brief), cfg, GAPS.codex, project);
  }
  const r = antigravityResponses(file);
  if (!r.aligned) return { role: parseBrief(briefCore(r.brief)).role, model: r.responses[0]?.model ?? null, platform: "antigravity", total: sumOf(r.responses), stages: null, wall_I: null, anoms: [], top: [], notes: [], gaps: [...GAPS.antigravity, "transcript not aligned with the model calls: stages not derivable"] };
  return analyzeWorker("antigravity", r, briefCore(r.brief), cfg, GAPS.antigravity, project);
}
var hasTiming = (a) => Boolean(a && typeof a.model_s === "number" && typeof a.wait_s === "number");
function costBlock(name, c) {
  const t = c.total, stageList = c.stages ? STAGES.map((s) => c.stages[s]).filter((a) => Boolean(a)) : [];
  const totalTiming = hasTiming(t) ? t : c.stages && stageList.every(hasTiming) && (stageList.length > 0 || t?.n === 0) ? { model_s: sum(stageList.map((a) => a.model_s)), wait_s: sum(stageList.map((a) => a.wait_s)) } : null;
  const share = (s) => {
    const a = c.stages[s];
    if (!a || !t?.tok) return `${s} -`;
    const time = hasTiming(a) ? ` ${fmtMin(a.model_s + a.wait_s)}m (wait ${fmtMin(a.wait_s)}m)` : "";
    return `${s} ${a.n}r ${ktok(a.tok)} ${(100 * a.tok / t.tok).toFixed(0)}%${time}`;
  };
  const meta = [c.role, c.model ?? "?", ...t ? [`${t.n} resp`, `D ${ktok(t.tok)}`, t.usd === null ? "unpriced" : `$${t.usd.toFixed(2)}`] : [], ...totalTiming ? [`${fmtMin(totalTiming.model_s + totalTiming.wait_s)} min (wait ${fmtMin(totalTiming.wait_s)})`] : []].join(", ");
  const head = `cost ${name} (${meta}): ${c.stages ? STAGES.map(share).join(" | ") : `stages: not derivable (${c.platform}${c.platform === "claude" ? ", no transcript here" : ""})`}`;
  return [head, c.top.length && `top: ${c.top.join("; ")}`, c.slow?.length && `slow: ${c.slow.join("; ")}`, c.anoms.length && `! ${c.anoms.join("; ")}`, c.notes.length && `notes: ${c.notes.join("; ")}`, c.gaps?.length && `gaps: ${c.gaps.join("; ")}`].filter(Boolean).join("\n");
}
async function transcriptOfWorker(row, pm) {
  if (row.tool === "Agent") {
    const file = pm && contextReaders.claude.agents.file(pm, row.id);
    return file && fs4.existsSync(file) ? { platform: "claude", file } : null;
  }
  const thread = row.thread || `thread:delegated-task:worker-run:${row.id}`, session = [...sessionThreads()].find(([, th]) => th === thread)?.[0];
  if (session)
    for (const platform of PLATFORM_NAMES) {
      const file = await contextReaders[platform].find(session);
      if (file) return { platform, file };
    }
  return null;
}
async function usageTotal(platform, file, row) {
  let recs = [];
  if (platform === "codex" && file) {
    const s = fs4.statSync(file, { bigint: true });
    for await (const [, e] of parses([{ file, size: Number(s.size), mtime: Number(s.mtimeNs) / 1e9, mtime_ns: String(s.mtimeNs) }], rolloutParser)) recs = rolloutSpend(e);
  } else if (platform === "antigravity") {
    const convId = file ? antigravitySession(file) : [...sessionThreads()].find(([, th]) => th === (row.thread || `thread:delegated-task:worker-run:${row.id}`))?.[0], db = convId ? findAntigravityDb(convId) : null, conv = db ? readAntigravityConv(db) : void 0;
    if (conv) recs = conv.calls.map((c) => ({ tokens: c.tokens, usd: antigravityCost(c.model, c.tokens, c.t)?.usd ?? null }));
  }
  return recs.length ? { n: recs.length, tok: sum(recs.flatMap((r) => r.tokens)), usd: recs.some((r) => r.usd === null) ? null : sum(recs.map((r) => r.usd)) } : null;
}
var HARNESS_PLATFORM = { "claude-code": "claude", codex: "codex", antigravity: "antigravity" };
function analysisOf(platform, file, project = null) {
  if (platform === "claude") return null;
  if (platform === "codex") return workerAnalysis("codex", file, costConfig(), project);
  const db = findAntigravityDb(antigravitySession(file));
  return db ? workerAnalysis("antigravity", db, costConfig(), project) : null;
}
async function workerCost(row, pm, project = null) {
  const hit = await transcriptOfWorker(row, pm);
  if (hit?.platform === "claude") return analyze(hit.file, briefCore(firstPrompt(hit.file) ?? null), costConfig(), project);
  const harness = hit ? void 0 : dispatchCandidate(row.id)?.harness, platform = hit?.platform ?? (harness && HARNESS_PLATFORM[harness]);
  if (!platform) return null;
  const a = hit ? analysisOf(hit.platform, hit.file, project) : null;
  const base = await usageTotal(platform, hit?.file, row);
  const total = base && a?.total && hasTiming(a.total) ? { ...base, model_s: a.total.model_s, wait_s: a.total.wait_s } : base;
  return { role: row.role ?? "?", model: row.model ?? null, platform, total, stages: a?.stages ?? null, wall_I: a?.wall_I ?? null, anoms: a?.anoms ?? [], top: a?.top ?? [], ...a?.slow?.length ? { slow: a.slow } : {}, notes: a?.notes ?? [], ...a?.gaps ? { gaps: a.gaps } : {} };
}
var partOf = (rs) => rs.length ? { n: rs.length, tok: sum(rs.flatMap((r) => r.tokens)), usd: sum(rs.map((r) => r.usd ?? 0)) } : null;
var attemptAt = (all, task, t) => all.findLast((a) => a.task === task && t !== null && a.dispatch !== null && a.t_open <= t + 60 && (a.t_close === null || t <= a.t_close));
function filesOf(sessions, threads) {
  const out = { agent: /* @__PURE__ */ new Map(), main: /* @__PURE__ */ new Map(), brief: /* @__PURE__ */ new Map(), children: /* @__PURE__ */ new Map(), ofThread: /* @__PURE__ */ new Map() }, first = (m, k, v) => {
    if (!m.has(k)) m.set(k, v);
  };
  for (const [file, s] of sessions) {
    if (s.child) {
      first(out.agent, `${s.parent} ${s.id}`, file);
      const mine = out.children.get(s.parent);
      if (mine) mine.push(file);
      else out.children.set(s.parent, [file]);
      continue;
    }
    first(out.main, s.id, file);
    if (s.first !== null) first(out.brief, briefCore(s.first), file);
  }
  for (const [sid, th] of threads) if (th) first(out.ofThread, th, sid);
  return out;
}
function workerFile(row, files, brief) {
  if (row.tool === "Agent") return files.agent.get(`${row.session} agent-${row.id}`) ?? null;
  const sid = files.ofThread.get(row.thread), core = brief.trim();
  return (sid !== void 0 ? files.main.get(sid) : null) ?? (core ? files.brief.get(core) : null) ?? null;
}
var analyzed = memoOfFile("dispatch cost", TRANSCRIPT_VERSION, (file, platform, brief, cfg, project) => platform === "claude" ? analyze(file, brief, cfg, project) : workerAnalysis(platform, file, cfg, project));
var callsOf = memoOfFile("dispatch calls", TRANSCRIPT_VERSION, (file, ids, keys) => {
  const { calls, stamps } = dispatchCalls(file, ids, new Set(keys));
  return { calls: [...calls], stamps: [...stamps] };
});
function measure(rows, { recs, sessions }, { threads = sessionThreads(), cfg = costConfig(), routed = [], platforms = /* @__PURE__ */ new Map(), project = null } = {}) {
  const platformOf = (file) => platforms.get(file) ?? "claude";
  const byPath = /* @__PURE__ */ new Map(), pmOf = new Map([...sessions].filter(([, s]) => !s.child).map(([p, s]) => [s.id, p])), reports = new Map(rows.filter((r) => r.t === "report").map((r) => [r.id, r]));
  for (const r of recs) {
    const v = byPath.get(r.path);
    if (v) v.push(r);
    else byPath.set(r.path, [r]);
  }
  for (const v of byPath.values()) v.sort((a, b) => a.t - b.t);
  const since = recs.reduce((m, r) => Math.min(m, r.t), Infinity), mine = rows.filter((r) => r.t === "dispatch" && typeof r.id === "string" && pmOf.has(r.session));
  const scans = new Map(
    [...new Set(mine.map((r) => r.session))].map((sid) => {
      if (platformOf(pmOf.get(sid)) !== "claude") return [sid, { calls: /* @__PURE__ */ new Map(), stamps: /* @__PURE__ */ new Map() }];
      const keys = rows.filter((r) => r.t === "msg" && typeof r.key === "string" && r.key.startsWith(`${sid.slice(0, 8)}.`)).map((r) => r.key.split(".")[1].slice(0, 8));
      const { calls, stamps } = callsOf(
        pmOf.get(sid),
        mine.filter((r) => r.session === sid).map((r) => r.id),
        [...new Set(keys)]
      );
      return [sid, { calls: new Map(calls), stamps: new Map(stamps) }];
    })
  );
  const files = filesOf(sessions, threads);
  const out = mine.map((r) => {
    const pm = pmOf.get(r.session), { calls, stamps } = scans.get(r.session), use = calls.get(r.id), t = use?.t ?? epoch(r.ts), before = use ? [...stamps.values()].filter((v) => v <= use.t) : [], anchor = before.length ? Math.max(...before) : null;
    const worker = workerFile(r, files, use?.brief ?? ""), own = worker && byPath.get(worker) || [], running = !reports.has(r.id), attempt = attemptAt(routed, r.task, t);
    const cost2 = worker ? analyzed(worker, platformOf(worker), platformOf(worker) === "claude" ? use?.brief ?? "" : "", cfg, project) : reports.get(r.id)?.cost ?? null, subs = worker ? (files.children.get(sessions.get(worker).id) ?? []).flatMap((p) => byPath.get(p) ?? []) : [];
    const I = cost2?.stages?.I ?? null, D = worker ? partOf([...own, ...subs]) : cost2?.total ?? null;
    return {
      id: r.id,
      task: r.task ?? null,
      role: r.role ?? null,
      model: r.model ?? null,
      tool: r.tool ?? null,
      t,
      pm,
      worker,
      running,
      anchor,
      shared: null,
      A: anchor !== null && anchor >= since ? partOf((byPath.get(pm) ?? []).filter((x) => x.t >= anchor && x.t <= use.t)) : null,
      B_chars: use ? [...use.brief].length : null,
      B_tok: use ? Math.round([...use.brief].length / CHARS_PER_TOKEN) : null,
      C1: partOf(own.slice(0, 1)),
      I,
      D,
      calls: cost2?.stages ? cost2.stages.I?.calls ?? 0 : null,
      wall_s: cost2?.wall_I ?? null,
      share: I && D && !running ? I.tok / D.tok : null,
      cost: cost2,
      kind: attempt?.kind ?? null,
      candidate: attempt?.candidate ?? null,
      outcome: attempt?.outcome ?? null
    };
  }).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  for (const d of out) if (d.A) d.shared = out.filter((x) => x.A && x.pm === d.pm && x.anchor === d.anchor).length - 1;
  return out;
}
var METRICS = ["A", "B_tok", "C1", "I", "D", "share"];
function medianOf(values) {
  const v = [...values].sort((a, b) => a - b), n = v.length;
  return n ? { n, median: (v[n - 1 >> 1] + v[n >> 1]) / 2, min: v[0], max: v[n - 1] } : { n: 0 };
}
function medians(ds) {
  const of = (k) => ds.flatMap((d) => k === "D" && d.running || d[k] === null ? [] : typeof d[k] === "number" ? d[k] : d[k].tok);
  return Object.fromEntries(METRICS.map((k) => [k, medianOf(of(k))]));
}
async function usageOfAll(since) {
  const all = await Promise.all(PLATFORM_NAMES.map((p) => loadUsage(since, p)));
  const platforms = /* @__PURE__ */ new Map();
  all.forEach((u, i) => {
    for (const f of u.sessions.keys()) platforms.set(f, PLATFORM_NAMES[i]);
  });
  return { usage: { recs: all.flatMap((u) => u.recs), sessions: new Map(all.flatMap((u) => [...u.sessions])) }, platforms };
}
var HELP = `usage: dispatch_cost [--cwd DIR] [--days N] [--json]
       dispatch_cost --id ID [--cwd DIR] [--days N] [--json]
       dispatch_cost --transcript FILE [--brief-file FILE] [--json]

Cost of dispatched workers by part and stage, from the project ledger and the transcripts (token sums of every type, list-price $).
  plain         = one line per ledger dispatch, then medians
  --id          = one worker: stages, largest tool results, slowest commands, anomalies, notes; the block the dispatch hook gives the PM. The transcript gone: the cost stored on its report row
  --transcript  = the same for one Claude transcript; --brief-file = its brief (Gate:, Role:, Nodes:, state note lines)
  --json        = the same as JSON; plain: with each dispatch's routing kind, candidate and outcome, joined by its Task: name
Parts of a dispatch:
  A   PM lookup: the PM's main-thread responses from the last recorded manager message to the dispatch call. Dispatches of one message share the span (shared): do not add them up
  B   brief: characters, tokens at ${CHARS_PER_TOKEN} characters each (estimate)
  C1  the worker's first response: fixed start-up load + brief
  I   worker intake, the stage below; calls and wall time too
  D   worker total with its sub-agents; partial while it runs: left out of the median
Stages of a worker's responses. A work write = an edit tool outside the run's .tmp/ and not on the brief's state note, or a git commit:
  I  before the first work write
  E  the first work write and everything not below
  G  a shell call holding the brief's Gate: command, and the responses right after it that only wait or read under .tmp/
  W  no write, after the last G (none: after the last work write)
  T  no write, before that point, a shell call matching cost.test_re
Platforms: Claude, Codex and Antigravity workers get stages from their own records; a record without the tool calls (Antigravity transcript not aligned with its model calls) gives none. gaps = what a record cannot say, never estimated.
  A and B of a Codex or Antigravity PM's dispatch: null (its dispatch call is read from Claude PMs only); the dispatch keeps its ledger time.
Stage time: records sorted chronologically; each gap is model time (ends in model output, to that response's stage) or wait time (otherwise, to the response whose call it followed; a wait before the first response goes to I). Stage model_s + wait_s sum to the run's span. slow: top cost.top_n shell commands by longest single run (background commands count until completion); a single run above cost.slow_cmd_min (or cost.slow_cmd_min_project for the project root) adds a slow command reminder to !. A record without a timestamp adds to gaps, never estimated.
Anomalies (thresholds: config keys cost.*): no Gate: line, no gate call, many gate responses, large whole-file reads, re-reads, whole reads where the brief gave a span, large outputs, repeated commands, slow command.
Options:
  --cwd DIR   a directory of the project whose ledger is read (default: the working directory)
  --days N    dispatches and transcripts of the last N days (default 7)
Reads: <project>/docs/.agent/.ledger.jsonl, <config dir>/projects/**/*.jsonl, <state>/{session-acct.jsonl,routing/log.jsonl}
Writes: the parses in the store <state>/cache/quota-report/v3
Default: read-only
`;
var OPTIONS = { cwd: { type: "string" }, days: { type: "string" }, json: { type: "boolean" }, id: { type: "string" }, transcript: { type: "string" }, "brief-file": { type: "string" }, help: { type: "boolean", short: "h" } };
var pct = (v) => `${(100 * v).toFixed(0)}%`;
var lineOf = (d) => `${d.t === null ? "?" : stamp(d.t)} ${d.task ?? "?"} ${d.role ?? "?"}: A ${ktok(d.A?.tok)}${d.shared ? ` (shared+${d.shared})` : ""} B ${d.B_chars ?? "-"} ch ~${d.B_tok ?? "-"} tok C1 ${ktok(d.C1?.tok)} I ${ktok(d.I?.tok)} (${d.calls ?? "-"} calls) D ${ktok(d.D?.tok)}${d.running ? " running" : ""} share ${d.share === null ? "-" : pct(d.share)}`;
async function main(argv) {
  const fail = (message, rc = 1) => {
    process.stderr.write(`dispatch_cost: ${message}
`);
    return rc;
  };
  let v, days;
  try {
    v = parseArgs({ args: [...argv], options: OPTIONS }).values;
    days = Number(v.days ?? 7);
    if (!(days > 0)) throw new Error(`--days ${v.days}: want a number above 0`);
    if (v.id !== void 0 && v.transcript !== void 0) throw new Error("--id and --transcript exclude each other");
    if (v["brief-file"] !== void 0 && v.transcript === void 0) throw new Error("--brief-file needs --transcript");
  } catch (e) {
    return fail(e.message, 2);
  }
  const say = (s) => {
    process.stdout.write(`${s}
`);
  }, json = (x) => say(JSON.stringify(x, null, 1));
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (v.transcript !== void 0) {
    if (!fs4.existsSync(v.transcript)) return fail(`no file ${v.transcript}`);
    const c = analyze(v.transcript, v["brief-file"] === void 0 ? "" : fs4.readFileSync(v["brief-file"], "utf8"));
    if (v.json) json(c);
    else say(costBlock(path2.basename(v.transcript, ".jsonl"), c));
    return 0;
  }
  const cwd = path2.resolve(v.cwd ?? "."), root = projectRoot(cwd), project = projectOf(cwd);
  if (root === null) return fail(`no project above ${cwd}`);
  const { ledger } = docsPaths(root), since = Date.now() / 1e3 - days * 86400, rows = readLedger(ledger);
  const { usage, platforms } = await usageOfAll(since), ds = measure(rows, usage, { routed: attempts(readRows()).filter((a) => a.project === project), platforms, project: projectStateRoot(root) }).filter((d) => d.t === null || d.t >= since);
  if (v.id !== void 0) {
    const d = ds.find((x) => x.id === v.id), c = d?.cost ?? rows.findLast((r) => r.t === "report" && r.id === v.id)?.cost ?? null;
    if (!c) return fail(d ? `${v.id}: no Claude transcript for this worker and no cost on its report row` : `no dispatch ${v.id} with a PM transcript in the last ${days} days (ledger ${ledger})`);
    if (v.json) json(c);
    else say(costBlock(d?.task ?? v.id, c));
    return 0;
  }
  if (v.json) {
    json(ds);
    return 0;
  }
  say(`ledger ${ledger}: ${ds.length} dispatches since ${stamp(since)}`);
  for (const d of ds) say(lineOf(d));
  for (const [k, m] of Object.entries(medians(ds))) {
    const f = k === "share" ? pct : k === "B_tok" ? (x) => x.toFixed(0) : ktok;
    say(`median ${k}: n ${m.n}${"median" in m ? ` ${f(m.median)} (${f(m.min)}-${f(m.max)})` : ""}`);
  }
  return 0;
}

export {
  STAGES,
  normPath,
  costBlock,
  workerCost,
  measure,
  medianOf,
  main
};
//# sourceMappingURL=chunk-DP7LFCSV.mjs.map
