// SPDX-License-Identifier: MIT
// Project memory detection (install-pass I8): project facts live only in docs/.agent; a platform memory on, or a non-empty Claude store for the project, hides facts from a PM on another platform.
// Read-only; the switch and the archive are setup's (`setup.mjs memory`). One notice per project: <state>/memory-notice.json {projects: {<root>: true}}.
import fs from "node:fs";
import path from "node:path";
import { candidates } from "./account-core.ts";
import { writeFileAtomic } from "./lockfile.ts";
import { codexHomes, nodeRun, pluginTools, projectKey } from "./paths.ts";

const readText = (f: string): string => {
  try {
    return fs.readFileSync(f, "utf8").replace(/^﻿/, "");
  } catch {
    return "";
  }
};
const readJson = (f: string): any => {
  try {
    return JSON.parse(readText(f));
  } catch {
    return null;
  }
};

// Project layers Claude Code reads at the checkout it runs in: a linked worktree does not read the main checkout's (probe 2026-12-07, 2.1.337).
const PROJECT_SETTINGS = ["settings.json", "settings.local.json"];

/** Claude Code's memory store of the project at root in config dir dir. */
export const memoryStore = (dir: string, root: string): string => path.join(dir, "projects", projectKey(root), "memory");

/** Per config dir {dir, on, files}: on = no settings layer (the dir's settings.json, root's .claude/settings{,.local}.json) sets autoMemoryEnabled false (env CLAUDE_CODE_DISABLE_AUTO_MEMORY set -> off); files = the project's store. */
export function claudeMemory(root: string, env: NodeJS.ProcessEnv = process.env): { dir: string; on: boolean; files: string[] }[] {
  const envOff = !["", "0", "false"].includes(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? "");
  return candidates().map(({ dir }) => {
    const store = memoryStore(dir, root);
    let files: string[] = [];
    try {
      files = fs
        .readdirSync(store)
        .filter((f) => fs.statSync(path.join(store, f)).isFile())
        .sort();
    } catch {}
    const layers = [path.join(dir, "settings.json"), ...PROJECT_SETTINGS.map((f) => path.join(root, ".claude", f))];
    return { dir, on: !envOff && !layers.some((f) => readJson(f)?.autoMemoryEnabled === false), files };
  });
}

// Codex memory keys in each home's global config.toml: false in every one turns it off. The project layer is not read: it loads only under a path-exact trust key (R65).
export const CODEX_KEYS = ["features.memories", "memories.use_memories", "memories.generate_memories"];

/** config.toml text -> {"<table>.<key>": raw value} for flat `key = value` lines (comments dropped). Enough for these keys, not a TOML parser. */
export function tomlFlat(toml: string): Record<string, string> {
  const out: Record<string, string> = {};
  let table = "";
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw
      .replace(/\s+#[^'"]*$/, "")
      .replace(/^#.*/, "")
      .trim();
    const t = line.match(/^\[([^\[\]]+)\]$/);
    if (t) {
      table = t[1]!.trim();
      continue;
    }
    const kv = line.match(/^([\w-]+)\s*=\s*(.+)$/);
    if (kv) out[`${table}.${kv[1]!}`] = kv[2]!.trim();
  }
  return out;
}

/** Codex homes (paths.ts codexHomes) where memory is on: a key true in the home's global config.toml. */
export function codexMemoryOn(env: NodeJS.ProcessEnv = process.env): string[] {
  return codexHomes(env).filter((d) => {
    const user = tomlFlat(readText(path.join(d, "config.toml")));
    return CODEX_KEYS.some((k) => user[k] === "true");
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
  const codex = codexMemoryOn(env);
  if (!on.length && !stored.length && !codex.length) return null;
  const mark = () => {
    const cur = readJson(file) ?? {};
    writeFileAtomic(file, JSON.stringify({ ...cur, projects: { ...cur.projects, [root]: true } }, null, 2) + "\n");
  };
  const parts = [on.length && `Claude Code auto-memory is on (global) in: ${on.join(", ")}.`, stored.length && `Claude memory files of this project: ${stored.join(", ")}.`, codex.length && `Codex memories are on in: ${codex.join(", ")}.`].filter(Boolean);
  const text =
    `Project facts of ${root} belong in docs/.agent, where every platform's PM reads them; a platform's own memory hides them from the others. ${parts.join(" ")} ` +
    `Tell the Manager once, in this turn's closing message: the setup step "Project memory" (\`/agent-pm-kit:setup\`; status: \`${nodeRun(pluginTools(pluginRoot).setupMjs, `memory status --project "${root}"`)}\`) turns it off per platform and archives the store into docs/.agent, on their yes. Do not act yourself.`;
  return { text, mark };
}
