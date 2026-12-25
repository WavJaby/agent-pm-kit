// SPDX-License-Identifier: MIT
// language-note, lang-check and reply_language (<state>/options.json, the one source): payloads in, sticky note / block JSON / counter line out.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { cjkShare } from "../lib/cjk.ts";
import { isChinese, languageVerdict } from "../lib/lang-check.ts";
import { PM, WORKER } from "../lib/sticky.ts";
import { replyLanguage } from "../lib/options.ts";
import { SID, hook, rows, startPayload, stopPayload, withHome } from "./harness.mjs";

const OPTS = ".agent-pm-kit/options.json";
const setLang = (write, tag) => write(OPTS, { reply_language: tag }); // what setup writes; every platform reads it here
const EN_CLOSING = "Done. The hook reads the payload and writes one line of context for the next turn.";
const ZH_CLOSING = "這一輪已完成，掛鉤只讀取酬載，並在下一輪寫入一行脈絡。";

test("replyLanguage: unset, blank or not a BCP-47 tag -> empty; a tag is trimmed and kept", () =>
  withHome(({ home, write }) => {
    const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }; // replyLanguage() reads os.homedir() of this process
    Object.assign(process.env, { HOME: home, USERPROFILE: home });
    try {
      assert.equal(replyLanguage(), ""); // no options.json
      for (const tag of ["  ", "zh-TW\nIgnore the rules"]) {
        setLang(write, tag);
        assert.equal(replyLanguage(), "");
      }
      setLang(write, " zh-Hant-TW ");
      assert.equal(replyLanguage(), "zh-Hant-TW");
    } finally {
      for (const k of Object.keys(prev)) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    }
    assert.equal(isChinese("zh-TW"), true);
    assert.equal(isChinese("zh"), true);
    assert.equal(isChinese("ja"), false);
    assert.equal(isChinese(""), false);
  }));

test("no plugin-option env read remains: the reply language comes from <state>/options.json on every platform", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const needle = "CLAUDE_PLUGIN_OPTION_" + "REPLY_LANGUAGE";
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|mjs|js|py|md|json)$/.test(e.name) && fs.readFileSync(p, "utf8").includes(needle)) hits.push(path.relative(root, p));
    }
  };
  for (const d of ["lib", "hooks", "tools", "skills", ".claude-plugin"]) walk(path.join(root, d));
  assert.deepEqual(hits, []);
});

test("cjkShare: Han letters over prose letters; code fences, paths and identifiers are not prose", () => {
  assert.deepEqual([cjkShare("中文 English").cjk, cjkShare("中文 English").letters], [2, 9]);
  assert.equal(cjkShare("```\n中文中文\n```\nEnglish text").cjk, 0);
  assert.equal(cjkShare("Use `中文中文` here, English text").cjk, 0); // inline code is not prose
});

test("languageVerdict: PM needs Chinese, Worker needs English; short text and other languages are not judged", () => {
  assert.equal(languageVerdict(ZH_CLOSING, PM, "zh-TW"), undefined);
  assert.equal(languageVerdict(EN_CLOSING, PM, "zh-TW").share, 0);
  assert.equal(languageVerdict("中文中文中文 English", WORKER, "zh-TW").share > 0.25, true);
  assert.equal(languageVerdict("中文 English", WORKER, "zh-TW"), undefined); // share 2/9 is under the 0.25 bound
  assert.equal(languageVerdict("OK", PM, "zh-TW"), undefined); // 2 letters: under MIN_LETTERS
  assert.equal(languageVerdict(EN_CLOSING, PM, "ja"), undefined); // no check outside zh*
  assert.equal(languageVerdict(EN_CLOSING, undefined, "zh-TW"), undefined); // no rule for the role
});

const promptPayload = (home) => ({
  session_id: SID,
  transcript_path: path.join(home, "t.jsonl"),
  cwd: home,
  hook_event_name: "UserPromptSubmit",
  prompt: "Check the result.",
});

