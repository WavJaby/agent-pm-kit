// SPDX-License-Identifier: MIT
// context_usage: size, band, extension and the PM's state lines from transcripts under a temp home, black-box through tests/tool.mjs. Shipped bands (opus, thousand tokens): 285 / 315 / 333.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { withHome } from "../harness.mjs";
import { tool } from "../tool.mjs";

const A = "aaaaaaaa-session-a", B = "bbbbbbbb-session-b", CX = "11111111-1111-4111-8111-111111111111", AGY = "44444444-4444-4444-8444-444444444444", THREAD = "0e69b4ff-1111-4222-8333-444455556666";
const ST = ".agent-pm-kit", nowS = () => Date.now() / 1000, iso = (t) => new Date(t * 1000).toISOString(), jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const reply = (tokens, more = {}) => ({ type: "assistant", isSidechain: false, message: { model: "claude-opus-5-5", stop_reason: "end_turn", usage: { input_tokens: 1, cache_read_input_tokens: tokens - 1, cache_creation_input_tokens: 0 } }, ...more });
const talk = (tokens, prompt = "plan the release") => [{ type: "user", message: { role: "user", content: prompt } }, reply(tokens)];
const boundary = (t, isSidechain = false) => ({ type: "system", subtype: "compact_boundary", isSidechain, timestamp: iso(t), compactMetadata: { trigger: "manual", preTokens: 90_000, postTokens: 9_000 } });

/** Temp home with ~/.claude and ~/.claude-x; the project at work/proj. */
function scene(fn) {
  withHome((h) => {
    const cwd = path.join(h.home, "work", "proj"), key = cwd.replace(/[^A-Za-z0-9]/g, "-"); // Claude Code's project dir name
    fs.mkdirSync(cwd, { recursive: true });
    for (const c of [".claude", ".claude-x"]) h.write(`${c}/.claude.json`, "{}");
    const put = (rel, rows, age = 60) => { const f = h.write(rel, jsonl(rows)); fs.utimesSync(f, nowS() - age, nowS() - age); return f; };
    const session = (id, rows, { cfg = ".claude", age } = {}) => put(`${cfg}/projects/${key}/${id}.jsonl`, rows, age);
    const raw = (args, env = {}) => {
      const [cmd, ...pre] = tool("context_usage"), e = { ...process.env, HOME: h.home, USERPROFILE: h.home, CODEX_HOME: "", ...env };
      for (const k of ["CLAUDE_CONFIG_DIR", "T3CODE_THREAD_ID"]) if (!(k in env)) delete e[k];
      const r = spawnSync(cmd, [...pre, "--cwd", cwd, ...args], { env: e, encoding: "utf8" });
      return { rc: r.status, err: r.stderr.trim(), out: r.stdout.replaceAll("\r", "") };
    };
    const ctx = (args, env) => { const r = raw(args, env); assert.equal(r.rc, 0, r.err); return r.out.trimEnd(); };
    const parent = (id, env) => ctx(["--state", "--session", id], env).split("\n")[0];
    fn({ h, cwd, put, session, raw, ctx, parent, extensions: () => JSON.parse(fs.readFileSync(path.join(h.state, "context-extend.json"), "utf8")) });
  });
}

test("the newest session of any config dir, a named one, one from a subdirectory, and CLAUDE_CONFIG_DIR first", () => scene(({ h, cwd, session, ctx, parent }) => {
  session(A, talk(90_000), { age: 600 });
  const b = session(B, talk(120_000), { cfg: ".claude-x" });
  assert.match(ctx(["--state"]).split("\n")[0], /^parent bbbbbbbb ctx 120K \(written 1m ago\) band: normal$/);
  assert.match(parent(A), /^parent aaaaaaaa ctx 90K \(written 10m ago\) band: normal$/);
  const sub = path.join(cwd, "a", "b");
  fs.mkdirSync(sub, { recursive: true });
  assert.match(ctx(["--state", "--cwd", sub, "--transcript", path.join(path.dirname(b), "gone", `${B}.jsonl`)]), /^parent bbbbbbbb ctx 120K /);
  session(A, talk(70_000), { cfg: ".claude-x" });
  assert.match(parent(A, { CLAUDE_CONFIG_DIR: path.join(h.home, ".claude-x") }), / ctx 70K /);
  assert.deepEqual(ctx(["--active", "60"]).split("\n").map((l) => l.split(/ +/).slice(0, 3).join(" ")), ["bbbbbbbb 120,000 12.0%", "aaaaaaaa 90,000 9.0%", "aaaaaaaa 70,000 7.0%"]);
}));

