// SPDX-License-Identifier: MIT
// Antigravity brain transcripts as a ContextReader. They record no context window and no compaction.
import path from "node:path";
import { isFile, names } from "../files-under.ts";
import { tail } from "../lines-backward.ts";
import { home, t3AntigravityInstances } from "../paths.ts";
import { parseJson } from "../quota/parse.ts";
import { antigravitySession, brainTranscript, cliBrain } from "./antigravity-transcript.ts";
import type { ContextReader, ContextReading } from "./types.ts";

/** T3 instances, then the CLI home. */
const transcripts = async (): Promise<string[]> => [...t3AntigravityInstances().map((i) => path.join(i.dir, "antigravity-acp", "brain")), cliBrain(home())].flatMap((b) => names(b).map((id) => brainTranscript(b, id))).filter(isFile);

/** Input + cache read of the last PLANNER_RESPONSE that carries token counts. */
function measure(file: string): ContextReading | null {
  for (const line of tail(file)) {
    if (!line.includes('"PLANNER_RESPONSE"')) continue;
    const o = parseJson(line),
      counts = o?.type === "PLANNER_RESPONSE" ? [o.input_tokens, o.cache_read_tokens].filter((n) => typeof n === "number") : [];
    if (counts.length) return { session: antigravitySession(file), model: typeof o.model === "string" ? o.model : null, at: typeof o.created_at === "string" ? o.created_at : null, tokens: Math.trunc(counts.reduce((s, n) => s + n, 0)), window: null };
  }
  return null;
}

export const antigravityContext: ContextReader = {
  text: { transcript: "Antigravity brain transcript", usage: "PLANNER_RESPONSE token usage", stateUsage: "main-thread usage", modelWidth: 22 },
  hasWindow: false,
  sessionOf: antigravitySession,
  transcripts,
  find: async (session) => (await transcripts()).find((f) => antigravitySession(f) === session) ?? null,
  measure,
  main: measure,
  compactions: () => [],
  lastCompaction: () => null,
};
