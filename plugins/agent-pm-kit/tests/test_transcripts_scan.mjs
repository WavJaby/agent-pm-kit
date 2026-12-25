// SPDX-License-Identifier: MIT
// Manager messages by key from Claude, Codex and Antigravity transcripts under a temp home. Every case runs on lib/transcripts-scan.ts and on its Python twin _transcripts.py, which docs_state.mjs and docs_graph.py still import.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { PLUGIN, lib, withHome } from "./harness.mjs";
import { SESSION_ENVS } from "../lib/platform/types.ts";

// Placeholder UUIDs of lint_public's ALLOWED list. A Codex key = the last 8 of the session id + the last 8 of the item id.
const CODEX = "0e69b4ff-1111-4222-8333-444455556666", ITEM = "55555555-5555-4555-8555-555555555555", AGY = "44444444-4444-4444-8444-444444444444", OWN = "11111111-1111-4111-8111-111111111111";
const T1 = "2026-12-13T11:46:10.000Z", T2 = "2026-12-14T00:00:00.000Z";
const SENDER = '[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\n';

const typed = (id, text, more = {}) => ({ type: "user", promptId: `${id}-p`, uuid: `${id}-u`, timestamp: T1, message: { role: "user", content: text }, ...more });
const item = (id, text, timestamp = T1) => ({ timestamp, type: "event_msg", payload: { type: "item_completed", turn_id: OWN, item: { type: "UserMessage", id, content: [{ type: "text", text }] } } });
const input = (step, text, created_at = T1) => ({ step_index: step, type: "USER_INPUT", created_at, content: `<USER_REQUEST>\n<user_request>\n${text}\n</user_request>\n</USER_REQUEST>` });

// Each driver takes [[function, argument, since | null], ...] as JSON and prints one {ok} | {err} per call; err only for a TranscriptError, any other failure ends the driver.
const TS = `
import { TranscriptError, scan, sessionKeys, storedText } from ${JSON.stringify(pathToFileURL(lib("transcripts-scan.ts")).href)};
import { transcriptPlatform } from ${JSON.stringify(pathToFileURL(lib("platform/index.ts")).href)};
const call = { scan: async (k, s) => Object.fromEntries(await scan(k, s)), keys: sessionKeys, text: async (k) => Object.fromEntries(await storedText(k)), platform: transcriptPlatform };
const out = [];
for (const [name, arg, since] of JSON.parse(process.argv[1])) {
  try { out.push({ ok: await call[name](arg, since ?? undefined) }); } catch (e) { if (!(e instanceof TranscriptError)) throw e; out.push({ err: e.message }); }
}
console.log(JSON.stringify(out));`;
const PY = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(path.join(PLUGIN, "skills", "project-docs", "tools"))})
import _transcripts as t
call = {"scan": lambda k, s: t.scan(k, s)[0], "keys": t.session_keys, "text": lambda k, s: t.stored_text(k), "platform": lambda p, s: t.platform_of(Path(p))}
out = []
for name, arg, since in json.loads(sys.argv[1]):
    try:
        out.append({"ok": call[name](arg, since)})
    except t.TranscriptError as e:
        out.append({"err": str(e)})
