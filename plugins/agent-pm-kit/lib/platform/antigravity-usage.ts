// SPDX-License-Identifier: MIT
// Antigravity local SQLite DBs -> calls, metadata and session facts of one conversation, across both homes (T3 Code ACP instances and agy CLI).
// Databases are live in WAL mode: opened read-only with busy_timeout, never immutable=1 (which ignores -wal). Memoised through store.ts#memoOfFile stamped on both <db> and <db>-wal.
// Tokens (gen_metadata f1.f4): f2 = uncached input, f3 = output (reasoning included), f5 = cached input; f6 is a backend enum, never tokens.
// Gemini 4 calls from 2027-01-12T00:00Z with f2 + f5 >= 4,096 carry f2 in cache_write_5m, since the DBs hold no cache-write count.
// Upper bound: follow-ups adding < 2,050 tokens recompute a trailing 2,050-token window at the standard rate (at most 2,050 x 0.25 x input price, ~$0.0015/call on Neon).
import fs from "node:fs";
import path from "node:path";
import { SENDER_LINE } from "../brief.ts";
import { home, t3AntigravityInstances } from "../paths.ts";
import { cost, cut, dollars, type Dollars, type Tokens } from "../quota/parse.ts";
import { PARSER_VERSION, memoOfFile } from "../quota/store.ts";
import { unwrapT3 } from "./antigravity-transcript.ts";
import { codexCost } from "./codex-usage.ts";

const BUSY_MS = 5000; // wait for a lock: Antigravity writes in short WAL transactions
const FIRST_CHARS = 4000; // first-prompt characters kept: the brief's header lines stand at its top; bounds the store entry
const WAL_SIDECAR = ["-wal"] as const;

export const GEMINI4_CACHE_WRITE_FROM = Date.UTC(2027, 0, 12) / 1000;
export const GEMINI4_CACHE_MIN_TOKENS = 4096;
export const GEMINI4_CACHE_WRITE_MULT = 1.25;
const GEMINI4 = /^gemini-4(?:[-.]|$)/;

/** model -> $/MTok in TOKEN_TYPES order; API list price, not a bill; no entry = unpriced. aistudio.google.com/docs/pricing and /docs/caching, read 2026-12-29: Gemini 4 cache writes are 0 in the base table and 1.25 x input in PRICE_CHANGES from 2027-01-12T00:00Z. */
export const ANTIGRAVITY_PRICE: Readonly<Record<string, Readonly<Tokens>>> = {
  "gemini-4-neon": [3, 15, 0.15, 0, 0],
  "gemini-4-hydrogen": [1.5, 7.5, 0.075, 0, 0],
  "gemini-3.8-flash": [0.75, 3.75, 0.075, 0, 0], // introductory, see PRICE_CHANGES
}; // Carbon, Argon not listed: price change 2026-12-01, not used
/** Announced changes: a call keeps the price of its own time. The page names no time zone: UTC. */
const PRICE_CHANGES: readonly { from: number; model: string; price: Readonly<Tokens> }[] = [
  { from: Date.UTC(2027, 0, 1) / 1000, model: "gemini-3.8-flash", price: [1.5, 7.5, 0.15, 0, 0] },
  { from: GEMINI4_CACHE_WRITE_FROM, model: "gemini-4-neon", price: [3, 15, 0.15, 3 * GEMINI4_CACHE_WRITE_MULT, 0] },
  { from: GEMINI4_CACHE_WRITE_FROM, model: "gemini-4-hydrogen", price: [1.5, 7.5, 0.075, 1.5 * GEMINI4_CACHE_WRITE_MULT, 0] },
];
/** The price table in force at a time (epoch s). */
export const antigravityPrices = (t: number): Readonly<Record<string, Readonly<Tokens>>> => ({ ...ANTIGRAVITY_PRICE, ...Object.fromEntries(PRICE_CHANGES.filter((c) => c.from <= t).map((c) => [c.model, c.price])) });

/** Serving-variant model ids -> their parent model (same model enum and pricing). */
const MODEL_ALIAS: Readonly<Record<string, string>> = {
  "gemini-4-neon-d": "gemini-4-neon",
  "gemini-3.8-flash-n": "gemini-3.8-flash",
};
const EFFORT_SUFFIX = /-(low|medium|high|xhigh)$/;

/** Normalize serving-variant model ids to their parent model at read time. */
export const normalizeModel = (model: string | null): string | null => (model ? (MODEL_ALIAS[model] ?? model) : null);

