// SPDX-License-Identifier: MIT
// The sample job and the Claude sampler: poll, cache, rows, banked resets, back-off; due times, locks, overruns, isolation, the fit job; the policy ends written into accounts.json.
// Fake CLI (fake_claude.mjs), a local server for the bank read, temp homes only. Expected values come from the fixtures and the config key, not from the code under test.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { effective } from "../lib/config.ts";
import { alive } from "../lib/lockfile.ts";
import { AMBIENT, PLUGIN, loadedMs, rows as jsonl } from "./harness.mjs";
import { fitNote } from "../lib/routing/accounts.ts";
import * as c from "../lib/quota/sample-claude.ts";
import * as s from "../lib/quota/sample.ts";
import { PARSER_VERSION } from "../lib/quota/store.ts";

const NT = process.platform === "win32",
  HERE = path.dirname(fileURLToPath(import.meta.url)),
  SCRIPTS = path.join(PLUGIN, "skills", "delegation-orchestrator", "scripts");
const key = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 12),
  KEY = key("uuid-default"),
  KEY_X = key("uuid-x");
const REFRESH_S = effective("delegation-orchestrator")["fit.refresh_h"] * 3600,
  DAY = 86400,
  now = () => Math.floor(Date.now() / 1000);
const RESET5 = 2_000_003_600,
  RESET7 = 2_000_086_400; // fake_claude.mjs's windows
const SAVED = { ...process.env };
let home, state, log, dir;
const p = (...rel) => path.join(home, ...rel);
const write = (rel, v) => {
  const f = path.resolve(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v));
  return f;
};
const read = (rel) => JSON.parse(fs.readFileSync(path.resolve(home, rel), "utf8"));
const mode = (d, m) => write(`${d}/fake.json`, { mode: m });
const calls = () =>
  fs
    .readdirSync(p("calls"))
    .sort()
    .map((f) => read(`calls/${f}`));
const accounts = () => read(".agent-pm-kit/accounts.json").accounts;
const setAccounts = (v) => write(".agent-pm-kit/accounts.json", { accounts: v, dirs: [] });

const homes = [];
// Every path the code resolves comes from the home variable at call time, so in-process calls use the temp home too.
beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sample-")));
  homes.push(home);
  for (const k of [...AMBIENT, "CODEX_HOME"]) delete process.env[k];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, FAKE_CLAUDE_CALLS: p("calls") });
  (state = p(".agent-pm-kit")), (log = path.join(state, "usage-log.jsonl")), (dir = path.join(state, "cache", "quota-sample"));
  for (const d of ["calls", ".claude", ".agent-pm-kit"]) fs.mkdirSync(p(d));
  const fake = path.join(HERE, "fake_claude.mjs");
  const shim = write(NT ? "claude.cmd" : "claude", NT ? `@"${process.execPath}" "${fake}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`); // a shim, as an npm install has
  fs.chmodSync(shim, 0o755);
  write(".agent-pm-kit/tools.json", { claude: shim });
  write(".claude.json", { oauthAccount: { accountUuid: "uuid-default" } });
  write(".claude-x/.claude.json", { oauthAccount: { accountUuid: "uuid-x" } });
});
after(() => {
  Object.assign(process.env, SAVED);
  for (const h of homes) fs.rmSync(h, { recursive: true, force: true, maxRetries: 5 });
});

function cli(script, ...args) {
  const t0 = Date.now(),
    r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { encoding: "utf8", timeout: loadedMs(10) });
  return { rc: r.status, out: r.stdout.trim() ? r.stdout : null, err: r.stderr, ms: Date.now() - t0 };
}
const refresh = (...args) => {
  const r = cli("usage_refresh.mjs", "--force", ...args);
  return { ...r, o: r.out && JSON.parse(r.out) };
};
const gone = async (pid) => {
  for (const end = Date.now() + loadedMs(1); alive(pid); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) return false;
  return true;
};

// ---- the Claude sampler

test("poll: windows converted, usage-now.json and one row written; the default dir is polled with CLAUDE_CONFIG_DIR unset", () => {
  process.env.CLAUDE_CONFIG_DIR = "";
  const { rc, o, err } = refresh();
  assert.equal(rc, 0, err);
  assert.deepEqual(
    [o.five_hour, o.seven_day],
    [
      { used_percentage: 12, resets_at: RESET5 },
      { used_percentage: 34, resets_at: RESET7 },
    ],
  );
  assert.deepEqual(read(".claude/usage-now.json"), o);
  const [call] = calls();
  assert.deepEqual([call.cfg || null, call.argv, fs.realpathSync.native(call.cwd)], [null, c.CLI_ARGS, fs.realpathSync.native(os.tmpdir())]);
  assert.deepEqual(
    jsonl(log).map(({ t, ...r }) => r),
    [{ used7: 34, reset: RESET7, used5: 12, reset5: RESET5, acct: KEY }],
  );
  assert.equal(cli("usage_refresh.mjs").rc, 0); // fresh cache
  assert.deepEqual([calls().length, jsonl(log).length], [1, 1]);
  refresh("--log-every", "0");
  assert.equal(jsonl(log).length, 2);
});

