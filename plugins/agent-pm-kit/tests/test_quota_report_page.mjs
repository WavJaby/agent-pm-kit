// SPDX-License-Identifier: MIT
// The built report page opened from file:// in headless Chrome or Edge, driven over the DevTools protocol: a replaced data/live.js and a reload need a page that stays open.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { buildPage } from "../../../tools/build_page.ts";
import { installed, workingBrowser } from "./browser.mjs";
import { AMBIENT } from "./harness.mjs";
import { conversations, dayAgo, history, MARKUP, STATES, writeData, writePast } from "./report-live-fixtures.mjs";
import { DARK, LIGHT } from "../lib/quota/report/chart.ts";
import { addDays, dayOf, pastOf, spanOf, spendOf, total, usedIn, windowsOf } from "../lib/quota/report/page/app/past.ts";
import { conversationsOf, largest, monthsOf, partsOf } from "../lib/quota/report/page/app/convs.ts";
import { baseOf, comparedTo, hoursOf, leftOut, levelAt, multiple } from "../lib/quota/report/page/app/plans.ts";
import { writeLiveData } from "../lib/quota/report/live-data.ts";

const WAIT_MS = 10_000;
const START_MS = 30_000; // a browser on a busy CI machine

async function until(what, probe, ms = WAIT_MS) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await delay(50);
  }
}

/** Starts the browser on a blank page. -> { send, events, close } of that page's DevTools session. */
async function open(exe, dir) {
  const profile = path.join(dir, "profile");
  const child = spawn(exe, ["--headless=new", "--disable-gpu", "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"], { stdio: "ignore", windowsHide: true });
  const exited = new Promise((r) => child.once("exit", r));
  let ws;
  const close = async () => {
    // Browser.close ends the helper processes too; a killed parent leaves them holding the profile
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: 0, method: "Browser.close" }));
    else child.kill();
    await exited;
  };
  try {
    const port = await until("debug port", () => fs.existsSync(path.join(profile, "DevToolsActivePort")) && fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0], START_MS);
    const target = await until("page target", async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page"), START_MS);
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
  } catch (e) {
    await close();
    throw e;
  }
  const events = [],
    pending = new Map();
  let id = 0;
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id === undefined) events.push(msg);
    else pending.get(msg.id)?.(msg);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { send, events, close };
}

const at = (day, h = 0) => new Date(2030, 4, day, h).getTime() / 1000; // May 2030, local
const D = (day) => `2030-05-${String(day).padStart(2, "0")}`;
const spent = (usd, mtok = 1, model = "m") => [{ model, usd, mtok }];
const liveOf = (day, models, week = []) => ({ day_start: at(day), accounts: [{ id: "a", name: "A", plan: null, platform: "claude", week: { runs: week }, today: { models } }] });
const historyOf = (gen, days, week = []) => ({ gen, since: null, accounts: [{ id: "a", name: "A", plan: null, platform: "claude", week, days: days.map(([day, usd]) => ({ day: D(day), models: spent(usd) })) }] });
const sums = (past) => past.accounts.map((a) => [...a.days].map(([day, models]) => [day, models[0].usd]));

test("past: each day once, whichever file is behind", () => {
  // both of the 10th
  const same = pastOf(
    historyOf(at(10, 9), [
      [8, 1],
      [9, 2],
    ]),
    liveOf(10, spent(5)),
  );
  assert.deepEqual(
    [sums(same), same.gap, same.first],
    [
      [
        [
          [D(8), 1],
          [D(9), 2],
          [D(10), 5],
        ],
      ],
      null,
      D(8),
    ],
  );
  // midnight passed, history.js is of the 10th: the 10th is in neither file, and is named
  const behind = pastOf(historyOf(at(10, 23), [[9, 2]]), liveOf(11, spent(5)));
  assert.deepEqual(
    [sums(behind), behind.gap],
    [
      [
        [
          [D(9), 2],
          [D(11), 5],
        ],
      ],
      D(10),
    ],
  );
  // live.js stopped on the 10th, history.js holds that whole day
  const stopped = pastOf(
    historyOf(at(11, 1), [
      [9, 2],
      [10, 7],
    ]),
    liveOf(10, spent(5)),
  );
  assert.deepEqual(
    [sums(stopped), stopped.gap],
    [
      [
        [
          [D(9), 2],
          [D(10), 7],
        ],
      ],
      null,
    ],
  );
});

test("past: live readings continue the last window of the history", () => {
  const run = (reset, ...readings) => ({ reset, readings });
  const old = run(at(4), [at(1), 10], [at(3), 90]),
    past = pastOf(historyOf(at(6), [], [old, run(at(12), [at(5), 0], [at(6), 20])]), liveOf(10, [], [run(at(12), [at(5), 0], [at(6), 20], [at(7), 40]), run(at(20), [at(8), 3])]));
  assert.deepEqual(past.accounts[0].week, [old, run(at(12), [at(5), 0], [at(6), 20], [at(7), 40]), run(at(20), [at(8), 3])]);
  // the second was refilled on the 8th, four days before its reset; the last one still runs
  assert.deepEqual(windowsOf(past.accounts[0].week, at(10)), [
    { end: at(4), peak: 90, early: false },
    { end: at(8), peak: 40, early: true },
  ]);
  assert.deepEqual([usedIn([old], at(2), at(3)), usedIn([old], at(3), at(4)), usedIn([old], at(4), at(5))], [10, 90, null]);
});

test("past: ranges are cut to the recorded days; an unpriced model stays out of the $", () => {
  assert.deepEqual(spanOf(7, D(1), D(20)), { from: D(14), to: D(20) });
  assert.deepEqual(spanOf(30, D(1), D(20)), { from: D(1), to: D(20) });
  assert.deepEqual(spanOf("all", D(3), D(20)), { from: D(3), to: D(20) });
  assert.deepEqual(spanOf({ from: D(9), to: D(5) }, D(1), D(20)), { from: D(5), to: D(9) }, "swapped dates");
  assert.deepEqual([addDays("2030-03-01", -1), addDays("2029-12-31", 1), dayOf(at(5, 23))], ["2030-02-28", "2030-01-01", D(5)]);
  const { accounts } = pastOf(undefined, liveOf(10, [...spent(2, 3), ...spent(null, 4, "free")]));
  assert.deepEqual(total(spendOf(accounts, [D(10)])), { usd: 2, mtok: 7, unpriced: 4 });
});

test("conversations: joined by id, days from one file each, months only where needed", () => {
  const day = (n, usd, account = "a", share_week = 1) => ({ day: D(n), account, model: "m", usd, mtok: 1, share_five: null, share_week });
  const row = (title, ...days) => ({ id: "x", platform: "claude", kind: "main", project: null, title, days });
  const recent = { from: D(10), rows: [row("new", day(12, 1), day(10, 2))] },
    may = { month: "2030-05", rows: [row("old", day(9, 4), day(10, 2), day(12, 1, "b"))] }; // the running month repeats the 10th and 12th
  const usd = (from, to, account) => conversationsOf(recent, [may], { from: D(from), to: D(to) }, account).map((c) => [c.title, c.last, c.spend.usd]);
  assert.deepEqual([usd(1, 16), usd(10, 16), usd(1, 9), usd(13, 16), usd(1, 16, "b")], [[["new", D(12), 7]], [["new", D(12), 3]], [["old", D(9), 4]], [], []]);
  const listed = ["2030-05", "2030-04", "2030-02"],
    need = (from, to) => monthsOf(recent, listed, { from, to });
  assert.deepEqual([need(D(10), D(16)), need(D(9), D(16)), need("2030-02-20", D(16)), need("2030-02-20", "2030-04-02")], [[], ["2030-05"], listed, ["2030-04", "2030-02"]]);
  assert.deepEqual(
    partsOf([day(1, 1), day(2, 2), day(3, 4, "b"), day(4, 1, "b", null), day(5, 1, "c", null)]).map((p) => [p.account, p.spend.usd, p.week.value, p.week.partial]),
    [
      ["b", 5, 1, true],
      ["a", 3, 2, false],
      ["c", 1, null, false],
    ],
    "shares per account; a day without one leaves a lower bound, none leaves it unknown",
  );
});

