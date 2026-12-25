// SPDX-License-Identifier: MIT
// Context size of a session from its transcript, the PM's pacing band, extensions, and the PM's derived session state (parent / child / worker / quota lines). Grammar and rules: HELP.
// T3 and SDK sessions run no statusline, so the transcript is the one source that works everywhere. Context = the prompt of the last main-thread request: input + cache read + cache writes.
// Python twin context_usage.py stays as a library until docs_state.py and docs_graph.py are ported; tests/cli/test_context_usage.mjs holds both equal, the quota lines apart.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { effective, forFamily } from "./config.ts";
import { linesBackward } from "./lines-backward.ts";
import { locked, writeFileAtomic } from "./lockfile.ts";
import { codexHomes, docsPaths, home, projectKey, projectRoot, stateRoot, t3AntigravityInstances } from "./paths.ts";
import { stripWinLongPrefix } from "./platform/codex-transcript.ts";
import { contextOf, rollouts } from "./platform/codex-usage.ts";
import { PLATFORM_NAMES, type PlatformName } from "./platform/types.ts";
import { readLedger } from "./project-docs/project.ts";
import { LOCAL, accountMap, isWorker, sameWindow, sessionThreads, usageRoots, workerTags } from "./quota/lib.ts";
import { PRICE, cut, epoch, family, isObj, parseJson } from "./quota/parse.ts";
import { PLATFORMS, labelOf, meterRows, stateOf, type AccountRow } from "./routing/accounts.ts";
import { ACTIVE_SECS, isDelegatedThread } from "./sticky.ts";

const SKILL = "delegation-orchestrator";
const WINDOW = 1_000_000; // every current Claude model (claude-api skill shared/models.md); auto-compact fires at ~97 % of it
const TAIL_BYTES = 4 << 20; // the last main-thread assistant record is always within the tail; only compaction boundaries need the whole file
const HEAD_RECORDS = 200; // the first prompt sits in the first few records
const HOURS = 12; // window of --state's workers, and of the search for the PM session
const LINES_SHOWN = 10;

// Band rules by index into context.bands_k ([scope, land, stop]). An extension replaces the bands; the land text names it.
const SCOPE = 0, LAND = 1, STOP = 2;
const RULES = [
  "scope: no new side lines; no tool output over ~2K tokens into the PM", // top of the measured cost optimum
  "land: merge/land/dispatch/answer only; at a clean point (`docs_state.py show --clean --session {session}` exits 0) tell the manager once that /compact is clean (a notice); work in flight needs more room -> extend yourself (`context_usage.mjs --extend K`), stating the size and reason", // two to four report cycles left
  "stop: run `docs_state.py show --clean --session {session}`; clean -> tell the manager once that /compact is clean (a notice, not a question); not clean -> finish the blocking item first", // one report cycle left
];
const RESUME = "then the same call with message `[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.`";
/** T3 PM session: the PM queues /compact itself (references/t3.md, Compact at a clean point). */
const T3_RULES: Readonly<Record<number, string>> = {
  [LAND]: `land: merge/land/dispatch/answer only; at the next clean point (\`docs_state.py show --clean --session {session}\` exits 0) queue /compact: t3_thread_send mode queue, threadId {thread}, message \`/compact\`; ${RESUME}`,
  [STOP]: `stop: queue /compact now (\`docs_state.py show --clean --session {session}\` must exit 0, else finish the blocking item first): t3_thread_send mode queue, threadId {thread}, message \`/compact\`; ${RESUME}`,
};

/** A run that ends with a message on stderr. */
export class Stop extends Error {
  readonly rc: number;
  constructor(message: string, rc = 1) { super(message); this.rc = rc; }
}

/** The PM's own thread id in a T3 PM session, else "": T3CODE_THREAD_ID set, not a delegated thread, unless setup.json records t3: false. */
export function t3Thread(env: NodeJS.ProcessEnv = process.env): string {
  const thread = env.T3CODE_THREAD_ID ?? "";
  return !thread || isDelegatedThread(env) || stateJson("setup.json").t3 === false ? "" : thread;
}

function stateJson(name: string): Record<string, any> {
  try { const v = parseJson(fs.readFileSync(path.join(stateRoot(), name), "utf8").replace(/^\uFEFF/, "")); return isObj(v) ? v : {}; } catch { return {}; }
}

// ---- transcripts

