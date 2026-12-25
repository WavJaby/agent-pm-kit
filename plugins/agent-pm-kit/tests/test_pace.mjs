// SPDX-License-Identifier: MIT
// pace: text parsing and transition lines from fixtures in the two tools' formats; hook runs with and without the usage log, for PM and Worker payloads.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diff, line, summarize, wrapNote } from "../lib/pace.ts";
import { capSub } from "../lib/worker-caps.ts";
import { SID, hook, withHome } from "./harness.mjs";

// context_usage.py --state parent line (its format: parent <sid> ctx <N>K (written <age> ago) band: <rule>; before the first assistant turn: parent <sid>: no main-thread usage in <path>, or parent: no non-worker transcript ...) and quota_status.py account lines (<acct key, 12 hex, or ?> [optional [name, t3_provider] label] <mode> ... used5 N used7 N; indented "forecast <5h|7d> <state>: <text>" line).
const CTX = `parent ${SID} ctx 45K (written 2 min ago) band: under 50 % (fixture rule)\nchild none written in the window`;
const QUIET_CTX = CTX.replace("under 50 % (fixture rule)", "normal");
const STOP = "no new worker on this account";
const STALE = "quota reading STALE: check the usage-sample task before pacing on it";
// quota_status line (its line()): '<acct> [<label>] <state> room <r> left <l> % time-left <t> % used5 <u> 7d reset <when> 5h reset <when>'
const row = (acct, { label, state = "open", room = "1.00", left = "50", tl = "50", u5 = "10", r7 = "12-17 05:00", r5 = "12-11 05:40" } = {}) =>
  `${acct}${label ? ` [${label}]` : ""} ${state} room ${room} left ${left} % time-left ${tl} % used5 ${u5} 7d reset ${r7} 5h reset ${r5}`;
// roomMin is measure()'s cfg["route.room_min"] (shipped 0.9); summarize() alone does not set it
const S = (ctx, q, roomMin = 0.9) => ({ ...summarize(ctx, q), roomMin });

test("summarize: one entry per account from the quota_status line: state, room, used5, label, stale; room '-' is null", () => {
  const q = [
    row("0123ab", { label: "work, prov_w", room: "0.95", u5: "12" }),
    row("4567cd", { state: "closed stale 40m", room: "0.20", u5: "100" }),
    row("89abcd", { state: "closed stop", room: "-", left: "-", tl: "-", u5: "-", r7: "-", r5: "-" }),
    row("eeee00000005", { state: "first" }),
  ].join("\n");
  const s = summarize(CTX, q);
  assert.deepEqual(s.accts["0123ab"], { label: "work, prov_w", state: "open", closed: false, room: 0.95, stale: false, age: null, used5: "12" });
  assert.deepEqual(s.accts["4567cd"], { label: "", state: "closed stale 40m", closed: true, room: 0.2, stale: true, age: 40, used5: "100" });
  assert.deepEqual(s.accts["89abcd"], { label: "", state: "closed stop", closed: true, room: null, stale: false, age: null, used5: "-" });
  assert.deepEqual(s.accts.eeee00000005, { label: "", state: "first", closed: false, room: 1, stale: false, age: null, used5: "10" });
  assert.deepEqual(summarize("", ""), { ctx: "?", band: "context_usage gave no parent line", accts: {}, fit: null });
});

test("line: nothing to say -> empty output: open or first accounts at or above route.room_min, no stale reading, quiet band or bands off; no quota reading", () => {
  const q = [row("0123ab", { room: "0.90" }), row("4567cd", { state: "first", room: "1.20" }), row("89abcd", { room: "-" })].join("\n");
  assert.equal(line(S(QUIET_CTX, q)), "");
  assert.equal(line(S(QUIET_CTX.replace(" band: normal", ""), q)), ""); // bands off for this family
  assert.equal(line(S(QUIET_CTX.replace("band: normal", "band: normal (extended to 400K by the PM)"), q)), ""); // a PM extension below its K: still normal
  assert.equal(line(S(QUIET_CTX, "")), "");
});

