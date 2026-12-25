// SPDX-License-Identifier: MIT
// dispatch_cost: stages, anomalies and block of a worker transcript, and the per-dispatch parts. Black-box through tests/tool.mjs on synthetic transcripts with hand-counted stages; thresholds come from config.defaults.json.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { SOURCE_PLUGIN, withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const DEFAULTS = JSON.parse(fs.readFileSync(path.join(SOURCE_PLUGIN, "skills/delegation-orchestrator/config.defaults.json"), "utf8"));
const cfg = (k) => DEFAULTS[`cost.${k}`].value;
const GATE = "bash .tmp/t/gate.sh",
  BRIEF = `Role: implementer\nState note: notes/w-state.md (outside the repo).\nGate: ${GATE}\nDo the thing.\n`;
const T0 = Date.UTC(2026, 11, 8, 10),
  iso = (s) => new Date(T0 + 1000 * s).toISOString();
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const use = (id, name, input) => ({ type: "tool_use", id, name, input }),
  sh = (id, command) => use(id, "Bash", { command }),
  read = (id, file_path = "a.py", more = {}) => use(id, "Read", { file_path, ...more }),
  edit = (id, file_path = "a.py") => use(id, "Edit", { file_path });
const say = (text) => ({ type: "text", text });
/** Brief at T0; response k (1-based) at T0 + 10 k s with tok input tokens, each of its results chars characters. */
const transcript = (responses, brief = BRIEF) => [
  { type: "user", timestamp: iso(0), message: { role: "user", content: brief } },
  ...responses.flatMap(([tok, blocks, chars = 0], i) => [
    { type: "assistant", timestamp: iso(10 * (i + 1)), requestId: `r${i}`, cwd: "/wt", message: { id: `m${i}`, model: "claude-opus-5-5", usage: { input_tokens: tok }, content: blocks } },
    ...blocks.filter((b) => b.id).map((b) => ({ type: "user", timestamp: iso(10 * (i + 1) + 1), message: { role: "user", content: [{ type: "tool_result", tool_use_id: b.id, content: "x".repeat(chars) }] } })),
  ]),
];

function call(h, ...args) {
  const [cmd, ...pre] = tool("dispatch_cost"),
    env = { ...process.env, HOME: h.home, USERPROFILE: h.home };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "T3CODE_THREAD_ID"]) delete env[k];
  const r = spawnSync(cmd, [...pre, ...args], { env, encoding: "utf8" });
  return { rc: r.status, out: r.stdout, err: r.stderr };
}
const ofRows = (h, rows, brief, ...args) => call(h, "--transcript", h.write("w.jsonl", jsonl(rows)), "--brief-file", h.write("brief.md", brief), ...args);
const analyzed = (rows, brief = BRIEF) =>
  withHome((h) => {
    const r = ofRows(h, rows, brief, "--json");
    assert.equal(r.rc, 0, r.err);
    return JSON.parse(r.out);
  });
const run = (responses, brief = BRIEF) => analyzed(transcript(responses, brief), brief);
const figures = (c) => Object.fromEntries(Object.entries(c.stages).map(([s, a]) => [s, a && [a.n, a.tok, a.calls]]));

// tok = 1000 k. I 1-4, E 5 6 12, G 7-10 (gate, wait, reads under .tmp), W 11 (a read elsewhere after the gate)
const MAIN = [
  [1000, [read("a1")], 100],
  [2000, [sh("a2", "ls")]],
  [3000, [use("a3", "Write", { file_path: "notes/w-state.md", content: "s" })]], // the brief's state note
  [4000, [use("a4", "Write", { file_path: ".tmp/t/scratch.txt", content: "s" })]], // scratch
  [5000, [edit("a5"), say("Now: first edit")]],
  [6000, [sh("a6", "git commit -m x")]],
  [7000, [sh("a7", GATE)]],
  [8000, [use("a8", "mcp__t3-code__t3_background_wait", { taskIds: ["b1"] })]],
  [9000, [read("a9", ".tmp/t/gate.log")]],
  [10000, [sh("a10", "tail -n 5 .tmp/t/gate.log")]],
  [11000, [sh("a11", "cat notes/w-state.md")]],
  [12000, [edit("a12")]],
];

test("dispatch_cost: every response has one stage; totals, intake wall time and notes", () => {
  const c = run(MAIN);
  assert.deepEqual(figures(c), { I: [4, 10_000, 4], E: [3, 23_000, 3], T: null, G: [4, 34_000, 4], W: [1, 11_000, 1] });
  assert.deepEqual([c.total.n, c.total.tok, c.wall_I, c.anoms, c.notes], [12, 78_000, 50, [], ['E@5 "first edit"']]);
  assert.ok(Math.abs(c.total.usd - 0.312) < 1e-9); // 78K input tokens at $4 / MTok
});

