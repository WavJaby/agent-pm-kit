// plugins/agent-pm-kit/lib/plugin-root.ts
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
function pluginRoot(entryUrl) {
  let dir = dirname(fileURLToPath(entryUrl));
  for (; ; ) {
    if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error(`pluginRoot: no .claude-plugin/plugin.json above ${entryUrl}`);
    dir = up;
  }
}

export {
  pluginRoot
};
//# sourceMappingURL=chunk-A2FJXY6R.mjs.map
