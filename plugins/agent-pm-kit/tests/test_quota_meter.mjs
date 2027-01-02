// SPDX-License-Identifier: MIT
// lib/quota/meter.ts (live estimate, forecast, 7d/5h ratio, projection), bank resets of lib.ts, and the account row of routing/accounts.ts. Pure: rows in, numbers out.
// Every expected value is worked out by hand in the comment beside it, never by calling the code under test.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import * as q from "../lib/quota/lib.ts";
import { EST_ERR, METER_ERR, RATE_S, forecast, liveRows, liveUsed, projection, windowRatios, windowsAt } from "../lib/quota/meter.ts";
import { NO_RUN, accountRow, buildAccounts, line, stateOf } from "../lib/routing/accounts.ts";

// buildAccounts reads account policies: the host's own must not reach these numbers
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "quota-meter-"));
process.env.HOME = process.env.USERPROFILE = HOME;
after(() => fs.rmSync(HOME, { recursive: true }));

const H = 3600,
  NOW = 1_797_073_082;
const near = (got, want, what = "", tol = 1e-6) => assert.ok(typeof got === "number" && Math.abs(got - want) <= tol, `${what}: ${got} vs ${want}`);

// ---- live estimate

const R5 = 20_000,
  R7 = 700_000,
  W5 = { opus: 0.5 };
const spent = (t, fam, usd, acct = "a1") => ({ t, fam, path: "p", tokens: [0, 0, 0, 0, 0], usd, quotaUsd: usd, acct });
const r5 = (t, used5, reset5 = R5, acct = "a1") => ({ t, acct, used5, reset5 });
const STEP = [r5(960, 39), r5(1020, 40)]; // the meter crossed onto 40 at 990
const live = (rows, spend, { t = 1050, w5 = W5, k = 1, err = EST_ERR.claude, ...o } = {}) => liveUsed(rows, spend, w5, k, err, t, o);
const isEst = (got, [est, err], what) => {
  near(got[0], est, what);
  assert.equal(got[1], err, what);
};

test("live estimate: step base + weighted spend since the crossing, never past the step's upper edge", () => {
  isEst(live(STEP, [spent(1000, "opus", 1.2)]), [40.1, 0.25], "39.5 + 0.6");
  isEst(live(STEP, [spent(980, "opus", 3)]), [39.5, 0.25], "spend before the crossing");
  isEst(live(STEP, [spent(1000, "opus", 4)]), [40.5, 0.25], "39.5 + 2 is past 40.5");
  isEst(
    live(
      STEP.map((r) => ({ ...r, acct: "codex" })),
      [spent(1000, "luna", 1.2, "codex")],
      { w5: { luna: 0.5 }, err: EST_ERR.codex },
    ),
    [40.1, 0.45],
    "codex",
  );
  const open = R5 - 5 * H;
  isEst(live([r5(open + 120, 0)], [spent(open + 60, "opus", 0.6)], { t: open + 180 }), [0.3, 0.25], "a 0 counts from the window's start");
});

test("live estimate after a refill starts at the refill", () => {
  const spend = [spent(900, "opus", 0.4), spent(1050, "opus", 0.6)],
    rows = (last) => [r5(960, 2), r5(1000, 97), r5(1060, last)]; // refilled at 1030
  near(live(rows(0), spend, { t: 1100 })[0], 0.3);
  near(live(rows(3), [...spend, spent(1010, "opus", 0.2)], { t: 1100 })[0], 2.8); // 2.5 + 0.3; the 2 read before the refill is no crossing
});

