// SPDX-License-Identifier: MIT
// route: the pick, the board, trials, the offered models, the weekly refresh and its notices, through the command line on a temp home. Expected values are worked out by hand from the fixture numbers beside them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { OPTIONAL, SHIPPED } from "../../lib/routing/bench.ts";
import { PLUGIN, SOURCE_PLUGIN, withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const H = 3600,
  DAY = 24 * H,
  ST = ".agent-pm-kit",
  LOG = `${ST}/routing/log.jsonl`,
  CONFIG = `${ST}/delegation-orchestrator/config.json`,
  AGY = `${ST}/routing/agy-models.json`;
const nowS = () => Math.floor(Date.now() / 1000),
  day = (t = nowS()) => new Date(t * 1000).toISOString().slice(0, 10);
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const near = (got, want, what = "", tol = 1e-6) => assert.ok(typeof got === "number" && Math.abs(got - want) <= tol, `${what}: ${got} vs ${want}`);

// ---- fixture

/** "opus low[ harness]" -> [model, effort, harness]. */
const cell = (text) => {
  const [m, e, h] = text.split(" ");
  return [m, e, h ?? (m.startsWith("gpt") ? "codex" : m.startsWith("gemini") ? "antigravity" : "claude-code")];
};
const FC = "benchlm-frontiercode-2",
  ECI = "epoch-eci",
  STEER = "arena-agent-steering",
  ID = { opus: "claude-opus-5-5", haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5", fable: "claude-fable-5-2" };
/** The download: scores = {source: {cell: score}}, usd = $ per task by cell, arena = $ of the Arena table by "model effort". */
function download(scores, usd = {}, { arena, fetched = day() } = {}) {
  const dates = { fetched, source_date: fetched },
    sources = [...JSON.parse(fs.readFileSync(SHIPPED, "utf8")).sources, ...OPTIONAL.benchlm.sources].map((s) => ({ ...s, ...dates })),
    named = (text) => {
      const [m, effort, harness] = cell(text);
      return { model: ID[m] ?? m, effort, harness };
    };
  return {
    v: 1,
    optional: ["benchlm"],
    sources,
    rows: Object.entries(scores).flatMap(([source, t]) => Object.entries(t).map(([c, score]) => ({ ...named(c), source, source_name: "fixture", score, ci: null, licence: sources.find((s) => s.id === source).licence }))),
    task_cost: Object.entries(usd).map(([c, v]) => ({ ...named(c), source: FC, usd: v, per: "task" })),
    ...(arena && { cost: { licence: "CC-BY-4.0", attribution: "x", ...dates, basis: "x", table: Object.entries(arena).map(([c, v]) => ({ model: named(c).model, effort: named(c).effort, cost_p50_usd: v })) } }),
  };
}
// bounded and test open on the prior alone. Percent scores: odds 60 % = 1.5, 50 % = 1, 40 % = 2/3; the fallback cell (opus medium) passes at odds 9.
const LADDER = { "route.ladder": "bounded test / unknown" };
const SCORES = { "opus low": 60, "opus medium": 60, "haiku medium": 40, "haiku high": 40, "gpt-6-luna low": 50 },
  USD = { "opus low": 4, "opus medium": 6, "haiku high": 0.4, "gpt-6-luna low": 0.5 };
const w = (w5, w7) => ({ w5, w7 }),
  PLANS = { max5x: { opus: w(2, 0.2), haiku: w(2, 0.2), sonnet: w(2, 0.2), fable: w(2, 0.2) } };
const fits = (more = {}) => ({ written: nowS(), plans: PLANS, k75: {}, tasks: [], ratio: 2, spread: 1.5, ...more });
/** accounts: {key: {plan, policy, used7, used5, left_h, ...fields of the reading}}. */
function accounts(h, all) {
  const t = nowS();
  h.write(`${ST}/accounts.json`, { accounts: Object.fromEntries(Object.entries(all).map(([k, { plan = "max5x", policy = "pace" }]) => [k, { plan, policy }])) });
  h.write(`${ST}/usage-log.jsonl`, jsonl(Object.entries(all).map(([acct, { plan, policy, used7 = 20, used5 = 10, left_h = 84, ...more }]) => ({ t, acct, used7, reset: t + left_h * H, used5, reset5: t + H, ...more }))));
}
let ids = 0;
/** One attempt `ago` seconds back: "cell@budget", its rows; outcome null = still open. */
function attempt(project, text, kind, outcome, ago = DAY, { wall, task = `t${++ids}`, ...more } = {}) {
  const [c, budget = "a1"] = text.split("@"),
    [model, effort, harness] = cell(c),
    candidate = { model, effort, harness, budget },
    t = nowS() - ago,
    id = `i${++ids}`,
    base = { v: 1, task, candidate, project };
  return [
    { ...base, type: "dispatch", t, kind, chain: [candidate], session: null, id },
    ...(wall ? [{ ...base, type: "report", t: t + wall * 60, id }] : []),
    ...(outcome ? [{ ...base, type: "outcome", t: t + (wall ?? 1) * 60 + 1, outcome, ...(outcome === "done" ? { first: true } : { cause: "model" }), ...more }] : []),
  ];
}
const times = (n, f) => Array.from({ length: n }, f).flat();

const has = (dir, name) => ["", ".exe", ".cmd"].some((x) => fs.existsSync(path.join(dir, name + x)));
const PATH = (process.env.PATH ?? "")
  .split(path.delimiter)
  .filter((d) => !has(d, "agy") && !has(d, "grok"))
  .join(path.delimiter); // the host's agy and grok are never found
/** A temp home with one git project; agy's list is read and empty, so no command asks for it. */
const withRoute = (body) =>
  withHome((h) => {
    const repo = path.join(h.home, "proj");
    assert.equal(spawnSync("git", ["init", "-q", repo]).status, 0);
    h.write(AGY, { fetched: nowS(), models: [] });
    const project = repo.replaceAll("\\", "/"),
      env = { PATH, LOCALAPPDATA: h.home, CODEX_HOME: path.join(h.home, ".codex") };
    const r = {
      ...h,
      repo,
      project,
      env,
      preload: undefined,
      run(...args) {
        const [cmd, ...pre] = tool("route", PLUGIN, { preload: r.preload }),
          got = h.exec(cmd, [...pre, ...args], { extraEnv: env, cwd: repo });
        return { ...got, out: got.out.replaceAll("\r\n", "\n"), err: got.err.replaceAll("\r\n", "\n") };
      },
      ok(...args) {
        const got = r.run(...args);
        assert.equal(got.rc, 0, got.err);
        return got.out;
      },
      lines: (...args) =>
        r
          .ok(...args)
          .split("\n")
          .filter(Boolean),
      json: (...args) => JSON.parse(r.ok(...args, "--json")),
      config: (o) => h.write(CONFIG, { ...LADDER, ...o }),
      bench: (scores = { [FC]: SCORES }, usd = USD, o) => h.write(`${ST}/routing/benchmarks.local.json`, download(scores, usd, o)),
      fits: (more) => h.write(`${ST}/routing/fits.json`, fits(more)),
      log: (...rows) => h.write(LOG, jsonl(rows.flat(Infinity))),
      rows: () =>
        fs.existsSync(path.join(h.home, LOG))
          ? fs
              .readFileSync(path.join(h.home, LOG), "utf8")
              .split("\n")
              .filter(Boolean)
              .map((l) => JSON.parse(l))
          : [],
    };
    return body(r);
  });
/** Rows of a board by "model effort". */
const byCell = (board, kind = "bounded") => Object.fromEntries(board[kind].rows.map((x) => [x.cell.split(" ").slice(0, 2).join(" "), x]));

// ---- rank and board

const REPAIR = { fits: /quota_fit\.mjs"? --write-fits/, bench: /^no benchmark download \(no prior\): repair: .*bench_fetch\.mjs"? refresh$/m, agy: /^no offered list from antigravity .*route\.mjs"? offer --refresh$/m, quota: /^no quota readings \(quota unknown\); repair: \/agent-pm-kit:setup step 7$/m };

test("rank: the pick with its numbers, a line per account, one log row", () =>
  withRoute((h) => {
    h.config();
    h.bench();
    h.fits();
    accounts(h, { a1: {}, a2: { used7: 60 }, a3: { policy: "stop" } });
    h.write(`${ST}/accounts.json`, { accounts: { a1: { plan: "max5x" }, a2: { plan: "max5x", policy: "burn" }, a3: { plan: "max5x", policy: "stop", policy_end: "even", policy_until: nowS() + 84 * H } } }); // behind the even rate, but only the sampler drops a stop
    // opus low: $4 x ratio 2 x 0.2 = 1.6 %7d, x 2 = 16 %5h, x spread 1.5 = 24. Room: (40 - 1.6) / 50, (80 - 1.6) / 50; burn goes first
    const at = "opus low claude-code".padEnd(34),
      wall = "-".padStart(14);
    assert.deepEqual(h.lines("rank", "bounded").slice(-4), [
      "PICK opus low claude-code @a2: passes 0.90 (own 0.0/0.0, bar 0.82); most room 0.77 (40 % left, 50 % of the week left); cheapest there 1.60 %7d; 5h 10+0+24 of 100",
      `  ${"a2".padEnd(18)} ${at} room   0.77  5h   34  ${wall}  first`,
      `  ${"a1".padEnd(18)} ${at} room   1.57  5h   34  ${wall}  open`,
      `  ${"a3".padEnd(18)} ${at} room   1.57  5h   34  ${wall}  closed: stop`,
    ]);
    const [{ t, P, room, ...row }, ...more] = h.rows();
    assert.deepEqual([row, more], [{ v: 1, type: "pick", kind: "bounded", project: h.project, pick: { model: "opus", effort: "low", harness: "claude-code", budget: "a2" } }, []]);
    near(P, 0.9);
    near(room, 0.768, "room", 0.001);
    near(t, nowS(), "t", 60);
  }));

test("rank: nothing open -> PICK none and an empty pick row; a log that cannot be written keeps the pick", () =>
  withRoute((h) => {
    h.config();
    h.bench();
    h.fits();
    accounts(h, { a1: { policy: "stop" } });
    assert.ok(h.lines("rank", "bounded").includes("PICK none (bounded): no open account"));
    const [{ pick, P, room }] = h.rows();
    assert.deepEqual([pick, P, room], [null, null, null]);
    accounts(h, { a1: {} });
    const file = path.join(h.home, LOG),
      before = fs.readFileSync(file, "utf8");
    fs.chmodSync(file, 0o444);
    try {
      const got = h.run("rank", "bounded");
      assert.equal(got.rc, 0, got.err);
      assert.match(got.out, /^PICK opus low claude-code @a1: /m);
      assert.match(got.err, /routing log append failed/);
      assert.equal(fs.readFileSync(file, "utf8"), before);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  }));

test("rank: no open cell -> the fallback, or the first trusted model at the kind's effort when its own is off; keys it does not know are ignored", () =>
  withRoute((h) => {
    h.bench();
    h.fits();
    accounts(h, { a1: {} });
    h.config({ "route.pin": { design: "haiku max" }, "route.forbid": { x: { model: "gemini-4-carbon" } } }); // retired keys
    const design = h.json("rank", "design"); // on no rung, no own result; opus medium: $6 x 2 x 0.2 = 2.4 %7d
    assert.deepEqual([design.fallback_used, design.fallback, design.pick.cell, design.pick.replaces, design.accounts[0].closed], [true, "opus medium claude-code", "opus medium claude-code", null, "no open cell"]);
    near(design.pick.room, (80 - 2.4) / 50, "room", 0.001);
    near(design.pick.P, 0.9);
    h.config({ "route.trust": { opus: "off", sonnet: "max", haiku: "max" } }); // sonnet has no benchmark $: room without a cost
    assert.match(h.ok("rank", "design"), /^PICK sonnet medium claude-code @a1 \[fallback\] \[opus medium claude-code is off or not trusted: first trusted model on this account\]: passes 0\.90 \(own 0\.0\/0\.0, bar 0\.82\); most room 1\.60 \(80 % left, 50 % of the week left\); uncosted \(no fit\)$/m);
  }));

test("rank on a host with nothing: the fallback uncosted, each missing input with its repair", () =>
  withRoute((h) => {
    const out = h.ok("rank", "bounded");
    for (const re of [REPAIR.quota, REPAIR.bench, REPAIR.agy, /^no offered list from codex .*; repair: open codex once \(writes its models_cache\.json\)$/m, /^PICK opus medium claude-code @quota unknown: passes 0\.90 \(own 0\.0\/0\.0, bar 0\.82\); quota unknown; uncosted$/m]) assert.match(out, re);
    assert.deepEqual(
      h.rows().map((r) => [r.pick, r.room]),
      [[{ model: "opus", effort: "medium", harness: "claude-code", budget: "quota-unknown" }, null]],
    );
    accounts(h, { a1: {} });
    assert.match(h.ok("rank", "bounded"), REPAIR.fits);
  }));

test("rank without quota readings: one row per harness, the cheapest open cell by benchmark $; --providers narrows both", () =>
  withRoute((h) => {
    h.config();
    h.bench();
    const all = h.json("rank", "bounded"),
      codex = h.json("rank", "bounded", "--providers", "antigravity", "claude-code");
    assert.deepEqual([all.quota_unknown, all.pick.cell, all.pick.benchmark_usd, all.pick.quota_unknown, all.accounts.map((r) => r.harness).sort()], [true, "gpt-6-luna low codex", 0.5, true, ["antigravity", "claude-code", "codex"]]);
    assert.deepEqual([codex.pick.cell, codex.accounts.map((r) => r.harness).sort()], ["opus low claude-code", ["antigravity", "claude-code"]]);
  }));

test("rank: a note per model named, once, its first line that is no heading", () =>
  withRoute((h) => {
    h.config();
    h.bench();
    h.fits();
    accounts(h, { a1: {} });
    const file = (m) => path.join(h.state, "workers", "models", `${m}.md`),
      notes = () => h.json("rank", "bounded").notes;
    assert.deepEqual(notes(), []);
    h.write(`${ST}/workers/models/opus.md`, "\uFEFF# Heading\n\n  Useful summary  \nMore detail\n");
    assert.deepEqual(notes(), [{ model: "opus", summary: "Useful summary", path: file("opus") }]);
    assert.equal(h.lines("rank", "bounded").at(-1), `NOTE opus: Useful summary (${file("opus")})`);
    for (const bytes of ["# Heading\n\n", Buffer.from([0xff])]) {
      fs.writeFileSync(file("opus"), bytes);
      assert.deepEqual(notes(), []);
    }
  }));

test("rank: TRY names a cheaper cell that any shared source scores no lower", () =>
  withRoute((h) => {
    h.fits();
    accounts(h, { a1: {} });
    // the pick stays opus low, 1.6 %7d; sonnet and fable miss the bar on the kind's own source (40 % -> P 0.80) and are judged on the shared one
    const got = ({ eci = {}, usd = { "sonnet low": 1 }, config = {}, log = [] }) => {
      h.config(config);
      h.log(log);
      h.bench({ [FC]: { ...SCORES, "sonnet low": 40, "fable low": 40 }, [ECI]: { "opus low": 150, "haiku low": 140, ...eci } }, { "opus low": 4, "opus medium": 6, ...usd });
      const line = h.lines("rank", "bounded").filter((l) => l.startsWith("TRY "));
      assert.ok(line.length <= 1);
      return line[0] ?? null;
    };
    const sonnet = (effort, eci, cost, own = 0) => `TRY sonnet ${effort} claude-code instead of opus low claude-code: eci ${eci} vs 150, ${cost}, own results ${own} vs 0 (not open: effort not opened)`,
      high = { "sonnet high": 1 };
    assert.equal(got({ eci: { "sonnet low": 151 } }), sonnet("low", 151, "0.40 vs 1.60 %7d")); // $1 x 2 x 0.2
    assert.equal(got({ eci: { "sonnet low": 150 } }), sonnet("low", 150, "0.40 vs 1.60 %7d"));
    assert.equal(got({ eci: { "sonnet low": 149 } }), null);
    assert.equal(got({ eci: { "sonnet low": 151 }, usd: { "sonnet low": 3.3 } }), null); // 1.32 of 1.60 = 82 %, over 80
    assert.equal(got({ eci: { "sonnet low": 151 }, usd: {} }), sonnet("low", 151, "cost unknown"));
    assert.equal(got({ eci: { "sonnet low": 150 }, usd: {} }), null); // unpriced: strictly higher
    assert.equal(got({ eci: { "sonnet medium": 150 } }), sonnet("low", 150, "0.40 vs 1.60 %7d")); // the lowest effort needs no measured score of its own
    assert.equal(got({ eci: { "sonnet medium": 150 }, usd: high }), null); // a higher one does
    assert.equal(got({ eci: { "sonnet high": 150 }, usd: high }), sonnet("high", 150, "0.40 vs 1.60 %7d"));
    assert.equal(got({ eci: { "sonnet low": 151 }, config: { "route.trust": { opus: "max", haiku: "max", sonnet: "off" } } }), null);
    assert.equal(got({ eci: { "sonnet low": 151 }, log: times(2, () => attempt(h.project, "sonnet low", "bounded", "fail")) }), null); // P = 2.4 / 5
    assert.equal(got({ eci: { "sonnet low": 151 }, log: times(5, () => attempt(h.project, "sonnet medium", "bounded", "fail")) }), null); // five own results settle the model
    // two candidates: the larger saving first
    assert.match(got({ eci: { "sonnet low": 150, "haiku low": 140, "fable low": 155 }, usd: { "sonnet low": 1, "fable low": 2 } }), /^TRY sonnet low /);
  }));

test("rank: quota left over takes the fastest timed cell; wall times on every row", () =>
  withRoute((h) => {
    h.config();
    h.bench();
    h.fits({ k75: { max5x: { value: 0.16, lo: 0.16, hi: 0.16, n: 10 } } });
    // An hour ago 0 % / 19 %, now 10 % / 20 %, no spend since the step: read as its lower edge, 9.5 %. The 5 h window ends in 5 h, the week in 10 h: 9.5 %/h of the 5 h window x 0.16 = 1.52 %/h of the week.
    // The two windows left can take 0.16 x (90.5 + 100) = 30.5 %, over 10 h = 3.05 %/h; at the present pace 0.16 x (47.5 + 47.5) = 15.2 %.
    const readings = (n) => {
      const t = nowS();
      h.write(
        `${ST}/usage-log.jsonl`,
        jsonl(
          [
            { t: t - H, acct: "a1", used5: 0, reset5: t + 5 * H, used7: 19, reset: t + 10 * H },
            { t, acct: "a1", used5: 10, reset5: t + 5 * H, used7: 20, reset: t + 10 * H },
          ].slice(n),
        ),
      );
    };
    const run = (low, medium, n = 0) => {
      readings(n);
      h.log(...low.map((wall) => attempt(h.project, "opus low", "bounded", "done", DAY, { wall })), ...medium.map((wall) => attempt(h.project, "opus medium", "bounded", "done", DAY, { wall })));
      return h.lines("rank", "bounded").map((l) => l.replace(/now7 1\.5[012] %\/h < clamp7 3\.0[56] /, "now7 1.52 %/h < clamp7 3.05 "));
    }; // the rates move with the seconds the run takes
    h.write(`${ST}/accounts.json`, { accounts: { a1: { plan: "max5x", policy: "pace" } } });
    const at = "SURPLUS a1: at reset 15 % of 30 % (now7 1.52 %/h < clamp7 3.05 %/h): ",
      last = () => h.rows().at(-1).surplus;
    // prior = the geometric mean of all six = 40; low (40 x 80^3)^(1/4) = 67.3, medium (40 x 20^3)^(1/4) = 23.8
    const timed = run([80, 80, 80], [20, 20, 20]);
    assert.ok(timed.includes(`${at}opus medium claude-code 24 min (n 3) vs cheapest opus low claude-code 67 min`), timed.join("\n"));
    assert.match(timed.join("\n"), /^PICK opus medium claude-code @a1: .*; fastest there 2\.40 %7d;/m);
    assert.match(timed.at(-1), /^ {2}a1 +opus medium claude-code .* {4}t 24 m \(3\) {2}open$/);
    assert.deepEqual(last(), { basis: "wall", n: 3 });
    const board = byCell(h.json("board", "bounded")),
      text = h.lines("board", "bounded");
    assert.deepEqual(
      ["opus low", "opus medium", "haiku high"].map((c) => [board[c].wall_n, board[c].wall_src]),
      [
        [3, "both 3"],
        [3, "both 3"],
        [0, "prior"],
      ],
    );
    near(board["haiku high"].wall_min, 40);
    assert.match(
      text.find((l) => /^ +haiku +high /.test(l)),
      / ~t 40 m \(prior\) /,
    );
    // One medium result leaves it estimated at 34 min; measured low is 73 min, passes more often and costs less, so it dominates medium.
    const dominated = run([80, 80, 80], [20]);
    assert.ok(dominated.includes(`${at}opus low claude-code 73 min (n 3) vs cheapest opus low claude-code 73 min`), dominated.join("\n"));
    assert.match(dominated.join("\n"), /^PICK opus low claude-code @a1: /m);
    assert.deepEqual(last(), { basis: "wall", n: 3 });
    assert.ok(run([null], [null]).includes(`${at}opus low claude-code (no timed cell)`));
    assert.deepEqual(last(), { basis: "no timed cell", n: 0 });
    const plain = run([80, 80, 80], [20, 20, 20], 1); // one reading, no rate -> no surplus: the cheapest
    assert.match(plain.join("\n"), /^PICK opus low claude-code @a1: /m);
    assert.ok(!plain.some((l) => l.startsWith("SURPLUS")) && last() === undefined);
  }));

test("board: wall times count done tasks with a report only, per cell and kind", () =>
  withRoute((h) => {
    h.config();
    const a = (outcome, more) => attempt(h.project, "opus low", "bounded", outcome, DAY, more);
    h.log(a("done", { wall: 10 }), a("done", { wall: 40 }), a("fail", { wall: 100 }), a("abandoned", { wall: 100, cause: undefined }), a(null, { wall: 100 }), a("done"));
    const board = h.json("board"),
      low = (kind) => byCell(board, kind)["opus low"]; // (10 x 40)^(1/2) = 20; (20 x 10 x 40)^(1/3) = 20
    for (const [row, n, src] of [
      [low("bounded"), 2, "both 2"],
      [low("test"), 0, "prior"],
    ]) {
      near(row.wall_min, 20);
      assert.deepEqual([row.wall_n, row.wall_src], [n, src]);
    }
  }));

test("board: the prior by its source; scores, costs and states as printed", () =>
  withRoute((h) => {
    h.config({ "route.ladder": "bounded test design / unknown", "route.trust": { opus: "max", haiku: "max", sonnet: "low", fable: "off", "gpt-6-luna": "max", "gemini-4-neon": "low" } });
    h.bench({ [FC]: { "opus medium": 60, "haiku medium": 40, "gpt-6-luna low any": 50 }, [ECI]: { "opus default": 160, "haiku default": 140, "sonnet default": 150 }, [STEER]: { "opus high any": 0.15, "haiku high any": 0.05 } }, { "opus low": 4 }, { arena: { "opus low": 9, "haiku high": 0.55 } });
    h.fits({ tasks: [{ task: "own", kind: "bounded", usd: { haiku: 17.6 } }] });
    h.log(attempt(h.project, "haiku high", "bounded", "done", DAY, { task: "own" }));
    const board = h.json("board"),
      b = byCell(board),
      d = byCell(board, "design");
    assert.deepEqual(
      ["opus medium", "opus low", "gpt-6-luna low", "sonnet low", "gemini-4-neon low"].map((c) => b[c].prior),
      [FC, `${FC}~`, FC, `fallback:${ECI}`, "none"],
    );
    assert.deepEqual([d["opus high"].prior, d["gpt-6-luna low"].prior, d["sonnet low"].prior, byCell(board, "review")["opus high"].prior], [STEER, "none", `fallback:${ECI}`, "none"]);
    // odds 9 at the fallback cell's score; 50 % -> 9 x 1 / 1.5 = 6; sonnet halfway between the anchors: z 0, as 50 %
    near(b["opus low"].P, 0.9);
    near(b["gpt-6-luna low"].P, 6 / 7);
    near(b["sonnet low"].P, 6 / 7);
    near(b["haiku high"].P, (3 * 0.8 + 1) / 4); // 40 % -> odds 4
    near(d["haiku high"].P, 1 / (1 + Math.exp(0.94) / 9)); // the anchors lie 0.94 apart on a linear source
    // Arena haiku high scales to 0.55 x 4/9 = 0.24444; ratio 2 gives 0.48889, blended with own 17.6 at n0 3 -> 1.19753.
    assert.deepEqual(
      [
        [b["opus low"].benchmark_usd, b["opus low"].usd, b["opus low"].cost],
        [b["haiku high"].benchmark_usd, b["haiku high"].cost, b["haiku high"].own_cost_n],
        [b["haiku low"].usd, b["haiku low"].cost],
      ],
      [
        [4, 8, "bench"],
        [(0.55 * 4) / 9, "both 1", 1],
        [null, "cost unknown"],
      ],
    );
    near(b["haiku high"].usd, (((0.55 * 4) / 9) * 2) ** (3 / 4) * 17.6 ** (1 / 4));
    near(byCell(board, "test")["haiku high"].usd, ((0.55 * 4) / 9) * 2);
    near(b["haiku high"].costs.max5x.pct7d, (((0.55 * 4) / 9) * 2) ** (3 / 4) * 17.6 ** (1 / 4) * 0.2);
    assert.equal(byCell(board, "test")["haiku high"].cost, "arena");
    assert.deepEqual([b["fable low"].state, b["haiku high"].state, b["sonnet medium"], b["opus low"].effort_measured, b["opus medium"].effort_measured], ["not open: off", "open", undefined, false, true]);
    const text = h.lines("board", "bounded");
    assert.equal(text[0], "bounded (bar 0.82; fallback opus medium claude-code)");
    assert.match(text[1], /^ {2}MODEL +EFFORT +HARNESS +P +OWN P\/F +BENCH \$ +STD \$ +OWN N +TIME {2}%7D by plan \/ scores \/ prior \/ state$/);
    assert.match(
      text.find((l) => /^ +haiku +high /.test(l)),
      /^ {2}haiku +high +claude-code +0\.85 +1\.0\/0\.0 +\$0\.2444 +\$1\.1975 +1 +- {2}max5x 0\.24; arena-agent-steering 0\.05, epoch-eci 140, benchlm-frontiercode-2 40; benchlm-frontiercode-2~; /,
    );
    assert.equal(h.rows().length, 2); // reads only
  }));

test("board: own results by weight; a climb needs the rung below, also at climb_n 0", () =>
  withRoute((h) => {
    const a = (outcome, more, kind = "test") => attempt(h.project, "gemini-4-neon low", kind, outcome, DAY, more),
      ladder = (n) => h.config({ "route.ladder": "test / bounded", "route.climb_n": n, "route.trust": { opus: "max", haiku: "max", "gemini-4-neon": "max" } });
    h.bench({ [FC]: { ...SCORES, "gemini-4-neon low": 60 } }, { "gemini-4-neon low": 1 });
    const none = (n) => {
      ladder(n);
      return byCell(h.json("board", "bounded"))["gemini-4-neon low"].state;
    };
    assert.equal(none(0), "not open: climb not met");
    // an old done row carries no "first" and counts 12/14 of a pass; of the misses only the model's own count
    const closed = [a("done", { first: undefined }), ...times(6, () => [a("done")]), a("fail"), a("fail", { cause: "brief" }), a("fail", { cause: "outside" }), a("abandoned", { cause: undefined }), a(null)];
    h.log(...closed, a("done").slice(1)); // the last has no dispatch: no kind
    const row = byCell(h.json("board", "test"), "test")["gemini-4-neon low"];
    near(row.pass_weight, 6 + 12 / 14);
    near(row.fail_weight, 1 + 2 / 14);
    assert.deepEqual([none(8), none(9)], ["open", "not open: climb not met"]); // 6.86 of 8 = 0.857
  }));

test("rank: running work is charged less the meter's rise since it began; Fable's on its own meter", () =>
  withRoute((h) => {
    h.config();
    h.bench({ [FC]: { ...SCORES, "fable low": 60 } }, { ...USD, "fable low": 4 });
    h.fits();
    const t = nowS(),
      at = 84 * H,
      open = (c, budget) => attempt(h.project, `${c}@${budget}`, "bounded", null, 600); // opus low and fable low: 1.6 %7d each
    const readings = (all) => {
      h.write(`${ST}/accounts.json`, { accounts: Object.fromEntries(Object.keys(all).map((k) => [k, { plan: "max5x" }])) });
      h.write(`${ST}/usage-log.jsonl`, jsonl(Object.entries(all).flatMap(([acct, v]) => v.map(([ago, used7, more]) => ({ t: t - ago, acct, used7, reset: t + at, used5: 1, reset5: t + H, ...more })))));
      return Object.fromEntries(h.json("rank", "bounded", "--providers", "claude-code").accounts.map((r) => [r.acct, r]));
    };
    h.log(...["still", "jitter", "moved", "refill"].map((a) => open("opus low", a)));
    const got = readings({
      still: [
        [700, 20],
        [10, 20],
      ],
      jitter: [
        [700, 20],
        [10, 21, { reset: t + at + 60 }],
      ],
      moved: [
        [700, 20],
        [10, 21, { reset: t + at + 300 }],
      ],
      refill: [
        [700, 97],
        [200, 0],
        [10, 1],
      ],
    });
    near(got.still.room, (80 - 1.6 - 1.6) / 50, "no rise", 0.002);
    near(got.jitter.room, (79 - 0.6 - 1.6) / 50, "one up", 0.002);
    near(got.moved.room, (79 - 1.6) / 50, "a new window: all it shows is the rise", 0.002);
    near(got.refill.room, (99 - 0.6 - 1.6) / 50, "refilled: what it shows since", 0.002);
    // Fable's cap is half the week, 1 %7d = 2 % of it. Meter 40 -> 42 = 1 %7d: 0.6 still runs; refilled, 1 % = 0.5: 1.1 still runs
    h.config({ "route.trust": { opus: "off", sonnet: "off", haiku: "off", fable: "max" } });
    h.log(open("fable low", "cap"), open("fable low", "again"));
    const fable = (v) => ({ scoped: { Fable: v } }),
      own = readings({
        cap: [
          [700, 20, fable(40)],
          [10, 21, fable(42)],
        ],
        again: [
          [700, 97, fable(60)],
          [200, 0, fable(0)],
          [10, 0, fable(1)],
        ],
      });
    assert.deepEqual([own.cap.cell, own.cap.used7], ["fable low claude-code", 42]);
    near(own.cap.room, (58 - 2 * (0.6 + 1.6)) / 50, "Fable's meter", 0.002);
    near(own.again.room, (99 - 2 * (1.1 + 1.6)) / 50, "Fable's meter refilled", 0.002);
  }));

// ---- the offered models and the weekly refresh

const AGY_OUT = ["Fetching available models...", "gemini-3.8-neon-high\tOld", "gemini-4-neon-high\tNeon (High)", "gemini-4-neon-xhigh\tNeon (XHigh)", "gemini-pro-orchestrator-neon\tOrchestrator", "gemini-pro-orchestrator\tOrchestrator", "claude-opus-5-5-low\tOpus", ""].join("\n"); // agy 1.5.16: '<id>\t<label>', a line per effort
/** Installs a fake agy that prints `out` and exits rc -> its calls so far, one argv each. */
function fakeAgy(h, out, rc = 0) {
  const js = h.write("agy/agy.mjs", `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(path.join(h.home, "agy", "calls"))}, JSON.stringify(process.argv.slice(2)) + "\\n");\nprocess.stdout.write(${JSON.stringify(out)});\nprocess.exitCode = ${rc};\n`);
  const bin = process.platform === "win32" ? h.write("agy/agy.cmd", `@"${process.execPath}" "${js}" %*\r\n`) : h.write("agy/agy", `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  fs.chmodSync(bin, 0o755);
  h.write(`${ST}/tools.json`, { agy: bin });
  return () =>
    fs.existsSync(path.join(h.home, "agy", "calls"))
      ? fs
          .readFileSync(path.join(h.home, "agy", "calls"), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
}
const cached = (h) => JSON.parse(fs.readFileSync(path.join(h.home, AGY), "utf8")),
  codexList = (h, dir, models) => {
    h.write(`${dir}/models_cache.json`, { models });
    h.write(`${dir}/auth.json`, {});
  };
const families = (lines) => lines.filter((l) => !/^((?:antigravity|grok) list fetched |antigravity: |grok: \d+ id\(s\) |no list from )/.test(l));

test("offer: agy's ids without their effort, Codex's from every home, newest first per family; Claude's only from its own list", () =>
  withRoute((h) => {
    codexList(h, ".codex", [{ slug: "gpt-6-astra" }, { slug: "gpt-6.1-sol" }, { slug: "gpt-5" }, { slug: "gpt-reserve", visibility: "hide" }, { slug: "gpt-9-sol", visibility: "hide" }]);
    codexList(h, ".codex-b", [{ slug: "gpt-6.2-astra", visibility: "list" }, { slug: "gpt-6.1-sol" }]);
    const calls = fakeAgy(h, AGY_OUT),
      out = h.lines("offer", "--refresh"),
      [[flag, , ...rest]] = calls();
    assert.deepEqual([flag, rest], ["--log-file", ["models"]]);
    assert.deepEqual(cached(h).models, ["gemini-3.8-neon", "gemini-4-neon", "gemini-pro-orchestrator-neon", "gemini-pro-orchestrator", "claude-opus-5-5"]);
    assert.match(
      out.find((l) => l.startsWith("antigravity list")),
      /^antigravity list fetched \d{4}-\d\d-\d\d \d\d:\d\d$/,
    );
    assert.ok(!out.some((l) => l.startsWith("no list from")));
    assert.deepEqual(families(out), ["astra: gpt-6.2-astra gpt-6-astra", "neon: gemini-4-neon gemini-3.8-neon", "pro-orchestrator: gemini-pro-orchestrator", "pro-orchestrator-neon: gemini-pro-orchestrator-neon", "sol: gpt-6.1-sol"]);
    const before = cached(h);
    for (const [text, rc, why] of [
      [AGY_OUT, 3, "agy exit 3"],
      ["Fetching available models...\n", 0, "agy models listed no usable id"],
    ]) {
      fakeAgy(h, text, rc);
      const got = h.run("offer", "--refresh");
      assert.equal(got.rc, 1);
      assert.match(got.err, new RegExp(`antigravity refresh failed, cache unchanged: ${why}`));
      assert.deepEqual(cached(h), before);
    }
  }));

test("offer: T3's caches come before the platforms' own lists; without any source nothing is filtered", () =>
  withRoute((h) => {
    for (const bad of [null, "not json"]) {
      if (bad) {
        h.write(AGY, bad);
        h.write(".codex/models_cache.json", bad);
      } else fs.rmSync(path.join(h.home, AGY));
      const out = h.lines("offer", "--cached");
      assert.deepEqual([out.filter((l) => l.startsWith("no list from")).map((l) => l.split(" ")[3]), out.at(-1)], [["codex", "antigravity"], "discovered: nothing (no filter)"]);
    }
    codexList(h, ".codex", [{ slug: "gpt-6-astra" }]);
    h.write(AGY, { fetched: 1, models: ["gemini-3-neon"] });
    for (const [name, ids] of [
      ["codex", ["gpt-7-sol"]],
      ["antigravity", ["gemini-helium", "claude-opus-5-5"]],
      ["claudeAgent", ["claude-opus-5-5", "claude-mythos-5-2"]],
      ["claudeAgent-2", ["claude-sonnet-5-5"]],
      ["unknown-provider", ["x-9-zed"]],
    ])
      h.write(`.t3/caches/${name}.json`, { checkedAt: "2026-12-21T00:00:00Z", models: ids.map((slug) => ({ slug })) });
    const calls = fakeAgy(h, AGY_OUT);
    assert.deepEqual(families(h.lines("offer")), ["helium: gemini-helium", "mythos: claude-mythos-5-2", "opus: claude-opus-5-5", "sol: gpt-7-sol", "sonnet: claude-sonnet-5-5"]);
    assert.deepEqual(calls(), []); // T3 has Antigravity's list: agy's old one is not read again
    const rows = byCell(h.json("board", "bounded")); // offered, without a price or a benchmark: a row, no cost
    assert.deepEqual(
      ["claude-mythos-5-2 high", "gemini-helium high"].map((c) => [rows[c].usd, rows[c].state]),
      [
        [null, "not trusted"],
        [null, "not trusted"],
      ],
    );
  }));

test("offer: an agy list over an hour old is read again; a failing agy is asked once an hour", () =>
  withRoute((h) => {
    const old = () => h.write(AGY, { fetched: nowS() - 2 * H, models: ["gemini-3-neon"] }),
      tried = `${ST}/routing/agy-models-tried.json`;
    old();
    let calls = fakeAgy(h, "gemini-4-neon\tN\n");
    for (let i = 0; i < 2; i++) assert.deepEqual(families(h.lines("offer")), ["neon: gemini-4-neon"]);
    assert.equal(calls().length, 1);
    old();
    fs.rmSync(path.join(h.home, tried));
    calls = fakeAgy(h, "", 1);
    const first = h.run("offer"),
      second = h.run("offer");
    assert.match(first.err, /antigravity refresh failed, cache kept: agy exit 1/);
    assert.deepEqual([second.err, calls().length, families(second.out.split("\n").filter(Boolean))], ["", 2, ["neon: gemini-3-neon"]]);
    h.write(tried, { t: nowS() - H });
    assert.match(h.run("offer").err, /agy exit 1/);
    assert.equal(calls().length, 3);
  }));

test("offer: grok models CLI populates grok-models.json without T3 and skips when T3 cursor cache exists", () =>
  withRoute((h) => {
    const grokOut = ["You are logged in with cursor.com.", "", "Default model: grok-4.7", "", "Available models:", "  * grok-4.7 (default)", "  - grok-4.6", "  - composer-2.5", "  - grok-4.5", ""].join("\n");
    const js = h.write("grok/grok.mjs", `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(path.join(h.home, "grok", "calls"))}, JSON.stringify(process.argv.slice(2)) + "\\n");\nprocess.stdout.write(${JSON.stringify(grokOut)});\n`);
    const bin = process.platform === "win32" ? h.write("grok/grok.cmd", `@"${process.execPath}" "${js}" %*\r\n`) : h.write("grok/grok", `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
    if (process.platform !== "win32") fs.chmodSync(bin, 0o755);
    h.write(`${ST}/tools.json`, { grok: bin });
    const grokCalls = () =>
      fs.existsSync(path.join(h.home, "grok", "calls"))
        ? fs
            .readFileSync(path.join(h.home, "grok", "calls"), "utf8")
            .trim()
            .split("\n")
            .map(JSON.parse)
        : [];
    const out = h.lines("offer", "--refresh");
    assert.deepEqual(grokCalls(), [["models"]]);
    assert.ok(out.some((l) => l.startsWith("grok: 4 id(s) cached")));
    assert.deepEqual(families(out), ["composer: composer-2.5", "grok: grok-4.7 grok-4.6 grok-4.5"]);
    // T3 cursor.json cache prevents re-running grok models even if grok-models.json is stale
    h.write(`${ST}/routing/grok-models.json`, { fetched: nowS() - 2 * H, models: ["grok-4.5"] });
    h.write(".t3/caches/cursor.json", { models: [{ slug: "grok-4.7" }] });
    assert.deepEqual(families(h.lines("offer")), ["grok: grok-4.7"]);
    assert.equal(grokCalls().length, 1);
  }));

/** Answers the child's fetch from the recorded replies, by a module loaded before the tool -> the URLs asked. refuse: every request fails. */
function fakeFetch(h, { refuse = false } = {}) {
  const dir = path.join(SOURCE_PLUGIN, "tests", "fixtures", "bench"),
    log = path.join(h.home, "fetched"),
    hook = h.write(
      "fetch.mjs",
      `import fs from "node:fs";
const HF = { agent_steerability: "hf_agent_steerability.json", search: "hf_search.json", agent: "hf_agent.json" }, read = (n) => fs.readFileSync(${JSON.stringify(dir)} + "/" + n);
globalThis.fetch = async (url) => {
  const u = new URL(url), q = u.searchParams, from = Number(q.get("offset"));
  fs.appendFileSync(${JSON.stringify(log)}, u.host + "\\n");
  if (${refuse}) return new Response("", { status: 503 });
  if (u.host === "epoch.ai") return new Response(read("epoch_eci.csv"));
  if (u.host !== "datasets-server.huggingface.co") throw new Error("no reply for " + url);
  const doc = JSON.parse(read(HF[q.get("config")]));
  return new Response(JSON.stringify({ num_rows_total: doc.rows.length, ...doc, rows: doc.rows.slice(from, from + Number(q.get("length"))) }));
};
`,
    );
  h.preload = hook;
  return () => [...new Set(fs.readFileSync(log, "utf8").trim().split("\n"))].sort();
}

test("refresh: without agy and without a download it skips both", () =>
  withRoute((h) => {
    assert.equal(h.ok("refresh"), "offer refresh skipped: agy not found\nbenchmark refresh skipped: no benchmark download\n");
    const log = JSON.parse(fs.readFileSync(path.join(h.home, `${ST}/routing/refresh.log`), "utf8"));
    assert.equal(log.rc, 0);
    assert.equal(log.msg, "rc 0");
    assert.equal(typeof log.t, "number");
  }));

test("refresh: agy's list; it fails alone with exit 1", () =>
  withRoute((h) => {
    fakeAgy(h, AGY_OUT);
    assert.match(h.ok("refresh"), /^antigravity: 5 id\(s\)/);
    assert.equal(cached(h).models.length, 5);
    assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, `${ST}/routing/refresh.log`), "utf8")).rc, 0);
    fakeAgy(h, "", 1);
    const got = h.run("refresh");
    assert.deepEqual([got.rc, got.out], [1, "benchmark refresh skipped: no benchmark download\n"]);
    assert.match(got.err, /^error: antigravity refresh failed, cache unchanged: agy exit 1/);
    const failLog = JSON.parse(fs.readFileSync(path.join(h.home, `${ST}/routing/refresh.log`), "utf8"));
    assert.equal(failLog.rc, 1);
    assert.match(failLog.msg, /antigravity: agy exit 1/);
  }));

