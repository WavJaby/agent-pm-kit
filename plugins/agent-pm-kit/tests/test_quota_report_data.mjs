// SPDX-License-Identifier: MIT
// lib/quota/report/*.ts below the page's HTML: texts, shipped assets, the SVG allow-list, chart and conversation data. Expected values are worked by hand from the inputs beside them.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { PLUGIN, SOURCE_PLUGIN } from "./harness.mjs";
import { Random } from "../lib/quota/numeric.ts";
import { POOL_DEFAULTS, poolOf } from "../lib/quota/pool.ts";
import { conversations, forecastEnd, hourStacks, hourlyData, lineData, modelHues, pageData, pctText, perPct, shareText, tabsOf, tierText, todData, viewOf } from "../lib/quota/report/data.ts";
import { MARK_MAX, fetchIcons, iconDefs, iconUrl, markSymbol, ownerMarks } from "../lib/quota/report/icons.ts";
import { pageHtml, uplot } from "../lib/quota/report/page.ts";
import { fill, plain } from "../lib/quota/report/fill.ts";
import { reasonText, textsOf } from "../lib/quota/report/text.ts";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "report-data-")),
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
  H = 3600;

// ---- texts and assets

const fields = (s) => [...s.matchAll(/\{[^}]*\}/g)].map((m) => m[0]).sort();
const shape = (v) =>
  typeof v === "string"
    ? fields(v)
    : Array.isArray(v)
      ? v.map(shape)
      : Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, shape(x)]),
        );
test("texts: same keys, list lengths and fields in both languages", () => {
  assert.ok(Object.keys(en.list).length > 300);
  assert.deepEqual(shape(zh.list), shape(en.list));
});

test("texts: language codes, formats, a missing field", () => {
  const got = (code) => {
    const s = textsOf(code);
    return [s.lang, s.fallback];
  };
  for (const code of ["", null, "en", "EN-gb"]) assert.deepEqual(got(code), ["en", null]);
  for (const code of ["zh", "zh-TW", " ZH-hk"]) assert.deepEqual(got(code), ["zh-Hant-TW", null]);
  assert.deepEqual(
    [got("fr"), got("ja-JP")],
    [
      ["en", "fr"],
      ["en", "ja-JP"],
    ],
  );
  assert.equal(fill("{a} {b:g} {c:.2f} {d:+.1f} {e:.1%} {f:02d} {g:.2f}", { a: "x", b: 2.5, c: 1, d: 3, e: 0.256, f: 7, g: Infinity }), "x 2.5 1.00 +3.0 25.6% 07 inf");
  assert.throws(() => fill("{a}", { b: 1 }), /no value for \{a\}/);
  assert.throws(() => fill("{a:x}", { a: 1 }), /format x/);
  assert.equal(plain("&lt;0.01 % &#183; &amp;"), "<0.01 % · &");
  assert.equal(reasonText(en, "never seen"), "never seen");
});

test("assets: shipped as in the source; another uPlot build is refused", () => {
  const files = ["page/page.html", "page/page.css", "page/page.js", "strings/en.json", "strings/zh-TW.json"].map((f) => `lib/quota/report/${f}`).concat(["uplot.min.js", "uplot.min.css"].map((f) => `skills/delegation-orchestrator/scripts/vendor/uplot/${f}`));
  for (const f of files) assert.ok(fs.readFileSync(path.join(PLUGIN, f)).equals(fs.readFileSync(path.join(SOURCE_PLUGIN, f))), f);
  assert.ok(uplot("uplot.min.js").length > 10_000);
  fs.writeFileSync(path.join(home, "uplot.min.js"), "/*! uPlot (v1.6.31) */");
  assert.throws(() => uplot("uplot.min.js", home), /not uPlot 1\.6\.32/);
});

