// SPDX-License-Identifier: MIT
// lib/quota/level.ts: which rise/spend histories count as a change of the limits. Intervals are built from a known %/$ and whole-number readings; the expected factors are those of the construction.
import assert from "node:assert/strict";
import { test } from "node:test";
import { levelsOf } from "../lib/quota/level.ts";
import { Random, fit } from "../lib/quota/numeric.ts";

const T = 1_800_000_000,
  STEP = 1800,
  W = { opus: 0.5, haiku: 0.8 };
/** n intervals; rate(i) = the level in force, extra(i) = % added by another machine. The meter shows whole numbers of a running sum. */
function history(n, rate, extra = () => 0, seed = 5) {
  const rng = new Random(seed),
    ivs = [];
  let meter = 0;
  for (let i = 0; i < n; i++) {
    const x = { opus: 3 + rng.randrange(20), ...(i % 3 === 0 && { haiku: 1 + rng.randrange(6) }) },
      before = Math.floor(meter); // 1.5..16 % at level 1
    meter += rate(i) * Object.entries(x).reduce((s, [k, usd]) => s + W[k] * usd, 0) + extra(i);
    ivs.push([T + i * STEP, T + (i + 1) * STEP, x, Math.floor(meter) - before]);
  }
  return ivs;
}
const levels = (ivs) => levelsOf(ivs, (v) => fit(v, { boots: 20 }));
const near = (got, want, what) => assert.ok(Math.abs(got / want - 1) < 0.05, `${what}: ${got} vs ${want}`);
const startsAt = (level, i) => assert.ok(Math.abs((level.from - T) / STEP - i) <= 1, `start ${(level.from - T) / STEP} vs ${i}`);

test("one level: factor 1 from the first reading on, also for a short or empty history", () => {
  for (const n of [120, 20, 1])
    assert.deepEqual(
      levels(history(n, () => 1)).map((l) => [l.from, l.factor]),
      [[-Infinity, 1]],
      `${n}`,
    );
  assert.deepEqual(levels([]), [{ from: -Infinity, factor: 1, n: 0 }]);
});

test("halved, doubled: the new factor and its start; found with 14 intervals, not with a few", () => {
  for (const f of [0.5, 2]) {
    const all = history(120, (i) => (i < 80 ? 1 : f)),
      [before, now, ...rest] = levels(all);
    assert.deepEqual([before.factor, rest], [1, []]);
    near(now.factor, f, "factor");
    startsAt(now, 80);
    assert.equal(levels(all.slice(0, 94)).length, 2, `x${f} after 14`);
    assert.equal(levels(all.slice(0, 84)).length, 1, `x${f} after 4`);
  }
});

test("back to the old level: factor 1 again, exactly", () => {
  const got = levels(history(150, (i) => (i >= 80 && i < 115 ? 0.5 : 1)));
  assert.equal(got.length, 3);
  near(got[1].factor, 0.5, "middle");
  startsAt(got[2], 115);
  assert.deepEqual([got[0].factor, got[2].factor], [1, 1]);
});

test("a long new level becomes the usual one: the older stretch carries the factor", () => {
  const got = levels(history(120, (i) => (i < 40 ? 1 : 0.5)));
  near(got[0].factor, 2, "old");
  assert.equal(got[1].factor, 1);
});

test("a plan whose ordinary ratios scatter past the step: a run of high ones is no change", () => {
  const scattered = (i) => ((i >= 80 && i < 94 ? i % 7 !== 0 : i % 9 < 4) ? 2.2 : 1); // 4 of 9 high at any time, then 12 of 14
  assert.equal(levels(history(100, scattered)).length, 1);
});

test("another machine: a steady rise on top is no change; it does not hide a drop", () => {
  for (const add of [6, 10])
    assert.equal(
      levels(
        history(
          120,
          () => 1,
          (i) => (i >= 80 && i < 110 ? add : 0),
        ),
      ).length,
      1,
      `+${add} %`,
    );
  const got = levels(
    history(
      120,
      (i) => (i < 80 ? 1 : 0.5),
      (i) => (i >= 80 && i % 4 === 0 ? 8 : 0),
    ),
  ); // every 4th interval
  assert.equal(got.length, 2);
  startsAt(got[1], 80);
});
