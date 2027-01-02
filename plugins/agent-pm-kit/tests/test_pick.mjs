// SPDX-License-Identifier: MIT
// lib/routing/pick.ts: the table's P, cost and states, TRY, the pick with its fallback, by hand; then random cases against fixtures/pick.json, decisions an independent implementation of the same rules gave.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { defaults } from "../lib/config.ts";
import { Random } from "../lib/quota/numeric.ts";
import { discover } from "../lib/routing/offer.ts";
import * as p from "../lib/routing/pick.ts";
import { withHome } from "./harness.mjs";

const NOW = 1_800_000_000,
  H = 3600,
  REL = 1e-9;
const DEFAULTS = Object.fromEntries(Object.entries(defaults("delegation-orchestrator")).map(([k, v]) => [k, v.value]));
const cfgOf = (o = {}) => ({
  ...DEFAULTS,
  "route.bar": 0.82,
  "route.climb_n": 5,
  "route.ladder": "mechanical test research review / bounded / unknown",
  "route.fallback": { ...DEFAULTS["route.fallback"], mechanical: "opus low", bounded: "opus medium" },
  "route.trust": { opus: "max", sonnet: "max", haiku: "max", fable: "max", "gpt-6-luna": "max", "gemini-4-neon": "high" },
  ...o,
});
const HARNESS = { o: "claude-code", g: "codex", n: "antigravity" };
/** "opus low" -> its cell; the harness by the model's vendor. */
const cell = (text) => {
  const [m, e] = text.split(" ");
  return [m, e, m.startsWith("gpt") ? HARNESS.g : m.startsWith("gemini") ? HARNESS.n : HARNESS.o];
};
const tab = (values) => new Map(Object.entries(values).map(([k, v]) => [cell(k).join(" "), { cell: cell(k), v }]));
/** One source s1 for every kind; z = its logits, usd = $ per task, scores = raw values by source. */
const bench = (z, usd, scores = {}) => ({
  kind_proxy: Object.fromEntries(["mechanical", "bounded", "design"].map((k) => [k, { sources: [{ id: "s1", weight: 1 }], fallback: [] }])),
  tabs: new Map([["s1", tab(z)]]),
  scores: new Map(Object.entries(scores).map(([k, v]) => [k, tab(v)])),
  costs: new Map(Object.entries(usd).map(([k, v]) => [k, { usd: v, basis: "task" }])),
});
const Z = { "opus low": 1, "opus medium": 1, "haiku high": 1, "gpt-6-luna low": 0, "gpt-6-luna high": 1, "gemini-4-neon low": 1 },
  USD = { "opus low": 4, "opus medium": 6, "haiku high": 0.2, "gpt-6-luna low": 0.5, "gpt-6-luna high": 1, "gemini-4-neon low": 0.5 };
const w = (w5, w7) => ({ w5, w7 }),
  FITS = { plans: { max5x: { opus: w(2, 0.2), haiku: w(2, 0.2), sonnet: w(2, 0.2), fable: w(2, 0.2) }, pro: { "gpt-6-luna": w(5, 0.5) }, "Gemini Models": { "gemini-4-neon": w(3, 0.8) } }, tasks: [], ratio: 2 };
const account = (o = {}) => {
  const { used7 = 20, left_h = 84, used5 = 10, ...a } = o;
  return {
    acct: "a1",
    budget: "a1",
    harness: "claude-code",
    platform: "claude",
    plan: "max5x",
    policy: "pace",
    name: "a1",
    t3_provider: null,
    week: { used: used7, meter: null, err: null, left_s: left_h * H, reset: NOW + left_h * H, provider: NOW + left_h * H, fable: null },
    five: { used: used5, meter: null, err: null, reset: NOW + H },
    bank: null,
    r7_24h: null,
    age_min: 1,
    stale: false,
    k: null,
    k_n: 0,
    r5: null,
    now7: null,
    target7: null,
    clamp7: null,
    cap7: null,
    at_reset7: null,
    full_at7: null,
    surplus: false,
    bind5: false,
    ...a,
  };
};
const own = (text, kind, pass, fail = 0) => ({ cell: cell(text), kind, pass, fail });
const run = (o = {}) => {
  const { accounts = [account()], running = new Map(), providers = null, spread = 1.5, ...i } = o,
    input = { kind: "mechanical", cfg: cfgOf(), bench: bench(Z, USD), fits: FITS, ...i },
    table = p.buildTable(input);
  return { table, got: p.pick({ ...input, table, spread, accounts, running, providers }) };
};
const states = (table, model) => Object.fromEntries(table.rows.filter((r) => r.cell[0] === model).map((r) => [r.effort, r.state]));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const zAt = (p0) => Math.log(p0 / (1 - p0)) - Math.log(9),
  wallLogs = (minutes, n, prior) => Array(n).fill(((n + 1) * Math.log(minutes) - Math.log(prior)) / n),
  surplusRun = ({ trust, plan, models, z, usd, own: results = [], walls, acct = {} }) =>
    run({
      cfg: cfgOf({ "route.trust": trust }),
      bench: bench(z, usd),
      fits: { plans: { [plan]: Object.fromEntries(models.map((m) => [m, w(1, 0.2)])) }, tasks: [], ratio: 1 },
      own: results,
      walls,
      accounts: [account({ surplus: true, ...acct })],
    });

