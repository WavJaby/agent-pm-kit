// SPDX-License-Identifier: MIT
// What git says about the code root beyond item landings (items.ts): operations in progress, unpushed branches, worktree sets with their private members. Read-only, through the docs tools' git (host or WSL).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { realPath, sameRepo } from "../paths.ts";
import { LIST_NESTED, LIST_TREES, nestedIn, treesIn } from "../worktree-set.ts";
import { trunkOf } from "./items.ts";
import { git, toHost } from "./project.ts";

/** At most limit jobs at a time. Leaf jobs only: one that waits for another of the same pool can lock it up. */
function pool(limit: number): <T>(job: () => Promise<T>) => Promise<T> {
  const waiting: (() => void)[] = [];
  let free = limit;
  return async (job) => {
    if (free > 0) free--;
    else
      await new Promise<void>((go) => {
        waiting.push(go);
      });
    try {
      return await job();
    } finally {
      const next = waiting.shift(); // its slot passes on
      if (next) next();
      else free++;
    }
  };
}
const slot = pool(os.availableParallelism()); // one `git status` per checkout, each a process with a full tree walk
const ask = (dir: string, ...args: string[]): Promise<string | null> => slot(() => git(dir, args));
const linesOf = (out: string | null): string[] => (out ?? "").split("\n").filter(Boolean);

// Entries of a git dir while an operation is unfinished.
const MARKERS = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"];
/** The markers in the code root's own git dir (each worktree has its own); null: git does not answer there. */
export async function inProgress(code: string): Promise<string[] | null> {
  const out = await ask(code, "rev-parse", ...MARKERS.flatMap((m) => ["--git-path", m]));
  if (out === null) return null;
  const at = linesOf(out);
  return MARKERS.filter((_, i) => at[i] !== undefined && fs.existsSync(path.resolve(code, toHost(code, at[i]))));
}

/** Local branches ahead of their upstream; one without an upstream, or whose upstream is gone, has nothing to be ahead of. */
export async function unpushed(code: string): Promise<{ branch: string; ahead: number }[]> {
  return linesOf(await ask(code, "for-each-ref", "--format=%(refname:short)%09%(upstream:track,nobracket)", "refs/heads")).flatMap((l) => {
    const [, branch, ahead] = /^(.*)\tahead (\d+)/.exec(l) ?? [];
    return branch === undefined ? [] : [{ branch, ahead: Number(ahead) }];
  });
}

/** Commit -> the local branches that contain it. */
export const branchesOf = async (code: string, shas: Iterable<string>): Promise<Map<string, string[]>> => new Map(await Promise.all([...new Set(shas)].map(async (sha) => [sha, linesOf(await ask(code, "for-each-ref", "--format=%(refname:short)", "--contains", sha, "refs/heads"))] as const)));

/** Commit -> epoch seconds it reached ref: committer time of the oldest first-parent commit of ref that contains it, which is the merge that brought it in, or itself after a fast-forward. Left out: not on ref.
 * One walk of the history: git has no single query for it, and a process per commit costs more. */
export async function landedAt(code: string, shas: readonly string[], ref: string): Promise<Map<string, number>> {
  if (!shas.length) return new Map();
  const commits = new Map(
    linesOf(await ask(code, "log", "--format=%H %ct %P", ref)).map((l) => {
      const [sha, time, ...parents] = l.trim().split(" ");
      return [sha!, { time: Number(time), parents }] as const;
    }),
  );
  const main: string[] = [],
    landing = new Map<string, number>();
  for (let at = commits.keys().next().value; at !== undefined && commits.has(at); at = commits.get(at)!.parents[0]) main.push(at);
  for (const merge of main.reverse()) {
    // oldest first: a commit belongs to the first one that reaches it
    for (const todo = [merge]; todo.length; ) {
      const sha = todo.pop()!,
        commit = commits.get(sha);
      if (!commit || landing.has(sha)) continue;
      landing.set(sha, commits.get(merge)!.time);
      todo.push(...commit.parents);
    }
  }
  return new Map(shas.flatMap((sha) => (landing.has(sha) ? [[sha, landing.get(sha)!]] : [])));
}

/** Comparable path of a directory: links, 8.3 names and, on Windows, case resolved. git prints the resolved path, a ledger row the one it was given. */
export const sameDirKey = (p: string): string => {
  const real = realPath(p);
  return process.platform === "win32" ? real.toLowerCase() : real;
};

