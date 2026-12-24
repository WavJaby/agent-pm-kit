// SPDX-License-Identifier: MIT
// Benchmark $ per task from the local download, <state>/routing/benchmarks.local.json (scripts/bench_fetch.py writes it; the shipped declarations hold no costs).
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "../paths.ts";
import { isObj, parseJson } from "../quota/parse.ts";
import { modelKey } from "./log.ts";

export const cellKey = (model: string, effort: string): string => `${model} ${effort}`;
const mean = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0) / v.length;

/** cellKey -> $: the mean of the sources that state $ per task, else of those per trial; a cell none of them has takes the cost table's. Empty without a download. */
export function taskCosts(file = path.join(stateRoot(), "routing", "benchmarks.local.json")): Map<string, number> {
  let doc: any;
  try { doc = parseJson(fs.readFileSync(file, "utf8")); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const by = new Map<string, Record<string, number[]>>(), rows = (v: unknown): any[] => (Array.isArray(v) ? v.filter((r) => isObj(r) && typeof r.model === "string") : []);
  for (const r of rows(doc?.task_cost)) {
    const key = cellKey(modelKey(r.model), r.effort), per = by.get(key) ?? {};
    (per[r.per] ??= []).push(r.usd);
    by.set(key, per);
  }
  const out = new Map([...by].map(([key, per]) => [key, mean(per.task ?? per.trial ?? [])]));
  for (const r of rows(doc?.cost?.table)) { const key = cellKey(modelKey(r.model), r.effort); if (!out.has(key)) out.set(key, r.cost_p50_usd); }
  return out;
}
