// SPDX-License-Identifier: MIT
// quota_grok_sample: one usage-log row from `grok usage --json`, the CLI's own reading of the weekly pool (no model turn). Nothing else of grok is run, its sign-in file is never read.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { home, usageLog } from "../paths.ts";
import { runBounded } from "../run-tool-core.ts";
import { cmdArgv, findExecutable } from "../which.ts";
import { GROK_ACCT, appendLocked } from "./lib.ts";
import { epoch, isObj, parseJson } from "./parse.ts";

const BOUND_S = 40; // the sample job's own bound for this sampler (50 s) sits above it

/** A reading that must not be written; the message is the one stderr line of the run. */
class SampleError extends Error {}

/** tools.json, PATH, then the installer's ~/.grok/bin; null = not installed. */
export function grokPath(): string | null {
  const { exe, shim } = findExecutable("grok", { toolsJson: true });
  if (exe ?? shim) return exe ?? shim;
  const file = path.join(home(), ".grok", "bin", process.platform === "win32" ? "grok.exe" : "grok");
  return fs.existsSync(file) ? file : null;
}

/** usage JSON -> row at time t; throws unless status ok, period weekly, every number present and no partial failure. used5 null + no5h: the pool has no 5 h window. */
function usageRow(doc: unknown, t: number): Record<string, unknown> {
  if (!isObj(doc)) throw new SampleError("grok stdout is not a JSON object");
  if (doc.status !== "ok") throw new SampleError(`grok status ${JSON.stringify(doc.status)}`);
  if (doc.period !== "weekly") throw new SampleError(`period ${JSON.stringify(doc.period)}, expected "weekly"`);
  if (doc.partialFailure != null) throw new SampleError("partial failure: reading incomplete");
  const used = doc.usedPercent,
    reset = epoch(doc.resetsAt);
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) throw new SampleError(`usedPercent ${JSON.stringify(used)}`);
  if (reset === null) throw new SampleError(`resetsAt ${JSON.stringify(doc.resetsAt)}`);
  return { t: Math.trunc(t), platform: "grok", acct: GROK_ACCT, used7: used, reset: Math.trunc(reset), used5: null, no5h: true, ...(typeof doc.plan === "string" && doc.plan ? { plan: doc.plan } : {}) };
}

/** Row of one run. grok's stderr is never shown: it may hold account data. */
async function sample(boundS: number): Promise<Record<string, unknown>> {
  const grok = grokPath();
  if (!grok) throw new SampleError("grok not found (tools.json, PATH, ~/.grok/bin)");
  const argv = cmdArgv(grok, ["usage", "--json"]);
  if (!argv) throw new SampleError("grok not runnable (a quote or % in a path)");
  const r = await runBounded(argv, { cwd: home(), timeoutMs: boundS * 1000, windowsVerbatimArguments: argv[0] !== grok });
  if (r.timedOut) throw new SampleError(`grok did not finish within ${boundS} s`);
  if (r.error !== null) throw new SampleError(`grok not runnable (${r.error})`);
  if (r.status !== 0) throw new SampleError(`grok exit ${r.status}`);
  return usageRow(parseJson(r.stdout), Date.now() / 1000);
}

const HELP = `usage: quota_grok_sample [--write] [--log PATH]

Appends one Grok quota reading (the weekly pool) to the usage log.
Runs the official grok CLI once: \`grok usage --json\`. Anything but exit 0, status ok, period weekly, both numbers and no partial failure writes nothing, prints one stderr line and exits 1.
Row: t, platform, acct ("grok"), used7, reset (epoch s), used5 null + no5h (no 5 h window), plan.
Options:
  --write      append the row; without it it is printed only
  --log PATH   usage log to append to (default: <state>/usage-log.jsonl)
Reads: grok (tools.json "grok", PATH, ~/.grok/bin)
Writes: with --write, the usage log
Default: dry-run
`;
const OPTIONS = { write: { type: "boolean" }, log: { type: "string" }, help: { type: "boolean", short: "h" } } as const;

/** Command line -> exit code: 0, 1 = no reading or row not written, 2 = usage. boundS: test seam. */
export async function run(argv: string[], { boundS = BOUND_S }: { boundS?: number } = {}): Promise<number> {
  const say = (line: string): void => {
      process.stdout.write(`${line}\n`);
    },
    complain = (line: string): void => {
      process.stderr.write(`${line}\n`);
    };
  let v;
  try {
    v = parseArgs({ args: argv, options: OPTIONS }).values;
  } catch (e) {
    complain(`quota_grok_sample: ${(e as Error).message}`);
    return 2;
  }
  if (v.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const log = v.log ?? usageLog();
  let row: Record<string, unknown>;
  try {
    row = await sample(boundS);
  } catch (e) {
    if (!(e instanceof SampleError)) throw e;
    complain(`error: ${e.message}`);
    return 1;
  }
  say(JSON.stringify(row));
  if (!v.write) {
    say("dry-run: nothing written (add --write)");
    return 0;
  }
  try {
    appendLocked(log, [row]);
  } catch (e) {
    complain(`error: row not written: ${(e as Error).message}`);
    return 1;
  }
  say(`appended 1 row to ${log}`);
  return 0;
}
