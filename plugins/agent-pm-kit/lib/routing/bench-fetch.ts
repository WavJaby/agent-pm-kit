// SPDX-License-Identifier: MIT
// Download of the routing benchmark values into <state>/routing/benchmarks.local.json (HELP); the only network code of routing. Declarations, checks and the file's shape: bench.ts.
// BenchLM's page format is undocumented: parsed strictly, a changed header or row refuses the whole refresh.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { writeFileAtomic } from "../lockfile.ts";
import { stateRoot } from "../paths.ts";
import { isObj, parseJson } from "../quota/parse.ts";
import { BENCHLM_LICENCE, BenchError, OPTIONAL, group, isDate, isFamilies, isNum, localPath, localProblems, readDoc, shippedDoc, show, type BenchRow, type CostBlock, type Doc, type Local, type Source, type TaskCost } from "./bench.ts";

const HF_ROWS = "https://datasets-server.huggingface.co/rows";
const HF_DATASET = "lmarena-ai/leaderboard-dataset";
const HF_PAGE = 100; // the rows API's maximum length per request
const HF_MODEL = "model_name",
  HF_CATEGORY = "category",
  HF_DATE = "leaderboard_publish_date"; // columns checked against the live API 2026-12-09
const HF_OVERALL = "overall"; // the only category value seen; another category would repeat the models, so it is skipped
type Columns = readonly [score: string, lower: string, upper: string];
const HF_SOURCES: readonly (readonly [config: string, source: string, cols: Columns])[] = [
  ["agent_steerability", "arena-agent-steering", ["score", "score_ci_lower", "score_ci_upper"]],
  ["search", "arena-search", ["rating", "rating_lower", "rating_upper"]],
];
const HF_COST_CONFIG = "agent",
  HF_COST = "cost_per_task_p50";
export const EPOCH_CSV = "https://epoch.ai/data/eci_scores.csv";
const EPOCH_ID = "epoch-eci";
const EPOCH_COLS = ["Display name", "eci", "eci_ci_low", "eci_ci_high"];
const IDLE_MS = 30_000; // no byte for this long ends a request
const USER_AGENT = "agent-pm-kit-bench-fetch";
const LICENCE = "CC-BY-4.0";
const COST_ATTRIBUTION = "Arena (formerly LMArena), lmarena-ai/leaderboard-dataset, subset agent (cost_per_task_p50); CC BY 4.0";
const COST_BASIS = "cost_per_task_p50 = $ per task of the agent config's (model, effort) cell; routing/pick.ts fuses own $ and applies quota weights";
const ARENA_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** Display name -> model id, the ids the price tables use; Arena and Epoch spell the names alike. */
const ARENA_IDS = new Map(
  Object.entries({
    "Claude Fable 5.2": "claude-fable-5-2",
    "Claude Opus 5.5": "claude-opus-5-5",
    "Claude Sonnet 5.5": "claude-sonnet-5-5",
    "Claude Haiku 5.5": "claude-haiku-5-5",
    "Gemini 4 Neon": "gemini-4-neon",
    "Gemini 4 Carbon": "gemini-4-carbon",
    "Gemini 4 Hydrogen": "gemini-4-hydrogen",
    "Gemini 3.8 Flash": "gemini-3.8-flash",
    "GPT-6 Astra": "gpt-6-astra",
    "GPT-6 Luna": "gpt-6-luna",
    "GPT-6 Sol": "gpt-6-sol",
    "GPT-6.1 Sol": "gpt-6.1-sol",
    "GPT-6.1 Terra": "gpt-6.1-terra",
    "GPT-6.2 Astra": "gpt-6.2-astra",
    "GPT-6.2 Sol": "gpt-6.2-sol",
    "Grok 4.5": "grok-4.5",
    "Grok 4.6": "grok-4.6",
    "Grok 4.7": "grok-4.7",
  }),
);
const BENCHLM_FAMILY = "benchlm";
export const BENCHLM_MODELS = "https://benchlm.ai/data/models.json";
const benchlmPage = (slug: string): string => `https://benchlm.ai/md/models/${slug}.md`;
const BENCHLM_LICENSE = "CC BY-NC 4.0"; // models.json `license`; another value is a changed licence -> refused (the declaration states this one)
const BENCHLM_SLUGS = new Map([...ARENA_IDS.values()].map((id) => [id.replaceAll(".", "-"), id])); // BenchLM slug -> our id ('-' for the version dot)
/** Named third-party boards only: never aa* / gdpvalAa* / vals* / composites. */
const BENCHLM_KEYS: readonly { key: string; source: string; table: string; header: readonly string[]; per: TaskCost["per"] }[] = [
  { key: "frontierCode2", source: "benchlm-frontiercode-2", table: "FrontierCode 2.0", header: ["Effort", "Score", "Cost per task"], per: "task" },
  { key: "terminalBench41", source: "benchlm-terminal-bench-4-1", table: "Terminal-Bench 4.1", header: ["Effort", "Tasks passed", "Cost per trial"], per: "trial" },
];
const BENCHLM_HARNESS = new Map([
  ["", "any"],
  ["Claude Code", "claude-code"],
  ["Codex", "codex"],
  ["Antigravity CLI", "antigravity"],
]); // table heading label -> harness; another -> skipped, listed
const MD_EFFORTS = new Map([
  ["Low", "low"],
  ["Medium", "medium"],
  ["High", "high"],
  ["XHigh", "xhigh"],
  ["Max", "max"],
]);
const MD_EFFORT_SKIP = "None"; // reasoning off: no effort of ours -> skipped, listed
const MD_SECTION = "## Scores by reasoning effort";
const MD_HEADING = /^### \[([^\]]+)\]\([^)]*\)(?: \((.+)\))?$/; // "### [FrontierCode 2.0](/benchmarks/frontiercode-2) (Claude Code)"
const MD_SEP = /^\|(?:\s*:?-+:?\s*\|)+$/;
const MD_NO_COST = ["", "-", "—"];

