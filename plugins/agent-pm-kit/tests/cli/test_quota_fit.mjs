// SPDX-License-Identifier: MIT
// quota_fit: weights per account and plan, cost per task, fits.json. Black-box through tests/tool.mjs, on a temp home whose meter moves by a known weight per $.
// Expected values come from the construction: opus output is $20 / MTok; plan max5x costs 0.5 % of the 5 h window and 0.05 % of the week per $, the account without a plan 2 % and 0.2 %.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const ST = ".agent-pm-kit", T = Date.UTC(2026, 0, 10, 20) / 1000, STEP = 1800, N = 24;
const A = "aaaa00000001", B = "bbbb00000002", U = "eeee00000005"; // A and B one plan, U unknown
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 1e-9 * Math.max(1, Math.abs(want)), `${what}: ${got} vs ${want}`);

const uvCache = process.env.UV_CACHE_DIR ?? spawnSync("uv", ["cache", "dir"], { encoding: "utf8" }).stdout?.trim(); // numpy: the host's cache, not a download into the temp home
function call(h, ...args) {
  const [cmd, ...pre] = tool("quota_fit"), env = { ...process.env, HOME: h.home, USERPROFILE: h.home, ...(uvCache && { UV_CACHE_DIR: uvCache }) };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_THREAD_ID"]) delete env[k];
  const r = spawnSync(cmd, [...pre, ...args], { env, encoding: "utf8" });
  return { rc: r.status, err: r.stderr, lines: r.stdout.split(/\r?\n/).filter(Boolean) };
}

/** Spend of interval i of an account in $; not constant, so a weight is not a mere ratio of means. */
const spent = (i) => 5 * (1 + (i % 4)); // 5, 10, 15, 20
const opus = (t, id, usd) => ({ type: "assistant", timestamp: new Date(t * 1000).toISOString(), requestId: `r${id}`, message: { id, model: "claude-opus-5-5", usage: { output_tokens: usd * 50_000 } } });
const TASKS = ["small", "middle", null, "large"]; // tasks of A's first intervals: $5, $10, (the manager's $15), $20

function fixture(h) {
  const rows = [], acct = [];
  for (const [ac, w5, w7] of [[A, 0.5, 0.05], [B, 0.5, 0.05], [U, 2, 0.2]]) {
    const main = [];
    let usd = 0;
    for (let i = 0; i <= N; i++) {
      rows.push({ t: T + i * STEP, acct: ac, used5: w5 * usd, reset5: T + 90 * STEP, used7: w7 * usd, reset: T + 300 * STEP });
      if (i === N) break;
      usd += spent(i);
      const response = opus(T + i * STEP + 600, `${ac}${i}`, spent(i)), task = ac === A ? TASKS[i] : undefined;
      if (!task) { main.push(response); continue; }
      h.write(`.claude/projects/p/w-${task}.jsonl`, jsonl([{ type: "user", message: { content: `Role: implementer\nTask: ${task}\nKind: bounded\n${task === "large" ? "Phase: plan\n" : ""}\nGo` } }, response]));
      acct.push({ t: T - 9, session_id: `w-${task}`, acct: A, cfg: ".claude", thread: "thread:delegated-task:1" });
    }
    h.write(`.claude/projects/p/main-${ac}.jsonl`, jsonl(main));
    acct.push({ t: T - 9, session_id: `main-${ac}`, acct: ac, cfg: ".claude", thread: "" });
  }
  h.write(`${ST}/usage-log.jsonl`, jsonl(rows.sort((x, y) => x.t - y.t)));
  h.write(`${ST}/session-acct.jsonl`, jsonl(acct));
  h.write(`${ST}/accounts.json`, JSON.stringify({ accounts: { [A]: { plan: "max5x" }, [B]: { plan: "Max 5x" } } }));
  const candidate = { model: "opus", effort: "high", harness: "claude-code", budget: A };
  h.write(`${ST}/routing/log.jsonl`, jsonl(TASKS.filter(Boolean).flatMap((task, i) => [
    { v: 1, type: "dispatch", t: T + i, task, kind: "bounded", candidate, chain: [candidate], session: null, id: `d${i}` }, { v: 1, type: "outcome", t: T + 900 + i, task, candidate, outcome: "done", first: true }])));
}

