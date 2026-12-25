// SPDX-License-Identifier: MIT
// SessionStart (startup, resume, clear, compact): full reply_language note. UserPromptSubmit: repeat one line because 42 of 111 PM Stop blocks since 2026-11-24 came within three turns of the previous block.
// Valid reply_language tags get both notes (Stop checks zh* only). PM only; print mode and an unset language are silent. The full note mentions worker English only while rule module `language` is on.
import { hookError } from "./hook-errors.ts";
import { moduleOn } from "./modules.ts";
import { replyLanguage } from "./options.ts";
import { callEvent } from "./platform/index.ts";
import type { HookCall } from "./platform/types.ts";
import { PM, contextOutput, replyIsRead, role, sticky } from "./sticky.ts";

export function main(call: HookCall): string {
  try {
    const lang = replyLanguage();
    if (lang && replyIsRead(call.platform)) {
      const ev = callEvent(call);
      if (role(ev) === PM) {
        const note = ev.event === "UserPromptSubmit"
          ? `Closing message of this turn: ${lang}.`
          : `Write the closing message of every turn in ${lang}.${moduleOn("language") ? " Briefs and messages to workers stay English." : ""} Text between tool calls is not checked.`;
        return contextOutput(ev, sticky("language-note", PM, note));
      }
    }
  } catch (e) {
    hookError("language-note", e);
  }
  return "";
}
