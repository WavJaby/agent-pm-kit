// SPDX-License-Identifier: MIT
// notes and docs_graph around per language: markers -> .note keys, strip, drift, symbol spans, every key shape as a citation. Black-box through tests/tool.mjs.
// What a parser returns for a text is test_lang.mjs; here the same keys have to pass through the store, `around path#Symbol` and docs_links. Expected keys and spans are literals read off the sample.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { WASM_PACKAGES, wasmPath } from "../../lib/plugin-root.ts";
import { PLUGIN } from "../harness.mjs";
import { cases, NOTES, PRIVATE } from "../repo.mjs";
import { tool } from "../tool.mjs";

/** A copy of the plugin under test with its own grammars in vendor/, as a release has them; a checkout reads them from node_modules. */
function copyPlugin(to) {
  fs.cpSync(PLUGIN, to, { recursive: true, filter: (f) => !["tests", "node_modules", "__pycache__"].includes(path.basename(f)) });
  const vendor = path.join(to, "vendor", "tree-sitter");
  if (fs.existsSync(vendor)) return;
  fs.mkdirSync(vendor, { recursive: true });
  for (const name of Object.keys(WASM_PACKAGES)) fs.copyFileSync(wasmPath(name), path.join(vendor, name));
  fs.cpSync(path.dirname(wasmPath("web-tree-sitter.wasm")), path.join(to, "node_modules", "web-tree-sitter"), { recursive: true }); // the runtime's JavaScript, bundled in a release
}

const crlf = (s) => s.replaceAll("\n", "\r\n");
/** text without each of the marked pieces; a piece that is absent fails. */
const without = (text, ...pieces) =>
  pieces.reduce((t, p) => {
    assert.ok(t.includes(p), p);
    return t.replace(p, "");
  }, text);
/** `around` on `path#Symbol` ids in one run: each node line and its read line carry the span. */
async function spans(r, expected) {
  const out = await r.ok("docs_graph", "proj", "around", ...expected.map(([key]) => key));
  assert.deepEqual(
    out.split("\n").filter((l) => /^(node|read:) /.test(l)),
    expected.flatMap(([key, first, last]) => [`node ${key} code L${first}-${last}`, `read: Read ${key.split("#")[0]} offset=${first} limit=${last - first + 1}`]),
  );
}
/** `query --all` -> { key: text }. */
async function stored(r) {
  const out = await r.ok("notes", "proj", "query", "--all");
  return Object.fromEntries(
    out
      .split(/^=== /m)
      .slice(1)
      .map((b) => {
        const [key, rest] = b.split(" ===\n");
        return [key, rest.trimEnd()];
      }),
  );
}