test("plain: a fit per account, one per plan, an unknown plan alone; --until and --week", () => withHome((h) => {
  fixture(h);
  const r = call(h);
  assert.equal(r.rc, 0, r.err);
  const fits = (lines) => lines.flatMap((l, i) => (l.startsWith("== ") ? [[l, lines.slice(i + 1).find((x) => x.startsWith("  opus: "))]] : []));
  const line = (w, inv, all) => `  opus: ${w} %/$  (10-90 %: ${w}..${w})  = ${inv} $/% (${inv}..${inv}), 100 % = $${all}`;
  assert.deepEqual(fits(r.lines), [
    [`== acct ${A}: 24 intervals`, line("0.500", "2.00", 200)], [`== acct ${B}: 24 intervals`, line("0.500", "2.00", 200)], [`== acct ${U}: 24 intervals`, line("2.000", "0.50", 50)],
    [`== pooled plan max5x (${A}, ${B}): 48 intervals`, line("0.500", "2.00", 200)], [`== unknown plan, not pooled: acct ${U}: 24 intervals`, line("2.000", "0.50", 50)],
  ]);
  const early = call(h, "--until", String(T + 12 * STEP), "--week"); // 12 intervals: under fit.min_intervals, so no account of its own
  assert.deepEqual(fits(early.lines), [[`== pooled plan max5x (${A}, ${B}): 24 intervals`, line("0.050", "20.00", 2000)], [`== unknown plan, not pooled: acct ${U}: 12 intervals`, line("0.200", "5.00", 500)]]);
}));

test("--by-task: $ and estimates per plan, kind, plan share; the rest is untagged", () => withHome((h) => {
  fixture(h);
  const r = call(h, "--by-task");
  assert.equal(r.rc, 0, r.err);
  const row = (name) => r.lines.find((l) => l.startsWith(`${name} `));
  assert.match(row("large"), /bounded +1 sess \$ +20\.00 +est 5h 10\.00 +7d 1\.00 +plan 100% .* opus-only +opus \$20\.00 \[5h 10\.00 7d 1\.00\]$/);
  assert.match(row("small"), /bounded +1 sess \$ +5\.00 +est 5h 2\.50 +7d 0\.25 +plan +0% /);
  assert.ok(r.lines.includes("  opus-only                  3 tasks   5h 5.00 / 5.83   7d 0.50 / 0.58")); // 2.5, 5, 10 %
  assert.ok(r.lines.some((l) => l.startsWith("coverage: tagged $35.00 of $600.00 (6% of $); untagged $565.00 in 2 sessions: 0 worker sessions"))); // 2 accounts x 6 x (5 + 10 + 15 + 20)
}));

test("--write-fits: weights of both windows, k75, task rows, size spread", () => withHome((h) => {
  fixture(h);
  const r = call(h, "--write-fits"), file = path.join(h.home, ST, "routing", "fits.json");
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.lines.at(-1), file);
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(doc.plans).sort(), ["max5x", `unknown-${U}`]);
  for (const [plan, n, w5] of [["max5x", 48, 0.5], [`unknown-${U}`, 24, 2]]) {
    assert.equal(doc.plans[plan].opus.n, n);
    for (const k of ["w5", "lo5", "hi5", "w7", "lo7", "hi7"]) near(doc.plans[plan].opus[k], k.endsWith("5") ? w5 : w5 / 10, `${plan} ${k}`);
    for (const k of ["value", "lo", "hi"]) near(doc.k75[plan][k], 0.1, `k75 ${plan} ${k}`);
  }
  assert.deepEqual(doc.tasks.map((t) => [t.task, t.kind, t.plan]), [["large", "bounded", "max5x"], ["middle", "bounded", "max5x"], ["small", "bounded", "max5x"]]);
  [20, 10, 5].forEach((usd, i) => { near(doc.tasks[i].usd.opus, usd, "usd"); near(doc.tasks[i].est5, usd / 2, "est5"); });
  assert.deepEqual([doc.window, doc.ratio, doc.spread.n], [1800, { value: null, n: 0 }, 1]); // no benchmark download
  near(doc.spread.value, 2, "spread"); // p80 of $5, 10, 20 = 20 over the median 10
}));

