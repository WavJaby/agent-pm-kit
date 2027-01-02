// SPDX-License-Identifier: MIT
// Context size of a session from its transcript, the PM's pacing band, extensions, and the PM's derived session state (parent / child / worker / quota lines). Grammar and rules: HELP.
// T3 and SDK sessions run no statusline, so the transcript is the one source that works everywhere. Context = the prompt of the last main-thread request: input + cache read + cache writes.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { effective, forFamily } from "./config.ts";
import { isFile } from "./files-under.ts";
import { locked, writeFileAtomic } from "./lockfile.ts";
import { docsPaths, projectRoot, stateRoot } from "./paths.ts";
import { stripWinLongPrefix } from "./platform/codex-transcript.ts";
import { contextReaders } from "./platform/context.ts";
import { platformAdapter } from "./platform/index.ts";
import { PLATFORM_NAMES, type MainThread, type PlatformName } from "./platform/types.ts";
import { readLedger } from "./project-docs/project.ts";
import { accountMap, isWorker, sameWindow, sessionThreads, windowLabel, workerTags } from "./quota/lib.ts";
import { cut, epoch, family, isObj, parseJson } from "./quota/parse.ts";
import { PLATFORMS, labelOf, meterRows, stateOf, type AccountRow } from "./routing/accounts.ts";
import { ACTIVE_SECS, isDelegatedThread } from "./sticky.ts";

const SKILL = "delegation-orchestrator";
const HOURS = 12; // window of --state's workers, and of the search for the PM session
const LINES_SHOWN = 10;

// Band rules by index into context.bands_k ([scope, land, stop]). An extension replaces the bands; the land text names it.
const SCOPE = 0,
  LAND = 1,
  STOP = 2;
const RULES = [
  "scope: no new side lines; no tool output over ~2K tokens into the PM", // top of the measured cost optimum
  "land: merge/land/dispatch/answer only; at a clean point (`docs_state.mjs show --clean --session {session}` exits 0) tell the manager once that /compact is clean (a notice); work in flight needs more room -> extend yourself (`context_usage.mjs --extend K`), stating the size and reason", // two to four report cycles left
  "stop: run `docs_state.mjs show --clean --session {session}`; clean -> tell the manager once that /compact is clean (a notice, not a question); not clean -> finish the blocking item first", // one report cycle left
];
const RESUME = "then the same call with message `[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.`";
/** T3 PM session: the PM queues /compact itself (references/t3.md, Compact at a clean point). */
const T3_RULES: Readonly<Record<number, string>> = {
  [LAND]: `land: merge/land/dispatch/answer only; at the next clean point (\`docs_state.mjs show --clean --session {session}\` exits 0) queue /compact: t3_thread_send mode queue, threadId {thread}, message \`/compact\`; ${RESUME}`,
  [STOP]: `stop: queue /compact now (\`docs_state.mjs show --clean --session {session}\` must exit 0, else finish the blocking item first): t3_thread_send mode queue, threadId {thread}, message \`/compact\`; ${RESUME}`,
};

/** A run that ends with a message on stderr. */
export class Stop extends Error {
  readonly rc: number;
  constructor(message: string, rc = 1) {
    super(message);
    this.rc = rc;
  }
}

/** The PM's own thread id in a T3 PM session, else "": T3CODE_THREAD_ID set, not a delegated thread, unless setup.json records t3: false. */
export function t3Thread(env: NodeJS.ProcessEnv = process.env): string {
  const thread = env.T3CODE_THREAD_ID ?? "";
  return !thread || isDelegatedThread(env) || stateJson("setup.json").t3 === false ? "" : thread;
}

function stateJson(name: string): Record<string, any> {
  try {
    const v = parseJson(fs.readFileSync(path.join(stateRoot(), name), "utf8").replace(/^\uFEFF/, ""));
    return isObj(v) ? v : {};
  } catch {
    return {};
  }
}

