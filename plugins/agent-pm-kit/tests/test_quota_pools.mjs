// SPDX-License-Identifier: MIT
// lib/quota/*.ts and the account rows on one fixture home and one set of numeric cases, against fixtures/quota.json: what an independent implementation (numpy, CPython's random) gave for the same input.
// The fixture belongs to the inputs below, seeds included: a changed input needs new values. Paths in it: home = ~, forward slashes; numbers to 12 digits.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fitAll } from "../lib/quota/fit.ts";
import * as q from "../lib/quota/lib.ts";
import * as n from "../lib/quota/numeric.ts";
import * as pools from "../lib/quota/pool.ts";
import { PLATFORMS, accountRow, buildAccounts, readFits, running } from "../lib/routing/accounts.ts";
import { taskCosts } from "../lib/routing/bench.ts";
import { readRows } from "../lib/routing/log.ts";

process.env.TZ = "UTC"; // "today" and the hours of the day are local
const T = 1_800_000_000,
  H = 3600,
  REL = 1e-9;
const iso = (t) => new Date(t * 1000).toISOString();
const between = (r) => (a, b) => a + ((b - a) * r.randrange(2 ** 31)) / 2 ** 31;
const rng = new n.Random(7),
  uniform = between(rng);

// ---- fixture home

const home = fs.mkdtempSync(path.join(os.tmpdir(), "quota-pools-")),
  state = path.join(home, ".agent-pm-kit"),
  codex = path.join(home, ".codex");
const old = Object.fromEntries(["HOME", "USERPROFILE", "CODEX_HOME", "CLAUDE_CONFIG_DIR"].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: codex });
delete process.env.CLAUDE_CONFIG_DIR;
after(() => {
  for (const [k, v] of Object.entries(old))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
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
  user("<command>x</command>"),
  user("meta", { isMeta: true }),
  user([{ type: "text", text: `  Hello ${"長😀".repeat(80)}` }]),
  { type: "summary", summary: "Sum" },
  reply(T + 10.123, "m1", "claude-opus-5-5", use(1)),
  reply(T + 20, "m2", "claude-haiku-5-5", use(3)),
  reply(T + 21, "m3", "gpt-x", use(1)),
  reply(T + 22, "m4", "claude-fable-5", {}),
  { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__t3-code__delegate_task", id: "tu1", input: { task: `${BRIEF} ` } }] } },
  user([{ type: "tool_result", tool_use_id: "tu1", content: [{ type: "text", text: '{"childThreadId": "thread:delegated-task:9"}' }] }]),
  'not json "usage"',
  '{"type":"assistant","usage"',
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
  { t: T, session_id: "s-main", acct: "aaa", cfg: ".claude", thread: "" },
  { t: T + 15, session_id: "s-main", acct: "bbb", cfg: ".claude" },
  { t: T, session_id: "s-other", acct: "bbb", cfg: ".claude-two", thread: "thread:delegated-task:1" },
]);
put(".agent-pm-kit/accounts.json", JSON.stringify({ accounts: { aaa: { plan: "Max 5x" }, bbb: { plan: "max-5x" }, codex: { plan: "pro" } } }));

const at = (t, type, payload) => ({ timestamp: iso(t), type, payload });
const spent = (t, turn, id, i, c, o) => at(t, "token_usage_record", { turn_id: turn, response_id: id, usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o } });
const rollout = (id, meta, prompt, rows) => [
  at(T, "session_meta", { id, cwd: ["", "w", "proj", ""].join(path.sep), ...meta }),
  at(T, "response_item", { type: "message", role: "user", content: [{ text: "# AGENTS.md instructions x" }, { text: prompt }] }),
  at(T, "turn_context", { turn_id: "t", model: "gpt-6.2-sol" }),
  ...rows,
];
put(".codex/auth.json", '{"auth_mode": "ChatGPT"}');
put(
  ".codex/sessions/2027/01/rollout-1.jsonl",
  rollout("c1", {}, `[T3 Code: the agent in T3 thread "pm" sent this message, not the user.]\n\n${BRIEF}`, [spent(T + 5, "t", "x1", 300_000, 20_000, 999), spent(T + 6, "u", "x2", 5000, 100, 10), at(T + 7, "turn_context", { turn_id: "u", model: "codex-auto-review" }), spent(T + 8, "lost", "x3", 10, 0, 1)]),
);
put(".codex/archived_sessions/rollout-2.jsonl", rollout("c2", { source: { subagent: {} }, parent_thread_id: "c1", thread_source: "guardian_review" }, "You are a sub-agent", [spent(T + 5, "t", "x1", 300_000, 20_000, 999), spent(T + 9, "t", null, 70, 0, 7), spent(T + 9, "t", null, 70, 0, 7)]));

