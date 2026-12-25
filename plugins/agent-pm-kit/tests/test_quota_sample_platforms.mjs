// SPDX-License-Identifier: MIT
// quota_codex_sample and quota_antigravity_sample against a fake codex / agy: rows, exit codes, output lines, what the CLI receives; and the plan Codex reports, up to quota_status.
// Black-box through tests/tool.mjs on a temp home; tools.json there names the fakes, so the real CLIs are never run. Expected values are written out by hand.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { alive } from "../lib/lockfile.ts";
import { loadMeters } from "../lib/quota/lib.ts";
import { AMBIENT, SOURCE_PLUGIN, lib } from "./harness.mjs";
import { tool } from "./tool.mjs";

const ST = ".agent-pm-kit", H = 3600, NT = process.platform === "win32";
const uvCache = process.env.UV_CACHE_DIR ?? spawnSync("uv", ["cache", "dir"], { encoding: "utf8" }).stdout?.trim(); // the host's cache, not a download into each temp home
const IMPLS = process.env.AGENT_PM_KIT_TEST_ROOT ? ["mjs"] : ["mjs", "py"]; // the Python twin is the checkout's own; the built run needs the bundle only

// One script, both CLIs. FAKE = {mode, reply, record}: record gets the arguments, pid, CODEX_HOME, update switch and every message received.
const FAKE = `
import fs from "node:fs";
const { mode, reply, record } = JSON.parse(process.env.FAKE), args = process.argv.slice(2);
const seen = { args, pid: process.pid, home: process.env.CODEX_HOME, update: process.env.AGY_CLI_DISABLE_AUTO_UPDATE, messages: [] };
const note = () => fs.writeFileSync(record, JSON.stringify(seen)), say = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
note();
if (args[0] !== "app-server") {
  if (mode === "silent") setInterval(() => {}, 1000);
  else { process.stderr.write("someone@example.com\\n"); process.stdout.write(typeof reply === "string" ? reply : JSON.stringify(reply)); process.exitCode = mode === "exit" ? 3 : 0; }
} else {
  let rest = "", ready = false;
  process.stdin.setEncoding("utf8").on("data", (d) => {
    const lines = (rest + d).split("\\n");
    rest = lines.pop();
    for (const m of lines.map((l) => JSON.parse(l))) {
      seen.messages.push(m); note();
      if (m.method === "initialize") say({ id: m.id, result: { userAgent: "fake" } });
      else if (m.method === "initialized") ready = true;
      else if (mode === "exit") { process.stderr.write("boom\\n"); process.exit(3); }
      else if (mode === "silent") setInterval(() => {}, 1000);
      else if (mode === "error" || !ready) say({ id: m.id, error: { code: -32001, message: ready ? "not signed in" : "not initialized" } });
      else {
        if (mode === "noise") { process.stdout.write("not json\\n"); say({ method: "account/rateLimits/updated", params: {} }); say({ id: 99, result: {} }); }
        say({ id: m.id, result: reply });
      }
    }
  });
}
`;

