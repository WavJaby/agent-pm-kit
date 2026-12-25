// SPDX-License-Identifier: MIT
// Antigravity platform adapter tests: fixtures built from A0 probe key sets (synthetic text only, no private content).
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PLUGIN, rows, withHome } from "./harness.mjs";

const AGY_URL = new URL("../lib/platform/antigravity.ts", import.meta.url).href;
const NOTES_HOOK = path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-context.mjs");
const NOTE_A = "NOTE-A-7731: hop below window/4 misses transients.";
const NOTE_B = "NOTE-B-4417: 3 chosen because 4 overflowed the buffer.";
const NOTE_C = "NOTE-C-2290: spaced name.";
import { platformAdapter } from "../lib/platform/index.ts";
import { configDir, editHooksAtPostToolUse, eventOf, merge, projectRulesByHook, readEvent, render, replyIsRead, tools as agyTools, transcriptAt } from "../lib/platform/antigravity.ts";
import { antigravityContext } from "../lib/platform/antigravity-context.ts";
import { antigravitySessionKey, cliTranscriptPath, escalationsSince, stripT3Wrapper } from "../lib/platform/antigravity-transcript.ts";
import { MESSAGE_KEY, PM, WORKER, role } from "../lib/sticky.ts";

const CONV_A = "44444444-4444-4444-8444-444444444444";
const CONV_B = "55555555-5555-4555-8555-555555555555";
const SUB_A = "66666666-6666-4666-8666-666666666666";

const SENDER = '[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\n';
const t3Wrap = (inner) => `<t3_code_instructions>\nSynthetic instructions.\n</t3_code_instructions>\n\n<user_request>\n${inner}\n</user_request><runtime_info>Synthetic runtime.</runtime_info><workspace_folders>\n- /synthetic\n</workspace_folders>`;
const WORKER_BRIEF_T3 = t3Wrap(`${SENDER}Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: synthetic-task`);
const WORKER_ROLE_ONLY_T3 = t3Wrap("Role: reviewer\nTask: synthetic-task");
const PM_MSG_T3 = t3Wrap("Please check the plan for slice G1.");
const FOLLOWUP_T3 = t3Wrap(`${SENDER}Second turn follow-up without a role header.`);

const brainRel = (id) => `brain/${id}/.system_generated/logs/transcript_full.jsonl`;
const baseRow = (cwd, transcript, lastUserInput, id = CONV_A, rootId = id) => ({
  artifactDirectoryPath: path.dirname(path.dirname(path.dirname(transcript ?? brainRel(id)))),
  conversationId: id,
  cwd,
  lastUserInput,
  modelName: "gemini-4-neon-low",
  rootConversationId: rootId,
  transcriptPath: transcript,
  workspacePaths: [cwd],
});

const sessionStartRow = (cwd, transcript, lastUserInput, id = CONV_A, rootId = id) => ({
  ...baseRow(cwd, transcript, lastUserInput, id, rootId),
  hookEventName: "SessionStart",
});

const preInvocationRow = (cwd, transcript, lastUserInput, invocationNum, initialNumSteps = 1, id = CONV_A) => ({
  ...baseRow(cwd, transcript, lastUserInput, id),
  hookEventName: "PreInvocation",
  initialNumSteps,
  invocationNum,
});

const postInvocationRow = (cwd, transcript, lastUserInput, invocationNum, initialNumSteps = 1, id = CONV_A) => ({
  ...baseRow(cwd, transcript, lastUserInput, id),
  hookEventName: "PostInvocation",
  initialNumSteps,
  invocationNum,
});

const preToolRow = (cwd, transcript, name, args, id = "call-1", stepIdx = 2) => ({
  ...baseRow(cwd, transcript, WORKER_BRIEF_T3),
  hookEventName: "PreToolUse",
  stepIdx,
  toolCall: { args, id, name },
});

const postToolRow = (cwd, transcript, name, args, result, error = "", id = "call-1", stepIdx = 2) => ({
  ...preToolRow(cwd, transcript, name, args, id, stepIdx),
  hookEventName: "PostToolUse",
  result,
  error,
});

const stopRow = (cwd, transcript, continuationActive, executionNum = 0, lastUserInput = WORKER_BRIEF_T3) => ({
  ...baseRow(cwd, transcript, lastUserInput),
  hookEventName: "Stop",
  continuationActive,
  error: "",
  executionNum,
  fullyIdle: true,
  terminationReason: "NO_TOOL_CALL",
});

