// SPDX-License-Identifier: MIT
// Finds an installed Chromium-family browser that can run headless scripts (Ubuntu's AppArmor stops a Chromium without its own profile).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { lib } from "./harness.mjs";

const { findExecutable } = await import(pathToFileURL(lib("which.ts")).href);

const BROWSERS = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/opt/google/chrome/chrome",
  "/opt/microsoft/msedge/msedge",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
];
const BROWSER_NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "chrome"];
const BUDGET_MS = 8000;
const TIMEOUT_MS = 120_000;

function probe(exe) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-browser-"));
  try {
    const file = path.join(dir, "probe.html");
    fs.writeFileSync(file, '<!doctype html><html><body><script>document.body.dataset.probe="ran"</script></body></html>');
    const r = spawnSync(exe, ["--headless=new", "--disable-gpu", `--user-data-dir=${path.join(dir, "profile")}`, `--virtual-time-budget=${BUDGET_MS}`, "--dump-dom", `file:///${file.replaceAll("\\", "/").replace(/^\//, "")}`], {
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      maxBuffer: 1 << 28,
      windowsHide: true,
    });
    const last = (r.stderr ?? "")
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .at(-1)
      ?.trim();
    return { dom: r.stdout ?? "", why: r.error ? r.error.message : `exit ${r.status ?? r.signal}${last ? `: ${last}` : ""}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export const installed = () => [...BROWSERS.filter((f) => fs.existsSync(f)), ...BROWSER_NAMES.flatMap((n) => findExecutable(n).exe ?? [])];

export function workingBrowser(found) {
  const tried = [],
    seen = new Set();
  for (const exe of found) {
    const real = fs.realpathSync(exe);
    if (seen.has(real)) continue;
    seen.add(real);
    const { dom, why } = probe(exe);
    if (dom.includes('data-probe="ran"')) return { exe, tried };
    tried.push(`${exe}: ${why}`);
  }
  return { exe: null, tried };
}
