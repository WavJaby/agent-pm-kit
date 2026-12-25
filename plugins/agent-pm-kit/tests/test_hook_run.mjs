// SPDX-License-Identifier: MIT
// Hook dispatcher tests (S2 C2): matcher translation, startup deferral + dedup, parallel run, per-entry timeout, and end-to-end launch.mjs hook route.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PLUGIN, SID, hook, rows, withHome } from "./harness.mjs";
import { HOOKS } from "../lib/hook-handlers.ts";
import { runEntries, selectEntries, translateToolMatcher } from "../lib/hook-run.ts";
import { rulesSha } from "../lib/rules.ts";
import { adapter as antigravityAdapter, tools as agyTools } from "../lib/platform/antigravity.ts";
import { adapter as codexAdapter, tools as codexTools } from "../lib/platform/codex.ts";
import * as claudeAdapter from "../lib/platform/claude.ts";

const claudeTools = claudeAdapter.tools;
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
  assert.deepEqual(translateToolMatcher("Agent|mcp__t3-code__delegate_task|mcp__t3-code__task_cancel|mcp__t3-code__t3_pending_request|mcp__t3-code__t3_thread_send", codexTools, claudeTools), [
    "mcp__t3_code_direct__delegate_task",
    "mcp__t3_code_direct__task_cancel",
    "mcp__t3_code_direct__t3_pending_request",
    "mcp__t3_code_direct__t3_thread_send",
  ]);
});

// The entries of one platform event, as hook-run selects them.
const select = (adapter, event, payload, only) => {
  const raw = JSON.stringify(payload),
    mapped = adapter.eventOf(event, payload);
  return selectEntries(mapped, payload, raw, adapter, only);
};
const names = (entries) => entries.map((e) => e.name);

test("selectEntries defers SessionStart(startup) to first prompt with dedup and keeps non-startup SessionStart", () =>
  withHome(({ home, write }) => {
    const rollout = write(ROLLOUT_NAME, jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } }));

    // SessionStart(startup) is deferred -> [].
    const ssStartup = sessionStartPayload(home, rollout, "startup");
    assert.deepEqual(select(codexAdapter, "SessionStart", ssStartup), []);

    // SessionStart(resume) runs at SessionStart (skips role-rules which only matches startup|clear|compact).
    const ssResume = sessionStartPayload(home, rollout, "resume");
    const resumeEntries = select(codexAdapter, "SessionStart", ssResume);
    assert.deepEqual(names(resumeEntries), ["bootstrap", "session-acct", "session-note", "language-note", "config-links", "project-state"]);

    // First UserPromptSubmit runs SessionStart(startup) entries (rewritten payload) + UPS own entries deduped by entry+args.
    const row1 = upsPayload(home, rollout, WORKER_BRIEF, TURN_1);
    const firstEntries = select(codexAdapter, "UserPromptSubmit", row1);
    assert.deepEqual(
      firstEntries.map((e) => [e.name, ...e.args]),
      [["bootstrap"], ["session-acct"], ["session-note"], ["language-note"], ["config-links", "session-start"], ["role-rules"], ["project-rules"], ["project-state", "session-start"], ["intake"], ["pace", "prompt"], ["project-state", "prompt"], ["dispatch-log", "prompt"], ["notes-stop", "prompt"]],
    );
    // First 9 carry rewritten SessionStart(startup) stdin; last 3 carry original UserPromptSubmit stdin.
    for (const e of firstEntries.slice(0, 9)) {
      const p = JSON.parse(e.stdin);
      assert.equal(p.hook_event_name, "SessionStart");
      assert.equal(p.source, "startup");
    }
    for (const e of firstEntries.slice(9)) {
      assert.equal(JSON.parse(e.stdin).hook_event_name, "UserPromptSubmit");
    }

    // Second UserPromptSubmit (rollout now holds UserMessage) runs only the 5 UPS entries.
    write(
      ROLLOUT_NAME,
      jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.500Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "UserMessage", id: "m1", content: [{ type: "text", text: WORKER_BRIEF }] } } }),
    );
    const row2 = upsPayload(home, rollout, FOLLOWUP_PROMPT, TURN_2);
    const secondEntries = select(codexAdapter, "UserPromptSubmit", row2);
    assert.deepEqual(names(secondEntries), ["language-note", "pace", "project-state", "dispatch-log", "notes-stop", "intake"]);

    // Tool event matching after translation: PreToolUse(apply_patch) matches notes-context; PreToolUse(delegate_task) matches dispatch-log; PreToolUse(Bash) matches nothing.
    const prePatch = toolPayload("PreToolUse", home, rollout, "apply_patch");
    assert.deepEqual(names(select(codexAdapter, "PreToolUse", prePatch)), ["notes-context"]);
    const preDelegate = toolPayload("PreToolUse", home, rollout, "mcp__t3_code_direct__delegate_task");
    assert.deepEqual(names(select(codexAdapter, "PreToolUse", preDelegate)), ["dispatch-log"]);
    const preBash = toolPayload("PreToolUse", home, rollout, "Bash");
    assert.deepEqual(select(codexAdapter, "PreToolUse", preBash), []);

    // PostToolUse(mcp__t3_code_direct__delegate_task) matches pace + dispatch-log; PostToolUse(Bash) matches pace + notes-context; PostToolUse(Read) matches pace only (no Codex tool named Read).
    const postDelegate = toolPayload("PostToolUse", home, rollout, "mcp__t3_code_direct__delegate_task");
    assert.deepEqual(names(select(codexAdapter, "PostToolUse", postDelegate)), ["pace", "dispatch-log"]);
    const postBash = toolPayload("PostToolUse", home, rollout, "Bash");
    assert.deepEqual(names(select(codexAdapter, "PostToolUse", postBash)), ["pace", "notes-context"]);
    const postRead = toolPayload("PostToolUse", home, rollout, "Read");
    assert.deepEqual(names(select(codexAdapter, "PostToolUse", postRead)), ["pace"]);
  }));

