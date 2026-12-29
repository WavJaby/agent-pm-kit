// SPDX-License-Identifier: MIT
// dispatch_cost: stages, anomalies and block of a worker transcript, and the per-dispatch parts. Black-box through tests/tool.mjs on synthetic transcripts with hand-counted stages; thresholds come from config.defaults.json.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { costBlock, workerAnalysis } from "../../lib/quota/dispatch-cost.ts";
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
const stageTimes = (c) => Object.fromEntries(Object.entries(c.stages).map(([s, a]) => [s, a && [a.model_s, a.wait_s]]));
const sumStageS = (c) => Object.values(c.stages).reduce((s, a) => s + (a ? a.model_s + a.wait_s : 0), 0);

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
  assert.deepEqual(stageTimes(c), { I: [37, 4], E: [27, 3], T: null, G: [36, 4], W: [9, 1] });
  assert.deepEqual([c.total.n, c.total.tok, c.total.model_s, c.total.wait_s, sumStageS(c), c.wall_I, c.anoms, c.notes], [12, 78_000, 109, 12, 121, 50, [], ['E@5 "first edit"']]);
  assert.ok(Math.abs(c.total.usd - 0.312) < 1e-9); // 78K input tokens at $4 / MTok
});

test("dispatch_cost: the block is one stage line, then the largest results, slowest commands, anomalies and notes", () =>
  withHome((h) => {
    const lines = ofRows(h, transcript(MAIN), BRIEF).out.trim().split(/\r?\n/);
    assert.equal(lines[0], "cost w (implementer, claude-opus-5-5, 12 resp, D 78K, $0.31, 2.0 min (wait 0.2)): I 4r 10K 13% 0.7m (wait 0.1m) | E 3r 23K 29% 0.5m (wait 0.1m) | T - | G 4r 34K 44% 0.7m (wait 0.1m) | W 1r 11K 14% 0.2m (wait 0.0m)");
    assert.deepEqual(lines.slice(1), ["top: Read a.py 0K ch (I, ~0K re-read)", "slow: bash gate.sh 1s; cat w-state.md 1s; git commit -m x 1s", 'notes: E@5 "first edit"']);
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
    assert.match(shown(), /^cost w1 .*I 1r 50K 6% 0\.0m \(wait 0\.0m\) \| E 1r 700K 84% 0\.2m \(wait 0\.0m\)/);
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

// Codex: a response = its code-mode call, its usage record, the items it ran, its output (the order of a live rollout).
const ran = (command, chars = 0) => ({ type: "CommandExecution", id: `i${command.length}`, command: ["pwsh", "-Command", command], aggregated_output: "x".repeat(chars) }),
  changed = (file_path) => ({ type: "FileChange", id: "f", changes: { [file_path]: { type: "update" } } });
const codexRollout = (responses, brief = BRIEF) => {
  const rows = [
    { timestamp: iso(0), type: "session_meta", payload: { id: "cx-w", cwd: "/wt" } },
    { timestamp: iso(0), type: "turn_context", payload: { turn_id: "turn", model: "gpt-6.2-sol" } },
    { timestamp: iso(0), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: brief }] } },
  ];
  responses.forEach(([tok, items], k) => {
    const at = iso(10 * (k + 1));
    rows.push({ timestamp: at, type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: `c${k}`, input: 'text(await tools.exec_command({cmd: "..."}))' } });
    rows.push({ timestamp: at, type: "token_usage_record", payload: { turn_id: "turn", response_id: `resp${k}`, usage: { input_tokens: tok, cached_input_tokens: 0, output_tokens: 0 } } });
    for (const item of items) rows.push({ timestamp: at, type: "event_msg", payload: { type: "item_completed", item } });
    rows.push({ timestamp: at, type: "response_item", payload: { type: "custom_tool_call_output", call_id: `c${k}`, output: [{ type: "input_text", text: "done" }] } });
  });
  return jsonl(rows);
};

