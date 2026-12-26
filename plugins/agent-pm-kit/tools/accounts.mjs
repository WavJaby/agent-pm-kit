#!/usr/bin/env node
import "../chunks/chunk-ADJ62FA4.mjs";
import {
  cmdArgv,
  findExecutable
} from "../chunks/chunk-E4ME4FE5.mjs";
import {
  candidates
} from "../chunks/chunk-XSZ73KCW.mjs";
import "../chunks/chunk-G4PVGOS6.mjs";
import "../chunks/chunk-NZAMWIVQ.mjs";
import "../chunks/chunk-MSMOFQSU.mjs";
import "../chunks/chunk-5IZVCS4I.mjs";
import "../chunks/chunk-2PWBDHSI.mjs";
import "../chunks/chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/accounts-tool.ts
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
var HELP = `usage: accounts.mjs {list,run} ...

Lists the CLI accounts, or starts claude under one of them.

Accounts are the ones the quota sampler polls: ~/.claude, each ~/.claude-* dir holding a .claude.json, the dirs in <state>/accounts.json.
NAME is \`default\` for ~/.claude, else the dir name without \`.claude-\` (~/.claude-work -> work). An unknown or ambiguous NAME exits 2.
  list                             NAME, acct (12 hex of the account UUID, \`-\` without a login on record) and dir; read-only
  run NAME [--dry-run] [-- ARGS]   starts claude with CLAUDE_CONFIG_DIR = the dir (removed for default) and ARGS; the session writes its transcripts into that dir. Its exit code is returned
                                   --dry-run prints {"name", "env": {"CLAUDE_CONFIG_DIR": dir, or null = removed}, "argv"} as JSON and starts nothing
CLI accounts only: Claude Desktop profiles are not started.
Reads: config dirs and their .claude.json, <state>/accounts.json, <state>/tools.json (claude path)
Default: mutating
`;
var say = (line) => {
  process.stderr.write(`${line}
`);
};
function find(name) {
  const all = candidates(), hit = all.filter((c) => c.name === name);
  if (hit.length > 1) throw new Error(`'${name}' names ${hit.length} dirs: ${hit.map((c) => c.dir).join(", ")}`);
  if (!hit[0]) throw new Error(`no account named '${name}'; known: ${all.map((c) => c.name).join(", ") || "none"}`);
  return hit[0];
}
function start(argv, env, windowsVerbatimArguments) {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { env, stdio: "inherit", windowsVerbatimArguments });
    process.on("SIGINT", () => {
    });
    for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
    child.on("error", (e) => {
      say(`accounts: cannot start ${argv[0]}: ${e.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => {
      if (signal && process.platform !== "win32") {
        process.removeAllListeners(signal);
        process.kill(process.pid, signal);
      } else resolve(code ?? 1);
    });
  });
}
function list() {
  const all = candidates();
  for (const c of all) process.stdout.write(`${c.name.padEnd(12)} ${(c.acct ?? "-").padEnd(12)} ${c.dir}
`);
  if (!all.length) say("accounts: no config dir found");
  return all.length ? 0 : 1;
}
async function run(name, args, dry) {
  let c;
  try {
    c = find(name);
  } catch (e) {
    say(`accounts: ${e.message}`);
    return 2;
  }
  const { exe, shim } = findExecutable("claude", { toolsJson: true }), claude = exe ?? shim;
  if (!claude) {
    say("accounts: claude not found: install Claude Code, or store its path under claude in <state>/tools.json");
    return 1;
  }
  if (dry) {
    process.stdout.write(`${JSON.stringify({ name, env: { CLAUDE_CONFIG_DIR: c.isDefault ? null : c.dir }, argv: [claude, ...args] }, null, 2)}
`);
    return 0;
  }
  const argv = cmdArgv(claude, args);
  if (!argv) {
    say(`accounts: ${claude} is a .cmd shim, which cannot take an argument with " or %: install claude.exe, or pass that text on stdin`);
    return 1;
  }
  const { CLAUDE_CONFIG_DIR: _own, ...env } = process.env;
  if (!c.isDefault) env.CLAUDE_CONFIG_DIR = c.dir;
  return start(argv, env, argv[0] !== claude);
}
async function main(argv) {
  const cut = argv.indexOf("--"), own = cut < 0 ? [...argv] : argv.slice(0, cut), args = cut < 0 ? [] : argv.slice(cut + 1);
  try {
    const {
      values: v,
      positionals: [cmd, name, ...more]
    } = parseArgs({ args: own, options: { "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } }, allowPositionals: true });
    if (v.help) {
      process.stdout.write(HELP);
      return 0;
    }
    if (cmd === "list" && name === void 0 && !v["dry-run"] && cut < 0) return list();
    if (cmd === "run" && name !== void 0 && !more.length) return await run(name, args, v["dry-run"] ?? false);
  } catch (e) {
    say(`accounts: ${e.message}`);
  }
  say("usage: accounts.mjs list | run NAME [--dry-run] [-- ARGS...]");
  return 2;
}

// plugins/agent-pm-kit/tools/accounts.mjs
process.exitCode = await main(process.argv.slice(2));
//# sourceMappingURL=accounts.mjs.map
