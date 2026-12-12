import "../chunks/chunk-JLRO7XXL.mjs";
import {
  NOTE_MAX,
  audienceRules,
  fitRules,
  preSplit
} from "../chunks/chunk-VIPKR24V.mjs";
import {
  claudeImported,
  moduleOn,
  setupRecord
} from "../chunks/chunk-UHX7G33O.mjs";
import {
  WORKER,
  addContext,
  readPayload,
  role,
  sticky
} from "../chunks/chunk-77LYFTOV.mjs";
import {
  hookError
} from "../chunks/chunk-XFH2R724.mjs";
import {
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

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
