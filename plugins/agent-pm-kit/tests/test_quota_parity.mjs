// SPDX-License-Identifier: MIT
// lib/quota/*.ts against the Python twins (quota_lib, quota_numeric) on one fixture home and one set of numeric cases. Temporary: leaves with the Python libraries.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import * as q from "../lib/quota/lib.ts";
import * as n from "../lib/quota/numeric.ts";
import { SOURCE_PLUGIN } from "./harness.mjs";

const T = 1_800_000_000, H = 3600, REL = 1e-9;
const iso = (t) => new Date(t * 1000).toISOString();
const rng = new n.Random(7), uniform = (a, b) => a + ((b - a) * rng.randrange(2 ** 31)) / 2 ** 31;

// ---- fixture home

const home = fs.mkdtempSync(path.join(os.tmpdir(), "quota-parity-")), state = path.join(home, ".agent-pm-kit"), codex = path.join(home, ".codex");
const old = Object.fromEntries(["HOME", "USERPROFILE", "CODEX_HOME", "CLAUDE_CONFIG_DIR"].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: codex });
delete process.env.CLAUDE_CONFIG_DIR;
after(() => {
  for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(home, { recursive: true, force: true });
});
function put(rel, rows, mtime = T + 9 * H) {
  const f = path.join(home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof rows === "string" ? rows : rows.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`).join(""));
  fs.utimesSync(f, mtime, mtime);
}

const user = (content, o = {}) => ({ type: "user", message: { content }, ...o });
const reply = (t, id, model, usage, o = {}) => ({ type: "assistant", timestamp: iso(t), requestId: `r${id}`, message: { id, model, usage }, ...o });
const use = (k) => ({ input_tokens: 10 + k, output_tokens: 1000 * k, cache_read_input_tokens: 40_000 * k, cache_creation_input_tokens: 900 * k, cache_creation: { ephemeral_1h_input_tokens: 700 * k } });
const BRIEF = "Role: implementer\nTask: port-it\nKind: bounded\nPhase: plan\n\n修正 the thing";
put(".claude/.claude.json", "{}");
put(".claude-two/.claude.json", "{}");
put(".claude/projects/C--w-proj/s-main.jsonl", [
  user("<command>x</command>"), user("meta", { isMeta: true }), user([{ type: "text", text: `  Hello ${"長😀".repeat(80)}` }]), { type: "summary", summary: "Sum" },
  reply(T + 10.123, "m1", "claude-opus-5-5", use(1)), reply(T + 20, "m2", "claude-haiku-5-5", use(3)), reply(T + 21, "m3", "gpt-x", use(1)), reply(T + 22, "m4", "claude-fable-5", {}),
  { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__t3-code__delegate_task", id: "tu1", input: { task: `${BRIEF} ` } }] } },
  user([{ type: "tool_result", tool_use_id: "tu1", content: [{ type: "text", text: '{"childThreadId": "thread:delegated-task:9"}' }] }]), "not json \"usage\"", '{"type":"assistant","usage"',
]);
put(".claude/projects/C--w-proj/s-main/subagents/agent-1.jsonl", [user(BRIEF), reply(T + 30, "m5", "claude-sonnet-5", use(2)), reply(T - 9 * H, "m0", "claude-sonnet-5", use(2))]);
put(".claude/projects/C--w-proj/s-resumed.jsonl", [reply(T + 10.123, "m1", "claude-opus-5-5", use(1)), { customTitle: "Mine" }, { type: "summary", summary: "Later" }, reply(T + 5 * H, "m6", "claude-opus-5-5", use(4))]);
put(".claude/projects/C--w-proj/s-child.jsonl", [user(`Act as the implementation sub-agent for this task.\n\n${BRIEF}`), reply(T + 40, "m7", "claude-opus-5-5", use(2))]);
put(".claude/projects/C--t-agent-pm-kit-tmp-1/s-probe.jsonl", [user(BRIEF), reply(T + 50, "m8", "claude-opus-5-5", use(1))]);
put(".claude/projects/C--w-proj/s-old.jsonl", [reply(T - 20 * H, "m9", "claude-opus-5-5", use(1))], T - 19 * H);
put(".claude-two/projects/C--w-two/s-two.jsonl", [user(BRIEF), reply(T + 60, "m10", "claude-fable-5-2", use(5))]);
put(".agent-pm-kit/quota-remote/box/abc/s-remote.jsonl", [reply(T + 70, "m11", "claude-opus-5-5", use(1))]);
put(".claude-two/history.jsonl", [{ sessionId: "s-two" }]);
put(".agent-pm-kit/session-acct.jsonl", [
  { t: T, session_id: "s-main", acct: "aaa", cfg: ".claude", thread: "" }, { t: T + 15, session_id: "s-main", acct: "bbb", cfg: ".claude" }, { t: T, session_id: "s-other", acct: "bbb", cfg: ".claude-two", thread: "thread:delegated-task:1" }]);
put(".agent-pm-kit/accounts.json", JSON.stringify({ accounts: { aaa: { plan: "Max 5x" }, bbb: { plan: "max-5x" }, codex: { plan: "pro" } } }));

const at = (t, type, payload) => ({ timestamp: iso(t), type, payload });
const spent = (t, turn, id, i, c, o) => at(t, "token_usage_record", { turn_id: turn, response_id: id, usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o } });
const rollout = (id, meta, prompt, rows) => [at(T, "session_meta", { id, cwd: ["", "w", "proj", ""].join(path.sep), ...meta }), at(T, "response_item", { type: "message", role: "user", content: [{ text: "# AGENTS.md instructions x" }, { text: prompt }] }), at(T, "turn_context", { turn_id: "t", model: "gpt-6.2-sol" }), ...rows];
put(".codex/auth.json", '{"auth_mode": "ChatGPT"}');
put(".codex/sessions/2027/01/rollout-1.jsonl", rollout("c1", {}, `[T3 Code: the agent in T3 thread "pm" sent this message, not the user.]\n\n${BRIEF}`, [spent(T + 5, "t", "x1", 300_000, 20_000, 999), spent(T + 6, "u", "x2", 5000, 100, 10), at(T + 7, "turn_context", { turn_id: "u", model: "codex-auto-review" }), spent(T + 8, "lost", "x3", 10, 0, 1)]));
put(".codex/archived_sessions/rollout-2.jsonl", rollout("c2", { source: { subagent: {} }, parent_thread_id: "c1", thread_source: "guardian_review" }, "You are a sub-agent", [spent(T + 5, "t", "x1", 300_000, 20_000, 999), spent(T + 9, "t", null, 70, 0, 7), spent(T + 9, "t", null, 70, 0, 7)]));

// usage log: 30 h of three series: a reset each 5 h, a refill, gaps
const log = [];
for (const [acct, platform, rate] of [["aaa", undefined, 7], ["bbb", undefined, 4], ["codex", "codex", 3]]) {
  let u5 = 0, u7 = 20, reset5 = T + 5 * H;
  for (let t = T; t < T + 30 * H; t += 60 + rng.randrange(40)) {
    if (rng.randrange(150) === 0) t += 40 * 60;
    if (t > reset5) { reset5 = t + 5 * H; u5 = 0; }
    u5 += uniform(0, rate / 15); u7 += uniform(0, 0.02);
    if (rng.randrange(700) === 0) u7 = 0;
    log.push({ t, ...(platform && { platform }), acct, used5: Math.floor(u5), reset5: reset5 + rng.randrange(60), used7: Math.floor(u7), reset: T + 90 * H + rng.randrange(60), ...(acct === "aaa" && { scoped: { Fable: Math.floor(u7) } }), ...(rng.randrange(50) === 0 && { banked: [T + 40 * H, T + 95 * H, T + 130 * H], banked_at: t - 2 * H }) });
  }
}
log.sort((a, b) => a.t - b.t);
for (const t of [T + 10, T + 900]) log.push({ t, platform: "antigravity", group: "Gemini Models", window: "weekly", used_pct: 1.5, reset_t: T + H }, { t, platform: "antigravity", group: "Gemini Models", window: "5h", used_pct: 2, reset_t: null });
put(".agent-pm-kit/usage-log.jsonl", [...log, { t: 1 }, "{torn"]);

// ---- numeric cases

const RISE = { opus: 0.31, sonnet: 0.12, haiku: 1.4 };
/** Intervals with a known weight per family, rounding noise and a few rises no local spend explains. */
const synthetic = (count, extra = {}) => Array.from({ length: count }, (_, i) => {
  const x = Object.fromEntries(Object.keys(RISE).filter(() => rng.randrange(3)).map((k) => [k, uniform(0, 12)]));
  const du = Math.max(0, Math.round(Object.entries(x).reduce((s, [k, v]) => s + RISE[k] * v, 0) + uniform(-1, 1)) + (i % 17 === 5 ? 25 : 0));
  return [T + i * 1800, T + (i + 1) * 1800, { ...x, ...(extra[i] ?? {}) }, du];
});
const base = synthetic(80);
const FITS = {
  plain: [base, {}], lsq: [base, { robust: false }], few: [synthetic(6), { boots: 50 }], none: [[], {}], cheap: [[[0, 1, { opus: 0.5 }, 9]], {}], tokens: [base, { minDollars: 0.05, exclude: [] }], both: [base, { exclude: ["other", "outlier"] }],
  // one family in two intervals only: most resamples hold a zero column (minimum norm)
  rare: [synthetic(40, { 3: { fable: 9 }, 30: { fable: 5 } }), { seed: 3 }],
  // two families always in one ratio: rank 1 of 2
  twins: [base.map(([a, b, x, du]) => [a, b, { opus: x.opus ?? 0, twin: 2 * (x.opus ?? 0) }, du]), { boots: 40 }],
};
const points = (count, step) => { let t = T; return Array.from({ length: count }, () => (t += uniform(0.2, 2) * step)); };
const tl = points(60, H), clock = points(70, H).map((t) => t % (24 * H)), day = Array.from({ length: 25 }, (_, i) => i * H);
const some = (v, a, b) => v.map(() => uniform(a, b));
const BANDS = {
  day: [clock, some(clock, 0.2, 2), some(clock, 1, 40), day, { period: 24 * H }], line: [tl, some(tl, 0.2, 2), some(tl, 1, 40), tl.map((t) => t + 600), {}],
  exact: [tl, tl.map(() => 1.5), some(tl, 1, 9), tl, {}], same: [[T, T, T, T + 2 * H], [1, 2, 4, 3], [1, 1, 2, 1], [T, T + H, T + 9 * H], {}], // three points at one time: singular systems
};
const RATIOS = { hours: [tl, some(tl, 0, 9), tl.map(() => rng.randrange(4)), tl], sparse: [tl, some(tl, 0, 9), tl.map((_, i) => (i % 9 ? 0 : 1)), tl] };
const LSTSQ = { zero: [[[1, 0, 2], [3, 0, 1], [2, 0, 5], [4, 0, 4]], [1, 2, 3, 4]], twin: [[[1, 2, 1], [3, 1, 3], [2, 7, 2], [4, 4, 4], [5, 1, 5]], [1, 2, 3, 4, 9]], wide: [[[1, 2, 3], [3, 1, 2]], [1, 2]], point: [[[0.5, 1], [0.7, 1.4], [0.1, 0.2]], [1, 5, 2]], full: [[[1, 2], [3, 1], [2, 7]], [1, 2, 3]] };
const BANKS = Array.from({ length: 200 }, () => {
  const banked = Array.from({ length: 1 + rng.randrange(4) }, () => T + uniform(-10, 200) * H).sort((a, b) => a - b), platform = rng.randrange(3) ? "claude" : "codex";
  const row = { platform, acct: "a", used7: rng.randrange(101), reset: T + uniform(-5, 168) * H, banked, banked_at: T - 3 * H };
  return [[{ ...row, t: T - 2 * H, used7: rng.randrange(101), reset: row.reset + (rng.randrange(4) ? 0 : -60 * H) }, { ...row, t: T - H }], rng.randrange(3) ? uniform(1, 12) : null];
});

// ---- the Python side, once

const PY = `
import json, sys
sys.path.insert(0, sys.argv[1])
import numpy as np, random
import quota_lib as q, quota_numeric as n
q.configure(enabled=False)
T, H = ${T}, 3600
job = json.load(sys.stdin)
usage = lambda u: {"recs": [list(r) for r in u[0]], "sess": {k: v for k, v in u[1].items()}, "left": u[2] if len(u) > 2 else {}}
ivs = lambda cs: [(a, b, x, du) for a, b, x, du in cs]
def fit(cs, o):
    kw = {"min_dollars" if k == "minDollars" else k: v for k, v in o.items()}
    res, rms, m, cond, flags, sigma = n.fit(ivs(cs), with_cond=True, with_flags=True, **kw)
    return {"res": res, "rms": rms, "n": m, "cond": cond, "flags": {i: {"kind": k, **info} for i, (k, _, info) in flags.items()}, "sigma": sigma}
rows, recs = {p: q.load_meters(p) for p in ("claude", "codex", "antigravity")}, {"claude": q.load_usage()[0], "codex": [r for r in q.codex_usage()[0] if r[4] is not None]}
def cut(p, **kw):
    sk = []
    return {"by": q.intervals_by_acct(rows[p], q.spend_buckets(recs[p]), skipped=sk, **kw), "skipped": sk}
draws = lambda s: (lambda r: [r.randrange(1 + i % 1000) for i in range(10_000)])(random.Random(s))
json.dump({
    "usage": {str(s): usage(q.load_usage(s)) for s in (0, T)}, "codex": {str(s): usage(q.codex_usage(s)) for s in (0, T + 6)}, "t3": usage(q.t3_usage("antigravity")),
    "meters": rows, "since": {p: q.load_meters(p, T + 20 * H) for p in rows}, "latest": {str(p): {k: [v["used"], v["reset"]] for k, v in q.latest_7d(["aaa", "bbb", "codex", "Gemini Models", "none"], platform=p).items()} for p in ("claude", None)},
    "intervals": [cut(p, **kw) for p in recs for kw in ({}, {"quota": "7d", "window": 7200}, {"clock": True})], "tokens": [[a, m, k, v] for a, b in q.token_buckets(recs["claude"]).items() for (m, k), v in b.items()],
    "spans": [len(q.last_span([r for r in rows["claude"] if r["acct"] == a], w)) for a in ("aaa", "bbb") for w in ("5h", "7d")], "plans": {k: len(v) for k, v in q.by_plan(rows["claude"] + rows["codex"] + rows["antigravity"], q.policies()).items()},
    "banks": [q.bank_plan(r, T, k) for r, k in job["banks"]], "draws": {str(s): draws(s) for s in (1, 2, 3)},
    "fits": {k: fit(*v) for k, v in job["fits"].items()}, "bands": {k: n.boot_band(*v[:4], **v[4]) for k, v in job["bands"].items()}, "ratios": {k: n.ratio_band(*v) for k, v in job["ratios"].items()},
    "lstsq": {k: n._lstsq_b(np.array([x], float), np.array([y], float))[0].tolist() for k, (x, y) in job["lstsq"].items()},
}, sys.stdout)
`;

async function t3Fixture() {
  const { DatabaseSync } = await import("node:sqlite");
  fs.mkdirSync(path.join(home, ".t3", "userdata"), { recursive: true });
  const db = new DatabaseSync(path.join(home, ".t3", "userdata", "statev2.sqlite")), p = "orchestration_v2_projection_";
  db.exec(`create table ${p}run_attempts (attempt_id, run_id, provider_instance_id); create table ${p}provider_turns (provider_turn_id, thread_id, run_attempt_id, started_at, completed_at, payload_json);
    create table ${p}runs (run_id, payload_json); create table ${p}threads (thread_id, title); create table ${p}messages (thread_id, role, created_at, payload_json);`);
  const add = (table, ...v) => db.prepare(`insert into ${p}${table} values (${v.map(() => "?").join(", ")})`).run(...v);
  [["thread:delegated-task:a%3Ab1", "gemini-4-neon", "complete"], ["t2", "gemini-9", "complete"], ["t2", "claude-x", "partial"], ["t3", null, "complete"]].forEach(([thread, model, usageStatus], i) => {
    add("run_attempts", `a${i}`, `r${i}`, "antigravity");
    add("runs", `r${i}`, JSON.stringify({ modelSelection: { model } }));
    add("provider_turns", `turn${i}`, thread, `a${i}`, iso(T + i), i === 2 ? null : iso(T + i + 30.5), JSON.stringify({ turnTokenUsage: { usageStatus, inputTokens: 1000 * (i + 1), outputTokens: 70, cachedInputTokens: 300, cacheCreationTokens: i } }));
  });
  add("threads", "t2", "Two");
  add("messages", "thread:delegated-task:a%3Ab1", "user", iso(T), JSON.stringify({ text: BRIEF }));
  db.close();
}
await t3Fixture();
const ran = spawnSync("uv", ["run", "--no-project", "--quiet", "--with", "numpy", "python", "-c", PY, path.join(SOURCE_PLUGIN, "skills", "delegation-orchestrator", "scripts")],
  { input: JSON.stringify({ banks: BANKS, fits: FITS, bands: BANDS, ratios: RATIOS, lstsq: LSTSQ }), encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1", UV_CACHE_DIR: old.UV_CACHE_DIR ?? spawnSync("uv", ["cache", "dir"], { encoding: "utf8", env: { ...process.env, ...old } }).stdout.trim() } });
assert.equal(ran.status, 0, ran.stderr);
const py = JSON.parse(ran.stdout);

/** Same shape and text; numbers within `rel`. */
function close(got, want, rel, at = "") {
  if (typeof want === "number" && typeof got === "number") return assert.ok(Math.abs(got - want) <= rel * Math.max(Math.abs(want), Math.abs(got)), `${at}: ${got} vs ${want}`);
  if (want === null || typeof want !== "object" || got === null || typeof got !== "object") return assert.deepEqual(got, want, at);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), at);
  for (const k of Object.keys(want)) close(got[k], want[k], rel, `${at}.${k}`);
}

const recsOf = (u) => u.recs.map((r) => [r.t, r.fam, r.path, r.tokens, r.usd, r.acct]);
function sameUsage(u, want, what) {
  assert.ok(want.recs.length > 0, what);
  assert.deepEqual(recsOf(u), want.recs, what);
  assert.deepEqual(u.left, want.left, what);
  assert.equal(u.unread, null, what);
  assert.deepEqual(Object.fromEntries(u.sessions), want.sess, what);
}

test("usage: records, sessions and accounts, whole and since", async () => {
  for (const round of ["cold", "warm"]) for (const s of [0, T]) sameUsage(await q.claudeUsage(s), py.usage[s], `claude ${round} ${s}`);
  for (const round of ["cold", "warm"]) for (const s of [0, T + 6]) sameUsage(await q.codexUsage(s), py.codex[s], `codex ${round} ${s}`);
  sameUsage(q.t3Usage(), py.t3, "t3");
});

test("usage log: meters, latest reading, spans, plans", () => {
  for (const p of ["claude", "codex", "antigravity"]) { assert.deepEqual(q.loadMeters(0, p), py.meters[p], p); assert.deepEqual(q.loadMeters(T + 20 * H, p), py.since[p], p); }
  for (const p of ["claude", null]) assert.deepEqual(Object.fromEntries(Object.entries(q.latest7d(["aaa", "bbb", "codex", "Gemini Models", "none"], p)).map(([k, v]) => [k, [v.used, v.reset]])), py.latest[p === null ? "None" : p]);
  const rows = q.loadMeters();
  assert.deepEqual(["aaa", "bbb"].flatMap((a) => ["5h", "7d"].map((w) => q.lastSpan(rows.filter((r) => r.acct === a), w).length)), py.spans);
  assert.deepEqual(Object.fromEntries([...q.byPlan([...rows, ...q.loadMeters(0, "codex"), ...q.loadMeters(0, "antigravity")], q.policies())].map(([k, v]) => [k, v.length])), py.plans);
});

test("intervals and token buckets", async () => {
  let i = 0;
  for (const p of ["claude", "codex"]) for (const o of [{}, { quota: "7d", window: 7200 }, { clock: true }]) {
    const got = q.intervalsByAcct(q.loadMeters(0, p), q.spendBuckets((await q.loadUsage(0, p)).recs), o), want = py.intervals[i++];
    close(Object.fromEntries(got.by), want.by, 1e-12, `${p} ${JSON.stringify(o)}`);
    assert.deepEqual(got.skipped.map((s) => [s.t0, s.t1, s.why, s.acct]), want.skipped);
    assert.ok(Object.values(want.by).flat().length > 5 && want.skipped.length > 0);
  }
  close([...q.tokenBuckets((await q.claudeUsage()).recs)].flatMap(([a, b]) => [...b].flatMap(([m, x]) => Object.entries(x).map(([k, v]) => [a, m, k, v]))), py.tokens, 1e-12);
});

test("bank plans", () => {
  close(BANKS.map(([rows, k]) => q.bankPlan(rows, T, k)), py.banks, REL);
  assert.ok(py.banks.filter(Boolean).length > 50);
});

test("random draws equal CPython's", () => {
  for (const s of [1, 2, 3]) { const r = new n.Random(s); assert.deepEqual(Array.from({ length: 10_000 }, (_, i) => r.randrange(1 + (i % 1000))), py.draws[s]); }
});

test("rank-deficient least squares: the minimum-norm answer", () => { for (const [k, [X, y]] of Object.entries(LSTSQ)) close(n.lstsq(X, y), py.lstsq[k], 1e-8, k); });

test("fits: weights, bands, flags, scale", () => {
  for (const [k, [ivs, o]] of Object.entries(FITS)) {
    const got = n.fit(ivs, o), flags = Object.fromEntries(Object.entries(got.flags).map(([i, { detail, ...f }]) => { assert.ok(detail); return [i, f]; }));
    const loose = k === "rare" || k === "twins" ? 1e-8 : REL, { cond, ...rest } = { ...got, flags }, { cond: pyCond, ...want } = py.fits[k];
    close(rest, want, loose, k);
    if (k !== "twins") close(cond, pyCond, loose, `${k}.cond`); // rank 1 of 2: both are rounding noise over 0
  }
  assert.deepEqual(new Set(Object.values(py.fits.plain.flags).map((f) => f.kind)), new Set(["other", "outlier"]));
});

test("trend bands", () => {
  const bands = (b) => [b.fit, b.lo, b.hi];
  for (const [k, v] of Object.entries(BANDS)) close(bands(n.bootBand(...v)), py.bands[k], REL, k);
  for (const [k, v] of Object.entries(RATIOS)) close(bands(n.ratioBand(...v)), py.ratios[k], REL, k);
  assert.ok(py.ratios.sparse[0].includes(null) && py.bands.same[0].includes(null));
});