test("live estimate falls back to the bare reading: full, unpriced or unfitted spend, crossing not seen or before the spend's start, no k", () => {
  isEst(live([r5(960, 99), r5(1020, 100)], [spent(1000, "opus", 1)]), [100, METER_ERR], "100");
  for (const [what, rows, spend, o] of [
    ["unpriced", STEP, [spent(1000, "opus", null)]],
    ["unfitted", STEP, [spent(1000, "haiku", 1)]],
    ["mid-step", [STEP[1]], [spent(1000, "opus", 1.2)]],
    ["since", STEP, [spent(1000, "opus", 1.2)], { since: 1000 }],
    ["no spend loaded", STEP, null],
  ])
    assert.deepEqual(live(rows, spend, o), [40, 0.5], what);
  const week = [
      { t: 960, acct: "a1", used7: 19, reset: R7 },
      { t: 1020, acct: "a1", used7: 20, reset: R7 },
    ],
    opus4 = [spent(1000, "opus", 4)];
  isEst(live(week, opus4, { k: 0.13, quota: "7d" }), [19.76, 0.25], "19.5 + 0.13 x 2");
  assert.deepEqual(live(week, opus4, { k: null, quota: "7d" }), [20, 0.5]);
  assert.equal(live([r5(2000, 5)], []), null); // no reading by then
});

test("live rows: each reading, and one row at now; antigravity's fractions stay as read", () => {
  const b = 40_000,
    open = b - 5 * H; // the second window
  const rows = [...STEP, r5(1080, 40), r5(1140, 40), r5(1200, 100), r5(open + 120, 0, b), r5(open + 180, 0, b)];
  const spend = [spent(1000, "opus", 0.4), spent(1050, "opus", 0.6), spent(1100, "opus", null), spent(open + 60, "opus", 0.6), spent(open + 150, "opus", 0.4)];
  const got = liveRows(
      rows,
      spend,
      () => W5,
      () => 0.13,
      "claude",
      open + 240,
    ),
    want = [
      [39, 0.5],
      [39.7, 0.25],
      [40, 0.25],
      [40, 0.5],
      [100, 0.5],
      [0.3, 0.25],
      [0.5, 0.25],
      [0.5, 0.25],
    ];
  assert.equal(got.length, want.length);
  got.forEach((r, i) => isEst([r.used5, r.err5], want[i], `row ${i}`));
  assert.deepEqual([got.at(-1).t, got.at(-1).read_t, got.at(-1).meter5], [open + 240, open + 180, 0]);
  const agy = liveRows(
    [{ t: 1000, acct: "Gemini Models", used7: 37.4567, reset: R7, used5: null, reset5: null }],
    null,
    () => null,
    () => null,
    "antigravity",
    1050,
  );
  assert.deepEqual([agy.length, agy[1].used7, agy[1].err7, agy[1].meter7], [2, 37.4567, 0, 37.4567]);
});

test("the 5 h rate on live rows, and its upper bound from both reading errors", () => {
  const now = 5000,
    base = now - H,
    row = (t, used5, used7) => ({ t, acct: "a1", used5, reset5: now + 10_000, used7, reset: now + 100 * H }),
    k = { value: 0.13, lo: 0.13, hi: 0.13, n: 10 };
  const rate = (rows, spend) => {
    const f = forecast(
      liveRows(
        rows,
        spend,
        () => W5,
        () => 0.13,
        "claude",
        now,
      ),
      "a1",
      "5h",
    );
    return [f, projection({ used7: 11, h7: 100, used5: f.used, h5: 10_000 / H }, f, k, null, now, true)];
  };
  const tail = [row(now - 230, 38, 11), row(now - 170, 39, 11)]; // crossed at now - 200
  const [f, p] = rate([row(base - 230, 29, 10), row(base - 170, 30, 10), row(base, 30, 10), ...tail], [spent(base - 100, "opus", 1.4), spent(now - 100, "opus", 0.4)]);
  near(f.u0, 30.2);
  near(f.used, 38.7);
  near(p.r5, 8.5);
  near(p.r5_hi, 9); // + (0.25 + 0.25) / 1 h
  const [g, o] = rate([row(base, 30, 10), ...tail], []); // the base's crossing was not seen: a bare 30
  assert.deepEqual([g.err0, g.err], [0.5, 0.25]);
  near(g.used, 38.5);
  near(o.r5, 8.5);
  near(o.r5_hi, 9.25);
});

// ---- 7d/5h ratio

const both = (acct, t, used5, reset5, used7, reset = 100_000) => ({ acct, t, used5, reset5, used7, reset });

