// SPDX-License-Identifier: MIT
// lib/quota/report/live-data.ts + sample.ts live.js hook: hand-calculated expectations from a small temp state root.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import vm from "node:vm";
import { buildLiveData, formatDataScript, writeLiveData } from "../lib/quota/report/live-data.ts";
import { modelOf } from "../lib/quota/report/page/app/model.ts";
import { LIVE_SKIP_S, sample } from "../lib/quota/sample.ts";
import { AMBIENT } from "./harness.mjs";

const H = 3600,
  DAY = 86400;
const key = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 12);
const ACCT_NORM = key("uuid-norm"),
  ACCT_EXP = key("uuid-exp"),
  ACCT_STOP = key("uuid-stop");

// Fixed local morning (10:00 local) so day_start is unambiguous in every timezone.
const DAY_START = Math.floor(new Date(2026, 11, 20, 0, 0, 0, 0).getTime() / 1000);
const NOW = DAY_START + 10 * H;
const RESET7 = NOW + 3 * DAY;
const RESET5 = NOW + 2 * H;

const iso = (t) => new Date(t * 1000).toISOString();
const claudeTurn = (t, id, model, inputTokens) =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: iso(t),
    requestId: `req-${id}`,
    message: { id, model, usage: { input_tokens: inputTokens, output_tokens: 0 } },
  })}\n`;

const codexRollout = (t, id, model, inputTokens) =>
  `${[
    JSON.stringify({ timestamp: iso(t - 1), type: "session_meta", payload: { id: `sess-${id}`, cwd: "/proj", originator: "codex" } }),
    JSON.stringify({ timestamp: iso(t), type: "turn_context", payload: { turn_id: `t-${id}`, model } }),
    JSON.stringify({
      timestamp: iso(t),
      type: "token_usage_record",
      payload: {
        response_id: `resp-${id}`,
        turn_id: `t-${id}`,
        usage: { input_tokens: inputTokens, cached_input_tokens: 0, output_tokens: 0 },
      },
    }),
  ].join("\n")}\n`;

const SAVED = { ...process.env };
const homes = [];
let home, state, log;

const p = (...rel) => path.join(home, ...rel);
const put = (rel, content, mtime = NOW) => {
  const file = path.resolve(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  fs.utimesSync(file, mtime, mtime);
  return file;
};
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "quota-live-")));
  homes.push(home);
  for (const k of [...AMBIENT, "CODEX_HOME"]) delete process.env[k];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: p(".codex") });
  state = p(".agent-pm-kit");
  log = path.join(state, "usage-log.jsonl");
  fs.mkdirSync(state, { recursive: true });
});

after(() => {
  for (const k of Object.keys(process.env)) if (!(k in SAVED)) delete process.env[k];
  Object.assign(process.env, SAVED);
  for (const h of homes) fs.rmSync(h, { recursive: true, force: true, maxRetries: 5 });
});

function seedFullFixture() {
  // Claude config dirs -> local aliases ("default", "expired", "aaa-stopped")
  put(".claude.json", { oauthAccount: { accountUuid: "uuid-norm" } });
  put(".claude-expired/.claude.json", { oauthAccount: { accountUuid: "uuid-exp" } });
  put(".claude-aaa-stopped/.claude.json", { oauthAccount: { accountUuid: "uuid-stop" } });

  put(".agent-pm-kit/accounts.json", {
    accounts: {
      [ACCT_NORM]: { plan: "max5x", policy: "pace" },
      [ACCT_EXP]: { plan: "pro", policy: "pace" },
      [ACCT_STOP]: { plan: "pro", policy: "stop" },
      codex: { plan: "plus", policy: "pace" },
    },
    dirs: [],
  });

  put(".agent-pm-kit/routing/fits.json", {
    written: NOW - 3600,
    plans: {
      max5x: { opus: { w5: 1, w7: 0.5 }, sonnet: { w5: 0.5, w7: 0.25 } },
      "codex-plus": { "gpt-6.2-astra": { w5: 2, w7: 0.5 } },
    },
    level: {},
    k75: { max5x: { value: 0.5, lo: 0.4, hi: 0.6, n: 10 } },
    tasks: [],
    ratio: null,
    spread: 1.5,
  });

  // Session -> account map
  put(".agent-pm-kit/session-acct.jsonl", jsonl([{ t: DAY_START - 3 * H, session_id: "s-norm", acct: ACCT_NORM, cfg: ".claude" }]));

  // Usage log covering all required cases
  const rows = [
    // Normal account: pre-refill run inside 7 d (flat reading at -40 h collapses in step line)
    { t: NOW - 48 * H, acct: ACCT_NORM, used7: 10, reset: RESET7, used5: 10, reset5: NOW - 45 * H },
    { t: NOW - 40 * H, acct: ACCT_NORM, used7: 10, reset: RESET7, used5: 10, reset5: NOW - 45 * H },
    { t: NOW - 36 * H, acct: ACCT_NORM, used7: 50, reset: RESET7, used5: 50, reset5: NOW - 33 * H },
    { t: NOW - 30 * H, acct: ACCT_NORM, used7: 50, reset: RESET7, used5: 50, reset5: NOW - 33 * H },
    // Early refill (same RESET7, used7 drops 50 -> 5) before local midnight
    { t: DAY_START - 2 * H, acct: ACCT_NORM, used7: 5, reset: RESET7, used5: 10, reset5: DAY_START + 3 * H },
    // After local midnight, new 5 h window
    { t: DAY_START + 8 * H, acct: ACCT_NORM, used7: 15, reset: RESET7, used5: 20, reset5: RESET5 },
    { t: DAY_START + 9 * H, acct: ACCT_NORM, used7: 15, reset: RESET7, used5: 30, reset5: RESET5 },
    { t: NOW - 60, acct: ACCT_NORM, used7: 17, reset: RESET7, used5: 40, reset5: RESET5 },

    // Expired window account (both resets <= NOW)
    { t: NOW - 4 * H, acct: ACCT_EXP, used7: 25, reset: NOW - 2 * H, used5: 40, reset5: NOW - 3 * H },
    { t: NOW - 3 * H - 600, acct: ACCT_EXP, used7: 30, reset: NOW - 2 * H, used5: 50, reset5: NOW - 3 * H },

    // Stopped account (alias "aaa-stopped" sorts first alphabetically, must still land last)
    { t: NOW - 2 * H, acct: ACCT_STOP, used7: 60, reset: RESET7, used5: 20, reset5: RESET5 },

    // Codex account (with unpriced + priced model spend today)
    { t: NOW - 2 * H, platform: "codex", acct: "codex", used7: 10, reset: RESET7, used5: 10, reset5: RESET5, plan: "plus" },
    { t: NOW - 60, platform: "codex", acct: "codex", used7: 12, reset: RESET7, used5: 15, reset5: RESET5, plan: "plus" },

    // Antigravity: window not started ("Gemini Models") + missing 5 h reading ("Claude / GPT")
    { t: NOW - 120, platform: "antigravity", group: "Gemini Models", window: "weekly", used_pct: 0, reset_t: null },
    { t: NOW - 120, platform: "antigravity", group: "Gemini Models", window: "5h", used_pct: 0, reset_t: null },
    { t: NOW - 120, platform: "antigravity", group: "Claude / GPT", window: "weekly", used_pct: 12, reset_t: RESET7 },
  ];
  put(".agent-pm-kit/usage-log.jsonl", jsonl(rows));

  // Claude transcript for ACCT_NORM: includes title & prompt (must never enter live.js), one turn before midnight, two today
  const transcript = [
    JSON.stringify({ type: "custom-title", customTitle: "SECRET_CONV_TITLE" }) + "\n",
    JSON.stringify({ type: "user", timestamp: iso(DAY_START - H), message: { role: "user", content: "SECRET_USER_PROMPT" } }) + "\n",
    claudeTurn(DAY_START - H, "m-prev", "claude-opus-5-5", 500_000), // $2 yesterday -> excluded from today
    claudeTurn(DAY_START + 8 * H + 600, "m-1", "claude-opus-5-5", 1_000_000), // $4 today @ 08:10
    claudeTurn(DAY_START + 9 * H + 1200, "m-2", "claude-sonnet-5-5", 500_000), // $1 today @ 09:20
  ].join("");
  put(".claude/projects/proj/s-norm.jsonl", transcript, NOW - 1200);

  // Codex rollouts today: priced gpt-6.2-astra (250k input @ $8/MTok = $2) + unpriced gpt-99-unpriced (1 MTok, usd null)
  put(".codex/sessions/2026/12/20/rollout-priced.jsonl", codexRollout(DAY_START + 8 * H + 300, "c1", "gpt-6.2-astra", 250_000), NOW - 300);
  put(".codex/sessions/2026/12/20/rollout-unpriced.jsonl", codexRollout(DAY_START + 9 * H + 300, "c2", "gpt-99-unpriced", 1_000_000), NOW - 300);
}

test("buildLiveData: normal, expired, unstarted, missing 5h, stopped, unpriced, early refill, midnight split", async () => {
  seedFullFixture();
  const live = await buildLiveData(NOW);

  assert.equal(live.schema, 1);
  assert.equal(live.kind, "live");
  assert.equal(live.gen, NOW);
  assert.equal(live.lang, "en");
  assert.equal(live.history_gen, null);
  assert.deepEqual(live.conv_months, []);
  assert.equal(live.day_start, DAY_START);

  // Order: active accounts by platform then name, stopped account last regardless of alias ("aaa-stopped")
  assert.deepEqual(
    live.accounts.map((a) => [a.id, a.name, a.stopped]),
    [
      [ACCT_NORM, "default", false],
      [ACCT_EXP, "expired", false],
      ["codex", "Codex", false],
      ["Claude / GPT", "Claude / GPT", false],
      ["Gemini Models", "Gemini Models", false],
      [ACCT_STOP, "aaa-stopped", true],
    ],
  );

  // 1. Normal account: live estimates, refill split, step line, forecast rate, midnight-split today spend
  const norm = live.accounts[0];
  assert.equal(norm.plan, "Claude Max 5x");
  assert.equal(norm.read, NOW - 60);
  assert.equal(norm.stale_after, 300);
  assert.equal(norm.five.used, 39.5);
  assert.equal(norm.five.reset, RESET5);
  assert.equal(norm.five.length, 5 * H);
  assert.deepEqual(norm.five.rate, { per_h: 10, hours: 1 });
  assert.deepEqual(norm.five.runs, [
    {
      reset: RESET5,
      readings: [
        [DAY_START + 8 * H, 20],
        [DAY_START + 9 * H, 30],
        [NOW - 60, 40],
      ],
    },
  ]);
  assert.equal(norm.week.used, 16.5);
  assert.equal(norm.week.reset, RESET7);
  assert.equal(norm.week.length, 7 * DAY);
  assert.deepEqual(norm.week.rate, { per_h: 1, hours: 12 });
  // Early refill splits into two runs with the same reset; flat -40 h reading is omitted
  assert.deepEqual(norm.week.runs, [
    {
      reset: RESET7,
      readings: [
        [NOW - 48 * H, 10],
        [NOW - 36 * H, 50],
        [NOW - 30 * H, 50],
      ],
    },
    {
      reset: RESET7,
      readings: [
        [DAY_START - 2 * H, 5],
        [DAY_START + 8 * H, 15],
        [NOW - 60, 17],
      ],
    },
  ]);
  assert.deepEqual(norm.today, {
    share_week: 2.25,
    models: [
      { model: "opus", usd: 4, mtok: 1 },
      { model: "sonnet", usd: 1, mtok: 0.5 },
    ],
    hours: [
      [DAY_START + 8 * H, 4],
      [DAY_START + 9 * H, 1],
    ],
  });

  // 2. Expired window: used stays at the expired window's reading (never zeroed)
  const exp = live.accounts[1];
  assert.equal(exp.plan, "Claude Pro");
  assert.equal(exp.week.used, 30);
  assert.equal(exp.week.reset, NOW - 2 * H);
  assert.equal(exp.five.used, 50);
  assert.equal(exp.five.reset, NOW - 3 * H);
  assert.deepEqual(exp.today, { share_week: null, models: [], hours: [] });

  // 3. Codex with unpriced model: share_week is null, unpriced mtok kept, hours hold priced $ only
  const codex = live.accounts[2];
  assert.equal(codex.plan, "Codex Plus");
  assert.equal(codex.stale_after, 420);
  assert.equal(codex.today.share_week, null);
  assert.deepEqual(codex.today.models, [
    { model: "gpt-6.2-astra", usd: 2, mtok: 0.25 },
    { model: "gpt-99-unpriced", usd: null, mtok: 1 },
  ]);
  assert.deepEqual(codex.today.hours, [[DAY_START + 8 * H, 2]]);

  // 4. Antigravity missing 5 h reading: null, never 0
  const agMiss = live.accounts[3];
  assert.equal(agMiss.plan, "Antigravity");
  assert.equal(agMiss.five.used, null);
  assert.equal(agMiss.five.reset, null);
  assert.equal(agMiss.five.rate, null);
  assert.deepEqual(agMiss.five.runs, []);
  assert.equal(agMiss.week.used, 12);
  assert.equal(agMiss.week.reset, RESET7);

  // 5. Antigravity window not started: used 0, reset null, rate null, runs []
  const agIdle = live.accounts[4];
  assert.equal(agIdle.week.used, 0);
  assert.equal(agIdle.week.reset, null);
  assert.equal(agIdle.week.rate, null);
  assert.deepEqual(agIdle.week.runs, []);
  assert.equal(agIdle.five.used, 0);
  assert.equal(agIdle.five.reset, null);

  // 6. Stopped account last
  const stop = live.accounts[5];
  assert.equal(stop.stopped, true);
  assert.equal(stop.week.used, 60);
});

test("writeLiveData: runs as classic script, escapes </, rises gen, reads history_gen/conv_months/lang, leaks no title or prompt", async () => {
  seedFullFixture();
  put(".agent-pm-kit/options.json", { reply_language: "zh-TW" });
  const dataDir = p(".agent-pm-kit/reports/quota/data");
  put(".agent-pm-kit/reports/quota/data/history.js", 'window.__quotaData("history", {"schema":1,"kind":"history","gen":1700000123});\n');
  put(".agent-pm-kit/reports/quota/data/conv/2026-11.js", 'window.__quotaData("conv", {"schema":1,"kind":"conv","gen":1});\n');
  put(".agent-pm-kit/reports/quota/data/conv/2026-12.js", 'window.__quotaData("conv", {"schema":1,"kind":"conv","gen":2});\n');

  const first = await writeLiveData(NOW);
  const text = fs.readFileSync(first.file, "utf8");
  assert.ok(!text.includes("SECRET_CONV_TITLE"), "conversation title must not appear in live.js");
  assert.ok(!text.includes("SECRET_USER_PROMPT"), "conversation prompt must not appear in live.js");

  // Execute the written script in a fresh VM context
  let gotKind, gotPayload;
  const ctx = {
    window: {
      __quotaData(k, payload) {
        gotKind = k;
        gotPayload = payload;
      },
    },
  };
  vm.runInNewContext(text, ctx);
  assert.equal(gotKind, "live");
  assert.equal(gotPayload.gen, NOW);
  assert.equal(gotPayload.lang, "zh-TW");
  assert.equal(gotPayload.history_gen, 1700000123);
  assert.deepEqual([...gotPayload.conv_months], ["2026-12", "2026-11"]);

  // Second write at the same `now` strictly raises `gen`
  const second = await writeLiveData(NOW, { dataDir });
  assert.equal(second.data.gen, NOW + 1);

  // `</` escaping prevents script-tag breakouts
  const escaped = formatDataScript({ ...first.data, accounts: [{ ...first.data.accounts[0], name: "</script>" }] });
  assert.ok(!escaped.includes("</"), "raw </ must be escaped");
  assert.ok(escaped.includes("<\\/script>"));
});

test("sample(): calls writeLive inside the lock, skips past 45 s, and a live error never flips exit code", async () => {
  const dir = p(".agent-pm-kit/cache/quota-sample");
  const noop = { cadenceS: 60, timeoutS: 10, argv: () => [process.execPath, "-e", ""] };

  // Normal pass writes live data while holding the lock
  let lockHeldDuringLive = false;
  const lines1 = [];
  const rc1 = await sample({
    platforms: ["claude"],
    log,
    dir,
    write: true,
    now: NOW,
    out: (l) => lines1.push(l),
    samplers: { claude: noop },
    startFit: () => {},
    writeLive: async () => {
      lockHeldDuringLive = fs.existsSync(path.join(dir, "lock"));
    },
    elapsedS: () => 2,
  });
  assert.equal(rc1, 0);
  assert.equal(lockHeldDuringLive, true);

  // Elapsed > 45 s skips writeLive
  let called = false;
  const lines2 = [];
  const rc2 = await sample({
    platforms: ["claude"],
    log,
    dir,
    write: true,
    now: NOW + 100,
    out: (l) => lines2.push(l),
    samplers: { claude: noop },
    startFit: () => {},
    writeLive: async () => {
      called = true;
    },
    elapsedS: () => LIVE_SKIP_S + 1,
  });
  assert.equal(rc2, 0);
  assert.equal(called, false);
  assert.ok(
    lines2.some((l) => /live: skipped/.test(l)),
    lines2.join("\n"),
  );

  // Failing writeLive prints one line and leaves exit code 0
  const lines3 = [];
  const rc3 = await sample({
    platforms: ["claude"],
    log,
    dir,
    write: true,
    now: NOW + 200,
    out: (l) => lines3.push(l),
    samplers: { claude: noop },
    startFit: () => {},
    writeLive: async () => {
      throw new Error("disk full");
    },
    elapsedS: () => 1,
  });
  assert.equal(rc3, 0);
  assert.ok(
    lines3.some((l) => l === "live: not written: disk full"),
    lines3.join("\n"),
  );
});

test("A.1 live state agreement: used=0 with reset a full window ahead is unstarted (reset=null, runs=[], state=idle)", async () => {
  const unstartedAcct = key("uuid-unstarted"),
    startedAcct = key("uuid-started");
  put(".agent-pm-kit/accounts.json", {
    accounts: {
      [unstartedAcct]: { plan: "max5x", policy: "pace" },
      [startedAcct]: { plan: "max5x", policy: "pace" },
    },
    dirs: [],
  });
  put(
    ".agent-pm-kit/usage-log.jsonl",
    jsonl([
      // Rolling unstarted reset (t + 7d - 10s, within RESET_JITTER_S)
      { t: NOW - 60, acct: unstartedAcct, used7: 0, reset: NOW - 60 + 7 * DAY - 10, used5: 0, reset5: NOW - 60 + 5 * H },
      // Started 10 min ago, still at 0% (outside RESET_JITTER_S)
      { t: NOW - 60, acct: startedAcct, used7: 0, reset: NOW - 60 + 7 * DAY - 600, used5: 0, reset5: NOW - 60 + 5 * H - 600 },
    ]),
  );
  const live = await buildLiveData(NOW, { log });
  const m = modelOf(live, NOW);
  const uLive = live.accounts.find((a) => a.id === unstartedAcct);
  const sLive = live.accounts.find((a) => a.id === startedAcct);
  assert.deepEqual([uLive.week.reset, uLive.week.runs, uLive.week.rate], [null, [], null]);
  assert.deepEqual([uLive.five.reset, uLive.five.runs, uLive.five.rate], [null, [], null]);
  assert.equal(m.accounts.find((a) => a.id === unstartedAcct).week.state, "idle");
  assert.equal(m.accounts.find((a) => a.id === unstartedAcct).state, "idle");
  assert.equal(sLive.week.reset, NOW - 60 + 7 * DAY - 600);
  assert.equal(sLive.week.runs.length, 1);
  assert.equal(m.accounts.find((a) => a.id === startedAcct).week.state, "open");
});
