import {
  hookError
} from "./chunk-HBJN7XFI.mjs";

// plugins/agent-pm-kit/lib/detach-core.mjs
import { spawn } from "node:child_process";
import path from "node:path";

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

// plugins/agent-pm-kit/lib/detach-core.mjs
var TAIL = 2e3;
function startDetached(cmd, args) {
  const entry = path.join(pluginRoot(import.meta.url), "lib", "detach.mjs");
  const child = spawn(process.execPath, [entry, cmd, ...args], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", (e) => hookError("detach", e));
  child.unref();
}
function launch(cmd, args) {
  const name = path.basename(args.find((a) => a.endsWith(".py")) ?? cmd);
  const tail = { stdout: "", stderr: "" };
  let done = false;
  const finish = (code, failure) => {
    if (done) return;
    done = true;
    if (failure) hookError("detach", new Error(`${name} ${failure}`));
    process.exitCode = code;
  };
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  for (const s of Object.keys(tail)) child[s]?.on("data", (c) => tail[s] = (tail[s] + c).slice(-TAIL));
  child.on("error", (e) => finish(1, `did not start: ${e.code ?? e.message}`));
  child.on("close", (code, signal) => finish(code ?? 1, code === 0 ? "" : `exit ${code ?? signal}: ${(tail.stderr.trim() || tail.stdout.trim()).split(/\r?\n/).pop()}`));
}
function main() {
  launch(process.argv[2], process.argv.slice(3));
}

export {
  startDetached,
  main
};
//# sourceMappingURL=chunk-UNAG2VRB.mjs.map
