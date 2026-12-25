// SPDX-License-Identifier: MIT
// Codex platform adapter tests: fixtures built from C0 probe key sets (synthetic text only, no real rollouts).
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PLUGIN, SID, withHome } from "./harness.mjs";
import { platformAdapter } from "../lib/platform/index.ts";
import { configDir, eventOf, merge, readEvent, render, replyIsRead, ruleFiles, tools as codexTools, transcriptAt } from "../lib/platform/codex.ts";
import { codexSessionKey, stripWinLongPrefix } from "../lib/platform/codex-transcript.ts";
import { MESSAGE_KEY, PM, WORKER, role } from "../lib/sticky.ts";

// Two session ids sharing the same first 8 hex (like UUIDv7 time bits) and differing in the last 8 hex.
const SID_A = SID.replace(/.{8}$/, "aaaa1111");
const SID_B = SID.replace(/.{8}$/, "bbbb2222");
const TURN_1 = SID.replace(/.{8}$/, "00000001");
const TURN_2 = SID.replace(/.{8}$/, "00000002");
const ROLLOUT_NAME_A = `rollout-2026-12-13T19-46-01-${SID_A}.jsonl`;
const ROLLOUT_NAME_B = `rollout-2026-12-13T19-46-50-${SID_B}.jsonl`;

const SENDER = '[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\n';
const WORKER_BRIEF = `${SENDER}Act as the test sub-agent for this task.\n\nRole: tester\nTask: synthetic-task\n`;
const FOLLOWUP_PROMPT = `${SENDER}Second turn follow-up without a role header.`;

// Real C0 probe key sets with synthetic values (docs/.agent/plan/plugin/evidence/req323-codex-{hook,ups}-probe.jsonl).
const sessionStartRow = (cwd, transcript, source = "startup") => ({
  session_id: SID_A,
  transcript_path: transcript,
  cwd,
  hook_event_name: "SessionStart",
  model: "gpt-6-luna",
  permission_mode: "default",
  source,
});

const upsRow = (cwd, transcript, prompt, turn = TURN_1) => ({
  session_id: SID_A,
  turn_id: turn,
  transcript_path: transcript,
  cwd,
  hook_event_name: "UserPromptSubmit",
  model: "gpt-6-luna",
  permission_mode: "default",
  prompt,
});

const preToolRow = (cwd, transcript, toolName, toolInput, extra = {}) => ({
  session_id: SID_A,
  turn_id: TURN_1,
  transcript_path: transcript,
  cwd,
  hook_event_name: "PreToolUse",
  model: "gpt-6-luna",
  permission_mode: "default",
  tool_name: toolName,
  tool_input: toolInput,
  tool_use_id: "exec-synthetic-1",
  ...extra,
});

const postToolRow = (cwd, transcript, toolName, toolInput, toolResponse, extra = {}) => ({
  ...preToolRow(cwd, transcript, toolName, toolInput, extra),
  hook_event_name: "PostToolUse",
  tool_response: toolResponse,
});

const stopRow = (cwd, transcript, stopActive, lastMsg) => ({
  session_id: SID_A,
  turn_id: TURN_1,
  transcript_path: transcript,
  cwd,
  hook_event_name: "Stop",
  model: "gpt-6-luna",
  permission_mode: "default",
  stop_hook_active: stopActive,
  last_assistant_message: lastMsg,
});