test("ratio k: sum d7 / sum d5 over the 5 h windows that rose 20 % or more, p10 and p90 of the windows", () => {
  const { by } = windowRatios([both("a1", 1000, 10, 18000, 20), both("a1", 5000, 50, 18000, 25), both("a1", 20000, 0, 36000, 25), both("a1", 25000, 60, 36030, 33, 100_020), both("a1", 40000, 0, 54000, 33), both("a1", 45000, 10, 54000, 35)]);
  const k = by.get("a1"); // (40, 5), (60, 8); (10, 2) rose too little: 13 / 100; 0.125 + 0.1 and 0.9 of the way to 8/60
  assert.equal(k.n, 2);
  near(k.value, 0.13);
  near(k.lo, 0.1258333333);
  near(k.hi, 0.1325);
  const two = windowRatios([both("a1", 1000, 0, 18000, 10), both("a1", 5000, 40, 18000, 15), both("a2", 2000, 0, 19000, 0), both("a2", 6000, 60, 19000, 8)]);
  assert.deepEqual(two.by.get("a1"), { value: 0.125, lo: 0.125, hi: 0.125, n: 1 });
  assert.equal(two.pooled.n, 2);
  near(two.pooled.value, 0.13);
  near(two.pooled.hi, 0.1325);
});

test("ratio k: a 7 d reset or a refill inside a 5 h window splits it; a row without both meters is no window", () => {
  const { by } = windowRatios([both("a1", 1000, 10, 18000, 90, 2000), both("a1", 2500, 20, 18000, 0, 606_800), both("a1", 4000, 45, 18000, 3, 606_800), both("a2", 1000, 10, 18000, null, 2000)]);
  assert.deepEqual([...by.keys()], ["a1"]);
  near(by.get("a1").value, 0.12); // 3 / 25
  const { pooled } = windowRatios(
    [
      [0, 90],
      [40, 96],
      [40, 0],
      [80, 4],
    ].map(([u5, u7], i) => both("a1", NOW + i * 600, u5, NOW + 5 * H, u7, NOW + 50 * H)),
  );
  assert.equal(pooled.n, 2);
  near(pooled.value, 0.125); // (6 + 4) / (40 + 40)
});

// ---- projection

const K15 = { value: 0.15, lo: 0.15, hi: 0.15, n: 10 };
const fc = (rate, span = H) => ({ acct: "a1", quota: "5h", used: 0, u0: 0, reset: null, out: null, at_reset: null, status: "lasts", t: NOW, t0: NOW - span, rate, err: null, err0: null });
const win = (used7, h7, used5 = 0, h5 = 0) => ({ used7, h7, used5, h5 });
const has = (p, want) => {
  for (const [k, v] of Object.entries(want))
    if (typeof v === "number") near(p[k], v, k, 1e-6 * Math.max(1, Math.abs(v) / 1e4));
    else assert.equal(p[k], v, k);
};

test("projection: each 5 h window caps at 100 %, so k and the hours left bound the week", () => {
  // 0.158 x (12 left now + (157.9 h / 5 h) x 100) = 500.86
  has(projection(win(56, 161, 88, 3.1), fc(43), { value: 0.158, lo: 0.15, hi: 0.166, n: 70 }, null, NOW, true), { cap7: 500.86, pace_added7: 500.86, at_reset7: 100, clamp7: 44 / 161, bind5: true, surplus: false });
  has(projection(win(20, 10), fc(20), K15, 0, NOW, true), { cap7: 30, pace_added7: 30, clamp7: 3, target7: 8, at_reset7: 50, surplus: false, bind5: false }); // 0.15 x 2 windows x 100
  has(projection(win(20, 10), fc(10), K15, 0, NOW, true), { r5_hi: 11, pace_added7: 15, at_reset7: 35, now7: 1.5, surplus: true }); // upper 16.5 < 30
});

test("projection: idle leaves a surplus, unless the 24 h rate says otherwise, the policy is not pace, or the reading is stale", () => {
  has(projection(win(50, 100), fc(0), K15, 0, NOW, true), { r5_hi: 1, pace_added7: 0, at_reset7: 50, now7: 0, surplus: true });
  has(projection(win(50, 100), fc(0), K15, 0.75, NOW, true), { pace_added7: 75, at_reset7: 100, now7: 0.75, surplus: false }); // 0.75 / 0.15 = 5 %5h/h
  assert.equal(projection(win(50, 100), fc(0), K15, 0, NOW, false).surplus, false);
});