test("page: every place filled once, inserted text not searched, data cannot close its script", () => {
  const html = pageHtml({ lang: "en", title: "TT", gen: "%BODY%", icons: "", mode: "", tabs: "", tabCss: "#tabcss{}", controls: "", body: "<b>body</b>", qdata: { x: "</script><i>" } });
  assert.deepEqual([html.split("<b>body</b>").length, html.split("%BODY%").length, html.split("#tabcss{}").length], [2, 2, 2]);
  assert.ok(html.includes('{"x":"<\\/script><i>"}'));
  assert.deepEqual(html.match(/%(?:LANG|TITLE|GEN|ICONS|MODE|TABS|TABCSS|CONTROLS|DATA|CSS|JS|ULIBCSS|ULIBJS)%/g), null);
});

// ---- marks

const svg = (inner, attrs = "") => `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${attrs}>${inner}</svg>`;
const inside = (text) => markSymbol("claude", text)?.replace(/^<symbol id="ic-claude" viewBox="0 0 24 24"><g fill="currentColor">(.*)<\/g><\/symbol>$/, "$1") ?? null;
const DOT = '<path d="M0 0h1"/>';

test("marks: shapes and geometry kept; each other element and attribute dropped", () => {
  assert.equal(inside(svg('<g transform="translate(1 1)"><circle cx="12" cy="12" r="5"/></g><rect width="2" height="2" fill-rule="evenodd"/>')), '<g transform="translate(1 1)"><circle cx="12" cy="12" r="5"/></g><rect width="2" height="2" fill-rule="evenodd"/>');
  for (const el of ["script", "style", "foreignObject", "use", "a", "text", "animate", "set", "defs", "filter", "iframe", "symbol"]) assert.equal(inside(svg(`<${el} href="#x"><path d="M9 9"/></${el}>${DOT}`)), DOT, el);
  for (const attr of [
    'onclick="alert(1)"',
    'onload="x"',
    'style="fill:red"',
    'fill="url(https://x.test/a)"',
    'stroke="red"',
    'href="https://x.test"',
    'xlink:href="#a"',
    'id="x"',
    'class="x"',
    'filter="url(#f)"',
    'x="expression(alert(1))"',
    'transform="url(#a)"',
    'fill-rule="url(#a)"',
    'opacity="var(--x)"',
    'x="&#106;s"',
  ])
    assert.equal(inside(svg(`<path d="M0 0h1" ${attr}/>`, ' onload="alert(1)"')), DOT, attr);
  assert.equal(inside(svg('<path d="url(#a)"/>')), "<path/>");
});

test("marks: files refused whole", () => {
  const refused = {
    doctype: `<!DOCTYPE svg [<!ENTITY x "y">]>${svg(DOT)}`,
    entity: svg(`<!ENTITY x "y">${DOT}`),
    "unknown entity": svg(`${DOT}&x;`),
    "not svg": `<html>${DOT}</html>`,
    "no viewBox": `<svg>${DOT}</svg>`,
    "viewBox of 3": `<svg viewBox="0 0 1">${DOT}</svg>`,
    "viewBox words": `<svg viewBox="0 0 a b">${DOT}</svg>`,
    "empty viewBox": `<svg viewBox="0 0 0 1">${DOT}</svg>`,
    "nothing drawable": svg("<script>1</script><g></g>"),
    broken: "<svg viewBox=",
    unclosed: `<svg viewBox="0 0 1 1">${DOT}`,
    crossed: svg("<g><path></g></path>"),
    "attribute twice": svg('<path d="M0 0" d="M1 1"/>'),
    "undeclared prefix": svg('<x:path d="M0 0"/>'),
    "two roots": svg(DOT) + svg(DOT),
    "text after": `${svg(DOT)}x`,
    "too large": svg(DOT + " ".repeat(MARK_MAX)),
  };
  for (const [what, text] of Object.entries(refused)) assert.equal(markSymbol("claude", text), null, what);
  assert.notEqual(markSymbol("claude", `\uFEFF<?xml version="1.0"?><!-- c -->${svg(DOT)}\n`), null);
});

const PNG = Buffer.from("\x89PNG\r\n\x1a\n0123456789", "latin1"),
  JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]),
  WEBP = Buffer.from("RIFF\x0c\0\0\0WEBPVP8L", "latin1");
