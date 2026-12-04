// SPDX-License-Identifier: MIT
// Manager-request gate of the project state (README graph-state Q8), PM sessions of an adopted project (ledger `adopt` row); otherwise no output, no block. Workers have no manager messages.
// stop (Stop): blocks every Stop while a manager message since the `adopt` point has no ledger `msg` row (sticky.managerMessages minus recorded keys); `stop_hook_active` is ignored on purpose: no escape, a manager interrupt ends a loop (P0b Items 7-9).
// prompt (UserPromptSubmit): injects the current message's key as additionalContext, found by the same managerMessages the Stop gate uses (sticky.promptMessage), so the PM can record in the same turn. No record yet / not a manager message -> no hint; Stop blocks once.
// pending <transcript> (CLI): the unrecorded keys, one per line, for `docs_state.py show --clean --messages <keys>` (the PM's clean-point check, no hook payload). Run from inside the project.
// Failure policy: any error in a hook mode -> exit 0, logged (lib/hook-errors.mjs): the gate fails open, visibly.
// Usage: node project-state.mjs stop|prompt < hook-payload.json ; node project-state.mjs pending <transcript.jsonl>
import { existsSync } from "node:fs";
import { hookError } from "../lib/hook-errors.mjs";
import { docsPaths, projectRoot } from "../lib/paths.mjs";
import { readLedger } from "./dispatch-log.mjs";
import { PM, addContext, block, isDirectRun, managerMessages, promptMessage, readPayload, role, sticky } from "./sticky.mjs";

const REASON_TEXT_CHARS = 80; // enough to recognise the message in the block reason, not to restate it
const REC_SHAPE = '{"msgs": {"<key>": null | [{"text": "<request, one line>", "at": "<node>", "record": "<decision line>"}]}}';

/** {rows, since} of the project at cwd when it is adopted, else null: `since` = the `adopt` row's ts, the first message the gate checks. */
export function adoption(cwd) {
  const root = projectRoot(cwd);
  if (root === null || !existsSync(docsPaths(root).privateDir)) return null;
  const rows = readLedger(docsPaths(root).ledger);
  const adopt = rows.find((r) => r.t === "adopt");
  return adopt ? { rows, since: adopt.ts } : null;
}

/** Manager messages since `since` whose key has no ledger `msg` row, in transcript order. */
export function unrecorded(transcriptPath, rows, since) {
  const recorded = new Set(rows.filter((r) => r.t === "msg").map((r) => r.key));
  return managerMessages(transcriptPath, since).filter((m) => !recorded.has(m.key));
}

/** The Stop block reason: the missing keys with the start of each message, and the `rec` input shape. */
export function blockReason(missing) {
  const list = missing.map((m) => `${m.key} ${JSON.stringify(m.text.replace(/\s+/g, " ").slice(0, REASON_TEXT_CHARS))}`).join("; ");
  return `unrecorded manager messages: ${list}. Record them now with one docs_state.py rec call (stdin JSON, a key per message, null = plain acknowledgement): ${REC_SHAPE}`;
}

function handle(mode, p) {
  if (role(p) !== PM) return;
  const a = adoption(p.cwd ?? process.cwd());
  if (!a) return;
  if (mode === "stop") {
    const missing = unrecorded(p.transcript_path, a.rows, a.since);
    if (missing.length) block(blockReason(missing));
    return;
  }
  const m = promptMessage(p.transcript_path, a.since, p);
  if (m) addContext("UserPromptSubmit", sticky("project-state", PM, `manager message key ${m.key}: record it with docs_state.py rec in this turn (the Stop gate blocks until every message key is recorded).`));
}

function pending(transcript) {
  if (!transcript) throw new Error("usage: project-state.mjs pending <transcript.jsonl>");
  const a = adoption(process.cwd());
  if (a) process.stdout.write(unrecorded(transcript, a.rows, a.since).map((m) => `${m.key}\n`).join(""));
}

if (isDirectRun(import.meta.url)) {
  const [mode, arg] = process.argv.slice(2);
  try {
    if (mode === "pending") pending(arg);
    else if (mode === "stop" || mode === "prompt") handle(mode, readPayload());
    else throw new Error(`unknown mode ${mode}`);
  } catch (e) {
    hookError(`project-state ${mode}`, e);
    if (mode === "pending") process.exitCode = 1; // a CLI reports its failure; a hook never fails the session
  }
}
