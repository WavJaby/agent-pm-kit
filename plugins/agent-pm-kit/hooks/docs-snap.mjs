#!/usr/bin/env node
import {
  DOCS_TABLE,
  LOCK_STALE_MS,
  findRoot,
  hookError,
  projectRoot,
  projectStateRoot,
  stateRoot
} from "../chunks/chunk-JUWPWXLU.mjs";
import {
  RULE_REPOS,
  privateRepos
} from "../chunks/chunk-BL2SAKB4.mjs";
import {
  generate
} from "../chunks/chunk-KAGPQ25E.mjs";
import "../chunks/chunk-IBXOHYV3.mjs";
import "../chunks/chunk-HEQ7RCYR.mjs";
import "../chunks/chunk-UVTIYA2T.mjs";
import "../chunks/chunk-74EZTOT7.mjs";
import "../chunks/chunk-7GRMYZ55.mjs";
import {
  platformOf,
  readHookEvent
} from "../chunks/chunk-I4GEWSOI.mjs";

// plugins/agent-pm-kit/lib/docs-snap.ts
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
var BUDGET_MS = 3e4;
var CORPUS = `docs/${DOCS_TABLE.PRIVATE}`;
var [AGENTS, CLAUDE] = RULE_REPOS;
var REPO_ORDER = [CORPUS, AGENTS, CLAUDE];
var git = (dir, args, deadline) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26, timeout: Math.max(1, deadline - Date.now()) });
var failed = (r) => Boolean(r.error) || r.status !== 0;
function fail(r, step, dir, ev) {
  const stderr = String(r.stderr ?? "").trim();
  if (/\.lock'/.test(stderr)) {
    for (const [, lock] of stderr.matchAll(/'([^']*\.lock)'/g)) staleLock(resolve(dir, lock), ev);
    return;
  }
  hookError("docs-snap", new Error(`${step}: ${r.error?.message ?? (stderr || `exit ${r.status}`)}`));
}
function staleLock(lock, ev) {
  let ageMs;
  try {
    ageMs = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return;
  }
  if (ageMs <= LOCK_STALE_MS) return;
  const sid = /^[0-9a-f-]{36}$/.test(ev.sessionId ?? "") ? ev.sessionId : "unknown";
  const marker = join(stateRoot(), "cache", "docs-snap-lock", `${sid}.${createHash("sha1").update(lock).digest("hex").slice(0, 12)}`);
  if (existsSync(marker)) return;
  hookError("docs-snap", new Error(`stale ${basename(lock)} at ${lock} (${Math.floor(ageMs / 6e4)} min old): docs/.agent is not committed until it is removed; the hook never removes it`));
  try {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, "");
  } catch {
  }
}
function snapRepos(main2, deadline) {
  const present = REPO_ORDER.filter((p) => existsSync(join(main2, p, ".git")));
  if (present.every((p) => p === CORPUS)) return present;
  if (findRoot(main2, [DOCS_TABLE.ROOT_MARKERS[1]]) === null) {
    return present.filter((p) => {
      if (p === CORPUS) return true;
      const dir = join(main2, p);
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
    const listed = privateRepos(main2);
    return present.filter((p) => p === CORPUS || listed.includes(p));
  } catch (e) {
    hookError("docs-snap", e);
    return present.filter((p) => p === CORPUS);
  }
}
function snapRepo(dir, ev, deadline) {
  const lock = join(dir, ".git", "index.lock");
  if (existsSync(lock)) {
    staleLock(lock, ev);
    return false;
  }
  const st = git(dir, ["--no-optional-locks", "status", "--porcelain", "-z", "--no-renames"], deadline);
  if (failed(st)) {
    fail(st, "status", dir, ev);
    return false;
  }
  const names = st.stdout.split("\0").filter(Boolean).map((e) => e.slice(3).split("/")[0]);
  if (!names.length) return false;
  const add = git(dir, ["add", "-A"], deadline);
  if (failed(add)) {
    fail(add, "add", dir, ev);
    return false;
  }
  const subject = `docs(snap): ${ev.sessionId || "unknown-session"} ${[...new Set(names)].sort().join(", ")}`;
  const commit = git(dir, ["commit", "-q", "-m", subject], deadline);
  if (failed(commit)) {
    fail(commit, "commit", dir, ev);
    return false;
  }
  return true;
}
function regenerateRules(main2) {
  try {
    for (const p of generate(main2).problems) hookError("docs-snap", new Error(`project rules: ${p}`));
  } catch (e) {
    hookError("docs-snap", e);
  }
}
function snap(ev) {
  const root = projectRoot(ev.cwd || process.cwd());
  if (!root) return;
  const main2 = projectStateRoot(root);
  const deadline = Date.now() + BUDGET_MS;
  const repos = snapRepos(main2, deadline);
  for (const p of repos) {
    if (Date.now() >= deadline) {
      hookError("docs-snap", new Error(`budget ${BUDGET_MS} ms spent: ${p} and later repos not snapped this turn`));
      return;
    }
    const committed = snapRepo(join(main2, p), ev, deadline);
    if (committed && p === AGENTS && repos.includes(CLAUDE)) regenerateRules(main2);
  }
}
function main(platform) {
  try {
    snap(readHookEvent(platform));
  } catch (e) {
    hookError("docs-snap", e);
  }
}

// plugins/agent-pm-kit/hooks/docs-snap.mjs
main(platformOf(process.argv));
//# sourceMappingURL=docs-snap.mjs.map
