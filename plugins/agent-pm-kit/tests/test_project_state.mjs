// SPDX-License-Identifier: MIT
// Manager-request gate (graph-state Q8): lib/platform/claude-transcript.ts managerMessages / promptMessage and hooks/project-state.mjs (stop, prompt), on the recorded P0 / P0b transcripts and payloads in fixtures/messages/ (+ fixtures/dispatch/).
// Fixture uuids are redacted to `<uuid:xxxxxxxx>`; the test restores each to a full uuid whose first 8 chars are the placeholder's, so every expected key is `de5340d9.<8 hex of the record uuid in the fixture>` (the session = the transcript file name).
// The P0 headless fixtures (manager-plain, paste-only, slash-command-args) were cut without the `uuid` of their user records: `withIds` adds the literal ids `a0000001...` in file order.
import { spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BUILTIN_COMMANDS, managerMessages, promptMessage } from "../lib/platform/claude-transcript.ts";
import { MESSAGE_KEY, SCHEDULED_LINE, T3_HEADER } from "../lib/sticky.ts";
import { pause } from "../lib/lockfile.ts";
import { CHILD_WAIT_MS, PLUGIN, claudeEvent, hook, lib, rows, withHome } from "./harness.mjs";

const DOCS_STATE = path.join(PLUGIN, "skills", "project-docs", "tools", "docs_state.mjs").split(path.sep).join("/");
const CTX_USAGE = path.join(PLUGIN, "skills", "delegation-orchestrator", "scripts", "context_usage.mjs").split(path.sep).join("/");
const DOCS_STATE_CMD = (args) => `node "${DOCS_STATE}" ${args}`;
const CTX_USAGE_CMD = (args) => `node "${CTX_USAGE}" ${args}`;

