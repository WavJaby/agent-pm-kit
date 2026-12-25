// SPDX-License-Identifier: MIT
// lib/project-docs/project.ts: corpus layout, worktrees and code root, git transport, module mirror, ledger, grammar, on temp repositories.
// CASES hold one literal per row; the row's Python expression gives the same literal from tools/_project.py (P), so both implementations are held to one table.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import * as p from "../lib/project-docs/project.ts";
import { loadedMs, SOURCE_PLUGIN } from "./harness.mjs";

const HOME = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "project-core-")));
after(() => fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
// A hook's git variables would redirect git; Git for Windows keeps sh beside git, off PATH.
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX"]) delete process.env[k];
Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "f", GIT_AUTHOR_EMAIL: "f@example.invalid", GIT_COMMITTER_NAME: "f", GIT_COMMITTER_EMAIL: "f@example.invalid" });
if (process.platform === "win32") {
  const top = path.resolve(spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout.trim(), "..", "..", "..");
  process.env.PATH = [path.join(top, "usr", "bin"), process.env.PATH].join(path.delimiter);
}

const at = (...rel) => path.join(HOME, ...rel);
const put = (rel, data = "") => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), data); };
const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd: at(cwd), encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
};
const repo = (dir) => { fs.mkdirSync(at(dir), { recursive: true }); git(dir, "init", "-q", "-b", "main"); git(dir, "config", "core.autocrlf", "false"); };
const save = (dir) => { git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "x"); };

// ---- fixture: app = code repo + corpus repo; wt, own = its linked worktrees; solo = no git
const FRONT = "---\none_line: What: it does\nkind: plan\n# note\nrelations:\n  - {type: uses, to: a.md, bad}\n  - type: needs\n    to: b.md\n  - odd one\nlast: x\nno colon\n---\nbody\n";
const LEDGER = ['{"t": "optin", "ts": "2026-01-01T00:00:00.000Z"}', '{"t":"dispatch","id":"a","task":"one","nodes":["plan/a.md#V8b,",7,".agent/plan/a.md x.md"]}', "torn {", "[1]", "null", "",
  '{"t":"dispatch","id":"b","n":1.0}', '{"t":"report","id":"b"}', '{"t":"dispatch","id":"a","task":"two"}', '{"t":"state","node":"docs/.agent/plan/a.md#R1","at":"plan/b.md","說":"明"}', ""].join("\n");
repo("app");
for (const [rel, data] of Object.entries({
  ".gitignore": ".agents/\nprivate/\ndocs/.agent/\n", ".gitattributes": "gen.c linguist-generated\nvendor/kept.c -linguist-vendored\n",
  "CLAUDE.md": "", ".agents/AGENTS.md": "", ".agents/rules/b.md": "", ".agents/rules/a.md": "", ".agents/rules/x.txt": "", ".agents/tool.py": "", ".agents/.venv/no.py": "",
  "private/no.py": "", "src/a.py": "x = '😀é'\r\n", "src/a_two.py": "", "src/__init__.py": "", "src-b/z.py": "", "src/deep/c.c": "int x;\n", "gen.c": "", "vendor/kept.c": "k", "vendor/lib.c": "", "made.c": "// @generated\n",
  "tests/t.py": "", "SKILL.md": "abc", "bin.dat": "a\0b", "latin.txt": Buffer.from([0xe9]), "skip/s.c": "", ".hidden/no.py": "", "docs/no.py": "",
  "docs/README.md": "", "docs/site/own.md": "", "docs/memory/m.md": "", "docs/plan/.keep/e": "",
  "docs/.agent/.project-docs": "docs me\nmodule-exclude: skip/  # why\nModule-Stem-Min: 5\nmodule-stem-min: 12\n", "docs/.agent/.external-roots": "# c\ndocs/site\n../other#1\ndocs/.agent/plan\n",
  "docs/.agent/plan/a.md": FRONT, "docs/.agent/plan/a-b.md": "", "docs/.agent/papers/p1/README.md": "", "docs/.agent/papers/p1/source/x/README.md": "t", "docs/.agent/papers/p[2]/source/m.tex": "t",
  "docs/.agent/.ledger.jsonl": LEDGER, "docs/.agent/crlf.md": "a\r\nb\r\nc\n", "docs/.agent/mostly-lf.md": "a\r\nb\nc\nd\n",
})) put(`app/${rel}`, data);
save("app");
repo("app/docs/.agent");
save("app/docs/.agent");
git("app", "worktree", "add", "-q", at("wt"));
git("app", "worktree", "add", "-q", at("own"));
put("wt/docs/.agent/x");
git("app/docs/.agent", "worktree", "add", "-q", "-b", "own", "--no-checkout", at("own/docs/.agent"));
assert.equal(spawnSync("git", ["sparse-checkout", "set", "--no-cone", "--stdin"], { cwd: at("own/docs/.agent"), input: "/*\n!/papers/*/source/**\n" }).status, 0);
git("own/docs/.agent", "checkout", "-q", "own");
put("solo/pyproject.toml");
put("solo/pkg/m.py");
put("solo/docs/.agent/.project-docs", "layout: off\n");
put("solo/docs/.agent/.code-root", "# where\n../app\n");
put("bare/x");

