#!/usr/bin/env node
import "../chunks/chunk-ADJ62FA4.mjs";
import {
  hookMain
} from "../chunks/chunk-WLKDUEDZ.mjs";
import "../chunks/chunk-YQRWFHOC.mjs";
import "../chunks/chunk-U7LJWD5X.mjs";
import "../chunks/chunk-O2P4C7YV.mjs";
import "../chunks/chunk-5U2VHOV4.mjs";
import "../chunks/chunk-JTHPENGS.mjs";
import "../chunks/chunk-ENPIDIIG.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-2TJH4FP6.mjs";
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
