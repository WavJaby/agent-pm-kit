// Shared by the repo's own command-line tools (version_check, release_branch, ci_local): start check, git, version order, usage errors.
// Node built-ins only: workflows run these tools before, or without, any package install.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** True when node started this module's file, false when a test imports it. Both sides through realpath .native: on Windows a differently cased path is the same file, and a miss would skip a release gate with exit 0. */
export function isMain(moduleUrl: string): boolean {
  const started = process.argv[1];
  return started !== undefined && fs.realpathSync.native(started) === fs.realpathSync.native(fileURLToPath(moduleUrl));
}

/** One git call, any exit status; throws only when git cannot run. maxBuffer: node's 1 MB default would cut a long diff. */
export function runGit(repo: string, args: readonly string[], env?: Record<string, string>): SpawnSyncReturns<string> {
  const r = spawnSync("git", args, { cwd: repo, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
  if (r.error) throw r.error;
  return r;
}

/** Numeric order of version parts; a prefix sorts first. */
export function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

export function usageError(usage: string, message: string): number {
  process.stderr.write(`${usage}\nerror: ${message}\n`);
  return 2;
}