// ---- transcripts

const mtime = (file: string): number => fs.statSync(file).mtimeMs / 1000;
const newestFirst = (files: readonly string[]): string[] =>
  files
    .map((f) => [f, mtime(f)] as const)
    .sort((a, b) => b[1] - a[1])
    .map(([f]) => f);

// ---- context

export type Report = { session: string; model: string | null; at: string | null; tokens: number; window: number | null; pct: number | null; read_cost_usd?: number };
const share = (tokens: number, window: number | null): number | null => (window ? Number(((100 * tokens) / window).toFixed(1)) : null);

/** Context of a transcript's own thread; null before its first request with usage. agent: the file is a native subagent's own. */
function measure(platform: PlatformName, file: string, agent = false): Report | null {
  const c = contextReaders[platform].measure(file, agent);
  if (!c) return null;
  const { readCostUsd, ...r } = c;
  return { ...r, pct: share(r.tokens, r.window), ...(readCostUsd === undefined ? {} : { read_cost_usd: readCostUsd }) };
}

// ---- bands and extensions

/** {at: threshold in tokens, rule} of the band tokens reach; at 0 = normal; null = bands "off" for the family. ext = the live extension, thousand tokens: normal below it, the stop rule from it, the configured bands do not apply. */
export function band(tokens: number, fam: string | null, { cfg = effective(SKILL), t3 = "", ext = null, session = "" }: { cfg?: Record<string, any>; t3?: string; ext?: number | null; session?: string } = {}): { at: number; rule: string } | null {
  const ks = forFamily(cfg["context.bands_k"], fam);
  const text = (i: number): string => ((t3 && T3_RULES[i]) || RULES[i]!).replaceAll("{thread}", t3).replaceAll("{session}", session || "<session id>");
  if (!Array.isArray(ks)) return null;
  if (ext) return tokens < ext * 1000 ? { at: 0, rule: `normal (extended to ${ext}K by the PM)` } : { at: ext * 1000, rule: `extension ${ext}K reached: ${text(STOP)}` };
  for (const i of [STOP, LAND, SCOPE]) if (tokens >= ks[i] * 1000) return { at: ks[i] * 1000, rule: text(i) };
  return { at: 0, rule: "normal" };
}

const EXTEND = "context-extend.json"; // {session or agent id: {k: thousand tokens, set: ISO-UTC}}
const entryOf = (e: any): { k: number; set: number } | null => {
  const set = epoch(e?.set);
  return Number.isInteger(e?.k) && e.k >= 1 && set !== null ? { k: e.k, set } : null;
};

/** A compaction of the transcript's own thread newer than since: it ends an extension. */
const compactedAfter = (platform: PlatformName, file: string, since: number, agent: boolean): boolean => (contextReaders[platform].lastCompaction(file, agent) ?? -Infinity) > since;

/** Thousand tokens of the live extension of key (session id, or agent id with agent); null when none, or once its thread was compacted. */
export function extensionOf(platform: PlatformName, key: string, file: string, agent = false): number | null {
  const e = entryOf(stateJson(EXTEND)[key]);
  return e && !compactedAfter(platform, file, e.set, agent) ? e.k : null;
}

/** Stored entries still in force; one whose transcript is not found is kept. */
async function liveExtensions(): Promise<Record<string, any>> {
  const out: Record<string, any> = {};
  for (const [key, raw] of Object.entries(stateJson(EXTEND))) {
    const e = entryOf(raw);
    if (!e) continue;
    let hit: [PlatformName, string, boolean] | null = null;
    for (const p of PLATFORM_NAMES) {
      const f: string | null = hit ? null : await contextReaders[p].find(key);
      if (f) hit = [p, f, false];
    }
    for (const p of PLATFORM_NAMES) {
      const f = hit ? null : contextReaders[p].agents?.find(key);
      if (f) hit = [p, f, true];
    }
    if (!hit || !compactedAfter(hit[0], hit[1], e.set, hit[2])) out[key] = raw;
  }
  return out;
}