test("table: P, $ and % of a row", () => {
  const { table } = run({ own: [own("opus low", "mechanical", 4, 1), own("opus low", "bounded", 9)], done: [{ task: "t", kind: "mechanical", model: "opus", effort: "low" }], fits: { ...FITS, tasks: [{ task: "t", kind: "mechanical", usd: { opus: 27 } }] } });
  const low = table.by_cell.get("opus low claude-code"),
    luna = table.by_cell.get("gpt-6-luna low codex");
  near(low.P, (3 * 0.9 + 4) / 8); // the fallback cell itself: p0 = 0.9
  near(luna.P, 1 / (1 + Math.exp(1) / 9)); // one logit below it
  near(low.usd, 8 ** 0.75 * 27 ** 0.25); // benchmark 4 x ratio 2, as three own tasks
  assert.deepEqual([low.usd_src, luna.usd_src, low.own_results, low.model_own_results], ["both 1", "bench", 5, 5]);
  near(low.costs.max5x.pct7d, low.usd * 0.2);
  assert.deepEqual(low.costs.pro, { usd: low.usd, usd_src: "both 1", pct5h: null, pct7d: null, band7: null, benchmark_usd: 4, own_n: 1 });
});

test("states: the lowest passing effort opens, a failed one hands over upwards, a rung needs the one below", () => {
  const closed = "not open: effort not opened";
  assert.deepEqual(states(run().table, "opus"), { low: "open", medium: closed, high: closed, xhigh: closed, max: closed });
  assert.deepEqual(states(run({ own: [own("opus low", "mechanical", 0, 5)] }).table, "opus"), { low: "not open: below route.bar", medium: "open", high: closed, xhigh: closed, max: closed });
  const bounded = (n) => states(run({ kind: "bounded", own: [own("opus low", "test", n)] }).table, "opus").low;
  assert.deepEqual([bounded(4), bounded(5)], ["not open: climb not met", "open"]);
  assert.equal(states(run({ kind: "design", cfg: cfgOf({ "route.fallback": { design: "opus low" } }) }).table, "opus").low, "not open: kind has no rung");
  assert.deepEqual(
    Object.keys(states(run().table, "gemini-4-neon")),
    ["high", "low", "medium"].sort((a, b) => ["low", "medium", "high"].indexOf(a) - ["low", "medium", "high"].indexOf(b)),
  ); // up to its cap
  const offer = { ids: { opus: ["claude-opus-5-5"], mythos: ["claude-mythos-5-2"], luna: ["gpt-7-luna"] }, listed: ["claude-code", "codex"] },
    { table } = run({ offer, cfg: cfgOf({ "route.trust": { opus: "off", "gpt-6-luna": "max" } }) });
  assert.deepEqual([states(table, "opus").low, states(table, "claude-mythos-5-2").low, states(table, "gpt-6-luna")], ["not open: off", "not trusted", {}]);
  const trial = (t) => states(run({ trials: { haiku: t } }).table, "haiku").high;
  assert.deepEqual(
    [trial({ state: "ended" }), trial({ parts: ["review", "mechanical:low"] }), trial({ parts: ["mechanical:high"], closed_parts: ["mechanical:high"] }), trial({ parts: ["mechanical"] })],
    ["not open: trial ended", "not open: trial on review, mechanical:low only", "not open: trial part mechanical:high closed", "not open: not evaluated"],
  );
});

