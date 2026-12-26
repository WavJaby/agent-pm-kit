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
import { AMBIENT, lib } from "./harness.mjs";
import { STATES, writeData } from "./report-live-fixtures.mjs";

const { installed, workingBrowser } = await import(pathToFileURL(lib("quota/report/check.ts")).href);
const { writeLiveData } = await import(pathToFileURL(lib("quota/report/live-data.ts")).href);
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

const LAYOUTS = ["board", "timeline", "table"];

test("report page from file://: every state in every layout, the same figures, updates in place, no network, no error", async (t) => {
  const { exe, tried } = workingBrowser(installed());
  if (!exe) return t.skip(`no working Chrome, Chromium or Edge ${tried.join("; ")}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-page-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); // Windows: the browser's helpers hold the profile for a moment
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

    await t.test("details load their files on demand, and again after a new history", async () => {
      put("every");
      await choose("timeline");
      await value(`document.querySelector('[data-open="a-ok"]').click()`);
      await until("missing file", async () => /not written yet/.test(await text('[data-lazy="history"]')));
      assert.equal(await has("[data-banner]"), false);
      writeData(out, "history", { schema: 1, kind: "history", gen: 1000, since: null, accounts: [], plans: [], dispatches: null, prices: [], machines: [] });
      const next = STATES.changed(Date.now() / 1000);
      writeData(out, "live", { ...next, gen: next.gen + ++writes, history_gen: 1000 });
      await until("loaded file", async () => /is loaded/.test(await text('[data-lazy="history"]')));
    });

    await t.test("keyboard: arrows move through the layouts", async () => {
      await value(`document.querySelector('[data-tab="timeline"]').focus()`);
      await key("ArrowRight");
      await shows('[data-tab="table"].active');
      assert.equal(await value("document.activeElement.dataset.tab"), "table");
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
          acct = "a1b2c3d4e5f6";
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
      } finally {
        for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
        Object.assign(process.env, savedEnv);
        fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
      }
    });

    // a file that is not there is one of the states; the browser logs it by itself
    const errors = events.filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") || (e.method === "Log.entryAdded" && e.params.entry.level === "error" && !/ERR_FILE_NOT_FOUND/.test(e.params.entry.text)));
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