// The network is never asked: fetch is replaced.
test("refresh: the download is made anew without the sources it did not opt into; a refusal writes nothing and agy's list is still read", () =>
  withRoute((h) => {
    const { optional: _, task_cost: _t, ...old } = download({}, {}, { fetched: "2026-11-01" }),
      rel = `${ST}/routing/benchmarks.local.json`,
      read = () => fs.readFileSync(path.join(h.home, rel), "utf8");
    h.write(rel, { ...old, sources: old.sources.filter((s) => !s.id.startsWith("benchlm")) });
    const before = read();
    fakeAgy(h, AGY_OUT);
    fakeFetch(h, { refuse: true });
    const failed = h.run("refresh");
    assert.equal(failed.rc, 1);
    assert.match(failed.out, /^antigravity: 5 id\(s\)[^]*\nverdict: FAIL \(nothing written\)\n$/);
    assert.match(failed.err, /^error: .*503/m);
    assert.equal(read(), before);
    fakeAgy(h, "", 1); // the other way round: agy fails, the download is still made
    const asked = fakeFetch(h),
      got = h.run("refresh"),
      doc = JSON.parse(read());
    assert.equal(got.rc, 1);
    assert.match(got.err, /^error: antigravity refresh failed/);
    assert.match(got.out, /\nwritten .*benchmarks\.local\.json\n$/);
    assert.deepEqual(asked(), ["datasets-server.huggingface.co", "epoch.ai"]);
    assert.ok(doc.rows.length > 0 && doc.sources.every((s) => s.fetched !== "2026-11-01") && !doc.optional?.length);
  }));

