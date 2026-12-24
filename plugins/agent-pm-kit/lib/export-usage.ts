// SPDX-License-Identifier: MIT
// Writes this machine's Claude usage records as tar.gz on stdout (entry: skills/delegation-orchestrator/scripts/export_usage.mjs).
// Tree: <project-hash>/<session-hash>.jsonl in transcript line shape, so the quota loader reads it like projects/; a subagents/ layer keeps its name.
// Per assistant message: timestamp, model, message id, requestId and the usage block. Prompts, outputs, tool calls, paths and titles are dropped; names are 16-hex SHA-256 prefixes.
import { once } from "node:events";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import zlib from "node:zlib";
import { home } from "./paths.ts";

export const HELP = `usage: export_usage.mjs [--since DATE]

Writes this machine's Claude usage records as tar.gz on stdout.

For quota calibration on another machine. No conversation content is written.
Run it on the remote from that machine's plugin install (node 22+); the script cannot be read from stdin:
  ssh HOST 'node "$PLUGIN/skills/delegation-orchestrator/scripts/export_usage.mjs"' | tar -xzf - -C ~/.agent-pm-kit/quota-remote/HOST
  ssh HOST 'node "$PLUGIN/skills/delegation-orchestrator/scripts/export_usage.mjs" --since DATE' | tar -xzf - -C ~/.agent-pm-kit/quota-remote/HOST

Why: the quota (used5/used7) is account-wide, but spend is computed from local transcripts only; a second machine on the same account inflates %/$ unless its usage is imported.
Assumes the remote runs on the local default account: no session-acct or history rows travel, so its spend lands on that account; a remote on another account is misattributed.
Fits and quota_report read every <state>/quota-remote/<host>/ (create the dir first); the report flags an import older than the newest sample by > quota_report.STALE_IMPORT_S: re-export before a report.
Per assistant message it keeps: timestamp, model, message id, requestId and the usage block. Prompts, outputs, tool calls, paths and titles are dropped.
Project and session names become 16-hex SHA-256 prefixes; a subagents/ layer keeps its name, so the loader still marks those as children.
Tree: <project-hash>/<session-hash>.jsonl in transcript line shape, so the quota loader reads it like projects/.
--since DATE skips files last modified before DATE (ISO date or datetime, local time; default: all). A file without usage records is not written.
Stdout carries only the archive; a progress line goes to stderr. Nothing is written to disk.

Reads: \${CLAUDE_CONFIG_DIR:-~/.claude}/projects/**/*.jsonl
Default: read-only

options:
  --since DATE  skip files last modified before DATE (ISO date or datetime, local time; default: all)
  -h, --help    this text
`;

const ISO_LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?$/;

/** Name hiding: 16 hex of SHA-256, the same in every export. */
const hashName = (s: string): string => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);

// Python truthiness of a parsed JSON value: "", 0, null, false, [] and {} are false.
const truthy = (v: unknown): boolean => {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object" && v !== null) return Object.keys(v).length > 0;
  return Boolean(v);
};
const isDict = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Kept records of one transcript as compact JSON lines; a line without a complete assistant usage record is dropped. */
export function usageLines(file: string): string[] {
  const kept: string[] = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"usage"')) continue;
    let d: unknown;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isDict(d)) continue;
    const m = d.message;
    if (!isDict(m) || !truthy(m.usage) || !truthy(m.model) || !truthy(d.timestamp)) continue;
    kept.push(JSON.stringify({
      type: "type" in d ? d.type : "assistant",
      timestamp: d.timestamp,
      requestId: d.requestId ?? null,
      message: { id: m.id ?? null, model: m.model, usage: m.usage },
    }));
  }
  return kept;
}

