#!/usr/bin/env node
import {
  hookError
} from "../chunks/chunk-JUWPWXLU.mjs";
import {
  replyLanguage
} from "../chunks/chunk-AI24R4OH.mjs";
import {
  moduleOn
} from "../chunks/chunk-7GRMYZ55.mjs";
import {
  PM,
  addContext,
  platformOf,
  readHookEvent,
  replyIsRead,
  role,
  sticky
} from "../chunks/chunk-I4GEWSOI.mjs";

// plugins/agent-pm-kit/lib/language-note.ts
function main(platform) {
  try {
    const lang = replyLanguage();
    if (lang && replyIsRead(platform)) {
      const ev = readHookEvent(platform);
      if (role(ev) === PM) {
        const note = ev.event === "UserPromptSubmit" ? `Closing message of this turn: ${lang}.` : `Write the closing message of every turn in ${lang}.${moduleOn("language") ? " Briefs and messages to workers stay English." : ""} Text between tool calls is not checked.`;
        addContext(ev, sticky("language-note", PM, note));
      }
    }
  } catch (e) {
    hookError("language-note", e);
  }
}

// plugins/agent-pm-kit/hooks/language-note.mjs
main(platformOf(process.argv));
//# sourceMappingURL=language-note.mjs.map
