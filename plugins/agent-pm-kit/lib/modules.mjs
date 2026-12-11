// SPDX-License-Identifier: MIT
// Rule choices the person made at setup (<state>/setup.json): "modules" = the Claude rule set, one set shared by every platform; "platforms".<p>.choice = each other platform's rule import. A hook whose text depends on a choice asks here.
// tools/setup.py module_on + counted_in decide the same (tests/test_parity.py).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NAME, claudeDir, stateRoot } from "./paths.mjs";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** <state>/setup.json parsed; null when absent or unreadable. */
export function setupRecord(state = stateRoot()) {
  try { return JSON.parse(fs.readFileSync(path.join(state, "setup.json"), "utf8")); } catch { return null; }
}

const isRecord = (r) => r !== null && typeof r === "object" && !Array.isArray(r);

/** rules/modules.json of root: {name: entry}. Unreadable -> throws (setup.py manifest refuses it too). */
export function manifestOf(root = PLUGIN_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, "rules", "modules.json"), "utf8"));
}

/** Whether a record counts module name, choice aside (tools/setup.py counted_in decides the same). rec {} = no record.
 *  A group no member of rec.offered belongs to -> its default member; else rec.modules; no "modules" -> every non-group module. */
function counted(name, m, rec) {
  const e = Object.hasOwn(m, name) ? m[name] : {};
  const offered = Array.isArray(rec.offered) ? rec.offered : [];
  if (e.group !== undefined && !offered.some((o) => Object.hasOwn(m, o) && m[o].group === e.group)) return e.default === true;
  if (!Object.hasOwn(rec, "modules")) return e.group === undefined;
  return Array.isArray(rec.modules) && rec.modules.includes(name);
}

/** Module choice recorded (setup.json has "modules") -> on iff rules imported (choice import) and the set counts name; declined rules switch every module off.
 * No choice recorded (no setup yet, a record from before modules, an unreadable record) -> the fresh-install default: non-group modules and each group's default member. */
export function moduleOn(name, state = stateRoot(), root = PLUGIN_ROOT) {
  const rec = setupRecord(state);
  const m = manifestOf(root);
  if (!isRecord(rec) || !Object.hasOwn(rec, "modules")) return counted(name, m, {});
  return rec.choice === "import" && counted(name, m, rec);
}

function claudeLinkReaches(state, target) {
  try {
    const link = fs.realpathSync(path.join(claudeDir(), "rules", NAME));
    const actual = fs.realpathSync(target);
    const key = (p) => process.platform === "win32" ? path.normalize(p).toLowerCase() : path.normalize(p);
    return key(link) === key(actual);
  } catch {
    return false;
  }
}

/** This Claude session loads shared rules iff its config link resolves to <state>/rules/shared. */
export function claudeImported(state = stateRoot()) {
  return claudeLinkReaches(state, path.join(state, "rules", "shared"));
}

/** A pre-split Claude session loads the flat rules iff its config link resolves to <state>/rules. */
export function claudePreSplitImported(state = stateRoot()) {
  return claudeLinkReaches(state, path.join(state, "rules"));
}

/** Platform rules imported at setup (setup.json "platforms".<platform>.choice = import); no record or an unreadable one -> false. */
export function platformImported(platform, state = stateRoot()) {
  return setupRecord(state)?.platforms?.[platform]?.choice === "import";
}
