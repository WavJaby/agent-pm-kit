import {
  generate
} from "./chunk-KK3ZN3FM.mjs";
import {
  readJson
} from "./chunk-K3GZTREI.mjs";
import {
  locked
} from "./chunk-ENPIDIIG.mjs";
import {
  DOCS_TABLE,
  NAME,
  home,
  isPrivateRepo,
  mainCheckout,
  projectRoot,
  projectStateRoot
} from "./chunk-2PWBDHSI.mjs";

// plugins/agent-pm-kit/lib/worktree-set.ts
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
var LOCK_REASON = `${NAME}-set`;
var ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
var INCLUDE_FILE = ".worktreeinclude";
var USAGE = `Usage:
  worktree_set create ID [--from BRANCH] [--project DIR]   make the set at <main checkout>/.worktrees/ID, print its path (rerun: adds what is missing);
                                                           copies the ignored files .worktreeinclude lists; adds /.worktrees/ to the clone's info/exclude
  worktree_set commit SET MESSAGE                          commit every dirty checkout of the set
  worktree_set land SET                                    fast-forward main's private repos to the set's branches (not the code repo)
  worktree_set remove SET                                  remove a clean set (a T3 set after its thread settled); untracked links go, never their targets; branches stay
  worktree_set prune [--project DIR]                       prune stale entries and landed member branches; list unlocked worktrees and unmerged private branches
  worktree_set repos [--project DIR]                       the private repos`;