const jsonl = (...records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

test("antigravity adapter is registered in platform/index.ts with the dispatcher functions", () => {
  const a = platformAdapter("antigravity");
  assert.equal(a.readEvent, readEvent);
  assert.equal(a.render, render);
  assert.equal(a.tools, agyTools);
  const d = platformAdapter("antigravity");
  assert.ok(d);
  assert.equal(d.merge, merge);
  assert.equal(d.eventOf, eventOf);
  assert.equal(editHooksAtPostToolUse, true);
  assert.equal(projectRulesByHook, false);
  assert.equal("startPayload" in d, false);
});

test("readEvent parses every A0 probe event shape", () =>
  withHome(({ home, write }) => {
    const tp = write(brainRel(CONV_A), jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${WORKER_BRIEF_T3}\n</USER_REQUEST>` }));

    const ss = readEvent(JSON.stringify(sessionStartRow(home, tp, WORKER_BRIEF_T3)));
    assert.equal(ss.platform, "antigravity");
    assert.equal(ss.event, "SessionStart");
    assert.equal(ss.sessionId, CONV_A);
    assert.equal(ss.cwd, home);
    assert.equal(ss.source, "startup");
    assert.equal(ss.model, "gemini-4-neon-low");
    assert.equal(ss.prompt?.text, "Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: synthetic-task");
    assert.equal(ss.prompt?.id, null);
    assert.equal(ss.tool, null);
    assert.equal(ss.subagent, null);
    assert.equal(ss.stopActive, false);
    assert.equal(ss.lastAssistantText, null);
    assert.equal(ss.transcript?.ref, tp);
    assert.equal(ss.transcript?.sessionKey, "44444444");

    const pi0 = readEvent(JSON.stringify(preInvocationRow(home, tp, WORKER_BRIEF_T3, 0)));
    assert.equal(pi0.event, "UserPromptSubmit");
    assert.equal(pi0.source, null);

    const pi1 = readEvent(JSON.stringify(preInvocationRow(home, tp, WORKER_BRIEF_T3, 1)));
    assert.equal(pi1.event, undefined);

    const posti = readEvent(JSON.stringify(postInvocationRow(home, tp, WORKER_BRIEF_T3, 0)));
    assert.equal(posti.event, undefined);

    const targetFile = write("proj/a.ts", "export const x = 1;\n");
    const preRead = readEvent(JSON.stringify(preToolRow(home, tp, "read_file", { Path: targetFile })));
    assert.equal(preRead.event, "PreToolUse");
    assert.equal(preRead.tool?.name, "read_file");
    assert.equal(preRead.tool?.kind, "read");
    assert.equal(preRead.tool?.useId, "call-1");
    assert.deepEqual(preRead.tool?.paths, []); // PostToolUse only

    const postRead = readEvent(JSON.stringify(postToolRow(home, tp, "read_file", { Path: targetFile }, "export const x = 1;\n")));
    assert.equal(postRead.event, "PostToolUse");
    assert.equal(postRead.tool?.response, "export const x = 1;\n");
    assert.deepEqual(postRead.tool?.paths, [targetFile]);

    const stop0 = readEvent(JSON.stringify(stopRow(home, tp, false, 0)));
    assert.equal(stop0.event, "Stop");
    assert.equal(stop0.stopActive, false);
    assert.equal(stop0.tool, null); // Stop's `error: ""` must not fabricate a tool

    const stop1 = readEvent(JSON.stringify(stopRow(home, tp, true, 1)));
    assert.equal(stop1.stopActive, true);
  }));

test("readEvent accepts empty stdin, rejects malformed JSON, and classifies direct and wrapped T3 tools", () => {
  assert.deepEqual(readEvent(""), readEvent("{}"));
  for (const stdin of ["{", "null", "[]", "0", "false", '""']) {
    assert.throws(() => readEvent(stdin), SyntaxError, stdin);
  }
  assert.deepEqual(agyTools["dispatch-native"], []);
  const kindOf = (name, args = {}) => readEvent(JSON.stringify({ hookEventName: "PostToolUse", toolCall: { id: "t1", name, args } })).tool?.kind;
  assert.equal(kindOf("mcp_t3-code_delegate_task"), "dispatch-t3");
  assert.equal(kindOf("mcp_t3-code_task_cancel"), "cancel-t3");
  assert.equal(kindOf("mcp_t3-code_t3_pending_request"), "pending-t3");
  assert.equal(kindOf("mcp_t3-code_t3_thread_send"), "send-t3");
  assert.equal(kindOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "delegate_task", Arguments: {} }), "dispatch-t3");
  assert.equal(kindOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "tool_call", Arguments: { name: "task_cancel" } }), "cancel-t3");
  assert.equal(kindOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "tool_call", Arguments: JSON.stringify({ name: "t3_thread_send" }) }), "send-t3");
  assert.equal(kindOf("mcp_t3-code_tool_call", { name: "delegate_task", arguments: { task: "hi" } }), "dispatch-t3");
  assert.equal(kindOf("mcp_t3-code_tool_call", { name: "task_cancel", arguments: { taskId: "t1" } }), "cancel-t3");
  assert.equal(kindOf("mcp_t3-code_tool_call", { name: "tool_search", arguments: {} }), null);
  assert.equal(kindOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "tool_search", Arguments: {} }), null);
  assert.equal(kindOf("call_mcp_tool", { ServerName: "other", ToolName: "delegate_task", Arguments: {} }), null);
  // Wrapped T3 calls unwrap tool.input to the inner tool arguments.
  const toolOf = (name, args) => readEvent(JSON.stringify({ hookEventName: "PostToolUse", toolCall: { id: "t1", name, args } })).tool;
  assert.deepEqual(toolOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "delegate_task", Arguments: { task: "a", mode: "async" } })?.input, { task: "a", mode: "async" });
  assert.deepEqual(toolOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "delegate_task", Arguments: JSON.stringify({ task: "b" }) })?.input, { task: "b" });
  assert.deepEqual(toolOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "tool_call", Arguments: { name: "delegate_task", arguments: { task: "c" } } })?.input, { task: "c" });
  assert.deepEqual(toolOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "tool_call", Arguments: JSON.stringify({ name: "t3_thread_send", arguments: { threadId: "th1", message: "CONSULT-ANSWER: ok" } }) })?.input, { threadId: "th1", message: "CONSULT-ANSWER: ok" });
  assert.deepEqual(toolOf("mcp_t3-code_tool_call", { name: "task_cancel", arguments: { taskId: "t1", reason: "done" } })?.input, { taskId: "t1", reason: "done" });
  assert.equal(kindOf("read_file"), "read");
  assert.equal(kindOf("run_command"), "read");
  assert.equal(kindOf("edit_file"), "edit");
  assert.equal(kindOf("write_file"), "edit");
  // Claude and Codex tools and retired Antigravity names do not match.
  for (const name of ["Agent", "Read", "Edit", "Bash", "apply_patch", "view_file", "write_to_file", "replace_file_content", "invoke_subagent"]) {
    assert.equal(kindOf(name), null, name);
  }
});

test("eventOf maps Antigravity events to core HookEventName", () => {
  const ss = eventOf("SessionStart", { conversationId: CONV_A });
  assert.deepEqual(ss, [{ event: "SessionStart", payload: { conversationId: CONV_A, hookEventName: "SessionStart" } }]);
  assert.equal(eventOf("PreInvocation", { hookEventName: "PreInvocation", invocationNum: 0 })?.[0]?.event, "UserPromptSubmit");
  assert.deepEqual(eventOf("PreInvocation", { hookEventName: "PreInvocation", invocationNum: 1 }), []);
  assert.deepEqual(eventOf("PreInvocation", { hookEventName: "PreInvocation" }), []);
  assert.deepEqual(eventOf("PostInvocation", { hookEventName: "PostInvocation", invocationNum: 0 }), []);
  assert.equal(eventOf("PreToolUse", { hookEventName: "PreToolUse" })?.[0]?.event, "PreToolUse");
  assert.equal(eventOf("PostToolUse", { hookEventName: "PostToolUse" })?.[0]?.event, "PostToolUse");
  assert.equal(eventOf("Stop", { hookEventName: "Stop" })?.[0]?.event, "Stop");
  assert.equal(eventOf("Unknown", {}), null);
});

test("stripT3Wrapper and role detection on T3-wrapped, bare, follow-up, and subagent rows", () =>
  withHome(({ home, write }) => {
    assert.equal(stripT3Wrapper("How does <user_request>foo</user_request> work?"), "How does <user_request>foo</user_request> work?");
    assert.equal(stripT3Wrapper("Role: tester\nTask: bare"), "Role: tester\nTask: bare");

    const missingTp = path.join(home, brainRel(CONV_A));
    assert.equal(role(readEvent(JSON.stringify(sessionStartRow(home, missingTp, WORKER_BRIEF_T3))), {}), WORKER);
    assert.equal(role(readEvent(JSON.stringify(sessionStartRow(home, missingTp, WORKER_ROLE_ONLY_T3))), {}), WORKER);
    assert.equal(role(readEvent(JSON.stringify(sessionStartRow(home, missingTp, PM_MSG_T3))), {}), PM);
    assert.equal(role(readEvent(JSON.stringify(sessionStartRow(home, missingTp, "Role: implementer\nTask: cli"))), {}), WORKER);
    assert.equal(role(readEvent(JSON.stringify(sessionStartRow(home, missingTp, "Plain CLI prompt"))), {}), PM);

    // Native subagent (rootConversationId != conversationId): worker only when prompt holds a brief.
    const subTp = path.join(home, brainRel(SUB_A));
    assert.equal(role(readEvent(JSON.stringify(sessionStartRow(home, subTp, PM_MSG_T3, SUB_A, CONV_A))), {}), PM);
    assert.equal(role(readEvent(JSON.stringify(sessionStartRow(home, subTp, WORKER_BRIEF_T3, SUB_A, CONV_A))), {}), WORKER);

    // Second turn follow-up without Role: keeps Worker from transcript's first USER_INPUT.
    const tp = write(brainRel(CONV_A), jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${WORKER_BRIEF_T3}\n</USER_REQUEST>` }, { step_index: 5, type: "USER_INPUT", content: `<USER_REQUEST>\n${FOLLOWUP_T3}\n</USER_REQUEST>` }));
    assert.equal(role(readEvent(JSON.stringify(preInvocationRow(home, tp, FOLLOWUP_T3, 0, 6))), {}), WORKER);

    // PM session stays PM even if turn 2 quotes a Role: line.
    const pmTp = write(brainRel(CONV_B), jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>` }));
    assert.equal(role(readEvent(JSON.stringify(preInvocationRow(home, pmTp, WORKER_ROLE_ONLY_T3, 0, 4, CONV_B))), {}), PM);
  }));

test("touchedPaths handles file tools and run_command literal reads via shell-reads.ts", () =>
  withHome(({ home, write }) => {
    const f = write("src/a.py", "x = 1\n");
    const cwd = home;
    const tp = path.join(home, brainRel(CONV_A));
    assert.deepEqual(readEvent(JSON.stringify(postToolRow(cwd, tp, "edit_file", { Path: f }, "ok"))).tool?.paths, [f]);
    assert.deepEqual(readEvent(JSON.stringify(postToolRow(cwd, tp, "write_file", { Path: "src/a.py" }, "ok"))).tool?.paths, [f]);
    assert.deepEqual(readEvent(JSON.stringify(postToolRow(cwd, tp, "run_command", { CommandLine: "cat src/a.py" }, "x = 1"))).tool?.paths, [f]);
    assert.deepEqual(readEvent(JSON.stringify(postToolRow(cwd, tp, "run_command", { CommandLine: "cat src/a.py | cat" }, "x = 1"))).tool?.paths, []);
    assert.deepEqual(readEvent(JSON.stringify(preToolRow(cwd, tp, "edit_file", { Path: f }))).tool?.paths, []);
    assert.deepEqual(readEvent(JSON.stringify(preToolRow(cwd, tp, "run_command", { CommandLine: "cat src/a.py" }))).tool?.paths, []);
  }));

test("render and merge emit injectSteps, overwriteResult (original + note), deny, continue, and log dropped notices", () =>
  withHome(({ exec, state }) => {
    assert.equal(render({ kind: "text", text: "plain" }), "plain");
    assert.deepEqual(JSON.parse(render({ kind: "context", event: "SessionStart", text: "rules" })), { injectSteps: [{ systemMessage: { systemMessage: "rules" } }] });
    assert.deepEqual(JSON.parse(render({ kind: "context", event: "PostToolUse", text: "note" })), { overwriteResult: "note" });
    assert.deepEqual(JSON.parse(render({ kind: "deny", reason: "no" })), { decision: "deny", reason: "no" });
    assert.deepEqual(JSON.parse(render({ kind: "block", reason: "finish" })), { decision: "continue", reason: "finish" });
    assert.deepEqual(JSON.parse(render({ kind: "notice", message: "hi" })), { injectSteps: [{ errorMessage: { userMessage: "hi" } }] });

    assert.equal(merge(["", "   "], "SessionStart"), "");

    const mergedStart = JSON.parse(merge([render({ kind: "context", event: "SessionStart", text: "rules" }), render({ kind: "context", event: "SessionStart", text: "note" }), render({ kind: "notice", message: "warn 1" }), render({ kind: "notice", message: "warn 2" })], "SessionStart"));
    assert.deepEqual(mergedStart, {
      injectSteps: [{ systemMessage: { systemMessage: "rules\n\nnote" } }, { errorMessage: { userMessage: "warn 1\nwarn 2" } }],
    });

    const mergedPromptNotice = JSON.parse(merge([render({ kind: "context", event: "UserPromptSubmit", text: "reminder" }), render({ kind: "notice", message: "prompt notice" })], "UserPromptSubmit"));
    assert.deepEqual(mergedPromptNotice, {
      injectSteps: [{ systemMessage: { systemMessage: "reminder" } }, { errorMessage: { userMessage: "prompt notice" } }],
    });

    const mergedPost = JSON.parse(merge([render({ kind: "context", event: "PostToolUse", text: "note A" }), render({ kind: "context", event: "PostToolUse", text: "note B" })], "PostToolUse", { result: "original output" }));
    assert.deepEqual(mergedPost, { overwriteResult: "original output\n\nnote A\n\nnote B" });

    const mergedPostEmpty = JSON.parse(merge([render({ kind: "context", event: "PostToolUse", text: "note A" })], "PostToolUse", { result: "" }));
    assert.deepEqual(mergedPostEmpty, { overwriteResult: "note A" });

    const mergedDeny = JSON.parse(merge([render({ kind: "deny", reason: "r1" }), render({ kind: "deny", reason: "r2" })], "PreToolUse"));
    assert.deepEqual(mergedDeny, { decision: "deny", reason: "r1\n\nr2" });

    const sub = exec(process.execPath, ["--input-type=module", "-e", `import { merge, render } from ${JSON.stringify(AGY_URL)}; process.stdout.write(merge([render({ kind: "block", reason: "pending" }), render({ kind: "notice", message: "cannot inject on Stop" })], "Stop"));`]);
    assert.equal(sub.rc, 0, sub.err);
    assert.deepEqual(JSON.parse(sub.out), { decision: "continue", reason: "pending" });
    const errs = rows(path.join(state, "hook-errors.log"));
    assert.equal(errs.length, 1);
    assert.match(errs[0].msg, /dropped notice/);
  }));

test("antigravity transcript: sessionKey, firstPrompt, lastAssistantText, context size, escalationsSince, and compactState", async () => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tx-")));
  const write = (rel, data) => {
    const f = path.join(home, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
    return f;
  };
  try {
    const tp = write(
      brainRel(CONV_A),
      jsonl(
        { step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:00Z" },
        { step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 1000, cache_read_tokens: 500, created_at: "2026-12-19T01:00:01Z", tool_calls: [{ name: "run_command", args: { CommandLine: '"echo old"', BypassSandbox: "true" } }] },
        { step_index: 2, type: "PLANNER_RESPONSE", content: "first reply", input_tokens: 2000, cache_read_tokens: 1500, created_at: "2026-12-19T01:00:05Z" },
        {
          step_index: 3,
          type: "PLANNER_RESPONSE",
          input_tokens: 300,
          cache_read_tokens: 3500,
          created_at: "2026-12-19T01:00:10Z",
          tool_calls: [
            { name: "run_command", args: { CommandLine: '"echo new"', BypassSandbox: "true" } },
            { name: "run_command", args: { CommandLine: '"echo safe"' } },
          ],
        },
      ),
    );
    const t = transcriptAt(tp);
    assert.equal(t.sessionKey, "44444444");
    assert.equal(antigravitySessionKey(tp), "44444444");
    assert.match(`${t.sessionKey}.1234abcd`, MESSAGE_KEY);
    assert.equal(t.firstPrompt(), "Please check the plan for slice G1.");
    assert.equal(t.lastAssistantText(), "first reply"); // skips tool-only PLANNER_RESPONSE without content
    assert.equal(antigravityContext.measure(tp).tokens, 3800);

    assert.deepEqual(await escalationsSince(tp, "2026-12-19T01:00:05.500Z"), ["echo new"]);
    assert.equal(await escalationsSince(path.join(home, "missing.jsonl"), "2026-12-19T01:00:00Z"), null);
    assert.equal(cliTranscriptPath(CONV_A, home), path.join(home, ".gemini", "antigravity-cli", "brain", CONV_A, ".system_generated", "logs", "transcript_full.jsonl"));

    const missing = transcriptAt(path.join(home, "missing.jsonl"));
    assert.equal(missing.firstPrompt(), undefined);
    assert.equal(missing.lastAssistantText(), undefined);
    assert.deepEqual(missing.managerMessages(), []);
    assert.deepEqual(missing.automatedNotices(), []);
    assert.equal(missing.promptMessage(undefined, null), undefined);
    assert.deepEqual(missing.completions(), []);
    assert.equal(missing.toolUseTime("c1"), null);
    assert.deepEqual(missing.compactState("t1"), { queued: false, boundary: null });
    assert.deepEqual(t.compactState("t1"), { queued: false, boundary: null });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("antigravity managerMessages, automatedNotices, promptMessage, completions, and toolUseTime", () =>
  withHome(({ write }) => {
    const relay1 = "Delegated task t1 (research) in child thread c1 [completed]:\nreport text";
    const relay2 = "Delegated task t2 (build) in child thread c2 [failed]:\nCONSULT: which slice first?";
    const tp = write(
      brainRel(CONV_A),
      jsonl(
        { step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:00Z" },
        { step_index: 1, type: "SYSTEM_MESSAGE", content: "The following system message was injected by a SessionStart hook:\nrules", created_at: "2026-12-19T01:00:01Z" },
        {
          step_index: 2,
          type: "PLANNER_RESPONSE",
          content: "working",
          created_at: "2026-12-19T01:00:02Z",
          tool_calls: [
            { id: "call_1", name: "mcp_t3-code_delegate_task", args: {} },
            { name: "read_file", args: {} },
          ],
        },
        { step_index: 3, type: "ERROR_MESSAGE", content: "notice", created_at: "2026-12-19T01:00:03Z" },
        { step_index: 4, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap(`${SENDER}${relay1}`)}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:04Z" },
        { step_index: 5, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap(relay2)}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:05Z" },
        { step_index: 6, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap(`${SENDER}${relay1}`)}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:06Z" },
        { step_index: 7, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap("Delegated task broken line")}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:07Z" },
        { step_index: 10, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap("Ship it.")}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:10Z" },
      ),
    );
    const t = transcriptAt(tp);
    const msgs = t.managerMessages();
    assert.deepEqual(
      msgs.map((m) => m.key),
      ["44444444.00000000", "44444444.0000000a"],
    );
    assert.equal(new Set(msgs.map((m) => m.key)).size, msgs.length);
    for (const m of msgs) assert.match(m.key, MESSAGE_KEY);
    assert.deepEqual(msgs[0], {
      key: "44444444.00000000",
      ts: "2026-12-19T01:00:00Z",
      text: "Please check the plan for slice G1.",
      raw: "Please check the plan for slice G1.",
      parts: { text: "Please check the plan for slice G1.", quotes: [] },
      steer: false,
    });
    assert.deepEqual(
      t.managerMessages("2026-12-19T01:00:05Z").map((m) => m.key),
      ["44444444.0000000a"],
    );

    assert.deepEqual(t.automatedNotices(), [
      { key: "44444444.00000004", ts: "2026-12-19T01:00:04Z" },
      { key: "44444444.00000005", ts: "2026-12-19T01:00:05Z" },
      { key: "44444444.00000006", ts: "2026-12-19T01:00:06Z" },
    ]);

    // Real T3 completion wake shape: <USER_REQUEST> without <t3_code_instructions> or sender line, followed by <ADDITIONAL_METADATA>.
    const taskId = "node:delegated-task:command%3Amcp%3A11111111-1111-4111-8111-111111111111%3Adelegate-task%3A22222222-2222-4222-8222-222222222222";
    const childThread = "thread:delegated-task:command%3Amcp%3A11111111-1111-4111-8111-111111111111%3Adelegate-task%3A22222222-2222-4222-8222-222222222222";
    const wakeBody = `Delegated task ${taskId} (Synthetic task title) in child thread ${childThread} [completed]:\nDone and committed.\n\nStatus: done`;
    const wakeContent = `<USER_REQUEST>\n${wakeBody}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-19T18:49:21+08:00.\n</ADDITIONAL_METADATA>`;
    const metaMsgContent = `<USER_REQUEST>\nFollow up without wrapper.\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-19T18:50:00+08:00.\n</ADDITIONAL_METADATA>`;
    const wakeTp = write(
      brainRel(CONV_B),
      jsonl(
        { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-19T10:40:00Z", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-19T18:40:00+08:00.\n</ADDITIONAL_METADATA>` },
        { step_index: 36, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-19T10:49:21Z", content: wakeContent },
        { step_index: 40, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: "2026-12-19T10:50:00Z", content: metaMsgContent },
      ),
    );
    const wt = transcriptAt(wakeTp);
    assert.deepEqual(
      wt.managerMessages().map((m) => [m.key, m.text]),
      [
        ["55555555.00000000", "Please check the plan for slice G1."],
        ["55555555.00000028", "Follow up without wrapper."],
      ],
    );
    assert.deepEqual(wt.automatedNotices(), [{ key: "55555555.00000024", ts: "2026-12-19T10:49:21Z" }]);
    assert.deepEqual(wt.completions(), [{ id: taskId, status: "completed" }]);
    assert.equal(wt.promptMessage(undefined, { text: wakeBody, id: null }), undefined);
    assert.equal(wt.promptMessage(undefined, { text: wakeContent, id: null }), undefined);

    assert.equal(t.promptMessage(undefined, { text: "Ship it.", id: null })?.key, "44444444.0000000a");
    assert.equal(t.promptMessage(undefined, { text: "Please check the plan for slice G1.", id: null })?.key, "44444444.00000000");
    assert.equal(t.promptMessage(undefined, { text: "Other text", id: null }), undefined);
    assert.equal(t.promptMessage(undefined, null), undefined);

    // Latest USER_INPUT is an agent-sent notice whose body matches an earlier manager message -> undefined (never reuse older key).
    const shadowed = write(
      brainRel(CONV_B),
      jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap("ok")}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:00Z" }, { step_index: 2, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap(`${SENDER}ok`)}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:02Z" }),
    );
    assert.equal(transcriptAt(shadowed).promptMessage(undefined, { text: "ok", id: null }), undefined);

    assert.deepEqual(t.completions(), [
      { id: "t1", status: "completed" },
      { id: "t2", status: "failed", consult: true },
    ]);
    assert.equal(t.toolUseTime("call_1"), Date.parse("2026-12-19T01:00:02Z"));
    assert.equal(t.toolUseTime("call_none"), null);
    assert.equal(t.toolUseTime(null), null);
  }));