const app = at("app"), docs = at("app", "docs"), corpus = at("app", "docs", ".agent");
const names = (files, base) => files.map((f) => p.relPosix(f, base));
const refused = async (fn) => { try { await fn(); return "none"; } catch (e) { assert.ok(e instanceof p.Refusal, e.stack); return "refused"; } };
const CITES = "See [a](src/a.py#K.run(int)) and [n](src/a.py#12-20), ![i](img/a.png) [u](https://x/y) [m](plan/a.md) [d](near/d.txt)\n```\n`no/fence.py` [x](no/x.py)\n```\n`src/kb.c/.h` `./src/a.py:12` `src/a.py#Type<T>.名` `src/a.py#<name>` `../up/a.py` `a.py`\n[a](src/a.py#K.run(int)) `[z](no/span.py)` `src/a.py#12`\n";
const PUBLIC = "見.agent/plan/x.md .agent/plan/a.md [l](../.agent/report/R1.md)\nR12 xR12 R12-a 見R12 R13\n";
const after1 = (file, anchor) => (file === "docs/.agent/plan/a.md" ? (anchor === "V8b" ? "docs/.agent/plan/a/V8b.md" : "docs/new/a.md") : file);
const CASES = [
  // layout
  ["instruction files", () => names(p.instructionFiles(app), app), "rel(P.instruction_files(app), app)", ["CLAUDE.md", ".agents/AGENTS.md", ".agents/rules/a.md", ".agents/rules/b.md"]],
  ["isInstructionFile", () => ["AGENTS.md", ".agents/rules/a.md", ".agents/rules/d/a.md", ".claude/CLAUDE.md", "docs/a.md"].map(p.isInstructionFile),
    "[P.is_instruction_file(x) for x in ['AGENTS.md', '.agents/rules/a.md', '.agents/rules/d/a.md', '.claude/CLAUDE.md', 'docs/a.md']]", [true, true, false, false, false]],
  ...[[".agent/report/R1.md", "unscheduled-finding"], [".agent/archive/report/R1.md", "unscheduled-finding"], [".agent/archive/legacy/report/R1.md", null], [".agent/reference/a/b.md", "reference"], [".agent/reference/a/evidence/b.md", null],
    [".agent/papers/p/README.md", "paper-study"], [".agent/papers/p/notes.md", null], [".agent/plan/README.md", "index"], [".agent/README.md", "index"], [".agent/plan/x/README.md", null], ["README.md", null], ["reference/a.md", null]]
    .map(([rel, kind]) => [`kind of ${rel}`, () => p.locationKind(rel, p.INDEX_BEGIN + p.INDEX_END), `P.location_kind(${JSON.stringify(rel)}, P.INDEX_BEGIN + P.INDEX_END)`, kind]),
  ["docKind: location, written, none", () => [p.docKind(".agent/report/a.md", "", "plan"), p.docKind("a.md", "", "plan"), p.docKind("a.md", "", "")], "[P.doc_kind('.agent/report/a.md', '', 'plan'), P.doc_kind('a.md', '', 'plan'), P.doc_kind('a.md', '', '')]", ["unscheduled-finding", "plan", null]],
  ["archived, private, unmanaged", () => [p.isArchived(".agent/archive"), p.isArchived(".agent/archived/x"), p.isPrivate(".agent"), p.isPrivate(".agents/x"), p.isUnmanaged("reports/x"), p.isUnmanaged(".agent/hidden-note/a"), p.isUnmanaged("reports2")],
    "[P.is_archived('.agent/archive'), P.is_archived('.agent/archived/x'), P.is_private('.agent'), P.is_private('.agents/x'), P.is_unmanaged('reports/x'), P.is_unmanaged('.agent/hidden-note/a'), P.is_unmanaged('reports2')]", [true, false, true, false, true, true, false]],
  ["external roots as written", () => p.externalRoots(app, ["x"]).map((r) => r.entry), "[e for e, _ in P.external_roots(docs, ['x'])]", ["docs/site", "../other#1", "docs/.agent/plan", "x"]],
  ["own roots; dispatch-only owns all", () => [p.ownRoots(app), p.ownRoots(at("solo"))], "[P.own_roots(docs), P.own_roots(home / 'solo/docs')]", [["site"], [""]]],
  ["isOwn", () => [p.isOwn("site/a.md", ["site"]), p.isOwn("site2/a.md", ["site"]), p.isOwn("a.md", [""]), p.isOwn(".agent/a.md", [""])], "[P.is_own('site/a.md', ['site']), P.is_own('site2/a.md', ['site']), P.is_own('a.md', ['']), P.is_own('.agent/a.md', [''])]", [true, false, true, false]],
  ["corpus: no e-print, no own docs, path order", () => names(p.corpusDocs(app), docs), "rel(P.corpus_docs(docs), docs)",
    [".agent/crlf.md", ".agent/mostly-lf.md", ".agent/papers/p1/README.md", ".agent/plan/a-b.md", ".agent/plan/a.md", "memory/m.md", "README.md"].sort((a, b) => (process.platform === "win32" ? 0 : a.startsWith("R") ? (b.startsWith("m") ? -1 : 1) : b.startsWith("R") && a.startsWith("m") ? 1 : 0))],
  ["walked directories", () => names(p.walkTree(at("app/docs/.agent/papers")).dirs, corpus), "rel(P.walk_tree(docs / '.agent/papers')[1], docs / '.agent')", ["papers/p1", "papers/p1/source", "papers/p1/source/x", "papers/p[2]", "papers/p[2]/source"]],
  ["misplaced private entries", () => p.misplacedPrivate(app), "P.misplaced_private(docs)", ["memory", "plan"]],
  // worktrees and code root
  ["linked worktree", () => [p.linkedWorktree(at("wt/src")), p.linkedWorktree(at("app/src"))], "[P.linked_worktree(home / 'wt/src'), P.linked_worktree(home / 'app/src')]", [at("wt"), null]],
  ["root of a worktree with its own corpus member", () => p.requireRoot(at("own/src")), "P.project_root(home / 'own/src')", at("own")],
  ["a foreign docs/.agent in a worktree is refused", () => refused(() => p.requireRoot(at("wt/src"))), "refused(lambda: P.project_root(home / 'wt/src'))", "refused"],
  ["code root: declared, flag, none", () => [p.codeRoot(at("solo")), p.codeRoot(app, at("wt")), p.codeRoot(app)], "[P.code_root(home / 'solo', None), P.code_root(app, str(home / 'wt')), P.code_root(app, None)]", [app, at("wt"), app]],
  ["repo top", () => [p.repoTop(at("app/docs/.agent/plan")), p.repoTop(at("app/src")), p.repoTop(at("wt/src"))], "[P.repo_top(home / x) for x in ['app/docs/.agent/plan', 'app/src', 'wt/src']]", [corpus, app, at("wt")]],
  ["left-out paper sources", () => p.materialize(at("own"), [".agent"], { write: false }), "P.materialize(home / 'own/docs', ['.agent'], write=False)", ["p1", "p[2]"]],
  ["full checkout: nothing left out", () => p.materialize(app, [".agent"]), "P.materialize(docs, ['.agent'])", []],
  // git
  ["to_host", () => [["\\\\wsl$\\D\\r", "/srv/x"], ["//wsl.localhost/D/r", "/srv/x"], ["\\\\wsl$\\D\\r", "//host/s"], ["C:\\r", "/srv/x"], ["\\\\wsl$\\D\\r", "rel/x"]].map(([r, f]) => p.toHost(r, f)),
    String.raw`[P.to_host(r, f) for r, f in [(r'\\wsl$\D\r', '/srv/x'), ('//wsl.localhost/D/r', '/srv/x'), (r'\\wsl$\D\r', '//host/s'), (r'C:\r', '/srv/x'), (r'\\wsl$\D\r', 'rel/x')]]`,
    ["\\\\wsl$\\D\\srv\\x", "//wsl.localhost/D/srv/x", "//host/s", "/srv/x", "rel/x"]],
  ["host runner", async () => Object.values(await p.gitRunner(app)), "list(P.git_runner(app))", ["host", null]],
  ["host argv", () => p.gitArgv("/r", ["status"]), "P._git_argv('/r', 'status')", ["git", "-C", "/r", "-c", "safe.directory=/r", "--no-optional-locks", "status"]],
  ["git: input, failure", async () => [await p.git(app, ["cat-file", "--batch-check=%(objecttype)"], "HEAD\n"), await p.git(app, ["rev-parse", "-q", "--verify", "nope"]), await p.git(at("bare"), ["status"])],
    "[P.git(app, 'cat-file', '--batch-check=%(objecttype)', stdin='HEAD\\n'), P.git(app, 'rev-parse', '-q', '--verify', 'nope'), P.git(home / 'bare', 'status')]", ["commit\n", null, null]],
  ["git records", () => p.gitRecords(app, ["ls-files", "-z", "src"]), "P.git_batch(app, 'ls-files', '-z', 'src').decode().split('\\0')[:-1]", ["src/__init__.py", "src/a.py", "src/a_two.py", "src/deep/c.c"]],
  // module mirror
  ["project files: ignored out, .agents in, by path", async () => names(await p.codeFiles(app, [".py", ".c"]), app).filter((f) => !f.endsWith("__init__.py")), "rel(P.code_files(app, suffixes=('.py', '.c')), app)",
    [".agents/tool.py", "gen.c", "made.c", "skip/s.c", "src/a.py", "src/a_two.py", "src/deep/c.c", "src-b/z.py", "tests/t.py", "vendor/kept.c", "vendor/lib.c"]],
  ["project files outside git", async () => names(await p.projectFiles(at("solo")), at("solo")), "rel(P.project_files(home / 'solo'), home / 'solo')", ["pkg/m.py", "pyproject.toml"]],
  ["module code: size in code points, why not counted", async () => (await p.moduleCode(app, app)).filter((f) => !/^\.|__init__/.test(f.rel)).map((f) => [f.rel, f.chars, f.excluded]).sort(),
    "sorted([f.rel, f.chars, f.excluded] for f in P.module_code(app, docs) if f.rel[0] != '.' and '__init__' not in f.rel)",
    [["CLAUDE.md", 0, null], ["SKILL.md", 3, null], ["gen.c", 0, "generated"], ["made.c", 14, "generated"], ["skip/s.c", 0, "setting skip/"], ["src-b/z.py", 0, null], ["src/a.py", 9, null], ["src/a_two.py", 0, null], ["src/deep/c.c", 7, null], ["tests/t.py", 0, "test"], ["vendor/kept.c", 1, null], ["vendor/lib.c", 0, "vendored"]]],
  ["module size", async () => { const files = await p.moduleCode(app, app); return [{ dir: "src", stem: null }, { dir: "src", stem: "a" }, { dir: "", stem: "SKILL" }].map((m) => p.moduleChars(m, files)); },
    "[P.module_chars(m, P.module_code(app, docs)) for m in [P.Module('src'), P.Module('src', 'a'), P.Module('', 'SKILL')]]", [16, 9, 0]],
  ["module-exclude globs", () => ["a/*.py", "a?b.py", "[!x]*.py", "[ab]/x.py", "a[.py"].map((g) => p.moduleExclusion("a/b.py", "", {}, [g])), "[P.module_exclusion('a/b.py', '', {}, [g]) for g in ['a/*.py', 'a?b.py', '[!x]*.py', '[ab]/x.py', 'a[.py']]", ["setting a/*.py", "setting a?b.py", "setting [!x]*.py", null, null]],
  ["stem floor", () => p.moduleStemMin(app), "P.module_stem_min(docs)", 12],
  ["doc -> module, label, doc", () => ["reference/README.md", "reference/a/b.md", "reference/r.md", "reference/a/evidence/b.md", "plan/a.md"].map((r) => p.moduleOfDoc(`.agent/${r}`)).map((m) => m && [m.dir, m.stem, p.moduleLabel(m), p.moduleDoc(m)]),
    "[m and [m.dir, m.stem, m.label, m.doc] for m in (P.module_of_doc('.agent/' + r) for r in ['reference/README.md', 'reference/a/b.md', 'reference/r.md', 'reference/a/evidence/b.md', 'plan/a.md'])]",
    [["", null, "./", ".agent/reference/README.md"], ["a", "b", "a/b*", ".agent/reference/a/b.md"], ["", "r", "r*", ".agent/reference/r.md"], null, null]],
  ["stems", () => [p.fileStem("a.test.mjs"), p.fileStem(".x"), p.groupStem("A.MD"), p.inStemGroup("route_model.py", "route"), p.inStemGroup("router.py", "route"), p.inStemGroup(".x", "")], "[P.file_stem('a.test.mjs'), P.file_stem('.x'), P.group_stem('A.MD'), P.in_stem_group('route_model.py', 'route'), P.in_stem_group('router.py', 'route'), P.in_stem_group('.x', '')]", ["a", "", "", true, false, false]],
  // ledger
  ["ledger rows: torn and non-object lines skipped", () => p.readLedger(path.join(corpus, ".ledger.jsonl")).map((r) => r.t), "[r['t'] for r in P.read_ledger(P.ledger_path(docs))]", ["optin", "dispatch", "dispatch", "report", "dispatch", "state"]],
  ["running dispatches: a repeat replaces its row", () => p.runningDispatches(p.readLedger(path.join(corpus, ".ledger.jsonl"))).map((r) => [r.id, r.task]), "[[r['id'], r['task']] for r in P.running_dispatches(P.read_ledger(P.ledger_path(docs))).values()]", [["a", "two"]]],
  ["dispatch nodes", () => [p.dispatchNodes(p.readLedger(path.join(corpus, ".ledger.jsonl"))[1]), p.dispatchNodes({ nodes: "x" })], "[P.dispatch_nodes(P.read_ledger(P.ledger_path(docs))[1]), P.dispatch_nodes({'nodes': 'x'})]", [["plan/a.md#V8b", ".agent/plan/a.md", "x.md"], []]],
  // grammar
  ["section ids", () => [...p.sectionIds("# R0\n## **R1** x\n### `O3-medium`\n#### R9\n## O4 - batch\n## R18b\n## R2x3\n")].sort(), "sorted(P.section_ids('# R0\\n## **R1** x\\n### `O3-medium`\\n#### R9\\n## O4 - batch\\n## R18b\\n## R2x3\\n'))", ["O3-medium", "O4", "R1", "R18b"]],
  ["heading groups", () => ({ ...p.SECTION_HEAD.exec("### ~~**R1** x").groups }), "P.SECTION_HEAD.match('### ~~**R1** x').groupdict()", { lead: "### ~~**", hashes: "###", id: "R1" }],
  ["request ids", () => ["(req:41)", "xreq:4", "req:4a", "`req:7`,req:8"].map((s) => [...s.matchAll(p.REQ_ID)].map((m) => m[1])), "[P.REQ_ID.findall(s) for s in ['(req:41)', 'xreq:4', 'req:4a', '`req:7`,req:8']]", [["41"], [], [], ["7", "8"]]],
  ["state grammar", () => ["queued", "queued now", "held", "held X", "dropped 2026-01-01 why", "dropped why", "done"].map(p.stateProblem), "[P.state_problem(s) for s in ['queued', 'queued now', 'held', 'held X', 'dropped 2026-01-01 why', 'dropped why', 'done']]",
    [null, "`queued` takes no argument", "`held` argument must match `\\S.*`", null, null, "`dropped` argument must match `\\d{4}-\\d{2}-\\d{2} \\S.*`", "unknown state `done`; known: queued, held, ask, manager, dropped"]],
  ["links and mentions", () => { const s = "[a](x/y.md#z) [b](c.txt) `d.md` `e f.md`"; return [[...s.matchAll(p.MD_HREF)].map((m) => m[1]), [...s.matchAll(p.MD_MENTION)].map((m) => m[1])]; }, "[P.MD_HREF.findall(s) for s in ['[a](x/y.md#z) [b](c.txt)']] + [P.MD_MENTION.findall('`d.md` `e f.md`')]", [["x/y.md"], ["d.md"]]],
  ["resolveRef: beside, docs/, root, above the root", () => { const known = new Set(["docs/a/b.md", "docs/c.md", "d.md", "/e.md"]); return ["b.md", "./x/../b.md", "c.md", "d.md", "../../../d.md", "/e.md", "no.md"].map((n) => p.resolveRef("docs/a", n, (t) => known.has(t))).map((h) => h && [h.form, h.target]); },
    "[P.resolve_ref('docs/a', n, {'docs/a/b.md', 'docs/c.md', 'd.md', '/e.md'}.__contains__) for n in ['b.md', './x/../b.md', 'c.md', 'd.md', '../../../d.md', '/e.md', 'no.md']]", [["rel", "docs/a/b.md"], ["rel", "docs/a/b.md"], ["docs", "docs/c.md"], ["root", "d.md"], null, ["rel", "/e.md"], null]],
  ["resolveDoc", () => ["b.md", "../c.md", "docs/c.md", "a", "x.md"].map((n) => p.resolveDoc("a/z.md", n, new Set(["a/b.md", "c.md", "a"]))), "[P.resolve_doc('a/z.md', n, {'a/b.md', 'c.md', 'a'}) for n in ['b.md', '../c.md', 'docs/c.md', 'a', 'x.md']]", ["a/b.md", "c.md", "c.md", "a", null]],
  ["frontmatter", () => [p.frontmatter(FRONT), p.frontmatter(FRONT.replaceAll("\n", "\r\n")).last, p.frontmatter("no\n---\na: b\n---\n")], `[P.frontmatter(${JSON.stringify(FRONT)}), P.frontmatter(${JSON.stringify(FRONT)}.replace('\\n', '\\r\\n'))['last'], P.frontmatter('no\\n---\\na: b\\n---\\n')]`,
    [{ one_line: "What: it does", kind: "plan", relations: [{ type: "uses", to: "a.md" }, { type: "needs", to: "b.md" }, "odd one"], last: "x" }, "x", {}]],
  ["public -> private references", () => [p.privateRefs(PUBLIC, "g/a.md", new Set(["R12"])).map((r) => [r.line, r.target]), p.privateRefs(PUBLIC, ".agent/a.md")], `[P.private_refs(${JSON.stringify(PUBLIC)}, 'g/a.md', {'R12'}), P.private_refs(${JSON.stringify(PUBLIC)}, '.agent/a.md')]`,
    [[[1, ".agent/plan/a.md"], [1, ".agent/report/R1.md"], [2, "R12"]], []]],
  ["prose keeps offsets", () => [p.prose("a `b` c\n```\nx\n```\nd"), p.prose("a `b`\n~~~\nx\n~~~\n", { spans: false })], "[P.prose('a `b` c\\n```\\nx\\n```\\nd'), P.prose('a `b`\\n~~~\\nx\\n~~~\\n', spans=False)]", ["a     c\n   \n \n   \nd", "a `b`\n   \n \n   \n"]],
  ["code citations", () => p.codeCitations(CITES, (t) => t.startsWith("near/")).map((c) => [c.path, c.symbol, c.form, c.line, c.refused]), `[[c.path, c.symbol, c.form, c.line, c.refused] for c in P.code_citations(${JSON.stringify(CITES)}, lambda t: t.startswith('near/'))]`,
    [["src/a.py", "K.run(int)", "link", 1, false], ["src/a.py", "12-20", "link", 1, true], ["no/fence.py", null, "mention", 3, false], ["src/kb.c", null, "mention", 5, false], ["src/kb.h", null, "mention", 5, false], ["src/a.py", null, "mention", 5, false], ["src/a.py", "Type<T>.名", "mention", 5, false]]],
  // documents
  ["line ends of a document: the majority", () => ["crlf.md", "mostly-lf.md"].map((f) => Object.values(p.readDoc(path.join(corpus, f)))), "[P.read_doc(docs / '.agent' / f) for f in ['crlf.md', 'mostly-lf.md']]", [["a\nb\nc\n", "\r\n"], ["a\nb\nc\nd\n", "\n"]]],
];