test("projection: 7 d full waits for each 5 h reset", () => {
  // 50 / 0.1 = 500 %5h: nothing for 2 h, then 100 per window in 4 of its 5 h: 2 + 4 x 5 + 4 = 26 h
  has(projection(win(50, 100, 100, 2), fc(25), { value: 0.1, lo: 0.1, hi: 0.1, n: 10 }, 0, NOW, true), { pace_added7: 196, at_reset7: 100, full_at7: NOW + 26 * H });
});

test("projection without a measured k or without a rate", () => {
  for (const k of [null, { value: null, lo: null, hi: null, n: 0 }]) has(projection(win(50, 100), fc(0), k, null, NOW, true), { k: null, cap7: null, clamp7: null, at_reset7: null, full_at7: null, now7: null, surplus: false, target7: 0.5 });
  has(projection(win(50, 100), fc(null, 300), K15, null, NOW, true), { r5: null, at_reset7: null, full_at7: null, now7: null, surplus: false, cap7: 300 });
});

test("windows in force: an early reset ahead replaces the provider's; a window over reads 0 % used", () => {
  const r7 = { t: NOW, used7: 20, reset: NOW + 100 * H },
    r5h = { t: NOW, used7: 20, used5: 30, reset5: NOW + 2 * H },
    at = (...a) => {
      const { used7, h7, used5, h5, reset } = windowsAt(...a, NOW);
      return [used7, h7, used5, h5, reset];
    };
  assert.deepEqual(at(r7, r5h, NOW + 10 * H), [20, 10, 30, 2, NOW + 10 * H]);
  assert.deepEqual(at(r7, r5h, NOW - 1), [20, 100, 30, 2, NOW + 100 * H]);
  assert.deepEqual(at({ ...r7, reset: NOW - 1 }, { ...r5h, reset5: NOW - 1 }, null), [0, 168, 0, 0, NOW - 1]);
  assert.deepEqual(at(r7, undefined, null), [20, 100, 0, 0, NOW + 100 * H]);
});

// ---- refills

const points = (list, quota = "7d", resetH = 50) => list.map(([t, u]) => ({ acct: "a1", t: NOW + t * H, [q.QUOTAS[quota].used]: u, [q.QUOTAS[quota].reset]: NOW + resetH * H }));

test("forecast: the rate starts at the last refill; one point down is rounding; live rows compare the meter", () => {
  for (const [quota, back] of [
    ["7d", 24 * H],
    ["5h", 5 * H],
  ]) {
    const f = forecast(
      points(
        [
          [-5, 90],
          [-3, 97],
          [-2, 0],
          [-1, 2],
          [0, 6],
        ],
        quota,
      ),
      "a1",
      quota,
      back,
    );
    assert.deepEqual([f.t0, f.u0], [NOW - 2 * H, 0]);
    near(f.rate, 3); // 6 in 2 h
    const fresh = forecast(
      points(
        [
          [-5, 90],
          [-1, 97],
          [0, 0],
        ],
        quota,
      ),
      "a1",
      quota,
      back,
    );
    assert.deepEqual([fresh.status, fresh.rate], ["short", null]);
    near(
      forecast(
        points(
          [
            [-5, 90],
            [-3, 92],
            [-2, 91],
            [0, 92],
          ],
          quota,
        ),
        "a1",
        quota,
        back,
      ).rate,
      0.4,
    ); // 2 in 5 h
  }
  const est = points([
    [-2, 38],
    [-1, 41.5],
    [-0.5, 40.2],
    [0, 42],
  ]).map((r, i) => ({ ...r, meter7: [38, 41, 41, 42][i] }));
  near(forecast(est, "a1", "7d", RATE_S["7d"]).rate, 2); // 4 in 2 h: the estimate steps back, the meter does not
});

