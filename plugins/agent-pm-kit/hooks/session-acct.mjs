import {
  stateRoot
} from "../chunks/chunk-ALM65NRB.mjs";
import {
  current
} from "../chunks/chunk-E66BE265.mjs";
import {
  hookError
} from "../chunks/chunk-HBJN7XFI.mjs";

// plugins/agent-pm-kit/hooks/session-acct.mjs
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
try {
  const p = JSON.parse(readFileSync(0, "utf8") || "{}");
  const a = current();
  const row = { t: Math.floor(Date.now() / 1e3), session_id: p.session_id ?? null, acct: a.acct, cfg: a.cfg, source: p.source ?? null, thread: process.env.T3CODE_THREAD_ID ?? "" };
  mkdirSync(stateRoot(), { recursive: true });
  appendFileSync(join(stateRoot(), "session-acct.jsonl"), JSON.stringify(row) + "\n");
} catch (e) {
  hookError("session-acct", e);
}
//# sourceMappingURL=session-acct.mjs.map
