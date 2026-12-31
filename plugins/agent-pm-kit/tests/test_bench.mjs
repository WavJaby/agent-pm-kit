// SPDX-License-Identifier: MIT
// lib/routing/bench.ts + bench-fetch.ts: the shipped file, what a file or download may hold, the logit scale, parsing and refusal of every source, the refresh and its CLI, tools/bench_refresh.ts. Fixture replies: any other URL fails the test.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import * as b from "../lib/routing/bench.ts";
import * as f from "../lib/routing/bench-fetch.ts";
import { KINDS } from "../lib/routing/log.ts";
import { check, main as benchRefresh } from "../../../tools/bench_refresh.ts";
import { SOURCE_PLUGIN } from "./harness.mjs";

const TODAY = "2026-12-09",
  FC = "benchlm-frontiercode-2",
  TB = "benchlm-terminal-bench-4-1",
  ASTRA = "gpt-6-astra";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bench-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let states = 0;
const newState = () => path.join(tmp, `s${states++}`),
  read = (state) => JSON.parse(fs.readFileSync(b.localPath(state), "utf8"));
const put = (state, doc) => {
  fs.mkdirSync(path.join(state, "routing"), { recursive: true });
  fs.writeFileSync(b.localPath(state), typeof doc === "string" ? doc : JSON.stringify(doc));
};

// ---- replies

const fixture = (name) => fs.readFileSync(path.join(SOURCE_PLUGIN, "tests", "fixtures", "bench", name));
const HF = { agent_steerability: "hf_agent_steerability.json", search: "hf_search.json", agent: "hf_agent.json" };
const hf = (config, edit = (rows) => rows) => {
  const d = JSON.parse(fixture(HF[config]));
  return { ...d, rows: edit(d.rows.map((r) => r.row)).map((row) => ({ row })) };
};
const page = (slug) => fixture(`benchlm_${slug}.md`).toString();
/** Replies by URL; over = {config, epoch, models, or a page's slug: another reply}. The rows API honours offset and length. */
function replies(over = {}, calls = []) {
  return async (url) => {
    calls.push(url);
    const u = new URL(url),
      slug = /^https:\/\/benchlm\.ai\/md\/models\/(.+)\.md$/.exec(url)?.[1];
    if (url === f.EPOCH_CSV) return Buffer.from(over.epoch ?? fixture("epoch_eci.csv"));
    if (url === f.BENCHLM_MODELS) return Buffer.from(over.models ?? fixture("benchlm_models.json"));
    if (slug) return Buffer.from(over[slug] ?? page(slug));
    const q = Object.fromEntries(u.searchParams),
      from = Number(q.offset);
    assert.equal(`${u.origin}${u.pathname} ${q.dataset} ${q.split}`, "https://datasets-server.huggingface.co/rows lmarena-ai/leaderboard-dataset latest");
    if (typeof over[q.config] === "string") return Buffer.from(over[q.config]);
    const doc = over[q.config] ?? hf(q.config);
    return Buffer.from(JSON.stringify({ num_rows_total: doc.rows.length, ...doc, rows: doc.rows.slice(from, from + Number(q.length)) }));
  };
}
const shipped = () => b.readDoc(b.SHIPPED),
  clone = (v) => structuredClone(v);
const built = async (over, families = []) => (await f.build(shipped(), TODAY, replies(over), families)).doc;
const PLAIN = await built({}),
  LM = await built({}, ["benchlm"]);
const rowsOf = (doc, source) => doc.rows.filter((r) => r.source === source);

// ---- the files

