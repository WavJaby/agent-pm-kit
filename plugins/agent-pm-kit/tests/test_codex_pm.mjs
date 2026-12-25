// SPDX-License-Identifier: MIT
// Codex PM hooks (req323 C6a): the delegate_task ledger row from a Codex PostToolUse payload, the Stop gate's block on unrecorded manager message keys, last-stop, and the lang-check verdict on a Codex Stop payload.
// Run through the hook entries on a synthetic rollout: placeholder uuids, synthetic text, cwd in a temp home (never the repo).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { transcriptAt } from "../lib/platform/codex.ts";
import { languageVerdict } from "../lib/lang-check.ts";
import { PM } from "../lib/sticky.ts";
import { SID, hook, rows, withHome } from "./harness.mjs";

const TURN_1 = SID.replace(/.{8}$/, "00000001");
const TURN_2 = SID.replace(/.{8}$/, "00000002");
const ROLLOUT = `rollout-2026-12-13T19-46-01-${SID}.jsonl`;
const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const OPT_IN = "2026-12-04T00:00:00.000Z";
const PM_TEXT = "Please dispatch the synthetic task.";

const jsonl = (...records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";
const meta = { timestamp: "2026-12-13T11:46:02.000Z", type: "session_meta", payload: { id: SID } };
const userItem = (id, turn, text, timestamp) => ({ timestamp, type: "event_msg", payload: { type: "item_completed", turn_id: turn, item: { type: "UserMessage", id, content: [{ type: "text", text }] } } });

// Git root with the state marker and the opt-in ledger row; the ledger is read back by the tests.
function project(h) {
  const proj = path.join(h.home, "proj");
  fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
  h.write("proj/docs/.agent/.project-docs", "");
  h.write("proj/docs/.agent/.ledger.jsonl", `${JSON.stringify({ t: "optin", ts: OPT_IN, session: null })}\n`);
  return { proj, ledger: path.join(proj, "docs", ".agent", ".ledger.jsonl") };
}

test("PostToolUse delegate_task on Codex: one dispatch row read from the {content, structuredContent, isError} result", () =>
  withHome((h) => {
    const { proj, ledger } = project(h);
    const rollout = h.write(`rollouts/${ROLLOUT}`, jsonl(meta, userItem(ID_1, TURN_1, PM_TEXT, "2026-12-13T11:46:10.000Z")));
    const brief = "Act as the implementer for this task.\n\nRole: implementer\nTask: synthetic-c6a\nNodes: plan/x.md#S1\n";
    const result = { taskId: "task-synthetic-1", childThreadId: "thread-synthetic-1" };
    const payload = {
      session_id: SID,
      turn_id: TURN_1,
      transcript_path: rollout,
      cwd: proj,
      hook_event_name: "PostToolUse",
      model: "gpt-6-luna",
      permission_mode: "default",
      tool_name: "mcp__t3_code_direct__delegate_task",
      tool_use_id: "call_synthetic_1",
      tool_input: { task: brief, title: "child", target: { providerInstanceId: "codex", model: "gpt-6-luna" }, mode: "async" },
      tool_response: { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: false },
    };
    const r = h.run(hook("dispatch-log.mjs"), ["post-tool"], { input: payload, cwd: proj, platform: "codex" });
    assert.equal(r.rc, 0, r.err);
    const dispatch = rows(ledger).filter((x) => x.t === "dispatch");
    assert.equal(dispatch.length, 1, JSON.stringify(rows(ledger)));
    assert.equal(dispatch[0].id, "task-synthetic-1");
    assert.equal(dispatch[0].thread, "thread-synthetic-1");
    assert.equal(dispatch[0].tool, "delegate_task");
    assert.equal(dispatch[0].role, "implementer");
    assert.deepEqual(dispatch[0].nodes, ["plan/x.md#S1"]);
    assert.equal(dispatch[0].task, "synthetic-c6a");
    assert.equal(dispatch[0].model, "gpt-6-luna");
    assert.equal(dispatch[0].session, SID);
  }));

test("Stop on Codex: blocks once per unrecorded manager key from the rollout; a repeat stop (stop_hook_active) names only new keys; a recorded key never blocks", () =>
  withHome((h) => {
    const { proj, ledger } = project(h);
    const rollout = h.write(`rollouts/${ROLLOUT}`, jsonl(meta, userItem(ID_1, TURN_1, PM_TEXT, "2026-12-13T11:46:10.000Z")));
    const key1 = transcriptAt(rollout).managerMessages()[0].key;
    const stop = (active) =>
      h.run(hook("project-state.mjs"), ["stop"], {
        input: { session_id: SID, turn_id: TURN_1, transcript_path: rollout, cwd: proj, hook_event_name: "Stop", model: "gpt-6-luna", permission_mode: "default", stop_hook_active: active, last_assistant_message: "Dispatched." },
        platform: "codex",
      });

    const first = stop(false);
    assert.equal(first.rc, 0, first.err);
    const block1 = JSON.parse(first.out);
    assert.equal(block1.decision, "block");
    assert.ok(block1.reason.includes(key1), block1.reason);

    assert.equal(stop(true).out, "", "same key, stop_hook_active: no second block");

    h.write(`rollouts/${ROLLOUT}`, jsonl(meta, userItem(ID_1, TURN_1, PM_TEXT, "2026-12-13T11:46:10.000Z"), userItem(ID_2, TURN_2, "Ship it.", "2026-12-13T11:47:05.000Z")));
    const key2 = transcriptAt(rollout)
      .managerMessages()
      .find((m) => m.text === "Ship it.").key;
    const third = JSON.parse(stop(true).out);
    assert.equal(third.decision, "block");
    assert.ok(third.reason.includes(key2) && !third.reason.includes(key1), third.reason);

    fs.appendFileSync(ledger, [key1, key2].map((key) => `${JSON.stringify({ t: "msg", key, session: SID, ts: OPT_IN, reqs: null })}\n`).join(""));
    assert.equal(stop(false).out, "", "recorded keys: no block");
  }));

test("last-stop on Codex: the session's last-turn epoch is written under the state root", () =>
  withHome((h) => {
    const { proj } = project(h);
    const r = h.run(hook("last-stop.mjs"), [], { input: { session_id: SID, hook_event_name: "Stop", cwd: proj, stop_hook_active: false }, platform: "codex" });
    assert.equal(r.rc, 0, r.err);
    assert.match(fs.readFileSync(path.join(h.state, "last-stop", SID), "utf8"), /^\d+$/);
  }));

test("lang-check verdict on a Codex Stop text: English closing message wrong for PM under zh-TW, Chinese right", () => {
  assert.ok(languageVerdict("Dispatched the synthetic task and recorded it.", PM, "zh-TW"));
  assert.equal(languageVerdict("已派发合成任务并记录在案。", PM, "zh-TW"), undefined);
  assert.equal(languageVerdict("Dispatched the synthetic task and recorded it.", PM, "en"), undefined);
});
