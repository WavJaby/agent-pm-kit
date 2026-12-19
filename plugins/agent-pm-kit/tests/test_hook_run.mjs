// SPDX-License-Identifier: MIT
// Hook dispatcher tests (S2 C2): matcher translation, startup deferral + dedup, parallel run, per-entry timeout, and end-to-end launch.mjs hook route.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PLUGIN, SID, currentRecord, hook, rows, withHome } from "./harness.mjs";
import { loadHooksConfig, outerTimeoutSec, platformEntries, runEntry, selectEntries, translateToolMatcher } from "../lib/hook-run.ts";
import { rulesSha } from "../lib/rules.ts";
import { adapter as antigravityAdapter, tools as agyTools } from "../lib/platform/antigravity.ts";
import { adapter as codexAdapter, tools as codexTools } from "../lib/platform/codex.ts";
import { tools as claudeTools } from "../lib/platform/claude.ts";

const SID_A = SID.replace(/.{8}$/, "aaaa1111");
const TURN_1 = SID.replace(/.{8}$/, "00000001");
const TURN_2 = SID.replace(/.{8}$/, "00000002");
const ROLLOUT_NAME = `rollout-2026-12-13T19-46-01-${SID_A}.jsonl`;

const SENDER = '[T3 Code: the agent in T3 thread "mcp:synthetic-parent" sent this message, not the user.]\n\n';
const WORKER_BRIEF = `${SENDER}Act as the implementer sub-agent for this task.\n\nRole: implementer\nTask: synthetic-c2\n`;
const FOLLOWUP_PROMPT = `${SENDER}Second turn follow-up without a role header.`;

const jsonl = (...records) => records.map((r) => JSON.stringify(r)).join("\n") + "\n";

const upsPayload = (cwd, transcript, prompt, turn = TURN_1) => ({
  session_id: SID_A,
  turn_id: turn,
  transcript_path: transcript,
  cwd,
  hook_event_name: "UserPromptSubmit",
  model: "gpt-6-luna",
  permission_mode: "default",
  prompt,
});

const sessionStartPayload = (cwd, transcript, source = "startup") => ({
  session_id: SID_A,
  transcript_path: transcript,
  cwd,
  hook_event_name: "SessionStart",
  model: "gpt-6-luna",
  permission_mode: "default",
  source,
});

const toolPayload = (event, cwd, transcript, toolName) => ({
  session_id: SID_A,
  turn_id: TURN_1,
  transcript_path: transcript,
  cwd,
  hook_event_name: event,
  model: "gpt-6-luna",
  permission_mode: "default",
  tool_name: toolName,
  tool_input: {},
  tool_use_id: "call-1",
});

test("translateToolMatcher maps Claude names through ToolKind to codex.tools and drops unsupported kinds", () => {
  assert.deepEqual(translateToolMatcher("Read", codexTools, claudeTools), ["Bash"]); // Bash literal reads feed the notes hook
  assert.deepEqual(translateToolMatcher("Edit|Write|MultiEdit", codexTools, claudeTools), ["apply_patch"]);
  assert.deepEqual(
    translateToolMatcher("Agent|mcp__t3-code__delegate_task|mcp__t3-code__task_cancel|mcp__t3-code__t3_pending_request|mcp__t3-code__t3_thread_send", codexTools, claudeTools),
    [
      "mcp__t3_code_direct__delegate_task",
      "mcp__t3_code_direct__task_cancel",
      "mcp__t3_code_direct__t3_pending_request",
      "mcp__t3_code_direct__t3_thread_send",
    ],
  );
});