// ---- both implementations, one Python process for all rows
const DRIVER = `
import json, sys
from pathlib import Path
sys.stdin.reconfigure(encoding="utf-8")
sys.path.insert(0, sys.argv[1])
import _project as P
home = Path(sys.argv[2]); app = home / "app"; docs = app / "docs"
rel = lambda files, base: [f.relative_to(base).as_posix() for f in files]
def refused(fn):
    try: fn()
    except SystemExit: return "refused"
    return "none"
def answer(expr):
    try: return eval(expr)
    except Exception as e: return f"{type(e).__name__}: {e}"
print(json.dumps([answer(e) for e in json.load(sys.stdin)], default=str))
`;
const python = spawnSync("uv", ["run", "--no-project", "--quiet", "--python", ">=3.11", "python", "-c", DRIVER, path.join(SOURCE_PLUGIN, "skills", "project-docs", "tools"), HOME],
  { input: JSON.stringify(CASES.map((c) => c[2])), encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
assert.equal(python.status, 0, python.stderr);
const answers = JSON.parse(python.stdout);
describe("one table, project.ts and _project.py", () => {
  CASES.forEach(([name, ts, , want], i) => test(name, async () => {
    assert.deepEqual(await ts(), want);
    assert.deepEqual(answers[i], want, "_project.py");
  }));
});

// ---- writers
test("ledger nodes follow a move: rows with a change rewritten, every other line byte for byte; a worktree is refused", async () => {
  const file = path.join(corpus, ".ledger.jsonl");
  assert.equal(p.rewriteLedgerNodes(app, after1, { write: false }), 2);
  assert.equal(fs.readFileSync(file, "utf8"), LEDGER);
  assert.equal(await refused(() => p.rewriteLedgerNodes(at("own"), after1, { write: false })), "refused");
  assert.equal(p.rewriteLedgerNodes(app, after1, { write: true }), 2);
  const lines = LEDGER.split("\n");
  lines[1] = '{"t":"dispatch","id":"a","task":"one","nodes":["new/a.md#V8b,",7,".agent/plan/a.md x.md"]}';
  lines[9] = '{"t":"state","node":"docs/new/a.md#R1","at":"plan/b.md","說":"明"}';
  assert.equal(fs.readFileSync(file, "utf8"), lines.join("\n"));
  assert.ok(!fs.existsSync(path.join(corpus, ".ledger.lock")));
});

test("a node keeps its form after a move: bare, docs-relative, docs/-prefixed; bare and moved out of .agent/ -> docs-relative", () => {
  put("forms/docs/.agent/.ledger.jsonl", `${JSON.stringify({ nodes: ["plan/a.md#V8b", ".agent/plan/a.md#V8b", "docs/.agent/plan/a.md#V8b", "plan/a.md", "plan/other.md"] })}\n`);
  assert.equal(p.rewriteLedgerNodes(at("forms"), after1, { write: true }), 4);
  assert.deepEqual(p.readLedger(at("forms/docs/.agent/.ledger.jsonl"))[0].nodes, ["plan/a/V8b.md#V8b", ".agent/plan/a/V8b.md#V8b", "docs/.agent/plan/a/V8b.md#V8b", "new/a.md", "plan/other.md"]);
});

test("writeDoc: the given line end, a stray CRLF not doubled, parents made; readDoc refuses what is not UTF-8 and keeps a BOM", () => {
  p.writeDoc(at("new/dir/a.md"), "a\nb\r\nc\n", "\r\n");
  assert.equal(fs.readFileSync(at("new/dir/a.md"), "utf8"), "a\r\nb\r\nc\r\n");
  assert.deepEqual(fs.readdirSync(at("new/dir")), ["a.md"]);
  assert.throws(() => p.readDoc(at("app/latin.txt")), /latin\.txt: not UTF-8/);
  put("bom.md", "\ufeffa\n");
  assert.equal(p.readDoc(at("bom.md")).text, "\ufeffa\n");
});

test("private repo: ignore lines added once, baseline, commit, nothing to commit", async () => {
  put("fresh/docs/.agent/.gitignore", "mine\r\n.ledger.lock\r\n");
  put("fresh/docs/.agent/a.md", "x");
  assert.equal(await p.initPrivateRepo(at("fresh"), "docs: start"), "docs/.agent repo: created, baseline committed");
  assert.equal(fs.readFileSync(at("fresh/docs/.agent/.gitignore"), "utf8"), "mine\r\n.ledger.lock\r\n.*drift-state\r\nhidden-note/.notes-index.json\r\n.*notes-stop-state\r\n.hook-log*\r\n");
  assert.equal(await p.initPrivateRepo(at("fresh"), "docs: more"), "docs/.agent repo: nothing to commit");
  put("fresh/docs/.agent/b.md", "y");
  assert.equal(await p.initPrivateRepo(at("fresh"), "docs: more"), "docs/.agent repo: committed");
  assert.equal(git("fresh/docs/.agent", "log", "--format=%s"), "docs: more\ndocs: start\n");
});

test("materialize checks out one paper, its name taken literally", async () => {
  assert.deepEqual(await p.materialize(at("own"), [".agent/papers/p[2]/source/m.tex"]), ["p[2]"]);
  assert.deepEqual([fs.existsSync(at("own/docs/.agent/papers/p[2]/source/m.tex")), fs.existsSync(at("own/docs/.agent/papers/p1/source"))], [true, false]);
});

test("refusals: no root, and a .git that git cannot read is no empty project", async () => {
  put("broken/.git", "gitdir: nowhere\n");
  await assert.rejects(p.projectFiles(at("broken")), (e) => e instanceof p.Refusal && e.message.includes("git cannot read the checkout"));
  await assert.rejects(p.gitCheckout(at("broken"), ["status"]), p.Refusal);
  assert.equal(await p.git(at("broken"), ["status"]), null);
});

// ---- the git transport, a local sh in the place of a distro: `sh -c SCRIPT x <argv>`
const LONG_MS = loadedMs(5); // a live shell on a loaded host must not be read as hung
const through = (script) => () => ["sh", "-c", script, "x"];
const posix = (file) => (process.platform === "win32" ? `/${file[0].toLowerCase()}${file.slice(2).replaceAll("\\", "/")}` : file);
const share = (file) => `//wsl.localhost/Distro${posix(file)}`;

test("a shell that dies after the probe: this and later calls start one process each, said once", async (ctx) => {
  const t = p.openGit(through(`if [ "$1" = sh ]; then read -r a; read -r b; printf '0 11 0\\ngit version'; else exec "$@"; fi`));
  const said = [];
  ctx.mock.method(process.stderr, "write", (s) => said.push(s));
  const got = [await t.run(share(app), ["rev-parse", "--show-prefix"]), await t.run(share(app), ["rev-parse", "--show-prefix"])];
  ctx.mock.restoreAll();
  assert.deepEqual(got.map((r) => r.stdout.toString()), ["\n", "\n"]);
  assert.equal(said.length, 1);
  assert.match(said[0], /^git shell in wsl:Distro stopped/);
});

describe("git transport", () => {
  test("shell frames: NUL past a pipe buffer, empty, stderr, exit codes, quoting; `exit` and `cd` do not end the loop; callers do not mix", async () => {
    const shell = new p.Coprocess(["sh"], LONG_MS);
    const odd = "a'b\n\n$(x) `y` \\ é\n";
    const cases = [
      [["head", "-c", "70000", "/dev/zero"], undefined, 0, "\0".repeat(70000), ""], [["printf", "%s", ""], undefined, 0, "", ""], [["sh", "-c", "echo e >&2; exit 1"], undefined, 1, "", "e\n"],
      [["cat"], odd, 0, odd, ""], [["printf", "%s", odd], undefined, 0, odd, ""], [["exit", "128"], undefined, 128, "", ""], [["cd", "/"], undefined, 0, "", ""],
      ...Array.from({ length: 3 }, (_, i) => [["printf", "%s", String(i)], undefined, 0, String(i), ""]),
    ];
    const got = await Promise.all(cases.map(([argv, input]) => shell.run(argv, input)));
    assert.deepEqual(got.map((r) => [r.rc, r.stdout.toString(), r.stderr.toString()]), cases.map(([, , ...want]) => want));
    assert.equal(await shell.close(), 0);
  });

  for (const [why, src, deadline] of [
    [/^(output closed|pipe failed)/, "process.stdin.once('data', () => process.exit())", LONG_MS],
    [/^bad header "W\\u0000S\\u0000L\\u0000\\n"$/, "process.stdin.once('data', () => process.stdout.write('W\\0S\\0L\\0\\n'))", LONG_MS],
    [/^short frame \(3 of 10 bytes\)$/, "process.stdin.once('data', () => process.stdout.write('0 10 0\\nabc', () => process.exit()))", LONG_MS],
    [/^no frame in 0\.5 s$/, "setInterval(() => {}, 1000)", 500],
  ]) {
    test(`a shell that stops answering (${why.source}) rejects once, then gives null`, async () => {
      const shell = new p.Coprocess([process.execPath, "-e", src, "--"], deadline);
      await assert.rejects(shell.run(["git"]), (e) => why.test(e.message) || assert.fail(e.message));
      assert.equal(await shell.run(["git"]), null);
    });
  }

  test("a WSL root: one shell for every call, git in the distro's own path", async () => {
    const starts = at("starts");
    const t = p.openGit(through(`echo s >> '${posix(starts)}'; exec "$@"`));
    const [a, b] = await Promise.all([t.run(share(app), ["rev-parse", "--show-prefix"]), t.run(share(at("app", "src")), ["rev-parse", "--show-prefix"])]);
    assert.deepEqual([a.rc, a.stdout.toString(), b.stdout.toString()], [0, "\n", "src/\n"]);
    assert.deepEqual(await t.runner(share(app)), { name: "wsl:Distro", fallback: null });
    assert.deepEqual((await t.argv(share("/r"), ["status"])).slice(4, 8), ["git", "-C", process.platform === "win32" ? posix("/r") : "/r", "--no-optional-locks"]);
    assert.equal(fs.readFileSync(starts, "utf8"), "s\n");
  });

  test("no git in the distro, or no wsl.exe: host git, with the reason", async () => {
    const none = p.openGit(through("printf 'no such distro'; exit 3"));
    assert.deepEqual(await none.runner(share("/r")), { name: "host", fallback: "rc 3: no such distro" });
    assert.equal((await none.argv(share("/r"), ["status"]))[3], "-c");
    const gone = await p.openGit(() => ["no-such-program-here"]).runner(share("/r"));
    assert.equal(gone.name, "host");
    assert.match(gone.fallback, /did not start/);
  });

  for (const [what, shell, name] of [
    ["an idle shell does not keep the process alive", 'exec "$@"', "wsl:D"],
    ["a shell that ended while its output is still open keeps the process until the reason is read", "(sleep 1; echo no such distro; sleep 1) & exit 3", "host"],
  ]) {
    test(what, () => {
      const code = `import { openGit } from ${JSON.stringify(pathToFileURL(path.join(SOURCE_PLUGIN, "lib", "project-docs", "project.ts")).href)};
        const t = openGit(() => ["sh", "-c", ${JSON.stringify(shell)}, "x"]); console.log((await t.runner("//wsl.localhost/D/r")).name);`;
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: loadedMs(10) });
      assert.deepEqual([r.status, r.stdout], [0, `${name}\n`], r.stderr);
    });
  }
});
