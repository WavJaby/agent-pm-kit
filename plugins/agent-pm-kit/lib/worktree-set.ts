// SPDX-License-Identifier: MIT
// Worktree set = a code worktree (outer) + one worktree per private repo of the project, nested at the same relative path, all on the set's branch.
// Private repo = ignored dir of the main checkout with its own .git dir and no remote: derived on every call, never listed anywhere.
// The outer of a set made here stays `git worktree lock`ed for its whole life: removing an outer first destroys uncommitted member edits silently,
// and only this module unlocks it. A set another tool made (T3) is taken as is by commit, land and remove (no lock to release); only create is for ours.
// CLI: tools/worktree_set.mjs. Claude native worktrees: hooks/worktree.mjs (hookMain).
// land: when a landed .agents branch changed skills/, refreshes marked SKILL.md files and commits .agents before regenerating .claude.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { readJson } from "./config.ts";
import { locked } from "./lockfile.ts";
import { DOCS_TABLE, home, isPrivateRepo, mainCheckout, NAME, projectRoot, projectStateRoot } from "./paths.ts";
import { generate } from "./project-rules.ts";

export const LOCK_REASON = `${NAME}-set`;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/; // one path segment and one branch name
const INCLUDE_FILE = ".worktreeinclude";
const USAGE = `Usage:
  worktree_set create ID [--from BRANCH] [--project DIR]   make the set at <main checkout>/.worktrees/ID, print its path (rerun: adds what is missing);
                                                           copies the ignored files .worktreeinclude lists; adds /.worktrees/ to the clone's info/exclude
  worktree_set commit SET MESSAGE                          commit every dirty checkout of the set
  worktree_set land SET                                    fast-forward main's private repos to the set's branches (not the code repo)
  worktree_set remove SET                                  remove a clean set (a T3 set after its thread settled); untracked links go, never their targets; branches stay
  worktree_set prune [--project DIR]                       prune stale entries and landed member branches; list unlocked worktrees and unmerged private branches
  worktree_set repos [--project DIR]                       the private repos`;

type Tree = { path: string; head: string | null; branch: string | null; locked: string | null };
export type Commits = { commits: Record<string, string>; errors: Record<string, string> };
export type Landed = { landed: Record<string, string>; unchanged: string[] };

class UsageError extends Error {}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const run = (dir: string, args: string[], input?: string) => spawnSync("git", args, { cwd: dir, input, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });

function gitInput(dir: string, input: string | undefined, ...args: string[]): string {
  const r = run(dir, args, input);
  if (r.status === 0) return r.stdout.trimEnd();
  throw r.error ?? new Error(`git ${args.join(" ")} (in ${dir}): ${(r.stderr || r.stdout).trim() || `exit ${r.status}`}`);
}

const git = (dir: string, ...args: string[]): string => gitInput(dir, undefined, ...args);

