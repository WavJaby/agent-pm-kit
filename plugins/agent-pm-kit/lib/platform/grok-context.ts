// SPDX-License-Identifier: MIT
// Grok ContextReader: no transcript reader; answers "no data" everywhere.
import path from "node:path";
import type { ContextReader } from "./types.ts";

export const grokContext: ContextReader = {
  text: { transcript: "Grok transcript", usage: "Grok token usage", stateUsage: "Grok usage", modelWidth: 16 },
  hasWindow: false,
  sessionOf: (file) => path.parse(file).name,
  transcripts: async () => [],
  find: async () => null,
  measure: () => null,
  main: () => null,
  compactions: () => [],
  lastCompaction: () => null,
};
