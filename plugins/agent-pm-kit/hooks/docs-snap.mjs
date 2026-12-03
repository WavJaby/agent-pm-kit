// SPDX-License-Identifier: MIT
// Stop, PreCompact: commits the private corpus docs/.agent (its own local repo, no remote) when `status --porcelain` is non-empty.
// Subject "docs(snap): <session id> <changed first-level names>", no trailer.
// No repo (a clone, an unmigrated project) = no-op, no output. git refuses add/commit on a lock file: silent exit, the next Stop retries.
// index.lock younger than LOCK_STALE_MS (a commit in flight): silent exit. Older: one hookError row per session and lock; the lock is never removed.
// Any other failure: one hookError row; the turn is never blocked.
// One BUDGET_MS deadline over all git calls; the hooks.json timeout (35 s) stays above it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hookError } from "../lib/hook-errors.mjs";
import { docsPaths, projectRoot, stateRoot } from "../lib/paths.mjs";

const BUDGET_MS = 30_000;
// = lib/migrations.mjs LOCK_STALE_MS: a lock this old outlived its holder.
const LOCK_STALE_MS = 60_000;

const git = (dir, args, deadline) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26, timeout: Math.max(1, deadline - Date.now()) });
const failed = (r) => Boolean(r.error) || r.status !== 0;

// git quotes the lock path in its refusal ("...index.lock': File exists."): a held lock is expected, not an error. Matches the quotes, not the English words.
function fail(r, step) {
  const stderr = String(r.stderr ?? "").trim();
  if (/\.lock'/.test(stderr)) return;
  hookError("docs-snap", new Error(`${step}: ${r.error?.message ?? (stderr || `exit ${r.status}`)}`));
}

// A stale lock blocks every snapshot until a person removes it, and says nothing. One row per session and lock: the marker stops the next Stop from repeating it.
// The hook never removes the lock: its holder may be alive, and removing its lock lets a second writer into the index.
function staleLock(lock, payload) {
  let ageMs;
  try { ageMs = Date.now() - statSync(lock).mtimeMs; } catch { return; } // gone since the existsSync
  if (ageMs <= LOCK_STALE_MS) return;
  const sid = /^[0-9a-f-]{36}$/.test(payload.session_id ?? "") ? payload.session_id : "unknown";
  const marker = join(stateRoot(), "cache", "docs-snap-lock", `${sid}.${createHash("sha1").update(lock).digest("hex").slice(0, 12)}`);
  if (existsSync(marker)) return;
  hookError("docs-snap", new Error(`stale index.lock at ${lock} (${Math.floor(ageMs / 60_000)} min old): docs/.agent is not committed until it is removed; the hook never removes it`));
  try { mkdirSync(dirname(marker), { recursive: true }); writeFileSync(marker, ""); } catch { } // unwritable: the row repeats on the next Stop
}

function snap(payload) {
  const root = projectRoot(payload.cwd || process.cwd());
  if (!root) return;
  const dir = docsPaths(root).privateDir;
  if (!existsSync(join(dir, ".git"))) return;
  const lock = join(dir, ".git", "index.lock");
  if (existsSync(lock)) return staleLock(lock, payload);
  const deadline = Date.now() + BUDGET_MS;
  // --no-renames: one path per entry ("XY path"), so the names come from this snapshot and no second git call is needed
  const st = git(dir, ["--no-optional-locks", "status", "--porcelain", "-z", "--no-renames"], deadline);
  if (failed(st)) return fail(st, "status");
  const names = st.stdout.split("\0").filter(Boolean).map((e) => e.slice(3).split("/")[0]);
  if (!names.length) return;
  const add = git(dir, ["add", "-A"], deadline);
  if (failed(add)) return fail(add, "add");
  const subject = `docs(snap): ${payload.session_id || "unknown-session"} ${[...new Set(names)].sort().join(", ")}`;
  const commit = git(dir, ["commit", "-q", "-m", subject], deadline);
  if (failed(commit)) fail(commit, "commit");
}

try {
  snap(JSON.parse(readFileSync(0, "utf8") || "{}"));
} catch (e) {
  hookError("docs-snap", e); // malformed payload or unexpected throw: logged, the turn is never blocked
}