const succeeds = (dir: string, ...args: string[]): boolean => run(dir, args).status === 0;
const branchExists = (repo: string, branch: string): boolean => succeeds(repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
const dirty = (dir: string): boolean => git(dir, "status", "--porcelain", "--untracked-files=all") !== "";

// absolute, symlinks and 8.3 names resolved (the form git reports); a missing path only made absolute
const real = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
const fold = (p: string): string => (process.platform === "win32" ? real(p).toLowerCase() : real(p));
const samePath = (a: string, b: string): boolean => fold(a) === fold(b);
const under = (p: string, dir: string): boolean => fold(p).startsWith(fold(dir) + path.sep);
const commonDir = (dir: string): string => git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");

export const worktreeLock = (common: string): string => path.join(common, "agent-pm-kit-worktree.lock");

export const SETS_DIR = ".worktrees";

/** Where the checkout of run or set `id` goes, for every launcher: <main checkout>/.worktrees/<id>, kept out of git by the common dir's info/exclude (ensureExcluded). */
export function setPath(main: string, id: string): string {
  return path.join(main, SETS_DIR, id);
}

// `/.worktrees/` in <common dir>/info/exclude unless git already ignores it: local to the clone, shared by every worktree; never a tracked .gitignore line.
// Unignored, every set shows as untracked content of main: `git status`, `ls-files --others` walkers (lint_public, docs_links).
function ensureExcluded(main: string): void {
  if (succeeds(main, "check-ignore", "-q", "--no-index", `${SETS_DIR}/`)) return;
  const file = path.join(commonDir(main), "info", "exclude");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  fs.appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}/${SETS_DIR}/\n`);
}

/** The code repo's default branch as a start ref; undefined when origin/HEAD, main and master are all absent. */
export function defaultRef(project: string): string | undefined {
  const head = run(project, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  const remote = head.status === 0 ? head.stdout.trimEnd() : "";
  // origin/HEAD names the default branch. The local branch may include unpushed landings.
  const origin = "refs/remotes/origin/";
  const local = remote.startsWith(origin) ? remote.slice(origin.length) : "";
  if (local && branchExists(project, local)) return `refs/heads/${local}`;
  if (remote) return remote;
  const found = ["main", "master"].find((b) => branchExists(project, b));
  return found && `refs/heads/${found}`;
}

// A private repo has no remote to name a default: the branch checked out in main's copy is the one land fast-forwards.
function privateDefault(repo: string): string {
  const r = run(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (r.status !== 0) throw new Error(`${repo}: HEAD is detached, so the repo has no default branch`);
  return r.stdout.trimEnd();
}

// Ignored dirs of main with their own .git dir (a .git file is someone's worktree or submodule), repo-relative posix paths.
// The listings and their readers are exported: project-docs/git-state.ts finds the same sets through its own git, async and into a WSL checkout.
export const LIST_NESTED = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"];
export const nestedIn = (listing: string): string[] =>
  listing
    .split("\0")
    .filter((e) => e.endsWith("/"))
    .map((e) => e.slice(0, -1));
function nestedRepos(main: string): string[] {
  return nestedIn(git(main, ...LIST_NESTED)).filter((p) => {
    try {
      return fs.statSync(path.join(main, p, ".git")).isDirectory();
    } catch {
      return false;
    }
  });
}

const isPrivate = (repo: string): boolean => git(repo, "remote") === "";

export function privateRepos(main: string): string[] {
  return nestedRepos(main).filter((p) => isPrivate(path.join(main, p)));
}

// The .git test comes first: git run in a plain dir would answer for the outer repo.
function isMember(dir: string, repo: string): boolean {
  try {
    return fs.statSync(path.join(dir, ".git")).isFile() && samePath(commonDir(dir), commonDir(repo));
  } catch {
    return false;
  }
}

// Member paths of the set at wt. Read from main's nested repos, not only the private ones: a repo that gained a remote since the set was made is still in it.
// Content at a private repo's path that is no worktree of it throws: commit would skip it and removing the outer would delete it, both silently.
function members(main: string, wt: string): string[] {
  return nestedRepos(main).filter((p) => {
    const dir = path.join(wt, p),
      repo = path.join(main, p);
    if (isMember(dir, repo)) return true;
    if (fs.existsSync(dir) && fs.readdirSync(dir).length && isPrivate(repo)) {
      throw new Error(`${dir} is no worktree of ${repo}: move what it holds there, then delete it`);
    }
    return false;
  });
}

export const LIST_TREES = ["worktree", "list", "--porcelain", "-z"];
const worktrees = (repo: string): Tree[] => treesIn(git(repo, ...LIST_TREES));
/** The worktrees of a listing, the main one first. */
export function treesIn(listing: string): Tree[] {
  return listing
    .split("\0\0")
    .filter(Boolean)
    .map((record) => {
      const fields = record.split("\0");
      const value = (key: string): string | null => {
        const hit = fields.find((f) => f === key || f.startsWith(`${key} `));
        return hit === undefined ? null : hit.slice(key.length + 1);
      };
      return { path: value("worktree")!, head: value("HEAD"), branch: value("branch")?.slice("refs/heads/".length) ?? null, locked: value("locked") };
    });
}

/** -> {set, main}: the set's outer worktree (real path) and its main checkout. Throws unless arg is a linked worktree. */
function openSet(arg: string): { wt: string; main: string } {
  const wt = real(arg);
  const main = mainCheckout(wt);
  if (main === wt) throw new Error(`not a linked worktree: ${wt}`);
  return { wt, main };
}

// The private repos the project-rule outputs are made from (.agents) and tracked in (.claude).
export const RULE_REPOS = [".agents", ".claude"];

// Regenerates root's .claude outputs (lib/project-rules.ts) and commits them; only where .claude is a private repo: elsewhere they would land in the code checkout.
// A .claude already dirty is left uncommitted: the commit holds generated files only, never someone's edits.
function projectRules(root: string, repos: string[]): void {
  if (!repos.includes(".claude")) return;
  const claude = path.join(root, ".claude");
  const clean = !dirty(claude);
  const { written, removed, problems } = generate(root);
  for (const p of problems) console.error(`worktree_set: project rules of ${root}: ${p}`);
  if (clean && (written.length || removed.length)) commitDirty(claude, "chore(rules): regenerate from .agents");
}

// Ignored files of main that .worktreeinclude (gitignore syntax) lists, copied to the same relative path of the set: untracked there, so a commit never takes them.
// Both lists must match: a pattern naming a file .gitignore does not ignore copies nothing. A nested repo (a private one is a member) is never copied.
function copyIncluded(main: string, wt: string): void {
  const list = path.join(main, INCLUDE_FILE);
  if (!fs.existsSync(list)) return;
  const matched = git(main, "ls-files", "-z", "--others", "--ignored", `--exclude-from=${list}`)
    .split("\0")
    .filter((e) => e && !e.endsWith("/"));
  if (!matched.length) return;
  const r = spawnSync("git", ["check-ignore", "-z", "--stdin"], { cwd: main, input: matched.join("\0") + "\0", encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore: ${(r.stderr || "").trim() || `exit ${r.status}`}`);
  for (const rel of r.stdout.split("\0").filter(Boolean)) {
    const to = path.join(wt, rel);
    if (fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(main, rel), to);
  }
}

