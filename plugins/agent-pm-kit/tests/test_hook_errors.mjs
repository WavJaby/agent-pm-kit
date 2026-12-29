// SPDX-License-Identifier: MIT
// Hook failures (lib/hook-errors.ts): a forced throw is logged and stays silent; SessionStart reports new rows once, PM sessions only; the log keeps its newest 200 rows; an unreadable mark or log does not break session-note.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { PLUGIN, hook, lib, rows, startPayload, withHome } from "./harness.mjs";

// A directory where session-acct writes its row: the append throws. The error code differs by OS, so the tests assert the shape only.
const breakSessionAcct = (state) => fs.mkdirSync(path.join(state, "session-acct.jsonl"), { recursive: true });
const context = (r) => JSON.parse(r.out || "{}").hookSpecificOutput?.additionalContext ?? "";
const PLUGIN_VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8")).version;

test("hook error: a forced throw logs one row and the stderr note; exit 0, no stdout", () =>
  withHome(({ home, state, run }) => {
    breakSessionAcct(state);
    const r = run(hook("session-acct.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0);
    assert.equal(r.out, "");
    assert.match(r.err, /^session-acct hook: E[A-Z]+: .* \(ignored; logged to .*hook-errors\.log\)\n$/);
    const [row] = rows(path.join(state, "hook-errors.log"));
    assert.deepEqual(Object.keys(row).sort(), ["frame", "hook", "msg", "project", "t", "version"]);
    assert.equal(row.hook, "session-acct");
    assert.match(row.msg, /^E[A-Z]+: /);
    assert.match(row.frame, /^at /);
    assert.match(row.t, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(row.version, PLUGIN_VERSION);
    assert.equal(row.project, "");
  }));

test("hook error: a malformed Stop payload is logged and never blocks the turn", () =>
  withHome(({ state, run }) => {
    const r = run(hook("last-stop.mjs"), [], { input: "{not json" });
    assert.equal(r.rc, 0);
    assert.equal(r.out, "");
    const [row] = rows(path.join(state, "hook-errors.log"));
    assert.equal(row.hook, "last-stop");
    assert.match(row.msg, /JSON/); // the JSON.parse message names JSON
  }));

test("hook error: the log keeps its newest 200 rows; 205 failures leave rows 6 to 205; with no mark the report counts a floor of 200", () =>
  withHome(({ home, state, run, write }) => {
    const url = pathToFileURL(lib("hook-errors.ts")).href;
    const probe = write("probe.mjs", `import { hookError } from ${JSON.stringify(url)};\nfor (let i = 1; i <= 205; i++) hookError("probe", new Error("err-" + i));\n`);
    assert.equal(run(probe).rc, 0);
    const kept = rows(path.join(state, "hook-errors.log"));
    assert.equal(kept.length, 200); // 205 written, 5 trimmed
    assert.equal(kept[0].msg, "err-6");
    assert.equal(kept[199].msg, "err-205");
    assert.match(context(run(hook("session-note.mjs"), [], { input: startPayload(home) })), /Hook errors: at least 200 new since the last session start \(probe\)\. Newest, probe: "err-205" at /);
  }));

test("hook error: SessionStart reports new rows once, PM sessions only; a Worker start, a script run and print mode leave them for the PM", () =>
  withHome(({ home, state, run }) => {
    breakSessionAcct(state);
    run(hook("session-acct.mjs"), [], { input: startPayload(home) });
    const note = (input, extraEnv = {}) => context(run(hook("session-note.mjs"), [], { input, extraEnv }));
    assert.doesNotMatch(note({ ...startPayload(home), agent_id: "a1" }), /Hook errors/); // Worker
    assert.doesNotMatch(note(""), /Hook errors/); // script run: no SessionStart payload
    assert.doesNotMatch(note(startPayload(home), { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), /Hook errors/); // print mode: nobody reads it
    const first = note(startPayload(home));
    assert.match(first, /Hook errors: 1 new since the last session start \(session-acct\)\. Newest, session-acct: "E[A-Z]+: .*" at \d{4}-\d{2}-\d{2}T/);
    assert.match(first, /Log: .*hook-errors\.log\. Relay to the Manager once/);
    assert.equal(fs.readFileSync(path.join(state, "cache", "hook-errors.mark"), "utf8"), `${rows(path.join(state, "hook-errors.log"))[0].t}\n`);
    assert.doesNotMatch(note(startPayload(home)), /Hook errors/); // second PM start: silent
  }));

test("hook error: a mark that cannot be read or written does not break session-note; the rows come back and the failed write is logged", () =>
  withHome(({ home, state, run }) => {
    breakSessionAcct(state);
    run(hook("session-acct.mjs"), [], { input: startPayload(home) });
    fs.mkdirSync(path.join(state, "cache", "hook-errors.mark"), { recursive: true }); // a directory: unreadable and unwritable
    const r = run(hook("session-note.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0);
    assert.match(context(r), /^\[hook:session-note -> PM/);
    assert.match(context(r), /Hook errors: 1 new since the last session start \(session-acct\)\./);
    assert.match(r.err, /^session-note:errors hook: E[A-Z]+: .* \(ignored; logged to .*hook-errors\.log\)$/m);
    assert.deepEqual(
      rows(path.join(state, "hook-errors.log")).map((x) => x.hook),
      ["session-acct", "session-note:errors"],
    );
  }));

test("hook error: a log that cannot be read does not break session-note; the failure goes to stderr only", () =>
  withHome(({ home, state, run }) => {
    fs.mkdirSync(path.join(state, "hook-errors.log"), { recursive: true }); // a directory where the log file belongs
    const r = run(hook("session-note.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0);
    assert.doesNotMatch(context(r), /Hook errors/); // no hook-error line: Kit tools block stays intact
    assert.match(r.err, /^session-note:errors hook: E[A-Z]+: .* \(ignored; log not written\)$/m);
  }));

test("issue follow-up: a PM start that a person reads tells a change once; a Worker start, a script run and print mode do not use it up", () =>
  withHome(({ home, state, run, write }) => {
    const now = new Date().toISOString(); // a fresh attempt: no refresh starts here
    write(".agent-pm-kit/issues.json", { attempt: { tracked: now }, tracked: [{ repo: "a/b", number: 7, filed_at: now, state: "open", reason: null, question: false, milestone: null, reply_at: now }] });
    const note = (input, extraEnv = {}) => context(run(hook("session-note.mjs"), [], { input, extraEnv }));
    assert.doesNotMatch(note({ ...startPayload(home), agent_id: "a1" }), /follow-up/); // Worker
    assert.doesNotMatch(note(""), /follow-up/); // script run
    assert.doesNotMatch(note(startPayload(home), { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }), /follow-up/); // print mode
    assert.match(note(startPayload(home)), /^GitHub issue follow-up\. Relay to the Manager once.*\n- Your issue #7: the maintainer replied\. Open the link: https:\/\/github\.com\/a\/b\/issues\/7$/m);
    assert.doesNotMatch(note(startPayload(home)), /follow-up/);
    assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false);
  }));

test("issue follow-up: an unreadable issues.json does not break session-note; the failure is logged", () =>
  withHome(({ home, state, run, write }) => {
    write(".agent-pm-kit/issues.json", "{torn");
    const r = run(hook("session-note.mjs"), [], { input: startPayload(home) });
    assert.equal(r.rc, 0);
    assert.match(context(r), /Kit tools:/);
    const [row] = rows(path.join(state, "hook-errors.log"));
    assert.equal(row.hook, "session-note:issues");
    assert.match(row.msg, /issues\.json is not readable/);
  }));

test("hook error: errorLine names the newest row's project, counts several projects, and still reads old rows without project", () =>
  withHome(({ home, state, run, write }) => {
    const projA = path.dirname(write("projA/pyproject.toml", '[project]\nname = "a"\n'));
    const projB = path.dirname(write("projB/pyproject.toml", '[project]\nname = "b"\n'));
    const note = () => context(run(hook("session-note.mjs"), [], { input: startPayload(home) }));

    // Single project + legacy row without project field -> names projA, no plural count.
    const oldRow = { t: "2026-12-28T00:00:00.000Z", hook: "legacy", msg: "old err", frame: "", version: PLUGIN_VERSION };
    const rowA = { t: "2026-12-28T00:00:01.000Z", hook: "pace", msg: "err A", frame: "", version: PLUGIN_VERSION, project: projA };
    write(".agent-pm-kit/hook-errors.log", `${JSON.stringify(oldRow)}\n${JSON.stringify(rowA)}\n`);
    const one = note();
    assert.match(one, new RegExp(`Hook errors: 2 new since the last session start \\(legacy, pace\\)\\. Newest, pace: "err A" at 2026-12-28T00:00:01\\.000Z \\(project: ${projA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)\\.`));

    // Multiple projects -> names newest project and count of projects.
    const rowA2 = { t: "2026-12-28T00:00:02.000Z", hook: "pace", msg: "err A2", frame: "", version: PLUGIN_VERSION, project: projA };
    const rowB = { t: "2026-12-28T00:00:03.000Z", hook: "notes-stop", msg: "err B", frame: "", version: PLUGIN_VERSION, project: projB };
    fs.appendFileSync(path.join(state, "hook-errors.log"), `${JSON.stringify(rowA2)}\n${JSON.stringify(rowB)}\n`);
    const many = note();
    assert.match(many, new RegExp(`Newest, notes-stop: "err B" at 2026-12-28T00:00:03\\.000Z \\(project: ${projB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}; 2 projects\\)\\.`));
  }));

test("hook error: main-thread and worker-thread hook failures record the payload cwd's project root, and root-lookup failure never loses the row", () =>
  withHome(({ home, state, run, write }) => {
    const projA = path.dirname(write("projA/pyproject.toml", '[project]\nname = "a"\n'));
    const projB = path.dirname(write("projB/pyproject.toml", '[project]\nname = "b"\n'));
    const subA = path.join(projA, "sub");
    fs.mkdirSync(subA, { recursive: true });
    breakSessionAcct(state);

    // Main-thread handler via run.mjs (session-acct has no `blocks`).
    const rMain = run(hook("run.mjs"), ["SessionStart"], { input: startPayload(subA), cwd: home });
    assert.equal(rMain.rc, 0, rMain.err);

    // Worker-thread handler via run.mjs (session-note has `blocks: always`).
    write(".agent-pm-kit/issues.json", "{torn");
    const rWorker = run(hook("run.mjs"), ["SessionStart"], { input: startPayload(projB), cwd: home });
    assert.equal(rWorker.rc, 0, rWorker.err);

    // Null-byte cwd causes projectRoot to throw; hookError must still log the row with project: "".
    const url = pathToFileURL(lib("hook-errors.ts")).href;
    const probe = write("bad-cwd.mjs", `import { hookError, setHookCwd } from ${JSON.stringify(url)};\nsetHookCwd("bad\\0cwd");\nhookError("bad-cwd", new Error("boom"));\n`);
    assert.equal(run(probe, [], { cwd: home }).rc, 0);

    const logged = rows(path.join(state, "hook-errors.log"));
    assert.equal(logged.find((r) => r.hook === "session-acct")?.project, projA);
    assert.equal(logged.find((r) => r.hook === "session-note:issues")?.project, projB);
    assert.equal(logged.find((r) => r.hook === "bad-cwd")?.project, "");
  }));
