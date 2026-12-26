// SPDX-License-Identifier: MIT
// Numerical parity gate between the old report path (poolOf/loadRun + viewOf + pageData) and the new data files (live.js + history.js + conv-recent.js + conv/YYYY-MM.js), plus file and privacy rules.
// All fixtures are synthetic (no real account, project or conversation names).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { CODEX_FREE, CODEX_PRICE } from "../lib/platform/codex-usage.ts";
import { antigravityPrices } from "../lib/platform/antigravity-usage.ts";
import { PRICE } from "../lib/quota/parse.ts";
import { fit } from "../lib/quota/lib.ts";
import { POOL_DEFAULTS, faultOf, loadRun, modelSpend, poolOf, spendGroups } from "../lib/quota/pool.ts";
import { conversations, lineData, pageData, tabsOf, todData, viewOf } from "../lib/quota/report/data.ts";
import { BY_HOUR_MIN_DAYS, buildConvFiles, buildHistoryData, ledgersFromRoutingLog, localDay, writeHistoryFiles } from "../lib/quota/report/history-data.ts";
import { RUN_DROP_PCT, buildRuns, readConvMonths, readDataGen, windowUnstarted, writeLiveData } from "../lib/quota/report/live-data.ts";
import { conversationsOf } from "../lib/quota/report/page/app/convs.ts";
import { pastOf, spendOf, total } from "../lib/quota/report/page/app/past.ts";
import { textsOf } from "../lib/quota/report/text.ts";

const TOL = 1e-6;
const H = 3600;
const DAY = 86400;
const FREE_MODEL = Object.keys(CODEX_FREE)[0];

const near = (actual, expected, label) => {
  if (expected === null || actual === null) {
    assert.equal(actual, expected, `${label}: null mismatch (got ${actual}, want ${expected})`);
    return;
  }
  assert.ok(Math.abs(actual - expected) <= TOL, `${label}: got ${actual}, want ${expected} (diff ${Math.abs(actual - expected)})`);
};

function parseDataScript(file) {
  const text = fs.readFileSync(file, "utf8");
  assert.ok(!text.includes("</"), `${file}: unescaped </ in classic script`);
  let gotKind = null,
    gotPayload = null;
  const fn = new Function("window", text);
  fn({
    __quotaData(kind, payload) {
      gotKind = kind;
      gotPayload = payload;
    },
  });
  return { kind: gotKind, payload: gotPayload };
}

const tmpDirs = [];
const SAVED_ENV = { ...process.env };
const TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "parity-home-"));
tmpDirs.push(TEST_HOME);
for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTIGRAVITY_HOME"]) delete process.env[k];
Object.assign(process.env, { HOME: TEST_HOME, USERPROFILE: TEST_HOME });
after(() => {
  for (const [k, v] of Object.entries(SAVED_ENV)) process.env[k] = v;
  for (const k of Object.keys(process.env)) if (!(k in SAVED_ENV)) delete process.env[k];
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
});

/** Frozen synthetic multi-platform dataset with:
 *  - cross-midnight 5 h and 7 d windows
 *  - mid-history limit change on Claude (factor 1 -> 2 across 46 intervals)
 *  - unpriced interval on Codex (splitPriced exclusion) + free model on Codex
 *  - Antigravity with two quota groups (one priced, one unpriced)
 *  - conversations spanning two calendar months, > 6 days old and recent, > 80 char title, delegated sessions */
