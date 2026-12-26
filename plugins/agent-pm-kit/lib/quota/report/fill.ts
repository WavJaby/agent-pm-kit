// SPDX-License-Identifier: MIT
// Page texts of strings/*.json with their values filled in. No I/O: the page in the browser uses it too.
export type Fields = Readonly<Record<string, string | number>>;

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

const ENTITIES: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"' };
/** Text of the table as plain characters, for a place that is no HTML. */
export const plain = (text: string): string => text.replace(/&(?:#(\d+)|(lt|gt|amp|quot));/g, (_, code: string | undefined, name: string) => (code ? String.fromCodePoint(Number(code)) : ENTITIES[name]!));
