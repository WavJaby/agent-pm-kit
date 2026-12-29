// SPDX-License-Identifier: MIT
// Antigravity conversation -> its responses: one per model call (the database's gen_metadata, in step order: tokens, model, time) with the calls of its planner step (the brain transcript's PLANNER_RESPONSE, same count and order).
// Counts differ, or no transcript: aligned false, tools and text empty, so no stage is derived from a guess.
// Sizes of tool results are not in the transcript: no chars.
import fs from "node:fs";
import path from "node:path";
import { epoch, isObj, parseJson } from "../quota/parse.ts";
import { brainTranscript } from "./antigravity-transcript.ts";
import { antigravityCost, readAntigravityConv } from "./antigravity-usage.ts";
import { applyTimeline, type CmdRun, type Response, type Responses, type TimelineEvent, type ToolUse } from "./claude-responses.ts";

const argsOf = (v: unknown): Record<string, any> => {
  const o = typeof v === "string" ? parseJson(v) : v;
  return isObj(o) ? o : {};
};

/** One planner call -> the tool it ran, named as the stages know it (run_command = Bash, read_file = Read with offset/limit from its line range). */
function toolOf(name: string, a: Record<string, any>): ToolUse {
  switch (name) {
    case "run_command":
      return { id: null, name: "Bash", input: { command: String(a.CommandLine ?? "") } };
    case "read_file": {
      const input: Record<string, any> = { file_path: a.Path },
        start = Number(a.StartLine),
        end = Number(a.EndLine);
      if (a.StartLine !== undefined && Number.isFinite(start)) input.offset = start;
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

const BG_NOTICE = /Tool is running as a background task with task id:\s*([^\s.,;'"`]+)/i;

type PlannerStep = { tools: ToolUse[]; text: string[]; seq: number };
type OtherEvent = { type: string; t: number; seq: number; content: unknown; sender: unknown };

/** The transcript's planner steps and timed non-planner records in order; null = no transcript. */
function readTranscript(file: string): { steps: PlannerStep[]; others: OtherEvent[]; hasUntimed: boolean } | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const steps: PlannerStep[] = [],
    others: OtherEvent[] = [];
  let seq = 0,
    hasUntimed = false;
  for (const line of text.split("\n")) {
    if (!line) continue;
    const o = parseJson(line);
    if (!isObj(o)) continue;
    const mySeq = seq++;
    if (o.type === "PLANNER_RESPONSE") {
      const calls: any[] = Array.isArray(o.tool_calls) ? o.tool_calls : [];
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

/** Brain transcript of a conversation database conversations/<id>.db: the same root's brain/<id>/. */
export const transcriptOfDb = (db: string): string => brainTranscript(path.join(path.dirname(path.dirname(db)), "brain"), path.basename(db, ".db"));

/** The conversation's responses; brief = its first prompt. aligned: the transcript's planner steps match its model calls one to one. */
export function antigravityResponses(db: string): Responses & { aligned: boolean; brief: string } {
  const conv = readAntigravityConv(db);
  if (!conv) return { first: null, responses: [], chars: new Map(), pre_wait_s: 0, cmds: [], gaps: [], aligned: false, brief: "" };
  const tr = readTranscript(transcriptOfDb(db)),
    aligned = tr !== null && tr.steps.length === conv.calls.length;
  const responses: Response[] = conv.calls.map((c, k) => ({
    t: c.t,
    cwd: conv.cwd || null,
    model: c.model,
    tokens: c.tokens,
    usd: antigravityCost(c.model, c.tokens, c.t)?.usd ?? null,
    tools: aligned ? tr.steps[k]!.tools : [],
    text: aligned ? tr.steps[k]!.text : [],
    model_s: 0,
    wait_s: 0,
  }));
  if (!aligned) return { first: conv.start, responses, chars: new Map(), pre_wait_s: 0, cmds: [], gaps: [], aligned: false, brief: conv.first };
  const gaps: string[] = [];
  if (conv.calls.some((c) => c.untimed)) gaps.push("some model calls have no step timestamp: stage times exclude untimed gaps");
  if (tr.hasUntimed) gaps.push("record without timestamp: stage times exclude untimed gaps");
  type AgyEv = TimelineEvent & { type?: string; content?: unknown; sender?: unknown };
  const events: AgyEv[] = [...responses.map((resp, k): AgyEv => ({ t: resp.t, seq: tr.steps[k]!.seq, kind: "model", resp })), ...tr.others.map((o): AgyEv => ({ t: o.t, seq: o.seq, kind: "wait", type: o.type, content: o.content, sender: o.sender }))];
  if (conv.start !== null && !tr.others.some((o) => o.type === "USER_INPUT")) events.push({ t: conv.start, seq: -1, kind: "wait", type: "START" });
  events.sort((a, b) => a.t - b.t || a.seq - b.seq);
  const cmds: CmdRun[] = [];
  let pending: { shell: boolean; command: string; t_call: number; resp: Response }[] = [];
  const bgMap = new Map<string, { command: string; t_call: number; t_gen: number; resp: Response }>();
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    if (e.kind === "model") {
      pending = e.resp.tools.map((x) => ({ shell: x.name === "Bash" || x.name === "PowerShell", command: String(x.input.command ?? ""), t_call: e.t, resp: e.resp }));
      continue;
    }
    if (e.type === "GENERIC" && pending.length > 0) {
      const text = typeof e.content === "string" ? e.content : "",
        m = BG_NOTICE.exec(text),
        c = pending.shift()!;
      if (!c.shell) continue;
      if (m) bgMap.set(m[1]!, { command: c.command, t_call: c.t_call, t_gen: e.t, resp: c.resp });
      else if (i > 0) cmds.push({ command: c.command, s: Math.max(0, e.t - events[i - 1]!.t) });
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
  return { first, responses, chars: new Map(), pre_wait_s, cmds, gaps, aligned: true, brief: conv.first };
}
