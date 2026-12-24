// SPDX-License-Identifier: MIT
// Derived state of the quota tools, one file per key under <state>/cache/quota-report/v3/: deleting any of it costs time, never correctness.
//   <sha256(source path)[:2]>/<sha256(source path)[:32]>.json   parse of one transcript or rollout with its validation stamps
//   memo/<key>.json                                             result of a pure fit or band function
// No index and no lock. The caller's listing of the sources is the index, so nothing can disagree with it. An entry is derived from its source alone, so the last of two writers is as right as the first; a torn, missing or foreign entry is a miss.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Source } from "../files-under.ts";
import { writeFileAtomic } from "../lockfile.ts";
import { stateRoot } from "../paths.ts";
import { isObj, parseJson, update, type Parsed, type Parser } from "./parse.ts";

// Constants, since a bundle has no source file to hash. tests/test_quota_store.mjs holds the hash of the code each one stands for: raise the number with the code.
export const PARSER_VERSION = 1; // parse.ts, platform/{claude,codex}-usage.ts, brief.ts SENDER_LINE
export const NUMERIC_VERSION = 1; // numeric.ts

export const storeDir = (): string => path.join(stateRoot(), "cache", "quota-report", "v3");
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
export const entryFile = (source: string): string => { const k = sha256(source); return path.join(storeDir(), k.slice(0, 2), `${k.slice(0, 32)}.json`); };
const memoFile = (key: string): string => path.join(storeDir(), "memo", `${key}.json`);

function read(file: string): any {
  try { return parseJson(fs.readFileSync(file, "utf8")); } catch { return undefined; }
}

let refused = false;
/** A result never depends on the store: a refused write says so once and the caller goes on. */
function write(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeFileAtomic(file, JSON.stringify(value));
  } catch (e) {
    if (!refused) process.stderr.write(`quota store not written (${file}): ${(e as Error).message}\n`);
    refused = true;
  }
}

const READS = 64; // entries read at once: bounds open files and the parses held in memory; 87 entries: 0.05 s, one at a time 0.17 s

/** Parse of one listed source: the stored one, extended by the appended bytes, or a new one; written back when it moved. null when the source cannot be read (deleted since the listing). */
async function parsed<T>({ file: source, size, mtime_ns }: Source, parser: Parser<T>): Promise<T | null> {
  const file = entryFile(source), tag = `${parser.name}-${PARSER_VERSION}`, stored = parseJson(await fs.promises.readFile(file, "utf8").catch(() => ""));
  const old = stored?.path === source && stored.parser === tag && isObj(stored.data) ? (stored as Parsed<T>) : null;
  let now: Parsed<T>;
  try { now = update(source, old, size, mtime_ns, parser); } catch (e) { if ((e as NodeJS.ErrnoException).code) return null; throw e; }
  if (now !== old) write(file, { path: source, parser: tag, ...now });
  return now.data;
}

/** The readable sources with their parses, in the order given. */
export async function* parses<T>(sources: readonly Source[], parser: Parser<T>): AsyncGenerator<[file: string, data: T], void> {
  for (let i = 0; i < sources.length; i += READS) {
    const batch = sources.slice(i, i + READS), got = await Promise.all(batch.map((s) => parsed(s, parser)));
    for (const [k, data] of got.entries()) if (data !== null) yield [batch[k]!.file, data];
  }
}

/** Exact text of plain JSON data; undefined when a number JSON cannot hold (NaN, Infinity) sits in it. */
function exact(v: unknown): string | undefined {
  let ok = true;
  const s = JSON.stringify(v, (_, x) => { if (typeof x === "number" && !Number.isFinite(x)) ok = false; return x; });
  return ok ? s : undefined;
}

export const MEMO_KEEP_S = 30 * 86400; // the daily sweep drops a result unused this long; mtime = last use
/** fn with its results kept under name, version and the exact arguments. Sound because fn is a pure function of its arguments and of the code the version stands for. Arguments or results JSON cannot hold run uncached. */
export function memo<A extends unknown[], R>(name: string, version: number, fn: (...args: A) => R): (...args: A) => R {
  return (...args) => {
    const text = exact(args);
    if (text === undefined) return fn(...args);
    const file = memoFile(sha256(`${name}|${version}|${text}`)), hit = read(file);
    if (isObj(hit) && "result" in hit) {
      const now = Date.now() / 1000;
      try { if (now - fs.statSync(file).mtimeMs / 1000 > MEMO_KEEP_S / 4) fs.utimesSync(file, now, now); } catch { } // the stamp only feeds the sweep: renewed once a quarter of the time has passed
      return hit.result as R;
    }
    const result = fn(...args);
    if (exact(result) !== undefined) write(file, { result });
    return result;
  };
}