const mtime = (file: string): number => fs.statSync(file).mtimeMs / 1000;
const isFile = (file: string): boolean => { try { return fs.statSync(file).isFile(); } catch { return false; } };
export const names = (dir: string): string[] => { try { return fs.readdirSync(dir); } catch { return []; } };
const stem = (file: string): string => path.basename(file, path.extname(file));
const newestFirst = (files: readonly string[]): string[] => files.map((f) => [f, mtime(f)] as const).sort((a, b) => b[1] - a[1]).map(([f]) => f);

/** <cfg>/projects of every local config dir, CLAUDE_CONFIG_DIR first. */
export const localRoots = (): string[] => usageRoots(process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : undefined).filter((r) => r.machine === LOCAL).map((r) => r.dir);

/** The project dir of cwd in every config dir that has one, else of its nearest ancestor with one: a shell that moved into a subdirectory still names the project its session started in. */
function projectDirs(cwd: string): string[] {
  const roots = localRoots();
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    const found = roots.map((r) => path.join(r, projectKey(d))).filter((p) => fs.existsSync(p));
    if (found.length || path.dirname(d) === d) return found;
  }
}

/** A session's Claude transcript in any project of any local config dir (a session id is unique); null when none holds it. */
export function findTranscript(session: string): string | null {
  for (const r of localRoots()) for (const p of names(r)) { const f = path.join(r, p, `${session}.jsonl`); if (fs.existsSync(f)) return f; }
  return null;
}

/** A native subagent's own transcript beside its session's (Claude Code 2.1.337 layout; hooks get the parent's path + agent_id). */
const agentPath = (parent: string, agent: string): string => path.join(path.dirname(parent), stem(parent), "subagents", `agent-${agent}.jsonl`);

function findAgent(agent: string): string | null {
  for (const r of localRoots()) for (const p of names(r)) for (const s of names(path.join(r, p))) { const f = path.join(r, p, s, "subagents", `agent-${agent}.jsonl`); if (fs.existsSync(f)) return f; }
  return null;
}

/** Session id of a rollout: the UUID that ends its name. */
export const codexSession = (file: string): string => stem(file).slice(-36);
export const codexRollouts = async (): Promise<string[]> => (await Promise.all(codexHomes().map(rollouts))).flat().map((s) => s.file);

/** Every Antigravity brain transcript: T3 instances, then the CLI home. */
export function antigravityBrains(): string[] {
  const brains = [...t3AntigravityInstances().map((i) => path.join(i.dir, "antigravity-acp", "brain")), path.join(home(), ".gemini", "antigravity-cli", "brain")];
  return brains.flatMap((b) => names(b).map((id) => path.join(b, id, ".system_generated", "logs", "transcript_full.jsonl"))).filter(isFile);
}
export const antigravitySession = (file: string): string => { const f = stripWinLongPrefix(file).replaceAll("\\", "/"); return /\/brain\/([^/]+)\/\.system_generated\/logs\/[^/]+$/.exec(f)?.[1] ?? stem(f); };

const sessionOf: Readonly<Record<PlatformName, (file: string) => string>> = { claude: stem, codex: codexSession, antigravity: antigravitySession };
const listed: Readonly<Record<Exclude<PlatformName, "claude">, () => Promise<string[]>>> = { codex: codexRollouts, antigravity: async () => antigravityBrains() };
/** The local transcript of a full session id on a platform; null when none has it. */
export const transcriptOf = async (platform: PlatformName, session: string): Promise<string | null> =>
  platform === "claude" ? findTranscript(session) : (await listed[platform]()).find((f) => sessionOf[platform](f) === session) ?? null;

function* tail(file: string): Generator<string> {
  for (const { line, fromEnd } of linesBackward(file)) { yield line; if (fromEnd > TAIL_BYTES) return; }
}

// ---- context

export type Report = { session: string; model: string | null; at: string | null; tokens: number; window: number | null; pct: number | null; read_cost_usd?: number };
const share = (tokens: number, window: number | null): number | null => (window ? Number(((100 * tokens) / window).toFixed(1)) : null);
const prompt = (u: any): number => (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);

