import "../chunks/chunk-QRL2HICK.mjs";
import {
  replyLanguage
} from "../chunks/chunk-BNYLRYS2.mjs";
import {
  moduleOn
} from "../chunks/chunk-W4CLDRXK.mjs";
import {
  PM,
  addContext,
  readPayload,
  replyIsRead,
  role,
  sticky
} from "../chunks/chunk-QYZN64HG.mjs";
import {
  hookError
} from "../chunks/chunk-GVTM2T3B.mjs";

// plugins/agent-pm-kit/hooks/language-note.mjs
try {
  const lang = replyLanguage();
  if (lang && replyIsRead()) {
    const payload = readPayload();
    if (role(payload) === PM) {
      const event = payload.hook_event_name;
      const note = event === "UserPromptSubmit" ? `Closing message of this turn: ${lang}.` : `Write the closing message of every turn in ${lang}.${moduleOn("language") ? " Briefs and messages to workers stay English." : ""} Text between tool calls is not checked.`;
      addContext(event, sticky("language-note", PM, note));
    }
  }
} catch (e) {
  hookError("language-note", e);
}
//# sourceMappingURL=language-note.mjs.map