print(json.dumps(out))`;
const DRIVERS = { ts: [process.execPath, "--input-type=module", "-e", TS], py: ["uv", "run", "--no-project", "--quiet", "python", "-c", PY] };

const transcript = (h, rel, records) => h.write(rel, records.map((r) => `${JSON.stringify(r)}\n`).join(""));
const claude = (h, id, records, { project = "p", cfg = ".claude" } = {}) => transcript(h, `${cfg}/projects/${project}/${id}.jsonl`, records);
const rollout = (h, records, dir = "sessions/2026/12/13") => transcript(h, `.codex/${dir}/rollout-2026-12-13T11-46-01-${CODEX}.jsonl`, records);
const T3_BRAINS = ".t3/userdata/providers/antigravity/inst1/antigravity-acp", CLI_BRAINS = ".gemini/antigravity-cli";
const brain = (h, records, { id = AGY, root = T3_BRAINS } = {}) => transcript(h, `${root}/brain/${id}/.system_generated/logs/transcript_full.jsonl`, records);

/** One test per implementation: setup(h) writes the transcripts and returns the calls, check(results) judges the replies. */
function both(name, setup, check, env = {}) {
  for (const [impl, [cmd, ...args]] of Object.entries(DRIVERS)) {
    test(`${impl}: ${name}`, () => withHome((h) => {
      h.write(".claude/.claude.json", "{}");
      const calls = setup(h), unset = Object.fromEntries([...SESSION_ENVS, "CODEX_HOME"].map((k) => [k, ""]));
      const r = h.exec(cmd, [...args, JSON.stringify(calls)], { cwd: h.home, extraEnv: { ...unset, ...env } });
      assert.equal(r.rc, 0, r.err);
      check(JSON.parse(r.out));
    }));
  }
}
const words = ({ ok }) => Object.fromEntries(Object.entries(ok).map(([k, ms]) => [k, ms.map((m) => [m.key, m.ts, m.parts.text])]));

both("the platform is the first recognizable record's; an empty or missing file falls back to its path", (h) => {
  const file = (rel, ...records) => ["platform", transcript(h, rel, records), null];
  return [
    file("a.jsonl", input(0, "hi")), file("b.jsonl", { type: "session_meta", payload: {} }), file("transcript_full.jsonl", typed("00000001", "hi")), file("rollout-c.jsonl", { other: 1 }, typed("00000001", "hi")),
    file("rollout-empty.jsonl"), ["platform", path.join(h.home, `rollout-2026-12-13T11-46-01-${CODEX}.jsonl`), null], ["platform", path.join(h.home, "f0e1d2c3.jsonl"), null],
    ["platform", path.join(h.home, "brain", AGY, ".system_generated", "logs", "transcript_full.jsonl"), null],
  ];
}, (r) => assert.deepEqual(r.map((x) => x.ok), ["antigravity", "codex", "claude", "claude", "codex", "codex", "claude", "antigravity"]));

both("scan and stored text: a Codex rollout is found by the end of its session id", (h) => {
  rollout(h, [item(ITEM, "Please check the plan."), item(OWN, "Later.", T2)]);
  const key = "55556666.55555555";
  return [["scan", [key], null], ["scan", [key], T2], ["text", [key], null], ["keys", CODEX, null], ["keys", CODEX, T2]];
}, ([all, late, text, keys, lateKeys]) => {
  const first = ["55556666.55555555", T1, "Please check the plan."], second = ["55556666.11111111", T2, "Later."];
  assert.deepEqual(words(all), { [first[0]]: [first], [second[0]]: [second] });
  assert.deepEqual(words(late), { [second[0]]: [second] });
  assert.deepEqual([text.ok[first[0]].ts, text.ok[first[0]].parts.text], [T1, first[2]]);
  assert.deepEqual([keys.ok, lateKeys.ok], [[first[0], second[0]], [second[0]]]);
});

both("an archived Codex rollout is found too", (h) => { rollout(h, [item(ITEM, "Old.")], "archived_sessions"); return [["keys", CODEX, null], ["scan", ["55556666.55555555"], null]]; },
  ([keys, all]) => assert.deepEqual([keys.ok, Object.keys(all.ok)], [["55556666.55555555"], ["55556666.55555555"]]));

for (const root of [T3_BRAINS, CLI_BRAINS]) {
  both(`an Antigravity brain under ${root}: the typed text is a message, an agent's a notice, a hook note neither`, (h) => {
    brain(h, [input(0, "Check slice G5."), { step_index: 1, type: "SYSTEM_MESSAGE", created_at: T1, content: "hook note" }, input(2, `${SENDER}Relayed note.`)], { root });
    return [["scan", ["44444444.00000000"], null], ["text", ["44444444.00000000", "44444444.00000001", "44444444.00000002"], null], ["keys", AGY, null]];
  }, ([all, text, keys]) => {
    assert.deepEqual(words(all), { "44444444.00000000": [["44444444.00000000", T1, "Check slice G5."]] });
    assert.deepEqual([text.ok["44444444.00000000"].parts.text, text.ok["44444444.00000001"], text.ok["44444444.00000002"]], ["Check slice G5.", { why: "not found in its transcript" }, { notice: true }]);
    assert.deepEqual(keys.ok, ["44444444.00000000"]);
  });
}