// The corpus member's checkout: everything but the paper e-prints (DOCS_TABLE.PAPER_SOURCE, member-relative), up to 89 % of a corpus's bytes;
// project-docs' paper tools check one out on demand (project.ts materialize). Non-cone: cone mode names directories, not `*/source/` under each paper.
export const SPARSE_MEMBER = ["/*", `!/${path.posix.relative(DOCS_TABLE.PRIVATE, DOCS_TABLE.PAPER_SOURCE)}`];
// T3's sparse file for a corpus (docs/.agent root): t3.json names it; the PM commits both (bootstrap sparseNotice).
export const SPARSE_FILE = ".worktree-sparse";

// `git worktree add ...add` in repo, then added() (the branch exists from here); sparse: --no-checkout, the sparse patterns, then the checkout of branch.
// A sparse step that fails removes the member at once: left with --no-checkout it has no index, so status lists every file as deleted,
// removeSet refuses it as dirty and a rerun takes it as made (isMember).
function addMember(repo: string, dir: string, branch: string, sparse: boolean, added: () => void, ...add: string[]): void {
  git(repo, "worktree", "add", ...(sparse ? ["--no-checkout"] : []), ...add);
  added();
  if (!sparse) return;
  try {
    gitInput(dir, SPARSE_MEMBER.join("\n") + "\n", "sparse-checkout", "set", "--no-cone", "--stdin");
    git(dir, "checkout", "-q", branch);
  } catch (e) {
    try {
      git(repo, "worktree", "remove", "--force", dir);
    } catch (cleanup) {
      throw new Error(`${message(e)}; removing ${dir} failed: ${message(cleanup)}`);
    }
    throw e;
  }
}