test("intervals never cross a refill, anchored to samples or to clock hours", () => {
  const { by, skipped } = q.intervalsByAcct(
    points([
      [0, 90],
      [1, 94],
      [1.5, 97],
      [2, 0],
      [3, 3],
    ]),
    new Map(),
    { quota: "7d", window: H },
  );
  assert.deepEqual(
    by.get("a1").map((iv) => [iv[0], iv[1], iv[3]]),
    [
      [NOW, NOW + H, 4],
      [NOW + 2 * H, NOW + 3 * H, 3],
    ],
  );
  assert.deepEqual(
    skipped.map((s) => [s.t0, s.t1]),
    [[NOW + H, NOW + 1.5 * H]],
  );
  assert.deepEqual(
    q.intervals(
      points([
        [0, 10],
        [0.5, 0],
        [1, 12],
      ]),
      new Map(),
      { quota: "7d", window: H },
    ),
    [],
  ); // regrown past its start
  const h0 = Math.floor(NOW / H) * H,
    rows = [
      [0, 10],
      [60, 14],
      [90, 0],
      [120, 20],
      [180, 23],
    ].map(([m, used7]) => ({ acct: "a1", t: h0 + m * 60, used7, reset: NOW + 50 * H }));
  assert.deepEqual(
    q.intervals(rows, new Map(), { quota: "7d", clock: true }).map((iv) => [iv[0] - h0, iv[3]]),
    [
      [0, 4],
      [2 * H, 3],
    ],
  ); // 14 -> 0 -> 20 is no rise of 6
});

// ---- banked resets

const bank = (used7, resetH, banks, { t = 0, read = 0, platform } = {}) => ({ acct: "a1", t: NOW + t * H, used7, reset: NOW + resetH * H, banked: banks.map((b) => NOW + b * H), banked_at: NOW + read * H, ...(platform && { platform }) });
const plan = (rows, k = null, pol = {}) => {
  const { resetAt, bank: b } = q.resetPlan(pol, "a1", NOW, rows, k);
  return b === null ? resetAt : [(resetAt - NOW) / H, b.n, (b.expires - NOW) / H, b.now, b.spent];
};
const planIs = (got, [at, ...rest]) => {
  near(got[0], at, "reset_at", 1e-5);
  got.slice(1).forEach((v, i) => (typeof v === "number" ? near(v, rest[i], `part ${i}`) : assert.equal(v, rest[i])));
};

test("claude banks: one counts when using it now gains more than keeping it; the pace is capped by the 5 h windows", () => {
  planIs(plan([bank(87, 35.42, [37.42])], 0.128), [13 / 2.56, 1, 37.42, false, 0]); // m 2.56 %/h: now 77.7 > kept 5.1; 113 / 35.42 is above m
  assert.equal(plan([bank(89, 2.42, [37.42])], 0.134), null); // too late in the window to use it
  planIs(plan([bank(0, 168, [35])], 0.134), [35, 1, 35, false, 0]); // 100 / 2.68 h is past the expiry
  planIs(plan([bank(50, 100, [20, 30])]), [10, 2, 20, false, 0]); // 150 / 30 = 5 %/h binds
  assert.equal(plan([bank(87, 35.42, [37.42])]), null); // k unknown: only banks before the reset
  planIs(plan([bank(100, 10, [5])]), [0, 1, 5, true, 0]); // nothing left: redeem now
});

test("a redeem since the bank was read spends the earliest bank", () => {
  const read = { read: -3 };
  planIs(plan([bank(90, 100, [20, 30], { t: -3, ...read }), bank(95, 100, [20, 30], { t: -2, ...read }), bank(5, 100, [20, 30], { t: -1, ...read }), bank(10, 100, [20, 30], read)]), [30, 1, 30, false, 1]); // 90 / 30 h
  planIs(plan([bank(91, 100, [20, 30], { t: -1, ...read }), bank(90, 100, [20, 30], read)]), [10 / (110 / 30), 2, 20, false, 0]); // one point down is rounding
  planIs(plan([bank(70, 50, [40, 60], { t: -2, read: -2, platform: "codex" }), bank(0, 168, [40, 60], { read: -2, platform: "codex" })]), [60, 1, 60, false, 1]); // codex: the reset moved
});

