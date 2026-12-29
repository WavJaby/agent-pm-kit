#!/usr/bin/env node
import "../chunks/chunk-ADJ62FA4.mjs";
import {
  hookMain
} from "../chunks/chunk-23JT6LOL.mjs";
import "../chunks/chunk-KK3ZN3FM.mjs";
import "../chunks/chunk-JQOVGNNW.mjs";
import "../chunks/chunk-HUOHXK5H.mjs";
import "../chunks/chunk-K3GZTREI.mjs";
import "../chunks/chunk-KTE6LR7M.mjs";
import "../chunks/chunk-ENPIDIIG.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-ODCB5EOM.mjs";
import "../chunks/chunk-NZAMWIVQ.mjs";
import "../chunks/chunk-4NKKRRMP.mjs";
import "../chunks/chunk-5IZVCS4I.mjs";
import "../chunks/chunk-2PWBDHSI.mjs";
import "../chunks/chunk-FLGC65SR.mjs";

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