// project: any dir of the project (main, a set, a member); the set goes under its main checkout, so sets never nest.
export function create(project: string, id: string, from?: string): string {
  if (!ID_RE.test(id)) throw new UsageError(`not a set id (letters, digits, . _ -): ${id}`);
  const main = projectMain(project);
  git(main, "check-ref-format", `refs/heads/${id}`);
  if (from !== undefined && !branchExists(main, from)) throw new UsageError(`--from: no local branch "${from}"`);
  const wt = setPath(main, id);
  return locked(worktreeLock(commonDir(main)), () => {
    ensureExcluded(main);
    const repos = privateRepos(main);
    let tree = worktrees(main).find((t) => samePath(t.path, wt));
    const fresh = !tree;
    const made: string[] = []; // repos whose branch `id` this call created
    let rulesAdded = false; // a rerun over a set in use regenerates nothing: rules are never refreshed mid-run
    try {
      if (!tree) {
        if (fs.existsSync(wt) || branchExists(main, id)) throw new Error(`worktree or branch already exists: ${id}`);
        const start = from !== undefined ? `refs/heads/${from}` : defaultRef(main);
        if (!start) throw new Error("cannot resolve the default branch (origin/HEAD, main or master)");
        made.push(main); // before the call: a failing post-checkout hook leaves the branch and the worktree
        git(main, "worktree", "add", "-b", id, wt, start);
        tree = { head: null, path: wt, branch: id, locked: null };
      } else if (tree.branch !== id) throw new Error(`${wt} is on ${tree.branch ?? "no branch"}, not ${id}`);
      if (tree.locked === null) git(main, "worktree", "lock", "--reason", LOCK_REASON, wt);
      if (fresh) copyIncluded(main, wt);
      for (const p of repos) {
        const dir = path.join(wt, p),
          repo = path.join(main, p);
        if (isMember(dir, repo)) continue;
        // tracked ignore rules only reach a worktree once committed: unignored, the outer's `add -A` would record the member as a gitlink
        if (!succeeds(wt, "check-ignore", "-q", `${p}/`)) throw new Error(`${p}/ is not ignored in the set: commit the ignore rule first`);
        const sparse = isPrivateRepo(p);
        if (!fresh && branchExists(repo, id)) addMember(repo, dir, id, sparse, () => {}, dir, id);
        else addMember(repo, dir, id, sparse, () => made.push(repo), "-b", id, dir, privateDefault(repo));
        rulesAdded ||= RULE_REPOS.includes(p);
      }
      if (rulesAdded) projectRules(wt, repos);
      return wt;
    } catch (e) {
      if (fresh) {
        try {
          if (worktrees(main).some((t) => samePath(t.path, wt))) removeSet(main, wt);
          for (const repo of made) if (branchExists(repo, id)) git(repo, "branch", "-D", "--", id);
        } catch (cleanup) {
          throw new Error(`${message(e)}; cleanup failed: ${message(cleanup)}`);
        }
      }
      throw e;
    }
  });
}

// --sparse: a file present under a path the sparse patterns leave out (a fetched or checked-out paper source) is staged too; without it `add -A` fails
// on a new one and skips a changed one silently. Absent left-out files stay unstaged (skip-worktree); on a full checkout the flag changes nothing.
function commitDirty(dir: string, subject: string): void {
  if (!dirty(dir)) return;
  // an empty index under a non-empty HEAD = a checkout stopped half-way (`worktree add --no-checkout`): `add -A` would commit every file as deleted
  if (git(dir, "ls-files") === "" && run(dir, ["ls-tree", "--name-only", "HEAD"]).stdout.trim() !== "") {
    throw new Error(`${dir}: the index is empty but HEAD is not (a checkout stopped half-way); committing would delete every file. Run \`git checkout -q HEAD\` there`);
  }
  git(dir, "add", "-A", "--sparse");
  git(dir, "commit", "-q", "-m", subject);
}

/** HEAD of every checkout of the set; "." = the code worktree. */
export function heads(set: string): Record<string, string> {
  const { wt, main } = openSet(set);
  return Object.fromEntries([".", ...members(main, wt)].map((p) => [p, git(path.join(wt, p), "rev-parse", "HEAD")]));
}

/** Commits every dirty checkout of the set; "." = the code worktree. -> each checkout's HEAD; a refused commit is reported, the others still run. */
export function commit(set: string, subject: string): Commits {
  const { wt, main } = openSet(set);
  const out: Commits = { commits: {}, errors: {} };
  for (const p of [".", ...members(main, wt)]) {
    const dir = path.join(wt, p);
    try {
      commitDirty(dir, subject);
    } catch (e) {
      out.errors[p] = message(e);
    }
    out.commits[p] = git(dir, "rev-parse", "HEAD");
  }
  return out;
}

// Files of the PM state inside the private repo at p: main's copy is the only one written, so a branch must not carry a change to them.
const stateFiles = (p: string): string[] => (isPrivateRepo(p) ? [DOCS_TABLE.LEDGER, DOCS_TABLE.LEDGER_LOCK].map((f) => path.posix.relative(DOCS_TABLE.PRIVATE, f)) : []);

