// SPDX-License-Identifier: MIT
// Under <state>/cache/quota-report/v3/, one file per key. Derived, so deleting it costs time, never correctness: all but kept/.
//   <sha256(source path)[:2]>/<sha256(source path)[:32]>.json   parse of one transcript or rollout with its validation stamps
//   kept/<sha256(source path)[:32]>.json                        the parse of a source its platform deleted (sweep moves it here): the only copy of that usage, never re-parsed; a source restored in part and deleted again replaces it
//   memo/<key>.json                                             result of a pure fit or band function, or of the analysis of one transcript
// No lock. The caller's listing is the index of live sources; kept/ is the index of gone ones, read whole by keptParses. An entry is derived from its source alone, so the last of two writers is as right as the first; a torn, missing or foreign entry is a miss.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Source } from "../files-under.ts";
import { writeFileAtomic } from "../lockfile.ts";
import { stateRoot } from "../paths.ts";
import { isObj, parseJson, update, type Parsed, type Parser } from "./parse.ts";

// Constants, since a bundle has no source file to hash. tests/test_quota_store.mjs holds the hash of the code each one stands for: raise the number with the code.
export const PARSER_VERSION = 7; // parse.ts, platform/{claude,codex,antigravity}-usage.ts, brief.ts SENDER_LINE
export const NUMERIC_VERSION = 2; // numeric.ts
export const TRANSCRIPT_VERSION = 4; // dispatch-cost.ts, platform/{claude,codex,antigravity}-responses.ts, brief.ts, parse.ts

export const storeDir = (): string => path.join(stateRoot(), "cache", "quota-report", "v3");
const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");
export const entryFile = (source: string): string => {
  const k = sha256(source);
  return path.join(storeDir(), k.slice(0, 2), `${k.slice(0, 32)}.json`);
};
const memoFile = (key: string): string => path.join(storeDir(), "memo", `${key}.json`);

function read(file: string): any {
  try {
    return parseJson(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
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
  const file = entryFile(source),
    tag = `${parser.name}-${PARSER_VERSION}`,
    stored = parseJson(await fs.promises.readFile(file, "utf8").catch(() => ""));
  const old = stored?.path === source && stored.parser === tag && isObj(stored.data) ? (stored as Parsed<T>) : null;
  let now: Parsed<T>;
  try {
    now = update(source, old, size, mtime_ns, parser);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code) return null;
    throw e;
  }
  if (now !== old) write(file, { path: source, parser: tag, ...now });
  return now.data;
}

/** The readable sources with their parses, in the order given. */
export async function* parses<T>(sources: readonly Source[], parser: Parser<T>): AsyncGenerator<[file: string, data: T], void> {
  for (let i = 0; i < sources.length; i += READS) {
    const batch = sources.slice(i, i + READS),
      got = await Promise.all(batch.map((s) => parsed(s, parser)));
    for (const [k, data] of got.entries()) if (data !== null) yield [batch[k]!.file, data];
  }
}

/** Exact text of plain JSON data; undefined when a number JSON cannot hold (NaN, Infinity) sits in it. */
function exact(v: unknown): string | undefined {
  let ok = true;
  const s = JSON.stringify(v, (_, x) => {
    if (typeof x === "number" && !Number.isFinite(x)) ok = false;
    return x;
  });
  return ok ? s : undefined;
}

export const MEMO_KEEP_S = 30 * 86400; // the daily sweep drops a result unused this long; mtime = last use
/** fn with its results kept under name, version and the exact arguments. Sound because fn is a pure function of its arguments and of the code the version stands for. Arguments or results JSON cannot hold run uncached. */
export function memo<A extends unknown[], R>(name: string, version: number, fn: (...args: A) => R): (...args: A) => R {
  return (...args) => {
    const text = exact(args);
    if (text === undefined) return fn(...args);
    const file = memoFile(sha256(`${name}|${version}|${text}`)),
      hit = read(file);
    if (isObj(hit) && "result" in hit) {
      const now = Date.now() / 1000;
      try {
        if (now - fs.statSync(file).mtimeMs / 1000 > MEMO_KEEP_S / 4) fs.utimesSync(file, now, now);
      } catch {} // the stamp only feeds the sweep: renewed once a quarter of the time has passed
      return hit.result as R;
    }
    const result = fn(...args);
    if (exact(result) !== undefined) write(file, { result });
    return result;
  };
}

/** memo of a function of one file's content and args. Size and mtime name the content, as for the parses; sidecars (suffixes such as "-wal") join the stamp so WAL writes invalidate the entry even when the main file's stat does not move. A file that is gone runs uncached. */
export function memoOfFile<A extends unknown[], R>(name: string, version: number, fn: (file: string, ...args: A) => R, sidecars: readonly string[] = []): (file: string, ...args: A) => R {
  const kept = memo(name, version, (file: string, _stamp: string, ...args: A) => fn(file, ...args));
  return (file, ...args) => {
    const s = fs.statSync(file, { bigint: true, throwIfNoEntry: false }); // before the read: a line appended meanwhile leaves a result under a stamp no later run asks for
    if (!s) return fn(file, ...args);
    const parts = [`${s.size}:${s.mtimeNs}`];
    for (const suf of sidecars) {
      const w = fs.statSync(file + suf, { bigint: true, throwIfNoEntry: false });
      parts.push(w ? `${w.size}:${w.mtimeNs}` : "");
    }
    return kept(file, parts.join("|"), ...args);
  };
}

export const SWEEP_EVERY_S = 86400;
const HEAD_BYTES = 8192; // holds the path and mtime_ns, an entry's first fields; the parse behind them can be megabytes
/** Source path and mtime_ns of an entry, from its head; null when the head is not one of ours (torn, foreign). */
function stampOf(file: string): { source: string; mtime_ns: string } | null {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(HEAD_BYTES),
      text = head.toString("utf8", 0, fs.readSync(fd, head, 0, HEAD_BYTES, 0)),
      m = /^\{"path":("(?:[^"\\]|\\.)*")/.exec(text),
      t = /"mtime_ns":"(\d+)"/.exec(text);
    if (!m || !t) return null;
    try {
      return { source: JSON.parse(m[1]!) as string, mtime_ns: t[1]! };
    } catch {
      return null;
    }
  } finally {
    fs.closeSync(fd);
  }
}
const names = (dir: string, wanted: RegExp): string[] => {
  try {
    return fs.readdirSync(dir).filter((n) => wanted.test(n));
  } catch {
    return []; // no store yet
  }
};