test("Codex entry list equals hooks.json minus kinds Codex lacks, and outerTimeoutSec equals max hooks.json timeout", () => {
  const config = loadHooksConfig(PLUGIN);
  const actual = platformEntries(config, "codex");

  // Independently derive expected entries from hooks.json: every entry except tool-event groups whose kinds are all empty in codex.tools.
  const nameToKind = new Map(Object.entries(claudeTools).flatMap(([k, ns]) => ns.map((n) => [n, k])));
  const expected = {};
  let expectedMaxTimeout = 0;
  for (const [event, groups] of Object.entries(config.hooks)) {
    const kept = [];
    for (const g of groups) {
      for (const h of g.hooks) {
        if (typeof h.timeout === "number" && h.timeout > expectedMaxTimeout) expectedMaxTimeout = h.timeout;
      }
      if ((event === "PreToolUse" || event === "PostToolUse") && g.matcher) {
        const hasAny = g.matcher.split("|").some((name) => (codexTools[nameToKind.get(name)] ?? []).length > 0);
        if (!hasAny) continue;
      }
      kept.push(...g.hooks);
    }
    expected[event] = kept;
  }

  assert.deepEqual(actual, expected);
  // PostToolUse keeps pace.mjs, notes-context.mjs (the Claude Read group translates to Bash) and dispatch-log.mjs.
  assert.deepEqual(
    actual.PostToolUse.map((h) => path.basename(h.args[0])),
    ["pace.mjs", "notes-context.mjs", "dispatch-log.mjs"],
  );
  assert.equal(outerTimeoutSec(config), expectedMaxTimeout);
});

