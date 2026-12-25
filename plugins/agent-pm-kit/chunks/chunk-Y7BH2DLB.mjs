import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/options.ts
import fs from "node:fs";
import path from "node:path";
var BCP47 = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;
function readOptions() {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(stateRoot(), "options.json"), "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}
function replyLanguageOf(opts) {
  const v = opts.reply_language;
  const tag = typeof v === "string" ? v.trim() : "";
  return BCP47.test(tag) ? tag : "";
}
var replyLanguage = () => replyLanguageOf(readOptions());

export {
  BCP47,
  readOptions,
  replyLanguageOf,
  replyLanguage
};
//# sourceMappingURL=chunk-Y7BH2DLB.mjs.map
