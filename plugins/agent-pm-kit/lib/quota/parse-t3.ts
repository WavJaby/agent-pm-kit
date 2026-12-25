// SPDX-License-Identifier: MIT
// T3 provider turns -> tokens of one provider instance. The database is live: opened read-only.
// Covers only turns T3 itself ran: the provider's own app or CLI leaves nothing here. usageScope main_agent: sub-agents the provider started inside a turn are not in the turn's tokens (a possible undercount).
// Tokens: inputTokens INCLUDES cached and cache-creation tokens, reasoningTokens are inside outputTokens. Established from Antigravity's own per-call records (conversations/*.db gen_metadata): turn 1 = 31926 + (2698 + 30119 cached) = 64743 = inputTokens, output 104 + 312 = 416 = outputTokens.
// Status: only usageStatus complete carries the whole turn; the others are counted, never added. Time: a turn is one record at its completion.
import fs from "node:fs";
import type { Tokens } from "./parse.ts";
import { epoch } from "./parse.ts";

const BUSY_MS = 5000; // wait for a lock: T3 writes in short transactions
const TURNS = `select t.provider_turn_id id, t.thread_id thread, t.started_at start, t.completed_at end, t.payload_json payload, r.payload_json run
from orchestration_v2_projection_run_attempts a
join orchestration_v2_projection_provider_turns t on t.run_attempt_id = a.attempt_id
join orchestration_v2_projection_runs r on r.run_id = a.run_id
where a.provider_instance_id = ? order by t.started_at, t.provider_turn_id`;
const TITLE = "select title from orchestration_v2_projection_threads where thread_id = ?";
const FIRST = "select payload_json payload from orchestration_v2_projection_messages where thread_id = ? and role = 'user' order by created_at limit 1";

/** t = completion, else start; tokens only when status is complete (T3 does not split cache writes by TTL: all in the 5-minute slot). */
export type T3Turn = { id: string; t: number; thread: string; model: string | null; status: string; tokens: Tokens | null };
export type T3Thread = { title: string; first: string };

function tokensOf(u: Record<string, any>): Tokens {
  const cached = u.cachedInputTokens ?? 0,
    made = u.cacheCreationTokens ?? 0;
  return [u.inputTokens - cached - made, u.outputTokens, cached, made, 0];
}

type Sqlite = typeof import("node:sqlite");
const sqliteOf = (): Sqlite | undefined => process.getBuiltinModule?.("node:sqlite") as Sqlite | undefined; // getBuiltinModule itself: 22.3
/** Why a T3 database that is there cannot be read by this Node; null = it can, or there is none. Opens nothing. */
export const unreadReason = (db: string): string | null => (fs.existsSync(db) && !sqliteOf() ? `T3 usage not read: needs Node 22.13 or newer (node:sqlite), this is ${process.versions.node}` : null);

/** Turns of one provider instance and the threads they belong to (first = the thread's first user message); none without a database.
 *  unread: why a database that is there was not read, null = it was. Node before 22.13 has no node:sqlite: the caller shows the reason, so missing usage never reads as no usage. */
export function loadTurns(db: string, instance: string): { turns: T3Turn[]; threads: Map<string, T3Thread>; unread: string | null } {
  const threads = new Map<string, T3Thread>();
  if (!fs.existsSync(db)) return { turns: [], threads, unread: null };
  const sqlite = process.getBuiltinModule?.("node:sqlite") as typeof import("node:sqlite") | undefined; // getBuiltinModule itself: 22.3
  if (!sqlite) return { turns: [], threads, unread: `T3 usage not read: needs Node 22.13 or newer (node:sqlite), this is ${process.versions.node}` };
  const c = new sqlite.DatabaseSync(db, { readOnly: true });
  try {
    c.exec(`pragma busy_timeout = ${BUSY_MS}`);
    const turns = new Map<string, T3Turn>();
    for (const r of c.prepare(TURNS).all(instance) as Record<string, any>[]) {
      const u = JSON.parse(r.payload).turnTokenUsage ?? {},
        status = u.usageStatus || "none";
      turns.set(r.id, { id: r.id, t: epoch(r.end ?? r.start) ?? 0, thread: r.thread, model: JSON.parse(r.run).modelSelection?.model ?? null, status, tokens: status === "complete" ? tokensOf(u) : null });
    }
    const title = c.prepare(TITLE),
      first = c.prepare(FIRST);
    for (const { thread } of turns.values()) {
      if (threads.has(thread)) continue;
      const msg = first.get(thread) as { payload: string } | undefined;
      threads.set(thread, { title: String((title.get(thread) as { title: unknown } | undefined)?.title ?? ""), first: msg ? (JSON.parse(msg.payload).text ?? "") : "" });
    }
    return { turns: [...turns.values()], threads, unread: null };
  } finally {
    c.close();
  }
}