test("poll: scoped limits reach the reading and the row; no window -> null reset and no row", () => {
  mode(".claude", "scoped");
  const { o } = refresh();
  assert.deepEqual([o.scoped, o.scoped_weekly], [{ Fable: 9 }, [{ index: 0, used_pct_of_weekly: 5, allowance_pct_of_weekly: 50 }]]);
  assert.deepEqual([jsonl(log)[0].scoped, jsonl(log)[0].scoped_w], [{ Fable: 9 }, [5]]);
  mode(".claude", "no-window");
  const none = refresh("--log-every", "0");
  assert.deepEqual([none.rc, none.o.five_hour, none.o.seven_day, jsonl(log).length], [0, null, { used_percentage: 0, resets_at: null }, 1]);
});

test("failed poll: exit 1 and the reason; the cache and the log stay", () => {
  refresh();
  const kept = read(".claude/usage-now.json");
  for (const m of ["error", "changed"]) {
    mode(".claude", m);
    const r = refresh("--log-every", "0");
    assert.deepEqual([r.rc, r.o], [1, null]);
    assert.match(r.err, /poll failed/);
  }
  assert.deepEqual([read(".claude/usage-now.json"), jsonl(log).length], [kept, 1]);
});

test("a hanging CLI is killed with the tree under its shim; what it answered before counts; a grandchild on stdout is not waited for", async () => {
  mode(".claude", "hang");
  const hung = refresh("--timeout", "3");
  assert.equal(hung.rc, 1);
  if (fs.existsSync(p("hang.pid"))) assert.ok(await gone(read("hang.pid")), "the hanging CLI is alive");
  mode(".claude", "reply-hang");
  const late = refresh("--timeout", "5");
  assert.deepEqual([late.rc, late.o?.five_hour.used_percentage], [0, 12], late.err);
  mode(".claude", "orphan");
  const orphan = refresh("--timeout", "50"),
    pid = read("orphan.pid");
  try {
    assert.deepEqual([orphan.rc, orphan.o?.five_hour.used_percentage, alive(pid)], [0, 12, true], orphan.err); // answered while the grandchild still holds stdout
  } finally {
    process.kill(pid, "SIGKILL");
  }
});

test("all accounts: one failing never hides the others; a failed dir backs off; a dir without a login is read, not logged, and its failure is no error", () => {
  write(".claude-empty/.claude.json", {});
  setAccounts({ [KEY]: { policy: "burn", t3_provider: "p" } });
  mode(".claude-x", "error");
  mode(".claude-empty", "error");
  const first = refresh("--all-accounts");
  assert.deepEqual([first.rc, first.o[KEY].policy, first.o[KEY].t3_provider, calls().length], [1, "burn", "p", 3]);
  assert.ok("error" in first.o[KEY_X] && "error" in first.o[".claude-empty"]);
  assert.deepEqual(new Set(calls().map((x) => x.cfg)), new Set([null, p(".claude-x"), p(".claude-empty")]));
  const held = refresh("--all-accounts");
  assert.deepEqual([held.rc, calls().length], [0, 4]);
  assert.ok("retry_at" in held.o[KEY_X] && "retry_at" in held.o[".claude-empty"]);
  const polls = ".agent-pm-kit/cache/usage-refresh/polls.json";
  write(polls, Object.fromEntries(Object.entries(read(polls)).map(([d, v]) => [d, { ...v, fail: Math.max(0, (v.fail ?? 0) - c.BACKOFF_S - 1) }])));
  mode(".claude-x", "reply");
  const again = refresh("--all-accounts");
  assert.deepEqual([again.rc, calls().length, "error" in again.o[KEY_X], "error" in again.o[".claude-empty"]], [0, 7, false, true]);
  assert.deepEqual(new Set(jsonl(log).map((r) => r.acct)), new Set([KEY, KEY_X]));
});