const jsonl = (...records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

test("codex adapter is registered in platform/index.ts", () => {
  const a = platformAdapter("codex");
  assert.equal(a.readEvent, readEvent);
  assert.equal(a.render, render);
  assert.equal(a.tools, codexTools);
});

test("readEvent parses every C0 probe event shape and preserves probed tool shapes", () =>
  withHome(({ home, write }) => {
    const rollout = write(ROLLOUT_NAME_A, jsonl({ type: "session_meta", payload: { id: SID_A } }));

    const ss = readEvent(JSON.stringify(sessionStartRow(home, rollout)));
    assert.equal(ss.platform, "codex");
    assert.equal(ss.event, "SessionStart");
    assert.equal(ss.sessionId, SID_A);
    assert.equal(ss.cwd, home);
    assert.equal(ss.source, "startup");
    assert.equal(ss.model, "gpt-6-luna");
    assert.equal(ss.prompt, null);
    assert.equal(ss.tool, null);
    assert.equal(ss.subagent, null);
    assert.equal(ss.stopActive, false);
    assert.equal(ss.lastAssistantText, null);
    assert.equal(ss.transcript?.ref, rollout);

    const preBash = readEvent(JSON.stringify(preToolRow(home, rollout, "Bash", { command: "echo ok" })));
    assert.equal(preBash.event, "PreToolUse");
    assert.equal(preBash.tool?.name, "Bash");
    assert.equal(preBash.tool?.kind, "read");
    assert.deepEqual(preBash.tool?.paths, []); // reads are PostToolUse only
    assert.deepEqual(preBash.tool?.input, { command: "echo ok" });
    assert.equal(preBash.tool?.response, undefined);
    assert.equal(preBash.tool?.useId, "exec-synthetic-1");

    const postBash = readEvent(JSON.stringify(postToolRow(home, rollout, "Bash", { command: "echo ok" }, "ok\n")));
    assert.equal(postBash.event, "PostToolUse");
    assert.equal(postBash.tool?.response, "ok\n");

    const patchInput = { command: "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch" };
    const postPatch = readEvent(JSON.stringify(postToolRow(home, rollout, "apply_patch", patchInput, "Exit code: 0\n", { tool_target_is_remote: false })));
    assert.equal(postPatch.tool?.name, "apply_patch");
    assert.equal(postPatch.tool?.kind, "edit");
    assert.deepEqual(postPatch.tool?.input, patchInput);
    assert.equal(postPatch.tool?.response, "Exit code: 0\n");

    const mcpInput = { task: "synthetic", title: "child", target: { providerInstanceId: "codex", model: "gpt-6-luna" }, mode: "async" };
    const mcpResp = { content: [{ type: "text", text: '{"taskId":"t1"}' }], structuredContent: { taskId: "t1" }, isError: false };
    const postMcp = readEvent(JSON.stringify(postToolRow(home, rollout, "mcp__t3_code_direct__delegate_task", mcpInput, mcpResp, { tool_use_id: "call_synthetic" })));
    assert.equal(postMcp.tool?.kind, "dispatch-t3");
    assert.deepEqual(postMcp.tool?.input, mcpInput);
    assert.deepEqual(postMcp.tool?.response, mcpResp);
    assert.equal(postMcp.tool?.useId, "call_synthetic");

    const stop1 = readEvent(JSON.stringify(stopRow(home, rollout, false, "First reply")));
    assert.equal(stop1.event, "Stop");
    assert.equal(stop1.stopActive, false);
    assert.equal(stop1.lastAssistantText, "First reply");

    const stop2 = readEvent(JSON.stringify(stopRow(home, rollout, true, "Second reply")));
    assert.equal(stop2.stopActive, true);
    assert.equal(stop2.lastAssistantText, "Second reply");
  }));

test("readEvent accepts empty stdin, rejects malformed JSON, and classifies codex.tools", () => {
  assert.deepEqual(readEvent(""), readEvent("{}"));
  for (const stdin of ["{", "null", "[]", "0", "false", '""']) {
    assert.throws(() => readEvent(stdin), SyntaxError, stdin);
  }
  assert.deepEqual(codexTools["dispatch-native"], []);
  assert.deepEqual(codexTools.read, ["Bash"]);
  assert.deepEqual(codexTools.edit, ["apply_patch"]);
  for (const [kind, names] of Object.entries(codexTools)) {
    for (const name of names) {
      assert.equal(readEvent(JSON.stringify({ tool_name: name })).tool?.kind, kind, name);
    }
  }
  // Claude's T3 prefix and native tools are not Codex tools.
  for (const name of ["mcp__t3-code__delegate_task", "Agent", "Read", "Edit"]) {
    assert.equal(readEvent(JSON.stringify({ tool_name: name })).tool?.kind, null, name);
  }
});

// Notes-context on Codex (C6b): the notes-context hook entry run as Codex (--platform codex) on payload rows, cwd in a temp project.
const NOTES_HOOK = path.join(PLUGIN, "skills", "project-docs", "hooks", "notes-context.mjs");
const NOTE_A = "NOTE-A-7731: hop below window/4 misses transients.";
const NOTE_B = "NOTE-B-4417: 3 chosen because 4 overflowed the buffer.";
const NOTE_C = "NOTE-C-2290: spaced name.";

function notesProject(h) {
  h.write("host/docs/.agent/.project-docs", "");
  h.write("host/docs/.agent/hidden-note/.notes-index.json", {
    "src/a.py": { "Picker.analyse": NOTE_A },
    "src/b.java": { "Retry.MAX": NOTE_B },
    "src/spaced name.py": { "Spaced.run": NOTE_C },
  });
  for (const f of ["src/a.py", "src/b.java", "src/plain.py", "src/spaced name.py", "src/sub/x.py"]) h.write(`host/${f}`, "x = 1\n");
  return path.join(h.home, "host");
}

// additionalContext of the hook's envelope for row ("" when silent); exit 0 and the event name asserted.
function codexNotes(h, row) {
  const r = h.run(NOTES_HOOK, [], { platform: "codex", input: row });
  assert.equal(r.rc, 0, r.err);
  if (r.out === "") return "";
  const hso = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(hso.hookEventName, row.hook_event_name);
  return hso.additionalContext;
}
function hits(h, row, wants, unwanted = []) {
  const text = codexNotes(h, row);
  for (const w of wants) assert.ok(text.includes(w), `missing ${w}: ${JSON.stringify(row).slice(0, 160)} -> ${text.slice(0, 120)}`);
  for (const u of unwanted) assert.ok(!text.includes(u), `unwanted ${u}: ${JSON.stringify(row).slice(0, 160)}`);
}
function none(h, row) {
  assert.equal(codexNotes(h, row), "", JSON.stringify(row).slice(0, 160));
}

test("notes-context on Codex: apply_patch paths (PreToolUse) give edit notes; rule-sync cases", () =>
  withHome((h) => {
    const cwd = notesProject(h);
    const row = (command, extra = {}) => preToolRow(cwd, null, "apply_patch", { command }, extra);
    const P = (...lines) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
    const HUNK = ["@@", "-old", "+new"];

    hits(h, row(P("*** Update File: src/a.py", ...HUNK, "*** Update File: src/b.java", ...HUNK)), [NOTE_A, NOTE_B]);
    hits(h, row(P("*** Add File: src/a.py", "+x", "*** Delete File: src/b.java")), [NOTE_A, NOTE_B]);
    hits(h, row(P("*** Update File: src/a.py", "*** Move to: src/plain.py", ...HUNK)), [NOTE_A], [NOTE_B]);
    hits(h, row(P("*** Update File: src/plain.py", "*** Move to: src/b.java", ...HUNK)), [NOTE_B], [NOTE_A]);
    none(h, row(P("*** Update File: src/plain.py", "@@", "-old", "+*** Update File: src/b.java", " *** Move to: src/a.py")));
    hits(h, row(["*** Begin Patch", "*** Update File: src/a.py", "@@", "-old", "+new", "*** End Patch"].join("\r\n")), [NOTE_A]);
    const dup = codexNotes(h, row(P("*** Update File: src/a.py", "*** Update File: src/a.py")));
    assert.equal(dup.split(NOTE_A).length - 1, 1, "duplicate path -> one section");
    hits(h, row(P(`*** Update File: ${path.join(cwd, "src", "b.java")}`)), [NOTE_B]);
    if (process.platform === "win32") hits(h, row(P(`*** Update File: /mnt/${cwd[0].toLowerCase()}${cwd.slice(2).replace(/\\/g, "/")}/src/a.py`)), [NOTE_A]);
    none(h, row(P("*** Update File: /srv/other-repo/src/a.py")));
    none(h, row("*** Begin Patch\n*** Update File: src/a.py\n@@\n-old\n+new"));
    none(h, row("*** Update File: src/a.py\n*** End Patch"));
    none(h, preToolRow(cwd, null, "apply_patch", { command: P("*** Update File: src/a.py") }, { tool_target_is_remote: true }));
    // Pairing: apply_patch emits paths on PreToolUse and PostToolUse; other tool/event pairs give nothing.
    hits(h, { ...row(P("*** Update File: src/a.py")), hook_event_name: "PostToolUse" }, [NOTE_A]);
    none(h, { ...row(P("*** Update File: src/a.py")), hook_event_name: "Stop" });
    none(h, preToolRow(cwd, null, "Edit", { file_path: path.join(cwd, "src", "a.py") }));
  }));

test("notes-context on Codex: Bash literal reads (PostToolUse) give read notes; rule-sync cases", () =>
  withHome((h) => {
    const cwd = notesProject(h);
    const sh = (command, extra = {}) => postToolRow(cwd, null, "Bash", { command, ...extra }, "fixture");

    hits(h, sh("Get-Content -LiteralPath 'src/a.py'"), [NOTE_A]);
    hits(h, sh("Get-Content src/b.java"), [NOTE_B]);
    hits(h, sh("cat -- src/a.py"), [NOTE_A]);
    hits(h, sh("cat src/b.java"), [NOTE_B]);
    hits(h, sh("sed -n '1,80p' src/a.py"), [NOTE_A]);
    hits(h, sh("rg -n -- Picker src/a.py"), [NOTE_A]);
    hits(h, sh("rg -n src/b.java src/a.py"), [NOTE_A], [NOTE_B]);
    hits(h, sh("Get-Content -LiteralPath 'src/spaced name.py'"), [NOTE_C]);
    hits(h, sh(`Get-Content -LiteralPath '${path.join(cwd, "src", "b.java")}'`), [NOTE_B]);
    if (process.platform === "win32") {
      hits(h, sh("Get-Content src\\b.java"), [NOTE_B]);
      hits(h, sh(`cat '/mnt/${cwd[0].toLowerCase()}${cwd.slice(2).replace(/\\/g, "/")}/src/spaced name.py'`), [NOTE_C]);
    }
    hits(h, sh("cat a.py", { workdir: path.join(cwd, "src") }), [NOTE_A]);
    for (const command of [
      "Get-Content src/a.py; Get-Content src/b.java",
      "cat src/a.py | cat",
      "cat src/a.py > out.txt",
      'cat "$HOME/src/a.py"',
      "cat src/*.py",
      "cat src/'a'.py",
      "cat src/spaced\\ name.py",
      "cat src/a.py\ncat src/b.java",
      "Get-Content -Raw src/a.py",
      "cat -v src/a.py",
      "rg -i Picker src/a.py",
      "sed -n '/Picker/p' src/a.py",
      "sed '1,80p' src/a.py",
      "Get-Content src/sub",
      "rg -n src/a.py",
      "npm test",
      "w 'cat src/a.py'",
      "cat /srv/other-repo/src/a.py",
      "cat src/plain.py",
    ])
      none(h, sh(command));
    none(h, sh("cat a.py", { workdir: 5 }));
    none(h, { ...sh("cat src/a.py"), cwd: "src" });
    const { cwd: _unused, ...noCwd } = sh("cat src/a.py");
    none(h, noCwd);
    none(h, { ...sh("cat src/a.py"), hook_event_name: "PreToolUse" });
    none(h, postToolRow(cwd, null, "mcp__x__read", { command: "cat src/a.py" }, "fixture"));
    const malformed = h.run(NOTES_HOOK, [], { platform: "codex", input: '{"hook_event_name":"PostToolUse",' });
    assert.equal(malformed.rc, 0, malformed.err);
    assert.equal(malformed.out, "");
  }));

test("claude adapter sets tool.paths from file_path (notes-context input)", () => {
  const claude = platformAdapter("claude");
  const ev = (row) => claude.readEvent(JSON.stringify(row)).tool?.paths;
  assert.deepEqual(ev({ hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: "/x/a.py" } }), ["/x/a.py"]);
  assert.deepEqual(ev({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_input: {} }), []);
  assert.deepEqual(ev({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "cat x" } }), []);
});