const JAVA_SOURCE = `/**
 * File-level Javadoc.
 * @@ file note: reads the telemetry table
 */
package demo;

import java.util.List;

/**
 * A Thing does things.
 *
 * @@ class note: the cache is per-request
 */
@Service
public class Thing<T> extends Base {
    /** Upper bound. @@ mid-line is prose, not a marker */
    private static final int MAX = 3, MIN = 1;

    /** @@ pure note on a field */
    @Autowired
    private Base base;

    @Override
    public List<String> run(int a, java.util.Map<String, T> b) {
        return null;
    }

    /**
     * Overload.
     * @@ the no-arg form is what the scheduler calls
     * @@replace second marker replaces the first
     */
    public void run() {
        int x = 1;
        int y = 2;
    }

    Thing(int x) {}

    static class Inner {
        /**
         * Human text stays.
         * @@ tried int here, overflowed
         */
        void g() {}
    }

    enum E { /** @@ A is the default */ A, B; void h() {} }

    record R(int x, String y) { R { } }
}
`;
const RUST_SOURCE = `//! Demo crate.
//! @@ file: the crate root note

/// Config holder.
/// @@ struct: owns the config
#[derive(Debug)]
pub struct Config<T> {
    /// @@ field: seconds, not millis
    pub timeout: u64,
    /// @@ raw field: \`r#\` is not part of the key
    pub r#type: T,
}

impl<T> Config<T> {
    /// @@ inherent: builds the default
    pub fn new() -> Self { todo!() }

    /// Same name as the field.
    /// @@ method: reads the field back
    pub fn timeout(&self) -> u64 { self.timeout }
}

impl<T> Default for Config<T> {
    /// @@ trait impl: qualified by the trait
    fn default() -> Self { todo!() }
}

/// @@ enum: Fast skips the checksum
pub enum Mode {
    /// @@ variant: the default
    Fast,
    Slow,
}

/// @@ union: both views alias
pub union Bits {
    /// @@ union field
    pub raw: u32,
    pub half: [u16; 2],
}

/// @@ trait: implemented by every reader
pub trait Source {
    /// @@ assoc type
    type Item;
    /// @@ assoc const
    const LIMIT: usize;
    /// @@ trait method: blocks
    fn read(&self) -> Self::Item;
}

/// @@ alias: shared handle
pub type Handle = std::sync::Arc<u8>;

/// @@ const: bytes
pub const MAX: usize = 4;
/// @@ static: process-wide
pub static COUNTER: u8 = 0;
/// @@ anonymous const: no key, stays in the source
const _: () = ();

/// @@ free fn: entry point
pub fn run() {}

/// @@ raw fn
pub fn r#match() {}

/// @@ macro: expands twice
macro_rules! shout {
    () => {};
}

pub mod inner {
    //! @@ inline mod: its own note
    /// @@ mod fn
    pub fn helper() {}
}

/// @@ unix flavour
#[cfg(unix)]
pub fn platform() {}

/// @@ windows flavour
#[cfg(windows)]
pub fn platform() {}

pub struct Level;

impl From<u8> for Level {
    /// @@ from u8
    fn from(_: u8) -> Self { Level }
}

impl From<u16> for Level {
    /// @@ from u16
    fn from(_: u16) -> Self { Level }
}

unsafe extern "C" {
    /// @@ ffi fn
    pub fn puts();
    /// @@ unread: the grammar has no \`safe fn\`
    safe fn getpid() -> i32;
}
`;
const C_HEADER = `/** @@ file note */
#include <stddef.h>
extern "C" {
/** Public name.
 * @@ prototype note
 */
char *lookup(int id);
}
typedef struct { int n; } Count;
typedef struct Tag { int n; } Alias, *AliasPtr;
typedef int (*Callback)(int);
enum Mode { OFF, ON };
int (*variable)(int);
#if FAST
int run(void);
#else
int run(void);
#endif
int forward(void);
/** @@ shared prototype */ int forward(void);
struct Pending;
struct Pending;
typedef unsigned Size;
typedef unsigned Size;
`;
const C_SOURCE = `int value(void);
/** @@ definition note */ int value(void) {
    struct Local { int n; };
    return BOGUS @;
}
/** @@ unreadable */ int broken(@);
int (*factory(void))(int) { return 0; }
int value(void);
/** @@ attributed note */ static IRAM_ATTR void recover(void *p, size_t n _unused_) {
    const char *delims = "} /*";
    char open = '{'; // }
#define OPEN_BRACE \\
    {
    BODY_CALL(p); /* } */
}
/** @@ unverified */ int uncertain(void) {
    @;
#if LEFT
    {
#endif
    }
}
`;
const SHAPES_RUST = `pub struct Config<T> { pub timeout: u64, t: T }
pub struct Foo<T>(T);
impl Foo<u32> { pub fn new() {} }
impl Foo<u64> { pub fn new() {} }
pub trait Source { fn read(&self); }
impl<'a> Source for &'a Config<u8> { fn read(&self) {} }
impl Source for [u8; 4] { fn read(&self) {} }
impl Source for (u8, u16) { fn read(&self) {} }
impl Source for *const u8 { fn read(&self) {} }
impl<T> Default for Config<T> { fn default() -> Self { todo!() } }
pub struct Level;
impl From<Vec<u8>> for Level { fn from(_: Vec<u8>) -> Self { Level } }
impl From<Vec<u16>> for Level { fn from(_: Vec<u16>) -> Self { Level } }
macro_rules! shout { () => {}; }
#[cfg(all(unix, not(target_os = "macos")))]
pub fn platform() {}
#[cfg(windows)]
pub fn platform() {}
#[cfg(feature = "a")]
#[cfg(unix)]
pub fn both() {}
#[cfg(windows)]
pub fn both() {}
#[cfg(unix)]
pub struct Gate { pub fd: i32 }
#[cfg(windows)]
pub struct Gate { pub handle: usize }
pub mod inner { pub fn helper() {} }
`;
const JS_SHAPES = `#!/usr/bin/env node
/** @@ file note */
import { join } from "node:path";

/** @@ helper note */
export function helper(x) {
    return join("a", String(x));
}

export class Box {
    /** @@ run note */
    run(a) {
        return a;
    }
    get size() {
        return 1;
    }
    set size(v) {}
}

export function dup() {
    return 1;
}
export function dup() {
    return 2;
}

/** @@ unreadable */ function broken(@) {
    return 3;
}

/** @@ body damage */ export function tolerant(a) {
    @;
    return a;
}

/** @@ twice note */
export const twice = (x) => helper(x) + helper(x);

export default function () {
    return 4;
}
`;
const JS_LEGACY = `'use strict';
/** @@ crlf note */
exports.read = function read(p) {
    return p;
};
module.exports.write = function write(p, v) {};
function Thing(v) { this.v = v; }
Thing.prototype.get = function () { return this.v; };
module.exports.Thing = Thing;
module.exports = function (x) { return x; };
`;
const TS_SHAPES = `/** @@ ts file note */
import type { Opts } from "./types.js";

/** @@ iface note */
export interface Config {
    host: string;
    connect(timeout: number): Promise<void>;
}

export type Mode = "fast" | "safe";

export enum Color {
    Red,
    Green = 1,
}

export namespace Ns {
    export function helper(): number {
        return 1;
    }
}

export module Mod {
    export const version = 2;
}

export abstract class Base {
    abstract run(): void;
    abstract label: string;
    /** @@ method note */
    concrete(x: number): number {
        return x;
    }
}

/** @@ overload note */
export function parse(x: string): string;
export function parse(x: number): number;
export function parse(x: string | number): string | number {
    return x;
}

export class Formatter {
    fmt(x: string): string;
    fmt(x: number): string;
    fmt(x: string | number): string {
        return String(x);
    }
}

/** @@ unreadable ts */ function broken(@) {
    return 3;
}

/** @@ ts body damage */ export function tolerant(a: number): number {
    @;
    return a;
}
`;
const TS_DTS = `/** @@ dts note */
export declare function ext(x: string): void;
export declare class Client {
    ping(): void;
}
export interface Opts {
    retry: boolean;
}
`;
const TS_TSX = `/** @@ tsx note */
export function Badge(props: { label: string }) {
    return <span>{props.label}</span>;
}
`;

