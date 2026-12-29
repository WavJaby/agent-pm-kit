// SPDX-License-Identifier: MIT
// lib/quota/store.ts, parse.ts + lib/platform/*-usage.ts: what is opened, extended, parsed again; temp homes only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { SENDER_LINE } from "../lib/brief.ts";
import { antigravityUsage, claudeUsage, codexUsage } from "../lib/quota/lib.ts";
import { MEMO_KEEP_S, NUMERIC_VERSION, PARSER_VERSION, SWEEP_EVERY_S, TRANSCRIPT_VERSION, entryFile, keptDir, memo, memoOfFile, storeDir, sweep } from "../lib/quota/store.ts";
import { lib } from "./harness.mjs";

const SINCE = 1_800_000_000;
const iso = (t) => new Date(t * 1000).toISOString();
const reply = (t, id, out, extra = {}) => `${JSON.stringify({ type: "assistant", timestamp: iso(t), requestId: `r-${id}`, message: { id, model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: out }, ...extra } })}\n`;

/** body(home, projects dir) with the process home at a fresh temp directory. */
function withHome(body) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "quota-store-")),
    old = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  const projects = path.join(home, ".claude", "projects", "proj");
  fs.mkdirSync(projects, { recursive: true });
  const restore = () => {
    for (const [k, v] of Object.entries(old))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(home, { recursive: true, force: true });
  };
  let r;
  try {
    r = body(home, projects);
  } catch (e) {
    restore();
    throw e;
  }
  return r instanceof Promise ? r.finally(restore) : (restore(), r);
}

function put(file, text, mtime = SINCE + 100) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.utimesSync(file, mtime, mtime);
  return file;
}

/** Paths opened while body ran (fs.openSync, readFileSync, promises.readFile), and the bytes readSync took per path. */
async function watched(body) {
  const { openSync, readFileSync, readSync } = fs,
    { readFile } = fs.promises,
    opened = [],
    fds = new Map(),
    bytes = {};
  fs.openSync = (p, ...a) => {
    const fd = openSync(p, ...a);
    opened.push(String(p));
    fds.set(fd, String(p));
    return fd;
  };
  fs.readFileSync = (p, ...a) => {
    opened.push(String(p));
    return readFileSync(p, ...a);
  };
  fs.promises.readFile = (p, ...a) => {
    opened.push(String(p));
    return readFile(p, ...a);
  };
  fs.readSync = (fd, ...a) => {
    const n = readSync(fd, ...a);
    bytes[fds.get(fd)] = (bytes[fds.get(fd)] ?? 0) + n;
    return n;
  };
  try {
    return { value: await body(), opened, bytes };
  } finally {
    Object.assign(fs, { openSync, readFileSync, readSync });
    fs.promises.readFile = readFile;
  }
}

const outputs = async (since = 0) => (await claudeUsage(since)).recs.map((r) => r.tokens[1]);

test("a parser, numeric or transcript analysis change moves its version", () => {
  const code = (f) => fs.readFileSync(lib(f), "utf8").replaceAll("\r\n", "\n"),
    sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
  const parsers = ["platform/claude-usage.ts", "platform/codex-usage.ts", "platform/antigravity-usage.ts", "quota/parse.ts"],
    transcripts = ["quota/dispatch-cost.ts", "platform/claude-responses.ts", "platform/codex-responses.ts", "platform/antigravity-responses.ts", "brief.ts", "quota/parse.ts"];
  // Fails: the code changed. Raise the version in store.ts (stored entries of the old code are then misses) and set the new hash here. Comments or layout only: the hash alone.
  assert.deepEqual(
    { parser: [PARSER_VERSION, sha(parsers.map(code).join("") + SENDER_LINE.source)], numeric: [NUMERIC_VERSION, sha(code("quota/numeric.ts"))], transcript: [TRANSCRIPT_VERSION, sha(transcripts.map(code).join(""))] },
    { parser: [6, "748c70f44167e3c8"], numeric: [2, "129a98f9fed79333"], transcript: [3, "82232f9c475942e6"] },
  );
});

