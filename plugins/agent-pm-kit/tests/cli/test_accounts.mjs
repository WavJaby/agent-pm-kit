// SPDX-License-Identifier: MIT
// accounts: list, run --dry-run, run through a fake claude, name errors, usage. Black-box through tests/tool.mjs on a temp home.
// Expected values are literals from the documented behaviour (--help, the module docstring); account keys are sha256(uuid)[:12], computed here.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const NT = process.platform === "win32";
const FAKE_RC = 7; // no exit code of accounts itself (0, 1, 2)
const key = (uuid) => createHash("sha256").update(uuid).digest("hex").slice(0, 12);
const login = (uuid) => ({ oauthAccount: { accountUuid: uuid } });
const slash = (p) => p?.replaceAll("\\", "/"); // either separator is a valid Windows path

/** Temp home with accounts default, work (a sibling dir) and alt (listed in accounts.json), and a fake claude behind a shim (.cmd / sh), as an npm install has. */
const withAccounts = (fn) =>
  withHome((h) => {
    const dirs = { default: path.join(h.home, ".claude"), work: path.join(h.home, ".claude-work"), alt: path.join(h.home, "alt") };
    for (const d of Object.values(dirs)) fs.mkdirSync(d);
    h.write(".claude.json", login("uuid-default"));
    h.write(".claude-work/.claude.json", login("uuid-work"));
    h.write("alt/.claude.json", login("uuid-alt"));
    const calls = path.join(h.home, "calls.json");
    const fake = h.write(
      "fake_claude.mjs",
      `import fs from "node:fs";
fs.writeFileSync(process.env.ACCT_OUT, JSON.stringify({ cfg: process.env.CLAUDE_CONFIG_DIR ?? null, argv: process.argv.slice(2) }));
process.exit(${FAKE_RC});
`,
    );
    const shim = h.write(NT ? "claude.cmd" : "claude", NT ? `@"${process.execPath}" "${fake}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
    fs.chmodSync(shim, 0o755);
    h.write(".agent-pm-kit/accounts.json", { dirs: [dirs.alt] });
    h.write(".agent-pm-kit/tools.json", { claude: shim });
    const run = (args, extraEnv = {}) => {
      const [cmd, ...pre] = tool("accounts");
      const r = h.exec(cmd, [...pre, ...args], { extraEnv: { ACCT_OUT: calls, ...extraEnv } });
      return { ...r, out: r.out.replace(/\r\n/g, "\n") };
    };
    const called = () => (fs.existsSync(calls) ? JSON.parse(fs.readFileSync(calls, "utf8")) : null);
    return fn({ ...h, dirs, shim, run, called });
  });

test("list: name, account key and dir; the default first, then ~/.claude-* dirs, then accounts.json dirs", () =>
  withAccounts(({ dirs, run }) => {
    const r = run(["list"]);
    assert.equal(r.rc, 0, r.err);
    assert.equal(slash(r.out), [`default      ${key("uuid-default")} ${slash(dirs.default)}`, `work         ${key("uuid-work")} ${slash(dirs.work)}`, `alt          ${key("uuid-alt")} ${slash(dirs.alt)}`, ""].join("\n"));
  }));

test("list: a ~/.claude-* dir counts only with its .claude.json; without a login the key is -", () =>
  withAccounts(({ dirs, run, write, home }) => {
    fs.mkdirSync(path.join(home, ".claude-mem")); // another tool's data dir
    write(".claude-work/.claude.json", {});
    const r = run(["list"]);
    assert.equal(r.rc, 0, r.err);
    assert.deepEqual(
      r.out
        .trimEnd()
        .split("\n")
        .map((l) => l.split(/\s+/).slice(0, 2)),
      [
        ["default", key("uuid-default")],
        ["work", "-"],
        ["alt", key("uuid-alt")],
      ],
    );
    assert.ok(slash(r.out).includes(`work         -            ${slash(dirs.work)}\n`), r.out);
  }));

test("list: no config dir -> exit 1 and the reason", () =>
  withHome((h) => {
    const [cmd, ...pre] = tool("accounts");
    const r = h.exec(cmd, [...pre, "list"]);
    assert.deepEqual([r.rc, r.out], [1, ""]);
    assert.match(r.err, /no config dir found/);
  }));

test("run --dry-run: prints the env change and argv, starts nothing", () =>
  withAccounts(({ dirs, shim, run, called }) => {
    const work = run(["run", "work", "--dry-run"]);
    assert.equal(work.rc, 0, work.err);
    const j = JSON.parse(work.out);
    assert.deepEqual({ ...j, env: { CLAUDE_CONFIG_DIR: slash(j.env.CLAUDE_CONFIG_DIR) } }, { name: "work", env: { CLAUDE_CONFIG_DIR: slash(dirs.work) }, argv: [shim] });
    const def = run(["run", "default", "--dry-run", "--", "-p", "hi"]);
    assert.equal(def.rc, 0, def.err);
    assert.deepEqual(JSON.parse(def.out), { name: "default", env: { CLAUDE_CONFIG_DIR: null }, argv: [shim, "-p", "hi"] }); // null = removed
    assert.equal(called(), null);
  }));

test("run default: claude starts without CLAUDE_CONFIG_DIR, gets ARGS, its exit code is returned", () =>
  withAccounts(({ run, called }) => {
    const r = run(["run", "default", "--", "a", "b"], { CLAUDE_CONFIG_DIR: "/bogus" });
    assert.equal(r.rc, FAKE_RC, r.err);
    assert.deepEqual(called(), { cfg: null, argv: ["a", "b"] });
  }));

test("run NAME: claude starts with CLAUDE_CONFIG_DIR = the account's dir; its options pass through after --", () =>
  withAccounts(({ dirs, run, called }) => {
    const r = run(["run", "work", "--", "--resume"], { CLAUDE_CONFIG_DIR: "/bogus" });
    assert.equal(r.rc, FAKE_RC, r.err);
    const c = called();
    assert.deepEqual([slash(c.cfg), c.argv], [slash(dirs.work), ["--resume"]]);
  }));

test("unknown NAME: exit 2, the known names listed, nothing started", () =>
  withAccounts(({ run, called }) => {
    const r = run(["run", "nosuch"]);
    assert.equal(r.rc, 2);
    assert.match(r.err, /no account named 'nosuch'; known: default, work, alt/);
    assert.equal(called(), null);
  }));

test("ambiguous NAME: exit 2, both dirs listed, nothing started", () =>
  withAccounts(({ dirs, home, run, called, write }) => {
    write(".claude-default/.claude.json", login("uuid-dd"));
    const r = run(["run", "default"]);
    assert.equal(r.rc, 2);
    assert.match(r.err, /'default' names 2 dirs/);
    assert.ok(slash(r.err).includes(`${slash(dirs.default)}, ${slash(path.join(home, ".claude-default"))}`), r.err);
    assert.equal(called(), null);
  }));

test("usage: --help exits 0; no command, a missing NAME and an unknown command exit 2", () =>
  withHome((h) => {
    const [cmd, ...pre] = tool("accounts");
    const rc = (...args) => h.exec(cmd, [...pre, ...args]).rc;
    assert.deepEqual([rc("--help"), rc(), rc("run"), rc("bogus")], [0, 2, 2, 2]);
  }));
