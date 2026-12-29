// SPDX-License-Identifier: MIT
// lib/quota/lib.ts + lines-backward.ts: usage log, windows, banks, sessions, appends. Expected values are literals; tests/test_quota_pools.mjs holds the pools and fits.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { linesBackward } from "../lib/lines-backward.ts";
import * as q from "../lib/quota/lib.ts";
import { antigravityCost, antigravityTokens } from "../lib/platform/antigravity-usage.ts";
import { codexCost, contextOf, isFree, latestReading } from "../lib/platform/codex-usage.ts";
import { taskRows } from "../lib/quota/fit.ts";
import { forecast, liveUsed } from "../lib/quota/meter.ts";
import { cost, epoch } from "../lib/quota/parse.ts";
import { estimate, fitRatio, refModel, termsOf } from "../lib/quota/pool.ts";
import { lib } from "./harness.mjs";

const T = 1_800_000_000,
  H = 3600;
function withDir(body) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "quota-lib-"));
  const done = () => fs.rmSync(d, { recursive: true, force: true });
  let r;
  try {
    r = body(d);
  } catch (e) {
    done();
    throw e;
  }
  return r instanceof Promise ? r.finally(done) : (done(), r);
}
const lines = (rows) => rows.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`).join("");
function stderrOf(body) {
  const real = process.stderr.write;
  let text = "";
  process.stderr.write = (s) => {
    text += s;
    return true;
  };
  try {
    return [body(), text];
  } finally {
    process.stderr.write = real;
  }
}

test("an Antigravity call keeps the list price of its own time", () => {
  const million = [1e6, 1e6, 1e6, 0, 0],
    newYear = 1_798_761_600; // 2027-01-01T00:00Z
  assert.ok(Math.abs(antigravityCost("gemini-3.8-flash", million, newYear - 1).usd - 4.575) < 1e-9); // 0.75 + 3.75 + 0.075
  assert.ok(Math.abs(antigravityCost("gemini-3.8-flash", million, newYear).usd - 9.15) < 1e-9); // 1.5 + 7.5 + 0.15
  assert.ok(Math.abs(antigravityCost("gemini-4-neon", million, newYear).usd - 18.15) < 1e-9); // unchanged: 3 + 15 + 0.15
});

test("Gemini 4 cache writes from 2027-01-12T00:00Z: boundary, 4096 threshold, other models, parsed DB across date", { skip: !process.getBuiltinModule?.("node:sqlite") && "needs node:sqlite" }, () =>
  withDir(async (d) => {
    const cacheDate = 1_799_712_000; // 2027-01-12T00:00:00Z
    const millionWrite = [0, 1e6, 1e6, 1e6, 0];
    // Pure token-classification rule: boundary, 4095 vs 4096, serving variant, other models
    assert.deepEqual(antigravityTokens("gemini-4-neon", [1096, 100, 3000, 0, 0], cacheDate - 1), [1096, 100, 3000, 0, 0]);
    assert.deepEqual(antigravityTokens("gemini-4-neon", [1096, 100, 3000, 0, 0], cacheDate), [0, 100, 3000, 1096, 0]);
    assert.deepEqual(antigravityTokens("gemini-4-neon", [1095, 100, 3000, 0, 0], cacheDate), [1095, 100, 3000, 0, 0]);
    assert.deepEqual(antigravityTokens("gemini-4-neon-d", [4096, 0, 0, 0, 0], cacheDate), [0, 0, 0, 4096, 0]);
    assert.deepEqual(antigravityTokens("gemini-4-hydrogen", [1096, 100, 3000, 0, 0], cacheDate - 1), [1096, 100, 3000, 0, 0]);
    assert.deepEqual(antigravityTokens("gemini-4-hydrogen", [1096, 100, 3000, 0, 0], cacheDate), [0, 100, 3000, 1096, 0]);
    assert.deepEqual(antigravityTokens("gemini-3.8-flash", [10_000, 100, 0, 0, 0], cacheDate), [10_000, 100, 0, 0, 0]);
    assert.deepEqual(antigravityTokens("claude-sonnet-5-5-medium", [10_000, 100, 0, 0, 0], cacheDate), [10_000, 100, 0, 0, 0]);

    // List prices one second before vs at the date (when cache_write_5m slot is populated)
    near(antigravityCost("gemini-4-neon", [1e6, 1e6, 1e6, 0, 0], cacheDate - 1).usd, 18.15); // 3 + 15 + 0.15
    near(antigravityCost("gemini-4-neon", millionWrite, cacheDate).usd, 18.9); // 3.75 + 15 + 0.15
    near(antigravityCost("gemini-4-hydrogen", [1e6, 1e6, 1e6, 0, 0], cacheDate - 1).usd, 9.075); // 1.5 + 7.5 + 0.075
    near(antigravityCost("gemini-4-hydrogen", millionWrite, cacheDate).usd, 9.45); // 1.875 + 7.5 + 0.075
    near(antigravityCost("gemini-3.8-flash", [1e6, 1e6, 1e6, 0, 0], cacheDate).usd, 9.15); // 1.5 + 7.5 + 0.15
    near(antigravityCost("claude-sonnet-5-5-medium", [1e6, 1e6, 1e6, 0, 0], cacheDate).usd, 12.1); // 2 + 10 + 0.1

    // Parsed conversation DB with calls before and at/after the date, 4095 vs 4096 total input, and non-Gemini-4 models
    const { DatabaseSync } = await import("node:sqlite");
    const varint = (n) => {
      let v = BigInt(n);
      const out = [];
      do {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        if (v) b |= 0x80;
        out.push(b);
      } while (v);
      return Buffer.from(out);
    };
    const pbV = (f, n) => Buffer.concat([varint((f << 3) | 0), varint(n)]);
    const pbB = (f, buf) => {
      const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
      return Buffer.concat([varint((f << 3) | 2), varint(b.length), b]);
    };
    const pbGen = (idx, model, [inp, out, cached]) => Buffer.concat([pbB(1, Buffer.concat([pbB(19, model), pbB(4, Buffer.concat([pbV(2, inp), pbV(3, out), pbV(5, cached)]))])), pbB(2, varint(idx))]);

    const root = path.join(d, "agy");
    const dbFile = path.join(root, "conversations", "cache-boundary.db");
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    const db = new DatabaseSync(dbFile);
    db.exec("create table trajectory_metadata_blob (id text, data blob); create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
    const calls = [
      [1, cacheDate - 1, "gemini-4-neon", [1096, 100, 3000]], // 1s before: uncached in input -> (1096*3 + 100*15 + 3000*0.15)/1e6 = 0.005238
      [2, cacheDate, "gemini-4-neon", [1096, 100, 3000]], // at date, 4096 total input -> (1096*3.75 + 100*15 + 3000*0.15)/1e6 = 0.00606
      [3, cacheDate, "gemini-4-neon", [1095, 100, 3000]], // at date, 4095 total input -> (1095*3 + 100*15 + 3000*0.15)/1e6 = 0.005235
      [4, cacheDate - 1, "gemini-4-hydrogen", [1096, 100, 3000]], // 1s before: (1096*1.5 + 100*7.5 + 3000*0.075)/1e6 = 0.002619
      [5, cacheDate, "gemini-4-hydrogen", [1096, 100, 3000]], // at date, 4096 total input -> (1096*1.875 + 100*7.5 + 3000*0.075)/1e6 = 0.00303
      [6, cacheDate, "gemini-4-hydrogen", [1095, 100, 3000]], // at date, 4095 total input -> (1095*1.5 + 100*7.5 + 3000*0.075)/1e6 = 0.0026175
      [7, cacheDate + 10, "gemini-3.8-flash-n", [10_000, 100, 0]], // Flash unchanged: (10000*1.5 + 100*7.5)/1e6 = 0.01575
      [8, cacheDate + 20, "claude-sonnet-5-5-medium", [10_000, 100, 0]], // Claude on Antigravity unchanged: (10000*2 + 100*10)/1e6 = 0.021
    ];
    for (const [idx, ts, model, tokens] of calls) {
      db.prepare("insert into steps values (?, 5, ?, null, 0)").run(idx, pbB(1, pbV(1, ts)));
      db.prepare("insert into gen_metadata values (?, ?)").run(idx, pbGen(idx, model, tokens));
    }
    db.close();

    const { recs } = q.antigravityUsage(0, { roots: [root] });
    assert.equal(recs.length, 8);
    assert.deepEqual(
      recs.map((r) => r.tokens),
      [
        [1096, 100, 3000, 0, 0],
        [0, 100, 3000, 1096, 0],
        [1095, 100, 3000, 0, 0],
        [1096, 100, 3000, 0, 0],
        [0, 100, 3000, 1096, 0],
        [1095, 100, 3000, 0, 0],
        [10_000, 100, 0, 0, 0],
        [10_000, 100, 0, 0, 0],
      ],
    );
    const wantUsd = [0.005238, 0.00606, 0.005235, 0.002619, 0.00303, 0.0026175, 0.01575, 0.021];
    recs.forEach((r, i) => near(r.usd, wantUsd[i]));
    assert.deepEqual(
      recs.map((r) => r.tokens.reduce((a, b) => a + b, 0)),
      [4196, 4196, 4195, 4196, 4196, 4195, 10_100, 10_100],
    );
  }),
);

test("linesBackward: every line once, newest first, over block borders, a BOM and multi-byte text", () =>
  withDir((d) => {
    const f = path.join(d, "x"),
      want = Array.from({ length: 4000 }, (_, i) => `${i} ${"額".repeat(i % 60)}`); // several 64 KiB blocks
    fs.writeFileSync(f, `\uFEFF${want.join("\n")}\n\ntail`);
    const got = [...linesBackward(f)];
    assert.deepEqual(
      got.map((x) => x.line),
      ["tail", ...want.toReversed()],
    );
    assert.deepEqual(got.map((x) => x.ended).slice(0, 2), [false, true]);
    assert.equal(got.at(-1).fromEnd, fs.statSync(f).size);
  }));

test("usage log: rows by kind, malformed rows counted once, a write in progress is none, since stops the read", () =>
  withDir((d) => {
    const log = path.join(d, "usage-log.jsonl");
    const old = Array.from({ length: 2000 }, (_, i) => ({ t: T - 20_000 + i, used7: 1, reset: T, acct: "a" }));
    const tail = [
      { t: T + 15, used7: 21, reset: T + 9, acct: "a", scoped: { Fable: 30 } },
      { t: T - 40, used7: 20, reset: T + 9 },
      { t: T + 5, used7: 20, reset: T + 9 }, // out of order; no acct: the first logged one
      { t: T + 10, platform: "codex", used7: 12, reset: T + 9, acct: "codex" },
      { t: T + 30, platform: "antigravity", group: "G", window: "weekly", used_pct: 14.5, reset_t: T + 99 },
      { t: T + 30, platform: "antigravity", group: "G", window: "5h", used_pct: 6.25, reset_t: null },
      { t: T + 31, platform: "antigravity", group: "G", window: "5h", used_pct: "x", reset_t: null },
      { t: "x", used7: 1 },
      { t: T + 32, acct: "a" },
      "{torn", // four malformed
    ];
    fs.writeFileSync(log, `\uFEFF${lines([...old, ...tail])}{"t": 9999999999, "used7": 50`);
    const [rows, said] = stderrOf(() => q.loadSamples(T, "claude", log));
    assert.deepEqual(rows, [
      { t: T + 5, used7: 20, reset: T + 9, acct: "a", fable7: null },
      { t: T + 15, used7: 21, reset: T + 9, acct: "a", scoped: { Fable: 30 }, fable7: 15 },
    ]); // 30 % of a 50 % allowance
    assert.match(said, /skipped 4 malformed/);
    const [all, again] = stderrOf(() => q.loadSamples(0, "claude", log));
    assert.deepEqual([all.length, again], [2003, ""]);
    assert.deepEqual(q.loadMeters(T, "antigravity", log), [{ t: T + 30, platform: "antigravity", acct: "G", used5: 6.25, reset5: null, used7: 14.5, reset: T + 99 }]);
    assert.deepEqual(
      q.loadMeters(T, "codex", log).map((r) => [r.t, r.used7]),
      [[T + 10, 12]],
    );
    const latest = q.latest7d(["a", "G", "codex", "none"], null, log);
    assert.deepEqual(Object.fromEntries(Object.entries(latest).map(([k, v]) => [k, [v.used, v.reset]])), { a: [21, T + 9], G: [14.5, T + 99], codex: [12, T + 9] });
    assert.deepEqual([q.loadSamples(0, "claude", path.join(d, "none")), q.latest7d(["a"], null, path.join(d, "none"))], [[], {}]);
  }));

test("a since-bounded read leaves the old part of the log unread", () =>
  withDir((d) => {
    const log = path.join(d, "log"),
      real = fs.readSync;
    fs.writeFileSync(log, lines(Array.from({ length: 40_000 }, (_, i) => ({ t: T - (40_000 - i) * 60, used7: 1, acct: "a" }))));
    let bytes = 0;
    fs.readSync = (...a) => {
      const n = real(...a);
      bytes += n;
      return n;
    };
    try {
      assert.equal(q.loadSamples(T - H, "claude", log).length, 60);
    } finally {
      fs.readSync = real;
    }
    assert.ok(bytes <= 2 * 65536, `${bytes} of ${fs.statSync(log).size} bytes`); // since - 1 h margin = 120 rows + 400 older ones of ~40 bytes: inside one or two 64 KiB blocks
  }));

test("spans end at a reset and at a refill", () => {
  const r = (t, used7, reset = T + 9 * H) => ({ t, used7, reset, acct: "a" });
  assert.equal(q.refilled(r(1, 50), r(2, 49), "7d"), false); // 1 point = rounding
  assert.equal(q.refilled(r(1, 50), r(2, 43), "7d"), false); // 7 points = noise
  assert.equal(q.refilled(r(1, 50), r(2, 42), "7d"), true); // 8 points = refill
  assert.equal(q.refilled(r(1, 50), r(2, 0, T + 200 * H), "7d"), false); // a reset, no refill
  const rows = [r(1, 50), r(2, 60), r(3, 0), r(4, 2, T + 9 * H + 60), r(5, 3)]; // +60 s = endpoint jitter
  assert.deepEqual(
    q.lastSpan(rows, "7d").map((x) => x.t),
    [3, 4, 5],
  );
  assert.deepEqual(q.lastSpan([], "7d"), []);
  assert.equal(q.evenShare(T + 84 * H, T), 50); // half of 168 h left
  assert.equal(q.evenShare(T + 84 * H, T, T + 16.8 * H), (100 * 84) / 100.8); // measured to an early reset
  assert.equal(q.linearPct("5h", T, T), null);
});

test("antigravity: the window keeps its highest reading through noise, starts over at a 34-point refill and at a reset", () => {
  const R = T + 100 * H;
  const agy = (t, used_pct, reset_t = R) => ({ t, platform: "antigravity", group: "Gemini Models", window: "weekly", used_pct, reset_t });
  const meters = (rows) =>
    withDir((d) => {
      const log = path.join(d, "usage-log.jsonl");
      fs.writeFileSync(log, lines(rows));
      return q.loadMeters(0, "antigravity", log);
    });
  // 15.2 -> 14.6 -> 15.2 -> 12.7 inside one window: stays 15.2, one span, flat forecast (rate 0, not null)
  const noisy = meters([agy(T, 15.2), agy(T + 900, 14.6), agy(T + 1800, 15.2), agy(T + 2700, 12.7)]);
  assert.deepEqual(
    noisy.map((r) => r.used7),
    [15.2, 15.2, 15.2, 15.2],
  );
  assert.deepEqual(
    q.lastSpan(noisy, "7d").map((r) => r.t),
    [T, T + 900, T + 1800, T + 2700],
  );
  assert.equal(forecast(noisy, "Gemini Models", "7d").rate, 0);
  // 50 -> 49 -> 16: 34 below the high of 50 is a refill; the window starts over at 16
  const refill = meters([agy(T, 50), agy(T + 900, 49), agy(T + 1800, 16)]);
  assert.deepEqual(
    refill.map((r) => r.used7),
    [50, 50, 16],
  );
  assert.deepEqual(
    q.lastSpan(refill, "7d").map((r) => r.t),
    [T + 1800],
  );
  // 50 -> 49 with the reset moved by 2 h: a new window, so 49 is its first reading, not 50
  const reset = meters([agy(T, 50), agy(T + 900, 49, R + 2 * H)]);
  assert.deepEqual(
    reset.map((r) => r.used7),
    [50, 49],
  );
  assert.deepEqual(
    q.lastSpan(reset, "7d").map((r) => r.t),
    [T + 900],
  );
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
  const at = (used) => {
    const e = stop();
    return [q.endAtEvenRate(e, { a: { used, reset: T + 84 * H } }, T), e];
  };
  assert.deepEqual(at(51), [false, stop()]); // even share = 50 %
  assert.deepEqual(at(50), [true, { a: { plan: "pro" } }]);
});

test("intervals: stretches and clock hours, spend by minute, what gave none", () => {
  const h0 = 500_000 * H,
    r = (min, used5, reset5 = h0 + 9 * H) => ({ t: h0 + min * 60, used5, used7: 0, reset5, acct: "a" });
  const spend = q.spendBuckets(
    [
      [1, 2],
      [59, 3],
      [60, 5],
    ].map(([min, usd]) => ({ t: h0 + min * 60 + 30, fam: "opus", usd, quotaUsd: usd, acct: "a" })),
  );
  const rows = [r(0, 10), r(30, 12), r(60, 15), r(70, 16), r(80, 0, h0 + 20 * H), r(90, 1, h0 + 20 * H)];
  const s = q.intervalsByAcct(rows, spend, { window: 1800 });
  assert.deepEqual(s.by.get("a"), [
    [h0, h0 + 1800, { opus: 2 }, 2],
    [h0 + 1800, h0 + H, { opus: 3 }, 3],
  ]);
  assert.deepEqual(
    s.skipped.map((x) => [(x.t0 - h0) / 60, (x.t1 - h0) / 60, x.why]),
    [
      [60, 70, "cut by quota reset (< window)"],
      [80, 90, "open: last sample < window after start"],
    ],
  );
  const c = q.intervalsByAcct(rows, spend, { clock: true });
  assert.deepEqual(c.by.get("a"), [[h0, h0 + H, { opus: 5 }, 5]]);
  assert.deepEqual(
    c.skipped.map((x) => x.why),
    ["partial clock hour: cut by quota reset", "partial clock hour: window starts mid-hour (reset)"],
  );
  const recs = [{ t: h0 + 60, fam: "x", usd: null, quotaUsd: null }];
  assert.deepEqual(q.splitPriced(s.by.get("a"), recs), { kept: [s.by.get("a")[1]], left: [s.by.get("a")[0]] });
});

test("codex: guardian and probe sessions keep their $ and are no workers; the newest reading and context", () =>
  withDir(async (d) => {
    const home = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    Object.assign(process.env, { HOME: d, USERPROFILE: d });
    try {
      const sender = '[T3 Code: the agent in T3 thread "pm-1" sent this message, not the user.]\n\n';
      const write = (name, meta, prompt, extra = []) => {
        const f = path.join(d, "sessions", "2027", name),
          at = (s) => new Date((T + s) * 1000).toISOString();
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(
          f,
          lines([
            { timestamp: at(0), type: "session_meta", payload: meta },
            {
              timestamp: at(1),
              type: "response_item",
              payload: {
                type: "message",
                role: "user",
                content: [
                  { type: "input_text", text: "<environment_context>" },
                  { type: "input_text", text: prompt },
                ],
              },
            },
            { timestamp: at(2), type: "turn_context", payload: { turn_id: "t", model: "gpt-6-luna" } },
            { timestamp: at(3), type: "token_usage_record", payload: { turn_id: "t", response_id: name, usage: { input_tokens: 100_000, cached_input_tokens: 0, output_tokens: 0 } } },
            ...extra,
          ]),
        );
        return f;
      };
      const limits = (id, used) => ({
        timestamp: new Date((T + used) * 1000).toISOString(),
        type: "event_msg",
        payload: { type: "token_count", info: { last_token_usage: { input_tokens: used }, model_context_window: 400 }, rate_limits: { limit_id: id, primary: { window_minutes: 10080, used_percent: used, resets_at: 5 }, secondary: { window_minutes: 43200 } } },
      });
      const files = [
        write("rollout-g.jsonl", { id: "g", source: { subagent: {} }, thread_source: "guardian_review", cwd: "C:\\w\\p" }, "Act as the reviewer sub-agent.\nTask: quoted"),
        write("rollout-p.jsonl", { id: "p", cwd: "C:\\t\\agent-pm-kit-tmp-1\\repo" }, `${sender}Task: probe`),
        write("rollout-s.jsonl", { id: "s", source: { subagent: {} }, parent_thread_id: "w", cwd: "/w/p" }, "Task: sub\nKind: review\n"),
        write("rollout-w.jsonl", { id: "w", cwd: "/w/p/" }, `${sender}Task: real\nPhase: plan\n`, [limits("codex", 11), limits("codex", 12), limits("premium", 99)]),
      ];
      const { recs, sessions } = await q.codexUsage(0, { root: d, auth: null });
      assert.deepEqual(
        recs.map((r) => r.usd),
        [0.01, 0.01, 0.01, 0.01],
      );
      assert.deepEqual(
        files.map((f) => {
          const s = sessions.get(f);
          return [s.scope, s.child, s.delegated, s.task, s.phase, s.task_kind, s.project];
        }),
        [
          ["guardian", false, false, null, null, null, "p"],
          ["probe", false, false, null, null, null, "repo"],
          ["subagent", true, false, "sub", null, "review", "p"],
          ["delegated", false, true, "real", "plan", null, "p"],
        ],
      );
      assert.deepEqual(await latestReading(d), { t: T + 12, windows: { "7d": [12, 5] } });
      assert.deepEqual(contextOf(files[3]), { t: T + 99, tokens: 99, window: 400, model: "gpt-6-luna" });
      assert.equal(contextOf(files[0]), null);
    } finally {
      for (const [k, v] of Object.entries(home))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  }));

test("antigravity usage on a Node without node:sqlite: no rows and one reason, no throw; nothing to read is no reason", () =>
  withDir((d) => {
    const db = path.join(d, "conversations", "c1.db"),
      real = process.getBuiltinModule;
    try {
      for (const without of [undefined, () => undefined]) {
        // before 22.3; 22.3 to 22.12
        process.getBuiltinModule = without;
        fs.rmSync(db, { force: true });
        assert.equal(q.antigravityUsage(0, { roots: [d] }).unread, null);
        fs.mkdirSync(path.dirname(db), { recursive: true });
        fs.writeFileSync(db, "");
        const { recs, sessions, unread } = q.antigravityUsage(0, { roots: [d] });
        assert.deepEqual([recs, sessions.size], [[], 0]);
        assert.equal(unread, `Antigravity usage not read: needs Node 22.13+ or bun with node:sqlite, this is Node ${process.versions.node}`);
      }
    } finally {
      process.getBuiltinModule = real;
    }
  }));

const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got}, want ${want}`);
const MILLION = [1e6, 1e6, 1e6, 1e6, 1e6]; // input + output + cache read + 1.25 x input (5 min write) + 2 x input (1 h write)

