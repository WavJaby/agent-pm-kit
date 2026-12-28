// SPDX-License-Identifier: MIT
// The --svg charts: output rules on every fixture state, layout, theme and language; bar widths and mark positions worked out from the fixtures; one-window account; course and left-out lines; the command's errors, which leave stdout empty and the data files unchanged.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { DARK, LIGHT, boardSvg, fullSvg, quotaChart } from "../lib/quota/report/chart.ts";
import { modelOf } from "../lib/quota/report/page/app/model.ts";
import { resolveLang, textsOf } from "../lib/quota/report/text.ts";
import { SOURCE_PLUGIN } from "./harness.mjs";
import { STATES, writeData } from "./report-live-fixtures.mjs";

const NOW = 1_798_000_000; // integer: the fixtures' hours land on whole seconds
const CLI = path.join(SOURCE_PLUGIN, "skills", "delegation-orchestrator", "scripts", "quota_report.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "quota-chart-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ALLOWED = new Set(["svg", "g", "rect", "path", "circle", "line", "text", "tspan", "title"]);
const ctx = (lang = "en", theme = "light") => ({ loc: { lang: resolveLang(lang), now: NOW, list: textsOf(lang).list }, pal: theme === "dark" ? DARK : LIGHT });
const modelOfState = (state, lang = "en", edit = () => {}) => {
  const live = STATES[state](NOW, lang);
  edit(live);
  return modelOf(live, NOW);
};

/** Output rules: allowed elements only, attributes on the element, no style/class/external reference, a background, font family ending generic. */
function assertRules(svg, where) {
  assert.ok(svg.startsWith("<svg "), `${where}: starts with svg`);
  assert.equal(svg.match(/<svg[\s>]/g).length, 1, `${where}: no nested svg`);
  for (const [, close, tag, attrs] of svg.matchAll(/<(\/?)([A-Za-z][\w-]*)([^>]*)>/g)) {
    assert.ok(ALLOWED.has(tag), `${where}: element ${tag}`);
    if (close) continue;
    if (/\sstroke="/.test(attrs)) assert.match(attrs, /stroke-width="/, `${where}: ${tag} stroke without width`);
    if (tag === "text") assert.match(attrs, /font-size="/, `${where}: text without font-size`);
  }
  assert.doesNotMatch(svg, /var\(|<style|<script|foreignObject|\bclass=|\bstyle=|\bhref=|xlink|url\(|@import/, `${where}: forbidden`);
  assert.doesNotMatch(svg.replace("http://www.w3.org/2000/svg", ""), /http/, `${where}: external reference`);
  assert.doesNotMatch(svg, /NaN|undefined|null/, `${where}: no NaN/undefined/null`);
  const root = svg.slice(0, svg.indexOf(">") + 1);
  for (const a of ["xmlns=", "width=", "height=", "viewBox="]) assert.ok(root.includes(a), `${where}: root ${a}`);
  assert.match(svg, /font-family="[^"]*sans-serif"/, `${where}: generic family`);
}

test("output rules hold for every fixture state, layout, theme and language", () => {
  for (const state of ["every", "changed", "rare", "late", "empty"])
    for (const lang of ["en", "zh-TW"])
      for (const theme of ["light", "dark"]) {
        const m = modelOfState(state, lang);
        const where = `${state} ${lang} ${theme}`;
        const board = boardSvg(ctx(lang, theme), m);
        const full = fullSvg(ctx(lang, theme), m);
        assertRules(board, `board ${where}`);
        assertRules(full, `full ${where}`);
        assert.match(board, new RegExp(`<rect x="0" y="0" width="384" height="256" fill="${(theme === "dark" ? DARK : LIGHT).background}"`), `board ${where}: background`);
        assert.match(board, /width="384" height="256" viewBox="0 0 384 256"/, `board ${where}: size`);
      }
});

test("the page chart keeps its class; the standalone output never has one (asserted in the rules)", () => {
  const m = modelOfState("every");
  const svg = quotaChart({ loc: ctx().loc, pal: LIGHT }, m.accounts[0], m.accounts[0].week, "week", 300);
  assert.match(svg, /class="chart"/);
  assert.match(svg, /width="300" height="132"/);
});

/** Bar fills of the board in row order, the track excluded: [width px, fill]. Bars start at x 190, 138 px = 100 %. */
const fills = (svg) => [...svg.matchAll(/<rect x="190" y="[\d.]+" width="([\d.]+)" height="8" fill="([^"]+)"\/>/g)].filter((x) => x[2] !== LIGHT.rule).map((x) => [Number(x[1]), x[2]]);
/** Mark lines (stroke 2, below the header): x of each. */
const markXs = (svg) => [...svg.matchAll(/<line x1="([\d.]+)" x2="\1" y1="([\d.]+)" y2="[\d.]+" stroke-width="2" stroke="[^"]+"\/>/g)].filter((x) => Number(x[2]) >= 20).map((x) => Number(x[1]));
const P = LIGHT.primary,
  E = LIGHT.error,
  O = LIGHT.outline;

test("board: rows fewest-left first, stopped left out; bars are % left, marks at time left", () => {
  const svg = boardSvg(ctx(), modelOfState("every"));
  // account names: bold at x 8 between the header and the course (course title at y 188)
  const names = [...svg.matchAll(/<text x="8" y="([\d.]+)" [^>]*font-weight="bold"[^>]*>([^<]*)<\/text>/g)].filter((x) => Number(x[1]) >= 26 && Number(x[1]) < 176).map((x) => x[2]);
  assert.deepEqual(names.slice(0, 5), ["second", "main", "Group one", "Codex", "Group two"]);
  assert.ok(!svg.includes("retired"), "stopped account is left out");
  assert.ok(svg.includes(">Quota left<") && svg.includes(">left at even use to reset<"), "heading and mark legend");
  // bar = 138 px x % left (second 54 / 67, main 73 / 81, Group one 81 / 75, Codex 85 / 98 (stale: outline), Group two 100 / 100 (idle, all left))
  // second's 7-day forecast runs out before its reset: error colour
  assert.deepEqual(fills(svg), [
    [74.5, P],
    [92.5, E],
    [100.7, P],
    [111.8, P],
    [111.8, P],
    [103.5, P],
    [117.3, O],
    [135.2, O],
    [138, P],
    [138, P],
  ]);
  // mark = 190 + time left x 138 (second 0.5/5 h and 102/168 h left, main 0.9/5 and 134/168, Group one 0.8/5 and 21/168, Codex 3.2/5 and 166/168; Group two idle: none)
  assert.deepEqual(markXs(svg), [203.8, 273.8, 214.8, 300.1, 212.1, 207.3, 278.3, 326.4]);
});

test("board: a run-out window's bar in the error colour; a used-up window's number in it", () => {
  const svg = boardSvg(ctx(), modelOfState("rare"));
  assert.match(svg, new RegExp(`fill="${E}" font-weight="bold" text-anchor="end">0%<`), "used-up number");
  // first estimate's 7-day runs out before its reset: its bar is 98 % of 138 px, error colour
  assert.ok(
    fills(svg).some(([width, fill]) => fill === E && width === 135.2),
    "run-out bar",
  );
});

test("board: course is % left: a filled line from 100, even pace to 0 at the reset, dashed forecast, run-out dot with its time", () => {
  const svg = boardSvg(ctx(), modelOfState("every"));
  // second, 7-day: window began 66 h before now, reset 102 h after; left 67 % now, runs out 268000 s after now at 0 %
  // course: x = 10 + share of window x 364; y = 198 (100 %) .. 228 (0 %); now at x 153, run-out at x 314.3
  assert.match(svg, new RegExp(`<path d="M10 198(L[\\d.]+ [\\d.]+)*L153 207\\.9" fill="none" stroke="${P}"`), "straight pieces from 100 % at the window's start to now");
  assert.match(svg, new RegExp(`<path d="M10 198(L[\\d.]+ [\\d.]+)*L153 207\\.9V228H10Z" fill="${P}" opacity="\\.2"/>`), "filled down to 0 %");
  assert.ok(svg.includes(`<path d="M10 198L374 228" fill="none" stroke="${LIGHT.outline}" stroke-width="1" stroke-dasharray="4 3"/>`), "even pace 100 -> 0");
  assert.ok(svg.includes(`<circle cx="153" cy="207.9" r="4" fill="${P}"/>`), "now at 67 % left");
  assert.ok(svg.includes(`<path d="M153 207.9L314.3 228" fill="none" stroke="${P}" stroke-width="2" stroke-dasharray="5 4"/>`), "forecast from now to the run-out");
  assert.ok(svg.includes(`<circle cx="314.3" cy="228" r="4" fill="${E}"/>`), "run-out dot at 0 %, error colour");
  assert.match(svg, new RegExp(`<text [^>]*fill="${E}"[^>]*>runs out \\S+ \\S+</text>`), "run-out time, en");
  assert.match(boardSvg(ctx("zh-TW"), modelOfState("every", "zh-TW")), new RegExp(`<text [^>]*fill="${E}"[^>]*>\\S+ \\S+ 用完</text>`), "run-out time, zh-TW");
});

test("board: names up to 'example-name-pro' and 'Gemini Models' are not cut", () => {
  const svg = boardSvg(
    ctx(),
    modelOfState("every", "en", (live) => {
      live.accounts[0].name = "example-name-pro";
      live.accounts[3].name = "Gemini Models";
    }),
  );
  assert.ok(svg.includes(">example-name-pro</text>") && svg.includes(">Gemini Models</text>"), "uncut");
  assert.ok(!svg.includes("…"), "no ellipsis");
});

test("board: default course is the account that runs out first; a named account is the course", () => {
  const every = boardSvg(ctx(), modelOfState("every"));
  assert.ok(every.includes("second, 7-day"), "default course");
  assert.ok(boardSvg(ctx(), modelOfState("every"), 384, 256, "main").includes("main, 7-day"), "named course");
  assert.ok(boardSvg(ctx("zh-TW"), modelOfState("every", "zh-TW"), 384, 256, "main").includes("main, 7 天"), "named course, zh-TW");
  assert.throws(() => boardSvg(ctx(), modelOfState("every"), 384, 256, "nobody"), /no account named "nobody"/);
  assert.throws(() => boardSvg(ctx(), modelOfState("every"), 384, 256, "retired"), /stopped/);
});

test("board: one-window account has one bar, named by its length; a 30-day window at 10 of 30 days", () => {
  // main loses its 5 h window; its week becomes a 30-day window at 20 % used, 10 days in
  const svg = boardSvg(
    ctx(),
    modelOfState("every", "en", (live) => {
      const main = live.accounts.find((a) => a.id === "a-ok");
      main.five = null;
      main.week = { ...main.week, length: 30 * 86_400, reset: NOW + 20 * 86_400, used: 20 };
    }),
  );
  assert.ok(svg.includes(">30-day<"), "named by length");
  assert.equal([...svg.matchAll(/>5 h</g)].length, 4, "five-hour labels: second, Group one, Codex, Group two");
  // order by % left: second 54, Group one 75, main 80 (30-day, runs out: error), Codex 85, Group two 101
  assert.deepEqual(fills(svg), [
    [74.5, P],
    [92.5, E],
    [111.8, P],
    [103.5, P],
    [110.4, E],
    [117.3, O],
    [135.2, O],
    [138, P],
    [138, P],
  ]);
  // 10 of 30 days passed: 20 of 30 left = 190 + 138 x 2/3
  assert.ok(markXs(svg).includes(282), "20 of 30 days left = 190 + 138 x 2/3");
});

test("board: too many accounts for the height: fewest left first, a line says how many are left out", () => {
  const m = modelOfState("every");
  const svg = boardSvg(ctx(), m, 384, 200);
  assert.ok(svg.includes(">3 more not shown<"), "left-out line");
  assert.ok(svg.includes(">second<") && svg.includes(">main<"));
  assert.ok(!svg.includes(">Group one<") && !svg.includes(">Codex<") && !svg.includes(">Group two<"));
  assert.ok(boardSvg(ctx("zh-TW"), modelOfState("every", "zh-TW"), 384, 200).includes("另有 3 個未顯示"));
});

test("board: a name with markup is escaped", () => {
  const svg = boardSvg(
    ctx(),
    modelOfState("every", "en", (live) => {
      live.accounts[0].name = '<img src=x onerror="window.__ran=1"><b>bold</b>';
    }),
  );
  assert.ok(svg.includes("&lt;img src=x"), "name escaped, then cut to fit");
  assert.doesNotMatch(svg, /<img|<b>/);
});

test("board: empty data says so; sizes below the minimum throw", () => {
  assert.ok(boardSvg(ctx(), modelOfState("empty")).includes("No account available"));
  assert.throws(() => boardSvg(ctx(), modelOfState("every"), 300, 256), /too small for board/);
  assert.throws(() => boardSvg(ctx(), modelOfState("every"), 384, 150), /too small for board/);
  assert.throws(() => fullSvg(ctx(), modelOfState("every"), 600), /too small for full/);
  assert.throws(() => fullSvg(ctx(), modelOfState("every"), 960, 200), /too small for full/);
});

test("late data: readings are old, so the rows and the full charts show the reading time", () => {
  const board = boardSvg(ctx(), modelOfState("late"));
  assert.ok(board.includes("read "), "board rows show the reading time");
  const full = fullSvg(ctx(), modelOfState("late"));
  assert.ok(full.includes("stopped "), "full shows the stop at the reading");
});

/** Runs the command with HOME at `home`; returns status, stdout, stderr. */
function run(home, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
let seq = 0;
/** A fresh home with data/live.js from `state` (default every) and the other data files beside it. */
function home(state = "every", lang = "en") {
  const h = path.join(TMP, `h${seq++}`),
    dir = path.join(h, ".agent-pm-kit", "reports", "quota");
  writeData(dir, "live", STATES[state](Date.now() / 1000, lang));
  writeData(dir, "history", { schema: 1, kind: "history", gen: Math.floor(Date.now() / 1000) });
  return { h, dir, live: path.join(dir, "data", "live.js") };
}
const mtimes = (dir) =>
  fs
    .readdirSync(path.join(dir, "data"))
    .map((f) => fs.statSync(path.join(dir, "data", f)).mtimeMs)
    .join(",");

test("command: board and full print one svg on stdout and install or refresh nothing", () => {
  const { h, dir } = home();
  const before = mtimes(dir);
  const board = run(h, ["--svg", "board"]);
  assert.equal(board.status, 0, board.err);
  assert.equal(board.err, "");
  assert.ok(board.out.startsWith("<svg "));
  assert.equal(board.out.split("<svg").length - 1, 1);
  assert.ok(board.out.includes('width="384" height="256"'), "default size");
  const full = run(h, ["--svg", "full", "--theme", "dark", "--lang", "zh-TW"]);
  assert.equal(full.status, 0, full.err);
  assert.ok(full.out.includes('width="960"'), "default full width");
  assert.ok(full.out.includes(DARK.background), "dark background");
  assert.ok(full.out.includes("額度"), "zh-TW title");
  assert.ok(!fs.existsSync(path.join(dir, "index.html")), "no page written");
  assert.equal(mtimes(dir), before, "data files unchanged");
});

test("command: default language is the reply language; --help names --svg", () => {
  const { h } = home();
  fs.writeFileSync(path.join(h, ".agent-pm-kit", "options.json"), JSON.stringify({ reply_language: "zh-TW" }));
  assert.ok(run(h, ["--svg", "board"]).out.includes("額度剩餘"));
  assert.ok(run(h, ["--help"]).out.includes("--svg board|full"));
});

test("command: each error exits non-zero with a stderr message, empty stdout and unchanged data files", () => {
  const cases = [
    { name: "no data", setup: (x) => fs.rmSync(x.live), args: ["--svg", "board"], code: 1, msg: /no data file/ },
    { name: "unreadable data", setup: (x) => fs.writeFileSync(x.live, "not a payload"), args: ["--svg", "board"], code: 1, msg: /unreadable/ },
    { name: "schema", setup: (x) => writeData(x.dir, "live", STATES.schema(NOW, "en")), args: ["--svg", "board"], code: 1, msg: /schema 2/ },
    { name: "layout", args: ["--svg", "pie"], code: 2, msg: /unknown layout/ },
    { name: "account", args: ["--svg", "board", "--account", "nobody"], code: 1, msg: /no account named/ },
    { name: "stopped account", args: ["--svg", "board", "--account", "retired"], code: 1, msg: /stopped/ },
    { name: "language", args: ["--svg", "board", "--lang", "fr"], code: 2, msg: /unknown language/ },
    { name: "theme", args: ["--svg", "board", "--theme", "blue"], code: 2, msg: /unknown theme/ },
    { name: "board size", args: ["--svg", "board", "--size", "300x256"], code: 1, msg: /too small for board/ },
    { name: "full size", args: ["--svg", "full", "--size", "600x800"], code: 1, msg: /too small for full/ },
    { name: "size format", args: ["--svg", "board", "--size", "big"], code: 2, msg: /WxH/ },
    { name: "account on full", args: ["--svg", "full", "--account", "main"], code: 2, msg: /--account is for board/ },
    { name: "open with svg", args: ["--svg", "board", "--open"], code: 2, msg: /only reads/ },
    { name: "theme without svg", args: ["--theme", "dark"], code: 2, msg: /need --svg/ },
  ];
  for (const c of cases) {
    const { h, dir, live } = home();
    c.setup?.({ dir, live });
    const before = fs.existsSync(path.join(dir, "data")) ? mtimes(dir) : "";
    const r = run(h, c.args);
    assert.equal(r.status, c.code, `${c.name}: exit ${r.status} ${r.err}`);
    assert.equal(r.out, "", `${c.name}: stdout empty`);
    assert.match(r.err, c.msg, `${c.name}: message`);
    if (before) assert.equal(mtimes(dir), before, `${c.name}: data unchanged`);
  }
});
