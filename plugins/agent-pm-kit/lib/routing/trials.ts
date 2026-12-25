// SPDX-License-Identifier: MIT
// Trials of a model: the manager's answers in <state>/routing/trials.json {models: {<model key>: {answer, at, started, until, cap, parts, scores}}}, their state, and the TRIAL line of rank.
// Only the answer and its start are stored; passes and misses always come from the routing log. A temporary route.trust entry set by hand counts as a trial from the model's first dispatch.
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isDict, live, localDate, permanent, readJson, temps } from "../config.ts";
import { locked } from "../lockfile.ts";
import { stateRoot } from "../paths.ts";
import { Refusal } from "../project-docs/project.ts";
import type { Fits } from "./accounts.ts";
import { cellStr, type Cell } from "./bench.ts";
import { KINDS, attempts, modelKey, type Attempt, type Row } from "./log.ts";
import { writeJson } from "./offer.ts";
import { LEVELS, buildTable, type Bench, type KindTable, type Offer, type Own, type RouteConfig, type TableRow, type TrialState } from "./pick.ts";

export const SKILL = "delegation-orchestrator";
export const PASS_LIMIT = 5; // proposal boundary for keep
const MISS_LIMIT = 2; // model-cause misses end a trial without parts
export const TRIAL_S = 14 * 86400;

export const ANSWERS = ["yes", "later", "never", "keep", "drop"] as const;
type Counts = { passes: number; misses: number; open: number; by_kind: Record<string, [number, number]>; by_part: Record<string, [number, number]> };
type Tally = Counts & { started: number; until: number; cap?: string; manual: boolean; part_cells: Record<string, Cell | null>; closed_parts: string[] };
/** The counts belong to a running or ended trial. */
export type Trial = TrialState & { model: string; answer: string; state: string; skip_try: boolean; scores_changed?: boolean } & Partial<Tally>;
type Counted = Trial & Tally;
const counted = (t: Trial | undefined): t is Counted => t?.state === "running" || t?.state === "ended";
export type Trials = Record<string, Trial>;

const trialsFile = (): string => path.join(stateRoot(), "routing", "trials.json");
const isNum = (v: unknown): v is number => typeof v === "number";
const split = (part: string): { kind: string; effort: string | null } => {
  const [kind, effort] = part.split(":");
  return { kind: kind!, effort: effort ?? null };
};
const effortOrder = (a: TableRow, b: TableRow): number => LEVELS.indexOf(a.effort) - LEVELS.indexOf(b.effort);

/** All scores of one model: {source: {"effort@harness": score}}. */
export const scoresOf = (bench: Bench, model: string): Record<string, Record<string, number>> =>
  Object.fromEntries(
    [...bench.scores].flatMap(([source, t]) => {
      const own = [...t.values()].filter((x) => x.cell[0] === model).map((x) => [`${x.cell[1]}@${x.cell[2]}`, x.v] as const);
      return own.length ? [[source, Object.fromEntries(own)]] : [];
    }),
  );

/** Parts KIND or KIND:EFFORT the manager chose -> checked. */
export function parseParts(given: unknown): string[] {
  if (!Array.isArray(given) || !given.length) throw new Refusal("--part needs at least one KIND[:EFFORT]");
  for (const part of given) {
    const [kind, effort, more] = String(part).split(":");
    if (typeof part !== "string" || !(KINDS as readonly string[]).includes(kind!) || (effort !== undefined && !LEVELS.includes(effort)) || more !== undefined) throw new Refusal(`invalid trial part '${part}'; use KIND[:${LEVELS.join("|")}]`);
  }
  if (new Set(given).size !== given.length) throw new Refusal("duplicate trial parts");
  const overlap = given.filter((p) => p.includes(":") && given.includes(split(p).kind));
  if (overlap.length) throw new Refusal(`overlapping trial parts: ${overlap.join(", ")}`);
  return given;
}