test("dispatch_cost: the block is one stage line, then the largest results, anomalies and notes", () =>
  withHome((h) => {
    const lines = ofRows(h, transcript(MAIN), BRIEF).out.trim().split(/\r?\n/);
    assert.equal(lines[0], "cost w (implementer, claude-opus-5-5, 12 resp, D 78K, $0.31): I 4r 10K 13% | E 3r 23K 29% | T - | G 4r 34K 44% | W 1r 11K 14%");
    assert.deepEqual(lines.slice(1), ["top: Read a.py 0K ch (I, ~0K re-read)", 'notes: E@5 "first edit"']);
  }));

test("dispatch_cost: no work write is all intake; a test run counts only before the last write; a two-word reader stays in the gate", () => {
  const none = run(
    [
      [1000, [read("r1")], 5],
      [2000, [sh("r2", "ls")]],
    ],
    "Role: researcher\nDo it.\n",
  );
  assert.deepEqual([figures(none), none.wall_I], [{ I: [2, 3000, 2], E: null, T: null, G: null, W: null }, null]);
  assert.deepEqual(
    figures(
      run([
        [1000, [edit("e1")]],
        [2000, [sh("t1", "python -I tests/test_x.py")]],
        [3000, [edit("e2")]],
      ]),
    ),
    { I: null, E: [2, 4000, 2], T: [1, 2000, 1], G: null, W: null },
  );
  assert.deepEqual(
    figures(
      run([
        [1000, [edit("e1")]],
        [2000, [sh("g1", GATE)]],
        [3000, [sh("g2", "git status .tmp/t/gate.log")]],
        [4000, [edit("e2")]],
      ]),
    ),
    { I: null, E: [2, 5000, 2], T: null, G: [2, 5000, 2], W: null },
  );
});

test("dispatch_cost: a tool call logged in two records counts once", () => {
  const n = cfg("read_chars_n") + 1,
    rows = transcript([[1000, [read("r")], n]]),
    c = analyzed([rows[0], rows[1], rows[1], rows[2]]);
  assert.deepEqual([c.total.n, c.total.calls, c.top.length], [1, 1, 1]);
  assert.ok(c.anoms.includes(`whole read > ${n - 1} ch x1`), c.anoms.join());
});

const has = (c, start) => c.anoms.some((a) => a.startsWith(start));
test("dispatch_cost: anomalies start at their thresholds", () => {
  assert.ok(has(run(MAIN, "Role: implementer\nDo it.\n"), "no Gate: line"));
  assert.ok(!has(run(MAIN, "Role: researcher\nDo it.\n"), "no Gate: line"));
  assert.ok(
    has(
      run([
        [1000, [edit("e")]],
        [2000, [sh("l", "ls")]],
      ]),
      "no gate call",
    ),
  );
  const many = (n, make) => Array.from({ length: n }, (_, i) => [1000, [make(`x${i}`)]]),
    long = `python tool.py --pad=${"p".repeat(cfg("repeat_min_n"))}`;
  for (const [name, n, make] of [
    ["gate ", cfg("gate_responses_n") + 1, (k) => [[1000, [edit("e")]], ...many(k, (id) => sh(id, GATE))]],
    ["whole read >", cfg("read_chars_n") + 1, (k) => [[1000, [read("r")], k]]],
    ["repeat python tool.py", cfg("repeat_n"), (k) => many(k, (id) => sh(id, long))],
    ["re-read a.py", cfg("reread_n") + 1, (k) => many(k, (id) => read(id))],
  ])
    assert.deepEqual([has(run(make(n)), name), has(run(make(n - 1)), name)], [true, false], name);
});

test("dispatch_cost: no re-read within one response, of another range, or after a write; a whole read is flagged only where the brief gave its span", () => {
  for (const rs of [
    [[1, [read("r1"), read("r2")]]],
    [
      [1, [read("r1")]],
      [1, [read("r2", "a.py", { offset: 5, limit: 9 })]],
    ],
    [
      [1, [read("r1")]],
      [1, [edit("e")]],
      [1, [read("r2")]],
    ],
  ])
    assert.ok(!has(run(rs), "re-read"), JSON.stringify(rs));
  const brief = `${BRIEF}Nodes: src/a.py#f docs/x.md\n`,
    flagged = (...a) => has(run([[1, [read("r", ...a)]]], brief), "whole read where span given");
  assert.deepEqual([flagged("/wt/src/a.py"), flagged("/wt/src/a.py", { offset: 1, limit: 9 }), flagged("/wt/docs/x.md"), flagged("/wt/src/b.py")], [true, false, false, false]);
});

