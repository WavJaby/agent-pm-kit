// SPDX-License-Identifier: MIT
// Grok Build (T3 cursor provider / Cursor SDK dialect) adapter, prompt-hold, and hooks/run.mjs tests.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AMBIENT, PLUGIN, SID as BASE_SID, withHome } from "./harness.mjs";
import { pruneHeldPrompts, runEntries } from "../lib/hook-run.ts";
import { stateNotePath } from "../lib/paths.ts";
import { contextReaders } from "../lib/platform/context.ts";
import { alwaysWorker, configDir, editHooksAtPostToolUse, eventOf, holdPromptMaxChars, merge, projectRulesByHook, readEvent, render, replyIsRead, sessionEnv, sessionNoteMax, sharedRulesByHook, stripT3Orchestration, tools as grokTools, transcriptAt } from "../lib/platform/grok.ts";
import { platformAdapter } from "../lib/platform/index.ts";
import { WORKER, role } from "../lib/sticky.ts";

const RUN_HOOK = path.join(PLUGIN, "hooks", "run.mjs");
const SID = `agent-${BASE_SID}`;
const ORCH_WRAP = (task) => `<t3_code_orchestration_instructions>\nSynthetic T3 orchestration text.\n</t3_code_orchestration_instructions>\n\n${task}`;

const baseRow = (workspace, extra = {}) => ({
  conversation_id: SID,
  session_id: SID,
  workspace_roots: [workspace],
  transcript_path: null,
  model: "grok-4.7",
  cursor_version: "1.7.0",
  ...extra,
});

const sessionStartRow = (workspace, extra = {}) => baseRow(workspace, { hook_event_name: "sessionStart", ...extra });
const beforeSubmitRow = (workspace, prompt, extra = {}) => baseRow(workspace, { hook_event_name: "beforeSubmitPrompt", prompt, attachments: [], ...extra });
const postToolRow = (workspace, tool_name, tool_input, extra = {}) =>
  baseRow(workspace, {
    hook_event_name: "postToolUse",
    model: "unknown",
    tool_name,
    tool_input,
    tool_output: JSON.stringify({ ok: true }),
    tool_use_id: "tool-1",
    duration: 12,
    ...extra,
  });
const stopRow = (workspace, extra = {}) => baseRow(workspace, { hook_event_name: "stop", status: "completed", loop_count: 0, ...extra });

function childEnv(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of AMBIENT) delete env[k];
  return env;
}

function withTempHomeEnvSync(home, fn) {
  const prevHome = process.env.HOME;
  const prevUser = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    return fn();
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUser === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUser;
  }
}

async function withAsyncHome(fn) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-grok-")));
  const state = path.join(home, ".agent-pm-kit");
  const write = (rel, data) => {
    const f = path.join(home, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof data === "string" ? data : JSON.stringify(data));
    return f;
  };
  try {
    return await fn({ home, state, write });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function runHookAsync(event, payload, home, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN_HOOK, event, "--platform", "grok"], {
      cwd,
      env: childEnv(home),
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      err += d.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`hooks/run.mjs ${event} exited ${code}: ${err}`));
      else resolve(out);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

test("grok adapter is registered with expected capabilities and no-data transcript/context readers", async () => {
  const a = platformAdapter("grok");
  assert.equal(a.readEvent, readEvent);
  assert.equal(a.eventOf, eventOf);
  assert.equal(a.render, render);
  assert.equal(a.merge, merge);
  assert.equal(a.tools, grokTools);
  assert.equal(sessionEnv, "CURSOR_CONVERSATION_ID");
  assert.equal(alwaysWorker, true);
  assert.equal(sharedRulesByHook, true);
  assert.equal(projectRulesByHook, true);
  assert.equal(editHooksAtPostToolUse, true);
  assert.equal(sessionNoteMax, 32_000);
  assert.equal(holdPromptMaxChars, 10_000);
  assert.equal(replyIsRead(), true);
  assert.deepEqual(grokTools.read, ["Read", "Shell"]);
  assert.deepEqual(grokTools.edit, ["Write", "StrReplace"]);
  assert.deepEqual(grokTools["dispatch-t3"], []);
  assert.deepEqual(grokTools["dispatch-native"], []);

  const t = transcriptAt("/nonexistent/grok.jsonl");
  assert.equal(t.firstPrompt(), undefined);
  assert.deepEqual(t.managerMessages(), []);
  assert.deepEqual(t.automatedNotices(), []);
  assert.equal(t.promptMessage(undefined, null), undefined);
  assert.deepEqual(t.completions(), []);
  assert.equal(t.toolUseTime("x"), null);
  assert.equal(t.lastAssistantText(), undefined);
  assert.deepEqual(t.compactState("t"), { queued: false, boundary: null });
  assert.deepEqual(t.ownEdits(), { since: null, calls: [] });

  const reader = contextReaders.grok;
  assert.deepEqual(await reader.transcripts(), []);
  assert.equal(await reader.find(SID), null);
  assert.equal(reader.measure("/nonexistent"), null);
  assert.equal(reader.main("/nonexistent"), null);
  assert.deepEqual(reader.compactions("/nonexistent"), []);
  assert.equal(reader.lastCompaction("/nonexistent"), null);
});