async function store(change: (entries: Record<string, any>) => void): Promise<void> {
  const file = path.join(stateRoot(), EXTEND),
    live = await liveExtensions();
  fs.mkdirSync(stateRoot(), { recursive: true });
  locked(`${file}.lock`, () => {
    const now = stateJson(EXTEND),
      entries = Object.fromEntries(Object.entries(now).filter(([k]) => k in live));
    change(entries);
    writeFileAtomic(file, JSON.stringify(entries, null, 1));
  });
}

// ---- state lines

const ago = (now: number, t: number): string => {
  const s = Math.max(0, Math.trunc(now - t));
  return s < 3600 ? `${Math.floor(s / 60)}m` : s < 172_800 ? `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m` : `${Math.floor(s / 86_400)}d`;
};
const kilo = (tokens: number): string => `${Math.floor(tokens / 1000)}K`;

/** A PM session's context. ctx null = no usage yet; band "" = off for the family. */
export type Parent = { session: string; ctx: string | null; band: string };
function parentOf(platform: PlatformName, file: string): Parent {
  const session = contextReaders[platform].sessionOf(file),
    m = contextReaders[platform].main(file);
  if (!m || m.tokens === null) return { session, ctx: null, band: "" };
  const b = band(m.tokens, family(m.model), { t3: t3Thread(), ext: extensionOf(platform, session, file), session });
  return { session, ctx: kilo(m.tokens), band: !b ? "" : b.at ? `${kilo(b.at)}: ${b.rule}` : b.rule };
}

function parentLine(platform: PlatformName, file: string, now: number): string {
  const p = parentOf(platform, file),
    id = p.session.slice(0, 8);
  if (p.ctx === null) return `parent ${id}: no ${contextReaders[platform].text.stateUsage} in ${file}`;
  return `parent ${id} ctx ${p.ctx} (written ${ago(now, mtime(file))} ago)${p.band && ` band: ${p.band}`}`;
}

const firstPrompt = (platform: PlatformName, file: string): string | null => platformAdapter(platform).transcriptAt(file).firstPrompt() ?? null;
/** Opening of the first prompt; a brief that cites its state note is named by the note. */
function label(platform: PlatformName, file: string): string {
  const text = (firstPrompt(platform, file) ?? "").split(/\s+/).join(" ").trim();
  return /(?:state-notes[\\/]+[\w-]+|state|briefs)[\\/]+([\w.-]+?)\.md/.exec(text)?.[1] ?? cut(text, 60);
}

type Recent = { files: string[]; kinds: Map<string, string | null> }; // kind: a worker's task, "?" without a Task: line, null = a PM
function recent(platform: PlatformName, dirs: readonly string[], hours: number, now: number): Recent {
  const threads = sessionThreads(),
    files = newestFirst(contextReaders[platform].projects?.files(dirs) ?? []).filter((f) => now - mtime(f) <= hours * 3600);
  return {
    files,
    kinds: new Map(
      files.map((f) => {
        const first = firstPrompt(platform, f);
        return [f, isWorker(threads.get(contextReaders[platform].sessionOf(f)), first) ? (workerTags(first).task ?? "?") : null];
      }),
    ),
  };
}
const pmOf = ({ files, kinds }: Recent): string | null => files.find((f) => kinds.get(f) === null) ?? null;

const shown = (lines: string[], more: (n: number) => string): string[] => (lines.length > LINES_SHOWN ? [...lines.slice(0, LINES_SHOWN), more(lines.length - LINES_SHOWN)] : lines);

