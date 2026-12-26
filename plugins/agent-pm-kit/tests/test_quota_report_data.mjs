// SPDX-License-Identifier: MIT
// lib/quota/report/{text,fill,history-data,live-data}.ts: texts, shipped string tables, time-of-day trend, level scaling, banked resets.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { Random } from "../lib/quota/numeric.ts";
import { POOL_DEFAULTS, poolOf } from "../lib/quota/pool.ts";
import { fill, plain } from "../lib/quota/report/fill.ts";
import { buildLiveData } from "../lib/quota/report/live-data.ts";
import { todTrend } from "../lib/quota/report/history-data.ts";
import { textsOf } from "../lib/quota/report/text.ts";
import { PLUGIN, SOURCE_PLUGIN } from "./harness.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "report-data-")),
  old = Object.fromEntries(["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME"].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HOME: home, USERPROFILE: home });
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;
after(() => {
  for (const [k, v] of Object.entries(old))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(home, { recursive: true, force: true });
});
const en = textsOf("en"),
  zh = textsOf("zh-TW"),
  H = 3600;

const fields = (s) => [...s.matchAll(/\{[^}]*\}/g)].map((m) => m[0]).sort();
const shape = (v) =>
  typeof v === "string"
    ? fields(v)
    : Array.isArray(v)
      ? v.map(shape)
      : Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, shape(x)]),
        );

test("texts: same keys, list lengths and fields in both languages", () => {
  assert.ok(Object.keys(en.list).length > 200);
  assert.deepEqual(shape(zh.list), shape(en.list));
});

test("texts: language codes, formats, a missing field", () => {
  const got = (code) => {
    const s = textsOf(code);
    return [s.lang, s.fallback];
  };
  for (const code of ["", null, "en", "EN-gb"]) assert.deepEqual(got(code), ["en", null]);
  for (const code of ["zh", "zh-TW", " ZH-hk"]) assert.deepEqual(got(code), ["zh-Hant-TW", null]);
  assert.deepEqual(
    [got("fr"), got("ja-JP")],
    [
      ["en", "fr"],
      ["en", "ja-JP"],
    ],
  );
  assert.equal(fill("{a} {b:g} {c:.2f} {d:+.1f} {e:.1%} {f:02d} {g:.2f}", { a: "x", b: 2.5, c: 1, d: 3, e: 0.256, f: 7, g: Infinity }), "x 2.5 1.00 +3.0 25.6% 07 inf");
  assert.throws(() => fill("{a}", { b: 1 }), /no value for \{a\}/);
  assert.throws(() => fill("{a:x}", { a: 1 }), /format x/);
  assert.equal(plain("&lt;0.01 % &#183; &amp;"), "<0.01 % · &");
});

test("assets: shipped string tables match the source", () => {
  for (const f of ["strings/en.json", "strings/zh-TW.json"].map((x) => `lib/quota/report/${x}`)) {
    assert.ok(fs.readFileSync(path.join(PLUGIN, f)).equals(fs.readFileSync(path.join(SOURCE_PLUGIN, f))), f);
  }
});

test("time of day: a constant rate stays that rate, also beside a clock hour that holds all points near it", () => {
  const noon = new Date(2027, 0, 5, 12).getTime() / 1000;
  assert.equal(todTrend([{ t: noon, usd: 8, du: 4 }]), null);
  const day = (d, h) => new Date(2027, 0, d, h).getTime() / 1000,
    hours = [1, 2, 3, 4, 5, 6]
      .flatMap((d) => [
        [d, 3],
        [d, 12],
        [d, 13],
      ])
      .map(([d, h], i) => ({ t: day(d, h), usd: 2 * (1 + (i % 5)), du: 1 + (i % 5) }));
  const [grid, ...curves] = todTrend(hours),
    drawn = (from, to) => curves.map((v) => new Set(v.filter((_, i) => grid[i] >= from && grid[i] <= to)));
  assert.equal(grid.length, 97);
  assert.deepEqual([drawn(0, 24)[0], drawn(12, 14)[0]], [new Set([null, 2]), new Set([2])]); // $2 per %
  assert.deepEqual(
    drawn(1, 6),
    curves.map(() => new Set([null])),
  ); // only 03:00 near: neither line nor band
});

