// SPDX-License-Identifier: MIT
// Antigravity PM hooks: delegate_task / task_cancel / consult ledger rows from direct and call_mcp_tool PostToolUse payloads (string results), PreToolUse duplicate-task deny, Stop decision continue on unrecorded manager keys (not repeated on continuationActive), last-stop, and lang-check.
// Run through the hook entries and hook-run dispatcher on synthetic brain transcripts: placeholder uuids, synthetic text, cwd in a temp home.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { transcriptAt } from "../lib/platform/antigravity.ts";
import { hook, rows, withHome } from "./harness.mjs";

const CONV_A = "44444444-4444-4444-8444-444444444444";
const OPT_IN = "2026-12-04T00:00:00.000Z";
const PM_TEXT = "Please dispatch the synthetic task.";

const t3Wrap = (inner) => `<t3_code_instructions>\nSynthetic instructions.\n</t3_code_instructions>\n\n<user_request>\n${inner}\n</user_request><runtime_info>Synthetic runtime.</runtime_info><workspace_folders>\n- /synthetic\n</workspace_folders>`;
const brainRel = (id) => `brain/${id}/.system_generated/logs/transcript_full.jsonl`;
const jsonl = (...records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

const userRec = (step, text, ts) => ({ step_index: step, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap(text)}\n</USER_REQUEST>`, created_at: ts });
const assistantRec = (step, text, ts) => ({ step_index: step, type: "PLANNER_RESPONSE", content: text, created_at: ts });

function basePayload(cwd, transcriptPath, lastUserInput = t3Wrap(PM_TEXT), id = CONV_A) {
  return {
    artifactDirectoryPath: path.dirname(path.dirname(path.dirname(transcriptPath))),
    conversationId: id,
    rootConversationId: id,
    cwd,
    lastUserInput,
    modelName: "gemini-4-neon-medium",
    transcriptPath,
    workspacePaths: [cwd],
  };
}

function project(h) {
  const proj = path.join(h.home, "proj");
  fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
  h.write("proj/docs/.agent/.project-docs", "");
  h.write("proj/docs/.agent/.ledger.jsonl", `${JSON.stringify({ t: "optin", ts: OPT_IN, session: null })}\n`);
  const errLog = path.join(h.state, "hook-errors.log");
  return { proj, ledger: path.join(proj, "docs", ".agent", ".ledger.jsonl"), errors: () => (fs.existsSync(errLog) ? rows(errLog) : []) };
}

test("PostToolUse delegate_task on Antigravity: direct mcp_t3-code_delegate_task and wrapped call_mcp_tool forms log dispatch rows from string results", () =>
  withHome((h) => {
    const { proj, ledger, errors } = project(h);
    const tp = h.write(brainRel(CONV_A), jsonl(userRec(0, PM_TEXT, "2026-12-19T01:00:00Z")));
    const brief1 = "Act as the implementer for this task.\n\nRole: implementer\nTask: synthetic-direct\nNodes: plan/x.md#S1\n";
    const brief2 = "Act as the reviewer for this task.\n\nRole: reviewer\nTask: synthetic-wrapped\nNodes: plan/x.md#S2\n";
    const brief3 = "Act as the tester for this task.\n\nRole: tester\nTask: synthetic-tool-call\nNodes: plan/x.md#S3\n";
    const brief4 = "Act as the implementer for this task.\n\nRole: implementer\nTask: synthetic-wait\nNodes: plan/x.md#S4\n";

    const cases = [
      // Direct tool, plain JSON string result (A0 Q4 shape).
      {
        name: "mcp_t3-code_delegate_task",
        args: { task: brief1, title: "child-1", target: { providerInstanceId: "antigravity", model: "gemini-4-neon" }, mode: "async" },
        result: JSON.stringify({ taskId: "task-agy-1", childThreadId: "thread-agy-1" }),
      },
      // Wrapped call_mcp_tool direct ToolName with JSON-string Arguments and stringified content-block array result.
      {
        name: "call_mcp_tool",
        args: { ServerName: "t3-code", ToolName: "delegate_task", Arguments: JSON.stringify({ task: brief2, target: { providerInstanceId: "antigravity", model: "gemini-4-hydrogen" }, mode: "async" }) },
        result: JSON.stringify([{ type: "text", text: JSON.stringify({ taskId: "task-agy-2", childThreadId: "thread-agy-2" }) }]),
      },
      // Wrapped call_mcp_tool -> tool_call with object Arguments.
      {
        name: "call_mcp_tool",
        args: { ServerName: "t3-code", ToolName: "tool_call", Arguments: { name: "delegate_task", arguments: { task: brief3, target: { providerInstanceId: "codex", model: "gpt-6-luna" }, mode: "async" } } },
        result: JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ taskId: "task-agy-3", childThreadId: "thread-agy-3" }) }] }),
      },
      // Direct mcp_t3-code_tool_call with mode: "wait" completed -> dispatch + report.
      {
        name: "mcp_t3-code_tool_call",
        args: { name: "delegate_task", arguments: { task: brief4, target: { providerInstanceId: "antigravity", model: "gemini-4-neon" }, mode: "wait" } },
        result: JSON.stringify({ taskId: "task-agy-4", childThreadId: "thread-agy-4", workState: "result_available", status: "completed" }),
      },
    ];

    for (const [i, c] of cases.entries()) {
      const payload = { ...basePayload(proj, tp), hookEventName: "PostToolUse", stepIdx: i + 1, toolCall: { id: `call-${i + 1}`, name: c.name, args: c.args }, result: c.result, error: "" };
      const r = h.run(hook("dispatch-log.mjs"), ["post-tool"], { input: payload, cwd: proj, platform: "antigravity" });
      assert.equal(r.rc, 0, r.err);
    }

    const all = rows(ledger);
    const dispatches = all.filter((x) => x.t === "dispatch");
    assert.equal(dispatches.length, 4, JSON.stringify(all));
    assert.deepEqual(
      dispatches.map((d) => [d.id, d.thread, d.tool, d.role, d.task, d.nodes, d.model, d.session]),
      [
        ["task-agy-1", "thread-agy-1", "delegate_task", "implementer", "synthetic-direct", ["plan/x.md#S1"], "gemini-4-neon", CONV_A],
        ["task-agy-2", "thread-agy-2", "delegate_task", "reviewer", "synthetic-wrapped", ["plan/x.md#S2"], "gemini-4-hydrogen", CONV_A],
        ["task-agy-3", "thread-agy-3", "delegate_task", "tester", "synthetic-tool-call", ["plan/x.md#S3"], "gpt-6-luna", CONV_A],
        ["task-agy-4", "thread-agy-4", "delegate_task", "implementer", "synthetic-wait", ["plan/x.md#S4"], "gemini-4-neon", CONV_A],
      ],
    );
    const reports = all.filter((x) => x.t === "report");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].id, "task-agy-4");
    assert.equal(reports[0].status, "completed");
    assert.equal(errors().length, 0, JSON.stringify(errors()));
  }));

test("PreToolUse and PostToolUse on Antigravity: unrelated call_mcp_tool is silent (no hookError); duplicate running Task via call_mcp_tool is denied; task_cancel via call_mcp_tool closes it", () =>
  withHome((h) => {
    const { proj, ledger, errors } = project(h);
    const tp = h.write(brainRel(CONV_A), jsonl(userRec(0, PM_TEXT, "2026-12-19T01:00:00Z")));
    const brief = "Role: implementer\nTask: synthetic-busy\nNodes: plan/x.md#S1\n";

    // Unrelated call_mcp_tool (tool_search and other server) must not log hookError.
    for (const args of [
      { ServerName: "t3-code", ToolName: "tool_search", Arguments: { query: "thread" } },
      { ServerName: "other", ToolName: "delegate_task", Arguments: { task: brief } },
    ]) {
      const r = h.run(hook("dispatch-log.mjs"), ["post-tool"], {
        input: { ...basePayload(proj, tp), hookEventName: "PostToolUse", stepIdx: 1, toolCall: { id: "c0", name: "call_mcp_tool", args }, result: "[]", error: "" },
        cwd: proj,
        platform: "antigravity",
      });
      assert.equal(r.rc, 0, r.err);
      assert.equal(r.out, "");
    }
    assert.equal(errors().length, 0, JSON.stringify(errors()));

    // Dispatch once via call_mcp_tool.
    const disp = h.run(hook("dispatch-log.mjs"), ["post-tool"], {
      input: {
        ...basePayload(proj, tp),
        hookEventName: "PostToolUse",
        stepIdx: 2,
        toolCall: { id: "c1", name: "call_mcp_tool", args: { ServerName: "t3-code", ToolName: "delegate_task", Arguments: { task: brief, mode: "async" } } },
        result: JSON.stringify({ taskId: "task-busy-1", childThreadId: "thread-busy-1" }),
        error: "",
      },
      cwd: proj,
      platform: "antigravity",
    });
    assert.equal(disp.rc, 0, disp.err);

    // Second PreToolUse for the same Task via call_mcp_tool -> deny.
    const pre = h.run(hook("dispatch-log.mjs"), ["pre-tool"], {
      input: {
        ...basePayload(proj, tp),
        hookEventName: "PreToolUse",
        stepIdx: 3,
        toolCall: { id: "c2", name: "call_mcp_tool", args: { ServerName: "t3-code", ToolName: "delegate_task", Arguments: { task: brief, mode: "async" } } },
      },
      cwd: proj,
      platform: "antigravity",
    });
    assert.equal(pre.rc, 0, pre.err);
    const denied = JSON.parse(pre.out);
    assert.equal(denied.decision, "deny");
    assert.match(denied.reason, /synthetic-busy/);

    // Cancel via call_mcp_tool -> tool_call -> cancelled report row with reason.
    const cancel = h.run(hook("dispatch-log.mjs"), ["post-tool"], {
      input: {
        ...basePayload(proj, tp),
        hookEventName: "PostToolUse",
        stepIdx: 4,
        toolCall: { id: "c3", name: "call_mcp_tool", args: { ServerName: "t3-code", ToolName: "tool_call", Arguments: { name: "task_cancel", arguments: { taskId: "task-busy-1", reason: "superseded" } } } },
        result: JSON.stringify({ taskId: "task-busy-1", status: "cancel_requested" }),
        error: "",
      },
      cwd: proj,
      platform: "antigravity",
    });
    assert.equal(cancel.rc, 0, cancel.err);
    const cancelled = rows(ledger).filter((x) => x.t === "report");
    assert.equal(cancelled.length, 1);
    assert.equal(cancelled[0].id, "task-busy-1");
    assert.equal(cancelled[0].status, "cancelled");
    assert.equal(cancelled[0].reason, "superseded");
    assert.equal(errors().length, 0, JSON.stringify(errors()));
  }));

test("Stop on Antigravity: blocks with decision continue on unrecorded manager key; not repeated when continuationActive is true; recorded key never blocks", () =>
  withHome((h) => {
    const { proj, ledger } = project(h);
    const tp = h.write(brainRel(CONV_A), jsonl(userRec(0, PM_TEXT, "2026-12-19T01:00:00Z"), assistantRec(1, "Dispatched.", "2026-12-19T01:00:05Z")));
    const key1 = transcriptAt(tp).managerMessages()[0].key;
    const stop = (continuationActive, executionNum) =>
      h.run(hook("project-state.mjs"), ["stop"], {
        input: {
          ...basePayload(proj, tp),
          hookEventName: "Stop",
          continuationActive,
          executionNum,
          fullyIdle: true,
          terminationReason: "NO_TOOL_CALL",
          error: "",
        },
        platform: "antigravity",
      });

    const first = stop(false, 0);
    assert.equal(first.rc, 0, first.err);
    const block1 = JSON.parse(first.out);
    assert.equal(block1.decision, "continue");
    assert.ok(block1.reason.includes(key1), block1.reason);

    assert.equal(stop(true, 1).out, "", "same key with continuationActive: true must not repeat");

    h.write(brainRel(CONV_A), jsonl(userRec(0, PM_TEXT, "2026-12-19T01:00:00Z"), assistantRec(1, "Dispatched.", "2026-12-19T01:00:05Z"), userRec(4, "Ship it.", "2026-12-19T01:01:00Z"), assistantRec(5, "Done.", "2026-12-19T01:01:05Z")));
    const key2 = transcriptAt(tp)
      .managerMessages()
      .find((m) => m.text === "Ship it.").key;
    const third = JSON.parse(stop(true, 1).out);
    assert.equal(third.decision, "continue");
    assert.ok(third.reason.includes(key2) && !third.reason.includes(key1), third.reason);

    fs.appendFileSync(ledger, [key1, key2].map((key) => `${JSON.stringify({ t: "msg", key, session: CONV_A, ts: OPT_IN, reqs: null })}\n`).join(""));
    assert.equal(stop(false, 0).out, "", "recorded keys: no block");
  }));

test("last-stop on Antigravity: writes conversationId epoch under state root", () =>
  withHome((h) => {
    const { proj } = project(h);
    const tp = path.join(h.home, brainRel(CONV_A));
    const r = h.run(hook("last-stop.mjs"), [], {
      input: { ...basePayload(proj, tp), hookEventName: "Stop", continuationActive: false, executionNum: 0, fullyIdle: true, terminationReason: "NO_TOOL_CALL", error: "" },
      platform: "antigravity",
    });
    assert.equal(r.rc, 0, r.err);
    assert.match(fs.readFileSync(path.join(h.state, "last-stop", CONV_A), "utf8"), /^\d+$/);
  }));

test("hook-run Stop on Antigravity: merges project-state continue + last-stop + lang-check; repeat Stop with continuationActive emits no continue", () =>
  withHome((h) => {
    const { proj } = project(h);
    h.write(".agent-pm-kit/options.json", JSON.stringify({ reply_language: "zh-TW" }));
    const tp = h.write(brainRel(CONV_A), jsonl(userRec(0, PM_TEXT, "2026-12-19T01:00:00Z"), assistantRec(1, "Dispatched the synthetic task and finished the turn.", "2026-12-19T01:00:05Z")));
    const key1 = transcriptAt(tp).managerMessages()[0].key;
    const stop = (continuationActive, executionNum) =>
      h.run(hook("run.mjs"), ["Stop"], {
        input: { ...basePayload(proj, tp), hookEventName: "Stop", continuationActive, executionNum, fullyIdle: true, terminationReason: "NO_TOOL_CALL", error: "" },
        cwd: proj,
        platform: "antigravity",
      });

    const first = stop(false, 0);
    assert.equal(first.rc, 0, first.err);
    const out = JSON.parse(first.out);
    assert.equal(out.decision, "continue");
    assert.ok(out.reason.includes(key1), out.reason);
    assert.match(out.reason, /Rewrite the whole closing message in zh-TW/);
    assert.match(fs.readFileSync(path.join(h.state, "last-stop", CONV_A), "utf8"), /^\d+$/);

    const second = stop(true, 1);
    assert.equal(second.rc, 0, second.err);
    assert.equal(second.out, "", "repeat Stop with continuationActive: true must not block again");
  }));