function childLines(platform: PlatformName, { files, kinds }: Recent, now: number): string[] {
  const seen = new Set<string>(),
    rows: string[] = [];
  for (const f of files) {
    const name = kinds.get(f) ?? null;
    if (name === null || (name !== "?" && seen.has(name))) continue; // a continuation reuses its task name: the newest transcript speaks for the task
    seen.add(name);
    const { tokens, ended }: MainThread = contextReaders[platform].main(f) ?? { tokens: null, model: null },
      at = mtime(f);
    rows.push(`child ${name} ${now - at < ACTIVE_SECS ? "active" : ended ? "ended" : "stopped-mid-turn"} ${ago(now, at)} ago ctx ${tokens === null ? "?" : kilo(tokens)} [${path.basename(f).slice(0, 8)}]`);
  }
  return rows.length ? shown(rows, (n) => `child (+${n} older)`) : ["child none written in the window"];
}

/** One line per ledger dispatch: running (no report row) always, reported within hours; running first, then newest. */
function workerLines(cwd: string, hours: number, now: number): string[] {
  const root = projectRoot(path.resolve(cwd)),
    rows = root === null ? [] : readLedger(docsPaths(root).ledger),
    reports = new Map(rows.filter((r) => r.t === "report").map((r) => [r.id, r]));
  const lines: { running: boolean; at: number; text: string }[] = [];
  let accounts: { resolve: (s: string, t: number) => string | null; byThread: Map<string, string> } | null = null;
  for (const r of rows) {
    if (r.t !== "dispatch" || typeof r.id !== "string") continue;
    const rep = reports.get(r.id),
      t = epoch(r.ts),
      at = rep ? epoch(rep.ts) : t;
    if (rep && (at === null || now - at > hours * 3600)) continue;
    accounts ??= { resolve: accountMap().resolve, byThread: new Map([...sessionThreads()].filter(([, th]) => th).map(([s, th]) => [th, s])) };
    const session = r.thread ? accounts.byThread.get(r.thread) : r.session,
      acct = session ? accounts.resolve(session, t ?? now) : null,
      nodes = r.nodes ?? [];
    lines.push({
      running: !rep,
      at: at ?? 0,
      text: `worker ${r.task || "?"} ${rep ? `reported:${rep.status ?? "?"}` : "running"}${at === null ? "" : ` ${ago(now, at)} ago`} ${r.model || "?"} acct ${acct?.slice(0, 6) ?? "?"} nodes ${nodes.length ? nodes[0] + (nodes.length > 1 ? ` (+${nodes.length - 1})` : "") : "-"} [${r.id.slice(-8)}]`,
    });
  }
  lines.sort((a, b) => Number(b.running) - Number(a.running) || b.at - a.at);
  return shown(
    lines.map((l) => l.text),
    (n) => `worker (+${n} more)`,
  );
}

/** One account or quota group, the short form of quota_status's line. */
export function quotaLine(r: AccountRow, now: number): string {
  const name = labelOf(r),
    win = windowLabel(r.window7_s),
    five = r.used5 === null ? "" : ` 5h ${r.used5.toFixed(0)}%`,
    until = (t: number | null): string => (t === null ? "?" : ago(t, now)),
    early = r.reset7_provider !== null && r.reset7 !== null && !sameWindow(r.reset7_provider, r.reset7);
  return `quota ${r.acct}${name && ` [${name}]`} ${stateOf(r)}${r.policy === "pace" ? "" : ` policy ${r.policy}`} room ${r.room === null ? "-" : r.room.toFixed(2)}${five} ${win} ${r.used7.toFixed(0)}% (${win} reset in ${until(r.reset7)}${early ? `, early; provider's in ${until(r.reset7_provider)}` : ""})`;
}
function quotaLines(now: number): string[] {
  const rows = meterRows(PLATFORMS, now);
  return rows.length ? rows.map((r) => quotaLine(r, now)) : ["quota: no reading"];
}

