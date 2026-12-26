// SPDX-License-Identifier: MIT
// quota_report CLI: installs index.html when content differs, enforces live (3 min) and history (2 h) freshness, supports --refresh and no-sample-job hosts, rejects removed options.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { lib, loadedMs, withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const { installReportPage } = await import(pathToFileURL(lib("quota/report/install.ts")).href);
const { readDataGen } = await import(pathToFileURL(lib("quota/report/live-data.ts")).href);

const H = 3600,
  ST = ".agent-pm-kit",
  START = (Math.floor(Date.now() / 1000 / H) - 12) * H;
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const report = (h, args = [], opts = {}) => {
  const [cmd, ...pre] = tool("quota_report");
  return h.exec(cmd, [...pre, ...args], { cwd: h.home, ...opts });
};

function parseDataScript(file) {
  let payload = null;
  new Function("window", fs.readFileSync(file, "utf8"))({
    __quotaData(_k, p) {
      payload = p;
    },
  });
  return payload;
}

function seedSimpleLog(h) {
  const now = Math.floor(Date.now() / 1000);
  h.write(
    `${ST}/usage-log.jsonl`,
    jsonl([
      { t: START, platform: "codex", acct: "codex", used5: 10, reset5: START + 4 * H, used7: 5, reset: now + 5 * 86400 },
      { t: now - 60, platform: "codex", acct: "codex", used5: 25, reset5: now + 3 * H, used7: 12, reset: now + 5 * 86400 },
    ]),
  );
}

