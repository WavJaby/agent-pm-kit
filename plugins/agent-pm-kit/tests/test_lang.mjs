// SPDX-License-Identifier: MIT
// lib/project-docs/lang: symbols, gaps, strip and shape per language, from the module of the tree under test (source .ts, or the release's own file with its vendored grammars).
// Expected values are literals read off the sample by the rules in each backend's header.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { PLUGIN, SOURCE_PLUGIN } from "./harness.mjs";

const MODULE = pathToFileURL(path.join(PLUGIN, "lib", "project-docs", "lang", PLUGIN === SOURCE_PLUGIN ? "index.ts" : "index.mjs")).href;
const lang = await import(MODULE);

const src = (...lines) => `${lines.join("\n")}\n`;
const parse = async (file, text) => (await lang.backendFor(file)).parse(text);
/** [key, kind, line, end, bodyLine, doc value] per symbol, the module left out. */
const table = async (file, text) => [...(await parse(file, text))].filter(([k]) => k !== "").map(([k, s]) => [k, s.kind, s.line, s.end, s.bodyLine, s.doc?.value ?? null]);
const keys = async (file, text) => [...(await parse(file, text)).keys()].filter((k) => k !== "");

/** One small file per language: name -> [text, symbol table, module doc]. */
const SAMPLES = {
  "a.py": [
    src('"""Head."""', "class A:", '    """Doc."""', "    x = 1", '    """An x."""', "    def f(self):", "        return 1", "    # after"),
    [
      ["A", "class", 2, 7, 3, "Doc."],
      ["A.x", "attribute", 4, 4, null, "An x."],
      ["A.f", "function", 6, 7, 7, null],
    ],
    "Head.",
  ],
  "A.java": [
    src("/** Head. */", "package p;", "/** Doc. */", "class A {", "  /** Two. */", "  int a, b;", "  @Override", "  void f() {", "  }", "}"),
    [
      ["A", "class", 4, 10, 5, "Doc."],
      ["A.a", "attribute", 6, 6, null, "Two."],
      ["A.b", "attribute", 6, 6, null, null],
      ["A.f", "function", 7, 9, 9, null],
    ],
    "Head.",
  ],
  "a.rs": [
    src("//! Head.", "", "/// Doc.", "#[derive(Debug)]", "struct A {", "    x: u8,", "}", "impl A {", "    fn f() {", "    }", "}"),
    [
      ["A", "class", 4, 7, 6, "Doc."],
      ["A.$x", "attribute", 6, 6, null, null],
      ["A.f", "function", 9, 10, 10, null],
    ],
    "Head.",
  ],
  "a.c": [
    src("/** Head. */", "#include <a.h>", "/** Doc. */", "int f(void) {", "  return 0;", "}", "struct s {", "  int x;", "};"),
    [
      ["f", "function", 4, 6, 5, "Doc."],
      ["s", "class", 7, 9, 8, null],
    ],
    "Head.",
  ],
  "a.mjs": [
    src("/** Head. */", 'import "x";', "/** Doc. */", "export class A {", "  get x() { return 1; }", "  set x(v) {}", "}", "const o = { m: () => 1 };"),
    [
      ["A", "class", 4, 7, null, "Doc."],
      ["A.x[get]", "function", 5, 5, 6, null],
      ["A.x[set]", "function", 6, 6, 7, null],
      ["o", "attribute", 8, 8, null, null],
      ["o.m", "function", 8, 8, 8, null],
    ],
    "Head.",
  ],
  "a.ts": [
    src("/** Doc. */", "export function f(a: string): void;", "export function f(a: unknown): void {", "}", "interface I { p: number }", "type T = string;", 'enum E { A, "b" = 2 }', "const x = <number>y;"),
    [
      ["f", "function", 3, 4, 4, "Doc."],
      ["I", "class", 5, 5, null, null],
      ["I.p", "attribute", 5, 5, null, null],
      ["T", "attribute", 6, 6, null, null],
      ["E", "class", 7, 7, null, null],
      ["E.A", "attribute", 7, 7, null, null],
      ["E.b", "attribute", 7, 7, null, null],
      ["x", "attribute", 8, 8, null, null],
    ],
    null,
  ],
  "a.tsx": [src("/** Doc. */", "export const V = (p: P) => <b>{p.x}</b>;"), [["V", "function", 2, 2, 2, "Doc."]], null],
};