export type Where = { platform: PlatformName; cwd: string; session?: string | undefined; transcript?: string | undefined; hours?: number | undefined };
/** The transcript a call names, and the project dirs around it. transcript = a hook's transcript_path; where the platform groups them by project it may name a project dir that does not exist (derived from the shell's cwd): then only its session id counts. file null: nothing named (grouped by project) or found. */
async function locate({ platform, cwd, session, transcript }: Where): Promise<{ dirs: string[]; session: string | undefined; file: string | null }> {
  const reader = contextReaders[platform],
    { projects } = reader;
  if (!projects) {
    const file = transcript ? stripWinLongPrefix(transcript) : session ? await reader.find(session) : (newestFirst(await reader.transcripts())[0] ?? null);
    return { dirs: [], session, file: file && isFile(file) ? file : null };
  }
  const id = transcript ? reader.sessionOf(transcript) : session;
  let dirs = transcript && isFile(transcript) ? [path.dirname(transcript)] : projects.dirs(cwd);
  if (!id) return { dirs, session: id, file: null };
  let file = projects.file(dirs, id);
  if (!file && (file = await reader.find(id))) dirs = [path.dirname(file)];
  return { dirs, session: id, file };
}

/** The parent of a --state call, for the pace hook; null = no transcript to read yet. */
export async function pmContext(w: Where): Promise<Parent | null> {
  const at = await locate(w),
    file = at.file ?? (at.session ? null : pmOf(recent(w.platform, at.dirs, w.hours ?? HOURS, Date.now() / 1000)));
  return file ? parentOf(w.platform, file) : null;
}

/** The --state lines (HELP). Child lines only where the reader groups transcripts by project (Claude). */
export async function stateLines(w: Where): Promise<string[]> {
  const now = Date.now() / 1000,
    platform = w.platform,
    hours = w.hours ?? HOURS,
    grouped = Boolean(contextReaders[platform].projects),
    at = await locate(w),
    r = recent(platform, at.dirs, hours, now),
    file = !grouped || at.session ? at.file : pmOf(r);
  if (!grouped && !file) throw missing(platform, w);
  return [file ? parentLine(platform, file, now) : "parent: no non-worker transcript in the window; pass --session", ...(grouped ? childLines(platform, r, now) : []), ...workerLines(w.cwd, hours, now), ...quotaLines(now)];
}
const missing = (platform: PlatformName, w: Where): Stop => new Stop(`no ${contextReaders[platform].text.transcript} for ${w.transcript || w.session || "the newest session"}`);

/** One session's context, or its native subagent's (agent), with its live extension; throws Stop when there is none to read. */
export async function contextReport(w: Where & { agent?: string | undefined }): Promise<Report & { extend: number | null; file: string }> {
  const platform = w.platform,
    { projects, agents, text } = contextReaders[platform],
    at = await locate(w),
    agent = Boolean(w.agent && agents);
  let file = at.file;
  if (!projects) {
    if (!file) throw missing(platform, w);
  } else {
    const all = at.session ? [] : newestFirst(projects.files(at.dirs));
    if (!at.session && !all.length) throw new Stop(`no transcripts for ${w.cwd} in ${at.dirs.join(", ") || "any config dir"}`);
    file ??= all[0] ?? null;
    if (!file) throw new Stop(`no transcript ${at.session}.jsonl in ${at.dirs.join(", ")}`);
  }
  if (w.agent && agents && !isFile((file = agents.file(file, w.agent)))) throw new Stop(`no subagent transcript ${file}`);
  const r = measure(platform, file, agent);
  if (!r) throw new Stop(`no ${agent ? "subagent usage" : text.usage} in ${file}`);
  return { ...r, extend: extensionOf(platform, w.agent ?? r.session, file, agent), file };
}