async function withFakes(body) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "quota-sample-"))), p = (...rel) => path.join(home, ...rel), log = p(ST, "usage-log.jsonl"), record = p("record.json");
  const write = (rel, data) => { fs.mkdirSync(path.dirname(p(rel)), { recursive: true }); fs.writeFileSync(p(rel), typeof data === "string" ? data : JSON.stringify(data)); return p(rel); };
  try {
    const script = write("fake.mjs", FAKE), cli = write(NT ? "fake.cmd" : "fake", NT ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    fs.chmodSync(cli, 0o755);
    write(`${ST}/tools.json`, { codex: cli, agy: cli });
    const env = { ...process.env, HOME: home, USERPROFILE: home, ...(uvCache && { UV_CACHE_DIR: uvCache }) };
    for (const k of [...AMBIENT, "CODEX_HOME"]) delete env[k];
    const start = (argv, fake = {}) => new Promise((resolve, reject) => {
      const child = spawn(argv[0], argv.slice(1), { env: { ...env, FAKE: JSON.stringify({ record, mode: "ok", ...fake }) }, cwd: home, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      child.stdout.setEncoding("utf8").on("data", (d) => { out += d; });
      child.stderr.setEncoding("utf8").on("data", (d) => { err += d; });
      child.on("error", reject).on("close", (rc) => resolve({ rc, out, err, lines: out.split(/\r?\n/).filter(Boolean), errors: err.split(/\r?\n/).filter(Boolean) }));
    });
    const call = (name, args, fake, impl) => start([...tool(name, { impl: impl ?? process.env.AGENT_PM_KIT_TEST_IMPL }), ...args], fake);
    /** run() of a sampler with a short bound: the only way to its timeout without waiting the real one out. */
    const bounded = (platform, boundS, fake) => start([process.execPath, "--input-type=module", "-e", `import { run } from ${JSON.stringify(pathToFileURL(lib(`quota/sample-${platform}.ts`)).href)}; process.exitCode = await run(["--write"], { boundS: ${boundS} });`], fake);
    /** JSON a Python snippet prints; argv[1] = the scripts' directory. */
    const python = async (code) => {
      const r = await start(["uv", "run", "--no-project", "--quiet", "--with", "numpy", "python", "-c", code, path.join(SOURCE_PLUGIN, "skills", "delegation-orchestrator", "scripts")]);
      assert.equal(r.rc, 0, r.err);
      return JSON.parse(r.out);
    };
    const rows = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : null);
    return await body({ home, p, log, write, call, bounded, python, rows, seen: () => JSON.parse(fs.readFileSync(record, "utf8")) });
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}
const cases = (suite, all) => describe(suite, { concurrency: Math.max(2, os.availableParallelism() >> 1) }, () => { for (const [title, body] of Object.entries(all)) test(title, () => withFakes(body)); });

/** The row less its times, once they are shown to be the run's own. */
function timeless(row, since) {
  const { t, read_t, banked_at, ...rest } = row, now = Date.now() / 1000;
  assert.ok(Number.isInteger(t) && t >= Math.floor(since) && t <= now, `t ${t}`);
  for (const other of [read_t, banked_at]) if (other !== undefined) assert.equal(other, t);
  return rest;
}

// ---- Codex

const slot = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt });
const R5 = 4_000_000_000, R7 = 4_000_600_000; // resets far ahead
const SNAP = { limitId: "codex", planType: "plus", primary: slot(3, 300, R5), secondary: slot(31, 10080, R7) };
const ROW = { platform: "codex", acct: "codex", used5: 3, reset5: R5, used7: 31, reset: R7 };
const reply = (snap, more = {}) => ({ rateLimits: snap, rateLimitsByLimitId: { codex: snap }, ...more });
const credit = (expiresAt, more = {}) => ({ id: "c", resetType: "codexRateLimits", status: "available", grantedAt: 1, expiresAt, ...more });
const CREDITS = { availableCount: 4, credits: [credit(R5 + 20), credit(R5 + 10), credit(R5 + 30, { status: "redeemed" }), credit(1000), credit(R5 + 40, { resetType: "other" })] };

/** [what, reply, the row it gives without times and plan, plan] */
const CODEX = [
  ["both windows, no credit block", reply(SNAP), ROW, "plus"],
  ["credits: the available, unexpired full resets, sorted", reply(SNAP, { rateLimitResetCredits: CREDITS }), { ...ROW, banked: [R5 + 10, R5 + 20] }, "plus"],
  ["credits: none held", reply(SNAP, { rateLimitResetCredits: { availableCount: 0, credits: null } }), { ...ROW, banked: [] }, "plus"],
  ["credits: held, details left out", reply(SNAP, { rateLimitResetCredits: { availableCount: 1, credits: null } }), ROW, "plus"],
  ["credits: unreadable", reply(SNAP, { rateLimitResetCredits: { availableCount: 2, credits: "x" } }), ROW, "plus"],
  ["windows by duration, not by slot; an over one is null", reply({ ...SNAP, planType: "pro", primary: slot(40, 10080, R7), secondary: slot(12, 300, 1000) }), { ...ROW, used5: null, reset5: null, used7: 40 }, "pro"],
  ["other durations are not recorded; no plan", reply({ limitId: "codex", primary: slot(5, 43200, R5), secondary: slot(6, 10080, R7) }), { ...ROW, used5: null, reset5: null, used7: 6 }, undefined],
  ["another limit beside codex; a plan Codex cannot name", { rateLimits: { limitId: "premium" }, rateLimitsByLimitId: { premium: {}, codex: { ...SNAP, planType: "unknown" } } }, ROW, undefined],
  ["single-bucket view", { rateLimits: SNAP, rateLimitsByLimitId: null }, ROW, "plus"],
];

