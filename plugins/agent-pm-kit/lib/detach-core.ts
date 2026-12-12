// SPDX-License-Identifier: MIT
// Background start that outlives the caller, never shows a console window, and logs a failed run: nobody reads its stdio.
// Windows: `detached` = DETACHED_PROCESS (no console) -> a console grandchild (uv's python) allocates a NEW console, which Windows Terminal delegation shows (SW_HIDE ignored).
// Non-detached + windowsHide = CREATE_NO_WINDOW: a hidden console the whole subtree inherits, but libuv puts it in a kill-on-close job -> dies with the caller.
// So: a detached node launcher (lib/detach.mjs, the entry, as main) spawns the command non-detached + windowsHide and waits for it. Do not drop the launcher for a direct detached spawn.
// The launcher is also the one place that sees the exit code, so every platform goes through it: non-zero or no start -> one hook-errors.log row with the last output line.
import { spawn } from "node:child_process";
import path from "node:path";
import { hookError } from "./hook-errors.ts";
import { pluginRoot } from "./plugin-root.ts";

const TAIL = 2000; // chars of output kept for the last line; hookError cuts its message anyway
type OutputStream = "stdout" | "stderr";

/** Starts argv in the background, survives the caller; returns the detached launcher.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{root?: string, cwd?: string}} [options]
 */
export function startDetached(cmd: string, args: string[], { root = pluginRoot(import.meta.url), cwd }: { root?: string; cwd?: string } = {}): ReturnType<typeof spawn> {
  // The launcher is the entry, not this module. A relative URL here broke in a bundle: this code sits in a chunk, so ./detach.mjs named chunks/detach.mjs.
  // The walk from a chunk's URL still reaches the plugin root (chunks/ lies under it); A2.2 passes the entry URL down instead.
  const entry = path.join(root, "lib", "detach.mjs");
  const child = spawn(process.execPath, [entry, cmd, ...args], { cwd, detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", (e) => hookError("detach", e));
  child.unref();
  return child;
}

function launch(cmd: string, args: string[]): void {
  const name = path.basename(args.find((a) => a.endsWith(".py")) ?? cmd);
  const tail: Record<OutputStream, string> = { stdout: "", stderr: "" }; // apart: a child's buffered stdout arrives after its stderr
  let done = false;
  const finish = (code: number, failure: string): void => {
    if (done) return; // a spawn error is followed by `close`: one row per run
    done = true;
    if (failure) hookError("detach", new Error(`${name} ${failure}`));
    process.exitCode = code;
  };
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  for (const s of Object.keys(tail) as OutputStream[]) child[s]?.on("data", (c) => (tail[s] = (tail[s] + c).slice(-TAIL)));
  child.on("error", (e) => finish(1, `did not start: ${(e as NodeJS.ErrnoException).code ?? e.message}`));
  child.on("close", (code, signal) => finish(code ?? 1, code === 0 ? "" : `exit ${code ?? signal}: ${(tail.stderr.trim() || tail.stdout.trim()).split(/\r?\n/).pop()}`));
}

/** Entry body (lib/detach.mjs): argv[2] = cmd, argv[3..] = its args; runs it and sets the exit code. */
export function main(): void {
  launch(process.argv[2] as string, process.argv.slice(3));
}
