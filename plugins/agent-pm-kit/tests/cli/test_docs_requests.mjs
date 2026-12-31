// SPDX-License-Identifier: MIT
// Manager requests: what `docs_state rec` accepts, writes and refuses, and what `show` and docs_graph read back. Black-box through tests/tool.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cases, has, PRIVATE } from "../repo.mjs";
import { tool } from "../tool.mjs";

const A = `proj/${PRIVATE}`;
const P = "plan/p.md";
const N = `.agent/${P}`; // its graph id
const LEDGER = `${A}/.ledger.jsonl`;
const DAY = "2026-12-02T00:00:00.000Z";
const PLAN = "# P\n\n## S1 First\ntext one\n\n## S2 Second\ntext two\n\n## S3 Third\nbody three\n\n## D6 Decision\nbody six\n\n## P0 Probe\ntail\n";
const lines = (s) => s.split("\n").filter(Boolean);
const bare = (rows) => rows.map(({ ts, ...row }) => row);
/** The key of the one message r.say writes to session s. */
const key = (s) => `${s}.00000001`;
const ask = (n, text, more = {}) => ({ t: "req", id: `req:${n}`, ts: DAY, session: null, msg: key(`opener0${n}`), text, ...more });
const linked = (n) => ({ t: "msg", key: key(`opener0${n}`), session: null, ts: DAY, reqs: [`req:${n}`] });
const dispatch = (id, role, ...nodes) => ({ t: "dispatch", id, role, task: "t", nodes });
const report = (id) => ({ t: "report", id, status: "completed" });

/** Project proj, opted in, with the plan p.md and ledger rows. */
const seed = async (r, ...rows) => {
  await r.repo("proj", { "pyproject.toml": '[project]\nname = "demo"\n', "src/x.py": "def run():\n    return 1\n" }, { commit: true });
  r.put(`${A}/${P}`, PLAN);
  r.put(`${A}/.project-docs`, "");
  r.append("proj", { t: "optin", ts: "2026-01-01T00:00:00.000Z", session: null }, ...rows);
};
/** `docs_state rec`; every `<session>.00000001` key gets its transcript, the session `own` runs it. */
const rec = (r, payload, own) => {
  for (const k of Object.keys(payload.msgs ?? {})) if (/^[\w-]{8}\.00000001$/.test(k)) r.say(k.slice(0, 8));
  const [cmd, ...pre] = tool("docs_state");
  return r.exec(cmd, [...pre, "rec"], { cwd: "proj", input: JSON.stringify(payload), extraEnv: { PYTHONIOENCODING: "cp1252:replace", ...(own && { CLAUDE_CODE_SESSION_ID: own }) } }); // piped stdin of a Windows host whose code page is not UTF-8
};
/** As rec, exit 0 required -> its output lines. */
const recorded = async (r, payload, own) => {
  const p = await rec(r, payload, own);
  assert.equal(p.rc, 0, p.all);
  return lines(p.out);
};
/** rec of one message holding items, from session s. */
const said = (r, s, ...items) => recorded(r, { msgs: { [key(s)]: items } });
const corpus = (r) =>
  Object.fromEntries(
    fs
      .readdirSync(r.at(A), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => path.join(f.parentPath, f.name))
      .sort()
      .map((f) => [f, fs.readFileSync(f, "latin1")]),
  );
/** Each [name, payload, ...words]: exit 2, the words on stderr, every file of the corpus byte-identical. */
const refused = async (r, ...table) => {
  const before = corpus(r);
  await Promise.all(
    table.map(async ([name, payload, ...words]) => {
      const p = await rec(r, payload);
      assert.equal(p.rc, 2, `${name}: ${p.all}`);
      assert.match(p.err, /^refused:/, name);
      has(p.err, ...words);
    }),
  );
  assert.deepEqual(corpus(r), before);
};
const show = async (r, group) => lines(await r.ok("docs_state", "proj", "show", "--filter", group)).filter((l) => l !== "no open state");
const around = async (r, id) => lines(await r.ok("docs_graph", "proj", "around", id));
const nodes = (g) => Object.fromEntries(g.nodes.map((n) => [n.id, n]));
const open = (n) => `open requests: ${n} (docs_state.mjs show --filter request)`;
const typed = (id, text, more = {}) => ({ type: "user", uuid: `${id}-1111`, promptId: `${id}-0000`, promptSource: "sdk", timestamp: DAY, message: { role: "user", content: text }, ...more });
const transcript = (r, session, records, project = "t") => r.put(`.claude/projects/${project}/${session}.jsonl`, records.map((x) => `${JSON.stringify(x)}\n`).join(""));
const notification = "<task-notification><status>completed</status></task-notification>";

const LEDGER_NOTE = "\u8d26\u672c\u8bf7\u6c42\u8bf4\u660e\u6587\u6863"; // 账本请求说明文档 (the ledger request note doc)
const BASE = ["fix the parser follow-ups in the ledger", LEDGER_NOTE, "release the plugin to the marketplace", "ledger request dedupe for the reviewer", "rotate the signing key next week"];
const base = BASE.map((text, i) => ask(i + 1, text)); // distinct words: a shared one weighs more than zero
const marks = (out) => out.filter((l) => l.startsWith("? "));

