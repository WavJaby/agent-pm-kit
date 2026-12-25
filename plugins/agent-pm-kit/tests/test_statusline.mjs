// SPDX-License-Identifier: MIT
// lib/statusline.mjs against recorded expected output (fixtures/statusline/cases.json).
// Clock pinned per case; local time = Asia/Taipei, the recording host's zone (Node applies TZ at runtime, Windows included).
process.env.TZ = "Asia/Taipei";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { NAME } from "../lib/paths.ts";
import { ancestorArgs, elapsedText, render, roundHalfEven, tokens } from "../lib/statusline-core.ts";
import { loadCases, makeWorkspace, SHARED_USAGE } from "./fixtures/statusline/workspace.mjs";
import { PLUGIN } from "./harness.mjs";

const CYAN = "\u001b[38;2;86;182;194m";
const SKIP_MARK = "⚡  ";
const OWNED = ["five_hour", "seven_day", "written_at", "session_id", "source"];
const cases = loadCases();
const caseNamed = (n) => cases.find((c) => c.name === n);
const owned = (u) => (u == null ? null : Object.fromEntries(OWNED.map((k) => [k, u[k] ?? null])));
// Fixed git result per case (= what workspace.mjs builds): render() then spawns no git, so no subprocess timeout under load.
const gitOf = (c) => () => (c.cwd_kind === "repo" ? { branch: c.branch, dirty: c.dirty ? "*" : "" } : { branch: "", dirty: "" });
const readJsonOrNull = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null);

function withHome(fn) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "statusline-home-")));
  try {
    return fn(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// State root as bootstrap.mjs leaves it: launch.mjs copy + root pointer (absent when pointer = false).
function stateRoot(home, pointer = true) {
  const state = path.join(home, `.${NAME}`);
  fs.mkdirSync(state, { recursive: true });
  fs.copyFileSync(path.join(PLUGIN, "lib", "launch.mjs"), path.join(state, "launch.mjs"));
  if (pointer) fs.writeFileSync(path.join(state, "root"), PLUGIN);
  return state;
}

// Redirected home (HOME for POSIX, USERPROFILE for os.homedir on Windows); CLAUDE_CONFIG_DIR only when given.
const envFor = (home, extra = {}) => {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...extra };
  if (!("CLAUDE_CONFIG_DIR" in extra)) delete env.CLAUDE_CONFIG_DIR;
  return env;
};

for (const c of cases) {
  test(`statusline parity: ${c.name}`, () => {
    const ws = makeWorkspace(c);
    try {
      const { out, usage } = render({ raw: ws.stdin, dir: ws.dir, now: c.now, fallbackCwd: ws.cwd, ancestors: () => [], git: gitOf(c) });
      assert.equal(out, c.expected.output);
      const after = usage ?? readJsonOrNull(path.join(ws.dir, "usage-now.json"));
      assert.deepEqual(owned(after), owned(c.expected.usage_now));
    } finally {
      ws.cleanup();
    }
  });
}

test("stdin write keeps scoped/scoped_weekly of usage-now.json", () => {
  const c = caseNamed("full-stdin");
  const ws = makeWorkspace({ ...c, usage_now: "shared" });
  try {
    const { usage } = render({ raw: ws.stdin, dir: ws.dir, now: c.now, fallbackCwd: ws.cwd, ancestors: () => [], git: gitOf(c) });
    const shared = JSON.parse(fs.readFileSync(SHARED_USAGE, "utf8"));
    assert.deepEqual(usage.scoped, shared.scoped);
    assert.deepEqual(usage.scoped_weekly, shared.scoped_weekly);
  } finally {
    ws.cleanup();
  }
});

test("stdin write keeps the bank keys of usage-now.json", () => {
  const c = caseNamed("full-stdin");
  const ws = makeWorkspace({ ...c, usage_now: "shared" });
  try {
    const file = path.join(ws.dir, "usage-now.json");
    const bank = { banked: [1800600000, 1800700000], banked_at: 1799999000, bank_tried_at: 1799999500 };
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...bank }));
    const { usage } = render({ raw: ws.stdin, dir: ws.dir, now: c.now, fallbackCwd: ws.cwd, ancestors: () => [], git: gitOf(c) });
    for (const [k, v] of Object.entries(bank)) assert.deepEqual(usage[k], v);
  } finally {
    ws.cleanup();
  }
});

test("tokens: k.25 / k.75 exact ties go half-even, the rest one decimal", () => {
  const expected = [
    [999, "999"],
    [1000, "1.0k"],
    [1250, "1.2k"],
    [1750, "1.8k"],
    [2250, "2.2k"],
    [2750, "2.8k"],
    [3999, "4.0k"],
    [154250, "154.2k"],
    [200000, "200.0k"],
  ];
  for (const [n, s] of expected) assert.equal(tokens(n), s, `tokens(${n})`);
});

test("roundHalfEven: exact .5 to the even neighbour (PowerShell [math]::Round ToEven)", () => {
  for (const [x, r] of [
    [12.5, 12],
    [13.5, 14],
    [0.5, 0],
    [1.4999, 1],
    [2.5000001, 3],
    [-2.5, -2],
  ])
    assert.equal(roundHalfEven(x), r, String(x));
});