// ---- trials

const TERRA = "gpt-6.1-terra",
  TRIALS = `${ST}/routing/trials.json`,
  trialsOf = (h) => JSON.parse(fs.readFileSync(path.join(h.home, TRIALS), "utf8")).models;
/** A running trial's record, begun a day ago. */
const running = (o = {}) => ({ answer: "yes", at: nowS() - DAY, started: nowS() - DAY, until: nowS() + 13 * DAY, cap: "max", ...o });
const refused = (h, why, ...args) => {
  const r = h.run("trial", ...args);
  assert.deepEqual([r.rc, r.out], [2, ""]);
  assert.match(r.err, why);
};

test("trial: yes records the start and a temporary cap; later, never and drop only the answer", () =>
  withRoute((h) => {
    assert.equal(h.ok("trial"), "no trials\n");
    const t = nowS();
    assert.equal(h.ok("trial", TERRA, "later"), `trial ${TERRA}: later\n`);
    h.ok("trial", "gpt-6.2-astra", "never");
    assert.deepEqual([trialsOf(h)[TERRA].answer, trialsOf(h)["gpt-6.2-astra"].scores, fs.existsSync(path.join(h.home, CONFIG))], ["later", {}, false]);
    h.ok("trial", TERRA, "yes", "--cap", "low");
    const r = trialsOf(h)[TERRA],
      temp = JSON.parse(fs.readFileSync(path.join(h.home, CONFIG), "utf8"))._temp[`route.trust.${TERRA}`];
    assert.deepEqual([Object.keys(r).sort(), r.answer, r.cap, temp.value, temp.until], [["answer", "at", "cap", "started", "until"], "yes", "low", "low", r.until]);
    near(r.until, t + 14 * DAY, "until", 60);
    const [astra, terra] = [`TRIAL gpt-6.2-astra: never; benchmark scores unchanged`, `TRIAL ${TERRA} running: 0/5 passes, 0/2 misses, 0 open; until `],
      list = h.lines("trial");
    assert.deepEqual([list.find((l) => l.startsWith(astra)), list.some((l) => l.startsWith(terra)), list.length], [astra, true, 2]);
    refused(h, /--part needs an ended trial/, TERRA, "yes", "--part", "bounded");
    refused(h, /trial is running; answer keep or drop first/, TERRA, "yes");
    refused(h, /no ended trial to keep/, TERRA, "keep");
    // ended: keep makes the cap permanent, drop takes it back
    const cap = () => {
      const c = JSON.parse(fs.readFileSync(path.join(h.home, CONFIG), "utf8"));
      return [c["route.trust"]?.[TERRA], c._temp?.[`route.trust.${TERRA}`]];
    };
    for (const [answer, want] of [
      ["drop", undefined],
      ["keep", "low"],
    ]) {
      fs.rmSync(path.join(h.home, TRIALS));
      fs.rmSync(path.join(h.home, CONFIG));
      h.log([]);
      h.ok("trial", TERRA, "yes", "--cap", "low");
      h.log(times(2, () => attempt(h.project, `${TERRA} low`, "bounded", "fail", -5)));
      h.ok("trial", TERRA, answer);
      assert.deepEqual([trialsOf(h)[TERRA].answer, cap()], [answer, [want, undefined]]);
    }
  }));

