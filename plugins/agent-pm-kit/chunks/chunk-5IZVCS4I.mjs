// plugins/agent-pm-kit/lib/plugin-root.ts
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
function pluginRoot(url) {
  let dir = dirname(fileURLToPath(url));
  for (; ; ) {
    if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error(`pluginRoot: no .claude-plugin/plugin.json above ${url}`);
    dir = up;
  }
}
var PLUGIN_ROOT = pluginRoot(import.meta.url);
var WASM_PACKAGES = {
  "web-tree-sitter.wasm": "web-tree-sitter",
  "tree-sitter-python.wasm": "tree-sitter-python",
  "tree-sitter-java.wasm": "tree-sitter-java",
  "tree-sitter-rust.wasm": "tree-sitter-rust",
  "tree-sitter-c.wasm": "tree-sitter-c",
  "tree-sitter-javascript.wasm": "tree-sitter-javascript",
  "tree-sitter-typescript.wasm": "tree-sitter-typescript",
  "tree-sitter-tsx.wasm": "tree-sitter-typescript"
};
function wasmPath(name) {
  const vendored = join(PLUGIN_ROOT, "vendor", "tree-sitter", name);
  return existsSync(vendored) ? vendored : createRequire(join(PLUGIN_ROOT, "package.json")).resolve(`${WASM_PACKAGES[name]}/${name}`);
}

export {
  PLUGIN_ROOT,
  wasmPath
};
//# sourceMappingURL=chunk-5IZVCS4I.mjs.map