/** Gemini 4 calls from GEMINI4_CACHE_WRITE_FROM with total input >= GEMINI4_CACHE_MIN_TOKENS carry uncached input in cache_write_5m; all others unchanged. */
export function antigravityTokens(model: string | null, tokens: Tokens, t: number): Tokens {
  const norm = normalizeModel(model),
    [input, output, cached, w5m, w1h] = tokens;
  if (t >= GEMINI4_CACHE_WRITE_FROM && norm !== null && GEMINI4.test(norm) && input + cached >= GEMINI4_CACHE_MIN_TOKENS) {
    return [0, output, cached, w5m + input, w1h];
  }
  return tokens;
}

/** $ of one Antigravity model call at time t: Gemini list price, else Claude price (effort suffixes do not matter), else Codex rate (with effort suffix stripped if needed); null = unpriced. */
export function antigravityCost(model: string | null, tokens: Tokens, t: number): Dollars | null {
  const norm = normalizeModel(model);
  if (!norm) return null;
  const price = antigravityPrices(t)[norm];
  if (price) return dollars(tokens.reduce((s, n, i) => s + n * price[i]!, 0) / 1e6);
  return cost(norm, tokens) ?? codexCost(norm, tokens) ?? (EFFORT_SUFFIX.test(norm) ? codexCost(norm.replace(EFFORT_SUFFIX, ""), tokens) : null);
}

// ---- protobuf wire reader

type Field = { field: number; wt: number; val?: bigint; buf?: Buffer };

function decodeVarint(buf: Buffer, off: number): [bigint, number] {
  let val = 0n,
    shift = 0n;
  while (off < buf.length) {
    const b = buf[off++]!;
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [val, off];
    shift += 7n;
    if (shift > 70n) throw new Error("varint overflow");
  }
  throw new Error("truncated varint");
}

function parseFields(buf: Buffer): Field[] {
  const out: Field[] = [];
  let off = 0;
  while (off < buf.length) {
    const [tag, n1] = decodeVarint(buf, off);
    off = n1;
    const field = Number(tag >> 3n),
      wt = Number(tag & 7n);
    if (wt === 0) {
      const [val, n2] = decodeVarint(buf, off);
      off = n2;
      out.push({ field, wt, val });
    } else if (wt === 1) {
      if (off + 8 > buf.length) throw new Error("truncated64");
      out.push({ field, wt, buf: buf.subarray(off, off + 8) });
      off += 8;
    } else if (wt === 2) {
      const [len, n2] = decodeVarint(buf, off);
      off = n2;
      const n = Number(len);
      if (n < 0 || off + n > buf.length) throw new Error("truncated");
      out.push({ field, wt, buf: buf.subarray(off, off + n) });
      off += n;
    } else if (wt === 5) {
      if (off + 4 > buf.length) throw new Error("truncated32");
      out.push({ field, wt, buf: buf.subarray(off, off + 4) });
      off += 4;
    } else throw new Error(`bad wire type ${wt}`);
  }
  return out;
}

const toBuf = (blob: Uint8Array): Buffer => Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
const firstBuf = (fields: readonly Field[], n: number): Buffer | undefined => fields.find((f) => f.field === n && f.wt === 2)?.buf;
const firstVarint = (fields: readonly Field[], n: number): bigint | undefined => fields.find((f) => f.field === n && f.wt === 0)?.val;

function protoTs(buf: Buffer | undefined): number | null {
  if (!buf) return null;
  const sec = firstVarint(parseFields(buf), 1);
  return sec !== undefined && sec > 1_000_000_000n && sec < 4_000_000_000n ? Number(sec) : null;
}

function stepTs(blob: Uint8Array | null | undefined): number | null {
  if (!blob) return null;
  try {
    return protoTs(firstBuf(parseFields(toBuf(blob)), 1));
  } catch {
    return null;
  }
}

function tmbInfo(blob: Uint8Array | null | undefined): { start: number | null; uri: string } {
  if (!blob) return { start: null, uri: "" };
  try {
    const top = parseFields(toBuf(blob)),
      f1 = firstBuf(top, 1),
      uri = (f1 && firstBuf(parseFields(f1), 1)?.toString("utf8")) || firstBuf(top, 7)?.toString("utf8") || "";
    return { start: protoTs(firstBuf(top, 2)), uri };
  } catch {
    return { start: null, uri: "" };
  }
}