test("codex redeems at the expiry before its reset; the manager's reset wins; no bank, no early reset", () => {
  planIs(plan([bank(40, 100, [58.5], { platform: "codex" })]), [58.5, 1, 58.5, false, 0]);
  assert.equal(plan([bank(40, 100, [120], { platform: "codex" })]), null);
  const pol = { a1: { reset_at: NOW + 5 * H } };
  assert.equal(plan([bank(0, 168, [35])], 0.134, pol), NOW + 5 * H);
  assert.equal(plan([], null, pol), NOW + 5 * H);
  for (const rows of [[bank(50, 100, [])], [bank(50, 100, [-1])], [{ acct: "a1", t: NOW, used7: 50, reset: NOW + 100 * H }], []]) assert.equal(plan(rows), null);
});

test("a stop until the even rate ends toward the bank's reset", () => {
  const entries = () => ({ a1: { policy: "stop", policy_end: "even", policy_until: NOW + 84 * H } }),
    latest = { a1: { used: 70, reset: NOW + 84 * H } }; // even share 50 %; toward +28 h: 84 / 112 = 75 %
  assert.equal(q.endAtEvenRate(entries(), latest, NOW), false);
  const e = entries();
  assert.equal(q.endAtEvenRate(e, latest, NOW, { a1: [bank(70, 84, [28], { platform: "codex" })] }), true);
  assert.deepEqual(e, {});
});

// ---- account row

/** An account half way through its week, 50 % used, 5 h window 10 % used; over = other Account fields. */
const acct = ({ used7 = 50, used5 = 10, fable = null, ...over } = {}) => ({
  acct: "aaaa00000001",
  budget: "aaaa00000001",
  harness: "claude-code",
  platform: "claude",
  plan: "pro",
  policy: "pace",
  name: null,
  t3_provider: null,
  week: { used: used7, meter: used7, err: 0.5, left_s: 84 * H, window_s: 168 * H, reset: NOW + 84 * H, provider: NOW + 84 * H, fable },
  five: { used: used5, meter: used5, err: 0.5, reset: NOW + 2 * H },
  bank: null,
  r7_24h: null,
  age_min: 0,
  stale: false,
  k: null,
  k_n: 0,
  r5: null,
  r5_hi: null,
  target7: null,
  cap7: null,
  clamp7: null,
  pace_added7: null,
  at_reset7: null,
  full_at7: null,
  now7: null,
  surplus: false,
  bind5: false,
  ...over,
});
const IDLE = { run7: 0, run5: 0, fable: 0 },
  row = (a, run = {}, task) => accountRow(a, { ...IDLE, ...run }, 1, task);
const TASK = { cell: ["opus", "high", "claude-code"], P: 0.95, pass_weight: 5, fail_weight: 0, prior: "s1", usd: 1, usd_src: "bench", pct7d: 1, pct5h: 5, band7: null, benchmark_usd: null, uncosted: false };

test("room: min(left, cap7) less running work and the task, over the share of the week left", () => {
  near(row(acct()).room, 1);
  near(row(acct({ used7: 20, cap7: 30 }), { run7: 2 }).room, 0.56); // (30 - 2) / 50
  near(row(acct({ used7: 20 }), { run7: 2 }).room, 1.56);
  near(row(acct({ used7: 20, cap7: 30 }), { run7: 2 }, TASK).room, 0.54);
  near(row(acct({ used7: 80, cap7: 30 }), { run7: 2 }, TASK).room, 0.34); // what is left binds
  const f = row(acct({ used7: 20, fable: 60 }), { run7: 3, fable: 2 }, { ...TASK, cell: ["fable", "high", "claude-code"] }); // Fable's cap is half the week: (40 - 2 x (2 + 1)) / 50
  near(f.room, 0.68);
  assert.deepEqual([f.used7, f.left_pct], [60, 40]);
});

test("closing reasons, in order; an unfitted task closes, an uncosted one does not", () => {
  const closed = (...a) => row(...a).closed;
  assert.deepEqual(
    [closed(acct()), closed(acct({ policy: "stop", stale: true, age_min: 12 })), closed(acct({ stale: true, age_min: 12 })), closed(acct({ used7: 100 })), closed(acct({ used5: 100 })), closed(acct(), { run5: 95 }), closed(acct({ policy: "unlimited" }), { run5: 95 }), closed(acct({ used7: 98 }), { run7: 2 })],
    ["", "stop", "stale 12m", "7d full", "5h full", "5h", "", "7d full"],
  );
  const unknown = { ...TASK, pct7d: null, pct5h: null };
  assert.deepEqual([closed(acct(), {}, unknown), row(acct(), {}, unknown).room, closed(acct(), {}, { ...unknown, uncosted: true })], ["unfitted", null, ""]);
  assert.deepEqual(
    [{ policy: "burn" }, { policy: "unlimited" }, {}, { policy: "stop" }].map((o) => stateOf(row(acct(o)))),
    ["first", "first", "open", "closed stop"],
  );
});