test("selectEntries defers SessionStart(startup) to first prompt with dedup and keeps non-startup SessionStart", () => withHome(({ home, write }) => {
  const config = loadHooksConfig(PLUGIN);
  const rollout = write(ROLLOUT_NAME, jsonl(
    { timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } },
    { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } },
  ));

  // SessionStart(startup) is deferred -> [].
  const ssStartup = sessionStartPayload(home, rollout, "startup");
  assert.deepEqual(selectEntries(config, "SessionStart", ssStartup, JSON.stringify(ssStartup), codexAdapter, "codex", PLUGIN), []);

  // SessionStart(resume) runs at SessionStart (skips role-rules which only matches startup|clear|compact).
  const ssResume = sessionStartPayload(home, rollout, "resume");
  const resumeEntries = selectEntries(config, "SessionStart", ssResume, JSON.stringify(ssResume), codexAdapter, "codex", PLUGIN);
  assert.deepEqual(
    resumeEntries.map((e) => e.label),
    ["bootstrap.mjs", "session-acct.mjs", "session-note.mjs", "language-note.mjs", "config-links.mjs", "project-state.mjs"],
  );

  // First UserPromptSubmit runs SessionStart(startup) entries (rewritten payload) + UPS own entries deduped by entry+args.
  const row1 = upsPayload(home, rollout, WORKER_BRIEF, TURN_1);
  const firstEntries = selectEntries(config, "UserPromptSubmit", row1, JSON.stringify(row1), codexAdapter, "codex", PLUGIN);
  assert.deepEqual(
    firstEntries.map((e) => [e.label, e.args[1]]),
    [
      ["bootstrap.mjs", "--platform"],
      ["session-acct.mjs", "--platform"],
      ["session-note.mjs", "--platform"],
      ["language-note.mjs", "--platform"],
      ["config-links.mjs", "session-start"],
      ["role-rules.mjs", "--platform"],
      ["project-rules.mjs", "--platform"],
      ["project-state.mjs", "session-start"],
      ["intake.mjs", "--platform"],
      ["pace.mjs", "prompt"],
      ["project-state.mjs", "prompt"],
      ["notes-stop.mjs", "prompt"],
    ],
  );
  // First 9 carry rewritten SessionStart(startup) stdin; last 3 carry original UserPromptSubmit stdin; all target --platform codex.
  for (const e of firstEntries.slice(0, 9)) {
    const p = JSON.parse(e.stdin);
    assert.equal(p.hook_event_name, "SessionStart");
    assert.equal(p.source, "startup");
    assert.equal(e.args[e.args.indexOf("--platform") + 1], "codex");
  }
  for (const e of firstEntries.slice(9)) {
    assert.equal(JSON.parse(e.stdin).hook_event_name, "UserPromptSubmit");
    assert.equal(e.args[e.args.indexOf("--platform") + 1], "codex");
  }

  // Second UserPromptSubmit (rollout now holds UserMessage) runs only the 5 UPS entries.
  write(ROLLOUT_NAME, jsonl(
    { timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } },
    { timestamp: "2026-12-13T11:46:03.500Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "UserMessage", id: "m1", content: [{ type: "text", text: WORKER_BRIEF }] } } },
  ));
  const row2 = upsPayload(home, rollout, FOLLOWUP_PROMPT, TURN_2);
  const secondEntries = selectEntries(config, "UserPromptSubmit", row2, JSON.stringify(row2), codexAdapter, "codex", PLUGIN);
  assert.deepEqual(
    secondEntries.map((e) => e.label),
    ["language-note.mjs", "pace.mjs", "project-state.mjs", "notes-stop.mjs", "intake.mjs"],
  );

  // Tool event matching after translation: PreToolUse(apply_patch) matches notes-context + unmatched intake; PreToolUse(delegate_task) matches dispatch-log + intake; PreToolUse(Bash) matches intake only.
  const prePatch = toolPayload("PreToolUse", home, rollout, "apply_patch");
  assert.deepEqual(selectEntries(config, "PreToolUse", prePatch, JSON.stringify(prePatch), codexAdapter, "codex", PLUGIN).map((e) => e.label), ["notes-context.mjs", "intake.mjs"]);
  const preDelegate = toolPayload("PreToolUse", home, rollout, "mcp__t3_code_direct__delegate_task");
  assert.deepEqual(selectEntries(config, "PreToolUse", preDelegate, JSON.stringify(preDelegate), codexAdapter, "codex", PLUGIN).map((e) => e.label), ["dispatch-log.mjs", "intake.mjs"]);
  const preBash = toolPayload("PreToolUse", home, rollout, "Bash");
  assert.deepEqual(selectEntries(config, "PreToolUse", preBash, JSON.stringify(preBash), codexAdapter, "codex", PLUGIN).map((e) => e.label), ["intake.mjs"]);

  // PostToolUse(mcp__t3_code_direct__delegate_task) matches pace + dispatch-log; PostToolUse(Bash) matches pace + notes-context; PostToolUse(Read) matches pace only (no Codex tool named Read).
  const postDelegate = toolPayload("PostToolUse", home, rollout, "mcp__t3_code_direct__delegate_task");
  assert.deepEqual(selectEntries(config, "PostToolUse", postDelegate, JSON.stringify(postDelegate), codexAdapter, "codex", PLUGIN).map((e) => e.label), ["pace.mjs", "dispatch-log.mjs"]);
  const postBash = toolPayload("PostToolUse", home, rollout, "Bash");
  assert.deepEqual(selectEntries(config, "PostToolUse", postBash, JSON.stringify(postBash), codexAdapter, "codex", PLUGIN).map((e) => e.label), ["pace.mjs", "notes-context.mjs"]);
  const postRead = toolPayload("PostToolUse", home, rollout, "Read");
  assert.deepEqual(selectEntries(config, "PostToolUse", postRead, JSON.stringify(postRead), codexAdapter, "codex", PLUGIN).map((e) => e.label), ["pace.mjs"]);
}));

// Launcher + root pointer in the temp state dir; Codex imported (setup.json platforms.codex) and a worker rule file, so role-rules emits the worker's rules.
function installCodexLauncher(home, state) {
  fs.mkdirSync(state, { recursive: true });
  const launcher = path.join(state, "launch.mjs");
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), launcher);
  fs.writeFileSync(path.join(state, "root"), PLUGIN + "\n");
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify(currentRecord(home)));
  fs.writeFileSync(path.join(state, "setup.json"), JSON.stringify({ choice: "import", installed: ["shared/roles", "worker/worker"], keep: ["shared/roles", "worker/worker"], rules_sha: rulesSha(PLUGIN), platforms: { codex: { choice: "import" } } }));
  fs.mkdirSync(path.join(state, "rules", "shared"), { recursive: true });
  fs.mkdirSync(path.join(state, "rules", "worker"), { recursive: true });
  fs.writeFileSync(path.join(state, "rules", "worker", "worker.md"), "# Worker\nSynthetic worker rule text.\n");
  return launcher;
}

