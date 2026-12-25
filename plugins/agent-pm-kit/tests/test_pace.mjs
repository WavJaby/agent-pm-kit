// SPDX-License-Identifier: MIT
// pace: action and transition lines from fixture readings; hook runs with and without the usage log, for PM and Worker payloads.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diff, line, accountsOf, wrapNote } from "../lib/pace.ts";
import { claudeTranscript } from "../lib/platform/claude-transcript.ts";
import { shellWrites } from "../lib/platform/shell-reads.ts";
import { capSub } from "../lib/worker-caps.ts";
import { SID, hook, withHome } from "./harness.mjs";

// lib/context-usage.ts pmContext readings
const CTX = { session: SID, ctx: "45K", band: "under 50 % (fixture rule)" };
const QUIET_CTX = { ...CTX, band: "normal" };
const STOP = "no new worker on this account";
const STALE = "quota reading STALE: check the usage-sample task before pacing on it";
// the fields of a lib/routing/accounts.ts row the hook reads; state as quota_status words it
const row = (acct, { label = "", state = "open", room = 1 } = {}) => {
  const [name, t3_provider = null] = label.split(", ");
  return { acct, name: name || null, t3_provider, room, first: state === "first", closed: state.startsWith("closed ") ? state.slice(7) : "" };
};
// a stored measure; roomMin = cfg["route.room_min"] (shipped 0.9)
const S = ({ ctx, band }, rows, roomMin = 0.9) => ({ ctx, band, accts: accountsOf([rows].flat()), roomMin });

test("accounts: one entry per row: state, room to 2 decimals, label, age of a stale one; no room is null", () => {
  assert.deepEqual(accountsOf([row("0123ab", { label: "work, prov_w", room: 0.9549 }), row("4567cd", { state: "closed stale 40m", room: 0.2 }), row("89abcd", { state: "closed stop", room: null }), row("eeee00000005", { state: "first" })]), {
    "0123ab": { label: "work, prov_w", state: "open", closed: false, room: 0.95, stale: false, age: null },
    "4567cd": { label: "", state: "closed stale 40m", closed: true, room: 0.2, stale: true, age: 40 },
    "89abcd": { label: "", state: "closed stop", closed: true, room: null, stale: false, age: null },
    eeee00000005: { label: "", state: "first", closed: false, room: 1, stale: false, age: null },
  });
});

test("line: nothing to say -> empty output: open or first accounts at or above route.room_min, no stale reading, quiet band or bands off; no quota reading", () => {
  const q = [row("0123ab", { room: 0.9 }), row("4567cd", { state: "first", room: 1.2 }), row("89abcd", { room: null })];
  assert.equal(line(S(QUIET_CTX, q)), "");
  assert.equal(line(S({ ...QUIET_CTX, band: "" }, q)), ""); // bands off for this family
  assert.equal(line(S({ ...QUIET_CTX, band: "normal (extended to 400K by the PM)" }, q)), ""); // a PM extension below its K: still normal
  assert.equal(line(S(QUIET_CTX, [])), "");
});

test("line: each closed reason quota_status prints names the stop; a stale closed state also names the STALE reading", () => {
  for (const reason of ["stop", "7d full", "5h full", "5h"]) {
    assert.equal(line(S(QUIET_CTX, row("4567cd", { state: `closed ${reason}`, room: 0.5 }))), `pace: action needed\n- 4567cd closed ${reason} room 0.50: ${STOP}`, reason);
  }
  assert.equal(line(S(QUIET_CTX, row("4567cd", { state: "closed stale 42m", room: 0.5 }))), `pace: action needed\n- 4567cd closed stale 42m room 0.50: ${STOP}; ${STALE}`);
});

test("line: a closed account is named in the band line's list with its state and no room comparison", () => {
  assert.equal(line(S(CTX, [row("0123ab", { room: 0.95 }), row("4567cd", { state: "closed stop", room: 0.1 })])), ["pace: action needed", "- ctx 45K, band: under 50 % (fixture rule)", `- 4567cd closed stop room 0.10: ${STOP}`].join("\n"));
});

test("line: an open account whose room is below route.room_min names the room; the config value (not 0.9) decides the line", () => {
  const q = row("0123ab", { room: 0.85 });
  assert.equal(line(S(QUIET_CTX, q)), "pace: action needed\n- 0123ab open room 0.85: room below route.room_min 0.9: fewer workers here");
  assert.equal(line(S(QUIET_CTX, q, 0.8)), ""); // route.room_min 0.8: 0.85 is above it
  assert.equal(line(S(QUIET_CTX, row("0123ab", { room: 0.9 }))), ""); // at the line: not below
});

test("diff: each closed reason announces the closing; open again names where the account came from (closed -> open, first)", () => {
  // rooms stay below route.room_min on both sides, so only the state transition speaks
  const open = S(QUIET_CTX, row("4567cd", { room: 0.5 }));
  for (const reason of ["stop", "7d full", "5h full", "5h"]) {
    assert.deepEqual(diff(open, S(QUIET_CTX, row("4567cd", { state: `closed ${reason}`, room: 0.5 }))), [`CHANGE 4567cd closed ${reason}: ${STOP}`], reason);
  }
  const closed = S(QUIET_CTX, row("4567cd", { state: "closed 5h full", room: 0.5 }));
  assert.deepEqual(diff(closed, S(QUIET_CTX, row("4567cd", { room: 0.5 }))), ["CHANGE 4567cd open again (open): workers may be dispatched here"]);
  assert.deepEqual(diff(S(QUIET_CTX, row("4567cd", { state: "closed stop", room: 0.5 })), S(QUIET_CTX, row("4567cd", { state: "first", room: 0.5 }))), ["CHANGE 4567cd open again (first): workers may be dispatched here"]);
});

test("diff: a stale reading on a closed account: the closing and the STALE reading each name their transition", () => {
  const old = S(QUIET_CTX, row("4567cd", { state: "closed 5h full", room: 0.0 }));
  assert.deepEqual(diff(old, S(QUIET_CTX, row("4567cd", { state: "closed stale 40m", room: 0.0 }))), [`CHANGE 4567cd ${STALE}`]);
});

test("diff: room crossing route.room_min both ways names the crossing; staying on one side is silent; exactly at route.room_min is back", () => {
  const at = (room) => S(QUIET_CTX, row("0123ab", { room }));
  assert.deepEqual(diff(at(0.95), at(0.85)), ["CHANGE 0123ab room 0.85 below route.room_min 0.9: fewer workers here"]);
  assert.deepEqual(diff(at(0.85), at(0.8)), []); // stays below
  assert.deepEqual(diff(at(0.85), at(0.95)), ["CHANGE 0123ab room 0.95 back at or above route.room_min 0.9: room is back"]);
  assert.deepEqual(diff(at(0.89), at(0.9)), ["CHANGE 0123ab room 0.90 back at or above route.room_min 0.9: room is back"]);
  assert.deepEqual(diff(at(0.95), at(0.95)), []);
  assert.deepEqual(diff(S(QUIET_CTX, row("0123ab", { room: 0.95 }), 0.8), S(QUIET_CTX, row("0123ab", { room: 0.85 }), 0.8)), []); // config 0.8: 0.85 never crosses
});