/** Outcomes since the start and the open attempts of one model, across projects; with parts only theirs. */
function count(all: readonly Attempt[], model: string, started: number, parts: readonly string[] | null): Counts {
  const out: Counts = { passes: 0, misses: 0, open: 0, by_kind: {}, by_part: {} };
  for (const a of all) {
    if (modelKey(a.candidate.model) !== model) continue;
    const part = parts?.find((p) => {
      const { kind, effort } = split(p);
      return a.kind === kind && (effort === null || a.candidate.effort === effort);
    });
    if (parts && part === undefined) continue;
    if (a.outcome === null) {
      if (a.t_open >= started) out.open++;
      continue;
    }
    if (a.t_close === null || a.t_close < started) continue;
    const i = a.outcome === "done" && a.first ? 0 : a.outcome === "fail" && (a.cause ?? "model") === "model" ? 1 : null;
    if (i === null) continue;
    if (i === 0) out.passes++;
    else out.misses++;
    if (a.kind) (out.by_kind[a.kind] ??= [0, 0])[i]++;
    if (a.kind && part !== undefined) (out.by_part[part] ??= [0, 0])[i]++;
  }
  return out;
}

const good = (r: TableRow, bar: number): boolean => r.trusted && !r.off && r.P >= bar;
export type TrialInput = { cfg: RouteConfig; own: readonly Own[]; bench: Bench; fits: Fits; offer: Offer };
/** Part -> its lowest trusted cell at or above route.bar; null = closed. */
export function partCells(model: string, parts: readonly string[], input: TrialInput): Record<string, Cell | null> {
  return Object.fromEntries(
    parts.map((part) => {
      const { kind, effort } = split(part),
        { rows, bar } = buildTable({ kind, ...input });
      return [part, rows.filter((r) => r.cell[0] === model && good(r, bar) && (effort === null || r.effort === effort)).sort(effortOrder)[0]?.cell ?? null];
    }),
  );
}

/** Temporary route.trust entries that differ from the permanent ones, whole-map overrides included. */
function handSet(): { model: string; cap: string; until: number }[] {
  const own = Object.fromEntries(Object.entries(permanent(SKILL)["route.trust"]).map(([m, cap]) => [modelKey(m), cap]));
  return temps(SKILL)
    .flatMap(({ addr, value, until }) => (addr === "route.trust" && isDict(value) ? Object.entries(value) : addr.startsWith("route.trust.") ? [[addr.slice("route.trust.".length), value] as const] : []).map(([m, cap]) => ({ model: modelKey(m), cap, until })))
    .filter(({ model, cap }) => own[model] !== cap && LEVELS.includes(cap));
}

/** Recorded and hand-set trials by model key. */
export function trialStates(rows: readonly Row[], now: number, input: TrialInput): Trials {
  const all = attempts(rows),
    out: Trials = {},
    { models } = readJson(trialsFile());
  for (const [name, rec] of Object.entries<any>(isDict(models) ? models : {})) {
    if (!isDict(rec)) continue;
    const model = modelKey(name),
      { answer, at, started } = rec,
      base = { ...rec, model, answer };
    if (answer === "yes") {
      if (!isNum(started)) continue;
      let parts: string[] | null = null;
      if (rec.parts != null)
        try {
          parts = parseParts(rec.parts);
        } catch (e) {
          if (e instanceof Refusal) continue;
          throw e;
        }
      const part_cells = partCells(model, parts ?? [], input),
        closed_parts = (parts ?? []).filter((p) => part_cells[p] === null),
        c = count(all, model, started, parts),
        until = "until" in rec ? rec.until : started + TRIAL_S;
      const ended = c.passes >= PASS_LIMIT || (parts ? closed_parts.length === parts.length : c.misses >= MISS_LIMIT) || !live(until, now);
      out[model] = { ...base, ...c, parts, state: ended ? "ended" : "running", started, until, manual: false, skip_try: true, part_cells, closed_parts };
    } else if (answer === "later") {
      const today = isNum(at) && localDate(at) === localDate(now);
      out[model] = { ...base, state: today ? "later today" : "later elapsed", skip_try: today };
    } else if (answer === "never" || answer === "drop") {
      const scores_changed = isDict(rec.scores) && !isDeepStrictEqual(rec.scores, scoresOf(input.bench, model));
      out[model] = { ...base, state: scores_changed ? "scores changed" : answer, scores_changed, skip_try: !scores_changed };
    } else if (answer === "keep") out[model] = { ...base, state: "kept", skip_try: false };
  }
  for (const { model, cap, until } of handSet()) {
    const sent = all.filter((a) => a.dispatch && modelKey(a.candidate.model) === model).map((a) => a.t_open);
    if (Object.hasOwn(out, model) || !sent.length) continue;
    const started = Math.min(...sent),
      c = count(all, model, started, null),
      ended = c.passes >= PASS_LIMIT || c.misses >= MISS_LIMIT || !live(until, now);
    out[model] = { ...c, answer: "yes", model, started, until, cap, parts: null, state: ended ? "ended" : "running", manual: true, skip_try: true, part_cells: {}, closed_parts: [] };
  }
  return out;
}

