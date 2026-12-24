// SPDX-License-Identifier: MIT
// Claude transcript -> usage records, titles, first prompt, delegation evidence; prices; and the reuse / extend / re-parse rule every parser of an append-only *.jsonl shares (update).
// store.ts PARSER_VERSION stands for parse*.ts in a store entry; tests/test_quota_store.mjs fails when one moves without the other.
import { createHash } from "node:crypto";
import fs from "node:fs";

// $/MTok: input, output, cache read (claude-api skill table). Cache write: 5-minute TTL 1.25x input, 1-hour TTL 2x input (skill shared/cost-optimization.md + per-model price lines, e.g. Opus 5.5 $5 / $8).
// Claude Code writes almost all main/child cache at the 1-hour TTL, so pricing every write at 1.25x under-counts cold starts.
// Sonnet 5.5 = $2 / $10, cache read $0.10. Haiku 5.5 is tiered on prompt size: $0.10 / $0.50 up to 100K prompt tokens, $0.50 / $2.50 above (skill models.md); the table gives no cache-read price for Haiku, 0.01 = 0.1x input, scaled with the tier.
export const PRICE: Readonly<Record<string, readonly [input: number, output: number, cacheRead: number]>> = { fable: [8, 40, 0.2], opus: [4, 20, 0.2], sonnet: [2, 10, 0.1], haiku: [0.1, 0.5, 0.01] };
/** family -> [prompt-token threshold, multiplier on every component above it]; prompt = input + cache read + cache writes of one request. */
const PRICE_TIER: Readonly<Record<string, readonly [number, number]>> = { haiku: [100_000, 5] };
export const CACHE_WRITE_5M_MULT = 1.25;
export const CACHE_WRITE_1H_MULT = 2;

export const TOKEN_TYPES = ["input", "output", "cache_read", "cache_write_5m", "cache_write_1h"] as const;
export type Tokens = [input: number, output: number, cacheRead: number, cacheWrite5m: number, cacheWrite1h: number];

export const FAMILIES: readonly string[] = Object.keys(PRICE);
/** Model id -> its priced family, by substring (claude-opus-5-5 -> opus); null = none. */
export const family = (model: unknown): string | null => { const m = String(model ?? "").toLowerCase(); return FAMILIES.find((f) => m.includes(f)) ?? null; };

const OFFERED_VENDORS = ["claude", "gpt", "gemini"]; // vendor tokens dropped from an offered id's family; the family list itself comes from the platforms, never from a table here
/** family(), else a family for any other id by rule: split on - and ., drop vendor and numeric tokens, join the rest (gpt-6.2-sol -> sol, claude-mythos-5-2 -> mythos); no token left -> null. Such an id has no price. */
export const offeredFamily = (model: string | null): string | null =>
  family(model) ?? ((model ?? "").toLowerCase().split(/[-.]/).filter((t) => t && !/^\d+$/.test(t) && !OFFERED_VENDORS.includes(t)).join("-") || null);

/** $ of one request of a priced family. */
export function cost(fam: string, [input, output, read, w5m, w1h]: Tokens): number {
  const [i, o, cr] = PRICE[fam]!, [limit, mult] = PRICE_TIER[fam] ?? [Infinity, 1];
  const k = input + read + w5m + w1h > limit ? mult : 1;
  return (k * (input * i + output * o + read * cr + w5m * i * CACHE_WRITE_5M_MULT + w1h * i * CACHE_WRITE_1H_MULT)) / 1e6;
}

export const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseJson(line: string): any {
  try { return JSON.parse(line); } catch { return undefined; }
}

/** ISO time with zone -> epoch s, microseconds kept; null when it is none. */
export function epoch(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = /^(.*?T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(s), ms = m ? Date.parse(m[1]! + m[3]!) : NaN;
  return Number.isNaN(ms) ? null : (ms * 1000 + Number((m![2] ?? "").slice(0, 6).padEnd(6, "0"))) / 1e6;
}

/** First n characters, never half a surrogate pair. */
export const cut = (s: string, n: number): string => (s.length <= n ? s : [...s.slice(0, 2 * n)].slice(0, n).join(""));

// ---- incremental parse

const CHUNK = 8 << 20; // bytes read per step (bounds memory; not a tuning result)
const EDGE = 4096; // bytes fingerprinted at the head and before the consumed offset: an appended file keeps its entry, a rewritten one is parsed from byte 0

/** What one kind of source is parsed into. empty() = the content of a file with no line; line() folds one line in. The content is plain JSON data: it is stored. */
export interface Parser<T> { name: string; empty(): T; line(line: string, into: T): void }
/** Validation stamps of a parsed prefix: source size and mtime at the parse, off = end of the last complete line consumed, sha256 of the EDGE bytes at the head and before off. mtime_ns is text: past 2^53. */
export type Stamps = { size: number; mtime_ns: string; off: number; head: string; tail: string };
export type Parsed<T> = Stamps & { data: T };

const sha = (fd: number, a: number, b: number): string => {
  const buf = Buffer.alloc(b - a);
  return createHash("sha256").update(buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, a))).digest("hex");
};

