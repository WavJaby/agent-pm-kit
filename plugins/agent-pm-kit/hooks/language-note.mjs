// SPDX-License-Identifier: MIT
// SessionStart hook (startup, resume, clear, compact): names the closing-message language (userConfig reply_language) once; lang-check.mjs guards every Stop for zh* only (any other language: this note, no check). Unset -> no output at all (lib/options.mjs).
// PM only: workers and print-mode scripts get nothing. The workers-stay-English sentence only while rule module `language` is on (lib/modules.mjs). Was per prompt: the same line every turn cost context and the Stop check already enforces it.
import { PM, addContext, readPayload, replyIsRead, role, sticky } from "./sticky.mjs";
import { hookError } from "../lib/hook-errors.mjs";
import { moduleOn } from "../lib/modules.mjs";
import { replyLanguage } from "../lib/options.mjs";

try {
  const lang = replyLanguage();
  if (lang && replyIsRead() && role(readPayload()) === PM)
    addContext("SessionStart", sticky("language-note", PM, `Write the closing message of every turn in ${lang}.${moduleOn("language") ? " Briefs and messages to workers stay English." : ""} Text between tool calls is not checked.`));
} catch (e) {
  hookError("language-note", e);
}
