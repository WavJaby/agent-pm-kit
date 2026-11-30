// SPDX-License-Identifier: MIT
// Config delivery: session-note's PM line (non-default values + account policies), its Worker cap line, pace's CHANGE config line.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { diff } from "../hooks/pace.mjs";
import { PLUGIN, hook, startPayload, withHome } from "./harness.mjs";

const SKILL = "delegation-orchestrator";
const D = JSON.parse(fs.readFileSync(path.join(PLUGIN, "skills", SKILL, "config.defaults.json"), "utf8"));
const key = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 12);
const ctxOf = (r) => JSON.parse(r.out).hookSpecificOutput.additionalContext;

test("session-note PM: no line while every value is default and no account is logged in; then non-default values and policies", () => withHome(({ home, run, write }) => {
  const note = () => ctxOf(run(hook("session-note.mjs"), [], { input: startPayload(home) }));
  assert.equal(note().split("\n").length, 2); // header + the load-first note
  write(`.agent-pm-kit/${SKILL}/config.json`, { "mode.savings_ratio": 1.5, "mode.sprint_ratio": "x", "no.such": 1 });
  write(".claude-work/.claude.json", { oauthAccount: { accountUuid: "uuid-work" } });
  write(".claude.json", { oauthAccount: { accountUuid: "uuid-default" } });
  fs.mkdirSync(path.join(home, ".claude"));
  write(".agent-pm-kit/accounts.json", { accounts: { [key("uuid-work")]: { policy: "burn", plan: "max5x", t3_provider: "p1" } } });
  const line = note().split("\n")[2];
  assert.equal(line, `config (non-default): ${SKILL} mode.savings_ratio=1.5 (default ${D["mode.savings_ratio"].value}). ` +
    "account policies: default pace; work burn plan max5x provider p1. Change with tools/config.py set|accounts.");
}));

test("session-note Worker: one cap line from the config, the user's override included, model named when the payload has it", () => withHome(({ home, run, write }) => {
  write(`.agent-pm-kit/${SKILL}/config.json`, { "worker.cap_tooling_k": 123 });
  const r = run(hook("session-note.mjs"), [], { input: startPayload(home, "startup", { agent_id: "a1", model: "claude-haiku-5-5" }) });
  const line = ctxOf(r).split("\n")[2];
  assert.match(line, /^Context cap, soft \(rules section Worker\): /);
  assert.ok(line.includes(`${D["worker.wrap_up_pct"].value} % of it`), line);
  assert.ok(line.includes(`${D["worker.cap_impl_haiku_k"].value}k on Haiku, ${D["worker.cap_impl_other_k"].value}k on other models`), line);
  assert.ok(line.includes("tooling or refactor: 123k"), line);
  assert.ok(line.endsWith("This session runs claude-haiku-5-5."), line);
}));

test("pace diff: CHANGE config only when a known line changes", () => {
  const base = { band: "normal", accts: {} };
  assert.deepEqual(diff({ ...base, cfg: "a" }, { ...base, cfg: "a" }), []);
  assert.deepEqual(diff({ ...base }, { ...base, cfg: "a" }), []); // first measure after upgrade: no old line
  assert.deepEqual(diff({ ...base, cfg: "a" }, { ...base, cfg: "b" }), ["CHANGE config: b"]);
  assert.deepEqual(diff({ ...base, cfg: "a" }, { ...base, cfg: "" }), ["CHANGE config: every value is the default, no account policy"]);
});