/** [name, edit of the document, text of the refusal]; what each class of document may not hold. */
const SHIPPED_BAD = [
  ["AA source", (d) => d.sources.push({ ...d.sources[0], id: "artificial-analysis", url: "https://artificialanalysis.ai" }), "forbidden source"],
  [
    "Vals",
    (d) => {
      d.sources[2].attribution = "Vals.ai leaderboard";
    },
    "forbidden source",
  ],
  [
    "Terminal-Bench",
    (d) => {
      d.sources[0].id = "terminal-bench-41";
    },
    "forbidden source",
  ],
  ["optional family", (d) => d.sources.push(...clone(b.OPTIONAL.benchlm.sources)), "not shippable"],
  [
    "rows",
    (d) => {
      d.rows = [PLAIN.rows[0]];
    },
    "rows: none shipped",
  ],
  [
    "a date",
    (d) => {
      d.sources[0].fetched = "2026-12-02";
    },
    "fetched must be null",
  ],
  [
    "cost",
    (d) => {
      d.cost = PLAIN.cost;
    },
    "cost: not shipped",
  ],
  [
    "weights",
    (d) => {
      d.kind_proxy.design.sources[0].weight = 0.5;
    },
    "weights sum to 0.5",
  ],
  [
    "none with sources",
    (d) => {
      d.kind_proxy.bounded.sources = [{ id: "arena-search", weight: 1 }];
    },
    "quality none",
  ],
  [
    "no sources",
    (d) => {
      d.kind_proxy.design.sources = [];
    },
    "needs sources",
  ],
  [
    "unknown reference",
    (d) => {
      d.kind_proxy.research.sources[0].id = "nope";
    },
    "known source id",
  ],
  [
    "missing kind",
    (d) => {
      delete d.kind_proxy.review;
    },
    "missing kind 'review'",
  ],
  [
    "unknown kind",
    (d) => {
      d.kind_proxy.escalation = d.kind_proxy.design;
    },
    "unknown kind 'escalation'",
  ],
  [
    "missing key",
    (d) => {
      delete d.kind_proxy.design.fallback;
    },
    "missing 'fallback'",
  ],
  [
    "version",
    (d) => {
      d.v = 2;
    },
    "v must be 1",
  ],
  [
    "unknown key",
    (d) => {
      d.notes = "x";
    },
    "unknown top-level key 'notes'",
  ],
  [
    "no anchor",
    (d) => {
      delete d.anchor;
    },
    "anchor: missing",
  ],
  [
    "bad id",
    (d) => {
      d.sources[0].id = "Bad Id";
    },
    "bad id",
  ],
  [
    "duplicate id",
    (d) => {
      d.sources[1].id = d.sources[0].id;
    },
    "duplicate id",
  ],
];
const VIEW_BAD = [
  [
    "no licence",
    (d) => {
      delete d.rows[0].licence;
    },
    "licence missing",
  ],
  [
    "other licence",
    (d) => {
      d.rows[0].licence = "CC-BY-4.0 ";
    },
    "differs from source",
  ],
  [
    "effort",
    (d) => {
      d.rows[0].effort = "turbo";
    },
    "effort 'turbo'",
  ],
  [
    "harness",
    (d) => {
      d.rows[0].harness = "vim";
    },
    "harness 'vim'",
  ],
  [
    "reversed ci",
    (d) => {
      d.rows[0].ci = [0.3, 0.1];
    },
    "ci must be",
  ],
  [
    "score",
    (d) => {
      d.rows[0].score = null;
    },
    "score not a finite number",
  ],
  ["duplicate", (d) => d.rows.push(d.rows[0]), "duplicate"],
  [
    "unscored with rows",
    (d) => {
      d.unscored = { [d.rows[0].model]: "x" };
    },
    "also has rows",
  ],
  [
    "date",
    (d) => {
      d.sources[0].fetched = "2026-13-01";
    },
    "fetched not YYYY-MM-DD",
  ],
  [
    "ci level",
    (d) => {
      d.sources[0].ci_level = "99";
    },
    "ci_level '99'",
  ],
  [
    "row key",
    (d) => {
      d.rows[0].extra = 1;
    },
    "unknown key 'extra'",
  ],
  [
    "cost key",
    (d) => {
      d.cost.table[1].pct5h = 1;
    },
    "unknown key 'pct5h'",
  ],
  [
    "cost 0",
    (d) => {
      d.cost.table[1].cost_p50_usd = 0;
    },
    "cost_p50_usd must be a number > 0",
  ],
  ["cost twice", (d) => d.cost.table.push(d.cost.table[1]), "duplicate"],
  [
    "cost block key",
    (d) => {
      d.cost.anchor = {};
    },
    "cost: unknown key 'anchor'",
  ],
  [
    "scale",
    (d) => {
      d.sources[0].scale = { type: "logit" };
    },
    "scale",
  ],
  [
    "anchors reversed",
    (d) => {
      d.anchor.low = "claude-fable-5-2";
    },
    "<=",
  ],
];
const LOCAL_BAD = [
  ["undeclared source", (d) => d.sources.push({ ...d.sources[0], id: "tb-local" }), "not declared in data/benchmarks.json"],
  [
    "no opt-in",
    (d) => {
      d.optional = [];
    },
    "or an opted-in optional family",
  ],
  [
    "unknown family",
    (d) => {
      d.optional = ["somewhere"];
    },
    "optional: must be a list",
  ],
  [
    "licence drift",
    (d) => {
      d.sources.at(-1).licence = "CC-BY-4.0";
    },
    "declaration differs",
  ],
  [
    "url drift",
    (d) => {
      d.sources[0].url = "https://example.invalid";
    },
    "declaration differs",
  ],
  [
    "cost unit",
    (d) => {
      d.task_cost[0].per = "question";
    },
    "per 'question'",
  ],
  [
    "task cost 0",
    (d) => {
      d.task_cost[0].usd = 0;
    },
    "usd must be a number > 0",
  ],
  [
    "mapping",
    (d) => {
      d.kind_proxy = {};
    },
    "unknown top-level key 'kind_proxy'",
  ],
  [
    "partial",
    (d) => {
      d.sources.splice(2, 1);
    },
    "fetched not YYYY-MM-DD",
  ],
  [
    "bad row",
    (d) => {
      d.rows[0].effort = "turbo";
    },
    "effort 'turbo'",
  ],
];
const edited = (doc, edit) => {
  const d = clone(doc);
  edit(d);
  return d;
};

