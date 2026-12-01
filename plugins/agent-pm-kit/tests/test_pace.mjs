// SPDX-License-Identifier: MIT
// pace: text parsing and transition lines from fixtures in the two tools' formats; hook runs with and without the usage log, for PM and Worker payloads.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diff, line, summarize } from "../hooks/pace.mjs";
import { SID, hook, withHome } from "./harness.mjs";

// context_usage.py --state parent line (its format: parent <sid> ctx <N>K (written <age> ago) band: <rule>) and quota_status.py account lines (<acct key, 12 hex, or ?> <mode> ... used5 N used7 N; indented "forecast <5h|7d> <state>: <text>" line).
const CTX = `parent ${SID} ctx 45K (written 2 min ago) band: under 50 % (fixture rule)\nchild none written in the window`;
const QUOTA = [
  "0123ab Normal (fixture) plan Max policy x: used5 12 used7 34 linear 1.0 ahead -0.5",
  "  forecast 7d lasts: lasts to the reset (about 80% then)",
  "4567cd Stop (fixture) plan Pro policy y: used5 100 used7 80 linear 2.0 ahead +1.0 STALE",
].join("\n");

const RUNS_OUT = ["forecast 7d lasts: lasts to the reset (about 80% then)", "forecast 7d out: runs out 1.5 h before the reset"];

test("summarize: ctx, band, one entry per account with its 7d forecast and stale flag", () => {
  const s = summarize(CTX, QUOTA);
  assert.equal(s.ctx, "45K");
  assert.equal(s.band, "under 50 % (fixture rule)");
  assert.deepEqual(s.accts["0123ab"], { mode: "Normal", use: "5h 12% 7d 34%", fc7: "lasts to the reset (about 80% then)", st7: "lasts", stale: false });
  assert.deepEqual(s.accts["4567cd"], { mode: "Stop", use: "5h 100% 7d 80%", fc7: "", st7: "", stale: true });
  assert.deepEqual(summarize("", ""), { ctx: "?", band: "context_usage gave no parent line", accts: {} });
});

test("summarize: full account keys sharing a 6-char prefix stay apart; an unkeyed `?` account keeps its own forecast (#7)", () => {
  const q = [
    "aaaa00000001 Normal (fixture) plan Max policy x: used5 1 used7 2 linear 1.0 ahead -0.5",
    "  forecast 7d lasts: lasts A",
    "aaaa00000006 Savings (fixture) plan Max policy x: used5 3 used7 4 linear 1.0 ahead +9.0",
    "  forecast 7d out: runs out B",
    "? Stop (fixture) plan unknown policy y: used5 5 used7 6 linear 1.0 ahead +1.0",
    "  forecast 7d full: used up C",
  ].join("\n");
  const s = summarize(CTX, q);
  assert.deepEqual(Object.keys(s.accts), ["aaaa00000001", "aaaa00000006", "?"]);
  assert.deepEqual([s.accts["aaaa00000001"].fc7, s.accts["aaaa00000006"].fc7, s.accts["?"].fc7], ["lasts A", "runs out B", "used up C"]);
  assert.deepEqual(diff(s, summarize(CTX, q.replace("Savings", "Normal"))).filter((l) => l.includes("mode")).map((l) => l.split(":")[0]), ["CHANGE aaaa00000006 mode Savings -> Normal"]);
});

test("line: names each account, its runs-out forecast and a stale reading; no accounts -> no quota reading", () => {
  assert.equal(line(summarize(CTX, QUOTA)), "pace: ctx 45K, band under 50 % (fixture rule); 0123ab Normal 5h 12% 7d 34%; 4567cd Stop 5h 100% 7d 80% STALE");
  assert.match(line(summarize(CTX, QUOTA.replace(RUNS_OUT[0], RUNS_OUT[1]))), /0123ab Normal 5h 12% 7d 34% \(7d: runs out 1.5 h before the reset\)/);
  assert.equal(line(summarize("", "")), "pace: ctx ?, band context_usage gave no parent line; no quota reading");
});