test("claude adapter: Bash and PowerShell paths are the literal reads against the hook cwd; other commands and redirects read nothing", () =>
  withHome((h) => {
    const claude = platformAdapter("claude");
    const cwd = path.join(h.home, "host");
    h.write("host/src/a.py", "x = 1\n");
    h.write("host/src/b.py", "y = 2\n");
    const paths = (tool_name, command, extra = {}) => claude.readEvent(JSON.stringify({ hook_event_name: "PostToolUse", tool_name, tool_input: { command }, cwd, ...extra })).tool?.paths;
    assert.deepEqual(paths("Bash", "cat src/a.py && sed -n 1,5p src/b.py"), [path.join(cwd, "src", "a.py"), path.join(cwd, "src", "b.py")]);
    assert.deepEqual(paths("Bash", "git status"), []);
    assert.deepEqual(paths("Bash", "cat src/a.py > src/out.txt"), []);
    assert.deepEqual(paths("Bash", "cd src && cat a.py"), []);
    assert.deepEqual(paths("Bash", "cat src/a.py", { cwd: undefined }), []);
    assert.deepEqual(paths("PowerShell", "Get-Content -LiteralPath 'src/b.py'"), [path.join(cwd, "src", "b.py")]);
    assert.deepEqual(claude.tools.read, ["Read", "Bash", "PowerShell"]);
    assert.equal(claude.tools.edit.includes("Bash"), false, "a Bash read row is not an edit row");
  }));

