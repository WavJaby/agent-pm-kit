// SPDX-License-Identifier: MIT
// config and schedule in Python and Node: the same command sequence on the same temp home gives the same output, exit codes and files. Goes with the Python tools.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const SKILL = "delegation-orchestrator";
const WORK = createHash("sha256").update("uuid-work").digest("hex").slice(0, 12);
const AT = "2099-03-04T05:06"; // an end both runs print the same
const T = Math.trunc(Date.now() / 1000);
const RESET = T + 3 * 86400;
// the tool's own name, and the clock reading of an end counted from now
const plain = (s) => s.replaceAll("\r\n", "\n").replaceAll("config.py", "config.mjs");
// `ends DATE` before the options: argparse of Python 3.11 refuses it after one, 3.13 takes it
const CONFIG_CASES = [
  ["show"], ["show", "--doc"], ["show", "--skill", SKILL], ["accounts"],
  ["set", "route.room_min", "0.8"], ["set", "route.room_min", "1.0"], ["get", "route.room_min"], ["set", "route.room_min", "many"], ["set", "route.room_min", "NaN"], ["set", "route.room_min", "-1"],
  ["set", "route.fallback.design", "opus", "high"], ["set", "context.bands_k.opus", "[4, 5, 6]"], ["set", "context.bands_k.opus", "[4, 5]"], ["get", "context.bands_k"],
  ["set", "route.trust.gpt-6.2-sol", "off"], ["set", "route.trust.gpt-6.2-sol", "low", "--until", AT], ["get", "route.trust.gpt-6.2-sol"], ["set", "worker.headless_harnesses", '["codex"]'], ["set", "worker.headless_harnesses", '["nope"]'],
  ["set", "context.bands_k.opus", "off", "--until", AT], ["set", "worker.wrap_up_pct", "50", "--until", "2000-01-01"], ["set", "worker.wrap_up_pct", "50", "--until", "é"], ["set", "worker.wrap_up_pct", "50", "--for", "2w"], ["set", "worker.wrap_up_pct", "50", "--for", ""],
  ["show", "--doc"], ["get", "no.such"], ["get", "context.bands_k.no-such"], ["set", "no.such", "1"], ["show", "--skill", "nosuch"],
  ["unset", "context.bands_k.opus"], ["unset", "route.fallback.design"], ["unset", "route.trust.gpt-6.2-sol"], ["unset", "no.such"], ["show"],
  ["accounts", "work", "--policy", "burn"], ["accounts", "codex", "--policy", "unlimited"], ["accounts", "Gemini Models", "--policy", "stop"], ["accounts"],
  ["accounts", "work", "--policy", "burn", "--until", AT, "--plan", "max5x", "--provider", "p1"], ["accounts", "work", "--reset-at", AT], ["accounts", "codex", "--plan", "pro"], ["accounts", "work", "--policy", "turbo"], ["accounts", "nosuch", "--policy", "burn"], ["accounts", "nologin", "--policy", "burn"],
  ["accounts", "work", "--for", "2h"], ["accounts", "--policy", "burn"], ["accounts", "work"],
  ["accounts", "work", "ends", "2099-01-31"], ["accounts", "codex", "ends", "2099-01-31"], ["accounts", "work", "ends", "2099-02-30"], ["accounts", "work", "ends", "2020-01-31"], ["accounts", "work", "ends"], ["accounts"],
  ["accounts", "work", "ends", ""], ["accounts", "work", "--until", ""], ["accounts", "work", "--policy", "", "--plan", "", "--provider", ""], ["accounts", "codex", "ends", "", "--policy", ""], ["accounts"],
];
const USAGE = [[], ["bogus"], ["set", "route.bar"], ["accounts", "work", "begins", "x"], ["accounts", "work", "--policy", "burn", "--until", AT, "--for", "2h"]]; // the parser's own texts differ

/** One implementation's run on the home, wiped and seeded first -> [args, rc, out, err, files] per command. */
function transcript(h, impl, name, cases, seed) {
  for (const e of fs.readdirSync(h.home)) fs.rmSync(path.join(h.home, e), { recursive: true, force: true });
  seed(h);
  const [cmd, ...pre] = tool(name, { impl });
  return cases.map((args) => {
    const r = h.exec(cmd, [...pre, ...args], { extraEnv: { PYTHONIOENCODING: "utf-8" } });
    const files = [path.join(h.state, SKILL, "config.json"), path.join(h.state, "accounts.json")].map((f) => (fs.existsSync(f) ? plain(fs.readFileSync(f, "utf8")) : null));
    return { args: args.join(" "), rc: r.rc, out: plain(r.out), err: plain(r.err), files };
  });
}
const seed = ({ write }) => {
  write(".claude-work/.claude.json", { oauthAccount: { accountUuid: "uuid-work" } });
  write(".claude-nologin/.claude.json", {});
  const row = (more) => `${JSON.stringify({ t: T - 60, ...more })}\n`;
  write(".agent-pm-kit/usage-log.jsonl", row({ acct: WORK, used5: 1, reset5: T + 3600, used7: 5, reset: RESET }) + row({ platform: "codex", acct: "codex", used7: 50, reset: RESET }) + row({ platform: "antigravity", group: "Gemini Models", window: "weekly", used_pct: 50, reset_t: RESET }));
  write(`.agent-pm-kit/${SKILL}/config.json`, { "no.such": 1, "route.bar": "fast", _temp: { "worker.wrap_up_pct": { value: 50, until: T - 60 } } });
};

test("config: output, exit code and both files are equal after every command", () => withHome((h) => {
  const [py, mjs] = ["py", "mjs"].map((impl) => transcript(h, impl, "config", CONFIG_CASES, seed));
  py.forEach((want, i) => assert.deepEqual(mjs[i], want));
}));

test("config: a malformed command line exits 2 in both", () => withHome((h) => {
  const [py, mjs] = ["py", "mjs"].map((impl) => transcript(h, impl, "config", USAGE, seed).map((r) => [r.args, r.rc, r.out, r.files]));
  assert.deepEqual(mjs, py);
  assert.ok(py.every(([, rc]) => rc === 2), JSON.stringify(py));
}));

test("schedule: the job files of three OSes and the cron lines are equal", () => withHome((h) => {
  const cases = ["windows", "darwin", "linux", "cron"].flatMap((os) => [["render", "--os", os], ["render", "--os", os, "--job", "weekly", "--prefix", "t-x"]]);
  const [py, mjs] = ["py", "mjs"].map((impl) => transcript(h, impl, "schedule", cases, () => {}));
  py.forEach((want, i) => assert.deepEqual(mjs[i], want));
  assert.ok(py.every((r) => r.rc === 0 && r.out.length > 50));
}));