test("lib/transcripts.mjs picks antigravity by record keys (with or without --platform) and rejects unknown platforms", () =>
  withHome(({ home, write }) => {
    const tp = write(brainRel(CONV_A), jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:00Z" }, { step_index: 2, type: "USER_INPUT", content: `<USER_REQUEST>\n${FOLLOWUP_T3}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:02Z" }));
    const script = fileURLToPath(new URL("../lib/transcripts.mjs", import.meta.url));
    for (const args of [
      [script, "messages", tp],
      [script, "messages", tp, "--platform", "antigravity"],
    ]) {
      const r = spawnSync(process.execPath, args, { cwd: home, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.deepEqual(
        out.messages.map((m) => m.key),
        ["44444444.00000000"],
      );
      assert.deepEqual(
        out.notices.map((n) => n.key),
        ["44444444.00000002"],
      );
    }
    const bad = spawnSync(process.execPath, [script, "messages", tp, "--platform", "nope"], { cwd: home, encoding: "utf8" });
    assert.equal(bad.status, 2);
  }));

test("antigravity configDir, ruleFiles, replyIsRead", () =>
  withHome(({ exec, home, write }) => {
    assert.equal(replyIsRead({}), true);
    assert.equal(configDir(), path.join(os.homedir(), ".gemini", "config"));
    const rootMd = write("proj/AGENTS.md", "# root\n");
    const dotMd = write("proj/.agents/AGENTS.md", "# private\n");
    const subGemini = write("proj/sub/GEMINI.md", "# sub\n");
    const sub = exec(process.execPath, ["--input-type=module", "-e", `import { configDir, ruleFiles } from ${JSON.stringify(AGY_URL)}; console.log(JSON.stringify({ cfg: configDir(), rf: ruleFiles(${JSON.stringify(path.join(home, "proj", "sub"))}) }));`]);
    assert.equal(sub.rc, 0, sub.err);
    const { cfg, rf } = JSON.parse(sub.out);
    assert.equal(cfg, path.join(home, ".gemini", "config"));
    assert.equal(rf.user, path.resolve(home, ".gemini", "config", "AGENTS.md"));
    assert.equal(rf.project.includes(rf.user), false);
    assert.deepEqual(rf.project.slice(-3), [rootMd, dotMd, subGemini]);
  }));