test("shipped file: valid, Arena and Epoch declarations only, the mapping as decided", () => {
  const doc = shipped(),
    text = fs.readFileSync(b.SHIPPED, "utf8"),
    board = Object.fromEntries(
      Object.entries(doc.kind_proxy)
        .filter(([, p]) => p.quality !== "none")
        .map(([k, p]) => [k, [p.quality, p.sources.map((s) => s.id)]]),
    );
  assert.deepEqual(b.problems(doc, true), []);
  assert.deepEqual([doc.sources.map((s) => [s.id, s.licence, s.fetched, s.source_date]), doc.rows, "cost" in doc], [["arena-agent-steering", "arena-search", "epoch-eci"].map((id) => [id, "CC-BY-4.0", null, null]), [], false]);
  assert.deepEqual([b.FORBIDDEN.test(text), b.SHIPPED_FORBIDDEN.test(text), /benchlm/i.test(text)], [false, false, false]);
  assert.deepEqual([board, Object.keys(doc.kind_proxy).sort()], [{ design: ["poor", ["arena-agent-steering"]], research: ["poor", ["arena-search"]], plan: ["poor", ["arena-agent-steering"]] }, [...KINDS].sort()]);
});

test("a wrong document is refused with its cause", () => {
  const cases = [
    [SHIPPED_BAD, shipped(), (d) => b.problems(d, true)],
    [VIEW_BAD, b.merge(shipped(), PLAIN), (d) => b.problems(d, false)],
    [LOCAL_BAD, LM, (d) => b.localProblems(d, shipped())],
  ];
  for (const [list, good, check] of cases) {
    assert.deepEqual(check(good), []);
    for (const [name, edit, why] of list) {
      const errs = check(edited(good, edit));
      assert.ok(
        errs.some((e) => e.includes(why)),
        `${name}: ${errs}`,
      );
    }
  }
  const taken = edited(shipped(), (d) => {
    d.kind_proxy.bounded = d.kind_proxy.design;
  });
  assert.ok(b.localProblems(LM, taken).some((e) => e.includes("kind_proxy.bounded would override")));
});

test("load: the shipped file, or the download on it", () => {
  const state = newState();
  assert.deepEqual(b.load(state), { doc: shipped(), local: null });
  put(state, LM);
  const { doc, local } = b.load(state),
    base = shipped(),
    before = clone(base);
  assert.equal(local, b.localPath(state));
  assert.deepEqual([doc.rows, doc.cost, doc.task_cost, doc.sources, "optional" in doc], [LM.rows, LM.cost, LM.task_cost, LM.sources, false]);
  assert.deepEqual([doc.kind_proxy.unknown.sources, doc.kind_proxy.design, doc.kind_proxy.review.quality], [[{ id: TB, weight: 1 }], base.kind_proxy.design, "none"]);
  b.merge(base, LM);
  assert.deepEqual(base, before);
  put(state, edited(LM, LOCAL_BAD.at(-1)[1]));
  assert.throws(() => b.load(state), /^Error: local: rows\[0\]: effort 'turbo'/);
  put(state, "[]");
  assert.throws(() => b.load(state), /not a JSON object/);
});

// ---- scale: expectations by hand

