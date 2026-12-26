// SPDX-License-Identifier: MIT
// Stop, PreCompact: commits each private repo of the main checkout when `status --porcelain` is non-empty: docs/.agent (the corpus), .agents, .claude.
// Repos: the corpus always (as before); .agents and .claude only when privateRepos lists them. An absent repo is skipped silently.
// Before an .agents commit whose status names skills/: refreshes marked SKILL.md files (lib/project-docs/inventory.ts, loaded lazily) so the updated listings go into the same commit.
// After an .agents commit: project_rules (S4) regenerates main's .claude outputs; the .claude pass that follows commits them in the same snap.
// Subject "docs(snap): <session id> <changed first-level names>", no trailer.
// No repo (a clone, an unmigrated project) = no-op, no output.
// A lock file git names (index.lock, refs/heads/<branch>.lock, ...): younger than LOCK_STALE_MS = a commit in flight: that repo is skipped silently, the others still run; the next Stop retries.
// Older = stale: one hookError row per session and lock, naming the path; the lock is never removed.
// Any other failure: one hookError row; the turn is never blocked.
// One BUDGET_MS deadline over all repos and git calls; the timeout in lib/hook-handlers.ts (35 s) stays above it.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { hookError } from "./hook-errors.ts";
import { generate } from "./project-rules.ts";
import { DOCS_TABLE, LOCK_STALE_MS, findRoot, projectRoot, projectStateRoot, stateRoot } from "./paths.ts";
import { callEvent } from "./platform/index.ts";
import type { HookCall, HookEvent } from "./platform/types.ts";
import { RULE_REPOS, privateRepos } from "./worktree-set.ts";

const BUDGET_MS = 30_000;
const CORPUS = `docs/${DOCS_TABLE.PRIVATE}`; // first: its commit does not depend on the rule repos
const [AGENTS, CLAUDE] = RULE_REPOS as [string, string]; // .agents before .claude: the S4 outputs written after an .agents commit are committed by the .claude pass
const REPO_ORDER = [CORPUS, AGENTS, CLAUDE];

const git = (dir: string, args: string[], deadline: number): SpawnSyncReturns<string> => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26, timeout: Math.max(1, deadline - Date.now()) });
const failed = (r: SpawnSyncReturns<string>): boolean => Boolean(r.error) || r.status !== 0;

// git quotes each lock it refuses on ("...'<path>.lock': File exists."). Matches the quotes, not the English words.
// A held lock is a commit in flight: silent. A stale one: staleLock. Any other refusal: one hookError row.
function fail(r: SpawnSyncReturns<string>, step: string, dir: string, ev: HookEvent): void {
  const stderr = String(r.stderr ?? "").trim();
  if (/\.lock'/.test(stderr)) {
    for (const [, lock] of stderr.matchAll(/'([^']*\.lock)'/g)) staleLock(resolve(dir, lock!), ev); // relative names: from the repo dir
    return;
  }
  hookError("docs-snap", new Error(`${step}: ${r.error?.message ?? (stderr || `exit ${r.status}`)}`));
}

// A stale lock blocks every snapshot until a person removes it, and says nothing. One row per session and lock: the marker stops the next Stop from repeating it.
// The hook never removes the lock: its holder may be alive, and removing it lets a second writer into the index or a ref.
function staleLock(lock: string, ev: HookEvent): void {
  let ageMs: number;
  try {
    ageMs = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return;
  } // gone since git named it or the existsSync
  if (ageMs <= LOCK_STALE_MS) return;
  const sid = /^[0-9a-f-]{36}$/.test(ev.sessionId ?? "") ? ev.sessionId : "unknown";
  const marker = join(stateRoot(), "cache", "docs-snap-lock", `${sid}.${createHash("sha1").update(lock).digest("hex").slice(0, 12)}`);
  if (existsSync(marker)) return;
  hookError("docs-snap", new Error(`stale ${basename(lock)} at ${lock} (${Math.floor(ageMs / 60_000)} min old): docs/.agent is not committed until it is removed; the hook never removes it`));
  try {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, "");
  } catch {} // unwritable: the row repeats on the next Stop
}