function makeSyntheticPools() {
  // Choose a fixed local midday on the 10th of a month so -12 days crosses into the previous month.
  const now = Math.floor(new Date(2026, 5, 10, 14, 30, 0).getTime() / 1000);
  const midnight = Math.floor(new Date(2026, 5, 10, 0, 0, 0).getTime() / 1000);
  const pol = {
    acct00000001: { plan: "max5x", policy: "pace" },
    acct00000002: { plan: "max5x", policy: "pace" },
    codex: { plan: "plus", policy: "pace" },
  };

  // ---- Claude pool: 46 x 30-min intervals over 12 days, limit halves after interval 22 (factor 1 -> 2), plus cross-midnight window ending today
  const cRows = [],
    cRecs = [],
    cSessions = new Map();
  const longTitle = `${"Synthetic conversation title with extra words ".repeat(3)}</script>`;
  const addClaudeSession = (id, scope, project, title) => {
    const file = `/syn/claude/${project}/${id}.jsonl`;
    if (!cSessions.has(file)) {
      cSessions.set(file, { project, machine: "local", child: scope === "subagent", parent: null, title, prompt: `Prompt for ${id}`, first: `First for ${id}`, delegated: scope === "delegated", scope, id, acct: "acct00000001", task: scope === "delegated" ? `task-${id}` : null, phase: null, task_kind: null });
    }
    return file;
  };

  const cBase = midnight - 12 * DAY + 2 * H; // 2026-05-29 02:00 local (previous month!)
  const used7ByAcct = new Map();
  for (let i = 0; i < 46; i++) {
    const dayIdx = Math.floor(i / 4),
      slotInDay = i % 4;
    // Place intervals on regular clock hours across multiple days, including 23:00 -> 01:00 cross-midnight on day 11 -> 12
    const t0 = i === 44 ? midnight - H : i === 45 ? midnight + H : cBase + dayIdx * DAY + slotInDay * 2 * H;
    const t1 = t0 + 3600; // 1 h interval (also feeds clock-hour series!)
    const acct = i % 5 === 0 ? "acct00000002" : "acct00000001";
    const factor = i < 23 ? 1 : 2; // limit halved mid-history -> %/$ doubles
    const reset5 = t0 + 5 * H;
    const weekIdx = Math.floor(dayIdx / 7);
    const reset7 = cBase + (weekIdx + 1) * 7 * DAY;
    const opusUsd = 4 + (i % 3) * 1.5;
    const sonnetUsd = i % 2 === 0 ? 2.5 : 0;
    const du5 = Math.round((opusUsd * 2.0 + sonnetUsd * 1.0) * factor);
    const du7 = Math.max(1, Math.round(du5 / 12));
    const u5Start = 5;
    const u5End = Math.min(95, u5Start + du5);
    const wkKey = `${acct}:${weekIdx}`;
    const u7Start = used7ByAcct.get(wkKey) ?? 2;
    const u7End = Math.min(98, u7Start + du7);
    used7ByAcct.set(wkKey, u7End);
    cRows.push({ t: t0, acct, used5: u5Start, reset5, used7: u7Start, reset: reset7, scoped: { Fable: 4 }, fable7: 2 });
    cRows.push({ t: t1, acct, used5: u5End, reset5, used7: u7End, reset: reset7, scoped: { Fable: 6 }, fable7: 3 });

    const sessIdx = Math.floor(i / 2);
    const scope = sessIdx % 3 === 1 ? "delegated" : sessIdx % 3 === 2 ? "subagent" : "main";
    const sessFile = addClaudeSession(`c-sess-${sessIdx}`, scope, "proj-alpha", i === 0 ? longTitle : `Claude session ${sessIdx}`);
    // Vary token mix across intervals so token_types fit is exercised
    const inp = 100_000 + (i % 5) * 40_000,
      out = 50_000 + (i % 3) * 30_000,
      cr = 200_000 + (i % 7) * 50_000;
    cRecs.push({ t: t0 + 600, fam: "opus", path: sessFile, tokens: [inp, out, cr, 10_000, 0], usd: opusUsd, acct });
    if (sonnetUsd > 0) {
      cRecs.push({ t: t0 + 1200, fam: "sonnet", path: sessFile, tokens: [80_000, 20_000, 100_000, 0, 0], usd: sonnetUsd, acct });
    }
  }
  cRows.sort((a, b) => a.t - b.t);
  cRecs.sort((a, b) => a.t - b.t);

  // ---- Codex pool: priced model + free model + unpriced interval (splitPriced exclusion) + cross-midnight
  const xRows = [],
    xRecs = [],
    xSessions = new Map();
  const xFile = "/syn/codex/rollout-1.jsonl";
  xSessions.set(xFile, { project: "proj-beta", machine: "local", child: false, parent: null, title: "Codex work", prompt: "Codex prompt", first: "Codex prompt", delegated: false, scope: "main", id: "x-sess-1", acct: "codex", task: null, phase: null, task_kind: null });
  const xBase = midnight - 3 * DAY + 10 * H;
  for (let i = 0; i < 8; i++) {
    const t0 = i === 7 ? midnight - 1800 : xBase + i * 3 * H; // i=7 crosses midnight!
    const t1 = t0 + 3600;
    const reset5 = t0 + 5 * H,
      reset7 = xBase + 7 * DAY;
    xRows.push({ t: t0, platform: "codex", acct: "codex", used5: 10, reset5, used7: 5 + i * 2, reset: reset7 });
    xRows.push({ t: t1, platform: "codex", acct: "codex", used5: 25, reset5, used7: 7 + i * 2, reset: reset7 });
    xRecs.push({ t: t0 + 600, fam: "gpt-5.4", path: xFile, tokens: [100_000, 50_000, 50_000, 0, 0], usd: 5.0, acct: "codex" });
    if (i === 2) {
      // Unpriced model in this interval -> splitPriced excludes it!
      xRecs.push({ t: t0 + 900, fam: "unpriced-codex-model", path: xFile, tokens: [500_000, 100_000, 0, 0, 0], usd: null, acct: "codex" });
    }
    if (i === 4 && FREE_MODEL) {
      xRecs.push({ t: t0 + 900, fam: FREE_MODEL, path: xFile, tokens: [300_000, 50_000, 0, 0, 0], usd: 0, acct: "codex" });
    }
  }
  xRows.sort((a, b) => a.t - b.t);
  xRecs.sort((a, b) => a.t - b.t);

  // ---- Antigravity pool: two quota groups, priced + unpriced model, cross-midnight
  const aRows = [],
    aRecs = [],
    aSessions = new Map();
  const aFile = "/syn/agy/conv-1.db";
  aSessions.set(aFile, { project: "proj-gamma", machine: "local", child: false, parent: null, title: "Antigravity task", prompt: "Agy prompt", first: "Agy prompt", delegated: true, scope: "delegated", id: "a-sess-1", acct: "Gemini Models", task: "task-agy", phase: null, task_kind: null });
  const aBase = midnight - 2 * DAY + 8 * H;
  for (let i = 0; i < 6; i++) {
    const t0 = i === 5 ? midnight - 1800 : aBase + i * 3 * H;
    const t1 = t0 + 3600;
    const reset5 = t0 + 5 * H,
      reset7 = aBase + 7 * DAY;
    aRows.push({ t: t0, platform: "antigravity", acct: "Gemini Models", used5: 10, reset5, used7: 10 + i, reset: reset7 });
    aRows.push({ t: t1, platform: "antigravity", acct: "Gemini Models", used5: 20, reset5, used7: 12 + i, reset: reset7 });
    aRecs.push({ t: t0 + 600, fam: "gemini-3.1-pro-high", path: aFile, tokens: [200_000, 50_000, 100_000, 0, 0], usd: 4.5, acct: "Gemini Models" });
    if (i === 1) {
      aRecs.push({ t: t0 + 900, fam: "unpriced-agy-model", path: aFile, tokens: [400_000, 100_000, 0, 0, 0], usd: null, acct: "Claude / GPT" });
    }
  }
  aRows.sort((a, b) => a.t - b.t);
  aRecs.sort((a, b) => a.t - b.t);

  const pools = [
    poolOf({ platform: "claude", plan: "max5x", since: cRows[0].t, rows: cRows, recs: cRecs, sessions: cSessions, unread: null }, POOL_DEFAULTS, pol, now),
    poolOf({ platform: "codex", plan: "codex", since: xRows[0].t, rows: xRows, recs: xRecs, sessions: xSessions, unread: null }, POOL_DEFAULTS, pol, now),
    poolOf({ platform: "antigravity", plan: "antigravity", since: aRows[0].t, rows: aRows, recs: aRecs, sessions: aSessions, unread: null }, POOL_DEFAULTS, pol, now),
  ];

  return { now, midnight, pol, pools };
}