test("elapsedText: s / m / h m, negatives kept as printed", () => {
  for (const [s, t] of [
    [-5, "-5s"],
    [59, "59s"],
    [60, "1m"],
    [3599, "59m"],
    [3600, "1h0m"],
    [7300, "2h1m"],
  ])
    assert.equal(elapsedText(s), t, String(s));
});

test("ancestorArgs: nearest first, stops at init, capped on a loop, junk lines ignored", () => {
  const ps = ["    1     0 /sbin/launchd", "  100     1 claude --dangerously-skip-permissions", "  200   100 /bin/sh -c node launch.mjs statusline", "  300   200 node /state/launch.mjs statusline", "  500   500 loop", "garbage line"].join("\n");
  assert.deepEqual(ancestorArgs(ps, 300), ["node /state/launch.mjs statusline", "/bin/sh -c node launch.mjs statusline", "claude --dangerously-skip-permissions"]);
  assert.equal(ancestorArgs(ps, 500).length, 8);
  assert.deepEqual(ancestorArgs(ps, 999), []);
});

test("⚡ marker before the directory when an ancestor has --dangerously-skip-permissions", () => {
  const c = caseNamed("dirty-no-rates");
  const ws = makeWorkspace(c);
  try {
    const on = render({ raw: ws.stdin, dir: ws.dir, now: c.now, fallbackCwd: ws.cwd, ancestors: () => ["claude --dangerously-skip-permissions"], git: gitOf(c) }).out;
    const off = render({ raw: ws.stdin, dir: ws.dir, now: c.now, fallbackCwd: ws.cwd, ancestors: () => ["claude"], git: gitOf(c) }).out;
    assert.equal(on.replace(SKIP_MARK, ""), c.expected.output);
    assert.ok(on.includes(`${SKIP_MARK}${CYAN}proj-x`), "marker sits before the cyan leaf");
    assert.equal(off, c.expected.output);
  } finally {
    ws.cleanup();
  }
});

test("launch.mjs statusline runs the port through a state root (real clock; time-stable case)", () => {
  const c = caseNamed("dirty-no-rates");
  const ws = makeWorkspace(c);
  try {
    withHome((home) => {
      const state = stateRoot(home);
      const r = spawnSync(process.execPath, [path.join(state, "launch.mjs"), "statusline"], { input: ws.stdin, env: envFor(home, { CLAUDE_CONFIG_DIR: ws.dir }), encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.replace(SKIP_MARK, ""), c.expected.output); // a bypass-permissions test run would show the marker
    });
  } finally {
    ws.cleanup();
  }
});

test("launch.mjs statusline with no root pointer prints the model name only", () => {
  withHome((home) => {
    const state = stateRoot(home, false);
    const r = spawnSync(process.execPath, [path.join(state, "launch.mjs"), "statusline"], { input: '{"model":{"display_name":"Opus"}}', env: envFor(home), encoding: "utf8" });
    assert.equal(r.stdout, "Opus\n");
  });
});

test("statusline.mjs writes usage-now.json from stdin rate_limits (real clock, owned keys)", () => {
  const c = caseNamed("full-stdin");
  const ws = makeWorkspace(c);
  try {
    withHome((home) => {
      const r = spawnSync(process.execPath, [path.join(PLUGIN, "lib", "statusline.mjs")], { input: ws.stdin, env: envFor(home, { CLAUDE_CONFIG_DIR: ws.dir }), encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      const u = JSON.parse(fs.readFileSync(path.join(ws.dir, "usage-now.json"), "utf8"));
      assert.equal(u.source, "statusline");
      assert.equal(u.session_id, c.stdin.session_id);
      assert.ok(Math.abs(u.written_at - Math.floor(Date.now() / 1000)) < 60);
      assert.deepEqual(u.five_hour, { used_percentage: 42.5, resets_at: 1800010000, written_at: u.written_at });
      assert.deepEqual(u.seven_day, { used_percentage: 87, resets_at: 1800500000, written_at: u.written_at });
    });
  } finally {
    ws.cleanup();
  }
});

test("settings/snippets.json statusLine: launcher command, runs under POSIX sh", { skip: process.platform === "win32" ? "POSIX sh; Git Bash checked by hand" : false }, () => {
  const snippets = JSON.parse(fs.readFileSync(path.join(PLUGIN, "settings", "snippets.json"), "utf8"));
  const { command, type } = snippets.statusLine;
  assert.equal(type, "command");
  assert.equal(command, 'node "$HOME/.agent-pm-kit/launch.mjs" statusline');
  const c = caseNamed("dirty-no-rates");
  const ws = makeWorkspace(c);
  try {
    withHome((home) => {
      stateRoot(home);
      const r = spawnSync("/bin/sh", ["-c", command], { input: ws.stdin, env: envFor(home, { CLAUDE_CONFIG_DIR: ws.dir }), encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.replace(SKIP_MARK, ""), c.expected.output);
    });
  } finally {
    ws.cleanup();
  }
});