// usage log: 30 h of three series: a reset each 5 h, a refill, gaps
const log = [];
for (const [acct, platform, rate] of [
  ["aaa", undefined, 7],
  ["bbb", undefined, 4],
  ["codex", "codex", 3],
]) {
  let u5 = 0,
    u7 = 20,
    reset5 = T + 5 * H;
  for (let t = T; t < T + 30 * H; t += 60 + rng.randrange(40)) {
    if (rng.randrange(150) === 0) t += 40 * 60;
    if (t > reset5) {
      reset5 = t + 5 * H;
      u5 = 0;
    }
    u5 += uniform(0, rate / 15);
    u7 += uniform(0, 0.02);
    if (rng.randrange(700) === 0) u7 = 0;
    log.push({
      t,
      ...(platform && { platform }),
      acct,
      used5: Math.floor(u5),
      reset5: reset5 + rng.randrange(60),
      used7: Math.floor(u7),
      reset: T + 90 * H + rng.randrange(60),
      ...(acct === "aaa" && { scoped: { Fable: Math.floor(u7) } }),
      ...(rng.randrange(50) === 0 && { banked: [T + 40 * H, T + 95 * H, T + 130 * H], banked_at: t - 2 * H }),
    });
  }
}
log.sort((a, b) => a.t - b.t);
for (const t of [T + 10, T + 900]) log.push({ t, platform: "antigravity", group: "Gemini Models", window: "weekly", used_pct: 1.5, reset_t: T + H }, { t, platform: "antigravity", group: "Gemini Models", window: "5h", used_pct: 2, reset_t: null });
put(".agent-pm-kit/usage-log.jsonl", [...log, { t: 1 }, "{torn"]);

// spend dense enough for fits, on both accounts and on codex (some responses free, some unpriced), and a plan's stored weights with one open dispatch
const NOW = T + 30 * H,
  own = new n.Random(11),
  load = (from, step, row) => Array.from({ length: Math.floor((30 * H - from) / step) }, (_, i) => row(T + from + i * step, i));
for (const [acct, models] of [
  ["aaa", ["claude-opus-5-5", "claude-fable-5-2"]],
  ["bbb", ["claude-opus-5-5", "claude-sonnet-5"]],
]) {
  put(
    `.claude/projects/C--w-load/s-load-${acct}.jsonl`,
    load(0, 420, (t, i) => reply(t, `${acct}${i}`, models[i % 5 ? 0 : 1], use(5 + own.randrange(40)))),
    NOW,
  );
  fs.appendFileSync(path.join(state, "session-acct.jsonl"), `${JSON.stringify({ t: T, session_id: `s-load-${acct}`, acct, cfg: ".claude" })}\n`);
}
const turns = { sol: "gpt-6.2-sol", free: "codex-auto-review", odd: "gpt-0-none" };
put(
  ".codex/sessions/2027/01/rollout-3.jsonl",
  rollout("c3", {}, "hello", [...Object.entries(turns).map(([id, model]) => at(T, "turn_context", { turn_id: id, model })), ...load(60, 500, (t, i) => spent(t, i % 9 === 4 ? "free" : i % 23 === 7 ? "odd" : "sol", `y${i}`, 200_000 + 1000 * own.randrange(900), 90_000, 100 * own.randrange(90)))]),
  NOW,
);
const weight = (w5, w7) => ({ w5, w7 });
put(
  ".agent-pm-kit/routing/fits.json",
  JSON.stringify({
    plans: { max5x: { opus: weight(0.9, 0.15), sonnet: weight(0.5, 0.08), fable: weight(1.1, 0.3) }, "codex-pro": { sol: weight(0.4, 0.06) } },
    k75: { max5x: { value: 0.16, lo: 0.1, hi: 0.2, n: 9 }, "codex-pro": { value: 0.15, lo: 0.1, hi: 0.2, n: 5 } },
    tasks: [{ task: "old", kind: "bounded", usd: { opus: 12 } }],
    ratio: 2,
    spread: 1.7,
  }),
);
const cand = { model: "opus", effort: "high", harness: "claude-code", budget: "aaa" },
  sent = (t, task, id) => ({ v: 1, type: "dispatch", t, task, kind: "bounded", candidate: cand, chain: [cand], session: null, id });
