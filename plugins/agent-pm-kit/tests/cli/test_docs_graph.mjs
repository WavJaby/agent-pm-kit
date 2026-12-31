// SPDX-License-Identifier: MIT
// docs_graph (json, around, path, candidates, modules), docs_landed, the project root and the shared corpus. Black-box through tests/tool.mjs; process counts come from git's own trace.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { cases, has, lacks, NOTES, PRIVATE } from "../repo.mjs";

const A = `proj/${PRIVATE}`;
const T = ".agent/plan/topic/";
const lines = (s) => s.split("\n").filter(Boolean);
const doc = (front, body = "# x\n") => `---\n${front}\n---\n\n${body}`;
/** Project proj: committed code files, then uncommitted corpus files (relative to docs/.agent). */
const seed = async (r, code, corpus = {}) => {
  await r.repo("proj", { "pyproject.toml": '[project]\nname = "demo"\n', ...code }, { commit: true });
  for (const [rel, text] of Object.entries(corpus)) r.put(`${A}/${rel}`, text);
};
const around = async (r, ...ids) => lines(await r.ok("docs_graph", "proj", "around", ...ids));
const reads = (out) => out.filter((l) => l.startsWith("read:"));

/** The project of the edge cases; a.c changed after a.md's code_at. */
const topic = async (r) => {
  await seed(r, { "src/a.c": "int a;\n" });
  const first = (await r.git("proj", "rev-parse", "HEAD")).trim();
  r.put("proj/src/a.c", "int a = 1;\n");
  await r.save("proj", "edit");
  const files = {
    "README.md": "# Topic\n\nIndex.\n",
    "a.md": `---\nkind: plan\ncode_at: ${first}\nrelations:\n  - {type: extends, to: b.md}\n  - type: blocks\n    to: sub/c.md\n---\n# A\n\nSee [b's S1](b.md#S1) and [b missing](b.md#S9), cites [a](src/a.c).\n`,
    "b.md": "# B\n\n## S1 First\n\ntext\n\n## S2 Second\n\nmore\n",
    "d.md": "---\nrelations:\n  - {type: extends, to: nowhere.md}\n  - {type: Bad Type, to: a.md}\n  - just-a-string\n  - {type: parent, to: a.md}\n---\n# D\n",
    "e.md": "---\nparent: f.md\n---\n# E\n",
    "f.md": "---\nparent: e.md\n---\n# F\n",
    "g.md": "---\nparent: missing.md\n---\n# G\n",
    "sub/README.md": "# Sub\n",
    "sub/c.md": "---\nparent: ../a.md\n---\n# C\n",
    "sub/h.md": "# H\n\n`docs/.agent/plan/topic/b.md` mentioned.\n",
    "big.md": `# Big\n\n${"x".repeat(2552)}\n`, // 2560 bytes, 3 lines
  };
  for (const [rel, text] of Object.entries(files)) r.put(`${A}/plan/topic/${rel}`, text);
};
/** Edges as "from type[:rel] to", without the topic prefix. */
const edges = (g) => g.edges.map((e) => `${e.from.replace(T, "")} ${e.type}${e.rel ? `:${e.rel}` : ""} ${e.to.replace(T, "")}`);
const parents = (g) => Object.fromEntries(g.edges.filter((e) => e.type === "parent").map((e) => [e.from.replace(T, ""), `${e.to.replace(T, "")} ${e.source}`]));

