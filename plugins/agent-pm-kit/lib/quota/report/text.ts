// SPDX-License-Identifier: MIT
// Page texts of the quota report: strings/<language>.json, same keys, list lengths and fields in each (tests/test_quota_report_data.mjs). Values may hold HTML entities, inserted raw; fields are {name} or {name:format}.
// Reads: strings/*.json of the plugin.
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ROOT } from "../../plugin-root.ts";
import type { Lang } from "./data-files.ts";
import { fill, type Fields } from "./fill.ts";
import type english from "./strings/en.json";

export type Table = typeof english;
/** Keys whose value is one text; the others are column lists and the two maps `reasons` and `kind`. */
export type TextKey = { [K in keyof Table]: Table[K] extends string ? K : never }[keyof Table];
/** lang: the page's html lang; fallback: the code asked for when it has no table and the page is English instead, else null; list: the raw table. */
export type Texts = { lang: string; fallback: string | null; list: Table; t: (key: TextKey, fields?: Fields) => string };

export const REPORT_DIR = path.join(PLUGIN_ROOT, "lib", "quota", "report");
export const LANGUAGES = { en: "en", "zh-TW": "zh-Hant-TW" } as const; // table -> html lang

/** BCP-47 code -> report table language: zh* -> Traditional Chinese, else English. */
export const resolveLang = (code: string | null | undefined): Lang => ((code ?? "").trim().toLowerCase().startsWith("zh") ? "zh-TW" : "en");

/** BCP-47 code -> texts: zh* the Traditional Chinese table (the only Chinese one), anything else English. Without fields a text comes back as stored, its placeholders included. */
export function textsOf(code: string | null | undefined): Texts {
  const asked = (code ?? "").trim(),
    low = asked.toLowerCase(),
    name = resolveLang(code);
  const list = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, "strings", `${name}.json`), "utf8")) as Table;
  return { lang: LANGUAGES[name], fallback: name === "en" && low && low.split("-")[0] !== "en" ? asked : null, list, t: (key, fields) => (fields ? fill(list[key], fields) : list[key]) };
}

/** English skip reason of lib.ts -> its text; prefix match, as some carry numbers. */
export const reasonText = ({ list }: Texts, reason: string): string => Object.entries(list.reasons).find(([k]) => reason.startsWith(k))?.[1] ?? reason;