test("install-when-different: shipped page copied only when missing or content differs; clear error when absent without build tool", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qr-install-"));
  try {
    const fakePlugin = path.join(tmp, "plugin");
    const targetDir = path.join(tmp, "out");
    const shipped = path.join(fakePlugin, "lib", "quota", "report", "web", "index.html");

    // Neither shipped page nor build_page.ts -> clear one-line error
    await assert.rejects(() => installReportPage({ reportDir: targetDir, pluginRoot: fakePlugin, buildTool: path.join(tmp, "missing-build.ts") }), /built report page not found/);

    // Shipped page present -> installs on first call
    fs.mkdirSync(path.dirname(shipped), { recursive: true });
    fs.writeFileSync(shipped, "<!doctype html><title>v1</title>\n");
    const r1 = await installReportPage({ reportDir: targetDir, pluginRoot: fakePlugin });
    assert.deepEqual(r1, { file: path.join(targetDir, "index.html"), installed: true, source: "shipped" });
    assert.equal(fs.readFileSync(r1.file, "utf8"), "<!doctype html><title>v1</title>\n");

    // Same content -> does not rewrite
    fs.utimesSync(r1.file, 1_700_000_000, 1_700_000_000);
    const r2 = await installReportPage({ reportDir: targetDir, pluginRoot: fakePlugin });
    assert.deepEqual(r2, { file: r1.file, installed: false, source: "shipped" });
    assert.equal(Math.trunc(fs.statSync(r1.file).mtimeMs / 1000), 1_700_000_000);

    // Different content -> replaces atomically
    fs.writeFileSync(shipped, "<!doctype html><title>v2</title>\n");
    const r3 = await installReportPage({ reportDir: targetDir, pluginRoot: fakePlugin });
    assert.deepEqual(r3, { file: r1.file, installed: true, source: "shipped" });
    assert.equal(fs.readFileSync(r1.file, "utf8"), "<!doctype html><title>v2</title>\n");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("freshness rules: fresh skips build, stale live (>3 min) rebuilds live only, stale history (>2 h) rebuilds both, --refresh always rebuilds", { timeout: loadedMs(20) }, () =>
  withHome((h) => {
    seedSimpleLog(h);
    const pagePath = path.join(h.state, "reports", "quota", "index.html");
    const dataDir = path.join(h.state, "reports", "quota", "data");
    const liveFile = path.join(dataDir, "live.js");
    const histFile = path.join(dataDir, "history.js");

    // 1. Cold run: builds page + history + live
    const r1 = report(h);
    assert.deepEqual([r1.rc, r1.out.trim()], [0, pagePath], r1.err);
    assert.equal(fs.existsSync(pagePath), true);
    const liveGen1 = readDataGen(liveFile);
    const histGen1 = readDataGen(histFile);
    assert.ok(liveGen1 !== null && histGen1 !== null);

    // 2. Immediate re-run (fresh): neither file rebuilt
    const r2 = report(h);
    assert.deepEqual([r2.rc, r2.out.trim()], [0, pagePath], r2.err);
    assert.equal(readDataGen(liveFile), liveGen1, "fresh live.js not rebuilt");
    assert.equal(readDataGen(histFile), histGen1, "fresh history.js not rebuilt");

    // 3. Stale live.js (4 min old), fresh history.js -> rebuilds live only
    const liveStale = Math.floor(Date.now() / 1000) - 240;
    const liveData = parseDataScript(liveFile);
    fs.writeFileSync(liveFile, `window.__quotaData("live", ${JSON.stringify({ ...liveData, gen: liveStale })});\n`);
    const r3 = report(h);
    assert.equal(r3.rc, 0, r3.err);
    assert.ok(readDataGen(liveFile) > liveStale, "stale live.js rebuilt");
    assert.equal(readDataGen(histFile), histGen1, "fresh history.js still untouched");

    // 4. Stale history.js (3 h old), fresh live.js -> rebuilds history + updates live.history_gen
    const histStale = Math.floor(Date.now() / 1000) - 3 * 3600;
    const histData = parseDataScript(histFile);
    fs.writeFileSync(histFile, `window.__quotaData("history", ${JSON.stringify({ ...histData, gen: histStale })});\n`);
    const r4 = report(h);
    assert.equal(r4.rc, 0, r4.err);
    const histGen4 = readDataGen(histFile);
    assert.ok(histGen4 > histStale, "stale history.js rebuilt");
    assert.equal(parseDataScript(liveFile).history_gen, histGen4, "live.js updated with new history_gen");

    // 5. --refresh with fresh files -> rebuilds both
    const liveBefore = readDataGen(liveFile);
    const histBefore = readDataGen(histFile);
    const r5 = report(h, ["--refresh"]);
    assert.equal(r5.rc, 0, r5.err);
    assert.ok(readDataGen(histFile) > histBefore, "--refresh rebuilds history.js");
    assert.ok(readDataGen(liveFile) > liveBefore, "--refresh rebuilds live.js");
  }),
);

test("no-sample-job host: succeeds without usage-log.jsonl and writes valid empty live + history data", { timeout: loadedMs(20) }, () =>
  withHome((h) => {
    const pagePath = path.join(h.state, "reports", "quota", "index.html");
    const r = report(h);
    assert.deepEqual([r.rc, r.out.trim()], [0, pagePath], r.err);
    assert.equal(fs.existsSync(pagePath), true);
    const live = parseDataScript(path.join(h.state, "reports", "quota", "data", "live.js"));
    const hist = parseDataScript(path.join(h.state, "reports", "quota", "data", "history.js"));
    assert.deepEqual(live.accounts, []);
    assert.deepEqual(hist.accounts, []);
    assert.equal(live.history_gen, hist.gen);
  }),
);

test("help and removed options: --help exits 0, unknown/removed options exit 2", () =>
  withHome((h) => {
    const help = report(h, ["--help"]);
    assert.equal(help.rc, 0, help.err);
    assert.match(help.out, /^usage: quota_report \[--refresh\] \[--open\]/);
    for (const removed of ["--since", "--out", "--lang", "--window5", "--window7", "--rate5", "--rate7", "--top", "--ledger", "--fetch-icons"]) {
      assert.equal(help.out.includes(removed), false, `HELP must not mention removed ${removed}`);
    }
    for (const args of [["--since", "2026-01-01"], ["--out", "x.html"], ["--lang", "en"], ["--window5", "900"], ["--top", "5"], ["--fetch-icons"], ["stray"]]) {
      const r = report(h, args);
      assert.deepEqual([r.rc, r.out], [2, ""], args.join(" "));
      assert.match(r.err.trim().split(/\r?\n/).at(-1), /^quota_report: /);
    }
  }));