test("end-to-end launch.mjs hook UserPromptSubmit --platform codex: worker rules and the default cap row on row 1, absent on row 2", () => withHome(({ home, state, run, write }) => {
  const launcher = installCodexLauncher(home, state);
  // Row 1: first prompt (no UserMessage in rollout yet).
  const rollout = write(ROLLOUT_NAME, jsonl(
    { timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } },
    { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } },
  ));

  // SessionStart(startup) via launcher produces no output (deferred).
  const ss = run(launcher, ["hook", "SessionStart", "--platform", "codex"], {
    input: sessionStartPayload(home, rollout, "startup"),
    cwd: home,
    platform: null,
  });
  assert.equal(ss.rc, 0, ss.err);
  assert.equal(ss.out, "");

  // Row 1 UserPromptSubmit via launcher prints one JSON object: role-rules worker rules, session-note worker note with the default cap row (no Claude family for gpt-6-luna).
  const r1 = run(launcher, ["hook", "UserPromptSubmit", "--platform", "codex"], {
    input: upsPayload(home, rollout, WORKER_BRIEF, TURN_1),
    cwd: home,
    platform: null,
  });
  assert.equal(r1.rc, 0, r1.err);
  const out1 = JSON.parse(r1.out);
  assert.equal(out1.hookSpecificOutput?.hookEventName, "UserPromptSubmit");
  const ctx1 = out1.hookSpecificOutput?.additionalContext ?? "";
  assert.match(ctx1, /\[hook:role-rules -> Worker; not from the Manager\]/);
  assert.match(ctx1, /Synthetic worker rule text\./);
  assert.match(ctx1, /Follow your brief: role, scope, paths and definition of done/);
  assert.match(ctx1, /Context cap, soft \(rules section Worker\) \(no Claude family for this model: the default row\)/);
  assert.doesNotMatch(ctx1, /model not known here/);
  assert.doesNotMatch(ctx1, /Plugin root for/);

  // Row 2: rollout now holds row 1's UserMessage; follow-up prompt has no Role: line -> worker rules absent.
  write(ROLLOUT_NAME, jsonl(
    { timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } },
    { timestamp: "2026-12-13T11:46:03.500Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "UserMessage", id: "m1", content: [{ type: "text", text: WORKER_BRIEF }] } } },
  ));
  const r2 = run(launcher, ["hook", "UserPromptSubmit", "--platform", "codex"], {
    input: upsPayload(home, rollout, FOLLOWUP_PROMPT, TURN_2),
    cwd: home,
    platform: null,
  });
  assert.equal(r2.rc, 0, r2.err);
  assert.doesNotMatch(r2.out, /\[hook:role-rules/);
  assert.doesNotMatch(r2.out, /Synthetic worker rule text\./);
}));

test("end-to-end launch.mjs hook UserPromptSubmit --platform codex: a PM's first prompt gets the plugin root for CLAUDE_PLUGIN_ROOT text, no worker note; no import -> no role-rules", () => withHome(({ home, state, run, write }) => {
  const launcher = installCodexLauncher(home, state);
  const rollout = write(ROLLOUT_NAME, jsonl(
    { timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } },
    { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } },
  ));
  const pm = run(launcher, ["hook", "UserPromptSubmit", "--platform", "codex"], { input: upsPayload(home, rollout, `${SENDER}Plan the release.`, TURN_1), cwd: home, platform: null });
  assert.equal(pm.rc, 0, pm.err);
  const ctx = JSON.parse(pm.out).hookSpecificOutput?.additionalContext ?? "";
  assert.match(ctx, /Plugin root for "\$\{CLAUDE_PLUGIN_ROOT\}" in skill and reference text \(codex does not expand it\): /);
  assert.doesNotMatch(ctx, /Follow your brief/);

  // Declined on Codex (setup.json platforms.codex skip): role-rules silent; the PM's plugin root line still names the root.
  write(path.join(".agent-pm-kit", "setup.json"), { choice: "import", installed: [], keep: [], rules_sha: rulesSha(PLUGIN), platforms: { codex: { choice: "skip" } } });
  const skipped = run(launcher, ["hook", "UserPromptSubmit", "--platform", "codex"], { input: upsPayload(home, rollout, `${SENDER}Plan the release.`, TURN_1), cwd: home, platform: null });
  assert.equal(skipped.rc, 0, skipped.err);
  assert.doesNotMatch(skipped.out, /\[hook:role-rules/);
}));