test("dispatch_cost: a Codex worker's stages come from its rollout; its reads and output sizes are named gaps", () =>
  withHome((h) => {
    const file = h.write(
      "rollout.jsonl",
      codexRollout([
        [1000, [ran("ls", 10)]],
        [2000, [changed("a.py")]],
        [3000, [ran(GATE)]],
        [4000, [ran("git commit -m x")]],
      ]),
    );
    const c = workerAnalysis("codex", file);
    assert.deepEqual(figures(c), { I: [1, 1000, 1], E: [2, 6000, 2], T: null, G: [1, 3000, 1], W: null });
    assert.deepEqual([c.platform, c.role, c.total.n, c.total.tok, c.wall_I, c.anoms], ["codex", "implementer", 4, 10_000, 20, []]);
    assert.ok(Math.abs(c.total.usd - 0.02) < 1e-9); // 10K input tokens at $2 / MTok (gpt-6.2-sol)
    assert.ok(
      c.gaps.some((g) => g.startsWith("no Read tool")),
      c.gaps.join(),
    );
  }));

// Antigravity: one gen_metadata row per model call; one PLANNER_RESPONSE per call in the brain transcript.
const varint = (n) => {
  let v = BigInt(n);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return Buffer.from(out);
};
const pbV = (f, n) => Buffer.concat([varint((f << 3) | 0), varint(n)]);
const pbB = (f, buf) => {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, "utf8");
  return Buffer.concat([varint((f << 3) | 2), varint(b.length), b]);
};
const pbGen = (model, [inp, out, cached], stepIndices = []) => Buffer.concat([pbB(1, Buffer.concat([pbB(19, model), pbB(4, Buffer.concat([pbV(2, inp), pbV(3, out), pbV(5, cached), pbV(6, 24)]))])), ...(stepIndices.length ? [pbB(2, Buffer.concat(stepIndices.map(varint)))] : [])]);
/** A conversation database with the prompt and one model call per tokens triple; steps: the planner steps' tool calls, written as the transcript. */
function agyConversation(h, id, calls, steps) {
  const db = path.join(h.home, ".gemini", "antigravity-cli", "conversations", `${id}.db`);
  fs.mkdirSync(path.dirname(db), { recursive: true });
  const d = new DatabaseSync(db);
  d.exec("create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
  d.prepare("insert into steps values (0, 14, ?, ?, 0)").run(pbB(1, pbV(1, T0 / 1000)), pbB(19, pbB(2, BRIEF)));
  calls.forEach((tokens, k) => {
    d.prepare("insert into steps values (?, 15, ?, null, 0)").run(k + 1, pbB(1, pbV(1, T0 / 1000 + 10 * (k + 1))));
    d.prepare("insert into gen_metadata values (?, ?)").run(k, pbGen("gemini-4-neon", tokens, [k + 1]));
  });
  d.close();
  h.write(`.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl`, jsonl(steps.map((tool_calls, k) => ({ type: "PLANNER_RESPONSE", created_at: iso(10 * (k + 1)), content: "", tool_calls }))));
  return db;
}

test("dispatch_cost: an Antigravity worker's stages come from its model calls and planner steps; unaligned steps give none", () =>
  withHome((h) => {
    const calls = [
        [1000, 0, 0],
        [2000, 0, 0],
        [3000, 0, 0],
      ],
      steps = [[{ name: "run_command", args: { CommandLine: "ls" } }], [{ name: "edit_file", args: { Path: "a.py" } }], [{ name: "run_command", args: { CommandLine: GATE } }]];
    const c = workerAnalysis("antigravity", agyConversation(h, "conv-a", calls, steps));
    assert.deepEqual([figures(c), c.total.n, c.total.tok, c.anoms], [{ I: [1, 1000, 1], E: [1, 2000, 1], T: null, G: [1, 3000, 1], W: null }, 3, 6000, []]);
    assert.ok(
      c.gaps.some((g) => g.startsWith("tool output sizes")),
      c.gaps.join(),
    );
    const short = workerAnalysis("antigravity", agyConversation(h, "conv-b", calls, steps.slice(0, 2)));
    assert.deepEqual([short.stages, short.total.n, short.gaps.at(-1).startsWith("transcript not aligned")], [null, 3, true]);
  }));

test("dispatch_cost: Claude interleaved stages with pre-response wait and out-of-order timestamp add up to the span", () => {
  const rows = [
    { type: "user", timestamp: iso(0), message: { role: "user", content: BRIEF } },
    { type: "attachment", timestamp: iso(6), attachment: { type: "queued_command", prompt: "note" } },
    { type: "assistant", timestamp: iso(36), requestId: "q0", cwd: "/wt", message: { id: "m0", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [read("r0")] } },
    // out-of-order attachment at t=20 (actually happened before q0): stable sort puts it between 6 and 36, shifting pre_wait_s=6, R0.wait_s=0, R0.model_s=30 -> wait at t=20 is before R0 so pre_wait_s=20, R0.model_s=16!
    { type: "attachment", timestamp: iso(20), attachment: { type: "queued_command", prompt: "early" } },
    { type: "user", timestamp: iso(66), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "r0", content: "ok" }] } },
    { type: "assistant", timestamp: iso(96), requestId: "q1", cwd: "/wt", message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 200 }, content: [edit("e1")] } },
    { type: "user", timestamp: iso(102), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e1", content: "ok" }] } },
    { type: "assistant", timestamp: iso(132), requestId: "q2", cwd: "/wt", message: { id: "m2", model: "claude-opus-5-5", usage: { input_tokens: 300 }, content: [sh("t2", "node --test tests/x.mjs")] } },
    { type: "user", timestamp: iso(312), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] } },
    { type: "assistant", timestamp: iso(342), requestId: "q3", cwd: "/wt", message: { id: "m3", model: "claude-opus-5-5", usage: { input_tokens: 400 }, content: [edit("e3")] } },
    { type: "user", timestamp: iso(348), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e3", content: "ok" }] } },
    { type: "assistant", timestamp: iso(378), requestId: "q4", cwd: "/wt", message: { id: "m4", model: "claude-opus-5-5", usage: { input_tokens: 500 }, content: [sh("g4", GATE)] } },
    { type: "user", timestamp: iso(438), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "g4", content: "ok" }] } },
    { type: "assistant", timestamp: iso(468), requestId: "q5", cwd: "/wt", message: { id: "m5", model: "claude-opus-5-5", usage: { input_tokens: 600 }, content: [sh("w5", "cat a.py")] } },
    { type: "user", timestamp: iso(474), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "w5", content: "ok" }] } },
  ];
  const c = analyzed(rows);
  // I: pre_wait (6 + 14 = 20) + model (16) + wait (30) -> [16, 50]; E: model (30+30=60), wait (6+6=12) -> [60, 12]; T: [30, 180]; G: [30, 60]; W: [30, 6]
  assert.deepEqual(stageTimes(c), { I: [16, 50], E: [60, 12], T: [30, 180], G: [30, 60], W: [30, 6] });
  assert.equal(sumStageS(c), 474);
  assert.equal(c.total.model_s + c.total.wait_s, 474);
  assert.equal(c.wall_I, 96);
  assert.deepEqual(c.slow, ["node --test x.mjs 3.0 min", "bash gate.sh 1.0 min", "cat a.py 6s"]);
});

