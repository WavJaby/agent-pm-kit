// SPDX-License-Identifier: MIT
// route_log: rows, attempts, notes and refusals through the command line, on a temp home.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { lib, withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const cand = (text) => {
  const [model, effort, harness, budget] = text.split(" ");
  return { model, effort, harness, budget: budget.slice(1) };
};
const S = "claude-haiku-5-5 xhigh claude-code @aaaa00000001",
  T = "claude-opus-5-5 medium claude-code @aaaa00000001";
const dispatch = (t, task, c, o = {}) => ({ v: 1, type: "dispatch", t, task, kind: "bounded", chain: [cand(c)], candidate: cand(c), session: null, ...o });
const outcome = (t, task, c, o) => ({ v: 1, type: "outcome", t, task, candidate: cand(c), ...o });

/** A home with one git project, and the tool run in it. */
const withLog = (body) =>
  withHome((h) => {
    const git = (...a) => assert.equal(spawnSync("git", a).status, 0, a.join(" "));
    const repo = path.join(h.home, "proj");
    git("init", "-q", repo);
    const [cmd, ...pre] = tool("route_log"),
      file = path.join(h.state, "routing", "log.jsonl"),
      project = fs.realpathSync.native(repo).replaceAll("\\", "/");
    return body({
      ...h,
      git,
      repo,
      project,
      file,
      run: (args, o = {}) => h.exec(cmd, [...pre, ...args], { extraEnv: { PYTHONIOENCODING: "utf-8" }, ...o }),
      seed: (...rows) => h.write(".agent-pm-kit/routing/log.jsonl", rows.map((r) => `${typeof r === "string" ? r : JSON.stringify(r)}\n`).join("")),
      rows: () =>
        fs.existsSync(file)
          ? fs
              .readFileSync(file, "utf8")
              .split("\n")
              .filter(Boolean)
              .map((l) => JSON.parse(l))
          : [],
      note: (task) => h.write(`.agent-pm-kit/state-notes/${path.resolve(project).replace(/[^A-Za-z0-9]/g, "-")}/${task}.md`, "x"),
    });
  });
const ok = (r) => {
  assert.equal(r.rc, 0, r.err);
  return r.out.replaceAll("\r\n", "\n");
};
const refused = (r, why) => {
  assert.equal(r.rc, 2, r.out);
  assert.match(r.err, why);
};

const HOOK = { t: 100.5, brief: "Task: hk-1\nKind: review\nNote: ō\n", kind: "review", session: "s9", model: "claude-haiku-5-5", provider: null, options: {}, id: "hook-id" };

test("hook: one row with the harness, effort and budget of its provider", () =>
  withLog((h) => {
    h.write(".agent-pm-kit/session-acct.jsonl", '{"session_id":"s9","acct":"old000000000"}\n{"session_id":"s9","acct":"300000000003"}\n');
    h.write(".agent-pm-kit/accounts.json", JSON.stringify({ accounts: { 200000000002: { t3_provider: "claudeAgent_claude_x" }, 100000000001: { t3_provider: "claudeAgent" } } }));
    // [input fields, candidate]: another provider's effort option is ignored; an unknown session or a null acct has no known budget
    const cases = [
      [{}, "haiku ? claude-code @300000000003"],
      [{ session: "nobody" }, "haiku ? claude-code @?"],
      [{ provider: "claudeAgent_claude_x", model: "claude-opus-5-5", options: { effort: "low" } }, "opus low claude-code @200000000002"],
      [{ provider: "antigravity", model: "gemini-4-neon", options: { thought_level: "high" } }, "gemini-4-neon high antigravity @Gemini_Models"],
      [{ provider: "antigravity", model: "claude-opus-5-5", options: { thought_level: "high", effort: "low" } }, "opus high antigravity @Claude_and_GPT_models"],
      [{ brief: "Task: hk-1\nKind: review\nEffort: medium\n", provider: "codex", model: "gpt-6.1-terra" }, "gpt-6.1-terra medium codex @codex"],
      [{ provider: "claude-code", model: "claude-sonnet-5-5", options: { effort: "low" }, acct: "400000000004" }, "sonnet low claude-code @400000000004"],
    ];
    for (const [o, want] of cases) {
      const input = { ...HOOK, ...o };
      assert.equal(ok(h.run(["hook"], { input: Buffer.from(JSON.stringify(input)) })), "");
      assert.deepEqual(h.rows().at(-1), { v: 1, type: "dispatch", t: 100.5, task: "hk-1", kind: "review", chain: [cand(want)], candidate: cand(want), session: input.session, src: "hook", id: "hook-id", model_id: input.model });
    }
    h.git("-C", h.repo, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "i");
    h.git("-C", h.repo, "worktree", "add", "-q", path.join(h.home, "wt"), "-b", "wt");
    const sent = '[T3 Code: the agent in T3 thread "t-1" sent this message, not the user.]\nTask: sent-x\nKind: review\n';
    ok(h.run(["hook"], { input: JSON.stringify({ ...HOOK, brief: sent, model: "haiku", reason: "manager choice", cwd: path.join(h.home, "wt") }) }));
    const { project, model_id, reason, task } = h.rows().at(-1);
    assert.deepEqual({ project, model_id, reason, task }, { project: h.project, model_id: undefined, reason: "manager choice", task: "sent-x" }); // a linked worktree = its main checkout; an unversioned model has no id
  }));

