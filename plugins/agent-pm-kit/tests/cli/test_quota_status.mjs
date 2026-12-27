// SPDX-License-Identifier: MIT
// quota_status and quota_series. quota_status: state, room, live estimate, resets and open dispatches of each account from a temp home's usage log. Black-box through tests/tool.mjs.
// Expected values are worked out by hand from the fixture numbers beside them. Time-left % = 100 x hours left / 168; room = left % / time-left %.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { PLUGIN, withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const H = 3600,
  ST = ".agent-pm-kit",
  LOG = `${ST}/usage-log.jsonl`;
const WORK = createHash("sha256").update("uuid-work").digest("hex").slice(0, 12); // the key of ~/.claude-work
const nowS = () => Math.floor(Date.now() / 1000);
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const when = (t) => {
  const d = new Date(t * 1000),
    p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** One Claude reading at t; resets in hours from t. */
const reading = (acct, t, { used7 = 50, used5 = 10, reset7 = 84, reset5 = 2, ...more } = {}) => ({ t, acct, used5, reset5: t + reset5 * H, used7, reset: t + reset7 * H, ...more });

function status(h, ...args) {
  return call(h, "quota_status", args);
}
function call(h, name, args, extra = {}, opts = {}) {
  const [cmd, ...pre] = tool(name, PLUGIN, opts),
    env = { ...process.env, HOME: h.home, USERPROFILE: h.home, ...extra };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_THREAD_ID"]) delete env[k];
  const r = spawnSync(cmd, [...pre, ...args], { env, encoding: "utf8" });
  return { rc: r.status, err: r.stderr, lines: r.stdout.split(/\r?\n/).filter(Boolean), out: r.stdout };
}
const json = (h, ...args) => {
  const r = status(h, "--json", ...args);
  assert.equal(r.rc, 0, r.err);
  return Object.fromEntries(JSON.parse(r.out).map((x) => [x.acct, x]));
};
const near = (got, want, tol, what) => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got} vs ${want}`);

test("one line per account under its full key: states, rooms, label, resets; --platform, --json over every platform", () =>
  withHome((h) => {
    const t = nowS();
    h.write(".claude-work/.claude.json", JSON.stringify({ oauthAccount: { accountUuid: "uuid-work" } }));
    h.write(
      LOG,
      jsonl([
        reading(WORK, t, { used7: 52, used5: 88, reset7: 26.8 }), // 48 left over 15.95 % of the week = 3.01
        reading("aaaa00000001", t),
        reading("aaaa00000006", t), // one 7-character prefix, two accounts
        reading("cccc00000003", t - 1200, { used7: 20 }), // 20 min old: stale; 80 left / 49.8 % = 1.61
        reading("dddd00000004", t, { used7: 100 }),
        reading("eeee00000005", t, { used5: 100 }),
        reading("gggg00000007", t, { used7: 90, reset7: -1 }), // window over: nothing used, the whole week left
        { t, platform: "codex", acct: "codex", used5: 20, reset5: t + H, used7: 40, reset: t + 84 * H }, // 60 / 50 = 1.20
        { t, platform: "antigravity", group: "Claude and GPT models", window: "weekly", used_pct: 30, reset_t: t + 84 * H }, // 70 / 50 = 1.40
        { t, platform: "antigravity", group: "Claude and GPT models", window: "5h", used_pct: 5, reset_t: t + 2 * H },
      ]),
    );
    h.write(`${ST}/accounts.json`, JSON.stringify({ accounts: { [WORK]: { t3_provider: "prov_w" }, aaaa00000001: { policy: "burn" }, aaaa00000006: { policy: "stop" } } }));
    const r = status(h);
    assert.equal(r.rc, 0, r.err);
    const head = (key) => r.lines.find((l) => l.startsWith(key));
    assert.deepEqual(
      r.lines.map((l) => l.split(" ")[0]),
      [WORK, "aaaa00000001", "aaaa00000006", "cccc00000003", "dddd00000004", "eeee00000005", "gggg00000007"].sort(),
    );
    assert.equal(head(WORK), `${WORK} [work, prov_w] open room 3.01 left 48 % time-left 16 % used5 88 used7 52 r5 - %/h r7 - %/h now7 - %/h target 1.79 %/h clamp - %/h at-reset - % full - 7d reset ${when(t + 26.8 * H)} 5h reset ${when(t + 2 * H)}`); // target 48 / 26.8 h
    assert.match(head("aaaa00000001"), / first room 1\.00 left 50 % time-left 50 % used5 10 /);
    assert.match(head("aaaa00000006"), / closed stop room 1\.00 /);
    assert.match(head("cccc00000003"), / closed stale 20m room 1\.61 /);
    assert.match(head("dddd00000004"), / closed 7d full room 0\.00 left 0 % /);
    assert.match(head("eeee00000005"), / closed 5h full room 1\.00 .* bind5 7d reset /);
    assert.match(head("gggg00000007"), / open room 1\.00 left 100 % time-left 100 % /);
    assert.match(status(h, "--platform", "codex").lines[0], /^codex open room 1\.20 left 60 % time-left 50 % used5 20 /);
    assert.match(status(h, "--platform", "antigravity").lines[0], /^Claude and GPT models open room 1\.40 left 70 % time-left 50 % used5 5 /);
    const all = json(h);
    assert.equal(Object.keys(all).length, 9);
    assert.deepEqual([all[WORK].state, all.codex.platform, all["Claude and GPT models"].state], ["open", "codex", "open"]);
  }));

test("an early reset: the manager's reset_at, and a Claude bank that expires before the reset, replace the provider's; both are shown", () =>
  withHome((h) => {
    const t = nowS();
    h.write(LOG, jsonl([reading("aaaa00000001", t), reading("bbbb00000002", t, { banked: [t + 21 * H], banked_at: t })]));
    h.write(`${ST}/accounts.json`, JSON.stringify({ accounts: { aaaa00000001: { reset_at: t + 42 * H } } }));
    const [a, b] = status(h).lines;
    assert.ok(a.includes(" room 2.00 ") && a.endsWith(` 7d reset ${when(t + 42 * H)} (provider ${when(t + 84 * H)}) 5h reset ${when(t + 2 * H)}`), a); // 50 left / 25 %
    assert.ok(b.includes(" room 4.00 ") && b.includes(` 7d reset ${when(t + 21 * H)} (provider ${when(t + 84 * H)}) bank 1 redeem ${when(t + 21 * H)} (expires ${when(t + 21 * H)}) `), b); // 50 left / 12.5 %
  }));

// One plan: opus costs 0.5 %5h and 0.1 %7d per $, k 0.2, median task spread 2.
const FITS = { plans: { pro: { opus: { w5: 0.5, w7: 0.1 } } }, k75: { pro: { value: 0.2, lo: 0.2, hi: 0.2, n: 30 } }, tasks: [], ratio: 2, spread: 2 };
const opus = (t, id, output) => ({ type: "assistant", timestamp: new Date(t * 1000).toISOString(), requestId: id, message: { id, model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: output } } }); // $20 / MTok output

test("live estimate: spend since the last meter step, on a cold and a warm store; k caps the week by its 5 h windows", () =>
  withHome((h) => {
    const t = nowS(),
      A = "aaaa00000001";
    const at = (dt, used5, used7) => ({ t: t - dt, acct: A, used5, reset5: t + 2 * H, used7, reset: t + 84 * H });
    h.write(LOG, jsonl([at(1000, 39, 49), at(900, 40, 50), at(30, 40, 50)])); // both meters step at t - 950
    h.write(`${ST}/accounts.json`, JSON.stringify({ accounts: { [A]: { plan: "pro" } } }));
    h.write(`${ST}/routing/fits.json`, JSON.stringify(FITS));
    h.write(`${ST}/session-acct.jsonl`, jsonl([{ t: t - 5000, session_id: "s1", acct: A, cfg: ".claude" }]));
    h.write(".claude/projects/p/s1.jsonl", jsonl([opus(t - 2000, "before", 500_000), opus(t - 600, "after", 60_000)])); // $1.2 after the step: 0.6 %5h, 0.12 %7d
    for (const store of ["cold", "warm"]) {
      const { [A]: r } = json(h, "--platform", "claude");
      near(r.used5, 40.1, 1e-6, `${store} used5`); // 39.5 + 0.6
      near(r.used7, 49.62, 1e-6, `${store} used7`); // 49.5 + 0.2 x 0.6
      assert.deepEqual([r.meter5, r.err5, r.meter7, r.err7, r.k], [40, 0.25, 50, 0.25, 0.2]);
      near(r.cap7, 0.2 * (59.9 + (100 * 82) / 5), 0.1, `${store} cap7`); // k x (rest of this window + 82 h of further ones)
    }
    assert.match(status(h).lines[0], / used5 40 \(~40\.1\) used7 50 \(~49\.6\) /);
  }));

// a download is valid only with every shipped source, dated
const FETCHED = { fetched: "2026-12-01", source_date: "2026-12-01" };
const SOURCES = JSON.parse(fs.readFileSync(path.join(PLUGIN, "skills", "delegation-orchestrator", "data", "benchmarks.json"), "utf8")).sources.map((s) => ({ ...s, ...FETCHED }));

test("open dispatches: their cost less the meter's rise since the first began; a report, an outcome, 3 h of age end them; past 100 on the 5 h window the account closes", () =>
  withHome((h) => {
    const t = nowS(),
      accts = ["aaaa00000001", "bbbb00000002", "cccc00000003", "dddd00000004", "eeee00000005"];
    const cand = (budget) => ({ model: "opus", effort: "high", harness: "claude-code", budget });
    const row = (type, dt, task, acct, more) => ({ v: 1, type, t: t - dt, task, candidate: cand(acct), ...more });
    const sent = (dt, task, acct, id) => row("dispatch", dt, task, acct, { kind: "bounded", chain: [cand(acct)], session: null, id });
    h.write(
      LOG,
      jsonl(
        accts.flatMap((a) => [
          { ...reading(a, t - 1200, { used7: a === accts[0] ? 49 : 50, used5: a === accts[4] ? 65 : 10 }), reset: t + 84 * H, reset5: t + 2 * H },
          { ...reading(a, t, { used5: a === accts[4] ? 65 : 10 }), reset: t + 84 * H, reset5: t + 2 * H },
        ]),
      ),
    );
    h.write(`${ST}/accounts.json`, JSON.stringify({ accounts: Object.fromEntries(accts.map((a) => [a, { plan: "pro" }])) }));
    h.write(`${ST}/routing/fits.json`, JSON.stringify(FITS));
    h.write(`${ST}/routing/benchmarks.local.json`, JSON.stringify({ v: 1, sources: SOURCES, rows: [], cost: { licence: "CC-BY-4.0", attribution: "x", ...FETCHED, basis: "x", table: [{ model: "opus", effort: "high", cost_p50_usd: 20 }] } })); // x ratio 2 = $40: 4 %7d, 20 %5h, x spread 2 = 40 %5h
    h.write(
      `${ST}/routing/log.jsonl`,
      jsonl([sent(900, "one", accts[0], "d1"), sent(900, "two", accts[1], "d2"), row("report", 60, "two", accts[1], { id: "d2" }), sent(900, "three", accts[2], "d3"), row("outcome", 60, "three", accts[2], { outcome: "done", first: true }), sent(3.5 * H, "four", accts[3], "d4"), sent(900, "five", accts[4], "d5")]),
    );
    const r = json(h, "--platform", "claude");
    near(r[accts[0]].room, (50 - (4 - 1)) / 50, 0.002, "running, meter up 1 since"); // left 50, 84 h = half the week
    for (const a of accts.slice(1, 4)) near(r[a].room, 1, 0.002, a);
    assert.deepEqual([r[accts[0]].run5, r[accts[1]].run5, r[accts[4]].state], [40, 0, "closed 5h"]); // 65 + 40 > 100
  }));

test("nothing to read: exit 1; the missing log and the setup step on stderr; an unknown platform is refused", () =>
  withHome((h) => {
    const r = status(h);
    assert.deepEqual([r.rc, r.out], [1, ""]);
    assert.match(r.err, /no usage log at .*setup SKILL step 7/);
    assert.equal(status(h, "--platform", "other").rc, 2);
  }));

test("an Antigravity database this runtime cannot read is named on stderr, only where Antigravity is asked for", () =>
  withHome((h) => {
    h.write(".gemini/antigravity-cli/conversations/c1.db", "");
    const preload = h.write("no-sqlite.mjs", "process.getBuiltinModule = () => undefined;\n");
    assert.match(call(h, "quota_status", ["--platform", "antigravity"], {}, { preload }).err, /^antigravity: Antigravity usage not read: needs Node 22\.13\+ or bun with node:sqlite/);
    assert.doesNotMatch(call(h, "quota_status", ["--platform", "claude"], {}, { preload }).err, /Antigravity usage/);
  }));

test("quota_series: %/$ per interval above $3 with local and Pacific time, quartiles; antigravity: each changed reading; SINCE is required", () =>
  withHome((h) => {
    const t = Date.UTC(2026, 0, 10, 20) / 1000,
      A = "aaaa00000001"; // 12:00 in Los Angeles
    const agy = (dt, used_pct, reset_t) => ({ t: t + dt, platform: "antigravity", group: "Gemini Models", window: "weekly", used_pct, reset_t });
    h.write(LOG, jsonl([...[10, 15, 27, 29].map((used5, i) => ({ t: t + i * H, acct: A, used5, reset5: t + 4.5 * H, used7: 1, reset: t + 99 * H })), agy(0, 1.5, t + H), agy(60, 1.5, t + H), agy(120, 2.25, null), agy(180, 2.25, t + H)]));
    h.write(`${ST}/session-acct.jsonl`, jsonl([{ t: t - 5000, session_id: "s1", acct: A, cfg: ".claude" }]));
    h.write(".claude/projects/p/s1.jsonl", jsonl([opus(t + 600, "a", 250_000), opus(t + H + 600, "b", 500_000), opus(t + 2 * H + 600, "c", 100_000)])); // $5 for 5 %, $10 for 12 %, $2: below the floor
    const r = call(h, "quota_series", [String(t)]);
    assert.equal(r.rc, 0, r.err);
    assert.deepEqual(r.lines, [`${A} ${when(t)} local / 12:00 PT  $   5.0  +  5%  1.000 %/$`, `${A} ${when(t + H)} local / 13:00 PT  $  10.0  + 12%  1.200 %/$`, `${A} n 2 min 1.000 p25 1.000 median 1.200 p75 1.200 max 1.200`]);
    assert.deepEqual(call(h, "quota_series", ["--platform", "antigravity"]).lines, [
      `Gemini Models / weekly: 4 readings, latest 2.25 % used at ${when(t + 180)}, reset passed`,
      `  ${when(t)}    1.50 %  reset ${when(t + H)}`,
      `  ${when(t + 120)}    2.25 %  reset unknown`,
      `  ${when(t + 180)}    2.25 %  reset ${when(t + H)}`,
    ]);
    const none = call(h, "quota_series", []);
    assert.equal(none.rc, 2);
    assert.match(none.err, /SINCE is required/);
  }));

test("a plan whose limits changed: one line with factor and start, for the shown plans only, not in --json", () =>
  withHome((h) => {
    const t = nowS(),
      at = Math.floor(t) - 9 * H;
    h.write(LOG, jsonl([reading("aaaa00000001", t)]));
    h.write(`${ST}/accounts.json`, JSON.stringify({ accounts: { aaaa00000001: { plan: "max5x" } } }));
    h.write(`${ST}/routing/fits.json`, JSON.stringify({ written: t, level: { max5x: { factor: 0.533, since: at, n: 102 }, pro: { factor: 2, since: at, n: 20 } } }));
    const r = status(h);
    assert.deepEqual([r.rc, r.lines.slice(1)], [0, [`max5x: %/$ at 0.53 x its usual level since ${when(at)} (102 intervals): the limits changed, the weights follow`]]);
    assert.equal(Object.keys(json(h)).length, 1);
  }));

test("a failed scheduled fit is the last line, not in --json; none once fits.json is newer", () =>
  withHome((h) => {
    const t = nowS();
    h.write(LOG, jsonl([reading("aaaa00000001", t)]));
    h.write(`${ST}/cache/quota-sample/fit.log`, JSON.stringify({ t: t - 60, rc: 1, msg: "timeout after 9 s" }));
    const r = status(h);
    assert.deepEqual([r.rc, r.lines.length], [0, 2]);
    assert.match(r.lines[1], /^fits\.json missing \(no cost fit\); the last scheduled fit failed \d\d-\d\d \d\d:\d\d: timeout after 9 s: repair: node ".*quota_fit\.mjs" --write-fits$/);
    assert.equal(Object.keys(json(h)).length, 1);
    h.write(`${ST}/routing/fits.json`, JSON.stringify({ written: t }));
    assert.equal(status(h).lines.length, 1);
  }));

test("30d no-5h codex account: 30d labels, no used5=0, 30d full when exhausted", () =>
  withHome((h) => {
    const t = nowS(),
      W30 = 30 * 24 * H;
    h.write(LOG, jsonl([{ t: t - 60, platform: "codex", acct: "codex", no5h: true, used7: 40, reset: t + 15 * 24 * H, win7: W30, plan: "free" }]));
    const r = call(h, "quota_status", ["--platform", "codex"]);
    assert.equal(r.rc, 0, r.err);
    assert.match(r.lines[0], /^codex open room 1\.20 left 60 % time-left 50 % used5 - used7 40 .* target 0\.17 %\/h clamp - %\/h .* 30d reset \d\d-\d\d \d\d:\d\d 5h reset -$/);
    h.write(LOG, jsonl([{ t: t - 60, platform: "codex", acct: "codex", no5h: true, used7: 100, reset: t + 15 * 24 * H, win7: W30, plan: "free" }]));
    const full = call(h, "quota_status", ["--platform", "codex"]);
    assert.equal(full.rc, 0, full.err);
    assert.match(full.lines[0], /^codex closed 30d full /);
  }));
