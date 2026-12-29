#!/usr/bin/env node
import "../chunks/chunk-ADJ62FA4.mjs";
import {
  hookMain
} from "../chunks/chunk-I6NISNLJ.mjs";
import "../chunks/chunk-LKQ4JCSK.mjs";
import "../chunks/chunk-6KAPMJOL.mjs";
import "../chunks/chunk-G2V65TJN.mjs";
import "../chunks/chunk-NNQ42KBT.mjs";
import "../chunks/chunk-E43IWXP2.mjs";
import "../chunks/chunk-ENPIDIIG.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-2IGRJFAA.mjs";
import "../chunks/chunk-NZAMWIVQ.mjs";
import "../chunks/chunk-MSMOFQSU.mjs";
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