test("pick: most room, free policies first, the fallback without an open cell", () => {
  const { got } = run();
  assert.deepEqual([got.pick.cell, got.fallback_used], [cell("haiku high"), false]); // 0.4 $ against 8 $
  near(got.pick.room, (80 - 0.4 * 0.2) / 50);
  const accounts = [account(), account({ acct: "a2", used7: 60, policy: "burn" }), account({ acct: "a3", policy: "stop" }), account({ acct: "a4", used5: 99.9 })];
  assert.deepEqual(
    run({ accounts }).got.accounts.map((r) => [r.acct, r.closed]),
    [
      ["a2", ""],
      ["a1", ""],
      ["a3", "stop"],
      ["a4", "5h"],
    ],
  );
  const none = cfgOf({ "route.bar": 0.99 }),
    fell = run({ cfg: none }).got,
    codex = run({ cfg: none, accounts: [account({ harness: "codex", platform: "codex", plan: "pro" })] }).got;
  assert.deepEqual([fell.pick.cell, fell.pick.replaces, fell.fallback_used, fell.accounts[0].closed], [cell("opus low"), null, true, "no open cell"]);
  assert.deepEqual([codex.pick.cell, codex.pick.replaces], [cell("gpt-6-luna low"), "opus low claude-code"]);
  const capped = run({
    cfg: cfgOf({ "route.bar": 0.99, "route.fallback": { mechanical: "opus xhigh" }, "route.trust": { opus: "max", "gpt-6-luna": "medium" } }),
    accounts: [account({ harness: "codex", platform: "codex", plan: "pro" })],
  }).got;
  assert.deepEqual([capped.pick.cell, capped.pick.replaces], [cell("gpt-6-luna medium"), "opus xhigh claude-code"]);
  const blocked = run({
    cfg: cfgOf({ "route.bar": 0.99, "route.fallback": { mechanical: "opus high" }, "route.trust": { opus: "max", "gpt-6-luna": "max" } }),
    trials: { "gpt-6-luna": { parts: ["mechanical:low", "mechanical:high", "mechanical:xhigh"], closed_parts: ["mechanical:high"] } },
    accounts: [account({ harness: "codex", platform: "codex", plan: "pro" })],
  }).got;
  assert.deepEqual(blocked.pick.cell, cell("gpt-6-luna low"));
  assert.equal(run({ accounts: [account({ policy: "stop" })] }).got.pick, null);
});

test("pick: quota left over takes the fastest timed cell; without readings the cheapest", () => {
  const walls = { prior: 30, own: new Map([[p.wallKey(cell("opus low"), "mechanical"), Array(3).fill(Math.log(5))]]) };
  const { pick, surplus } = run({ walls, accounts: [account({ surplus: true })] }).got;
  assert.deepEqual([pick.cell, surplus.basis, surplus.cheapest_cell], [cell("opus low"), "wall", cell("haiku high")]);
  near(pick.wall_min, 30 ** 0.25 * 5 ** 0.75);
  const left = (o, w = walls) => {
      const { got } = run({ walls: w, accounts: [account({ surplus: true, ...o })] });
      return [got.pick.cell.join(" "), got.surplus?.basis];
    },
    cheap = "haiku high claude-code";
  assert.deepEqual(left({ used5: 80 }), [cheap, "prior"]); // opus low would end at 80 + 8 x 2 x 1.5 = 104 % of the 5 h window
  assert.deepEqual(left({ bind5: true }), [cheap, undefined]);
  assert.deepEqual(left({}, { prior: 30, own: new Map() }), [cheap, "prior"]); // equal times: the cheapest
  const dark = run({ accounts: [] }).got;
  assert.deepEqual([dark.quota_unknown, dark.pick.cell, dark.pick.name, dark.accounts.map((r) => r.harness).sort()], [true, cell("haiku high"), "claude-code quota unknown", ["antigravity", "claude-code", "codex"]]);
});