test("transcript_path strips \\\\?\\ prefix and sessionKey uses last 8 hex of UUIDv7", () => {
  const rawWin = `\\\\?\\C:\\work\\codex\\sessions\\2026\\12\\13\\${ROLLOUT_NAME_A}`;
  const cleanWin = `C:\\work\\codex\\sessions\\2026\\12\\13\\${ROLLOUT_NAME_A}`;
  assert.equal(stripWinLongPrefix(rawWin), cleanWin);
  assert.equal(stripWinLongPrefix(cleanWin), cleanWin);

  const keyA = codexSessionKey(rawWin);
  const keyB = codexSessionKey(`C:\\work\\codex\\sessions\\2026\\12\\13\\${ROLLOUT_NAME_B}`);
  assert.equal(keyA, "aaaa1111");
  assert.equal(keyB, "bbbb2222");
  assert.notEqual(keyA, keyB);
  assert.match(`${keyA}.1234abcd`, MESSAGE_KEY);

  const ev = readEvent(JSON.stringify(upsRow("C:\\proj", rawWin, "hello")));
  assert.equal(ev.transcript?.ref, cleanWin);
  assert.equal(ev.transcript?.sessionKey, "aaaa1111");
});

test("first-prompt Worker role on UPS row 1 (no UserMessage yet) is kept on UPS row 2 (\\\\?\\ path)", () =>
  withHome(({ home, write }) => {
    // Row 1: rollout exists with turn_context for current turn, but no UserMessage item yet (C0 P1).
    const rollout = write(ROLLOUT_NAME_A, jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } }));
    const row1Payload = upsRow(home, rollout, WORKER_BRIEF, TURN_1);
    const ev1 = readEvent(JSON.stringify(row1Payload));
    assert.equal(ev1.prompt?.text, WORKER_BRIEF);
    assert.equal(ev1.transcript?.firstPrompt(), "Act as the test sub-agent for this task.\n\nRole: tester\nTask: synthetic-task");
    assert.equal(role(ev1, {}), WORKER);

    // eventOf prepends a rewritten SessionStart(startup) on row 1 while preserving prompt so role() still sees Worker.
    const mapped1 = eventOf("UserPromptSubmit", row1Payload);
    assert.equal(mapped1?.length, 2);
    assert.equal(mapped1[0].event, "SessionStart");
    assert.equal(mapped1[0].payload.hook_event_name, "SessionStart");
    assert.equal(mapped1[0].payload.source, "startup");
    assert.equal(mapped1[1].event, "UserPromptSubmit");
    assert.equal(role(readEvent(JSON.stringify(mapped1[0].payload)), {}), WORKER);

    // Row 2: rollout now holds row 1's UserMessage; transcript_path arrives with \\?\ prefix; prompt has no Role: line.
    write(
      ROLLOUT_NAME_A,
      jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.500Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "UserMessage", id: "item-1", content: [{ type: "text", text: WORKER_BRIEF }] } } }),
    );
    const verbatimPath = `\\\\?\\${rollout}`;
    const row2Payload = upsRow(home, verbatimPath, FOLLOWUP_PROMPT, TURN_2);
    const ev2 = readEvent(JSON.stringify(row2Payload));
    assert.equal(ev2.transcript?.ref, rollout);
    assert.equal(ev2.transcript?.firstPrompt(), "Act as the test sub-agent for this task.\n\nRole: tester\nTask: synthetic-task");
    assert.equal(role(ev2, {}), WORKER);

    // eventOf returns only UserPromptSubmit on row 2 (rollout already has a UserMessage), [] on SessionStart(startup), and identity on Stop.
    const mapped2 = eventOf("UserPromptSubmit", row2Payload);
    assert.equal(mapped2?.length, 1);
    assert.equal(mapped2[0].event, "UserPromptSubmit");
    assert.deepEqual(eventOf("SessionStart", sessionStartRow(home, rollout)), []);
    const mappedStop = eventOf("Stop", stopRow(home, rollout, false, "done"));
    assert.equal(mappedStop?.length, 1);
    assert.equal(mappedStop[0].event, "Stop");
  }));

