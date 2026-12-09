// SPDX-License-Identifier: MIT
// pace: text parsing and transition lines from fixtures in the two tools' formats; hook runs with and without the usage log, for PM and Worker payloads.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diff, line, summarize, wrapNote } from "../hooks/pace.mjs";
import { capSub } from "../lib/worker-caps.mjs";
import { SID, hook, withHome } from "./harness.mjs";

// context_usage.py --state parent line (its format: parent <sid> ctx <N>K (written <age> ago) band: <rule>; before the first assistant turn: parent <sid>: no main-thread usage in <path>, or parent: no non-worker transcript ...) and quota_status.py account lines (<acct key, 12 hex, or ?> [optional [name, t3_provider] label] <mode> ... used5 N used7 N; indented "forecast <5h|7d> <state>: <text>" line).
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
  assert.deepEqual(s.accts["0123ab"], { label: "", mode: "Normal", use: "5h 12% 7d 34%", ahead: "-0.5", ratio: "-", fc5: "", st5: "", fc7: "lasts to the reset (about 80% then)", st7: "lasts", stale: false, age: null });
  assert.deepEqual(s.accts["4567cd"], { label: "", mode: "Stop", use: "5h 100% 7d 80%", ahead: "+1.0", ratio: "-", fc5: "", st5: "", fc7: "", st7: "", stale: true, age: null });
  assert.deepEqual(summarize("", ""), { ctx: "?", band: "context_usage gave no parent line", accts: {} });
});

test("summarize + line: both no-usage parent lines (first prompt, no assistant turn yet) give band null and no line; an account still speaks", () => {
  for (const ctx of [`parent ${SID}: no main-thread usage in t.jsonl`, "parent: no non-worker transcript in the window; pass --session"]) {
    const s = summarize(ctx, QUOTA);
    assert.deepEqual([s.ctx, s.band], ["-", null]);
    assert.equal(line(summarize(ctx, QUOTA.split("\n")[0])), ""); // a Normal account, quiet band: nothing to say
    assert.match(line(s), /^pace: action needed\n- 4567cd Stop 5h 100% 7d 80%/);
    assert.doesNotMatch(line(s), /ctx|band/);
  }
});