test("diff: room '-' on either side never crosses route.room_min", () => {
  assert.deepEqual(diff(S(QUIET_CTX, row("0123ab", { room: null })), S(QUIET_CTX, row("0123ab", { room: 0.5 }))), []);
  assert.deepEqual(diff(S(QUIET_CTX, row("0123ab", { room: 0.5 })), S(QUIET_CTX, row("0123ab", { room: null }))), []);
});

test("diff: an account that appears or disappears between two readings: an open one is silent; a vanished one is silent; a closed first sighting is not announced by the tool hook (GAP, reported)", () => {
  const a = S(QUIET_CTX, row("0123ab"));
  assert.deepEqual(diff(a, S(QUIET_CTX, [row("0123ab"), row("89abcd")])), []); // new and open
  assert.deepEqual(diff(S(QUIET_CTX, row("4567cd", { state: "closed stop", room: 0.1 })), S(QUIET_CTX, [])), []); // gone
  // GAP: diff() compares accounts the old reading had; a new closed account is named by the prompt line() only
  assert.deepEqual(diff(a, S(QUIET_CTX, [row("0123ab"), row("89abcd", { state: "closed 7d full", room: 0.0 })])), []);
  assert.match(line(S(QUIET_CTX, [row("0123ab"), row("89abcd", { state: "closed 7d full", room: 0.0 })])), /- 89abcd closed 7d full room 0\.00: no new worker/);
});

test("quota group name with spaces (Antigravity: 'Claude and GPT models') parses as the account key, with its state and room", () => {
  const q = [row("Claude and GPT models", { state: "closed 5h", room: 0.4 }), row("Gemini Models", { room: 1.2 })];
  const s = S(QUIET_CTX, q);
  assert.deepEqual(Object.keys(s.accts), ["Claude and GPT models", "Gemini Models"]);
  assert.deepEqual([s.accts["Claude and GPT models"].closed, s.accts["Claude and GPT models"].room], [true, 0.4]);
  assert.equal(line(S(QUIET_CTX, q)), `pace: action needed\n- Claude and GPT models closed 5h room 0.40: ${STOP}`);
});

test("overrun: a row newer than the STALE reading extends the STALE text in line and diff; an older row leaves it unchanged", () => {
  const t = 1_800_000_000;
  const stale = (overrun) => ({ ...S(QUIET_CTX, row("4567cd", { state: "closed stale 40m", room: 0.2 })), t, overrun }); // reading time = t - 2400 s
  const newer = { t: t - 600, pid: 1, started: t - 900, due: ["okp", "codex"] }; // after the reading
  const older = { t: t - 3000, pid: 1, started: t - 3300, due: ["okp"] }; // before the reading
  const suffix = "; last sampler run did not finish (10 min ago, sampling okp, codex)";
  assert.ok(line(stale(newer)).endsWith(`${STALE}${suffix}`));
  assert.equal(line(stale(older)), line(stale(null)));
  assert.ok(line(stale(null)).endsWith(STALE));
  const old = { ...S(QUIET_CTX, row("4567cd", { state: "closed 5h full", room: 0.2 })), t: t - 60 };
  assert.deepEqual(diff(old, stale(newer)), [`CHANGE 4567cd ${STALE}${suffix}`]);
  assert.deepEqual(diff(old, stale(older)), [`CHANGE 4567cd ${STALE}`]);
});

// The shipped route.room_min (0.9) is the pace hook's line when the user config does not set it; the hook reads the config per run.
test("pace: a user config without route.room_min reads the shipped 0.9 (0.85 speaks); with route.room_min 0.8 the same 0.85 is silent; nothing to say -> empty", () =>
  withHome(({ home, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    write(".agent-pm-kit/delegation-orchestrator/config.json", JSON.stringify({ "pace.check_s": 30 }));
    const drive = (name, quota, sid = SID, ctx = QUIET_CTX) => `import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(sid)}, cwd: ${JSON.stringify(home)}, transcript_path: "t.jsonl" };
const text = await pace(claudeEvent(p), "prompt", async () => (${JSON.stringify(ctx)}), () => ${JSON.stringify([quota])});
process.stdout.write(JSON.stringify({ ${name}: text }));`;
    const at85 = write("drive-085.mjs", drive("text", row("0123ab", { room: 0.85 })));
    const o1 = JSON.parse(run(at85).out);
    assert.match(o1.text, /0123ab open room 0\.85: room below route\.room_min 0\.9: fewer workers here/);
    const at95 = write("drive-095.mjs", drive("text", row("0123ab", { room: 0.95 }), SID.replace("6666", "7777"))); // fresh session: no earlier reading to cross from
    assert.equal(JSON.parse(run(at95).out).text, ""); // nothing to say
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
  const t = 1_800_000_000,
    R = t + 3 * 86400;
  const ovr = { work: { policy: "burn", until: R, end: "7d_reset" }, "reset-at:alt": { until: R }, timed: { policy: "burn", until: R } };
  const s0 = { t, band: "", accts: {}, ovr };
  const s1 = { t: t + 60, band: "", accts: {}, ovr: {} }; // accounts.json rewritten: all three gone before R
  const hm = new Date((t + 60) * 1000).toTimeString().slice(0, 5);
  assert.deepEqual(diff(s0, s1), [`CHANGE work: 7d reset at ${hm} -> policy burn ended, now pace`, `CHANGE alt: early 7d reset seen at ${hm} -> reset-at cleared, pacing to the provider's reset`]); // timed: a manager removal, CHANGE config names it
  assert.deepEqual(diff(s1, { t: R + 60, band: "", accts: {}, ovr: {} }), []); // gone from the stored state: its time end has nothing left to announce
  assert.deepEqual(diff({ ...s0, ovr: { "reset-at:alt": ovr["reset-at:alt"] } }, { t: R + 60, band: "", accts: {}, ovr: {} }), [`CHANGE alt: early 7d reset time ${new Date(R * 1000).toTimeString().slice(0, 5)} passed -> reset-at cleared, pacing to the provider's reset`]);
});

test("diff: a burn set again after an early 7d-reset end is announced when that one ends too", () => {
  const t = 1_800_000_000,
    R = t + 86400,
    R2 = t + 7 * 86400;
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
  const none = S({ ctx: "-", band: null }, []);
  const normal = S(QUIET_CTX, []);
  assert.deepEqual(diff(none, normal), []);
  assert.deepEqual(diff(normal, none), []);
  assert.deepEqual(diff(none, S(CTX, [])), []); // a real band rule after it: silent too
});

test("pace hook: silent without the usage log in both modes, with no state written", () =>
  withHome(({ home, state, run }) => {
    const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "t.jsonl"), prompt: "hi" };
    for (const mode of ["prompt", "tool"]) {
      const r = run(hook("pace.mjs"), [mode], { input });
      assert.deepEqual([r.rc, r.out, r.err], [0, "", ""]);
    }
    assert.equal(fs.existsSync(path.join(state, "cache")), false);
  }));