test("since: only the entries of sources written since then are opened", () =>
  withHome(async (_, projects) => {
    const files = [-7200, -60, 60, 100].map((dt, i) => put(path.join(projects, `s${i}.jsonl`), reply(SINCE + dt, `m${i}`, i + 1), SINCE + dt));
    assert.deepEqual(await outputs(), [1, 2, 3, 4]);
    const { value, opened } = await watched(() => outputs(SINCE));
    assert.deepEqual(value, [3, 4]);
    assert.deepEqual(
      opened.filter((p) => p.startsWith(storeDir())),
      files.slice(2).map(entryFile),
    );
    assert.deepEqual(
      opened.filter((p) => files.includes(p)),
      [],
    ); // a warm read opens no source
  }));

test("a grown source is read from its offset; a partial last line waits for its newline", () =>
  withHome(async (_, projects) => {
    const big = reply(SINCE, "m1", 1, { content: "x".repeat(100_000) }),
      file = put(path.join(projects, "s.jsonl"), big);
    assert.deepEqual(await outputs(), [1]);
    const next = reply(SINCE + 1, "m2", 2);
    put(file, big + next.slice(0, 40), SINCE + 101);
    assert.deepEqual(await outputs(), [1]);
    put(file, big + next, SINCE + 102);
    const { value, bytes } = await watched(() => outputs());
    assert.deepEqual(value, [1, 2]);
    assert.ok(bytes[file] <= next.length + 4 * 4096, `${bytes[file]} bytes read`); // the appended line + the four edge fingerprints (EDGE = 4096)
  }));

test("a rewritten source is parsed from byte 0: other head, other tail, shrunk, mtime moved back", () =>
  withHome(async (_, projects) => {
    const file = path.join(projects, "s.jsonl"),
      pad = "\n".repeat(5000); // head and tail fingerprints do not overlap
    const v = (a, b, more = "") => reply(SINCE, "a", a) + pad + reply(SINCE, "b", b) + more,
      more = reply(SINCE, "c", 9);
    for (const [name, text, mtime, want] of [
      ["base", v(1, 2), 100, [1, 2]],
      ["head", v(3, 2, more), 101, [3, 2, 9]],
      ["tail", v(3, 4, more + more), 102, [3, 4, 9]],
      ["shrunk", v(5, 6), 103, [5, 6]],
      ["mtime back", v(7, 6, more), 50, [7, 6, 9]],
    ]) {
      put(file, text, SINCE + mtime);
      assert.deepEqual(await outputs(), want, name);
    }
  }));

test("a torn, foreign or older-parser entry is a miss, and is replaced", () =>
  withHome(async (_, projects) => {
    const file = put(path.join(projects, "s.jsonl"), reply(SINCE, "m1", 7));
    assert.deepEqual(await outputs(), [7]);
    const entry = entryFile(file),
      good = fs.readFileSync(entry, "utf8"),
      e = JSON.parse(good);
    const wrong = { ...e, data: { ...e.data, recs: [] } };
    for (const bad of [good.slice(0, good.length >> 1), "", "null", JSON.stringify({ ...wrong, path: `${file}x` }), JSON.stringify({ ...wrong, parser: "transcript-0" }), JSON.stringify({ ...e, data: null })]) {
      fs.writeFileSync(entry, bad);
      assert.deepEqual(await outputs(), [7], bad.slice(0, 40));
      assert.equal(fs.readFileSync(entry, "utf8"), good);
    }
  }));