test("surplus: the cheapest estimate that survives measured dominance competes with measured time", () => {
  const models = ["gpt-6.1-terra", "gpt-6.2-sol", "gpt-6-luna"],
    efforts = ["low", "medium", "high", "xhigh", "max"],
    z = { "opus low": 0 };
  for (const model of models) for (const effort of efforts) z[`${model} ${effort}`] = zAt(0.7);
  Object.assign(z, {
    "gpt-6.1-terra max": zAt(0.9),
    "gpt-6.2-sol high": zAt(14 / 15),
    "gpt-6.2-sol max": zAt(14 / 15),
    "gpt-6-luna max": zAt(0.91),
  });
  const walls = {
    prior: 45,
    own: new Map([
      [p.wallKey(cell("gpt-6.2-sol high"), "mechanical"), wallLogs(60, 1, 45)],
      [p.wallKey(cell("gpt-6.2-sol max"), "mechanical"), wallLogs(57, 1, 45)],
      [p.wallKey(cell("gpt-6-luna max"), "mechanical"), wallLogs(96, 24, 45)],
    ]),
  };
  const { got } = surplusRun({
    trust: { "gpt-6.1-terra": "max", "gpt-6.2-sol": "max", "gpt-6-luna": "max" },
    plan: "pro",
    models,
    z,
    usd: { "gpt-6.1-terra max": 5.1, "gpt-6.2-sol high": 4.04, "gpt-6.2-sol max": 5.35, "gpt-6-luna max": 1.12 },
    own: [own("gpt-6.2-sol high", "mechanical", 1), own("gpt-6.2-sol max", "mechanical", 1)],
    walls,
    acct: { harness: "codex", platform: "codex", plan: "pro" },
  });
  // Terra .90 is dominated by measured Luna .91 at $1.12 vs $5.10; Sol high/max reach (3 x 14/15 + 1) / 4 = .95.
  // Sol high's $4.04 beats max's $5.35 among estimates; its 60 min then beats Luna's measured 96.
  assert.deepEqual([got.pick.cell, got.pick.wall_n, got.surplus.basis], [cell("gpt-6.2-sol high"), 1, "prior"]);
  near(got.pick.wall_min, 60);
});

test("surplus: a dominated estimate cannot beat a slower measured cell", () => {
  const walls = { prior: 20, own: new Map([[p.wallKey(cell("opus low"), "mechanical"), wallLogs(60, p.OWN_MIN_N, 20)]]) };
  const { got } = surplusRun({
    trust: { opus: "low", haiku: "high" },
    plan: "max5x",
    models: ["opus", "haiku"],
    z: { "opus low": zAt(0.9), "haiku high": zAt(0.9) },
    usd: { "opus low": 1, "haiku high": 2 },
    own: [own("opus low", "mechanical", p.OWN_MIN_N)],
    walls,
  });
  // Both pass at .90 before own data; measured Opus reaches .95, and $1 < $2 despite 60 > 20 min.
  assert.deepEqual([got.pick.cell, got.pick.wall_n, got.surplus.basis], [cell("opus low"), p.OWN_MIN_N, "wall"]);
  near(got.pick.wall_min, 60);
});

test("surplus: a non-dominated estimate can beat a slower measured cell", () => {
  const walls = { prior: 20, own: new Map([[p.wallKey(cell("opus low"), "mechanical"), wallLogs(60, p.OWN_MIN_N, 20)]]) };
  const { got } = surplusRun({
    trust: { opus: "low", haiku: "high" },
    plan: "max5x",
    models: ["opus", "haiku"],
    z: { "opus low": zAt(0.9), "haiku high": zAt(0.95) },
    usd: { "opus low": 1, "haiku high": 2 },
    walls,
  });
  // Estimated Haiku passes at .95 vs measured Opus at .90, so it survives despite costing more; 20 < 60 min.
  assert.deepEqual([got.pick.cell, got.pick.wall_n, got.surplus.basis], [cell("haiku high"), 0, "prior"]);
  near(got.pick.wall_min, 20);
});

test("surplus: two measured cells are still decided by time", () => {
  const walls = {
    prior: 30,
    own: new Map([
      [p.wallKey(cell("opus low"), "mechanical"), wallLogs(10, p.OWN_MIN_N, 30)],
      [p.wallKey(cell("haiku high"), "mechanical"), wallLogs(20, p.OWN_MIN_N, 30)],
    ]),
  };
  const { got } = surplusRun({
    trust: { opus: "low", haiku: "high" },
    plan: "max5x",
    models: ["opus", "haiku"],
    z: { "opus low": zAt(0.9), "haiku high": zAt(0.9) },
    usd: { "opus low": 2, "haiku high": 1 },
    walls,
  });
  // Both have OWN_MIN_N readings; the $2 cell at 10 min wins over the cheaper $1 cell at 20 min.
  assert.deepEqual([got.pick.cell, got.pick.wall_n, got.surplus.basis], [cell("opus low"), p.OWN_MIN_N, "wall"]);
  near(got.pick.wall_min, 10);
});

