// SPDX-License-Identifier: MIT
// Rule modules the person chose at setup (<state>/setup.json "modules", one set shared by every platform). A hook whose text depends on a module's rule asks moduleOn.
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.mjs";

/** True when setup imported the rules (choice import) and the chosen set holds name. Declined rules, no setup yet or an unreadable record -> false: nothing was chosen. */
export function moduleOn(name, state = stateRoot()) {
  let rec;
  try { rec = JSON.parse(fs.readFileSync(path.join(state, "setup.json"), "utf8")); } catch { return false; }
  return rec?.choice === "import" && Array.isArray(rec.modules) && rec.modules.includes(name);
}
