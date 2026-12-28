// SPDX-License-Identifier: MIT
// lib/config-tool.ts in process with `now` given: times, listing text, expired entries, one temporary entry ended. Expectations are local-clock constructors, never the code under test.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { effective, endsText, localDate } from "../lib/config.ts";
import { UsageError, dumps, expireStale, finishTempSub, parseEnds, parseFor, parseWhen, policyText } from "../lib/config-tool.ts";
import { withHome } from "./harness.mjs";
import { tool } from "./tool.mjs";

const SKILL = "delegation-orchestrator";
const at = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime() / 1000;
const NOW = at(2026, 12, 1, 18, 5);
const LIMIT_FILE = `.agent-pm-kit/${SKILL}/config.json`;
const limitFile = (h) => path.join(h.home, LIMIT_FILE);
const cli = (h, ...args) => {
  const [cmd, ...pre] = tool("config");
  return h.exec(cmd, [...pre, ...args]);
};

test("worker.limit set: a whole number >= 1 stored under the project path; a second spelling of the path replaces the entry; unset removes it", () =>
  withHome((h) => {
    assert.equal(cli(h, "set", "worker.limit.C:/work/proj", "3").rc, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(limitFile(h), "utf8")), { "worker.limit": { "C:/work/proj": 3 } });
    assert.equal(cli(h, "set", "worker.limit.c:\\work\\proj", "4").rc, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(limitFile(h), "utf8")), { "worker.limit": { "C:/work/proj": 4 } }); // one entry, the later value
    assert.equal(cli(h, "unset", "worker.limit.c:/work/proj").rc, 0);
    assert.equal(JSON.parse(fs.readFileSync(limitFile(h), "utf8"))["worker.limit"], undefined);
  }));

test("worker.limit set: 0, -1, 1.5, text and a bare number (no path) are refused with exit 2; the file keeps its value", () =>
  withHome((h) => {
    assert.equal(cli(h, "set", "worker.limit.C:/work/proj", "3").rc, 0);
    const before = fs.readFileSync(limitFile(h), "utf8");
    for (const args of [
      ["worker.limit.C:/work/proj", "0"],
      ["worker.limit.C:/work/proj", "-1"],
      ["worker.limit.C:/work/proj", "1.5"],
      ["worker.limit.C:/work/proj", "many"],
      ["worker.limit", "6"],
    ]) {
      const r = cli(h, "set", ...args);
      assert.equal(r.rc, 2, args.join(" "));
      assert.match(r.err, /worker\.limit/, args.join(" "));
      assert.equal(fs.readFileSync(limitFile(h), "utf8"), before, args.join(" "));
    }
  }));

test("parseWhen HH:MM: today, or tomorrow once passed (equal = passed); out of range refused", () => {
  for (const [text, want] of [
    ["18:06", at(2026, 12, 1, 18, 6)],
    ["23:59", at(2026, 12, 1, 23, 59)],
    ["18:05", at(2026, 12, 2, 18, 5)],
    ["09:00", at(2026, 12, 2, 9)],
    ["0:00", at(2026, 12, 2)],
  ])
    assert.equal(parseWhen(text, NOW), want, text);
  for (const bad of ["24:00", "12:60"]) assert.throws(() => parseWhen(bad, NOW), UsageError, bad);
});

test("parseWhen ISO: no zone = local; equal, past, invalid date and other text refused", () => {
  assert.equal(parseWhen("2026-12-02T09:00", NOW), at(2026, 12, 2, 9));
  const later = Date.UTC(2026, 11, 3, 1) / 1000; // two days on: ahead of NOW in every zone
  assert.equal(parseWhen("2026-12-03T01:00+00:00", NOW), later);
  assert.equal(parseWhen("2026-12-03T01:00Z", NOW), later);
  for (const bad of ["2026-12-01T18:05", "2026-12-01T10:00", "2026-13-01T10:00", "soon", "20261202", "2026-W49-3"]) assert.throws(() => parseWhen(bad, NOW), UsageError, bad);
});