test("two writers at once: each reads the same records, and the entries left are whole", () =>
  withHome(async (home, projects) => {
    const N = 60;
    for (let i = 0; i < N; i++) put(path.join(projects, `s${String(i).padStart(2, "0")}.jsonl`), reply(SINCE + i, `m${i}`, i + 1));
    const gate = path.join(home, "go"),
      code = `import fs from "node:fs"; import { claudeUsage } from ${JSON.stringify(pathToFileURL(lib("quota/lib.ts")).href)};
    process.stdout.write("ready\\n"); while (!fs.existsSync(process.argv[1])) ; console.log(JSON.stringify((await claudeUsage()).recs.map((r) => r.tokens[1])));`;
    const kids = [0, 1].map(() => {
      const p = spawn(process.execPath, ["--input-type=module", "-e", code, gate], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
      let out = "",
        up;
      const ready = new Promise((r) => {
        up = r;
      });
      p.stdout.setEncoding("utf8").on("data", (d) => {
        out += d;
        up();
      });
      return { ready, done: new Promise((r) => p.on("close", () => r(out))) };
    });
    await Promise.all(kids.map((k) => k.ready));
    fs.writeFileSync(gate, "");
    const want = Array.from({ length: N }, (_, i) => i + 1);
    for (const k of kids) assert.deepEqual(JSON.parse((await k.done).split("\n")[1]), want);
    const { value, opened } = await watched(() => outputs());
    assert.deepEqual(value, want);
    assert.deepEqual(
      opened.filter((p) => p.startsWith(projects)),
      [],
    ); // every entry valid: no source parsed again
  }));

test("a rollout that grew keeps the models of its earlier turns", () =>
  withHome(async (home) => {
    const line = (t, type, payload) => `${JSON.stringify({ timestamp: iso(t), type, payload })}\n`;
    const used = (t, turn, id, input) => line(t, "token_usage_record", { turn_id: turn, response_id: id, usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0 } });
    const root = path.join(home, ".codex"),
      file = path.join(root, "sessions", "2027", "rollout-a.jsonl");
    const head = line(SINCE, "session_meta", { id: "s1", cwd: "/w/proj" }) + line(SINCE, "turn_context", { turn_id: "t1", model: "gpt-6-luna" }) + used(SINCE + 1, "t1", "a", 100_000);
    put(file, head);
    const usd = async () => (await codexUsage(0, { root, auth: "chatgpt" })).recs.map((r) => r.usd);
    assert.deepEqual(await usd(), [0.01]); // 0.1 MTok x $0.1
    put(file, head + used(SINCE + 2, "t1", "b", 1_000_000), SINCE + 101);
    assert.deepEqual(await usd(), [0.01, 0.2]); // above 272k input: 1 MTok x $0.2
  }));

test("memo: one computation per exact arguments and version; what JSON cannot hold is never stored", () =>
  withHome(() => {
    let runs = 0;
    const twice = (x) => {
      runs++;
      return { y: x.v * 2 };
    };
    const f = memo("twice", 1, twice);
    assert.deepEqual([f({ v: 0.1 }), f({ v: 0.1 }), runs], [{ y: 0.2 }, { y: 0.2 }, 1]);
    assert.deepEqual([f({ v: 0.2 }), memo("twice", 2, twice)({ v: 0.1 }), runs], [{ y: 0.4 }, { y: 0.2 }, 3]);
    assert.deepEqual([f({ v: NaN }), f({ v: NaN }), runs], [{ y: NaN }, { y: NaN }, 5]); // argument
    const inf = memo("inf", 1, () => {
      runs++;
      return { y: Infinity };
    });
    assert.deepEqual([inf(), inf(), runs], [{ y: Infinity }, { y: Infinity }, 7]); // result
  }));

test("sweep: parses of deleted sources, results past their time and the old one-file cache go; the rest stays and still answers", () =>
  withHome(async (_, projects) => {
    assert.equal(sweep(), 0); // no store yet
    const [kept, gone] = ["kept", "gone"].map((n) => put(path.join(projects, `${n} "é".jsonl`.replaceAll('"', process.platform === "win32" ? "'" : '"')), reply(SINCE + 1, n, 100)));
    await claudeUsage(0);
    const f = memo("half", 1, (x) => x / 2),
      results = path.join(storeDir(), "memo"),
      now = Date.now() / 1000,
      at = (file, age) => {
        fs.utimesSync(file, now - age, now - age);
        return file;
      };
    f(2);
    const old = at(path.join(results, fs.readdirSync(results)[0]), MEMO_KEEP_S + 60);
    f(4);
    const beside = path.dirname(storeDir()),
      torn = put(path.join(storeDir(), "ab", "torn.json"), '{"path":"/x'),
      other = at(put(path.join(beside, "notes.txt"), "mine"), 9 * SWEEP_EVERY_S);
    const cache = put(path.join(beside, "cache.bin"), "x"),
      lock = put(path.join(beside, "cache.bin.lock"), "");
    for (const file of [cache, lock]) at(file, SWEEP_EVERY_S - 60); // a run of the last day may still use it
    fs.rmSync(gone);
    assert.equal(sweep(now), 2); // the gone source's parse is moved to kept/, not removed
    assert.deepEqual(
      [entryFile(gone), old, torn, entryFile(kept), cache, lock, other, path.join(keptDir(), path.basename(entryFile(gone)))].map((file) => fs.existsSync(file)),
      [false, false, false, true, true, true, true, true],
    );
    assert.equal(fs.readdirSync(results).length, 1);
    assert.equal(sweep(now + 120), 2);
    assert.deepEqual(
      [cache, lock, other].map((file) => fs.existsSync(file)),
      [false, false, true],
    );
    assert.equal((await claudeUsage(0)).recs.length, 2); // the kept parse of the gone one still counts
  }));

