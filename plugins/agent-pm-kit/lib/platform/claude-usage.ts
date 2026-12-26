// SPDX-License-Identifier: MIT
// Claude transcript -> usage records, titles, first prompt, delegation evidence (transcriptParser, through lib/quota/store.ts).
import { cut, epoch, family, isObj, parseJson, type Parser, type Tokens } from "../quota/parse.ts";

/** One request: message id and requestId (a resumed transcript repeats messages: the reader drops repeats), epoch s, model id, tokens. A parse kept from before the id was stored holds the family there, which reads as that family at its current price. */
export type TranscriptRecord = [id: string | null, request: string | null, t: number, model: string, tokens: Tokens];
/** uses: tool_use id -> delegate_task brief; results: tool_use id -> child thread id; prompt = the first prompt's first 90 characters, first = all of it. */
export type Transcript = { custom_title: string | null; summary: string | null; prompt: string | null; first: string | null; uses: Record<string, string>; results: Record<string, string>; recs: TranscriptRecord[] };

const PROMPT_CHARS = 90;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const joined = (c: unknown, keep: (x: Record<string, any>) => boolean): string =>
  Array.isArray(c)
    ? c
        .filter((x) => isObj(x) && keep(x))
        .map((x) => x.text ?? "")
        .join(" ")
    : typeof c === "string"
      ? c
      : "";

/** A delegate_task tool_use (input.task) and its tool_result (childThreadId), joined by tool_use id. */
function delegation(d: any, into: Transcript): void {
  const content = d?.message?.content;
  for (const b of Array.isArray(content) ? content : []) {
    if (b?.type === "tool_use" && String(b.name ?? "").includes("delegate_task")) {
      const task = text(b.input?.task);
      if (task && b.id) into.uses[b.id] = task;
    } else if (b?.type === "tool_result" && b.tool_use_id) {
      const child = /"childThreadId":\s*"([^"]+)"/.exec(joined(b.content, () => true));
      if (child) into.results[b.tool_use_id] = child[1]!;
    }
  }
}

export const transcriptParser: Parser<Transcript> = {
  name: "transcript",
  empty: () => ({ custom_title: null, summary: null, prompt: null, first: null, uses: {}, results: {}, recs: [] }),
  line(line, into) {
    const usage = line.includes('"usage"'),
      child = line.includes("delegate_task") || line.includes("childThreadId");
    const named = !usage && (line.includes('"customTitle"') || line.includes('"summary"') || (into.prompt === null && line.includes('"type":"user"')));
    if (!usage && !child && !named) return; // most bytes of a transcript: never parsed
    const d = parseJson(line);
    if (!isObj(d)) return;
    if (child) delegation(d, into);
    if (named) {
      if (text(d.customTitle)) into.custom_title = text(d.customTitle);
      else if (d.type === "summary") into.summary = text(d.summary) || into.summary;
      else if (d.type === "user" && into.prompt === null && !d.isMeta && isObj(d.message)) {
        const t = joined(d.message.content, (x) => x.type === "text").trim();
        if (t && !t.startsWith("<")) {
          into.prompt = cut(t, PROMPT_CHARS);
          into.first = t;
        }
      }
    }
    if (!usage) return;
    const msg = d.message,
      u = isObj(msg) ? msg.usage : null,
      t = epoch(d.timestamp);
    if (!isObj(u) || !Object.keys(u).length || family(msg.model) === null || t === null) return;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    into.recs.push([msg.id ?? null, d.requestId ?? null, t, msg.model, [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, (u.cache_creation_input_tokens ?? 0) - w1h, w1h]]);
  },
};