const FIX = fileURLToPath(new URL("./fixtures/", import.meta.url));
const uuid = (head) => `${head}-1111-4222-8333-444455556666`; // synthetic tail, so no full uuid is spelled in the file
const SESSION = uuid("de5340d9");
const restore = (t) => t.replace(/<uuid:([0-9a-f]{8})>/g, "$1-1111-4222-8333-444455556666");
const lines = (dir, n) =>
  restore(fs.readFileSync(path.join(FIX, dir, n), "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const payload = (n) => {
  const o = JSON.parse(restore(fs.readFileSync(path.join(FIX, "messages", n), "utf8")));
  return o.payload ?? o;
};
const withIds = (recs) => recs.map((o, i) => (o.type === "user" && !o.promptId ? { ...o, uuid: o.uuid ?? uuid(`f000000${i + 1}`), promptId: uuid(`a000000${i + 1}`) } : o));
const text = (o) => (typeof o.message.content === "string" ? o.message.content : o.message.content.map((x) => x.text ?? "").join(" ")).trim();

// Project with a corpus: the opt-in instant is the ledger's `optin` row at `adoptTs` (optin: false = a pre-0.1.22 marker with no row; marker: null = a bare docs/.agent, no state store); the marker's mtime is never read. The transcript lives at <home>/t<n>/<session>.jsonl (the session = the file name).
let seq = 0; // several projects per test: each its own directory and transcript
function project(h, recs, { adoptTs = "2026-12-04T00:00:00.000Z", msgKeys = [], marker = "", optin = true } = {}) {
  const n = seq++;
  const proj = path.join(h.home, `proj${n}`);
  fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
  fs.mkdirSync(path.join(proj, "docs", ".agent"), { recursive: true });
  if (marker !== null) fs.writeFileSync(path.join(proj, "docs", ".agent", ".project-docs"), marker);
  const ledger = [...(marker !== null && optin ? [{ t: "optin", ts: adoptTs, session: null }] : []), ...msgKeys.map((key) => ({ t: "msg", key, session: key.slice(0, 8), ts: adoptTs, reqs: null }))];
  fs.writeFileSync(path.join(proj, "docs", ".agent", ".ledger.jsonl"), ledger.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const transcript = path.join(h.home, `t${n}`, `${SESSION}.jsonl`);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, recs.map((o) => `${JSON.stringify(o)}\n`).join(""));
  return { proj, transcript, errors: () => (fs.existsSync(path.join(h.state, "hook-errors.log")) ? rows(path.join(h.state, "hook-errors.log")) : []) };
}
const stop = (h, p, extra = {}, env = {}) => h.run(hook("project-state.mjs"), ["stop"], { input: { ...payload("payload-stop-block-active-false-29.json"), ...extra, session_id: SESSION, transcript_path: p.transcript, cwd: p.proj }, extraEnv: env });
const prompt = (h, p, name, extra = {}) => h.run(hook("project-state.mjs"), ["prompt"], { input: { ...payload(name), ...extra, session_id: SESSION, transcript_path: p.transcript, cwd: p.proj } });
// `docs_state.mjs show --clean --session <id>` at cwd, home = the test home
const clean = (h, cwd, session) => {
  const r = spawnSync(process.execPath, [DOCS_STATE, "show", "--clean", "--session", session], { cwd, encoding: "utf8", env: { ...process.env, HOME: h.home, USERPROFILE: h.home, CLAUDE_CONFIG_DIR: path.join(h.home, ".claude"), CODEX_HOME: "" } });
  return { rc: r.status, out: r.stdout.trim(), err: r.stderr };
};
/** The clean-point check's reason about the manager messages of project p's session, its transcript placed where the tool looks (a local config dir's projects); "" = none. */
const messageReason = (h, p) => {
  const dir = path.join(h.home, ".claude", "projects", "p");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(p.transcript, path.join(dir, `${SESSION}.jsonl`));
  return (
    clean(h, p.proj, SESSION)
      .out.split("\n")
      .find((l) => l.includes("manager messages")) ?? ""
  );
};
const unrecorded = (...keys) => `unrecorded manager messages: ${keys.join(", ")} (record with docs_state.mjs rec)`;
const reasonKeys = (r) => [...JSON.parse(r.out).reason.matchAll(/(?<![\w.])([0-9A-Za-z-]{8}\.[0-9a-f]{8}) "/g)].map((m) => m[1]);
const hintKey = (r) => JSON.parse(r.out).hookSpecificOutput.additionalContext.match(/message key (\S+):/)[1];

const KEY_HI = "de5340d9.3b3523cb"; // promptId of `hi` = payload-ups-plain-28 prompt_id, t3-stop-block-loop PM:345 (not its record uuid 6f77006c)
const KEY_AGAIN = "de5340d9.66595ae5"; // promptId of `再一則`, PM:395
const KEY_STEER = "de5340d9.9c7f6e1d"; // attachment source_uuid of the steer `插話測試`, t3-steer-attachment PM:92 (the attachment's own uuid 98e2dbff is not the key)
const KEY_IMAGE = "de5340d9.caaba57d"; // promptId of the image-only message, t3-image-only PM:103
const KEY_ANSWER = "de5340d9.48f44fcb"; // the answer record's own uuid, t3-option-answer PM:27234 (not the asking assistant record 0a64a56c)
const LOOP = () => lines("messages", "t3-stop-block-loop.jsonl");
const ANSWER = () => lines("messages", "t3-option-answer.jsonl");

// Classification of every recorded kind (README Q8 stages 1-3, P0.md Message kinds, P0b.md Classifier consequences): [fixture dir, file, expected manager keys].
const MANAGER = [
  // kind: plain with T3 UI-context headers (3 records, ids added), zh-TW
  ["messages", "manager-plain.jsonl", ["de5340d9.cf56dc0b", "de5340d9.135df9ce", "de5340d9.c328998f"]],
  // kind: plain `hi` and `再一則`; the stop-hook feedback, the interrupt and the assistant records between them are not messages
  ["messages", "t3-stop-block-loop.jsonl", [KEY_HI, KEY_AGAIN]],
  // kind: steer attachment (commandMode prompt, no origin); the tool_result before it is not a message
  ["messages", "t3-steer-attachment.jsonl", [KEY_STEER]],
  // kind: image-only under T3 (text = T3 boilerplate + attachment path); its isMeta `[Image: source: ...]` companion is not
  ["messages", "t3-image-only.jsonl", [KEY_IMAGE]],
  // kind: paste-only (`<pasted_content` envelope)
  ["messages", "paste-only.jsonl", ["de5340d9.ebcdf2fd"]],
  // kind: non-built-in slash command: `/p0cmd alpha beta` and the args-less `/agent-pm-kit:setup` envelope; the isMeta expansion between them is not
  ["messages", "slash-command-args.jsonl", ["de5340d9.23a96f41", "de5340d9.5012fc62"]],
  // mid-turn steers: manager text x2 and an image array; the relay and the task-notification attachment (origin) are not
  ["dispatch", "mid-turn-steer.jsonl", ["de5340d9.1633d459", "de5340d9.a91e7d0c", "de5340d9.69d9362b"]],
  // kind: Claude Code CLI typed prompt (`origin: {kind: "human"}`, M2 live run); the built-in `/plugin` envelope, its stdout and caveat are not
  ["messages", "cli-typed-origin-human.jsonl", ["de5340d9.3c789531"]],
  // kind: answer to the PM's AskUserQuestion options (T3, toolUseResult {questions, answers}); the Bash tool_result before it is not
  ["messages", "t3-option-answer.jsonl", [KEY_ANSWER]],
];
for (const [d, file, expected, ids] of MANAGER) {
  test(`managerMessages: ${file} -> ${expected.join(", ")}`, () =>
    withHome((h) => {
      const recs = ids ? withIds(lines(d, file)) : lines(d, file);
      const p = project(h, recs);
      assert.deepEqual(
        managerMessages(p.transcript).map((m) => m.key),
        expected,
      );
    }));
}

// Not manager messages, each from a recorded fixture: relayed agent message, completion relay, T3 notes (+ interrupt, compact summary, peer hand-back), scheduled-task wake, Claude Code CronCreate wake (isMeta + promptSource system; prompt text replaced by the claude-code.md keep-alive line), self-queued `/compact` + continuation, `/compact 測試` envelope (+ stdout, caveat, summary), hook feedback, task-notification.
const EXCLUDED = [
  ["messages", "t3-relayed-agent-message.jsonl"],
  ["dispatch", "t3-completion-relay.jsonl"],
  ["messages", "t3-system-notes.jsonl"],
  ["messages", "t3-scheduled-wake.jsonl"],
  ["messages", "cc-cron-wake.jsonl"],
  ["messages", "t3-self-queued-compact-continuation.jsonl"],
  ["messages", "t3-slash-compact-args.jsonl"],
  ["messages", "stop-hook-feedback.jsonl"],
  ["dispatch", "task-notification.jsonl"],
];
for (const [d, file] of EXCLUDED) {
  test(`managerMessages: ${file} -> none`, () =>
    withHome((h) => {
      const p = project(h, withIds(lines(d, file)));
      assert.deepEqual(managerMessages(p.transcript), []);
    }));
}

test("managerMessages: T3 image-only text keeps the attachment line, drops the boilerplate line", () =>
  withHome((h) => {
    const p = project(h, lines("messages", "t3-image-only.jsonl"));
    const [m] = managerMessages(p.transcript);
    assert.match(m.text, /^\[Attached image "image\.png" is saved at: .*\.png\]$/);
    assert.equal(m.text.includes("User attached"), false);
    assert.match(m.raw, /^\[User attached one or more files without additional text\./); // raw = what UserPromptSubmit `prompt` holds
  }));

test("managerMessages: a sticky note behind an unknown `[T3 Code: ...]` header is not a message; plain text behind one is, header dropped", () =>
  withHome((h) => {
    const user = (id, t, extra = {}) => ({ type: "user", uuid: uuid("ffffffff"), promptId: uuid(id), promptSource: "sdk", message: { role: "user", content: t }, ...extra });
    const note = "[hook:keepalive -> PM; not from the Manager] [keepalive] automated idle wake (600 s since the last turn end)";
    const p = project(h, [
      user("b0000001", `[T3 Code: a wording not seen yet]\n\n${note}`),
      user("b0000002", note), // bare keepalive wake
      user("b0000003", "[T3 Code: a wording not seen yet]\n\nplease do X"),
      user("b0000004", "Delegated task t (x) in child thread c [completed]:\nreport"),
      user("b0000005", "real message", { origin: { kind: "peer" } }), // any origin
      user("b0000006", "real message", { promptSource: "system" }),
      user("b0000007", "<local-command-stdout>ok</local-command-stdout>"),
      user("b0000008", "<command-message>model</command-message>\n<command-name>/model</command-name>\n<command-args>opus</command-args>"), // built-in, name after message
      user("b0000009", "  Note: Stop on this thread also stopped these delegated tasks"),
      user("b000000a", "Context handoff (delta_since_target_last_seen):\n..."),
      user("b000000b", '[T3 Code: scheduled task "scheduled-task:x" sent this prompt, not the user typing in this chat.]\n\nwake'),
      user("b000000c", "real", { rowSource: "harness" }),
      user("b000000d", "real", { isCompactSummary: true }),
      { type: "attachment", attachment: { type: "queued_command", prompt: "steer", commandMode: "bash", source_uuid: uuid("b000000e") } },
    ]);
    assert.deepEqual(
      managerMessages(p.transcript).map((m) => [m.key, m.text]),
      [["de5340d9.b0000003", "please do X"]],
    );
  }));

test("managerMessages: an unstamped `<task-notification>` is T3 injected text", () =>
  withHome((h) => {
    const p = project(h, [{ type: "user", uuid: uuid("b1000001"), promptId: uuid("b1000002"), promptSource: "sdk", message: { role: "user", content: "<task-notification><status>completed</status></task-notification>" } }]);
    assert.deepEqual(managerMessages(p.transcript), []);
  }));

test("managerMessages: sinceTs keeps the messages at or after it; a record without an id is skipped", () =>
  withHome((h) => {
    const p = project(h, LOOP());
    assert.deepEqual(
      managerMessages(p.transcript, "2026-12-04T21:41:36.872Z").map((m) => m.key),
      [KEY_AGAIN],
    ); // `再一則` timestamp, inclusive
    assert.deepEqual(
      managerMessages(p.transcript, "2026-12-04T21:41:36.873Z").map((m) => m.key),
      [],
    );
    const bare = project(h, [{ type: "user", uuid: uuid("b0000001"), promptSource: "sdk", message: { role: "user", content: "no promptId" } }]);
    assert.deepEqual(managerMessages(bare.transcript), []);
  }));

test("managerMessages / show --clean: records copied into a fork (`forkedFrom`) are no messages; the fork's own message is; a same-session record without the field (compaction, resume) still counts", () =>
  withHome((h) => {
    const from = { sessionId: uuid("0a0a0a0a"), messageUuid: uuid("0b0b0b0b") };
    const copied = withIds(LOOP()).map((o) => ({ ...o, forkedFrom: from }));
    const live = { type: "user", uuid: uuid("d0000001"), promptId: uuid("d0000002"), promptSource: "sdk", message: { role: "user", content: "typed in the fork" } };
    const KEY_LIVE = "de5340d9.d0000002";
    const p = project(h, [...copied, live]);
    assert.deepEqual(
      managerMessages(p.transcript).map((m) => m.key),
      [KEY_LIVE],
    );
    assert.equal(messageReason(h, p), unrecorded(KEY_LIVE));
    const steer = { type: "attachment", uuid: uuid("d0000003"), timestamp: "2026-12-05T00:00:00.000Z", attachment: { type: "queued_command", commandMode: "prompt", prompt: "copied steer", source_uuid: uuid("d0000004") }, forkedFrom: from };
    assert.deepEqual(managerMessages(project(h, [steer]).transcript), []);
    assert.deepEqual(
      managerMessages(project(h, [...LOOP()]).transcript).map((m) => m.key),
      [KEY_HI, KEY_AGAIN],
    ); // no field = unchanged
  }));

// --- AskUserQuestion answers (D9-follow-ups R29): manager input like a typed prompt
test("managerMessages: an option answer's text = `<header>: <chosen label>`, keyed by its own record; the Bash tool_result alone is no message", () =>
  withHome((h) => {
    const p = project(h, ANSWER());
    assert.deepEqual(
      managerMessages(p.transcript).map((m) => [m.key, m.text, m.ts]),
      [[KEY_ANSWER, "驗證環境: 這個帳號 + 新的空專案（建議）", "2026-12-06T11:06:24.419Z"]],
    );
    const bash = project(h, ANSWER().slice(0, 2));
    assert.deepEqual(managerMessages(bash.transcript), []);
  }));

test("managerMessages: an answer counts only when it answers an AskUserQuestion tool_use with answers; declined, errored or a Bash result of the same shape do not", () =>
  withHome((h) => {
    const ask = (id, questions) => ({ type: "assistant", uuid: uuid("e0000000"), message: { content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions } }] } });
    const bash = (id) => ({ type: "assistant", uuid: uuid("e0000001"), message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] } });
    const result = (rid, toolId, toolUseResult, extra = {}) => ({ type: "user", uuid: uuid(rid), timestamp: "2026-12-06T12:00:00.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: "x", ...extra }] }, toolUseResult });
    const Q = [
      { question: "Which targets?", header: "Targets", multiSelect: true, options: [{ label: "A" }, { label: "B" }] },
      { question: "Name?", options: [{ label: "x" }] },
    ];
    const p = project(h, [
      ask("toolu_a1", Q),
      result("e1000001", "toolu_a1", { questions: Q, answers: { "Which targets?": ["A", "B"], "Name?": "typed text" }, annotations: { "Name?": { notes: "keep it short" } } }), // desktop multi-select array; "Other" text, no header
      ask("toolu_a2", Q),
      result("e1000002", "toolu_a2", "User declined to answer questions", { is_error: true }), // declined / error: no answers
      ask("toolu_a3", Q),
      result("e1000003", "toolu_a3", { questions: Q, answers: {} }), // nothing chosen
      bash("toolu_b1"),
      result("e1000004", "toolu_b1", { questions: Q, answers: { "Name?": "x" } }), // answer shape, but it answers a Bash call
      result("e1000005", "toolu_never_asked", { questions: Q, answers: { "Name?": "x" } }), // no tool_use before it
    ]);
    assert.deepEqual(
      managerMessages(p.transcript).map((m) => [m.key, m.text]),
      [["de5340d9.e1000001", "Targets: A, B; Name?: typed text (notes: keep it short)"]],
    );
  }));

// --- messageParts (req303 S4): what the ledger keeps of a message; the synthetic texts are invented, nothing from a real transcript
test("messageParts: a citation block -> quotes [{text, comment}], removed from text; raw keeps the block", () =>
  withHome((h) => {
    const block = `<assistant_citations>\n[{"citation": {"version": 1, "environmentId": "e1", "threadId": "t1", "messageId": "m1", "text": "the quoted line", "comment": "why it matters", "start": 0, "end": 15, "prefix": "a", "suffix": "b"}}, {"citation": {"text": "second quote"}}, {"citation": {}}]\n</assistant_citations>`;
    const body = `Please check this.\n${block}`;
    const p = project(h, [{ type: "user", uuid: uuid("c1000001"), promptId: uuid("c2000001"), timestamp: "2026-12-06T12:00:00.000Z", message: { role: "user", content: body } }]);
    const [m] = managerMessages(p.transcript);
    assert.deepEqual(m.parts, {
      text: "Please check this.",
      quotes: [
        { text: "the quoted line", comment: "why it matters" },
        { text: "second quote", comment: "" },
      ],
    });
    assert.equal(m.text, "Please check this.");
    assert.equal(m.raw, body);
  }));

test("messageParts: a citation block whose JSON does not parse is removed and gives no quotes; a plain message keeps its text and gets no quotes", () =>
  withHome((h) => {
    const broken = 'Note.\n<assistant_citations>\n[{"citation": {"text": \n</assistant_citations>';
    const p = project(h, [
      { type: "user", uuid: uuid("c1000002"), promptId: uuid("c2000002"), timestamp: "2026-12-06T12:00:00.000Z", message: { role: "user", content: broken } },
      { type: "user", uuid: uuid("c1000003"), promptId: uuid("c2000003"), timestamp: "2026-12-06T12:01:00.000Z", message: { role: "user", content: "plain 中文 text" } },
    ]);
    const [a, b] = managerMessages(p.transcript);
    assert.deepEqual(a.parts, { text: "Note.", quotes: [] });
    assert.deepEqual(b.parts, { text: "plain 中文 text", quotes: [] });
  }));

test("messageParts: an option answer -> answers [{question, answer, notes}] with the question text; text stays `<header>: <answer>`", () =>
  withHome((h) => {
    const ask = {
      type: "assistant",
      uuid: uuid("c0000001"),
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_c1",
            name: "AskUserQuestion",
            input: {
              questions: [
                { question: "Which scope applies here?", header: "Scope", options: [{ label: "All" }] },
                { question: "Any name?", options: [{ label: "x" }] },
              ],
            },
          },
        ],
      },
    };
    const answer = {
      type: "user",
      uuid: uuid("c1000004"),
      timestamp: "2026-12-06T12:02:00.000Z",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_c1", content: "x" }] },
      toolUseResult: { answers: { "Which scope applies here?": "All", "Any name?": "typed text" }, annotations: { "Any name?": { notes: "keep it short" } } },
    };
    const p = project(h, [ask, answer]);
    const [m] = managerMessages(p.transcript);
    assert.equal(m.text, "Scope: All; Any name?: typed text (notes: keep it short)");
    assert.deepEqual(m.parts, {
      text: "",
      quotes: [],
      answers: [
        { question: "Which scope applies here?", answer: "All" },
        { question: "Any name?", answer: "typed text", notes: "keep it short" },
      ],
    });
  }));

