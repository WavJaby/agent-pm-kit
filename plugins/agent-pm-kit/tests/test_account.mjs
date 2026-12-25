import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { tierOf } from "../lib/account-core.ts";
import { NAME } from "../lib/paths.ts";
import { PLUGIN } from "./harness.mjs";

const CLI = path.join(PLUGIN, "lib", "account.mjs");
const KEY = "7bc0261905eb"; // sha256("uuid-default")[:12], from an independent implementation (hashlib)
const login = { oauthAccount: { accountUuid: "uuid-default" } };

function withHome(fn) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "acct-")));
  const write = (rel, obj) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), typeof obj === "string" ? obj : JSON.stringify(obj));
  };
  const run = (cmd, configDir) => {
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.CLAUDE_CONFIG_DIR;
    if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
    return JSON.parse(execFileSync(process.execPath, [CLI, cmd], { env, encoding: "utf8" }));
  };
  try {
    fn({ home, write, run });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("default dir: state file sits beside it, BOM accepted", () =>
  withHome(({ home, write, run }) => {
    write(".claude.json", "﻿" + JSON.stringify(login));
    assert.deepEqual(run("current"), { dir: path.join(home, ".claude"), cfg: ".claude", name: "default", isDefault: true, stateFile: path.join(home, ".claude.json"), acct: KEY, tier: null });
  }));

test("CLAUDE_CONFIG_DIR: state file inside, '~' not expanded", () =>
  withHome(({ home, write, run }) => {
    write("c/.claude.json", login);
    const dir = path.join(home, "c");
    assert.deepEqual(run("current", dir), { dir, cfg: "c", name: "c", isDefault: false, stateFile: path.join(dir, ".claude.json"), acct: KEY, tier: null });
    assert.equal(run("current", "~/c").dir, path.join(process.cwd(), "~", "c"));
  }));

test("no login or broken state file: acct null", () =>
  withHome(({ write, run }) => {
    assert.equal(run("current").acct, null);
    write(".claude.json", "{");
    assert.equal(run("current").acct, null);
  }));

test("candidates: default first, siblings without credentials, listed dirs; files, duplicates, absent dropped", () =>
  withHome(({ home, write, run }) => {
    for (const d of [".claude", ".claude-b", ".claude-a", "extra", ".claude-mem"]) fs.mkdirSync(path.join(home, d));
    for (const d of [".claude-a", ".claude-b"]) write(`${d}/.claude.json`, {}); // first CLI start writes it, login or not
    write(".claude-mem/settings.json", {}); // shaped like claude-mem's data dir: its own settings.json + .env, no .claude.json -> not an account (#2)
    write(".claude-mem/.env", "X=1\n");
    write(".claude-file", "x");
    fs.symlinkSync(path.join(home, ".claude-a"), path.join(home, ".claude-z"), "junction");
    write(`.${NAME}/accounts.json`, { dirs: [path.join(home, "extra"), path.join(home, ".claude"), path.join(home, "absent")] });
    assert.deepEqual(
      run("candidates").map((c) => [c.cfg, c.isDefault]),
      [
        [".claude", true],
        [".claude-a", false],
        [".claude-b", false],
        ["extra", false],
      ],
    );
  }));

test("tier: organizationType + rate-limit multiplier as the CLI records them; anything else null", () =>
  withHome(({ write, run }) => {
    // field values seen in real CLI state files: max 5x and pro
    write(".claude.json", { oauthAccount: { accountUuid: "u", organizationType: "claude_max", organizationRateLimitTier: "default_claude_max_5x" } });
    assert.equal(run("current").tier, "max 5x");
    assert.equal(tierOf({ organizationType: "claude_pro", organizationRateLimitTier: "default_claude_ai" }), "pro");
    assert.equal(tierOf({ organizationType: "claude_max", organizationRateLimitTier: "default_claude_max_20x" }), "max 20x");
    assert.equal(tierOf({ organizationType: "claude_max" }), "max");
    for (const oa of [null, {}, { organizationType: "" }, { organizationType: "api" }, { organizationType: "claude_<b>" }, { organizationType: 3 }]) assert.equal(tierOf(oa), null, JSON.stringify(oa));
  }));