/** Context of a transcript's own thread; null before its first request with usage. agent: the file is a native subagent's own, every record a sidechain one. Antigravity has no measurable window. */
export function measure(platform: PlatformName, file: string, agent = false): Report | null {
  if (platform === "codex") {
    const c = contextOf(file);
    return c && { session: codexSession(file), model: c.model, at: new Date(c.t * 1000).toISOString(), tokens: c.tokens, window: c.window, pct: share(c.tokens, c.window) };
  }
  for (const line of tail(file)) {
    if (!line.includes(platform === "claude" ? '"usage"' : '"PLANNER_RESPONSE"')) continue;
    const o = parseJson(line);
    if (platform === "antigravity") {
      const parts = o?.type === "PLANNER_RESPONSE" ? [o.input_tokens, o.cache_read_tokens].filter((n) => typeof n === "number") : [];
      if (parts.length) return { session: antigravitySession(file), model: typeof o.model === "string" ? o.model : null, at: typeof o.created_at === "string" ? o.created_at : null, tokens: Math.trunc(parts.reduce((s, n) => s + n, 0)), window: null, pct: null };
    } else if (o?.type === "assistant" && Boolean(o.isSidechain) === agent && o.message?.usage) {
      const tokens = prompt(o.message.usage), model = o.message.model ?? null;
      return { session: stem(file), model, at: o.timestamp ?? null, tokens, window: WINDOW, pct: share(tokens, WINDOW), read_cost_usd: Number(((tokens * PRICE[family(model) ?? "opus"]![2]) / 1e6).toFixed(3)) };
    }
  }
  return null;
}

/** Main thread of a Claude transcript: context tokens (null = no usage yet), model, and whether its last record ends a turn. A compaction newer than any usage counts as its postTokens: /compact appends to the same file. */
function tailState(file: string): { tokens: number | null; model: string | null; ended: boolean } {
  let tokens: number | null = null, model: string | null = null, ended: boolean | null = null;
  for (const line of tail(file)) {
    if (tokens !== null && model !== null && ended !== null) break;
    const boundary = tokens === null && line.includes('"compact_boundary"');
    if (!boundary && !line.includes('"user"') && !line.includes('"assistant"')) continue;
    const o = parseJson(line);
    if (!isObj(o) || o.isSidechain) continue;
    if (boundary && o.subtype === "compact_boundary") tokens = o.compactMetadata?.postTokens ?? 0;
    else if (o.type === "assistant") {
      ended ??= o.message?.stop_reason === "end_turn";
      if (isObj(o.message?.usage)) { tokens ??= prompt(o.message.usage); model ??= o.message.model ?? null; }
    } else if (o.type === "user") ended ??= false;
  }
  return { tokens, model, ended: ended ?? false };
}

/** Compactions of a Claude transcript, oldest first: [time, trigger, tokens before, after]. */
function compacts(file: string): [string, string | null, number | null, number | null][] {
  return fs.readFileSync(file, "utf8").split("\n").flatMap((l) => {
    const o = l.includes('"compact_boundary"') ? parseJson(l) : null, m = o?.compactMetadata ?? {};
    return o?.subtype === "compact_boundary" ? [[o.timestamp ?? "?", m.trigger ?? null, m.preTokens ?? null, m.postTokens ?? null] as [string, string | null, number | null, number | null]] : [];
  });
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
const entryOf = (e: any): { k: number; set: number } | null => { const set = epoch(e?.set); return Number.isInteger(e?.k) && e.k >= 1 && set !== null ? { k: e.k, set } : null; };

/** A compaction of the transcript's own thread newer than since: it ends an extension. Antigravity records none. */
function compactedAfter(platform: PlatformName, file: string, since: number, agent: boolean): boolean {
  if (platform === "antigravity") return false;
  for (const { line } of linesBackward(file)) {
    if (!line.includes(platform === "claude" ? '"compact_boundary"' : "ompact")) continue; // codex: `compacted`, `ContextCompaction`
    const o = parseJson(line), p = o?.payload;
    const own = platform === "claude" ? o?.subtype === "compact_boundary" && Boolean(o.isSidechain) === agent
      : o?.type === "compacted" || (o?.type === "event_msg" && p?.type === "item_completed" && p.item?.type === "ContextCompaction");
    const t = own ? epoch(o.timestamp) : null;
    if (t !== null) return t > since; // the newest one decides
  }
  return false;
}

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
    for (const p of PLATFORM_NAMES) { const f: string | null = hit ? null : await transcriptOf(p, key); if (f) hit = [p, f, false]; }
    const agent = hit ? null : findAgent(key);
    if (agent) hit = ["claude", agent, true];
    if (!hit || !compactedAfter(hit[0], hit[1], e.set, hit[2])) out[key] = raw;
  }
  return out;
}