const rec = (t, fam, file, tok, usd, acct = "A") => ({ t, fam, path: file, tokens: [tok, 0, 0, 0, 0], usd, quotaUsd: usd, acct });

function halved() {
  const r = new Random(7),
    T = 1_800_000_000,
    rows = [],
    recs = [];
  for (let w = 0; w < 44; w++) {
    const start = T + w * 5 * H,
      reset5 = start + 5 * H;
    let used = 0;
    for (let s = 0; s < 5; s++) {
      const t = start + s * H,
        usd = 8 + (r.randrange(100) / 100) * 6;
      rows.push({ t, acct: "A", used5: Math.round(used), reset5, used7: 0, reset: T + 1000 * H });
      recs.push({ ...rec(t + 120, "opus", "s", 1e6, usd) });
      used += usd * (w < 28 ? 0.5 : 1);
    }
  }
  return { change: T + 28 * 5 * H, source: { platform: "claude", plan: "pro", since: T, rows, recs, sessions: new Map([["s", { project: "P", machine: "local", scope: "main", title: "s", id: "s" }]]) } };
}

test("limits halved: weights of today, $ of past hours scaled for the time of day only", () => {
  const { change, source } = halved(),
    pool = poolOf(source, POOL_DEFAULTS),
    flat = poolOf(source, { ...POOL_DEFAULTS, levels: false }),
    weight = (p) => p.ctx["5h"].pool.opus[0];
  assert.equal(pool.levels.get("A").length, 2);
  assert.ok(Math.abs(weight(pool) - 1) < 0.05, `${weight(pool)}`);
  assert.ok(weight(flat) < 0.9, `${weight(flat)}`);
  const hours = pool.hours["5h"].series.get("A"),
    before = hours.filter((h) => h.t < change - H),
    later = hours.filter((h) => h.t >= change + H);
  assert.ok(before.length > 50 && later.length > 20);
  for (const h of before) assert.ok(Math.abs(h.usdNow / h.usd - 0.5) < 0.03, `${h.usdNow} of ${h.usd}`);
  for (const h of later) assert.equal(h.usdNow, h.usd);
  assert.deepEqual(
    flat.hours["5h"].series.get("A").map((h) => h.usdNow),
    hours.map((h) => h.usd),
  );
});

test("live data: banked resets per account, as quota_status plans them; null without one and on a platform without them", async () => {
  const now = Math.floor(Date.now() / 1000),
    D = 24 * H,
    reset = now + 3 * D,
    state = path.join(home, ".agent-pm-kit"),
    log = path.join(state, "usage-log.jsonl"),
    [held, full, none, early] = ["aabbccddeeff", "used-up", "no-bank", "codex"];
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "accounts.json"), JSON.stringify({ accounts: {}, dirs: [] }));
  const claude = (acct, used7, banked) => ({ t: now - 60, acct, used7, reset, used5: 1, reset5: now + H, ...(banked && { banked, banked_at: now - 60 }) });
  const rows = [
    claude(held, 20, [now + 2 * D, now + D, now - D]), // the passed one does not count
    claude(full, 100, [now + D]),
    claude(none, 20, []),
    { t: now - 60, platform: "codex", acct: early, used7: 10, reset, used5: 10, reset5: now + H, plan: "plus", banked: [now + D], banked_at: now - 60 },
    { t: now - 60, platform: "antigravity", group: "Gemini Models", window: "weekly", used_pct: 12, reset_t: reset },
  ];
  fs.writeFileSync(log, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const live = await buildLiveData(now, { log, dataDir: path.join(home, "data") });
  const banks = Object.fromEntries(live.accounts.map((a) => [a.id, a.bank]));
  // 80 % left, two banks: the pace that uses both and ends at 0 at the reset is max(80/24, 180/48, 280/72) %/h, so the 80 % last 72 h x 80 / 280
  assert.deepEqual(banks[held], { count: 2, expires: now + D, redeem: now + Math.trunc((80 * 72 * 3600) / 280) });
  assert.deepEqual(banks[full], { count: 1, expires: now + D, redeem: now }, "nothing left: now");
  assert.deepEqual(banks[early], { count: 1, expires: now + D, redeem: now + D }, "Codex: a redeem restarts the window, so at the expiry");
  assert.deepEqual([banks[none], banks["Gemini Models"]], [null, null]);
});
