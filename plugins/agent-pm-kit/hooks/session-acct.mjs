#!/usr/bin/env node
import {
  hookError,
  stateRoot
} from "../chunks/chunk-KF2DSYSD.mjs";
import {
  current
} from "../chunks/chunk-NLPRRUC2.mjs";
import {
  dispatchedPlatform,
  platformOf,
  readHookEvent
} from "../chunks/chunk-EJD3FS4D.mjs";

// plugins/agent-pm-kit/lib/session-acct.ts
import { appendFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
var CODEX_ACCT = "codex";
function account(platform) {
  return platform === "codex" ? { acct: CODEX_ACCT, cfg: basename(dispatchedPlatform(platform).configDir()) } : current();
}
function main(platform) {
  try {
    const ev = readHookEvent(platform);
    const a = account(platform);
    const thread = process.env.AGENT_PM_KIT_WORKER ? `thread:delegated-task:worker-run:${process.env.AGENT_PM_KIT_WORKER}` : process.env.T3CODE_THREAD_ID ?? "";
    const row = { t: Math.floor(Date.now() / 1e3), session_id: ev.sessionId, acct: a.acct, cfg: a.cfg, source: ev.source, thread };
    mkdirSync(stateRoot(), { recursive: true });
    appendFileSync(join(stateRoot(), "session-acct.jsonl"), JSON.stringify(row) + "\n");
  } catch (e) {
    hookError("session-acct", e);
  }
}

// plugins/agent-pm-kit/hooks/session-acct.mjs
main(platformOf(process.argv));
//# sourceMappingURL=session-acct.mjs.map
