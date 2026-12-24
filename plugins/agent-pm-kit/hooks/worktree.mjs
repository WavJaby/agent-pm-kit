#!/usr/bin/env node
import "../chunks/chunk-7VRE7NCW.mjs";
import {
  hookMain
} from "../chunks/chunk-2KB2SYCY.mjs";
import "../chunks/chunk-QTTYKJUO.mjs";
import "../chunks/chunk-FABKJUBV.mjs";
import "../chunks/chunk-QXB623HK.mjs";
import "../chunks/chunk-DNO7AEPH.mjs";
import {
  platformOf,
  readHookStdin
} from "../chunks/chunk-J7JXZZPH.mjs";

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