test("usage-now.json: the shared fixture is what a reply gives, and is fresh by its stamps", () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures", "usage-now.json"), "utf8")),
    at = fixture.written_at,
    iso = (t) => new Date(t * 1000).toISOString();
  assert.deepEqual(
    c.reading(
      {
        response: {
          response: {
            rate_limits: {
              five_hour: { utilization: 42.5, resets_at: iso(1800010000) },
              seven_day: { utilization: 87, resets_at: iso(1800500000) },
              model_scoped: [{ display_name: "Opus", utilization: 12 }],
              weekly_scoped_shares: [{ limit_index: 1, used_percent_of_weekly: 5, allowance_percent_of_weekly: 10 }],
            },
          },
        },
      },
      at,
    ),
    fixture,
  );
  const statusline = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures", "statusline", "cases.json"), "utf8")).find((x) => x.name === "full-stdin").expected.usage_now;
  for (const doc of [fixture, statusline])
    assert.deepEqual(
      [100, 400].map((age) => c.fresh(doc, "five_hour", 300, doc.written_at + age)),
      [true, false],
    );
});

test("reading: signed-out, no-limits-subscribed, and unknown replies", () => {
  const wrap = (response) => ({ response: { response } });
  assert.throws(() => c.reading(wrap({ rate_limits_available: false, subscription_type: null }), 1), /Claude CLI is not signed in/);
  assert.throws(() => c.reading(wrap({ rate_limits_available: false, subscription_type: "max" }), 1), /Claude CLI reports no rate limits for this account/);
  assert.throws(() => c.reading(wrap({}), 1), /unexpected reply: no rate_limits windows/);
});

const T = 2_000_000_000,
  grant = (kw) => ({ id: "g", resets_left: 1, usable_now: true, paused: false, ends_at: "2033-05-20T00:00:00Z", ...kw });
const BODY = {
  cedar_ember: {
    eligible: true,
    grants: [
      grant({ type: "full", resets_left: 2, ends_at: "2033-05-21T00:00:00.000Z" }), // T + 246400, twice
      grant({ type: "weekly" }),
      grant({ clears: ["seven_day"] }),
      grant({ type: "full", usable_now: false }), // T + 160000 each; not redeemable yet still counts
      grant({ clears: ["five_hour"] }),
      grant({ type: "session" }),
      grant({ type: "full", gives_back_weekly: true }),
      grant({ type: "full", paused: true }),
      grant({ type: "full", resets_left: 0 }),
      grant({ type: "full", ends_at: null }),
      grant({ type: "full", ends_at: "2033-05-18T00:00:00Z" }), // none left, no expiry, expired
    ],
  },
};
const BANKED = [T + 160_000, T + 160_000, T + 160_000, T + 246_400, T + 246_400],
  LIVE = [T - 12_800, ...BANKED]; // at today's clock the grant that is over at T is still to come

test("banked: usable weekly and full resets, one per reset, sorted; none without eligibility; another shape throws", () => {
  assert.deepEqual(c.bankedClaude(BODY, T), BANKED);
  assert.deepEqual([c.bankedClaude({ cedar_ember: { eligible: false } }, T), c.bankedClaude({ cedar_ember: null }, T)], [[], []]);
  assert.throws(() => c.bankedClaude({ other: 1 }, T), /unexpected bank reply/);
});