test("trial: passes and misses of every project; 5 passes or 2 misses end it", () =>
  withRoute((h) => {
    const list = (outcomes, o) => {
      h.write(TRIALS, { models: { [TERRA]: running(o) } });
      h.log(outcomes.map(([outcome, kind = "bounded", more = {}, ago = H], i) => attempt(`C:/p${i}`, `${TERRA} low`, kind, outcome, ago, more)));
      return h.lines("trial")[0];
    };
    const n = (k, v) => times(k, () => [[v]]),
      run = `TRIAL ${TERRA} running: `,
      end = `TRIAL ${TERRA} ended: `,
      ask = ": ask the manager to keep or drop";
    assert.match(list([...n(4, "done"), ["fail"]]), new RegExp(`^${run}4/5 passes, 1/2 misses, 0 open; until \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d$`));
    assert.equal(list(n(5, "done")), `${end}5 passes, 0 misses (bounded 5/0)${ask}`);
    assert.equal(list(n(2, "fail")), `${end}0 passes, 2 misses (bounded 0/2)${ask}`);
    // a fail without a cause is an old row = the model's; a done without "first" is no first-time pass
    assert.equal(list([["done"], ["fail"], ["fail", "research", { cause: undefined }], ["fail", "review", { cause: "brief" }], ["fail", "test", { cause: "outside" }], ["abandoned", "design", { cause: undefined }], ["done", "plan", { first: undefined }]]), `${end}1 passes, 2 misses (bounded 1/1, research 0/1)${ask}`);
    assert.ok(list([[null], [null, "bounded", {}, 2 * DAY], ["fail", "bounded", {}, 2 * DAY]]).startsWith(`${run}0/5 passes, 0/2 misses, 1 open`)); // before the start: not counted
    assert.equal(list([], { until: nowS() - 60 }), `${end}0 passes, 0 misses (none)${ask}`);
    // on parts: no miss limit, over when every part is under the bar: 2.7 / 4 = 0.68
    assert.equal(list([["fail", "research"]], { parts: ["research:low"] }), `${end}0 passes, 1 misses (research:low 0/1)${ask}`);
  }));

