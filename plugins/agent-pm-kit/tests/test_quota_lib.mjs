// SPDX-License-Identifier: MIT
// lib/quota/lib.ts + lines-backward.ts: usage log, windows, banks, sessions, appends. Expected values are literals; tests/test_quota_parity.mjs compares with the Python twin.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { linesBackward } from "../lib/lines-backward.ts";
import * as q from "../lib/quota/lib.ts";
import { contextOf, latestReading } from "../lib/platform/codex-usage.ts";
import { epoch } from "../lib/quota/parse.ts";
import { lib } from "./harness.mjs";

const T = 1_800_000_000, H = 3600;
function withDir(body) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "quota-lib-"));
  const done = () => fs.rmSync(d, { recursive: true, force: true });
  let r;
  try { r = body(d); } catch (e) { done(); throw e; }
  return r instanceof Promise ? r.finally(done) : (done(), r);
}
const lines = (rows) => rows.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`).join("");
function stderrOf(body) {
  const real = process.stderr.write;
  let text = "";
  process.stderr.write = (s) => { text += s; return true; };
  try { return [body(), text]; } finally { process.stderr.write = real; }
}

test("linesBackward: every line once, newest first, over block borders, a BOM and multi-byte text", () => withDir((d) => {
  const f = path.join(d, "x"), want = Array.from({ length: 4000 }, (_, i) => `${i} ${"額".repeat(i % 60)}`); // several 64 KiB blocks
  fs.writeFileSync(f, `\uFEFF${want.join("\n")}\n\ntail`);
  const got = [...linesBackward(f)];
  assert.deepEqual(got.map((x) => x.line), ["tail", ...want.toReversed()]);
  assert.deepEqual(got.map((x) => x.ended).slice(0, 2), [false, true]);
  assert.equal(got.at(-1).fromEnd, fs.statSync(f).size);
}));

test("usage log: rows by kind, malformed rows counted once, a write in progress is none, since stops the read", () => withDir((d) => {
  const log = path.join(d, "usage-log.jsonl");
  const old = Array.from({ length: 2000 }, (_, i) => ({ t: T - 20_000 + i, used7: 1, reset: T, acct: "a" }));
  const tail = [
    { t: T + 15, used7: 21, reset: T + 9, acct: "a", scoped: { Fable: 30 } }, { t: T - 40, used7: 20, reset: T + 9 }, { t: T + 5, used7: 20, reset: T + 9 }, // out of order; no acct: the first logged one
    { t: T + 10, platform: "codex", used7: 12, reset: T + 9, acct: "codex" },
    { t: T + 30, platform: "antigravity", group: "G", window: "weekly", used_pct: 14.5, reset_t: T + 99 }, { t: T + 30, platform: "antigravity", group: "G", window: "5h", used_pct: 6.25, reset_t: null },
    { t: T + 31, platform: "antigravity", group: "G", window: "5h", used_pct: "x", reset_t: null }, { t: "x", used7: 1 }, { t: T + 32, acct: "a" }, "{torn", // four malformed
  ];
  fs.writeFileSync(log, `\uFEFF${lines([...old, ...tail])}{"t": 9999999999, "used7": 50`);
  const [rows, said] = stderrOf(() => q.loadSamples(T, "claude", log));
  assert.deepEqual(rows, [{ t: T + 5, used7: 20, reset: T + 9, acct: "a", fable7: null }, { t: T + 15, used7: 21, reset: T + 9, acct: "a", scoped: { Fable: 30 }, fable7: 15 }]); // 30 % of a 50 % allowance
  assert.match(said, /skipped 4 malformed/);
  const [all, again] = stderrOf(() => q.loadSamples(0, "claude", log));
  assert.deepEqual([all.length, again], [2003, ""]);
  assert.deepEqual(q.loadMeters(T, "antigravity", log), [{ t: T + 30, platform: "antigravity", acct: "G", used5: 6.25, reset5: null, used7: 14.5, reset: T + 99 }]);
  assert.deepEqual(q.loadMeters(T, "codex", log).map((r) => [r.t, r.used7]), [[T + 10, 12]]);
  const latest = q.latest7d(["a", "G", "codex", "none"], null, log);
  assert.deepEqual(Object.fromEntries(Object.entries(latest).map(([k, v]) => [k, [v.used, v.reset]])), { a: [21, T + 9], G: [14.5, T + 99], codex: [12, T + 9] });
  assert.deepEqual([q.loadSamples(0, "claude", path.join(d, "none")), q.latest7d(["a"], null, path.join(d, "none"))], [[], {}]);
}));

test("a since-bounded read leaves the old part of the log unread", () => withDir((d) => {
  const log = path.join(d, "log"), real = fs.readSync;
  fs.writeFileSync(log, lines(Array.from({ length: 40_000 }, (_, i) => ({ t: T - (40_000 - i) * 60, used7: 1, acct: "a" }))));
  let bytes = 0;
  fs.readSync = (...a) => { const n = real(...a); bytes += n; return n; };
  try { assert.equal(q.loadSamples(T - H, "claude", log).length, 60); } finally { fs.readSync = real; }
  assert.ok(bytes <= 2 * 65536, `${bytes} of ${fs.statSync(log).size} bytes`); // since - 1 h margin = 120 rows + 400 older ones of ~40 bytes: inside one or two 64 KiB blocks
}));

test("spans end at a reset and at a refill", () => {
  const r = (t, used7, reset = T + 9 * H) => ({ t, used7, reset, acct: "a" });
  assert.equal(q.refilled(r(1, 50), r(2, 49), "7d"), false); // 1 point = rounding
  assert.equal(q.refilled(r(1, 50), r(2, 48), "7d"), true);
  assert.equal(q.refilled(r(1, 50), r(2, 0, T + 200 * H), "7d"), false); // a reset, no refill
  const rows = [r(1, 50), r(2, 60), r(3, 0), r(4, 2, T + 9 * H + 60), r(5, 3)]; // +60 s = endpoint jitter
  assert.deepEqual(q.lastSpan(rows, "7d").map((x) => x.t), [3, 4, 5]);
  assert.deepEqual(q.lastSpan([], "7d"), []);
  assert.equal(q.evenShare(T + 84 * H, T), 50); // half of 168 h left
  assert.equal(q.evenShare(T + 84 * H, T, T + 16.8 * H), 100 * 84 / 100.8); // measured to an early reset
  assert.equal(q.linearPct("5h", T, T), null);
});

test("bank plan: codex and claude, spent banks, early reset by the manager", () => {
  const row = (o) => ({ t: T, acct: "a", used7: 60, reset: T + 100 * H, banked: [T + 50 * H], banked_at: T - H, ...o });
  // claude, k unknown: L = 40, one bank before R -> D = [50, 100] h, rate = max(40/50, 140/100) = 1.4 %/h -> 40/1.4 h
  const at = q.bankPlan([row()], T);
  assert.deepEqual({ ...at, reset_at: 0 }, { reset_at: 0, n: 1, expires: T + 50 * H, now: false, spent: 0 });
  assert.ok(Math.abs(at.reset_at - (T + (40 / 1.4) * H)) < 1e-3);
  assert.equal(q.bankPlan([row({ platform: "codex" })], T).reset_at, T + 50 * H);
  assert.equal(q.bankPlan([row({ platform: "codex", banked: [T + 101 * H] })], T), null);
  assert.equal(q.bankPlan([row({ t: T - 60, used7: 90 }), row({ used7: 5 })], T), null); // the refill since banked_at spent the only bank
  assert.equal(q.bankPlan([row({ banked: undefined })], T), null);
  assert.deepEqual(q.resetPlan({ a: { reset_at: T + 5 } }, "a", T, [row()]), { resetAt: T + 5, bank: null });
  assert.equal(q.resetPlan({}, "a", T).resetAt, null);
});

test("the sampler's ends: window reset, even rate", () => {
  const entries = { a: { policy: "burn", policy_until: T, policy_end: "7d_reset" }, b: { plan: "pro", reset_at: T }, c: { reset_at: T, reset_ref: T - 99 * H }, d: { policy: "burn", policy_until: T } };
  const latest = Object.fromEntries("abcd".split("").map((k) => [k, { used: 1, reset: T + H }]));
  assert.equal(q.endAtWindowReset(entries, latest), true);
  assert.deepEqual(entries, { b: { plan: "pro", reset_at: T, reset_ref: T + H }, d: { policy: "burn", policy_until: T } });
  assert.equal(q.endAtWindowReset(entries, latest), false);
  const stop = () => ({ a: { policy: "stop", policy_end: "even", plan: "pro" } });
  const at = (used) => { const e = stop(); return [q.endAtEvenRate(e, { a: { used, reset: T + 84 * H } }, T), e]; };
  assert.deepEqual(at(51), [false, stop()]); // even share = 50 %
  assert.deepEqual(at(50), [true, { a: { plan: "pro" } }]);
});

test("intervals: stretches and clock hours, spend by minute, what gave none", () => {
  const h0 = 500_000 * H, r = (min, used5, reset5 = h0 + 9 * H) => ({ t: h0 + min * 60, used5, used7: 0, reset5, acct: "a" });
  const spend = q.spendBuckets([[1, 2], [59, 3], [60, 5]].map(([min, usd]) => ({ t: h0 + min * 60 + 30, fam: "opus", usd, acct: "a" })));
  const rows = [r(0, 10), r(30, 12), r(60, 15), r(70, 16), r(80, 0, h0 + 20 * H), r(90, 1, h0 + 20 * H)];
  const s = q.intervalsByAcct(rows, spend, { window: 1800 });
  assert.deepEqual(s.by.get("a"), [[h0, h0 + 1800, { opus: 2 }, 2], [h0 + 1800, h0 + H, { opus: 3 }, 3]]);
  assert.deepEqual(s.skipped.map((x) => [(x.t0 - h0) / 60, (x.t1 - h0) / 60, x.why]), [[60, 70, "cut by quota reset (< window)"], [80, 90, "open: last sample < window after start"]]);
  const c = q.intervalsByAcct(rows, spend, { clock: true });
  assert.deepEqual(c.by.get("a"), [[h0, h0 + H, { opus: 5 }, 5]]);
  assert.deepEqual(c.skipped.map((x) => x.why), ["partial clock hour: cut by quota reset", "partial clock hour: window starts mid-hour (reset)"]);
  const recs = [{ t: h0 + 60, fam: "x", usd: null }];
  assert.deepEqual(q.splitPriced(s.by.get("a"), recs), { kept: [s.by.get("a")[1]], left: [s.by.get("a")[0]] });
});

test("codex: guardian and probe sessions keep their $ and are no workers; the newest reading and context", () => withDir(async (d) => {
  const home = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: d, USERPROFILE: d });
  try {
    const sender = '[T3 Code: the agent in T3 thread "pm-1" sent this message, not the user.]\n\n';
    const write = (name, meta, prompt, extra = []) => {
      const f = path.join(d, "sessions", "2027", name), at = (s) => new Date((T + s) * 1000).toISOString();
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, lines([{ timestamp: at(0), type: "session_meta", payload: meta }, { timestamp: at(1), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>" }, { type: "input_text", text: prompt }] } },
        { timestamp: at(2), type: "turn_context", payload: { turn_id: "t", model: "gpt-6-luna" } }, { timestamp: at(3), type: "token_usage_record", payload: { turn_id: "t", response_id: name, usage: { input_tokens: 100_000, cached_input_tokens: 0, output_tokens: 0 } } }, ...extra]));
      return f;
    };
    const limits = (id, used) => ({ timestamp: new Date((T + used) * 1000).toISOString(), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: used }, model_context_window: 400 }, rate_limits: { limit_id: id, primary: { window_minutes: 10080, used_percent: used, resets_at: 5 }, secondary: { window_minutes: 43200 } } } });
    const files = [
      write("rollout-g.jsonl", { id: "g", source: { subagent: {} }, thread_source: "guardian_review", cwd: "C:\\w\\p" }, "Act as the reviewer sub-agent.\nTask: quoted"),
      write("rollout-p.jsonl", { id: "p", cwd: "C:\\t\\agent-pm-kit-tmp-1\\repo" }, `${sender}Task: probe`),
      write("rollout-s.jsonl", { id: "s", source: { subagent: {} }, parent_thread_id: "w", cwd: "/w/p" }, "Task: sub\nKind: review\n"),
      write("rollout-w.jsonl", { id: "w", cwd: "/w/p/" }, `${sender}Task: real\nPhase: plan\n`, [limits("codex", 11), limits("codex", 12), limits("premium", 99)]),
    ];
    const { recs, sessions } = await q.codexUsage(0, { root: d, auth: null });
    assert.deepEqual(recs.map((r) => r.usd), [0.01, 0.01, 0.01, 0.01]);
    assert.deepEqual(files.map((f) => { const s = sessions.get(f); return [s.scope, s.child, s.delegated, s.task, s.phase, s.task_kind, s.project]; }), [
      ["guardian", false, false, null, null, null, "p"], ["probe", false, false, null, null, null, "repo"], ["subagent", true, false, "sub", null, "review", "p"], ["delegated", false, true, "real", "plan", null, "p"]]);
    assert.deepEqual(await latestReading(d), { t: T + 12, windows: { "7d": [12, 5] } });
    assert.deepEqual(contextOf(files[3]), { t: T + 99, tokens: 99, window: 400, model: "gpt-6-luna" });
    assert.equal(contextOf(files[0]), null);
  } finally {
    for (const [k, v] of Object.entries(home)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}));

test("antigravity usage on a Node without node:sqlite: no rows and one reason, no throw; nothing to read is no reason", () => withDir((d) => {
  const db = path.join(d, "statev2.sqlite"), real = process.getBuiltinModule;
  try {
    for (const without of [undefined, () => undefined]) { // before 22.3; 22.3 to 22.12
      process.getBuiltinModule = without;
      fs.rmSync(db, { force: true });
      assert.equal(q.t3Usage(0, { db }).unread, null);
      fs.writeFileSync(db, "");
      const { recs, sessions, left, unread } = q.t3Usage(0, { db });
      assert.deepEqual([recs, sessions.size, left], [[], 0, {}]);
      assert.equal(unread, `T3 usage not read: needs Node 22.13 or newer (node:sqlite), this is ${process.versions.node}`);
    }
  } finally { process.getBuiltinModule = real; }
}));

test("times: ISO with zone, a bare date is local", () => {
  assert.equal(epoch("2027-01-15T08:00:00.123456789Z"), 1_800_000_000.123456);
  assert.equal(epoch("2027-01-15T09:00:00+01:00"), 1_800_000_000);
  assert.deepEqual([epoch("2027-01-15"), epoch(5), epoch(undefined)], [null, null, null]);
  assert.equal(q.parseSince("2027-01-15"), new Date(2027, 0, 15).getTime() / 1000);
  assert.equal(q.parseSince("2027-01-15 08:30"), new Date(2027, 0, 15, 8, 30).getTime() / 1000);
  assert.deepEqual([q.parseSince("12.5"), q.parseSince(""), q.parseSince(null)], [12.5, 0, 0]);
  assert.throws(() => q.parseSince("soon"), /not a time/);
});

test("appendRows: four processes, each row once, each line whole; a torn last line keeps to itself", () => withDir(async (d) => {
  const PROCS = 4, ROWS = 100, log = path.join(d, "log"), gate = path.join(d, "go");
  fs.writeFileSync(log, "{torn");
  q.appendRows(log, [{ w: -1 }]);
  assert.equal(fs.readFileSync(log, "utf8"), '{torn\n{"w":-1}\n');
  const code = `import fs from "node:fs"; import { appendRows } from ${JSON.stringify(pathToFileURL(lib("quota/lib.ts")).href)}; const [log, gate, w] = process.argv.slice(1);
    process.stdout.write("ready"); while (!fs.existsSync(gate)) ; for (let i = 0; i < ${ROWS}; i++) appendRows(log, [{ w: Number(w), i, pad: "x".repeat(150) }]);`;
  const kids = Array.from({ length: PROCS }, (_, w) => {
    const p = spawn(process.execPath, ["--input-type=module", "-e", code, log, gate, String(w)], { stdio: ["ignore", "pipe", "inherit"] });
    return { ready: new Promise((r) => p.stdout.once("data", r)), done: new Promise((r) => p.on("close", r)) };
  });
  await Promise.all(kids.map((k) => k.ready));
  fs.writeFileSync(gate, "");
  assert.deepEqual(await Promise.all(kids.map((k) => k.done)), Array(PROCS).fill(0));
  const rows = fs.readFileSync(log, "utf8").split("\n").slice(2).filter(Boolean).map((l) => JSON.parse(l)); // after the torn line and its successor
  assert.deepEqual(rows.map((r) => `${r.w}.${r.i}`).sort(), Array.from({ length: PROCS * ROWS }, (_, n) => `${Math.floor(n / ROWS)}.${n % ROWS}`).sort());
}));