const url = (kind, bytes) => `data:image/${kind};base64,${bytes.toString("base64")}`,
  image = (href, attrs = "") => svg(`<image${attrs} href="${href}"/>`);
test("marks: a raster image only as png, jpeg or webp data of that kind, rebuilt", () => {
  const png = url("png", PNG);
  assert.equal(inside(image(png, ' x=" 1 " y="2" width="126" height="124" preserveAspectRatio="xMidYMid   meet"')), `<image x="1" y="2" width="126" height="124" preserveAspectRatio="xMidYMid meet" href="${png}"/>`);
  for (const [kind, bytes] of [
    ["jpeg", JPEG],
    ["webp", WEBP],
  ])
    assert.equal(inside(image(url(kind, bytes))), `<image href="${url(kind, bytes)}"/>`);
  assert.equal(inside(image(png.replace(/(.{40})/g, "$1\n ").replace(/^data:\S+\s*\S*?,/, "data:image/png;base64,"))), `<image href="${png}"/>`, "wrapped");
  assert.equal(inside(svg(`<image xlink:href="${png}"/>`)), `<image href="${png}"/>`);
  const refused = {
    "svg+xml": image(url("svg+xml", Buffer.from("<svg/>"))),
    gif: image(url("gif", Buffer.from("GIF89a"))),
    https: image("https://x.test/c.png"),
    relative: image("../c.png"),
    javascript: image("javascript:alert(1)"),
    "png holding jpeg": image(url("png", JPEG)),
    "jpeg holding png": image(url("jpeg", PNG)),
    "webp holding png": image(url("webp", PNG)),
    "RIFF but no WEBP": image(url("webp", Buffer.from("RIFF\x0c\0\0\0WAVEfmt ", "latin1"))),
    "cut base64": image("data:image/png;base64,QUJ"),
    "no href": svg("<image/>"),
    "href twice": svg(`<image xlink:href="${png}" href="${png}"/>`),
    "foreign href": svg(`<image xmlns:f="urn:f" f:href="${png}"/>`),
    onload: image(png, ' onload="alert(1)"'),
    style: image(png, ' style="fill:red"'),
    id: image(png, ' id="x"'),
    transform: image(png, ' transform="rotate(1)"'),
    "length with unit": image(png, ' width="10px"'),
    aspect: image(png, ' preserveAspectRatio="xMidYMid bogus"'),
    "too large": image(url("png", Buffer.concat([PNG, Buffer.alloc(48 << 10)]))),
  };
  for (const [what, text] of Object.entries(refused)) assert.equal(markSymbol("claude", text), null, what);
});

test("marks: download saves usable ones only; a saved mark replaces its letter", async () => {
  const dir = path.join(home, "icons"),
    asked = [];
  const got = await fetchIcons(dir, async (u) => {
    asked.push(u);
    if (u.includes("googlegemini")) throw new Error("HTTP 404");
    return Buffer.from(svg(DOT));
  });
  assert.deepEqual([got.saved, fs.readdirSync(dir), asked], [1, ["claude.svg"], [iconUrl("claude"), iconUrl("googlegemini")]]);
  assert.deepEqual(
    got.lines.map((l) => l.split(" ").slice(0, 2).join(" ")),
    [`saved ${path.join(dir, "claude.svg")}`.split(" ").slice(0, 2).join(" "), "missing openai:", "missing gemini:", "missing antigravity:"],
  );
  const bad = path.join(home, "bad"),
    none = await fetchIcons(bad, async () => Buffer.from(svg("<script>1</script>")));
  assert.deepEqual([none.saved, fs.readdirSync(bad), none.lines.filter((l) => l.includes("not a usable SVG")).length], [0, [], 2]);
  const defs = iconDefs(dir);
  assert.ok(defs.includes(DOT) && !defs.includes(">C</text>") && defs.includes(">O</text>"));
  assert.deepEqual([ownerMarks("antigravity", "Claude and GPT models"), ownerMarks("antigravity", "x"), ownerMarks("codex", "claude")], [["claude", "openai"], ["antigravity"], ["openai"]]);
});

