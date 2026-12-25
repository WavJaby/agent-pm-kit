import {
  stateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/which.ts
import fs from "node:fs";
import path from "node:path";
function findExecutable(name, { toolsJson = false } = {}) {
  if (toolsJson) {
    try {
      const stored = JSON.parse(fs.readFileSync(path.join(stateRoot(), "tools.json"), "utf8"))?.[name];
      if (typeof stored === "string" && stored && fs.statSync(stored).isFile()) return { exe: stored, shim: null };
    } catch {
    }
  }
  const win = process.platform === "win32";
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  const find = (fileName) => {
    for (const entry of dirs) {
      const dir = entry.replace(/^"(.*)"$/, "$1");
      if (!dir) continue;
      const file = path.resolve(dir, fileName);
      try {
        fs.accessSync(file, win ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch {
      }
    }
    return null;
  };
  const exe = find(win ? `${name}.exe` : name);
  if (exe) return { exe, shim: null };
  const shim = win ? find(`${name}.cmd`) : null;
  return { exe: null, shim };
}
function cmdArgv(exe, args) {
  if (process.platform !== "win32" || !exe.toLowerCase().endsWith(".cmd")) return [exe, ...args];
  if ([exe, ...args].some((part) => /["%]/.test(part))) return null;
  const command = `""${exe}" ${args.map((arg) => `"${arg}"`).join(" ")}"`;
  return [process.env.ComSpec || "cmd.exe", "/d", "/s", "/c", command];
}

export {
  findExecutable,
  cmdArgv
};
//# sourceMappingURL=chunk-E4ME4FE5.mjs.map