/** Lands the private repos of the set: snapshot main's copy, merge it into the member, fast-forward main. Nothing is fast-forwarded unless every member passed. */
export async function land(set: string): Promise<Landed> {
  const { wt, main } = openSet(set);
  const out: Landed = { landed: {}, unchanged: [] };
  const todo = members(main, wt).flatMap((p) => {
    const dir = path.join(wt, p),
      repo = path.join(main, p);
    const branch = git(dir, "symbolic-ref", "--short", "HEAD");
    const base = privateDefault(repo);
    if (dirty(dir)) throw new Error(`${p}: uncommitted changes in the set; commit first`);
    if (git(dir, "rev-list", "--count", `${base}..${branch}`) === "0") {
      out.unchanged.push(p);
      return [];
    }
    const state = stateFiles(p);
    const touched = state.length ? git(dir, "diff", "--name-only", `${base}...${branch}`, "--", ...state) : "";
    if (touched) throw new Error(`${p}: ${branch} changes PM state (${touched.split("\n").join(", ")}), which only main writes; restore it from the merge base`);
    const skillsChanged = p === ".agents" && git(dir, "diff", "--name-only", `${base}...${branch}`, "--", "skills") !== "";
    return [{ p, dir, repo, branch, base, skillsChanged }];
  });
  for (const { p, dir, repo, branch, base } of todo) {
    commitDirty(repo, `docs(snap): land ${branch}`);
    const merge = run(dir, ["merge", "--no-edit", base]);
    if (merge.status === 0) continue;
    const files = git(dir, "diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean).join(", ");
    if (succeeds(dir, "rev-parse", "--verify", "--quiet", "MERGE_HEAD")) git(dir, "merge", "--abort");
    throw new Error(`${p}: merging ${base} into ${branch} failed${files ? ` (conflicts: ${files})` : `: ${(merge.stderr || merge.stdout).trim()}`}; merge it in ${dir}, commit, then land again`);
  }
  for (const { p, repo, branch } of todo) {
    git(repo, "merge", "--ff-only", branch);
    out.landed[p] = git(repo, "rev-parse", "HEAD");
  }
  const agents = todo.find(({ p }) => p === ".agents");
  if (agents?.skillsChanged) {
    // the branch is already on main here: a listing that cannot be refreshed is a note, never a failed landing
    try {
      const { refreshSkills } = await import("./project-docs/inventory.ts");
      const clean = !dirty(agents.repo);
      const written = await refreshSkills(main);
      if (clean && written.length) {
        commitDirty(agents.repo, "chore(skills): refresh tool listings");
        out.landed[".agents"] = git(agents.repo, "rev-parse", "HEAD");
      }
    } catch (e) {
      console.error(`worktree_set: tool listings of ${main}: ${(e as Error).message}`);
    }
  }
  // after every fast-forward: files written into main's .claude earlier would block its own. A landed .claude can carry outputs older than main's sources.
  if (todo.some(({ p }) => RULE_REPOS.includes(p))) {
    const repos = privateRepos(main);
    if (repos.includes(".claude")) commitDirty(path.join(main, ".claude"), "docs(snap): land");
    projectRules(main, repos);
  }
  return out;
}

// Unlinks every symlink and junction below wt that git does not track (ignored ones too: status never lists them): the link only, never its target.
// `git worktree remove` deletes recursively and on Windows follows a junction: one into the set fails it half-way ("Directory not empty"), one out of it
// empties the original. A tracked symlink stays: git knows it is a link. checkouts: "." + member paths. Keys unresolved: real() would follow the link.
function unlinkUntracked(wt: string, checkouts: string[]): void {
  const key = (p: string): string => (process.platform === "win32" ? path.normalize(p).toLowerCase() : path.normalize(p));
  const tracked = new Set(
    checkouts.flatMap((p) =>
      git(path.join(wt, p), "ls-files", "-s", "-z")
        .split("\0")
        .filter((e) => e.startsWith("120000 "))
        .map((e) => key(path.join(wt, p, e.slice(e.indexOf("\t") + 1)))),
    ),
  );
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        if (!tracked.has(key(p))) fs.unlinkSync(p);
      } // Node lists a junction as a symlink
      else if (e.isDirectory() && e.name !== ".git") walk(p);
    }
  };
  walk(wt);
}