put(".agent-pm-kit/routing/log.jsonl", [sent(NOW - 9 * H, "old", "d0"), { v: 1, type: "outcome", t: NOW - 8 * H, task: "old", candidate: cand, outcome: "done", first: true }, sent(NOW - 2 * H, "new", "d1")]);

// ---- numeric cases

const RISE = { opus: 0.31, sonnet: 0.12, haiku: 1.4 };
/** Intervals with a known weight per family, rounding noise and a few rises no local spend explains. */
const synthetic = (count, extra = {}) =>
  Array.from({ length: count }, (_, i) => {
    const x = Object.fromEntries(
      Object.keys(RISE)
        .filter(() => rng.randrange(3))
        .map((k) => [k, uniform(0, 12)]),
    );
    const du = Math.max(0, Math.round(Object.entries(x).reduce((s, [k, v]) => s + RISE[k] * v, 0) + uniform(-1, 1)) + (i % 17 === 5 ? 25 : 0));
    return [T + i * 1800, T + (i + 1) * 1800, { ...x, ...(extra[i] ?? {}) }, du];
  });
const base = synthetic(80);
const FITS = {
  plain: [base, {}],
  lsq: [base, { robust: false }],
  few: [synthetic(6), { boots: 50 }],
  none: [[], {}],
  cheap: [[[0, 1, { opus: 0.5 }, 9]], {}],
  tokens: [base, { minDollars: 0.05, exclude: [] }],
  both: [base, { exclude: ["other", "outlier"] }],
  // one family in two intervals only: most resamples hold a zero column (minimum norm)
  rare: [synthetic(40, { 3: { fable: 9 }, 30: { fable: 5 } }), { seed: 3 }],
  // two families always in one ratio: rank 1 of 2
  twins: [base.map(([a, b, x, du]) => [a, b, { opus: x.opus ?? 0, twin: 2 * (x.opus ?? 0) }, du]), { boots: 40 }],
};
// own draws: a thin stretch makes a band ill-conditioned, so its points must not move with the cases above
const bandRng = new n.Random(3),
  spread = between(bandRng);
const points = (count, step) => {
  let t = T;
  return Array.from({ length: count }, () => (t += spread(0.2, 2) * step));
};
const tl = points(60, H),
  clock = points(70, H).map((t) => t % (24 * H)),
  day = Array.from({ length: 25 }, (_, i) => i * H);
