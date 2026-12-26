// SPDX-License-Identifier: MIT
// Antigravity conversation -> its responses: one per model call (the database's gen_metadata, in step order: tokens, model, time) with the calls of its planner step (the brain transcript's PLANNER_RESPONSE, same count and order).
// Counts differ, or no transcript: aligned false, tools and text empty, so no stage is derived from a guess.
// Sizes of tool results are not in the transcript: no chars.
import fs from "node:fs";
import path from "node:path";
import { isObj, parseJson } from "../quota/parse.ts";
import { brainTranscript } from "./antigravity-transcript.ts";
import { antigravityCost, readAntigravityConv } from "./antigravity-usage.ts";
import type { Response, Responses, ToolUse } from "./claude-responses.ts";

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

/** The planner steps of a transcript in order; null = no transcript. */
function plannerSteps(file: string): { tools: ToolUse[]; text: string[] }[] | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  const out: { tools: ToolUse[]; text: string[] }[] = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"PLANNER_RESPONSE"')) continue;
    const o = parseJson(line);
    if (o?.type !== "PLANNER_RESPONSE") continue;
    const calls: any[] = Array.isArray(o.tool_calls) ? o.tool_calls : [];
    out.push({ tools: calls.map((c) => toolOf(String(c?.name ?? ""), argsOf(c?.args))), text: typeof o.content === "string" && o.content ? [o.content] : [] });
  }
  return out;
}

/** Brain transcript of a conversation database conversations/<id>.db: the same root's brain/<id>/. */
export const transcriptOfDb = (db: string): string => brainTranscript(path.join(path.dirname(path.dirname(db)), "brain"), path.basename(db, ".db"));

/** The conversation's responses; brief = its first prompt. aligned: the transcript's planner steps match its model calls one to one. */
export function antigravityResponses(db: string): Responses & { aligned: boolean; brief: string } {
  const conv = readAntigravityConv(db);
  if (!conv) return { first: null, responses: [], chars: new Map(), aligned: false, brief: "" };
  const steps = plannerSteps(transcriptOfDb(db)),
    aligned = steps !== null && steps.length === conv.calls.length;
  const responses: Response[] = conv.calls.map((c, k) => ({
    t: c.t,
    cwd: conv.cwd || null,
    model: c.model,
    tokens: c.tokens,
    usd: antigravityCost(c.model, c.tokens, c.t)?.usd ?? null,
    tools: aligned ? steps[k]!.tools : [],
    text: aligned ? steps[k]!.text : [],
  }));
  return { first: conv.start, responses, chars: new Map(), aligned, brief: conv.first };
}
