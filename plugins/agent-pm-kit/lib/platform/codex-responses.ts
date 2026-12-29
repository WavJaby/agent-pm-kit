// SPDX-License-Identifier: MIT
// Codex rollout -> its responses (one per token_usage_record) with tool calls, text and result sizes: what lib/quota/dispatch-cost.ts reads. Spend and model: codex-usage.ts (rolloutParser, rolloutSpend).
// Order inside a rollout: a response's call items, its usage record, then the command, file change and MCP items the calls ran; those run items join the call they follow.
// Code-mode `exec` calls are containers, not tools: their commands are the CommandExecution items. No Read tool exists: reads are shell commands.
import fs from "node:fs";
import { epoch, isObj, parseJson } from "../quota/parse.ts";
import { applyTimeline, type CmdRun, type Response, type Responses, type TimelineEvent, type ToolUse } from "./claude-responses.ts";
import { rolloutParser, rolloutSpend } from "./codex-usage.ts";

// Codex call name -> the name the stages know: a wait for a background job is TaskOutput here.
const CALL_NAME: Readonly<Record<string, string>> = { wait: "TaskOutput", wait_agent: "TaskOutput" };

type Group = { tools: ToolUse[] };

const size = (s: string): number => [...s].length; // code points
const textOf = (v: unknown): string => (typeof v === "string" ? v : Array.isArray(v) ? v.map((x) => (typeof x?.text === "string" ? x.text : "")).join("") : "");
const argsOf = (v: unknown): Record<string, any> => {
  const o = typeof v === "string" ? parseJson(v) : v;
  return isObj(o) ? o : {};
};

/** The rollout's responses in order; brief = its first prompt (codex-usage's rolloutParser). Missing file: none. */
export function codexResponses(file: string): Responses & { brief: string } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { first: null, responses: [], chars: new Map(), pre_wait_s: 0, cmds: [], gaps: [], brief: "" };
    throw e;
  }
  const into = rolloutParser.empty(),
    chars = new Map<string, number>(),
    done: { t: number; groups: Group[]; text: string[] }[] = [],
    rawEvents: { t: number; seq: number; kind: "model" | "wait"; respIdx?: number; ownerIdx?: number; cmd?: string }[] = [],
    cmds: CmdRun[] = [],
    pendingFnShell = new Map<string, { command: string; t_call: number }>(),
    fnOwner = new Map<string, number>(),
    gaps: string[] = [];
  let groups: Group[] = [],
    current: Group | undefined,
    said: string[] = [],
    seq = 0,
    hasUntimed = false;
  const open = (): Group => {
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
      done.push({ t: into.usage.at(-1)![1], groups, text: said });
      groups = [];
      said = [];
      continue;
    }
    const p = isObj(d.payload) ? d.payload : null;
    if (d.type === "response_item" && p) {
      if (p.type === "function_call") {
        const name = CALL_NAME[p.name] ?? String(p.name ?? ""),
          input = argsOf(p.arguments);
        open().tools.push({ id: p.call_id ?? null, name, input });
        if (typeof p.call_id === "string") fnOwner.set(p.call_id, done.length);
        if ((name === "Bash" || name === "PowerShell") && typeof p.call_id === "string") pendingFnShell.set(p.call_id, { command: String(input.command ?? ""), t_call: t });
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (p.type === "custom_tool_call") {
        open();
        if (typeof p.call_id === "string") fnOwner.set(p.call_id, done.length);
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (p.type === "reasoning" || (p.type === "message" && p.role === "assistant")) {
        rawEvents.push({ t, seq: seq++, kind: "model", respIdx: done.length });
      } else if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
        let ownerIdx: number | undefined;
        if (typeof p.call_id === "string") {
          ownerIdx = fnOwner.get(p.call_id);
          fnOwner.delete(p.call_id);
          if (p.type === "function_call_output") {
            chars.set(p.call_id, size(textOf(p.output)));
            const fn = pendingFnShell.get(p.call_id);
            if (fn) {
              pendingFnShell.delete(p.call_id);
              cmds.push({ command: fn.command, s: Math.max(0, t - fn.t_call) });
            }
          }
        }
        rawEvents.push({ t, seq: seq++, kind: "wait", ...(ownerIdx !== undefined ? { ownerIdx } : {}) });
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
        if (typeof it.id === "string") chars.set(it.id, size(String(it.aggregated_output ?? "")));
        rawEvents.push({ t, seq: seq++, kind: "wait", cmd });
      } else if (it.type === "FileChange") {
        for (const f of Object.keys(isObj(it.changes) ? it.changes : {})) (current ?? open()).tools.push({ id: it.id ?? null, name: "Edit", input: { file_path: f } });
        rawEvents.push({ t, seq: seq++, kind: "wait" });
      } else if (it.type === "McpToolCall") {
        const name = it.server === "t3-code" ? String(it.tool) : `mcp__${it.server}__${it.tool}`;
        (current ?? open()).tools.push({ id: it.id ?? null, name, input: argsOf(it.arguments) });
        rawEvents.push({ t, seq: seq++, kind: "wait" });
      } else rawEvents.push({ t, seq: seq++, kind: "wait" });
    } else rawEvents.push({ t, seq: seq++, kind: "wait" });
  }
  const spend = rolloutSpend(into);
  const responses: Response[] = done.map((r, k) => ({
    t: r.t,
    cwd: into.meta.cwd || null,
    model: spend[k]!.model,
    tokens: spend[k]!.tokens,
    usd: spend[k]!.usd,
    tools: r.groups.flatMap((g) => g.tools),
    text: r.text,
    model_s: 0,
    wait_s: 0,
  }));
  const timeline: TimelineEvent[] = rawEvents.map((e) =>
    e.kind === "model" && e.respIdx !== undefined && e.respIdx < responses.length ? { t: e.t, seq: e.seq, kind: "model", resp: responses[e.respIdx]! } : { t: e.t, seq: e.seq, kind: "wait", ...(e.ownerIdx !== undefined && e.ownerIdx < responses.length ? { owner: responses[e.ownerIdx]! } : {}) },
  );
  const { first, pre_wait_s } = applyTimeline(responses, timeline);
  rawEvents.sort((a, b) => a.t - b.t || a.seq - b.seq);
  for (let i = 1; i < rawEvents.length; i++) {
    const e = rawEvents[i]!;
    if (e.cmd !== undefined) {
      const dt = e.t - rawEvents[i - 1]!.t;
      if (dt > 0) cmds.push({ command: e.cmd, s: dt });
    }
  }
  if (hasUntimed) gaps.push("record without timestamp: stage times exclude untimed gaps");
  return { first, responses, chars, pre_wait_s, cmds, gaps, brief: into.meta.first };
}