cases("docs_graph", {
  "dates: from measured, headings or a data file's name, never git; around prints them and lists neighbours of one hop and direction newest first": async (r) => {
    await seed(
      r,
      {},
      {
        "plan/t/a.md": "# A\n\n[old](old.md) [none](none.md) [new](new.md) [same](same.md)\n\n<!-- data:begin evidence/runs-20260105.csv -->\n<!-- data:end -->\n\n## S1 done 2026-03-04\n\n## S2 plain\n",
        "plan/t/old.md": "# Old 2026-01-01\n\n## Rerun 2025-12-31\n\nbody 2026-09-09\n",
        "plan/t/new.md": "---\nmeasured: 2026-02-02, host A\n---\n# New 2026-08-08\n\n## S1 none\n",
        "plan/t/same.md": "# Same 2026-01-01\n",
        "plan/t/none.md": "# None\n",
        "plan/t/evidence/runs-20260105.csv": "a\n1\n",
      },
    );
    const g = await r.graph("proj");
    const date = Object.fromEntries(g.nodes.map((n) => [n.id.replace(".agent/plan/t/", ""), n.date]));
    assert.deepEqual([date["a.md"], date["a.md#S1"], date["a.md#S2"], date["old.md"], date["new.md"], date["new.md#S1"], date["none.md"], date["evidence/runs-20260105.csv"]], ["2026-03-04", "2026-03-04", undefined, "2026-01-01", "2026-02-02", "2026-02-02", undefined, "2026-01-05"]);
    const out = await around(r, "plan/t/a.md");
    assert.match(out[0], /^node plan\/t\/a\.md .*L 2026-03-04/);
    assert.deepEqual(
      out
        .filter((l) => /^(1 out|data )/.test(l))
        .map((l) =>
          l
            .replace(/ L\d+/, "")
            .replace("plan/t/", "")
            .replace(/^data \S+/, "data"),
        ),
      ["1 out link new.md 2026-02-02", "data evidence/runs-20260105.csv 2026-01-05", "1 out link old.md 2026-01-01", "1 out link same.md 2026-01-01", "1 out link none.md undated"],
    );
  },

  "json: parents by location and by frontmatter, link / mention / relation / citation edges; every bad edge is a finding, and docs_drift lists the same ones": async (r) => {
    await topic(r);
    const g = await r.graph("proj");
    assert.equal(g.schema, 1);
    const up = parents(g);
    assert.deepEqual(
      ["b.md", "sub/README.md", "sub/h.md", "sub/c.md", "e.md", "f.md"].map((d) => up[d]),
      ["README.md location", "README.md location", "sub/README.md location", "a.md frontmatter", "README.md location", "e.md frontmatter"],
    ); // e.md <-> f.md: the dropped override falls back
    const all = edges(g);
    for (const e of ["a.md link b.md#S1", "sub/h.md mention b.md", "a.md relation:extends b.md", "a.md relation:blocks sub/c.md"]) assert.ok(all.includes(e), `${e}\n${all.join("\n")}`);
    assert.deepEqual(
      g.edges.filter((e) => e.type === "cites").map((e) => [e.to, e.state]),
      [["src/a.c", "CHANGED"]],
    );
    has(g.findings.join("\n"), "no section S9", "nowhere.md", "Bad Type", "just-a-string", "`parent` has its own field", "missing.md", "closes a cycle");
    has((await r.run("docs_drift", "proj", "--only", "graph")).out, `=== graph: ${g.findings.length} ===`);
  },

  "around: node, parent, children, edges and code state, one line each; several ids print in order; --best-effort reports a bad id in place, without it the run fails": async (r) => {
    await topic(r);
    r.put("proj/src/u.go", "package main\nfunc x() {}\n");
    const text = (...ids) => r.ok("docs_graph", "proj", "around", ...ids);
    const [a, c, both, best, section, big] = await Promise.all([text("plan/topic/a.md"), text("src/a.c"), text("plan/topic/a.md", "src/a.c"), text("--best-effort", "plan/topic/a.md", "no/such.md", "src/u.go#x", "src/a.c"), text("docs/.agent/plan/topic/b.md#S1"), text("plan/topic/big.md")]);
    const out = lines(a);
    assert.match(out[0], /^node plan\/topic\/a\.md plan /);
    assert.equal(out[1], "up plan/topic/README.md");
    for (const l of ["down plan/topic/sub/c.md", "1 out link plan/topic/b.md#S1 L11 undated", "1 out relation:extends plan/topic/b.md undated"]) assert.ok(out.includes(l), a);
    assert.ok(
      out.some((l) => l.startsWith("code CHANGED src/a.c L11")),
      a,
    );
    assert.equal(lines(c)[0], "node src/a.c code 1L");
    has(c, "code CHANGED plan/topic/a.md L11");
    assert.equal(both, `${a.trimEnd()}\n\n${c}`);
    const blocks = best.trim().split("\n\n");
    assert.deepEqual([blocks.length, blocks[0], blocks[3]], [4, a.trim(), c.trim()]);
    assert.match(blocks[1], /^error no\/such\.md:/);
    assert.match(blocks[2], /^error src\/u\.go#x:.*no language backend/s);
    assert.deepEqual(lines(section).slice(0, 3), ["node plan/topic/b.md#S1 section L3-6 undated", "read: Read docs/.agent/plan/topic/b.md offset=3 limit=4", "up plan/topic/b.md"]);
    has(section, "1 in link plan/topic/a.md L11");
    assert.equal(lines(big)[0], "node plan/topic/big.md 2.5KB 3L undated");
    for (const id of ["no/such.md", "src/u.go#x"]) assert.notEqual((await r.run("docs_graph", "proj", "around", id)).rc, 0, id);
  },

  "path: the shortest edge path in either direction; docs_frontmatter writes parent and relations the graph reads, and refuses a type with its own field": async (r) => {
    await topic(r);
    assert.deepEqual(lines(await r.ok("docs_graph", "proj", "path", "plan/topic/sub/h.md", "src/a.c")), ["plan/topic/sub/h.md -mention-> plan/topic/b.md", "plan/topic/b.md <-link- plan/topic/a.md", "plan/topic/a.md -cites-> src/a.c"]);
    const front = (fields) => r.put("front.json", JSON.stringify({ [`${T}g.md`]: { kind: "plan", one_line: "G", ...fields } }));
    front({ parent: "a.md", relations: [{ type: "blocks", to: "b.md" }] });
    await r.ok("docs_frontmatter", "proj", r.at("front.json"), "--write");
    const g = await r.graph("proj");
    assert.equal(parents(g)["g.md"], "a.md frontmatter");
    assert.ok(edges(g).includes("g.md relation:blocks b.md"));
    assert.ok(!g.findings.some((f) => f.startsWith(`${T}g.md`)), g.findings.join("\n"));
    front({ relations: [{ type: "derived_from", to: "b.md" }] });
    const bad = await r.run("docs_frontmatter", "proj", r.at("front.json"));
    assert.notEqual(bad.rc, 0);
    has(bad.out, "derived_from");
  },

  "candidates: too big for one Read, or grown since its one_line was set (across a rename too); no usable history is unmeasurable; nothing is written": async (r) => {
    const [below, above] = [4110, 11427]; // both edges of the measured gap the growth threshold sits in
    const [readLines, readBytes] = [2000, 25_000 * 4]; // the harness Read tool: lines, tokens at ~4 bytes
    const pad = (n) => `${"y".repeat(n - 1)}\n`;
    const plan = (oneLine, body = "") => doc(`kind: plan\none_line: ${oneLine}`, `# T\n${body}`);
    const put = (name, ...x) => r.put(`${A}/plan/topic/${name}.md`, plan(...x));
    await seed(r, {});
    put("old", "Present when the history starts");
    await r.repo(A, {}, { commit: true });
    for (const n of ["grown", "steady", "reworded", "moved-from"]) put(n, `The ${n} plan`);
    await r.save(A, "add four");
    put("grown", "The grown plan", pad(above));
    put("steady", "The steady plan", pad(below));
    put("reworded", "The reworded plan, now covering more", pad(above));
    put("old", "Present when the history starts", pad(above));
    put("moved-from", "The moved-from plan", pad(above));
    await r.save(A, "grow and reword");
    await r.git(A, "mv", "plan/topic/moved-from.md", "plan/topic/moved.md");
    await r.save(A, "rename only");
    put("fresh", "Never committed", pad(above));
    put("long", "Many short lines", "l\n".repeat(readLines + 1));
    put("wide", "Few long lines", pad(readBytes + 1));
    const status = () => r.git(A, "status", "--porcelain", "-uall");
    const before = await status();
    const out = lines(await r.ok("docs_graph", "proj", "candidates"));
    const by = (kind) =>
      out
        .filter((l) => l.split(/\s+/)[0] === kind)
        .map((l) => l.split(/\s+/)[1])
        .sort();
    assert.deepEqual(by("size"), ["plan/topic/long.md", "plan/topic/wide.md"]);
    assert.deepEqual(by("growth"), ["plan/topic/grown.md", "plan/topic/moved.md"]);
    assert.ok(
      out.some((l) => l.startsWith(`growth plan/topic/grown.md  +${(above / 1024).toFixed(1)}KB since `)),
      out.join("\n"),
    );
    has(out.join("\n"), "unmeasurable  plan/topic/old.md  history starts with its current one_line", "unmeasurable  plan/topic/fresh.md  never committed");
    assert.equal(await status(), before);
  },

  "symbol intake: the read line, same-file callees with every match of an ambiguous name, a class's own members and a constant left out; a stale id gets a did-you-mean and the outline": async (r) => {
    await seed(r, {
      "pkg/intake.py":
        'def helper(x):\n    """Double x: a helper."""\n    return x * 2\n\n\n' + // 1-3
        'def main(a):\n    """Entry point."""\n    return helper(a) + helper(a) + Box.run(a) + Other.run(a)\n\n\n' + // 6-8
        'class Box:\n    """Holds a value."""\n\n    def run(self, a):\n        """Box run."""\n        return a\n\n    def size(self):\n        return 1\n\n\n' + // 11-19
        "class Other:\n    def run(self, a):\n        return a\n", // 22-24
      "pkg/attr.py": "LIMIT = 3\ndef use():\n    return LIMIT\n",
    });
    const [main, box, use, stale] = await Promise.all(["intake.py#main", "intake.py#Box", "attr.py#use", "intake.py#helpe"].map((id) => around(r, `pkg/${id}`)));
    assert.deepEqual(main.slice(0, 8), [
      "node pkg/intake.py#main code L6-8",
      "read: Read pkg/intake.py offset=6 limit=3",
      "calls (same file):",
      "  L1-1 def helper(x): -- Double x: a helper.",
      "  L11-11 class Box: -- Holds a value.",
      "  L14-14 def run(self, a): -- Box run.",
      "  L22-22 class Other:",
      "  L23-23 def run(self, a):",
    ]);
    assert.deepEqual(box, ["node pkg/intake.py#Box code L11-19", "read: Read pkg/intake.py offset=11 limit=9", "up pkg/intake.py"]);
    assert.deepEqual(use, ["node pkg/attr.py#use code L2-3", "read: Read pkg/attr.py offset=2 limit=2", "up pkg/attr.py"]);
    assert.deepEqual(stale, ["`pkg/intake.py#helpe`: symbol not found; did you mean helper", "outline pkg/intake.py:", "L1-3 helper", "L6-8 main", "L11-19 Box", "L14-16 Box.run", "L18-19 Box.size", "L22-24 Other", "L23-24 Other.run"]);
  },

  "outline: overloads with varargs and members of a type with arguments stand under their type": async (r) => {
    await seed(r, {
      "src/K.java": "class K {\n    void run() {}\n    void run(int a, String... rest) {}\n    class In { void g() {} }\n}\n",
      "src/f.rs": "pub struct Foo<T>(T);\nimpl Foo<u32> {\n    pub fn new() {}\n}\nimpl Foo<u64> {\n    pub fn new() {}\n}\nimpl Default for Foo<u8> {\n    fn default() -> Self { todo!() }\n}\n",
    });
    const names = async (file) => (await around(r, `${file}#nope`)).filter((l) => /^L\d/.test(l)).map((l) => l.replace(/^\S+ /, ""));
    assert.deepEqual(await names("src/K.java"), ["K", "K.run()", "K.run(int,String...)", "K.In", "K.In.g"]);
    assert.deepEqual(await names("src/f.rs"), ["Foo", "Foo<u32>.new", "Foo<u64>.new", "Foo<Default>.default"]);
  },

  "symbol intake over the cap: a class reads per member, a function in parts, callees that do not fit are named": async (r) => {
    const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    await seed(r, {
      "pkg/big.py": `class Big:\n    """Many members."""\n${many(80, (i) => `    def m${i}(self):\n        return ${i}\n`).join("")}`,
      "pkg/long.py": `def big_fn():\n${"    x = 1\n".repeat(319)}`,
      "pkg/many.py": `${many(150, (i) => `def f${i}():\n    return ${i}\n`).join("")}def gather():\n    return ${many(150, (i) => `f${i}()`).join(" + ")}\n`,
    });
    const [big, long, gather] = await Promise.all(["big.py#Big", "long.py#big_fn", "many.py#gather"].map((id) => around(r, `pkg/${id}`)));
    assert.deepEqual([big[0], big[1], big[80], big[81]], ["node pkg/big.py#Big code L1-162", "read: Read pkg/big.py offset=3 limit=2  L3-4 Big.m0", "read: Read pkg/big.py offset=161 limit=2  L161-162 Big.m79", "up pkg/big.py"]);
    assert.deepEqual(long.slice(0, 5), ["node pkg/long.py#big_fn code L1-320", "read: in parts of <= 150 lines", "read: Read pkg/long.py offset=1 limit=150", "read: Read pkg/long.py offset=151 limit=150", "read: Read pkg/long.py offset=301 limit=20"]);
    // 150 lines - read line - calls line = 148 for callees, one of them the `+k more` line
    assert.deepEqual([gather[2], gather[3], gather[149], gather[150]], ["calls (same file):", "  L1-1 def f0():", "  L293-293 def f146():", "+3 more callees: f147, f148, f149"]);
    assert.match(gather[151], /^up /);
  },

  "whole-node intake: a doc's outer sections, `##` headings when no id, what fits the budget; a small file as one read, a big one as spans; a request's citing section and the code it cites": async (r) => {
    await seed(
      r,
      {
        "pkg/small.py": "def a():\n    return 1\n",
        "pkg/tops.py": Array.from({ length: 80 }, (_, i) => `def f${i}():\n    x = ${i}\n    return x\n`).join(""), // f_i = 3i+1 .. 3i+3
      },
      {
        "plan/topic/w.md": doc("kind: plan\none_line: w", "# W\n\n## P1 Parent\n\ntext\n\n### C1 Child\n\nchild\n\n## Q1 Other\n\nmore\n"), // C1 inside P1 L8-15; Q1 L16-18
        "plan/topic/big.md": `# Big\n\n## A1 One\n${"x\n".repeat(99)}## B2 Two\n${"y\n".repeat(79)}`, // 100 + 80 lines > 150
        "plan/topic/h2.md": "# H\n\n## Scope\n\nbody\n\n### Deep\n\nx\n\n## Plan\n\ny\n",
        "plan/topic/r.md": "# R\n\n## R1 Asked\n\nFor req:7, edit [a](pkg/small.py#a).\n",
      },
    );
    r.append("proj", { t: "req", id: "req:7", text: "asked", msg: "a1b2c3d4.00000001" });
    const [w, big, h2, small, tops, req] = await Promise.all(["plan/topic/w.md", "plan/topic/big.md", "plan/topic/h2.md", "pkg/small.py", "pkg/tops.py"].map((id) => around(r, id)).concat(around(r, "pkg/small.py#a", "req:7")));
    const at = (name) => `read: Read docs/.agent/plan/topic/${name}.md offset=`;
    assert.deepEqual(reads(await around(r, "req:7")), reads(req.slice(req.indexOf("node req:7 request")))); // alone too: the cited symbol is no node of the call
    assert.deepEqual(reads(w), [`${at("w")}8 limit=8  L8-15 P1`, `${at("w")}16 limit=3  L16-18 Q1`]);
    assert.deepEqual(
      big.filter((l) => /^(read:|\+)/.test(l)),
      [`${at("big")}3 limit=100  L3-102 A1`, "+1 more: B2"],
    );
    assert.deepEqual(reads(h2), [`${at("h2")}3 limit=8  L3-10 Scope`, `${at("h2")}11 limit=3  L11-13 Plan`]);
    assert.deepEqual(reads(small), ["read: Read pkg/small.py"]);
    assert.deepEqual([reads(tops).length, reads(tops)[0], reads(tops)[49]], [50, "read: Read pkg/tops.py offset=1 limit=3  L1-3 f0", "read: Read pkg/tops.py offset=148 limit=3  L148-150 f49"]);
    assert.deepEqual(
      tops.filter((l) => l.startsWith("+")),
      [`+30 more: ${Array.from({ length: 30 }, (_, i) => `f${i + 50}`).join(", ")}`],
    );
    assert.deepEqual(reads(req.slice(req.indexOf("node req:7 request"))), [`${at("r")}3 limit=3  L3-5 plan/topic/r.md#R1`, "read: Read pkg/small.py offset=1 limit=2  L1-2 pkg/small.py#a"]);
  },

  "legacy marker: under `migration: incremental` every listing marks a legacy doc by one rule; without the flag none does": async (r) => {
    const open = "## S1 Open\n";
    await seed(
      r,
      { "t/x.py": "X = 1\n" },
      {
        "plan/t/README.md": doc("kind: plan\none_line: clean README", `# t\n\n<!-- index:begin -->\n<!-- index:end -->\n\n${open}`),
        "plan/t/a.md": doc("kind: plan", `# a\n\n${open}`), // legacy: no one_line
        "plan/t/b.md": doc("kind: plan\none_line: migrated", `# b\n\n${open}`),
        ".project-docs": "owner: pm-a\r\nmigration: incremental\r\n",
      },
    );
    r.append("proj", ...["README", "a", "b"].map((d) => ({ t: "state", node: `.agent/plan/t/${d}.md#S1`, value: "queued", ts: "2026-12-01T00:00:00.000Z" })));
    const why = "no `one_line`";
    const drift = async (...ids) => lines((await r.run("docs_drift", "proj", "--legacy", ...ids)).all);
    const [a, section, readme, show, named, none] = await Promise.all([
      around(r, "plan/t/a.md"),
      around(r, "plan/t/a.md#S1"),
      around(r, "plan/t/README.md"),
      r.ok("docs_state", "proj", "show"),
      drift("plan/t/a.md#S1", "docs/.agent/plan/t/a.md", "plan/t/b.md", "t/x.py", "req:7"),
      drift("t/x.py", "req:7", "plan/t/b.md"),
    ]);
    assert.ok(a[0].startsWith("node plan/t/a.md ") && a[0].endsWith(` legacy (${why})`), a[0]);
    assert.ok(a.includes("up plan/t/README.md"));
    assert.ok(section[0].endsWith(` legacy (${why})`) && section.includes(`up plan/t/a.md legacy (${why})`), section.join("\n"));
    assert.ok(!readme[0].includes("legacy") && readme.includes(`down plan/t/a.md legacy (${why})`) && readme.includes("down plan/t/b.md"), readme.join("\n"));
    has(show, "next plan/t/a.md#S1 legacy Open\n", "next plan/t/b.md#S1 Open\n");
    assert.deepEqual(named, [`plan/t/a.md#S1 ${why}`, `docs/.agent/plan/t/a.md ${why}`]);
    assert.deepEqual(none, []); // the dispatch hook reads every line as a node
    await r.ok("docs_readme", "proj", "--write");
    has(r.read(`${A}/plan/t/README.md`), "| [`a.md`](a.md) legacy |", "| [`b.md`](b.md) |");
    r.put(`${A}/.project-docs`, "owner: pm-a\r\n");
    await r.ok("docs_readme", "proj", "--write");
    assert.deepEqual(await drift("plan/t/a.md#S1"), []);
    lacks(r.read(`${A}/plan/t/README.md`) + (await around(r, "plan/t/README.md")).join("\n") + (await r.ok("docs_state", "proj", "show")), "legacy");
  },

  "around: git processes do not grow with the data files judged, and an unrelated doc's deleted citation is not resolved": async (r) => {
    const count = {};
    await Promise.all(
      [3, 40].map(async (n) => {
        const dir = `p${n}`;
        await r.repo(dir, { "pyproject.toml": "" }, { commit: true });
        const ids = Array.from({ length: n }, (_, i) => i + 1);
        const data = Object.fromEntries(ids.map((i) => [`report/evidence/d${i}.csv`, "a,b\n1,2\n"]));
        await r.repo(`${dir}/${PRIVATE}`, { "report/R1.md": `# R1\n\n${ids.map((i) => `- [d${i}](evidence/d${i}.csv)\n`).join("")}`, ...data }, { commit: true });
        r.put(`${dir}/${PRIVATE}/report/evidence/d1.csv`, "a,b\n3,4\n"); // the dirty path runs too
        const p = await r.traced("docs_graph", dir, "around", "report/R1.md");
        has(p.out, `d${n}.csv`);
        count[n] = p.gits.length;
      }),
    );
    assert.ok(count[3] > 0);
    assert.equal(count[40], count[3]);
    await seed(r, { "src/gone.c": "int gone;\n" }, { "report/R1.md": "# R1\n", "report/R2.md": "# R2\n\nSee [gone](src/gone.c).\n" });
    await r.git("proj", "rm", "-q", "src/gone.c");
    await r.git("proj", "commit", "-qm", "remove");
    const asked = async (id) => (await r.traced("docs_graph", "proj", "around", id)).gits.filter((argv) => argv.includes("--diff-filter=D")).length;
    assert.ok((await asked("report/R2.md")) > 0); // the search for the deleting commit
    assert.equal(await asked("report/R1.md"), 0);
  },

  "a data file's time is its newest commit, a merge resolved by hand included": async (r) => {
    await seed(r, {});
    const day = (n) => `2026-01-0${n}T00:00:00Z`;
    const put = (v) => r.put(`${A}/report/data.csv`, `${v}\n`);
    await r.repo(A);
    put("a");
    r.put(`${A}/report/other.csv`, "x\n");
    await r.gitAt(day(1), A, "add", "-A");
    await r.gitAt(day(1), A, "commit", "-qm", "base");
    await r.git(A, "checkout", "-qb", "feat");
    put("feat");
    await r.gitAt(day(2), A, "commit", "-qam", "feat");
    await r.git(A, "checkout", "-q", "main");
    put("main");
    await r.gitAt(day(3), A, "commit", "-qam", "main");
    r.put(`${A}/report/R1.md`, "# R1\n\n[d](data.csv) and [o](other.csv)\n"); // between main's day 3 and the merge's day 5
    await r.gitAt(day(4), A, "add", "-A");
    await r.gitAt(day(4), A, "commit", "-qm", "doc");
    assert.notEqual((await r.tryGit(A, "merge", "-q", "feat")).rc, 0);
    put("resolved");
    await r.gitAt(day(5), A, "add", "-A");
    await r.gitAt(day(5), A, "commit", "-qm", "merge resolved");
    const state = Object.fromEntries((await r.graph("proj")).edges.filter((e) => e.type === "cites").map((e) => [path.posix.basename(e.to), e.state]));
    assert.deepEqual(state, { "data.csv": "STALE", "other.csv": "OK" });
  },

  "notes stale and pending: stale lists no tree, and neither starts more git processes for more files": async (r) => {
    const count = {};
    await Promise.all(
      [6, 30].map(async (n) => {
        const [dir, code] = [`p${n}`, `c${n}`];
        const py = (name, i, note) => `def ${name}${i}():\n${i ? "" : `    """@@ ${note}"""\n`}    return ${i}\n`;
        await r.repo(code);
        await r.repo(`${dir}/archive/nested`);
        r.put(`${dir}/${PRIVATE}/.code-root`, `${r.at(code)}\n`);
        for (let i = 0; i < n; i++) {
          r.put(`${dir}/src/p${i}.py`, py("p", i, "proj marker"));
          r.put(`${dir}/archive/nested/n${i}.py`, `x = ${i}\n`);
          r.put(`${code}/src/c${i}.py`, py("c", i, "code marker"));
        }
        const pending = await r.traced("notes", dir, "pending");
        assert.equal(pending.rc, 1, pending.all);
        has(pending.out, "src/p0.py#p0", "@code/src/c0.py#c0");
        await r.ok("notes", dir, "extract", "--write");
        fs.rmSync(r.at(`${dir}/${NOTES}/.notes-index.json`)); // the index is rebuilt on the stale path too
        const stale = await r.traced("notes", dir, "stale");
        has(stale.out, "0 stale, 0 lost, 0 stranded");
        assert.ok(r.exists(`${dir}/${NOTES}/.notes-index.json`));
        assert.ok(!stale.gits.some((argv) => argv.includes("ls-files")), JSON.stringify(stale.gits));
        count[n] = [pending.gits.length, stale.gits.length];
      }),
    );
    assert.ok(count[6][0] > 0);
    assert.deepEqual(count[30], count[6]);
  },
});

/** Code and corpus of the module cases: old/ moved to newdir/, one file per exclusion class; others.py is no part of other*. */
const MODULE_CODE = {
  "pkg/route.py": "def run():\n    return 1\n",
  "pkg/route_model.py": `X = '${"y".repeat(500)}'\n`,
  "pkg/other.py": "Z = 1\n",
  "pkg/others.py": `O = '${"o".repeat(500)}'\n`,
  "pkg/tests/test_route.py": "def test(): pass\n",
  "pkg/vendor/lib.js": "var v;\n",
  "pkg/gen.py": "# Code generated by g. DO NOT EDIT.\nG = 1\n",
  "pkg/strings/en.py": "T = {}\n",
  "old/thing.py": "def thing():\n    pass\n",
  "run.py": "R = 1\n",
  ".github/ci.yml": "on: push\n",
};
const plan = (name, body = "") => doc(`kind: plan\none_line: ${name}`, `# ${name}\n${body}`);
const MODULE_DOCS = {
  ".project-docs": "module-exclude: pkg/strings/\nowner: pm-a\n.agent/plan/topic/ pm-c  # topic area\ndocs/.agent/plan/pkg pm-b\n",
  "reference/pkg/route.md": doc("one_line: route", "# route\n"),
  "reference/pkg/other.md": doc("one_line: other\nmeasured: 2026-12-07", `# other\n\n${"words ".repeat(20)}\n`),
  "reference/pkg/evidence/runs.md": doc("kind: evidence\none_line: runs\nmeasured: 2026-12-07", "# runs\n"),
  "reference/old/README.md": doc("one_line: old", "# old\n"),
  "plan/pkg/a.md": plan("a", "\n## S1 Open item\n\nEdit [run](pkg/route.py#run) and [m](pkg/other.py).\n"),
  "plan/pkg/landed.md": plan("landed", "\n## S1 Landed item\n"),
  "plan/pkg/empty.md": plan("empty"),
  "plan/topic/b.md": plan("b", "\n## S1 Dropped item\n"),
  "plan/topic/no-state.md": plan("no state", "\n## S1 Unknown item\n"),
  "plan/pkg/c.md": plan("c", "\n## S1 CI only\n\nSee `.github/ci.yml` and `docs/x.md`.\n\n## S2 CI and code\n\nSee `.github/ci.yml` and `pkg/other.py`.\n\n## S3 Root file\n\nSee [r](run.py).\n"),
  "archive/legacy/old.md": doc("one_line: legacy", "# legacy\n\n## S1 Old\n\nSee `pkg/route.py`.\n"),
};
const modules = async (r) => {
  await seed(r, MODULE_CODE, MODULE_DOCS);
  await r.git("proj", "mv", "old", "newdir");
  await r.git("proj", "commit", "-qm", "move old");
  const sha = (await r.git("proj", "rev-parse", "HEAD")).trim();
  const ts = "2026-12-01T00:00:00.000Z";
  const state = (id, value) => ({ t: "state", node: `.agent/plan/${id}`, value, ts });
  r.append("proj", state("pkg/a.md#S1", "queued"), ...["topic/b.md#S1", "pkg/c.md#S1", "pkg/c.md#S2", "pkg/c.md#S3"].map((id) => state(id, "dropped 2026-12-01 x")), { t: "commit", node: ".agent/plan/pkg/landed.md#S1", sha, ts });
};
const R = ".agent/reference";

cases("docs_graph modules and project roots", {
  "module checks: size, data, moved code, plan path, archive candidates (the same in `show`); a symbol's span resolves cited or not; docs_move rewrites the area prefixes": async (r) => {
    await modules(r);
    const checks = ["module-size", "module-data", "module-path", "plan-path", "plan-closed"];
    const [drift, owed, next, cited, uncited] = await Promise.all([
      r.run("docs_drift", "proj", ...checks.flatMap((c) => ["--only", c])).then((d) => d.out),
      r.ok("docs_state", "proj", "show", "--filter", "owed"),
      r.ok("docs_state", "proj", "show", "--filter", "next"),
      around(r, "pkg/route.py#run"),
      around(r, "newdir/thing.py#thing"),
    ]);
    for (const d of ["pkg/landed.md", "pkg/empty.md", "topic/b.md", "pkg/c.md", "topic/no-state.md"]) has(owed, `archive? .agent/plan/${d}: docs_move.mjs --archive .agent/plan/${d}\n`);
    lacks(owed, ".agent/plan/pkg/a.md");
    assert.ok(!lines(next).some((l) => l.startsWith("archive ")), next);
    has(
      drift,
      `${R}/pkg/other.md: `,
      "> 6 chars of its code `pkg/other*`",
      `${R}/pkg/other.md: \`measured:\` field`,
      `${R}/old/README.md: code \`old/\` moved to \`newdir/\``,
      `docs_move.mjs ${R}/old/README.md ${R}/newdir/README.md`,
      ".agent/plan/topic/b.md: `topic/` is no code path",
      ".agent/plan/topic/b.md: candidate",
    );
    lacks(drift, "runs.md", ".agent/plan/pkg/a.md: `", ".agent/plan/pkg/a.md: candidate");
    lacks(drift.split("=== module-data")[0], "route.md");
    assert.equal(cited[0], "node pkg/route.py#run code L1-2");
    assert.equal(uncited[0], "node newdir/thing.py#thing code L1-2");
    await r.ok("docs_move", "proj", ".agent/plan/topic", ".agent/plan/pkg/topic", "--write");
    assert.equal(r.read(`${A}/.project-docs`), "module-exclude: pkg/strings/\nowner: pm-a\n.agent/plan/pkg/topic/ pm-c  # topic area\ndocs/.agent/plan/pkg pm-b\n");
  },

  "legacy module and landed plan: `around` names the commit that moved a module doc's code; `modules` lists a plan doc whose only request has landed as closed": async (r) => {
    await modules(r);
    r.put(`${A}/.project-docs`, "migration: incremental\n");
    r.put(`${A}/plan/pkg/asked.md`, plan("asked"));
    r.put(`${A}/plan/pkg/waiting.md`, plan("waiting"));
    const sha = (await r.git("proj", "rev-parse", "HEAD")).trim(),
      ts = "2026-12-01T00:00:00.000Z";
    r.append("proj", { t: "req", id: "req:1", text: "landed", at: ".agent/plan/pkg/asked.md", ts }, { t: "req", id: "req:2", text: "not landed", at: ".agent/plan/pkg/waiting.md", ts }, { t: "commit", node: "req:1", sha, ts });
    const [moved, out] = await Promise.all([around(r, "reference/old/README.md"), r.ok("docs_graph", "proj", "modules", "--no-candidates")]);
    has(moved[0], ` legacy (code \`old/\` moved to \`newdir/\` in ${sha.slice(0, 7)}`);
    has(out, "closed plan/pkg/asked.md\n");
    lacks(out, "closed plan/pkg/waiting.md");
  },

  "modules: exclusions by class, a git attribute over the name rule, stem groups, the section map; stubs for absent docs only; module-stem-min folds small groups": async (r) => {
    await modules(r);
    const preview = async (...args) => lines(await r.ok("docs_graph", "proj", "modules", "--no-candidates", ...args));
    const module = (out, name) => out.find((l) => l.startsWith(`module ${name} `));
    const out = await preview();
    assert.match(out[0], /^modules: /);
    has(out[0], `generated ${MODULE_CODE["pkg/gen.py"].length}`, "setting 7", "test 17", "vendored 7");
    has(module(out, "pkg/route*"), `${MODULE_CODE["pkg/route.py"].length + MODULE_CODE["pkg/route_model.py"].length} chars 2 file(s) doc`);
    assert.ok(module(out, "pkg/"));
    for (const l of ["map plan/pkg/a.md#S1 -> pkg/ mixed (pkg/other*, pkg/route*)", "item plan/pkg/a.md#S1 open", "closed plan/topic/b.md", "map plan/pkg/c.md#S1 unmapped", "map plan/pkg/c.md#S2 -> pkg/other*", "map plan/pkg/c.md#S3 -> run*"]) assert.ok(out.includes(l), `${l}\n${out.join("\n")}`);
    assert.ok(!out.some((l) => l.startsWith("map ") && l.includes("archive/")));
    await preview("pkg", "--write-stubs");
    has(r.read(`${A}/reference/pkg/README.md`), "<!-- index:begin -->", "route.md");
    assert.equal(r.read(`${A}/reference/pkg/other.md`), MODULE_DOCS["reference/pkg/other.md"]);
    assert.ok(!r.exists(`${A}/reference/newdir/README.md`));

    r.put("proj/.gitattributes", "pkg/vendor/lib.js -linguist-vendored\nrun.py linguist-generated\n");
    r.put("proj/pkg/routes.py", "S = 1\n"); // no part of route*
    r.put("proj/pkg/x.test.mjs", "t();\n");
    r.put("proj/pkg/SKILL.md", `# skill\n${"s".repeat(1000)}`);
    r.put(`${A}/.project-docs`, "module-exclude: pkg/strings/\nmodule-stem-min: 100\n");
    const [floor, size] = await Promise.all([preview(), r.run("docs_drift", "proj", "--only", "module-size").then((d) => d.out)]);
    has(floor[0], `generated ${MODULE_CODE["pkg/gen.py"].length + MODULE_CODE["run.py"].length}`, "test 22");
    lacks(floor[0], "vendored");
    has(module(floor, "pkg/route*"), "2 file(s)");
    assert.deepEqual(
      ["pkg/other*", "pkg/routes*", "pkg/SKILL*"].map((m) => module(floor, m)),
      [undefined, undefined, undefined],
    );
    has(size, `${R}/pkg/other.md: stem group \`pkg/other*\` 6 chars < module-stem-min 100`);
  },

  "docs_landed: commits since a date by id, identifier, branch or feature word, best first; a common word and the default branch dropped; external repositories searched; an unknown id refused": async (r) => {
    let n = 0;
    const commit = async (dir, message, day) => {
      r.put(`${dir}/f.txt`, `${n++}`);
      await r.git(dir, "add", "f.txt");
      await r.gitAt(`${day}T12:00:00`, dir, "commit", "-qm", message);
    };
    await r.repo("proj", { "pyproject.toml": "" });
    await commit("proj", "old: cpu_governor tweak", "2026-11-01");
    r.put(`${A}/plan/cpu.md`, plan("cpu", "\n## O1 fund the patch\n\nTouches `cpu_governor` on branch cpu-fix. The kernel patch lands on main.\n\n## O2 other\n\n`unrelated_name`\n"));
    await commit("proj", "kernel docs only", "2026-11-28");
    await r.git("proj", "checkout", "-qb", "cpu-fix");
    await commit("proj", "lower the clock", "2026-11-29"); // named only by its branch
    await commit("proj", "O1: cap cpu_governor", "2026-11-30");
    await r.git("proj", "checkout", "-q", "main");
    for (const m of ["unrelated_name fix", "kernel: governor patch", "kernel: tune", "kernel: log"]) await commit("proj", m, "2026-11-30");
    const landed = (id) => r.run("docs_landed", "proj", `plan/cpu.md#${id}`, "--since", "2026-11-15");
    const { out } = await landed("O1");
    const found = lines(out).filter((l) => /^\d/.test(l));
    has(out, "names: O1, cpu_governor, cpu-fix, main;", "dropped (match most of the window or the default branch): main, kernel");
    has(found[0], "cpu-fix O1: cap cpu_governor  <- O1, cpu_governor, cpu-fix");
    has(found.join("\n"), "lower the clock  <- cpu-fix", "kernel: governor patch  <- -  ~ patch");
    lacks(out, "old:", "unrelated_name fix", "kernel: tune", "docs only");
    await r.repo("ext");
    await commit("ext", "port cpu_governor to the second repo", "2026-11-30");
    r.put(`${A}/.external-roots`, `${r.at("ext")}\n`);
    const [both, unknown] = await Promise.all([landed("O1"), landed("O9")]);
    has(both.out, "ext:HEAD port cpu_governor to the second repo", "proj:cpu-fix O1: cap");
    assert.notEqual(unknown.rc, 0);
    has(unknown.err, "no heading with id O9");
  },

  "project root: from inside docs/.agent (a repository of its own) and from a linked worktree the main checkout's corpus answers; both checkouts write one ledger; a worktree's own docs/.agent is refused": async (r) => {
    await seed(r, { ".gitignore": "/docs/.agent/\n" }, { "plan/p.md": "# Plan\n\n## P2 Shared item\n\nbody\n", ".project-docs": "" });
    await r.repo(A);
    r.append("proj", { t: "optin", ts: "2026-01-01T00:00:00.000Z", session: null });
    await r.git("proj", "worktree", "add", "-q", r.at("wt"), "-b", "feat");
    r.put("wt/src/x.py", "");
    for (const cwd of [A, `${A}/plan`, "wt/src"]) has(await r.ok("docs_graph", cwd, "around", "plan/p.md#P2"), "node plan/p.md#P2 section L3-5");
    const recs = await Promise.all(
      [
        ["proj", "aaaaaaaa"],
        ["wt", "bbbbbbbb"],
      ].map(([cwd, s]) => {
        r.say(s);
        return r.feed("docs_state", cwd, { msgs: { [`${s}.00000001`]: [{ text: `from ${s}` }] } }, "rec");
      }),
    );
    assert.deepEqual(
      recs.map((p) => p.rc),
      [0, 0],
      recs.map((p) => p.all).join("\n"),
    );
    const reqs = r.ledger("proj").filter((x) => x.t === "req");
    assert.deepEqual(
      reqs.map((x) => x.id),
      ["req:1", "req:2"],
    );
    assert.deepEqual(reqs.map((x) => x.text).sort(), ["from aaaaaaaa", "from bbbbbbbb"]);
    assert.ok(!r.exists(`wt/${PRIVATE}`));
    fs.mkdirSync(r.at(`wt/${PRIVATE}`), { recursive: true });
    const stray = await r.run("docs_state", "wt", "show");
    assert.notEqual(stray.rc, 0);
    has(stray.err, "is in a linked worktree");
  },
});
