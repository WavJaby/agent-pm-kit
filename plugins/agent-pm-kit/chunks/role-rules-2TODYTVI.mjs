import {
  NOTE_MAX,
  audienceRules,
  fitRules
} from "./chunk-JQOVGNNW.mjs";
import {
  claudeImported,
  moduleOn,
  platformImported
} from "./chunk-HUOHXK5H.mjs";
import {
  WORKER,
  callEvent,
  contextOutput,
  role,
  sticky
} from "./chunk-ODCB5EOM.mjs";
import "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-4NKKRRMP.mjs";
import {
  PLUGIN_ROOT
} from "./chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/role-rules.ts
function main(call) {
  try {
    const root = PLUGIN_ROOT;
    const ev = callEvent(call);
    const imported = call.platform === "claude" ? claudeImported() : platformImported(call.platform);
    if (imported) {
      const r = role(ev);
      const open = "Your role's rules, part of the global rules:\n\n";
      const rules = audienceRules(root, stateRoot(), r === WORKER ? "worker" : "pm", (n) => moduleOn(n));
      const max = NOTE_MAX - sticky("role-rules", r, open).length;
      return contextOutput({ platform: ev.platform, event: "SessionStart" }, sticky("role-rules", r, open + fitRules(rules, max)));
    }
  } catch (e) {
    hookError("role-rules", e);
  }
  return "";
}
export {
  main
};
//# sourceMappingURL=role-rules-2TODYTVI.mjs.map