test("conversations: shares by account over recent and month files, never added across accounts", () => {
  const day = (n, account, share_five, share_week) => ({ day: D(n), account, model: "m", usd: 1, mtok: 1, share_five, share_week });
  const row = (id, ...days) => ({ id, platform: "claude", kind: "main", project: null, title: id, days });
  const recent = { from: D(10), rows: [row("x", day(12, "a", 3, 1), day(11, "b", 2, 5)), row("y", day(11, "a", null, null))] },
    may = { month: "2030-05", rows: [row("x", day(9, "a", 4, 2), day(8, "b", null, 1))] };
  const [x, y] = conversationsOf(recent, [may], { from: D(1), to: D(12) });
  assert.deepEqual(x.shares, [
    { account: "b", five: { value: 2, partial: true }, week: { value: 6, partial: false } },
    { account: "a", five: { value: 7, partial: false }, week: { value: 3, partial: false } },
  ]);
  assert.deepEqual([largest(x.shares, "five"), largest(x.shares, "week"), largest(y.shares, "week")], [7, 6, null]);
  assert.deepEqual(y.shares[0].week, { value: null, partial: false });
});

const band = (value, lo, hi) => ({ value, lo, hi });
const close = (got, want, what) =>
  assert.ok(
    ["value", "lo", "hi"].every((k) => Math.abs(got[k] - want[k]) < 1e-9),
    `${what}: ${JSON.stringify(got)}`,
  );

test("advanced: a multiple takes the outer corners of both ranges; tasks scale it", () => {
  // 0.25 / 0.1; 0.2 / 0.125; 0.3 / 0.08
  close(multiple(band(0.25, 0.2, 0.3), band(0.1, 0.08, 0.125)), band(2.5, 1.6, 3.75), "same $");
  const w = (model, pct_per_usd, samples, task_usd, unusable = null) => ({ model, pct_per_usd, samples, task_usd, unusable, needed: 8 });
  const all = [w("a", band(0.1, 0.08, 0.125), 40, 4), w("b", band(0.25, 0.2, 0.3), 12, 10), w("c", band(0.05, 0.04, 0.06), 50, null), w("d", null, 90, 1, "wide")];
  assert.deepEqual([baseOf(all, undefined).model, baseOf(all, "a").model, baseOf(all, "d").model, baseOf([all[3]], "d")], ["c", "a", "c", undefined], "most samples among those with an estimate");
  const [b, c, ...rest] = comparedTo(all, all[0]);
  assert.deepEqual([b.model, c.model, c.task, rest], ["b", "c", null, []]);
  close(b.task, band(6.25, 4, 9.375), "10 $ a task against 4 $"); // x 2.5
  assert.equal(comparedTo(all, all[2])[0].task, null, "a base without a task");
});

test("advanced: an hour differs only when its range leaves the mean out; few such hours are a hint", () => {
  const hours = (n, off) => ({ usd_per_pct: 10, by_hour: Array.from({ length: n }, (_, hour) => ({ hour, days: 9, needed: 5, usd_per_pct: hour < off ? band(12, 10.5, 14) : band(11, 10, 13) })) });
  const got = (n, off) => {
    const { judged, hint } = hoursOf(hours(n, off));
    return [judged.filter((h) => h.side === "more").length, hint];
  };
  // chance alone: a fifth of 20 = 4
  assert.deepEqual(
    [got(20, 0), got(20, 1), got(20, 4), got(20, 5), got(2, 1)],
    [
      [0, true],
      [1, true],
      [4, true],
      [5, false],
      [1, true],
    ],
  );
  assert.equal(hoursOf({ ...hours(20, 1), usd_per_pct: null }), null);
  assert.equal(hoursOf({ usd_per_pct: 10, by_hour: [{ hour: 1, usd_per_pct: null, days: 1, needed: 5 }] }), null);
});

test("advanced: limits by time; what is counted less is not left out", () => {
  const levels = [
    { from: null, factor: 1, samples: 9 },
    { from: 100, factor: 2, samples: 9 },
  ];
  assert.deepEqual([levelAt(levels, 99).factor, levelAt(levels, 100).factor], [1, 2]);
  const x = (why) => ({ why });
  assert.deepEqual(leftOut([x("gap"), x("outlier"), x("reset"), x("reset")]), {
    less: 1,
    out: 3,
    reasons: [
      ["reset", 2],
      ["gap", 1],
    ],
  });
});

const LAYOUTS = ["board", "timeline", "table"];

function requireOrSkipBrowser(result, required) {
  if (result.exe) return result.exe;
  const msg = `no working Chrome, Chromium or Edge ${result.tried.join("; ")}`;
  if (required) throw new Error(msg);
  return null;
}

test("REQUIRE_BROWSER guard fails instead of skipping when no browser works", () => {
  assert.equal(requireOrSkipBrowser({ exe: null, tried: ["fake: exit 1"] }, false), null);
  assert.throws(() => requireOrSkipBrowser({ exe: null, tried: ["fake: exit 1"] }, true), /no working Chrome, Chromium or Edge fake: exit 1/);
});

