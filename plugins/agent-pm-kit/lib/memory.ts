// SPDX-License-Identifier: MIT
// Project memory detection (install-pass I8): project facts live only in docs/.agent; a platform memory on, or a non-empty Claude store for the project, hides facts from a PM on another platform.
// Read-only; the switch and the archive are setup's (`setup.py memory`). One notice per project: <state>/memory-notice.json {projects: {<root>: true}}.
import fs from "node:fs";
import path from "node:path";
import { candidates } from "./account-core.ts";
import { writeFileAtomic } from "./lockfile.ts";
import { codexHomes } from "./paths.ts";

const readText = (f: string): string => { try { return fs.readFileSync(f, "utf8").replace(/^﻿/, ""); } catch { return ""; } };
const readJson = (f: string): any => { try { return JSON.parse(readText(f)); } catch { return null; } };

/** Claude Code's dir name for a project under <config>/projects/ (= setup.py project_key). */
export const projectKey = (root: string): string => path.resolve(root).replace(/[^A-Za-z0-9]/g, "-");

// Project layers Claude Code reads at the checkout it runs in: a linked worktree does not read the main checkout's (probe 2026-12-07, 2.1.337).
const PROJECT_SETTINGS = ["settings.json", "settings.local.json"];

/** Per config dir {dir, on, files}: on = no settings layer (the dir's settings.json, root's .claude/settings{,.local}.json) sets autoMemoryEnabled false (env CLAUDE_CODE_DISABLE_AUTO_MEMORY set -> off); files = the project's store. */
export function claudeMemory(root: string, env: NodeJS.ProcessEnv = process.env): { dir: string; on: boolean; files: string[] }[] {
  const envOff = !["", "0", "false"].includes(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? "");
  return candidates().map(({ dir }) => {
    const store = path.join(dir, "projects", projectKey(root), "memory");
    let files: string[] = [];
    try { files = fs.readdirSync(store).filter((f) => fs.statSync(path.join(store, f)).isFile()).sort(); } catch { }
    const layers = [path.join(dir, "settings.json"), ...PROJECT_SETTINGS.map((f) => path.join(root, ".claude", f))];
    return { dir, on: !envOff && !layers.some((f) => readJson(f)?.autoMemoryEnabled === false), files };
  });
}

// Codex memory keys: false in every one turns it off (= setup.py CODEX_OFF). The project layer <root>/.codex/config.toml counts only while a user config trusts root:
// [projects.'<root>'] trust_level = "trusted" (probe codex-cli 0.174.0, 2026-12-07).
const CODEX_KEYS = ["features.memories", "memories.use_memories", "memories.generate_memories"];

/** config.toml text -> {"<table>.<key>": raw value} for flat `key = value` lines (comments dropped); a quoted table key keeps its quotes. Enough for these keys, not a TOML parser. */
export function tomlFlat(toml: string): Record<string, string> {
  const out: Record<string, string> = {};
  let table = "";
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.replace(/\s+#[^'"]*$/, "").replace(/^#.*/, "").trim();
    const t = line.match(/^\[([^\[\]]+)\]$/);
    if (t) { table = t[1]!.trim(); continue; }
    const kv = line.match(/^([\w-]+)\s*=\s*(.+)$/);
    if (kv) out[`${table}.${kv[1]!}`] = kv[2]!.trim();
  }
  return out;
}

/** Root paths a config.toml trusts: [projects.'<path>'] or [projects."<path>"] tables with trust_level = "trusted". */
export function trustedRoots(flat: Record<string, string>): string[] {
  const out = [];
  for (const [k, v] of Object.entries(flat)) {
    const m = k.match(/^projects\.(?:'([^']*)'|("(?:[^"\\]|\\.)*"))\.trust_level$/);
    if (m && v === '"trusted"') out.push(m[1] ?? JSON.parse(m[2]!));
  }
  return out;
}

const norm = (p: string): string => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));

/** Codex homes (paths.ts codexHomes) where memory is on for root: a key true in the user config, the project layer's value winning while trusted. */
export function codexMemoryOn(root: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const proj = tomlFlat(readText(path.join(root, ".codex", "config.toml")));
  return codexHomes(env).filter((d) => {
    const user = tomlFlat(readText(path.join(d, "config.toml")));
    const trusted = trustedRoots(user).some((r) => norm(r) === norm(root));
    return CODEX_KEYS.some((k) => (trusted && proj[k] !== undefined ? proj[k] : user[k]) === "true");
  });
}

/** Notice for the project at root, once -> {text, mark}; null when nothing is on and no store holds files, or when this project was already told. mark() records it told: after the emit. */
export function memoryNotice(state: string, root: string | null | undefined, pluginRoot: string, env: NodeJS.ProcessEnv = process.env): { text: string; mark: () => void } | null {
  if (!root) return null;
  const file = path.join(state, "memory-notice.json");
  const rec = readJson(file) ?? {};
  if (rec.projects?.[root]) return null;
  const claude = claudeMemory(root, env);
  const on = claude.filter((c) => c.on).map((c) => c.dir);
  const stored = claude.filter((c) => c.files.length).map((c) => `${c.dir} (${c.files.length} files)`);
  const codex = codexMemoryOn(root, env);
  if (!on.length && !stored.length && !codex.length) return null;
  const mark = () => {
    const cur = readJson(file) ?? {};
    writeFileAtomic(file, JSON.stringify({ ...cur, projects: { ...cur.projects, [root]: true } }, null, 2) + "\n");
  };
  const tool = path.join(pluginRoot, "tools", "setup.py");
  const parts = [
    on.length && `Claude Code auto-memory is on (global) in: ${on.join(", ")}.`,
    stored.length && `Claude memory files of this project: ${stored.join(", ")}.`,
    codex.length && `Codex memories are on for this project in: ${codex.join(", ")}.`,
  ].filter(Boolean);
  const text = `Project facts of ${root} belong in docs/.agent, where every platform's PM reads them; a platform's own memory hides them from the others. ${parts.join(" ")} ` +
    `Tell the Manager once, in this turn's closing message: the setup step "Project memory" (\`/agent-pm-kit:setup\`; status: \`uv run --no-project --quiet "${tool}" memory status --project "${root}"\`) turns it off per platform and archives the store into docs/.agent, on their yes. Do not act yourself.`;
  return { text, mark };
}
