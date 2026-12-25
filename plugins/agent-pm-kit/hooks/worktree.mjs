#!/usr/bin/env node
import "../chunks/chunk-JLRO7XXL.mjs";
import {
  hookMain
} from "../chunks/chunk-OGGZ2XM3.mjs";
import "../chunks/chunk-4XOB36S2.mjs";
import "../chunks/chunk-LO4AW6KX.mjs";
import "../chunks/chunk-TVPWLB7Q.mjs";
import "../chunks/chunk-ENPIDIIG.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-2QVKKKRZ.mjs";
import "../chunks/chunk-6RCMHGIC.mjs";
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