test("bank read: trimmed bearer and CLI version sent; once per hour; a failure keeps the last banks and names no token", async () => {
  const seen = [];
  let status = 200;
  const server = http.createServer((req, res) => {
    seen.push([req.method, req.headers.authorization, req.headers["user-agent"]]);
    res.writeHead(status, status === 302 ? { location: "/elsewhere" } : {}).end(JSON.stringify(BODY));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const bankUrl = `http://127.0.0.1:${server.address().port}/usage`,
    cand = { dir: p(".claude-x"), cfg: ".claude-x", acct: KEY_X, isDefault: false },
    o = { force: true, maxAge: 300, timeout: loadedMs(3) / 1000, log, logEvery: 0, bankUrl };
  try {
    const none = await c.refresh(cand, o); // no .credentials.json
    assert.deepEqual([seen.length, "banked" in none.rd, "bank_tried_at" in none.rd, "banked" in jsonl(log).at(-1)], [0, false, true, false]);
    write(".claude-x/.credentials.json", { claudeAiOauth: { accessToken: " tok-secret " } });
    const hourOver = () => {
      const f = ".claude-x/usage-now.json",
        v = read(f);
      write(f, { ...v, bank_tried_at: v.bank_tried_at - c.BANK_EVERY_S });
    };
    hourOver();
    const { rd } = await c.refresh(cand, o);
    assert.deepEqual(seen, [["GET", "Bearer tok-secret", "claude-cli/9.9.9 (external, cli)"]]);
    assert.deepEqual([rd.banked, read(".claude-x/usage-now.json").banked, jsonl(log).at(-1).banked], [LIVE, LIVE, LIVE]);
    await c.refresh(cand, o);
    assert.deepEqual([seen.length, jsonl(log).at(-1).banked, jsonl(log).at(-1).banked_at], [1, LIVE, rd.banked_at]); // within the hour: carried, not read
    for (status of [401, 302]) {
      hourOver();
      assert.deepEqual((await c.refresh(cand, o)).rd.banked, LIVE);
      await assert.rejects(c.bank(cand, T, bankUrl), (e) => /bank read/.test(e.message) && !e.message.includes("tok-secret"));
    }
    assert.equal(seen.length, 5); // no request followed the redirect
    assert.ok(!fs.readFileSync(log, "utf8").includes("tok-secret") && !fs.readFileSync(p(".claude-x/usage-now.json"), "utf8").includes("tok-secret"));
  } finally {
    server.close();
  }
});

// ---- the sample job

const node = (code) => () => [process.execPath, "-e", code];
const appends = (row) => (l) => [process.execPath, "-e", `require("fs").appendFileSync(process.argv[1], ${JSON.stringify(`${JSON.stringify(row)}\n`)})`, l ?? log];
const fake = (argv, more = {}) => ({ cadenceS: 60, timeoutS: loadedMs(2) / 1000, argv, ...more });
async function pass(samplers, more = {}) {
  const said = [],
    started = [],
    histStarted = [];
  const rc = await s.sample({ dir, write: true, samplers, out: (l) => said.push(l), startFit: (d) => started.push(d), startHistory: (d) => histStarted.push(d), ...more });
  return { rc, said: said.join("\n"), started: started.length, histStarted: histStarted.length };
}
const OKP = { t: 1, platform: "okp", used7: 1 };

test("due: by the newest row or attempt, a slack below the cadence; never sampled is due", () => {
  assert.deepEqual([s.dueAt(1000, 1000 - 60 + s.DUE_SLACK_S, 60).due, s.dueAt(1000, 1001 - 60 + s.DUE_SLACK_S, 60).due, s.dueAt(1000, 0, 60)], [true, false, { age: null, due: true }]);
  assert.deepEqual([s.SAMPLERS.claude.cadenceS, s.SAMPLERS.codex.cadenceS, s.SAMPLERS.antigravity.cadenceS], [60, 300, 300]);
  assert.ok(s.SAMPLERS.codex.timeoutS > 20 && s.SAMPLERS.antigravity.timeoutS > 40); // above each sampler's own bound
});

test("opt-in: antigravity needs setup's yes, codex its CLI", () => {
  assert.equal(s.SAMPLERS.antigravity.on(), false);
  write(".agent-pm-kit/setup.json", { antigravity: true });
  assert.equal(s.SAMPLERS.antigravity.on(), true);
  const PATH = process.env.PATH;
  try {
    process.env.PATH = "";
    assert.equal(s.SAMPLERS.codex.on(), false);
    write(".agent-pm-kit/tools.json", { codex: process.execPath });
    assert.equal(s.SAMPLERS.codex.on(), true);
    assert.equal(s.SAMPLERS.grok.on(), false);
    write(".agent-pm-kit/tools.json", { grok: process.execPath });
    assert.equal(s.SAMPLERS.grok.on(), true);
  } finally {
    process.env.PATH = PATH;
  }
});

test("dry run writes nothing; one crashing and one hanging sampler never stop the third", async () => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const all = {
    okp: fake(appends(OKP)),
    badp: fake(node('console.error("boom"); process.exit(1)')),
    hang: fake(node(`require("fs").writeFileSync(${JSON.stringify(p("g.pid"))}, String(require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "inherit" }).pid)); console.error("waiting"); setTimeout(() => {}, 60000)`), { timeoutS: 5 }),
    off: fake(node("process.exit(1)"), { on: () => false }),
  };
  const dry = await pass(all, { write: false });
  assert.deepEqual([dry.rc, dry.started, fs.readFileSync(log, "utf8"), fs.existsSync(dir)], [0, 0, "", false]);
  const r = await pass(all);
  assert.equal(r.rc, 1);
  for (const want of ["off: off", "okp: rc 0", "badp: rc 1 (boom)", "hang: rc 1 (timeout after 5 s: waiting)"]) assert.ok(r.said.includes(want), r.said);
  assert.equal(jsonl(log).length, 1);
  assert.ok(await gone(read("g.pid")), "the hanging sampler's child is alive");
  assert.equal(fs.existsSync(path.join(dir, "lock")), false);
  const next = await pass(all, { now: now() + 1 }); // attempts count, also the failed ones
  assert.ok(
    ["okp", "badp", "hang"].every((n) => next.said.includes(`${n}: not due`)),
    next.said,
  );
});

test("lock: a live holder's run is left alone; a dead or old one is taken over, recorded and still samples", async () => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const okp = { okp: fake(appends(OKP)) },
    lock = path.join(dir, "lock"),
    hold = (pid, t) => write(lock, { pid, t, due: ["okp"] });
  hold(process.pid, now());
  const busy = await pass(okp);
  assert.deepEqual([busy.rc, fs.readFileSync(log, "utf8"), read(lock).pid], [0, "", process.pid]);
  assert.match(busy.said, /another run holds the lock/);
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  hold(dead, now() - 185);
  const taken = await pass(okp);
  assert.equal(taken.rc, 0);
  assert.match(taken.said, /previous run did not finish \(pid \d+, started 18\d s ago, due \["okp"\]\)/);
  assert.deepEqual(
    jsonl(path.join(dir, "overruns.jsonl")).map((r) => [r.pid, r.due]),
    [[dead, ["okp"]]],
  );
  assert.equal(jsonl(log).length, 1);
  hold(process.pid, now() - s.LOCK_STALE_S - 1);
  assert.equal(s.takeLock(lock, now(), []).held, true);
  for (let i = 0; i < s.OVERRUN_KEEP + 5; i++) s.recordOverrun(dir, { pid: i }, now());
  const kept = jsonl(path.join(dir, "overruns.jsonl"));
  assert.deepEqual([kept.length, kept.at(-1).pid], [s.OVERRUN_KEEP, s.OVERRUN_KEEP + 4]);
});

