// lib/plugin-root.ts: PLUGIN_ROOT in source, in a built chunk and in a worker thread; every vendored WASM file resolves and loads.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Language, Parser } from "web-tree-sitter";
import { PLUGIN_ROOT, WASM_PACKAGES, pluginRoot, wasmPath } from "../lib/plugin-root.ts";
import { PLUGIN, SOURCE_PLUGIN } from "./harness.mjs";

const BUILT = PLUGIN !== SOURCE_PLUGIN;
const REGION = "// plugins/agent-pm-kit/lib/plugin-root.ts"; // esbuild heads each bundled module with its source path

/** The file that holds plugin-root's code in the tree under test: the source, or the one chunk. */
function rootModule() {
  if (!BUILT) return path.join(PLUGIN, "lib", "plugin-root.ts");
  const chunks = path.join(PLUGIN, "chunks");
  const hits = fs.readdirSync(chunks).filter((f) => f.endsWith(".mjs") && fs.readFileSync(path.join(chunks, f), "utf8").split(/\r?\n/).includes(REGION));
  assert.equal(hits.length, 1, `chunks holding plugin-root.ts: ${hits.join(", ")}`);
  return path.join(chunks, hits[0]);
}

test("PLUGIN_ROOT: the tree's root, from the module's own place (source file or chunk) and in a runInWorker thread", async () => {
  const module = pathToFileURL(rootModule()).href;
  assert.equal((await import(module)).PLUGIN_ROOT, PLUGIN);
  const { runInWorker } = await import(pathToFileURL(path.join(PLUGIN, "lib", PLUGIN === SOURCE_PLUGIN ? "run-tool-core.ts" : "run-tool-core.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "root-worker-"));
  try {
    const probe = path.join(dir, "probe.mjs");
    fs.writeFileSync(probe, `import { PLUGIN_ROOT } from ${JSON.stringify(module)};\nimport { isMainThread } from "node:worker_threads";\nexport const probe = () => ({ root: PLUGIN_ROOT, isMainThread });\n`);
    assert.deepEqual(await runInWorker(probe, "probe", [], 30_000), { ok: true, value: { root: PLUGIN, isMainThread: false } });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pluginRoot: no .claude-plugin/plugin.json at or above the URL throws, naming the URL", () => {
  const outside = pathToFileURL(path.join(path.parse(PLUGIN).root, "entry.mjs")).href; // the drive root holds no plugin marker
  assert.throws(
    () => pluginRoot(outside),
    (e) => e.message.startsWith("pluginRoot: no .claude-plugin/plugin.json above ") && e.message.includes(outside),
  );
});

// Source line per grammar and the root node type its grammar.js names.
const SAMPLES = {
  "tree-sitter-python.wasm": ["def f(): pass\n", "module"],
  "tree-sitter-java.wasm": ["class A { void f() {} }", "program"],
  "tree-sitter-rust.wasm": ["fn f() {}", "source_file"],
  "tree-sitter-c.wasm": ["int f(void) { return 0; }", "translation_unit"],
  "tree-sitter-javascript.wasm": ["function f() {}", "program"],
  "tree-sitter-typescript.wasm": ["const x: number = <number>y;", "program"], // a type assertion: not valid TSX
  "tree-sitter-tsx.wasm": ["const x: J = <a>b</a>;", "program"], // JSX: not valid TypeScript
};

test("every vendored WASM file resolves in the tree under test and parses its language", async () => {
  // Release: the shipped file itself; wasmPath there would fall back to this checkout's node_modules and hide a missing copy.
  const at = (name) => (BUILT ? path.join(PLUGIN, "vendor", "tree-sitter", name) : wasmPath(name));
  const runtime = "web-tree-sitter.wasm";
  assert.deepEqual(Object.keys(WASM_PACKAGES).sort(), [runtime, ...Object.keys(SAMPLES)].sort());
  await Parser.init({ locateFile: () => at(runtime) });
  for (const [name, [text, root]] of Object.entries(SAMPLES)) {
    const parser = new Parser();
    parser.setLanguage(await Language.load(at(name)));
    const tree = parser.parse(text);
    assert.deepEqual([tree.rootNode.type, tree.rootNode.hasError], [root, false], name);
  }
});

test("release: every WASM package's licence lies beside its files", { skip: !BUILT }, () => {
  for (const pkg of new Set(Object.values(WASM_PACKAGES))) assert.match(fs.readFileSync(path.join(PLUGIN, "vendor", "tree-sitter", `${pkg}.LICENSE`), "utf8"), /Permission is hereby granted/, pkg);
});

test("wasmPath: the vendored file when the tree has one", async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "wasm-root-")));
  try {
    const put = (rel, data) => {
      const f = path.join(root, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data);
      return f;
    };
    put(".claude-plugin/plugin.json", "{}");
    const module = put("lib/plugin-root.ts", fs.readFileSync(path.join(SOURCE_PLUGIN, "lib", "plugin-root.ts")));
    const vendored = put("vendor/tree-sitter/tree-sitter-c.wasm", "");
    assert.equal((await import(pathToFileURL(module).href)).wasmPath("tree-sitter-c.wasm"), vendored);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