test("rank: a running trial's cell when an account can run it, the question of an ended one; TRY leaves the model out", () =>
  withRoute((h) => {
    h.config();
    const line = (trial, log = [], ...args) => {
      h.write(TRIALS, { models: { sonnet: trial } });
      h.log(log);
      return h.lines("rank", "bounded", ...args).filter((l) => l.startsWith("TRIAL"));
    };
    const sonnet = (k, outcome) => times(k, () => attempt(h.project, "sonnet low", "bounded", outcome, H)),
      now = (k) => [`TRIAL sonnet low claude-code: ${k}/5 passes, 0/2 misses; use it for this task`];
    assert.deepEqual(line(running()), now(0)); // no quota readings, no cost
    assert.deepEqual(line(running(), [], "--providers", "codex"), []);
    accounts(h, { a1: {} });
    assert.deepEqual(line(running(), [...sonnet(2, "done"), ...sonnet(2, null)]), now(2));
    assert.deepEqual(line(running(), [...sonnet(2, "done"), ...sonnet(3, null)]), []); // five on the way
    assert.deepEqual(line(running({ parts: ["test"] })), []);
    accounts(h, { a1: { used5: 100 } });
    assert.deepEqual(line(running()), []);
    assert.deepEqual(line(running(), sonnet(2, "fail")), ["TRIAL sonnet ended: 0 passes, 2 misses (bounded 0/2): ask the manager to keep or drop"]);

    // the TRY fixture: sonnet low scores 151 against the pick's 150 at a quarter of its cost
    accounts(h, { a1: {} });
    h.fits();
    const bench = (score) => h.bench({ [FC]: { ...SCORES, "sonnet low": 40, "fable low": 40 }, [ECI]: { "opus low": 150, "haiku low": 140, "sonnet low": score } }, { "opus low": 4, "opus medium": 6, "sonnet low": 1 });
    const tries = (trial) => {
      h.write(TRIALS, { models: { sonnet: trial } });
      h.log([]);
      return h.lines("rank", "bounded").some((l) => l.startsWith("TRY sonnet low "));
    };
    bench(151);
    assert.deepEqual([running(), running({ until: nowS() - 60 }), { answer: "later", at: nowS() }, { answer: "later", at: nowS() - 2 * DAY }].map(tries), [false, false, false, true]);
    h.write(TRIALS, { models: {} });
    h.ok("trial", "sonnet", "never");
    const never = trialsOf(h).sonnet;
    assert.equal(tries(never), false);
    bench(152); // its scores changed since: asked again
    assert.deepEqual([tries(never), h.lines("trial")], [true, ["TRIAL sonnet: never; benchmark scores changed"]]);
  }));