test("parity: frozen synthetic multi-platform inputs match old path to 1e-6 (edge cases: cross-midnight, limit change, unpriced intervals)", () => {
  const { now, midnight, pol, pools } = makeSyntheticPools();
  const en = textsOf("en");

  // Old path: viewOf + tabsOf + pageData
  const views = pools.map((p) => viewOf(en, p, now));
  const tabs = tabsOf(en, views, pol);
  const oldPage = pageData(en, tabs, now);
  assert.ok(Object.keys(oldPage.pools).length === 3, "old path has all 3 pools");

  // New path: buildHistoryData + buildConvFiles
  const aliasOf = (id) => (id === "acct00000001" ? "main-alias" : id === "acct00000002" ? "leak@example.com" : null);
  const history = buildHistoryData(pools, now, { pol, ledger: null, aliasOf });
  const conv = buildConvFiles(pools, now, history.gen);

  // 1. Edge cases actually triggered
  const claudePlan = history.plans.find((p) => p.platform === "claude");
  assert.ok(claudePlan, "claude plan present");
  assert.ok(claudePlan.levels.length >= 2, `limit change detected (got ${claudePlan.levels.length} levels)`);
  const codexPlan = history.plans.find((p) => p.platform === "codex");
  assert.ok(
    codexPlan.five.fit.excluded.some((e) => e.why === "unpriced"),
    "unpriced interval excluded in codex",
  );
  assert.ok(
    codexPlan.five.weights.some((w) => w.model === "unpriced-codex-model" && w.pct_per_usd === null && w.unusable === "unpriced"),
    "unpriced model marked unusable",
  );

  // 2. PlanAnalysis parity against old Pool
  for (const pool of pools) {
    const plan = history.plans.find((p) => p.platform === pool.platform);
    assert.ok(plan, `plan for ${pool.platform}`);

    // Levels parity
    const oldLevels = [...pool.levels.values()].find((l) => l.length > 1) ?? [...pool.levels.values()][0] ?? [];
    assert.equal(plan.levels.length, oldLevels.length, `${pool.platform} levels count`);
    for (let i = 0; i < oldLevels.length; i++) {
      assert.equal(plan.levels[i].from, oldLevels[i].from === -Infinity ? null : Math.trunc(oldLevels[i].from));
      near(plan.levels[i].factor, oldLevels[i].factor, `${pool.platform} level[${i}].factor`);
      assert.equal(plan.levels[i].samples, oldLevels[i].n, `${pool.platform} level[${i}].samples`);
    }

    // Weights, free, fit, hours, by_hour parity for 5h and 7d
    for (const [qKey, field] of [
      ["5h", "five"],
      ["7d", "week"],
    ]) {
      const qa = plan[field];
      const oldFit = pool.fits[qKey];
      assert.equal(qa.fit.intervals, oldFit.fit.n, `${pool.platform} ${qKey} fit.intervals`);
      near(qa.fit.rms_pct, oldFit.fit.rms, `${pool.platform} ${qKey} fit.rms_pct`);

      for (const w of qa.weights) {
        assert.equal(w.needed, pool.ctx.min, `${pool.platform} ${qKey} ${w.model} needed`);
        if (pool.ctx.kinds[w.model] === "unpriced") {
          assert.equal(w.pct_per_usd, null);
          assert.equal(w.unusable, "unpriced");
          continue;
        }
        assert.equal(w.samples, oldFit.samples[w.model] ?? 0, `${pool.platform} ${qKey} ${w.model} samples`);
        const raw = oldFit.fit.res[w.model];
        if (!raw) {
          assert.equal(w.pct_per_usd, null);
          assert.equal(w.unusable, "few");
        } else {
          const fault = faultOf(raw);
          if (fault) {
            assert.equal(w.pct_per_usd, null);
            assert.equal(w.unusable, fault);
          } else {
            assert.equal(w.unusable, null);
            near(w.pct_per_usd.value, raw[0], `${pool.platform} ${qKey} ${w.model} w`);
            near(w.pct_per_usd.lo, raw[1], `${pool.platform} ${qKey} ${w.model} lo`);
            near(w.pct_per_usd.hi, raw[2], `${pool.platform} ${qKey} ${w.model} hi`);
          }
        }
      }

      // Free model check parity
      for (const f of qa.free) {
        const oldFree = pool.free[qKey];
        assert.equal(f.samples, oldFree?.n ?? 0);
        assert.equal(f.needed, pool.ctx.min);
        if (oldFree?.w && (oldFree.rule === "keep" || !faultOf(oldFree.w))) {
          near(f.per_mtok.value, oldFree.w[0], `${pool.platform} ${qKey} free w`);
          near(f.per_mtok.lo, oldFree.w[1], `${pool.platform} ${qKey} free lo`);
          near(f.per_mtok.hi, oldFree.w[2], `${pool.platform} ${qKey} free hi`);
        }
      }

      // Clock hours parity
      const oldHoursCount = [...pool.hours[qKey].series.values()].reduce((s, v) => s + v.length, 0);
      assert.equal(qa.hours.length, oldHoursCount, `${pool.platform} ${qKey} hours count`);

      // by_hour parity against todData
      const unflagged = [];
      for (const [acct, series] of pool.hours[qKey].series) {
        const flagged = pool.hours[qKey].flagged.get(acct) ?? {};
        for (const h of series) if (!flagged[h.t]) unflagged.push({ t: h.t, usd: h.usdNow, du: h.du });
      }
      const oldTod = todData(unflagged, {}).trend.local;
      for (const bh of qa.by_hour) {
        assert.equal(bh.needed, BY_HOUR_MIN_DAYS);
        if (bh.days < BY_HOUR_MIN_DAYS || !oldTod) {
          assert.equal(bh.usd_per_pct, null);
        } else {
          const idx = bh.hour * 4 + 2;
          if (oldTod[1][idx] == null || oldTod[2][idx] == null || oldTod[3][idx] == null) {
            assert.equal(bh.usd_per_pct, null);
          } else {
            near(bh.usd_per_pct.value, oldTod[1][idx], `${pool.platform} ${qKey} by_hour[${bh.hour}].value`);
            near(bh.usd_per_pct.lo, oldTod[2][idx], `${pool.platform} ${qKey} by_hour[${bh.hour}].lo`);
            near(bh.usd_per_pct.hi, oldTod[3][idx], `${pool.platform} ${qKey} by_hour[${bh.hour}].hi`);
          }
        }
      }
    }

    // Kinds parity
    const oldScopes = spendGroups(pool.recs, (r) => pool.sessions.get(r.path).scope);
    assert.equal(plan.kinds.length, oldScopes.size, `${pool.platform} kinds count`);
    for (const k of plan.kinds) {
      const g = oldScopes.get(k.kind);
      near(k.usd, g.usd, `${pool.platform} kind ${k.kind} usd`);
      near(k.mtok, g.tok / 1e6, `${pool.platform} kind ${k.kind} mtok`);
    }

    // Token types parity
    if (pool.ctx.ref) {
      assert.equal(plan.token_types.model, pool.ctx.ref);
      assert.equal(plan.token_types.samples, pool.tokens[pool.ctx.ref]?.n ?? 0);
      assert.equal(plan.token_types.needed, pool.ctx.min);
      if (plan.token_types.samples < plan.token_types.needed) {
        assert.equal(plan.token_types.identified, false);
        assert.deepEqual(plan.token_types.types, []);
      } else {
        const oldTok = fit(pool.tokens[pool.ctx.ref].ivs, { minDollars: 0.05 });
        for (const t of plan.token_types.types) {
          const w = oldTok.res[t.type];
          near(t.pct_per_mtok.value, w[0], `${pool.platform} tok ${t.type} w`);
          near(t.pct_per_mtok.lo, w[1], `${pool.platform} tok ${t.type} lo`);
          near(t.pct_per_mtok.hi, w[2], `${pool.platform} tok ${t.type} hi`);
        }
      }
    }

    // Quota runs parity against lineData (whole-second truncation on timestamps)
    for (const [qKey, field] of [
      ["5h", "five"],
      ["7d", "week"],
    ]) {
      const oldLine = lineData(en, pool.rows, qKey);
      for (const ser of oldLine.ser) {
        const acct = history.accounts.find((a) => a.platform === pool.platform && a.id === ser.a);
        assert.ok(acct, `account ${ser.a} in history`);
        assert.equal(acct[field].length, ser.win.length, `${pool.platform} ${ser.a} ${qKey} runs count`);
        for (let i = 0; i < ser.win.length; i++) {
          assert.deepEqual(
            acct[field][i].readings,
            ser.win[i].map(([t, u]) => [Math.trunc(t), u]),
            `${pool.platform} ${ser.a} ${qKey} run[${i}]`,
          );
        }
      }
    }
  }

  // 3. Model & owner totals parity (history days < today + today records = full pool totals)
  const today = localDay(now);
  for (const pool of pools) {
    const oldModels = modelSpend(pool.recs, now);
    // Combine history.days (< today) with today's recs (>= midnight)
    const newByModel = new Map();
    const addM = (m, usd, mtok) => {
      const cur = newByModel.get(m) ?? { usd: 0, paid: false, mtok: 0 };
      if (usd !== null) {
        cur.paid = true;
        cur.usd += usd;
      }
      cur.mtok += mtok;
      newByModel.set(m, cur);
    };
    for (const a of history.accounts.filter((x) => x.platform === pool.platform)) {
      for (const d of a.days) {
        assert.ok(d.day < today, `history day ${d.day} must be before today ${today}`);
        for (const m of d.models) addM(m.model, m.usd, m.mtok);
      }
    }
    for (const r of pool.recs.filter((x) => x.t >= midnight)) {
      addM(r.fam, r.usd, r.tokens.reduce((s, n) => s + n, 0) / 1e6);
    }
    assert.equal(newByModel.size, oldModels.length, `${pool.platform} model count`);
    for (const om of oldModels) {
      const nm = newByModel.get(om.model);
      assert.ok(nm, `${pool.platform} model ${om.model}`);
      near(nm.paid ? nm.usd : null, om.usd, `${pool.platform} ${om.model} total usd`);
      near(nm.mtok, om.tok.reduce((s, n) => s + n, 0) / 1e6, `${pool.platform} ${om.model} total mtok`);
    }
  }

  // 4. Conversations parity: join conv-recent.js + conv/YYYY-MM.js via page's conversationsOf() and compare against old conversations(pool)
  assert.ok(conv.months.length >= 2, `multi-month conversations (got ${conv.months.map((m) => m.month)})`);
  assert.ok(
    conv.months.some((m) => m.month === today.slice(0, 7)),
    "running month included in conv/YYYY-MM.js",
  );
  const oldConvs = pools.flatMap((p) => conversations(p));
  const joinedConvs = conversationsOf(conv.recent, conv.months, { from: history.since, to: today });
  assert.equal(joinedConvs.length, oldConvs.length, "joined conversation count matches old path");
  const oldByTitleKey = new Map(oldConvs.map((c) => [`${c.platform}\0${c.name}\0${c.project}`, c]));
  for (const jc of joinedConvs) {
    assert.ok([...jc.title].length <= 80, `title <= 80 chars: ${jc.title}`);
    const oc = oldByTitleKey.get(`${jc.platform}\0${jc.title}\0${jc.project ?? ""}`);
    assert.ok(oc, `found old conv for ${jc.id}`);
    near(jc.spend.usd, oc.usd, `conv ${jc.id} usd`);
    near(jc.spend.mtok, oc.mtok, `conv ${jc.id} mtok`);
    // Per-owner 5h and 7d shares match old OwnerShare
    for (const [qKey, field] of [
      ["5h", "share_five"],
      ["7d", "share_week"],
    ]) {
      for (const os of oc.shares[qKey]) {
        const acctDays = jc.days.filter((d) => d.account === String(os.acct ?? ""));
        const allKnown = acctDays.every((d) => d[field] !== null);
        const sumShare = allKnown ? acctDays.reduce((s, d) => s + d[field], 0) : null;
        near(sumShare, os.value, `conv ${jc.id} ${os.acct} ${qKey} share`);
      }
    }
  }

  // 5. Delegated task_usd: dominant model only
  const opusWeight = claudePlan.five.weights.find((w) => w.model === "opus");
  assert.ok(opusWeight.task_usd !== null && opusWeight.task_usd > 0, "delegated task_usd computed for dominant model");

  // 6. Privacy: no emails anywhere, no titles in history.js
  const historyJson = JSON.stringify(history);
  assert.ok(!historyJson.includes("@example.com"), "email alias neutralized in history.js");
  assert.ok(!historyJson.includes("Synthetic conversation title"), "no conversation titles in history.js");
  assert.ok(!historyJson.includes("Prompt for "), "no prompts in history.js");

  // 7. Prices & machines
  assert.equal(history.prices.length, Object.keys(PRICE).length + Object.keys(CODEX_PRICE).length + Object.keys(antigravityPrices(now)).length);
  assert.equal(history.machines.length, 1);
  assert.equal(history.machines[0].name, null);
});

