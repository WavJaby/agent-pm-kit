// SPDX-License-Identifier: MIT
// Claude prices and families, small readers, and the reuse / extend / re-parse rule every parser of an append-only *.jsonl shares (update). The parsers know a platform's format: lib/platform/{claude,codex}-usage.ts.
import { createHash } from "node:crypto";
import fs from "node:fs";

// $/MTok of each family's current versions: input, output, cache read (claude-api skill table). Cache write: 5-minute TTL 1.25x input, 1-hour TTL 2x input (skill shared/cost-optimization.md + per-model price lines, e.g. Opus 5.5 $5 / $8).
// Claude Code writes almost all main/child cache at the 1-hour TTL, so pricing every write at 1.25x under-counts cold starts.
// Sonnet 5.5 = $2 / $10, cache read $0.10. Haiku 5.5 is tiered on prompt size: $0.10 / $0.50 up to 100K prompt tokens, $0.50 / $2.50 above (skill models.md); the table gives no cache-read price for Haiku, 0.01 = 0.1x input, scaled with the tier.
type Rates = readonly [input: number, output: number, cacheRead: number];
export const PRICE: Readonly<Record<string, Rates>> = { fable: [8, 40, 0.2], opus: [4, 20, 0.2], sonnet: [2, 10, 0.1], haiku: [0.1, 0.5, 0.01] };
/** Versions whose list price is not their family's current one (platform.claude.com/docs/en/about-claude/pricing, read 2026-12-26). */
export const VERSION_PRICE: Readonly<Record<string, Rates>> = { "opus-5": [5, 25, 0.5], "opus-4-8": [5, 25, 0.5], "fable-5": [10, 50, 1], "fable-5-1": [10, 50, 0.25], "sonnet-5": [2, 10, 0.2] };
/** family -> [prompt-token threshold, multiplier on every component above it]; prompt = input + cache read + cache writes of one request. */
const PRICE_TIER: Readonly<Record<string, readonly [number, number]>> = { haiku: [100_000, 5] };
export const CACHE_WRITE_5M_MULT = 1.25;
export const CACHE_WRITE_1H_MULT = 2;

export const TOKEN_TYPES = ["input", "output", "cache_read", "cache_write_5m", "cache_write_1h"] as const;
export type Tokens = [input: number, output: number, cacheRead: number, cacheWrite5m: number, cacheWrite1h: number];

export const FAMILIES: readonly string[] = Object.keys(PRICE);
/** Model id -> its priced family, by substring (claude-opus-5-5 -> opus); null = none. */
export const family = (model: unknown): string | null => {
  const m = String(model ?? "").toLowerCase();
  return FAMILIES.find((f) => m.includes(f)) ?? null;
};

const OFFERED_VENDORS = ["claude", "gpt", "gemini"]; // vendor tokens dropped from an offered id's family; the family list itself comes from the platforms, never from a table here
/** family(), else a family for any other id by rule: split on - and ., drop vendor and numeric tokens, join the rest (gpt-6.2-sol -> sol, claude-mythos-5-2 -> mythos); no token left -> null. Such an id has no price. */
export const offeredFamily = (model: string | null): string | null =>
  family(model) ??
  ((model ?? "")
    .toLowerCase()
    .split(/[-.]/)
    .filter((t) => t && !/^\d+$/.test(t) && !OFFERED_VENDORS.includes(t))
    .join("-") ||
    null);

declare const STANDARD: unique symbol;
/** $ at the model's standard rate, no long-prompt tier: the only $ a quota weight (%/$) is fitted on or multiplied with, since the quota does not follow the tier. Never shown as cost. A plain number (money) does not fit where one is asked for. */
export type QuotaUsd = number & { readonly [STANDARD]: true };
/** Both $ of one response. usd = money: its list price, long-prompt tier included. */
export type Dollars = { usd: number; quotaUsd: QuotaUsd };
/** Standard-rate $ of a response and its tier's multiple of it. */
export const dollars = (standard: number, listed: number = standard): Dollars => ({ usd: listed, quotaUsd: standard as QuotaUsd });
/** % of a quota window that $ take at a weight: the one product of the two. */
export const pctOf = (quotaUsd: QuotaUsd, weight: number): number => quotaUsd * weight;
export const addQuota = (a: QuotaUsd | undefined, b: QuotaUsd): QuotaUsd => ((a ?? 0) + b) as QuotaUsd;

