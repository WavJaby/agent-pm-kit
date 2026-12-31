// SPDX-License-Identifier: MIT
// Merges frontmatter fields from a JSON map into documents (entry: skills/project-docs/tools/docs_frontmatter.mjs).
import fs from "node:fs";
import path from "node:path";
import { DRY_RUN, runCli, say, UsageError } from "./cli.ts";
import { FRONTMATTER, frontmatter, ISO_DATE, isOwn, KINDS, locationKind, needsMeasured, ONE_LINE_MAX_WORDS, ownRoots, readDoc, Refusal, RELATION_RESERVED, RELATION_TYPE, requireRoot, STATUSES, writeDoc, type Newline } from "./project.ts";
import { refresh } from "./readme.ts";

const HELP = `usage: docs_frontmatter.mjs [--write] MAP.json

Apply the judgement fields as YAML frontmatter. Dry-run by default.

MAP.json: {docs-relative path: {field: value | null}}. Merge, not replace: a named field is set, null deletes it, a field the entry does not name stays as written.
Judged per entry: the fields it names, and the presence of the required ones (\`one_line\`; \`kind\` where the path states none; \`measured\` under evidence/). A field it leaves alone is not judged (drift reports it).
A refused entry is listed and its file untouched, the rest are applied, exit 1. Marked index READMEs above each written doc are regenerated.

Nothing derivable is typed by hand: dates, links, section ids and code citations are read out of the files. The fields:

  kind, one_line  a document's job, and what it is for (at most ${ONE_LINE_MAX_WORDS} words). \`kind\` only where the path does not already state it: a written kind the path restates or contradicts is refused
  status          ${STATUSES.join(" | ")}; superseded needs superseded_by. Retired is no status: it is the path (archive/)
  measured        the validity window of a number: when, on what host, on what build; required, with an ISO date, under evidence/
  derived_from    the source document a fact was extracted from
  superseded_by, retires_when   the successor, and the condition that ends this entry
  code_at         the code commit the body was last reviewed against; written by \`docs_links affirm\`, never typed
  parent          one doc path, only where the location default is wrong (the README.md of the nearest directory above)
  relations       typed edges to other docs: [{"type": "extends", "to": "../x.md"}]; a type is a free lowercase word, not one that has its own field

Flat scalars except \`relations\`, all optional. The body must read correctly with the whole block stripped.

Default: dry-run

  --write  apply; default prints the plan
`;

// In write order: two files' blocks then compare line by line.
const KNOWN: readonly string[] = ["kind", "one_line", "status", "measured", "derived_from", "superseded_by", "retires_when", "parent", "code_at", "relations"];
const oneOf = (words: readonly string[]): string =>
  `one of [${[...words]
    .sort()
    .map((w) => `'${w}'`)
    .join(", ")}]`;
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** text with fields merged into its block, or why the entry is refused. */
function merge(rel: string, text: string, fields: unknown): { next: string } | { why: string } {
  if (!isMap(fields)) return { why: "entry is not a JSON object of fields" };
  const unknown = Object.keys(fields)
    .filter((k) => !KNOWN.includes(k) && fields[k] !== null)
    .sort(); // a typo in the map: nothing would read the field
  if (unknown.length) return { why: `unknown field(s) ${unknown.join(", ")}; known: ${KNOWN.join(", ")} (null deletes any field)` };
  const block = FRONTMATTER.exec(text),
    body = text.slice(block?.[0].length ?? 0);
  // A body that still opens with a delimiter: the end of the block was misread, and writing one would give `one_line: ---`.
  if (/^\n*---/.test(body) || (!block && text.startsWith("---\n"))) return { why: "frontmatter is malformed; repair it by hand before rewriting" };
  const merged = new Map<string, unknown>(Object.entries(frontmatter(text)));
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) merged.delete(name);
    else merged.set(name, name === "relations" ? value : String(value).trim());
  }
  for (const [name, value] of merged) if (value === "" || (Array.isArray(value) && !value.length)) merged.delete(name);
  const why = invalid(rel, body, merged, new Set(Object.keys(fields)));
  if (why) return { why };
  const lines = [...KNOWN.filter((k) => merged.has(k)), ...[...merged.keys()].filter((k) => !KNOWN.includes(k))].flatMap((name) => {
    const value = merged.get(name);
    return Array.isArray(value) ? [`${name}:`, ...value.map((r) => (isMap(r) ? `  - {type: ${r.type}, to: ${String(r.to).trim()}}` : `  - ${r}`))] : [`${name}: ${value}`];
  });
  return { next: `---\n${lines.join("\n")}\n---\n${body}` };
}

