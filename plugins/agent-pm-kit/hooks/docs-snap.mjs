// SPDX-License-Identifier: MIT
// Stop, PreCompact: commits the private corpus docs/.agent (its own local repo, no remote) when `status --porcelain` is non-empty.
// Subject "docs(snap): <session id> <changed first-level names>", no trailer.
// No repo (a clone, an unmigrated project) = no-op, no output. index.lock held, or git refuses add/commit on a lock file: silent exit, the next Stop retries.
// Any other failure: one hookError row; the turn is never blocked.
// One BUDGET_MS deadline over all git calls; the hooks.json timeout (35 s) stays above it.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hookError } from "../lib/hook-errors.mjs";
import { docsPaths, projectRoot } from "../lib/paths.mjs";

const BUDGET_MS = 30_000;

const git = (dir, args, deadline) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26, timeout: Math.max(1, deadline - Date.now()) });
const failed = (r) => Boolean(r.error) || r.status !== 0;

// git quotes the lock path in its refusal ("...index.lock': File exists."): a held lock is expected, not an error. Matches the quotes, not the English words.
function fail(r, step) {
  const stderr = String(r.stderr ?? "").trim();
  if (/\.lock'/.test(stderr)) return;
  hookError("docs-snap", new Error(`${step}: ${r.error?.message ?? (stderr || `exit ${r.status}`)}`));
}

function snap(payload) {
  const root = projectRoot(payload.cwd || process.cwd());
  if (!root) return;
  const dir = docsPaths(root).privateDir;
  if (!existsSync(join(dir, ".git"))) return;
  if (existsSync(join(dir, ".git", "index.lock"))) return;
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