test("summarize + line + diff: the [name, t3_provider] label stays beside the hash; a line without one reads as before", () => {
  const q = [
    "eeee00000005 [alt, claudeAgent_alt] Sprint (burn; table Savings: ratio 2.00) plan max5x policy burn: used5 3 used7 40 linear 30.0 ahead +10.0; rate 1.00 need 0.50 %/h ratio 2.00",
    "bbbb00000002 [work] Stop (used5 100) plan pro policy pace: used5 100 used7 50 linear 1.0 ahead +1.0",
    "cccc00000003 [-, codexAgent] Stop (used5 100) plan pro policy pace: used5 100 used7 50 linear 1.0 ahead +1.0",
    "dddd00000004 Stop (used5 100) plan pro policy pace: used5 100 used7 50 linear 1.0 ahead +1.0",
  ].join("\n");
  const quiet = CTX.replace("under 50 % (fixture rule)", "normal");
  const s = summarize(quiet, q);
  assert.deepEqual(Object.fromEntries(Object.entries(s.accts).map(([k, x]) => [k, [x.label, x.mode, x.ratio]])), {
    "eeee00000005": ["alt, claudeAgent_alt", "Sprint", "2.00"],
    bbbb00000002: ["work", "Stop", "-"],
    cccc00000003: ["-, codexAgent", "Stop", "-"],
    dddd00000004: ["", "Stop", "-"],
  });
  assert.deepEqual(line(s).split("\n").slice(1).map((l) => l.split(" 5h ")[0]), [
    "- eeee00000005 [alt, claudeAgent_alt] Sprint", "- bbbb00000002 [work] Stop", "- cccc00000003 [-, codexAgent] Stop", "- dddd00000004 Stop"]);
  assert.deepEqual(diff(s, summarize(quiet, q.replace("] Sprint (", "] Normal ("))).filter((l) => l.includes(" mode ")).map((l) => l.split(":")[0]),
    ["CHANGE eeee00000005 [alt, claudeAgent_alt] mode Sprint -> Normal"]);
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

const QUIET_CTX = CTX.replace("under 50 % (fixture rule)", "normal");
const STOP = "no new worker on this account";

test("line: silent when every applied mode is Normal / keep, no reading is stale and the band is normal (or off)", () => {
  const q = [QUOTA.split("\n")[0], RUNS_OUT[1], "cccc00000003 keep (no rate yet) plan pro policy pace: used5 - used7 3 linear 1.0 ahead +2.0"].join("\n");
  assert.equal(line(summarize(QUIET_CTX, q)), ""); // a Normal row whose 7d forecast runs out stays quiet: the mode table owns the thresholds
  assert.equal(line(summarize(QUIET_CTX.replace(" band: normal", ""), q)), ""); // bands off for this family
  assert.equal(line(summarize(QUIET_CTX.replace("band: normal", "band: normal (extended to 400K by the manager)"), q)), ""); // a manager extension below its K: still normal
  assert.equal(line(summarize(QUIET_CTX, "")), ""); // no quota reading: nothing to act on
});

test("line: each action case in words -- band rule, Stop, stale, Savings with ahead and ratio", () => {
  assert.equal(line(summarize(CTX, QUOTA)), [
    "pace: action needed",
    "- ctx 45K, band: under 50 % (fixture rule)",
    `- 4567cd Stop 5h 100% 7d 80%: ${STOP}; quota reading STALE: check the usage-sample task before pacing on it`,
  ].join("\n"));
  const sav = "aaaa00000006 Savings (ratio 1.50 > 1.3) plan max policy pace: used5 3 used7 40 linear 30.0 ahead +10.0; rate 1.00 need 0.67 %/h ratio 1.50; 7d reset in 90.0 h; rate5 1.00 need5 2.00 %/h ratio5 0.50; 5h reset in 2.0 h";
  assert.equal(line(summarize(QUIET_CTX, [sav, `  ${RUNS_OUT[1]}`].join("\n"))), "pace: action needed\n- aaaa00000006 Savings 5h 3% 7d 40% (7d: runs out 1.5 h before the reset): fewer workers here (ahead +10.0, ratio 1.50)");
  assert.equal(line(summarize(QUIET_CTX, QUOTA.split("\n")[0] + " STALE")).split("\n")[1], "- 0123ab Normal 5h 12% 7d 34%: quota reading STALE: check the usage-sample task before pacing on it");
});

test("summarize + line: any mode word quota_status prints (Hold5h, a policy-applied Sprint, keep) and a 5h forecast that runs out", () => {
  const q = [
    "aaaa00000001 Hold5h (5h runs out 0.8 h before its reset >= 0.25 h) plan pro policy burn: used5 88 used7 52 linear 84.0 ahead -32.0; rate5 10.00 need5 6.00 %/h ratio5 1.67; 5h reset in 2.0 h",
    "  forecast 5h out: runs out 0.8 h before the reset (12-02 02:51)",
    "  forecast 7d lasts: lasts to the reset (about 77% then)",
    "bbbb00000002 Sprint (burn; table Savings: ratio 12.45 > 1.3) plan max5x policy burn: used5 22 used7 90 linear 55.5 ahead +34.5",
    "  forecast 5h lasts: lasts to the reset (about 36% then)",
    "cccc00000003 keep (no rate yet) plan pro policy pace: used5 - used7 3 linear 1.0 ahead +2.0",
    "dddd00000004 Turbo (a row this hook does not know) plan pro policy pace: used5 1 used7 1 linear 1.0 ahead +0.0",
  ].join("\n");
  const s = summarize(QUIET_CTX, q);
  assert.deepEqual(Object.fromEntries(Object.entries(s.accts).map(([k, v]) => [k, v.mode])), { aaaa00000001: "Hold5h", bbbb00000002: "Sprint", cccc00000003: "keep", dddd00000004: "Turbo" });
  assert.equal(s.accts.aaaa00000001.ratio, "-"); // ratio5 is not ratio
  assert.equal(line(s), [
    "pace: action needed",
    "- aaaa00000001 Hold5h 5h 88% 7d 52% (5h: runs out 0.8 h before the reset (12-02 02:51)): no new worker on this account until the 5h forecast recovers or the 5h window resets",
    "- bbbb00000002 Sprint 5h 22% 7d 90%: quota would be left unused: dispatch more here",
    "- dddd00000004 Turbo 5h 1% 7d 1%: apply skill agent-pm-kit:delegation-orchestrator §2 row Turbo",
  ].join("\n"));
  assert.match(diff(summarize(CTX, q.replace("Hold5h (", "Sprint (")), summarize(CTX, q)).join("\n"), /CHANGE aaaa00000001 mode Sprint -> Hold5h: apply .* §2 row Hold5h/);
});

test("diff: an override that ended at the 7d reset says so; any other end keeps the expiry line", () => {
  const t = 1_800_000_000;
  const old = { t: t - 60, band: "", accts: {}, ovr: { work: { policy: "burn", until: t - 30, end: "7d_reset" }, alt: { policy: "unlimited", until: t - 30 } } };
  const out = diff(old, { t, band: "", accts: {}, ovr: {} });
  const hm = new Date((t - 30) * 1000).toTimeString().slice(0, 5);
  assert.deepEqual(out, [`CHANGE work: 7d reset at ${hm} -> policy burn ended, now pace`, `CHANGE alt: policy unlimited expired at ${hm} -> pace`]);
  assert.deepEqual(diff({ ...old, t: t - 120 }, { t: t - 60, band: "", accts: {}, ovr: old.ovr }), []); // still live: nothing
});

test("diff: a stop override ended at its even rate or 7d reset says so, by the sampler or by its time", () => {
  const t = 1_800_000_000;
  const old = { t: t - 60, band: "", accts: {}, ovr: { work: { policy: "stop", until: t + 3600, end: "even" }, alt: { policy: "stop", until: t - 30, end: "even" } } };
  const at = (s) => new Date(s * 1000).toTimeString().slice(0, 5);
  assert.deepEqual(diff(old, { t, band: "", accts: {}, ovr: {} }), [`CHANGE work: even rate or 7d reset at ${at(t)} -> policy stop ended, now pace`, `CHANGE alt: even rate or 7d reset at ${at(t - 30)} -> policy stop ended, now pace`]);
  assert.deepEqual(diff({ ...old, t: t - 120 }, { t: t - 60, band: "", accts: {}, ovr: old.ovr }), []); // still live: nothing
});

test("diff: the sampler removing a window-bound override before its end (7d window reset) is announced; a timed one removed early is not", () => {
  const t = 1_800_000_000, R = t + 3 * 86400;
  const ovr = { work: { policy: "burn", until: R, end: "7d_reset" }, "reset-at:alt": { until: R }, timed: { policy: "burn", until: R } };
  const s0 = { t, band: "", accts: {}, ovr };
  const s1 = { t: t + 60, band: "", accts: {}, ovr: {} }; // accounts.json rewritten: all three gone before R
  const hm = new Date((t + 60) * 1000).toTimeString().slice(0, 5);
  assert.deepEqual(diff(s0, s1), [`CHANGE work: 7d reset at ${hm} -> policy burn ended, now pace`, `CHANGE alt: early 7d reset seen at ${hm} -> reset-at cleared, pacing to the provider's reset`]); // timed: a manager removal, CHANGE config names it
  assert.deepEqual(diff(s1, { t: R + 60, band: "", accts: {}, ovr: {} }), []); // gone from the stored state: its time end has nothing left to announce
  assert.deepEqual(diff({ ...s0, ovr: { "reset-at:alt": ovr["reset-at:alt"] } }, { t: R + 60, band: "", accts: {}, ovr: {} }), [`CHANGE alt: early 7d reset time ${new Date(R * 1000).toTimeString().slice(0, 5)} passed -> reset-at cleared, pacing to the provider's reset`]);
});

test("diff: a burn set again after an early 7d-reset end is announced when that one ends too", () => {
  const t = 1_800_000_000, R = t + 86400, R2 = t + 7 * 86400;
  const burn = (until) => ({ work: { policy: "burn", until, end: "7d_reset" } });
  const s0 = { t, band: "", accts: {}, ovr: burn(R) };
  const s1 = { t: t + 60, band: "", accts: {}, ovr: {} }; // the early reset: the sampler removed it
  const s2 = { t: t + 120, band: "", accts: {}, ovr: burn(R2) }; // set again in the new window
  const s3 = { t: R2 + 60, band: "", accts: {}, ovr: {} };
  assert.equal(diff(s0, s1).length, 1);
  assert.deepEqual(diff(s1, s2), []);
  assert.deepEqual(diff(s2, s3), [`CHANGE work: 7d reset at ${new Date(R2 * 1000).toTimeString().slice(0, 5)} -> policy burn ended, now pace`]);
});

test("diff: no change -> none; band, mode, forecast flip and a newly stale reading each name their transition", () => {
  const fresh = summarize(CTX, QUOTA.replace(" STALE", ""));
  assert.deepEqual(diff(fresh, summarize(CTX, QUOTA.replace(" STALE", ""))), []);
  const cur = summarize(CTX.replace("under 50 % (fixture rule)", "over 80 % (fixture rule)"), QUOTA.replace(RUNS_OUT[0], RUNS_OUT[1]).replace("Normal", "Savings"));
  assert.deepEqual(diff(fresh, cur), [
    "CHANGE context band -> over 80 % (fixture rule)",
    "CHANGE 0123ab mode Normal -> Savings: apply skill agent-pm-kit:delegation-orchestrator §2 row Savings to new workers on this account",
    "CHANGE 0123ab 7d forecast: runs out 1.5 h before the reset",
    "CHANGE 4567cd quota reading STALE: check the usage-sample task before pacing on it",
  ]);
});

test("diff: no band change from or to null (no usage yet on the first prompt)", () => {
  const none = summarize(`parent ${SID}: no main-thread usage in t.jsonl`, "");
  const normal = summarize(CTX.replace("under 50 % (fixture rule)", "normal"), "");
  assert.deepEqual(diff(none, normal), []);
  assert.deepEqual(diff(normal, none), []);
  assert.deepEqual(diff(none, summarize(CTX, "")), []); // a real band rule after it: silent too
});

test("runs-out keys on the state code, never on the text: localised text is ignored, a used-up week counts", () => {
  const at = (fc) => line(summarize(CTX, QUOTA.replace("Normal", "Savings").replace(RUNS_OUT[0], fc)));
  assert.match(at("forecast 7d out: 重置前 1.5 h 用完"), /0123ab Savings 5h 12% 7d 34% \(7d: 重置前 1.5 h 用完\)/);
  assert.match(at("forecast 7d full: used up"), /\(7d: used up\)/);
  assert.doesNotMatch(at("forecast 7d lasts: runs out (text says so, state does not)"), /\(7d:/);
  assert.doesNotMatch(at("forecast 7d idle: 用完"), /\(7d:/);
});

test("overrun: a row newer than the STALE reading extends the STALE text in line and diff; an older row leaves it unchanged", () => {
  const t = 1_800_000_000;
  const STALE_TXT = "quota reading STALE: check the usage-sample task before pacing on it";
  const staleQ = QUOTA.replace("ahead +1.0 STALE", "ahead +1.0 STALE reading 40 min old"); // reading time = t - 2400 s
  const cur = (overrun) => ({ ...summarize(QUIET_CTX, staleQ), t, overrun });
  const newer = { t: t - 600, pid: 1, started: t - 900, due: ["okp", "codex"] }; // after the reading
  const older = { t: t - 3000, pid: 1, started: t - 3300, due: ["okp"] }; // before the reading
  const suffix = "; last sampler run did not finish (10 min ago, sampling okp, codex)";
  assert.ok(line(cur(newer)).endsWith(`${STALE_TXT}${suffix}`));
  assert.equal(line(cur(older)), line(cur(null)));
  assert.ok(line(cur(null)).endsWith(STALE_TXT));
  const old = { ...summarize(QUIET_CTX, QUOTA.replace(" STALE", "")), t: t - 60 };
  assert.deepEqual(diff(old, cur(newer)), [`CHANGE 4567cd ${STALE_TXT}${suffix}`]);
  assert.deepEqual(diff(old, cur(older)), [`CHANGE 4567cd ${STALE_TXT}`]);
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

test("pace: with a log, prompt measures (both tools asked) and writes the session state; a tool call inside pace.check_s is silent, asks nothing and rewrites nothing", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const script = write("drive.mjs", `import fs from "node:fs";
import { pace } from ${JSON.stringify(new URL("../hooks/pace.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)}, transcript_path: "t.jsonl" };
const asked = [];
const tool = async (name, args) => (asked.push(name), name === "context_usage.py" ? ${JSON.stringify(CTX)} : "");
const prompt = await pace(p, "prompt", tool);
const file = ${JSON.stringify(path.join(state, "cache", "pace", `${SID}.json`))};
const before = fs.readFileSync(file, "utf8");
const n = asked.length;
const later = await pace(p, "tool", tool);
process.stdout.write(JSON.stringify({ prompt, asked: asked.slice(0, n), later, askedLater: asked.slice(n), same: fs.readFileSync(file, "utf8") === before, t: JSON.parse(before).t }));`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  const o = JSON.parse(r.out);
  assert.match(o.prompt, /^\[hook:pace -> PM; not from the Manager\]\npace: action needed\n- ctx 45K, band: under 50 % \(fixture rule\)/);
  assert.deepEqual(o.asked.sort(), ["context_usage.py", "quota_status.py"]);
  assert.equal(typeof o.t, "number");
  assert.deepEqual([o.later, o.askedLater, o.same], ["", [], true]);
}));

// TDZ guard, latency-free: a module-level const/let/class below the direct-run block is in its TDZ when the entry runs. Static, so it holds when a slow tool leaves an account-only path unexecuted.
test("pace.mjs: no module-level declaration below the direct-run block", () => {
  const src = fs.readFileSync(new URL("../hooks/pace.mjs", import.meta.url), "utf8").split(/\r?\n/);
  const entry = src.findIndex((l) => l.startsWith("if (isDirectRun("));
  assert.ok(entry > 0, "direct-run block not found");
  assert.deepEqual(src.slice(entry).filter((l) => /^(export )?(const|let|class) /.test(l)), []);
});

// Behavioural half: the direct run (real uv + tools) exits 0 with no swallowed error. Its text needs the tools inside TOOL_TIMEOUT_MS, which load can exceed (then silent, a timeout row logged), so only its shape is asserted when it speaks (pace() + line() + summarize() cover the text from fixtures).
test("pace hook: with an account in the log, the direct run measures without a swallowed error (module-level consts initialised before the entry)", () => withHome(({ home, state, run, write }) => {
  const now = Math.floor(Date.now() / 1000);
  write(".agent-pm-kit/usage-log.jsonl", [0, 1800, 3600].map((ago) => JSON.stringify({ t: now - 3600 + ago, used5: 10 + ago / 600, reset5: now + 7200, used7: 20 + ago / 3600, reset: now + 86400, acct: "aaaa00000001" })).join("\n") + "\n");
  const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "t.jsonl"), prompt: "hi" };
  const r = run(hook("pace.mjs"), ["prompt"], { input });
  assert.equal(r.rc, 0);
  assert.doesNotMatch(r.err, /pace hook:/, r.err);
  const log = path.join(state, "hook-errors.log"); // a tool timeout on a loaded host is a logged state of its own (test below), not a swallowed error
  const errors = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter((l) => l.trim() && !/timed out after \d+ ms/.test(l)) : [];
  assert.deepEqual(errors, []);
  if (r.out) assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /\[hook:pace -> PM/);
}));

// A context_usage timeout (run -> null) is a state of its own: logged like any hook failure, ctx + band stay as the last measure had them, so no "gave no parent line" band and no CHANGE line.
test("pace: context_usage timing out keeps the previous band, emits no CHANGE, and logs to hook-errors.log", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const script = write("drive.mjs", `import { pace } from ${JSON.stringify(new URL("../hooks/pace.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const ctx = ${JSON.stringify(CTX.replace("under 50 % (fixture rule)", "over 80 % (fixture rule)"))};
const tool = (timedOut) => async (name) => (name === "context_usage.py" ? (timedOut ? null : ctx) : "");
await pace(p, "prompt", tool(false));
const text = await pace(p, "prompt", tool(true));
process.stdout.write(text);`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  assert.doesNotMatch(r.out, /gave no parent line|CHANGE/);
  assert.match(r.out, /band: over 80 % \(fixture rule\)/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "cache", "pace", `${SID}.json`), "utf8")).band, "over 80 % (fixture rule)");
  assert.match(fs.readFileSync(path.join(state, "hook-errors.log"), "utf8"), /context_usage\.py timed out/);
}));