const VERSION = /(?:fable|opus|sonnet|haiku)-\d+(?:[-.]\d{1,2})?(?!\d)/; // a longer number is a date: claude-opus-5-20260815 -> opus-5
/** Rates of a model id: its version's own, else its family's current ones; null = no priced family. A bare family name reads as the current price. */
export function ratesOf(model: string | null): Rates | null {
  const id = String(model ?? "").toLowerCase(),
    version = VERSION.exec(id)?.[0].replace(".", "-") ?? "";
  return VERSION_PRICE[version] ?? PRICE[family(id) ?? ""] ?? null;
}

/** $ of one request of a Claude model (id, or family alone); null = no priced family. */
export function cost(model: string | null, [input, output, read, w5m, w1h]: Tokens): Dollars | null {
  const rates = ratesOf(model);
  if (!rates) return null;
  const [i, o, cr] = rates,
    [limit, mult] = PRICE_TIER[family(model)!] ?? [Infinity, 1],
    standard = input * i + output * o + read * cr + w5m * i * CACHE_WRITE_5M_MULT + w1h * i * CACHE_WRITE_1H_MULT;
  return dollars(standard / 1e6, ((input + read + w5m + w1h > limit ? mult : 1) * standard) / 1e6);
}

export const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseJson(line: string): any {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** ISO time with zone -> epoch s, microseconds kept; null when it is none. */
export function epoch(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = /^(.*?T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(s),
    ms = m ? Date.parse(m[1]! + m[3]!) : NaN;
  return Number.isNaN(ms) ? null : (ms * 1000 + Number((m![2] ?? "").slice(0, 6).padEnd(6, "0"))) / 1e6;
}

/** First n characters, never half a surrogate pair. */
export const cut = (s: string, n: number): string => (s.length <= n ? s : [...s.slice(0, 2 * n)].slice(0, n).join(""));

// ---- incremental parse

const CHUNK = 8 << 20; // bytes read per step (bounds memory; not a tuning result)
const EDGE = 4096; // bytes fingerprinted at the head and before the consumed offset: an appended file keeps its entry, a rewritten one is parsed from byte 0

/** What one kind of source is parsed into. empty() = the content of a file with no line; line() folds one line in. The content is plain JSON data: it is stored. */
export interface Parser<T> {
  name: string;
  empty(): T;
  line(line: string, into: T): void;
}
/** Validation stamps of a parsed prefix: source size and mtime at the parse, off = end of the last complete line consumed, sha256 of the EDGE bytes at the head and before off. mtime_ns is text: past 2^53. */
export type Stamps = { size: number; mtime_ns: string; off: number; head: string; tail: string };
export type Parsed<T> = Stamps & { data: T };

const sha = (fd: number, a: number, b: number): string => {
  const buf = Buffer.alloc(b - a);
  return createHash("sha256")
    .update(buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, a)))
    .digest("hex");
};

/** Source of `size` bytes and mtime_ns, old = its earlier parse or null -> the parse that holds now; `old` itself when nothing moved.
 *  Grown, mtime not moved back, both fingerprints still match: only the appended bytes are read (old.data is extended in place). Anything else: parsed from byte 0.
 *  A trailing partial line is not consumed: off stays before it, so it is read again next time. */
export function update<T>(file: string, old: Parsed<T> | null, size: number, mtime_ns: string, parser: Parser<T>): Parsed<T> {
  if (old && old.size === size && old.mtime_ns === mtime_ns) return old;
  const fd = fs.openSync(file, "r");
  try {
    const edges = (off: number): [string, string] => [sha(fd, 0, Math.min(EDGE, off)), sha(fd, Math.max(0, off - EDGE), off)];
    let off = 0,
      data = parser.empty();
    if (old && BigInt(mtime_ns) >= BigInt(old.mtime_ns) && size > old.off) {
      const [head, tail] = edges(old.off);
      if (head === old.head && tail === old.tail) ({ off, data } = old);
    }
    let carry: Buffer[] = [];
    for (let pos = off; pos < size; ) {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, size - pos)),
        n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      pos += n;
      const got = buf.subarray(0, n),
        end = got.lastIndexOf(10) + 1;
      if (!end) {
        carry.push(got);
        continue;
      } // one line longer than CHUNK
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
