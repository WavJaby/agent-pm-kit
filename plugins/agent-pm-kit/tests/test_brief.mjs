// SPDX-License-Identifier: MIT
// lib/brief.ts, lib/sticky.ts and the worker tags of lib/quota/lib.ts: which prompt is a worker brief and what its header lines say. Expected values are literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBrief } from "../lib/brief.ts";
import { briefCore, isWorker, workerTags } from "../lib/quota/lib.ts";
import { isBrief, stripSenderHeader } from "../lib/sticky.ts";

const SENDER = '[T3 Code: the agent in T3 thread "pm-1" sent this message, not the user.]';
const BRIEF = "Act as the reviewer sub-agent for this task.\n\nTask: x";
const table = (fn, rows) => {
  for (const [text, want] of rows) assert.deepEqual(fn(text), want, JSON.stringify(text));
};

test("isBrief: the role preamble or a whole `Role: <role>` line at the start", () =>
  table(isBrief, [
    ["Act as the implementer sub-agent for this task.\n\nTask: x", true],
    ["Role: implementer\nTask: x", true],
    ["Role: tester", true],
    ["  Role: designer\r\nx", true],
    ["Act as the reviewer and check this", false],
    ["Role: boss\nx", false],
    ["Role: implementer and more", false],
    ["Role: of the work\nx", false],
    ["x\nRole: tester", false],
    ["hello", false],
    ["", false],
  ]));

test("stripSenderHeader: the one leading T3 sender line goes, anything else stays", () => {
  table(stripSenderHeader, [
    [`${SENDER}\n\n${BRIEF}`, `\n${BRIEF}`],
    [SENDER.replace("pm-1", "") + "\nRole: tester", "Role: tester"],
    [`  ${SENDER}\r\nhello`, "hello"],
  ]);
  for (const kept of [SENDER, `${SENDER} \nhello`, `Owner note.\n${SENDER}\nhello`, `${SENDER.replace("pm-1", 'a"b')}\nhello`, "no sender\nline", ""]) assert.equal(stripSenderHeader(kept), kept, kept);
});

test("parseBrief: a value is its whole line; a placeholder, prose, indentation or another case is none; the first line counts", () => {
  const field = (name, rows) => table((s) => parseBrief(s)[name], rows);
  assert.deepEqual(parseBrief("Role: researcher\nTask: x\nKind: research\nNodes: A B\nEffort: high\n\nbody"), { role: "researcher", task: "x", kind: "research", nodes: ["A", "B"], effort: "high" });
  field("task", [
    ["Task: x\r\nbody", "x"],
    ["Task: <task>", null],
    ["Task: what can be turned off", null],
    ["Task:x", null],
    ["Task: x  ", "x"],
    ["  Task: x", null],
    ["task: x", null],
    ["Task: a\nTask: b", "a"],
    ["Task:", null],
    ["Task: a/b#c", "a/b#c"],
  ]);
  field("kind", [
    ["Task: x\nKind: bounded", "bounded"],
    ["Kind: bounded\r\n", "bounded"],
    ["Kind: <kind>", null],
    ["Kind: of the work is prose", null],
    ["Kind:bounded", null],
    ["Kind: review  ", "review"],
    ["x\n  Kind: review", null],
    ["Kind: a\nKind: b", "a"],
  ]);
  field("role", [
    ["Role: tester  \r\nTask: t", "tester"],
    ["x\nRole: reviewer\ny", "reviewer"],
    ["Role: reviewer\nRole: tester", "reviewer"], // any other value: implementer
    ...["Role: researcher and more", "Role: Researcher", "Role: boss", "Role:reviewer", "  Role: designer", "role: designer", "Role: <role>", ""].map((s) => [s, "implementer"]),
  ]);
  field("effort", [
    ["Effort: low\r\n", "low"],
    ["Effort: xhigh\n", "xhigh"],
    ["Effort: high max", null],
    ["Effort:", null],
  ]);
});

test("isWorker: the session's recorded thread decides alone; without one, a brief behind the sender line", () => {
  const rows = [
    [undefined, BRIEF, true],
    [undefined, `${SENDER}\n\n${BRIEF}`, true],
    [undefined, `${SENDER}\n\nReview it.`, false],
    [undefined, `Owner note.\n${SENDER}\n\n${BRIEF}`, false],
    ["thread:delegated-task:x", "Review it.", true],
    ["0e69b4ff-1111-4222-8333-444455556666", BRIEF, false],
  ];
  for (const [thread, first, want] of rows) assert.equal(isWorker(thread, first), want, `${thread} ${first}`);
  assert.equal(briefCore(`${SENDER}\n\n${BRIEF}`), "Task: x");
});

test("workerTags: Task, Phase, Kind; no Task line = no tags at all, also for the older `task \\`x\\`` wording", () => {
  const none = { task: null, phase: null, task_kind: null };
  table(workerTags, [
    ["Role: implementer\nTask: r2-x\nKind: bounded\nPhase: plan\nbody", { task: "r2-x", phase: "plan", task_kind: "bounded" }],
    [`${SENDER}\n\nTask: r2-x\r\nKind: research\r\n`, { task: "r2-x", phase: null, task_kind: "research" }],
    ["Task: x\nKind: <kind>", { task: "x", phase: null, task_kind: null }],
    ["Role: tester\nTask: <name>\n", none],
    ["Write the report for task `old-one` now.\nKind: unknown", none],
    [null, none],
  ]);
});