export type Fetch = (url: string) => Promise<Uint8Array>;

/** Bytes of a public page, no credentials; BenchError with the cause otherwise. */
export const httpGet: Fetch = async (url) => {
  const stop = new AbortController(),
    idle = setTimeout(() => stop.abort(new Error(`no data for ${IDLE_MS / 1000} s`)), IDLE_MS),
    parts: Uint8Array[] = [];
  try {
    const r = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: stop.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    for await (const part of r.body ?? []) {
      idle.refresh();
      parts.push(part);
    }
    return Buffer.concat(parts);
  } catch (e) {
    const { message, cause } = e as Error;
    throw new BenchError(`${url}: ${message}${cause instanceof Error ? ` (${cause.message})` : ""}`);
  } finally {
    clearTimeout(idle);
    stop.abort();
  } // abort: an unread error body would hold the connection open
};

/** UTF-8 text without its byte order mark. */
function decode(bytes: Uint8Array, what: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new BenchError(`${what}: not UTF-8`);
  }
}

// ---- Arena, Epoch

type Row = Record<string, any>;

function arenaCell(name: unknown): [model: string, effort: string] | null {
  const m = typeof name === "string" ? /^(.+?) \(([A-Za-z]+)\)$/.exec(name.trim()) : null,
    id = m && ARENA_IDS.get(m[1]!),
    effort = m?.[2]!.toLowerCase() ?? ""; // "Claude Opus 5.5 (High)"
  return id && ARENA_EFFORTS.includes(effort) ? [id, effort] : null;
}
function col(row: Row, name: string, where: string): any {
  if (!(name in row)) throw new BenchError(`${where}: column ${show(name)} missing`);
  return row[name];
}
const interval = (lo: unknown, hi: unknown): [number, number] | null => (isNum(lo) && isNum(hi) && lo <= hi ? [lo, hi] : null);

/** Every row of one config of the latest split; fewer or more than the API announces -> BenchError. */
async function hfRows(config: string, get: Fetch, size: number): Promise<Row[]> {
  const out: Row[] = [];
  for (let total = Infinity; out.length < total; ) {
    const page = parseJson(decode(await get(`${HF_ROWS}?${new URLSearchParams({ dataset: HF_DATASET, config, split: "latest", offset: String(out.length), length: String(size) })}`), config));
    if (!(isObj(page) && Array.isArray(page.rows) && Number.isInteger(page.num_rows_total))) throw new BenchError(`${config}: unexpected rows API reply`);
    total = page.num_rows_total;
    if (!page.rows.every((r) => isObj(r) && isObj(r.row))) throw new BenchError(`${config}: unexpected rows API row`);
    out.push(...page.rows.map((r) => r.row));
    if (out.length > total || (!page.rows.length && out.length < total)) throw new BenchError(`${config}: got ${out.length} of ${total} rows`);
  }
  return out;
}