test("memoOfFile: a file is read again only when it changed; a missing one is no result to keep", () =>
  withHome(async (home) => {
    const file = path.join(home, "a.txt"),
      read = [],
      size = memoOfFile("size", 1, (f, unit) => {
        read.push(unit);
        return fs.existsSync(f) ? fs.readFileSync(f, "utf8").length / unit : null;
      });
    assert.deepEqual([size(file, 1), size(file, 1)], [null, null]);
    put(file, "abcd", SINCE);
    assert.deepEqual([size(file, 1), size(file, 1), size(file, 2)], [4, 4, 2]);
    fs.appendFileSync(file, "ef");
    assert.deepEqual([size(file, 2), size(file, 2)], [3, 3]);
    assert.deepEqual(read, [1, 1, 1, 2, 2]);
  }));

test("kept: a deleted source's parse counts with the live ones; a restored source is read live and counted once", () =>
  withHome(async (_, projects) => {
    const sums = async () => (await outputs()).sort((a, b) => a - b);
    put(path.join(projects, "live.jsonl"), reply(SINCE + 1, "l", 2));
    const gone = put(path.join(projects, "gone.jsonl"), reply(SINCE + 2, "g", 5));
    assert.deepEqual(await sums(), [2, 5]);
    fs.rmSync(gone);
    assert.equal(sweep(), 0); // moved to kept/, not removed
    assert.ok(fs.existsSync(path.join(keptDir(), path.basename(entryFile(gone)))));
    assert.deepEqual(await sums(), [2, 5]);
    put(gone, reply(SINCE + 2, "g", 5)); // restored: its live parse counts, its kept parse does not
    assert.deepEqual(await sums(), [2, 5]);
    fs.rmSync(gone);
    assert.equal(sweep(), 0); // the live parse is moved over the kept one
    assert.deepEqual(await sums(), [2, 5]);
  }));

test("kept: a raised parser version keeps its parse; a torn or foreign kept file is left out, never removed", () =>
  withHome(async (_, projects) => {
    const gone = put(path.join(projects, "gone.jsonl"), reply(SINCE + 2, "g", 5));
    await claudeUsage(0);
    fs.rmSync(gone);
    sweep();
    const k = path.join(keptDir(), path.basename(entryFile(gone)));
    const e = JSON.parse(fs.readFileSync(k, "utf8"));
    fs.writeFileSync(k, JSON.stringify({ ...e, parser: "transcript-0" }));
    assert.deepEqual(await outputs(), [5]);
    fs.writeFileSync(path.join(keptDir(), "torn.json"), '{"path":"/x"');
    fs.writeFileSync(path.join(keptDir(), "foreign.json"), JSON.stringify({ path: gone, parser: "transcript-2", size: 1, mtime_ns: "1", data: { recs: "x" } }));
    assert.equal(sweep(), 0); // the reader leaves both out
    assert.deepEqual(await outputs(), [5]);
  }));

test("kept: an old entry with the family in the model slot is read at the family's current price; a live source is parsed again with its version's price", () =>
  withHome(async (_, projects) => {
    const million = (id, model) => `${JSON.stringify({ type: "assistant", timestamp: iso(SINCE), requestId: id, message: { id, model, usage: { input_tokens: 1e6, output_tokens: 0 } } })}\n`,
      gone = put(path.join(projects, "gone.jsonl"), million("g", "claude-opus-5")),
      live = put(path.join(projects, "live.jsonl"), million("l", "claude-opus-5"));
    const usd = async () => (await claudeUsage(0)).recs.map((r) => [r.fam, r.usd, r.quotaUsd]);
    assert.deepEqual(await usd(), [
      ["opus", 5, 5],
      ["opus", 5, 5],
    ]);
    for (const file of [gone, live].map(entryFile)) {
      const e = JSON.parse(fs.readFileSync(file, "utf8"));
      assert.equal(e.data.recs[0][3], "claude-opus-5");
      e.data.recs[0][3] = "opus"; // as parser version 4 wrote it
      fs.writeFileSync(file, JSON.stringify({ ...e, parser: "transcript-4" }));
    }
    fs.rmSync(gone);
    assert.equal(sweep(), 0);
    assert.deepEqual(await usd(), [
      ["opus", 5, 5], // live: parsed again
      ["opus", 4, 4], // kept: the version is lost, the usage is not
    ]);
  }));

