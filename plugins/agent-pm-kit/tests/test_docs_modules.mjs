// SPDX-License-Identifier: MIT
// lib/project-docs/{data,links}.ts: what the graph and the drift checks read from them and no command prints. A row's Python expression gives the same literal from tools/docs_data.py (D) and docs_links.py (L), until those leave.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { changedAfter, changeTimes, dataRefs, numericShare, tables } from "../lib/project-docs/data.ts";
import { Symbols } from "../lib/project-docs/links.ts";
import { SOURCE_PLUGIN } from "./harness.mjs";

const HOME = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "docs-modules-")));
after(() => fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "f", GIT_AUTHOR_EMAIL: "f@example.invalid", GIT_COMMITTER_NAME: "f", GIT_COMMITTER_EMAIL: "f@example.invalid" });
const at = (rel) => path.join(HOME, rel);
const put = (rel, text) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), text); };
const git = (args, date = 0) => {
  const r = spawnSync("git", args, { cwd: at("repo"), encoding: "utf8", env: { ...process.env, GIT_COMMITTER_DATE: `@${date} +0000`, GIT_AUTHOR_DATE: `@${date} +0000` } });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
};
const commit = (date) => { git(["add", "-A"]); git(["commit", "-qm", "x"], date); };

const TEXT = "| a | n |\n| --- | --- |\n| x | **1,200 ms** |\n| y | ~3.5x |\n| z | - |\n| w | word |\n\n```\n| no | 1 |\n| --- | --- |\n```\n<!-- data:begin e/r.csv -->\n| gen | 1 |\n| --- | --- |\n<!-- data:end -->\n"
  + "| b |\n|:---|\ntext [raw](e/r.jsonl), ![no](e/i.csv), [out](../../../x.csv), [abs](/x.csv)\n";
const MTIME = 1_700_000_000;
const TIMES = ["old.md", "new.csv", "dirty.md", "untracked.md", "merged.md", "../plain.md", "gone.md"];
fs.mkdirSync(at("repo"));
git(["init", "-q", "-b", "main"]);
git(["config", "core.autocrlf", "false"]);
for (const f of ["old.md", "new.csv", "dirty.md", "merged.md"]) put(`repo/${f}`, "1\n");
commit(1000);
put("repo/new.csv", "2\n");
commit(2000);
git(["checkout", "-qb", "side"]);
put("repo/merged.md", "side\n");
commit(3000);
git(["checkout", "-q", "main"]);
put("repo/merged.md", "main\n");
commit(4000);
spawnSync("git", ["merge", "-q", "side"], { cwd: at("repo") }); // conflicts: resolved by hand to a text neither side has
put("repo/merged.md", "both\n");
commit(5000);
put("repo/dirty.md", "edited\n");
put("repo/untracked.md", "u\n");
put("plain.md", "p\n");
for (const f of TIMES.slice(0, -1)) fs.utimesSync(at(`repo/${f}`), MTIME, MTIME);

put("m.py", "LIMIT = 1\n\n\ndef top():\n    def inner():\n        pass\n\n\nclass K:\n    def g(self):\n        pass\n");
put("K.java", "class K {\n    void run() {}\n    void run(int a, String... rest) {}\n    class In { void g() {} }\n}\n");
put("f.rs", "pub struct Foo<T>(T);\nimpl Foo<u32> {\n    pub fn new() {}\n}\nimpl Foo<u64> {\n    pub fn new() {}\n}\nimpl Default for Foo<u8> {\n    fn default() -> Self { todo!() }\n}\n");
put("o.js", "const o = {\n  m() {},\n};\nclass K {\n  g() {}\n}\n");
const symbols = new Symbols(HOME);
const outline = async (file) => (await symbols.outline(file)).map(([key, s]) => [key, s.line, s.end]);
const when = await changeTimes(TIMES.map((f) => at(`repo/${f}`)));

