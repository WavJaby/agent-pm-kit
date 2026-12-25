// Account key + config dir discovery: the one implementation.
// Config dir as the CLI resolves it: CLAUDE_CONFIG_DIR set -> that dir, state file <dir>/.claude.json. Unset -> ~/.claude, state file ~/.claude.json (outside the dir).
// No '~' expansion: the CLI does none, a '~/x' value lands in <cwd>/~/x.
// acct = first 12 hex of SHA-256 over the state file's oauthAccount.accountUuid: stable, not reversible; null without an OAuth login on record.
// Credentials files are no evidence either way (macOS: Keychain) -> candidates are probed by the sampler (quota/sample-claude.ts), never filtered by one.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { accountsFile, home } from "./paths.ts";
import { configDir as claudeConfigDir } from "./platform/claude.ts";

const readJson = (file: string): any => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};

const keyOf = (oa: any): string | null => (typeof oa?.accountUuid === "string" && oa.accountUuid ? createHash("sha256").update(oa.accountUuid, "utf8").digest("hex").slice(0, 12) : null);

/** Key of the account a state file names, or null. */
export const acctKey = (stateFile: string): string | null => keyOf(readJson(stateFile)?.oauthAccount);

/** Subscription tier the CLI recorded: oauthAccount.organizationType claude_<base> + organizationRateLimitTier ..._<n>x -> "max 5x", "pro"; null when absent or not a claude_* type.
 * Seen in CLI state files: claude_max + default_claude_max_5x, claude_pro + default_claude_ai. */
export function tierOf(oa: any): string | null {
  const type = oa?.organizationType,
    rate = oa?.organizationRateLimitTier;
  if (typeof type !== "string" || !/^claude_[a-z]+$/.test(type)) return null;
  const base = type.slice("claude_".length);
  const mult = typeof rate === "string" && rate.includes(base) ? rate.match(/_(\d+x)$/) : null;
  return mult ? `${base} ${mult[1]}` : base;
}

const PREFIX = ".claude-";

/** Account NAME (tools/accounts.mjs, tools/config.mjs accounts): default for the variable unset, else the dir name without .claude-. */
export const nameOf = (cfg: string, isDefault: boolean): string => (isDefault ? "default" : cfg.startsWith(PREFIX) && cfg.length > PREFIX.length ? cfg.slice(PREFIX.length) : cfg);

/** configDir null = the default (variable unset). */
export function describe(configDir: string | null) {
  const dir = claudeConfigDir({ CLAUDE_CONFIG_DIR: configDir || undefined });
  const stateFile = configDir ? path.join(dir, ".claude.json") : path.join(home(), ".claude.json");
  const oa = readJson(stateFile)?.oauthAccount;
  const cfg = path.basename(dir);
  return { dir, cfg, name: nameOf(cfg, !configDir), isDefault: !configDir, stateFile, acct: keyOf(oa), tier: tierOf(oa) };
}

/** Account of this process. */
export const current = (env = process.env) => describe(env.CLAUDE_CONFIG_DIR || null);

// A ~/.claude-* sibling counts only with <dir>/.claude.json: the CLI writes it on its first start under CLAUDE_CONFIG_DIR, before any login -> a fresh second account has it,
// while other tools' data dirs on the same prefix (~/.claude-mem) never do. settings.json / projects/ are no evidence: absent in a fresh dir, and claude-mem keeps its own settings.json (+ .env) in ~/.claude-mem.
// Dirs listed in accounts.json are explicit and skip this test.
const isConfigDir = (dir: string): boolean => {
  try {
    return fs.statSync(path.join(dir, ".claude.json")).isFile();
  } catch {
    return false;
  }
};

/** ~/.claude, each ~/.claude-* dir holding a .claude.json, dirs listed in accounts.json ("dirs"); one entry per real directory, the default first. */
export function candidates(): ReturnType<typeof describe>[] {
  const h = home();
  const listed = readJson(accountsFile())?.dirs;
  const extra = fs
    .readdirSync(h)
    .filter((n) => n.startsWith(PREFIX))
    .sort()
    .map((n) => path.join(h, n))
    .filter(isConfigDir);
  const seen = new Set();
  const out = [];
  for (const dir of [null, ...extra, ...(Array.isArray(listed) ? listed : [])]) {
    let real;
    try {
      real = fs.realpathSync(dir ?? path.join(h, ".claude"));
      if (!fs.statSync(real).isDirectory()) continue;
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(describe(dir));
  }
  return out;
}

/** Entry body (lib/account.mjs): argv[2] = current | candidates, JSON on stdout. */
export function main() {
  const fn = ({ current, candidates } as Record<string, () => unknown>)[process.argv[2] as string];
  if (!fn) {
    process.stderr.write("usage: account.mjs current|candidates\n");
    process.exit(2);
  }
  process.stdout.write(JSON.stringify(fn()) + "\n");
}