// PM: 1M before the manager's message, then 200K, then the dispatch call in a 30K response. Worker: 50K read, 700K edit, 80K; its own agent 5K.
test("dispatch_cost: parts of a ledger dispatch, joined with its routing attempt; a gone transcript leaves the stored cost", () =>
  withHome((h) => {
    const now = Date.now() / 1000 - 3600,
      at = (s) => new Date(1000 * (now + s)).toISOString(),
      proj = path.join(h.home, "proj"),
      brief = "Role: implementer\nTask: w1\nKind: bounded\nDo it.";
    fs.mkdirSync(path.join(proj, "docs", ".agent"), { recursive: true });
    fs.writeFileSync(path.join(proj, "docs", ".agent", ".project-docs"), "");
    assert.equal(spawnSync("git", ["init", "-q", proj]).status, 0);
    let n = 0;
    const resp = (s, tok, ...content) => ({ type: "assistant", timestamp: at(s), requestId: `q${n}`, uuid: `b${String(n).padStart(7, "0")}-x`, message: { id: `n${n++}`, model: "claude-opus-5-5", usage: { input_tokens: tok }, content } });
    const user = (s, content, uuid = "c0000000-x") => ({ type: "user", timestamp: at(s), uuid, message: { role: "user", content } }),
      P = ".claude/projects/p";
    h.write(`${P}/pm-session.jsonl`, jsonl([resp(-10, 1_000_000), user(0, "do w1", "aaaaaaaa-msg"), resp(10, 200_000), resp(20, 30_000, use("tu", "mcp__t3-code__delegate_task", { task: brief })), user(21, [{ type: "tool_result", tool_use_id: "tu", content: '{"taskId":"task-1","childThreadId":"th-1"}' }])]));
    const worker = h.write(`${P}/w1.jsonl`, jsonl([user(59, brief), resp(60, 50_000, read("x1")), resp(70, 700_000, edit("x2")), resp(80, 80_000)]));
    h.write(`${P}/w1/subagents/agent-z.jsonl`, jsonl([resp(75, 5000)]));
    h.write(".agent-pm-kit/session-acct.jsonl", jsonl([{ t: now, session_id: "w1", thread: "th-1", acct: "a", cfg: ".claude" }]));
    const cost = { role: "implementer", model: "m", platform: "claude", total: { n: 3, tok: 830_000, usd: 1 }, stages: { I: { n: 1, tok: 50_000, usd: 1, calls: 1 }, E: null, T: null, G: null, W: null }, wall_I: 11, anoms: ["stored"], top: [], notes: [] };
    h.write(
      "proj/docs/.agent/.ledger.jsonl",
      jsonl([
        { t: "msg", key: "pm-sessi.aaaaaaaa", ts: at(5) },
        { t: "dispatch", ts: at(21), session: "pm-session", tool: "delegate_task", id: "task-1", thread: "th-1", task: "w1", role: "implementer" },
        { t: "report", ts: at(90), id: "task-1", status: "completed", cost },
      ]),
    );
    const root = fs.realpathSync.native(proj).split(path.sep).join("/"),
      candidate = { model: "opus", effort: "low", harness: "claude-code", budget: "a" };
    h.write(
      ".agent-pm-kit/routing/log.jsonl",
      jsonl([
        { v: 1, type: "dispatch", t: now + 21, task: "w1", kind: "bounded", candidate, chain: [], session: "pm-session", src: "hook", project: root, id: "task-1" },
        { v: 1, type: "outcome", t: now + 100, task: "w1", candidate, outcome: "done", first: true, project: root },
      ]),
    );
    const r = call(h, "--cwd", proj, "--json");
    assert.equal(r.rc, 0, r.err);
    const [d] = JSON.parse(r.out);
    assert.deepEqual([d.A.tok, d.shared, d.B_chars, d.C1.tok, d.I.tok, d.calls, Math.round(d.wall_s), d.D.tok, d.running], [230_000, 0, brief.length, 50_000, 50_000, 1, 11, 835_000, false]);
    assert.deepEqual([d.kind, d.outcome, d.candidate?.effort], ["bounded", "done", "low"]);
    const shown = () => call(h, "--cwd", proj, "--id", "task-1").out;
    assert.match(shown(), /^cost w1 .*I 1r 50K 6% \| E 1r 700K 84%/);
    fs.rmSync(worker);
    assert.match(shown(), /! stored/);
  }));

test("dispatch_cost: bad usage is 2", () =>
  withHome((h) => {
    for (const args of [["--brief-file", "x"], ["--id", "a", "--transcript", "b"], ["--nope"]]) assert.equal(call(h, ...args).rc, 2, args.join(" "));
  }));

test("cost.test_re: a runner of tests, in Python or Node; reading a test file is none", () => {
  const { value } = JSON.parse(fs.readFileSync(new URL("../../skills/delegation-orchestrator/config.defaults.json", import.meta.url), "utf8"))["cost.test_re"],
    re = new RegExp(value);
  for (const run of ["uv run tests/test_x.py", "python -m pytest -q", "python3 a.py --selftest", "node --test tests/", "node tools/test_plugin.mjs a.mjs", "cd x && node tests/test_a.mjs"]) assert.ok(re.test(run), run);
  for (const other of ["cat tests/test_x.mjs", "sed -n 1,9p tests/test_x.py", "node tools/build_plugin.ts; cat test_a.mjs"]) assert.ok(!re.test(other), other);
});
