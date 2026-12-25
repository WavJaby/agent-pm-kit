// SPDX-License-Identifier: MIT
// export_usage: tar.gz on stdout of the usage records under <home>/.claude/projects, names hashed, usage fields only; --since, exit codes 0 1 2. Black-box through tests/tool.mjs on a temp home.
// Expected names: first 16 hex of SHA-256 of the plain name (the module docstring), computed with Python hashlib outside the tool: -proj-a 66545049a73a730a, s1 e8bc163c82eee187, old cba06b5736faf67e, sub1 9a110419482f794c, -proj-b 0a8ff671bf05112e.
// Expected lines are written out here from the record shape in the docstring (type, timestamp, requestId, message.id/model/usage); the archive is read back by the system tar, not by the tool's own code.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import { PLUGIN, SOURCE_PLUGIN, withHome } from "../harness.mjs";
import { RUNTIME, tool } from "../tool.mjs";

const PA = "66545049a73a730a";
const PB = "0a8ff671bf05112e";
const S1 = "e8bc163c82eee187";
const OLD = "cba06b5736faf67e";
const SUB1 = "9a110419482f794c";

const USER = '{"type":"user","timestamp":"2026-11-01T10:00:00Z","message":{"role":"user","content":"secret prompt"}}';
const KEPT1_IN = '{"type":"assistant","timestamp":"2026-11-01T10:00:05Z","requestId":"req-1","cwd":"/work/secret-project","message":{"id":"msg-1","model":"model-a","usage":{"input_tokens":10,"output_tokens":5},"content":[{"type":"text","text":"reply"}]}}';
const KEPT1 = '{"type":"assistant","timestamp":"2026-11-01T10:00:05Z","requestId":"req-1","message":{"id":"msg-1","model":"model-a","usage":{"input_tokens":10,"output_tokens":5}}}';
const KEPT2 = '{"type":"assistant","timestamp":"2026-11-01T10:00:07Z","requestId":null,"message":{"id":"msg-4","model":"model-b","usage":{"output_tokens":3}}}';
const KEPT_SUB = '{"type":"assistant","timestamp":"2026-11-01T11:00:00Z","requestId":"req-9","message":{"id":"msg-9","model":"model-a","usage":{"input_tokens":7}}}';
const KEPT_OLD = '{"type":"assistant","timestamp":"2019-01-01T00:00:00Z","requestId":"req-0","message":{"id":"msg-0","model":"model-a","usage":{"input_tokens":1}}}';
const DROPPED = [
  '{"type":"assistant","timestamp":"2026-11-01T10:00:06Z","message":{"id":"msg-2","usage":{"input_tokens":1}}}', // no model
  '{"usage": broken', // not JSON
  '{"type":"assistant","message":{"id":"msg-3","model":"model-a","usage":{"input_tokens":2}}}', // no timestamp
  '["usage", 1]', // JSON, not an object
];
const PROJECTS = ".claude/projects";

function seed(h) {
  const proj = path.join(h.home, PROJECTS);
  const put = (rel, lines, mtime) => {
    const f = path.join(proj, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, lines.join("\n") + "\n");
    if (mtime) fs.utimesSync(f, mtime, mtime);
  };
  put("-proj-a/s1.jsonl", [USER, KEPT1_IN, ...DROPPED, KEPT2]);
  put("-proj-a/old.jsonl", [KEPT_OLD], new Date("2020-01-01T00:00:00Z"));
  put("-proj-a/subagents/sub1.jsonl", [KEPT_SUB]);
  put("-proj-b/s2.jsonl", [USER]);
  put("-proj-b/notes.txt", [KEPT1_IN]);
}

// Runs the tool with the temp home (raw bytes out: the archive is binary).
function exportUsage(h, args = []) {
  const [cmd, ...pre] = tool("export_usage");
  const env = { ...process.env, HOME: h.home, USERPROFILE: h.home };
  delete env.CLAUDE_CONFIG_DIR;
  const r = spawnSync(cmd, [...pre, ...args], { env });
  return { rc: r.status, out: r.stdout, err: r.stderr.toString("utf8") };
}

// Extracts the archive with the system tar; -> { relative file path: lines }.
function extract(h, archive) {
  const dir = path.join(h.home, "extracted");
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(h.home, "archive.tar.gz"), archive);
  // relative names: GNU tar reads "C:\..." as host:path
  const r = spawnSync("tar", ["-xzf", "archive.tar.gz", "-C", "extracted"], { cwd: h.home, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const files = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else files[path.relative(dir, full).split(path.sep).join("/")] = fs.readFileSync(full, "utf8").split(/\r?\n/).filter(Boolean);
    }
  };
  walk(dir);
  return files;
}

