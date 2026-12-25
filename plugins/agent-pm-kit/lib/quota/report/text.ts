// SPDX-License-Identifier: MIT
// Page texts of the quota report: strings/<language>.json, same keys, list lengths and fields in each (tests/test_quota_report_data.mjs). Values may hold HTML entities, inserted raw; fields are {name} or {name:format}.
// Reads: strings/*.json of the plugin.
import fs from "node:fs";
import path from "node:path";
import { PLUGIN_ROOT } from "../../plugin-root.ts";
import type english from "./strings/en.json";

export type Table = typeof english;
/** Keys whose value is one text; the others are column lists and the two maps `reasons` and `kind`. */
export type TextKey = { [K in keyof Table]: Table[K] extends string ? K : never }[keyof Table];
export type Fields = Readonly<Record<string, string | number>>;
/** lang: the page's html lang; fallback: the code asked for when it has no table and the page is English instead, else null; list: the raw table. */
export type Texts = { lang: string; fallback: string | null; list: Table; t: (key: TextKey, fields?: Fields) => string };

export const REPORT_DIR = path.join(PLUGIN_ROOT, "lib", "quota", "report");
export const LANGUAGES = { en: "en", "zh-TW": "zh-Hant-TW" } as const; // table -> html lang

/** One value by its format: "" | g | .Nf | +.Nf | .N% | 0Nd; another one is an error of the table. */
function formatted(v: string | number, format: string): string {
  if (!format) return String(v);
  const m = /^(?:g|(\+?)\.(\d)([f%])|0(\d)d)$/.exec(format);
  if (!m || typeof v !== "number") throw new Error(`report text: format ${format} of ${v}`);
  if (!Number.isFinite(v)) return v > 0 ? "inf" : "-inf";
  if (format === "g") return String(Number(v.toPrecision(6)));
  if (m[4]) return String(v).padStart(Number(m[4]), "0");
  const digits = Number(m[2]);
  return `${m[1] && v >= 0 ? "+" : ""}${m[3] === "%" ? `${(100 * v).toFixed(digits)}%` : v.toFixed(digits)}`;
}

/** Fills {name:format} fields; a field without a value throws. */
export const fill = (text: string, fields: Fields): string =>
  text.replace(/\{(\w+)(?::([^}]+))?\}/g, (_, name: string, format = "") => {
    if (!Object.hasOwn(fields, name)) throw new Error(`report text: no value for {${name}} in: ${text}`);
    return formatted(fields[name]!, format);
  });

/** BCP-47 code -> texts: zh* the Traditional Chinese table (the only Chinese one), anything else English. Without fields a text comes back as stored, its placeholders included. */
export function textsOf(code: string | null | undefined): Texts {
  const asked = (code ?? "").trim(),
    low = asked.toLowerCase(),
    name = low.startsWith("zh") ? "zh-TW" : "en";
  const list = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, "strings", `${name}.json`), "utf8")) as Table;
  return { lang: LANGUAGES[name], fallback: name === "en" && low && low.split("-")[0] !== "en" ? asked : null, list, t: (key, fields) => (fields ? fill(list[key], fields) : list[key]) };
}

/** English skip reason of lib.ts -> its text; prefix match, as some carry numbers. */
export const reasonText = ({ list }: Texts, reason: string): string => Object.entries(list.reasons).find(([k]) => reason.startsWith(k))?.[1] ?? reason;

const ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"' };
/** Text of the table as plain characters, for a place that is no HTML. */
export const plain = (text: string): string => text.replace(/&(?:#(\d+)|(lt|gt|amp|quot));/g, (_, code: string | undefined, name: string) => (code ? String.fromCodePoint(Number(code)) : ENTITIES[name]!));