/** Source of `size` bytes and mtime_ns, old = its earlier parse or null -> the parse that holds now; `old` itself when nothing moved.
 *  Grown, mtime not moved back, both fingerprints still match: only the appended bytes are read (old.data is extended in place). Anything else: parsed from byte 0.
 *  A trailing partial line is not consumed: off stays before it, so it is read again next time. */
export function update<T>(file: string, old: Parsed<T> | null, size: number, mtime_ns: string, parser: Parser<T>): Parsed<T> {
  if (old && old.size === size && old.mtime_ns === mtime_ns) return old;
  const fd = fs.openSync(file, "r");
  try {
    const edges = (off: number): [string, string] => [sha(fd, 0, Math.min(EDGE, off)), sha(fd, Math.max(0, off - EDGE), off)];
    let off = 0, data = parser.empty();
    if (old && BigInt(mtime_ns) >= BigInt(old.mtime_ns) && size > old.off) {
      const [head, tail] = edges(old.off);
      if (head === old.head && tail === old.tail) ({ off, data } = old);
    }
    let carry: Buffer[] = [];
    for (let pos = off; pos < size;) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - pos)), n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      pos += n;
      const got = buf.subarray(0, n), end = got.lastIndexOf(10) + 1;
      if (!end) { carry.push(got); continue; } // one line longer than CHUNK
      const whole = Buffer.concat([...carry, got.subarray(0, end)]);
      const lines = whole.toString("utf8").split("\n");
      lines.pop(); // "" after the last newline
      for (const l of lines) parser.line(l, data);
      off += whole.length;
      carry = [got.subarray(end)];
    }
    const [head, tail] = edges(off);
    return { size, mtime_ns, off, head, tail, data };
  } finally {
    fs.closeSync(fd);
  }
}

// ---- Claude transcript

/** One request: message id and requestId (a resumed transcript repeats messages: the reader drops repeats), epoch s, family, tokens. */
export type TranscriptRecord = [id: string | null, request: string | null, t: number, fam: string, tokens: Tokens];
/** uses: tool_use id -> delegate_task brief; results: tool_use id -> child thread id; prompt = the first prompt's first 90 characters, first = all of it. */
export type Transcript = { custom_title: string | null; summary: string | null; prompt: string | null; first: string | null; uses: Record<string, string>; results: Record<string, string>; recs: TranscriptRecord[] };

const PROMPT_CHARS = 90;
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const joined = (c: unknown, keep: (x: Record<string, any>) => boolean): string => (Array.isArray(c) ? c.filter((x) => isObj(x) && keep(x)).map((x) => x.text ?? "").join(" ") : typeof c === "string" ? c : "");

/** A delegate_task tool_use (input.task) and its tool_result (childThreadId), joined by tool_use id. */
function delegation(d: any, into: Transcript): void {
  const content = d?.message?.content;
  for (const b of Array.isArray(content) ? content : []) {
    if (b?.type === "tool_use" && String(b.name ?? "").includes("delegate_task")) {
      const task = text(b.input?.task);
      if (task && b.id) into.uses[b.id] = task;
    } else if (b?.type === "tool_result" && b.tool_use_id) {
      const child = /"childThreadId":\s*"([^"]+)"/.exec(joined(b.content, () => true));
      if (child) into.results[b.tool_use_id] = child[1]!;
    }
  }
}

export const transcriptParser: Parser<Transcript> = {
  name: "transcript",
  empty: () => ({ custom_title: null, summary: null, prompt: null, first: null, uses: {}, results: {}, recs: [] }),
  line(line, into) {
    const usage = line.includes('"usage"'), child = line.includes("delegate_task") || line.includes("childThreadId");
    const named = !usage && (line.includes('"customTitle"') || line.includes('"summary"') || (into.prompt === null && line.includes('"type":"user"')));
    if (!usage && !child && !named) return; // most bytes of a transcript: never parsed
    const d = parseJson(line);
    if (!isObj(d)) return;
    if (child) delegation(d, into);
    if (named) {
      if (text(d.customTitle)) into.custom_title = text(d.customTitle);
      else if (d.type === "summary") into.summary = text(d.summary) || into.summary;
      else if (d.type === "user" && into.prompt === null && !d.isMeta && isObj(d.message)) {
        const t = joined(d.message.content, (x) => x.type === "text").trim();
        if (t && !t.startsWith("<")) { into.prompt = cut(t, PROMPT_CHARS); into.first = t; }
      }
    }
    if (!usage) return;
    const msg = d.message, u = isObj(msg) ? msg.usage : null, fam = isObj(msg) ? family(msg.model) : null, t = epoch(d.timestamp);
    if (!isObj(u) || !Object.keys(u).length || fam === null || t === null) return;
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    into.recs.push([msg.id ?? null, d.requestId ?? null, t, fam, [u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, (u.cache_creation_input_tokens ?? 0) - w1h, w1h]]);
  },
};
