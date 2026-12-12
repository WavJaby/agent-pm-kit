// SPDX-License-Identifier: MIT
// Rule choices the person made at setup (<state>/setup.json): "modules" = the Claude rule set, one set shared by every platform; "platforms".<p>.choice = each other platform's rule import. A hook whose text depends on a choice asks here.
// tools/setup.py module_on + counted_in decide the same (tests/test_parity.py).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAME, stateRoot } from "./paths.ts";
import { configDir as claudeConfigDir } from "./platform/claude.ts";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type ModuleEntry = { group?: unknown; default?: unknown; [key: string]: unknown };
type ModuleManifest = Record<string, ModuleEntry>;
type SetupRecord = Record<string, unknown>;

/** <state>/setup.json parsed; null when absent or unreadable. */
export function setupRecord(state: string = stateRoot()): unknown {
  try { return JSON.parse(fs.readFileSync(path.join(state, "setup.json"), "utf8")); } catch { return null; }
}

const isRecord = (r: unknown): r is SetupRecord => r !== null && typeof r === "object" && !Array.isArray(r);

/** rules/modules.json of root: {name: entry}. Unreadable -> throws (setup.py manifest refuses it too). */
export function manifestOf(root: string = PLUGIN_ROOT): ModuleManifest {
  return JSON.parse(fs.readFileSync(path.join(root, "rules", "modules.json"), "utf8")) as ModuleManifest;
}

/** Whether a record counts module name, choice aside (tools/setup.py counted_in decides the same). rec {} = no record.
 *  A group no member of rec.offered belongs to -> its default member; else rec.modules; no "modules" -> every non-group module. */
function counted(name: string, m: ModuleManifest, rec: SetupRecord): boolean {
  const e = (Object.hasOwn(m, name) ? m[name] : {}) as ModuleEntry;
  const offered = Array.isArray(rec.offered) ? rec.offered : [];
  if (e.group !== undefined && !offered.some((o) => Object.hasOwn(m, o) && (m[o] as ModuleEntry).group === e.group)) return e.default === true;
  if (!Object.hasOwn(rec, "modules")) return e.group === undefined;
  return Array.isArray(rec.modules) && rec.modules.includes(name);
}

/** Module choice recorded (setup.json has "modules") -> on iff rules imported (choice import) and the set counts name; declined rules switch every module off.
 * No choice recorded (no setup yet, a record from before modules, an unreadable record) -> the fresh-install default: non-group modules and each group's default member. */
export function moduleOn(name: string, state: string = stateRoot(), root: string = PLUGIN_ROOT): boolean {
  const rec = setupRecord(state);
  const m = manifestOf(root);
  if (!isRecord(rec) || !Object.hasOwn(rec, "modules")) return counted(name, m, {});
  return rec.choice === "import" && counted(name, m, rec);
}

function claudeLinkReaches(_state: string, target: string): boolean {
  try {
    const link = fs.realpathSync(path.join(claudeConfigDir(), "rules", NAME));
    const actual = fs.realpathSync(target);
    const key = (p: string): string => process.platform === "win32" ? path.normalize(p).toLowerCase() : path.normalize(p);
    return key(link) === key(actual);
  } catch {
    return false;
  }
}

/** This Claude session loads shared rules iff its config link resolves to <state>/rules/shared. */
export function claudeImported(state: string = stateRoot()): boolean {
  return claudeLinkReaches(state, path.join(state, "rules", "shared"));
}

/** A pre-split Claude session loads the flat rules iff its config link resolves to <state>/rules. */
export function claudePreSplitImported(state: string = stateRoot()): boolean {
  return claudeLinkReaches(state, path.join(state, "rules"));
}

/** Platform rules imported at setup (setup.json "platforms".<platform>.choice = import); no record or an unreadable one -> false. */
export function platformImported(platform: string, state: string = stateRoot()): boolean {
  return (setupRecord(state) as { platforms?: Record<string, { choice?: unknown }> } | null)?.platforms?.[platform]?.choice === "import";
}
