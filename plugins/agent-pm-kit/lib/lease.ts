// SPDX-License-Identifier: MIT
// Shared-resource lease between PM sessions: one holder per resource at a time (entry: skills/delegation-orchestrator/scripts/lease.mjs).
// One file per resource: <dir>/<resource>.json = {resource, holder, since, until, note}; times ISO-8601 UTC. A lease past `until` is free.
// take = first take links a complete temp file to the name (fails if it exists: no reader sees an empty file); another live holder -> busy (exit 1); the same holder renews.
// release = holder only, or --force (the manager's call); show = list, expired ones marked EXPIRED.
// Race: two takes of an expired lease can both read it expired; the second rename wins and the first's show reveals it. Accepted: leases change at human pace.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { renameRetry, LOCK_MODE } from "./lockfile.ts";
import { stateRoot } from "./paths.ts";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // a file name on every OS; resource and holder alike
const DUR_RE = /^(\d+)([mhd])$/;
const UNIT_MS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const ISO_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})Z$/;

export type Lease = { resource: string; holder: string; since: string; until: string; note?: string };

const HELP = `usage: lease.mjs [--dir DIR] {take,release,show} ...

Shared-resource lease between PM sessions: one holder per resource at a time.

Resources: a physical device, a build host, a port.

One file per resource: <dir>/<resource>.json = {"resource", "holder", "since", "until", "note"}; times ISO-8601 UTC. A lease past \`until\` is free.
take = request: the first take links a complete temp file to the name (fails if it exists), so no reader sees it empty; held by another holder and not expired -> exit 1 and prints the holder; the same holder renews.
release = only the holder may (or --force, the manager's call); show = list leases, expired ones marked.
Default dir <state>/leases: per OS user, so every session on this machine reads it. Sessions on two machines -> --dir on a path both read.
Race: two takes of an expired lease can both read it expired; the second rename wins and the first's show reveals it. Accepted: leases change at human pace.

options:
  --dir DIR           lease directory (default <state>/leases); before the command
  take RESOURCE --holder OWNER [--for N m|h|d] [--note TEXT]
                      request or renew a lease; exit 1 when another holder has it
                      (--holder: the PM's owner name, the \`owner:\` line of docs/.agent/.project-docs; --for default 2h)
  release RESOURCE --holder OWNER [--force]
                      give a lease back; exit 1 when another holder has it
  show                list leases; expired ones marked EXPIRED
`;

const COMMANDS: Record<string, { usage: string; options: Record<string, { type: "string" | "boolean"; short?: string }> }> = {
  take: { usage: "take RESOURCE --holder OWNER [--for N m|h|d] [--note TEXT]", options: { holder: { type: "string" }, for: { type: "string" }, note: { type: "string" } } },
  release: { usage: "release RESOURCE --holder OWNER [--force]", options: { holder: { type: "string" }, force: { type: "boolean" } } },
  show: { usage: "show", options: {} },
};

const isoMs = (s: unknown): number => {
  const m = typeof s === "string" ? ISO_RE.exec(s) : null;
  return m ? Date.parse(`${m[1]}Z`) : NaN;
};
const iso = (t: number): string => `${new Date(t).toISOString().slice(0, 19)}Z`;
const now = (): number => Math.floor(Date.now() / 1000) * 1000;

/** -> lease object, or null when absent, unreadable or without a valid `until` (an unreadable file counts as free: a crashed write must not lock a device forever). */
export function read(file: string): Lease | null {
  let d: unknown;
  try {
    d = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (typeof d !== "object" || d === null || Array.isArray(d) || Number.isNaN(isoMs((d as Lease).until))) return null;
  return d as Lease;
}

const expired = (d: Lease, t: number): boolean => isoMs(d.until) <= t;

/** -> [ok, lease]: ok false -> lease is the other holder's live one. */
export function take(dir: string, resource: string, holder: string, lengthMs: number, note: string, t = now()): [boolean, Lease] {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${resource}.json`);
  const cur = read(file);
  if (cur && cur.holder !== holder && !expired(cur, t)) return [false, cur];
  const renew = cur !== null && cur.holder === holder && !expired(cur, t);
  const lease: Lease = { resource, holder, since: renew && typeof cur.since === "string" ? cur.since : iso(t), until: iso(t + lengthMs), note };
  const tmp = path.join(dir, `${resource}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(lease), { mode: LOCK_MODE });
  if (cur === null) {
    // nothing readable: the link appears whole and fails if the name exists, so no taker overwrites a lease another one just linked
    try {
      fs.linkSync(tmp, file);
      fs.rmSync(tmp, { force: true });
      return [true, lease];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      // the name exists: a live lease linked meanwhile -> take again and see it; unreadable (crashed write) -> free, replace below
      if (read(file) !== null) {
        fs.rmSync(tmp, { force: true });
        return take(dir, resource, holder, lengthMs, note, t);
      }
    }
  }
  renameRetry(tmp, file);
  return [true, lease];
}