// Members first, the outer last, never --force: git refuses a dirty checkout, and checking all of them first leaves no half-removed set behind a refusal.
function removeSet(main: string, wt: string): void {
  const tree = worktrees(main).find((t) => samePath(t.path, wt));
  if (!tree) throw new Error(`not a worktree of ${main}: ${wt}`);
  if (tree.locked !== null && tree.locked !== LOCK_REASON) throw new Error(`${wt} is locked by someone else: ${tree.locked || "no reason given"}`);
  const nested = members(main, wt).sort((a, b) => b.length - a.length); // deepest first
  const unclean = [".", ...nested].filter((p) => dirty(path.join(wt, p)));
  if (unclean.length) throw new Error(`uncommitted changes in ${unclean.join(", ")}: commit first; nothing removed`);
  unlinkUntracked(wt, [".", ...nested]);
  for (const p of nested) git(path.join(main, p), "worktree", "remove", path.join(wt, p));
  if (tree.locked !== null) git(main, "worktree", "unlock", wt);
  try {
    git(main, "worktree", "remove", wt);
  } catch (e) {
    run(main, ["worktree", "lock", "--reason", LOCK_REASON, wt]); // best effort: git may have dropped the entry already
    throw e;
  }
}

/** Removes a set made by create whose work is not wanted, and the branch `id` in every repo: a run that failed to start. Still refuses uncommitted changes. */
export function discard(set: string): void {
  const { wt, main } = openSet(set);
  const id = git(wt, "symbolic-ref", "--short", "HEAD");
  locked(worktreeLock(commonDir(main)), () => {
    const repos = members(main, wt).map((p) => path.join(main, p));
    removeSet(main, wt);
    for (const repo of [main, ...repos]) if (branchExists(repo, id)) git(repo, "branch", "-D", "--", id);
  });
}

// T3's worktree dirs (its settings, T3 v0.1.19): the default, worktreesDirectory, previousWorktreesDirectories. A value may start with `~`;
// one not absolute after that, or a drive root, is ignored. No settings file: the default only.
const t3Dir = (value: unknown): string | null => {
  if (typeof value !== "string" || value === "") return null;
  const tilde = value.startsWith("~");
  const rest = tilde ? value.slice(1) : value;
  if (!path.isAbsolute(rest)) return null;
  const dir = path.resolve(tilde ? path.join(home(), rest) : rest);
  return path.parse(dir).root === dir ? null : dir;
};
const t3Worktrees = (): string[] => {
  const settings = readJson(path.join(home(), ".t3", "userdata", "settings.json"));
  const previous: unknown[] = Array.isArray(settings.previousWorktreesDirectories) ? settings.previousWorktreesDirectories : [];
  return [path.join(home(), ".t3", "worktrees"), settings.worktreesDirectory, ...previous].map(t3Dir).filter((dir): dir is string => dir !== null);
};
const linkedTrees = (main: string): Tree[] => worktrees(main).filter((tree) => !samePath(tree.path, main));
const unlockedTrees = (trees: Tree[]): string[] => {
  const t3 = t3Worktrees();
  return trees.filter((tree) => tree.locked === null && !t3.some((dir) => under(tree.path, dir))).map((tree) => tree.path);
};

function branchList(repo: string, ...options: string[]): string[] {
  return git(repo, "for-each-ref", "--format=%(refname:lstrip=2)", ...options, "refs/heads/")
    .split("\n")
    .filter(Boolean);
}

function unmergedBranches(main: string, repos: string[]): Record<string, string[]> {
  const unmerged: Record<string, string[]> = {};
  for (const p of repos) {
    const repo = path.join(main, p);
    const branches = branchList(repo, `--no-merged=${privateDefault(repo)}`);
    if (branches.length) unmerged[p] = branches;
  }
  return unmerged;
}

/** Read-only worktree diagnostics for the main checkout. Live includes sets created by T3. */
export function inventory(main: string): { repos: string[]; live: string[]; unlocked: string[]; unmerged: Record<string, string[]> } {
  const repos = privateRepos(main);
  const live = linkedTrees(main).filter((tree) => fs.existsSync(path.join(tree.path, ".git")));
  return { repos, live: live.map((tree) => tree.path), unlocked: unlockedTrees(live), unmerged: unmergedBranches(main, repos) };
}

export function remove(set: string): string {
  const { wt, main } = openSet(set);
  const lock = worktreeLock(commonDir(main));
  locked(lock, () => removeSet(main, wt));
  return wt;
}