// Every shipped rule text (core + all modules) installed: the largest PM rules note.
function installAllRules(state) {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN, "rules", "modules.json"), "utf8"));
  const installed = [];
  const put = (audience, source, name) => {
    fs.mkdirSync(path.join(state, "rules", audience), { recursive: true });
    fs.copyFileSync(source, path.join(state, "rules", audience, `${name}.md`));
    installed.push(`${audience}/${name}`);
  };
  for (const audience of ["shared", "pm", "worker"]) {
    for (const f of fs.readdirSync(path.join(PLUGIN, "rules", audience))) put(audience, path.join(PLUGIN, "rules", audience, f), f.slice(0, -3));
  }
  const modules = Object.keys(manifest);
  for (const name of modules) put({ all: "shared", pm: "pm", workers: "worker" }[manifest[name].binds], path.join(PLUGIN, "rules", "modules", `${name}.md`), name);
  fs.writeFileSync(path.join(state, "setup.json"), JSON.stringify({ choice: "import", modules, installed, keep: installed, rules_sha: rulesSha(PLUGIN, modules), platforms: { codex: { choice: "import" } } }));
}

test("end-to-end launch.mjs hook --platform codex: the largest PM start note (every rule module, a CJK ledger past docs_state's cap) stays under the additionalContextLimit setup writes", () => withHome(({ home, state, run, exec, write }) => {
  const launcher = installCodexLauncher(home, state);
  installAllRules(state);
  const proj = path.join(home, "proj");
  const reqs = Array.from({ length: 150 }, (_, i) => ({ t: "req", id: `req:${i + 1}`, ts: "2026-12-13T11:00:00.000Z", session: "aaaaaaaa", text: "合成的未完成需求說明文字".repeat(8) }));
  write(path.join("proj", "docs", ".agent", ".project-docs"), "layout: off\n");
  write(path.join("proj", "docs", ".agent", ".ledger.jsonl"), jsonl({ t: "optin", ts: "2026-12-13T10:00:00.000Z" }, ...reqs));
  write(path.join(".codex", "config.toml"), "");
  const setup = exec("uv", ["run", "--quiet", path.join(PLUGIN, "tools", "setup.py"), "hooks", "--platform", "codex"], { extraEnv: { CODEX_HOME: path.join(home, ".codex") }, cwd: home });
  assert.equal(setup.rc, 0, setup.err);
  const groups = JSON.parse(fs.readFileSync(path.join(home, ".codex", "hooks.json"), "utf8")).hooks;
  const limit = groups.UserPromptSubmit[0].hooks[0].additionalContextLimit;
  assert.equal(groups.SessionStart[0].hooks[0].additionalContextLimit, limit); // resume / clear / compact start notes

  const rollout = write(ROLLOUT_NAME, jsonl(
    { timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } },
    { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } },
  ));
  const r = run(launcher, ["hook", "UserPromptSubmit", "--platform", "codex"], { input: upsPayload(proj, rollout, `${SENDER}Plan the release.`, TURN_1), cwd: proj, platform: null });
  assert.equal(r.rc, 0, r.err);
  const ctx = JSON.parse(r.out).hookSpecificOutput?.additionalContext ?? "";
  assert.match(ctx, /\[hook:role-rules -> PM;/);
  assert.match(ctx, /\(\+\d+: docs_state\.py show --filter /); // the ledger block is at its cap
  const tokens = Math.ceil(Buffer.byteLength(ctx, "utf8") / 4); // Codex's own estimate (codex-rs approx_token_count)
  assert.ok(tokens > 2500, `${tokens} tokens: the fixture no longer passes Codex's default limit`);
  assert.ok(tokens <= limit, `start note ${tokens} tokens > additionalContextLimit ${limit}`);
}));