// One marked item per row of the Rust key table, in source order.
const RUST_NOTES = [
  ["<module>", "file: the crate root note"],
  ["Config", "struct: owns the config"],
  ["Config.$timeout", "field: seconds, not millis"],
  ["Config.$type", "raw field: `r#` is not part of the key"],
  ["Config.new", "inherent: builds the default"],
  ["Config.timeout", "method: reads the field back"],
  ["Config<Default>.default", "trait impl: qualified by the trait"],
  ["Mode", "enum: Fast skips the checksum"],
  ["Mode.Fast", "variant: the default"],
  ["Bits", "union: both views alias"],
  ["Bits.$raw", "union field"],
  ["Source", "trait: implemented by every reader"],
  ["Source.Item", "assoc type"],
  ["Source.LIMIT", "assoc const"],
  ["Source.read", "trait method: blocks"],
  ["Handle", "alias: shared handle"],
  ["MAX", "const: bytes"],
  ["COUNTER", "static: process-wide"],
  ["run", "free fn: entry point"],
  ["match", "raw fn"],
  ["shout!", "macro: expands twice"],
  ["inner", "inline mod: its own note"],
  ["inner.helper", "mod fn"],
  ["platform[cfg(unix)]", "unix flavour"],
  ["platform[cfg(windows)]", "windows flavour"],
  ["Level<From<u8>>.from", "from u8"],
  ["Level<From<u16>>.from", "from u16"],
  ["puts", "ffi fn"],
];