test("Claude price: each version its own, any other id its family's current one; a bare family is the current price", () => {
  const want = {
    "claude-opus-5-6": 37.2, // 4 + 20 + 0.2 + 5 + 8
    "claude-opus-5-5-20261001": 37.2,
    opus: 37.2,
    "claude-opus-5": 46.75, // 5 + 25 + 0.5 + 6.25 + 10
    "claude-opus-5-20260815": 46.75, // a date is no minor version
    "claude-opus-5[1m]": 46.75,
    "claude-opus-4-8": 46.75,
    "claude-opus-9": 37.2,
    "claude-fable-5-2": 74.2, // 8 + 40 + 0.2 + 10 + 16
    "claude-fable-5": 93.5, // 10 + 50 + 1 + 12.5 + 20
    "claude-fable-5-1": 92.75, // cache read 0.25
    "claude-sonnet-5-6": 18.6, // 2 + 10 + 0.1 + 2.5 + 4
    "claude-sonnet-5-5-medium": 18.6,
    "claude-sonnet-5": 18.7, // cache read 0.2
  };
  for (const [model, usd] of Object.entries(want)) {
    const got = cost(model, MILLION);
    near(got.usd, usd);
    near(got.quotaUsd, usd);
  }
  assert.equal(cost("gpt-6.2-sol", MILLION), null);
});

