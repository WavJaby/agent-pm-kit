// SPDX-License-Identifier: MIT
// Markdown tables generated from the data files they cite, and when each file last changed (entry: skills/project-docs/tools/docs_data.mjs).
import fs from "node:fs";
import path from "node:path";
import { DRY_RUN, runCli, say } from "./cli.ts";
import { corpusDocs, gitRecords, isOwn, ownRoots, prose, readDoc, relPosix, repoTop, requireRoot, writeDoc, type Newline } from "./project.ts";

const HELP = `usage: docs_data.mjs [--write] [DOC ...]

Regenerate markdown tables from the data files they cite. Dry-run by default.

A measurement is a data file (\`.csv\` / \`.jsonl\`, usually in the working set's \`evidence/\`) plus the command that produced it; the table a reader sees is generated from it, so a hand-copied number cannot drift from its source. Only the block between the markers is written; a hand edit inside is overwritten:

    <!-- data:begin evidence/runs.csv cols=host,ms where=arm=b -->
    | host | ms |
    ...
    <!-- data:end -->

Path: relative to the doc, inside docs/. Args, each optional, space separated:
  cols=a,b,c        columns in this order (default: all; csv = header order, jsonl = keys in first-seen order)
  where=col=value   keep rows whose \`col\` equals \`value\` as text; repeatable, all must hold

Provenance, required: a csv's first line \`# <command>\`, or \`<stem>.cmd\` beside the data file holding the command. A data file with neither is refused: an extracted table with no command is the same hand copy under another name.

Refused (listed, exit 1, the doc untouched): a marker with no \`data:end\`, a path outside docs/ or missing, an unknown suffix or arg, an unknown column in cols= or where=, no provenance, a malformed jsonl line. A changed data file marks its citing section stale in \`docs_graph\`.

Reads: docs/**/*.md and the data files their markers name
Default: dry-run

  DOC      docs-relative .md file; default: every doc carrying a data:begin marker. The project's own docs (.external-roots) are read-only
  --write  apply; default prints the plan
`;

const BEGIN = /^<!-- data:begin (\S+)((?: [^ ]+)*) -->[ \t]*$/;
const END = "<!-- data:end -->";
const SUFFIXES = [".csv", ".jsonl"];
const ARGS = ["cols", "where"];
const DATA_LINK = /(?<!!)\[[^\]\n]*\]\(([^)\s#]+\.(?:csv|jsonl))\)/g; // a prose link to a data file: a `cites` edge too, no table

/** One block is refused: the message names what to fix. */
class DataError extends Error {}

const isFile = (p: string): boolean => fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;
const stem = (file: string): string => path.basename(file, path.extname(file));

// --- markers ---

/** Docs-relative path of name written in the docs-relative doc; null when it leaves docs/ or is absolute. */
function target(doc: string, name: string): string | null {
  if (/^(?:\/|[A-Za-z]:)/.test(name)) return null;
  const p = path.posix.join(path.posix.dirname(doc), name);
  return p === ".." || p.startsWith("../") ? null : p;
}

type Block = { begin: number; end: number; name: string; args: string }; // begin, end: 0-based marker lines; name as written

function markers(lines: readonly string[]): { blocks: Block[]; problems: { line: number; why: string }[] } {
  const blocks: Block[] = [],
    problems: { line: number; why: string }[] = [];
  let open: Omit<Block, "end"> | null = null;
  const unclosed = (): void => {
    if (open) problems.push({ line: open.begin + 1, why: "`data:begin` with no `data:end`" });
  };
  lines.forEach((line, i) => {
    const m = BEGIN.exec(line);
    if (m) {
      unclosed();
      open = { begin: i, name: m[1]!, args: m[2]!.trim() };
    } else if (line.trim() === END) {
      if (open) blocks.push({ ...open, end: i });
      else problems.push({ line: i + 1, why: "`data:end` with no `data:begin`" });
      open = null;
    }
  });
  unclosed();
  return { blocks, problems };
}

/** The data files a doc cites, by marker and by markdown link: the graph's `cites` edges. line 1-based, target docs-relative; a path leaving docs/ is dropped. */
export function dataRefs(doc: string, text: string): { line: number; target: string }[] {
  const lines = text.split("\n");
  const named = [...markers(lines).blocks.map((b) => ({ line: b.begin + 1, name: b.name })), ...lines.flatMap((l, i) => [...l.matchAll(DATA_LINK)].map((m) => ({ line: i + 1, name: m[1]! })))];
  return named.flatMap(({ line, name }) => {
    const to = target(doc, name);
    return to === null ? [] : [{ line, target: to }];
  });
}

// --- data files ---

type Table = { cols: string[]; rows: Map<string, string>[] }; // cells as text

/** The producing command: a csv's first `# ` line, else `<stem>.cmd` beside the file; "" when neither. */
function provenance(file: string): string {
  const first = path.extname(file) === ".csv" ? /^# (.*)/.exec(fs.readFileSync(file, "utf8"))?.[1]!.trim() : "";
  const cmd = path.join(path.dirname(file), `${stem(file)}.cmd`);
  return first || (isFile(cmd) ? fs.readFileSync(cmd, "utf8").trim() : "");
}

/** Records of RFC 4180 text: a quoted field may hold commas, line ends and "" for a quote; a blank line is no record. */
function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"([^"]*(?:""[^"]*)*)(?:"|$))?([^,\n]*)(,|\n|$)/g)) {
    record.push((quoted?.replaceAll('""', '"') ?? "") + plain);
    if (end === ",") continue;
    if (record.length > 1 || record[0] !== "" || quoted !== undefined) records.push(record);
    record = [];
  }
  return records;
}

