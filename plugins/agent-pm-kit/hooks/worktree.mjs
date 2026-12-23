#!/usr/bin/env node
import "../chunks/chunk-JUWPWXLU.mjs";
import {
  hookMain
} from "../chunks/chunk-BL2SAKB4.mjs";
import "../chunks/chunk-KAGPQ25E.mjs";
import "../chunks/chunk-IBXOHYV3.mjs";
import "../chunks/chunk-HEQ7RCYR.mjs";
import "../chunks/chunk-UVTIYA2T.mjs";
import "../chunks/chunk-74EZTOT7.mjs";
import "../chunks/chunk-7GRMYZ55.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-I4GEWSOI.mjs";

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