test("runEntry enforces per-entry timeout and logs failing children without throwing", async () => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-")));
  const state = path.join(home, ".agent-pm-kit");
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    const slow = path.join(home, "slow.mjs");
    const fail = path.join(home, "fail.mjs");
    const ok = path.join(home, "ok.mjs");
    fs.writeFileSync(slow, "setTimeout(() => { process.stdout.write('late'); }, 10000);\n");
    fs.writeFileSync(fail, "process.exit(2);\n");
    fs.writeFileSync(ok, "process.stdout.write('ok-out');\n");

    const [slowOut, failOut, okOut] = await Promise.all([
      runEntry({ key: "slow", label: "slow.mjs", command: process.execPath, args: [slow], stdin: "{}", timeoutMs: 150 }),
      runEntry({ key: "fail", label: "fail.mjs", command: process.execPath, args: [fail], stdin: "{}", timeoutMs: 5000 }),
      runEntry({ key: "ok", label: "ok.mjs", command: process.execPath, args: [ok], stdin: "{}", timeoutMs: 5000 }),
    ]);

    assert.equal(slowOut, "");
    assert.equal(failOut, "");
    assert.equal(okOut, "ok-out");

    const errs = rows(path.join(state, "hook-errors.log"));
    assert.equal(errs.length, 2);
    assert.ok(errs.some((r) => /slow\.mjs timed out/.test(r.msg)));
    assert.ok(errs.some((r) => /fail\.mjs exited 2/.test(r.msg)));
  } finally {
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("hooks/run.mjs logs one hook error and exits 0 on invalid event, non-dispatched platform, or bad JSON", () => {
  for (const [args, input, pattern] of [
    [["--platform", "codex"], "{}", /missing hook event/],
    [["BogusEvent", "--platform", "codex"], "{}", /unknown hook event/],
    [["BogusEvent", "--platform", "antigravity"], "{}", /unknown hook event/],
    [["UserPromptSubmit", "--platform", "claude"], "{}", /does not use the hook dispatcher/],
    [["UserPromptSubmit", "--platform", "codex"], "{bad", /JSON/i],
  ]) {
    withHome(({ home, state, run }) => {
      const r = run(hook("run.mjs"), args, { input, cwd: home, platform: null });
      assert.equal(r.rc, 0, r.err);
      assert.equal(r.out, "");
      const errs = rows(path.join(state, "hook-errors.log"));
      assert.equal(errs.length, 1);
      assert.match(errs[0].msg, pattern);
    });
  }
});

const AGY_CONV = "44444444-4444-4444-8444-444444444444";
const agyT3Wrap = (inner) => `<t3_code_instructions>\nSynthetic instructions.\n</t3_code_instructions>\n\n<user_request>\n${inner}\n</user_request><runtime_info>Synthetic runtime.</runtime_info><workspace_folders>\n- /synthetic\n</workspace_folders>`;
const AGY_WORKER_BRIEF = agyT3Wrap(WORKER_BRIEF);

function installAgyLauncher(home, state, pluginDir = PLUGIN) {
  fs.mkdirSync(state, { recursive: true });
  const launcher = path.join(state, "launch.mjs");
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), launcher);
  fs.writeFileSync(path.join(state, "root"), pluginDir + "\n");
  fs.writeFileSync(path.join(state, "migrations.json"), JSON.stringify(currentRecord(home)));
  fs.writeFileSync(path.join(state, "setup.json"), JSON.stringify({ choice: "import", installed: ["shared/roles", "worker/worker"], keep: ["shared/roles", "worker/worker"], rules_sha: rulesSha(PLUGIN), platforms: { antigravity: { choice: "import" } } }));
  fs.mkdirSync(path.join(state, "rules", "shared"), { recursive: true });
  fs.mkdirSync(path.join(state, "rules", "worker"), { recursive: true });
  fs.writeFileSync(path.join(state, "rules", "worker", "worker.md"), "# Worker\nSynthetic worker rule text.\n");
  return launcher;
}

