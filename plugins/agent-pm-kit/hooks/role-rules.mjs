#!/usr/bin/env node
import {
  hookError,
  stateRoot
} from "../chunks/chunk-JSB5YLDV.mjs";
import {
  NOTE_MAX,
  audienceRules,
  fitRules,
  preSplit
} from "../chunks/chunk-B7YHCNZO.mjs";
import {
  pluginRoot
} from "../chunks/chunk-A2FJXY6R.mjs";
import {
  claudeImported,
  moduleOn,
  platformImported,
  setupRecord
} from "../chunks/chunk-TNNJDZE4.mjs";
import {
  WORKER,
  addContext,
  platformOf,
  readHookEvent,
  role,
  sticky
} from "../chunks/chunk-BVE4724N.mjs";

// plugins/agent-pm-kit/lib/role-rules.ts
function main(entryUrl, platform) {
  try {
    const root = pluginRoot(entryUrl);
    const ev = readHookEvent(platform);
    const imported = platform === "claude" ? claudeImported() : platformImported(platform);
    if (imported && !preSplit(setupRecord())) {
      const r = role(ev);
      const open = "Your role's rules, part of the global rules:\n\n";
      const rules = audienceRules(root, stateRoot(), r === WORKER ? "worker" : "pm", (n) => moduleOn(n));
      const max = NOTE_MAX - sticky("role-rules", r, open).length;
      addContext({ platform: ev.platform, event: "SessionStart" }, sticky("role-rules", r, open + fitRules(rules, max)));
    }
  } catch (e) {
    hookError("role-rules", e);
  }
}

// plugins/agent-pm-kit/hooks/role-rules.mjs
main(import.meta.url, platformOf(process.argv));
//# sourceMappingURL=role-rules.mjs.map