/** Rows of category overall with a known cell and a usable value, the first per cell; the count of the others; the newest publish date. */
function arenaRows(config: string, data: readonly Row[], usable: (r: Row) => boolean): { rows: [Row, string, string][]; skipped: number; date: string } {
  const seen = new Set<string>(),
    rows: [Row, string, string][] = [];
  let date = "";
  for (const r of data) {
    const cell = arenaCell(col(r, HF_MODEL, config)),
      day = col(r, HF_DATE, config);
    if (typeof day !== "string") throw new BenchError(`${config}: ${HF_DATE} ${show(day)} is not a string`);
    if (day > date) date = day;
    if (col(r, HF_CATEGORY, config) !== HF_OVERALL || !usable(r) || !cell || seen.has(cell.join(" "))) continue;
    seen.add(cell.join(" "));
    rows.push([r, ...cell]);
  }
  return { rows, skipped: data.length - rows.length, date };
}

function arenaSource(config: string, source: string, [score, lower, upper]: Columns, data: readonly Row[]): { rows: BenchRow[]; skipped: number; date: string } {
  const got = arenaRows(config, data, (r) => [lower, upper, score].map((c) => col(r, c, config)).every((v, i) => i < 2 || isNum(v)));
  return { ...got, rows: got.rows.map(([r, model, effort]) => ({ model, effort, harness: "any", source, source_name: r[HF_MODEL], score: r[score], ci: interval(r[lower], r[upper]), licence: LICENCE })) };
}

function costBlock(data: readonly Row[], fetched: string): { block: CostBlock; skipped: number } {
  const { rows, skipped, date } = arenaRows(HF_COST_CONFIG, data, (r) => {
    const usd = col(r, HF_COST, HF_COST_CONFIG);
    return isNum(usd) && usd > 0;
  });
  return { skipped, block: { licence: LICENCE, attribution: COST_ATTRIBUTION, fetched, source_date: date, basis: COST_BASIS, table: rows.map(([r, model, effort]) => ({ model, effort, cost_p50_usd: r[HF_COST] })) } };
}

/** Records of an RFC 4180 text; a blank line is none. */
function csv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  for (const m of text.matchAll(/(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r?\n|$)/g)) {
    if (m.index === text.length && !row.length) break;
    row.push(m[1]?.replaceAll('""', '"') ?? m[2]!);
    if (m[3] === ",") continue;
    if (row.length > 1 || row[0]) out.push(row);
    row = [];
  }
  return out;
}

/** Epoch's ECI csv: effort default, the first row per model. */
function epochSource(text: string): { rows: BenchRow[]; skipped: number } {
  const [head = [], ...lines] = csv(text),
    missing = EPOCH_COLS.find((c) => !head.includes(c)),
    rows: BenchRow[] = [];
  if (missing) throw new BenchError(`epoch: column ${show(missing)} missing`);
  const at = EPOCH_COLS.map((c) => head.lastIndexOf(c)),
    number = (s: string | undefined): number | null => {
      const v = s?.trim() ? Number(s) : NaN;
      return isNum(v) ? v : null;
    };
  for (const line of lines) {
    const [name, eci, lo, hi] = at.map((i) => line[i]),
      source_name = (name ?? "").trim(),
      model = ARENA_IDS.get(source_name),
      score = number(eci);
    if (model && score !== null && !rows.some((r) => r.model === model)) rows.push({ model, effort: "default", harness: "any", source: EPOCH_ID, source_name, score, ci: interval(number(lo), number(hi)), licence: LICENCE });
  }
  return { rows, skipped: lines.length - rows.length };
}

// ---- BenchLM

