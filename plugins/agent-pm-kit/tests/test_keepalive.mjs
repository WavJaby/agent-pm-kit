// SPDX-License-Identifier: MIT
// lib/keepalive.mjs against a fake t3 CLI (a .cmd shim on Windows, as T3 ships it), HOME/USERPROFILE redirected to a temp home.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const KA = fileURLToPath(new URL("../lib/keepalive.mjs", import.meta.url));
const SID = "0e69b4ff-1111-4222-8333-444455556666";
const THREAD = "thread:delegated-task:command%3Amcp%3Aabc"; // T3 ids are URL-encoded: `%` must reach t3 unexpanded
const IDLE = 3600 - 240 - 300; // TTL - poll - margin
const now = () => Math.floor(Date.now() / 1000);
// Header text written out, not imported from lib/sticky.ts: a changed header must fail here.
const WAKE = /^\[hook:keepalive -> PM; not from the Manager\] \[keepalive\] automated idle wake \((\d+) s since the last turn end\)\. Check running workers\/jobs; re-arm or disarm\.$/;

function withHome(fn) {
  // native: expands 8.3 names (RUNNER~1) like the PATH lookup result does; plain realpathSync keeps them
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ka-")));
  const bin = path.join(home, "bin"),
    empty = path.join(home, "empty");
  fs.mkdirSync(bin);
  fs.mkdirSync(empty);
  const calls = path.join(bin, "calls.jsonl"),
    rcFile = path.join(bin, "rc");
  fs.writeFileSync(path.join(bin, "fake.mjs"), `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");\nlet rc = 0; try { rc = Number(fs.readFileSync(${JSON.stringify(rcFile)}, "utf8")); } catch { }\nprocess.exit(rc);\n`);
  let t3;
  if (process.platform === "win32") {
    t3 = path.join(bin, "t3.cmd");
    fs.writeFileSync(t3, `@echo off\r\n"${process.execPath}" "%~dp0fake.mjs" %*\r\n`);
  } else {
    t3 = path.join(bin, "t3"); // absolute paths only: env.PATH is empty, so the shim must not look up commands
    fs.writeFileSync(t3, `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, "fake.mjs")}" "$@"\n`, { mode: 0o755 });
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: empty, Path: empty };
  for (const k of ["T3CODE_CLI_PATH", "T3CODE_THREAD_ID"]) delete env[k];
  const run = (args, extraEnv = {}) => {
    const r = spawnSync(process.execPath, [KA, ...args], { env: { ...env, ...extraEnv }, encoding: "utf8" });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  const state = path.join(home, ".agent-pm-kit");
  const reg = path.join(state, "keepalive", `${SID}.json`);
  const ctx = {
    home,
    state,
    t3,
    run,
    reg,
    calls: () =>
      fs.existsSync(calls)
        ? fs
            .readFileSync(calls, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [],
    setRc: (rc) => fs.writeFileSync(rcFile, String(rc)),
    readReg: () => JSON.parse(fs.readFileSync(reg, "utf8")),
    patchReg: (o) => fs.writeFileSync(reg, JSON.stringify({ ...JSON.parse(fs.readFileSync(reg, "utf8")), ...o })),
    stop: (t) => {
      fs.mkdirSync(path.join(state, "last-stop"), { recursive: true });
      fs.writeFileSync(path.join(state, "last-stop", SID), String(t));
    },
    log: () =>
      fs
        .readFileSync(path.join(state, "keepalive", "tick.log"), "utf8")
        .trim()
        .split("\n"),
  };
  try {
    return fn(ctx);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("arm refuses without a t3 CLI and with malformed ids; writes nothing", () =>
  withHome(({ state, run, t3 }) => {
    const r = run(["arm", SID, THREAD]);
    assert.equal(r.rc, 1);
    assert.match(r.err, /no t3 CLI/);
    assert.equal(run(["arm", "../../x", THREAD], { T3CODE_CLI_PATH: t3 }).rc, 1);
    assert.equal(run(["arm", SID, 'a" & calc'], { T3CODE_CLI_PATH: t3 }).rc, 1);
    assert.equal(run(["arm", SID], { T3CODE_CLI_PATH: t3 }).rc, 1); // no thread arg, no T3CODE_THREAD_ID
    assert.equal(run(["nope"]).rc, 1);
    assert.equal(fs.existsSync(state), false); // usage errors create no state dir
  }));

test("arm: t3 from PATH, thread from T3CODE_THREAD_ID, t3 path stored", () =>
  withHome(({ run, t3, readReg }) => {
    const t0 = now();
    const r = run(["arm", SID], { PATH: path.dirname(t3), Path: path.dirname(t3), T3CODE_THREAD_ID: THREAD });
    assert.equal(r.rc, 0, r.err);
    const g = readReg();
    assert.equal(fs.realpathSync.native(g.t3), t3); // PATHEXT case (t3.CMD) differs on Windows: same file
    assert.deepEqual({ ...g, armed_at: 0, t3 }, { session: SID, thread: THREAD, t3, armed_at: 0, sent_for: null });
    assert.ok(g.armed_at >= t0 && g.armed_at <= now(), `armed_at ${g.armed_at}`); // stamped during this run
  }));

test("tick: no wake before IDLE, one wake per idle stretch, a new turn end re-opens it", () =>
  withHome(({ run, t3, calls, readReg, patchReg, stop, log }) => {
    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    stop(now() - 4000); // old turn end, but the fresh arm counts as activity
    run(["tick"]);
    assert.equal(calls().length, 0);

    // Bounds use the measured elapsed time, not a fixed slack: a loaded CI host can spend seconds in one spawn.
    const t0 = now(),
      armed = t0 - IDLE - 5;
    patchReg({ armed_at: armed }); // just past the threshold
    assert.equal(run(["tick"]).rc, 0); // job env: no T3CODE_CLI_PATH, PATH without t3 -> stored path used
    const [c] = calls();
    assert.equal(c.length, 4);
    assert.deepEqual(c.slice(0, 3), ["thread", "send", THREAD]);
    const idle = Number(c[3].match(WAKE)?.[1]);
    assert.ok(idle >= IDLE + 5 && idle <= IDLE + 5 + (now() - t0) + 1, c[3]);
    assert.equal(readReg().sent_for, armed); // the wake is marked for this idle stretch's base

    run(["tick"]);
    assert.equal(calls().length, 1); // same stretch: no second wake

    stop(now() - 10); // a turn ended: idle again from here
    run(["tick"]);
    assert.equal(calls().length, 1);
    const t1 = now();
    stop(t1 - IDLE - 1);
    run(["tick"]);
    assert.equal(calls().length, 2);
    assert.equal(log().length, 2);
    const m = log()[1].match(new RegExp(`${SID} idle (\\d+)s send ok$`));
    assert.ok(m && +m[1] >= IDLE + 1 && +m[1] <= IDLE + 1 + (now() - t1) + 1, log()[1]); // +elapsed: seconds the tick took to read its clock
  }));

test("tick: failed send logged, retried next tick", () =>
  withHome(({ run, t3, calls, readReg, patchReg, setRc, log }) => {
    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    patchReg({ armed_at: now() - IDLE - 60 });
    setRc(3);
    run(["tick"]);
    assert.equal(readReg().sent_for, null);
    assert.match(log()[0], /send FAILED rc=3$/);
    setRc(0);
    run(["tick"]);
    assert.equal(calls().length, 2);
    assert.notEqual(readReg().sent_for, null);
  }));

const userCfg = (state, o) => {
  fs.mkdirSync(path.join(state, "delegation-orchestrator"), { recursive: true });
  fs.writeFileSync(path.join(state, "delegation-orchestrator", "config.json"), JSON.stringify(o));
};

test("tick: auto-disarm after keepalive.max_idle_wakes wakes with only the wakes' own turns; another turn restarts the count (#5)", () =>
  withHome(({ state, run, t3, calls, reg, readReg, patchReg, stop, log }) => {
    userCfg(state, { "keepalive.max_idle_wakes": 2 });
    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    patchReg({ armed_at: now() - IDLE - 200 });
    run(["tick"]);
    assert.equal(readReg().wakes, 1);
    // the wake's own turn ended 30 s after the send, then idle again: shift the send back so the stretch is due now
    let k = 0; // each turn end a distinct second after armed_at: an equal base reads as the stretch already woken
    const wakeTurn = () => {
      const t = now() - IDLE - 100 + 10 * ++k;
      patchReg({ sent_at: t - 30 });
      stop(t);
    };
    wakeTurn();
    run(["tick"]);
    assert.deepEqual([calls().length, readReg().wakes], [2, 2]);
    wakeTurn();
    run(["tick"]);
    assert.equal(calls().length, 2); // third wake not sent
    assert.equal(fs.existsSync(reg), false);
    assert.match(log().at(-1), new RegExp(`${SID} disarmed: 2 idle wakes .*keepalive\\.max_idle_wakes`));

    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    patchReg({ armed_at: now() - IDLE - 200 });
    run(["tick"]);
    wakeTurn();
    run(["tick"]);
    assert.equal(readReg().wakes, 2);
    const t = now() - IDLE - 100 + 10 * ++k;
    patchReg({ sent_at: t - 3600 });
    stop(t); // a turn ended an hour after the send: not the wake's own
    run(["tick"]);
    assert.deepEqual([calls().length, readReg().wakes], [5, 1]);
  }));

test("tick: registration dropped after keepalive.max_failed_sends failed sends in a row, one line says so (#5)", () =>
  withHome(({ state, run, t3, calls, reg, readReg, patchReg, setRc, log }) => {
    userCfg(state, { "keepalive.max_failed_sends": 2 });
    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    patchReg({ armed_at: now() - IDLE - 60 });
    setRc(3);
    run(["tick"]);
    assert.equal(readReg().fails, 1);
    run(["tick"]);
    assert.equal(fs.existsSync(reg), false);
    run(["tick"]);
    assert.equal(calls().length, 2);
    assert.equal(log().length, 3);
    assert.match(log()[2], new RegExp(`${SID} dropped: 2 failed sends in a row \\(keepalive\\.max_failed_sends\\)`));
  }));

test("tick.log rotates once large: tick.log.1 holds the old lines (#5)", () =>
  withHome(({ state, run, t3, patchReg, log }) => {
    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    const f = path.join(state, "keepalive", "tick.log"),
      big = "x".repeat(1 << 20) + "\n";
    fs.writeFileSync(f, big);
    patchReg({ armed_at: now() - IDLE - 5 });
    run(["tick"]);
    assert.equal(fs.readFileSync(f + ".1", "utf8"), big);
    assert.equal(log().length, 1);
  }));

test("tick: a re-arm or disarm during the send wins: no sent_for over the newer registration, no registration recreated", () =>
  withHome(({ t3, reg, run, readReg, patchReg }) => {
    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    // stand-in t3 whose `thread send` changes the registration the way a concurrent arm / disarm would
    const shim = (name, body) => {
      const mjs = path.join(path.dirname(t3), `${name}.mjs`);
      fs.writeFileSync(mjs, body);
      if (process.platform === "win32") {
        const cmd = path.join(path.dirname(t3), `${name}.cmd`);
        fs.writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${mjs}" %*\r\n`);
        return cmd;
      }
      const sh = path.join(path.dirname(t3), name);
      fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${mjs}" "$@"\n`, { mode: 0o755 });
      return sh;
    };
    const rearm = shim("rearm", `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(reg)}, JSON.stringify({ session: ${JSON.stringify(SID)}, thread: ${JSON.stringify(THREAD)}, t3: ${JSON.stringify(t3)}, armed_at: Math.floor(Date.now() / 1000), sent_for: null }));\n`);
    const disarm = shim("disarm", `import fs from "node:fs";\nfs.rmSync(${JSON.stringify(reg)});\n`);

    patchReg({ armed_at: now() - IDLE - 5, t3: rearm });
    const t0 = now();
    assert.equal(run(["tick"]).rc, 0);
    assert.equal(readReg().sent_for, null); // the newer arm stands
    assert.ok(readReg().armed_at >= t0); // stamped by the send, not the patched old value

    patchReg({ armed_at: now() - IDLE - 5, t3: disarm });
    assert.equal(run(["tick"]).rc, 0);
    assert.equal(fs.existsSync(reg), false); // not recreated
  }));

test("status lists, disarm removes", () =>
  withHome(({ run, t3, reg }) => {
    assert.equal(run(["arm", SID, THREAD], { T3CODE_CLI_PATH: t3 }).rc, 0);
    assert.match(run(["status"]).out, new RegExp(`^${SID} thread ${THREAD} idle \\d+s / ${IDLE}s, last wake for -\\n$`));
    assert.equal(run(["disarm", SID]).rc, 0);
    assert.equal(fs.existsSync(reg), false);
    assert.equal(run(["status"]).out, "");
  }));

test("launcher: tools use the home its state root belongs to, whatever HOME the job has", () =>
  withHome(({ home, state, run, t3, reg }) => {
    fs.mkdirSync(state, { recursive: true });
    fs.copyFileSync(fileURLToPath(new URL("../lib/launch.mjs", import.meta.url)), path.join(state, "launch.mjs"));
    fs.writeFileSync(path.join(state, "root"), fileURLToPath(new URL("..", import.meta.url)));
    const other = path.join(home, "empty"); // the job's own HOME (a real install: the same dir)
    const r = spawnSync(process.execPath, [path.join(state, "launch.mjs"), "keepalive", "arm", SID, THREAD], { env: { ...process.env, HOME: other, USERPROFILE: other, T3CODE_CLI_PATH: t3 }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(reg));
    assert.equal(fs.existsSync(path.join(other, ".agent-pm-kit")), false);
  }));
