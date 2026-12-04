// SPDX-License-Identifier: MIT
// docs-snap (Stop, PreCompact): a changed private corpus is committed once per turn; no-op without docs/.agent/.git; silent on a fresh lock and on a lock refusal; a stale lock is one hook-errors row per session; any other commit failure is logged.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { SID, hook, rows, stopPayload, withHome } from "./harness.mjs";

const DOCS_SNAP = hook("docs-snap.mjs");
// Temp HOME and XDG home: no global config; GIT_CONFIG_NOSYSTEM: no system config; identity from env (no config spawns: each process costs seconds on slow hosts).
const gitEnv = (home) => ({
  ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
});
const snapRun = (run, home, input) => run(DOCS_SNAP, [], { input, extraEnv: gitEnv(home) });
const pre = (home, cwd) => ({ session_id: SID, transcript_path: path.join(home, "t.jsonl"), cwd, hook_event_name: "PreCompact", trigger: "auto" });

// Product root: a bare .git marker (projectRoot checks existence only). docs/.agent is its own repo with one baseline commit.
function corpus(home, write, { repo = true } = {}) {
  const env = gitEnv(home);
  const git = (dir, ...args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const proj = path.join(home, "proj");
  const priv = path.join(proj, "docs", ".agent");
  write("proj/.git/HEAD", "ref: refs/heads/main\n");
  write("proj/docs/.agent/plan/a.md", "plan v1\n");
  write("proj/docs/.agent/HANDOFF.md", "## Now\n");
  if (repo) {
    git(priv, "init", "-q");
    git(priv, "add", "-A");
    git(priv, "commit", "-q", "-m", "baseline");
  }
  return { proj, priv, git: (...args) => git(priv, ...args) };
}

test("Stop with a changed doc and a new dir: one commit; subject = session id + changed first-level names; no trailer; no output", () => withHome(({ home, write, run }) => {
  const { proj, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  write("proj/docs/.agent/memory/m.md", "new\n");
  const r = snapRun(run, home, stopPayload(home, { cwd: proj }));
  assert.deepEqual([r.rc, r.out, r.err], [0, "", ""]);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  assert.equal(git("log", "-1", "--format=%B"), `docs(snap): ${SID} memory, plan`); // %B shows any trailer too
  assert.equal(git("status", "--porcelain"), "");
}));

test("Stop again with nothing changed: no commit, no output", () => withHome(({ home, write, run }) => {
  const { proj, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  const input = stopPayload(home, { cwd: proj });
  assert.equal(snapRun(run, home, input).rc, 0);
  const again = snapRun(run, home, input);
  assert.deepEqual([again.rc, again.out, again.err], [0, "", ""]);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
}));

test("PreCompact: the same commit as Stop; a changed root-level file is named by its file name", () => withHome(({ home, write, run }) => {
  const { proj, git } = corpus(home, write);
  write("proj/docs/.agent/HANDOFF.md", "## Now\nstep 2\n");
  const r = snapRun(run, home, pre(home, proj));
  assert.deepEqual([r.rc, r.out, r.err], [0, "", ""]);
  assert.equal(git("log", "-1", "--format=%B"), `docs(snap): ${SID} HANDOFF.md`);
  assert.equal(git("status", "--porcelain"), "");
}));

test("payload without session_id: the subject says unknown-session", () => withHome(({ home, write, run }) => {
  const { proj, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  const input = stopPayload(home, { cwd: proj });
  delete input.session_id;
  assert.equal(snapRun(run, home, input).rc, 0);
  assert.equal(git("log", "-1", "--format=%B"), "docs(snap): unknown-session plan");
}));

test("index.lock held: exit 0, silent, no commit, file still dirty; the next Stop after the lock is gone commits it", () => withHome(({ home, write, run }) => {
  const { proj, priv, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  const lock = path.join(priv, ".git", "index.lock");
  fs.writeFileSync(lock, "");
  const input = stopPayload(home, { cwd: proj });
  const held = snapRun(run, home, input);
  assert.deepEqual([held.rc, held.out, held.err], [0, "", ""]);
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.match(git("status", "--porcelain"), /plan\/a\.md$/);
  fs.rmSync(lock);
  const next = snapRun(run, home, input);
  assert.deepEqual([next.rc, next.out, next.err], [0, "", ""]);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  assert.equal(git("status", "--porcelain"), "");
}));

test("git refuses the commit on a ref lock: exit 0, silent, no commit, changes staged; the next Stop commits them", () => withHome(({ home, write, run, state }) => {
  const { proj, priv, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  const lock = path.join(priv, ".git", `${git("symbolic-ref", "HEAD")}.lock`); // refs/heads/<branch>.lock
  fs.writeFileSync(lock, "");
  const input = stopPayload(home, { cwd: proj });
  const refused = snapRun(run, home, input);
  assert.deepEqual([refused.rc, refused.out, refused.err], [0, "", ""]);
  assert.equal(fs.existsSync(path.join(state, "hook-errors.log")), false, "a held lock writes no row");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.match(git("status", "--porcelain"), /plan\/a\.md$/);
  fs.rmSync(lock);
  const next = snapRun(run, home, input);
  assert.deepEqual([next.rc, next.out, next.err], [0, "", ""]);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  assert.equal(git("status", "--porcelain"), "");
}));

test("no docs/.agent/.git (a clone, an unmigrated project) and no project root: exit 0, no output, no repo created", () => withHome(({ home, write, run }) => {
  const { proj, priv } = corpus(home, write, { repo: false });
  const r = snapRun(run, home, stopPayload(home, { cwd: proj }));
  assert.deepEqual([r.rc, r.out, r.err], [0, "", ""]);
  assert.equal(fs.existsSync(path.join(priv, ".git")), false);
  const outside = snapRun(run, home, stopPayload(home, { cwd: home }));
  assert.deepEqual([outside.rc, outside.out, outside.err], [0, "", ""]);
}));

// Fails before the fix: projectRoot stopped at packages/app (its pyproject.toml), where docs/.agent does not exist -- no commit, no row.
test("monorepo: cwd in a package below the repo root: the corpus at the repo root is committed", () => withHome(({ home, write, run }) => {
  const { proj, git } = corpus(home, write);
  write("proj/packages/app/pyproject.toml", "[project]\nname = \"app\"\n");
  fs.mkdirSync(path.join(proj, "packages", "app", "src"), { recursive: true });
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  const r = snapRun(run, home, stopPayload(home, { cwd: path.join(proj, "packages", "app", "src") }));
  assert.deepEqual([r.rc, r.out, r.err], [0, "", ""]);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  assert.equal(git("log", "-1", "--format=%B"), `docs(snap): ${SID} plan`);
  assert.equal(git("status", "--porcelain"), "");
}));

const OTHER_SID = SID.replace(/^0/, "1"); // another session, same shape: built at run time, lint_public allows only its exact synthetic UUIDs
test("index.lock stale: one hook-errors row per session and lock, naming the path; the lock stays; another session gets its own row", () => withHome(({ home, write, run, state }) => {
  const { proj, priv, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  const lock = path.join(priv, ".git", "index.lock");
  fs.writeFileSync(lock, "");
  const old = new Date(Date.now() - 10 * 60_000); // past LOCK_STALE_MS
  fs.utimesSync(lock, old, old);
  const log = path.join(state, "hook-errors.log");
  const input = stopPayload(home, { cwd: proj });
  const first = snapRun(run, home, input);
  assert.deepEqual([first.rc, first.out], [0, ""]);
  const logged = rows(log);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].hook, "docs-snap");
  assert.match(logged[0].msg, /^stale index\.lock at /);
  assert.ok(logged[0].msg.includes(lock), logged[0].msg);
  snapRun(run, home, input);
  assert.equal(rows(log).length, 1, "same session, next Stop: no repeat");
  snapRun(run, home, { ...input, session_id: OTHER_SID });
  assert.equal(rows(log).length, 2, "another session reports it once");
  assert.ok(fs.existsSync(lock), "the hook never removes the lock");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.match(git("status", "--porcelain"), /plan\/a\.md$/);
}));

test("ref lock git names, stale: one hook-errors row per session naming the path; the lock stays; nothing committed; another session gets its own row", () => withHome(({ home, write, run, state }) => {
  const { proj, priv, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  const lock = path.join(priv, ".git", `${git("symbolic-ref", "HEAD")}.lock`); // refs/heads/<branch>.lock
  fs.writeFileSync(lock, "");
  const old = new Date(Date.now() - 10 * 60_000); // past LOCK_STALE_MS
  fs.utimesSync(lock, old, old);
  const log = path.join(state, "hook-errors.log");
  const input = stopPayload(home, { cwd: proj });
  const first = snapRun(run, home, input);
  assert.deepEqual([first.rc, first.out], [0, ""]);
  const logged = rows(log);
  assert.equal(logged.length, 1);
  assert.equal(logged[0].hook, "docs-snap");
  assert.match(logged[0].msg, /^stale \S+\.lock at /);
  assert.ok(logged[0].msg.includes(lock), logged[0].msg);
  snapRun(run, home, input);
  assert.equal(rows(log).length, 1, "same session, next Stop: no repeat");
  snapRun(run, home, { ...input, session_id: OTHER_SID });
  assert.equal(rows(log).length, 2, "another session reports it once");
  assert.ok(fs.existsSync(lock), "the hook never removes the lock");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.match(git("status", "--porcelain"), /plan\/a\.md$/);
}));

test("a commit that fails for another reason is not silent: exit 0, a stderr note and one hook-errors.log row; nothing committed, changes staged", () => withHome(({ home, write, run, state }) => {
  const { proj, git } = corpus(home, write);
  write("proj/docs/.agent/plan/a.md", "plan v2\n");
  git("config", "commit.gpgsign", "true");
  git("config", "gpg.program", path.join(home, "no-such-gpg")); // signing cannot start: the commit fails, no lock involved
  const r = snapRun(run, home, stopPayload(home, { cwd: proj }));
  assert.equal(r.rc, 0, r.err);
  assert.equal(r.out, "");
  assert.match(r.err, /^docs-snap hook: commit: .*\(ignored; logged to /);
  assert.ok(r.err.includes(path.join(state, "hook-errors.log")), r.err); // the state root is the temp home's, never the real one
  const rows = fs.readFileSync(path.join(state, "hook-errors.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hook, "docs-snap");
  assert.match(rows[0].msg, /^commit: /);
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
}));
