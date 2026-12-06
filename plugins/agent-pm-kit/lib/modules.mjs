// SPDX-License-Identifier: MIT
// Rule modules the person chose at setup (<state>/setup.json "modules", one set shared by every platform). A hook whose text depends on a module's rule asks moduleOn.
// tools/setup.py module_on decides the same (tests/test_parity.py).
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.mjs";

/** Module choice recorded (setup.json has "modules") -> on iff rules imported (choice import) and the set holds name; declined rules switch every module off.
 * No choice recorded (no setup yet, a record from before modules, an unreadable record) -> on: the fresh-install default, and the behaviour before modules existed. */
export function moduleOn(name, state = stateRoot()) {
  let rec;
  try { rec = JSON.parse(fs.readFileSync(path.join(state, "setup.json"), "utf8")); } catch { return true; }
  if (rec === null || typeof rec !== "object" || !Object.hasOwn(rec, "modules")) return true;
  return rec.choice === "import" && Array.isArray(rec.modules) && rec.modules.includes(name);
}