test("Haiku above 100k prompt tokens: money 5x the quota $; at the limit both are the standard rate", () => {
  const at = cost("claude-haiku-5-5", [60_000, 10_000, 40_000, 0, 0]);
  near(at.usd, 0.0114); // 0.006 + 0.005 + 0.0004
  near(at.quotaUsd, 0.0114);
  const above = cost("claude-haiku-5-5", [100_001, 10_000, 0, 0, 0]);
  near(above.quotaUsd, 0.0150001); // 0.0100001 + 0.005
  near(above.usd, 0.0750005); // 5 x
  const used = antigravityCost("claude-haiku-5-5-high", [100_001, 10_000, 0, 0, 0], 0);
  near(used.quotaUsd, 0.0150001);
  near(used.usd, 0.0750005);
});

test("the meter, the spend of an interval and the task estimate take the quota $, the task cost the money", () => {
  const r = { t: 60, fam: "haiku", path: "p", tokens: [0, 0, 0, 0, 0], usd: 5, quotaUsd: 1, acct: "a" };
  assert.deepEqual(q.spendBuckets([r]).get("a").get(1), { haiku: 1 });
  const reading = { t: 0, acct: "a", used5: 0, reset5: 18_000, used7: 0, reset: 604_800 };
  near(liveUsed([reading], [r], { haiku: 0.3 }, null, 0.25, 120)[0], 0.3); // 0.3 %/$ x $1; the money would give 1.5, cut to 0.5
  const { tasks } = taskRows([r], new Map([["p", { id: "p", parent: null, machine: q.LOCAL, scope: "delegated", task: "x", phase: null, task_kind: null }]]));
  assert.deepEqual([tasks[0].total, tasks[0].quota, tasks[0].sessions[0].usd], [5, { haiku: 1 }, 5]);
  assert.equal(termsOf([r])[0].amount, 1);
  assert.equal(refModel([r, { ...r, fam: "opus", usd: 2, quotaUsd: 2 }]), "opus"); // most quota $, not most money
});