function notesProject(h) {
  h.write("host/docs/.agent/.project-docs", "");
  h.write("host/docs/.agent/hidden-note/.notes-index.json", {
    "src/a.py": { "Picker.analyse": NOTE_A },
    "src/b.java": { "Retry.MAX": NOTE_B },
    "src/spaced name.py": { "Spaced.run": NOTE_C },
  });
  for (const f of ["src/a.py", "src/b.java", "src/plain.py", "src/spaced name.py", "src/sub/x.py", "docs/.agent/plan/x.md"]) {
    h.write(`host/${f}`, "x = 1\n");
  }
  return path.join(h.home, "host");
}

function agyNotes(h, row) {
  const r = h.run(NOTES_HOOK, [], { platform: "antigravity", input: row });
  assert.equal(r.rc, 0, r.err);
  if (r.out === "") return "";
  const out = JSON.parse(r.out);
  assert.equal(typeof out.overwriteResult, "string", r.out);
  return out.overwriteResult;
}

function installAgyLauncher(state) {
  fs.mkdirSync(state, { recursive: true });
  const launcher = path.join(state, "launch.mjs");
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), launcher);
  fs.writeFileSync(path.join(state, "root"), PLUGIN + "\n");
  fs.writeFileSync(path.join(state, "setup.json"), JSON.stringify({ choice: "skip", platforms: { antigravity: { choice: "skip" } } }));
  return launcher;
}