test("dispatch_cost: Codex interleaved stages add up to the span", () =>
  withHome((h) => {
    const rows = [
      { timestamp: iso(0), type: "session_meta", payload: { id: "cx-w", cwd: "/wt" } },
      { timestamp: iso(0), type: "turn_context", payload: { turn_id: "turn", model: "gpt-6.2-sol" } },
      { timestamp: iso(0), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: BRIEF }] } },
      // I: model 10..20 (10s), wait 20..50 (30s)
      { timestamp: iso(15), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "c0", input: "" } },
      { timestamp: iso(20), type: "token_usage_record", payload: { turn_id: "turn", response_id: "r0", usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 0 } } },
      { timestamp: iso(45), type: "event_msg", payload: { type: "item_completed", item: ran("ls", 5) } },
      { timestamp: iso(50), type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c0", output: [] } },
      // E: model 50..60 (10s), wait 60..70 (10s)
      { timestamp: iso(60), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "c1", input: "" } },
      { timestamp: iso(60), type: "token_usage_record", payload: { turn_id: "turn", response_id: "r1", usage: { input_tokens: 200, cached_input_tokens: 0, output_tokens: 0 } } },
      { timestamp: iso(70), type: "event_msg", payload: { type: "item_completed", item: changed("a.py") } },
      // T: model 70..80 (10s), wait 80..200 (120s)
      { timestamp: iso(80), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "c2", input: "" } },
      { timestamp: iso(80), type: "token_usage_record", payload: { turn_id: "turn", response_id: "r2", usage: { input_tokens: 300, cached_input_tokens: 0, output_tokens: 0 } } },
      { timestamp: iso(200), type: "event_msg", payload: { type: "item_completed", item: ran("node --test tests/x.mjs", 5) } },
      // E: model 200..210 (10s), wait 210..220 (10s)
      { timestamp: iso(210), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "c3", input: "" } },
      { timestamp: iso(210), type: "token_usage_record", payload: { turn_id: "turn", response_id: "r3", usage: { input_tokens: 400, cached_input_tokens: 0, output_tokens: 0 } } },
      { timestamp: iso(220), type: "event_msg", payload: { type: "item_completed", item: changed("a.py") } },
      // G: model 220..230 (10s), wait 230..290 (60s)
      { timestamp: iso(230), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "c4", input: "" } },
      { timestamp: iso(230), type: "token_usage_record", payload: { turn_id: "turn", response_id: "r4", usage: { input_tokens: 500, cached_input_tokens: 0, output_tokens: 0 } } },
      { timestamp: iso(290), type: "event_msg", payload: { type: "item_completed", item: ran(GATE, 5) } },
      // W: model 290..300 (10s), wait 300..305 (5s)
      { timestamp: iso(300), type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "c5", input: "" } },
      { timestamp: iso(300), type: "token_usage_record", payload: { turn_id: "turn", response_id: "r5", usage: { input_tokens: 600, cached_input_tokens: 0, output_tokens: 0 } } },
      { timestamp: iso(305), type: "event_msg", payload: { type: "task_complete" } },
    ];
    const c = workerAnalysis("codex", h.write("cx-interleaved.jsonl", jsonl(rows)));
    assert.deepEqual(stageTimes(c), { I: [20, 30], E: [20, 20], T: [10, 120], G: [10, 60], W: [10, 5] });
    assert.equal(sumStageS(c), 305);
    assert.equal(c.total.model_s + c.total.wait_s, 305);
    assert.equal(c.wall_I, 60);
    assert.deepEqual(c.slow, ["node --test x.mjs 2.0 min", "bash gate.sh 1.0 min", "ls 25s"]);
  }));

