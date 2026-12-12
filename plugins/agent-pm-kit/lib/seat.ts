// SPDX-License-Identifier: MIT
// Seat of a Claude session: its T3 thread unless that is a delegated child's, else the session id; null for a legacy (8-char) or absent id.
// Twin of _project.seat (Python): both read <state>/session-acct.jsonl (hooks/session-acct.mjs); tests/test_parity.py holds both to one fixture.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stateRoot } from "./paths.ts";

export const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i; // = _project.SESSION_ID
export const T3_DELEGATED = "thread:delegated-task:"; // = _project.T3_DELEGATED = quota_lib.T3_DELEGATED_PREFIX

type AcctRow = { session_id?: unknown; thread?: unknown; [key: string]: unknown };

// session-acct rows in file order; absent file -> none, a torn or non-object line is skipped
export function acctRows(file: string = join(stateRoot(), "session-acct.jsonl")): AcctRow[] {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const rows: AcctRow[] = [];
  for (const line of text.split("\n")) {
    try {
      const row = line.trim() ? JSON.parse(line) : null;
      if (row && typeof row === "object" && !Array.isArray(row)) rows.push(row);
    } catch {
      // torn line: skipped
    }
  }
  return rows;
}

// -> the seat of `session` (see _project.seat); `file` defaults to the state root's session-acct.jsonl
export function seat(session: unknown, file?: string): string | null {
  if (typeof session !== "string" || !SESSION_ID.test(session)) return null;
  const row = acctRows(file).find((r) => r.session_id === session && typeof r.thread === "string" && r.thread);
  const thread = row ? row.thread as string : "";
  return thread && !thread.startsWith(T3_DELEGATED) ? thread : session;
}