test("notes-context on Antigravity: read_file, edit_file, write_file, and run_command literal reads emit overwriteResult and log .hook-log rows", () =>
  withHome((h) => {
    const cwd = notesProject(h);
    const tp = h.write(brainRel(CONV_A), jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${WORKER_BRIEF_T3}\n</USER_REQUEST>` }));
    const fileA = path.join(cwd, "src", "a.py");
    const fileB = path.join(cwd, "src", "b.java");
    const filePlain = path.join(cwd, "src", "plain.py");
    const fileSpaced = path.join(cwd, "src", "spaced name.py");
    const docMd = path.join(cwd, "docs", ".agent", "plan", "x.md");
    const hits = (row, wants, unwanted = []) => {
      const text = agyNotes(h, row);
      for (const w of wants) assert.ok(text.includes(w), `missing ${w}: ${text.slice(0, 160)}`);
      for (const u of unwanted) assert.ok(!text.includes(u), `unwanted ${u}: ${text.slice(0, 160)}`);
      return text;
    };
    const none = (row) => assert.equal(agyNotes(h, row), "", JSON.stringify(row).slice(0, 160));

    // File tools: read_file, edit_file, write_file (absolute, forward-slash / .., relative, spaced, /mnt/ on Windows).
    hits(postToolRow(cwd, tp, "read_file", { Path: fileA }, "x = 1"), [NOTE_A], [NOTE_B]);
    hits(postToolRow(cwd, tp, "read_file", { Path: fileA.replace(/\\/g, "/") }, "x = 1"), [NOTE_A]);
    hits(postToolRow(cwd, tp, "read_file", { Path: `${cwd}/src/sub/../a.py` }, "x = 1"), [NOTE_A]);
    hits(postToolRow(cwd, tp, "edit_file", { Path: fileB }, "Edited file."), [NOTE_B], [NOTE_A]);
    hits(postToolRow(cwd, tp, "write_file", { Path: "src/a.py" }, "Created file."), [NOTE_A]);
    hits(postToolRow(cwd, tp, "read_file", { Path: fileSpaced }, "x = 1"), [NOTE_C]);
    if (process.platform === "win32") {
      hits(postToolRow(cwd, tp, "read_file", { Path: `/mnt/${cwd[0].toLowerCase()}${cwd.slice(2).replace(/\\/g, "/")}/src/a.py` }, "x = 1"), [NOTE_A]);
      none(postToolRow(cwd, tp, "read_file", { Path: "/srv/other-repo/src/a.py" }, "x = 1"));
    }
    // Absolute Path without cwd still resolves the file's own project; relative Path without usable cwd stays silent.
    const { cwd: _dropCwd, ...noCwdAbs } = postToolRow(cwd, tp, "read_file", { Path: fileA }, "x = 1");
    hits(noCwdAbs, [NOTE_A]);
    const { cwd: _dropCwdRel, ...noCwdRel } = postToolRow(cwd, tp, "write_file", { Path: "src/a.py" }, "ok");
    none(noCwdRel);
    none({ ...postToolRow(cwd, tp, "write_file", { Path: "src/a.py" }, "ok"), cwd: "src" });

    // Corpus .md edit logs outcome "doc" (edit_file / write_file); read_file on .md logs nothing.
    none(postToolRow(cwd, tp, "edit_file", { Path: docMd }, "Edited file."));
    none(postToolRow(cwd, tp, "read_file", { Path: docMd }, "x = 1"));

    // run_command literal reads via shell-reads.ts.
    const sh = (CommandLine) => postToolRow(cwd, tp, "run_command", { CommandLine }, "fixture");
    hits(sh("Get-Content -LiteralPath 'src/a.py'"), [NOTE_A]);
    hits(sh("cat src/b.java"), [NOTE_B]);
    hits(sh("sed -n '1,80p' src/a.py"), [NOTE_A]);
    hits(sh("rg -n -- Picker src/a.py"), [NOTE_A]);
    hits(sh("rg -n src/b.java src/a.py"), [NOTE_A], [NOTE_B]);
    hits(sh("Get-Content -LiteralPath 'src/spaced name.py'"), [NOTE_C]);
    for (const cmd of ["cat src/a.py | cat", "cat src/a.py; cat src/b.java", "cat src/a.py > out.txt", "cat src/*.py", "Get-Content -Raw src/a.py", "Get-Content src/sub", "cat src/plain.py"]) none(sh(cmd));
    const { cwd: _dropShCwd, ...noCwdSh } = sh("cat src/a.py");
    none(noCwdSh);

    // Pairing and non-Antigravity tool names: PreToolUse, Stop, unannotated file, and retired/other-platform tools stay silent.
    none(preToolRow(cwd, tp, "read_file", { Path: fileA }));
    none(preToolRow(cwd, tp, "edit_file", { Path: fileB }));
    none(preToolRow(cwd, tp, "write_file", { Path: fileA }));
    none(preToolRow(cwd, tp, "run_command", { CommandLine: "cat src/a.py" }));
    none(postToolRow(cwd, tp, "read_file", { Path: filePlain }, "x = 1"));
    for (const name of ["Read", "Edit", "Write", "Bash", "view_file", "write_to_file", "replace_file_content"]) {
      none(postToolRow(cwd, tp, name, { Path: fileA, file_path: fileA, CommandLine: "cat src/a.py" }, "ok"));
    }
    const malformed = h.run(NOTES_HOOK, [], { platform: "antigravity", input: '{"hookEventName":"PostToolUse",' });
    assert.equal(malformed.rc, 0, malformed.err);
    assert.equal(malformed.out, "");

    // .hook-log records the Antigravity tool names and outcomes (including doc row on edit_file only).
    const log = rows(path.join(cwd, "docs", ".agent", ".hook-log"));
    assert.ok(log.some((r) => r.tool === "read_file" && r.event === "PostToolUse" && r.outcome === "hit" && r.file === fileA));
    assert.ok(log.some((r) => r.tool === "edit_file" && r.event === "PostToolUse" && r.outcome === "hit" && r.file === fileB));
    assert.ok(log.some((r) => r.tool === "write_file" && r.event === "PostToolUse" && r.outcome === "hit" && r.file === fileA));
    assert.ok(log.some((r) => r.tool === "run_command" && r.event === "PostToolUse" && r.outcome === "hit" && r.file === fileA));
    assert.deepEqual(
      log.filter((r) => r.file === docMd).map((r) => [r.tool, r.outcome]),
      [["edit_file", "doc"]],
    );
  }));

test("end-to-end launch.mjs hook PostToolUse --platform antigravity: Read note after read_file and edit note after first edit_file via overwriteResult (original + note)", () =>
  withHome((h) => {
    const launcher = installAgyLauncher(h.state);
    const cwd = notesProject(h);
    const tp = h.write(brainRel(CONV_A), jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${WORKER_BRIEF_T3}\n</USER_REQUEST>` }));
    const fileA = path.join(cwd, "src", "a.py");
    const fileB = path.join(cwd, "src", "b.java");
    const filePlain = path.join(cwd, "src", "plain.py");
    const dispatch = (event, row) => {
      const r = h.run(launcher, ["hook", event, "--platform", "antigravity"], { input: row, cwd, platform: null });
      assert.equal(r.rc, 0, r.err);
      return r.out;
    };

    // PreToolUse emits nothing for read_file or edit_file (no context field before a tool on Antigravity).
    assert.equal(dispatch("PreToolUse", preToolRow(cwd, tp, "read_file", { Path: fileA })), "");
    assert.equal(dispatch("PreToolUse", preToolRow(cwd, tp, "edit_file", { Path: fileB })), "");

    // PostToolUse read_file -> overwriteResult = original tool result + blank line + Read note.
    const origRead = "Showing lines 1-1 of 1\n1: x = 1";
    const readOut = JSON.parse(dispatch("PostToolUse", postToolRow(cwd, tp, "read_file", { Path: fileA }, origRead)));
    assert.ok(readOut.overwriteResult.startsWith(`${origRead}\n\n`), readOut.overwriteResult);
    assert.match(readOut.overwriteResult, /\[hook:notes-context -> Worker; not from the Manager\]/);
    assert.ok(readOut.overwriteResult.includes(NOTE_A), readOut.overwriteResult);

    // First PostToolUse edit_file -> overwriteResult = original result + blank line + edit note.
    const origEdit = "Edited file.";
    const editOut = JSON.parse(dispatch("PostToolUse", postToolRow(cwd, tp, "edit_file", { Path: fileB }, origEdit)));
    assert.ok(editOut.overwriteResult.startsWith(`${origEdit}\n\n`), editOut.overwriteResult);
    assert.match(editOut.overwriteResult, /\[hook:notes-context -> Worker; not from the Manager\]/);
    assert.ok(editOut.overwriteResult.includes(NOTE_B), editOut.overwriteResult);

    // PostToolUse write_file and run_command literal read also append notes to original result.
    const writeOut = JSON.parse(dispatch("PostToolUse", postToolRow(cwd, tp, "write_file", { Path: fileA }, "Created file.")));
    assert.ok(writeOut.overwriteResult.startsWith("Created file.\n\n"), writeOut.overwriteResult);
    assert.ok(writeOut.overwriteResult.includes(NOTE_A), writeOut.overwriteResult);

    const origCmd = "Command exited with code 0.\n\nCommand output:\nx = 1\n";
    const cmdOut = JSON.parse(dispatch("PostToolUse", postToolRow(cwd, tp, "run_command", { CommandLine: "cat src/a.py" }, origCmd)));
    assert.ok(cmdOut.overwriteResult.startsWith(`${origCmd}\n\n`), cmdOut.overwriteResult);
    assert.ok(cmdOut.overwriteResult.includes(NOTE_A), cmdOut.overwriteResult);

    // Non-literal run_command and unannotated read_file leave stdout empty (original result untouched).
    assert.equal(dispatch("PostToolUse", postToolRow(cwd, tp, "run_command", { CommandLine: "cat src/a.py | cat" }, origCmd)), "");
    assert.equal(dispatch("PostToolUse", postToolRow(cwd, tp, "read_file", { Path: filePlain }, origRead)), "");
    assert.equal(fs.existsSync(path.join(h.state, "hook-errors.log")), false);
  }));