const some = (v, a, b) => v.map(() => spread(a, b));
const BANDS = {
  day: [clock, some(clock, 0.2, 2), some(clock, 1, 40), day, { period: 24 * H }],
  line: [tl, some(tl, 0.2, 2), some(tl, 1, 40), tl.map((t) => t + 600), {}],
  exact: [tl, tl.map(() => 1.5), some(tl, 1, 9), tl, {}],
  same: [[T, T, T, T + 2 * H], [1, 2, 4, 3], [1, 1, 2, 1], [T, T + H, T + 9 * H], {}], // three points at one time: singular systems
};
const RATIOS = { hours: [tl, some(tl, 0, 9), tl.map(() => bandRng.randrange(4)), tl], sparse: [tl, some(tl, 0, 9), tl.map((_, i) => (i % 9 ? 0 : 1)), tl] };
const LSTSQ = {
  zero: [
    [
      [1, 0, 2],
      [3, 0, 1],
      [2, 0, 5],
      [4, 0, 4],
    ],
    [1, 2, 3, 4],
  ],
  twin: [
    [
      [1, 2, 1],
      [3, 1, 3],
      [2, 7, 2],
      [4, 4, 4],
      [5, 1, 5],
    ],
    [1, 2, 3, 4, 9],
  ],
  wide: [
    [
      [1, 2, 3],
      [3, 1, 2],
    ],
    [1, 2],
  ],
  point: [
    [
      [0.5, 1],
      [0.7, 1.4],
      [0.1, 0.2],
    ],
    [1, 5, 2],
  ],
  full: [
    [
      [1, 2],
      [3, 1],
      [2, 7],
    ],
    [1, 2, 3],
  ],
};
async function antigravityFixture() {
  const { DatabaseSync } = await import("node:sqlite");
  const varint = (n) => {
    let v = BigInt(n);
    const out = [];
    do {
      let b = Number(v & 0x7fn);
      v >>= 7n;
      if (v) b |= 0x80;
      out.push(b);
    } while (v);
    return Buffer.from(out);
  };
  const pbV = (f, n) => Buffer.concat([varint((f << 3) | 0), varint(n)]);
  const pbB = (f, buf) => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
    return Buffer.concat([varint((f << 3) | 2), varint(b.length), b]);
  };
  const root = path.join(home, ".gemini", "antigravity-cli"),
    convDir = path.join(root, "conversations");
  fs.mkdirSync(convDir, { recursive: true });
  const sdb = new DatabaseSync(path.join(root, "conversation_summaries.db"));
  sdb.exec("create table conversation_summaries (conversation_id text primary key, title text, preview text, workspace_uris text, parent_conversation_id text, non_top_level integer, nesting_depth integer)");
  for (const [id, title] of [
    ["b1", ""],
    ["t2", "Two"],
    ["t3", ""],
  ])
    sdb.prepare("insert into conversation_summaries values (?, ?, '', '[\"file:///w/proj\"]', '', 0, 0)").run(id, title);
  sdb.close();
  for (const [id, ts, model, inp, first] of [
    ["b1", T + 30, "gemini-4-neon", 700, BRIEF],
    ["t2", T + 31, "gemini-9", 1700, ""],
    ["t3", T + 33, null, 3700, ""],
  ]) {
    const db = new DatabaseSync(path.join(convDir, `${id}.db`));
    db.exec("create table trajectory_metadata_blob (id text, data blob); create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
    if (first) db.prepare("insert into steps values (0, 14, ?, ?, 0)").run(pbB(1, pbV(1, T)), pbB(19, pbB(2, first)));
    db.prepare("insert into steps values (1, 5, ?, null, 0)").run(pbB(1, pbV(1, ts)));
    db.prepare("insert into gen_metadata values (1, ?)").run(pbB(1, Buffer.concat([model ? pbB(19, model) : Buffer.alloc(0), pbB(4, Buffer.concat([pbV(2, inp), pbV(3, 70), pbV(5, 300)]))])));
    db.close();
  }
}
await antigravityFixture();
const want = JSON.parse(fs.readFileSync(new URL("fixtures/quota.json", import.meta.url), "utf8"));
/** v with its paths as the fixture spells them, keys included; null-prototype and class objects become plain. */
const plain = (v) =>
  typeof v === "string"
    ? v.replaceAll(home, "~").replaceAll("\\", "/")
    : Array.isArray(v)
      ? v.map(plain)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .map(([k, x]) => [plain(k), plain(x)]),
          )
        : v;

/** Same shape and text; numbers within `rel`. */
function close(got, want, rel, at = "") {
  if (typeof want === "number" && typeof got === "number") return assert.ok(Math.abs(got - want) <= rel * Math.max(Math.abs(want), Math.abs(got)), `${at}: ${got} vs ${want}`);
  if (want === null || typeof want !== "object" || got === null || typeof got !== "object") return assert.deepEqual(got, want, at);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), at);
  for (const k of Object.keys(want)) close(got[k], want[k], rel, `${at}.${k}`);
}

const small = (file) => !/s-load|rollout-3/.test(file); // the bulk files feed the fits; their records are not in the fixture
function sameUsage(u, want, what) {
  assert.ok(want.recs.length > 0, what);
  assert.deepEqual(plain(u.recs.filter((r) => small(r.path)).map((r) => [r.t, r.fam, r.path, r.tokens, r.usd, r.acct])), want.recs, what);
  assert.equal(u.unread, null, what);
  assert.deepEqual(plain(Object.fromEntries([...u.sessions].filter(([k]) => small(k)))), want.sess, what);
}

test("usage: records, sessions and accounts, whole and since", async () => {
  for (const round of ["cold", "warm"]) for (const s of [0, T]) sameUsage(await q.claudeUsage(s), want.claude[s], `claude ${round} ${s}`);
  for (const round of ["cold", "warm"]) for (const s of [0, T + 6]) sameUsage(await q.codexUsage(s), want.codex[s], `codex ${round} ${s}`);
  for (const round of ["cold", "warm"]) sameUsage(q.antigravityUsage(), want.antigravity, `antigravity ${round}`);
});

test("random draws equal CPython's", () => {
  for (const s of [1, 2, 3]) {
    const r = new n.Random(s);
    assert.deepEqual(
      Array.from({ length: 10_000 }, (_, i) => r.randrange(1 + (i % 1000))).filter((_, i) => i % 500 === 499),
      want.draws[s],
    );
  }
});

