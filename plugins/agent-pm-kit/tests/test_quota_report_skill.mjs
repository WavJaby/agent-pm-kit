// SPDX-License-Identifier: MIT
// /agent-pm-kit:quota-report: the command in its SKILL.md, substituted as Claude Code does, installs index.html, writes fresh data files in the configured language, prints only the page path, and starts no browser.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CHILD_WAIT_MS, loadedMs, PLUGIN, hook, startPayload, withHome } from "./harness.mjs";

const SKILL = fs.readFileSync(path.join(PLUGIN, "skills", "quota-report", "SKILL.md"), "utf8");

/** argv of the skill's bash block after ${CLAUDE_PLUGIN_ROOT} substitution (the one variable Claude Code always sets); words split on spaces outside double quotes. */
function skillArgv() {
  const block = SKILL.match(/```bash\r?\n([^\r\n]+)\r?\n```/)[1] // \r?: a Windows checkout (core.autocrlf) has CRLF
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", PLUGIN);
  return [...block.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

/** Usage log of one account: 25 samples 15 min apart ending now, both windows open. */
function usageLog() {
  const now = Math.floor(Date.now() / 1000),
    t0 = now - 6 * 3600;
  return Array.from({ length: 25 }, (_, i) => JSON.stringify({ t: t0 + i * 900, acct: "aaaa00000001", used5: i * 2, reset5: t0 + 6 * 3600 + 3600, used7: 10 + Math.floor(i / 4), reset: now + 3 * 86400 })).join("\n") + "\n";
}

function parseDataScript(file) {
  let payload = null;
  new Function("window", fs.readFileSync(file, "utf8"))({
    __quotaData(_k, p) {
      payload = p;
    },
  });
  return payload;
}

/** BROWSER = a script that records the URL it was asked to open (--open runs it first); -> [env, marker file]. */
function browserProbe(home) {
  const marker = path.join(home, "browser-opened");
  const win = process.platform === "win32";
  const script = path.join(home, win ? "browser.cmd" : "browser.sh");
  fs.writeFileSync(script, win ? `@echo %1>"${marker}"\r\n` : `#!/bin/sh\necho "$1" > "${marker}"\n`, { mode: 0o755 });
  return [{ BROWSER: script }, marker];
}

test("quota-report skill: the command has no --open, no --lang and runs the shipped quota_report.mjs on Node", () => {
  const argv = skillArgv();
  assert.equal(argv[0], "node");
  assert.equal(fs.existsSync(argv[1]), true, argv[1]);
  assert.deepEqual(argv.slice(2), []);
  assert.doesNotMatch(SKILL, /\$\{user_config/);
});

test("quota-report skill: prints only the report path, live.js holds reply_language, no browser started", { timeout: loadedMs(20) }, () =>
  withHome(({ home, state, run, exec, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", usageLog());
    const [env, marker] = browserProbe(home);
    const [cmd, ...args] = skillArgv();
    const expectedPage = path.join(state, "reports", "quota", "index.html");
    const liveFile = path.join(state, "reports", "quota", "data", "live.js");
    for (const [lang, wantLang] of [
      [null, "en"],
      ["", "en"],
      ["en", "en"],
      ["zh-TW", "zh-TW"],
    ]) {
      if (lang !== null) {
        write(".agent-pm-kit/options.json", { reply_language: lang });
        const b = run(hook("bootstrap.mjs"), [], { input: startPayload(home) });
        assert.equal(b.rc, 0, b.err);
      }
      const r = exec(cmd, [...args, ...(lang !== null ? ["--refresh"] : [])], { extraEnv: env });
      assert.equal(r.rc, 0, r.err);
      const lines = r.out.trim().split(/\r?\n/);
      assert.deepEqual(lines, [expectedPage]);
      assert.equal(fs.existsSync(expectedPage), true);
      const live = parseDataScript(liveFile);
      assert.equal(live.lang, wantLang, `live.js lang for ${JSON.stringify(lang)}`);
      assert.equal(fs.existsSync(marker), false, `browser started for lang ${JSON.stringify(lang)}`);
    }
    // the probe responds: the same command with --open does reach the browser script
    assert.equal(exec(cmd, [...args, "--open"], { extraEnv: env }).rc, 0);
    for (const end = Date.now() + CHILD_WAIT_MS; !fs.existsSync(marker) && Date.now() < end; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    assert.equal(fs.existsSync(marker), true, "BROWSER probe never ran: the no-browser assertions above prove nothing");
  }),
);
