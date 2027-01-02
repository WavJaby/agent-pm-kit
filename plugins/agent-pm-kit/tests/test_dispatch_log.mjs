// SPDX-License-Identifier: MIT
// lib/dispatch-log.ts (ledger dispatch / report rows) and the lib/platform/claude-transcript.ts readers it uses (inputRecords, completions), on the recorded P0 fixtures in fixtures/dispatch/.
// The fixtures cut long text ("...[N chars cut]"): where a field the parser needs sits in the cut part (status, title), the test restores it with a literal tail.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { completions, inputRecords } from "../lib/platform/claude-transcript.ts";
import { answerOf, cancelRows, consultBy, consultRows, lookupCall, modelReminder, roleKindReminder, stopRows } from "../lib/dispatch-log.ts";
import { canonPath } from "../lib/paths.ts";
import { hookRow } from "../lib/routing/log.ts";
import { isBillingError } from "../lib/platform/index.ts";
import { claudeEvent, hook, lib, rows, withHome } from "./harness.mjs";
import { tool } from "./tool.mjs";

const FIX = fileURLToPath(new URL("./fixtures/dispatch/", import.meta.url));
const payload = (n) => JSON.parse(fs.readFileSync(path.join(FIX, n), "utf8")).payload;
const records = (n) =>
  fs
    .readFileSync(path.join(FIX, n), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
const restore = (text, tail) => text.replace(/\.\.\.\[\d+ chars cut\]$/, tail);
const NOTIFIED = "\n</output-file>\n<status>completed</status>\n</task-notification>"; // what the cut part of a task-notification held (P0 Items 3b)
const TASK_ID = "node:delegated-task:command%3Amcp%3Ae8c2a3b2-8a72-490d-a77e-20360cb78050%3Adelegate-task%3A4ec3e421-fe77-4aa6-89f9-f96bfce9dee5";
const THREAD_ID = TASK_ID.replace("node:", "thread:");
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

test("headless record shares dispatch rows and enforces the event lifecycle", () =>
  withHome((h) => {
    const p = project(h);
    const script = h.write(
      "record-test.mjs",
      `
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { record, postToolRows } from ${JSON.stringify(pathToFileURL(lib("dispatch-log.ts")).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
import fs from "node:fs";
process.chdir(${JSON.stringify(p.proj)});
const ts = "2026-12-11T00:00:00.000Z";
const brief = "Role: implementer\\nTask: example\\nNodes: plan/x.md#S1";
const obj = { id: "one", provider: "codex", model: "model", effort: "high", brief, cwd: process.cwd(), session: "s", thread: "thread", worktree: "C:\\\\work\\\\tree" };
assert.equal(fs.existsSync(${JSON.stringify(p.file)}), false);
assert.equal(await record("dispatch", obj, ts), "");
const rows = () => fs.readFileSync(${JSON.stringify(p.file)}, "utf8").trim().split("\\n").map(JSON.parse);
const expected = postToolRows(claudeEvent({ session_id: "s", tool_name: "mcp__t3-code__delegate_task", tool_input: { task: brief, target: { model: "model" } }, tool_response: JSON.stringify({ taskId: "one", childThreadId: "thread" }) }), ts)[0];
assert.deepEqual(rows()[0], { ...JSON.parse(JSON.stringify(expected)), tool: "headless", worktrees: [{ path: obj.worktree }] });
await assert.rejects(record("dispatch", obj, ts), /duplicate/);
for (const event of ["report", "cancel", "consult"]) await assert.rejects(record(event, { id: "missing", status: "failed", by: "pm" }, ts), /unknown/);
await record("consult", { id: "one", by: "pm" }, ts);
await record("report", { id: "one", status: "completed" }, ts);
const n = rows().length;
await record("report", { id: "one", status: "failed" }, ts);
await record("cancel", { id: "one" }, ts);
assert.equal(rows().length, n);
await record("dispatch", { ...obj, id: "two", worktree: "/work/tree" }, ts);
await record("cancel", { id: "two" }, ts);
await record("cancel", { id: "two" }, ts);
assert.equal(rows().filter(r => r.id === "two" && r.t === "report").length, 1);
assert.equal(rows().find(r => r.id === "two").worktrees[0].path, "/work/tree");
const routing = ${JSON.stringify(path.join(h.state, "routing", "log.jsonl"))};
assert.equal(fs.existsSync(routing), false);
const invalid = await record("dispatch", { ...obj, id: "bad", brief: "Kind: bounded" }, ts);
assert.match(invalid, /routing row refused:/);
assert.equal(rows().find(r => r.id === "bad").task, null);
for (const [id, provider, model, effort, extra] of [["codex", "codex", "gpt-6.2-sol", "high", {}], ["agy", "antigravity", "gemini-4-neon", "low", {}], ["claude", "claude-code", "claude-sonnet-5-5", "medium", { acct: "200000000002" }]]) {
  assert.equal(await record("dispatch", { ...obj, id, provider, model, effort, ...extra, brief: "Task: " + id + "\\nKind: bounded" }, ts), "");
}
const routed = fs.readFileSync(routing, "utf8").trim().split("\\n").map(JSON.parse);
assert.deepEqual(routed.map(r => [r.id, r.candidate.harness, r.candidate.effort, r.candidate.budget]), [
  ["codex", "codex", "high", "codex"],
  ["agy", "antigravity", "low", "Gemini_Models"],
  ["claude", "claude-code", "medium", "200000000002"],
]);
`,
    );
    const result = h.run(script);
    assert.equal(result.rc, 0, result.err);
  }));

// Project with a corpus (docs/.agent) and a repo; the hook runs from its root. ledger(): rows written so far ([] when none).
function project(h, { corpus = true, name = "proj" } = {}) {
  const proj = path.join(h.home, name);
  fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
  if (corpus) {
    fs.mkdirSync(path.join(proj, "docs", ".agent"), { recursive: true });
    fs.writeFileSync(path.join(proj, "docs", ".agent", ".project-docs"), ""); // the state-store marker (stateOn)
    const plan = path.join(proj, "docs", ".agent", "plan", "x.md");
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    fs.writeFileSync(plan, "---\nkind: plan\n---\n# X\n\n" + ["G3c", "D5", "Q8", "S1", "S2", "V8b", "L11", "A1"].map((id) => `## ${id} Item\n`).join("\n"));
    const scenario = path.join(proj, "docs", ".agent", "plan", "plugin", "scenario-review.md");
    fs.mkdirSync(path.dirname(scenario), { recursive: true });
    fs.writeFileSync(scenario, "---\nkind: plan\n---\n# Scenario review\n\n## P4 Item\n");
  }
  const file = path.join(proj, "docs", ".agent", ".ledger.jsonl");
  return { proj, file, ledger: () => (fs.existsSync(file) ? rows(file) : []), errors: () => (fs.existsSync(path.join(h.state, "hook-errors.log")) ? rows(path.join(h.state, "hook-errors.log")) : []) };
}
const postTool = (h, p, input) => h.run(hook("dispatch-log.mjs"), ["post-tool"], { input: { ...input, cwd: p.proj } });
const stop = (h, p, transcript, extra = {}) => h.run(hook("dispatch-log.mjs"), ["stop"], { input: { session_id: "s1", transcript_path: transcript, cwd: p.proj, hook_event_name: "Stop", stop_hook_active: false, ...extra } });
const noTs = (r) => {
  assert.match(r.ts, ISO);
  const { ts, cost, ...rest } = r;
  return rest;
}; // cost: section "worker cost"

// delegate_task PostToolUse payload recorded live under T3 (P0b item 1b): mode "wait", tool_response a JSON string, workState result_available, summary "ok". result(): the parsed result, to build variants.
const WAITED = "node:delegated-task:command%3Amcp%3A<uuid:f802e5f2>%3Adelegate-task%3A<uuid:6ca55ac5>";
const waitedPayload = (change = (r) => r, input = {}) => {
  const p = payload("payload-post-tool-delegate-task-wait-8.json");
  return { ...p, tool_input: { ...p.tool_input, ...input }, tool_response: JSON.stringify(change(JSON.parse(p.tool_response))) };
};

// delegate_task PostToolUse payload built from the recorded call (tool_input of the assistant record, result of the user record) in the block-array shape of payload-post-tool-mcp-4
function delegatePayload(taskOverride) {
  const [call, result] = records("t3-delegate-task-call.jsonl");
  const input = call.message.content[0].input;
  return {
    ...payload("payload-post-tool-mcp-4.json"),
    tool_name: "mcp__t3-code__delegate_task",
    tool_input: taskOverride === undefined ? input : { ...input, task: taskOverride },
    tool_response: [{ type: "text", text: JSON.stringify(result.mcpMeta.structuredContent) }],
  };
}

test("dispatch-log post-tool: background Agent -> one dispatch row with task, role, nodes, id, model, isolation", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: reviewer\nTask: graph-state\nNodes: plan/x.md#G3c plan/x.md#D5 plan/x.md#Q8\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief, isolation: "worktree" } });
    assert.equal(r.rc, 0);
    assert.equal(r.out, "");
    assert.deepEqual(p.ledger().map(noTs), [{ t: "dispatch", session: "<uuid:3ae3de31>", tool: "Agent", id: "ab2e6441633e15b58", task: "graph-state", role: "reviewer", nodes: ["plan/x.md#G3c", "plan/x.md#D5", "plan/x.md#Q8"], model: "claude-haiku-5-5", isolation: "worktree" }]);
  }));

test("dispatch-log post-tool warns on a Task value with spaces but keeps the dispatch row", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: implementer\nTask: task with spaces\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    assert.equal(r.rc, 0, r.err);
    assert.equal(p.ledger()[0].task, null);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /Task: must be one token/);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log post-tool warns when the first Nodes item is not an id'd section or request and still records it", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: implementer\nTask: graph-check\nNodes: plan/missing.md#S9\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    assert.equal(r.rc, 0, r.err);
    assert.deepEqual(p.ledger()[0].nodes, ["plan/missing.md#S9"]);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /does not resolve to an id'd section or request/);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log post-tool warns on a stale doc#Section context id with the did-you-mean candidate, never blocks, and records the dispatch", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: implementer\nTask: ctx-stale\nNodes: plan/x.md#S1 plan/x.md#G3b\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    assert.equal(r.rc, 0, r.err);
    assert.equal(p.ledger()[0].nodes.length, 2);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /Nodes context id does not resolve.*plan\/x\.md#G3b: names no id'd section or request; did you mean plan\/x\.md#G3c/);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log briefWarnings: a docs state that fails or passes its bound is one warning naming why", () =>
  withHome((h) => {
    const p = project(h);
    const script = h.write(
      "warn.mjs",
      `import { briefWarnings } from ${JSON.stringify(pathToFileURL(lib("dispatch-log.ts")).href)};
    const late = await briefWarnings(process.argv[2], "Nodes: plan/x.md#S1", 1);
    console.log(JSON.stringify([late, await briefWarnings(process.argv[3], "Nodes: plan/x.md#S1")]));`,
    );
    const broken = path.join(h.home, "broken");
    fs.cpSync(p.proj, broken, { recursive: true });
    fs.mkdirSync(path.join(broken, "docs", ".agent", ".ledger.jsonl")); // unreadable as a file
    const r = h.run(script, [p.proj, broken]);
    assert.equal(r.rc, 0, r.err);
    const [late, failed] = JSON.parse(r.out);
    assert.equal(late, "Nodes items could not be checked: timed out after 1 ms.");
    assert.match(failed, /^Nodes items could not be checked: Error: EISDIR[^\n]*\.$/);
  }));

test("dispatch-log post-tool warns when Nodes names no #-id (request and whole doc only) and still records the dispatch", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: implementer\nTask: no-span\nNodes: req:7 plan/x.md\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    assert.equal(r.rc, 0, r.err);
    assert.equal(p.ledger().length, 1);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /Nodes names no `path#Symbol` or `doc#Section`: run .*around req:7/);
  }));

test("dispatch-log post-tool: valid path#Symbol and doc#Section context ids -> no context warning", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: implementer\nTask: ctx-ok\nNodes: plan/x.md#S1 plan/x.md#S2 plan/x.md#V8b\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, "");
    assert.equal(p.ledger().length, 1);
  }));

test("dispatch-log post-tool warns when Nodes is empty and still records the dispatch", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: implementer\nTask: no-nodes-item\nNodes:\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    assert.equal(r.rc, 0, r.err);
    assert.deepEqual(p.ledger()[0].nodes, []);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /Nodes: has no first item/);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log post-tool: `migration: incremental` in .project-docs -> the row as always plus one PM reminder naming the brief's nodes; no flag -> no output", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const input = { ...base, tool_input: { ...base.tool_input, prompt: "Role: implementer\nTask: t\nNodes: plan/x.md#S1 plan/x.md#S2\n\nbody" } };
    fs.writeFileSync(path.join(p.proj, "docs", ".agent", ".project-docs"), "owner: pm-a # this checkout\r\nmigration: Incremental\r\n");
    const r = postTool(h, p, input);
    assert.equal(r.rc, 0, r.err);
    const out = JSON.parse(r.out).hookSpecificOutput;
    assert.equal(out.hookEventName, "PostToolUse");
    assert.ok(out.additionalContext.startsWith("[hook:dispatch-log -> PM"), out.additionalContext);
    // The fixture plan has no open item (no state row), so docs_drift marks every section legacy: the reminder names exactly the legacy nodes the brief names.
    assert.ok(out.additionalContext.includes("Incremental docs migration is on") && out.additionalContext.includes("Legacy among its nodes: plan/x.md#S1, plan/x.md#S2. ") && /`node "[^"]*docs_state\.mjs" show --filter migration`/.test(out.additionalContext), out.additionalContext);
    assert.equal(p.ledger().length, 1); // the dispatch row is written as without the flag
    fs.writeFileSync(path.join(p.proj, "docs", ".agent", ".project-docs"), "owner: pm-a\n# migration: incremental\n"); // commented out = off
    assert.equal(postTool(h, p, input).out, "");
  }));