test("readEvent, eventOf, render, merge, and role=Worker without a brief", () =>
  withHome(({ home, write }) =>
    withTempHomeEnvSync(home, () => {
      const src = write("repo/src/a.ts", "export const x = 1;\n");
      const repo = path.join(home, "repo");

      // sessionStart: no prompt, no cwd -> cwd from workspace_roots[0], role is still Worker
      const ssMapped = eventOf("sessionStart", sessionStartRow(repo));
      assert.equal(ssMapped?.length, 1);
      assert.equal(ssMapped[0].event, "SessionStart");
      assert.equal(ssMapped[0].payload.cwd, repo);
      const ss = readEvent(JSON.stringify(ssMapped[0].payload));
      assert.equal(ss.platform, "grok");
      assert.equal(ss.event, "SessionStart");
      assert.equal(ss.sessionId, SID);
      assert.equal(ss.cwd, repo);
      assert.equal(ss.source, "startup");
      assert.equal(ss.model, "grok-4.7");
      assert.equal(ss.prompt, null);
      assert.equal(ss.transcript, null);
      assert.equal(role(ss, {}), WORKER);

      // beforeSubmitPrompt: strips leading <t3_code_orchestration_instructions>, role is Worker even for plain text
      const promptEv = readEvent(JSON.stringify(beforeSubmitRow(repo, ORCH_WRAP("Plain user question without a brief"))));
      assert.equal(promptEv.event, "UserPromptSubmit");
      assert.equal(promptEv.prompt?.text, "Plain user question without a brief");
      assert.equal(stripT3Orchestration("no wrapper"), "no wrapper");
      assert.equal(role(promptEv, {}), WORKER);

      // postToolUse: model "unknown" -> null; Read, Write, StrReplace, Shell paths resolved
      const readEv = readEvent(JSON.stringify(postToolRow(repo, "Read", { file_path: "src/a.ts" })));
      assert.equal(readEv.model, null);
      assert.equal(readEv.tool?.kind, "read");
      assert.deepEqual(readEv.tool?.paths, [src]);

      const writeEv = readEvent(JSON.stringify(postToolRow(repo, "Write", { file_path: src, content: "x" })));
      assert.equal(writeEv.tool?.kind, "edit");
      assert.deepEqual(writeEv.tool?.paths, [src]);

      const strEv = readEvent(JSON.stringify(postToolRow(repo, "StrReplace", { file_path: "src/a.ts" })));
      assert.equal(strEv.tool?.kind, "edit");
      assert.deepEqual(strEv.tool?.paths, [src]);

      const shellEv = readEvent(JSON.stringify(postToolRow(repo, "Shell", { command: "cat src/a.ts", cwd: repo, timeout: 5000 }, { cwd: repo })));
      assert.equal(shellEv.tool?.kind, "read");
      assert.deepEqual(shellEv.tool?.paths, [src]);

      // stop: loop_count 0 -> stopActive false; loop_count 1 -> true; unknown event -> null
      assert.equal(readEvent(JSON.stringify(stopRow(repo))).stopActive, false);
      assert.equal(readEvent(JSON.stringify(stopRow(repo, { loop_count: 1 }))).stopActive, true);
      assert.equal(eventOf("unknownEvent", {}), null);

      // render + merge shapes
      assert.equal(render({ kind: "context", event: "SessionStart", text: "hi" }), JSON.stringify({ additional_context: "hi" }));
      assert.equal(render({ kind: "block", reason: "fix it" }), JSON.stringify({ followup_message: "fix it" }));
      assert.equal(render({ kind: "deny", reason: "blocked" }), JSON.stringify({ permission: "deny", agent_message: "blocked" }));
      assert.equal(merge([render({ kind: "context", event: "SessionStart", text: "a" }), render({ kind: "context", event: "SessionStart", text: "b" })], "SessionStart"), JSON.stringify({ additional_context: "a\n\nb" }));
      assert.equal(merge([render({ kind: "block", reason: "r1" }), render({ kind: "block", reason: "r2" })], "Stop"), JSON.stringify({ followup_message: "r1\n\nr2" }));
      assert.equal(merge([render({ kind: "context", event: "Stop", text: "ignored on stop" })], "Stop"), "");
      assert.equal(merge([render({ kind: "deny", reason: "no" })], "PreToolUse"), JSON.stringify({ permission: "deny", agent_message: "no" }));
      assert.equal(merge(["", "  "], "PostToolUse"), "");
      assert.equal(configDir(), path.join(home, ".cursor"));
    }),
  ));

