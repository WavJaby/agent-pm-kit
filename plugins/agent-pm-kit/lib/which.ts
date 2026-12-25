// SPDX-License-Identifier: MIT
import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "./paths.ts";

/** Resolves an executable on PATH (and optionally <state>/tools.json first); on Windows returns shim when only <name>.cmd exists. */
export function findExecutable(name: string, { toolsJson = false } = {}): { exe: string | null; shim: string | null } {
  if (toolsJson) {
    try {
      const stored = (JSON.parse(fs.readFileSync(path.join(stateRoot(), "tools.json"), "utf8")) as Record<string, unknown>)?.[name];
      if (typeof stored === "string" && stored && fs.statSync(stored).isFile()) return { exe: stored, shim: null };
    } catch {
      /* missing, malformed or stale: fall back to PATH */
    }
  }
  const win = process.platform === "win32";
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  const find = (fileName: string): string | null => {
    for (const entry of dirs) {
      const dir = entry.replace(/^"(.*)"$/, "$1");
      if (!dir) continue;
      const file = path.resolve(dir, fileName);
      try {
        fs.accessSync(file, win ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch {
        /* next PATH entry */
      }
    }
    return null;
  };
  const exe = find(win ? `${name}.exe` : name);
  if (exe) return { exe, shim: null };
  const shim = win ? find(`${name}.cmd`) : null;
  return { exe: null, shim };
}

/** argv that runs exe with args: a Windows .cmd shim through cmd.exe (spawn it with windowsVerbatimArguments); null when a part cannot be quoted for it. */
export function cmdArgv(exe: string, args: string[]): string[] | null {
  if (process.platform !== "win32" || !exe.toLowerCase().endsWith(".cmd")) return [exe, ...args];
  if ([exe, ...args].some((part) => /["%]/.test(part))) return null;
  const command = `""${exe}" ${args.map((arg) => `"${arg}"`).join(" ")}"`;
  return [process.env.ComSpec || "cmd.exe", "/d", "/s", "/c", command];
}
