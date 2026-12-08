// SPDX-License-Identifier: MIT
// Rule choices the person made at setup (<state>/setup.json): "modules" = the Claude rule set, one set shared by every platform; "platforms".<p>.choice = each other platform's rule import. A hook whose text depends on a choice asks here.
// tools/setup.py module_on decides the same (tests/test_parity.py).
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.mjs";

/** <state>/setup.json parsed; null when absent or unreadable. */
function setupRecord(state) {
  try { return JSON.parse(fs.readFileSync(path.join(state, "setup.json"), "utf8")); } catch { return null; }
}

/** Module choice recorded (setup.json has "modules") -> on iff rules imported (choice import) and the set holds name; declined rules switch every module off.
 * No choice recorded (no setup yet, a record from before modules, an unreadable record) -> on: the fresh-install default, and the behaviour before modules existed. */
export function moduleOn(name, state = stateRoot()) {
  const rec = setupRecord(state);
  if (rec === null || typeof rec !== "object" || !Object.hasOwn(rec, "modules")) return true;
  return rec.choice === "import" && Array.isArray(rec.modules) && rec.modules.includes(name);
}

/** Platform rules imported at setup (setup.json "platforms".<platform>.choice = import); no record or an unreadable one -> false. */
export function platformImported(platform, state = stateRoot()) {
  return setupRecord(state)?.platforms?.[platform]?.choice === "import";
}