test("TRY: a cheaper cell that a shared source scores no lower", () => {
  const scores = { "epoch-eci": { "opus low": 150, "haiku low": 150.04, "gpt-6-luna low": 149 } },
    i = { cfg: cfgOf({ "route.trust": { opus: "max" } }), offer: { ids: { opus: ["claude-opus-5-5"], haiku: ["claude-haiku-5-5"], luna: ["gpt-6-luna"] }, listed: ["claude-code", "codex"] }, bench: bench(Z, { ...USD, "haiku low": 1 }, scores) };
  assert.equal(run(i).got.try.line, "TRY haiku low claude-code instead of opus low claude-code: eci 150 vs 150, 0.40 vs 1.60 %7d, own results 0 vs 0 (not trusted: ask the manager)");
  assert.equal(run({ ...i, bench: bench(Z, { ...USD, "haiku low": 3.3 }, scores) }).got.try, null); // 82 % of the cost
  assert.match(run({ ...i, bench: bench(Z, USD, scores) }).got.try.line, /eci 150 vs 150, cost unknown,/); // unpriced: strictly higher
});

test("TRY: equal savings, the higher score first", () => {
  const scores = { "epoch-eci": { "opus low": 150, "haiku low": 151, "gpt-6-luna low": 152 } },
    plans = { max5x: { ...FITS.plans.max5x, "gpt-6-luna": w(2, 0.2) } };
  assert.deepEqual(
    run({ cfg: cfgOf({ "route.trust": { opus: "max" } }), offer: { ids: { opus: ["claude-opus-5-5"], haiku: ["claude-haiku-5-5"], luna: ["gpt-6-luna"] }, listed: ["claude-code", "codex"] }, fits: { ...FITS, plans }, bench: bench(Z, { "opus low": 4, "haiku low": 1, "gpt-6-luna low": 1 }, scores) }).got.try.cell,
    cell("gpt-6-luna low"),
  );
});

test("prior: the weights are shared among the sources that have the model", () => {
  const sources = [
      { id: "a", weight: 0.5 },
      { id: "b", weight: 0.5 },
    ],
    b = {
      ...bench({}, {}),
      kind_proxy: { bounded: { sources, fallback: [] } },
      tabs: new Map([
        ["a", tab({ "opus max": 0.4, "haiku max": -0.4 })],
        ["b", tab({ "opus max": 0 })],
      ]),
    };
  assert.deepEqual(
    [p.prior(b, "bounded", cell("opus max")), p.prior(b, "bounded", cell("haiku max"))],
    [
      { z: 0.2, from: "a+b" },
      { z: -0.4, from: "a" },
    ],
  );
});

test("config text that names no cell or ladder is refused", () => {
  assert.deepEqual(p.parseFallback("claude-opus-5-5 high@codex"), ["opus", "high", "codex"]);
  for (const bad of ["opus", "opus high@vim", "mistral high"]) assert.throws(() => p.parseFallback(bad), /route\.fallback/);
  for (const bad of ["", "test / ", "test test", "test / nap"]) assert.throws(() => p.ladderOf(bad), /route\.ladder/);
});

test("offer: a family its listed platform does not offer gets no row and no pick", () => {
  const offer = { ids: { opus: ["claude-opus-5-5"], luna: ["gpt-7-luna"] }, listed: ["claude-code", "codex"] },
    fits = { ...FITS, plans: { ...FITS.plans, pro: { "gpt-6.2-sol": w(1, 0.2) } } };
  const { table, got } = run({
    offer,
    cfg: cfgOf({ "route.trust": { opus: "max", "gpt-6.2-sol": "max" } }),
    bench: bench({ ...Z, "gpt-6.2-sol low": 1 }, { ...USD, "gpt-6.2-sol low": 0.01 }),
    fits,
    accounts: [account({ acct: "cx", harness: "codex", platform: "codex", plan: "pro" })],
  });
  assert.deepEqual(
    table.rows.filter((r) => r.cell[0] === "gpt-6.2-sol"),
    [],
  );
  assert.equal(got.pick, null);
});