test("rank-deficient least squares: the minimum-norm answer", () => {
  for (const [k, [X, y]] of Object.entries(LSTSQ)) close(n.lstsq(X, y), want.lstsq[k], 1e-8, k);
});

test("fits: weights, bands, flags, scale", () => {
  for (const [k, [ivs, o]] of Object.entries(FITS)) {
    const got = n.fit(ivs, o),
      flags = Object.fromEntries(
        Object.entries(got.flags).map(([i, { detail, ...f }]) => {
          assert.ok(detail);
          return [i, f];
        }),
      );
    const loose = k === "rare" || k === "twins" ? 1e-8 : REL,
      { cond, ...rest } = { ...got, flags },
      { cond: wantCond, ...others } = want.fits[k];
    close(rest, others, loose, k);
    if (k !== "twins") close(cond, wantCond, loose, `${k}.cond`); // rank 1 of 2: both are rounding noise over 0
  }
  assert.deepEqual(new Set(Object.values(want.fits.plain.flags).map((f) => f.kind)), new Set(["other", "outlier"]));
});

test("trend bands", () => {
  const bands = (b) => [b.fit, b.lo, b.hi];
  for (const [k, v] of Object.entries(BANDS)) close(bands(n.bootBand(...v)), want.bands[k], REL, k);
  for (const [k, v] of Object.entries(RATIOS)) close(bands(n.ratioBand(...v)), want.ratios[k], REL, k);
  assert.ok(want.ratios.sparse[0].includes(null) && want.bands.same[0].includes(null));
});

// ---- pools, series, account rows

const fitted = ({ res, rms, n: used, flags, sigma }) => ({ res, rms, n: used, flags: Object.fromEntries(Object.entries(flags).map(([i, f]) => [i, bare(f)])), sigma });
const bare = ({ detail, ...f }) => f,
  obj = (m, f = (v) => v) => Object.fromEntries([...m].map(([k, v]) => [k, f(v)])),
  list = ({ res, rms, n: used }) => [res, rms, used];
const terms = (v) => v.map((t) => [t.acct, t.fam, t.amount]).sort((a, b) => (`${a[0]} ${a[1]}` < `${b[0]} ${b[1]}` ? -1 : 1)),
  both = (f) => ({ "5h": f("5h"), "7d": f("7d") });
/** A TypeScript pool in the fixture's shape. */
function shape(d) {
  const { fits: f, ctx, totals: t, terms: x } = d,
    all = pools.termsOf(d.recs),
    models = [...new Set(d.recs.map((r) => r.fam))].sort();
  const free = (c) => c && { n: c.n, used: c.used, cond: c.cond, rms: c.rms, w: c.w, rule: c.rule },
    pair = (p) => [p.pairs, p.rise, p.mtok];
  return {
    key: [d.platform, d.plan],
    since: d.since,
    accts: d.accts,
    k: d.k,
    priced: d.priced,
    free: both((q5) => free(d.free[q5])),
    pairs: d.pairs ? both((k) => ({ A: pair(d.pairs[k].free), O: pair(d.pairs[k].other) })) : {},
    rules: d.rules,
    ref: ctx.ref,
    ratio: ctx.ratio,
    fitRatio: ctx.fitRatio,
    unp: both((k) => d.unpriced[k] && { ...d.unpriced[k], clean: obj(Object.entries(d.unpriced[k].clean), (c) => [c.row, c.n]) }),
    win: both((k) => ({ all: f[k].all, ivs: f[k].ivs, accts: f[k].accts, samples: f[k].samples, fit: fitted(f[k].fit), ls: list(f[k].ls), own: obj(f[k].own, (o) => list(o.fit)) })),
    hours: both((k) => {
      const h = d.hours[k];
      return { series: obj(h.series, (v) => v.map((o) => [o.t, o.usd, o.du])), flagged: obj(h.flagged), n: h.n, left: h.left, marked: h.marked.map((m) => [m.t0, m.t1, bare(m.flag), m.acct]) };
    }),
    est: both((k) => {
      const e = pools.estimate(ctx, k, all);
      return {
        value: e.value,
        bases: e.bases,
        resolved: d.accts.flatMap((ac) =>
          models.map((m) => {
            const r = pools.resolve(ctx, k, ac, m);
            return [r.row, r.basis, r.why];
          }),
        ),
        shares: pools.ownerShares(ctx, k, all).map((o) => [o.acct, o.value, o.why, o.few]),
      };
    }),
    fable: { direct: f.fable.direct, accts: f.fable.accts, rest: f.fable.rest, directFit: fitted(f.fable.directFit), restFit: fitted(f.fable.restFit) },
    forecasts: d.forecasts,
    excluded: d.excluded.map((e) => {
      const { kind = null, ...info } = e.flag ? bare(e.flag) : {};
      return [e.t0, e.t1, e.usd, e.du, e.tag, e.acct, e.window, kind, e.flag ? info : e.detail];
    }),
    share: [d.fableShare.n, d.fableShare.off],
    models: pools.modelSpend(d.recs, NOW),
    groups: obj(
      pools.spendGroups(d.recs, (r) => (r.fam === "sonnet" ? null : r.fam)),
      (g) => ({ n: g.n, usd: g.usd, tok: g.tok, utok: g.unpriced, nf: g.free }),
    ),
    totals: [obj(t.session, (v) => [v.usd, v.tok]), obj(t.scope, (v) => [v.usd, v.tok]), obj(t.machine, (v) => [v.usd, v.n, v.last])],
    terms: [obj(x.session, terms), obj(x.hour, terms), obj(x.scope, terms), terms(x.total), terms(x.today), x.todayUsd],
    toks: d.tokens,
  };
}
const inOrder = (v) =>
  v
    .map((e) => JSON.stringify(e.slice(0, 2).concat(e.slice(4, 7))) + "\u0000" + JSON.stringify(e))
    .sort()
    .map((e) => JSON.parse(e.split("\u0000")[1]));

