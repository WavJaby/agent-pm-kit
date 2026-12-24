// SPDX-License-Identifier: MIT
// Reader of the routing log, <state>/routing/log.jsonl: dispatches, their reports and outcomes, and the attempts they make. Writer and row grammar: scripts/route_log.py.
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "../paths.ts";
import { FAMILIES, family, isObj, parseJson } from "../quota/parse.ts";

/** budget = budgetId of the account. */
export type Candidate = { model: string; effort: string; harness: string; budget: string };
type Common = { t: number; task: string; candidate: Candidate; project?: string | null; id?: string };
export type Dispatch = Common & { type: "dispatch"; kind: string; model_id?: string | null };
export type Row = Dispatch | (Common & { type: "report" }) | (Common & { type: "outcome"; outcome: string });
/** From the first dispatch of (project, task, candidate) to its outcome; a dispatch while it is open continues it. dispatch null = an outcome nothing opened; outcome null = open. */
export type Attempt = { task: string; candidate: Candidate; dispatch: Dispatch | null; outcome: string | null };

export const logFile = (): string => path.join(stateRoot(), "routing", "log.jsonl");
/** Account key (an Antigravity group name has spaces) -> the one token a candidate holds. */
export const budgetId = (acct: string): string => acct.replace(/\s+/g, "_");
/** Claude ids -> their priced family, others as given: the model of a routing cell. */
export const modelKey = (model: string): string => family(model) ?? model;
export const candStr = (c: Candidate): string => `${c.model} ${c.effort} ${c.harness} @${c.budget}`;

const TYPES = ["dispatch", "report", "outcome"], CAND = ["model", "effort", "harness", "budget"];
const isRow = (r: any): r is Row => isObj(r) && r.v === 1 && TYPES.includes(r.type) && Number.isFinite(r.t) && typeof r.task === "string" && isObj(r.candidate) && CAND.every((k) => typeof r.candidate[k] === "string")
  && (r.type !== "dispatch" || typeof r.kind === "string") && (r.type !== "outcome" || typeof r.outcome === "string") && (r.type !== "report" || typeof r.id === "string");

/** Its dispatch, report and outcome rows in time order (file order within a tie); other rows and damaged lines are left out; none without a log. */
export function readRows(file = logFile()): Row[] {
  let text: string;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  return text.replace(/^\uFEFF/, "").split("\n").map(parseJson).filter(isRow).sort((a, b) => a.t - b.t);
}

export function attempts(rows: readonly Row[]): Attempt[] {
  const out: Attempt[] = [], live = new Map<string, Attempt>();
  for (const r of rows) {
    if (r.type === "report") continue;
    const key = JSON.stringify([r.project || "?", r.task, candStr(r.candidate)]), open = live.get(key);
    if (r.type === "dispatch") {
      if (open) continue;
      const a: Attempt = { task: r.task, candidate: r.candidate, dispatch: r, outcome: null };
      live.set(key, a);
      out.push(a);
    } else if (open) {
      open.outcome = r.outcome;
      live.delete(key);
    } else out.push({ task: r.task, candidate: r.candidate, dispatch: null, outcome: r.outcome });
  }
  return out;
}

/** [5, 5] from claude-opus-5-5 or claude-opus-5-5-20261120 (a release date is no version part); null without a versioned Claude id. */
function version({ candidate: { model }, model_id }: Dispatch): number[] | null {
  const m = FAMILIES.includes(model) ? new RegExp(`\\b${model}-(\\d{1,2}(?:-\\d{1,2})*)(?!\\d)`).exec(model_id ?? "") : null;
  return m ? m[1]!.split("-").map(Number) : null;
}
function newer(a: readonly number[], b: readonly number[]): boolean {
  const i = a.findIndex((x, k) => x !== b[k]);
  return i >= 0 && (b[i] === undefined || a[i]! > b[i]!);
}

/** Attempts of each Claude family's newest dispatched version. A dispatch without an id counts as the version recorded before it, else the first after it. Other models, and a family with no recorded version, pass through. */
export function currentAttempts(rows: readonly Row[]): Attempt[] {
  const sent = rows.filter((r) => r.type === "dispatch"), at = new Map<Dispatch, number[] | null>(), latest = new Map<string, number[]>();
  for (const seq of [sent, [...sent].reverse()]) {
    const last = new Map<string, number[] | null>();
    for (const r of seq) {
      const v = at.get(r) ?? version(r) ?? last.get(r.candidate.model) ?? null;
      at.set(r, v);
      last.set(r.candidate.model, v);
      if (v && newer(v, latest.get(r.candidate.model) ?? [])) latest.set(r.candidate.model, v);
    }
  }
  return attempts(rows).filter((a) => String((a.dispatch && at.get(a.dispatch)) ?? "") === String(latest.get(a.candidate.model) ?? ""));
}
