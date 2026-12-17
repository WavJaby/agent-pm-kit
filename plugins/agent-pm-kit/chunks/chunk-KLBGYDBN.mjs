import {
  DOCS_TABLE,
  NAME,
  home,
  isPrivateRepo,
  mainCheckout,
  projectRoot,
  projectStateRoot
} from "./chunk-KF2DSYSD.mjs";
import {
  SKILL
} from "./chunk-VNJPJ6FF.mjs";
import {
  generate
} from "./chunk-Z7TPJZOB.mjs";
import {
  locked
} from "./chunk-NJQGUVBG.mjs";
import {
  effective
} from "./chunk-IPHYI3TJ.mjs";

// plugins/agent-pm-kit/lib/worktree-set.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
var LOCK_REASON = `${NAME}-set`;
var ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
var USAGE = `Usage:
  worktree_set create ID [--from BRANCH] [--project DIR]   make the set, print its path (rerun: adds what is missing)
  worktree_set commit SET MESSAGE                          commit every dirty checkout of the set
  worktree_set land SET                                    fast-forward main's private repos to the set's branches (not the code repo)
  worktree_set remove SET                                  remove a clean set made by create; branches stay
  worktree_set prune [--project DIR]                       prune stale entries; list unlocked worktrees and unmerged private branches
  worktree_set repos [--project DIR]                       the private repos`;