test("bands: scope, land, stop at the shipped thresholds; a T3 PM gets the calls, a worker thread and t3: false do not; off drops the band", () => scene(({ h, session, parent }) => {
  const at = (tokens, env) => { session(A, talk(tokens)); return parent(A, env).split(" band: ")[1]; };
  assert.equal(at(284_999), "normal");
  assert.match(at(285_000), /^285K: scope: /);
  assert.match(at(315_000), /^315K: land: .*`context_usage\.mjs --extend K`/);
  assert.match(at(333_000), new RegExp(`^333K: stop: run \`docs_state\\.py show --clean --session ${A}\`; clean -> tell the manager once`));
  assert.match(at(333_000, { T3CODE_THREAD_ID: THREAD }), new RegExp(`^333K: stop: queue /compact now .* threadId ${THREAD}, message \`/compact\``));
  assert.match(at(333_000, { T3CODE_THREAD_ID: "thread:delegated-task:x" }), /stop: run /);
  h.write(`${ST}/setup.json`, { t3: false });
  assert.match(at(333_000, { T3CODE_THREAD_ID: THREAD }), /stop: run /);
  h.write(`${ST}/delegation-orchestrator/config.json`, { "context.bands_k": { opus: "off" } });
  assert.equal(at(333_000), undefined);
}));

test("--extend: normal below K, the stop rule from K, off clears; refused at or below the context; a main-thread compaction ends it, a subagent's does not", () => scene(({ session, raw, ctx, parent, extensions }) => {
  const f = session(A, talk(90_000));
  for (const k of ["90", "0", "x"]) assert.deepEqual([raw(["--extend", k, "--session", A]).rc, raw(["--extend", k, "--session", A]).err.split("\n").length], [2, 1], k);
  assert.match(ctx(["--extend", "100"]), /^extension of aaaaaaaa set to 100K/); // no --session: the one --state names
  assert.match(parent(A), / band: normal \(extended to 100K by the PM\)$/);
  fs.appendFileSync(f, jsonl([boundary(nowS() + 60, true)]));
  assert.match(parent(A), /extended to 100K/);
  fs.appendFileSync(f, jsonl([reply(120_000)]));
  assert.match(parent(A), / band: 100K: extension 100K reached: stop: run /);
  fs.appendFileSync(f, jsonl([boundary(nowS() + 60)]));
  assert.match(parent(A), / ctx 9K .* band: normal$/); // the compaction's size, and the extension is over
  session(B, talk(50_000));
  ctx(["--extend", "200", "--session", B]);
  assert.deepEqual(Object.keys(extensions()), [B]); // the write drops the ended one
  ctx(["--extend", "off", "--session", B]);
  assert.deepEqual(extensions(), {});
}));

test("a native subagent: its own size and its own extension, by agent id", () => scene(({ session, put, raw, ctx }) => {
  const f = session(A, talk(90_000)), rel = path.join(path.dirname(f), A, "subagents", "agent-w1.jsonl");
  fs.mkdirSync(path.dirname(rel), { recursive: true });
  fs.writeFileSync(rel, jsonl([reply(150_000, { isSidechain: true })]));
  assert.equal(raw(["--extend", "150", "--session", "w1"]).err, "refused: w1 is at 150K already; --extend 150K must be above that");
  ctx(["--extend", "200", "--session", "w1"]);
  const of = (...a) => { const r = JSON.parse(ctx(["--json", "--session", A, ...a])); return [r.tokens, r.extend]; };
  assert.deepEqual([of("--agent", "w1"), of()], [[150_000, 200], [90_000, null]]);
  fs.appendFileSync(rel, jsonl([boundary(nowS() + 60, true)]));
  assert.deepEqual(of("--agent", "w1"), [150_000, null]);
  assert.equal(raw(["--json", "--session", A, "--agent", "none"]).rc, 1);
}));