/** Functions whose thread start found the dispatch row in the ledger. */
const rowsSeen = (file) =>
  fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter((l) => l.includes('"t":"dispatch"'))
    .map((l) => l.split(" ", 1)[0])
    .sort();
test("dispatch-log post-tool: the ledger row is written before the legacy pass starts, so a pass that hangs or is killed with the hook cannot lose it", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(path.join(p.proj, "docs", ".agent", ".project-docs"), "migration: incremental\n");
    // each thread the hook starts (Nodes check, legacy pass) records what the ledger holds at that moment, then fails
    const seen = path.join(h.home, "seen.txt"),
      spy = h.write(
        "spy.mjs",
        `import fs from "node:fs";
import wt from "node:worker_threads";
import { syncBuiltinESMExports } from "node:module";
wt.Worker = class { constructor(_, o) { fs.appendFileSync(${JSON.stringify(seen)}, o.workerData.fn + " " + fs.readFileSync(${JSON.stringify(p.file)}, "utf8")); throw new Error("no thread"); } };
syncBuiltinESMExports();
`,
      );
    const base = payload("payload-post-tool-agent-background-1.json");
    const input = { ...base, cwd: p.proj, tool_input: { ...base.tool_input, prompt: "Role: implementer\nTask: t\nNodes: plan/x.md#S1\n\nbody" } };
    const r = h.run(hook("dispatch-log.mjs"), ["post-tool"], { input, extraEnv: { NODE_OPTIONS: `--import ${pathToFileURL(spy).href}` } });
    assert.equal(r.rc, 0, r.err);
    assert.equal(p.ledger().length, 1);
    assert.deepEqual(rowsSeen(seen), ["briefProblems", "legacyAmong"]); // the row was on disk when each ran
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /could not be read/);
  }));

test("dispatch-log migrationReminder: names only the nodes the legacy filter marks (no code path, req id or migrated doc); a failed filter says so, never lists every node", () =>
  withHome((h) => {
    const p = project(h);
    const flag = path.join(p.proj, "docs", ".agent", ".project-docs");
    fs.writeFileSync(flag, "migration: incremental\n");
    // a child process: a failed filter logs a hookError under the child's HOME (the test's temp home), never the real one
    const script = h.write(
      "remind.mjs",
      `import { migrationReminder } from ${JSON.stringify(pathToFileURL(lib("dispatch-log.ts")).href)};
    const rows = [{ t: "dispatch", nodes: ["plan/x.md#S1", "plan/y.md", "src/a.py#f", "req:7"] }];
    const asked = [];
    const some = await migrationReminder(process.argv[2], rows, (root, nodes) => { asked.push(root, nodes); return { "plan/x.md#S1": "no one_line" }; });
    const none = await migrationReminder(process.argv[2], rows, () => ({}));
    const failed = await migrationReminder(process.argv[2], rows, () => { throw new Error("node missing"); });
    console.log(JSON.stringify({ asked, some, none, failed }));`,
    );
    const r = h.run(script, [p.proj]);
    assert.equal(r.rc, 0, r.err);
    const o = JSON.parse(r.out);
    assert.deepEqual(o.asked, [p.proj, ["plan/x.md#S1", "plan/y.md", "src/a.py#f", "req:7"]]);
    assert.ok(o.some.includes("Legacy among its nodes: plan/x.md#S1. ") && !o.some.includes("plan/y.md") && !o.some.includes("req:7") && !o.some.includes("src/a.py"), o.some);
    assert.ok(o.none.includes("this task migrates the legacy docs it touches. If the brief does not name the legacy docs") && !/among its nodes|None of its nodes|could not be read/.test(o.none), o.none);
    assert.ok(o.failed.includes("could not be read") && !o.failed.includes("plan/x.md"), o.failed);
    assert.equal(p.errors().length, 1);
    fs.writeFileSync(flag, "owner: pm-a\n");
    const off = h.write(
      "off.mjs",
      `import { migrationReminder } from ${JSON.stringify(pathToFileURL(lib("dispatch-log.ts")).href)};
    console.log(JSON.stringify(await migrationReminder(process.argv[2], [{ t: "dispatch", nodes: ["a"] }], () => { throw new Error("not asked while the flag is off"); })));`,
    );
    assert.equal(h.run(off, [p.proj]).out.trim(), '""');
  }));

test("dispatch-log legacyNodes: a list with no legacy node -> {}", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(path.join(p.proj, "docs", ".agent", ".project-docs"), "migration: incremental\n");
    const script = h.write(
      "none.mjs",
      `import { legacyNodes } from ${JSON.stringify(pathToFileURL(lib("dispatch-log.ts")).href)};
    console.log(JSON.stringify(await legacyNodes(process.argv[2], ["req:7", "src/a.py#f"])));`,
    );
    const r = h.run(script, [p.proj]);
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out.trim(), "{}");
  }));

test("dispatch-log post-tool: a kit worker type with no Role / Task / Nodes line -> role implementer, task null, nodes []", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    postTool(h, p, { ...base, tool_input: { ...base.tool_input, subagent_type: "agent-pm-kit:implementer" } });
    const [row] = p.ledger();
    assert.deepEqual([row.role, row.task, row.nodes], ["implementer", null, []]);
    assert.equal("isolation" in row, false); // absent -> omitted
  }));

test("dispatch-log: a Role-less lookup Agent (Explore, general-purpose) -> no ledger row, so no implementer hand-back anomaly and no --clean reason", () =>
  withHome((h) => {
    const p = project(h);
    for (const type of ["Explore", "general-purpose", undefined]) {
      const base = payload("payload-post-tool-agent-foreground-3.json");
      const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: "Find where X is defined.\nNodes: plan/x.md#S1", subagent_type: type } });
      assert.equal(r.rc, 0);
      assert.equal(r.out, "");
    }
    assert.equal(p.ledger().length, 0);
    assert.equal(p.errors().length, 0);
    assert.equal(lookupCall(claudeEvent({ tool_name: "Agent", tool_input: { subagent_type: "Explore", prompt: "Role: implementer\nTask: t\n" } })), false);
    assert.equal(lookupCall(claudeEvent({ tool_name: "mcp__t3-code__delegate_task", tool_input: { task: "no role" } })), false);
  }));

test("dispatch-log post-tool: foreground Role: implementer Agent -> dispatch then report completed, same id", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-foreground-3.json");
    postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: "Role: implementer\n\nReply with the single word OK" } });
    assert.deepEqual(p.ledger().map(noTs), [
      { t: "dispatch", session: "<uuid:f038ff71>", tool: "Agent", id: "a9324718b940a995d", task: null, role: "implementer", nodes: [], model: "claude-haiku-5-5" },
      { t: "report", session: "<uuid:f038ff71>", id: "a9324718b940a995d", status: "completed" },
    ]);
  }));

test("dispatch-log post-tool: delegate_task (block array result) -> dispatch with taskId as id, thread, role implementer, isolation worktree", () =>
  withHome((h) => {
    const p = project(h);
    const r = postTool(h, p, delegatePayload());
    assert.equal(r.rc, 0);
    assert.deepEqual(p.ledger().map(noTs), [{ t: "dispatch", session: "<uuid:f038ff71>", tool: "delegate_task", id: TASK_ID, thread: THREAD_ID, task: "plugin-s3", role: "implementer", nodes: [], model: "claude-opus-5-5", isolation: "worktree" }]);
  }));

test("dispatch-log post-tool: delegate_task as recorded under T3 (JSON string result, mode wait, finished) -> dispatch then report completed, same taskId", () =>
  withHome((h) => {
    const p = project(h);
    assert.equal(postTool(h, p, waitedPayload()).rc, 0);
    assert.deepEqual(p.ledger().map(noTs), [
      { t: "dispatch", session: "<uuid:de5340d9>", tool: "delegate_task", id: WAITED, thread: WAITED.replace("node:", "thread:"), task: "delegate-smoke-test", role: "tester", nodes: [], model: "claude-haiku-5-5", isolation: "worktree" },
      { t: "report", session: "<uuid:de5340d9>", id: WAITED, status: "completed" },
    ]);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log post-tool: delegate_task string result without mode wait, or a wait that ended without a result -> dispatch only", () =>
  withHome((h) => {
    const p = project(h);
    const running = (r) => ({ ...r, status: "running", workState: "running", waitTimedOut: true, summary: null });
    postTool(h, p, waitedPayload(undefined, { mode: "async" }));
    postTool(h, p, waitedPayload(running));
    postTool(h, p, waitedPayload(running, { mode: undefined }));
    assert.deepEqual(
      p.ledger().map((r) => r.t),
      ["dispatch", "dispatch", "dispatch"],
    );
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log post-tool: unparsable result text (block array or string), a result without an id or text, a malformed payload -> one hookError row each, exit 0, no ledger", () =>
  withHome((h) => {
    const p = project(h);
    const bad = delegatePayload();
    const cases = [
      { ...bad, tool_response: [{ type: "text", text: "not json" }] },
      { ...bad, tool_response: [{ type: "text", text: "{}" }] },
      { ...bad, tool_response: "not json" },
      { ...bad, tool_response: "{}" },
      { ...bad, tool_response: undefined },
      { ...payload("payload-post-tool-agent-background-1.json"), tool_input: { prompt: "Role: implementer\n", subagent_type: "general-purpose" }, tool_response: {} },
      "{not json",
    ];
    for (const [i, input] of cases.entries()) {
      const r = typeof input === "string" ? h.run(hook("dispatch-log.mjs"), ["post-tool"], { input }) : postTool(h, p, input);
      assert.equal(r.rc, 0, `case ${i}`);
      assert.equal(r.out, "");
      assert.equal(p.errors().length, i + 1, `case ${i}`);
    }
    assert.deepEqual(
      p.errors().map((e) => e.hook),
      Array(7).fill("dispatch-log post-tool"),
    );
    assert.match(p.errors()[0].msg, /JSON/);
    assert.equal(p.errors()[4].msg, "delegate_task result without text");
    assert.equal(p.ledger().length, 0);
  }));

// task_cancel PostToolUse payload built from the recorded call (input of the assistant record, toolUseResult of the user record: a JSON string, the T3 shape of payload-post-tool-delegate-task-wait-8)
const CANCELLED = "node:delegated-task:command%3Amcp%3A<uuid:b6994a6a>%3Adelegate-task%3A<uuid:15eba543>";
function cancelPayload(change = (r) => r) {
  const [call, result] = records("t3-task-cancel-call.jsonl");
  return { ...payload("payload-post-tool-delegate-task-wait-8.json"), tool_name: "mcp__t3-code__task_cancel", tool_input: call.message.content[0].input, tool_response: JSON.stringify(change(JSON.parse(result.toolUseResult))) };
}
const dispatchRow = (id) => `${JSON.stringify({ t: "dispatch", ts: "2026-12-01T19:00:00.000Z", session: "s0", tool: "delegate_task", id, role: "implementer", nodes: ["plan/x.md#S1"] })}\n`;

test("dispatch-log post-tool: task_cancel accepted (cancel_requested) of a running dispatch -> one report row status cancelled with the reason, no dispatch row", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(p.file, dispatchRow(CANCELLED));
    fs.writeFileSync(path.join(p.proj, "docs", ".agent", ".project-docs"), "migration: incremental\n"); // the dispatch reminder is not a cancel's
    const r = postTool(h, p, cancelPayload());
    assert.equal(r.rc, 0, r.err);
    assert.equal(r.out, "");
    assert.deepEqual(p.ledger().slice(1).map(noTs), [{ t: "report", session: "<uuid:de5340d9>", id: CANCELLED, status: "cancelled", reason: "Manager: route to another account." }]);
    postTool(h, p, cancelPayload()); // a second cancel of the same task: already ended
    assert.equal(p.ledger().length, 2);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log post-tool: task_cancel of a task the ledger has no dispatch of, of an already reported one, or answered `failed` -> nothing written, no error", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(p.file, dispatchRow("node:other"));
    postTool(h, p, cancelPayload()); // unknown task
    assert.equal(p.ledger().length, 1);
    fs.writeFileSync(p.file, dispatchRow(CANCELLED) + `${JSON.stringify({ t: "report", ts: "2026-12-01T19:05:00.000Z", session: "s0", id: CANCELLED, status: "failed" })}\n`);
    postTool(h, p, cancelPayload()); // already reported (relay [failed])
    fs.writeFileSync(p.file, dispatchRow(CANCELLED));
    postTool(
      h,
      p,
      cancelPayload((r) => ({ ...r, status: "failed" })),
    ); // T3's answer for a task that had already failed (recorded 2026-12-01)
    assert.equal(p.ledger().length, 1);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log post-tool: task_cancel result without taskId or status, or not JSON -> one hookError row each, nothing written", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(p.file, dispatchRow(CANCELLED));
    postTool(
      h,
      p,
      cancelPayload(() => ({ status: "cancel_requested" })),
    );
    postTool(h, p, { ...cancelPayload(), tool_response: "Error: task_not_found" });
    assert.equal(p.errors().length, 2);
    assert.equal(p.errors()[0].msg, "task_cancel result without taskId or status");
    assert.match(p.errors()[1].msg, /JSON/);
    assert.equal(p.ledger().length, 1);
  }));

test("dispatch-log: no docs/.agent -> nothing written, no error; a native subagent (agent_id) writes nothing", () =>
  withHome((h) => {
    const bare = project(h, { corpus: false });
    assert.equal(postTool(h, bare, delegatePayload()).rc, 0);
    assert.equal(fs.existsSync(path.join(bare.proj, "docs")), false);
    assert.equal(bare.errors().length, 0);
    const p = project(h);
    postTool(h, p, { ...delegatePayload(), agent_id: "a1" });
    assert.equal(p.ledger().length, 0);
  }));

// Routing: the brief's Kind: line -> one dispatch row in <state>/routing/log.jsonl (routing/log.ts). Expected values are literal (the fixture's session, model, account).
const ROUTING = (h) => path.join(h.state, "routing", "log.jsonl");
test("dispatch-log post-tool: Agent brief with Kind: -> one routing dispatch row (src hook, model family, effort ?, the session's account); the ledger row has no kind; no Kind: -> no routing row", () =>
  withHome((h) => {
    const p = project(h);
    h.write(".agent-pm-kit/session-acct.jsonl", `${JSON.stringify({ t: 1, session_id: "<uuid:3ae3de31>", acct: "100000000001", cfg: ".claude", source: "startup", thread: "" })}\n`);
    const base = payload("payload-post-tool-agent-background-1.json");
    postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: "Role: reviewer\nTask: graph-state\nKind: bounded\n\nbody" } });
    const cand = { model: "haiku", effort: "?", harness: "claude-code", budget: "100000000001" };
    assert.deepEqual(
      rows(ROUTING(h)).map(({ t, ...r }) => {
        assert.equal(typeof t, "number");
        return r;
      }),
      [{ v: 1, type: "dispatch", task: "graph-state", kind: "bounded", chain: [cand], candidate: cand, session: "<uuid:3ae3de31>", src: "hook", project: fs.realpathSync.native(p.proj).replace(/\\/g, "/"), id: "ab2e6441633e15b58", model_id: "claude-haiku-5-5" }],
    );
    assert.equal("kind" in p.ledger()[0], false);
    postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: "Role: reviewer\nTask: graph-state\n\nbody" } });
    assert.equal(rows(ROUTING(h)).length, 1);
    assert.equal(p.ledger().length, 2);
  }));