// Launcher + root pointer in the temp state dir; Codex imported (setup.json platforms.codex) and a worker rule file, so role-rules emits the worker's rules.
function installCodexLauncher(home, state) {
  fs.mkdirSync(state, { recursive: true });
  const launcher = path.join(state, "launch.mjs");
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), launcher);
  fs.writeFileSync(path.join(state, "root"), PLUGIN + "\n");
  fs.writeFileSync(path.join(state, "setup.json"), JSON.stringify({ choice: "import", installed: ["shared/roles", "worker/worker"], keep: ["shared/roles", "worker/worker"], rules_sha: rulesSha(PLUGIN), platforms: { codex: { choice: "import" } } }));
  fs.mkdirSync(path.join(state, "rules", "shared"), { recursive: true });
  fs.mkdirSync(path.join(state, "rules", "worker"), { recursive: true });
  fs.writeFileSync(path.join(state, "rules", "worker", "worker.md"), "# Worker\nSynthetic worker rule text.\n");
  return launcher;
}

test("end-to-end launch.mjs hook UserPromptSubmit --platform codex: worker rules and the default cap row on row 1, absent on row 2", () =>
  withHome(({ home, state, run, write }) => {
    const launcher = installCodexLauncher(home, state);
    // Row 1: first prompt (no UserMessage in rollout yet).
    const rollout = write(ROLLOUT_NAME, jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } }));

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
    write(
      ROLLOUT_NAME,
      jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.500Z", type: "event_msg", payload: { type: "item_completed", turn_id: TURN_1, item: { type: "UserMessage", id: "m1", content: [{ type: "text", text: WORKER_BRIEF }] } } }),
    );
    const r2 = run(launcher, ["hook", "UserPromptSubmit", "--platform", "codex"], {
      input: upsPayload(home, rollout, FOLLOWUP_PROMPT, TURN_2),
      cwd: home,
      platform: null,
    });
    assert.equal(r2.rc, 0, r2.err);
    assert.doesNotMatch(r2.out, /\[hook:role-rules/);
    assert.doesNotMatch(r2.out, /Synthetic worker rule text\./);
  }));

