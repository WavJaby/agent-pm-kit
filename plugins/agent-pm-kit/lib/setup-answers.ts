// SPDX-License-Identifier: MIT
// Answers of the person that setup only records: T3 Code, reply language, the Antigravity quota sample.
import path from "node:path";
import { BCP47, readOptions } from "./options.ts";
import { agyPath } from "./platform/antigravity-setup.ts";
import { Refusal, updateRecord, updateState, type Json } from "./setup-files.ts";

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
