import {
  callEvent
} from "./chunk-2QVKKKRZ.mjs";
import "./chunk-6RCMHGIC.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import "./chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/last-stop.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
function main(call) {
  try {
    const id = callEvent(call).sessionId;
    if (/^[0-9a-f-]{36}$/.test(id ?? "")) {
      const dir = join(stateRoot(), "last-stop");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, id), String(Math.floor(Date.now() / 1e3)));
    }
  } catch (e) {
    hookError("last-stop", e);
  }
  return "";
}
export {
  main
};
//# sourceMappingURL=last-stop-G4BX3O6B.mjs.map