cases("codex sampler", {
  ...Object.fromEntries(CODEX.map(([what, answer, want, plan]) => [`row: ${what}`, async (h) => {
    for (const impl of IMPLS) {
      const since = Date.now() / 1000, r = await h.call("quota_codex_sample", [], { reply: answer }, impl);
      assert.equal(r.rc, 0, r.err);
      assert.deepEqual(timeless(JSON.parse(r.lines[0]), since), { ...want, ...(impl === "mjs" && plan && { plan }) }, impl); // the Python twin records no plan
      assert.deepEqual([r.lines.slice(1), h.rows()], [["dry-run: nothing written (add --write)"], null]);
    }
  }])),

  "--write appends one row to the default log, or to --log": async (h) => {
    h.write(`${ST}/usage-log.jsonl`, '{"t":1,"used7":2}'); // a torn end: no newline
    for (const [i, impl] of IMPLS.entries()) {
      const r = await h.call("quota_codex_sample", ["--write"], { reply: reply(SNAP) }, impl);
      assert.deepEqual([r.rc, r.lines[1]], [0, `appended 1 row(s) to ${h.log}`], r.err);
      assert.deepEqual([h.rows().length, h.rows().at(-1).used7, fs.existsSync(`${h.log}.lock`)], [i + 2, 31, false]);
    }
    const other = h.p("new", "log.jsonl"), r = await h.call("quota_codex_sample", ["--write", "--log", other], { reply: reply(SNAP) });
    assert.deepEqual([r.rc, fs.readFileSync(other, "utf8").trim()], [0, r.lines[0]]);
  },

  "handshake: initialized before the read, noise skipped, credit details asked for, CODEX_HOME = --root; no other request": async (h) => {
    const r = await h.call("quota_codex_sample", ["--root", h.p("codex-home")], { mode: "noise", reply: reply(SNAP) });
    assert.equal(r.rc, 0, r.err);
    const { args, home, messages } = h.seen();
    assert.deepEqual([args, home, messages.map((m) => m.method)], [["app-server"], h.p("codex-home"), ["initialize", "initialized", "account/rateLimits/read"]]);
    assert.deepEqual(messages[2].params, {});
  },

  "a failed read: exit 1, one stderr line, no row": async (h) => {
    const no = { limitId: "codex", primary: slot(5, 43200, R5) };
    for (const impl of IMPLS) for (const [fake, why] of [[{ mode: "error" }, /not signed in$/], [{ mode: "exit" }, /exited before replying: boom$/], [{ reply: reply(no) }, /no 5h or 7d window$/], [{ reply: { rateLimits: { limitId: "premium" } } }, /no codex limit/]]) {
      const r = await h.call("quota_codex_sample", ["--write"], fake, impl);
      assert.deepEqual([r.rc, r.lines, r.errors.length, h.rows()], [1, [], 1, null], `${impl} ${r.err}`);
      assert.match(r.errors[0], /^codex read failed: /);
      assert.match(r.errors[0], why);
    }
  },

  "a silent app-server: timeout within the bound, its process ended": async (h) => {
    const r = await h.bounded("codex", 3, { mode: "silent" });
    assert.deepEqual([r.rc, r.errors, h.rows()], [1, ["codex read failed: timeout: no reply to request 2 within 3 s"], null]);
    assert.equal(alive(h.seen().pid), false);
  },

  "codex that cannot start: exit 1, one stderr line": async (h) => {
    h.write(`${ST}/tools.json`, { codex: h.write(NT ? "broken.exe" : "broken", "no program") });
    const r = await h.call("quota_codex_sample", ["--write"]);
    assert.deepEqual([r.rc, r.errors.length, h.rows()], [1, 1, null]);
    assert.match(r.errors[0], /^codex read failed: cannot start /);
  },

  "--backfill: one row per change of reading over all rollouts, in time order; needs --log": async (h) => {
    const T = 1_800_000_000, line = (dt, used5, used7, id = "codex") => `${JSON.stringify({ timestamp: new Date((T + dt) * 1000).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: id, primary: { used_percent: used5, window_minutes: 300, resets_at: T + 50 }, secondary: { used_percent: used7, window_minutes: 10080, resets_at: T + 900 } } } })}\n`;
    h.write(".codex/sessions/2027/01/15/rollout-a.jsonl", line(0, 1, 5) + line(20, 1, 5) + line(40, 3, 5) + line(41, 90, 90, "premium"));
    h.write(".codex/archived_sessions/rollout-b.jsonl", line(10, 1, 5) + line(30, 2, 5) + line(60, 3, 6) + "{torn");
    const row = (dt, used5, used7) => ({ t: T + dt, platform: "codex", acct: "codex", read_t: T + dt, used5, reset5: used5 === null ? null : T + 50, used7, reset: T + 900 });
    for (const impl of IMPLS) {
      const log = h.p(`${impl}.jsonl`), r = await h.call("quota_codex_sample", ["--backfill", "--write", "--log", log], {}, impl);
      assert.equal(r.rc, 0, r.err);
      assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)), [row(0, 1, 5), row(30, 2, 5), row(40, 3, 5), row(60, null, 6)], impl); // at 60 the 5 h window is over
      assert.ok(r.lines[0].startsWith("4 rows, 2027-01-15T08:00:00+00:00 .. 2027-01-15T08:01:00+00:00; first: {"), r.lines[0]);
      assert.equal((await h.call("quota_codex_sample", ["--backfill"], {}, impl)).rc, 2);
      const none = await h.call("quota_codex_sample", ["--backfill", "--log", log, "--root", h.p("none")], {}, impl);
      assert.deepEqual([none.rc, none.errors], [1, [`no codex readings under ${h.p("none")}`]]);
    }
  },

  "the reported plan: a change shows in quota_status, accounts.json wins, Python reads the same key": async (h) => {
    const plan = async (planType) => {
      assert.equal((await h.call("quota_codex_sample", ["--write"], { reply: reply({ ...SNAP, planType }) }, "mjs")).rc, 0);
      const r = await h.call("quota_status", ["--platform", "codex", "--json"]);
      assert.equal(r.rc, 0, r.err);
      return JSON.parse(r.out).map((a) => [a.acct, a.plan]);
    };
    assert.deepEqual(await plan("plus"), [["codex", "codex-plus"]]);
    assert.deepEqual(await plan("pro"), [["codex", "codex-pro"]]); // not "pro": Claude has a plan of that name
    const python = () => h.python("import json, sys\nsys.path.insert(0, sys.argv[1])\nimport quota_lib as q\npol = q.policies()\nprint(json.dumps([q.detected_plans(), q.plan_of(pol, 'codex'), q.plan_key(pol, 'codex'), [r['used7'] for r in q.load_samples(0, platform='codex')]]))\n");
    assert.deepEqual(await python(), [{ codex: "pro" }, "pro", "codex-pro", [31, 31]]);
    h.write(`${ST}/accounts.json`, { accounts: { codex: { plan: "Team" } } });
    assert.deepEqual(await plan("plus"), [["codex", "codex-team"]]);
    assert.deepEqual((await python()).slice(1, 3), ["team", "codex-team"]);
  },

  "--help and a wrong option": async (h) => {
    for (const [name, purpose] of [["quota_codex_sample", "Appends one Codex quota reading to the usage log as a codex row."], ["quota_antigravity_sample", "Appends Antigravity quota readings to the usage log, one row per bucket."]]) {
      const help = await h.call(name, ["--help"], {}, "mjs"), wrong = await h.call(name, ["--nope"], {}, "mjs");
      assert.ok(help.rc === 0 && help.lines.includes(purpose) && help.lines.includes("Default: dry-run"), help.out);
      assert.deepEqual([wrong.rc, wrong.out], [2, ""]);
    }
  },
});

