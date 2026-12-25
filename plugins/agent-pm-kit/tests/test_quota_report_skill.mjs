// SPDX-License-Identifier: MIT
// /agent-pm-kit:quota-report: the command in its SKILL.md, substituted as Claude Code does, prints only the written report path, in the configured language, and starts no browser.
// The language reaches the tool through <state>/options.json, written by setup (setup.mjs language): skill text holds no ${user_config.*} (literal when unset -> Bash bad substitution, S12b F1).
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

test("quota-report skill: prints only the report path, the page in the reply_language setup saved, no browser started", { timeout: loadedMs(11) }, () =>
  withHome(({ home, state, run, exec, write }) => {
    write(".agent-pm-kit/usage-log.jsonl", usageLog());
    const [env, marker] = browserProbe(home);
    const [cmd, ...args] = skillArgv();
    for (const [lang, htmlLang] of [
      [null, "en"],
      ["", "en"],
      ["en", "en"],
      ["zh-TW", "zh-Hant-TW"],
    ]) {
      if (lang !== null) {
        // null: no options.json yet
        write(".agent-pm-kit/options.json", { reply_language: lang }); // what setup writes
        const b = run(hook("bootstrap.mjs"), [], { input: startPayload(home) });
        assert.equal(b.rc, 0, b.err);
      }
      const r = exec(cmd, args, { extraEnv: env });
      assert.equal(r.rc, 0, r.err);
      const lines = r.out.trim().split(/\r?\n/);
      assert.equal(lines.length, 1, r.out);
      assert.equal(path.relative(path.join(state, "reports"), path.resolve(lines[0])).startsWith(".."), false, lines[0]);
      const page = fs.readFileSync(lines[0], "utf8");
      assert.match(page, new RegExp(`^<!doctype html><html lang="${htmlLang}">`));
      const tabs = [...page.matchAll(/<div class="tabp" data-tab="([^"]*)"/g)].map((m) => m[1]);
      assert.deepEqual(tabs, ["all", "claude:unknown-aaaa00000001"], `tabs for ${JSON.stringify(lang)}`); // one page, no iframe; one account of no known plan: All + its own pool
      assert.match(page, new RegExp(`<label for="tb-0" data-tab="all">(?:<[^>]*>)*${htmlLang === "en" ? "All" : "全部"}</label>`), `All tab label in ${htmlLang}`);
      assert.equal(fs.existsSync(marker), false, `browser started for lang ${JSON.stringify(lang)}`);
    }
    // the probe responds: the same command with --open does reach the browser script
    assert.equal(exec(cmd, [...args, "--open"], { extraEnv: env }).rc, 0);
    for (const end = Date.now() + CHILD_WAIT_MS; !fs.existsSync(marker) && Date.now() < end; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); // the tool does not wait for the browser
    assert.equal(fs.existsSync(marker), true, "BROWSER probe never ran: the no-browser assertions above prove nothing");
  }),
);