test("offered: absent from a listed platform -> not offered; absent from an unlisted one, or no offer -> offered; a listed family -> its newest id only", () => {
  const listed = { ids: { opus: ["claude-opus-5-5"], luna: ["gpt-7-luna"] }, listed: ["claude-code", "codex"] };
  assert.deepEqual([p.offered("gpt-6.2-sol", listed), p.offered("gpt-7-luna", listed), p.offered("gpt-6-luna", listed)], [false, true, false]);
  const unlisted = { ids: { opus: ["claude-opus-5-5"] }, listed: ["claude-code"] };
  assert.deepEqual([p.offered("gpt-6.2-sol", unlisted), p.offered("gemini-4-neon", unlisted), p.offered("gpt-6.2-sol", null)], [true, true, true]);
});

test("offer levels: only the efforts the account lists become cells; a model with none gets none", () => {
  const offer = { ids: { grok: ["grok-4.7"], composer: ["composer-2.5"] }, listed: ["grok"], levels: { "grok-4.7": ["medium"], "composer-2.5": [] } };
  const { table } = run({ offer, cfg: cfgOf({ "route.trust": { "grok-4.7": "max", "composer-2.5": "max" } }) });
  assert.deepEqual(
    table.rows.filter((r) => r.harness === "grok").map((r) => [r.cell[0], r.effort]),
    [["grok-4.7", "medium"]],
  );
});

test("offer: cached grok models without T3 uses medium; T3 cursor cache wins over it", () =>
  withHome((h) => {
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CODEX_HOME: process.env.CODEX_HOME };
    Object.assign(process.env, { HOME: h.home, USERPROFILE: h.home, CODEX_HOME: path.join(h.home, ".codex") });
    try {
      h.write(".agent-pm-kit/routing/grok-models.json", { fetched: 1_800_000_000, models: ["grok-4.7", "grok-4.6", "composer-2.5", "grok-4.5"] });
      const { offer: cachedOffer } = discover();
      assert.deepEqual(cachedOffer.ids, { grok: ["grok-4.7", "grok-4.6", "grok-4.5"], composer: ["composer-2.5"] });
      assert.deepEqual(cachedOffer.listed, ["grok"]);
      assert.deepEqual([cachedOffer.levels["grok-4.7"], cachedOffer.levels["composer-2.5"]], [["medium"], ["medium"]]);
      const { table: cachedTable } = run({ offer: cachedOffer, cfg: cfgOf({ "route.trust": { "grok-4.7": "max", "composer-2.5": "max" } }) });
      assert.deepEqual(
        cachedTable.rows.filter((r) => r.harness === "grok").map((r) => [r.cell[0], r.effort]),
        [
          ["composer-2.5", "medium"],
          ["grok-4.7", "medium"],
        ],
      );

      // T3 cursor.json cache wins over grok-models.json for both ids and effort levels
      fs.mkdirSync(path.join(h.home, ".t3", "caches"), { recursive: true });
      fs.writeFileSync(
        path.join(h.home, ".t3", "caches", "cursor.json"),
        JSON.stringify({
          models: [
            { slug: "grok-4.7", capabilities: { optionDescriptors: [{ id: "reasoning_effort", options: [{ id: "low" }, { id: "high" }] }] } },
            { slug: "composer-2.5", capabilities: { optionDescriptors: [] } },
          ],
        }),
      );
      const { offer: t3Offer } = discover();
      assert.deepEqual(t3Offer.ids, { grok: ["grok-4.7"], composer: ["composer-2.5"] });
      assert.deepEqual([t3Offer.levels["grok-4.7"], t3Offer.levels["composer-2.5"]], [["low", "high"], []]);
    } finally {
      for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  }));

// ---- random cases

const EFFORTS = ["low", "medium", "high", "xhigh", "max"],
  MODELS = ["opus", "sonnet", "haiku", "fable", "gpt-6-luna", "gpt-6.2-sol", "gemini-4-neon"],
  KIND_LIST = ["mechanical", "bounded", "unknown", "design", "review"];