both("Claude: keys of two sessions in two config dirs in one call; the record id resolves where no message has the key", (h) => {
  h.write(".claude-x/.claude.json", "{}");
  claude(h, "f0e1d2c3", [typed("00000001", "hello there"), typed("00000002", "second", { uuid: "00000003-u" }), typed("00000004", "own key wins", { uuid: "00000001-u" })]);
  claude(h, "a0b1c2d3", [typed("00000001", "other session")], { cfg: ".claude-x" });
  return [["scan", ["f0e1d2c3.00000001", "a0b1c2d3.00000001"], null], ["text", ["f0e1d2c3.00000001", "f0e1d2c3.00000003", "a0b1c2d3.00000001"], null], ["keys", "f0e1d2c3", null]];
}, ([all, text, keys]) => {
  assert.deepEqual(Object.keys(all.ok).sort(), ["a0b1c2d3.00000001", "f0e1d2c3.00000001", "f0e1d2c3.00000002", "f0e1d2c3.00000004"]);
  assert.deepEqual(Object.values(text.ok).map((x) => x.parts.text), ["hello there", "second", "other session"]);
  assert.deepEqual(keys.ok, ["f0e1d2c3.00000001", "f0e1d2c3.00000002", "f0e1d2c3.00000004"]);
});

both("no words: stored text says why, scan refuses unless a session has exactly one transcript", (h) => {
  for (const project of ["a", "b"]) claude(h, "twofiles", [typed("00000001", "copy")], { project });
  claude(h, AGY, [typed("00000001", "one prefix, two platforms")]);
  brain(h, [input(0, "hi")]);
  claude(h, "twowords", [typed("00000001", "once"), typed("00000001", "twice")]);
  return [["text", ["missing0.00000001", "twofiles.00000001", "44444444.00000001", "twowords.00000001", "twowords.00000009"], null], ["scan", ["twowords.00000001"], null],
    ["scan", ["missing0.00000001"], null], ["scan", ["twowords.00000001", "twofiles.00000001"], null], ["keys", "missing0", null]];
}, ([text, twice, none, two, keys]) => {
  assert.deepEqual(Object.values(text.ok).map((x) => x.why), ["no transcript on this host", "ambiguous: 2 transcripts", "ambiguous: 2 transcripts", "ambiguous: 2 messages", "not found in its transcript"]);
  assert.deepEqual(words(twice)["twowords.00000001"].map((m) => m[2]), ["once", "twice"]);
  assert.match(none.err, /missing0\.00000001.*: expected one local transcript for session missing0, found 0$/);
  assert.match(two.err, /twofiles\.00000001.*: expected one local transcript for session twofiles, found 2$/);
  assert.equal(keys.err, "no local transcript of session missing0");
});

both("a transcript that cannot be read is a TranscriptError naming what was asked", (h) => {
  fs.mkdirSync(path.join(h.home, ".claude/projects/p/unreadab.jsonl"), { recursive: true });
  return [["text", ["unreadab.00000001"], null], ["scan", ["unreadab.00000001"], null], ["keys", "unreadab", null]];
}, ([text, scan, keys]) => {
  for (const r of [text, scan]) assert.match(r.err, /^msgs .*unreadab\.00000001.*: /);
  assert.match(keys.err, /^session unreadab: /);
});

both("the own session's file is taken by its full id, also when another session shares the prefix", (h) => {
  claude(h, OWN, [typed("00000001", "mine")]);
  claude(h, "11111111-other", [typed("00000001", "not mine")]);
  return [["text", ["11111111.00000001"], null]];
}, ([text]) => assert.equal(text.ok["11111111.00000001"].parts?.text, "mine"), { [SESSION_ENVS[0]]: OWN });

both("an own Antigravity session likewise", (h) => {
  brain(h, [input(0, "mine")]);
  brain(h, [input(0, "not mine")], { id: "44444444-other" });
  return [["text", ["44444444.00000000"], null]];
}, ([text]) => assert.equal(text.ok["44444444.00000000"].parts?.text, "mine"), { [SESSION_ENVS[2]]: AGY });

both("a project dir linked to another names each transcript once", (h) => {
  claude(h, "f0e1d2c3", [typed("00000001", "hello")]);
  fs.symlinkSync(path.join(h.home, ".claude/projects/p"), path.join(h.home, ".claude/projects/linked"), "junction");
  return [["text", ["f0e1d2c3.00000001"], null]];
}, ([text]) => assert.equal(text.ok["f0e1d2c3.00000001"].parts?.text, "hello"));