test("PM session stays PM on row 1 and row 2", () =>
  withHome(({ home, write }) => {
    const rollout = write(ROLLOUT_NAME_B, jsonl({ type: "session_meta", payload: { id: SID_B } }));
    const ev1 = readEvent(JSON.stringify(upsRow(home, rollout, "Please check the plan for slice C1.", TURN_1)));
    assert.equal(role(ev1, {}), PM);

    write(ROLLOUT_NAME_B, jsonl({ type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "UserMessage", id: "item-1", content: "Please check the plan for slice C1." } } }));
    const ev2 = readEvent(JSON.stringify(upsRow(home, rollout, "Role: implementer\nTask: quoted in turn 2", TURN_2)));
    assert.equal(role(ev2, {}), PM);
  }));

test("codex transcript: lastAssistantText, compactState, and empty C5 methods without messages", () =>
  withHome(({ write }) => {
    const rollout = write(
      ROLLOUT_NAME_A,
      jsonl(
        { timestamp: "2026-12-13T11:46:05.000Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "AgentMessage", id: "a1", content: [{ type: "text", text: "from item" }] } } },
        { timestamp: "2026-12-13T11:46:10.000Z", type: "compacted", payload: {} },
        { timestamp: "2026-12-13T11:46:15.000Z", type: "event_msg", payload: { type: "task_complete", last_agent_message: "from task_complete" } },
      ),
    );
    const t = transcriptAt(rollout);
    assert.equal(t.lastAssistantText(), "from task_complete");
    assert.deepEqual(t.compactState("t1"), { queued: false, boundary: { stamp: "2026-12-13T11:46:10.000Z", epoch: Date.parse("2026-12-13T11:46:10.000Z") / 1000 } });

    const itemOnly = write(
      ROLLOUT_NAME_B,
      jsonl(
        { timestamp: "2026-12-13T11:47:00.000Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "ContextCompaction", id: "c1" } } },
        { timestamp: "2026-12-13T11:47:05.000Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "AgentMessage", id: "a2", content: [{ type: "Text", text: "agent reply" }] } } },
      ),
    );
    const t2 = transcriptAt(itemOnly);
    assert.equal(t2.lastAssistantText(), "agent reply");
    assert.deepEqual(t2.compactState("t1"), { queued: false, boundary: { stamp: "2026-12-13T11:47:00.000Z", epoch: Date.parse("2026-12-13T11:47:00.000Z") / 1000 } });

    const missing = transcriptAt(path.join(path.dirname(rollout), "missing.jsonl"));
    assert.equal(missing.firstPrompt(), undefined);
    assert.equal(missing.lastAssistantText(), undefined);
    assert.deepEqual(missing.compactState("t1"), { queued: false, boundary: null });

    // No UserMessage, relay or tool-call record in this rollout: the C5 methods answer empty.
    assert.deepEqual(t.managerMessages(), []);
    assert.deepEqual(t.automatedNotices(), []);
    assert.equal(t.promptMessage(undefined, null), undefined);
    assert.deepEqual(t.completions(), []);
    assert.equal(t.toolUseTime("call_1"), null);
  }));

test("render and merge combine contexts, blocks, notices, and plain text", () => {
  assert.equal(render({ kind: "text", text: "plain" }), "plain");
  assert.equal(render({ kind: "context", event: "UserPromptSubmit", text: "note" }), '{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"note"}}');
  assert.equal(render({ kind: "block", reason: "stop" }), '{"decision":"block","reason":"stop"}');
  assert.equal(render({ kind: "notice", message: "heads up" }), '{"systemMessage":"heads up"}');

  assert.equal(merge(["", "   "], "UserPromptSubmit"), "");
  assert.equal(merge(["first plain", "", "second plain"], "PreCompact"), "first plain\n\nsecond plain");

  const mergedCtx = JSON.parse(merge([render({ kind: "context", event: "SessionStart", text: "rules" }), "", render({ kind: "context", event: "UserPromptSubmit", text: "state" })], "UserPromptSubmit"));
  assert.deepEqual(mergedCtx, {
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "rules\n\nstate" },
  });

  const deny = render({ kind: "deny", reason: "busy" });
  assert.deepEqual(JSON.parse(merge([deny, render({ kind: "context", event: "PreToolUse", text: "note" })], "PreToolUse")), { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "busy", additionalContext: "note" } });

  const mergedStop = JSON.parse(merge([render({ kind: "block", reason: "reason 1" }), render({ kind: "notice", message: "notice 1" }), render({ kind: "block", reason: "reason 2" }), render({ kind: "notice", message: "notice 2" }), render({ kind: "context", event: "Stop", text: "ctx" })], "Stop"));
  assert.deepEqual(mergedStop, {
    decision: "block",
    reason: "reason 1\n\nreason 2",
    systemMessage: "notice 1\nnotice 2",
    hookSpecificOutput: { hookEventName: "Stop", additionalContext: "ctx" },
  });
});

test("codex configDir, ruleFiles, replyIsRead", () =>
  withHome(({ home, write }) => {
    assert.equal(replyIsRead({}), true);
    const customCfg = path.join(home, "custom-codex");
    assert.equal(configDir({ CODEX_HOME: customCfg }), path.resolve(customCfg));
    const userMd = write("custom-codex/AGENTS.md", "# user\n");
    write("custom-codex/AGENTS.override.md", "# override\n");
    const rootMd = write("proj/AGENTS.md", "# root\n");
    const subOverride = write("proj/sub/AGENTS.override.md", "# sub\n");
    const rf = ruleFiles(path.join(home, "proj", "sub"), { CODEX_HOME: customCfg });
    assert.equal(rf.user, path.resolve(userMd));
    assert.equal(rf.project.includes(rf.user), false);
    assert.deepEqual(rf.project.slice(-2), [rootMd, subOverride]);
  }));

// C5: manager messages, prompt hint, completions and tool-call time from a synthetic rollout. Item ids: placeholder UUIDs from lint_public ALLOWED (tail = key tail).
const TURN_3 = SID.replace(/.{8}$/, "00000003");
const ID_1 = "11111111-1111-4111-8111-111111111111"; // key tail 11111111
const ID_2 = "22222222-2222-4222-8222-222222222222"; // tail 22222222: T3 sender line, not a manager message
const ID_3 = "33333333-3333-4333-8333-333333333333"; // tail 33333333: 55 s after ID_1 (< 65 s): keys stay distinct
const ID_4 = "44444444-4444-4444-8444-444444444444"; // tail 44444444
const userItem = (id, turn, text, timestamp) => ({ timestamp, type: "event_msg", payload: { type: "item_completed", turn_id: turn, item: { type: "UserMessage", id, content: [{ type: "text", text }] } } });

test("codex managerMessages: key = rollout + item tail, turn_id as promptId, T3 texts and compaction records skipped", () =>
  withHome(({ write }) => {
    const rollout = write(
      ROLLOUT_NAME_A,
      jsonl(
        { timestamp: "2026-12-13T11:46:02.000Z", type: "session_meta", payload: { id: SID_A } },
        { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } },
        userItem(ID_1, TURN_1, "Please check the plan for slice C5.", "2026-12-13T11:46:10.000Z"),
        { timestamp: "2026-12-13T11:46:20.000Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "AgentMessage", id: "a1", content: [{ type: "text", text: "on it" }] } } },
        { timestamp: "2026-12-13T11:46:25.000Z", type: "compacted", payload: {} },
        userItem(ID_2, TURN_1, `${SENDER}Role: implementer\nTask: synthetic`, "2026-12-13T11:46:30.000Z"),
        userItem(ID_3, TURN_2, "Ship it.", "2026-12-13T11:47:05.000Z"),
      ),
    );
    const t = transcriptAt(rollout);
    const msgs = t.managerMessages();
    assert.deepEqual(
      msgs.map((m) => m.key),
      ["aaaa1111.11111111", "aaaa1111.33333333"],
    );
    for (const m of msgs) assert.match(m.key, MESSAGE_KEY);
    assert.deepEqual(msgs[0], { key: "aaaa1111.11111111", ts: "2026-12-13T11:46:10.000Z", text: "Please check the plan for slice C5.", raw: "Please check the plan for slice C5.", parts: { text: "Please check the plan for slice C5.", quotes: [] }, promptId: TURN_1, steer: false });
    assert.equal(msgs[1].promptId, TURN_2);
    assert.equal(msgs[1].text, "Ship it.");
    assert.deepEqual(
      t.managerMessages("2026-12-13T11:46:30.000Z").map((m) => m.key),
      ["aaaa1111.33333333"],
    );
  }));

test("codex promptMessage: no hint before the UserMessage is written (C0 P1); matched by turn_id and text after", () =>
  withHome(({ write }) => {
    const rollout = write(ROLLOUT_NAME_A, jsonl({ timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_3, model: "gpt-6-luna" } }));
    const t = transcriptAt(rollout);
    assert.equal(t.promptMessage(undefined, { text: "Ship it.", id: TURN_3 }), undefined);
    write(ROLLOUT_NAME_A, jsonl(userItem(ID_1, TURN_3, "Ship it.", "2026-12-13T11:46:10.000Z")));
    assert.equal(t.promptMessage(undefined, { text: "Ship it.", id: TURN_3 })?.key, "aaaa1111.11111111");
    assert.equal(t.promptMessage(undefined, { text: "Ship it.", id: null }), undefined);
    assert.equal(t.promptMessage(undefined, { text: "Other text", id: TURN_3 }), undefined);
  }));