type Item = { model: string; slug: string; values: Map<string, number> };
/** models.json -> our models, their values per key of BENCHLM_KEYS, the slugs that carry such a value but are not ours, the source date. */
function benchlmItems(doc: any): { items: Map<string, Item>; skipped: string[]; date: string } {
  const fail = (why: string): never => {
    throw new BenchError(`benchlm models.json: ${why}`);
  };
  if (!(isObj(doc) && Array.isArray(doc.items) && typeof doc.generatedAt === "string" && isDate(doc.generatedAt.slice(0, 10)))) return fail("expected an object with items[] and generatedAt");
  if (doc.license !== BENCHLM_LICENSE) fail(`license ${show(doc.license)}, expected ${show(BENCHLM_LICENSE)} (licence changed: review before importing)`);
  const items = new Map<string, Item>(),
    skipped = new Set<string>();
  doc.items.forEach((it, i) => {
    if (!(isObj(it) && typeof it.slug === "string" && typeof it.model === "string" && isObj(it.benchmarks))) return fail(`items[${i}] lacks slug / model / benchmarks`);
    const { slug, model } = it,
      found = new Map<string, unknown>(),
      id = BENCHLM_SLUGS.get(slug);
    for (const [category, b] of Object.entries(it.benchmarks)) {
      if (!isObj(b)) fail(`${slug} benchmarks.${category} not an object`);
      for (const { key } of BENCHLM_KEYS)
        if (key in b) {
          if (found.has(key)) fail(`${slug} has ${key} in two categories`);
          found.set(key, b[key]);
        }
    }
    const values = [...found].filter(([, v]) => v !== null);
    if (!id) {
      if (values.length) skipped.add(slug);
      return;
    }
    if (items.has(id)) fail(`slug ${slug} twice`);
    if (it.markdownUrl !== benchlmPage(slug)) fail(`${slug} markdownUrl ${show(it.markdownUrl)}, expected ${benchlmPage(slug)}`);
    for (const [key, v] of values) if (!isNum(v)) fail(`${slug} ${key} = ${show(v)} is not a number`);
    items.set(id, { model, slug, values: new Map(values as [string, number][]) });
  });
  return { items, skipped: [...skipped].sort(), date: doc.generatedAt.slice(0, 10) };
}

type EffortRow = { key: string; effort: string; harness: string; label: string; score: number; usd: number | null };
const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|+|\|+$/g, "")
    .split("|")
    .map((c) => c.trim());