test("Antigravity selectEntries and platformEntries map PreInvocation and relocate edit group to PostToolUse", () => withHome(({ home, write }) => {
  const config = loadHooksConfig(PLUGIN);
  const tp = write(`brain/${AGY_CONV}/.system_generated/logs/transcript_full.jsonl`, jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${AGY_WORKER_BRIEF}\n</USER_REQUEST>` }));
  const base = { conversationId: AGY_CONV, rootConversationId: AGY_CONV, cwd: home, transcriptPath: tp, lastUserInput: AGY_WORKER_BRIEF, modelName: "gemini-4-neon-low" };

  // PreInvocation: invocationNum 0 runs UPS entries; invocationNum 1 and PostInvocation run nothing.
  const pi0 = { ...base, hookEventName: "PreInvocation", invocationNum: 0 };
  assert.deepEqual(
    selectEntries(config, "PreInvocation", pi0, JSON.stringify(pi0), antigravityAdapter, "antigravity", PLUGIN).map((e) => e.label),
    ["language-note.mjs", "pace.mjs", "project-state.mjs", "notes-stop.mjs", "intake.mjs"],
  );
  const pi1 = { ...base, hookEventName: "PreInvocation", invocationNum: 1 };
  assert.deepEqual(selectEntries(config, "PreInvocation", pi1, JSON.stringify(pi1), antigravityAdapter, "antigravity", PLUGIN), []);
  const postInv = { ...base, hookEventName: "PostInvocation", invocationNum: 0 };
  assert.deepEqual(selectEntries(config, "PostInvocation", postInv, JSON.stringify(postInv), antigravityAdapter, "antigravity", PLUGIN), []);

  // Edit group relocated from PreToolUse to PostToolUse; unmatched intake stays in PreToolUse (fast no-op on non-Claude).
  const preEdit = { ...base, hookEventName: "PreToolUse", toolCall: { id: "c1", name: "edit_file", args: { Path: path.join(home, "a.ts") } } };
  assert.deepEqual(selectEntries(config, "PreToolUse", preEdit, JSON.stringify(preEdit), antigravityAdapter, "antigravity", PLUGIN).map((e) => e.label), ["intake.mjs"]);
  const preDispatch = { ...base, hookEventName: "PreToolUse", toolCall: { id: "c2", name: "mcp_t3-code_delegate_task", args: {} } };
  assert.deepEqual(selectEntries(config, "PreToolUse", preDispatch, JSON.stringify(preDispatch), antigravityAdapter, "antigravity", PLUGIN).map((e) => e.label), ["dispatch-log.mjs", "intake.mjs"]);

  const postEdit = { ...base, hookEventName: "PostToolUse", result: "Edited file.", toolCall: { id: "c3", name: "edit_file", args: { Path: path.join(home, "a.ts") } } };
  assert.deepEqual(selectEntries(config, "PostToolUse", postEdit, JSON.stringify(postEdit), antigravityAdapter, "antigravity", PLUGIN).map((e) => e.label), ["pace.mjs", "notes-context.mjs"]);
  const postWrite = { ...base, hookEventName: "PostToolUse", result: "Created file.", toolCall: { id: "c4", name: "write_file", args: { Path: path.join(home, "b.ts") } } };
  assert.deepEqual(selectEntries(config, "PostToolUse", postWrite, JSON.stringify(postWrite), antigravityAdapter, "antigravity", PLUGIN).map((e) => e.label), ["pace.mjs", "notes-context.mjs"]);
  const postRead = { ...base, hookEventName: "PostToolUse", result: "contents", toolCall: { id: "c5", name: "read_file", args: { Path: path.join(home, "a.ts") } } };
  assert.deepEqual(selectEntries(config, "PostToolUse", postRead, JSON.stringify(postRead), antigravityAdapter, "antigravity", PLUGIN).map((e) => e.label), ["pace.mjs", "notes-context.mjs"]);

  const entries = platformEntries(config, "antigravity");
  assert.deepEqual(entries.PreToolUse.map((h) => path.basename(h.args[0])), ["dispatch-log.mjs", "intake.mjs"]);
  assert.deepEqual(entries.PostToolUse.map((h) => path.basename(h.args[0])), ["pace.mjs", "notes-context.mjs", "dispatch-log.mjs", "notes-context.mjs"]);
  assert.ok(agyTools.edit.includes("edit_file") && agyTools.edit.includes("write_file"));
}));

test("end-to-end launch.mjs hook --platform antigravity: SessionStart worker rules, PreInvocation(1) empty, and single-hook PostToolUse preserves original result", () => withHome(({ home, state, run, write }) => {
  const launcher = installAgyLauncher(home, state);
  const tp = write(`brain/${AGY_CONV}/.system_generated/logs/transcript_full.jsonl`, jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${AGY_WORKER_BRIEF}\n</USER_REQUEST>` }));
  const base = { conversationId: AGY_CONV, rootConversationId: AGY_CONV, cwd: home, transcriptPath: tp, lastUserInput: AGY_WORKER_BRIEF, modelName: "gemini-4-neon-low" };

  // SessionStart on a worker row -> one injectSteps object containing worker rules.
  const ss = run(launcher, ["hook", "SessionStart", "--platform", "antigravity"], {
    input: { ...base, hookEventName: "SessionStart" },
    cwd: home,
    platform: null,
  });
  assert.equal(ss.rc, 0, ss.err);
  const ssOut = JSON.parse(ss.out);
  assert.ok(Array.isArray(ssOut.injectSteps) && ssOut.injectSteps.length >= 1);
  const sysText = ssOut.injectSteps.map((s) => s.systemMessage?.systemMessage ?? "").join("\n");
  assert.match(sysText, /\[hook:role-rules -> Worker; not from the Manager\]/);
  assert.match(sysText, /Synthetic worker rule text\./);

  // PreInvocation invocationNum 1 -> empty stdout, no hook errors.
  const pi1 = run(launcher, ["hook", "PreInvocation", "--platform", "antigravity"], {
    input: { ...base, hookEventName: "PreInvocation", invocationNum: 1 },
    cwd: home,
    platform: null,
  });
  assert.equal(pi1.rc, 0, pi1.err);
  assert.equal(pi1.out, "");
  assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);

  // Single-hook PostToolUse routes through adapter.merge(outputs, event, payload), so overwriteResult = original result + note, never the note alone.
  const fakePlugin = path.join(home, "fake-plugin");
  write("fake-plugin/.claude-plugin/plugin.json", "{}");
  const singleHook = write("fake-plugin/hooks/single-note.mjs", 'process.stdout.write(JSON.stringify({ overwriteResult: "SINGLE-HOOK-NOTE" }));\n');
  write("fake-plugin/hooks/hooks.json", JSON.stringify({
    hooks: {
      PostToolUse: [{ hooks: [{ type: "command", command: "node", args: [singleHook, "--platform", "claude"], timeout: 10 }] }],
    },
  }));
  // Copy hooks/run.mjs (and point fakePlugin's run.mjs to real lib/hook-run.ts) via a thin wrapper so launch.mjs invokes the real dispatcher against fakePlugin's hooks.json.
  write("fake-plugin/hooks/run.mjs", `import { main } from ${JSON.stringify(new URL("../lib/hook-run.ts", import.meta.url).href)};\nimport { platformOf } from ${JSON.stringify(new URL("../lib/platform/index.ts", import.meta.url).href)};\nconst p = platformOf(process.argv);\nawait main(import.meta.url, p, process.argv.slice(2));\n`);
  const fakeLauncher = installAgyLauncher(home, state, fakePlugin);

  const post = run(fakeLauncher, ["hook", "PostToolUse", "--platform", "antigravity"], {
    input: { ...base, hookEventName: "PostToolUse", result: "ORIGINAL-TOOL-OUTPUT", error: "", toolCall: { id: "c1", name: "read_file", args: { Path: path.join(home, "a.ts") } } },
    cwd: home,
    platform: null,
  });
  assert.equal(post.rc, 0, post.err);
  assert.deepEqual(JSON.parse(post.out), { overwriteResult: "ORIGINAL-TOOL-OUTPUT\n\nSINGLE-HOOK-NOTE" });
}));