cases("docs requests", {
  "rec without the opt-in marker is refused and writes nothing; `adopt` is no subcommand": async (r) => {
    await seed(r);
    fs.rmSync(r.at(`${A}/.project-docs`));
    await refused(r, ["no marker", { msgs: { [key("nomarker")]: null } }, "not opted in"]);
    assert.equal((await r.run("docs_state", "proj", "adopt")).rc, 2);
  },

  "one rec call: requests, a decision in a section, a null message, item states set / replaced / cleared, a commit: output lines, ledger rows, the one doc line": async (r) => {
    await seed(r, ...["S2", "S3"].map((s) => ({ t: "state", node: `${N}#${s}`, value: "queued", ts: DAY, session: null })));
    const sha = (await r.git("proj", "rev-parse", "HEAD")).trim();
    transcript(r, "a1b2c3d4", [typed("00000007", "x"), typed("00000008", "y")]);
    const today = () => new Date().toLocaleDateString("sv"); // local YYYY-MM-DD
    const days = [today()];
    const [seven, eight] = ["a1b2c3d4.00000007", "a1b2c3d4.00000008"];
    const out = await recorded(r, {
      msgs: { [seven]: [{ text: "keep manual compaction", at: `${P}#D6`, record: "O3: manual compaction stays", new: "first request on that decision" }, { text: "probe the Stop payload" }], [eight]: null },
      state: { [`${P}#S1`]: "ask which option?", [`${P}#S2`]: "held P0", [`${P}#S3`]: null },
      commits: { [`${P}#S1`]: sha.slice(0, 7) },
    });
    days.push(today());
    assert.deepEqual(out, [
      `+ req:1 ${seven} "keep manual compaction" open @${P}#D6`,
      "+ req:1 decided: O3: manual compaction stays",
      `+ req:2 ${seven} "probe the Stop payload" open`,
      `= ${eight} null`,
      `~ ${P}#S1 state: (none) -> ask which option?`,
      `~ ${P}#S2 state: queued -> held P0`,
      `- ${P}#S3 state: queued`,
      `> ${P}#S1 ${sha.slice(0, 7)} landed`,
      "= req:1 stays open: close {req:1} if answered, state queued if work follows",
      '= req:1 no title: {"title": {"req:1": "<about 20 full-width characters, in the Manager\'s language>"}}',
      '= req:2 no title: {"title": {"req:2": "<about 20 full-width characters, in the Manager\'s language>"}}',
      open(2),
    ]); // S1's state is newer than its landing: no anomaly line
    const rows = r.ledger("proj").slice(3);
    for (const row of rows) assert.match(row.ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const session = "a1b2c3d4";
    assert.deepEqual(bare(rows), [
      { t: "req", id: "req:1", session, msg: seven, text: "keep manual compaction", at: `${N}#D6`, new: "first request on that decision" },
      { t: "req", id: "req:2", session, msg: seven, text: "probe the Stop payload" },
      { t: "msg", key: seven, session, reqs: ["req:1", "req:2"] },
      { t: "msg", key: eight, session, reqs: null }, // keys only, never the words
      { t: "state", node: `${N}#S1`, value: "ask which option?", session },
      { t: "state", node: `${N}#S2`, value: "held P0", session },
      { t: "state", node: `${N}#S3`, value: null, session },
      { t: "commit", node: `${N}#S1`, sha, session },
    ]);
    const doc = r.read(`${A}/${P}`);
    assert.ok(
      days.some((d) => doc === PLAN.replace("body six\n", `body six\n- ${d} [user] O3: manual compaction stays (on req:1)\n`)),
      doc,
    );
  },

  "graph: request nodes, a cites edge from the innermost id'd section, one finding per unknown id outside fences and archived docs; a request at an archived section is closed": async (r) => {
    await seed(r, ask(1, "keep it", { at: `${N}#D6` }), linked(1), ask(2, "probe"), linked(2), ask(3, "old", { at: ".agent/archive/plan/old.md#A1" }), ask(4, "still open"));
    r.put(`${A}/${P}`, PLAN.replace("body six\n", "body six\n- decided (on req:1)\n"));
    r.put(`${A}/plan/q.md`, "# Q\n\nCites req:77 and `req:88` here.\n\n```\nreq:99\n```\n");
    r.put(`${A}/archive/plan/old.md`, "---\nkind: plan\n---\n# Old\n\n## A1 Archived\nbody\n\nreq:55\n\nrecorded (req:4)\n");
    const g = await r.graph("proj");
    const line = PLAN.split("\n").indexOf("body six") + 2;
    const got = nodes(g);
    const request = (id, text, more) => ({ id, type: "request", text, ts: DAY, state: "open", ...more });
    assert.deepEqual([got["req:1"], got["req:2"]], [request("req:1", "keep it", { msgs: [key("opener01")], at: `${N}#D6` }), request("req:2", "probe", { msgs: [key("opener02")] })]);
    assert.deepEqual(
      [3, 4].map((n) => [got[`req:${n}`].state, got[`req:${n}`].closed_by]),
      [
        ["closed", "archived"],
        ["open", undefined],
      ],
    );
    assert.deepEqual(
      g.edges.filter((e) => e.to === "req:1").map((e) => [e.from, e.type, e.line]),
      [[`${N}#D6`, "cites", line]],
    );
    assert.deepEqual(
      g.findings.filter((f) => f.includes("req:")),
      ["77", "88"].map((n) => `.agent/plan/q.md:3: cites \`req:${n}\`: no such request in the ledger`),
    );
    const [one, three] = await Promise.all([around(r, "req:1"), around(r, "req:3")]);
    assert.equal(one[0], "node req:1 request");
    assert.ok(one.includes(`1 in cites ${P}#D6 L${line} undated`), one.join("\n"));
    has(three.join("\n"), "closed by archived");
  },

  "refused, nothing written, though the call also holds a valid request: bad states, sections, shas, keys and links": async (r) => {
    await seed(r, ask(1, "first"), linked(1));
    r.put(`${A}/archive/plan/old.md`, "# Old\n\n## A1 Archived\nbody\n");
    const good = { [key("refuse00")]: [{ text: "valid part" }] };
    const item = (x) => ({ msgs: { [key("refuse00")]: [{ text: "valid part" }, x] } });
    await refused(
      r,
      ["state value", { msgs: good, state: { [`${P}#S2`]: "waiting" } }, "unknown state `waiting`"],
      ["unknown at", item({ text: "x", at: `${P}#Z9` }), "is not a node of the graph"],
      ["archived at", item({ text: "x", at: ".agent/archive/plan/old.md#A1", record: "no" }), "is in an archived doc"],
      ["at without record", item({ text: "x", at: `${P}#D6` }), "`at` without `record`"],
      ["at a request", item({ text: "x", at: "req:1" }), 'use {"ref": "req:<m>", "record": ...}'],
      ["at a request, with record", item({ text: "x", at: "req:1", record: "B" }), 'use {"ref": "req:<m>", "record": ...}'],
      ["commits node", { msgs: good, commits: { [`${P}#Z9`]: "abcd" } }, "not an id'd section or request"],
      ["commits sha", { msgs: good, commits: { [`${P}#S1`]: "deadbeef" } }, "deadbeef is not a commit of the code root"],
      ["recorded key", { msgs: { ...good, [key("opener01")]: null } }, "already recorded"],
      ["malformed key", { msgs: { ...good, m7: null } }, "key must be"],
      [".m<n> key", { msgs: { ...good, "a1b2c3d4.m7": null } }, "key must be"],
      ["unknown ref", item({ ref: "req:99" }), "no such request"],
      ["also an unrecorded key", item({ ref: "req:1", also: ["a1b2c3d4.000000ff"] }), "`also` must list"],
      ["ref and from", item({ ref: "req:1", from: "req:1", text: "x" }), "`ref` and `from` in one item"],
    );
  },

  "commits: the latest row of a node wins; on the default branch a request is closed, on another it is in review; an implementer hand-back without one is an anomaly": async (r) => {
    await seed(r, ask(1, "landed"), ask(2, "on a branch"), ask(3, "no commit"), dispatch("impl-1", "implementer", `${P}#S2`), report("impl-1"), dispatch("res-1", "researcher", `${P}#S3`), report("res-1"));
    const main = (await r.git("proj", "rev-parse", "HEAD")).trim();
    await r.git("proj", "checkout", "-qb", "feat");
    await r.git("proj", "commit", "-q", "--allow-empty", "-m", "feat");
    const feat = (await r.git("proj", "rev-parse", "HEAD")).trim();
    await r.git("proj", "checkout", "-q", "main");
    assert.deepEqual(await show(r, "anomaly"), [`! ${N}#S2: dispatch impl-1 implementer report has no recorded commit (clear: rec {"resolve": {"impl-1": "<reason>"}})`]);
    const [m7, f7] = [main.slice(0, 7), feat.slice(0, 7)];
    assert.equal((await recorded(r, { commits: { [`${P}#S1`]: m7 } }))[0], `> ${P}#S1 ${m7} landed`);
    const out = await recorded(r, { commits: { [`${P}#S1`]: f7, "req:1": m7, "req:2": f7, [`${P}#S2`]: m7 } });
    for (const l of [`> ${P}#S1 ${f7} review feat`, `> req:1 ${m7} landed`, `> req:2 ${f7} review feat`, `> ${P}#S2 ${m7} landed`, open(2)]) assert.ok(out.includes(l), out.join("\n"));
    const [anomaly, review, request] = await Promise.all(["anomaly", "review", "request"].map((g) => show(r, g)));
    assert.deepEqual([anomaly, review.sort(), request], [[], [`review ${P}#S1 ${f7} feat`, `review req:2 ${f7} feat`], ['request req:3 open "no commit"']]);
  },

  "a landed commit closes a request only once every dispatch of it is handed back": async (r) => {
    await seed(r, ask(1, "two dispatches"), dispatch("d-1", "implementer", "req:1"), report("d-1"), dispatch("d-2", "implementer", "req:1"));
    r.append("proj", { t: "commit", node: "req:1", sha: (await r.git("proj", "rev-parse", "HEAD")).trim(), ts: DAY, session: null });
    assert.deepEqual(await show(r, "request"), ['request req:1 open "two dispatches"']);
    r.append("proj", report("d-2"));
    assert.deepEqual(await show(r, "request"), []);
  },

  "the ledger is written before the doc: a doc that cannot be replaced leaves the request open, the doc as it was and no temp file": async (r) => {
    await seed(r);
    const [locked, mode, back] = process.platform === "win32" ? [`${A}/${P}`, 0o444, 0o666] : [`${A}/plan`, 0o555, 0o755]; // Windows refuses to replace a read-only file, POSIX to write in a read-only directory
    fs.chmodSync(r.at(locked), mode);
    const p = await rec(r, { msgs: { [key("lostdoc0")]: [{ text: "lost write", at: `${P}#D6`, record: "never lands", new: "its own need" }] } });
    fs.chmodSync(r.at(locked), back);
    assert.notEqual(p.rc, 0, p.all);
    assert.equal(r.read(`${A}/${P}`), PLAN);
    assert.deepEqual(fs.readdirSync(r.at(`${A}/plan`)), ["p.md"]);
    const { text, state } = nodes(await r.graph("proj"))["req:1"];
    assert.deepEqual([text, state], ["lost write", "open"]);
  },

  "four rec calls at the same time get four ids; the lock is .ledger.lock beside the ledger, one its holder left behind is taken over": async (r) => {
    await seed(r, ask(7, "highest so far"));
    r.put(`${A}/.ledger.lock`, "");
    const old = new Date(Date.now() - 3600e3); // far past the 60 s after which a lock is stale
    fs.utimesSync(r.at(`${A}/.ledger.lock`), old, old);
    await said(r, "stale000", { text: "after a crash" });
    assert.ok(!r.exists(`${A}/.ledger.lock`));
    await Promise.all([1, 2, 3, 4].map((i) => said(r, `together${i}`.slice(-8), { text: `concurrent ${i}`, new: "its own need" })));
    assert.deepEqual(
      r
        .ledger("proj")
        .filter((x) => x.t === "req")
        .map((x) => x.id),
      [7, 8, 9, 10, 11, 12].map((n) => `req:${n}`),
    );
  },

  "rec waits while a live process holds the lock, however old it is, and sees the rows that process wrote": async (r) => {
    await seed(r, ask(7, "before"));
    r.put(`${A}/.ledger.lock`, String(process.pid));
    const old = new Date(Date.now() - 3600e3);
    fs.utimesSync(r.at(`${A}/.ledger.lock`), old, old);
    let done = false;
    const waiting = said(r, "waiting0", { text: "after the holder", new: "its own need" }).finally(() => {
      done = true;
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 4000);
    }); // a rec without a holder takes about 1 s
    const early = done;
    r.append("proj", ask(8, "written by the holder"));
    fs.rmSync(r.at(`${A}/.ledger.lock`));
    has(await waiting, '+ req:9 waiting0.00000001 "after the holder" open');
    assert.equal(early, false);
  },

  "reword: a further `req` row, the last text wins and the graph keeps the replaced one; refused: unknown request, the same text, twice in one call": async (r) => {
    await seed(r, ask(1, "first wording"), linked(1));
    const item = (...x) => ({ msgs: { [key("reword00")]: x } });
    await refused(r, ["unknown", item({ ref: "req:99", text: "x" }), "no such request"], ["same text", item({ ref: "req:1", text: "first wording" }), "nothing to reword"], ["twice", item({ ref: "req:1", text: "a" }, { ref: "req:1", text: "b" }), "given twice"]);
    assert.deepEqual(await said(r, "reword00", { ref: "req:1", text: "second wording" }), ['~ req:1 text: "first wording" -> "second wording"', `+ ${key("reword00")} -> req:1`, '= req:1 no title: {"title": {"req:1": "<about 20 full-width characters, in the Manager\'s language>"}}', open(1)]);
    const rows = r.ledger("proj").slice(-2);
    assert.deepEqual(bare(rows), [
      { t: "req", id: "req:1", session: "reword00", text: "second wording" },
      { t: "msg", key: key("reword00"), session: "reword00", reqs: ["req:1"] },
    ]);
    const [g, text] = await Promise.all([r.graph("proj"), around(r, "req:1")]);
    const node = nodes(g)["req:1"];
    assert.deepEqual([node.text, node.texts], ["second wording", [{ ts: rows[0].ts, text: "first wording" }]]);
    assert.ok(text.includes(`text ${rows[0].ts.slice(0, 10)} before: "first wording"`), text.join("\n"));
  },

  "split: the parts take the source's messages, the source closes into them, two sources in one call; refused: one part, no text, a closed source, a source changed in the same call": async (r) => {
    await seed(r, ask(1, "first pair"), linked(1), ask(2, "second pair"), linked(2), ask(3, "gone"), { t: "close", node: "req:3", reason: "dropped", ts: DAY, session: null });
    const item = (...x) => ({ msgs: { [key("split000")]: x } });
    const part = (text, from = "req:1") => ({ text, from });
    const two = [part("a"), part("b")];
    await refused(
      r,
      ["one part", item(part("only")), "one part is no split"],
      ["no text", item({ from: "req:1" }, part("b")), "`text` must be"],
      ["closed", item(part("a", "req:3"), part("b", "req:3")), "already closed"],
      ["reworded too", item(...two, { ref: "req:1", text: "new" }), "closed, folded or reworded in this call"],
      ["closed too", { ...item(...two), close: { "req:1": "dropped" } }, "closed, folded or reworded in this call"],
    );
    const k = key("split000");
    assert.deepEqual(await said(r, "split000", part("one"), part("two"), part("three", "req:2"), part("four", "req:2")), [
      `+ req:4 ${k} "one" open from req:1`,
      `+ req:5 ${k} "two" open from req:1`,
      `+ req:6 ${k} "three" open from req:2`,
      `+ req:7 ${k} "four" open from req:2`,
      "x req:1 split into req:4,req:5",
      "x req:2 split into req:6,req:7",
      '= req:4 no title: {"title": {"req:4": "<about 20 full-width characters, in the Manager\'s language>"}}',
      '= req:5 no title: {"title": {"req:5": "<about 20 full-width characters, in the Manager\'s language>"}}',
      '= req:6 no title: {"title": {"req:6": "<about 20 full-width characters, in the Manager\'s language>"}}',
      '= req:7 no title: {"title": {"req:7": "<about 20 full-width characters, in the Manager\'s language>"}}',
      open(4),
    ]);
    const rows = bare(r.ledger("proj"));
    assert.deepEqual(
      rows.slice(-2),
      [
        ["req:1", ["req:4", "req:5"]],
        ["req:2", ["req:6", "req:7"]],
      ].map(([node, into]) => ({ t: "close", node, into, reason: `split into ${into}`, session: "split000" })),
    );
    assert.deepEqual(
      rows.filter((x) => x.from).map((x) => [x.id, x.from]),
      [
        ["req:4", "req:1"],
        ["req:5", "req:1"],
        ["req:6", "req:2"],
        ["req:7", "req:2"],
      ],
    );
    const [g, source, piece] = await Promise.all([r.graph("proj"), around(r, "req:1"), around(r, "req:4")]);
    const got = nodes(g);
    assert.deepEqual([got["req:1"].state, got["req:1"].closed_by, got["req:1"].into, got["req:4"].state, got["req:5"].state], ["closed", "split", ["req:4", "req:5"], "open", "open"]);
    assert.deepEqual([...got["req:4"].msgs].sort(), [key("opener01"), k].sort());
    assert.ok(g.edges.some((e) => e.from === "req:4" && e.to === "req:1" && e.type === "parent" && e.source === "split"));
    assert.ok(source.includes("split into req:4,req:5"), source.join("\n"));
    assert.ok(piece.includes("up req:1"), piece.join("\n"));
  },

  "close: the request and its running dispatches end with the outcome; a `ref` to a closed request links the key and reopens nothing; closing again or an unknown one is refused": async (r) => {
    await seed(r, ask(1, "a question"), ask(2, "work"), dispatch("d-run", "researcher", "req:2"));
    const before = r.ledger("proj").length;
    const out = await recorded(r, { close: { "req:1": "answered: no change needed", "req:2": "dropped" } });
    for (const l of ["x req:1 closed: answered: no change needed", "x req:2 closed: dropped", "x d-run closed: dropped", open(0)]) assert.ok(out.includes(l), out.join("\n"));
    assert.deepEqual(bare(r.ledger("proj").slice(before)), [
      { t: "close", node: "req:1", reason: "answered: no change needed", session: null },
      { t: "close", node: "req:2", reason: "dropped", session: null },
      { t: "report", id: "d-run", status: "closed", reason: "dropped", session: null },
    ]);
    await refused(r, ["again", { close: { "req:1": "again" } }, "already closed"], ["unknown", { close: { "req:99": "again" } }, "no such request"]);
    assert.equal((await said(r, "asklater", { ref: "req:1" }))[0], `+ ${key("asklater")} -> req:1`);
    const { state, closed_by: by } = nodes(await r.graph("proj"))["req:1"];
    assert.deepEqual([state, by], ["closed", "close"]);
  },

  "fold: the duplicate closes into its target, which takes its messages; one already closed can still be folded; a request like the target is refused right after; folding again, an unknown one or into itself is refused": async (r) => {
    await seed(r, ask(1, "fix both follow-ups"), linked(1), ask(2, "the same need again"), linked(2), ask(3, "gone"), { t: "close", node: "req:3", reason: "dropped", ts: DAY, session: null }, ask(4, "unrelated"));
    const out = await recorded(r, { fold: { "req:2": "req:1", "req:3": "req:1" } });
    for (const l of ["x req:2 folded into req:1", "x req:3 folded into req:1", open(2)]) assert.ok(out.includes(l), out.join("\n"));
    assert.deepEqual(
      bare(r.ledger("proj").slice(-2)),
      ["req:2", "req:3"].map((node) => ({ t: "close", node, into: "req:1", reason: "folded into req:1", session: null })),
    );
    const got = nodes(await r.graph("proj"));
    assert.deepEqual(
      ["req:1", "req:2", "req:3"].map((n) => [got[n].state, got[n].closed_by]),
      [
        ["open", undefined],
        ["closed", "fold"],
        ["closed", "fold"],
      ],
    );
    assert.ok(got["req:1"].msgs.includes(key("opener02")));
    await refused(
      r,
      ["near", { msgs: { [key("foldnear")]: [{ text: "fix both follow-ups" }] } }, "near req:1 (open, lexical 1.00)"],
      ["again", { fold: { "req:2": "req:1" } }, "folded or split"],
      ["unknown", { fold: { "req:99": "req:1" } }, "both must be requests"],
      ["itself", { fold: { "req:1": "req:1" } }, "folds into another one"],
    );
  },

  "message links: a question is a null row; `also` links it later with a further row, `ref` links without a new request; around lists every key once": async (r) => {
    await seed(r, ask(1, "older request"), linked(1));
    const [q, yes, more] = ["question", "confirms", "more0000"].map(key);
    const links = () =>
      r
        .ledger("proj")
        .filter((x) => x.t === "msg")
        .slice(1)
        .map((x) => [x.key, x.reqs]);
    assert.equal((await recorded(r, { msgs: { [q]: null } }))[0], `= ${q} null`);
    assert.deepEqual((await said(r, "confirms", { text: "fix both follow-ups", also: [q] }, { ref: "req:1" })).slice(0, 3), [`+ req:2 ${yes} "fix both follow-ups" open`, `+ ${yes} -> req:1`, `+ ${q} -> req:2`]);
    await said(r, "more0000", { ref: "req:1", also: [q] });
    assert.deepEqual(links(), [
      [q, null],
      [yes, ["req:2", "req:1"]],
      [q, ["req:2"]],
      [more, ["req:1"]],
      [q, ["req:1"]],
    ]);
    assert.equal(r.ledger("proj").filter((x) => x.t === "req").length, 2);
    const keys = async (id) => (await around(r, id)).filter((l) => l.startsWith("msg ")).map((l) => l.split(" ")[1]);
    assert.deepEqual(await Promise.all([keys("req:1"), keys("req:2")]), [
      [key("opener01"), yes, more, q],
      [yes, q],
    ]);
  },

  "a decision on a request (`ref` + `record`) keeps it open, on the message's row or as a section line; show lists the latest one; the close-or-queue prompt comes only without an item state": async (r) => {
    await seed(r, ask(1, "which ledger"), ask(2, "undecided"));
    const prompt = "= req:1 stays open: close {req:1} if answered, state queued if work follows";
    const first = await said(r, "decide01", { ref: "req:1", record: "B: smaller ledger" });
    assert.ok(first.includes("+ req:1 decided: B: smaller ledger"), first.join("\n"));
    assert.equal(first.filter((l) => l === prompt).length, 1);
    const row = r.ledger("proj").at(-1);
    assert.deepEqual(bare([row]), [{ t: "msg", key: key("decide01"), session: "decide01", reqs: ["req:1"], records: { "req:1": "B: smaller ledger" } }]);
    const [listed, g, text] = await Promise.all([show(r, "request"), r.graph("proj"), around(r, "req:1")]);
    assert.deepEqual(listed, [`request req:1 decided ${row.ts.slice(0, 10)} "B: smaller ledger"`, 'request req:2 open "undecided"']);
    assert.deepEqual([nodes(g)["req:1"].decided.record, nodes(g)["req:2"].decided], ["B: smaller ledger", undefined]);
    assert.ok(!g.edges.some((e) => e.type === "decides"));
    assert.ok(text.includes(`decision ${row.ts.slice(0, 10)} ${key("decide01")} B: smaller ledger`), text.join("\n"));
    const same = await recorded(r, { msgs: { [key("decide02")]: [{ ref: "req:1", record: "B2: smallest ledger" }] }, state: { "req:1": "queued" } });
    const later = await said(r, "decide03", { ref: "req:1", record: "B3: keep the ledger" });
    for (const out of [same, later]) assert.ok(!out.includes(prompt), out.join("\n"));
    const heads = (lines, word) => lines.filter((l) => l.trimStart().startsWith(word)).map((l) => l.match(/B\d?: .*/)[0]);
    assert.deepEqual(
      [first, same, later].map((out) => heads(out, "earlier ")),
      [[], ["B: smaller ledger"], ["B2: smallest ledger", "B: smaller ledger"]],
    );
    assert.deepEqual(
      [first, same, later].map((out) => out.filter((l) => /^= req:1: if the new decision changes/.test(l)).length),
      [0, 1, 1],
    );
    const read = await around(r, "req:1");
    assert.deepEqual(heads(read, "decision "), ["B3: keep the ledger", "B2: smallest ledger", "B: smaller ledger"]);
    assert.ok(read.findLastIndex((l) => l.startsWith("decision ")) < read.findIndex((l) => l.startsWith("msg ")), read.join("\n"));
    await recorded(r, { state: { "req:1": null } });
    assert.match((await show(r, "request"))[0], /^request req:1 decided \S+ "B3: keep the ledger"$/);
    await said(r, "decide04", { ref: "req:1", record: "C: keep the D6 note", at: `${P}#D6` });
    assert.equal(r.read(`${A}/${P}`).split("C: keep the D6 note (on req:1)").length, 2);
    assert.equal(r.ledger("proj").at(-1).records, undefined);
    assert.equal(nodes(await r.graph("proj"))["req:1"].state, "open");
  },

  "the context ids of a running dispatch are judged by kind, those of a handed-back one no more": async (r) => {
    await seed(r, ask(1, "the work"), dispatch("d-ctx", "researcher", "req:1", "src/x.py", "src/x.py#run", "src/x.py#nope", "src/missing.py", "docs/guide.md", `${P}#S1`, `${P}#Z9`, "req:99", "freeform"));
    r.put("proj/docs/guide.md", "# User guide\n");
    const none = "names no id'd section or request";
    assert.deepEqual(await show(r, "anomaly"), [`! req:1: dispatch d-ctx src/x.py#nope: symbol not found; src/missing.py: names no file of the code root; ${P}#Z9: ${none}; req:99: ${none} (clear: rec {"resolve": {"d-ctx": "<reason>"}})`]);
    r.append("proj", report("d-ctx"));
    assert.deepEqual(await show(r, "anomaly"), []);
  },

  "a `done` outcome needs a landed commit or a live citation; a citation, bare or in brackets, closes nothing by itself": async (r) => {
    await seed(r, ask(1, "cited bare"), ask(2, "cited in brackets"), ask(3, "never cited"));
    const words = "needs a landed request commit or a live doc reference";
    await refused(r, ["no evidence", { close: { "req:1": "done" } }, words]);
    r.put(`${A}/${P}`, PLAN.replace("text one", "Reference req:1. Manual record (req:2)."));
    const [g, listed] = await Promise.all([r.graph("proj"), show(r, "request")]);
    assert.deepEqual(
      g.edges.filter((e) => e.type === "cites" && e.to.startsWith("req:")).map((e) => [e.from, e.to]),
      [
        [`${N}#S1`, "req:1"],
        [`${N}#S1`, "req:2"],
      ],
    );
    assert.deepEqual(
      listed.map((l) => l.split(" ").slice(1, 3).join(" ")),
      ["req:1 open", "req:2 open", "req:3 open"],
    );
    await said(r, "accepted", { ref: "req:3", record: "accepted" }); // a decision is no evidence
    await refused(r, ["decided only", { close: { "req:3": "done" } }, words]);
    const sha = (await r.git("proj", "rev-parse", "HEAD")).trim();
    const out = await recorded(r, { close: { "req:1": "done after reference", "req:3": "landed" }, commits: { "req:3": sha } });
    for (const l of ["x req:1 closed: done after reference", "x req:3 closed: landed"]) assert.ok(out.includes(l), out.join("\n"));
    assert.deepEqual(await show(r, "request"), ['request req:2 open "cited in brackets"']);
  },

  "seat: every row carries the full id of the session that runs rec, whichever message it records; without one, the key's prefix and one `seat: unknown` line": async (r) => {
    await seed(r);
    const [claude, codex, agy] = ["a1b2c3d4-claude-session", "22222222-codex-thread", "11111111-agy-conversation"];
    const [cmd, ...pre] = tool("docs_state");
    const seats = [
      ["CLAUDE_CODE_SESSION_ID", claude, claude],
      ["CODEX_THREAD_ID", codex, codex],
      ["ANTIGRAVITY_CONVERSATION_ID", agy, agy],
      ["CLAUDE_CODE_SESSION_ID", claude, "e5e5e5e5"],
      [null, "b1b2c3d4", "b1b2c3d4"],
    ];
    const runs = await Promise.all(
      seats.map(([name, id, from]) => {
        r.say(from);
        return r.exec(cmd, [...pre, "rec"], { cwd: "proj", extraEnv: name ? { [name]: id } : {}, input: JSON.stringify({ msgs: { [key(from.slice(0, 8))]: from === claude ? [{ text: "first" }] : null } }) });
      }),
    );
    assert.deepEqual(
      runs.map((p) => [p.rc, p.err.split("seat: unknown").length - 1]),
      [
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 0],
        [0, 1],
      ],
      runs.map((p) => p.all).join("\n"),
    );
    const rows = r.ledger("proj").slice(1);
    assert.deepEqual(
      rows.filter((x) => x.t === "req").map((x) => x.session),
      [claude],
    );
    assert.deepEqual(Object.fromEntries(rows.filter((x) => x.t === "msg").map((x) => [x.key, x.session])), Object.fromEntries(seats.map(([, id, from]) => [key(from.slice(0, 8)), id])));
  },

  "a key must name one manager message since opt-in in one local transcript": async (r) => {
    await seed(r);
    transcript(r, "gatetest", [typed("00000002", "before opt-in", { timestamp: "2025-12-31T00:00:00.000Z" }), typed("00000003", notification), typed("00000004", "record this manager request")]);
    for (const project of ["copy-a", "copy-b"]) transcript(r, "twofiles", [typed("00000005", "two copies")], project);
    const of = (k) => ({ msgs: { [k]: [{ text: "request" }] } });
    await refused(
      r,
      ["before opt-in", of("gatetest.00000002"), "at or after opt-in"],
      ["notification", of("gatetest.00000003"), "at or after opt-in"],
      ["no transcript", of("missing0.00000005"), "expected one local transcript", "found 0"],
      ["two transcripts", of("twofiles.00000005"), "expected one local transcript", "found 2"],
    );
    await recorded(r, of("gatetest.00000004"));
    assert.deepEqual(
      r
        .ledger("proj")
        .filter((x) => x.t === "msg")
        .map((x) => x.key),
      ["gatetest.00000004"],
    );
  },

  "show --clean --session: clean once every manager message of the session is recorded; a check that could not be made is a reason, never `clean`": async (r) => {
    await seed(r, { t: "msg", key: "cleanses.00000004", session: null, ts: DAY, reqs: null });
    const recordedOnes = [typed("00000002", "before opt-in", { timestamp: "2025-12-31T00:00:00.000Z" }), typed("00000003", notification), typed("00000004", "recorded")];
    transcript(r, "cleanses", recordedOnes);
    transcript(r, "oneowed0", [...recordedOnes, typed("00000006", "one more request")].slice(3));
    fs.mkdirSync(r.at(".claude/projects/t/unreadab.jsonl")); // found, and no program can read a directory
    const clean = async (session) => {
      const p = await r.run("docs_state", "proj", "show", "--clean", "--session", session);
      return [p.rc, p.out.trim()];
    };
    const [ok, owed, missing, broken] = await Promise.all(["cleanses", "oneowed0", "missing0", "unreadab"].map(clean));
    assert.deepEqual(
      [ok, owed, missing],
      [
        [0, "clean"],
        [1, "unrecorded manager messages: oneowed0.00000006 (record with docs_state.mjs rec)"],
        [1, "manager messages not checked: no local transcript of session missing0"],
      ],
    );
    assert.equal(broken[0], 1);
    assert.match(broken[1], /^manager messages not checked: session unreadab: /);
    fs.renameSync(r.at("proj/.git"), r.at("proj/moved.git"));
    r.put("proj/.git", "gitdir: nowhere\n");
    assert.deepEqual(await clean("cleanses"), [1, "git operation in progress not checked: git failed in the code root"]);
    fs.rmSync(r.at("proj/.git"));
    fs.renameSync(r.at("proj/moved.git"), r.at("proj/.git"));
    r.put(LEDGER, "");
    assert.deepEqual(await clean("cleanses"), [1, "manager messages and hand-backs not checked: the ledger has no `optin` row"]);
  },

  "around reads a message's words from its transcript: typed text, a quote, an option answer, a key by record id, a notice; a missing, ambiguous, absent or unreadable one is named, never an error": async (r) => {
    const all = ["words000.00000011", "words000.00000012", "words000.00000021", "words000.00000041", "words000.00000051", "missing0.00000061", "twofiles.00000071", "words000.00000099"];
    const msg = (k, n) => ({ t: "msg", key: k, session: null, ts: DAY, reqs: [`req:${n}`] });
    await seed(r, ask(1, "one", { msg: all[0] }), ask(2, "two", { msg: "unreadab.00000081" }), ...all.map((k) => msg(k, 1)), msg("unreadab.00000081", 2));
    const question = { question: "Which path?", header: "Path", options: [{ label: "Option A" }, { label: "Option B" }] };
    transcript(r, "words000", [
      typed("00000011", "please use token: quartzfox42 for the job\nsecond line"),
      typed("00000012", 'a reply to quote\n<assistant_citations>[{"citation":{"text":"the plan line","comment":"a note"}}]</assistant_citations>'),
      { type: "assistant", uuid: "asked", message: { role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "AskUserQuestion", input: { questions: [question] } }] } },
      { ...typed("00000020", [{ type: "tool_result", tool_use_id: "tu1", content: "answered" }]), uuid: "00000021-1111", promptSource: undefined, toolUseResult: { answers: { "Which path?": "Option B" } } },
      typed("00000042", "legacy text", { uuid: "00000041-1111" }),
      typed("00000051", notification, { origin: { kind: "task-notification" } }),
    ]);
    for (const project of ["copy-a", "copy-b"]) transcript(r, "twofiles", [typed("00000071", "two copies")], project);
    fs.mkdirSync(r.at(".claude/projects/t/unreadab.jsonl"));
    const [one, two] = await Promise.all([around(r, "req:1"), around(r, "req:2")]);
    assert.deepEqual(one.slice(1), [
      "msg words000.00000011 2026-12-02",
      "  | please use token: quartzfox42 for the job",
      "  | second line",
      "msg words000.00000012 2026-12-02",
      "  | a reply to quote",
      "  > the plan line -- a note",
      "msg words000.00000021 2026-12-02",
      "  ? Which path? -> Option B",
      "msg words000.00000041 2026-12-02",
      "  | legacy text",
      "msg words000.00000051 (automated notice)",
      "msg missing0.00000061 (no transcript on this host)",
      "msg twofiles.00000071 (ambiguous: 2 transcripts)",
      "msg words000.00000099 (not found in its transcript)",
    ]);
    assert.deepEqual(two.slice(1), ["msg unreadab.00000081"]);
  },

  "words compared: stopwords and words under 3 letters dropped, the first 6 letters kept; Chinese by overlapping pairs, one character as itself": async (r) => {
    await seed(r, ...base, ask(6, "parser follow-ups 2026.12"), ask(7, "\u8d26\u672c\u8bf7"), ask(8, "\u6863"));
    const near = (s, text, id) => [text, { msgs: { [key(s)]: [{ text }] } }, `near ${id} (open, lexical 1.00)`]; // 1.00 = the same words after the cut
    await refused(r, near("words001", "The parsers followed by a 2026.19 x", "req:6"), near("words002", "\u8d26\u672c \u672c\u8bf7", "req:7"), near("words003", "is \u6863", "req:8"));
  },

  "a new request like an earlier one, open or closed, is refused naming it and both ways on; so is a new request with a record": async (r) => {
    await seed(r, ...base, { t: "close", node: "req:5", reason: "dropped", ts: DAY, session: null });
    const one = (s, item) => ({ msgs: { [key(s)]: [item] } });
    await refused(
      r,
      ["English", one("similar1", { text: "parser follow-ups in the ledger for the reviewer" }), "near req:1 (open, lexical ", '"ref"', '"new"'],
      ["Chinese + English", one("similar2", { text: "\u8d26\u672c\u8bf7\u6c42 \u8bf4\u660e the ledger" }), "near req:2 (open, lexical "],
      ["closed", one("similar3", { text: BASE[4] }), "near req:5 (closed, lexical 1.00)"],
      ["record", one("similar4", { text: "accept option B", record: "B: smaller ledger" }), "makes it a decision"],
    );
  },

  "`new` accepts it: the reason is on its row, the near requests are listed best first": async (r) => {
    await seed(r, ...base);
    const reason = "the reviewer's own copy, a separate need";
    const out = marks(await said(r, "similar5", { text: "parser follow-ups in the ledger for the reviewer", new: reason }));
    assert.deepEqual(
      out.map((l) => l.replace(/ 0\.\d\d /, " <score> ")),
      [`? req:6 near req:1 <score> open "${BASE[0]}"`, `? req:6 near req:4 <score> open "${BASE[3]}"`],
    );
    assert.equal(r.ledger("proj").find((x) => x.id === "req:6").new, reason);
  },

  "an unrelated request lists only what its own session touched last; a `ref` item and split parts are not compared": async (r) => {
    const own = "similar6-own-session";
    await seed(r, ...base.map((x, i) => (i < 2 ? { ...x, session: own } : x)));
    r.say(own);
    const out = await recorded(r, { msgs: { [key("similar6")]: [{ text: "vacation photos of the garden" }] } }, own);
    assert.deepEqual(marks(out), [`? req:6 near req:2 recent open "${LEDGER_NOTE}"`, `? req:6 near req:1 recent open "${BASE[0]}"`]);
    assert.deepEqual(marks(await said(r, "similar7", { ref: "req:2" })), []);
    const split = await said(r, "similar8", { text: BASE[0], from: "req:5" }, { text: BASE[0], from: "req:5" });
    assert.ok(split.includes("x req:5 split into req:7,req:8"), split.join("\n"));
    assert.deepEqual(marks(split), []);
  },

  "title: new, split, top-level part without msgs, keeps on reword, reword + title prints no hint, refusals, hint uses reply_language or fallback": async (r) => {
    await seed(r, ask(1, "first request"), linked(1), ask(2, "closed request"), linked(2), { t: "close", node: "req:2", reason: "done", ts: DAY, session: null });
    const item = (...x) => ({ msgs: { [key("title000")]: x } });
    // new without title prints hint with fallback language; ref alone does not
    const noLang = await said(r, "title001", { text: "alpha task" });
    assert.ok(noLang.includes('= req:3 no title: {"title": {"req:3": "<about 20 full-width characters, in the Manager\'s language>"}}'), noLang.join("\n"));
    const refOnly = await said(r, "title002", { ref: "req:3" });
    assert.ok(!refOnly.some((l) => l.includes("no title")), refOnly.join("\n"));
    // reply_language in options.json appears in hint
    r.put(".agent-pm-kit/options.json", JSON.stringify({ reply_language: "zh-TW" }));
    const withLang = await said(r, "title003", { text: "beta task" });
    assert.ok(withLang.includes('= req:4 no title: {"title": {"req:4": "<about 20 full-width characters, in zh-TW>"}}'), withLang.join("\n"));
    // new with title prints no hint; around shows title line right after node line
    const titled = await said(r, "title004", { text: "gamma task", title: "Gamma 標題" });
    assert.ok(!titled.some((l) => l.includes("no title")), titled.join("\n"));
    const ar5 = await around(r, "req:5");
    assert.deepEqual(ar5.slice(0, 2), ["node req:5 request", 'title "Gamma 標題"']);
    // top-level title part sets several titles (open and closed) without msgs; no msg row written, msgs unchanged, texts untouched
    const msgCountBefore = r.ledger("proj").filter((x) => x.t === "msg").length;
    const batch = await recorded(r, { title: { "req:1": "第一需求", "req:2": "已結案需求" } });
    assert.ok(batch.includes("~ req:1 title: (none) -> 第一需求"), batch.join("\n"));
    assert.ok(batch.includes("~ req:2 title: (none) -> 已結案需求"), batch.join("\n"));
    assert.equal(r.ledger("proj").filter((x) => x.t === "msg").length, msgCountBefore);
    const change1 = await recorded(r, { title: { "req:1": "第一需求新版" } });
    assert.ok(change1.includes("~ req:1 title: 第一需求 -> 第一需求新版"), change1.join("\n"));
    const gBefore = nodes(await r.graph("proj"));
    assert.deepEqual([gBefore["req:1"].title, gBefore["req:1"].text, gBefore["req:1"].texts, gBefore["req:1"].msgs], ["第一需求新版", "first request", undefined, [key("opener01")]]);
    assert.equal(gBefore["req:2"].title, "已結案需求");
    // reword without title keeps old title and prints no hint; reword + title in one call prints no hint
    const reword1 = await said(r, "title005", { ref: "req:1", text: "first request reworded" });
    assert.ok(!reword1.some((l) => l.includes("no title")), reword1.join("\n"));
    const reword4 = await recorded(r, { msgs: { [key("title006")]: [{ ref: "req:4", text: "beta task reworded" }] }, title: { "req:4": "Beta 新標題" } });
    assert.ok(!reword4.some((l) => l.includes("no title")), reword4.join("\n"));
    const gAfter = nodes(await r.graph("proj"));
    assert.deepEqual([gAfter["req:1"].title, gAfter["req:1"].text, gAfter["req:1"].texts.length], ["第一需求新版", "first request reworded", 1]);
    assert.deepEqual([gAfter["req:4"].title, gAfter["req:4"].text], ["Beta 新標題", "beta task reworded"]);
    // split parts with title print no hint
    const splitOut = await said(r, "title007", { text: "part one", title: "部分一", from: "req:3" }, { text: "part two", title: "部分二", from: "req:3" });
    assert.ok(!splitOut.some((l) => l.includes("no title")), splitOut.join("\n"));
    const gSplit = nodes(await r.graph("proj"));
    assert.deepEqual([gSplit["req:6"].title, gSplit["req:7"].title], ["部分一", "部分二"]);
    // refusals: unknown request, empty, multiline, equal title, title on ref item, split of retitled request
    await refused(
      r,
      ["unknown req", { title: { "req:99": "X" } }, "not a request of the ledger"],
      ["empty title", { title: { "req:1": "   " } }, "must be one non-empty line"],
      ["multiline title", { title: { "req:1": "a\nb" } }, "must be one non-empty line"],
      ["equal title", { title: { "req:1": "第一需求新版" } }, "nothing to change"],
      ["title on ref", item({ ref: "req:1", title: "不允許" }), "keys from ref, text, at, record, also"],
      ["empty new title", item({ text: "delta", title: "   " }), "`title` must be one non-empty line"],
      ["split retitled", { ...item({ text: "x", from: "req:4" }, { text: "y", from: "req:4" }), title: { "req:4": "衝突標題" } }, "retitled in this call"],
    );
  },
});