function firstUserText(payload: Uint8Array | null | undefined, format: number | null | undefined): string {
  if (!payload) return "";
  const buf = toBuf(payload);
  if (format === 1) return buf.toString("utf8");
  try {
    const f19 = firstBuf(parseFields(buf), 19);
    if (!f19) return "";
    const m19 = parseFields(f19),
      f2 = firstBuf(m19, 2);
    if (f2?.length) return f2.toString("utf8");
    const f3 = firstBuf(m19, 3);
    return (f3 && firstBuf(parseFields(f3), 1)?.toString("utf8")) || "";
  } catch {
    return "";
  }
}

function decodeGenMeta(blob: Uint8Array | null | undefined): { model: string | null; tokens: Tokens; stepIdx: number | null } | null {
  if (!blob) return null;
  try {
    const top = parseFields(toBuf(blob)),
      f1 = firstBuf(top, 1);
    if (!f1) return null;
    const m1 = parseFields(f1),
      f4 = firstBuf(m1, 4);
    if (!f4) return null;
    const u = parseFields(f4),
      num = (k: number): number => Number(firstVarint(u, k) ?? 0n);
    // Field 2 holds step indices (packed varints in proto3, wt=2; or unpacked wt=0); first entry is the planner step index.
    const f2b = firstBuf(top, 2),
      f2v = firstVarint(top, 2);
    const stepIdx = f2b?.length ? Number(decodeVarint(f2b, 0)[0]) : f2v !== undefined ? Number(f2v) : null;
    return { model: normalizeModel(firstBuf(m1, 19)?.toString("utf8") ?? null), tokens: [num(2), num(3), num(5), 0, 0], stepIdx };
  } catch {
    return null;
  }
}

function uriToPath(uri: string): { cwd: string; project: string } {
  let p = uri.trim();
  if (!p) return { cwd: "", project: "" };
  if (/^file:\/\//i.test(p)) {
    p = p.replace(/^file:\/\//i, "");
    try {
      p = decodeURIComponent(p);
    } catch {}
    p = p.replace(/^\/([a-zA-Z]:)/, "$1");
  }
  const project =
    p
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ?? "";
  return { cwd: p, project };
}

function firstWorkspaceUri(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && typeof parsed[0] === "string") return parsed[0];
  } catch {}
  return /^file:\/\//i.test(raw) ? raw : "";
}

// ---- sqlite runtime & homes

type Sqlite = typeof import("node:sqlite");
const sqliteOf = (): Sqlite | undefined => process.getBuiltinModule?.("node:sqlite") as Sqlite | undefined; // getBuiltinModule itself: 22.3
const noSqlite = (): string => `Antigravity usage not read: needs Node 22.13+ or bun with node:sqlite, this is ${process.versions.bun ? `bun ${process.versions.bun}` : `Node ${process.versions.node}`}`;

/** Both Antigravity homes that hold conversations/*.db and conversation_summaries.db: T3 Code ACP instances, then the CLI home. */
export const antigravityUsageRoots = (): string[] => [...t3AntigravityInstances().map((i) => path.join(i.dir, "antigravity-acp")), path.join(home(), ".gemini", "antigravity-cli")];

export type AntigravityDb = { id: string; file: string; root: string; mtime: number };

function dbMtime(file: string): number {
  const s = fs.statSync(file, { throwIfNoEntry: false });
  if (!s?.isFile()) return 0;
  const w = fs.statSync(`${file}-wal`, { throwIfNoEntry: false });
  return Math.max(s.mtimeMs, w?.mtimeMs ?? 0) / 1000;
}

/** Conversation DBs across roots, deduplicated by conversation id (filename stem), keeping the copy with the newer effective mtime (max of .db and .db-wal). Sorted by id. */
export function antigravityDbs(roots: readonly string[] = antigravityUsageRoots()): AntigravityDb[] {
  const byId = new Map<string, AntigravityDb>();
  for (const root of roots) {
    const dir = path.join(root, "conversations");
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".db")) continue;
      const id = e.name.slice(0, -3),
        file = path.join(dir, e.name),
        mtime = dbMtime(file),
        prev = byId.get(id);
      if (!prev || mtime > prev.mtime) byId.set(id, { id, file, root, mtime });
    }
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Conversation DB for one conversation id across roots; null when absent. */
export const findAntigravityDb = (id: string, roots: readonly string[] = antigravityUsageRoots()): string | null => antigravityDbs(roots).find((d) => d.id === id)?.file ?? null;

