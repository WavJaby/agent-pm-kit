// SPDX-License-Identifier: MIT
// Stop hook: records when each session last ended a turn, as epoch seconds in <state>/last-stop/<session_id>.
// Read by the cache keep-alive timer, which wakes the session only after 55 min with no turn (any turn refreshes the prompt cache itself).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hookError } from "./hook-errors.ts";
import { stateRoot } from "./paths.ts";
import { readHookEvent } from "./platform/index.ts";
import type { PlatformName } from "./platform/types.ts";

export function main(platform: PlatformName): void {
  try {
    const id = readHookEvent(platform).sessionId;
    if (/^[0-9a-f-]{36}$/.test(id ?? "")) { // id becomes a file name: nothing else passes
      const dir = join(stateRoot(), "last-stop");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, id!), String(Math.floor(Date.now() / 1000)));
    }
  } catch (e) {
    hookError("last-stop", e); // a malformed payload must never block the turn
  }
}