async function store(change: (entries: Record<string, any>) => void): Promise<void> {
  const file = path.join(stateRoot(), EXTEND), live = await liveExtensions();
  fs.mkdirSync(stateRoot(), { recursive: true });
  locked(`${file}.lock`, () => {
    const now = stateJson(EXTEND), entries = Object.fromEntries(Object.entries(now).filter(([k]) => k in live));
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
  const session = sessionOf[platform](file), m = platform === "claude" ? tailState(file) : measure(platform, file);
  if (!m || m.tokens === null) return { session, ctx: null, band: "" };
  const b = band(m.tokens, family(m.model), { t3: t3Thread(), ext: extensionOf(platform, session, file), session });
  return { session, ctx: kilo(m.tokens), band: !b ? "" : b.at ? `${kilo(b.at)}: ${b.rule}` : b.rule };
}

function parentLine(platform: PlatformName, file: string, now: number): string {
  const p = parentOf(platform, file), id = p.session.slice(0, 8);
  if (p.ctx === null) return `parent ${id}: no ${platform === "codex" ? "token_count with info" : "main-thread usage"} in ${file}`;
  return `parent ${id} ctx ${p.ctx} (written ${ago(now, mtime(file))} ago)${p.band && ` band: ${p.band}`}`;
}

/** First records of a file, parsed; a transcript can hold tens of MB. */
function* head(file: string): Generator<any> {
  const fd = fs.openSync(file, "r");
  try {
    let rest = Buffer.alloc(0), seen = 0;
    for (;;) {
      const buf = Buffer.alloc(1 << 16), n = fs.readSync(fd, buf, 0, buf.length, null);
      rest = Buffer.concat([rest, buf.subarray(0, n)]);
      for (let nl = rest.indexOf(10); nl >= 0 || (!n && rest.length); nl = rest.indexOf(10)) {
        yield parseJson(rest.subarray(0, nl < 0 ? rest.length : nl).toString("utf8"));
        rest = nl < 0 ? Buffer.alloc(0) : rest.subarray(nl + 1);
        if (++seen > HEAD_RECORDS) return;
      }
      if (!n) return;
    }
  } finally { fs.closeSync(fd); }
}
/** Text of the first user prompt that is not a harness tag. */
function firstPrompt(file: string): string | null {
  for (const o of head(file)) {
    const c = o?.type === "user" ? o.message?.content : null, text = (Array.isArray(c) ? c.map((p) => p?.text ?? "").join(" ") : typeof c === "string" ? c : "").trimStart();
    if (text && !text.startsWith("<")) return text;
  }
  return null;
}
/** Opening of the first prompt; a brief that cites its state note is named by the note. */
function label(file: string): string {
  const text = (firstPrompt(file) ?? "").split(/\s+/).join(" ").trim();
  return /(?:state-notes[\\/]+[\w-]+|state|briefs)[\\/]+([\w.-]+?)\.md/.exec(text)?.[1] ?? cut(text, 60);
}

type Recent = { files: string[]; kinds: Map<string, string | null> }; // kind: a worker's task, "?" without a Task: line, null = a PM
function recent(dirs: readonly string[], hours: number, now: number): Recent {
  const threads = sessionThreads(), files = newestFirst(transcripts(dirs)).filter((f) => now - mtime(f) <= hours * 3600);
  return { files, kinds: new Map(files.map((f) => { const first = firstPrompt(f); return [f, isWorker(threads.get(stem(f)), first) ? (workerTags(first).task ?? "?") : null]; })) };
}
const transcripts = (dirs: readonly string[]): string[] => dirs.flatMap((d) => names(d).filter((n) => n.endsWith(".jsonl")).map((n) => path.join(d, n)));
const inDirs = (dirs: readonly string[], session: string): string | null => dirs.map((d) => path.join(d, `${session}.jsonl`)).find((f) => fs.existsSync(f)) ?? null;
const pmOf = ({ files, kinds }: Recent): string | null => files.find((f) => kinds.get(f) === null) ?? null;

const shown = (lines: string[], more: (n: number) => string): string[] => (lines.length > LINES_SHOWN ? [...lines.slice(0, LINES_SHOWN), more(lines.length - LINES_SHOWN)] : lines);

function childLines({ files, kinds }: Recent, now: number): string[] {
  const seen = new Set<string>(), rows: string[] = [];
  for (const f of files) {
    const name = kinds.get(f) ?? null;
    if (name === null || (name !== "?" && seen.has(name))) continue; // a continuation reuses its task name: the newest transcript speaks for the task
    seen.add(name);
    const { tokens, ended } = tailState(f), at = mtime(f);
    rows.push(`child ${name} ${now - at < ACTIVE_SECS ? "active" : ended ? "ended" : "stopped-mid-turn"} ${ago(now, at)} ago ctx ${tokens === null ? "?" : kilo(tokens)} [${path.basename(f).slice(0, 8)}]`);
  }
  return rows.length ? shown(rows, (n) => `child (+${n} older)`) : ["child none written in the window"];
}

/** One line per ledger dispatch: running (no report row) always, reported within hours; running first, then newest. */
function workerLines(cwd: string, hours: number, now: number): string[] {
  const root = projectRoot(path.resolve(cwd)), rows = root === null ? [] : readLedger(docsPaths(root).ledger), reports = new Map(rows.filter((r) => r.t === "report").map((r) => [r.id, r]));
  const lines: { running: boolean; at: number; text: string }[] = [];
  let accounts: { resolve: (s: string, t: number) => string | null; byThread: Map<string, string> } | null = null;
  for (const r of rows) {
    if (r.t !== "dispatch" || typeof r.id !== "string") continue;
    const rep = reports.get(r.id), t = epoch(r.ts), at = rep ? epoch(rep.ts) : t;
    if (rep && (at === null || now - at > hours * 3600)) continue;
    accounts ??= { resolve: accountMap().resolve, byThread: new Map([...sessionThreads()].filter(([, th]) => th).map(([s, th]) => [th, s])) };
    const session = r.thread ? accounts.byThread.get(r.thread) : r.session, acct = session ? accounts.resolve(session, t ?? now) : null, nodes = r.nodes ?? [];
    lines.push({ running: !rep, at: at ?? 0, text: `worker ${r.task || "?"} ${rep ? `reported:${rep.status ?? "?"}` : "running"}${at === null ? "" : ` ${ago(now, at)} ago`} ${r.model || "?"} acct ${acct?.slice(0, 6) ?? "?"} nodes ${nodes.length ? nodes[0] + (nodes.length > 1 ? ` (+${nodes.length - 1})` : "") : "-"} [${r.id.slice(-8)}]` });
  }
  lines.sort((a, b) => Number(b.running) - Number(a.running) || b.at - a.at);
  return shown(lines.map((l) => l.text), (n) => `worker (+${n} more)`);
}

/** One account or quota group, the short form of quota_status's line. */
export function quotaLine(r: AccountRow, now: number): string {
  const name = labelOf(r), until = (t: number | null): string => (t === null ? "?" : ago(t, now)), early = r.reset7_provider !== null && r.reset7 !== null && !sameWindow(r.reset7_provider, r.reset7);
  return `quota ${r.acct}${name && ` [${name}]`} ${stateOf(r)}${r.policy === "pace" ? "" : ` policy ${r.policy}`} room ${r.room === null ? "-" : r.room.toFixed(2)} 5h ${r.used5.toFixed(0)}% 7d ${r.used7.toFixed(0)}% (7d reset in ${until(r.reset7)}${early ? `, early; provider's in ${until(r.reset7_provider)}` : ""})`;
}
function quotaLines(now: number): string[] {
  const rows = meterRows(PLATFORMS, now);
  return rows.length ? rows.map((r) => quotaLine(r, now)) : ["quota: no reading"];
}

export type Where = { platform: PlatformName; cwd: string; session?: string | undefined; transcript?: string | undefined; hours?: number | undefined };
/** The transcript a call names, and the project dirs around it. transcript = a hook's transcript_path; a Claude one may name a project dir that does not exist (derived from the shell's cwd): then only its stem counts. file null: nothing named (Claude) or found. */
async function locate({ platform, cwd, session, transcript }: Where): Promise<{ dirs: string[]; session: string | undefined; file: string | null }> {
  if (platform !== "claude") {
    const file = transcript ? stripWinLongPrefix(transcript) : session ? await transcriptOf(platform, session) : newestFirst(await listed[platform]())[0] ?? null;
    return { dirs: [], session, file: file && isFile(file) ? file : null };
  }
  const id = transcript ? stem(transcript) : session;
  let dirs = transcript && isFile(transcript) ? [path.dirname(transcript)] : projectDirs(cwd);
  if (!id) return { dirs, session: id, file: null };
  let file = inDirs(dirs, id);
  if (!file && (file = findTranscript(id))) dirs = [path.dirname(file)];
  return { dirs, session: id, file };
}

/** The parent of a --state call, for the pace hook; null = no transcript to read yet. */
export async function pmContext(w: Where): Promise<Parent | null> {
  const at = await locate(w), file = at.file ?? (w.platform !== "claude" || at.session ? null : pmOf(recent(at.dirs, w.hours ?? HOURS, Date.now() / 1000)));
  return file ? parentOf(w.platform, file) : null;
}

/** The --state lines (HELP). */
export async function stateLines(w: Where): Promise<string[]> {
  const now = Date.now() / 1000, platform = w.platform, hours = w.hours ?? HOURS, at = await locate(w);
  if (platform !== "claude") { if (!at.file) throw missing(platform, w); return [parentLine(platform, at.file, now)]; }
  const r = recent(at.dirs, hours, now), file = at.session ? at.file : pmOf(r);
  return [file ? parentLine(platform, file, now) : "parent: no non-worker transcript in the window; pass --session", ...childLines(r, now), ...workerLines(w.cwd, hours, now), ...quotaLines(now)];
}
const missing = (platform: PlatformName, w: Where): Stop => new Stop(`no ${platform === "codex" ? "Codex rollout" : "Antigravity brain transcript"} for ${w.transcript || w.session || "the newest session"}`);

/** One session's context, or its native subagent's (agent), with its live extension; throws Stop when there is none to read. */
export async function contextReport(w: Where & { agent?: string | undefined }): Promise<Report & { extend: number | null; file: string }> {
  const platform = w.platform, at = await locate(w);
  let file = at.file;
  if (platform !== "claude") { if (!file) throw missing(platform, w); } else {
    const all = at.session ? [] : newestFirst(transcripts(at.dirs));
    if (!at.session && !all.length) throw new Stop(`no transcripts for ${w.cwd} in ${at.dirs.join(", ") || "any config dir"}`);
    file ??= all[0] ?? null;
    if (!file) throw new Stop(`no transcript ${at.session}.jsonl in ${at.dirs.join(", ")}`);
    if (w.agent && !isFile(file = agentPath(file, w.agent))) throw new Stop(`no subagent transcript ${file}`);
  }
  const r = measure(platform, file, Boolean(w.agent));
  if (!r) throw new Stop(platform === "codex" ? `no token_count with info in ${file}` : platform === "antigravity" ? `no PLANNER_RESPONSE token usage in ${file}` : `no ${w.agent ? "subagent" : "main-thread"} usage in ${file}`);
  return { ...r, extend: extensionOf(platform, w.agent ?? r.session, file, Boolean(w.agent)), file };
}

async function extend(value: string, w: Where): Promise<string> {
  const platform = w.platform, at = await locate(w);
  let file = at.file, agent = false;
  if (platform === "claude" && !file) { if (w.session) agent = (file = findAgent(w.session)) !== null; else if (!at.session) file = pmOf(recent(at.dirs, w.hours ?? HOURS, Date.now() / 1000)); }
  if (!file) throw new Stop("no transcript for --extend: pass --session, or no non-worker transcript in the window");
  const key = agent ? w.session! : sessionOf[platform](file), id = key.slice(0, 8);
  if (value === "off") { await store((e) => { delete e[key]; }); return `extension of ${id} cleared`; }
  const k = /^\d+$/.test(value.trim()) ? Number(value) : 0;
  if (k < 1) throw new Stop(`--extend takes thousand tokens (a whole number above 0) or off, not '${value}'`, 2);
  const tokens = (platform === "claude" && !agent ? tailState(file).tokens : measure(platform, file, agent)?.tokens) ?? 0;
  if (k * 1000 <= tokens) throw new Stop(`refused: ${id} is at ${kilo(tokens)} already; --extend ${k}K must be above that`, 2);
  await store((e) => { e[key] = { k, set: new Date().toISOString() }; });
  return `extension of ${id} set to ${k}K: normal below it, the stop text from it; a compaction ends it; --extend off clears`;
}

// ---- CLI

const HELP = `usage: context_usage [--platform claude|codex|antigravity] [--session ID | --transcript PATH] [--cwd DIR] [--agent ID] [--warn-tokens N] [--json]
       context_usage --active MIN | --state [--hours H] | --extend K|off

A session's context size from its transcript, the PM's pacing band and derived session state.
Context = the prompt of the last main-thread request (input + cache read + cache writes); Codex: input tokens of the last token_count; Antigravity: input + cache read of the last PLANNER_RESPONSE, no window.
  --session     default: the newest transcript of the project; check the printed id
  --cwd         project directory, else its nearest ancestor with transcripts (default: current)
  --transcript  a hook's transcript_path; when that file does not exist its session is looked up in every project
  --agent       native subagent ID of the session: its own transcript
  --warn-tokens verdict threshold (default: config context.warn_k x 1000)
  --active      every session written in the last MIN minutes, largest first
  --state       the PM's session state; the project half is docs_state.py show. Codex and Antigravity: the parent line only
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
  const cutoff = Date.now() / 1000 - minutes * 60, rows = files.filter((f) => mtime(f) >= cutoff).flatMap((f) => { const r = measure(platform, f); return r ? [{ r, f }] : []; });
  if (json) return JSON.stringify(rows.map(({ r }) => r), null, 1);
  const wide = { claude: [5, 16], codex: [5, 16], antigravity: [6, 22] }[platform] as [number, number];
  return rows.sort((a, b) => b.r.tokens - a.r.tokens).map(({ r, f }) => {
    const pct = r.pct === null ? "-" : r.pct.toFixed(1), share = platform === "antigravity" ? pct.padStart(wide[0]) : `${pct.padStart(wide[0])}%`;
    return `${r.session.slice(0, 8)}  ${count(r.tokens).padStart(9)}  ${share}  ${(r.model ?? "?").padEnd(wide[1])}${platform === "claude" ? `  ${label(f)}` : ""}${r.tokens >= warn ? "  WARN" : ""}`;
  }).join("\n");
}

async function run(v: Record<string, any>): Promise<string> {
  const number = (name: string): number | undefined => { if (v[name] === undefined) return undefined; const n = Number(v[name]); if (!v[name].trim() || !Number.isFinite(n)) throw new Stop(`--${name} ${v[name]}: not a number`, 2); return n; };
  if (!PLATFORM_NAMES.includes(v.platform)) throw new Stop(`--platform ${v.platform}: want one of ${PLATFORM_NAMES.join(", ")}`, 2);
  const platform = v.platform as PlatformName, minutes = number("active"), warn = number("warn-tokens") ?? effective(SKILL)["context.warn_k"] * 1000;
  const w: Where & { agent?: string } = { platform, cwd: v.cwd ?? process.cwd(), session: v.session, transcript: v.transcript, hours: number("hours"), agent: v.agent };
  if (v.extend !== undefined) return extend(v.extend, w);
  if (v.state && (platform === "claude" || minutes === undefined)) return (await stateLines(w)).join("\n");
  if (minutes !== undefined) {
    const at = platform === "claude" ? await locate(w) : null, files = at ? transcripts(at.dirs) : await listed[platform as "codex"]();
    if (at && !files.length) throw new Stop(`no transcripts for ${w.cwd} in ${at.dirs.join(", ") || "any config dir"}`);
    return active(platform, files, minutes, warn, v.json);
  }
  const { file, ...r } = await contextReport(w), out = { ...r, compacts: platform === "claude" ? compacts(file) : [], verdict: r.tokens >= warn ? "compact-now" : "ok" };
  if (v.json) return JSON.stringify(out, null, 1);
  return [`session ${r.session}  model ${r.model}  at ${r.at}`, `${size(r)}${r.read_cost_usd === undefined ? "" : `   next request reads ~$${r.read_cost_usd}`}`,
    ...out.compacts.map(([t, trigger, pre, post]) => `  compact ${t} ${trigger}${pre && post ? `: ${count(pre)} -> ${count(post)}` : ""}`), `verdict: ${out.verdict} (warn at ${count(warn)})`].join("\n");
}

/** CLI body: argv after the script -> exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const text = { type: "string" } as const, flag = { type: "boolean", default: false } as const;
  let v: Record<string, any>;
  try {
    v = parseArgs({ args: [...argv], options: { platform: { ...text, default: "claude" }, session: text, cwd: text, active: text, "warn-tokens": text, json: flag, state: flag, hours: text, transcript: text, agent: text, extend: text, help: { ...flag, short: "h" } } }).values;
  } catch (e) { process.stderr.write(`context_usage: ${(e as Error).message}\n`); return 2; }
  if (v.help) { process.stdout.write(HELP); return 0; }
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
