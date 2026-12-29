// SPDX-License-Identifier: MIT
// Claude transcript -> its responses with their tool calls and text, and a PM transcript's dispatch calls: what lib/quota/dispatch-cost.ts measures. The usage-only parse the store keeps (claude-usage.ts) holds no tool call.
import fs from "node:fs";
import { cost, epoch, isObj, parseJson, type Tokens } from "../quota/parse.ts";

export type ToolUse = { id: string | null; name: string; input: Record<string, any> };
export type CmdRun = { command: string; s: number };
/** One request: the records sharing (message id, requestId); usage from the first, content blocks from all. usd null = unpriced (Codex, Antigravity). */
export type Response = { t: number; cwd: string | null; model: string | null; tokens: Tokens; usd: number | null; tools: ToolUse[]; text: string[]; model_s: number; wait_s: number };
/** first = epoch s of the first timed record; chars = tool_use id -> characters of its result; pre_wait_s = waiting s before the first response; cmds = shell command runs; gaps = untimed/unaligned notes. */
export type Responses = { first: number | null; responses: Response[]; chars: Map<string, number>; pre_wait_s: number; cmds: CmdRun[]; gaps: string[] };

export type TimelineEvent = { t: number; seq: number; kind: "model"; resp: Response } | { t: number; seq: number; kind: "wait"; owner?: Response };

/** Stable-sort timed events by timestamp and attribute each gap to model_s (ending in model output) or wait_s (following the prior response or explicit owner, or pre_wait_s before the first). */
export function applyTimeline(responses: Response[], events: TimelineEvent[]): { first: number | null; pre_wait_s: number } {
  if (!events.length) return { first: null, pre_wait_s: 0 };
  events.sort((a, b) => a.t - b.t || a.seq - b.seq);
  const firstModel = new Map<Response, number>();
  for (const e of events) if (e.kind === "model" && !firstModel.has(e.resp)) firstModel.set(e.resp, e.t);
  responses.sort((a, b) => (firstModel.get(a) ?? a.t) - (firstModel.get(b) ?? b.t));
  let pre_wait_s = 0,
    lastResp: Response | null = events[0]!.kind === "model" ? events[0]!.resp : null;
  for (let i = 1; i < events.length; i++) {
    const e = events[i]!,
      dt = e.t - events[i - 1]!.t;
    if (e.kind === "model") {
      e.resp.model_s += dt;
      lastResp = e.resp;
    } else {
      const target = e.owner ?? lastResp;
      if (target) target.wait_s += dt;
      else pre_wait_s += dt;
    }
  }
  return { first: events[0]!.t, pre_wait_s };
}

/** Records of the lines keep accepts: a PM transcript of ~70 MB is parsed only where it matters. A missing file holds none. */
function* records(file: string, keep: (line: string) => boolean): Generator<[record: Record<string, any>, line: string]> {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  for (const line of text.split("\n"))
    if (keep(line)) {
      const o = parseJson(line);
      if (isObj(o)) yield [o, line];
    }
}
const blocks = (o: Record<string, any>): Record<string, any>[] => (Array.isArray(o.message?.content) ? o.message.content.filter(isObj) : []);
const size = (s: string): number => {
  let n = s.length;
  for (const _ of s.matchAll(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)) n--;
  return n;
}; // code points
const charsOf = (c: unknown): number => (typeof c === "string" ? size(c) : Array.isArray(c) ? c.reduce((n, x) => n + (typeof x?.text === "string" ? size(x.text) : 0), 0) : 0);

function tokensOf(u: Record<string, any>): Tokens {
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, (u.cache_creation_input_tokens ?? 0) - w1h, w1h];
}

const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const EVENT_TYPES = new Set(["user", "assistant", "attachment", "system", "progress"]);
const TASK_ID_RE = /<task-id>([^<]+)<\/task-id>/;
const BG_TASK_RE = /\b(?:backgroundTaskId|background(?: task)? with (?:task )?id|running in background with ID)[:\s]+([^\s.,;)'"`]+)/i;
const resultText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (typeof x?.text === "string" ? x.text : "")).join(" ") : "");