const AN = { high: "hi", low: "lo", logit_gap: 1, basis: "test" };
const scaled = (scales, rows) => ({ anchor: AN, sources: Object.entries(scales).map(([id, scale]) => ({ id, scale })), rows: rows.map(([source, model, score]) => ({ model, effort: "high", harness: "any", source, score })) });
const LINEAR = { e: { type: "linear" } },
  MAP = { ...LINEAR, m: { type: "map", onto: "e" } },
  L3 = Math.log(3);
const E = [
  ["e", "hi", 10],
  ["e", "lo", 0],
  ["e", "a", 20],
];
const SCALED = [
  // [doc, source, {model: logit}]
  [
    scaled({ p: { type: "percent" } }, [
      ["p", "hi", 75],
      ["p", "lo", 50],
      ["p", "x", 50],
    ]),
    "p",
    { hi: L3 / 2, lo: -L3 / 2, x: -L3 / 2 },
  ], // midpoint of ln 3 and 0
  [
    scaled({ p: { type: "percent" } }, [
      ["p", "hi", 75],
      ["p", "x", 50],
    ]),
    "p",
    { hi: L3 / 2, x: -L3 / 2 },
  ], // one anchor: the mean of the cells
  [scaled(LINEAR, E), "e", { hi: 0.5, lo: -0.5, a: 1.5 }],
  [scaled(MAP, [...E, ["m", "hi", 2], ["m", "lo", 1], ["m", "a", 3], ["m", "c", 5]]), "m", { hi: 0.5, lo: -0.5, a: 1.5, c: 3.5 }], // e = m - 1.5
];
test("one logit scale: percent, linear, map", () => {
  for (const [doc, sid, want] of SCALED) {
    const got = [...b.logitTable(doc, sid).values()];
    assert.deepEqual(
      got.map((x) => x.cell),
      Object.keys(want).map((m) => [m, "high", "any"]),
    );
    got.forEach((x) => assert.ok(Math.abs(x.v - want[x.cell[0]]) < 1e-12, `${sid} ${x.cell[0]} ${x.v}`));
  }
  for (const [scales, rows, sid, why] of [
    [LINEAR, [["e", "hi", 1]], "e", /both anchors/],
    [
      LINEAR,
      [
        ["e", "hi", 1],
        ["e", "lo", 2],
      ],
      "e",
      /<=/,
    ],
    [MAP, [...E.slice(0, 2), ["m", "hi", 1], ["m", "lo", 0]], "m", /2 common models/],
    [{ m: { type: "map", onto: "m" } }, [["m", "hi", 1]], "m", /another source/],
    [MAP, [...E, ["m", "hi", 1], ["m", "lo", 1], ["m", "a", 1]], "m", /all score the same/],
  ])
    assert.throws(() => b.logitTable(scaled(scales, rows), sid), why);
});