/** file -> [text, every key it holds]. */
const CITED = {
  "src/lib.rs": [
    SHAPES_RUST,
    [
      "Config",
      "Config.$timeout",
      "Config.$t",
      "Foo",
      "Foo<u32>.new",
      "Foo<u64>.new",
      "Source",
      "Source.read",
      "&'aConfig<u8><Source>.read",
      "[u8;4]<Source>.read",
      "(u8,u16)<Source>.read",
      "*constu8<Source>.read",
      "Config<Default>.default",
      "Level",
      "Level<From<Vec<u8>>>.from",
      "Level<From<Vec<u16>>>.from",
      "shout!",
      'platform[cfg(all(unix,not(target_os="macos")))]',
      "platform[cfg(windows)]",
      'both[cfg(all(feature="a",unix))]',
      "both[cfg(windows)]",
      "Gate[cfg(unix)]",
      "Gate[cfg(unix)].$fd",
      "Gate[cfg(windows)]",
      "Gate[cfg(windows)].$handle",
      "inner",
      "inner.helper",
    ],
  ],
  "src/K.java": ["class K<T> {\n    void run() {}\n    void run(int a, String... rest) {}\n    void put(java.util.Map<String, T> m) {}\n    void put(int[] a) {}\n    class In { void g() {} }\n}\n", ["K", "K.run()", "K.run(int,String...)", "K.put(Map<String,T>)", "K.put(int[])", "K.In", "K.In.g"]],
  "src/api.h": [C_HEADER, ["lookup", "Count", "Alias", "AliasPtr", "Tag", "Callback", "Mode", "run[if=FAST]", "run[if=FAST,else]", "forward", "Pending", "Size"]],
  "src/api.c": [C_SOURCE, ["value[decl]", "value", "factory", "recover"]],
  "src/shapes.mjs": [JS_SHAPES, ["helper", "Box", "Box.run", "Box.size[get]", "Box.size[set]", "dup", "dup[2]", "tolerant", "twice", "default"]],
  "src/legacy.cjs": [JS_LEGACY, ["read", "write", "Thing", "Thing[2]", "Thing.get", "exports"]],
  "src/shapes.ts": [TS_SHAPES, ["Config", "Config.host", "Config.connect", "Mode", "Color", "Color.Red", "Color.Green", "Ns", "Ns.helper", "Mod", "Mod.version", "Base", "Base.run", "Base.label", "Base.concrete", "parse", "Formatter", "Formatter.fmt", "tolerant"]],
  "src/types.d.ts": [TS_DTS, ["ext", "Client", "Client.ping", "Opts", "Opts.retry"]],
  "src/comp.tsx": [TS_TSX, ["Badge"]],
};

