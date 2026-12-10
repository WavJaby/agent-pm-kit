// SPDX-License-Identifier: MIT
// Background start that outlives the caller, never shows a console window, and logs a failed run: nobody reads its stdio.
// Windows: `detached` = DETACHED_PROCESS (no console) -> a console grandchild (uv's python) allocates a NEW console, which Windows Terminal delegation shows (SW_HIDE ignored).
// Non-detached + windowsHide = CREATE_NO_WINDOW: a hidden console the whole subtree inherits, but libuv puts it in a kill-on-close job -> dies with the caller.
// So: a detached node launcher (this file as main) spawns the command non-detached + windowsHide and waits for it. Do not drop the launcher for a direct detached spawn.
// The launcher is also the one place that sees the exit code, so every platform goes through it: non-zero or no start -> one hook-errors.log row with the last output line.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hookError } from "./hook-errors.mjs";

const TAIL = 2000; // chars of output kept for the last line; hookError cuts its message anyway

/** Starts argv in the background, survives the caller; returns at once. */
export function startDetached(cmd, args) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), cmd, ...args], { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", (e) => hookError("detach", e));
  child.unref();
}

function launch(cmd, args) {
  const name = path.basename(args.find((a) => a.endsWith(".py")) ?? cmd);
  const tail = { stdout: "", stderr: "" }; // apart: a child's buffered stdout arrives after its stderr
  let done = false;
  const finish = (code, failure) => {
    if (done) return; // a spawn error is followed by `close`: one row per run
    done = true;
    if (failure) hookError("detach", new Error(`${name} ${failure}`));
    process.exitCode = code;
  };
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  for (const s of Object.keys(tail)) child[s]?.on("data", (c) => (tail[s] = (tail[s] + c).slice(-TAIL)));
  child.on("error", (e) => finish(1, `did not start: ${e.code ?? e.message}`));
  child.on("close", (code, signal) => finish(code ?? 1, code === 0 ? "" : `exit ${code ?? signal}: ${(tail.stderr.trim() || tail.stdout.trim()).split(/\r?\n/).pop()}`));
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) launch(process.argv[2], process.argv.slice(3));