test("end-to-end launch.mjs hook UserPromptSubmit --platform codex: a PM's first prompt gets the plugin root for CLAUDE_PLUGIN_ROOT text, no worker note; no import -> no role-rules", () =>
  withHome(({ home, state, run, write }) => {
    const launcher = installCodexLauncher(home, state);
    const rollout = write(ROLLOUT_NAME, jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } }));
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

test("end-to-end launch.mjs hook --platform codex: the largest PM start note (every rule module, a CJK ledger past docs_state's cap) stays under the additionalContextLimit setup writes", () =>
  withHome(({ home, state, run, exec, write }) => {
    const launcher = installCodexLauncher(home, state);
    installAllRules(state);
    const proj = path.join(home, "proj");
    const reqs = Array.from({ length: 150 }, (_, i) => ({ t: "req", id: `req:${i + 1}`, ts: "2026-12-13T11:00:00.000Z", session: "aaaaaaaa", text: "合成的未完成需求說明文字".repeat(8) }));
    write(path.join("proj", "docs", ".agent", ".project-docs"), "layout: off\n");
    write(path.join("proj", "docs", ".agent", ".ledger.jsonl"), jsonl({ t: "optin", ts: "2026-12-13T10:00:00.000Z" }, ...reqs));
    write(path.join(".codex", "config.toml"), "");
    const setup = exec(process.execPath, [path.join(PLUGIN, "tools", "setup.mjs"), "hooks", "--platform", "codex"], { extraEnv: { CODEX_HOME: path.join(home, ".codex") }, cwd: home });
    assert.equal(setup.rc, 0, setup.err);
    const groups = JSON.parse(fs.readFileSync(path.join(home, ".codex", "hooks.json"), "utf8")).hooks;
    const limit = groups.UserPromptSubmit[0].hooks[0].additionalContextLimit;
    assert.equal(groups.SessionStart[0].hooks[0].additionalContextLimit, limit); // resume / clear / compact start notes

    const rollout = write(ROLLOUT_NAME, jsonl({ timestamp: "2026-12-13T11:46:01.000Z", type: "session_meta", payload: { id: SID_A } }, { timestamp: "2026-12-13T11:46:03.000Z", type: "turn_context", payload: { turn_id: TURN_1, model: "gpt-6-luna" } }));
    const r = run(launcher, ["hook", "UserPromptSubmit", "--platform", "codex"], { input: upsPayload(proj, rollout, `${SENDER}Plan the release.`, TURN_1), cwd: proj, platform: null });
    assert.equal(r.rc, 0, r.err);
    const ctx = JSON.parse(r.out).hookSpecificOutput?.additionalContext ?? "";
    assert.match(ctx, /\[hook:role-rules -> PM;/);
    assert.match(ctx, /\(\+\d+: docs_state\.mjs show --filter /); // the ledger block is at its cap
    const tokens = Math.ceil(Buffer.byteLength(ctx, "utf8") / 4); // Codex's own estimate (codex-rs approx_token_count)
    assert.ok(tokens > 2500, `${tokens} tokens: the fixture no longer passes Codex's default limit`);
    assert.ok(tokens <= limit, `start note ${tokens} tokens > additionalContextLimit ${limit}`);
  }));

// Handlers of one event with a fake start: name -> what it does. Timer and join are the real ones.
async function withFakes(platform, event, payload, fakes, limitS = 5) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hooks-")));
  const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  try {
    const entries = Object.keys(fakes).map((name) => ({ name, args: [], timeoutS: limitS, stdin: "{}" }));
    const r = await runEntries(entries, platform, { event, payload }, async (e) => fakes[e.name]());
    const log = path.join(home, ".agent-pm-kit", "hook-errors.log");
    return { ...r, errors: fs.existsSync(log) ? rows(log).map((x) => x.msg) : [] };
  } finally {
    for (const [k, v] of Object.entries(prev))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(home, { recursive: true, force: true });
  }
}
const context = (event, additionalContext) => JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } });

test("a throwing and a hanging handler each cost their own output and one hook-errors row; the join keeps entry order, not finish order", async () => {
  const r = await withFakes(
    "claude",
    "UserPromptSubmit",
    {},
    {
      "language-note": () => new Promise((ok) => setTimeout(ok, 50, context("UserPromptSubmit", "first"))),
      pace: () => {
        throw new Error("broken");
      },
      "dispatch-log": () => new Promise(() => {}),
      intake: () => context("UserPromptSubmit", "last"),
    },
    0.3,
  );
  assert.deepEqual(JSON.parse(r.out), { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "first\n\nlast" } });
  assert.deepEqual(r.errors.sort(), ["dispatch-log: timed out after 0.3s", "pace: broken"]);
});

test("the join keeps a deny beside another handler's context, and both reasons of two blocks, on every platform", async () => {
  for (const platform of ["claude", "codex"]) {
    const deny = await withFakes(
      platform,
      "PreToolUse",
      {},
      {
        "dispatch-log": () => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "busy" } }),
        "notes-context": () => context("PreToolUse", "note"),
      },
    );
    assert.deepEqual(JSON.parse(deny.out).hookSpecificOutput, { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "busy", additionalContext: "note" }, platform);
    const block = await withFakes(platform, "Stop", {}, { "notes-stop": () => '{"decision":"block","reason":"one"}', "last-stop": () => "", "lang-check": () => '{"decision":"block","reason":"two"}' });
    assert.deepEqual(JSON.parse(block.out), { decision: "block", reason: "one\n\ntwo" }, platform);
  }
  const agy = await withFakes("antigravity", "Stop", {}, { "notes-stop": () => '{"decision":"continue","reason":"one"}', "lang-check": () => '{"decision":"continue","reason":"two"}' });
  assert.deepEqual(JSON.parse(agy.out), { decision: "continue", reason: "one\n\ntwo" });
  const denied = await withFakes("antigravity", "PreToolUse", {}, { "dispatch-log": () => '{"decision":"deny","reason":"busy"}', pace: () => "" });
  assert.deepEqual(JSON.parse(denied.out), { decision: "deny", reason: "busy" });
});

test("a handler's delivered step runs only when the caller has written the output", async () => {
  let marked = 0;
  const r = await withFakes(
    "claude",
    "SessionStart",
    {},
    {
      bootstrap: () => ({
        out: context("SessionStart", "notice"),
        delivered: () => {
          marked += 1;
        },
      }),
    },
  );
  assert.equal(marked, 0);
  r.delivered();
  assert.equal(marked, 1);
});

test("a handler that blocks its thread is ended at its limit in a real worker", async () => {
  const { runInWorker } = await import("../lib/run-tool-core.ts");
  const t = performance.now();
  const r = await runInWorker("lib/lockfile.ts", "pause", [60_000], 500); // pause = Atomics.wait: no timer of its own thread could fire
  assert.equal(r.ok, false);
  assert.equal(r.failure, "timeout");
  assert.ok(performance.now() - t < 60_000);
});

test("one node process per event: hooks.json starts run.mjs once, with a second process only for an entry whose own text fills Claude Code's limit; the launcher adds none", () =>
  withHome(({ home, state, run, write }) => {
    const preload = write("count.cjs", 'if (require("node:worker_threads").isMainThread) require("node:fs").appendFileSync(process.env.COUNT_FILE, "x\\n");\n');
    const count = path.join(home, "count.log");
    const extraEnv = { COUNT_FILE: count, NODE_OPTIONS: `--require "${preload.replaceAll("\\", "/")}"` };
    const started = (fn) => {
      fs.writeFileSync(count, "");
      const r = fn();
      assert.equal(r.rc, 0, r.err);
      return fs.readFileSync(count, "utf8").split("\n").filter(Boolean).length;
    };
    const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
    const payload = (event) => ({ session_id: SID_A, transcript_path: path.join(home, "t.jsonl"), cwd: home, hook_event_name: event, prompt: "hi", source: "resume", tool_name: "Edit", tool_input: { file_path: path.join(home, "a.py") }, last_assistant_message: "ok" });
    for (const event of ["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"]) {
      assert.equal(hooks[event].flatMap((g) => g.hooks).length, 1, event);
      assert.equal(
        started(() => run(hook("run.mjs"), [event], { input: payload(event), cwd: home, extraEnv })),
        1,
        event,
      );
    }
    const launcher = installCodexLauncher(home, state);
    assert.equal(
      started(() => run(launcher, ["hook", "Stop", "--platform", "codex"], { input: payload("Stop"), cwd: home, platform: null, extraEnv })),
      1,
      "codex launcher",
    );
  }));