test("--state: workers by brief or session-acct thread, one child line per task; ledger dispatches running or reported, ten lines at most", () => scene(({ h, cwd, session, ctx }) => {
  const sender = '[T3 Code: the agent in T3 thread "pm-1" sent this message, not the user.]\n\n', now = nowS();
  session(A, talk(40_000, `${sender}Review the plan.`)); // sender line without a brief: a PM
  session("dddddddd-w", talk(30_000, `${sender}Role: implementer\nTask: notes\n\nWrite.`), { age: 30 });
  session("eeeeeeee-w", talk(50_000), { age: 1200 });
  h.write(`${ST}/session-acct.jsonl`, jsonl([{ t: now - 3000, session_id: "eeeeeeee-w", acct: "abcdef0123456789", cfg: ".claude", thread: "thread:delegated-task:run12345" }, { t: now - 3000, session_id: A, acct: "fedcba9876543210", cfg: ".claude", thread: "" }]));
  fs.mkdirSync(path.join(cwd, "docs", ".agent"), { recursive: true });
  const ledger = (rows) => fs.writeFileSync(path.join(cwd, "docs", ".agent", ".ledger.jsonl"), jsonl(rows)), d = (id, age, more = {}) => ({ t: "dispatch", ts: iso(now - age), session: A, id, task: id, nodes: [], ...more });
  const lines = (kind) => ctx(["--state"]).split("\n").filter((l) => l.startsWith(kind));
  ledger([d("node:run12345", 125, { thread: "thread:delegated-task:run12345", task: "impl", nodes: ["G1", "G2"], model: "m1" }), d("audit001", 3600), { t: "report", ts: iso(now - 605), id: "audit001", status: "completed" }, d("lost0001", 72_005), d("old00001", 72_000), { t: "report", ts: iso(now - 68_000), id: "old00001", status: "completed" }]);
  assert.match(lines("parent")[0], /^parent aaaaaaaa ctx 40K /);
  assert.deepEqual(lines("child"), ["child notes active 0m ago ctx 30K [dddddddd]", "child ? ended 20m ago ctx 50K [eeeeeeee]"]);
  assert.deepEqual(lines("worker"), ["worker impl running 2m ago m1 acct abcdef nodes G1 (+1) [run12345]", "worker lost0001 running 20h00m ago ? acct fedcba nodes - [lost0001]", "worker audit001 reported:completed 10m ago ? acct fedcba nodes - [audit001]"]);
  ledger(Array.from({ length: 12 }, (_, i) => d(`w${i}`, 60 * i + 5)));
  assert.deepEqual([lines("worker").length, lines("worker").at(-1)], [11, "worker (+2 more)"]);
}));

test("Codex and Antigravity: size, window, active list, parent line only, extension ended by a Codex compaction", () => scene(({ put, ctx, raw }) => {
  const count = (t, n) => ({ timestamp: iso(t), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: n }, model_context_window: 258_400 } } }), now = nowS();
  const cx = put(`.codex/sessions/2026/12/13/rollout-2026-12-13T10-00-00-${CX}.jsonl`, [{ timestamp: iso(now - 300), type: "turn_context", payload: { model: "gpt-5.5" } }, count(now - 100, 150_000), { timestamp: iso(now), type: "event_msg", payload: { type: "token_count", info: null } }]);
  put(`.gemini/antigravity-cli/brain/${AGY}/.system_generated/logs/transcript_full.jsonl`, [{ type: "PLANNER_RESPONSE", created_at: iso(now), model: "gemini-4-neon-low", input_tokens: 40_000, cache_read_tokens: 410_000 }, { type: "PLANNER_RESPONSE", content: "no counts" }]);
  const codex = (...a) => ctx(["--platform", "codex", ...a]), agy = (...a) => ctx(["--platform", "antigravity", ...a]);
  assert.match(codex("--session", CX), /context 150,000 \/ 258,400 = 58\.0 %\nverdict: ok/);
  assert.match(codex("--state", "--transcript", cx), /^parent 11111111 ctx 150K \(written 1m ago\) band: normal$/);
  assert.equal(codex("--active", "60"), "11111111    150,000   58.0%  gpt-5.5");
  codex("--extend", "200", "--session", CX);
  assert.equal(JSON.parse(codex("--json", "--session", CX)).extend, 200);
  fs.appendFileSync(cx, jsonl([{ timestamp: iso(now + 60), type: "compacted", payload: {} }]));
  assert.equal(JSON.parse(codex("--json", "--session", CX)).extend, null);
  assert.match(agy("--state"), /^parent 44444444 ctx 450K .* band: 333K: stop: [^\n]*$/);
  const { session, tokens, window, pct, verdict } = JSON.parse(agy("--json", "--session", AGY));
  assert.deepEqual([session, tokens, window, pct, verdict], [AGY, 450_000, null, null, "compact-now"]);
  assert.equal(raw(["--platform", "codex", "--session", "none"]).rc, 1);
}));