/** Effort tables of one model page, only those of BENCHLM_KEYS and only under MD_SECTION: such a heading elsewhere is a layout change. */
function effortRows(text: string, slug: string): { section: boolean; rows: EffortRow[]; notes: string[] } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()),
    starts = lines.flatMap((l, i) => (l === MD_SECTION ? [i] : [])),
    rows: EffortRow[] = [],
    notes: string[] = [];
  if (starts.length > 1) throw new BenchError(`benchlm ${slug}.md: ${show(MD_SECTION)} twice`);
  const lo = starts[0] ?? lines.length,
    next = lines.findIndex((l, i) => i > lo && l.startsWith("## ")),
    hi = next < 0 ? lines.length : next;
  lines.forEach((heading, i) => {
    const m = MD_HEADING.exec(heading),
      board = m && BENCHLM_KEYS.find((b) => b.table === m[1]);
    if (!board) return;
    const fail = (why: string): never => {
      throw new BenchError(`benchlm ${slug}.md: table ${show(heading)}${why}`);
    };
    if (!(lo < i && i < hi)) fail(` outside ${show(MD_SECTION)}`);
    const label = m[2] ?? "",
      harness = BENCHLM_HARNESS.get(label),
      { header } = board;
    if (!harness) return void notes.push(`${slug} ${board.table} harness ${show(label)}`);
    const body = lines.slice(i + 1, hi),
      from = body.findIndex((l) => /^[|#]/.test(l)),
      table = from < 0 ? [] : body.slice(from),
      end = table.findIndex((l) => !l.startsWith("|")),
      [head, sep, ...data] = end < 0 ? table : table.slice(0, end);
    if (head === undefined) return fail(": no table");
    if (cells(head).join("|") !== header.join("|")) fail(`: header ${cells(head).join(" | ")}, expected ${header.join(" | ")}`);
    if (!MD_SEP.test(sep ?? "")) fail(": no separator row under the header");
    if (!data.length) fail(": no rows");
    for (const line of data) {
      const row = cells(line),
        [name, score, cost] = row as [string, string, string],
        effort = MD_EFFORTS.get(name);
      if (row.length !== header.length) fail(`: row ${show(line)} has ${row.length} cells`);
      if (name === MD_EFFORT_SKIP) {
        notes.push(`${slug} ${board.table} effort ${name}`);
        continue;
      }
      if (!effort) return fail(`: effort ${show(name)} not in ${[...MD_EFFORTS.keys(), MD_EFFORT_SKIP].join(", ")}`);
      const pct = /^(\d+(?:\.\d+)?)%$/.exec(score),
        usd = /^\$(\d+(?:\.\d+)?)$/.exec(cost);
      if (!pct) return fail(`: score ${show(score)} is not 'N%'`);
      if (!usd && !MD_NO_COST.includes(cost)) fail(`: cost ${show(cost)} is not '$N'`);
      rows.push({ key: board.key, effort, harness, label: label ? `${name}, ${label}` : name, score: Number(pct[1]), usd: Number(usd?.[1]) || null });
    }
  });
  return { section: starts.length > 0, rows, notes };
}

async function benchlmSource(get: Fetch, today: string): Promise<{ sources: Source[]; rows: BenchRow[]; task_cost: TaskCost[]; lines: string[] }> {
  const { items, skipped, date } = benchlmItems(parseJson(decode(await get(BENCHLM_MODELS), "benchlm models.json"))),
    rows: BenchRow[] = [],
    task_cost: TaskCost[] = [],
    notes: string[] = [];
  let sections = 0;
  for (const [model, it] of [...items].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const page = effortRows(decode(await get(benchlmPage(it.slug)), `benchlm ${it.slug}.md`), it.slug),
      byKey = group(
        page.rows,
        (r) => r.key,
        (r) => r,
      );
    if (page.section) sections++;
    notes.push(...page.notes);
    for (const { key, source, per } of BENCHLM_KEYS) {
      const row = (effort: string, harness: string, name: string, score: number): BenchRow => ({ model, effort, harness, source, source_name: name, score, ci: null, licence: BENCHLM_LICENCE }),
        value = it.values.get(key),
        measured = byKey.get(key);
      for (const r of measured ?? []) {
        rows.push(row(r.effort, r.harness, `${it.model} (${r.label})`, r.score));
        if (r.usd !== null) task_cost.push({ model, effort: r.effort, harness: r.harness, source, usd: r.usd, per });
      }
      if (!measured && value !== undefined) rows.push(row("default", "any", it.model, value)); // the json value is one of a page's settings
    }
  }
  if (items.size && !sections) throw new BenchError(`benchlm: no page of ours has ${show(MD_SECTION)} (layout changed)`);
  const sources = OPTIONAL[BENCHLM_FAMILY]!.sources.map((s) => ({ ...s, fetched: today, source_date: date })),
    missing = [...BENCHLM_SLUGS.values()].filter((id) => !items.has(id)).sort();
  const lines = sources.map((s) => {
    const own = rows.filter((r) => r.source === s.id);
    return `${s.id}: ${own.length} rows (${own.filter((r) => r.effort !== "default").length} per effort), source date ${date}`;
  });
  lines.push(`benchlm task_cost: ${task_cost.length} entries; ${items.size} of ${BENCHLM_SLUGS.size} models found; missing: ${missing.join(", ") || "none"}`, `benchlm skipped slugs (not ours): ${skipped.length}${skipped.length ? `: ${skipped.join(", ")}` : ""}`);
  if (notes.length) lines.push(`benchlm skipped tables / rows: ${notes.join("; ")}`);
  return { sources, rows, task_cost, lines };
}

// ---- refresh

/** The download and its summary lines; writes nothing. A source's date is its data's newest publish date (Epoch: the fetch date, the csv has none). size = rows per request, a test seam. */
export async function build(base: Doc, today: string, get: Fetch, optional: string[] = [], size = HF_PAGE): Promise<{ doc: Local; lines: string[] }> {
  const rows: BenchRow[] = [],
    lines: string[] = [],
    dates = new Map([[EPOCH_ID, today]]);
  for (const [config, source, cols] of HF_SOURCES) {
    const got = arenaSource(config, source, cols, await hfRows(config, get, size));
    rows.push(...got.rows);
    dates.set(source, got.date);
    lines.push(`${source}: ${got.rows.length} rows, ${got.skipped} skipped, source date ${got.date}`);
  }
  const epoch = epochSource(decode(await get(EPOCH_CSV), "epoch")),
    { block, skipped } = costBlock(await hfRows(HF_COST_CONFIG, get, size), today);
  rows.push(...epoch.rows);
  lines.push(`${EPOCH_ID}: ${epoch.rows.length} rows, ${epoch.skipped} skipped, fetched ${today}`, `cost: ${block.table.length} entries, ${skipped} skipped, source date ${block.source_date}`);
  const sources = base.sources.map((s) => ({ ...s, fetched: today, source_date: dates.get(s.id) ?? "" })),
    extra = optional.includes(BENCHLM_FAMILY) ? await benchlmSource(get, today) : null;
  return {
    doc: { v: 1, optional, sources: [...sources, ...(extra?.sources ?? [])], rows: [...rows, ...(extra?.rows ?? [])], cost: block, ...(extra && { task_cost: extra.task_cost }) },
    lines: [...lines, ...(extra?.lines ?? [])],
  };
}

/** Opted-in families of the download there is; [] without one. */
function recorded(state: string): string[] {
  const file = localPath(state),
    ask = "pass --benchlm yes|no";
  if (!fs.existsSync(file)) return [];
  let families: unknown;
  try {
    families = readDoc(file).optional ?? [];
  } catch (e) {
    throw new BenchError(`existing download unreadable (${(e as Error).message}): ${ask}`);
  }
  if (!isFamilies(families)) throw new BenchError(`existing download: optional is not a list of known families: ${ask}`);
  return families;
}

export type RefreshOptions = { state?: string | undefined; today?: string; get?: Fetch; benchlm?: boolean | undefined };
/** Replaces the download whole, or throws with nothing written. benchlm = the opt-in answer, else the recorded one. */
export async function refresh({ state = stateRoot(), today = localDate(), get = httpGet, benchlm }: RefreshOptions = {}): Promise<{ file: string; lines: string[] }> {
  const base = shippedDoc(),
    { doc, lines } = await build(base, today, get, benchlm === undefined ? recorded(state) : benchlm ? [BENCHLM_FAMILY] : []),
    errs = localProblems(doc, base),
    file = localPath(state);
  if (errs.length) throw new BenchError(`download refused, nothing written: ${errs.join("; ")}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(doc, null, 2)}\n`);
  return { file, lines };
}
/** Today where the user is, YYYY-MM-DD. */
export function localDate(d = new Date()): string {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

const HELP = `usage: bench_fetch refresh [--state DIR] [--benchlm yes|no]

Download the routing benchmark values; without them rank runs on own outcomes and seeds, with no benchmark rows. Setup step 7 runs it after a yes.
Sources (CC BY 4.0; attribution in the shipped declarations and the cost block): the Arena configs agent_steerability, search and agent of the HF dataset ${HF_DATASET} (latest split), and Epoch's eci_scores.csv.
Kept: the models the price tables name, the first row per model and effort; another name or effort is skipped and counted. Epoch rows carry effort default. Cost: Arena's agent ${HF_COST}, $ per task.
  --benchlm  opt in to BenchLM rows ("Data from BenchLM.ai", CC BY-NC 4.0: non-commercial; commercial use needs a BenchLM license): named third-party boards only, per effort where the model's page has them, with $ per task or trial.
             The answer is recorded in the download; omitted = the recorded one
  --state    state root (default ~/.agent-pm-kit)
The file is written only when every source parsed and the whole download is valid (every shipped source present, declarations unchanged): else "verdict: FAIL (nothing written)", exit 1. A refresh replaces the earlier download whole.
Reads: data/benchmarks.json, the existing download (its BenchLM answer)
Writes: <state>/routing/benchmarks.local.json (atomic)
Network: GET datasets-server.huggingface.co and epoch.ai, no credentials; with BenchLM also benchlm.ai (models.json + one page per model of ours)
Default: mutating
`;

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[], get: Fetch = httpGet): Promise<number> {
  let v: { state?: string | undefined; benchlm?: string | undefined; help?: boolean | undefined };
  try {
    const { values, positionals } = parseArgs({ args: [...argv], allowPositionals: true, options: { state: { type: "string" }, benchlm: { type: "string" }, help: { type: "boolean", short: "h" } } });
    v = values;
    if (!v.help && (positionals.length !== 1 || positionals[0] !== "refresh")) throw new Error("want the command refresh (--help)");
    if (v.benchlm !== undefined && !["yes", "no"].includes(v.benchlm)) throw new Error(`--benchlm ${v.benchlm}: want yes or no`);
  } catch (e) {
    process.stderr.write(`bench_fetch: ${(e as Error).message}\n`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  try {
    const { file, lines } = await refresh({ state: v.state, get, benchlm: v.benchlm === undefined ? undefined : v.benchlm === "yes" });
    process.stdout.write(`${lines.join("\n")}\nwritten ${file}\nverdict: PASS\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof BenchError) && !(e as NodeJS.ErrnoException).code) throw e;
    process.stderr.write(`error: ${(e as Error).message}\n`);
    process.stdout.write("verdict: FAIL (nothing written)\n");
    return 1;
  }
}