test("pace: a context_usage timeout while the state reads no usage keeps the null band, so the next reading announces no band change", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const script = write("drive.mjs", `import fs from "node:fs";
import { pace } from ${JSON.stringify(new URL("../hooks/pace.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const reading = (ctx) => async (name) => (name === "context_usage.py" ? ctx : "");
const file = ${JSON.stringify(path.join(state, "cache", "pace", `${SID}.json`))};
const first = await pace(p, "prompt", reading(${JSON.stringify(`parent ${SID}: no main-thread usage in t.jsonl`)}));
const timedOut = await pace(p, "prompt", reading(null));
const band = JSON.parse(fs.readFileSync(file, "utf8")).band;
const next = await pace(p, "prompt", reading(${JSON.stringify(CTX.replace("under 50 % (fixture rule)", "normal"))}));
process.stdout.write(JSON.stringify({ first, timedOut, band, next }));`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { first: "", timedOut: "", band: null, next: "" });
}));

test("pace hook: an unknown mode exits 0 with a stderr note and no output", () => withHome(({ home, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const r = run(hook("pace.mjs"), ["nope"], { input: { session_id: SID, cwd: home, prompt: "hi" } });
  assert.deepEqual([r.rc, r.out], [0, ""]);
  assert.match(r.err, /unknown mode nope/);
}));

test("summarize: numbers come from after `policy <p>:`, never from the reason that repeats them", () => {
  const q = [
    "aaaa00000001 Stop (used5 100 used7 70) plan pro policy pace: used5 100 used7 70 linear 91.7 ahead -21.7; rate 1.25 need 2.14 %/h ratio 0.58",
    "bbbb00000002 Sprint (burn; table Savings: ratio 12.45 > 1.3) plan max5x policy burn: used5 22 used7 90 linear 55.5 ahead +34.5; rate 1.00 need 1.25 %/h ratio 0.80",
  ].join("\n");
  const a = summarize(CTX, q).accts;
  assert.deepEqual([a.aaaa00000001.use, a.aaaa00000001.ratio], ["5h 100% 7d 70%", "0.58"]);
  assert.deepEqual([a.bbbb00000002.use, a.bbbb00000002.ratio, a.bbbb00000002.ahead], ["5h 22% 7d 90%", "0.80", "+34.5"]);
});

// Worker wrap-up. Fixture caps: wrapNote takes them as arguments; the hook runs read the shipped worker.caps_k (haiku 250, haiku:native 200) and wrap_up_pct 70.
test("wrapNote: silent below pct; WRAP once at pct of the cap; CAP once at the cap; a jump says CAP only; no cap -> silent", () => {
  assert.deepEqual(wrapNote(104_999, 150, 70, "claude-haiku-5-5", 0), { said: 0, text: "" });
  const w = wrapNote(105_000, 150, 70, "claude-haiku-5-5", 0);
  assert.equal(w.said, 1);
  assert.match(w.text, /^Context 105K, past 70 % of your 150K impl soft cap \(claude-haiku-5-5\): start wrapping up/);
  assert.deepEqual(wrapNote(140_000, 150, 70, "claude-haiku-5-5", 1), { said: 1, text: "" });
  const c = wrapNote(150_000, 150, 70, "claude-haiku-5-5", 1);
  assert.equal(c.said, 2);
  assert.match(c.text, /^Context 150K reached your 150K impl soft cap \(claude-haiku-5-5\)\. At the cap \(rules section Worker\): commit, write the state note \(done \/ next \/ traps\) at the path the brief names, then stop, or hand back `need <K>K: <reason>` \(K = total context to finish; id \?\) for the PM to extend or decline; never extend yourself; do not run the definition of done\.$/);
  assert.deepEqual(wrapNote(400_000, 150, 70, "m", 2), { said: 2, text: "" });
  assert.equal(wrapNote(400_000, 150, 70, "m", 0).said, 2);
  assert.deepEqual(wrapNote(400_000, undefined, 70, "m", 0), { said: 0, text: "" });
});

test("wrapNote, extension K: quiet below K (no WRAP), CAP from K naming the grant and the id", () => {
  assert.deepEqual(wrapNote(199_999, 150, 70, "m", 0, 200, "a1"), { said: 0, text: "" });
  const c = wrapNote(200_000, 150, 70, "m", 0, 200, "a1");
  assert.equal(c.said, 2);
  assert.match(c.text, /^Context 200K reached the 200K extension the PM granted \(m\)\. At the cap .*\(K = total context to finish; id a1\)/);
  assert.deepEqual(wrapNote(250_000, 150, 70, "m", 2, 200, "a1"), { said: 2, text: "" });
});

const usage = (tokens, extra = {}) => JSON.stringify({ type: "assistant", ...extra, message: { model: "claude-haiku-5-5", stop_reason: "tool_use", usage: { input_tokens: 1000, cache_read_input_tokens: tokens - 1000, cache_creation_input_tokens: 0 } } });
const brief = (role, kind) => JSON.stringify({ type: "user", message: { content: `Act as the implementation sub-agent for this task.\n\nRole: ${role}\nTask: t${kind ? `\nKind: ${kind}` : ""}` } });

// Worker checks drive wrapUp in-process with context_usage.py --json fixtures ({tokens, model, extend}; its transcript, extension and compaction rules are test_context_usage.py's): no live uv run, so no timing-dependent outcome.
// steps: [{p, reply, fresh}] -> [{text, args}] per step; reply = the tool's stdout (null = timed out); fresh = state t reset to 0 first (pace.check_s passed); args = the context_usage argv, null when not run.
function wrap({ state, write, run }, steps) {
  const script = write("wrap.mjs", `import fs from "node:fs";
import path from "node:path";
import { wrapUp } from ${JSON.stringify(new URL("../hooks/pace.mjs", import.meta.url).href)};
const out = [];
for (const s of ${JSON.stringify(steps)}) {
  const file = path.join(${JSON.stringify(path.join(state, "cache", "pace"))}, "worker-" + s.p.session_id + (s.p.agent_id ? "." + s.p.agent_id : "") + ".json");
  if (s.fresh) fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), t: 0 }));
  let args = null;
  const text = await wrapUp(s.p, async (name, a) => { args = [name, ...a]; return s.reply; });
  out.push({ text, args });
}
process.stdout.write(JSON.stringify(out));`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  return JSON.parse(r.out);
}
const reply = (tokens, extend = null) => JSON.stringify({ tokens, model: "claude-haiku-5-5", extend });
const said = (state, sid, agent) => JSON.parse(fs.readFileSync(path.join(state, "cache", "pace", `worker-${sid}${agent ? `.${agent}` : ""}.json`), "utf8"));

test("pace, worker: a native pm-kit agent measures its own transcript (--agent) against haiku:native 200K; once per check interval; other subagents and researchers get nothing", () => withHome((h) => {
  const { home, state, run } = h;
  const t = path.join(home, "p", "t.jsonl");
  const input = { session_id: SID, cwd: home, transcript_path: t, hook_event_name: "PostToolUse", agent_id: "a1", agent_type: "agent-pm-kit:implementer" };
  const [cap, inside, explore, researcher, gone] = wrap(h, [
    { p: input, reply: reply(210_000) },
    { p: input, reply: reply(210_000) }, // inside pace.check_s
    { p: { ...input, agent_id: "a2", agent_type: "Explore" }, reply: reply(500_000) },
    { p: { ...input, agent_id: "a2", agent_type: "agent-pm-kit:researcher" }, reply: reply(500_000) },
    { p: { ...input, agent_id: "a4" }, reply: "" }, // no own transcript: context_usage fails -> "" -> silent, measured time kept
  ]);
  assert.match(cap.text, /^\[hook:pace -> Worker; not from the Manager\]\nContext 210K reached your 200K impl soft cap \(claude-haiku-5-5\)\. .*; id a1\)/);
  assert.deepEqual(cap.args, ["context_usage.py", "--json", "--cwd", home, "--transcript", t, "--agent", "a1"]);
  assert.equal(said(state, SID, "a1").said, 2);
  for (const s of [inside, explore, researcher]) assert.deepEqual(s, { text: "", args: null });
  assert.equal(fs.existsSync(path.join(state, "cache", "pace", `worker-${SID}.a2.json`)), false);
  assert.equal(gone.text, "");
  assert.equal(said(state, SID, "a4").said, 0);
  assert.equal(run(hook("pace.mjs"), ["prompt"], { input: { ...input, agent_id: "a3" } }).out, ""); // prompt mode: no worker check (returns before any tool run)
  assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);
}));