test("Codex price: gpt-6.2-astra standard up to 272k input (inclusive), above-tier rates beyond; unlisted model: null", () => {
  assert.deepEqual(codexCost("gpt-6.2-astra", [100_000, 10_000, 100_000]), { usd: 1.24, quotaUsd: 1.24 }); // 200k: 0.8 + 0.4 + 0.04
  assert.deepEqual(codexCost("gpt-6.2-astra", [172_000, 0, 100_000]), { usd: 1.416, quotaUsd: 1.416 }); // 272k exactly: 1.376 + 0.04
  assert.deepEqual(codexCost("gpt-6.2-astra", [200_000, 10_000, 100_000]), { usd: 3.88, quotaUsd: 2.04 }); // 300k: money 3.2 + 0.6 + 0.08; quota $ at the standard rate 1.6 + 0.4 + 0.04
  assert.deepEqual(codexCost("gpt-6.1-sol", [400_000, 0, 0]), { usd: 1.6, quotaUsd: 0.8 }); // input 2x: 0.4 x 4, 0.4 x 2
  const out = codexCost("gpt-6.1-sol", [272_001, 1_000_000, 0]);
  near(out.usd, 16.088004); // output 1.5x: 1.088004 + 15
  near(out.quotaUsd, 10.544002); // 0.544002 + 10
  assert.equal(codexCost("gpt-9-none", [1, 1, 1]), null);
});

