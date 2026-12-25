import {
  configDir2 as configDir
} from "./chunk-2QVKKKRZ.mjs";
import {
  accountsFile,
  home
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/account-core.ts
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};
var keyOf = (oa) => typeof oa?.accountUuid === "string" && oa.accountUuid ? createHash("sha256").update(oa.accountUuid, "utf8").digest("hex").slice(0, 12) : null;
function tierOf(oa) {
  const type = oa?.organizationType, rate = oa?.organizationRateLimitTier;
  if (typeof type !== "string" || !/^claude_[a-z]+$/.test(type)) return null;
  const base = type.slice("claude_".length);
  const mult = typeof rate === "string" && rate.includes(base) ? rate.match(/_(\d+x)$/) : null;
  return mult ? `${base} ${mult[1]}` : base;
}
var PREFIX = ".claude-";
var nameOf = (cfg, isDefault) => isDefault ? "default" : cfg.startsWith(PREFIX) && cfg.length > PREFIX.length ? cfg.slice(PREFIX.length) : cfg;
function describe(configDir2) {
  const dir = configDir({ CLAUDE_CONFIG_DIR: configDir2 || void 0 });
  const stateFile = configDir2 ? path.join(dir, ".claude.json") : path.join(home(), ".claude.json");
  const oa = readJson(stateFile)?.oauthAccount;
  const cfg = path.basename(dir);
  return { dir, cfg, name: nameOf(cfg, !configDir2), isDefault: !configDir2, stateFile, acct: keyOf(oa), tier: tierOf(oa) };
}
var current = (env = process.env) => describe(env.CLAUDE_CONFIG_DIR || null);
var isConfigDir = (dir) => {
  try {
    return fs.statSync(path.join(dir, ".claude.json")).isFile();
  } catch {
    return false;
  }
};
function candidates() {
  const h = home();
  const listed = readJson(accountsFile())?.dirs;
  const extra = fs.readdirSync(h).filter((n) => n.startsWith(PREFIX)).sort().map((n) => path.join(h, n)).filter(isConfigDir);
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const dir of [null, ...extra, ...Array.isArray(listed) ? listed : []]) {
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
function main() {
  const fn = { current, candidates }[process.argv[2]];
  if (!fn) {
    process.stderr.write("usage: account.mjs current|candidates\n");
    process.exit(2);
  }
  process.stdout.write(JSON.stringify(fn()) + "\n");
}

export {
  current,
  candidates,
  main
};
//# sourceMappingURL=chunk-BAMRVMWH.mjs.map