function csvTable(text: string): Table {
  const [cols = [], ...records] = csvRecords(text.replace(/^#.*\n?/, "")); // the command line
  return { cols, rows: records.map((r) => new Map(cols.map((c, i) => [c, r[i] ?? ""]))) };
}

// A jsonl cell that is no string is spelled as Python's json.dumps spells it, the form committed blocks have. JSON.parse alone loses what that needs: `12.0`, a long integer, the order of a key like "8".
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[\w.+-]+|\S/g;
const NOT_FINITE = new Set(["NaN", "Infinity", "-Infinity"]); // json.dumps writes them, JSON has none

function numeral(token: string): string {
  if (/^-?\d+$/.test(token)) return String(BigInt(token));
  const n = Number(token);
  if (!Number.isFinite(n)) return String(n);
  const [digits, exp] = n.toExponential().split("e") as [string, string];
  if (n !== 0 && (Number(exp) < -4 || Number(exp) > 15)) return `${digits}e${exp[0]}${exp.slice(1).padStart(2, "0")}`;
  const s = Object.is(n, -0) ? "-0" : String(n);
  return s.includes(".") ? s : `${s}.0`;
}

function spelled(token: string): string {
  if (token[0] === '"') return JSON.stringify(JSON.parse(token)).replace(/[\x7f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return token === "," || token === ":" ? `${token} ` : /^-?\d/.test(token) ? numeral(token) : token;
}

/** One line's object: key -> value as text, a string as it is. */
function jsonRow(line: string): Map<string, string> {
  const tokens = line.match(JSON_TOKEN) ?? [];
  try {
    JSON.parse(tokens.map((t) => (NOT_FINITE.has(t) ? "null" : t)).join(" "));
  } catch (e) {
    throw new DataError(`not JSON (${(e as Error).message})`);
  }
  if (tokens[0] !== "{") throw new DataError("not a JSON object");
  const row = new Map<string, string>();
  let depth = 0,
    from = 1; // from: the key token of the open member
  tokens.forEach((t, i) => {
    if (depth === 1 && (t === "," || t === "}") && i > from) {
      const value = tokens.slice(from + 2, i);
      row.set(JSON.parse(tokens[from]!), value[0]![0] === '"' ? JSON.parse(value[0]!) : value.map(spelled).join(""));
      from = i + 1;
    }
    if (t === "{" || t === "[") depth++;
    else if (t === "}" || t === "]") depth--;
  });
  return row;
}

function jsonlTable(text: string): Table {
  const rows = text.split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [jsonRow(line)];
    } catch (e) {
      throw e instanceof DataError ? new DataError(`line ${i + 1}: ${e.message}`) : e;
    }
  });
  return { cols: [...new Set(rows.flatMap((r) => [...r.keys()]))], rows };
}

// --- tables from data ---

/** `cols=a,b where=c=v ...`; cols null = all. */
function parseBlockArgs(args: string): { cols: string[] | null; where: [col: string, value: string][] } {
  let cols: string[] | null = null;
  const where: [string, string][] = [];
  for (const arg of args.split(/\s+/).filter(Boolean)) {
    const [, key, value] = /^([^=]*)=(.+)$/.exec(arg) ?? [];
    if (!value || !ARGS.includes(key!)) throw new DataError(`arg \`${arg}\`: expected one of ${ARGS.map((a) => `${a}=`).join(", ")}`);
    if (key === "cols") cols = value.split(",");
    else {
      const eq = value.indexOf("=");
      if (eq < 0) throw new DataError(`arg \`${arg}\`: where= needs col=value`);
      where.push([value.slice(0, eq), value.slice(eq + 1)]);
    }
  }
  return { cols, where };
}

/** The table lines of one block; DataError on any refusal. */
function render(file: string, args: string): string[] {
  const name = path.basename(file),
    suffix = path.extname(file);
  if (!SUFFIXES.includes(suffix)) throw new DataError(`\`${name}\`: suffix not one of ${SUFFIXES.join(", ")}`);
  if (!isFile(file)) throw new DataError(`\`${name}\`: no such file`);
  if (!provenance(file)) throw new DataError(`\`${name}\`: no provenance -- first line \`# <command>\` (csv) or \`${stem(file)}.cmd\` beside it`);
  const { cols: named, where } = parseBlockArgs(args),
    { text } = readDoc(file);
  const { cols: have, rows } = suffix === ".csv" ? csvTable(text) : jsonlTable(text);
  const unknown = [...(named ?? []), ...where.map(([c]) => c)].filter((c) => !have.includes(c));
  if (unknown.length) throw new DataError(`\`${name}\`: no column ${unknown.join(", ")} (has ${have.join(", ")})`);
  const cols = named ?? have;
  const line = (cells: readonly string[]): string => `| ${cells.map((c) => c.replaceAll("|", "\\|").replaceAll("\n", " ")).join(" | ")} |`;
  const kept = rows.filter((r) => where.every(([c, v]) => (r.get(c) ?? "") === v));
  return [line(cols), `|${" --- |".repeat(cols.length)}`, ...kept.map((r) => line(cols.map((c) => r.get(c) ?? "")))];
}

/** The doc's text with every block rendered again; refused: `doc:line: why`, and one refusal leaves the whole text as it was. */
export function regenerate(root: string, doc: string, text: string): { next: string; refused: string[] } {
  const lines = text.split("\n"),
    { blocks, problems } = markers(lines);
  const refused = problems.map(({ line, why }) => `${doc}:${line}: ${why}`);
  for (const { begin, end, name, args } of blocks.reverse()) {
    // from the end: a splice moves only what is below it
    try {
      const rel = target(doc, name);
      if (rel === null) throw new DataError(`\`${name}\`: outside docs/`);
      lines.splice(begin + 1, end - begin - 1, ...render(path.join(root, "docs", rel), args));
    } catch (e) {
      if (!(e instanceof DataError)) throw e;
      refused.push(`${doc}:${begin + 1}: ${e.message}`);
    }
  }
  return { next: refused.length ? text : lines.join("\n"), refused };
}

// --- tables written by hand ---

const TABLE_RULE = /^\s*\|?\s*:?-{3,}/;
// A measured value: optional ~/</>/sign, a number (thousands commas, decimals), an optional short unit or %, an optional +- or / spread.
const NUMBER = /^[~≈<>±+\-−]?\s*\d[\d,]*(?:\.\d+)?\s*(?:%|x|×|[a-zA-Zµ/]{1,4})?(?:\s*[±/]\s*[\d.]+\s*%?)?$/;
const EMPTY_CELLS = new Set(["", "-", "—", "–", "?", "n/a"]);

/** Pipe tables outside fenced blocks and data markers. line: the header's, 1-based; body: rows of cells, bold and backticks stripped. */
export function tables(text: string): { line: number; body: string[][] }[] {
  const lines = prose(text, { spans: false }).split("\n"),
    found: { line: number; body: string[][] }[] = [];
  const { blocks } = markers(lines),
    row = (i: number): boolean => lines[i]?.trimStart().startsWith("|") ?? false;
  for (let i = 0; i < lines.length; i++) {
    if (!row(i) || !TABLE_RULE.test(lines[i + 1] ?? "") || blocks.some((b) => b.begin <= i && i <= b.end)) continue;
    const line = i + 1,
      body: string[][] = [];
    for (i += 2; row(i); i++)
      body.push(
        lines[i]!.trim()
          .replace(/^\|+|\|+$/g, "")
          .split("|")
          .map((c) =>
            c
              .trim()
              .replace(/^[`*]+|[`*]+$/g, "")
              .trim(),
          ),
      );
    found.push({ line, body });
    i--;
  }
  return found;
}

/** A table at or above this share holds measurements, not prose or config. */
export const DATA_TABLE_SHARE = 0.5;
/** Share of the filled body cells that read as a measured number, the first column (the row's label) left out; 0 for a table with none. */
export function numericShare(body: readonly string[][]): number {
  const cells = body.flatMap((row) => row.slice(1)).filter((c) => !EMPTY_CELLS.has(c));
  return cells.length ? cells.filter((c) => NUMBER.test(c)).length / cells.length : 0;
}

// --- when a file last changed ---

const PATHSPEC_BUDGET = 12_000; // characters of pathspecs per git call; Windows caps a command line at 32,767

function chunks(rels: readonly string[]): string[][] {
  const out: string[][] = [];
  let size = Infinity;
  for (const rel of rels) {
    if (size + rel.length > PATHSPEC_BUDGET) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(rel);
    size += rel.length + 1;
  }
  return out;
}

/** Seconds since the epoch at which each file last changed: its last commit's time, or its mtime when it has uncommitted changes (untracked, renamed away), was never committed or is outside git. null: no such file.
 * The commit, from the repo holding the file, so a checkout or clone that resets mtimes cannot fake a change. One `status` and one `log` per repo and chunk of paths, not per file. */
export async function changeTimes(files: readonly string[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>(),
    repos = new Map<string, Map<string, string>>(); // top -> repo-relative path -> file
  for (const file of files) {
    const stat = fs.statSync(file, { throwIfNoEntry: false }),
      top = stat?.isFile() ? repoTop(path.dirname(file)) : null;
    out.set(file, stat?.isFile() ? stat.mtimeMs / 1000 : null);
    if (top !== null) repos.set(top, (repos.get(top) ?? new Map<string, string>()).set(relPosix(file, top), file));
  }
  for (const [top, members] of repos) {
    for (const chunk of chunks([...members.keys()].sort())) {
      const status = await gitRecords(top, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ...chunk]);
      if (status === null) continue; // git cannot answer: every file keeps its mtime
      const dirty = new Set(status.map((r) => r.slice(3)));
      for (const [rel, time] of await commitTimes(
        top,
        chunk.filter((r) => !dirty.has(r)),
      ))
        out.set(members.get(rel)!, time);
    }
  }
  return out;
}

/** Path -> time of the newest commit touching it; none when git fails. `--cc`: a merge resolved by hand lists its files, which plain `log` leaves out. */
async function commitTimes(top: string, rels: readonly string[]): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  const log = rels.length ? await gitRecords(top, ["log", "--cc", "--no-renames", "--name-only", "-z", "--format=%x01%ct", "--", ...rels]) : null;
  let time = 0;
  for (const record of (log ?? []).map((r) => r.replace(/^\n+/, ""))) {
    if (record.startsWith("\x01")) time = Number(record.slice(1));
    else if (record && !found.has(record)) found.set(record, time); // newest first
  }
  return found;
}

