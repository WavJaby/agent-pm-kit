// SPDX-License-Identifier: MIT
// reply_language: the kit's one source, <state>/options.json. Setup writes it (tools/setup.mjs language); every platform's hooks read it.
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.ts";

export const BCP47 = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;

/** <state>/options.json as an object; {} when missing, unreadable or not an object. */
export function readOptions(): Record<string, unknown> {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(stateRoot(), "options.json"), "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}

/** reply_language of an options object as a BCP-47 tag; "" when unset, empty or malformed (the value is injected into prompts: no free text). */
export function replyLanguageOf(opts: Record<string, unknown>): string {
  const v = opts.reply_language;
  const tag = typeof v === "string" ? v.trim() : "";
  return BCP47.test(tag) ? tag : "";
}

export const replyLanguage = (): string => replyLanguageOf(readOptions());
