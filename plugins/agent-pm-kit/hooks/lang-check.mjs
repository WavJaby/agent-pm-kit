import "../chunks/chunk-JLRO7XXL.mjs";
import {
  replyLanguage
} from "../chunks/chunk-BNYLRYS2.mjs";
import {
  moduleOn
} from "../chunks/chunk-UHX7G33O.mjs";
import {
  PM,
  WORKER,
  block,
  readPayload,
  replyIsRead,
  role,
  sticky
} from "../chunks/chunk-77LYFTOV.mjs";
import {
  hookError
} from "../chunks/chunk-XFH2R724.mjs";
import {
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/lib/lang-check.mjs
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// plugins/agent-pm-kit/hooks/cjk.mjs
function prose(t) {
  return t.replace(/^[ \t]*(`{3,}|~{3,})[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, " ").replace(/(`+)[^`][\s\S]*?\1/g, " ").replace(/\]\([^)]*\)/g, "] ").replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>)\]]+/gi, " ").replace(/\b[A-Za-z]:[\\/][^\s|)\]，。；、（）「」]*/g, " ").replace(/[A-Za-z0-9_.~@-]*(?:[\\/][A-Za-z0-9_.~@*-]+)+[\\/]?/g, " ").replace(/\[[a-z+]+\]/g, " ").replace(/(?<![\w-])--?[A-Za-z][\w-]*/g, " ").replace(/[A-Za-z0-9]*[_.:#@=][A-Za-z0-9_.:#@=]*[A-Za-z0-9]/g, " ").replace(/\b[A-Za-z]*\d[A-Za-z0-9-]*\b/g, " ").replace(/\b[a-zA-Z]+[A-Z][a-zA-Z]*\b/g, " ");
}
function cjkShare(t) {
  const p = prose(t);
  const cjk = (p.match(new RegExp("\\p{Script=Han}", "gu")) ?? []).length;
  const letters = (p.match(new RegExp("\\p{L}", "gu")) ?? []).length;
  return { cjk, letters, share: letters ? cjk / letters : null };
}

// plugins/agent-pm-kit/lib/lang-check.mjs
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
  const { letters, share } = cjkShare(text);
  const wrong = letters >= MIN_LETTERS && (r === PM ? share < PM_MIN_SHARE : share > WORKER_MAX_SHARE);
  return wrong ? { letters, share, reason: sticky("lang-check", r, NOTE[r](lang, `${Math.round(share * 100)} %`)) } : void 0;
}
function lastText(path) {
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue;
    let o;
    try {
      o = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (o.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
    const t = o.message.content.filter((x) => x.type === "text").map((x) => x.text).join("\n").trim();
    if (t) return t;
  }
  return "";
}
function main() {
  try {
    const p = readPayload();
    const lang = replyLanguage();
    const r = p.stop_hook_active || !replyIsRead() || !isChinese(lang) ? void 0 : role(p);
    if (NOTE[r] && (r !== WORKER || moduleOn("language"))) {
      const fromPayload = typeof p.last_assistant_message === "string";
      const v = languageVerdict(fromPayload ? p.last_assistant_message : lastText(p.transcript_path), r, lang);
      if (v) {
        block(v.reason);
        const i = process.argv.indexOf("--log");
        const log = i > 0 ? process.argv[i + 1] : join(stateRoot(), "lang-check.jsonl");
        mkdirSync(dirname(log), { recursive: true });
        appendFileSync(log, `${JSON.stringify({ t: Math.floor(Date.now() / 1e3), session_id: p.session_id, role: r, share: Number(v.share.toFixed(3)), letters: v.letters, src: fromPayload ? "payload" : "transcript" })}
`);
      }
    }
  } catch (e) {
    hookError("lang-check", e);
  }
}

// plugins/agent-pm-kit/hooks/lang-check.mjs
main();
//# sourceMappingURL=lang-check.mjs.map
