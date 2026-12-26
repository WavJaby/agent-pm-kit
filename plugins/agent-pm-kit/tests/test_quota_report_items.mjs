// SPDX-License-Identifier: MIT
// The report page's HTML (lib/quota/report/{html,item,items*}.ts) on a small fixture, in both languages. Expected values are worked by hand from the inputs beside them.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import "./harness.mjs";
import { POOL_DEFAULTS, poolOf } from "../lib/quota/pool.ts";
import { tabsOf, viewOf } from "../lib/quota/report/data.ts";
import { details, dotWhisker, hbar, niceMax, raw, table } from "../lib/quota/report/html.ts";
import { dispatchItem } from "../lib/quota/report/items-dispatch.ts";
import { SECTIONS, reportHtml } from "../lib/quota/report/items.ts";
import { textsOf } from "../lib/quota/report/text.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "report-items-")),
  old = Object.fromEntries(["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME"].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HOME: home, USERPROFILE: home });
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;
after(() => {
  for (const [k, v] of Object.entries(old))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(home, { recursive: true, force: true });
});

const en = textsOf("en"),
  zh = textsOf("zh-TW"),
  H = 3600,
  NOW = new Date(2026, 11, 10, 12).getTime() / 1000;
const EVIL = '<img src=x onerror=alert(1)>&"',
  EVIL_HTML = "&lt;img src=x onerror=alert(1)&gt;&amp;&quot;";
const session = (id, more = {}) => ({ project: "home-proj", machine: "local", child: false, parent: null, title: `title ${id}`, prompt: null, first: null, delegated: false, scope: "main", id, acct: null, task: null, phase: null, task_kind: null, ...more });
const rec = (t, fam, file, tok, usd, acct) => ({ t, fam, path: file, tokens: [tok, 0, 0, 0, 0], usd, acct });
const pool = (platform, plan, acct, rows, recs, sessions, more = {}) => poolOf({ platform, plan, since: NOW - 2 * H, rows: rows.map((r) => ({ acct, reset5: NOW + 2 * H, reset: NOW + 72 * H, ...r })), recs, sessions: new Map(sessions), left: {}, unread: null, ...more }, { ...POOL_DEFAULTS, levels: false }, {}, NOW);
/** Claude: 10 -> 20 -> 30 % of 5 h, one opus response of $4; Codex: names from transcripts that are markup. */
const claude = () =>
  pool(
    "claude",
    "max5x",
    "acc1",
    [0, 1, 2].map((i) => ({ t: NOW - (2 - i) * H, used5: 10 * (i + 1), used7: 20 + i })),
    [rec(NOW - H / 2, "opus", "a", 1e6, 4, "acc1")],
    [["a", session("a")]],
  );
const codex = () =>
  pool(
    "codex",
    "codex",
    "codex",
    [
      { t: NOW - H, used5: 1, used7: 1 },
      { t: NOW, used5: 2, used7: 1 },
    ],
    [rec(NOW - 60, EVIL, "b", 2e6, null, "codex")],
    [["b", session("b", { title: EVIL, project: EVIL, task: EVIL, scope: "delegated" })]],
  );
const page = (texts, pools = [claude(), codex()]) => reportHtml(texts, pools, { now: NOW, pol: {}, machines: ["local", EVIL], icons: home });
const bodyOf = (html) => html.slice(html.indexOf("<main>"), html.indexOf("</main>"));
/** {tab: {item: html}} of a page. */
const itemsOf = (html) =>
  Object.fromEntries(
    bodyOf(html)
      .split('<div class="tabp" data-tab="')
      .slice(1)
      .map((tab) => [
        tab.slice(0, tab.indexOf('"')),
        Object.fromEntries(
          tab
            .split('<div class="item" data-item="')
            .slice(1)
            .map((x) => [x.slice(0, x.indexOf('"')), x]),
        ),
      ]),
  );
const has = (html, ...parts) => {
  for (const p of parts) assert.ok(html.includes(p), `missing: ${p}\nin: ${html.slice(0, 1500)}`);
};
const pages = { en: page(en), zh: page(zh) },
  items = { en: itemsOf(pages.en), zh: itemsOf(pages.zh) };

test("pieces: escaping of cells, folding, axis ends", () => {
  assert.equal(table(["a<"], [["<b>", 1, raw("<i>x</i>")]], { cls: "c" }), '<table class="c" data-class="bounded"><thead><tr><th>a&lt;</th></tr></thead><tbody><tr><td>&lt;b&gt;</td><td>1</td><td><i>x</i></td></tr></tbody></table>');
  assert.equal(table([], [], { summary: "0 rows", lead: "L" }), '<details data-class="growing"><summary>0 rows</summary>L<table class="" data-class="growing"><thead><tr></tr></thead><tbody></tbody></table></details>');
  assert.equal(details("s", "x", "chart"), '<details data-class="chart" open><summary>s</summary>x</details>');
  assert.deepEqual([0, 0.03, 1, 18.7, 21, 30, 100].map(niceMax), [1, 0.05, 1, 20, 25, 50, 100]);
});