test("coverage and staleness", () => {
  const doc = b.merge(shipped(), PLAIN),
    day = (n) => new Date(Date.parse(TODAY) + n * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(b.coverage(doc, ["gemini-9-ultra", "claude-opus-5-5"], ["mythos", "opus"]), ["no row or unscored entry for priced model gemini-9-ultra", "no model for price family 'mythos'"]);
  assert.deepEqual(b.coverage({ ...doc, unscored: { "gemini-9-ultra": "none" } }, ["gemini-9-ultra"], []), []);
  assert.deepEqual([b.stale(doc, day(60)), b.stale(doc, day(61)).length, b.stale(shipped(), day(400))], [[], 3, []]);
  assert.match(b.stale(doc, day(61))[0], /^source arena-agent-steering: fetched 2026-12-09, 61 d ago \(> 60 d\): refresh$/);
});

test("$ per task: per task before per trial before Arena's", () => {
  const cost = (source, usd, per, effort = "high") => ({ model: "claude-opus-5-5", effort, harness: "claude-code", source, usd, per });
  const got = b.costTable({ task_cost: [cost("a", 9, "trial"), cost("a", 2, "task"), cost("b", 4, "task"), cost("a", 5, "trial", "low")], cost: { table: ["high", "low", "max"].map((effort) => ({ model: "claude-opus-5-5", effort, cost_p50_usd: 7 })) } });
  // Opus high overlaps: task mean 3 / Arena 7; Arena max 7 x 3/7 = 3.
  assert.deepEqual(Object.fromEntries(got), { "opus high": { usd: 3, basis: "task" }, "opus low": { usd: 5, basis: "trial" }, "opus max": { usd: 3, basis: "arena" } });
});

test("Arena-only costs use the odd median per-task/Arena ratio for their harness", () => {
  const task = (model, effort, usd) => ({ model, effort, harness: "codex", source: "fc", usd, per: "task" }),
    arena = (model, effort, cost_p50_usd) => ({ model, effort, cost_p50_usd });
  const got = b.costTable({
    task_cost: [task("gpt-6-luna", "low", 20), task("gpt-6-luna", "medium", 60), task("gpt-6-luna", "max", 200)],
    cost: { table: [arena("gpt-6-luna", "low", 10), arena("gpt-6-luna", "medium", 20), arena("gpt-6-luna", "max", 40), arena("gpt-6.2-sol", "high", 7)] },
  });
  // Shared ratios are 2, 3, 5; their median is 3, so 7 x 3 = 21.
  assert.deepEqual(got.get("gpt-6.2-sol high"), { usd: 21, basis: "arena" });
});

test("Arena-only costs use the even median per-task/Arena ratio for their harness", () => {
  const task = (effort, usd) => ({ model: "gpt-6-luna", effort, harness: "codex", source: "fc", usd, per: "task" }),
    arena = (model, effort, cost_p50_usd) => ({ model, effort, cost_p50_usd });
  const got = b.costTable({
    task_cost: [task("low", 20), task("medium", 80), task("high", 240), task("max", 400)],
    cost: { table: [arena("gpt-6-luna", "low", 10), arena("gpt-6-luna", "medium", 20), arena("gpt-6-luna", "high", 40), arena("gpt-6-luna", "max", 50), arena("gpt-6.2-sol", "high", 3)] },
  });
  // Shared ratios are 2, 4, 6, 8; the median is (4 + 6) / 2 = 5, so 3 x 5 = 15.
  assert.deepEqual(got.get("gpt-6.2-sol high"), { usd: 15, basis: "arena" });
});

test("Arena-only costs stay raw when no same-harness cell has both costs", () => {
  const got = b.costTable({
    task_cost: [{ model: "gpt-6-luna", effort: "low", harness: "codex", source: "fc", usd: 20, per: "task" }],
    cost: { table: [{ model: "gpt-6.2-sol", effort: "high", cost_p50_usd: 7 }] },
  });
  assert.deepEqual(got.get("gpt-6.2-sol high"), { usd: 7, basis: "arena" });
});

test("Arena-only costs ignore another harness's ratio and per-trial-only overlap", () => {
  const got = b.costTable({
    task_cost: [
      { model: "claude-opus-5-5", effort: "low", harness: "claude-code", source: "fc", usd: 8, per: "task" },
      { model: "gpt-6-luna", effort: "low", harness: "codex", source: "tb", usd: 4, per: "trial" },
    ],
    cost: {
      table: [
        { model: "claude-opus-5-5", effort: "low", cost_p50_usd: 2 },
        { model: "gpt-6-luna", effort: "low", cost_p50_usd: 10 },
        { model: "gpt-6.2-sol", effort: "high", cost_p50_usd: 7 },
      ],
    },
  });
  // Claude's ratio is 4; Codex has no per-task overlap and keeps Arena's 7.
  assert.deepEqual(
    [got.get("gpt-6-luna low"), got.get("gpt-6.2-sol high")],
    [
      { usd: 4, basis: "trial" },
      { usd: 7, basis: "arena" },
    ],
  );
});

// ---- the sources

test("Arena and Epoch: rows, dates, what is left out", async () => {
  assert.deepEqual(
    PLAIN.sources.map((s) => [s.id, s.fetched, s.source_date, rowsOf(PLAIN, s.id).length]),
    [
      ["arena-agent-steering", TODAY, "2026-12-03", 3],
      ["arena-search", TODAY, "2026-12-02", 4],
      ["epoch-eci", TODAY, TODAY, 4],
    ],
  );
  const opus = rowsOf(PLAIN, "arena-agent-steering").filter((r) => r.model === "claude-opus-5-5"); // a repeated cell keeps the first
  assert.deepEqual(opus, [{ model: "claude-opus-5-5", effort: "high", harness: "any", source: "arena-agent-steering", source_name: "Claude Opus 5.5 (High)", score: 0.31, ci: [0.29, 0.33], licence: "CC-BY-4.0" }]);
  assert.equal(rowsOf(PLAIN, "arena-search").find((r) => r.model === "gpt-6.2-sol").ci, null); // bounds reversed
  assert.deepEqual(
    rowsOf(PLAIN, "epoch-eci").find((r) => r.model === "claude-opus-5-5"),
    { ...opus[0], effort: "default", source: "epoch-eci", source_name: "Claude Opus 5.5", score: 168.51, ci: [165.72, 171.64] },
  );
  assert.deepEqual([PLAIN.cost.source_date, PLAIN.cost.table.length, PLAIN.cost.table[0]], ["2026-12-05", 5, { model: "claude-fable-5-2", effort: "max", cost_p50_usd: 21.6598132 }]);
  const edits = await built({ agent_steerability: hf("agent_steerability", (r) => [{ ...r[0], category: "coding" }, { ...r[1], score: null }, ...r.slice(2)]), agent: hf("agent", (r) => [{ ...r[0], cost_per_task_p50: null }, r[1], r[2], { ...r[3], cost_per_task_p50: -1 }, r[4]]) });
  assert.deepEqual(
    rowsOf(edits, "arena-agent-steering").map((r) => [r.model, r.score]),
    [
      ["claude-opus-5-5", 0.3],
      ["claude-haiku-5-5", 0.0097],
    ],
  ); // a row without a value does not shadow the repeat
  assert.deepEqual(
    edits.cost.table.map((r) => `${r.model} ${r.effort}`),
    ["claude-opus-5-5 max", "claude-opus-5-5 high", "claude-haiku-5-5 low"],
  );
  const names = ["MiniMax-M4", "Claude Opus 5.5", "Claude Opus 5.5 (Turbo)", null, " GPT-6.1 Sol (Max) "].map((model_name) => ({ ...hf("search").rows[0].row, model_name }));
  assert.deepEqual(
    rowsOf(await built({ search: hf("search", () => names) }), "arena-search").map((r) => [r.model, r.effort]),
    [["gpt-6.1-sol", "max"]],
  );
  assert.deepEqual(
    rowsOf(await built({ epoch: `\ufeff"x, ""y""",eci,Display name,eci_ci_low,eci_ci_high\r\n"a,b\nc",1.5,"GPT-6 Sol",,2\r\n\r\n,nan,GPT-6 Luna,1,2\r\n` }), "epoch-eci").map((r) => [r.model, r.score, r.ci]),
    [["gpt-6-sol", 1.5, null]],
  );
});

test("rows API: pages until the announced count", async () => {
  const calls = [];
  assert.deepEqual((await f.build(shipped(), TODAY, replies({}, calls), [], 2)).doc, PLAIN);
  assert.equal(calls.filter((u) => u.includes("config=agent&")).length, 3); // 5 rows, 2 per request
  for (const agent of ['{"error": "rate limited"}', "<html>", { ...hf("agent"), num_rows_total: 6 }, { ...hf("agent"), num_rows_total: 4 }, '{"rows": [1], "num_rows_total": 1}']) await assert.rejects(built({ agent }), b.BenchError);
});

const without = (config, column) => ({ [config]: hf(config, (rows) => rows.map(({ [column]: _, ...r }) => r)) });
test("a missing column is named", async () => {
  for (const c of ["model_name", "leaderboard_publish_date", "category", "score_ci_lower"]) await assert.rejects(built(without("agent_steerability", c)), new RegExp(`agent_steerability: column '${c}' missing`));
  await assert.rejects(built(without("agent", "cost_per_task_p50")), /agent: column 'cost_per_task_p50' missing/);
  await assert.rejects(built({ epoch: fixture("epoch_eci.csv").toString().replace("eci_ci_high", "ci_high") }), /epoch: column 'eci_ci_high' missing/);
});

test("BenchLM: named keys only, effort tables before the json value", () => {
  const cells = {},
    five = (h) => ["low", "medium", "high", "xhigh", "max"].map((e) => `${e} ${h}`).sort();
  for (const r of LM.rows.filter((x) => x.source === FC || x.source === TB)) {
    (cells[`${r.source} ${r.model}`] ??= []).push(`${r.effort} ${r.harness}`);
    assert.equal(r.licence, "CC-BY-NC-4.0");
  }
  const one = ["default any"]; // terra carries only AA and Vals keys: no row
  assert.deepEqual(Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, v.sort()])), {
    [`${FC} claude-opus-5-5`]: five("claude-code"),
    [`${FC} claude-haiku-5-5`]: ["high claude-code", "low claude-code"],
    [`${FC} ${ASTRA}`]: five("codex"),
    [`${FC} gemini-4-neon`]: one,
    [`${TB} claude-opus-5-5`]: one,
    [`${TB} claude-haiku-5-5`]: one,
    [`${TB} ${ASTRA}`]: five("codex"),
    [`${TB} gemini-4-neon`]: one,
  });
  assert.equal(rowsOf(LM, TB).find((r) => r.model === "claude-opus-5-5").score, 65.8); // not the AA or Vals value of the same board
  assert.deepEqual(
    rowsOf(LM, FC)
      .filter((r) => r.model === "claude-opus-5-5" && r.effort === "high")
      .map((r) => [r.score, r.source_name]),
    [[36.3, "Claude Opus 5.5 (High, Claude Code)"]],
  );
  assert.deepEqual(
    [LM.task_cost.length, LM.task_cost.filter((r) => r.model === ASTRA && r.effort === "max").map((r) => [r.source, r.usd, r.per])],
    [
      17,
      [
        [FC, 6.68, "task"],
        [TB, 9.9, "trial"],
      ],
    ],
  );
});

