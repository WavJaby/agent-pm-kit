import {
  current
} from "./chunk-BAMRVMWH.mjs";
import {
  CODEX_ACCT,
  callEvent,
  platformAdapter
} from "./chunk-2QVKKKRZ.mjs";
import "./chunk-6RCMHGIC.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import "./chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/session-acct.ts
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
function account(platform, ev) {
  return platformAdapter(platform).sessionAccount?.(ev) ?? current();
}
function main(call) {
  try {
    const ev = callEvent(call);
    const a = account(call.platform, ev);
    const thread = process.env.AGENT_PM_KIT_WORKER ? `thread:delegated-task:worker-run:${process.env.AGENT_PM_KIT_WORKER}` : process.env.T3CODE_THREAD_ID ?? "";
    const row = { t: Math.floor(Date.now() / 1e3), session_id: ev.sessionId, acct: a.acct, cfg: a.cfg, source: ev.source, thread };
    mkdirSync(stateRoot(), { recursive: true });
    appendFileSync(join(stateRoot(), "session-acct.jsonl"), JSON.stringify(row) + "\n");
  } catch (e) {
    hookError("session-acct", e);
  }
  return "";
}
export {
  CODEX_ACCT,
  main
};
//# sourceMappingURL=session-acct-PYJLNEFP.mjs.map
