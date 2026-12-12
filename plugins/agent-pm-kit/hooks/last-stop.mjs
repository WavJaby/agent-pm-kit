import "../chunks/chunk-JLRO7XXL.mjs";
import {
  hookError
} from "../chunks/chunk-XFH2R724.mjs";
import {
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/hooks/last-stop.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
try {
  const id = JSON.parse(readFileSync(0, "utf8") || "{}").session_id;
  if (/^[0-9a-f-]{36}$/.test(id ?? "")) {
    const dir = join(stateRoot(), "last-stop");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, id), String(Math.floor(Date.now() / 1e3)));
  }
} catch (e) {
  hookError("last-stop", e);
}
//# sourceMappingURL=last-stop.mjs.map
