// SPDX-License-Identifier: MIT
// Antigravity platform adapter tests: fixtures built from A0 probe key sets (synthetic text only, no private content).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rows, withHome } from "./harness.mjs";

const AGY_URL = new URL("../lib/platform/antigravity.ts", import.meta.url).href;
import { dispatchedPlatform, platformAdapter } from "../lib/platform/index.ts";
import { configDir, editHooksAtPostToolUse, eventOf, merge, projectRulesByHook, readEvent, render, replyIsRead, ruleFiles, tools as agyTools, transcriptAt } from "../lib/platform/antigravity.ts";
import { antigravitySessionKey, cliTranscriptPath, contextTokens, escalationsSince, stripT3Wrapper } from "../lib/platform/antigravity-transcript.ts";
import { MESSAGE_KEY, PM, WORKER, role } from "../lib/sticky.ts";

const CONV_A = "aaaa1111-1111-4111-8111-111111111111";
const CONV_B = "bbbb2222-2222-4222-8222-222222222222";
const SUB_A = "cccc3333-3333-4333-8333-333333333333";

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

test("antigravity adapter is registered in platform/index.ts as a DispatchedPlatform", () => {
  const a = platformAdapter("antigravity");
  assert.equal(a.readEvent, readEvent);
  assert.equal(a.render, render);
  assert.equal(a.tools, agyTools);
  const d = dispatchedPlatform("antigravity");
  assert.ok(d);
  assert.equal(d.merge, merge);
  assert.equal(d.eventOf, eventOf);
  assert.equal(editHooksAtPostToolUse, true);
  assert.equal(projectRulesByHook, false);
  assert.equal("startPayload" in d, false);
});