test("hook: a bad input writes nothing", () =>
  withLog((h) => {
    const bad = [{ kind: "bogus" }, { brief: "Kind: review\n" }, { brief: "Task: <name>\nKind: review\n" }, { brief: "Task: some words of prose\nKind: review\n" }, { brief: "Task: a/b\nKind: review\n" }, { provider: "gpt" }, { id: null }, { reason: "two\nlines" }, { t: null }];
    for (const o of bad) refused(h.run(["hook"], { input: JSON.stringify({ ...HOOK, ...o }) }), new RegExp(Object.hasOwn(o, "t") ? "float|finite" : Object.keys(o)[0].replace("brief", "task")));
    for (const input of ["[1]", "no json", Buffer.from([0x7b, 0xff, 0x7d])]) refused(h.run(["hook"], { input }), /hook input/);
    assert.equal(fs.existsSync(h.file), false);
  }));

test("report: once per dispatched id of the project", () =>
  withLog((h) => {
    h.seed(dispatch(100, "t1", S, { project: h.project, id: "a1" }), dispatch(101, "t2", S, { project: "C:/other", id: "a2" }));
    for (let i = 0; i < 2; i++) ok(h.run(["report", "a1", "a1", "a2", "none", "--project", h.repo]));
    const got = h.rows().slice(2);
    assert.deepEqual(
      got.map(({ t, ...r }) => r),
      [{ v: 1, type: "report", task: "t1", candidate: cand(S), id: "a1", project: h.project }],
    );
  }));

test("outcome: closes the project's one open attempt; fail needs a cause", () =>
  withLog((h) => {
    h.seed(dispatch(1, "t1", S, { project: h.project }), dispatch(2, "t1", S), dispatch(3, "two", S, { project: h.project }), dispatch(4, "two", T, { project: h.project }));
    const close = (...a) => h.run(["outcome", ...a, "--project", h.repo]);
    refused(close("t1", "--outcome", "fail"), /requires --cause/);
    refused(close("t1", "--outcome", "done", "--cause", "model"), /only valid with fail/);
    refused(close("t1", "--outcome", "capped"), /outcome/);
    refused(close("two", "--outcome", "done"), /2 open attempts for two .*--candidate/);
    assert.equal(ok(close("t1", "--outcome", "done")), `outcome t1 done first ${S}\n`);
    assert.equal(ok(close("two", "--outcome", "fail", "--cause", "brief", "--candidate", T)), `outcome two fail cause brief ${T}\n`);
    refused(close("t1", "--outcome", "done"), /0 open attempts/);
    assert.equal(ok(close("t1", "--outcome", "abandoned", "--if-open")), "");
    assert.deepEqual(
      h
        .rows()
        .slice(4)
        .map(({ t, ...r }) => r),
      [
        { v: 1, type: "outcome", task: "t1", candidate: cand(S), outcome: "done", first: true, project: h.project },
        { v: 1, type: "outcome", task: "two", candidate: cand(T), outcome: "fail", cause: "brief", project: h.project },
      ],
    );
    assert.match(ok(h.run(["audit", "--project", "?"])), /^1 open attempt\(s\), project \?/); // the row without a project is still open
    refused(h.run(["outcome", "t1", "--outcome", "done", "--project", h.home]), /not in a git repo/);
  }));