test("dispatch_cost: Antigravity with more steps than calls uses gen_metadata field 2 and interleaved stages add up to the span", () =>
  withHome((h) => {
    const id = "conv-steps",
      db = path.join(h.home, ".gemini", "antigravity-cli", "conversations", `${id}.db`);
    fs.mkdirSync(path.dirname(db), { recursive: true });
    const d = new DatabaseSync(db);
    d.exec("create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
    const addStep = (idx, type, tSec, payload = null) => d.prepare("insert into steps values (?, ?, ?, ?, 0)").run(idx, type, pbB(1, pbV(1, T0 / 1000 + tSec)), payload);
    addStep(0, 14, 0, pbB(19, pbB(2, BRIEF)));
    addStep(1, 3, 6); // SYSTEM_MESSAGE pre-response wait (+6s -> I)
    addStep(2, 15, 36); // call 0 (I): model 30s
    addStep(3, 4, 66); // GENERIC: wait 30s
    addStep(4, 15, 96); // call 1 (E): model 30s
    addStep(5, 4, 102); // GENERIC: wait 6s
    addStep(6, 15, 132); // call 2 (T): model 30s
    addStep(7, 4, 312); // GENERIC: wait 180s
    addStep(8, 15, 342); // call 3 (E): model 30s
    addStep(9, 4, 348); // GENERIC: wait 6s
    addStep(10, 15, 378); // call 4 (G): model 30s
    addStep(11, 4, 438); // GENERIC: wait 60s
    addStep(12, 15, 468); // call 5 (W): model 30s
    addStep(13, 4, 474); // GENERIC: wait 6s
    [2, 4, 6, 8, 10, 12].forEach((stepIdx, k) => {
      d.prepare("insert into gen_metadata values (?, ?)").run(k, pbGen("gemini-4-neon", [1000 * (k + 1), 0, 0], [stepIdx]));
    });
    d.close();
    const tr = [
      { type: "USER_INPUT", step_index: 0, created_at: iso(0), content: BRIEF },
      { type: "SYSTEM_MESSAGE", step_index: 1, created_at: iso(6), content: "hook" },
      { type: "PLANNER_RESPONSE", step_index: 2, created_at: iso(36), content: "", tool_calls: [{ name: "read_file", args: { Path: "a.py" } }] },
      { type: "GENERIC", step_index: 3, created_at: iso(66), content: "ok" },
      { type: "PLANNER_RESPONSE", step_index: 4, created_at: iso(96), content: "", tool_calls: [{ name: "edit_file", args: { Path: "a.py" } }] },
      { type: "GENERIC", step_index: 5, created_at: iso(102), content: "ok" },
      { type: "PLANNER_RESPONSE", step_index: 6, created_at: iso(132), content: "", tool_calls: [{ name: "run_command", args: { CommandLine: "node --test tests/x.mjs" } }] },
      { type: "GENERIC", step_index: 7, created_at: iso(312), content: "ok" },
      { type: "PLANNER_RESPONSE", step_index: 8, created_at: iso(342), content: "", tool_calls: [{ name: "edit_file", args: { Path: "a.py" } }] },
      { type: "GENERIC", step_index: 9, created_at: iso(348), content: "ok" },
      { type: "PLANNER_RESPONSE", step_index: 10, created_at: iso(378), content: "", tool_calls: [{ name: "run_command", args: { CommandLine: GATE } }] },
      { type: "GENERIC", step_index: 11, created_at: iso(438), content: "ok" },
      { type: "PLANNER_RESPONSE", step_index: 12, created_at: iso(468), content: "", tool_calls: [{ name: "run_command", args: { CommandLine: "cat a.py" } }] },
      { type: "GENERIC", step_index: 13, created_at: iso(474), content: "ok" },
    ];
    h.write(`.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl`, jsonl(tr));
    const c = workerAnalysis("antigravity", db);
    assert.deepEqual(stageTimes(c), { I: [30, 36], E: [60, 12], T: [30, 180], G: [30, 60], W: [30, 6] });
    assert.equal(sumStageS(c), 474);
    assert.equal(c.total.model_s + c.total.wait_s, 474);
    assert.equal(c.wall_I, 96);
    assert.deepEqual(c.slow, ["node --test x.mjs 3.0 min", "bash gate.sh 1.0 min", "cat a.py 6s"]);

    // Missing gen_metadata field 2 falls back to previous call / conversation start and adds a gap
    const d2 = new DatabaseSync(db);
    d2.prepare("delete from gen_metadata").run();
    d2.prepare("insert into gen_metadata values (0, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0])); // no field 2 -> start (0)
    d2.prepare("insert into gen_metadata values (1, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0], [4])); // step 4 (96)
    d2.prepare("insert into gen_metadata values (2, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0])); // no field 2 -> prev (96)
    d2.prepare("insert into gen_metadata values (3, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0], [8]));
    d2.prepare("insert into gen_metadata values (4, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0], [10]));
    d2.prepare("insert into gen_metadata values (5, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0], [12]));
    d2.close();
    const cNoF2 = workerAnalysis("antigravity", db);
    assert.ok(
      cNoF2.gaps.some((g) => g.includes("no step timestamp")),
      cNoF2.gaps.join(),
    );
  }));

test("dispatch_cost: background commands count until completion notice and multi-call gaps name their first command", () =>
  withHome((h) => {
    // Claude: Bash moved to background at t=12, completes at t=190 (180s); parallel Bash calls in one user record count first only.
    const claudeRows = [
      { type: "user", timestamp: iso(0), message: { role: "user", content: BRIEF } },
      { type: "assistant", timestamp: iso(10), requestId: "q0", cwd: "/wt", message: { id: "m0", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [sh("bg", "node tools/slow.mjs")] } },
      { type: "user", timestamp: iso(12), toolUseResult: { backgroundTaskId: "b1" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "bg", content: "running" }] } },
      { type: "assistant", timestamp: iso(20), requestId: "q1", cwd: "/wt", message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [sh("p1", "first-cmd"), sh("p2", "second-cmd")] } },
      {
        type: "user",
        timestamp: iso(50),
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "p1", content: "ok" },
            { type: "tool_result", tool_use_id: "p2", content: "ok" },
          ],
        },
      },
      { type: "user", timestamp: iso(190), origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>" } },
    ];
    const cc = analyzed(claudeRows);
    assert.deepEqual(cc.slow, ["node slow.mjs 3.0 min", "first-cmd 30s"]);

    // Antigravity: run_command -> GENERIC background notice -> SYSTEM_MESSAGE sender=task-9
    const id = "conv-bg",
      db = path.join(h.home, ".gemini", "antigravity-cli", "conversations", `${id}.db`);
    fs.mkdirSync(path.dirname(db), { recursive: true });
    const d = new DatabaseSync(db);
    d.exec("create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
    d.prepare("insert into steps values (0, 14, ?, ?, 0)").run(pbB(1, pbV(1, T0 / 1000)), pbB(19, pbB(2, BRIEF)));
    d.prepare("insert into steps values (1, 15, ?, null, 0)").run(pbB(1, pbV(1, T0 / 1000 + 10)));
    d.prepare("insert into steps values (3, 15, ?, null, 0)").run(pbB(1, pbV(1, T0 / 1000 + 20)));
    d.prepare("insert into gen_metadata values (0, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0], [1]));
    d.prepare("insert into gen_metadata values (1, ?)").run(pbGen("gemini-4-neon", [1000, 0, 0], [3]));
    d.close();
    h.write(
      `.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl`,
      jsonl([
        { type: "USER_INPUT", step_index: 0, created_at: iso(0), content: BRIEF },
        { type: "PLANNER_RESPONSE", step_index: 1, created_at: iso(10), content: "", tool_calls: [{ name: "run_command", args: { CommandLine: "node tools/bg.mjs" } }] },
        { type: "GENERIC", step_index: 2, created_at: iso(12), content: "Tool is running as a background task with task id: task-9" },
        { type: "PLANNER_RESPONSE", step_index: 3, created_at: iso(20), content: "", tool_calls: [{ name: "edit_file", args: { Path: "a.py" } }] },
        { type: "SYSTEM_MESSAGE", step_index: 4, created_at: iso(190), content: "[Message] sender=task-9 finished" },
      ]),
    );
    const ca = workerAnalysis("antigravity", db);
    assert.deepEqual(ca.slow, ["node bg.mjs 3.0 min"]);
  }));

test("dispatch_cost: background command completion notice attributes wait to the starting T response across an empty response", () =>
  withHome((h) => {
    // Claude: E[10,2] -> T starts bg at 20, notice at 22 -> empty E at 30 (+8m) -> task-notification at 210 (+180w -> T) -> G[10,10]
    const claudeRows = [
      { type: "user", timestamp: iso(0), message: { role: "user", content: BRIEF } },
      { type: "assistant", timestamp: iso(10), requestId: "q0", cwd: "/wt", message: { id: "m0", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [edit("e0")] } },
      { type: "user", timestamp: iso(12), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "e0", content: "ok" }] } },
      { type: "assistant", timestamp: iso(20), requestId: "q1", cwd: "/wt", message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 200 }, content: [sh("t1", "node tools/test_plugin.mjs plugins/agent-pm-kit/tests/test_a.mjs")] } },
      { type: "user", timestamp: iso(22), toolUseResult: { backgroundTaskId: "b1" }, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "running" }] } },
      { type: "assistant", timestamp: iso(30), requestId: "q2", cwd: "/wt", message: { id: "m2", model: "claude-opus-5-5", usage: { input_tokens: 300 }, content: [] } },
      { type: "user", timestamp: iso(210), origin: { kind: "task-notification" }, message: { role: "user", content: "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>" } },
      { type: "assistant", timestamp: iso(220), requestId: "q3", cwd: "/wt", message: { id: "m3", model: "claude-opus-5-5", usage: { input_tokens: 400 }, content: [sh("g3", GATE)] } },
      { type: "user", timestamp: iso(230), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "g3", content: "ok" }] } },
    ];
    const cc = analyzed(claudeRows);
    assert.deepEqual(stageTimes(cc), { I: null, E: [18, 2], T: [8, 182], G: [10, 10], W: null });
    assert.equal(sumStageS(cc), 230);
    assert.equal(cc.total.model_s + cc.total.wait_s, 230);

    // Antigravity: same timeline with GENERIC background notice at 22, empty PLANNER_RESPONSE at 30, SYSTEM_MESSAGE at 210
    const id = "conv-bg-owner",
      db = path.join(h.home, ".gemini", "antigravity-cli", "conversations", `${id}.db`);
    fs.mkdirSync(path.dirname(db), { recursive: true });
    const d = new DatabaseSync(db);
    d.exec("create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
    const addStep = (idx, type, tSec, payload = null) => d.prepare("insert into steps values (?, ?, ?, ?, 0)").run(idx, type, pbB(1, pbV(1, T0 / 1000 + tSec)), payload);
    addStep(0, 14, 0, pbB(19, pbB(2, BRIEF)));
    addStep(1, 15, 10);
    addStep(3, 15, 20);
    addStep(5, 15, 30);
    addStep(7, 15, 220);
    [1, 3, 5, 7].forEach((stepIdx, k) => {
      d.prepare("insert into gen_metadata values (?, ?)").run(k, pbGen("gemini-4-neon", [1000 * (k + 1), 0, 0], [stepIdx]));
    });
    d.close();
    h.write(
      `.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl`,
      jsonl([
        { type: "USER_INPUT", step_index: 0, created_at: iso(0), content: BRIEF },
        { type: "PLANNER_RESPONSE", step_index: 1, created_at: iso(10), content: "", tool_calls: [{ name: "edit_file", args: { Path: "a.py" } }] },
        { type: "GENERIC", step_index: 2, created_at: iso(12), content: "ok" },
        {
          type: "PLANNER_RESPONSE",
          step_index: 3,
          created_at: iso(20),
          content: "",
          tool_calls: [
            { name: "read_file", args: { Path: "a.py" } },
            { name: "run_command", args: { CommandLine: "node tools/test_plugin.mjs plugins/agent-pm-kit/tests/test_a.mjs" } },
          ],
        },
        { type: "GENERIC", step_index: 4, created_at: iso(21), content: "ok" },
        { type: "GENERIC", step_index: 4, created_at: iso(22), content: "Tool is running as a background task with task id: bg-1" },
        { type: "PLANNER_RESPONSE", step_index: 5, created_at: iso(30), content: "waiting", tool_calls: [] },
        { type: "SYSTEM_MESSAGE", step_index: 6, created_at: iso(210), sender: "bg-1", content: "[Message] sender=bg-1 finished" },
        { type: "PLANNER_RESPONSE", step_index: 7, created_at: iso(220), content: "", tool_calls: [{ name: "run_command", args: { CommandLine: GATE } }] },
        { type: "GENERIC", step_index: 8, created_at: iso(230), content: "ok" },
      ]),
    );
    const ca = workerAnalysis("antigravity", db);
    assert.deepEqual(stageTimes(ca), { I: null, E: [18, 2], T: [8, 182], G: [10, 10], W: null });
    assert.equal(sumStageS(ca), 230);
    assert.equal(ca.total.model_s + ca.total.wait_s, 230);
  }));

