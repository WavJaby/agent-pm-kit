// SPDX-License-Identifier: MIT
// Setup on Grok Build (T3 provider `cursor`): no rule files written (shared + worker + project rules arrive via sessionStart hook); hooks merge into ~/.cursor/hooks.json (version 1) beside the person's.
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { isDict } from "../config.ts";
import { home } from "../paths.ts";
import { isFile, type Json } from "../setup-files.ts";
import { hookHandler, platformRecord, type HookEdit, type PlatformSetup } from "../setup-platform.ts";
import { findExecutable } from "../which.ts";
import { configDir } from "./grok.ts";

/** tools.json, PATH, then the installer's ~/.grok/bin; null = not installed. */
export function grokPath(): string | null {
  const { exe, shim } = findExecutable("grok", { toolsJson: true });
  if (exe ?? shim) return exe ?? shim;
  const file = path.join(home(), ".grok", "bin", process.platform === "win32" ? "grok.exe" : "grok");
  return isFile(file) ? file : null;
}

const providerCache = (): string => path.join(home(), ".t3", "caches", "cursor.json");
const hookFile = (dir: string): string => path.join(dir, "hooks.json");

const present = (): boolean => isFile(providerCache());

function compare(): Json {
  const rec = platformRecord("grok");
  return {
    present: true,
    dir: configDir(),
    files: [],
    older_pm_kit: [],
    recorded: rec ? { choice: rec.choice ?? null, rules: rec.rules ?? null } : null,
  };
}

// Bare handlers (no matcher groups): {"version":1,"hooks":{"sessionStart":[{"command":"...","timeout":140}], ...}}.
const EVENTS = ["sessionStart", "beforeSubmitPrompt", "postToolUse", "stop"];
const handler = (event: string): Json => {
  const { command, timeout } = hookHandler("grok", event);
  return { command, timeout };
};

function editHooks(doc: Json, was: Json | undefined, remove: boolean): HookEdit {
  if (!remove && Object.hasOwn(doc, "version") && doc.version !== 1) return { conflict: "hooks.json version is not 1" };
  const events: Json = Object.hasOwn(doc, "hooks") ? doc.hooks : (doc.hooks = {});
  const row = { added: [] as string[], replaced: [] as string[], removed: [] as string[], same: [] as string[] };
  if (!isDict(events) || EVENTS.some((e) => Object.hasOwn(events, e) && !Array.isArray(events[e]))) return { conflict: "hooks is not an object of event lists" };
  if (!remove) doc.version = 1;
  for (const e of EVENTS) {
    const entries: unknown[] = events[e] ?? [];
    const mine = handler(e);
    const old = was?.[e] === undefined ? -1 : entries.findIndex((g) => equal(g, was[e]));
    if (remove) {
      if (old >= 0) {
        entries.splice(old, 1);
        row.removed.push(e);
      }
      if (!entries.length) delete events[e];
      continue;
    }
    if (entries.some((g) => equal(g, mine))) row.same.push(e);
    else if (old >= 0) {
      entries[old] = mine;
      row.replaced.push(e);
    } else {
      entries.push(mine);
      row.added.push(e);
    }
    events[e] = entries;
  }
  if (remove) {
    if (!Object.keys(events).length) delete doc.hooks;
    if (Object.keys(doc).length === 1 && doc.version === 1) delete doc.version;
  }
  return { row, mine: remove ? undefined : Object.fromEntries(EVENTS.map((e) => [e, handler(e)])), changed: row.added.length + row.replaced.length + row.removed.length > 0 };
}

export const grokHomes = (): string[] => (present() || isFile(hookFile(configDir())) ? [configDir()] : []);

export const setup: PlatformSetup = {
  name: "grok",
  present,
  userFiles: () => [],
  targets: () => [],
  compare,
  check: () => ({ conflicts: [] }),
  deliver: () => ({ written: [], entry: {} }),
  owned: () => [],
  hookHomes: grokHomes,
  hookFile,
  editHooks,
};