// ---- Antigravity

const bucket = (window, remaining_fraction, reset_time) => ({ id: "x", window, remaining_fraction, reset_time });
const UNSET = "1970-01-01T00:00:00Z";
/** agy 1.5.16's reply, descriptions cut. */
const USAGE = () => ({ conversation_id: "", status: "SUCCESS", num_turns: 0, command: { name: "usage", data: { groups: [
  { name: "Gemini Models", buckets: [bucket("weekly", 0.986, "2026-12-08T16:42:13Z"), bucket("5h", 0.976, "2026-12-01T21:42:13Z")] },
  { name: "Claude and GPT models", buckets: [bucket("weekly", 1, UNSET), bucket("5h", 1)] }] } } });
const reading = (group, window, used_pct, reset_t) => ({ platform: "antigravity", group, window, used_pct, reset_t });
const ROWS = [reading("Gemini Models", "weekly", 1.4, 1796748133), reading("Gemini Models", "5h", 2.4, 1796161333), reading("Claude and GPT models", "weekly", 0, null), reading("Claude and GPT models", "5h", 0, null)]; // 1796748133 = 2026-01-01 (1767225600) + 341 d + 60133 s

cases("antigravity sampler", {
  "one row per bucket; what agy receives; dry run and --write": async (h) => {
    for (const [i, impl] of IMPLS.entries()) {
      const since = Date.now() / 1000, dry = await h.call("quota_antigravity_sample", [], { reply: USAGE() }, impl);
      assert.deepEqual([dry.rc, dry.lines.at(-1), h.rows()?.length ?? 0], [0, "dry-run: nothing written (add --write)", 4 * i], dry.err);
      const r = await h.call("quota_antigravity_sample", ["--write"], { reply: USAGE() }, impl);
      assert.deepEqual([r.rc, r.lines.at(-1), r.err], [0, `appended 4 row(s) to ${h.log}`, ""]);
      assert.deepEqual(h.rows().slice(-4).map((row) => timeless(row, since)), ROWS, impl);
      const { args, update } = h.seen();
      assert.deepEqual([args, update], [["-p", "/usage", "--output-format", "json", "--print-timeout", "30s", "--log-file", h.p(ST, "cache", "antigravity", "agy-cli.log")], "true"], impl);
    }
    assert.deepEqual(loadMeters(0, "antigravity", h.log).slice(0, 2).map((m) => [m.acct, m.used5, m.used7]), [["Gemini Models", 2.4, 1.4], ["Claude and GPT models", 0, 0]]);
  },

  "anything but the known shape: exit 1, one stderr line without agy's own, no row": async (h) => {
    const changed = (change) => { const doc = USAGE(); change(doc, doc.command.data.groups[0].buckets); return { reply: doc }; };
    const bad = [
      { mode: "exit", reply: USAGE() }, { reply: "Usage: ..." }, { reply: "[]" }, changed((d) => { d.status = "ERROR"; }), changed((d) => { delete d.command; }), changed((d) => { d.command.data.groups = []; }), changed((_, b) => { b[0].window = "daily"; }),
      changed((_, b) => { b[0].remaining_fraction = 1.2; }), changed((_, b) => { delete b[0].remaining_fraction; }), changed((_, b) => { b.push(b[0]); }), changed((_, b) => { b[0].reset_time = "soon"; }), changed((d) => { d.command.data.groups[0].name = ""; }),
    ];
    for (const impl of IMPLS) await Promise.all(bad.map(async (fake, i) => {
      const r = await h.call("quota_antigravity_sample", ["--write"], fake, impl);
      assert.deepEqual([r.rc, r.lines, r.errors.length, h.rows()], [1, [], 1, null], `${impl} case ${i}: ${r.err}`);
      assert.match(r.err, /^error: (?!.*example\.com)/);
    }));
  },

  "a silent agy: timeout within the bound, its process ended": async (h) => {
    const r = await h.bounded("antigravity", 3, { mode: "silent" });
    assert.deepEqual([r.rc, r.errors, h.rows()], [1, ["error: agy did not finish within 3 s"], null]);
    assert.equal(alive(h.seen().pid), false);
  },
});
