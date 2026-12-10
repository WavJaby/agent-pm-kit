import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Plugin root = nearest ancestor of the entry's file holding .claude-plugin/plugin.json: the same at every entry depth (hooks/, lib/, skills/project-docs/hooks/).
// Takes the entry's own URL (import.meta.url in an entry), so a chunk never resolves paths from its own location.
export function pluginRoot(entryUrl: string): string {
  let dir = dirname(fileURLToPath(entryUrl));
  for (;;) {
    if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error(`pluginRoot: no .claude-plugin/plugin.json above ${entryUrl}`);
    dir = up;
  }
}

// Vendored WASM (tree-sitter runtime + grammars) under <root>/vendor/tree-sitter/; no caller before the tree-sitter port.
export function wasmPath(entryUrl: string, name: string): string {
  return join(pluginRoot(entryUrl), "vendor", "tree-sitter", name);
}
