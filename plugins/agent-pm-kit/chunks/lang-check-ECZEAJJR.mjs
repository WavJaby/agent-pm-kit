import {
  replyLanguage
} from "./chunk-Y7BH2DLB.mjs";
import {
  moduleOn
} from "./chunk-TVPWLB7Q.mjs";
import {
  PM,
  WORKER,
  blockOutput,
  callEvent,
  replyIsRead,
  role,
  sticky
} from "./chunk-2QVKKKRZ.mjs";
import "./chunk-6RCMHGIC.mjs";
import {
  hookError
} from "./chunk-MSMOFQSU.mjs";
import "./chunk-5IZVCS4I.mjs";
import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";
import "./chunk-FLGC65SR.mjs";

// plugins/agent-pm-kit/lib/lang-check.ts
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

// plugins/agent-pm-kit/lib/cjk.ts
function prose(t) {
  return t.replace(/^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, " ").replace(/(`+)[^`][\s\S]*?\1/g, " ").replace(/\]\([^)]*\)/g, "] ").replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>)\]]+/gi, " ").replace(/\b[A-Za-z]:[\\/][^\s|)\]，。；、（）「」]*/g, " ").replace(/[A-Za-z0-9_.~@-]*(?:[\\/][A-Za-z0-9_.~@*-]+)+[\\/]?/g, " ").replace(/\[[a-z+]+\]/g, " ").replace(/(?<![\w-])--?[A-Za-z][\w-]*/g, " ").replace(/[A-Za-z0-9]*[_.:#@=][A-Za-z0-9_.:#@=]*[A-Za-z0-9]/g, " ").replace(/\b[A-Za-z]*\d[A-Za-z0-9-]*\b/g, " ").replace(/\b[a-zA-Z]+[A-Z][a-zA-Z]*\b/g, " ");
}
function cjkShare(t) {
  const p = prose(t);
  const cjk = (p.match(new RegExp("\\p{Script=Han}", "gu")) ?? []).length;
  const letters = (p.match(new RegExp("\\p{L}", "gu")) ?? []).length;
  return { cjk, letters, share: letters ? cjk / letters : null };
}

// plugins/agent-pm-kit/lib/lang-check.ts
var PM_MIN_SHARE = 0.15;
var WORKER_MAX_SHARE = 0.25;
var MIN_LETTERS = 4;
var NOTE = {
  [PM]: (lang, s) => `Your closing message is ${s} Chinese by letter count. Rewrite the whole closing message in ${lang}, preserving content, code, paths, names and quotations. Keep every later closing message in this session in ${lang}, even after English tool output, worker reports or hook text. If the Manager asked for another language or the text must stay verbatim, explain in one sentence in ${lang} and end the turn.`,
  [WORKER]: (_lang, s) => `Your report is ${s} Chinese by letter count. Rewrite the whole report in English, same content; Manager quotations and product strings stay as they are.`
};
var isChinese = (lang) => /^zh(-|$)/i.test(lang);
function languageVerdict(text, r, lang = replyLanguage()) {
  if (!NOTE[r] || !isChinese(lang)) return void 0;
  const { letters, share: measuredShare } = cjkShare(text);
  const share = measuredShare;
  const wrong = letters >= MIN_LETTERS && (r === PM ? share < PM_MIN_SHARE : share > WORKER_MAX_SHARE);
  return wrong ? { letters, share, reason: sticky("lang-check", r, NOTE[r](lang, `${Math.round(share * 100)} %`)) } : void 0;
}
function languageBlock(text, r, lang = replyLanguage()) {
  return languageVerdict(text, r, lang)?.reason;
}
function main(call) {
  let out = "";
  try {
    const p = callEvent(call);
    const lang = replyLanguage();
    const r = p.stopActive || !replyIsRead(call.platform) || !isChinese(lang) ? void 0 : role(p);
    if (NOTE[r] && (r !== WORKER || moduleOn("language"))) {
      const fromPayload = typeof p.lastAssistantText === "string";
      const v = languageVerdict(fromPayload ? p.lastAssistantText : p.transcript?.lastAssistantText() ?? "", r, lang);
      if (v) {
        out = blockOutput(p, v.reason);
        const i = call.args.indexOf("--log");
        const log = i >= 0 ? call.args[i + 1] : join(stateRoot(), "lang-check.jsonl");
        mkdirSync(dirname(log), { recursive: true });
        appendFileSync(log, `${JSON.stringify({ t: Math.floor(Date.now() / 1e3), session_id: p.sessionId ?? void 0, role: r, share: Number(v.share.toFixed(3)), letters: v.letters, src: fromPayload ? "payload" : "transcript" })}
`);
      }
    }
  } catch (e) {
    hookError("lang-check", e);
  }
  return out;
}
export {
  isChinese,
  languageBlock,
  languageVerdict,
  main
};
//# sourceMappingURL=lang-check-ECZEAJJR.mjs.map
