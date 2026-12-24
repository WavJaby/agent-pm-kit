import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Nearest directory at or above a file URL that holds .claude-plugin/plugin.json. Callers use PLUGIN_ROOT. */
export function pluginRoot(url: string): string {
  let dir = dirname(fileURLToPath(url));
  for (;;) {
    if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error(`pluginRoot: no .claude-plugin/plugin.json above ${url}`);
    dir = up;
  }
}

// The one way to the plugin root. This module may read its own URL, alone among non-entries (tools/build_plugin.ts B1.10): the walk ends at the same marker from the source file, a chunk (chunks/ lies under
// the root), a standalone bundle and a worker thread. A path relative to import.meta.url in any other library names the chunk's directory once bundled.
export const PLUGIN_ROOT = pluginRoot(import.meta.url);

/** Vendored WASM file -> npm package that publishes it: the tree-sitter runtime and one grammar per file. tools/build_plugin.ts copies exactly these. */
export const WASM_PACKAGES = {
  "web-tree-sitter.wasm": "web-tree-sitter",
  "tree-sitter-python.wasm": "tree-sitter-python",
  "tree-sitter-java.wasm": "tree-sitter-java",
  "tree-sitter-rust.wasm": "tree-sitter-rust",
  "tree-sitter-c.wasm": "tree-sitter-c",
  "tree-sitter-javascript.wasm": "tree-sitter-javascript",
  "tree-sitter-typescript.wasm": "tree-sitter-typescript",
  "tree-sitter-tsx.wasm": "tree-sitter-typescript",
} as const;
export type WasmName = keyof typeof WASM_PACKAGES;

/** Path of a vendored WASM file: vendor/tree-sitter/ in a release; a checkout has no vendor/, so the pinned dev dependency (throws MODULE_NOT_FOUND before `npm ci`). */
export function wasmPath(name: WasmName): string {
  const vendored = join(PLUGIN_ROOT, "vendor", "tree-sitter", name);
  return existsSync(vendored) ? vendored : createRequire(join(PLUGIN_ROOT, "package.json")).resolve(`${WASM_PACKAGES[name]}/${name}`);
}