const HIGH = "| High | 60.0% | $6.88 |",
  astra = (from, to) => ({ [ASTRA]: page(ASTRA).replace(from, to) }),
  models = (edit) => ({ models: JSON.stringify(edited(JSON.parse(fixture("benchlm_models.json")), edit)) });
const LM_BAD = [
  [astra("| Effort | Tasks passed | Cost per trial |", "| Effort | Pass rate | Cost per trial |"), /header/],
  [astra(HIGH, "| High | 0.60 | $6.88 |"), /score/],
  [astra(HIGH, "| Ultra | 60.0% | $6.88 |"), /effort 'Ultra'/],
  [astra(HIGH, "| High | 60.0% | 6.88 USD |"), /cost/],
  [astra(HIGH, "| High | 60.0% |"), /2 cells/],
  [astra("|---|---|---|\n| None", "| None"), /separator/],
  [astra("## Scores by reasoning effort", "## Effort results"), /outside/],
  [astra("## Scores by reasoning effort", "## Scores by reasoning effort\n## Scores by reasoning effort"), /twice/],
  [Object.fromEntries(["claude-opus-5-5", "claude-haiku-5-5", ASTRA, "gpt-6-1-terra"].map((s) => [s, page(s).replace("## Scores by reasoning effort", "").replaceAll("### [", "### [x")])), /no page of ours/],
  [
    models((d) => {
      d.license = "Proprietary";
    }),
    /licence changed/,
  ],
  [
    models((d) => {
      d.items[0].markdownUrl = "https://example.invalid/x.md";
    }),
    /markdownUrl/,
  ],
  [
    models((d) => {
      d.generatedAt = "soon";
    }),
    /generatedAt/,
  ],
  [
    models((d) => {
      d.items.push(d.items[0]);
    }),
    /twice/,
  ],
];
test("BenchLM: a changed layout or licence refuses the refresh; an unknown harness or slug is listed", async () => {
  for (const [over, why] of LM_BAD) await assert.rejects(built(over, ["benchlm"]), why);
  const { doc, lines } = await f.build(shipped(), TODAY, replies(astra("terminal-bench) (Codex)", "terminal-bench) (Terminus 2)")), ["benchlm"]);
  assert.deepEqual(
    rowsOf(doc, TB)
      .filter((r) => r.model === ASTRA)
      .map((r) => [r.effort, r.harness, r.score]),
    [["default", "any", 60.3]],
  );
  assert.ok(lines.includes("benchlm skipped slugs (not ours): 1: other-lab-model-x") && /harness 'Terminus 2'/.test(lines.at(-1)), lines.join("\n"));
});