test("charts: bar length and an unbounded band end at the frame", () => {
  const bars = hbar(
    [
      { name: "a<", value: 10, cls: "s1", tip: 'x"<', marks: [] },
      { name: "b", value: 5, cls: "s2", tip: "", marks: ["claude"], label: "<b>5</b>", attrs: 'data-k="1"' },
    ],
    "L",
    (v) => `$${v}`,
  );
  has(bars, 'viewBox="0 0 720 96"', '<rect class="s1" x="300" y="18" width="360.0"', '<rect class="s2" x="300" y="42" width="180.0"', ">a&lt;</text>", 'data-tip="x&quot;&lt;"', ">$10</text>", "><b>5</b></text>", ' data-k="1"/>', 'href="#ic-claude" x="279.0"');
  has(dotWhisker(en, [{ name: "k", cls: "s1", row: [2, 1, Infinity] }], "L", "$/%"), 'x1="347.6" x2="704.0"', 'cx="585.2"', "k: 2.000 $/% (10-90 %: 1.000..inf)"); // axis 0..2.5 over 594 px from 110
});

test("page: every section and item in every tab, the platform's own block only where it exists", () => {
  for (const got of Object.values(items)) {
    assert.deepEqual(Object.keys(got), ["all", "claude:max5x", "codex"]);
    for (const [tab, mine] of Object.entries(got))
      assert.deepEqual(
        Object.keys(mine),
        SECTIONS.flatMap(([, , names]) => names).filter((n) => n !== "extra" || tab !== "codex"),
        tab,
      );
  }
  for (const html of Object.values(pages))
    for (const i of [0, 1, 2])
      assert.deepEqual(
        [...html.matchAll(new RegExp(`<h2 id="t${i}-(sec-[a-z]+)"`, "g"))].map((m) => m[1]),
        SECTIONS.map(([id]) => id).filter((id) => id !== "sec-extra" || i < 2),
      );
  has(pages.en, '<html lang="en">', "<title>Quota report 2026-12-10</title>", "generated 2026-12-10 12:00 &#183; Claude 3 samples &#183; 1 API calls &#183; Codex 2 samples", 'value="all" checked>');
  has(pages.zh, '<html lang="zh-Hant-TW">', "額度報告 2026-12-10");
  assert.equal(reportHtml(en, [], { now: NOW, pol: {}, machines: [], icons: home }), null);
});

test("meters: use, even use, reset, verdict, rate", () => {
  const five = (lang) => items[lang]["claude:max5x"].meters.split('<div class="meter"')[1]; // live value = the shown integer - half a step; 10 %/h for 2 h more -> 49.5 %; 3 of 5 h gone -> 60 %
  has(five("en"), 'data-quota="5h" data-state="lasts" data-used="29.5000" data-left="70.5000"', '<div class="mv">29.50%<small>', "70.50% left", "resets in 2 h 0 min", 'style="left:60.00%"', "off by -30.5 points", "lasts to the reset (about 50% then); rate 10.00 %/h", "(0 min ago)");
  has(five("zh"), 'data-state="lasts" data-used="29.5000"', 'data-linear="60.0000"', "差 -30.5 個百分點");
});

test("spend: today, models, owners, sessions of the priced pool; a pool without a price says so", () => {
  const { today, "model-table": models, owners, "sess-table": sessions, "stack-usd": stack } = items.en["claude:max5x"];
  has(today, 'data-n="1" data-usd="4.0000" data-mtok="1.0000"', '<span class="q-usd">$4.00</span>', 'data-spend="[[&quot;acc1&quot;,&quot;opus&quot;,4]]" data-basis="5h=none;7d=none"', "5h — · 7d —");
  has(models, "opus</td><td>1</td><td>1.00</td><td>0.00</td><td>0.00</td><td>4.00</td><td>100.0%</td><td>4.00</td><td>4.00</td>");
  has(owners, "<td>acc1</td><td></td><td>pace</td>", "<td>100.0%</td><td>30%</td><td>22%</td><td>–</td>");
  has(sessions, "<td>home-proj</td><td>title a</td><td>a</td><td>1</td><td>4.00</td><td>0.00</td><td>1.00</td><td>100.0%</td>");
  has(stack, 'data-slot="spend-usd"', 'data-pool="claude:max5x"');
  for (const name of ["dpp", "hourly", "tod", "stack-usd", "model-bars", "fit-dots", "fit-table", "series", "excluded"]) has(items.en.codex[name], 'data-empty="cannot" data-why="why_noprice"');
  has(items.en.all["model-bars"], 'data-why="why_pools"');
  has(items.en.codex.dispatch, 'data-why="why_nodispatch"');
  has(items.en.all.dispatch, 'data-empty="few" data-why="u_dispatch" data-n="0" data-k="1"');
  has(items.en.all.meters, '<h3 class="plath" data-pool="claude:max5x"><span class="icw" data-tier="max 5x">', 'data-pool="codex"');
});

