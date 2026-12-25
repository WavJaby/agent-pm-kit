// SPDX-License-Identifier: MIT
// Lists the CLI accounts, or starts claude under one of them (entry: tools/accounts.mjs).
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { candidates } from "./account-core.ts";
import { cmdArgv, findExecutable } from "./which.ts";

const HELP = `usage: accounts.mjs {list,run} ...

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

type Account = ReturnType<typeof candidates>[number];
const say = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

/** The one account called name; throws with the reason. */
function find(name: string): Account {
  const all = candidates(),
    hit = all.filter((c) => c.name === name);
  if (hit.length > 1) throw new Error(`'${name}' names ${hit.length} dirs: ${hit.map((c) => c.dir).join(", ")}`);
  if (!hit[0]) throw new Error(`no account named '${name}'; known: ${all.map((c) => c.name).join(", ") || "none"}`);
  return hit[0];
}

/** Child on this terminal -> its exit code. The terminal sends Ctrl+C to both processes: this one ignores it, so claude decides what it means; a signal sent to this one alone is passed on. */
function start(argv: string[], env: NodeJS.ProcessEnv, windowsVerbatimArguments: boolean): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), { env, stdio: "inherit", windowsVerbatimArguments });
    process.on("SIGINT", () => {});
    for (const s of ["SIGTERM", "SIGHUP"] as const) process.on(s, () => child.kill(s));
    child.on("error", (e) => {
      say(`accounts: cannot start ${argv[0]}: ${e.message}`);
      resolve(1);
    });
    child.on("exit", (code, signal) => {
      if (signal && process.platform !== "win32") {
        process.removeAllListeners(signal);
        process.kill(process.pid, signal);
      } // ends as claude did
      else resolve(code ?? 1);
    });
  });
}

function list(): number {
  const all = candidates();
  for (const c of all) process.stdout.write(`${c.name.padEnd(12)} ${(c.acct ?? "-").padEnd(12)} ${c.dir}\n`);
  if (!all.length) say("accounts: no config dir found");
  return all.length ? 0 : 1;
}

async function run(name: string, args: string[], dry: boolean): Promise<number> {
  let c: Account;
  try {
    c = find(name);
  } catch (e) {
    say(`accounts: ${(e as Error).message}`);
    return 2;
  }
  const { exe, shim } = findExecutable("claude", { toolsJson: true }),
    claude = exe ?? shim;
  if (!claude) {
    say("accounts: claude not found: install Claude Code, or store its path under claude in <state>/tools.json");
    return 1;
  }
  if (dry) {
    process.stdout.write(`${JSON.stringify({ name, env: { CLAUDE_CONFIG_DIR: c.isDefault ? null : c.dir }, argv: [claude, ...args] }, null, 2)}\n`);
    return 0;
  }
  const argv = cmdArgv(claude, args);
  if (!argv) {
    say(`accounts: ${claude} is a .cmd shim, which cannot take an argument with " or %: install claude.exe, or pass that text on stdin`);
    return 1;
  }
  const { CLAUDE_CONFIG_DIR: _own, ...env }: NodeJS.ProcessEnv = process.env;
  if (!c.isDefault) env.CLAUDE_CONFIG_DIR = c.dir;
  return start(argv, env, argv[0] !== claude);
}

/** CLI body: argv after the script -> exit code. Everything after the first -- is claude's, not parsed here. */
export async function main(argv: readonly string[]): Promise<number> {
  const cut = argv.indexOf("--"),
    own = cut < 0 ? [...argv] : argv.slice(0, cut),
    args = cut < 0 ? [] : argv.slice(cut + 1);
  try {
    const {
      values: v,
      positionals: [cmd, name, ...more],
    } = parseArgs({ args: own, options: { "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } }, allowPositionals: true });
    if (v.help) {
      process.stdout.write(HELP);
      return 0;
    }
    if (cmd === "list" && name === undefined && !v["dry-run"] && cut < 0) return list();
    if (cmd === "run" && name !== undefined && !more.length) return await run(name, args, v["dry-run"] ?? false);
  } catch (e) {
    say(`accounts: ${(e as Error).message}`);
  }
  say("usage: accounts.mjs list | run NAME [--dry-run] [-- ARGS...]");
  return 2;
}
