// SPDX-License-Identifier: MIT
// The tools that write or check documents: docs_data, docs_readme, docs_frontmatter, docs_links, docs_move, docs_split, docs_renumber, and docs_state rec resolve / close. Black-box through tests/tool.mjs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PLUGIN } from "../harness.mjs";
import { cases, has, lacks, PRIVATE } from "../repo.mjs";

const A = `proj/${PRIVATE}`;
const LEDGER = `${A}/.ledger.jsonl`;
const MARKER = "<!-- index:begin -->\n<!-- index:end -->\n";
/** A document with frontmatter lines. */
const doc = (front, body = "# x\n") => `---\n${front}\n---\n\n${body}`;
const crlf = (text) => text.replaceAll("\n", "\r\n");
const jsonl = (rows) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
const parse = (text) =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const endings = (text) => {
  const [lfs, pairs] = [text.split("\n").length, text.split("\r\n").length];
  return !text.includes("\r") ? "lf" : pairs === lfs && !text.includes("\r\r") ? "crlf" : "mixed";
};
/** Repository proj with these corpus files; other files of the project in extra. */
const corpus = (r, files, extra = {}) => r.repo("proj", { "pyproject.toml": '[project]\nname = "demo"\n', ...extra, ...Object.fromEntries(Object.entries(files).map(([rel, text]) => [`${PRIVATE}/${rel}`, text])) });
/** docs_frontmatter over { corpus path: fields }. */
const front = (r, entries, ...args) => {
  r.put("front.json", JSON.stringify(Object.fromEntries(Object.entries(entries).map(([rel, fields]) => [`.agent/${rel}`, fields]))));
  return r.run("docs_frontmatter", "proj", r.at("front.json"), ...args);
};
const refused = (c, ...needles) => {
  assert.notEqual(c.rc, 0, c.all);
  has(c.all, ...needles);
};
const passed = (c) => {
  assert.equal(c.rc, 0, c.all);
  return c.all;
};

const RUNS = "# uv run bench.py --arms a,b\narm,host,ms\na,h1,12.5\nb,h1,9.1\nb,h2,8.7\n";

const PLAN = `${PRIVATE}/plan/p.md`;
const LINES = Array.from({ length: 20 }, (_, i) => `line ${i} of a.c\n`).join(""); // rename detection needs content to match
/** proj with committed code and a plan citing it, its code_at = that commit. */
const cited = async (r, citations) => {
  await r.repo("proj", { ".gitignore": `/${PRIVATE}/\n`, "pyproject.toml": '[project]\nname = "links"\n', "src/a.c": LINES, "src/gone.c": "int gone;\n", "src/gone.h": "#pragma once\n", "src/m.py": "def f():\n    return 1\n\n\nclass K:\n    def g(self):\n        pass\n" }, { commit: true });
  const first = (await r.git("proj", "rev-parse", "HEAD")).trim();
  r.put(`proj/${PLAN}`, doc(`kind: plan\none_line: Cites code\nstatus: live\ncode_at: ${first}`, `Uses ${citations}.\n`));
  return first;
};
/** docs_links check --json on the plan -> { "path" or "path#symbol": row }. */
const states = async (r) => {
  const out = await r.run("docs_links", "proj", "check", "--json", PLAN);
  return Object.fromEntries(JSON.parse(out.out).citations.map((c) => [c.symbol ? `${c.path}#${c.symbol}` : c.path, c]));
};
const affirm = (r, ...args) => r.run("docs_links", "proj", "affirm", PLAN, ...args);

