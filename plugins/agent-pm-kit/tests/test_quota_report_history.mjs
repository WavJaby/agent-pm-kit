// SPDX-License-Identifier: MIT
// History data files (history.js + conv-recent.js + conv/YYYY-MM.js) verified against raw records (sums per account, model, day, conversation), plus file, privacy and S9 rules.
// All fixtures are synthetic (no real account, project or conversation names).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { antigravityPrices } from "../lib/platform/antigravity-usage.ts";
import { CODEX_FREE, CODEX_PRICE } from "../lib/platform/codex-usage.ts";
import { REFILL_NOISE_PCT, fit } from "../lib/quota/lib.ts";
import { PRICE } from "../lib/quota/parse.ts";
import { POOL_DEFAULTS, estimate, faultOf, loadRun, poolOf, spendGroups, termsOf } from "../lib/quota/pool.ts";
import { BY_HOUR_MIN_DAYS, buildConvFiles, buildHistoryData, ledgersFromRoutingLog, localDay, todTrend, writeHistoryFiles } from "../lib/quota/report/history-data.ts";
import { buildRuns, readConvMonths, readDataGen, windowUnstarted, writeLiveData } from "../lib/quota/report/live-data.ts";
import { conversationsOf } from "../lib/quota/report/page/app/convs.ts";
import { pastOf, spendOf, total } from "../lib/quota/report/page/app/past.ts";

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
const TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "history-home-"));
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
    cRecs.push({ t: t0 + 600, fam: "opus", path: sessFile, tokens: [inp, out, cr, 10_000, 0], usd: opusUsd, quotaUsd: opusUsd, acct });
    if (sonnetUsd > 0) {
      cRecs.push({ t: t0 + 1200, fam: "sonnet", path: sessFile, tokens: [80_000, 20_000, 100_000, 0, 0], usd: sonnetUsd, quotaUsd: sonnetUsd, acct });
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
    xRecs.push({ t: t0 + 600, fam: "gpt-5.4", path: xFile, tokens: [100_000, 50_000, 50_000, 0, 0], usd: 5.0, quotaUsd: 5.0, acct: "codex" });
    if (i === 2) {
      // Unpriced model in this interval -> splitPriced excludes it!
      xRecs.push({ t: t0 + 900, fam: "unpriced-codex-model", path: xFile, tokens: [500_000, 100_000, 0, 0, 0], usd: null, quotaUsd: null, acct: "codex" });
    }
    if (i === 4 && FREE_MODEL) {
      xRecs.push({ t: t0 + 900, fam: FREE_MODEL, path: xFile, tokens: [300_000, 50_000, 0, 0, 0], usd: 0, quotaUsd: 0, acct: "codex" });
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
    aRecs.push({ t: t0 + 600, fam: "gemini-3.1-pro-high", path: aFile, tokens: [200_000, 50_000, 100_000, 0, 0], usd: 4.5, quotaUsd: 4.5, acct: "Gemini Models" });
    if (i === 1) {
      aRecs.push({ t: t0 + 900, fam: "unpriced-agy-model", path: aFile, tokens: [400_000, 100_000, 0, 0, 0], usd: null, quotaUsd: null, acct: "Claude / GPT" });
    }
  }
  aRows.sort((a, b) => a.t - b.t);
  aRecs.sort((a, b) => a.t - b.t);

  const pools = [
    poolOf({ platform: "claude", plan: "max5x", since: cRows[0].t, rows: cRows, recs: cRecs, sessions: cSessions }, POOL_DEFAULTS),
    poolOf({ platform: "codex", plan: "codex", since: xRows[0].t, rows: xRows, recs: xRecs, sessions: xSessions }, POOL_DEFAULTS),
    poolOf({ platform: "antigravity", plan: "antigravity", since: aRows[0].t, rows: aRows, recs: aRecs, sessions: aSessions }, POOL_DEFAULTS),
  ];

  return { now, midnight, pol, pools };
}