var UsageError = class extends Error {
};
var message = (e) => e instanceof Error ? e.message : String(e);
var run = (dir, args) => spawnSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
function git(dir, ...args) {
  const r = run(dir, args);
  if (r.status === 0) return r.stdout.trimEnd();
  throw r.error ?? new Error(`git ${args.join(" ")} (in ${dir}): ${(r.stderr || r.stdout).trim() || `exit ${r.status}`}`);
}
var succeeds = (dir, ...args) => run(dir, args).status === 0;
var branchExists = (repo, branch) => succeeds(repo, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`);
var dirty = (dir) => git(dir, "status", "--porcelain", "--untracked-files=all") !== "";
var real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
var fold = (p) => process.platform === "win32" ? real(p).toLowerCase() : real(p);
var samePath = (a, b) => fold(a) === fold(b);
var under = (p, dir) => fold(p).startsWith(fold(dir) + path.sep);
var commonDir = (dir) => git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
var worktreeLock = (common) => path.join(common, "agent-pm-kit-worktree.lock");
function setPath(project, id) {
  const configured = String(effective(SKILL)["worker.headless_root"]);
  const parent = configured.startsWith("~/") || configured.startsWith("~\\") ? path.join(os.homedir(), configured.slice(2)) : path.resolve(project, configured);
  return path.join(parent, path.basename(project), id);
}
function defaultRef(project) {
  const head = run(project, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  const remote = head.status === 0 ? head.stdout.trimEnd() : "";
  const origin = "refs/remotes/origin/";
  const local = remote.startsWith(origin) ? remote.slice(origin.length) : "";
  if (local && branchExists(project, local)) return `refs/heads/${local}`;
  if (remote) return remote;
  const found = ["main", "master"].find((b) => branchExists(project, b));
  return found && `refs/heads/${found}`;
}
function privateDefault(repo) {
  const r = run(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (r.status !== 0) throw new Error(`${repo}: HEAD is detached, so the repo has no default branch`);
  return r.stdout.trimEnd();
}
function nestedRepos(main2) {
  return git(main2, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory").split("\0").filter((e) => e.endsWith("/")).map((e) => e.slice(0, -1)).filter((p) => {
    try {
      return fs.statSync(path.join(main2, p, ".git")).isDirectory();
    } catch {
      return false;
    }
  });
}
var isPrivate = (repo) => git(repo, "remote") === "";
function privateRepos(main2) {
  return nestedRepos(main2).filter((p) => isPrivate(path.join(main2, p)));
}
function isMember(dir, repo) {
  try {
    return fs.statSync(path.join(dir, ".git")).isFile() && samePath(commonDir(dir), commonDir(repo));
  } catch {
    return false;
  }
}
function members(main2, wt) {
  return nestedRepos(main2).filter((p) => {
    const dir = path.join(wt, p), repo = path.join(main2, p);
    if (isMember(dir, repo)) return true;
    if (fs.existsSync(dir) && fs.readdirSync(dir).length && isPrivate(repo)) {
      throw new Error(`${dir} is no worktree of ${repo}: move what it holds there, then delete it`);
    }
    return false;
  });
}
function worktrees(repo) {
  return git(repo, "worktree", "list", "--porcelain", "-z").split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    const value = (key) => {
      const hit = fields.find((f) => f === key || f.startsWith(`${key} `));
      return hit === void 0 ? null : hit.slice(key.length + 1);
    };
    return { path: value("worktree"), branch: value("branch")?.slice("refs/heads/".length) ?? null, locked: value("locked") };
  });
}
function openSet(arg) {
  const wt = real(arg);
  const main2 = mainCheckout(wt);
  if (main2 === wt) throw new Error(`not a linked worktree: ${wt}`);
  return { wt, main: main2 };
}
var RULE_REPOS = [".agents", ".claude"];
function projectRules(root, repos) {
  if (!repos.includes(".claude")) return;
  const claude = path.join(root, ".claude");
  const clean = !dirty(claude);
  const { written, removed, problems } = generate(root);
  for (const p of problems) console.error(`worktree_set: project rules of ${root}: ${p}`);
  if (clean && (written.length || removed.length)) commitDirty(claude, "chore(rules): regenerate from .agents");
}
function create(main2, id, from) {
  if (!ID_RE.test(id)) throw new UsageError(`not a set id (letters, digits, . _ -): ${id}`);
  git(main2, "check-ref-format", `refs/heads/${id}`);
  if (from !== void 0 && !branchExists(main2, from)) throw new UsageError(`--from: no local branch "${from}"`);
  const wt = setPath(main2, id);
  const repos = privateRepos(main2);
  return locked(worktreeLock(commonDir(main2)), () => {
    let tree = worktrees(main2).find((t) => samePath(t.path, wt));
    const fresh = !tree;
    const made = [];
    let rulesAdded = false;
    try {
      if (!tree) {
        if (fs.existsSync(wt) || branchExists(main2, id)) throw new Error(`worktree or branch already exists: ${id}`);
        const start = from !== void 0 ? `refs/heads/${from}` : defaultRef(main2);
        if (!start) throw new Error("cannot resolve the default branch (origin/HEAD, main or master)");
        made.push(main2);
        git(main2, "worktree", "add", "-b", id, wt, start);
        tree = { path: wt, branch: id, locked: null };
      } else if (tree.branch !== id) throw new Error(`${wt} is on ${tree.branch ?? "no branch"}, not ${id}`);
      if (tree.locked === null) git(main2, "worktree", "lock", "--reason", LOCK_REASON, wt);
      for (const p of repos) {
        const dir = path.join(wt, p), repo = path.join(main2, p);
        if (isMember(dir, repo)) continue;
        if (!succeeds(wt, "check-ignore", "-q", `${p}/`)) throw new Error(`${p}/ is not ignored in the set: commit the ignore rule first`);
        if (!fresh && branchExists(repo, id)) git(repo, "worktree", "add", dir, id);
        else {
          git(repo, "worktree", "add", "-b", id, dir, privateDefault(repo));
          made.push(repo);
        }
        rulesAdded ||= RULE_REPOS.includes(p);
      }
      if (rulesAdded) projectRules(wt, repos);
      return wt;
    } catch (e) {
      if (fresh) {
        try {
          if (worktrees(main2).some((t) => samePath(t.path, wt))) removeSet(main2, wt);
          for (const repo of made) if (branchExists(repo, id)) git(repo, "branch", "-D", "--", id);
        } catch (cleanup) {
          throw new Error(`${message(e)}; cleanup failed: ${message(cleanup)}`);
        }
      }
      throw e;
    }
  });
}
function commitDirty(dir, subject) {
  if (!dirty(dir)) return;
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", subject);
}
function commit(set, subject) {
  const { wt, main: main2 } = openSet(set);
  const out = { commits: {}, errors: {} };
  for (const p of [".", ...members(main2, wt)]) {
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
var stateFiles = (p) => isPrivateRepo(p) ? [DOCS_TABLE.LEDGER, DOCS_TABLE.LEDGER_LOCK].map((f) => path.posix.relative(DOCS_TABLE.PRIVATE, f)) : [];
function land(set) {
  const { wt, main: main2 } = openSet(set);
  const out = { landed: {}, unchanged: [] };
  const todo = members(main2, wt).flatMap((p) => {
    const dir = path.join(wt, p), repo = path.join(main2, p);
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
    return [{ p, dir, repo, branch, base }];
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
  if (todo.some(({ p }) => RULE_REPOS.includes(p))) {
    const repos = privateRepos(main2);
    if (repos.includes(".claude")) commitDirty(path.join(main2, ".claude"), "docs(snap): land");
    projectRules(main2, repos);
  }
  return out;
}
function removeSet(main2, wt) {
  const tree = worktrees(main2).find((t) => samePath(t.path, wt));
  if (!tree) throw new Error(`not a worktree of ${main2}: ${wt}`);
  if (tree.locked !== null && tree.locked !== LOCK_REASON) throw new Error(`${wt} is locked by someone else: ${tree.locked || "no reason given"}`);
  const nested = members(main2, wt).sort((a, b) => b.length - a.length);
  const unclean = [".", ...nested].filter((p) => dirty(path.join(wt, p)));
  if (unclean.length) throw new Error(`uncommitted changes in ${unclean.join(", ")}: commit first; nothing removed`);
  for (const p of nested) git(path.join(main2, p), "worktree", "remove", path.join(wt, p));
  if (tree.locked !== null) git(main2, "worktree", "unlock", wt);
  try {
    git(main2, "worktree", "remove", wt);
  } catch (e) {
    run(main2, ["worktree", "lock", "--reason", LOCK_REASON, wt]);
    throw e;
  }
}
var t3Worktrees = () => path.join(home(), ".t3", "worktrees");
function remove(set) {
  const { wt, main: main2 } = openSet(set);
  if (under(wt, t3Worktrees())) throw new Error(`${wt} is a T3 worktree: T3 removes it`);
  const lock = worktreeLock(commonDir(main2));
  locked(lock, () => removeSet(main2, wt));
  return wt;
}
function prune(main2) {
  const repos = privateRepos(main2);
  for (const repo of [main2, ...repos.map((p) => path.join(main2, p))]) git(repo, "worktree", "prune");
  const unlocked = worktrees(main2).filter((t) => t.locked === null && !samePath(t.path, main2) && !under(t.path, t3Worktrees())).map((t) => t.path);
  const unmerged = {};
  for (const p of repos) {
    const repo = path.join(main2, p);
    const branches = git(repo, "for-each-ref", "--format=%(refname:short)", `--no-merged=${privateDefault(repo)}`, "refs/heads/").split("\n").filter(Boolean);
    if (branches.length) unmerged[p] = branches;
  }
  return { unlocked, unmerged };
}
function projectMain(dir) {
  const start = real(dir);
  const root = projectStateRoot(projectRoot(start) ?? start);
  return mainCheckout(real(git(root, "rev-parse", "--show-toplevel")));
}
function main() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { project: { type: "string" }, from: { type: "string" }, help: { type: "boolean", short: "h" } }
    });
    const [command, ...args] = positionals;
    if (values.help) {
      console.log(USAGE);
      return;
    }
    const project = () => projectMain(values.project ?? process.cwd());
    const arity = { create: 1, commit: 2, land: 1, remove: 1, prune: 0, repos: 0 };
    if (command === void 0 || arity[command] !== args.length) throw new UsageError(USAGE);
    const print = (value) => console.log(JSON.stringify(value));
    switch (command) {
      case "create":
        console.log(create(project(), args[0], values.from));
        break;
      case "commit": {
        const out = commit(args[0], args[1]);
        print(out);
        if (Object.keys(out.errors).length) process.exitCode = 1;
        break;
      }
      case "land":
        print(land(args[0]));
        break;
      case "remove":
        console.log(`removed ${remove(args[0])}`);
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
    process.exitCode = e instanceof UsageError || e?.code?.startsWith("ERR_PARSE_ARGS") ? 2 : 1;
  }
}

export {
  worktreeLock,
  setPath,
  defaultRef,
  privateRepos,
  RULE_REPOS,
  main
};
//# sourceMappingURL=chunk-KLBGYDBN.mjs.map