export function prune(main: string): { unlocked: string[]; unmerged: Record<string, string[]> } {
  return locked(worktreeLock(commonDir(main)), () => {
    const repos = privateRepos(main);
    for (const repo of [main, ...repos.map((p) => path.join(main, p))]) git(repo, "worktree", "prune");
    const trees = linkedTrees(main);
    const unmerged = unmergedBranches(main, repos);
    const blocked = new Set([...trees.map((tree) => tree.branch), ...Object.values(unmerged).flat()]);
    // Removed sets leave their same-named code branch behind. Require the whole set's committed work to have landed before cleaning up its branches.
    const baseRef = defaultRef(main);
    const outerBranches = new Set(baseRef ? branchList(main, `--merged=${baseRef}`) : []);
    for (const p of repos) {
      const repo = path.join(main, p);
      const base = privateDefault(repo);
      const checkedOut = new Set(worktrees(repo).map((tree) => tree.branch));
      const landed = branchList(repo, `--merged=${base}`).filter((b) => outerBranches.has(b) && !blocked.has(b) && !checkedOut.has(b));
      if (landed.length) git(repo, "branch", "-d", "--", ...landed);
    }
    return { unlocked: unlockedTrees(trees), unmerged };
  });
}

// The main checkout of the project dir is in: from a member or a subdirectory too.
function projectMain(dir: string): string {
  const start = real(dir);
  const root = projectStateRoot(projectRoot(start) ?? start);
  return mainCheckout(real(git(root, "rev-parse", "--show-toplevel")));
}

/** worktree_set.mjs CLI entry. */
export async function main(argv: string[]): Promise<void> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { project: { type: "string" }, from: { type: "string" }, help: { type: "boolean", short: "h" } },
    });
    const [command, ...args] = positionals;
    if (values.help) {
      console.log(USAGE);
      return;
    }
    const project = () => projectMain(values.project ?? process.cwd());
    const arity: Record<string, number> = { create: 1, commit: 2, land: 1, remove: 1, prune: 0, repos: 0 };
    if (command === undefined || arity[command] !== args.length) throw new UsageError(USAGE);
    const print = (value: unknown) => console.log(JSON.stringify(value));
    switch (command) {
      case "create":
        console.log(create(values.project ?? process.cwd(), args[0]!, values.from));
        break;
      case "commit": {
        const out = commit(args[0]!, args[1]!);
        print(out);
        if (Object.keys(out.errors).length) process.exitCode = 1;
        break;
      }
      case "land":
        print(await land(args[0]!));
        break;
      case "remove":
        console.log(`removed ${remove(args[0]!)}`);
        break;
      case "prune":
        print(prune(project()));
        break;
      case "repos":
        print(privateRepos(project()));
        break;
    }
  } catch (e) {
    console.error(`worktree_set: ${message(e)}`);
    process.exitCode = e instanceof UsageError || (e as NodeJS.ErrnoException)?.code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}

/**
 * Claude hooks WorktreeCreate / WorktreeRemove (hooks/worktree.mjs <create|remove>), payload parsed by the entry (hooks/worktree.mjs, platform adapter stdin).
 * create: `name` -> the set's outer path as the last stdout line (Claude then skips .worktreeinclude: create copies it). Any failure -> exit 1, creation fails.
 * remove (EnterWorktree/ExitWorktree only: Claude never fires it for a subagent's worktree): commits every checkout of the set, leaves it standing, exit 2.
 * The hook does the removal itself or the directory stays and Claude falls back to nothing, so only `worktree_set remove` removes a set.
 * https://code.claude.com/docs/en/hooks (WorktreeCreate: `name`, path as last stdout line, non-zero exit fails; WorktreeRemove: `worktree_path`, no decision control, exit != 0 with the dir present = removal failed).
 */
export function hookMain(kind: string, payload: { name?: unknown; cwd?: unknown; worktree_path?: unknown }): void {
  try {
    const str = (v: unknown, what: string): string => {
      if (typeof v !== "string" || !v) throw new Error(`payload has no ${what}`);
      return v;
    };
    if (kind === "create") {
      console.log(create(str(payload.cwd, "cwd"), str(payload.name, "name")));
    } else if (kind === "remove") {
      const wt = str(payload.worktree_path, "worktree_path");
      const out = commit(wt, "chore(worktree): commit before the session leaves the worktree");
      for (const [p, e] of Object.entries(out.errors)) console.error(`worktree_set: commit ${p}: ${e}`);
      console.error(`worktree_set: ${wt} kept (committed); remove it with worktree_set remove after worktree_set land`);
      process.exitCode = 2;
    } else throw new UsageError("hook kind: create | remove");
  } catch (e) {
    console.error(`worktree_set: ${message(e)}`);
    process.exitCode = kind === "remove" ? 2 : 1;
  }
}
