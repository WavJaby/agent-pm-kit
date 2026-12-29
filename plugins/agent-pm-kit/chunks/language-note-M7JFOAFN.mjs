import {
  replyLanguage
} from "./chunk-Y7BH2DLB.mjs";
import {
  moduleOn
} from "./chunk-HUOHXK5H.mjs";
import {
  PM,
  callEvent,
  contextOutput,
  replyIsRead,
  role,
  sticky
} from "./chunk-ODCB5EOM.mjs";
import "./chunk-NZAMWIVQ.mjs";
import {
  hookError
} from "./chunk-4NKKRRMP.mjs";
import "./chunk-5IZVCS4I.mjs";
import "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/language-note.ts
function main(call) {
  try {
    const lang = replyLanguage();
    if (lang && replyIsRead(call.platform)) {
      const ev = callEvent(call);
      if (role(ev) === PM) {
        const note = ev.event === "UserPromptSubmit" ? `Closing message of this turn: ${lang}.` : `Write the closing message of every turn in ${lang}.${moduleOn("language") ? " Briefs and messages to workers stay English." : ""} Text between tool calls is not checked.`;
        return contextOutput(ev, sticky("language-note", PM, note));
      }
    }
  } catch (e) {
    hookError("language-note", e);
  }
  return "";
}
export {
  main
};
//# sourceMappingURL=language-note-M7JFOAFN.mjs.map
