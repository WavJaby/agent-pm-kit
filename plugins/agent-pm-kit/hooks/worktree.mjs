#!/usr/bin/env node
import "../chunks/chunk-ODCDA5YS.mjs";
import {
  hookMain
} from "../chunks/chunk-ECXXEH2C.mjs";
import "../chunks/chunk-PHIETHYF.mjs";
import "../chunks/chunk-YP7NMHX5.mjs";
import "../chunks/chunk-5L6G2SE2.mjs";
import "../chunks/chunk-VAAM7KGE.mjs";
import "../chunks/chunk-IGC7ZAJI.mjs";
import "../chunks/chunk-L4I65BMM.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-5CMZVLPN.mjs";

// plugins/agent-pm-kit/hooks/worktree.mjs
platformOf(process.argv);
var kind = process.argv[2] ?? "";
var payload;
try {
  payload = JSON.parse(readHookStdin() || "{}");
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) throw new SyntaxError("hook payload is not a JSON object");
} catch (e) {
  console.error(`worktree_set: ${e instanceof Error ? e.message : e}`);
  process.exit(kind === "remove" ? 2 : 1);
}
hookMain(kind, payload);
//# sourceMappingURL=worktree.mjs.map
