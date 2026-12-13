// SPDX-License-Identifier: MIT
// SessionStart hook: appends {t, session_id, acct, cfg, source, thread} to <state>/session-acct.jsonl so quota tools can attribute each transcript to the account it ran under.
// Needed because config dirs may share one projects dir, so a transcript's path does not name its account. acct/cfg (same keys as usage-log rows): Claude = lib/account.mjs current(); Codex = its one budget + CODEX_HOME's dir name.
// thread = T3CODE_THREAD_ID ('' outside T3): a delegated child's id starts with thread:delegated-task:, quota_lib tells delegated children apart by it.
// Every source (startup/resume/clear/compact) logs a row: a resumed session may run under another config dir than it started in. Never fails the session; an error is logged (lib/hook-errors.ts).
import { appendFileSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { current } from "./account-core.ts";
import { hookError } from "./hook-errors.ts";
import { stateRoot } from "./paths.ts";
import { dispatchedPlatform, readHookEvent } from "./platform/index.ts";
import type { PlatformName } from "./platform/types.ts";

// quota_lib.CODEX_ACCT (tests/test_parity.py): one Codex account per CODEX_HOME, no account id -> the budget key quota_status and route use.
export const CODEX_ACCT = "codex";

function account(platform: PlatformName): { acct: string | null; cfg: string } {
  return platform === "codex" ? { acct: CODEX_ACCT, cfg: basename(dispatchedPlatform(platform)!.configDir()) } : current();
}

export function main(platform: PlatformName): void {
  try {
    const ev = readHookEvent(platform);
    const a = account(platform);
    const thread = process.env.AGENT_PM_KIT_WORKER ? `thread:delegated-task:worker-run:${process.env.AGENT_PM_KIT_WORKER}` : process.env.T3CODE_THREAD_ID ?? "";
    const row = { t: Math.floor(Date.now() / 1000), session_id: ev.sessionId, acct: a.acct, cfg: a.cfg, source: ev.source, thread };
    mkdirSync(stateRoot(), { recursive: true });
    appendFileSync(join(stateRoot(), "session-acct.jsonl"), JSON.stringify(row) + "\n"); // one write per row: O_APPEND keeps concurrent rows whole
  } catch (e) {
    hookError("session-acct", e);
  }
}