test("file rules: write order (conv first, history.js last), monotonic gen, unchanged months skipped, gone-source months preserved", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "history-files-"));
  tmpDirs.push(tmp);
  const dataDir = path.join(tmp, "data");
  const { now, pol, pools } = makeSyntheticPools();

  // Seed a stale month file whose sources are gone (2025-01.js)
  const convDir = path.join(dataDir, "conv");
  fs.mkdirSync(convDir, { recursive: true });
  const goneFile = path.join(convDir, "2025-01.js");
  fs.writeFileSync(goneFile, 'window.__quotaData("conv", {"schema":1,"kind":"conv","gen":1738000000,"month":"2025-01","rows":[]});\n');

  const logs = [];
  const r1 = await writeHistoryFiles(now, { dataDir, pools, pol, ledger: null, out: (l) => logs.push(l) });
  assert.ok(r1.writtenMonths.length >= 2);
  assert.deepEqual(r1.keptMonths, ["2025-01"]);
  assert.ok(fs.existsSync(goneFile), "gone-source month file must never be deleted");
  assert.ok(
    logs.some((l) => l.includes("2025-01.js")),
    "gone-source month reported",
  );

  // Verify every file parses as a classic script and has gen on the writing day
  const hist = parseDataScript(r1.historyFile);
  assert.equal(hist.kind, "history");
  assert.equal(localDay(hist.payload.gen), localDay(now));
  const rec = parseDataScript(r1.recentFile);
  assert.equal(rec.kind, "conv-recent");
  assert.equal(rec.payload.gen, hist.payload.gen);

  // Write order: history.js mtime >= conv-recent.js mtime >= month file mtimes
  const histMtime = fs.statSync(r1.historyFile).mtimeMs;
  const recMtime = fs.statSync(r1.recentFile).mtimeMs;
  assert.ok(histMtime >= recMtime, "history.js written after conv-recent.js");
  for (const m of r1.writtenMonths) {
    assert.ok(recMtime >= fs.statSync(path.join(convDir, `${m}.js`)).mtimeMs, `conv/${m}.js written before conv-recent.js`);
  }

  // Second write at the exact same `now`: gen rises, unchanged month files are NOT rewritten
  const monthGensBefore = Object.fromEntries(r1.writtenMonths.map((m) => [m, readDataGen(path.join(convDir, `${m}.js`))]));
  const r2 = await writeHistoryFiles(now, { dataDir, pools, pol, ledger: null });
  assert.equal(r2.history.gen, r1.history.gen + 1, "gen rises monotonically on same-second rewrite");
  assert.deepEqual(r2.writtenMonths, [], "unchanged month files not rewritten");
  assert.deepEqual(r2.unchangedMonths.sort(), [...r1.writtenMonths].sort());
  for (const m of r1.writtenMonths) {
    assert.equal(readDataGen(path.join(convDir, `${m}.js`)), monthGensBefore[m], `unchanged month ${m} kept its gen`);
  }
  assert.deepEqual(
    readConvMonths(dataDir),
    [...r1.writtenMonths, "2025-01"].sort((a, b) => (a < b ? 1 : -1)),
  );
});

