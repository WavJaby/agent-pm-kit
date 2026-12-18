// SPDX-License-Identifier: MIT
// SessionStart hook: the rules of this session's role, installed in <state>/rules/pm/ or worker/; only shared/ is global (setup.py apply). Own hook, not part of session-note: the note limit then holds for the rules alone.
// hooks.json matcher: startup, clear, compact. Not resume: the transcript still holds the copy, a second one only adds tokens.
// Silent when this config dir does not load the rules (declined, never set up), and on a pre-split install (the global set still holds every role's rules).
// Claude: its config link reaches <state>/rules/shared; Codex / Antigravity: setup.json platforms.<p> import (global rules hold shared/, this hook the role's own audience).
// Native role agent: SubagentStart, session-note.mjs. Never fails the session; an error is logged.
import { hookError } from "./hook-errors.ts";
import { claudeImported, moduleOn, platformImported, setupRecord } from "./modules.ts";
import { stateRoot } from "./paths.ts";
import { pluginRoot } from "./plugin-root.ts";
import { NOTE_MAX, audienceRules, fitRules, preSplit } from "./rules.ts";
import { WORKER, addContext, role, sticky } from "./sticky.ts";
import { readHookEvent } from "./platform/index.ts";
import type { PlatformName } from "./platform/types.ts";

export function main(entryUrl: string, platform: PlatformName): void {
  try {
    const root = pluginRoot(entryUrl);
    const ev = readHookEvent(platform);
    const imported = platform === "claude" ? claudeImported() : platformImported(platform);
    if (imported && !preSplit(setupRecord())) {
      const r = role(ev);
      const open = "Your role's rules, part of the global rules:\n\n";
      const rules = audienceRules(root, stateRoot(), r === WORKER ? "worker" : "pm", (n) => moduleOn(n));
      const max = NOTE_MAX - sticky("role-rules", r, open).length;
      addContext({ platform: ev.platform, event: "SessionStart" }, sticky("role-rules", r, open + fitRules(rules, max)));
    }
  } catch (e) {
    hookError("role-rules", e);
  }
}