// ---- refresh and its CLI

test("refresh: writes a valid download whole, keeps the BenchLM answer", async () => {
  const state = newState(),
    run = async (o = {}, over = {}) => {
      const calls = [];
      await f.refresh({ state, today: TODAY, get: replies(over, calls), ...o });
      return [read(state).optional, calls.some((u) => u.includes("benchlm"))];
    };
  assert.deepEqual(await run(), [[], false]);
  assert.deepEqual([read(state), fs.readdirSync(path.join(state, "routing"))], [PLAIN, ["benchmarks.local.json"]]);
  assert.deepEqual([await run({ benchlm: true }), await run(), b.load(state).doc.rows.length], [[["benchlm"], true], [["benchlm"], true], LM.rows.length]);
  await assert.rejects(run({}, LM_BAD[0][0]), /header/);
  await assert.rejects(
    run(
      {},
      {
        epoch: fixture("epoch_eci.csv")
          .toString()
          .replace(/^.*Haiku.*\r?\n/gm, ""),
      },
    ),
    /download refused, nothing written: .*both anchors/,
  );
  assert.deepEqual(read(state), LM);
  assert.deepEqual(
    [await run({ benchlm: false, today: "2026-12-10" }), await run()],
    [
      [[], false],
      [[], false],
    ],
  );
  put(state, "{torn");
  await assert.rejects(run(), /pass --benchlm yes\|no/);
});