test("dispatch-log post-tool: foreground ledger report -> routing report with the dispatch id and project", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-foreground-3.json");
    const brief = "Role: implementer\nTask: report-task\nKind: bounded\n\nbody";
    postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    const [dispatch, report] = rows(ROUTING(h));
    assert.deepEqual(
      p.ledger().map((r) => r.t),
      ["dispatch", "report"],
    );
    assert.equal(report.type, "report");
    assert.equal(report.id, p.ledger()[1].id);
    assert.equal(report.id, dispatch.id);
    assert.equal(report.task, "report-task");
    assert.deepEqual(report.candidate, dispatch.candidate);
    assert.equal(report.project, dispatch.project);
    assert.ok(report.t >= dispatch.t);
  }));

test("dispatch-log post-tool: Agent brief with Kind: and no model -> one PM note naming the PICK line's model and the logged row model; a model named, or no Kind: -> no note", () =>
  withHome((h) => {
    const p = project(h);
    h.write(".agent-pm-kit/session-acct.jsonl", `${JSON.stringify({ t: 1, session_id: "<uuid:3ae3de31>", acct: "100000000001", cfg: ".claude", source: "startup", thread: "" })}\n`);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = "Role: implementer\nTask: graph-state\nKind: bounded\nRoute: use this selected cell\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief } });
    assert.equal(r.rc, 0, r.err);
    const text = JSON.parse(r.out).hookSpecificOutput.additionalContext;
    assert.ok(text.includes("Every dispatch names the PICK line's model") && /`node "[^"]*route\.mjs" rank bounded`/.test(text) && text.includes("It ran on claude-haiku-5-5"), text);
    assert.equal(rows(ROUTING(h))[0].reason, "use this selected cell");
    assert.equal(postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief, model: "opus" } }).out, "");
    assert.equal(postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: "Role: reviewer\nTask: graph-state\n\nbody" } }).out, "");
  }));

test('dispatch-log modelReminder: delegate_task with Kind: and no target.model -> the note; target.model named -> ""; a Kind-less brief -> ""', () => {
  const task = "Role: tester\nTask: t2\nKind: test\n\nbody";
  const call = (target, t = task) => ({ tool_name: "mcp__t3-code__delegate_task", tool_input: { task: t, target } });
  assert.match(modelReminder(claudeEvent(call({ providerInstanceId: "codex-1", options: {} }))), /`node "[^"]*route\.mjs" rank test`/);
  assert.equal(modelReminder(claudeEvent(call({ providerInstanceId: "codex-1", model: "gpt-x", options: {} }))), "");
  assert.equal(modelReminder(claudeEvent(call({ options: {} }, "Role: tester\nTask: t2\n\nbody"))), "");
});

test("dispatch-log roleKindReminder: role and kind pairs follow the same map for every model", () => {
  const call = (role, kind) => ({ tool_name: "Agent", tool_input: { prompt: `Role: ${role}\nTask: t\nKind: ${kind}\n` } });
  for (const [role, kind] of [
    ["reviewer", "review"],
    ["researcher", "research"],
    ["tester", "test"],
    ["designer", "design"],
    ["designer", "plan"],
    ["implementer", "mechanical"],
    ["implementer", "bounded"],
    ["implementer", "unknown"],
  ]) {
    assert.equal(roleKindReminder(claudeEvent(call(role, kind))), "", `${role}/${kind}`);
  }
  assert.equal(roleKindReminder(claudeEvent(call("reviewer", "bounded"))), "Role/Kind mismatch: Role: reviewer does not fit Kind: bounded; use Role: implementer.");
  assert.equal(roleKindReminder(claudeEvent(call("designer", "review"))), "Role/Kind mismatch: Role: designer does not fit Kind: review; use Role: reviewer.");
  assert.equal(roleKindReminder(claudeEvent({ tool_name: "Agent", tool_input: { prompt: "Kind: test\n" } })), "");
});

test("dispatch-log post-tool adds one role/kind mismatch note while keeping named-model calls quiet", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const task = "Role: reviewer\nTask: mismatched-role-kind\nKind: bounded\n\nbody";
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: task, model: "opus" } });
    assert.equal(r.rc, 0, r.err);
    const text = JSON.parse(r.out).hookSpecificOutput.additionalContext;
    assert.equal((text.match(/Role\/Kind mismatch/g) ?? []).length, 1, text);
    assert.ok(text.includes("Role: reviewer does not fit Kind: bounded; use Role: implementer."), text);
    assert.equal(text.includes("Every dispatch names the PICK line's model"), false, text);
  }));

// The routing task is the Task: name read the transcript's way (routing/log.ts -> brief.ts): the first word of the line. Nodes ids and the rest of the brief do not
// change it; the ledger row keeps the whole Task: line. The body holds a non-ASCII character: the hook reads its stdin as UTF-8.
test("dispatch-log post-tool: real-shaped brief (Nodes ids with / and #, non-ASCII body) -> routing task = the Task: line's one token; a prose Task: line -> no routing row, one hookError, the PM told in the same call, ledger task null (one rule)", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    const brief = (task) => `Role: implementer\nTask: ${task}\nNodes: plan/plugin/scenario-review.md#P4 plugins/agent-pm-kit/hooks/dispatch-log.mjs\nKind: bounded\nEffort: max\n\nbody ō`;
    postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief("route-token-capline") } });
    assert.deepEqual(
      rows(ROUTING(h)).map((r) => [r.task, r.kind, r.candidate.effort]),
      [["route-token-capline", "bounded", "max"]],
    );
    assert.equal("reason" in rows(ROUTING(h))[0], false);
    assert.equal(p.errors().length, 0);
    const r = postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: brief("what can be turned off for delegated workers") } });
    assert.equal(rows(ROUTING(h)).length, 1);
    assert.equal(p.ledger().at(-1).task, null);
    assert.equal(p.errors().length, 1);
    const ctx = JSON.parse(r.out).hookSpecificOutput.additionalContext;
    assert.ok(ctx.includes("routing row refused: task null: want one plain token"), ctx);
  }));

test("dispatch-log post-tool: delegate_task with Kind: -> model from target.model, effort from target.options over the brief's Effort:, budget = the accounts.json account of its providerInstanceId", () =>
  withHome((h) => {
    const p = project(h);
    h.write(".agent-pm-kit/accounts.json", { accounts: { "200000000002": { t3_provider: "claudeAgent_claude_x" }, "100000000001": { t3_provider: "claudeAgent" } } });
    const task = "Role: tester\nTask: t2\nKind: test\nEffort: high\n\nbody";
    postTool(
      h,
      p,
      waitedPayload((r) => ({ ...r, taskId: "node:account-a" }), { task, target: { providerInstanceId: "claudeAgent_claude_x", model: "claude-opus-5-5", options: { effort: "low" } } }),
    );
    postTool(
      h,
      p,
      waitedPayload((r) => ({ ...r, taskId: "node:account-b" }), { task, target: { providerInstanceId: "claudeAgent", model: "claude-haiku-5-5" } }),
    );
    assert.deepEqual(
      rows(ROUTING(h))
        .filter((r) => r.type === "dispatch")
        .map((r) => [r.task, r.kind, r.candidate, r.session, r.src, r.id]),
      [
        ["t2", "test", { model: "opus", effort: "low", harness: "claude-code", budget: "200000000002" }, "<uuid:de5340d9>", "hook", "node:account-a"],
        ["t2", "test", { model: "haiku", effort: "high", harness: "claude-code", budget: "100000000001" }, "<uuid:de5340d9>", "hook", "node:account-b"],
      ],
    );
  }));

// T3 shapes from orchestrator_capabilities (2026-12-07): codex effort option `reasoningEffort`, antigravity `thought_level` (Gemini and Claude models); the other ids are ignored.
test("dispatch-log post-tool: codex and antigravity delegate_task -> harness, effort from the provider's own option id, budget codex / the model's quota group", () =>
  withHome((h) => {
    const p = project(h);
    const call = (task, target) =>
      postTool(
        h,
        p,
        waitedPayload((r) => ({ ...r, taskId: `node:${task}` }), { task: `Role: implementer\nTask: ${task}\nKind: bounded\nEffort: low\n`, target }),
      );
    call("cx", { providerInstanceId: "codex", model: "gpt-6.2-sol", options: { reasoningEffort: "xhigh" } });
    call("cx2", { providerInstanceId: "codex", model: "gpt-6.1-terra", options: { thought_level: "high" } }); // not codex's id -> the brief's Effort:
    call("ag", { providerInstanceId: "antigravity", model: "gemini-4-neon", options: { thought_level: "high" } });
    call("ag2", { providerInstanceId: "antigravity", model: "claude-opus-5-5", options: { thought_level: "high" } });
    assert.equal(p.errors().length, 0, JSON.stringify(p.errors()));
    assert.deepEqual(
      rows(ROUTING(h))
        .filter((r) => r.type === "dispatch")
        .map((r) => [r.task, r.candidate]),
      [
        ["cx", { model: "gpt-6.2-sol", effort: "xhigh", harness: "codex", budget: "codex" }],
        ["cx2", { model: "gpt-6.1-terra", effort: "low", harness: "codex", budget: "codex" }],
        ["ag", { model: "gemini-4-neon", effort: "high", harness: "antigravity", budget: "Gemini_Models" }],
        ["ag2", { model: "opus", effort: "high", harness: "antigravity", budget: "Claude_and_GPT_models" }],
      ],
    );
  }));

test("dispatch-log: no docs/.agent -> no ledger row, the Kind: brief's routing row still lands; a Task-less brief or a providerInstanceId with no harness -> one hookError row each, its ledger row kept", () =>
  withHome((h) => {
    const bare = project(h, { corpus: false });
    const base = payload("payload-post-tool-agent-background-1.json");
    postTool(h, bare, { ...base, tool_input: { ...base.tool_input, prompt: "Role: researcher\nTask: solo\nKind: research" } });
    assert.equal(fs.existsSync(path.join(bare.proj, "docs")), false);
    assert.deepEqual(
      rows(ROUTING(h)).map((r) => [r.task, r.kind, r.candidate.harness]),
      [["solo", "research", "claude-code"]],
    );
    const p = project(h);
    postTool(h, p, { ...base, tool_input: { ...base.tool_input, prompt: "Role: researcher\nNodes: plan/x.md#S1\nKind: research\n" } }); // no Task: line -> refused; a Nodes line does not stand in for it
    postTool(
      h,
      p,
      waitedPayload((r) => r, { task: "Task: x\nKind: review", target: { providerInstanceId: "acme", model: "x-1" } }),
    ); // no PROVIDERS prefix
    assert.equal(p.errors().length, 2);
    assert.equal(rows(ROUTING(h)).length, 1);
    assert.deepEqual(
      p.ledger().map((r) => r.t),
      ["dispatch", "dispatch", "report"],
    ); // the waited codex call: its dispatch and its report, both kept
  }));