/** Every .jsonl under root (not through symlinked dirs, as os.walk does), as path parts relative to root. */
function transcripts(root: string, rel: string[] = []): string[][] {
  const out: string[][] = [];
  for (const e of fs.readdirSync(path.join(root, ...rel), { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...transcripts(root, [...rel, e.name]));
    else if (e.name.endsWith(".jsonl")) out.push([...rel, e.name]);
  }
  return out;
}

const octal = (n: number, width: number): string => n.toString(8).padStart(width, "0");

/** One ustar header block (names here are hashes, well under 100 bytes). */
function header(name: string, size: number, mtime: number, type: "0" | "5", mode: number): Buffer {
  if (Buffer.byteLength(name) > 100) throw new Error(`tar name too long: ${name}`);
  const b = Buffer.alloc(512);
  b.write(name, 0, "utf8");
  b.write(octal(mode, 7), 100);
  b.write(octal(0, 7), 108);
  b.write(octal(0, 7), 116);
  b.write(octal(size, 11), 124);
  b.write(octal(mtime, 11), 136);
  b.fill(0x20, 148, 156); // checksum counts as spaces
  b.write(type, 156);
  b.write("ustar", 257, "utf8");
  b.write("00", 263, "utf8");
  let sum = 0;
  for (const x of b) sum += x;
  b.write(`${octal(sum, 6)}\0 `, 148, "utf8");
  return b;
}

/** Writes the tar.gz of every kept transcript to out -> { files, records }. */
export async function exportUsage(root: string, out: NodeJS.WritableStream, cut: number): Promise<{ files: number; records: number }> {
  const gz = zlib.createGzip();
  const done = pipeline(gz, out);
  const put = async (buf: Buffer): Promise<void> => {
    if (!gz.write(buf)) await once(gz, "drain");
  };
  const now = Math.floor(Date.now() / 1000);
  const made = new Set<string>();
  let files = 0;
  let records = 0;
  for (const parts of transcripts(root)) {
    const src = path.join(root, ...parts);
    if (fs.statSync(src).mtimeMs / 1000 < cut) continue;
    const dst = [...parts.slice(0, -1).map((p) => (p === "subagents" ? p : hashName(p))), `${hashName(parts[parts.length - 1]!.slice(0, -".jsonl".length))}.jsonl`];
    const kept = usageLines(src);
    if (kept.length === 0) continue;
    for (let i = 1; i < dst.length; i++) {
      const sub = dst.slice(0, i).join("/");
      if (made.has(sub)) continue;
      made.add(sub);
      await put(header(sub, 0, now, "5", 0o755));
    }
    // text-mode newlines, as a text-mode write gives them on each platform
    const data = Buffer.from(`${kept.join("\n")}\n`.replace(/\n/g, os.EOL), "utf8");
    await put(header(dst.join("/"), data.length, now, "0", 0o644));
    await put(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) await put(Buffer.alloc(pad));
    files++;
    records += kept.length;
  }
  await put(Buffer.alloc(1024)); // end of archive
  gz.end();
  await done;
  return { files, records };
}

/** `YYYY-MM-DD` or a datetime, local time -> epoch seconds; NaN when not one of those forms. */
export function sinceSeconds(s: string): number {
  const m = ISO_LOCAL_RE.exec(s);
  if (!m) return NaN;
  const [y, mo, d, H = "0", M = "0", S = "0", frac = "0"] = m.slice(1) as string[];
  const ms = Number(frac.padEnd(3, "0").slice(0, 3));
  if (Number(H) > 23 || Number(M) > 59 || Number(S) > 59) return NaN;
  const t = new Date(Number(y), Number(mo) - 1, Number(d), Number(H), Number(M), Number(S), ms);
  if (t.getMonth() !== Number(mo) - 1 || t.getDate() !== Number(d)) return NaN;  // Feb 30 and the like
  return t.getTime() / 1000;
}

/** CLI: argv after the script name -> exit code (1 no projects dir, 2 usage error). */
export async function main(argv: string[]): Promise<number> {
  let values: { since?: string; help?: boolean };
  try {
    ({ values } = parseArgs({ args: argv, options: { since: { type: "string" }, help: { type: "boolean", short: "h" } }, allowPositionals: false, strict: true }));
  } catch (e) {
    process.stderr.write(`usage: export_usage.mjs [--since DATE]\nexport_usage.mjs: error: ${(e as Error).message}\n`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const since = values.since ?? "";
  const cut = since ? sinceSeconds(since) : 0;
  if (Number.isNaN(cut)) {
    process.stderr.write(`export_usage: bad --since '${since}'\n`);
    return 2;
  }
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(home(), ".claude");
  const root = path.join(base, "projects");
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    process.stderr.write(`export_usage: no ${root}\n`);
    return 1;
  }
  const { files, records } = await exportUsage(root, process.stdout, cut);
  process.stderr.write(`export_usage: ${files} session files, ${records} usage records\n`);
  return 0;
}
