// SPDX-License-Identifier: MIT
// Config delivery: session-note's PM line (non-default values + account policies in force), its Worker cap line, pace's CHANGE config line and the one expiry line of an account override; the shipped defaults, and the rule that skill and rule text name config keys, never their default numbers.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diff, safeConfigState } from "../lib/pace.ts";
import { RANGE_PRESETS } from "../lib/quota/report/data.ts";
import { activeOverrides, activeTemps, configLine, effective, forFamily, localWhen, policyOf, storedKey, valid } from "../lib/config.ts";
import { KINDS } from "../lib/routing/log.ts";
import { PLUGIN, SOURCE_PLUGIN, hook, startPayload, withHome } from "./harness.mjs";

const SKILL = "delegation-orchestrator";
const D = JSON.parse(fs.readFileSync(path.join(PLUGIN, "skills", SKILL, "config.defaults.json"), "utf8"));
const CONFIG_CMD = (root) => `\`node "${path.join(root, "tools", "config.mjs").split(path.sep).join("/")}" set|accounts\``;
const key = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 12);
const ctxOf = (r) => JSON.parse(r.out).hookSpecificOutput.additionalContext;
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime() / 1000; // local clock -> epoch s: the expectation's own derivation

test("config choices validate every list element and allow changes in length", () => {
  const entry = D["worker.headless_harnesses"];
  for (const [value, allowed] of [
    [[], true],
    [["codex"], true],
    [["antigravity"], true],
    [["claude-code"], true],
    [["codex", "antigravity", "claude-code"], true],
    [["nope"], false],
    ["codex", false],
  ]) {
    assert.equal(valid(entry, value), allowed, JSON.stringify(value));
  }
  assert.equal(valid({ value: ["a", "b"] }, ["a"]), false);
});