test("antigravity DBs: model normalization, effort-suffix pricing, summaries, scopes, dedup across homes, unreadable skipped", { skip: !process.getBuiltinModule?.("node:sqlite") && "needs node:sqlite" }, () =>
  withDir(async (d) => {
    const { DatabaseSync } = await import("node:sqlite");
    const varint = (n) => {
      let v = BigInt(n);
      const out = [];
      do {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        if (v) b |= 0x80;
        out.push(b);
      } while (v);
      return Buffer.from(out);
    };
    const pbV = (f, n) => Buffer.concat([varint((f << 3) | 0), varint(n)]);
    const pbB = (f, buf) => {
      const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
      return Buffer.concat([varint((f << 3) | 2), varint(b.length), b]);
    };
    const pbGen = (model, [inp, out, cached]) => pbB(1, Buffer.concat([model ? pbB(19, model) : Buffer.alloc(0), pbB(4, Buffer.concat([pbV(2, inp), pbV(3, out), pbV(5, cached), pbV(6, 24)]))]));
    const makeConv = (root, id, { uri = "", start = T, first = "", calls = [] }, mtime = T) => {
      const file = path.join(root, "conversations", `${id}.db`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const db = new DatabaseSync(file);
      db.exec("create table trajectory_metadata_blob (id text, data blob); create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
      if (uri || start) db.prepare("insert into trajectory_metadata_blob values ('main', ?)").run(Buffer.concat([uri ? pbB(1, pbB(1, uri)) : Buffer.alloc(0), start ? pbB(2, pbV(1, start)) : Buffer.alloc(0)]));
      if (first) db.prepare("insert into steps values (0, 14, ?, ?, 0)").run(pbB(1, pbV(1, start)), pbB(19, pbB(2, first)));
      calls.forEach(([idx, ts, model, tokens]) => {
        db.prepare("insert into steps values (?, 5, ?, null, 0)").run(idx, pbB(1, pbV(1, ts)));
        db.prepare("insert into gen_metadata values (?, ?)").run(idx, pbGen(model, tokens));
      });
      db.close();
      fs.utimesSync(file, mtime, mtime);
      return file;
    };
    const rootA = path.join(d, "acp"),
      rootB = path.join(d, "cli");
    // Pricing + serving-variant normalization + effort suffixes: 1000 input, 70 output, 300 cached (+ f6=24 ignored)
    const c1 = makeConv(
      rootA,
      "c1",
      {
        uri: "file:///e%3A/work/demo-proj",
        first: '<USER_REQUEST>\n<t3_code_instructions>x</t3_code_instructions>\n<user_request>\n[T3 Code: the agent in T3 thread "t:1" sent this message, not the user.]\n\nRole: implementer\nTask: t-1\n</user_request>\n</USER_REQUEST>',
        calls: [
          [1, T + 1, "gemini-4-neon-d", [1000, 70, 300]],
          [2, T + 2, "gemini-3.8-flash-n", [1000, 70, 300]],
          [3, T + 3, "claude-sonnet-5-5-medium", [1000, 70, 300]],
          [4, T + 4, "gpt-6.2-sol-medium", [1000, 70, 300]],
          [5, T + 5, "gemini-9-unknown", [1000, 70, 300]],
        ],
      },
      T + 20,
    );
    // Older duplicate of c1 in rootB: must be ignored in favour of newer rootA copy
    makeConv(rootB, "c1", { uri: "file:///old/proj", calls: [[1, T + 1, "gemini-4-neon", [999, 0, 0]]] }, T + 5);
    // Native sub-agent marked in conversation_summaries.db
    const c2 = makeConv(rootA, "c2", { uri: "file:///e%3A/work/demo-proj", first: "explore", calls: [[1, T + 10, "gemini-4-hydrogen", [1000, 0, 0]]] }, T + 20);
    // Unreadable/corrupt DB in rootB: skipped, counted in unread
    fs.writeFileSync(path.join(rootB, "conversations", "bad.db"), "not a sqlite database");
    const sdb = new DatabaseSync(path.join(rootA, "conversation_summaries.db"));
    sdb.exec("create table conversation_summaries (conversation_id text primary key, title text, preview text, workspace_uris text, parent_conversation_id text, non_top_level integer, nesting_depth integer)");
    sdb.prepare("insert into conversation_summaries values (?, ?, ?, ?, ?, ?, ?)").run("c1", "Title One", "prev", '["file:///e%3A/work/sum-proj"]', "", 0, 0);
    sdb.prepare("insert into conversation_summaries values (?, ?, ?, ?, ?, ?, ?)").run("c2", "", "Sub Preview", '["file:///e%3A/work/sum-proj"]', "c1", 1, 1);
    sdb.close();

    const { recs, sessions, unread } = q.antigravityUsage(0, { roots: [rootA, rootB] });
    assert.equal(unread, "1 Antigravity database unreadable (skipped)");
    assert.equal(recs.length, 6);
    const byModel = Object.fromEntries(recs.map((r) => [r.fam, r.usd]));
    assert.ok(Math.abs(byModel["gemini-4-neon"] - 0.004095) < 1e-12); // neon-d -> neon: (1000*3 + 70*15 + 300*0.15)/1e6
    assert.ok(Math.abs(byModel["gemini-3.8-flash"] - 0.00207) < 1e-12); // flash-n -> flash, T is after the 2027 price change: (1000*1.5 + 70*7.5 + 300*0.15)/1e6
    assert.ok(Math.abs(byModel["claude-sonnet-5-5-medium"] - 0.00273) < 1e-12); // sonnet: (1000*2 + 70*10 + 300*0.1)/1e6
    assert.ok(Math.abs(byModel["gpt-6.2-sol-medium"] - 0.00273) < 1e-12); // sol: (1000*2 + 70*10 + 300*0.1)/1e6
    assert.equal(byModel["gemini-9-unknown"], null);
    assert.ok(Math.abs(byModel["gemini-4-hydrogen"] - 0.0015) < 1e-12);
    const s1 = sessions.get(c1),
      s2 = sessions.get(c2);
    assert.deepEqual([s1.title, s1.project, s1.scope, s1.delegated, s1.parent, s1.task], ["Title One", "sum-proj", "delegated", true, null, "t-1"]);
    assert.deepEqual([s2.title, s2.project, s2.scope, s2.child, s2.parent], ["Sub Preview", "sum-proj", "subagent", true, "c1"]);
  }),
);

test("times: ISO with zone, a bare date is local", () => {
  assert.equal(epoch("2027-01-15T08:00:00.123456789Z"), 1_800_000_000.123456);
  assert.equal(epoch("2027-01-15T09:00:00+01:00"), 1_800_000_000);
  assert.deepEqual([epoch("2027-01-15"), epoch(5), epoch(undefined)], [null, null, null]);
  assert.equal(q.parseSince("2027-01-15"), new Date(2027, 0, 15).getTime() / 1000);
  assert.equal(q.parseSince("2027-01-15 08:30"), new Date(2027, 0, 15, 8, 30).getTime() / 1000);
  assert.deepEqual([q.parseSince("12.5"), q.parseSince(""), q.parseSince(null)], [12.5, 0, 0]);
  assert.throws(() => q.parseSince("soon"), /not a time/);
});

test("appendRows: four processes, each row once, each line whole; a torn last line keeps to itself", () =>
  withDir(async (d) => {
    const PROCS = 4,
      ROWS = 100,
      log = path.join(d, "log"),
      gate = path.join(d, "go");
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
    const rows = fs
      .readFileSync(log, "utf8")
      .split("\n")
      .slice(2)
      .filter(Boolean)
      .map((l) => JSON.parse(l)); // after the torn line and its successor
    assert.deepEqual(rows.map((r) => `${r.w}.${r.i}`).sort(), Array.from({ length: PROCS * ROWS }, (_, n) => `${Math.floor(n / ROWS)}.${n % ROWS}`).sort());
  }));

test("codex-auto-review is free under a ChatGPT sign-in from 2026-10-06 on; free and unpriced responses decide which intervals a fit keeps", () => {
  const noon = (d) => new Date(2026, 9, d, 12).getTime() / 1000,
    free = "codex-auto-review";
  assert.deepEqual(
    [
      [free, T, "chatgpt"],
      [free, noon(6), "chatgpt"],
      [free, noon(5), "chatgpt"],
      [free, T, "apikey"],
      ["gpt-6.1-sol", T, "chatgpt"],
    ].map((a) => isFree(...a)),
    [true, true, false, false, false],
  );
  const ivs = [[T, T + 1800, {}, 1]],
    split = (usd, rule) => {
      const { kept, left } = q.splitPriced(ivs, [{ t: T + 100, fam: free, usd, quotaUsd: usd }], rule);
      return [kept.length, left.length];
    };
  assert.deepEqual(
    [split(0, "exclude"), split(0, "keep"), split(null, "exclude"), split(null, "keep")],
    [
      [0, 1],
      [1, 0],
      [0, 1],
      [0, 1],
    ],
  );
});

test("taskRows: cost, plan share, kind and model mix per task; what has no task, by worker and machine", () => {
  const sessions = new Map(),
    recs = [];
  const add = (task, items, o = {}) =>
    items.forEach(([t, fam, usd, phase = null, task_kind = null]) => {
      const path = `${task}-${recs.length}`;
      sessions.set(path, { id: path, parent: null, machine: q.LOCAL, scope: "delegated", task, phase, task_kind, ...o });
      recs.push({ t, fam, usd, quotaUsd: usd, path });
    });
  add("planned", [
    [1, "opus", 14, "plan", "bounded"],
    [9, "haiku", 1, null, "bounded"],
    [5, "haiku", 5],
  ]);
  add("climbed", [
    [1, "haiku", 2, null, "research"],
    [2, "opus", 4, null, "design"],
  ]);
  add("mixed", [
    [1, "opus", 2],
    [2, "haiku", 1],
  ]);
  add("one", [[1, "fable", 1]]);
  add(null, [[1, "opus", 3]], { scope: "main" });
  add(null, [[1, "opus", 4]]);
  add(null, [[1, "opus", 5]], { scope: "main", machine: "box" });
  const { tasks, untagged } = taskRows(recs, sessions);
  assert.deepEqual(
    tasks.map((t) => [t.task, t.total, t.quota, t.plan, t.kind, t.mix, t.sessions.length, t.first, t.last]),
    [
      ["planned", 20, { opus: 14, haiku: 6 }, 0.7, "bounded", "plan+haiku", 3, 1, 9],
      ["climbed", 6, { haiku: 2, opus: 4 }, 0, "mixed", "haiku->opus escalation", 2, 1, 2],
      ["mixed", 3, { opus: 2, haiku: 1 }, 0, null, "mixed", 2, 1, 2],
      ["one", 1, { fable: 1 }, 0, null, "fable-only", 1, 1, 1],
    ],
  );
  assert.deepEqual(untagged, { sessions: 3, usd: 12, worker: 1, workerUsd: 4, remoteUsd: 5 });
});

test("estimate: an unusable own weight falls back to the pooled one, a missing week weight is derived over k, a model without any leaves the sum unknown", () => {
  const near = (got, want) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-9, `${got} vs ${want}`));
  const five = { opus: [0.5, 0.48, 0.52], fable: [0.2, 0.19, 0.21] },
    week = { opus: [0.05, 0.048, 0.052], fable: [0.04, -0.01, 0.09] }; // fable's week band reaches 0
  const quota = (pool, own = new Map()) => ({ pool, own, samples: {}, free: [0, 0, 0] }),
    ratio = [1 / 0.136, 1 / 0.14, 1 / 0.13]; // k = 0.136, band 0.130..0.140
  const ctx = { "5h": quota(five, new Map([["A", { opus: [0.6, -0.3, 0.9] }]])), "7d": quota(week), ref: "opus", ratio, fitRatio: null, kinds: {}, min: 20 };
  const terms = [
      { acct: "A", fam: "opus", amount: 2 },
      { acct: "A", fam: "fable", amount: 5 },
    ],
    of = (k, more = []) => estimate(ctx, k, [...terms, ...more]);
  near([of("5h").value, of("7d").value], [2 * 0.5 + 5 * 0.2, 2 * 0.05 + 5 * 0.2 * 0.136]);
  assert.deepEqual(
    [of("5h").bases, of("7d").bases],
    [
      ["fallback", "pooled"],
      ["derived", "pooled"],
    ],
  );
  near(estimate({ ...ctx, "7d": quota({}) }, "7d", [{ acct: "A", fam: "opus", amount: 1 }]).details[0].row, [0.5 * 0.136, 0.48 * 0.13, 0.52 * 0.14]);
  assert.deepEqual(
    ["5h", "7d"].map((k) => of(k, [{ acct: "A", fam: "sonnet", amount: 1 }]).value),
    [null, null],
  );
  near(fitRatio(five.opus, week.opus), [10, 0.48 / 0.052, 0.52 / 0.048]);
});