test("codex completions: T3 relay once per (id, status), CONSULT flagged, unparsed relay skipped; relays are no manager messages", () =>
  withHome(({ write }) => {
    const rollout = write(
      ROLLOUT_NAME_A,
      jsonl(
        userItem(ID_1, TURN_1, "Delegated task t1 (research) in child thread c1 [completed]:\nreport text", "2026-12-13T11:46:10.000Z"),
        userItem(ID_2, TURN_1, "Delegated task t2 (build) in child thread c2 [failed]:\nCONSULT: which slice first?", "2026-12-13T11:46:20.000Z"),
        userItem(ID_3, TURN_1, "Delegated task t1 (research) in child thread c1 [completed]:\nreport again", "2026-12-13T11:46:30.000Z"),
        userItem(
          ID_4,
          TURN_1,
          'Delegated task "docs" [failed] in child thread c5 (\u2026cd34):\nCredit balance is too low\n\nDelegated task "x" [failed] in child thread c6 (\u2026cd35):\nCredit balance is too low\n\nLast assistant message before the run failed:\n\nbye\n\nDelegated task "build" [completed] in child thread c4 (\u2026ab12):\nreport',
          "2026-12-13T11:46:35.000Z",
        ),
        userItem(ID_4, TURN_1, "Delegated task broken line", "2026-12-13T11:46:40.000Z"),
      ),
    );
    const t = transcriptAt(rollout);
    assert.deepEqual(t.completions(), [
      { id: "t1", status: "completed" },
      { id: "t2", status: "failed", consult: true },
      { id: "c5", status: "failed", error: "Credit balance is too low" },
      { id: "c6", status: "failed", error: "Credit balance is too low" },
      { id: "c4", status: "completed" },
    ]);
    assert.deepEqual(t.managerMessages(), []);
    assert.deepEqual(t.automatedNotices(), []);
  }));