test("line: each closed reason quota_status prints names the stop; a stale closed state also names the STALE reading", () => {
  for (const reason of ["stop", "7d full", "5h full", "5h"]) {
    assert.equal(line(S(QUIET_CTX, row("4567cd", { state: `closed ${reason}`, room: "0.50" }))), `pace: action needed\n- 4567cd closed ${reason} room 0.50: ${STOP}`, reason);
  }
  assert.equal(line(S(QUIET_CTX, row("4567cd", { state: "closed stale 42m", room: "0.50" }))), `pace: action needed\n- 4567cd closed stale 42m room 0.50: ${STOP}; ${STALE}`);
});

test("line: a closed account is named in the band line's list with its state and no room comparison", () => {
  assert.equal(line(S(CTX, [row("0123ab", { room: "0.95" }), row("4567cd", { state: "closed stop", room: "0.10" })].join("\n"))), [
    "pace: action needed",
    "- ctx 45K, band: under 50 % (fixture rule)",
    `- 4567cd closed stop room 0.10: ${STOP}`,
  ].join("\n"));
});

test("line: an open account whose room is below route.room_min names the room; the config value (not 0.9) decides the line", () => {
  const q = row("0123ab", { room: "0.85", u5: "12" });
  assert.equal(line(S(QUIET_CTX, q)), "pace: action needed\n- 0123ab open room 0.85: room below route.room_min 0.9: fewer workers here");
  assert.equal(line(S(QUIET_CTX, q, 0.8)), ""); // route.room_min 0.8: 0.85 is above it
  assert.equal(line(S(QUIET_CTX, row("0123ab", { room: "0.90" }))), ""); // at the line: not below
});

test("diff: each closed reason announces the closing; open again names where the account came from (closed -> open, first)", () => {
  // rooms stay below route.room_min on both sides, so only the state transition speaks
  const open = S(QUIET_CTX, row("4567cd", { room: "0.50" }));
  for (const reason of ["stop", "7d full", "5h full", "5h"]) {
    assert.deepEqual(diff(open, S(QUIET_CTX, row("4567cd", { state: `closed ${reason}`, room: "0.50" }))), [`CHANGE 4567cd closed ${reason}: ${STOP}`], reason);
  }
  const closed = S(QUIET_CTX, row("4567cd", { state: "closed 5h full", room: "0.50", u5: "100" }));
  assert.deepEqual(diff(closed, S(QUIET_CTX, row("4567cd", { room: "0.50" }))), ["CHANGE 4567cd open again (open): workers may be dispatched here"]);
  assert.deepEqual(diff(S(QUIET_CTX, row("4567cd", { state: "closed stop", room: "0.50" })), S(QUIET_CTX, row("4567cd", { state: "first", room: "0.50" }))), ["CHANGE 4567cd open again (first): workers may be dispatched here"]);
});

test("diff: a stale reading on a closed account: the closing and the STALE reading each name their transition", () => {
  const old = S(QUIET_CTX, row("4567cd", { state: "closed 5h full", room: "0.00", u5: "100" }));
  assert.deepEqual(diff(old, S(QUIET_CTX, row("4567cd", { state: "closed stale 40m", room: "0.00", u5: "100" }))), [`CHANGE 4567cd ${STALE}`]);
});

test("diff: room crossing route.room_min both ways names the crossing; staying on one side is silent; exactly at route.room_min is back", () => {
  const at = (room) => S(QUIET_CTX, row("0123ab", { room }));
  assert.deepEqual(diff(at("0.95"), at("0.85")), ["CHANGE 0123ab room 0.85 below route.room_min 0.9: fewer workers here"]);
  assert.deepEqual(diff(at("0.85"), at("0.80")), []); // stays below
  assert.deepEqual(diff(at("0.85"), at("0.95")), ["CHANGE 0123ab room 0.95 back at or above route.room_min 0.9: room is back"]);
  assert.deepEqual(diff(at("0.89"), at("0.90")), ["CHANGE 0123ab room 0.90 back at or above route.room_min 0.9: room is back"]);
  assert.deepEqual(diff(at("0.95"), at("0.95")), []);
  assert.deepEqual(diff(S(QUIET_CTX, row("0123ab", { room: "0.95" }), 0.8), S(QUIET_CTX, row("0123ab", { room: "0.85" }), 0.8)), []); // config 0.8: 0.85 never crosses
});