test("stop + show --clean: an unrecorded option answer blocks with its key and text; recorded -> no block, no reason", () =>
  withHome((h) => {
    const p = project(h, ANSWER());
    assert.equal(JSON.parse(stop(h, p).out).reason.startsWith(`unrecorded manager messages: ${KEY_ANSWER} "驗證環境: 這個帳號 + 新的空專案（建議）". `), true);
    assert.equal(messageReason(h, p), unrecorded(KEY_ANSWER));
    const done = project(h, ANSWER(), { msgKeys: [KEY_ANSWER] });
    assert.deepEqual([stop(h, done).out, messageReason(h, done)], ["", ""]);
  }));

test("constants: T3_HEADER = sender line | scheduled line; every built-in command is a bare name; MESSAGE_KEY shape", () => {
  assert.equal(T3_HEADER.test('[T3 Code: the agent in T3 thread "x" sent this message, not the user.]\nbody'), true);
  assert.equal(T3_HEADER.test('[T3 Code: scheduled task "x" sent this prompt, not the user typing in this chat.]\nbody'), true);
  assert.equal(SCHEDULED_LINE.test('[T3 Code: the agent in T3 thread "x" sent this message, not the user.]\nbody'), false);
  assert.ok(BUILTIN_COMMANDS.includes("compact") && BUILTIN_COMMANDS.every((c) => /^[a-z]+$/.test(c)));
  assert.deepEqual(
    ["de5340d9.6f77006c", "de5340d9.m7", "de5340d9.6F77006C", "de5340d.6f77006c"].map((k) => MESSAGE_KEY.test(k)),
    [true, false, false, false],
  );
});

// --- Stop gate
test("stop: two unrecorded messages -> block naming both keys, texts and the rec input shape", () =>
  withHome((h) => {
    const p = project(h, LOOP());
    const r = stop(h, p);
    assert.equal(r.rc, 0);
    assert.deepEqual(JSON.parse(r.out), {
      decision: "block",
      reason: `unrecorded manager messages: ${KEY_HI} "hi"; ${KEY_AGAIN} "再一則". Record them now with one \`${DOCS_STATE_CMD("rec")}\` call (stdin JSON; null = opens and decides nothing, a pure question answered this turn too; approve or pick, option answers too = ref + record; item = text (new ask, one request per ask; refused near an earlier request or with record, unless new = why) | ref (existing: + text = reword, alone = question or repeat, opens nothing) | from (split part, two or more per request); at only with record; fold = duplicate; also = earlier keys of the same request): {"msgs": {"<key>": null | [{"text"?: "<request>", "ref"?: "req:<n>", "from"?: "req:<k>", "at"?: "<section>", "record"?: "<decision>", "new"?: "<why>", "also"?: ["<key>"]}]}, "fold"?: {"req:<k>": "req:<m>"}}`,
    });
  }));

test("stop: each unrecorded key blocks once, ever -- stop_hook_active, later Stops and later turns stay silent for it; a new key blocks once; show --clean still lists all", () =>
  withHome((h) => {
    const again = payload("payload-stop-block-active-true-30.json");
    assert.equal(again.stop_hook_active, true);
    const one = project(h, LOOP(), { msgKeys: [KEY_HI] });
    assert.deepEqual(reasonKeys(stop(h, one)), [KEY_AGAIN]);
    assert.equal(stop(h, one).out, ""); // same finding: no second block
    assert.equal(stop(h, one, again).out, "");
    assert.equal(messageReason(h, one), unrecorded(KEY_AGAIN)); // still visible
    const both = project(h, LOOP());
    assert.deepEqual(reasonKeys(stop(h, both, again)), [KEY_HI]); // only the key not blocked before, stop_hook_active or not
    assert.equal(stop(h, both).out, "");
    const done = project(h, LOOP(), { msgKeys: [KEY_HI, KEY_AGAIN] });
    assert.equal(stop(h, done).out, "");
  }));

const DAY_MS = 86_400_000;
const blockedState = (h) => JSON.parse(fs.readFileSync(path.join(h.state, "project-state-blocked.json"), "utf8"));

test("stop: blocked keys of a session whose last block is over 30 days old are dropped, a younger session's stay", () =>
  withHome((h) => {
    const young = { t: Date.now() - 29 * DAY_MS, keys: ["aaaaaaaa.00000001"] };
    h.write(path.join(path.basename(h.state), "project-state-blocked.json"), { old: { t: Date.now() - 31 * DAY_MS, keys: ["bbbbbbbb.00000001"] }, young });
    assert.deepEqual(reasonKeys(stop(h, project(h, LOOP()))), [KEY_HI, KEY_AGAIN]);
    const { [SESSION]: own, ...others } = blockedState(h);
    assert.deepEqual(own.keys, [KEY_HI, KEY_AGAIN]);
    assert.deepEqual(others, { young });
  }));

test("stop: another session updating the blocked keys at the same time loses nothing", () =>
  withHome((h) => {
    const file = path.join(h.state, "project-state-blocked.json");
    const other = { t: Date.now(), keys: ["aaaaaaaa.00000001"] };
    fs.mkdirSync(h.state, { recursive: true });
    // The other session read the file (absent) and writes HOLD_MS later: a Stop that ignores its lock writes in between and is overwritten.
    const HOLD_MS = 2000;
    const code = `const fs = require("node:fs"); const [file, data] = process.argv.slice(1);
    fs.writeFileSync(file + ".lock", String(process.pid), { flag: "wx" });
    setTimeout(() => { fs.writeFileSync(file, data); fs.rmSync(file + ".lock"); }, ${HOLD_MS});`;
    const holder = spawn(process.execPath, ["-e", code, file, JSON.stringify({ other })], { stdio: "ignore", windowsHide: true });
    try {
      for (const end = Date.now() + CHILD_WAIT_MS; !fs.existsSync(`${file}.lock`) && Date.now() < end; ) pause(20);
      assert.ok(fs.existsSync(`${file}.lock`), "the other session never took the lock");
      assert.deepEqual(reasonKeys(stop(h, project(h, LOOP()))), [KEY_HI, KEY_AGAIN]);
      const state = blockedState(h);
      assert.deepEqual(state.other, other);
      assert.deepEqual(state[SESSION].keys, [KEY_HI, KEY_AGAIN]);
    } finally {
      holder.kill();
    }
  }));