test("pace, worker: the PM's extension silences it below K and re-arms the cap text at K; its end (extend null) restores the cap", () => withHome((h) => {
  const { home, state } = h;
  const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "p", "t.jsonl"), hook_event_name: "PostToolUse", agent_id: "a1", agent_type: "agent-pm-kit:implementer" };
  const steps = wrap(h, [
    { p: input, reply: reply(210_000) },
    { p: input, reply: reply(210_000, 250), fresh: true }, // 210K < 250K
    { p: input, reply: reply(255_000, 250), fresh: true },
    { p: input, reply: reply(255_000, 250), fresh: true }, // said once
    { p: input, reply: reply(20_000), fresh: true }, // extension ended (compaction), back under the 200K cap
  ]);
  assert.match(steps[0].text, /reached your 200K impl soft cap .*; id a1\)/);
  assert.equal(steps[1].text, "");
  assert.match(steps[2].text, /\nContext 255K reached the 250K extension the PM granted \(claude-haiku-5-5\)\. At the cap/);
  assert.deepEqual([steps[3].text, steps[4].text], ["", ""]);
  assert.deepEqual(said(state, SID, "a1").ext, null);
}));

test("pace, worker: a grant re-arms the levels (said 0, ext K)", () => withHome((h) => {
  const { home, state } = h;
  const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "p", "t.jsonl"), hook_event_name: "PostToolUse", agent_id: "a1", agent_type: "agent-pm-kit:implementer" };
  wrap(h, [{ p: input, reply: reply(210_000) }, { p: input, reply: reply(210_000, 250), fresh: true }]);
  const st = said(state, SID, "a1");
  assert.deepEqual([st.said, st.ext], [0, 250]);
}));