test("diff: room '-' on either side never crosses route.room_min", () => {
  assert.deepEqual(diff(S(QUIET_CTX, row("0123ab", { room: "-" })), S(QUIET_CTX, row("0123ab", { room: "0.50" }))), []);
  assert.deepEqual(diff(S(QUIET_CTX, row("0123ab", { room: "0.50" })), S(QUIET_CTX, row("0123ab", { room: "-" }))), []);
});

test("diff: an account that appears or disappears between two readings: an open one is silent; a vanished one is silent; a closed first sighting is not announced by the tool hook (GAP, reported)", () => {
  const a = S(QUIET_CTX, row("0123ab"));
  assert.deepEqual(diff(a, S(QUIET_CTX, [row("0123ab"), row("89abcd")].join("\n"))), []); // new and open
  assert.deepEqual(diff(S(QUIET_CTX, row("4567cd", { state: "closed stop", room: "0.10" })), S(QUIET_CTX, "")), []); // gone
  // GAP: diff() compares accounts the old reading had; a new closed account is named by the prompt line() only
  assert.deepEqual(diff(a, S(QUIET_CTX, [row("0123ab"), row("89abcd", { state: "closed 7d full", room: "0.00" })].join("\n"))), []);
  assert.match(line(S(QUIET_CTX, [row("0123ab"), row("89abcd", { state: "closed 7d full", room: "0.00" })].join("\n"))), /- 89abcd closed 7d full room 0\.00: no new worker/);
});

test("quota group name with spaces (Antigravity: 'Claude and GPT models') parses as the account key, with its state and room", () => {
  const q = [row("Claude and GPT models", { state: "closed 5h", room: "0.40", u5: "100" }), row("Gemini Models", { room: "1.20" })].join("\n");
  const s = summarize(QUIET_CTX, q);
  assert.deepEqual(Object.keys(s.accts), ["Claude and GPT models", "Gemini Models"]);
  assert.deepEqual([s.accts["Claude and GPT models"].closed, s.accts["Claude and GPT models"].room, s.accts["Claude and GPT models"].used5], [true, 0.4, "100"]);
  assert.equal(line(S(QUIET_CTX, q)), `pace: action needed\n- Claude and GPT models closed 5h room 0.40: ${STOP}`);
});

test("overrun: a row newer than the STALE reading extends the STALE text in line and diff; an older row leaves it unchanged", () => {
  const t = 1_800_000_000;
  const stale = (overrun) => ({ ...S(QUIET_CTX, row("4567cd", { state: "closed stale 40m", room: "0.20", u5: "100" })), t, overrun }); // reading time = t - 2400 s
  const newer = { t: t - 600, pid: 1, started: t - 900, due: ["okp", "codex"] }; // after the reading
  const older = { t: t - 3000, pid: 1, started: t - 3300, due: ["okp"] }; // before the reading
  const suffix = "; last sampler run did not finish (10 min ago, sampling okp, codex)";
  assert.ok(line(stale(newer)).endsWith(`${STALE}${suffix}`));
  assert.equal(line(stale(older)), line(stale(null)));
  assert.ok(line(stale(null)).endsWith(STALE));
  const old = { ...S(QUIET_CTX, row("4567cd", { state: "closed 5h full", room: "0.20", u5: "100" })), t: t - 60 };
  assert.deepEqual(diff(old, stale(newer)), [`CHANGE 4567cd ${STALE}${suffix}`]);
  assert.deepEqual(diff(old, stale(older)), [`CHANGE 4567cd ${STALE}`]);
});

test("failed fit: quota_status's fits.json line reaches the PM in line, once as a CHANGE, and goes away when quota_status no longer prints it", () => {
  const fits = "fits.json written 160 h ago (older than fit.refresh_h); the last scheduled fit failed 12-24 21:18: rc 1; ModuleNotFoundError: No module named 'numpy': repair: uv run x";
  const ok = S(QUIET_CTX, row("0123ab")), failed = S(QUIET_CTX, `${row("0123ab")}\n${fits}`);
  assert.deepEqual(failed.accts, ok.accts); // no account made of it
  assert.equal(line(failed), `pace: action needed\n- ${fits}`);
  assert.deepEqual(diff(ok, failed), ["CHANGE the scheduled %/$ fit failed: see the fits.json line"]);
  assert.deepEqual(diff(failed, failed), []);
  assert.deepEqual(diff(failed, ok), []);
  assert.equal(line(ok), "");
});

