// SPDX-License-Identifier: MIT
// lib/routing/route.ts sessionNotices, in process on a temp home with a fake scheduler: a new model once, stale inputs once per stale period, a scheduler that gives no answer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { SHIPPED } from "../lib/routing/bench.ts";
import { sessionNotices } from "../lib/routing/route.ts";
import { discover } from "../lib/routing/offer.ts";
import { HOST } from "../lib/schedule.ts";
import { withHome } from "./harness.mjs";

const NOW = Date.UTC(2027, 0, 15, 12) / 1000,
  DAY = 86400,
  ROUTING = ".agent-pm-kit/routing";
/** body(h) with this process's home on a temp dir; h.notices(host), h.agy(ids, days ago), h.bench(date). */
const withNotices = (body) =>
  withHome((h) => {
    const vars = { XDG_CONFIG_HOME: path.join(h.home, ".config"), HOME: h.home, USERPROFILE: h.home, CODEX_HOME: path.join(h.home, ".codex") },
      old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    h.write(".config/systemd/user/agent-pm-kit-weekly.timer", ""); // Linux asks systemd only about a unit that is there
    try {
      return body({
        ...h,
        notices: (host = never) => sessionNotices(NOW, host),
        agy: (models, days) => h.write(`${ROUTING}/agy-models.json`, { fetched: NOW - days * DAY, models }),
        bench: (fetched) => h.write(`${ROUTING}/benchmarks.local.json`, { v: 1, sources: JSON.parse(fs.readFileSync(SHIPPED, "utf8")).sources.map((s) => ({ ...s, fetched, source_date: fetched })), rows: [] }),
        state: () => JSON.parse(fs.readFileSync(path.join(h.home, ROUTING, "notices.json"), "utf8")),
      });
    } finally {
      for (const [k, v] of Object.entries(old))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });
const never = { run: () => assert.fail("the scheduler was asked"), which: () => null };
/** A scheduler that has the weekly job, or not; counts its calls. */
const scheduler = (installed) => {
  const host = {
    calls: 0,
    which: (n) => n,
    run: () => {
      host.calls++;
      return installed ? { rc: 0, out: '"H","\\weekly","N/A","Ready","x","never","0"\r\n17 4 * * 4 agent-pm-kit-weekly\nstate = waiting\n', err: "" } : { rc: 1, out: "", err: "no such job" };
    },
  };
  return host;
};

test("a new model is named once; the first list is only the baseline", () =>
  withNotices((h) => {
    assert.deepEqual(h.notices(), []);
    h.agy(["gpt-6.2-sol"], 0);
    assert.deepEqual([h.notices(), h.state()], [[], { new_models: [], reminded: null, seen: ["gpt-6.2-sol"] }]);
    h.agy(["gpt-6.2-sol", "gpt-6.3-sol", "gemini-helium"], 0);
    assert.deepEqual(
      h.notices().sort(),
      ["gemini-helium", "gpt-6.3-sol"].map((m) => `new model offered: ${m}; trial with route.mjs trial`),
    );
    assert.deepEqual(h.notices(), []);
  }));

test("inputs stale: one reminder per stale period while the weekly job is not installed; fresh inputs do not ask the scheduler", () =>
  withNotices((h) => {
    const host = scheduler(false);
    h.agy(["gpt-6.2-sol"], 6);
    assert.deepEqual(h.notices(), []);
    h.agy(["gpt-6.2-sol"], 8);
    const [line, ...more] = h.notices(host);
    assert.match(line, /^routing inputs stale \(offered list 2027-01-0[67]\) and the weekly refresh job is not installed\. /); // local date
    assert.match(line, /route\.mjs"? offer --refresh`.*bench_fetch\.mjs"? refresh`.*schedule\.mjs"? install --job weekly`/);
    assert.deepEqual([more, h.notices(host)], [[], []]); // the same period
    h.agy(["gpt-6.2-sol"], 1);
    assert.deepEqual(h.notices(), []);
    h.agy(["gpt-6.2-sol"], 8); // fresh in between: a new period
    assert.deepEqual([h.notices(host).length, host.calls], [1, 3]);
    h.agy(["gpt-6.2-sol"], 0);
    h.bench("2027-01-01");
    assert.match(h.notices(host)[0], /^routing inputs stale \(benchmark download 2027-01-01\) /);
  }));

test("inputs stale: silent while the weekly job is installed", () =>
  withNotices((h) => {
    h.agy(["gpt-6.2-sol"], 30);
    h.bench("2026-11-01");
    const host = scheduler(true);
    assert.deepEqual([h.notices(host), host.calls > 0], [[], true]);
  }));

test("a scheduler that does not answer in time is no answer: nothing is said or recorded, the next start reminds", () =>
  withNotices((h) => {
    const hang = (ms) => HOST.run([process.execPath, "-e", "setInterval(() => {}, 1000)"], ms);
    assert.throws(() => hang(300), { code: "ETIMEDOUT" });
    h.agy(["gpt-6.2-sol"], 8);
    assert.throws(() => h.notices({ ...HOST, run: () => hang(300) }), { code: "ETIMEDOUT" });
    assert.ok(!fs.existsSync(path.join(h.home, ROUTING, "notices.json")));
    assert.equal(h.notices(scheduler(false)).length, 1);
  }));

test("T3's cursor cache: grok and composer ids with their listed effort levels; other vendors and a missing list are left out", () =>
  withHome((h) => {
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CODEX_HOME: process.env.CODEX_HOME };
    Object.assign(process.env, { HOME: h.home, USERPROFILE: h.home, CODEX_HOME: path.join(h.home, ".codex") });
    try {
      assert.ok(!discover().missing.join().includes("grok"));
      const effort = (id) => [{ id, options: [{ id: "medium" }] }],
        model = (slug, optionDescriptors) => ({ slug, capabilities: { optionDescriptors } });
      fs.mkdirSync(path.join(h.home, ".t3", "caches"), { recursive: true });
      fs.writeFileSync(path.join(h.home, ".t3", "caches", "cursor.json"), JSON.stringify({ models: [model("grok-4.5", effort("effort")), model("grok-4.7", effort("reasoning_effort")), model("composer-2.5", [{ id: "fastMode", options: [{ id: "false" }] }]), model("gpt-6.2-sol", effort("effort"))] }));
      const { offer } = discover();
      assert.deepEqual(offer.ids, { grok: ["grok-4.7", "grok-4.5"], composer: ["composer-2.5"] });
      assert.deepEqual(offer.listed, ["grok"]);
      assert.deepEqual([offer.levels["grok-4.7"], offer.levels["grok-4.5"], offer.levels["composer-2.5"]], [["medium"], ["medium"], []]);
    } finally {
      for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  }));
