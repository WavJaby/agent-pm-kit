import {
  stateRoot
} from "../chunks/chunk-ALM65NRB.mjs";
import {
  NOTE_MAX,
  audienceRules,
  fitRules,
  preSplit
} from "../chunks/chunk-LXKB345D.mjs";
import {
  claudeImported,
  moduleOn,
  setupRecord
} from "../chunks/chunk-Q2ZN2QPE.mjs";
import {
  WORKER,
  addContext,
  readPayload,
  role,
  sticky
} from "../chunks/chunk-JOMZG6WX.mjs";
import {
  hookError
} from "../chunks/chunk-HBJN7XFI.mjs";

// plugins/agent-pm-kit/hooks/role-rules.mjs
import path from "node:path";
import { fileURLToPath } from "node:url";
var ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
try {
  const p = readPayload();
  if (claudeImported() && !preSplit(setupRecord())) {
    const r = role(p);
    const open = "Your role's rules, part of the global rules:\n\n";
    const rules = audienceRules(ROOT, stateRoot(), r === WORKER ? "worker" : "pm", (n) => moduleOn(n));
    const max = NOTE_MAX - sticky("role-rules", r, open).length;
    addContext("SessionStart", sticky("role-rules", r, open + fitRules(rules, max)));
  }
} catch (e) {
  hookError("role-rules", e);
}
//# sourceMappingURL=role-rules.mjs.map