// ---- charts

test("quota line: vertices, windows, Fable's share with its cap, a flag at the nearest reading", () => {
  const r = (t, used, reset, fable7) => ({ t, acct: "A", used7: used, reset, used5: used, reset5: reset, fable7 }),
    rows = [r(0, 10, 9000), r(60, 10, 9000), r(120, 12, 9000, 3), r(180, 12, 9000, 4), r(9060, 1, 99000)];
  const flag = { kind: "outlier", rule: "resid", detail: "", du: 2, pred: 0.5, hi: 0.5, sigma: 0.4 },
    d = lineData(en, rows, "7d", [{ t0: 60, t1: 118, flag, acct: "A" }]);
  assert.deepEqual(
    [d.ser, d.fable, d.caps[0][0]],
    [
      [
        {
          a: "A",
          cls: "s1",
          win: [
            [
              [0, 10],
              [120, 12],
              [180, 12],
            ],
            [[9060, 1]],
          ],
        },
      ],
      [
        {
          a: "A",
          win: [
            [
              [120, 3],
              [180, 4],
            ],
          ],
        },
      ],
      50,
    ],
  );
  assert.deepEqual(d.flags, [[118, 12, "outlier", "A", "outlier (cause unknown): residual +1.50% > 3 x sigma 0.40", 60]]);
  assert.deepEqual([lineData(en, rows, "5h").fable, lineData(en, rows, "5h").caps], [[], []]);
});

test("hourly: $/% with the rounding band; a flagged hour is drawn, not fitted; a gap starts a run", () => {
  const d = hourlyData(
    [
      { t: 0, usd: 6, du: 3 },
      { t: H, usd: 2, du: 1 },
      { t: 2 * H, usd: 1, du: 0 },
      { t: 10 * H, usd: 2, du: 1 },
    ],
    { [H]: "other" },
  );
  assert.deepEqual(d.pts, [
    [0, 6, 3, 2, 1.5, 3, ""],
    [H, 2, 1, 2, 1, null, "other"],
    [2 * H, 1, 0, null, null, null, ""],
    [10 * H, 2, 1, 2, 1, null, ""],
  ]);
  assert.deepEqual(d.runs, [
    [2, [H / 2, 2.5 * H], null, null, null],
    [1, [10.5 * H, 10.5 * H], null, null, null],
  ]);
  const flat = hourlyData(Array.from({ length: 6 }, (_, i) => ({ t: i * H, usd: 8, du: 4 }))).runs[0]; // $2 per % throughout
  assert.deepEqual([flat[0], flat[1].length, new Set([...flat[2], ...flat[3], ...flat[4]])], [6, 60, new Set([2])]);
});

test("time of day: days newest first, a trend per zone", () => {
  const noon = new Date(2027, 0, 5, 12).getTime() / 1000,
    d = todData(
      [
        { t: noon, usd: 8, du: 4 },
        { t: noon + H, usd: 8, du: 4 },
        { t: noon + 26 * H, usd: 8, du: 4 },
        { t: noon + 27 * H, usd: 8, du: 0 },
      ],
      { [noon + 27 * H]: "other" },
    );
  assert.deepEqual([d.days, d.pts.map((p) => p[6]), d.ndays, d.ntr, d.n_all], [["01-06", "01-05"], [1, 1, 0, -1], 2, 3, 4]);
  for (const zone of ["local", "utc", "pt"]) assert.deepEqual([d.trend[zone][0].length, new Set(d.trend[zone][1].filter((v) => v !== null))], [97, new Set([2])], zone);
  assert.equal(todData([{ t: noon, usd: 8, du: 4 }]).trend.local, null);
});