test("history & conversations: frozen synthetic multi-platform inputs match raw records to 1e-6 (edge cases: cross-midnight, limit change, unpriced intervals)", () => {
  const { now, midnight, pol, pools } = makeSyntheticPools();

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

      // by_hour against todTrend
      const unflagged = [];
      for (const [acct, series] of pool.hours[qKey].series) {
        const flagged = pool.hours[qKey].flagged.get(acct) ?? {};
        for (const h of series) if (!flagged[h.t]) unflagged.push({ t: h.t, usd: h.usdNow, du: h.du });
      }
      const oldTod = todTrend(unflagged);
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

    // Quota runs against buildRuns on each account's rows
    for (const [qKey, field] of [
      ["5h", "five"],
      ["7d", "week"],
    ]) {
      const accts = [...new Set(pool.rows.map((r) => r.acct).filter(Boolean))];
      for (const id of accts) {
        const acct = history.accounts.find((a) => a.platform === pool.platform && a.id === id);
        assert.ok(acct, `account ${id} in history`);
        assert.deepEqual(
          acct[field],
          buildRuns(
            pool.rows.filter((r) => r.acct === id),
            qKey,
          ),
          `${pool.platform} ${id} ${qKey} runs`,
        );
      }
    }
  }

  // 3. Sums per account, model, and day directly against raw pool.recs
  const today = localDay(now);
  for (const pool of pools) {
    // Raw sums by (account, day, model) for days < today, and overall by model
    const rawByAcctDayModel = new Map();
    const rawByModel = new Map();
    const addRaw = (map, key, usd, mtok) => {
      const cur = map.get(key) ?? { usd: 0, paid: false, mtok: 0 };
      if (usd !== null) {
        cur.paid = true;
        cur.usd += usd;
      }
      cur.mtok += mtok;
      map.set(key, cur);
    };
    for (const r of pool.recs) {
      const mtok = r.tokens.reduce((s, n) => s + n, 0) / 1e6;
      addRaw(rawByModel, r.fam, r.usd, mtok);
      const day = localDay(r.t);
      if (day < today) addRaw(rawByAcctDayModel, `${r.acct ?? ""}\0${day}\0${r.fam}`, r.usd, mtok);
    }

    const histByAcctDayModel = new Map();
    const histPlusTodayByModel = new Map();
    for (const a of history.accounts.filter((x) => x.platform === pool.platform)) {
      for (const d of a.days) {
        assert.ok(d.day < today, `history day ${d.day} must be before today ${today}`);
        for (const m of d.models) {
          addRaw(histByAcctDayModel, `${a.id}\0${d.day}\0${m.model}`, m.usd, m.mtok);
          addRaw(histPlusTodayByModel, m.model, m.usd, m.mtok);
        }
      }
    }
    for (const r of pool.recs.filter((x) => x.t >= midnight)) {
      addRaw(histPlusTodayByModel, r.fam, r.usd, r.tokens.reduce((s, n) => s + n, 0) / 1e6);
    }

    assert.equal(histByAcctDayModel.size, rawByAcctDayModel.size, `${pool.platform} (acct, day, model) count`);
    for (const [k, raw] of rawByAcctDayModel) {
      const got = histByAcctDayModel.get(k);
      assert.ok(got, `${pool.platform} missing ${k}`);
      near(got.paid ? got.usd : null, raw.paid ? raw.usd : null, `${pool.platform} ${k} usd`);
      near(got.mtok, raw.mtok, `${pool.platform} ${k} mtok`);
    }
    assert.equal(histPlusTodayByModel.size, rawByModel.size, `${pool.platform} model count`);
    for (const [model, raw] of rawByModel) {
      const got = histPlusTodayByModel.get(model);
      assert.ok(got, `${pool.platform} model ${model}`);
      near(got.paid ? got.usd : null, raw.paid ? raw.usd : null, `${pool.platform} ${model} total usd`);
      near(got.mtok, raw.mtok, `${pool.platform} ${model} total mtok`);
    }
  }

  // 4. Conversations against raw records: join conv-recent.js + conv/YYYY-MM.js via page's conversationsOf()
  assert.ok(conv.months.length >= 2, `multi-month conversations (got ${conv.months.map((m) => m.month)})`);
  assert.ok(
    conv.months.some((m) => m.month === today.slice(0, 7)),
    "running month included in conv/YYYY-MM.js",
  );
  const rawConvs = new Map();
  for (const pool of pools) {
    for (const r of pool.recs) {
      const s = pool.sessions.get(r.path);
      const id = s.id ?? r.path;
      const key = `${pool.platform}\0${id}`;
      const cur = rawConvs.get(key) ?? { pool, recs: [] };
      cur.recs.push(r);
      rawConvs.set(key, cur);
    }
  }
  const joinedConvs = conversationsOf(conv.recent, conv.months, { from: history.since, to: today });
  assert.equal(joinedConvs.length, rawConvs.size, "joined conversation count matches raw sessions");
  let rescaled = 0;
  for (const jc of joinedConvs) {
    assert.ok([...jc.title].length <= 80, `title <= 80 chars: ${jc.title}`);
    const raw = rawConvs.get(`${jc.platform}\0${jc.id}`);
    assert.ok(raw, `found raw conv for ${jc.id}`);
    const rawUsd = raw.recs.reduce((s, r) => s + (r.usd ?? 0), 0);
    const rawMtok = raw.recs.reduce((s, r) => s + r.tokens.reduce((a, b) => a + b, 0), 0) / 1e6;
    near(jc.spend.usd, rawUsd, `conv ${jc.id} usd`);
    near(jc.spend.mtok, rawMtok, `conv ${jc.id} mtok`);
    // Per-owner 5h and 7d shares: each response at the limits of its time, the weights being those of the limits now
    const byAcct = new Map();
    for (const r of raw.recs) {
      const a = String(r.acct ?? "");
      const list = byAcct.get(a) ?? [];
      list.push(r);
      byAcct.set(a, list);
    }
    for (const [qKey, field] of [
      ["5h", "share_five"],
      ["7d", "share_week"],
    ]) {
      for (const [acct, recs] of byAcct) {
        const levels = raw.pool.levels.get(acct) ?? [{ from: -Infinity, factor: 1 }];
        const parts = levels.map(({ from, factor }, i) => {
          const until = levels[i + 1]?.from ?? Infinity;
          const mine = recs.filter((r) => r.t >= from && r.t < until);
          return { n: mine.length, ratio: factor / levels.at(-1).factor, value: estimate(raw.pool.ctx, qKey, termsOf(mine)).value };
        });
        const held = parts.filter((p) => p.n);
        if (held.some((p) => p.value > 0 && Math.abs(p.ratio - 1) > 0.2)) rescaled++;
        const want = held.some((p) => p.value === null) ? null : held.reduce((s, p) => s + p.value * p.ratio, 0);
        const acctDays = jc.days.filter((d) => d.account === acct);
        const allKnown = acctDays.every((d) => d[field] !== null);
        const sumShare = allKnown ? acctDays.reduce((s, d) => s + d[field], 0) : null;
        near(sumShare, want, `conv ${jc.id} ${acct} ${qKey} share`);
      }
    }
  }

  assert.ok(rescaled > 0, "a conversation before the limit change is counted at the limits of its time");

  // 5. Delegated task_usd: dominant model only
  const opusWeight = claudePlan.five.weights.find((w) => w.model === "opus");
  assert.ok(opusWeight.task_usd !== null && opusWeight.task_usd > 0, "delegated task_usd computed for dominant model");

  // 6. Privacy: no emails anywhere, no titles in history.js
  const historyJson = JSON.stringify(history);
  assert.ok(!historyJson.includes("@example.com"), "email alias neutralized in history.js");
  assert.ok(!historyJson.includes("Synthetic conversation title"), "no conversation titles in history.js");
  assert.ok(!historyJson.includes("Prompt for "), "no prompts in history.js");

  // 7. Prices & machines
  assert.equal(history.prices.length, Object.keys(PRICE).length + 5 /* versions with a price of their own */ + Object.keys(CODEX_PRICE).length + Object.keys(antigravityPrices(now)).length);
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
  const oldPools = await loadRun(POOL_DEFAULTS);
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

test("A.1 buildRuns: unstarted windows skipped, noise drops <= 7 kept, drops > 7 split, shared with fable7", () => {
  const t0 = 1_780_000_000,
    reset7 = t0 + 7 * DAY,
    startedReset7 = t0 + 5 * DAY;

  // (a) Unstarted window: used 0 with reset = t + 7d (within RESET_JITTER_S) is skipped.
  const unstartedRows = [
    { t: t0, acct: "a1", used7: 0, reset: reset7, used5: 0, reset5: t0 + 5 * H },
    { t: t0 + 300, acct: "a1", used7: 0, reset: reset7 + 300, used5: 0, reset5: t0 + 300 + 5 * H - 10 },
  ];
  assert.equal(windowUnstarted(t0, 0, reset7, "7d"), true);
  assert.equal(windowUnstarted(t0, 0, startedReset7, "7d"), false);
  assert.deepEqual(buildRuns(unstartedRows, "7d"), [], "buildRuns skips unstarted 7d readings");
  assert.deepEqual(buildRuns(unstartedRows, "5h"), [], "buildRuns skips unstarted 5h readings");

  // (b) Noise drop <= 7 pts with reset unmoved stays in one run; drop > 7 pts splits.
  const dropRows = [
    { t: t0, acct: "a1", used7: 40, reset: startedReset7, fable7: 20 },
    { t: t0 + 60, acct: "a1", used7: 33, reset: startedReset7, fable7: 13 }, // drop = 7 (noise, stays)
    { t: t0 + 120, acct: "a1", used7: 45, reset: startedReset7, fable7: 25 },
    { t: t0 + 180, acct: "a1", used7: 37, reset: startedReset7, fable7: 17 }, // drop = 8 > REFILL_NOISE_PCT (splits)
    { t: t0 + 240, acct: "a1", used7: 42, reset: startedReset7 + 7 * DAY, fable7: 22 }, // reset moved (splits)
  ];
  assert.equal(REFILL_NOISE_PCT, 7);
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
        { t: t0 + 60, fam: "opus", path: "/syn/pm-a.jsonl", tokens: [100_000, 50_000, 0, 0, 0], usd: 2.0, quotaUsd: 2.0, acct: "activeacct01" },
        { t: t0 + 120, fam: "opus", path: "/syn/pm-b.jsonl", tokens: [100_000, 50_000, 0, 0, 0], usd: 2.0, quotaUsd: 2.0, acct: "activeacct01" },
      ],
      sessions: new Map([
        ["/syn/pm-a.jsonl", { project: "p1", machine: "local", child: false, parent: null, title: "PM A", prompt: "PM A", first: "PM A", delegated: false, scope: "main", id: "pm-sess-a", acct: "activeacct01", task: null, phase: null, task_kind: null }],
        ["/syn/pm-b.jsonl", { project: "p2", machine: "local", child: false, parent: null, title: "PM B", prompt: "PM B", first: "PM B", delegated: false, scope: "main", id: "pm-sess-b", acct: "activeacct01", task: null, phase: null, task_kind: null }],
      ]),
    },
    POOL_DEFAULTS,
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

test("report price table and token_types unit prices before and after 2027-01-12T00:00Z", () => {
  const cacheDate = 1_799_712_000; // 2027-01-12T00:00:00Z
  const { pol, pools } = makeSyntheticPools();
  const byModel = (hist) => Object.fromEntries(hist.prices.map((p) => [p.model, p]));

  const before = byModel(buildHistoryData(pools, cacheDate - 1, { pol, ledger: null }));
  assert.deepEqual(before["gemini-4-neon"], { model: "gemini-4-neon", input: 3, output: 15, cache_read: 0.15, cache_write_5m: null, cache_write_1h: null });
  assert.deepEqual(before["gemini-4-hydrogen"], { model: "gemini-4-hydrogen", input: 1.5, output: 7.5, cache_read: 0.075, cache_write_5m: null, cache_write_1h: null });
  assert.deepEqual(before["gemini-3.8-flash"], { model: "gemini-3.8-flash", input: 1.5, output: 7.5, cache_read: 0.15, cache_write_5m: null, cache_write_1h: null });

  const after = byModel(buildHistoryData(pools, cacheDate, { pol, ledger: null }));
  assert.deepEqual(after["gemini-4-neon"], { model: "gemini-4-neon", input: 3, output: 15, cache_read: 0.15, cache_write_5m: 3.75, cache_write_1h: null });
  assert.deepEqual(after["gemini-4-hydrogen"], { model: "gemini-4-hydrogen", input: 1.5, output: 7.5, cache_read: 0.075, cache_write_5m: 1.875, cache_write_1h: null });
  assert.deepEqual(after["gemini-3.8-flash"], { model: "gemini-3.8-flash", input: 1.5, output: 7.5, cache_read: 0.15, cache_write_5m: null, cache_write_1h: null });

  // unitPrices via buildTokenTypes: cache_write_5m expected column present at cacheDate, absent before
  const t0 = cacheDate - 10 * DAY;
  const rows = [],
    recs = [],
    sessions = new Map();
  const file = "/syn/agy/cw-pool.db";
  sessions.set(file, { project: "p", machine: "local", child: false, parent: null, title: "t", prompt: "t", first: "t", delegated: false, scope: "main", id: "cw-1", acct: "Gemini Models", task: null, phase: null, task_kind: null });
  for (let i = 0; i < 24; i++) {
    const start = t0 + i * 3 * H,
      end = start + 3600;
    const outM = 0.2 * (1 + (i % 3)),
      cwM = 0.4 * (1 + (i % 4));
    const usd = outM * 15 + cwM * 3.75; // $/MTok: output 15, cache_write_5m 3.75
    const du5 = Math.round(usd * 2.0); // exact integer: 2.0 %/$ -> expected cache_write_5m = 2.0 * 3.75 = 7.5
    rows.push({ t: start, platform: "antigravity", acct: "Gemini Models", used5: 10, reset5: start + 5 * H, used7: 10, reset: t0 + 7 * DAY });
    rows.push({ t: end, platform: "antigravity", acct: "Gemini Models", used5: 10 + du5, reset5: start + 5 * H, used7: 10, reset: t0 + 7 * DAY });
    recs.push({ t: start + 600, fam: "gemini-4-neon", path: file, tokens: [0, outM * 1e6, 0, cwM * 1e6, 0], usd, quotaUsd: usd, acct: "Gemini Models" });
  }
  const cwPool = poolOf({ platform: "antigravity", plan: "antigravity", since: rows[0].t, rows, recs, sessions }, POOL_DEFAULTS);
  const histBefore = buildHistoryData([cwPool], cacheDate - 1, { pol: {}, ledger: null });
  const histAfter = buildHistoryData([cwPool], cacheDate, { pol: {}, ledger: null });
  const typesBefore = histBefore.plans[0].token_types.types.map((x) => x.type);
  const cwAfter = histAfter.plans[0].token_types.types.find((x) => x.type === "cache_write_5m");
  assert.equal(typesBefore.includes("cache_write_5m"), false);
  assert.ok(cwAfter, "cache_write_5m present in token_types from 2027-01-12");
  near(cwAfter.expected, 7.5, "expected = 2.0 %/$ * 3.75 $/MTok");
});