/** null: missing, or on a WSL share that does not answer (stat throws there, whatever throwIfNoEntry says). */
const stat = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
};
type Tree = { path: string; head: string | null; branch: string | null };
const treesOf = async (repo: string): Promise<Tree[]> => treesIn((await ask(repo, ...LIST_TREES)) ?? "").map((t) => ({ ...t, path: toHost(repo, t.path) }));
/** Uncommitted or untracked files; null: git does not answer there. */
async function dirty(dir: string): Promise<boolean | null> {
  const status = await ask(dir, "status", "--porcelain", "--untracked-files=all");
  return status === null ? null : status.trim() !== "";
}

export type Member = { repo: string; branch: string | null; path: string; verdict: "unknown" | "dirty" | "landed" | "unmerged" };
/** born: epoch seconds its `.git` was written; merged: HEAD is on the default branch. */
export type Worktree = Tree & { merged: boolean; dirty: boolean | null; born: number | null; members: Member[] };

type Private = { unlanded: string[]; members: { outer: string; member: Member }[] };
/** One private repository of main: its branches not on its checked-out one, and its worktrees nested in the outer ones. null: it has a remote. */
async function privateRepo(main: string, rel: string, outers: readonly Tree[]): Promise<Private | null> {
  const repo = path.join(main, rel);
  if ((await ask(repo, "remote")) !== "") return null;
  const base = (await ask(repo, "symbolic-ref", "--quiet", "HEAD"))?.trim();
  const [unmerged, trees] = await Promise.all([base ? ask(repo, "for-each-ref", "--format=%(refname:lstrip=2)", `--no-merged=${base}`, "refs/heads/") : null, treesOf(repo)]);
  const unlanded = linesOf(unmerged),
    expected = new Map(outers.map((t) => [sameDirKey(path.join(t.path, rel)), t.path]));
  const nested = trees.slice(1).flatMap((t) => {
    const outer = expected.get(sameDirKey(t.path));
    return outer !== undefined && stat(path.join(t.path, ".git"))?.isFile() && sameRepo(t.path, repo) ? [{ t, outer }] : [];
  });
  return {
    unlanded,
    members: await Promise.all(
      nested.map(async ({ t, outer }) => {
        const [changed, merged] = await Promise.all([dirty(t.path), t.branch !== null ? unmerged !== null && !unlanded.includes(t.branch) : base && t.head ? ask(repo, "merge-base", "--is-ancestor", t.head, base).then((r) => r !== null) : false]);
        return { outer, member: { repo: rel, branch: t.branch, path: t.path, verdict: changed === null ? "unknown" : changed ? "dirty" : merged ? "landed" : "unmerged" } satisfies Member };
      }),
    ),
  };
}

/** The linked worktrees of the code root with their private members, and each private repository's unlanded branches. */
export async function worktreeSets(code: string): Promise<{ trees: Worktree[]; unlanded: { repo: string; branch: string }[] }> {
  const [[main, ...linked], trunk] = await Promise.all([treesOf(code), trunkOf(code)]);
  if (!main) return { trees: [], unlanded: [] };
  const [outer, repos] = await Promise.all([
    Promise.all(linked.map(async (t) => ({ ...t, dirty: await dirty(t.path), merged: t.head !== null && (trunk?.commits.has(t.head) ?? false), born: (stat(path.join(t.path, ".git"))?.mtimeMs ?? 0) / 1000 || null }))),
    ask(main.path, ...LIST_NESTED).then((listing) =>
      Promise.all(
        nestedIn(listing ?? "")
          .filter((rel) => stat(path.join(main.path, rel, ".git"))?.isDirectory())
          .map(async (rel) => ({ rel, found: await privateRepo(main.path, rel, linked) })),
      ),
    ),
  ]);
  const found = repos.flatMap(({ rel, found: f }) => (f ? [{ rel, ...f }] : [])),
    members = found.flatMap((f) => f.members);
  return { trees: outer.map((t) => ({ ...t, members: members.filter((m) => m.outer === t.path).map((m) => m.member) })), unlanded: found.flatMap((f) => f.unlanded.map((branch) => ({ repo: f.rel, branch }))) };
}