/** Why the merged block is refused, null = valid. Judged: the fields the entry names and the presence of the required ones. */
function invalid(rel: string, body: string, merged: ReadonlyMap<string, unknown>, named: ReadonlySet<string>): string | null {
  const text = (name: string): string => {
    const v = merged.get(name);
    return typeof v === "string" ? v : "";
  };
  const kind = text("kind"),
    derived = locationKind(rel, body);
  if (named.has("kind") && derived && kind) {
    return kind === derived ? `kind '${kind}' -- the path already says '${derived}'; kind is written only inside a working set, map it to null` : `kind '${kind}' contradicts its path, which says '${derived}'`;
  }
  if (!derived && !kind) return `kind is missing and the path states none: ${oneOf(KINDS)}`;
  if (!derived && named.has("kind") && !(KINDS as readonly string[]).includes(kind)) return `kind '${kind}' is not ${oneOf(KINDS)}`;
  const words = text("one_line").split(/\s+/).filter(Boolean).length,
    status = text("status");
  if (!words) return "one_line is empty";
  if (named.has("one_line") && words > ONE_LINE_MAX_WORDS) return `one_line is ${words} words, over ${ONE_LINE_MAX_WORDS}`;
  if (needsMeasured(rel)) {
    const measured = text("measured");
    if (!measured) return "measured is missing: an evidence doc says when its numbers were taken (an ISO date)";
    if (named.has("measured") && !measured.match(ISO_DATE)) return `measured '${measured}' holds no ISO date`;
  }
  if (named.has("status") && status && !(STATUSES as readonly string[]).includes(status)) return `status '${status}' is not ${oneOf(STATUSES)}`;
  if ((named.has("status") || named.has("superseded_by")) && status === "superseded" && !text("superseded_by")) {
    return "status is superseded with no superseded_by -- a reader who remembers the finding must be given its successor, not nothing";
  }
  const relations = named.has("relations") ? (merged.get("relations") ?? []) : [];
  const good = (r: unknown): boolean => isMap(r) && Object.keys(r).sort().join() === "to,type" && RELATION_TYPE.test(String(r.type)) && String(r.to).trim() !== "" && !RELATION_RESERVED.has(String(r.type));
  const bad = Array.isArray(relations) ? relations.filter((r) => !good(r)) : [relations];
  return bad.length ? `relations entries ${JSON.stringify(bad)} -- each needs exactly a lowercase \`type\` (not ${oneOf([...RELATION_RESERVED])}) and a \`to\`` : null;
}

function entriesOf(file: string): [string, unknown][] {
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Refusal(`${file}: ${(e as Error).message}`);
  }
  if (!isMap(data)) throw new Refusal(`${file}: not a JSON object of {path: fields}`);
  return Object.entries(data).sort(([a], [b]) => (a < b ? -1 : 1));
}

export const main = (argv: readonly string[]): Promise<number> =>
  runCli(HELP, { write: { type: "boolean" } }, argv, async ({ values, positionals }) => {
    if (positionals.length !== 1) throw new UsageError("one MAP.json is required");
    const root = requireRoot(),
      own = ownRoots(root);
    const planned: { rel: string; file: string; next: string; newline: Newline }[] = [],
      refused: string[] = [];
    for (const [rel, fields] of entriesOf(positionals[0]!)) {
      const file = path.join(root, "docs", rel);
      if (isOwn(rel, own)) refused.push(`${rel}: the project's own docs (an own-docs root in .external-roots) are read-only`);
      else if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) refused.push(`${rel}: no such document`);
      else {
        const { text, newline } = readDoc(file),
          r = merge(rel, text, fields);
        if ("why" in r) {
          refused.push(`${rel}: ${r.why}`);
          continue;
        }
        planned.push({ rel, file, next: r.next, newline });
        say(`  ${rel.padEnd(58)} ${frontmatter(r.next).kind || `${locationKind(rel, r.next)} (from path)`}`);
      }
    }
    say(`\n${planned.length} document(s) to annotate`);
    if (refused.length) say([`\n${refused.length} entr${refused.length === 1 ? "y" : "ies"} refused, file(s) untouched:`, ...refused.map((l) => `  REFUSED ${l}`)].join("\n"));
    const write = values.write === true;
    if (write) for (const { file, next, newline } of planned) writeDoc(file, next, newline);
    await refresh(
      root,
      planned.map((p) => p.rel),
      { write },
    ); // a listing row is the child's kind + one_line
    say(write ? `\nwrote frontmatter to ${planned.length} document(s)${refused.length ? `; ${refused.length} refused` : ""}.` : `\n${DRY_RUN}`);
    return refused.length ? 1 : 0;
  });
