// SPDX-License-Identifier: MIT
// config-links: hard links and junctions between a primary and a mirror config dir; auto-repair, the Stop block once per breakage, relink's refusals.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { hook, startPayload, stopPayload, withHome, SID } from "./harness.mjs";
import { check } from "../lib/config-links.ts";

const sameFile = (a, b) => {
  const x = fs.statSync(a, { bigint: true }),
    y = fs.statSync(b, { bigint: true });
  return x.dev === y.dev && x.ino === y.ino;
};
const rmLink = (p) => {
  try {
    fs.unlinkSync(p);
  } catch {
    fs.rmdirSync(p);
  }
};
const stateJson = (state) => JSON.parse(fs.readFileSync(path.join(state, "config-links.state"), "utf8"));

// The manager's shape: primary dir with the files; mirror dir shares the files by hard link and hooks/ by junction.
function linked(home, write) {
  write(".claude/CLAUDE.md", "rules v1\n");
  write(".claude/settings.json", '{"a":1}\n');
  write(".claude/hooks/x.mjs", "// hook\n");
  fs.mkdirSync(path.join(home, ".claude-b"), { recursive: true });
  fs.linkSync(path.join(home, ".claude", "CLAUDE.md"), path.join(home, ".claude-b", "CLAUDE.md"));
  fs.linkSync(path.join(home, ".claude", "settings.json"), path.join(home, ".claude-b", "settings.json"));
  fs.symlinkSync(path.join(home, ".claude", "hooks"), path.join(home, ".claude-b", "hooks"), "junction");
  write(".agent-pm-kit/config-links.json", { primary: path.join(home, ".claude"), mirrors: [path.join(home, ".claude-b")], hardlinks: ["CLAUDE.md", "settings.json"], junctions: ["hooks"] });
}

test("config-links: no manifest -> silent, nothing written", () =>
  withHome(({ home, state, run }) => {
    const r = run(hook("config-links.mjs"), ["stop"], { input: stopPayload(home) });
    assert.deepEqual([r.rc, r.out, r.err], [0, "", ""]);
    assert.equal(fs.existsSync(path.join(state, "config-links.state")), false);
  }));

test("config-links: intact links -> silent; the check stores each shared file's hash as the good state", () =>
  withHome(({ home, state, run, write }) => {
    linked(home, write);
    const r = run(hook("config-links.mjs"), ["session-start"], { input: startPayload(home) });
    assert.deepEqual([r.rc, r.out], [0, ""]);
    assert.deepEqual(Object.keys(stateJson(state).good).sort(), [path.join(home, ".claude-b", "CLAUDE.md"), path.join(home, ".claude-b", "settings.json")].sort());
  }));

test("config-links: a mirror edit after a good check wins, the hard link is re-made, and nothing is reported", () =>
  withHome(({ home, state, run, write }) => {
    linked(home, write);
    run(hook("config-links.mjs"), ["session-start"], { input: startPayload(home) });
    const a = path.join(home, ".claude", "settings.json"),
      b = path.join(home, ".claude-b", "settings.json");
    fs.rmSync(b); // write-temp-then-rename editor: the mirror gets a private copy
    fs.writeFileSync(b, '{"a":2}\n');
    const r = run(hook("config-links.mjs"), ["session-start"], { input: startPayload(home) });
    assert.deepEqual([r.rc, r.out], [0, ""]);
    assert.equal(fs.readFileSync(a, "utf8"), '{"a":2}\n');
    assert.equal(sameFile(a, b), true);
    assert.deepEqual(
      fs.readdirSync(path.join(home, ".claude-b")).filter((n) => n.includes(".tmp-")),
      [],
    ); // the temp name is renamed away
    assert.match(stateJson(state).repaired.at(-1), /settings\.json re-linked \(mirror edit kept\)$/);
  }));

test("config-links: both sides changed -> the PM gets one Stop block per breakage; repeats, stop_hook_active and Workers stay silent", () =>
  withHome(({ home, run, write }) => {
    linked(home, write);
    run(hook("config-links.mjs"), ["session-start"], { input: startPayload(home) });
    const a = path.join(home, ".claude", "settings.json"),
      b = path.join(home, ".claude-b", "settings.json");
    fs.rmSync(b);
    fs.writeFileSync(b, '{"b":1}\n');
    fs.writeFileSync(a, '{"a":9}\n');
    const stop = (extra = {}, agent = {}) => run(hook("config-links.mjs"), ["stop"], { input: { ...stopPayload(home), ...extra, ...agent } });
    const first = JSON.parse(stop().out);
    assert.equal(first.decision, "block");
    assert.match(first.reason, /hard link broken: .*settings\.json is no longer the same file as/);
    assert.equal(stop().out, "");
    assert.equal(stop({ stop_hook_active: true }).out, "");
    assert.equal(stop({}, { agent_id: "a1" }).out, "");
    const ss = run(hook("config-links.mjs"), ["session-start"], { input: startPayload(home) });
    assert.match(JSON.parse(ss.out).hookSpecificOutput.additionalContext, /found 1 problem\(s\)/);
  }));