test("rank: an ended trial, or one on other parts, keeps the model out of the fallback too; its own parts may serve", () =>
  withRoute((h) => {
    const trust = { opus: "off", haiku: "off", fable: "off", sonnet: "max" };
    h.config({ "route.trust": trust, "route.fallback": { bounded: "sonnet low", test: "sonnet low" } });
    accounts(h, { a1: {} });
    h.write(TRIALS, { models: { sonnet: running({ until: nowS() - 60 }) } });
    assert.deepEqual(
      h.lines("rank", "bounded").filter((l) => /^(PICK|TRY|TRIAL)/.test(l)),
      ["PICK none (bounded): no open account", "TRIAL sonnet ended: 0 passes, 0 misses (none): ask the manager to keep or drop"],
    );
    h.write(TRIALS, { models: { sonnet: running({ parts: ["test:medium"] }) } });
    assert.deepEqual(
      h.lines("rank", "test").filter((l) => /^(PICK|TRY|TRIAL)/.test(l)),
      [
        "PICK sonnet medium claude-code @a1 [fallback] [sonnet low claude-code is off or not trusted: first trusted model on this account]: passes 0.90 (own 0.0/0.0, bar 0.82); most room 1.60 (80 % left, 50 % of the week left); uncosted (no fit)",
        "TRIAL sonnet medium claude-code: 0/5 passes, 0 misses; use it for this task",
      ],
    );
    h.write(TRIALS, { models: { sonnet: running({ parts: ["research:medium"] }) } }); // no part of this kind: out at every effort
    assert.deepEqual(
      h.lines("rank", "test").filter((l) => l.startsWith("PICK")),
      ["PICK none (test): no open account"],
    );
  }));