test("pace hook: Workers and print-mode runs get nothing, even with a log", () =>
  withHome(({ home, state, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "t.jsonl"), prompt: "hi" };
    assert.equal(run(hook("pace.mjs"), ["prompt"], { input: { ...input, agent_id: "a1" } }).out, "");
    assert.equal(run(hook("pace.mjs"), ["prompt"], { input, extraEnv: { T3CODE_THREAD_ID: "thread:delegated-task:x" } }).out, "");
    assert.equal(run(hook("pace.mjs"), ["prompt"], { input, extraEnv: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }).out, "");
    assert.equal(fs.existsSync(path.join(state, "cache")), false);
  }));

test("pace: with a log, prompt measures (one reading of the payload's transcript) and writes the session state; a tool call inside pace.check_s is silent, asks nothing and rewrites nothing", () =>
  withHome(({ home, state, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    const script = write(
      "drive.mjs",
      `import fs from "node:fs";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)}, transcript_path: "t.jsonl" };
const asked = [];
const read = async (where) => (asked.push(where), ${JSON.stringify(CTX)});
const prompt = await pace(claudeEvent(p), "prompt", read);
const file = ${JSON.stringify(path.join(state, "cache", "pace", `${SID}.json`))};
const before = fs.readFileSync(file, "utf8");
const n = asked.length;
const later = await pace(claudeEvent(p), "tool", read);
process.stdout.write(JSON.stringify({ prompt, asked: asked.slice(0, n), later, askedLater: asked.slice(n), same: fs.readFileSync(file, "utf8") === before, t: JSON.parse(before).t }));`,
    );
    const r = run(script);
    assert.equal(r.rc, 0, r.err);
    const o = JSON.parse(r.out);
    assert.match(o.prompt, /^\[hook:pace -> PM; not from the Manager\]\npace: action needed\n- ctx 45K, band: under 50 % \(fixture rule\)/);
    assert.deepEqual(o.asked, [{ platform: "claude", cwd: home, transcript: "t.jsonl" }]);
    assert.equal(typeof o.t, "number");
    assert.deepEqual([o.later, o.askedLater, o.same], ["", [], true]);
  }));

test("pace hook: with an account in the log, the direct run reads the transcript's own band, with no swallowed error", () =>
  withHome(({ home, state, run, write }) => {
    const now = Math.floor(Date.now() / 1000);
    write(".agent-pm-kit/usage-log.jsonl", [0, 1800, 3600].map((ago) => JSON.stringify({ t: now - 3600 + ago, used5: 10 + ago / 600, reset5: now + 7200, used7: 20 + ago / 3600, reset: now + 86400, acct: "aaaa00000001" })).join("\n") + "\n");
    const input = { session_id: SID, cwd: home, transcript_path: write(`p/${SID}.jsonl`, usage(290_000) + "\n"), prompt: "hi" };
    const r = run(hook("pace.mjs"), ["prompt"], { input, extraEnv: { PATH: "" } });
    assert.equal(r.rc, 0);
    assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /^\[hook:pace -> PM.*\npace: action needed\n- ctx 290K, band: 285K: scope: /); // context.bands_k default: scope from 285K
  }));

// Every transcript read leaves one file in the store (<state>/cache/quota-report/v3), so its files count the reads. A plan fit + spend of the last day: what makes quota_status open transcripts.
test("pace hook: accounts are answered from the meters; no transcript is parsed, on an empty store too", () =>
  withHome(({ home, state, run, write }) => {
    const now = Math.floor(Date.now() / 1000),
      acct = "aaaa00000001",
      store = path.join(state, "cache", "quota-report", "v3");
    write(".agent-pm-kit/usage-log.jsonl", [1000, 900, 0].map((ago) => JSON.stringify({ t: now - ago, acct, used5: ago > 900 ? 9 : 10, reset5: now + 7200, used7: ago > 900 ? 79 : 80, reset: now + 84 * 3600 }) + "\n").join("")); // 20 left / half the week = 0.40
    write(".agent-pm-kit/accounts.json", { accounts: { [acct]: { plan: "pro" } } });
    write(".agent-pm-kit/routing/fits.json", { plans: { pro: { opus: { w5: 0.5, w7: 0.1 } } }, k75: { pro: { value: 0.2, lo: 0.2, hi: 0.2, n: 30 } }, tasks: [], ratio: 2, spread: 2 });
    write(".agent-pm-kit/session-acct.jsonl", JSON.stringify({ t: now - 5000, session_id: "s1", acct, cfg: ".claude" }) + "\n");
    write(".claude/projects/p/s1.jsonl", JSON.stringify({ type: "assistant", timestamp: new Date((now - 600) * 1000).toISOString(), requestId: "r1", message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: 60_000 } } }) + "\n");
    const r = run(hook("pace.mjs"), ["prompt"], { input: { session_id: SID, cwd: home, transcript_path: path.join(home, "t.jsonl"), prompt: "hi" } });
    assert.equal(r.rc, 0, r.err);
    assert.equal(fs.existsSync(store), false);
    assert.match(JSON.parse(r.out).hookSpecificOutput.additionalContext, /aaaa00000001 open room 0\.40: room below route\.room_min/);
  }));

// A read that throws: logged like any hook failure, ctx + band stay as the last measure had them, and the accounts are still announced.
test("pace: a failing context read keeps the previous band, still announces the accounts, and logs to hook-errors.log", () =>
  withHome(({ home, state, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    const script = write(
      "drive.mjs",
      `import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const rows = (room) => () => [{ ...${JSON.stringify(row("0123ab"))}, room }], broken = async () => { throw new Error("read broke"); };
await pace(claudeEvent(p), "prompt", async () => (${JSON.stringify(CTX)}), rows(1));
process.stdout.write(await pace(claudeEvent(p), "prompt", broken, rows(0.5)));`,
    );
    const r = run(script);
    assert.equal(r.rc, 0, r.err);
    assert.match(r.out, /- ctx 45K, band: under 50 %/);
    assert.match(r.out, /CHANGE 0123ab room 0\.50 below/);
    assert.doesNotMatch(r.out, /CHANGE context band/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(state, "cache", "pace", `${SID}.json`), "utf8")).band, CTX.band);
    assert.match(fs.readFileSync(path.join(state, "hook-errors.log"), "utf8"), /read broke/);
  }));