test("end-to-end: live.js + history.js joined via pastOf matches loadRun on a synthetic temp home", async () => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "parity-e2e-")));
  tmpDirs.push(home);
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTIGRAVITY_HOME"]) delete process.env[k];
  Object.assign(process.env, { HOME: home, USERPROFILE: home });

  const state = path.join(home, ".agent-pm-kit");
  const projDir = path.join(home, ".claude", "projects", "proj-e2e");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  const now = Math.floor(new Date(2026, 5, 10, 14, 0, 0).getTime() / 1000);
  const midnight = Math.floor(new Date(2026, 5, 10, 0, 0, 0).getTime() / 1000);
  const acct = "aabbccddeeff";
  fs.writeFileSync(path.join(state, "accounts.json"), JSON.stringify({ accounts: { [acct]: { plan: "max5x", policy: "pace" } }, dirs: [] }));
  fs.writeFileSync(path.join(state, "session-acct.jsonl"), `${JSON.stringify({ t: midnight - DAY, session_id: "sess-e2e", acct, cfg: ".claude" })}\n`);

  // Usage log across midnight
  const logFile = path.join(state, "usage-log.jsonl");
  const logLines = [
    { t: midnight - 2 * H, acct, used5: 10, reset5: midnight + 3 * H, used7: 20, reset: midnight + 5 * DAY },
    { t: midnight + 1 * H, acct, used5: 22, reset5: midnight + 3 * H, used7: 24, reset: midnight + 5 * DAY },
    { t: now - 60, acct, used5: 25, reset5: midnight + 3 * H, used7: 25, reset: midnight + 5 * DAY },
  ];
  fs.writeFileSync(logFile, logLines.map((r) => `${JSON.stringify(r)}\n`).join(""));

  // Transcript with one record yesterday and one record today
  const trFile = path.join(projDir, "sess-e2e.jsonl");
  const makeRec = (id, ts, inp, out) =>
    JSON.stringify({
      type: "assistant",
      timestamp: new Date(ts * 1000).toISOString(),
      requestId: id,
      message: { id: `m-${id}`, model: "claude-opus-4-6", usage: { input_tokens: inp, output_tokens: out, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    });
  fs.writeFileSync(trFile, `${makeRec("r1", midnight - H, 100_000, 20_000)}\n${makeRec("r2", midnight + 2 * H, 200_000, 40_000)}\n`);

  const dataDir = path.join(state, "reports", "quota", "data");
  const oldPools = await loadRun(POOL_DEFAULTS, now);
  const { history } = await writeHistoryFiles(now, { dataDir, ledger: null });
  const { data: live } = await writeLiveData(now, { log: logFile, dataDir });

  assert.equal(live.history_gen, history.gen, "live.js picks up history.gen");
  const past = pastOf(history, live);
  const joinedTotal = total(spendOf(past.accounts, [localDay(midnight - H), localDay(now)]));
  const oldTotalUsd = oldPools.flatMap((p) => p.recs).reduce((s, r) => s + (r.usd ?? 0), 0);
  const oldTotalMtok = oldPools.flatMap((p) => p.recs).reduce((s, r) => s + r.tokens.reduce((a, b) => a + b, 0), 0) / 1e6;
  near(joinedTotal.usd, oldTotalUsd, "e2e joined usd");
  near(joinedTotal.mtok, oldTotalMtok, "e2e joined mtok");
});