test("pace, worker: a delegated session reads its brief against the haiku entry (250K): WRAP at 70 %; a timeout says nothing and counts nothing; Kind picks the cap row; research is silent", () => withHome((h) => {
  const { home, state, run, write } = h;
  const t = write("p/w.jsonl", [brief("implementer"), usage(180_000)].join("\n") + "\n");
  const input = { session_id: SID, cwd: home, transcript_path: t, hook_event_name: "PostToolUse" };
  const sid = (n) => SID.replace(/.$/, String(n));
  const res = write("p/r.jsonl", [brief("researcher"), usage(500_000)].join("\n") + "\n");
  const mech = write("p/m.jsonl", [brief("implementer", "mechanical"), usage(315_000)].join("\n") + "\n");
  const rk = write("p/k.jsonl", [brief("implementer", "research"), usage(500_000)].join("\n") + "\n");
  const [timeout, wrapped, researcher, mechanical, research] = wrap(h, [
    { p: input, reply: null },
    { p: input, reply: reply(180_000), fresh: true },
    { p: { ...input, session_id: sid(1), transcript_path: res }, reply: reply(500_000) },
    { p: { ...input, session_id: sid(3), transcript_path: mech }, reply: reply(315_000) },
    { p: { ...input, session_id: sid(4), transcript_path: rk }, reply: reply(500_000) },
  ]);
  assert.equal(timeout.text, "");
  assert.deepEqual(timeout.args, ["context_usage.py", "--json", "--cwd", home, "--transcript", t]);
  assert.match(wrapped.text, /\nContext 180K, past 70 % of your 250K impl soft cap \(claude-haiku-5-5\): start wrapping up/);
  assert.deepEqual([researcher, research].map((s) => s.args), [null, null]);
  assert.match(mechanical.text, /\nContext 315K, past 70 % of your 450K one_concept soft cap \(claude-haiku-5-5\): start wrapping up/); // haiku has no own one_concept entry -> default 450K
  // a PM transcript is no Worker: the hook runs no worker check (and with no usage log, no PM measure either)
  const pm = write("p/pm.jsonl", [JSON.stringify({ type: "user", message: { content: "hello" } }), usage(500_000)].join("\n") + "\n");
  assert.equal(run(hook("pace.mjs"), ["tool"], { input: { ...input, session_id: sid(2), transcript_path: pm } }).out, "");
  assert.equal(fs.existsSync(path.join(state, "cache", "pace", `worker-${sid(2)}.json`)), false);
}));

test("capSub: brief Kind -> worker.caps_k sub-key (lib/worker-caps.mjs)", () => {
  assert.equal(capSub("mechanical"), "one_concept");
  for (const k of ["bounded", "unknown", "design", "plan", "review", "test"]) assert.equal(capSub(k), "impl");
  assert.equal(capSub("research"), null);
  assert.equal(capSub(null), "impl"); // no Kind line
  assert.equal(capSub("tooling"), "impl"); // tooling is no Kind: the worker picks that row itself
});

test("wrapNote names the sub-key its cap came from", () => {
  const w = wrapNote(315_000, 450, 70, "claude-opus-5-5", 0, null, "?", "one_concept");
  assert.equal(w.said, 1);
  assert.match(w.text, /^Context 315K, past 70 % of your 450K one_concept soft cap \(claude-opus-5-5\): start wrapping up/);
});