/** Did data change after doc? null when data is missing. when: changeTimes over both. */
export function changedAfter(doc: string, data: string, when: ReadonlyMap<string, number | null>): boolean | null {
  const at = when.get(data) ?? null;
  return at === null ? null : at > when.get(doc)!;
}

export const main = (argv: readonly string[]): Promise<number> =>
  runCli(HELP, { write: { type: "boolean" } }, argv, ({ values, positionals }) => {
    const root = requireRoot(),
      docs = path.join(root, "docs"),
      own = ownRoots(root);
    const rels = positionals.length
      ? positionals.map((d) => path.posix.normalize(d.replaceAll("\\", "/")))
      : corpusDocs(root)
          .filter((f) => fs.readFileSync(f, "utf8").includes("<!-- data:begin"))
          .map((f) => relPosix(f, docs));
    const planned: { rel: string; next: string; newline: Newline }[] = [],
      refused: string[] = [];
    for (const rel of rels) {
      if (rel.startsWith("../") || !isFile(path.join(docs, rel))) {
        refused.push(`${rel}: no such doc under docs/`);
        continue;
      }
      if (isOwn(rel, own)) {
        refused.push(`${rel}: the project's own docs (an own-docs root in .external-roots) are read-only`);
        continue;
      }
      const { text, newline } = readDoc(path.join(docs, rel)),
        r = regenerate(root, rel, text);
      refused.push(...r.refused);
      if (r.next !== text) planned.push({ rel, next: r.next, newline });
    }
    for (const { rel } of planned) say(`  ${rel}: regenerate`);
    for (const line of refused) say(`  REFUSED ${line}`);
    say(`\n${planned.length} doc(s) to regenerate, ${refused.length} refused.`);
    if (values.write) {
      for (const { rel, next, newline } of planned) writeDoc(path.join(docs, rel), next, newline);
      say(`regenerated ${planned.length} doc(s).`);
    } else say(DRY_RUN);
    return refused.length ? 1 : 0;
  });