test("A.1 listed differences from old lineData: unstarted windows skipped, noise drops <= 7 kept, drops > 7 split, shared with fable7", () => {
  const en = textsOf("en");
  const t0 = 1_780_000_000,
    reset7 = t0 + 7 * DAY,
    startedReset7 = t0 + 5 * DAY;

  // (a) Unstarted window: used 0 with reset = t + 7d (within RESET_JITTER_S).
  // Listed difference: old lineData opens a run for it; new buildRuns skips it (0 runs).
  const unstartedRows = [
    { t: t0, acct: "a1", used7: 0, reset: reset7, used5: 0, reset5: t0 + 5 * H },
    { t: t0 + 300, acct: "a1", used7: 0, reset: reset7 + 300, used5: 0, reset5: t0 + 300 + 5 * H - 10 },
  ];
  assert.equal(windowUnstarted(t0, 0, reset7, "7d"), true);
  assert.equal(windowUnstarted(t0, 0, startedReset7, "7d"), false);
  assert.equal(lineData(en, unstartedRows, "7d").ser[0].win.length, 2, "old lineData opens 2 runs on rolling unstarted reset");
  assert.deepEqual(buildRuns(unstartedRows, "7d"), [], "new buildRuns skips unstarted 7d readings");
  assert.deepEqual(buildRuns(unstartedRows, "5h"), [], "new buildRuns skips unstarted 5h readings");

  // (b) Noise drop <= 7 pts with reset unmoved stays in one run; drop > 7 pts splits.
  // Listed difference: old lineData uses refilled (> 1 pt) so a 5-pt drop splits into 2 runs; new buildRuns keeps 1 run.
  const dropRows = [
    { t: t0, acct: "a1", used7: 40, reset: startedReset7, fable7: 20 },
    { t: t0 + 60, acct: "a1", used7: 33, reset: startedReset7, fable7: 13 }, // drop = 7 (noise, stays)
    { t: t0 + 120, acct: "a1", used7: 45, reset: startedReset7, fable7: 25 },
    { t: t0 + 180, acct: "a1", used7: 37, reset: startedReset7, fable7: 17 }, // drop = 8 > RUN_DROP_PCT (splits)
    { t: t0 + 240, acct: "a1", used7: 42, reset: startedReset7 + 7 * DAY, fable7: 22 }, // reset moved (splits)
  ];
  assert.equal(RUN_DROP_PCT, 7);
  assert.equal(lineData(en, dropRows, "7d").ser[0].win.length, 2, "old lineData splits only on reset move, not mid-window refill");
  assert.deepEqual(buildRuns(dropRows, "7d"), [
    {
      reset: startedReset7,
      readings: [
        [t0, 40],
        [t0 + 60, 33],
        [t0 + 120, 45],
      ],
    },
    { reset: startedReset7, readings: [[t0 + 180, 37]] },
    { reset: startedReset7 + 7 * DAY, readings: [[t0 + 240, 42]] },
  ]);
  // Shared function for fable7 gives the exact same split points.
  assert.deepEqual(buildRuns(dropRows, "7d", "fable7"), [
    {
      reset: startedReset7,
      readings: [
        [t0, 20],
        [t0 + 60, 13],
        [t0 + 120, 25],
      ],
    },
    { reset: startedReset7, readings: [[t0 + 180, 17]] },
    { reset: startedReset7 + 7 * DAY, readings: [[t0 + 240, 22]] },
  ]);
});