/** A tool_use block logged in several records (same id) counts once, in the response of its first record. */
export function readResponses(file: string): Responses {
  const responses: Response[] = [],
    chars = new Map<string, number>(),
    cmds: CmdRun[] = [],
    gaps: string[] = [],
    events: TimelineEvent[] = [],
    byKey = new Map<string, Response>(),
    seen = new Set<string>(),
    pendingShell = new Map<string, { command: string; t_call: number; resp: Response }>(),
    bgShell = new Map<string, { command: string; t_call: number; t_res: number; resp: Response }>();
  let seq = 0,
    hasUntimed = false;
  for (const [o] of records(file, (l) => l !== "")) {
    if (!EVENT_TYPES.has(o.type)) continue;
    const t = epoch(o.timestamp ?? o.attachment?.timestamp),
      msg = isObj(o.message) ? o.message : {};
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
        const tokens = tokensOf(msg.usage),
          $ = cost(msg.model, tokens);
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
        const tool: ToolUse = { id: b.id ?? null, name: b.name ?? "", input: isObj(b.input) ? b.input : {} };
        r.tools.push(tool);
        if (tool.id && SHELL_TOOLS.has(tool.name)) pendingShell.set(tool.id, { command: String(tool.input.command ?? ""), t_call: t, resp: r });
      }
      continue;
    }
    const waitEv: TimelineEvent = { t, seq: seq++, kind: "wait" };
    events.push(waitEv);
    const notice = o.type === "user" ? resultText(o.message?.content) : o.type === "attachment" && typeof o.attachment?.prompt === "string" ? o.attachment.prompt : "";
    if (notice.includes("<task-notification>")) {
      const tid = TASK_ID_RE.exec(notice)?.[1];
      if (tid && bgShell.has(tid)) {
        const bg = bgShell.get(tid)!;
        waitEv.owner = bg.resp;
        cmds.push({ command: bg.command, s: Math.max(0, t - bg.t_call) });
        bgShell.delete(tid);
      }
    }
    if (o.type === "user") {
      const gapSeen = new Set<number>();
      for (const b of blocks(o)) {
        if (b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const call = pendingShell.get(b.tool_use_id);
        if (!call) continue;
        pendingShell.delete(b.tool_use_id);
        const bgId = (typeof o.toolUseResult?.backgroundTaskId === "string" && o.toolUseResult.backgroundTaskId) || BG_TASK_RE.exec(resultText(b.content))?.[1] || null;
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

const BRIEF_KEY: Readonly<Record<string, string>> = { Agent: "prompt", "mcp__t3-code__delegate_task": "task" }; // the dispatch tools and where each holds the brief
const RECORD_IDS = /"(?:uuid|promptId)":"([0-9a-f]{8})/g;
const RESULT_OF = /"tool_use_id":"([^"]+)"/g;

export type DispatchCall = { t: number; brief: string };
/** One pass over a PM transcript. calls: dispatch id -> its tool call (a tool_result naming the id joins it); stamps: first 8 characters of a manager message's record id (keys) -> epoch s. */
export function dispatchCalls(file: string, ids: readonly string[], keys: ReadonlySet<string>): { calls: Map<string, DispatchCall>; stamps: Map<string, number> } {
  const uses = new Map<string, DispatchCall>(),
    calls = new Map<string, DispatchCall>(),
    stamps = new Map<string, number>(),
    names = Object.keys(BRIEF_KEY).map((n) => `"name":"${n}"`);
  // a result by its call, already read: every id against every line is ids x file size (half of a 45 s report)
  const keep = (l: string): boolean => l.includes('"source_uuid"') || names.some((n) => l.includes(n)) || [...l.matchAll(RESULT_OF)].some((m) => uses.has(m[1]!)) || [...l.matchAll(RECORD_IDS)].some((m) => keys.has(m[1]!));
  for (const [o, line] of records(file, keep)) {
    const t = epoch(o.timestamp);
    if (o.isSidechain || t === null) continue;
    for (const u of [o.uuid, o.promptId, o.attachment?.source_uuid]) if (typeof u === "string" && keys.has(u.slice(0, 8)) && !stamps.has(u.slice(0, 8))) stamps.set(u.slice(0, 8), t);
    for (const b of blocks(o)) {
      const key = b.type === "tool_use" ? BRIEF_KEY[b.name] : undefined;
      if (key) uses.set(b.id, { t, brief: String(b.input?.[key] ?? "") });
      const use = b.type === "tool_result" ? uses.get(b.tool_use_id) : undefined;
      if (use) for (const i of ids) if (line.includes(i) && !calls.has(i)) calls.set(i, use); // in the result text (taskId) or in toolUseResult (agentId)
    }
  }
  return { calls, stamps };
}
