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
import { lib } from "./harness.mjs";

const { installed, workingBrowser } = await import(pathToFileURL(lib("quota/report/check.ts")).href);
const { writeFileAtomic } = await import(pathToFileURL(lib("lockfile.ts")).href);
const WAIT_MS = 30_000;

async function until(what, probe) {
  const end = Date.now() + WAIT_MS;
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
    const port = await until("debug port", () => fs.existsSync(path.join(profile, "DevToolsActivePort")) && fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]);
    const target = await until("page target", async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === "page"));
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

const liveJs = (gen, account) => `window.__quotaData("live", ${JSON.stringify({ schema: 1, gen, account, used5: 12, used7: 34 })});\n`;

test("report page from file://: renders, requests no network, logs no error, takes a replaced live.js, keeps the layout", async (t) => {
  const { exe, tried } = workingBrowser(installed());
  if (!exe) return t.skip(`no working Chrome, Chromium or Edge ${tried.join("; ")}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-page-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); // Windows: the browser's helpers hold the profile for a moment
  const page = await buildPage(path.join(dir, "out"));
  const live = path.join(dir, "out", "data", "live.js");
  fs.mkdirSync(path.dirname(live));
  writeFileAtomic(live, liveJs(1, "first"));

  const browser = await open(exe, dir);
  try {
    const { send, events } = browser;
    const value = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    const shows = (selector, text) => until(`${selector} = ${text}`, async () => (await value(`document.querySelector(${JSON.stringify(selector)})?.textContent`)) === text);
    for (const domain of ["Runtime", "Log", "Network", "Page"]) await send(`${domain}.enable`);
    // the page polls once a minute
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "{const si=setInterval;window.setInterval=(f,ms)=>si(f,Math.min(ms,100))}" });
    await send("Page.navigate", { url: pathToFileURL(page).href });
    await shows('[data-field="account"]', "first");
    await shows('[data-field="used7"]', "7 d: 34%");
    await shows("a.active", "Timeline");
    assert.equal(await value('document.querySelector("progress").value'), 12);
    assert.ok((await value('document.querySelector("header i svg").getBoundingClientRect().width')) > 0, "inline icon drawn");
    for (const scheme of ["dark", "light"]) {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      await until(`body.${scheme}`, () => value(`document.body.classList.contains("${scheme}")`));
    }

    await value("window.__stays = true; document.querySelector('[data-layout=\"Table\"]').click()");
    writeFileAtomic(live, liveJs(2, "second"));
    await shows('[data-field="account"]', "second");
    assert.equal(await value("window.__stays"), true, "no reload");

    await send("Page.reload");
    await until("reloaded", async () => (await value("window.__stays === undefined")) === true);
    await shows("a.active", "Table");

    await send("Page.addScriptToEvaluateOnNewDocument", { source: 'for (const m of ["getItem","setItem"]) Storage.prototype[m] = () => { throw new Error("blocked") }' });
    await send("Page.reload");
    await shows("a.active", "Timeline");
    await value("document.querySelector('[data-layout=\"Board\"]').click()");
    await shows("a.active", "Board");

    const errors = events.filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && e.params.type === "error") || (e.method === "Log.entryAdded" && e.params.entry.level === "error"));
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