test("readEvent parses every A0 probe event shape", () => withHome(({ home, write }) => {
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
  assert.equal(ss.transcript?.sessionKey, "aaaa1111");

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
  assert.equal(kindOf("call_mcp_tool", { ServerName: "t3-code", ToolName: "tool_search", Arguments: {} }), null);
  assert.equal(kindOf("call_mcp_tool", { ServerName: "other", ToolName: "delegate_task", Arguments: {} }), null);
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

test("stripT3Wrapper and role detection on T3-wrapped, bare, follow-up, and subagent rows", () => withHome(({ home, write }) => {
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
  const tp = write(brainRel(CONV_A), jsonl(
    { step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${WORKER_BRIEF_T3}\n</USER_REQUEST>` },
    { step_index: 5, type: "USER_INPUT", content: `<USER_REQUEST>\n${FOLLOWUP_T3}\n</USER_REQUEST>` },
  ));
  assert.equal(role(readEvent(JSON.stringify(preInvocationRow(home, tp, FOLLOWUP_T3, 0, 6))), {}), WORKER);

  // PM session stays PM even if turn 2 quotes a Role: line.
  const pmTp = write(brainRel(CONV_B), jsonl(
    { step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>` },
  ));
  assert.equal(role(readEvent(JSON.stringify(preInvocationRow(home, pmTp, WORKER_ROLE_ONLY_T3, 0, 4, CONV_B))), {}), PM);
}));

test("touchedPaths handles file tools and run_command literal reads via shell-reads.ts", () => withHome(({ home, write }) => {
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

test("render and merge emit injectSteps, overwriteResult (original + note), deny, continue, and log dropped notices", () => withHome(({ exec, state }) => {
  assert.equal(render({ kind: "text", text: "plain" }), "plain");
  assert.deepEqual(JSON.parse(render({ kind: "context", event: "SessionStart", text: "rules" })), { injectSteps: [{ systemMessage: { systemMessage: "rules" } }] });
  assert.deepEqual(JSON.parse(render({ kind: "context", event: "PostToolUse", text: "note" })), { overwriteResult: "note" });
  assert.deepEqual(JSON.parse(render({ kind: "deny", reason: "no" })), { decision: "deny", reason: "no" });
  assert.deepEqual(JSON.parse(render({ kind: "block", reason: "finish" })), { decision: "continue", reason: "finish" });
  assert.deepEqual(JSON.parse(render({ kind: "notice", message: "hi" })), { injectSteps: [{ errorMessage: { userMessage: "hi" } }] });

  assert.equal(merge(["", "   "], "SessionStart"), "");

  const mergedStart = JSON.parse(merge([
    render({ kind: "context", event: "SessionStart", text: "rules" }),
    render({ kind: "context", event: "SessionStart", text: "note" }),
    render({ kind: "notice", message: "warn 1" }),
    render({ kind: "notice", message: "warn 2" }),
  ], "SessionStart"));
  assert.deepEqual(mergedStart, {
    injectSteps: [
      { systemMessage: { systemMessage: "rules\n\nnote" } },
      { errorMessage: { userMessage: "warn 1\nwarn 2" } },
    ],
  });

  const mergedPromptNotice = JSON.parse(merge([
    render({ kind: "context", event: "UserPromptSubmit", text: "reminder" }),
    render({ kind: "notice", message: "prompt notice" }),
  ], "UserPromptSubmit"));
  assert.deepEqual(mergedPromptNotice, {
    injectSteps: [
      { systemMessage: { systemMessage: "reminder" } },
      { errorMessage: { userMessage: "prompt notice" } },
    ],
  });

  const mergedPost = JSON.parse(merge([
    render({ kind: "context", event: "PostToolUse", text: "note A" }),
    render({ kind: "context", event: "PostToolUse", text: "note B" }),
  ], "PostToolUse", { result: "original output" }));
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

test("antigravity transcript: sessionKey, firstPrompt, lastAssistantText, contextTokens, escalationsSince, and G5 stubs", async () => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agy-tx-")));
  const write = (rel, data) => {
    const f = path.join(home, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data);
    return f;
  };
  try {
    const tp = write(brainRel(CONV_A), jsonl(
      { step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${PM_MSG_T3}\n</USER_REQUEST>`, created_at: "2026-12-19T01:00:00Z" },
      { step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 1000, cache_read_tokens: 500, created_at: "2026-12-19T01:00:01Z", tool_calls: [{ name: "run_command", args: { CommandLine: '"echo old"', BypassSandbox: "true" } }] },
      { step_index: 2, type: "PLANNER_RESPONSE", content: "first reply", input_tokens: 2000, cache_read_tokens: 1500, created_at: "2026-12-19T01:00:05Z" },
      { step_index: 3, type: "PLANNER_RESPONSE", input_tokens: 300, cache_read_tokens: 3500, created_at: "2026-12-19T01:00:10Z", tool_calls: [{ name: "run_command", args: { CommandLine: '"echo new"', BypassSandbox: "true" } }, { name: "run_command", args: { CommandLine: '"echo safe"' } }] },
    ));
    const t = transcriptAt(tp);
    assert.equal(t.sessionKey, "aaaa1111");
    assert.equal(antigravitySessionKey(tp), "aaaa1111");
    assert.match(`${t.sessionKey}.1234abcd`, MESSAGE_KEY);
    assert.equal(t.firstPrompt(), "Please check the plan for slice G1.");
    assert.equal(t.lastAssistantText(), "first reply"); // skips tool-only PLANNER_RESPONSE without content
    assert.equal(contextTokens(tp), 3800);

    assert.deepEqual(await escalationsSince(tp, "2026-12-19T01:00:05.500Z"), ["echo new"]);
    assert.equal(await escalationsSince(path.join(home, "missing.jsonl"), "2026-12-19T01:00:00Z"), null);
    assert.equal(cliTranscriptPath(CONV_A, home), path.join(home, ".gemini", "antigravity-cli", "brain", CONV_A, ".system_generated", "logs", "transcript_full.jsonl"));

    const missing = transcriptAt(path.join(home, "missing.jsonl"));
    assert.equal(missing.firstPrompt(), undefined);
    assert.equal(missing.lastAssistantText(), undefined);
    assert.equal(contextTokens(path.join(home, "missing.jsonl")), null);

    assert.throws(() => t.managerMessages(), /not built \(G5\)/);
    assert.throws(() => t.automatedNotices(), /not built \(G5\)/);
    assert.throws(() => t.promptMessage(undefined, null), /not built \(G5\)/);
    assert.throws(() => t.completions(), /not built \(G5\)/);
    assert.throws(() => t.toolUseTime("c1"), /not built \(G5\)/);
    assert.throws(() => t.compactState("t1"), /not built \(G5\)/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("antigravity configDir, ruleFiles, replyIsRead", () => withHome(({ exec, home, write }) => {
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
