// SPDX-License-Identifier: MIT
// SessionStart hook: the rules of this session's role, installed in <state>/rules/pm/ or worker/; only shared/ is global (setup.mjs apply). Own hook, not part of session-note: the note limit then holds for the rules alone.
// Matcher (lib/hook-handlers.ts): startup, clear, compact. Not resume: the transcript still holds the copy, a second one only adds tokens.
// Silent when this config dir does not load the rules (declined, never set up).
// Claude: its config link reaches <state>/rules/shared; Codex / Antigravity: setup.json platforms.<p> import (global rules hold shared/, this hook the role's own audience).
// Native role agent: SubagentStart, session-note.mjs. Never fails the session; an error is logged.
import { hookError } from "./hook-errors.ts";
import { claudeImported, moduleOn, platformImported } from "./modules.ts";
import { stateRoot } from "./paths.ts";
import { PLUGIN_ROOT } from "./plugin-root.ts";
import { NOTE_MAX, audienceRules, fitRules } from "./rules.ts";
import { WORKER, contextOutput, role, sticky } from "./sticky.ts";
import { callEvent, platformAdapter } from "./platform/index.ts";
import type { HookCall } from "./platform/types.ts";

export function main(call: HookCall): string {
  try {
    const root = PLUGIN_ROOT;
    const ev = callEvent(call);
    const imported = call.platform === "claude" ? claudeImported() : platformImported(call.platform);
    if (imported) {
      const adapter = platformAdapter(ev.platform);
      const r = role(ev);
      // alwaysWorker: the role is assumed, not seen; the person's own session there has no brief
      const open = adapter.alwaysWorker ? "The worker start note and the worker rules (section Worker) apply only when your first message holds a `Role:` line. Without one, work for the user directly under the other rules.\n\n" : "Your role's rules, part of the global rules:\n\n";
      const on = (n: string) => moduleOn(n);
      const own = audienceRules(root, stateRoot(), r === WORKER ? "worker" : "pm", on);
      const rules = adapter.sharedRulesByHook ? [...own, ...audienceRules(root, stateRoot(), "shared", on)] : own;
      const max = (adapter.sessionNoteMax ?? NOTE_MAX) - sticky("role-rules", r, open).length;
      return contextOutput({ platform: ev.platform, event: "SessionStart" }, sticky("role-rules", r, open + fitRules(rules, max, adapter.sharedRulesByHook ? own.length : 0)));
    }
  } catch (e) {
    hookError("role-rules", e);
  }
  return "";
}