test("time of day: a constant rate stays that rate, also beside a clock hour that holds all points near it", () => {
  const day = (d, h) => new Date(2027, 0, d, h).getTime() / 1000,
    hours = [1, 2, 3, 4, 5, 6]
      .flatMap((d) => [
        [d, 3],
        [d, 12],
        [d, 13],
      ])
      .map(([d, h], i) => ({ t: day(d, h), usd: 2 * (1 + (i % 5)), du: 1 + (i % 5) }));
  const [grid, ...curves] = todData(hours).trend.local,
    drawn = (from, to) => curves.map((v) => new Set(v.filter((_, i) => grid[i] >= from && grid[i] <= to)));
  assert.deepEqual([drawn(0, 24)[0], drawn(12, 14)[0]], [new Set([null, 2]), new Set([2])]); // $2 per %
  assert.deepEqual(
    drawn(1, 6),
    curves.map(() => new Set([null])),
  ); // only 03:00 near: neither line nor band
});

test("forecast ends, inverted weights, tiers", () => {
  const f = (o) => forecastEnd({ quota: "5h", status: "short", reset: 9, at_reset: 40, out: null, ...o });
  assert.deepEqual([f({}), f({ status: "out", out: 5 }), f({ status: "lasts" }), f({ quota: "7d" }), f({ quota: "7d", at_reset: null })], [null, [5, 100], [9, 40], [9, 40], null]);
  assert.deepEqual(perPct([0.5, -1, 0.8]), [2, 1.25, Infinity]);
  assert.deepEqual([tierText("max5x"), tierText("pro"), tierText(null)], ["max 5x", "pro", ""]);
});

const rec = (t, fam, file, tok, usd, acct = "A") => ({ t, fam, path: file, tokens: [tok, 0, 0, 0, 0], usd, acct });
test("model hues and hourly stacks", () => {
  const recs = Array.from({ length: 9 }, (_, i) => rec(H + i, `m${i}`, "a", 1e6, i ? 1 : null)),
    hues = modelHues(en, recs, "codex");
  assert.deepEqual([hues.length, hues[0], hues[7]], [8, ["m0", "--d1"], ["other models", "--mu"]]);
  assert.deepEqual(hourStacks(en, recs, hues), { mtok: [[H, [1, 1, 1, 1, 1, 1, 1, 2]]], usd: [[H, [0, 1, 1, 1, 1, 1, 1, 2]]] });
  assert.deepEqual(modelHues(en, [rec(0, "sonnet", "a", 1, 1), rec(1, "opus", "a", 1, 1)], "claude"), [
    ["opus", "--m1"],
    ["sonnet", "--m4"],
  ]);
});

test("conversations: $, MTok, shares per owner, hour bins; why a share is missing", () => {
  const w = (v) => ({ pool: { opus: v }, own: new Map(), samples: { opus: 30 }, free: [0, 0, 0] }),
    ctx = { "5h": w([0.5, 0.48, 0.52]), "7d": w([0.05, 0.048, 0.052]), ref: "opus", ratio: null, fitRatio: null, kinds: { odd: "unpriced" }, min: 20 };
  const recs = [rec(H, "opus", "a", 1e6, 4), rec(25 * H, "opus", "a", 5e5, 2), rec(H, "opus", "b", 2e5, 5), rec(H, "odd", "c", 1e6, null), rec(H, "haiku", "d", 1e6, 1)];
  const rows = conversations({ platform: "claude", accts: ["A"], recs, ctx, sessions: new Map(["a", "b", "c", "d"].map((k) => [k, { project: "P", title: ` ${k}  x `, prompt: "", id: k }])) });
  assert.deepEqual(
    rows.map((c) => [c.name, c.usd, c.mtok, shareText(en, c.shares["5h"][0], c.min), shareText(en, c.shares["7d"][0], c.min)]),
    [
      ["a x", 6, 1.5, "3.00 %", "0.30 %"],
      ["b x", 5, 0.2, "2.50 %", "0.25 %"],
      ["c x", 0, 1, "– (unpriced)", "– (unpriced)"],
      ["d x", 1, 1, "– (haiku 0 / 20)", "– (haiku 0 / 20)"],
    ],
  );
  assert.deepEqual(rows[0].bins, [
    [H, 4, 1, 1, ["opus"], [["A", [2, "", []], [0.2, "", []]]]],
    [25 * H, 2, 1, 0.5, ["opus"], [["A", [1, "", []], [0.1, "", []]]]],
  ]);
  assert.equal(pctText(en, 0.004), "&lt;0.01 %");
});