var UsageError = class extends Error {
};
var message = (e) => e instanceof Error ? e.message : String(e);
var run = (dir, args, input) => spawnSync("git", args, { cwd: dir, input, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
function gitInput(dir, input, ...args) {
  const r = run(dir, args, input);
  if (r.status === 0) return r.stdout.trimEnd();
  throw r.error ?? new Error(`git ${args.join(" ")} (in ${dir}): ${(r.stderr || r.stdout).trim() || `exit ${r.status}`}`);
}
var git = (dir, ...args) => gitInput(dir, void 0, ...args);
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
var SETS_DIR = ".worktrees";
function setPath(main2, id) {
  return path.join(main2, SETS_DIR, id);
}
function ensureExcluded(main2) {
  if (succeeds(main2, "check-ignore", "-q", "--no-index", `${SETS_DIR}/`)) return;
  const file = path.join(commonDir(main2), "info", "exclude");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  fs.appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}/${SETS_DIR}/
`);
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
var LIST_NESTED = ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"];
var nestedIn = (listing) => listing.split("\0").filter((e) => e.endsWith("/")).map((e) => e.slice(0, -1));
function nestedRepos(main2) {
  return nestedIn(git(main2, ...LIST_NESTED)).filter((p) => {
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
var LIST_TREES = ["worktree", "list", "--porcelain", "-z"];
var worktrees = (repo) => treesIn(git(repo, ...LIST_TREES));
function treesIn(listing) {
  return listing.split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    const value = (key) => {
      const hit = fields.find((f) => f === key || f.startsWith(`${key} `));
      return hit === void 0 ? null : hit.slice(key.length + 1);
    };
    return { path: value("worktree"), head: value("HEAD"), branch: value("branch")?.slice("refs/heads/".length) ?? null, locked: value("locked") };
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
function copyIncluded(main2, wt) {
  const list = path.join(main2, INCLUDE_FILE);
  if (!fs.existsSync(list)) return;
  const matched = git(main2, "ls-files", "-z", "--others", "--ignored", `--exclude-from=${list}`).split("\0").filter((e) => e && !e.endsWith("/"));
  if (!matched.length) return;
  const r = spawnSync("git", ["check-ignore", "-z", "--stdin"], { cwd: main2, input: matched.join("\0") + "\0", encoding: "utf8", windowsHide: true, maxBuffer: 1 << 26 });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore: ${(r.stderr || "").trim() || `exit ${r.status}`}`);
  for (const rel of r.stdout.split("\0").filter(Boolean)) {
    const to = path.join(wt, rel);
    if (fs.existsSync(to)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(main2, rel), to);
  }
}
var SPARSE_MEMBER = ["/*", `!/${path.posix.relative(DOCS_TABLE.PRIVATE, DOCS_TABLE.PAPER_SOURCE)}`];
var SPARSE_FILE = ".worktree-sparse";
function addMember(repo, dir, branch, sparse, added, ...add) {
  git(repo, "worktree", "add", ...sparse ? ["--no-checkout"] : [], ...add);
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
function create(project, id, from) {
  if (!ID_RE.test(id)) throw new UsageError(`not a set id (letters, digits, . _ -): ${id}`);
  const main2 = projectMain(project);
  git(main2, "check-ref-format", `refs/heads/${id}`);
  if (from !== void 0 && !branchExists(main2, from)) throw new UsageError(`--from: no local branch "${from}"`);
  const wt = setPath(main2, id);
  return locked(worktreeLock(commonDir(main2)), () => {
    ensureExcluded(main2);
    const repos = privateRepos(main2);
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
        tree = { head: null, path: wt, branch: id, locked: null };
      } else if (tree.branch !== id) throw new Error(`${wt} is on ${tree.branch ?? "no branch"}, not ${id}`);
      if (tree.locked === null) git(main2, "worktree", "lock", "--reason", LOCK_REASON, wt);
      if (fresh) copyIncluded(main2, wt);
      for (const p of repos) {
        const dir = path.join(wt, p), repo = path.join(main2, p);
        if (isMember(dir, repo)) continue;
        if (!succeeds(wt, "check-ignore", "-q", `${p}/`)) throw new Error(`${p}/ is not ignored in the set: commit the ignore rule first`);
        const sparse = isPrivateRepo(p);
        if (!fresh && branchExists(repo, id)) addMember(repo, dir, id, sparse, () => {
        }, dir, id);
        else addMember(repo, dir, id, sparse, () => made.push(repo), "-b", id, dir, privateDefault(repo));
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
  if (git(dir, "ls-files") === "" && run(dir, ["ls-tree", "--name-only", "HEAD"]).stdout.trim() !== "") {
    throw new Error(`${dir}: the index is empty but HEAD is not (a checkout stopped half-way); committing would delete every file. Run \`git checkout -q HEAD\` there`);
  }
  git(dir, "add", "-A", "--sparse");
  git(dir, "commit", "-q", "-m", subject);
}
function heads(set) {
  const { wt, main: main2 } = openSet(set);
  return Object.fromEntries([".", ...members(main2, wt)].map((p) => [p, git(path.join(wt, p), "rev-parse", "HEAD")]));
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
async function land(set) {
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
    try {
      const { refreshSkills } = await import("./inventory-NA4YFWRN.mjs");
      const clean = !dirty(agents.repo);
      const written = await refreshSkills(main2);
      if (clean && written.length) {
        commitDirty(agents.repo, "chore(skills): refresh tool listings");
        out.landed[".agents"] = git(agents.repo, "rev-parse", "HEAD");
      }
    } catch (e) {
      console.error(`worktree_set: tool listings of ${main2}: ${e.message}`);
    }
  }
  if (todo.some(({ p }) => RULE_REPOS.includes(p))) {
    const repos = privateRepos(main2);
    if (repos.includes(".claude")) commitDirty(path.join(main2, ".claude"), "docs(snap): land");
    projectRules(main2, repos);
  }
  return out;
}
function unlinkUntracked(wt, checkouts) {
  const key = (p) => process.platform === "win32" ? path.normalize(p).toLowerCase() : path.normalize(p);
  const tracked = new Set(
    checkouts.flatMap(
      (p) => git(path.join(wt, p), "ls-files", "-s", "-z").split("\0").filter((e) => e.startsWith("120000 ")).map((e) => key(path.join(wt, p, e.slice(e.indexOf("	") + 1))))
    )
  );
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        if (!tracked.has(key(p))) fs.unlinkSync(p);
      } else if (e.isDirectory() && e.name !== ".git") walk(p);
    }
  };
  walk(wt);
}
function removeSet(main2, wt) {
  const tree = worktrees(main2).find((t) => samePath(t.path, wt));
  if (!tree) throw new Error(`not a worktree of ${main2}: ${wt}`);
  if (tree.locked !== null && tree.locked !== LOCK_REASON) throw new Error(`${wt} is locked by someone else: ${tree.locked || "no reason given"}`);
  const nested = members(main2, wt).sort((a, b) => b.length - a.length);
  const unclean = [".", ...nested].filter((p) => dirty(path.join(wt, p)));
  if (unclean.length) throw new Error(`uncommitted changes in ${unclean.join(", ")}: commit first; nothing removed`);
  unlinkUntracked(wt, [".", ...nested]);
  for (const p of nested) git(path.join(main2, p), "worktree", "remove", path.join(wt, p));
  if (tree.locked !== null) git(main2, "worktree", "unlock", wt);
  try {
    git(main2, "worktree", "remove", wt);
  } catch (e) {
    run(main2, ["worktree", "lock", "--reason", LOCK_REASON, wt]);
    throw e;
  }
}
function discard(set) {
  const { wt, main: main2 } = openSet(set);
  const id = git(wt, "symbolic-ref", "--short", "HEAD");
  locked(worktreeLock(commonDir(main2)), () => {
    const repos = members(main2, wt).map((p) => path.join(main2, p));
    removeSet(main2, wt);
    for (const repo of [main2, ...repos]) if (branchExists(repo, id)) git(repo, "branch", "-D", "--", id);
  });
}
var t3Dir = (value) => {
  if (typeof value !== "string" || value === "") return null;
  const tilde = value.startsWith("~");
  const rest = tilde ? value.slice(1) : value;
  if (!path.isAbsolute(rest)) return null;
  const dir = path.resolve(tilde ? path.join(home(), rest) : rest);
  return path.parse(dir).root === dir ? null : dir;
};
var t3Worktrees = () => {
  const settings = readJson(path.join(home(), ".t3", "userdata", "settings.json"));
  const previous = Array.isArray(settings.previousWorktreesDirectories) ? settings.previousWorktreesDirectories : [];
  return [path.join(home(), ".t3", "worktrees"), settings.worktreesDirectory, ...previous].map(t3Dir).filter((dir) => dir !== null);
};
var linkedTrees = (main2) => worktrees(main2).filter((tree) => !samePath(tree.path, main2));
var unlockedTrees = (trees) => {
  const t3 = t3Worktrees();
  return trees.filter((tree) => tree.locked === null && !t3.some((dir) => under(tree.path, dir))).map((tree) => tree.path);
};
function branchList(repo, ...options) {
  return git(repo, "for-each-ref", "--format=%(refname:lstrip=2)", ...options, "refs/heads/").split("\n").filter(Boolean);
}
function unmergedBranches(main2, repos) {
  const unmerged = {};
  for (const p of repos) {
    const repo = path.join(main2, p);
    const branches = branchList(repo, `--no-merged=${privateDefault(repo)}`);
    if (branches.length) unmerged[p] = branches;
  }
  return unmerged;
}
function inventory(main2) {
  const repos = privateRepos(main2);
  const live = linkedTrees(main2).filter((tree) => fs.existsSync(path.join(tree.path, ".git")));
  return { repos, live: live.map((tree) => tree.path), unlocked: unlockedTrees(live), unmerged: unmergedBranches(main2, repos) };
}
function remove(set) {
  const { wt, main: main2 } = openSet(set);
  const lock = worktreeLock(commonDir(main2));
  locked(lock, () => removeSet(main2, wt));
  return wt;
}
function prune(main2) {
  return locked(worktreeLock(commonDir(main2)), () => {
    const repos = privateRepos(main2);
    for (const repo of [main2, ...repos.map((p) => path.join(main2, p))]) git(repo, "worktree", "prune");
    const trees = linkedTrees(main2);
    const unmerged = unmergedBranches(main2, repos);
    const blocked = /* @__PURE__ */ new Set([...trees.map((tree) => tree.branch), ...Object.values(unmerged).flat()]);
    const baseRef = defaultRef(main2);
    const outerBranches = new Set(baseRef ? branchList(main2, `--merged=${baseRef}`) : []);
    for (const p of repos) {
      const repo = path.join(main2, p);
      const base = privateDefault(repo);
      const checkedOut = new Set(worktrees(repo).map((tree) => tree.branch));
      const landed = branchList(repo, `--merged=${base}`).filter((b) => outerBranches.has(b) && !blocked.has(b) && !checkedOut.has(b));
      if (landed.length) git(repo, "branch", "-d", "--", ...landed);
    }
    return { unlocked: unlockedTrees(trees), unmerged };
  });
}
function projectMain(dir) {
  const start = real(dir);
  const root = projectStateRoot(projectRoot(start) ?? start);
  return mainCheckout(real(git(root, "rev-parse", "--show-toplevel")));
}
async function main(argv) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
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
        console.log(create(values.project ?? process.cwd(), args[0], values.from));
        break;
      case "commit": {
        const out = commit(args[0], args[1]);
        print(out);
        if (Object.keys(out.errors).length) process.exitCode = 1;
        break;
      }
      case "land":
        print(await land(args[0]));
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
function hookMain(kind, payload) {
  try {
    const str = (v, what) => {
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

export {
  defaultRef,
  LIST_NESTED,
  nestedIn,
  privateRepos,
  LIST_TREES,
  treesIn,
  RULE_REPOS,
  SPARSE_MEMBER,
  SPARSE_FILE,
  create,
  heads,
  commit,
  discard,
  inventory,
  main,
  hookMain
};
//# sourceMappingURL=chunk-23JT6LOL.mjs.map