/** Runs fn with HOME at home and no CLAUDE_CONFIG_DIR: candidates() and accountsFile() read the environment per call. */
const inHome = (home, fn) => {
  const saved = Object.fromEntries(["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR"].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  delete process.env.CLAUDE_CONFIG_DIR;
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
};

test("session-note PM: no config line while every value is default and no account is logged in; then non-default values and policies", () =>
  withHome(({ home, run, write }) => {
    const start = () => run(hook("session-note.mjs"), [], { input: startPayload(home) });
    const note = () => ctxOf(start());
    assert.doesNotMatch(note(), /config \(non-default\)|account policies/);
    write(`.agent-pm-kit/${SKILL}/config.json`, { "route.room_min": 0.8, "route.bar": "x", "no.such": 1 });
    write(".claude-work/.claude.json", { oauthAccount: { accountUuid: "uuid-work" } });
    write(".claude.json", { oauthAccount: { accountUuid: "uuid-default" } });
    fs.mkdirSync(path.join(home, ".claude"));
    write(".agent-pm-kit/accounts.json", { accounts: { [key("uuid-work")]: { policy: "burn", plan: "max5x", t3_provider: "p1" } } });
    const line = note().split("\n")[1];
    assert.equal(line, `config (non-default): ${SKILL} route.room_min=0.8 (default ${D["route.room_min"].value}). ` + `account policies: default (${key("uuid-default")}) pace; work (${key("uuid-work")}) burn plan max5x provider p1. Change with ${CONFIG_CMD(PLUGIN)}.`);
  }));

test("session-note Worker: cap line for the session's family; a family override keeps default's other sub-keys; off -> no cap line", () =>
  withHome(({ home, run, write }) => {
    const lineFor = (model) =>
      ctxOf(run(hook("session-note.mjs"), [], { input: startPayload(home, "startup", { agent_id: "a1", ...(model ? { model } : {}) }) }))
        .split("\n")
        .find((l) => l.startsWith("Context cap"));
    write(`.agent-pm-kit/${SKILL}/config.json`, { "worker.caps_k": { haiku: { impl: 123 } } });
    const line = lineFor("claude-haiku-5-5");
    assert.match(line, /^Context cap, soft \(rules section Worker\) \(this session runs claude-haiku-5-5\): /);
    assert.ok(line.includes(`${D["worker.wrap_up_pct"].value} % of it`), line);
    assert.ok(line.endsWith("% of it. By brief Kind: mechanical -> one_concept 450k; bounded, unknown, design, plan, review, test -> impl 123k; research -> none; tooling or refactor (your own choice): tooling 200k."), line); // one_concept, tooling from default
    assert.ok(lineFor("claude-opus-5-5").includes("-> impl 300k;"));
    // no model (startup, resume: the payload has none): every family's row, the worker takes its own; the haiku override shows
    const all = lineFor("");
    assert.ok(all.startsWith("Context cap, soft (rules section Worker) (model not known here: take your family's row): "), all);
    assert.ok(all.includes(`start wrapping up at ${D["worker.wrap_up_pct"].value} % of it. `), all);
    assert.ok(all.includes("By brief Kind: mechanical -> one_concept; bounded, unknown, design, plan, review, test -> impl; research -> none; tooling or refactor (your own choice): tooling. "), all);
    assert.ok(all.endsWith("one_concept / impl / tooling: fable 450k / 300k / 200k; opus 450k / 300k / 200k; sonnet 450k / 300k / 200k; haiku 450k / 123k / 200k."), all);
    write(`.agent-pm-kit/${SKILL}/config.json`, { "worker.caps_k": { haiku: "off" } });
    assert.equal(lineFor("claude-haiku-5-5"), undefined); // note only: no cap line
    assert.ok(lineFor("claude-opus-5-5").startsWith("Context cap"));
    assert.ok(lineFor("").endsWith("; haiku off."), lineFor(""));
    write(`.agent-pm-kit/${SKILL}/config.json`, { "worker.caps_k": { fable: "off", opus: "off", sonnet: "off", haiku: "off" } });
    assert.equal(lineFor(""), undefined); // every family off: no cap line
  }));

test("session-note caps by runtime: a native role agent (SubagentStart) shows the haiku:native row, a delegated session the haiku row", () =>
  withHome(({ home, run }) => {
    const sub = ctxOf(run(hook("session-note.mjs"), [], { input: { session_id: "s", cwd: home, hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "agent-pm-kit:implementer" } }));
    assert.ok(sub.includes("one_concept / impl / tooling: fable 450k / 300k / 200k; opus 450k / 300k / 200k; sonnet 450k / 300k / 200k; haiku 450k / 200k / 200k."), sub);
    const del = ctxOf(run(hook("session-note.mjs"), [], { input: startPayload(home, "startup", { model: "claude-haiku-5-5" }), extraEnv: { T3CODE_THREAD_ID: "thread:delegated-task:x" } }));
    assert.ok(del.includes("-> impl 250k;"), del);
  }));

test("policyOf: a live override keeps its end; a passed, equal or non-number end reads pace; no end is permanent", () => {
  const now = 1000;
  assert.deepEqual(policyOf({ policy: "burn", policy_until: now + 60 }, now), { policy: "burn", until: now + 60 });
  assert.deepEqual(policyOf({ policy: "burn", policy_until: now - 60 }, now), { policy: "pace" });
  assert.deepEqual(policyOf({ policy: "burn", policy_until: now }, now), { policy: "pace" });
  assert.deepEqual(policyOf({ policy: "burn" }, now), { policy: "burn" });
  assert.deepEqual(policyOf({ policy: "burn", policy_until: null }, now), { policy: "burn" });
  assert.deepEqual(policyOf({ policy: "burn", policy_until: "tomorrow" }, now), { policy: "pace" }); // fail-safe
  assert.deepEqual(policyOf({}, now), { policy: "pace" }); // unlisted
  assert.deepEqual(policyOf({ policy: "nope" }, now), { policy: "nope" }); // unknown name: as stored
  assert.deepEqual(policyOf({ policy: "unlimited", policy_until: now + 60 }, now), { policy: "unlimited", until: now + 60 });
  assert.deepEqual(policyOf({ policy: "burn", policy_until: now + 60, policy_end: "7d_reset" }, now), { policy: "burn", until: now + 60, end: "7d_reset" }); // ends at the 7d reset
  assert.deepEqual(policyOf({ policy: "burn", policy_until: now - 60, policy_end: "7d_reset" }, now), { policy: "pace" }); // reset passed: pace
  assert.deepEqual(policyOf({ policy: "unlimited", policy_until: now + 60 }, now + 61), { policy: "pace" });
  assert.deepEqual(policyOf({ policy: "stop", policy_until: now + 60, policy_end: "even" }, now), { policy: "stop", until: now + 60, end: "even" }); // the sampler drops it at ahead <= 0; readers keep it to policy_until
  assert.deepEqual(policyOf({ policy: "stop", policy_until: now - 60, policy_end: "even" }, now), { policy: "pace" }); // the 7d reset passed
  assert.deepEqual(policyOf({ policy: "stop" }, now + 365 * 86400), { policy: "stop" }); // no end: in force until the file drops it (readers cannot compute ahead)
});

test("localWhen: local HH:MM; the date added when the moment is not today; a non-number as-is", () => {
  const now = at(2026, 12, 1, 12, 0);
  assert.equal(localWhen(at(2026, 12, 1, 17, 30), now), "17:30");
  assert.equal(localWhen(at(2026, 12, 3, 9, 0), now), "2026-12-03 09:00");
  assert.equal(localWhen("tomorrow", now), "tomorrow");
});

test("configLine + safeConfigState: each account's policy in force at now; a live override shows its end, a passed one reads pace", () =>
  withHome(({ home, write }) => {
    write(".claude-work/.claude.json", { oauthAccount: { accountUuid: "uuid-work" } });
    write(".claude-old/.claude.json", { oauthAccount: { accountUuid: "uuid-old" } });
    write(".agent-pm-kit/accounts.json", {
      accounts: {
        [key("uuid-work")]: { policy: "burn", policy_until: at(2026, 12, 1, 17, 30), plan: "max5x" },
        [key("uuid-old")]: { policy: "burn", policy_until: at(2026, 12, 1, 9, 0) },
      },
    });
    inHome(home, () => {
      const noon = at(2026, 12, 1, 12, 0);
      assert.equal(configLine(noon), `account policies: old (${key("uuid-old")}) pace; work (${key("uuid-work")}) burn until 17:30 plan max5x. Change with ${CONFIG_CMD(SOURCE_PLUGIN)}.`);
      assert.deepEqual(activeOverrides(noon), { work: { policy: "burn", until: at(2026, 12, 1, 17, 30) } });
      assert.equal(configLine(at(2026, 12, 1, 18, 0)), `account policies: old (${key("uuid-old")}) pace; work (${key("uuid-work")}) pace plan max5x. Change with ${CONFIG_CMD(SOURCE_PLUGIN)}.`);
      // a swallowed error here would silence the expiry line: the state must carry all three parts
      const state = safeConfigState(noon);
      assert.equal(state.cfg, configLine(noon));
      assert.equal(typeof state.key, "string");
      assert.deepEqual(state.ovr, { work: { policy: "burn", until: at(2026, 12, 1, 17, 30) } });
    });
  }));

test("configLine + activeOverrides: a live --reset-at (no policy: pace) is listed and tracked, a passed one is gone", () =>
  withHome(({ home, write }) => {
    write(".claude-work/.claude.json", { oauthAccount: { accountUuid: "uuid-work" } });
    write(".agent-pm-kit/accounts.json", { accounts: { [key("uuid-work")]: { reset_at: at(2026, 12, 1, 17, 30), reset_ref: at(2026, 12, 3, 9, 0) } } });
    inHome(home, () => {
      const noon = at(2026, 12, 1, 12, 0);
      assert.equal(configLine(noon), `account policies: work (${key("uuid-work")}) pace reset-at 17:30. Change with ${CONFIG_CMD(SOURCE_PLUGIN)}.`);
      assert.deepEqual(activeOverrides(noon), { "reset-at:work": { until: at(2026, 12, 1, 17, 30) } });
      assert.deepEqual(activeOverrides(at(2026, 12, 1, 18, 0)), {});
      const k = storedKey();
      write(".agent-pm-kit/accounts.json", { accounts: { [key("uuid-work")]: { reset_at: at(2026, 12, 1, 17, 30) } } }); // before the sampler filled reset_ref
      assert.equal(storedKey(), k); // reset_ref: the sampler's bookkeeping, no CHANGE config line
    });
  }));

test("pace diff: CHANGE config only when the stored key changes; the line text is the display line", () => {
  const base = { band: "normal", accts: {}, ovr: {} };
  assert.deepEqual(diff({ ...base, key: "a" }, { ...base, key: "a", cfg: "x" }), []);
  assert.deepEqual(diff({ ...base }, { ...base, key: "a", cfg: "x" }), []); // first measure after upgrade: no old key
  assert.deepEqual(diff({ ...base, key: "a" }, { ...base, key: "b", cfg: "b text" }), ["CHANGE config: b text"]);
  assert.deepEqual(diff({ ...base, key: "a" }, { ...base, key: "b", cfg: "" }), ["CHANGE config: every value is the default, no account policy"]);
});

test("pace diff: an override that passed gives one expiry line, no CHANGE config for it; the next measure is quiet", () => {
  const end = at(2026, 12, 1, 9, 0);
  const old = { t: at(2026, 12, 1, 8, 50), key: "k1", cfg: "account policies: work burn until 09:00", band: "normal", accts: {}, ovr: { work: { policy: "burn", until: end } } };
  const cur = { t: at(2026, 12, 1, 9, 10), key: "k1", cfg: "account policies: work pace", band: "normal", accts: {}, ovr: {} };
  assert.deepEqual(diff(old, cur), ["CHANGE work: policy burn expired at 09:00 -> pace"]);
  assert.deepEqual(diff(cur, { ...cur, t: cur.t + 1 }), []); // printed once: the state after the expiry holds no override
});

test("pace diff: a live override prints nothing; a user change before its end prints CHANGE config, not an expiry", () => {
  const end = at(2026, 12, 1, 9, 0);
  const old = { t: at(2026, 12, 1, 8, 50), key: "k1", cfg: "account policies: work burn until 09:00", band: "normal", accts: {}, ovr: { work: { policy: "burn", until: end } } };
  assert.deepEqual(diff(old, { ...old, t: at(2026, 12, 1, 8, 55) }), []); // still live
  assert.deepEqual(diff(old, { ...old, t: at(2026, 12, 1, 8, 55), key: "k2", cfg: "account policies: work pace", ovr: {} }), ["CHANGE config: account policies: work pace"]);
});

test("temporary config override: applied while live, listed with its end, then the permanent value; pace prints one expiry line", () =>
  withHome(({ home, write }) => {
    const noon = at(2026, 12, 1, 12, 0),
      end = at(2026, 12, 1, 17, 30);
    write(`.agent-pm-kit/${SKILL}/config.json`, { "worker.wrap_up_pct": 60, _temp: { "worker.wrap_up_pct": { value: 50, until: end }, "context.bands_k.opus": { value: "off", until: end } } });
    inHome(home, () => {
      assert.equal(effective(SKILL, noon)["worker.wrap_up_pct"], 50);
      assert.equal(effective(SKILL, noon)["context.bands_k"].opus, "off");
      assert.equal(effective(SKILL, end)["worker.wrap_up_pct"], 60); // equal end = expired
      assert.ok(configLine(noon).includes('temporary: worker.wrap_up_pct=50 until 17:30, context.bands_k.opus="off" until 17:30.'), configLine(noon));
      assert.ok(!configLine(end).includes("temporary"));
      const key = storedKey();
      const before = { t: noon, key, band: "normal", accts: {}, ovr: {}, tmp: activeTemps(noon) };
      const after = { t: end + 60, key, band: "normal", accts: {}, ovr: {}, tmp: activeTemps(end + 60) };
      assert.deepEqual(diff(before, after), ["CHANGE worker.wrap_up_pct override expired at 17:30", "CHANGE context.bands_k.opus override expired at 17:30"]);
      assert.deepEqual(diff(after, { ...after, t: after.t + 60 }), []);
    });
  }));

const v = (k) => D[k].value;

test("shipped route values: each ladder kind in one rung and known to the routing log; bar, climb_n, trust keep their types", () => {
  const kinds = v("route.ladder")
    .split("/")
    .flatMap((rung) => rung.trim().split(/\s+/));
  assert.equal(new Set(kinds).size, kinds.length);
  assert.deepEqual(
    kinds.filter((k) => !KINDS.includes(k)),
    [],
  );
  assert.ok(Number.isInteger(v("route.climb_n")) && v("route.climb_n") >= 1);
  assert.ok(v("route.bar") > 0 && v("route.bar") < 1);
  assert.ok(D["route.trust"].allow_off);
  assert.ok(["gemini-4-neon", "gemini-4-hydrogen"].every((m) => m in v("route.trust")));
  assert.deepEqual([...new Set(Object.values(v("route.trust")))], ["max"]);
});

test("report.default_range's choices are the report's presets", () => {
  assert.deepEqual(
    D["report.default_range"].choices,
    RANGE_PRESETS.map(([k]) => k),
  );
});

// Unit each numeric key's suffix declares -> how that number would be written in prose. A numeric key without a known suffix fails: it has to declare its unit.
const bare = (n) => `(?<![\\w.])${String(n).replaceAll(".", "\\.")}(?![\\w.]?\\d)`;
const UNIT = {
  _s: (n) => `(?<![\\w.])${n} ?(s|seconds?)\\b`,
  _min: (n) => `(?<![\\w.])${n} ?min(utes?)?\\b`,
  _h: (n) => `(?<![\\w.])${n} ?(h|hours?)\\b`,
  _ratio: bare,
  _logit: bare,
  _p: bare, // log-odds sd and probability: the number as written
  _pct: (n) => `(?<![\\w.])${n} ?%`,
  _k: (n) => `(?<![\\w.])${n} ?[kK]\\b`,
  _kb: (n) => `(?<![\\w.])${n} ?(KB|kB|kilobytes?)\\b`,
  _intervals: (n) => `(?<![\\w.])${n} (?:new )?intervals`,
  _pts: (n) => `(?:[≥>]=? ?${n}(?![\\w.]?\\d)|(?<![\\w.])${n} points)`,
  _wakes: (n) => `(?<![\\w.])${n} (?:\\w+ )?wakes`,
  _sends: (n) => `(?<![\\w.])${n} (?:\\w+ )?(?:sends|attempts)`,
  _n: (n) => `(?<![\\w.])${n} (?:\\w+ )?(?:outcomes|attempts|pseudo-counts?)`,
  ".bar": (n) => `(?<![\\w.])${String(n).replaceAll(".", "\\.")}(?!\\d)`,
};
const skillDirs = fs.readdirSync(path.join(PLUGIN, "skills")).map((s) => path.join(PLUGIN, "skills", s));
/** [key, pattern] of every shipped number: scalars by unit, [num, den] fractions, the numeric leaves of `_k` maps. */
function numberPatterns() {
  const out = [];
  for (const file of skillDirs.map((d) => path.join(d, "config.defaults.json")).filter((f) => fs.existsSync(f))) {
    for (const [k, { value }] of Object.entries(JSON.parse(fs.readFileSync(file, "utf8")))) {
      if (Array.isArray(value) && value.length === 2 && value.every(Number.isInteger)) out.push([k, `(?<![\\w.])${value[0]} ?/ ?${value[1]}(?![\\w.]?\\d)`]);
      else if (typeof value === "number") {
        const unit = Object.keys(UNIT).find((s) => k.endsWith(s));
        assert.ok(unit, `numeric key ${k} has no unit suffix (${Object.keys(UNIT).join(", ")})`);
        out.push([k, UNIT[unit](value)]);
      } else if (value && typeof value === "object" && !Array.isArray(value) && k.endsWith("_k")) {
        const leaves = Object.values(value)
          .flatMap((e) => (e && typeof e === "object" && !Array.isArray(e) ? Object.values(e) : [e]))
          .filter((x) => typeof x === "number");
        out.push(...leaves.map((x) => [`${k} ${x}`, UNIT._k(x)]));
      }
    }
  }
  return out;
}

test("skill and rule text names config keys, not their default numbers", () => {
  const patterns = numberPatterns();
  assert.ok(patterns.length);
  const rules = path.join(PLUGIN, "rules");
  const texts = [
    ...skillDirs.map((d) => path.join(d, "SKILL.md")).filter((f) => fs.existsSync(f)),
    ...fs
      .readdirSync(rules)
      .filter((f) => f.endsWith(".md"))
      .map((f) => path.join(rules, f)),
  ];
  const hits = texts.flatMap((f) =>
    fs
      .readFileSync(f, "utf8")
      .split("\n")
      .flatMap((line, i) => patterns.flatMap(([k, p]) => [...line.matchAll(new RegExp(p, "g"))].map((m) => `${path.relative(PLUGIN, f)}:${i + 1}: ${k} default ${m[0]}`))),
  );
  assert.deepEqual(hits, [], "name the config key instead of its number");
  const byKey = Object.fromEntries(patterns); // the patterns catch the forms older text used
  for (const [k, text] of [
    ["fit.min_intervals", "has >= 20 new intervals;"],
    ["worker.caps_k 300", "| ~300k |"],
    ["worker.wrap_up_pct", "about 70 % of it"],
    ["route.climb_n", "worth 5 own outcomes"],
  ])
    assert.match(text, new RegExp(byKey[k]), k);
});

test("effective: a user value of another type or shape, outside the choices, or for an unknown key is ignored; a map merges over the shipped entries; live temporary values come last", () =>
  withHome(({ home, write }) => {
    const end = Date.now() / 1000 + 3600;
    const user = {
      "route.room_min": 0.8,
      "route.bar": "0.5",
      "context.bands_k": { default: [1, 2, 3], fable: "off" },
      "worker.caps_k": { haiku: { impl: 9 }, opus: "off" },
      "report.default_range": { "5h": "3d", "7d": "2d" },
      "pace.check_s": 30,
      "route.climb_n": { a: 1 },
      "worker.wrap_up_pct": true,
      "route.fallback": { design: "opus high" },
      "no.such": 1,
      _temp: { "route.bar": { value: 0.4, until: end }, "context.bands_k.opus": { value: "off", until: end }, "route.fallback.design": { value: "x", until: 1 }, "worker.caps_k.haiku": { value: "bad", until: end }, "no.such": { value: 1, until: end } },
    }; // live, live entry, expired, wrong type, unknown
    write(`.agent-pm-kit/${SKILL}/config.json`, user);
    const shipped = Object.fromEntries(Object.entries(D).map(([k, e]) => [k, e.value]));
    assert.deepEqual(
      inHome(home, () => effective(SKILL)),
      {
        ...shipped,
        "route.room_min": 0.8,
        "pace.check_s": 30,
        "route.bar": 0.4,
        "route.fallback": { ...shipped["route.fallback"], design: "opus high" },
        "context.bands_k": { ...shipped["context.bands_k"], ...user["context.bands_k"], opus: "off" },
        "worker.caps_k": { ...shipped["worker.caps_k"], ...user["worker.caps_k"] },
      },
    );
  }));

test("forFamily: native entry over family entry over default, sub-keys merged; off at the first level present", () => {
  const v = { default: { impl: 300, tooling: 200 }, haiku: { impl: 200 }, "haiku:native": { impl: 150 }, opus: "off", "opus:native": { impl: 90 }, "sonnet:native": "off" },
    shipped = { impl: 300, tooling: 200 };
  const rows = [
    ["haiku", undefined, { impl: 200, tooling: 200 }],
    ["haiku", "native", { impl: 150, tooling: 200 }],
    ["opus", undefined, null],
    ["opus", "native", { impl: 90, tooling: 200 }],
    ["sonnet", undefined, shipped],
    ["sonnet", "native", null],
    ["fable", "native", shipped],
    [null, "native", shipped],
  ];
  for (const [fam, runtime, want] of rows) assert.deepEqual(forFamily(v, fam, runtime), want, `${fam} ${runtime}`);
});

test("pace.own_edits: accepts {calls, files} and null (off), rejects other types", () =>
  withHome(({ home, write }) => {
    const entry = D["pace.own_edits"];
    assert.deepEqual(entry.value, { calls: 4, files: 2 });
    for (const [value, ok] of [
      [{ calls: 4, files: 2 }, true],
      [{ calls: 6 }, true],
      [null, true],
      ["off", false],
      [4, false],
      [{ calls: "4" }, false],
    ]) {
      assert.equal(valid(entry, value), ok, JSON.stringify(value));
    }
    write(`.agent-pm-kit/${SKILL}/config.json`, { "pace.own_edits": null });
    assert.equal(inHome(home, () => effective(SKILL))["pace.own_edits"], null);
    write(`.agent-pm-kit/${SKILL}/config.json`, { "pace.own_edits": { calls: 6 } });
    assert.deepEqual(inHome(home, () => effective(SKILL))["pace.own_edits"], { calls: 6, files: 2 });
  }));