test("the cache is swept once a day, after the samplers; a dry run leaves it", async () => {
  write(".agent-pm-kit/usage-log.jsonl", "");
  const cache = write(".agent-pm-kit/cache/quota-report/cache.bin", "x") ?? p(".agent-pm-kit/cache/quota-report/cache.bin"),
    age = () => fs.utimesSync(cache, 1, 1),
    all = { okp: fake(appends(OKP)) };
  age();
  await pass(all, { write: false });
  assert.ok(fs.existsSync(cache));
  assert.match((await pass(all)).said, /^cache: 1 unused file\(s\) removed$/m);
  assert.equal(fs.existsSync(cache), false);
  write(".agent-pm-kit/cache/quota-report/cache.bin", "x");
  age();
  await pass(all, { now: now() + 3600 });
  assert.ok(fs.existsSync(cache)); // swept an hour ago
  await pass(all, { now: now() + 86400 });
  assert.equal(fs.existsSync(cache), false);
});

test("fit: due by fit.refresh_h and fits.json, started once, not before the first log; a failed start stops no sampler", async () => {
  const okp = { okp: fake(appends(OKP)) };
  assert.equal((await pass(okp)).started, 0); // no log: the fit could only fail
  const first = await pass(okp, { now: now() + 1 });
  assert.deepEqual([first.started, first.said.includes("fit: started (detached)")], [1, true]);
  assert.equal((await pass(okp, { now: now() + 2 })).started, 0);
  const at = now() + REFRESH_S;
  write(".agent-pm-kit/routing/fits.json", { written: at - 1, parser: PARSER_VERSION });
  assert.equal((await pass(okp, { now: at + 60 })).started, 0);
  fs.rmSync(path.join(dir, "state.json"));
  write(".agent-pm-kit/routing/fits.json", { written: at - REFRESH_S, parser: PARSER_VERSION });
  const refused = await pass(okp, {
    now: at,
    startFit: () => {
      throw new Error("spawn refused");
    },
  });
  assert.deepEqual([refused.rc, refused.said.includes("fit: start failed: spawn refused"), refused.said.includes("okp: rc 0")], [0, true, true]);
});