test("antigravity ownEdits: newest first to last Manager message or dispatch, across agent relays", () =>
  withHome(({ home, write }) => {
    const fileA = path.resolve(home, "src", "a.ts");
    const fileB = path.resolve(home, "src", "b.ts");
    const fileC = path.resolve(home, "src", "c.ts");
    assert.deepEqual(transcriptAt(path.join(home, "missing.jsonl")).ownEdits(), { since: null, calls: [] });

    const relay = "Delegated task t1 (r) in child thread c1 [completed]:\ndone";
    const rows = [
      { step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:00Z" },
      { step_index: 1, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:01Z", tool_calls: [{ name: "edit_file", args: { Path: JSON.stringify(fileA) } }] },
      { step_index: 2, type: "USER_INPUT", content: `<USER_REQUEST>\n${t3Wrap(`${SENDER}${relay}`)}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:02Z" },
      {
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-19T01:00:03Z",
        tool_calls: [
          { name: "run_command", args: { CommandLine: JSON.stringify("cat src/a.ts") } },
          { name: "run_command", args: { CommandLine: JSON.stringify("echo x > src/b.ts") } },
        ],
      },
    ];
    const tp = write(brainRel(CONV_A), jsonl(...rows));
    const first = transcriptAt(tp).ownEdits(home);
    assert.equal(first.since, "msg:44444444.00000000");
    assert.deepEqual(first.calls, [{ paths: [fileB] }, { paths: [fileA] }]);

    // Growing stretch keeps `since` stable.
    rows.push({ step_index: 4, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:04Z", tool_calls: [{ name: "write_file", args: { Path: JSON.stringify(fileC) } }] });
    write(brainRel(CONV_A), jsonl(...rows));
    const grown = transcriptAt(tp).ownEdits(home);
    assert.equal(grown.since, first.since);
    assert.deepEqual(grown.calls, [{ paths: [fileC] }, { paths: [fileB] }, { paths: [fileA] }]);

    // Wrapped call_mcp_tool delegate_task resets the stretch (without call.id -> deterministic step key).
    rows.push({
      step_index: 5,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-19T01:00:05Z",
      tool_calls: [{ name: "call_mcp_tool", args: { ServerName: '"t3-code"', ToolName: '"delegate_task"', Arguments: JSON.stringify('{"task":"Role: implementer"}') } }],
    });
    rows.push({ step_index: 6, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:06Z", tool_calls: [{ name: "edit_file", args: { Path: JSON.stringify(fileA) } }] });
    write(brainRel(CONV_A), jsonl(...rows));
    assert.deepEqual(transcriptAt(tp).ownEdits(home), { since: "dispatch:44444444.00000005:0", calls: [{ paths: [fileA] }] });

    // Direct mcp_t3-code_delegate_task with id resets the stretch.
    rows.push({ step_index: 7, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:07Z", tool_calls: [{ id: "call_d1", name: "mcp_t3-code_delegate_task", args: {} }] });
    rows.push({ step_index: 8, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:08Z", tool_calls: [{ name: "write_file", args: { Path: JSON.stringify(fileB) } }] });
    write(brainRel(CONV_A), jsonl(...rows));
    assert.deepEqual(transcriptAt(tp).ownEdits(home), { since: "dispatch:call_d1", calls: [{ paths: [fileB] }] });

    // worker_run start resets the stretch.
    rows.push({ step_index: 9, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:09Z", tool_calls: [{ name: "run_command", args: { CommandLine: JSON.stringify("node worker_run.mjs start --task t") } }] });
    rows.push({ step_index: 10, type: "PLANNER_RESPONSE", created_at: "2026-12-19T01:00:10Z", tool_calls: [{ name: "edit_file", args: { Path: JSON.stringify(fileC) } }] });
    write(brainRel(CONV_A), jsonl(...rows));
    assert.deepEqual(transcriptAt(tp).ownEdits(home), { since: "dispatch:44444444.00000009:0", calls: [{ paths: [fileC] }] });
  }));