for (const [file, [text, symbols, head]] of Object.entries(SAMPLES)) {
  test(`${file}: one file read, symbols with their spans and docs; CRLF gives the same`, async () => {
    assert.deepEqual(await table(file, text), symbols);
    assert.equal((await parse(file, text)).get("").doc?.value ?? null, head);
    assert.deepEqual(await table(file, text.replaceAll("\n", "\r\n")), symbols);
    assert.deepEqual((await lang.backendFor(file)).partial(text), []);
  });
}

test("every language has a sample; an unowned suffix has no backend", async () => {
  assert.deepEqual([...new Set(Object.keys(SAMPLES).map((f) => lang.languageFor(f).name))].sort(), lang.LANGUAGES.map((l) => l.name).sort());
  assert.equal(await lang.backendFor("a.txt"), null);
});

test("a grammar is loaded on the first file of its language, once, and no other with it", () => {
  const script = `
    import fs from "node:fs";
    const read = fs.promises.readFile, seen = [];
    fs.promises.readFile = (f, ...a) => { seen.push(String(f).split(/[\\\\/]/).pop()); return read(f, ...a); };
    const lang = await import(${JSON.stringify(MODULE)});
    lang.languageFor("A.java"); lang.defaultPackage(".");
    const before = [...seen];
    await Promise.all([lang.backendFor("A.java"), lang.backendFor("B.java")]);
    console.log(JSON.stringify([before, seen.filter((f) => f !== "web-tree-sitter.wasm")]));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: os.tmpdir(), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), [[], ["tree-sitter-java.wasm"]]);
});

test("paths alone: skip, note keys, default package", () => {
  assert.equal(lang.languageFor("p/__init__.py").skip("__init__.py"), true);
  assert.equal(lang.languageFor("p/package-info.java").skip("package-info.java"), true);
  assert.deepEqual([lang.noteKey("src/a.py", "K.g"), lang.noteKey("src/a.py", "")], ["src/a.py#K.g", "src/a.py"]);
  assert.deepEqual([lang.isNoteKey("src/a.py#K.g"), lang.isNoteKey("src.a.f")], [true, false]);
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "lang-"));
  const put = (rel) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), "");
  };
  try {
    assert.equal(lang.defaultPackage(repo), null);
    put("one/__init__.py");
    assert.equal(lang.defaultPackage(repo), "one");
    put("two/__init__.py");
    assert.equal(lang.defaultPackage(repo), null);
    put("src/pkg/__init__.py");
    assert.equal(lang.defaultPackage(repo), "src/pkg");
    put("src/pkg2/__init__.py");
    assert.equal(lang.defaultPackage(repo), "src"); // two Python packages: the Java answer is next
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("default package: a directory this user cannot read is no package", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX modes and a non-root user" : false }, () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "lang-"));
  const locked = path.join(repo, "locked");
  try {
    for (const d of ["locked", "one"]) {
      fs.mkdirSync(path.join(repo, d));
      fs.writeFileSync(path.join(repo, d, "__init__.py"), "");
    }
    fs.chmodSync(locked, 0o000);
    assert.equal(lang.defaultPackage(repo), "one");
  } finally {
    fs.chmodSync(locked, 0o700);
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("python: decorators resolve through imports, aliases and shadowing", async () => {
  assert.deepEqual(
    await table(
      "a.py",
      src(
        "from functools import cached_property as lazy",
        "import functools as ft",
        "from typing import overload as ov",
        "import typing",
        "class A:",
        "    @lazy",
        "    def a(self): ...",
        "    @ft.cached_property",
        "    def b(self): ...",
        "    @property",
        "    def c(self): ...",
        "    @c.setter",
        "    def c(self, v): ...",
        "    @ov",
        "    def d(self, x): ...",
        "    @typing.overload",
        "    def d(self, y): ...",
        "    def d(self, z): ...",
        "class B:",
        "    property = staticmethod",
        "    @property",
        "    def e(): ...",
      ),
    ),
    [
      ["A", "class", 5, 18, 6, null],
      ["A.a", "attribute", 7, 7, null, null],
      ["A.b", "attribute", 9, 9, null, null],
      ["A.c", "attribute", 11, 11, null, null],
      ["A.d", "function", 18, 18, null, null],
      ["B", "class", 19, 22, 20, null],
      ["B.property", "attribute", 20, 20, null, null],
      ["B.e", "function", 21, 22, null, null], // the class's own `property`, no builtin
    ],
  );
});

test("python: which binding a name keeps", async () => {
  assert.deepEqual(
    await table(
      "a.py",
      src(
        "try:",
        "    import tz",
        "    P = 1",
        "except ImportError:",
        "    P = 2",
        "if P:",
        "    Q = 1",
        "elif tz:",
        "    Q = 2",
        "else:",
        "    Q = 3",
        "R = 1",
        '"""kept"""',
        "R = 2",
        "a = b = 0",
        "(c, d) = 1, 2",
        "e: int",
        "tz.x = 1",
        "class K:",
        "    def __init__(self):",
        "        self.m = self.n = 1",
        "        local = 2",
        "        self.m.o = 3",
        "    def g(self):",
        "        self.never = 1",
        "import K2 as R2",
      ),
    ),
    [
      ["P", "attribute", 3, 3, null, null],
      ["Q", "attribute", 7, 7, null, null],
      ["R", "attribute", 14, 14, null, "kept"],
      ["a", "attribute", 15, 15, null, null],
      ["b", "attribute", 15, 15, null, null],
      ["e", "attribute", 17, 17, null, null],
      ["K", "class", 19, 25, 20, null],
      ["K.m", "attribute", 21, 21, null, null],
      ["K.n", "attribute", 21, 21, null, null],
      ["K.g", "function", 24, 25, 25, null],
    ],
  );
  assert.deepEqual((await parse("a.py", src("import x", "y = 1", "def f(): ..."))).get("").members, ["y", "f"]);
});

test("python: a docstring's value and its text per source line", async () => {
  const doc = async (...lines) => (await parse("a.py", src(...lines))).get("f").doc;
  assert.deepEqual(await doc("def f():", '    """Top \\x41\\n', "", "      in", "    out", '    """  # noqa'), { value: "Top A\n\n\n  in\nout", line: 2, end: 6, lines: ["Top \\x41\\n", "", "  in", "out", ""] });
  assert.deepEqual(await doc("def f():", '    r"""@@ a\\n"""'), { value: "@@ a\\n", line: 2, end: 2, lines: ["@@ a\\n"] });
  assert.deepEqual(await doc("def f(): 'one line'"), { value: "one line", line: 1, end: 1, lines: ["one line"] });
  assert.equal((await doc("def f():", '    ("a"', "     'b')")).value, "ab");
  for (const other of ['b"x"', 'f"x"', '"x", 1', "1"]) assert.equal(await doc("def f():", `    ${other}`), null, other);
});

test("python: text CPython refuses is refused", async () => {
  for (const [text, line] of [
    ["def f(:\n", 1],
    ["x = 1\ndef f():\ny = 1\n", 2],
    ['x = 1\nprint "a"\n', 2],
  ]) {
    await assert.rejects(parse("a.py", text), (e) => e instanceof SyntaxError && e.message === `Python syntax error at line ${line}`, text);
  }
});

test("java: overloads carry parameter types without package prefixes; damaged text is refused", async () => {
  assert.deepEqual(await keys("A.java", src("enum A { X, Y;", " void f(java.util.Map<String, a.T> m, int... n) {}", " void f() {}", " void g(/** p */ int x) {}", " interface I { int C = 1; }", "}")), ["A", "A.X", "A.Y", "A.f(Map<String,T>,int...)", "A.f()", "A.g", "A.I", "A.I.C"]);
  await assert.rejects(parse("A.java", "class A {\n  void f( {}\n}\n"), /^SyntaxError: Java syntax error at line \d+$/);
  assert.equal((await parse("A.java", "class A { /**/ int x; }")).get("A.x").doc, null);
});

test("rust: items of an unsafe extern block are keyed (edition 2024)", async () => {
  assert.deepEqual(await keys("a.rs", src('unsafe extern "C" {', "    safe fn f();", "    static S: u8;", "}")), ["f", "S"]);
});

test("rust: impl keys take generics, then cfg, then refuse", async () => {
  assert.deepEqual(
    await keys(
      "a.rs",
      src(
        "impl<T> std::fmt::Display for Foo<T> { fn fmt() {} }",
        "impl Foo<u8> { fn new() {} }",
        "impl Foo<u16> { fn new() {} }",
        "#[cfg(unix)]",
        "fn r#go() {}",
        "#[cfg(not( unix ))]",
        "fn go() {}",
        "enum E { A, B { x: u8 } }",
        "trait Tr { type O; fn m(); }",
        "macro_rules! mac { () => {} }",
        "const _: u8 = 0;",
        "mod inner { fn deep() {} }",
        'extern "C" { fn ext(); }',
      ),
    ),
    ["Foo<Display>.fmt", "Foo<u8>.new", "Foo<u16>.new", "go[cfg(unix)]", "go[cfg(not(unix))]", "E", "E.A", "E.B", "Tr", "Tr.O", "Tr.m", "mac!", "inner", "inner.deep", "ext"],
  );
  await assert.rejects(parse("a.rs", "fn a() {}\nfn a() {}\n"), /^SyntaxError: Rust: key 'a' is shared by the items at lines 1 and 2; no cfg tells them apart$/);
});

test("c: colliding names take namespace, [decl] and the guarding directives", async () => {
  assert.deepEqual(await keys("a.h", src("int g(int);", "int g(int a) { return a; }", "#  if defined(X) && Y", "int f(int);", "#else", "int f(char);", "#endif", "typedef struct n { int x; } n;", "struct g { int y; };", "int *p(void);", "int (*q)(void);")), [
    "g[decl]",
    "g",
    "g[struct]",
    "f[if=defined%28X%29%20&&%20Y]",
    "f[if=defined%28X%29%20&&%20Y,else]",
    "n",
    "p",
  ]);
  await assert.rejects(parse("a.c", "int f(void) { return 1; }\nint f(void) { return 2; }\n"), /C key 'f' is shared by definitions at lines 1 and 2/);
});

test("js: CommonJS targets, tags and repeated names", async () => {
  assert.deepEqual(await keys("a.js", src("exports.a = 1;", "module.exports.b = function () {};", "module.exports = { c, d: 1, e() {} };", "K.prototype.m = () => {};", "class C { static s = 1; s = 2; #p() {} [k]() {} }", "function r() {}", "function r() {}", "const { z } = q;")), [
    "a",
    "b",
    "d",
    "e",
    "K.m",
    "C",
    "C.s[static]",
    "C.s",
    "C.#p",
    "C.[k]",
    "r",
    "r[2]",
  ]);
  assert.deepEqual(await keys("b.js", "export default function () {}\n"), ["default"]);
});

test("ts: ambient, abstract and bodiless declarations", async () => {
  assert.deepEqual(await keys("a.d.ts", src('declare module "m" { function f(a: 1): void; function f(a: 2): void; }', "declare global { var g: number; }", "export abstract class A { abstract h(): void; private x?: number; constructor(); }", "namespace N.M { export const c = 1 as const; }")), [
    "m",
    "m.f",
    "m.f[2]",
    "A",
    "A.h",
    "A.x",
    "A.constructor",
    "N.M",
    "N.M.c",
  ]);
});

test("gaps: a damaged declaration is reported, the ones around it stay keyed", async () => {
  const gaps = async (file, text) => [await keys(file, text), (await lang.backendFor(file)).partial(text)];
  assert.deepEqual(await gaps("a.c", src("int a(void) { return 1; }", "int b(int x { return 2; }", "int c(void) { return 3; }")), [["a", "c"], [[2, 2]]]);
  assert.deepEqual(await gaps("a.rs", src("fn a() {}", "struct = 3;", "fn c() {}")), [["a", "c"], [[2, 2]]]);
  assert.deepEqual(await gaps("a.js", src("function a() {}", "function b() { let = ; }", "function c() {}")), [["a", "b", "c"], []]); // b's own braces close
});

/** file -> text, cut, text after the strip. The astral and CJK characters stand before the cut: offsets are UTF-16 units, lines are lines. */
const STRIPS = {
  "a.py": [src("s = '😀中'", "def f():", '    """Human.', "", "    @@trap note", "    Default: x", '    """', "    return 1"), { first: 3, last: 7, marker: 5 }, src("s = '😀中'", "def f():", '    """Human.', "", "    Default: x", '    """', "    return 1")],
  "b.py": [src("def f():", '    """@@ note"""', "    return 1"), { first: 2, last: 2, marker: 2 }, src("def f():", "    return 1")],
  "c.py": [src("class A:", '    """@@ note', "", "    Default: x", '    """'), { first: 2, last: 5, marker: 2 }, src("class A:", '    """', "", "    Default: x", '    """')],
  "A.java": [src('class A { String s = "😀中"; /** @@ note */ int x;', "  /**", "   * Human.", "   * @@ note", "   */", "  int y; }"), { first: 2, last: 5, marker: 4 }, src('class A { String s = "😀中"; /** @@ note */ int x;', "  /**", "   * Human.", "   */", "  int y; }")],
  "a.c": [src('char *s = "😀中"; /** @@ note */ int f(void);'), { first: 1, last: 1, marker: 1 }, src('char *s = "😀中"; int f(void);')],
  "a.ts": [src('const s = "😀中";', "/** Human.", " * @@ note", " */", "const x = 1;"), { first: 2, last: 4, marker: 3 }, src('const s = "😀中";', "/** Human. */", "const x = 1;")],
  "a.rs": [src('const S: &str = "😀中";', "/// Human.", "///", "/// @@ note", "fn f() {}"), { first: 2, last: 4, marker: 4 }, src('const S: &str = "😀中";', "/// Human.", "fn f() {}")],
};

for (const [file, [text, cut, after]] of Object.entries(STRIPS)) {
  test(`${file}: strip removes the note, keeps the file's line ending and leaves shape unchanged`, async () => {
    const b = await lang.backendFor(file);
    const crlf = (s) => s.replaceAll("\n", "\r\n");
    assert.equal(b.strip(text, [cut]), after);
    assert.equal(b.strip(crlf(text), [cut]), crlf(after));
    assert.equal(b.shape(after), b.shape(text));
    assert.notEqual(b.shape(after.replace("中", "日") + (text.includes("中") ? "" : "x = 1\n")), b.shape(text)); // a changed literal or statement shows
  });
}

test("strip and shape refuse what they cannot vouch for", async () => {
  const py = await lang.backendFor("a.py"),
    java = await lang.backendFor("A.java"),
    rust = await lang.backendFor("a.rs");
  assert.throws(() => py.shape(py.strip('def f():\n    """@@ all"""\n', [{ first: 2, last: 2, marker: 2 }])), SyntaxError); // the docstring was the whole body
  assert.notEqual(py.shape("if a:\n    b\n    c\n"), py.shape("if a:\n    b\nc\n"));
  assert.throws(() => java.strip("class A {}\n", [{ first: 1, last: 1, marker: 1 }]), /lines 1-1: expected one doc block, found 0/);
  assert.throws(() => rust.strip("fn a() {}\n", [{ first: 1, last: 1, marker: 1 }]), /line 1: no doc comment here/);
});
