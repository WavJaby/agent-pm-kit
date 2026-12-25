// SPDX-License-Identifier: MIT
// Codex rollouts as a ContextReader.
import path from "node:path";
import { linesBackward } from "../lines-backward.ts";
import { codexHomes } from "../paths.ts";
import { epoch, parseJson } from "../quota/parse.ts";
import { isCompaction } from "./codex-transcript.ts";
import { contextOf, rollouts } from "./codex-usage.ts";
import type { ContextReader, ContextReading } from "./types.ts";

/** Session id of a rollout: the UUID that ends its name. */
const sessionOf = (file: string): string => path.parse(file).name.slice(-36);
const transcripts = async (): Promise<string[]> => (await Promise.all(codexHomes().map(rollouts))).flat().map((s) => s.file);

function measure(file: string): ContextReading | null {
  const c = contextOf(file);
  return c && { session: sessionOf(file), model: c.model, at: new Date(c.t * 1000).toISOString(), tokens: c.tokens, window: c.window };
}

function lastCompaction(file: string): number | null {
  for (const { line } of linesBackward(file)) {
    if (!line.includes("ompact")) continue; // `compacted`, `ContextCompaction`
    const o = parseJson(line),
      t = isCompaction(o) ? epoch(o.timestamp) : null;
    if (t !== null) return t;
  }
  return null;
}

export const codexContext: ContextReader = {
  text: { transcript: "Codex rollout", usage: "token_count with info", stateUsage: "token_count with info", modelWidth: 16 },
  hasWindow: true,
  sessionOf,
  transcripts,
  find: async (session) => (await transcripts()).find((f) => sessionOf(f) === session) ?? null,
  measure,
  main: measure,
  compactions: () => [],
  lastCompaction,
};
