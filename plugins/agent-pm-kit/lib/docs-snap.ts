// SPDX-License-Identifier: MIT
// Stop, PreCompact: commits the private corpus docs/.agent (its own local repo, no remote) when `status --porcelain` is non-empty.
// Subject "docs(snap): <session id> <changed first-level names>", no trailer.
// No repo (a clone, an unmigrated project) = no-op, no output.
// A lock file git names (index.lock, refs/heads/<branch>.lock, ...): younger than LOCK_STALE_MS = a commit in flight: silent exit, the next Stop retries.
// Older = stale: one hookError row per session and lock, naming the path; the lock is never removed.
// Any other failure: one hookError row; the turn is never blocked.
// One BUDGET_MS deadline over all git calls; the hooks.json timeout (35 s) stays above it.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { hookError } from "./hook-errors.ts";
import { LOCK_STALE_MS, docsPaths, projectRoot, stateRoot } from "./paths.ts";
import type { ClaudeHookInput } from "./sticky.ts";
import type { PlatformName } from "./platform/types.ts";

const BUDGET_MS = 30_000;

const git = (dir: string, args: string[], deadline: number): SpawnSyncReturns<string> =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26, timeout: Math.max(1, deadline - Date.now()) });
const failed = (r: SpawnSyncReturns<string>): boolean => Boolean(r.error) || r.status !== 0;

// git quotes each lock it refuses on ("...'<path>.lock': File exists."). Matches the quotes, not the English words.
// A held lock is a commit in flight: silent. A stale one: staleLock. Any other refusal: one hookError row.
function fail(r: SpawnSyncReturns<string>, step: string, dir: string, payload: ClaudeHookInput): void {
  const stderr = String(r.stderr ?? "").trim();
  if (/\.lock'/.test(stderr)) {
    for (const [, lock] of stderr.matchAll(/'([^']*\.lock)'/g)) staleLock(resolve(dir, lock!), payload); // relative names: from the repo dir
    return;
  }
  hookError("docs-snap", new Error(`${step}: ${r.error?.message ?? (stderr || `exit ${r.status}`)}`));
}

// A stale lock blocks every snapshot until a person removes it, and says nothing. One row per session and lock: the marker stops the next Stop from repeating it.
// The hook never removes the lock: its holder may be alive, and removing it lets a second writer into the index or a ref.
function staleLock(lock: string, payload: ClaudeHookInput): void {
  let ageMs: number;
  try { ageMs = Date.now() - statSync(lock).mtimeMs; } catch { return; } // gone since git named it or the existsSync
  if (ageMs <= LOCK_STALE_MS) return;
  const sid = /^[0-9a-f-]{36}$/.test(payload.session_id ?? "") ? payload.session_id : "unknown";
  const marker = join(stateRoot(), "cache", "docs-snap-lock", `${sid}.${createHash("sha1").update(lock).digest("hex").slice(0, 12)}`);
  if (existsSync(marker)) return;
  hookError("docs-snap", new Error(`stale ${basename(lock)} at ${lock} (${Math.floor(ageMs / 60_000)} min old): docs/.agent is not committed until it is removed; the hook never removes it`));
  try { mkdirSync(dirname(marker), { recursive: true }); writeFileSync(marker, ""); } catch { } // unwritable: the row repeats on the next Stop
}

function snap(payload: ClaudeHookInput): void {
  const root = projectRoot(payload.cwd || process.cwd());
  if (!root) return;
  const dir = docsPaths(root).privateDir;
  if (!existsSync(join(dir, ".git"))) return;
  const lock = join(dir, ".git", "index.lock");
  if (existsSync(lock)) return staleLock(lock, payload);
  const deadline = Date.now() + BUDGET_MS;
  // --no-renames: one path per entry ("XY path"), so the names come from this snapshot and no second git call is needed
  const st = git(dir, ["--no-optional-locks", "status", "--porcelain", "-z", "--no-renames"], deadline);
  if (failed(st)) return fail(st, "status", dir, payload);
  const names = st.stdout.split("\0").filter(Boolean).map((e) => e.slice(3).split("/")[0]);
  if (!names.length) return;
  const add = git(dir, ["add", "-A"], deadline);
  if (failed(add)) return fail(add, "add", dir, payload);
  const subject = `docs(snap): ${payload.session_id || "unknown-session"} ${[...new Set(names)].sort().join(", ")}`;
  const commit = git(dir, ["commit", "-q", "-m", subject], deadline);
  if (failed(commit)) fail(commit, "commit", dir, payload);
}

export function main(_platform: PlatformName): void {
  try {
    snap(JSON.parse(readFileSync(0, "utf8") || "{}") as ClaudeHookInput);
  } catch (e) {
    hookError("docs-snap", e); // malformed payload or unexpected throw: logged, the turn is never blocked
  }
}