test("archive: hashed names, usage fields only, subagent layer kept, a file without usage records left out", () =>
  withHome((h) => {
    seed(h);
    const r = exportUsage(h);
    assert.equal(r.rc, 0, r.err);
    assert.match(r.err, /^export_usage: 3 session files, 4 usage records\r?\n$/);
    const got = extract(h, r.out);
    assert.deepEqual(Object.keys(got).sort(), [`${PA}/${OLD}.jsonl`, `${PA}/${S1}.jsonl`, `${PA}/subagents/${SUB1}.jsonl`].sort());
    assert.deepEqual(got[`${PA}/${S1}.jsonl`], [KEPT1, KEPT2]);
    assert.deepEqual(got[`${PA}/${OLD}.jsonl`], [KEPT_OLD]);
    assert.deepEqual(got[`${PA}/subagents/${SUB1}.jsonl`], [KEPT_SUB]);
    assert.ok(!fs.existsSync(path.join(h.home, "extracted", PB))); // a file without usage records is not written, its directory neither
    const plain = zlib.gunzipSync(r.out).toString("latin1");
    for (const hidden of ["secret", "proj-a", "proj-b", "msg-2", "msg-3", "reply", "content"]) assert.ok(!plain.includes(hidden), hidden); // prompts, paths, titles, dropped lines
  }));

test("--since: files last modified before the date are skipped; progress line counts the kept ones", () =>
  withHome((h) => {
    seed(h);
    const r = exportUsage(h, ["--since", "2024-01-01"]);
    assert.equal(r.rc, 0, r.err);
    assert.match(r.err, /export_usage: 2 session files, 3 usage records/);
    assert.deepEqual(Object.keys(extract(h, r.out)).sort(), [`${PA}/${S1}.jsonl`, `${PA}/subagents/${SUB1}.jsonl`].sort());
  }));

test("--since accepts a datetime too", () =>
  withHome((h) => {
    seed(h);
    const r = exportUsage(h, ["--since", "2024-01-01T00:00"]);
    assert.equal(r.rc, 0, r.err);
    assert.equal(Object.keys(extract(h, r.out)).length, 2);
  }));

// s1 last modified 2024-01-01T00:30:00Z: a cut at 00:00Z keeps it, a cut at 01:00Z drops it. The cuts are zoned, so they hold in any local time zone.
const setS1 = (h) => fs.utimesSync(path.join(h.home, PROJECTS, "-proj-a/s1.jsonl"), new Date("2024-01-01T00:30:00Z"), new Date("2024-01-01T00:30:00Z"));
const keptNames = (r) => Object.keys(extract(r.h, r.out)).sort();

test("--since with Z: the zone is UTC", () =>
  withHome((h) => {
    seed(h);
    setS1(h);
    const late = exportUsage(h, ["--since", "2024-01-01T01:00:00Z"]);
    assert.equal(late.rc, 0, late.err);
    assert.deepEqual(keptNames({ h, out: late.out }), [`${PA}/subagents/${SUB1}.jsonl`]); // s1 is older than the cut
    const early = exportUsage(h, ["--since", "2024-01-01T00:00:00Z"]);
    assert.equal(early.rc, 0, early.err);
    assert.deepEqual(keptNames({ h, out: early.out }), [`${PA}/${S1}.jsonl`, `${PA}/subagents/${SUB1}.jsonl`].sort());
  }));

test("--since with an offset: the cut is wall time minus the offset", () =>
  withHome((h) => {
    seed(h);
    setS1(h);
    const plus = exportUsage(h, ["--since", "2024-01-01T02:00:00+02:00"]); // = 00:00Z: s1 kept
    assert.equal(plus.rc, 0, plus.err);
    assert.deepEqual(keptNames({ h, out: plus.out }), [`${PA}/${S1}.jsonl`, `${PA}/subagents/${SUB1}.jsonl`].sort());
    const minus = exportUsage(h, ["--since", "2024-01-01T00:00:00-01:00"]); // = 01:00Z: s1 dropped
    assert.equal(minus.rc, 0, minus.err);
    assert.deepEqual(keptNames({ h, out: minus.out }), [`${PA}/subagents/${SUB1}.jsonl`]);
  }));

test("released file on stdin from a directory outside the plugin: node reads it, archive unpacks", { skip: RUNTIME === "bun" ? "Node-only: --input-type=module - on stdin" : PLUGIN === SOURCE_PLUGIN && "built tree only: node tools/test_plugin.mjs --built" }, () =>
  withHome((h) => {
    seed(h);
    const file = path.join(PLUGIN, "skills", "delegation-orchestrator", "scripts", "export_usage.mjs");
    const env = { ...process.env, HOME: h.home, USERPROFILE: h.home };
    delete env.CLAUDE_CONFIG_DIR;
    const r = spawnSync(process.execPath, ["--input-type=module", "-", "--since", "2024-01-01"], { input: fs.readFileSync(file), cwd: h.home, env });
    assert.equal(r.status, 0, r.stderr.toString("utf8"));
    assert.deepEqual(keptNames({ h, out: r.stdout }), [`${PA}/${S1}.jsonl`, `${PA}/subagents/${SUB1}.jsonl`].sort());
  }),
);

test("bad --since: exit 2, no archive", () =>
  withHome((h) => {
    seed(h);
    const r = exportUsage(h, ["--since", "not-a-date"]);
    assert.equal(r.rc, 2);
    assert.equal(r.out.length, 0);
    assert.match(r.err, /bad --since/);
  }));

test("no projects dir: exit 1, no archive", () =>
  withHome((h) => {
    const r = exportUsage(h);
    assert.equal(r.rc, 1);
    assert.equal(r.out.length, 0);
    assert.match(r.err, /no .*projects/);
  }));

test("--help: exit 0 and names --since", () =>
  withHome((h) => {
    const r = exportUsage(h, ["--help"]);
    assert.equal(r.rc, 0);
    assert.match(r.out.toString("utf8"), /--since/);
  }));