cases("docs tools", {
  "docs_data: tables regenerate between their markers from csv and jsonl, a second run changes nothing; drift reports only the hand-written table": async (r) => {
    const x = "# P\n\n## S1 Runs\n\n<!-- data:begin evidence/runs.csv cols=host,ms where=arm=b -->\n| stale | hand |\n<!-- data:end -->\n\n" + "## S2 Events\n\n<!-- data:begin evidence/ev.jsonl -->\n<!-- data:end -->\n\n## S3 Hand\n\n| arm | ms | n |\n| --- | --- | --- |\n| a | 12.5 ms | 3 |\n| b | 9.1 ms | 3 |\n";
    await corpus(r, { "plan/p/x.md": x, "plan/p/evidence/runs.csv": RUNS, "plan/p/evidence/ev.jsonl": '{"k": "x", "n": 1}\n{"k": "y", "n": 2, "extra": [1]}\n', "plan/p/evidence/ev.cmd": "uv run ev.py\n" });
    has(await r.ok("docs_data", "proj"), "plan/p/x.md: regenerate");
    assert.equal(r.read(`${A}/plan/p/x.md`), x);
    await r.ok("docs_data", "proj", "--write");
    const text = r.read(`${A}/plan/p/x.md`);
    has(text, "| host | ms |\n| --- | --- |\n| h1 | 9.1 |\n| h2 | 8.7 |\n<!-- data:end -->", "| k | n | extra |", "| y | 2 | [1] |"); // keys in first-seen order, non-scalars as JSON
    lacks(text, "stale");
    has(await r.ok("docs_data", "proj"), "0 doc(s) to regenerate, 0 refused");
    has((await r.run("docs_drift", "proj", "--only", "data-table")).all, "=== data-table: 1 ===", "plan/p/x.md:");
  },

  "docs_data: refusals: one line per cause, the refused documents untouched": async (r) => {
    const causes = {
      "evidence/bare.csv": "no provenance",
      "evidence/none.csv": "no such file",
      "evidence/runs.csv cols=host,nope": "no column nope",
      "evidence/runs.csv sort=ms": "expected one of",
      "evidence/runs.csv where=arm": "where= needs col=value",
      "../../../../x.csv": "outside docs/",
      "evidence/x.tsv": "suffix not one of",
      "evidence/bad.jsonl": "not JSON",
    };
    const files = Object.fromEntries(Object.keys(causes).map((spec, i) => [`plan/p/r${i}.md`, `# R\n\n<!-- data:begin ${spec} -->\n| keep |\n<!-- data:end -->\n`]));
    files["plan/p/open.md"] = "# O\n\n<!-- data:begin evidence/runs.csv -->\n| keep |\n";
    await corpus(r, { ...files, "plan/p/evidence/runs.csv": RUNS, "plan/p/evidence/bare.csv": "a,b\n1,2\n", "plan/p/evidence/bad.jsonl": '{"a": 1}\nnot json\n', "plan/p/evidence/bad.cmd": "uv run bad.py\n" });
    const out = await r.run("docs_data", "proj", "--write");
    assert.equal(out.rc, 1, out.all);
    const line = (name) => out.out.split("\n").find((l) => l.startsWith("  REFUSED ") && l.includes(`/${name}:`)) ?? "";
    Object.values(causes).forEach((why, i) => assert.ok(line(`r${i}.md`).includes(why), `${why}: ${out.all}`));
    has(line("open.md"), "no `data:end`");
    for (const [rel, text] of Object.entries(files)) assert.equal(r.read(`${A}/${rel}`), text, rel);
  },

  "docs_data: cells: a quoted csv field with a comma, a quote, a line end; a short, a blank and a CRLF row; json values keep their number, nesting and key order": async (r) => {
    await corpus(r, {
      "plan/p/x.md": "<!-- data:begin c.csv -->\n<!-- data:end -->\n<!-- data:begin j.jsonl -->\n<!-- data:end -->\n<!-- data:begin c.csv cols=note,name where=name=short -->\n<!-- data:end -->\n",
      "plan/p/c.csv": '# make c\r\nname,note\r\n"a, b","say ""hi"""\r\n\r\nshort\r\n"two\nlines",x|y\r\n',
      "plan/p/j.cmd": "make j\n",
      "plan/p/j.jsonl": '{"8": 12.0, "b": [1, 2.50, {"é": null}], "1": 1e16}\n\n{"b": "é|\u2028x", "1": 1e-5, "c": NaN, "d": 123456789012345678901, "e": -0.0}\n',
    });
    await r.ok("docs_data", "proj", "--write");
    assert.equal(
      r.read(`${A}/plan/p/x.md`),
      '<!-- data:begin c.csv -->\n| name | note |\n| --- | --- |\n| a, b | say "hi" |\n| short |  |\n| two lines | x\\|y |\n<!-- data:end -->\n' +
        '<!-- data:begin j.jsonl -->\n| 8 | b | 1 | c | d | e |\n| --- | --- | --- | --- | --- | --- |\n| 12.0 | [1, 2.5, {"\\u00e9": null}] | 1e+16 |  |  |  |\n|  | é\\|\u2028x | 1e-05 | NaN | 123456789012345678901 | -0.0 |\n<!-- data:end -->\n' +
        "<!-- data:begin c.csv cols=note,name where=name=short -->\n| note | name |\n| --- | --- |\n|  | short |\n<!-- data:end -->\n",
    );
  },

  "docs_data, docs_links affirm: the project's own docs are read-only: left out by default, refused by name": async (r) => {
    const guide = "<!-- data:begin runs.csv -->\n<!-- data:end -->\n";
    await corpus(r, { ".external-roots": "docs/site\n" }, { "docs/site/guide.md": guide, "docs/site/runs.csv": RUNS });
    has(await r.ok("docs_data", "proj", "--write"), "0 doc(s) to regenerate, 0 refused");
    refused(await r.run("docs_data", "proj", "--write", "site/guide.md"), "REFUSED site/guide.md:", "read-only");
    refused(await r.run("docs_links", "proj", "affirm", "site/guide.md"), "read-only");
    assert.equal(r.read("proj/docs/site/guide.md"), guide);
  },

  "docs_data: the graph: a data file is cited from the marker's section and by a prose link, STALE once it is newer than the document": async (r) => {
    await corpus(r, {
      "plan/p/x.md": "# P\n\n## S1 Runs\n\n<!-- data:begin evidence/runs.csv -->\n<!-- data:end -->\n\n## S2 Events\n\nSee [raw](evidence/ev.jsonl).\n\n<!-- data:begin evidence/ev.jsonl -->\n<!-- data:end -->\n",
      "plan/p/evidence/runs.csv": RUNS,
      "plan/p/evidence/ev.jsonl": '{"k": 1}\n',
      "plan/p/evidence/ev.cmd": "uv run ev.py\n",
    });
    const [data, at] = [r.at(`${A}/plan/p/evidence/runs.csv`), fs.statSync(r.at(`${A}/plan/p/x.md`)).mtimeMs / 1000];
    const edges = async (shift) => {
      fs.utimesSync(data, at + shift, at + shift);
      return JSON.parse(await r.ok("docs_graph", "proj", "json")).edges;
    };
    const cites = (all) => all.filter((e) => e.to === ".agent/plan/p/evidence/runs.csv").map(({ from, type, state }) => ({ from, type, state }));
    const older = await edges(-100);
    assert.deepEqual(cites(older), [{ from: ".agent/plan/p/x.md#S1", type: "cites", state: "OK" }]);
    assert.equal(older.filter((e) => e.to.endsWith("ev.jsonl")).length, 2);
    assert.deepEqual(
      cites(await edges(100)).map((e) => e.state),
      ["STALE"],
    );
  },

  "docs_readme: the public index never names docs/.agent, the private one names its own tree, neither a .git directory": async (r) => {
    r.put("proj/pyproject.toml", '[project]\nname = "demo"\n');
    fs.mkdirSync(r.at(`${A}/.git`), { recursive: true });
    r.put("proj/docs/README.md", `# Public\n\n${MARKER}`);
    r.put("proj/docs/reference/topic/README.md", doc("kind: reference\none_line: Public topic", MARKER));
    r.put(`${A}/README.md`, `# Private\n\n${MARKER}`);
    r.put(`${A}/plan/README.md`, `# Plans\n\n${MARKER}`);
    r.put(`${A}/plan/p1/README.md`, doc("kind: plan\none_line: Private plan", MARKER));
    await r.ok("docs_readme", "proj", "--write");
    const [open, own] = [r.read("proj/docs/README.md"), r.read(`${A}/README.md`)];
    has(open, "reference/");
    lacks(open, ".agent", ".git");
    has(own, "plan/");
    lacks(own, "reference/", ".git");
  },

  "docs_readme: a directory is named docs-relative or root-relative, one outside docs/ is refused; line endings stay": async (r) => {
    await corpus(r, { "plan/README.md": doc("one_line: plans", MARKER), "plan/t/README.md": crlf(doc("kind: index\none_line: t", MARKER)), "plan/t/m1.md": doc("kind: plan\none_line: m1") });
    lacks(await r.ok("docs_readme", "proj", "--write", `${PRIVATE}/plan/t`), "no README.md");
    await r.ok("docs_readme", "proj", "--write", ".agent/plan");
    const [t, plan] = [r.read(`${A}/plan/t/README.md`), r.read(`${A}/plan/README.md`)];
    has(t, "m1.md");
    has(plan, "t/");
    assert.deepEqual([endings(t), endings(plan)], ["crlf", "lf"]);
    refused(await r.run("docs_readme", "proj", "no/such/dir"), "is not a directory under docs/");
  },

  "docs_readme: a directory with nothing to list gets an empty block, and drift reports a row left there; a README without markers is reported": async (r) => {
    const row = "| Document | Kind | What it is for |\n| --- | --- | --- |\n| [`gone.md`](gone.md) | plan | left |\n";
    const stale = doc("kind: index\none_line: t", `Before.\n<!-- index:begin -->\n${row}<!-- index:end -->\nAfter.\n`);
    await corpus(r, { "plan/t/README.md": stale, "plan/u/README.md": doc("kind: index\none_line: u", MARKER), "plan/v/README.md": doc("kind: index\none_line: v") });
    has((await r.run("docs_drift", "proj", "--only", "generated-stale")).all, "=== generated-stale: 1 ===", "plan/t/README.md: index block stale");
    const dry = await r.ok("docs_readme", "proj");
    has(dry, "0 row(s)", "1 README(s) to regenerate.", ".agent/plan/v/README.md: no index markers");
    assert.equal(r.read(`${A}/plan/t/README.md`), stale);
    await r.ok("docs_readme", "proj", "--write");
    assert.equal(r.read(`${A}/plan/t/README.md`), stale.replace(row, ""));
    has((await r.run("docs_drift", "proj", "--only", "generated-stale")).all, "=== generated-stale: 0 ===");
  },

  "docs_readme: ids sort by number; a child without frontmatter shows its gap; under `migration: incremental` an older layout is marked legacy": async (r) => {
    const old = doc("kind: plan\none_line: old layout");
    await corpus(r, { ".project-docs": "migration: incremental\n", "report/README.md": doc("one_line: r", MARKER), "report/R10.md": doc("one_line: ten"), "report/R2.md": doc("one_line: two"), "report/bare.md": "# bare\n", "report/R3.md": old });
    await r.ok("docs_readme", "proj", "--write");
    has(r.read(`${A}/report/README.md`), "| [`R2.md`](R2.md) | unscheduled-finding | two |\n| [`R3.md`](R3.md) legacy | unscheduled-finding | old layout |\n| [`R10.md`](R10.md) | unscheduled-finding | ten |\n" + "| [`bare.md`](bare.md) legacy | unscheduled-finding | **no frontmatter** |\n<!-- index:end -->");
  },

  "docs_frontmatter: fields merge, null deletes, a bad entry is refused alone; line endings stay": async (r) => {
    const m3 = doc("kind: plan\none_line: three", "# m3\n");
    await corpus(r, {
      "plan/t/m1.md": crlf(doc("kind: plan\none_line: old\nstatus: unknown\nmeasured: 2026-12-01, host A", "# m1\n")),
      "plan/t/m2.md": doc("kind: plan\none_line: two\nstatus: unknown", "# m2\n"),
      "plan/t/m3.md": m3,
      "plan/t/m4.md": doc("kind: plan\none_line: four\ndate: 2026-11-01", "# m4\n"),
    });
    const out = await front(r, { "plan/t/m1.md": { kind: "evidence", one_line: "new line" }, "plan/t/m2.md": { status: null }, "plan/t/m3.md": { status: "stale" }, "plan/t/m4.md": { one_line: "four again" } }, "--write");
    assert.equal(out.rc, 1, out.all);
    has(out.out, "REFUSED .agent/plan/t/m3.md: status 'stale'", "1 entry refused");
    const read = (n) => r.read(`${A}/plan/t/m${n}.md`);
    assert.equal(read(1), crlf(doc("kind: evidence\none_line: new line\nstatus: unknown\nmeasured: 2026-12-01, host A", "# m1\n")));
    assert.equal(read(2), doc("kind: plan\none_line: two", "# m2\n"));
    assert.equal(read(3), m3);
    assert.equal(read(4), doc("kind: plan\none_line: four again\ndate: 2026-11-01", "# m4\n")); // a stray field no entry names: kept, unjudged
    passed(await front(r, { "plan/t/m4.md": { date: null, measured: "2026-11-01" }, "plan/t/m3.md": { one_line: "three again" } }, "--write"));
    assert.equal(read(4), doc("kind: plan\none_line: four again\nmeasured: 2026-11-01", "# m4\n"));
    assert.equal(read(3), doc("kind: plan\none_line: three again", "# m3\n"));
  },

  "docs_frontmatter: a doc under evidence/ needs a dated measured; docs_move carries an old one without it": async (r) => {
    const old = doc("kind: evidence\none_line: old", "# Old\n");
    await corpus(r, { "plan/t/evidence/old.md": old, "plan/t/evidence/new.md": "# New\n", "plan/t/a.md": "# A\n" });
    refused(await front(r, { "plan/t/evidence/old.md": { one_line: "edited" }, "plan/t/evidence/new.md": { kind: "evidence", one_line: "n", measured: "last week" } }, "--write"), "plan/t/evidence/old.md: measured is missing", "plan/t/evidence/new.md: measured 'last week' holds no ISO date");
    assert.equal(r.read(`${A}/plan/t/evidence/old.md`), old);
    passed(await front(r, { "plan/t/evidence/new.md": { kind: "evidence", one_line: "n", measured: "2026-01-02, host A" }, "plan/t/a.md": { kind: "plan", one_line: "no date needed" } }, "--write"));
    await r.ok("docs_move", "proj", "--write", ".agent/plan/t/evidence/old.md", ".agent/plan/u/evidence/old.md");
    assert.equal(r.read(`${A}/plan/u/evidence/old.md`), old);
  },

  "docs_frontmatter: kind is judged against the path: contradicting, restating, retired and missing kinds and a retired status are refused; the path's kind is never written": async (r) => {
    const working = doc("kind: state\none_line: working set");
    const bad = {
      "report/R1.md": [{ kind: "plan", one_line: "x" }, "contradicts its path"],
      "report/R2.md": [{ kind: "unscheduled-finding", one_line: "x" }, "the path already says"],
      "plan/t/a.md": [{ kind: "durable-decision", one_line: "x" }, "is not one of"],
      "plan/t/b.md": [{ kind: "run-evidence", one_line: "x" }, "is not one of"],
      "plan/t/c.md": [{ kind: "archive", one_line: "x" }, "is not one of"],
      "plan/t/d.md": [{ kind: null, one_line: "x" }, "kind is missing and the path states none"],
      "plan/t/e.md": [{ kind: "state", one_line: "x", status: "stale" }, "status 'stale'"],
    };
    await corpus(r, Object.fromEntries(Object.keys(bad).map((rel) => [rel, rel.startsWith("report/") ? doc("one_line: derived") : working])));
    const out = await front(r, Object.fromEntries(Object.entries(bad).map(([rel, [fields]]) => [rel, fields])));
    assert.equal(out.rc, 1, out.all);
    for (const [rel, [, why]] of Object.entries(bad)) has(out.out.split("\n").find((l) => l.includes(`REFUSED .agent/${rel}:`)) ?? out.all, `REFUSED .agent/${rel}:`, why);
    passed(await front(r, { "report/R2.md": { one_line: "derived kind" }, "plan/t/c.md": { kind: "evidence", one_line: "written kind" } }, "--write"));
    assert.equal(r.read(`${A}/report/R2.md`), doc("one_line: derived kind"));
    assert.equal(r.read(`${A}/plan/t/c.md`), doc("kind: evidence\none_line: written kind"));
  },

  "docs_frontmatter: an over-long one_line is refused when named, left alone otherwise; the dry run lists only its map; --write regenerates the marked README": async (r) => {
    const long = Array(16).fill("word").join(" "); // the limit is 15 words
    await corpus(r, { "plan/t/README.md": doc("kind: index\none_line: t", MARKER), "plan/t/long.md": doc(`kind: working-state\none_line: ${long}`), "plan/t/other.md": doc("kind: plan\none_line: other") });
    const entry = { "plan/t/long.md": { kind: "state" } };
    const dry = passed(await front(r, entry));
    has(dry, "plan/t/long.md", "README.md: index may change");
    lacks(dry, "other.md");
    passed(await front(r, entry, "--write"));
    assert.equal(r.read(`${A}/plan/t/long.md`), doc(`kind: state\none_line: ${long}`));
    has(r.read(`${A}/plan/t/README.md`), "| [`long.md`](long.md) | state |");
    refused(await front(r, { "plan/t/other.md": { one_line: long } }), "REFUSED", "one_line is");
  },

  "docs_frontmatter: own docs declared read-only: docs_frontmatter and docs_move refuse them": async (r) => {
    const guide = doc("kind: plan", "# Guide\n");
    await corpus(r, { ".external-roots": "docs/site\n", "plan/t/a.md": doc("kind: plan\none_line: a") }, { "docs/site/guide.md": guide });
    r.put("own.json", JSON.stringify({ "site/guide.md": { one_line: "x" } }));
    refused(await r.run("docs_frontmatter", "proj", r.at("own.json"), "--write"), "read-only");
    assert.equal(r.read("proj/docs/site/guide.md"), guide);
    refused(await r.run("docs_move", "proj", "--write", ".agent/plan/t/a.md", "site/a.md"), "read-only");
    assert.ok(r.exists(`${A}/plan/t/a.md`));
  },

  "docs_links: one state per citation form; a document link, an image, a code span and a mention of no file are no citations; affirm refuses an unresolved one": async (r) => {
    const first = await cited(r, "[a](src/a.c), [f](src/m.py#f), [g](src/m.py#K.g), [nope](src/m.py#missing), [line](src/a.c#12), [later](src/never.c), `src/gone.c/.h`, `src/notyet.c`, [doc](other.md), ![img](src/img.c), `[x](src/fenced.c)`");
    const got = Object.fromEntries(Object.entries(await states(r)).map(([k, c]) => [k, c.state]));
    assert.deepEqual(got, { "src/a.c": "OK", "src/m.py#f": "OK", "src/m.py#K.g": "OK", "src/m.py#missing": "UNRESOLVED", "src/a.c#12": "LINE", "src/never.c": "UNRESOLVED", "src/gone.c": "OK", "src/gone.h": "OK" });
    refused(await affirm(r), "missing");
    has(r.read(`proj/${PLAN}`), `code_at: ${first}`);
  },

  "docs_links: an edit makes the citation CHANGED, --since names its document; affirm refuses dirty code, a bad rev and a commit outside HEAD's history, then sets code_at": async (r) => {
    const { git, put, save, run } = r;
    await cited(r, "[a](src/a.c), [f](src/m.py#f)");
    put("proj/src/a.c", `${LINES}edited\n`);
    await save("proj", "edit a");
    assert.equal((await states(r))["src/a.c"].state, "CHANGED");
    const since = await run("docs_links", "proj", "check", "--since", "HEAD~1");
    assert.equal(since.rc, 1, since.all);
    has(since.all, "CHANGED", "src/a.c");
    lacks(since.all, "m.py");
    put("proj/src/a.c", `${LINES}dirty\n`);
    refused(await affirm(r), "uncommitted");
    await git("proj", "checkout", "--", "src/a.c");
    refused(await affirm(r, "--at", "nosuchrev"));
    await git("proj", "checkout", "-qb", "side");
    put("proj/src/side.c", "int s;\n");
    await save("proj", "side");
    const side = (await git("proj", "rev-parse", "HEAD")).trim();
    await git("proj", "checkout", "-q", "main");
    refused(await affirm(r, "--at", side), "not in HEAD's history");
    passed(await affirm(r));
    has(r.read(`proj/${PLAN}`), `code_at: ${(await git("proj", "rev-parse", "HEAD")).trim()}`);
    assert.equal((await states(r))["src/a.c"].state, "OK");
    await r.ok("docs_links", "proj", "check", "--since", "HEAD~1");
  },

  "docs_links: a cited directory is CHANGED by an untracked file in it; a near symbol is suggested, a source that does not parse and a code_at that is no commit are named; --since takes a commit only": async (r) => {
    await cited(r, "[dir](src/lib), [near](src/m.py#K.gg), [far](src/m.py#zzz), [bad](src/bad.py#f)");
    for (const [rel, text] of Object.entries({ "src/lib/new.c": "int n;\n", "src/bad.py": "def f(:\n" })) r.put(`proj/${rel}`, text);
    const got = await states(r);
    assert.deepEqual([got["src/lib"].state, got["src/m.py#K.gg"].detail.reason, got["src/m.py#zzz"].detail.reason], ["CHANGED", "symbol not found; did you mean K.g", "symbol not found"]);
    assert.match(got["src/bad.py#f"].detail.reason, /^source does not parse: /);
    has((await r.run("docs_links", "proj", "check", PLAN)).out, "  UNRESOLVED .agent/plan/p.md:8  `src/m.py#zzz`  symbol not found\n", "1 docs, 4 citations: OK 0, CHANGED 1, UNRESOLVED 3\n");
    r.put(`proj/${PLAN}`, doc("code_at: nosuch", "[a](src/a.c)\n"));
    assert.equal((await states(r))["src/a.c"].detail.reason, "code_at nosuch is not a commit in the code root");
    refused(await r.run("docs_links", "proj", "check", "--since", "nosuch"), "--since nosuch: not a commit");
    assert.equal((await r.run("docs_links", "proj", "nosuch")).rc, 2);
    r.put(`proj/${PLAN}`, doc("kind: plan", "`src/later.c`\n"));
    r.put("proj/src/a.c", "dirty\n");
    passed(await affirm(r)); // dirty code it does not cite
  },

  "docs_links: a rename is MOVED with the new path, a deletion GONE with its commit; by default done plans, archives and .claude/CLAUDE.md are skipped; .code-root points at a checkout elsewhere": async (r) => {
    const { at, git, put, save } = r;
    await cited(r, "[a](src/a.c), `src/gone.c/.h`");
    fs.mkdirSync(at("proj/src/sub"));
    fs.renameSync(at("proj/src/a.c"), at("proj/src/sub/a2.c"));
    for (const f of ["gone.c", "gone.h"]) fs.rmSync(at(`proj/src/${f}`));
    assert.equal((await states(r))["src/gone.c"].detail.sha, "worktree"); // not committed yet
    await save("proj", "move and delete");
    const sha = (await git("proj", "log", "-1", "--format=%h")).trim();
    const now = await states(r);
    assert.deepEqual([now["src/a.c"].state, now["src/a.c"].detail.new], ["MOVED", "src/sub/a2.c"]);
    assert.deepEqual([now["src/gone.c"].state, now["src/gone.c"].detail.sha, now["src/gone.h"].state], ["GONE", sha, "GONE"]);
    refused(await affirm(r));

    put(`${A}/plan/done.md`, "---\nstatus: done, landed\n---\n\n`src/gone.c`\n");
    put(`${A}/archive/plan/old.md`, doc("kind: plan", "`src/gone.c`\n")); // archived = path, not a field
    put("proj/.agents/AGENTS.md", "Uses `src/gone.c`.\n");
    put("proj/.agents/rules/r.md", "Uses `src/gone.h`.\n");
    put("proj/.claude/CLAUDE.md", "Uses `src/gone.c`.\n");
    const all = (await r.run("docs_links", "proj", "check")).all;
    has(all, "p.md", ".agents/AGENTS.md", ".agents/rules/r.md");
    lacks(all, "done.md", "old.md", ".claude/CLAUDE.md");

    fs.mkdirSync(at("code"));
    for (const name of ["src", ".git"]) fs.renameSync(at(`proj/${name}`), at(`code/${name}`));
    lacks((await r.run("docs_links", "proj", "check")).all, "GONE");
    put(`${A}/.code-root`, `# code checkout\n${at("code").replaceAll("\\", "/")}\n`);
    has((await r.run("docs_links", "proj", "check")).all, `deleted in ${sha}`);
  },

  "docs_links: a citation into a declared external root is not judged; without the declaration it is UNRESOLVED": async (r) => {
    r.put("ext/tooling/ext_code.py", "X = 1\n");
    await corpus(r, { "plan/p.md": "Cites [code](tooling/ext_code.py) and [gone](tooling/never.py).\n", ".external-roots": `${r.at("ext")}\n` });
    const rows = async () => Object.fromEntries(Object.entries(await states(r)).map(([k, c]) => [k, c.state]));
    assert.deepEqual(await rows(), { "tooling/never.py": "UNRESOLVED" });
    fs.rmSync(r.at(`${A}/.external-roots`));
    assert.deepEqual(await rows(), { "tooling/ext_code.py": "UNRESOLVED", "tooling/never.py": "UNRESOLVED" });
  },

  "docs_move: a directory one level deeper: links out of it, into it and absolute paths follow; internal links, dotfile names and a sibling tree stay": async (r) => {
    const root = r.at("proj");
    const native = (tree) => [tree, "docs", ".agent", ...["plan", "topic", "README.md"]].join(path.sep);
    await corpus(
      r,
      {
        "STATUS.md": `Plan: [topic](plan/topic/README.md), evidence \`docs/.agent/plan/topic/evidence/e.md\`.\nAbsolute: ${native(root)}, other tree ${root}2/docs/.agent/plan/topic/README.md.\n`,
        "plan/topic/README.md": "See [evidence](./evidence/e.md) and [sibling](evidence/e.md). Uses `.worktreeinclude` and `.md` files.\n" + "Back to [status](../../STATUS.md). Raw [data](../../../../private/x.json). Self `docs/.agent/plan/topic/README.md`.\n",
        "plan/topic/evidence/e.md": "Up [readme](../README.md).\n",
      },
      { "private/x.json": "{}" },
    );
    await r.ok("docs_move", "proj", "--write", ".agent/plan/topic:.agent/archive/old/topic");
    assert.equal(r.read(`${A}/archive/old/topic/README.md`), "See [evidence](./evidence/e.md) and [sibling](evidence/e.md). Uses `.worktreeinclude` and `.md` files.\n" + "Back to [status](../../../STATUS.md). Raw [data](../../../../../private/x.json). Self `docs/.agent/archive/old/topic/README.md`.\n");
    assert.equal(r.read(`${A}/archive/old/topic/evidence/e.md`), "Up [readme](../README.md).\n");
    assert.equal(r.read(`${A}/STATUS.md`), "Plan: [topic](archive/old/topic/README.md), evidence `docs/.agent/archive/old/topic/evidence/e.md`.\n" + `Absolute: ${[root, "docs", ".agent", "archive", "old", "topic", "README.md"].join(path.sep)}, other tree ${root}2/docs/.agent/plan/topic/README.md.\n`);
    assert.ok(!r.exists(`${A}/plan/topic`));
  },

  "docs_move: --archive: the mirrored path for a directory and a file, links and ledger nodes follow in their own form; the dry run writes nothing; three refusals": async (r) => {
    const rows = [
      { t: "req", id: 1, text: "t", at: ".agent/plan/x/a.md#S1" },
      { t: "commit", node: "docs/.agent/plan/x/a.md#S1", sha: "0".repeat(40) },
      { t: "dispatch", id: "d", nodes: ["plan/x/b.md", "report/R1.md#R1", "src/y.py"] },
      { t: "commit", node: ".agent/plan/xy.md#S1", sha: "1".repeat(40) }, // prefix twin of plan/x
    ];
    const a = doc("kind: plan\none_line: A", "## S1 one\n");
    await corpus(r, { "plan/x/a.md": a, "plan/x/b.md": "Sibling [a](a.md#S1).\n", "report/R1.md": "## R1 r\n", "report/R2.md": "## R2 r\n", "archive/report/R2.md": "## R2 old\n", "README.md": "[r1](report/R1.md), [plan](plan/x/a.md#S1)\n", ".ledger.jsonl": jsonl(rows) });
    has(await r.ok("docs_move", "proj", "--archive", ".agent/plan/x"), "docs/.agent/plan/x -> docs/.agent/archive/plan/x", "3 node field(s)");
    assert.ok(r.exists(`${A}/plan/x/a.md`));
    assert.equal(r.read(LEDGER), jsonl(rows));
    await r.ok("docs_move", "proj", "--archive", "--write", ".agent/plan/x", ".agent/report/R1.md");
    assert.equal(r.read(`${A}/archive/plan/x/a.md`), a); // kind kept
    assert.ok(r.exists(`${A}/archive/plan/x/b.md`) && r.exists(`${A}/archive/report/R1.md`));
    assert.equal(r.read(`${A}/README.md`), "[r1](archive/report/R1.md), [plan](archive/plan/x/a.md#S1)\n");
    assert.deepEqual(parse(r.read(LEDGER)), [{ ...rows[0], at: ".agent/archive/plan/x/a.md#S1" }, { ...rows[1], node: "docs/.agent/archive/plan/x/a.md#S1" }, { ...rows[2], nodes: ["archive/plan/x/b.md", "archive/report/R1.md#R1", "src/y.py"] }, rows[3]]);
    assert.ok(!r.exists(`${A}/archive/README.md`) && !r.exists(`${A}/archive/plan/README.md`));
    lacks((await r.run("docs_drift", "proj", "--only", "orphan", "--only", "uncovered")).out, "archive/");
    for (const [arg, why] of [
      [".agent/archive/plan/x", "already under"],
      [".agent/report/R2.md", "already exists"],
      ["reference/pub.md", "is not under"],
    ])
      refused(await r.run("docs_move", "proj", "--archive", "--write", arg), why);
    assert.equal(r.read(`${A}/report/R2.md`), "## R2 r\n");
  },

  "docs_move: references outside docs/: instruction files follow a live move, are only listed when the document is archived; a skill's script is listed, .claude/CLAUDE.md left out": async (r) => {
    const rules = ["CLAUDE.md", ".agents/AGENTS.md", ".agents/rules/inbox.md"];
    const text = "Inbox `docs/.agent/report/R27.md`, plans `docs/.agent/plan/t/m2.md`.\n";
    const script = '"""Imports `docs/.agent/report/R27.md` from the old layout, on purpose."""\n';
    await corpus(r, { "report/R27.md": doc("one_line: r27", "## R27 x\n"), "plan/t/m2.md": doc("kind: plan\none_line: m2") }, { ...Object.fromEntries([...rules, ".claude/CLAUDE.md"].map((f) => [f, text])), ".agents/skills/importer/importer.py": script });
    const archived = await r.ok("docs_move", "proj", "--archive", "--write", ".agent/report/R27.md");
    has(archived, ".agents/skills/importer/importer.py: 1 reference(s), not rewritten", ...rules.map((f) => `${f}: 1 reference(s), not rewritten -- a project rule naming a doc moved into archive/`));
    lacks(archived, ".claude/CLAUDE.md");
    assert.equal(r.read("proj/.agents/skills/importer/importer.py"), script);
    for (const f of [...rules, ".claude/CLAUDE.md"]) assert.equal(r.read(`proj/${f}`), text, f);
    lacks(await r.ok("docs_move", "proj", "--write", ".agent/plan/t/m2.md", ".agent/plan/u/m2.md"), ".claude/CLAUDE.md");
    for (const f of rules) assert.equal(r.read(`proj/${f}`), text.replace("plan/t/m2.md", "plan/u/m2.md"), f);
    assert.equal(r.read("proj/.claude/CLAUDE.md"), text);
  },

  "docs_move: a plain move regenerates both listings; a lone mangled argument names the two-argument form": async (r) => {
    const index = (name) => doc(`kind: index\none_line: ${name}`, MARKER);
    await corpus(r, { "plan/t/README.md": index("t"), "plan/v/README.md": index("v"), "plan/t/other.md": doc("kind: plan\none_line: other"), "plan/t/stays.md": doc("kind: plan\none_line: stays") });
    await r.ok("docs_readme", "proj", "--write");
    has(r.read(`${A}/plan/t/README.md`), "other.md");
    await r.ok("docs_move", "proj", "--write", ".agent/plan/t/other.md", ".agent/plan/v/other.md");
    lacks(r.read(`${A}/plan/t/README.md`), "other.md");
    has(r.read(`${A}/plan/v/README.md`), "[`other.md`](other.md)");
    has((await r.run("docs_drift", "proj", "--only", "generated-stale")).all, "=== generated-stale: 0 ===");
    refused(await r.run("docs_move", "proj", ".agent/plan/v/other.md;.agent/plan/x.md"), "two arguments");
  },

  "docs_move: a failed rename undoes the whole move; a rename whose old name several files share is refused until its bare mentions were read; the last document out leaves an empty listing": async (r) => {
    const files = {
      "plan/t/README.md": doc("kind: index\none_line: t", MARKER),
      "plan/t/a.md": doc("kind: plan\none_line: a"),
      "plan/u/a.md": doc("kind: plan\none_line: other a"),
      "plan/top.md": "See [a](t/a.md), [b](w/b.md), `a.md`.\n",
      "plan/w/b.md": "# b\n",
      ".ledger.jsonl": jsonl([{ t: "commit", node: ".agent/plan/t/a.md#S1" }]),
      ".project-docs": "./docs/.agent/plan/t/ me # mine\nmigration-drain: off\n",
    };
    await corpus(r, files);
    const same = () => {
      for (const [rel, text] of Object.entries(files)) assert.equal(r.read(`${A}/${rel}`), text, rel);
    };
    // The second pair moves a directory into itself, which every system refuses once the first is done.
    refused(await r.run("docs_move", "proj", "--write", ".agent/plan/t/a.md:.agent/plan/new/deep/a.md", ".agent/plan/w:.agent/plan/w/in/w"), "moving docs/.agent/plan/w -> docs/.agent/plan/w/in/w failed", "nothing changed");
    same();
    assert.ok(!r.exists(`${A}/plan/new`) && !r.exists(`${A}/plan/w/in`));
    refused(await r.run("docs_move", "proj", "--write", ".agent/plan/t/a.md", ".agent/plan/t/z.md"), "`a.md` names 2 files here", "plan/top.md");
    same();
    await r.ok("docs_readme", "proj", "--write");
    has(await r.ok("docs_move", "proj", "--write", "--allow-basename-change", ".agent/plan/t/a.md", ".agent/plan/v/z.md"), "docs/.agent/plan/t/README.md: index regenerated");
    assert.equal(r.read(`${A}/plan/t/README.md`), files["plan/t/README.md"]);
    has(r.read(`${A}/plan/top.md`), "[a](v/z.md)");
    await r.ok("docs_move", "proj", "--write", ".agent/plan/t", ".agent/plan/x");
    assert.equal(r.read(`${A}/.project-docs`), "./docs/.agent/plan/x/ me # mine\nmigration-drain: off\n");
  },

  "docs_move: --copied-from respells the paths of a copied row for its new document; its own, docs-relative and unknown ones stay": async (r) => {
    const row = (other, t) => `- follow-up: see \`${other}\` and [t](${t}); \`.agent/plan/t/README.md\` stays; \`nowhere/x.md\` names nothing\n`;
    const r1 = (copied) => doc("one_line: copied row", `## R1 copied\n\nOwn link [up](../plan/v/README.md).\n${copied}`);
    await corpus(r, { "HANDOFF.md": "# Handoff\n", "plan/t/README.md": "# t\n", "plan/t/long.md": "# long\n", "plan/v/README.md": "# v\n", "plan/v/other.md": "# other\n", "report/R1.md": r1(row("plan/v/other.md", "plan/t/long.md")) });
    has(await r.ok("docs_move", "proj", "--copied-from", ".agent/HANDOFF.md", ".agent/report/R1.md"), "2 reference(s)");
    await r.ok("docs_move", "proj", "--copied-from", ".agent/HANDOFF.md", ".agent/report/R1.md", "--write");
    assert.equal(r.read(`${A}/report/R1.md`), r1(row("../plan/v/other.md", "../plan/t/long.md")));
  },

  "docs_move: a sparse corpus member of a worktree set: drift, links and graph say what the main checkout says; a move takes the left-out paper source along": async (r) => {
    const { at, exec, git, run } = r;
    const [one, gone, studied] = ["trap_2508.21433", "gone_2603.3", "studied_2601.1"]; // the first two hold source/ only: in the member their directory does not exist
    await r.repo("proj", { ".gitignore": `/${PRIVATE}/\n` }, { commit: true });
    await r.repo(
      A,
      {
        [`papers/${one}/source/main.tex`]: "\\section{Sparse}\n",
        [`papers/${gone}/source/a.tex`]: "\\section{Moved}\n",
        [`papers/${studied}/README.md`]: "study\n",
        [`papers/${studied}/source/main.tex`]: "\\section{Studied}\n",
        "plan/a.md": `See [the paper](../papers/${gone}/), [its source](../papers/${gone}/source/a.tex), [studied](../papers/${studied}/README.md).\n`,
      },
      { commit: true },
    );
    const made = await exec(process.execPath, [path.join(PLUGIN, "tools", "worktree_set.mjs"), "create", "s1", "--project", at("proj")]);
    const set = passed(made) && made.out.trim().split("\n").at(-1);
    const wt = path.relative(at("."), set);
    const member = `${wt}/${PRIVATE}`;
    assert.deepEqual(
      [`${studied}/README.md`, `${studied}/source`, one, gone].map((p) => r.exists(`${member}/papers/${p}`)),
      [true, false, false, false],
    );
    const said = (c, base) => ({ rc: c.rc, all: c.all.replaceAll(base, "<root>").replaceAll(base.replaceAll("\\", "/"), "<root>") });
    for (const args of [["docs_drift"], ["docs_links", "check"], ["docs_graph", "around", ".agent/plan/a.md"]]) {
      const [name, ...rest] = args;
      const [main, inSet] = await Promise.all([run(name, "proj", ...rest), run(name, wt, ...rest)]);
      assert.deepEqual(said(inSet, set), said(main, at("proj")), name);
    }
    await r.ok("docs_move", wt, "--write", `.agent/papers/${gone}:.agent/archive/papers/${gone}`);
    await git(member, "add", "-A", "--sparse");
    await git(member, "commit", "-qm", "archive");
    assert.equal(await git(member, "ls-files", `papers/${gone}`, `archive/papers/${gone}`), `archive/papers/${gone}/source/a.tex\n`);
    has(r.read(`${member}/plan/a.md`), `](../archive/papers/${gone}/)`, `](../archive/papers/${gone}/source/a.tex)`);
  },

  "docs_split: a split into a directory: one file per section, links follow the depth, the set README keeps frontmatter and preamble and lists the files, inbound references follow": async (r) => {
    await corpus(r, {
      "plan/other.md": doc("kind: plan\none_line: o"),
      "plan/s/big.md": crlf(doc("kind: plan\none_line: big plan", "Preamble [o](../other.md).\n\n## S1 **First** part: the cut\n\nSee [o](../other.md).\n\n## S2 second\n\nText.\n")),
      "report/R5.md": doc("one_line: m", "See `.agent/plan/s/big.md` S2 and [big](../plan/s/big.md).\n"),
    });
    await r.ok("docs_split", "proj", "--write", ".agent/plan/s/big.md", ".agent/plan/s/design");
    assert.ok(!r.exists(`${A}/plan/s/big.md`));
    const [s1, readme] = ["S1.md", "README.md"].map((f) => r.read(`${A}/plan/s/design/${f}`));
    assert.deepEqual([endings(s1), endings(readme)], ["crlf", "crlf"]);
    assert.ok(s1.startsWith(crlf("---\nkind: plan\none_line: First part: the cut\n---\n")), s1);
    has(s1, "[o](../../other.md)");
    assert.ok(readme.startsWith(crlf("---\nkind: plan\none_line: big plan\n---\n")), readme);
    has(readme, "[o](../../other.md)", "[`S1.md`](S1.md)", "[`S2.md`](S2.md)");
    has(r.read(`${A}/report/R5.md`), "[big](../plan/s/design/README.md)");
  },

  "docs_split: a link to a section's anchor goes to the section's own file, anchor kept; one to the document goes to the set README": async (r) => {
    await corpus(r, { "plan/s/big.md": doc("kind: plan\none_line: big", "## S1 one\n\nx\n\n## S2 two\n\ny\n"), "README.md": "[a](.agent/plan/s/big.md#S1), [b](.agent/plan/s/big.md#s2-two), [c](plan/s/big.md), `.agent/plan/s/big.md` S2.\n" });
    await r.ok("docs_split", "proj", "--write", ".agent/plan/s/big.md", ".agent/plan/s/set");
    assert.equal(r.read(`${A}/README.md`), "[a](plan/s/set/S1.md#S1), [b](plan/s/set/S2.md#s2-two), [c](plan/s/set/README.md), `plan/s/set/S2.md`.\n");
  },

  "docs_split: a split in place keeps the source as the set README; where the path states the kind none is written": async (r) => {
    await corpus(r, { "plan/u/README.md": doc("kind: plan\none_line: u", "# u\n\n## R1 a finding\n\nx\n"), "plan/u/keep.md": doc("kind: plan\none_line: keep"), "plan/t/findings.md": doc("kind: plan\none_line: f", "## R7 a report\n\nx\n") });
    await r.ok("docs_split", "proj", "--write", ".agent/plan/u/README.md", ".agent/plan/u");
    const [readme, r1] = ["README.md", "R1.md"].map((f) => r.read(`${A}/plan/u/${f}`));
    has(readme, "[`R1.md`](R1.md)", "[`keep.md`](keep.md)");
    lacks(readme, "## R1");
    assert.deepEqual([endings(readme), endings(r1)], ["lf", "lf"]);
    await r.ok("docs_split", "proj", "--write", ".agent/plan/t/findings.md", ".agent/report/new");
    assert.ok(r.read(`${A}/report/new/R7.md`).startsWith("---\none_line: a report\n---\n"));
  },

  "docs_split: a split rewrites ledger nodes: a section to its own file, the bare source to the set README; the dry run counts them": async (r) => {
    const rows = [
      { t: "commit", node: "plan/w/big.md#S1", sha: "0".repeat(40) },
      { t: "dispatch", id: "d", nodes: [".agent/plan/w/big.md#S2", "plan/w/big.md", "plan/other.md"] },
      { t: "request", at: "docs/.agent/plan/w/big.md#S1" },
    ];
    await corpus(r, { "plan/w/big.md": doc("kind: plan\none_line: w", "## S1 one\n\nx\n\n## S2 two\n\ny\n"), ".ledger.jsonl": jsonl(rows) });
    has(await r.ok("docs_split", "proj", ".agent/plan/w/big.md", ".agent/plan/w/set"), "docs/.agent/.ledger.jsonl: 4 node field(s)");
    assert.equal(r.read(LEDGER), jsonl(rows));
    await r.ok("docs_split", "proj", "--write", ".agent/plan/w/big.md", ".agent/plan/w/set");
    assert.deepEqual(parse(r.read(LEDGER)), [
      { ...rows[0], node: "plan/w/set/S1.md#S1" },
      { ...rows[1], nodes: [".agent/plan/w/set/S2.md#S2", "plan/w/set/README.md", "plan/other.md"] },
      { ...rows[2], at: "docs/.agent/plan/w/set/S1.md#S1" },
    ]);
  },

  "docs_renumber gives the heading a new id, --prefix puts it before the old text; line endings stay": async (r) => {
    const text = doc("kind: plan\none_line: rn", "## S1 a\n\n## S1 b\n");
    await corpus(r, { "plan/t/win.md": crlf(text), "plan/t/unix.md": text });
    const renumber = (file, id, ...args) => r.ok("docs_renumber", "proj", "--write", ...args, `.agent/plan/t/${file}:8:${id}`, "--keep", `.agent/plan/t/${file}:*`);
    await renumber("win.md", "S2");
    await renumber("unix.md", "S2");
    const renamed = text.replace("## S1 b", "## S2 b");
    assert.deepEqual([r.read(`${A}/plan/t/win.md`), r.read(`${A}/plan/t/unix.md`)], [crlf(renamed), renamed]);
    await renumber("unix.md", "S3", "--prefix");
    has(r.read(`${A}/plan/t/unix.md`), "\n## S3 -- S2 b\n");
  },

  "docs_renumber: an unclassified mention in the owning file refuses the write; --ref follows the heading, --keep stays; a used id, a line without an id and other files' tokens": async (r) => {
    const text = "## S1 a\n\n## S1 b\n\nS1 first, S1-2 and S10 are others.\nS1 second.\n";
    await corpus(r, { "plan/t/x.md": text, "plan/t/near.md": "x.md S1 here.\n", "plan/far.md": "S1 elsewhere.\n" });
    const run = (...args) => r.run("docs_renumber", "proj", ".agent/plan/t/x.md:3:S2", ...args);
    const open = await run("--write", "--ref", ".agent/plan/t/x.md:5");
    assert.equal(open.rc, 1, open.all);
    has(open.out, "docs/.agent/plan/t/near.md:1", "names the owning document", "another namespace, untouched", "2 mention(s) in an owning file are unclassified");
    assert.equal(r.read(`${A}/plan/t/x.md`), text);
    passed(await run("--write", "--ref", ".agent/plan/t/x.md:5", "--ref", ".agent/plan/t/near.md:1", "--keep", ".agent/plan/t/x.md:*"));
    assert.equal(r.read(`${A}/plan/t/x.md`), "## S1 a\n\n## S2 b\n\nS2 first, S1-2 and S10 are others.\nS1 second.\n");
    assert.deepEqual([r.read(`${A}/plan/t/near.md`), r.read(`${A}/plan/far.md`)], ["x.md S2 here.\n", "S1 elsewhere.\n"]);
    refused(await r.run("docs_renumber", "proj", ".agent/plan/t/x.md:1:S2"), "already uses `S2`");
    refused(await r.run("docs_renumber", "proj", ".agent/plan/t/x.md:5:S9"), "is not a heading carrying a section id");
  },

  "docs_state: resolve clears one dispatch's line by id or unique suffix, once; an ambiguous suffix writes nothing; close takes a suffix; after opt-in a resolve must name a manager request": async (r) => {
    const dispatch = (id, node, more = {}) => ({ t: "dispatch", id, role: "researcher", ...(node ? { nodes: [node] } : {}), task: id, ...more });
    const old = [dispatch("dx-one", "plan/missing.md#Q9"), dispatch("dx-two", "plan/missing.md#Q8"), dispatch("ab-cd"), dispatch("xb-cd"), dispatch("run-go", "plan/missing.md#Q7")];
    await corpus(r, { ".project-docs": "", ".ledger.jsonl": jsonl([{ t: "optin", ts: "2026-01-01T00:00:00.000Z", session: null }, ...old]) }); // opted in without init
    const rec = (value) => r.feed("docs_state", "proj", value, "rec");
    const open = async () =>
      (await r.run("docs_state", "proj", "show")).out
        .split("\n")
        .map((l) => l.match(/^! .*\bdispatch (\S+) /)?.[1])
        .filter(Boolean)
        .sort();
    const resolved = () =>
      parse(r.read(LEDGER))
        .filter((row) => row.t === "resolve")
        .map((row) => row.id);
    const line = (c, text) => assert.ok(passed(c) && c.out.split("\n").includes(text), c.all);
    const nothingWritten = async (value, ...needles) => {
      const before = r.read(LEDGER);
      const c = await rec(value);
      assert.equal(c.rc, 2, c.all);
      has(c.all, ...needles);
      assert.equal(r.read(LEDGER), before);
    };
    assert.deepEqual(await open(), ["ab-cd", "dx-one", "dx-two", "run-go", "xb-cd"]);
    line(await rec({ resolve: { one: "checked by hand" } }), "+ dx-one resolved: checked by hand");
    assert.deepEqual(await open(), ["ab-cd", "dx-two", "run-go", "xb-cd"]);
    line(await rec({ resolve: { "dx-one": "again" } }), "= dx-one resolved");
    assert.deepEqual(resolved(), ["dx-one"]);
    await nothingWritten({ resolve: { cd: "dup" } }, "ab-cd", "xb-cd");
    line(await rec({ close: { go: "lost worker" } }), "x run-go closed: lost worker");
    fs.appendFileSync(r.at(LEDGER), jsonl([{ t: "req", id: "req:900", ts: "2026-01-02T00:00:00.000Z", msg: "m9test01.00000001", text: "resolution reason" }, dispatch("post-optin", "req:900", { ts: "2026-01-02T00:00:00.000Z" })]));
    await nothingWritten({ resolve: { "post-optin": "checked by hand" } }, "manager, req:<n>");
    has(passed(await rec({ resolve: { "post-optin": "manager, req:900: accepted" } })), "+ post-optin resolved");
  },

  "docs_state: show: a queued item in a document that is no live plan is one `!` line, one in a live plan is next": async (r) => {
    const queued = (node) => ({ t: "state", node, value: "queued", ts: new Date().toISOString(), session: null });
    await corpus(r, { "plan/t/note.md": doc("kind: state\none_line: worker note", "## O1 follow-up\n"), "plan/t/live.md": doc("kind: plan\none_line: live plan", "## S5 item\n"), ".ledger.jsonl": jsonl([queued(".agent/plan/t/note.md#O1"), queued(".agent/plan/t/live.md#S5")]) });
    const { out } = await r.run("docs_state", "proj", "show");
    has(out, "! .agent/plan/t/note.md#O1: state `queued` in a doc that is not a live plan (kind state)", "next plan/t/live.md#S5");
    lacks(out, "next plan/t/note.md");
  },
});
