// SPDX-License-Identifier: MIT
// Answers of the person that setup only records: T3 Code, reply language, the Antigravity quota sample, and per question of the setup skill which revision was answered when.
import path from "node:path";
import { effective, isDict, localDate, readJson } from "./config.ts";
import { BCP47, readOptions } from "./options.ts";
import { agyPath } from "./platform/antigravity-setup.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { localPath } from "./routing/bench.ts";
import { rulesChanged } from "./rules.ts";
import { Refusal, readText, record, updateRecord, updateState, type Json } from "./setup-files.ts";
import { newModules } from "./setup-rules.ts";
import { HARNESSES, SKILL } from "./worker-harness.ts";

/** no keeps the pacing bands' T3 text (self-queued /compact) off, inside a T3 session too. */
export function recordT3(t3: boolean): Json {
  updateRecord((rec) => ({ ...rec, t3 }));
  return { t3 };
}

export const isTag = (tag: string): boolean => tag === "" || BCP47.test(tag);
/** The language every platform's hooks and tools read from options.json; tag undefined = show it, "" = none. */
export function language(tag: string | undefined): Json {
  if (tag === undefined) return { reply_language: readOptions().reply_language ?? null };
  updateState("options.json", (now) => ({ ...now, reply_language: tag }));
  return { reply_language: tag };
}

/** yes: the sample job runs agy's /usage; agy's path is stored, since a scheduled job starts with a minimal PATH. undefined = detect only. */
export function antigravity(yes: boolean | undefined): Json {
  const agy = agyPath();
  if (yes === undefined) return { agy };
  if (yes) {
    if (agy === null) throw new Refusal("antigravity: agy not found on PATH or in the installer's directory; install the Antigravity CLI, then rerun");
    updateState("tools.json", (now) => ({ ...now, agy: path.resolve(agy) }));
  }
  updateRecord((rec) => ({ ...rec, antigravity: yes }));
  return { antigravity: yes, agy: yes ? agy : null };
}

// ---- the setup skill's questions. An answer some code acts on stays where that code reads it (ANSWER_HOMES); setup.json "answers" holds {rev, date, version} of every answered question, and the answer itself only without a home.

type Answered = { answer?: string; rev: number | null; date?: string; version?: string };
/** by: the verb that stores the answer. read: null = none there; stamped = the question was answered, so a list without it is a no. */
type Home = { by: string; read: (rec: Json, stamped: boolean) => unknown };

const yes = (v: unknown): string | null => (typeof v === "boolean" ? (v ? "yes" : "no") : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
const isSearch = (module: string): boolean => module.startsWith("code-search-");
/** An unlisted harness was refused or never asked: only the stamp tells. */
const worker = (harness: string): Home => ({ by: `config.mjs set ${HARNESSES}`, read: (_, stamped) => (strings(effective(SKILL)[HARNESSES]).includes(harness) ? "yes" : stamped ? "no" : null) });
function benchlm(): string | null {
  const doc = readJson(localPath());
  return Object.keys(doc).length ? yes(strings(doc.optional).includes("benchlm")) : null;
}
export const ANSWER_HOMES: Readonly<Record<string, Home>> = {
  language: { by: "language <tag>", read: () => readOptions().reply_language },
  rules: { by: "apply --choice", read: (rec) => rec.choice },
  modules: { by: "apply --modules", read: (rec) => (Array.isArray(rec.modules) ? strings(rec.modules).filter((m) => !isSearch(m)) : null) },
  "code-search": { by: "apply --modules", read: (rec) => (strings(rec.offered).some(isSearch) ? (strings(rec.modules).find(isSearch) ?? "none") : null) },
  "rules-codex": { by: "apply --platform codex --choice", read: (rec) => rec.platforms?.codex?.choice },
  "rules-antigravity": { by: "apply --platform antigravity --choice", read: (rec) => rec.platforms?.antigravity?.choice },
  t3: { by: "t3 yes|no", read: (rec) => yes(rec.t3) },
  "agy-quota": { by: "antigravity yes|no", read: (rec) => yes(rec.antigravity) },
  benchlm: { by: "bench_fetch.mjs refresh --benchlm yes|no", read: benchlm },
  "worker-codex": worker("codex"),
  "worker-antigravity": worker("antigravity"),
  "worker-claude": worker("claude-code"),
};

/** Question id -> revision: the bullets of the setup skill that open with `id@revision`. */
export const questions = (): Record<string, number> => Object.fromEntries([...readText(path.join(PLUGIN_ROOT, "skills", "setup", "SKILL.md")).matchAll(/^- `([a-z0-9-]+)@(\d+)`/gm)].map((m) => [m[1]!, Number(m[2])]));
const pluginVersion = (): string => readJson(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json")).version;
const homeOf = (id: string): Home | undefined => (Object.hasOwn(ANSWER_HOMES, id) ? ANSWER_HOMES[id] : undefined);

/** Every recorded answer, joined with its home; rev null = the home has one from before revisions were recorded. */
function answered(rec: Json): Record<string, Answered> {
  const stamps: Json = isDict(rec.answers) ? rec.answers : {},
    out: Record<string, Answered> = {};
  for (const id of new Set([...Object.keys(ANSWER_HOMES), ...Object.keys(stamps)])) {
    const stamp = isDict(stamps[id]) ? stamps[id] : null,
      home = homeOf(id),
      answer = home ? home.read(rec, stamp !== null) : stamp?.answer;
    if (answer !== null && answer !== undefined) out[id] = { rev: null, ...stamp, answer };
  }
  return out;
}
/** Ids without an answer to their present revision; one from before revisions counts as given to revision 1. */
export const openQuestions = (asked: Readonly<Record<string, number>>, given: Readonly<Record<string, Answered>>): string[] => Object.keys(asked).filter((id) => !Object.hasOwn(given, id) || (given[id]!.rev ?? 1) < asked[id]!);

export function answersReport(): Json {
  const rec = record(),
    answers = answered(rec);
  return { version: pluginVersion(), setup_version: rec.version ?? null, rules_changed: rulesChanged(PLUGIN_ROOT, rec), new_modules: newModules(), keep: rec.keep ?? [], answers, open: openQuestions(questions(), answers) };
}

/** items: "id=yes|no", or "id" once its home holds the answer. All or none. */
export function recordAnswers(items: readonly string[]): void {
  const asked = questions(),
    stamp = { date: localDate(), version: pluginVersion() };
  updateRecord((rec) => {
    const answers: Json = isDict(rec.answers) ? { ...rec.answers } : {};
    for (const item of items) {
      const [id = "", answer, ...rest] = item.split("="),
        home = homeOf(id);
      if (!Object.hasOwn(asked, id)) throw new Refusal(`answers ${item}: no such question; known: ${Object.keys(asked).join(", ")}`);
      if (home && answer !== undefined) throw new Refusal(`answers ${item}: this answer is stored by \`${home.by}\`; run that, then pass ${id} alone`);
      if (home && (home.read(rec, true) ?? null) === null) throw new Refusal(`answers ${id}: no answer stored yet; run \`${home.by}\` first`);
      if (!home && (rest.length || (answer !== "yes" && answer !== "no"))) throw new Refusal(`answers ${item}: want ${id}=yes or ${id}=no`);
      answers[id] = { rev: asked[id], ...(home ? {} : { answer }), ...stamp };
    }
    return { ...rec, answers };
  });
}