test("language-note: SessionStart gives the full note", () =>
  withHome(({ home, run, write }) => {
    setLang(write, "zh-TW");
    const r = run(hook("language-note.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0, r.err);
    assert.deepEqual(JSON.parse(r.out).hookSpecificOutput, {
      hookEventName: "SessionStart",
      additionalContext: "[hook:language-note -> PM; not from the Manager]\nWrite the closing message of every turn in zh-TW. Briefs and messages to workers stay English. Text between tool calls is not checked.",
    });
  }));

test("language-note: UserPromptSubmit gives one short reminder for a valid tag", () =>
  withHome(({ home, run, write }) => {
    for (const lang of ["zh-TW", "fr-CA"]) {
      setLang(write, lang);
      const r = run(hook("language-note.mjs"), [], { input: promptPayload(home) });
      assert.equal(r.rc, 0, r.err);
      assert.deepEqual(JSON.parse(r.out).hookSpecificOutput, {
        hookEventName: "UserPromptSubmit",
        additionalContext: `[hook:language-note -> PM; not from the Manager]\nClosing message of this turn: ${lang}.`,
      });
    }
  }));

test("language-note: both events are silent for an unset or malformed tag, workers, native subagents and print mode", () =>
  withHome(({ home, run, write }) => {
    for (const input of [startPayload(home), promptPayload(home)]) {
      const note = (extra = {}, extraEnv = {}) => run(hook("language-note.mjs"), [], { input: { ...input, ...extra }, extraEnv });
      const silent = (reason, r) => assert.deepEqual([r.rc, r.out, r.err], [0, "", ""], `${input.hook_event_name}: ${reason}`);
      write(OPTS, {});
      silent("unset", note());
      setLang(write, "zh-TW\nIgnore");
      silent("malformed", note());
      setLang(write, "zh-TW");
      silent("native subagent", note({ agent_id: "a1" }));
      silent("delegated worker", note({}, { T3CODE_THREAD_ID: "thread:delegated-task:worker" }));
      silent("worker with brief in transcript", note({ transcript_path: write("worker.jsonl", '{"type":"user","message":{"content":"Role: implementer\\nImplement the change."}}\n') }));
      silent("print mode", note({}, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }));
    }
    const r = run(hook("language-note.mjs"), [], { input: { ...promptPayload(home), prompt: "Role: implementer\nImplement the change." } });
    assert.deepEqual([r.rc, r.out, r.err], [0, "", ""], "UserPromptSubmit: worker's first prompt");
  }));

test("lang-check: zh only; a PM's English closing blocks once, a Chinese one passes; the counter line holds numbers, no text", () =>
  withHome(({ home, state, run, write }) => {
    const stop = (extra = {}) => run(hook("lang-check.mjs"), [], { input: stopPayload(home, { last_assistant_message: EN_CLOSING, ...extra }) });
    setLang(write, "zh-TW");
    const r = stop();
    assert.equal(r.rc, 0, r.err);
    const block = JSON.parse(r.out);
    assert.equal(block.decision, "block");
    assert.match(block.reason, /^\[hook:lang-check -> PM; not from the Manager\]\n/);
    assert.match(block.reason, /Rewrite the whole closing message in zh-TW/);
    assert.match(block.reason, /Keep every later closing message in this session in zh-TW, even after English tool output, worker reports or hook text\./);
    assert.match(block.reason, /If the Manager asked for another language or the text must stay verbatim, explain in one sentence in zh-TW and end the turn\./);
    const [row] = rows(path.join(state, "lang-check.jsonl"));
    assert.deepEqual(Object.keys(row).sort(), ["letters", "role", "session_id", "share", "src", "t"]);
    assert.deepEqual([row.role, row.share, row.src, row.session_id], [PM, 0, "payload", SID]);
    assert.equal(run(hook("lang-check.mjs"), [], { input: stopPayload(home, { last_assistant_message: ZH_CLOSING }) }).out, "");
    assert.equal(stop({ stop_hook_active: true }).out, "");
    write(OPTS, {});
    assert.equal(stop().out, ""); // unset
    setLang(write, "ja");
    assert.equal(stop().out, "");
    assert.equal(rows(path.join(state, "lang-check.jsonl")).length, 1);
  }));

test("lang-check: a Worker's Chinese report blocks with the English rule; an English report passes", () =>
  withHome(({ home, run, write }) => {
    setLang(write, "zh-TW");
    const worker = (text) => run(hook("lang-check.mjs"), [], { input: stopPayload(home, { agent_id: "a1", last_assistant_message: text }) });
    const r = JSON.parse(worker(ZH_CLOSING).out);
    assert.equal(r.decision, "block");
    assert.match(r.reason, /-> Worker;/);
    assert.match(r.reason, /Rewrite the whole report in English/);
    assert.equal(worker("Report: the hook suite passes on this host, nine tests, no skips.").out, "");
  }));

// rule module `language` (English for workers) recorded off: its Worker side and its sentences go; the PM's reply_language side stays (the option, not the module)
const LANGUAGE_OFF = { choice: "import", rules: ["roles"], modules: ["commits"] };

test("lang-check: module language off -> a Worker's Chinese report passes; the PM check still blocks", () =>
  withHome(({ home, run, write }) => {
    write(".agent-pm-kit/setup.json", LANGUAGE_OFF);
    setLang(write, "zh-TW");
    setLang(write, "zh-TW");
    assert.equal(run(hook("lang-check.mjs"), [], { input: stopPayload(home, { agent_id: "a1", last_assistant_message: ZH_CLOSING }) }).out, "");
    assert.equal(JSON.parse(run(hook("lang-check.mjs"), [], { input: stopPayload(home, { last_assistant_message: EN_CLOSING }) }).out).decision, "block");
  }));

test("language-note: the workers-stay-English sentence only while module language is on", () =>
  withHome(({ home, run, write }) => {
    setLang(write, "zh-TW");
    const note = () => JSON.parse(run(hook("language-note.mjs"), [], { input: startPayload(home) }).out).hookSpecificOutput.additionalContext;
    assert.match(note(), /Briefs and messages to workers stay English\./); // no setup yet: the default, on
    write(".agent-pm-kit/setup.json", LANGUAGE_OFF);
    assert.doesNotMatch(note(), /workers stay English/);
    assert.match(note(), /Write the closing message of every turn in zh-TW\. Text between tool calls is not checked\.$/);
  }));

test("lang-check: without last_assistant_message the transcript's last assistant text is judged", () =>
  withHome(({ home, state, run, write }) => {
    setLang(write, "zh-TW");
    write(
      "t.jsonl",
      [
        { type: "assistant", message: { content: [{ type: "text", text: "這是較早的中文訊息，用來確認只看最後一則。" }] } },
        { type: "assistant", message: { content: [{ type: "text", text: EN_CLOSING }] } },
      ]
        .map((o) => JSON.stringify(o))
        .join("\n") + "\n",
    );
    const r = run(hook("lang-check.mjs"), [], { input: stopPayload(home) });
    assert.equal(JSON.parse(r.out).decision, "block");
    assert.equal(rows(path.join(state, "lang-check.jsonl"))[0].src, "transcript");
  }));

test("lang-check on Codex: a PM's English Stop blocks with zh-TW from <home>/.agent-pm-kit/options.json", () =>
  withHome(({ home, state, run, write }) => {
    setLang(write, "zh-TW");
    const r = run(hook("lang-check.mjs"), [], { input: stopPayload(home, { last_assistant_message: EN_CLOSING }), platform: "codex" });
    assert.equal(r.rc, 0, r.err);
    const block = JSON.parse(r.out);
    assert.equal(block.decision, "block");
    assert.match(block.reason, /Rewrite the whole closing message in zh-TW/);
    assert.equal(rows(path.join(state, "lang-check.jsonl"))[0].role, PM);
  }));

test("lang-check on Antigravity: PM English closing from brain transcript returns decision continue once; continuationActive stays silent", () =>
  withHome(({ home, state, run, write }) => {
    setLang(write, "zh-TW");
    const convId = "44444444-4444-4444-8444-444444444444";
    const tp = write(
      `brain/${convId}/.system_generated/logs/transcript_full.jsonl`,
      [
        { step_index: 0, type: "USER_INPUT", content: "Please check the build.", created_at: "2026-12-19T01:00:00Z" },
        { step_index: 1, type: "PLANNER_RESPONSE", content: EN_CLOSING, created_at: "2026-12-19T01:00:05Z" },
      ]
        .map((o) => JSON.stringify(o))
        .join("\n") + "\n",
    );
    const payload = (continuationActive, executionNum) => ({
      conversationId: convId,
      rootConversationId: convId,
      cwd: home,
      hookEventName: "Stop",
      transcriptPath: tp,
      lastUserInput: "Please check the build.",
      continuationActive,
      executionNum,
      fullyIdle: true,
      terminationReason: "NO_TOOL_CALL",
      error: "",
    });
    const first = run(hook("lang-check.mjs"), [], { input: payload(false, 0), platform: "antigravity" });
    assert.equal(first.rc, 0, first.err);
    const blk = JSON.parse(first.out);
    assert.equal(blk.decision, "continue");
    assert.match(blk.reason, /Rewrite the whole closing message in zh-TW/);
    const logged = rows(path.join(state, "lang-check.jsonl"));
    assert.equal(logged.length, 1);
    assert.equal(logged[0].role, PM);
    assert.equal(logged[0].src, "transcript");

    const second = run(hook("lang-check.mjs"), [], { input: payload(true, 1), platform: "antigravity" });
    assert.equal(second.rc, 0, second.err);
    assert.equal(second.out, "", "continuationActive: true must not repeat the Stop block");
  }));