test("dispatch_cost: slow command reminder is absent at threshold, present above it, follows project override, and old ledger wall rows render safely", () =>
  withHome((h) => {
    const proj = path.join(h.home, "my-proj");
    fs.mkdirSync(proj, { recursive: true });
    const makeRows = (durS, repeat = 1) => {
      const out = [{ type: "user", timestamp: iso(0), message: { role: "user", content: BRIEF } }];
      let t = 10;
      for (let i = 0; i < repeat; i++) {
        const d = i === 0 ? durS : 60;
        out.push({ type: "assistant", timestamp: iso(t), requestId: `q${i}`, cwd: proj, message: { id: `m${i}`, model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [sh(`c${i}`, `node tools/test_plugin.mjs plugins/agent-pm-kit/tests/slow.mjs --case ${i}`)] } });
        t += d;
        out.push({ type: "user", timestamp: iso(t), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `c${i}`, content: "ok" }] } });
        t += 10;
      }
      out.push({ type: "assistant", timestamp: iso(t), requestId: "qe", cwd: proj, message: { id: "me", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [edit("e1")] } });
      out.push({ type: "assistant", timestamp: iso(t + 10), requestId: "qg", cwd: proj, message: { id: "mg", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [sh("g1", GATE)] } });
      return out;
    };
    const thresh = cfg("slow_cmd_min") * 60;
    const atLimit = ofRows(h, makeRows(thresh), BRIEF, "--json");
    assert.equal(
      JSON.parse(atLimit.out).anoms.some((a) => a.startsWith("slow command:")),
      false,
    );

    const overLimit = ofRows(h, makeRows(14 * 60, 3), BRIEF, "--json");
    const cOver = JSON.parse(overLimit.out);
    const slowAnoms = cOver.anoms.filter((a) => a.startsWith("slow command:"));
    assert.equal(slowAnoms.length, 1);
    assert.match(slowAnoms[0], /^slow command: node test_plugin\.mjs slow\.mjs --case 0 14 min \(> 10\): see references\/slow-checks\.md of skill delegation-orchestrator; really needs that long -> node ".*config\.mjs" set "cost\.slow_cmd_min_project\.[^"]+" <min>$/);
    assert.ok(cOver.slow[0].includes("14.0 min (x3, 16.0 min)"), cOver.slow[0]);

    // Two commands sharing a long path prefix keep their distinct filenames after shortening
    const twoSlow = analyzed([
      { type: "user", timestamp: iso(0), message: { role: "user", content: BRIEF } },
      { type: "assistant", timestamp: iso(10), requestId: "q0", cwd: proj, message: { id: "m0", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [sh("s1", "node tools/test_plugin.mjs plugins/agent-pm-kit/tests/test_notes_stop.mjs")] } },
      { type: "user", timestamp: iso(190), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "s1", content: "ok" }] } },
      { type: "assistant", timestamp: iso(200), requestId: "q1", cwd: proj, message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 100 }, content: [sh("s2", "node tools/test_plugin.mjs plugins/agent-pm-kit/tests/test_quota_store.mjs")] } },
      { type: "user", timestamp: iso(320), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "s2", content: "ok" }] } },
    ]);
    assert.deepEqual(twoSlow.slow, ["node test_plugin.mjs test_notes_stop.mjs 3.0 min", "node test_plugin.mjs test_quota_store.mjs 2.0 min"]);

    // Project override: 20 min suppresses 14 min, fires at 21 min with (> 20)
    h.write(".agent-pm-kit/delegation-orchestrator/config.json", { "cost.slow_cmd_min_project": { [proj.split(path.sep).join("/")]: 20 } });
    const underProj = ofRows(h, makeRows(14 * 60), BRIEF, "--json");
    assert.equal(
      JSON.parse(underProj.out).anoms.some((a) => a.startsWith("slow command:")),
      false,
    );
    const overProj = ofRows(h, makeRows(21 * 60), BRIEF, "--json");
    assert.match(
      JSON.parse(overProj.out).anoms.find((a) => a.startsWith("slow command:")),
      /21 min \(> 20\)/,
    );

    // Old ledger report row holding `wall`
    const oldCost = {
      role: "implementer",
      model: "m",
      platform: "claude",
      total: { n: 2, tok: 1000, usd: 0.5 },
      stages: { I: { n: 1, tok: 500, usd: 0.25, calls: 1, ctx: [500, 500], wall: 10 }, E: { n: 1, tok: 500, usd: 0.25, calls: 1, ctx: [500, 500], wall: 20 }, T: null, G: null, W: null },
      wall_I: 10,
      anoms: [],
      top: [],
      notes: [],
    };
    const rendered = costBlock("old-worker", oldCost);
    assert.equal(rendered, "cost old-worker (implementer, m, 2 resp, D 1K, $0.50): I 1r 1K 50% | E 1r 1K 50% | T - | G - | W -");
  }));