test("fit job: result and reason in fit.log, lock released, one at a time; the note follows it", async () => {
  const at = now(),
    job = (code, more = {}) => s.fitJob(dir, { now: at, argv: node(code)(), ...more }),
    last = () => read(path.join(dir, "fit.log")),
    lock = path.join(dir, "fit.lock");
  assert.equal(fitNote(at), null);
  assert.equal(await job('console.error("no weights: broken"); process.exit(3)'), 3);
  assert.deepEqual([last(), fs.existsSync(lock)], [{ t: at, rc: 3, msg: "rc 3; no weights: broken" }, false]);
  assert.match(fitNote(at), /fits\.json missing \(no cost fit\); the last scheduled fit failed .*rc 3; no weights: broken.*quota_fit\.mjs" --write-fits/);
  assert.equal(await job("setTimeout(() => {}, 60000)", { timeoutS: 1 }), 1);
  assert.equal(last().msg, "timeout after 1 s");
  await job('console.error("x".repeat(5000)); process.exit(1)');
  assert.equal(last().msg.length, 200);
  assert.equal(await job("", { argv: [p("no-such-program")] }), 1);
  assert.match(last().msg, /^start failed: /);
  write(lock, { pid: process.pid, t: at });
  assert.equal(await job("process.exit(3)"), 0); // a live holder: nothing run
  assert.match(last().msg, /^start failed: /);
  write(lock, { pid: 2 ** 30, t: at, due: ["fit"] });
  assert.deepEqual([await job(""), fitNote(at), jsonl(path.join(dir, "overruns.jsonl")).map((r) => r.pid)], [0, null, [2 ** 30]]);
  assert.ok(s.FIT_TIMEOUT_S < s.LOCK_STALE_S); // a running fit keeps its lock
});

test("fit: a fresh fits.json made by another parser version, or before the stamp, is due at once, then hourly until replaced", async () => {
  const okp = { okp: fake(appends(OKP)) },
    at = now(),
    fits = ".agent-pm-kit/routing/fits.json",
    started = async (t, historyMoved = () => false) => (await pass(okp, { now: t, historyMoved })).started;
  write(".agent-pm-kit/usage-log.jsonl", `${JSON.stringify({ t: at - 60, acct: KEY, used7: 10 })}\n`);
  for (const parser of [undefined, PARSER_VERSION - 1]) {
    fs.rmSync(path.join(dir, "state.json"), { force: true });
    write(fits, { written: at - 60, parser });
    assert.deepEqual([await started(at), await started(at + 60), await started(at + 3600)], [1, 0, 1]);
  }
  write(fits, { written: at + 3700, parser: PARSER_VERSION });
  assert.equal(await started(at + 7300), 0);
  fs.rmSync(path.join(dir, "state.json"));
});

test("history job: hourly when sources moved, never while fit runs, own lock/log, lock outlives timeout", async () => {
  const okp = { okp: fake(appends(OKP)) },
    at = now();
  write(".agent-pm-kit/routing/fits.json", { written: at, parser: PARSER_VERSION }); // fit not due
  write(".agent-pm-kit/usage-log.jsonl", `${JSON.stringify({ t: at - 60, acct: KEY, used7: 10 })}\n`);
  // Skips when no source moved
  const skipped = await pass(okp, { now: at, historyMoved: () => false });
  assert.deepEqual([skipped.histStarted, skipped.said.includes("history: skipped (no source moved)")], [0, true]);
  // Skips when fit.lock is live
  const fitLock = path.join(dir, "fit.lock");
  write(fitLock, { pid: process.pid, t: at });
  const whileFit = await pass(okp, { now: at + 1, historyMoved: () => true });
  assert.deepEqual([whileFit.histStarted, whileFit.said.includes("history: skipped (fit running)")], [0, true]);
  fs.rmSync(fitLock);
  // A due fit waits while the history build is live, and is started by a later pass
  const histLock = path.join(dir, "history.lock"),
    dueFit = { now: at + 1000 * 3600, historyMoved: () => false };
  write(histLock, { pid: process.pid, t: dueFit.now });
  const waiting = await pass(okp, dueFit);
  assert.deepEqual([waiting.started, waiting.said.includes("fit: waits (history running)")], [0, true]);
  fs.rmSync(histLock);
  const later = await pass(okp, { ...dueFit, now: dueFit.now + 60 });
  assert.deepEqual([later.started, later.said.includes("fit: started (detached)")], [1, true]);
  fs.rmSync(path.join(dir, "state.json"));
  // Starts detached when due and moved; not due again within the hour
  const started = await pass(okp, { now: at + 2, historyMoved: () => true });
  assert.deepEqual([started.histStarted, started.said.includes("history: started (detached)")], [1, true]);
  assert.equal((await pass(okp, { now: at + 60, historyMoved: () => true })).histStarted, 0);
  // historyJob: yields to live fit.lock, records failure in history.log, releases history.lock
  const hJob = (code, more = {}) => s.historyJob(dir, { now: at, argv: node(code)(), ...more }),
    hLog = () => read(path.join(dir, "history.log")),
    hLock = path.join(dir, "history.lock");
  write(fitLock, { pid: process.pid, t: at });
  assert.equal(await hJob("process.exit(4)"), 0);
  assert.equal(fs.existsSync(path.join(dir, "history.log")), false);
  fs.rmSync(fitLock);
  assert.equal(await hJob('console.error("history boom"); process.exit(2)'), 2);
  assert.deepEqual([hLog(), fs.existsSync(hLock)], [{ t: at, rc: 2, msg: "rc 2; history boom" }, false]);
  assert.ok(s.HISTORY_TIMEOUT_S < s.LOCK_STALE_S);
});

test("the scheduled command: launcher -> sampler -> rows, and the detached fit writes fits.json after the run ended", async () => {
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), path.join(state, "launch.mjs"));
  write(".agent-pm-kit/root", PLUGIN);
  write(".agent-pm-kit/usage-log.jsonl", `${JSON.stringify({ t: now() - 120, acct: KEY, used5: 10, reset5: RESET5, used7: 30, reset: RESET7 })}\n`);
  const env = { ...process.env, PATH: NT ? path.join(process.env.SystemRoot, "System32") : "/usr/bin:/bin" }; // a scheduled task's: no node, no codex
  const child = spawn(process.execPath, [path.join(state, "launch.mjs"), "sample", "--write"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  child.stderr.on("data", (d) => {
    out += d;
  });
  const rc = await new Promise((r) => child.on("close", r));
  assert.equal(rc, 0, out);
  assert.match(out, /codex: off[\s\S]*claude: rc 0/);
  assert.ok(!out.includes(KEY), "the output names an account key");
  assert.deepEqual(
    jsonl(log)
      .slice(1)
      .map((r) => [r.acct, r.used7])
      .sort(),
    [
      [KEY, 34],
      [KEY_X, 34],
    ].sort(),
  );
  const fitLog = path.join(dir, "fit.log");
  for (const end = Date.now() + loadedMs(5); !fs.existsSync(fitLog) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  assert.equal(read(fitLog).rc, 0, fs.readFileSync(fitLog, "utf8"));
  assert.ok(Number.isInteger(read(".agent-pm-kit/routing/fits.json").written));
});

test("CLI: help and dry run; an unknown platform or option exits 2", () => {
  assert.match(cli("quota_sample.mjs", "--help").out, /^usage: quota_sample /);
  assert.match(cli("quota_sample.mjs", "--platform", "claude").out, /claude: due \(age never, cadence 60 s\)[\s\S]*dry-run/);
  assert.match(cli("quota_sample.mjs", "--platform", "nosuch").err, /unknown platform nosuch/);
  for (const f of ["quota_sample.mjs", "usage_refresh.mjs"]) assert.equal(cli(f, "--nosuch").rc, 2);
});

// ---- policy ends

const quiet = { claude: fake(node("")) };
const readings = (...list) => write(".agent-pm-kit/usage-log.jsonl", list.map((r) => `${JSON.stringify({ t: now() - 60, used5: 1, reset5: now() + 3600, ...r })}\n`).join(""));
let tick = 0;
beforeEach(() => {
  tick = 0;
});
const samplePass = (from = now()) => pass(quiet, { now: from + 100 * ++tick }); // each pass due again

test("window reset: ends a 7d_reset override and a reset-at, fills a missing reset_ref, keeps the rest", async () => {
  const R = now() + 3 * DAY,
    R2 = R + 7 * DAY,
    group = "Gemini Models";
  const stored = { a: { policy: "burn", policy_until: R, policy_end: "7d_reset", plan: "max5x", ends: "2099-01-31" }, b: { reset_at: now() + DAY }, codex: { reset_at: now() + DAY, reset_ref: R }, [group]: { reset_at: now() + DAY, reset_ref: R }, perm: { policy: "burn" } };
  setAccounts(stored);
  const at = (r) => readings({ acct: "a", used7: 5, reset: r }, { acct: "b", used7: 5, reset: r }, { platform: "codex", acct: "codex", used7: 5, reset: r }, { platform: "antigravity", group, window: "weekly", used_pct: 5, reset_t: r });
  at(R);
  assert.equal((await samplePass()).rc, 0);
  assert.deepEqual(accounts(), { ...stored, b: { ...stored.b, reset_ref: R } });
  at(R2);
  assert.match((await samplePass()).said, /7d window reset/);
  assert.deepEqual(accounts(), { a: { plan: "max5x", ends: "2099-01-31" }, perm: { policy: "burn" } });
  const file = fs.readFileSync(path.join(state, "accounts.json"), "utf8");
  await samplePass();
  assert.equal(fs.readFileSync(path.join(state, "accounts.json"), "utf8"), file);
  assert.equal(fs.existsSync(path.join(state, "accounts.json.lock")), false);
});

test("stop without an end: kept while ahead of the even rate, dropped once behind", async () => {
  const R = now() + 3 * DAY,
    stop = { policy: "stop", policy_until: R, policy_end: "even" }; // 4 of 7 d elapsed: even share 57 %
  setAccounts({ a: stop });
  readings({ acct: "a", used7: 90, reset: R });
  await samplePass();
  assert.deepEqual(accounts(), { a: stop });
  readings({ acct: "a", used7: 40, reset: R });
  await samplePass();
  assert.deepEqual(accounts(), {});
});

const NOON = new Date().setHours(12, 0, 0, 0) / 1000; // passes run ahead of the clock: from now they could cross midnight
const date = (days) => {
  const d = new Date((NOON + days * DAY) * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

test("subscription end: past its last day an account is stopped once, with one line; a later date or none is untouched", async () => {
  setAccounts({ [KEY]: { plan: "pro", ends: date(-1) }, [KEY_X]: { plan: "pro", ends: date(1) }, codex: { policy: "burn" }, today: { ends: date(0) } });
  const rest = { [KEY_X]: { plan: "pro", ends: date(1) }, codex: { policy: "burn" }, today: { ends: date(0) } },
    ended = /subscription ended/g;
  const first = await samplePass(NOON),
    stopped = { ...rest, [KEY]: { plan: "pro", ends: date(-1), policy: "stop" } };
  assert.deepEqual([first.rc, first.said.match(ended)?.length], [0, 1]);
  assert.ok(first.said.includes(`accounts: default: subscription ended ${date(-1)} -> policy stop`), first.said);
  assert.deepEqual(accounts(), stopped);
  const second = await samplePass(NOON);
  assert.deepEqual([second.said.match(ended), accounts()], [null, stopped]);
  setAccounts({ ...rest, [KEY]: { ends: date(-1), policy: "pace" } }); // the manager's later choice stands
  assert.deepEqual([(await samplePass(NOON)).said.match(ended), accounts()[KEY].policy], [null, "pace"]);
  setAccounts({ ...rest, [KEY]: { ends: date(-2) } }); // another date is another end
  assert.deepEqual([(await samplePass(NOON)).said.match(ended).length, accounts()[KEY].policy], [1, "stop"]);
});

test("subscription end: a stop that has its own end is made permanent when that end comes", async () => {
  const R = now() + 3 * DAY;
  setAccounts({ a: { policy: "stop", policy_until: R, policy_end: "even", ends: date(-1) } });
  readings({ acct: "a", used7: 90, reset: R });
  assert.doesNotMatch((await samplePass()).said, /subscription ended/);
  readings({ acct: "a", used7: 40, reset: R });
  assert.match((await samplePass()).said, /subscription ended/);
  assert.deepEqual(accounts(), { a: { ends: date(-1), policy: "stop" } });
});

test("debug state: sampler records state.json failed per platform and keeps it across a later success", async () => {
  const t1 = now();
  const longMsg = `boom-${"x".repeat(250)}`;
  const failSamplers = { codex: fake(node(`process.stderr.write(${JSON.stringify(longMsg)} + "\\n"); process.exit(2);`)) };
  const r1 = await pass(failSamplers, { now: t1 });
  assert.equal(r1.rc, 1);
  const st1 = read(".agent-pm-kit/cache/quota-sample/state.json");
  assert.equal(st1.failed.codex.t, t1);
  assert.equal(st1.failed.codex.rc, 2);
  assert.equal(st1.failed.codex.msg.length, 200);
  assert.ok(st1.failed.codex.msg.startsWith("boom-"));

  const okSamplers = { codex: fake(node("")) };
  const r2 = await pass(okSamplers, { now: t1 + 400 });
  assert.equal(r2.rc, 0);
  const st2 = read(".agent-pm-kit/cache/quota-sample/state.json");
  assert.deepEqual(st2.failed.codex, st1.failed.codex);
});

test("polls.json: stores error and error_at, keeps backoff unchanged, and preserves last error after recovery", async () => {
  mode(".claude-x", "error");
  const r1 = await c.refreshAll({ force: true, maxAge: 300, timeout: 10, log, logEvery: 600 });
  assert.equal(r1.rc, 1);
  const polls1 = read(".agent-pm-kit/cache/usage-refresh/polls.json");
  const entry1 = polls1[p(".claude-x")];
  assert.ok(entry1.fail > 0 && entry1.error_at === entry1.fail);
  assert.match(entry1.error, /get_usage gave no response/);

  // Within BACKOFF_S, the failing dir is skipped without re-polling.
  const callsBefore = calls().length;
  const r2 = await c.refreshAll({ force: true, maxAge: 300, timeout: 10, log, logEvery: 600 });
  assert.equal(r2.rc, 0);
  assert.equal(r2.out[KEY_X].error, "poll failed");
  assert.equal(r2.out[KEY_X].retry_at, Math.trunc(entry1.fail + c.BACKOFF_S));
  assert.equal(calls().length, callsBefore + 1); // only default was polled

  // After backoff expires and the account recovers, fail resets to 0 while error + error_at remain.
  polls1[p(".claude-x")].fail = entry1.fail - c.BACKOFF_S - 1;
  write(".agent-pm-kit/cache/usage-refresh/polls.json", polls1);
  mode(".claude-x", "reply");
  const r3 = await c.refreshAll({ force: true, maxAge: 300, timeout: 10, log, logEvery: 600 });
  assert.equal(r3.rc, 0);
  const entry3 = read(".agent-pm-kit/cache/usage-refresh/polls.json")[p(".claude-x")];
  assert.equal(entry3.fail, 0);
  assert.ok(entry3.ok >= entry1.error_at);
  assert.equal(entry3.error, entry1.error);
  assert.equal(entry3.error_at, entry1.error_at);
});
