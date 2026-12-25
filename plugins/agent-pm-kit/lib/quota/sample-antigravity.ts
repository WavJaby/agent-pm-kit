// SPDX-License-Identifier: MIT
// quota_antigravity_sample: one usage-log row per Antigravity quota bucket (group, window), from the unmodified agy CLI's own `/usage` (a slash command: no model turn, 0 tokens, ~2 s). agy's sign-in is never read, refreshed or sent; no Google endpoint is called from here.
// argv is a list, never a shell line: an MSYS shell rewrites `/usage` into a Windows path, and agy then sends it as a prompt = a model turn.
// Python twin quota_antigravity_sample.py stays until its last importer is ported; tests/test_quota_sample_platforms.mjs holds both equal.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { home, stateRoot, usageLog } from "../paths.ts";
import { agyPath } from "../platform/antigravity-setup.ts";
import { runBounded } from "../run-tool-core.ts";
import { cmdArgv } from "../which.ts";
import { WINDOW_QUOTAS, appendLocked, type WindowRow } from "./lib.ts";
import { epoch, isObj, parseJson } from "./parse.ts";

const AGY_ARGS = ["-p", "/usage", "--output-format", "json", "--print-timeout", "30s"]; // 30 s = agy's own print bound
const AGY_ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: "true" }; // only "true" works (agy 1.5.16); else each run starts a detached updater (a console window on Windows)
const AGY_TIMEOUT_S = 40; // backstop above agy's print bound; the sample job's own bound for this sampler (50 s) sits above it

/** A reading that must not be written; the message is the one stderr line of the run. */
class SampleError extends Error {}

/** RFC 3339 reset -> epoch s; null when absent or at agy's marker for an unset one (1970-01-01T00:00:00Z). */
function resetEpoch(s: unknown): number | null {
  if (!s) return null;
  const t = epoch(s);
  if (t === null) throw new SampleError(`unexpected /usage shape: reset_time ${JSON.stringify(s)}`);
  return t <= 0 ? null : Math.trunc(t);
}

/** /usage JSON -> one row per bucket at time t; throws unless the status is SUCCESS and the shape is the one read here. */
function usageRows(doc: Record<string, any>, t: number): WindowRow[] {
  if (doc.status !== "SUCCESS") throw new SampleError(`agy status ${JSON.stringify(doc.status)}`);
  const list = (v: unknown, what: string): any[] => { if (!Array.isArray(v)) throw new SampleError(`unexpected /usage shape: no ${what}`); return v; };
  const rows = list(doc.command?.data?.groups, "groups").flatMap((g) => list(g?.buckets, "buckets").map((b): WindowRow => {
    const left = b?.remaining_fraction;
    if (typeof left !== "number" || left < 0 || left > 1) throw new SampleError(`remaining_fraction ${JSON.stringify(left)} outside 0..1`);
    if (typeof b.window !== "string" || !Object.hasOwn(WINDOW_QUOTAS, b.window)) throw new SampleError(`window ${JSON.stringify(b.window)} not in ${Object.keys(WINDOW_QUOTAS).join(", ")}`);
    if (typeof g.name !== "string" || !g.name) throw new SampleError("group without a name");
    return { t: Math.trunc(t), platform: "antigravity", group: g.name, window: b.window, used_pct: Number(((1 - left) * 100).toFixed(4)), reset_t: resetEpoch(b.reset_time) };
  }));
  if (!rows.length || new Set(rows.map((r) => JSON.stringify([r.group, r.window]))).size !== rows.length) throw new SampleError(`${rows.length} bucket(s): need at least one, with unique (group, window)`);
  return rows;
}

/** Rows of one agy /usage run; no retry. agy's stderr is never shown: it may hold account data. */
async function sample(boundS: number): Promise<WindowRow[]> {
  const agy = agyPath(), logDir = path.join(stateRoot(), "cache", "antigravity");
  if (!agy) throw new SampleError("agy not found (tools.json, PATH, installer directory)");
  const argv = cmdArgv(agy, [...AGY_ARGS, "--log-file", path.join(logDir, "agy-cli.log")]);
  if (!argv) throw new SampleError("agy not runnable (a quote or % in a path)");
  fs.mkdirSync(logDir, { recursive: true });
  const r = await runBounded(argv, { cwd: home(), timeoutMs: boundS * 1000, env: { ...process.env, ...AGY_ENV }, windowsVerbatimArguments: argv[0] !== agy });
  if (r.timedOut) throw new SampleError(`agy did not finish within ${boundS} s`);
  if (r.error !== null) throw new SampleError(`agy not runnable (${r.error})`);
  if (r.status !== 0) throw new SampleError(`agy exit ${r.status}`);
  const doc = parseJson(r.stdout);
  if (!isObj(doc)) throw new SampleError(doc === undefined ? "agy stdout is not JSON" : "agy stdout is not a JSON object");
  return usageRows(doc, Date.now() / 1000);
}

const HELP = `usage: quota_antigravity_sample [--write] [--log PATH]

Appends Antigravity quota readings to the usage log, one row per bucket.
Runs the official agy CLI once: \`agy -p /usage --output-format json\`, a slash command without a model turn. Anything but exit 0, status SUCCESS and the known bucket shape writes nothing, prints one stderr line and exits 1.
Row: t, platform, group, window ("5h" | "weekly"), used_pct, reset_t (epoch s; null = not set).
Options:
  --write      append the rows; without it they are printed only
  --log PATH   usage log to append to (default: <state>/usage-log.jsonl)
Reads: agy (tools.json "agy", PATH, the installer's directory)
Writes: with --write, the usage log; always agy's own log <state>/cache/antigravity/agy-cli.log
Default: dry-run
`;
const OPTIONS = { write: { type: "boolean" }, log: { type: "string" }, help: { type: "boolean", short: "h" } } as const;

/** Command line -> exit code: 0, 1 = no reading or rows not written, 2 = usage. boundS: test seam. */
export async function run(argv: string[], { boundS = AGY_TIMEOUT_S }: { boundS?: number } = {}): Promise<number> {
  const say = (line: string): void => { process.stdout.write(`${line}\n`); }, complain = (line: string): void => { process.stderr.write(`${line}\n`); };
  let v;
  try { v = parseArgs({ args: argv, options: OPTIONS }).values; } catch (e) {
    complain(`quota_antigravity_sample: ${(e as Error).message}`);
    return 2;
  }
  if (v.help) { process.stdout.write(HELP); return 0; }
  const log = v.log ?? usageLog();
  let rows: WindowRow[];
  try { rows = await sample(boundS); } catch (e) {
    if (!(e instanceof SampleError)) throw e;
    complain(`error: ${e.message}`);
    return 1;
  }
  for (const row of rows) say(JSON.stringify(row));
  if (!v.write) { say("dry-run: nothing written (add --write)"); return 0; }
  try { appendLocked(log, rows); } catch (e) { complain(`error: rows not written: ${(e as Error).message}`); return 1; }
  say(`appended ${rows.length} row(s) to ${log}`);
  return 0;
}
