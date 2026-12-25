// SPDX-License-Identifier: MIT
// One key of one [table] in a config.toml the person owns: read a list of strings, set or delete the line. Line edits, no TOML parser: every other byte stays, and a form these lines cannot hold is reported as unreadable.

const HEADER = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/,
  ANY_HEADER = /^\s*\[/;
const ITEM = `"(?:[^"\\\\]|\\\\.)*"|'[^']*'`;
const LIST = new RegExp(`^\\s*[\\w-]+\\s*=\\s*\\[\\s*(?:(?:${ITEM})\\s*(?:,\\s*(?:${ITEM})\\s*)*,?\\s*)?\\]\\s*(?:#.*)?$`);
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const keyLine = (key: string): RegExp => new RegExp(`^\\s*${esc(key)}\\s*=`);
/** Lines with their ends. */
const split = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const eol = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");

type Table = { header: number; end: number; at: number }; // lines of [table]: header, one past its last, the key's line; -1 = absent
function find(lines: readonly string[], table: string, key: string): Table {
  const header = lines.findIndex((l) => HEADER.exec(l.trimEnd())?.[1]!.trim() === table);
  if (header < 0) return { header, end: -1, at: -1 };
  const next = lines.findIndex((l, i) => i > header && ANY_HEADER.test(l)),
    end = next < 0 ? lines.length : next;
  return { header, end, at: lines.findIndex((l, i) => i > header && i < end && keyLine(key).test(l)) };
}

/** setKey and deleteKey can edit key under [table]: neither is there in another form (dotted, quoted, inline table, array of tables), where a second one would break the file. */
export function editable(text: string, table: string, key: string): boolean {
  const lines = split(text),
    { header, end } = find(lines, table, key),
    first = lines.findIndex((l) => ANY_HEADER.test(l)),
    t = esc(table),
    k = esc(key);
  const top = new RegExp(`^\\s*["']?${t}["']?\\s*[.=]`),
    other = new RegExp(`^\\s*(?:\\[\\s*["']${t}["']\\s*\\]|\\[\\[\\s*["']?${t}["']?\\s*\\]\\])`),
    quoted = new RegExp(`^\\s*(?:["']${k}["']\\s*[.=]|${k}\\s*\\.)`);
  return !lines.some((l, i) => ((first < 0 || i < first) && top.test(l)) || other.test(l) || (header >= 0 && i > header && i < end && quoted.test(l)));
}

/** The strings of `key = [...]` under [table]; [] when absent; null = there in a form setKey and deleteKey cannot edit: over several lines, no list of strings, or the table written another way (dotted, quoted, inline). */
export function stringList(text: string, table: string, key: string): string[] | null {
  const lines = split(text),
    { at } = find(lines, table, key);
  if (!editable(text, table, key)) return null;
  if (at < 0) return [];
  if (!LIST.test(lines[at]!.trimEnd())) return null;
  const body = lines[at]!.slice(lines[at]!.indexOf("[")),
    out: string[] = [];
  for (const [item] of body.matchAll(new RegExp(`${ITEM}|#.*`, "g"))) {
    if (item.startsWith("#")) break;
    if (item.startsWith("'")) out.push(item.slice(1, -1));
    else
      try {
        out.push(JSON.parse(item));
      } catch {
        return null;
      } // an escape JSON has not
  }
  return out;
}

/** `key = value` in place of the key's line, else first under [table], else in a new table at the end. value: TOML source. */
export function setKey(text: string, table: string, key: string, value: string): string {
  const lines = split(text),
    nl = eol(text),
    line = `${key} = ${value}${nl}`,
    { header, at } = find(lines, table, key);
  if (at >= 0) return lines.with(at, line).join("");
  if (header >= 0) {
    if (!lines[header]!.endsWith("\n")) lines[header] += nl;
    return lines.toSpliced(header + 1, 0, line).join("");
  }
  return `${text}${text && !text.endsWith("\n") ? nl : ""}${text ? nl : ""}[${table}]${nl}${line}`;
}

/** Without the key's line; a table it leaves empty goes too. */
export function deleteKey(text: string, table: string, key: string): string {
  const lines = split(text),
    { header, end, at } = find(lines, table, key);
  if (at < 0) return text;
  const alone = lines.slice(header + 1, end).every((l, i) => header + 1 + i === at || !l.trim());
  return (alone ? lines.toSpliced(header, end - header) : lines.toSpliced(at, 1)).join("");
}