async function extend(value: string, w: Where): Promise<string> {
  const platform = w.platform,
    reader = contextReaders[platform],
    at = await locate(w);
  let file = at.file,
    agent = false;
  if (!file) {
    if (w.session) agent = (file = reader.agents?.find(w.session) ?? null) !== null;
    else if (!at.session) file = pmOf(recent(platform, at.dirs, w.hours ?? HOURS, Date.now() / 1000));
  }
  if (!file) throw new Stop("no transcript for --extend: pass --session, or no non-worker transcript in the window");
  const key = agent ? w.session! : reader.sessionOf(file),
    id = key.slice(0, 8);
  if (value === "off") {
    await store((e) => {
      delete e[key];
    });
    return `extension of ${id} cleared`;
  }
  const k = /^\d+$/.test(value.trim()) ? Number(value) : 0;
  if (k < 1) throw new Stop(`--extend takes thousand tokens (a whole number above 0) or off, not '${value}'`, 2);
  const tokens = (agent ? reader.measure(file, true) : reader.main(file))?.tokens ?? 0;
  if (k * 1000 <= tokens) throw new Stop(`refused: ${id} is at ${kilo(tokens)} already; --extend ${k}K must be above that`, 2);
  await store((e) => {
    e[key] = { k, set: new Date().toISOString() };
  });
  return `extension of ${id} set to ${k}K: normal below it, the stop text from it; a compaction ends it; --extend off clears`;
}

// ---- CLI

const HELP = `usage: context_usage [--platform ${PLATFORM_NAMES.join("|")}] [--session ID | --transcript PATH] [--cwd DIR] [--agent ID] [--warn-tokens N] [--json]
       context_usage --active MIN | --state [--hours H] | --extend K|off

A session's context size from its transcript, the PM's pacing band and derived session state.
Context = the prompt of the last main-thread request (input + cache read + cache writes); Codex: input tokens of the last token_count; Antigravity: input + cache read of the last PLANNER_RESPONSE, no window.
  --platform    ${PLATFORM_NAMES.join(" | ")}; default claude. Grok sessions keep no transcript the tool can read
  --session     default: the newest transcript of the project; check the printed id
  --cwd         project directory, else its nearest ancestor with transcripts (default: current)
  --transcript  a hook's transcript path; when that file does not exist its session is looked up in every project
  --agent       native subagent ID of the session: its own transcript
  --warn-tokens verdict threshold (default: config context.warn_k x 1000)
  --active      every session written in the last MIN minutes, largest first
  --state       the PM's session state; the project half is docs_state.mjs show. Codex and Antigravity: no child lines (Claude only)
    parent <id> ctx <N>K (written <age> ago) band: <rule>    bands = config context.bands_k [scope, land, stop] of the model's family; no band part when off; in a T3 PM session the land and stop rules hold the exact /compact call
    child <task> active|ended|stopped-mid-turn <age> ago ctx <N>K [<id>]    worker transcripts of the last --hours (default 12), newest per task; active = written < 10 min ago; ended = its last turn ended; ? = no Task: line
    worker <task> running|reported:<status> <age> ago <model> acct <hash6> nodes <first> (+N) [<id tail>]    ledger dispatches: running = no report row, always listed; reported within --hours
    quota <account> <state> [policy <p>] room <r> 5h N% 7d N% (7d reset in <t>[, early; provider's in <t>])    quota_status in short, from the meters alone
  --extend      more room, K thousand tokens: normal below K, the stop rule (a worker: its cap text) from K; a compaction ends it; off clears. A PM extends itself when work in flight needs room; a worker's --session = the id its cap message names. K at or below the context: refused, exit 2
Reads: <config dir>/projects, Codex homes, Antigravity brains; <state>/{context-extend,setup,accounts}.json, session-acct.jsonl, usage-log.jsonl, routing; the project's ledger
Writes: <state>/context-extend.json (--extend only)
Default: read-only
`;

const count = (n: number): string => n.toLocaleString("en-US");
const size = (r: Report): string => `context ${count(r.tokens)}${r.window ? ` / ${count(r.window)} = ${r.pct!.toFixed(1)} %` : ""}`;

