// SPDX-License-Identifier: MIT
// SessionStart hook (startup, resume, clear, compact): names the closing-message language (userConfig reply_language) once; lang-check.mjs guards every Stop. Unset -> no output at all (lib/options.mjs).
// PM only: workers and print-mode scripts get nothing. Was per prompt: the same line every turn cost context and the Stop check already enforces it.
import { PM, addContext, readPayload, replyIsRead, role, sticky } from "./sticky.mjs";
import { hookError } from "../lib/hook-errors.mjs";
import { replyLanguage } from "../lib/options.mjs";

try {
  const lang = replyLanguage();
  if (lang && replyIsRead() && role(readPayload()) === PM)
    addContext("SessionStart", sticky("language-note", PM, `Write the closing message of every turn in ${lang}. Briefs and messages to workers stay English. Text between tool calls is not checked.`));
} catch (e) {
  hookError("language-note", e);
}
