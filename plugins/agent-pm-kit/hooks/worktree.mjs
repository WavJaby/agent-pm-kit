#!/usr/bin/env node
import "../chunks/chunk-KF2DSYSD.mjs";
import {
  hookMain
} from "../chunks/chunk-HJ7AHEVL.mjs";
import "../chunks/chunk-HZ6N24BB.mjs";
import "../chunks/chunk-UO7YJD4G.mjs";
import "../chunks/chunk-NJQGUVBG.mjs";
import "../chunks/chunk-I4FF6EUE.mjs";
import "../chunks/chunk-RI5HILBO.mjs";
import "../chunks/chunk-NLPRRUC2.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-EJD3FS4D.mjs";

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