const progress = (t: Counted): string => `${t.passes}/${PASS_LIMIT} passes, ${t.misses}${t.parts ? "" : `/${MISS_LIMIT}`} misses`; // a trial on parts has no miss limit
const scoresText = (t: Trial): string => `${t.answer}; benchmark scores ${t.scores_changed ? "changed" : "unchanged"}`;
const endedLine = (t: Counted): string => {
  const of = (names: readonly string[], by: Counts["by_kind"]): string => names.map((n) => `${n} ${(by[n] ?? [0, 0]).join("/")}`).join(", ");
  return `TRIAL ${t.model} ended: ${t.passes} passes, ${t.misses} misses (${
    t.parts
      ? of(t.parts, t.by_part)
      : of(
          KINDS.filter((k) => k in t.by_kind),
          t.by_kind,
        ) || "none"
  }): ask the manager to keep or drop`;
};

export type TrialLine = { model: string; cell?: string; state: "ended" | "running"; line: string };
/** The question on the oldest ended trial, else the oldest trial with a cell of this kind that can run now. */
export function trialLine(kind: string, table: KindTable, states: Trials, runnable: (r: TableRow) => boolean): TrialLine | null {
  const old = (a: Counted, b: Counted): number => a.started - b.started || (a.model < b.model ? -1 : 1),
    all = Object.values(states).filter(counted).sort(old),
    ended = all.find((t) => t.state === "ended");
  if (ended) return { model: ended.model, state: "ended", line: endedLine(ended) };
  for (const t of all) {
    if (t.open >= PASS_LIMIT - t.passes) continue;
    const cells = t.parts
      ?.filter((p) => split(p).kind === kind)
      .map((p) => t.part_cells[p] ?? null)
      .filter((c) => c !== null);
    const rows = (cells ? cells.flatMap((c) => table.by_cell.get(cellStr(c)) ?? []) : table.rows.filter((r) => r.cell[0] === t.model && r.try_path)).filter((r) => good(r, table.bar) && runnable(r)).sort(effortOrder);
    if (!rows.length) continue;
    const cell = (t.parts ? rows : rows.slice(0, 1)).map((r) => cellStr(r.cell)).join(", ");
    return { model: t.model, cell, state: "running", line: `TRIAL ${cell}: ${progress(t)}; use it for this task` };
  }
  return null;
}

/** State of a table row on the board, with its model's trial. */
export function boardState(row: TableRow): string {
  const t = row.trial_state as Trial | null;
  if (!t || /^not open: trial (on|part) /.test(row.state)) return row.state;
  if (t.state === "ended") return "not open: trial ended";
  return `${row.state}; ${counted(t) ? `trial running${t.parts ? ` on ${t.parts.join(", ")}` : ""} ${progress(t)}, ${t.open} open` : t.answer === "never" || t.answer === "drop" ? scoresText(t) : t.state}`;
}

/** One line per trial, by model. */
export function listing(states: Trials): string[] {
  const all = Object.values(states).sort((a, b) => (a.model < b.model ? -1 : 1));
  return !all.length
    ? ["no trials"]
    : all.map((t) => (!counted(t) ? `TRIAL ${t.model}: ${t.answer === "never" || t.answer === "drop" ? scoresText(t) : t.state}` : t.state === "ended" ? endedLine(t) : `TRIAL ${t.model} running: ${progress(t)}, ${t.open} open${t.parts ? `; parts ${t.parts.join(", ")}` : ""}; until ${minute(t.until)}`));
}
/** Local time, YYYY-MM-DD HH:MM. */
export const minute = (t: number): string => {
  const d = new Date(t * 1000);
  return `${localDate(t)} ${[d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":")}`;
};

/** Stores the answer on one model. */
export function writeTrial(model: string, record: object): void {
  const file = trialsFile();
  locked(`${file}.lock`, () => {
    const doc = readJson(file);
    writeJson(file, { ...doc, models: { ...(isDict(doc.models) ? doc.models : {}), [model]: record } });
  });
}