test("codex: a rollout moved to archived_sessions/ counts once; its kept parse counts once after both copies are gone", () =>
  withHome(async (home) => {
    const line = (t, type, payload) => `${JSON.stringify({ timestamp: iso(t), type, payload })}\n`;
    const used = (t, turn, id, input) => line(t, "token_usage_record", { turn_id: turn, response_id: id, usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0 } });
    const root = path.join(home, ".codex"),
      file = path.join(root, "sessions", "2027", "rollout-a.jsonl"),
      moved = path.join(root, "archived_sessions", "rollout-a.jsonl");
    put(file, line(SINCE, "session_meta", { id: "s1", cwd: "/w/proj" }) + line(SINCE, "turn_context", { turn_id: "t1", model: "gpt-6-luna" }) + used(SINCE + 1, "t1", "a", 100_000) + used(SINCE + 2, "t1", "b", 1_000_000));
    const usd = async () => (await codexUsage(0, { root, auth: "chatgpt" })).recs.map((r) => r.usd);
    assert.deepEqual(await usd(), [0.01, 0.2]);
    fs.mkdirSync(path.dirname(moved), { recursive: true });
    fs.renameSync(file, moved);
    assert.equal(sweep(), 0);
    assert.deepEqual(await usd(), [0.01, 0.2]); // the live copy; the kept parse repeats both response ids
    fs.rmSync(moved);
    assert.equal(sweep(), 0);
    assert.deepEqual(await usd(), [0.01, 0.2]); // both copies gone: the kept parses, each response once
  }));

test("antigravity WAL: a row added through -wal invalidates memoOfFile even when .db size and mtime do not move", { skip: !process.getBuiltinModule?.("node:sqlite") && "needs node:sqlite" }, () =>
  withHome(async (home) => {
    const { DatabaseSync } = await import("node:sqlite");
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
    const pbGen = (model, inp) => pbB(1, Buffer.concat([pbB(19, model), pbB(4, pbV(2, inp))]));
    const root = path.join(home, ".gemini", "antigravity-cli"),
      file = path.join(root, "conversations", "wal-conv.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const w = new DatabaseSync(file);
    try {
      w.exec("pragma journal_mode = wal; pragma wal_autocheckpoint = 0; create table trajectory_metadata_blob (id text, data blob); create table steps (idx integer, step_type integer, metadata blob, step_payload blob, step_format integer); create table gen_metadata (idx integer, data blob);");
      w.prepare("insert into steps values (1, 5, ?, null, 0)").run(pbB(1, pbV(1, SINCE + 1)));
      w.prepare("insert into gen_metadata values (1, ?)").run(pbGen("gemini-4-neon", 1_000_000));
      const stBefore = fs.statSync(file, { bigint: true });
      assert.deepEqual(
        antigravityUsage(0, { roots: [root] }).recs.map((r) => r.usd),
        [3.75],
      );
      // Add a second row in WAL mode with autocheckpoint disabled: .db size and mtime stay unchanged, only -wal grows
      w.prepare("insert into steps values (2, 5, ?, null, 0)").run(pbB(1, pbV(1, SINCE + 2)));
      w.prepare("insert into gen_metadata values (2, ?)").run(pbGen("gemini-4-neon", 2_000_000));
      const stAfter = fs.statSync(file, { bigint: true });
      assert.deepEqual([stAfter.size, stAfter.mtimeNs], [stBefore.size, stBefore.mtimeNs]);
      assert.deepEqual(
        antigravityUsage(0, { roots: [root] }).recs.map((r) => r.usd),
        [3.75, 7.5],
      );
    } finally {
      w.close();
    }
  }),
);