test("parseFor: a count of m, h or d", () => {
  for (const [text, s] of [
    ["30m", 30 * 60],
    ["3h", 3 * 3600],
    ["2d", 2 * 24 * 3600],
  ])
    assert.equal(parseFor(text, NOW), NOW + s, text);
  for (const bad of ["0m", "1.5h", "3", "h", "2w", "-1h", ""]) assert.throws(() => parseFor(bad, NOW), UsageError, bad);
});

test("parseEnds and endsText: today is the last allowed and still `ends`; the day after reads `ended`", () => {
  assert.equal(localDate(NOW), "2026-12-01");
  assert.equal(parseEnds("2026-12-01", NOW), "2026-12-01");
  assert.throws(() => parseEnds("2026-11-30", NOW), UsageError);
  assert.equal(endsText("2026-12-01", at(2026, 12, 1, 23, 59)), "ends 2026-12-01");
  assert.equal(endsText("2026-12-01", at(2026, 12, 2)), "ended 2026-12-01");
});

test("policyText: end today, passed, another day, none, unlisted", () => {
  const entries = {
    live: { policy: "burn", policy_until: at(2026, 12, 1, 20) },
    passed: { policy: "burn", policy_until: at(2026, 12, 1, 9) },
    later: { policy: "burn", policy_until: at(2026, 12, 3, 9) },
    permanent: { policy: "pace" },
  };
  const want = { live: "policy burn until 20:00", passed: "policy pace (burn expired at 09:00)", later: "policy burn until 2026-12-03 09:00", permanent: "policy pace", unlisted: "policy pace" };
  for (const [budget, text] of Object.entries(want)) assert.equal(policyText(entries, budget, NOW), text);
});

test("expireStale drops an expired override whole and an empty entry; plan and ends stay", () => {
  const entries = { a: { policy: "burn", policy_until: NOW - 60, plan: "max5x", ends: "2026-11-30" }, b: { policy: "burn", policy_until: NOW + 60 }, c: {} };
  expireStale(entries, NOW);
  assert.deepEqual(entries, { a: { plan: "max5x", ends: "2026-11-30" }, b: { policy: "burn", policy_until: NOW + 60 } });
});

test("dumps: one line, `, ` and `: `, ASCII only", () => {
  assert.equal(dumps({ a: [1, 0.5, true, null], "é": "x" }), '{"a": [1, 0.5, true, null], "\\u00e9": "x"}');
});

test("finishTempSub keeps or drops one model in both stored forms; its sibling stays temporary", (t) => {
  t.mock.method(process.stdout, "write", () => true);
  for (const form of ["map", "entry"])
    for (const keep of [true, false])
      withHome(({ home, write }) => {
        const until = NOW + 600,
          [one, other] = ["gpt-6.1-terra", "gpt-6.2-sol"];
        write(`.agent-pm-kit/${SKILL}/config.json`, { _temp: form === "map" ? { "route.trust": { value: { [one]: "low", [other]: "high" }, until } } : { [`route.trust.${one}`]: { value: "low", until }, [`route.trust.${other}`]: { value: "high", until } } });
        const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
        Object.assign(process.env, { HOME: home, USERPROFILE: home });
        try {
          finishTempSub(`route.trust.${one}`, keep ? "low" : null, SKILL, NOW);
          const [during, after] = [NOW, until + 1].map((n) => effective(SKILL, n)["route.trust"]);
          assert.deepEqual([during[one], during[other], after[one], after[other]], [keep ? "low" : undefined, "high", keep ? "low" : undefined, "max"], `${form} ${keep}`);
          assert.ok(fs.existsSync(path.join(home, ".agent-pm-kit", SKILL, "config.json")));
        } finally {
          for (const [k, v] of Object.entries(saved))
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
      });
});