test("codex toolUseTime: call_id of a custom_tool_call or function_call record -> the record's time", () =>
  withHome(({ write }) => {
    const rollout = write(
      ROLLOUT_NAME_A,
      jsonl(
        { timestamp: "2026-12-13T11:46:20.000Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "call_apply_1", name: "apply_patch", input: "*** Begin Patch" } },
        { timestamp: "2026-12-13T11:46:30.000Z", type: "response_item", payload: { type: "function_call", call_id: "call_mcp_1", name: "mcp__t3_code_direct__delegate_task", arguments: "{}" } },
      ),
    );
    const t = transcriptAt(rollout);
    assert.equal(t.toolUseTime("call_mcp_1"), Date.parse("2026-12-13T11:46:30.000Z"));
    assert.equal(t.toolUseTime("call_apply_1"), Date.parse("2026-12-13T11:46:20.000Z"));
    assert.equal(t.toolUseTime("call_none"), null);
    assert.equal(t.toolUseTime(null), null);
  }));

test("lib/transcripts.mjs messages <rollout> --platform codex: messages JSON; unknown platform -> usage exit 2", () =>
  withHome(({ home, write }) => {
    const rollout = write(ROLLOUT_NAME_A, jsonl(userItem(ID_1, TURN_1, "Please check the plan for slice C5.", "2026-12-13T11:46:10.000Z")));
    const script = fileURLToPath(new URL("../lib/transcripts.mjs", import.meta.url));
    const ok = spawnSync(process.execPath, [script, "messages", rollout, "--platform", "codex"], { cwd: home, encoding: "utf8" });
    assert.equal(ok.status, 0, ok.stderr);
    const out = JSON.parse(ok.stdout);
    assert.deepEqual(
      out.messages.map((m) => m.key),
      ["aaaa1111.11111111"],
    );
    assert.deepEqual(out.notices, []);
    const bad = spawnSync(process.execPath, [script, "messages", rollout, "--platform", "nope"], { cwd: home, encoding: "utf8" });
    assert.equal(bad.status, 2);
  }));

test("codex ownEdits: newest first to last Manager message or dispatch, across compaction and T3 relays", () =>
  withHome(({ home, write }) => {
    const fileA = path.resolve(home, "src", "a.ts");
    const fileB = path.resolve(home, "src", "b.ts");
    const fileC = path.resolve(home, "src", "c.ts");
    assert.deepEqual(transcriptAt(path.join(home, "missing.jsonl")).ownEdits(), { since: null, calls: [] });

    const patch = (rel) => `*** Begin Patch\n*** Update File: ${rel}\n@@\n-a\n+b\n*** End Patch`;
    const rows = [
      { timestamp: "2026-12-13T11:46:02.000Z", type: "session_meta", payload: { id: SID_A, cwd: home } },
      { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, cwd: home } },
      userItem(ID_1, TURN_1, "Implement the parser.", "2026-12-13T11:46:10.000Z"),
      { timestamp: "2026-12-13T11:46:15.000Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "c1", name: "apply_patch", input: patch("src/a.ts") } },
      { timestamp: "2026-12-13T11:46:20.000Z", type: "compacted", payload: {} },
      userItem(ID_2, TURN_1, `${SENDER}Delegated task t1 (r) in child thread c1 [completed]:\ndone`, "2026-12-13T11:46:25.000Z"),
      { timestamp: "2026-12-13T11:46:30.000Z", type: "response_item", payload: { type: "function_call", call_id: "c2", name: "Bash", arguments: JSON.stringify({ command: "cat src/a.ts" }) } },
      { timestamp: "2026-12-13T11:46:35.000Z", type: "response_item", payload: { type: "function_call", call_id: "c3", name: "Bash", arguments: JSON.stringify({ command: "echo x > src/b.ts" }) } },
    ];
    const rollout = write(ROLLOUT_NAME_A, jsonl(...rows));
    const first = transcriptAt(rollout).ownEdits();
    assert.equal(first.since, "msg:aaaa1111.11111111");
    assert.deepEqual(first.calls, [{ paths: [fileB] }, { paths: [fileA] }]);

    // Growing stretch keeps `since` stable.
    rows.push({ timestamp: "2026-12-13T11:46:40.000Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "c4", name: "apply_patch", input: patch("src/c.ts") } });
    write(ROLLOUT_NAME_A, jsonl(...rows));
    const grown = transcriptAt(rollout).ownEdits();
    assert.equal(grown.since, first.since);
    assert.deepEqual(grown.calls, [{ paths: [fileC] }, { paths: [fileB] }, { paths: [fileA] }]);

    // delegate_task dispatch resets the stretch.
    rows.push({ timestamp: "2026-12-13T11:46:45.000Z", type: "response_item", payload: { type: "function_call", call_id: "c5", name: "mcp__t3_code_direct__delegate_task", arguments: JSON.stringify({ task: "Role: implementer\nTask: t\n" }) } });
    rows.push({ timestamp: "2026-12-13T11:46:50.000Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "c6", name: "apply_patch", input: patch("src/a.ts") } });
    write(ROLLOUT_NAME_A, jsonl(...rows));
    assert.deepEqual(transcriptAt(rollout).ownEdits(), { since: "dispatch:c5", calls: [{ paths: [fileA] }] });

    // worker_run start resets the stretch.
    rows.push({ timestamp: "2026-12-13T11:46:55.000Z", type: "response_item", payload: { type: "function_call", call_id: "c7", name: "Bash", arguments: JSON.stringify({ command: "node worker_run.mjs start --task t" }) } });
    rows.push({ timestamp: "2026-12-13T11:47:00.000Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "c8", name: "apply_patch", input: patch("src/b.ts") } });
    write(ROLLOUT_NAME_A, jsonl(...rows));
    assert.deepEqual(transcriptAt(rollout).ownEdits(), { since: "dispatch:c7", calls: [{ paths: [fileB] }] });
  }));