test("failed fit: a quota_status timeout keeps the known failure, so its return is not announced again", () => withHome(({ home, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const f = write("drive-fit.mjs", `import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)}, transcript_path: "t.jsonl" };
const out = [];
for (const quota of ["", "fits.json missing (no cost fit); the last scheduled fit failed 12-24 21:18: rc 1: repair: x", null, "fits.json missing (no cost fit); the last scheduled fit failed 12-24 21:18: rc 1: repair: x"])
  out.push(await pace(claudeEvent(p), "prompt", async (n) => (n === "context_usage.py" ? ${JSON.stringify(QUIET_CTX)} : quota)));
process.stdout.write(JSON.stringify(out));`);
  const out = JSON.parse(run(f).out);
  assert.equal(out[0], "");
  assert.match(out[1], /CHANGE the scheduled %\/\$ fit failed/);
  assert.doesNotMatch(out[2] + out[3], /CHANGE/);
}));

// The shipped route.room_min (0.9) is the pace hook's line when the user config does not set it; the hook reads the config per run.
test("pace: a user config without route.room_min reads the shipped 0.9 (0.85 speaks); with route.room_min 0.8 the same 0.85 is silent; nothing to say -> empty", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  write(".agent-pm-kit/delegation-orchestrator/config.json", JSON.stringify({ "pace.check_s": 30 }));
  const drive = (name, quota, sid = SID, ctx = QUIET_CTX) => `import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(sid)}, cwd: ${JSON.stringify(home)}, transcript_path: "t.jsonl" };
const text = await pace(claudeEvent(p), "prompt", async (n) => (n === "context_usage.py" ? ${JSON.stringify(ctx)} : ${JSON.stringify(quota)}));
process.stdout.write(JSON.stringify({ ${name}: text }));`;
  const at85 = write("drive-085.mjs", drive("text", row("0123ab", { room: "0.85" })));
  const o1 = JSON.parse(run(at85).out);
  assert.match(o1.text, /0123ab open room 0\.85: room below route\.room_min 0\.9: fewer workers here/);
  const at95 = write("drive-095.mjs", drive("text", row("0123ab", { room: "0.95" }), SID.replace("6666", "7777"))); // fresh session: no earlier reading to cross from
  assert.equal(JSON.parse(run(at95).out).text, "");  // nothing to say
  write(".agent-pm-kit/delegation-orchestrator/config.json", JSON.stringify({ "route.room_min": 0.8 }));
  const t08 = JSON.parse(run(at85).out).text; // 0.85 is above a configured 0.8: no room line; the config change itself is announced once
  assert.match(t08, /CHANGE config: .*route\.room_min=0\.8/);
  assert.doesNotMatch(t08, /room below/);
}));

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

test("diff: no band change from or to null (no usage yet on the first prompt)", () => {
  const none = summarize(`parent ${SID}: no main-thread usage in t.jsonl`, "");
  const normal = summarize(CTX.replace("under 50 % (fixture rule)", "normal"), "");
  assert.deepEqual(diff(none, normal), []);
  assert.deepEqual(diff(normal, none), []);
  assert.deepEqual(diff(none, summarize(CTX, "")), []); // a real band rule after it: silent too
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
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)}, transcript_path: "t.jsonl" };
const asked = [];
const tool = async (name, args) => (asked.push(name), name === "context_usage.py" ? ${JSON.stringify(CTX)} : "");
const prompt = await pace(claudeEvent(p), "prompt", tool);
const file = ${JSON.stringify(path.join(state, "cache", "pace", `${SID}.json`))};
const before = fs.readFileSync(file, "utf8");
const n = asked.length;
const later = await pace(claudeEvent(p), "tool", tool);
process.stdout.write(JSON.stringify({ prompt, asked: asked.slice(0, n), later, askedLater: asked.slice(n), same: fs.readFileSync(file, "utf8") === before, t: JSON.parse(before).t }));`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  const o = JSON.parse(r.out);
  assert.match(o.prompt, /^\[hook:pace -> PM; not from the Manager\]\npace: action needed\n- ctx 45K, band: under 50 % \(fixture rule\)/);
  assert.deepEqual(o.asked.sort(), ["context_usage.py", "quota_status.py"]);
  assert.equal(typeof o.t, "number");
  assert.deepEqual([o.later, o.askedLater, o.same], ["", [], true]);
}));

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
  const script = write("drive.mjs", `import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const ctx = ${JSON.stringify(CTX.replace("under 50 % (fixture rule)", "over 80 % (fixture rule)"))};