/** -> [ok, lease or null]: ok false -> another holder's lease, left in place. */
export function release(dir: string, resource: string, holder: string, force = false): [boolean, Lease | null] {
  const file = path.join(dir, `${resource}.json`);
  const cur = read(file);
  if (cur && cur.holder !== holder && !force && !expired(cur, now())) return [false, cur];
  fs.rmSync(file, { force: true });
  return [true, cur];
}

export function show(dir: string, t = now()): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const out: string[] = [];
  for (const f of names) {
    const d = read(path.join(dir, f));
    if (d) out.push(`${d.resource}  ${d.holder}  since ${d.since}  until ${d.until}${expired(d, t) ? "  EXPIRED" : ""}  ${d.note || ""}`.trimEnd());
  }
  return out;
}

const fmt = (d: Lease): string => `${d.resource} held by ${d.holder} since ${d.since} until ${d.until}${d.note ? ` (${d.note})` : ""}`;

/** CLI: argv after the script name -> exit code (2 = usage error, argparse's code). */
export function main(argv: string[]): number {
  let i = 0;
  let dir: string | undefined;
  for (; i < argv.length && argv[i]!.startsWith("-"); i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") return say(HELP);
    if (a === "--dir" && i + 1 < argv.length) dir = argv[++i];
    else if (a.startsWith("--dir=")) dir = a.slice("--dir=".length);
    else return usageError(`unrecognized arguments: ${a}`);
  }
  const [cmd, ...rest] = argv.slice(i);
  if (cmd === undefined) return say(HELP);
  const spec = COMMANDS[cmd];
  if (!spec) return usageError(`argument command: invalid choice: '${cmd}' (choose from 'take', 'release', 'show')`);
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: { ...spec.options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch (e) {
    return usageError((e as Error).message, cmd);
  }
  const { positionals } = parsed;
  const values = parsed.values as Record<string, string | boolean | undefined>;
  if (values.help) return say(`usage: lease.mjs ${spec.usage}\n`);
  const want = cmd === "show" ? 0 : 1;
  if (positionals.length !== want) return usageError(want ? "the following arguments are required: resource" : `unrecognized arguments: ${positionals.join(" ")}`, cmd);
  const resource = positionals[0];
  if (resource !== undefined && !NAME_RE.test(resource)) return usageError(`argument resource: '${resource}': use letters, digits, . _ - (max 64)`, cmd);
  const d = dir ?? path.join(stateRoot(), "leases");
  if (cmd === "show") {
    const rows = show(d);
    return say(rows.length ? `${rows.join("\n")}\n` : "no leases\n");
  }
  const holder = values.holder as string | undefined;
  if (holder === undefined) return usageError("the following arguments are required: --holder", cmd);
  if (!NAME_RE.test(holder)) return usageError(`argument --holder: '${holder}': use letters, digits, . _ - (max 64)`, cmd);
  if (cmd === "take") {
    const forArg = (values.for as string | undefined) ?? "2h";
    const m = DUR_RE.exec(forArg);
    if (!m) return usageError(`argument --for: '${forArg}': use N m|h|d, e.g. 90m, 2h, 1d`, cmd);
    const [ok, lease] = take(d, resource!, holder, Number(m[1]) * UNIT_MS[m[2]!]!, (values.note as string | undefined) ?? "");
    return say(`${ok ? "taken" : "busy"}: ${fmt(lease)}\n`, ok ? 0 : 1);
  }
  const [ok, lease] = release(d, resource!, holder, Boolean(values.force));
  return ok ? say(`released: ${resource}\n`) : say(`busy: ${fmt(lease!)}\n`, 1);
}

function say(text: string, code = 0): number {
  process.stdout.write(text);
  return code;
}

function usageError(msg: string, cmd?: string): number {
  process.stderr.write(`usage: lease.mjs ${cmd ? COMMANDS[cmd]!.usage : "[--dir DIR] {take,release,show} ..."}\nlease.mjs: error: ${msg}\n`);
  return 2;
}