test("A.2 + A.3 + A.4: token_share in 0..100, empty accounts omitted, dispatches joined across routing-log project ledgers independent of cwd", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "s9-a234-"));
  tmpDirs.push(tmp);
  const now = Math.floor(new Date(2026, 5, 10, 14, 0, 0).getTime() / 1000);
  const t0 = now - 2 * DAY;

  // A.3: one account with only unstarted/null readings and 0 tokens must be omitted; one with tokens kept.
  const emptyPool = poolOf(
    {
      platform: "claude",
      plan: "max5x",
      since: t0,
      rows: [
        { t: t0, acct: "emptyacct000", used7: 0, reset: t0 + 7 * DAY, used5: 0, reset5: t0 + 5 * H },
        { t: t0 + 60, acct: "activeacct01", used7: 15, reset: t0 + 5 * DAY, used5: 10, reset5: t0 + 3 * H },
      ],
      recs: [
        { t: t0 + 60, fam: "opus", path: "/syn/pm-a.jsonl", tokens: [100_000, 50_000, 0, 0, 0], usd: 2.0, acct: "activeacct01" },
        { t: t0 + 120, fam: "opus", path: "/syn/pm-b.jsonl", tokens: [100_000, 50_000, 0, 0, 0], usd: 2.0, acct: "activeacct01" },
      ],
      sessions: new Map([
        ["/syn/pm-a.jsonl", { project: "p1", machine: "local", child: false, parent: null, title: "PM A", prompt: "PM A", first: "PM A", delegated: false, scope: "main", id: "pm-sess-a", acct: "activeacct01", task: null, phase: null, task_kind: null }],
        ["/syn/pm-b.jsonl", { project: "p2", machine: "local", child: false, parent: null, title: "PM B", prompt: "PM B", first: "PM B", delegated: false, scope: "main", id: "pm-sess-b", acct: "activeacct01", task: null, phase: null, task_kind: null }],
      ]),
      unread: null,
    },
    POOL_DEFAULTS,
    { activeacct01: { plan: "max5x" }, emptyacct000: { plan: "max5x" } },
    now,
  );

  // A.4: two project roots with ledgers + one missing project root; one duplicate dispatch id across ledgers.
  const projA = path.join(tmp, "proj-a");
  const projB = path.join(tmp, "proj-b");
  const projMissing = path.join(tmp, "proj-gone");
  fs.mkdirSync(path.join(projA, "docs", ".agent"), { recursive: true });
  fs.mkdirSync(path.join(projB, "docs", ".agent"), { recursive: true });

  const makeDispatch = (id, session, tokI, tokE) => [
    JSON.stringify({ t: "dispatch", id, session, tool: "delegate_task", task: `task-${id}`, role: "implementer", model: "opus", at: t0 + 60 }),
    JSON.stringify({
      t: "report",
      id,
      at: t0 + 600,
      cost: {
        role: "implementer",
        model: "opus",
        platform: "claude",
        total: { n: 2, tok: tokI + tokE, usd: 1.0 },
        stages: {
          I: { n: 1, tok: tokI, usd: 0.3, calls: 1, ctx: [1000, 1000], wall: 10 },
          E: { n: 1, tok: tokE, usd: 0.7, calls: 1, ctx: [1000, 1000], wall: 20 },
          T: null,
          G: null,
          W: null,
        },
        wall_I: 10,
        anoms: [],
        top: [],
        notes: [],
      },
    }),
  ];
  fs.writeFileSync(path.join(projA, "docs", ".agent", ".ledger.jsonl"), `${makeDispatch("d-1", "pm-sess-a", 300, 700).join("\n")}\n`);
  // projB holds d-2 AND a duplicate of d-1 (must be counted once)
  fs.writeFileSync(path.join(projB, "docs", ".agent", ".ledger.jsonl"), `${[...makeDispatch("d-2", "pm-sess-b", 300, 700), ...makeDispatch("d-1", "pm-sess-a", 300, 700)].join("\n")}\n`);

  const routingLog = path.join(tmp, "routing-log.jsonl");
  const cand = { model: "opus", effort: "medium", harness: "claude-code", budget: "activeacct01" };
  fs.writeFileSync(
    routingLog,
    [
      JSON.stringify({ v: 1, type: "pick", t: t0, kind: "bounded", project: projA, pick: cand, P: 0.8, room: 50 }),
      JSON.stringify({ v: 1, type: "pick", t: t0 + 1, kind: "bounded", project: projMissing, pick: cand, P: 0.8, room: 50 }),
      JSON.stringify({ v: 1, type: "pick", t: t0 + 2, kind: "bounded", project: projB, pick: cand, P: 0.8, room: 50 }),
      JSON.stringify({ v: 1, type: "pick", t: t0 + 3, kind: "bounded", project: projA, pick: cand, P: 0.8, room: 50 }),
    ].join("\n") + "\n",
  );

  const ledgers = ledgersFromRoutingLog(routingLog);
  assert.equal(ledgers.length, 2, "two existing ledgers found, missing skipped, duplicate root deduplicated");

  const hist = buildHistoryData([emptyPool], now, { ledger: ledgers });
  assert.deepEqual(
    hist.accounts.map((a) => a.id),
    ["activeacct01"],
    "A.3: empty account without readings or tokens omitted",
  );
  assert.equal(hist.dispatches.count, 2, "A.4: two distinct dispatches joined across both ledgers");
  const stI = hist.dispatches.stages.find((s) => s.stage === "I");
  const stE = hist.dispatches.stages.find((s) => s.stage === "E");
  near(stI.token_share, 30, "A.2: I token_share in 0..100 (30%)");
  near(stE.token_share, 70, "A.2: E token_share in 0..100 (70%)");
});