test("trial continued on parts: only they count and open; a part under the bar closes", () =>
  withRoute((h) => {
    codexList(h, ".codex", [{ slug: TERRA }]);
    // trust set by hand for a while, as a whole map: only the changed model is a trial, begun at its first dispatch
    h.write(CONFIG, { "route.trust": { "gpt-6.2-sol": "high" }, _temp: { "route.trust": { value: { [TERRA]: "max", "gpt-6.2-sol": "high" }, until: nowS() + 600 } } });
    const rows = [attempt(h.project, "gpt-6.2-sol low", "bounded", "done", H)],
      add = (kind, outcome, ago, effort = "low") => {
        rows.push(attempt(`C:/q${rows.length}`, `${TERRA} ${effort}`, kind, outcome, ago));
        h.log(...rows);
      };
    add("bounded", "done", 1000);
    add("bounded", "done", 990);
    for (const ago of [980, 970, 960]) add("research", "fail", ago);
    const started = rows[1][0].t,
      list = () => h.lines("trial"),
      state = (kind, effort) => byCell(h.json("board", kind), kind)[`${TERRA} ${effort}`].state,
      line = (kind) => h.lines("rank", kind).find((l) => l.startsWith("TRIAL")) ?? null;
    assert.deepEqual(list(), [`TRIAL ${TERRA} ended: 2 passes, 3 misses (bounded 2/0, research 0/3): ask the manager to keep or drop`]);
    assert.equal(state("bounded", "low"), "not open: trial ended");
    refused(h, /trial part under route\.bar already: research:low/, TERRA, "yes", "--part", "research:low"); // 2.7 / 6
    assert.equal(h.lines("trial", TERRA, "yes", "--part", "bounded", "--part", "research:medium").at(-1), `trial ${TERRA}: yes; continued on bounded, research:medium`);
    refused(h, /--cap cannot change the effort cap/, TERRA, "yes", "--part", "bounded", "--cap", "high");
    refused(h, /trial list takes no answer, --cap, or --part/, "--part", "bounded");
    assert.deepEqual([trialsOf(h)[TERRA].started, trialsOf(h)[TERRA].parts], [started, ["bounded", "research:medium"]]);
    assert.match(list()[0], /running: 2\/5 passes, 0 misses, 0 open; parts bounded, research:medium; until /);
    assert.equal(state("research", "low"), "not open: trial on bounded, research:medium only");
    assert.match(state("research", "medium"), /; trial running on bounded, research:medium 2\/5 passes, 0 misses, 0 open$/);
    const use = (effort, misses) => `TRIAL ${TERRA} ${effort} codex: 2/5 passes, ${misses} misses; use it for this task`;
    assert.deepEqual(["bounded", "research", "mechanical"].map(line), [use("low", 0), use("medium", 0), null]);
    add("research", "fail", 30, "medium"); // 2.7 / 4
    assert.match(list()[0], /running: 2\/5 passes, 1 misses/);
    assert.deepEqual([state("research", "medium"), line("research")], ["not open: trial part research:medium closed", null]);
    add("bounded", "fail", 20); // (2.7 + 2) / 6 = 0.78 at low: the next effort
    assert.match(list()[0], /running: 2\/5 passes, 2 misses/);
    assert.equal(line("bounded"), use("medium", 2));
    for (const ago of [19, 18, 17]) add("bounded", "done", ago);
    assert.match(list()[0], /ended: 5 passes, 2 misses \(bounded 5\/1, research:medium 0\/1\)/);
  }));