// The repos of the main checkout to snap, in REPO_ORDER. The corpus is taken as is (no listing: an unmigrated project pays nothing extra).
// .agents and .claude need privateRepos when main is in a git repo (ignored + own .git dir + no remote), or a disk check (.git dir + no remote) under a non-git host root. A failed listing: the corpus alone, one row.
function snapRepos(main: string, deadline: number): string[] {
  const present = REPO_ORDER.filter((p) => existsSync(join(main, p, ".git")));
  if (present.every((p) => p === CORPUS)) return present;
  if (findRoot(main, [DOCS_TABLE.ROOT_MARKERS[1]]) === null) {
    return present.filter((p) => {
      if (p === CORPUS) return true;
      const dir = join(main, p);
      try {
        if (!statSync(join(dir, ".git")).isDirectory()) return false;
      } catch {
        return false;
      }
      const r = git(dir, ["remote"], deadline);
      if (failed(r)) {
        hookError("docs-snap", new Error(`remote (${p}): ${r.error?.message ?? (String(r.stderr ?? "").trim() || `exit ${r.status}`)}`));
        return false;
      }
      return r.stdout.trim() === "";
    });
  }
  try {
    const listed = privateRepos(main);
    return present.filter((p) => p === CORPUS || listed.includes(p));
  } catch (e) {
    hookError("docs-snap", e);
    return present.filter((p) => p === CORPUS);
  }
}

// Refreshes marked .agents/skills/*/SKILL.md within the turn's BUDGET_MS deadline; loaded lazily so Stops without skill changes pay nothing.
async function refreshAgentSkills(main: string, deadline: number): Promise<boolean> {
  const left = deadline - Date.now();
  if (left <= 0) {
    hookError("docs-snap", new Error(`budget ${BUDGET_MS} ms spent: skill refresh skipped`));
    return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { refreshSkills } = await import("./project-docs/inventory.ts");
    const written = await Promise.race([
      refreshSkills(main),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`budget ${BUDGET_MS} ms spent: skill refresh timed out`)), left);
        timer.unref();
      }),
    ]);
    return written.length > 0;
  } catch (e) {
    hookError("docs-snap", e);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// -> true when this call committed. A held lock or a refusal returns false; the other repos of the turn still run.
async function snapRepo(main: string, p: string, ev: HookEvent, deadline: number): Promise<boolean> {
  const dir = join(main, p);
  const lock = join(dir, ".git", "index.lock");
  if (existsSync(lock)) {
    staleLock(lock, ev);
    return false;
  }
  // --no-renames: one path per entry ("XY path"), so the names come from this snapshot and no second git call is needed
  const st = git(dir, ["--no-optional-locks", "status", "--porcelain", "-z", "--no-renames"], deadline);
  if (failed(st)) {
    fail(st, "status", dir, ev);
    return false;
  }
  const names = st.stdout
    .split("\0")
    .filter(Boolean)
    .map((e) => e.slice(3).split("/")[0]);
  if (!names.length) return false;
  const refreshed = p === AGENTS && names.includes("skills") ? await refreshAgentSkills(main, deadline) : false;
  const add = git(dir, ["add", "-A"], deadline);
  if (failed(add)) {
    fail(add, "add", dir, ev);
    return false;
  }
  // A refresh can restore a hand-edited SKILL.md back to HEAD, leaving nothing staged.
  if (refreshed && git(dir, ["diff", "--cached", "--quiet"], deadline).status === 0) return false;
  const subject = `docs(snap): ${ev.sessionId || "unknown-session"} ${[...new Set(names)].sort().join(", ")}`;
  const commit = git(dir, ["commit", "-q", "-m", subject], deadline);
  if (failed(commit)) {
    fail(commit, "commit", dir, ev);
    return false;
  }
  return true;
}

// S4: writes main's .claude outputs from its .agents. Problems are rows: a generator note on stderr would reach the transcript of every turn.
function regenerateRules(main: string): void {
  try {
    for (const p of generate(main).problems) hookError("docs-snap", new Error(`project rules: ${p}`));
  } catch (e) {
    hookError("docs-snap", e);
  }
}

async function snap(ev: HookEvent): Promise<void> {
  const root = projectRoot(ev.cwd || process.cwd());
  if (!root) return;
  const main = projectStateRoot(root); // the main checkout: the ledger and the kit's repos are written there from any checkout
  const deadline = Date.now() + BUDGET_MS;
  const repos = snapRepos(main, deadline);
  for (const p of repos) {
    if (Date.now() >= deadline) {
      hookError("docs-snap", new Error(`budget ${BUDGET_MS} ms spent: ${p} and later repos not snapped this turn`));
      return;
    }
    const committed = await snapRepo(main, p, ev, deadline);
    if (committed && p === AGENTS && repos.includes(CLAUDE)) regenerateRules(main);
  }
}

export async function main(call: HookCall): Promise<string> {
  try {
    await snap(callEvent(call));
  } catch (e) {
    hookError("docs-snap", e); // malformed payload or unexpected throw: logged, the turn is never blocked
  }
  return "";
}