test("stop: messages before the opt-in row's ts are never checked", () =>
  withHome((h) => {
    const p = project(h, LOOP(), { adoptTs: "2026-12-04T21:40:00.000Z" }); // between `hi` and `再一則`
    assert.deepEqual(reasonKeys(stop(h, p)), [KEY_AGAIN]);
  }));

test("show --clean: rewriting the marker (an older or a newer mtime, new content) moves nothing: the gate starts at the optin row", () =>
  withHome((h) => {
    const p = project(h, LOOP(), { adoptTs: "2026-12-04T21:40:00.000Z" }); // the row: between `hi` and `再一則`
    const mk = path.join(p.proj, "docs", ".agent", ".project-docs");
    for (const ts of ["2026-11-01T00:00:00.000Z", "2026-12-08T00:00:00.000Z"]) {
      fs.writeFileSync(mk, "migration: incremental\n");
      fs.utimesSync(mk, new Date(ts), new Date(ts));
      assert.equal(messageReason(h, p), unrecorded(KEY_AGAIN), ts);
    }
  }));

test("stop / prompt: a marker with no optin row (pre-0.1.22) gates nothing; show --clean says it could not check", () =>
  withHome((h) => {
    const p = project(h, LOOP(), { optin: false });
    assert.equal(messageReason(h, p), "manager messages and hand-backs not checked: the ledger has no `optin` row");
    assert.deepEqual([stop(h, p).rc, stop(h, p).out], [0, ""]);
    assert.equal(prompt(h, p, "payload-ups-plain-28.json").out, "");
  }));

test("stop: no marker, no docs/.agent, or a worker session -> no output, no block", () =>
  withHome((h) => {
    const p = project(h, LOOP(), { marker: null });
    assert.deepEqual([stop(h, p).rc, stop(h, p).out], [0, ""]);
    const ok = project(h, LOOP());
    assert.equal(stop(h, { ...ok, proj: path.join(h.home, "elsewhere") }).out, "");
    const w = stop(h, ok, {}, { T3CODE_THREAD_ID: "thread:delegated-task:x" });
    assert.deepEqual([w.rc, w.out], [0, ""]);
  }));

test("stop: malformed payload -> one hookError row, exit 0, no block", () =>
  withHome((h) => {
    const p = project(h, LOOP());
    const r = h.run(hook("project-state.mjs"), ["stop"], { input: "not json" });
    assert.deepEqual([r.rc, r.out], [0, ""]);
    assert.equal(p.errors().length, 1);
    assert.equal(p.errors()[0].hook, "project-state stop");
  }));

