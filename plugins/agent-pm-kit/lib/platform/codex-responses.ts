// SPDX-License-Identifier: MIT
// Codex rollout -> its responses (one per token_usage_record) with tool calls, text and result sizes: what lib/quota/dispatch-cost.ts reads. Spend and model: codex-usage.ts (rolloutParser, rolloutSpend).
// Order inside a rollout: a response's call items, its usage record, then the command, file change and MCP items the calls ran; those run items join the call they follow.
// Code-mode `exec` calls are containers, not tools: their commands are the CommandExecution items. No Read tool exists: reads are shell commands.
import fs from "node:fs";
import { epoch, isObj, parseJson } from "../quota/parse.ts";
import type { Response, Responses, ToolUse } from "./claude-responses.ts";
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
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { first: null, responses: [], chars: new Map(), brief: "" };
    throw e;
  }
  const into = rolloutParser.empty(),
    chars = new Map<string, number>(),
    done: { t: number; groups: Group[]; text: string[] }[] = [];
  let groups: Group[] = [],
    current: Group | undefined,
    said: string[] = [],
    first: number | null = null;
  const open = (): Group => {
    current = { tools: [] };
    groups.push(current);
    return current;
  };
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (first === null) first = epoch(parseJson(line)?.timestamp);
    const before = into.usage.length;
    rolloutParser.line(line, into);
    if (into.usage.length > before) {
      done.push({ t: into.usage.at(-1)![1], groups, text: said });
      groups = [];
      said = [];
      continue;
    }
    if (!line.includes('"response_item"') && !line.includes('"item_completed"')) continue;
    const d = parseJson(line);
    if (!isObj(d) || !isObj(d.payload)) continue;
    const p = d.payload;
    if (d.type === "response_item") {
      if (p.type === "function_call") open().tools.push({ id: p.call_id ?? null, name: CALL_NAME[p.name] ?? String(p.name ?? ""), input: argsOf(p.arguments) });
      else if (p.type === "custom_tool_call") open();
      else if (p.type === "function_call_output" && typeof p.call_id === "string") chars.set(p.call_id, size(textOf(p.output)));
    } else if (d.type === "event_msg" && p.type === "item_completed" && isObj(p.item)) {
      const it = p.item;
      if (it.type === "AgentMessage") said.push(textOf(it.content));
      else if (it.type === "CommandExecution") {
        const cmd = Array.isArray(it.command) ? String(it.command.at(-1) ?? "") : String(it.command ?? "");
        (current ?? open()).tools.push({ id: it.id ?? null, name: "Bash", input: { command: cmd } });
        if (typeof it.id === "string") chars.set(it.id, size(String(it.aggregated_output ?? "")));
      } else if (it.type === "FileChange") {
        for (const file of Object.keys(isObj(it.changes) ? it.changes : {})) (current ?? open()).tools.push({ id: it.id ?? null, name: "Edit", input: { file_path: file } });
      } else if (it.type === "McpToolCall") {
        const name = it.server === "t3-code" ? String(it.tool) : `mcp__${it.server}__${it.tool}`;
        (current ?? open()).tools.push({ id: it.id ?? null, name, input: argsOf(it.arguments) });
      }
    }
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
  }));
  return { first, responses, chars, brief: into.meta.first };
}