/** One random case, as plain data. The fixture belongs to this generator with seed 5: another draw here needs new decisions. */
function randomCase(r) {
  const u = (a, b) => a + ((b - a) * r.randrange(2 ** 31)) / 2 ** 31,
    chance = (n) => r.randrange(n) === 0,
    one = (v) => v[r.randrange(v.length)],
    some = (v, n) => v.filter(() => !chance(n)),
    cells = MODELS.flatMap((m) => EFFORTS.map((e) => cell(`${m} ${e}`)));
  const table = (lo, hi) => some(cells, 2).map(([m, e, h]) => [[m, e, chance(3) ? "any" : h], u(lo, hi)]),
    list = (ids) => ids.map((id) => ({ id, weight: 1 / ids.length })),
    used = () => (chance(12) ? 100 : u(0, 60));
  const proxy = Object.fromEntries(some(KIND_LIST, 5).map((k) => [k, { sources: list(chance(3) ? ["epoch-eci", "arena-search"] : ["epoch-eci"]), fallback: list(["benchlm-terminal-bench-4-1"]) }])),
    tabs = { "epoch-eci": table(-1, 1), "arena-search": table(-1, 1), "benchlm-terminal-bench-4-1": table(-1, 1) };
  if (chance(6)) tabs["epoch-eci"] = [];
  const own = some(cells, 1.2 + r.randrange(3))
    .filter(() => chance(4))
    .flatMap((c) =>
      some(KIND_LIST, 2).map((kind) => {
        const n = 1 + r.randrange(6),
          pass = r.randrange(n + 1) * (chance(3) ? 6 / 7 : 1);
        return { cell: c, kind, pass, fail: n - pass };
      }),
    );
  const accounts = [
    ["a1", "claude-code", "max5x"],
    ["a2", "claude-code", "max5x"],
    ["a3", "claude-code", "none"],
    ["cx", "codex", "pro"],
    ["Gemini Models", "antigravity", "Gemini Models"],
  ].filter(() => !chance(3) && !chance(4));
  const done = Array.from({ length: 6 }, (_, i) => ({ task: `t${i}`, kind: one(KIND_LIST), model: one(MODELS), effort: one(EFFORTS) }));
  return {
    kind: one(KIND_LIST),
    proxy,
    tabs,
    scores: { "epoch-eci": table(140, 170), "arena-search": table(900, 12_000), "other-board": table(0, 0.001) },
    own,
    done,
    trials: Object.fromEntries(
      some(MODELS, 2)
        .filter(() => chance(3))
        .map((m) => [m, one([{ state: "ended" }, { state: "running" }, { state: "running", parts: ["bounded", "review:low"], closed_parts: ["review:low"] }, { skip_try: true }])]),
    ),
    cfg: cfgOf({
      "route.bar": one([0.5, 0.5, 0.82, 0.95]),
      "route.climb_n": r.randrange(6),
      "route.ladder": one(["mechanical test research review / bounded / unknown", "review / mechanical bounded"]),
      "route.trust": Object.fromEntries(some(MODELS, 5).map((m) => [m, chance(8) ? "off" : one(EFFORTS)])),
      "route.fallback": Object.fromEntries(KIND_LIST.map((k) => [k, `${one(MODELS)} ${one(EFFORTS)}`])),
    }),
    costs: chance(8)
      ? []
      : some(cells, 2).map(([m, e]) => [
          [m, e],
          [chance(5) ? 1 : u(0.1, 20), one(["task", "arena"])],
        ]),
    // listed [] = no platform list, so no family is dropped: the decisions of this fixture stand
    offer: chance(3) ? null : { ids: { opus: ["claude-opus-5-5"], luna: [chance(2) ? "gpt-6-luna" : "gpt-7-luna"], mythos: ["claude-mythos-5-2"] }, listed: [] },
    fits: {
      plans: chance(8) ? {} : { max5x: Object.fromEntries(MODELS.slice(0, 4).map((m) => [m, { w5: u(0.1, 1.5), w7: chance(6) ? null : u(0.02, 0.5), ...(chance(2) && { w7_band: [0.01, 0.6] }) }])), pro: { "gpt-6-luna": w(2, 0.3), "gpt-6.2-sol": w(1, 0.2) }, "Gemini Models": { "gemini-4-neon": w(3, 0.8) } },
      tasks: done.map((d) => ({ task: d.task, kind: d.kind, usd: { [d.model]: chance(6) ? 0 : u(0.2, 20) } })),
      ratio: chance(6) ? null : u(0.5, 3),
    },
    wall: chance(4) ? null : 20,
    walls: some(cells, 2).map((c) => [c, one(KIND_LIST), Array.from({ length: 1 + r.randrange(4) }, () => u(0, 4))]),
    providers: chance(4) ? ["codex", "antigravity"] : null,
    accounts: accounts
      .map(([acct, harness, plan]) => ({
        acct,
        budget: acct,
        name: acct,
        t3_provider: null,
        harness,
        plan,
        policy: one(["pace", "pace", "pace", "burn", "unlimited", "stop"]),
        used7: used(),
        used5: used(),
        reset7: NOW + u(1, 160) * H,
        reset5: NOW + H,
        scoped7: chance(2) ? null : used(),
        stale: chance(9),
        age_min: 12,
        cap7: chance(2) ? null : u(1, 60),
        surplus: !chance(3),
        bind5: chance(4),
        pace_added7: chance(2) ? null : 3,
      }))
      .map((a) => ({ ...a, surplus: a.surplus && a.policy === "pace" && !a.stale })), // as buildAccounts sets it
    running: Object.fromEntries(accounts.filter(() => chance(2)).map(([a]) => [a, [u(0, 5), u(0, 15), u(0, 3)]])),
  };
}
const toMap = (rows) => new Map(rows.map(([c, v]) => [c.join(" "), { cell: c, v }])),
  maps = (o) => new Map(Object.entries(o).map(([k, v]) => [k, toMap(v)]));