const tool = (timedOut) => async (name) => (name === "context_usage.py" ? (timedOut ? null : ctx) : "");
await pace(claudeEvent(p), "prompt", tool(false));
const text = await pace(claudeEvent(p), "prompt", tool(true));
process.stdout.write(text);`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  assert.doesNotMatch(r.out, /gave no parent line|CHANGE/);
  assert.equal(r.out, ""); // same action text in this context; timeout state still leaves the stored band unchanged
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "cache", "pace", `${SID}.json`), "utf8")).band, "over 80 % (fixture rule)");
  assert.match(fs.readFileSync(path.join(state, "hook-errors.log"), "utf8"), /context_usage\.py timed out/);
}));

test("pace: a context_usage timeout while the state reads no usage keeps the null band, so the next reading announces no band change", () => withHome(({ home, state, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const script = write("drive.mjs", `import fs from "node:fs";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const reading = (ctx) => async (name) => (name === "context_usage.py" ? ctx : "");
const file = ${JSON.stringify(path.join(state, "cache", "pace", `${SID}.json`))};
const first = await pace(claudeEvent(p), "prompt", reading(${JSON.stringify(`parent ${SID}: no main-thread usage in t.jsonl`)}));
const timedOut = await pace(claudeEvent(p), "prompt", reading(null));
const band = JSON.parse(fs.readFileSync(file, "utf8")).band;
const next = await pace(claudeEvent(p), "prompt", reading(${JSON.stringify(CTX.replace("under 50 % (fixture rule)", "normal"))}));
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

// Worker wrap-up. Fixture caps: wrapNote takes them as arguments; the hook runs read the shipped worker.caps_k (haiku 250, haiku:native 200) and wrap_up_pct 70.
test("wrapNote: silent below pct; WRAP once at pct of the cap; CAP once at the cap; a jump says CAP only; no cap -> silent", () => {
  assert.deepEqual(wrapNote(104_999, 150, 70, "claude-haiku-5-5", 0), { said: 0, text: "" });
  const w = wrapNote(105_000, 150, 70, "claude-haiku-5-5", 0);
  assert.equal(w.said, 1);
  assert.match(w.text, /^Context 105K, past 70 % of your 150K impl soft cap \(claude-haiku-5-5\): start wrapping up/);
  assert.deepEqual(wrapNote(140_000, 150, 70, "claude-haiku-5-5", 1), { said: 1, text: "" });
  const c = wrapNote(150_000, 150, 70, "claude-haiku-5-5", 1);
  assert.equal(c.said, 2);
  assert.match(c.text, /^Context 150K reached your 150K impl soft cap \(claude-haiku-5-5\)\. At the cap \(rules section Worker\): commit, write the state note \(done \/ next \/ traps\) at `\.tmp\/<Task>\/state\.md`, then stop, or hand back `need <K>K: <reason>` \(K = total context to finish; id \?\) for the PM to extend or decline; never extend yourself; do not run the definition of done\.$/);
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
import { wrapUp } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const out = [];
for (const s of ${JSON.stringify(steps)}) {
  const file = path.join(${JSON.stringify(path.join(state, "cache", "pace"))}, "worker-" + s.p.session_id + (s.p.agent_id ? "." + s.p.agent_id : "") + ".json");
  if (s.fresh) fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), t: 0 }));
  let args = null;
  const text = await wrapUp(claudeEvent(s.p), async (name, a) => { args = [name, ...a]; return s.reply; });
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
  // lib/brief.ts: only a whole-line `Role: <role>` counts. Prose "Role: researcher and more" / "Role: of" is no role -> implementer, capped like any worker (the old `\w+` read it as researcher / "of")
  const prose = (line) => JSON.stringify({ type: "user", message: { content: `Act as the implementation sub-agent for this task.\n\n${line}\nTask: t` } });
  const pr = write("p/pr.jsonl", [prose("Role: researcher and more"), usage(500_000)].join("\n") + "\n");
  const po = write("p/po.jsonl", [prose("Role: of the work"), usage(500_000)].join("\n") + "\n");
  const [prosed, prosedOf] = wrap(h, [
    { p: { ...input, session_id: sid(7), transcript_path: pr }, reply: reply(500_000) },
    { p: { ...input, session_id: sid(8), transcript_path: po }, reply: reply(500_000) },
  ]);
  assert.equal(prosed.args?.[0], "context_usage.py");
  assert.equal(prosedOf.args?.[0], "context_usage.py");
}));