test("pace: a failing context read on the first prompt, or after a reading with no usage yet, leaves the band null: the next reading announces no band change", () =>
  withHome(({ home, state, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    const script = write(
      "drive.mjs",
      `import fs from "node:fs";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const reading = (c) => async () => { if (c === "broken") throw new Error("read broke"); return c; };
const file = ${JSON.stringify(path.join(state, "cache", "pace", `${SID}.json`))};
const out = [];
for (const c of ["broken", { session: "", ctx: null, band: "" }, "broken", null, ${JSON.stringify(QUIET_CTX)}]) out.push([await pace(claudeEvent(p), "prompt", reading(c)), JSON.parse(fs.readFileSync(file, "utf8")).band]);
process.stdout.write(JSON.stringify(out));`,
    );
    const r = run(script);
    assert.equal(r.rc, 0, r.err);
    assert.deepEqual(JSON.parse(r.out), [
      ["", null],
      ["", null],
      ["", null],
      ["", null],
      ["", "normal"],
    ]);
  }));

test("pace hook: an unknown mode exits 0 with a stderr note and no output", () =>
  withHome(({ home, run, write }) => {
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
  assert.match(
    c.text,
    /^Context 150K reached your 150K impl soft cap \(claude-haiku-5-5\)\. At the cap \(rules section Worker\): commit, write the state note \(done \/ next \/ traps\) at `\.tmp\/<Task>\/state\.md`, then stop, or hand back `need <K>K: <reason>` \(K = total context to finish; id \?\) for the PM to extend or decline; never extend yourself; do not run the definition of done\.$/,
  );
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

// Worker checks drive wrapUp in-process with contextReport fixtures ({tokens, model, extend}; its transcript, extension and compaction rules are cli/test_context_usage.mjs's).
// steps: [{p, reply, fresh}] -> [{text, args}] per step; reply null = nothing to read (Stop), "broken" = the read fails; fresh = state t reset to 0 first (pace.check_s passed); args = what the read was asked, null when not run.
function wrap({ state, write, run }, steps) {
  const script = write(
    "wrap.mjs",
    `import fs from "node:fs";
import path from "node:path";
import { wrapUp } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { Stop } from ${JSON.stringify(new URL("../lib/context-usage.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const out = [];
for (const s of ${JSON.stringify(steps)}) {
  const file = path.join(${JSON.stringify(path.join(state, "cache", "pace"))}, "worker-" + s.p.session_id + (s.p.agent_id ? "." + s.p.agent_id : "") + ".json");
  if (s.fresh) fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), t: 0 }));
  let args = null;
  const text = await wrapUp(claudeEvent(s.p), async (a) => { args = a; if (s.reply === null) throw new Stop("none"); if (s.reply === "broken") throw new Error("read broke"); return s.reply; });
  out.push({ text, args });
}
process.stdout.write(JSON.stringify(out));`,
  );
  const r = run(script);
  assert.equal(r.rc, 0, r.err);
  return JSON.parse(r.out);
}
const reply = (tokens, extend = null) => ({ tokens, model: "claude-haiku-5-5", extend });
const said = (state, sid, agent) => JSON.parse(fs.readFileSync(path.join(state, "cache", "pace", `worker-${sid}${agent ? `.${agent}` : ""}.json`), "utf8"));

test("pace, worker: a native pm-kit agent measures its own transcript (--agent) against haiku:native 200K; once per check interval; other subagents and researchers get nothing", () =>
  withHome((h) => {
    const { home, state, run } = h;
    const t = path.join(home, "p", "t.jsonl");
    const input = { session_id: SID, cwd: home, transcript_path: t, hook_event_name: "PostToolUse", agent_id: "a1", agent_type: "agent-pm-kit:implementer" };
    const [cap, inside, explore, researcher, gone] = wrap(h, [
      { p: input, reply: reply(210_000) },
      { p: input, reply: reply(210_000) }, // inside pace.check_s
      { p: { ...input, agent_id: "a2", agent_type: "Explore" }, reply: reply(500_000) },
      { p: { ...input, agent_id: "a2", agent_type: "agent-pm-kit:researcher" }, reply: reply(500_000) },
      { p: { ...input, agent_id: "a4" }, reply: null }, // no own transcript: silent, measured time kept
    ]);
    assert.match(cap.text, /^\[hook:pace -> Worker; not from the Manager\]\nContext 210K reached your 200K impl soft cap \(claude-haiku-5-5\)\. .*; id a1\)/);
    assert.deepEqual(cap.args, { platform: "claude", cwd: home, transcript: t, agent: "a1" });
    assert.equal(said(state, SID, "a1").said, 2);
    for (const s of [inside, explore, researcher]) assert.deepEqual(s, { text: "", args: null });
    assert.equal(fs.existsSync(path.join(state, "cache", "pace", `worker-${SID}.a2.json`)), false);
    assert.equal(gone.text, "");
    assert.equal(said(state, SID, "a4").said, 0);
    assert.equal(run(hook("pace.mjs"), ["prompt"], { input: { ...input, agent_id: "a3" } }).out, ""); // prompt mode: no worker check (returns before any tool run)
    assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);
  }));

test("pace, worker: the PM's extension silences it below K and re-arms the cap text at K; its end (extend null) restores the cap", () =>
  withHome((h) => {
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

test("pace, worker: a grant re-arms the levels (said 0, ext K)", () =>
  withHome((h) => {
    const { home, state } = h;
    const input = { session_id: SID, cwd: home, transcript_path: path.join(home, "p", "t.jsonl"), hook_event_name: "PostToolUse", agent_id: "a1", agent_type: "agent-pm-kit:implementer" };
    wrap(h, [
      { p: input, reply: reply(210_000) },
      { p: input, reply: reply(210_000, 250), fresh: true },
    ]);
    const st = said(state, SID, "a1");
    assert.deepEqual([st.said, st.ext], [0, 250]);
  }));

test("pace, worker: a delegated session reads its brief against the haiku entry (250K): WRAP at 70 %; a failing read says nothing, counts nothing and is logged; Kind picks the cap row; research is silent", () =>
  withHome((h) => {
    const { home, state, run, write } = h;
    const t = write("p/w.jsonl", [brief("implementer"), usage(180_000)].join("\n") + "\n");
    const input = { session_id: SID, cwd: home, transcript_path: t, hook_event_name: "PostToolUse" };
    const sid = (n) => SID.replace(/.$/, String(n));
    const res = write("p/r.jsonl", [brief("researcher"), usage(500_000)].join("\n") + "\n");
    const mech = write("p/m.jsonl", [brief("implementer", "mechanical"), usage(315_000)].join("\n") + "\n");
    const rk = write("p/k.jsonl", [brief("implementer", "research"), usage(500_000)].join("\n") + "\n");
    const [broken, wrapped, researcher, mechanical, research] = wrap(h, [
      { p: input, reply: "broken" },
      { p: input, reply: reply(180_000), fresh: true },
      { p: { ...input, session_id: sid(1), transcript_path: res }, reply: reply(500_000) },
      { p: { ...input, session_id: sid(3), transcript_path: mech }, reply: reply(315_000) },
      { p: { ...input, session_id: sid(4), transcript_path: rk }, reply: reply(500_000) },
    ]);
    assert.equal(broken.text, "");
    assert.match(fs.readFileSync(path.join(state, "hook-errors.log"), "utf8"), /read broke/);
    assert.deepEqual(broken.args, { platform: "claude", cwd: home, transcript: t });
    assert.match(wrapped.text, /\nContext 180K, past 70 % of your 250K impl soft cap \(claude-haiku-5-5\): start wrapping up/);
    assert.deepEqual(
      [researcher, research].map((s) => s.args),
      [null, null],
    );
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
    assert.equal(prosed.args?.transcript, pr);
    assert.equal(prosedOf.args?.transcript, po);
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

test("pace prompt: digit-only changes stay quiet; room, band, closed and policy transitions speak", () =>
  withHome(({ home, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    const script = write(
      "pace-repeat.mjs",
      `import fs from "node:fs";
import path from "node:path";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
import { stateRoot } from ${JSON.stringify(new URL("../lib/paths.ts", import.meta.url).href)};
const sid = ${JSON.stringify(SID)}, p = { session_id: sid, cwd: ${JSON.stringify(home)} };
let ctx = ${JSON.stringify(CTX)}, quota = ${JSON.stringify([row("0123ab", { room: 0.85 })])};
const prompt = () => pace(claudeEvent(p), "prompt", async () => ctx, () => quota);
const first = await prompt(); ctx = { ...ctx, ctx: "46K" }; quota = ${JSON.stringify([row("0123ab", { room: 0.86 })])};
const repeat = await prompt(); quota = ${JSON.stringify([row("0123ab", { room: 0.95 })])};
const room = await prompt(); ctx = { ...ctx, band: "over 80 % (fixture rule)" };
const band = await prompt();
quota = ${JSON.stringify([row("0123ab", { room: 0.95 }), row("4567cd", { state: "closed 7d full", room: 0.2 })])};
const closed = await prompt();
const dir = path.join(stateRoot(), "delegation-orchestrator"); fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ "route.room_min": 0.8 }));
const policy = await prompt();
process.stdout.write(JSON.stringify({ first, repeat, room, band, closed, policy }));`,
    );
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

test("pace prompt: missing, malformed or unwritable state cannot silence the full action text", () =>
  withHome(({ home, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    const script = write(
      "pace-state-failure.mjs",
      `import fs from "node:fs";
import path from "node:path";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
import { stateRoot } from ${JSON.stringify(new URL("../lib/paths.ts", import.meta.url).href)};
const p = { session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)} };
const ctx = ${JSON.stringify(QUIET_CTX)}, quota = ${JSON.stringify([row("0123ab", { state: "closed 7d full", room: 0.2 })])};
const prompt = () => pace(claudeEvent(p), "prompt", async () => ctx, () => quota);
const first = await prompt(), dir = path.join(stateRoot(), "cache", "pace"), file = path.join(dir, ${JSON.stringify(SID + ".json")});
fs.writeFileSync(file, "{broken"); const broken = await prompt();
fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.writeFileSync(dir, "blocked");
const unwritable = await prompt();
process.stdout.write(JSON.stringify({ first, broken, unwritable }));`,
    );
    const r = run(script);
    assert.equal(r.rc, 0, r.err);
    const o = JSON.parse(r.out);
    for (const text of Object.values(o)) assert.match(text, /pace: action needed/);
  }));

test("failed fit: its line reaches the PM, once as a CHANGE; an unreadable record neither clears nor repeats it; a newer fits.json ends it", () =>
  withHome(({ home, run, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", "");
    const f = write(
      "drive-fit.mjs",
      `import fs from "node:fs";
import { pace } from ${JSON.stringify(new URL("../lib/pace.ts", import.meta.url).href)};
import { claudeEvent } from ${JSON.stringify(new URL("./harness.mjs", import.meta.url).href)};
const root = ${JSON.stringify(`${home}/.agent-pm-kit`)}, log = root + "/cache/quota-sample/fit.log", out = [];
for (const d of ["/cache/quota-sample", "/routing"]) fs.mkdirSync(root + d, { recursive: true });
const failed = () => fs.writeFileSync(log, JSON.stringify({ t: 1_800_000_000, rc: 1, msg: "rc 1; boom" })), unreadable = () => { fs.rmSync(log); fs.mkdirSync(log); }, back = () => { fs.rmdirSync(log); failed(); };
const repaired = () => fs.writeFileSync(root + "/routing/fits.json", JSON.stringify({ written: 1_800_000_001 }));
for (const step of [() => {}, failed, unreadable, back, repaired]) { step(); out.push(await pace(claudeEvent({ session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)}, transcript_path: "t.jsonl" }), "prompt", async () => (${JSON.stringify(QUIET_CTX)}), () => [])); }
process.stdout.write(JSON.stringify(out));`,
    );
    const out = JSON.parse(run(f).out);
    assert.equal(out[0], "");
    assert.match(out[1], /- fits\.json missing \(no cost fit\); the last scheduled fit failed .*: rc 1; boom: repair: node ".*quota_fit\.mjs" --write-fits\n+CHANGE the scheduled %\/\$ fit failed/s);
    assert.doesNotMatch(out[2] + out[3], /CHANGE/);
    assert.equal(out[4], "");
  }));

test("shellWrites: redirects, tee, sed/perl -i, inline scripts, scratch cd, heredocs, ssh, and literal variables", () =>
  withHome(({ home }) => {
    const r = (...parts) => path.resolve(home, ...parts);
    const cases = [
      ["echo x > src/a.ts", [r("src", "a.ts")]],
      ['echo x >> "src/my file.ts"', [r("src", "my file.ts")]],
      ["cmd 2> err.ts 2>&1", []],
      ['echo "a >= b.ts"', []],
      ["echo x | tee src/a.ts", [r("src", "a.ts")]],
      ["echo x | tee -a src/a.ts src/b.py", [r("src", "a.ts"), r("src", "b.py")]],
      ["sed -i 's/old.ts/new.ts/' src/a.ts", [r("src", "a.ts")]],
      ["sed -i.bak -e 's/a/b/' src/b.py", [r("src", "b.py")]],
      ["perl -pi -e 's/a/b/' src/c.rs", [r("src", "c.rs")]],
      ["sed -i 's/a/b/' src/*.ts", []],
      ["python -c \"from pathlib import Path; Path('src/a.py').write_text('x')\"", [r("src", "a.py")]],
      ["node -e \"fs.writeFileSync('src/a.ts', 'hello')\"", [r("src", "a.ts")]],
      ["pwsh -c \"Set-Content 'src/a.ps1' 'x'\"", [r("src", "a.ps1")]],
      // Docs edit naming a code path in prose: not a whole-path string, so not counted.
      ["python -c \"Path('docs/plan.md').write_text('See src/a.ts for details')\"", []],
      ["python -c \"print('src/a.py')\"", []],
      // Scratch cd resolves relative targets under .tmp instead of cwd.
      ["cd .tmp && echo x > a.py", [r(".tmp", "a.py")]],
      // Heredoc body `>` is text, not a redirect; opening line redirect still counts.
      ["cat <<'EOF' > docs/notes.md\nif a > src/a.ts:\nEOF", []],
      ["cat <<'EOF' > src/a.ts\nif a > src/b.ts:\nEOF", [r("src", "a.ts")]],
      // Remote ssh writes are skipped; local writes in the same chain stay.
      ['ssh host "echo x > src/a.ts"', []],
      ["ssh host <<'EOF'\npython3 -c \"open('src/a.ts','w').write('x')\"\nEOF", []],
      ['echo x > src/local.ts && ssh host "echo y > src/remote.ts"', [r("src", "local.ts")]],
      // Literal shell variables expand; computed variables do not.
      ['F=src/a.ts; echo x > "$F"', [r("src", "a.ts")]],
      ["DIR=src; tee -a ${DIR}/b.py", [r("src", "b.py")]],
      ['F=$(mktemp); echo x > "$F"', []],
    ];
    for (const [cmd, want] of cases) assert.deepEqual(shellWrites(cmd, home), want, cmd);
  }));

test("claudeTranscript.ownEdits: newest first to last Manager message or dispatch, across lookup agents and compaction", () =>
  withHome(({ home, write }) => {
    const fileA = path.join(home, "src", "a.ts");
    const fileB = path.join(home, "src", "b.ts");
    const fileC = path.join(home, "src", "c.ts");
    const fileSide = path.join(home, "src", "side.ts");
    const jsonl = (...rows) => rows.map((x) => JSON.stringify(x)).join("\n") + "\n";
    const asst = (id, name, input, extra = {}) => ({ type: "assistant", cwd: home, message: { id: `m_${id}`, content: [{ type: "tool_use", id, name, input }] }, ...extra });

    assert.deepEqual(claudeTranscript(path.join(home, "missing.jsonl")).ownEdits(), { since: null, calls: [] });

    // No Manager message or dispatch -> since: null, calls still collected.
    const bare = write("bare.jsonl", jsonl(asst("t0", "Edit", { file_path: fileA })));
    assert.deepEqual(claudeTranscript(bare).ownEdits(), { since: null, calls: [{ paths: [fileA] }] });

    // Stretch opened by Manager message: survives lookup agent, compaction, T3 relay, and deduplicates streaming tool_use.
    const rows = [
      { type: "user", promptId: "11111111-aaaa", uuid: "u1", timestamp: "2026-12-26T01:00:00.000Z", message: { role: "user", content: "Build feature X" } },
      asst("t1", "Edit", { file_path: fileA }),
      asst("t2", "Agent", { subagent_type: "Explore", prompt: "Find callers of foo" }), // lookup agent, not a dispatch
      { type: "system", subtype: "compact_boundary", timestamp: "2026-12-26T01:01:00.000Z" },
      { type: "user", isCompactSummary: true, promptId: "comp1", message: { role: "user", content: "Summary" } },
      { type: "user", promptId: "relay1", message: { role: "user", content: 'Delegated task "x" [completed] in child thread c1:\ndone' } },
      asst("t3", "Bash", { command: "cat src/a.ts" }), // read, not a write
      asst("t4", "Bash", { command: "echo hi > src/b.ts" }),
      asst("t4", "Bash", { command: "echo hi > src/b.ts" }), // streaming duplicate
      asst("t5", "Write", { file_path: fileSide }, { isSidechain: true }),
    ];
    const tp = write("aaaaaaaa-1111.jsonl", jsonl(...rows));
    const first = claudeTranscript(tp).ownEdits();
    assert.equal(first.since, "msg:aaaaaaaa.11111111");
    assert.deepEqual(first.calls, [{ paths: [fileB] }, { paths: [fileA] }]);

    // Growing the stretch keeps `since` identical.
    rows.push(asst("t6", "Write", { file_path: fileC }));
    write("aaaaaaaa-1111.jsonl", jsonl(...rows));
    const grown = claudeTranscript(tp).ownEdits();
    assert.equal(grown.since, first.since);
    assert.deepEqual(grown.calls, [{ paths: [fileC] }, { paths: [fileB] }, { paths: [fileA] }]);

    // Dispatch (Role: implementer) starts a new stretch.
    rows.push(asst("t7", "Agent", { subagent_type: "general-purpose", prompt: "Role: implementer\nTask: s1\n" }));
    rows.push(asst("t8", "Edit", { file_path: fileA }));
    write("aaaaaaaa-1111.jsonl", jsonl(...rows));
    assert.deepEqual(claudeTranscript(tp).ownEdits(), { since: "dispatch:t7", calls: [{ paths: [fileA] }] });

    // worker_run start also opens a new stretch.
    rows.push(asst("t9", "Bash", { command: 'node "worker_run.mjs" start --task x' }));
    rows.push(asst("t10", "Edit", { file_path: fileB }));
    write("aaaaaaaa-1111.jsonl", jsonl(...rows));
    assert.deepEqual(claudeTranscript(tp).ownEdits(), { since: "dispatch:t9", calls: [{ paths: [fileB] }] });

    // AskUserQuestion answer stops the stretch as a Manager message.
    rows.push({ type: "user", uuid: "22222222-bbbb", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "ask1", content: "ok" }] }, toolUseResult: { answers: { "Proceed?": "Yes" } } });
    rows.push(asst("t11", "Edit", { file_path: fileC }));
    write("aaaaaaaa-1111.jsonl", jsonl(...rows));
    assert.deepEqual(claudeTranscript(tp).ownEdits(), { since: "msg:aaaaaaaa.22222222", calls: [{ paths: [fileC] }] });
  }));

// ---- own-edits nudge (S3)

/** Temp git repo + routing fixture + helpers for PostToolUse own-edits nudge tests. */
function withNudgeFixture(fn) {
  return withHome((h) => {
    const repo = path.join(h.home, "repo");
    fs.mkdirSync(repo, { recursive: true });
    assert.equal(h.exec("git", ["init", "-q", repo]).rc, 0);
    // Zero throttle so repeated tool calls in one test are not skipped by pace.check_s.
    h.write(".agent-pm-kit/delegation-orchestrator/config.json", { "pace.check_s": 0 });
    h.write(".agent-pm-kit/routing/agy-models.json", { fetched: Math.floor(Date.now() / 1000), models: [] });
    const touch = (rel, content = "export const x = 1;\n") => {
      const full = path.join(repo, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
      return full;
    };
    const msg = (id, text = "Implement feature") => ({ type: "user", promptId: id, uuid: `u-${id}`, timestamp: "2026-12-26T01:00:00.000Z", message: { role: "user", content: text } });
    const edit = (id, file) => ({ type: "assistant", cwd: repo, message: { id: `m_${id}`, content: [{ type: "tool_use", id, name: "Edit", input: { file_path: file } }] } });
    const dispatch = (id) => ({ type: "assistant", cwd: repo, message: { id: `m_${id}`, content: [{ type: "tool_use", id, name: "Agent", input: { subagent_type: "general-purpose", prompt: "Role: implementer\nTask: s1\n" } }] } });
    const writeTr = (rows, name = `${SID}.jsonl`) => h.write(`tr/${name}`, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    const runTool = (tp, { platform = "claude", extraEnv = {}, input = {} } = {}) => {
      const payload =
        platform === "codex"
          ? { hook_event_name: "PostToolUse", session_id: SID, cwd: repo, transcript_path: tp, ...input }
          : platform === "antigravity"
            ? { hookEventName: "PostToolUse", conversationId: SID, cwd: repo, transcriptPath: tp, ...input }
            : { hook_event_name: "PostToolUse", session_id: SID, cwd: repo, transcript_path: tp, ...input };
      const r = h.run(hook("pace.mjs"), ["tool"], { input: payload, platform, extraEnv });
      assert.equal(r.rc, 0, r.err);
      if (!r.out.trim()) return "";
      const parsed = JSON.parse(r.out);
      return parsed.hookSpecificOutput?.additionalContext ?? parsed.systemMessage ?? "";
    };
    const openAccount = () => {
      const now = Math.floor(Date.now() / 1000);
      h.write(".agent-pm-kit/accounts.json", { accounts: { aaaa00000001: { plan: "max5x", policy: "pace" } } });
      h.write(".agent-pm-kit/usage-log.jsonl", `${JSON.stringify({ t: now - 60, acct: "aaaa00000001", used7: 20, reset: now + 84 * 3600, used5: 10, reset5: now + 3600 })}\n`);
    };
    const closedAccount = () => {
      const now = Math.floor(Date.now() / 1000);
      h.write(".agent-pm-kit/accounts.json", { accounts: { aaaa00000001: { plan: "max5x", policy: "stop" } } });
      h.write(".agent-pm-kit/usage-log.jsonl", `${JSON.stringify({ t: now - 60, acct: "aaaa00000001", used7: 20, reset: now + 84 * 3600, used5: 10, reset5: now + 3600 })}\n`);
    };
    return fn({ ...h, repo, touch, msg, edit, dispatch, writeTr, runTool, openAccount, closedAccount });
  });
}

test("pace own-edits: below the limit is silent (fewer than 4 calls, or 4 calls in 1 file)", () =>
  withNudgeFixture(({ touch, msg, edit, writeTr, runTool, openAccount }) => {
    openAccount();
    const a = touch("src/a.ts"),
      b = touch("src/b.ts");
    const tp3 = writeTr([msg("11111111-aaaa"), edit("e1", a), edit("e2", b), edit("e3", a)], "below-calls.jsonl");
    assert.equal(runTool(tp3), "");
    const tp1f = writeTr([msg("11111111-bbbb"), edit("e1", a), edit("e2", a), edit("e3", a), edit("e4", a)], "below-files.jsonl");
    assert.equal(runTool(tp1f), "");
  }));

test("pace own-edits: at the limit speaks once with PICK line, then again only after a new Manager message or dispatch", () =>
  withNudgeFixture(({ touch, msg, edit, dispatch, writeTr, runTool, openAccount }) => {
    openAccount();
    const a = touch("src/a.ts"),
      b = touch("src/b.ts"),
      c = touch("src/c.ts");
    const rows = [msg("11111111-aaaa"), edit("e1", a), edit("e2", b), edit("e3", c), edit("e4", a)];
    const tp = writeTr(rows);
    const first = runTool(tp);
    assert.match(first, /pace: 4 source edits in 3 files since the last Manager message, none by a worker\. Rule Orchestrating workers: hand the rest to a worker now, or say in the reply why it stays with you\./);
    assert.match(first, /\nPICK [^\n]+\nCommit what you have to a branch first: a worker's checkout starts from a commit\. Then dispatch with that pick; skill `agent-pm-kit:delegation-orchestrator` first if its text is not in your context\./);
    // Further edits in the same stretch stay silent.
    rows.push(edit("e5", b));
    writeTr(rows);
    assert.equal(runTool(tp), "");
    // New Manager message opens a fresh stretch -> speaks again once.
    rows.push(msg("22222222-bbbb"), edit("e6", a), edit("e7", b), edit("e8", a), edit("e9", b));
    writeTr(rows);
    const second = runTool(tp);
    assert.match(second, /pace: 4 source edits in 2 files since the last Manager message, none by a worker\./);
    assert.equal(runTool(tp), "");
    // Dispatch opens a stretch -> says "since the last dispatch".
    rows.push(dispatch("d1"), edit("e10", a), edit("e11", b), edit("e12", a), edit("e13", b));
    writeTr(rows);
    const third = runTool(tp);
    assert.match(third, /pace: 4 source edits in 2 files since the last dispatch, none by a worker\./);
    assert.equal(runTool(tp), "");
  }));

test("pace own-edits: ignored, missing, outside-git, and private agent state paths do not count", () =>
  withNudgeFixture(({ home, touch, msg, edit, writeTr, runTool, openAccount }) => {
    openAccount();
    touch(".gitignore", "ignored/\n");
    const realA = touch("src/a.ts"),
      realB = touch("src/b.ts"),
      ignored = touch("ignored/x.ts"),
      missing = path.join(path.dirname(realA), "missing.ts"),
      outside = path.join(home, "outside.ts"),
      privDocs = touch("docs/.agent/plan/x.ts"),
      privAgents = touch(".agents/skills/x/a.ts"),
      privClaude = touch(".claude/hooks/a.ts"),
      privTmp = touch(".tmp/task/a.ts");
    fs.writeFileSync(outside, "export const z = 1;\n");
    // 2 real edits + 7 non-counting edits -> only 2 count -> silent.
    const tp = writeTr([msg("11111111-aaaa"), edit("e1", realA), edit("e2", realB), edit("e3", ignored), edit("e4", missing), edit("e5", outside), edit("e6", privDocs), edit("e7", privAgents), edit("e8", privClaude), edit("e9", privTmp)]);
    assert.equal(runTool(tp), "");
  }));

test("pace own-edits: no usage log still speaks without writing a quota measure", () =>
  withNudgeFixture(({ state, touch, msg, edit, writeTr, runTool }) => {
    const a = touch("src/a.ts"),
      b = touch("src/b.ts");
    const tp = writeTr([msg("11111111-aaaa"), edit("e1", a), edit("e2", b), edit("e3", a), edit("e4", b)]);
    const out = runTool(tp);
    assert.match(out, /pace: 4 source edits in 2 files since the last Manager message/);
    assert.match(out, /\nPICK [^\n]+ @quota unknown:/);
    const st = JSON.parse(fs.readFileSync(path.join(state, "cache", "pace", `${SID}.json`), "utf8"));
    assert.equal(st.t, undefined);
    assert.equal(typeof st.ownEditsSince, "string");
    // Already spoken for this stretch -> silent on next call.
    assert.equal(runTool(tp), "");
  }));

test("pace own-edits: worker, print mode, no dispatch tool, no open account, off config, and unknown stretch start are silent", () =>
  withNudgeFixture(({ state, write, touch, msg, edit, writeTr, runTool, openAccount, closedAccount }) => {
    openAccount();
    const a = touch("src/a.ts"),
      b = touch("src/b.ts");
    const tp = writeTr([msg("11111111-aaaa"), edit("e1", a), edit("e2", b), edit("e3", a), edit("e4", b)]);
    // Worker -> silent.
    assert.equal(runTool(tp, { extraEnv: { AGENT_PM_KIT_WORKER: "1" } }), "");
    // Print mode (sdk-cli without T3 thread id) -> silent.
    assert.equal(runTool(tp, { extraEnv: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } }), "");
    // Bare Codex (no native dispatch tool, no T3 thread id) -> silent.
    const codexTr = write(
      "rollout-1111.jsonl",
      [
        { type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", id: "item-11111111", content: [{ type: "Text", text: "Implement feature" }] } } },
        ...["a", "b", "a", "b"].map((n, i) => ({ type: "response_item", payload: { type: "custom_tool_call", call_id: `c${i}`, name: "apply_patch", input: `*** Begin Patch\n*** Update File: src/${n}.ts\n@@\n-x\n+y\n*** End Patch\n` } })),
      ]
        .map((r) => JSON.stringify(r))
        .join("\n") + "\n",
    );
    assert.equal(runTool(codexTr, { platform: "codex" }), "");
    // Codex with T3 thread id -> can dispatch -> speaks.
    assert.match(runTool(codexTr, { platform: "codex", extraEnv: { T3CODE_THREAD_ID: "thread:pm:1" } }), /pace: 4 source edits in 2 files since the last Manager message/);
    // Unknown stretch start (since: null) -> silent.
    const noSince = writeTr([edit("e1", a), edit("e2", b), edit("e3", a), edit("e4", b)], "no-since.jsonl");
    assert.equal(runTool(noSince), "");
    // Config null (off) -> no own-edits nudge (only the normal CHANGE config notice from editing config.json).
    write(".agent-pm-kit/delegation-orchestrator/config.json", { "pace.check_s": 0, "pace.own_edits": null });
    assert.doesNotMatch(runTool(tp), /source edits/);
    // No open account (PICK none) -> no own-edits nudge and does NOT store since (re-enabling an account lets it speak).
    write(".agent-pm-kit/delegation-orchestrator/config.json", { "pace.check_s": 0 });
    closedAccount();
    assert.doesNotMatch(runTool(tp), /source edits/);
    const stPath = path.join(state, "cache", "pace", `${SID}.json`);
    if (fs.existsSync(stPath)) assert.notEqual(JSON.parse(fs.readFileSync(stPath, "utf8")).ownEditsSince, "msg:0e69b4ff.11111111");
    openAccount();
    assert.match(runTool(tp), /pace: 4 source edits in 2 files since the last Manager message/);
  }));

test("pace own-edits: failing git or rank call produces no output, logs one hook error, and does not store since", () =>
  withNudgeFixture(({ home, state, run, write, touch, msg, edit, writeTr, runTool, openAccount }) => {
    openAccount();
    const a = touch("src/a.ts"),
      b = touch("src/b.ts");
    const tp = writeTr([msg("11111111-aaaa"), edit("e1", a), edit("e2", b), edit("e3", a), edit("e4", b)]);
    // Failing git (PATH empty -> git ENOENT): silent, one hook error, since not stored.
    assert.equal(runTool(tp, { extraEnv: { PATH: "" } }), "");
    const errLog = path.join(state, "hook-errors.log");
    assert.equal(fs.readFileSync(errLog, "utf8").trim().split("\n").length, 1);
    const stPath = path.join(state, "cache", "pace", `${SID}.json`);
    if (fs.existsSync(stPath)) assert.equal(JSON.parse(fs.readFileSync(stPath, "utf8")).ownEditsSince, undefined);
    // Failing rank call: silent, one hook error, since not stored (in-process via pace).
    const paceUrl = new URL("../lib/pace.ts", import.meta.url).href;
    const harnessUrl = new URL("./harness.mjs", import.meta.url).href;
    const driver = write(
      "fail-rank.mjs",
      `import { pace } from ${JSON.stringify(paceUrl)};
import { claudeEvent } from ${JSON.stringify(harnessUrl)};
const ev = claudeEvent({ hook_event_name: "PostToolUse", session_id: ${JSON.stringify(SID)}, cwd: ${JSON.stringify(home)}, transcript_path: ${JSON.stringify(tp)} });
const out = await pace(ev, "tool", async () => (${JSON.stringify(QUIET_CTX)}), () => [], { rank: async () => { throw new Error("rank boom"); } });
process.stdout.write(JSON.stringify({ out }));`,
    );
    fs.rmSync(errLog, { force: true });
    const r = run(driver);
    assert.equal(r.rc, 0, r.err);
    assert.equal(JSON.parse(r.out).out, "");
    const errLines = fs.readFileSync(errLog, "utf8").trim().split("\n");
    assert.equal(errLines.length, 1);
    assert.match(errLines[0], /rank boom/);
    if (fs.existsSync(stPath)) assert.equal(JSON.parse(fs.readFileSync(stPath, "utf8")).ownEditsSince, undefined);
    // Once healthy, the same stretch still speaks.
    assert.match(runTool(tp), /pace: 4 source edits in 2 files since the last Manager message/);
  }));