// --- UserPromptSubmit key hint: the same key the Stop gate names
test("prompt hint: plain message -> additionalContext key = the Stop key", () =>
  withHome((h) => {
    const p = project(h, LOOP());
    const r = prompt(h, p, "payload-ups-plain-28.json");
    assert.equal(r.rc, 0);
    assert.equal(JSON.parse(r.out).hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.equal(hintKey(r), KEY_HI);
    assert.ok(reasonKeys(stop(h, p)).includes(hintKey(r)));
    assert.equal(hintKey(prompt(h, p, "payload-ups-plain-33.json")), KEY_AGAIN);
  }));

test("prompt hint: typed prompt whose record is not written yet (UserPromptSubmit runs first) -> key from the payload = the Stop key once written", () =>
  withHome((h) => {
    const loop = LOOP();
    const at = loop.findIndex((o) => o.uuid === uuid("6f77006c")); // `hi`, PM:345
    const before = project(h, loop.slice(0, at));
    assert.equal(hintKey(prompt(h, before, "payload-ups-plain-28.json")), KEY_HI);
    const after = project(h, loop.slice(0, at + 1));
    assert.deepEqual(reasonKeys(stop(h, after)), [KEY_HI]);
    const wake = lines("messages", "t3-scheduled-wake.jsonl").find((o) => o.type === "user" && o.promptSource === "sdk");
    assert.equal(prompt(h, before, "payload-ups-plain-28.json", { prompt: text(wake), prompt_id: uuid("0a000001") }).out, ""); // unwritten scheduled wake: the text rule says not manager
  }));

test("prompt hint: steer (prompt_id of the running turn) -> the attachment's key = the Stop key", () =>
  withHome((h) => {
    const steer = lines("messages", "t3-steer-attachment.jsonl");
    const p = project(h, steer);
    const ups = payload("payload-ups-steer-9.json");
    assert.equal(ups.prompt_id, uuid("d9afabe5")); // = promptId of the running turn's tool_result record PM:91
    const r = prompt(h, p, "payload-ups-steer-9.json");
    assert.equal(hintKey(r), KEY_STEER);
    assert.deepEqual(reasonKeys(stop(h, p)), [KEY_STEER]);
  }));

test("prompt hint: T3 image-only message -> its key", () =>
  withHome((h) => {
    const p = project(h, lines("messages", "t3-image-only.jsonl"));
    assert.equal(hintKey(prompt(h, p, "payload-ups-image-only-11.json")), KEY_IMAGE);
  }));

test("prompt hint: no record yet (steer attachment not written), not a manager message, no marker, worker -> no output", () =>
  withHome((h) => {
    const steer = lines("messages", "t3-steer-attachment.jsonl");
    const before = project(
      h,
      steer.filter((o) => o.type !== "attachment" || o.attachment.type !== "queued_command"),
    );
    assert.deepEqual([prompt(h, before, "payload-ups-steer-9.json").rc, prompt(h, before, "payload-ups-steer-9.json").out], [0, ""]); // Stop blocks once instead
    const wake = lines("messages", "t3-scheduled-wake.jsonl").find((o) => o.type === "user" && o.promptSource === "sdk");
    const w = project(h, [wake]);
    assert.equal(prompt(h, w, "payload-ups-plain-28.json", { prompt: text(wake), prompt_id: wake.promptId }).out, ""); // scheduled wake: the classifier says not manager
    const na = project(h, LOOP(), { marker: null });
    assert.doesNotMatch(prompt(h, na, "payload-ups-plain-28.json").out, /docs_state\.mjs"? rec/); // no marker: the opt-in question at most, never the record hint
    const ok = project(h, LOOP());
    const wk = h.run(hook("project-state.mjs"), ["prompt"], { input: { ...payload("payload-ups-plain-28.json"), transcript_path: ok.transcript, cwd: ok.proj }, extraEnv: { T3CODE_THREAD_ID: "thread:delegated-task:x" } });
    assert.equal(wk.out, "");
  }));

test("prompt hint: an equal text sent earlier does not win over the current record, and a later steer wins over the turn's own message", () =>
  withHome((h) => {
    const user = (id, t) => ({ type: "user", uuid: uuid("ffffffff"), promptId: uuid(id), promptSource: "sdk", message: { role: "user", content: t } });
    const steer = (id, t) => ({ type: "attachment", attachment: { type: "queued_command", prompt: t, commandMode: "prompt", source_uuid: uuid(id) } });
    const older = project(h, [user("c0000001", "ok"), steer("c0000002", "好"), user("c0000003", "好")]);
    assert.equal(promptMessage(older.transcript, undefined, claudeEvent({ prompt_id: uuid("c0000003"), prompt: "好" }).prompt).key, "de5340d9.c0000003"); // the steer "好" of turn c0000001 is older
    const later = project(h, [user("c0000004", "好"), steer("c0000005", "好")]);
    assert.equal(promptMessage(later.transcript, undefined, claudeEvent({ prompt_id: uuid("c0000004"), prompt: "好" }).prompt).key, "de5340d9.c0000005"); // same prompt_id, the steer came after the turn's own message
    // new typed prompt, record not written yet (UserPromptSubmit runs first), equal text to a steer of an older turn -> the payload key, never the old steer's
    const unwritten = project(h, [user("c0000006", "ok"), steer("c0000007", "好"), user("c0000008", "next")]);
    assert.equal(promptMessage(unwritten.transcript, undefined, claudeEvent({ prompt_id: uuid("c0000009"), prompt: "好" }).prompt).key, "de5340d9.c0000009");
  }));

test("promptMessage reads the prompt's own turn only, from the transcript's end", (t) =>
  withHome((h) => {
    const user = (id, content) => ({ type: "user", uuid: uuid("ffffffff"), promptId: uuid(id), promptSource: "sdk", message: { role: "user", content } });
    const steer = { type: "attachment", attachment: { type: "queued_command", prompt: "also this", commandMode: "prompt", source_uuid: uuid("d0000009") } };
    const result = (id) => user(id, [{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(200_000) }]); // longer than one read block: the turn's start lies blocks back
    const old = Array.from({ length: 40 }, (_, i) => [user(`e00000${10 + i}`, "earlier"), result(`e00000${10 + i}`)]).flat(); // 8 MB of earlier turns
    const p = project(h, [...old, user("d0000001", "go"), result("d0000001"), steer, result("d0000001")]);
    const ask = (id, prompt) => promptMessage(p.transcript, undefined, claudeEvent({ prompt_id: uuid(id), prompt }).prompt)?.key;
    let read = 0;
    const real = fs.readSync;
    t.mock.method(fs, "readSync", (...a) => {
      const n = real(...a);
      read += n;
      return n;
    });
    const bytes = (f) => ((read = 0), f(), read);
    assert.equal(ask("d0000001", "go"), "de5340d9.d0000001"); // written prompt, tool results after it
    assert.equal(ask("d0000001", "also this"), "de5340d9.d0000009"); // steer in the running turn
    assert.equal(ask("d0000001", "not written"), undefined); // steer without its attachment yet
    assert.equal(ask("d0000002", "next"), "de5340d9.d0000002"); // new prompt, no record yet
    assert.equal(ask("d0000002", "also this"), "de5340d9.d0000002"); // equal text to the older turn's steer
    // the turn is 400 KB; + the older turn's 200 KB last line and one 64 KiB block
    const turnRead = bytes(() => ask("d0000001", "go"));
    assert.ok(turnRead > 400_000 && turnRead < 700_000, `read ${turnRead}`);
    const newRead = bytes(() => ask("d0000002", "next"));
    assert.ok(newRead > 0 && newRead < 300_000, `read ${newRead}`);
  }));

// --- clean-point check: docs_state.mjs derives the session's unrecorded keys with the Stop gate's classifier
test("show --clean: a session without a local transcript is not clean; with one, exit 1 names the unrecorded keys, exit 0 once recorded", () =>
  withHome((h) => {
    const p = project(h, LOOP());
    const all = project(h, LOOP(), { msgKeys: [KEY_HI, KEY_AGAIN] });
    for (const { proj } of [p, all]) spawnSync("git", ["init", "-q"], { cwd: proj }); // the fixture's bare .git dir is one git fails in, a reason of its own
    assert.deepEqual(clean(h, p.proj, SESSION), { rc: 1, out: `manager messages not checked: no local transcript of session ${SESSION}`, err: "" });
    assert.equal(messageReason(h, p), unrecorded(KEY_HI, KEY_AGAIN));
    assert.equal(messageReason(h, project(h, LOOP(), { msgKeys: [KEY_HI] })), unrecorded(KEY_AGAIN));
    assert.equal(messageReason(h, all), "");
    assert.deepEqual(clean(h, all.proj, SESSION), { rc: 0, out: "clean", err: "" });
  }));

// --- session-start / pre-compact: the derived project state is injected at every session start (README graph-state Q2, Q4)
const sessionStart = (h, p, source, extra = {}, env = {}) => h.run(hook("project-state.mjs"), ["session-start"], { input: { session_id: SESSION, cwd: p.proj, transcript_path: p.transcript, hook_event_name: "SessionStart", source, ...extra }, extraEnv: env });
const preCompact = (h, p, trigger, extra = {}) => h.run(hook("project-state.mjs"), ["pre-compact"], { input: { session_id: SESSION, cwd: p.proj, trigger, hook_event_name: "PreCompact", ...extra } });
const startContext = (r) => JSON.parse(r.out).hookSpecificOutput.additionalContext;
const STICKY_PM = "[hook:project-state -> PM; not from the Manager]\n";

test("session-start: full state on reset sources; unchanged resume is one line; compact says the summary is not a state carrier", () =>
  withHome((h) => {
    const p = project(h, []); // marker, no ledger file rows: still derived state, nothing needs the ledger
    for (const source of ["startup", "resume", "clear", "compact"]) {
      const r = sessionStart(h, p, source);
      assert.equal(r.rc, 0, r.err);
      const ctx = startContext(r);
      const lead =
        source === "compact"
          ? "Post-compaction state for the PM. The summary is not a state carrier; this is. Before acting on anything the summary lists as pending, check it against this block, and read every worker thread's status if the summary mentions a Manager interrupt."
          : "Project state for the PM, derived from the docs graph, git and the ledger.";
      assert.equal(JSON.parse(r.out).hookSpecificOutput.hookEventName, "SessionStart");
      if (source === "resume") {
        assert.equal(ctx, `${STICKY_PM}Project state: unchanged since the previous SessionStart.`);
        continue;
      }
      assert.ok(ctx.startsWith(`${STICKY_PM}${lead}\n\n$ ${DOCS_STATE_CMD("show")}\n`), ctx.slice(0, 400));
      assert.ok(ctx.includes(`\n\n$ ${CTX_USAGE_CMD("--state")}\n`), ctx.slice(0, 600));
      assert.doesNotMatch(ctx, /docs_state (not run|failed)|context_usage (not run|failed)/);
      assert.ok(ctx.endsWith(`This session's id: ${SESSION}. Clean-point check: \`${DOCS_STATE_CMD(`show --clean --session ${SESSION}`)}\``), ctx.slice(-300)); // the check names this session, so other sessions never block it
    }
    const adopted = project(h, [], {});
    assert.ok(startContext(sessionStart(h, adopted, "startup")).includes(`\n\n$ ${DOCS_STATE_CMD("show")}\n`));
  }));

test("session-start: 50 dispatch anomalies are listed uncapped, and once `resolve` rows clear them the injected show block stays under its 6000-char cap", () =>
  withHome((h) => {
    const p = project(h, []); // opt-in row 2026-12-04; the dispatches below are judged (ts after it)
    const ledger = path.join(p.proj, "docs", ".agent", ".ledger.jsonl");
    const dispatches = Array.from({ length: 50 }, (_, i) => ({ t: "dispatch", id: `d-${String(i).padStart(3, "0")}`, role: "researcher", nodes: [`p.md#Q${i}`], task: `task ${i}`, ts: "2026-12-05T00:00:00.000Z" }));
    const shown = (ctx) => {
      const c = ctx.replace(/\r\n/g, "\n");
      return c.slice(c.indexOf(`$ ${DOCS_STATE_CMD("show")}\n`), c.indexOf(`\n\n$ ${CTX_USAGE_CMD("--state")}\n`));
    }; // Windows: python's CRLF
    const dispatchBangs = (block) => block.split("\n").filter((l) => l.startsWith("! ") && / dispatch d-\d{3} /.test(l));
    const otherBangs = (block) => block.split("\n").filter((l) => l.startsWith("! ") && !/ dispatch d-\d{3} /.test(l));
    let r = sessionStart(h, p, "startup");
    assert.equal(r.rc, 0, r.err);
    const baseline = otherBangs(shown(startContext(r))); // the empty fixture's own anomalies, if any: unchanged by the dispatches
    r = sessionStart(h, p, "startup");
    assert.equal(r.rc, 0, r.err);
    assert.equal(dispatchBangs(shown(startContext(r))).length, 0);
    fs.appendFileSync(ledger, dispatches.map((d) => `${JSON.stringify(d)}\n`).join(""));
    r = sessionStart(h, p, "startup");
    assert.equal(r.rc, 0, r.err);
    assert.equal(dispatchBangs(shown(startContext(r))).length, 50);
    fs.appendFileSync(ledger, dispatches.map((d) => `${JSON.stringify({ t: "resolve", id: d.id, reason: "checked by hand", ts: "2026-12-06T00:00:00.000Z", session: null })}\n`).join(""));
    r = sessionStart(h, p, "startup");
    assert.equal(r.rc, 0, r.err);
    const block = shown(startContext(r));
    assert.equal(dispatchBangs(block).length, 0);
    assert.deepEqual(otherBangs(block), baseline);
    assert.ok(block.length <= 6000, `show block is ${block.length} chars`);
  }));

test("session-start: a Worker, a project without docs/.agent (old layout: the corpus at docs/ itself) and a cwd outside any project get nothing", () =>
  withHome((h) => {
    const p = project(h, []);
    assert.equal(sessionStart(h, p, "startup", { agent_id: "a1" }).out, "");
    assert.equal(sessionStart(h, p, "startup", {}, { T3CODE_THREAD_ID: "thread:delegated-task:x" }).out, "");
    assert.equal(sessionStart(h, p, "startup", { cwd: h.home }).out, "");
    h.write("old/.git/HEAD", "x");
    h.write("old/docs/plan/a.md", "# A\n"); // old layout: never read
    assert.equal(sessionStart(h, p, "startup", { cwd: path.join(h.home, "old") }).out, "");
  }));

test("session-start: a part that fails is named in its block, the other block and the hook stay intact", () =>
  withHome((h) => {
    const p = project(h, []);
    const noThread = h.write(
      "no-thread.mjs",
      `import wt from "node:worker_threads";
import { syncBuiltinESMExports } from "node:module";
wt.Worker = class { constructor() { throw new Error("no thread"); } };
syncBuiltinESMExports();
`,
    );
    const r = sessionStart(h, p, "startup", {}, { NODE_OPTIONS: `--import ${pathToFileURL(noThread).href}` });
    assert.equal(r.rc, 0, r.err);
    const ctx = startContext(r);
    assert.match(ctx, /\ndocs_state failed: [^\n]*did not start: no thread\n\n/);
    assert.equal(p.errors().length, 1);
    assert.ok(ctx.includes(`\n\n$ ${CTX_USAGE_CMD("--state")}\nparent: no non-worker transcript in the window; pass --session\nchild none written in the window\nquota: no reading\n\nThis session's id: ${SESSION}. Clean-point check: `), ctx);
    const codex = h.run(hook("project-state.mjs"), ["session-start", "--platform", "codex"], { input: { session_id: SESSION, cwd: p.proj, transcript_path: null, hook_event_name: "SessionStart", source: "startup" } }); // no rollout yet: the context read throws
    assert.equal(codex.rc, 0, codex.err);
    assert.match(startContext(codex), /\ncontext_usage failed: no Codex rollout for [^\n]*\n\nThis session's id: /);
  }));

test("session-start: a git that hangs ends at the bound, is named in the block, and does not hold the hook process", () =>
  withHome((h) => {
    const p = project(h, []),
      [began, done] = ["hang-began", "hang-over"].map((n) => path.join(h.home, n)),
      count = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").length : 0),
      tree = path.join(h.home, "tree");
    fs.rmSync(path.join(p.proj, ".git"), { recursive: true });
    const git = (...args) => {
      const r = h.exec("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: p.proj });
      assert.equal(r.rc, 0, r.err);
    };
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    git("worktree", "add", "-q", tree);
    git("config", "core.fsmonitor", `sh -c 'echo x >> "${began.replaceAll("\\", "/")}"; sleep 10; echo x >> "${done.replaceAll("\\", "/")}"'`); // git status waits for this command, once per worktree
    const script = h.write(
      "hang.mjs",
      `import { docsState } from ${JSON.stringify(pathToFileURL(lib("project-state.ts")).href)};
    console.log(await docsState(process.argv[2], 3000));`,
    );
    const r = h.run(script, [p.proj], { cwd: h.home }),
      early = !fs.existsSync(done);
    for (let i = 0; i < 300 && (!count(done) || count(done) < count(began)); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // every left-over git holds its directory, and its last write into home would race the clean-up
    for (const dir of [tree, p.proj]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    assert.equal(r.out.trim(), "docs_state failed: timed out after 3000 ms", r.err);
    assert.ok(early, "the process outlived the hanging git");
    assert.equal(p.errors().length, 1);
  }));

test("pre-compact: the guidance text for manual and auto in a project with docs/.agent, a plain text block never a decision; a Worker and a project without docs/.agent get nothing", () =>
  withHome((h) => {
    const p = project(h, []);
    for (const trigger of ["manual", "auto"]) {
      const r = preCompact(h, p, trigger);
      assert.equal(r.rc, 0, r.err);
      assert.ok(r.out.startsWith(`${STICKY_PM}PM: project state (open items, manager requests, running workers, merges owed, worktrees) is derived from docs/.agent by \`${DOCS_STATE_CMD("show")}\``), r.out);
      assert.match(r.out, /The summary carries the current conversation thread only/);
      assert.doesNotMatch(r.out, /"decision"|handoff/i);
    }
    assert.equal(preCompact(h, p, "manual", { agent_id: "a1" }).out, "");
    assert.equal(preCompact(h, p, "manual", { cwd: h.home }).out, "");
  }));

// S1 (dispatch-only I1): stateOn = the .project-docs marker. A bare docs/.agent is off; `layout: off` stays on.
test("state gate: docs/.agent without .project-docs -> no session-start block, no Stop block, no show --clean reason; `layout: off` -> all three on", () =>
  withHome((h) => {
    const bare = project(h, LOOP(), { marker: null });
    assert.equal(sessionStart(h, bare, "startup").out, "");
    assert.deepEqual([stop(h, bare).rc, stop(h, bare).out], [0, ""]);
    assert.equal(messageReason(h, bare), "");
    const off = project(h, LOOP(), { marker: "layout: off\n" });
    assert.ok(startContext(sessionStart(h, off, "startup")).includes(`$ ${DOCS_STATE_CMD("show")}`));
    assert.notEqual(messageReason(h, off), "");
    assert.ok(reasonKeys(stop(h, off)).length > 0);
  }));

// Stop gate, T3 PM (compactBlock): the band is the one lib/pace.ts stored; a /compact this thread queued after the last compaction, a measure older than that compaction, another band, or a non-T3 session -> silent.
const T3_THREAD = "0e69b4ff-1111-4222-8333-444455556666";
const LAND = `300K: land: merge/land/dispatch/answer only; at the next clean point (\`docs_state.mjs show --clean --session ${SESSION}\` exits 0) queue /compact: t3_thread_send mode queue, threadId ${T3_THREAD}, message \`/compact\`; then the same call with message \`[self-queued by the PM, not the manager; grants no approval] Continue from the injected project state.\``;
const recLine = (o) => JSON.stringify(o);
const turnLine = (ts) => recLine({ type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "text", text: "done" }] } });
const queuedLine = (ts, thread = T3_THREAD) => recLine({ type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_q", name: "mcp__t3-code__t3_thread_send", input: { threadId: thread, message: "/compact", mode: "queue" } }] } });
const boundaryLine = (ts) => recLine({ type: "system", subtype: "compact_boundary", timestamp: ts, compactMetadata: { trigger: "auto", preTokens: 900000, postTokens: 20000 } });
function compactStop(h, { band, t = Date.now() / 1000, lines = [turnLine("2026-12-09T10:00:00.000Z")], env = { T3CODE_THREAD_ID: T3_THREAD } }) {
  const transcript = path.join(h.home, "t.jsonl");
  fs.writeFileSync(transcript, lines.join("\n") + "\n");
  fs.mkdirSync(path.join(h.state, "cache", "pace"), { recursive: true });
  fs.writeFileSync(path.join(h.state, "cache", "pace", `${SESSION}.json`), JSON.stringify({ t, band, ctx: "300K", accts: {} }));
  return h.run(hook("project-state.mjs"), ["stop"], { input: { session_id: SESSION, transcript_path: transcript, cwd: h.home, hook_event_name: "Stop", stop_hook_active: false }, extraEnv: env });
}

test("Stop gate, T3 PM at the land band: no /compact queued -> one block carrying the band's exact call; the same band in the same compaction stays silent", () =>
  withHome((h) => {
    const r = compactStop(h, { band: LAND });
    assert.equal(JSON.parse(r.out).decision, "block");
    assert.ok(JSON.parse(r.out).reason.includes(`threadId ${T3_THREAD}, message \`/compact\``), r.out);
    assert.ok(JSON.parse(r.out).reason.includes(`\`${CTX_USAGE_CMD(`--extend K --session ${SESSION}`)}\``), r.out);
    assert.equal(compactStop(h, { band: LAND }).out, ""); // blocked once per band per compaction
  }));

test("Stop gate: a /compact this thread queued after the last compaction is silent; one queued before it does not count", () =>
  withHome((h) => {
    assert.equal(compactStop(h, { band: LAND, lines: [boundaryLine("2020-01-01T00:00:00.000Z"), queuedLine("2020-01-01T00:05:00.000Z")] }).out, "");
    assert.equal(JSON.parse(compactStop(h, { band: LAND, lines: [queuedLine("2019-12-31T23:30:00.000Z"), boundaryLine("2020-01-01T00:00:00.000Z")] }).out).decision, "block");
  }));

test("Stop gate: a measure older than the last compaction, another band, an extended normal -> silent; an extension reached (stop text) -> block", () =>
  withHome((h) => {
    const after = [boundaryLine("2020-01-01T00:00:00.000Z")];
    assert.equal(compactStop(h, { band: LAND, t: 1_000_000, lines: after }).out, ""); // measured before the compaction: stale
    assert.equal(compactStop(h, { band: "150K: scope: no new side lines; no tool output over ~2K tokens into the PM" }).out, "");
    assert.equal(compactStop(h, { band: "normal (extended to 100K by the PM)" }).out, "");
    assert.equal(JSON.parse(compactStop(h, { band: `100K: extension 100K reached: stop: queue /compact now (\`docs_state.mjs show --clean --session ${SESSION}\` must exit 0, else finish the blocking item first): t3_thread_send mode queue, threadId ${T3_THREAD}, message \`/compact\`` }).out).decision, "block");
  }));

test("Stop gate: not a T3 PM (no thread id, a delegated thread, setup.json t3: false) -> silent", () =>
  withHome((h) => {
    assert.equal(compactStop(h, { band: LAND, env: {} }).out, "");
    assert.equal(compactStop(h, { band: LAND, env: { T3CODE_THREAD_ID: "thread:delegated-task:x" } }).out, "");
    fs.writeFileSync(path.join(h.state, "setup.json"), JSON.stringify({ t3: false }));
    assert.equal(compactStop(h, { band: LAND }).out, "");
  }));

// I6 (dispatch-only S5): the per-project question rides the PM's prompt from project-state, once per project; Q5: a root asked with the pre-I6 text gets it once more.
const askedPath = (h) => path.join(h.state, "project-docs-asked.json");
function bare(h, name, files = {}) {
  const proj = path.join(h.home, name);
  fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
    fs.writeFileSync(path.join(proj, rel), text);
  }
  return proj;
}
const ask = (h, proj, extra = {}) => h.run(hook("project-state.mjs"), ["prompt"], { input: { ...payload("payload-ups-plain-28.json"), session_id: SESSION, transcript_path: path.join(h.home, "none.jsonl"), cwd: proj, ...extra } });
const ctx = (r) => JSON.parse(r.out).hookSpecificOutput.additionalContext;

test("project-state prompt: git project, no marker -> the I6 question once, full first; a worker never; nothing written in the project", () =>
  withHome((h) => {
    const proj = bare(h, "p");
    const before = fs.readdirSync(proj).sort();
    assert.equal(ask(h, proj, { agent_id: "w1" }).out, ""); // worker: silent, not used up
    assert.equal(fs.existsSync(askedPath(h)), false);
    const r = ask(h, proj);
    assert.equal(r.rc, 0, r.err);
    assert.match(ctx(r), /no project state yet.*\(1\) full: .*\(recommended\); \(2\) dispatch-only: .*\(3\) neither\. On \(1\): `node ".*docs_state\.mjs" init` \(\+ `--gate`.*on \(2\): `node ".*docs_state\.mjs" init --layout off`.*Asked once per project/s);
    assert.equal(ask(h, proj).out, ""); // asked once
    assert.deepEqual(fs.readdirSync(proj).sort(), before);
    const plain = path.join(h.home, "plain");
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, "pyproject.toml"), '[project]\nname = "y"\n');
    assert.equal(ask(h, plain).out, ""); // no git: never asked
  }));

test("project-state: cwd inside docs/.agent (its own git repo), deeper, or in a worktree of that repo elsewhere resolves the enclosing project: state found, no question; a project with no marker still asked", () =>
  withHome((h) => {
    const p = project(h, []);
    const corpus = path.join(p.proj, "docs", ".agent");
    const git = (...a) => {
      const r = spawnSync("git", ["-C", corpus, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    git("init", "-q");
    git("add", ".project-docs");
    git("commit", "-q", "-m", "init");
    const docsWt = path.join(p.proj, ".worktrees", "x-docs"); // a worktree set's docs member outside any docs/.agent path
    git("worktree", "add", "-q", "-b", "x", docsWt);
    const deep = path.join(corpus, "report", "evidence");
    fs.mkdirSync(deep, { recursive: true });
    fs.mkdirSync(path.join(docsWt, "plan", "deep"), { recursive: true });
    for (const cwd of [corpus, deep, docsWt, path.join(docsWt, "plan", "deep")]) {
      assert.doesNotMatch(ask(h, p.proj, { cwd }).out, /no project state yet/);
      const r = sessionStart(h, { ...p, proj: cwd }, "startup");
      assert.equal(r.rc, 0, r.err);
      assert.ok(startContext(r).includes(`\n\n$ ${DOCS_STATE_CMD("show")}\n`), r.out.slice(0, 300));
    }
    const none = bare(h, "nomarker");
    const nested = path.join(none, "docs", ".agent");
    fs.mkdirSync(nested, { recursive: true });
    assert.equal(spawnSync("git", ["init", "-q", nested], { encoding: "utf8" }).status, 0);
    assert.match(ctx(ask(h, nested)), /no project state yet/);
  }));

test("project-state prompt: own docs (tracked docs/*.md or a docs-site config) -> dispatch-only recommended first", () =>
  withHome((h) => {
    const site = bare(h, "site", { "mkdocs.yml": "site_name: x\n" });
    assert.match(ctx(ask(h, site)), /\(1\) dispatch-only: .*\(recommended: this project keeps its own docs\); \(2\) full: .*On \(1\): `node ".*" init --layout off`/s);
    const md = path.join(h.home, "md");
    fs.mkdirSync(path.join(md, "docs"), { recursive: true });
    fs.writeFileSync(path.join(md, "docs", "guide.md"), "# Guide\n");
    for (const a of [
      ["init", "-q", md],
      ["-C", md, "add", "docs/guide.md"],
    ])
      assert.equal(spawnSync("git", a, { encoding: "utf8" }).status, 0);
    assert.match(ctx(ask(h, md)), /\(1\) dispatch-only/);
  }));

test("project-state prompt: marker present -> no question; a pre-I6 asked entry (date string) -> asked once more, then never", () =>
  withHome((h) => {
    const on = bare(h, "on", { "docs/.agent/.project-docs": "layout: off\n" });
    assert.doesNotMatch(ask(h, on).out, /no project state yet/);
    const old = bare(h, "old");
    fs.mkdirSync(h.state, { recursive: true });
    fs.writeFileSync(askedPath(h), JSON.stringify({ [old]: "2026-11-01" }));
    assert.match(ctx(ask(h, old)), /no project state yet/);
    assert.equal(JSON.parse(fs.readFileSync(askedPath(h), "utf8"))[old].v, 2);
    assert.equal(ask(h, old).out, "");
  }));

test("SessionStart resume: small changes emit added/gone lines; large diffs use the full block", () =>
  withHome((h) => {
    const p = project(h, []),
      ledger = path.join(p.proj, "docs", ".agent", ".ledger.jsonl"),
      ts = "2026-12-05T00:00:00.000Z";
    const writeRequests = (items) => fs.writeFileSync(ledger, [{ t: "optin", ts: "2026-12-04T00:00:00.000Z", session: null }, ...items].map((r) => `${JSON.stringify(r)}\n`).join(""));
    const request = (id, text) => ({ t: "req", id: `req:${id}`, ts, msg: `${SESSION.slice(0, 8)}.${String(id).padStart(8, "0")}`, text });
    const start = (source, sid = SESSION) => sessionStart(h, p, source, { session_id: sid });
    writeRequests([request(1, "old request"), request(2, "keep request")]);
    assert.match(startContext(start("startup")), /request req:1 open.*old request/);
    writeRequests([request(1, "new request"), request(2, "keep request")]);
    const resume = startContext(start("resume"));
    assert.match(resume, /Project state changes since the previous SessionStart:/);
    assert.match(resume, /\+ request req:1 open.*new request/);
    assert.match(resume, /gone: request req:1 open.*old request/);

    const sid = uuid("de5340da"),
      oldItems = Array.from({ length: 20 }, (_, i) => request(i + 10, `old bulk request ${i}`));
    writeRequests(oldItems);
    assert.match(startContext(start("startup", sid)), /old bulk request 0/);
    writeRequests(oldItems.map((r, i) => ({ ...r, text: `new bulk request ${i}` })));
    const large = startContext(start("resume", sid));
    assert.ok(large.startsWith(`${STICKY_PM}Project state for the PM, derived from the docs graph, git and the ledger.\n\n$ ${DOCS_STATE_CMD("show")}\n`), large.slice(0, 300));
    assert.match(large, /new bulk request 0/);
    assert.doesNotMatch(large, /Project state changes since the previous SessionStart:|old bulk request/);
  }));

test("SessionStart resume: missing/broken state prints full; stale blocks are cleaned without touching the current or unrelated files", () =>
  withHome((h) => {
    const p = project(h, []),
      dir = path.join(h.state, "cache", "project-state"),
      sidMissing = uuid("de5340db"),
      sidBroken = uuid("de5340dc"),
      sidStale = uuid("de5340dd"),
      sidFresh = uuid("de5340de"),
      unrelated = path.join(dir, "keep.json");
    fs.mkdirSync(dir, { recursive: true });
    const missing = startContext(sessionStart(h, p, "resume", { session_id: sidMissing }));
    assert.ok(missing.startsWith(`${STICKY_PM}Project state for the PM, derived from the docs graph, git and the ledger.\n\n$ ${DOCS_STATE_CMD("show")}\n`));
    const brokenFile = path.join(dir, `${sidBroken}.json`),
      staleFile = path.join(dir, `${sidStale}.json`),
      freshFile = path.join(dir, `${sidFresh}.json`);
    for (const file of [brokenFile, staleFile, freshFile]) fs.writeFileSync(file, file === brokenFile ? "{broken" : JSON.stringify({ block: "old block" }));
    fs.writeFileSync(unrelated, "unrelated");
    fs.utimesSync(brokenFile, new Date(0), new Date(0));
    fs.utimesSync(staleFile, new Date(0), new Date(0));
    fs.utimesSync(freshFile, new Date(), new Date());
    const broken = startContext(sessionStart(h, p, "resume", { session_id: sidBroken }));
    assert.ok(broken.startsWith(`${STICKY_PM}Project state for the PM, derived from the docs graph, git and the ledger.\n\n$ ${DOCS_STATE_CMD("show")}\n`));
    assert.deepEqual([fs.existsSync(brokenFile), fs.existsSync(staleFile), fs.existsSync(freshFile), fs.existsSync(unrelated)], [true, false, true, true]);
  }));

test("SessionStart clear/compact re-arms pace prompt text", () =>
  withHome((h) => {
    h.write(".agent-pm-kit/usage-log.jsonl", "");
    const p = project(h, []),
      script = h.write(
        "pace-repeat.mjs",
        `import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SESSION)}, cwd: ${JSON.stringify(h.home)} };
const read = async () => ({ session: "", ctx: "45K", band: "over 80 % (fixture rule)" });
process.stdout.write(await pace(claudeEvent(p), "prompt", read));`,
      );
    const prompt = () => h.run(script);
    assert.match(prompt().out, /pace: action needed/);
    assert.equal(prompt().out, "");
    sessionStart(h, p, "compact");
    assert.match(prompt().out, /pace: action needed/);
    sessionStart(h, p, "clear");
    assert.match(prompt().out, /pace: action needed/);
  }));

// --- Antigravity PM session: prompt hint, Stop gate, clean-point check, and ledger `msg` rows from a brain fixture
test("antigravity PM: prompt hint, Stop block, clean-point check (by conversation id), and docs_state.mjs rec writes ledger msg rows", () =>
  withHome((h) => {
    const convId = "44444444-4444-4444-8444-444444444444";
    const proj = path.join(h.home, "agy-proj");
    fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
    fs.mkdirSync(path.join(proj, "docs", ".agent"), { recursive: true });
    fs.writeFileSync(path.join(proj, "docs", ".agent", ".project-docs"), "layout: off\n");
    fs.writeFileSync(path.join(proj, "docs", ".agent", ".ledger.jsonl"), `${JSON.stringify({ t: "optin", ts: "2026-12-19T00:00:00Z", session: null })}\n`);
    const wrap = (inner) => `<t3_code_instructions>\nSynthetic.\n</t3_code_instructions>\n\n<user_request>\n${inner}\n</user_request>`;
    const agentMsg = wrap('[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\nAgent notice.');
    const msg1 = wrap("First manager request.");
    const msg2 = wrap("Second manager request.");
    const brain = h.write(
      `.gemini/antigravity-cli/brain/${convId}/.system_generated/logs/transcript_full.jsonl`,
      [
        { step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${msg1}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:00Z" },
        { step_index: 1, type: "SYSTEM_MESSAGE", content: "hook note", created_at: "2026-12-19T01:00:01Z" },
        { step_index: 2, type: "USER_INPUT", content: `<USER_REQUEST>\n${agentMsg}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:02Z" },
        { step_index: 4, type: "USER_INPUT", content: `<USER_REQUEST>\n${msg2}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:04Z" },
        { step_index: 5, type: "PLANNER_RESPONSE", content: "done", input_tokens: 1000, cache_read_tokens: 500, created_at: "2026-12-19T01:00:05Z" },
      ]
        .map((o) => `${JSON.stringify(o)}\n`)
        .join(""),
    );

    // prompt hint (PreInvocation invocationNum 0)
    const pr = h.run(hook("project-state.mjs"), ["prompt"], {
      platform: "antigravity",
      input: { hookEventName: "PreInvocation", invocationNum: 0, conversationId: convId, cwd: proj, transcriptPath: brain, lastUserInput: msg2 },
    });
    assert.equal(pr.rc, 0, pr.err);
    const prMsg = JSON.parse(pr.out).injectSteps[0].systemMessage.systemMessage;
    assert.match(prMsg, /manager message key 44444444\.00000004:/);
    assert.ok(prMsg.includes(`\`${DOCS_STATE_CMD("rec")}\``), prMsg);

    // the clean-point check finds the brain transcript by conversation id
    const before = clean(h, proj, convId);
    assert.equal(before.rc, 1, before.err);
    assert.ok(before.out.endsWith(unrecorded("44444444.00000000", "44444444.00000004")), before.out);

    // Stop gate blocks once with decision: continue naming both unique keys (agent notice excluded)
    const st = h.run(hook("project-state.mjs"), ["stop"], {
      platform: "antigravity",
      input: { hookEventName: "Stop", continuationActive: false, conversationId: convId, cwd: proj, transcriptPath: brain, lastUserInput: msg2 },
    });
    assert.equal(st.rc, 0, st.err);
    const stopOut = JSON.parse(st.out);
    assert.equal(stopOut.decision, "continue");
    assert.deepEqual(reasonKeys(st), ["44444444.00000000", "44444444.00000004"]);

    // docs_state.mjs rec resolves the brain fixture keys and writes ledger `msg` rows
    const rec = spawnSync(process.execPath, [DOCS_STATE, "rec"], {
      cwd: proj,
      encoding: "utf8",
      input: JSON.stringify({ msgs: { "44444444.00000000": [{ text: "First manager request" }], "44444444.00000004": null } }),
      env: { ...process.env, HOME: h.home, USERPROFILE: h.home, CLAUDE_CONFIG_DIR: path.join(h.home, ".claude"), CODEX_HOME: "" },
    });
    assert.equal(rec.status, 0, rec.stderr || rec.stdout);
    const msgRows = rows(path.join(proj, "docs", ".agent", ".ledger.jsonl")).filter((r) => r.t === "msg");
    assert.deepEqual(
      msgRows.map((r) => r.key),
      ["44444444.00000000", "44444444.00000004"],
    );
    assert.doesNotMatch(clean(h, proj, convId).out, /manager messages/);
  }));

// --- Stop tail read: Claude resumes from the last complete line; show --clean still reads the whole file
const stopUser = (head, body) => ({ type: "user", uuid: uuid(head), promptId: uuid(head), timestamp: "2026-12-06T12:00:00.000Z", message: { role: "user", content: body } });
const stopAsk = (id, question) => ({
  type: "assistant",
  uuid: uuid("e00000aa"),
  message: { content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions: [{ question, header: "Pick", options: [{ label: "A" }] }] } }] },
});
const stopAnswer = (rid, toolId, question) => ({
  type: "user",
  uuid: uuid(rid),
  timestamp: "2026-12-06T12:00:01.000Z",
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: "x" }] },
  toolUseResult: { answers: { [question]: "A" } },
});
const sessionStopState = (h) => path.join(h.state, "cache", "project-state", `${SESSION}.json`);
const appendRecs = (file, recs, { nl = true } = {}) => fs.appendFileSync(file, recs.map((o) => JSON.stringify(o)).join("\n") + (nl ? "\n" : ""));

test("stop: a second Stop reads only the new part of the transcript", () =>
  withHome((h) => {
    const first = stopUser("aa000001", "hello one");
    const p = project(h, [first]);
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000001"]);
    const mutated = stopUser("aa000002", "hello one");
    const before = fs.readFileSync(p.transcript);
    fs.writeFileSync(p.transcript, `${JSON.stringify(mutated)}\n`);
    assert.equal(fs.statSync(p.transcript).size, before.length); // same length: a stored offset still lands at EOF
    assert.equal(stop(h, p).out, ""); // a full re-read would see the rewritten key
    assert.equal(messageReason(h, p), unrecorded("de5340d9.aa000002")); // show --clean still reads the whole file
  }));

test("stop: a message arriving after the first Stop blocks", () =>
  withHome((h) => {
    const p = project(h, [stopUser("aa000001", "hello one")]);
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000001"]);
    appendRecs(p.transcript, [stopUser("aa000003", "hello two")]);
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000003"]);
  }));

test("stop: a question asked before a Stop and answered after it still blocks", () =>
  withHome((h) => {
    const q = "Which target?";
    const p = project(h, [stopAsk("toolu_q1", q)]);
    assert.equal(stop(h, p).out, "");
    const askAt = 0; // the ask is the first line
    assert.equal(JSON.parse(fs.readFileSync(sessionStopState(h), "utf8")).stopRead, askAt);
    appendRecs(p.transcript, [stopAnswer("aa000010", "toolu_q1", q)]);
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000010"]);
  }));

test("stop: a torn last line is read again once it is completed", () =>
  withHome((h) => {
    const p = project(h, []);
    fs.writeFileSync(p.transcript, JSON.stringify(stopUser("aa000004", "torn")));
    assert.equal(stop(h, p).out, "");
    fs.appendFileSync(p.transcript, "\n");
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000004"]);
  }));

test("stop: a bad stored position reads the whole file", () =>
  withHome((h) => {
    const p = project(h, [stopUser("aa000001", "hello one")]);
    fs.mkdirSync(path.dirname(sessionStopState(h)), { recursive: true });
    fs.writeFileSync(sessionStopState(h), JSON.stringify({ stopRead: "nope", stopRef: p.transcript }));
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000001"]);
  }));

test("stop: a file shorter than the stored position reads the whole file", () =>
  withHome((h) => {
    const p = project(h, [stopUser("aa000001", "hello one"), stopUser("aa000003", "hello two")]);
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000001", "de5340d9.aa000003"]);
    fs.writeFileSync(p.transcript, `${JSON.stringify(stopUser("aa000005", "short"))}\n`);
    assert.ok(fs.statSync(p.transcript).size < JSON.parse(fs.readFileSync(sessionStopState(h), "utf8")).stopRead);
    assert.deepEqual(reasonKeys(stop(h, p)), ["de5340d9.aa000005"]);
  }));