function active(platform: PlatformName, files: readonly string[], minutes: number, warn: number, json: boolean): string {
  const cutoff = Date.now() / 1000 - minutes * 60,
    rows = files
      .filter((f) => mtime(f) >= cutoff)
      .flatMap((f) => {
        const r = measure(platform, f);
        return r ? [{ r, f }] : [];
      });
  if (json)
    return JSON.stringify(
      rows.map(({ r }) => r),
      null,
      1,
    );
  const { projects, hasWindow, text } = contextReaders[platform];
  return rows
    .sort((a, b) => b.r.tokens - a.r.tokens)
    .map(({ r, f }) => {
      const pct = r.pct === null ? "-" : r.pct.toFixed(1),
        share = hasWindow ? `${pct.padStart(5)}%` : pct.padStart(6);
      return `${r.session.slice(0, 8)}  ${count(r.tokens).padStart(9)}  ${share}  ${(r.model ?? "?").padEnd(text.modelWidth)}${projects ? `  ${label(platform, f)}` : ""}${r.tokens >= warn ? "  WARN" : ""}`;
    })
    .join("\n");
}

async function run(v: Record<string, any>): Promise<string> {
  const number = (name: string): number | undefined => {
    if (v[name] === undefined) return undefined;
    const n = Number(v[name]);
    if (!v[name].trim() || !Number.isFinite(n)) throw new Stop(`--${name} ${v[name]}: not a number`, 2);
    return n;
  };
  if (!PLATFORM_NAMES.includes(v.platform)) throw new Stop(`--platform ${v.platform}: want one of ${PLATFORM_NAMES.join(", ")}`, 2);
  const platform = v.platform as PlatformName,
    minutes = number("active"),
    warn = number("warn-tokens") ?? effective(SKILL)["context.warn_k"] * 1000;
  const w: Where & { agent?: string } = { platform, cwd: v.cwd ?? process.cwd(), session: v.session, transcript: v.transcript, hours: number("hours"), agent: v.agent };
  if (v.extend !== undefined) return extend(v.extend, w);
  const reader = contextReaders[platform];
  if (v.state && (reader.projects || minutes === undefined)) return (await stateLines(w)).join("\n");
  if (minutes !== undefined) {
    const at = reader.projects ? await locate(w) : null,
      files = at ? reader.projects!.files(at.dirs) : await reader.transcripts();
    if (at && !files.length) throw new Stop(`no transcripts for ${w.cwd} in ${at.dirs.join(", ") || "any config dir"}`);
    return active(platform, files, minutes, warn, v.json);
  }
  const { file, ...r } = await contextReport(w),
    out = { ...r, compacts: reader.compactions(file), verdict: r.tokens >= warn ? "compact-now" : "ok" };
  if (v.json) return JSON.stringify(out, null, 1);
  return [
    `session ${r.session}  model ${r.model}  at ${r.at}`,
    `${size(r)}${r.read_cost_usd === undefined ? "" : `   next request reads ~$${r.read_cost_usd}`}`,
    ...out.compacts.map(([t, trigger, pre, post]) => `  compact ${t} ${trigger}${pre && post ? `: ${count(pre)} -> ${count(post)}` : ""}`),
    `verdict: ${out.verdict} (warn at ${count(warn)})`,
  ].join("\n");
}

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const text = { type: "string" } as const,
    flag = { type: "boolean", default: false } as const;
  let v: Record<string, any>;
  try {
    v = parseArgs({ args: [...argv], options: { platform: { ...text, default: "claude" }, session: text, cwd: text, active: text, "warn-tokens": text, json: flag, state: flag, hours: text, transcript: text, agent: text, extend: text, help: { ...flag, short: "h" } } }).values;
  } catch (e) {
    process.stderr.write(`context_usage: ${(e as Error).message}\n`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  try {
    const out = await run(v);
    if (out) process.stdout.write(`${out}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    process.stderr.write(`${e.message}\n`);
    return e.rc;
  }
}
