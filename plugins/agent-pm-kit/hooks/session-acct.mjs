import "../chunks/chunk-JLRO7XXL.mjs";
import {
  current
} from "../chunks/chunk-OS2FXXSY.mjs";
import {
  hookError
} from "../chunks/chunk-XFH2R724.mjs";
import {
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/hooks/session-acct.mjs
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
try {
  const p = JSON.parse(readFileSync(0, "utf8") || "{}");
  const a = current();
  const thread = process.env.AGENT_PM_KIT_WORKER ? `thread:delegated-task:worker-run:${process.env.AGENT_PM_KIT_WORKER}` : process.env.T3CODE_THREAD_ID ?? "";
  const row = { t: Math.floor(Date.now() / 1e3), session_id: p.session_id ?? null, acct: a.acct, cfg: a.cfg, source: p.source ?? null, thread };
  mkdirSync(stateRoot(), { recursive: true });
  appendFileSync(join(stateRoot(), "session-acct.jsonl"), JSON.stringify(row) + "\n");
} catch (e) {
  hookError("session-acct", e);
}
//# sourceMappingURL=session-acct.mjs.map
