// SPDX-License-Identifier: MIT
// config: merge, validation, show, temporary overrides, budget names, policy ends, subscription end, error exits, writers at the same moment. Black-box through tests/tool.mjs on a temp home.
// Expected values come from config.defaults.json and the test's own clock readings, never from a run of the tool. The sampler's half (ends at a window reset) is tests/test_quota_sample.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { policyOf } from "../../lib/config.ts";
import { PLUGIN, withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const SKILL = "delegation-orchestrator";
const D = JSON.parse(fs.readFileSync(path.join(PLUGIN, "skills", SKILL, "config.defaults.json"), "utf8"));
const def = (key) => D[key].value;
const HOUR = 3600;
const DAY = 24 * HOUR;
const now = () => Date.now() / 1000;
const p2 = (n) => String(n).padStart(2, "0");
const day = (t) => {
  const d = new Date(t * 1000);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
};
const minute = (t) => {
  const d = new Date(t * 1000);
  return `${day(t)}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
}; // local, no zone
const uuidKey = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 12);
const WORK = uuidKey("uuid-work");
const GPT_GROUP = "Claude and GPT models";
const lf = (r) => ({ ...r, out: r.out.replaceAll("\r\n", "\n"), err: r.err.replaceAll("\r\n", "\n") });

const withConfig = (fn) =>
  withHome((h) => {
    const runTool = (name, args) => {
      const [cmd, ...pre] = tool(name);
      return lf(h.exec(cmd, [...pre, ...args], { extraEnv: { CODEX_HOME: "" } }));
    };
    const cfg = (...args) => runTool("config", args);
    const ok = (...args) => {
      const r = cfg(...args);
      assert.equal(r.rc, 0, `${args.join(" ")}: ${r.err}`);
      return r.out;
    };
    const fails = (...args) => {
      const r = cfg(...args);
      assert.equal(r.rc, 2, `${args.join(" ")}: ${r.out}${r.err}`);
      return r.err;
    };
    const user = path.join(h.state, SKILL, "config.json"),
      accountsPath = path.join(h.state, "accounts.json"),
      logPath = path.join(h.state, "usage-log.jsonl");
    const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
    const log = (rows, append = false) => {
      fs.mkdirSync(h.state, { recursive: true });
      (append ? fs.appendFileSync : fs.writeFileSync)(logPath, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
    };
    return fn({
      ...h,
      cfg,
      ok,
      fails,
      user,
      accountsPath,
      get: (key) => JSON.parse(ok("get", key)),
      userFile: () => read(user),
      accounts: () => read(accountsPath).accounts,
      login: (name = "work") => h.write(`.claude-${name}/.claude.json`, { oauthAccount: { accountUuid: `uuid-${name}` } }),
      // the latest reading's window is the one in force
      writeLog: (reset, used7 = 5) =>
        log(
          [
            [now() - 7200, reset - 7 * DAY],
            [now() - 60, reset],
          ].map(([t, r]) => ({ t, acct: WORK, used5: 1, reset5: t + HOUR, used7, reset: r })),
        ),
      writeBudget: (budget, platform, reset, append = false) => log([platform === "antigravity" ? { t: now(), platform, group: budget, window: "weekly", used_pct: 50, reset_t: reset } : { t: now(), platform, acct: budget, used7: 50, reset }], append),
      quotaRow: (platform, acct) => {
        const r = runTool("quota_status", ["--json", "--platform", platform]);
        assert.equal(r.rc, 0, r.err);
        return JSON.parse(r.out).find((x) => x.acct === acct);
      },
      rankRow: (acct) => {
        const r = runTool("route", ["rank", "bounded", "--json"]);
        assert.equal(r.rc, 0, r.err);
        return JSON.parse(r.out).accounts.find((x) => x.acct === acct);
      },
    });
  });

test("set, get, show, unset: only changed keys are stored; the default's value and unset drop the key", () =>
  withConfig(({ ok, get, userFile }) => {
    ok("set", "route.room_min", "0.8");
    ok("set", "route.fallback.design", "opus", "high"); // words -> one string
    ok("set", "context.bands_k.opus", "[4, 5, 6]");
    assert.deepEqual(userFile(), { "route.room_min": 0.8, "route.fallback": { ...def("route.fallback"), design: "opus high" }, "context.bands_k": { ...def("context.bands_k"), opus: [4, 5, 6] } });
    assert.equal(get("route.room_min"), 0.8);
    assert.equal(get("route.bar"), def("route.bar"));
    assert.deepEqual(get("context.bands_k.opus"), [4, 5, 6]);
    const show = ok("show");
    assert.ok(show.includes(`route.room_min = 0.8  user (default ${def("route.room_min")})`), show);
    assert.match(show, /route\.bar = \S+  default\n/);
    assert.ok(ok("show", "--doc").includes(`      ${D["route.bar"].doc}`));
    ok("unset", "context.bands_k.opus"); // last non-default entry gone -> key dropped
    ok("unset", "route.fallback.design"); // back to the shipped entry -> key dropped
    assert.deepEqual(userFile(), { "route.room_min": 0.8 });
  }));

test("an entry name with dots (a model id): set, get, unset", () =>
  withConfig(({ ok, get, userFile }) => {
    const key = "route.trust.gpt-6.2-sol";
    ok("set", key, "off");
    assert.equal(get(key), "off");
    assert.deepEqual(userFile(), { "route.trust": { ...def("route.trust"), "gpt-6.2-sol": "off" } });
    ok("unset", key);
    assert.deepEqual(userFile(), {});
    assert.equal(get(key), def("route.trust")["gpt-6.2-sol"]);
  }));

test("a list with choices is set and shown as JSON", () =>
  withConfig(({ ok }) => {
    ok("set", "worker.headless_harnesses", '["codex"]');
    assert.ok(ok("show").includes('worker.headless_harnesses = ["codex"]  user (default [])'));
  }));

test("set --for: stored beside the permanent value, listed with its end; a wrong type writes nothing; a plain set replaces it", () =>
  withConfig(({ ok, fails, get, userFile }) => {
    const t0 = now();
    ok("set", "context.bands_k.opus", "off", "--for", "2h");
    const row = userFile()._temp["context.bands_k.opus"];
    assert.equal(row.value, "off");
    assert.ok(t0 + 2 * HOUR - 1 <= row.until && row.until <= now() + 2 * HOUR, String(row.until));
    assert.ok(!("context.bands_k" in userFile())); // the permanent value is untouched
    assert.equal(get("context.bands_k.opus"), "off");
    assert.match(ok("show"), /temporary context\.bands_k\.opus = "off"  until \S+/);
    fails("set", "worker.caps_k.haiku", "x", "--for", "1h");
    assert.deepEqual(Object.keys(userFile()._temp), ["context.bands_k.opus"]);
    ok("set", "context.bands_k.opus", "[1, 2, 3]");
    assert.deepEqual(userFile(), { "context.bands_k": { ...def("context.bands_k"), opus: [1, 2, 3] } });
  }));

test("an expired temporary value reads permanent and is listed; any write drops it", () =>
  withConfig(({ ok, get, userFile, write }) => {
    write(`.agent-pm-kit/${SKILL}/config.json`, { "worker.wrap_up_pct": 60, _temp: { "worker.wrap_up_pct": { value: 50, until: now() - 60 }, "worker.caps_k.haiku": { value: { impl: 9 }, until: now() + 600 } } });
    assert.equal(get("worker.wrap_up_pct"), 60);
    assert.deepEqual(get("worker.caps_k.haiku"), { impl: 9 });
    assert.ok(ok("show").includes("temporary worker.wrap_up_pct = 50  expired at"));
    ok("set", "route.bar", "0.5");
    assert.deepEqual(Object.keys(userFile()._temp), ["worker.caps_k.haiku"]);
  }));

test("unknown key, wrong type, unknown skill: exit 2, nothing written", () =>
  withConfig(({ fails, user }) => {
    for (const args of [
      ["no.such", "1"],
      ["route.room_min", "many"],
      ["route.room_min", "true"],
      ["context.bands_k", "[1, 2, 3]"],
      ["context.bands_k.opus", "[1, 2]"],
      ["route.bar.x", "1"],
      ["route.fallback.design", "3"],
    ]) {
      assert.match(fails("set", ...args), /^config: /);
    }
    assert.ok(!fs.existsSync(user));
    fails("show", "--skill", "nosuch");
  }));

test("show lists ignored user keys with the reason", () =>
  withConfig(({ ok, write }) => {
    write(`.agent-pm-kit/${SKILL}/config.json`, { "no.such": 1, "route.bar": "fast" });
    const show = ok("show");
    assert.ok(show.includes("ignored no.such: unknown key"), show);
    assert.ok(show.includes('ignored route.bar: wrong type: "fast"'), show);
    assert.match(show, /route\.bar = \S+  default\n/);
  }));

test("a value outside the key's choices is ignored and listed; set refuses it; removed report.default_range loads without error", () =>
  withConfig(({ ok, fails, get, write }) => {
    write(`.agent-pm-kit/${SKILL}/config.json`, { "route.trust": { opus: "turbo" }, "report.default_range": { "5h": "24h", "7d": "30d" } });
    assert.deepEqual(get("route.trust"), def("route.trust"));
    const shown = ok("show");
    assert.ok(shown.includes("ignored route.trust: wrong type"), shown);
    assert.ok(shown.includes("ignored report.default_range: unknown key"), shown);
    fails("set", "route.trust.opus", "turbo");
    ok("set", "route.trust.opus", "high");
  }));

test("accounts NAME: stored under the account's key and listed; an empty value removes the field; bad policy, no login, unknown and missing NAME exit 2", () =>
  withConfig(({ ok, fails, accounts, accountsPath, login, home }) => {
    fs.mkdirSync(path.join(home, ".claude"));
    fs.mkdirSync(path.join(home, ".claude-nologin"));
    login();
    ok("accounts", "work", "--policy", "pace", "--plan", "max5x");
    assert.deepEqual(JSON.parse(fs.readFileSync(accountsPath, "utf8")), { accounts: { [WORK]: { policy: "pace", plan: "max5x" } } });
    assert.ok(ok("accounts").includes(`work         ${WORK} policy pace plan max5x`));
    ok("accounts", "work", "--plan", "");
    assert.deepEqual(accounts()[WORK], { policy: "pace" });
    fails("accounts", "work", "--policy", "sometimes");
    fails("accounts", "nologin", "--policy", "burn"); // no key to store under
    fails("accounts", "nosuch", "--policy", "burn");
    fails("accounts", "--policy", "burn");
  }));

test("codex and Antigravity budgets take overrides and are listed; --plan and --provider are Claude's only", () =>
  withConfig(({ ok, fails, accounts, writeBudget, quotaRow }) => {
    const reset = Math.trunc(now() + 3 * DAY),
      resetAt = minute(now() + DAY),
      until = minute(now() + 3 * HOUR);
    writeBudget("codex", "codex", reset);
    writeBudget(GPT_GROUP, "antigravity", reset, true);
    const before = quotaRow("antigravity", GPT_GROUP);
    ok("accounts", "codex", "--policy", "burn", "--for", "2h", "--reset-at", resetAt);
    ok("accounts", GPT_GROUP, "--policy", "unlimited", "--until", until, "--reset-at", resetAt);
    assert.ok(quotaRow("antigravity", GPT_GROUP).room > before.room);
    const stored = accounts();
    assert.equal(stored.codex.reset_ref, reset);
    assert.equal(stored[GPT_GROUP].reset_ref, reset);
    const listing = ok("accounts");
    assert.match(listing, /codex\s+codex policy burn until /);
    assert.ok(listing.includes(`${GPT_GROUP} ${GPT_GROUP} policy unlimited until `), listing);
    assert.ok(listing.includes(" reset-at "), listing);
    for (const budget of ["codex", GPT_GROUP])
      for (const [flag, value] of [
        ["--plan", "pro"],
        ["--provider", "instance-1"],
      ])
        assert.match(fails("accounts", budget, flag, value), /apply only to Claude accounts/);
    assert.deepEqual(accounts(), stored);
    ok("accounts", "codex", "--policy", "", "--for", "", "--reset-at", "");
    ok("accounts", GPT_GROUP, "--policy", "", "--until", "", "--reset-at", "");
    assert.deepEqual(accounts(), {});
  }));

test("codex --reset-at changes the room of quota_status and route rank", () =>
  withConfig(({ ok, accounts, writeBudget, quotaRow, rankRow }) => {
    writeBudget("codex", "codex", Math.trunc(now() + 84 * HOUR));
    const status = quotaRow("codex", "codex"),
      rank = rankRow("codex");
    assert.ok(Math.abs(status.room - 1) <= 0.15, String(status.room)); // 50 % used with 84 h of the 168 h week left
    ok("accounts", "codex", "--reset-at", minute(now() + 42 * HOUR));
    const after = quotaRow("codex", "codex");
    assert.ok(after.room > status.room);
    assert.ok(Math.abs(after.room - 2) <= 0.2, String(after.room)); // 50 % used with 42 h of the 168 h week left
    assert.ok(rankRow("codex").room > rank.room);
    ok("accounts", "codex", "--reset-at", "");
    assert.ok(!("codex" in accounts()));
  }));

test("--for and --until store an end between the test's clock readings", () =>
  withConfig(({ ok, accounts, login }) => {
    login();
    let before = now();
    ok("accounts", "work", "--policy", "burn", "--for", "2h");
    let until = accounts()[WORK].policy_until;
    assert.ok(Number.isInteger(until)); // epoch seconds
    assert.ok(Math.trunc(before) + 2 * HOUR <= until && until <= Math.trunc(now()) + 2 * HOUR, String(until));
    assert.ok(ok("accounts").includes("policy burn until "));
    before = now();
    ok("accounts", "work", "--policy", "burn", "--until", "09:00");
    until = accounts()[WORK].policy_until;
    assert.ok(before < until && until <= now() + DAY + HOUR, String(until)); // the next 09:00; + 1 h: a day the clocks go back
    assert.equal(minute(until).slice(-5), "09:00");
  }));

test("a plain policy is permanent; an empty end removes the end; a plain set replaces an override", () =>
  withConfig(({ ok, accounts, login }) => {
    login();
    ok("accounts", "work", "--policy", "burn", "--for", "30m");
    ok("accounts", "work", "--until", "");
    assert.deepEqual(accounts()[WORK], { policy: "burn" });
    ok("accounts", "work", "--policy", "burn", "--for", "30m");
    ok("accounts", "work", "--policy", "pace");
    assert.deepEqual(accounts()[WORK], { policy: "pace" });
  }));

test("every policy name is accepted; an unknown one exits 2 and the error lists the names", () =>
  withConfig(({ ok, fails, accounts, login }) => {
    login();
    for (const policy of ["pace", "burn", "unlimited", "stop"]) {
      // SKILL §2.1
      ok("accounts", "work", "--policy", policy, "--until", ""); // --until "": permanent, burn too
      assert.deepEqual(accounts()[WORK], { policy });
    }
    ok("accounts", "work", "--policy", "unlimited", "--for", "2h");
    assert.ok(ok("accounts").includes("policy unlimited until "));
    assert.match(fails("accounts", "work", "--policy", "turbo"), /unlimited/);
  }));

test("burn and unlimited without an end stop at the 7 d reset; an explicit end carries no reset marker", () =>
  withConfig(({ ok, accounts, login, writeLog }) => {
    login();
    const reset = Math.trunc(now()) + 3 * DAY;
    writeLog(reset);
    for (const policy of ["burn", "unlimited"]) {
      ok("accounts", "work", "--policy", policy);
      const e = accounts()[WORK];
      assert.deepEqual(e, { policy, policy_until: reset, policy_end: "7d_reset" });
      const listing = ok("accounts");
      assert.ok(listing.includes(`policy ${policy} until `) && listing.includes("(7d reset)"), listing);
      assert.equal(policyOf(e, reset - 1).policy, policy);
      assert.equal(policyOf(e, reset).policy, "pace");
    }
    ok("accounts", "work", "--policy", "burn", "--for", "2h");
    assert.ok(!("policy_end" in accounts()[WORK]));
    ok("accounts", "work", "--policy", "pace");
    assert.deepEqual(accounts()[WORK], { policy: "pace" });
  }));

test("burn without a reading, or with one whose reset has passed, ends within one week", () =>
  withConfig(({ ok, accounts, login, writeLog }) => {
    login();
    const before = now();
    ok("accounts", "work", "--policy", "burn");
    const e = accounts()[WORK];
    assert.deepEqual(Object.keys(e).sort(), ["policy", "policy_until"]);
    assert.ok(Math.trunc(before) + 7 * DAY <= e.policy_until && e.policy_until <= now() + 7 * DAY, String(e.policy_until));
    writeLog(Math.trunc(now()) - 60);
    ok("accounts", "work", "--policy", "burn");
    assert.ok(!("policy_end" in accounts()[WORK]));
  }));

test("stop alone ends at its even rate or the 7 d reset", () =>
  withConfig(({ ok, accounts, login, writeLog }) => {
    login();
    const reset = Math.trunc(now()) + 3 * DAY;
    writeLog(reset);
    ok("accounts", "work", "--policy", "stop");
    const e = accounts()[WORK];
    assert.deepEqual(e, { policy: "stop", policy_until: reset, policy_end: "even" });
    const listing = ok("accounts");
    assert.ok(listing.includes("policy stop until ") && listing.includes("(even rate or 7d reset)"), listing);
    assert.equal(policyOf(e, reset - 1).policy, "stop"); // in force until the file drops it or the reset
    assert.equal(policyOf(e, reset).policy, "pace");
  }));

test("stop with --for is a plain time end; removing the end makes it permanent", () =>
  withConfig(({ ok, accounts, login, writeLog }) => {
    login();
    writeLog(Math.trunc(now()) + 3 * DAY);
    ok("accounts", "work", "--policy", "stop", "--for", "2h");
    assert.deepEqual(Object.keys(accounts()[WORK]).sort(), ["policy", "policy_until"]);
    ok("accounts", "work", "--until", "");
    assert.deepEqual(accounts()[WORK], { policy: "stop" });
  }));

test("a stored policy outside the known names reads as stored and survives a write", () =>
  withConfig(({ ok, accounts, login, write }) => {
    login();
    write(".agent-pm-kit/accounts.json", { accounts: { [WORK]: { policy: "nope", plan: "max5x" } } });
    assert.ok(ok("accounts").includes("policy nope plan max5x"));
    ok("accounts", "work", "--provider", "p1");
    assert.deepEqual(accounts()[WORK], { policy: "nope", plan: "max5x", t3_provider: "p1" });
  }));

test("--reset-at is stored with the reading's reset as reference, listed, removed by an empty value; a past one exits 2", () =>
  withConfig(({ ok, fails, accounts, login, writeLog }) => {
    login();
    const reset = Math.trunc(now()) + 3 * DAY;
    writeLog(reset);
    const before = now();
    ok("accounts", "work", "--reset-at", "09:00");
    const e = accounts()[WORK];
    assert.equal(e.reset_ref, reset);
    assert.ok(before < e.reset_at && e.reset_at <= before + DAY + HOUR, String(e.reset_at));
    assert.ok(!("policy" in e)); // independent of --policy
    assert.ok(ok("accounts").includes(" reset-at "));
    ok("accounts", "work", "--plan", "pro");
    ok("accounts", "work", "--reset-at", "");
    assert.deepEqual(accounts()[WORK], { plan: "pro" });
    assert.ok(!ok("accounts").includes(" reset-at "));
    fails("accounts", "work", "--reset-at", "2000-01-01T00:00");
  }));

test("--reset-at after the provider's own reset: exit 2, nothing written", () =>
  withConfig(({ fails, login, writeLog, accountsPath }) => {
    login();
    const reset = Math.trunc(now()) + 3 * DAY;
    writeLog(reset);
    assert.match(fails("accounts", "work", "--reset-at", minute(reset + HOUR)), /after the provider's own 7 d reset/);
    assert.ok(!fs.existsSync(accountsPath));
  }));

test("end flags: missing --policy, both ends, bad or past values, missing NAME exit 2 and write nothing", () =>
  withConfig(({ ok, fails, accounts, login }) => {
    login();
    ok("accounts", "work", "--policy", "burn", "--for", "2h");
    const before = accounts();
    for (const args of [
      ["work", "--for", "2h"],
      ["work", "--until", "09:00"],
      ["work", "--policy", "burn", "--until", "09:00", "--for", "2h"],
      ["work", "--policy", "burn", "--for", "1x"],
      ["work", "--policy", "burn", "--until", "2000-01-01T00:00"],
      ["work", "--policy", "burn", "--until", "25:00"],
      ["--until", "09:00"],
    ])
      fails("accounts", ...args);
    assert.deepEqual(accounts(), before);
    assert.ok(WORK in before);
  }));

test("listing leaves an expired override in the file; the next write drops it with its policy", () =>
  withConfig(({ ok, accounts, login, write }) => {
    login();
    const expired = Math.trunc(now()) - HOUR;
    write(".agent-pm-kit/accounts.json", { accounts: { [WORK]: { policy: "burn", policy_until: expired, plan: "max5x" } } });
    assert.ok(ok("accounts").includes("policy pace (burn expired at "));
    assert.equal(accounts()[WORK].policy_until, expired);
    ok("accounts", "work", "--plan", "pro");
    assert.deepEqual(accounts(), { [WORK]: { plan: "pro" } }); // keeping only the end would revive burn
  }));

test("accounts NAME ends DATE: any budget; listed as ends, then ended; beside a policy; an empty date removes it", () =>
  withConfig(({ ok, accounts, login, write }) => {
    login();
    const today = day(now());
    ok("accounts", "work", "ends", today); // the last day itself is allowed
    ok("accounts", "work", "ends", "2099-01-31");
    ok("accounts", "codex", "ends", "2099-02-01");
    assert.deepEqual(accounts(), { [WORK]: { ends: "2099-01-31" }, codex: { ends: "2099-02-01" } });
    ok("accounts", "work", "--policy", "stop", "--until", "");
    assert.deepEqual(accounts()[WORK], { ends: "2099-01-31", policy: "stop" });
    assert.match(ok("accounts"), /policy stop ends 2099-01-31\n/);
    ok("accounts", "work", "ends", "");
    assert.deepEqual(accounts()[WORK], { policy: "stop" });
    write(".agent-pm-kit/accounts.json", { accounts: { [WORK]: { ends: "2020-01-31" } } });
    assert.match(ok("accounts"), /policy pace ended 2020-01-31\n/); // a note only: the policy in force does not change
  }));

test("accounts NAME ends: not a calendar day, a past day, no date, another word exit 2 and write nothing", () =>
  withConfig(({ fails, login, accountsPath }) => {
    login();
    for (const date of ["2099-02-30", "2099-13-01", "2099-1-31", "20990131", "31.01.2099", "2099-01-31T10:00", "soon"]) assert.match(fails("accounts", "work", "ends", date), /YYYY-MM-DD/, date);
    assert.match(fails("accounts", "work", "ends", "2020-01-31"), /before today/);
    assert.match(fails("accounts", "work", "ends"), /ends needs a date/);
    fails("accounts", "work", "begins", "2099-01-31");
    assert.ok(!fs.existsSync(accountsPath));
  }));

/** Starts every argument list at once -> their exit codes and stderr. */
const together = (h, commands) =>
  Promise.all(
    commands.map(
      ([[cmd, ...pre], args]) =>
        new Promise((resolve, reject) => {
          const env = { ...process.env, HOME: h, USERPROFILE: h };
          delete env.CLAUDE_CONFIG_DIR;
          const child = spawn(cmd, [...pre, ...args], { env, stdio: ["ignore", "ignore", "pipe"] });
          let err = "";
          child.stderr.on("data", (b) => {
            err += b;
          });
          child.on("error", reject);
          child.on("close", (rc) => resolve({ rc, err }));
        }),
    ),
  );

// one key per writer, each value unlike its default
const KEYS = [
  ["route.room_min", 0.81],
  ["route.bar", 0.51],
  ["worker.wrap_up_pct", 61],
  ["route.climb_n", 7],
];
const BUDGETS = ["codex", GPT_GROUP, "Gemini Models", "work"];
test("writers at the same moment keep each other's keys", async () => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "config-race-")));
  try {
    fs.mkdirSync(path.join(home, ".claude-work"));
    fs.writeFileSync(path.join(home, ".claude-work", ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "uuid-work" } }));
    const config = tool("config");
    const results = await together(home, [...KEYS.map(([k, v]) => [config, ["set", k, String(v)]]), ...BUDGETS.map((b) => [config, ["accounts", b, "ends", "2099-01-31"]])]);
    assert.deepEqual(
      results.filter((r) => r.rc !== 0),
      [],
    );
    const state = path.join(home, ".agent-pm-kit");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, SKILL, "config.json"), "utf8")), Object.fromEntries(KEYS));
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(state, "accounts.json"), "utf8")).accounts).sort(), [WORK, ...BUDGETS.slice(0, 3)].sort());
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