// F3 + F9: in a real repo the routing row carries the project root (the main checkout) as `project`; an accepted task_cancel of that dispatch writes outcome `abandoned` for its attempt
// (same task, candidate, project) through recordOutcome; a second project's attempt with the same task stays open.
test("dispatch-log post-tool: routing row carries the project; task_cancel of it -> routing outcome abandoned for this project's attempt only", () =>
  withHome((h) => {
    const p = project(h);
    assert.equal(spawnSync("git", ["init", "-q", p.proj]).status, 0);
    const root = spawnSync("git", ["-C", p.proj, "rev-parse", "--path-format=absolute", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
    const base = payload("payload-post-tool-agent-background-1.json");
    postTool(h, p, { ...base, tool_response: { ...base.tool_response, agentId: CANCELLED }, tool_input: { ...base.tool_input, prompt: "Role: implementer\nTask: cxl\nKind: bounded\n\nbody" } });
    const [disp] = rows(ROUTING(h));
    assert.equal(disp.project, root);
    fs.appendFileSync(ROUTING(h), `${JSON.stringify({ ...disp, t: disp.t + 1, project: "C:/elsewhere" })}\n`); // another project, same task and cell
    const r = postTool(h, p, cancelPayload());
    assert.equal(r.rc, 0, r.err);
    assert.equal(JSON.parse(r.out).hookSpecificOutput.additionalContext.split("\n").slice(1).join(), "cost cxl (implementer, claude-haiku-5-5): stages: not derivable (claude, no transcript here)");
    assert.equal(p.errors().length, 0);
    const logRows = rows(ROUTING(h));
    const report = logRows.find((x) => x.type === "report");
    assert.equal(report.id, CANCELLED);
    assert.equal(report.task, "cxl");
    assert.deepEqual(report.candidate, disp.candidate);
    const out = logRows.filter((x) => x.type === "outcome");
    assert.deepEqual(
      out.map(({ t, ...x }) => x),
      [{ v: 1, type: "outcome", task: "cxl", candidate: disp.candidate, outcome: "abandoned", project: root }],
    );
  }));

// isolation worktree in a real repo: the worktree created after the call's tool_use record is recorded by path; one created before the call, or one an earlier
// dispatch row holds, is not. Nodes split on commas too.
// P2b: the corpus belongs to the repo. A PM in a linked worktree (no docs/.agent of its own) and one in the main checkout append to the main checkout's one ledger.
test("dispatch-log post-tool: from a linked worktree and from the main checkout -> both rows in the main checkout's ledger, none in the worktree", () =>
  withHome((h) => {
    const proj = path.join(h.home, "sproj"),
      wt = path.join(h.home, "swt");
    const git = (...args) => {
      const r = spawnSync("git", ["-C", proj, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
    fs.mkdirSync(path.join(proj, "docs", ".agent"), { recursive: true });
    fs.writeFileSync(path.join(proj, "docs", ".agent", ".project-docs"), "");
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "init");
    git("worktree", "add", "-q", wt, "-b", "swt");
    const base = payload("payload-post-tool-agent-background-1.json");
    const at = (cwd, task) => h.run(hook("dispatch-log.mjs"), ["post-tool"], { input: { ...base, cwd, tool_input: { ...base.tool_input, prompt: `Role: implementer\nTask: ${task}\nNodes: plan/x.md#S1\n` } } });
    assert.equal(at(wt, "from-wt").rc, 0);
    assert.equal(at(proj, "from-main").rc, 0);
    assert.deepEqual(
      rows(path.join(proj, "docs", ".agent", ".ledger.jsonl")).map((r) => r.task),
      ["from-wt", "from-main"],
    );
    assert.equal(fs.existsSync(path.join(wt, "docs")), false);
  }));

test("dispatch-log post-tool: isolation worktree -> dispatch row records the worktree created during the call (path only); older and claimed ones excluded", () =>
  withHome((h) => {
    const proj = path.join(h.home, "wproj");
    fs.mkdirSync(path.join(proj, "docs", ".agent"), { recursive: true });
    fs.writeFileSync(path.join(proj, "docs", ".agent", ".project-docs"), "");
    const git = (...args) => {
      const r = spawnSync("git", ["-C", proj, ...args], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    fs.writeFileSync(path.join(proj, "a.txt"), "a");
    git("add", "a.txt");
    git("commit", "-qm", "a");
    const older = path.join(h.home, "wt-older");
    git("worktree", "add", "-q", "-b", "older", older);
    const start = Date.now();
    fs.utimesSync(path.join(proj, ".git", "worktrees", "wt-older", "gitdir"), new Date(start - 3_600_000), new Date(start - 3_600_000)); // an hour before the call: outside its window
    const callTs = new Date(start).toISOString();
    const tr = h.write("pm.jsonl", JSON.stringify({ type: "assistant", timestamp: callTs, message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_w1", name: "mcp__t3-code__delegate_task", input: {} }] } }) + "\n");
    const fresh = path.join(h.home, "wt-fresh");
    git("worktree", "add", "-q", "-b", "t3/fresh", fresh);
    const p = { proj, file: path.join(proj, "docs", ".agent", ".ledger.jsonl") };
    const call = (id) => ({ ...delegatePayload("Role: implementer\nNodes: plan/x.md#V8b, plan/x.md#L11\n"), tool_use_id: id, transcript_path: tr, tool_response: [{ type: "text", text: JSON.stringify({ taskId: `task-${id}` }) }] });
    assert.equal(postTool(h, p, call("toolu_w1")).rc, 0);
    const [row] = rows(p.file);
    assert.deepEqual(row.nodes, ["plan/x.md#V8b", "plan/x.md#L11"]);
    assert.equal(row.worktrees.length, 1);
    assert.deepEqual(Object.keys(row.worktrees[0]), ["path"]);
    assert.equal(row.worktrees[0].path.toLowerCase(), fresh.replace(/\\/g, "/").toLowerCase());
    assert.equal(row.since, callTs);
    postTool(h, p, call("toolu_w1")); // same window again: the fresh worktree is claimed by the first row
    assert.equal("worktrees" in rows(p.file)[1], false);
    assert.equal(rows(p.file)[1].since, callTs, "the call's start is recorded even when no worktree is seen yet (T3 adds it after the call returns)");
    postTool(h, p, { ...call("toolu_none") }); // tool_use not in the transcript: start unknown -> nothing recorded
    assert.equal("worktrees" in rows(p.file)[2], false);
  }));

// A transcript of the recorded completions, cut text restored: two native notifications (the second named in the P0 stop payload), one T3 relay.
function transcript(h, extra = []) {
  const notes = records("task-notification.jsonl").map((o) => ({ ...o, message: { ...o.message, content: restore(o.message.content, `x${NOTIFIED}`) } }));
  const [relay] = records("t3-completion-relay.jsonl");
  const t3 = { ...relay, message: { ...relay.message, content: restore(relay.message.content, `eep-alive) in child thread ${THREAD_ID} [completed]:\nreport body`) } };
  return h.write("t.jsonl", [...notes, t3, ...extra].map((o) => JSON.stringify(o)).join("\n") + "\n");
}
// ledger of the dispatches the transcript's completions answer (stop writes reports only for dispatched ids); extra: raw text written before them
const seed = (p, ids = REPORTS.map((r) => r.id), extra = "") => {
  fs.mkdirSync(path.dirname(p.file), { recursive: true });
  fs.writeFileSync(
    p.file,
    extra +
      ids
        .map((id) => ({ t: "dispatch", ts: "2026-12-05T00:00:00.000Z", session: "s1", tool: "x", id }))
        .map((r) => `${JSON.stringify(r)}\n`)
        .join(""),
  );
};
const reports = (p) =>
  p
    .ledger()
    .filter((r) => r.t === "report")
    .map(noTs);
const REPORTS = [
  { t: "report", session: "s1", id: "brvjhebns", status: "completed" },
  { t: "report", session: "s1", id: "ab2e6441633e15b58", status: "completed" },
  { t: "report", session: "s1", id: TASK_ID, status: "completed" },
];

test("dispatch-log stop: native notifications and the T3 relay -> one report each; a second Stop writes no second row", () =>
  withHome((h) => {
    const p = project(h);
    seed(p);
    const t = transcript(h);
    assert.equal(stop(h, p, t).rc, 0);
    assert.deepEqual(reports(p), REPORTS);
    assert.equal(stop(h, p, t, { stop_hook_active: true }).out, "");
    assert.equal(p.ledger().length, 6);
  }));

test("dispatch-log stop: a repeated notification in the transcript -> no second row; a new status of the same id -> a row", () =>
  withHome((h) => {
    const p = project(h);
    seed(p);
    const [, dup] = records("task-notification.jsonl");
    const again = { ...dup, message: { ...dup.message, content: restore(dup.message.content, `x${NOTIFIED}`) } };
    const failed = { ...again, message: { ...again.message, content: again.message.content.replace("completed", "killed") } };
    stop(h, p, transcript(h, [again, failed]));
    assert.deepEqual(reports(p), [...REPORTS, { t: "report", session: "s1", id: "ab2e6441633e15b58", status: "killed" }]);
  }));

test("dispatch-log stop: completions of ids with no dispatch row (before the hook ran, or a dispatch the hook never saw) are not backfilled; the dispatched one is", () =>
  withHome((h) => {
    const p = project(h);
    seed(p, [TASK_ID]);
    stop(h, p, transcript(h));
    assert.deepEqual(reports(p), [REPORTS[2]]);
    fs.rmSync(p.file);
    stop(h, p, transcript(h));
    assert.equal(p.ledger().length, 0); // no ledger yet: nothing to answer
  }));

test("dispatch-log stop: the report a waited delegate_task wrote at PostToolUse is not written again when the transcript holds a relay of the same (id, status)", () =>
  withHome((h) => {
    const p = project(h);
    postTool(h, p, waitedPayload());
    const [relay] = records("t3-completion-relay.jsonl");
    const content = `Delegated task ${WAITED} (delegate smoke test) in child thread ${WAITED.replace("node:", "thread:")} [completed]:\nok`;
    const t = h.write("t.jsonl", `${JSON.stringify({ ...relay, message: { ...relay.message, content } })}\n`);
    stop(h, p, t);
    assert.deepEqual(
      p.ledger().map((r) => r.t),
      ["dispatch", "report"],
    );
  }));

test("dispatch-log stop: a notification without id or status and a relay with a cut first line are skipped, the rest written; a missing transcript writes nothing", () =>
  withHome((h) => {
    const p = project(h);
    seed(p);
    const [, n] = records("task-notification.jsonl");
    const noId = { ...n, message: { ...n.message, content: "<task-notification>\n<status>completed</status>\n</task-notification>" } };
    const noStatus = { ...n, message: { ...n.message, content: "<task-notification>\n<task-id>zzz</task-id>\n</task-notification>" } };
    const [relay] = records("t3-completion-relay.jsonl"); // as recorded: the status is in the cut part
    stop(h, p, transcript(h, [noId, noStatus, relay]));
    assert.deepEqual(reports(p), REPORTS);
    const q = project(h);
    assert.equal(stop(h, q, path.join(h.home, "absent.jsonl")).rc, 0);
    assert.equal(q.errors().length, 0);
  }));

test("dispatch-log stop: rows already in the ledger are kept and counted; a torn line in the ledger is skipped", () =>
  withHome((h) => {
    const p = project(h);
    const first = JSON.stringify({ t: "report", ts: "2026-12-05T00:00:00.000Z", session: "s0", id: "brvjhebns", status: "completed" });
    seed(p, undefined, `${first}\n{"t":"rep\n`);
    stop(h, p, transcript(h));
    const lines = fs.readFileSync(p.file, "utf8").split("\n");
    assert.equal(lines[0], first);
    assert.equal(lines[1], '{"t":"rep');
    assert.deepEqual(
      lines.slice(5, 7).map((l) => noTs(JSON.parse(l))),
      REPORTS.slice(1),
    ); // brvjhebns not written again
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log stop: a malformed Stop payload -> one hookError row, exit 0; a worker session writes nothing", () =>
  withHome((h) => {
    const p = project(h);
    const r = h.run(hook("dispatch-log.mjs"), ["stop"], { input: "{not json" });
    assert.equal(r.rc, 0);
    assert.equal(p.errors().length, 1);
    assert.equal(p.errors()[0].hook, "dispatch-log stop");
    stop(h, p, transcript(h), { agent_id: "a1" });
    assert.equal(p.ledger().length, 0);
  }));

test("dispatch-log: an unknown mode is one hookError row, exit 0", () =>
  withHome((h) => {
    const p = project(h);
    const r = h.run(hook("dispatch-log.mjs"), ["bogus"], { input: { cwd: p.proj } });
    assert.equal(r.rc, 0);
    assert.match(p.errors()[0].msg, /unknown mode bogus/);
  }));

test("inputRecords: every user record and every queued_command attachment, in order; other records, other attachments and a torn last line are skipped", () =>
  withHome((h) => {
    const steer = records("mid-turn-steer.jsonl"); // [0] queue-operation enqueue, [1] probe steer attachment, [2] queue-operation remove, [3] manager attachment, [4] relay, [5] notification, [6] image
    const user = { type: "user", message: { role: "user", content: "hello" } };
    const toolResult = { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } };
    const lines = [{ type: "assistant", message: {} }, steer[0], steer[1], { type: "attachment", attachment: { type: "hook_success" } }, user, toolResult, steer[3]].map((o) => JSON.stringify(o));
    const f = h.write("t.jsonl", `${lines.join("\n")}\n{"type":"user","mess`);
    assert.deepEqual(
      [...inputRecords(f)].map((o) => (o.type === "user" ? "user" : o.attachment.delivery_id)),
      ["<uuid:129d1f7f>", "user", "user", "<uuid:f5679151>"],
    );
    assert.deepEqual([...inputRecords(path.join(h.home, "absent.jsonl"))], []);
  }));

test("completions: a native notification and a T3 relay absorbed mid-turn (queued_command attachments) are read like user records", () =>
  withHome((h) => {
    const steer = records("mid-turn-steer.jsonl");
    const [relay, native] = [steer[4], steer[5]];
    const att = (o, prompt) => ({ ...o, attachment: { ...o.attachment, prompt } });
    const nativeFull = att(native, restore(native.attachment.prompt, `x${NOTIFIED}`));
    const relayFull = att(relay, restore(relay.attachment.prompt, `) in child thread thread:delegated-task:x [completed]:\nreport`));
    const f = h.write("t.jsonl", [native, relay, nativeFull, relayFull].map((o) => JSON.stringify(o)).join("\n")); // the cut originals carry no status: skipped
    assert.deepEqual(completions(f), [
      { id: "a9f28e62ea933a593", status: "completed" },
      { id: "node:delegated-task:command%3Amcp%3Ae0fc07f0-0c0f-4919-a44a-7b6cb8ae03ed%3Adelegate-task%3A81ab6954-fe49-4b4e-9349-52e7dac2ec1e", status: "completed" },
    ]);
  }));

// Ledger lock (lib/lockfile.ts): the hook waits <= 2 s for docs/.agent/.ledger.lock, then appends anyway.
const dispatchInput = (p) => {
  const base = payload("payload-post-tool-agent-background-1.json");
  return { ...base, tool_input: { ...base.tool_input, prompt: "Role: reviewer\nTask: locked\nNodes: plan/x.md#A1\n\nbody" }, cwd: p.proj };
};
const lockOf = (p) => path.join(p.proj, "docs", ".agent", ".ledger.lock");
const timed = (f) => {
  const t = Date.now();
  const r = f();
  return { ...r, ms: Date.now() - t };
};

// The holder releases when the hook itself has met the lock twice (preload around fs.openSync): a timer in a third process races the hook's start-up on a loaded host.
const releaseOnRetry = (h, marker) =>
  h.write(
    "release.mjs",
    `import fs from "node:fs";
const open = fs.openSync;
let met = 0;
fs.openSync = (p, ...rest) => {
  try { return open(p, ...rest); } catch (e) {
    if (e.code === "EEXIST" && String(p).endsWith(".ledger.lock") && ++met === 2) { fs.rmSync(p); fs.writeFileSync(${JSON.stringify(marker)}, ""); }
    throw e;
  }
};
`,
  );

test("dispatch-log: a held ledger lock -> the hook waits and its row lands after the release; the lock is gone afterwards", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(lockOf(p), "");
    const marker = path.join(h.home, "released");
    const r = h.run(hook("dispatch-log.mjs"), ["post-tool"], { input: dispatchInput(p), extraEnv: { NODE_OPTIONS: `--import=${pathToFileURL(releaseOnRetry(h, marker)).href}` } });
    assert.equal(r.rc, 0, r.err);
    assert.ok(fs.existsSync(marker), "the hook never retried the held lock");
    assert.deepEqual(
      p.ledger().map((x) => x.t),
      ["dispatch"],
    );
    assert.equal(fs.existsSync(lockOf(p)), false);
  }));

test("dispatch-log: a ledger lock held past 2 s -> the row is appended anyway after the wait, the foreign lock stays", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(lockOf(p), "");
    const r = timed(() => h.run(hook("dispatch-log.mjs"), ["post-tool"], { input: dispatchInput(p) }));
    assert.equal(r.rc, 0);
    assert.ok(r.ms >= 1900, `hook gave up after ${r.ms} ms`);
    assert.deepEqual(
      p.ledger().map((x) => x.t),
      ["dispatch"],
    );
    assert.equal(fs.existsSync(lockOf(p)), true);
  }));

test("dispatch-log: a stale ledger lock (older than LOCK_STALE_MS) is reclaimed at once and removed after the append", () =>
  withHome((h) => {
    const p = project(h);
    fs.writeFileSync(lockOf(p), "");
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(lockOf(p), old, old);
    const r = h.run(hook("dispatch-log.mjs"), ["post-tool"], { input: dispatchInput(p) });
    assert.equal(r.rc, 0);
    assert.deepEqual(
      p.ledger().map((x) => x.t),
      ["dispatch"],
    );
    assert.equal(fs.existsSync(lockOf(p)), false);
  }));

// S1 (dispatch-only I1): the state store is gated by the .project-docs marker, never by docs/.agent existing; `layout: off` keeps the store on.
test("dispatch-log: docs/.agent without the .project-docs marker -> no ledger row; marker with `layout: off` (dispatch-only) -> the row lands", () =>
  withHome((h) => {
    const p = project(h);
    fs.rmSync(path.join(p.proj, "docs", ".agent", ".project-docs"));
    assert.equal(postTool(h, p, delegatePayload()).rc, 0);
    assert.equal(p.ledger().length, 0);
    assert.equal(p.errors().length, 0);
    fs.writeFileSync(path.join(p.proj, "docs", ".agent", ".project-docs"), "layout: off\n");
    assert.equal(postTool(h, p, delegatePayload()).rc, 0);
    assert.deepEqual(
      p.ledger().map((r) => r.t),
      ["dispatch"],
    );
  }));

// Consult (R34 C2; rules Worker "Consult / raise"): a worker's question answered by the PM. A delegate_task worker with a Kind: line has a dispatch row and an open routing attempt;
// the answer is PostToolUse of t3_pending_request (respond) or of t3_thread_send (CONSULT-ANSWER: prefix). The thread id is the dispatch's childThreadId (measured 2026-12-09).
const CONSULT_BRIEF = "Role: implementer\nTask: consult-x\nKind: bounded\n\nbody";
const RESUMED = "node:delegated-task:command%3Amcp%3A<uuid:c0ffee00>%3Adelegate-task%3A<uuid:c0ffee01>"; // taskId of a send to the finished worker thread
const consultPayload = (tool, input, response = "{}") => ({ ...payload("payload-post-tool-mcp-4.json"), tool_name: tool, tool_input: input, tool_response: response });
const respond = (h, p, thread, answers) => postTool(h, p, consultPayload("mcp__t3-code__t3_pending_request", { threadId: thread, requestId: "req-1", action: "respond", answers }));
const send = (h, p, thread, message, response = JSON.stringify({ taskId: RESUMED })) => postTool(h, p, consultPayload("mcp__t3-code__t3_thread_send", { threadId: thread, message }, response));
const completionRelay = (id, thread, body) => ({ type: "user", message: { role: "user", content: `Delegated task ${id} (consult-x) in child thread ${thread} [completed]:\n${body}` } });
const jsonl = (...recs) => `${recs.map((o) => JSON.stringify(o)).join("\n")}\n`;
// the delegate_task dispatch of CONSULT_BRIEF (no result yet): { taskId, thread = childThreadId, session }
function dispatchWorker(h, p) {
  assert.equal(spawnSync("git", ["init", "-q", p.proj]).status, 0); // a real repo: callerProject refuses project()'s bare .git dir (as test at line 361 does)
  h.write(".agent-pm-kit/accounts.json", { accounts: { "100000000001": { t3_provider: "claudeAgent" } } });
  const d = delegatePayload(CONSULT_BRIEF);
  d.tool_input = { ...d.tool_input, target: { providerInstanceId: "claudeAgent", model: "claude-haiku-5-5" } };
  assert.equal(postTool(h, p, d).rc, 0);
  const { taskId, childThreadId } = JSON.parse(d.tool_response[0].text);
  return { taskId, thread: childThreadId, session: d.session_id };
}

test("dispatch-log answerOf: respond -> the answer values (question text dropped); a CONSULT-ANSWER send -> its text and the resumed taskId; other actions, tools and messages -> null", () => {
  const respondIn = (input) => ({ tool_name: "mcp__t3-code__t3_pending_request", tool_input: { threadId: THREAD_ID, requestId: "req-1", action: "respond", ...input } });
  const sendIn = (message, response = JSON.stringify({ taskId: RESUMED })) => ({ tool_name: "mcp__t3-code__t3_thread_send", tool_input: { threadId: THREAD_ID, message }, tool_response: response });
  assert.deepEqual(answerOf(claudeEvent(respondIn({ answers: { "Which option?": "B", "How many?": 2 } }))), { thread: THREAD_ID, answers: ["B", "2"] });
  assert.equal(answerOf(claudeEvent(respondIn({ action: "list" }))), null);
  assert.equal(answerOf(claudeEvent(respondIn({ action: "read" }))), null);
  assert.equal(answerOf(claudeEvent(respondIn({ answers: "B" }))), null);
  assert.equal(answerOf(claudeEvent({ tool_name: "mcp__t3-code__t3_pending_request", tool_input: { action: "respond", answers: { q: "B" } } })), null); // no threadId
  assert.deepEqual(answerOf(claudeEvent(sendIn("CONSULT-ANSWER:  use option B "))), { thread: THREAD_ID, answers: ["use option B"], resumed: RESUMED });
  assert.deepEqual(answerOf(claudeEvent(sendIn("CONSULT-ANSWER: y", JSON.stringify({ status: "queued" })))), { thread: THREAD_ID, answers: ["y"] }); // no taskId: no resumed
  assert.equal(answerOf(claudeEvent(sendIn("plain message"))), null);
  assert.equal(answerOf(claudeEvent({ tool_name: "mcp__t3-code__t3_thread_read", tool_input: { threadId: THREAD_ID } })), null);
});

test("dispatch-log consultRows: the row of the dispatch whose thread is the answer's; keys t/ts/session/id/thread/answers (+ resumed), no question text; no dispatch of that thread -> []", () => {
  const ts = "2026-12-09T10:05:00.000Z";
  const ledger = [
    { t: "dispatch", ts: "2026-12-09T10:00:00.000Z", session: "s0", id: "task-a", thread: "thread:a" },
    { t: "dispatch", ts: "2026-12-09T10:01:00.000Z", session: "s0", id: TASK_ID, thread: THREAD_ID },
  ];
  const p = { session_id: "s1" };
  assert.deepEqual(consultRows(claudeEvent(p), { thread: THREAD_ID, answers: ["B"] }, ledger, ts), [{ t: "consult", ts, session: "s1", id: TASK_ID, thread: THREAD_ID, answers: ["B"] }]);
  assert.deepEqual(consultRows(claudeEvent(p), { thread: THREAD_ID, answers: ["B"], resumed: RESUMED }, ledger, ts), [{ t: "consult", ts, session: "s1", id: TASK_ID, thread: THREAD_ID, answers: ["B"], resumed: RESUMED }]);
  assert.deepEqual(consultRows(claudeEvent(p), { thread: "thread:none", answers: ["B"] }, ledger, ts), []);
});

test("dispatch-log consultBy: review only when an answer starts with [by review] (blanks before it ignored); any other answer -> pm", () => {
  assert.equal(consultBy(["B"]), "pm");
  assert.equal(consultBy(["see [by review] B"]), "pm");
  assert.equal(consultBy(["[by review] B"]), "review");
  assert.equal(consultBy(["  [by review] B"]), "review");
  assert.equal(consultBy(["B", "[by review] C"]), "review");
});

test("dispatch-log stopRows: a CONSULT: relay is a question (no row); the resumed task's finished relay -> one report of the attempt, not of the resumed id", () =>
  withHome((h) => {
    const ts = "2026-12-09T10:06:00.000Z";
    const dispatch = { t: "dispatch", ts, session: "s0", id: TASK_ID, thread: THREAD_ID };
    const consult = { t: "consult", ts, session: "s1", id: TASK_ID, thread: THREAD_ID, answers: ["B"], resumed: RESUMED };
    const f = h.write("t.jsonl", jsonl(completionRelay(TASK_ID, THREAD_ID, "CONSULT: A or B?"), completionRelay(RESUMED, THREAD_ID, "report body")));
    assert.deepEqual(stopRows(claudeEvent({ transcript_path: f, session_id: "s1" }), [dispatch], ts), []); // the question writes nothing; the resumed relay has no attempt yet
    assert.deepEqual(stopRows(claudeEvent({ transcript_path: f, session_id: "s1" }), [dispatch, consult], ts), [{ t: "report", ts, session: "s1", id: TASK_ID, status: "completed" }]);
  }));

// First line as T3 writes it since 2026-12-21: title and thread, no task id.
const threadRelay = (title, status, thread, body) => ({ type: "user", message: { role: "user", content: `Delegated task "${title}" [${status}] in child thread ${thread} (\u2026ab12):\n${body}` } });

test("dispatch-log stopRows: a relay that names only the child thread reports the dispatch on that thread; its earlier CONSULT: turn does not hide the finish; an unknown thread -> nothing", () =>
  withHome((h) => {
    const ts = "2026-12-25T10:06:00.000Z",
      p = (f) => claudeEvent({ transcript_path: f, session_id: "s1" });
    const ledger = [
      { t: "dispatch", ts, session: "s0", id: TASK_ID, thread: THREAD_ID },
      { t: "dispatch", ts, session: "s0", id: "task-b", thread: "thread:b" },
    ];
    const asked = threadRelay('say "x" [a] (b)', "completed", THREAD_ID, "CONSULT: A or B?");
    assert.deepEqual(stopRows(p(h.write("a.jsonl", jsonl(asked))), ledger, ts), []);
    const f = h.write("b.jsonl", jsonl(asked, threadRelay('say "x" [a] (b)', "completed", THREAD_ID, "report"), threadRelay("other", "failed", "thread:b", "report"), threadRelay("other", "completed", "thread:none", "report")));
    assert.deepEqual(stopRows(p(f), ledger, ts), [
      { t: "report", ts, session: "s1", id: TASK_ID, status: "completed" },
      { t: "report", ts, session: "s1", id: "task-b", status: "failed" },
    ]);
    assert.deepEqual(
      stopRows(p(f), [...ledger, { t: "report", ts, session: "s0", id: TASK_ID, status: "closed", reason: "replaced" }], ts).map((r) => r.id),
      ["task-b"],
    ); // closed by the PM: final
  }));

test("dispatch-log stopRows: workers that end together arrive in one message: each relay reports its dispatch; a relay line quoted inside a report's paragraph does not", () =>
  withHome((h) => {
    const ts = "2026-12-25T10:06:00.000Z",
      dispatch = (id) => ({ t: "dispatch", ts, session: "s0", id, thread: `thread:${id}` });
    const one = (id, status, body) => threadRelay(id, status, `thread:${id}`, body).message.content;
    const content = [one("a", "completed", `Done.\n\nThe parser reads:\n${one("d", "failed", "x")}`), one("b", "failed", "Broken."), one("c", "completed", "CONSULT: A or B?")].join("\n\n");
    const f = h.write("m.jsonl", jsonl({ type: "user", message: { role: "user", content } }));
    assert.deepEqual(
      stopRows(claudeEvent({ transcript_path: f, session_id: "s1" }), ["a", "b", "c", "d"].map(dispatch), ts).map((r) => [r.id, r.status]),
      [
        ["a", "completed"],
        ["b", "failed"],
      ],
    );
  }));

test("dispatch-log cancelRows: task_cancel of a resumed task -> the cancelled report of its attempt (the dispatch id); none once that attempt is reported", () => {
  const ts = "2026-12-09T10:07:00.000Z";
  const ledger = [
    { t: "dispatch", ts, session: "s0", id: TASK_ID, thread: THREAD_ID },
    { t: "consult", ts, session: "s1", id: TASK_ID, thread: THREAD_ID, answers: ["B"], resumed: RESUMED },
  ];
  const cancel = { session_id: "s1", tool_name: "mcp__t3-code__task_cancel", tool_input: { reason: "Manager: stop." }, tool_response: JSON.stringify({ taskId: RESUMED, status: "cancel_requested" }) };
  assert.deepEqual(cancelRows(claudeEvent(cancel), ledger, ts), [{ t: "report", ts, session: "s1", id: TASK_ID, status: "cancelled", reason: "Manager: stop." }]);
  assert.deepEqual(cancelRows(claudeEvent(cancel), [...ledger, { t: "report", ts, session: "s1", id: TASK_ID, status: "completed" }], ts), []);
});

test("dispatch-log completions: consult: true only when the T3 relay's first non-empty body line is CONSULT: (a preface line is not read: named limit, the turn end counts as a report)", () =>
  withHome((h) => {
    const f = h.write("t.jsonl", jsonl(completionRelay("a1", THREAD_ID, "\n  CONSULT: A or B?"), completionRelay("a2", THREAD_ID, "Done.\nCONSULT: text inside the report"), completionRelay("a3", THREAD_ID, "report body")));
    assert.deepEqual(completions(f), [
      { id: "a1", status: "completed", consult: true },
      { id: "a2", status: "completed" },
      { id: "a3", status: "completed" },
    ]);
  }));

test("dispatch-log consult: a PM answer (t3_pending_request respond) -> one consult row (answer values, no question text) and one routing consult row by pm; a list or an unknown thread -> nothing", () =>
  withHome((h) => {
    const p = project(h);
    const { taskId, thread, session } = dispatchWorker(h, p);
    assert.equal(respond(h, p, thread, { "Which option?": "B" }).out, "");
    assert.deepEqual(p.ledger().slice(1).map(noTs), [{ t: "consult", session, id: taskId, thread, answers: ["B"] }]);
    assert.equal(fs.readFileSync(p.file, "utf8").includes("Which option?"), false);
    const [dispatch, consult] = rows(ROUTING(h));
    assert.deepEqual([consult.type, consult.task, consult.by, consult.candidate], ["consult", "consult-x", "pm", dispatch.candidate]);
    assert.equal(postTool(h, p, consultPayload("mcp__t3-code__t3_pending_request", { threadId: thread, action: "list" })).out, "");
    respond(h, p, "thread:unknown", { "Q?": "B" });
    assert.equal(p.ledger().length, 2);
    assert.equal(rows(ROUTING(h)).length, 2);
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log consult: a CONSULT-ANSWER send answered by a review worker ([by review]) -> routing consult by review; the send's resumed taskId rides on the consult row", () =>
  withHome((h) => {
    const p = project(h);
    const { taskId, thread, session } = dispatchWorker(h, p);
    send(h, p, thread, "CONSULT-ANSWER: [by review] option A, the diff is clean");
    assert.deepEqual(p.ledger().slice(1).map(noTs), [{ t: "consult", session, id: taskId, thread, answers: ["[by review] option A, the diff is clean"], resumed: RESUMED }]);
    assert.deepEqual(
      rows(ROUTING(h))
        .slice(1)
        .map((r) => [r.type, r.by]),
      [["consult", "review"]],
    );
    assert.equal(p.errors().length, 0);
  }));

test("dispatch-log consult: an unparsable t3_thread_send result -> one hookError row; the consult and routing rows still land, without resumed", () =>
  withHome((h) => {
    const p = project(h);
    const { taskId, thread, session } = dispatchWorker(h, p);
    assert.equal(send(h, p, thread, "CONSULT-ANSWER: B", "not json").rc, 0);
    assert.deepEqual(p.ledger().slice(1).map(noTs), [{ t: "consult", session, id: taskId, thread, answers: ["B"] }]);
    assert.deepEqual(
      rows(ROUTING(h))
        .slice(1)
        .map((r) => [r.type, r.by]),
      [["consult", "pm"]],
    );
    assert.equal(p.errors().length, 1);
  }));

test("dispatch-log stop: a worker's CONSULT: turn end writes no row and the attempt stays open; the resumed task of the PM's send that then finishes -> one report of the attempt", () =>
  withHome((h) => {
    const p = project(h);
    const { taskId, thread } = dispatchWorker(h, p);
    send(h, p, thread, "CONSULT-ANSWER: B");
    stop(h, p, h.write("t.jsonl", jsonl(completionRelay(taskId, thread, "CONSULT: A or B?"))));
    assert.deepEqual(reports(p), []);
    stop(h, p, h.write("t.jsonl", jsonl(completionRelay(taskId, thread, "CONSULT: A or B?"), completionRelay(RESUMED, thread, "report body"))));
    assert.deepEqual(reports(p), [{ t: "report", session: "s1", id: taskId, status: "completed" }]);
    const routed = rows(ROUTING(h)).find((r) => r.type === "report");
    assert.equal(routed.id, taskId);
    assert.equal(routed.task, "consult-x");
  }));

test("dispatch-log post-tool: task_cancel of a PM answer's resumed task -> one cancelled report of the worker's attempt; its routing attempt closes abandoned", () =>
  withHome((h) => {
    const p = project(h);
    const { taskId, thread } = dispatchWorker(h, p);
    send(h, p, thread, "CONSULT-ANSWER: B");
    const cancel = { ...payload("payload-post-tool-delegate-task-wait-8.json"), tool_name: "mcp__t3-code__task_cancel", tool_input: { taskId: RESUMED, reason: "Manager: stop." }, tool_response: JSON.stringify({ taskId: RESUMED, status: "cancel_requested" }) };
    assert.equal(postTool(h, p, cancel).rc, 0);
    assert.deepEqual(p.ledger().slice(2).map(noTs), [{ t: "report", session: cancel.session_id, id: taskId, status: "cancelled", reason: "Manager: stop." }]);
    assert.deepEqual(
      rows(ROUTING(h))
        .slice(-1)
        .map((r) => [r.type, r.task, r.outcome]),
      [["outcome", "consult-x", "abandoned"]],
    );
  }));

test("dispatch-log briefWarnings: one context --work run judges first id and context ids", () =>
  withHome(async (h) => {
    const { briefWarnings } = await import("../lib/dispatch-log.ts");
    const root = path.join(h.home, "proj");
    fs.mkdirSync(path.join(root, "docs", ".agent", "plan"), { recursive: true });
    fs.writeFileSync(path.join(root, "docs", ".agent", ".project-docs"), "", "utf8");
    fs.writeFileSync(path.join(root, "docs", ".agent", "plan", "p.md"), "---\nkind: plan\nstatus: live\none_line: test\n---\n\n## S10 First\n\n## S20 Second\n", "utf8");
    const ok = await briefWarnings(root, "Task: t1\nNodes: plan/p.md#S10 plan/p.md#S20\n");
    assert.equal(ok, "");
    const bad = await briefWarnings(root, "Task: t1\nNodes: plan/p.md#S19 plan/p.md#S29\n");
    assert.match(bad, /First Nodes item `plan\/p\.md#S19` does not resolve to an id'd section or request/);
    assert.match(bad, /did you mean plan\/p\.md#S10/);
    assert.match(bad, /Nodes context id does not resolve.*plan\/p\.md#S29/);
  }));

// One state note per Task: (req:344). preTool(): the PreToolUse payload of a dispatch of `task`, before any result exists.
const preTool = (h, p, task, { tool = "Agent", platform = "claude", extra = {} } = {}) =>
  h.run(hook("dispatch-log.mjs"), ["pre-tool"], {
    platform,
    input: {
      session_id: "s1",
      cwd: p.proj,
      hook_event_name: "PreToolUse",
      tool_name: tool,
      tool_use_id: "u1",
      tool_input: { [tool === "Agent" ? "prompt" : "task"]: `Role: implementer\nTask: ${task}\nKind: bounded\n` },
      ...extra,
    },
  });
const ledgerRows = (p, ...list) => fs.writeFileSync(p.file, list.map((r) => `${JSON.stringify(r)}\n`).join(""));
const RUNNING = { t: "dispatch", ts: "2026-12-14T00:00:00.000Z", session: "s0", tool: "Agent", id: "w-1", task: "busy", role: "implementer", nodes: [] };

// worker.limit: PMs + running workers of the project. The dispatching session is one PM; a msg row counts its session for 60 min.
const WORKER = (id, task, session = "s1") => ({ t: "dispatch", ts: "2026-12-29T08:00:00.000Z", session, tool: "Agent", id, task, role: "implementer", nodes: [] });
const REPORT = (id) => ({ t: "report", ts: "2026-12-29T09:00:00.000Z", id, status: "completed" });
const MSG = (session, minutesAgo) => ({ t: "msg", key: `${session}.k`, session, ts: new Date(Date.now() - minutesAgo * 60_000).toISOString(), reqs: null });
const limitCli = (h, ...args) => {
  const [cmd, ...pre] = tool("config");
  return h.exec(cmd, [...pre, ...args]);
};
const setLimit = (h, p, n) => limitCli(h, "set", `worker.limit.${canonPath(p.proj)}`, String(n));
const reasonOf = (r) => JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason;

test("dispatch-log limit: unset -> allowed; under the limit -> allowed; at it -> refused, naming the limit, the count and the running workers", () =>
  withHome((h) => {
    const p = project(h);
    ledgerRows(p, WORKER("w-1", "alpha"), WORKER("w-2", "beta"));
    assert.equal(preTool(h, p, "gamma").out, ""); // no limit
    assert.equal(setLimit(h, p, 4).rc, 0);
    assert.equal(preTool(h, p, "gamma").out, ""); // 1 PM + 2 workers < 4
    assert.equal(setLimit(h, p, 3).rc, 0);
    const r = preTool(h, p, "gamma");
    assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, "deny");
    assert.match(reasonOf(r), /^Project limit reached: worker\.limit 3, 3 in use \(1 PMs \+ 2 workers\)\. Running workers:\n- alpha w-1, started 2026-12-29T08:00:00\.000Z\n- beta w-2, started 2026-12-29T08:00:00\.000Z\n/);
  }));

test("dispatch-log limit: a reported worker frees its place", () =>
  withHome((h) => {
    const p = project(h);
    setLimit(h, p, 2);
    ledgerRows(p, WORKER("w-1", "alpha"));
    assert.match(reasonOf(preTool(h, p, "gamma")), /2 in use \(1 PMs \+ 1 workers\)/);
    ledgerRows(p, WORKER("w-1", "alpha"), REPORT("w-1"));
    assert.equal(preTool(h, p, "gamma").out, "");
  }));

test("dispatch-log limit: a second PM counts with a msg row under 60 min old, not at 61 min; an old one with a running worker counts", () =>
  withHome((h) => {
    const p = project(h);
    setLimit(h, p, 2);
    ledgerRows(p, MSG("s2", 59));
    assert.match(reasonOf(preTool(h, p, "gamma")), /2 in use \(2 PMs \+ 0 workers\)/);
    ledgerRows(p, MSG("s2", 61));
    assert.equal(preTool(h, p, "gamma").out, "");
    ledgerRows(p, MSG("s2", 61), WORKER("w-2", "beta", "s2"));
    assert.match(reasonOf(preTool(h, p, "gamma")), /3 in use \(2 PMs \+ 1 workers\)/);
  }));

test("dispatch-log limit: a msg row's 8-character session prefix is the same PM as the full id; a longer or unrelated 8-character id is another PM", () =>
  withHome((h) => {
    const p = project(h);
    const FULL = "pm-a1b2c-main-session";
    setLimit(h, p, 2);
    ledgerRows(p, MSG("pm-a1b2c", 1));
    assert.equal(preTool(h, p, "gamma", { extra: { session_id: FULL } }).out, ""); // one PM: count 1 < 2
    ledgerRows(p, MSG("pm-a1b2c-other-session", 1));
    assert.match(reasonOf(preTool(h, p, "gamma", { extra: { session_id: FULL } })), /2 in use \(2 PMs \+ 0 workers\)/);
    ledgerRows(p, MSG("abcdef12", 1));
    assert.match(reasonOf(preTool(h, p, "gamma", { extra: { session_id: FULL } })), /2 in use \(2 PMs \+ 0 workers\)/);
  }));

test("dispatch-log limit: a limit lowered under the running count -> refused, the count names every PM and worker", () =>
  withHome((h) => {
    const p = project(h);
    ledgerRows(p, WORKER("w-1", "alpha"), WORKER("w-2", "beta"), WORKER("w-3", "gamma-2"));
    setLimit(h, p, 10);
    assert.equal(preTool(h, p, "delta").out, ""); // 4 < 10
    setLimit(h, p, 2);
    assert.match(reasonOf(preTool(h, p, "delta")), /worker\.limit 2, 4 in use \(1 PMs \+ 3 workers\)/);
  }));

test("dispatch-log limit: another project's workers and PMs do not count", () =>
  withHome((h) => {
    const p = project(h);
    const other = project(h, { name: "other" });
    ledgerRows(other, WORKER("w-1", "alpha"), WORKER("w-2", "beta", "s2"), MSG("s3", 1));
    setLimit(h, p, 2);
    assert.equal(preTool(h, p, "gamma").out, "");
  }));

test("dispatch-log limit: a key written by hand with backslashes and a lower-case drive matches the project", () =>
  withHome((h) => {
    const p = project(h);
    ledgerRows(p, WORKER("w-1", "alpha"));
    const odd = p.proj.replace(/\//g, "\\").replace(/^([A-Z]):/, (_, d) => `${d.toLowerCase()}:`); // on POSIX no drive: the same path with backslashes
    h.write(".agent-pm-kit/delegation-orchestrator/config.json", { "worker.limit": { [odd]: 2 } });
    assert.match(reasonOf(preTool(h, p, "gamma")), /worker\.limit 2, 2 in use \(1 PMs \+ 1 workers\)/);
  }));

test("dispatch-log pre-tool: a Task with a running dispatch is denied on every dispatch tool, naming that dispatch; another Task passes", () =>
  withHome((h) => {
    const p = project(h);
    ledgerRows(p, RUNNING);
    for (const [tool, platform] of [
      ["Agent", "claude"],
      ["mcp__t3-code__delegate_task", "claude"],
      ["mcp__t3_code_direct__delegate_task", "codex"],
    ]) {
      const r = preTool(h, p, "busy", { tool, platform });
      const out = JSON.parse(r.out).hookSpecificOutput;
      assert.equal(out.hookEventName, "PreToolUse");
      assert.equal(out.permissionDecision, "deny", tool);
      assert.match(out.permissionDecisionReason, /^Task: busy already has a running dispatch w-1 [^\n]*$/);
      assert.equal(preTool(h, p, "free", { tool, platform }).out, "");
    }
    assert.equal(p.ledger().length, 1); // judges only
    assert.deepEqual(p.errors(), []);
  }));

test("dispatch-log pre-tool: an ended worker (any report status) does not block its continuation, nor does a completion the transcript holds before Stop records it", () =>
  withHome((h) => {
    const p = project(h);
    for (const status of ["completed", "failed", "cancelled", "closed"]) {
      ledgerRows(p, RUNNING, { t: "report", id: "w-1", status });
      assert.equal(preTool(h, p, "busy").out, "", status);
    }
    ledgerRows(p, { ...RUNNING, id: TASK_ID });
    const t = transcript(h);
    assert.notEqual(preTool(h, p, "busy").out, "");
    assert.equal(preTool(h, p, "busy", { extra: { transcript_path: t } }).out, "");
  }));

test("dispatch-log pre-tool: no ledger, no Task: name or a worker session -> allowed; a malformed payload -> one hookError row, allowed", () =>
  withHome((h) => {
    const bare = project(h, { corpus: false });
    assert.equal(preTool(h, bare, "busy").out, "");
    const p = project(h);
    ledgerRows(p, RUNNING, { ...RUNNING, id: "w-2", task: null });
    assert.equal(preTool(h, p, "busy with spaces").out, "");
    assert.equal(preTool(h, p, "busy", { extra: { agent_id: "sub" } }).out, "");
    assert.deepEqual(p.errors(), []);
    const r = h.run(hook("dispatch-log.mjs"), ["pre-tool"], { input: "{" });
    assert.equal(r.rc, 0);
    assert.equal(r.out, "");
    assert.equal(p.errors().length, 1);
  }));

test("dispatch-log: a T3 task_cancel deletes the task's state note; another task's note stays", () =>
  withHome((h) => {
    const p = project(h);
    const base = payload("payload-post-tool-agent-background-1.json");
    postTool(h, p, { ...base, tool_response: { ...base.tool_response, agentId: CANCELLED }, tool_input: { ...base.tool_input, prompt: "Role: implementer\nTask: cxl\nKind: bounded\n\nbody" } });
    const dir = `.agent-pm-kit/state-notes/${rows(ROUTING(h))[0].project.replace(/[^A-Za-z0-9]/g, "-")}`;
    const [note, other] = [h.write(`${dir}/cxl.md`, "x"), h.write(`${dir}/other.md`, "x")];
    assert.equal(postTool(h, p, cancelPayload()).rc, 0);
    assert.deepEqual([fs.existsSync(note), fs.existsSync(other)], [false, true]);
    assert.deepEqual(p.errors(), []);
  }));

test("dispatch-log stop: an outcome recorded before the worker's report reaches the ledger keeps the note; the Stop that records the report deletes it", () =>
  withHome((h) => {
    const p = project(h);
    const { taskId, thread } = dispatchWorker(h, p);
    const { project: root, task } = rows(ROUTING(h))[0];
    const note = h.write(`.agent-pm-kit/state-notes/${root.replace(/[^A-Za-z0-9]/g, "-")}/${task}.md`, "x");
    const [routeLog, ...pre] = tool("route_log");
    const record = h.exec(routeLog, [...pre, "outcome", task, "--outcome", "done", "--project", p.proj]);
    assert.equal(record.rc, 0, record.err);
    assert.equal(fs.existsSync(note), true);
    stop(h, p, h.write("t.jsonl", jsonl(completionRelay(taskId, thread, "report body"))));
    assert.equal(fs.existsSync(note), false);
  }));

// ---- billing errors: a dispatched worker's failure -> its account on stop

const ACCOUNT_UUID = "uuid-default";
const LOGIN = createHash("sha256").update(ACCOUNT_UUID).digest("hex").slice(0, 12); // the account key of a login (account-core.ts header)
const PLAN_ENDED = "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead"; // as recorded 2026-12-17
const NOT_INCLUDED = "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.";
const LAST = "\n\nLast assistant message before the run failed:\n\n";
const relayOf = (thread, body, status = "failed") => ({ type: "user", message: { role: "user", content: `Delegated task "billing x" [${status}] in child thread ${thread} (…9dee):\n${body}` } });
const accountsJson = (h) => JSON.parse(fs.readFileSync(path.join(h.state, "accounts.json"), "utf8")).accounts;

/** A project with one running delegate_task dispatch on `provider`, whose Claude account is logged in on this host. policy: the account's entry before. */
function billed(h, { provider = "claudeAgent", model = "claude-haiku-5-5", brief = CONSULT_BRIEF, policy = {} } = {}) {
  const p = project(h);
  assert.equal(spawnSync("git", ["init", "-q", p.proj]).status, 0);
  h.write(".claude/settings.json", "{}");
  h.write(".claude.json", { oauthAccount: { accountUuid: ACCOUNT_UUID } });
  h.write(".agent-pm-kit/accounts.json", { accounts: { [LOGIN]: { t3_provider: "claudeAgent", ...policy } } });
  const d = delegatePayload(brief);
  d.tool_input = { ...d.tool_input, target: { providerInstanceId: provider, model } };
  assert.equal(postTool(h, p, d).rc, 0);
  const { taskId, childThreadId } = JSON.parse(d.tool_response[0].text);
  const end = (body, status) => stop(h, p, h.write("t.jsonl", jsonl(relayOf(childThreadId, body, status))));
  return { p, taskId, thread: childThreadId, end, reports: () => p.ledger().filter((r) => r.t === "report") };
}

for (const [name, target, error, acct, account] of [
  ["Claude", {}, PLAN_ENDED, LOGIN, "default"],
  ["Codex", { provider: "codex", model: "gpt-6.2-sol" }, NOT_INCLUDED, "codex", "codex"],
])
  test(`dispatch-log stop: a ${name} worker that fails on a billing error -> one report row, its account on a permanent stop, one notice; read again -> nothing`, () =>
    withHome((h) => {
      const w = billed(h, target);
      const body = `${error}${LAST}${error}`;
      const first = w.end(body);
      assert.equal(first.rc, 0, first.err);
      const out = JSON.parse(first.out);
      assert.equal(out.decision, "block");
      for (const part of [error, `Account ${account} (${acct})`, `accounts "${account}" --policy pace`]) assert.ok(out.reason.includes(part), `${part}\n${out.reason}`);
      assert.deepEqual(w.reports().map(noTs), [{ t: "report", session: "s1", id: w.taskId, status: "failed", reason: error }]);
      assert.deepEqual(accountsJson(h)[acct], { ...(acct === LOGIN ? { t3_provider: "claudeAgent" } : {}), policy: "stop" });
      const file = fs.readFileSync(path.join(h.state, "accounts.json"), "utf8");
      assert.equal(w.end(body).out, "");
      assert.equal(w.reports().length, 1);
      assert.equal(fs.readFileSync(path.join(h.state, "accounts.json"), "utf8"), file);
      assert.deepEqual(w.p.errors(), []);
    }));

test("dispatch-log stop: limits, overload, login failures and texts that mention billing change no policy and give no notice", () =>
  withHome((h) => {
    for (const [body, status] of [
      [`Claude API rate limit reached. Try again later.${LAST}You've hit your 5-hour limit · resets 3am (Asia/Taipei) · out of usage credits`],
      ["You've hit your weekly limit · resets Dec 4, 3am (Asia/Taipei)"],
      ["You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 5:24 AM."],
      ["Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h2m1s."],
      ["Claude API is overloaded (529). Try again shortly."],
      ["Failed to authenticate. API Error: 403 Attention Required! | Cloudflare"],
      ["Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"],
      [`The detector now matches this text:\n${PLAN_ENDED}`], // a failed run without an error item: the relay holds the worker's own text
      [`${PLAN_ENDED}\nThat is the message the detector matches.`],
      [`Claude Code process exited with code 1.${LAST}${PLAN_ENDED}`], // the worker's last words, not the failure
      [PLAN_ENDED, "completed"],
    ]) {
      fs.rmSync(path.join(h.home, "proj"), { recursive: true, force: true });
      const w = billed(h),
        before = accountsJson(h),
        r = w.end(body, status);
      assert.equal(r.out, "", body);
      assert.deepEqual(accountsJson(h), before, body);
      assert.deepEqual(w.reports().map(noTs), [{ t: "report", session: "s1", id: w.taskId, status: status ?? "failed" }], body);
    }
  }));

test("dispatch-log stop: a billing failure on an account already on stop keeps its entry, end included, and gives no notice; an expired stop is set again", () =>
  withHome((h) => {
    const until = Math.trunc(Date.now() / 1000) + 3600;
    const live = { policy: "stop", policy_until: until, policy_end: "even" };
    let w = billed(h, { policy: live });
    assert.equal(w.end(PLAN_ENDED).out, "");
    assert.deepEqual(accountsJson(h)[LOGIN], { t3_provider: "claudeAgent", ...live });
    assert.equal(w.reports().length, 1);
    fs.rmSync(path.join(h.home, "proj"), { recursive: true, force: true });
    w = billed(h, { policy: { ...live, policy_until: until - 7200 } });
    assert.match(w.end(PLAN_ENDED).out, /now on policy stop/);
    assert.deepEqual(accountsJson(h)[LOGIN], { t3_provider: "claudeAgent", policy: "stop" });
  }));

test("dispatch-log stop: a billing failure of a dispatch with no known account -> the notice only", () =>
  withHome((h) => {
    for (const o of [{ brief: "Role: implementer\nTask: no-kind\n\nbody" }, { provider: "claudeAgent_other" }]) {
      fs.rmSync(path.join(h.home, "proj"), { recursive: true, force: true });
      const w = billed(h, o),
        before = accountsJson(h);
      assert.match(JSON.parse(w.end(PLAN_ENDED).out).reason, /Its account is not known, so no policy was changed/);
      assert.deepEqual(accountsJson(h), before);
      assert.equal(w.end(PLAN_ENDED).out, "");
    }
  }));

test("dispatch-log stop: accounts.json locked -> the report row stays, the notice says the account was not stopped", () =>
  withHome((h) => {
    const w = billed(h);
    fs.writeFileSync(path.join(h.state, "accounts.json.lock"), String(process.pid));
    assert.match(JSON.parse(w.end(PLAN_ENDED).out).reason, /could not be stopped \(lock busy/);
    assert.equal(accountsJson(h)[LOGIN].policy, undefined);
    assert.equal(w.reports().length, 1);
    assert.equal(w.p.errors()[0].hook, "dispatch-log billing");
  }));

test("dispatch-log post-tool: a waited delegate_task that fails on a billing error stops the account in the same call", () =>
  withHome((h) => {
    const w = billed(h);
    const waited = (id, status, summary) =>
      postTool(
        h,
        w.p,
        waitedPayload((x) => ({ ...x, taskId: id, status, summary }), { task: `Task: ${id}\nKind: bounded\nNodes: plan/x.md#S1\n\nbody`, target: { providerInstanceId: "claudeAgent", model: "claude-haiku-5-5" } }),
      );
    waited("task-done", "completed", PLAN_ENDED); // a finished worker's report
    assert.equal(accountsJson(h)[LOGIN].policy, undefined);
    assert.equal(w.reports().find((x) => x.id === "task-done").reason, undefined);
    const r = waited("task-waited", "failed", `${PLAN_ENDED}${LAST}x`);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /Account default .* is now on policy stop/);
    assert.equal(accountsJson(h)[LOGIN].policy, "stop");
    assert.equal(w.reports().find((x) => x.id === "task-waited").reason, PLAN_ENDED);
  }));

test("completions: the failure message of a failed native Agent and of a failed T3 run", () =>
  withHome((h) => {
    const [note] = records("task-notification.jsonl");
    const native = { ...note, message: { ...note.message, content: `<task-notification>\n<task-id>a1</task-id>\n<status>failed</status>\n<summary>Agent "say "x" failed" failed: Agent terminated early due to an API error: ${PLAN_ENDED}</summary>\n<note>n</note>\n</task-notification>` } };
    const plain = { ...native, message: { ...native.message, content: native.message.content.replace('say "x" failed', "probe").replace("a1", "a2") } };
    const noted = relayOf("thread:b", `Requested model haiku; the provider reported running claude-haiku-5-5.\n\n${PLAN_ENDED}${LAST}bye`);
    const got = completions(h.write("t.jsonl", jsonl(native, plain, noted)));
    assert.deepEqual(got.slice(1), [
      { id: "a2", status: "failed", error: PLAN_ENDED },
      { id: "thread:b", status: "failed", error: PLAN_ENDED },
    ]);
    assert.equal(got[0].status, "failed");
  }));

test("isBillingError: the messages each platform has for an ended plan, a payment due or no credit", () => {
  for (const m of [
    PLAN_ENDED,
    "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)",
    "Claude Code can't use your Claude subscription, usually because your organization's payment is past due, its plan has ended, or you don't have a seat that includes Claude Code · Ask an owner of your organization to check the plan at https://claude.ai/admin-settings/billing and your seat at https://claude.ai/admin-settings/members",
    "Claude Code isn't included in your plan · Upgrade to Pro to keep going: https://claude.ai/upgrade (if you just paid, try again shortly)",
    "Credit balance is too low",
    "Credit balance too low · Add funds: https://platform.claude.com/settings/billing",
    NOT_INCLUDED,
    "unexpected status 402 Payment Required: body, url: https://chatgpt.com/backend-api/codex/responses",
  ])
    assert.equal(isBillingError(m), true, m);
  for (const m of [
    null,
    "",
    "Quota exceeded. Check your plan and billing details.",
    "Your workspace is out of credits. Add credits to continue.",
    "You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again later.",
    "unexpected status 429 Too Many Requests: 402 Payment Required",
    "Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted",
  ])
    assert.equal(isBillingError(m), false, String(m));
});

// ---- worker cost: `cost` on the report row, one block per report

const workerRows = (brief, tok) => [
  { type: "user", timestamp: "2026-12-25T10:00:00.000Z", message: { role: "user", content: brief } },
  ...[
    ["Read", tok],
    ["Edit", 3 * tok],
  ].map(([name, n], i) => ({ type: "assistant", timestamp: `2026-12-25T10:00:${i + 1}0.000Z`, requestId: `r${i}`, cwd: "/wt", message: { id: `m${i}`, model: "claude-haiku-5-5", usage: { input_tokens: n }, content: [{ type: "tool_use", id: `u${i}`, name, input: { file_path: "a.py" } }] } })),
];
const threadOf = (id) => `thread:delegated-task:${id}`;
const dispatched = (id, more = {}) => ({ t: "dispatch", ts: "2026-12-25T09:59:00.000Z", session: "s1", tool: "delegate_task", id, thread: threadOf(id), task: `task-${id}`, role: "implementer", nodes: [], model: "m", ...more });
const relays = (...ids) => ids.map((id) => `Delegated task "x" [completed] in child thread ${threadOf(id)} (…9dee):\nreport`).join("\n\n");
/** A PM project with the dispatch rows given; workers {id: input tokens of the first response, three times that in the second}: Claude T3 workers with a transcript here. */
function costed(h, dispatches, workers = {}) {
  const p = project(h),
    pm = h.write(".claude/projects/p/s1.jsonl", jsonl({ type: "user", message: { role: "user", content: "hello" } }));
  fs.writeFileSync(p.file, jsonl(...dispatches));
  for (const [id, tok] of Object.entries(workers)) h.write(`.claude/projects/w/sess-${id}.jsonl`, jsonl(...workerRows(`Role: implementer\nTask: task-${id}\n`, tok)));
  h.write(".agent-pm-kit/session-acct.jsonl", jsonl(...Object.keys(workers).map((id) => ({ t: 1, session_id: `sess-${id}`, thread: threadOf(id) }))));
  const submit = (prompt) => {
    const r = h.run(hook("dispatch-log.mjs"), ["prompt"], { input: { session_id: "s1", transcript_path: pm, cwd: p.proj, hook_event_name: "UserPromptSubmit", prompt, prompt_id: "q" } });
    assert.equal(r.rc, 0, r.err);
    return r.out && JSON.parse(r.out).hookSpecificOutput;
  };
  const end = (text) => stop(h, p, h.write("t.jsonl", jsonl({ type: "user", message: { role: "user", content: text } }))).out;
  return { p, submit, end, reports: () => p.ledger().filter((r) => r.t === "report") };
}

test("dispatch-log prompt: two workers ending in one message -> a report row with cost and a block each, once; Stop adds nothing", () =>
  withHome((h) => {
    const w = costed(h, [dispatched("a"), dispatched("b")], { a: 1000, b: 2000 }),
      out = w.submit(relays("a", "b"));
    assert.equal(out.hookEventName, "UserPromptSubmit");
    assert.deepEqual(
      out.additionalContext.split("\n").filter((l) => l.startsWith("cost ")),
      [
        "cost task-a (implementer, claude-haiku-5-5, 2 resp, D 4K, $0.00, 0.3 min (wait 0.0)): I 1r 1K 25% 0.2m (wait 0.0m) | E 1r 3K 75% 0.2m (wait 0.0m) | T - | G - | W -",
        "cost task-b (implementer, claude-haiku-5-5, 2 resp, D 8K, $0.00, 0.3 min (wait 0.0)): I 1r 2K 25% 0.2m (wait 0.0m) | E 1r 6K 75% 0.2m (wait 0.0m) | T - | G - | W -",
      ],
    );
    assert.deepEqual(
      w.reports().map((r) => [r.id, r.status, r.cost.total.tok, r.cost.stages.I.tok, r.cost.stages.E.tok]),
      [
        ["a", "completed", 4000, 1000, 3000],
        ["b", "completed", 8000, 2000, 6000],
      ],
    );
    const before = fs.readFileSync(w.p.file, "utf8");
    assert.deepEqual([w.submit(relays("a", "b")), w.end(relays("a", "b"))], ["", ""]);
    assert.equal(fs.readFileSync(w.p.file, "utf8"), before);
    assert.deepEqual(w.p.errors(), []);
  }));

test("dispatch-log prompt: a native agent's notification -> its transcript beside the PM's", () =>
  withHome((h) => {
    const w = costed(h, [dispatched("n1", { tool: "Agent", thread: undefined })]);
    h.write(".claude/projects/p/s1/subagents/agent-n1.jsonl", jsonl(...workerRows("Role: implementer\n", 1000)));
    assert.match(w.submit('<task-notification>\n<task-id>n1</task-id>\n<status>completed</status>\n<summary>Agent "x" completed</summary>\n</task-notification>').additionalContext, /cost task-n1 .*D 4K/);
    assert.equal(w.reports()[0].cost.stages.I.tok, 1000);
  }));

test("dispatch-log prompt: text that is no completion, a question, or an undispatched id writes and says nothing", () =>
  withHome((h) => {
    const w = costed(h, [dispatched("a")], { a: 1000 });
    for (const text of ["hello", `see: ${relays("a")}`, relays("a").replace(/report$/, "CONSULT: which?"), relays("other")]) assert.equal(w.submit(text), "", text);
    assert.equal(w.p.ledger().length, 1);
  }));

test("dispatch-log prompt: a worker without stages names its platform; one nothing is known of gets its row alone", () =>
  withHome((h) => {
    const w = costed(h, [dispatched("c"), dispatched("u")]),
      candidate = { model: "m", effort: "high", harness: "codex", budget: "codex" };
    h.write(".agent-pm-kit/routing/log.jsonl", jsonl({ v: 1, type: "dispatch", t: 1, task: "task-c", kind: "bounded", candidate, chain: [], session: "s1", src: "hook", id: "c" }));
    const { additionalContext } = w.submit(relays("c", "u"));
    assert.match(additionalContext, /cost task-c .*: stages: not derivable \(codex\)/);
    assert.doesNotMatch(additionalContext, /task-u/);
    assert.deepEqual(
      w.reports().map(({ id, cost }) => [id, cost?.platform, cost?.stages]),
      [
        ["c", "codex", null],
        ["u", undefined, undefined],
      ],
    );
  }));

test("dispatch-log: an unreadable worker transcript costs the figures, not the report row", () =>
  withHome((h) => {
    const w = costed(h, [dispatched("a")], { a: 1000 }),
      file = path.join(h.home, ".claude/projects/w/sess-a.jsonl");
    fs.rmSync(file);
    fs.mkdirSync(file); // reading it fails
    assert.equal(w.submit(relays("a")), "");
    assert.deepEqual(
      w.reports().map(({ id, status, cost }) => [id, status, cost]),
      [["a", "completed", undefined]],
    );
    assert.equal(w.p.errors()[0].hook, "dispatch-log cost");
  }));

test("dispatch-log stop: a completion no prompt event carried -> the row with its cost, no block; other lines stay byte for byte", () =>
  withHome((h) => {
    const w = costed(h, [dispatched("a")], { a: 1000 }),
      other = '{"t":"msg",  "key":"k"}';
    fs.appendFileSync(w.p.file, `${other}\n`);
    assert.equal(w.end(relays("a")), "");
    assert.equal(w.reports()[0].cost.total.tok, 4000);
    assert.equal(fs.readFileSync(w.p.file, "utf8").split("\n")[1], other);
  }));

test("dispatch-log post-tool: a cancelled worker's tokens were spent -> cost on its row and the block", () =>
  withHome((h) => {
    const w = costed(h, [dispatched(CANCELLED)]);
    h.write(".agent-pm-kit/session-acct.jsonl", jsonl({ t: 1, session_id: "sess-x", thread: threadOf(CANCELLED) }));
    h.write(".claude/projects/w/sess-x.jsonl", jsonl(...workerRows("Role: implementer\n", 1000)));
    const r = postTool(h, w.p, cancelPayload());
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /cost task-\S+ .*D 4K/);
    assert.deepEqual(
      w.reports().map((x) => [x.status, x.cost.total.tok]),
      [["cancelled", 4000]],
    );
  }));

/** One billing failure of a dispatched Claude worker whose transcript is here, not yet reported. */
function failing(h) {
  const w = billed(h),
    relay = relayOf(w.thread, PLAN_ENDED).message.content;
  h.write(".agent-pm-kit/session-acct.jsonl", jsonl({ t: 1, session_id: "sess-f", thread: w.thread }));
  h.write(".claude/projects/w/sess-f.jsonl", jsonl(...workerRows("Role: implementer\n", 1000)));
  const transcript = h.write("t.jsonl", jsonl({ type: "user", message: { role: "user", content: relay } }));
  const input = (mode) => ({ session_id: "s1", transcript_path: transcript, cwd: w.p.proj, ...(mode === "prompt" ? { hook_event_name: "UserPromptSubmit", prompt: relay, prompt_id: "q" } : { hook_event_name: "Stop", stop_hook_active: false }) });
  return { ...w, input };
}
const count = (text, part) => text.split(part).length - 1;

test("dispatch-log: a failed completion read at the prompt and again at Stop -> one row, one billing stop, one block", () =>
  withHome((h) => {
    const w = failing(h),
      run = (mode) => h.run(hook("dispatch-log.mjs"), [mode], { input: w.input(mode) }).out;
    const said = run("prompt");
    assert.deepEqual([count(said, "is now on policy stop"), count(said, "\\ncost ")], [1, 1], said);
    assert.equal(accountsJson(h)[LOGIN].policy, "stop");
    h.write(".agent-pm-kit/accounts.json", { accounts: { [LOGIN]: { t3_provider: "claudeAgent" } } }); // the plan is paid: a second stop would show
    assert.equal(run("stop"), "");
    assert.equal(accountsJson(h)[LOGIN].policy, undefined);
    assert.equal(w.reports().length, 1);
  }));

test("dispatch-log: the prompt and Stop hooks at the same moment on one completion -> one row, one notice, one block", () =>
  withHome((h) => {
    const w = failing(h),
      lock = lockOf(w.p);
    fs.writeFileSync(lock, ""); // both hooks read the ledger, then wait here
    const script = h.write(
      "both.mjs",
      `
import { spawn } from "node:child_process";
import fs from "node:fs";
for (const [mode, input] of ${JSON.stringify(["prompt", "stop"].map((m) => [m, w.input(m)]))}) {
  const c = spawn(process.execPath, [${JSON.stringify(hook("dispatch-log.mjs"))}, mode, "--platform", "claude"], { stdio: ["pipe", "inherit", "inherit"] });
  c.stdin.end(JSON.stringify(input));
}
setTimeout(() => fs.rmSync(${JSON.stringify(lock)}, { force: true }), 1200); // inside a hook's 2 s wait for the lock
`,
    );
    const { out: said, err } = h.exec(process.execPath, [script]);
    assert.deepEqual([w.reports().length, count(said, "is now on policy stop"), count(said, "\\ncost ")], [1, 1, 1], said + err);
    assert.equal(w.reports()[0].cost.total.tok, 4000);
    assert.deepEqual(w.p.errors(), []);
  }));

for (const [platform, event, payloadOf] of [
  [
    "codex",
    "UserPromptSubmit",
    (h, p, prompt) => ({
      session_id: "s1",
      turn_id: "t2",
      cwd: p.proj,
      prompt,
      transcript_path: h.write("rollout-x.jsonl", jsonl({ timestamp: "2026-12-25T09:00:00.000Z", type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", id: "i", content: [{ type: "text", text: "hello" }] } } })),
    }),
  ],
  [
    "antigravity",
    "PreInvocation",
    (h, p, prompt) => ({
      conversationId: "s1",
      rootConversationId: "s1",
      invocationNum: 0,
      cwd: p.proj,
      modelName: "gemini-4-neon-medium",
      workspacePaths: [p.proj],
      lastUserInput: `<user_request>\n${prompt}\n</user_request>`,
      transcriptPath: h.write("brain/s1/.system_generated/logs/transcript_full.jsonl", jsonl({ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>\nhello\n</USER_REQUEST>", created_at: "2026-12-25T09:00:00.000Z" })),
    }),
  ],
])
  test(`dispatch-log prompt on ${platform}: its hook definition carries the mode -> row and block`, () =>
    withHome((h) => {
      const w = costed(h, [dispatched("a")], { a: 1000 }),
        r = h.run(hook("run.mjs"), [event], { platform, input: payloadOf(h, w.p, relays("a")) });
      assert.match(r.out, /cost task-a .*D 4K/, r.err);
      assert.equal(w.reports()[0].cost.total.tok, 4000);
    }));

test("cursor dispatch -> grok harness and budget; effort under either option id, else the brief's, else ?", () =>
  withHome((h) => {
    const row = (options, brief = "Task: t") => hookRow({ t: 1, brief, kind: "bounded", model: "grok-4.7", provider: "cursor", options, id: "a" }, h.home).candidate;
    assert.deepEqual(row({ reasoning_effort: "medium" }), { model: "grok-4.7", effort: "medium", harness: "grok", budget: "grok" });
    assert.equal(row({ effort: "high" }).effort, "high");
    assert.equal(row({}, "Task: t\nEffort: low").effort, "low");
    assert.equal(row({}).effort, "?");
  }));
