// SPDX-License-Identifier: MIT
// SessionStart hook: appends {t, session_id, acct, cfg, source, thread} to <state>/session-acct.jsonl so quota tools can attribute each transcript to the account it ran under.
// Needed because config dirs may share one projects dir, so a transcript's path does not name its account. acct/cfg: the platform's Platform.sessionAccount (Codex: its one budget; Antigravity: the model's quota group); none = Claude's login (lib/account-core.ts current()).
// thread = T3CODE_THREAD_ID ('' outside T3): a delegated child's id starts with thread:delegated-task:, quota_lib tells delegated children apart by it.
// Every source (startup/resume/clear/compact) logs a row: a resumed session may run under another config dir than it started in. Never fails the session; an error is logged (lib/hook-errors.ts).
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { current } from "./account-core.ts";
import { hookError } from "./hook-errors.ts";
import { stateRoot } from "./paths.ts";
import { platformAdapter, callEvent } from "./platform/index.ts";
import type { HookCall, HookEvent, PlatformName } from "./platform/types.ts";

export { CODEX_ACCT } from "./platform/codex.ts"; // tests/test_parity.py imports it from here

function account(platform: PlatformName, ev: HookEvent): { acct: string | null; cfg: string } {
  return platformAdapter(platform).sessionAccount?.(ev) ?? current();
}

export function main(call: HookCall): string {
  try {
    const ev = callEvent(call);
    const a = account(call.platform, ev);
    const thread = process.env.AGENT_PM_KIT_WORKER ? `thread:delegated-task:worker-run:${process.env.AGENT_PM_KIT_WORKER}` : process.env.T3CODE_THREAD_ID ?? "";
    const row = { t: Math.floor(Date.now() / 1000), session_id: ev.sessionId, acct: a.acct, cfg: a.cfg, source: ev.source, thread };
    mkdirSync(stateRoot(), { recursive: true });
    appendFileSync(join(stateRoot(), "session-acct.jsonl"), JSON.stringify(row) + "\n"); // one write per row: O_APPEND keeps concurrent rows whole
  } catch (e) {
    hookError("session-acct", e);
  }
  return "";
}