test("report pools: fits, flags, hours, checks, weights, estimates, forecasts, totals", async () => {
  const got = plain((await pools.loadRun(pools.POOL_DEFAULTS, NOW)).map(shape));
  assert.deepEqual(
    got.map((d) => d.key),
    want.pools.map((d) => d.key),
  );
  for (const [i, pool] of want.pools.entries())
    for (const part of Object.keys(pool)) {
      const [a, b] = part === "excluded" ? [inOrder(got[i][part]), inOrder(pool[part])] : [got[i][part], pool[part]];
      close(a, b, 1e-8, `${pool.key[0]} ${part}`);
    }
  const [claude, codex] = want.pools; // the fixture reaches the paths it is there for
  const reached = { fable: claude.fable.direct.length > 5, owners: Object.keys(claude.win["5h"].own).length === 2, free: codex.free["5h"] !== null, unpriced: codex.unp["5h"] !== null, pairs: codex.pairs["5h"].A[0] > 0, excluded: new Set(want.pools.flatMap((d) => d.excluded.map((e) => e[4]))).size >= 5 };
  assert.deepEqual(
    Object.keys(reached).filter((k) => !reached[k]),
    [],
  );
});

test("fits.json: weights, bands, k75, task rows, cost ratio and spread, with the limits at one level", async () => {
  const {
      doc: { written, level, ...got },
    } = await fitAll({ since: 0, until: Infinity, window: 1800, exclude: "other" }),
    weights = want.stored;
  assert.deepEqual(level, {}); // the fixture's values know no level: only a plan at factor 1 compares
  assert.ok(written && Object.values(weights.plans).some((fams) => Object.values(fams).some((w) => w.w5 > 0 && w.w7 > 0)) && weights.tasks.length);
  close(plain(got), weights, 1e-8, "fits.json");
});

test("account rows at one time", async () => {
  const meters = Object.fromEntries(PLATFORMS.map((p) => [p, q.loadMeters(NOW - 24 * H, p)])),
    spend = {},
    fits = readFits();
  for (const p of ["claude", "codex"]) spend[p] = (await q.loadUsage(NOW - 24 * H, p)).recs;
  const accounts = buildAccounts(meters, NOW, fits, spend),
    run = running(accounts, readRows(), meters, fits, taskCosts(), NOW, spend);
  assert.ok(run.get("aaa").run7 > 0 && accounts.some((a) => a.week.err < 0.5));
  close(
    accounts.map((a) => {
      const { platform, ...row } = accountRow(a, run.get(a.acct) ?? { run7: 0, run5: 0, fable: 0 }, fits.spread);
      assert.ok(platform);
      return plain(row);
    }),
    want.rows,
    1e-7,
    "rows",
  ); // the fixture names the platform by the harness
});
