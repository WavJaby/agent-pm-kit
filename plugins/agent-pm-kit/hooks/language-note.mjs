// SPDX-License-Identifier: MIT
// SessionStart (startup, resume, clear, compact): full reply_language note. UserPromptSubmit: repeat one line because 42 of 111 PM Stop blocks since 2026-11-24 came within three turns of the previous block.
// Valid reply_language tags get both notes (Stop checks zh* only). PM only; print mode and an unset language are silent. The full note mentions worker English only while rule module `language` is on.
import { PM, addContext, readPayload, replyIsRead, role, sticky } from "../lib/sticky.ts";
import { hookError } from "../lib/hook-errors.ts";
import { moduleOn } from "../lib/modules.ts";
import { replyLanguage } from "../lib/options.ts";

try {
  const lang = replyLanguage();
  if (lang && replyIsRead()) {
    const payload = readPayload();
    if (role(payload) === PM) {
      const event = payload.hook_event_name;
      const note = event === "UserPromptSubmit"
        ? `Closing message of this turn: ${lang}.`
        : `Write the closing message of every turn in ${lang}.${moduleOn("language") ? " Briefs and messages to workers stay English." : ""} Text between tool calls is not checked.`;
      addContext(event, sticky("language-note", PM, note));
    }
  }
} catch (e) {
  hookError("language-note", e);
}
