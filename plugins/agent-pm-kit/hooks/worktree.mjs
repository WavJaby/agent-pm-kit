#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Entry (hooks.json WorktreeCreate `create`, WorktreeRemove `remove`): the code is lib/worktree-set.ts#hookMain.
// Default: mutating
import { hookMain } from "../lib/worktree-set.ts";
import { platformOf, readHookStdin } from "../lib/platform/index.ts";

platformOf(process.argv);
const kind = process.argv[2] ?? "";
let payload;
try {
  payload = JSON.parse(readHookStdin() || "{}");
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) throw new SyntaxError("hook payload is not a JSON object");
} catch (e) {
  console.error(`worktree_set: ${e instanceof Error ? e.message : e}`);
  process.exit(kind === "remove" ? 2 : 1);
}
hookMain(kind, payload);