function mine(c) {
  const input = { ...c, bench: { kind_proxy: c.proxy, tabs: maps(c.tabs), scores: maps(c.scores), costs: new Map(c.costs.map(([k, [usd, basis]]) => [k.join(" "), { usd, basis }])) }, walls: { prior: c.wall, own: new Map(c.walls.map(([k, kind, v]) => [p.wallKey(k, kind), v])) } },
    table = p.buildTable(input);
  const accounts = c.accounts.map((a) => account({ ...a, left_h: (a.reset7 - NOW) / H, platform: "claude" })).map((a, i) => ({ ...a, week: { ...a.week, fable: c.accounts[i].scoped7 } }));
  return [table.rows, [...table.by_cell.values()].filter((r) => !r.visible), p.pick({ ...input, table, spread: 1.5, accounts, running: new Map(Object.entries(c.running).map(([k, [run7, run5, fable]]) => [k, { run7, run5, fable }])) })];
}
const at = (c) => c?.join(" ") ?? null,
  num = (v) => v ?? null;
/** A result in the fixture's shape; the first 20 cases also hold their table. */
const summary = ([rows, hidden, r], i) => ({
  pick: r.pick && [at(r.pick.cell), r.pick.acct],
  replaces: Boolean(r.pick?.replaces),
  fallback_used: r.fallback_used,
  quota_unknown: r.quota_unknown,
  surplus: r.surplus?.basis ?? null,
  try: r.try && [at(r.try.cell), num(r.try.saving)],
  accounts: r.accounts.map((a) => [at(a.cell), a.acct, num(a.room), num(a.usd), num(a.c7), num(a.closed)]),
  ...(i < 20 && { rows: [...rows, ...hidden].map((x) => [at(x.cell), num(x.P), num(x.usd), x.state]) }),
});
function same(got, want, where) {
  if (typeof got === "number" && typeof want === "number") return assert.ok(Math.abs(got - want) <= REL * Math.max(1, Math.abs(want)), `${where}: ${got} vs ${want}`);
  if (got === null || want === null || typeof got !== "object") return assert.equal(got, want, where);
  assert.deepEqual(Object.keys(got), Object.keys(want), where);
  for (const k of Object.keys(got)) same(got[k], want[k], `${where}.${k}`);
}
test("150 random cases: pick, fallback, TRY, account lines and tables", () => {
  const r = new Random(5),
    results = Array.from({ length: 150 }, () => mine(randomCase(r))),
    want = JSON.parse(fs.readFileSync(new URL("fixtures/pick.json", import.meta.url), "utf8")),
    count = (f) => want.filter(f).length;
  assert.equal(want.length, results.length);
  results.forEach((got, i) => same(summary(got, i), want[i], `case ${i}`));
  const reached = {
    pick: count((x) => x.pick && !x.fallback_used),
    fallback: count((x) => x.fallback_used && !x.quota_unknown),
    replaced: count((x) => x.replaces),
    none: count((x) => !x.pick),
    dark: count((x) => x.quota_unknown),
    surplus: count((x) => x.surplus),
    tried: count((x) => x.try),
    fable: count((x) => x.accounts.some(([c]) => c?.startsWith("fable"))),
  };
  assert.deepEqual(
    Object.entries(reached).filter(([, n]) => n < 5),
    [],
    JSON.stringify(reached),
  );
});