export const keptDir = (): string => path.join(storeDir(), "kept");
/** Parses of the sources sweep moved to kept/: [source, data] in file-name order, for each whose mtime is at or after since and whose data accept takes. The head gives the mtime, so an old file is never read whole. Torn or foreign files are left out. */
export function* keptParses<T>(since: number, accept: (data: unknown) => data is T): Generator<[source: string, data: T], void> {
  const dir = keptDir();
  for (const name of names(dir, /\.json$/)) {
    const file = path.join(dir, name);
    let stamp: ReturnType<typeof stampOf>;
    try {
      stamp = stampOf(file);
    } catch {
      continue; // removed since the listing
    }
    if (!stamp || Number(stamp.mtime_ns) / 1e9 < since) continue;
    const e = read(file);
    if (isObj(e) && e.path === stamp.source && accept(e.data)) yield [stamp.source, e.data];
  }
}

/** Removes what no read uses again, and moves kept (not removed) the parses of sources their platform deleted to kept/. Never removes from kept/: a failed read of the only copy looks like a torn one. Removed: torn or foreign shard entries, results unused for MEMO_KEEP_S, and the one-file cache of 0.1 (cache.bin, its lock) beside the store once a day old.
 *  That age keeps the file of a 0.1 run in progress. A file in use or already gone is left to the next sweep. Returns the files removed; moves are not counted. */
export function sweep(now = Date.now() / 1000): number {
  let removed = 0;
  const drop = (file: string): void => {
    try {
      fs.unlinkSync(file);
      removed++;
    } catch {} // in use or already gone: the next sweep
  };
  const each = (dir: string, wanted: RegExp, stale: (file: string) => boolean): void => {
    for (const file of names(dir, wanted).map((n) => path.join(dir, n)))
      try {
        if (stale(file)) drop(file);
      } catch {}
  };
  const older =
    (s: number) =>
    (file: string): boolean =>
      now - fs.statSync(file).mtimeMs / 1000 > s;
  const store = storeDir(),
    kept = keptDir();
  for (const part of names(store, /^[0-9a-f]{2}$/))
    for (const file of names(path.join(store, part), /\.json$/).map((n) => path.join(store, part, n)))
      try {
        const stamp = stampOf(file);
        if (!stamp) drop(file);
        else if (!fs.existsSync(stamp.source)) {
          fs.mkdirSync(kept, { recursive: true });
          fs.renameSync(file, path.join(kept, path.basename(file)));
        }
      } catch {}
  each(path.join(store, "memo"), /\.json$/, older(MEMO_KEEP_S));
  each(path.dirname(store), /^cache\.bin(\.lock)?$/, older(SWEEP_EVERY_S));
  return removed;
}