test("report page from file://: every state in every layout, the same figures, updates in place, no network, no error", async (t) => {
  const exe = requireOrSkipBrowser(workingBrowser(installed()), Boolean(process.env.REQUIRE_BROWSER));
  if (!exe) return t.skip("no working Chrome, Chromium or Edge");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-page-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 })); // Windows: the browser's helpers hold the profile for a moment
  const out = path.join(dir, "out"),
    page = await buildPage(out);
  // every write has a later gen, as the page skips one it has
  let writes = 0;
  const put = (state, lang) => {
    const payload = STATES[state](Date.now() / 1000, lang);
    writeData(out, "live", { ...payload, gen: payload.gen + ++writes });
  };

  const browser = await open(exe, dir);
  try {
    const { send, events } = browser;
    const value = async (expression) => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, returnByValue: true });
      if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description}`);
      return result.value;
    };
    const text = (selector) => value(`document.querySelector(${JSON.stringify(selector)})?.textContent`),
      has = (selector) => value(`!!document.querySelector(${JSON.stringify(selector)})`),
      shows = (selector) => until(selector, () => has(selector)),
      figure = (id, f) => text(`[data-account="${id}"] [data-f="${f}"]`),
      key = async (name) => {
        for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: { ArrowRight: 39, ArrowLeft: 37, Home: 36, Escape: 27, Enter: 13 }[name], ...(name === "Enter" && type === "keyDown" ? { text: "\r" } : {}) });
      },
      choose = async (layout) => {
        await value(`document.querySelector('[data-tab="${layout}"]').click()`);
        await shows(`[data-tab="${layout}"].active`);
      };
    /** id -> [state, 5 h left, 7 d left, $ today] as drawn. */
    const figures = () => value(`Object.fromEntries([...document.querySelectorAll("[data-account]")].map((el) => [el.dataset.account, ["state", "five.left", "week.left", "usd"].map((f) => el.querySelector('[data-f="' + f + '"]')?.textContent)]))`);

    for (const domain of ["Runtime", "Log", "Network", "Page"]) await send(`${domain}.enable`);
    await send("Emulation.setFocusEmulationEnabled", { enabled: true }); // keys and focus as in the front window
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    // the page polls once a minute
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "{const si=setInterval;window.setInterval=(f,ms)=>si(f,Math.min(ms,100))}" });

    await t.test("no data file: says what to do, then fills in by itself", async () => {
      await send("Page.navigate", { url: pathToFileURL(page).href });
      await shows('[data-banner="nodata"]');
      assert.match(await text('[data-banner="nodata"]'), /quota_report\.mjs/);
      put("every");
      await shows('[data-account="a-ok"]');
      assert.equal(await has("[data-banner]"), false);
      assert.equal(await has('[data-tab="timeline"].active'), true, "timeline is the default");
    });

    await t.test("each layout shows each state with the same figures", async () => {
      const want = {
        every: {
          "a-ok": ["lasts to the reset", "73%", "81%", "$296.61"],
          "a-out": ["runs out early", "54%", "67%", "$119.13"],
          "a-old": ["old reading", "85%", "98%", "$3.92"],
          "a-left": ["will have quota left", "81%", "75%", "$5.99"],
          "a-idle": ["window not started", "100%", "100%", "$0.00"],
          "a-stopped": ["stopped", "–", "–", "$0.00"],
        },
        rare: {
          "b-maybe": ["may run out early (first estimate)", "95%", "98%", "$2.00"],
          "b-full": ["used up", "0%", "40%", "$1,235"],
          "b-new": ["no forecast yet", "99%", "99%", "$0.00"],
          "b-unread": ["no reading yet", "–", "–", "$0.00"],
          "b-over": ["old reading", "–", "–", "$0.00"],
        },
      };
      for (const [state, accounts] of Object.entries(want)) {
        put(state);
        await shows(`[data-account="${Object.keys(accounts)[0]}"]`);
        for (const width of [1440, 390]) {
          await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
          for (const layout of LAYOUTS) {
            await choose(layout);
            assert.deepEqual(await figures(), accounts, `${state} ${layout} ${width}`);
            assert.match(await text('[data-f="best"]'), state === "every" ? /Group one/ : /just reset/, layout);
            assert.match(await text('[data-f="total"]'), state === "every" ? /\$425\.65/ : /\$1,237/, layout);
            assert.ok((await value("document.documentElement.scrollWidth")) <= width, `${state} ${layout} ${width}: no sideways scroll`);
            // main clips what is too wide, so the scroll width alone misses it
            assert.deepEqual(await value(`[...document.querySelectorAll("main *, header *")].filter((e) => !e.closest("svg, [role=tablist]") && e.getBoundingClientRect().right > innerWidth).map((e) => e.outerHTML.slice(0, 80))`), [], `${state} ${layout} ${width}: nothing cut off`);
          }
        }
        await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      }
      put("empty");
      await until("no account", async () => !(await has("[data-account]")) && (await text("main")).includes("No account has a reading yet"));
    });

    await t.test("an update changes figures in place: row, opened details, focus and scroll stay", async () => {
      for (const [layout, opened] of [
        ["timeline", '[data-details="a-ok"]'],
        ["table", ".picked"],
        ["board", 'dialog[open] [data-details="a-ok"]'],
      ]) {
        put("every");
        await until("first figures", async () => (await figure("a-ok", "five.left")) === "73%");
        await choose(layout);
        await value(`document.querySelector('[data-open="a-ok"]').focus()`);
        await key("Enter");
        await shows(opened);
        await value(`window.__row = document.querySelector('[data-account="a-ok"]'); window.__open = document.querySelector(${JSON.stringify(opened)}); window.__focus = document.activeElement; scrollTo(0, 60); window.__y = scrollY`);
        put("changed");
        await until("new figures", async () => (await figure("a-ok", "five.left")) === "69%");
        assert.deepEqual([await figure("a-ok", "week.left"), await figure("a-ok", "usd")], ["80%", "$303.61"], layout);
        assert.deepEqual(await value(`[__row === document.querySelector('[data-account="a-ok"]'), __open === document.querySelector(${JSON.stringify(opened)}), __focus === document.activeElement && __focus !== document.body, scrollY === __y]`), [true, true, true, true], `${layout}: row, details, focus, scroll`);
        assert.equal(await value(`__row.querySelector('[data-f="usd"]').getAnimations().length`), 1, `${layout}: the changed figure is marked`);
        assert.equal(await value(`document.querySelector('[data-account="a-out"] [data-f="usd"]').getAnimations().length`), 0, `${layout}: an equal one is not`);
        if (layout === "board") {
          await key("Escape");
          await until("panel closed, focus back", () => value(`!document.querySelector("dialog[open]") && document.activeElement?.dataset.open === "a-ok"`));
        }
      }
    });

    // ---- the views read on demand

    const state = (name) => until(`state ${name}`, () => has(`[data-views] [data-state="${name}"]`)),
      click = (selector) => value(`document.querySelector(${JSON.stringify(selector)}).click()`),
      requests = (name) => events.filter((e) => e.method === "Network.requestWillBeSent" && e.params.request.url.includes(`/data/${name}`)).length,
      set = (selector, v, type) => value(`{const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event(${JSON.stringify(type)}, { bubbles: true }))}`),
      reads = (selector, want) => until(`${selector}: ${want}`, async () => (await text(selector)) === want).catch(async (e) => assert.fail(`${e.message}, got ${await text(selector)}`)),
      dataDir = path.join(out, "data");
    /** live.js that announces the given files; a later gen each time. */
    const announce = (more, lang) => {
      const base = STATES.every(Date.now() / 1000, lang);
      writeData(out, "live", { ...base, gen: base.gen + ++writes, ...more });
    };
    const now = Date.now() / 1000;

    await t.test("views: not written, loading, failed with retry, loaded on first use, again with a new history", async () => {
      put("every");
      await choose("timeline");
      await click('[data-open="a-ok"]');
      await state("unwritten");
      assert.deepEqual([requests("history"), requests("conv")], [0, 0], "nothing is asked for before it is written");
      announce({ history_gen: 1 });
      await state("failed");
      assert.equal(await has("[data-banner]"), false);
      await value(`window.__states = new Set(); new MutationObserver(() => __states.add(document.querySelector("[data-views] [data-state]")?.dataset.state)).observe(document.querySelector("[data-views]"), { childList: true, subtree: true })`);
      writeData(out, "history", history(now));
      await click("[data-retry]");
      await shows('[data-history="a-ok"]');
      assert.ok(await value('__states.has("loading")'), "loading is said");
      assert.match(await text('[data-f="written"]'), /data of today \d\d:\d\d/);
      assert.equal(requests("conv"), 0, "conversations wait for their tab");
      const before = requests("history");
      announce({ history_gen: 2 });
      await until("read again", () => requests("history") > before);
      assert.equal(await has('[data-history="a-ok"]'), true, "the shown history stays meanwhile");
    });

    await t.test("history: today and earlier days once each; windows and their peaks", async () => {
      await choose("table");
      await click('[data-tab="history"]');
      // today 425.65 (296.61 + 119.13 + 3.92 + 5.99); before it, a-ok 240 and a-out 100 a day in the mean
      for (const [range, usd] of [
        ["7", "$2,466+ 10.2 MTok without a price"], // 425.65 + 6 x 340; 4.2 + 6 MTok
        ["30", "$10,456+ 33.7 MTok without a price"], // 425.65 + 29.5 x 340
        ["90", "$30,911+ 93.8 MTok without a price"], // 425.65 + 89.6 x 340 + 21 of the removed account
      ]) {
        await click(`[data-range="${range}"]`);
        await reads('[data-f="range.usd"]', usd);
      }
      assert.deepEqual(await value(`[...document.querySelectorAll("[data-history]")].map((e) => e.dataset.history)`), ["a-ok", "a-out", "a-old", "a-left", "a-stopped"], "one chart per account, never a sum of %");
      await click('[data-range="7"]');
      await click('[data-open="a-ok"]');
      await reads('[data-f="range.usd"]', "$1,737"); // 296.61 + 6 x 240
      assert.deepEqual(await value(`[...document.querySelectorAll('[data-windows="a-ok"] tbody tr')].map((r) => r.lastElementChild.textContent)`), ["97%"]);
      await click('[data-open="a-ok"]');
      await click('[data-open="a-out"]');
      await click('[data-range="90"]');
      await until("13 windows", () => value(`document.querySelectorAll('[data-windows="a-out"] tbody tr').length === 13`));
      assert.equal(await value(`[...document.querySelectorAll('[data-windows="a-out"] tbody tr')].filter((r) => r.textContent.includes("refilled early")).length`), 1);
      // two dates: 3 and 2 days ago = 1.2 + 0.5 of the mean day
      await click('[data-range="dates"]');
      await shows("#range-from");
      await set("#range-from", dayAgo(now, 3), "change");
      await set("#range-to", dayAgo(now, 2), "change");
      await reads('[data-f="range.usd"]', "$170.00");
      // before the records begin
      await set("#range-from", dayAgo(now, 400), "change");
      await set("#range-to", dayAgo(now, 390), "change");
      await state("empty");
      await click('[data-range="30"]');
      await click('[data-open="a-out"]');
    });

    await t.test("a chart's day cursor works from the keyboard", async () => {
      await value(`document.querySelector('[data-plot="spend"]').focus()`);
      await key("ArrowLeft");
      await until("yesterday", async () => /: \$510\.00 \(model-large \$450\.00, model-small \$60\.00, model-free unpriced\)$/.test(await text('[data-f="spend"]'))); // 1.5 x 340
      assert.equal(await value(`document.querySelector('[data-plot="spend"]').getAttribute("aria-valuetext") === document.querySelector('[data-f="spend"]').textContent`), true);
    });

    await t.test("models: today, 7 and 30 days; no price is no $0", async () => {
      await click('[data-tab="models"]');
      await shows('[data-models="a-ok"]');
      const cells = (account, model) => value(`[...document.querySelectorAll('[data-models="${account}"] [data-model="${model}"] td')].slice(1).map((c) => c.textContent)`);
      // today 222.4575 $ and 266.949 MTok; + 6 and 29.5 x 200 $ and 240 MTok
      assert.deepEqual(await cells("a-ok", "model-large"), ["$222.46266.9 MTok", "$1,4221,707 MTok", "$6,1227,347 MTok"]);
      assert.deepEqual(await cells("a-old", "model-free"), ["unpriced4.2 MTok", "unpriced10.2 MTok", "unpriced33.7 MTok"]);
    });

    await t.test("dispatches: the stages, or why there are none", async () => {
      await click('[data-tab="dispatch"]');
      await until("8 stages", () => value(`document.querySelectorAll("[data-stages] tbody tr").length === 8`));
      assert.equal(await text("[data-stages] tbody tr:nth-child(2)"), "Brief (tokens, estimate)421.9K–0%");
      writeData(out, "history", history(now, { dispatches: null }));
      announce({ history_gen: 3 });
      await state("empty");
      assert.match(await text('[data-state="empty"]'), /No dispatch records/);
    });

    await t.test("conversations: months on demand, filters, a title is text", async () => {
      const past = writePast(out, now),
        months = Object.keys(conversations(now)).filter((n) => n.startsWith("conv/"));
      // the views share the range: 7 days before the view opens, else it may ask for the months of the 30 left by an earlier check first
      await click('[data-tab="history"]');
      await click('[data-range="7"]');
      announce({ ...past, history_gen: 4 });
      await click('[data-tab="conversations"]');
      await reads('[data-f="conv.count"]', "3 conversations, $22.00"); // 10 + 5, 4 + 3, no price
      assert.equal(requests("conv/"), 0, "7 days need no month");
      await click('[data-range="30"]');
      await reads('[data-f="conv.count"]', "3 conversations, $25.00"); // + 3 of seven days ago
      await click('[data-range="90"]');
      await reads('[data-f="conv.count"]', "4 conversations, $45.00"); // + 20 of forty days ago
      // conv-recent.js holds today and the 6 days before: on the 1st to the 6th it covers the running month whole, whose file is then not read
      const recentFrom = `conv/${dayAgo(now, 6)}`;
      for (const m of months) assert.equal(requests(m), `${m}-01` < recentFrom ? 1 : 0, `${m}: read once when it starts before ${recentFrom}, else never`);
      assert.equal(await text('[data-conv="c-1"] button'), MARKUP);
      assert.deepEqual(await value(`[!!window.__ran, document.querySelectorAll("[data-conversations] :is(img, b)").length]`), [false, 0]);
      assert.match(await text('[data-conv="c-3"]'), /no project · kind unknown.*unpriced/);

      const ids = () => value(`[...document.querySelectorAll("[data-conv]")].map((r) => r.dataset.conv).join()`),
        listed = (want) => until(`list ${want}`, async () => (await ids()) === want).catch(async (e) => assert.fail(`${e.message}, got ${await ids()}`));
      await listed("c-4,c-1,c-2,c-3");
      await click('[data-sort="lv_lastday"]');
      await listed("c-1,c-2,c-3,c-4");
      await click('[data-sort="lv_mtok"]');
      await listed("c-4,c-1,c-2,c-3");
      await click('[data-sort="lv_usd"]');
      await set("#conv-project", '"alpha"', "change");
      await listed("c-4,c-1");
      await set("#conv-kind", '"main"', "change");
      await listed("c-1");
      await set("#conv-kind", "", "change");
      await set("#conv-project", "null", "change");
      await listed("c-3");
      await set("#conv-project", "", "change");
      await set("#conv-account", '"a-out"', "change");
      await reads('[data-f="conv.count"]', "1 conversations, $4.00");
      await set("#conv-account", "", "change");
      await set("#conv-search", "SECOND", "input");
      await listed("c-2");
      await click('[data-conv="c-2"] button');
      assert.deepEqual(await value(`[...document.querySelectorAll("[data-parts] tbody tr")].map((r) => [...r.children].map((c) => c.textContent).join("|"))`), ["second|model-large|$4.00|5.0|4.2%|0.7%", "main|model-small|$3.00|7.0|0.6%|0.1%"]);
      await set("#conv-search", "nothing like it", "input");
      await state("nomatch");
      await set("#conv-search", "", "input");
    });

    await t.test("conversations: quota shares per account in the row, sortable, with bars", async () => {
      const cells = (id) => value(`[...document.querySelectorAll('[data-conv="${id}"] > td')].slice(1, 3).map((c) => c.textContent)`);
      await click('[data-range="90"]');
      await reads('[data-f="conv.count"]', "4 conversations, $45.00");
      // c-1 spans conv-recent.js and a month file; its 7-day-old day has no share
      assert.deepEqual(await cells("c-1"), ["≥4.5%", "≥0.8%"]);
      // two accounts: one line each, the larger one first, nothing added
      assert.deepEqual(await cells("c-2"), ["second 4.2%main 0.6%", "second 0.7%main 0.1%"]);
      assert.deepEqual(await cells("c-3"), ["–no estimate", "–no estimate"]);
      assert.match(await text('[data-f="conv.note"]'), /100 % = one full window.*never added/);
      const bars = () => value(`[...document.querySelectorAll("[data-bar]")].map((b) => b.dataset.bar).join()`),
        by = () => value(`document.querySelector("[data-bars]").dataset.bars`);
      assert.deepEqual([await by(), await bars()], ["usd", "c-4,c-1,c-2,c-3"]);
      assert.match(await text('[data-bar="c-2"] [data-value]'), /^\$7\.00 · second: 5 h 4\.2%, 7 d 0\.7% · main: 5 h 0\.6%, 7 d 0\.1%$/);
      await click('[data-conversations] [data-sort="lv_five_share"]');
      await until("sorted by 5 h", async () => (await value(`[...document.querySelectorAll("[data-conv]")].map((r) => r.dataset.conv).join()`)) === "c-4,c-1,c-2,c-3");
      assert.deepEqual([await by(), await bars()], ["five", "c-4,c-1,c-2"], "a conversation without a share draws no bar");
      await click('[data-conversations] [data-sort="lv_five_share"]');
      await until("ascending, unknown still last", async () => (await value(`[...document.querySelectorAll("[data-conv]")].map((r) => r.dataset.conv).join()`)) === "c-2,c-1,c-4,c-3");
      await click('[data-conversations] [data-sort="lv_t_share"]');
      assert.deepEqual([await by(), await bars()], ["week", "c-4,c-1,c-2"]);
      // one account: only its part, so no account name in the cell
      await set("#conv-account", '"a-ok"', "change");
      await reads('[data-f="conv.count"]', "3 conversations, $41.00");
      assert.deepEqual(await cells("c-2"), ["0.6%", "0.1%"]);
      await set("#conv-account", "", "change");
      await click('[data-conversations] [data-sort="lv_usd"]');
      // today and yesterday
      await click('[data-range="1"]');
      await reads('[data-f="conv.count"]', "1 conversations, $10.00");
      await click('[data-range="yesterday"]');
      await reads('[data-f="conv.count"]', "1 conversations, $7.00");
      assert.equal(await has('[data-range="yesterday"][aria-pressed="true"]'), true);
      assert.equal(await has('[data-range="dates"][aria-pressed="true"]'), false);
      await click('[data-range="90"]');
    });

    await t.test("banked resets beside the 7 d reset, in every layout", async () => {
      put("every");
      const banks = () => value(`Object.fromEntries([...document.querySelectorAll("[data-account]")].map((el) => [el.dataset.account, el.querySelector('[data-f="bank"]')?.textContent ?? ""]))`);
      for (const width of [1440, 390]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        for (const layout of LAYOUTS) {
          await choose(layout);
          await until(`${layout} bank`, async () => /Saved resets: 2/.test((await banks())["a-ok"]));
          const got = await banks();
          assert.match(got["a-ok"], /^Saved resets: 2first expires .+use one (today|tomorrow|[A-Z]).+$/, `${layout} ${width}`);
          assert.match(got["a-out"], /^Saved resets: 1first expires .+use one now$/, `${layout} ${width}`);
          assert.deepEqual([got["a-old"], got["a-left"]], ["", ""], "none held, and a platform without them");
          assert.ok((await value("document.documentElement.scrollWidth")) <= width, `${layout} ${width}: no sideways scroll`);
        }
      }
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      // the live.js of this test announces no history: the tests after it need it back
      announce({ ...writePast(out, now), history_gen: 4 });
      await choose("table");
      await click('[data-tab="conversations"]');
    });

    await t.test("conversations: a month that cannot be read is named and can be retried", async () => {
      const [month] = Object.keys(conversations(now)).filter((n) => n === `conv/${dayAgo(now, 40).slice(0, 7)}`),
        file = path.join(dataDir, `${month}.js`);
      const kept = fs.readFileSync(file);
      fs.rmSync(file);
      await send("Page.reload");
      await shows('[data-tab="conversations"]');
      await click('[data-tab="conversations"]');
      await shows('[data-range="90"]');
      await click('[data-range="90"]');
      await state("months-failed");
      assert.match(await text('[data-state="months-failed"]'), new RegExp(month.slice(5)));
      await shows('[data-conv="c-1"]');
      fs.writeFileSync(file, kept);
      await click("[data-retry]");
      await reads('[data-f="conv.count"]', "4 conversations, $45.00");
      assert.equal(await has('[data-state="months-failed"]'), false);
    });

    await t.test("conversations: 5,000 more rows, a page of them drawn", async () => {
      announce({ ...writePast(out, now, 5000), history_gen: 5 });
      await reads('[data-f="conv.count"]', "5004 conversations, $95.00"); // 45 + 5,000 x 0.01
      const drawn = () => value(`document.querySelectorAll("[data-conv]").length`);
      assert.equal(await drawn(), 100);
      const ms = await value(`(() => { const el = document.querySelector("#conv-search"), t0 = performance.now(); el.value = "slow query"; el.dispatchEvent(new Event("input", { bubbles: true })); document.body.offsetHeight; return performance.now() - t0; })()`);
      t.diagnostic(`search over 5,004 conversations: ${ms.toFixed(0)} ms`);
      await until("filtered", async () => /^\d+ conversations/.test(await text('[data-f="conv.count"]')) && !(await text('[data-f="conv.count"]')).startsWith("5004"));
      await set("#conv-search", "", "input");
      await until("first page", async () => (await drawn()) === 100);
      await click("[data-more]");
      assert.equal(await drawn(), 200);
    });

    await t.test("the same views in every layout, nothing cut off at 390 px", async () => {
      announce({ ...writePast(out, now), history_gen: 6 });
      await reads('[data-f="conv.count"]', "4 conversations, $45.00");
      for (const width of [1440, 390]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
        for (const layout of LAYOUTS) {
          await choose(layout);
          if (layout !== "table") await click('[data-open="*"]');
          if (layout === "board") await until("panel in place", () => value(`document.querySelector("dialog[open]")?.getBoundingClientRect().right <= innerWidth + 0.5 && !document.querySelector("dialog[open]").getAnimations().length`));
          for (const [tab, ready] of [
            ["history", '[data-history="a-ok"]'],
            ["models", '[data-models="a-ok"]'],
            ["dispatch", "[data-stages]"],
            ["conversations", '[data-conv="c-1"]'],
          ]) {
            await click(`[data-views] [data-tab="${tab}"]`);
            await shows(ready);
            if (tab === "history") await reads('[data-f="range.usd"]', "$30,911+ 93.8 MTok without a price");
            assert.deepEqual(await value(`[...document.querySelectorAll("[data-views] *")].filter((e) => !e.closest("svg, [role=tablist], .scroll") && e.getBoundingClientRect().right > innerWidth).map((e) => e.outerHTML.slice(0, 80))`), [], `${layout} ${tab} ${width}`);
          }
          if (layout === "board") {
            await key("Escape");
            await until("panel closed", async () => !(await has("dialog[open]")));
          }
        }
      }
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    });

    // ---- the Advanced page

    const answer = (id) => text(`[data-block="${id}"] [data-answer]`),
      drawn = (f) => value(`Object.fromEntries([...document.querySelectorAll('[data-bands="${f}"] [data-row]')].map((r) => [r.dataset.row, r.querySelector("[data-value]").textContent]))`),
      items = (f) => value(`[...document.querySelectorAll('[data-f="${f}"] li')].map((e) => e.textContent)`),
      raw = async (f) => {
        await value(`document.querySelector('details:has([data-raw="${f}"])') || [...document.querySelectorAll("[data-block] details:not([open])")].forEach((d) => { d.open = true; })`);
        await shows(`[data-raw="${f}"]`);
        return value(`[...document.querySelectorAll('[data-raw="${f}"] tbody tr')].map((r) => [...r.children].map((c) => c.textContent).join("|"))`);
      },
      plan = async (id) => {
        await set("#adv-plan", JSON.stringify(id), "change");
        await until(id, async () => (await text('[data-f="plan"]')).startsWith({ "p-rich": "Claude Max 5x", "p-same": "Claude Pro", "p-few": "ChatGPT Plus", "p-none": "p-none", "p-30": "Codex Free" }[id]));
      };

    await t.test("advanced: its file not written, failed with retry, no plan", async () => {
      fs.renameSync(path.join(dataDir, "history.js"), path.join(dataDir, "kept.js"));
      put("every");
      await choose("advanced");
      await send("Page.reload");
      const note = (name) => until(name, () => has(`[data-advanced] [data-state="${name}"]`));
      await note("unwritten");
      announce({ history_gen: 7 });
      await note("failed");
      writeData(out, "history", history(now, { plans: [] }));
      await click("[data-advanced] [data-retry]");
      await note("empty");
      fs.renameSync(path.join(dataDir, "kept.js"), path.join(dataDir, "history.js"));
      announce({ history_gen: 8 });
      await shows('[data-block="models"]');
    });

    await t.test("advanced: each block answers from the data", async () => {
      assert.equal(await text('[data-f="plan"]'), "Claude Max 5x, accounts: main, retired");
      assert.equal(await value(`document.querySelector("#adv-base").value`), '"model-large"', "the model with most samples");
      assert.equal(await answer("models"), "For the same $, compared with model-large: more quota for model-huge (2.50×); less quota for model-small (0.50×); no difference shown for model-near.");
      // corners: 0.2 / 0.125, 0.3 / 0.08; 0.08 / 0.125, 0.15 / 0.08; 0.04 / 0.125, 0.06 / 0.08
      assert.deepEqual(await drawn("usd"), { "model-huge": "2.50× (1.60× to 3.75×)", "model-near": "1.10× (0.64× to 1.88×)", "model-small": "0.50× (0.32× to 0.75×)" });
      assert.deepEqual(await drawn("task"), { "model-huge": "6.25× (4.00× to 9.38×)", "model-small": "0.13× (0.08× to 0.19×)" }); // x 10 / 4, x 1 / 4
      const lacking = await items("lacking");
      assert.equal(lacking.length, 4);
      assert.equal(lacking[0], "model-new: 3 of 8 measurements, 5 more needed");
      assert.match(lacking[3], /^model-free: it has no list price/);

      assert.equal(await answer("hours"), "A hint, not a finding: the quota may last longer at 14:00. With 21 hours compared at once, about one in five looks different by chance alone.");
      await value(`document.querySelector('[data-plot="hours"]').focus()`);
      await key("Home");
      await reads('[data-f="hours"]', "00:00: $10.00 per 1 % ($8.00 to $12.50), 6 days, no difference shown");
      for (let i = 0; i < 3; i++) await key("ArrowRight");
      await reads('[data-f="hours"]', "03:00: no estimate, 2 of 5 days");
      await key("ArrowRight");
      await reads('[data-f="hours"]', "04:00: no measurement");

      assert.match(await answer("limits"), /^Changes found: 2 \(.+, .+\)\. Since .+, the same \$ takes 1\.25× the usual share of the quota: the limits are tighter\.$/);
      assert.match(await text('[data-f="levels"]'), /: 1\.25× the usual$/);
      assert.equal(await answer("types"), "On model-large, 5-hour quota: quota is used by new input, output, input kept in the cache for 1 hour; no use shown for input read from the cache.");
      assert.match(await text('[data-block="types"]'), /Off that mark: output, input read from the cache\./);
      assert.deepEqual(await items("free"), ["model-free: no quota use is shown in 14 measurements", "model-gift: uses quota although it is free: 0.2 (0.1 to 0.3) % per MTok"]);
      assert.equal(await answer("sure"), "The estimates rest on 190 measurements and miss a typical one by 0.42 percentage points of the quota. 50 more were left out.");
      assert.deepEqual(await value(`[...document.querySelectorAll('[data-block="sure"] [data-row]')].map((r) => [r.dataset.row, r.querySelector("[data-value]").textContent].join())`), ["used,183", "outlier,7", "low_spend,30", "gap,12", "other_machine,5", "reset,3"]);

      const models = await raw("models");
      assert.equal(models[2], "model-huge|0.25|0.2 to 0.3|$10.00|2.5|2.50× (1.60× to 3.75×)|6.25× (4.00× to 9.38×)|12 / 8");
      assert.equal(models[4], "model-new|–|–|$2.00|–|–|–|3 / 8", "not known is no 0");
      assert.equal((await raw("hours"))[3], "03:00|–|–|2 / 5|–");
      assert.equal((await raw("clock")).length, 100, "a page of the 250 hours");
      assert.match((await raw("levels"))[0], /^start of the records\|1\.00×\|120$/);
      assert.equal((await raw("types"))[2], "input read from the cache|0.02|-0.03 to 0.08|0.1");
      assert.equal((await raw("excluded")).filter((r) => /\|main\|–\|–\|no meter reading/.test(r)).length, 12);
    });

    await t.test("advanced: another base, the other quota; both stay over an update", async () => {
      await set("#adv-base", '"model-small"', "change");
      await until("base", async () => (await answer("models")).includes("compared with model-small"));
      assert.equal((await drawn("usd"))["model-large"], "2.00× (1.33× to 3.13×)"); // 0.08 / 0.06, 0.125 / 0.04
      await set("#adv-base", '"model-near"', "change");
      await until("no task", async () => /^model-near has no delegated task on record/.test(await text('[data-f="tasks"]')));
      assert.deepEqual(await drawn("task"), {});
      await set("#adv-base", '"model-small"', "change");
      await click('[data-quota="five"]');
      await until("5 h", async () => (await drawn("usd"))["model-large"] === "2.00× (1.25× to 3.00×)"); // 0.5 / 0.4, 0.75 / 0.25
      assert.equal(
        await answer("hours"),
        "The hours differ: the quota may last longer at 00:00, 01:00, 02:00, 03:00, 04:00, 05:00, 06:00; the quota may run out faster at 13:00, 14:00, 15:00, 16:00, 17:00, 18:00. With 24 hours compared at once, about one in five looks different by chance alone, so trust the pattern more than a single hour.",
      );
      const before = requests("history");
      await value(`window.__block = document.querySelector('[data-block="models"]')`);
      announce({ history_gen: 9 });
      await until("read again", () => requests("history") > before);
      await delay(200);
      assert.deepEqual(await value(`[__block === document.querySelector('[data-block="models"]'), __block.querySelector("details").open, document.querySelector("#adv-base").value]`), [true, true, '"model-small"']);
      await click('[data-quota="week"]');
      await set("#adv-base", '"model-large"', "change");
    });

    await t.test("advanced: nothing differs, too little, nothing at all", async () => {
      await plan("p-same");
      assert.equal(await answer("models"), "For the same $, no difference from model-large is shown: every range includes 1×.");
      assert.equal(await text('[data-f="tasks"]'), "For a typical task, no difference from model-large is shown: every range includes 1×.");
      assert.equal(await answer("hours"), "No difference between the hours is shown: the range of each of the 24 hours compared includes the mean, $10.00 per 1 %.");
      assert.match(await answer("limits"), /^No change found in 31 measurements/);
      assert.match(await answer("types"), /^No result: in the 31 measurements of model-large the token types nearly always rise and fall together/);
      assert.equal(await has('[data-bands="types"]'), false);
      assert.equal(await text('[data-f="free"]'), "No free model was used on this plan.");
      assert.match(await answer("sure"), /^The estimates rest on 31 measurements; too few to say.* 0 more were left out\.$/);

      await plan("p-few");
      assert.match(await answer("models"), /^Not known yet: no model has a usable estimate/);
      assert.equal((await items("lacking"))[0], "model-large: 3 of 8 measurements, 5 more needed");
      assert.equal(await answer("hours"), "Not known yet: an hour of the day needs measurements on 5 days. The closest, 10:00, has 3: 2 more needed.");
      assert.match(await answer("limits"), /^Not known yet/);
      assert.equal(await answer("types"), "Not known yet: model-large has 3 of 8 measurements, 5 more needed.");
      assert.deepEqual(await items("free"), ["model-free: 6 of 8 measurements, 2 more needed"]);
      assert.match(await answer("sure"), /^Nothing to rest an estimate on yet: no usable measurement, 2 left out/);
      assert.equal(await value(`document.querySelectorAll("[data-advanced] [data-plot], [data-advanced] [data-bands]").length`), 0, "no chart without an estimate");

      await plan("p-none");
      for (const id of ["models", "hours", "limits"]) assert.match(await answer(id), /^Not known yet/, id);
      assert.match(await answer("types"), /^No result: no model with a list price/);
      assert.match(await answer("sure"), /^Nothing to rest an estimate on yet/);
    });

    await t.test("advanced: the long window is named by the plan's length; a file without one reads as 7 days", async () => {
      await plan("p-rich");
      await click('[data-quota="week"]');
      assert.equal(await text('[data-advanced] [data-quota="week"]'), "7-day quota");
      assert.equal(await text('[data-advanced] [data-quota="five"]'), "5-hour quota");
      await plan("p-30");
      assert.equal(await text('[data-advanced] [data-quota="week"]'), "30-day quota");
      assert.equal(await text('[data-advanced] [data-quota="five"]'), "5-hour quota");
      await plan("p-few");
      assert.equal(await text('[data-advanced] [data-quota="week"]'), "7-day quota");
    });

    await t.test("advanced: nothing cut off at 390 px in either language, readable in both schemes", async () => {
      for (const lang of ["en", "zh-TW"]) {
        announce({ history_gen: 9 }, lang);
        await until(lang, () => value(`document.documentElement.lang === "${lang}"`));
        for (const id of ["p-rich", "p-few"]) {
          await set("#adv-plan", JSON.stringify(id), "change");
          await raw("models");
          for (const width of [1440, 390]) {
            await send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
            assert.deepEqual(await value(`[...document.querySelectorAll("[data-advanced] *")].filter((e) => !e.closest("svg, .scroll") && e.getBoundingClientRect().right > innerWidth).map((e) => e.outerHTML.slice(0, 80))`), [], `${lang} ${id} ${width}`);
          }
          // contrast of every text against the nearest opaque background
          for (const scheme of ["dark", "light"]) {
            await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
            await shows(`body.${scheme}`);
            const low = await until(
              "settled colours",
              async () => {
                const bad = await value(`(() => {
                const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
                const rgb = (s) => { c.clearRect(0, 0, 1, 1); c.fillStyle = s; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data]; };
                const lum = (p) => p.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
                const back = (e) => { for (; e; e = e.parentElement) { const p = rgb(getComputedStyle(e).backgroundColor); if (p[3] === 255) return p; } return [255, 255, 255, 255]; };
                return [...document.querySelectorAll("[data-advanced] *")].filter((e) => !e.closest("svg") && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())).filter((e) => { const [a, b] = [lum(rgb(getComputedStyle(e).color)), lum(back(e))].sort((x, y) => y - x); return (a + 0.05) / (b + 0.05) < 4.5; }).map((e) => e.outerHTML.slice(0, 80));
              })()`);
                return bad.length ? null : [];
              },
              2000,
            ).catch((e) => e.message);
            assert.deepEqual(low, [], `${lang} ${id} ${scheme}`);
          }
        }
      }
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    });

    await t.test("A.5 token-type chart: one very wide range cuts the axis, marks continuation, keeps exact text", async () => {
      const h = history(50);
      h.plans[0].token_types = {
        model: "opus",
        samples: 20,
        needed: 10,
        identified: true,
        types: [
          { type: "input", pct_per_mtok: { value: 4, lo: 2, hi: 6 }, expected: 5 },
          { type: "output", pct_per_mtok: { value: 12, lo: 8, hi: 16 }, expected: 15 },
          { type: "cache_read", pct_per_mtok: { value: 0.5, lo: 0.2, hi: 0.8 }, expected: 0.5 },
          { type: "cache_write_5m", pct_per_mtok: { value: 40, lo: 1, hi: 500 }, expected: 6 },
        ],
      };
      writeData(out, "history", h);
      announce({ history_gen: 50, conv_months: [] }, "en");
      await choose("advanced");
      await plan("p-rich");
      await until("cut token band", async () => (await value(`document.querySelector('[data-bands="types"] [data-cut="hi"]')?.dataset.row ?? null`)) === "input kept in the cache for 5 minutes");
      const rows = await value(`Object.fromEntries([...document.querySelectorAll('[data-bands="types"] .band-row')].map((el) => [el.dataset.row, { cut: el.dataset.cut ?? null, hasArrow: !!el.querySelector('path.cut'), text: el.querySelector('[data-value]').textContent.trim() }]))`);
      assert.equal(rows["input kept in the cache for 5 minutes"].cut, "hi");
      assert.equal(rows["input kept in the cache for 5 minutes"].hasArrow, true);
      assert.match(rows["input kept in the cache for 5 minutes"].text, /500/);
      assert.equal(rows["new input"].cut, null);
      assert.equal(rows["output"].cut, null);
      assert.equal(rows["input read from the cache"].cut, null);
      // an estimate far above the rest stays on the axis: only a range is ever cut
      h.gen = 51;
      h.plans[0].token_types.types[3].pct_per_mtok = { value: 400, lo: 300, hi: 500 };
      writeData(out, "history", h);
      announce({ history_gen: 51, conv_months: [] }, "en");
      await until("far estimate", async () => /400/.test(await value(`document.querySelector('[data-bands="types"] [data-row="input kept in the cache for 5 minutes"] [data-value]')?.textContent ?? ""`)));
      assert.equal(await value(`document.querySelectorAll('[data-bands="types"] [data-cut]').length`), 0);
      assert.ok(await value(`[...document.querySelectorAll('[data-bands="types"] .point')].every((p) => { const x = Number(p.getAttribute("d").slice(1).split(" ")[0]); return x >= 0 && x <= 100; })`));
    });

    await t.test("the views in Chinese", async () => {
      await choose("table");
      await click('[data-tab="conversations"]');
      announce({ history_gen: 6, conv_months: [] }, "zh-TW");
      await until("Chinese", async () => /個對話/.test((await text('[data-f="conv.count"]')) ?? ""));
    });

    await t.test("keyboard: arrows move through the layouts", async () => {
      await value(`document.querySelector('[data-tab="timeline"]').focus()`);
      await key("ArrowRight");
      await shows('[data-tab="table"].active');
      assert.equal(await value("document.activeElement.dataset.tab"), "table");
      await key("ArrowRight");
      await shows('[data-tab="advanced"].active');
      await key("ArrowRight");
      await shows('[data-tab="board"].active');
    });

    await t.test("language and colour scheme", async () => {
      put("every", "zh-TW");
      await until("Chinese", async () => (await figure("a-ok", "state")) === "撐到重置");
      assert.equal(await value("document.documentElement.lang"), "zh-TW");
      for (const scheme of ["dark", "light"]) {
        await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
        await shows(`body.${scheme}`);
      }
    });

    await t.test("the layout is remembered; blocked storage falls back to the default", async () => {
      await choose("table");
      await send("Page.reload");
      await shows('[data-tab="table"].active');
      await shows("[data-account]");
      const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", { source: 'for (const m of ["getItem","setItem"]) Storage.prototype[m] = () => { throw new Error("blocked") }' });
      await send("Page.reload");
      await shows('[data-tab="timeline"].active');
      await choose("board");
      await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    });

    await t.test("sampler stopped: a banner over the last figures", async () => {
      put("late");
      await shows('[data-banner="late"]');
      assert.match(await text('[data-banner="late"]'), /10 min.*schedule\.mjs status --job sample/);
      assert.equal(await figure("a-ok", "usd"), "$296.61");
    });

    // after the sampler test: the writes above move the late fixture's age, and its banner rounds on it
    await t.test("timeline: two charts per account in every state, redrawn at another width, the download an SVG in the scheme in force", async () => {
      await choose("timeline");
      // details opened by an earlier test draw charts of their own: close them, so only the timeline's charts count
      await value(`document.querySelectorAll('[data-open][aria-expanded="true"]').forEach((b) => b.click())`);
      await until("details closed", async () => !(await has('[data-open][aria-expanded="true"]')));
      // the quota charts only: the hours bars and the key icons are svg.chart too
      const QUOTA = "svg.chart:not(.hours):not(.key)",
        charts = () => value(`[...document.querySelectorAll("[data-account]")].map((s) => s.querySelectorAll("${QUOTA}").length)`),
        widths = () => value(`[...document.querySelectorAll("${QUOTA}")].map((s) => Number(s.getAttribute("width")))`),
        widest = async () => Math.max(...(await widths()));
      // per account in the fixture's order: two charts where the week window is open or an old reading has runs; idle, unread, over and stopped: a verdict instead
      for (const [state, want] of [
        ["every", [2, 2, 2, 2, 0, 0]],
        ["changed", [2, 2, 2, 2, 0, 0]],
        ["late", [2, 2, 2, 2, 0, 0]],
        ["rare", [2, 2, 2, 0, 2]], // b-over: its reading is old (2 h), so its runs are drawn
        ["empty", []],
      ]) {
        put(state);
        if (want.length) await shows("[data-account]");
        else await until("no account", async () => (await text("main")).includes("No account has a reading yet"));
        for (let i = 0; i < 100 && JSON.stringify(await charts()) !== JSON.stringify(want); i++) await delay(100);
        assert.deepEqual(await charts(), want, `${state}: charts per account`);
        assert.equal(await value(`[...document.querySelectorAll("${QUOTA}")].every((s) => s.querySelector("path, circle, rect"))`), true, `${state}: every chart is drawn`);
      }
      put("every");
      await until("charts drawn", async () => (await widths()).length === 8);
      // an account goes, the others stay: its removed cells (width 0) must not blank their charts, not for one frame
      await value(`(() => { const row = document.querySelector('[data-account="a-ok"]'); window.__blank = 0; new MutationObserver(() => { if (!row.querySelector("${QUOTA}")) window.__blank++; }).observe(row, { childList: true, subtree: true }); })()`);
      const fewer = STATES.every(Date.now() / 1000);
      fewer.accounts = fewer.accounts.filter((a) => a.id !== "a-left");
      writeData(out, "live", { ...fewer, gen: fewer.gen + ++writes });
      await until("a-left gone", async () => !(await has('[data-account="a-left"]')));
      await delay(200);
      assert.deepEqual(await charts(), [2, 2, 2, 0, 0], "the other accounts keep their charts");
      assert.equal(await value("window.__blank"), 0, "never blank in between");
      put("every");
      await until("charts drawn again", async () => (await widths()).length === 8);
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      const wide = await widest();
      await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 1000, deviceScaleFactor: 1, mobile: false });
      await until("narrower charts at 390", async () => (await widest()) < wide);
      assert.ok((await widest()) <= 390, "charts fit the narrow screen");
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      await until("wide charts again at 1440", async () => (await widest()) === wide);

      // the download: a blob captured before the click; no file is written (downloads denied)
      await send("Page.setDownloadBehavior", { behavior: "deny" });
      await value(`(() => { window.__blobs = []; const make = URL.createObjectURL.bind(URL); URL.createObjectURL = (b) => { window.__blobs.push(b); return make(b); }; })()`);
      for (const scheme of ["dark", "light"]) {
        await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
        await until(`${scheme} scheme`, () => value(`document.body.classList.contains(${JSON.stringify(scheme)})`));
        await value(`document.querySelector("[data-download]").click()`);
        const svg = (await send("Runtime.evaluate", { expression: "window.__blobs.at(-1).text()", awaitPromise: true, returnByValue: true })).result.value;
        const parsed = await value(`(() => { const d = new DOMParser().parseFromString(${JSON.stringify(svg)}, "image/svg+xml"); return { ok: d.documentElement.nodeName === "svg" && !d.getElementsByTagName("parsererror").length, paths: d.querySelectorAll("path").length }; })()`);
        assert.equal(parsed.ok, true, `${scheme}: parses as SVG`);
        assert.ok(parsed.paths > 0, `${scheme}: has the charts' paths`);
        assert.doesNotMatch(svg, /var\(/, `${scheme}: no var() left`);
        const [own, other] = scheme === "dark" ? [DARK, LIGHT] : [LIGHT, DARK];
        assert.ok(svg.includes(`fill="${own.background}"`) && svg.includes(own.primary), `${scheme}: its own colours`);
        assert.ok(!svg.includes(other.background) && !svg.includes(other.primary), `${scheme}: no colour of the other scheme`);
      }
      await send("Emulation.setEmulatedMedia", { features: [] });
    });

    await t.test("another schema: a banner, polling stops", async () => {
      put("schema");
      await shows('[data-banner="schema"]');
      assert.equal(await figure("a-ok", "usd"), "$296.61", "the last figures stay");
      put("changed");
      const polls = () => events.filter((e) => e.method === "Network.requestWillBeSent" && e.params.request.url.includes("live.js")).length;
      const before = polls();
      await delay(500);
      assert.equal(polls(), before);
    });

    await t.test("real live-data writer: built page renders written live.js with no errors", async () => {
      const savedEnv = { ...process.env },
        home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "report-page-real-")));
      try {
        for (const k of [...AMBIENT, "CODEX_HOME"]) delete process.env[k];
        Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, ".codex") });
        const now = Math.floor(Date.now() / 1000),
          reset7 = now + 3 * 86400,
          reset5 = now + 2 * 3600,
          acct = "aabbccddeeff";
        fs.mkdirSync(path.join(home, ".agent-pm-kit"), { recursive: true });
        fs.writeFileSync(path.join(home, ".agent-pm-kit", "accounts.json"), JSON.stringify({ accounts: { [acct]: { plan: "max5x", policy: "pace" } }, dirs: [] }));
        fs.writeFileSync(
          path.join(home, ".agent-pm-kit", "usage-log.jsonl"),
          [
            { t: now - 3600, acct, used7: 18, reset: reset7, used5: 20, reset5 },
            { t: now - 60, acct, used7: 20, reset: reset7, used5: 30, reset5 },
          ]
            .map((r) => `${JSON.stringify(r)}\n`)
            .join(""),
        );
        const realOut = path.join(dir, "real-out"),
          realPage = await buildPage(realOut);
        await writeLiveData(now, { dataDir: path.join(realOut, "data") });
        await send("Page.navigate", { url: pathToFileURL(realPage).href });
        await shows(`[data-account="${acct}"]`);
        assert.equal(await has("[data-banner]"), false);
        assert.deepEqual([await figure(acct, "five.left"), await figure(acct, "week.left")], ["70%", "80%"]);

        // 30d no-5h Codex Free account in both en and zh-TW
        fs.writeFileSync(path.join(home, ".agent-pm-kit", "usage-log.jsonl"), `${JSON.stringify({ t: now - 60, platform: "codex", acct: "codex", no5h: true, used7: 25, reset: now + 15 * 86400, win7: 30 * 86400, plan: "free" })}\n`);
        for (const [lang, wantMeter, wantSum] of [
          ["en", "30-day", "30 days"],
          ["zh-TW", "30 天", "30 天"],
        ]) {
          await writeLiveData(now, { dataDir: path.join(realOut, "data"), lang });
          await send("Page.navigate", { url: pathToFileURL(realPage).href });
          await shows('[data-account="codex"]');
          assert.equal(await figure("codex", "week.left"), "75%");
          assert.equal(await has('[data-account="codex"] [data-f="five.left"]'), false);
          const meterLabel = await value('document.querySelector(\'[data-account="codex"] .meter [aria-label]\')?.getAttribute("aria-label") ?? ""');
          const bestText = await text('[data-f="best"]');
          assert.ok(meterLabel.includes(wantMeter), `${lang}: expected ${wantMeter} in meter ${meterLabel}`);
          assert.ok(bestText.includes(wantSum), `${lang}: expected ${wantSum} in summary ${bestText}`);
        }
      } finally {
        for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
        Object.assign(process.env, savedEnv);
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
      }
    });

    // a file that is not there is one of the states; the browser logs it by itself
    // Chrome takes a file's size, then opens it: a data file replaced in between by a longer one is cut at the old length (31 of 16,445 loads; 0 of 12,534 with equal lengths). The page reads it again after RETRY_MS
    const cut = ({ text, url }) => /SyntaxError/.test(text) && /\/data\/[^?]+\.js\?t=/.test(url ?? "");
    const errors = events.filter((e) => (e.method === "Runtime.exceptionThrown" && !cut(e.params.exceptionDetails)) || (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") || (e.method === "Log.entryAdded" && e.params.entry.level === "error" && !/ERR_FILE_NOT_FOUND/.test(e.params.entry.text)));
    assert.deepEqual(errors, []);
    const urls = events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => e.params.request.url);
    assert.ok(
      urls.some((u) => u.includes("/data/live.js")),
      "requests are recorded",
    );
    assert.deepEqual(
      urls.filter((u) => !/^(file|data):/.test(u)),
      [],
    );
  } finally {
    await browser.close();
  }
});