test("consult: counted by pm or review, nothing without an open attempt", () =>
  withLog((h) => {
    h.seed(dispatch(1, "t1", S, { project: h.project }));
    assert.equal(ok(h.run(["consult", "t1", "--by", "review", "--project", h.repo])), `consult t1 review ${S}\n`);
    assert.equal(ok(h.run(["consult", "gone", "--if-open", "--project", h.repo])), "");
    assert.equal(h.run(["consult", "t1", "--by", "manager", "--project", h.repo]).rc, 2);
    assert.deepEqual(
      h
        .rows()
        .slice(1)
        .map(({ t, ...r }) => r),
      [{ v: 1, type: "consult", task: "t1", candidate: cand(S), by: "review", project: h.project }],
    );
  }));

test("show: attempts with the pick of the prior 30 minutes; lines that are no row are counted", () =>
  withLog((h) => {
    const pick = (t, o) => ({ v: 1, type: "pick", t, kind: "bounded", project: h.project, pick: cand(T), P: 0.9, room: 1.25, ...o }),
      at = { project: h.project };
    h.seed(
      pick(100),
      pick(200, { project: "C:/other", P: 0.1 }),
      pick(201, { kind: "review", P: 0.2 }),
      dispatch(1900, "in", S, at),
      dispatch(1901, "out", S, at),
      pick(3000, { pick: null, P: null, room: null }),
      dispatch(3001, "none", S, at),
      dispatch(3002, "in", S, at),
      outcome(3003, "in", S, { outcome: "done", first: true, ...at }),
      outcome(3004, "out", S, { outcome: "fail", ...at }),
      outcome(3005, "lone", S, { outcome: "done" }),
      "not json",
      '{"v":2,"type":"dispatch"}',
      { ...outcome(3, "x", S, { outcome: "done" }), candidate: { model: "m" } },
      { ...dispatch(4, "x", S), chain: [cand(T)] },
      { ...dispatch(4, "E:/x", S) },
      pick(5, { P: 1.1 }),
      pick(5, { surplus: { basis: "wall", n: 0 } }),
    );
    const r = h.run(["show"]),
      line = Object.fromEntries(
        ok(r)
          .trim()
          .split("\n")
          .map((l) => [l.split(" ")[0], l.replace(/ +/g, " ").replace(/\d\d-\d\d \d\d:\d\d/, "AT")]),
      );
    assert.deepEqual(line, {
      in: `in bounded AT done/first n 2 ${S} pick ${T} P 0.90 room 1.25`, // 1800 s after the pick; the second dispatch continues the attempt
      out: `out bounded AT fail/model n 1 ${S}`, // 1801 s; an old fail without a cause counts as the model's
      none: `none bounded AT open n 1 ${S} pick none`,
      lone: `lone - AT done/old n 0 ${S}`,
    });
    assert.match(r.err, /^7 line\(s\) not a v1 routing row/);
    assert.equal(ok(h.run(["show", "--task", "nosuch"])), "no attempts\n");
  }));

test("audit: worker activity since the dispatch, from the transcripts", () =>
  withLog((h) => {
    const t = Math.trunc(Date.now() / 1000) - 7200,
      iso = (s) => new Date(s * 1000).toISOString();
    const session = (id, task, at) =>
      h.write(
        `.claude/projects/p/${id}.jsonl`,
        [
          { type: "user", sessionId: id, timestamp: iso(at), cwd: h.repo, message: { content: `Role: implementer\nTask: ${task}\nKind: bounded\n` } },
          { type: "assistant", sessionId: id, requestId: `r-${id}`, timestamp: iso(at), message: { id: `m-${id}`, model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 5 } } },
        ]
          .map((r) => `${JSON.stringify(r)}\n`)
          .join(""),
      );
    h.write(".claude/.claude.json", "{}"); // marks a config dir
    h.write(".agent-pm-kit/session-acct.jsonl", ["a", "b"].map((id) => `${JSON.stringify({ t, session_id: id, acct: "aaaa00000001", thread: `thread:delegated-task:${id}` })}\n`).join("")); // the recorded worker threads
    session("a", "busy", t + 3600);
    session("b", "quiet", t - 60);
    h.seed(dispatch(t, "busy", S, { project: h.project }), dispatch(t, "quiet", S, { project: h.project }), dispatch(t, "far", S, { project: "C:/other" }));
    const active = (out) =>
      Object.fromEntries(
        out
          .trim()
          .split("\n")
          .slice(1)
          .map((l) => [l.split(" ")[0], /last active -/.test(l) ? null : /last active \d\d-\d\d \d\d:\d\d/.test(l)]),
      );
    assert.deepEqual(active(ok(h.run(["audit", "--project", h.repo]))), { busy: true, quiet: null });
    assert.deepEqual(active(ok(h.run(["audit", "--all"]))), { busy: true, quiet: null, far: null });
    h.seed();
    assert.equal(ok(h.run(["audit", "--project", h.repo])), `no open attempts (project ${h.project})\n`);
  }));