/** main() with its output caught. */
async function cli(args, get = replies()) {
  const out = { stdout: "", stderr: "" },
    old = {};
  for (const k of Object.keys(out)) {
    old[k] = process[k].write;
    process[k].write = (s) => {
      out[k] += s;
      return true;
    };
  }
  try {
    return { rc: await f.main(args, get), ...out };
  } finally {
    for (const k of Object.keys(out)) process[k].write = old[k];
  }
}
test("bench_fetch: verdict last, nothing written on a failure", async () => {
  const state = newState(),
    offline = async () => {
      throw new b.BenchError("offline");
    },
    failed = await cli(["refresh", "--state", state], offline);
  assert.deepEqual([failed, fs.existsSync(state)], [{ rc: 1, stdout: "verdict: FAIL (nothing written)\n", stderr: "error: offline\n" }, false]);
  const done = await cli(["refresh", "--state", state, "--benchlm", "yes"]);
  assert.deepEqual([done.rc, done.stdout.split("\n").at(-2), read(state).optional], [0, "verdict: PASS", ["benchlm"]]);
  for (const args of [[], ["show"], ["refresh", "--benchlm", "maybe"], ["refresh", "--nope"]]) assert.equal((await cli(args, offline)).rc, 2, args.join(" "));
  await assert.rejects(
    cli(["refresh", "--state", state], async () => {
      throw new TypeError("a bug");
    }),
    /a bug/,
  ); // only what a source or the disk did is a verdict
});

test("bench_refresh check: shipped file, download, price coverage", () => {
  const state = newState(),
    broken = path.join(tmp, "broken.json"),
    said = [],
    log = console.log,
    run = (...args) => {
      said.length = 0;
      console.log = (l) => said.push(l);
      try {
        return benchRefresh(["check", "--state", state, "--today", TODAY, ...args]);
      } finally {
        console.log = log;
      }
    };
  assert.deepEqual([run(), said.at(-1)], [0, "verdict: PASS (shipped 3 sources, 0 unscored; local download absent)"]);
  fs.writeFileSync(broken, JSON.stringify(edited(shipped(), SHIPPED_BAD[0][1])));
  assert.deepEqual([run("--file", broken), said], [1, ["error: sources[3]: forbidden source (AA / Vals never; Terminal-Bench never shipped)", "verdict: FAIL (1 problem(s))"]]);
  put(state, { v: 1, sources: [], rows: [], kind_proxy: {} });
  assert.deepEqual([run(), said.some((l) => l.includes("unknown top-level key 'kind_proxy'"))], [1, true]);
  put(state, PLAIN);
  const { errors, warnings, rows } = check(b.SHIPPED, state, "2027-12-09");
  assert.deepEqual([rows, warnings.length, errors.includes("no row or unscored entry for priced model gpt-6-luna"), errors.some((e) => e.endsWith("gpt-6.2-sol"))], [PLAIN.rows.length, 3, true, false]);
  assert.throws(() => run("--today", "soon"), /usage/);
});

test("httpGet: bytes, a refusal and a dead host by name", async () => {
  const { createServer } = await import("node:http"),
    seen = [],
    server = createServer((q, r) => {
      seen.push(q.headers["user-agent"]);
      r.statusCode = q.url === "/ok" ? 200 : 503;
      r.end("é");
    });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${server.address().port}`;
  assert.equal(Buffer.from(await f.httpGet(`${at}/ok`)).toString(), "é");
  await assert.rejects(f.httpGet(`${at}/no`), /\/no: HTTP 503/);
  // own port, never connected to: fetch may still hold a pooled socket to `server` -> "other side closed", not a refusal
  const dead = createServer();
  await new Promise((r) => dead.listen(0, "127.0.0.1", r));
  const gone = `http://127.0.0.1:${dead.address().port}`;
  await new Promise((r) => dead.close(r));
  await assert.rejects(f.httpGet(`${gone}/ok`), (e) => e instanceof b.BenchError && /\/ok: fetch failed \(.*ECONN/.test(e.message));
  assert.deepEqual(seen, ["agent-pm-kit-bench-fetch", "agent-pm-kit-bench-fetch"]);
  await new Promise((r) => server.close(r));
});