cases("languages", {
  "java: Javadoc markers filed in source order, human Javadoc kept, a mid-line @@ is prose": async ({ repo, run, ok, read }) => {
    const file = "src/main/java/demo/Thing.java";
    await repo("proj", { [file]: JAVA_SOURCE });
    const pending = await run("notes", "proj", "pending");
    assert.equal(pending.rc, 1, pending.all);
    const ops = (await ok("notes", "proj", "extract"))
      .split("\n")
      .filter((l) => /^(append|replace)/.test(l))
      .map((l) => l.trim().split(/\s+/));
    assert.deepEqual(
      ops.map(([op, key]) => [op, key.replace(`${file}#`, "")]).sort(),
      [
        ["append", file],
        ["append", "Thing"],
        ["append", "Thing.E.A"],
        ["append", "Thing.Inner.g"],
        ["append", "Thing.base"],
        ["append", "Thing.run()"],
        ["replace", "Thing.run()"],
      ].sort(),
    );
    await ok("notes", "proj", "extract", "--write");
    assert.equal(
      read(`proj/${NOTES}/${file}.note`),
      ["## <module>\nfile note: reads the telemetry table\n", "## Thing\nclass note: the cache is per-request\n", "## Thing.base\npure note on a field\n", "## Thing.run()\nsecond marker replaces the first\n", "## Thing.Inner.g\ntried int here, overflowed\n", "## Thing.E.A\nA is the default\n"].join("\n"),
    );
    const after = read(`proj/${file}`);
    for (const kept of ["Human text stays.", "A Thing does things.", "mid-line is prose", "    @Autowired\n    private Base base;", "enum E { A, B;"]) assert.ok(after.includes(kept), `${kept}\n${after}`);
    assert.equal(after.split("@@").length, 2, after); // the mid-line one
    await ok("notes", "proj", "pending"); // prose `@@` is not pending
  },

  "java: an edited body is STALE, a renamed field LOST, a moved file STRANDED; ok, move and renames --accept clear them": async ({ repo, put, git, ok, read, exists, save }) => {
    const file = "src/main/java/demo/Thing.java",
      moved = "src/main/java/demo/util/Thing2.java";
    await repo("proj", { [file]: JAVA_SOURCE });
    await ok("notes", "proj", "extract", "--write");
    put(`proj/${file}`, read(`proj/${file}`).replace("int y = 2;", "int y = 3;").replace("private Base base;", "private Base core;"));
    const stale = await ok("notes", "proj", "stale");
    assert.ok(stale.includes(`STALE   ${file}#Thing.run()\n`) && stale.includes(`LOST    ${file}#Thing.base\n`), stale);
    await ok("notes", "proj", "ok", "--all", "--write");
    await ok("notes", "proj", "move", `${file}#Thing.base`, `${file}#Thing.core`, "--write");
    assert.match(await ok("notes", "proj", "stale"), /^0 stale, 0 lost, 0 stranded$/m);
    await save("proj", "java");
    put("proj/src/main/java/demo/util/.keep", "");
    await git("proj", "mv", file, moved);
    const stranded = await ok("notes", "proj", "stale");
    assert.ok(stranded.includes(`STRANDED ${file}`) && stranded.includes("git: file rename"), stranded);
    assert.match(await ok("notes", "proj", "renames", "--accept", "--write"), /6 notes re-homed/);
    assert.ok(!exists(`proj/${NOTES}/${file}.note`) && exists(`proj/${NOTES}/${moved}.note`));
    assert.match(await ok("notes", "proj", "stale"), /0 stranded/);
  },

  "rust: every key row files its note, an unkeyed or unread item keeps its marker, CRLF stays; drift": async (r) => {
    const { repo, put, ok, read } = r;
    const file = "crates/demo/src/lib.rs";
    await repo("proj", { [file]: RUST_SOURCE, "crates/demo/src/crlf.rs": "/// kept\r\n/// @@ crlf note\r\n/// second line\r\npub fn f() {}\r\n" });
    assert.match(await ok("notes", "proj", "extract", "--write"), /wrote 2 \.note files/);
    assert.equal(read(`proj/${NOTES}/${file}.note`), RUST_NOTES.map(([key, text]) => `## ${key}\n${text}\n`).join("\n"));
    assert.equal(read(`proj/${NOTES}/crates/demo/src/crlf.rs.note`), "## f\ncrlf note\nsecond line\n");
    assert.equal(read("proj/crates/demo/src/crlf.rs"), "/// kept\r\npub fn f() {}\r\n");
    const after = read(`proj/${file}`);
    for (const kept of ["//! Demo crate.\n", "/// Config holder.\n#[derive(Debug)]", "/// Same name as the field.\n    pub fn timeout", "pub struct Config<T> {\n    pub timeout: u64,\n    pub r#type: T,\n}", "pub mod inner {\n    pub fn helper() {}\n}"]) assert.ok(after.includes(kept), `${kept}\n${after}`);
    assert.deepEqual(after.match(/@@.*/g), ["@@ anonymous const: no key, stays in the source", "@@ unread: the grammar has no `safe fn`"]);
    await ok("notes", "proj", "pending");
    assert.deepEqual(await stored(r), { "crates/demo/src/crlf.rs#f": "crlf note\nsecond line", ...Object.fromEntries(RUST_NOTES.map(([key, text]) => [key === "<module>" ? file : `${file}#${key}`, text])) });
    const clean = await ok("notes", "proj", "stale");
    assert.ok(clean.includes(`PARTIAL ${file}\n        unparsed lines, no keys there: `) && clean.includes("0 stale, 0 lost, 0 stranded"), clean);
    put(`proj/${file}`, after.replace("pub fn run() {}", "pub fn run() { () }").replace("pub timeout: u64", "pub secs: u64"));
    const stale = await ok("notes", "proj", "stale");
    assert.ok(stale.includes(`STALE   ${file}#run\n`) && stale.includes(`LOST    ${file}#Config.$timeout\n`), stale);
  },

  "c: definition beside prototype, attribute macros, a CRLF header; notes on damaged functions stay": async (r) => {
    const { repo, ok, read } = r;
    await repo("proj", { "api.h": crlf(C_HEADER), "api.c": C_SOURCE, [`${PRIVATE}/.keep`]: "" });
    await spans(r, [
      ["api.c#value", 2, 5],
      ["api.h#lookup", 7, 7],
      ["api.h#forward", 19, 19],
      ["api.c#recover", 9, 15],
    ]);
    assert.match(await ok("notes", "proj", "extract", "--write"), /wrote 2 \.note files/);
    assert.equal(read("proj/api.h"), crlf(without(C_HEADER, "/** @@ file note */\n", "/** @@ shared prototype */ ").replace("/** Public name.\n * @@ prototype note\n */", "/** Public name. */")));
    assert.equal(read("proj/api.c"), without(C_SOURCE, "/** @@ definition note */ ", "/** @@ attributed note */ "));
    assert.deepEqual(await stored(r), { "api.h": "file note", "api.h#lookup": "prototype note", "api.h#forward": "shared prototype", "api.c#value": "definition note", "api.c#recover": "attributed note" });
    const stale = await ok("notes", "proj", "stale");
    assert.ok(stale.includes("PARTIAL api.c\n        unparsed lines, no keys there: 6, 16-22\n"), stale);
  },

  "js: ESM and CommonJS spans, shebang and CRLF kept, a damaged declaration has no symbol and no note": async (r) => {
    const { repo, ok, read } = r;
    await repo("proj", { "src/shapes.mjs": JS_SHAPES, "src/legacy.cjs": crlf(JS_LEGACY), [`${PRIVATE}/.keep`]: "" });
    const m = "src/shapes.mjs",
      c = "src/legacy.cjs";
    await spans(r, [
      [`${m}#helper`, 6, 8],
      [`${m}#Box.run`, 12, 14],
      [`${m}#Box.size[get]`, 15, 17],
      [`${m}#Box.size[set]`, 18, 18],
      [`${m}#dup`, 21, 23],
      [`${m}#dup[2]`, 24, 26],
      [`${m}#tolerant`, 32, 35],
      [`${m}#twice`, 38, 38],
      [`${m}#default`, 40, 42],
      [`${c}#read`, 3, 5],
      [`${c}#write`, 6, 6],
      [`${c}#Thing`, 7, 7],
      [`${c}#Thing[2]`, 9, 9],
      [`${c}#Thing.get`, 8, 8],
      [`${c}#exports`, 10, 10],
    ]);
    assert.match(await ok("docs_graph", "proj", "around", `${m}#broken`), /^`src\/shapes\.mjs#broken`: symbol not found/);
    assert.match(await ok("notes", "proj", "extract", "--write"), /wrote 2 \.note files/);
    assert.equal(read(`proj/${m}`), without(JS_SHAPES, "/** @@ file note */\n", "/** @@ helper note */\n", "    /** @@ run note */\n", "/** @@ body damage */ ", "/** @@ twice note */\n"));
    assert.equal(read(`proj/${c}`), crlf(without(JS_LEGACY, "/** @@ crlf note */\n")));
    assert.deepEqual(await stored(r), { [m]: "file note", [`${m}#helper`]: "helper note", [`${m}#Box.run`]: "run note", [`${m}#tolerant`]: "body damage", [`${m}#twice`]: "twice note", [`${c}#read`]: "crlf note" });
    const stale = await ok("notes", "proj", "stale");
    assert.ok(stale.includes(`PARTIAL ${m}\n        unparsed lines, no keys there: 25-27\n`), stale); // lines 28-30, minus the 3 note lines stripped above them
  },

  "ts: TS-only declarations, overloads under one key, .d.ts and .tsx; a damaged declaration has no symbol and no note": async (r) => {
    const { repo, ok, read } = r;
    await repo("proj", { "src/shapes.ts": TS_SHAPES, "src/types.d.ts": TS_DTS, "src/comp.tsx": TS_TSX, [`${PRIVATE}/.keep`]: "" });
    const s = "src/shapes.ts",
      d = "src/types.d.ts";
    await spans(r, [
      [`${s}#Config`, 5, 8],
      [`${s}#Mode`, 10, 10],
      [`${s}#Color`, 12, 15],
      [`${s}#Ns.helper`, 18, 20],
      [`${s}#Mod.version`, 24, 24],
      [`${s}#Base.run`, 28, 28],
      [`${s}#Base.concrete`, 31, 33],
      [`${s}#parse`, 39, 41],
      [`${s}#Formatter.fmt`, 46, 48],
      [`${d}#ext`, 2, 2],
      [`${d}#Client.ping`, 4, 4],
      ["src/comp.tsx#Badge", 2, 4],
    ]);
    assert.match(await ok("docs_graph", "proj", "around", `${s}#broken`), /^`src\/shapes\.ts#broken`: symbol not found/);
    assert.match(await ok("notes", "proj", "extract", "--write"), /wrote 3 \.note files/);
    assert.equal(read(`proj/${s}`), without(TS_SHAPES, "/** @@ ts file note */\n", "/** @@ iface note */\n", "    /** @@ method note */\n", "/** @@ overload note */\n", "/** @@ ts body damage */ "));
    assert.equal(read(`proj/${d}`), without(TS_DTS, "/** @@ dts note */\n"));
    assert.equal(read("proj/src/comp.tsx"), without(TS_TSX, "/** @@ tsx note */\n"));
    assert.deepEqual(await stored(r), { [s]: "ts file note", [`${s}#Config`]: "iface note", [`${s}#Base.concrete`]: "method note", [`${s}#parse`]: "overload note", [`${s}#tolerant`]: "ts body damage", [`${d}#ext`]: "dts note", "src/comp.tsx#Badge": "tsx note" });
    const stale = await ok("notes", "proj", "stale");
    assert.ok(stale.includes(`PARTIAL ${s}\n        unparsed lines, no keys there: 47-49\n`), stale);
  },

  "citations: every key shape resolves as a mention and as a link; no file holds an outlined symbol beyond its keys": async ({ repo, put, run, ok }) => {
    await repo("proj", Object.fromEntries(Object.entries(CITED).map(([rel, [text]]) => [rel, text])), { commit: true });
    const all = Object.entries(CITED).flatMap(([rel, [, keys]]) => keys.map((key) => [rel, key]));
    put(`proj/${PRIVATE}/plan/p.md`, `# p\n\n${all.map(([rel, key]) => `- \`${rel}#${key}\` and [x](${rel}#${key}).\n`).join("")}- [no](src/lib.rs#Gate[cfg(none)].$fd), \`src/lib.rs#12\`, \`src/lib.rs#<symbol>\`.\n`);
    const { citations } = JSON.parse((await run("docs_links", "proj", "check", "--json", `${PRIVATE}/plan/p.md`)).out);
    const row = (c) => [c.path, c.symbol, c.form, c.state].join(" ");
    assert.deepEqual(citations.map(row).sort(), [...all.flatMap(([rel, key]) => ["mention", "link"].map((form) => `${rel} ${key} ${form} OK`)), "src/lib.rs Gate[cfg(none)].$fd link UNRESOLVED"].sort()); // a line number or placeholder mention is no symbol
    const out = await ok("docs_graph", "proj", "around", ...Object.keys(CITED).map((rel) => `${rel}#no-such-symbol`));
    const outlines = out
      .split(/^outline /m)
      .slice(1)
      .map((b) => [b.slice(0, b.indexOf(":\n")), [...b.matchAll(/^L\d+-\d+ (.+)$/gm)].map((m) => m[1])]);
    assert.deepEqual(
      outlines.map(([rel]) => rel),
      Object.keys(CITED),
    );
    for (const [rel, names] of outlines) assert.deepEqual([names.length > 0, names.filter((n) => !CITED[rel][1].includes(n))], [true, []], rel);
  },

  // A copy of the plugin whose vendor/ holds the grammars, one of them emptied.
  "a grammar that does not load refuses the run, naming it; index, digests and sources stay": async ({ repo, put, exec, ok, read, at }) => {
    await repo("proj", { "src/Thing.java": "class Thing {\n    /** @@ java note */\n    int run() { return 1; }\n}\n", "src/a.ts": "/** @@ ts note */\nexport const a = 1;\n" });
    await ok("notes", "proj", "extract", "--write");
    const marked = 'def f():\n    """@@ python note"""\n    return 1\n';
    put("proj/src/m.py", marked);
    const state = () => [".notes-index.json", ".notes-hashes.json"].map((n) => read(`proj/${NOTES}/${n}`));
    const before = state();
    copyPlugin(at("plugin"));
    const [cmd, ...pre] = tool("notes", at("plugin"));
    assert.ok((await exec(cmd, [...pre, "stale"], { cwd: "proj" })).out.includes("0 stale, 0 lost, 0 stranded")); // the whole copy works
    for (const [grammar, args] of [
      ["java", ["stale"]],
      ["java", ["extract", "--write"]],
      ["typescript", ["stale"]],
    ]) {
      const wasm = `plugin/vendor/tree-sitter/tree-sitter-${grammar}.wasm`,
        whole = fs.readFileSync(at(wasm));
      put(wasm, "");
      const r = await exec(cmd, [...pre, ...args], { cwd: "proj" });
      put(wasm, whole);
      assert.notEqual(r.rc, 0, r.all);
      assert.match(r.err, new RegExp(`${grammar === "java" ? "Thing\\.java" : "a\\.ts"}: its grammar does not load`));
      assert.ok(!r.out.includes("STRANDED"), r.out);
    }
    assert.deepEqual(state(), before);
    assert.equal(read("proj/src/m.py"), marked);
  },
});