test("capSub: brief Kind -> worker.caps_k sub-key (lib/worker-caps.ts)", () => {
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

test("pace prompt: digit-only changes stay quiet; room, band, closed and policy transitions speak", () => withHome(({ home, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const script = write("pace-repeat.mjs", `import fs from "node:fs";
import path from "node:path";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
import { stateRoot } from ${JSON.stringify(new URL("../lib/paths.ts", import.meta.url).href)};
const sid = ${JSON.stringify(SID)}, p = { session_id: sid, cwd: ${JSON.stringify(home)} };
let ctx = ${JSON.stringify(CTX)}, quota = ${JSON.stringify(row("0123ab", { room: "0.85" }))};
const read = async (name) => name === "context_usage.py" ? ctx : quota, prompt = () => pace(claudeEvent(p), "prompt", read);
const first = await prompt(); ctx = ctx.replace("45K", "46K"); quota = ${JSON.stringify(row("0123ab", { room: "0.86" }))};
const repeat = await prompt(); quota = ${JSON.stringify(row("0123ab", { room: "0.95" }))};
const room = await prompt(); ctx = ctx.replace("under 50 % (fixture rule)", "over 80 % (fixture rule)");
const band = await prompt();
quota = ${JSON.stringify(row("0123ab", { room: "0.95" }) + "\n" + row("4567cd", { state: "closed 7d full", room: "0.20", left: "0", tl: "0", u5: "100" }))};
const closed = await prompt();
const dir = path.join(stateRoot(), "delegation-orchestrator"); fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ "route.room_min": 0.8 }));
const policy = await prompt();
process.stdout.write(JSON.stringify({ first, repeat, room, band, closed, policy }));`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  const o = JSON.parse(r.out);
  assert.match(o.first, /pace: action needed/);
  assert.equal(o.repeat, "");
  assert.match(o.room, /back at or above route\.room_min/);
  assert.match(o.band, /CHANGE context band/);
  assert.match(o.closed, /4567cd closed 7d full.*no new worker on this account/);
  assert.match(o.policy, /CHANGE config:/);
}));

test("pace prompt: missing, malformed or unwritable state cannot silence the full action text", () => withHome(({ home, run, write }) => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const script = write("pace-state-failure.mjs", `import fs from "node:fs";
import path from "node:path";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
import { stateRoot } from ${JSON.stringify(new URL("../lib/paths.ts", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const ctx = ${JSON.stringify(QUIET_CTX)}, quota = ${JSON.stringify(row("0123ab", { state: "closed 7d full", room: "0.20", left: "0", tl: "0", u5: "100" }))};
const read = async (name) => name === "context_usage.py" ? ctx : quota;
const first = await pace(claudeEvent(p), "prompt", read), dir = path.join(stateRoot(), "cache", "pace"), file = path.join(dir, ${JSON.stringify(SID + ".json")});
fs.writeFileSync(file, "{broken"); const broken = await pace(claudeEvent(p), "prompt", read);
fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.writeFileSync(dir, "blocked");
const unwritable = await pace(claudeEvent(p), "prompt", read);
process.stdout.write(JSON.stringify({ first, broken, unwritable }));`);
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  const o = JSON.parse(r.out);
  for (const text of Object.values(o)) assert.match(text, /pace: action needed/);
}));