test("config-links relink: makes a missing hard link and a missing junction, prints each fix, and a second run has nothing to do", () =>
  withHome(({ home, run, write }) => {
    linked(home, write);
    fs.rmSync(path.join(home, ".claude-b", "settings.json"));
    rmLink(path.join(home, ".claude-b", "hooks"));
    const r = run(hook("config-links.mjs"), ["relink"], { platform: null });
    assert.equal(r.rc, 0, r.err);
    assert.equal(sameFile(path.join(home, ".claude", "settings.json"), path.join(home, ".claude-b", "settings.json")), true);
    assert.equal(fs.realpathSync(path.join(home, ".claude-b", "hooks")), fs.realpathSync(path.join(home, ".claude", "hooks")));
    assert.match(r.out, /fixed: .*settings\.json linked/);
    assert.match(r.out, /fixed: .*hooks junction made/);
    assert.equal(run(hook("config-links.mjs"), ["relink"], { platform: null }).rc, 0);
  }));

test("config-links relink: refuses different contents and a real directory in the junction's place; exit 1, nothing touched", () =>
  withHome(({ home, run, write }) => {
    linked(home, write);
    const b = path.join(home, ".claude-b", "settings.json");
    fs.rmSync(b);
    fs.writeFileSync(b, '{"b":2}\n');
    rmLink(path.join(home, ".claude-b", "hooks"));
    write(".claude-b/hooks/own.mjs", "own\n");
    const r = run(hook("config-links.mjs"), ["relink"], { platform: null });
    assert.equal(r.rc, 1);
    assert.match(r.err, /not fixed: .*settings\.json is no longer the same file as/);
    assert.match(r.err, /not fixed: .*hooks is a real directory/);
    assert.equal(fs.readFileSync(b, "utf8"), '{"b":2}\n');
    assert.equal(fs.existsSync(path.join(home, ".claude-b", "hooks", "own.mjs")), true);
  }));

test("config-links relink: a junction pointing elsewhere is replaced; the other directory keeps its files", () =>
  withHome(({ home, run, write }) => {
    linked(home, write);
    rmLink(path.join(home, ".claude-b", "hooks"));
    write(".other/own.mjs", "own\n");
    fs.symlinkSync(path.join(home, ".other"), path.join(home, ".claude-b", "hooks"), "junction");
    const r = run(hook("config-links.mjs"), ["relink"], { platform: null });
    assert.equal(r.rc, 0, r.err);
    assert.equal(fs.realpathSync(path.join(home, ".claude-b", "hooks")), fs.realpathSync(path.join(home, ".claude", "hooks")));
    assert.equal(fs.readFileSync(path.join(home, ".other", "own.mjs"), "utf8"), "own\n");
    assert.match(r.out, /fixed: .*hooks junction made/);
  }));

test("config-links: a hard-link repair whose temp link cannot be made fails in place: old file kept, problem reported, nothing thrown", () =>
  withHome(({ home, write }) => {
    linked(home, write);
    const b = path.join(home, ".claude-b", "settings.json");
    fs.rmSync(b);
    fs.writeFileSync(b, '{"a":1}\n'); // same bytes as the primary, another file id: the repair path
    fs.mkdirSync(`${b}.tmp-${process.pid}`); // check() runs in this process, so the temp name is known; a directory there makes linkSync fail
    const m = { primary: path.join(home, ".claude"), mirrors: [path.join(home, ".claude-b")], hardlinks: ["CLAUDE.md", "settings.json"], junctions: ["hooks"] };
    const { problems, repaired } = check(m, { good: {}, reported: "", repaired: [] });
    assert.match(problems.join("\n"), /settings\.json: EEXIST/);
    assert.deepEqual(repaired, []);
    assert.equal(fs.readFileSync(b, "utf8"), '{"a":1}\n');
    assert.equal(sameFile(path.join(home, ".claude", "settings.json"), b), false);
  }));