test("hooks/run.mjs sessionStart delivers worker note, shared+worker rules, and private project rules; stop runs cleanly", () =>
  withHome(({ home, write, run }) => {
    const repo = path.join(home, "repo");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    write("repo/.agents/AGENTS.md", "# Private project rules\n\n- private-rule-marker-991\n");
    write(".agent-pm-kit/setup.json", JSON.stringify({ choice: "import", modules: [], offered: [], platforms: { grok: { choice: "import", rules: [] } } }));

    const r = run(RUN_HOOK, ["sessionStart"], { input: sessionStartRow(repo), cwd: home, platform: "grok" });
    assert.equal(r.rc, 0, r.err);
    const parsed = JSON.parse(r.out);
    assert.equal(typeof parsed.additional_context, "string");
    assert.ok(parsed.additional_context.includes("[hook:session-note -> Worker; not from the Manager]"));
    assert.ok(parsed.additional_context.includes("[hook:role-rules -> Worker; not from the Manager]"));
    assert.ok(parsed.additional_context.includes("# Worker"), "worker rules included");
    assert.ok(parsed.additional_context.includes("apply only when your first message holds a `Role:` line"), "the person's own session is told the worker rules are conditional");
    assert.ok(parsed.additional_context.includes("# Roles"), "shared rules included via sharedRulesByHook");
    assert.ok(parsed.additional_context.includes("private-rule-marker-991"), "private project rules included");

    const stopR = run(RUN_HOOK, ["stop"], { input: stopRow(repo), cwd: home, platform: "grok" });
    assert.equal(stopR.rc, 0, stopR.err);
    assert.equal(stopR.out, "");
  }));

test("prompt text over 10,000 chars is held on beforeSubmitPrompt and split over postToolUse calls within 10,000 chars", () =>
  withAsyncHome(async ({ home }) => {
    const prevHome = process.env.HOME;
    const prevUser = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    try {
      const repo = path.join(home, "repo");
      fs.mkdirSync(repo, { recursive: true });
      const partA = `BEGIN-PROMPT\n${"a".repeat(6000)}\nMID-PROMPT\n`;
      const partB = `${"b".repeat(6000)}\nEND-PROMPT`;
      const bigText = partA + partB; // > 12,000 chars
      const entry = { name: "intake", args: [], timeoutS: 10, stdin: JSON.stringify(beforeSubmitRow(repo, "Role: implementer")) };

      const ups = await runEntries([entry], "grok", { event: "UserPromptSubmit", payload: beforeSubmitRow(repo, "Role: implementer") }, async () => render({ kind: "context", event: "UserPromptSubmit", text: bigText }));
      assert.equal(ups.out, "", "beforeSubmitPrompt emits nothing to stdout");

      // First postToolUse has 1,500 chars of its own context -> own + held must stay <= 10,000
      const own1 = `OWN-1-${"x".repeat(1494)}`;
      const pt1 = await runEntries([{ name: "notes-context", args: [], timeoutS: 10, stdin: JSON.stringify(postToolRow(repo, "Read", { file_path: "a.ts" })) }], "grok", { event: "PostToolUse", payload: postToolRow(repo, "Read", { file_path: "a.ts" }) }, async () =>
        render({ kind: "context", event: "PostToolUse", text: own1 }),
      );
      const ctx1 = JSON.parse(pt1.out).additional_context;
      assert.ok(ctx1.startsWith(`${own1}\n\n`), "own postToolUse text kept");
      assert.ok(ctx1.length <= holdPromptMaxChars, `call 1 length ${ctx1.length} > ${holdPromptMaxChars}`);

      // Drain remaining parts
      const received = [ctx1.slice(own1.length + 2)];
      for (let i = 0; i < 4; i++) {
        const pt = await runEntries([], "grok", { event: "PostToolUse", payload: postToolRow(repo, "Read", { file_path: "a.ts" }) });
        if (!pt.out) break;
        const ctx = JSON.parse(pt.out).additional_context;
        assert.ok(ctx.length <= holdPromptMaxChars, `call ${i + 2} length ${ctx.length} > ${holdPromptMaxChars}`);
        received.push(ctx);
      }
      assert.equal(received.join(""), bigText, "all held prompt characters delivered losslessly in order");

      // Next call after drain emits nothing
      const empty = await runEntries([], "grok", { event: "PostToolUse", payload: postToolRow(repo, "Read", { file_path: "a.ts" }) });
      assert.equal(empty.out, "");
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUser === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUser;
    }
  }));