const CASES = [
  ["tables: header line and body; fenced and generated ones left out, one without a body kept", () => tables(TEXT).map(({ line, body }) => [line, body]), "D.tables(TEXT.split('\\n'))", [[1, [["x", "1,200 ms"], ["y", "~3.5x"], ["z", "-"], ["w", "word"]]], [16, []]]],
  ["numericShare: filled cells after the first column", () => [numericShare(tables(TEXT)[0].body), numericShare([]), numericShare([["1", "12 ± 3"], ["1", "v1.2"], ["1", "50%"], ["1", "2026-12-25"]])],
    "[D.numeric_share(D.tables(TEXT.split('\\n'))[0][1]), D.numeric_share([]), D.numeric_share([['1', '12 ± 3'], ['1', 'v1.2'], ['1', '50%'], ['1', '2026-12-25']])]", [2 / 3, 0, 0.5]],
  ["dataRefs: markers, then links; an image and a path out of docs/ left out", () => dataRefs(".agent/plan/a.md", TEXT).map((r) => [r.line, r.target]), "D.refs('.agent/plan/a.md', TEXT)", [[12, ".agent/plan/e/r.csv"], [18, ".agent/plan/e/r.jsonl"]]],
  ["changeTimes: the last commit, a merge resolved by hand included; the mtime of a dirty, an untracked file and one outside git; null for none", () => [...when.values()], "[D.change_times([Path(HOME, 'repo', f)])[Path(HOME, 'repo', f)] for f in TIMES]",
    [1000, 2000, MTIME, MTIME, 5000, MTIME, null]],
  ["changedAfter", () => [["old.md", "new.csv"], ["new.csv", "old.md"], ["old.md", "gone.md"]].map(([doc, data]) => changedAfter(at(`repo/${doc}`), at(`repo/${data}`), when)), null, [true, false, null]],
  ["span and lookup: a symbol, none, a file no language owns", async () => [await symbols.span("m.py", "K.g"), await symbols.span("m.py", "K.x"), await symbols.span("plain.md", "x"), await symbols.lookup("plain.md", "x"), await symbols.lookup("m.py", "K.G")],
    "[S.span('m.py', 'K.g'), S.span('m.py', 'K.x'), S.span('plain.md', 'x'), S.lookup('plain.md', 'x'), S.lookup('m.py', 'K.G')]", [[10, 11], null, null, null, "symbol not found; did you mean K.g"]],
  ["outline: top level and class members by line, a function's own functions left out", () => outline("m.py"), "[[s.name, s.lineno, s.endlineno] for s in S.outline('m.py')]", [["LIMIT", 1, 1], ["top", 4, 6], ["K", 9, 11], ["K.g", 10, 11]]],
  ["outline: a member of an object literal left out", () => outline("o.js"), null, [["o", 1, 3], ["K", 4, 6], ["K.g", 5, 5]]],
  ["outline: overloads with varargs, a nested class", () => outline("K.java"), null, [["K", 1, 5], ["K.run()", 2, 2], ["K.run(int,String...)", 3, 3], ["K.In", 4, 4], ["K.In.g", 4, 4]]],
  ["outline: members of a type with arguments", () => outline("f.rs"), null, [["Foo", 1, 1], ["Foo<u32>.new", 3, 3], ["Foo<u64>.new", 6, 6], ["Foo<Default>.default", 9, 9]]],
];

const DRIVER = `import json, os, sys
from pathlib import Path
tools, HOME = sys.argv[1:3]
sys.path.insert(0, tools)
given = json.load(sys.stdin)
TEXT, TIMES = given["text"], given["times"]
os.makedirs(os.path.join(HOME, "proj", "docs", ".agent")); os.chdir(os.path.join(HOME, "proj"))
import docs_data as D, docs_links as L
S = L.Symbols(Path(HOME))
def answer(expr):
    try: return eval(expr)
    except Exception as e: return f"{type(e).__name__}: {e}"
print(json.dumps([answer(e) if e else None for e in given["exprs"]]))
`;
const python = spawnSync("uv", ["run", "--no-project", "--quiet", "--python", ">=3.11", "python", "-c", DRIVER, path.join(SOURCE_PLUGIN, "skills", "project-docs", "tools"), HOME],
  { input: JSON.stringify({ text: TEXT, times: TIMES, exprs: CASES.map((c) => c[2]) }), encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1" } });
assert.equal(python.status, 0, python.stderr);
const answers = JSON.parse(python.stdout);
describe("docs modules", () => {
  CASES.forEach(([name, ts, py, want], i) => test(name, async () => {
    assert.deepEqual(await ts(), want);
    if (py) assert.deepEqual(answers[i], want, py);
  }));
});
