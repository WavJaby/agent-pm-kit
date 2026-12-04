// SPDX-License-Identifier: MIT
// Background start that outlives the caller and never shows a console window.
// Windows: `detached` = DETACHED_PROCESS (no console) -> a console grandchild (uv's python) allocates a NEW console, which Windows Terminal delegation shows (SW_HIDE ignored).
// Non-detached + windowsHide = CREATE_NO_WINDOW: a hidden console the whole subtree inherits, but libuv puts it in a kill-on-close job -> dies with the caller.
// So: a detached node launcher (this file as main) spawns the command non-detached + windowsHide and waits for it. Do not drop the launcher for a direct detached spawn.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Starts argv in the background, no stdio, survives the caller; returns at once. Spawn failure (e.g. no uv) is ignored. */
export function startDetached(cmd, args) {
  const [c, a] = process.platform === "win32" ? [process.execPath, [fileURLToPath(import.meta.url), cmd, ...args]] : [cmd, args];
  const child = spawn(c, a, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => { });
  child.unref();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, ...args] = process.argv.slice(2);
  const child = spawn(cmd, args, { stdio: "ignore", windowsHide: true });
  child.on("error", () => process.exit(1));
  child.on("exit", (code) => process.exit(code ?? 1));
}