test("two parallel postToolUse processes deliver a held prompt part exactly once (atomic rename)", () =>
  withAsyncHome(async ({ home, state, write }) => {
    const repo = path.join(home, "repo");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    write("repo/docs/.agent/README.md", "# Docs\n");
    write("repo/src/mod.ts", "export const v = 1;\n");

    const holdDir = path.join(state, "cache", "prompt-hold", SID);
    fs.mkdirSync(holdDir, { recursive: true });
    const marker = "UNIQUE-HELD-PROMPT-PART-8842";
    fs.writeFileSync(path.join(holdDir, "000000000000001-1-abcd-0000.part"), marker, "utf8");

    const payload = postToolRow(repo, "Read", { file_path: "src/mod.ts" });
    const [out1, out2] = await Promise.all([runHookAsync("postToolUse", payload, home, home), runHookAsync("postToolUse", payload, home, home)]);
    const hits = [out1, out2].filter((o) => o.includes(marker));
    assert.equal(hits.length, 1, `expected marker once across two parallel processes, got ${hits.length}`);
    assert.equal(fs.existsSync(holdDir), false, "empty session hold dir removed after delivery");
  }));

test("Write/StrReplace on .tmp/<task>/state.md triggers state-note mirroring through hooks/run.mjs", () =>
  withHome(({ home, state, write, run }) => {
    const repo = path.join(home, "repo");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    const noteBody = "# State\n- done: step 1\n";
    const localNote = write("repo/.tmp/grok-task/state.md", noteBody);

    const r1 = run(RUN_HOOK, ["postToolUse"], { input: postToolRow(repo, "Write", { file_path: localNote, content: noteBody }), cwd: home, platform: "grok" });
    assert.equal(r1.rc, 0, r1.err);
    const central = stateNotePath(repo, "grok-task", state);
    assert.equal(fs.readFileSync(central, "utf8"), noteBody);

    const updated = "# State\n- done: step 2\n";
    fs.writeFileSync(localNote, updated, "utf8");
    const r2 = run(RUN_HOOK, ["postToolUse"], { input: postToolRow(repo, "StrReplace", { file_path: ".tmp/grok-task/state.md" }), cwd: home, platform: "grok" });
    assert.equal(r2.rc, 0, r2.err);
    assert.equal(fs.readFileSync(central, "utf8"), updated);
  }));

test("beforeSubmitPrompt holds intake and delivers it on postToolUse via hooks/run.mjs; stale dirs pruned by age", () =>
  withHome(({ home, state, write, run }) => {
    const repo = path.join(home, "repo");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    write("repo/docs/.agent/README.md", "# Docs\n");
    write("repo/src/x.ts", "export const x = 1;\n");

    // Stale held-prompt dir from a dead session
    const staleDir = path.join(state, "cache", "prompt-hold", "agent-stale-dead");
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, "0001.part"), "old", "utf8");
    const oldTime = new Date(Date.now() - 48 * 3600 * 1000);
    fs.utimesSync(staleDir, oldTime, oldTime);
    withTempHomeEnvSync(home, () => pruneHeldPrompts(SID));
    assert.equal(fs.existsSync(staleDir), false, "stale session dir pruned by age");

    // Real beforeSubmitPrompt with Nodes: brief -> stdout empty, intake held and delivered on postToolUse
    const brief = ORCH_WRAP("Role: implementer\nTask: grok-e2e\nNodes: src/x.ts\n");
    const promptR = run(RUN_HOOK, ["beforeSubmitPrompt"], { input: beforeSubmitRow(repo, brief), cwd: home, platform: "grok" });
    assert.equal(promptR.rc, 0, promptR.err);
    assert.equal(promptR.out, "", "beforeSubmitPrompt stdout is empty");

    const toolR = run(RUN_HOOK, ["postToolUse"], { input: postToolRow(repo, "Read", { file_path: "src/x.ts" }), cwd: home, platform: "grok" });
    assert.equal(toolR.rc, 0, toolR.err);
    const parsed = JSON.parse(toolR.out);
    assert.ok(parsed.additional_context.includes("[hook:intake -> Worker; not from the Manager]"), "intake delivered on postToolUse");
    assert.ok(parsed.additional_context.includes("src/x.ts"));
  }));