test("printed line: rates, projection, tags, live estimates only where there is one, redeem now", () => {
  const live7 = acct({ used5: 40.1, used7: 19.8, r5: 10, r7_24h: 0.5, now7: 1.5, target7: 8, clamp7: 3, cap7: 30, at_reset7: 34.8, full_at7: NOW + H, surplus: true, name: "work", t3_provider: "prov_w" });
  Object.assign(live7.five, { meter: 40, err: 0.25 });
  Object.assign(live7.week, { meter: 20, err: 0.25 });
  assert.equal(
    line(row(live7)),
    `aaaa00000001 [work, prov_w] open room 0.60 left 80 % time-left 50 % used5 40 (~40.1) used7 20 (~19.8) r5 10.0 %/h r7 0.50 %/h now7 1.50 %/h target 8.00 %/h clamp 3.00 %/h at-reset 35 % full ${q.stamp(NOW + H)} surplus 7d reset ${q.stamp(NOW + 84 * H)} 5h reset ${q.stamp(NOW + 2 * H)}`,
  );
  assert.match(line(row(acct({ used5: 88, surplus: true, bind5: true }))), / used5 88 used7 50 r5 - %\/h .* full - bind5 7d reset /);
  const exact = acct();
  exact.week.err = exact.five.err = 0;
  assert.match(line(row(exact)), / used5 10 used7 50 r5 /);
  const full = acct({ used7: 100, bank: { reset_at: NOW, n: 2, expires: NOW + 20 * H, now: true, spent: 0 } });
  assert.ok(line(row(full)).includes(` 7d reset ${q.stamp(NOW + 84 * H)} bank 2 redeem now (expires ${q.stamp(NOW + 20 * H)}) `));
});

test("30d no-5h window: hand-computed room, target, projection, no 5h check or clamp", () => {
  const W30 = 30 * 24 * H, // 720 h = 2592000 s
    fits = { written: NOW, plans: { "codex-plus": { "gpt-6-luna": { w5: 1, w7: 0.1 } } }, level: {}, k75: { "codex-plus": { value: 0.1, lo: 0.08, hi: 0.12, n: 5 } }, tasks: [], ratio: null, spread: 1.5 };
  const rows = [
    { t: NOW - 2 * H, platform: "codex", acct: "codex", no5h: true, used7: 39.8, reset: NOW + 360 * H, win7: W30, plan: "free" },
    { t: NOW - 60, platform: "codex", acct: "codex", no5h: true, used7: 40, reset: NOW + 360 * H, win7: W30, plan: "free" },
  ];
  const [a] = buildAccounts({ codex: rows }, NOW, fits);
  assert.equal(a.plan, "codex-free");
  assert.equal(a.stale, false);
  assert.equal(a.five, null);
  assert.equal(a.week.window_s, W30);
  assert.deepEqual([a.cap7, a.clamp7, a.bind5, a.k, a.r5], [null, null, false, null, null]);
  near(a.target7, 60 / 360); // 60 % left / 360 h = 0.16667 %/h
  // liveRows extends to NOW, so r7 = 0.2 % over 2 h = 0.1 %/h < target 0.16667 -> surplus, lasts to reset
  near(a.r7_24h, 0.1);
  near(a.at_reset7, 40 + 0.1 * 360);
  assert.equal(a.full_at7, null);
  assert.equal(a.surplus, true);
  const r = accountRow(a, NO_RUN, 1.5);
  assert.deepEqual([r.closed, r.used5, r.reset5, r.window7_s], ["", null, null, W30]);
  near(r.time_left_pct, 50); // 360 h / 720 h = 50 %
  near(r.room, 1.2); // 60 % left / 50 % time left = 1.20
  // fast rate projects run-out before reset
  const fast = projection({ used7: 40, h7: 360, used5: 0, h5: 0, has5: false }, null, null, 0.25, NOW, true);
  assert.deepEqual([fast.at_reset7, fast.full_at7, fast.surplus], [100, NOW + 240 * H, false]);
});