if (process.env.AGENT_PM_KIT_TEST_IMPL !== "py") test("a halved limit rate: fits.json and the reports hold the weights of today and name the change; est5 of an old task is today's", () => withHome((h) => {
  const n = 80, change = 50, rows = [], main = [];
  let u5 = 0;
  for (let i = 0; i <= n; i++) {
    rows.push({ t: T + i * STEP, acct: A, used5: u5, reset5: T + 90 * STEP, used7: u5 / 10, reset: T + 300 * STEP });
    if (i === n) break;
    u5 += (i < change ? 0.5 : 0.25) * spent(i);
    main.push(opus(T + i * STEP + 600, `m${i}`, spent(i)));
  }
  h.write(`${ST}/usage-log.jsonl`, jsonl(rows));
  h.write(".claude/projects/p/main.jsonl", jsonl(main.slice(1)));
  h.write(".claude/projects/p/w-first.jsonl", jsonl([{ type: "user", message: { content: "Role: implementer\nTask: first\nKind: bounded\n\nGo" } }, main[0]])); // $5, long before the change
  h.write(`${ST}/session-acct.jsonl`, jsonl(["main", "w-first"].map((session_id) => ({ t: T - 9, session_id, acct: A, cfg: ".claude", thread: session_id === "main" ? "" : "thread:delegated-task:1" }))));
  h.write(`${ST}/accounts.json`, JSON.stringify({ accounts: { [A]: { plan: "max5x" } } }));
  const r = call(h, "--write-fits"), doc = JSON.parse(fs.readFileSync(path.join(h.home, ST, "routing", "fits.json"), "utf8")), { opus: w } = doc.plans.max5x;
  assert.equal(r.rc, 0, r.err);
  for (const [k, want] of [["w5", 0.25], ["lo5", 0.25], ["hi5", 0.25], ["w7", 0.025], ["lo7", 0.025], ["hi7", 0.025]]) near(w[k], want, k);
  const { factor, ...rest } = doc.level.max5x;
  near(factor, 0.5, "factor");
  assert.deepEqual([Object.keys(doc.level), rest], [["max5x"], { since: T + change * STEP, n: n - change }]);
  near(doc.tasks[0].est5, 1.25, "est5"); // $5 at 0.25 %/$
  near(doc.k75.max5x.value, 0.1, "k75");
  const said = /^(acct aaaa00000001|pooled plan max5x \(aaaa00000001\)|max5x): %\/\$ at 0\.50 x its usual level since \d\d-\d\d \d\d:\d\d \(30 intervals\)/;
  assert.equal(r.lines.filter((l) => said.test(l)).length, 1);
  for (const [args, lines, weight] of [[[], 2, "  opus: 0.250 %/$"], [["--week"], 2, "  opus: 0.025 %/$"], [["--by-task"], 1, "weights %/$ (pooled, exclude=other, window 1800 s): 5h opus 0.250; 7d opus 0.025"]]) {
    const got = call(h, ...args).lines;
    assert.deepEqual([got.filter((l) => said.test(l)).length, got.filter((l) => l.startsWith(weight)).length], [lines, lines], args.join(" ") || "plain");
  }
}));

test("arguments: a bad value is refused with exit 2 and writes nothing", () => withHome((h) => {
  fixture(h);
  for (const args of [["--exclude", "all"], ["--platform", "claud"], ["--window", "x"], ["--by-task", "--platform", "codex"]]) assert.equal(call(h, "--write-fits", ...args).rc, 2, args.join(" "));
  assert.ok(!fs.existsSync(path.join(h.home, ST, "routing", "fits.json")));
}));
