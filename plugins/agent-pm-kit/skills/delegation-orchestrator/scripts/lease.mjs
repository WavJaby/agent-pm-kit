#!/usr/bin/env node
import "../../../chunks/chunk-ADJ62FA4.mjs";
import {
  LOCK_WAIT_MS,
  acquire,
  release,
  writeFileAtomic
} from "../../../chunks/chunk-ENPIDIIG.mjs";
import {
  stateRoot
} from "../../../chunks/chunk-2PWBDHSI.mjs";
import "../../../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/lease.ts
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
var DUR_RE = /^(\d+)([mhd])$/;
var UNIT_MS = { m: 6e4, h: 36e5, d: 864e5 };
var ISO_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})Z$/;
var HELP = `usage: lease.mjs [--dir DIR] {take,release,show} ...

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
var COMMANDS = {
  take: { usage: "take RESOURCE --holder OWNER [--for N m|h|d] [--note TEXT]", options: { holder: { type: "string" }, for: { type: "string" }, note: { type: "string" } } },
  release: { usage: "release RESOURCE --holder OWNER [--force]", options: { holder: { type: "string" }, force: { type: "boolean" } } },
  show: { usage: "show", options: {} }
};
var isoMs = (s) => {
  const m = typeof s === "string" ? ISO_RE.exec(s) : null;
  return m ? Date.parse(`${m[1]}Z`) : NaN;
};
var iso = (t) => `${new Date(t).toISOString().slice(0, 19)}Z`;
var now = () => Math.floor(Date.now() / 1e3) * 1e3;
function read(file) {
  let d;
  try {
    d = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (typeof d !== "object" || d === null || Array.isArray(d) || Number.isNaN(isoMs(d.until))) return null;
  return d;
}
var expired = (d, t) => isoMs(d.until) <= t;
function guarded(dir, resource, body) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${resource}.json`), lock = `${file}.lock`;
  if (!acquire(lock, LOCK_WAIT_MS)) throw new Error(`lock busy: ${lock}`);
  try {
    return body(file);
  } finally {
    release(lock);
  }
}
function take(dir, resource, holder, lengthMs, note) {
  return guarded(dir, resource, (file) => {
    const t = now();
    const cur = read(file);
    if (cur && cur.holder !== holder && !expired(cur, t)) return [false, cur];
    const renew = cur !== null && cur.holder === holder && !expired(cur, t);
    const lease = { resource, holder, since: renew && typeof cur.since === "string" ? cur.since : iso(t), until: iso(t + lengthMs), note };
    writeFileAtomic(file, JSON.stringify(lease));
    return [true, lease];
  });
}
function release2(dir, resource, holder, force = false) {
  return guarded(dir, resource, (file) => {
    const cur = read(file);
    if (cur && cur.holder !== holder && !force && !expired(cur, now())) return [false, cur];
    fs.rmSync(file, { force: true });
    return [true, cur];
  });
}
function show(dir, t = now()) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const out = [];
  for (const f of names) {
    const d = read(path.join(dir, f));
    if (d) out.push(`${d.resource}  ${d.holder}  since ${d.since}  until ${d.until}${expired(d, t) ? "  EXPIRED" : ""}  ${d.note || ""}`.trimEnd());
  }
  return out;
}
var fmt = (d) => `${d.resource} held by ${d.holder} since ${d.since} until ${d.until}${d.note ? ` (${d.note})` : ""}`;
function main(argv) {
  let i = 0;
  let dir;
  for (; i < argv.length && argv[i].startsWith("-"); i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") return say(HELP);
    if (a === "--dir" && i + 1 < argv.length) dir = argv[++i];
    else if (a.startsWith("--dir=")) dir = a.slice("--dir=".length);
    else return usageError(`unrecognized arguments: ${a}`);
  }
  const [cmd, ...rest] = argv.slice(i);
  if (cmd === void 0) return say(HELP);
  const spec = COMMANDS[cmd];
  if (!spec) return usageError(`argument command: invalid choice: '${cmd}' (choose from 'take', 'release', 'show')`);
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: { ...spec.options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch (e) {
    return usageError(e.message, cmd);
  }
  const { positionals } = parsed;
  const values = parsed.values;
  if (values.help) return say(`usage: lease.mjs ${spec.usage}
`);
  const want = cmd === "show" ? 0 : 1;
  if (positionals.length !== want) return usageError(want ? "the following arguments are required: resource" : `unrecognized arguments: ${positionals.join(" ")}`, cmd);
  const resource = positionals[0];
  if (resource !== void 0 && !NAME_RE.test(resource)) return usageError(`argument resource: '${resource}': use letters, digits, . _ - (max 64)`, cmd);
  const d = dir ?? path.join(stateRoot(), "leases");
  if (cmd === "show") {
    const rows = show(d);
    return say(rows.length ? `${rows.join("\n")}
` : "no leases\n");
  }
  const holder = values.holder;
  if (holder === void 0) return usageError("the following arguments are required: --holder", cmd);
  if (!NAME_RE.test(holder)) return usageError(`argument --holder: '${holder}': use letters, digits, . _ - (max 64)`, cmd);
  if (cmd === "take") {
    const forArg = values.for ?? "2h";
    const m = DUR_RE.exec(forArg);
    if (!m) return usageError(`argument --for: '${forArg}': use N m|h|d, e.g. 90m, 2h, 1d`, cmd);
    const [ok2, lease2] = take(d, resource, holder, Number(m[1]) * UNIT_MS[m[2]], values.note ?? "");
    return say(`${ok2 ? "taken" : "busy"}: ${fmt(lease2)}
`, ok2 ? 0 : 1);
  }
  const [ok, lease] = release2(d, resource, holder, Boolean(values.force));
  return ok ? say(`released: ${resource}
`) : say(`busy: ${fmt(lease)}
`, 1);
}
function say(text, code = 0) {
  process.stdout.write(text);
  return code;
}
function usageError(msg, cmd) {
  process.stderr.write(`usage: lease.mjs ${cmd ? COMMANDS[cmd].usage : "[--dir DIR] {take,release,show} ..."}
lease.mjs: error: ${msg}
`);
  return 2;
}

// plugins/agent-pm-kit/skills/delegation-orchestrator/scripts/lease.mjs
process.exitCode = main(process.argv.slice(2));
//# sourceMappingURL=lease.mjs.map
