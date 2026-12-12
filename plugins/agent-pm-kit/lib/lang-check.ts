// SPDX-License-Identifier: MIT
// Stop hook: blocks once when the closing message is in the wrong language for the role (PM -> reply_language, Worker -> English), judged by the Han share of its prose letters (lib/cjk.ts).
// Worker side only while rule module `language` is on (lib/modules.ts): English for workers is that module's rule. Runs only for a zh* reply_language: the thresholds were measured on zh vs English, and a Latin-script language cannot be told from English by script share. Unset or other -> silent.
// Fires at most once per stop chain: stop_hook_active -> silent. Print-mode script (replyIsRead) -> silent: a block would replace its output. Any error -> exit 0 and a hook-errors.log row (lib/hook-errors.ts), never blocks.
// Counter: one JSON line per block in <state>/lang-check.jsonl (numbers + session id, no text); src says which input was judged.
// Usage: node hooks/lang-check.mjs [--log PATH] < hook-payload.json
// Importable: languageVerdict / languageBlock own the scoring and thresholds. Importing runs nothing.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PM, WORKER, block, replyIsRead, role, sticky } from "./sticky.ts";
import { cjkShare } from "./cjk.ts";
import { hookError } from "./hook-errors.ts";
import { moduleOn } from "./modules.ts";
import { replyLanguage } from "./options.ts";
import { stateRoot } from "./paths.ts";
import { readHookEvent } from "./platform/index.ts";
import type { PlatformName } from "./platform/types.ts";

// Basis (both thresholds): 19,268 past closing messages, 4,363 transcripts, 2026-08..11, >= 4 letters, scored against an independent per-sentence label.
// Both roles are bimodal with a near-empty valley at share .05-.3; the threshold sits inside it.
// PM: 0.15 = 0 false blocks / 13,253 zh replies, catches 1,337 / 1,692 labelled wrong; .3 adds 13 catches for 6 false blocks, .4 costs 105.
const PM_MIN_SHARE = 0.15;
// Worker: 0.25 = highest value still catching all 146 labelled wrong; 4 false blocks / 2,593 English reports.
const WORKER_MAX_SHARE = 0.25;
// The label needs 4 letters, so shorter texts ("OK") have no measured error rate -> not judged.
const MIN_LETTERS = 4;

const NOTE: Record<string, (lang: string, share: string) => string> = {
  [PM]: (lang, s) => `Your closing message is ${s} Chinese by letter count. Rewrite the whole closing message in ${lang}, preserving content, code, paths, names and quotations. Keep every later closing message in this session in ${lang}, even after English tool output, worker reports or hook text. If the Manager asked for another language or the text must stay verbatim, explain in one sentence in ${lang} and end the turn.`,
  [WORKER]: (_lang, s) => `Your report is ${s} Chinese by letter count. Rewrite the whole report in English, same content; Manager quotations and product strings stay as they are.`,
};

/** zh, zh-TW, zh-Hant-TW ...: the only reply languages this check runs for. */
export const isChinese = (lang: string): boolean => /^zh(-|$)/i.test(lang);

/** {letters, share, reason} when text is wrong for role r under reply language lang; undefined when right, under MIN_LETTERS, no rule for r, or lang is not zh*. Pure. */
export function languageVerdict(text: string, r: string, lang = replyLanguage()): { letters: number; share: number; reason: string } | undefined {
  if (!NOTE[r] || !isChinese(lang)) return undefined;
  const { letters, share: measuredShare } = cjkShare(text);
  const share = measuredShare as number;
  const wrong = letters >= MIN_LETTERS && (r === PM ? share < PM_MIN_SHARE : share > WORKER_MAX_SHARE);
  return wrong ? { letters, share, reason: sticky("lang-check", r, NOTE[r](lang, `${Math.round(share * 100)} %`)) } : undefined;
}

/** Sticky block reason for a wrong-language text, else undefined. */
export function languageBlock(text: string, r: string, lang = replyLanguage()): string | undefined {
  return languageVerdict(text, r, lang)?.reason;
}

/** Last assistant text in the transcript. Fallback only: the file may lag behind the Stop event; the payload's last_assistant_message does not. */
function lastText(path: string): string {
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.includes('"assistant"')) continue;
    let o;
    try { o = JSON.parse(lines[i]!); } catch { continue; }
    if (o.type !== "assistant" || !Array.isArray(o.message?.content)) continue;
    const t = o.message.content.filter((x: any) => x.type === "text").map((x: any) => x.text).join("\n").trim();
    if (t) return t;
  }
  return "";
}

/** Entry body (hooks/lang-check.mjs): stdin payload -> at most one block + one counter line. */
export function main(platform: PlatformName) {
  try {
    const p = readHookEvent(platform);
    const lang = replyLanguage(process.env, platform);
    const r = p.stopActive || !replyIsRead(platform) || !isChinese(lang) ? undefined : role(p);
    if (NOTE[r as string] && (r !== WORKER || moduleOn("language"))) {
      const fromPayload = typeof p.lastAssistantText === "string";
      const v = languageVerdict(fromPayload ? p.lastAssistantText : lastText(p.transcript?.ref!), r as string, lang);
      if (v) {
        block(p, v.reason);
        const i = process.argv.indexOf("--log");
        const log = i > 0 ? process.argv[i + 1]! : join(stateRoot(), "lang-check.jsonl");
        mkdirSync(dirname(log), { recursive: true });
        appendFileSync(log, `${JSON.stringify({ t: Math.floor(Date.now() / 1000), session_id: p.sessionId ?? undefined, role: r, share: Number(v.share.toFixed(3)), letters: v.letters, src: fromPayload ? "payload" : "transcript" })}\n`);
      }
    }
  } catch (e) {
    hookError("lang-check", e);
  }
}