// ---- record, audit, note, the failed fit

test("record closes the project's open attempt, also outside git; audit names what is left", () =>
  withRoute((h) => {
    h.write("nogit/docs/.agent/x.md", "x");
    const plain = path.join(h.home, "nogit").replaceAll("\\", "/"),
      open = (task, project = h.project) => attempt(project, "opus low", "bounded", null, 60, { task }),
      last = () => h.rows().at(-1);
    h.log(open("one"), open("two"), open("three", plain));
    h.ok("record", "one", "--outcome", "done");
    assert.deepEqual([last().type, last().task, last().outcome, last().first], ["outcome", "one", "done", true]);
    for (const args of [
      ["--outcome", "fail"],
      ["--outcome", "done", "--cause", "model"],
      ["--outcome", "nap"],
    ])
      assert.equal(h.run("record", "two", ...args).rc, 2, args.join(" "));
    assert.equal(h.rows().filter((r) => r.type === "outcome").length, 1);
    assert.match(h.ok("audit"), /\btwo\b/);
    h.ok("record", "two", "--outcome", "fail", "--cause", "outside");
    assert.deepEqual([last().outcome, last().cause], ["fail", "outside"]);
    const [cmd, ...pre] = tool("route"),
      r = h.exec(cmd, [...pre, "record", "three", "--outcome", "done"], { extraEnv: h.env, cwd: plain });
    assert.deepEqual([r.rc, last().task, last().project], [0, "three", plain], r.err);
    assert.equal(h.ok("audit", "--all").trim(), "no open attempts (all projects)");
  }));

test("note: one path per project and task, a worktree names its main checkout's; --remove refuses a task still open", () =>
  withRoute((h) => {
    const git = (...a) => assert.equal(spawnSync("git", ["-C", h.repo, "-c", "user.email=t@example.com", "-c", "user.name=t", ...a]).status, 0),
      wt = path.join(h.home, "wt");
    git("commit", "-q", "--allow-empty", "-m", "i");
    git("worktree", "add", "-q", wt, "-b", "wt");
    const dir = path.join(h.state, "state-notes", path.resolve(h.repo).replace(/[^A-Za-z0-9]/g, "-")),
      file = (task) => path.join(dir, `${task}.md`),
      want = `${file("w1").replaceAll("\\", "/")}\n`;
    assert.deepEqual([h.ok("note", "w1"), h.ok("note", "w1", "--project", wt)], [want, want]);
    assert.ok(!fs.existsSync(path.join(h.state, "state-notes")));
    for (const bad of ["a/b", "..", "two words"]) assert.equal(h.run("note", bad).rc, 2, bad);
    fs.mkdirSync(dir, { recursive: true });
    for (const task of ["open", "stray"]) fs.writeFileSync(file(task), "x");
    h.log(attempt(h.project, "opus low", "bounded", null, 60, { task: "open" }));
    const r = h.run("note", "--remove", "stray", "open");
    assert.equal(r.rc, 2);
    assert.match(r.err, /open attempt or running dispatch of open; nothing deleted/);
    assert.deepEqual(fs.readdirSync(dir), ["open.md", "stray.md"]);
    h.ok("note", "--remove", "stray");
    assert.deepEqual(fs.readdirSync(dir), ["open.md"]);
  }));

test("rank: a failed scheduled fit is named beside the age of fits.json, until a newer one", () =>
  withRoute((h) => {
    const line = (hours) => {
      h.fits({ written: nowS() - hours * H });
      return h.lines("rank", "bounded").find((l) => l.startsWith("fits.json")) ?? null;
    };
    h.write(`${ST}/cache/quota-sample/fit.log`, { t: nowS() - 60, rc: 1, msg: "rc 1; broken" });
    assert.match(line(160), /^fits\.json written 160 h ago \(older than fit\.refresh_h\); the last scheduled fit failed .*: rc 1; broken: repair: /);
    assert.equal(line(0), null);
  }));

test("rankNow appends one pick row, matches CLI output byte-identically, and never refreshes agy", () =>
  withRoute((h) => {
    h.config();
    h.bench();
    h.fits();
    accounts(h, { a1: { plan: "max5x", used7: 20, used5: 10, left_h: 84 } });
    // Stale agy cache: rankNow must not refresh it even if stale.
    const staleAgy = { fetched: nowS() - 10 * H, models: [] };
    h.write(AGY, staleAgy);
    const cliOut = h.ok("rank", "bounded");
    const afterCli = h.rows().filter((r) => r.type === "pick").length;
    assert.equal(afterCli, 1);
    const routeUrl = pathToFileURL(path.join(SOURCE_PLUGIN, "lib", "routing", "route.ts")).href;
    const driver = h.write(
      "call-rank-now.mjs",
      `import { rankNow, rankText } from ${JSON.stringify(routeUrl)};
const r = await rankNow("bounded", null);
process.stdout.write(rankText(r).join("\\n") + "\\n");`,
    );
    const got = h.exec(process.execPath, [driver], { extraEnv: h.env, cwd: h.repo });
    assert.equal(got.rc, 0, got.err);
    assert.equal(got.out.replaceAll("\r\n", "\n"), cliOut.replaceAll(PLUGIN, SOURCE_PLUGIN));
    assert.equal(h.rows().filter((r) => r.type === "pick").length, 2);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.home, AGY), "utf8")), staleAgy);
  }));

test("rank: 30d no-5h codex Free prints 30d labels, omits 5h, and does not reuse codex-plus fit", () =>
  withRoute((h) => {
    const t = nowS(),
      W30 = 30 * 24 * H;
    h.config({ "route.trust": { "gpt-6-luna": "high" } });
    h.bench({ [FC]: { ...SCORES, "gpt-6-luna high": 80 } }, { ...USD, "gpt-6-luna high": 2 });
    h.fits({ plans: { "codex-plus": { "gpt-6-luna": { w5: 5, w7: 0.5 } } } });
    h.write(`${ST}/usage-log.jsonl`, jsonl([{ t: t - 60, platform: "codex", acct: "codex", no5h: true, used7: 40, reset: t + 15 * 24 * H, win7: W30, plan: "free" }]));
    const uncosted = h.lines("rank", "bounded", "--providers", "codex").find((l) => l.startsWith("PICK "));
    assert.match(uncosted ?? "", /^PICK gpt-6-luna \S+ codex @codex.* most room 1\.20 \(60 % left, 50 % of 30d left\); uncosted \(no fit\)$/);
    // once codex-free has a fit, rank prints %30d and omits ; 5h
    h.fits({ plans: { "codex-free": { "gpt-6-luna": { w5: null, w7: 0.5 } } } });
    const fitted = h.lines("rank", "bounded", "--providers", "codex").find((l) => l.startsWith("PICK "));
    assert.match(fitted ?? "", /50 % of 30d left\); cheapest there \d+\.\d+ %30d$/);
  }));