test("state note: goes when its task ended and nothing of it runs", () =>
  withLog((h) => {
    const at = { project: h.project },
      end = (task, ...a) => ok(h.run(["outcome", task, "--outcome", ...a, "--project", h.repo]));
    h.seed(...["done", "abandoned", "fail", "runs"].map((task, i) => dispatch(i + 1, task, S, { ...at, id: `d-${task}` })), dispatch(9, "swap", S, at), dispatch(10, "swap", T, at));
    h.write("proj/docs/.agent/.ledger.jsonl", '{"t":"dispatch","id":"d-runs","task":"runs"}\n');
    const kept = Object.fromEntries(["done", "abandoned", "fail", "runs", "swap", "other"].map((t) => [t, h.note(t)])),
      left = () => Object.keys(kept).filter((t) => fs.existsSync(kept[t]));
    end("done", "done");
    end("abandoned", "abandoned");
    end("fail", "fail", "--cause", "model");
    end("runs", "done");
    end("swap", "abandoned", "--candidate", S);
    assert.deepEqual(left(), ["fail", "runs", "swap", "other"]);
    end("swap", "done");
    fs.appendFileSync(path.join(h.repo, "docs/.agent/.ledger.jsonl"), '{"t":"report","id":"d-runs","status":"completed"}\n');
    ok(h.run(["report", "d-runs", "--project", h.repo]));
    assert.deepEqual(left(), ["fail", "other"]);
  }));

test("a bare run and an unknown command write nothing", () =>
  withLog((h) => {
    for (const args of [[], ["dispatch", "--task", "x"], ["show", "--bogus"], ["report"]]) assert.equal(h.run(args).rc, 2, args.join(" "));
    assert.equal(fs.existsSync(h.file), false);
  }));

// append writes at the end it measured: a writer outside the lock would overwrite another's row.
test("concurrent writers keep every row", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "route-log-")),
    file = path.join(home, ".agent-pm-kit", "routing", "log.jsonl"),
    FOR_S = 1; // each of four writers appends for this long, then writes its row count to <file><writer>: a fixed count lets Node end before a collision
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const row = `{"v": 1, "type": "outcome", "t": 1, "task": "w", "candidate": ${JSON.stringify(cand(S))}, "outcome": "done", "first": true`;
    const js = `import { append } from ${JSON.stringify(pathToFileURL(lib("routing/log.ts")).href)}; import fs from "node:fs"; const go = process.argv[1] + "/routing/log.jsonl"; fs.writeFileSync(go + process.argv[2], ""); while (!fs.existsSync(go + ".go")); const row = ${row.replaceAll('"', "'")}}; let i = 0; for (const end = Date.now() + ${FOR_S * 1000}; Date.now() < end; i++) append([{ ...row, w: process.argv[2], i }], process.argv[1]); fs.writeFileSync(go + process.argv[2], String(i));`;
    const names = ["n1", "n2", "n3", "n4"],
      state = path.join(home, ".agent-pm-kit");
    const runs = names.map((w) => spawn(process.execPath, ["--input-type=module", "-e", js, state, w], { stdio: ["ignore", "ignore", "inherit"] }));
    const ended = runs.map((r) => once(r, "exit")); // before the wait: a writer that dies early must not be missed
    while (!names.every((w) => fs.existsSync(file + w)) && runs.every((r) => r.exitCode === null)) await sleep(10);
    fs.writeFileSync(`${file}.go`, ""); // all four start together: without it the first is done before the last has loaded
    assert.deepEqual(
      (await Promise.all(ended)).map(([rc]) => rc),
      [0, 0, 0, 0],
    );
    const kept = {},
      text = fs.readFileSync(file, "utf8");
    for (const l of text.trim().split("\n")) {
      const { w } = JSON.parse(l);
      kept[w] = (kept[w] ?? 0) + 1;
    } // a torn line throws
    const written = Object.fromEntries(names.map((w) => [w, Number(fs.readFileSync(file + w, "utf8"))]));
    assert.ok(
      Object.values(written).every((n) => n > 0),
      JSON.stringify(written),
    );
    assert.deepEqual({ ...written, ...kept }, written);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
