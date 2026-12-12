import "../chunks/chunk-JLRO7XXL.mjs";
import {
  hookError
} from "../chunks/chunk-XFH2R724.mjs";
import {
  LOCK_STALE_MS,
  docsPaths,
  projectRoot,
  stateRoot
} from "../chunks/chunk-5OSVYZTX.mjs";

// plugins/agent-pm-kit/hooks/docs-snap.mjs
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
var BUDGET_MS = 3e4;
var git = (dir, args, deadline) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26, timeout: Math.max(1, deadline - Date.now()) });
var failed = (r) => Boolean(r.error) || r.status !== 0;
function fail(r, step, dir, payload) {
  const stderr = String(r.stderr ?? "").trim();
  if (/\.lock'/.test(stderr)) {
    for (const [, lock] of stderr.matchAll(/'([^']*\.lock)'/g)) staleLock(resolve(dir, lock), payload);
    return;
  }
  hookError("docs-snap", new Error(`${step}: ${r.error?.message ?? (stderr || `exit ${r.status}`)}`));
}
function staleLock(lock, payload) {
  let ageMs;
  try {
    ageMs = Date.now() - statSync(lock).mtimeMs;
  } catch {
    return;
  }
  if (ageMs <= LOCK_STALE_MS) return;
  const sid = /^[0-9a-f-]{36}$/.test(payload.session_id ?? "") ? payload.session_id : "unknown";
  const marker = join(stateRoot(), "cache", "docs-snap-lock", `${sid}.${createHash("sha1").update(lock).digest("hex").slice(0, 12)}`);
  if (existsSync(marker)) return;
  hookError("docs-snap", new Error(`stale ${basename(lock)} at ${lock} (${Math.floor(ageMs / 6e4)} min old): docs/.agent is not committed until it is removed; the hook never removes it`));
  try {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, "");
  } catch {
  }
}
function snap(payload) {
  const root = projectRoot(payload.cwd || process.cwd());
  if (!root) return;
  const dir = docsPaths(root).privateDir;
  if (!existsSync(join(dir, ".git"))) return;
  const lock = join(dir, ".git", "index.lock");
  if (existsSync(lock)) return staleLock(lock, payload);
  const deadline = Date.now() + BUDGET_MS;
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
try {
  snap(JSON.parse(readFileSync(0, "utf8") || "{}"));
} catch (e) {
  hookError("docs-snap", e);
}
//# sourceMappingURL=docs-snap.mjs.map