test("names from transcripts are text everywhere, tooltips included", () => {
  for (const [lang, html] of Object.entries(pages)) {
    assert.ok(!bodyOf(html).includes("<img"), lang);
    const { codex } = items[lang];
    for (const name of ["today", "sess-table", "tasks", "model-table", "tok"]) has(codex[name], EVIL_HTML);
    has(codex["conv-bars"], `data-tip="Codex · ${EVIL_HTML}`, `data-models="${EVIL_HTML}"`); // escaped once: the script shows a tip as text
    has(items[lang]["claude:max5x"].machines, EVIL_HTML);
  }
  assert.match(pages.en, /tip\.textContent\s*=\s*h\.dataset\.tip/);
  assert.doesNotMatch(pages.en, /innerHTML\s*=\s*h\.dataset/);
});

test("hourly chart: its $ are named as unscaled in both languages", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ t: NOW - (5 - i) * H, used5: 10 * i, used7: i, reset5: NOW + H })),
    recs = Array.from({ length: 5 }, (_, i) => rec(NOW - (4.5 - i) * H, "opus", "a", 1e6, 4 + i, "acc1"));
  const of = (texts) => itemsOf(page(texts, [pool("claude", "pro", "acc1", rows, recs, [["a", session("a")]], { since: NOW - 5 * H })]))["claude:pro"].hourly;
  has(of(en), 'data-slot="over-5h"', "5 usable", "not scaled to today's quota limits; the time-of-day chart is scaled");
  has(of(zh), "未換算到今天的額度上限；一日時段圖則已換算");
});

test("dispatch: medians per stage from finished workers, share over all stages, running marked", () => {
  const K = 1000,
    part = (k, usd = k / K) => ({ n: 1, tok: k * K, usd }),
    stages = (I, E, T, G, W) => ({ stages: Object.fromEntries(Object.entries({ I, E, T, G, W }).map(([s, k]) => [s, k === null ? null : { ...part(k), calls: 1, ctx: [0, 0], wall: 1 }])) });
  const row = (id, more) => ({ id, task: `t-${id}`, role: "implementer", model: "opus", tool: "Agent", t: NOW - H, pm: "a", worker: "w", running: false, shared: null, A: null, B_tok: null, calls: null, wall_s: null, D: null, cost: null, ...more });
  const dispatch = [row("1", { A: part(100, 1), shared: 1, B_tok: 500, cost: stages(200, 300, null, 100, null), D: part(800), calls: 5, wall_s: 90 }), row("2", { task: EVIL, cost: stages(400, 100, 100, 100, 100), D: part(900) }), row("3", { running: true, cost: stages(999, null, null, null, null), D: part(2000) })];
  const of = (texts) => {
      const tabs = tabsOf(texts, [viewOf(texts, claude(), NOW)], {});
      return dispatchItem(tabs[1], { texts, dispatch, ledger: "L<" }).html;
    },
    html = of(en);
  has(html, "Ledger L&lt;.", "<td>Intake: before the first work write</td><td>2</td><td>300K</td><td>200K</td><td>400K</td><td>0.30</td><td>42.9%</td>", "<td>Test: test commands</td><td>1</td><td>100K</td><td>100K</td><td>100K</td><td>0.10</td><td>7.1%</td>"); // 600 of 1400 K; 100 of 1400 K
  has(html, "<td>Brief (tokens, estimate)</td><td>1</td><td>500</td><td>500</td><td>500</td><td>–</td><td>–</td>", "<td>Worker total (with sub-agents)</td><td>2</td><td>850K</td><td>800K</td><td>900K</td><td>0.85</td><td>–</td>");
  has(html, "<td>2026-12-10</td><td>3</td><td>100K</td><td>500</td><td>300K</td><td>200K</td><td>100K</td><td>100K</td><td>100K</td><td>850K</td>");
  has(html, "<td>12-10 11:00</td><td>t-1</td><td>implementer</td><td>opus</td><td>100K</td><td>1</td><td>500</td><td>200K</td><td>300K</td><td>–</td><td>100K</td><td>–</td><td>800K</td><td>5</td><td>90 s</td>", `<td>${EVIL_HTML}</td>`, "<td>2.00M (running)</td>");
  has(of(zh), "<td>接收：第一次工作寫入之前</td><td>2</td><td>300K</td>", "2.00M (執行中)");
  for (const texts of [en, zh]) assert.doesNotMatch(of(texts), /C1|I \/ D/);
});

test("forecast table of an Antigravity pool: its cadence note reads the sampler interval in both languages", () => {
  const ag = pool(
    "antigravity",
    "pro",
    "Claude and GPT models",
    [0, 1, 2].map((i) => ({ t: NOW - (2 - i) * H, used5: 10 * (i + 1), used7: 20 + i })),
    [rec(NOW - H / 2, "claude-sonnet-5-5", "a", 1e6, 3, "Claude and GPT models")],
    [["a", session("a")]],
  );
  assert.ok(page(en, [ag]).includes("One reading every 5 min."));
  assert.ok(page(zh, [ag]).includes("每 5 分鐘一筆讀數。"));
});