test("diff: no change -> none; band, mode, forecast flip and a newly stale reading each name their transition", () => {
  const fresh = summarize(CTX, QUOTA.replace(" STALE", ""));
  assert.deepEqual(diff(fresh, summarize(CTX, QUOTA.replace(" STALE", ""))), []);
  const cur = { stale_min: 7, ...summarize(CTX.replace("under 50 % (fixture rule)", "over 80 % (fixture rule)"), QUOTA.replace(RUNS_OUT[0], RUNS_OUT[1]).replace("Normal", "Savings")) }; // stale_min: the pace.stale_min value of that measure
  assert.deepEqual(diff(fresh, cur), [
    "CHANGE context band -> over 80 % (fixture rule)",
    "CHANGE 0123ab mode Normal -> Savings: apply skill agent-pm-kit:delegation-orchestrator §2 row Savings to new workers on this account",
    "CHANGE 0123ab 7d forecast: runs out 1.5 h before the reset",
    "CHANGE 4567cd quota reading older than 7 min: check the usage-sample task before pacing on it",
  ]);
});

test("runs-out keys on the state code, never on the text: localised text is ignored, a used-up week counts", () => {
  const at = (fc) => line(summarize(CTX, QUOTA.replace(RUNS_OUT[0], fc)));
  assert.match(at("forecast 7d out: 重置前 1.5 h 用完"), /0123ab Normal 5h 12% 7d 34% \(7d: 重置前 1.5 h 用完\)/);
  assert.match(at("forecast 7d full: used up"), /\(7d: used up\)/);
  assert.doesNotMatch(at("forecast 7d lasts: runs out (text says so, state does not)"), /\(7d:/);
  assert.doesNotMatch(at("forecast 7d idle: 用完"), /\(7d:/);
});

test("pace hook: silent without the usage log in both modes, with no state written", () => withHome(({ home, state, run }) => {
  const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "t.jsonl"), prompt: "hi" };
  for (const mode of ["prompt", "tool"]) {
    const r = run(hook("pace.mjs"), [mode], { input });
    assert.deepEqual([r.rc, r.out, r.err], [0, "", ""]);
  }
  assert.equal(fs.existsSync(path.join(state, "cache")), false);
}));

test("pace hook: Workers and print-mode runs get nothing, even with a log", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "t.jsonl"), prompt: "hi" };
  assert.equal(run(hook("pace.mjs"), ["prompt"], { input: { ...input, agent_id: "a1" } }).out, "");
  assert.equal(run(hook("pace.mjs"), ["prompt"], { input, extraEnv: { T3CODE_THREAD_ID: "thread:delegated-task:x" } }).out, "");
  assert.equal(run(hook("pace.mjs"), ["prompt"], { input, extraEnv: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }).out, "");
  assert.equal(fs.existsSync(path.join(state, "cache")), false);
}));

test("pace hook: with a log, prompt measures (real uv + tools) and writes the session state; a tool call inside 60 s is silent and rewrites nothing", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "t.jsonl"), prompt: "hi" };
  const r = run(hook("pace.mjs"), ["prompt"], { input });
  assert.equal(r.rc, 0, r.err);
  const ctx = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(ctx.hookEventName, "UserPromptSubmit");
  assert.match(ctx.additionalContext, /^\[automatic sticky note · hook:pace · for the PM · not a message from the Manager\]\npace: ctx \S+, band .+; no quota reading$/);
  const file = path.join(state, "cache", "pace", `${SID}.json`);
  const before = fs.readFileSync(file, "utf8");
  assert.equal(typeof JSON.parse(before).t, "number");
  const tool = run(hook("pace.mjs"), ["tool"], { input });
  assert.deepEqual([tool.rc, tool.out], [0, ""]);
  assert.equal(fs.readFileSync(file, "utf8"), before);
}));

test("pace hook: an unknown mode exits 0 with a stderr note and no output", () => withHome(({ home, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const r = run(hook("pace.mjs"), ["nope"], { input: { session_id: SID, cwd: home, prompt: "hi" } });
  assert.deepEqual([r.rc, r.out], [0, ""]);
  assert.match(r.err, /unknown mode nope/);
}));
