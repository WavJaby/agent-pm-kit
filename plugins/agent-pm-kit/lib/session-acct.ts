// SPDX-License-Identifier: MIT
// SessionStart hook: appends {t, session_id, acct, cfg, source, thread} to <state>/session-acct.jsonl so quota tools can attribute each transcript to the account it ran under.
// Needed because config dirs may share one projects dir, so a transcript's path does not name its account. acct/cfg = lib/account.mjs current() (same key as usage-log rows).
// thread = T3CODE_THREAD_ID ('' outside T3): a delegated child's id starts with thread:delegated-task:, quota_lib tells delegated children apart by it.
// Every source (startup/resume/clear/compact) logs a row: a resumed session may run under another config dir than it started in. Never fails the session; an error is logged (lib/hook-errors.ts).
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { current } from "./account-core.ts";
import { hookError } from "./hook-errors.ts";
import { stateRoot } from "./paths.ts";
import type { ClaudeHookInput } from "./sticky.ts";
import type { PlatformName } from "./platform/types.ts";

export function main(_platform: PlatformName): void {
  try {
    const p = JSON.parse(readFileSync(0, "utf8") || "{}") as ClaudeHookInput;
    const a = current();
    const thread = process.env.AGENT_PM_KIT_WORKER ? `thread:delegated-task:worker-run:${process.env.AGENT_PM_KIT_WORKER}` : process.env.T3CODE_THREAD_ID ?? "";
    const row = { t: Math.floor(Date.now() / 1000), session_id: p.session_id ?? null, acct: a.acct, cfg: a.cfg, source: p.source ?? null, thread };
    mkdirSync(stateRoot(), { recursive: true });
    appendFileSync(join(stateRoot(), "session-acct.jsonl"), JSON.stringify(row) + "\n"); // one write per row: O_APPEND keeps concurrent rows whole
  } catch (e) {
    hookError("session-acct", e);
  }
}