// ---- a change of the limits

/** 40 windows of 5 h, a reading each 10 min and $3..9 per half hour: 0.5 %/$, from window 28 on 1 %/$ (the limits halved). */
function halved() {
  const T = 1_800_000_000 - (1_800_000_000 % (5 * H)),
    rng = new Random(4),
    rows = [],
    recs = [];
  for (let w = 0; w < 40; w++) {
    let used = 0;
    for (let i = 0; i < 30; i++) {
      const t = T + w * 5 * H + i * 600,
        usd = 1 + rng.randrange(3);
      rows.push({ t, acct: "A", used5: Math.floor(used), reset5: T + (w + 1) * 5 * H, used7: 0, reset: T + 1000 * H });
      recs.push({ ...rec(t + 120, "opus", "s", 1e6, usd) });
      used += usd * (w < 28 ? 0.5 : 1);
    }
  }
  return { change: T + 28 * 5 * H, now: rows.at(-1).t + 60, source: { platform: "claude", plan: "pro", since: T, rows, recs, sessions: new Map([["s", { project: "P", machine: "local", scope: "main", title: "s", id: "s" }]]), left: {}, unread: null } };
}

test("limits halved: weights of today, $ of past hours scaled for the time of day only", () => {
  const { change, now, source } = halved(),
    pool = poolOf(source, POOL_DEFAULTS, {}, now),
    flat = poolOf(source, { ...POOL_DEFAULTS, levels: false }, {}, now),
    weight = (p) => p.ctx["5h"].pool.opus[0];
  assert.equal(pool.levels.get("A").length, 2);
  assert.ok(Math.abs(weight(pool) - 1) < 0.05, `${weight(pool)}`);
  assert.ok(weight(flat) < 0.9, `${weight(flat)}`);
  const hours = pool.hours["5h"].series.get("A"),
    before = hours.filter((h) => h.t < change - H),
    later = hours.filter((h) => h.t >= change + H);
  assert.ok(before.length > 50 && later.length > 20);
  for (const h of before) assert.ok(Math.abs(h.usdNow / h.usd - 0.5) < 0.03, `${h.usdNow} of ${h.usd}`);
  for (const h of later) assert.equal(h.usdNow, h.usd);
  assert.deepEqual(
    flat.hours["5h"].series.get("A").map((h) => h.usdNow),
    hours.map((h) => h.usd),
  );
  const { block } = viewOf(en, pool, now),
    first = before[0];
  assert.equal(block.hourly["5h"].A.pts.find((p) => p[0] === first.t)[1], first.usd);
  assert.equal(block.tod["5h"].A.pts.find((p) => p[0] === first.t)[1], Number(first.usdNow.toFixed(4)));

  const other = (platform, plan) => viewOf(en, { ...flat, platform, plan }, now),
    views = [other("codex", "codex"), other("claude", "unknown-x"), other("claude", "pro"), other("claude", "max20x")],
    tabs = tabsOf(en, views, {});
  assert.deepEqual(
    tabs.map((x) => [x.key, x.label, x.tier]),
    [
      ["all", "All", ""],
      ["claude:max20x", "Claude Max 20x", "max 20x"],
      ["claude:pro", "Claude Pro", "pro"],
      ["claude:unknown-x", "Claude unknown plan 1", ""],
      ["codex", "Codex", ""],
    ],
  );
  const data = JSON.parse(JSON.stringify(pageData(zh, tabs, now)));
  assert.deepEqual([Object.keys(data.pools), data.tabs.codex, data.all.fc.length, data.T.tab_all, data.T.cd_all], [["claude:max20x", "claude:pro", "claude:unknown-x", "codex"], { pools: ["codex"], tok: false }, 4 * flat.forecasts.length, undefined, zh.t("cd_all")]);
});