/** Why Antigravity databases on this host cannot be read by this runtime; null = they can, or there are none. Opens nothing. */
export const unreadReason = (roots: readonly string[] = antigravityUsageRoots()): string | null => (!sqliteOf() && antigravityDbs(roots).length > 0 ? noSqlite() : null);

// ---- readers (memoised through store.ts#memoOfFile with -wal stamp)

export type AntigravityCall = { t: number; model: string | null; tokens: Tokens; untimed?: boolean };
export type AntigravityConv = { id: string; start: number | null; project: string; cwd: string; first: string; sender: string; calls: AntigravityCall[] };
export type AntigravitySummary = { title: string; project: string; cwd: string; parent: string | null; subagent: boolean };

function readSummariesRaw(file: string): Record<string, AntigravitySummary> | undefined {
  const sqlite = sqliteOf();
  if (!sqlite) return undefined;
  let db: InstanceType<Sqlite["DatabaseSync"]> | undefined;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${BUSY_MS}`);
    const out: Record<string, AntigravitySummary> = {};
    for (const r of db.prepare("select * from conversation_summaries").all() as Record<string, any>[]) {
      const id = typeof r.conversation_id === "string" ? r.conversation_id : "";
      if (!id) continue;
      const { cwd, project } = uriToPath(firstWorkspaceUri(r.workspace_uris));
      const parent = typeof r.parent_conversation_id === "string" && r.parent_conversation_id ? r.parent_conversation_id : null;
      const subagent = Boolean(parent || r.non_top_level || Number(r.nesting_depth) > 0);
      out[id] = { title: String(r.title || r.preview || ""), project, cwd, parent, subagent };
    }
    return out;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** conversation_summaries.db -> {convId: summary}, memoised on .db + -wal; undefined when unreadable. */
export const readAntigravitySummaries = memoOfFile("antigravity-summaries", PARSER_VERSION, readSummariesRaw, WAL_SIDECAR);

function readConvRaw(file: string): AntigravityConv | undefined {
  const sqlite = sqliteOf();
  if (!sqlite) return undefined;
  let db: InstanceType<Sqlite["DatabaseSync"]> | undefined;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${BUSY_MS}`);
    let tmb: { data?: Uint8Array } | undefined;
    try {
      tmb = db.prepare("select data from trajectory_metadata_blob limit 1").get() as { data?: Uint8Array } | undefined;
    } catch {}
    const { start: tmbStart, uri } = tmbInfo(tmb?.data),
      { cwd, project } = uriToPath(uri);
    const stepTimes = new Map<number, number>();
    let minStepTs: number | null = null;
    try {
      for (const s of db.prepare("select idx, metadata from steps where metadata is not null").all() as { idx: number; metadata: Uint8Array }[]) {
        const ts = stepTs(s.metadata);
        if (ts !== null) {
          stepTimes.set(s.idx, ts);
          if (minStepTs === null || ts < minStepTs) minStepTs = ts;
        }
      }
    } catch {}
    let rawFirst = "";
    try {
      const u = db.prepare("select step_payload, step_format from steps where step_type = 14 order by idx limit 1").get() as { step_payload?: Uint8Array; step_format?: number } | undefined;
      rawFirst = firstUserText(u?.step_payload, u?.step_format);
    } catch {}
    const unwrapped = unwrapT3(rawFirst),
      m = SENDER_LINE.exec(unwrapped),
      sender = m?.[1] ?? "",
      first = cut(m ? unwrapped.slice(m[0].length).trimStart() : unwrapped, FIRST_CHARS);
    const start = tmbStart ?? minStepTs,
      fallbackTime = start ?? Math.floor(dbMtime(file));
    const calls: AntigravityCall[] = [];
    let prevTime: number | null = null;
    for (const r of db.prepare("select idx, data from gen_metadata order by idx").all() as { idx: number; data: Uint8Array }[]) {
      const d = decodeGenMeta(r.data);
      if (!d) continue;
      const stepT = d.stepIdx !== null ? stepTimes.get(d.stepIdx) : undefined,
        t: number = stepT ?? prevTime ?? fallbackTime;
      prevTime = t;
      calls.push({ t, model: d.model, tokens: antigravityTokens(d.model, d.tokens, t), ...(stepT === undefined ? { untimed: true } : {}) });
    }
    return { id: path.basename(file, ".db"), start, project, cwd, first, sender, calls };
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/** One conversations/<uuid>.db -> calls + metadata, memoised on .db + -wal; undefined when unreadable. */
export const readAntigravityConv = memoOfFile("antigravity-conv", PARSER_VERSION, readConvRaw, WAL_SIDECAR);