test("no-5h plan vs failed reading and Plus -> Free -> Plus in one log", () => {
  const W30 = 30 * 24 * H,
    fits = { written: NOW, plans: { "codex-plus": { "gpt-6-luna": { w5: 2, w7: 0.2 } } }, level: {}, k75: { "codex-plus": { value: 0.1, lo: 0.08, hi: 0.12, n: 5 } }, tasks: [], ratio: null, spread: 1.5 };
  const plus1 = [
    { t: NOW - 10 * H, platform: "codex", acct: "codex", used5: 10, reset5: NOW - 6 * H, used7: 20, reset: NOW + 100 * H, plan: "plus" },
    { t: NOW - 9 * H, platform: "codex", acct: "codex", used5: 20, reset5: NOW - 6 * H, used7: 22, reset: NOW + 100 * H, plan: "plus" },
  ];
  // failed read (stale Plus row only): stale = true
  const [stalePlus] = buildAccounts({ codex: plus1 }, NOW, fits);
  assert.equal(stalePlus.stale, true);
  assert.match(accountRow(stalePlus, NO_RUN, 1.5).closed, /^stale /);

  // Plus -> Free: new series, not stale, no used5 from old Plus row, no codex-plus weights
  const free = [
    { t: NOW - 2 * H, platform: "codex", acct: "codex", no5h: true, used7: 0, reset: NOW + 718 * H, win7: W30, plan: "free" },
    { t: NOW - 60, platform: "codex", acct: "codex", no5h: true, used7: 1, reset: NOW + 718 * H, win7: W30, plan: "free" },
  ];
  const plusToFree = [...plus1, ...free];
  assert.equal(q.sameSpan(free[0], plus1[1], "7d"), false);
  // even if reset matches, a plan or window-length change splits the span
  assert.equal(q.sameSpan({ ...plus1[1], plan: "free" }, plus1[1], "7d"), false);
  assert.equal(q.sameSpan({ ...plus1[1], win7: W30 }, plus1[1], "7d"), false);
  assert.deepEqual([...q.byPlan(plusToFree, {}).keys()], ["codex-plus", "codex-free"]);
  // rows logged without a plan stay with the plan named next to them, not with today's
  const bare = ({ plan: _, ...r }) => r,
    mixed = [bare(plus1[0]), plus1[1], bare(plus1[1]), free[0], bare(free[1])];
  assert.deepEqual(
    [...q.byPlan(mixed, {})].map(([k, rows]) => [k, rows.length]),
    [
      ["codex-plus", 3],
      ["codex-free", 2],
    ],
  );
  const [onFree] = buildAccounts({ codex: plusToFree }, NOW, fits);
  assert.deepEqual([onFree.plan, onFree.stale, onFree.five, onFree.week.window_s], ["codex-free", false, null, W30]);
  assert.equal(accountRow(onFree, NO_RUN, 1.5).used5, null);
  // intervals never span across Plus -> Free
  const ivs = q.intervals(plusToFree, new Map(), { quota: "7d", window: H });
  assert.equal(
    ivs.every(([t0, t1]) => t1 <= plus1[1].t || t0 >= free[0].t),
    true,
  );

  // Plus -> Free -> Plus: back to 5h + 7d with no manual step
  const plus2 = [{ t: NOW - 30, platform: "codex", acct: "codex", used5: 5, reset5: NOW + 4 * H, used7: 10, reset: NOW + 160 * H, plan: "plus" }];
  const [backPlus] = buildAccounts({ codex: [...plusToFree, ...plus2] }, NOW, fits);
  assert.deepEqual([backPlus.plan, backPlus.stale, backPlus.week.window_s, backPlus.five?.used], ["codex-plus", false, 168 * H, 5]);
  assert.equal(q.sameSpan(plus2[0], free[1], "7d"), false);
});