test("hooks.json agrees with HOOKS: every entry runs exactly once on Claude Code, under a limit above its handlers', and tool matchers cover the same tools", () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(PLUGIN, "hooks", "hooks.json"), "utf8"));
  const MARGIN_S = 10; // node and the dispatcher start inside the outer limit
  for (const [event, groups] of Object.entries(HOOKS)) {
    const all = groups.flatMap((g) => g.hooks),
      starts = hooks[event].flatMap((g) => g.hooks.map((x) => ({ matcher: g.matcher, only: x.args[2] === "--platform" ? undefined : x.args[2], args: x.args, timeout: x.timeout })));
    const covered = starts.flatMap((x) => {
      assert.deepEqual(x.args.slice(0, 2), ["${CLAUDE_PLUGIN_ROOT}/hooks/run.mjs", event]);
      const mine = all.filter((e) => (x.only === undefined ? !e.alone : e.name === x.only));
      assert.equal(x.timeout, Math.max(...mine.map((e) => e.timeoutS)) + MARGIN_S, `${event} ${x.only}`);
      if (x.only) assert.equal(x.matcher, groups.find((g) => g.hooks.some((e) => e.name === x.only)).matcher);
      return mine;
    });
    assert.deepEqual(covered.map((e) => e.name).sort(), all.map((e) => e.name).sort(), event);
    const tools = groups.every((g) => g.matcher) && event !== "SessionStart" ? [...new Set(groups.flatMap((g) => g.matcher.split("|")))].sort() : undefined;
    if (!starts[0].only && starts.length === 1) assert.deepEqual(starts[0].matcher?.split("|").sort(), tools, event);
  }
});

test("Claude Code: an entry marked alone runs only when named, the rest only when none is", () => {
  const payload = { hook_event_name: "SessionStart", source: "startup", session_id: SID_A, cwd: "." };
  assert.deepEqual(names(select(claudeAdapter, "SessionStart", payload)), ["bootstrap", "session-acct", "session-note", "language-note", "config-links", "project-rules", "intake"]);
  assert.deepEqual(names(select(claudeAdapter, "SessionStart", payload, "role-rules")), ["role-rules"]);
  assert.deepEqual(names(select(claudeAdapter, "SessionStart", { ...payload, source: "resume" }, "role-rules")), []);
  assert.deepEqual(names(select(claudeAdapter, "SubagentStart", { hook_event_name: "SubagentStart", agent_type: "agent-pm-kit:tester" }, "intake")), ["intake"]);
});

