#!/usr/bin/env node
import {
  hookError,
  stateRoot
} from "../chunks/chunk-JUWPWXLU.mjs";
import {
  platformOf,
  readHookEvent
} from "../chunks/chunk-I4GEWSOI.mjs";

// plugins/agent-pm-kit/lib/last-stop.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
function main(platform) {
  try {
    const id = readHookEvent(platform).sessionId;
    if (/^[0-9a-f-]{36}$/.test(id ?? "")) {
      const dir = join(stateRoot(), "last-stop");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, id), String(Math.floor(Date.now() / 1e3)));
    }
  } catch (e) {
    hookError("last-stop", e);
  }
}

// plugins/agent-pm-kit/hooks/last-stop.mjs
main(platformOf(process.argv));
//# sourceMappingURL=last-stop.mjs.map
