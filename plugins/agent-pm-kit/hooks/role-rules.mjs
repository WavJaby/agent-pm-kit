// SPDX-License-Identifier: MIT
// SessionStart hook: the rules of this session's role, installed in <state>/rules/pm/ or worker/; only shared/ is global (setup.py apply). Own hook, not part of session-note: the note limit then holds for the rules alone.
// hooks.json matcher: startup, clear, compact. Not resume: the transcript still holds the copy, a second one only adds tokens.
// Silent when this config dir does not load the rules (declined, never set up), and on a pre-split install (the global set still holds every role's rules).
// Native role agent: SubagentStart, session-note.mjs. Never fails the session; an error is logged.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hookError } from "../lib/hook-errors.ts";
import { claudeImported, moduleOn, setupRecord } from "../lib/modules.ts";
import { stateRoot } from "../lib/paths.ts";
import { NOTE_MAX, audienceRules, fitRules, preSplit } from "../lib/rules.mjs";
import { WORKER, addContext, readPayload, role, sticky } from "../lib/sticky.ts";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

try {
  const p = readPayload();
  if (claudeImported() && !preSplit(setupRecord())) {
    const r = role(p);
    const open = "Your role's rules, part of the global rules:\n\n";
    const rules = audienceRules(ROOT, stateRoot(), r === WORKER ? "worker" : "pm", (n) => moduleOn(n));
    const max = NOTE_MAX - sticky("role-rules", r, open).length;
    addContext("SessionStart", sticky("role-rules", r, open + fitRules(rules, max)));
  }
} catch (e) {
  hookError("role-rules", e);
}
