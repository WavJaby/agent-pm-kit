// lib/plugin-root.ts: the root is found from the entry's own URL at every entry depth; no marker above the URL throws.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { pluginRoot, wasmPath } from "../lib/plugin-root.ts";

const PLUGIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const at = (rel) => pathToFileURL(path.join(PLUGIN, rel)).href;

test("pluginRoot: an entry URL at hooks/, lib/ and skills/project-docs/hooks/ gives the plugin root", () => {
  for (const rel of ["hooks/config-links.mjs", "lib/launch.mjs", "skills/project-docs/hooks/notes-stop.mjs"]) assert.equal(pluginRoot(at(rel)), PLUGIN, rel);
});

test("pluginRoot: no .claude-plugin/plugin.json at or above the URL throws, naming the URL", () => {
  const outside = pathToFileURL(path.join(path.parse(PLUGIN).root, "entry.mjs")).href; // the drive root holds no plugin marker
  assert.throws(() => pluginRoot(outside), (e) => e.message.startsWith("pluginRoot: no .claude-plugin/plugin.json above ") && e.message.includes(outside));
});

test("wasmPath: <root>/vendor/tree-sitter/<name>, the same from any entry depth", () => {
  const want = path.join(PLUGIN, "vendor", "tree-sitter", "tree-sitter-javascript.wasm");
  assert.equal(wasmPath(at("hooks/pace.mjs"), "tree-sitter-javascript.wasm"), want);
  assert.equal(wasmPath(at("skills/project-docs/hooks/notes-stop.mjs"), "tree-sitter-javascript.wasm"), want);
});
