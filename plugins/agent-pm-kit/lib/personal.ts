// SPDX-License-Identifier: MIT
// Personal store index freshness: a hand-written entry without `personal.mjs sync` leaves <store>/index/INDEX.md behind; a PM session start runs sync detached (no hook waits on its lock and git commit).
// Same sync as the rule's: one INDEX.md writer. Codex and Antigravity have no kit hook: a stale index there is fixed by the next Claude PM start.
import fs from "node:fs";
import path from "node:path";
import { startDetached } from "./detach-core.ts";

const mtime = (f: string): number | null => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return null;
  }
};

/** True when some <store>/entries/*.md is newer than INDEX.md (or INDEX.md is missing while entries exist); no store -> false. */
export function indexStale(state: string): boolean {
  const store = path.join(state, "personal");
  let names = [];
  try {
    names = fs.readdirSync(path.join(store, "entries")).filter((n) => n.endsWith(".md"));
  } catch {
    return false;
  }
  if (!names.length) return false;
  const index = mtime(path.join(store, "index", "INDEX.md"));
  const newest = Math.max(...names.map((n) => mtime(path.join(store, "entries", n)) ?? 0));
  return index === null || newest > index;
}

/** Starts `personal.mjs sync` detached when the index is stale; silent otherwise. -> started. */
export function syncIfStale(state: string, root: string): boolean {
  if (!indexStale(state)) return false;
  startDetached(process.execPath, [path.join(root, "tools", "personal.mjs"), "sync"]);
  return true;
}