test("hooks/run.mjs logs one hook error and exits 0 on invalid event, non-dispatched platform, or bad JSON", () => {
  for (const [args, input, pattern] of [
    [["--platform", "codex"], "{}", /missing hook event/],
    [["BogusEvent", "--platform", "codex"], "{}", /unknown hook event/],
    [["BogusEvent", "--platform", "antigravity"], "{}", /unknown hook event/],
    [["BogusEvent", "--platform", "claude"], "{}", /unknown hook event/],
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
  fs.writeFileSync(path.join(state, "setup.json"), JSON.stringify({ choice: "import", installed: ["shared/roles", "worker/worker"], keep: ["shared/roles", "worker/worker"], rules_sha: rulesSha(PLUGIN), platforms: { antigravity: { choice: "import" } } }));
  fs.mkdirSync(path.join(state, "rules", "shared"), { recursive: true });
  fs.mkdirSync(path.join(state, "rules", "worker"), { recursive: true });
  fs.writeFileSync(path.join(state, "rules", "worker", "worker.md"), "# Worker\nSynthetic worker rule text.\n");
  return launcher;
}

test("Antigravity selectEntries maps PreInvocation and relocates the edit group to PostToolUse", () =>
  withHome(({ home, write }) => {
    const tp = write(`brain/${AGY_CONV}/.system_generated/logs/transcript_full.jsonl`, jsonl({ step_index: 0, type: "USER_INPUT", content: `<USER_REQUEST>\n${AGY_WORKER_BRIEF}\n</USER_REQUEST>` }));
    const base = { conversationId: AGY_CONV, rootConversationId: AGY_CONV, cwd: home, transcriptPath: tp, lastUserInput: AGY_WORKER_BRIEF, modelName: "gemini-4-neon-low" };

    // PreInvocation: invocationNum 0 runs UPS entries; invocationNum 1 and PostInvocation run nothing.
    const pi0 = { ...base, hookEventName: "PreInvocation", invocationNum: 0 };
    assert.deepEqual(names(select(antigravityAdapter, "PreInvocation", pi0)), ["language-note", "pace", "project-state", "dispatch-log", "notes-stop", "intake"]);
    const pi1 = { ...base, hookEventName: "PreInvocation", invocationNum: 1 };
    assert.deepEqual(select(antigravityAdapter, "PreInvocation", pi1), []);
    const postInv = { ...base, hookEventName: "PostInvocation", invocationNum: 0 };
    assert.deepEqual(select(antigravityAdapter, "PostInvocation", postInv), []);

    // Edit group relocated from PreToolUse to PostToolUse.
    const preEdit = { ...base, hookEventName: "PreToolUse", toolCall: { id: "c1", name: "edit_file", args: { Path: path.join(home, "a.ts") } } };
    assert.deepEqual(select(antigravityAdapter, "PreToolUse", preEdit), []);
    const preDispatch = { ...base, hookEventName: "PreToolUse", toolCall: { id: "c2", name: "mcp_t3-code_delegate_task", args: {} } };
    assert.deepEqual(names(select(antigravityAdapter, "PreToolUse", preDispatch)), ["dispatch-log"]);

    const postEdit = { ...base, hookEventName: "PostToolUse", result: "Edited file.", toolCall: { id: "c3", name: "edit_file", args: { Path: path.join(home, "a.ts") } } };
    assert.deepEqual(names(select(antigravityAdapter, "PostToolUse", postEdit)), ["pace", "state-note", "notes-context"]);
    const postWrite = { ...base, hookEventName: "PostToolUse", result: "Created file.", toolCall: { id: "c4", name: "write_file", args: { Path: path.join(home, "b.ts") } } };
    assert.deepEqual(names(select(antigravityAdapter, "PostToolUse", postWrite)), ["pace", "state-note", "notes-context"]);
    const postRead = { ...base, hookEventName: "PostToolUse", result: "contents", toolCall: { id: "c5", name: "read_file", args: { Path: path.join(home, "a.ts") } } };
    assert.deepEqual(names(select(antigravityAdapter, "PostToolUse", postRead)), ["pace", "notes-context"]);

    assert.ok(agyTools.edit.includes("edit_file") && agyTools.edit.includes("write_file"));
  }));

test("end-to-end launch.mjs hook --platform antigravity: SessionStart worker rules, PreInvocation(1) empty", () =>
  withHome(({ home, state, run, write }) => {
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
  }));

test("Antigravity PostToolUse: one handler's note follows the original tool result, never replaces it", async () => {
  const r = await withFakes("antigravity", "PostToolUse", { result: "ORIGINAL-TOOL-OUTPUT" }, { pace: () => JSON.stringify({ overwriteResult: "NOTE" }) });
  assert.deepEqual(JSON.parse(r.out), { overwriteResult: "ORIGINAL-TOOL-OUTPUT\n\nNOTE" });
});
